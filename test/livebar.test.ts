import { describe, it, expect } from 'vitest'
import { liveSummary, lastActivityAt, isDormant, activitySynopsis, sessionBuild, activityFrameKey, sessionsSummary } from '../public/livebar.js'

const NOW = Date.parse('2026-07-24T12:00:00.000Z')
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const sess = (o: Partial<Record<string, unknown>> = {}) => ({
  session: 's1', project: 'oris', agent: 'claude-code', stream: '', doing: 'working',
  last_doing: 'working', detail: '', children: [], idle: false, updated_at: at(1000), started_at: at(60_000),
  last_call_at: at(1000), ...o,
})

describe('liveSummary', () => {
  it('counts only non-idle sessions and labels them project/agent', () => {
    const s = liveSummary([sess(), sess({ session: 's2', project: 'api', idle: true })], NOW)
    expect(s.count).toBe(1)
    expect(s.idleCount).toBe(1)
    expect(s.label).toBe('1 reporting work')
    expect(s.sessions).toEqual([{
      session: 's1', project: 'oris', agent: 'claude-code',
      label: 'oris/claude-code', tone: 'fresh',
    }])
  })

  it('pluralises', () => {
    const s = liveSummary([sess(), sess({ session: 's2', project: 'api' })], NOW)
    expect(s.label).toBe('2 reporting work')
  })

  it('does not mistake a connected agent with no task report for no running agents', () => {
    const s = liveSummary([sess({ idle: true })], NOW)
    expect(s.count).toBe(0)
    expect(s.idleCount).toBe(1)
    expect(s.tone).toBe('idle')
    expect(s.label).toBe('1 connected · no task reported')
    expect(s.sessions).toEqual([])
  })

  it('empty activity is idle, never a crash', () => {
    expect(liveSummary([], NOW).label).toBe('no agent connections')
    expect(liveSummary(undefined as never, NOW).label).toBe('no agent connections')
  })

  it('keeps connections without task reports visible even when they make recent calls', () => {
    const s = liveSummary([
      sess({ idle: true, doing: 'open', last_doing: '', last_call_at: at(0) }),
      sess({ session: 's2', idle: true, doing: 'open', last_doing: '', last_call_at: null }),
    ], NOW)
    expect(s.label).toBe('2 connected · no task reported')
    expect(s.count).toBe(0)
    expect(s.idleCount).toBe(2)
  })

  it('strip tone is the FRESHEST session — one live agent must not read as quiet', () => {
    const s = liveSummary([sess({ last_call_at: at(10 * 60_000) }), sess({ session: 's2', last_call_at: at(500) })], NOW)
    expect(s.tone).toBe('fresh')
  })

  it('per-session tones use the shared freshness scale', () => {
    const s = liveSummary([
      sess({ session: 'a', last_call_at: at(500) }),
      sess({ session: 'b', last_call_at: at(2 * 60_000) }),
      sess({ session: 'c', last_call_at: at(30 * 60_000) }),
    ], NOW)
    expect(s.sessions.map((x) => x.tone)).toEqual(['fresh', 'aging', 'quiet'])
  })

  // Issue #45 — `updated_at` is bumped every 5 minutes by the server's liveness
  // heartbeat whether or not the agent did anything, so a dot keyed on it
  // re-greened forever and "last activity 30s ago" was never more than a claim
  // that the process had not crashed.
  it('tone reads the last REAL call, never the liveness heartbeat', () => {
    const s = liveSummary([sess({ updated_at: at(0), last_call_at: at(20 * 60_000) })], NOW)
    expect(s.sessions[0]!.tone).toBe('quiet')
  })
})

