// test/live-tick.test.ts
//
// THE ONE LINE #45 TURNS ON, PINNED.
//
// `src/store.ts` says of `touchActivity`: "this is what the 5-minute timer in
// src/mcp.ts calls, and it must never touch `last_call_at`, or the two stamps
// collapse back into one and a `doing` claim becomes immortal again."
// docs/architecture/activity-and-live.md says the same: "the timer must never call it, and that one line is the whole
// distinction." Nothing tested it.
//
// It was untestable by construction: the wiring lived inline in an anonymous
// `setInterval` callback, which no test can reach. Adding
// `recordActivityCall(db, sessionId)` beside `touchActivity(db, sessionId)`
// there reinstates the ORIGINAL bug in full — a claim that never decays — and
// the entire suite stayed green. The store tests that look like cover mutate
// `touchActivity` in src/store.ts, a DIFFERENT line; no store test can reach a
// timer. The only accidental signal was that REPLACING the call makes
// `touchActivity` a dead export and trips test/dead-exports.test.ts, which is
// not behavioural coverage of anything.
//
// So the tick is now a named export, `livenessTick`, and the timer's body is one
// call to it. Both pins below are load-bearing, and neither is enough alone:
//   1. BEHAVIOURAL — fire the tick across a modelled 12 hours of silence and
//      assert it moves liveness and NOTHING else. Kills any mutation of the
//      tick's own body (stamping `last_call_at` in addition to, or instead of,
//      `touchActivity`), and also a tick that does nothing at all.
//   2. SOURCE — nothing else stamps a real call. Extraction MOVES the mutable
//      line rather than removing it: a stamp added in the callback would be
//      invisible to (1). A source pin is this repo's idiom for what runtime
//      cannot see (test/hardening.test.ts, test/shell.test.ts).
//
// THE SOURCE PIN WAS ITSELF WRONG UNTIL NOW, and it is worth saying how, because
// the shape of the mistake is the general one. It read
// `/setInterval\(([\s\S]*?)\)\.unref\(\)/g`, expected exactly one match, and
// required that match's body to be the `livenessTick` call verbatim. Its NAME
// said "nothing else runs on that schedule". Its ASSERTION saw only `.unref()`'d
// `setInterval`s written in one exact spelling. Measured, both of these restore
// #45's bug in full and passed all 1014 tests:
//   (a) `setInterval(() => recordActivityCall(db, sessionId), 5*60000)` — no
//       `.unref()`, so the regex never matched it at all;
//   (b) a recursive `setTimeout` re-arm calling `recordActivityCall` — not a
//       `setInterval`, so likewise invisible.
// And it failed on a behaviour-identical reformat to a braced arrow body, which
// is the other half of a bad pin: hostile to refactors it should not care about.
//
// Replaced by two AST pins over src/mcp.ts (comments and imports are not call
// expressions, so neither prose nor the import line can satisfy them, and neither
// can see whitespace):
//   · `recordActivityCall` is called EXACTLY ONCE, from inside `heartbeat()`.
//     This is the invariant that actually matters, and it catches every
//     scheduling shape — interval, timeout, recursive, anything — because an
//     evasion has to call it from somewhere. It kills (a) and (b) outright.
//   · no timer callback reaches `heartbeat` or `recordActivityCall` through this
//     file's own named functions. That is what the old regex was reaching for,
//     minus the spelling, and it additionally kills the indirection the old pin
//     only caught by luck: `setInterval(alsoTick, …)` where `alsoTick` calls
//     `heartbeat()` — one `recordActivityCall`, still in `heartbeat`, bug back.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { EventEmitter } from 'node:events'
import ts from 'typescript'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpServer, livenessTick } from '../src/mcp.js'
import { openDb, upsertActivity, recordActivityCall, listActivity } from '../src/store.js'
import { quietPlace } from './quiet-place.js'
import { scratchDir } from './scratch.js'

const START = Date.parse('2026-07-25T09:00:00.000Z')
const CLAIM = 'Executing Track B — 18-task viewer redesign'

