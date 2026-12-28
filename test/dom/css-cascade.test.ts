// @vitest-environment jsdom
// test/dom/css-cascade.test.ts
// A deliberately NARROW slice: getComputedStyle over the real rendered board matrix
// with public/style.css attached, catching specificity regressions of the shape commit
// 13819d2 fixed ("(0,2,1) was silently beating (0,1,0)"): `.board-table .row-action
// button` quietly winning over `.answer-btn`, which turned the blocked-row Answer CTA
// from a 999px pill into a 6px rectangle.
//
// WHAT THIS FILE MAY ASSERT: literal lengths and keywords only.
// jsdom resolves specificity, source order, !important, :has() and color-mix(), but
//   · `@media` never matches (its evaluateMediaList only answers `all`/`screen`), so
//     the entire spec §14 responsive layer at style.css's tail is invisible here;
//   · `var()` is returned unresolved;
//   · any declaration jsdom cannot parse is dropped SILENTLY — e.g.
//     `border: 1px solid color-mix(…)` reads back as borderStyle 'none' /
//     borderTopWidth 'medium', so asserting the `.row-expand { border: none }` half of
//     that same historical bug would pass VACUOUSLY on the buggy sheet.
// See docs/architecture/testing.md, "DOM harness — what it can and cannot see".
import { describe, it, expect, afterEach } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProject, insertItem, upsertBoard } from '../../src/store.js'
import { attachStylesheet, bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const

async function boardWithBlockedRow(): Promise<void> {
  db = freshDb()
  upsertBoard(db, {
    ...AGENT, title: 'rollout',
    rows: [
      { label: 'needs a call', status: 'blocked', note: 'which region?' }, // → .answer-btn
      { label: 'has context', status: 'tracked', note: 'later', context: 'the long version' }, // → .row-expand
    ],
  })
  attachStylesheet()
  await bootApp(db)
  click(document.querySelector('.tab[data-tab="boards"]'))
  await settle()
}

describe('public/style.css parses as a whole', () => {
  it('exposes the full rule set, so a syntax error cannot silently disable half the cascade', async () => {
    await boardWithBlockedRow()
    const sheet = [...document.styleSheets].find((s) => s.cssRules.length > 0)
    expect(sheet, 'no stylesheet attached').toBeTruthy()
    // today's sheet parses to 240 rules with zero errors; a swallowed brace shows up
    // here as a cliff, not as a mysteriously unstyled element
    expect(sheet!.cssRules.length).toBeGreaterThan(200)
  })
})

describe('the blocked-row Answer CTA keeps its designed geometry', () => {
  it('.answer-btn is a pill (--radius-pill, 999px) with 1px 8px padding, not the legacy 6px rect', async () => {
    await boardWithBlockedRow()

    const answer = document.querySelector('#boards .row-action .answer-btn')
    expect(answer, 'no .answer-btn rendered — the blocked row should emit one').not.toBeNull()
    const s = getComputedStyle(answer!)
    // jsdom keeps var() as written; the tokens are 999px and 8px (test/look-tokens.test.ts pins them)
    expect(s.borderRadius).toBe('var(--radius-pill)')
    // jsdom drops a padding shorthand written with var() from the computed style, so read the winning rule's own text
    const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]) as CSSStyleRule[]
    const padded = rules.filter((r) => r.selectorText === '.answer-btn' && /padding:/.test(r.cssText))
    expect(padded.at(-1)?.cssText).toMatch(/padding:\s*1px var\(--sp-2\)/)
    // NOT fontWeight. `.answer-btn` declares `font: inherit; … font-weight: 600`, and
    // jsdom reads that back as 'normal' — the shorthand clobbers the later longhand.
    // Measured, not assumed; see the blind-spot list in docs/architecture/testing.md.
  })

  it('renders a .row-expand for the non-blocked row it shares a table with', async () => {
    // the structural half of the same regression: both controls must exist, so a
    // future change that collapses them into one shape is visible here
    await boardWithBlockedRow()
    expect(document.querySelectorAll('#boards .row-action .answer-btn').length).toBe(1)
    expect(document.querySelectorAll('#boards .row-action .row-expand').length).toBe(1)
  })
})

describe('answered card layering', () => {
  it('does not give an open inspector an opacity-created stacking context', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT, title: 'Review',
      rows: [{ label: 'Recording', status: 'blocked', action_owner: 'task', next_step: 'Upload the recording.' }],
    })
    attachStylesheet()
    await bootApp(db)
    click(document.querySelector('.nrow'))
    await settle()
    click(document.querySelector('.nrow-card .handled-btn'))
    await settle()

    const answered = document.querySelector<HTMLElement>('.nrow.answered')!
    expect(answered.dataset.open).toBe('1')
    // Literal opacity is reliable here; browser hit-testing covers the stacking result.
    expect(getComputedStyle(answered).opacity).toBe('1')

    click(answered.querySelector('.nrow-card-close'))
    await settle()
    expect(getComputedStyle(document.querySelector('.nrow.answered')!).opacity).toBe('0.7')
  })
})

