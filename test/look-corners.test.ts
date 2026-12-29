// The corner scale as the stylesheet applies it: which corner each kind of surface takes.
import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { allRules, blockBody, readLookFile, readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)
const narrow = blockBody(css, '@media (max-width: 1279px)')

const PANEL = 'var(--radius-panel)'
const TILE = 'var(--radius-tile)'
const MENU = 'var(--radius-menu)'
const CONTROL = 'var(--radius-control)'
const SMALL = 'var(--radius-small)'
const HINT = 'var(--radius-hint)'
const PILL = 'var(--radius-pill)'

/** Each .css, .html and .js file of public/ and electron/, as `{ path: '<dir>/<name>', text }`. */
function sheetsOf(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = []
  for (const dir of ['public', 'electron']) {
    const names = readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((name) => /\.(css|html|js)$/.test(name))
    for (const name of names) out.push({ path: `${dir}/${name}`, text: readRepo(`${dir}/${name}`) })
  }
  return out
}

/** Every corner of every rule whose selector is exactly `selector`, in source order. */
function cornersOf(selector: string, sheet = css): string[] {
  const corners: string[] = []
  for (const found of allRules(sheet)) {
    if (found.selector !== selector) continue
    for (const match of found.body.matchAll(/(?<![\w-])border(?:-[a-z]+)*-radius\s*:\s*([^;]+)/g)) corners.push((match[1] ?? '').trim())
  }
  return corners
}

describe('cards, panels and lists at 26 (K20, K21)', () => {
  it('cornersOf reads every corner of every rule with that selector', () => {
    expect(cornersOf('.link-file > .src-chip')).toEqual(['0', '0'])
    expect(cornersOf('.guide-sheet')).toEqual(['0', '0'])
    expect(cornersOf('.no-such-rule')).toEqual([])
  })
  it.each([
    ['.relay-lane', [PANEL]], ['.mission-graph', [PANEL]], ['.board', [PANEL]], ['.item', [PANEL]],
    ['.calm-panel', [PANEL, PANEL]], ['.nrow-card', [PANEL]], ['.item, .board, .settings-list', [PANEL]], ['.dashboard-card', [PANEL]],
    // release 5 (S1, S7): the session is a page in Agents, not a card
    ['.ma-card', [PANEL]], ['.ms-rows', [PANEL]], ['.ms-review', [PANEL]], ['.chats-usage-block', [PANEL]],
    ['.sc', [PANEL]], ['#boards .board[data-form="full"]', [PANEL]], ['.stalled-fold', [PANEL]],
  ] as const)('%s takes the panel corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it('keeps the flattened layouts and the guide sheet square', () => {
    for (const selector of ['.dashboard .dashboard-card', '#boards .board', '#needsYouList > .calm-panel']) expect(rule(flat, selector), selector).toMatch(/border-radius: 0;/)
    expect(rule(narrow, '#needsYouList .nrow-card')).toMatch(/border-radius: 0;/)
    expect(rule(blockBody(narrow, '@container needs-queue (max-width: 440px)'), '#needsYouList .nrow-card')).toMatch(/border-radius: 0;/)
    expect(rule(flat, ':where(body:has(#guideSheet:not([hidden]))) #needsYouList .nrow-card')).toMatch(/border-radius: 0;/)
    expect(rule(flat, '.guide-sheet')).toMatch(/border-radius: 0;/)
  })
})