const SRC = new URL('../src/mcp.ts', import.meta.url)
const ast = ts.createSourceFile('mcp.ts', readFileSync(SRC, 'utf8'), ts.ScriptTarget.ESNext, true)

const walk = (node: ts.Node, visit: (n: ts.Node) => void): void => {
  visit(node)
  ts.forEachChild(node, (c) => walk(c, visit))
}

/** every `name(...)` in `node`. A comment mentioning it is not a call; nor is the import. */
const callsTo = (node: ts.Node, name: string): ts.CallExpression[] => {
  const out: ts.CallExpression[] = []
  walk(node, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) out.push(n)
  })
  return out
}

/** the name of the nearest enclosing function, or undefined if it is anonymous. */
const enclosingFunction = (node: ts.Node): string | undefined => {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n)) return n.name?.text
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const p = n.parent
      return ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? p.name.text : undefined
    }
  }
  return undefined
}

/** every identifier mentioned anywhere under `node` — deliberately over-broad. */
const identifiersIn = (node: ts.Node): string[] => {
  const out: string[] = []
  walk(node, (n) => { if (ts.isIdentifier(n)) out.push(n.text) })
  return out
}

/** name → identifiers it mentions, for every named function-like binding in the file. */
const bodyOf = new Map<string, string[]>()
walk(ast, (n) => {
  if (ts.isFunctionDeclaration(n) && n.name && n.body) bodyOf.set(n.name.text, identifiersIn(n.body))
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) {
    bodyOf.set(n.name.text, identifiersIn(n.initializer))
  }
  // A PLAIN ALIAS (`const tick = heartbeat`) is a function-like binding too, and
  // leaving it out was a real hole: `setInterval(tick, …)` restored #45's bug and
  // shipped green past the arrow/expression cases above.
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isIdentifier(n.initializer)) {
    bodyOf.set(n.name.text, [n.initializer.text])
  }
})

/** closure of `seed` over bodyOf — what a call site can reach without leaving this file. */
const reachableFrom = (seed: string[]): Set<string> => {
  const seen = new Set<string>()
  const queue = [...seed]
  while (queue.length > 0) {
    const name = queue.shift()!
    if (seen.has(name)) continue
    seen.add(name)
    for (const next of bodyOf.get(name) ?? []) queue.push(next)
  }
  return seen
}

