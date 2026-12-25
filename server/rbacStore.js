// © 2026 Claude Hecker — ISMS Builder V 1.29 — AGPL-3.0
// Simple JSON-file based store for local users, RBAC and per-user section metadata
const fs = require('fs')
const path = require('path')
const bcrypt = require('bcryptjs')
const sessionStore = require('./sessionStore')

const DB_ROOT = process.env.DATA_DIR || path.join(__dirname, '../data')
const DB_FILE = path.join(DB_ROOT, 'rbac_users.json')

const BCRYPT_ROUNDS = 12

function ensureDir() {
  if (!fs.existsSync(DB_ROOT)) fs.mkdirSync(DB_ROOT, { recursive: true })
}

function createSeed() {
  // Default-Passwörter werden gehasht gespeichert.
  // WICHTIG: Diese Passwörter müssen nach dem ersten Start geändert werden!
  return {
    admin: {
      username: 'admin',
      email: 'admin@example.com',
      domain: 'Global',
      role: 'admin',
      functions: ['ciso', 'dso'],
      passwordHash: bcrypt.hashSync('adminpass', BCRYPT_ROUNDS),
      totpSecret: '',
      sections: ['Guidance','Risk','Admin','Legal','Incident','Privacy','Training','Reports','Settings']
    },
    alice: {
      username: 'alice',
      email: 'alice@it.example',
      domain: 'IT',
      role: 'dept_head',
      functions: [],
      passwordHash: bcrypt.hashSync('alicepass', BCRYPT_ROUNDS),
      totpSecret: '',
      sections: ['Guidance','Risk']
    },
    bob: {
      username: 'bob',
      email: 'bob@hr.example',
      domain: 'HR',
      role: 'reader',
      functions: [],
      passwordHash: bcrypt.hashSync('bobpass', BCRYPT_ROUNDS),
      totpSecret: '',
      sections: []
    },
    // Demo-Konten für die Funktionen CISO und DSB (beide ohne Administratorrechte, getrennte Personen): zum Testen der DSB-Stellungnahme und der DSFA-Freigabe
    carla: {
      username: 'carla',
      email: 'carla@security.example',
      domain: 'Security',
      role: 'contentowner',
      functions: ['ciso'],
      passwordHash: bcrypt.hashSync('carlapass', BCRYPT_ROUNDS),
      totpSecret: '',
      sections: ['Guidance','Risk','Legal','Incident','Training','Reports','Settings']
    },
    dana: {
      username: 'dana',
      email: 'dana@privacy.example',
      domain: 'Privacy',
      role: 'contentowner',
      functions: ['dso'],
      passwordHash: bcrypt.hashSync('danapass', BCRYPT_ROUNDS),
      totpSecret: '',
      sections: ['Guidance','Legal','Incident','Privacy','Training','Reports','Settings']
    }
  }
}

function loadUsers() {
  ensureDir()
  if (!fs.existsSync(DB_FILE)) {
    const seed = createSeed()
    fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2))
    return seed
  }
  const raw = fs.readFileSync(DB_FILE, 'utf8')
  try { return JSON.parse(raw) } catch { return {} }
}

function saveUsers(data) {
  ensureDir()
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2))
}

let USERS = loadUsers()

// Passwort eines Benutzers prüfen (async, bcrypt)
// Platzhalter-Hash gleichen Aufwands: Auch für unbekannte Benutzer wird ein bcrypt-Vergleich ausgeführt, damit die Antwortzeit
// nicht verrät, ob ein Konto existiert (Benutzer-Aufzählung per Timing, GHSA-8w4w-fqgh-c4fq). Erst bei Bedarf berechnet.
// Asynchron berechnet (nicht hashSync): die erste Anmeldung blockierte sonst den Server für die Dauer eines Hashes (GHSA-gcfj).
let _dummyHash = null
const dummyHash = () => _dummyHash || (_dummyHash = bcrypt.hash(require('crypto').randomBytes(16).toString('hex'), BCRYPT_ROUNDS))

async function verifyPassword(username, plaintext) {
  const u = Object.prototype.hasOwnProperty.call(USERS, username) ? USERS[username] : null
  // GHSA-gcfj: ungültige Zeichenfolge nie an bcrypt (Blockade); gleicher Zeitaufwand wie ein unbekanntes Konto
  if (!require('./textSafe').isWellFormed(plaintext)) { await bcrypt.compare('', await dummyHash()); return false }
  if (!u || !u.passwordHash) {
    await bcrypt.compare(String(plaintext == null ? '' : plaintext), await dummyHash())
    return false
  }
  return bcrypt.compare(plaintext, u.passwordHash)
}

