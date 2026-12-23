// @vitest-environment jsdom
// #787 All view, release 2, PR 5: the chats of both Macs on Find's Chats chip (pictures A and B). The
// laptop is the harness's own viewer and studio a second real viewer behind the fake channel; both list
// chats from a stand-in index that reads no file. Presses are real input events. Synthetic values:
// studio `ab12cd34`; projects garden, kitchen, orchard.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatEntry, ChatIndex } from '../../src/chat-index.js'
import { upsertActivity } from '../../src/store.js'
import { HUB, fakeChatIndex, freshDb } from '../all-fixtures.js'
import { T0, chatRowFor, findFor, openFindChats, pollTick, settle, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'
import type { AllPage } from './all-page.js'

useDomTest()
useAllBridges()
afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(window, 'agentInboxChats')
})

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ago = (minutes: number) => new Date(T0 - minutes * 60_000).toISOString()

function chat(n: number, minutes: number, over: Partial<ChatEntry> = {}): ChatEntry {
  return {
    id: uuid(n), tool: 'claude', title: `Chat ${n}`, titleAuto: false, project: 'garden', cwd: '/Users/owner/garden', branch: 'main',
    createdAt: ago(600), lastActiveAt: ago(minutes), live: false, pr: null, hidden: [], ...over,
  }
}

