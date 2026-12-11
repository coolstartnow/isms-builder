// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
// Plan W (1.84.1): Echtdaten sind nie Teil des Repos; Startschutz gegen Demo-Daten über dem Produktivbetrieb;
// Sicherung vor jedem Versionswechsel; Grundeinstellungen einer Neuinstallation.
'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')
const guard = require('../server/dataGuard')
const ROOT = path.join(__dirname, '..')

let dir
const withDir = fn => { const prev = process.env.DATA_DIR; process.env.DATA_DIR = dir; try { return fn() } finally { if (prev === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prev } }
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isms-guard-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('Docker-Image ohne Daten', () => {
  // 1.84.x: Die Demo-Startdateien bleiben in diesem Zweig im Repository (Entfernen erst mit dem nächsten Funktions-Release, sonst träfe es
  // Git-Installationen schon beim Update auf 1.84.1). Schutz hier: update.sh, Startschutz, Sicherung je Versionswechsel.
  test('Docker-Image kopiert kein data/', () => {
    const copies = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').split('\n').filter(l => /^COPY\s+(\.\/)?data\b/.test(l))
    expect(copies.every(l => /^COPY\s+(\.\/)?data\/demo-bundles\s/.test(l))).toBe(true)
  })
})

describe('Neuinstallation', () => {
  test('leeres Datenverzeichnis: Grundeinstellungen, keine Sicherung', () => {
    const r = withDir(() => guard.run('9.1.0'))
    expect(r.fresh).toBe(true)
    expect(r.backup).toBeNull()
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'org-settings.json'), 'utf8'))).toEqual({ mailRequireConfirmed: true })
    expect(fs.readFileSync(path.join(dir, '.last-version'), 'utf8').trim()).toBe('9.1.0')
  })
  test('nur Demo-Bundles (Release-Archiv) gilt als leer', () => {
    fs.mkdirSync(path.join(dir, 'demo-bundles'))
    expect(guard.isFresh(dir)).toBe(true)
  })
  test('bestehende Installation: Einstellungen bleiben unangetastet', () => {
    fs.writeFileSync(path.join(dir, 'org-settings.json'), JSON.stringify({ orgName: 'Echt GmbH' }))
    withDir(() => guard.run('9.1.0'))
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'org-settings.json'), 'utf8'))).toEqual({ orgName: 'Echt GmbH' })
  })
})

describe('Startschutz: Demo-Daten über dem Produktivbetrieb', () => {
  // Demo-Benutzerdatei aus 1.84.0 als feste Testdatei (nicht per git show: die CI checkt ohne Tags aus)
  const demoUsers = () => fs.readFileSync(path.join(__dirname, 'fixtures', 'demo-rbac_users-1.84.0.json'))
  test('Testdatei entspricht einer bekannten Demo-Startdatei', () => {
    const sha = require('crypto').createHash('sha256').update(demoUsers()).digest('hex')
    expect(require('../server/knownDemoData.json')['rbac_users.json']).toContain(sha)
  })
  test('Produktivbetrieb + Demo-Benutzerdatei aus 1.84.0 → Start verweigert, Daten unverändert', () => {
    fs.writeFileSync(path.join(dir, '.production'), 'x')
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), demoUsers())
    expect(() => withDir(() => guard.run('9.1.0'))).toThrow(expect.objectContaining({ code: 'DEMO_OVER_PRODUCTION' }))
    expect(fs.existsSync(path.join(dir, '.last-version'))).toBe(false)
  })
  test('Meldung nennt die letzte Sicherung', () => {
    fs.writeFileSync(path.join(dir, '.production'), 'x')
    fs.mkdirSync(path.join(dir, '.update-backups', '1.84.0-zu-9.1.0-2026'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), demoUsers())
    expect(() => withDir(() => guard.run('9.1.0'))).toThrow(/1\.84\.0-zu-9\.1\.0-2026/)
  })
  test('Gegenprobe: Demo-Datei ohne Produktivbetrieb (Demo-Instanz) startet', () => {
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), demoUsers())
    expect(() => withDir(() => guard.run('9.1.0'))).not.toThrow()
  })
  test('Gegenprobe: eigene Benutzerdatei im Produktivbetrieb startet', () => {
    fs.writeFileSync(path.join(dir, '.production'), 'x')
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), JSON.stringify({ admin: { username: 'admin' } }))
    expect(() => withDir(() => guard.run('9.1.0'))).not.toThrow()
  })
  test('echter Serverstart bricht mit Exit 1 ab und nennt den Grund', () => {
    fs.writeFileSync(path.join(dir, '.production'), 'x')
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), demoUsers())
    const r = spawnSync(process.execPath, ['server/index.js'], { cwd: ROOT, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, NODE_ENV: 'production', DATA_DIR: dir, PORT: '0', JWT_SECRET: 'x'.repeat(64) + 'Zq9', STORAGE_BACKEND: 'json' } })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/START ABGEBROCHEN/)
  })
})

