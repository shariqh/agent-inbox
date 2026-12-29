// test/look-proof-measure.test.ts: the proof tool's pure checks (scripts/look-proof/measure.mjs):
// contrast, overlap, clipped text, boxes that hold still, and the protocol methods the driver uses.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CVD,
  FAMILIES,
  USED_METHODS,
  clippedText,
  composite,
  contrastFailures,
  contrastRatio,
  cvdColour,
  fitProblems,
  gradientStops,
  isNeutral,
  markFailures,
  missingMethods,
  movedBoxes,
  offMeaning,
  oklab,
  oklabDistance,
  overlappingPairs,
  pairsTooClose,
  paletteOf,
  simulate,
  timeWrites,
  writesProblems,
  type Box,
  type ColourSample,
  type RGBA,
  type TextSample,
} from '../scripts/look-proof/measure.mjs'

const WHITE: RGBA = [255, 255, 255, 1]
const BLACK: RGBA = [0, 0, 0, 1]

function sample(over: Partial<TextSample> = {}): TextSample {
  return {
    path: 'div > p',
    text: 'hello',
    color: BLACK,
    opacity: 1,
    backgrounds: [WHITE],
    image: false,
    excepted: false,
    ...over,
  }
}

describe('composite', () => {
  it('puts a half-transparent colour over an opaque one without rounding', () => {
    expect(composite([0, 0, 0, 0.5], WHITE)).toEqual([127.5, 127.5, 127.5, 1])
  })

  it('keeps the bottom when the top is fully transparent', () => {
    expect(composite([9, 9, 9, 0], [1, 2, 3, 1])).toEqual([1, 2, 3, 1])
  })

  it('stays translucent over a translucent colour', () => {
    const out = composite([0, 0, 0, 0.5], [0, 0, 0, 0.5])
    expect(out[3]).toBeCloseTo(0.75, 10)
  })
})

describe('contrastRatio', () => {
  it('is 21 for black on white', () => {
    expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 3)
  })

  it('is 4.542 for #767676 on white', () => {
    expect(contrastRatio([0x76, 0x76, 0x76, 1], WHITE)).toBeCloseTo(4.542, 3)
  })

  it('is 4.478 for #777777 on white', () => {
    expect(contrastRatio([0x77, 0x77, 0x77, 1], WHITE)).toBeCloseTo(4.478, 3)
  })

  it('does not depend on which colour is passed first', () => {
    expect(contrastRatio(WHITE, BLACK)).toBeCloseTo(21, 3)
  })
})

describe('contrastFailures', () => {
  it('composites a half-transparent text colour over its background', () => {
    const { failures } = contrastFailures([sample({ color: [0, 0, 0, 0.5] })])
    expect(failures).toEqual([{ path: 'div > p', text: 'hello', ratio: 3.98 }])
  })

  it('multiplies the text alpha by the opacity', () => {
    const { failures } = contrastFailures([sample({ color: BLACK, opacity: 0.5 })])
    expect(failures.map((f) => f.ratio)).toEqual([3.98])
  })

  it('passes text at the floor and fails it below', () => {
    const ok = contrastFailures([sample({ color: [0x76, 0x76, 0x76, 1] })])
    expect(ok.failures).toEqual([])
    const bad = contrastFailures([sample({ color: [0x77, 0x77, 0x77, 1] })])
    expect(bad.failures.map((f) => f.ratio)).toEqual([4.48])
  })

  it('walks backgrounds to the first opaque one', () => {
    // nearest first: a half-transparent white, then opaque black, then an opaque red that is never seen
    const s = sample({ color: WHITE, backgrounds: [[255, 255, 255, 0.5], BLACK, [255, 0, 0, 1]] })
    const { failures, unmeasured } = contrastFailures([s])
    expect(unmeasured).toEqual([])
    // white text over grey 127.5: 3.98
    expect(failures.map((f) => f.ratio)).toEqual([3.98])
  })

  it('puts text over an image background in unmeasured', () => {
    const { failures, unmeasured } = contrastFailures([sample({ image: true })])
    expect(failures).toEqual([])
    expect(unmeasured).toHaveLength(1)
    expect(unmeasured[0]).toMatchObject({ path: 'div > p', text: 'hello' })
    expect(unmeasured[0]?.reason).toMatch(/image/)
  })

  it('puts text whose backgrounds never become opaque in unmeasured', () => {
    const { failures, unmeasured } = contrastFailures([sample({ backgrounds: [[255, 255, 255, 0.5]] })])
    expect(failures).toEqual([])
    expect(unmeasured).toHaveLength(1)
    expect(unmeasured[0]?.reason).toMatch(/opaque/)
    expect(contrastFailures([sample({ backgrounds: [] })]).unmeasured).toHaveLength(1)
  })

  it('skips excepted samples', () => {
    const bad = sample({ color: [200, 200, 200, 1], excepted: true })
    const img = sample({ image: true, excepted: true })
    expect(contrastFailures([bad, img])).toEqual({ failures: [], unmeasured: [] })
  })

  it('takes another floor', () => {
    const s = sample({ color: [0x77, 0x77, 0x77, 1] })
    expect(contrastFailures([s], 4).failures).toEqual([])
  })
})