describe('workspace search layering', () => {
  it('raises only an open-results topbar above inspector handles but below dialogs', async () => {
    await boardWithBlockedRow()
    const topbar = document.getElementById('topbar')!
    const results = document.getElementById('searchResults')!
    const layer = (selector: string) => Number(getComputedStyle(document.querySelector(selector)!).zIndex)
    expect(getComputedStyle(topbar).zIndex).toBe('20')

    results.hidden = false
    expect(getComputedStyle(topbar).zIndex).toBe('45')
    expect(layer('#topbar')).toBeGreaterThan(layer('.pane-resizer'))
    expect(layer('#topbar')).toBeLessThan(layer('#relaybox'))
    expect(layer('#topbar')).toBeLessThan(layer('#missionbox'))
    expect(layer('#topbar')).toBeLessThan(layer('#lightbox'))

    results.hidden = true
    expect(getComputedStyle(topbar).zIndex).toBe('20')
  })

  it('stacks the frame: the tip over the rail and the slot, those over the ask card and the bar, all under dialogs (F16)', async () => {
    await boardWithBlockedRow()
    const layer = (selector: string) => Number(getComputedStyle(document.querySelector(selector)!).zIndex)
    expect(layer('#railTip')).toBe(40)
    expect(layer('.sidebar-shell')).toBe(31)
    expect(layer('#agentSlot')).toBe(30)
    expect(layer('#topbar')).toBe(20)
    expect(layer('#railTip')).toBeLessThan(layer('#relaybox'))
    expect(layer('#railTip')).toBeLessThan(layer('#lightbox'))
  })

  it('lets the tip’s 40 count against the slot’s 30: no ancestor of either makes its own stacking layer', async () => {
    await boardWithBlockedRow()
    // a positioned element with a z-index makes a stacking context; a z-index inside one only orders
    // its own children, so the layer that meets the slot is the outermost such ancestor's
    const outerLayer = (selector: string): number => {
      let found = Number.NaN
      for (let el: Element | null = document.querySelector(selector); el; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.position !== 'static' && style.position !== '' && style.zIndex !== 'auto' && style.zIndex !== '') found = Number(style.zIndex)
      }
      return found
    }
    expect(outerLayer('#railTip')).toBe(40)
    expect(outerLayer('#agentSlot')).toBe(30)
    expect(outerLayer('#railTip')).toBeGreaterThan(outerLayer('#agentSlot'))
  })

  it('puts the rail’s layer over the slot’s, so what leaves the rail to the right paints over the slot (F16)', async () => {
    await boardWithBlockedRow()
    // the rail makes its own stacking layer, so a child's own number (a key tile, the Archived
    // popover) never counts against the slot: only the rail's does
    const outerLayer = (selector: string): number => {
      let found = Number.NaN
      for (let el: Element | null = document.querySelector(selector); el; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.position !== 'static' && style.position !== '' && style.zIndex !== 'auto' && style.zIndex !== '') found = Number(style.zIndex)
      }
      return found
    }
    expect(outerLayer('#gear')).toBe(31)
    expect(outerLayer('#railArchived')).toBe(31)
    expect(outerLayer('#gear')).toBeGreaterThan(outerLayer('#agentSlot'))
  })
})

describe('Settings dims the rail (F15)', () => {
  it('dims the Archived trigger, never the box its popover opens in', async () => {
    db = freshDb()
    insertItem(db, { ...AGENT, project: 'garden', kind: 'question', title: 'garden question' })
    insertItem(db, { ...AGENT, project: 'cellar', kind: 'question', title: 'cellar question' })
    closeProject(db, 'cellar')
    attachStylesheet()
    await bootApp(db)
    click(document.getElementById('gear'))
    click(document.getElementById('closedProjectsTrigger'))
    await settle()
    expect(document.body.classList.contains('settings-open')).toBe(true)
    const popover = document.getElementById('closedProjectsPopover')
    expect(popover).not.toBeNull()
    // opacity multiplies down: a dimmed host would draw the popover at 32% too
    expect(getComputedStyle(document.getElementById('closedProjectsTrigger')!).opacity).toBe('0.32')
    expect(getComputedStyle(document.getElementById('railArchived')!).opacity).toBe('1')
    expect(getComputedStyle(popover!).opacity).toBe('1')
  })
})
