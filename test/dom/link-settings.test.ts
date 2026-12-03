// @vitest-environment jsdom
// test/dom/link-settings.test.ts — issue #300 part 2: Settings → Links, and the
// Reveal / Copy path actions a file chip gets in the desktop app.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, row, settle, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'agentInboxLinks')
  Reflect.deleteProperty(window, 'agentInboxLinkSettings')
  Reflect.deleteProperty(navigator, 'clipboard')
})

interface Rule { id: string, label: string, kind: 'web' | 'file', handler: string, appName: string | null, removable: boolean, systemDefault: boolean }
interface View { available: boolean, rules: Rule[], error?: string }

const WEB: Rule = { id: 'web', label: 'Web links', kind: 'web', handler: 'default', appName: null, removable: false, systemDefault: true }
const MARKDOWN: Rule = { id: 'markdown', label: 'Markdown (.md, .markdown)', kind: 'file', handler: 'default', appName: null, removable: false, systemDefault: true }

// A main process that keeps rules the way link-preferences.cjs does, as far as
// this section can tell.
function settingsBridge(start: View = { available: true, rules: [WEB, MARKDOWN] }) {
  let view: View = structuredClone(start)
  const answer = (error?: string): View => (error ? { ...view, error } : view)
  const set = (id: string, change: Partial<Rule>) => {
    view = { ...view, rules: view.rules.map((rule) => (rule.id === id ? { ...rule, ...change } : rule)) }
  }
  const api = {
    get: vi.fn(async () => answer()),
    setHandler: vi.fn(async (id: string, handler: string) => { set(id, { handler, appName: null }); return answer() }),
    chooseApp: vi.fn(async (id: string) => { set(id, { handler: 'app', appName: 'QLMarkdown' }); return answer() }),
    addType: vi.fn(async (extension: string) => {
      const ext = extension.replace(/^\./, '').toLowerCase()
      if (ext === 'command') return answer('blocked')
      // as main does, a type off the allow-list starts as Reveal, with no System default
      const systemDefault = ext !== 'py'
      view = {
        ...view,
        rules: [...view.rules, { id: `ext:${ext}`, label: `.${ext}`, kind: 'file', handler: systemDefault ? 'default' : 'reveal', appName: null, removable: true, systemDefault }],
      }
      return answer()
    }),
    removeType: vi.fn(async (id: string) => { view = { ...view, rules: view.rules.filter((rule) => rule.id !== id) }; return answer() }),
  }
  Object.defineProperty(window, 'agentInboxLinkSettings', { configurable: true, value: api })
  return api
}

