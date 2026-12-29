// public/agent-figures.js: the Agents page's three tiles and its by-project and by-tool panel (release 5, F5). The dot figure and the tool shapes are pure; installAgentFigures (task F-D) paints.
import { CHART_RANGES, agentTime, agentTimeSeries, formatDuration, projectBlocks, sessionsSeries, tokenSeries, toolFigures, toolsLine, totalFigure } from './dash-tokens.js'
import { laneCounts } from './sessions.js'
import { formatTokens, inOutText } from './usage.js'
import { displayProject } from './project-label.js'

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

// ── the painter (task F-D): the three tiles and the panel, built once and then patched in place by key (L1) ──

const SVG = 'http://www.w3.org/2000/svg'
// F4: each range's words on the tiles' sub-lines and the panel's empty line, and its chart axis, left to right
const RANGE_WORDS = { '24h': 'last 24 hours', '7d': 'last 7 days', '30d': 'last 30 days' }
const AXIS = { '24h': ['24h ago', '12h', 'now'], '7d': ['7d ago', '3.5d', 'now'], '30d': ['30d ago', '15d', 'now'] }
// F1: the slot a block takes past the six named by colour, and the one "others" takes
const STONE = 'stone'
// the chart's box: 240 by 56, the tallest value 48 high above a 2-unit foot
const CHART_W = 240
const CHART_H = 56
const CHART_TOP = 48
const round2 = (n) => Math.round(n * 100) / 100
const minutes = (ms) => String(Math.round(ms / 60_000))

