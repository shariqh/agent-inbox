// scripts/look-proof/measure.mjs: what the proof tool measures. The first half is pure Node: contrast,
// overlap, clipped text, boxes that hold still, and the protocol methods the driver needs. The second
// half is the small functions the driver sends into the page as `(${fn})(window, ...args)`. Each of
// those stands alone (no imports, no outer names, so a few helpers repeat) and returns plain JSON, so
// all the judging happens in the pure functions. It imports nothing from src/.

/** The DevTools methods the driver sends; the tool fails at the start when Chrome lacks one. */
export const USED_METHODS = Object.freeze([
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

/** The methods in `used` that the browser's own /json/protocol document does not list. */
export function missingMethods(protocol, used) {
  const have = new Set()
  for (const d of protocol?.domains ?? []) for (const c of d.commands ?? []) have.add(`${d.domain}.${c.name}`)
  return used.filter((method) => !have.has(method))
}

// Colour. Channels are 0-255 and alpha is 0-1, and nothing is rounded on the way.

/** `top` over `bottom`, straight alpha. */
export function composite(top, bottom) {
  const [tr, tg, tb, ta] = top
  const [br, bg, bb, ba] = bottom
  const a = ta + ba * (1 - ta)
  if (a === 0) return [0, 0, 0, 0]
  const mix = (t, b) => (t * ta + b * ba * (1 - ta)) / a
  return [mix(tr, br), mix(tg, bg), mix(tb, bb), a]
}

function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** The WCAG contrast ratio of two colours; only their channels count, so pass opaque ones. */
export function contrastRatio(fg, bg) {
  const a = luminance(fg)
  const b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const twoPlaces = (n) => Math.round(n * 100) / 100
const OPAQUE = 1 - 1e-9

/** The backgrounds (nearest first) laid over each other, farthest first; null until the result is opaque. */
function settle(backgrounds) {
  let under = null
  for (let i = backgrounds.length - 1; i >= 0; i--) under = under ? composite(backgrounds[i], under) : backgrounds[i]
  return under && under[3] >= OPAQUE ? under : null
}

// A colour token in a computed gradient; the page functions carry their own copy of this pattern.
const COLOUR_TOKEN = /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-fA-F]{3,8}\b|\btransparent\b/g

/**
 * Every colour token of every layer of a computed `background-image`, in order, when each layer is a
 * linear or repeating-linear gradient; `[]` for `none`; null when a layer is anything else or has no colour.
 */
export function gradientStops(css) {
  const text = String(css ?? '').trim()
  if (text === '' || text === 'none') return []
  const layers = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === ',' && depth === 0) {
      layers.push(text.slice(start, i))
      start = i + 1
    }
  }
  layers.push(text.slice(start))
  const stops = []
  for (const layer of layers) {
    const body = layer.trim()
    if (!/^(?:repeating-)?linear-gradient\(/.test(body)) return null
    const tokens = body.match(COLOUR_TOKEN)
    if (!tokens) return null
    stops.push(...tokens)
  }
  return stops
}

/**
 * Why a sample cannot be measured, or the ratio of its fill over its backgrounds. Over a gradient the
 * ratio is the lowest of the stops, each laid in at `gradient.at` among the backgrounds.
 */
function judge(fill, opacity, backgrounds, image, gradient) {
  if (image) return { reason: 'over an image or gradient' }
  if (!fill) return { reason: 'no colour to measure' }
  if (!gradient) {
    const under = settle(backgrounds)
    if (!under) return { reason: 'backgrounds never become opaque' }
    return { ratio: ratioOver(fill, opacity, under) }
  }
  if (gradient.stops.length === 0) return { reason: 'over an image or gradient' }
  let lowest = Infinity
  for (const stop of gradient.stops) {
    const under = settle([...backgrounds.slice(0, gradient.at), stop, ...backgrounds.slice(gradient.at)])
    if (!under) return { reason: 'backgrounds never become opaque' }
    lowest = Math.min(lowest, ratioOver(fill, opacity, under))
  }
  return { ratio: lowest }
}

function ratioOver(fill, opacity, under) {
  const shown = composite([fill[0], fill[1], fill[2], fill[3] * opacity], under)
  return contrastRatio(shown, under)
}

/**
 * Text that falls under `floor`, and the samples it could not measure (over an image, or on
 * backgrounds that never become opaque). An excepted sample is neither.
 */
export function contrastFailures(texts, floor = 4.5) {
  const failures = []
  const unmeasured = []
  for (const t of texts) {
    if (t.excepted) continue
    const r = judge(t.color, t.opacity, t.backgrounds, t.image, t.gradient)
    if (r.reason) unmeasured.push({ path: t.path, text: t.text, reason: r.reason })
    else if (r.ratio < floor) failures.push({ path: t.path, text: t.text, ratio: twoPlaces(r.ratio) })
  }
  return { failures, unmeasured }
}

/** The same rule for a mark's fill (a dot, an icon, a bar); `fill: null` is unmeasured. */
export function markFailures(marks, floor = 3) {
  const failures = []
  const unmeasured = []
  for (const m of marks) {
    const r = judge(m.fill, 1, m.backgrounds, m.image === true, m.gradient)
    if (r.reason) unmeasured.push({ path: m.path, reason: r.reason })
    else if (r.ratio < floor) failures.push({ path: m.path, ratio: twoPlaces(r.ratio) })
  }
  return { failures, unmeasured }
}

// Colour meaning. Surfaces, lines and shadows are neutral; a colour that is not neutral must be one
// of the design's families, and only where the case allows that family.

/**
 * The tokens of each colour family, by name in design/look-tokens.json. `accent` is in no family, so a
 * leftover accent fill is caught. look/1-tokens adds a test that every key exists in the real file.
 */
export const FAMILIES = Object.freeze({
  pink: Object.freeze(['accentMark', 'accentSoft']),
  green: Object.freeze(['green', 'greenSoft']),
  red: Object.freeze(['red']),
  project: Object.freeze([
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
  ]),
})

/** A colour is neutral when its largest and smallest channel differ by `tol` or less. */
export function isNeutral(rgb, tol = 3) {
  return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]) <= tol
}

const HEX6 = /^#[0-9a-f]{6}$/i

/** Each family's colours in one theme; a value that is not a 6-digit hex (a var, a colour-mix) is skipped. */
export function paletteOf(look, theme) {
  const palette = {}
  for (const [family, keys] of Object.entries(FAMILIES)) {
    palette[family] = []
    for (const key of keys) {
      const token = look.tokens[key]
      if (!token) throw new Error(`look-tokens.json has no token ${key}`)
      const value = token[theme]
      if (!HEX6.test(value)) continue
      palette[family].push([
        parseInt(value.slice(1, 3), 16),
        parseInt(value.slice(3, 5), 16),
        parseInt(value.slice(5, 7), 16),
        1,
      ])
    }
  }
  return palette
}

/** The first family (in FAMILIES order) holding a colour within 1 of each channel; null when none does. */
function familyOf(rgb, palette) {
  for (const family of Object.keys(FAMILIES)) {
    if ((palette[family] ?? []).some((c) => c.slice(0, 3).every((v, i) => Math.abs(v - rgb[i]) <= 1))) return family
  }
  return null
}

/** The strongest neutral gradient layer the colours check passes as a veil (a shine, a shade, a hatch). */
const VEIL_ALPHA = 0.4

/**
 * The colours that are neither neutral nor an allowed family member. A translucent colour is judged as it
 * shows, over its settled backgrounds. A translucent neutral gradient layer at most VEIL_ALPHA strong is a
 * veil (a shine, a shade, a hatch) with no hue of its own, so it is passed and the colour under it answers as
 * its own sample; a stronger one, or a translucent neutral in any other property, is judged as it shows. One
 * failure per path and colour, listing each property that gave it.
 */
export function offMeaning(entries, allow, palette) {
  const failures = []
  const unmeasured = []
  const byKey = new Map()
  for (const e of entries) {
    if (e.excepted) continue
    if (!e.colour) {
      unmeasured.push({ path: e.path, reason: 'a colour the tool cannot read' })
      continue
    }
    if (e.colour[3] === 0) continue
    if (e.property === 'background-image' && e.colour[3] <= VEIL_ALPHA && isNeutral(e.colour)) continue
    let shown = e.colour
    if (e.colour[3] < 1) {
      const under = settle(e.backgrounds)
      if (!under) {
        unmeasured.push({ path: e.path, reason: 'backgrounds never become opaque' })
        continue
      }
      shown = composite(e.colour, under)
    }
    const rgb = [Math.round(shown[0]), Math.round(shown[1]), Math.round(shown[2])]
    if (isNeutral(rgb)) continue
    const family = familyOf(rgb, palette)
    if (family && (allow[family] ?? []).some((selector) => e.allowedBy.includes(selector))) continue
    const colour = family ?? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
    const key = `${e.path}\u0000${colour}`
    const seen = byKey.get(key)
    if (seen) {
      if (!seen.properties.includes(e.property)) seen.properties.push(e.property)
    } else {
      const failure = { path: e.path, colour, properties: [e.property] }
      byKey.set(key, failure)
      failures.push(failure)
    }
  }
  return { failures, unmeasured }
}

