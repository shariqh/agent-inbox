// @vitest-environment jsdom
// test/dom/guide-sheet.test.ts: the Guide link on every Settings group and the guide sheet it opens:
// the page each group names, Escape closing only the sheet, the sheet surviving the poll and a Google
// Drive redraw, and the other Mac's page and a guest's page having the links too.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { GUIDE_PAGES } from '../../public/guide-pages.js'
import { insertItem } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { scratchDir } from '../scratch.js'
import { bootApp, click, freshDb, pollTick, settle, setViewport, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  for (const name of ['agentInboxDesk', 'agentInboxConnect', 'agentInboxSetup']) Reflect.deleteProperty(window, name)
})

const PAGES = new Map(GUIDE_PAGES.map((page) => [page.id, page.title]))
const GROUPS: [string, string][] = [
  ['General', 'general'], ['Inbox', 'inbox'], ['Projects', 'projects'], ['Google Drive', 'google-drive'], ['Opening files', 'opening-files'],
  ['Macs', 'macs'], ['Agents', 'agents'], ['Updates', 'updates'],
]

function seed() {
  db = freshDb()
  insertItem(db, { project: 'garden', agent: 'claude', stream: 'main', kind: 'question', title: 'Water it?', detail: 'One ask.' })
  return db
}

const tab = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('#setup .settings-nav .settings-tab')].find((t) => t.textContent === label)!
// the group the index marks current: a press on its entry chose it
const currentGroup = () => document.querySelector<HTMLElement>('#setup .settings-nav .settings-tab[aria-current="true"]')!.dataset.group
const groupHead = () => document.querySelector<HTMLElement>(`#setup .settings-group[data-group="${currentGroup()}"] .settings-head`)!
const sheet = () => document.getElementById('guideSheet') as HTMLElement
const scroller = () => sheet().querySelector<HTMLElement>('.guide-scroll')!
const sheetTitle = () => document.getElementById('guideSheetTitle')!.textContent
const question = () => groupHead().querySelector<HTMLButtonElement>('.guide-link')!
const settingsShown = () => !document.getElementById('setup')!.hidden

async function openSettings() {
  click(document.getElementById('gear'))
  await settle()
}

