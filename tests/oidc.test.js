'use strict'

const crypto = require('crypto')
// Die Jest-VM stellt WebCrypto nicht zuverlässig als nutzbares Global bereit.
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: crypto.webcrypto, configurable: true, writable: true })
const fs = require('fs')
const http = require('http')
const path = require('path')
const request = require('supertest')
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')

const ENV_KEYS = [
  'DATA_DIR', 'JWT_SECRET', 'NODE_ENV', 'STORAGE_BACKEND',
  'OIDC_ENABLED', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET',
  'OIDC_REDIRECT_URI', 'OIDC_ALLOW_INSECURE_HTTP', 'OIDC_AUTH_MAPPING', 'OIDC_MFA_AMR_VALUES',
]
const savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))

let app
let browser
let dataDir
let seedUsers
let server
let issuer
let jose
let privateKey
let publicJwk
let providerClaims
let userinfoClaims
let userinfoStatus
let jwksLarge
let tokenAudience
let authNonce
let authChallenge
let tokenRequests
let tokenAuthHeaders
let startResponse
let warnSpy

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  let body = ''
  for await (const chunk of req) body += chunk
  return body
}

async function startLogin(client = browser) {
  const res = await client.get('/auth/oidc/start')
  startResponse = res
  expect(res.status).toBe(302)
  const location = new URL(res.headers.location)
  expect(location.origin).toBe(issuer)
  expect(location.pathname).toBe('/authorize')
  authNonce = location.searchParams.get('nonce')
  authChallenge = location.searchParams.get('code_challenge')
  expect(location.searchParams.get('code_challenge_method')).toBe('S256')
  return location.searchParams.get('state')
}

function callback(state, code = 'good', client = browser) {
  return client.get('/auth/oidc/callback').query({ state, code })
}

function fullSessionCookie(res) {
  return (res.headers['set-cookie'] || []).find(cookie => cookie.startsWith('sm_session=')) || null
}

function cookieOf(res) {
  const session = fullSessionCookie(res)
  return session ? session.split(';')[0] : null
}

function expectLoginError(res) {
  expect(res.status).toBe(302)
  expect(res.headers.location).toBe('/ui/login.html?oidc_error=1')
  expect(cookieOf(res)).toBeNull()
}

beforeAll(async () => {
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
  jose = await require('../server/oidcClient').loadJose()
  const pair = await jose.generateKeyPair('RS256')
  privateKey = pair.privateKey
  publicJwk = await jose.exportJWK(pair.publicKey)
  Object.assign(publicJwk, { kid: 'oidc-test-key', alg: 'RS256', use: 'sig' })

  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, issuer)
      if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
        return sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          userinfo_endpoint: `${issuer}/userinfo`,
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        })
      }
      if (req.method === 'GET' && url.pathname === '/jwks') {
        if (jwksLarge) {
          res.on('error', () => {})
          res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' })
          res.write('{"keys":["')
          for (let i = 0; i < 17; i++) res.write('x'.repeat(64 * 1024))
          return res.end('"]}')
        }
        return sendJson(res, 200, { keys: [publicJwk] })
      }
      if (req.method === 'GET' && url.pathname === '/authorize') return sendJson(res, 200, { ok: true })
      if (req.method === 'POST' && url.pathname === '/token') {
        const params = new URLSearchParams(await readBody(req))
        tokenRequests.push(Object.fromEntries(params))
        tokenAuthHeaders.push(req.headers.authorization)
        const actualChallenge = crypto.createHash('sha256').update(params.get('code_verifier') || '').digest('base64url')
        if (params.get('code') !== 'good' || actualChallenge !== authChallenge) return sendJson(res, 400, { error: 'invalid_grant' })
        const idToken = await new jose.SignJWT({ ...providerClaims, nonce: authNonce })
          .setProtectedHeader({ alg: 'RS256', kid: 'oidc-test-key' })
          .setIssuer(issuer)
          .setAudience(tokenAudience)
          .setSubject(providerClaims.sub)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey)
        return sendJson(res, 200, { id_token: idToken, access_token: 'test-access-token', token_type: 'Bearer' })
      }
      if (req.method === 'GET' && url.pathname === '/userinfo') {
        if (userinfoStatus !== 200) return sendJson(res, userinfoStatus, { error: 'userinfo_unavailable' })
        if (req.headers.authorization !== 'Bearer test-access-token') return sendJson(res, 401, { error: 'invalid_token' })
        return sendJson(res, 200, userinfoClaims || providerClaims)
      }
      return sendJson(res, 404, { error: 'not_found' })
    } catch (error) {
      return sendJson(res, 500, { error: 'test_provider_error' })
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  issuer = `http://127.0.0.1:${server.address().port}`

  dataDir = createTestDataDir()
  seedUsers = fs.readFileSync(path.join(dataDir, 'rbac_users.json'), 'utf8')
  Object.assign(process.env, {
    DATA_DIR: dataDir,
    JWT_SECRET: 'oidc-test-secret-0123456789abcdef-0123456789',
    NODE_ENV: 'test',
    STORAGE_BACKEND: 'json',
    OIDC_ENABLED: 'true',
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: 'isms-client',
    OIDC_CLIENT_SECRET: 'oidc-client-secret',
    OIDC_REDIRECT_URI: 'http://localhost:3000/auth/oidc/callback',
    OIDC_ALLOW_INSECURE_HTTP: 'true',
    OIDC_AUTH_MAPPING: JSON.stringify([
      { claim: 'groups', value: 'isms-admins', role: 'admin', domain: 'Global', functions: ['ciso'] },
      { claim: 'roles', value: 'isms-editor', role: 'editor', domain: 'IT', functions: ['qmb'] },
    ]),
    OIDC_MFA_AMR_VALUES: 'otp',
  })
  app = require('../server/index')
})