describe('lastActivityAt / isDormant (#45)', () => {
  it('prefers the real-call stamp and falls back to session start, never to the heartbeat', () => {
    expect(lastActivityAt(sess({ last_call_at: at(5000), started_at: at(9e6), updated_at: at(0) }))).toBe(at(5000))
    // NULL until a session makes its first call — a just-connected presence row
    expect(lastActivityAt(sess({ last_call_at: null, started_at: at(9e6), updated_at: at(0) }))).toBe(at(9e6))
  })

  it('marks a session nobody has touched in hours, and only that one', () => {
    expect(isDormant(sess({ last_call_at: at(9 * 3600_000), updated_at: at(0) }), NOW)).toBe(true)
    expect(isDormant(sess({ last_call_at: at(60 * 60_000) }), NOW)).toBe(false)
    expect(isDormant(sess({ last_call_at: at(1000) }), NOW)).toBe(false)
  })
})

describe('activitySynopsis', () => {
  it('uses the last meaningful claim without reviving it as current work', () => {
    expect(activitySynopsis(sess({ doing: 'open', idle: true, last_doing: 'Preparing the release' }))).toEqual({
      text: 'Preparing the release',
      historical: true,
    })
  })

  it('is explicit when a session has never reported an activity summary', () => {
    expect(activitySynopsis(sess({ doing: 'open', idle: true, last_doing: '' }))).toEqual({
      text: 'No task reported yet',
      historical: false,
    })
  })
})