const section = () => document.getElementById('link-settings')
const select = (id: string) => section()?.querySelector<HTMLSelectElement>(`select[data-rule="${id}"]`) ?? null
const choose = (el: HTMLSelectElement | null, value: string) => {
  if (!el) throw new Error('choose(): no select')
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const options = (el: HTMLSelectElement | null) => [...(el?.options ?? [])].map((o) => [o.value, o.textContent])

describe('Settings → Opening files (issue #300 part 2)', () => {
  it('lists web links and Markdown with their choices, and saves a choice through main', async () => {
    const api = settingsBridge()
    db = freshDb()
    await bootApp(db)

    // the group's name is the heading; the rules need no line of explanation
    expect(section()?.querySelector('h3')).toBeNull()
    expect(section()?.querySelector<HTMLElement>('.setup-hint')?.hidden).toBe(true)
    expect(options(select('web'))).toEqual([['default', 'Default browser'], ['choose', 'Choose app…']])
    expect(options(select('markdown'))).toEqual([
      ['default', 'System default'], ['quicklook', 'Quick Look'], ['reveal', 'Show in Finder'], ['choose', 'Choose app…'],
    ])
    expect(section()?.querySelector(`label[for="${select('web')?.id}"]`)?.textContent).toBe('Web links')
    expect(section()?.querySelector(`label[for="${select('markdown')?.id}"]`)?.textContent).toBe('Markdown')

    choose(select('markdown'), 'quicklook')
    await settle()
    expect(api.setHandler).toHaveBeenCalledWith('markdown', 'quicklook')
    expect(select('markdown')?.value).toBe('quicklook')
    expect(document.activeElement).toBe(select('markdown'))
  })

  it('asks main to choose an app, names it, and never sends a path', async () => {
    const api = settingsBridge()
    db = freshDb()
    await bootApp(db)

    choose(select('markdown'), 'choose')
    await settle()
    expect(api.chooseApp).toHaveBeenCalledWith('markdown')
    expect(select('markdown')?.value).toBe('app')
    expect(options(select('markdown')).slice(-2)).toEqual([['app', 'QLMarkdown'], ['choose', 'Choose another app…']])
    for (const call of [...api.setHandler.mock.calls, ...api.chooseApp.mock.calls, ...api.addType.mock.calls]) {
      expect(JSON.stringify(call)).not.toMatch(/\//)
    }
  })

  it('adds and removes a file type, and says why one cannot be added', async () => {
    const api = settingsBridge()
    db = freshDb()
    await bootApp(db)
    const input = () => document.getElementById('link-add-type-input') as HTMLInputElement
    const form = () => section()?.querySelector<HTMLFormElement>('form.link-add-type')
    const submit = () => form()?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    const openAdd = () => {
      click(document.getElementById('link-add-open'))
      expect(form()?.hidden).toBe(false)
      expect(document.activeElement).toBe(input())
    }

    // the field shows only once Add a type is pressed
    expect(form()?.hidden).toBe(true)
    expect(document.getElementById('link-add-open')?.textContent).toBe('Add a type')
    openAdd()
    input().value = '.LOG'
    submit()
    await settle()
    expect(api.addType).toHaveBeenCalledWith('.LOG')
    expect(select('ext:log')).not.toBeNull()
    expect(section()?.querySelector(`label[for="${select('ext:log')?.id}"]`)?.textContent).toBe('log')
    expect(options(select('ext:log')).map(([value]) => value)).toEqual(['default', 'quicklook', 'reveal', 'choose', 'remove'])
    expect(input().value).toBe('')
    expect(form()?.hidden).toBe(true)
    expect(document.activeElement).toBe(document.getElementById('link-add-open'))

    openAdd()
    input().value = '.py'
    submit()
    await settle()
    expect(options(select('ext:py'))).toEqual([['quicklook', 'Quick Look'], ['reveal', 'Show in Finder'], ['choose', 'Choose app…'], ['remove', 'Remove this type']])
    expect(select('ext:py')?.value).toBe('reveal')

    openAdd()
    input().value = '.command'
    submit()
    await settle()
    expect(section()?.querySelector('.link-settings-message')?.textContent).toBe('Agent Inbox never opens that type of file, so it can’t have a rule.')
    expect(input().value).toBe('.command')
    expect(form()?.hidden).toBe(false)

    choose(select('ext:log'), 'remove')
    await settle()
    expect(api.removeType).toHaveBeenCalledWith('ext:log')
    expect(select('ext:log')).toBeNull()
  })

  it('says per-type apps are macOS-only where main offers none, and points a browser at the app', async () => {
    settingsBridge({ available: false, rules: [] })
    db = freshDb()
    await bootApp(db)
    expect(section()?.querySelector('.setup-hint')?.textContent).toBe('Links open with your system’s apps. Choosing an app per file type needs macOS.')
    expect(section()?.querySelector('select, form')).toBeNull()
  })

  it('in a viewer the app does not own, says where the setting works, and asks again when Settings opens', async () => {
    const api = settingsBridge({ available: false, rules: [], error: 'unowned' })
    db = freshDb()
    await bootApp(db)
    expect(api.get).toHaveBeenCalledOnce()
    expect(section()?.querySelector('.setup-hint')?.textContent)
      .toBe('Only Agent Inbox’s own window can change these, not a viewer it found already running.')
    expect(section()?.querySelector('.link-settings-message')?.textContent).toBe('')
    expect(section()?.querySelector('select, form')).toBeNull()

    // main has re-proved the viewer since: opening Settings shows the rules
    api.get.mockResolvedValue({ available: true, rules: [WEB, MARKDOWN] })
    click(document.getElementById('gear'))
    await settle()
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(section()?.querySelector<HTMLElement>('.setup-hint')?.hidden).toBe(true)
    expect(select('markdown')).not.toBeNull()
    expect(section()?.querySelector('form.link-add-type')).not.toBeNull()
  })

  it('in a browser, only says where the setting lives', async () => {
    db = freshDb()
    await bootApp(db)
    expect(section()?.querySelector('.setup-hint')?.textContent).toBe('Choose the apps that open links in the Agent Inbox app on macOS.')
    expect(section()?.querySelector('select, form')).toBeNull()
  })
})

// Settings → Terminal (#586): a main process that keeps the choice the way link-preferences.cjs does
function terminalBridge(start: { available: boolean; terminal?: string; error?: string } = { available: true, terminal: 'terminal' }) {
  let view = { ...start }
  const api = {
    ...settingsBridge(),
    getTerminal: vi.fn(async () => ({ ...view })),
    setTerminal: vi.fn(async (id: string) => { view = { ...view, terminal: id }; return { ...view } }),
  }
  Object.defineProperty(window, 'agentInboxLinkSettings', { configurable: true, value: api })
  return Object.assign(api, { set: (next: typeof view) => { view = next } })
}
const terminalSection = () => document.getElementById('terminal-settings')
// Terminal for sessions: Terminal | iTerm2, one radio group
const terminalRadios = () => [...(terminalSection()?.querySelectorAll<HTMLInputElement>('[role="radiogroup"] input[type="radio"]') ?? [])]
const terminalValue = () => terminalRadios().find((radio) => radio.checked)?.value
const chooseTerminal = (value: string) => click(terminalRadios().find((radio) => radio.value === value))

describe('Settings → Opening files → Terminal for sessions (#586)', () => {
  it('shows the terminal choice in the desktop app and saves it through main', async () => {
    const api = terminalBridge()
    db = freshDb()
    await bootApp(db)
    expect(terminalSection()?.hidden).toBe(false)
    expect(terminalSection()?.querySelector('h3')).toBeNull()
    expect(terminalSection()?.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Terminal for sessions')
    expect(terminalRadios().map((radio) => [radio.value, radio.nextElementSibling?.textContent])).toEqual([['terminal', 'Terminal'], ['iterm2', 'iTerm2']])
    expect(terminalValue()).toBe('terminal')
    chooseTerminal('iterm2')
    await settle()
    expect(api.setTerminal).toHaveBeenCalledOnce()
    expect(api.setTerminal).toHaveBeenCalledWith('iterm2')
    expect(terminalValue()).toBe('iterm2')
    expect(terminalSection()?.querySelector('.link-settings-message')?.textContent).toBe('')
  })

  it('shows what main stored, and asks again when Settings reopens', async () => {
    const api = terminalBridge({ available: true, terminal: 'iterm2' })
    db = freshDb()
    await bootApp(db)
    expect(terminalValue()).toBe('iterm2')
    expect(api.getTerminal).toHaveBeenCalledOnce()
    api.set({ available: true, terminal: 'terminal' })
    click(document.getElementById('gear'))
    await settle()
    expect(api.getTerminal).toHaveBeenCalledTimes(2)
    expect(terminalValue()).toBe('terminal')
  })

  it('shows no terminal choice in the browser, where the Links hint still shows', async () => {
    db = freshDb()
    await bootApp(db)
    expect(terminalSection()).toBeNull()
    expect(section()?.querySelector('.setup-hint')?.textContent).toMatch(/^Choose the apps that open links/)
  })

  it.each([
    ['a viewer it does not own', { available: false, error: 'unowned' }],
    ['a system other than macOS', { available: false }],
  ])('draws no terminal choice for %s', async (_name, view) => {
    terminalBridge(view)
    db = freshDb()
    await bootApp(db)
    expect(terminalSection()?.hidden).toBe(true)
    expect(terminalSection()?.querySelector('.link-settings-message')?.textContent).toBe('')
  })

  it('shows main’s refusal with the value main kept, never the one it refused', async () => {
    const api = terminalBridge({ available: true, terminal: 'iterm2' })
    db = freshDb()
    await bootApp(db)
    api.setTerminal.mockResolvedValueOnce({ available: true, terminal: 'iterm2', error: 'invalid' })
    chooseTerminal('terminal')
    await settle()
    expect(terminalSection()?.querySelector('.link-settings-message')?.textContent).toBe('That setting couldn’t be changed.')
    expect(terminalValue()).toBe('iterm2')
    api.setTerminal.mockRejectedValueOnce(new Error('gone'))
    chooseTerminal('terminal')
    await settle()
    expect(terminalSection()?.querySelector('.link-settings-message')?.textContent).toBe('Agent Inbox couldn’t save that. Try again.')
  })

  it('tells the Terminal buttons to refresh once a choice is saved, and not after a refusal', async () => {
    const launch = vi.fn(async () => ({ owned: true, enabled: true, available: true, canEnable: true, terminal: 'terminal' }))
    Object.defineProperty(window, 'agentInboxLaunch', { configurable: true, value: { available: launch, onStartProgress: () => true } })
    const api = terminalBridge()
    db = freshDb()
    try {
      await bootApp(db)
      const before = launch.mock.calls.length
      chooseTerminal('iterm2')
      await settle()
      expect(launch.mock.calls.length).toBe(before + 1)
      api.setTerminal.mockResolvedValueOnce({ available: true, terminal: 'iterm2', error: 'invalid' })
      chooseTerminal('terminal')
      await settle()
      expect(launch.mock.calls.length).toBe(before + 1)
    } finally {
      Reflect.deleteProperty(window, 'agentInboxLaunch')
    }
  })
})

describe('file chip actions (issue #300 part 2)', () => {
  async function card() {
    db = freshDb()
    const id = insertItem(db, { project: 'alpha', agent: 'claude', stream: 'main', kind: 'question', title: 'Read it', detail: 'See /Users/s/docs/spec.md' })
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    return row(id)!.querySelector<HTMLElement>('.nrow-card .card-links')!
  }

  it('in the desktop app, reveals a file through main and copies its path', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    const open = vi.fn(async () => ({ ok: true, action: 'revealed', reason: 'requested' }))
    Object.defineProperty(window, 'agentInboxLinks', { configurable: true, value: { open, filesAvailable: async () => true } })
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      const strip = await card()
      const group = strip.querySelector<HTMLElement>('.link-file')!
      expect(group.getAttribute('role')).toBe('group')
      expect([...group.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim()))
        .toEqual(['File spec.md', 'Reveal in Finder: spec.md', 'Copy path: spec.md'])

      click(group.querySelector('[data-link-action="reveal"]'))
      await settle()
      expect(open).toHaveBeenCalledWith({ kind: 'file', path: '/Users/s/docs/spec.md', reveal: true })
      expect(document.getElementById('linkOpenStatus')?.textContent).toBe('Shown in Finder.')

      click(group.querySelector('[data-link-action="copy"]'))
      await settle()
      expect(writeText).toHaveBeenCalledWith('/Users/s/docs/spec.md')
      expect(document.getElementById('linkOpenStatus')?.textContent).toBe('Copied the path.')
      expect(open).toHaveBeenCalledTimes(1)
    } finally {
      Reflect.deleteProperty(navigator, 'platform')
    }
  })

  it('says when the app chosen for a type has gone, or is one main refuses to launch', async () => {
    const open = vi.fn(async () => ({ ok: false, reason: 'app-missing' }))
    Object.defineProperty(window, 'agentInboxLinks', { configurable: true, value: { open, filesAvailable: async () => true } })
    const strip = await card()
    click(strip.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(document.getElementById('linkOpenStatus')?.textContent).toBe('The app chosen in Settings → Opening files is gone. Choose another there.')
    open.mockResolvedValueOnce({ ok: false, reason: 'app-refused' })
    click(strip.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(document.getElementById('linkOpenStatus')?.textContent).toBe('Agent Inbox won’t open links with the app chosen in Settings → Opening files. Choose another there.')
  })

  it('in a viewer the app does not own, a file chip has neither action, and copies its path', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    const open = vi.fn(async () => ({ ok: true, action: 'opened' }))
    Object.defineProperty(window, 'agentInboxLinks', { configurable: true, value: { open, filesAvailable: async () => false } })
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      const strip = await card()
      expect(strip.querySelector('.link-file, [data-link-action]')).toBeNull()
      const chip = strip.querySelector<HTMLElement>('button[data-link-kind="file"]')!
      expect(chip.title).toBe('Copy path: /Users/s/docs/spec.md')
      click(chip)
      await settle()
      expect(writeText).toHaveBeenCalledWith('/Users/s/docs/spec.md')
      expect(document.getElementById('linkOpenStatus')?.textContent).toBe('Copied the path. Files open only in Agent Inbox’s own window.')
      expect(open).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(navigator, 'platform')
    }
  })

  it('in a browser, keeps the plain chip, whose click already copies the path', async () => {
    const strip = await card()
    expect(strip.querySelector('.link-file, [data-link-action]')).toBeNull()
    expect(strip.querySelector('button[data-link-kind="file"]')).not.toBeNull()
  })
})