beforeEach(() => {
  browser = request.agent(app)
  providerClaims = {
    sub: 'oidc-editor-1',
    email: 'editor@test.local',
    email_verified: true,
    groups: ['isms-editors'],
    roles: ['isms-editor'],
    amr: ['pwd', 'otp'],
  }
  userinfoClaims = null
  userinfoStatus = 200
  jwksLarge = false
  tokenAudience = 'isms-client'
  authNonce = null
  authChallenge = null
  tokenRequests = []
  tokenAuthHeaders = []
  startResponse = null
  fs.writeFileSync(path.join(dataDir, 'rbac_users.json'), seedUsers)
  require('../server/rbacStore').init()
  const sessions = require('../server/sessionStore')
  sessions.flushNow()
  try { fs.unlinkSync(path.join(dataDir, 'sessions.json')) } catch {}
  sessions.reload()
  for (const file of ['.demo_reset_done', '.demo_lang_set']) {
    try { fs.unlinkSync(path.join(dataDir, file)) } catch {}
  }
  require('../server/oidcTransactionStore').clear()
  require('../server/oidcClient').clearCache()
})

afterAll(async () => {
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
  if (dataDir) removeTestDataDir(dataDir)
  if (warnSpy) warnSpy.mockRestore()
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('OIDC Login', () => {
  test('Konfiguration meldet OIDC als aktiviert', async () => {
    const res = await request(app).get('/auth/oidc/config')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ enabled: true })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  test('PKCE-Login verknüpft einen lokalen Benutzer und erstellt eine lokale OIDC-Session', async () => {
    require('../server/rbacStore').setUserSections('editor', ['Local'])
    const state = await startLogin()
    const transactionCookie = startResponse.headers['set-cookie'].find(cookie => cookie.startsWith('oidc_txn='))
    expect(transactionCookie).toMatch(/HttpOnly/i)
    expect(transactionCookie).toMatch(/SameSite=Lax/i)
    expect(transactionCookie).toMatch(/Path=\/auth\/oidc/i)

    const res = await callback(state)
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('/ui/index.html')
    expect(fullSessionCookie(res)).toMatch(/HttpOnly/i)
    expect(fullSessionCookie(res)).toMatch(/SameSite=Lax/i)
    expect(tokenRequests).toHaveLength(1)
    expect(tokenRequests[0].code_verifier.length).toBeGreaterThanOrEqual(43)
    expect(tokenAuthHeaders[0]).toBe(`Basic ${Buffer.from('isms-client:oidc-client-secret').toString('base64')}`)

    const who = await request(app).get('/whoami').set('Cookie', cookieOf(res))
    expect(who.status).toBe(200)
    expect(who.body).toMatchObject({
      username: 'editor',
      role: 'editor',
      domain: 'IT',
      functions: ['qmb'],
      authSource: 'oidc',
      mfaVerified: true,
      mustChangePassword: false,
    })
    const user = require('../server/rbacStore').getUserByUsername('editor')
    expect(user.oidcIdentities).toHaveLength(1)
    expect(user.oidcIdentities[0]).toMatchObject({ issuer, sub: 'oidc-editor-1' })
    expect(user.sections).toEqual(['Local'])

    expectLoginError(await callback(state))
  })

  test('ein anderer Browser kann den State weder verwenden noch verbrauchen noch sein Cookie löschen', async () => {
    const state = await startLogin()
    const wrong = await callback(state, 'good', request(app))
    expectLoginError(wrong)
    expect((wrong.headers['set-cookie'] || []).some(cookie => cookie.startsWith('oidc_txn='))).toBe(false)
    const res = await callback(state)
    expect(res.headers.location).toBe('/ui/index.html')
  })

  test('die erste passende Mapping-Regel bestimmt die Rechte', async () => {
    providerClaims = { ...providerClaims, sub: 'oidc-admin-1', email: 'admin@test.local', groups: ['isms-admins'] }
    const res = await callback(await startLogin())
    const who = await request(app).get('/whoami').set('Cookie', cookieOf(res))
    expect(who.body).toMatchObject({ username: 'admin', role: 'admin', domain: 'Global', functions: ['ciso'] })
  })

  test('ein späteres vollständiges Mapping nimmt vorherige Admin-Rechte vollständig zurück', async () => {
    require('../server/rbacStore').setUserSections('admin', ['LocalAdmin'])
    providerClaims = { ...providerClaims, sub: 'oidc-admin-1', email: 'admin@test.local', groups: ['isms-admins'] }
    await callback(await startLogin())
    providerClaims = { ...providerClaims, groups: [], roles: ['isms-editor'] }
    const res = await callback(await startLogin())
    const who = await request(app).get('/whoami').set('Cookie', cookieOf(res))
    expect(who.body).toMatchObject({ username: 'admin', role: 'editor', domain: 'IT', functions: ['qmb'] })
    expect(who.body.functions).not.toContain('ciso')
    const user = require('../server/rbacStore').getUserByUsername('admin')
    expect(user.sections).toEqual(['LocalAdmin'])
  })

  test('ohne Mapping-Treffer wird abgelehnt und keine Identität verknüpft', async () => {
    providerClaims = { ...providerClaims, sub: 'oidc-unknown-1', email: 'reader@test.local', groups: [], roles: ['unknown'] }
    expectLoginError(await callback(await startLogin()))
    expect(require('../server/rbacStore').getUserByOidcIdentity(issuer, 'oidc-unknown-1')).toBeNull()
  })

  test('Mapping-Entzug widerruft eine vorhandene privilegierte Session auch ohne neuen Mapping-Treffer', async () => {
    providerClaims = { ...providerClaims, sub: 'oidc-admin-1', email: 'admin@test.local', groups: ['isms-admins'] }
    const first = await callback(await startLogin())
    const oldCookie = cookieOf(first)
    expect((await request(app).get('/whoami').set('Cookie', oldCookie)).body.role).toBe('admin')

    providerClaims = { ...providerClaims, groups: [], roles: ['unknown'] }
    const denied = await callback(await startLogin())
    expect(denied.status).toBe(302)
    expect(denied.headers.location).toBe('/ui/login.html?oidc_error=1')
    expect(fullSessionCookie(denied)).toMatch(/^sm_session=;/)
    expect((await request(app).get('/whoami').set('Cookie', oldCookie)).status).toBe(401)
  })

  test('eine nicht verifizierte E-Mail darf nicht erstverknüpft werden', async () => {
    providerClaims = { ...providerClaims, sub: 'oidc-unverified-1', email_verified: false }
    expectLoginError(await callback(await startLogin()))
    expect(require('../server/rbacStore').getUserByOidcIdentity(issuer, 'oidc-unverified-1')).toBeNull()
  })

  test('E-Mail und email_verified dürfen nicht aus verschiedenen Claim-Quellen kombiniert werden', async () => {
    providerClaims = { ...providerClaims, sub: 'oidc-split-1', email: 'editor@test.local' }
    delete providerClaims.email_verified
    userinfoClaims = { sub: 'oidc-split-1', email: 'attacker@test.local', email_verified: true }
    expectLoginError(await callback(await startLogin()))
    const rbac = require('../server/rbacStore')
    expect(rbac.getUserByOidcIdentity(issuer, 'oidc-split-1')).toBeNull()
    expect(rbac.getUserByUsername('editor').oidcIdentities).toBeUndefined()
  })

  test('ein vollständiges verifiziertes E-Mail-Paar darf ausschließlich aus UserInfo stammen', async () => {
    providerClaims = { ...providerClaims, sub: 'oidc-userinfo-email-1' }
    delete providerClaims.email
    delete providerClaims.email_verified
    userinfoClaims = { sub: 'oidc-userinfo-email-1', email: 'editor@test.local', email_verified: true }
    const res = await callback(await startLogin())
    expect(res.headers.location).toBe('/ui/index.html')
    expect(require('../server/rbacStore').getUserByOidcIdentity(issuer, 'oidc-userinfo-email-1')).not.toBeNull()
  })

  test('neue doppelte E-Mails werden abgelehnt; Legacy-Duplikate scheitern bei OIDC und lokalem Login', async () => {
    const rbac = require('../server/rbacStore')
    await expect(rbac.createUser({ username: 'duplicate', email: 'editor@test.local', password: 'duplicate-pass-123' })).rejects.toThrow(/Email already exists/)

    const file = path.join(dataDir, 'rbac_users.json')
    const users = JSON.parse(fs.readFileSync(file, 'utf8'))
    users.duplicate = { ...users.editor, username: 'duplicate' }
    fs.writeFileSync(file, JSON.stringify(users, null, 2))
    rbac.init()
    providerClaims = { ...providerClaims, sub: 'oidc-duplicate-1' }
    expectLoginError(await callback(await startLogin()))
    expect(rbac.getUserByOidcIdentity(issuer, 'oidc-duplicate-1')).toBeNull()
    const local = await request(app).post('/login').send({ email: 'editor@test.local', password: 'editorpass' })
    expect(local.status).toBe(409)
  })

  test('ein lokales Konto kann nicht mit einer zweiten Identität desselben Issuers verknüpft werden', async () => {
    const rbac = require('../server/rbacStore')
    rbac.linkOidcIdentity('editor', issuer, 'old-subject')
    providerClaims = { ...providerClaims, sub: 'new-subject' }
    expectLoginError(await callback(await startLogin()))
    expect(rbac.getUserByOidcIdentity(issuer, 'new-subject')).toBeNull()
  })

  test('doppelt gespeicherte Identitäten werden nicht stillschweigend einem Konto zugeordnet', async () => {
    const file = path.join(dataDir, 'rbac_users.json')
    const users = JSON.parse(fs.readFileSync(file, 'utf8'))
    users.editor.oidcIdentities = [{ issuer, sub: 'duplicate-subject' }]
    users.admin.oidcIdentities = [{ issuer, sub: 'duplicate-subject' }]
    fs.writeFileSync(file, JSON.stringify(users, null, 2))
    require('../server/rbacStore').init()
    providerClaims = { ...providerClaims, sub: 'duplicate-subject' }
    expectLoginError(await callback(await startLogin()))
  })

  test('doppelte Identitäten innerhalb desselben Benutzerarrays werden abgelehnt', () => {
    const file = path.join(dataDir, 'rbac_users.json')
    const users = JSON.parse(fs.readFileSync(file, 'utf8'))
    users.editor.oidcIdentities = [{ issuer, sub: 'same-subject' }, { issuer, sub: 'same-subject' }]
    fs.writeFileSync(file, JSON.stringify(users, null, 2))
    const rbac = require('../server/rbacStore')
    rbac.init()
    expect(() => rbac.getUserByOidcIdentity(issuer, 'same-subject')).toThrow(/Duplicate OIDC identity data/)
    expect(() => rbac.getAllUsers()).toThrow(/Duplicate OIDC identity data/)
  })

  test('eine falsche Nonce wird abgelehnt', async () => {
    const state = await startLogin()
    authNonce = 'wrong-nonce'
    expectLoginError(await callback(state))
  })

  test('eine falsche Audience wird abgelehnt', async () => {
    tokenAudience = 'other-client'
    expectLoginError(await callback(await startLogin()))
  })

  test('ein falscher authorized party wird abgelehnt', async () => {
    providerClaims = { ...providerClaims, azp: 'other-client' }
    expectLoginError(await callback(await startLogin()))
  })

  test('UserInfo darf sicherheitsrelevante ID-Token-Claims nicht überschreiben', async () => {
    userinfoClaims = { ...providerClaims, amr: ['pwd'] }
    expectLoginError(await callback(await startLogin()))
  })

  test('ein UserInfo-Ausfall fällt auf die validierten ID-Token-Claims zurück', async () => {
    userinfoStatus = 503
    const res = await callback(await startLogin())
    expect(res.headers.location).toBe('/ui/index.html')
  })

  test('eine übergroße JWKS-Antwort wird mit demselben Limit wie Discovery abgelehnt', async () => {
    jwksLarge = true
    expectLoginError(await callback(await startLogin()))
    const lastWarning = warnSpy.mock.calls[warnSpy.mock.calls.length - 1]
    expect(lastWarning.join(' ')).toMatch(/too large/)
  })

  test('OIDC ohne passenden MFA-Nachweis wird nicht als MFA-verifiziert markiert', async () => {
    providerClaims = { ...providerClaims, amr: ['pwd'] }
    const res = await callback(await startLogin())
    const who = await request(app).get('/whoami').set('Cookie', cookieOf(res))
    expect(who.status).toBe(200)
    expect(who.body.mfaVerified).toBe(false)
  })

  test('nur eine OIDC-Admin-Session mit bestandenem Provider-MFA darf die 2FA-Pflicht einschalten', async () => {
    providerClaims = { ...providerClaims, sub: 'oidc-admin-1', email: 'admin@test.local', groups: ['isms-admins'], roles: [], amr: ['pwd', 'otp'] }
    const verified = await callback(await startLogin())
    const verifiedCookie = cookieOf(verified)
    expect(verifiedCookie).toBeTruthy()
    const enabled = await request(app).put('/admin/security').set('Cookie', verifiedCookie).send({ require2FA: true })
    expect(enabled.status).toBe(200)
    expect(enabled.body.require2FA).toBe(true)
    expect((await request(app).put('/admin/security').set('Cookie', verifiedCookie).send({ require2FA: false })).status).toBe(200)

    providerClaims = { ...providerClaims, amr: ['pwd'] }
    const unverified = await callback(await startLogin())
    const denied = await request(app).put('/admin/security').set('Cookie', cookieOf(unverified)).send({ require2FA: true })
    expect(denied.status).toBe(409)
    expect(denied.body.code).toBe('ENFORCE_2FA_SELF')
  })

  test('ein lokales TOTP-Secret ersetzt bei OIDC nicht den Provider-MFA-Nachweis der Session', async () => {
    const rbac = require('../server/rbacStore')
    rbac.setUserTotpSecret('admin', 'JBSWY3DPEHPK3PXP')
    rbac.confirmTotpVerified('admin')
    const orgSettingsStore = require('../server/db/orgSettingsStore')
    await orgSettingsStore.update({ require2FA: false })
    providerClaims = { ...providerClaims, sub: 'oidc-admin-1', email: 'admin@test.local', groups: ['isms-admins'], roles: [], amr: ['pwd'] }

    const res = await callback(await startLogin())
    const cookie = cookieOf(res)
    expect(cookie).toBeTruthy()
    expect(require('../server/twoFactorPolicy').has2FA(rbac.getUserByUsername('admin'))).toBe(true)
    const who = await request(app).get('/whoami').set('Cookie', cookie)
    expect(who.body).toMatchObject({ authSource: 'oidc', mfaVerified: false })

    const denied = await request(app).put('/admin/security').set('Cookie', cookie).send({ require2FA: true })
    expect(denied.status).toBe(409)
    expect(denied.body.code).toBe('ENFORCE_2FA_SELF')
    expect((await orgSettingsStore.get()).require2FA).toBe(false)
  })

  test('nicht-boolesche require2FA-Werte werden vor Guard und Update abgelehnt', async () => {
    const orgSettingsStore = require('../server/db/orgSettingsStore')
    providerClaims = { ...providerClaims, sub: 'oidc-admin-1', email: 'admin@test.local', groups: ['isms-admins'], roles: [], amr: ['pwd'] }
    const res = await callback(await startLogin())
    const cookie = cookieOf(res)
    expect(cookie).toBeTruthy()

    for (const value of [1, 'true', 'false', null, [], {}]) {
      await orgSettingsStore.update({ require2FA: false })
      const denied = await request(app).put('/admin/security').set('Cookie', cookie).send({ require2FA: value })
      expect(denied.status).toBe(400)
      expect(denied.body.code).toBe('INVALID_REQUIRE_2FA')
      expect((await orgSettingsStore.get()).require2FA).toBe(false)
    }
  })

  test('OIDC umgeht nur die lokale Passwort-Wechselpflicht, nicht die lokale Anmeldung', async () => {
    const rbac = require('../server/rbacStore')
    await rbac.setPasswordHash('editor', 'local-pass-123', { mustChange: true })
    const oidcRes = await callback(await startLogin())
    const oidcCookie = cookieOf(oidcRes)
    expect((await request(app).get('/whoami').set('Cookie', oidcCookie)).body.mustChangePassword).toBe(false)
    expect((await request(app).get('/templates').set('Cookie', oidcCookie)).status).toBe(200)

    const localRes = await request(app).post('/login').send({ username: 'editor', password: 'local-pass-123' })
    expect(localRes.status).toBe(200)
    expect(localRes.body.mustChangePassword).toBe(true)
    expect((await request(app).get('/templates').set('Cookie', cookieOf(localRes))).status).toBe(403)
  })

  test('Admin-OIDC-Login übernimmt Demo-Reset- und Sprachverarbeitung', async () => {
    const flag = path.join(dataDir, '.demo_reset_done')
    fs.writeFileSync(flag, 'reset')
    providerClaims = { ...providerClaims, sub: 'oidc-admin-1', email: 'admin@test.local', groups: ['isms-admins'] }
    const res = await callback(await startLogin())
    expect(res.headers.location).toBe('/ui/login.html?demo_lang=1')
    expect(fullSessionCookie(res)).toMatch(/SameSite=Lax/i)
    const loginPage = await request(app).get('/ui/login.html?demo_lang=1').set('Cookie', cookieOf(res))
    expect(loginPage.status).toBe(200)
    expect((loginPage.headers['set-cookie'] || []).some(cookie => cookie.startsWith('sm_session=;'))).toBe(false)
    expect((await request(app).get('/whoami').set('Cookie', cookieOf(res))).status).toBe(200)
    expect(fs.existsSync(flag)).toBe(false)
  })

  test('nur ein Admin kann eine Identitätsverknüpfung entfernen; dabei werden bestehende Sessions widerrufen', async () => {
    const res = await callback(await startLogin())
    const cookie = cookieOf(res)
    const rbac = require('../server/rbacStore')

    const forbidden = await request(app).delete('/admin/users/editor/oidc').set('Cookie', cookie)
    expect(forbidden.status).toBe(403)
    expect(rbac.getUserByOidcIdentity(issuer, 'oidc-editor-1')).not.toBeNull()

    const adminLogin = await request(app).post('/login').send({ username: 'admin', password: 'adminpass' })
    expect(adminLogin.status).toBe(200)
    const unlink = await request(app).delete('/admin/users/editor/oidc').set('Cookie', cookieOf(adminLogin))
    expect(unlink.status).toBe(200)
    expect(unlink.body).toEqual({ ok: true })
    expect(rbac.getUserByOidcIdentity(issuer, 'oidc-editor-1')).toBeNull()
    expect((await request(app).get('/whoami').set('Cookie', cookie)).status).toBe(401)
  })
})
