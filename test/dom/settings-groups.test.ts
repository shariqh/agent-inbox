// @vitest-environment jsdom
// test/dom/settings-groups.test.ts — Settings in seven groups (slice 1 of the Settings redesign): the
// list on the left, one group at a time, the choice kept for this page, the keyboard, the deep links,
// and the other Mac's page with its three groups. The groups' own rows and words are in
// settings-group-words.test.ts.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  for (const name of ['agentInboxDesk', 'agentInboxUpdates', 'agentInboxLinks', 'agentInboxSetup']) Reflect.deleteProperty(window, name)
})

const SEVEN = ['General', 'Inbox', 'Google Drive', 'Opening files', 'Macs', 'Agents', 'Updates']

function seed() {
  db = freshDb()
  insertItem(db, { project: 'garden', agent: 'claude', stream: 'main', kind: 'question', title: 'Water it?', detail: 'One ask.' })
  return db
}

const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('#setup .settings-nav [role="tab"]')]
const tab = (label: string) => tabs().find((t) => t.textContent === label)!
const shownGroups = () => [...document.querySelectorAll<HTMLElement>('#setup .settings-group')].filter((g) => !g.hidden)
const shownLabel = () => {
  const shown = shownGroups()
  return shown.length === 1 ? document.getElementById(shown[0]!.getAttribute('aria-labelledby')!)?.textContent : `${shown.length} shown`
}
const keydown = (el: Element, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  el.dispatchEvent(event)
  return event
}

async function openSettings() {
  click(document.getElementById('gear'))
  await settle()
}

describe('the list of groups', () => {
  it('lists the seven groups in order, as tabs of one tablist, and shows one group at a time', async () => {
    await bootApp(seed())
    await openSettings()
    const list = document.querySelector('#setup .settings-nav')!
    expect(list.getAttribute('role')).toBe('tablist')
    expect(tabs().map((t) => t.textContent)).toEqual(SEVEN)
    for (const t of tabs()) {
      expect(t.tagName).toBe('BUTTON')
      expect(t.type).toBe('button')
      const pane = document.getElementById(t.getAttribute('aria-controls')!)!
      expect(pane.getAttribute('role')).toBe('tabpanel')
      expect(pane.getAttribute('aria-labelledby')).toBe(t.id)
    }
    expect(shownLabel()).toBe('General')
    expect(tab('General').getAttribute('aria-selected')).toBe('true')
    expect(tabs().filter((t) => t.getAttribute('aria-selected') === 'true')).toHaveLength(1)

    click(tab('Opening files'))
    expect(shownLabel()).toBe('Opening files')
    expect(tab('Opening files').getAttribute('aria-selected')).toBe('true')
    expect(tab('General').getAttribute('aria-selected')).toBe('false')
  })

  it('keeps the chosen group for this page and opens Settings on it next time', async () => {
    await bootApp(seed())
    await openSettings()
    click(tab('Agents'))
    expect(localStorage.getItem('agent-inbox-settings-group')).toBe('agents')
    // a fresh page load in the same browser storage
    const kept = localStorage.getItem('agent-inbox-settings-group')
    db?.close()
    vi.resetModules()
    document.body.replaceChildren()
    localStorage.setItem('agent-inbox-settings-group', kept!)
    await bootApp(seed())
    await openSettings()
    expect(shownLabel()).toBe('Agents')
  })

  it('moves along the list with the arrow keys, Home and End, and chooses with Enter or Space', async () => {
    await bootApp(seed())
    await openSettings()
    tab('General').focus()
    expect(keydown(tab('General'), 'ArrowDown').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(tab('Inbox'))
    // a group shows at once, so moving chooses it (tabs with automatic activation)
    expect(shownLabel()).toBe('Inbox')
    keydown(document.activeElement!, 'ArrowDown')
    expect(shownLabel()).toBe('Google Drive')
    keydown(document.activeElement!, 'ArrowUp')
    keydown(document.activeElement!, 'ArrowUp')
    keydown(document.activeElement!, 'ArrowUp')
    expect(document.activeElement).toBe(tab('Updates'))
    keydown(document.activeElement!, 'Home')
    expect(document.activeElement).toBe(tab('General'))
    keydown(document.activeElement!, 'End')
    expect(document.activeElement).toBe(tab('Updates'))
    keydown(document.activeElement!, 'ArrowLeft')
    expect(document.activeElement).toBe(tab('Agents'))
    // one tab stop: the focused tab
    expect(tabs().filter((t) => t.tabIndex === 0)).toEqual([tab('Agents')])
    keydown(document.activeElement!, 'Enter')
    expect(shownLabel()).toBe('Agents')
    keydown(document.activeElement!, 'ArrowRight')
    keydown(document.activeElement!, ' ')
    expect(shownLabel()).toBe('Updates')
    // the page's own keys stay out of it: Settings is still open
    expect(document.getElementById('setup')!.hidden).toBe(false)
  })
})

describe('deep links into Settings', () => {
  it('opens Updates from the menu’s Check for Updates…, whatever group was shown', async () => {
    let opener: ((fromHub?: unknown) => void) | null = null
    Object.defineProperty(window, 'agentInboxUpdates', {
      configurable: true,
      value: {
        available: true,
        getState: vi.fn(async () => ({ status: 'current', currentVersion: '3.3.1', automaticChecks: true, checkedAt: null })),
        check: vi.fn(async () => {}),
        setAutomatic: vi.fn(async () => {}),
        openRelease: vi.fn(async () => {}),
        onState: () => () => {},
        onOpenUpdates: (callback: () => void) => { opener = callback },
      },
    })
    await bootApp(seed())
    await openSettings()
    click(tab('Macs'))
    click(document.getElementById('gear'))
    await settle()
    opener!()
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    expect(shownLabel()).toBe('Updates')
    expect(document.activeElement).toBe(document.getElementById('updates-settings'))
  })
})

describe('the other Mac’s page (a paired Mac’s view of another Mac’s Inbox)', () => {
  it('shows only General, Inbox and Google Drive, Drive named for that Mac, and the closing line under the list', async () => {
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: {
        available: vi.fn(async () => ({ open: false })),
        connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.3.1' })),
        onConnection: vi.fn(() => () => {}),
        retry: vi.fn(async () => ({ ok: false })),
      },
    })
    localStorage.setItem('agent-inbox-settings-group', 'agents')
    await bootApp(seed())
    await openSettings()
    expect(tabs().map((t) => t.textContent)).toEqual(['General', 'Inbox', 'Google Drive'])
    // a group this page lacks opens General
    expect(shownLabel()).toBe('General')
    click(tab('Google Drive'))
    expect(shownGroups()[0]!.querySelector('h3')?.textContent).toBe('studio’s Inbox')
    const note = document.getElementById('hub-settings-note')!
    expect(note.textContent).toBe('Other settings for this Inbox are changed on studio itself.')
    expect(note.closest('.settings-side')).not.toBeNull()
    expect(note.closest('[role="tablist"]')).toBeNull()
  })
})

