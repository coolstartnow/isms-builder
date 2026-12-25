'use strict'
const fs = require('fs')
const path = require('path')
const request = require('supertest')
const { createTestDataDir, removeTestDataDir } = require('./setup/testEnv')
const { loginAs } = require('./setup/authHelper')

let dataDir, app, accounts, full, readOnly, risksOnly, adminCookie

beforeAll(async () => {
  dataDir = createTestDataDir()
  fs.writeFileSync(path.join(dataDir, 'soa.json'), JSON.stringify({
    'BSI-ISMS.1': { id: 'BSI-ISMS.1', framework: 'BSI', title: 'Sicherheitsmanagement', status: 'not_started', updatedAt: '2026-01-01T00:00:00.000Z' },
  }))
  fs.writeFileSync(path.join(dataDir, 'templates.json'), JSON.stringify([
    { id: 'tpl_1', type: 'policy', title: 'Alt', attachments: [{ filename: 'a.pdf' }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  ]))
  process.env.DATA_DIR        = dataDir
  process.env.JWT_SECRET      = 'jest-test-secret-sync'
  process.env.NODE_ENV        = 'test'
  process.env.STORAGE_BACKEND = 'json'
  app = require('../server/index.js')
  accounts = require('../server/db/syncAccountStore')
  adminCookie = await loginAs(app, 'admin')

  const key = (name, permissions) => accounts.addDevice(accounts.create({ name, permissions }, 'test').id, 'Testgerät').token
  const all = { templates: 'write', soa: 'write', risks: 'write', assets: 'write', findings: 'write', guidance: 'read' }
  full      = key('Voll', all)
  readOnly  = key('Nur lesen', { templates: 'read', soa: 'read', risks: 'read', assets: 'read', findings: 'read', guidance: 'read' })
  risksOnly = key('Nur Risiken', { risks: 'write' })
})

afterAll(() => { removeTestDataDir(dataDir) })

const get  = (token, url) => request(app).get(url).set('Authorization', `Bearer ${token}`)
const push = (token, changes, protocolVersion = 2) =>
  request(app).post('/sync/push').set('Authorization', `Bearer ${token}`).send({ protocolVersion, changes })

describe('Mobile-Sync: Zugang', () => {
  test('/api/version nennt das Sync-Protokoll', async () => {
    const res = await request(app).get('/api/version')
    expect(res.body.syncProtocol).toBe(2)
  })

  test('ohne Schlüssel, mit falschem Schlüssel und mit Benutzer-Sitzung → 401', async () => {
    expect((await request(app).get('/sync/pull')).status).toBe(401)
    expect((await get('ISMS-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', '/sync/pull')).status).toBe(401)
    expect((await get('kein-schluessel', '/sync/pull')).status).toBe(401)
    // Ein angemeldeter Admin darf den Sync NICHT über seine Sitzung nutzen
    expect((await request(app).get('/sync/pull').set('Cookie', adminCookie)).status).toBe(401)
  })

  test('/sync/me liefert Name und Rechte', async () => {
    const res = await get(full, '/sync/me')
    expect(res.status).toBe(200)
    expect(res.body.name).toBe('Voll')
    expect(res.body.device).toBe('Testgerät')
    expect(res.body.permissions.guidance).toBe('read')
    expect(res.body.protocolVersion).toBe(2)
  })

  test('Schlüssel wird tolerant gelesen (Kleinschreibung, ohne Bindestriche)', async () => {
    const loose = full.toLowerCase().replace(/-/g, ' ')
    expect((await get(loose, '/sync/me')).status).toBe(200)
  })
})

describe('Mobile-Sync: Kennungen neuer Datensätze (GHSA-m8g6, Nachtrag 1.81.2)', () => {
  test('Kennungen mit Sonderzeichen werden abgelehnt, normale Kennungen angenommen', async () => {
    const evil = ["x');alert(1);//", '"><img src=x onerror=1>', 'a b', '<b>']
    const res = await push(full, { risks: [...evil, 'ok-1.A_b:2'].map(id => ({ id, title: 'T', probability: 2, impact: 2 })) })
    expect(res.status).toBe(200)
    expect(res.body.rejected.map(r => r.id).sort()).toEqual([...evil].sort())
    expect(res.body.accepted.risks.map(r => r.id)).toEqual(['ok-1.A_b:2'])
  })
})

describe('Mobile-Sync: Pull', () => {
  test('liefert nur die erlaubten Module, mit Serverzeit', async () => {
    const res = await get(risksOnly, '/sync/pull')
    expect(res.status).toBe(200)
    expect(Object.keys(res.body.modules).sort()).toEqual(['measures', 'risks'])
    expect(Number.isNaN(Date.parse(res.body.serverTime))).toBe(false)
  })

  test('ausdrücklich angefragtes, nicht erlaubtes Modul steht unter denied', async () => {
    const res = await get(risksOnly, '/sync/pull?modules=risks,soa')
    expect(res.body.denied).toEqual(['soa'])
    expect(res.body.modules.soa).toBeUndefined()
  })

  test('alle Module bei vollem Zugang', async () => {
    const res = await get(full, '/sync/pull')
    expect(Object.keys(res.body.modules).sort()).toEqual(['assets', 'findings', 'guidance', 'measures', 'risks', 'soa', 'soaFrameworks', 'templates'])
  })

  test('unbekanntes Modul / ungültiges since → 400', async () => {
    expect((await get(full, '/sync/pull?modules=gdpr')).status).toBe(400)
    expect((await get(full, '/sync/pull?since=gestern')).status).toBe(400)
  })

  test('Delta: since filtert ältere Datensätze', async () => {
    const future = new Date(Date.now() + 60000).toISOString()
    const res = await get(full, `/sync/pull?modules=risks&since=${encodeURIComponent(future)}`)
    expect(res.body.modules.risks).toEqual([])
  })
})

describe('Mobile-Sync: Push', () => {
  test('neuer Datensatz behält die Client-ID, bekommt Serverzeit und den Namen des Kontos', async () => {
    const res = await push(full, { risks: [{ id: 'risk_mobile_1', title: 'Handy-Risiko', probability: 2, impact: 3, status: 'open', updatedAt: '1999-01-01T00:00:00.000Z' }] })
    expect(res.status).toBe(200)
    const acc = res.body.accepted.risks[0]
    expect(acc.id).toBe('risk_mobile_1')
    expect(acc.updatedAt > '2000').toBe(true)
    expect(acc.createdBy).toBe('sync:Voll')
  })

  test('Update mit passendem baseUpdatedAt wird angenommen', async () => {
    const cur = (await get(full, '/sync/pull?modules=risks')).body.modules.risks.find(r => r.id === 'risk_mobile_1')
    const res = await push(full, { risks: [{ ...cur, title: 'Geändert', baseUpdatedAt: cur.updatedAt }] })
    expect(res.body.accepted.risks[0].title).toBe('Geändert')
    expect(res.body.conflicts.risks).toEqual([])
    expect(res.body.accepted.risks[0].createdAt).toBe(cur.createdAt)
  })

  test('veraltetes baseUpdatedAt oder fehlende Basis → Konflikt, Serverstand bleibt', async () => {
    const a = await push(full, { risks: [{ id: 'risk_mobile_1', title: 'Überschreibversuch', baseUpdatedAt: '2000-01-01T00:00:00.000Z' }] })
    expect(a.body.accepted.risks).toEqual([])
    expect(a.body.conflicts.risks[0].server.title).toBe('Geändert')
    const b = await push(full, { risks: [{ id: 'risk_mobile_1', title: 'ohne Basis' }] })
    expect(b.body.conflicts.risks).toHaveLength(1)
  })

  test('Soft-Delete wird als Tombstone gezogen', async () => {
    const cur = (await get(full, '/sync/pull?modules=risks')).body.modules.risks.find(r => r.id === 'risk_mobile_1')
    const del = await push(full, { risks: [{ ...cur, deletedAt: 'x', baseUpdatedAt: cur.updatedAt }] })
    expect(del.body.accepted.risks[0].deletedAt).toBeTruthy()
    const pull = await get(full, `/sync/pull?modules=risks&since=${encodeURIComponent(cur.updatedAt)}`)
    expect(pull.body.modules.risks.find(r => r.id === 'risk_mobile_1').deletedAt).toBeTruthy()
  })

  test('SoA (Map-Modul): vorhandene Kontrolle ändern', async () => {
    const c = (await get(full, '/sync/pull?modules=soa')).body.modules.soa[0]
    const res = await push(full, { soa: [{ ...c, status: 'implemented', baseUpdatedAt: c.updatedAt }] })
    expect(res.body.accepted.soa[0].status).toBe('implemented')
  })

  test('Template-Anhänge bleiben serverseitig erhalten', async () => {
    const t = (await get(full, '/sync/pull?modules=templates')).body.modules.templates[0]
    const res = await push(full, { templates: [{ ...t, title: 'Neu', attachments: [{ filename: 'evil' }], baseUpdatedAt: [t.updatedAt, t.deletedAt, t.createdAt].filter(Boolean).sort().pop() }] })
    expect(res.body.accepted.templates[0].attachments).toEqual(t.attachments || [])
  })

  test('großer Push (über 100 kB) wird nicht vom globalen Body-Limit abgewiesen', async () => {
    const big = 'x'.repeat(300 * 1024)
    const res = await push(full, { risks: [{ id: 'risk_big', title: 'Groß', description: big }] })
    expect(res.status).toBe(200)
    expect(res.body.accepted.risks).toHaveLength(1)
  })

  test('Rechte je Modul: nur lesen / nur Risiken / Guidance nie schreibbar', async () => {
    const ro = await push(readOnly, { risks: [{ id: 'risk_x', title: 'x' }] })
    expect(ro.status).toBe(200)
    expect(ro.body.rejected.map(r => r.module)).toEqual(['risks'])
    const mixed = await push(risksOnly, { risks: [{ id: 'risk_ok', title: 'ok' }], assets: [{ id: 'asset_x', name: 'x' }], guidance: [{ id: 'g_x', title: 'x' }] })
    expect(mixed.body.accepted.risks).toHaveLength(1)
    expect(mixed.body.rejected.map(r => r.module).sort()).toEqual(['assets', 'guidance'])
  })

  test('Schutz: Prototype-Pollution-IDs, falsches Protokoll, unbekanntes Modul', async () => {
    const r = await push(full, { soa: [{ id: '__proto__', polluted: true }] })
    expect(r.body.rejected).toHaveLength(1)
    expect({}.polluted).toBeUndefined()
    expect((await push(full, {}, 99)).status).toBe(409)
    expect((await push(full, { gdpr: [] })).status).toBe(400)
  })

  test('Audit-Log nennt das Sync-Konto', async () => {
    const log = JSON.parse(fs.readFileSync(path.join(dataDir, 'audit-log.json'), 'utf8'))
    expect(log.some(e => e.action === 'sync' && e.user === 'sync:Voll')).toBe(true)
  })
})

describe('Mobile-Sync: Body wird erst nach der Schlüsselprüfung gelesen (Härtung 1.84.0-beta.17)', () => {
  const raw = (url, body, token) => { const r = request(app).post(url).set('Content-Type', 'application/json'); if (token) r.set('Authorization', `Bearer ${token}`); return r.send(body) }
  const incompleteLargePush = () => request(app).post('/sync/push')
    .set('Content-Type', 'application/json')
    .set('Content-Length', String(3 * 1024 * 1024))
    .send('{"x":"')   // absichtlich unvollständig: 401 muss kommen, bevor der Rest gelesen wird

  test('Push ohne/mit falschem Schlüssel: 401 vor dem Lesen — auch bei ungültigem JSON und bei großem Body', async () => {
    expect((await raw('/sync/push', '{kaputt')).status).toBe(401)                               // früher 400 (Parser lief vor der Prüfung)
    expect((await incompleteLargePush()).status).toBe(401)   // früher: 3 MB vollständig geparst; vollständiger Upload kann hier EPIPE auslösen
    expect((await raw('/sync/push', '{kaputt', 'ISMS-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA')).status).toBe(401)
  })

  test('Einrichtung ohne Anmeldung: kleines Limit (413), ungültiges JSON → 400, falscher Code → 401', async () => {
    expect((await raw('/sync/enroll', JSON.stringify({ code: 'AAAA-AAAA-AAAA', deviceName: 'x'.repeat(8192) }))).status).toBe(413)
    expect((await raw('/sync/enroll', '{kaputt')).status).toBe(400)
    expect((await raw('/sync/enroll', JSON.stringify({ code: 'AAAA-AAAA-AAAA', deviceName: 'Test' }))).status).toBe(401)
  })

  test('Mit gültigem Schlüssel: großer Push geht weiter, tief verschachteltes JSON → 400, Server läuft weiter', async () => {
    const big = await push(full, { risks: [{ id: 'risk_big2', title: 'Groß', description: 'x'.repeat(2 * 1024 * 1024) }] })
    expect(big.status).toBe(200)   // 2 MB: weit über dem globalen 100-kB-Limit, unter den 20 MB des Sync
    expect((await raw('/sync/push', '['.repeat(5000) + ']'.repeat(5000), full)).status).toBe(400)
    expect((await get(full, '/sync/me')).status).toBe(200)
  })
})

describe('Mobile-Sync: nur JSON-Speicher', () => {
  test('mit anderem Speicher-Backend antwortet der Sync mit 501 und nennt den Grund', async () => {
    const old = process.env.STORAGE_BACKEND
    process.env.STORAGE_BACKEND = 'sqlite'            // wird bei jeder Anfrage geprüft
    try {
      for (const res of [await get(full, '/sync/pull'), await push(full, { risks: [] }), await request(app).post('/sync/enroll').send({ code: 'AAAA-AAAA-AAAA' })]) {
        expect(res.status).toBe(501)
        expect(res.body.error).toMatch(/STORAGE_BACKEND=json/)
      }
    } finally { process.env.STORAGE_BACKEND = old }
  })
})

// interne Prüfung (2026-10-24): Autorenangaben setzt der Server, nicht die App.
describe('Mobile-Sync: Autorenangaben lassen sich nicht fälschen', () => {
  test('createdBy/updatedBy/deletedBy aus der App werden ignoriert (neu und Änderung)', async () => {
    const rec = { id: 'syn5-risk', title: 'Fälschung', probability: 2, impact: 2, createdBy: 'admin', updatedBy: 'admin', deletedBy: 'admin' }
    expect((await push(full, { risks: [rec] })).status).toBe(200)
    const first = (await get(full, '/sync/pull')).body
    const r1 = findRisk(first, 'syn5-risk')
    expect(r1).toBeTruthy()
    expect(String(r1.createdBy)).toMatch(/^sync:/)
    expect(String(r1.updatedBy)).toMatch(/^sync:/)
    const again = await push(full, { risks: [{ ...rec, title: 'Fälschung 2', baseUpdatedAt: r1.updatedAt, createdBy: 'ciso', updatedBy: 'ciso' }] })
    expect(again.status).toBe(200)
    const r2 = findRisk((await get(full, '/sync/pull')).body, 'syn5-risk')
    expect(String(r2.createdBy)).toMatch(/^sync:/)
    expect(String(r2.updatedBy)).toMatch(/^sync:/)
  })
})
function findRisk(body, id) {
  const m = body.modules && body.modules.risks
  const list = Array.isArray(m) ? m : (m && (m.items || m.records || m.data)) || []
  return list.find(r => r.id === id)
}

describe('Mobile-Sync: Daten-Epoche (Härtung 1.84.0-beta.18)', () => {
  test('Abruf nennt die Epoche; sie bleibt stabil und ändert sich nach einem Datenaustausch', async () => {
    const e1 = (await get(full, '/sync/pull')).body.epoch
    expect(typeof e1).toBe('string'); expect(e1.length).toBeGreaterThan(5)
    expect((await get(full, '/sync/pull')).body.epoch).toBe(e1)
    await require('../server/reloadStores').reloadAll()   // wie nach Demo-Import/Demo-Bündel/Demo-Reset
    const e2 = (await get(full, '/sync/pull')).body.epoch
    expect(e2).not.toBe(e1)
  })

  test('Datensatz mit altem Zeitstempel: kommt per Abruf mit since NICHT, ohne since schon — deshalb braucht das Gerät die Epoche', async () => {
    const old = { id: 'risk_alt_1', title: 'Alt', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' }
    const f = path.join(dataDir, 'risks.json'); const list = JSON.parse(fs.readFileSync(f, 'utf8')); list.push(old); fs.writeFileSync(f, JSON.stringify(list))
    const since = new Date().toISOString()
    expect((await get(full, `/sync/pull?modules=risks&since=${encodeURIComponent(since)}`)).body.modules.risks.some(r => r.id === 'risk_alt_1')).toBe(false)
    expect((await get(full, '/sync/pull?modules=risks')).body.modules.risks.some(r => r.id === 'risk_alt_1')).toBe(true)
  })
})