describe('gradientStops', () => {
  it('reads linear and repeating-linear layers', () => {
    expect(gradientStops('linear-gradient(rgb(255, 255, 255) 0%, rgb(239, 239, 239) 100%)')).toEqual(['rgb(255, 255, 255)', 'rgb(239, 239, 239)'])
    expect(gradientStops('linear-gradient(180deg, rgba(255, 255, 255, 0.2) 0%, rgba(255, 255, 255, 0.09) 48%)')).toEqual([
      'rgba(255, 255, 255, 0.2)',
      'rgba(255, 255, 255, 0.09)',
    ])
    expect(gradientStops('repeating-linear-gradient(-45deg, color(srgb 0.6 0.6 0.6 / 0.4) 0px 1.5px, rgba(0, 0, 0, 0) 1.5px 5px)')).toEqual([
      'color(srgb 0.6 0.6 0.6 / 0.4)',
      'rgba(0, 0, 0, 0)',
    ])
    expect(gradientStops('linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6)), linear-gradient(rgb(7, 8, 9), rgb(10, 11, 12))')).toEqual([
      'rgb(1, 2, 3)',
      'rgb(4, 5, 6)',
      'rgb(7, 8, 9)',
      'rgb(10, 11, 12)',
    ])
    expect(gradientStops('none')).toEqual([])
  })

  it('refuses what is not a linear gradient', () => {
    expect(gradientStops('url("x.png")')).toBeNull()
    expect(gradientStops('radial-gradient(circle, rgb(0, 0, 0) 1px, rgba(0, 0, 0, 0) 2px)')).toBeNull()
    expect(gradientStops('linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255)), url("x.png")')).toBeNull()
  })
})

describe('text and marks over a gradient', () => {
  it('measures text over a gradient at its weakest stop', () => {
    const s = sample({ color: [119, 119, 119, 1], backgrounds: [WHITE], gradient: { at: 0, stops: [WHITE, [238, 238, 238, 1]] } })
    const { failures, unmeasured } = contrastFailures([s])
    expect(failures.map((f) => f.ratio)).toEqual([3.86])
    expect(unmeasured).toEqual([])
  })

  it('passes ink2 on the light key cap gradient', () => {
    const s = sample({
      color: [0x52, 0x52, 0x52, 1],
      backgrounds: [WHITE],
      gradient: { at: 0, stops: [[0xff, 0xff, 0xff, 1], [0xfb, 0xfb, 0xfb, 1], [0xef, 0xef, 0xef, 1]] },
    })
    expect(contrastFailures([s])).toEqual({ failures: [], unmeasured: [] })
  })

  it("lays a translucent gradient over the element's own background", () => {
    const s = sample({
      color: [208, 208, 208, 1],
      backgrounds: [[42, 42, 42, 1]],
      gradient: { at: 0, stops: [[255, 255, 255, 0.14], [255, 255, 255, 0.06]] },
    })
    expect(contrastFailures([s]).failures).toEqual([])
    expect(contrastFailures([s], 6).failures[0]?.ratio).toBe(5.95)
  })

  it('keeps nearer translucent backgrounds above the gradient', () => {
    const s = sample({ color: WHITE, backgrounds: [[0, 0, 0, 0.5], WHITE], gradient: { at: 1, stops: [WHITE] } })
    expect(contrastFailures([s]).failures[0]?.ratio).toBe(3.98)
  })

  it('puts a gradient with no stops in unmeasured', () => {
    const { failures, unmeasured } = contrastFailures([sample({ gradient: { at: 0, stops: [] } })])
    expect(failures).toEqual([])
    expect(unmeasured).toHaveLength(1)
    expect(unmeasured[0]?.reason).toMatch(/image/)
  })

  it('measures a mark over a gradient at its weakest stop', () => {
    const { failures, unmeasured } = markFailures([
      { path: 'dot', fill: BLACK, backgrounds: [WHITE], gradient: { at: 0, stops: [WHITE, [80, 80, 80, 1]] } },
    ])
    expect(unmeasured).toEqual([])
    expect(failures[0]?.ratio).toBe(2.6)
  })
})

