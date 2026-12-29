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
import { attachStylesheet, bootApp, click, freshDb, holdPast, settle, useDomTest } from './harness.js'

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
    // release 6 (W78, W80): a second waiting ask, so the handled line can come forward and leave again
    const other = insertItem(db, { ...AGENT, kind: 'question', title: 'Pick the next venue' })
    attachStylesheet()
    await bootApp(db)
    click(document.querySelector('.nrow'))
    await settle()
    click(document.querySelector('.nrow-card .handled-btn'))
    await settle()
    await holdPast()

    // the handled line is under With the agent; pressing it brings it forward (L8)
    click(document.querySelector('details[data-deferred-fold="with-agent"] > summary'))
    await settle()
    click(document.querySelector('.nrow.answered .nrow-title'))
    await settle()
    const answered = document.querySelector<HTMLElement>('.nrow.answered')!
    expect(answered.dataset.open).toBe('1')
    // Literal opacity is reliable here; browser hit-testing covers the stacking result.
    expect(getComputedStyle(answered).opacity).toBe('1')

    click(document.querySelector(`.nrow[data-card-id="${other}"] .nrow-title`))
    await settle()
    expect(getComputedStyle(document.querySelector('.nrow.answered')!).opacity).toBe('0.7')
  })
})

describe('workspace search layering', () => {
  it('the launcher is a modal dialog above the topbar, and the topbar keeps its layer (release 4)', async () => {
    await boardWithBlockedRow()
    const topbar = document.getElementById('topbar')!
    expect(getComputedStyle(topbar).zIndex).toBe('20')

    ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
    const launcher = document.getElementById('launcher')!
    // a modal dialog in the top layer, outside the topbar: the bar is not raised for it
    expect(launcher.tagName).toBe('DIALOG')
    expect(launcher.getAttribute('aria-modal')).toBe('true')
    expect(document.body.lastElementChild).toBe(launcher)
    expect(topbar.contains(document.getElementById('searchResults'))).toBe(false)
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
  it('dims the Archived trigger, never the launcher it opens', async () => {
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
    const launcher = document.getElementById('launcher')
    expect(launcher).not.toBeNull()
    // opacity multiplies down: the launcher is outside the rail, so the dimmed trigger cannot dim it
    expect(getComputedStyle(document.getElementById('closedProjectsTrigger')!).opacity).toBe('0.32')
    expect(getComputedStyle(document.getElementById('railArchived')!).opacity).toBe('1')
    expect(launcher!.closest('.sidebar-shell')).toBeNull()
    expect(getComputedStyle(launcher!).opacity).toBe('1')
  })
})
