// The pace of the connected hub's notification watch (#669, slow links step 3): electron/poll-pace.cjs.
// The watch used to run every 5 seconds whatever the link did, so on a slow link it competed with
// the hub's page all the time. Now its next pass follows the last one: 5 seconds after a quick pass,
// twice the time of a slow one (at most 60 seconds), and 10, 20, 40 then 60 seconds after failures
// in a row. The rule is a pure function, tested over a table; the scheduler around it is tested on
// recorded timers and a clock the test moves, so nothing here sleeps.
import { describe, expect, it } from 'vitest'
import pollPace from '../electron/poll-pace.cjs'

const { createPacedPoll, nextPollDelay } = pollPace

describe('nextPollDelay', () => {
  it.each([
    ['a quick pass', { ok: true, durationMs: 120, failures: 0 }, 5_000],
    ['a pass of no time', { ok: true, durationMs: 0, failures: 0 }, 5_000],
    ['a pass of exactly 2.5 s', { ok: true, durationMs: 2_500, failures: 0 }, 5_000],
    ['a pass just over 2.5 s', { ok: true, durationMs: 2_501, failures: 0 }, 5_002],
    ['a pass of 4 s', { ok: true, durationMs: 4_000, failures: 0 }, 8_000],
    ['a pass of 12 s', { ok: true, durationMs: 12_000, failures: 0 }, 24_000],
    ['a pass of 30 s', { ok: true, durationMs: 30_000, failures: 0 }, 60_000],
    ['a pass of 45 s', { ok: true, durationMs: 45_000, failures: 0 }, 60_000],
    ['a pass whose duration is not a number', { ok: true, durationMs: Number.NaN, failures: 0 }, 5_000],
    ['a pass whose clock went back', { ok: true, durationMs: -3_000, failures: 0 }, 5_000],
    ['the first failure', { ok: false, durationMs: 100, failures: 1 }, 10_000],
    ['the second failure in a row', { ok: false, durationMs: 100, failures: 2 }, 20_000],
    ['the third', { ok: false, durationMs: 100, failures: 3 }, 40_000],
    ['the fourth', { ok: false, durationMs: 100, failures: 4 }, 60_000],
    ['the fifth', { ok: false, durationMs: 100, failures: 5 }, 60_000],
    ['the hundredth', { ok: false, durationMs: 100, failures: 100 }, 60_000],
    ['a slow failure: the failure decides', { ok: false, durationMs: 14_000, failures: 1 }, 10_000],
    ['a failure with no count', { ok: false, durationMs: 100, failures: 0 }, 10_000],
    ['a pass held back locally: 5 s, whatever its time', { ok: false, held: true, durationMs: 100, failures: 0 }, 5_000],
    ['a held pass after failures in a row: still 5 s', { ok: false, held: true, durationMs: 100, failures: 3 }, 5_000],
    ['a held pass that took long: still 5 s', { ok: false, held: true, durationMs: 30_000, failures: 1 }, 5_000],
  ])('%s', (_label, pass, ms) => {
    expect(nextPollDelay(pass)).toBe(ms)
  })
})

/** Recorded timers and a clock the test moves; `run` answers what the test gives it, taking `takes` ms. */
function paced(options: { live?: () => boolean } = {}) {
  const clock = { t: 1_000_000 }
  const timers: { fn: () => void; ms: number; at: number; cleared: boolean }[] = []
  const runs: number[] = []
  let answer: () => unknown = () => ({ ok: true })
  let takes = 100
  let live = options.live ?? (() => true)
  const pace = createPacedPoll({
    run: async () => {
      runs.push(clock.t)
      clock.t += takes
      return answer()
    },
    live: () => live(),
    now: () => clock.t,
    setTimeout: (fn: () => void, ms: number) => { const timer = { fn, ms, at: clock.t, cleared: false }; timers.push(timer); return timer },
    clearTimeout: (timer: { cleared: boolean }) => { timer.cleared = true },
  })
  const pending = () => timers.filter((t) => !t.cleared && !(t as { fired?: boolean }).fired)
  /** Fires the one waiting timer, moving the clock to its time. */
  async function fire() {
    const waiting = pending()
    expect(waiting).toHaveLength(1)
    const timer = waiting[0]!
    ;(timer as { fired?: boolean }).fired = true
    clock.t = timer.at + timer.ms
    timer.fn()
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  }
  return {
    pace, clock, timers, runs, pending, fire,
    answer: (next: () => unknown) => { answer = next },
    takes: (ms: number) => { takes = ms },
    live: (next: () => boolean) => { live = next },
  }
}

