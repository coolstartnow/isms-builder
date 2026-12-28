(function () {
  'use strict'

  const STORAGE_KEY = 'isms_theme'
  const root = document.documentElement

  function storedTheme() {
    try {
      const value = window.localStorage.getItem(STORAGE_KEY)
      return value === 'light' || value === 'dark' ? value : 'dark'
    } catch {
      return 'dark'
    }
  }

  let current = storedTheme()
  root.dataset.theme = current
  root.style.colorScheme = current

  function label() {
    return typeof window.t === 'function' ? window.t('theme_toggle') : 'Toggle color theme'
  }

  function render() {
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      const text = label()
      button.setAttribute('aria-pressed', String(current === 'light'))
      button.setAttribute('aria-label', text)
      button.title = text
      const icon = button.querySelector('[data-theme-icon]')
      if (icon) icon.className = `ph ${current === 'light' ? 'ph-sun' : 'ph-moon'}`
    })
  }

  function applyTheme(theme, persist = true) {
    current = theme === 'light' ? 'light' : 'dark'
    root.dataset.theme = current
    root.style.colorScheme = current
    if (persist) {
      try { window.localStorage.setItem(STORAGE_KEY, current) } catch {}
    }
    render()
    window.dispatchEvent(new CustomEvent('isms:theme-changed', { detail: { theme: current } }))
  }

  window.ISMSTheme = {
    get: () => current,
    set: applyTheme,
    toggle: () => applyTheme(current === 'light' ? 'dark' : 'light'),
  }

  document.addEventListener('DOMContentLoaded', () => {
    render()
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      button.addEventListener('click', () => window.ISMSTheme.toggle())
    })
  })

  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY) applyTheme(event.newValue, false)
  })
})()