describe('markFailures', () => {
  // grey on white at 3.11 and 2.89 to 1
  const pass: RGBA = [0x92, 0x92, 0x92, 1]
  const fail: RGBA = [0x98, 0x98, 0x98, 1]

  it('passes 3.1 and fails 2.9', () => {
    expect(contrastRatio(pass, WHITE)).toBeGreaterThan(3)
    expect(contrastRatio(pass, WHITE)).toBeLessThan(3.15)
    expect(contrastRatio(fail, WHITE)).toBeLessThan(3)
    expect(contrastRatio(fail, WHITE)).toBeGreaterThan(2.85)
    const { failures, unmeasured } = markFailures([
      { path: 'dot a', fill: pass, backgrounds: [WHITE] },
      { path: 'dot b', fill: fail, backgrounds: [WHITE] },
    ])
    expect(unmeasured).toEqual([])
    expect(failures.map((f) => f.path)).toEqual(['dot b'])
    expect(failures[0]?.ratio).toBeLessThan(3)
  })

  it('puts a null fill in unmeasured', () => {
    const { failures, unmeasured } = markFailures([{ path: 'dot', fill: null, backgrounds: [WHITE] }])
    expect(failures).toEqual([])
    expect(unmeasured).toHaveLength(1)
    expect(unmeasured[0]?.path).toBe('dot')
  })

  it('puts a mark over an image in unmeasured', () => {
    const { unmeasured } = markFailures([{ path: 'dot', fill: BLACK, backgrounds: [WHITE], image: true }])
    expect(unmeasured).toHaveLength(1)
  })
})

describe('overlappingPairs', () => {
  const ctl = (path: string, x: number, y: number, over: { within?: number[]; excepted?: boolean; covered?: Box[] } = {}) => ({
    path,
    box: { x, y, width: 20, height: 20 },
    within: over.within ?? [],
    excepted: over.excepted ?? false,
    covered: over.covered ?? [],
  })

  it('finds two 20 by 20 boxes offset 10 px', () => {
    const pairs = overlappingPairs([ctl('a', 0, 0), ctl('b', 10, 10)])
    expect(pairs).toEqual([{ a: 'a', b: 'b', width: 10, height: 10 }])
  })

  it('ignores a 0.4 px overlap and boxes that only touch', () => {
    expect(overlappingPairs([ctl('a', 0, 0), ctl('b', 19.6, 0)])).toEqual([])
    expect(overlappingPairs([ctl('a', 0, 0), ctl('b', 20, 0)])).toEqual([])
  })

  it('ignores a parent and its child', () => {
    const parent = ctl('parent', 0, 0)
    const child = ctl('child', 5, 5, { within: [0] })
    expect(overlappingPairs([parent, child])).toEqual([])
    // the order does not matter
    expect(overlappingPairs([ctl('child', 5, 5, { within: [1] }), ctl('parent', 0, 0)])).toEqual([])
  })

  it('skips a pair when either control is excepted', () => {
    expect(overlappingPairs([ctl('a', 0, 0, { excepted: true }), ctl('b', 10, 10)])).toEqual([])
    expect(overlappingPairs([ctl('a', 0, 0), ctl('b', 10, 10, { excepted: true })])).toEqual([])
  })

  it('reports each pair once', () => {
    const pairs = overlappingPairs([ctl('a', 0, 0), ctl('b', 5, 5), ctl('c', 8, 8)])
    expect(pairs.map((p) => `${p.a}/${p.b}`)).toEqual(['a/b', 'a/c', 'b/c'])
  })

  it('skips a pair whose crossing lies under a bar drawn over one of the two', () => {
    // b's part under the bar holds the whole crossing (10..20 by 10..20)
    expect(overlappingPairs([ctl('a', 0, 0), ctl('b', 10, 10, { covered: [{ x: 10, y: 10, width: 20, height: 10 }] })])).toEqual([])
    // and the same when the covered control comes first
    expect(overlappingPairs([ctl('b', 10, 10, { covered: [{ x: 10, y: 10, width: 20, height: 10 }] }), ctl('a', 0, 0)])).toEqual([])
  })
  it('skips the Keyboard button over a step\'s open button scrolled under the top bar', () => {
    const keyboard = { path: 'header#topbar > button#keyboardHelp', box: { x: 1300, y: 20, width: 80, height: 30 }, within: [], excepted: false, covered: [] }
    const open = { path: 'td.row-action > button.row-expand', box: { x: 1366.734375, y: 31.5, width: 24, height: 20 }, within: [], excepted: false,
      covered: [{ x: 1366.734375, y: 31.5, width: 24, height: 20 }] }
    expect(overlappingPairs([keyboard, open])).toEqual([])
    expect(overlappingPairs([keyboard, { ...open, covered: [] }])).toEqual([{ a: keyboard.path, b: open.path, width: 13.265625, height: 18.5 }])
  })
  it('still reports the pair when the bar covers only part of the crossing', () => {
    expect(overlappingPairs([ctl('a', 0, 0), ctl('b', 10, 10, { covered: [{ x: 10, y: 10, width: 20, height: 5 }] })])).toHaveLength(1)
  })
  it('still reports two controls drawn over each other in the same layer or the same bar', () => {
    // neither has a covered part: a negative margin, a positioned badge, or both inside one sticky bar
    expect(overlappingPairs([ctl('badge', 15, 0), ctl('button', 0, 0)])).toHaveLength(1)
  })
})