// Colour vision. Two colours the eye can tell apart may look alike to someone who is colour-blind, so a
// pair is also measured as a protanope and a deuteranope would see it.

/**
 * How a protanope and a deuteranope see colour, as 3 x 3 matrices on linear sRGB. The source is Machado,
 * Oliveira and Fernandes (2009), "A Physiologically-based Model for Simulation of Color Vision Deficiency",
 * at severity 1 (full dichromacy). The values are the palette's own, and nothing here rounds them.
 */
export const CVD = Object.freeze({
  protan: Object.freeze([
    Object.freeze([0.152286, 1.052583, -0.204868]),
    Object.freeze([0.114503, 0.786281, 0.099216]),
    Object.freeze([-0.003882, -0.048116, 1.051998]),
  ]),
  deutan: Object.freeze([
    Object.freeze([0.367322, 0.860646, -0.227968]),
    Object.freeze([0.280085, 0.672501, 0.047413]),
    Object.freeze([-0.01182, 0.04294, 0.968881]),
  ]),
})

const toLinear = (c) => {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
const fromLinear = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
const clip01 = (v) => Math.min(1, Math.max(0, v))

/** The colour as `matrix` makes it look: linear sRGB times the matrix, clipped to 0..1, back to 0-255 sRGB; alpha is kept. */
export function simulate(rgb, matrix) {
  const lin = [toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2])]
  const [r, g, b] = matrix.map((row) => fromLinear(clip01(row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2])))
  return [r, g, b, rgb[3]]
}

/** A colour in OKLab (Ottosson's published matrices, sRGB, D65): lightness, then the two colour axes. */
export function oklab(rgb) {
  const r = toLinear(rgb[0])
  const g = toLinear(rgb[1])
  const b = toLinear(rgb[2])
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** The OKLab distance of two colours times 100; with `matrix`, of the two as that vision sees them. */
export function oklabDistance(x, y, matrix) {
  const [l1, a1, b1] = oklab(matrix ? simulate(x, matrix) : x)
  const [l2, a2, b2] = oklab(matrix ? simulate(y, matrix) : y)
  return 100 * Math.hypot(l1 - l2, a1 - a2, b1 - b2)
}

/** What a mark looks like for a pair: an opaque fill as itself, a translucent one over what settles under it; null when it cannot be told. */
export function cvdColour(sample) {
  if (!sample.fill || sample.image === true || sample.gradient) return null
  if (sample.fill[3] >= OPAQUE) return [...sample.fill]
  const under = settle(sample.backgrounds)
  return under ? composite(sample.fill, under) : null
}

/**
 * The pairs whose colours are too close: in normal vision by the row's `normal` target, as a protanope and as
 * a deuteranope by its `simulated` target, each judged on the unrounded distance. A row an exception names (the
 * same two selectors in either order, for every theme or for `theme` when the exception lists some) is skipped.
 */
export function pairsTooClose(rows, exceptions = [], theme) {
  const failures = []
  for (const row of rows) {
    const excepted = exceptions.some(
      (e) =>
        ((e.a === row.a && e.b === row.b) || (e.a === row.b && e.b === row.a)) &&
        (!e.themes || (theme !== undefined && e.themes.includes(theme))),
    )
    if (excepted) continue
    const tries = [
      ['normal', undefined, row.normal],
      ['protan', CVD.protan, row.simulated],
      ['deutan', CVD.deutan, row.simulated],
    ]
    for (const [vision, matrix, target] of tries) {
      const distance = oklabDistance(row.colourA, row.colourB, matrix)
      if (distance < target) failures.push({ a: row.a, b: row.b, vision, distance: Math.round(distance * 10) / 10, target })
    }
  }
  return failures
}

/**
 * Pairs of controls (`i < j`) whose boxes cross by more than `tol` both ways, unless one holds the other, or a sticky
 * or fixed bar is drawn over one of them across the whole crossing (scrolled out of view, not overlapped). Each box is
 * already only the part its scroll boxes show (collectControls), so a control scrolled out of its box crosses nothing.
 */
export function overlappingPairs(controls, tol = 0.5) {
  const out = []
  const holds = (r, c) => r.x <= c.x + tol && r.y <= c.y + tol
    && r.x + r.width >= c.x + c.width - tol && r.y + r.height >= c.y + c.height - tol
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i]
      const b = controls[j]
      if (a.excepted || b.excepted || a.within.includes(j) || b.within.includes(i)) continue
      const width = Math.min(a.box.x + a.box.width, b.box.x + b.box.width) - Math.max(a.box.x, b.box.x)
      const height = Math.min(a.box.y + a.box.height, b.box.y + b.box.height) - Math.max(a.box.y, b.box.y)
      if (!(width > tol && height > tol)) continue
      const crossing = { x: Math.max(a.box.x, b.box.x), y: Math.max(a.box.y, b.box.y), width, height }
      if ([...(a.covered ?? []), ...(b.covered ?? [])].some((r) => holds(r, crossing))) continue
      out.push({ a: a.path, b: b.path, width, height })
    }
  }
  return out
}

/**
 * Entries whose content is larger than they are on an axis that does not scroll, where that content is cut, or
 * passes an uncut edge by more than `tol`. A visible axis whose spill was not measured (`null` or missing) is judged
 * by its size alone.
 */
export function clippedText(entries, tol = 1) {
  const passes = (overflow, spill) => overflow !== 'visible' || spill === null || spill === undefined || spill > tol
  const out = []
  for (const e of entries) {
    if (e.excepted || !(e.clientWidth > 0)) continue
    const axes = []
    if (e.scrollWidth - e.clientWidth > tol && e.overflowX !== 'auto' && e.overflowX !== 'scroll' && passes(e.overflowX, e.spillX)) axes.push('x')
    if (e.scrollHeight - e.clientHeight > tol && e.overflowY !== 'auto' && e.overflowY !== 'scroll' && passes(e.overflowY, e.spillY)) axes.push('y')
    if (axes.length === 0) continue
    const { path, scrollWidth, clientWidth, scrollHeight, clientHeight } = e
    const spill = { spillX: e.spillX ?? null, spillY: e.spillY ?? null, spillByX: e.spillByX ?? null, spillByY: e.spillByY ?? null }
    out.push({ path, axes, scrollWidth, clientWidth, scrollHeight, clientHeight, ...spill })
  }
  return out
}

const FIELDS = ['x', 'y', 'width', 'height']

/** The selectors whose box differs between two readings by more than `tol`, or appeared or went. */
export function movedBoxes(before, after, tol = 0.5) {
  const out = []
  for (const selector of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = before[selector] ?? null
    const a = after[selector] ?? null
    if (b === null && a === null) continue
    if (b === null || a === null || FIELDS.some((f) => Math.abs(b[f] - a[f]) > tol)) out.push({ selector, before: b, after: a })
  }
  return out
}

/** Each write since the last `writes` step, timed from the press that started its hold: the k-th write from the k-th. */
export function timeWrites(writes, inputs) {
  return writes.map((w, k) => {
    const input = inputs[k]
    return { method: w.method, path: w.path, keepalive: w.keepalive, from: input ? input.control : null, afterMs: input ? Math.round(w.at - input.at) : null }
  })
}

export function writesProblems(writes, equals) {
  if (writes.length === equals) return []
  const n = writes.length
  const list = writes.map((w) => `${w.method} ${w.path}`).join(', ')
  return [`the page sent ${n} ${n === 1 ? 'write' : 'writes'}, not ${equals}${n > 0 ? `: ${list}` : ''}`]
}

export function fitProblems({ scrollHeight, clientHeight, inset }) {
  if (scrollHeight <= clientHeight) return []
  return [`the page scrolls by ${scrollHeight - clientHeight} px: ${scrollHeight} px of content in ${clientHeight} px${inset > 0 ? `, the window less the ${inset} px hub strip` : ''}`]
}

// Page functions. Everything below runs inside the page: no imports, no outer names.

/**
 * Counts the page's polls, records every write (a fetch whose method is not GET or HEAD) and the start of every hold
 * (a trusted click inside a control the app marks with data-press-control), and records clicks while a press is armed.
 */
