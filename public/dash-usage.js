// public/dash-usage.js
// #693: when Home's activity card reads GET /api/usage?range=. One reply is kept per range; the card's repaints never
// start a read. While the counter reports it is still counting, the page asks every 5 s for two minutes, then once a
// minute. A read that has not finished within STALL_MS counts as failed. Nothing here touches the DOM: the page passes in
// fetch, the clock and the timer.
import { readTimelineBody, readUsageMacs } from './dash-tokens.js'
import { STALL_MS } from './stall.js'

export const COUNTING_EVERY_MS = 5_000
export const COUNTING_FOR_MS = 120_000
export const REFRESH_EVERY_MS = 60_000

// the card's reply: the timeline, with each Mac's part of it (null outside All, and for one the page cannot trust)
function readReply(body) {
  const timeline = readTimelineBody(body)
  return timeline && { ...timeline, macs: readUsageMacs(body) }
}

/**
 * wanted(): '24h' | '7d' | '30d' | null. Null when the card is not shown, the page is hidden, counting is off or the
 * page is a guest's. changed(): a reply landed or a read failed (the page repaints the card alone, never the
 * poll's frame).
 */
export function createDashUsage({ fetch, now, setTimeout, clearTimeout, wanted, changed }) {
  let entries = new Map()
  let generation = 0
  let version = 0
  let timer = null
  // the reads in flight, each with its stall timer
  let reading = new Set()

  const disarm = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  // #693 release 2: Copilot's or OpenCode's part still counting counts too
  const counting = (reply) => Boolean(reply?.counting || reply?.parts?.copilot?.counting || reply?.parts?.opencode?.counting)
  const intervalOf = (entry) =>
    counting(entry.reply) && !entry.failed && now() - entry.firstAt < COUNTING_FOR_MS ? COUNTING_EVERY_MS : REFRESH_EVERY_MS

  function read(key) {
    const entry = entries.get(key) ?? { reply: null, failed: false, nextAt: null, inflight: false, firstAt: now() }
    entries.set(key, entry)
    entry.inflight = true
    const mine = generation
    const stop = new AbortController()
    let sent
    try {
      sent = Promise.resolve(fetch(`/api/usage?range=${key}`, { cache: 'no-store', signal: stop.signal })).then((r) => (r.ok ? r.json() : null))
    } catch (err) {
      sent = Promise.reject(err)
    }
    let stallTimer
    const late = new Promise((resolve) => {
      stallTimer = setTimeout(() => {
        stop.abort()
        resolve(null)
      }, STALL_MS)
    })
    const mineReading = { stallTimer, stop }
    reading.add(mineReading)
    Promise.race([sent, late])
      .then(readReply, () => null)
      .then((timeline) => {
        clearTimeout(stallTimer)
        reading.delete(mineReading)
        if (mine !== generation) return
        entry.inflight = false
        entry.failed = timeline === null
        if (timeline !== null) entry.reply = timeline
        entry.nextAt = now() + intervalOf(entry)
        version++
        changed()
        poke()
      })
  }

  function poke() {
    disarm()
    const key = wanted()
    if (key === null) return
    const entry = entries.get(key)
    if (entry?.inflight) return
    const wait = entry && entry.nextAt !== null ? entry.nextAt - now() : 0
    if (wait <= 0) return read(key)
    timer = setTimeout(() => {
      timer = null
      poke()
    }, wait)
  }

  return {
    poke,
    view: (key) => {
      const entry = entries.get(key)
      return { timeline: entry?.reply ?? null, failed: entry?.failed ?? false }
    },
    state: () => version,
    reset() {
      generation++
      for (const r of reading) {
        clearTimeout(r.stallTimer)
        r.stop.abort()
      }
      reading = new Set()
      entries = new Map()
      version++
      disarm()
    },
  }
}
