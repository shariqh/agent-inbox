#!/usr/bin/env node
// Draws every Agent Inbox icon source from numbers, so the whole family can be made again and the
// tests can hold the committed pictures to these rules (suite look, PR 1).
//
//   node scripts/draw-icon.mjs <output folder>
//
// The mark: a plain envelope (body and flap, no letters) drawn as a stroke, centred on the tile.
//   - its outer width is 72% of the tile width, the stroke counts inside that width
//   - the stroke is 7% of the tile width, round caps and round joins; 9% at 16 and 32 px
// The field behind it: a gradient from top left to bottom right, #c0477a to #8e2d55 (dark tile #2A2A2A to
// #111111 with a #eb84bb envelope). The light envelope is white.
//
// Files written (names are the contract generate-icons.sh and test/icon-assets.test.ts read):
//   icon.svg             web and favicon tile, a rounded square with 22.5% corners, light
//   icon-dark.svg        the same tile, dark
//   icon-mark.svg        the envelope alone, one colour, for tiny in-product use
//   icon-platform.svg    the macOS tile (Apple's grid: 824 body in a 1024 canvas, continuous corners), light;
//                        the .icns, the Windows .ico and the Linux PNG come from it
//   web-small.svg        icon.svg with 9% strokes, for the 16 and 32 px favicons
//   platform-small.svg   icon-platform.svg with 9% strokes and no shadow, for the 16 and 32 px steps
//   layer-light.svg      the envelope alone on a transparent 1024 square, white: the Icon Composer layer
//   layer-dark.svg       the same in #eb84bb
//   AppIcon.icon/icon.json  the Icon Composer document (the field is its gradient fill; the envelope is a layer)
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CANVAS = 1024
const WIDTH_RATIO = 0.72
const HEIGHT_RATIO = 0.504 // outer height of the envelope, 0.7 of its outer width
const STROKE_RATIO = 0.07
const SMALL_STROKE_RATIO = 0.09
const CORNER_RATIO = 0.045 // body corner radius, centre line, as a share of the tile width
const FLAP_APEX = 0.56 // where the two flap lines meet, as a share of the body height from its top; they start on the side edges, a corner radius below the top
const WEB_CORNER = 0.225

const LIGHT = { from: '#c0477a', to: '#8e2d55', envelope: '#ffffff' }
const DARK = { from: '#2a2a2a', to: '#111111', envelope: '#eb84bb' }

// Apple's macOS app icon grid: the body is 824 px inside the 1024 px canvas (100 px margin on each side) with
// continuous (squircle) corners of 22.5% of the body, from Apple's macOS app icon template (the Human Interface
// Guidelines' app icon layout; Apple's Design Resources hold the template files). The corner curve itself is
// measured, not guessed: it is the left edge of the 1024 px picture that Xcode 27.2's actool renders for a
// full-bleed layer on the macOS grid, one sample per row (row centre y, first x where coverage reaches half),
// kept from the top flat to the 45 degree point; the other half of each corner is its mirror.
const BODY = 824
const MARGIN = 100
const CORNER_SAMPLES = [
  [100.5, 315], [102.5, 277], [104.5, 258], [106.5, 245], [108.5, 236], [110.5, 228], [112.5, 221],
  [120.5, 201], [128.5, 186], [136.5, 174], [144.5, 165], [152.5, 156],
]
const FLAT_START = 332 // where the top flat begins, on the same grid

const n = (value) => String(Math.round(value * 100) / 100)

/** One corner of the Apple tile, top left, from the top flat to the left flat, as points on the 1024 canvas. */
function cornerPoints() {
  const first = CORNER_SAMPLES.map(([y, x]) => [x, y])
  const mirrored = [...first].reverse().map(([x, y]) => [y, x])
  return [[FLAT_START, MARGIN], ...first, ...mirrored.slice(1), [MARGIN, FLAT_START]]
}

/** A smooth path through points (Catmull-Rom as cubic Beziers), continuing from the current point. */
function through(points) {
  let d = ''
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[Math.min(points.length - 1, i + 2)]
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    d += `C${n(c1[0])} ${n(c1[1])} ${n(c2[0])} ${n(c2[1])} ${n(p2[0])} ${n(p2[1])}`
  }
  return d
}

/** The Apple tile outline: four corners joined by straight edges, drawn from the top left flat anticlockwise. */
function applePath() {
  const tl = cornerPoints()
  const flip = (points, horizontal, vertical) => points.map(([x, y]) => [horizontal ? CANVAS - x : x, vertical ? CANVAS - y : y])
  const bl = flip(tl, false, true).reverse()
  const br = flip(tl, true, true)
  const tr = flip(tl, true, false).reverse()
  const at = (points, index) => points[index < 0 ? points.length + index : index]
  return `M${n(tl[0][0])} ${n(tl[0][1])}${through(tl)}V${n(bl[0][1])}${through(bl)}H${n(br[0][0])}${through(br)}`
    + `V${n(tr[0][1])}${through(tr)}H${n(at(tr, -1)[0])}Z`
}

