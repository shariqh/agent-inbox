// Release 5, the live picture's drawing rules that only a browser shows wrong: room for a mark on the now line, the
// answered ask's line under a pill on a session page, the session log's columns and the two greys of a pill. jsdom
// lays nothing out, so these tests read the stylesheet's rules as text (ruling C106).
import { describe, expect, it } from 'vitest'
import { BAND_H, HOME_GAP, HOME_ROWS } from '../public/timeline.js'
import { readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

/** Each declaration in `list` is in the body of the last top-level rule for `selector`. */
function expectRule(selector: string, list: string[]): void {
  const body = rule(flat, selector)
  expect(body, `${selector} has no rule`).not.toBe('')
  for (const d of list) expect(body, selector).toContain(d)
}

/** The px number of `property` in the last top-level rule for `selector`. */
function pxOf(selector: string, property: string): number {
  const body = rule(flat, selector)
  const found = new RegExp(`(?:^|[;\\s])${property}:\\s*([\\d.]+)px;`).exec(body)
  expect(found, `${selector} sets no ${property} in px`).not.toBeNull()
  return Number(found![1])
}

const SP: Record<string, number> = Object.fromEntries([...rule(css, ':root').matchAll(/--sp-(\w+):\s*(\d+)px;/g)].map((m) => [m[1]!, Number(m[2])]))

describe('a mark on the now line (C106 item 3)', () => {
  it('gives the picture a room past the now line, reaching into the card padding, and keeps the plot where it was', () => {
    expectRule('.tl', ['--tl-room: var(--sp-2);', 'margin-right: calc(-1 * var(--tl-room));'])
    // the widest mark is 15 px and keeps its centre on its time, so half of it lies past the now line
    expect(SP['2']).toBeGreaterThanOrEqual(15 / 2)
    expect(pxOf('.tl-mark', 'width')).toBe(15)
    // both cards have 22 px of side padding, more than the room
    expect(rule(flat, '.tl-card')).toContain('padding: var(--sp-4) var(--sp-22px) var(--sp-14px);')
    expect(rule(flat, '.sp-lane')).toContain('padding: var(--sp-4) var(--sp-22px) var(--sp-14px);')
    expectRule('.tl-row', ['grid-template-columns: var(--tl-name-w) minmax(0, 1fr) var(--tl-room);'])
    expectRule('.tl-axis', ['grid-template-columns: var(--tl-name-w) minmax(0, 1fr) var(--tl-room);'])
    expectRule('.tl-grid', ['right: var(--tl-room);'])
    expectRule('.tl-now', ['right: var(--tl-room);'])
  })

  it('says now in bold ink under the now line, its right edge on the line, inside the picture\'s box', () => {
    // the sketch: "now" 11.5 / 600 under the axis; 11.5 px is the ticks' --fs-count. Centred on the line, as the
    // sketch has it, half the word (about 11 px) would pass the 8 px room and spill past the picture
    expect(rule(flat, '.tl-ticks .tl-tick-now')).toBe('color: var(--app-text); font-weight: 600; transform: translateX(-100%);')
    expectRule('.tl-ticks', ['position: relative;', 'grid-column: 2;', 'height: 16px;', 'font-size: var(--fs-count);'])
    expectRule('.tl-ticks span', ['position: absolute;', 'top: 0;', 'white-space: nowrap;'])
    // the ticks end where the now line stands: both are the room short of the picture's right edge
    expectRule('.tl-axis', ['grid-template-columns: var(--tl-name-w) minmax(0, 1fr) var(--tl-room);'])
    expectRule('.tl-now', ['right: var(--tl-room);'])
  })

  it('places a mark in the plot column of its row, so the track holds only what the readbacks measure', () => {
    // both lines named: an absolute box's auto end line is its grid's padding edge, past the room
    expectRule('.tl-mark', ['position: absolute;', 'grid-column: 2 / 3;', 'grid-row: 1 / 2;'])
    expectRule('.tl-mark-words', ['position: absolute;', 'grid-column: 2 / 3;', 'grid-row: 1 / 2;'])
    expect(css).not.toMatch(/\.tl-track:has\(\.tl-mark/)
  })
})

describe("the answered ask's line and words (proof findings A and B)", () => {
  it('draws the words beside the line, above it in the gap, never on its 1 px box', () => {
    expectRule('.tl-mark-words', ['top: 4px;', 'margin-left: var(--sp-2);'])
    expect(pxOf('.tl-mark[data-mark="answer"]', 'top') - 13).toBe(4)
    expect(rule(flat, '.tl-mark:hover .tl-mark-words')).toBe('')
    expectRule('.tl-mark:hover + .tl-mark-words, .tl-mark-words:hover', ['color: var(--app-muted);'])
  })

  it('keeps a line under a pill inside its taller track and clear of the pill, on Agents and on a session page', () => {
    // a dot is 7 px, centred on the 1 px line: 3 px above it, 4 px down from its top
    const reach = (top: number) => ({ above: top - 3, below: top + 4 })
    const agents = reach(pxOf('.tl-mark[data-mark="answer"][data-place="under"]', 'top'))
    const agentsTrack = pxOf('.tl-track:has(.tl-rail), .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track', 'height')
    expect(agents.below).toBeLessThanOrEqual(agentsTrack)
    expect(agents.above).toBeGreaterThanOrEqual(pxOf('.tl-pill', 'top') + pxOf('.tl-pill', 'height'))
    const session = reach(pxOf('.tl[data-view="session"] .tl-mark[data-mark="answer"][data-place="under"]', 'top'))
    const sessionTrack = pxOf('.tl[data-view="session"] .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track', 'height')
    expect(session.below).toBeLessThanOrEqual(sessionTrack)
    expect(session.above).toBeGreaterThanOrEqual(pxOf('.tl[data-view="session"] .tl-pill', 'top') + pxOf('.tl-pill', 'height'))
    // design: a lane with an answer under its pill is 6 px taller than a plain one, as one with a rail is, on Agents
    expect(agentsTrack - pxOf('.tl-track', 'height')).toBe(6)
  })

  it('draws the session lane as the Agents lane moved up 2 px, so an answer under the pill meets an open ask\'s rail by 1 px (PQ-4)', () => {
    const SESSION = '.tl[data-view="session"]'
    const agents = {
      pill: pxOf('.tl-pill', 'top'),
      rail: pxOf('.tl-rail', 'top'),
      line: pxOf('.tl-mark[data-mark="answer"][data-place="under"]', 'top'),
      railTrack: pxOf('.tl-track:has(.tl-rail), .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track', 'height'),
    }
    const session = {
      pill: pxOf(`${SESSION} .tl-pill`, 'top'),
      rail: pxOf(`${SESSION} .tl-rail`, 'top'),
      line: pxOf(`${SESSION} .tl-mark[data-mark="answer"][data-place="under"]`, 'top'),
      railTrack: pxOf(`${SESSION} .tl-track:has(.tl-rail)`, 'height'),
      answerTrack: pxOf(`${SESSION} .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track`, 'height'),
    }
    expect(session.pill).toBe(3)
    expect(session.rail).toBe(29)
    expect(session.line).toBe(33)
    expect(session.railTrack).toBe(36)
    expect(session.answerTrack).toBe(38)
    // each position is the Agents one less 2 px, and a track that holds an answer under its pill is 2 px shorter too
    expect(agents.pill - session.pill).toBe(2)
    expect(agents.rail - session.rail).toBe(2)
    expect(agents.line - session.line).toBe(2)
    expect(agents.railTrack - session.answerTrack).toBe(2)
    // the dots of the line (3 px above it) meet the rail (2 px high) by 1 px, as on Agents, and do not lie across it
    const meets = (rail: number, line: number) => rail + 2 - (line - 3)
    expect(meets(agents.rail, agents.line)).toBe(1)
    expect(meets(session.rail, session.line)).toBe(1)
  })

  it('gives a session track with a rail and an answer under its pill the taller height, as the later and more specific rule', () => {
    const SESSION = '.tl[data-view="session"]'
    const railRule = `${SESSION} .tl-track:has(.tl-rail)`
    const answerRule = `${SESSION} .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track`
    // an :has argument counts in its selector's weight, so the parts that name a class or an attribute are counted
    const weight = (selector: string) => (selector.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []).length
    expect(weight(answerRule)).toBeGreaterThan(weight(railRule))
    expect(flat.lastIndexOf(answerRule)).toBeGreaterThan(flat.lastIndexOf(railRule))
    expect(pxOf(answerRule, 'height')).toBeGreaterThan(pxOf(railRule, 'height'))
  })
})

describe("the session lane's log (proof finding C)", () => {
  it('sizes the time and length columns to their longest value across the rows, and lets the label give way', () => {
    expectRule('.tl-log', ['display: grid;', 'grid-template-columns: 18px minmax(0, 1fr) auto auto;', 'column-gap: var(--sp-2);'])
    expectRule('.tl-log-row', ['grid-column: 1 / -1;', 'grid-template-columns: subgrid;'])
    expect(rule(flat, '.tl-log-row')).not.toMatch(/44px/)
    expectRule('.tl-log-label', ['min-width: 0;', 'overflow: hidden;', 'text-overflow: ellipsis;', 'white-space: nowrap;'])
    expectRule('.tl-log-time, .tl-log-length', ['font-variant-numeric: tabular-nums;', 'white-space: nowrap;'])
  })
})

describe("a pill's two greys come from the family (proof finding D)", () => {
  it("draws the quiet tail's edge and the helpers divider in the edge token, mixed with nothing", () => {
    expectRule('.tl-tail', ['box-shadow: inset 0 0 0 1px var(--app-edge);'])
    expectRule('.tl-legend [data-key="quiet"]::before', ['box-shadow: inset 0 0 0 1px var(--app-edge);'])
    expectRule('.tl-helpers', ['border-left: 1px solid var(--app-edge);'])
    expect(css).not.toMatch(/--tl-tail-edge/)
  })
})

describe('a bar never draws past the now line', () => {
  it('drops the padding of a bar narrower than it, so the bar is as wide as its time, and hides its helpers', () => {
    // timeline.js marks a pill narrower than 20 px: the pill's 12 px left and 8 px right padding
    expectRule('.tl-pill', ['padding: 0 var(--sp-2) 0 var(--sp-3);'])
    expect(SP['3']! + SP['2']!).toBe(20)
    expect(readRepo('public/timeline.js')).toContain('const PILL_PAD = 20')
    expectRule('.tl-pill[data-narrow]', ['padding: 0;'])
    expectRule('.tl-pill[data-narrow] > .tl-helpers', ['display: none;'])
  })
})

describe('words drawn in the plot', () => {
  const WORDS = '.tl-live, .tl-wait, .tl-mark-words'
  it('gives the live line, the waiting line and the answers\' words one rule: the surface behind the letters, above the lines', () => {
    // both hosts stand the picture on the same surface, so one colour serves Agents and a session page
    expect(rule(flat, '.tl-card')).toContain('background: var(--app-surface);')
    expect(rule(flat, '.sp-lane')).toContain('background: var(--app-surface);')
    expectRule(WORDS, ['background: var(--app-surface);', 'box-shadow: -4px 0 0 var(--app-surface), 4px 0 0 var(--app-surface);', 'z-index: 2;'])
    // the picture is its own stack: the words rise over the grid, hatching and marks, never over the sticky header,
    // and the hover card lives on the body above it
    expectRule('.tl', ['isolation: isolate;'])
    expect(Number(/z-index:\s*(\d+);/.exec(rule(flat, '.tl-hover'))?.[1])).toBeGreaterThan(2)
  })

  it('hugs the letters of the live and waiting lines, and lets them rise over the grid that is drawn before them', () => {
    expectRule('.tl-live, .tl-wait', ['position: relative;', 'justify-self: start;', 'max-width: 100%;'])
    // an answer's words keep their place: 13 px above the line, 8 px after its start
    expectRule('.tl-mark-words', ['position: absolute;', 'top: 4px;', 'margin-left: var(--sp-2);'])
  })
})

describe("a lane's caption sits with its own lane", () => {
  /** A length the stylesheet writes as px, a spacing step, or a step times -1, in px; 0 when it is not set. */
  const lengthOf = (selector: string, property: string): number => {
    const found = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(rule(flat, selector))
    if (!found) return 0
    const value = found[1]!.trim()
    const step = /^(calc\(-1 \* )?var\(--sp-(\w+)\)\)?$/.exec(value)
    if (step) return (step[1] ? -1 : 1) * SP[step[2]!]!
    const px = /^(-?[\d.]+)px$/.exec(value)
    expect(px, `${selector} ${property}: ${value}`).not.toBeNull()
    return Number(px![1])
  }
  const CAPTION = '.tl-live, .tl-wait'
  const UNDER = '.tl-row:has(> .tl-mark[data-place="under"]) > :is(.tl-live, .tl-wait)'
  const SESSION = '.tl[data-view="session"]'
  const TALL = '.tl-track:has(.tl-rail), .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track'
  // the caption's line box: its top under the track, the room its lane keeps under it
  const box = (track: number, answerUnder: boolean, own?: string) => {
    const top = track + (own && rule(flat, own) ? lengthOf(own, 'margin-top') : answerUnder && rule(flat, UNDER) ? lengthOf(UNDER, 'margin-top') : lengthOf(CAPTION, 'margin-top'))
    const bottom = top + pxOf(CAPTION, 'height')
    return { top, bottom, end: bottom + lengthOf(CAPTION, 'margin-bottom') }
  }
  const pillBottom = pxOf('.tl-pill', 'top') + pxOf('.tl-pill', 'height')
  // a pink line's lowest point is its start dot: centred on the 2 px line, so it reaches half its size under the line's middle
  const railBottom = (selector: string) => pxOf(selector, 'top') + pxOf('.tl-rail', 'height') / 2 + pxOf('.tl-rail::before', 'height') / 2
  const dotsBottom = (selector: string) => pxOf(selector, 'top') + 4

  it('puts each caption at most 4 px under the lowest thing of its lane and at least 10 px over the next lane\'s bar', () => {
    const cases = [
      { name: 'live line under a bar', track: pxOf('.tl-track', 'height'), lowest: pillBottom, under: false },
      { name: 'waiting line under a pink line', track: pxOf(TALL, 'height'), lowest: railBottom('.tl-rail'), under: false },
      { name: 'caption under an answer under the bar', track: pxOf(TALL, 'height'), lowest: dotsBottom('.tl-mark[data-mark="answer"][data-place="under"]'), under: true },
    ]
    for (const c of cases) {
      const b = box(c.track, c.under)
      expect(b.top - c.lowest, c.name).toBeGreaterThanOrEqual(0)
      expect(b.top - c.lowest, c.name).toBeLessThanOrEqual(4)
      expect(b.end + pxOf('.tl-pill', 'top') - b.bottom, c.name).toBeGreaterThanOrEqual(10)
    }
  })

  it("puts a session lane's waiting line at most 4 px under its pink line or answer, and at least 6 px over the axis words", () => {
    const cases = [
      { name: 'under the pink line', track: pxOf(`${SESSION} .tl-track:has(.tl-rail)`, 'height'), lowest: railBottom(`${SESSION} .tl-rail`), under: false, own: `${SESSION} .tl-row:not(:has(> .tl-mark[data-place="under"])) > .tl-wait` },
      { name: 'under an answer under the bar', track: pxOf(`${SESSION} .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track`, 'height'), lowest: dotsBottom(`${SESSION} .tl-mark[data-mark="answer"][data-place="under"]`), under: true },
    ]
    for (const c of cases) {
      const b = box(c.track, c.under, c.own)
      expect(b.top - c.lowest, c.name).toBeGreaterThanOrEqual(0)
      expect(b.top - c.lowest, c.name).toBeLessThanOrEqual(4)
      // the axis follows the last row with no gap; its words' box starts at its top
      expect(b.end - b.bottom, c.name).toBeGreaterThanOrEqual(6)
    }
  })
})

describe('a mark on the now line is drawn over it', () => {
  it('lifts the marks over the now line, which comes later in the picture, and keeps the words over the marks', () => {
    const z = (selector: string) => Number(/(?:^|[;\s])z-index:\s*(-?\d+);/.exec(rule(flat, selector))?.[1] ?? 0)
    expectRule('.tl-mark', ['z-index: 1;'])
    expect(z('.tl-mark')).toBeGreaterThan(z('.tl-now'))
    expect(z('.tl-live, .tl-wait, .tl-mark-words')).toBeGreaterThan(z('.tl-mark'))
  })
})

describe('Home\u2019s timeline sits under the ask and the queue (spec 4.1)', () => {
  it('is as wide as the card, the gap and the queue (1048 px), centred, and 760 px in the one-line form', () => {
    const token = (name: string) => Number(new RegExp(`${name}:\\s*(\\d+)px;`).exec(rule(css, ':root'))?.[1])
    expect(token('--ask-w') + token('--home-gap') + token('--queue-w')).toBe(1048)
    expectRule('.home-timeline', ['max-width: calc(var(--ask-w) + var(--home-gap) + var(--queue-w));', 'margin: var(--sp-6) auto 0;'])
    expectRule('body.home-one-line .home-timeline', ['max-width: 760px;', 'margin-top: var(--sp-3);'])
  })
})

describe('Home keeps the room past the now line inside the timeline\u2019s own box', () => {
  it('has no negative right margin on Home, so the box ends where the section does and the now line sits the room inside it', () => {
    // Home\u2019s section has no padding to hold the room, so the picture\u2019s negative margin would spill it 8 px past the section
    expectRule('.tl[data-view="home"]', ['margin-right: 0;'])
    // Agents and a session page keep the negative margin in their card\u2019s padding
    expectRule('.tl', ['margin-right: calc(-1 * var(--tl-room));'])
    expect(rule(flat, '.home-timeline')).not.toMatch(/padding/)
    // the room is still the row\u2019s last column and the now line\u2019s offset, so a mark on now draws whole inside the box
    expectRule('.tl-row', ['grid-template-columns: var(--tl-name-w) minmax(0, 1fr) var(--tl-room);'])
    expectRule('.tl-now', ['right: var(--tl-room);'])
    expectRule('.tl-grid', ['right: var(--tl-room);'])
    // nothing but the home view\u2019s rule removes the margin
    const removing = [...flat.matchAll(/([^{}]+)\{([^{}]*margin-right:\s*0;[^{}]*)\}/g)].map((m) => m[1]!.trim().replace(/\s+/g, ' ')).filter((head) => /\.tl\b(?!-)/.test(head))
    expect(removing).toEqual(['.tl[data-view="home"]'])
  })
})

describe('the one-line form names its sessions (spec 4.2)', () => {
  it('draws the name in ink2 at the line\u2019s 13 px, at most 88 px wide with an ellipsis, and puts the quiet count at the far right', () => {
    expectRule('.ht-name', ['max-width: 88px;', 'color: var(--app-muted);', 'text-overflow: ellipsis;', 'overflow: hidden;'])
    expectRule('.ht-quiet', ['margin-left: auto;'])
    expectRule('.ht-line', ['font-size: var(--fs-meta);'])
  })
})

describe('the 24-hour bars in dark (spec 5)', () => {
  it('are a 72% mix of the project\u2019s colour with the page, the current hour at full', () => {
    expectRule(':root[data-theme="dark"] .hb-block', ['background: color-mix(in srgb, var(--slot, var(--app-p-stone)) 72%, var(--app-bg));'])
    expectRule(':root[data-theme="dark"] .hb-col:last-child .hb-block', ['background: var(--slot, var(--app-p-stone));'])
  })
})

// Home's stage is arithmetic on HOME_ROWS, BAND_H and HOME_GAP and never measures the drawn box, so each height the CSS
// draws is pinned to the number the arithmetic counts; a rule that drifts would make Home scroll with the rest green.
describe('Home\u2019s drawn heights are the heights the stage counts (H2, H3, H4)', () => {
  /** A length in px: `Npx`, a `--sp-` step, `calc(-1 * X)` or `calc(A - B)`. */
  const px = (value: string): number => {
    const text = value.replace(/var\(--sp-(\w+)\)/g, (_, name: string) => `${SP[name]}px`).trim()
    const times = /^calc\(\s*-1\s*\*\s*([\d.]+)px\s*\)$/.exec(text)
    if (times) return -Number(times[1])
    const sum = /^calc\(\s*([\d.]+)px\s*([-+])\s*([\d.]+)px\s*\)$/.exec(text)
    if (sum) return sum[2] === '-' ? Number(sum[1]) - Number(sum[3]) : Number(sum[1]) + Number(sum[3])
    const plain = /^(-?[\d.]+)px$/.exec(text)
    if (!plain) throw new Error(`not a length in px: ${value}`)
    return Number(plain[1])
  }
  const decl = (selector: string, property: string): string => {
    const found = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(rule(flat, selector))
    expect(found, `${selector} sets no ${property}`).not.toBeNull()
    return found![1]!.trim()
  }
  const len = (selector: string, property: string) => px(decl(selector, property))
  const FULL = '.tl[data-view="home"] .tl-row > .tl-track'
  const FULL_TALL = '.tl[data-view="home"] .tl-row[data-tall="true"] > .tl-track'
  const TIGHT = '.home-timeline[data-stage="tight"] .tl-row > .tl-track'
  const TIGHT_TALL = '.home-timeline[data-stage="tight"] .tl-row[data-tall="true"] > .tl-track'

  it('draws a lane 26 px (32 tall) in Full and 24 px (30 tall) in Tight', () => {
    expect([len(FULL, 'height'), len(FULL_TALL, 'height')]).toEqual([HOME_ROWS.full, HOME_ROWS.full + HOME_ROWS.tall])
    expect([len(TIGHT, 'height'), len(TIGHT_TALL, 'height')]).toEqual([HOME_ROWS.tight, HOME_ROWS.tight + HOME_ROWS.tall])
    // the name's line never makes the row taller than its track
    expect(len('.tl[data-view="home"] .tl-who', 'line-height')).toBeLessThanOrEqual(HOME_ROWS.full)
    expect(len('.home-timeline[data-stage="tight"] .tl-who', 'line-height')).toBeLessThanOrEqual(HOME_ROWS.tight)
  })

  it('draws the head as its own height plus the picture\u2019s margin: 28 + 8 in Full, 24 + 6 in Tight', () => {
    expect(len('.tl-head', 'min-height') + len('.tl', 'margin-top')).toBe(HOME_ROWS.head)
    expect(len('.home-timeline[data-stage="tight"] .tl-head', 'min-height') + len('.home-timeline[data-stage="tight"] .tl', 'margin-top')).toBe(HOME_ROWS.headTight)
  })

  it('draws the axis 20 px, the live line 20 px at most (also under an answer drawn under the bar), and the empty line 26', () => {
    expect(len('.tl[data-view="home"] .tl-axis', 'min-height')).toBe(HOME_ROWS.axis)
    expect(len('.tl-ticks', 'height')).toBeLessThanOrEqual(HOME_ROWS.axis)
    const box = len('.tl-live, .tl-wait', 'height')
    expect(box + len('.tl-live, .tl-wait', 'margin-top') + len('.tl-live, .tl-wait', 'margin-bottom')).toBeLessThanOrEqual(HOME_ROWS.live)
    // under an answer drawn under the bar the line starts 1 px up (-1px, the shared rule) and its own bottom margin is the home rule's
    const under = 'tl-row:has(> .tl-mark[data-place="under"]) > .tl-live'
    expect(len('.tl-row:has(> .tl-mark[data-place="under"]) > :is(.tl-live, .tl-wait)', 'margin-top')).toBe(-1)
    expect(box - 1 + len(`.tl[data-view="home"] .${under}`, 'margin-bottom')).toBeLessThanOrEqual(HOME_ROWS.live)
    expect(len('.tl-empty', 'line-height')).toBe(HOME_ROWS.empty)
  })

  it('draws the band 74 px: its margin, a 40 px row, a 16 px row and the gap between', () => {
    const rows = decl('.ht-band', 'grid-template-rows').split(/\s+/).map(px)
    expect(rows).toEqual([40, 16])
    expect(len('.ht-band', 'margin-top') + rows[0]! + len('.ht-band', 'row-gap') + rows[1]!).toBe(BAND_H)
    expect(len('.hb-cols', 'height')).toBe(rows[0])
  })

  it('draws the one line 24 px, 36 in the narrow form (24, a rule and the padding above it), and the gaps above the box 32 and 12', () => {
    expect(len('.ht-line', 'height')).toBe(HOME_ROWS.line)
    const narrow = 'body.home-one-line .ht-line'
    expect(decl(narrow, 'box-sizing')).toBe('content-box')
    const rule1 = /^(\d+)px\b/.exec(decl(narrow, 'border-top'))
    expect(len('.ht-line', 'height') + len(narrow, 'padding-top') + Number(rule1![1])).toBe(HOME_ROWS.lineNarrow)
    expect(px(decl('.home-timeline', 'margin').split(/\s+/)[0]!)).toBe(HOME_GAP.wide)
    expect(len('body.home-one-line .home-timeline', 'margin-top')).toBe(HOME_GAP.narrow)
  })
})

describe('Home\u2019s title (spec 4.1)', () => {
  it('is ink2 at weight 500 on Home, where Agents keeps ink at 600', () => {
    expectRule('.home-timeline .tl-head h3', ['color: var(--app-muted);', 'font-weight: 500;'])
    expectRule('.tl-head h3', ['color: var(--app-text);', 'font-weight: 600;'])
  })
})