describe('clippedText', () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    path: 'span.title',
    scrollWidth: 100,
    clientWidth: 100,
    scrollHeight: 20,
    clientHeight: 20,
    overflowX: 'hidden',
    overflowY: 'hidden',
    excepted: false,
    ...over,
  })

  it('flags overflow hidden with 120 in 100', () => {
    const out = clippedText([entry({ scrollWidth: 120 })])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ path: 'span.title', axes: ['x'], scrollWidth: 120, clientWidth: 100 })
  })

  it('flags the vertical axis too', () => {
    expect(clippedText([entry({ scrollHeight: 40 })])[0]?.axes).toEqual(['y'])
  })

  it('ignores an axis that scrolls', () => {
    expect(clippedText([entry({ scrollWidth: 120, overflowX: 'auto' })])).toEqual([])
    expect(clippedText([entry({ scrollWidth: 120, overflowX: 'scroll' })])).toEqual([])
  })

  it('ignores 0.8 px and an element with no width', () => {
    expect(clippedText([entry({ scrollWidth: 100.8 })])).toEqual([])
    expect(clippedText([entry({ scrollWidth: 120, clientWidth: 0 })])).toEqual([])
  })

  it('skips excepted entries', () => {
    expect(clippedText([entry({ scrollWidth: 120, excepted: true })])).toEqual([])
  })

  it('still flags a cut axis, whatever passes its edge', () => {
    expect(clippedText([entry({ scrollWidth: 120, spillX: 0 })])[0]?.axes).toEqual(['x'])
  })
  it('flags a visible axis only when content passes the padding edge by more than 1 px', () => {
    const visible = { overflowX: 'visible', overflowY: 'visible', scrollWidth: 120 }
    expect(clippedText([entry({ ...visible, spillX: 0 })])).toEqual([])
    expect(clippedText([entry({ ...visible, spillX: 1 })])).toEqual([])
    expect(clippedText([entry({ ...visible, spillX: 1.5 })])[0]).toMatchObject({ axes: ['x'], spillX: 1.5, spillY: null })
  })
  it('no longer flags the sidebar, whose resize handle holds nothing, nor Plan flow\'s root column, whose line is drawn by ::after', () => {
    const sidebar = entry({ path: 'aside.sidebar-shell', overflowX: 'visible', overflowY: 'visible', scrollWidth: 225, clientWidth: 219, scrollHeight: 900, clientHeight: 900, spillX: 0, spillY: 0 })
    const root = entry({ path: 'div.mission-root-column', overflowX: 'visible', overflowY: 'visible', scrollWidth: 240, clientWidth: 220, spillX: 0, spillY: 0 })
    expect(clippedText([sidebar, root])).toEqual([])
  })
  it('still flags a button whose text passes its bottom edge by 2 px, and an in-flow child 50 px past', () => {
    const label = entry({ path: 'button#label', overflowX: 'visible', overflowY: 'visible', scrollWidth: 30, clientWidth: 30, scrollHeight: 32, clientHeight: 30, spillX: 0, spillY: 2 })
    const card = entry({ path: 'section.dashboard-outcomes', overflowX: 'visible', overflowY: 'visible', scrollHeight: 140, clientHeight: 90, spillX: 0, spillY: 50 })
    expect(clippedText([label, card]).map((c) => [c.path, c.axes])).toEqual([['button#label', ['y']], ['section.dashboard-outcomes', ['y']]])
  })
  it('judges a visible axis as before when its spill was not measured', () => {
    expect(clippedText([entry({ overflowX: 'visible', scrollWidth: 120, spillX: null })])).toHaveLength(1)
    expect(clippedText([entry({ overflowX: 'visible', scrollWidth: 120 })])).toHaveLength(1)
  })
  it('judges each axis on its own overflow and spill', () => {
    expect(clippedText([entry({ overflowX: 'visible', scrollWidth: 120, spillX: 0, scrollHeight: 40, spillY: null })])[0]?.axes).toEqual(['y'])
  })
  it('passes on which element passes each edge farthest, and null where none was given', () => {
    const visible = { overflowX: 'visible', overflowY: 'visible', scrollWidth: 120 }
    expect(clippedText([entry({ ...visible, spillX: 4, spillByX: 'div#box > span#dot' })])[0])
      .toMatchObject({ spillX: 4, spillByX: 'div#box > span#dot', spillByY: null })
    expect(clippedText([entry({ scrollWidth: 120 })])[0]).toMatchObject({ spillByX: null, spillByY: null })
  })
})

