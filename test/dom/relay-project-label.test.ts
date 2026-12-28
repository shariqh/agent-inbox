// @vitest-environment jsdom
// test/dom/relay-project-label.test.ts
//
// A connector's questions (docs/relay.md) are filed under the reserved key `@relay`, and a question
// may carry a project label. Wherever a person reads the project, the page says "Duet" for the key
// and "<label> · Duet" for one labelled question, and a labelled row carries a chip with the label.
// The key itself stays the key: the rail entry still filters by it.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import type { NewItem } from '../../src/store.js'
import { advanceClock, bootApp, click, collapseRow, findFor, findRowFor, freshDb, row, rowTitles, settle, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const CONN = `c_${'a'.repeat(32)}`

// what the relay's ask stores (src/relay-ops.ts)
function connectorAsk(d: Database.Database, title: string, label: string | null): string {
  advanceClock()
  const stored = { project: '@relay', stream: 'Claude', agent: 'relay', kind: 'question', title, relay_conn: CONN, relay_project: label }
  return insertItem(d, stored as NewItem)
}

function seed(d: Database.Database) {
  const garden = connectorAsk(d, 'Water the beds?', 'garden')
  const kitchen = connectorAsk(d, 'Which oven?', 'kitchen')
  const plain = connectorAsk(d, 'Pick a name', null)
  advanceClock()
  const orchard = insertItem(d, { project: 'orchard', stream: 'main', agent: 'copilot', kind: 'question', title: 'Prune the pears?' })
  return { garden, kitchen, plain, orchard }
}

const railTab = (project: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`#rail button.rail-tab[data-project="${project}"]`)
const labelChip = (id: string) => row(id)?.querySelector<HTMLElement>('.nrow-meta .project-label-chip') ?? null
const subtitle = (id: string) => row(id)?.querySelector<HTMLElement>('.nrow-card-head > div > span')?.textContent ?? null
const detailsMeta = (id: string) => row(id)?.querySelector<HTMLElement>('.card-context .card-meta')?.textContent ?? null

async function openRow(id: string): Promise<void> {
  click(row(id))
  await settle()
}

// every text and every attribute a person can read or hear, but not the keys the page keeps in data attributes
function readable(): string[] {
  const out = [document.body.textContent ?? '']
  for (const el of document.querySelectorAll('*')) {
    for (const name of ['title', 'aria-label', 'placeholder', 'alt']) {
      const value = el.getAttribute(name)
      if (value) out.push(value)
    }
  }
  return out
}

describe('connector questions read as Duet, with their project label', () => {
  it('names the rail entry "Duet", and nothing a person reads says "@relay"', async () => {
    db = freshDb()
    seed(db)
    await bootApp(db)
    await showInbox()
    const tab = railTab('@relay')
    expect(tab?.querySelector('.rail-name')?.textContent).toBe('Duet')
    // the tip names it (R9); a mark carries no title, which would show a second tip
    expect(tab?.dataset.tip).toBe('Duet · 3 waiting')
    expect(tab?.hasAttribute('title')).toBe(false)
    expect(tab?.getAttribute('aria-label')).toBe('Duet')
    // the disc carries the letter of the name a person reads, not of the key
    expect(tab?.querySelector<HTMLElement>('.rail-dot')?.textContent).toBe('d')
    expect(tab?.querySelector<HTMLElement>('.rail-dot')?.dataset.slot).toMatch(/^(?:[1-6]|stone)$/)
    expect(railTab('orchard')?.querySelector('.rail-name')?.textContent).toBe('orchard')
    expect(readable().filter((text) => text.includes('@relay'))).toEqual([])
  })

  it('gives a labelled row a chip with its label, and an unlabelled or ordinary row none', async () => {
    db = freshDb()
    const { garden, kitchen, plain, orchard } = seed(db)
    await bootApp(db)
    await showInbox()
    expect(labelChip(garden)?.textContent).toBe('garden')
    expect(labelChip(kitchen)?.textContent).toBe('kitchen')
    expect(labelChip(plain)).toBeNull()
    expect(labelChip(orchard)).toBeNull()
    expect(row(garden)?.querySelector('.pdot')?.getAttribute('title')).toBe('garden · Duet')
    expect(row(plain)?.querySelector('.pdot')?.getAttribute('title')).toBe('Duet')
    expect(row(orchard)?.querySelector('.pdot')?.getAttribute('title')).toBe('orchard')
    expect(row(garden)?.querySelector('.pdot')?.textContent).toBe('d')
    expect(row(plain)?.querySelector('.pdot')?.textContent).toBe('d')
    expect(row(orchard)?.querySelector('.pdot')?.textContent).toBe('o')
    // the row's own label is what a screen reader says, so the chip's label is in it
    expect(row(garden)?.getAttribute('aria-label')).toMatch(/^Water the beds\?\. garden\. /)
    expect(row(plain)?.getAttribute('aria-label')).not.toMatch(/garden|kitchen/)
    expect(row(orchard)?.getAttribute('aria-label')).toMatch(/^Prune the pears\?\. (?!garden|kitchen|orchard)/)
  })

  it('says "garden · Duet" under the open card\'s title and "garden · Duet · Claude" in Details; "Duet" and "Duet · Claude" without a label', async () => {
    db = freshDb()
    const { garden, plain, orchard } = seed(db)
    await bootApp(db)
    await showInbox()
    await openRow(garden)
    expect(subtitle(garden)).toBe('garden · Duet')
    expect(detailsMeta(garden)).toBe('garden · Duet · Claude')
    await collapseRow(garden)
    await openRow(plain)
    expect(subtitle(plain)).toBe('Duet')
    expect(detailsMeta(plain)).toBe('Duet · Claude')
    await collapseRow(plain)
    await openRow(orchard)
    expect(subtitle(orchard)).toBe('orchard')
    expect(detailsMeta(orchard)).toBe('orchard · copilot · main')
  })

  it('names the activity ribbon\'s lane "Duet"', async () => {
    db = freshDb()
    seed(db)
    await bootApp(db)
    await showInbox()
    const lane = document.querySelector<HTMLElement>('.dash-ribbon-lane[data-ribbon-project="@relay"]')
    expect(lane).not.toBeNull()
    expect(lane?.querySelector('.dash-ribbon-name')?.textContent).toBe('Duet')
    expect(lane?.getAttribute('title')).toMatch(/^Duet: /)
    expect(lane?.getAttribute('aria-label')).toMatch(/^Duet: /)
  })

  it('filters by the key: pressing "Duet" lists the three connector questions', async () => {
    db = freshDb()
    seed(db)
    await bootApp(db)
    await showInbox()
    click(railTab('@relay'))
    await settle()
    expect(rowTitles().sort()).toEqual(['Pick a name', 'Water the beds?', 'Which oven?'])
  })

  it('names the label on Find\'s row', async () => {
    db = freshDb()
    const { kitchen } = seed(db)
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    await findFor('kitchen')
    const found = findRowFor(kitchen)
    expect(found?.querySelector('.find-project-name')?.textContent).toBe('kitchen · Duet')
    expect(found?.querySelector('.find-project')?.getAttribute('title')).toBe('kitchen · Duet')
  })

  it('says "garden · Duet · Claude" for the ask in the palette\'s "answer" command, as Details does', async () => {
    db = freshDb()
    seed(db)
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    await findFor('answer water')
    const action = [...document.querySelectorAll<HTMLElement>('#findList > .find-row[data-find-type="action"]')]
      .find((el) => el.querySelector('.find-title')?.textContent === 'Water the beds?')
    expect(action?.querySelector('.find-extra')?.textContent).toBe('garden · Duet · Claude')
  })

  it('draws the chip as the Mac chip is drawn, visible in the one-line row, and cut short with an ellipsis', () => {
    const css = readFileSync(resolve(import.meta.dirname, '..', '..', 'public', 'style.css'), 'utf8')
    // the Mac chip's own rule covers the label chip
    expect(css).toMatch(/\n\.mac-chip, \.project-label-chip \{ display: inline-flex;/)
    // the one-line row hides its other chips; this one is not among them
    const hidden = /\.nrow > \.nrow-l1 :is\(([^)]*)\),\s*\n\.nrow > \.nrow-l2/.exec(css)
    expect(hidden?.[1]).toBeTruthy()
    expect(hidden?.[1]).not.toContain('project-label-chip')
    // a long label is cut, not the title
    expect(css).toMatch(/\.project-label-chip \{[^}]*max-width:[^}]*\}/)
    expect(css).toMatch(/\.project-label-chip > span \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*\}/)
  })
})
