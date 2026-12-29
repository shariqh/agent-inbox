import { describe, it, expect } from 'vitest'
import { starOption, createStagedSend, canUndo, HOLD_MS, createHolds, holdWords, markOnHold } from '../public/star.js'

// hand-driven clock: nothing fires until the test says so, so "5 seconds" costs
// zero milliseconds of test time
function fakeTimers() {
  let nextId = 0
  const timers = new Map<number, () => void>()
  return {
    setTimeoutFn: (fn: () => void) => { const id = ++nextId; timers.set(id, fn); return id },
    clearTimeoutFn: (id: number) => { timers.delete(id) },
    runAll: () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn() } },
    outstanding: () => timers.size,
  }
}

describe('starOption', () => {
  it('returns the single recommended option', () => {
    const it_ = { options: [{ label: 'Ship it', recommended: true }, { label: 'Wait' }] }
    expect(starOption(it_)?.label).toBe('Ship it')
  })
  it('is null when nothing is recommended', () => {
    expect(starOption({ options: [{ label: 'A' }, { label: 'B' }] })).toBeNull()
  })
  it('is null when TWO options are recommended (the store does not validate this)', () => {
    expect(starOption({ options: [{ label: 'A', recommended: true }, { label: 'B', recommended: true }] })).toBeNull()
  })
  it('is null when there are no options at all', () => {
    expect(starOption({ options: [] })).toBeNull()
    expect(starOption({ options: null })).toBeNull()
    expect(starOption({})).toBeNull()
  })
  it('only a literal true recommends — truthy junk does not', () => {
    // @ts-expect-error the API contract is boolean; guard against loose JSON
    expect(starOption({ options: [{ label: 'A', recommended: 'yes' }] })).toBeNull()
  })
})

describe('createStagedSend', () => {
  it('does not send before the delay elapses', () => {
    const t = fakeTimers()
    const sent: unknown[] = []
    const s = createStagedSend({ delayMs: 5000, ...t, send: (p) => sent.push(p) })
    s.stage('i1', { id: 'i1', text: 'Ship it' })
    expect(sent).toEqual([])
    expect(s.pending('i1')).toBe(true)
  })
  it('sends after the delay elapses', () => {
    const t = fakeTimers()
    const sent: unknown[] = []
    const s = createStagedSend({ delayMs: 5000, ...t, send: (p) => sent.push(p) })
    s.stage('i1', { id: 'i1', text: 'Ship it' })
    t.runAll()
    expect(sent).toEqual([{ id: 'i1', text: 'Ship it' }])
    expect(s.pending('i1')).toBe(false)
  })
  it('undo before the delay cancels outright and returns true', () => {
    const t = fakeTimers()
    const sent: unknown[] = []
    const s = createStagedSend({ delayMs: 5000, ...t, send: (p) => sent.push(p) })
    s.stage('i1', { id: 'i1', text: 'Ship it' })
    expect(s.undo('i1')).toBe(true)
    expect(s.pending('i1')).toBe(false)
    expect(t.outstanding()).toBe(0)
    t.runAll()
    expect(sent).toEqual([])
  })
  it('undo after the send returns false and sends nothing extra', () => {
    const t = fakeTimers()
    const sent: unknown[] = []
    const s = createStagedSend({ delayMs: 5000, ...t, send: (p) => sent.push(p) })
    s.stage('i1', { id: 'i1', text: 'Ship it' })
    t.runAll()
    expect(s.undo('i1')).toBe(false)
    expect(sent).toHaveLength(1)
  })
  it('undo for a key that was never staged returns false', () => {
    const t = fakeTimers()
    const s = createStagedSend({ delayMs: 5000, ...t, send: () => {} })
    expect(s.undo('nope')).toBe(false)
  })
  it('flush sends every pending payload immediately and clears the timers', () => {
    const t = fakeTimers()
    const sent: unknown[] = []
    const s = createStagedSend({ delayMs: 5000, ...t, send: (p) => sent.push(p) })
    s.stage('i1', { id: 'i1', text: 'A' })
    s.stage('i2', { id: 'i2', text: 'B' })
    s.flush()
    expect(sent).toEqual([{ id: 'i1', text: 'A' }, { id: 'i2', text: 'B' }])
    expect(t.outstanding()).toBe(0)
    expect(s.pending('i1')).toBe(false)
    t.runAll()
    expect(sent).toHaveLength(2) // the elapsed timer must not double-send
  })
  it('re-staging the same key replaces the payload and sends once', () => {
    const t = fakeTimers()
    const sent: unknown[] = []
    const s = createStagedSend({ delayMs: 5000, ...t, send: (p) => sent.push(p) })
    s.stage('i1', { id: 'i1', text: 'A' })
    s.stage('i1', { id: 'i1', text: 'B' })
    t.runAll()
    expect(sent).toEqual([{ id: 'i1', text: 'B' }])
  })
  it('tracks keys independently', () => {
    const t = fakeTimers()
    const sent: unknown[] = []
    const s = createStagedSend({ delayMs: 5000, ...t, send: (p) => sent.push(p) })
    s.stage('i1', { id: 'i1', text: 'A' })
    s.stage('i2', { id: 'i2', text: 'B' })
    expect(s.undo('i1')).toBe(true)
    t.runAll()
    expect(sent).toEqual([{ id: 'i2', text: 'B' }])
  })
})

