'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const THEME_JS = fs.readFileSync(path.join(__dirname, '..', 'ui', 'theme.js'), 'utf8')
const THEME_CSS = fs.readFileSync(path.join(__dirname, '..', 'ui', 'theme.css'), 'utf8')
const APP_JS = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8')
const STYLE_CSS = fs.readFileSync(path.join(__dirname, '..', 'ui', 'style.css'), 'utf8')

function loadTheme({ stored = null, storageThrows = false, translated = false } = {}) {
  const values = new Map()
  if (stored !== null) values.set('isms_theme', stored)
  const documentListeners = {}
  const windowListeners = {}
  const buttonListeners = {}
  const events = []
  const attributes = {}
  const icon = { className: '' }
  const button = {
    title: '',
    setAttribute: (name, value) => { attributes[name] = value },
    querySelector: selector => selector === '[data-theme-icon]' ? icon : null,
    addEventListener: (name, handler) => { buttonListeners[name] = handler },
  }
  const root = { dataset: {}, style: {} }
  const document = {
    documentElement: root,
    querySelectorAll: selector => selector === '[data-theme-toggle]' ? [button] : [],
    addEventListener: (name, handler) => { documentListeners[name] = handler },
  }
  const window = {
    localStorage: {
      getItem: key => {
        if (storageThrows) throw new Error('storage unavailable')
        return values.has(key) ? values.get(key) : null
      },
      setItem: (key, value) => {
        if (storageThrows) throw new Error('storage unavailable')
        values.set(key, String(value))
      },
    },
    addEventListener: (name, handler) => { windowListeners[name] = handler },
    dispatchEvent: event => { events.push(event) },
  }
  if (translated) window.t = key => key === 'theme_toggle' ? 'Farbschema wechseln' : key

  class CustomEvent {
    constructor(type, options) {
      this.type = type
      this.detail = options.detail
    }
  }

  const context = vm.createContext({ window, document, CustomEvent })
  vm.runInContext(THEME_JS, context)

  return {
    window,
    root,
    values,
    events,
    attributes,
    button,
    icon,
    ready: () => documentListeners.DOMContentLoaded(),
    click: () => buttonListeners.click(),
    storage: event => windowListeners.storage(event),
  }
}

function tokens(block) {
  const result = {}
  for (const match of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) result[match[1]] = match[2].trim()
  return result
}