describe('the liveness tick moves liveness and nothing else (#45)', () => {
  let db: Database.Database

  beforeEach(() => {
    db = openDb(join(scratchDir('inbox-tick-'), 'inbox.db'))
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => {
    try { db.close() } catch { /* a test may have closed it deliberately */ }
    vi.useRealTimers()
  })

  it('keeps a session listed through 12 hours of silence WITHOUT renewing its claim', () => {
    upsertActivity(db, { session: 's1', project: 'agent-inbox', stream: 'main', agent: 'claude-code', doing: CLAIM, detail: 'task 7 of 18' })
    recordActivityCall(db, 's1') // the status({doing}) call that made the claim
    const madeAt = listActivity(db)[0]!.last_call_at
    expect(madeAt).toBe(new Date(START).toISOString())
    // #306: the call trace is work too, and the tick must never write it
    const traceOf = () => db.prepare(`SELECT call_minute, call_counts FROM activity WHERE session = 's1'`).get()
    const trace = traceOf()
    expect(trace).toEqual({ call_minute: Math.floor(START / 60_000), call_counts: '1' })

    // exactly what the process does when the human walks away: the timer fires
    // every five minutes and the agent calls nothing at all
    for (let m = 5; m <= 12 * 60; m += 5) {
      vi.setSystemTime(START + m * 60_000)
      livenessTick(db, 's1')
    }

    const live = listActivity(db)
    expect(live).toHaveLength(1)                  // liveness DID move — a crashed process would be gone by now
    expect(live[0]!.last_call_at).toBe(madeAt)    // work did NOT: the whole distinction, in one assertion
    expect(live[0]!.doing).toBe('open')           // …so the 12-hour-old claim is no longer advertised
    expect(live[0]!.idle).toBe(true)
    expect(live[0]!.detail).toBe('')
    expect(traceOf()).toEqual(trace)              // and not one call bucket moved
  })

  it('recordActivityCall has exactly one call expression in src/mcp.ts, and it is inside heartbeat()', () => {
    const found = callsTo(ast, 'recordActivityCall')
    expect(found.map((c) => ast.getLineAndCharacterOfPosition(c.getStart(ast)).line + 1)).toHaveLength(1)
    expect(enclosingFunction(found[0]!)).toBe('heartbeat')
  })

  // NAME SCOPED ON PURPOSE. This resolves callbacks passed to a LITERAL `setInterval`/
  // `setTimeout` identifier, through this file's own named functions and plain aliases.
  // It does NOT follow imports, and it does not see a scheduler reached through its own
  // alias (`const every = setInterval`). Say what it checks, not what it wishes it
  // checked — an over-promising name is what let three earlier pins ship green.
  it('a callback passed to a literal setInterval/setTimeout in src/mcp.ts cannot reach heartbeat or recordActivityCall', () => {
    const timers = [...callsTo(ast, 'setInterval'), ...callsTo(ast, 'setTimeout')]
    expect(timers.length, 'src/mcp.ts should still be arming timers').toBeGreaterThan(0)
    for (const timer of timers) {
      const line = ast.getLineAndCharacterOfPosition(timer.getStart(ast)).line + 1
      const reached = reachableFrom(identifiersIn(timer.arguments[0]!))
      // #466: nor a host stamp, which is evidence of work as a call is
      expect([...reached].filter((n) => n === 'heartbeat' || n === 'recordActivityCall' || n === 'recordHostEvent'),
        `the timer at src/mcp.ts:${line} must move liveness only`).toEqual([])
    }
  })

  it('never throws, whatever the db does — presence must not take the server down', () => {
    db.close()
    expect(() => livenessTick(db, 's1')).not.toThrow()
  })
})

// #705: an opencode server speaks for several sessions, each with its own presence row. The
// 5-minute interval keeps every one of them listed, and still only through livenessTick.
describe('the liveness interval ticks every session the server speaks for (#705)', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => {
    for (const fn of cleanups.splice(0)) fn()
    vi.useRealTimers()
  })

  it('moves liveness for each opencode session row, and work for none', async () => {
    const events: EventEmitter = process
    for (const signal of ['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
      const before = events.listeners(signal)
      cleanups.push(() => {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      })
    }
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] })
    vi.setSystemTime(START)
    const db = openDb(join(scratchDir('inbox-tick-sessions-'), 'inbox.db'))
    cleanups.push(() => db.close())
    const server = buildMcpServer(db, scratchDir('inbox-tick-cwd-'), { place: quietPlace })
    const client = new Client({ name: 'opencode', version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    cleanups.push(() => { void client.close() })
    for (const id of ['ses_A', 'ses_B']) {
      await client.callTool({ name: 'status', arguments: { doing: CLAIM }, _meta: { 'ai.opencode/sessionID': id } })
    }
    const rows = () => listActivity(db).filter((r) => r.host_session !== undefined)
    expect(rows()).toHaveLength(2)

    const later = START + 5 * 60_000
    vi.advanceTimersByTime(5 * 60_000)
    for (const row of rows()) {
      expect(row.updated_at, row.host_session).toBe(new Date(later).toISOString())
      expect(row.last_call_at, row.host_session).toBe(new Date(START).toISOString())
    }
  })

  it('stops ticking an opencode session a day after its last call, and registers it again when it returns', async () => {
    const events: EventEmitter = process
    for (const signal of ['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
      const before = events.listeners(signal)
      cleanups.push(() => {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      })
    }
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] })
    vi.setSystemTime(START)
    const db = openDb(join(scratchDir('inbox-tick-lapse-'), 'inbox.db'))
    cleanups.push(() => db.close())
    const server = buildMcpServer(db, scratchDir('inbox-tick-lapse-cwd-'), { place: quietPlace })
    const client = new Client({ name: 'opencode', version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    cleanups.push(() => { void client.close() })
    const call = (id: string) => client.callTool({ name: 'status', arguments: { doing: CLAIM }, _meta: { 'ai.opencode/sessionID': id } })
    const row = (id: string) => listActivity(db).find((r) => r.host_session === id)
    const HOUR = 60 * 60_000
    await call('ses_closed')
    await call('ses_open')

    // ses_open keeps working on the same server; ses_closed was closed and never calls again
    for (let hour = 1; hour <= 30; hour++) {
      vi.setSystemTime(START + hour * HOUR - 5 * 60_000)
      if (hour % 6 === 0) await call('ses_open')
      vi.advanceTimersByTime(5 * 60_000)
    }
    expect(row('ses_open')).toBeDefined()
    expect(row('ses_closed'), 'a session silent for 30 hours is no longer listed').toBeUndefined()
    const stillThere = db.prepare(`SELECT updated_at FROM activity WHERE host_session = 'ses_closed' AND ended_at IS NULL`).get() as { updated_at: string } | undefined
    expect(stillThere === undefined || Date.parse(stillThere.updated_at) <= START + 25 * HOUR, 'its row was not renewed after the day').toBe(true)

    // two days on, the day-old sweep removes its row; a call back registers it again
    vi.setSystemTime(START + 60 * HOUR)
    upsertActivity(db, { session: 'sweeper', project: 'garden', stream: 'main', agent: 'claude-code', doing: 'open', idle: true })
    expect(db.prepare(`SELECT count(*) FROM activity WHERE host_session = 'ses_closed'`).pluck().get()).toBe(0)
    // a tool that issues no message watcher: only the first-call registration can bring the row back
    await client.callTool({ name: 'whoami', arguments: {}, _meta: { 'ai.opencode/sessionID': 'ses_closed' } })
    expect(row('ses_closed')).toBeDefined()
    vi.advanceTimersByTime(5 * 60_000)
    expect(row('ses_closed')!.updated_at).toBe(new Date(START + 60 * HOUR + 5 * 60_000).toISOString())
  })

  it('the interval loops over tickIds() (the process session and the opencode sessions with a recent call) and calls only livenessTick for each', () => {
    const intervals = callsTo(ast, 'setInterval')
    expect(intervals).toHaveLength(1)
    const callback = intervals[0]!.arguments[0]!
    const called: string[] = []
    walk(callback, (n) => { if (ts.isCallExpression(n)) called.push(n.expression.getText(ast)) })
    expect(called.sort()).toEqual(['livenessTick', 'tickIds'])
    const loops: ts.ForOfStatement[] = []
    walk(callback, (n) => { if (ts.isForOfStatement(n)) loops.push(n) })
    expect(loops.map((loop) => loop.expression.getText(ast))).toEqual(['tickIds()'])
  })
})