describe('movedBoxes', () => {
  const box = (x: number) => ({ x, y: 0, width: 10, height: 10 })

  it('ignores 0.4 px and reports 0.6 px', () => {
    expect(movedBoxes({ '.a': box(0) }, { '.a': box(0.4) })).toEqual([])
    expect(movedBoxes({ '.a': box(0) }, { '.a': box(0.6) })).toEqual([{ selector: '.a', before: box(0), after: box(0.6) }])
  })

  it('reports a box that went and one that appeared', () => {
    expect(movedBoxes({ '.a': box(0) }, { '.a': null })).toEqual([{ selector: '.a', before: box(0), after: null }])
    expect(movedBoxes({ '.a': null }, { '.a': box(0) })).toEqual([{ selector: '.a', before: null, after: box(0) }])
  })

  it('does not report a box that is missing both times, and sees a size change', () => {
    expect(movedBoxes({ '.a': null }, { '.a': null })).toEqual([])
    const grown = { x: 0, y: 0, width: 10, height: 12 }
    expect(movedBoxes({ '.a': box(0) }, { '.a': grown })).toHaveLength(1)
  })
})

describe('missingMethods', () => {
  const protocol = {
    domains: [
      { domain: 'Input', commands: [{ name: 'dispatchMouseEvent' }, { name: 'dispatchKeyEvent' }] },
      { domain: 'Page', commands: [{ name: 'enable' }] },
    ],
  }

  it('reports Input.dispatchFoo', () => {
    expect(missingMethods(protocol, ['Input.dispatchMouseEvent', 'Input.dispatchFoo', 'Page.enable'])).toEqual([
      'Input.dispatchFoo',
    ])
  })

  it('reports a whole missing domain', () => {
    expect(missingMethods(protocol, ['Runtime.evaluate'])).toEqual(['Runtime.evaluate'])
  })

  it('lists the methods the driver sends', () => {
    expect(USED_METHODS).toEqual([
      'Page.enable',
      'Page.navigate',
      'Page.reload',
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.captureScreenshot',
      'Runtime.enable',
      'Runtime.evaluate',
      'Input.dispatchMouseEvent',
      'Input.dispatchKeyEvent',
      'Emulation.setDeviceMetricsOverride',
      'Emulation.setFocusEmulationEnabled',
      'Emulation.setEmulatedMedia',
      'Emulation.setEmulatedVisionDeficiency',
    ])
  })
})