describe('canUndo', () => {
  it('is true while the agent has not picked the reply up', () => {
    expect(canUndo({ reply_seen_at: null })).toBe(true)
    expect(canUndo({})).toBe(true)
  })
  it('is false once reply_seen_at is set — that race cannot be won', () => {
    expect(canUndo({ reply_seen_at: '2026-07-24T11:59:00Z' })).toBe(false)
  })
})

// a hand clock with time: timers run in due order when the test moves the clock, so "5 seconds"
// and "30 seconds after firing" cost nothing and land exactly
function handClock() {
  let now = 0
  let next = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    setTimeoutFn: (fn: () => void, ms: number) => { const id = ++next; timers.set(id, { at: now + ms, fn }); return id },
    clearTimeoutFn: (id: number) => { timers.delete(id) },
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (!due) break
        timers.delete(due[0])
        now = due[1].at
        due[1].fn()
      }
      now = end
    },
    outstanding: () => timers.size,
  }
}

function holdsOn(clock = handClock()) {
  const runs: string[] = []
  const changes: string[][] = []
  const answers = new Map<string, () => void>()
  const holds = createHolds({
    delayMs: HOLD_MS, setTimeoutFn: clock.setTimeoutFn, clearTimeoutFn: clock.clearTimeoutFn,
    onChange: () => changes.push(holds.ids()),
  })
  // a run whose write answers only when the test says so
  const run = (id: string) => () => { runs.push(id); return new Promise<void>((resolve) => answers.set(id, resolve)) }
  return { clock, holds, runs, changes, run, answer: async (id: string) => { answers.get(id)!(); await Promise.resolve(); await Promise.resolve() } }
}