describe('insets and answer tiles at 18 (K20, K21, S26)', () => {
  it.each([
    ['.msg-composer', [TILE]], ['.relay-card', [TILE]], ['.mission-root-card', [TILE]], ['.mission-node', [TILE]], ['.card-context', [TILE, '0']],
    ['.remote-flag', [TILE]], ['.sp-appr', [TILE]], ['.sp-transcript-box', [TILE]], ['.sp-ask', [TILE]], ['.ms-card', [TILE]],
    ['.rs-confirm, .rs-made', [TILE]], ['.connect-confirm', [TILE]], ['.mac-approval', [TILE]], ['.lb-row-card .lb-context', [TILE]],
    ['.relay-empty', [TILE]], ['.mission-result', [TILE]], ['.setup-body pre', [TILE]], ['.agents-result.success', [TILE]],
    ['.agents-result.failure', [TILE]], ['.runtimes-result.success', [TILE]], ['.runtimes-result.failure', [TILE]],
    ['.structured-code', [TILE]], ['.ma-json-text', [TILE]], ['.guide-log', [TILE]], ['.opt-pill', [TILE, TILE]], ['.launch-modes', [TILE]],
    ['#boards .stalled-fold > .board[data-form="full"]', [TILE]],
  ] as const)('%s takes the tile corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it("keeps the answer tile's material when it leaves the button group", () => {
    expect(rule(flat, '.opt-pill')).toBe('border-color: transparent; border-radius: var(--radius-tile); background: var(--app-tile); color: var(--app-text); font-weight: 600;')
    expect(rule(flat, '.reply-row button, .compare-toggle, .actions button, .undo-btn, .copy-btn')).toBe('border-color: transparent;\n  border-radius: var(--radius-pill);\n  background: var(--app-quiet);\n  color: var(--app-text);')
  })
  it.each([
    ['.reply-block, .outcome-block', [CONTROL]], ['.relay-result', [CONTROL]], ['.mission-outside', [CONTROL]],
    ['.lifecycle-step', [PILL, CONTROL]], ['.mar-command', [CONTROL]],
  ] as const)('%s, a one-line block, stays on the row corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
})

describe('menus, tips and the two search fields (K20, K21, S23)', () => {
  it.each([
    ['.rail-tip', [SMALL]], ['.project-chip', [PILL]],
    ['.floating-search', [PILL]], ['.find-field', [PILL]], ['.floating-search .search-box', ['0']],
    ['.nrow-asked::after', [SMALL]], ['.dash-ribbon-tip', [SMALL]], ['.keyboard-status, .selection-copy-status, .link-open-status', [SMALL]],
  ] as const)('%s takes its menu, tip or pill corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it.each(['.launcher', '.launch-dialog', '.lb-panel, .relay-panel, .mission-panel, .mission-detail-panel', '.keyboard-panel'])('%s stays a 26 px dialog', (selector) => {
    expect(cornersOf(selector)).toEqual([PANEL])
  })
})

describe('rows and controls at 12, hint keys at 7 (K20, K21, S27)', () => {
  it.each([
    ['.closed-banner', [CONTROL]], ['.nrow', [CONTROL, CONTROL]], ['.sessions-indicator', [CONTROL]],
    ['.find-row', [CONTROL]], ['.find-row-main', [CONTROL]],
  ] as const)('%s stays on the row corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it.each(['.tab', '.rail-tab', '.gear', '#keyboardHelp', '.closed-projects-trigger', '#agentSelect'])('%s, a rail button or the agent menu, takes the control corner (release 2)', (selector) => {
    expect(rule(flat, selector)).toContain(`border-radius: ${CONTROL};`)
  })
  it('keeps the logo on the logo corner (R3)', () => expect(rule(flat, '.brand-mark')).toContain(`border-radius: ${SMALL};`))
  it.each(['.lb-shortcuts kbd', '.floating-search-key', '[data-shortcut]::after, .keyboard-panel kbd', '.key-hint', '.hub-strip-switch button'])('%s takes the hint corner', (selector) => {
    expect(cornersOf(selector)).toEqual([HINT])
  })
})

describe("the live picture's corners (release 5)", () => {
  it('draws its cards at 26, the hover card at 16, pills at 6, and capsules round', () => {
    expect(cornersOf('.tl-card')).toEqual([PANEL])
    expect(cornersOf('.sp-lane')).toEqual([PANEL])
    expect(cornersOf('.stats')).toEqual([PANEL])
    expect(cornersOf('.usage-panel')).toEqual([PANEL])
    expect(cornersOf('.tl-hover')).toEqual([MENU])
    expect(cornersOf('.tl-pill')).toEqual(['var(--radius-lane)'])
    for (const selector of ['.tl-rail', '.ap-seg', '.at-seg']) expect(cornersOf(selector), selector).toEqual([PILL])
  })
})

describe('the two removed corners are gone (K3, K21)', () => {
  it('reads --radius-card and --radius-window nowhere, and both tokens are gone', () => {
    for (const { path, text } of sheetsOf()) expect(text, path).not.toMatch(/--radius-(?:card|window)\b/)
    expect(readLookFile().corners).not.toHaveProperty('card')
    expect(readLookFile().corners).not.toHaveProperty('window')
    expect(readLookFile().corners).not.toHaveProperty('leaving')
  })
})
