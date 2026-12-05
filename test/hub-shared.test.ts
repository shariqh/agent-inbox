// Settings slice 2, decision 4: the hub's Google Drive in This Mac's own Settings, main's half on the connecting
// Mac (electron/hub-shared.cjs). This Mac's own page names a hub id and one of five action words; main builds the
// request from a fixed route table (the hub's origin from the connection, `Origin` for a POST, no other header),
// rebuilds the body by the hub's own rules, and reads only a marked, size-capped answer, rebuilt field by field.
// The hub is a fake that answers as src/shared-location.ts does; nothing here fetches. Fixtures are synthetic
// (hub.example.ts.net, studio).
import { describe, expect, it } from 'vitest'
import hubSharedModule from '../electron/hub-shared.cjs'
import { isReservedProject } from '../public/reserved-projects.js'

const { ACTIONS, BODY_MAX, GAP_MS, PER_MINUTE, REFUSALS, RESERVED_PROJECTS, SHARED_FROM, createHubShared } = hubSharedModule

const HUB = '0a1b2c3d'
const ORIGIN = 'https://hub.example.ts.net'
const BASE = `${ORIGIN}/`
const MARK = { 'x-agent-inbox-remote-boundary': 'tailnet-v1', 'content-type': 'application/json' }
const DEVICE_SECRET = 'q7Rk2mVx9LpZt4WcYb8NsDf3HjGu6EaQo1XiKvTn0yM'
const GATE_SECRET = 'c0ffee'.repeat(10) + 'abcd'

/** The status as the hub's route answers it (src/shared-location.ts status()). */
const STATUS = Object.freeze({
  available: true, kind: 'google-drive', label: 'Google Drive', state: 'connected', built_in: true,
  account: { email: 'owner@example.com' }, folder: 'https://drive.google.com/drive/folders/abc', sign_in: null, problem: null,
  projects: { all: false, names: ['alpha'], open: ['alpha', 'beta'] },
  counts: { shared: 3, waiting: 1, failed: 2 }, failures: [{ reason: 'too_large', count: 2 }],
  today: { files: 4, bytes: 1234, files_limit: 300, bytes_limit: 524288000 }, paused: null,
})

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown; timeoutMs: unknown }

function harness(options: { version?: unknown; state?: string } = {}) {
  const sent: Sent[] = []
  const logs: string[] = []
  const waits: number[] = []
  const clock = { now: 1_000_000 }
  const connection = { mode: 'hub', id: HUB, label: 'studio', state: options.state ?? 'online', reason: null, version: options.version === undefined ? '3.4.0' : options.version } as Record<string, unknown>
  let respond: (url: string, init: { method: string; body?: unknown }) => Response | Promise<Response> = () => json(STATUS)
  let base: string | null = BASE
  const connect = {
    connection: () => ({ ...connection }),
    hubBase: (id: unknown) => (id === HUB ? base : null),
    hubFetch: () => async (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; timeoutMs?: unknown } = {}) => {
      sent.push({ url, method: init.method ?? 'GET', headers: { ...(init.headers ?? {}) }, body: init.body, timeoutMs: init.timeoutMs })
      return respond(url, { method: init.method ?? 'GET', body: init.body })
    },
  }
  let connectValue: typeof connect | null = connect
  const shared = createHubShared({
    connect: () => connectValue,
    now: () => clock.now,
    delay: async (ms: number) => { waits.push(ms); clock.now += ms },
    log: (line: string) => logs.push(line),
  })
  return {
    shared, sent, logs, waits, clock, connection,
    respond: (fn: typeof respond) => { respond = fn },
    setBase: (value: string | null) => { base = value },
    drop: () => { connectValue = null },
    /** the next call a second after the last, so the gap never holds it */
    later: () => { clock.now += 1_000 },
  }
}
const json = (body: unknown, status = 200, headers: Record<string, string> = MARK) => new Response(JSON.stringify(body), { status, headers })