describe('Sicherung vor Versionswechsel', () => {
  test('anderer Versionsstand: data/ wird gesichert, ohne Sicherungen und Demo-Bundles', () => {
    fs.writeFileSync(path.join(dir, 'risks.json'), '[{"id":"r1"}]')
    fs.mkdirSync(path.join(dir, 'gdpr')); fs.writeFileSync(path.join(dir, 'gdpr', 'vvt.json'), '[]')
    fs.mkdirSync(path.join(dir, 'demo-bundles')); fs.writeFileSync(path.join(dir, 'demo-bundles', 'de.json'), '{}')
    fs.writeFileSync(path.join(dir, '.last-version'), '1.84.0\n')
    const b = withDir(() => guard.run('9.1.0')).backup
    expect(path.basename(b)).toMatch(/^1\.84\.0-zu-9\.1\.0-/)
    expect(fs.readFileSync(path.join(b, 'risks.json'), 'utf8')).toBe('[{"id":"r1"}]')
    expect(fs.existsSync(path.join(b, 'gdpr', 'vvt.json'))).toBe(true)
    expect(fs.existsSync(path.join(b, 'demo-bundles'))).toBe(false)
    expect(fs.existsSync(path.join(b, '.update-backups'))).toBe(false)
  })
  test('gleiche Version: keine Sicherung', () => {
    fs.writeFileSync(path.join(dir, 'risks.json'), '[]')
    fs.writeFileSync(path.join(dir, '.last-version'), '9.1.0\n')
    expect(withDir(() => guard.run('9.1.0')).backup).toBeNull()
  })
  test('Bestandsinstallation ohne Versionsvermerk (Update von 1.84) wird gesichert', () => {
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), '{}')
    expect(path.basename(withDir(() => guard.run('9.1.0')).backup)).toMatch(/^unbekannt-zu-9\.1\.0-/)
  })
  test('nur die letzten drei Sicherungen bleiben', () => {
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), '{}')
    for (const v of ['9.1.1', '9.1.2', '9.1.3', '9.1.4', '9.1.5']) withDir(() => guard.run(v))
    const list = guard.listBackups(dir)
    expect(list).toHaveLength(guard.KEEP)
    expect(list[list.length - 1]).toMatch(/-zu-9\.1\.5-/)
  })
})

describe('Versionsprüfung nennt den passenden Update-Weg', () => {
  const uc = require('../server/updateCheck')
  afterEach(() => { delete process.env.ISMS_DOCKER })
  test('Docker: Image neu ziehen', () => {
    process.env.ISMS_DOCKER = '1'
    expect(uc.installInfo()).toMatchObject({ installType: 'docker', updateCommand: 'docker compose pull && docker compose up -d' })
  })
  test('ohne Docker: update.sh (Entwicklungsstand ist ein git-Klon)', () => {
    const i = uc.installInfo()
    expect(['git', 'archive']).toContain(i.installType)
    expect(i.updateCommand).toMatch(/^sudo bash .*scripts\/update\.sh --apply$/)
  })
  test('letzte Sicherung vor einem Versionswechsel wird gemeldet', () => {
    fs.writeFileSync(path.join(dir, 'rbac_users.json'), '{}')
    withDir(() => guard.run('7.7.7'))
    expect(withDir(() => uc.installInfo()).lastBackup.name).toMatch(/-zu-7\.7\.7-/)
  })
  test('Oberfläche zeigt Befehl und Git-Warnung nur maskiert an', () => {
    const app = fs.readFileSync(path.join(ROOT, 'ui/app.js'), 'utf8')
    const fn = app.slice(app.indexOf('function updateHowToHtml'), app.indexOf('async function runUpdateCheck'))
    expect(fn).toMatch(/escHtml\(data\.updateCommand/)
    expect(fn).toMatch(/maint_updateGitWarn/)
  })
})

describe('update.sh', () => {
  test('Syntax und Selbsttest', () => {
    expect(spawnSync('bash', ['-n', 'scripts/update.sh'], { cwd: ROOT }).status).toBe(0)
    const r = spawnSync('bash', ['scripts/update.sh', '--selftest'], { cwd: ROOT, encoding: 'utf8' })
    expect(r.stdout).toMatch(/Selbsttest bestanden/)
    expect(r.status).toBe(0)
  })
  test('ist im Release-Archiv enthalten (nicht ausgeschlossen)', () => {
    const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8')
    expect(wf).not.toMatch(/--exclude=\.?\/?scripts/)
  })
})

describe('docker-compose.yml: Datenbank-Passwort ohne Standardwert, aber nicht Pflicht ohne Profil', () => {
  // Fund 2026-12-11: `${DB_PASS:?…}` ließ jedes `docker compose pull/up` scheitern, auch ohne Datenbank-Profil.
  // Echt geprüft: mit leerem DB_PASS startet PostgreSQL nicht, MariaDB legt kein Konto ohne Passwort an.
  const yaml = require('js-yaml')
  const dc = () => yaml.load(fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8'))
  test('keine Pflicht-Interpolation (:?) und kein Standardpasswort', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8').split('\n').filter(l => !/^\s*#/.test(l)).join('\n').replace(/\s#.*$/gm, '')
    expect(raw).not.toMatch(/\$\{[A-Z_]+:\?/)
    const env = s => dc().services[s].environment.find(e => /_PASSWORD=/.test(e))
    expect(env('mariadb')).toBe('MARIADB_PASSWORD=${DB_PASS:-}')
    expect(env('postgres')).toBe('POSTGRES_PASSWORD=${DB_PASS:-}')
  })
  test('Datenbanken nur über Profile, die Anwendung ohne Profil', () => {
    const s = dc().services
    expect(s.mariadb.profiles).toEqual(['mariadb']); expect(s.postgres.profiles).toEqual(['postgres'])
    expect(s.isms.profiles).toBeUndefined()
  })
})
