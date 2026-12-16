// public/dash-usage.js
// #693: when Home's activity card reads GET /api/usage?range=. One reply is kept per range; the card's repaints never
// start a read. While the counter reports it is still counting, the page asks every 5 s for two minutes, then once a
// minute. Nothing here touches the DOM: the page passes in fetch, the clock and the timer.
import { readTimelineBody } from './dash-tokens.js'

export const COUNTING_EVERY_MS = 5_000
export const COUNTING_FOR_MS = 120_000
export const REFRESH_EVERY_MS = 60_000

/**
 * wanted(): '24h' | '7d' | '30d' | null. Null when the card is not shown, the page is hidden, counting is off or the
 * page is a guest's. changed(): a reply landed (the page repaints through renderIfIdle).
 */
export function createDashUsage({ fetch, now, setTimeout, clearTimeout, wanted, changed }) {
  let entries = new Map()
  let generation = 0
  let version = 0
  let timer = null

  const disarm = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  const intervalOf = (entry) =>
    entry.reply?.counting && !entry.failed && now() - entry.firstAt < COUNTING_FOR_MS ? COUNTING_EVERY_MS : REFRESH_EVERY_MS

  function read(key) {
    const entry = entries.get(key) ?? { reply: null, failed: false, nextAt: null, inflight: false, firstAt: now() }
    entries.set(key, entry)
    entry.inflight = true
    const mine = generation
    let sent
    try {
      sent = Promise.resolve(fetch(`/api/usage?range=${key}`, { cache: 'no-store' }))
    } catch (err) {
      sent = Promise.reject(err)
    }
    sent
      .then((r) => (r.ok ? r.json() : null))
      .then(readTimelineBody, () => null)
      .then((timeline) => {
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
      entries = new Map()
      version++
      disarm()
    },
  }
}