describe('hub-shared: the route table', () => {
  it('names five actions, the version they need and the page’s own refusal words', () => {
    expect([...ACTIONS]).toEqual(['status', 'connect', 'finish', 'disconnect', 'projects'])
    // the browser sign-in with the app's own client arrived in 3.3.0 (#687); the routes alone in 3.2.0
    expect(SHARED_FROM).toBe('3.3.0')
    expect(BODY_MAX).toBe(256 * 1024)
    expect([...REFUSALS].sort()).toEqual([
      // public/shared-settings.js PROBLEMS
      'bad_client', 'blocked', 'browser', 'busy', 'denied', 'expired', 'newer_file', 'no_bridge', 'no_client', 'no_keychain', 'no_lasting_signin',
      'no_wait', 'offline', 'other_account', 'refused', 'revoke_failed', 'stale',
      // the routes' own refusals, which the page draws as no sentence
      'bad_request', 'connected', 'unavailable',
      // this Mac's main, about the hub itself
      'failed', 'not_found', 'not_paired', 'old_hub', 'too_many', 'unreachable',
    ].sort())
  })

  it('the reserved projects are the page’s three', () => {
    expect([...RESERVED_PROJECTS].every((name) => isReservedProject(name))).toBe(true)
    expect(RESERVED_PROJECTS).toEqual(['@sessions', '@mesh', '@relay'])
  })

  it.each([
    ['status', [], 'GET', `${BASE}api/shared-location`, undefined],
    ['connect', [{}], 'POST', `${BASE}api/shared-location/connect`, '{}'],
    ['finish', [{ state: 's'.repeat(43), code: '4/0Abc-def' }], 'POST', `${BASE}api/shared-location/finish`, JSON.stringify({ state: 's'.repeat(43), code: '4/0Abc-def' })],
    ['finish', [{ state: 's'.repeat(43), error: 'access_denied' }], 'POST', `${BASE}api/shared-location/finish`, JSON.stringify({ state: 's'.repeat(43), error: 'access_denied' })],
    ['disconnect', [{}], 'POST', `${BASE}api/shared-location/disconnect`, '{}'],
    ['projects', [{ all: false, names: ['alpha', 'beta'] }], 'POST', `${BASE}api/shared-location/projects`, JSON.stringify({ all: false, names: ['alpha', 'beta'] })],
  ])('%s is %s on its fixed route, with Origin for a POST and no other header', async (action, args, method, url, body) => {
    const h = harness()
    h.respond(() => json(action === 'status' || action === 'finish' ? STATUS : { ok: true }))
    await h.shared.call(HUB, action, args)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]).toMatchObject({ url, method, body })
    expect(h.sent[0]!.headers).toEqual(method === 'POST' ? { 'Content-Type': 'application/json', Origin: ORIGIN } : {})
  })
})

describe('hub-shared: what the page may send', () => {
  it.each([
    ['an unknown action', 'delete', []],
    ['a path for an action', '/api/shared-location', []],
    ['an action in capitals', 'STATUS', []],
    ['a body with status', 'status', [{}]],
    ['connect with no body', 'connect', []],
    ['connect with a key', 'connect', [{ client_id: 'x' }]],
    ['connect with a list', 'connect', [[]]],
    ['two bodies', 'connect', [{}, {}]],
    ['disconnect with a key', 'disconnect', [{ all: true }]],
    ['finish with no state', 'finish', [{ code: 'abc' }]],
    ['finish with a bad state', 'finish', [{ state: 'a b', code: 'abc' }]],
    ['finish with a long state', 'finish', [{ state: 's'.repeat(129), code: 'abc' }]],
    ['finish with a code and an error', 'finish', [{ state: 's'.repeat(43), code: 'abc', error: 'x' }]],
    ['finish with a code holding a space', 'finish', [{ state: 's'.repeat(43), code: 'a b' }]],
    ['finish with a long code', 'finish', [{ state: 's'.repeat(43), code: 'c'.repeat(513) }]],
    ['finish with a long error', 'finish', [{ state: 's'.repeat(43), error: 'e'.repeat(201) }]],
    ['finish with an extra key', 'finish', [{ state: 's'.repeat(43), code: 'abc', redirect_uri: 'https://example.com/' }]],
    ['projects with a text switch', 'projects', [{ all: 'false', names: [] }]],
    ['projects with no names', 'projects', [{ all: false }]],
    ['projects with an extra key', 'projects', [{ all: false, names: [], open: [] }]],
    ['projects with 201 names', 'projects', [{ all: false, names: Array.from({ length: 201 }, (_, i) => `p${i}`) }]],
    ['projects with an empty name', 'projects', [{ all: false, names: [''] }]],
    ['projects with a long name', 'projects', [{ all: false, names: ['n'.repeat(201)] }]],
    ['projects with a control character', 'projects', [{ all: false, names: ['a\nb'] }]],
    ['projects with a reserved name', 'projects', [{ all: false, names: ['@sessions'] }]],
    ['projects with a number', 'projects', [{ all: false, names: [7] }]],
    ['a body that is not a plain object', 'disconnect', [Object.create({ inherited: 1 })]],
  ])('refuses %s as bad_request before any request', async (_label, action, args) => {
    const h = harness()
    expect(await h.shared.call(HUB, action, args)).toEqual({ ok: false, reason: 'bad_request' })
    expect(h.sent).toEqual([])
  })

  it('sends a fresh body: nothing the page added after the call, and no getter run twice', async () => {
    const h = harness()
    h.respond(() => json({ ok: true }))
    const names = ['alpha']
    const pending = h.shared.call(HUB, 'projects', [{ all: false, names }])
    names.push('@sessions')
    await pending
    expect(h.sent[0]!.body).toBe(JSON.stringify({ all: false, names: ['alpha'] }))
  })

  it('takes args that are not a list as bad_request', async () => {
    const h = harness()
    expect(await h.shared.call(HUB, 'status', 'nope' as never)).toEqual({ ok: false, reason: 'bad_request' })
    expect(h.sent).toEqual([])
  })
})