/** The envelope as a stroked path on a tile whose left edge is `x`, top edge `y` and width `size`. */
function envelope({ x, y, size, color, ratio }) {
  const stroke = size * ratio
  const width = size * WIDTH_RATIO - stroke
  const height = size * HEIGHT_RATIO - stroke
  const radius = size * CORNER_RATIO
  const left = x + size / 2 - width / 2
  const right = left + width
  const top = y + size / 2 - height / 2
  const bottom = top + height
  const apexY = top + height * FLAP_APEX
  const centre = x + size / 2
  const body = `M${n(left + radius)} ${n(top)}H${n(right - radius)}A${n(radius)} ${n(radius)} 0 0 1 ${n(right)} ${n(top + radius)}`
    + `V${n(bottom - radius)}A${n(radius)} ${n(radius)} 0 0 1 ${n(right - radius)} ${n(bottom)}`
    + `H${n(left + radius)}A${n(radius)} ${n(radius)} 0 0 1 ${n(left)} ${n(bottom - radius)}`
    + `V${n(top + radius)}A${n(radius)} ${n(radius)} 0 0 1 ${n(left + radius)} ${n(top)}Z`
  const flap = `M${n(left)} ${n(top + radius)}L${n(centre)} ${n(apexY)}L${n(right)} ${n(top + radius)}`
  return `<path d="${body}${flap}" fill="none" stroke="${color}" stroke-width="${n(stroke)}"`
    + ' stroke-linecap="round" stroke-linejoin="round"/>'
}

function gradient(id, palette) {
  return `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">`
    + `<stop offset="0" stop-color="${palette.from}"/><stop offset="1" stop-color="${palette.to}"/></linearGradient>`
}

function document(parts) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">\n`
    + `${parts.map((part) => `  ${part}`).join('\n')}\n</svg>\n`
}

function webTile(palette, ratio) {
  const radius = CANVAS * WEB_CORNER
  return document([
    `<defs>${gradient('field', palette)}</defs>`,
    `<rect width="${CANVAS}" height="${CANVAS}" rx="${n(radius)}" fill="url(#field)"/>`,
    envelope({ x: 0, y: 0, size: CANVAS, color: palette.envelope, ratio }),
  ])
}

function platformTile(palette, ratio, shadow) {
  const defs = gradient('field', palette) + (shadow
    ? '<filter id="shadow" x="-20%" y="-20%" width="140%" height="150%">'
      + '<feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000000" flood-opacity=".28"/></filter>'
    : '')
  return document([
    `<defs>${defs}</defs>`,
    `<path d="${applePath()}" fill="url(#field)"${shadow ? ' filter="url(#shadow)"' : ''}/>`,
    envelope({ x: MARGIN, y: MARGIN, size: BODY, color: palette.envelope, ratio }),
  ])
}

function layer(color) {
  return document([envelope({ x: 0, y: 0, size: CANVAS, color, ratio: STROKE_RATIO })])
}

function mark() {
  // the envelope alone, 60 of 64 units wide, black: one colour for tiny in-product use
  const size = 60 / WIDTH_RATIO
  return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">\n  '
    + `${envelope({ x: 32 - size / 2, y: 32 - size / 2, size, color: '#000000', ratio: STROKE_RATIO })}\n</svg>\n`
}

function extendedSrgb(hex) {
  const channel = (offset) => (parseInt(hex.slice(offset, offset + 2), 16) / 255).toFixed(5)
  return `extended-srgb:${channel(1)},${channel(3)},${channel(5)},1.00000`
}

function iconDocument() {
  const orientation = { start: { x: 0, y: 0 }, stop: { x: 1, y: 1 } }
  const fill = (palette) => ({ 'linear-gradient': [extendedSrgb(palette.from), extendedSrgb(palette.to)], orientation })
  const doc = {
    'fill-specializations': [
      { value: fill(LIGHT) },
      { appearance: 'dark', value: fill(DARK) },
    ],
    groups: [{
      layers: [
        {
          'image-name': 'envelope-light.png',
          name: 'envelope-light',
          'hidden-specializations': [{ value: false }, { appearance: 'dark', value: true }],
        },
        {
          'image-name': 'envelope-dark.png',
          name: 'envelope-dark',
          'hidden-specializations': [{ value: true }, { appearance: 'dark', value: false }],
        },
      ],
      translucency: { enabled: false, value: 0 },
    }],
    'supported-platforms': { squares: ['macOS'] },
  }
  return `${JSON.stringify(doc, null, 2)}\n`
}

const output = process.argv[2]
if (!output || process.argv.length !== 3) {
  process.stderr.write('usage: draw-icon.mjs <output folder>\n')
  process.exit(2)
}
mkdirSync(join(output, 'AppIcon.icon'), { recursive: true })
const files = {
  'icon.svg': webTile(LIGHT, STROKE_RATIO),
  'icon-dark.svg': webTile(DARK, STROKE_RATIO),
  'icon-mark.svg': mark(),
  'icon-platform.svg': platformTile(LIGHT, STROKE_RATIO, true),
  'web-small.svg': webTile(LIGHT, SMALL_STROKE_RATIO),
  'platform-small.svg': platformTile(LIGHT, SMALL_STROKE_RATIO, false),
  'layer-light.svg': layer(LIGHT.envelope),
  'layer-dark.svg': layer(DARK.envelope),
  'AppIcon.icon/icon.json': iconDocument(),
}
for (const [name, text] of Object.entries(files)) writeFileSync(join(output, name), text)