describe('the Guide link on a Settings group', () => {
  it('every Settings group has a Guide link that opens its page', async () => {
    await bootApp(seed())
    await openSettings()
    expect(sheet().hidden).toBe(true)
    for (const [label, page] of GROUPS) {
      click(tab(label))
      expect(groupHead().querySelector('.settings-heading')?.textContent).toBe(label)
      expect(question().getAttribute('aria-label')).toBe(`Guide: ${label}`)
      click(question())
      expect({ label, shown: !sheet().hidden, title: sheetTitle() }).toEqual({ label, shown: true, title: PAGES.get(page) })
      click(document.querySelector('.guide-close'))
      expect(sheet().hidden).toBe(true)
    }
  })

  it('draws the page: the summary as the lead, its sections, and a way to the list of guides', async () => {
    await bootApp(seed())
    await openSettings()
    click(tab('Agents'))
    click(question())
    const page = GUIDE_PAGES.find((candidate) => candidate.id === 'agents')!
    expect(document.querySelector('.guide-lead')?.textContent).toBe(page.summary)
    expect(document.querySelectorAll('#guideSheet .guide-body h3').length).toBeGreaterThan(2)
    expect(document.querySelectorAll('#guideSheet .guide-body ol').length).toBeGreaterThan(0)
    const all = document.querySelector<HTMLButtonElement>('#guideSheet .guide-sheet-head .guide-all')!
    expect(all.textContent).toBe('All guides')
    expect(all.hidden).toBe(false)
    click(all)
    expect(all.hidden).toBe(true)
    expect(sheetTitle()).toBe('Agent Inbox Guide')
    const links = [...document.querySelectorAll<HTMLButtonElement>('#guideSheet .guide-contents button')]
    expect(links.map((b) => b.dataset.guide)).toEqual(GUIDE_PAGES.map((candidate) => candidate.id))
    click(links[1])
    expect(sheetTitle()).toBe(PAGES.get('general'))
  })

  it('× closes the sheet and gives the keyboard back to the Guide link', async () => {
    await bootApp(seed())
    await openSettings()
    click(question())
    expect(document.activeElement).toBe(document.getElementById('guideSheetTitle'))
    click(document.querySelector('.guide-close'))
    expect(sheet().hidden).toBe(true)
    expect(document.activeElement).toBe(question())
  })

  it('Escape in the sheet closes only the sheet', async () => {
    await bootApp(seed())
    await openSettings()
    click(question())
    const step = document.querySelector<HTMLElement>('#guideSheet .guide-body li')!
    step.tabIndex = -1
    step.focus()
    expect(document.activeElement).toBe(step)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    step.dispatchEvent(event)
    expect(sheet().hidden).toBe(true)
    expect(settingsShown()).toBe(true)
    expect(document.activeElement).toBe(question())
    // with the sheet closed, Escape closes Settings as before
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await settle()
    expect(settingsShown()).toBe(false)
  })

  it('closes with Settings when it was opened from inside Settings', async () => {
    await bootApp(seed())
    await openSettings()
    click(question())
    expect(sheet().hidden).toBe(false)
    click(document.getElementById('gear'))
    await settle()
    expect(settingsShown()).toBe(false)
    expect(sheet().hidden).toBe(true)

    await openSettings()
    // the link that opened the sheet: General's, before Macs is pressed
    const opener = question()
    click(opener)
    click(tab('Macs'))
    expect(sheet().hidden).toBe(false)
    // Find takes the keyboard for its own field afterwards, so the focus the closing sheet gives is
    // caught as it happens: never the opener inside the hidden Settings
    const focusedInSettings: Element[] = []
    document.getElementById('setup')!.addEventListener('focusin', (event) => focusedInSettings.push(event.target as Element))
    const find = document.querySelector<HTMLButtonElement>('#tabs .tab[data-tab="find"]')!
    click(find)
    await settle()
    expect(settingsShown()).toBe(false)
    expect(sheet().hidden).toBe(true)
    expect(focusedInSettings).toEqual([])
    expect(document.activeElement).not.toBe(opener)
    expect(document.getElementById('setup')!.contains(document.activeElement)).toBe(false)
  })

  it('leaves a sheet opened from elsewhere open when Settings closes', async () => {
    await bootApp(seed())
    const link = document.createElement('button')
    link.dataset.guide = 'general'
    document.body.append(link)
    click(link)
    await openSettings()
    click(document.getElementById('gear'))
    await settle()
    expect(sheet().hidden).toBe(false)
  })

  it('gives the keyboard to a visible control when the Guide link that opened the sheet is hidden', async () => {
    await bootApp(seed())
    await openSettings()
    click(question())
    document.getElementById('setup')!.hidden = true
    const home = document.querySelector<HTMLElement>('#tabs .tab[data-tab="dashboard"]')!
    home.setAttribute('aria-selected', 'true')
    click(document.querySelector('.guide-close'))
    expect(sheet().hidden).toBe(true)
    expect(document.activeElement).toBe(home)

    document.getElementById('setup')!.hidden = false
    click(question())
    groupHead().replaceChildren()
    click(document.querySelector('.guide-close'))
    expect(document.activeElement).toBe(document.getElementById('gear'))
  })

  it('opens a guide link inside a page without losing where the keyboard goes back to', async () => {
    await bootApp(seed())
    await openSettings()
    click(tab('Macs'))
    click(question())
    const inner = document.querySelector<HTMLButtonElement>('#guideSheet .guide-body button[data-guide]')!
    const target = inner.dataset.guide!
    click(inner)
    expect(sheetTitle()).toBe(PAGES.get(target))
    click(document.querySelector('.guide-close'))
    expect(document.activeElement).toBe(question())
  })

  it('the sheet survives the poll and a Drive redraw, with its page and scroll position', async () => {
    const listeners = new Set<() => void>()
    const hub = { id: '0123abcd', label: 'studio', origin: 'https://studio.example.ts.net', machine: 'studio', state: 'online', reason: null }
    let current: { available: boolean; keychain: boolean; hub: typeof hub | null; problem: null; showing: null } = { available: true, keychain: true, hub: null, problem: null, showing: null }
    Object.defineProperty(window, 'agentInboxConnect', {
      configurable: true,
      value: {
        view: vi.fn(async () => current),
        connect: vi.fn(async () => ({ ok: false, reason: 'failed' })),
        forget: vi.fn(async () => ({ ok: true })),
        setDeskCommand: vi.fn(async () => ({ ok: false, reason: 'cancelled' })),
        show: vi.fn(async () => ({ ok: true, showing: null })),
        onChange: (callback: () => void) => { listeners.add(callback); return () => listeners.delete(callback) },
      },
    })
    await bootApp(seed())
    await openSettings()
    click(tab('Agents'))
    click(question())
    const title = sheetTitle()
    scroller().scrollTop = 120
    await pollTick()
    await pollTick()
    expect(sheetTitle()).toBe(title)
    expect(sheet().hidden).toBe(false)
    expect(scroller().scrollTop).toBe(120)
    // the Drive group draws again for a connection that changed
    current = { ...current, hub }
    for (const listener of [...listeners]) listener()
    await settle()
    expect(sheetTitle()).toBe(title)
    expect(sheet().hidden).toBe(false)
    expect(scroller().scrollTop).toBe(120)
    expect(document.activeElement?.closest('#guideSheet')).not.toBeNull()
  })
})

