'use strict'

const fs = require('fs')
const path = require('path')
const yaml = require('js-yaml')

const ROOT = path.join(__dirname, '..')
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8')

describe('Node.js 26.x Runtime', () => {
  test('package.json und Lockfile verlangen dieselbe Runtime', () => {
    const pkg = JSON.parse(read('package.json'))
    const lock = JSON.parse(read('package-lock.json'))
    expect(pkg.engines).toEqual({ node: '26.x' })
    expect(lock.packages[''].engines).toEqual({ node: '26.x' })
  })

  test('jeder setup-node-Schritt in CI und Release verwendet 26.x', () => {
    for (const file of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const workflow = yaml.load(read(file))
      for (const [jobName, job] of Object.entries(workflow.jobs)) {
        for (const step of job.steps || []) {
          if (!step.uses || !step.uses.startsWith('actions/setup-node@')) continue
          const configured = step.with && step.with['node-version']
          if (configured === '${{ matrix.node-version }}') continue   // Matrix wird direkt darunter auf [26.x] geprüft
          expect([file, jobName, configured]).toEqual([file, jobName, '26.x'])
        }
      }
    }
    const ci = yaml.load(read('.github/workflows/ci.yml'))
    expect(ci.jobs.test.strategy.matrix['node-version']).toEqual(['26.x'])
  })

  test('beide Docker-Stufen verwenden node:26-alpine statt eines beweglichen LTS-Tags', () => {
    const dockerfile = read('Dockerfile')
    const images = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map(match => match[1])
    expect(images).toEqual(['node:26-alpine', 'node:26-alpine'])
    expect(dockerfile).not.toMatch(/node:lts/)
  })

  test('README, Presentation und Badge nennen 26.x', () => {
    expect(read('README.md')).toMatch(/Node\.js 26\.x/)
    expect(read('README.md')).toMatch(/Node\.js-26\.x/)
    expect(read('docs/presentation/isms-builder-presentation.html')).toMatch(/Node\.js 26\.x/)
    expect(read('docs/presentation/isms-builder-presentation-en.html')).toMatch(/Node\.js 26\.x/)
    expect(read('docs/badges/nodejs.svg')).toMatch(/26\.x/)
  })

  test('Start-, Update- und Wartungsskripte prüfen auf Node 26', () => {
    expect(read('start.sh')).toMatch(/NODE_MAJOR" != "26"/)
    expect(read('server_restart.sh')).toMatch(/NODE_MAJOR" != "26"/)
    expect(read('scripts/update.sh')).toMatch(/NODE_MAJOR" = "26"/)
    expect(read('scripts/clone-clean-workspace.sh')).toMatch(/NODE_MAJOR" -ne 26/)
    expect(read('scripts/security-check.sh')).toMatch(/NODE_MAJOR" -eq 26/)
  })

  test('aktive Runtime-Stellen enthalten keine alten Versionsziele mehr', () => {
    const files = [
      '.github/workflows/ci.yml', '.github/workflows/release.yml', 'Dockerfile', 'README.md',
      'start.sh', 'server_restart.sh', 'scripts/update.sh', 'scripts/clone-clean-workspace.sh',
      'scripts/security-check.sh', 'docs/presentation/isms-builder-presentation.html',
      'docs/presentation/isms-builder-presentation-en.html', 'docs/badges/nodejs.svg',
    ]
    const oldTarget = /node-version:\s*(?:18|20|22|24)\.x|node:lts|Node\.js (?:18|20|22|24)\+|Node\.js-(?:18|20|22|24)%2B|mindestens v18/i
    for (const file of files) expect([file, oldTarget.test(read(file))]).toEqual([file, false])
  })
})
