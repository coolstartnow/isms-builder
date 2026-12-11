// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
'use strict'
// Schutz der Echtdaten beim Start (1.84.1, Plan W). Läuft vor allen Speichern.
// 1. Neue, leere Installation (z. B. aus dem Release-Archiv): Grundeinstellungen anlegen. Der Schlüssel
//    mailRequireConfirmed wird erst ab dem nächsten Funktions-Release ausgewertet und schadet hier nicht.
// 2. Startschutz: Ist die Instanz im Produktivbetrieb und liegen Demo-Startdateien einer früheren Version in data/
//    (z. B. Quellcode-ZIP über die Anwendung entpackt), startet der Server nicht und nennt die letzte Sicherung.
// 3. Sicherung vor einem Versionswechsel: Startet eine andere Version als beim letzten Mal, wird data/ (JSON) vorher
//    nach data/.update-backups/<alt>-zu-<neu>-<Zeit>/ kopiert; die letzten drei bleiben.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const KEEP = 3
const BACKUP_DIR = '.update-backups'
const VERSION_FILE = '.last-version'
const FRESH_SETTINGS = { mailRequireConfirmed: true }
const KEY_FILES = ['rbac_users.json', 'templates.json', 'risks.json']
// Nicht mitsichern: Sicherungen selbst, große Ablagen, die sich durch einen Versionswechsel nicht ändern, und Laufzeitdateien
const SKIP = new Set([BACKUP_DIR, 'demo-bundles', 'embeddings.json', 'sessions.json', 'isms.db', 'isms.db-shm', 'isms.db-wal'])

const dataDir = () => process.env.DATA_DIR || path.join(__dirname, '../data')
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')

function isFresh(dir) {
  return !['rbac_users.json', 'org-settings.json', 'templates.json', '.production'].some(f => fs.existsSync(path.join(dir, f)))
}

/** Liefert die Dateien, die einer mitgelieferten Demo-Startdatei früherer Versionen gleichen. */
function demoFilesOverProduction(dir) {
  if (!fs.existsSync(path.join(dir, '.production'))) return []
  const known = require('./knownDemoData.json')
  return KEY_FILES.filter(f => { const p = path.join(dir, f); return fs.existsSync(p) && (known[f] || []).includes(sha(p)) })
}

function listBackups(dir) {
  const b = path.join(dir, BACKUP_DIR)
  if (!fs.existsSync(b)) return []
  // älteste zuerst (nach Anlagezeit; der Name beginnt mit der Version und taugt nicht zum Sortieren)
  return fs.readdirSync(b).filter(n => fs.statSync(path.join(b, n)).isDirectory())
    .map(n => ({ n, t: fs.statSync(path.join(b, n)).mtimeMs })).sort((x, y) => x.t - y.t || x.n.localeCompare(y.n)).map(x => x.n)
}

function backupBeforeVersionChange(dir, current, fresh = isFresh(dir)) {
  const vf = path.join(dir, VERSION_FILE)
  const last = fs.existsSync(vf) ? fs.readFileSync(vf, 'utf8').trim() : ''
  if (last === current) return null
  let target = null
  if (last || !fresh) {   // Erststart einer neuen Installation braucht keine Sicherung
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const name = `${(last || 'unbekannt').replace(/[^\w.-]/g, '_')}-zu-${current.replace(/[^\w.-]/g, '_')}-${stamp}`
    target = path.join(dir, BACKUP_DIR, name)
    fs.mkdirSync(target, { recursive: true, mode: 0o700 })
    for (const n of fs.readdirSync(dir)) {
      if (SKIP.has(n)) continue
      fs.cpSync(path.join(dir, n), path.join(target, n), { recursive: true, preserveTimestamps: true })
    }
    const all = listBackups(dir)
    for (const old of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(dir, BACKUP_DIR, old), { recursive: true, force: true })
  }
  fs.writeFileSync(vf, current + '\n')
  return target
}

/**
 * Beim Start vor allen Speichern aufrufen. Wirft bei Demo-Daten über dem Produktivbetrieb (Start abbrechen).
 * @returns {{ fresh: boolean, backup: string|null }}
 */
function run(version) {
  const dir = dataDir()
  fs.mkdirSync(dir, { recursive: true })
  const bad = demoFilesOverProduction(dir)
  if (bad.length) {
    const last = listBackups(dir).pop()
    const e = new Error(
      `[datenschutz] START ABGEBROCHEN: Diese Instanz ist im Produktivbetrieb, aber in ${dir} liegen Demo-Startdateien einer früheren Version (${bad.join(', ')}).\n` +
      '  Wahrscheinlich wurde ein Quellcode-Archiv (ZIP) oder ein alter Stand über die Anwendung entpackt. Ihre Daten wurden dadurch überschrieben.\n' +
      '  Wiederherstellen (ein Befehl, die Daten der letzten Sicherung werden zurückgespielt): sudo bash scripts/update.sh --restore\n' +
      `  Ohne Sicherung von update.sh: ${last ? `Kopie vom letzten Versionswechsel ${path.join(dir, BACKUP_DIR, last)} oder ` : ''}Ihre eigene Sicherung von data/ einspielen.\n` +
      '  Aktualisieren Sie künftig nur mit scripts/update.sh oder dem Release-Archiv (siehe docs/module-update.md bzw. Systemhandbuch „Aktualisieren (ab 1.84.1)“).\n' +
      `[data protection] START ABORTED: this instance is in production, but ${dir} contains demo start files of an earlier version (${bad.join(', ')}). ` +
      'A source archive (ZIP) was probably extracted over the application and overwrote your data. Restore it with: sudo bash scripts/update.sh --restore – then update only with scripts/update.sh or the release archive.')
    e.code = 'DEMO_OVER_PRODUCTION'
    throw e
  }
  const fresh = isFresh(dir)
  if (fresh) {
    fs.writeFileSync(path.join(dir, 'org-settings.json'), JSON.stringify(FRESH_SETTINGS, null, 2))
    console.log('[daten] Neue Installation: Grundeinstellungen gesetzt (Mails nur an bestätigte Adressen: an)')
  }
  const backup = backupBeforeVersionChange(dir, version, fresh)
  if (backup) console.log(`[daten] Versionswechsel erkannt – Daten vorher gesichert: ${backup}`)
  return { fresh, backup }
}

module.exports = { run, isFresh, demoFilesOverProduction, listBackups, backupBeforeVersionChange, KEEP, BACKUP_DIR }
