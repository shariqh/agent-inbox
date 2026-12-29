// The ink check: amber and agent teal leave the app, pink means only "needs you", red only a real
// failure, and everything else is an ink step. jsdom never resolves var() and never matches @media,
// so these tests read the rules of public/style.css as text, through the reader in look-css.ts.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allRules, blockBody, collapse, lookBlocks, readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)
const S = ':is(.plan-seg, .pl-bar > i, .sc-bar > span)'

/** Each public/*.css, *.js and *.html file's name and raw text, comments included. */
const publicText = (): [string, string][] => readdirSync(join(import.meta.dirname, '..', 'public'))
  .filter((name) => /\.(?:css|js|html)$/.test(name))
  .map((name) => [name, readRepo(`public/${name}`)])

describe('amber out (S11)', () => {
  it('reads no amber or plan name in public/', () => {
    expect(publicText().filter(([, text]) => /--app-(?:warning|plan)(?![\w-])/.test(text)).map(([name]) => name)).toEqual([])
  })
  it.each([
    [':is(.sc, .qt-row).tone-working', '--sc-tone: var(--app-text);'],
    [':is(.sc, .qt-row).tone-parked, :is(.sc, .qt-row).tone-terminal', '--sc-tone: var(--app-text-soft);'],
    ['.sp-state.tone-working', '--sp-tone: var(--app-text);'],
    ['.sp-state.tone-parked, .sp-state.tone-terminal', '--sp-tone: var(--app-text-soft);'],
    ['.sessions-indicator[data-tone="fresh"] .si-dot', 'background: var(--app-text);'],
    ['.sessions-indicator[data-tone="aging"] .si-dot', 'background: var(--app-text-soft);'],
    ['.si-older', 'color: var(--app-muted);'],
    ['.ag-doing', 'color: var(--app-text);'],
    ['.ag-meta', 'color: var(--app-text-soft);'],
    ['.strip-rest', 'color: var(--app-text-soft);'],
    ['.ag .ask-mark', 'color: var(--app-text);'],
    ['#agentsLead', 'color: var(--app-muted);'],
    ['.ma-tone-amber', '--ma-tone: var(--app-muted);'],
    ['.ms-message', 'color: var(--app-text);'],
    ['.chats-error', 'color: var(--app-text);'],
    ['.find-row-problem', 'color: var(--app-danger);'],
    ['.chip-warm', 'background: var(--app-raise); color: var(--app-text);'],
    ['.row-recovery', 'border-left: 2px solid var(--app-edge);'],
  ])('%s takes %s', (selector, declaration) => {
    expect(rule(flat, selector)).toContain(declaration)
  })
})

describe('agent teal out (S12)', () => {
  it('reads no agent name in public/', () => {
    expect(publicText().filter(([, text]) => /--app-agent(?![\w-])/.test(text)).map(([name]) => name)).toEqual([])
  })
  it.each(['.chip.chats-live', '.find-live'])('%s is ink words on a raise pill', (selector) => {
    expect(rule(flat, selector)).toMatch(/background: var\(--app-raise\);[^}]*color: var\(--app-text\);/)
  })
  it('puts a 6 px ink dot before each Live word', () => {
    const dot = rule(flat, '.chip.chats-live::before, .find-live::before')
    for (const d of ['width: var(--sp-6px);', 'height: var(--sp-6px);', 'border-radius: 50%;', 'background: currentColor;']) expect(dot).toContain(d)
  })
  it('draws both "now" marks of the ribbon with the hatch', () => {
    expect(rule(flat, '.dash-ribbon-key.now')).toContain('background: var(--app-hatch);')
    expect(rule(flat, '.dash-ribbon-bar.live::after')).toContain('background: var(--app-hatch);')
  })
  it('draws "Started here" as a raise chip with no edge', () => {
    expect(rule(flat, '.sc-here')).toMatch(/border: 1px solid transparent;[^}]*background: var\(--app-raise\);/)
  })
})

