// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
'use strict'
// GHSA-gcfj (1.84.1): bcryptjs 2.4.3 rechnet bei einem einzelnen (ungepaarten) Surrogat im Passwort rund 4 s synchron
// und blockiert dabei den ganzen Server. Solche Texte kommen nicht in die Nähe von bcrypt.
// Eigene Prüfung statt String.prototype.isWellFormed(): explizit und unabhängig von der Node-Version testbar.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const isWellFormed = s => typeof s === 'string' && !LONE_SURROGATE.test(s)

/** Prüft ein Passwort, bevor es gehasht wird; wirft 400-fähigen Fehler. */
function assertPassword(pw) {
  if (!isWellFormed(pw)) { const e = new Error('Invalid password'); e.code = 'INVALID_PASSWORD'; e.status = 400; throw e }
  return pw
}

module.exports = { isWellFormed, assertPassword }