describe('createHolds (U2, U5)', () => {
  it('holds for exactly HOLD_MS, then runs once', () => {
    const { clock, holds, runs, run } = holdsOn()
    expect(HOLD_MS).toBe(5000)
    holds.hold('q1', { how: 'answered', words: 'Answered “Loam” · Which soil?', run: run('q1') })
    clock.advance(4_999)
    expect(runs).toEqual([])
    clock.advance(1)
    expect(runs).toEqual(['q1'])
    clock.advance(60_000)
    expect(runs).toEqual(['q1'])
  })

  it('undo before 5 s runs nothing and says so; undo after firing is refused', () => {
    const { clock, holds, runs, run } = holdsOn()
    holds.hold('q1', { how: 'resolved', words: 'Resolved · A', run: run('q1') })
    expect(holds.undo('q1')).toBe(true)
    clock.advance(10_000)
    expect(runs).toEqual([])
    expect(holds.size()).toBe(0)
    holds.hold('q2', { how: 'resolved', words: 'Resolved · B', run: run('q2') })
    clock.advance(5_000)
    expect(holds.undo('q2')).toBe(false)
  })

  it('stacks holds; newest names the last one started, and undoNewest takes it', () => {
    const { clock, holds, runs, run } = holdsOn()
    holds.hold('q1', { how: 'dismissed', words: 'Dismissed · A', run: run('q1') })
    clock.advance(1_000)
    holds.hold('r1', { how: 'pinned', words: 'Pinned for later · B', run: run('r1') })
    expect(holds.newest()).toEqual({ id: 'r1', how: 'pinned', words: 'Pinned for later · B' })
    expect(holds.undoNewest()).toBe(true)
    expect(holds.newest()).toEqual({ id: 'q1', how: 'dismissed', words: 'Dismissed · A' })
    clock.advance(4_000)
    expect(runs).toEqual(['q1'])
    expect(holds.newest()).toBeNull()
    expect(holds.undoNewest()).toBe(false)
  })

  it('a second hold on the same ask sends the first at once (U5)', () => {
    const { clock, holds, runs, run } = holdsOn()
    holds.hold('r1', { how: 'answered', words: 'Answered “Order now” · Order seeds', run: run('r1-answer') })
    clock.advance(2_000)
    holds.hold('r1', { how: 'done', words: 'Marked done · Order seeds', run: run('r1-done') })
    expect(runs).toEqual(['r1-answer'])
    expect(holds.newest()?.how).toBe('done')
    clock.advance(4_999)
    expect(runs).toEqual(['r1-answer'])
    clock.advance(1)
    expect(runs).toEqual(['r1-answer', 'r1-done'])
  })

  it('the same decision again, held or in flight, changes nothing; a different one still flushes (U5)', async () => {
    const { clock, holds, runs, run, answer } = holdsOn()
    expect(holds.hold('r1', { how: 'answered', words: 'w', run: run('r1-a'), same: 'a' })).toBe(true)
    clock.advance(2_000)
    expect(holds.hold('r1', { how: 'answered', words: 'w', run: run('r1-a2'), same: 'a' })).toBe(false)
    expect(runs).toEqual([])
    clock.advance(3_000)
    expect(runs).toEqual(['r1-a'])
    // in flight: the same press again holds nothing
    expect(holds.hold('r1', { how: 'answered', words: 'w', run: run('r1-a3'), same: 'a' })).toBe(false)
    expect(holds.newest()).toBeNull()
    await answer('r1-a')
    expect(holds.ids()).toEqual([])
    clock.advance(10_000)
    expect(runs).toEqual(['r1-a'])
    // once let go, the same decision is a new press
    expect(holds.hold('r1', { how: 'answered', words: 'w', run: run('r1-b'), same: 'a' })).toBe(true)
    expect(holds.hold('r1', { how: 'answered', words: 'w', run: run('r1-c'), same: 'b' })).toBe(true)
    expect(runs).toEqual(['r1-a', 'r1-b'])
  })

  it('keeps a fired hold in ids() until its write answers, then lets it go', async () => {
    const { clock, holds, run, answer } = holdsOn()
    holds.hold('q1', { how: 'answered', words: 'w', run: run('q1') })
    clock.advance(5_000)
    expect(holds.ids()).toEqual(['q1'])
    expect(holds.newest()).toBeNull()
    expect(holds.size()).toBe(1)
    await answer('q1')
    expect(holds.ids()).toEqual([])
    expect(holds.size()).toBe(0)
  })

  it('lets a fired hold go 30 s after firing when its write never answers', () => {
    const { clock, holds, run } = holdsOn()
    holds.hold('q1', { how: 'answered', words: 'w', run: run('q1') })
    clock.advance(5_000)
    clock.advance(29_999)
    expect(holds.ids()).toEqual(['q1'])
    clock.advance(1)
    expect(holds.ids()).toEqual([])
    expect(clock.outstanding()).toBe(0)
  })

  it('flush sends every held write now, oldest first, and leaves nothing to fire later', () => {
    const { clock, holds, runs, run } = holdsOn()
    holds.hold('q1', { how: 'answered', words: 'a', run: run('q1') })
    holds.hold('q2', { how: 'resolved', words: 'b', run: run('q2') })
    holds.hold('r1', { how: 'done', words: 'c', run: run('r1') })
    holds.undo('q2')
    holds.flush()
    expect(runs).toEqual(['q1', 'r1'])
    holds.flush()
    clock.advance(10_000)
    expect(runs).toEqual(['q1', 'r1'])
  })

  it('flushId sends one held write now and is false for one not held', () => {
    const { holds, runs, run } = holdsOn()
    holds.hold('q1', { how: 'answered', words: 'a', run: run('q1') })
    holds.hold('q2', { how: 'answered', words: 'b', run: run('q2') })
    expect(holds.flushId('q2')).toBe(true)
    expect(runs).toEqual(['q2'])
    expect(holds.flushId('q2')).toBe(false)
    expect(holds.flushId('nope')).toBe(false)
  })

  it('tells onChange after every hold, undo, firing and release', async () => {
    const { clock, holds, changes, run, answer } = holdsOn()
    holds.hold('q1', { how: 'answered', words: 'a', run: run('q1') })
    holds.hold('q2', { how: 'answered', words: 'b', run: run('q2') })
    holds.undo('q2')
    clock.advance(5_000)
    await answer('q1')
    expect(changes).toEqual([['q1'], ['q1', 'q2'], ['q1'], ['q1'], []])
  })

  it('a paint that throws never loses a write, and the flush still sends every other hold', () => {
    const clock = handClock()
    const runs: string[] = []
    const holds = createHolds({
      delayMs: HOLD_MS, setTimeoutFn: clock.setTimeoutFn, clearTimeoutFn: clock.clearTimeoutFn,
      onChange: () => { throw new Error('paint') },
    })
    const run = (id: string) => () => { runs.push(id) }
    expect(() => holds.hold('q1', { how: 'answered', words: 'a', run: run('q1') })).not.toThrow()
    clock.advance(1_000)
    holds.hold('q2', { how: 'answered', words: 'b', run: run('q2') })
    holds.hold('q3', { how: 'answered', words: 'c', run: run('q3') })
    expect(() => clock.advance(4_000)).not.toThrow()
    expect(runs).toEqual(['q1'])
    expect(() => holds.flush()).not.toThrow()
    expect(runs).toEqual(['q1', 'q2', 'q3'])
    expect(holds.undo('q2')).toBe(false)
  })

  it('a run that throws is let go, and the other holds still fire', () => {
    const { clock, holds, runs, run } = holdsOn()
    holds.hold('q1', { how: 'answered', words: 'a', run: () => { throw new Error('boom') } })
    holds.hold('q2', { how: 'answered', words: 'b', run: run('q2') })
    expect(() => clock.advance(5_000)).not.toThrow()
    expect(runs).toEqual(['q2'])
  })
})