export function installRecorder(win) {
  const state = { polls: 0, press: null, writes: [], inputs: [] }
  win.__lookProof = state
  const real = win.fetch
  if (typeof real === 'function') {
    win.fetch = function (input, ...rest) {
      const raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input)
      const path = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').split(/[?#]/)[0]
      if (path === '/api/items' || path === '/api/all/items') state.polls += 1
      // a write is any call whose method is not GET or HEAD: the init's method wins over a Request's, as in fetch
      const init = rest[0] && typeof rest[0] === 'object' ? rest[0] : null
      const request = input && typeof input === 'object' ? input : null
      const method = String((init && init.method) || (request && request.method) || 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') {
        const keepalive = init && init.keepalive !== undefined ? init.keepalive === true : Boolean(request && request.keepalive === true)
        state.writes.push({ method, path, at: win.performance.now(), keepalive })
      }
      return real.call(win, input, ...rest)
    }
  }
  // the start of a hold: a trusted click inside a control the app marks as writing for an ask (public/app.js pressControl)
  win.addEventListener(
    'click',
    (event) => {
      if (event.isTrusted !== true) return
      const t = event.target
      const control = t && t.closest ? t.closest('[data-press-control]') : null
      if (control) state.inputs.push({ at: win.performance.now(), control: control.getAttribute('data-press-control') })
    },
    true,
  )
  win.addEventListener(
    'click',
    (event) => {
      const press = state.press
      if (!press) return
      const t = event.target
      const el = t && t.closest ? t : null
      const classes = el && typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : []
      const inside = (node) => Boolean(el && node && node.contains(el))
      // the marked node, while it is in the document; once the page has built it again, the selector's first
      // match at the moment of the click stands for it (scripts/look-proof/README.md, "A press on a control built again")
      const rebuilt = !press.marked.isConnected
      const on = rebuilt ? win.document.querySelector(press.selector) : press.marked
      // a label's control, read now (the page may have built it again under a label that stayed): the click the
      // browser sends it when the label is clicked
      const control = on && on.tagName === 'LABEL' ? on.control : null
      press.clicks.push({
        landed: inside(on),
        control: inside(control),
        rebuilt,
        trusted: event.isTrusted === true,
        target: el ? el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + classes.map((c) => '.' + c).join('') : String(t),
      })
    },
    true,
  )
}

/**
 * Marks the first match of `selector`, arms the recorder and aims at that match, all in one call, so no page script
 * can run between the mark and the aim (scripts/look-proof/README.md, "A press on a control built again"). A label's
 * control is not marked: the recorder reads it at the click. `{ marked: false }` when nothing matches, and nothing is
 * armed; otherwise `aim` is the match's centre in viewport pixels and whether that point is on it, or null for an
 * empty box.
 */
export function armPress(win, selector) {
  const state = win.__lookProof
  if (!state) throw new Error('look-proof recorder is not installed')
  for (const old of win.document.querySelectorAll('[data-look-proof-press]')) old.removeAttribute('data-look-proof-press')
  const el = win.document.querySelector(selector)
  if (!el) {
    state.press = null
    return { marked: false }
  }
  el.setAttribute('data-look-proof-press', '')
  state.press = { clicks: [], selector, marked: el }
  if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
  const r = el.getBoundingClientRect()
  if (!(r.width > 0 && r.height > 0)) return { marked: true, aim: null }
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const top = win.document.elementFromPoint(x, y)
  return { marked: true, aim: { x, y, hit: Boolean(top) && (top === el || el.contains(top)) } }
}

/** The first match's centre in viewport pixels, and whether that point is on it; null when nothing matches or its box is empty. */
export function aimHover(win, selector) {
  const el = win.document.querySelector(selector)
  if (!el) return null
  if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
  const r = el.getBoundingClientRect()
  if (!(r.width > 0 && r.height > 0)) return null
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const top = win.document.elementFromPoint(x, y)
  return { x, y, hit: Boolean(top) && (top === el || el.contains(top)) }
}

/** Whether the first match is under the pointer, as the page's own :hover says; false when nothing matches. */
export function isHovered(win, selector) {
  const el = win.document.querySelector(selector)
  return el ? el.matches(':hover') : false
}

/**
 * What the armed press recorded; clears the mark and disarms. `landed` means exactly one click, on the mark, or,
 * when the marked node had left the document by the time of the click, on the selector's first match then (and
 * `rebuilt` is true, present only then); `trusted` that this click came from real input, not a page script. A
 * click on the label's control (read at the click) that directly follows a landed click on the label is the
 * browser's own, and counts as part of that press.
 */
export function pressResult(win) {
  const state = win.__lookProof
  const recorded = state && state.press ? state.press.clicks : []
  if (state) state.press = null
  for (const old of win.document.querySelectorAll('[data-look-proof-press]')) old.removeAttribute('data-look-proof-press')
  const clicks = recorded.filter((c, i) => !(c.control && i > 0 && recorded[i - 1].landed && !recorded[i - 1].control))
  const landed = clicks.length === 1 && clicks[0].landed
  const r = { clicks: clicks.length, landed, trusted: landed && clicks[0].trusted, target: clicks.length ? clicks[0].target : null }
  if (landed && clicks[0].rebuilt) r.rebuilt = true
  return r
}

/**
 * The writes and the hold starts the recorder holds, and empties both, so two `writes` steps never count one write twice.
 * Throws when the recorder is not installed.
 */
export function takeWrites(win) {
  const state = win.__lookProof
  if (!state) throw new Error('look-proof recorder is not installed')
  const out = { writes: state.writes, inputs: state.inputs }
  state.writes = []
  state.inputs = []
  return out
}

/**
 * Every rendered, visible piece of text under `scope`, one sample per element that holds it and one per `::before`
 * or `::after` that draws words (every element under the scope, the root included, is a host for both, whether or
 * not it holds text; a hidden or fully transparent one is skipped). A pseudo-element's path is its host's path
 * plus `::before` or `::after`, and its words are its `content`: quoted strings and `attr()` values, nothing else.
 * Each sample has the colour as bytes (text fill, alpha included), the opacity of the element and its ancestors
 * (times a pseudo-element's own), and the backgrounds from the element up to the first opaque one (from a
 * pseudo-element's own background, then its host's). The first gradient met on the way is `gradient` (its colour
 * stops, and `at`, how many backgrounds lie nearer); `image` is set when a second gradient, or an image or a
 * gradient that cannot be read, is met.
 * `exceptions` are `{ selector }` objects or plain selectors; text inside a match is `excepted`. One that ends in
 * `::before` or `::after` excepts only that pseudo-element of an element it matches.
 */
