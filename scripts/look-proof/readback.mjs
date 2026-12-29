// scripts/look-proof/readback.mjs: the `readback` step (release 5, P2). It reads what the page drew and, in the
// page, the page's own routes, then compares the two: a `see` or a `count` cannot match a drawn item to a listed
// session. Pull request 1 reads the strip; pull request 2 reads the timeline's pills and rails and the Agents figures
// the same way. It reads no clock of its own: the timeline is compared at its own `data-now`, the figures at the time
// tile's `data-end-ms`. Imports nothing from src/ or public/.

/**
 * The in-page reader, sent as `(${fn})(window, selector)`, so it uses no outer names; it reads only `win.document`
 * and `win.fetch`. Null when nothing matches `selector`. It fetches `/api/activity` (an array, or `{ activity }`),
 * and `/api/launches` only while a launch item (`launch:<id>`) is drawn, and reads the strip under `selector`: the
 * count's figure, the "+N working" button and each item with its box.
 */
export async function readStrip(win, selector) {
  const doc = win.document
  const root = doc.querySelector(selector)
  if (!root) return null
  const boxOf = (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  const textIn = (el) => String(el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const listOf = async (path, key) => {
    const res = await win.fetch(path)
    if (!res.ok) throw new Error(`${path} answered ${res.status}`)
    const body = await res.json()
    if (Array.isArray(body)) return body
    return body && Array.isArray(body[key]) ? body[key] : []
  }
  const sessions = (await listOf('/api/activity', 'activity')).map((row) => String(row?.session))
  const launches = root.querySelector('.ag[data-strip-session^="launch:"]')
    ? (await listOf('/api/launches', 'launches')).map((launch) => `launch:${String(launch?.id)}`)
    : []
  const more = root.querySelector('.strip-more')
  return {
    sessions,
    launches,
    slot: boxOf(root),
    count: textIn(root.querySelector('#sessionsIndicator .si-k')),
    more: { hidden: more ? more.hidden : true, text: more ? textIn(more) : '' },
    items: [...root.querySelectorAll('.ag[data-strip-session]')].map((el) => ({
      key: el.dataset.stripSession,
      asking: el.dataset.asking === 'true',
      working: el.dataset.working === 'true',
      hidden: el.hidden,
      mark: Boolean(el.querySelector('.ask-mark:not([hidden])')),
      box: boxOf(el),
    })),
  }
}

// a box may stand out of the strip by this many px and still be inside it (rounding)
const SLACK = 1

const inside = (box, slot) =>
  box.x >= slot.x - SLACK && box.y >= slot.y - SLACK
  && box.x + box.width <= slot.x + slot.width + SLACK && box.y + box.height <= slot.y + slot.height + SLACK

/**
 * The strip's problems, one line each: item by item in the strip's order (a shown item's box, then its ask and its
 * mark), then over the whole strip (a key drawn twice, a key no route lists, the "+N working" button, the count).
 */
export function stripProblems(read) {
  const out = []
  for (const item of read.items) {
    if (!item.hidden && !inside(item.box, read.slot)) out.push(`strip item ${item.key} lies outside the strip`)
    if (item.asking && !item.mark) out.push(`strip item ${item.key} is asking with no "asking you" mark`)
    if (item.mark && !item.asking) out.push(`strip item ${item.key} shows "asking you" but is not asking`)
  }
  const keys = read.items.map((item) => item.key)
  const twice = keys.filter((key, i) => keys.indexOf(key) !== i)
  for (const key of new Set(twice)) out.push(`strip item ${key} shows twice`)
  const listed = new Set([...read.sessions, ...read.launches])
  for (const key of new Set(keys)) if (!listed.has(key)) out.push(`strip item ${key} is not a listed session`)
  // "+N working" names the hidden working sessions; a hidden quiet one that asks is no working session
  const hidden = read.items.filter((item) => item.hidden && item.working).length
  if (hidden > 0 && (read.more.hidden || read.more.text !== `+${hidden} working`)) {
    out.push(`strip-more reads "${read.more.hidden ? '' : read.more.text}" with ${hidden} hidden working`)
  } else if (hidden === 0 && !read.more.hidden) out.push('strip-more shows with no working item hidden')
  const working = read.items.filter((item) => item.working).length
  if (read.count !== String(working)) out.push(`the strip says ${read.count} working, but it holds ${working} working items`)
  return out
}

// a time that differs from its record by at most this much is the same time (ruling R10): the timeline moves once a
// minute, so a drawn time may lag its record by up to that
const T = 60_000
// a box that lies within this many px of where its time puts it is in its place (rounding)
const PX = 2

/**
 * The in-page reader of the timeline under `selector` (its first `.tl`), sent as `(${fn})(window, selector)`: its
 * now and window, and each pill with its row, times, box and track's box. It fetches the history of the window
 * (`/api/activity/history?since_ms=`, an array or `{ spans }`) and keeps each span's session and three times. Null
 * when nothing matches.
 */
export async function readPills(win, selector) {
  const tl = win.document.querySelector(selector)?.querySelector('.tl')
  if (!tl) return null
  const boxOf = (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  const now = Number(tl.getAttribute('data-now'))
  const span = Number(tl.getAttribute('data-win'))
  // the pills are read in the same pass as the picture's now, before history is fetched: the picture may move on a
  // minute while that fetch is out
  const pills = [...tl.querySelectorAll('.tl-pill')].map((el) => {
    const track = el.closest('.tl-track')
    return {
      key: el.getAttribute('data-span'),
      row: el.closest('.tl-row')?.getAttribute('data-lane') ?? null,
      from: Number(el.getAttribute('data-from')),
      solidTo: Number(el.getAttribute('data-solid-to')),
      to: Number(el.getAttribute('data-to')),
      box: boxOf(el),
      track: track ? boxOf(track) : boxOf(el),
    }
  })
  const res = await win.fetch(`/api/activity/history?since_ms=${now - span}`)
  if (!res.ok) throw new Error(`/api/activity/history answered ${res.status}`)
  const body = await res.json()
  const list = Array.isArray(body) ? body : Array.isArray(body?.spans) ? body.spans : []
  return {
    now,
    win: span,
    spans: list.map((s) => ({ session: s?.session, started_at: s?.started_at, ended_at: s?.ended_at ?? null, effective_ended_at: s?.effective_ended_at ?? null })),
    pills,
  }
}

/**
 * The pills' problems, one line each, pill by pill (its span, its ends, the window, its solid end, its place), then
 * each pair of pills in one row that overlap. A "Task not reported" pill (`unreported:<s>`) has no span (ruling R23),
 * so only the window, its solid end, its place and the overlaps are checked for it.
 */
export function pillProblems(read) {
  const { now, win } = read
  const out = []
  for (const pill of read.pills) {
    const key = pill.key
    if (!String(key).startsWith('unreported:')) {
      const claim = key.slice(0, key.lastIndexOf(':'))
      const at = claim.lastIndexOf('@')
      const session = claim.slice(0, at)
      const started = claim.slice(at + 1)
      const span = read.spans.find((s) => s.session === session && s.started_at === started)
      if (!span) out.push(`pill ${key} names no span in history`)
      else {
        if (pill.from < Date.parse(span.started_at) - T) out.push(`pill ${key} starts before its claim`)
        const ended = span.effective_ended_at ?? span.ended_at
        const end = ended == null ? null : Date.parse(ended)
        if (pill.to > (end ?? now) + T) out.push(`pill ${key} runs past its claim's end`)
      }
    }
    if (pill.from < now - win - T || pill.to > now + T) out.push(`pill ${key} lies outside the window`)
    if (pill.solidTo < pill.from || pill.solidTo > pill.to) out.push(`pill ${key} has its solid end outside the pill`)
    const dx = Math.abs(pill.box.x - (pill.track.x + ((pill.from - (now - win)) / win) * pill.track.width))
    if (dx > PX) out.push(`pill ${key} is drawn ${Math.round(dx)} px from its time`)
  }
  const byX = [...read.pills].sort((a, b) => a.box.x - b.box.x)
  for (const [i, a] of byX.entries()) {
    for (const b of byX.slice(i + 1)) {
      if (a.row !== b.row) continue
      const overlap = Math.min(a.box.x + a.box.width, b.box.x + b.box.width) - Math.max(a.box.x, b.box.x)
      if (overlap > 1) out.push(`pills ${a.key} and ${b.key} overlap`)
    }
  }
  return out
}

/**
 * The in-page reader of the rails under `selector` (its first `.tl`): its now and window, each rail with its row,
 * time, box and track's box, the lanes drawn, and the open asks: every item of `/api/items` (an array, or the arrays
 * among its object's values, a project group's items taken out of it) that is an open question with no reply and not a hook's, and, only while a row rail
 * (`row:<id>`) is drawn, each blocked row of `/api/boards` under its board's session, from the time the page draws its
 * rail from (its action's start, else its creation). Null when nothing matches.
 */
export async function readRails(win, selector) {
  const tl = win.document.querySelector(selector)?.querySelector('.tl')
  if (!tl) return null
  const boxOf = (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  const listOf = async (path) => {
    const res = await win.fetch(path)
    if (!res.ok) throw new Error(`${path} answered ${res.status}`)
    const body = await res.json()
    const lists = Array.isArray(body) ? [body] : body && typeof body === 'object' ? Object.values(body).filter(Array.isArray) : []
    // `/api/items` groups needsYou and notes by project (`{ project, items }`) and lists done flat
    return lists.flat().flatMap((entry) => (Array.isArray(entry?.items) ? entry.items : [entry]))
  }
  const rails = [...tl.querySelectorAll('.tl-rail')].map((el) => {
    const track = el.closest('.tl-track')
    return {
      ask: el.getAttribute('data-ask'),
      from: Number(el.getAttribute('data-from')),
      row: el.closest('.tl-row')?.getAttribute('data-lane') ?? null,
      box: boxOf(el),
      track: track ? boxOf(track) : boxOf(el),
    }
  })
  // the picture's now, window and lanes are read in the same pass as the rails, before any list is fetched
  const now = Number(tl.getAttribute('data-now'))
  const span = Number(tl.getAttribute('data-win'))
  const lanes = [...tl.querySelectorAll('.tl-row')].map((row) => row.getAttribute('data-lane'))
  const asks = []
  const seen = new Set()
  for (const item of await listOf('/api/items')) {
    if (item?.kind !== 'question' || item.status !== 'open' || item.reply || item.agent === 'hook' || seen.has(item.id)) continue
    seen.add(item.id)
    asks.push({ id: item.id, session: item.session, created_at: item.created_at })
  }
  if (rails.some((rail) => String(rail.ask).startsWith('row:'))) {
    for (const board of await listOf('/api/boards')) {
      for (const row of board?.rows ?? []) {
        if (row?.status !== 'blocked') continue
        asks.push({ id: `row:${row.id}`, session: board.session, created_at: row.action_started_at ?? row.created_at })
      }
    }
  }
  return { now, win: span, lanes, asks, rails }
}

/**
 * The rails' problems, one line each, rail by rail (an ask that is not open, a wrong start, a box away from its start,
 * a rail short of now),
 * then each open ask whose session has a drawn lane and no rail.
 */
export function railProblems(read) {
  const { now, win } = read
  const out = []
  const asks = new Map(read.asks.map((ask) => [ask.id, ask]))
  for (const rail of read.rails) {
    const ask = asks.get(rail.ask)
    if (!ask) out.push(`rail ${rail.ask} is not an open ask`)
    else if (Math.abs(rail.from - Math.max(Date.parse(ask.created_at), now - win)) > T) out.push(`rail ${rail.ask} starts at the wrong time`)
    // its box starts where its own time puts it, as a pill's does (ruling C106: a rail now runs for minutes)
    const dx = Math.abs(rail.box.x - (rail.track.x + ((rail.from - (now - win)) / win) * rail.track.width))
    if (dx > PX) out.push(`rail ${rail.ask} is drawn ${Math.round(dx)} px from its time`)
    if (Math.abs(rail.box.x + rail.box.width - (rail.track.x + rail.track.width)) > PX) out.push(`rail ${rail.ask} does not reach now`)
  }
  const railed = new Set(read.rails.map((rail) => rail.ask))
  const lanes = new Set(read.lanes)
  for (const ask of read.asks) {
    if (lanes.has(`session:${ask.session}`) && !railed.has(ask.id)) out.push(`ask ${ask.id} has a lane and no rail`)
  }
  return out
}

/**
 * The in-page reader of the Agents figures under `selector`: each tile (`.stat`) with its range, end, claim time, the
 * figure it says and its chart's sum (none while the chart is hidden, as on a history error), the checked range,
 * the by-project blocks and the by-tool segments, and the claim time history gives over the time tile's range,
 * each span clipped to it. Null when nothing matches.
 */
export async function readFigures(win, selector) {
  const doc = win.document
  const root = doc.querySelector(selector)
  if (!root) return null
  const RANGE = { '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 }
  const textIn = (el) => String(el?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const number = (value) => (value == null || value === '' ? null : Number(value))
  const tiles = [...root.querySelectorAll('.stat')].map((el) => {
    const chart = el.querySelector('.stat-chart')
    return {
      figure: el.getAttribute('data-figure'),
      range: el.getAttribute('data-range'),
      endMs: number(el.getAttribute('data-end-ms')),
      ms: number(el.getAttribute('data-ms')),
      said: textIn(el.querySelector('.stat-figure .visually-hidden')),
      word: textIn(el.querySelector('.stat-word')),
      // an svg has no `hidden` property, so the attribute is read
      sum: chart && !chart.hasAttribute('hidden') ? number(chart.getAttribute('data-sum')) : null,
      tokensIn: el.getAttribute('data-tokens-in'),
    }
  })
  const time = tiles.find((tile) => tile.figure === 'time')
  // the checked range and the panel are read in the same pass as the tiles, before history is fetched: the page may
  // paint again while that fetch is out, and a tile from one paint is never held against a panel from the next
  const usage = doc.querySelector('#agentsUsage')
  const checked = doc.querySelector('#agentsRange [aria-checked="true"]')?.getAttribute('data-range') ?? null
  const blocks = usage ? [...usage.querySelectorAll('.ap-block')].map((el) => ({ share: Number(el.getAttribute('data-share')), ms: Number(el.getAttribute('data-ms')) })) : []
  const tools = usage ? [...usage.querySelectorAll('.at-seg')].map((el) => ({ ms: Number(el.getAttribute('data-ms')) })) : []
  let history = null
  if (time && time.endMs != null && RANGE[time.range]) {
    const start = time.endMs - RANGE[time.range]
    const res = await win.fetch(`/api/activity/history?since_ms=${start}`)
    if (!res.ok) throw new Error(`/api/activity/history answered ${res.status}`)
    const body = await res.json()
    history = 0
    for (const span of Array.isArray(body) ? body : Array.isArray(body?.spans) ? body.spans : []) {
      // the tile counts only spans with a project, as the page's own sum does
      if (!span?.project) continue
      const ended = span.effective_ended_at ?? span.ended_at
      const end = ended == null ? time.endMs : Date.parse(ended)
      history += Math.max(0, Math.min(end, time.endMs) - Math.max(Date.parse(span.started_at), start))
    }
  }
  return { checked, tiles, history, blocks, tools }
}

/** The words `formatDuration` gives for `ms`: whole minutes, then hours and minutes. */
function durationOf(ms) {
  const m = Math.round(ms / 60_000)
  return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`
}

/**
 * The figures' problems, one line each: the time tile against the checked range, its own words and history, then the
 * panel's shares, blocks and tool segments against it, its chart (solid time is never more than claim time, L3), and
 * a tokens tile that holds a count but shows no figure. The time tile's sums are checked only while it holds a time;
 * a tile with no time, or no history read, is a problem unless it says "History unavailable".
 */
export function figureProblems(read) {
  const out = []
  const time = read.tiles.find((tile) => tile.figure === 'time')
  if (!time) return ['the time tile is not drawn']
  if (time.range !== read.checked) out.push(`the time tile reads ${time.range} while the page shows ${read.checked}`)
  const ms = time.ms
  // the one state with no time is the history error, which the tile says in words; any other tile with no time, or
  // a history that could not be read for it, would leave every sum below unchecked
  if (time.word !== 'History unavailable') {
    if (ms == null) out.push('the time tile has no time and does not say "History unavailable"')
    if (read.history == null) out.push('history could not be read for the time tile')
  }
  if (ms != null) {
    if (time.said !== durationOf(ms)) out.push(`the time tile says "${time.said}" for ${ms} ms`)
    if (read.history != null && Math.abs(ms - read.history) > T) out.push(`the time tile counts ${ms} ms, history gives ${read.history} ms`)
    const shares = read.blocks.reduce((n, block) => n + block.share, 0)
    if (read.blocks.length > 0 && shares !== 100) out.push(`project shares add to ${shares}, not 100`)
    const blocks = read.blocks.reduce((n, block) => n + block.ms, 0)
    if (blocks !== ms) out.push(`project blocks add to ${blocks} ms, the tile ${ms}`)
    const tools = read.tools.reduce((n, tool) => n + tool.ms, 0)
    if (tools !== ms) out.push(`tool segments add to ${tools} ms, the tile ${ms}`)
    if (time.sum != null && time.sum > ms) out.push(`the time chart sums ${time.sum} ms, more than the tile's ${ms}`)
  }
  for (const tile of read.tiles) {
    if (tile.figure === 'tokens' && tile.tokensIn != null && !tile.said) out.push('the tokens tile shows no figure')
  }
  return out
}

// each mode's reader, problems and default selector: the strip's slot, the Agents timeline, the Agents tiles
const MODES = {
  strip: { reader: readStrip, problems: stripProblems, selector: '#agentSlot', count: (read) => read.items.length },
  pills: { reader: readPills, problems: pillProblems, selector: '#agentsTimeline', count: (read) => read.pills.length },
  rails: {
    reader: readRails, problems: railProblems, selector: '#agentsTimeline', count: (read) => read.rails.length,
    // each rail's length, for the report: px on the page and minutes from its start to the timeline's now
    detail: (read) => ({ rails: read.rails.map((rail) => ({ ask: rail.ask, px: Math.round(rail.box.width * 10) / 10, minutes: Math.round((read.now - rail.from) / 6_000) / 10 })) }),
  },
  figures: { reader: readFigures, problems: figureProblems, selector: '#agentsStats', count: (read) => read.tiles.length },
}

/**
 * The step: reads `mode` under `selector` (the mode's own when none is given) in the page and reports its problems,
 * with the number of items read (strip items, pills, rails or tiles), and for rails each one's length.
 */
export async function readback(page, mode, selector) {
  const one = Object.hasOwn(MODES, mode) ? MODES[mode] : null
  if (!one) throw new Error(`unknown readback mode ${String(mode)}`)
  const where = selector ?? one.selector
  const read = await page.evaluate(one.reader, where)
  if (read === null) return { problems: [`nothing matches ${where}`], mode, selector: where, items: 0 }
  return { problems: one.problems(read), mode, selector: where, items: one.count(read), ...(one.detail ? one.detail(read) : {}) }
}
