// @vitest-environment jsdom
// Release 4 (L2 to L5, L7, L8, L10): one key owner opens the launcher. ⌘K and Ctrl K toggle it anywhere, over
// Settings, sheets and dialogs too; / opens it outside a field; while it is open no key typed into it reaches the
// page, and Escape closes it alone, focus back where it was. The top bar's control is a button that opens it.
// Synthetic values: garden, kitchen, place words.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertActivity, upsertBoard } from '../../src/store.js'
import { advanceClock, answerInput, bootApp, buttonLabelled, changedPollTick, click, freshDb, row, rows, settle, type, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(async () => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.remove()
  await vi.advanceTimersByTimeAsync(300)
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxLaunch')
})

function open(): Database.Database {
  db = freshDb()
  return db
}

const A = { stream: '', agent: 'claude-code' }

function key(target: EventTarget | null, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  ;(target ?? document.body).dispatchEvent(event)
  return event
}
const here = () => document.activeElement ?? document.body
const commandK = (init: KeyboardEventInit = { metaKey: true }) => key(here(), { key: 'k', ...init })
const launcher = () => document.getElementById('launcher')
const field = () => document.getElementById('launcherInput') as HTMLInputElement | null
const shown = (id: string) => {
  const el = document.getElementById(id)
  return !!el && !el.hidden
}

// a stand-in for main's launch bridge, enough for the New session dialog to open
function launchBridge() {
  const api = {
    available: vi.fn(async () => ({ owned: true, enabled: true, available: true, canEnable: true })),
    setEnabled: vi.fn(async () => ({ ok: true, enabled: true })),
    start: vi.fn(async () => ({ ok: true, launch: '11111111-2222-4333-8444-555555555555' })),
    onStartProgress: vi.fn(() => true),
    chooseFolder: vi.fn(async () => ({ ok: true, folder: '/work/garden', project: 'garden', repository: true })),
  }
  Object.defineProperty(window, 'agentInboxLaunch', { configurable: true, value: api })
  return api
}
const newSessionButton = () => document.querySelector<HTMLButtonElement>('#dashboard .working-lane > .ah-lane-head .ah-new')
async function openNewSession(text = ''): Promise<HTMLTextAreaElement> {
  click(newSessionButton())
  await settle()
  const prompt = document.querySelector<HTMLTextAreaElement>('dialog.launch-dialog textarea[name="prompt"]')!
  if (text) type(prompt, text)
  prompt.focus()
  return prompt
}

