// Release 6, pull request 2: Home, one ask at a time. The rules that place the ask in front and its queue.
import { describe, expect, it } from 'vitest'
import { allRules, readRepo, splitSelectors, stripComments } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const html = readRepo('public/index.html')
const body = (selector: string): string => allRules(css).filter((r) => r.selector === selector).map((r) => r.body).join(' ')

describe('row 1 and the ask in front (L1, L2, L3)', () => {
  it('declares Home’s sizes once, in :root', () => {
    // --q-foot-h is 32, not 28: the one-line footer's fold summary and lines are 32 high, and an answer draws one there
    for (const [name, value] of [['--ask-w', '720px'], ['--queue-w', '280px'], ['--home-gap', '48px'], ['--undo-room', '60px'], ['--q-compact-h', '32px'], ['--q-foot-h', '32px']]) {
      expect(css).toMatch(new RegExp(`${name}: ${value};`))
    }
    expect(css).not.toMatch(/--inspector-width/)
  })
  it('makes #needsYouList the one positioned box and row 1 the ask’s height', () => {
    expect(body('#needsYouList')).toMatch(/position: relative/)
    expect(body('#needsYouList')).toMatch(/--home-side: max\(0px, \(100% - var\(--ask-w\) - var\(--home-gap\) - var\(--queue-w\)\) \/ 2\)/)
    expect(body('body.ask-front #needsYouList')).toMatch(/height: var\(--home-ask-h\)/)
    for (const selector of ['.queue', '.queue-list', '.queue-list .nrow', '.queue-footer', '.queue-footer .nrow', '.queue-footer > details']) {
      expect(body(selector), selector).not.toMatch(/position: (?:relative|absolute|sticky|fixed)/)
    }
  })
  it('positions, transforms or contains nothing between the card and #needsYouList, under any selector', () => {
    // the boxes between them: the queue, its list and footer, a line, and a footer fold (a details element)
    const between = /\.(?:queue|queue-list|queue-footer|nrow|later-section|stale-fold)(?![\w-])|^details(?![\w-])/
    const contains = /(?:^|;)\s*(?:position:\s*(?!static)[\w-]+|transform:\s*(?!none)|filter:\s*(?!none)|backdrop-filter:\s*(?!none)|perspective:\s*(?!none)|contain:\s*(?!none)|will-change:|container-type:)/
    const offenders = allRules(css).flatMap((rule) => splitSelectors(rule.selector).filter((selector) => {
      let flat = selector
      while (/\([^()]*\)/.test(flat)) flat = flat.replace(/\([^()]*\)/g, '')
      const last = flat.split(/\s*[\s>+~]\s*/).filter(Boolean).at(-1) ?? ''
      return between.test(last) && contains.test(rule.body)
    }))
    expect(offenders).toEqual([])
  })
  it('places the card against #needsYouList, left of the queue, at row 1’s height, from a queue line or a footer line', () => {
    const card = body('body.ask-front #needsYouList .nrow[data-open="1"] > .nrow-card')
    expect(card).toMatch(/position: absolute/)
    expect(card).toMatch(/top: 0/)
    expect(card).toMatch(/left: var\(--home-side\)/)
    expect(card).toMatch(/width: min\(var\(--ask-w\), 100% - var\(--home-gap\) - var\(--queue-w\)\)/)
    expect(card).toMatch(/height: var\(--home-ask-h\)/)
    // an answered line opened from With the agent keeps its card unfaded (W80; `.nrow.answered` keeps its 0.7)
    expect(body('#needsYouList .nrow[data-open="1"]')).toMatch(/opacity: 1/)
    expect(body('.nrow-card')).toMatch(/padding: var\(--sp-5\) var\(--sp-6\) var\(--sp-4\)/)
    expect(body('.nrow-card')).toMatch(/flex-direction: column/)
    expect(body('.nrow-card-scroll')).toMatch(/flex: 1/)
    expect(body('.nrow-card-scroll')).toMatch(/overflow-y: auto/)
  })
  it('leaves one rule each for the card, its parts and the head, so no older rule later in the file wins (BF-1)', () => {
    for (const selector of ['.nrow-card', '.nrow-card-scroll', '.nrow-card-compose', '.nrow-card:focus', '.queue-head', '.queue-count']) {
      expect(allRules(css).filter((r) => r.selector === selector), selector).toHaveLength(1)
    }
    expect(body('.queue-head')).toMatch(/position: relative/)
    // the head's display: flex beats the browser's own [hidden] rule, so calm Home (W39) needs its own
    expect(body('.queue-head[hidden]')).toMatch(/display: none/)
    expect(body('.nrow-card-compose')).toMatch(/margin-top: var\(--sp-4\)/)
    expect(body('.nrow-card-compose')).toMatch(/border: 0/)
  })
  it('keeps Home with an ask inside the window: no shell floor and no page end under row 1 (L3: Home never scrolls)', () => {
    // body keeps its bottom padding (the strip's height and --body-end) and holds min-height: 100vh itself, so a
    // 100vh floor on the shell inside it, or main's page end, would make the page that much taller than the window
    expect(body('body.ask-front :is(.app-shell, .workspace-shell)')).toMatch(/min-height: 0/)
    expect(body('body.ask-front main')).toMatch(/padding-bottom: 0/)
    // homeAskRoom keeps --slot-h and --undo-room under the card; the page draws --slot-h and --body-end there
    const token = (name: string): number => Number(css.match(new RegExp(`${name}: (\\d+)px;`))![1])
    expect(token('--body-end')).toBeLessThanOrEqual(token('--undo-room'))
    expect(body('body')).toMatch(/padding: 0 0 calc\(var\(--slot-h\) \+ var\(--body-end\)\)/)
  })
  it('keeps three lines of the detail, or all of it when shorter, while the context editor is open, and the answer area scrolls for the rest (L2, L3)', () => {
    // the card's height is fixed at the tallest card at rest; the editor (about 93 px) comes in on keyboard focus, and
    // with no floor the detail area gave all its height up: the detail and an open Details drawn at 0 px, and the
    // empty overflowing box a Tab stop of its own
    const open = '.nrow-card:is(:has(.reply-context-row.shown), :has(.reply-context-input:not(:placeholder-shown))) > .nrow-card-scroll'
    expect(body(open)).toMatch(/min-height: calc-size\(max-content, min\(size, calc\(3 \* 1\.45 \* var\(--fs-lead\)\)\)\)/)
    // the floor counts lines of the detail as it is drawn: 15 px type on a 1.45 line
    expect(body('.nrow-card-scroll .card-tldr-body')).toMatch(/font-size: var\(--fs-lead\)/)
    expect(body(':where(.nrow-card-scroll, .row-panel) .card-tldr-body')).toMatch(/line-height: 1\.45/)
    // at rest the card is drawn as before: the detail area has no floor of its own, and nothing else sets one
    expect(body('.nrow-card-scroll')).toMatch(/min-height: 0/)
    const floors = allRules(css).filter((r) => /\.nrow-card-scroll(?![\w-])/.test(r.selector) && /min-height/.test(r.body))
    expect(floors.map((r) => r.selector).sort()).toEqual(['.nrow-card-scroll', open].sort())
    // the answer area gives way and scrolls
    expect(body('.nrow-card-compose')).toMatch(/flex: 0 1 auto/)
    expect(body('.nrow-card-compose')).toMatch(/overflow-y: auto/)
  })
  it('measures out of sight', () => {
    expect(html).toMatch(/<div id="askMeasure" inert aria-hidden="true"><\/div>/)
    expect(body('#askMeasure')).toMatch(/visibility: hidden/)
    expect(body('#askMeasure .nrow-card')).toMatch(/position: static/)
    expect(body('#askMeasure .nrow-card')).toMatch(/height: auto/)
  })
})

