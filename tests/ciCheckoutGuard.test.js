// © 2026 Claude Hecker — ISMS Builder — AGPL-3.0
// Die CI (und der Release-Workflow) checkt flach und ohne Tags aus. Tests, die Tags oder ältere Stände aus der Git-Historie
// lesen, laufen dann nicht – genau so scheiterte der erste Release-Lauf von 1.84.1 (git show v1.84.0:…). Ältere Dateien
// gehören als feste Testdatei nach tests/fixtures/.
'use strict'
const fs = require('fs')
const path = require('path')

test('kein Test hängt von Git-Tags oder älteren Ständen der Historie ab', () => {
  const dirs = [__dirname, path.join(__dirname, 'setup')]
  const bad = []
  for (const d of dirs) for (const f of fs.readdirSync(d).filter(x => x.endsWith('.js') && x !== path.basename(__filename))) {
    const src = fs.readFileSync(path.join(d, f), 'utf8')
    const lines = src.split('\n')
    lines.forEach((l, i) => {
      if (/^\s*\/\//.test(l)) return
      if (/['"`](show|describe|tag|rev-list|log|checkout|fetch)['"`]/.test(l) && /['"`]git['"`]/.test(l)) bad.push(`${f}:${i + 1}`)
      if (/git (show|describe|tag|rev-list|log|checkout|fetch)\b/.test(l)) bad.push(`${f}:${i + 1}`)
      if (/\bv\d+\.\d+\.\d+(-[\w.]+)?:/.test(l) && /git/.test(l)) bad.push(`${f}:${i + 1}`)
    })
  }
  expect(bad).toEqual([])
})
