// Issue #705 — which tool calls name an opencode session, and the Agent Inbox session id each gets.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { derivedSessionId, hostSessionOf, makeHostSessions, OPENCODE_SESSION_META } from '../src/host-session.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PROCESS = '3b0f6c52-8d1e-4c4f-9a57-2f1e0f6d9c11'
const meta = (value: unknown) => ({ [OPENCODE_SESSION_META]: value })

describe('hostSessionOf', () => {
  it('reads the key opencode sends, as given', () => {
    expect(OPENCODE_SESSION_META).toBe('ai.opencode/sessionID')
    expect(hostSessionOf('opencode', meta('ses_0c1f9a7e2b3dAbCdEfGhIjKlMn'))).toBe('ses_0c1f9a7e2b3dAbCdEfGhIjKlMn')
    // opaque: no prefix is assumed
    expect(hostSessionOf('opencode', meta('x'))).toBe('x')
    expect(hostSessionOf('opencode', meta('~'.repeat(128)))).toBe('~'.repeat(128))
    expect(hostSessionOf('opencode', { other: 1, ...meta('ses_A') })).toBe('ses_A')
  })

  it('scopes nothing when the call carries no usable id', () => {
    for (const absent of [undefined, null, 'ses_A', 7, {}, { 'ai.opencode/sessionid': 'ses_A' }]) {
      expect(hostSessionOf('opencode', absent), JSON.stringify(absent)).toBeNull()
    }
    for (const bad of ['', ' ', 'ses A', 'ses_A ', '\tses', 'ses\n', 'x'.repeat(129), 'ses_\u00e9', 'ses_\u0000', 'ses_\u007f', 42, true, null, ['ses_A'], { id: 'ses_A' }]) {
      expect(hostSessionOf('opencode', meta(bad)), JSON.stringify(bad)).toBeNull()
    }
  })

  it('ignores the key from every client but opencode', () => {
    for (const agent of ['claude-code', 'copilot', 'unknown', 'codex', 'OpenCode', '']) {
      expect(hostSessionOf(agent, meta('ses_A')), agent).toBeNull()
    }
  })
})

describe('derivedSessionId', () => {
  it('is a lowercase UUID that watch-cli accepts, version 8 and the RFC 9562 variant', () => {
    const id = derivedSessionId(PROCESS, 'ses_A')
    expect(id).toMatch(UUID)
    expect(id[14]).toBe('8')
    expect('89ab').toContain(id[19]!)
  })

  it('is sha256 of the process session, a newline and the opencode id', () => {
    const hex = createHash('sha256').update(`${PROCESS}\nses_A`).digest('hex')
    const id = derivedSessionId(PROCESS, 'ses_A').replaceAll('-', '')
    expect(id.slice(0, 12)).toBe(hex.slice(0, 12))
    expect(id.slice(13, 16)).toBe(hex.slice(13, 16))
    expect(id.slice(17, 32)).toBe(hex.slice(17, 32))
  })

  it('is stable for one server and differs per opencode session and per server', () => {
    expect(derivedSessionId(PROCESS, 'ses_A')).toBe(derivedSessionId(PROCESS, 'ses_A'))
    expect(derivedSessionId(PROCESS, 'ses_A')).not.toBe(derivedSessionId(PROCESS, 'ses_B'))
    expect(derivedSessionId(PROCESS, 'ses_A')).not.toBe(derivedSessionId('a1b2c3d4-0000-4000-8000-000000000000', 'ses_A'))
    expect(derivedSessionId(PROCESS, 'ses_A')).not.toBe(PROCESS)
  })
})

describe('makeHostSessions', () => {
  type Entry = { id: string; hostSession: string; n: number }
  const build = (cap?: number) => {
    let made = 0
    const evicted: string[] = []
    const map = makeHostSessions<Entry>(PROCESS, (id, hostSession) => ({ id, hostSession, n: ++made }), {
      ...(cap === undefined ? {} : { cap }),
      evicted: (entry, hostSession) => { expect(entry.hostSession).toBe(hostSession); evicted.push(hostSession) },
    })
    return { map, made: () => made, evicted }
  }

  it('creates one entry per opencode session, on first use, with its derived id', () => {
    const { map, made } = build()
    const a = map.get('ses_A')
    expect(a).toEqual({ id: derivedSessionId(PROCESS, 'ses_A'), hostSession: 'ses_A', n: 1 })
    expect(map.get('ses_A')).toBe(a)
    expect(map.get('ses_B').n).toBe(2)
    expect(made()).toBe(2)
    expect(map.ids()).toEqual([derivedSessionId(PROCESS, 'ses_A'), derivedSessionId(PROCESS, 'ses_B')])
  })

  describe('which sessions are recent', () => {
    afterEach(() => { vi.useRealTimers() })
    const DAY = 24 * 60 * 60_000

    it('lists only the sessions used within the window, and says how long one was silent', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(0)
      const { map } = build()
      map.get('ses_A')
      map.get('ses_B')
      vi.setSystemTime(DAY - 1)
      map.get('ses_B')
      expect(map.recentIds(DAY)).toEqual([derivedSessionId(PROCESS, 'ses_A'), derivedSessionId(PROCESS, 'ses_B')])
      vi.setSystemTime(DAY)
      expect(map.recentIds(DAY)).toEqual([derivedSessionId(PROCESS, 'ses_B')])
      expect(map.quietFor('ses_A')).toBe(DAY)
      expect(map.quietFor('ses_B')).toBe(1)
      expect(map.quietFor('ses_never')).toBe(0)
      // every id handed out stays in ids() for the exit
      expect(map.ids()).toHaveLength(2)
    })

    it('counts a session as used when its entry was evicted, and again when it returns', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(0)
      const { map } = build(1)
      map.get('ses_A')
      map.get('ses_B')
      expect(map.recentIds(DAY)).toEqual([derivedSessionId(PROCESS, 'ses_A'), derivedSessionId(PROCESS, 'ses_B')])
      vi.setSystemTime(2 * DAY)
      expect(map.recentIds(DAY)).toEqual([])
      map.get('ses_A')
      expect(map.recentIds(DAY)).toEqual([derivedSessionId(PROCESS, 'ses_A')])
    })
  })

  it('never falls back past 256: it evicts the least recently used entry, and a returning session gets its id back', () => {
    const { map, evicted } = build()
    for (let n = 0; n < 256; n++) map.get(`ses_${n}`)
    map.get('ses_0') // used again: ses_1 is now the oldest
    const extra = map.get('ses_256')
    expect(extra.id).toBe(derivedSessionId(PROCESS, 'ses_256'))
    expect(evicted).toEqual(['ses_1'])
    const back = map.get('ses_1')
    expect(back.id).toBe(derivedSessionId(PROCESS, 'ses_1'))
    expect(back.n).toBe(258)
    expect(evicted).toEqual(['ses_1', 'ses_2'])
    // every id handed out stays listed, evicted or not, once each
    expect(map.ids()).toHaveLength(257)
    expect(new Set(map.ids()).size).toBe(257)
  })

  it('honours a smaller cap', () => {
    const { map, evicted } = build(2)
    map.get('a')
    map.get('b')
    expect(map.get('c').hostSession).toBe('c')
    expect(evicted).toEqual(['a'])
    expect(map.get('b').n).toBe(2)
  })
})
