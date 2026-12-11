// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
//
// Ratenbegrenzung für Wege ohne Anmeldung (öffentliche Vorfallmeldung, 1.84.1).
// Ohne neue Abhängigkeit, nur im Prozessspeicher (wie loginThrottle.js):
//   – je Quell-Adresse (req.ip, respektiert TRUST_PROXY): höchstens PUBLIC_REPORT_PER_IP Meldungen in PUBLIC_REPORT_WINDOW_MIN Minuten
//   – insgesamt: höchstens PUBLIC_REPORT_PER_HOUR Meldungen je Stunde (gegen verteiltes Fluten)
// Überschreitung → 429 mit Retry-After. Standardwerte lassen echte Meldungen unbehindert
// (5 je Adresse in 10 Minuten, 120 je Stunde insgesamt). Zusätzlich empfiehlt die Betriebsanleitung
// eine Begrenzung im Reverse-Proxy.

function intEnv(name, def, min, max) {
  const n = parseInt(process.env[name], 10)
  return Number.isFinite(n) && n >= min && n <= max ? n : def
}

function createLimiter({ perIp, windowMs, perHour } = {}) {
  const ipHits = new Map()      // ip -> [Zeitstempel]
  let global = []                // Zeitstempel der letzten Stunde
  const conf = () => ({
    perIp: perIp ?? intEnv('PUBLIC_REPORT_PER_IP', 5, 1, 1000),
    windowMs: windowMs ?? intEnv('PUBLIC_REPORT_WINDOW_MIN', 10, 1, 1440) * 60000,
    perHour: perHour ?? intEnv('PUBLIC_REPORT_PER_HOUR', 120, 1, 100000),
  })

  function check(ip, now = Date.now()) {
    const c = conf()
    global = global.filter(t => now - t < 3600000)
    for (const [k, arr] of ipHits) {
      const keep = arr.filter(t => now - t < c.windowMs)
      if (keep.length) ipHits.set(k, keep); else ipHits.delete(k)
    }
    const mine = ipHits.get(ip) || []
    if (mine.length >= c.perIp) return { ok: false, retryAfterMs: c.windowMs - (now - mine[0]) }
    if (global.length >= c.perHour) return { ok: false, retryAfterMs: 3600000 - (now - global[0]) }
    mine.push(now); ipHits.set(ip, mine); global.push(now)
    return { ok: true }
  }

  function middleware(req, res, next) {
    const r = check(String(req.ip || ''))
    if (r.ok) return next()
    const sec = Math.max(1, Math.ceil(r.retryAfterMs / 1000))
    res.set('Retry-After', String(sec))
    return res.status(429).json({ error: 'Too many reports. Please wait a moment and try again.', retryAfterMs: r.retryAfterMs })
  }

  function reset() { ipHits.clear(); global = [] }
  return { check, middleware, reset }
}

const reportLimiter = createLimiter()
module.exports = { createLimiter, reportLimiter }
