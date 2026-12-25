'use strict'

const crypto = require('crypto')
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: crypto.webcrypto, configurable: true, writable: true })
const fs = require('fs')
const http = require('http')
const path = require('path')
const express = require('express')
const request = require('supertest')
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')

const ENV_KEYS = [
  'DATA_DIR', 'JWT_SECRET', 'NODE_ENV', 'STORAGE_BACKEND', 'DEMO_HOSTING',
  'OIDC_ENABLED', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET',
  'OIDC_REDIRECT_URI', 'OIDC_ALLOW_INSECURE_HTTP', 'OIDC_AUTH_MAPPING', 'OIDC_MFA_AMR_VALUES',
]
const savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))

let app
let dataDir
let seedUsers
let server
let redirectServer
let issuer
let redirectTarget
let redirectHits
let mode
let providerClaims
let warnSpy

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function fullSessionCookie(res) {
  return (res.headers['set-cookie'] || []).find(cookie => cookie.startsWith('sm_session=')) || null
}

function cookieOf(res) {
  const session = fullSessionCookie(res)
  return session ? session.split(';')[0] : null
}

function mockProvider() {
  const client = require('../server/oidcClient')
  jest.spyOn(client, 'discover').mockResolvedValue({
    authorization_endpoint: 'https://id.example.com/authorize',
  })
  return jest.spyOn(client, 'exchangeCode').mockImplementation(async () => ({
    claims: providerClaims,
    idTokenClaims: providerClaims,
  }))
}

async function startProductionLogin() {
  const res = await request(app).get('/auth/oidc/start')
  expect(res.status).toBe(302)
  const location = new URL(res.headers.location)
  expect(location.origin).toBe('https://id.example.com')
  const transactionCookie = res.headers['set-cookie'].find(cookie => cookie.startsWith('oidc_txn='))
  expect(transactionCookie).toBeTruthy()
  return {
    state: location.searchParams.get('state'),
    cookie: transactionCookie.split(';')[0],
    transactionCookie,
  }
}

function productionCallback(state, cookie, forwardedProto) {
  let pending = request(app).get('/auth/oidc/callback').query({ state, code: 'good' }).set('Cookie', cookie)
  if (forwardedProto) pending = pending.set('X-Forwarded-Proto', forwardedProto)
  return pending
}

