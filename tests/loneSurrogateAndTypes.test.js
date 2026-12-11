// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
// GHSA-gcfj (1.84.1): Ein einzelnes Surrogat im Passwort ließ bcryptjs 2.4.3 rund 4 s synchron rechnen (Server blockiert,
// ohne Anmeldung auslösbar). Fehlende Typprüfungen auf öffentlichen Routen führten zu 500 statt 400.
// Die PoC-Anfragen des Melders 1:1; Gegenproben: normale Passwörter mit Umlauten und Emoji funktionieren weiter.
'use strict'
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')
const { loginAs } = require('./setup/authHelper')
const { isWellFormed } = require('../server/textSafe')

let app, request, dataDir, admin
const FAST_MS = 1500
const timed = async fn => { const t = Date.now(); const r = await fn(); return { r, ms: Date.now() - t } }

beforeAll(async () => {
  dataDir = createTestDataDir()
  Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: 'jest-test-secret-surrogate', NODE_ENV: 'test', STORAGE_BACKEND: 'json' })
  app = require('../server/index'); request = require('supertest')
  admin = await loginAs(app, 'admin')
})
afterAll(() => removeTestDataDir(dataDir))

describe('Prüffunktion', () => {
  test('einzelne Surrogate werden erkannt, Paare (Emoji) nicht', () => {
    for (const bad of ['\ud800', 'abc\ud83d', 'abcdefgh\udc00', '\udc00x\ud800']) expect(isWellFormed(bad)).toBe(false)
    for (const ok of ['', 'adminpass', 'Grüße-ß-Ä', 'pässwörd😀🔐', '日本語']) expect(isWellFormed(ok)).toBe(true)
    for (const notStr of [null, undefined, 1, {}, []]) expect(isWellFormed(notStr)).toBe(false)
  })
})

describe('Keine Blockade durch Passwörter mit einzelnem Surrogat', () => {
  test('POST /login (bekannter und unbekannter Benutzer): keine Anmeldung, Server antwortet parallel weiter (PoC)', async () => {
    for (const body of [{ email: 'admin@test.local', password: '\ud800' }, { username: 'x', password: 'abc\ud83d' }]) {
      const login = request(app).post('/login').send(body)
      const p = login.then(r => r)
      await new Promise(r => setTimeout(r, 30))
      const { r: other, ms } = await timed(() => request(app).get('/auth/language-config'))
      expect(other.status).toBe(200)
      expect(ms).toBeLessThan(500)        // vorher 3–4 s Wartezeit für alle anderen Anfragen
      expect([400, 401, 429]).toContain((await p).status)
    }
  })
  test('PUT /me/password und Benutzerverwaltung: 400, schnell', async () => {
    // aktuelles Passwort ungültig: läuft absichtlich durch einen normalen Vergleich (Zeitgleichheit) – geprüft wird,
    // dass andere Anfragen dabei nicht blockiert werden, nicht die eigene Dauer (unter Last > 1,5 s)
    const pa = request(app).put('/me/password').set('Cookie', admin).send({ currentPassword: '\ud800', newPassword: 'Neu-Pass-123!' }).then(r => r)
    await new Promise(r => setTimeout(r, 30))
    const other = await timed(() => request(app).get('/auth/language-config'))
    expect(other.r.status).toBe(200); expect(other.ms).toBeLessThan(500)
    expect([400, 401]).toContain((await pa).status)
    const b = await timed(() => request(app).put('/me/password').set('Cookie', admin).send({ currentPassword: 'adminpass', newPassword: 'abcdefgh\udc00' }))
    expect(b.ms).toBeLessThan(FAST_MS); expect(b.r.status).toBe(400)
    const c = await timed(() => request(app).put('/admin/users/reader').set('Cookie', admin).send({ password: 'abcdefgh\udc00' }))
    expect(c.ms).toBeLessThan(FAST_MS); expect(c.r.status).toBe(400)
    const d = await timed(() => request(app).post('/admin/users').set('Cookie', admin).send({ username: 'surr', email: 'surr@test.local', role: 'reader', password: 'x\ud800yyyyyyyy' }))
    expect(d.ms).toBeLessThan(FAST_MS); expect(d.r.status).toBe(400)
  })
  test('Gegenprobe: Passwort mit Umlauten und Emoji setzen und anmelden', async () => {
    const pw = 'Grüße-😀-Pass-123!'
    expect((await request(app).put('/admin/users/reader').set('Cookie', admin).send({ password: pw })).status).toBe(200)
    expect((await request(app).post('/login').send({ email: 'reader@test.local', password: pw })).status).toBe(200)
  })
})

describe('Typprüfung öffentlicher Routen (400 statt 500)', () => {
  test('POST /public/incident mit Liste, Zahl, Objekt', async () => {
    for (const email of [['a@b.c'], 5, { a: 1 }]) {
      expect((await request(app).post('/public/incident').send({ email, incidentType: 'malware', description: 'x' })).status).toBe(400)
    }
    expect((await request(app).post('/public/incident').send({ email: 'a@b.c', incidentType: 'malware', description: ['x'] })).status).toBe(400)
  })
  test('Gegenprobe: normale Vorfallmeldung', async () => {
    expect((await request(app).post('/public/incident').send({ email: 'a@b.c', incidentType: 'malware', description: 'Echte Meldung' })).status).toBe(201)
  })
  test('Bestätigungsseite: lang[toString], recipientName als Liste/Objekt', async () => {
    expect((await request(app).get('/ack/abcdefgh12?lang[toString]=1')).status).toBeLessThan(500)
    expect((await request(app).post('/ack/abcdefgh12?lang[toString]=1').type('form').send('recipientName=a')).status).toBeLessThan(500)
    expect((await request(app).post('/ack/abcdefgh12').type('form').send('recipientName=a&recipientName=b')).status).toBe(400)
  })
  test('POST /sync/enroll mit Objekt als Code', async () => {
    const r = await request(app).post('/sync/enroll').send({ code: { toString: 1 } })
    expect(r.status).toBeGreaterThanOrEqual(400); expect(r.status).toBeLessThan(500)
  })
})