export function collectTexts(win, scope, exceptions) {
  const doc = win.document
  // what is clipped away entirely paints nothing (the screen-reader-only pattern, .visually-hidden): a clip-path
  // inset() of 50% or more on every side, or the legacy clip rect(0, 0, 0, 0) on an absolute or fixed box, on the
  // element or an ancestor. Chrome 159 writes them `inset(50%)` and `rect(0px, 0px, 0px, 0px)`
  const away = new Map()
  const clippedAway = (el) => {
    if (!el) return false
    if (!away.has(el)) {
      const cs = win.getComputedStyle(el)
      const inset = /^inset\(([\d.]+%(?: [\d.]+%){0,3})(?: round [^)]*)?\)$/.exec(cs.clipPath || '')
      away.set(el, (inset !== null && inset[1].split(' ').every((side) => parseFloat(side) >= 50))
        || (/^(absolute|fixed)$/.test(cs.position) && String(cs.clip || '').replace(/\s/g, '') === 'rect(0px,0px,0px,0px)')
        || clippedAway(el.parentElement))
    }
    return away.get(el)
  }
  // Chrome gives the content of a closed <details> a box but does not render it; checkVisibility() says so
  // (false under content-visibility: hidden). A page without it (jsdom) has no layout to skip.
  const rendered = (el) => (typeof el.checkVisibility !== 'function' || el.checkVisibility()) && !clippedAway(el)
  const ctx = (() => {
    const c = doc.createElement('canvas')
    c.width = 1
    c.height = 1
    return c.getContext('2d', { willReadFrequently: true })
  })()
  // a colour in any form the page computes (rgb, color(srgb ...), ...) as [r, g, b, alpha 0-1]
  const bytes = (value) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#010203'
    ctx.fillStyle = value
    if (ctx.fillStyle === '#010203' && value !== '#010203') return null
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  // the colour tokens of a computed gradient (this copy repeats gradientStops): null unless every layer is linear
  const stopsOf = (css) => {
    const layers = []
    let depth = 0
    let start = 0
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '(') depth++
      else if (css[i] === ')') depth--
      else if (css[i] === ',' && depth === 0) {
        layers.push(css.slice(start, i))
        start = i + 1
      }
    }
    layers.push(css.slice(start))
    const found = []
    for (const layer of layers) {
      const body = layer.trim()
      if (!/^(?:repeating-)?linear-gradient\(/.test(body)) return null
      const tokens = body.match(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-fA-F]{3,8}\b|\btransparent\b/g)
      if (!tokens) return null
      found.push(...tokens)
    }
    return found
  }
  // the words a computed `content` draws (this copy repeats collectMarks' and collectColours'): each quoted string
  // unquoted, each attr(name) as the host's attribute; counter(), url(), open-quote and the alt text after "/" draw none
  const wordsOf = (content, el) => {
    let out = ''
    let i = 0
    while (i < content.length) {
      const c = content[i]
      if (c === '"' || c === "'") {
        for (i++; i < content.length && content[i] !== c; i++) {
          if (content[i] === '\\' && i + 1 < content.length) {
            i++
            out += content[i] === '"' || content[i] === "'" ? content[i] : '\\' + content[i]
          } else out += content[i]
        }
        i++
      } else if (c === '/') break
      else if (/[\w-]/.test(c)) {
        const name = /^[\w-]+/.exec(content.slice(i))[0]
        const attr = /^attr\(\s*([^\s,)]+)[^)]*\)/i.exec(content.slice(i))
        if (attr) {
          out += el.getAttribute(attr[1]) ?? ''
          i += attr[0].length
          continue
        }
        i += name.length
        if (content[i] === '(') {
          for (let depth = 0; i < content.length; i++) {
            if (content[i] === '(') depth++
            else if (content[i] === ')' && --depth === 0) {
              i++
              break
            }
          }
        }
      } else i++
    }
    return out.replace(/\s+/g, ' ').trim()
  }
  // a host's ::before or ::after that is drawn, with its style, own opacity and words; null when it has no content
  // or is hidden or fully transparent itself
  const pseudoOf = (el, which) => {
    const style = win.getComputedStyle(el, which)
    const content = style.content
    if (!content || content === 'none' || content === 'normal' || style.display === 'none' || style.visibility === 'hidden') return null
    const opacity = Number(style.opacity)
    if (!(opacity > 0)) return null
    return { style, opacity, words: wordsOf(content, el) }
  }
  // the selector before a trailing ::before or ::after (`*` stands for an empty or open-ended one), and that suffix
  const splitPseudo = (s) => {
    const m = /::(before|after)\s*$/i.exec(s)
    if (!m) return { base: s, which: null }
    const base = s.slice(0, m.index)
    return { base: /(^|[\s>+~])$/.test(base) ? base + '*' : base, which: '::' + m[1].toLowerCase() }
  }
  const selectors = (exceptions || []).map((e) => splitPseudo(typeof e === 'string' ? e : e.selector))
  // a suffixed selector takes in only that pseudo-element of an element it matches; any other, what lies inside a match
  const excepted = (el, which) =>
    selectors.some(({ base, which: only }) => {
      try {
        return only ? only === which && el.matches(base) : el.closest(base) !== null
      } catch {
        return false
      }
    })
  const segment = (el) => {
    const raw = el.className && typeof el.className === 'object' ? el.className.baseVal : el.className
    const classes = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean).slice(0, 2) : []
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + classes.map((c) => '.' + c).join('')
  }
  const pathOf = (el) => {
    const parts = []
    for (let e = el; e && e !== doc.body && e !== doc.documentElement && parts.length < 4; e = e.parentElement) parts.unshift(segment(e))
    return parts.join(' > ')
  }
  // the backgrounds from `first` (a pseudo-element's own style), then from `el` upward, nearest first
  const backdrop = (first, el) => {
    const backgrounds = []
    let image = false
    let gradient = null
    // takes one style's background; true when the walk ends there
    const take = (s) => {
      if (s.backgroundImage && s.backgroundImage !== 'none') {
        // the first gradient is measured at its stops; a second one, or one that cannot be read, is an image
        const tokens = gradient ? null : stopsOf(s.backgroundImage)
        const stops = tokens && tokens.length ? tokens.map(bytes) : null
        if (!stops || stops.includes(null)) {
          image = true
          return true
        }
        gradient = { at: backgrounds.length, stops }
      }
      const bg = bytes(s.backgroundColor)
      if (bg && bg[3] > 0) backgrounds.push(bg)
      return Boolean(bg && bg[3] >= 1)
    }
    if (!(first && take(first))) for (let e = el; e; e = e.parentElement) if (take(win.getComputedStyle(e))) break
    return { backgrounds, image, gradient }
  }
  const held = new Map()
  const found = new Set()
  for (const root of doc.querySelectorAll(scope)) {
    found.add(root)
    for (const el of root.querySelectorAll('*')) found.add(el)
    const walker = doc.createTreeWalker(root, 4)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim()
      const parent = node.parentElement
      if (!text || !parent || /^(script|style|noscript|template)$/i.test(parent.tagName)) continue
      held.set(parent, held.has(parent) ? held.get(parent) + ' ' + text : text)
    }
  }
  const out = []
  for (const el of found) {
    const text = held.get(el)
    const before = pseudoOf(el, '::before')
    const after = pseudoOf(el, '::after')
    if (!text && !before?.words && !after?.words) continue
    const cs = win.getComputedStyle(el)
    const r = el.getBoundingClientRect()
    if (cs.display === 'none' || cs.visibility === 'hidden' || !(r.width > 0 && r.height > 0) || !rendered(el)) continue
    let opacity = 1
    for (let e = el; e; e = e.parentElement) opacity *= Number(win.getComputedStyle(e).opacity)
    if (!(opacity > 0)) continue
    const sample = (which, words, style, own) => ({
      path: pathOf(el) + (which ?? ''),
      text: words.slice(0, 80),
      color: bytes(style.webkitTextFillColor || style.color),
      opacity: opacity * own,
      ...backdrop(which ? style : null, el),
      excepted: excepted(el, which),
    })
    if (before?.words) out.push(sample('::before', before.words, before.style, before.opacity))
    if (text) out.push(sample(null, text, cs, 1))
    if (after?.words) out.push(sample('::after', after.words, after.style, after.opacity))
  }
  return out
}

/**
 * Ruling C106, a boxed mark: the width of each match of `selector` the page draws (not under display: none, as the
 * browser's own checkVisibility says; every match where it is missing), to a tenth of a px, in document order.
 * It is sent into the page on its own, so it reaches for no outer name.
 */
export function drawnOf(win, selector) {
  return [...win.document.querySelectorAll(selector)].filter((el) => typeof el.checkVisibility !== 'function' || el.checkVisibility())
    .map((el) => Math.round(el.getBoundingClientRect().width * 10) / 10)
}

/**
 * The fill of each element a selector in `selectors` matches, with the backgrounds behind it: an SVG
 * shape's fill (or stroke), else an HTML element's background, else its border, else its text colour;
 * `fill: null` when it has none. The opacity of the element and its ancestors is folded into the alpha.
 * A selector ending in `::before` or `::after` reads that pseudo-element of each element the part before it
 * matches (its background, else its border, else its words' colour; its own opacity folded in too), laid over
 * the backgrounds from its host up; a hidden or fully transparent one, or one with no content, is skipped.
 */
