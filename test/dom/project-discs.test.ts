// @vitest-environment jsdom
// Each project is a hue and a name: every site that showed a project dot draws a 14 px
// lettered disc (public/app.js discHtml and paintDisc), coloured by its slot through
// data-slot and the stylesheet. The disc is hidden from speech; the name beside it, or
// its title, carries the project.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertBoard } from '../../src/store.js'
import { advanceClock, bootApp, click, findFor, findRowFor, freshDb, setViewport, settle, showInbox, useDomTest } from './harness.js'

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