// Passwort-Hash setzen (z.B. nach Passwortänderung)
// mustChange: Der Administrator kennt dieses Passwort (Anfangs-/Rücksetz-Passwort) → der Nutzer muss es beim nächsten Login ändern.
// Setzt der Nutzer sein Passwort selbst, entfällt die Pflicht.
// keepJti: Sitzung, die beim Passwortwechsel bestehen bleibt (die eigene); alle übrigen Sitzungen des Kontos werden beendet.
async function setPasswordHash(username, plaintext, { mustChange = false, keepJti } = {}) {
  const hash = await bcrypt.hash(require('./textSafe').assertPassword(plaintext), BCRYPT_ROUNDS)
  if (!USERS[username]) return false
  sessionStore.revokeUser(username, keepJti)
  USERS[username].passwordHash = hash
  if (mustChange) USERS[username].mustChangePassword = true; else delete USERS[username].mustChangePassword
  saveUsers(USERS)
  return true
}

// true, solange der Nutzer ein vom Administrator vergebenes Passwort noch ändern muss
function isPasswordChangeRequired(username) {
  return Object.prototype.hasOwnProperty.call(USERS, username) && USERS[username].mustChangePassword === true
}

function getUserSections(username) {
  return (USERS[username] && USERS[username].sections) || []
}

function setUserSections(username, sections) {
  const u = USERS[username] || { username, domain: 'Global', role: 'reader' }
  const updated = { ...u, username, sections }
  USERS[username] = updated
  saveUsers(USERS)
  return { username, sections, domain: updated.domain, role: updated.role }
}

function getAllUsers() {
  // passwordHash wird NICHT nach außen gegeben
  return Object.values(USERS).map(u => ({
    username: u.username,
    email: u.email,
    sections: u.sections || [],
    domain: u.domain,
    role: u.role,
    functions: u.functions || [],
    mustChangePassword: u.mustChangePassword === true,
    oidcLinked: identitiesOf(u).length > 0
  }))
}

function getUserByUsername(username) {
  return USERS[username] || null
}

function normalizedEmail(email) {
  return String(email || '').trim().toLowerCase()
}

function getUsernamesByEmail(email) {
  const normalized = normalizedEmail(email)
  if (!normalized) return []
  return Object.values(USERS)
    .filter(u => normalizedEmail(u.email) === normalized)
    .map(u => u.username)
}

function getUsernameByEmail(email) {
  const usernames = getUsernamesByEmail(email)
  if (usernames.length > 1) {
    const error = new Error('Multiple local users have the same email')
    error.status = 409
    throw error
  }
  return usernames[0] || null
}

function assertEmailAvailable(email, exceptUsername) {
  const matches = getUsernamesByEmail(email).filter(username => username !== exceptUsername)
  if (matches.length) {
    const error = new Error('Email already exists')
    error.status = 400
    throw error
  }
}

// Secret speichern (unverified) — wird von 2faSetup.js aufgerufen
function setUserTotpSecret(username, secret) {
  if (!USERS[username]) return null
  USERS[username].totpSecret = secret
  // Secret leeren → auch verified-Flag zurücksetzen
  if (!secret) USERS[username].totpVerified = false
  saveUsers(USERS)
  return { username, totpSecret: secret }
}

// 2FA als verifiziert markieren — erst nach erfolgreichem Code-Check
function confirmTotpVerified(username) {
  if (!USERS[username]) return false
  USERS[username].totpVerified = true
  saveUsers(USERS)
  return true
}

async function createUser({ username, email, domain, role, functions, password, mustChangePassword }) {
  if (USERS[username]) throw new Error('User already exists')
  assertEmailAvailable(email, username)
  const passwordHash = await bcrypt.hash(require('./textSafe').assertPassword(password || 'changeme'), BCRYPT_ROUNDS)
  USERS[username] = {
    username, email: email || '', domain: domain || 'Global',
    role: role || 'reader', functions: Array.isArray(functions) ? functions : [],
    passwordHash, totpSecret: '', sections: [],
    ...(mustChangePassword === true ? { mustChangePassword: true } : {})
  }
  saveUsers(USERS)
  return getAllUsers().find(u => u.username === username)
}