export function collectMarks(win, selectors) {
  const doc = win.document
  // what is clipped away entirely paints nothing (the screen-reader-only pattern, .visually-hidden): a clip-path
  // inset() of 50% or more on every side, or the legacy clip rect(0, 0, 0, 0) on an absolute or fixed box, on the
  // element or an ancestor. Chrome 159 writes them `inset(50%)` and `rect(0px, 0px, 0px, 0px)`
  const away = new Map()
  const clippedAway = (el) => {
    if (!el) return false
    if (!away.has(el)) {
      const cs = win.getComputedStyle(el)
      const inset = /^inset\(([\d.]+%(?: [\d.]+%){0,3})(?: round [^)]*)?\)$/.exec(cs.clipPath || '')
      away.set(el, (inset !== null && inset[1].split(' ').every((side) => parseFloat(side) >= 50))
        || (/^(absolute|fixed)$/.test(cs.position) && String(cs.clip || '').replace(/\s/g, '') === 'rect(0px,0px,0px,0px)')
        || clippedAway(el.parentElement))
    }
    return away.get(el)
  }
  const rendered = (el) => (typeof el.checkVisibility !== 'function' || el.checkVisibility()) && !clippedAway(el)
  const ctx = (() => {
    const c = doc.createElement('canvas')
    c.width = 1
    c.height = 1
    return c.getContext('2d', { willReadFrequently: true })
  })()
  const bytes = (value) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#010203'
    ctx.fillStyle = value
    if (ctx.fillStyle === '#010203' && value !== '#010203') return null
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  // the colour tokens of a computed gradient (this copy repeats gradientStops): null unless every layer is linear
  const stopsOf = (css) => {
    const layers = []
    let depth = 0
    let start = 0
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '(') depth++
      else if (css[i] === ')') depth--
      else if (css[i] === ',' && depth === 0) {
        layers.push(css.slice(start, i))
        start = i + 1
      }
    }
    layers.push(css.slice(start))
    const found = []
    for (const layer of layers) {
      const body = layer.trim()
      if (!/^(?:repeating-)?linear-gradient\(/.test(body)) return null
      const tokens = body.match(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-fA-F]{3,8}\b|\btransparent\b/g)
      if (!tokens) return null
      found.push(...tokens)
    }
    return found
  }
  // the words a computed `content` draws (this copy repeats collectTexts')
  const wordsOf = (content, el) => {
    let out = ''
    let i = 0
    while (i < content.length) {
      const c = content[i]
      if (c === '"' || c === "'") {
        for (i++; i < content.length && content[i] !== c; i++) {
          if (content[i] === '\\' && i + 1 < content.length) {
            i++
            out += content[i] === '"' || content[i] === "'" ? content[i] : '\\' + content[i]
          } else out += content[i]
        }
        i++
      } else if (c === '/') break
      else if (/[\w-]/.test(c)) {
        const name = /^[\w-]+/.exec(content.slice(i))[0]
        const attr = /^attr\(\s*([^\s,)]+)[^)]*\)/i.exec(content.slice(i))
        if (attr) {
          out += el.getAttribute(attr[1]) ?? ''
          i += attr[0].length
          continue
        }
        i += name.length
        if (content[i] === '(') {
          for (let depth = 0; i < content.length; i++) {
            if (content[i] === '(') depth++
            else if (content[i] === ')' && --depth === 0) {
              i++
              break
            }
          }
        }
      } else i++
    }
    return out.replace(/\s+/g, ' ').trim()
  }
  // a host's ::before or ::after that is drawn (this copy repeats collectTexts')
  const pseudoOf = (el, which) => {
    const style = win.getComputedStyle(el, which)
    const content = style.content
    if (!content || content === 'none' || content === 'normal' || style.display === 'none' || style.visibility === 'hidden') return null
    const opacity = Number(style.opacity)
    if (!(opacity > 0)) return null
    return { style, opacity, words: wordsOf(content, el) }
  }
  // the selector before a trailing ::before or ::after (this copy repeats collectTexts')
  const splitPseudo = (s) => {
    const m = /::(before|after)\s*$/i.exec(s)
    if (!m) return { base: s, which: null }
    const base = s.slice(0, m.index)
    return { base: /(^|[\s>+~])$/.test(base) ? base + '*' : base, which: '::' + m[1].toLowerCase() }
  }
  const segment = (el) => {
    const raw = el.className && typeof el.className === 'object' ? el.className.baseVal : el.className
    const classes = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean).slice(0, 2) : []
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + classes.map((c) => '.' + c).join('')
  }
  const pathOf = (el) => {
    const parts = []
    for (let e = el; e && e !== doc.body && e !== doc.documentElement && parts.length < 4; e = e.parentElement) parts.unshift(segment(e))
    return parts.join(' > ')
  }
  // what is read already, by element and suffix ('' for the element itself), so a host and its pseudo-element both count
  const seen = new Map()
  const out = []
  for (const selector of selectors) {
    const { base, which } = splitPseudo(selector)
    for (const el of doc.querySelectorAll(base)) {
      const done = seen.get(el) ?? new Set()
      if (done.has(which ?? '')) continue
      done.add(which ?? '')
      seen.set(el, done)
      const host = win.getComputedStyle(el)
      const r = el.getBoundingClientRect()
      if (host.display === 'none' || host.visibility === 'hidden' || !(r.width > 0 && r.height > 0) || !rendered(el)) continue
      let opacity = 1
      for (let e = el; e; e = e.parentElement) opacity *= Number(win.getComputedStyle(e).opacity)
      if (!(opacity > 0)) continue
      const pseudo = which ? pseudoOf(el, which) : null
      if (which && !pseudo) continue
      const cs = pseudo ? pseudo.style : host
      if (pseudo) opacity *= pseudo.opacity
      let fill = null
      if (!pseudo && el instanceof win.SVGElement) {
        fill = cs.fill && cs.fill !== 'none' ? bytes(cs.fill) : cs.stroke && cs.stroke !== 'none' ? bytes(cs.stroke) : null
      } else {
        const bg = bytes(cs.backgroundColor)
        const border = parseFloat(cs.borderTopWidth) > 0 ? bytes(cs.borderTopColor) : null
        const words = pseudo ? pseudo.words : (el.textContent || '').trim()
        if (bg && bg[3] > 0) fill = bg
        else if (border && border[3] > 0) fill = border
        else if (words) fill = bytes(cs.webkitTextFillColor || cs.color)
      }
      if (fill && fill[3] === 0) fill = null
      if (fill) fill = [fill[0], fill[1], fill[2], fill[3] * opacity]
      const backgrounds = []
      let image = false
      let gradient = null
      // an element's mark lies over its parent; a pseudo-element's is drawn on its host
      for (let e = pseudo ? el : el.parentElement; e; e = e.parentElement) {
        const s = win.getComputedStyle(e)
        if (s.backgroundImage && s.backgroundImage !== 'none') {
          const tokens = gradient ? null : stopsOf(s.backgroundImage)
          const stops = tokens && tokens.length ? tokens.map(bytes) : null
          if (!stops || stops.includes(null)) {
            image = true
            break
          }
          gradient = { at: backgrounds.length, stops }
        }
        const bg = bytes(s.backgroundColor)
        if (bg && bg[3] > 0) backgrounds.push(bg)
        if (bg && bg[3] >= 1) break
      }
      out.push({ path: pathOf(el) + (which ?? ''), fill, backgrounds, image, gradient })
    }
  }
  return out
}

/**
 * Every colour the page paints under `scope` (the root included), one sample per element and property: its
 * background colour and gradient colours, each drawn border, a drawn outline, the colour of its own words, its text
 * and box shadows, and an SVG shape's fill and stroke. Each colour is read as bytes, with the opacity of the element
 * and its ancestors folded into its alpha, and carries the backgrounds it is laid over, nearest first: the
 * background colours upward until one is opaque, from the parent for a fill or a box shadow (which lie under the
 * element), from the element itself for what is drawn on it, from the nearest HTML ancestor for an SVG shape.
 * A checkbox, radio, range or progress bar whose `accent-color` is not `auto` gives that colour too, checked or
 * not, over its own background chain: the browser tints the control with it, which no other property shows.
 * Background images are not part of that chain. `allowedBy` is each selector of `allowSelectors` that matches the
 * element or an ancestor; `exceptions` mark samples `excepted` as in collectTexts.
 * Each element's `::before` and `::after` give the same samples from their own style (its words when its content
 * draws any), with their own opacity folded in too and a path ending in the suffix; a hidden or fully transparent
 * one is skipped. Its fill and box shadow lie over its host's chain, from the host itself; the rest over its own
 * background, then that chain. A selector ending in `::before` or `::after`, in `allowSelectors` or `exceptions`,
 * takes in only that pseudo-element of an element it matches; any other takes in a pseudo-element by its host.
 */
