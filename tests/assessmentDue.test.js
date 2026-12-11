// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
// Frist der Lieferanten-Selbstauskunft (1.84.1): Link ohne Anmeldung gilt bis zum Ende des Fälligkeitstags,
// danach 410 (Ansehen und Absenden, auch per direktem POST); Verlängern öffnet denselben Link wieder;
// Briefkasten: nach Fristende abgegebene Antworten werden nicht übernommen.
'use strict'
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')

let app, request, dataDir
beforeAll(() => {
  dataDir = createTestDataDir()
  process.env.DATA_DIR = dataDir
  process.env.JWT_SECRET = 'jest-test-secret-assessmentdue'
  process.env.NODE_ENV = 'test'
  process.env.STORAGE_BACKEND = 'json'
  app     = require('../server/index')
  request = require('supertest')
})
afterAll(() => { removeTestDataDir(dataDir) })

const due = require('../server/assessmentDue')
const day = offset => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const login = (email, pw) => request(app).post('/login').send({ email, password: pw }).then(r => r.headers['set-cookie'])
let editor, reader, supplierId
beforeAll(async () => {
  editor = await login('editor@test.local', 'editorpass')
  reader = await login('reader@test.local', 'readerpass')
  const s = await request(app).post('/suppliers').set('Cookie', editor).send({ name: 'Frist-Lieferant', type: 'software', criticality: 'high', status: 'active', country: 'DE' })
  supplierId = s.body.id
})
const create = dueDate => request(app).post('/assessments').set('Cookie', editor).send({ supplierId, language: 'en', ...(dueDate !== undefined ? { dueDate } : {}) })

describe('assessmentDue (Logik)', () => {
  test('Kalenderdaten werden streng geprüft', () => {
    expect(due.isValidDate('2026-12-31')).toBe(true)
    for (const bad of ['2026-02-31', '2026-13-01', '31.12.2026', '2026-1-1', '', null, 20261231, '2026-12-31T00:00']) expect(due.isValidDate(bad)).toBe(false)
  })
  test('gilt bis zum Ende des Fälligkeitstags; ohne Datum nie abgelaufen; nur offene Fragebögen', () => {
    const a = { status: 'pending', dueDate: '2026-12-10' }
    expect(due.isExpired(a, new Date(2026, 11, 10, 23, 59, 59))).toBe(false)
    expect(due.isExpired(a, new Date(2026, 11, 11, 0, 0, 0))).toBe(true)
    expect(due.isExpired({ status: 'pending', dueDate: '' }, new Date(2099, 0, 1))).toBe(false)
    expect(due.isExpired({ status: 'submitted', dueDate: '2000-01-01' })).toBe(false)
  })
})

describe('Öffentlicher Link und Frist', () => {
  test('heute fällig: Link offen; gestern fällig: 410 für Ansehen und Absenden, nichts gespeichert', async () => {
    const open = (await create(day(0))).body
    expect((await request(app).get(`/supplier-assessment/${open.token}`)).status).toBe(200)
    const late = (await create(day(-1))).body
    const g = await request(app).get(`/supplier-assessment/${late.token}`)
    expect(g.status).toBe(410)
    expect(g.text).toMatch(/deadline for this questionnaire has passed/)
    const p = await request(app).post(`/supplier-assessment/${late.token}`).type('form').send({ q1: 'yes' })
    expect(p.status).toBe(410)
    const after = await request(app).get(`/assessments/${late.id}`).set('Cookie', editor)
    expect(after.body.status).toBe('pending')
    expect(after.body.answers).toEqual([])
    // 1.84.1: kein Feld „expired“ in der Liste (Kennzeichnung und Verlängern gibt es erst im nächsten Funktions-Release)
  })
  test('ohne Fälligkeitsdatum bleibt der Link offen', async () => {
    const a = (await create()).body
    expect((await request(app).get(`/supplier-assessment/${a.token}`)).status).toBe(200)
  })
})
