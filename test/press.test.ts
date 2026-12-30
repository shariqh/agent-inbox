// public/press.js (slow links, #669): the state of one press per ask. Taken at once, inert while in
// flight, sent on an answer that took it, and back to unpressed with a reason when the write fails.
import { describe, expect, it } from 'vitest'
import { PRESS_FAILED, PRESS_LIMIT_MS, PRESS_TIMED_OUT, createPresses } from '../public/press.js'

describe('the press words and limit', () => {
  it('gives a write 30 seconds and says so', () => {
    expect(PRESS_LIMIT_MS).toBe(30_000)
    expect(PRESS_FAILED).toBe('Not sent. Try again.')
    expect(PRESS_TIMED_OUT).toBe('No answer after 30 seconds. Try again.')
  })
})

describe('createPresses', () => {
  it('marks the pressed control sending and every other control of its ask held', () => {
    const presses = createPresses()
    const token = presses.start('q1', 'option:Ship')
    expect(token).not.toBeNull()
    expect(presses.look('q1', 'option:Ship')).toBe('sending')
    expect(presses.look('q1', 'send')).toBe('held')
    expect(presses.look('q2', 'option:Ship')).toBeNull()
    expect(presses.live('q1')).toBe(true)
    expect(presses.live('q2')).toBe(false)
  })

  it('refuses a second press of the same ask while one is in flight, and allows another ask', () => {
    const presses = createPresses()
    presses.start('q1', 'option:Ship')
    expect(presses.start('q1', 'option:Ship')).toBeNull()
    expect(presses.start('q1', 'send')).toBeNull()
    expect(presses.start('q2', 'send')).not.toBeNull()
  })

  it('is sent once a write is answered ok, stays inert, and is forgotten when its handler ends', () => {
    const presses = createPresses()
    const token = presses.start('r1', 'handled')!
    expect(presses.answered(token, 'ok')).toBe('r1')
    expect(presses.look('r1', 'handled')).toBe('sent')
    expect(presses.look('r1', 'send')).toBe('held')
    expect(presses.start('r1', 'send')).toBeNull()
    expect(presses.reason('r1')).toBe('')
    expect(presses.end(token)).toBe('r1')
    expect(presses.look('r1', 'handled')).toBeNull()
    expect(presses.live('r1')).toBe(false)
    expect(presses.start('r1', 'send')).not.toBeNull()
  })

  it('ends the look at once on a failed write and keeps the reason until the handler ends', () => {
    const presses = createPresses()
    const token = presses.start('q1', 'resolve')!
    expect(presses.answered(token, 'failed')).toBe('q1')
    expect(presses.look('q1', 'resolve')).toBeNull()
    expect(presses.look('q1', 'dismiss')).toBeNull()
    expect(presses.live('q1')).toBe(false)
    expect(presses.reason('q1')).toBe(PRESS_FAILED)
    expect(presses.end(token)).toBe('q1')
    expect(presses.reason('q1')).toBe('')
  })

  it('says the time limit when the write timed out', () => {
    const presses = createPresses()
    const token = presses.start('q1', 'option:Ship')!
    presses.answered(token, 'timeout')
    expect(presses.reason('q1')).toBe(PRESS_TIMED_OUT)
    expect(presses.look('q1', 'option:Ship')).toBeNull()
  })

  it('leaves a refusal to its handler: still sending, no reason of its own', () => {
    const presses = createPresses()
    const token = presses.start('r1', 'send')!
    expect(presses.answered(token, 'refused')).toBeNull()
    expect(presses.look('r1', 'send')).toBe('sending')
    expect(presses.reason('r1')).toBe('')
    // a resend after the re-read (#636) can still take it
    expect(presses.answered(token, 'ok')).toBe('r1')
    expect(presses.look('r1', 'send')).toBe('sent')
  })

  it('ends a refusal its handler has explained at once, with that reason or none (review P2)', () => {
    const presses = createPresses()
    const token = presses.start('q1', 'resolve')!
    presses.answered(token, 'refused')
    expect(presses.refused(token, PRESS_FAILED)).toBe('q1')
    expect(presses.look('q1', 'resolve')).toBeNull()
    expect(presses.look('q1', 'dismiss')).toBeNull()
    expect(presses.live('q1')).toBe(false)
    expect(presses.reason('q1')).toBe(PRESS_FAILED)
    // a second explanation, or one after the end, changes nothing
    expect(presses.refused(token)).toBeNull()
    expect(presses.start('q1', 'resolve')).not.toBeNull()
    const other = presses.start('q2', 'pin')!
    expect(presses.refused(other)).toBe('q2')
    expect(presses.reason('q2')).toBe('')
  })

  it('takes only the first answer that changes the look', () => {
    const presses = createPresses()
    const token = presses.start('q1', 'send')!
    presses.answered(token, 'ok')
    expect(presses.answered(token, 'failed')).toBeNull()
    expect(presses.look('q1', 'send')).toBe('sent')
    expect(presses.reason('q1')).toBe('')
  })

  it('lets a new press replace a failed one whose handler still runs, and the old end leaves it alone', () => {
    const presses = createPresses()
    const first = presses.start('q1', 'option:Ship')!
    presses.answered(first, 'failed')
    const second = presses.start('q1', 'option:Hold')
    expect(second).not.toBeNull()
    expect(presses.reason('q1')).toBe('')
    expect(presses.look('q1', 'option:Hold')).toBe('sending')
    // the first handler finishing, and a late answer to its write, change nothing of the second
    expect(presses.answered(first, 'ok')).toBeNull()
    expect(presses.end(first)).toBeNull()
    expect(presses.look('q1', 'option:Hold')).toBe('sending')
    expect(presses.end(second!)).toBe('q1')
    expect(presses.live('q1')).toBe(false)
  })

  it('a quiet press locks its ask and draws nothing until it is shown, then reads as any press', () => {
    const presses = createPresses()
    const token = presses.start('r1', 'option:Ship', true)!
    expect(presses.control(token, 'r1')).toBe('option:Ship')
    expect(presses.control(token, 'r2')).toBeNull()
    expect(presses.quiet('r1')).toBe(true)
    expect(presses.look('r1', 'option:Ship')).toBeNull()
    expect(presses.start('r1', 'option:Hold')).toBeNull()
    presses.show('r1')
    expect(presses.quiet('r1')).toBe(false)
    expect(presses.look('r1', 'option:Ship')).toBe('sending')
    expect(presses.look('r1', 'option:Hold')).toBe('held')
    presses.answered(token, 'timeout')
    expect(presses.quiet('r1')).toBe(false)
    expect(presses.reason('r1')).toBe('No answer after 30 seconds. Try again.')
  })

  it('ignores answers and ends for a token it never gave', () => {
    const presses = createPresses()
    expect(presses.answered(42, 'ok')).toBeNull()
    expect(presses.end(42)).toBeNull()
  })
})
