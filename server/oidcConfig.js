'use strict'

const net = require('net')

const FUNCTION_NAMES = new Set([
  'ciso', 'dso', 'qmb', 'bcm_manager', 'dept_head', 'auditor', 'admin_notify', 'revision',
])
const AUTH_METHODS = new Set(['client_secret_basic', 'client_secret_post', 'none'])
const ASYMMETRIC_ALGS = new Set([
  'RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512',
  'PS256', 'PS384', 'PS512', 'EdDSA',
])
const FORBIDDEN_CLAIM_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])

class OidcConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'OidcConfigError'
  }
}

function requiredString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new OidcConfigError(`${name} is required`)
  return value.trim()
}

function requiredCredential(value, name) {
  if (typeof value !== 'string' || !value) throw new OidcConfigError(`${name} is required`)
  return value
}

function isLoopbackHostname(hostname) {
  const host = String(hostname || '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  const family = net.isIP(address)
  return (family === 4 && address.split('.')[0] === '127') || (family === 6 && address === '::1')
}

function commaList(value) {
  return String(value || '').split(',').map(v => v.trim()).filter(Boolean)
}

function positiveInteger(value, fallback, name, min, max) {
  if (value === undefined || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new OidcConfigError(`${name} must be an integer between ${min} and ${max}`)
  }
  return parsed
}

function validateUrl(value, name, allowInsecureHttp) {
  let url
  try { url = new URL(value) } catch { throw new OidcConfigError(`${name} must be a valid URL`) }
  if (!['http:', 'https:'].includes(url.protocol)) throw new OidcConfigError(`${name} must use HTTP(S)`)
  if (url.username || url.password || url.hash || url.search) throw new OidcConfigError(`${name} must not contain credentials, query or fragment`)
  if (url.protocol === 'http:' && (!allowInsecureHttp || !isLoopbackHostname(url.hostname))) {
    throw new OidcConfigError(`${name} requires HTTPS, or loopback HTTP outside production with OIDC_ALLOW_INSECURE_HTTP=true`)
  }
  return value
}

function stringArray(value, name, allowed) {
  if (!Array.isArray(value)) throw new OidcConfigError(`${name} must be an array`)
  const result = value.map(item => {
    if (typeof item !== 'string' || !item.trim() || item.length > 100) throw new OidcConfigError(`${name} contains an invalid value`)
    if (allowed && !allowed.has(item)) throw new OidcConfigError(`${name} contains an unknown value: ${item}`)
    return item
  })
  if (new Set(result).size !== result.length) throw new OidcConfigError(`${name} must not contain duplicates`)
  return result
}

function parseAuthMapping(raw, roleRank) {
  if (raw === undefined || raw === null || raw === '') return []
  let rules
  try { rules = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { throw new OidcConfigError('OIDC_AUTH_MAPPING must be valid JSON') }
  if (!Array.isArray(rules)) throw new OidcConfigError('OIDC_AUTH_MAPPING must be a JSON array')

  const allowedKeys = new Set(['claim', 'value', 'role', 'domain', 'functions'])
  return rules.map((rule, index) => {
    const prefix = `OIDC_AUTH_MAPPING[${index}]`
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new OidcConfigError(`${prefix} must be an object`)
    for (const key of Object.keys(rule)) if (!allowedKeys.has(key)) throw new OidcConfigError(`${prefix} has an unknown field: ${key}`)

    const claim = requiredString(rule.claim, `${prefix}.claim`)
    const segments = claim.split('.')
    if (segments.some(segment => !segment || FORBIDDEN_CLAIM_SEGMENTS.has(segment))) throw new OidcConfigError(`${prefix}.claim is invalid`)
    if (typeof rule.value !== 'string' || !rule.value.trim()) throw new OidcConfigError(`${prefix}.value must be a non-empty string`)

    const authFields = ['role', 'domain', 'functions'].filter(field => Object.prototype.hasOwnProperty.call(rule, field))
    if (authFields.length !== 3) throw new OidcConfigError(`${prefix} must define role, domain and functions`)

    const normalized = { claim, value: rule.value }
    if (Object.prototype.hasOwnProperty.call(rule, 'role')) {
      if (typeof rule.role !== 'string' || !Number.isFinite(roleRank[rule.role])) throw new OidcConfigError(`${prefix}.role is not a valid local role`)
      normalized.role = rule.role
    }
    if (Object.prototype.hasOwnProperty.call(rule, 'domain')) {
      normalized.domain = requiredString(rule.domain, `${prefix}.domain`)
      if (normalized.domain.length > 80) throw new OidcConfigError(`${prefix}.domain is too long`)
    }
    if (Object.prototype.hasOwnProperty.call(rule, 'functions')) normalized.functions = stringArray(rule.functions, `${prefix}.functions`, FUNCTION_NAMES)
    return normalized
  })
}

function getConfig(env = process.env) {
  if (env.OIDC_ENABLED !== 'true' || env.DEMO_HOSTING === 'true') return null

  const allowInsecureHttp = env.NODE_ENV !== 'production' && (env.OIDC_ALLOW_INSECURE_HTTP === 'true' || env.NODE_ENV === 'test')
  const issuer = validateUrl(requiredString(env.OIDC_ISSUER, 'OIDC_ISSUER'), 'OIDC_ISSUER', allowInsecureHttp)
  const redirectUri = validateUrl(requiredString(env.OIDC_REDIRECT_URI, 'OIDC_REDIRECT_URI'), 'OIDC_REDIRECT_URI', allowInsecureHttp)
  const clientId = requiredCredential(env.OIDC_CLIENT_ID, 'OIDC_CLIENT_ID')
  const tokenEndpointAuthMethod = env.OIDC_TOKEN_ENDPOINT_AUTH_METHOD || 'client_secret_basic'
  if (!AUTH_METHODS.has(tokenEndpointAuthMethod)) throw new OidcConfigError('OIDC_TOKEN_ENDPOINT_AUTH_METHOD is invalid')

  let clientSecret = ''
  if (tokenEndpointAuthMethod !== 'none') clientSecret = requiredCredential(env.OIDC_CLIENT_SECRET, 'OIDC_CLIENT_SECRET')

  const scopes = String(env.OIDC_SCOPES || 'openid profile email').split(/\s+/).map(v => v.trim()).filter(Boolean)
  if (!scopes.includes('openid')) throw new OidcConfigError('OIDC_SCOPES must include openid')

  const idTokenAlgs = commaList(env.OIDC_ID_TOKEN_ALGS || 'RS256,ES256,PS256,EdDSA')
  if (!idTokenAlgs.length || idTokenAlgs.some(alg => !ASYMMETRIC_ALGS.has(alg))) throw new OidcConfigError('OIDC_ID_TOKEN_ALGS contains an unsupported algorithm')

  const authMapping = parseAuthMapping(env.OIDC_AUTH_MAPPING, require('./auth').ROLE_RANK)
  if (!authMapping.length) throw new OidcConfigError('OIDC_AUTH_MAPPING must contain at least one rule')

  return {
    issuer,
    clientId,
    clientSecret,
    redirectUri,
    scopes: scopes.join(' '),
    tokenEndpointAuthMethod,
    idTokenAlgs,
    authMapping,
    allowInsecureHttp,
    timeoutMs: positiveInteger(env.OIDC_HTTP_TIMEOUT_MS, 10000, 'OIDC_HTTP_TIMEOUT_MS', 1000, 60000),
    transactionTtlMs: positiveInteger(env.OIDC_TRANSACTION_TTL_SECONDS, 600, 'OIDC_TRANSACTION_TTL_SECONDS', 30, 3600) * 1000,
    mfaAmrValues: commaList(env.OIDC_MFA_AMR_VALUES),
    mfaAcrValues: commaList(env.OIDC_MFA_ACR_VALUES),
  }
}

function getClaim(claims, path) {
  let value = claims
  for (const segment of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, segment)) return undefined
    value = value[segment]
  }
  return value
}