describe('Help menu items', () => {
  function fakeHelp() {
    const listeners = new Set<(what: string) => void>()
    Object.defineProperty(window, 'agentInboxSetup', {
      configurable: true,
      value: {
        available: vi.fn(async () => ({ open: false })),
        onOpenHelp: (callback: (what: string) => void) => { listeners.add(callback); return () => listeners.delete(callback) },
      },
    })
    return (what: string) => { for (const listener of [...listeners]) listener(what) }
  }

  it('Agent Inbox Guide shows the list of guides', async () => {
    const hear = fakeHelp()
    await bootApp(seed())
    expect(sheet().hidden).toBe(true)
    hear('guide')
    expect(sheet().hidden).toBe(false)
    expect(sheetTitle()).toBe('Agent Inbox Guide')
    expect(document.querySelectorAll('#guideSheet .guide-contents button').length).toBe(GUIDE_PAGES.length)
  })

  it('Keyboard shortcuts opens the shortcuts panel', async () => {
    const hear = fakeHelp()
    await bootApp(seed())
    const box = document.getElementById('keyboardbox') as HTMLElement
    expect(box.hidden).toBe(true)
    hear('keyboard')
    expect(box.hidden).toBe(false)
  })

  const logsAnswer = (logs: unknown[]) => async (input: RequestInfo | URL, _init: RequestInit | undefined, next: () => Promise<Response>) =>
    String(input) === '/api/logs' ? new Response(JSON.stringify({ logs }), { headers: { 'content-type': 'application/json' } }) : await next()
  const flush = async () => { for (let i = 0; i < 5; i++) await settle() }

  it('Logs shows a heading and a pre for every log, fetched each time it opens', async () => {
    const hear = fakeHelp()
    const answers = [
      [{ id: 'hook', title: 'Wake hooks', text: 'a hook ran\n', cut: false }, { id: 'agent-garden', title: 'garden', text: 'hello <b>\n', cut: true }],
      [{ id: 'hook', title: 'Wake hooks', text: 'a second read\n', cut: false }],
    ]
    let reads = 0
    await bootApp(seed(), {
      interceptFetch: async (input, init, next) => (String(input) === '/api/logs' ? logsAnswer(answers[reads++]!)(input, init, next) : await next()),
    })
    hear('logs')
    await flush()
    expect(sheet().hidden).toBe(false)
    expect(sheetTitle()).toBe('Logs')
    expect(sheet().querySelector('.guide-lead')!.textContent).toBe('What Agent Inbox wrote down on this Mac, newest last.')
    expect([...sheet().querySelectorAll('.guide-body h3')].map((h) => h.textContent)).toEqual(['Wake hooks', 'garden'])
    expect([...sheet().querySelectorAll('.guide-body pre')].map((pre) => pre.textContent)).toEqual(['a hook ran\n', 'hello <b>\n'])
    expect(sheet().querySelector('.guide-body b')).toBeNull()
    click(document.querySelector('.guide-close'))
    hear('logs')
    await flush()
    expect([...sheet().querySelectorAll('.guide-body pre')].map((pre) => pre.textContent)).toEqual(['a second read\n'])
    expect(reads).toBe(2)
  })

  it('Logs says so when nothing is logged yet', async () => {
    const hear = fakeHelp()
    await bootApp(seed(), { interceptFetch: logsAnswer([]) })
    hear('logs')
    await flush()
    expect(sheetTitle()).toBe('Logs')
    expect(sheet().querySelector('.guide-body')!.textContent).toBe('Nothing is logged yet.')
    expect(sheet().querySelectorAll('pre').length).toBe(0)
  })

  it('Logs says so when the read fails', async () => {
    const hear = fakeHelp()
    await bootApp(seed(), { interceptFetch: async (input, _init, next) => (String(input) === '/api/logs' ? new Response('{}', { status: 500 }) : await next()) })
    hear('logs')
    await flush()
    expect(sheetTitle()).toBe('Logs')
    expect(sheet().querySelector('.guide-body')!.textContent).toBe('The logs could not be read.')
  })

  const toldAnswer = (body: unknown, status = 200) => async (input: RequestInfo | URL, _init: RequestInit | undefined, next: () => Promise<Response>) =>
    String(input) === '/api/agents-told' ? new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) : await next()
  const TOLD = {
    block: '## Flags\n\nReport to <the garden>.\n',
    hosts: [{ host: 'Claude Code', text: 'wake the studio\n' }, { host: 'OpenCode', text: 'open the kitchen\n' }],
    skills: [{ agent: 'unslop', linkedIn: ['Claude Code'] }, { agent: 'make-agents', linkedIn: ['Claude Code', 'Codex and Copilot CLI'] }, { agent: 'orchard', linkedIn: [] }],
  }

  it('What agents are told shows the block, each program\'s own lines and the linked skills', async () => {
    const hear = fakeHelp()
    await bootApp(seed(), { interceptFetch: toldAnswer(TOLD) })
    hear('told')
    await flush()
    expect(sheet().hidden).toBe(false)
    expect(sheetTitle()).toBe('What agents are told')
    expect(sheet().querySelector('.guide-lead')!.textContent).toBe('What Set up agents tells your agent programs, and the agent skills they can use.')
    expect([...sheet().querySelectorAll('.guide-body h3')].map((h) => h.textContent)).toEqual(['Every program', 'Claude Code also reads', 'OpenCode also reads', 'Agent skills'])
    expect([...sheet().querySelectorAll('.guide-body pre')].map((pre) => pre.textContent)).toEqual(['## Flags\n\nReport to <the garden>.\n', 'wake the studio\n', 'open the kitchen\n'])
    expect([...sheet().querySelectorAll('.guide-body li')].map((li) => li.textContent)).toEqual([
      'unslop: Claude Code', 'make-agents: Claude Code, Codex and Copilot CLI', 'orchard: not linked',
    ])
    expect(sheet().querySelector('.guide-body b')).toBeNull()
  })

  it('What agents are told says so when no agent skills are linked', async () => {
    const hear = fakeHelp()
    await bootApp(seed(), { interceptFetch: toldAnswer({ ...TOLD, hosts: [], skills: [] }) })
    hear('told')
    await flush()
    expect([...sheet().querySelectorAll('.guide-body h3')].map((h) => h.textContent)).toEqual(['Every program', 'Agent skills'])
    expect(sheet().querySelectorAll('.guide-body li').length).toBe(0)
    expect(sheet().querySelector('.guide-body')!.textContent).toContain('No agent skills are linked.')
  })

  it('What agents are told says so when the read fails', async () => {
    const hear = fakeHelp()
    await bootApp(seed(), { interceptFetch: toldAnswer({}, 500) })
    hear('told')
    await flush()
    expect(sheetTitle()).toBe('What agents are told')
    expect(sheet().querySelector('.guide-body')!.textContent).toBe('What agents are told could not be read.')
  })

  it('a Logs answer that arrives after another Help item does not replace it', async () => {
    const hear = fakeHelp()
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await bootApp(seed(), {
      interceptFetch: async (input, init, next) => {
        if (String(input) !== '/api/logs') return await next()
        await held
        return await logsAnswer([{ id: 'hook', title: 'Wake hooks', text: 'late\n', cut: false }])(input, init, next)
      },
    })
    hear('logs')
    hear('guide')
    release()
    await flush()
    expect(sheetTitle()).toBe('Agent Inbox Guide')
  })
})

