'use strict'

function readCookie(req, name) {
  const header = req && req.headers ? req.headers.cookie : undefined
  if (typeof header !== 'string' || typeof name !== 'string' || !name) return null
  const values = []
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue
    try { values.push(decodeURIComponent(part.slice(separator + 1).trim())) } catch { return null }
  }
  return values.length === 1 ? values[0] : null
}

module.exports = { readCookie }
