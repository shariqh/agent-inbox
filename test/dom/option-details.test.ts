// @vitest-environment jsdom
// An answer's detail shows in full. Since UX pass slice 1 each option's detail was cut to
// one line on cards with a Compare options button to reveal the rest; the person who
// decides needs that text, so every card surface now draws it whole and the control is
// gone. The compact surface (the session panel's asks) keeps its options-alone start
// and its own Compare. Layout is CSS, which jsdom cannot measure, so these tests pin
// the DOM that is drawn and the stylesheet text that decides how it is cut.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, listBoards, upsertActivity, upsertBoard } from '../../src/store.js'
import {
  attachStylesheet, bootApp, buttonLabelled, click, freshDb, row, settle, showInbox, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'style.css'), 'utf8')
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`)
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at) + 1)
}
const SCOPE = ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose)'

// 600 characters with a link, a file path, a code span and one unbroken word
const LONG_WORD = 'x'.repeat(90)
const LONG_DETAIL = `Put the bed against the south fence: it gets sun from nine to four. See https://example.test/garden/sun-map for the chart and /Users/maker/garden/notes.md for the soil log, with \`mix=3:1:1\` for the compost. ${LONG_WORD} `
  .padEnd(600, 'Water is a hose length away and the cost is the lowest of the three, so this is the one to pick unless the shade matters. ')
  .slice(0, 600)

const opts = (detail: string | null) => [
  { label: 'South fence', ...(detail ? { detail } : {}), recommended: true },
  { label: 'By the shed', ...(detail ? { detail: 'Shade after noon.' } : {}) },
]

function question(d: Database.Database, detail: string | null): string {
  return insertItem(d, { ...AGENT, kind: 'question', title: 'Where does the bed go?', options: opts(detail) })
}

function plan(d: Database.Database, detail: string | null): string {
  upsertBoard(d, {
    ...AGENT, title: 'Garden',
    rows: [{ label: 'Pick the bed', status: 'blocked', note: 'Two spots fit.', next_step: 'Choose the spot.', action_owner: 'decision', impact: 'Planting waits.', options: opts(detail) }],
  })
  return listBoards(d)[0]!.rows[0]!.id
}

describe('the stylesheet no longer cuts a card’s option detail', () => {
  it('has no clamp or ellipsis on an option detail, and the old at-rest rule is gone', () => {
    expect(rule(`${SCOPE} .options:not(.comparing) .opt-detail`)).toBe('')
    expect(css).not.toMatch(/\.opt-detail[^{]*\{[^}]*(?:line-clamp|text-overflow)/)
    const detail = rule(`${SCOPE} .opt-detail`)
    expect(detail).toMatch(/display:\s*block/)
    expect(detail).toMatch(/overflow-wrap:\s*anywhere/)
    expect(detail).not.toMatch(/overflow:\s*hidden|line-clamp|text-overflow|-webkit-box/)
  })

  it('removes what only Compare used on the card surfaces, and keeps no CSS order', () => {
    expect(css).not.toMatch(/:is\([^)]*\)\s+\.compare-toggle/)
    expect(css).not.toMatch(/\.reply-row > \.compare-toggle/)
    expect(css).not.toMatch(/\.nrow-card-compose \.options\.comparing/)
    expect(css).not.toMatch(/\.options:not\(\.comparing\)/)
  })

  it('still lays the compose card’s answers in two columns where it did, each with its whole detail', () => {
    const compact = css.slice(css.indexOf('@media (max-width: 1279px)'))
    expect(compact).toMatch(/\.nrow-card-compose \.options:has\(\.option:nth-child\(3\)\)\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s)
  })
})