describe('hub-shared: which hub', () => {
  it.each([
    ['another id', 'ffffffff'],
    ['an id in capitals', '0A1B2C3D'],
    ['no id', null],
  ])('%s is not_found, and nothing is asked', async (_label, id) => {
    const h = harness()
    expect(await h.shared.call(id as string, 'status', [])).toEqual({ ok: false, reason: 'not_found' })
    expect(h.sent).toEqual([])
  })

  it('no connection, a local one, or a hub the connection no longer names is not_found', async () => {
    const h = harness()
    h.drop()
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'not_found' })
    const local = harness()
    local.connection.mode = 'local'
    expect(await local.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'not_found' })
    const replaced = harness()
    replaced.setBase(null)
    expect(await replaced.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'not_found' })
    expect([...h.sent, ...local.sent, ...replaced.sent]).toEqual([])
  })

  it('checks the hub again after the gap: a hub replaced meanwhile is not_found, and nothing is asked', async () => {
    const h = harness()
    await h.shared.call(HUB, 'status', [])
    let calls = 0
    const shared = createHubShared({
      connect: () => ({
        connection: () => ({ mode: 'hub', id: HUB, state: 'online', version: '3.4.0' }),
        // the first look sees the hub, the look after the wait does not
        hubBase: () => (calls++ === 0 ? BASE : null),
        hubFetch: () => async () => { throw new Error('must not be asked') },
      }),
      now: () => 0,
      delay: async () => {},
    })
    expect(await shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'not_found' })
  })

  it.each(['retrying', 'refused'])('a hub the connection sees as %s is unreachable, and nothing is asked', async (state) => {
    const h = harness({ state })
    expect(await h.shared.call(HUB, 'connect', [{}])).toEqual({ ok: false, reason: 'unreachable' })
    expect(h.sent).toEqual([])
  })

  it.each([['3.2.2'], ['3.2.0'], ['2.16.0'], ['0.9.9']])('a hub on %s is old_hub, and nothing is asked', async (version) => {
    const h = harness({ version })
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'old_hub' })
    expect(h.sent).toEqual([])
  })

  it.each([['3.2.1-beta'], ['3.4.0-rc.1'], ['3.3'], ['v3.4.0'], ['garbage'], [''], [null], [340], ['03.4.0']])('a hub whose version reads %j is not plain x.y.z: old_hub, and nothing is asked', async (version) => {
    const h = harness({ version })
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'old_hub' })
    expect(await h.shared.call(HUB, 'connect', [{}])).toEqual({ ok: false, reason: 'old_hub' })
    expect(h.sent).toEqual([])
  })

  it.each([['3.3.0'], ['3.3.2'], ['3.10.0'], ['4.0.0']])('a hub on %s is asked', async (version) => {
    const h = harness({ version })
    expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
    expect(h.sent).toHaveLength(1)
  })

  it.each([
    ['3.2.2', 'old_hub'],
    ['3.3.0', 'not_paired'],
    ['4.1.0', 'not_paired'],
    [null, 'not_paired'],
    ['dev', 'not_paired'],
  ])('a 403 from a hub whose version reads %j is %s', async (version, reason) => {
    const h = harness({ version: '3.4.0' })
    h.respond(() => {
      h.connection.version = version
      return new Response('Forbidden', { status: 403 })
    })
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason })
  })
})

