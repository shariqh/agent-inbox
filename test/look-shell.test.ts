// @vitest-environment jsdom
// The frame of release 2: a 64 px rail of icons and project letters, a 60 px top bar and a 48 px
// bottom slot that holds Sessions. jsdom lays nothing out and never matches @media or @container,
// so these tests read the stylesheet's rules as text, and the page's markup as a parsed document.
import { describe, expect, it } from 'vitest'
import { KEYBOARD_COMMANDS } from '../public/keys.js'
import { allRules, blockBody, readRepo, rule, splitSelectors, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)
const narrow = blockBody(css, '@media (max-width: 1279px)')
const html = readRepo('public/index.html')
const page = new DOMParser().parseFromString(html, 'text/html')

/** Each declaration in `list` is in the body of the last top-level rule for `selector`. */
function expectRule(sheet: string, selector: string, list: string[]): void {
  const body = rule(sheet, selector)
  expect(body, `${selector} has no rule`).not.toBe('')
  for (const d of list) expect(body, selector).toContain(d)
}

/** The z-index the last top-level rule for `selector` that sets one declares. */
function zOf(selector: string): string | undefined {
  return allRules(flat).filter((r) => r.selector === selector && /(?:^|[;\s])z-index:/.test(r.body))
    .map((r) => /(?:^|[;\s])z-index:\s*([^;]+);/.exec(r.body)![1]!.trim()).at(-1)
}

describe('the frame (F1, F3, F11)', () => {
  it('declares the three frame sizes in Layout sizes', () => {
    expect(rule(css, ':root')).toMatch(/--rail-w: 64px;[\s\S]*--top-h: 60px;[\s\S]*--slot-h: 48px;/)
    expect(css).not.toMatch(/--sidebar-width\b/)
  })

  it("names the bar's second row on the root by the window's width, for the window's scroll padding (C41)", () => {
    // 40 px while the window is under 900 px wide, 0 from 900 up: the root cannot read the 899 band's --top-h,
    // which is set on the workspace inside a container query, and a second width @media is not allowed
    expect(rule(css, ':root')).toMatch(/--top-h: 60px;\s*--top-second-row: clamp\(0px, \(900px - 100vw\) \* 1000, 40px\);/)
  })

  it('fixes the rail under the strip, 64 wide, at z 31', () => {
    expectRule(flat, '.sidebar-shell', [
      'position: fixed;', 'top: var(--hub-strip-h, 0px);', 'left: 0;', 'bottom: 0;', 'width: var(--rail-w);',
      'display: flex;', 'flex-direction: column;', 'align-items: center;', 'padding: var(--sp-14px) 0 var(--sp-3);',
      'gap: var(--sp-1);', 'border-right: 1px solid var(--app-border);', 'background: var(--app-bg);', 'z-index: 31;',
    ])
    expectRule(flat, '.workspace-shell', ['margin-left: var(--rail-w);'])
  })

  it('keeps the window scroll', () => {
    // a Tab stop's 2 px ring and its 2 px offset clear the bar and the slot too, as #rail's scroll-padding-block does
    expectRule(flat, 'html', ['scroll-padding-top: calc(var(--top-h) + var(--top-second-row) + var(--hub-strip-h, 0px) + var(--sp-1));', 'scroll-padding-bottom: calc(var(--slot-h) + var(--sp-1));'])
    const bodies = allRules(css).filter((r) => r.selector === 'body' && /(?:^|;)\s*padding:/.test(r.body))
    expect(bodies.map((r) => /(?:^|;)\s*padding:\s*([^;]+);/.exec(r.body)![1])).toEqual([
      '0 0 calc(var(--slot-h) + var(--body-end))', '0 0 calc(var(--slot-h) + var(--body-end))',
    ])
    expect(rule(narrow, 'body')).toBe('padding: 0 0 calc(var(--slot-h) + var(--body-end));')
    expectRule(flat, '#topbar', ['position: sticky;', 'top: var(--hub-strip-h, 0px);'])
  })

  it('fixes the slot past the rail on the rail ground', () => {
    expectRule(flat, '.agent-slot', [
      'position: fixed;', 'left: var(--rail-w);', 'right: 0;', 'bottom: 0;', 'z-index: 30;', 'height: var(--slot-h);',
      'gap: var(--sp-3);', 'padding: 0 var(--sp-5);', 'border-top: 1px solid var(--app-border);', 'background: var(--app-bg);',
    ])
    expectRule(flat, '.agent-slot .sessions-indicator', ['white-space: nowrap;'])
  })

  it('lifts what sat on the old foot over the slot', () => {
    expectRule(flat, '.keyboard-status, .selection-copy-status, .link-open-status', ['bottom: calc(var(--slot-h) + 12px);'])
    expectRule(flat, '.selection-copy-status, .link-open-status', ['bottom: calc(var(--slot-h) + 56px);'])
    expectRule(flat, '.guide-sheet', ['bottom: calc(var(--slot-h) + var(--sp-5));'])
    expectRule(flat, '.dash-focus', ['display: grid;', 'gap: var(--sp-5);'])
  })
})