// Issue #197 — which Agent Inbox build a session runs, and what would update it.
// Display only, and it never gives advice nothing backs: both versions must be
// strict semver before anything is compared, a session whose own version is
// unknown renders nothing, and the advice follows where THAT SESSION runs from
// (its recorded server_source), what ITS HOST is registered to run (part 2) and
// the viewer's verified runtime state.
describe('sessionBuild', () => {
  const ON_CURRENT = { claude: { kind: 'runtime', version: '1.3.0' }, copilot: { kind: 'runtime', version: '1.3.0' } }
  const RELEASE_READY = { current: '1.3.0', mode: 'release', runtimeInstalled: true, updatable: true, hosts: ON_CURRENT }
  const build = (own: unknown, info: unknown = RELEASE_READY, source: unknown = 'runtime', agent = 'claude-code') =>
    sessionBuild(sess({ server_version: own, server_source: source, agent }), info)
  const isOlder = (own: string, current: string) => build(own, { ...RELEASE_READY, current })?.older
  const hint = (info: unknown, source: unknown, agent = 'claude-code') => build('1.2.8', info, source, agent)?.hint
  const RESTART = 'older build (v1.2.8) — restart this session to load v1.3.0'
  const UPDATE = 'older build (v1.2.8) — update agents from Setup, then restart this session'
  const NONE = 'older build (v1.2.8)'
  const withClaude = (claude: unknown, info: Record<string, unknown> = RELEASE_READY) =>
    ({ ...info, hosts: { ...ON_CURRENT, claude } })
  const MATCHED_COPILOT = { ...RELEASE_READY, hosts: { claude: { kind: 'none' }, copilot: { kind: 'runtime', version: '1.3.0' } } }

  it('labels a session on the current build and says nothing more', () => {
    expect(build('1.3.0')).toEqual({ label: 'v1.3.0', older: false, newer: false, hint: '' })
    // a session NEWER than this viewer whose host also runs that newer build:
    // a restart changes nothing, so there is nothing to say
    expect(build('1.4.0', withClaude({ kind: 'runtime', version: '1.4.0' }))).toEqual({ label: 'v1.4.0', older: false, newer: false, hint: '' })
  })

  it('a runtime session restarts into the new build only once its own host is registered to it', () => {
    expect(build('1.2.8')).toEqual({ label: 'v1.2.8', older: true, newer: false, hint: RESTART })
    // the host is registered to a build newer still: a restart loads that one
    expect(hint(withClaude({ kind: 'runtime', version: '1.4.0' }), 'runtime'))
      .toBe('older build (v1.2.8) — restart this session to load v1.4.0')
  })

  it('maps each session to its own host: a Copilot session follows Copilot\'s registration, not Claude\'s', () => {
    const split = { ...RELEASE_READY, hosts: { claude: { kind: 'runtime', version: '1.3.0' }, copilot: { kind: 'runtime', version: '1.2.8' } } }
    expect(hint(split, 'runtime', 'claude-code')).toBe(RESTART)
    expect(hint(split, 'runtime', 'copilot')).toBe(UPDATE)
  })

  it('an opencode session follows its own registration, and says nothing while the viewer reports none (#704)', () => {
    expect(hint(RELEASE_READY, 'runtime', 'opencode')).toBe(NONE)
    const registered = { ...RELEASE_READY, hosts: { ...ON_CURRENT, opencode: { kind: 'runtime', version: '1.3.0' } } }
    expect(hint(registered, 'runtime', 'opencode')).toBe(RESTART)
  })

  it('a runtime session whose host still runs an older Setup runtime: update agents from Setup first', () => {
    for (const runtimeInstalled of [true, false]) {
      expect(hint(withClaude({ kind: 'runtime', version: '1.2.8' }, { ...RELEASE_READY, runtimeInstalled }), 'runtime'), String(runtimeInstalled))
        .toBe(UPDATE)
    }
    // even while the new runtime is not installed yet, a restart alone changes nothing
    expect(hint(withClaude({ kind: 'runtime', version: '1.1.0' }, { ...RELEASE_READY, runtimeInstalled: false }), 'runtime'))
      .toBe(UPDATE)
  })

  it('points at Setup only when Setup would offer the update: never when its bundled runtime does not verify', () => {
    // the runtime is installed, but the app's own copy no longer verifies, so
    // Setup shows no action: Live must not point at a button that is not there
    for (const updatable of [false, undefined, 'yes', 1]) {
      expect(hint(withClaude({ kind: 'runtime', version: '1.2.8' }, { ...RELEASE_READY, runtimeInstalled: true, updatable }), 'runtime'), String(updatable))
        .toBe(NONE)
    }
  })

  it('marks a runtime session NEWER than what its host now runs: after matching agents back to this app', () => {
    // matched down from v1.4.0: the host now runs this app's v1.3.0, the session still v1.4.0
    expect(build('1.4.0')).toEqual({
      label: 'v1.4.0', older: false, newer: true, hint: 'newer build (v1.4.0) — restart this session to load v1.3.0',
    })
    expect(build('1.3.1+build.2', MATCHED_COPILOT, 'runtime', 'copilot')).toEqual({
      label: 'v1.3.1+build.2', older: false, newer: true, hint: 'newer build (v1.3.1+build.2) — restart this session to load v1.3.0',
    })
  })

  it('no newer marker unless a restart would load this app\'s build', () => {
    // the host was not matched: a restart loads the newer build again
    expect(build('1.4.0', withClaude({ kind: 'runtime', version: '1.4.0' }))?.newer).toBe(false)
    expect(build('1.5.0', withClaude({ kind: 'runtime', version: '1.4.0' }))?.newer).toBe(false)
    // the host runs an older runtime: a restart would move this session below the app
    expect(build('1.4.0', withClaude({ kind: 'runtime', version: '1.2.8' }))?.newer).toBe(false)
    for (const claude of [{ kind: 'none' }, { kind: 'checkout' }, { kind: 'other' }, { kind: 'unknown' }, null]) {
      expect(build('1.4.0', withClaude(claude))?.newer, JSON.stringify(claude)).toBe(false)
    }
    // a checkout session, a client that is neither host, a legacy row, a checkout viewer
    expect(build('1.4.0', RELEASE_READY, 'checkout')?.newer).toBe(false)
    expect(build('1.4.0', RELEASE_READY, 'runtime', 'codex')?.newer).toBe(false)
    expect(build('1.4.0', RELEASE_READY, null)?.newer).toBe(false)
    expect(build('1.4.0', { ...RELEASE_READY, mode: 'dev' })?.newer).toBe(false)
    expect(build('1.4.0', { ...RELEASE_READY, hosts: undefined })?.newer).toBe(false)
  })

  it('a runtime session gets no advice its host registration cannot back', () => {
    for (const claude of [
      { kind: 'none' },
      { kind: 'checkout' },
      { kind: 'other' },
      { kind: 'unknown' },
      { kind: 'runtime' }, // a runtime whose version could not be read
      { kind: 'runtime', version: 'latest' },
      undefined,
      null,
    ]) {
      expect(hint(withClaude(claude), 'runtime'), JSON.stringify(claude)).toBe(NONE)
    }
    // an older viewer, or one that could not read any registration
    for (const hosts of [undefined, null, {}, 'claude']) {
      expect(hint({ ...RELEASE_READY, hosts }, 'runtime'), JSON.stringify(hosts)).toBe(NONE)
    }
    // a client that is neither host Setup manages
    for (const agent of ['codex', 'unknown', '']) {
      expect(hint(RELEASE_READY, 'runtime', agent), agent).toBe(NONE)
    }
  })

  it('a runtime session: no advice when this viewer cannot install or update one', () => {
    for (const info of [
      { ...withClaude({ kind: 'runtime', version: '1.2.8' }), runtimeInstalled: null, updatable: false },
      { ...withClaude({ kind: 'runtime', version: '1.2.8' }), runtimeInstalled: 'yes', updatable: false },
      { current: '1.3.0', mode: 'dev', runtimeInstalled: null, hosts: ON_CURRENT },
      { ...RELEASE_READY, mode: 'hosted' },
    ]) {
      expect(hint(info, 'runtime'), JSON.stringify(info)).toBe(NONE)
    }
  })

  it('a session running from a checkout: update and rebuild it, whatever the viewer is', () => {
    for (const info of [
      RELEASE_READY,
      { ...RELEASE_READY, runtimeInstalled: false },
      { ...RELEASE_READY, runtimeInstalled: null },
      { current: '1.3.0', mode: 'dev', runtimeInstalled: null },
    ]) {
      expect(hint(info, 'checkout'), JSON.stringify(info))
        .toBe('older build (v1.2.8) — update and rebuild its checkout, then restart this session')
    }
  })

  it('a session whose source is unknown, as on a legacy row, gets no advice', () => {
    for (const source of [null, undefined, '', 'app', 'RUNTIME']) {
      expect(sessionBuild(sess({ server_version: '1.2.8', server_source: source }), RELEASE_READY)?.hint, String(source))
        .toBe('older build (v1.2.8)')
    }
  })

  it('compares numerically, never as text, without losing precision', () => {
    expect(isOlder('1.9.0', '1.10.0')).toBe(true)
    expect(isOlder('1.10.0', '1.9.0')).toBe(false)
    expect(isOlder('1.2.9', '1.2.10')).toBe(true)
    expect(isOlder('0.9.9', '1.0.0')).toBe(true)
    expect(isOlder('1.2.9007199254740992', '1.2.9007199254740993')).toBe(true)
  })

  it('follows semver precedence for pre-releases and ignores build metadata', () => {
    // the precedence chain from semver.org §11, each strictly older than the next
    const chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']
    for (let i = 1; i < chain.length; i++) {
      expect(isOlder(chain[i - 1]!, chain[i]!), `${chain[i - 1]} < ${chain[i]}`).toBe(true)
      expect(isOlder(chain[i]!, chain[i - 1]!), `${chain[i]} !< ${chain[i - 1]}`).toBe(false)
    }
    expect(build('1.3.0+abc123')).toEqual({ label: 'v1.3.0+abc123', older: false, newer: false, hint: '' })
    expect(isOlder('1.3.0', '1.3.0+abc123')).toBe(false)
  })

  it('renders nothing for a session with no version or one that is not semver', () => {
    for (const own of [undefined, null, '', 'v1.2.8', '1.2', '1.2.8.1', '01.2.8', '1.2.8-', 'latest', '<img src=x onerror=alert(1)>', 128, `1.2.8-${'x'.repeat(80)}`]) {
      expect(build(own), String(own)).toBeNull()
    }
    expect(sessionBuild(null, RELEASE_READY)).toBeNull()
  })

  it('still labels the session, but never hints, when the current build is unknown', () => {
    for (const info of [undefined, null, {}, { ...RELEASE_READY, current: null }, { ...RELEASE_READY, current: '1.3' }, { ...RELEASE_READY, current: '<b>1.4.0</b>' }]) {
      expect(sessionBuild(sess({ server_version: '1.2.6', server_source: 'runtime' }), info), JSON.stringify(info))
        .toEqual({ label: 'v1.2.6', older: false, newer: false, hint: '' })
    }
  })
})