describe('the queue (L7, L12, L19)', () => {
  it('is a flex column exactly row 1 high at the right', () => {
    expect(body('.queue')).toMatch(/display: flex/)
    expect(body('.queue')).toMatch(/flex-direction: column/)
    expect(body('body.ask-front .queue')).toMatch(/width: var\(--queue-w\)/)
    expect(body('body.ask-front .queue')).toMatch(/height: 100%/)
    expect(body('body.ask-front .queue')).toMatch(/margin-right: var\(--home-side\)/)
    expect(body('.queue-list')).toMatch(/flex: 1/)
    expect(body('.queue-list')).toMatch(/min-height: 0/)
    expect(body('.queue-list')).toMatch(/overflow: auto/)
    expect(body('.queue-footer')).toMatch(/max-height: 40%/)
    expect(body('.queue-footer')).toMatch(/overflow: auto/)
  })
  it('draws the figure: the count at the queue size, tabular, and a pink dot before the words', () => {
    expect(body('.queue-count')).toMatch(/font-size: var\(--fs-queue\)/)
    expect(body('.queue-count')).toMatch(/font-weight: 500/)
    expect(body('.queue-count')).toMatch(/font-variant-numeric: tabular-nums/)
    expect(body('.queue-words')).toMatch(/font-size: var\(--fs-body\)/)
    expect(body('.queue-words::before')).toMatch(/background: var\(--app-accent-mark\)/)
    expect(body('.queue-words::before')).toMatch(/width: 6px/)
    expect(body('.queue-count')).toMatch(/min-width: 2ch/)
    expect(body('#priorityMenu.on')).toMatch(/background: var\(--app-raise\)/)
  })
  it('draws a line 36 px high, its title one line, the chosen line raised', () => {
    expect(body('.queue-list .nrow > .nrow-l1')).toMatch(/height: 36px/)
    expect(body('.queue-list .nrow-title')).toMatch(/white-space: nowrap/)
    expect(body('.queue-list .nrow.selected, .queue-list .nrow[data-open="1"]')).toMatch(/background: var\(--app-row-selected\)/)
  })
  it('draws a footer fold’s lines as the queue’s lines: no box, a quiet one-line title (L7)', () => {
    expect(body('.queue-footer .nrow')).toMatch(/border: 0/)
    expect(body('.queue-footer .nrow')).toMatch(/padding: 0/)
    expect(body('.queue-footer .nrow')).toMatch(/margin: 0/)
    expect(body('.queue-footer .nrow > .nrow-l1')).toMatch(/height: 32px/)
    expect(body('.queue-footer .nrow-primary')).toMatch(/flex: 1;/)
    expect(body('.queue-footer .nrow-title')).toMatch(/white-space: nowrap/)
    expect(body('.queue-footer .nrow-title')).toMatch(/font-weight: 400/)
  })
  it('leaves no rule for the removed parts', () => {
    for (const name of ['.queue-title', '.queue-tools', '.queue-filter-group', '.queue-tool-group', '.queue-sort', '.nrow-glyph', '.nrow-change', '.nrow-src', '.nrow-star', '.star-btn', '.nrow-dismiss', '.nrow-caret', '.nrow-l2', '.nrow.staged', '.nrow-card-close', '.nrow-card-head', '.inspector-resizer', '.pane-resizer', 'needs-queue']) {
      expect(css.includes(name), name).toBe(false)
    }
  })
})