describe('hub-shared: what main reads of the answer', () => {
  it('rebuilds the status field by field and drops every field it does not know', async () => {
    const h = harness()
    h.respond(() => json({
      ...STATUS, secret: DEVICE_SECRET, refresh_token: 'rt', verifier: 'v', gate: GATE_SECRET,
      account: { email: 'owner@example.com', token: 'x' }, projects: { ...STATUS.projects, extra: 1 },
      counts: { ...STATUS.counts, more: 9 }, today: { ...STATUS.today, other: 1 }, failures: [{ reason: 'too_large', count: 2, path: '/Users/owner/x' }],
    }))
    expect(await h.shared.call(HUB, 'status', [])).toEqual(STATUS)
  })

  it('a status without the hub’s open projects (a 3.3 hub) has none', async () => {
    const h = harness()
    h.respond(() => json({ ...STATUS, projects: { all: true, names: [] } }))
    const answer = await h.shared.call(HUB, 'status', []) as { projects: Record<string, unknown> }
    expect(answer.projects).toEqual({ all: true, names: [] })
  })

  it('clamps what it cannot trust: odd states refuse the whole status; odd fields are dropped to their empty value', async () => {
    const h = harness()
    h.respond(() => json({ ...STATUS, state: 'exploded' }))
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'failed' })
    h.later()
    h.respond(() => json({
      ...STATUS, available: 'yes', kind: 'dropbox', label: 'Other', built_in: 1,
      account: { email: 'e'.repeat(321) }, folder: 'javascript:alert(1)', sign_in: { expires_at: 'soon' }, problem: 'made_up',
      projects: { all: 'true', names: ['ok', '', 'x'.repeat(201), 'a\u0000b', 7, '@mesh'], open: Array.from({ length: 250 }, (_, i) => `p${String(i).padStart(3, '0')}`) },
      counts: { shared: -1, waiting: 1.5, failed: '2' }, failures: [{ reason: 'Not A Word', count: -3 }, 'x', null],
      today: { files: 'many', bytes: Number.MAX_SAFE_INTEGER + 2, files_limit: 300, bytes_limit: 1 }, paused: { reason: 'offline', until: 'never' },
    }))
    const answer = await h.shared.call(HUB, 'status', []) as Record<string, unknown>
    expect(answer).toMatchObject({
      available: false, kind: 'google-drive', label: 'Google Drive', built_in: false,
      account: { email: null }, folder: null, sign_in: null, problem: 'refused',
      counts: { shared: 0, waiting: 0, failed: 0 }, failures: [{ reason: 'refused', count: 0 }],
      today: { files: 0, bytes: 0, files_limit: 300, bytes_limit: 1 }, paused: null,
    })
    expect((answer.projects as { all: unknown }).all).toBe(false)
    expect((answer.projects as { names: unknown }).names).toEqual(['ok'])
    expect((answer.projects as { open: string[] }).open).toHaveLength(200)
  })

  it('takes a folder link only as https, up to 2,048 characters', async () => {
    const h = harness()
    for (const [folder, kept] of [
      ['https://drive.google.com/x', 'https://drive.google.com/x'], ['http://drive.google.com/x', null], [`https://d/${'x'.repeat(2040)}`, null], [42, null],
    ] as const) {
      h.later()
      h.respond(() => json({ ...STATUS, folder }))
      expect((await h.shared.call(HUB, 'status', []) as { folder: unknown }).folder).toBe(kept)
    }
  })

  it('reads nothing from an answer that is not the hub’s: no marker is unreachable', async () => {
    const h = harness()
    h.respond(() => json(STATUS, 200, { 'content-type': 'application/json' }))
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'unreachable' })
  })

  it('reads at most 256 KB: a larger answer is failed', async () => {
    const h = harness()
    h.respond(() => json({ ...STATUS, padding: 'x'.repeat(BODY_MAX) }))
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'failed' })
    h.later()
    h.respond(() => new Response('not json', { status: 200, headers: MARK }))
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'failed' })
  })

  it('a fetch that throws is unreachable; any other status is failed', async () => {
    const h = harness()
    h.respond(() => { throw new TypeError('fetch failed') })
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'unreachable' })
    h.later()
    h.respond(() => json({ ok: false, reason: 'boom' }, 500))
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'failed' })
  })

  it('connect: the address and its time, and nothing else; an address that is not https is failed', async () => {
    const h = harness()
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc'
    h.respond(() => json({ ok: true, auth_url: url, expires_at: '2026-12-03T12:10:00.000Z', verifier: 'v', secret: DEVICE_SECRET }))
    expect(await h.shared.call(HUB, 'connect', [{}])).toEqual({ ok: true, auth_url: url, expires_at: '2026-12-03T12:10:00.000Z' })
    for (const odd of [{ ok: true, auth_url: 'http://x/', expires_at: '2026-12-03T12:10:00.000Z' }, { ok: true, auth_url: `https://x/${'a'.repeat(2048)}`, expires_at: '2026-12-03T12:10:00.000Z' }, { ok: true, auth_url: url, expires_at: 'later' }]) {
      h.later()
      h.respond(() => json(odd))
      expect(await h.shared.call(HUB, 'connect', [{}])).toEqual({ ok: false, reason: 'failed' })
    }
  })

  it('passes on the hub’s refusal word when the page knows it, and failed for any other', async () => {
    const h = harness()
    for (const reason of ['no_client', 'no_keychain', 'newer_file', 'connected', 'unavailable', 'stale']) {
      h.later()
      h.respond(() => json({ ok: false, reason, more: 'x' }))
      expect(await h.shared.call(HUB, 'connect', [{}])).toEqual({ ok: false, reason })
    }
    for (const reason of ['forbidden', 'Not a word', 7, 'not_paired', 'old_hub']) {
      h.later()
      h.respond(() => json({ ok: false, reason }))
      expect(await h.shared.call(HUB, 'connect', [{}]), String(reason)).toEqual({ ok: false, reason: 'failed' })
    }
    h.later()
    h.respond(() => json({ ok: false, reason: 'bad_request' }, 400))
    expect(await h.shared.call(HUB, 'projects', [{ all: true, names: [] }])).toEqual({ ok: false, reason: 'bad_request' })
  })

  it('finish answers the status, or a refusal', async () => {
    const h = harness()
    h.respond(() => json({ ...STATUS, code: 'abc' }))
    expect(await h.shared.call(HUB, 'finish', [{ state: 's'.repeat(43), code: 'abc' }])).toEqual(STATUS)
    h.later()
    h.respond(() => json({ ok: false, reason: 'stale' }))
    expect(await h.shared.call(HUB, 'finish', [{ state: 's'.repeat(43), code: 'abc' }])).toEqual({ ok: false, reason: 'stale' })
  })

  it('disconnect and projects answer only their known fields', async () => {
    const h = harness()
    h.respond(() => json({ ok: true, told_google: true, token: 'x' }))
    expect(await h.shared.call(HUB, 'disconnect', [{}])).toEqual({ ok: true, told_google: true })
    h.later()
    h.respond(() => json({ ok: true, told_google: 'no', problem: 'revoke_failed' }))
    expect(await h.shared.call(HUB, 'disconnect', [{}])).toEqual({ ok: true, told_google: false, problem: 'revoke_failed' })
    h.later()
    h.respond(() => json({ ok: true, told_google: false, problem: 'other' }))
    expect(await h.shared.call(HUB, 'disconnect', [{}])).toEqual({ ok: true, told_google: false })
    h.later()
    h.respond(() => json({ ok: true, names: ['x'] }))
    expect(await h.shared.call(HUB, 'projects', [{ all: false, names: ['alpha'] }])).toEqual({ ok: true })
  })
})