// #306: recordActivityCall now READS the call buckets before it writes them. A
// deferred transaction that reads first cannot wait for the writer: promoted
// mid-transaction it fails at once with SQLITE_BUSY(_SNAPSHOT), and heartbeat()
// swallows that, so a contended call would silently record no work at all. No
// runtime suite can provoke that race reliably, so the shape is pinned here:
// the function's only transaction is run through `.immediate()`.
describe('recordActivityCall takes the write lock before it reads (#306)', () => {
  const store = ts.createSourceFile('store.ts', readFileSync(new URL('../src/store.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ESNext, true)
  let body: ts.Node | undefined
  walk(store, (n) => { if (ts.isFunctionDeclaration(n) && n.name?.text === 'recordActivityCall') body = n.body })

  it('runs its db.transaction(...) through .immediate(), never a bare deferred call', () => {
    expect(body).toBeDefined()
    const transactions: ts.CallExpression[] = []
    walk(body!, (n) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'transaction') transactions.push(n)
    })
    expect(transactions).toHaveLength(1)
    // the transaction function's only use: `<db.transaction(...)>.immediate(...)`
    const use = transactions[0]!.parent
    expect(ts.isPropertyAccessExpression(use) && use.name.text === 'immediate').toBe(true)
    expect(ts.isCallExpression(use.parent) && use.parent.expression === use).toBe(true)
  })
})
