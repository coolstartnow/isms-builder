'use strict'

const {
  getConfig,
  isLoopbackHostname,
  parseAuthMapping,
  findMatchingRule,
  authorizationForUser,
  verifiedEmail,
  hasProviderMfa,
  assertMfa,
} = require('../server/oidcConfig')
const { formEncode } = require('../server/oidcClient')
const transactions = require('../server/oidcTransactionStore')
const { sanitizeExportFile } = require('../server/orgSecrets')

const ROLE_RANK = {
  reader: 1,
  revision: 1,
  editor: 2,
  dept_head: 2,
  qmb: 2,
  contentowner: 3,
  auditor: 3,
  admin: 4,
}
const complete = rule => ({ role: 'reader', domain: 'Global', functions: [], ...rule })
const originalJwtSecret = process.env.JWT_SECRET
process.env.JWT_SECRET = 'oidc-config-test-secret-0123456789abcdef'

function validEnv() {
  return {
    OIDC_ENABLED: 'true',
    NODE_ENV: 'test',
    OIDC_ISSUER: 'http://localhost:8080',
    OIDC_REDIRECT_URI: 'http://localhost:3000/auth/oidc/callback',
    OIDC_CLIENT_ID: 'client',
    OIDC_CLIENT_SECRET: 'secret',
    OIDC_AUTH_MAPPING: JSON.stringify([complete({ claim: 'groups', value: 'admins', role: 'admin' })]),
  }
}

afterAll(() => {
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET
  else process.env.JWT_SECRET = originalJwtSecret
})

describe('OIDC Claim-Mapping', () => {
  test('verschachtelte Rollen und Gruppen werden in Regelreihenfolge ausgewertet', () => {
    const mapping = parseAuthMapping([
      complete({ claim: 'groups', value: 'isms-admins', role: 'admin' }),
      complete({ claim: 'realm_access.roles', value: 'isms-editor', role: 'editor', domain: 'IT' }),
    ], ROLE_RANK)
    const claims = { groups: ['isms-admins'], realm_access: { roles: ['isms-editor'] } }
    expect(findMatchingRule(claims, mapping)).toMatchObject({ role: 'admin' })
    expect(findMatchingRule({ realm_access: { roles: ['isms-editor'] } }, mapping)).toMatchObject({ role: 'editor', domain: 'IT' })
    expect(findMatchingRule({ groups: ['unknown'] }, mapping)).toBeNull()
  })

  test('native Zitadel-Rollenobjekte werden über Projekt, Rolle und Organisation gemappt', () => {
    const claim = 'urn:zitadel:iam:org:project:project-1:roles'
    const mapping = parseAuthMapping([
      complete({ claim: `${claim}.isms-admin.org-1`, value: 'org.example', role: 'admin' }),
    ], ROLE_RANK)
    const claims = { [claim]: { 'isms-admin': { 'org-1': 'org.example' } } }
    expect(findMatchingRule(claims, mapping)).toMatchObject({ role: 'admin' })
    expect(findMatchingRule({ [claim]: { 'isms-admin': { 'org-2': 'org.example' } } }, mapping)).toBeNull()
    expect(findMatchingRule({ [claim]: { 'other-role': { 'org-1': 'org.example' } } }, mapping)).toBeNull()
  })

  test('partielle Regeln und die Vererbung bisheriger Admin-Rechte werden abgelehnt', () => {
    expect(() => parseAuthMapping([{ claim: 'groups', value: 'x', role: 'editor' }], ROLE_RANK)).toThrow(/role, domain and functions/)
    expect(() => parseAuthMapping([{ claim: 'groups', value: 'x', domain: 'Global', functions: [] }], ROLE_RANK)).toThrow(/role, domain and functions/)
    const rule = complete({ claim: 'groups', value: 'x', role: 'editor', domain: 'IT' })
    expect(authorizationForUser(rule)).toEqual({ role: 'editor', domain: 'IT', functions: [] })
  })

  test('unbekannte Rollen, Funktionen, Felder und gefährliche Claim-Pfade werden abgelehnt', () => {
    expect(() => parseAuthMapping([complete({ claim: 'roles', value: 'x', role: 'superuser' })], ROLE_RANK)).toThrow(/role/)
    expect(() => parseAuthMapping([complete({ claim: 'roles', value: 'x', functions: ['unknown'] })], ROLE_RANK)).toThrow(/unknown value/)
    expect(() => parseAuthMapping([complete({ claim: 'roles', value: 'x', role: 'admin', typo: true })], ROLE_RANK)).toThrow(/unknown field/)
    expect(() => parseAuthMapping([complete({ claim: 'roles', value: 'x', role: 'admin', sections: ['Admin'] })], ROLE_RANK)).toThrow(/unknown field: sections/)
    expect(() => parseAuthMapping([complete({ claim: '__proto__.roles', value: 'x', role: 'admin' })], ROLE_RANK)).toThrow(/claim/)
  })

  test('für die Erstverknüpfung wird eine boolesch verifizierte E-Mail verlangt', () => {
    expect(verifiedEmail({ email: 'user@example.test', email_verified: true })).toBe('user@example.test')
    expect(verifiedEmail({ email: 'user@example.test', email_verified: 'true' })).toBeNull()
    expect(verifiedEmail({ email: 'user@example.test' })).toBeNull()
  })

  test('Provider-MFA wird gemessen und bei Pflicht auch durchgesetzt', () => {
    const config = { mfaAmrValues: ['otp'], mfaAcrValues: [] }
    expect(hasProviderMfa({ amr: ['pwd', 'otp'] }, config)).toBe(true)
    expect(hasProviderMfa({ amr: ['pwd'] }, config)).toBe(false)
    expect(assertMfa({ amr: ['pwd', 'otp'] }, config, true)).toBe(true)
    expect(assertMfa({ amr: ['pwd'] }, config, true)).toBe(false)
    expect(assertMfa({ amr: ['otp'] }, { mfaAmrValues: [], mfaAcrValues: [] }, true)).toBe(false)
    expect(assertMfa({}, { mfaAmrValues: [], mfaAcrValues: [] }, false)).toBe(true)
    expect(hasProviderMfa({}, { mfaAmrValues: [], mfaAcrValues: [] })).toBe(false)
  })

  test('OIDC-Identitäten und lokale Geheimnisse werden aus Exporten entfernt', () => {
    const result = sanitizeExportFile('rbac_users.json', {
      editor: {
        username: 'editor',
        passwordHash: 'hash',
        totpSecret: 'secret',
        oidcIdentities: [{ issuer: 'https://issuer.example', sub: 'subject' }],
      },
    })
    expect(result.editor).toEqual({ username: 'editor' })
  })
})