describe('hub-shared: one at a time, and not too often', () => {
  it('a second call while one is in flight is too_many, and is not sent', async () => {
    const h = harness()
    let release: (() => void) | null = null
    h.respond(() => new Promise<Response>((resolve) => { release = () => resolve(json(STATUS)) }))
    const first = h.shared.call(HUB, 'status', [])
    await Promise.resolve()
    await Promise.resolve()
    expect(await h.shared.call(HUB, 'connect', [{}])).toEqual({ ok: false, reason: 'too_many' })
    release!()
    expect(await first).toMatchObject({ state: 'connected' })
    expect(h.sent).toHaveLength(1)
    // once it has answered the next is sent
    h.respond(() => json(STATUS))
    h.later()
    expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
  })

  it('waits out the gap since the last call before sending the next, rather than refusing it', async () => {
    const h = harness()
    await h.shared.call(HUB, 'status', [])
    h.clock.now += 100
    await h.shared.call(HUB, 'status', [])
    expect(h.waits).toEqual([GAP_MS - 100])
    expect(h.sent).toHaveLength(2)
  })

  it('a clock that steps back an hour does not make the next call wait as long, and does not refuse the one after', async () => {
    const h = harness()
    await h.shared.call(HUB, 'status', [])
    h.clock.now -= 3_600_000
    expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
    expect(Math.max(0, ...h.waits)).toBeLessThanOrEqual(GAP_MS)
    expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
    expect(Math.max(0, ...h.waits)).toBeLessThanOrEqual(GAP_MS)
    expect(h.sent).toHaveLength(3)
  })

  it('a full minute of calls followed by a clock set back an hour is not held until the clock catches up', async () => {
    const h = harness()
    for (let i = 0; i < PER_MINUTE; i += 1) await h.shared.call(HUB, 'status', [])
    h.clock.now -= 3_600_000
    expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
    expect(h.sent).toHaveLength(PER_MINUTE + 1)
    expect(Math.max(0, ...h.waits)).toBeLessThanOrEqual(GAP_MS)
  })

  it(`answers at most ${60} calls a minute; the next is too_many and is not sent`, async () => {
    const h = harness()
    expect(PER_MINUTE).toBe(60)
    for (let i = 0; i < PER_MINUTE; i += 1) {
      expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
    }
    expect(await h.shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'too_many' })
    expect(h.sent).toHaveLength(PER_MINUTE)
    h.clock.now += 60_000
    expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
  })

  it('a refused request does not count against the minute', async () => {
    const h = harness()
    for (let i = 0; i < PER_MINUTE + 5; i += 1) expect(await h.shared.call(HUB, 'nope', [])).toEqual({ ok: false, reason: 'bad_request' })
    expect(await h.shared.call(HUB, 'status', [])).toMatchObject({ state: 'connected' })
  })
})