describe('the other Mac’s page and a guest’s page', () => {
  const requests: string[] = []

  it('the other Mac’s page has the Guide link on its three groups, and no page is fetched', async () => {
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: {
        available: vi.fn(async () => ({ open: false })),
        connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.3.1' })),
        onConnection: vi.fn(() => () => {}),
        retry: vi.fn(async () => ({ ok: false })),
      },
    })
    requests.length = 0
    await bootApp(seed(), { interceptFetch: async (input, _init, next) => { requests.push(String(input)); return await next() } })
    await openSettings()
    expect(document.querySelectorAll('#setup .settings-head .guide-link')).toHaveLength(3)
    const before = requests.length
    for (const [label, page] of GROUPS.filter(([, id]) => ['general', 'inbox', 'google-drive'].includes(id))) {
      click(tab(label))
      click(question())
      expect({ label, title: sheetTitle() }).toEqual({ label, title: PAGES.get(page) })
    }
    expect(requests.slice(before).filter((url) => url.startsWith('/api/'))).toEqual([])
  })

  it('a guest’s page has the Guide link on General and Inbox', async () => {
    const d = seed()
    const home = scratchDir('guide-sheet-guest-')
    const viewer = createViewer(d, { agentHome: home, scope: ['garden'], guestOf: () => ({ login: 'friend@example.com', name: null, projects: ['garden'], agents: [] }) })
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: {
        available: vi.fn(async () => ({ open: false })),
        connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.3.1' })),
        onConnection: vi.fn(() => () => {}),
        retry: vi.fn(async () => ({ ok: false })),
      },
    })
    requests.length = 0
    await bootApp(d, { interceptFetch: async (input, init) => { requests.push(String(input)); return await viewer.request(String(input), init) } })
    await openSettings()
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    const labels = [...document.querySelectorAll('#setup .settings-nav .settings-tab')].map((t) => t.textContent)
    expect(labels).toEqual(['General', 'Inbox'])
    expect(document.querySelectorAll('#setup .settings-head .guide-link')).toHaveLength(2)
    const before = requests.length
    for (const [label, page] of GROUPS.slice(0, 2)) {
      click(tab(label))
      click(question())
      expect({ label, title: sheetTitle() }).toEqual({ label, title: PAGES.get(page) })
    }
    expect(requests.slice(before).filter((url) => url.startsWith('/api/'))).toEqual([])
  })
})