function luminanceChannel(value) {
  const channel = value / 255
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

function luminance(hex) {
  const [r, g, b] = hex.match(/[a-f\d]{2}/gi).map(value => parseInt(value, 16))
  return 0.2126 * luminanceChannel(r) + 0.7152 * luminanceChannel(g) + 0.0722 * luminanceChannel(b)
}

function contrastRatio(foreground, background) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

const DARK = tokens(THEME_CSS.split(':root {')[1].split('}')[0])
const LIGHT = tokens(THEME_CSS.split("[data-theme='light'] {")[1].split('}')[0])

describe('zentrales Farbschema', () => {
  test('verwendet ohne gespeicherte Auswahl Dark', () => {
    const env = loadTheme()
    expect(env.window.ISMSTheme.get()).toBe('dark')
    expect(env.root.dataset.theme).toBe('dark')
    expect(env.root.style.colorScheme).toBe('dark')
  })

  test('übernimmt Light bereits vor DOMContentLoaded aus dem Storage', () => {
    const env = loadTheme({ stored: 'light' })
    expect(env.window.ISMSTheme.get()).toBe('light')
    expect(env.root.dataset.theme).toBe('light')
    expect(env.root.style.colorScheme).toBe('light')
  })

  test.each([null, 'blue', 'LIGHT', ''])('fällt bei ungültigem Storage-Wert (%p) auf Dark zurück', stored => {
    const env = loadTheme({ stored })
    expect(env.window.ISMSTheme.get()).toBe('dark')
    expect(env.root.dataset.theme).toBe('dark')
  })

  test('funktioniert auch bei nicht verfügbarem localStorage', () => {
    const env = loadTheme({ storageThrows: true })
    expect(env.window.ISMSTheme.get()).toBe('dark')
    expect(() => env.window.ISMSTheme.toggle()).not.toThrow()
    expect(env.root.dataset.theme).toBe('light')
  })

  test('Toggle speichert, aktualisiert Icon und ARIA und sendet ein Event', () => {
    const env = loadTheme({ translated: true })
    env.ready()
    expect(env.attributes['aria-pressed']).toBe('false')
    expect(env.attributes['aria-label']).toBe('Farbschema wechseln')
    expect(env.button.title).toBe('Farbschema wechseln')
    expect(env.icon.className).toBe('ph ph-moon')

    env.window.ISMSTheme.toggle()
    expect(env.values.get('isms_theme')).toBe('light')
    expect(env.root.dataset.theme).toBe('light')
    expect(env.attributes['aria-pressed']).toBe('true')
    expect(env.button.title).toBe('Farbschema wechseln')
    expect(env.icon.className).toBe('ph ph-sun')
    expect(env.events.at(-1)).toMatchObject({ type: 'isms:theme-changed', detail: { theme: 'light' } })

    env.click()
    expect(env.values.get('isms_theme')).toBe('dark')
    expect(env.root.dataset.theme).toBe('dark')
    expect(env.attributes['aria-pressed']).toBe('false')
    expect(env.icon.className).toBe('ph ph-moon')
  })

  test('Storage-Events anderer Tabs wechseln ohne erneutes Speichern', () => {
    const env = loadTheme()
    env.storage({ key: 'unrelated', newValue: 'light' })
    expect(env.root.dataset.theme).toBe('dark')

    env.storage({ key: 'isms_theme', newValue: 'light' })
    expect(env.root.dataset.theme).toBe('light')
    expect(env.values.has('isms_theme')).toBe(false)

    env.storage({ key: 'isms_theme', newValue: null })
    expect(env.root.dataset.theme).toBe('dark')
  })

  test('verwendet einen englischen Fallback ohne Übersetzungsfunktion', () => {
    const env = loadTheme()
    env.ready()
    expect(env.attributes['aria-label']).toBe('Toggle color theme')
  })
})

describe('Theme-Tokens und Seiten-Einbindung', () => {
  test('behält die bisherigen Dark-Werte', () => {
    expect(DARK).toMatchObject({
      '--bg': '#1D2125',
      '--surface': '#22272B',
      '--surface-raised': '#282E33',
      '--surface-overlay': '#2C333A',
      '--border': '#3B4350',
      '--border-subtle': '#2C333A',
      '--text': '#B6C2CF',
      '--text-subtle': '#8C9BAB',
      '--text-inverse': '#FFFFFF',
      '--text-disabled': '#596773',
      '--accent': '#0052CC',
      '--accent-hover': '#0065FF',
      '--accent-subtle': '#1C3A5E',
      '--accent-text': '#4C9AFF',
      '--success': '#1F845A',
      '--success-text': '#2ABB7F',
      '--success-subtle': '#164B35',
      '--warning': '#A54800',
      '--warning-text': '#FAA53D',
      '--warning-subtle': '#3D1F00',
      '--btn-import-iso-text': '#E3B341',
      '--role-badge-revision-text': '#E2B96F',
      '--tmpl-review-due-soon-text': '#FACC15',
      '--danger': '#CA3521',
      '--danger-text': '#F97171',
      '--danger-subtle': '#3D1210',
      '--shadow-sm': '0 1px 3px rgba(0,0,0,.35)',
      '--shadow-md': '0 4px 12px rgba(0,0,0,.45)',
      '--shadow-lg': '0 8px 24px rgba(0,0,0,.55)',
    })
  })

  test('überschreibt die zentralen Farben und Legacy-Aliase für Light', () => {
    expect(LIGHT).toMatchObject({
      '--color-scheme': 'light',
      '--bg': '#F4F5F7',
      '--surface': '#FFFFFF',
      '--text': '#172B4D',
      '--text-subtle': '#526077',
      '--accent-text': '#0052CC',
      '--success-text': '#216E4E',
      '--warning-text': '#7A5D00',
      '--btn-import-iso-text': 'var(--warning-text)',
      '--role-badge-revision-text': 'var(--warning-text)',
      '--tmpl-review-due-soon-text': 'var(--warning-text)',
      '--danger-text': '#AE2E24',
      '--raised': 'var(--surface-overlay)',
      '--text-inv': 'var(--text-inverse)',
      '--subtle': 'var(--text-subtle)',
    })
  })

  test('erhält die bisherigen Statusfarben in Dark', () => {
    expect(DARK).toMatchObject({
      '--status-critical': '#F87171',
      '--status-danger': '#EF4444',
      '--status-danger-alt': '#DE350B',
      '--status-red': '#DC2626',
      '--status-high': '#FB923C',
      '--status-orange': '#EA580C',
      '--status-medium': '#FBBF24',
      '--status-warning': '#F0B429',
      '--status-amber': '#F59E0B',
      '--status-yellow': '#CA8A04',
      '--status-low': '#4ADE80',
      '--status-success': '#34D399',
      '--status-green': '#22C55E',
      '--status-green-dark': '#16A34A',
      '--status-success-icon': '#27AE60',
      '--status-info': '#60A5FA',
      '--status-blue': '#3B82F6',
      '--status-info-alt': '#4F8CFF',
      '--status-sky': '#38BDF8',
      '--status-purple': '#A78BFA',
      '--status-purple-light': '#C084FC',
      '--status-violet': '#7C3AED',
      '--status-cyan': '#22D3EE',
      '--status-teal': '#2DD4BF',
      '--status-muted': '#9CA3AF',
      '--status-cancelled': '#6B7280',
      '--status-slate': '#94A3B8',
      '--status-incident': '#C0392B',
      '--status-incident-text': '#E74C3C',
      '--status-incident-hover': '#FF6B6B',
      '--status-pink': '#F472B6',
      '--status-cra': '#E11D48',
      '--status-custom': '#64748B',
      '--status-group': '#0EA5E9',
      '--status-low-surface': '#14532D',
      '--status-critical-surface': '#4C0519',
      '--status-medium-surface': '#3B2A1A',
      '--status-sky-surface': '#1A2F3B',
      '--status-purple-surface': '#2A1A3B',
      '--status-purple-light-surface': '#1E1A2E',
      '--status-neutral-surface': '#1A1A1A',
      '--shadow-auth': '0 8px 32px rgba(0,0,0,.55)',
    })
  })

  test('definiert jeden verwendeten Status-Token in beiden Themes', () => {
    const used = new Set()
    for (const file of ['app.js', 'style.css', 'index.html', 'login.html', 'change-password.html']) {
      const source = fs.readFileSync(path.join(__dirname, '..', 'ui', file), 'utf8')
      for (const match of source.matchAll(/var\((--status-[\w-]+)/g)) used.add(match[1])
    }
    expect(used.size).toBeGreaterThan(20)
    for (const token of used) {
      expect(DARK).toHaveProperty(token)
      expect(LIGHT).toHaveProperty(token)
    }
  })

  test('verwendet CSS-Variablen nicht direkt in Canvas oder als Hex-Alpha-Anhang', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8')
    expect(app).not.toMatch(/ctx\.(?:fillStyle|strokeStyle)\s*=\s*[^;\n]*var\(/)
    expect(app).not.toMatch(/\$\{(?:color|c)\}(?:22|44|55)/)
    expect(app).toContain("window.addEventListener('isms:theme-changed'")
  })

  test('Druckfenster erhalten die Theme-Tokens ausdrücklich in Light', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8')
    expect(app).toContain("out.replace(/<html>/i, '<html data-theme=\"light\">')")
    expect(app).toContain(".replace(/<head>/i, '<head><link rel=\"stylesheet\" href=\"/ui/theme.css\">')")
  })

  test.each(['index.html', 'login.html', 'change-password.html'])('%s lädt das Theme vor den übrigen Styles', file => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'ui', file), 'utf8')
    const script = html.indexOf('<script src="theme.js"></script>')
    const css = html.indexOf('<link rel="stylesheet" href="theme.css" />')
    const vendor = html.indexOf('vendor/phosphor-regular.css')
    expect(script).toBeGreaterThanOrEqual(0)
    expect(css).toBeGreaterThan(script)
    expect(vendor).toBeGreaterThan(css)
    expect(html).toContain('data-theme-toggle')
  })

  test('enthält keine fest auf Dark gesetzten nativen Formulare mehr', () => {
    for (const file of ['app.js', 'style.css', 'index.html', 'login.html', 'change-password.html']) {
      const source = fs.readFileSync(path.join(__dirname, '..', 'ui', file), 'utf8')
      expect(source).not.toMatch(/color-scheme\s*:\s*dark\b/)
    }
  })

  test('verwendet keinen globalen Filter-Trick', () => {
    expect(THEME_CSS).not.toMatch(/filter\s*:\s*(invert|hue-rotate)/)
  })
})

