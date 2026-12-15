// The friend's app keeps the wake mirror current (shared project, task 3.3): electron/shared-asks-watch.cjs.
// While an open ask of a project joined to the active hub is recorded here and that hub is online, main
// reads the hub's GET /api/shared/asks and marks answered the asks it lists as answered, and closed the
// ones it no longer lists. It also leaves a project (POST /api/shared/leave, then leaveProject) and drops a
// removed hub's joins (leaveHub).
//
// Nothing here starts Electron or reaches a network: the connection is a stand-in with a recording fetch,
// the timers are recorded and the clock is moved by the test, and the asks are real rows in a scratch
// database. Fixtures: the hub "studio", the project "garden".
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import sharedAsksWatchModule from '../electron/shared-asks-watch.cjs'
import { answeredSharedAsks, joinedProject, joinProject, openSharedLocal, seeSharedAnswers, sharedAsk } from '../src/shared-local.js'
import { insertSharedAsk, openDb } from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const { SHARED_ASKS_WORDS, createSharedAsksWatch } = sharedAsksWatchModule

const HUB = 'a1b2c3d4'
const OTHER_HUB = 'e5f6a7b8'
const ORIGIN = 'https://studio.example.ts.net'
const MARKER = { 'x-agent-inbox-remote-boundary': 'tailnet-v1', 'content-type': 'application/json' }
const A = 'item:11111111-2222-4333-8444-555555555555'
const B = 'row:33333333-2222-4333-8444-555555555555:2'
const C = 'item:22222222-2222-4333-8444-555555555555'
// the pairing this app's joins were made under (remoteConnect.pairing), and another app instance's
const PAIRING = '0123456789abcdef'
const OTHER_PAIRING = 'fedcba9876543210'

interface Sent { url: string; init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; signal?: AbortSignal } }
interface Timer { fn: () => void; ms: number; at: number; cleared: boolean; fired: boolean }

let dbPath: string
let db: Database.Database
let local: ReturnType<typeof openSharedLocal>
let sent: Array<Sent & { at: number }>
let answers: Array<(sent: Sent) => Promise<Response>>
let connection: { mode: string; id?: string; state?: string; label?: string }
let lines: string[]
let clock: { t: number }
let timers: Timer[]
let openReads: number
let watch: ReturnType<typeof createSharedAsksWatch> | null

const respond = (status: number, body: unknown, headers: Record<string, string> = MARKER) =>
  () => Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }))
const networkError = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))
// each ask's answer revision: 1 once answered, 0 before, unless the test names one
const list = (...asks: Array<[string, boolean, number?]>) =>
  respond(200, { asks: asks.map(([key, answered, revision]) => ({ key, answered, revision: revision ?? (answered ? 1 : 0) })) })

const fakeConnect = {
  connection: () => ({ ...connection }),
  hubBase: (id: string) => (id === HUB || id === OTHER_HUB ? `${ORIGIN}/` : null),
  hubFetch: () => async (url: string, init: Sent['init']) => {
    const call = { url, init }
    sent.push({ ...call, at: clock.t })
    const next = answers.shift()
    if (!next) throw new Error('no answer queued')
    return next(call)
  },
  tick: async () => {},
}

/** An ask recorded `ago` ms before the test's clock (its own time, so the list's time decides). */
const record = (key: string, project = 'garden', ago = 60_000) => insertSharedAsk(db, key, project, 's1', new Date(clock.t - ago).toISOString())

function make(options: Record<string, unknown> = {}) {
  watch = createSharedAsksWatch({
    pairing: PAIRING,
    connect: () => fakeConnect,
    local: () => ({
      ...local,
      openAsks: (hub: string) => {
        openReads += 1
        return local.openAsks(hub)
      },
    }),
    log: (line: string) => lines.push(line),
    now: () => clock.t,
    setTimeout: (fn: () => void, ms: number) => {
      const timer = { fn, ms, at: clock.t, cleared: false, fired: false }
      timers.push(timer)
      return timer
    },
    clearTimeout: (timer: Timer) => { timer.cleared = true },
    ...options,
  })
  return watch
}

