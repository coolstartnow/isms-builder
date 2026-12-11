'use strict'
// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
// Nach dem Demo-Reset (Produktivbetrieb) darf die Demo-Sprachauswahl nicht mehr erscheinen und kein Demo-Bundle geladen werden
// (Meldung eines Nutzers zu 1.84: Reset → nächster Admin-Login → Sprachfenster → „English“ → Demodaten wieder im Produktivsystem).
// Gegenprobe: In einer Demo-Instanz ohne Sprachmarkierung bleibt beides wie bisher.
const fs = require('fs')
const path = require('path')
const request = require('supertest')
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')
const { loginAs } = require('./setup/authHelper')

describe('Demo-Reset: keine Demo-Sprachauswahl und kein Demo-Bundle im Produktivbetrieb', () => {
  let dataDir, app
  jest.setTimeout(120000)
  beforeAll(async () => {
    dataDir = createTestDataDir()
    Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: 'jest-test-secret-demoresetnodemolang-0123456789abcdef', NODE_ENV: 'test', STORAGE_BACKEND: 'json' })
    app = require('../server/index.js')
    await app.bootstrap?.()
  })
  afterAll(() => removeTestDataDir(dataDir))
  const langFile = () => path.join(dataDir, '.demo_lang_set')

  test('Gegenprobe Demo-Betrieb: ohne Sprachmarkierung fragt die Anmeldung nach der Sprache, das Bundle lädt', async () => {
    try { fs.unlinkSync(langFile()) } catch {}
    const l = await request(app).post('/login').send({ username: 'admin', password: 'adminpass' })
    expect(l.status).toBe(200)
    expect(l.body.needsDemoLang).toBe(true)
    expect((await request(app).get('/auth/demo-lang-needed')).body.needed).toBe(true)
    const admin = await loginAs(app, 'admin')
    expect((await request(app).post('/admin/demo-load-bundle').set('Cookie', admin).send({ lang: 'en' })).status).toBe(200)
  })

  test('nach dem Reset: Sprachmarkierung bleibt, keine Sprachauswahl, Bundle → 409, „skip“ bleibt erlaubt, Daten bleiben leer', async () => {
    const admin = await loginAs(app, 'admin')
    const reset = await request(app).post('/admin/demo-reset').set('Cookie', admin).set('X-Guide-Read', '1').send()
    expect(reset.status).toBe(200)
    expect(fs.existsSync(langFile())).toBe(true)

    // Übergabe-Login (Anfangspasswort mit Wechselpflicht) wie nach jedem Reset
    const l = await request(app).post('/login').send({ username: 'admin', password: 'adminpass' })
    expect(l.status).toBe(200)
    expect(l.body.needsDemoLang).toBe(false)
    const cookie = l.headers['set-cookie'][0].split(';')[0]
    expect((await request(app).put('/me/password').set('Cookie', cookie).send({ currentPassword: 'adminpass', newPassword: 'Ein-Neues-Passwort-88' })).status).toBe(200)

    // auch wenn die Markierung fehlt (z. B. von Hand gelöscht): im Produktivbetrieb keine Sprachauswahl
    fs.unlinkSync(langFile())
    expect((await request(app).get('/auth/demo-lang-needed')).body.needed).toBe(false)
    const l2 = await request(app).post('/login').send({ username: 'admin', password: 'Ein-Neues-Passwort-88' })
    expect(l2.status).toBe(200)
    expect(l2.body.needsDemoLang).toBe(false)
    const c2 = l2.headers['set-cookie'][0].split(';')[0]

    const load = await request(app).post('/admin/demo-load-bundle').set('Cookie', c2).send({ lang: 'en' })
    expect(load.status).toBe(409)
    expect((await request(app).get('/risks').set('Cookie', c2)).body).toEqual([])
    expect((await request(app).get('/assets').set('Cookie', c2)).body).toEqual([])
    expect((await request(app).post('/admin/demo-load-bundle').set('Cookie', c2).send({ lang: 'skip' })).status).toBe(200)
  })
})