// Issue #298: the poll compares /api/activity by what Live can show.
describe('activityFrameKey', () => {
  const key = (o: Partial<Record<string, unknown>> = {}) => activityFrameKey([sess(o)])

  it('ignores the liveness heartbeat, which nothing displays', () => {
    expect(key({ updated_at: at(1) })).toBe(key())
  })
  it('keeps every field Live displays or derives from', () => {
    for (const change of [
      { last_call_at: at(2) }, { started_at: at(2) }, { doing: 'other' }, { idle: true },
      { children: [{ name: 'sub', doing: 'x' }] }, { last_doing: 'before' }, { detail: 'more' },
      { server_version: '1.2.6' }, { server_source: 'checkout' }, { project: 'other' }, { agent: 'copilot' },
    ]) expect(key(change), JSON.stringify(change)).not.toBe(key())
  })
  it('keeps the heartbeat when it is the only activity time a row has', () => {
    const bare = { last_call_at: null, started_at: null }
    expect(key({ ...bare, updated_at: at(1) })).not.toBe(key(bare))
  })
  it('keeps the order rows arrive in, and rows arriving or leaving', () => {
    const a = sess({ session: 'a' })
    const b = sess({ session: 'b' })
    expect(activityFrameKey([a, b])).not.toBe(activityFrameKey([b, a]))
    expect(activityFrameKey([a])).not.toBe(activityFrameKey([a, b]))
  })
})