describe('the 1180 fold (L4, L5, W4)', () => {
  it('writes no second width @media', () => {
    expect(css.match(/@media \(max-width: \d+px\)/g)).toHaveLength(1)
  })
  it('folds the queue to one line above the ask', () => {
    expect(body('body.home-one-line .queue-head')).toMatch(/display: none/)
    expect(body('.queue-compact')).toMatch(/display: none/)
    // only while something waits: calm Home has no queue head and no compact line (W39)
    expect(body('body.home-one-line .queue-compact')).toBe('')
    expect(body('body.home-waits.home-one-line .queue-compact')).toMatch(/display: flex/)
    expect(body('body.home-waits.home-one-line .queue-compact')).toMatch(/height: var\(--q-compact-h\)/)
    // the line runs between the card's left and right edges (sketches 20 and 21): the card's width, centred as it is
    expect(body('body.home-waits.home-one-line .queue-compact')).toMatch(/width: min\(760px, 100%\)/)
    expect(body('body.home-waits.home-one-line .queue-compact')).toMatch(/margin: 0 auto/)
    expect(body('body.home-waits.home-one-line .queue-compact')).toMatch(/padding: 0 var\(--sp-3\)/)
    expect(body('body.home-one-line .queue-list')).toMatch(/height: 0/)
    expect(body('body.home-one-line .queue-list')).toMatch(/visibility: hidden/)
    const card = body('body.ask-front.home-one-line #needsYouList .nrow[data-open="1"] > .nrow-card')
    expect(card).toMatch(/visibility: visible/)
    expect(card).toMatch(/top: var\(--q-compact-h\)/)
    expect(card).toMatch(/width: min\(760px, 100%\)/)
    // the footer makes room for the card only while one is in front: calm Home keeps its footer under the calm line
    expect(body('body.home-one-line .queue-footer')).not.toMatch(/--home-ask-h/)
    expect(body('body.ask-front.home-one-line .queue-footer')).toMatch(/margin-top: var\(--home-ask-h\)/)
    expect(body('body.ask-front.home-one-line #needsYouList')).toMatch(/min-height: calc\(var\(--home-ask-h\) \+ var\(--q-compact-h\) \+ var\(--q-foot-h\)\)/)
  })
  it('draws row 1 as the room counts it: the compact line, the card, and a footer row with no gap or margin of its own (L2, L3)', () => {
    // the card sits right under the compact line (top: var(--q-compact-h)), and the footer under the card by the
    // queue's start; the list's .rows gap and a fold's own margin would put 16 px under the card that homeAskRoom
    // does not keep, and Home would scroll by 8 px once the card reaches the free height
    expect(body('.rows')).toMatch(/gap:/)
    expect(body('body.ask-front.home-one-line #needsYouList')).toMatch(/gap: 0/)
    expect(body('.stale-fold')).toMatch(/margin-top: var\(--sp-2\)/)
    expect(body('body.ask-front.home-one-line .queue-footer > details')).toMatch(/margin-top: 0/)
    // calm Home draws the same footer and keeps its folds' margin at every width
    expect(body('body.home-one-line .queue-footer > details')).toBe('')
  })
  it('reserves the footer row as tall as the line an answer draws there, so the timeline under it never moves (L2, H3)', () => {
    // an answer puts its first fold ("With the agent · 1") in the one-line footer: the room and the list's min-height
    // count --q-foot-h, so a fold summary or footer line taller than it pushes everything under the list down
    const token = Number(/--q-foot-h: (\d+)px;/.exec(css)?.[1])
    const summary = Number(/min-height: (\d+)px/.exec(body('.queue-footer > details > summary'))?.[1])
    const line = Number(/height: (\d+)px/.exec(body('.queue-footer .nrow > .nrow-l1'))?.[1])
    expect([token, line]).toEqual([summary, summary])
    expect(body('body.home-one-line .queue-footer')).toMatch(/min-height: var\(--q-foot-h\)/)
  })
  it('puts the offline line under the footer lines, below the card, and lines it up with the queue’s lines', () => {
    expect(body('.queue > .mac-gone')).toMatch(/padding: 0 var\(--sp-3\)/)
    // narrow, the 0-high list leaves the line where the card is: it takes the card's room (no CSS order: the page reads as it is drawn)
    expect(body('body.home-one-line .queue > .mac-gone')).not.toMatch(/order:/)
    expect(body('body.ask-front.home-one-line .queue > .mac-gone:not([hidden])')).toMatch(/margin-top: var\(--home-ask-h\)/)
    expect(body('body.ask-front.home-one-line .queue > .mac-gone:not([hidden]) + .queue-footer')).toMatch(/margin-top: var\(--sp-2\)/)
  })
  it('shows the hidden head while its Priority panel is open, for pull request 3’s launcher (W79)', () => {
    expect(body('body.home-one-line .queue-head:has(> .priority-panel:not([hidden]))')).toMatch(/display: flex/)
    // drawn over the card (z-index 2) when the narrow head shows it
    expect(body('.priority-panel')).toMatch(/z-index: 30/)
  })
})