describe('the rail (R3 to R7, R12, R19)', () => {
  it('sizes places, marks and the logo', () => {
    expectRule(flat, '.tab', ['width: 40px;', 'height: 40px;', 'border-radius: var(--radius-control);'])
    expectRule(flat, '.tab-icon', ['width: 20px;', 'height: 20px;'])
    expectRule(flat, '.rail-tab', ['width: 40px;', 'height: 40px;', 'border-radius: var(--radius-control);'])
    expectRule(flat, '.rail-row', ['width: 40px;', 'height: 40px;', 'position: relative;'])
    expectRule(flat, '.rail-tab .project-disc', ['width: 26px;', 'height: 26px;', 'font-size: var(--fs-meta);', 'font-weight: 600;'])
    expect(rule(flat, '.rail-tab .project-disc[data-chars="2"]')).toBe('font-size: var(--fs-count);')
    expectRule(flat, '.brand-mark', ['width: 32px;', 'height: 32px;', 'border-radius: var(--radius-small);'])
    expectRule(flat, '.brand-glyph', ['width: 18px;', 'height: 18px;'])
    // no border, like Keys above it: the old cog's 1 px edge moved Settings' key tile 1 px off Y3 (left 44, top 9)
    expectRule(flat, '.gear', ['width: 40px;', 'height: 40px;', 'border: 0;'])
    expectRule(flat, '#keyboardHelp', ['width: 40px;', 'height: 40px;'])
    expectRule(flat, '.closed-projects-trigger', ['width: 40px;', 'height: 40px;'])
  })

  it('puts a rail item\'s key tile just past its button (Y3), and G O\'s in the same column, centred on the separator\'s line', () => {
    // release 7: past the button's own width, 44 px on a 40 px one, and past the row while the rail shows names
    expect(rule(flat, ':is(.tab, .gear, .rail-tab, #keyboardHelp, .closed-projects-trigger, .rail-names)[data-shortcut]::after'))
      .toBe('position: absolute; top: 9px; left: calc(100% + var(--sp-1)); z-index: 1; margin: 0;')
    // the line is 24 px wide and centred like the 40 px items, so 36 px from its edge is Y3's 44 from theirs; the
    // tile's middle on the 1 px line keeps it off the first mark, which it hung over from below the line
    expectRule(flat, '.rail-sep', ['position: relative;'])
    expect(rule(flat, '.rail-sep[data-shortcut]::after')).toBe('position: absolute; top: 50%; left: calc(100% + var(--sp-3)); z-index: 1; margin: 0; transform: translateY(-50%);')
    // open, the line is as wide as the rows, so its tile is 4 px past it as theirs are, not 8 px farther out
    expect(rule(flat, 'html:is([data-rail="open"], [data-rail="peek"]) :is(.rail-sep, .tab, .rail-row, .rail-tab, .closed-projects-trigger, .gear, .rail-names, :where(#keyboardHelp))')).toBe('width: auto;')
    expect(rule(flat, 'html:is([data-rail="open"], [data-rail="peek"]) .rail-sep[data-shortcut]::after')).toBe('left: calc(100% + var(--sp-1));')
  })

  it('hides Plans\' count and pins the other counts to the place\'s corner', () => {
    expect(rule(flat, '.tab[data-tab="boards"] .tab-count')).toBe('display: none;')
    expectRule(flat, '.tab-count', ['position: absolute;', 'top: 2px;', 'right: 0;', 'background: var(--app-count);', 'color: var(--app-muted);', 'font-size: var(--fs-count);'])
    expect(rule(flat, '.tab[data-tab="dashboard"] .tab-count')).toContain('background: var(--app-accent-mark);')
  })

  it('scrolls #rail with no fade', () => {
    // a mark scrolled into view stops 4 px in from the rail's edge, so its 4 px focus ring stays whole
    expectRule(flat, '#rail', ['flex: 1 1 auto;', 'min-height: 0;', 'overflow-y: auto;', 'overscroll-behavior: contain;', 'scrollbar-width: thin;', 'padding-block: var(--sp-1);', 'scroll-padding-block: var(--sp-1);'])
    for (const r of allRules(css).filter((r) => splitSelectors(r.selector).some((s) => /#rail\b/.test(s)))) {
      expect(r.body, r.selector).not.toMatch(/mask-image|gradient/)
    }
    expectRule(flat, '.rail-sep', ['width: 24px;', 'height: 1px;', 'background: var(--app-border);', 'margin: var(--sp-10px) 0;'])
  })

  it('draws mark counts grey, never escalated', () => {
    // the count stays inside its 40 px button: a box that is a control is judged by its size, so a count 2 px past
    // its right edge reads as clipped in a real browser (look-rail-many and look-keys found it)
    expectRule(flat, '.rail-badge', ['position: absolute;', 'right: 0;', 'bottom: 1px;', 'background: none;', 'color: var(--app-muted);', 'font-size: var(--fs-count);', 'font-variant-numeric: tabular-nums;'])
    expect(allRules(css).filter((r) => r.selector.includes('.rail-badge.escalated')).map((r) => r.selector)).toEqual([])
    expectRule(flat, '.rail-name', ['position: absolute;', 'clip-path: inset(50%);'])
    expectRule(flat, '.tab-name', ['position: absolute;', 'clip-path: inset(50%);'])
  })

  it('stretches each mark across the open rail, its disc centred under the place icons and its name where theirs starts', () => {
    // the row is a grid that centres its button, so with no stretch a short name's button shrinks to its disc, name
    // and count and floats in the middle of the rail
    expectRule(flat, '.rail-row', ['display: grid;', 'place-items: center;'])
    expect(rule(flat, 'html:is([data-rail="open"], [data-rail="peek"]) .rail-row')).toBe('justify-items: stretch;')
    // places and marks stand in columns that stretch across the same padding, so they share one left edge
    expect(rule(flat, 'html:is([data-rail="open"], [data-rail="peek"]) :is(.tabstrip, #rail, .rail-archived, .rail-foot, .keyboard-tools)')).toBe('align-items: stretch;')
    expect(rule(flat, '#rail')).not.toMatch(/padding(-inline|-left)?:/)
    const root = rule(css, ':root')
    const sp = (name: string): number => Number(new RegExp(`--${name}: (\\d+)px;`).exec(root)![1])
    // no id weighs in the open row's lists, so the .rail-tab rule after them wins by order; Keys' own id rule takes its
    // open row from a rule of its own
    expect(rule(flat, 'html:is([data-rail="open"], [data-rail="peek"]) :is(.tab, .rail-tab, .closed-projects-trigger, .gear, .rail-names, :where(#keyboardHelp)):where(:not([hidden]))')).toContain('gap: var(--sp-3); padding: 0 var(--sp-10px);')
    expect(rule(flat, 'html:is([data-rail="open"], [data-rail="peek"]) #keyboardHelp:not([hidden])')).toBe('display: flex; width: auto; padding: 0 var(--sp-10px);')
    expect(rule(flat, 'html:is([data-rail="open"], [data-rail="peek"]) .rail-tab')).toBe('gap: calc(var(--sp-10px) - 1px); padding-left: calc(var(--sp-6px) + 1px);')
    expectRule(flat, '.tab-icon', ['width: 20px;'])
    expectRule(flat, '.rail-tab .project-disc', ['width: 26px;'])
    const place = { start: sp('sp-10px'), size: 20, gap: sp('sp-3') }
    const mark = { start: sp('sp-6px') + 1, size: 26, gap: sp('sp-10px') - 1 }
    expect(mark.start + mark.size / 2).toBe(place.start + place.size / 2)
    expect(mark.start + mark.size + mark.gap).toBe(place.start + place.size + place.gap)
  })

  it('shows the archive cross only on the selected mark, and always under touch', () => {
    expectRule(flat, '.rail-close', ['position: absolute;', 'top: 0;', 'right: 0;', 'width: 16px;', 'height: 16px;', 'opacity: 0;', 'pointer-events: none;'])
    // shown whole: its grey cross on the card ground reads 4.5 to 1 only at full strength (at .65 a real browser
    // measured 3.25 to 1 light and 4.29 to 1 dark)
    expectRule(flat, '.rail-row:has(.rail-tab[aria-selected="true"]):is(:hover, :focus-within) .rail-close', ['opacity: 1;', 'pointer-events: auto;'])
    const touch = blockBody(css, '@media (hover: none), (pointer: coarse), (any-pointer: coarse)')
    expect(rule(touch, '.rail-row:has(.rail-tab[aria-selected="true"]) .rail-close')).toBe('opacity: 1; pointer-events: auto;')
    expect(css.indexOf('@media (hover: none), (pointer: coarse), (any-pointer: coarse)')).toBeLessThan(css.indexOf('@media (max-width: 1279px)'))
    expect(css).not.toMatch(/\.rail-reopen\b/)
  })
})

describe('the top bar (T1 to T3, T6 to T8, T10)', () => {
  it('lays the bar out as three cells', () => {
    expectRule(flat, '#topbar', ['display: flex;', 'height: var(--top-h);', 'align-items: center;', 'padding: 0 var(--sp-6);', 'gap: var(--sp-5);', 'background: var(--app-bg);', 'z-index: 20;'])
    // release 4: the results left the bar for the launcher, a dialog in the top layer, so the bar never lifts
    expect(allRules(css).filter((r) => r.selector.includes('#searchResults'))).toEqual([])
    expectRule(flat, '.floating-search', ['flex: 0 1 380px;', 'height: 36px;', 'border-radius: var(--radius-pill);', 'background: var(--app-surface);', 'box-shadow: none;'])
    expectRule(flat, '.floating-search:hover', ['background: var(--app-raise);'])
    // release 4 (L4): the field is a button that fills the pill, its words in ink2 and its key cap last
    expectRule(flat, '.floating-search .search-box', ['display: grid;', 'width: 100%;', 'height: 100%;', 'grid-template-columns: 18px minmax(0, 1fr) auto;', 'color: var(--app-muted);', 'cursor: pointer;'])
    expect(css).not.toMatch(/\.search-results\b/)
    expectRule(flat, '.topbar-notices', ['flex: 1 1 0;', 'align-items: flex-end;'])
  })

  it('keeps long names on one line in the bar', () => {
    expectRule(flat, '.top-title', ['flex: 1 1 0;', 'min-width: 0;'])
    // the chip and the menu give way before the title (T2): from 1280 px the empty notices cell takes half the
    // free width, and a title that shrank with them in proportion read "Ho…" beside a long project's chip.
    // Its cap leaves only what the menu, and the chip when it shows, need at their smallest: a cap at half the
    // cell cut request-post's agent page to "request…" at 1440 beside an empty stretch of the bar
    expectRule(flat, '.page-heading', ['flex: 0 0 auto;', 'max-width: calc(100% - var(--sp-3) - 72px);', 'min-width: 0;'])
    expectRule(flat, '.top-title:has(> #projectChip:not([hidden])) > .page-heading', ['max-width: calc(100% - 2 * var(--sp-3) - 64px - 72px);'])
    expectRule(flat, '.project-chip-name', ['max-width: 160px;', 'overflow: hidden;', 'text-overflow: ellipsis;', 'white-space: nowrap;'])
    expectRule(flat, '#agentSelect', ['max-width: 160px;', 'height: 32px;', 'border-radius: var(--radius-control);', 'font-size: var(--fs-meta);', 'color: var(--app-muted);', 'background: transparent;'])
    expectRule(flat, '#pageTitle', ['font-size: var(--fs-title);', 'font-weight: 600;', 'overflow: hidden;', 'text-overflow: ellipsis;', 'white-space: nowrap;'])
    expectRule(flat, '.topbar-notices > :is(#hubReconnecting, #status, #pauseHint)', ['font-size: var(--fs-meta);', 'overflow: hidden;', 'text-overflow: ellipsis;', 'white-space: nowrap;'])
  })

  it('draws the project chip as a pill with a 14 px disc and a 20 px clear button', () => {
    expectRule(flat, '.project-chip', ['border-radius: var(--radius-pill);', 'background: var(--app-raise);', 'font-size: var(--fs-meta);'])
    expect(rule(flat, '.project-chip[hidden]')).toBe('display: none;')
    expectRule(flat, '.project-chip .project-disc', ['width: 14px;', 'height: 14px;'])
    expectRule(flat, '.project-chip-clear', ['width: 20px;', 'height: 20px;', 'border-radius: 50%;'])
  })

  it('holds the two bands inside the 1279 block', () => {
    const wide = blockBody(narrow, '@container compact-masthead (max-width: 1180px)')
    expect(rule(wide, '#topbar')).toBe('padding: 0 var(--sp-5); gap: var(--sp-3);')
    expect(rule(wide, '.floating-search')).toBe('flex-basis: 300px;')
    expect(rule(wide, '.topbar-notices')).toBe('flex: 0 1 auto; max-width: 240px;')
    const two = blockBody(narrow, '@container compact-masthead (max-width: 899px)')
    expect(rule(two, '.workspace-shell')).toBe('--top-h: 100px;')
    expect(rule(two, '#topbar')).toBe('flex-wrap: wrap; align-content: center; padding: 0 var(--sp-4); row-gap: 0;')
    expect(rule(two, '.top-title, .topbar-notices')).toBe('height: 52px;')
    expect(rule(two, '.floating-search')).toBe('order: 1; flex: 1 0 100%; height: 36px;')
    expect(rule(narrow, '.app-shell')).toBe('container: compact-masthead / inline-size;')
    expect(narrow).not.toMatch(/@container compact-masthead \(max-width: (620|520)px\)/)
  })

  it('gives the bar beside the open rail the 1180 band\'s room at every width, the bands still winning', () => {
    expect(rule(flat, ':where(html[data-rail="open"]) #topbar')).toBe('padding: 0 var(--sp-5); gap: var(--sp-3);')
    expect(rule(flat, ':where(html[data-rail="open"]) .floating-search')).toBe('flex-basis: 300px;')
    expect(rule(flat, ':where(html[data-rail="open"]) .topbar-notices')).toBe('flex: 0 1 auto; max-width: 240px;')
    // after the bar's own rules, so they win over them at the same weight, and before the bands, so the bands win over them
    const at = (text: string) => css.indexOf(text)
    for (const base of ['\n#topbar {', '\n.floating-search {', '\n.topbar-notices {']) expect(at(base)).toBeLessThan(at(':where(html[data-rail="open"]) #topbar'))
    expect(at(':where(html[data-rail="open"]) .topbar-notices')).toBeLessThan(at('@media (max-width: 1279px)'))
  })

  it('hides the page name while #hubBrand shows', () => {
    expectRule(flat, '.page-heading:has(#hubBrand:not([hidden])) :is(#pageKicker, #pageTitle)', ['position: absolute;', 'width: 1px;', 'height: 1px;', 'overflow: hidden;', 'clip-path: inset(50%);'])
  })

  it('shows the field cap at all times', () => {
    const hides = allRules(css).filter((r) => r.selector.includes('.floating-search-key') && /display:\s*none/.test(r.body))
    expect(hides.map((r) => r.selector)).toEqual([])
  })
})

describe('surfaces over the frame (F15, F16, R9, R14)', () => {
  it('keeps the launcher outside the 1279 block, in the top layer with no z-index (release 4, L1)', () => {
    expectRule(flat, '.launcher', ['border-radius: var(--radius-panel);', 'background: var(--app-launcher-panel);', 'box-shadow: var(--app-float), var(--app-rim);'])
    expect(zOf('.launcher')).toBeUndefined()
    expect(rule(narrow, '.launcher')).toBe('')
    expect(rule(narrow, '.closed-projects-trigger')).toBe('')
    // the archived projects open in the launcher (C10): the popover and its rows have no rules left
    expect(css).not.toMatch(/\.closed-project(?:s-popover|-peek|-reopen|-entry|-name|s-heading)\b/)
    expect(allRules(css).filter((r) => r.selector.includes('.closed-projects-trigger[aria-expanded'))).toEqual([])
  })

  it('draws the tip as a small float that takes no pointer', () => {
    expectRule(flat, '.rail-tip', ['position: fixed;', 'display: flex;', 'gap: var(--sp-2);', 'border-radius: var(--radius-small);', 'background: var(--app-surface);',
      'box-shadow: var(--app-float-sm), var(--app-rim);', 'font-size: var(--fs-meta);', 'white-space: nowrap;', 'pointer-events: none;'])
    expect(rule(flat, '.rail-tip[hidden]')).toBe('display: none;')
  })

  it('dims the rail under Settings but never #gear', () => {
    // Show names dims with Keys beside it: it still works, as every dimmed item does
    expect(rule(flat, 'body.settings-open :is(.brand-mark, #tabs, #railSep, #rail, #closedProjectsTrigger, #railNames, #keyboardTools)')).toBe('opacity: .32;')
    // #railArchived holds the popover too, and opacity multiplies down (F15)
    for (const r of allRules(css).filter((r) => r.selector.includes('settings-open'))) {
      expect(r.selector).not.toMatch(/#gear|#agentSelect|\.agent-pick|#sessionsIndicator|#agentSlot|\.sidebar-shell|#railArchived|\.closed-projects-popover/)
    }
  })

  it('stacks tip 40 over rail 31 over slot 30 over the ask card 25', () => {
    expect(zOf('.rail-tip')).toBe('40')
    expect(zOf('.sidebar-shell')).toBe('31')
    expect(zOf('.agent-slot')).toBe('30')
    expect(zOf('#topbar')).toBe('20')
  })
})

describe('the markup (R1, Y1, Y2)', () => {
  it('places the rail markup in R1 order', () => {
    const at = ['class="brand-mark"', 'id="tabs"', 'id="railSep"', 'id="rail"', 'id="railArchived"', 'class="rail-foot"', 'id="railTip"'].map((s) => html.indexOf(s))
    expect(at.every((i) => i > -1)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    const aside = page.querySelector('aside.sidebar-shell')!
    expect(aside.getAttribute('role')).toBe('navigation')
    expect(aside.getAttribute('aria-label')).toBe('Main')
    // the tip sits outside the rail, whose fixed z 31 makes its own stacking layer, so a tip inside
    // it would rank as the rail's 31, not its own 40 (F16)
    expect(aside.lastElementChild?.classList.contains('rail-foot')).toBe(true)
    expect(aside.querySelector('#railTip')).toBeNull()
    expect(page.querySelector('.app-shell')!.lastElementChild?.id).toBe('railTip')
    expect(page.querySelector('#tabs')!.getAttribute('aria-orientation')).toBe('vertical')
    expect(page.querySelector('.rail-foot > #keyboardTools > #keyboardHelp')).not.toBeNull()
    expect(page.querySelector('.rail-foot > #gear')).not.toBeNull()
    expect(page.getElementById('keyboardHints')).toBeNull()
    for (const tab of page.querySelectorAll('#tabs .tab')) expect(tab.hasAttribute('title'), tab.getAttribute('data-tab')!).toBe(false)
  })

  it('holds the marks in #rail, a child of the rail, with no project box, toggle or label (R1, R10)', () => {
    expect(page.querySelector('aside.sidebar-shell > nav#rail[role="tablist"]')).not.toBeNull()
    for (const gone of ['#projectDisclosure', '#projectDisclosureToggle', '.sidebar-section-label']) {
      expect(page.querySelector(gone), gone).toBeNull()
      expect(css, gone).not.toContain(gone)
    }
    expect(css).not.toMatch(/\.rail-filter\b/)
  })

  it('keeps no rule for the gone All row or the fold\'s muted summary', () => {
    expect(css).not.toMatch(/\.rail-dot\.all\b/)
    expect(css).not.toMatch(/\.closed-muted\b/)
  })

  it('puts the title group, the field and the notices in the bar, and the strip in the slot', () => {
    expect(page.querySelector('#topbar > .top-title > .page-heading > #hubBrand[hidden]')).not.toBeNull()
    expect(page.querySelector('#topbar > .top-title > #projectChip[hidden] > .project-chip-clear')!.getAttribute('aria-label')).toBe('Show every project')
    expect(page.querySelector('#topbar > .top-title > label.agent-pick > select#agentSelect')!.getAttribute('aria-label')).toBe('Filter by agent')
    expect(page.querySelector('#topbar > .floating-search > button#search')).not.toBeNull()
    expect(page.querySelector('#topbar > .topbar-notices > #status')).not.toBeNull()
    const slot = page.querySelector('.workspace-shell > footer#agentSlot')!
    expect(slot.parentElement!.lastElementChild).toBe(slot)
    expect(slot.getAttribute('aria-label')).toBe('Agents at work')
    expect(slot.querySelector('#sessionsIndicator')).not.toBeNull()
  })

  it('gives each static data-keys its command’s display', () => {
    const keyed = [...page.querySelectorAll('[data-keys]')]
    expect(keyed.map((el) => el.getAttribute('data-tip'))).toEqual(['Home', 'Plans', 'Agents', 'Find', 'Agent cards', 'Show names', 'Keyboard shortcuts', 'Settings'])
    for (const el of keyed) {
      const command = KEYBOARD_COMMANDS.find((c) => c.selector && el.matches(c.selector))
      expect(command, el.getAttribute('data-tip')!).toBeDefined()
      expect(el.getAttribute('data-keys'), el.getAttribute('data-tip')!).toBe(command!.display)
    }
  })

  it('points the hints, help, setup, agents and projects keys at the new frame', () => {
    const by = (id: string) => KEYBOARD_COMMANDS.find((c) => c.id === id)!
    expect(by('hints').selector).toBeUndefined()
    expect(by('help').selector).toBe('#keyboardHelp')
    expect(by('setup').selector).toBe('#gear')
    expect(by('agents').selector).toBe('.agent-pick')
    // G O lands on the projects: the line above them is what its key tile marks (Y1)
    expect(by('projects').selector).toBe('#railSep')
  })
})

describe('the launcher (release 4: K4, T3)', () => {
  /** Every top-level rule whose selector names one of the launcher's parts. */
  const launcherRules = () => allRules(flat).filter((r) => /\.launcher|\.search-result|\.tile-(?:pic|disc|lane)/.test(r.selector))

  it('draws the panel 680 px wide at most, 12vh down and 72vh tall at most, with no box of its own and no motion', () => {
    expectRule(flat, '.launcher', ['width: min(680px, 100vw - 48px);', 'margin: 12vh auto 0;', 'max-height: 72vh;', 'padding: 0;', 'border: 0;', 'color: var(--app-text);', 'display: flex;', 'flex-direction: column;', 'overflow: hidden;'])
    // the UA shows a closed dialog as none; the panel's own display must not show one before showModal
    expect(rule(flat, '.launcher:not([open])')).toBe('display: none;')
    for (const r of launcherRules()) expect(r.body, r.selector).not.toMatch(/(?:^|[;\s])(?:transition|animation)(?:-[a-z]+)?:/)
  })

  it('draws a 64 px field row with a 22 px icon and the typed words at 20 px in ink, never pink', () => {
    expectRule(flat, '.launcher-field', ['display: flex;', 'height: 64px;', 'flex: none;'])
    expectRule(flat, '.launcher-field svg', ['width: 22px;', 'height: 22px;'])
    expectRule(flat, '.launcher-field input', ['font-size: var(--fs-field);', 'color: var(--app-text);', 'caret-color: var(--app-text);', 'background: transparent;'])
    expectRule(flat, '.launcher-body', ['overflow-y: auto;', 'min-height: 0;'])
    // WV-3: a row the arrows choose stops clear of the field row and the foot, with its group's label above it
    expectRule(flat, '.launcher-body', ['scroll-padding-block: var(--sp-6) var(--sp-2);'])
  })

  it('draws every key cap with one rule at the hint size', () => {
    expectRule(flat, '.launcher kbd', ['font-size: var(--fs-small);', 'background: var(--app-hint);', 'box-shadow: var(--app-hint-shadow);'])
    for (const r of launcherRules().filter((r) => r.selector !== '.launcher kbd')) expect(r.body, r.selector).not.toMatch(/--fs-(?:small|count)/)
    expectRule(flat, '.launcher-foot', ['font-size: var(--fs-meta);'])
    expectRule(flat, '.launcher-leave', ['font-size: var(--fs-meta);'])
  })

  it('draws a 48 px row with a 32 px icon tile, a 15 px title, its match in ink at 700, and a 13 px sub-line', () => {
    expectRule(flat, '.search-result-group-label', ['font-size: var(--fs-meta);', 'color: var(--app-text-soft);'])
    expectRule(flat, '.search-result', ['min-height: 48px;', 'border-radius: var(--radius-result);', 'grid-template-columns: 32px minmax(0, 1fr) auto;'])
    expectRule(flat, '.search-result-icon', ['width: 32px;', 'height: 32px;', 'border-radius: var(--radius-small);', 'background: var(--app-result-icon);'])
    expectRule(flat, '.search-result .project-disc', ['width: 14px;', 'height: 14px;'])
    expectRule(flat, '.search-result-main', ['font-size: var(--fs-lead);', 'color: var(--app-text);'])
    // a row of one line (the Find row) centres its words on the icon: the icon spans the three rows, so a title
    // left in the first would sit at the top
    expectRule(flat, '.search-result:not(:has(.search-result-context, .search-result-match)) .search-result-main', ['grid-row: 1 / -1;'])
    // Reopen's quiet pill is the chosen row's own grey in dark, so on the chosen row it takes the key caps' raised fill
    expectRule(flat, '.search-result[aria-selected="true"] .search-result-reopen', ['background: var(--app-hint);', 'box-shadow: var(--app-hint-shadow);'])
    // WV-4: the chosen rule outranks the pill's own hover, so the chosen row's Reopen has a hover of its own
    expectRule(flat, '.search-result[aria-selected="true"] .search-result-reopen:hover', ['border-color: var(--app-edge);'])
    expectRule(flat, '.search-result-main mark, .search-result-match mark', ['background: transparent;', 'color: var(--app-text);', 'font-weight: 700;'])
    expectRule(flat, '.search-result-context, .search-result-match', ['font-size: var(--fs-meta);', 'color: var(--app-text-soft);'])
    expectRule(flat, '.search-result[aria-selected="true"]', ['background: var(--app-launcher-row);', 'box-shadow: var(--app-launcher-row-shadow);'])
    expectRule(flat, '.search-result[aria-selected="true"] :is(.search-result-context, .search-result-match)', ['color: var(--app-muted);'])
  })

  it('lays the four tiles in a row, 137 px tall, the chosen one white and lifted 3 px', () => {
    expectRule(flat, '.launcher-tiles', ['display: grid;', 'grid-template-columns: repeat(4, minmax(0, 1fr));', 'gap: var(--sp-2);'])
    expectRule(flat, '.launcher-tile', ['height: 137px;', 'border-radius: var(--radius-tile);', 'background: var(--app-launcher-tile);', 'box-shadow: var(--app-launcher-tile-shadow);'])
    // a gap keeps a tile's words off its key caps' column
    expectRule(flat, '.launcher-tile', ['column-gap: var(--sp-2);'])
    // WV-1, C53: the icon and the key caps share the 20 px top row, the picture spans the tile in its own row below
    // them (12 px above it, .tile-pic's padding), and the title and sub-line stay at the foot
    expectRule(flat, '.launcher-tile', [
      'grid-template-rows: var(--sp-5) auto minmax(0, 1fr) auto auto;',
      'grid-template-areas: "icon keys" "pic pic" ". ." "title title" "sub sub";',
    ])
    expectRule(flat, '.launcher-tile[aria-selected="true"]', ['background: var(--app-launcher-chosen);', 'box-shadow: var(--app-launcher-chosen-shadow);', 'transform: translateY(-3px);'])
    expectRule(flat, '.launcher-tile[aria-selected="true"] .launcher-tile-title', ['color: var(--app-launcher-chosen-ink);'])
    expectRule(flat, '.launcher-tile[aria-selected="true"] .launcher-tile-sub', ['color: var(--app-launcher-chosen-sub);'])
  })

  it('draws each tile\'s icon top left as the mockup does: a 20 px line icon in ink2, the chosen ink on the white tile (C53)', () => {
    // the mockup's svg.i is 20 px at a 1.6 stroke on its 20 grid; the app's paths are on a 16 grid, so the rail's
    // 1.3 draws the same 1.6 px line, and one place's icon looks the same in the rail and on its tile
    expectRule(flat, '.launcher-tile-icon', [
      'grid-area: icon;', 'width: 20px;', 'height: 20px;', 'color: var(--app-muted);',
      'fill: none;', 'stroke: currentColor;', 'stroke-width: 1.3;',
    ])
    expect(rule(flat, '.tab-icon')).toContain('stroke-width: 1.3;')
    expectRule(flat, '.launcher-tile[aria-selected="true"] .launcher-tile-icon', ['color: var(--app-launcher-chosen-ink);'])
    // the picture and the words keep their own areas, so the icon never shares a row with them
    expectRule(flat, '.launcher-tile .tile-pic', ['grid-area: pic;'])
    expectRule(flat, '.launcher-tile .search-result-keys', ['grid-area: keys;'])
  })

  it('draws the pictures: a 14 px box, 9 px discs 6 apart, lanes 4 px (2 px for three) on ink3 at 22%, 8 px step chips', () => {
    expectRule(flat, '.tile-pic', ['display: flex;', 'height: 14px;', 'padding-top: var(--sp-3);', 'box-sizing: content-box;'])
    expectRule(flat, '.tile-pic-queue', ['gap: var(--sp-6px);'])
    expectRule(flat, '.tile-disc', ['width: 9px;', 'height: 9px;', 'border-radius: 50%;', 'background: var(--slot, var(--app-p-stone));'])
    expectRule(flat, '.tile-pic-lanes', ['flex-direction: column;', 'gap: var(--sp-1);'])
    expectRule(flat, '.tile-lane', ['height: 4px;', 'background: color-mix(in srgb, var(--app-text-soft) 22%, transparent);'])
    expectRule(flat, '.tile-pic-lanes[data-lanes="3"] .tile-lane', ['height: 2px;'])
    expectRule(flat, '.tile-lane > i', ['position: absolute;', 'background: var(--slot, var(--app-p-stone));'])
    expectRule(flat, '.tile-pic-steps', ['gap: var(--sp-1);'])
    expectRule(flat, '.tile-pic-steps > i', ['height: 8px;', 'border-radius: var(--radius-seg);'])
    for (const state of ['done', 'progress', 'needs', 'todo', 'na', 'missing']) {
      expect(launcherRules().some((r) => r.selector.includes(`.tile-pic-steps > i[data-state="${state}"]`)), state).toBe(true)
    }
    // the chosen tile is white in dark too: its picture darkens so every mark keeps 3 to 1 on it
    expect(rule(flat, ':root[data-theme="dark"] .launcher-tile[aria-selected="true"] .tile-pic')).toBe('filter: brightness(.6) saturate(1.35);')
  })
})