// every write compares first, so a paint with nothing new writes nothing
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text
}
function setAttr(el, name, value) {
  if (value == null) {
    if (el.hasAttribute(name)) el.removeAttribute(name)
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}
function setHidden(el, hidden) {
  setAttr(el, 'hidden', hidden ? '' : null)
}
function setStyle(el, prop, value) {
  if (el.style[prop] !== value) el.style[prop] = value
}

function make(tag, className, attrs = {}) {
  const el = document.createElement(tag)
  if (className) el.className = className
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
  return el
}
function makeSvg(tag, attrs = {}) {
  const el = document.createElementNS(SVG, tag)
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
  return el
}

// Puts `els` in `host` in this order, moving only what is out of place and dropping what is not listed.
function order(host, els) {
  els.forEach((el, i) => {
    if (host.children[i] !== el) host.insertBefore(el, host.children[i] ?? null)
  })
  while (host.children.length > els.length) host.lastElementChild.remove()
}

// Keeps one element per key across paints: `build(key)` makes a new one, the rest are found again.
function keyed() {
  const byKey = new Map()
  return (keys, build) => {
    const els = keys.map((key) => byKey.get(key) ?? build(key))
    byKey.clear()
    keys.forEach((key, i) => byKey.set(key, els[i]))
    return els
  }
}

// One dot figure: the spoken text, then each part as dots, a unit or a space (spec 4.6)
function dotNodes(text) {
  const spoken = make('span', 'visually-hidden')
  spoken.textContent = text
  const nodes = [spoken]
  for (const part of dotFigure(text).parts) {
    if (part.kind === 'space') nodes.push(document.createTextNode(' '))
    else if (part.kind === 'unit') {
      const unit = make('span', 'fig-unit', { 'aria-hidden': 'true' })
      unit.textContent = part.text
      nodes.push(unit)
    } else {
      const svg = makeSvg('svg', { class: 'dot-fig', 'aria-hidden': 'true', focusable: 'false', viewBox: `0 0 ${part.width} 7` })
      svg.style.width = `${((part.width / 7) * 0.78).toFixed(3)}em`
      for (const [cx, cy] of part.circles) svg.append(makeSvg('circle', { cx: String(cx), cy: String(cy), r: String(DOT_R) }))
      nodes.push(svg)
    }
  }
  return nodes
}

// The chart's marks for `values`: an area under a line, or one bar per value with the last one now's
function chartNodes(values, kind) {
  const n = values.length
  const max = Math.max(...values)
  if (kind === 'bars') {
    const slot = CHART_W / n
    return values.map((v, i) => {
      const height = v === 0 ? 1.5 : Math.max(3, (v / max) * CHART_TOP)
      return makeSvg('rect', {
        class: i === n - 1 ? 'stat-bar now' : 'stat-bar',
        x: String(i * slot + 1.5),
        y: String(CHART_H - height),
        width: String(slot - 3),
        height: String(height),
        rx: '1.5',
      })
    })
  }
  // a single value draws flat across the box
  const xs = n > 1 ? values.map((_, i) => round2((i * CHART_W) / (n - 1))) : [0, CHART_W]
  const ys = (n > 1 ? values : [values[0], values[0]]).map((v) => round2(54 - (v / max) * CHART_TOP))
  const line = xs.map((x, i) => `${i ? 'L' : 'M'}${x},${ys[i]}`).join('')
  return [
    makeSvg('path', { class: 'stat-area', d: `${line}L${CHART_W},${CHART_H}L0,${CHART_H}Z` }),
    makeSvg('path', { class: 'stat-line', d: line }),
  ]
}

function buildTile(figure) {
  const tile = make('div', 'stat', { 'data-figure': figure })
  const chart = makeSvg('svg', { class: 'stat-chart', 'aria-hidden': 'true', viewBox: `0 0 ${CHART_W} ${CHART_H}`, preserveAspectRatio: 'none', hidden: '' })
  const axis = make('div', 'stat-axis', { 'aria-hidden': 'true' })
  axis.append(make('span'), make('span'), make('span'))
  // spec 4.4: the chart is drawn behind the text, never over it; positioned boxes paint in tree order, so it goes first
  tile.append(chart, make('div', 'stat-label'), make('div', 'stat-figure'), make('div', 'stat-sub'), axis)
  // what the figure and the chart last drew, so an unchanged paint rebuilds neither
  return { el: tile, figureSays: null, chartSays: null }
}

// The figure's place: dots for a number (`dots`), or words (`word`) in its place
function paintFigure(tile, text, kind) {
  const says = `${kind}:${text}`
  if (tile.figureSays === says) return
  tile.figureSays = says
  const host = tile.el.querySelector('.stat-figure')
  if (kind === 'dots') host.replaceChildren(...dotNodes(text))
  else {
    const word = make('span', 'stat-word')
    word.textContent = text
    host.replaceChildren(word)
  }
}

// F6: no series or nothing but zeros hides the chart; `data-sum` is what the series adds to
function paintChart(tile, values, kind) {
  const chart = tile.el.querySelector('svg.stat-chart')
  const shown = Array.isArray(values) && values.length > 0 && values.some((v) => v > 0)
  setAttr(chart, 'data-sum', Array.isArray(values) ? String(Math.round(values.reduce((total, v) => total + v, 0))) : null)
  setHidden(chart, !shown)
  // the axis names the chart's hours, so it goes with it
  setHidden(tile.el.querySelector('.stat-axis'), !shown)
  const says = shown ? `${kind}:${values.join(',')}` : ''
  if (tile.chartSays === says) return
  tile.chartSays = says
  chart.replaceChildren(...(shown ? chartNodes(values, kind) : []))
}

// The sub-line holds words, or one control in their place
function paintSub(tile, content) {
  const sub = tile.el.querySelector('.stat-sub')
  if (typeof content === 'string') {
    if (sub.firstElementChild || sub.textContent !== content) sub.textContent = content
  } else if (sub.childNodes.length !== 1 || sub.firstChild !== content) sub.replaceChildren(content)
}

function paintFrame(tile, label, range, nowMs) {
  setText(tile.el.querySelector('.stat-label'), label)
  setAttr(tile.el, 'data-range', range)
  setAttr(tile.el, 'data-end-ms', String(nowMs))
  const spans = tile.el.querySelectorAll('.stat-axis span')
  AXIS[range].forEach((words, i) => setText(spans[i], words))
}

// A tool's mark in the legend: its shape, or a circle for any other tool (F3)
function toolMark(tool) {
  const svg = makeSvg('svg', { 'aria-hidden': 'true', viewBox: '0 0 12 12', 'data-tool': tool })
  const d = toolShape(tool)
  svg.append(d ? makeSvg('path', { d }) : makeSvg('circle', { cx: '6', cy: '6', r: '4.5' }))
  return svg
}

/**
 * Release 5 (F5): the Agents page's three tiles in `stats` and its by-project and by-tool panel in `usage`, painted from
 * one input. `deps.slotOf(project)` gives a project's colour slot; `deps.openTokenSettings()` is the Tokens tile's
 * "Turn on in Settings".
 */
export function installAgentFigures({ stats, usage, deps }) {
  const tiles = { time: buildTile('time'), tokens: buildTile('tokens'), sessions: buildTile('sessions') }
  // F7: the off mode's button, made once so its one listener stays
  const turnOn = make('button', 'stat-action', { type: 'button' })
  turnOn.textContent = 'Turn on in Settings'
  turnOn.addEventListener('click', () => deps.openTokenSettings())

  const apBar = make('div', 'ap-bar')
  const apBlocks = make('div', 'ap-blocks')
  const apEmpty = make('p', 'ap-empty', { hidden: '' })
  const atBar = make('div', 'at-bar')
  const atLegend = make('ul', 'at-legend')
  usage.replaceChildren(apBar, apBlocks, apEmpty, make('hr', 'ap-divider'), atBar, atLegend)
  const segs = keyed()
  const blocks = keyed()
  const toolSegs = keyed()
  const legend = keyed()

  function paintTime(input, r, startMs, times) {
    const tile = tiles.time
    paintFrame(tile, 'Agent time', input.range, input.nowMs)
    paintSub(tile, `${input.place}, ${RANGE_WORDS[input.range]}`)
    if (input.error) {
      setAttr(tile.el, 'data-ms', null)
      paintFigure(tile, 'History unavailable', 'word')
      paintChart(tile, null, 'area')
      return
    }
    setAttr(tile.el, 'data-ms', String(times.totalMs))
    paintFigure(tile, formatDuration(times.totalMs), 'dots')
    paintChart(tile, agentTimeSeries(input.spans, startMs, input.nowMs, r.bucketMs, null, { rows: input.rows }), 'area')
  }

  function paintTokens(input, r, times) {
    const tile = tiles.tokens
    paintFrame(tile, 'Tokens', input.range, input.nowMs)
    const { mode, timeline, include } = input
    const { figure } = totalFigure({ mode, timeline, byProject: times.byProject, include })
    if (figure?.kind === 'tokens') {
      setAttr(tile.el, 'data-tokens-in', String(figure.in))
      setAttr(tile.el, 'data-tokens-out', String(figure.out))
      setAttr(tile.el, 'title', input.split ?? null)
      paintFigure(tile, formatTokens(figure.in + figure.out), 'dots')
      paintSub(tile, input.thisMacOnly ? 'This Mac only' : inOutText({ in: figure.in, out: figure.out }))
      paintChart(tile, tokenSeries({ mode, timeline, byProject: times.byProject, include, chartBucketMs: r.bucketMs }), 'area')
      return
    }
    setAttr(tile.el, 'data-tokens-in', null)
    setAttr(tile.el, 'data-tokens-out', null)
    setAttr(tile.el, 'title', null)
    paintChart(tile, null, 'area')
    if (mode === 'off') {
      paintFigure(tile, 'Off', 'word')
      paintSub(tile, turnOn)
      return
    }
    // today's words without " of agent time · "; with no figure at all, as with one of none
    const kind = figure?.kind ?? (mode === 'counting' || mode === 'uncounted' ? mode : 'none')
    paintFigure(tile, kind === 'counting' ? 'calculating…' : kind === 'uncounted' ? 'not counted' : 'no tokens counted', 'word')
    paintSub(tile, input.thisMacOnly ? 'This Mac only' : '')
  }

  function paintSessions(input, r, startMs) {
    const tile = tiles.sessions
    paintFrame(tile, 'Sessions now', input.range, input.nowMs)
    const { working, quiet } = laneCounts(input.cards ?? [])
    setAttr(tile.el, 'data-working', String(working))
    paintFigure(tile, `${working} working`, 'dots')
    paintSub(tile, `${quiet} quiet`)
    // F6: with no history read the chart has no series, so it says no sum (the figure counts the cards, not history)
  paintChart(tile, input.error ? null : sessionsSeries(input.spans, startMs, input.nowMs, r.bucketMs, { rows: input.rows }), 'bars')
  }

  function paintProjects(input, times) {
    const list = projectBlocks(times.byProject)
    const keyOf = (b) => ('others' in b ? 'others' : `project:${b.project}`)
    const slotOf = (b, i) => ('others' in b || i >= 6 ? STONE : deps.slotOf(b.project))
    const name = (b) => ('others' in b ? `${b.others} others` : displayProject(b.project))
    const mark = (el, b) => {
      setAttr(el, 'data-project', 'others' in b ? null : b.project)
      setAttr(el, 'data-others', 'others' in b ? String(b.others) : null)
      setAttr(el, 'data-ms', String(b.ms))
    }
    const segEls = segs(list.map(keyOf), () => make('i', 'ap-seg'))
    list.forEach((b, i) => {
      const el = segEls[i]
      mark(el, b)
      setAttr(el, 'data-slot', slotOf(b, i))
      setStyle(el, 'flexGrow', minutes(b.ms))
    })
    order(apBar, segEls)
    const blockEls = blocks(list.map(keyOf), () => {
      const el = make('div', 'ap-block')
      const share = make('span', 'ap-share')
      share.append(document.createTextNode(''), make('small'))
      share.lastChild.textContent = '%'
      el.append(share, make('span', 'ap-name'), make('span', 'ap-time'))
      return el
    })
    list.forEach((b, i) => {
      const el = blockEls[i]
      mark(el, b)
      setAttr(el, 'data-share', String(b.share))
      const shareText = el.querySelector('.ap-share').firstChild
      if (shareText.data !== String(b.share)) shareText.data = String(b.share)
      const nameEl = el.querySelector('.ap-name')
      setAttr(nameEl, 'data-slot', slotOf(b, i))
      setText(nameEl, name(b))
      setText(el.querySelector('.ap-time'), formatDuration(b.ms))
    })
    order(apBlocks, blockEls)
    setText(apEmpty, `No agent time in the ${RANGE_WORDS[input.range]}`)
    setHidden(apEmpty, list.length > 0)
  }

  function paintTools(input, times) {
    const { mode, timeline, include } = input
    const figures = toolFigures({ mode, timeline, byProject: times.byProject, include })
    const { uncounted } = totalFigure({ mode, timeline, byProject: times.byProject, include })
    // Claude Code's own figure on its line, never the total, or every tool's tokens would land on it
    const lines = toolsLine({ byTool: times.byTool, figure: figures.get('claude-code'), uncounted, mode, figures })
    const timed = lines.filter((line) => (times.byTool.get(line.tool) ?? 0) > 0)
    const segEls = toolSegs(timed.map((line) => line.tool), (tool) => make('i', 'at-seg', { 'data-tool': tool }))
    timed.forEach((line, i) => {
      const ms = times.byTool.get(line.tool)
      setAttr(segEls[i], 'data-ms', String(ms))
      setStyle(segEls[i], 'flexGrow', minutes(ms))
    })
    order(atBar, segEls)
    const extras = input.extraLines ?? []
    const keys = [...lines.map((line) => `tool:${line.tool}`), ...extras.map((_, i) => `mac:${i}`)]
    const items = legend(keys, (key) => {
      const li = make('li')
      if (key.startsWith('tool:')) {
        const tool = key.slice('tool:'.length)
        li.dataset.tool = tool
        li.append(toolMark(tool), make('span', 'at-name'), make('b', 'at-time'), make('span', 'at-rest'))
      } else {
        li.dataset.tool = 'mac'
        li.append(make('span', 'at-name'), make('span', 'at-rest'))
      }
      return li
    })
    lines.forEach((line, i) => {
      const li = items[i]
      const after = line.rest.startsWith(line.time) ? line.rest.slice(line.time.length).replace(/^ · /, '') : line.rest
      setText(li.querySelector('.at-name'), line.name)
      setText(li.querySelector('.at-time'), line.time)
      setText(li.querySelector('.at-rest'), after ? ` · ${after}` : '')
    })
    extras.forEach((line, i) => {
      const li = items[lines.length + i]
      setText(li.querySelector('.at-name'), `${line.name}${line.joiner ?? ' '}`)
      setText(li.querySelector('.at-rest'), line.rest)
    })
    order(atLegend, items)
  }

  return {
    paint(input) {
      const range = CHART_RANGES[input.range] ? input.range : '24h'
      const r = CHART_RANGES[range]
      const at = { ...input, range }
      const startMs = at.nowMs - r.ms
      const times = agentTime(at.spans ?? [], startMs, at.nowMs)
      // F7: a guest gets no Tokens tile
      const shown = at.mode === 'hidden' ? [tiles.time, tiles.sessions] : [tiles.time, tiles.tokens, tiles.sessions]
      setAttr(stats, 'aria-label', `Usage ${at.phrase}, ${RANGE_WORDS[range]}`)
      setAttr(stats, 'data-tiles', String(shown.length))
      paintTime(at, r, startMs, times)
      if (at.mode !== 'hidden') paintTokens(at, r, times)
      paintSessions(at, r, startMs)
      order(stats, shown.map((tile) => tile.el))
      setHidden(stats, false)
      // F6: a history error hides the panel
      setHidden(usage, Boolean(at.error))
      if (at.error) return
      paintProjects(at, times)
      paintTools(at, times)
    },
  }
}