describe('the card’s parts (L13, L14, L17) and the lanes (L16)', () => {
  it('sizes the title from the type tokens', () => {
    expect(body('.ask-title')).toMatch(/font-size: var\(--fs-ask-title\)/)
    expect(body('.ask-title')).toMatch(/font-weight: 500/)
    expect(body('.ask-title.long')).toMatch(/font-size: var\(--fs-field\)/)
  })
  it('shows a tile’s rest and the ↵ only when asked', () => {
    expect(body('.nrow-card .opt-rest')).toMatch(/display: none/)
    expect(body('.nrow-card:has(.card-context[open]) .opt-rest')).toMatch(/display: inline/)
    expect(body('.opt-enter')).toMatch(/display: none/)
    expect(body('.opt-pill:focus-visible .opt-enter')).toMatch(/display: inline-grid/)
    expect(body('.opt-enter::before')).toMatch(/content: "↵"/)
  })
  it('puts the ↵ beside the answer’s key cap, at the tile’s foot, not on a third row of its own', () => {
    // a grid item placed by nothing goes to a new row under the name, centred across the name's column
    const enter = body('.opt-pill:focus-visible .opt-enter')
    expect(enter).toMatch(/position: absolute/)
    expect(enter).toMatch(/right: calc\(var\(--sp-3\) \+ 34px \+ var\(--sp-2\)\)/)
    expect(enter).toMatch(/bottom: var\(--sp-6px\)/)
    expect(body('.nrow-card-compose .opt-pill')).toMatch(/position: relative/)
    // the gap before the cap holds the ↵ (its width and 4 px clear of the name), so a long name never runs under it
    expect(enter).toMatch(/width: var\(--sp-4\)/)
    expect(body('.nrow-card-compose > .options > .option > .opt-pill')).toMatch(/column-gap: calc\(var\(--sp-2\) \+ var\(--sp-4\) \+ var\(--sp-1\)\)/)
    // a plan step's answers sit one level deeper, inside the row's answer block, and carry the same ↵
    expect(body('.nrow-card-compose > .row-answer > .options > .option > .opt-pill')).toMatch(/column-gap: calc\(var\(--sp-2\) \+ var\(--sp-4\) \+ var\(--sp-1\)\)/)
  })
  it('lays the answers out as the mockup does: two across, three across for three, one alone full width (L13)', () => {
    expect(body('.nrow-card-compose > .options')).toMatch(/display: grid/)
    expect(body('.nrow-card-compose > .options')).toMatch(/grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
    expect(body('.nrow-card-compose > .options:has(> .option ~ .option ~ .option):not(:has(> .option ~ .option ~ .option ~ .option))')).toMatch(/grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/)
    expect(body('.nrow-card-compose > .options:not(:has(> .option ~ .option))')).toMatch(/grid-template-columns: minmax\(0, 1fr\)/)
    expect(body('.nrow-card-compose > .options > :not(.option)')).toMatch(/grid-column: 1 \/ -1/)
  })
  it('makes the answers in a row one height, with a one-line name in the middle beside its cap (sketches 01, 02, 22)', () => {
    // the stacked layout's 4 px above a second answer would lower it in the row; the grid's gap spaces them here
    const option = body('.nrow-card-compose > .options > .option')
    expect(option).toMatch(/margin-top: 0/)
    expect(option).toMatch(/display: flex/)
    expect(option).toMatch(/flex-direction: column/)
    const tile = body('.nrow-card-compose > .options > .option > .opt-pill')
    expect(tile).toMatch(/flex: 1 0 auto/)
    expect(tile).toMatch(/align-content: center/)
    const plain = body('.nrow-card-compose > .options > .option > .opt-pill:not(:has(> .rec-tag))')
    expect(plain).toMatch(/grid-template-rows: auto;/)
    expect(plain).toMatch(/align-items: center/)
    expect(body('.nrow-card-compose > .options > .option > .opt-pill:not(:has(> .rec-tag))[data-shortcut]::after')).toMatch(/grid-row: 1;/)
    // later than the stacked layout's rule, which has the same weight
    expect(css.indexOf('.nrow-card-compose > .options > .option {')).toBeGreaterThan(css.indexOf('.nrow-card-compose) .option + .option'))
  })
  it('makes only the tiles one height when an answer has a detail: each answer takes two rows, the details the second', () => {
    const option = body('.nrow-card-compose > .options:has(> .option > .opt-detail) > .option')
    expect(option).toMatch(/display: grid/)
    expect(option).toMatch(/grid-row: span 2/)
    expect(option).toMatch(/grid-template-rows: subgrid/)
    // the detail's 4 px under its tile, across the grid's 8 px gap between the two rows
    expect(body('.nrow-card-compose > .options:has(> .option > .opt-detail) > .option > .opt-detail')).toMatch(/margin-top: calc\(var\(--sp-1\) - var\(--sp-2\)\)/)
    expect(body('.nrow-card-compose > .options')).toMatch(/gap: var\(--sp-2\)/)
  })
  it('opens More as a menu over the card and lets the answer area scroll, so the card’s fixed height clips nothing (L3, L14)', () => {
    expect(body('.ask-more')).toMatch(/position: relative/)
    const menu = body('.ask-more > .disposition-actions')
    expect(menu).toMatch(/position: absolute/)
    expect(menu).toMatch(/bottom: calc\(100% \+ var\(--sp-1\)\)/)
    expect(menu).toMatch(/background: var\(--app-surface\)/)
    // the list rises from More's button and stays on the card: never above the card's top, so never under the top bar,
    // whatever row 1's height (a calm Home that gains a short ask measures row 1 again, shorter than More's list); what
    // does not fit scrolls inside the list
    expect(menu).toMatch(/max-height: calc\(var\(--home-ask-h\) - var\(--sp-4\) - 30px - var\(--sp-1\)\)/)
    expect(menu).toMatch(/overflow-y: auto/)
    expect(menu).toMatch(/overscroll-behavior: contain/)
    expect(body('.nrow-card')).not.toMatch(/overflow: hidden/)
    expect(body('.nrow-card-compose')).toMatch(/min-height: 0/)
    expect(body('.nrow-card-compose')).toMatch(/overflow-y: auto/)
    expect(body('.nrow-card-compose')).not.toMatch(/flex: none/)
    // More's button reads as Details does (the mockup draws both as one kind of button)
    expect(body('.ask-foot > .ask-more > summary')).toMatch(/min-height: 30px/)
  })
  it('draws the foot under a hairline, and fades the next ask in', () => {
    expect(body('.ask-foot')).toMatch(/border-top: 1px solid var\(--app-border\)/)
    expect(body('.nrow-card.enter')).toMatch(/animation: ask-enter var\(--motion-base\) var\(--motion-ease-out\) 1/)
    expect(css).toMatch(/@keyframes ask-enter \{\s*from \{ opacity: 0; transform: translateY\(6px\); \}/)
  })
  it('draws calm Home’s “Nothing needs you” as one line inside the queue, not a panel', () => {
    expect(body('#needsYouList .calm-panel')).toMatch(/border: 0/)
    expect(body('#needsYouList .calm-panel')).toMatch(/background: none/)
    expect(body('#needsYouList .calm-panel')).toMatch(/text-align: start/)
    expect(body('#needsYouList > .calm-panel')).toBe('')
  })
  it('hides the lanes while anything waits, whatever Show hides (L16, W73)', () => {
    expect(body('body.home-waits #dashboard')).toMatch(/display: none/)
    expect(body('body.ask-front #dashboard')).toBe('')
  })
})
