'use strict'

const fs = require('fs')
const path = require('path')
const express = require('express')
const router = express.Router()
const { signToken } = require('../auth')
const productionState = require('../productionState')
const {
  getConfig,
  findMatchingRule,
  authorizationForUser,
  verifiedEmail,
  hasProviderMfa,
  assertMfa,
} = require('../oidcConfig')
const transactions = require('../oidcTransactionStore')
const oidcClient = require('../oidcClient')
const { readCookie } = require('../cookie')

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../../data')
const FLAG_FILE = path.join(DATA_DIR, '.demo_reset_done')
const DEMO_LANG_FILE = path.join(DATA_DIR, '.demo_lang_set')
const TRANSACTION_COOKIE = 'oidc_txn'
// OIDC-Returns sind Top-Level-Navigationen. Lax lässt das neue Cookie beim sofortigen Folge-Redirect mit senden.
const SESSION_COOKIE_SAME_SITE = 'lax'

function transactionCookieOptions(config) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: new URL(config.redirectUri).protocol === 'https:',
    path: '/auth/oidc',
    maxAge: config.transactionTtlMs,
  }
}

function clearTransactionCookie(res, config) {
  const options = transactionCookieOptions(config)
  delete options.maxAge
  res.clearCookie(TRANSACTION_COOKIE, options)
}

function readTransactionCookie(req) {
  return readCookie(req, TRANSACTION_COOKIE)
}

function loginError(res, error) {
  const message = error && error.message ? error.message : 'Unknown OIDC error'
  console.warn('[oidc] Login fehlgeschlagen:', message.slice(0, 200))
  return res.redirect('/ui/login.html?oidc_error=1')
}

router.get('/auth/oidc/config', (req, res) => {
  try {
    const config = getConfig()
    res.json({ enabled: Boolean(config) })
  } catch (error) {
    console.warn('[oidc] Konfiguration ungültig:', error.message.slice(0, 200))
    res.status(503).json({ error: 'OIDC is not available' })
  }
})

router.get('/auth/oidc/start', async (req, res) => {
  let config
  try { config = getConfig() } catch (error) { return loginError(res, error) }
  if (!config) return res.status(404).json({ error: 'Not found' })

  try {
    const metadata = await oidcClient.discover(config)
    const transaction = transactions.create(config.transactionTtlMs)
    const authorizationUrl = oidcClient.authorizationUrl(config, metadata, transaction)
    res.cookie(TRANSACTION_COOKIE, transaction.binding, transactionCookieOptions(config))
    return res.redirect(authorizationUrl)
  } catch (error) {
    clearTransactionCookie(res, config)
    return loginError(res, error)
  }
})

router.get('/auth/oidc/callback', async (req, res) => {
  let config
  try { config = getConfig() } catch (error) {
    res.clearCookie(TRANSACTION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/auth/oidc' })
    return loginError(res, error)
  }
  if (!config) {
    res.clearCookie(TRANSACTION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/auth/oidc' })
    return res.status(404).json({ error: 'Not found' })
  }
  const secureCookie = new URL(config.redirectUri).protocol === 'https:'
  if (secureCookie && !req.secure && process.env.NODE_ENV === 'production') {
    clearTransactionCookie(res, config)
    return loginError(res, new Error('OIDC HTTPS proxy configuration mismatch'))
  }
  try {
    const transaction = transactions.consume(req.query.state, readTransactionCookie(req))
    if (!transaction) throw new Error('Invalid or expired OIDC state')
    clearTransactionCookie(res, config)

    const metadata = await oidcClient.discover(config)
    const { claims, idTokenClaims } = await oidcClient.exchangeCode(config, metadata, transaction, req.query)
    const rbac = require('../rbacStore')
    let user = rbac.getUserByOidcIdentity(config.issuer, claims.sub)
    const rule = findMatchingRule(claims, config.authMapping)
    if (!rule) {
      if (user) {
        require('../sessionStore').revokeUser(user.username)
        res.clearCookie('sm_session', { httpOnly: true, sameSite: SESSION_COOKIE_SAME_SITE, path: '/', secure: secureCookie })
      }
      throw new Error('No OIDC authorization mapping matched')
    }

    const orgConfig = await require('../db/orgSettingsStore').get()
    if (!assertMfa(idTokenClaims, config, orgConfig.require2FA === true)) throw new Error('OIDC MFA policy is not satisfied')
    const mfaVerified = hasProviderMfa(idTokenClaims, config)

    if (!user) {
      const email = verifiedEmail(claims)
      if (!email) throw new Error('A verified email is required for initial OIDC linking')
      const usernames = rbac.getUsernamesByEmail(email)
      if (usernames.length !== 1) throw new Error('OIDC account linking requires exactly one local user')
      user = rbac.linkOidcIdentity(usernames[0], config.issuer, claims.sub)
      if (!user) throw new Error('OIDC account linking failed')
    }

    user = rbac.applyOidcAuthorization(user.username, authorizationForUser(rule))
    if (!user) throw new Error('OIDC authorization could not be applied')

    const token = signToken({
      username: user.username,
      role: user.role,
      domain: user.domain,
      functions: user.functions || [],
      authSource: 'oidc',
      mfaVerified,
    })
    res.cookie('sm_session', token, { httpOnly: true, sameSite: SESSION_COOKIE_SAME_SITE, path: '/', secure: secureCookie })

    let needsDemoLang = false
    if (user.role === 'admin') {
      if (fs.existsSync(FLAG_FILE)) {
        try { fs.unlinkSync(FLAG_FILE) } catch {}
      }
      needsDemoLang = !fs.existsSync(DEMO_LANG_FILE) && !productionState.isProduction()
    }
    if (needsDemoLang) return res.redirect('/ui/login.html?demo_lang=1')
    return res.redirect('/ui/index.html')
  } catch (error) {
    return loginError(res, error)
  }
})

module.exports = router