describe('Kontrast- und Logout-Regressionen', () => {
  test('Light-Borders erreichen 3:1 auf allen hellen Oberflächen', () => {
    for (const surface of ['--bg', '--surface', '--surface-raised', '--surface-overlay']) {
      expect(contrastRatio(LIGHT['--border'], LIGHT[surface])).toBeGreaterThanOrEqual(3)
    }
  })

  test('behält das Theme beim Logout und entfernt die übrigen lokalen Daten', async () => {
    const match = APP_JS.match(/dom\('dropdownLogout'\)\?\.addEventListener\('click', (async \(\) => \{[\s\S]*?\n  \})\)/)
    expect(match).not.toBeNull()

    const values = new Map([['isms_theme', 'light'], ['isms_current_user', 'test-user']])
    const requests = []
    const localStorage = {
      getItem: key => values.has(key) ? values.get(key) : null,
      setItem: (key, value) => values.set(key, String(value)),
      clear: () => values.clear(),
    }
    const window = { location: { href: '' } }
    const context = vm.createContext({
      localStorage,
      window,
      fetch: async (...args) => { requests.push(args) },
    })
    const logout = vm.runInContext(`(${match[1]})`, context)
    await logout()

    expect(values.get('isms_theme')).toBe('light')
    expect(values.has('isms_current_user')).toBe(false)
    expect(window.location.href).toBe('/ui/login.html')
    expect(requests).toHaveLength(1)
    expect(requests[0][0]).toBe('/logout')
    expect(requests[0][1]).toMatchObject({ method: 'POST', credentials: 'include' })
  })

  test('verwendet Tokens für bisher kontrastschwache Akzente', () => {
    expect(STYLE_CSS).not.toMatch(/color:\s*#(?:e3b341|f97171|8c9bab|e2b96f|facc15)/i)
    expect(THEME_CSS).toContain("[data-theme='light'] .demo-reset-banner")
    expect(APP_JS).toContain('style="color:${escVal(_soaColor(g.color))}"')
    expect(APP_JS).toContain('title.style.color = _soaColor(data.color)')
    expect(APP_JS).toContain("open:        { color: 'var(--text-subtle)'")
    expect(APP_JS).toContain("pending:   { color: 'var(--text-subtle)'")
    expect(APP_JS).not.toContain("NIS2_PRIO[item.priority]?.color || '#8C9BAB'")
    expect(APP_JS).not.toContain("nis2Badge(t('nis2_statePending'), '#8C9BAB')")
  })
})