beforeAll(async () => {
  dataDir = createTestDataDir()
  seedUsers = fs.readFileSync(path.join(dataDir, 'rbac_users.json'), 'utf8')
  Object.assign(process.env, {
    DATA_DIR: dataDir,
    JWT_SECRET: 'oidc-http-security-secret-0123456789abcdef-0123456789',
    NODE_ENV: 'production',
    STORAGE_BACKEND: 'json',
    OIDC_ENABLED: 'true',
    OIDC_ISSUER: 'https://id.example.com',
    OIDC_CLIENT_ID: 'isms-client',
    OIDC_CLIENT_SECRET: 'oidc-client-secret',
    OIDC_REDIRECT_URI: 'https://isms.example.com/auth/oidc/callback',
    OIDC_ALLOW_INSECURE_HTTP: 'false',
    OIDC_AUTH_MAPPING: JSON.stringify([
      { claim: 'roles', value: 'isms-editor', role: 'editor', domain: 'IT', functions: ['qmb'] },
    ]),
    OIDC_MFA_AMR_VALUES: 'otp',
  })
  delete process.env.DEMO_HOSTING

  app = express()
  app.set('trust proxy', true)
  app.use(require('../server/routes/oidc'))
  const { requireAuth } = require('../server/auth')
  app.get('/whoami', requireAuth, (req, res) => res.json({
    username: req.user,
    authSource: req.authSource,
    mfaVerified: req.mfaVerified,
  }))

  redirectServer = http.createServer((req, res) => {
    redirectHits++
    sendJson(res, 200, { issuer: 'https://attacker.example' })
  })
  await new Promise(resolve => redirectServer.listen(0, '127.0.0.1', resolve))
  redirectTarget = `http://127.0.0.1:${redirectServer.address().port}/redirected`

  server = http.createServer((req, res) => {
    res.on('error', () => {})
    const url = new URL(req.url, issuer)
    if (url.pathname !== '/.well-known/openid-configuration') return sendJson(res, 404, { error: 'not_found' })
    if (mode === 'redirect') {
      res.writeHead(302, { location: redirectTarget })
      return res.end()
    }
    if (mode === 'large-length') {
      const body = Buffer.alloc(1024 * 1024 + 1, 120)
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length })
      return res.end(body)
    }
    if (mode === 'large-chunked') {
      res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' })
      res.write('{"pad":"')
      for (let i = 0; i < 17; i++) res.write('x'.repeat(64 * 1024))
      return res.end('"}')
    }
    return sendJson(res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: mode === 'non-loopback' ? 'http://169.254.169.254/latest/meta-data' : `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  issuer = `http://127.0.0.1:${server.address().port}`
})

beforeEach(() => {
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
  mode = 'valid'
  redirectHits = 0
  providerClaims = {
    sub: 'oidc-editor-1',
    email: 'editor@test.local',
    email_verified: true,
    roles: ['isms-editor'],
    amr: ['pwd', 'otp'],
  }
  Object.assign(process.env, {
    NODE_ENV: 'production',
    OIDC_ENABLED: 'true',
    OIDC_ISSUER: 'https://id.example.com',
    OIDC_REDIRECT_URI: 'https://isms.example.com/auth/oidc/callback',
    OIDC_ALLOW_INSECURE_HTTP: 'false',
  })
  delete process.env.DEMO_HOSTING
  app.set('trust proxy', true)
  fs.writeFileSync(path.join(dataDir, 'rbac_users.json'), seedUsers)
  require('../server/rbacStore').init()
  const sessions = require('../server/sessionStore')
  sessions.flushNow()
  try { fs.unlinkSync(path.join(dataDir, 'sessions.json')) } catch {}
  sessions.reload()
  require('../server/oidcTransactionStore').clear()
  require('../server/oidcClient').clearCache()
})

afterEach(() => {
  jest.restoreAllMocks()
})

afterAll(async () => {
  for (const running of [server, redirectServer]) {
    if (running) await new Promise(resolve => { running.close(resolve); running.closeAllConnections() })
  }
  if (dataDir) removeTestDataDir(dataDir)
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('OIDC HTTPS und Proxy-Grenzen', () => {
  test('Produktions-Callback ohne erkanntes HTTPS wird vor Token-Austausch und Kontenänderung abgelehnt', async () => {
    const exchange = mockProvider()
    const login = await startProductionLogin()
    expect(login.transactionCookie).toMatch(/Secure/i)
    expect(login.transactionCookie).toMatch(/HttpOnly/i)
    expect(login.transactionCookie).toMatch(/SameSite=Lax/i)
    expect(login.transactionCookie).not.toMatch(/Domain=/i)

    const res = await productionCallback(login.state, login.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('/ui/login.html?oidc_error=1')
    expect(fullSessionCookie(res)).toBeNull()
    expect(exchange).not.toHaveBeenCalled()
    expect(require('../server/rbacStore').getUserByOidcIdentity('https://id.example.com', 'oidc-editor-1')).toBeNull()
  })

  test('HTTPS hinter vertrauenswürdigem Proxy erzeugt Secure-Cookies und eine lokale Session', async () => {
    const exchange = mockProvider()
    const login = await startProductionLogin()
    const res = await productionCallback(login.state, login.cookie, 'https')
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('/ui/index.html')
    expect(exchange).toHaveBeenCalledTimes(1)
    expect(fullSessionCookie(res)).toMatch(/Secure/i)
    expect(fullSessionCookie(res)).toMatch(/HttpOnly/i)
    expect(fullSessionCookie(res)).toMatch(/SameSite=Lax/i)

    const who = await request(app).get('/whoami').set('Cookie', cookieOf(res))
    expect(who.status).toBe(200)
    expect(who.body).toEqual({ username: 'editor', authSource: 'oidc', mfaVerified: true })
  })
})

describe('OIDC HTTP-Client-Grenzen', () => {
  const config = () => ({
    issuer,
    allowInsecureHttp: true,
    timeoutMs: 1000,
    tokenEndpointAuthMethod: 'client_secret_basic',
  })

  test('Cross-Origin-Redirects der Discovery werden nicht gefolgt', async () => {
    mode = 'redirect'
    await expect(require('../server/oidcClient').discover(config())).rejects.toThrow()
    expect(redirectHits).toBe(0)
  })

  test('eine übergroße Discovery-Antwort mit Content-Length wird abgelehnt', async () => {
    mode = 'large-length'
    await expect(require('../server/oidcClient').discover(config())).rejects.toThrow(/too large/)
  })

  test('eine übergroße chunked Discovery-Antwort wird während des Lesens abgelehnt', async () => {
    mode = 'large-chunked'
    await expect(require('../server/oidcClient').discover(config())).rejects.toThrow(/too large/)
  })

  test('Discovery-Endpunkte dürfen nicht auf nicht-lokales HTTP ausweichen', async () => {
    mode = 'non-loopback'
    await expect(require('../server/oidcClient').discover(config())).rejects.toThrow(/loopback HTTP/)
  })
})
