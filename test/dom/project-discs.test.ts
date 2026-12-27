// @vitest-environment jsdom
// Each project is a hue and a name: every site that showed a project dot draws a 14 px
// lettered disc (public/app.js discHtml and paintDisc), coloured by its slot through
// data-slot and the stylesheet. The disc is hidden from speech; the name beside it, or
// its title, carries the project.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import type { ChatEntry, ChatIndex } from '../../src/chat-index.js'
import { closeProject, insertItem, upsertBoard } from '../../src/store.js'
import {
  advanceClock, bootApp, changedPollTick, chatRowFor, click, findFor, findRowFor, freshDb, openFindChats, pollTick, setViewport, settle, showInbox, T0, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

function open(): Database.Database {
  setViewport('wide')
  db = freshDb()
  return db
}

function plan(d: Database.Database, project: string, title: string): void {
  advanceClock()
  upsertBoard(d, { project, stream: 'main', agent: 'copilot', title, rows: [{ label: 'Choose', status: 'blocked', note: 'Choose now.' }] })
}

async function showTab(tab: string): Promise<void> {
  click(document.querySelector(`.tab[data-tab="${tab}"]`))
  await settle()
}

const SITES = ['rail-dot', 'pdot', 'find-dot', 'proj-dot'] as const

/** Checks every project mark on the page and returns the sites it saw drawn as discs. */
function checkDiscs(): Set<string> {
  const seen = new Set<string>()
  for (const disc of document.querySelectorAll<HTMLElement>('.rail-dot:not(.all), .pdot, .find-dot, .proj-dot')) {
    expect(disc.classList.contains('project-disc'), disc.className).toBe(true)
    expect(disc.dataset.slot).toMatch(/^(?:[1-6]|stone)$/)
    expect(disc.getAttribute('aria-hidden')).toBe('true')
    expect(disc.getAttribute('style') ?? '').not.toMatch(/background/)
    expect(disc.textContent).toMatch(/^.$/u)
    for (const site of SITES) if (disc.classList.contains(site)) seen.add(site)
  }
  return seen
}

describe('project discs (M10)', () => {
  it('draws every project mark as a disc', async () => {
    const d = open()
    const id = insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'Water the beds?' })
    plan(d, 'kitchen', 'Restock the pantry')
    await bootApp(d)
    const seen = new Set<string>()
    const look = (): void => { for (const site of checkDiscs()) seen.add(site) }

    await showInbox()
    look()
    await showTab('find')
    await findFor('water')
    expect(findRowFor(id)).not.toBeNull()
    look()
    await showTab('boards')
    look()
    for (const site of SITES) expect(seen.has(site), site).toBe(true)

    expect(document.querySelector('#rail .rail-tab[data-project="garden"] .rail-dot')?.textContent).toBe('g')
    expect(document.querySelector('.plan-line .proj-dot')?.textContent).toBe('k')
    expect(document.querySelector('.plan-line .proj-dot')?.getAttribute('title')).toBe('kitchen')
  })

  it('paints the project switch as a disc for a project and as the All dot for All projects', async () => {
    const d = open()
    insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'Water the beds?' })
    insertItem(d, { project: 'orchard', stream: 'main', agent: 'copilot', kind: 'question', title: 'Prune the pears?' })
    setViewport(900)
    await bootApp(d)
    const dot = (): HTMLElement => document.getElementById('projectDisclosureDot')!
    expect(dot().className).toBe('rail-dot all')
    expect(dot().dataset.slot).toBeUndefined()
    expect(dot().textContent).toBe('')

    click(document.getElementById('projectDisclosureToggle'))
    click(document.querySelector('#rail .rail-tab[data-project="orchard"]'))
    await settle()
    expect(dot().className).toBe('rail-dot project-disc')
    expect(dot().dataset.slot).toMatch(/^(?:[1-6]|stone)$/)
    expect(dot().getAttribute('aria-hidden')).toBe('true')
    expect(dot().textContent).toBe('o')
    expect(dot().getAttribute('style') ?? '').not.toMatch(/background/)

    click(document.getElementById('projectDisclosureToggle'))
    click(document.querySelector('#rail .rail-tab[data-project="__all__"]'))
    await settle()
    expect(dot().className).toBe('rail-dot all')
    expect(dot().dataset.slot).toBeUndefined()
    expect(dot().textContent).toBe('')
  })
})

// Issue 844: only the places that show current work hand out a slot. Find and the
// archived lists read the stored slot and draw stone for a project with none.
const SLOT_KEY = 'agent-inbox-project-slots'
const DAY = 86_400_000
const slots = (): Record<string, { slot: string; seen: number }> => JSON.parse(localStorage.getItem(SLOT_KEY) ?? '{}')
const disc = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector)
const railDisc = (project: string): HTMLElement | null => disc(`#rail .rail-tab[data-project="${project}"] .rail-dot`)

const chatUuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function chat(n: number, project: string): ChatEntry {
  return {
    id: chatUuid(n), tool: 'claude', title: `Chat ${n}`, titleAuto: false, project,
    cwd: `/Users/tester/dev/${project}`, branch: 'main', createdAt: new Date(T0 - 600 * 60_000).toISOString(),
    lastActiveAt: new Date(T0 - n * 60 * 60_000).toISOString(), live: false, pr: null, hidden: [],
  }
}

function gardenAndCellar(): Database.Database {
  const d = freshDb()
  db = d
  insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'Water the beds?' })
  advanceClock()
  insertItem(d, { project: 'cellar', stream: 'main', agent: 'copilot', kind: 'question', title: 'Count the jars?' })
  closeProject(d, 'cellar')
  return d
}

describe('who hands out a slot (issue 844)', () => {
  it('Find reads a slot and hands out none', async () => {
    const d = open()
    insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'Water the beds?' })
    const chats = [chat(1, 'kitchen'), chat(2, 'garden')]
    const chatIndex: ChatIndex = {
      read: () => ({ chats, truncated: false, work: { filesRead: 0, bytesRead: 0 } }),
      readCopilot: () => null,
      claudeDays: () => 21,
    }
    await bootApp(d, { viewer: { chatIndex } })
    await openFindChats()
    const look = (): void => {
      const kitchen = chatRowFor(`claude:${chatUuid(1)}`)?.querySelector<HTMLElement>('.find-dot')
      const garden = chatRowFor(`claude:${chatUuid(2)}`)?.querySelector<HTMLElement>('.find-dot')
      expect(kitchen?.dataset.slot).toBe('stone')
      expect(kitchen?.textContent).toBe('k')
      expect(garden?.dataset.slot).toBe('1')
      expect(railDisc('garden')?.dataset.slot).toBe('1')
      expect(Object.keys(slots())).toEqual(['garden'])
    }
    look()
    await pollTick()
    look()
  })

  it('the archived fold reads a slot and hands out none', async () => {
    setViewport('wide')
    gardenAndCellar()
    await bootApp(db!)
    const cellar = (): HTMLElement | null => disc('#rail .closed-fold .rail-tab[data-project="cellar"] .rail-dot')
    expect(cellar()?.dataset.slot).toBe('stone')
    expect(cellar()?.textContent).toBe('c')
    click(disc('#rail .closed-fold > summary'))
    await settle()
    expect(disc('#rail .closed-fold')?.hasAttribute('open')).toBe(true)
    expect(cellar()?.dataset.slot).toBe('stone')
    expect(cellar()?.textContent).toBe('c')
    expect(slots().cellar).toBeUndefined()
    await pollTick()
    expect(slots().cellar).toBeUndefined()
  })

  it('the tablet popover reads a slot and hands out none', async () => {
    gardenAndCellar()
    setViewport(900)
    await bootApp(db!)
    click(document.getElementById('projectDisclosureToggle'))
    click(document.getElementById('closedProjectsTrigger'))
    await settle()
    const cellar = disc('#closedProjectsPopover [data-project="cellar"] .rail-dot')
    expect(cellar?.dataset.slot).toBe('stone')
    expect(cellar?.textContent).toBe('c')
    expect(slots().cellar).toBeUndefined()
  })

  it('the sidebar repaints a repaired duplicate on the next poll', async () => {
    const d = open()
    const id = insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'Water the beds?' })
    advanceClock()
    insertItem(d, { project: 'kitchen', stream: 'main', agent: 'copilot', kind: 'question', title: 'Restock the pantry?' })
    await bootApp(d)
    // An idle poll keeps the frame on screen (#298), so the polls here carry a change
    // that leaves the rail's rows as they are: the harness-tick project is drawn first.
    await changedPollTick(d)
    expect(railDisc('garden')?.dataset.slot).toBe('1')
    expect(railDisc('kitchen')?.dataset.slot).toBe('2')
    expect(railDisc('harness-tick')?.dataset.slot).toBe('3')

    // another window wrote a map that names slot 3 twice
    const d0 = new Date(Date.now()).setHours(0, 0, 0, 0)
    localStorage.setItem(SLOT_KEY, JSON.stringify({
      garden: { slot: '3', seen: d0 }, kitchen: { slot: '3', seen: d0 - DAY }, 'harness-tick': { slot: '2', seen: d0 },
    }))
    await changedPollTick(d)
    expect(railDisc('garden')?.dataset.slot).toBe('3')
    expect(railDisc('kitchen')?.dataset.slot).toBe('1')
    const held = Object.values(slots()).map((entry) => entry.slot).filter((slot) => slot !== 'stone')
    expect(new Set(held).size, 'a slot is held twice').toBe(held.length)

    await showTab('find')
    await findFor('water')
    expect(findRowFor(id)?.querySelector<HTMLElement>('.find-dot')?.dataset.slot).toBe('3')
  })
})