describe('colour meaning', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/look-proof-tokens.json', import.meta.url), 'utf8'))
  const light = paletteOf(fixture, 'light')
  const dark = paletteOf(fixture, 'dark')

  function entry(over: Partial<ColourSample> = {}): ColourSample {
    return {
      path: 'div > span',
      property: 'background-color',
      colour: [42, 42, 42, 1],
      backgrounds: [WHITE],
      allowedBy: [],
      excepted: false,
      ...over,
    }
  }

  it('FAMILIES is the decided table', () => {
    expect(Object.keys(FAMILIES)).toEqual(['pink', 'green', 'red', 'project'])
    expect(FAMILIES).toEqual({
      pink: ['accentMark', 'accentSoft'],
      green: ['green', 'greenSoft'],
      red: ['red'],
      project: [
        'slot1',
        'slot2',
        'slot3',
        'slot4',
        'slot5',
        'slot6',
        'slotStone',
        'slot1Band',
        'slot2Band',
        'slot3Band',
        'slot4Band',
        'slot5Band',
        'slot6Band',
        'slotStoneBand',
      ],
    })
    expect(Object.isFrozen(FAMILIES)).toBe(true)
  })

  it('isNeutral passes grey and #2A2A2B and fails #2A2A30', () => {
    expect(isNeutral([128, 128, 128])).toBe(true)
    expect(isNeutral([42, 42, 43])).toBe(true)
    expect(isNeutral([42, 42, 48])).toBe(false)
  })

  it('paletteOf takes hex values and skips a value that is not a hex colour', () => {
    expect(light.project).toHaveLength(14)
    expect(dark.project).toHaveLength(14)
    const tokens = { ...fixture.tokens, slot4Band: { light: 'var(--app-inset)', dark: '#443C24', vars: [] } }
    expect(paletteOf({ tokens }, 'light').project).toHaveLength(13)
    expect(light.pink).toEqual([
      [208, 80, 127, 1],
      [252, 223, 233, 1],
    ])
  })

  it('paletteOf throws on a missing family key', () => {
    const { accentMark: _gone, ...tokens } = fixture.tokens
    expect(() => paletteOf({ tokens }, 'light')).toThrow('look-tokens.json has no token accentMark')
  })

  it('passes a grey surface', () => {
    expect(offMeaning([entry()], {}, light).failures).toEqual([])
  })

  it('passes #2A2A2B and fails #2A2A30', () => {
    expect(offMeaning([entry({ colour: [42, 42, 43, 1] })], {}, dark).failures).toEqual([])
    expect(offMeaning([entry({ colour: [42, 42, 48, 1] })], {}, dark).failures).toEqual([
      { path: 'div > span', colour: 'rgb(42, 42, 48)', properties: ['background-color'] },
    ])
  })

  it('fails a pink wash on a row', () => {
    const { failures } = offMeaning([entry({ colour: [208, 80, 127, 0.1] })], {}, light)
    expect(failures).toEqual([{ path: 'div > span', colour: 'rgb(250, 238, 242)', properties: ['background-color'] }])
  })

  it('passes the pink mark on an allowed selector', () => {
    const allow = { pink: ['.dot'] }
    expect(offMeaning([entry({ colour: [208, 80, 127, 1], allowedBy: ['.dot'] })], allow, light).failures).toEqual([])
    expect(offMeaning([entry({ colour: [235, 132, 187, 1], allowedBy: ['.dot'] })], allow, dark).failures).toEqual([])
  })

  it('names the family of a pink mark on a selector it is not allowed', () => {
    const { failures } = offMeaning([entry({ colour: [208, 80, 127, 1] })], { pink: ['.dot'] }, light)
    expect(failures).toEqual([{ path: 'div > span', colour: 'pink', properties: ['background-color'] }])
  })

  it('fails the old light accent', () => {
    const { failures } = offMeaning([entry({ colour: [166, 56, 100, 1], allowedBy: ['.dot'] })], { pink: ['.dot'] }, light)
    expect(failures).toEqual([{ path: 'div > span', colour: 'rgb(166, 56, 100)', properties: ['background-color'] }])
  })

  it('fails a green word', () => {
    const { failures } = offMeaning(
      [entry({ property: 'color', colour: [77, 147, 81, 1], allowedBy: [] })],
      { green: ['.tick'] },
      light,
    )
    expect(failures).toEqual([{ path: 'div > span', colour: 'green', properties: ['color'] }])
  })

  it('reports one failure per path and colour, with each property', () => {
    const { failures } = offMeaning(
      [
        entry({ property: 'background-color', colour: [166, 56, 100, 1] }),
        entry({ property: 'border-top-color', colour: [166, 56, 100, 1] }),
        entry({ property: 'border-top-color', colour: [166, 56, 100, 1] }),
      ],
      {},
      light,
    )
    expect(failures).toEqual([
      { path: 'div > span', colour: 'rgb(166, 56, 100)', properties: ['background-color', 'border-top-color'] },
    ])
  })

  it('puts an unreadable colour and a translucent one over nothing in unmeasured', () => {
    const { failures, unmeasured } = offMeaning(
      [
        entry({ path: 'a', colour: null }),
        entry({ path: 'b', colour: [208, 80, 127, 0.5], backgrounds: [[255, 255, 255, 0.5]] }),
      ],
      {},
      light,
    )
    expect(failures).toEqual([])
    expect(unmeasured).toEqual([
      { path: 'a', reason: 'a colour the tool cannot read' },
      { path: 'b', reason: 'backgrounds never become opaque' },
    ])
  })

  it('skips excepted entries and fully transparent colours', () => {
    const result = offMeaning(
      [entry({ colour: [166, 56, 100, 1], excepted: true }), entry({ colour: [166, 56, 100, 0] }), entry({ colour: null, excepted: true })],
      {},
      light,
    )
    expect(result).toEqual({ failures: [], unmeasured: [] })
  })

  it('passes a neutral veil over a colour, and still judges the colour under it', () => {
    const pink: RGBA = [208, 80, 127, 1]
    // a white shine, a black shade and a grey hatch, each laid over the pink mark
    const veils = [
      entry({ property: 'background-image', colour: [255, 255, 255, 0.34], backgrounds: [pink] }),
      entry({ property: 'background-image', colour: [0, 0, 0, 0.06], backgrounds: [pink] }),
      entry({ property: 'background-image', colour: [103, 103, 103, 0.34], backgrounds: [pink] }),
    ]
    expect(offMeaning(veils, {}, light)).toEqual({ failures: [], unmeasured: [] })
    // the pink under them is its own sample, and fails where nothing allows it
    expect(offMeaning([entry({ colour: pink }), ...veils], {}, light).failures).toEqual([
      { path: 'div > span', colour: 'pink', properties: ['background-color'] },
    ])
    // a veil at exactly 40% is still a veil
    expect(
      offMeaning([entry({ property: 'background-image', colour: [255, 255, 255, 0.4], backgrounds: [pink] })], {}, light),
    ).toEqual({ failures: [], unmeasured: [] })
    // a translucent colour with a hue of its own is still judged as it shows
    expect(offMeaning([entry({ colour: [208, 80, 127, 0.34], backgrounds: [[255, 255, 255, 1]] })], {}, light).failures).toHaveLength(1)
  })

  it('judges a strong neutral wash, and a translucent neutral outside a gradient, as they show', () => {
    const pink: RGBA = [208, 80, 127, 1]
    const allowPink = { pink: ['.mark'] }
    // a white wash at 85% over an allowed pink shows a pale pink that is no token
    const wash = offMeaning(
      [entry({ property: 'background-image', colour: [255, 255, 255, 0.85], backgrounds: [pink], allowedBy: ['.mark'] })],
      allowPink,
      light,
    )
    expect(wash.unmeasured).toEqual([])
    expect(wash.failures).toEqual([{ path: 'div > span', colour: expect.stringMatching(/^rgb\(/), properties: ['background-image'] }])
    // translucent neutral words over pink are judged as the blend they show, as before
    const words = offMeaning([entry({ property: 'color', colour: [0, 0, 0, 0.34], backgrounds: [pink] })], {}, light)
    expect(words.unmeasured).toEqual([])
    expect(words.failures).toEqual([{ path: 'div > span', colour: expect.stringMatching(/^rgb\(/), properties: ['color'] }])
    // a translucent neutral over backgrounds that never become opaque is reported unmeasured, in any property
    for (const property of ['background-color', 'background-image']) {
      expect(
        offMeaning([entry({ property, colour: [255, 255, 255, 0.5], backgrounds: [[255, 255, 255, 0.5]] })], {}, light),
      ).toEqual({ failures: [], unmeasured: [{ path: 'div > span', reason: 'backgrounds never become opaque' }] })
    }
  })
})

describe('colour vision', () => {
  const hex = (h: string): RGBA => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 1]
  const row = (a: string, b: string, targets = { normal: 12, simulated: 6 }) => ({
    a: '.p1',
    b: '.pink',
    ...targets,
    colourA: hex(a),
    colourB: hex(b),
  })

  it("simulate gives the palette's deuteranopia of the dark pink mark", () => {
    const deutan = simulate(hex('#EB84BB'), CVD.deutan)
    ;[167.784, 171.789, 184.385].forEach((v, i) => expect(deutan[i]).toBeCloseTo(v, 2))
    expect(deutan[3]).toBe(1)
    const protan = simulate(hex('#EB84BB'), CVD.protan)
    ;[141.297, 154.586, 188.927].forEach((v, i) => expect(protan[i]).toBeCloseTo(v, 2))
  })

  it('freezes the two matrices', () => {
    expect(Object.isFrozen(CVD)).toBe(true)
    expect(CVD.deutan).toHaveLength(3)
    expect(CVD.protan).toHaveLength(3)
  })

  it('oklab of the dark pink mark', () => {
    const lab = oklab(hex('#EB84BB'))
    ;[0.74107, 0.13794, -0.02972].forEach((v, i) => expect(lab[i]).toBeCloseTo(v, 4))
  })

  it('oklabDistance between teal and pink', () => {
    const teal = hex('#2CC5C5')
    const pink = hex('#EB84BB')
    expect(oklabDistance(teal, pink)).toBeCloseTo(25.38, 2)
    expect(oklabDistance(teal, pink, CVD.protan)).toBeCloseTo(10.98, 2)
    expect(oklabDistance(teal, pink, CVD.deutan)).toBeCloseTo(2.12, 2)
    expect(oklabDistance(hex('#FFFFFF'), hex('#000000'))).toBeCloseTo(100, 2)
  })

  it('pairsTooClose fails teal and pink under deuteranopia only', () => {
    expect(pairsTooClose([row('#2CC5C5', '#EB84BB')])).toEqual([{ a: '.p1', b: '.pink', vision: 'deutan', distance: 2.1, target: 6 }])
  })

  it('pairsTooClose passes dark teal and blue', () => {
    expect(pairsTooClose([row('#2CC5C5', '#79B1F9', { normal: 10, simulated: 6 })])).toEqual([])
  })

  it('pairsTooClose fails green and teal against the status target', () => {
    expect(pairsTooClose([row('#7BC27E', '#2CC5C5')])).toEqual([{ a: '.p1', b: '.pink', vision: 'normal', distance: 10.1, target: 12 }])
  })

  it('an exception names the pair in either order and only its themes', () => {
    const rows = [row('#2CC5C5', '#EB84BB')]
    const exceptions = [{ a: '.pink', b: '.p1', reason: 'approved, carried by letters and dots', themes: ['dark' as const] }]
    expect(pairsTooClose(rows, exceptions, 'dark')).toEqual([])
    expect(pairsTooClose(rows, exceptions, 'light')).toHaveLength(1)
    // no themes: every theme, and the same order as the pair
    expect(pairsTooClose(rows, [{ a: '.p1', b: '.pink', reason: 'approved' }], 'light')).toEqual([])
    // a theme-less call keeps a themed exception from skipping the row
    expect(pairsTooClose(rows, exceptions)).toHaveLength(1)
  })

  it('cvdColour composites the fill and refuses what it cannot read', () => {
    const mark = (over: Record<string, unknown>) => ({ path: 'i', fill: [208, 80, 127, 0.5] as RGBA, backgrounds: [WHITE], ...over })
    expect(cvdColour(mark({}))).toEqual([231.5, 167.5, 191, 1])
    expect(cvdColour(mark({ fill: [1, 2, 3, 1] }))).toEqual([1, 2, 3, 1])
    expect(cvdColour(mark({ fill: null }))).toBeNull()
    expect(cvdColour(mark({ image: true }))).toBeNull()
    expect(cvdColour(mark({ gradient: { at: 0, stops: [WHITE] } }))).toBeNull()
    expect(cvdColour(mark({ backgrounds: [[0, 0, 0, 0.5]] }))).toBeNull()
  })
})

