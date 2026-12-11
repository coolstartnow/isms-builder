// Ratenbegrenzung der öffentlichen Vorfallmeldung (Weg ohne Anmeldung, 1.84.1).
const request = require('supertest')
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')

let app, dir, limiter
beforeAll(() => {
  dir = createTestDataDir()
  process.env.DATA_DIR = dir
  process.env.JWT_SECRET = 'jest-test-secret-ratelimit'
  process.env.NODE_ENV = 'test'
  process.env.STORAGE_BACKEND = 'json'
  app = require('../server/index.js')
  limiter = require('../server/publicRateLimit').reportLimiter
})
afterAll(() => removeTestDataDir(dir))
beforeEach(() => limiter.reset())

const body = i => ({ email: `r${i}@example.com`, incidentType: 'phishing', description: 'Test ' + i })

describe('createLimiter', () => {
  const { createLimiter } = require('../server/publicRateLimit')
  test('je Adresse: nach perIp gesperrt, andere Adresse frei, nach Ablauf wieder frei', () => {
    const l = createLimiter({ perIp: 2, windowMs: 1000, perHour: 100 })
    expect(l.check('a', 0).ok).toBe(true)
    expect(l.check('a', 10).ok).toBe(true)
    const r = l.check('a', 20)
    expect(r.ok).toBe(false)
    expect(r.retryAfterMs).toBe(980)
    expect(l.check('b', 30).ok).toBe(true)
    expect(l.check('a', 1001).ok).toBe(true)
  })
  test('insgesamt: perHour greift über verschiedene Adressen', () => {
    const l = createLimiter({ perIp: 10, windowMs: 1000, perHour: 3 })
    for (const ip of ['a', 'b', 'c']) expect(l.check(ip, 0).ok).toBe(true)
    expect(l.check('d', 1).ok).toBe(false)
    expect(l.check('d', 3600001).ok).toBe(true)
  })
})

describe('POST /public/incident', () => {
  test('fünf Meldungen gehen durch, die sechste von derselben Adresse bekommt 429 mit Retry-After', async () => {
    for (let i = 0; i < 5; i++) expect((await request(app).post('/public/incident').send(body(i))).status).toBe(201)
    const res = await request(app).post('/public/incident').send(body(6))
    expect(res.status).toBe(429)
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    expect(res.body.error).toMatch(/Too many reports/)
  })
  test('Fehlermeldung übersetzt (Deutsch)', async () => {
    for (let i = 0; i < 5; i++) await request(app).post('/public/incident').send(body(i))
    const res = await request(app).post('/public/incident').set('X-Lang', 'de').send(body(6))
    expect(res.status).toBe(429)
    expect(res.body.error).toMatch(/Zu viele Meldungen/)
  })
  test('gesperrte Anfrage legt keine Meldung an', async () => {
    const store = require('../server/db/publicIncidentStore')
    for (let i = 0; i < 5; i++) await request(app).post('/public/incident').send(body(i))
    const before = (await store.getAll()).length
    await request(app).post('/public/incident').send(body(9))
    expect((await store.getAll()).length).toBe(before)
  })
})
