'use strict'

const fs = require('fs')
const path = require('path')
const LANG_REG = require('../ui/i18n/languages.js')

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

test('Login-Seite enthält einen standardmäßig verborgenen OIDC-Einstieg und generische Fehlerbehandlung', () => {
  const html = read('ui/login.html')
  expect(html).toMatch(/id="oidcLoginBtn" href="\/auth\/oidc\/start" style="display:none;/)
  expect(html).toMatch(/fetch\('\/auth\/oidc\/config'\)/)
  expect(html).toMatch(/params\.get\('oidc_error'\)\) showError\(t\('lg_oidcFailed'\)\)/)
  expect(html).toMatch(/params\.get\('demo_lang'\).*openDemoLangOverlay\(\)/)
  expect(html).toMatch(/data-i18n="loginOidc"/)
})

test('OIDC-Texte sind in allen vollständigen Sprachen vorhanden', () => {
  const translations = read('ui/i18n/translations.js')
  for (const key of ['loginOidc', 'lg_oidcFailed']) {
    const start = translations.indexOf(`    ${key}:`)
    expect(start).toBeGreaterThanOrEqual(0)
    const line = translations.slice(start, translations.indexOf('\n', start))
    for (const lang of LANG_REG.completeCodes()) expect(line).toMatch(new RegExp(`${lang}: `))
  }
})