/** Lets promises, stream reads and the database settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

/** Moves the clock `ms` forward, firing each timer that falls due on the way, in order. */
async function advance(ms: number): Promise<void> {
  const end = clock.t + ms
  for (;;) {
    await settle()
    const due = timers.filter((t) => !t.cleared && !t.fired && t.at + t.ms <= end).sort((x, y) => (x.at + x.ms) - (y.at + y.ms))[0]
    if (!due) break
    clock.t = Math.max(clock.t, due.at + due.ms)
    due.fired = true
    due.fn()
  }
  clock.t = end
  await settle()
}

const gaps = () => sent.slice(1).map((each, i) => each.at - sent[i]!.at)

beforeEach(() => {
  dbPath = join(scratchDir('ai-'), 'inbox.db')
  db = openDb(dbPath)
  local = openSharedLocal(dbPath)
  joinProject(db, 'garden', HUB, 'studio', 'garden-hub', PAIRING)
  sent = []
  answers = []
  lines = []
  clock = { t: Date.now() }
  timers = []
  openReads = 0
  watch = null
  connection = { mode: 'hub', id: HUB, state: 'online', label: 'studio' }
})
afterEach(() => {
  watch?.stop()
  local.close()
  db.close()
  removeScratchDirs()
})

describe('reading the hub\'s list', () => {
  it('marks the asks it lists as answered, and closes the ones it no longer lists', async () => {
    record(A)
    record(B)
    answers.push(list([A, true]))
    make().sync(connection)
    await settle()
    expect(sent.map((each) => [each.url, each.init.method ?? 'GET'])).toEqual([[`${ORIGIN}/api/shared/asks`, 'GET']])
    expect(sharedAsk(db, A)).toMatchObject({ answered_at: expect.any(String), closed_at: null })
    expect(sharedAsk(db, B)).toMatchObject({ answered_at: null, closed_at: expect.any(String) })
    // an answered ask stays open until the hub stops listing it, so the list is read again in 5 s
    answers.push(list())
    await advance(5_000)
    expect(sent).toHaveLength(2)
    expect(sharedAsk(db, A)?.closed_at).toEqual(expect.any(String))
    // nothing open is left: no more reads of the hub
    await advance(120_000)
    expect(sent).toHaveLength(2)
  })

  // PR 3b, ruling 3: the person changed an answer the agent had already seen
  it('marks an answer seen before unseen again when its revision moves, so the hooks wake the agent again', async () => {
    record(A)
    answers.push(list([A, true, 1]))
    make().sync(connection)
    await settle()
    expect(seeSharedAnswers(db, 's1', [A])).toBe(1)
    expect(answeredSharedAsks(db, ['s1'])).toEqual([])
    answers.push(list([A, true, 2]))
    await advance(30_000)
    expect(sharedAsk(db, A)).toMatchObject({ seen_at: null, closed_at: null })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([{ key: A, project: 'garden', session: 's1' }])
  })

  it('keeps an ask recorded after the list was asked for', async () => {
    // the list's time is the watch's clock, not the moment the answer is applied
    clock.t = Date.now() - 5_000
    record(A)
    answers.push(() => {
      // the agent's server records a new ask while the list is on its way
      insertSharedAsk(db, C, 'garden', 's1', new Date(clock.t).toISOString())
      return list()()
    })
    make().sync(connection)
    await settle()
    expect(sharedAsk(db, A)?.closed_at).toEqual(expect.any(String))
    expect(sharedAsk(db, C)?.closed_at).toBeNull()
  })

  it('reads every 5 s while asks are open, and backs off after failures: 10, 20, 40, then 60 s', async () => {
    record(A)
    answers.push(list([A, false]), list([A, false]), networkError, networkError, networkError, networkError, networkError, list([A, false]), list([A, false]))
    make().sync(connection)
    await advance(10_000 + 10_000 + 20_000 + 40_000 + 60_000 + 60_000 + 5_000)
    expect(gaps()).toEqual([5_000, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 5_000])
    // one line for the row of failures, not one per pass
    expect(lines).toEqual([SHARED_ASKS_WORDS.unreachable])
    expect(sharedAsk(db, A)).toMatchObject({ answered_at: null, closed_at: null })
  })

  // PR 3b, ruling 5: answered and seen asks stay open until the agent acts; they are read slowly, for a
  // changed answer or a close, and quickly again as soon as one is unseen
  it('reads every 30 s while every open ask is answered and seen, and every 5 s again once one is not', async () => {
    record(A)
    seeSharedAnswers(db, 's1', [A])
    answers.push(list([A, true]), list([A, true]), list([A, true]), list([A, true, 2]), list([A, true, 2]))
    make().sync(connection)
    await advance(30_000 + 30_000 + 30_000 + 5_000)
    expect(gaps()).toEqual([30_000, 30_000, 30_000, 5_000])
    // the changed answer is unseen: read every 5 s until the agent sees it
    expect(sharedAsk(db, A)?.seen_at).toBeNull()
  })

  it('a new ask recorded while the others are seen is read within 20 s, then every 5 s', async () => {
    record(A)
    seeSharedAnswers(db, 's1', [A])
    answers.push(list([A, true]), list([A, true], [B, false]), list([A, true], [B, false]))
    make().sync(connection)
    await advance(1_000)
    const asked = clock.t
    record(B, 'garden', 0)
    await advance(20_000)
    expect(sent).toHaveLength(3)
    expect(sent[1]!.at - asked).toBeLessThanOrEqual(20_000)
    expect(gaps()[1]).toBe(5_000)
  })

  it('holds a pass the connection refuses while it checks the hub again: 5 s later, not a failure', async () => {
    record(A)
    answers.push(() => Promise.reject(Object.assign(new Error('not the hub origin'), { code: 'not_hub_origin' })), list([A, false]))
    make().sync(connection)
    await advance(5_000)
    expect(gaps()).toEqual([5_000])
    expect(lines).toEqual([])
  })

  it('sends nothing while no open ask belongs to a project joined to the active hub', async () => {
    make().sync(connection)
    await advance(120_000)
    // an ask of a project joined to another hub, and one of a project no longer joined
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    record(A, 'shed')
    record(B, 'pond')
    await advance(120_000)
    expect(sent).toEqual([])
    // and the database is read at a slow pace while there is nothing to poll for
    expect(openReads).toBeLessThanOrEqual(2 * (120_000 / 15_000) + 2)
  })

  it('sends nothing while the hub is offline, another hub is active or this Mac shows its own Inbox', async () => {
    record(A)
    for (const state of [
      { mode: 'hub', id: HUB, state: 'retrying', label: 'studio' },
      { mode: 'hub', id: HUB, state: 'refused', label: 'studio' },
      { mode: 'hub', id: OTHER_HUB, state: 'online', label: 'laptop' },
      { mode: 'local' },
    ]) {
      connection = state
      ;(watch ?? make()).sync(connection)
      await advance(60_000)
    }
    expect(sent).toEqual([])
    // back online: read at once, and then every 5 s
    connection = { mode: 'hub', id: HUB, state: 'online', label: 'studio' }
    answers.push(list([A, false]), list([A, false]))
    watch!.sync(connection)
    await settle()
    expect(sent).toHaveLength(1)
    await advance(5_000)
    expect(sent).toHaveLength(2)
  })

  it('does not need the hub view: only the connection and the open asks decide', async () => {
    record(A)
    answers.push(list([A, true]))
    // no view, no attention watch: the connection alone
    make().sync({ mode: 'hub', id: HUB, state: 'online', label: 'studio' })
    await settle()
    expect(sent).toHaveLength(1)
  })

  it('notices a new ask an agent\'s server recorded, without a restart, and only then reads the hub', async () => {
    make().sync(connection)
    await advance(30_000)
    expect(sent).toEqual([])
    const asked = clock.t
    record(A, 'garden', 0)
    answers.push(list([A, true]), list())
    await advance(25_000)
    expect(sent[0]!.at - asked).toBeLessThanOrEqual(20_000)
    expect(sharedAsk(db, A)).toMatchObject({ answered_at: expect.any(String), closed_at: expect.any(String) })
    // closed: the hub is read no more
    await advance(60_000)
    expect(sent).toHaveLength(2)
  })

  it('stop() ends it: nothing is sent after, and a pass in flight writes nothing', async () => {
    record(A)
    let release!: () => void
    answers.push(() => new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify({ asks: [] }), { status: 200, headers: MARKER })) }))
    make().sync(connection)
    await settle()
    expect(sent).toHaveLength(1)
    watch!.stop()
    release()
    await advance(120_000)
    expect(sent).toHaveLength(1)
    expect(sharedAsk(db, A)?.closed_at).toBeNull()
  })
})