describe('sessionsSummary (#466)', () => {
  it('counts a running host turn as working, as the cards do', () => {
    const now = Date.parse('2026-11-05T12:00:00.000Z')
    const ago = (ms: number) => new Date(now - ms).toISOString()
    const rows = [
      { session: 'a', project: 'p', doing: 'open', idle: true, started_at: ago(3_600_000), last_call_at: ago(2_400_000), host_turn_at: ago(60_000) },
      { session: 'b', project: 'p', doing: 'open', idle: true, started_at: ago(3_600_000), last_call_at: ago(2_400_000) },
    ]
    // release 5 (T7): the words come from the strip's model; a running turn still sets a working tone, never 'connected'
    expect(sessionsSummary(rows, now)).toEqual({ tone: 'quiet', older: 0 })
  })

  it('keeps only the tone and the older count, idle before the first read (T7)', () => {
    expect(sessionsSummary(null, Date.parse('2026-11-05T12:00:00.000Z'))).toEqual({ tone: 'idle', older: 0 })
  })
})

describe('sessionBuild in All (#787)', () => {
  it('asks no studio session to update agents', () => {
    const info = { current: '3.12.0', mode: 'release', runtimeInstalled: true, updatable: true, hosts: {} }
    expect(sessionBuild(sess({ server_version: '3.11.0' }), info)?.older).toBe(true)
    expect(sessionBuild(sess({ session: 'ab12cd34_s1', mac: 'ab12cd34', server_version: '3.11.0' }), info)).toBeNull()
    expect(sessionBuild(sess({ session: 'ab12cd34_s1', mac: 'this', server_version: '3.11.0' }), info)).toBeNull()
  })
})