describe('an option’s detail shows whole on every card surface', () => {
  const assertWhole = (scope: Element | null, details: string[]) => {
    expect(scope).not.toBeNull()
    expect(scope!.querySelector('.compare-toggle')).toBeNull()
    expect(buttonLabelled('Compare options', scope!)).toBeNull()
    expect(buttonLabelled('Hide option details', scope!)).toBeNull()
    expect(scope!.querySelector('.options.comparing')).toBeNull()
    expect([...scope!.querySelectorAll('.opt-detail')].map((el) => el.textContent)).toEqual(details)
  }

  it('on a question in the Inbox: the card draws both details at rest, with no Compare', async () => {
    db = freshDb()
    const id = question(db, 'Sun from nine to four.')
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    assertWhole(row(id)!.querySelector('.nrow-card-compose'), ['Sun from nine to four.', 'Shade after noon.'])
  })

  it('on a plan step in the Inbox and in Plans (the row card and panel)', async () => {
    db = freshDb()
    const rowId = plan(db, 'Sun from nine to four.')
    await bootApp(db)
    await showInbox()
    click(row(rowId))
    await settle()
    assertWhole(row(rowId)!.querySelector('.nrow-card-compose'), ['Sun from nine to four.', 'Shade after noon.'])
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards .board-row'))
    await settle()
    assertWhole(document.querySelector('#boards .row-panel'), ['Sun from nine to four.', 'Shade after noon.'])
  })

  it('in the Review queue, for a question', async () => {
    db = freshDb()
    question(db, 'Sun from nine to four.')
    await bootApp(db)
    click(buttonLabelled('Review queue'))
    await settle()
    assertWhole(document.querySelector('#lightbox .card'), ['Sun from nine to four.', 'Shade after noon.'])
  })

  it('in the Review queue, for a plan step', async () => {
    db = freshDb()
    plan(db, 'Sun from nine to four.')
    await bootApp(db)
    click(buttonLabelled('Review queue'))
    await settle()
    assertWhole(document.querySelector('#lightbox .lb-row-card'), ['Sun from nine to four.', 'Shade after noon.'])
  })

  it('draws no Compare for an ask whose options have no detail', async () => {
    db = freshDb()
    const id = question(db, null)
    const rowId = plan(db, null)
    await bootApp(db)
    await showInbox()
    for (const target of [id, rowId]) {
      click(row(target))
      await settle()
      const card = row(target)!.querySelector('.nrow-card-compose')!
      expect(card.querySelectorAll('.option')).toHaveLength(2)
      expect(card.querySelector('.compare-toggle')).toBeNull()
      expect(card.querySelector('.opt-detail')).toBeNull()
    }
  })

  it('renders a 600-character detail with a link, a path and a long unbroken word whole', async () => {
    expect(LONG_DETAIL).toHaveLength(600)
    db = freshDb()
    const id = question(db, LONG_DETAIL)
    const rowId = plan(db, LONG_DETAIL)
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    for (const target of [id, rowId]) {
      click(row(target))
      await settle()
      const detail = row(target)!.querySelector<HTMLElement>('.nrow-card-compose .opt-detail')!
      expect(detail.textContent).toBe(LONG_DETAIL)
      expect(detail.textContent).toContain(LONG_WORD)
      expect([...detail.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toContain('https://example.test/garden/sun-map')
      expect(detail.innerHTML).not.toMatch(/<script|onerror/i)
      const style = getComputedStyle(detail)
      expect(style.display).toBe('block')
      expect(style.overflow).not.toBe('hidden')
      expect(style.overflowWrap).toBe('anywhere')
    }
  })
})

describe('the compact surface (the session panel’s asks) is unchanged', () => {
  it('opens with the options alone, and its own Compare stacks the details', async () => {
    db = freshDb()
    upsertActivity(db, { ...AGENT, session: 'here', doing: 'Working on it', idle: false })
    const id = insertItem(db, {
      ...AGENT, kind: 'question', title: 'Which way?', session: 'here',
      options: [{ label: 'Wait', recommended: true, detail: 'Safer.' }, { label: 'Merge', detail: 'Faster.' }],
    })
    attachStylesheet()
    await bootApp(db)
    click([...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].find((el) => el.dataset.sessionCard === 'session:here')?.querySelector('.sc-doing'))
    await settle()
    const ask = () => document.querySelector<HTMLElement>(`#dashboard .dash-focus [data-panel-ask="${id}"]`)!
    const options = () => ask().querySelector<HTMLElement>('.options')!
    expect(options().classList.contains('comparing')).toBe(false)
    const details = () => [...ask().querySelectorAll<HTMLElement>('.opt-detail')]
    expect(details().map((el) => getComputedStyle(el).display)).toEqual(['none', 'none'])
    expect(buttonLabelled('Compare options', ask())).not.toBeNull()

    click(buttonLabelled('Compare options', ask()))
    await settle()
    expect(options().classList.contains('comparing')).toBe(true)
    expect(details().map((el) => getComputedStyle(el).display)).toEqual(['block', 'block'])
    expect(details().map((el) => el.textContent)).toEqual(['Safer.', 'Faster.'])
    click(buttonLabelled('Hide option details', ask()))
    await settle()
    expect(options().classList.contains('comparing')).toBe(false)
    expect(details().map((el) => getComputedStyle(el).display)).toEqual(['none', 'none'])
  })
})
