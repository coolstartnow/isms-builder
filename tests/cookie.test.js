'use strict'

const { readCookie } = require('../server/cookie')

const req = cookie => ({ headers: { cookie } })

describe('Cookie-Parsing für Authentifizierung', () => {
  test('Cookie-Namen werden exakt gelesen und Werte dekodiert', () => {
    expect(readCookie(req('foo_sm_session=wrong; sm_session=abc%2Edef; other=x'), 'sm_session')).toBe('abc.def')
    expect(readCookie(req('foo_oidc_txn=wrong; oidc_txn=binding'), 'oidc_txn')).toBe('binding')
  })

  test('doppelte Cookie-Namen werden fail-closed abgelehnt', () => {
    expect(readCookie(req('sm_session=first; sm_session=second'), 'sm_session')).toBeNull()
    expect(readCookie(req('oidc_txn=same; oidc_txn=same'), 'oidc_txn')).toBeNull()
  })

  test('fehlerhafte Kodierung und fehlende Header werden abgelehnt', () => {
    expect(readCookie(req('sm_session=%E0%A4%A'), 'sm_session')).toBeNull()
    expect(readCookie(req(''), 'sm_session')).toBeNull()
    expect(readCookie({ headers: {} }, 'sm_session')).toBeNull()
  })
})