describe('the layout rules', () => {
  const css = readFileSync(resolve(process.cwd(), 'public/style.css'), 'utf8')
  const narrowAt = css.lastIndexOf('@media (max-width: 1279px)')

  it('changes nothing about size or place on hover or focus in Settings', () => {
    const rules = [...css.matchAll(/([^{}]*\.settings-[^{}]*):(?:hover|focus|focus-visible|focus-within)[^{}]*\{([^}]*)\}/g)]
    expect(rules.length).toBeGreaterThan(0)
    for (const [, , body] of rules) {
      expect(body, body).not.toMatch(/(?:^|;|\s)(?:width|height|padding|margin|border-width|font-size|font-weight|display|position|top|left|right|bottom|gap|grid|flex|transform|order)\s*:/)
    }
    // and no Settings rule reorders anything
    for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      if (/\.settings-|#setup|-settings\b/.test(selector!)) expect(body, selector).not.toMatch(/(?:^|[;\s])order\s*:/)
    }
  })

  it('draws a hidden group as nothing, since .settings-group sets its own display', () => {
    expect(css).toMatch(/\.settings-group\[hidden\]\s*\{\s*display:\s*none;?\s*\}/)
  })

  it('sizes a block heading inside a group as a title, not as a page heading', () => {
    expect(css).toMatch(/\.settings-group h3\s*\{[^}]*font-size:\s*var\(--fs-title\)/)
  })

  it('leaves room between the paired Macs and Connect to another Mac', () => {
    expect(css).toMatch(/#remote-settings \+ #connect-settings\s*\{[^}]*margin-top:\s*var\(--sp-4\)/)
  })

  it('has one width rule, last in the sheet, and lays the list out as a row of buttons there', () => {
    expect(css.match(/@media \(max-width: 1279px\)/g)).toHaveLength(1)
    const narrow = css.slice(narrowAt)
    expect(narrow).toMatch(/\.settings-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(narrow).toMatch(/\.settings-nav\s*\{[^}]*display:\s*flex[^}]*overflow-x:\s*auto/)
  })
})