describe('failing closed', () => {
  const SECRET_BODY = 'the-body-must-never-be-logged'
  it.each([
    ['a refusal', respond(403, { ok: false, secret: SECRET_BODY })],
    ['a server error', respond(500, SECRET_BODY)],
    ['a missing route on an older hub', respond(404, SECRET_BODY)],
    ['an answer without the hub\'s marker', respond(200, { asks: [] }, { 'content-type': 'application/json' })],
    ['a body that is not JSON', respond(200, `${SECRET_BODY}{`)],
    ['a body over 256 KiB', respond(200, { asks: [], pad: 'x'.repeat(260 * 1024) })],
    ['a body with no list', respond(200, { ok: true })],
    ['a list that is not one', respond(200, { asks: SECRET_BODY })],
    ['a key that is not an ask\'s', respond(200, { asks: [{ key: SECRET_BODY, answered: true }] })],
    ['an answered flag that is not a boolean', respond(200, { asks: [{ key: A, answered: 'yes', revision: 1 }] })],
    // PR 3b, ruling 3: every ask carries its answer's revision, a whole number from 0
    ['an ask with no revision', respond(200, { asks: [{ key: A, answered: true, revision: 1 }, { key: B, answered: true }] })],
    ['a revision that is not a whole number from 0', respond(200, { asks: [{ key: A, answered: true, revision: -1 }] })],
    ['a revision that is text', respond(200, { asks: [{ key: A, answered: true, revision: '1' }] })],
    ['a redirect', () => Promise.reject(Object.assign(new Error('the hub answered with a redirect'), { code: 'redirect' }))],
    ['a list of more than 1000', respond(200, { asks: Array.from({ length: 1001 }, (_, i) => ({ key: `row:r_${i}:1`, answered: false, revision: 0 })) })],
  ])('%s changes nothing, and the log has fixed words only', async (_label, answer) => {
    record(A)
    record(B)
    answers.push(answer)
    make().sync(connection)
    await settle()
    expect(sent).toHaveLength(1)
    expect(sharedAsk(db, A)).toMatchObject({ answered_at: null, closed_at: null })
    expect(sharedAsk(db, B)).toMatchObject({ answered_at: null, closed_at: null })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^shared asks: [A-Za-z' ]+(?: \([0-9A-Za-z_]{1,32}\))?$/)
    expect(lines.join('\n')).not.toContain(SECRET_BODY)
    // a failure: the next read waits 10 s
    answers.push(list([A, false], [B, false]))
    await advance(9_999)
    expect(sent).toHaveLength(1)
    await advance(1)
    expect(sent).toHaveLength(2)
  })
})

// review of PR 3b, Minor 5: a friend's app newer than the hub reads a list with no revisions
describe('an older hub', () => {
  it('fails closed, and the log says the other Mac may need a newer Agent Inbox', async () => {
    record(A)
    answers.push(respond(200, { asks: [{ key: A, answered: true }] }))
    make().sync(connection)
    await settle()
    expect(sharedAsk(db, A)?.answered_at).toBeNull()
    expect(lines).toEqual([SHARED_ASKS_WORDS.older])
  })

  it('says it only when no ask carries a revision', async () => {
    record(A)
    answers.push(respond(200, { asks: [{ key: A, answered: true, revision: -1 }] }))
    make().sync(connection)
    await settle()
    expect(lines).toEqual([SHARED_ASKS_WORDS.unreadable])
  })
})

describe('leaving', () => {
  it('posts /api/shared/leave with the hub\'s project, then leaves here: the join goes and its asks close', async () => {
    record(A)
    answers.push(respond(200, { ok: true, resolved: 1 }))
    const out = await make().leave('garden')
    expect(out).toEqual({ ok: true, posted: true })
    expect(sent).toHaveLength(1)
    const [leave] = sent
    expect(leave!.url).toBe(`${ORIGIN}/api/shared/leave`)
    expect(leave!.init.method).toBe('POST')
    expect(leave!.init.headers).toMatchObject({ 'Content-Type': 'application/json', Origin: ORIGIN })
    expect(JSON.parse(leave!.init.body!)).toEqual({ project: 'garden-hub' })
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(sharedAsk(db, A)?.closed_at).toEqual(expect.any(String))
    // nothing open is left, so the hub is not read
    watch!.sync(connection)
    await advance(60_000)
    expect(sent).toHaveLength(1)
  })

  it.each([
    ['the post fails', [networkError]],
    ['the hub refuses it', [respond(409, { ok: false, reason: 'not_shared', message: 'This project is not shared with you.' })]],
    ['the hub answers without its marker', [respond(200, { ok: true }, { 'content-type': 'application/json' })]],
  ])('leaves here even when %s', async (_label, queued) => {
    record(A)
    answers.push(...(queued as Array<(sent: Sent) => Promise<Response>>))
    expect(await make().leave('garden')).toEqual({ ok: true, posted: false })
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(sharedAsk(db, A)?.closed_at).toEqual(expect.any(String))
    expect(lines.every((line) => line.startsWith('shared asks: '))).toBe(true)
  })

  it('leaves here without a post while the hub is not online', async () => {
    connection = { mode: 'hub', id: HUB, state: 'retrying', label: 'studio' }
    expect(await make().leave('garden')).toEqual({ ok: true, posted: false })
    expect(sent).toEqual([])
    expect(joinedProject(db, 'garden')).toBeNull()
  })

  it('a project that is not joined sends nothing', async () => {
    expect(await make().leave('shed')).toEqual({ ok: false, reason: 'not_joined' })
    expect(await make().leave('@sessions')).toEqual({ ok: false, reason: 'not_joined' })
    expect(sent).toEqual([])
    expect(joinedProject(db, 'garden')).not.toBeNull()
  })

  it('forgetHub drops the removed hub\'s joins and closes their asks, and the hub is read no more', async () => {
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    // PR 3b, ruling 1: another app instance's join to the same hub is its own
    joinProject(db, 'pond', HUB, 'studio', 'pond', OTHER_PAIRING)
    record(A)
    record(B, 'shed')
    answers.push(list([A, false]))
    make().sync(connection)
    await settle()
    expect(sent).toHaveLength(1)
    expect(watch!.forgetHub(HUB)).toBe(1)
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(joinedProject(db, 'shed')).not.toBeNull()
    expect(sharedAsk(db, A)?.closed_at).toEqual(expect.any(String))
    expect(sharedAsk(db, B)?.closed_at).toBeNull()
    expect(joinedProject(db, 'pond')).not.toBeNull()
    await advance(60_000)
    expect(sent).toHaveLength(1)
  })

  it('forgetHub drops nothing without a pairing id', () => {
    make({ pairing: undefined })
    expect(watch!.forgetHub(HUB)).toBe(0)
    expect(joinedProject(db, 'garden')).not.toBeNull()
  })
})

// final review of PR 3, finding 7: joins left behind by a quit between a forget's file write and onForget, or
// by a connect that failed after its write, are dropped at start and on each connection change. The stored
// hub comes from the pairing file (remoteConnect.storedHubIdSync), never the connection alone.
// PR 3b, rulings 1 and 2: only the joins of this app's pairing are swept, and the sweep is synchronous: the
// file is read and the joins dropped in one call, so a join written to a newly stored hub cannot fall between.
// Task 4.2: Settings → the connected Mac → "Your project that joins it" calls these through main
describe('joining', () => {
  const stored = () => ({ id: HUB })
  const online = (agents?: unknown) => {
    connection = { mode: 'hub', id: HUB, state: 'online', label: 'studio', ...(agents === undefined ? {} : { agents }) } as typeof connection
  }

  it('joins this Mac\'s project to a hub project its agents may work in, under this pairing, and lists it', () => {
    online(['kitchen', 'garden-hub'])
    const w = make({ storedHub: stored })
    expect(w.join(HUB, 'shed', 'kitchen')).toEqual({ ok: true })
    expect(joinedProject(db, 'shed')).toMatchObject({ hub: HUB, hubLabel: 'studio', hubProject: 'kitchen' })
    expect(w.joins(HUB)).toEqual([{ project: 'garden', hubProject: 'garden-hub' }, { project: 'shed', hubProject: 'kitchen' }])
    expect(w.joins(OTHER_HUB)).toEqual([])
    // the join is the stored hub's, so the next sync's sweep keeps it
    w.sync(connection)
    expect(joinedProject(db, 'shed')).not.toBeNull()
    expect(sent).toEqual([])
  })

  it('joining the same project to the same hub project again changes nothing', () => {
    online(['garden-hub'])
    const before = joinedProject(db, 'garden')
    expect(make({ storedHub: stored }).join(HUB, 'garden', 'garden-hub')).toEqual({ ok: true })
    expect(joinedProject(db, 'garden')).toEqual(before)
  })

  it.each([
    ['the hub is not online', () => { connection = { mode: 'hub', id: HUB, state: 'retrying', label: 'studio', agents: ['kitchen'] } as typeof connection }, 'offline'],
    ['another hub is active', () => { connection = { mode: 'hub', id: OTHER_HUB, state: 'online', label: 'laptop', agents: ['kitchen'] } as typeof connection }, 'offline'],
    ['this Mac shows its own Inbox', () => { connection = { mode: 'local' } }, 'offline'],
    ['the hub said nothing of agents (an older hub)', () => online(), 'not_shared'],
    ['the hub does not let this Mac\'s agents work there', () => online(['garden-hub']), 'not_shared'],
  ])('refuses when %s, and writes nothing', (_label, arrange, reason) => {
    arrange()
    expect(make({ storedHub: stored }).join(HUB, 'shed', 'kitchen')).toEqual({ ok: false, reason })
    expect(joinedProject(db, 'shed')).toBeNull()
  })

  it('refuses a project already joined to another hub project, and a hub project another of this Mac\'s projects joins', () => {
    online(['kitchen', 'garden-hub'])
    const w = make({ storedHub: stored })
    expect(w.join(HUB, 'garden', 'kitchen')).toEqual({ ok: false, reason: 'joined' })
    expect(joinedProject(db, 'garden')).toMatchObject({ hubProject: 'garden-hub' })
    expect(w.join(HUB, 'shed', 'garden-hub')).toEqual({ ok: false, reason: 'taken' })
    expect(joinedProject(db, 'shed')).toBeNull()
  })

  it('refuses while the pairing file holds another hub or none, or cannot be read: the next sweep would drop it', () => {
    online(['kitchen'])
    for (const read of [() => ({ id: OTHER_HUB }), () => ({ id: null }), () => null, () => { throw new Error('unreadable') }]) {
      expect(make({ storedHub: read }).join(HUB, 'shed', 'kitchen')).toEqual({ ok: false, reason: 'changed' })
      watch!.stop()
    }
    expect(joinedProject(db, 'shed')).toBeNull()
  })

  it('refuses names that are not a project, and does nothing without a pairing, a file reader, or once stopped', () => {
    online(['kitchen', '@sessions'])
    const w = make({ storedHub: stored })
    for (const [project, hubProject] of [['@sessions', 'kitchen'], ['', 'kitchen'], ['shed', '@sessions'], ['shed', '']]) {
      expect(w.join(HUB, project!, hubProject!), `${project} ${hubProject}`).toEqual({ ok: false, reason: 'bad_project' })
    }
    w.stop()
    expect(w.join(HUB, 'shed', 'kitchen')).toEqual({ ok: false, reason: 'unavailable' })
    expect(make({ pairing: undefined, storedHub: stored }).join(HUB, 'shed', 'kitchen')).toEqual({ ok: false, reason: 'unavailable' })
    expect(make({ storedHub: undefined }).join(HUB, 'shed', 'kitchen')).toEqual({ ok: false, reason: 'unavailable' })
    expect(joinedProject(db, 'shed')).toBeNull()
  })

  it('lists only this pairing\'s joins to that hub', () => {
    joinProject(db, 'pond', HUB, 'studio', 'pond', OTHER_PAIRING)
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    expect(make().joins(HUB)).toEqual([{ project: 'garden', hubProject: 'garden-hub' }])
    expect(make({ pairing: undefined }).joins(HUB)).toEqual([])
  })
})

describe('the stranded joins sweep', () => {
  const stored = (answer: { id: string | null } | null | Error) => ({
    storedHub: () => {
      if (answer instanceof Error) throw answer
      return answer
    },
  })

  it('drops at start a join to a hub the file no longer holds, and closes its asks, before sync returns', () => {
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    record(A, 'shed')
    // the file holds HUB: the join to OTHER_HUB was left behind
    make(stored({ id: HUB })).sync(connection)
    // no await: the sweep ran inside sync
    expect(joinedProject(db, 'shed')).toBeNull()
    expect(sharedAsk(db, A)?.closed_at).toEqual(expect.any(String))
    expect(joinedProject(db, 'garden')).not.toBeNull()
  })

  it('drops every join of this pairing when the file holds no hub, whatever the connection says', () => {
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    make(stored({ id: null })).sync(connection)
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(joinedProject(db, 'shed')).toBeNull()
  })

  // the bug: a second app instance with its own userData read "no hub stored" and dropped the real app's joins
  it('never drops a join made under another pairing, or one with no pairing', () => {
    joinProject(db, 'pond', OTHER_HUB, 'laptop', 'pond', OTHER_PAIRING)
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    db.prepare(`UPDATE joined_projects SET pairing = NULL WHERE project = 'shed'`).run()
    record(A, 'pond')
    make(stored({ id: null })).sync({ mode: 'local' })
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(joinedProject(db, 'pond')).not.toBeNull()
    expect(joinedProject(db, 'shed')).not.toBeNull()
    expect(sharedAsk(db, A)?.closed_at).toBeNull()
  })

  it('sweeps nothing without a pairing id', () => {
    make({ ...stored({ id: null }), pairing: 'not-a-pairing' }).sync({ mode: 'local' })
    expect(joinedProject(db, 'garden')).not.toBeNull()
  })

  it('drops nothing when the file cannot be read, the read throws, or it answers something else', () => {
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    for (const answer of [stored(null), stored(new Error('locked')), stored({ id: 'not-a-hub' } as never),
      // an older, asynchronous reader: a promise is not the file's answer
      { storedHub: async () => ({ id: null }) }]) {
      make(answer).sync({ mode: 'local' })
      watch!.stop()
    }
    expect(joinedProject(db, 'garden')).not.toBeNull()
    expect(joinedProject(db, 'shed')).not.toBeNull()
  })

  it('sweeps again on each connection change, this Mac\'s own Inbox included', () => {
    let file: { id: string | null } = { id: HUB }
    make({ storedHub: () => file }).sync(connection)
    expect(joinedProject(db, 'garden')).not.toBeNull()
    // a connect to another hub wrote the file, then failed: the connection is back on this Mac
    file = { id: OTHER_HUB }
    watch!.sync({ mode: 'local' })
    expect(joinedProject(db, 'garden')).toBeNull()
  })

  it('a join written to the newly stored hub right after a sync is kept by the next sync', () => {
    let file: { id: string | null } = { id: HUB }
    make({ storedHub: () => file }).sync(connection)
    // the friend connects to OTHER_HUB and joins one of its projects
    file = { id: OTHER_HUB }
    watch!.sync({ mode: 'hub', id: OTHER_HUB, state: 'retrying' })
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    watch!.sync({ mode: 'hub', id: OTHER_HUB, state: 'online' })
    expect(joinedProject(db, 'shed')).not.toBeNull()
    expect(joinedProject(db, 'garden')).toBeNull()
  })

  it('a stopped watch sweeps nothing', () => {
    make({ storedHub: () => ({ id: OTHER_HUB }) })
    watch!.stop()
    watch!.sync(connection)
    expect(joinedProject(db, 'garden')).not.toBeNull()
  })
})

describe('electron/main.cjs wires the watch (source)', () => {
  const main = readFileSync(join(import.meta.dirname, '..', 'electron', 'main.cjs'), 'utf8')
  const between = (from: string, to: string) => {
    const start = main.indexOf(from)
    expect(start, from).toBeGreaterThan(-1)
    return main.slice(start, main.indexOf(to, start))
  }

  it('starts after the viewer and its database are up, with the stored hub read from the pairing file', () => {
    const ready = main.indexOf('    await loadViewer(win, URL_BASE)')
    expect(ready).toBeGreaterThan(-1)
    expect(main.indexOf('  startSharedAsksWatch()')).toBeGreaterThan(ready)
    expect(main.indexOf('  startSharedAsksWatch()')).toBeGreaterThan(main.indexOf('  startRemoteConnect(win)\n'))
    const start = between('function startSharedAsksWatch() {', '\n}\n')
    expect(start).toContain('local: sharedLocalOps,')
    expect(start).toContain('storedHub: () => remoteConnect.storedHubIdSync(),')
    expect(start).toContain('pairing: remoteConnect.pairing,')
    expect(start).toContain('remoteConnect.onConnection((connection) => sharedAsksWatch?.sync(connection))')
    expect(start).toContain('sharedAsksWatch.sync(remoteConnect.connection())')
    // the database main reads the joins on is the viewer's own
    expect(between('function sharedLocalOps() {', '\n}\n')).toContain('openSharedLocal(launchHubPath())')
  })

  it('stops in will-quit, before the database closes', () => {
    const quit = between("app.on('will-quit', () => {", '\n})')
    expect(quit).toContain('stopSharedSocket()')
    const stop = between('function stopSharedSocket() {', '\n}\n')
    expect(stop.indexOf('sharedAsksWatch?.stop()')).toBeGreaterThan(-1)
    expect(stop.indexOf('sharedAsksWatch?.stop()')).toBeLessThan(stop.indexOf('sharedLocal?.close()'))
  })

  it('a forgotten or replaced hub\'s joins go through forgetHub (onForget serves both)', () => {
    expect(main).toContain('onForget: (id) => { sharedAsksWatch?.forgetHub(id) },')
    // the replace path in registerHubIpc calls the same onForget
    const ipc = readFileSync(join(import.meta.dirname, '..', 'electron', 'hub-view.cjs'), 'utf8')
    const connect = ipc.slice(ipc.indexOf('owned(CONNECT_CHANNELS.connect,'), ipc.indexOf('owned(CONNECT_CHANNELS.forget,'))
    expect(connect.match(/forgot\(before\)/g)).toHaveLength(2)
    expect(ipc).toMatch(/function forgot\(id\) \{\n\s+try \{\n\s+onForget\(id\)/)
  })

  // Task 4.2: the friend's Settings joins and leaves through the watch; main is the only writer of joins
  it('hands the hub IPC the watch\'s join, leave and joins, and nothing while there is no watch', () => {
    const ipc = between('registerHubIpc({', '\n})\n')
    expect(ipc).toContain('shared: () => (sharedAsksWatch === null ? null : {')
    expect(ipc).toContain('join: (id, project, hubProject) => sharedAsksWatch?.join(id, project, hubProject) ?? { ok: false, reason: \'unavailable\' },')
    expect(ipc).toContain('leave: (project) => leaveSharedProject(project),')
    expect(ipc).toContain('joins: (id) => sharedAsksWatch?.joins(id) ?? [],')
  })

  it('a wake reads the shared asks even when the hub\'s own read throws', () => {
    const kick = between('  const kick = () => {', '\n  }\n')
    expect(kick).toMatch(/try \{\n\s+readHubNow\(\)\n\s+\} catch \{/)
    expect(kick.indexOf('sharedAsksWatch?.now()')).toBeGreaterThan(kick.indexOf('readHubNow()'))
    expect(kick).not.toMatch(/try \{\n\s+readHubNow\(\)\n\s+sharedAsksWatch/)
  })
})