// picture A: seven rows, studio's first
const LAPTOP = [
  chat(1, 2, { title: 'Draft the watering schedule', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
  chat(2, 60, { title: 'Sort the pantry list', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
  chat(3, 300, { title: 'Fix seed tray' }),
]
const STUDIO = [
  chat(11, 1, { title: 'Map the drip line layout' }),
  chat(12, 38, { title: 'Write up the pear pruning', project: 'orchard', cwd: '/Users/owner/orchard' }),
  chat(13, 120, { title: 'Price a new worktop', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
  chat(14, 240, { title: 'Fix seed tray' }),
]

const titles = () => [...document.querySelectorAll<HTMLElement>('#findList > .find-row[data-find-type="chat"] .find-title')].map((el) => el.textContent)

const chatReads = (page: AllPage) => page.fetched.map((read) => read.url).filter((url) => /^\/api\/(all\/)?chats/.test(url))

describe('Chats from both Macs in All', () => {
  it('lists both Macs\' chats newest first', async () => {
    await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    expect(titles()).toEqual([
      'Map the drip line layout', 'Draft the watering schedule', 'Write up the pear pruning', 'Sort the pantry list',
      'Price a new worktop', 'Fix seed tray', 'Fix seed tray',
    ])
    // studio's rows hold its chats under the prefixed id
    expect(chatRowFor(`claude:${HUB}_${uuid(11)}`)).not.toBeNull()
    expect(chatRowFor(`claude:${uuid(1)}`)).not.toBeNull()
  })

  it('reads /api/all/chats in All and /api/chats on This Mac', async () => {
    const all = await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    // Settings' token count is on by default, so the read asks for it
    expect(chatReads(all)).toEqual(['/api/all/chats?usage=1'])
  })

  it('reads /api/chats on This Mac', async () => {
    const page = await bootAll(freshDb(), freshDb(), { mode: 'this', laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    expect(chatReads(page)).toEqual(['/api/chats?usage=1'])
    expect(titles()).toEqual(['Draft the watering schedule', 'Sort the pantry list', 'Fix seed tray'])
  })
})

const TEN_MINUTES = 10 * 60_000
const STUDIO_UUID = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b'
const STUDIO_COMMAND = `cd '/Users/owner/garden' && claude --resume ${STUDIO_UUID}`
const LIVE_WARNING = 'This chat is live in another process; resuming it opens a second copy.'
const SESSION = 'frost-1'

const studioKey = (id: string) => `claude:${HUB}_${id}`
const rowOf = (key: string) => chatRowFor(key)
const slotOf = (key: string) => rowOf(key)?.querySelector<HTMLButtonElement>(':scope > .find-slot > button') ?? null
const chipsOf = (key: string) => [...(rowOf(key)?.querySelectorAll('.find-project > .mac-chip') ?? [])].map((el) => el.textContent)
const bodyOf = (key: string) => rowOf(key)?.querySelector<HTMLElement>(':scope > .find-row-body') ?? null

async function openRow(key: string): Promise<HTMLElement> {
  const main = rowOf(key)?.querySelector(':scope > .find-row-main')
  if (!main) throw new Error(`no row for ${key}`)
  if (main.getAttribute('aria-expanded') === 'false') {
    press(main)
    await settle()
  }
  return bodyOf(key)!
}

function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return writeText
}

// the desktop app's Resume bridge: This Mac's chats get Resume while one exists
function chatsBridge() {
  const resume = vi.fn(async (_request: unknown) => ({ ok: true, terminal: 'terminal' }))
  Object.defineProperty(window, 'agentInboxChats', { configurable: true, value: { resumeAvailable: async () => ({ available: true, terminal: 'terminal' }), resume } })
  return resume
}

// the chat index of a Mac whose live chats name the process that holds them
function indexWithPids(chats: ChatEntry[], pids: Map<string, number[]>): ChatIndex {
  return { ...fakeChatIndex(chats), read: () => ({ chats, truncated: false, work: { filesRead: 0, bytesRead: 0 }, livePids: pids }) }
}

// one studio chat that is live with a session card, one that is not, and two of the laptop's
function pair() {
  const laptop = freshDb()
  const studio = freshDb()
  const studioChats = [
    chat(21, 1, { id: STUDIO_UUID, title: 'Map the drip line layout', live: true }),
    chat(22, 38, { title: 'Write up the pear pruning', project: 'orchard', cwd: '/Users/owner/orchard' }),
  ]
  const laptopChats = [
    chat(1, 2, { title: 'Draft the watering schedule', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
    chat(2, 60, { title: 'Sort the pantry list', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
  ]
  upsertActivity(studio, { session: SESSION, project: 'garden', stream: 'main', agent: 'claude-code', doing: 'open', idle: true, claim: false, host_pid: 4001, server_pid: process.pid })
  const studioViewer = { chatIndex: indexWithPids(studioChats, new Map([[`claude:${STUDIO_UUID}`, [4001]]])) }
  return { laptop, studio, laptopChats, studioChats, studioViewer }
}

describe('a studio chat says its Mac', () => {
  it('chips studio\'s chats and This Mac\'s only on an exact title clash', async () => {
    const laptopChats = [
      chat(1, 5, { title: 'Fix seed tray' }), chat(2, 6, { title: 'Case Clash' }), chat(3, 7, { title: null }), chat(4, 8, { title: 'Only here' }),
    ]
    const studioChats = [
      chat(11, 1, { title: 'Fix seed tray' }), chat(12, 2, { title: 'case clash' }), chat(13, 3, { title: null }),
    ]
    await bootAll(freshDb(), freshDb(), { laptopChats, studioChats })
    await openFindChats()
    // both clashing titles carry their Mac; every studio chat says studio
    expect(chipsOf(`claude:${uuid(1)}`)).toEqual(['This Mac'])
    expect(chipsOf(studioKey(uuid(11)))).toEqual(['studio'])
    // case counts, and an untitled chat never clashes
    expect(chipsOf(`claude:${uuid(2)}`)).toEqual([])
    expect(chipsOf(studioKey(uuid(12)))).toEqual(['studio'])
    expect(chipsOf(`claude:${uuid(3)}`)).toEqual([])
    expect(chipsOf(studioKey(uuid(13)))).toEqual(['studio'])
    expect(chipsOf(`claude:${uuid(4)}`)).toEqual([])
  })

  it('offers Copy resume on a studio chat and Resume only on This Mac\'s', async () => {
    chatsBridge()
    const { laptop, studio, laptopChats, studioChats, studioViewer } = pair()
    await bootAll(laptop, studio, { laptopChats, studioChats, studioViewer })
    await openFindChats()
    expect(slotOf(`claude:${uuid(1)}`)?.className).toBe('chats-resume')
    expect(slotOf(`claude:${uuid(1)}`)?.textContent).toBe('Resume')
    expect(slotOf(studioKey(STUDIO_UUID))?.className).toBe('chats-copy')
    expect(slotOf(studioKey(STUDIO_UUID))?.textContent).toBe('Copy resume')
    expect(slotOf(studioKey(uuid(22)))?.className).toBe('chats-copy')
  })

  it('copies studio\'s command with its own id', async () => {
    const writeText = stubClipboard()
    const resume = chatsBridge()
    const { laptop, studio, laptopChats, studioChats, studioViewer } = pair()
    await bootAll(laptop, studio, { laptopChats, studioChats, studioViewer })
    await openFindChats()
    // a live chat: the command, where to run it, then the page's own warning
    expect(slotOf(studioKey(STUDIO_UUID))?.title.split('\n')).toEqual([STUDIO_COMMAND, 'Run on studio.', LIVE_WARNING])
    expect(slotOf(studioKey(uuid(22)))?.title.split('\n')).toEqual([`cd '/Users/owner/orchard' && claude --resume ${uuid(22)}`, 'Run on studio.'])
    press(slotOf(studioKey(STUDIO_UUID)))
    await settle()
    expect(writeText).toHaveBeenCalledOnce()
    expect(writeText).toHaveBeenCalledWith(STUDIO_COMMAND)
    expect(slotOf(studioKey(STUDIO_UUID))?.textContent).toBe('Copied')
    expect(resume).not.toHaveBeenCalled()
    // opened, a studio chat has no Copy resume of its own either: the slot holds it
    await openRow(studioKey(STUDIO_UUID))
    expect(bodyOf(studioKey(STUDIO_UUID))?.querySelector('.chats-copy')).toBeNull()
  })

  it('opens a studio chat with Mac: studio after Tool and its folder on studio', async () => {
    chatsBridge()
    const { laptop, studio, laptopChats, studioChats, studioViewer } = pair()
    await bootAll(laptop, studio, { laptopChats, studioChats, studioViewer })
    await openFindChats()
    const body = await openRow(studioKey(STUDIO_UUID))
    const shown = [...body.querySelectorAll<HTMLElement>('.chats-facts > dt')].filter((dt) => !dt.hidden).map((dt) => dt.textContent)
    expect(shown.slice(0, 4)).toEqual(['Tool', 'Mac', 'Branch', 'Folder'])
    expect(body.querySelector('.chats-mac')?.textContent).toBe('studio')
    const folder = body.querySelector<HTMLElement>('.chats-folder')!
    expect(folder.textContent).toBe('~/garden (on studio)')
    expect(folder.title).toBe('/Users/owner/garden (on studio)')
    expect(body.querySelector('.chats-continue, .chats-show, .chats-resume')).toBeNull()
    expect(body.querySelector('.chats-jump')).not.toBeNull()
    // This Mac's chat names no Mac and keeps its folder as it was
    const mine = await openRow(`claude:${uuid(1)}`)
    expect([...mine.querySelectorAll<HTMLElement>('.chats-facts > dt')].filter((dt) => !dt.hidden).map((dt) => dt.textContent).slice(0, 3)).toEqual(['Tool', 'Branch', 'Folder'])
    expect(mine.querySelector('.chats-folder')?.textContent).toBe('~/kitchen')
  })

  it('jumps to a studio chat\'s session', async () => {
    const { laptop, studio, laptopChats, studioChats, studioViewer } = pair()
    await bootAll(laptop, studio, { laptopChats, studioChats, studioViewer })
    await openFindChats()
    const body = await openRow(studioKey(STUDIO_UUID))
    press(body.querySelector('.chats-jump'))
    await settle()
    expect(document.querySelector('.tab[data-tab="dashboard"]')!.getAttribute('aria-selected')).toBe('true')
    expect(document.getElementById('dashFocus')?.dataset['session']).toBe(`${HUB}_${SESSION}`)
    expect(document.querySelector(`[data-session-card="session:${HUB}_${SESSION}"]`)!.classList.contains('sel')).toBe(true)
  })

  it('heads the list Chats in All', async () => {
    await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    expect(document.querySelector('#find [data-find-chip="chats"]')!.textContent).toBe('Chats')
    expect(document.getElementById('findList')!.classList.contains('find-macs')).toBe(true)
  })

  it('adds both Macs\' hidden chats to Show all\'s count', async () => {
    const laptopChats = [chat(1, 2, { title: 'Draft' }), chat(2, 90, { title: 'Hidden here', hidden: ['empty'] })]
    const studioChats = [chat(11, 1, { title: 'Map' }), chat(12, 91, { title: 'Hidden there', hidden: ['temp'] }), chat(13, 92, { title: 'And there', hidden: ['empty'] })]
    await bootAll(freshDb(), freshDb(), { laptopChats, studioChats })
    await openFindChats()
    expect(document.querySelector('#findChats .chats-all-label')?.textContent).toBe('Show all (3 hidden)')
    expect(titles()).toEqual(['Map', 'Draft'])
  })

  it('greys studio\'s chats while it is offline, with Copy resume off', async () => {
    chatsBridge()
    const { laptop, studio, laptopChats, studioChats, studioViewer } = pair()
    const { channel } = await bootAll(laptop, studio, { laptopChats, studioChats, studioViewer })
    await openFindChats()
    const since = new Date().toISOString()
    channel.set({ state: 'offline', since })
    await pollTick()
    const clock = new Date(since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    for (const key of [studioKey(STUDIO_UUID), studioKey(uuid(22))]) {
      expect(rowOf(key)?.classList.contains('mac-stale'), key).toBe(true)
      expect(slotOf(key)?.getAttribute('aria-disabled'), key).toBe('true')
      expect(slotOf(key)?.title, key).toBe('studio can\'t be reached')
      expect(rowOf(key)?.querySelector('.find-age')?.textContent, key).toBe(`last read ${clock}`)
    }
    expect(rowOf(`claude:${uuid(1)}`)?.classList.contains('mac-stale')).toBe(false)
    expect(slotOf(`claude:${uuid(1)}`)?.getAttribute('aria-disabled')).toBeNull()
    // pressed while greyed, Copy resume copies nothing
    const writeText = stubClipboard()
    press(slotOf(studioKey(uuid(22))))
    await settle()
    expect(writeText).not.toHaveBeenCalled()
    // back again: the command and its words return
    channel.set({ state: 'online', since: null })
    await pollTick()
    expect(rowOf(studioKey(uuid(22)))?.classList.contains('mac-stale')).toBe(false)
    expect(slotOf(studioKey(uuid(22)))?.getAttribute('aria-disabled')).toBeNull()
    expect(slotOf(studioKey(uuid(22)))?.title.split('\n')[1]).toBe('Run on studio.')
  })

  it('marks the list greyed exactly while a greyed row is listed', async () => {
    const { channel } = await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    const marked = () => document.getElementById('findList')!.classList.contains('find-grey')
    expect(marked()).toBe(false)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    expect(marked()).toBe(true)
    channel.set({ state: 'online', since: null })
    await pollTick()
    expect(marked()).toBe(false)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    expect(marked()).toBe(true)
    // its records leave after ten minutes: no greyed row is listed
    await vi.advanceTimersByTimeAsync(TEN_MINUTES)
    await settle()
    expect(marked()).toBe(false)
  })

  it('never marks the list greyed outside All', async () => {
    const { channel } = await bootAll(freshDb(), freshDb(), { mode: 'this', laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    expect(document.getElementById('findList')!.classList.contains('find-grey')).toBe(false)
  })

  it('drops studio\'s chats when its records go gone, with no chats re-read', async () => {
    const laptopChats = [chat(1, 2, { title: 'Draft' }), chat(2, 90, { title: 'Hidden here', hidden: ['empty'] })]
    const studioChats = [chat(11, 1, { title: 'Map' }), chat(12, 91, { title: 'Hidden there', hidden: ['temp'] }), chat(13, 92, { title: 'And there', hidden: ['empty'] })]
    const page = await bootAll(freshDb(), freshDb(), { laptopChats, studioChats })
    await openFindChats()
    expect(titles()).toEqual(['Map', 'Draft'])
    expect(document.querySelector('#findChats .chats-all-label')?.textContent).toBe('Show all (3 hidden)')
    page.channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    expect(titles()).toEqual(['Map', 'Draft'])
    await vi.advanceTimersByTimeAsync(TEN_MINUTES)
    await settle()
    expect(titles()).toEqual(['Draft'])
    // the hidden count of the Macs that remain cannot be split from the sum the read gave: it is not said
    expect(document.querySelector('#findChats .chats-all-label')?.textContent).toBe('Show all')
    expect(chatReads(page)).toHaveLength(1)
  })

  it('reads the chats again when All is switched off with Find on Chats', async () => {
    const page = await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    expect(titles()).toHaveLength(7)
    page.connect.set('this')
    await settle()
    await pollTick()
    await settle()
    // This Mac's own chats only, read from its own list, with no Mac named
    expect(titles()).toEqual(['Draft the watering schedule', 'Sort the pantry list', 'Fix seed tray'])
    expect(chatReads(page)).toEqual(['/api/all/chats?usage=1', '/api/chats?usage=1'])
    expect(chatRowFor(studioKey(uuid(11)))).toBeNull()
  })

  it('reads the chats again when All is switched on with Find on Chats', async () => {
    const page = await bootAll(freshDb(), freshDb(), { mode: 'this', laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    expect(titles()).toEqual(['Draft the watering schedule', 'Sort the pantry list', 'Fix seed tray'])
    page.connect.set('all')
    await settle()
    await pollTick()
    await settle()
    expect(titles()).toHaveLength(7)
    expect(chatReads(page)).toEqual(['/api/chats?usage=1', '/api/all/chats?usage=1'])
  })

  it('keeps This Mac\'s hidden count when studio, not in the read, goes gone', async () => {
    const laptopChats = [chat(1, 2, { title: 'Draft' }), chat(2, 90, { title: 'Hidden here', hidden: ['empty'] })]
    const studioChats = [chat(11, 1, { title: 'Map' }), chat(12, 91, { title: 'Hidden there', hidden: ['temp'] })]
    // studio is offline at the read, so the merged answer holds none of its chats
    const page = await bootAll(freshDb(), freshDb(), { laptopChats, studioChats, mac: { state: 'offline', since: new Date().toISOString() } })
    await openFindChats()
    expect(titles()).toEqual(['Draft'])
    expect(document.querySelector('#findChats .chats-all-label')?.textContent).toBe('Show all (1 hidden)')
    await vi.advanceTimersByTimeAsync(TEN_MINUTES)
    await settle()
    expect(titles()).toEqual(['Draft'])
    expect(document.querySelector('#findChats .chats-all-label')?.textContent).toBe('Show all (1 hidden)')
    expect(chatReads(page)).toHaveLength(1)
  })

  it('finds studio\'s chats by typing studio', async () => {
    await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    await findFor('studio')
    expect(titles()).toEqual(['Map the drip line layout', 'Write up the pear pruning', 'Price a new worktop', 'Fix seed tray'])
    await findFor('this mac')
    expect(titles()).toEqual(['Draft the watering schedule', 'Sort the pantry list', 'Fix seed tray'])
  })

  it('widens the project column in All', () => {
    const css = readFileSync(join(import.meta.dirname, '..', '..', 'public', 'style.css'), 'utf8')
    expect(css).toMatch(/#findList\.find-macs\s*\{\s*--find-project:\s*var\(--find-project-mac\);\s*\}/)
    // the slot still sits beyond the project column, whatever its width
    expect(css.match(/\n\.find-slot \{([^}]*)\}/)?.[1]).toMatch(/right:\s*calc\([^;]*var\(--find-project\)/)
  })
})