describe('holdWords (the mockup\'s words)', () => {
  it('says what was done and to which ask', () => {
    expect(holdWords('answered', { label: 'Loam', title: 'Which soil for the raised beds?' })).toBe('Answered “Loam” · Which soil for the raised beds?')
    expect(holdWords('sent', { text: 'Use the compost from the far bin, it is ready', title: 'Which soil?' })).toBe('Sent “Use the compost from the far bin, it is…” · Which soil?')
    expect(holdWords('done', { title: 'Water the beds' })).toBe('Marked done · Water the beds')
    expect(holdWords('resolved', { title: 'A' })).toBe('Resolved · A')
    expect(holdWords('dismissed', { title: 'A' })).toBe('Dismissed · A')
    expect(holdWords('snoozed', { title: 'A' })).toBe('Not now, back in 4 hours · A')
    expect(holdWords('pinned', { title: 'A' })).toBe('Pinned for later · A')
    expect(holdWords('tomorrow', { title: 'A' })).toBe('Back tomorrow · A')
    expect(holdWords('week', { title: 'A' })).toBe('Back next week · A')
    expect(holdWords('clarify', { title: 'A' })).toBe('Asked the agent to clarify · A')
    expect(holdWords('declined', { title: 'A' })).toBe('Declined · A')
    expect(holdWords('later', { title: 'A' })).toBe('I’ll take a while: the agent was told · A')
  })
  it('shortens a long title at a word, never mid-word, and keeps a short one whole', () => {
    const title = 'Should the orchard path be paved with stone from the old garden wall?'
    expect(holdWords('resolved', { title })).toBe('Resolved · Should the orchard path be paved with stone…')
    expect(holdWords('resolved', { title: 'Plant the tulips?' })).toBe('Resolved · Plant the tulips?')
  })
})

describe('markOnHold (U1)', () => {
  it('marks the held items and rows and clears a mark left by an earlier load', () => {
    const q1 = { id: 'q1' } as Record<string, unknown>
    const q2 = { id: 'q2', onHold: true } as Record<string, unknown>
    const n1 = { id: 'n1' } as Record<string, unknown>
    const d1 = { id: 'd1' } as Record<string, unknown>
    const r1 = { id: 'r1' } as Record<string, unknown>
    const g = { needsYou: [{ items: [q1, q2] }], notes: [{ items: [n1] }], done: [d1] }
    markOnHold({ g, boards: [{ rows: [r1] }] }, new Set(['q1', 'd1', 'r1']))
    expect([q1.onHold, 'onHold' in q2, 'onHold' in n1, d1.onHold, r1.onHold]).toEqual([true, false, false, true, true])
  })
  it('accepts a page with no boards and no groups', () => {
    expect(() => markOnHold({ g: { needsYou: [], notes: [], done: [] }, boards: undefined as never }, new Set())).not.toThrow()
  })
})
