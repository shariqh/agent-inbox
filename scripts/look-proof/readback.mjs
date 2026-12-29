// scripts/look-proof/readback.mjs: the `readback` step (release 5, P2). It reads what the page drew and, in the
// page, the page's own routes, then compares the two: a `see` or a `count` cannot match a drawn item to a listed
// session. Pull request 1 reads the strip; later modes read the timeline's pills, rails and figures the same way.
// It reads no clock, since the strip has no time to compare. Imports nothing from src/ or public/.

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
  const hidden = read.items.filter((item) => item.hidden).length
  if (hidden > 0 && (read.more.hidden || read.more.text !== `+${hidden} working`)) {
    out.push(`strip-more reads "${read.more.hidden ? '' : read.more.text}" with ${hidden} hidden`)
  } else if (hidden === 0 && !read.more.hidden) out.push('strip-more shows with no item hidden')
  const working = read.items.filter((item) => item.working).length
  if (read.count !== String(working)) out.push(`the strip says ${read.count} working, but it holds ${working} working items`)
  return out
}

/** The step: reads `mode` under `selector` in the page and reports its problems, with the number of items read. */
export async function readback(page, mode, selector) {
  if (mode !== 'strip') throw new Error(`unknown readback mode ${String(mode)}`)
  const read = await page.evaluate(readStrip, selector)
  if (read === null) return { problems: [`nothing matches ${selector}`], mode, selector, items: 0 }
  return { problems: stripProblems(read), mode, selector, items: read.items.length }
}
