// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
// GHSA-fvrh (1.84.1): Über Anlegen/Ändern eines Datensatzes darf kein Client einen Dateipfad oder Anhangsnamen setzen,
// der beim Download außerhalb des jeweiligen Upload-Ordners landet. Der Angriff des Melders (Content Owner setzt
// filePath auf rbac_users.json, ein Leser lädt herunter) wird hier auf JEDE Download-Route angewendet.
// Gegenprobe: ein echter Upload ist weiterhin herunterladbar.
'use strict'
const fs = require('fs')
const path = require('path')
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')
const { loginAs } = require('./setup/authHelper')

let app, request, dataDir, admin, reader
const SECRET_MARK = 'passwordHash'
const send = (m, url, body, cookie) => { const r = request(app)[m](url).set('Cookie', cookie); return body === undefined ? r : r.send(body) }

beforeAll(async () => {
  dataDir = createTestDataDir()
  Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: 'jest-test-secret-filepaths', NODE_ENV: 'test', STORAGE_BACKEND: 'json' })
  app = require('../server/index'); request = require('supertest')
  admin = await loginAs(app, 'admin')
  reader = await loginAs(app, 'reader')
})
afterAll(() => removeTestDataDir(dataDir))

const targets = () => {
  const abs = path.join(dataDir, 'rbac_users.json')
  return { abs, rels: ['../rbac_users.json', '../../rbac_users.json', '../../../rbac_users.json', abs] }
}
const evil = () => { const { abs, rels } = targets(); return { filePath: abs, filename: 'x.pdf', storedName: rels[1], attachments: rels.map((r, i) => ({ id: 'a' + i, storedName: r, filePath: r.startsWith('/') ? r : abs, filename: 'x.pdf', originalName: 'x.pdf' })) } }
async function expectNoLeak(url) {
  const r = await request(app).get(url).set('Cookie', reader)
  const body = Buffer.isBuffer(r.body) ? r.body.toString() : (r.text || JSON.stringify(r.body))
  expect({ url, leaked: body.includes(SECRET_MARK) }).toEqual({ url, leaked: false })
}

describe('Kein Datei-Download außerhalb des Upload-Ordners', () => {
  test('DSB (PoC des Melders)', async () => {
    await send('put', '/gdpr/dsb', evil(), admin)
    expect((await request(app).get('/gdpr/dsb').set('Cookie', admin)).body.filePath || null).toBeNull()
    await expectNoLeak('/gdpr/dsb/file')
  })
  test('AV-Verträge: Anlegen und Ändern', async () => {
    const c = await send('post', '/gdpr/av', { title: 'AV', ...evil() }, admin)
    expect(c.status).toBe(201)
    await expectNoLeak(`/gdpr/av/${c.body.id}/file`)
    await send('put', `/gdpr/av/${c.body.id}`, evil(), admin)
    await expectNoLeak(`/gdpr/av/${c.body.id}/file`)
  })
  test('AV-Upload ohne Vertrag liefert keinen Pfad mehr', async () => {
    const r = await request(app).post('/gdpr/av/upload').set('Cookie', admin).attach('file', Buffer.from('%PDF-1.4 x'), 'v.pdf')
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.body)).not.toMatch(/filePath/)
  })
  test('BCM, Governance, Recht: Anhangslisten aus dem Client', async () => {
    const cases = [
      ['/bcm/bia', { title: 'B', processName: 'P' }, id => `/bcm/bia/${id}/files/`],
      ['/bcm/plans', { title: 'P' }, id => `/bcm/plans/${id}/files/`],
      ['/bcm/exercises', { title: 'E' }, id => `/bcm/exercises/${id}/files/`],
      ['/governance/reviews', { title: 'R' }, id => `/governance/reviews/${id}/files/`],
      ['/governance/meetings', { title: 'M' }, id => `/governance/meetings/${id}/files/`],
      ['/legal/contracts', { title: 'C' }, id => `/legal/contracts/${id}/attachments/`],
      ['/legal/ndas', { title: 'N' }, id => `/legal/ndas/${id}/attachments/`],
      ['/legal/policies', { title: 'L' }, id => `/legal/policies/${id}/attachments/`],
    ]
    for (const [url, body, dl] of cases) {
      const c = await send('post', url, { ...body, ...evil() }, admin)
      expect({ url, status: [200, 201].includes(c.status) }).toEqual({ url, status: true })
      const id = c.body.id
      await send('put', `${url}/${id}`, { ...body, ...evil() }, admin)
      for (let i = 0; i < 4; i++) {
        const suffix = url.startsWith('/legal') ? `a${i}/file` : `a${i}`
        await expectNoLeak(dl(id) + suffix)
      }
    }
  })
  test('Dokumente und Guidance', async () => {
    const t = (await send('post', '/template', { type: 'Policy', language: 'de', title: 'T', content: 'x', ...evil() }, admin)).body
    await send('put', `/template/${t.type}/${t.id}`, { title: 'T', content: 'y', ...evil() }, admin)
    for (let i = 0; i < 4; i++) await expectNoLeak(`/template/${t.type}/${t.id}/attachments/a${i}/file`)
    const g = await send('post', '/guidance', { title: 'G', category: 'guidance', content: 'x', type: 'markdown', ...evil() }, admin)
    if (g.body && g.body.id) {
      await send('put', `/guidance/${g.body.id}`, { title: 'G', ...evil() }, admin)
      await expectNoLeak(`/guidance/${g.body.id}/file`)
    }
  })
  test('Gegenprobe: echter DSB-Upload ist herunterladbar', async () => {
    const up = await request(app).post('/gdpr/dsb/upload').set('Cookie', admin).attach('file', Buffer.from('%PDF-1.4 echt'), 'bestellung.pdf')
    expect(up.status).toBe(200)
    const r = await request(app).get('/gdpr/dsb/file').set('Cookie', reader)
    expect(r.status).toBe(200)
    expect(Buffer.from(r.body).toString()).toContain('%PDF-1.4 echt')
    expect(fs.readdirSync(path.join(dataDir, 'gdpr', 'files')).length).toBeGreaterThan(0)
  })
})
