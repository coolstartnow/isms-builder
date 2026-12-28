'use strict'
// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
// Svenska (sv): Stufe 1 (Oberfläche, Server-Meldungen, SoA-/NIS2-Kataloge, Rechtshinweis).
// Im Sprachregister zunächst auf status: 'partial', listed: false (wie Estnisch in beta.23),
// bis Inhalte/Dokumentation/Demo-Bündel in einem zweiten Schritt ergänzt und freigegeben werden.
const fs = require('fs')
const path = require('path')
const reg = require('../ui/i18n/languages.js')
const i18n = require('../server/i18n')
const soa = require('../server/i18n/catalogSoa')
const nis2 = require('../server/i18n/catalogNis2')
const fwNotice = require('../server/frameworkNotice')

const dict = (() => {
  const w = {}
  new Function('window', fs.readFileSync(path.join(__dirname, '..', 'ui', 'i18n', 'translations.js'), 'utf8'))(w)
  return w.TRANSLATIONS
})()

describe('Svenska (sv): Register', () => {
  test('ist im Sprachregister als partial registriert und sauber konfiguriert', () => {
    expect(reg.get('sv')).toMatchObject({
      name: 'Svenska',
      locale: 'sv-SE',
      docSuffix: '.sv',
      aiName: 'Swedish',
      browserPrefix: 'sv',
      msgIndex: 6,
      status: 'partial',
      listed: false,
    })
    expect(reg.codes()).toContain('sv')
    expect(reg.listedCodes()).not.toContain('sv')
    expect(reg.fromBrowser('sv-SE')).toBe('en')
  })
})

describe('Svenska (sv): Oberflächentexte', () => {
  test('jeder Schlüssel hat eine schwedische Übersetzung', () => {
    const missing = Object.entries(dict)
      .filter(([, v]) => !(typeof v.sv === 'string' && v.sv.length))
      .map(([k]) => k)
    expect(missing).toEqual([])
  })

  test('Übersetzungen sind keine unveränderten Kopien des Englischen (außer kurzen Fachwörtern und Kennungen)', () => {
    const same = Object.entries(dict)
      .filter(([, v]) => v.sv === v.en && v.en.length > 12 && !/^[\w@.:/ ·-]+$/.test(v.en))
      .map(([k]) => k)
    expect(same).toEqual([])
  })

  test('ausgewählte Stichproben', () => {
    expect(dict.loginBtn.sv).toBe('Logga in')
    expect(dict.status_approved.sv).toBe('Godkänd')
    expect(dict.loginFooter.sv).toMatch(/^ISMS Builder · ISO 27001 · ISO 22301 · BSI/)
  })
})

describe('Svenska (sv): Server-Meldungen', () => {
  test('alle Zeilen der Meldungs- und Beschriftungstabellen haben eine schwedische Spalte', () => {
    for (const row of [...i18n.MESSAGES, ...i18n.LABELS]) {
      expect(row.length).toBeGreaterThanOrEqual(7)
      expect(typeof row[6]).toBe('string')
      expect(row[6].length).toBeGreaterThan(0)
      expect((row[0].match(/\{\w+\}/g) || []).sort()).toEqual((row[6].match(/\{\w+\}/g) || []).sort())
    }
  })

  test('Übersetzung per Sprachcode und Datumsformat nach sv-SE', () => {
    expect(i18n.translateError('Not found', 'sv')).toBe('Hittades inte')
    expect(i18n.translateError('Internal server error', 'sv')).toBe('Internt serverfel')
    expect(i18n.fmtDate('2026-10-31T10:00:00Z', 'sv')).toMatch(/2026-10-31/)
  })
})

describe('Svenska (sv): SoA-/NIS2-Kataloge und Rechtshinweis', () => {
  test('SoA-/NIS2-Katalog: jede Übersetzung hat schwedischen Text', () => {
    for (const o of [...Object.values(soa.themes), ...Object.values(soa.titles)]) {
      expect(typeof o.sv).toBe('string')
      expect(o.sv.length).toBeGreaterThan(0)
    }
    for (const e of Object.values(nis2.checklist)) {
      expect(typeof e.title.sv).toBe('string')
      expect(typeof e.description.sv).toBe('string')
    }
    for (const o of [...Object.values(nis2.categories), ...Object.values(nis2.subParagraphs)]) {
      expect(typeof o.sv).toBe('string')
      expect(o.sv.length).toBeGreaterThan(0)
    }
    for (const g of Object.values(nis2.crossmap)) {
      expect(typeof g.topic.sv).toBe('string')
      expect(typeof g.description.sv).toBe('string')
    }
  })

  test('Rechtshinweis (frameworkNotice) enthält schwedische Texte', () => {
    expect(typeof fwNotice.HEAD.sv).toBe('string')
    expect(typeof fwNotice.KEY.sv).toBe('string')
    expect(typeof fwNotice.TEXT.sv).toBe('string')
    expect(fwNotice.line('sv')).toContain(fwNotice.HEAD.sv)
  })
})
