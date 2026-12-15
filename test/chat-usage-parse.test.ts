// #693 release 1: the pure rule for one Claude Code transcript line's token usage (src/chat-parse.ts).
import { describe, expect, it } from 'vitest'
import { claudeUsageRecord } from '../src/chat-parse.js'

const usage = (o: Partial<Record<string, unknown>> = {}) => ({
  input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 2000, cache_read_input_tokens: 0, ...o,
})
const assistant = (o: Record<string, unknown> = {}, message: Record<string, unknown> = {}) => JSON.stringify({
  parentUuid: null, isSidechain: false, type: 'assistant', timestamp: '2026-12-14T10:00:00.000Z',
  message: { id: 'msg_A', model: 'claude-x', role: 'assistant', content: [{ type: 'text', text: 'SECRET words' }], usage: usage(), ...message },
  ...o,
})

describe('claudeUsageRecord (#693)', () => {
  it('copies the four numbers, the message id, the subagent flag and the time, and nothing else', () => {
    const r = claudeUsageRecord(assistant())
    expect(r).toEqual({ id: 'msg_A', input: 10, cacheWrite: 2000, cacheRead: 0, output: 5, sidechain: false, atMs: Date.parse('2026-12-14T10:00:00.000Z') })
    expect(JSON.stringify(r)).not.toContain('SECRET')
    expect(claudeUsageRecord(assistant({ isSidechain: true }))).toMatchObject({ sidechain: true })
  })

  it('is null for a record that is not an assistant record', () => {
    for (const line of [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'the "assistant" said' } }),
      JSON.stringify({ type: 'system', subtype: 'compact_boundary' }),
      JSON.stringify({ type: 'summary', summary: 'x' }),
      '', 'not json', '[1,2]', 'null',
    ]) expect(claudeUsageRecord(line), line).toBeNull()
  })

  it('fails closed: an assistant record without the expected numbers is "bad", never a partial count', () => {
    const bad = [
      assistant({}, { usage: undefined }),
      assistant({}, { usage: null }),
      assistant({}, { usage: usage({ output_tokens: undefined }) }),
      assistant({}, { usage: usage({ input_tokens: '10' }) }),
      assistant({}, { usage: usage({ cache_read_input_tokens: -1 }) }),
      assistant({}, { usage: usage({ cache_creation_input_tokens: 1.5 }) }),
      assistant({}, { usage: usage({ input_tokens: 2 ** 53 }) }),
      assistant({}, { id: undefined }),
      assistant({}, { id: '' }),
      assistant({}, { id: 7 }),
      assistant({}, { id: 'x'.repeat(201) }),
      assistant({ message: 'text' }),
      assistant({ message: null }),
      assistant().slice(0, -5),
      '{"type": "assistant", "message": {',
    ]
    for (const line of bad) expect(claudeUsageRecord(line), line).toBe('bad')
  })

  it('reads a missing or unreadable time as no time, which leaves the record out of the day windows only', () => {
    expect(claudeUsageRecord(assistant({ timestamp: undefined }))).toMatchObject({ atMs: null, input: 10 })
    expect(claudeUsageRecord(assistant({ timestamp: 'yesterday' }))).toMatchObject({ atMs: null })
  })
})
