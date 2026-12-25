'use strict'

const crypto = require('crypto')

const transactions = new Map()
const MAX_TRANSACTIONS = 1000
const randomValue = () => crypto.randomBytes(32).toString('base64url')
const hashBinding = value => crypto.createHash('sha256').update(value).digest('base64url')

function prune(now = Date.now()) {
  for (const [state, transaction] of transactions) {
    if (transaction.expiresAt <= now) transactions.delete(state)
  }
}

function create(ttlMs) {
  prune()
  while (transactions.size >= MAX_TRANSACTIONS) transactions.delete(transactions.keys().next().value)
  let state
  do { state = randomValue() } while (transactions.has(state))
  const binding = randomValue()
  const transaction = {
    nonce: randomValue(),
    codeVerifier: randomValue(),
    bindingHash: hashBinding(binding),
    expiresAt: Date.now() + ttlMs,
  }
  transactions.set(state, transaction)
  return {
    state,
    nonce: transaction.nonce,
    codeVerifier: transaction.codeVerifier,
    binding,
    expiresAt: transaction.expiresAt,
  }
}

function consume(state, binding) {
  if (typeof state !== 'string' || !state || typeof binding !== 'string' || !binding) return null
  const transaction = transactions.get(state)
  if (!transaction) return null
  if (transaction.expiresAt <= Date.now()) {
    transactions.delete(state)
    return null
  }
  const expected = Buffer.from(transaction.bindingHash)
  const actual = Buffer.from(hashBinding(binding))
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null
  transactions.delete(state)
  return transaction
}

function clear() {
  transactions.clear()
}

const sweep = setInterval(prune, 60000)
if (sweep.unref) sweep.unref()

module.exports = { create, consume, prune, clear, hashBinding }