describe('hub-shared: no secret, and log words only', () => {
  it('no request carries the device secret, the gate secret or a token, and no answer passes one back', async () => {
    const h = harness()
    h.respond((_url, init) => json(init.method === 'GET' ? { ...STATUS, secret: DEVICE_SECRET, gate: GATE_SECRET } : { ok: true, told_google: true, refresh_token: 'rt-secret', secret: DEVICE_SECRET }))
    const answers: unknown[] = []
    for (const [action, args] of [['status', []], ['disconnect', [{}]], ['projects', [{ all: true, names: [] }]]] as const) {
      h.later()
      answers.push(await h.shared.call(HUB, action, [...args]))
    }
    const all = JSON.stringify([h.sent, answers])
    for (const secret of [DEVICE_SECRET, GATE_SECRET, 'rt-secret']) expect(all).not.toContain(secret)
    for (const sent of h.sent) expect(Object.keys(sent.headers).map((k) => k.toLowerCase())).not.toContain('x-agent-inbox-shared')
  })

  it('logs only the word of a refusal: no host, id, path, address or code', async () => {
    const h = harness()
    h.respond(() => json({ ok: false, reason: 'stale' }))
    await h.shared.call(HUB, 'finish', [{ state: 's'.repeat(43), code: 'secret-code' }])
    h.later()
    h.respond(() => { throw new Error(`fetch ${BASE} failed`) })
    await h.shared.call(HUB, 'status', [])
    await h.shared.call('ffffffff', 'status', [])
    expect(h.logs).toEqual(['hub-shared: stale', 'hub-shared: unreachable', 'hub-shared: not_found'])
    expect(h.logs.join('\n')).not.toMatch(/hub\.example|0a1b2c3d|secret-code|api\//)
  })

  it('never rejects: a connection that throws is failed', async () => {
    const shared = createHubShared({ connect: () => { throw new Error('boom') } })
    expect(await shared.call(HUB, 'status', [])).toEqual({ ok: false, reason: 'not_found' })
    const throwing = createHubShared({
      connect: () => ({ connection: () => { throw new Error('boom') }, hubBase: () => BASE, hubFetch: () => async () => json(STATUS) }),
      delay: async () => {},
    })
    expect(await throwing.call(HUB, 'status', [])).toMatchObject({ ok: false })
  })
})