describe('the launcher\'s keys', () => {
  it('opens over Settings, Plan flow, the review queue, the Keys sheet, a guide sheet and a launch dialog', async () => {
    const d = open()
    launchBridge()
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    upsertBoard(d, { project: 'garden', ...A, title: 'Garden release', rows: [{ label: 'Buy seeds', status: 'partial' }] } as never)
    await bootApp(d)
    await changedPollTick(d)
    const opensOver = (layer: string, stillOpen: () => boolean, init: KeyboardEventInit = { metaKey: true }) => {
      const event = commandK(init)
      expect(event.defaultPrevented, layer).toBe(true)
      expect(document.body.lastElementChild?.id, layer).toBe('launcher')
      expect(document.activeElement, layer).toBe(field())
      expect(stillOpen(), layer).toBe(true)
      key(field(), { key: 'Escape' })
      expect(launcher(), layer).toBeNull()
    }

    click(document.getElementById('gear'))
    await settle()
    opensOver('Settings', () => shown('setup'), { ctrlKey: true })
    // a guide sheet from Settings' first group's own Guide link (the note's entry 16)
    click(document.querySelector('#setup .settings-group[data-group="general"] .settings-head .guide-link'))
    await settle()
    opensOver('a guide sheet', () => shown('guideSheet'))
    click(document.querySelector('#guideSheet .guide-close'))
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()

    click(buttonLabelled('Review queue'))
    await settle()
    opensOver('the review queue', () => shown('lightbox'))
    key(document.querySelector('#lightbox .lb-panel'), { key: 'Escape' })
    await settle()

    click(document.getElementById('keyboardHelp'))
    await settle()
    opensOver('the Keys sheet', () => shown('keyboardbox'))
    key(here(), { key: 'Escape' })
    await settle()

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards [data-card-id] > summary'))
    await settle()
    click(document.querySelector('#boards [data-card-id] .plan-flow-open'))
    await settle()
    opensOver('Plan flow', () => shown('missionbox'))
    key(here(), { key: 'Escape' })
    await settle()

    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await openNewSession()
    opensOver('a launch dialog', () => !!document.querySelector('dialog.launch-dialog'))
    click(buttonLabelled('Cancel', document.querySelector('dialog.launch-dialog') ?? document))
    await settle()
  })

  it('ignores ⌘⇧K and Ctrl Alt K', async () => {
    await bootApp(open())
    const shifted = commandK({ metaKey: true, shiftKey: true })
    const alt = commandK({ ctrlKey: true, altKey: true })
    expect(launcher()).toBeNull()
    expect(shifted.defaultPrevented).toBe(false)
    expect(alt.defaultPrevented).toBe(false)
  })

  it('/ on a focused button opens; in a field it types', async () => {
    const d = open()
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    await bootApp(d)
    document.getElementById('gear')!.focus()
    const slash = key(here(), { key: '/' })
    expect(slash.defaultPrevented).toBe(true)
    expect(launcher()).not.toBeNull()
    expect(field()?.value).toBe('')
    key(field(), { key: 'Escape' })
    expect(launcher()).toBeNull()

    click(rows()[0])
    await settle()
    const reply = answerInput()!
    expect(reply).not.toBeNull()
    reply.focus()
    const typed = key(reply, { key: '/' })
    expect(launcher()).toBeNull()
    expect(typed.defaultPrevented).toBe(false)
  })

  it('/ with the key caps showing closes them and opens', async () => {
    await bootApp(open())
    key(document.body, { key: 'f' })
    expect(document.documentElement.classList.contains('keys-shown')).toBe(true)
    key(document.body, { key: '/' })
    expect(document.documentElement.classList.contains('keys-shown')).toBe(false)
    expect(launcher()).not.toBeNull()
    expect(field()?.value).toBe('')
  })

  it('letters typed in the launcher reach no page handler', async () => {
    const d = open()
    const first = insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?', options: [{ label: 'Front bed' }, { label: 'Back bed' }] })
    advanceClock()
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which hose?' })
    const posts: string[] = []
    await bootApp(d, {
      interceptFetch: async (input, init, next) => {
        if ((init?.method ?? 'GET').toUpperCase() !== 'GET') posts.push(String(input))
        return await next()
      },
    })
    click(row(first))
    await settle()
    const tab = () => document.querySelector('.tab[aria-selected="true"]')?.getAttribute('data-tab')
    const before = { tab: tab(), front: document.querySelector('.nrow-card')?.closest('[data-card-id]')?.getAttribute('data-card-id') }
    commandK()
    for (const letter of ['1', 'e', 'x', 's', 'p', 'j', 'f', 'g', 'p']) {
      const event = key(field(), { key: letter })
      expect(event.defaultPrevented, letter).toBe(false)
    }
    await vi.advanceTimersByTimeAsync(6000)
    expect(posts).toEqual([])
    expect(launcher()).not.toBeNull()
    expect(tab()).toBe(before.tab)
    expect(document.querySelector('.nrow-card')?.closest('[data-card-id]')?.getAttribute('data-card-id')).toBe(before.front)
    expect(document.documentElement.classList.contains('keys-shown')).toBe(false)
    expect(document.documentElement.hasAttribute('data-go-prefix')).toBe(false)
  })

  it('find types over the Keys sheet and with the key caps on', async () => {
    await bootApp(open())
    key(document.body, { key: '?', shiftKey: true })
    expect(shown('keyboardbox')).toBe(true)
    commandK()
    for (const letter of ['f', 'i', 'n', 'd']) expect(key(field(), { key: letter }).defaultPrevented, letter).toBe(false)
    type(field(), 'find')
    expect(field()?.value).toBe('find')
    expect(shown('keyboardbox')).toBe(true)
    expect(document.documentElement.classList.contains('keys-shown')).toBe(false)
    key(field(), { key: 'Escape' })
    key(here(), { key: 'Escape' })
    await settle()
    expect(shown('keyboardbox')).toBe(false)

    key(document.body, { key: 'f' })
    expect(document.documentElement.classList.contains('keys-shown')).toBe(true)
    commandK()
    expect(document.documentElement.classList.contains('keys-shown')).toBe(false)
    for (const letter of ['f', 'i', 'n', 'd']) expect(key(field(), { key: letter }).defaultPrevented, letter).toBe(false)
    type(field(), 'find')
    expect(field()?.value).toBe('find')
    expect(document.documentElement.classList.contains('keys-shown')).toBe(false)
  })

  it('Escape closes the launcher, then the layer under it, one per press', async () => {
    const d = open()
    launchBridge()
    upsertActivity(d, { session: 's1', project: 'garden', stream: '', agent: 'claude-code', doing: 'Planting', host: 'claude-code' } as never)
    await bootApp(d)
    await changedPollTick(d)

    // a launch dialog holding typed text
    const prompt = await openNewSession('plant the beans')
    commandK()
    key(field(), { key: 'Escape' })
    expect(launcher()).toBeNull()
    expect(document.querySelector('dialog.launch-dialog')).not.toBeNull()
    expect(document.activeElement).toBe(prompt)
    expect(prompt.value).toBe('plant the beans')
    // the second Escape reaches the dialog and closes it, as its Cancel does
    key(prompt, { key: 'Escape' })
    expect(launcher()).toBeNull()
    expect(document.querySelector('dialog.launch-dialog')).toBeNull()
    await settle()

    // a session panel: in a window that has focus it takes focus as it opens, and the launcher gives it back
    const panel = () => document.querySelector<HTMLElement>('#dashboard .dash-focus')!
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(document.querySelector('[data-session-card="session:s1"] .sc-doing'))
    await settle()
    expect(panel().hidden).toBe(false)
    expect(document.activeElement).toBe(document.getElementById('dashFocusTitle'))
    commandK()
    key(field(), { key: 'Escape' })
    expect(launcher()).toBeNull()
    expect(panel().hidden).toBe(false)
    expect(document.activeElement).toBe(document.getElementById('dashFocusTitle'))
    key(here(), { key: 'Escape' })
    await settle()
    expect(panel().hidden).toBe(true)
    hasFocus.mockRestore()

    // the Keys sheet
    click(document.getElementById('keyboardHelp'))
    await settle()
    commandK()
    key(field(), { key: 'Escape' })
    expect(launcher()).toBeNull()
    expect(shown('keyboardbox')).toBe(true)
    key(here(), { key: 'Escape' })
    expect(shown('keyboardbox')).toBe(false)

    // Settings
    click(document.getElementById('gear'))
    await settle()
    commandK()
    key(field(), { key: 'Escape' })
    expect(launcher()).toBeNull()
    expect(shown('setup')).toBe(true)
    key(here(), { key: 'Escape' })
    await settle()
    expect(shown('setup')).toBe(false)
  })

  it('after Escape the launcher is gone and J moves the queue', async () => {
    const d = open()
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    advanceClock()
    insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which hose?' })
    await bootApp(d)
    const [, second] = rows()
    commandK()
    key(field(), { key: 'Escape' })
    expect(launcher()).toBeNull()
    // no layer is left open (the page's dialogs carry aria-modal while hidden)
    expect([...document.querySelectorAll('[aria-modal="true"]')].filter((el) => !el.closest('[hidden]'))).toEqual([])
    key(here(), { key: 'j' })
    key(here(), { key: 'j' })
    expect(document.activeElement).toBe(row(second!.dataset.cardId!))
  })

  it('⌘K from Find\'s field and back returns focus to it', async () => {
    await bootApp(open())
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    const query = document.getElementById('findQuery') as HTMLInputElement
    query.focus()
    expect(commandK().defaultPrevented).toBe(true)
    expect(launcher()).not.toBeNull()
    expect(document.querySelector<HTMLElement>('.floating-search')!.hidden).toBe(false)
    expect(commandK().defaultPrevented).toBe(true)
    expect(launcher()).toBeNull()
    expect(document.activeElement).toBe(query)
  })

  it('⌘, while the launcher is open stops at the launcher', async () => {
    await bootApp(open())
    commandK()
    key(field(), { key: ',', metaKey: true })
    expect(launcher()).not.toBeNull()
    expect(shown('setup')).toBe(false)
  })

  it('the search button opens it', async () => {
    await bootApp(open())
    const search = document.getElementById('search')!
    expect(search.tagName).toBe('BUTTON')
    expect(search.hasAttribute('aria-label')).toBe(false)
    expect(search.getAttribute('aria-haspopup')).toBe('dialog')
    expect(search.getAttribute('aria-keyshortcuts')).toBe('Meta+K Control+K')
    const words = [...search.childNodes].filter((n) => !(n instanceof Element && n.getAttribute('aria-hidden') === 'true'))
      .map((n) => n.textContent).join('').trim()
    expect(words).toBe('Go to or do anything')
    expect(search.closest('.floating-search')?.hasAttribute('role')).toBe(false)
    click(search)
    expect(launcher()).not.toBeNull()
    expect(document.activeElement).toBe(field())
  })
})
