// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
//
// Frist der Lieferanten-Selbstauskunft (1.84.1): Ein Link ohne Anmeldung gilt bis zum Ende des Fälligkeitstags
// (Zeitzone des Servers). Ohne Fälligkeitsdatum gilt er unbegrenzt (wie bisher). Verlängern: neues Datum setzen.
'use strict'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// Gültiges Kalenderdatum JJJJ-MM-TT (kein 2026-02-31)
function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

// Ende des Fälligkeitstags (23:59:59.999 Serverzeit) oder null ohne Frist. Ältere Datensätze mit ISO-Zeitstempel: dessen Kalendertag.
function dueEnd(dueDate) {
  if (!dueDate || typeof dueDate !== 'string') return null
  const day = dueDate.slice(0, 10)
  if (!isValidDate(day)) return null
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, 23, 59, 59, 999)
}

// Noch offen und Frist vorbei?
function isExpired(a, at = new Date()) {
  if (!a || a.status !== 'pending') return false
  const end = dueEnd(a.dueDate)
  return !!end && at.getTime() > end.getTime()
}

module.exports = { isValidDate, dueEnd, isExpired }