export function collectColours(win, scope, allowSelectors, exceptions) {
  const doc = win.document
  // what is clipped away entirely paints nothing (the screen-reader-only pattern, .visually-hidden): a clip-path
  // inset() of 50% or more on every side, or the legacy clip rect(0, 0, 0, 0) on an absolute or fixed box, on the
  // element or an ancestor. Chrome 159 writes them `inset(50%)` and `rect(0px, 0px, 0px, 0px)`
  const away = new Map()
  const clippedAway = (el) => {
    if (!el) return false
    if (!away.has(el)) {
      const cs = win.getComputedStyle(el)
      const inset = /^inset\(([\d.]+%(?: [\d.]+%){0,3})(?: round [^)]*)?\)$/.exec(cs.clipPath || '')
      away.set(el, (inset !== null && inset[1].split(' ').every((side) => parseFloat(side) >= 50))
        || (/^(absolute|fixed)$/.test(cs.position) && String(cs.clip || '').replace(/\s/g, '') === 'rect(0px,0px,0px,0px)')
        || clippedAway(el.parentElement))
    }
    return away.get(el)
  }
  const rendered = (el) => (typeof el.checkVisibility !== 'function' || el.checkVisibility()) && !clippedAway(el)
  const ctx = (() => {
    const c = doc.createElement('canvas')
    c.width = 1
    c.height = 1
    return c.getContext('2d', { willReadFrequently: true })
  })()
  const bytes = (value) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#010203'
    ctx.fillStyle = value
    if (ctx.fillStyle === '#010203' && value !== '#010203') return null
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  // the colour tokens in a computed value (a gradient, a shadow list), with any url(...) taken out first
  const tokensOf = (css) =>
    String(css || '')
      .replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, '')
      .match(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-fA-F]{3,8}\b|\btransparent\b/g) || []
  // the words a computed `content` draws (this copy repeats collectTexts')
  const wordsOf = (content, el) => {
    let out = ''
    let i = 0
    while (i < content.length) {
      const c = content[i]
      if (c === '"' || c === "'") {
        for (i++; i < content.length && content[i] !== c; i++) {
          if (content[i] === '\\' && i + 1 < content.length) {
            i++
            out += content[i] === '"' || content[i] === "'" ? content[i] : '\\' + content[i]
          } else out += content[i]
        }
        i++
      } else if (c === '/') break
      else if (/[\w-]/.test(c)) {
        const name = /^[\w-]+/.exec(content.slice(i))[0]
        const attr = /^attr\(\s*([^\s,)]+)[^)]*\)/i.exec(content.slice(i))
        if (attr) {
          out += el.getAttribute(attr[1]) ?? ''
          i += attr[0].length
          continue
        }
        i += name.length
        if (content[i] === '(') {
          for (let depth = 0; i < content.length; i++) {
            if (content[i] === '(') depth++
            else if (content[i] === ')' && --depth === 0) {
              i++
              break
            }
          }
        }
      } else i++
    }
    return out.replace(/\s+/g, ' ').trim()
  }
  // a host's ::before or ::after that is drawn (this copy repeats collectTexts')
  const pseudoOf = (el, which) => {
    const style = win.getComputedStyle(el, which)
    const content = style.content
    if (!content || content === 'none' || content === 'normal' || style.display === 'none' || style.visibility === 'hidden') return null
    const opacity = Number(style.opacity)
    if (!(opacity > 0)) return null
    return { style, opacity, words: wordsOf(content, el) }
  }
  // the selector before a trailing ::before or ::after (this copy repeats collectTexts')
  const splitPseudo = (s) => {
    const m = /::(before|after)\s*$/i.exec(s)
    if (!m) return { base: s, which: null }
    const base = s.slice(0, m.index)
    return { base: /(^|[\s>+~])$/.test(base) ? base + '*' : base, which: '::' + m[1].toLowerCase() }
  }
  // whether `selector` takes in `el` (which: null) or its `which` pseudo-element
  const takesIn = (selector, el, which) => {
    const { base, which: only } = splitPseudo(selector)
    try {
      return only ? only === which && el.matches(base) : el.closest(base) !== null
    } catch {
      return false
    }
  }
  const exceptionSelectors = (exceptions || []).map((e) => (typeof e === 'string' ? e : e.selector))
  const segment = (el) => {
    const raw = el.className && typeof el.className === 'object' ? el.className.baseVal : el.className
    const classes = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean).slice(0, 2) : []
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + classes.map((c) => '.' + c).join('')
  }
  const pathOf = (el) => {
    const parts = []
    for (let e = el; e && e !== doc.body && e !== doc.documentElement && parts.length < 4; e = e.parentElement) parts.unshift(segment(e))
    return parts.join(' > ')
  }
  const styles = new Map()
  const styleOf = (el) => {
    if (!styles.has(el)) styles.set(el, win.getComputedStyle(el))
    return styles.get(el)
  }
  // the background colours from `el` upward until one is opaque, nearest first; each element's is read once
  const chains = new Map()
  const chainOf = (el) => {
    if (!el) return []
    if (chains.has(el)) return chains.get(el)
    const bg = bytes(styleOf(el).backgroundColor)
    const own = bg && bg[3] > 0 ? [bg] : []
    const chain = bg && bg[3] >= 1 ? own : [...own, ...chainOf(el.parentElement)]
    chains.set(el, chain)
    return chain
  }
  const opacities = new Map()
  const opacityOf = (el) => {
    if (!el) return 1
    if (!opacities.has(el)) opacities.set(el, Number(styleOf(el).opacity) * opacityOf(el.parentElement))
    return opacities.get(el)
  }
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && (n.nodeValue || '').trim() !== '')
  const drawn = (width, style) => parseFloat(width) > 0 && style !== 'none' && style !== 'hidden'
  const SHAPES = /^(path|circle|rect|line|polyline|polygon|ellipse|text|tspan|textPath)$/i
  // the controls a browser tints with `accent-color`: the checkbox, radio, range and progress bar
  const ACCENTED = /^(checkbox|radio|range)$/i
  const accented = (el) => (el.tagName === 'INPUT' && ACCENTED.test(el.type)) || el.tagName === 'PROGRESS'

  const found = new Set()
  for (const root of doc.querySelectorAll(scope)) {
    found.add(root)
    for (const el of root.querySelectorAll('*')) found.add(el)
  }
  const out = []
  // one sample adder for an element (which: null) or one of its pseudo-elements
  const adder = (el, which, opacity) => {
    const path = pathOf(el) + (which ?? '')
    const allowedBy = (allowSelectors || []).filter((s) => takesIn(s, el, which))
    const excepted = exceptionSelectors.some((s) => takesIn(s, el, which))
    return (property, value, backgrounds) => {
      const c = bytes(value)
      out.push({ path, property, colour: c && [c[0], c[1], c[2], c[3] * opacity], backgrounds, allowedBy, excepted })
    }
  }
  // the samples of one style: its fill and box shadow over `under`, the rest over `on`
  const paint = (add, cs, under, on, words) => {
    const bg = bytes(cs.backgroundColor)
    if (bg && bg[3] > 0) add('background-color', cs.backgroundColor, under)
    if (cs.backgroundImage && cs.backgroundImage !== 'none') for (const t of tokensOf(cs.backgroundImage)) add('background-image', t, on)
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const cap = side[0].toUpperCase() + side.slice(1)
      if (drawn(cs[`border${cap}Width`], cs[`border${cap}Style`])) add(`border-${side}-color`, cs[`border${cap}Color`], on)
    }
    if (drawn(cs.outlineWidth, cs.outlineStyle)) add('outline-color', cs.outlineColor, on)
    if (words) add('color', cs.webkitTextFillColor || cs.color, on)
    for (const t of tokensOf(cs.textShadow)) add('text-shadow', t, on)
    for (const t of tokensOf(cs.boxShadow)) add('box-shadow', t, under)
  }
  for (const el of found) {
    const cs = styleOf(el)
    const r = el.getBoundingClientRect()
    if (cs.display === 'none' || cs.visibility === 'hidden' || !(r.width > 0 && r.height > 0) || !rendered(el)) continue
    const opacity = opacityOf(el)
    if (!(opacity > 0)) continue
    const add = adder(el, null, opacity)
    const svg = typeof win.SVGElement === 'function' && el instanceof win.SVGElement
    if (svg && SHAPES.test(el.tagName)) {
      let html = el.parentElement
      while (html && html instanceof win.SVGElement) html = html.parentElement
      for (const property of ['fill', 'stroke']) {
        const value = cs[property]
        if (value && value !== 'none' && !/^url\(/.test(value)) add(property, value, chainOf(html))
      }
    }
    // an SVG shape's words are painted with its fill, read above
    paint(add, cs, chainOf(el.parentElement), chainOf(el), !svg && ownText(el))
    // checked or not: an unchecked box shows its accent as soon as it is ticked
    if (accented(el) && cs.accentColor && cs.accentColor !== 'auto') add('accent-color', cs.accentColor, chainOf(el))
    for (const which of ['::before', '::after']) {
      const pseudo = pseudoOf(el, which)
      if (!pseudo) continue
      const host = chainOf(el)
      const own = bytes(pseudo.style.backgroundColor)
      const on = !own || !(own[3] > 0) ? host : own[3] >= 1 ? [own] : [own, ...host]
      paint(adder(el, which, opacity * pseudo.opacity), pseudo.style, host, on, pseudo.words !== '')
    }
  }
  return out
}

/**
 * The controls under `scope` that are rendered, shown and inside the viewport, with their boxes (viewport
 * pixels), `within` (the indices of the other controls that contain each one) and `excepted`. A box is the part of
 * the control its clipping ancestors show: from its parent up to body, each ancestor whose overflow on an axis is not
 * `visible` cuts it there by its padding box (an absolutely positioned control only by ancestors on its
 * containing-block chain; nothing above a fixed box cuts it). A control cut away entirely is not returned, and
 * `covered` is read on the shown part.
 * `covered`: the parts of its box that a bar draws over (by `elementFromPoint` at each part's centre) while the control
 * is hidden, not overlapped: under a sticky bar once something that holds the bar scrolled; under a fixed bar while a
 * scroll can still bring it whole into the band between that bar and the nearest other painting bar across its x range,
 * and for a scroll box other than the page into the part of that band inside the box's padding box (a control no scroll
 * frees, at the page's end, inside another fixed panel or in a box shown too little beside the bar, is overlapped). A bar is not a control,
 * holds no part of it, and paints by its own layers: what a control inside it paints does not count; none where the
 * page has no `elementFromPoint`.
 */
