'use strict'

const crypto = require('crypto')
const { isLoopbackHostname } = require('./oidcConfig')

const discoveryCache = new Map()
const jwksCache = new Map()
const DISCOVERY_TTL_MS = 5 * 60 * 1000
const MAX_RESPONSE_BYTES = 1024 * 1024
let josePromise

class OidcError extends Error {
  constructor(message) {
    super(message)
    this.name = 'OidcError'
  }
}

function loadJose() {
  if (!josePromise) josePromise = import('jose')
  return josePromise
}

function validateEndpoint(value, name, config) {
  if (typeof value !== 'string' || !value) throw new OidcError(`${name} is missing`)
  let url
  try { url = new URL(value) } catch { throw new OidcError(`${name} is invalid`) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new OidcError(`${name} is invalid`)
  if (url.protocol === 'http:' && (!config.allowInsecureHttp || !isLoopbackHostname(url.hostname))) throw new OidcError(`${name} requires HTTPS or loopback HTTP outside production`)
  return value
}

async function readLimited(response) {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) throw new OidcError('OIDC response is too large')
  if (!response.body) {
    const text = await response.text()
    if (text.length > MAX_RESPONSE_BYTES) throw new OidcError('OIDC response is too large')
    return text
  }

  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new OidcError('OIDC response is too large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function fetchJson(url, options, config) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs) })
  const text = await readLimited(response)
  if (!response.ok) throw new OidcError(`OIDC endpoint returned HTTP ${response.status}`)
  try { return JSON.parse(text) } catch { throw new OidcError('OIDC endpoint returned invalid JSON') }
}

async function fetchJwksResponse(url, options) {
  const response = await fetch(url, {
    method: 'GET',
    headers: options.headers,
    signal: options.signal,
    redirect: 'error',
  })
  const text = await readLimited(response)
  const nullBody = [204, 205, 304].includes(response.status)
  return new Response(nullBody ? null : text, {
    status: response.status,
    headers: { 'content-type': response.headers.get('content-type') || 'application/json' },
  })
}

async function discover(config) {
  const cached = discoveryCache.get(config.issuer)
  if (cached && cached.expiresAt > Date.now()) return cached.promise
  if (cached) discoveryCache.delete(config.issuer)

  const promise = (async () => {
    const wellKnown = `${config.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
    const metadata = await fetchJson(wellKnown, { headers: { accept: 'application/json' } }, config)
    if (!metadata || metadata.issuer !== config.issuer) throw new OidcError('OIDC issuer mismatch')

    for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
      validateEndpoint(metadata[field], field, config)
    }
    if (metadata.userinfo_endpoint) validateEndpoint(metadata.userinfo_endpoint, 'userinfo_endpoint', config)
    if (Array.isArray(metadata.token_endpoint_auth_methods_supported) && !metadata.token_endpoint_auth_methods_supported.includes(config.tokenEndpointAuthMethod)) {
      throw new OidcError('OIDC token endpoint auth method is not supported')
    }
    if (Array.isArray(metadata.response_types_supported) && !metadata.response_types_supported.includes('code')) {
      throw new OidcError('OIDC response type code is not supported')
    }
    if (Array.isArray(metadata.code_challenge_methods_supported) && !metadata.code_challenge_methods_supported.includes('S256')) {
      throw new OidcError('OIDC PKCE method S256 is not supported')
    }
    return metadata
  })()

  discoveryCache.set(config.issuer, { promise, expiresAt: Date.now() + DISCOVERY_TTL_MS })
  try { return await promise } catch (error) {
    discoveryCache.delete(config.issuer)
    throw error
  }
}

function authorizationUrl(config, metadata, transaction) {
  const codeChallenge = crypto.createHash('sha256').update(transaction.codeVerifier).digest('base64url')
  const url = new URL(metadata.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.clientId)
  url.searchParams.set('redirect_uri', config.redirectUri)
  url.searchParams.set('scope', config.scopes)
  url.searchParams.set('state', transaction.state)
  url.searchParams.set('nonce', transaction.nonce)
  url.searchParams.set('code_challenge', codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

async function remoteJwks(config, metadata) {
  const key = `${config.issuer}|${metadata.jwks_uri}`
  if (!jwksCache.has(key)) {
    const jose = await loadJose()
    jwksCache.set(key, jose.createRemoteJWKSet(new URL(metadata.jwks_uri), {
      timeoutDuration: config.timeoutMs,
      [jose.customFetch]: fetchJwksResponse,
    }))
  }
  return jwksCache.get(key)
}

function formEncode(value) {
  return new URLSearchParams({ value }).toString().slice('value='.length)
}

async function exchangeCode(config, metadata, transaction, params) {
  if (params.error || typeof params.code !== 'string' || !params.code) throw new OidcError('OIDC authorization failed')

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    code_verifier: transaction.codeVerifier,
  })
  const headers = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }
  if (config.tokenEndpointAuthMethod === 'client_secret_basic') {
    const username = formEncode(config.clientId)
    const password = formEncode(config.clientSecret)
    headers.authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  } else if (config.tokenEndpointAuthMethod === 'client_secret_post') {
    body.set('client_secret', config.clientSecret)
  }

  const token = await fetchJson(metadata.token_endpoint, { method: 'POST', headers, body: body.toString() }, config)
  if (!token || typeof token.id_token !== 'string') throw new OidcError('OIDC token response has no ID token')

  const jose = await loadJose()
  const jwks = await remoteJwks(config, metadata)
  const { payload } = await jose.jwtVerify(token.id_token, jwks, {
    issuer: config.issuer,
    audience: config.clientId,
    algorithms: config.idTokenAlgs,
    requiredClaims: ['exp', 'iat', 'nonce'],
  })
  if (typeof payload.sub !== 'string' || !payload.sub || payload.nonce !== transaction.nonce ||
      !Number.isFinite(payload.exp) || !Number.isFinite(payload.iat)) {
    throw new OidcError('OIDC ID token claims are invalid')
  }
  const multipleAudiences = Array.isArray(payload.aud) && payload.aud.length > 1
  if ((payload.azp !== undefined && payload.azp !== config.clientId) || (multipleAudiences && payload.azp !== config.clientId)) {
    throw new OidcError('OIDC authorized party is invalid')
  }

  const idTokenClaims = { ...payload }
  let claims = { ...payload }
  if (metadata.userinfo_endpoint && typeof token.access_token === 'string') {
    if (String(token.token_type || '').toLowerCase() !== 'bearer') throw new OidcError('OIDC access token type is invalid')
    let userinfo
    try {
      userinfo = await fetchJson(metadata.userinfo_endpoint, {
        headers: { accept: 'application/json', authorization: `Bearer ${token.access_token}` },
      }, config)
    } catch (error) {
      console.warn('[oidc] UserInfo nicht verfügbar; validierte ID-Token-Claims werden verwendet')
      return { claims, idTokenClaims }
    }
    if (!userinfo || userinfo.sub !== payload.sub) throw new OidcError('OIDC userinfo subject mismatch')

    for (const key of ['sub', 'iss', 'aud', 'exp', 'iat', 'nonce', 'azp', 'amr', 'acr']) {
      if (Object.prototype.hasOwnProperty.call(userinfo, key) && JSON.stringify(userinfo[key]) !== JSON.stringify(payload[key])) {
        throw new OidcError(`OIDC userinfo conflict for ${key}`)
      }
    }

    // E-Mail und Verifizierungsstatus müssen atomar aus derselben Claim-Quelle stammen.
    const emailKeys = ['email', 'email_verified']
    const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
    const idTokenHasEmailClaims = emailKeys.some(key => hasOwn(payload, key))
    const userinfoHasEmailClaims = emailKeys.some(key => hasOwn(userinfo, key))
    if (idTokenHasEmailClaims && userinfoHasEmailClaims) {
      for (const key of emailKeys) {
        if (JSON.stringify(userinfo[key]) !== JSON.stringify(payload[key])) {
          throw new OidcError(`OIDC userinfo conflict for ${key}`)
        }
      }
    }
    claims = { ...userinfo, ...payload }
    if (idTokenHasEmailClaims) {
      for (const key of emailKeys) if (!hasOwn(payload, key)) delete claims[key]
    }
  }
  return { claims, idTokenClaims }
}

function clearCache() {
  discoveryCache.clear()
  jwksCache.clear()
}

module.exports = { OidcError, loadJose, discover, authorizationUrl, exchangeCode, formEncode, clearCache }