describe('the colour-moves list (P15)', () => {
  it('lists every amber, teal and green move once, with its meaning and what it reads now', () => {
    const declared = lookBlocks(css).light
    const text = readRepo('design/one-at-a-time/release-1-colour-moves.md')
    const rows = text.slice(0, text.indexOf('\n## look/1-green')).split('\n').filter((line) => /^\| \d+ \|/.test(line))
    expect(rows).toHaveLength(45)
    expect(new Set(rows.map((row) => row.split('|')[1]!.trim())).size).toBe(45)
    for (const row of rows) {
      const [, , selector, meaning, was, now] = row.split('|').map((cell) => cell.trim())
      expect(selector, row).toMatch(/^`[^`]+`$/)
      expect(meaning, row).not.toBe('')
      expect(['amber', 'teal', 'green'], row).toContain(was)
      const names = [...now!.matchAll(/var\(--(app-[a-z0-9-]+)\)/g)].map((m) => `--${m[1]}`)
      expect(now!.startsWith('deleted') || names.length > 0, row).toBe(true)
      for (const name of names) expect(Object.keys(declared), row).toContain(name)
    }
  })
})

describe('counts and needs-you marks (S13, S14, M33)', () => {
  it.each(['.queue-count', '.sp-approval-count', '.sp-asks-count', '.plan-section-count'])('%s is a flat pink-mark pill', (selector) => {
    const body = rule(flat, selector)
    expect(body).toMatch(/background: var\(--app-accent-mark\);/)
    expect(body).toMatch(/color: var\(--app-on-mark\);/)
    expect(body).not.toMatch(/shine|box-shadow/)
  })
  it('draws the Home count as the rail badge', () => {
    const body = rule(flat, '.tab[data-tab="dashboard"] .tab-count')
    // the shine is its own background-image: a two-layer background shorthand computes a second image layer of
    // `none`, which the proof tool reads as an image it cannot measure the figure over
    expect(body).toContain('background: var(--app-accent-mark); background-image: var(--app-badge-shine);')
    expect(body).toContain('color: var(--app-on-mark);')
    expect(body).toContain('box-shadow: var(--app-badge-shadow);')
  })
  it.each(['.tab-count'])('%s is a grey count pill', (selector) => {
    expect(rule(flat, selector)).toMatch(/background: var\(--app-count\);/)
    expect(rule(flat, selector)).toMatch(/color: var\(--app-muted\);/)
  })
  it('draws a mark\'s count in ink2 with no fill, and never escalated (R7)', () => {
    expect(rule(flat, '.rail-badge')).toMatch(/background: none;[^}]*color: var\(--app-muted\);/)
    expect(css).not.toMatch(/\.rail-badge\.escalated/)
  })
  it.each(['.chip-hot', '.chip-blocked', '.sc-asking'])('%s is a soft pink pill with ink words', (selector) => {
    expect(rule(flat, selector)).toMatch(/background: var\(--app-accent-soft\);/)
    expect(rule(flat, selector)).toMatch(/color: var\(--app-text\);/)
    expect(rule(flat, selector)).not.toMatch(/--app-(?:danger|attention)/)
  })
  // An answered row's "hot" chip is the agent's overdue follow-up (agentFollowupChip), not the person's turn.
  it('draws the follow-up due on an answered row as a raise pill, not pink', () => {
    expect(rule(flat, '.nrow.answered .chip-hot')).toBe('background: var(--app-raise);')
    expect(flat.indexOf('.nrow.answered .chip-hot {')).toBeGreaterThan(flat.indexOf('.chip-hot {'))
  })
  it('gives the waiting segment the pink mark and the others segment the to-do look', () => {
    expect(rule(flat, `${S}[data-state="needs"]`)).toContain('var(--app-accent-mark)')
    expect(rule(flat, `${S}:is([data-state="todo"], [data-state="others"])`)).toBe('border: 1.5px solid var(--app-edge);')
    expect(rule(flat, `${S}[data-state="others"]`)).toBe('')
  })
})

describe('red for failures only, and the unread dot (S13, M29)', () => {
  it('draws a blocked row with ink words and no tint', () => {
    expect(rule(flat, '.board-table tr:has(.blocked) .row-label')).toBe('color: var(--app-text); font-weight: 600;')
    expect(allRules(css).some((r) => r.selector === '.board-table tr:has(.blocked) td')).toBe(false)
    expect(rule(flat, '.board-table.matrix tr.needs-answer td')).toBe('background: transparent;')
  })
  it('edges the Answer button in grey', () => {
    expect(rule(flat, '.answer-btn')).toContain('border: 1px solid var(--app-edge);')
  })
})

describe('chosen states and links in ink (K11, S16)', () => {
  // T11: the strip's "asking you" mark
  const SOFT = ['.nrow-owner.owner-decision', '.chip-hot', '.chip-blocked', '.sc-asking', '.step-mark[data-state="needs"]', '.ag .ask-mark']
  it('fills only the needs-you pills with the soft pink', () => {
    const readers = allRules(css).filter((r) => r.selector !== ':root' && r.selector !== ':root[data-theme="dark"]' && /var\(--app-accent-soft\)/.test(r.body)).map((r) => r.selector)
    expect(readers.filter((selector) => !SOFT.includes(selector))).toEqual([])
  })
  it.each(['.header-toggle.active', '.sp-option.rec'])('%s is ink words on the inset fill', (selector) => {
    expect(rule(flat, selector)).toMatch(/background: var\(--app-inset\);[^}]*color: var\(--app-text\);/)
  })
  it('marks the current Settings entry with the rail\'s current lift in ink (P15)', () => {
    expect(rule(flat, '.settings-tab[aria-current="true"]')).toBe('background: var(--app-rail-current); box-shadow: var(--app-rail-current-shadow); color: var(--app-text); font-weight: 500;')
  })
  it('underlines the Settings links in ink, and Remove is red', () => {
    expect(rule(flat, '.settings-link, .connect-settings button.connect-link')).toMatch(/color: var\(--app-link\);[^}]*text-decoration: underline;/)
    expect(rule(flat, '.runtimes-actions .runtimes-remove-btn')).toContain('color: var(--app-danger);')
  })
  it('draws every other native checkbox, radio and progress bar in ink', () => {
    expect(rule(flat, ':where(input[type="checkbox"], input[type="radio"], progress)')).toBe('accent-color: var(--app-text);')
  })
})

describe('focus and links (S15, S16)', () => {
  const focusRules = () => allRules(css).filter((r) => /:focus/.test(r.selector.replace(/:not\(:focus(?:-visible)?\)/g, '')))
  it('draws every focus outline as the 2 px ink ring', () => {
    const odd = focusRules().filter((r) => /(?:^|[;\s])outline:/.test(r.body) && !/outline:\s*(?:none|0)\s*;/.test(r.body) && !/outline:\s*2px solid var\(--app-focus\);/.test(r.body))
    expect(odd.map((r) => r.selector)).toEqual([])
  })
  it('changes no border colour to show focus', () => {
    expect(focusRules().filter((r) => /border-color:\s*var\(--app-focus\)/.test(r.body)).map((r) => r.selector)).toEqual([])
  })
  it('rings the search and Find fields and every native control', () => {
    expect(rule(flat, '.floating-search:focus-within')).toMatch(/outline: 2px solid var\(--app-focus\);\s*outline-offset: 1px;/)
    expect(rule(flat, '.find-field:focus-within')).toMatch(/outline: 2px solid var\(--app-focus\);/)
    expect(rule(flat, ':where(input, select, textarea, summary):where(:focus-visible)')).toBe('outline: 2px solid var(--app-focus); outline-offset: 2px;')
  })
  it('rings a Plan flow step only when nothing inside it shows its own ring, so a tabbed-to button has one ring', () => {
    expect(allRules(css).filter((r) => r.selector === '.mission-node:focus-within')).toEqual([])
    expect(rule(flat, '.mission-node:focus-within:not(:has(:focus-visible))')).toBe('outline: 2px solid var(--app-focus); outline-offset: 2px;')
  })
  it.each(['.file-link', '.structured-link'])('%s is an ink link with an underline', (selector) => {
    expect(rule(flat, selector)).toMatch(/color: var\(--app-link\);/)
    expect(rule(flat, selector)).toMatch(/text-decoration: underline/)
  })
})

describe('the Settings switch and selection (S17, S18)', () => {
  const sw = '.settings-switch-row > input[type="checkbox"]'
  it('draws the toggle as a 40 by 24 switch, off: a grey ring and knob', () => {
    const body = rule(flat, sw)
    for (const d of ['appearance: none;', 'width: 40px;', 'height: 24px;', 'border-radius: var(--radius-control);', 'box-shadow: inset 0 0 0 1.5px var(--app-edge);', 'background: radial-gradient(circle at 12px 12px, var(--app-edge) 8px, transparent 8.5px);']) expect(body).toContain(d)
  })
  it('fills the switch with primary and moves the knob 16 px when on', () => {
    expect(rule(flat, `${sw}:checked`)).toBe('background: radial-gradient(circle at 28px 12px, var(--app-on-primary) 8px, transparent 8.5px), var(--app-primary); box-shadow: none;')
  })
  it('goes back to the native checkbox in forced colours, which paint the drawn switch as none', () => {
    expect(rule(blockBody(css, '@media (forced-colors: active)'), sw)).toBe('appearance: auto; width: 18px; height: 18px;')
  })
  it('rings the switch on focus', () => {
    expect(rule(flat, `${sw}:focus-visible`)).toContain('outline: 2px solid var(--app-focus);')
  })
  it('draws the knob in the background and no pseudo-element on a checkbox', () => {
    expect(allRules(css).filter((r) => /input\[type="checkbox"\][^,]*::(?:before|after)/.test(r.selector))).toEqual([])
  })
  it('selects text in a grey', () => {
    expect(rule(flat, '::selection')).toBe('background: color-mix(in srgb, var(--app-text) 22%, transparent);')
  })
})

describe('dimmed words as grey steps (S19)', () => {
  const ink2 = ['.lb-row-card .lb-context', '.wait-stop-note', '.reply-context', '.detail, .annotation', '.board-table .row-note', '.row-context-body', '.src-chip', '.src-tldr', '.src-activity', 'button.src-activity', '.rec-tag']
  const ink3 = ['.meta', '.empty', '.board-meta', '.bar-label', '.board-table .row-num', '.nrow-asked', '.prog-secondary', '.src-chip.tone-muted', '.card-source-label', '.src-sep', '.src-more', '.reply-source', '.setup-hint']
  it.each(ink2)('%s is ink2 at full opacity', (selector) => {
    expect(rule(flat, selector)).toContain('color: var(--app-muted);')
    expect(rule(flat, selector)).not.toMatch(/opacity:/)
  })
  it.each(ink3)('%s is ink3 at full opacity', (selector) => {
    expect(rule(flat, selector)).toContain('color: var(--app-text-soft);')
    expect(rule(flat, selector)).not.toMatch(/opacity:/)
  })
  it('draws an archived plan in ink3 with no fade', () => {
    expect(allRules(css).filter((r) => r.selector === '.board.archived' && /opacity:/.test(r.body))).toEqual([])
    expect(rule(flat, '.board.archived')).toContain('color: var(--app-text-soft);')
  })
  // A plan that lingers in Plans after its agent archived it carries both classes (boardEl's
  // archived and lingering), and was drawn at full strength before: only the archived fold is grey.
  it('keeps a lingering plan, and its complete badge and count, out of the archived grey', () => {
    expect(rule(flat, '.board.lingering')).toBe('color: inherit;')
    expect(flat.indexOf('.board.lingering {')).toBeGreaterThan(flat.indexOf('.board.archived {'))
    expect(rule(flat, '.board.archived:not(.lingering) .complete-badge, .board.archived:not(.lingering) .plan-count')).toBe('color: inherit;')
    expect(allRules(css).filter((r) => /\.board\.archived \.(?:complete-badge|plan-count)/.test(r.selector))).toEqual([])
  })
  it('keeps the recommended word ink2 on the recommended tile', () => {
    expect(rule(flat, ':is(.nrow-card-compose, .lb-card, .lb-row-card, .row-panel) .opt-pill.rec .rec-tag')).toBe('color: var(--app-muted);')
  })
})

describe('dimmed controls, rail and glyphs (S19)', () => {
  it.each([
    ['.rail-tab.quiet', 'color: var(--app-text-soft);'], ['.row-expand', 'color: var(--app-text-soft);'], ['.caret', 'color: var(--app-text-soft);'],
    ['.closed-banner', 'color: var(--app-muted);'],
    ['.star-btn', 'color: var(--app-muted);'], ['.disposition-btn', 'color: var(--app-muted);'], ['.disposition-btn.decline', 'color: var(--app-danger);'],
  ])('%s takes %s at full opacity', (selector, declaration) => {
    expect(rule(flat, selector)).toContain(declaration)
    expect(rule(flat, selector)).not.toMatch(/opacity:\s*\./)
  })
  it('keeps the controls it reveals visible', () => {
    for (const selector of ['.nrow:hover .nrow-dismiss, .nrow:focus-within .nrow-dismiss']) {
      expect(rule(flat, selector), selector).toMatch(/opacity: 1;[^}]*color: var\(--app-text-soft\);/)
    }
    expect(rule(flat, '.nrow:hover .nrow-dismiss:hover')).toBe('color: var(--app-text);')
  })
  it('shows the selected mark\'s archive cross on a touch screen (R15)', () => {
    const touch = blockBody(css, '@media (hover: none), (pointer: coarse), (any-pointer: coarse)')
    expect(rule(touch, '.rail-row:has(.rail-tab[aria-selected="true"]) .rail-close')).toContain('opacity: 1;')
  })
})