export function collectControls(win, scope, exceptions) {
  const doc = win.document
  // what is clipped away entirely paints nothing (the screen-reader-only pattern, .visually-hidden): a clip-path
  // inset() of 50% or more on every side, or the legacy clip rect(0, 0, 0, 0) on an absolute or fixed box, on the
  // element or an ancestor. Chrome 159 writes them `inset(50%)` and `rect(0px, 0px, 0px, 0px)`
  const away = new Map()
  const clippedAway = (el) => {
    if (!el) return false
    if (!away.has(el)) {
      const cs = win.getComputedStyle(el)
      const inset = /^inset\(([\d.]+%(?: [\d.]+%){0,3})(?: round [^)]*)?\)$/.exec(cs.clipPath || '')
      away.set(el, (inset !== null && inset[1].split(' ').every((side) => parseFloat(side) >= 50))
        || (/^(absolute|fixed)$/.test(cs.position) && String(cs.clip || '').replace(/\s/g, '') === 'rect(0px,0px,0px,0px)')
        || clippedAway(el.parentElement))
    }
    return away.get(el)
  }
  const rendered = (el) => (typeof el.checkVisibility !== 'function' || el.checkVisibility()) && !clippedAway(el)
  const controls = 'button, a[href], input, textarea, select, [role=tab], [role=button]'
  const CLEAR = /^transparent$|^rgba\(.*,\s*0\)$|\/\s*0\)$/
  // sticky and fixed elements that could hide a control: shown, rendered, with a box, and not controls themselves
  const bars = typeof doc.elementFromPoint !== 'function' ? [] : [...doc.body.querySelectorAll('*')].filter((b) => {
    const cs = win.getComputedStyle(b)
    if (!/^(sticky|fixed)$/.test(cs.position) || cs.display === 'none' || cs.visibility === 'hidden') return false
    if (b.matches(controls) || !rendered(b)) return false
    const q = b.getBoundingClientRect()
    return q.width > 0 && q.height > 0
  })
  // something under a sticky bar scrolled: an ancestor of the control with a scroll offset that holds the bar
  const scrolledUnder = (el, bar) => {
    for (let e = el.parentElement; e; e = e.parentElement) if ((e.scrollTop > 0 || e.scrollLeft > 0) && e.contains(bar)) return true
    return false
  }
  // from what was hit up to the bar, nothing is invisible and something paints a background. A bar paints by its own
  // layers; what a control inside it paints does not count (a floating button in a wrapper that paints nothing does
  // not make the wrapper a bar), while a bar that sits inside a link or a [role=button] keeps its own paint
  const paints = (hit, bar) => {
    let painted = false
    for (let e = hit; e; e = e.parentElement) {
      const cs = win.getComputedStyle(e)
      if (Number(cs.opacity) === 0) return false
      const c = e.closest(controls)
      if ((!c || !bar.contains(c)) && (!CLEAR.test(cs.backgroundColor) || cs.backgroundImage !== 'none')) painted = true
      if (e === bar) return painted
    }
    return false
  }
  const coveredOf = (el, r) => bars.flatMap((bar) => {
    if (bar.contains(el) || el.contains(bar)) return []
    const q = bar.getBoundingClientRect()
    const left = Math.max(r.left, q.left, 0)
    const top = Math.max(r.top, q.top, 0)
    const right = Math.min(r.right, q.right, win.innerWidth)
    const bottom = Math.min(r.bottom, q.bottom, win.innerHeight)
    if (!(right > left && bottom > top)) return []
    if (!(win.getComputedStyle(bar).position === 'sticky' ? scrolledUnder(el, bar) : canClear(el, r, bar))) return []
    const hit = doc.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    return hit && bar.contains(hit) && paints(hit, bar) ? [{ x: left, y: top, width: right - left, height: bottom - top }] : []
  })
  // the ancestors that can clip or scroll a control: from its parent up to body, an absolute box skipping static ones
  // (not on its containing-block chain), nothing above a fixed box, and no display: contents wrapper (it has no box);
  // `mode` is the last position read, so 'fixed' means the page cannot scroll the control. Positions only: a
  // transformed ancestor is not taken as a containing block
  const clipChain = (el) => {
    const chain = []
    let mode = win.getComputedStyle(el).position
    for (let a = el.parentElement; a && a !== doc.body && a !== doc.documentElement; a = a.parentElement) {
      if (mode === 'fixed') break
      const cs = win.getComputedStyle(a)
      if (mode === 'absolute' && cs.position === 'static') continue
      if (cs.display !== 'contents') chain.push({ a, cs })
      mode = cs.position
    }
    return { chain, mode }
  }
  // the part of `r` (the control's rect) that its clipping ancestors show, by each one's padding box on each axis whose
  // overflow is not visible; with `stop`, only the ancestors below that one
  const shownPart = (el, r, stop) => {
    let [left, top, right, bottom] = [r.left, r.top, r.right, r.bottom]
    for (const { a, cs } of clipChain(el).chain) {
      if (a === stop) break
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
      const q = a.getBoundingClientRect()
      const edge = (side) => parseFloat(cs[`border${side}Width`]) || 0
      if (cs.overflowX !== 'visible') {
        left = Math.max(left, q.left + edge('Left'))
        right = Math.min(right, q.right - edge('Right'))
      }
      if (cs.overflowY !== 'visible') {
        top = Math.max(top, q.top + edge('Top'))
        bottom = Math.min(bottom, q.bottom - edge('Bottom'))
      }
    }
    return { left, top, right, bottom, width: right - left, height: bottom - top }
  }
  // a scroll can still bring the control (its shown part `r`) whole and clear of the fixed `bar`, vertically, by one
  // scroller: an ancestor on its chain whose overflow-y scrolls, or the page unless a fixed box holds it. The band it
  // can land in runs from the bar to the nearest other bar across the control's x range that paints its own background
  // (above the bar, else the window's top; below it, else the window's bottom), and for a box other than the page only
  // inside the part of that box's padding box its own ancestors show. What a box moves is the control as the boxes
  // inside it cut it, so a control the box itself cuts in half still needs the scroll to bring all of it clear
  const canClear = (el, r, bar) => {
    const q = bar.getBoundingClientRect()
    const { chain, mode } = clipChain(el)
    const scrollers = chain.filter(({ cs }) => /^(auto|scroll)$/.test(cs.overflowY)).map(({ a }) => a)
    const page = doc.scrollingElement ?? doc.documentElement
    if (mode !== 'fixed') scrollers.push(page)
    let top0 = 0
    let bottom0 = win.innerHeight
    for (const other of bars) {
      if (other === bar) continue
      const cs = win.getComputedStyle(other)
      if (CLEAR.test(cs.backgroundColor) && cs.backgroundImage === 'none') continue
      const p = other.getBoundingClientRect()
      if (!(p.left < r.right && p.right > r.left)) continue
      if (p.bottom <= q.top) top0 = Math.max(top0, p.bottom)
      else if (p.top >= q.bottom) bottom0 = Math.min(bottom0, p.top)
    }
    return scrollers.some((s) => {
      const up = s.scrollTop
      const down = Math.max(0, s.scrollHeight - s.clientHeight - s.scrollTop)
      let [topS, bottomS, m] = [top0, bottom0, r]
      if (s !== page) {
        const p = s.getBoundingClientRect()
        const cs = win.getComputedStyle(s)
        const edge = (side) => parseFloat(cs[`border${side}Width`]) || 0
        const box = shownPart(s, { left: p.left, right: p.right, top: p.top + edge('Top'), bottom: p.bottom - edge('Bottom') })
        topS = Math.max(topS, box.top)
        bottomS = Math.min(bottomS, box.bottom)
        m = shownPart(el, el.getBoundingClientRect(), s)
      }
      return (m.height <= q.top - topS && m.bottom - q.top <= down) || (m.height <= bottomS - q.bottom && q.bottom - m.top <= up)
    })
  }
  const selectors = (exceptions || []).map((e) => (typeof e === 'string' ? e : e.selector))
  const excepted = (el) =>
    selectors.some((s) => {
      try {
        return el.closest(s) !== null
      } catch {
        return false
      }
    })
  const segment = (el) => {
    const raw = el.className && typeof el.className === 'object' ? el.className.baseVal : el.className
    const classes = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean).slice(0, 2) : []
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + classes.map((c) => '.' + c).join('')
  }
  const pathOf = (el) => {
    const parts = []
    for (let e = el; e && e !== doc.body && e !== doc.documentElement && parts.length < 4; e = e.parentElement) parts.unshift(segment(e))
    return parts.join(' > ')
  }
  const found = new Set()
  for (const root of doc.querySelectorAll(scope)) {
    if (root.matches(controls)) found.add(root)
    for (const el of root.querySelectorAll(controls)) found.add(el)
  }
  const els = []
  const boxes = []
  const rects = []
  for (const el of found) {
    if (el.tagName === 'INPUT' && el.type === 'hidden') continue
    const cs = win.getComputedStyle(el)
    const whole = el.getBoundingClientRect()
    if (cs.display === 'none' || cs.visibility === 'hidden' || !(whole.width > 0 && whole.height > 0) || !rendered(el)) continue
    // a control counts by the part its scroll boxes show, and not at all when they cut it away
    const r = shownPart(el, whole)
    if (!(r.width > 0 && r.height > 0)) continue
    if (r.right <= 0 || r.bottom <= 0 || r.left >= win.innerWidth || r.top >= win.innerHeight) continue
    let opacity = 1
    for (let e = el; e; e = e.parentElement) opacity *= Number(win.getComputedStyle(e).opacity)
    if (!(opacity > 0)) continue
    els.push(el)
    boxes.push({ x: r.left, y: r.top, width: r.width, height: r.height })
    rects.push(r)
  }
  return els.map((el, i) => ({
    path: pathOf(el),
    box: boxes[i],
    within: els.flatMap((other, j) => (j !== i && other.contains(el) ? [j] : [])),
    excepted: excepted(el),
    covered: coveredOf(el, rects[i]),
  }))
}