describe('OIDC Konfiguration und Client-Härtung', () => {
  test('deaktiviert und Demo-Hosting bleiben ohne OIDC', () => {
    expect(getConfig({ OIDC_ENABLED: 'false' })).toBeNull()
    expect(getConfig({ ...validEnv(), DEMO_HOSTING: 'true' })).toBeNull()
  })

  test('Produktions-HTTP wird auch mit Override abgelehnt', () => {
    expect(() => getConfig({ ...validEnv(), NODE_ENV: 'production', OIDC_ALLOW_INSECURE_HTTP: 'true' })).toThrow(/HTTPS/)
  })

  test('HTTP außerhalb der Produktion ist auf Loopback beschränkt', () => {
    expect(() => getConfig({ ...validEnv(), NODE_ENV: 'development', OIDC_ISSUER: 'http://id.example.com', OIDC_ALLOW_INSECURE_HTTP: 'true' })).toThrow(/loopback HTTP/)
    expect(getConfig({ ...validEnv(), NODE_ENV: 'development', OIDC_ALLOW_INSECURE_HTTP: 'true' })).toMatchObject({ allowInsecureHttp: true })
  })

  test('Loopback wird nur für reservierte Namen und echte Loopback-IPs akzeptiert', () => {
    for (const host of ['localhost', 'service.localhost', '127.0.0.1', '127.8.9.10', '::1', '[::1]']) {
      expect([host, isLoopbackHostname(host)]).toEqual([host, true])
    }
    for (const host of ['127.evil.example', '127.0.0.1.evil.example', '127.0.0.1.nip.io', 'localhost.evil.example', '128.0.0.1', '::2']) {
      expect([host, isLoopbackHostname(host)]).toEqual([host, false])
    }
    expect(() => getConfig({ ...validEnv(), NODE_ENV: 'development', OIDC_ISSUER: 'http://127.evil.example', OIDC_ALLOW_INSECURE_HTTP: 'true' })).toThrow(/loopback HTTP/)
  })

  test('Client-Credentials werden nicht getrimmt und Basic-Werte werden form-kodiert', () => {
    const config = getConfig({ ...validEnv(), OIDC_CLIENT_ID: ' client ', OIDC_CLIENT_SECRET: ' secret ' })
    expect(config.clientId).toBe(' client ')
    expect(config.clientSecret).toBe(' secret ')
    expect(formEncode('a b:c/ä')).toBe('a+b%3Ac%2F%C3%A4')
  })
})

describe('OIDC Transaktionsspeicher', () => {
  afterEach(() => {
    transactions.clear()
    jest.restoreAllMocks()
  })

  test('State ist browsergebunden und single-use; ein falscher Browser verbraucht ihn nicht', () => {
    const transaction = transactions.create(60000)
    expect(transaction.state.length).toBeGreaterThanOrEqual(43)
    expect(transaction.nonce.length).toBeGreaterThanOrEqual(43)
    expect(transaction.codeVerifier.length).toBeGreaterThanOrEqual(43)
    expect(transaction.binding.length).toBeGreaterThanOrEqual(43)
    expect(transactions.consume(transaction.state, 'wrong-browser')).toBeNull()
    expect(transactions.consume(transaction.state, transaction.binding)).toMatchObject({ nonce: transaction.nonce })
    expect(transactions.consume(transaction.state, transaction.binding)).toBeNull()
  })

  test('abgelaufene Transaktionen werden nicht akzeptiert', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1000)
    const transaction = transactions.create(10)
    Date.now.mockReturnValue(1011)
    expect(transactions.consume(transaction.state, transaction.binding)).toBeNull()
  })
})