describe('timeWrites', () => {
  const post = (path: string, at: number) => ({ method: 'POST', path, at, keepalive: true })
  it('times the k-th write from the k-th press since the last writes step', () => {
    expect(timeWrites([post('/api/items/k1/pin', 6_000.4), post('/api/items/k2/dismiss', 8_100)],
      [{ at: 1_000, control: 'pin' }, { at: 3_000, control: 'dismiss' }])).toEqual([
      { method: 'POST', path: '/api/items/k1/pin', keepalive: true, from: 'pin', afterMs: 5_000 },
      { method: 'POST', path: '/api/items/k2/dismiss', keepalive: true, from: 'dismiss', afterMs: 5_100 },
    ])
  })
  it('gives a write with no press of its own no time', () => {
    expect(timeWrites([post('/a', 1_200), post('/b', 1_300)], [{ at: 1_000, control: 'send' }])).toEqual([
      { method: 'POST', path: '/a', keepalive: true, from: 'send', afterMs: 200 },
      { method: 'POST', path: '/b', keepalive: true, from: null, afterMs: null },
    ])
  })
  it('pairs writes with presses by order: a write no press started shifts every later write onto the wrong press', () => {
    // (a) a key started the first write, a click the second: the first write takes the click's press, and the
    // click's own write is left with no press, so a case author must start every timed hold with a press on a control
    expect(timeWrites([post('/dismiss', 5_100), post('/pin', 7_200)], [{ at: 2_100, control: 'pin' }])).toEqual([
      { method: 'POST', path: '/dismiss', keepalive: true, from: 'pin', afterMs: 3_000 },
      { method: 'POST', path: '/pin', keepalive: true, from: null, afterMs: null },
    ])
    // (b) more writes than presses: the writes past the last press have no press, whatever started them
    expect(timeWrites([post('/a', 6_000), post('/b', 6_100), post('/c', 6_200)],
      [{ at: 1_000, control: 'pin' }, { at: 1_100, control: 'dismiss' }])).toEqual([
      { method: 'POST', path: '/a', keepalive: true, from: 'pin', afterMs: 5_000 },
      { method: 'POST', path: '/b', keepalive: true, from: 'dismiss', afterMs: 5_000 },
      { method: 'POST', path: '/c', keepalive: true, from: null, afterMs: null },
    ])
  })
  it('drops a press with no write, as a hold that was undone', () => {
    expect(timeWrites([], [{ at: 1_000, control: 'resolve' }, { at: 2_000, control: 'pin' }])).toEqual([])
  })
})