async function updateUser(username, { email, domain, role, functions, password, mustChangePassword }, { keepJti } = {}) {
  const u = USERS[username]
  if (!u) return null
  if (email !== undefined) assertEmailAvailable(email, username)
  const before = { role: u.role, domain: u.domain, functions: JSON.stringify(u.functions || []) }
  if (email     !== undefined) u.email     = email
  if (domain    !== undefined) u.domain    = domain
  if (role      !== undefined) u.role      = role
  if (functions !== undefined) u.functions = Array.isArray(functions) ? functions : []
  // Rolle, Bereich, Funktionen oder Passwort geändert → bestehende Sitzungen enden (das Token trägt die alten Rechte)
  if (before.role !== u.role || before.domain !== u.domain || before.functions !== JSON.stringify(u.functions || []) || password) {
    sessionStore.revokeUser(username, keepJti)
  }
  if (password) {
    u.passwordHash = await bcrypt.hash(require('./textSafe').assertPassword(password), BCRYPT_ROUNDS)
    if (mustChangePassword === true) u.mustChangePassword = true; else delete u.mustChangePassword
  }
  saveUsers(USERS)
  return getAllUsers().find(uu => uu.username === username)
}

function identitiesOf(user) {
  const identities = user.oidcIdentities === undefined ? [] : user.oidcIdentities
  if (!Array.isArray(identities)) throw new Error('Invalid OIDC identity data')
  const seen = new Set()
  for (const identity of identities) {
    if (!identity || typeof identity !== 'object' || typeof identity.issuer !== 'string' || !identity.issuer ||
        typeof identity.sub !== 'string' || !identity.sub) throw new Error('Invalid OIDC identity data')
    const key = JSON.stringify([identity.issuer, identity.sub])
    if (seen.has(key)) throw new Error('Duplicate OIDC identity data')
    seen.add(key)
  }
  return identities
}

function getUserByOidcIdentity(issuer, sub) {
  if (typeof issuer !== 'string' || !issuer || typeof sub !== 'string' || !sub) throw new Error('Invalid OIDC identity')
  const matches = Object.values(USERS).filter(user =>
    identitiesOf(user).some(identity => identity.issuer === issuer && identity.sub === sub))
  if (matches.length > 1) throw new Error('OIDC identity is linked to multiple users')
  return matches[0] || null
}

function linkOidcIdentity(username, issuer, sub) {
  const user = USERS[username]
  if (!user) return null
  const existing = getUserByOidcIdentity(issuer, sub)
  if (existing && existing.username !== username) throw new Error('OIDC identity is already linked to another user')
  const identities = identitiesOf(user)
  if (identities.some(identity => identity.issuer === issuer && identity.sub !== sub)) {
    throw new Error('User is already linked to another OIDC identity for this issuer')
  }
  if (identities.some(identity => identity.issuer === issuer && identity.sub === sub)) return user
  user.oidcIdentities = [...identities, { issuer, sub, linkedAt: new Date().toISOString() }]
  saveUsers(USERS)
  sessionStore.revokeUser(username)
  return user
}

function clearOidcIdentities(username) {
  const user = USERS[username]
  if (!user) return false
  const hadIdentities = identitiesOf(user).length > 0
  if (hadIdentities) {
    delete user.oidcIdentities
    saveUsers(USERS)
    sessionStore.revokeUser(username)
  }
  return hadIdentities
}

function applyOidcAuthorization(username, authorization) {
  const user = USERS[username]
  if (!user) return null
  if (!authorization || typeof authorization.role !== 'string' || typeof authorization.domain !== 'string' ||
      !Array.isArray(authorization.functions)) {
    throw new Error('Complete OIDC role, domain and functions are required')
  }
  const next = {
    role: authorization.role,
    domain: authorization.domain,
    functions: [...authorization.functions],
  }
  const changed = next.role !== user.role || next.domain !== user.domain ||
    JSON.stringify(next.functions) !== JSON.stringify(user.functions || [])
  if (!changed) return user
  Object.assign(user, next)
  saveUsers(USERS)
  sessionStore.revokeUser(username)
  return user
}

// Alle Benutzer mit einer bestimmten Funktion finden
function getUsersByFunction(fn) {
  return Object.values(USERS)
    .filter(u => Array.isArray(u.functions) && u.functions.includes(fn))
    .map(u => ({ username: u.username, email: u.email, role: u.role, functions: u.functions || [] }))
}

function deleteUser(username) {
  if (!USERS[username]) return false
  delete USERS[username]
  sessionStore.revokeUser(username)
  saveUsers(USERS)
  return true
}

module.exports = {
  init: () => { USERS = loadUsers() },
  verifyPassword,
  setPasswordHash,
  isPasswordChangeRequired,
  getUserSections,
  setUserSections,
  getAllUsers,
  getUserByUsername,
  getUsernameByEmail,
  getUsernamesByEmail,
  getUserByOidcIdentity,
  getUsersByFunction,
  setUserTotpSecret,
  confirmTotpVerified,
  createUser,
  updateUser,
  linkOidcIdentity,
  clearOidcIdentities,
  applyOidcAuthorization,
  deleteUser
}
