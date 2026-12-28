// public/agent-figures.js: the Agents page's three tiles and its by-project and by-tool panel (release 5, F5). The dot figure and the tool shapes are pure; installAgentFigures (task F-D) paints.

// Spec 4.6: each glyph is a grid of cells, one string per row, '1' a dot. Digits are 5 by 7; '.', ',' and ':' are one
// column wide. Copied from the mockup's dot-matrix figures, all thirteen.
const GLYPH = {
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '.': ['0', '0', '0', '0', '0', '0', '1'],
  ',': ['0', '0', '0', '0', '0', '1', '1'],
  ':': ['0', '0', '1', '0', '0', '1', '0'],
}
// spec 4.6: radius .42 of a cell
const DOT_R = 0.42
// the mockup's split: a run of glyph characters, a run of other non-space characters (a unit), or a run of spaces
const RUNS = /[\d.,:]+|[^\d.,:\s]+|\s+/g

// One run of glyph characters as dots: glyphs left to right, one blank column between two, none after the last.
function dotsOf(run) {
  const circles = []
  let x = 0
  const chars = [...run]
  chars.forEach((ch, i) => {
    const rows = GLYPH[ch]
    rows.forEach((cells, y) => {
      for (let col = 0; col < cells.length; col++) {
        if (cells[col] === '1') circles.push([x + col + 0.5, y + 0.5])
      }
    })
    x += rows[0].length + (i < chars.length - 1 ? 1 : 0)
  })
  return { kind: 'dots', width: x, circles }
}

export function dotFigure(text) {
  const label = String(text ?? '')
  const parts = []
  for (const run of label.match(RUNS) ?? []) {
    if (/^\s+$/.test(run)) parts.push({ kind: 'space' })
    else if (GLYPH[run[0]]) parts.push(dotsOf(run))
    else parts.push({ kind: 'unit', text: run })
  }
  return { label, parts }
}

// F3: each tool's mark, a path in a 12-unit box, from the mockup. Any other tool has none and draws as a circle.
const TOOL_SHAPE = new Map([
  ['claude-code', 'M6 1.6 10.8 10H1.2z'],
  ['copilot', 'M6 .9 11.1 6 6 11.1.9 6z'],
  ['opencode', 'M6 .8l4.5 2.6v5.2L6 11.2 1.5 8.6V3.4z'],
])

export function toolShape(tool) {
  return TOOL_SHAPE.get(tool) ?? null
}