describe('writesProblems', () => {
  const w = (path: string) => ({ method: 'POST', path, keepalive: true, from: null, afterMs: null })
  it('passes the count it expects, and names every write when the count is off', () => {
    expect(writesProblems([w('/a')], 1)).toEqual([])
    expect(writesProblems([], 0)).toEqual([])
    expect(writesProblems([], 1)).toEqual(['the page sent 0 writes, not 1'])
    expect(writesProblems([w('/a')], 2)).toEqual(['the page sent 1 write, not 2: POST /a'])
    expect(writesProblems([w('/api/items/k1/resolve'), w('/api/boards/rows/handled')], 0))
      .toEqual(['the page sent 2 writes, not 0: POST /api/items/k1/resolve, POST /api/boards/rows/handled'])
  })
})

describe('fitProblems', () => {
  it('passes a page no taller than its window, and says by how much one scrolls', () => {
    expect(fitProblems({ scrollHeight: 700, clientHeight: 700, inset: 0 })).toEqual([])
    expect(fitProblems({ scrollHeight: 600, clientHeight: 664, inset: 36 })).toEqual([])
    expect(fitProblems({ scrollHeight: 701, clientHeight: 700, inset: 0 })).toEqual(['the page scrolls by 1 px: 701 px of content in 700 px'])
    expect(fitProblems({ scrollHeight: 680, clientHeight: 664, inset: 36 }))
      .toEqual(['the page scrolls by 16 px: 680 px of content in 664 px, the window less the 36 px hub strip'])
  })
})