function findMatchingRule(claims, mapping) {
  for (const rule of mapping) {
    const claimed = getClaim(claims, rule.claim)
    const values = Array.isArray(claimed) ? claimed : [claimed]
    if (values.some(value => typeof value === 'string' && value === rule.value)) return rule
  }
  return null
}

function authorizationForUser(rule) {
  return {
    role: rule.role,
    domain: rule.domain,
    functions: [...rule.functions],
  }
}

function verifiedEmail(claims) {
  if (claims.email_verified !== true || typeof claims.email !== 'string' || !claims.email.trim()) return null
  return claims.email.trim()
}

function hasProviderMfa(claims, config) {
  const checks = []
  if (config.mfaAmrValues.length) {
    const amr = Array.isArray(claims.amr) ? claims.amr : []
    checks.push(config.mfaAmrValues.some(value => amr.includes(value)))
  }
  if (config.mfaAcrValues.length) checks.push(config.mfaAcrValues.includes(claims.acr))
  return checks.length > 0 && checks.every(Boolean)
}

function assertMfa(claims, config, required) {
  return !required || hasProviderMfa(claims, config)
}

module.exports = {
  OidcConfigError,
  getConfig,
  parseAuthMapping,
  isLoopbackHostname,
  getClaim,
  findMatchingRule,
  authorizationForUser,
  verifiedEmail,
  hasProviderMfa,
  assertMfa,
}