describe('createPacedPoll', () => {
  it('polls at once when asked, then 5 s after a quick pass', async () => {
    const p = paced()
    await p.pace.now()
    expect(p.runs).toEqual([1_000_000])
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
    await p.fire()
    expect(p.runs).toEqual([1_000_000, 1_005_100])
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
  })

  it('a failed pass delays the next by 10 s, then 20, 40 and 60; one success ends the row', async () => {
    const p = paced()
    p.answer(() => ({ ok: false }))
    await p.pace.now()
    const waits: number[] = []
    for (let i = 0; i < 5; i += 1) {
      waits.push(p.pending()[0]!.ms)
      await p.fire()
    }
    expect(waits).toEqual([10_000, 20_000, 40_000, 60_000, 60_000])
    p.answer(() => ({ ok: true }))
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
    p.answer(() => ({ ok: false }))
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([10_000])
  })

  it('a slow pass delays the next by twice its duration, at most 60 s', async () => {
    const p = paced()
    p.takes(4_000)
    await p.pace.now()
    expect(p.pending().map((t) => t.ms)).toEqual([8_000])
    p.takes(40_000)
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([60_000])
  })

  it('a pass that throws, or answers anything but ok: true, is a failure', async () => {
    for (const answer of [() => { throw new Error('x') }, () => undefined, () => ({ ok: 'yes' })]) {
      const p = paced()
      p.answer(answer)
      await p.pace.now()
      expect(p.pending().map((t) => t.ms)).toEqual([10_000])
    }
  })

  it('a connection change that makes the hub live polls at once, and that poll sets the next pace', async () => {
    let live = false
    const p = paced({ live: () => live })
    // while not live nothing polls: the timer only looks again every 5 s
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
    await p.fire()
    expect(p.runs).toEqual([])
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
    live = true
    p.answer(() => ({ ok: false }))
    await p.pace.now()
    expect(p.runs).toHaveLength(1)
    // the waiting look was replaced by the pace this poll set
    expect(p.pending().map((t) => t.ms)).toEqual([10_000])
  })

  it('a timer that finds the hub not live polls nothing and looks again in 5 s', async () => {
    let live = true
    const p = paced({ live: () => live })
    await p.pace.now()
    live = false
    await p.fire()
    expect(p.runs).toHaveLength(1)
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
    live = true
    await p.fire()
    expect(p.runs).toHaveLength(2)
  })

  it('never runs two passes at once: a call during a pass is remembered, and one fresh pass follows as soon as it ends', async () => {
    const p = paced()
    const releases: Array<(value: unknown) => void> = []
    p.answer(() => new Promise((resolve) => { releases.push(resolve) }))
    const first = p.pace.now()
    const second = p.pace.now()
    const third = p.pace.now()
    expect(p.runs).toHaveLength(1)
    releases[0]!({ ok: true })
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
    // the remembered call started one fresh pass (not one per call), and the first had ended
    expect(p.runs).toHaveLength(2)
    expect(releases).toHaveLength(2)
    releases[1]!({ ok: true })
    await first
    await second
    await third
    expect(p.runs).toHaveLength(2)
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
  })

  it('a call that arrives during a pass that fails still starts the fresh pass', async () => {
    const p = paced()
    const releases: Array<(value: unknown) => void> = []
    p.answer(() => new Promise((resolve) => { releases.push(resolve) }))
    void p.pace.now()
    void p.pace.now()
    releases[0]!({ ok: false })
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
    expect(p.runs).toHaveLength(2)
    releases[1]!({ ok: true })
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
    // the row of failures ended with the fresh pass's success
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
  })

  it('a held pass (refused locally, nothing sent) is retried in 5 s and neither adds to nor ends the row of failures', async () => {
    const p = paced()
    p.answer(() => ({ ok: false }))
    await p.pace.now()
    expect(p.pending().map((t) => t.ms)).toEqual([10_000])
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([20_000])
    // a kick's re-check refuses the reads locally: 5 s, and the row stays at two
    p.answer(() => ({ ok: false, held: true }))
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
    // the next real failure is the third in the row
    p.answer(() => ({ ok: false }))
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([40_000])
    // and a success after held passes still ends the row
    p.answer(() => ({ ok: false, held: true }))
    await p.fire()
    p.answer(() => ({ ok: true }))
    await p.fire()
    p.answer(() => ({ ok: false }))
    await p.fire()
    expect(p.pending().map((t) => t.ms)).toEqual([10_000])
  })

  it('a run() that throws synchronously is a failed pass, and the next pass still runs', async () => {
    let throws = true
    const clock = { t: 1_000_000 }
    const timers: { fn: () => void; ms: number; cleared: boolean }[] = []
    let runs = 0
    const pace = createPacedPoll({
      run: () => {
        runs += 1
        if (throws) throw new Error('sync')
        return Promise.resolve({ ok: true })
      },
      live: () => true,
      now: () => clock.t,
      setTimeout: (fn: () => void, ms: number) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
      clearTimeout: (timer: { cleared: boolean }) => { timer.cleared = true },
    })
    await pace.now()
    expect(runs).toBe(1)
    expect(timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([10_000])
    throws = false
    await pace.now()
    expect(runs).toBe(2)
    expect(timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([5_000])
  })

  it('stop() clears the timer, and a pass in flight sets nothing after it', async () => {
    const p = paced()
    let release!: (value: unknown) => void
    p.answer(() => new Promise((resolve) => { release = resolve }))
    const running = p.pace.now()
    p.pace.stop()
    release({ ok: true })
    await running
    expect(p.pending()).toEqual([])
    await p.pace.now()
    expect(p.runs).toHaveLength(1)
  })

  it('a live() that throws counts as not live', async () => {
    const p = paced({ live: () => { throw new Error('x') } })
    await p.fire()
    expect(p.runs).toEqual([])
    expect(p.pending().map((t) => t.ms)).toEqual([5_000])
  })
})