/**
 * The elements under `scope` whose content is larger than they are (the only ones that can be
 * clipped), with their scroll and client sizes and overflow. The page and body scroll, they do not clip.
 * `spillX` and `spillY` hold how far, in CSS px, the farthest content (text, an image or a control, or any in-flow
 * element by its box) passes a padding edge of that axis (left or right for x, top or bottom for y), whichever
 * content passes farther, 0 when nothing does; `null` when that axis is not measured: its overflow cuts or scrolls,
 * or the element is itself a form control or an image. `spillByX` and `spillByY` name the element whose box or text
 * passes that edge farthest, `null` when nothing passes or the axis is not measured.
 */
export function collectClips(win, scope, exceptions) {
  const doc = win.document
  // what is clipped away entirely paints nothing (the screen-reader-only pattern, .visually-hidden): a clip-path
  // inset() of 50% or more on every side, or the legacy clip rect(0, 0, 0, 0) on an absolute or fixed box, on the
  // element or an ancestor. Chrome 159 writes them `inset(50%)` and `rect(0px, 0px, 0px, 0px)`
  const away = new Map()
  const clippedAway = (el) => {
    if (!el) return false
    if (!away.has(el)) {
      const cs = win.getComputedStyle(el)
      const inset = /^inset\(([\d.]+%(?: [\d.]+%){0,3})(?: round [^)]*)?\)$/.exec(cs.clipPath || '')
      away.set(el, (inset !== null && inset[1].split(' ').every((side) => parseFloat(side) >= 50))
        || (/^(absolute|fixed)$/.test(cs.position) && String(cs.clip || '').replace(/\s/g, '') === 'rect(0px,0px,0px,0px)')
        || clippedAway(el.parentElement))
    }
    return away.get(el)
  }
  const rendered = (el) => (typeof el.checkVisibility !== 'function' || el.checkVisibility()) && !clippedAway(el)
  const CARRIES = 'img, svg, canvas, video, iframe, embed, object, input, textarea, select, button, meter, progress'
  const SHADOWED = 'input, textarea, select, img, svg, canvas, video, iframe, embed, object'
  const CUT = /^(hidden|clip|auto|scroll)$/
  // how far content passes a padding edge of each axis (left or right for x, top or bottom for y), whichever content
  // passes farther, never below 0 (JSON has no -Infinity): text by its rects, a carrier by its box, any other in-flow
  // element by its box, whatever it holds; cut at any descendant that cuts; a display: contents wrapper has no box
  // (checkVisibility() is false for it), so the walk passes through it. `byX` and `byY` are the element that passes
  // each axis farthest: the element holding the text, or the element whose box it is
  const spillOf = (box) => {
    const r = box.getBoundingClientRect()
    const left = r.left + box.clientLeft
    const top = r.top + box.clientTop
    const right = left + box.clientWidth
    const bottom = top + box.clientHeight
    let x = 0
    let y = 0
    let byX = null
    let byY = null
    const take = (t, clip, who) => {
      const l2 = Math.max(t.left, clip.left)
      const t2 = Math.max(t.top, clip.top)
      const r2 = Math.min(t.right, clip.right)
      const b2 = Math.min(t.bottom, clip.bottom)
      if (!(r2 > l2 && b2 > t2)) return
      const nx = Math.max(r2 - right, left - l2)
      const ny = Math.max(b2 - bottom, top - t2)
      if (nx > x) {
        x = nx
        byX = who
      }
      if (ny > y) {
        y = ny
        byY = who
      }
    }
    const walk = (el, clip) => {
      const seen = win.getComputedStyle(el).visibility !== 'hidden'
      for (const node of el.childNodes) {
        if (node.nodeType === 3) {
          if (!seen || node.data.trim() === '' || clippedAway(el)) continue
          const range = doc.createRange()
          range.selectNodeContents(node)
          if (typeof range.getClientRects === 'function') for (const t of range.getClientRects()) take(t, clip, el)
          continue
        }
        if (node.nodeType !== 1) continue
        const cs = win.getComputedStyle(node)
        if (cs.display === 'contents') {
          if (!clippedAway(node)) walk(node, clip)
          continue
        }
        if (cs.display === 'none' || cs.position === 'fixed' || !rendered(node)) continue
        const nr = node.getBoundingClientRect()
        const shown = cs.visibility !== 'hidden'
        if (node.matches(CARRIES)) {
          if (shown) take(nr, clip, node)
          continue
        }
        if (shown && cs.position !== 'absolute') take(nr, clip, node)
        const inner = { ...clip }
        if (CUT.test(cs.overflowX)) {
          inner.left = Math.max(clip.left, nr.left + node.clientLeft)
          inner.right = Math.min(clip.right, nr.left + node.clientLeft + node.clientWidth)
        }
        if (CUT.test(cs.overflowY)) {
          inner.top = Math.max(clip.top, nr.top + node.clientTop)
          inner.bottom = Math.min(clip.bottom, nr.top + node.clientTop + node.clientHeight)
        }
        walk(node, inner)
      }
    }
    walk(box, { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity })
    return { x, y, byX, byY }
  }
  const selectors = (exceptions || []).map((e) => (typeof e === 'string' ? e : e.selector))
  const excepted = (el) =>
    selectors.some((s) => {
      try {
        return el.closest(s) !== null
      } catch {
        return false
      }
    })
  const segment = (el) => {
    const raw = el.className && typeof el.className === 'object' ? el.className.baseVal : el.className
    const classes = typeof raw === 'string' ? raw.split(/\s+/).filter(Boolean).slice(0, 2) : []
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + classes.map((c) => '.' + c).join('')
  }
  const pathOf = (el) => {
    const parts = []
    for (let e = el; e && e !== doc.body && e !== doc.documentElement && parts.length < 4; e = e.parentElement) parts.unshift(segment(e))
    return parts.join(' > ')
  }
  const found = new Set()
  for (const root of doc.querySelectorAll(scope)) {
    found.add(root)
    for (const el of root.querySelectorAll('*')) found.add(el)
  }
  const out = []
  for (const el of found) {
    if (el === doc.documentElement || el === doc.body) continue
    if (!(el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)) continue
    const cs = win.getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || !rendered(el)) continue
    // a form control or an image draws its content in a tree the walk cannot see, and a cut axis needs no spill
    const shadowed = el.matches(SHADOWED)
    const measureX = !shadowed && !CUT.test(cs.overflowX)
    const measureY = !shadowed && !CUT.test(cs.overflowY)
    const spill = measureX || measureY ? spillOf(el) : null
    out.push({
      path: pathOf(el),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      overflowX: cs.overflowX,
      overflowY: cs.overflowY,
      spillX: measureX ? spill.x : null,
      spillY: measureY ? spill.y : null,
      spillByX: measureX && spill.byX ? pathOf(spill.byX) : null,
      spillByY: measureY && spill.byY ? pathOf(spill.byY) : null,
      excepted: excepted(el),
    })
  }
  return out
}

/** The box of the first match of each selector: `null` when nothing matches or it is not rendered. */
export function boxesOf(win, selectors) {
  // what is clipped away entirely paints nothing (the screen-reader-only pattern, .visually-hidden): a clip-path
  // inset() of 50% or more on every side, or the legacy clip rect(0, 0, 0, 0) on an absolute or fixed box, on the
  // element or an ancestor. Chrome 159 writes them `inset(50%)` and `rect(0px, 0px, 0px, 0px)`
  const away = new Map()
  const clippedAway = (el) => {
    if (!el) return false
    if (!away.has(el)) {
      const cs = win.getComputedStyle(el)
      const inset = /^inset\(([\d.]+%(?: [\d.]+%){0,3})(?: round [^)]*)?\)$/.exec(cs.clipPath || '')
      away.set(el, (inset !== null && inset[1].split(' ').every((side) => parseFloat(side) >= 50))
        || (/^(absolute|fixed)$/.test(cs.position) && String(cs.clip || '').replace(/\s/g, '') === 'rect(0px,0px,0px,0px)')
        || clippedAway(el.parentElement))
    }
    return away.get(el)
  }
  const rendered = (el) => (typeof el.checkVisibility !== 'function' || el.checkVisibility()) && !clippedAway(el)
  const out = {}
  for (const selector of selectors) {
    const el = win.document.querySelector(selector)
    if (!el || el.getClientRects().length === 0 || !rendered(el)) {
      out[selector] = null
      continue
    }
    const r = el.getBoundingClientRect()
    out[selector] = { x: r.left, y: r.top, width: r.width, height: r.height }
  }
  return out
}
