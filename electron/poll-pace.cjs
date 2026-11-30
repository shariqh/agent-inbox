'use strict'
// The pace of the connected hub's notification watch (#669, slow links step 3). The watch used to
// run every 5 seconds whatever the link did, so on a slow link its four requests competed with the
// hub's own page all the time. Now the next pass follows the last one: 5 seconds after a pass of
// 2.5 seconds or less, twice the time of a slower one (at most 60 seconds), and 10, 20, 40 then 60
// seconds after failed passes in a row, until one succeeds. A pass that was held back locally (the
// connection was checking the hub again, so the watch's reads were refused before anything was sent)
// is neither: it comes again in 5 seconds and neither adds to nor ends the row of failures.
//
// This Mac's own watch keeps its fixed 3 seconds (electron/main.cjs). Nothing here sends a request:
// `run` is the watch's own poll, whose every request goes through the hub's fetch, and `live` is the
// one gate main already polls behind. Every dependency is an option, so test/poll-pace.test.ts runs
// on recorded timers and a clock it moves.

const EVERY_MS = 5_000
const QUICK_MS = 2_500
const FAILED_FIRST_MS = 10_000
const MOST_MS = 60_000

/**
 * How long after a pass the next one starts. `ok`: the pass succeeded; `durationMs`: how long it
 * took; `failures`: the failed passes in a row, this one included; `held`: nothing was sent (the
 * pass was refused locally), so it only waits the usual 5 seconds.
 */
function nextPollDelay({ ok, held, durationMs, failures } = {}) {
  if (ok !== true && held === true) return EVERY_MS
  if (ok !== true) {
    const row = Number.isSafeInteger(failures) && failures > 0 ? failures : 1
    return Math.min(FAILED_FIRST_MS * 2 ** Math.min(row - 1, 8), MOST_MS)
  }
  const took = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0
  return took <= QUICK_MS ? EVERY_MS : Math.min(2 * took, MOST_MS)
}

/**
 * Polls `run()` (a promise of `{ ok }` or `{ ok: false, held: true }`; anything else, a rejection or
 * a synchronous throw is a failed pass) at the pace
 * nextPollDelay gives, only while `live()` is true. While it is not, the timer only looks again every
 * 5 seconds and nothing runs. `now()` runs a pass at once (a connection change that makes the hub
 * live). A call while a pass is running is remembered, and one fresh pass starts as soon as that one
 * ends (what the call knew may have changed since the running pass began); the last pass sets the
 * next pace. Never two passes at once. `stop()` clears the timer for good, and a pass in flight then sets nothing.
 */
function createPacedPoll(options) {
  const { run, live } = options
  const setTimeoutFn = options.setTimeout ?? setTimeout
  const clearTimeoutFn = options.clearTimeout ?? clearTimeout
  const now = options.now ?? Date.now
  let timer = null
  let running = null
  let failures = 0
  // a now() came while a pass ran: one fresh pass follows it
  let again = false
  let stopped = false

  const clock = () => {
    try {
      const t = now()
      return Number.isFinite(t) ? t : Number.NaN
    } catch {
      return Number.NaN
    }
  }
  const isLive = () => {
    try {
      return live() === true
    } catch {
      return false
    }
  }

  function clear() {
    if (timer === null) return
    const waiting = timer
    timer = null
    try {
      clearTimeoutFn(waiting)
    } catch {
      // already gone
    }
  }

  function schedule(ms) {
    clear()
    if (stopped) return
    try {
      timer = setTimeoutFn(due, ms)
      timer?.unref?.()
    } catch {
      timer = null
    }
  }

  function due() {
    timer = null
    if (stopped) return
    if (isLive()) pass()
    else schedule(EVERY_MS)
  }

  function pass() {
    if (stopped) return Promise.resolve()
    if (running !== null) {
      again = true
      return running
    }
    clear()
    const started = clock()
    // run() may throw before it returns a promise: that is a failed pass too, and `running` is set
    // before the pass is settled (a `then` never runs at once), so it is always cleared afterwards
    let outcome
    try {
      outcome = Promise.resolve(run())
    } catch (error) {
      outcome = Promise.reject(error)
    }
    running = outcome.then((result) => result, () => null).then((result) => {
      running = null
      if (stopped) return undefined
      const held = result !== null && typeof result === 'object' && result.ok !== true && result.held === true
      const ok = result !== null && typeof result === 'object' && result.ok === true
      if (!held) failures = ok ? 0 : failures + 1
      schedule(nextPollDelay({ ok, held, durationMs: clock() - started, failures }))
      if (again) {
        again = false
        return pass()
      }
      return undefined
    })
    return running
  }

  schedule(EVERY_MS)

  return Object.freeze({
    now: pass,
    stop() {
      stopped = true
      again = false
      clear()
    },
  })
}

module.exports = { createPacedPoll, nextPollDelay }
