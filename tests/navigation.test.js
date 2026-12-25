'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const APP_JS = fs.readFileSync(path.join(ROOT, 'ui', 'app.js'), 'utf8')
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'ui', 'index.html'), 'utf8')
const LOGINCHECK_JS = fs.readFileSync(path.join(ROOT, 'ui', 'logincheck.js'), 'utf8')

function functionSource(name) {
  const start = APP_JS.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`Funktion nicht gefunden: ${name}`)
  const end = APP_JS.indexOf('\n}\n', start)
  if (end < 0) throw new Error(`Funktionsende nicht gefunden: ${name}`)
  return APP_JS.slice(start, end + 3)
}

function makeClassList(active) {
  const classes = new Set(active ? ['active'] : [])
  return {
    contains: name => classes.has(name),
    remove: (...names) => names.forEach(name => classes.delete(name)),
    toggle: (name, force) => {
      if (force) classes.add(name)
      else classes.delete(name)
    },
  }
}

function makeButton(dataset, active = false) {
  return { dataset, classList: makeClassList(active) }
}

function activeValues(buttons, key) {
  return buttons.filter(button => button.classList.contains('active')).map(button => button.dataset[key])
}

function loadSectionHarness({ activeSection = null, activeType = 'Policy' } = {}) {
  const sectionButtons = [
    makeButton({ section: 'dashboard' }, activeSection === 'dashboard'),
    makeButton({ section: 'admin' }, activeSection === 'admin'),
  ]
  const typeButtons = [
    makeButton({ type: 'Policy' }, activeType === 'Policy'),
    makeButton({ type: 'Procedure' }, activeType === 'Procedure'),
  ]
  const rendered = []
  const context = {
    SECTION_META: [{ id: 'dashboard' }, { id: 'admin' }],
    canSeeSection: () => true,
    currentSection: null,
    document: {
      querySelectorAll: selector => {
        if (selector === '#sectionNav .sidebar-nav-item') return sectionButtons
        if (selector === '#typeList .sidebar-tree-parent') return typeButtons
        throw new Error(`Unerwarteter Selektor: ${selector}`)
      },
    },
    renderSectionContent: sectionId => rendered.push(sectionId),
  }
  vm.createContext(context)
  vm.runInContext(`${functionSource('loadSection')}\nthis.loadSection = loadSection`, context)
  return { context, sectionButtons, typeButtons, rendered }
}

function pageShowHarness(currentSection, existingContainerId = null) {
  const calls = []
  const documentState = {
    title: 'Originaltitel',
    content: 'Originalinhalt',
    currentTemplate: { id: 'doc-1', title: 'Originaltitel', content: 'Originalinhalt' },
  }
  let handler
  const context = {
    window: { addEventListener: (type, callback) => { if (type === 'pageshow') handler = callback } },
    document: {
      querySelector: selector => selector === '.app-body' ? {} : null,
      getElementById: id => id === existingContainerId ? {} : null,
    },
    SECTION_META: [{ id: 'dashboard' }, { id: 'nis2' }],
    currentSection,
    loadSection: sectionId => {
      calls.push(sectionId)
      documentState.title = `Section: ${sectionId}`
      documentState.content = `Content for ${sectionId}`
    },
  }
  vm.createContext(context)
  const start = APP_JS.indexOf("window.addEventListener('pageshow'")
  const end = APP_JS.indexOf('\n})', start)
  if (start < 0 || end < 0) throw new Error('pageshow-Handler nicht gefunden')
  vm.runInContext(APP_JS.slice(start, end + 3), context)
  return { calls, documentState, restore: () => handler({ persisted: true }) }
}

describe('Navigations-Aktivzustand', () => {
  test('Dashboard und Dokumenttyp können nicht gleichzeitig aktiv sein', () => {
    const h = loadSectionHarness({ activeSection: 'dashboard', activeType: 'Policy' })

    h.context.loadSection('dashboard')

    expect(activeValues(h.sectionButtons, 'section')).toEqual(['dashboard'])
    expect(activeValues(h.typeButtons, 'type')).toEqual([])
    expect(h.context.currentSection).toBe('dashboard')
    expect(h.rendered).toEqual(['dashboard'])
  })

  test('Ein Modulwechsel entfernt die Markierung des vorherigen Dokumenttyps', () => {
    const h = loadSectionHarness({ activeType: 'Procedure' })

    h.context.loadSection('admin')

    expect(activeValues(h.sectionButtons, 'section')).toEqual(['admin'])
    expect(activeValues(h.typeButtons, 'type')).toEqual([])
    expect(h.rendered).toEqual(['admin'])
  })

  test('Die Dokumentansicht policy behält die Markierung des aktiven Typs', () => {
    const h = loadSectionHarness({ activeType: 'Policy' })

    h.context.loadSection('policy')

    expect(activeValues(h.sectionButtons, 'section')).toEqual([])
    expect(activeValues(h.typeButtons, 'type')).toEqual(['Policy'])
    expect(h.context.currentSection).toBe('policy')
  })

  test('Der Dokumentkontext null erhält die Dokumenttyp-Markierung', () => {
    const h = loadSectionHarness({ activeType: 'Procedure' })

    h.context.loadSection(null)

    expect(activeValues(h.sectionButtons, 'section')).toEqual([])
    expect(activeValues(h.typeButtons, 'type')).toEqual(['Procedure'])
    expect(h.context.currentSection).toBeNull()
  })
})

describe('bfcache-Wiederherstellung', () => {
  test.each([
    ['null', null],
    ['policy', 'policy'],
  ])('Der Dokumentkontext %s bleibt beim pageshow unverändert', (_label, sectionId) => {
    const h = pageShowHarness(sectionId)
    const originalTemplate = h.documentState.currentTemplate

    h.restore()

    expect(h.calls).toEqual([])
    expect(h.documentState.title).toBe('Originaltitel')
    expect(h.documentState.content).toBe('Originalinhalt')
    expect(h.documentState.currentTemplate).toBe(originalTemplate)
  })

  test('Ein echtes Modul wird beim pageshow weiterhin neu gerendert', () => {
    const h = pageShowHarness('dashboard')

    h.restore()

    expect(h.calls).toEqual(['dashboard'])
  })

  test('Ein bereits gerendertes NIS2-Modul wird beim pageshow nicht erneut geladen', () => {
    const h = pageShowHarness('nis2', 'nis2Container')

    h.restore()

    expect(h.calls).toEqual([])
    expect(h.documentState.title).toBe('Originaltitel')
    expect(h.documentState.content).toBe('Originalinhalt')
  })
})

describe('Administrationsnavigation', () => {
  test('Der nie befüllte separate Administrationsblock und seine tote Sichtbarkeitslogik sind entfernt', () => {
    expect(INDEX_HTML).not.toContain('adminNavList')
    expect(INDEX_HTML).not.toContain('data-i18n="sidebar_admin"')
    expect(LOGINCHECK_JS).not.toContain('adminNavLink')
    expect(LOGINCHECK_JS).not.toContain('adjustAdminNavVisibility')
  })

  test('Der berechtigungsabhängige Admin-Eintrag bleibt in der dynamischen Hauptnavigation erhalten', () => {
    expect(APP_JS).toMatch(/\{ id:'admin',\s+labelKey:'nav_admin',\s+label:'Admin',\s+icon:'ph-wrench',\s+minRole:'admin' \}/)
    expect(functionSource('populateSectionNav')).toContain("const nav = dom('sectionNav')")
  })
})
