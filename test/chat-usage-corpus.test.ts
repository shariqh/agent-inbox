// #693: the cost corpus's generator at a tiny scale, and the counter's totals on it match the generator's own.
import { afterEach, describe, expect, it } from 'vitest'
import { createChatUsage } from '../src/chat-usage.js'
import { buildCorpus } from './usage-corpus.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(() => removeScratchDirs())

describe('usage corpus (#693)', () => {
  it('builds transcripts whose totals the counter reproduces chat by chat', async () => {
    const dir = scratchDir('usage-corpus-')
    const now = Date.now()
    const expected = buildCorpus(dir, 0.002, now)
    expect(expected.mainFiles).toBe(6)
    expect(expected.subagentFiles).toBe(12)
    const c = createChatUsage({ home: dir, now: () => now, limits: { sliceBytes: 64 * 1024 } })
    for (let i = 0; i < 100 && !(await c.pass()).done; i++) { /* until every chat is counted */ }
    for (const [id, want] of Object.entries(expected.chats)) {
      expect(c.chat(id), id).toMatchObject({ state: 'counted', ...want })
    }
    expect(c.work().bytesRead).toBe(expected.bytes)
  }, 60_000)
})