describe('the page beneath a sheet that covers the window', () => {
  const covered = () => [document.querySelector('.sidebar-shell')!, document.querySelector('.workspace-shell')!, document.querySelector('main')!]
  const inert = () => covered().map((part) => part.hasAttribute('inert') || Boolean(part.closest('[inert]')))
  const link = () => {
    const button = document.createElement('button')
    button.dataset.guide = 'general'
    document.body.append(button)
    return button
  }

  it('is unreachable by Tab below 1280px while the sheet is open, and reachable again once it closes', async () => {
    setViewport(1100)
    await bootApp(seed())
    expect(inert()).toEqual([false, false, false])
    click(link())
    expect(sheet().hidden).toBe(false)
    expect(inert()).toEqual([true, true, true])
    expect(sheet().closest('[inert]')).toBeNull()
    click(document.querySelector('.guide-close'))
    expect(inert()).toEqual([false, false, false])
  })

  it('stays usable beside the sheet at 1280px and wider', async () => {
    setViewport(1440)
    await bootApp(seed())
    click(link())
    expect(sheet().hidden).toBe(false)
    expect(inert()).toEqual([false, false, false])
  })

  it('follows the window across 1280px while the sheet stays open', async () => {
    setViewport(1440)
    await bootApp(seed())
    click(link())
    expect(inert()).toEqual([false, false, false])
    setViewport(1100)
    expect(inert()).toEqual([true, true, true])
    setViewport(1440)
    expect(inert()).toEqual([false, false, false])
    setViewport(1100)
    click(document.querySelector('.guide-close'))
    expect(inert()).toEqual([false, false, false])
    setViewport(1440)
    expect(sheet().hidden).toBe(true)
    expect(inert()).toEqual([false, false, false])
  })

  it('moves the keyboard into the sheet when the window narrows while it is in the page', async () => {
    setViewport(1440)
    await bootApp(seed())
    click(link())
    const inPage = document.querySelector<HTMLButtonElement>('#tabs .tab')!
    inPage.focus()
    expect(document.activeElement).toBe(inPage)
    setViewport(1100)
    expect(document.activeElement).toBe(document.getElementById('guideSheetTitle'))
    setViewport(1440)
    inPage.focus()
    expect(document.activeElement).toBe(inPage)
  })

  it('leaves the keyboard alone when it is already in the sheet', async () => {
    setViewport(1440)
    await bootApp(seed())
    click(link())
    const close = document.querySelector<HTMLButtonElement>('.guide-close')!
    close.focus()
    setViewport(1100)
    expect(document.activeElement).toBe(close)
  })

  it('gives the keyboard back to what opened the sheet', async () => {
    setViewport(1100)
    await bootApp(seed())
    const opener = link()
    opener.focus()
    click(opener)
    click(document.querySelector('.guide-close'))
    expect(document.activeElement).toBe(opener)
  })
})
