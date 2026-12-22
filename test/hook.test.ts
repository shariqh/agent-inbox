import { afterAll, afterEach, describe, it, expect, vi } from 'vitest'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  shouldBackstop, backoffMs, nudgeText, parseEvent, safeSegment, hookOpts,
  runHook, sweepStale, hooksSettingsBlock, SUBCOMMANDS, watchPollDelay,
} from '../src/hook.js'
import type { SessionMarker } from '../src/hook.js'
import {
  openDb, insertItem, listItems, replyItem, markReplySeen, resolveItem,
  upsertBoard, getBoard, annotateBoardRow, markRowHandled, markAnnotationDelivered,
  updateBoardRow, archiveBoard, advanceBoardRow, upsertActivity, endActivity,
  sendSessionMessage, markMessageDelivered, ackMessage, listActivity, claimHookWatch, refreshHookWatch,
} from '../src/store.js'
import { joinProject, markSharedAsks, recordSharedAsk, seeSharedAnswers } from '../src/shared-local.js'
import type { Item } from '../src/store.js'
import { installRuntimeVersion } from './release-runtime.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { pidIn } from './wait.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const REPO = fileURLToPath(new URL('..', import.meta.url))
// lets a test hand the installer the real hook CLI from source, with no dist/ build
const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
const NOW = Date.parse('2026-07-26T12:00:00Z')

afterEach(removeScratchDirs)

// The project every hook event runs in (#245). A hook infers its project from the
// event's cwd, so these tests give it a git repository whose origin names
// PROJECT, never the checkout's own folder or remote: a copy of this repo under
// any name, or a fork, must pass them too. Made once per file and removed after
// it, since afterEach removes every scratchDir().
const PROJECT = 'hook-project'
const PROJECT_DIR = mkdtempSync(join(tmpdir(), 'hook-project-'))
for (const args of [['init', '-q'], ['remote', 'add', 'origin', `https://github.com/example/${PROJECT}.git`]]) {
  const git = spawnSync('git', ['-C', PROJECT_DIR, ...args], { encoding: 'utf8' })
  if (git.status !== 0) throw new Error(`git ${args[0]} failed: ${git.stderr}`)
}
afterAll(() => rmSync(PROJECT_DIR, { recursive: true, force: true }))

function q(over: Partial<Item> = {}): Item {
  return {
    id: 'i1',
    project: 'agent-inbox',
    stream: 'main',
    agent: 'claude-code',
    session: null,
    person: null,
    reply_by: null,
    annotation_by: null,
    kind: 'question',
    title: 'which storage?',
    detail: '',
    next_step: '',
    action_owner: null,
    handoff: null,
    impact: '',
    next_after: '',
    context: '',
    status: 'open',
    annotation: null,
    annotated_at: null,
    annotation_seen_at: null,
    annotation_seen_by: null,
    options: null,
    reply: null,
    reply_context: null,
    replied_at: null,
    reply_seen_at: null,
    reply_source: null,
    reply_kind: null,
    response_revision: 0,
    snoozed_until: null,
    pinned_at: null,
    watch_stopped_at: null,
    watch_stopped_until: null,
    action_agent: null,
    watch_issued_at: null,
    outcome: '',
    outcome_at: null,
    repo: null,
    issue_ref: null,
    head_repo: null,
    repo_root: null,
    relay_conn: null,
    relay_project: null,
    created_at: new Date(NOW - 60_000).toISOString(),
    updated_at: new Date(NOW - 60_000).toISOString(),
    resolved_at: null,
    ...over,
  }
}

const OPTS = hookOpts({})

it('points the legacy viewer fallback at the canonical IPv4 loopback URL', () => {
  expect(nudgeText([['agent-inbox', 1]])).toContain('127.0.0.1:4319/api/items')
})

describe('hook: suppression rules', () => {
  it('is true for a session with nothing open and no marker', () => {
    expect(shouldBackstop({ pending: [], sessionId: 'S1', nowMs: NOW, marker: null, opts: OPTS })).toBe(true)
  })

  it('is false while this session already has an open hook-authored question', () => {
    const pending = [q({ id: 'h', agent: 'hook', session: 'S1' })]
    expect(shouldBackstop({ pending, sessionId: 'S1', nowMs: NOW, marker: null, opts: OPTS })).toBe(false)
    // another session's backstop says nothing about this one
    expect(shouldBackstop({ pending, sessionId: 'S2', nowMs: NOW, marker: null, opts: OPTS })).toBe(true)
  })

  it('is false when a real agent flagged in this project inside RECENT_MS, and true once it ages out', () => {
    const fresh = [q({ created_at: new Date(NOW - 60_000).toISOString() })]
    expect(shouldBackstop({ pending: fresh, sessionId: 'S1', nowMs: NOW, marker: null, opts: OPTS })).toBe(false)
    const old = [q({ created_at: new Date(NOW - OPTS.recentMs - 1000).toISOString() })]
    expect(shouldBackstop({ pending: old, sessionId: 'S1', nowMs: NOW, marker: null, opts: OPTS })).toBe(true)
  })

  it('ignores an already-answered agent question when damping (the human is not being double-pinged)', () => {
    const answered = [q({ reply: 'go with sqlite' })]
    expect(shouldBackstop({ pending: answered, sessionId: 'S1', nowMs: NOW, marker: null, opts: OPTS })).toBe(true)
  })

  it('backs off exponentially from the last insert and caps at four hours', () => {
    expect(backoffMs(1, 1000)).toBe(1000)
    expect(backoffMs(2, 1000)).toBe(2000)
    expect(backoffMs(3, 1000)).toBe(4000)
    expect(backoffMs(99, 1000)).toBe(4 * 60 * 60 * 1000)
    expect(backoffMs(0, 1000)).toBe(1000) // clamped, never a fractional window
  })

  it('is false inside the backoff window and true once it has elapsed', () => {
    const marker = { insertCount: 1, lastInsertAt: NOW - 1000 }
    expect(shouldBackstop({ pending: [], sessionId: 'S1', nowMs: NOW, marker, opts: OPTS })).toBe(false)
    const elapsed = { insertCount: 1, lastInsertAt: NOW - OPTS.cooldownMs - 1 }
    expect(shouldBackstop({ pending: [], sessionId: 'S1', nowMs: NOW, marker: elapsed, opts: OPTS })).toBe(true)
  })

  it('is false once insertCount reaches the per-session cap, however long ago', () => {
    const marker = { insertCount: OPTS.maxPerSession, lastInsertAt: NOW - 30 * 24 * 60 * 60 * 1000 }
    expect(shouldBackstop({ pending: [], sessionId: 'S1', nowMs: NOW, marker, opts: OPTS })).toBe(false)
  })
})

describe('hook: options and parsing', () => {
  it('hookOpts reads the documented env overrides and falls back to the defaults', () => {
    const d = hookOpts({})
    expect(d.recentMs).toBe(30 * 60_000)
    expect(d.cooldownMs).toBe(10 * 60_000)
    expect(d.maxPerSession).toBe(3)
    expect(d.maxAgeMs).toBe(24 * 60 * 60 * 1000)
    // the grace window is the whole point of the two-phase backstop; a default of
    // 0 would make every permission prompt an instant inbox row, and nothing else
    // in this file would notice (freshEnv pins GRACE_MS=0 for the runtime tests)
    expect(d.graceMs).toBe(90_000)
    expect(d.notifyTypes).toEqual(['permission_prompt']) // idle_prompt is deliberately OFF
    const o = hookOpts({
      AGENT_INBOX_HOOK_RECENT_MS: '1',
      AGENT_INBOX_HOOK_COOLDOWN_MS: '2',
      AGENT_INBOX_HOOK_MAX_PER_SESSION: '9',
      AGENT_INBOX_HOOK_MAX_AGE_MS: '3',
      AGENT_INBOX_HOOK_GRACE_MS: '4',
      AGENT_INBOX_HOOK_NOTIFY_TYPES: 'permission_prompt, idle_prompt',
    })
    expect(o).toMatchObject({ recentMs: 1, cooldownMs: 2, maxPerSession: 9, maxAgeMs: 3, graceMs: 4 })
    expect(o.notifyTypes).toEqual(['permission_prompt', 'idle_prompt'])
  })

  it('#580: the watcher waits up to a day, a minute inside the hook\'s timeout, polling slower after half an hour', () => {
    const d = hookOpts({})
    const watch = hooksSettingsBlock('NODE', '/x/hook-cli.js').hooks.Stop![0]!.hooks[1]!
    expect(watch.timeout).toBe(86_400)
    expect(d.watchSecs).toBe(86_340)
    expect([d.watchPollMs, d.watchSlowAfterSecs, d.watchSlowPollMs, d.watchRefreshMs]).toEqual([2000, 1800, 10_000, 300_000])
    // the refresh stays well inside the Agents view's 30-minute WAKE_LEASE_MS
    expect(d.watchRefreshMs).toBeLessThan(30 * 60_000 / 2)
    expect([0, 29 * 60_000, 30 * 60_000 - 1].map((ms) => watchPollDelay(ms, d))).toEqual([2000, 2000, 2000])
    expect([30 * 60_000, 23 * 3600_000].map((ms) => watchPollDelay(ms, d))).toEqual([10_000, 10_000])
    // a fast poll set higher than the slow one is never made faster
    expect(watchPollDelay(31 * 60_000, { ...d, watchPollMs: 20_000 })).toBe(20_000)
    expect(hookOpts({ AGENT_INBOX_WATCH_SLOW_AFTER_SECS: '5', AGENT_INBOX_WATCH_SLOW_POLL_MS: '7', AGENT_INBOX_WATCH_REFRESH_MS: '9' }))
      .toMatchObject({ watchSlowAfterSecs: 5, watchSlowPollMs: 7, watchRefreshMs: 9 })
  })

  it('a garbage env value falls back to the default rather than producing NaN windows', () => {
    expect(hookOpts({ AGENT_INBOX_HOOK_RECENT_MS: 'soon' }).recentMs).toBe(30 * 60_000)
    expect(hookOpts({ AGENT_INBOX_HOOK_MAX_PER_SESSION: '-4' }).maxPerSession).toBe(3)
  })

  it('parseEvent returns null for anything that is not a JSON object', () => {
    for (const bad of ['', '   ', 'not json', 'null', '[]', '42', '"str"', 'true']) {
      expect(parseEvent(bad)).toBeNull()
    }
  })

  it('parseEvent reads the documented fields defensively and drops wrong-typed ones', () => {
    const ev = parseEvent(JSON.stringify({
      session_id: 'S1', cwd: '/tmp/x', hook_event_name: 'Notification',
      notification_type: 'permission_prompt', message: 'Claude needs your permission',
      stop_hook_active: true, source: 'startup', extra: 'ignored',
    }))
    expect(ev).toEqual({
      session_id: 'S1', cwd: '/tmp/x', hook_event_name: 'Notification',
      notification_type: 'permission_prompt', message: 'Claude needs your permission',
      stop_hook_active: true, source: 'startup',
    })
    const weird = parseEvent(JSON.stringify({ session_id: 12, stop_hook_active: 'yes', cwd: null }))
    expect(weird).toEqual({})
  })

  it('safeSegment refuses a path-traversing session id and never returns an empty name', () => {
    expect(safeSegment('abc-123_XYZ')).toBe('abc-123_XYZ')
    expect(safeSegment('../../inbox')).not.toContain('..')
    expect(safeSegment('../../inbox')).toMatch(/^[a-f0-9]{16}$/)
    expect(safeSegment('')).toMatch(/^[a-f0-9]{16}$/)
    expect(safeSegment('a'.repeat(200))).toMatch(/^[a-f0-9]{16}$/)
  })

  it('nudgeText names the project, the count and the pending tool', () => {
    const t = nudgeText([['agent-inbox', 2]])
    expect(t).toContain('agent-inbox')
    expect(t).toContain('2')
    expect(t).toContain('pending')
    expect(t).toContain('resolve')
  })

  // #253: a response can wait in a project other than the one this session is
  // scoped to, where a bare pending() would not find it.
  it('nudgeText counts every project and names the pending call that reads each one', () => {
    const t = nudgeText([['homelab', 2], ['dev-setup', 1]])
    expect(t).toContain('3 response(s)')
    expect(t).toContain('2 in project homelab')
    expect(t).toContain('1 in project dev-setup')
    expect(t).toContain('pending({project:"homelab"})')
    expect(t).toContain('pending({project:"dev-setup"})')
    expect(nudgeText([['homelab', 1]])).toContain('1 response(s) in project homelab')
  })

  it('SUBCOMMANDS is the dispatcher contract the docs are checked against', () => {
    expect(SUBCOMMANDS).toContain('notification')
    expect(SUBCOMMANDS).toContain('watch')
    expect(SUBCOMMANDS).toContain('selftest')
  })
})

// ── everything below drives the real runtime against a real temp SQLite db ──

// GRACE_MS=0 collapses the two-phase backstop into one step so the arm/commit
// pair can be driven synchronously. The cost is that BOTH of the runtime's grace
// comparisons — the in-flight-committer guard and the committer's own wait — are
// unreachable under this default, so anything that depends on the window must
// override it. The two tests that do are marked as such below; do not add a third
// grace assertion that quietly inherits the 0.
function freshEnv(extra: Record<string, string> = {}): { env: Record<string, string>; dbPath: string } {
  const dbPath = join(scratchDir('hook-'), 'inbox.db')
  openDb(dbPath).close() // the runtime deliberately no-ops until the db exists
  return { env: { AGENT_INBOX_DB: dbPath, AGENT_INBOX_HOOK_GRACE_MS: '0', ...extra }, dbPath }
}

function ev(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ session_id: 'S1', cwd: PROJECT_DIR, notification_type: 'permission_prompt', message: 'Claude needs your permission to run Bash', ...over })
}

function waitingRow(db: ReturnType<typeof openDb>, project = PROJECT) {
  upsertBoard(db, {
    project, stream: 'main', agent: 'claude-code', title: 'Release',
    rows: [{ label: 'Upload', status: 'blocked', action_owner: 'task', note: 'The release is ready.', next_step: 'Upload the build.' }],
  })
  return getBoard(db, project, 'Release')!.rows[0]!
}

// #253: the presence row an Agent Inbox server of THIS Claude Code process
// writes. In-process, runHook's parent is the test runner's parent, so that is
// the host both "processes" share, exactly as Claude Code is for a real hook and
// its MCP server.
function linkServer(db: ReturnType<typeof openDb>, session: string, project: string, over: { host_pid?: number; server_pid?: number } = {}) {
  upsertActivity(db, {
    session, project, stream: '', agent: 'claude-code', doing: 'open', idle: true, claim: false,
    host_pid: process.ppid, server_pid: process.pid, receives_messages: true, ...over,
  })
}

// #411: the human's message to one MCP session, sent as the viewer sends it
let messageCount = 0
function message(db: ReturnType<typeof openDb>, session: string, text = 'Also run the DOM tests.'): string {
  const id = `00000000-0000-4000-8000-${String(++messageCount).padStart(12, '0')}`
  const sent = sendSessionMessage(db, { id, session, text })
  if (!sent.ok) throw new Error(`message refused: ${sent.reason}`)
  return id
}

function leaseTokens(dbPath: string): Array<{ claim_key: string; token: string }> {
  const db = openDb(dbPath)
  try {
    return db.prepare(`SELECT claim_key, token FROM hook_watch_claims`).all() as Array<{ claim_key: string; token: string }>
  } finally {
    db.close()
  }
}

function question(db: ReturnType<typeof openDb>, project: string, title: string, session?: string): string {
  return insertItem(db, { project, stream: '', agent: 'claude-code', session, kind: 'question', title })
}

// The watcher's lease lives in the hub; tests read it raw, as the frozen
// statements in test/mixed-version.test.ts do. A missing hub reads as no
// leases: opening it would recreate a scratch dir a failed test already removed.
function leases(dbPath: string): Array<{ claim_key: string }> {
  if (!existsSync(dbPath)) return []
  const db = openDb(dbPath)
  try {
    return db.prepare(`SELECT claim_key FROM hook_watch_claims`).all() as Array<{ claim_key: string }>
  } finally {
    db.close()
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// A watcher claims its lease only after it has captured what it waits on, so
// anything written after this resolves happened after it armed.
async function armed(dbPath: string, count = 1): Promise<void> {
  const deadline = Date.now() + 10_000
  while (leases(dbPath).length < count) {
    if (Date.now() > deadline) throw new Error('the watcher never armed')
    await sleep(10)
  }
}

// the deferred commit is what actually writes the row; the notification hook
// only arms it (see docs/hooks.md — the grace window)
async function backstop(env: Record<string, string>, over: Record<string, unknown> = {}): Promise<void> {
  await runHook(['notification'], ev(over), env)
  await runHook(['notification-commit'], ev(over), env)
}

describe('hook: fail-open contract', () => {
  it('never throws and writes nothing on malformed, empty or non-object stdin', async () => {
    const { env, dbPath } = freshEnv()
    for (const bad of ['', 'not json', 'null', '[]', '42']) {
      await expect(runHook(['notification'], bad, env)).resolves.toEqual({ stdout: '' })
    }
    expect(listItems(openDb(dbPath))).toHaveLength(0)
  })

  it('AGENT_INBOX_HOOKS=0 makes every subcommand a silent no-op', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOKS: '0' })
    for (const sub of SUBCOMMANDS) expect(await runHook([sub], ev(), env)).toEqual({ stdout: '' })
    expect(listItems(openDb(dbPath))).toHaveLength(0)
  })

  it('an unknown subcommand, and no subcommand at all, write nothing and exit 0', async () => {
    const { env, dbPath } = freshEnv()
    expect(await runHook(['nope'], ev(), env)).toEqual({ stdout: '' })
    expect(await runHook([], ev(), env)).toEqual({ stdout: '' })
    expect(listItems(openDb(dbPath))).toHaveLength(0)
  })

  it('a db path that cannot be opened is logged, not thrown', async () => {
    const dir = scratchDir('hook-bad-')
    const dbPath = join(dir, 'inbox.db')
    writeFileSync(dbPath, 'not a database')
    const env = { AGENT_INBOX_DB: dbPath, AGENT_INBOX_HOOK_GRACE_MS: '0' }
    await expect(backstop(env)).resolves.toBeUndefined()
    expect(readFileSync(join(dir, 'hook.log'), 'utf8')).toMatch(/notification: .*not a database/)
  })

  it('does nothing at all before the db exists (the per-prompt latency guard)', async () => {
    const dbPath = join(scratchDir('hook-none-'), 'inbox.db')
    const env = { AGENT_INBOX_DB: dbPath, AGENT_INBOX_HOOK_GRACE_MS: '0' }
    expect(await runHook(['prompt-submit'], ev(), env)).toEqual({ stdout: '' })
    expect(existsSync(dbPath)).toBe(false)
  })
})

describe('hook: notification backstop (#10)', () => {
  it('inserts exactly one open question attributed to the hook and the harness session', async () => {
    const { env, dbPath } = freshEnv()
    expect(await runHook(['notification'], ev(), env)).toEqual({ stdout: '' })
    const items = listItems(openDb(dbPath))
    expect(items).toHaveLength(0) // armed only — the grace window has not been committed yet
    expect(await runHook(['notification-commit'], ev(), env)).toEqual({ stdout: '' })
    const after = listItems(openDb(dbPath))
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ kind: 'question', status: 'open', agent: 'hook', session: 'S1', project: PROJECT })
    expect(after[0]!.title).toMatch(/permission prompt/i)
    expect(after[0]!.context).toMatch(/backstop hook/)
  })

  it('a second permission prompt leaves the FIRST item open and inserts nothing', async () => {
    const { env, dbPath } = freshEnv()
    await backstop(env)
    const first = listItems(openDb(dbPath))[0]!
    await backstop(env)
    const items = listItems(openDb(dbPath))
    expect(items).toHaveLength(1)
    expect(items[0]!.id).toBe(first.id)
    expect(items[0]!.status).toBe('open') // never resolved out from under the human
  })

  it('is suppressed while a real agent question in this project is fresh', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    insertItem(db, { project: PROJECT, stream: 'main', agent: 'claude-code', kind: 'question', title: 'already asked' })
    await backstop(env)
    expect(listItems(db).filter((i) => i.agent === 'hook')).toHaveLength(0)
  })

  it('ignores notification types outside AGENT_INBOX_HOOK_NOTIFY_TYPES, and honours the opt-in', async () => {
    const { env, dbPath } = freshEnv()
    await backstop(env, { notification_type: 'auth_success' })
    await backstop(env, { notification_type: 'idle_prompt' })
    expect(listItems(openDb(dbPath))).toHaveLength(0)
    const optIn = { ...env, AGENT_INBOX_HOOK_NOTIFY_TYPES: 'permission_prompt,idle_prompt' }
    await backstop(optIn, { notification_type: 'idle_prompt' })
    expect(listItems(openDb(dbPath))).toHaveLength(1)
  })

  it('logs every received notification_type so the real enumeration self-documents', async () => {
    const { env, dbPath } = freshEnv()
    await runHook(['notification'], ev({ notification_type: 'elicitation_dialog' }), env)
    expect(readFileSync(join(dirname(dbPath), 'hook.log'), 'utf8')).toContain('elicitation_dialog')
  })

  it('falls back to matching the message when the CLI sends no notification_type', async () => {
    const { env, dbPath } = freshEnv()
    const noType = JSON.stringify({ session_id: 'S1', cwd: PROJECT_DIR, message: 'Claude needs your permission to use Bash' })
    await runHook(['notification'], noType, env)
    await runHook(['notification-commit'], noType, env)
    expect(listItems(openDb(dbPath))).toHaveLength(1)
    const chatty = JSON.stringify({ session_id: 'S2', cwd: PROJECT_DIR, message: 'all done' })
    await runHook(['notification'], chatty, env)
    await runHook(['notification-commit'], chatty, env)
    expect(listItems(openDb(dbPath))).toHaveLength(1)
  })

  it('inserts nothing when the prompt is answered inside the grace window', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOK_GRACE_MS: '60000' })
    await runHook(['notification'], ev(), env)
    // the human answered: the session took its next step, which clears the arming
    await runHook(['prompt-submit'], ev(), env)
    await runHook(['notification-commit'], ev(), env)
    expect(listItems(openDb(dbPath))).toHaveLength(0)
  })

  // ── the two assertions that need a REALISTIC grace window ─────────────────
  // freshEnv pins GRACE_MS=0 file-wide (see the note there), which makes both of
  // the runtime's grace comparisons unreachable: delete either one and all 79
  // other tests here stay green. Both are load-bearing, so both are driven at a
  // window a human could actually answer inside.

  // Without the in-flight guard, every prompt re-arms — the committer's deadline
  // (pendingPromptAt + graceMs) is pushed forward on each one, so a prompt stream
  // more frequent than the 90s default means the backstop NEVER fires. That is
  // precisely the failure #10 exists to prevent, and it is invisible in the db:
  // nothing is written either way, so only the marker can witness it.
  it('a second prompt inside the grace window does NOT push the committer deadline out', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOK_GRACE_MS: '60000' })
    const armedAt = (): number | null | undefined =>
      (JSON.parse(readFileSync(join(dirname(dbPath), 'hook-state', 'S1.json'), 'utf8')) as SessionMarker).pendingPromptAt
    await runHook(['notification'], ev(), env)
    const first = armedAt()!
    expect(first).toBeGreaterThan(0)
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 30)) // a real gap, so a re-arm would be visible
      await runHook(['notification'], ev(), env)
      expect(armedAt(), `prompt ${i + 2} moved the deadline`).toBe(first)
    }
    expect(listItems(openDb(dbPath))).toHaveLength(0) // still armed, still uncommitted
  })

  // The other half: the committer must SLEEP OUT the window rather than decide at
  // the instant it starts. Deciding immediately would give an ordinary prompt the
  // human answers in twenty seconds an inbox row — and, in the packaged app, a
  // desktop notification that cannot be withdrawn.
  // #471: a fake clock, not a real 400ms window. The notification's own git
  // call could eat a real window under load, so the committer started with no
  // time left, decided at once and inserted before the "human" answered.
  it('the committer waits out the grace window instead of deciding the moment it starts', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOK_GRACE_MS: '400' })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    try {
      await runHook(['notification'], ev(), env)
      let settled = false
      const commit = runHook(['notification-commit'], ev(), env).finally(() => { settled = true })
      await vi.advanceTimersByTimeAsync(399)
      expect(settled).toBe(false) // still waiting out the window, and nothing written
      expect(listItems(openDb(dbPath))).toHaveLength(0)
      // the human answers inside the window: the session's next step disarms the marker
      await runHook(['prompt-submit'], ev(), env)
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBe(true)
      expect(await commit).toEqual({ stdout: '' })
      expect(listItems(openDb(dbPath))).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('without an answer, the committer lands the row once the grace window ends', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOK_GRACE_MS: '400' })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    try {
      await runHook(['notification'], ev(), env)
      let settled = false
      const commit = runHook(['notification-commit'], ev(), env).finally(() => { settled = true })
      await vi.advanceTimersByTimeAsync(399)
      expect(settled).toBe(false)
      expect(listItems(openDb(dbPath))).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(await commit).toEqual({ stdout: '' })
      expect(listItems(openDb(dbPath)).map((i) => i.agent)).toEqual(['hook'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('stands down when the transcript grew during the grace window (the session moved on)', async () => {
    const { env, dbPath } = freshEnv()
    const transcript = join(dirname(dbPath), 'transcript.jsonl')
    writeFileSync(transcript, '{"a":1}\n')
    const payload = ev({ transcript_path: transcript })
    await runHook(['notification'], payload, env)
    writeFileSync(transcript, '{"a":1}\n{"b":2}\n')
    await runHook(['notification-commit'], payload, env)
    expect(listItems(openDb(dbPath))).toHaveLength(0)
  })

  it('backs off and then stops entirely after the per-session cap', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOK_COOLDOWN_MS: '0', AGENT_INBOX_HOOK_MAX_PER_SESSION: '2' })
    const db = openDb(dbPath)
    for (let i = 0; i < 5; i++) {
      await backstop(env)
      // clear the way for the next one exactly as a returning human would
      await runHook(['prompt-submit'], ev(), env)
    }
    expect(listItems(db).filter((i) => i.agent === 'hook')).toHaveLength(2)
  })
})

describe('hook: self-clearing (the trustworthy badge)', () => {
  for (const sub of ['stop', 'session-end', 'prompt-submit', 'session-start'] as const) {
    it(`${sub} resolves this session's open backstop item`, async () => {
      const { env, dbPath } = freshEnv()
      await backstop(env)
      const db = openDb(dbPath)
      expect(listItems(db, { status: 'open' })).toHaveLength(1)
      await runHook([sub], ev(), env)
      expect(listItems(db, { status: 'open' })).toHaveLength(0)
      expect(listItems(db, { status: 'resolved' })).toHaveLength(1)
    })
  }

  it("never resolves another session's backstop nor any agent-authored question", async () => {
    const { env, dbPath } = freshEnv()
    await backstop(env, { session_id: 'S1' })
    await backstop({ ...env, AGENT_INBOX_HOOK_COOLDOWN_MS: '0' }, { session_id: 'S2' })
    const db = openDb(dbPath)
    insertItem(db, { project: PROJECT, stream: 'main', agent: 'claude-code', session: 'mcp-1', kind: 'question', title: 'a real flag' })
    await runHook(['stop'], ev({ session_id: 'S1' }), env)
    const open = listItems(db, { status: 'open' })
    expect(open.map((i) => i.session).sort()).toEqual(['S2', 'mcp-1'])
  })

  // Pins the INCLUSIVE cutoff in sweepStale. The subcommand test below reaches
  // the same line, but only ever with age > 0 by however many milliseconds the
  // spawn happened to take — with `>` it passes roughly two runs in three. This
  // one is arithmetic, so it cannot flap either way.
  it('sweeps at EXACTLY the cutoff (>=), so MAX_AGE_MS=0 means "clear every backstop"', () => {
    const dbPath = join(scratchDir('hook-sweep-'), 'inbox.db')
    const db = openDb(dbPath)
    const mk = (): Item => {
      insertItem(db, { project: PROJECT, stream: 'main', agent: 'hook', session: 'S1', kind: 'question', title: 'blocked at a prompt' })
      return listItems(db, { status: 'open' })[0]!
    }
    const DAY = 24 * 60 * 60 * 1000
    const created = Date.parse(mk().created_at)
    expect(sweepStale(db, created + DAY - 1, DAY)).toBe(0) // one tick early: it survives
    expect(sweepStale(db, created + DAY, DAY)).toBe(1)     // exactly on it: `>` would leave it

    const later = mk()
    // the documented meaning of AGENT_INBOX_HOOK_MAX_AGE_MS=0 — "clear every
    // backstop" — at the one instant that actually distinguishes `>=` from `>`
    expect(sweepStale(db, Date.parse(later.created_at), 0)).toBe(1)
  })

  it('the 24h janitor resolves orphaned backstops on any invocation', async () => {
    const { env, dbPath } = freshEnv()
    await backstop(env)
    const db = openDb(dbPath)
    // the item is 25h old as far as the sweep is concerned
    expect(sweepStale(db, Date.now() + 25 * 60 * 60 * 1000, 24 * 60 * 60 * 1000)).toBe(1)
    expect(listItems(db, { status: 'open' })).toHaveLength(0)
    // and it runs from the subcommand too
    await backstop({ ...env, AGENT_INBOX_HOOK_COOLDOWN_MS: '0' }, { session_id: 'S9' })
    expect(listItems(db, { status: 'open' })).toHaveLength(1)
    await runHook(['sweep'], ev(), { ...env, AGENT_INBOX_HOOK_MAX_AGE_MS: '0' })
    expect(listItems(db, { status: 'open' })).toHaveLength(0)
  })

  it('leaves a genuine agent question alone however old it is', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    insertItem(db, { project: PROJECT, stream: 'main', agent: 'claude-code', kind: 'question', title: 'still yours' })
    await runHook(['sweep'], ev(), { ...env, AGENT_INBOX_HOOK_MAX_AGE_MS: '0' })
    expect(listItems(db, { status: 'open' })).toHaveLength(1)
  })
})

describe('hook: pickup nudge (#21)', () => {
  function answered(): { env: Record<string, string>; dbPath: string; id: string } {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    const id = insertItem(db, { project: PROJECT, stream: 'main', agent: 'claude-code', kind: 'question', title: 'flags or branch?' })
    replyItem(db, id, 'flags — but canary first')
    return { env, dbPath, id }
  }

  it('prompt-submit emits additionalContext nested inside hookSpecificOutput, and nothing else', async () => {
    const { env } = answered()
    const res = await runHook(['prompt-submit'], ev(), env)
    const out = JSON.parse(res.stdout)
    expect(Object.keys(out).sort()).toEqual(['hookSpecificOutput', 'suppressOutput'])
    expect(out.hookSpecificOutput).toEqual({
      hookEventName: 'UserPromptSubmit',
      additionalContext: expect.stringMatching(/pending/),
    })
    // a top-level copy earns a user-visible "unrecognized keys" warning
    expect(out.additionalContext).toBeUndefined()
    expect(res.exitCode).toBeUndefined()
  })

  it('emits nothing once the agent has picked the reply up', async () => {
    const { env, dbPath, id } = answered()
    const answeredItem = listItems(openDb(dbPath)).find((i) => i.id === id)!
    markReplySeen(openDb(dbPath), id, answeredItem.replied_at)
    expect(await runHook(['prompt-submit'], ev(), env)).toEqual({ stdout: '' })
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    expect(await runHook(['session-start'], ev(), env)).toEqual({ stdout: '' })
  })

  it('session-start emits the nudge as plain text, not JSON', async () => {
    const { env } = answered()
    const res = await runHook(['session-start'], ev({ source: 'startup' }), env)
    expect(res.stdout).toMatch(/^agent-inbox: /)
    expect(() => JSON.parse(res.stdout)).toThrow()
  })

  it('stop emits decision:block with the nudge as the reason', async () => {
    const { env } = answered()
    const out = JSON.parse((await runHook(['stop'], ev(), env)).stdout)
    expect(out.decision).toBe('block')
    expect(out.reason).toMatch(/pending/)
  })

  it('stop NEVER blocks twice — stop_hook_active is the loop guard', async () => {
    const { env } = answered()
    expect(await runHook(['stop'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
  })

  it('counts only this project and never leaks another project\'s titles', async () => {
    const { env, dbPath } = answered()
    const db = openDb(dbPath)
    const other = insertItem(db, { project: 'elsewhere', stream: '', agent: 'claude-code', kind: 'question', title: 'SECRET-TITLE' })
    replyItem(db, other, 'do it')
    const out = JSON.parse((await runHook(['stop'], ev(), env)).stdout)
    expect(out.reason).toContain('1 response(s)')
    expect(out.reason).not.toContain('SECRET-TITLE')
    expect(out.reason).not.toContain('elsewhere')
  })

  it('session-end stays byte-clean whatever is waiting', async () => {
    const { env } = answered()
    expect(await runHook(['session-end'], ev({ reason: 'clear' }), env)).toEqual({ stdout: '' })
  })
})

describe('hook: board-response pickup (#130)', () => {
  it.each(['answer', 'clarify', 'decline'] as const)('nudges for a board %s without a question item', async (kind) => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    const row = waitingRow(db)
    annotateBoardRow(db, row.id, 'Please continue.', kind)
    const result = await runHook(['stop'], ev(), env)
    const body = JSON.parse(result.stdout)
    expect(body.decision).toBe('block')
    expect(body.reason).toMatch(/pending/)
    expect(body.reason).toMatch(/board_row/)
    expect(getBoard(db, PROJECT, 'Release')!.rows[0]!.annotation_seen_at).toBeNull()
    expect(await runHook(['stop'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    db.close()
  })

  it.each(['session-start', 'prompt-submit'] as const)('%s notices a completed human task', async (sub) => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    const row = waitingRow(db)
    markRowHandled(db, row.id)
    expect((await runHook([sub], ev(), env)).stdout).toMatch(/pending/)
    expect(getBoard(db, PROJECT, 'Release')!.rows[0]!.handled_seen_at).toBeNull()
    db.close()
  })

  it('does not wake for completed, archived, or other-project rows', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    const row = waitingRow(db)
    annotateBoardRow(db, row.id, 'Done')
    const board = getBoard(db, PROJECT, 'Release')!
    updateBoardRow(db, {
      project: board.project, stream: board.stream, agent: board.agent, title: board.title,
      label: row.label, status: 'partial',
      expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision,
    })
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    const updated = getBoard(db, PROJECT, 'Release')!
    archiveBoard(db, updated.id, updated.revision)
    const other = waitingRow(db, 'elsewhere')
    annotateBoardRow(db, other.id, 'Do not wake this project')
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    db.close()
  })
})

describe('hook: watch', () => {
  const fast = { AGENT_INBOX_WATCH_SECS: '4', AGENT_INBOX_WATCH_POLL_MS: '20' }

  it('exits 2 with the nudge on stderr the moment a reply lands', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const id = insertItem(db, { project: PROJECT, stream: 'main', agent: 'claude-code', kind: 'question', title: 'which?' })
    const running = runHook(['watch'], ev(), env)
    setTimeout(() => replyItem(openDb(dbPath), id, 'the second one'), 100)
    const res = await running
    expect(res.exitCode).toBe(2)
    expect(res.stdout).toBe('') // stdout stays clean; stderr carries the payload
    expect(res.stderr).toMatch(/pending/)
  })

  it('#580: an answer that lands after the fast half still wakes it, on the slow poll', async () => {
    const { env, dbPath } = freshEnv({ ...fast, AGENT_INBOX_WATCH_SLOW_AFTER_SECS: '0.1', AGENT_INBOX_WATCH_SLOW_POLL_MS: '150' })
    const db = openDb(dbPath)
    const id = insertItem(db, { project: PROJECT, stream: 'main', agent: 'claude-code', kind: 'question', title: 'later?' })
    const started = Date.now()
    const running = runHook(['watch'], ev(), env)
    setTimeout(() => replyItem(openDb(dbPath), id, 'much later'), 600)
    const res = await running
    expect(res).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringMatching(/pending/) })
    expect(Date.now() - started).toBeGreaterThanOrEqual(600)
    db.close()
  })

  it('#580: refreshes its lease while it waits, and only its own', async () => {
    const { env, dbPath } = freshEnv({ ...fast, AGENT_INBOX_WATCH_REFRESH_MS: '50' })
    const db = openDb(dbPath)
    const id = insertItem(db, { project: PROJECT, stream: 'main', agent: 'claude-code', kind: 'question', title: 'refresh?' })
    const claimedAt = (): string[] => (db.prepare(`SELECT claimed_at FROM hook_watch_claims`).all() as Array<{ claimed_at: string }>).map((r) => r.claimed_at)
    const running = runHook(['watch'], ev(), env)
    await sleep(150)
    const first = claimedAt()
    expect(first).toHaveLength(1)
    await sleep(300)
    const later = claimedAt()
    expect(later).toHaveLength(1)
    expect(Date.parse(later[0]!)).toBeGreaterThan(Date.parse(first[0]!))
    replyItem(db, id, 'done')
    expect((await running).exitCode).toBe(2)
    // a token that does not hold the key changes nothing
    claimHookWatch(db, 'host:1', 'mine')
    const before = claimedAt()
    expect(refreshHookWatch(db, 'host:1', 'not-mine')).toBe(false)
    expect(claimedAt()).toEqual(before)
    expect(refreshHookWatch(db, 'host:1', 'mine')).toBe(true)
    db.close()
  })

  it.each(['annotation', 'handled'] as const)('wakes for a board-only %s response', async (response) => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const row = waitingRow(db)
    const running = runHook(['watch'], ev(), env)
    const timer = setTimeout(() => {
      if (response === 'annotation') annotateBoardRow(db, row.id, 'Continue')
      else markRowHandled(db, row.id)
    }, 50)
    const result = await running
    clearTimeout(timer)
    expect(result).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringMatching(/pending/) })
    const current = getBoard(db, PROJECT, 'Release')!.rows[0]!
    expect(current.annotation_seen_at).toBeNull()
    expect(current.handled_seen_at).toBeNull()
    db.close()
  })

  it('checks answers already waiting before deciding whether to arm', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const row = waitingRow(db)
    annotateBoardRow(db, row.id, 'Continue')
    expect(await runHook(['watch'], ev(), env)).toMatchObject({ stdout: '', exitCode: 2 })
    db.close()
  })

  it('does not turn an unread response into repeated Stop continuation wakes', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const row = waitingRow(db)
    annotateBoardRow(db, row.id, 'Continue')
    const question = insertItem(db, { project: PROJECT, stream: '', agent: 'claude-code', kind: 'question', title: 'Proceed?' })
    replyItem(db, question, 'Yes')
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await runHook(['watch'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    }
    db.close()
  })

  it('a Stop continuation can still wait for a future response without repeating the old one', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const old = insertItem(db, { project: PROJECT, stream: '', agent: 'claude-code', kind: 'question', title: 'Old request' })
    replyItem(db, old, 'Already waiting')
    const row = waitingRow(db)
    const running = runHook(['watch'], ev({ stop_hook_active: true }), env)
    await armed(dbPath)
    markRowHandled(db, row.id)
    const result = await running
    expect(result.exitCode).toBe(2)
    db.close()
  })

  it('does not let a replacement action bypass the armed row version', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const row = waitingRow(db)
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    const board = getBoard(db, PROJECT, 'Release')!
    advanceBoardRow(db, {
      project: board.project, title: board.title, label: row.label,
      expectedBoardVersion: board.revision, expectedRevision: row.revision,
      note: 'A later request.', next_step: 'Upload the next build.', action_owner: 'task', impact: 'Next release.',
    })
    annotateBoardRow(db, row.id, 'Answer to the later request')
    const result = await running
    expect(result).toEqual({ stdout: '' })
    db.close()
  })

  it('an armed board watch still wakes if another session stamps delivery first', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const row = waitingRow(db)
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    annotateBoardRow(db, row.id, 'Continue')
    const answered = getBoard(db, PROJECT, 'Release')!.rows[0]!
    markAnnotationDelivered(db, row.id, answered.annotated_at, 'sibling')
    const result = await running
    expect(result.exitCode).toBe(2)
    db.close()
  })

  it('stands down when its only blocked board is archived', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    waitingRow(db)
    const running = runHook(['watch'], ev(), env)
    const timer = setTimeout(() => {
      const board = getBoard(db, PROJECT, 'Release')!
      archiveBoard(db, board.id, board.revision)
    }, 50)
    expect(await running).toEqual({ stdout: '' })
    clearTimeout(timer)
    db.close()
  })

  it('exits 0 immediately when the project has no unanswered question', async () => {
    const { env, dbPath } = freshEnv(fast)
    insertItem(openDb(dbPath), { project: PROJECT, stream: '', agent: 'claude-code', kind: 'note', title: 'fyi' })
    const started = Date.now()
    expect(await runHook(['watch'], ev(), env)).toEqual({ stdout: '' })
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('stands down when the last open question is resolved out from under it', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const id = insertItem(db, { project: PROJECT, stream: '', agent: 'claude-code', kind: 'question', title: 'which?' })
    const running = runHook(['watch'], ev(), env)
    setTimeout(() => resolveItem(openDb(dbPath), id), 100)
    expect(await running).toEqual({ stdout: '' })
  })

  // #253: the newest Stop's watcher replaces the session's older one instead of
  // standing down beside it. The older one keeps its own (older) set, so only the
  // newer watcher can know about a question raised in between.
  it('a second watcher for the same host session takes over: the first exits quietly at its next poll', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    question(db, PROJECT, 'which?')
    const first = runHook(['watch'], ev(), env)
    let firstDone = 0
    void first.then(() => { firstDone = Date.now() })
    await armed(dbPath)
    const later = question(db, PROJECT, 'raised after the first watcher armed')
    const second = runHook(['watch'], ev(), env)
    // the first leaves long before its own 4s window runs out, and before any answer
    const deadline = Date.now() + 1500
    while (!firstDone && Date.now() < deadline) await sleep(10)
    expect(firstDone).toBeGreaterThan(0)
    replyItem(db, later, 'go')
    expect(await first).toEqual({ stdout: '' })
    expect(await second).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringMatching(/pending/) })
    db.close()
  })

  it('another host session in the same project retains its own wake source', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const row = waitingRow(db)
    const first = runHook(['watch'], ev({ session_id: 'S1' }), env)
    const second = runHook(['watch'], ev({ session_id: 'S2' }), env)
    const timer = setTimeout(() => markRowHandled(db, row.id), 50)
    const results = await Promise.all([first, second])
    clearTimeout(timer)
    expect(results.map((result) => result.exitCode)).toEqual([2, 2])
    db.close()
  })

  it('keeps its lease in the hub and drops it on exit, never a lock file in TMPDIR where the legacy shell watcher lives', async () => {
    const { env, dbPath } = freshEnv(fast)
    question(openDb(dbPath), PROJECT, 'which?')
    const running = runHook(['watch'], ev(), env)
    await sleep(100)
    expect(leases(dbPath)).toEqual([{ claim_key: `session:S1:${PROJECT}` }])
    const stateDir = join(dirname(dbPath), 'hook-state')
    expect(existsSync(stateDir) ? readdirSync(stateDir).filter((name) => name.endsWith('.lock')) : []).toEqual([])
    await running
    expect(leases(dbPath)).toEqual([])
  })
})

// ── #253: the projects this Claude Code session uses, and one watcher at a time ──

describe("hook: the session's own projects and the newest watcher (#253)", () => {
  const fast = { AGENT_INBOX_WATCH_SECS: '4', AGENT_INBOX_WATCH_POLL_MS: '20' }
  // a whole watch window in about a second, for the "never wakes" cases
  const brief = { AGENT_INBOX_WATCH_SECS: '1', AGENT_INBOX_WATCH_POLL_MS: '20' }

  it('wakes for an answer in a project the session registered, not only the cwd project', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', 'homelab')
    const id = question(db, 'homelab', 'Which pool?', 'mcp-1')
    const running = runHook(['watch'], ev(), env)
    const timer = setTimeout(() => replyItem(db, id, 'tank'), 100)
    const result = await running
    clearTimeout(timer)
    expect(result).toMatchObject({ stdout: '', exitCode: 2 })
    expect(result.stderr).toContain('1 response(s) in project homelab')
    expect(result.stderr).toContain('pending({project:"homelab"})')
    db.close()
  })

  it('wakes for a blocked row in a project the session registered', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', 'homelab')
    const row = waitingRow(db, 'homelab')
    const running = runHook(['watch'], ev(), env)
    const timer = setTimeout(() => annotateBoardRow(db, row.id, 'Use tank'), 100)
    const result = await running
    clearTimeout(timer)
    expect(result).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining('project homelab') })
    expect(JSON.parse((await runHook(['stop'], ev(), env)).stdout).reason).toContain('project homelab')
    db.close()
  })

  it('wakes for a question the session flags after the watcher armed, even with nothing waiting at the Stop', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    const id = question(db, PROJECT, 'Raised by a background subagent', 'mcp-1')
    await sleep(60) // a poll or two sees it unanswered first
    replyItem(db, id, 'yes')
    expect(await running).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining(`project ${PROJECT}`) })
    db.close()
  })

  it("wakes for the session's later question in a project it registered after the Stop", async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    question(db, PROJECT, 'Waiting when the turn ended', 'someone-else')
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    linkServer(db, 'mcp-1', 'homelab')
    replyItem(db, question(db, 'homelab', 'Raised and answered between two polls', 'mcp-1'), 'yes')
    expect(await running).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining('project homelab') })
    db.close()
  })

  // Delivery is not acknowledgement: a sibling's pickup must not take this
  // session's wake for a question it raised after the Stop.
  it("still wakes for the session's later question when another reader picked the answer up first", async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    const id = question(db, PROJECT, 'Raised by a background subagent', 'mcp-1')
    replyItem(db, id, 'yes')
    const answered = listItems(db).find((item) => item.id === id)!
    expect(markReplySeen(db, id, answered.replied_at, answered.response_revision, 'sibling')).toBe(true)
    expect(await running).toMatchObject({ stdout: '', exitCode: 2 })
    db.close()
  })

  it("never wakes for another session's question raised after the watcher armed", async () => {
    const { env, dbPath } = freshEnv(brief)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    replyItem(db, question(db, PROJECT, 'Not ours', 'mcp-other'), 'no')
    expect(await running).toEqual({ stdout: '' })
    db.close()
  })

  it('a new Stop in the same Claude Code process takes over, even under a new session id (/clear)', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const first = runHook(['watch'], ev({ session_id: 'before-clear' }), env)
    await armed(dbPath)
    const second = runHook(['watch'], ev({ session_id: 'after-clear' }), env)
    expect(await Promise.race([first, sleep(1500).then(() => 'still running')])).toEqual({ stdout: '' })
    expect(leases(dbPath)).toEqual([{ claim_key: `host:${process.ppid}` }])
    replyItem(db, question(db, PROJECT, 'After the clear', 'mcp-1'), 'yes')
    expect(await second).toMatchObject({ stdout: '', exitCode: 2 })
    db.close()
  })

  // Review of #256 (should-fix): a watcher that wakes at once must not take
  // the older watcher's lease, or what only that one waits on goes unwatched.
  it('an immediate wake leaves the older watcher watching its own requests', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const q = question(db, PROJECT, 'Asked before the turn ended')
    const first = runHook(['watch'], ev(), env) // Stop N-1: waits on q
    await armed(dbPath)
    // turn N: a response the first watcher does not wait on
    const r = question(db, PROJECT, 'Raised after the first watcher armed', 'someone-else')
    replyItem(db, r, 'done')
    // Stop N: stop blocks, and that Stop's watcher wakes at once
    expect(JSON.parse((await runHook(['stop'], ev(), env)).stdout)).toMatchObject({ decision: 'block' })
    expect(await runHook(['watch'], ev(), env)).toMatchObject({ stdout: '', exitCode: 2 })
    // the agent reads r; the human answers q later in the continuation
    const read = listItems(db).find((item) => item.id === r)!
    expect(markReplySeen(db, r, read.replied_at, read.response_revision)).toBe(true)
    await sleep(100) // several of the first watcher's polls
    replyItem(db, q, 'yes')
    // Stop N+1 is a continuation: neither of its hooks wakes for q, so the first watcher must
    expect(await runHook(['stop'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    expect(await runHook(['watch'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    expect(await first).toMatchObject({ stdout: '', exitCode: 2 })
    db.close()
  })

  // The narrower window: an answer that lands between an older watcher's polls
  // is in a newer watcher's answered-at-arming set, so the older one looks once
  // more at its own requests before it leaves.
  it('a watcher that is taken over still wakes for its own request answered since its last poll', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const q = question(db, PROJECT, 'Waited on by the first watcher')
    const q2 = question(db, PROJECT, 'Keeps the continuation watcher armed')
    const first = runHook(['watch'], ev(), env)
    await armed(dbPath)
    // both before the first watcher's next poll (runHook arms synchronously)
    replyItem(db, q, 'yes')
    const second = runHook(['watch'], ev({ stop_hook_active: true }), env)
    expect(await first).toMatchObject({ stdout: '', exitCode: 2 })
    replyItem(db, q2, 'yes')
    expect(await second).toMatchObject({ stdout: '', exitCode: 2 })
    db.close()
  })

  // Review of #256 (nit): unlinked, the lease stays per harness session AND cwd
  // project, as main's lock was, so moving to another repository never drops
  // the watch on the first one.
  it("without a link, the session's watcher for another repository never replaces this one's", async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    const here = question(db, PROJECT, 'Asked in this repository')
    const elsewhere = join(scratchDir('hook-cwd-'), 'otherrepo')
    mkdirSync(elsewhere)
    const there = question(db, 'otherrepo', 'Asked in the other repository')
    const first = runHook(['watch'], ev(), env)
    const second = runHook(['watch'], ev({ cwd: elsewhere }), env)
    expect(leases(dbPath).map((lease) => lease.claim_key).sort()).toEqual([`session:S1:${PROJECT}`, 'session:S1:otherrepo'])
    await sleep(100) // several polls of each
    replyItem(db, here, 'yes')
    expect(await first).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining(`project ${PROJECT}`) })
    replyItem(db, there, 'yes')
    expect(await second).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining('project otherrepo') })
    db.close()
  })

  it('an answer already waiting in a registered project nudges at once, and the loop guards still hold', async () => {
    const { env, dbPath } = freshEnv(brief)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', 'homelab')
    replyItem(db, question(db, 'homelab', 'Which pool?', 'mcp-1'), 'tank')
    expect(await runHook(['watch'], ev(), env)).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining('project homelab') })
    // a Stop continuation never re-wakes for the response that was already waiting
    expect(await runHook(['watch'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    const stop = JSON.parse((await runHook(['stop'], ev(), env)).stdout)
    expect(stop).toMatchObject({ decision: 'block', reason: expect.stringContaining('project homelab') })
    expect(await runHook(['stop'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    db.close()
  })

  it.each(['prompt-submit', 'session-start'] as const)('%s counts responses in every project the session uses', async (sub) => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', 'homelab')
    replyItem(db, question(db, 'homelab', 'Which pool?', 'mcp-1'), 'tank')
    replyItem(db, question(db, PROJECT, 'Which branch?'), 'main')
    const stdout = (await runHook([sub], ev(), env)).stdout
    const out = sub === 'prompt-submit' ? JSON.parse(stdout).hookSpecificOutput.additionalContext as string : stdout
    expect(out).toContain('2 response(s)')
    expect(out).toContain(`1 in project ${PROJECT}`)
    expect(out).toContain('1 in project homelab')
    expect(out).toContain('pending({project:"homelab"})')
    db.close()
  })

  it("follows the projects of the session's own open questions after it registers elsewhere", async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', 'homelab')
    const earlier = question(db, 'footage', 'Asked before the session moved to homelab', 'mcp-1')
    replyItem(db, earlier, 'keep the originals')
    expect(JSON.parse((await runHook(['stop'], ev(), env)).stdout).reason).toContain('project footage')
    db.close()
  })

  describe('without a live link to this session’s server, it watches exactly as before', () => {
    // each presence row below is one the hook must not trust
    const unlinked: Array<[string, (db: ReturnType<typeof openDb>) => void]> = [
      ['an older server that records no host', (db) => upsertActivity(db, { session: 'old-1', project: 'homelab', stream: '', agent: 'claude-code', doing: 'open', idle: true, claim: false })],
      ['a server of another Claude Code process', (db) => linkServer(db, 'mcp-2', 'homelab', { host_pid: process.ppid + 100_000 })],
      ['a server that has exited', (db) => {
        linkServer(db, 'mcp-3', 'homelab')
        endActivity(db, 'mcp-3')
      }],
      ['a server whose process is gone', (db) => linkServer(db, 'mcp-4', 'homelab', { server_pid: spawnSync(process.execPath, ['-e', '']).pid })],
    ]

    it.each(unlinked)('ignores %s: only the cwd project counts', async (_, presence) => {
      const { env, dbPath } = freshEnv(fast)
      const db = openDb(dbPath)
      presence(db)
      replyItem(db, question(db, 'homelab', 'Which pool?', 'mcp-1'), 'tank')
      const started = Date.now()
      // nothing unanswered in the cwd project: the watcher stands down at once
      expect(await runHook(['watch'], ev(), env)).toEqual({ stdout: '' })
      expect(Date.now() - started).toBeLessThan(3000)
      expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
      expect(await runHook(['prompt-submit'], ev(), env)).toEqual({ stdout: '' })
      db.close()
    })

    it('ignores a presence row that stopped refreshing over 15 minutes ago', async () => {
      const { env, dbPath } = freshEnv()
      const db = openDb(dbPath)
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        linkServer(db, 'mcp-1', 'homelab')
        replyItem(db, question(db, 'homelab', 'Which pool?', 'mcp-1'), 'tank')
        vi.setSystemTime(Date.now() + 16 * 60_000)
        expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
      } finally {
        vi.useRealTimers()
      }
      db.close()
    })

    it('keeps the fixed set: a question raised after arming, by anyone, does not wake it', async () => {
      const { env, dbPath } = freshEnv(brief)
      const db = openDb(dbPath)
      question(db, PROJECT, 'Waiting when the turn ended')
      const running = runHook(['watch'], ev(), env)
      await armed(dbPath)
      replyItem(db, question(db, PROJECT, 'Raised later', 'mcp-1'), 'yes')
      expect(await running).toEqual({ stdout: '' })
      db.close()
    })
  })
})

// Issue #411: the human's messages to this Claude Code session's own servers.
// Counted while open, never by delivery; `stop` blocks once per message,
// `watch` wakes only for one that arrives after it armed, and the reminders
// ride on the existing shapes.
describe('hook: session messages (#411)', () => {
  const fast = { AGENT_INBOX_WATCH_SECS: '4', AGENT_INBOX_WATCH_POLL_MS: '20' }
  const brief = { AGENT_INBOX_WATCH_SECS: '1', AGENT_INBOX_WATCH_POLL_MS: '20' }

  it('watch wakes with exit 2 for a message sent to its own server after it armed, and marks its lease', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    expect(leaseTokens(dbPath)).toEqual([{ claim_key: `host:${process.ppid}`, token: expect.stringMatching(/^m1:\d+-/) }])
    const id = message(db, 'mcp-1')
    // a sibling reader's pickup does not hide it: it is counted while open
    markMessageDelivered(db, id, 'mcp-1', 'a-subagent')
    const result = await running
    expect(result).toMatchObject({ stdout: '', exitCode: 2 })
    expect(result.stderr).toContain('the human sent this session 1 message(s)')
    expect(result.stderr).toContain('ack_message')
    expect(result.stderr).not.toContain('Also run the DOM tests.')
    db.close()
  })

  it('watch never wakes for a message to another session, or one already open when it armed', async () => {
    const { env, dbPath } = freshEnv(brief)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    linkServer(db, 'mcp-other', PROJECT, { host_pid: process.ppid + 100_000 })
    message(db, 'mcp-1', 'Open before the Stop: stop’s to nudge')
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    message(db, 'mcp-other')
    expect(await running).toEqual({ stdout: '' })
    db.close()
  })

  it('watch still wakes after its server restarts under the same Claude Code process', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    endActivity(db, 'mcp-1')
    linkServer(db, 'mcp-2', PROJECT)
    message(db, 'mcp-2')
    expect(await running).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining('1 message(s)') })
    db.close()
  })

  it('stop blocks once per message, never on stop_hook_active, and not again after a notification or /clear', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const first = message(db, 'mcp-1')
    // the continuation guard records nothing, so the next ordinary Stop still blocks
    expect(await runHook(['stop'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    const blocked = JSON.parse((await runHook(['stop'], ev(), env)).stdout)
    expect(blocked).toEqual({ decision: 'block', reason: expect.stringContaining('the human sent this session 1 message(s)') })
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    // a notification hook rewrites the session marker; the nudged ids live elsewhere
    await backstop(env)
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    // /clear gives the harness a new session id; the Claude Code process is the same
    expect(await runHook(['stop'], ev({ session_id: 'after-clear' }), env)).toEqual({ stdout: '' })
    // a new message blocks once more, counting only itself
    message(db, 'mcp-1', 'And then open the PR.')
    expect(JSON.parse((await runHook(['stop'], ev(), env)).stdout).reason).toContain('1 message(s)')
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    ackMessage(db, { id: first, session: 'mcp-1', outcome: 'Done.' })
    db.close()
  })

  it('prompt-submit and session-start remind about every open message in their existing shapes', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const id = message(db, 'mcp-1')
    message(db, 'mcp-1', 'Second.')
    for (const _ of [1, 2]) {
      const prompt = JSON.parse((await runHook(['prompt-submit'], ev(), env)).stdout)
      expect(Object.keys(prompt).sort()).toEqual(['hookSpecificOutput', 'suppressOutput'])
      expect(prompt.hookSpecificOutput).toEqual({ hookEventName: 'UserPromptSubmit', additionalContext: expect.stringContaining('2 message(s)') })
      const start = await runHook(['session-start'], ev(), env)
      expect(start.stdout).toMatch(/2 message\(s\).*\n$/)
      expect(start.stdout.split('\n')).toHaveLength(2)
    }
    ackMessage(db, { id, session: 'mcp-1', outcome: 'Done.' })
    expect(JSON.parse((await runHook(['prompt-submit'], ev(), env)).stdout).hookSpecificOutput.additionalContext).toContain('1 message(s)')
    db.close()
  })

  it('an unlinked hook ignores messages: it cannot know its servers', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-elsewhere', PROJECT, { host_pid: process.ppid + 100_000 })
    message(db, 'mcp-elsewhere')
    for (const sub of ['stop', 'prompt-submit', 'session-start']) expect(await runHook([sub], ev(), env), sub).toEqual({ stdout: '' })
    db.close()
  })

  it('names responses and messages in one nudge, and keeps the response wording without messages', () => {
    expect(nudgeText([['homelab', 1]], 0)).toBe(nudgeText([['homelab', 1]]))
    const both = nudgeText([['homelab', 1]], 2)
    expect(both).toContain('1 response(s) in project homelab')
    expect(both).toContain('2 message(s)')
    expect(nudgeText([], 1)).toMatch(/^agent-inbox: the human sent this session 1 message\(s\)/)
  })
})

describe('hook: real spawn round-trip', () => {
  // mirrors test/mcp.integration.test.ts — a real child process, real stdin,
  // real exit status. Needs Node 24 active (see CLAUDE.md).
  function run(args: string[], stdin: string, env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
    return new Promise((resolve) => {
      const child = spawn('npx', ['tsx', 'src/hook-cli.ts', ...args], { env: { ...process.env, ...env } })
      let out = ''; let err = ''
      child.stdout.on('data', (d) => { out += String(d) })
      child.stderr.on('data', (d) => { err += String(d) })
      child.on('close', (code) => resolve({ code, out, err }))
      child.stdin.end(stdin)
    })
  }

  it('an unknown subcommand, and every Copilot host-* one, prints nothing and exits 0 (#466 PR 3)', async () => {
    const { env } = freshEnv()
    for (const sub of ['host-later', 'host-turn', 'host-error']) {
      expect(await run([sub], JSON.stringify({ sessionId: 'c', cwd: PROJECT_DIR, recoverable: false }), env)).toEqual({ code: 0, out: '', err: '' })
    }
  })

  it('the notification hook prints nothing, exits 0, and its detached committer lands the row', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOK_GRACE_MS: '150' })
    const res = await run(['notification'], ev(), env)
    expect(res.code).toBe(0)
    expect(res.out).toBe('') // the Notification channel stays byte-clean
    const db = openDb(dbPath)
    const deadline = Date.now() + 9000
    while (listItems(db).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
    expect(listItems(db).map((i) => i.agent)).toEqual(['hook'])
  })

  it('the watch child exits with status 2 — the code that wakes the model', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_WATCH_SECS: '8', AGENT_INBOX_WATCH_POLL_MS: '50' })
    const db = openDb(dbPath)
    const id = insertItem(db, { project: PROJECT, stream: '', agent: 'claude-code', kind: 'question', title: 'which?' })
    const running = run(['watch'], ev(), env)
    const deadline = Date.now() + 9000
    while (leases(dbPath).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    const armed = leases(dbPath).length === 1
    replyItem(db, id, 'the second one')
    const res = await running
    db.close()
    expect(armed).toBe(true)
    expect(res.code).toBe(2)
    expect(res.err).toMatch(/pending/)
    expect(res.out).toBe('')
  })

  // #253, end to end: this test process plays Claude Code. It starts the MCP
  // server and the hook directly, as Claude Code starts a stdio server and an
  // exec-form hook, so both see it as their parent, and that shared parent is
  // the only link between them.
  it('a hook finds the project its sibling MCP server registered, through their shared parent', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_WATCH_SECS: '20', AGENT_INBOX_WATCH_POLL_MS: '50' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', TSX_LOADER, join(REPO, 'src', 'mcp-server.ts')],
      env: { ...process.env, ...env } as Record<string, string>,
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    try {
      await client.callTool({ name: 'register', arguments: { project: 'homelab' } })
      const flagged = await client.callTool({ name: 'flag', arguments: {
        kind: 'question', title: 'Which pool?', detail: 'The footage pipeline needs a pool.',
        next_step: 'Choose the pool.', action_owner: 'task', impact: 'Unblocks the copy.',
      } })
      const { id } = JSON.parse((flagged.content as Array<{ text: string }>)[0]!.text) as { id: string }
      const watcher = spawn(process.execPath, ['--import', TSX_LOADER, join(REPO, 'src', 'hook-cli.ts'), 'watch'], {
        env: { ...process.env, ...env }, cwd: REPO,
      })
      let err = ''
      watcher.stderr.on('data', (d) => { err += String(d) })
      const exited = new Promise<number | null>((resolve) => watcher.on('close', resolve))
      watcher.stdin.end(ev())
      const deadline = Date.now() + 10_000
      while (leases(dbPath).length === 0 && Date.now() < deadline) await sleep(50)
      expect(leases(dbPath)).toEqual([{ claim_key: `host:${process.pid}` }])
      const db = openDb(dbPath)
      replyItem(db, id, 'tank')
      db.close()
      expect(await exited).toBe(2)
      expect(err).toContain('project homelab')
    } finally {
      await client.close()
    }
  })

  // #580: an older settings.json still kills the day-long watcher at 1800 s; a
  // killed watcher gives its lease back, so the Agents view shows no stale wake.
  it('a watcher stopped by a signal releases its lease and exits 0', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_WATCH_SECS: '20', AGENT_INBOX_WATCH_POLL_MS: '50' })
    question(openDb(dbPath), PROJECT, 'which?')
    const watcher = spawn(process.execPath, ['--import', TSX_LOADER, join(REPO, 'src', 'hook-cli.ts'), 'watch'], { env: { ...process.env, ...env }, cwd: REPO })
    const exited = new Promise<number | null>((resolve) => watcher.on('close', resolve))
    watcher.stdin.end(ev())
    const deadline = Date.now() + 10_000
    while (leases(dbPath).length === 0 && Date.now() < deadline) await sleep(50)
    expect(leases(dbPath)).toHaveLength(1)
    watcher.kill('SIGTERM')
    expect(await exited).toBe(0)
    expect(leases(dbPath)).toEqual([])
  })

  // When Claude Code exits, nothing is left to wake: the watcher stops at its
  // next poll rather than polling out its whole window as an orphan.
  it('the watcher exits once the process that started it is gone', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_WATCH_SECS: '20', AGENT_INBOX_WATCH_POLL_MS: '50' })
    question(openDb(dbPath), PROJECT, 'which?')
    // a stand-in for Claude Code: it starts the hook, reports its pid, and exits when told to
    const host = [
      `const { spawn } = require('node:child_process')`,
      `const child = spawn(process.execPath, ['--import', ${JSON.stringify(TSX_LOADER)}, ${JSON.stringify(join(REPO, 'src', 'hook-cli.ts'))}, 'watch'], { stdio: ['pipe', 'ignore', 'ignore'] })`,
      `child.stdin.end(${JSON.stringify(ev())})`,
      `process.stdout.write(child.pid + '\\n')`,
      `process.stdin.on('data', () => {}).on('end', () => process.exit(0))`,
    ].join('\n')
    const fake = spawn(process.execPath, ['-e', host], { env: { ...process.env, ...env }, cwd: REPO, stdio: ['pipe', 'pipe', 'ignore'] })
    const gone = new Promise<void>((resolve) => fake.on('close', () => resolve()))
    const pid = await new Promise<number>((resolve) => {
      let out = ''
      fake.stdout.on('data', (d) => {
        out += String(d)
        if (out.includes('\n')) resolve(Number(out.trim()))
      })
    })
    const alive = (): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
    try {
      let deadline = Date.now() + 10_000
      while (leases(dbPath).length === 0 && Date.now() < deadline) await sleep(50)
      expect(leases(dbPath)).toHaveLength(1)
      fake.stdin.end()
      await gone
      deadline = Date.now() + 3000
      while (alive() && Date.now() < deadline) await sleep(50)
      expect(alive()).toBe(false)
      expect(leases(dbPath)).toEqual([])
    } finally {
      if (alive()) process.kill(pid, 'SIGKILL')
    }
  })

  it('a board-only answer wakes the real hook child and remains available to pending', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_WATCH_SECS: '2', AGENT_INBOX_WATCH_POLL_MS: '20' })
    const db = openDb(dbPath)
    const row = waitingRow(db)
    markRowHandled(db, row.id)
    const result = await run(['watch'], ev(), env)
    expect(result).toMatchObject({ code: 2, out: '', err: expect.stringMatching(/pending/) })
    expect(getBoard(db, PROJECT, 'Release')!.rows[0]!.handled_seen_at).toBeNull()
    db.close()
  })

  it('selftest exits 0 against a usable db and non-zero against a broken one', async () => {
    const { env } = freshEnv()
    expect((await run(['selftest'], '', env)).code).toBe(0)
    const broken = join(scratchDir('hook-broken-'), 'inbox.db')
    writeFileSync(broken, 'not a database')
    const bad = await run(['selftest'], '', { AGENT_INBOX_DB: broken })
    expect(bad.code).not.toBe(0)
    expect(bad.err).toMatch(/selftest FAILED/)
  })

  it('the shell wrapper stays silent when dist/ is unbuilt', async () => {
    const wrapper = join(REPO, 'hooks', 'agent-inbox-hook.sh')
    const src = readFileSync(wrapper, 'utf8')
    // the redirect that would delete the exit-2 payload the model is woken with
    expect(src).not.toMatch(/2>>/)
    // the hook is invoked with BOTH streams intact
    expect(src).toMatch(/^"\$NODE" "\$ENTRY" "\$@"$/m)
    const res = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn('bash', [wrapper, 'notification'], { env: { ...process.env, AGENT_INBOX_HOOKS: '0' } })
      let out = ''
      child.stdout.on('data', (d) => { out += String(d) })
      child.on('close', (code) => resolve({ code, out }))
      child.stdin.end('{}')
    })
    expect(res.code).toBe(0)
    expect(res.out).toBe('')
  })
})

describe('hook: the shell wrapper', () => {
  // A throwaway checkout-shaped tree so the wrapper can be driven end to end:
  // its own bytes at hooks/, a dist/hook-cli.js whose exit status we choose, and
  // a HOME with no ~/.local/share/fnm so the v24 glob deterministically misses.
  function tree(cli: string): { script: string; root: string; bin: string } {
    const root = scratchDir('hook-wrap-')
    for (const d of ['hooks', 'dist', 'bin']) mkdirSync(join(root, d))
    const script = join(root, 'hooks', 'agent-inbox-hook.sh')
    writeFileSync(script, readFileSync(join(REPO, 'hooks', 'agent-inbox-hook.sh'), 'utf8'))
    writeFileSync(join(root, 'dist', 'hook-cli.js'), cli)
    writeFileSync(join(root, '.node-version'), '24\n')
    return { script, root, bin: join(root, 'bin') }
  }

  function sh(dir: string, name: string, body: string): string {
    const p = join(dir, name)
    writeFileSync(p, `#!/bin/sh\n${body}\n`)
    chmodSync(p, 0o755)
    return p
  }

  function run(script: string, args: string[], env: NodeJS.ProcessEnv): { code: number | null; out: string; err: string } {
    const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', input: '{}', env })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }

  it('refuses a `node` on PATH that has no execute bit, instead of running it', () => {
    const { script, root, bin } = tree('process.exit(7)\n')
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 7\n')
    chmodSync(join(bin, 'node'), 0o644) // the exec bit is the only thing missing

    // The hazard itself, pinned first: bash's `command -v` reports the first
    // PATH entry matching BY NAME and does not check X_OK, so a `-n`-only guard
    // waves this straight through to `"$NODE" "$ENTRY"` → Permission denied, 126.
    const probe = spawnSync('/bin/bash', ['-c', 'command -v node'], { encoding: 'utf8', env: { PATH: bin } })
    expect(probe.stdout.trim()).toBe(join(bin, 'node'))

    const r = run(script, ['prompt-submit'], { HOME: root, PATH: `${bin}:/usr/bin:/bin` })
    expect(r.code).toBe(0)
    expect(r.err).toBe('') // no "Permission denied" in the human's transcript
    expect(r.out).toBe('')
  })

  // Verified against the hooks reference's "Exit code 2 behavior per event"
  // table: 2 is the only status with session-affecting semantics — Stop "blocks,
  // prevents Claude from stopping" (what `watch` is for), UserPromptSubmit
  // "blocks prompt processing and erases the prompt" (what must never happen).
  // Every other non-zero status earns a "<hook name> hook error" transcript
  // notice. So only deliberate statuses are forwarded.
  const POLICY: Array<[string, number, number]> = [
    ['watch', 2, 2],           // #21's async half: swallowing this is a silent no-op
    ['watch', 1, 0],           // a crashed watcher is not a wake-up
    ['watch', 126, 0],
    ['prompt-submit', 2, 0],   // forwarding this would ERASE the human's prompt
    ['stop', 2, 0],            // only watch may block a Stop
    ['stop', 126, 0],          // a broken Node path is not a hook error notice
    ['session-start', 137, 0], // nor is an OOM kill
    ['session-end', 1, 0],
    ['notification', 1, 0],
    ['selftest', 1, 1],        // not a hook event: the installer checks this status
    ['selftest', 0, 0],
  ]
  it.each(POLICY)('%s whose child exits %i makes the wrapper exit %i', (sub, child, want) => {
    const { script, root } = tree(`process.exit(${child})\n`)
    const r = run(script, [sub], { HOME: root, PATH: '/usr/bin:/bin', AGENT_INBOX_NODE: process.execPath })
    expect(r.code).toBe(want)
  })

  it('resolves Node through the fnm invocation that exists — `fnm which` is a dead branch', () => {
    const { script, root, bin } = tree('process.stdout.write("REAL-CLI\\n")\n')
    const pinned = join(root, 'pinned')
    mkdirSync(pinned)
    sh(pinned, 'node', 'echo FNM-PINNED-NODE')
    // stands in for the installed fnm (1.39): `which` is unrecognised, while
    // `exec --using=<v> -- <cmd>` runs <cmd> with that version's bin on PATH
    sh(bin, 'fnm', [
      'if [ "$1" = exec ]; then',
      '  shift',
      '  case "$1" in --using=*) shift ;; esac',
      '  case "$1" in --) shift ;; esac',
      '  PATH="$FNM_PINNED_BIN:$PATH"; export PATH; exec "$@"',
      'fi',
      "echo \"error: unrecognized subcommand '$1'\" >&2",
      'exit 2',
    ].join('\n'))

    const r = run(script, ['stop'], { HOME: root, PATH: `${bin}:/usr/bin:/bin`, FNM_PINNED_BIN: pinned })
    expect(r.code).toBe(0)
    // `fnm which` would have yielded nothing, fallen past the (empty) v24 glob
    // to a `command -v node` that finds no node at all, and printed nothing
    expect(r.out.trim()).toBe('FNM-PINNED-NODE')
  })
})

describe('hook: installer', () => {
  const SCRIPT = join(REPO, 'scripts', 'install-hooks.sh')
  const AGENT_SCRIPT = join(REPO, 'scripts', 'install-agents.sh')
  const LOCK_HELPER = join(REPO, 'scripts', 'setup-lock.sh')

  function installer(args: string[], home: string, entry: string, extra: NodeJS.ProcessEnv = {}): { code: number | null; out: string; err: string } {
    const r = spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, AGENT_INBOX_HOOK_ENTRY: entry, ...extra },
    })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }

  function home(settings?: unknown): { dir: string; entry: string; file: string } {
    const dir = scratchDir('hook-home-')
    mkdirSync(join(dir, '.claude'), { recursive: true })
    const entry = join(dir, 'stub-cli.js')
    writeFileSync(entry, 'process.exit(0)\n') // stands in for a built, verified dist/hook-cli.js
    const file = join(dir, '.claude', 'settings.json')
    if (settings !== undefined) writeFileSync(file, JSON.stringify(settings))
    return { dir, entry, file }
  }

  async function waitForPath(path: string): Promise<void> {
    const deadline = Date.now() + 3000
    while (!existsSync(path)) {
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`)
      await new Promise((resolveWait) => setTimeout(resolveWait, 20))
    }
  }

  async function waitForGone(pid: number): Promise<void> {
    const deadline = Date.now() + 3000
    while (true) {
      try {
        process.kill(pid, 0)
      } catch {
        return
      }
      if (Date.now() >= deadline) throw new Error(`timed out waiting for pid ${pid}`)
      await new Promise((resolveWait) => setTimeout(resolveWait, 20))
    }
  }

  const withOtherHook = { model: 'x', hooks: { PreCompact: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }

  it('dry-run is the default: it prints a parseable settings block and writes nothing', () => {
    const { dir, entry, file } = home(withOtherHook)
    const before = readFileSync(file, 'utf8')
    const r = installer([], dir, entry)
    expect(r.code).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(r.err).toMatch(/dry run/i)
    expect(Object.keys(JSON.parse(r.out).hooks).sort()).toEqual(
      ['Notification', 'PostToolUse', 'PreCompact', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'],
    )
  })

  it('--apply merges alongside a pre-existing hook without dropping it, and backs the file up', () => {
    const { dir, entry, file } = home(withOtherHook)
    expect(installer(['--apply'], dir, entry).code).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    expect(s.model).toBe('x')
    expect(s.hooks.PreCompact).toHaveLength(1)
    expect(s.hooks.Notification[0].hooks[0].args).toEqual([entry, 'notification'])
    expect(s.hooks.Notification[0].matcher).toBeUndefined() // no matcher: the env var is the single gate
    expect(s.hooks.SessionStart[0].matcher).toBe('startup|resume')
    expect(s.hooks.Stop[0].hooks.map((h: { args: string[] }) => h.args[1])).toEqual(['stop', 'watch'])
    expect(s.hooks.Stop[0].hooks[1].asyncRewake).toBe(true)
    expect(s.hooks.Stop[0].hooks[1].timeout).toBe(86_400) // #580: a day, like Copilot's watchers
    expect(readdirSync(join(dir, '.claude')).some((f) => f.startsWith('settings.json.bak.'))).toBe(true)
  })

  it('#580: a reinstall over an earlier set (--force, as any checkout reinstall) rewrites its 30-minute watch to a day, keeping one set', () => {
    const { dir, entry, file } = home({})
    expect(installer(['--apply'], dir, entry).code).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    s.hooks.Stop[0].hooks[1].timeout = 1800
    writeFileSync(file, JSON.stringify(s))
    expect(installer(['--apply'], dir, entry).code).toBe(1) // unchanged: a checkout reinstall always needs --force
    expect(installer(['--apply', '--force'], dir, entry).code).toBe(0)
    const again = JSON.parse(readFileSync(file, 'utf8'))
    expect(again.hooks.Stop).toHaveLength(1)
    expect(again.hooks.Stop[0].hooks.map((h: { args: string[]; timeout: number }) => [h.args[1], h.timeout])).toEqual([['stop', 10], ['watch', 86_400]])
  })

  it('adds the async tool-activity hooks beside another tool\'s PostToolUse, never replacing it (#466)', () => {
    const theirs = { hooks: [{ type: 'command', command: 'echo hi' }] }
    const { dir, entry, file } = home({ hooks: { PostToolUse: [theirs] } })
    expect(installer(['--apply'], dir, entry).code).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    expect(s.hooks.PostToolUse[0]).toEqual(theirs)
    for (const event of ['PreToolUse', 'PostToolUse']) {
      expect(s.hooks[event].at(-1).hooks).toEqual([{ type: 'command', command: expect.any(String), args: [entry, 'activity'], timeout: 5, async: true }])
    }
    expect(installer(['--apply', '--uninstall'], dir, entry).code).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8')).hooks).toEqual({ PostToolUse: [theirs] })
  })

  it('the baked command is an absolute path, never bare node (the Node-26 hazard)', () => {
    const { dir, entry, file } = home({})
    installer(['--apply'], dir, entry)
    const cmd = JSON.parse(readFileSync(file, 'utf8')).hooks.Notification[0].hooks[0].command
    expect(cmd.startsWith('/')).toBe(true)
  })

  // The `not.toContain('fnm_multishells')` assertion used to live in the test
  // above, where it was a tautology: under `fnm exec` (how the suite runs) PATH
  // already points at node-versions/, so it held with stable_path() replaced by
  // `echo "$1"`. Here the ephemeral path is manufactured, so the assertion has
  // something to catch.
  it('normalises an EPHEMERAL fnm_multishells path to the stable installation path', () => {
    const { dir, entry, file } = home({})
    const stableBin = dirname(process.execPath)
    // the real shape: <pid>_<ts>/bin is a symlink into node-versions/, and the
    // whole tree is deleted the moment that shell exits
    const eph = join(dir, '.local', 'state', 'fnm_multishells', '4242_1780000000000')
    mkdirSync(eph, { recursive: true })
    symlinkSync(stableBin, join(eph, 'bin'))
    const ephemeralNode = join(eph, 'bin', 'node')
    expect(existsSync(ephemeralNode)).toBe(true)

    expect(installer(['--apply'], dir, entry, { AGENT_INBOX_NODE: ephemeralNode }).code).toBe(0)
    const cmd = JSON.parse(readFileSync(file, 'utf8')).hooks.Notification[0].hooks[0].command
    expect(cmd).not.toContain('fnm_multishells') // baking this breaks every hook tomorrow
    expect(cmd).toBe(join(realpathSync(stableBin), 'node'))
  })

  it('pins .node-version through the fnm invocation that exists — `fnm which` was a dead branch', () => {
    const { dir, entry, file } = home({})
    const pinned = join(dir, 'pinned')
    mkdirSync(pinned)
    // a real Node under a path of our choosing, so we can tell WHICH branch won
    writeFileSync(join(pinned, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`)
    chmodSync(join(pinned, 'node'), 0o755)
    const fakebin = join(dir, 'fakebin')
    mkdirSync(fakebin)
    writeFileSync(join(fakebin, 'fnm'), ['#!/bin/sh',
      'if [ "$1" = exec ]; then',
      '  shift',
      '  case "$1" in --using=*) shift ;; esac',
      '  case "$1" in --) shift ;; esac',
      '  PATH="$FNM_PINNED_BIN:$PATH"; export PATH; exec "$@"',
      'fi',
      "echo \"error: unrecognized subcommand '$1'\" >&2",
      'exit 2',
    ].join('\n') + '\n')
    chmodSync(join(fakebin, 'fnm'), 0o755)

    // fakebin first so `command -v fnm` finds the stand-in; the rest of PATH
    // stays intact because the installer needs jq
    const r = installer(['--apply'], dir, entry, { PATH: `${fakebin}:${process.env.PATH}`, FNM_PINNED_BIN: pinned })
    expect(r.code).toBe(0)
    const cmd = JSON.parse(readFileSync(file, 'utf8')).hooks.Notification[0].hooks[0].command
    // with `fnm which` the stand-in errors, the branch yields empty and the
    // PATH fallback bakes whatever node happens to be first — not this one
    expect(cmd).toBe(join(realpathSync(pinned), 'node'))
  })

  it('refuses a second install without --force, and does not double up with it', () => {
    const { dir, entry, file } = home({})
    installer(['--apply'], dir, entry)
    const second = installer(['--apply'], dir, entry)
    expect(second.code).not.toBe(0)
    expect(second.err).toMatch(/already installed/)
    expect(installer(['--apply', '--force'], dir, entry).code).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    expect(s.hooks.Notification).toHaveLength(1)
  })

  it('--uninstall removes only the agent-inbox entries', () => {
    const { dir, entry, file } = home(withOtherHook)
    installer(['--apply'], dir, entry)
    expect(installer(['--apply', '--uninstall'], dir, entry).code).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    expect(s.hooks).toEqual(withOtherHook.hooks)
    expect(s.model).toBe('x')
  })

  it('releases the shared lease immediately after a normal installer exit', () => {
    const { dir, entry } = home({})
    const installed = installer(['--apply', '--uninstall'], dir, entry)
    expect(installed.code, installed.err).toBe(0)

    const acquired = spawnSync(
      '/bin/bash',
      ['-c', 'source "$1"; acquire_setup_lock probe', 'lock-probe', LOCK_HELPER],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: dir },
      },
    )

    expect(acquired.status, acquired.stderr).toBe(0)
  })

  it('holds the shared domain against agent setup and releases after group SIGKILL', async () => {
    const { dir } = home({})
    const fakebin = join(dir, 'lock-holder-bin')
    const marker = join(dir, 'hook-holder.started')
    const pidFile = join(dir, 'hook-holder.pid')
    mkdirSync(fakebin)
    writeFileSync(join(fakebin, 'jq'), [
      '#!/bin/sh',
      'printf \'%s\\n\' "$$" > "$HOOK_HOLDER_PID"',
      ': > "$HOOK_HOLDER_MARKER"',
      'trap \'exit 143\' TERM INT',
      // Gives up after FAKE_WAIT_LIMIT_S (default 120 s) so an orphan exits (#286).
      'n=0; while :; do sleep 1; n=$((n + 1)); [ "$n" -lt "${FAKE_WAIT_LIMIT_S:-120}" ] || exit 124; done',
      '',
    ].join('\n'))
    chmodSync(join(fakebin, 'jq'), 0o755)
    if (process.platform !== 'darwin' || !existsSync('/usr/bin/lockf')) {
      const flock = spawnSync('/bin/sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).stdout.trim()
      if (!flock) throw new Error('hook installer lock test requires flock')
      symlinkSync(flock, join(fakebin, 'flock'))
    }
    const env = {
      ...process.env,
      HOME: dir,
      PATH: `${fakebin}:/usr/bin:/bin`,
      HOOK_HOLDER_MARKER: marker,
      HOOK_HOLDER_PID: pidFile,
    }
    const holder = spawn('/bin/bash', [SCRIPT, '--apply', '--uninstall'], {
      detached: true,
      env,
      stdio: 'ignore',
    })
    try {
      await waitForPath(marker)
      const mutatorPid = await pidIn(pidFile)

      const contender = spawnSync(
        '/bin/bash',
        [AGENT_SCRIPT, '--apply', '--target', 'copilot'],
        { encoding: 'utf8', env },
      )
      expect(contender.status).toBe(1)
      expect(contender.stderr.trim()).toBe('install-agents: another setup is already running')

      process.kill(-holder.pid!, 'SIGKILL')
      await new Promise<void>((resolveExit) => holder.once('exit', () => resolveExit()))
      await waitForGone(mutatorPid)

      const after = spawnSync(
        '/bin/bash',
        ['-c', 'source "$1"; acquire_setup_lock probe', 'lock-probe', LOCK_HELPER],
        { encoding: 'utf8', env },
      )
      expect(after.status, after.stderr).toBe(0)
    } finally {
      if (holder.exitCode === null && holder.signalCode === null) {
        try {
          process.kill(-holder.pid!, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
    }
  })

  it('--migrate retires the legacy hand-written Stop shell hooks; without it they survive', () => {
    const legacy = {
      hooks: { Stop: [{ hooks: [
        { type: 'command', command: 'bash ~/.claude/hooks/agent-inbox-pending.sh', timeout: 10 },
        { type: 'command', command: 'bash ~/.claude/hooks/agent-inbox-watch.sh', timeout: 1800 },
      ] }] },
    }
    const a = home(legacy)
    installer(['--apply'], a.dir, a.entry)
    expect(JSON.stringify(readFileSync(a.file, 'utf8'))).toContain('agent-inbox-pending.sh')
    const b = home(legacy)
    installer(['--apply', '--migrate'], b.dir, b.entry)
    expect(readFileSync(b.file, 'utf8')).not.toContain('agent-inbox-pending.sh')
    expect(JSON.parse(readFileSync(b.file, 'utf8')).hooks.Stop[0].hooks).toHaveLength(2)
  })

  it('the block it writes is structurally identical to the one the viewer serves', () => {
    // two implementations of one shape (jq in the installer, TS in the viewer);
    // this is what stops them drifting apart
    const { dir, entry } = home({})
    const fromShell = JSON.parse(installer([], dir, entry).out).hooks
    const fromCode = hooksSettingsBlock('NODE', entry).hooks
    const shape = (h: ReturnType<typeof hooksSettingsBlock>['hooks']): unknown =>
      Object.fromEntries(Object.entries(h).map(([k, groups]) => [k, groups.map((g) => ({
        matcher: g.matcher,
        hooks: g.hooks.map((e) => ({ ...e, command: 'NODE' })),
      }))]))
    expect(shape(fromShell)).toEqual(shape(fromCode))
  })

  it('refuses to touch a settings.json that is not valid JSON', () => {
    const { dir, entry, file } = home()
    writeFileSync(file, '{ not json')
    const r = installer(['--apply'], dir, entry)
    expect(r.code).not.toBe(0)
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  })

  it('aborts before writing when the resolved Node cannot run selftest', () => {
    const { dir, entry, file } = home({})
    writeFileSync(entry, 'process.exit(1)\n') // stands in for a Node that cannot load better-sqlite3
    const r = installer(['--apply'], dir, entry)
    expect(r.code).not.toBe(0)
    expect(r.err).toMatch(/selftest.*failed/i)
    expect(existsSync(file)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8')).hooks).toBeUndefined()
  })

  // #155: a dotfiles-managed settings.json is a symlink. Replacing the link with a
  // regular file silently forks the live config away from the dotfiles copy.
  const LINK = '../dotfiles/claude-settings.json'

  function linkedHome(contents: string): { dir: string; entry: string; file: string; target: string } {
    const { dir, entry, file } = home()
    const target = join(dir, 'dotfiles', 'claude-settings.json')
    mkdirSync(dirname(target))
    writeFileSync(target, contents)
    symlinkSync(LINK, file)
    return { dir, entry, file, target }
  }

  function backupsOf(file: string): string[] {
    const base = file.slice(file.lastIndexOf('/') + 1)
    return readdirSync(dirname(file)).filter((f) => f.startsWith(`${base}.bak.`))
  }

  it('--apply writes through a symlinked settings.json: the link survives, its target is backed up and updated', () => {
    const before = JSON.stringify(withOtherHook)
    const { dir, entry, file, target } = linkedHome(before)

    const r = installer(['--apply'], dir, entry)

    expect(r.code, r.err).toBe(0)
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(readlinkSync(file)).toBe(LINK)
    const s = JSON.parse(readFileSync(target, 'utf8'))
    expect(s.model).toBe('x')
    expect(s.hooks.PreCompact).toHaveLength(1)
    expect(s.hooks.Notification[0].hooks[0].args).toEqual([entry, 'notification'])
    const backups = backupsOf(target)
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dirname(target), backups[0]!), 'utf8')).toBe(before)
    expect(readdirSync(join(dir, '.claude'))).toEqual(['settings.json'])
  })

  it('--uninstall writes through a symlinked settings.json and leaves the link in place', () => {
    const { dir, entry, file, target } = linkedHome('{}')
    const installed = { ...withOtherHook, hooks: { ...withOtherHook.hooks, ...hooksSettingsBlock(process.execPath, entry).hooks } }
    writeFileSync(target, JSON.stringify(installed))

    const r = installer(['--apply', '--uninstall'], dir, entry)

    expect(r.code, r.err).toBe(0)
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(readlinkSync(file)).toBe(LINK)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(withOtherHook)
    expect(backupsOf(target)).toHaveLength(1)
  })

  it.each([
    ['a dangling symlink', '../dotfiles/missing.json', /dangling symlink/],
    ['a symlink to a directory', '../dotfiles', /not a regular file/],
  ])('refuses %s with a non-zero exit and writes nothing', (_label, link, reason) => {
    const { dir, entry, file } = home()
    const dotfiles = join(dir, 'dotfiles')
    mkdirSync(dotfiles)
    symlinkSync(link, file)

    const r = installer(['--apply'], dir, entry)

    expect(r.code).not.toBe(0)
    expect(r.err).toMatch(reason)
    expect(r.err).not.toMatch(/hooks installed/)
    expect(readlinkSync(file)).toBe(link)
    expect(readdirSync(join(dir, '.claude'))).toEqual(['settings.json'])
    expect(readdirSync(dotfiles)).toEqual([])
  })

  // root ignores directory modes, so the unwritable directory cannot be modelled there
  it.skipIf(process.getuid?.() === 0)('an unwritable ~/.claude exits non-zero, claims nothing and leaves nothing behind', () => {
    const { dir, entry } = home()
    const claude = join(dir, '.claude')
    chmodSync(claude, 0o555)
    try {
      const r = installer(['--apply'], dir, entry)
      expect(r.code).not.toBe(0)
      expect(r.err).not.toMatch(/hooks installed/)
      expect(readdirSync(claude)).toEqual([])
    } finally {
      chmodSync(claude, 0o755)
    }
  })

  it('a rename that fails exits non-zero, claims nothing and removes its staged copy', () => {
    const { dir, entry, file } = home(withOtherHook)
    const before = readFileSync(file, 'utf8')
    const fakebin = join(dir, 'fakebin')
    mkdirSync(fakebin)
    writeFileSync(join(fakebin, 'mv'), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fakebin, 'mv'), 0o755)

    const r = installer(['--apply'], dir, entry, { PATH: `${fakebin}:${process.env.PATH}` })

    expect(r.code).not.toBe(0)
    expect(r.err).not.toMatch(/hooks installed/)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(readdirSync(join(dir, '.claude')).filter((f) => f.includes('.tmp.'))).toEqual([])
  })

  it('refuses settings it cannot merge into instead of writing an empty file and claiming success', () => {
    const { dir, entry, file } = home([])

    const r = installer(['--apply'], dir, entry)

    expect(r.code).not.toBe(0)
    expect(r.err).not.toMatch(/hooks installed/)
    expect(readFileSync(file, 'utf8')).toBe('[]')
    expect(readdirSync(join(dir, '.claude'))).toEqual(['settings.json'])
  })

  // the packaged runtime-config.mjs reads a blank file as {}; checkout mode must agree
  it.each([
    ['an empty', ''],
    ['a whitespace-only', ' \n\t\n'],
  ])('installs into %s settings.json as if it were {}, backing it up first', (_label, contents) => {
    const { dir, entry, file } = home()
    writeFileSync(file, contents)

    const r = installer(['--apply'], dir, entry)

    expect(r.code, r.err).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    expect(s.hooks.Notification[0].hooks[0].args).toEqual([entry, 'notification'])
    const backups = backupsOf(file)
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dirname(file), backups[0]!), 'utf8')).toBe(contents)
  })

  // root ignores file modes, so a read-only settings file cannot be modelled there
  it.skipIf(process.getuid?.() === 0)('refuses a read-only settings.json up front, says so, and leaves nothing behind', () => {
    const { dir, entry, file } = home(withOtherHook)
    const before = readFileSync(file, 'utf8')
    chmodSync(file, 0o444)
    try {
      const r = installer(['--apply'], dir, entry)

      expect(r.code).not.toBe(0)
      expect(r.err).toContain(`${file} is read-only`)
      expect(r.err).not.toMatch(/hooks installed/)
      expect(readFileSync(file, 'utf8')).toBe(before)
      expect(readdirSync(join(dir, '.claude'))).toEqual(['settings.json'])
    } finally {
      chmodSync(file, 0o644)
    }
  })

  it('the dry run proves Node against a throwaway database and never creates the hub', () => {
    const { dir, file } = home(withOtherHook)
    const before = readFileSync(file, 'utf8')
    // The REAL hook CLI, run from source: CI runs the suite before it builds dist/.
    // tsx keeps a transform cache in TMPDIR, so it gets its own; the installer's
    // TMPDIR then records only what the installer itself leaves behind.
    const node = join(dir, 'node-with-tsx')
    writeFileSync(node, [
      '#!/bin/sh',
      `TMPDIR='${join(dir, 'tsx-tmp')}'; export TMPDIR`,
      `exec '${process.execPath}' --import '${TSX_LOADER}' "$@"`,
      '',
    ].join('\n'))
    chmodSync(node, 0o755)
    const hub = join(dir, 'hub', 'inbox.db')
    const scratch = join(dir, 'scratch')
    mkdirSync(scratch)

    const r = installer([], dir, join(REPO, 'src', 'hook-cli.ts'), {
      AGENT_INBOX_NODE: node,
      AGENT_INBOX_DB: hub,
      TMPDIR: scratch,
    })

    expect(r.code, r.err).toBe(0)
    expect(existsSync(dirname(hub))).toBe(false)
    expect(readdirSync(scratch)).toEqual([]) // the throwaway database is gone too
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(Object.keys(JSON.parse(r.out).hooks).sort()).toEqual(
      ['Notification', 'PostToolUse', 'PreCompact', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'],
    )
  })

  // #218: a checkout install beside another Agent Inbox install's hooks (a
  // Setup runtime, another checkout) added a second full set, so every event
  // ran twice. The installer now refuses, naming what is there and printing the
  // one-step --replace-existing first; each other install's own uninstall
  // follows only when it can succeed. --replace-existing swaps every Agent
  // Inbox set, and any that can no longer run, for this one. Other tools'
  // hooks are never touched.
  type HookSet = ReturnType<typeof hooksSettingsBlock>['hooks']
  interface Settings { model?: string; hooks?: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string; args?: string[] }> }>> }

  const runtimeRootOf = (dir: string): string => join(dir, '.agent-inbox', 'runtime')
  const setOf = (node: string, entry: string): HookSet => hooksSettingsBlock(node, entry).hooks

  function withSets(base: Settings, ...sets: Array<Record<string, unknown[]>>): Settings {
    const hooks: Record<string, unknown[]> = { ...(base.hooks ?? {}) }
    for (const set of sets) {
      for (const [event, groups] of Object.entries(set)) hooks[event] = [...(hooks[event] ?? []), ...groups]
    }
    return { ...base, hooks } as Settings
  }

  /** Another source checkout of this repo with its hooks' installer: package.json named agent-inbox and a built dist/. */
  function otherCheckout(dir: string): string {
    const root = join(dir, 'other-checkout')
    mkdirSync(join(root, 'dist'), { recursive: true })
    mkdirSync(join(root, 'scripts'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'agent-inbox', version: '1.3.0' }))
    writeFileSync(join(root, 'dist', 'hook-cli.js'), 'process.exit(0)\n')
    for (const script of ['install-hooks.sh', 'setup-lock.sh']) {
      writeFileSync(join(root, 'scripts', script), readFileSync(join(REPO, 'scripts', script)))
    }
    return root
  }

  /** Exactly one Agent Inbox set (one entry per subcommand, every one running `entry`) among the `known` entries. */
  function expectOneSet(settings: Settings, entry: string, known: string[]): void {
    const ours = Object.values(settings.hooks ?? {}).flatMap((groups) => groups.flatMap((g) => g.hooks))
      .filter((h) => known.includes(h.args?.[0] ?? ''))
    expect(ours.map((h) => h.args?.[0])).toEqual(Array(8).fill(entry))
    expect(ours.map((h) => h.args?.[1]).sort()).toEqual(['activity', 'activity', 'notification', 'prompt-submit', 'session-end', 'session-start', 'stop', 'watch'])
  }

  /** The commands a refusal prints, in order: the recommended one first. */
  const printed = (stderr: string): string[] => [...stderr.matchAll(/bash '(?:[^']|'\\'')*'(?: --[a-z-]+)+/g)].map((m) => m[0])
  const replaceCommand = `bash '${SCRIPT}' --apply --replace-existing`
  const uninstallCommand = (dir: string): string => `bash '${join(dir, 'scripts', 'install-hooks.sh')}' --apply --uninstall`
  // how a refusal says to fix a runtime folder that no longer verifies
  const strayFileHint = 'delete any file that was added to it (macOS Finder adds .DS_Store files) or reinstall that runtime'

  it('refuses to add a second set beside a Setup runtime\'s hooks, naming the runtime and the commands that fix it', () => {
    const { dir, entry, file } = home()
    const runtime = installRuntimeVersion(runtimeRootOf(dir), '1.2.4')
    const runtimeSet = setOf(join(runtime, 'bin', 'node'), join(runtime, 'dist', 'hook-cli.js'))
    const cases: Array<[string, Settings, string[], string[]]> = [
      ['the runtime\'s set alone (dry run)', withSets(withOtherHook, runtimeSet), [], [replaceCommand, uninstallCommand(runtime)]],
      ['the runtime\'s set alone', withSets(withOtherHook, runtimeSet), ['--apply'], [replaceCommand, uninstallCommand(runtime)]],
      // --force replaces this checkout's own set; it must not hide another install's. The
      // runtime's own uninstall would refuse beside this checkout's set, so it is not offered.
      ['the runtime\'s set beside this checkout\'s own', withSets(withOtherHook, runtimeSet, setOf(process.execPath, entry)), ['--apply', '--force'], [replaceCommand]],
    ]
    for (const [label, settings, flags, commands] of cases) {
      writeFileSync(file, JSON.stringify(settings))
      const before = readFileSync(file, 'utf8')

      const r = installer(flags, dir, entry)

      expect(r.code, label).toBe(1)
      expect(r.out, label).toBe('')
      expect(r.err, label).toContain('already has Claude hooks from another Agent Inbox install')
      expect(r.err, label).toContain(`the v1.2.4 Setup runtime at ${runtime} (8 hooks)`)
      expect(printed(r.err), label).toEqual(commands)
      expect(r.err, label).not.toMatch(/hooks installed|already installed|--force/)
      expect(readFileSync(file, 'utf8'), label).toBe(before)
      expect(backupsOf(file), label).toEqual([])
    }
  })

  it('with two sets already in place (this bug\'s aftermath), the first command it prints gets back to one set', () => {
    const { dir, entry, file } = home()
    const runtime = installRuntimeVersion(runtimeRootOf(dir), '1.2.4')
    const runtimeEntry = join(runtime, 'dist', 'hook-cli.js')
    writeFileSync(file, JSON.stringify(withSets(withOtherHook, setOf(join(runtime, 'bin', 'node'), runtimeEntry), setOf(process.execPath, entry))))

    const refused = installer(['--apply'], dir, entry)
    expect(refused.code).toBe(1)
    const [first] = printed(refused.err)

    const fixed = spawnSync('/bin/bash', ['-c', first!], {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, AGENT_INBOX_HOOK_ENTRY: entry },
    })
    expect(fixed.status, fixed.stderr).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8')) as Settings
    expectOneSet(s, entry, [entry, runtimeEntry])
    expect(s.hooks!.PreCompact).toEqual(withOtherHook.hooks.PreCompact)
  })

  it('refuses beside another checkout\'s hooks, and the command it prints removes exactly that set', () => {
    const { dir, entry, file } = home()
    // the settings name the checkout through a symlinked folder: that checkout's
    // installer matches its own entries by that exact path, so the printed
    // command has to use it rather than the resolved one
    const other = join(dir, 'linked-checkout')
    symlinkSync(otherCheckout(dir), other)
    const otherEntry = join(other, 'dist', 'hook-cli.js')
    writeFileSync(file, JSON.stringify(withSets(withOtherHook, setOf(process.execPath, otherEntry))))
    const before = readFileSync(file, 'utf8')

    const refused = installer(['--apply'], dir, entry)

    expect(refused.code).toBe(1)
    expect(refused.err).toContain(`the source checkout at ${other} (8 hooks)`)
    expect(printed(refused.err)).toEqual([replaceCommand, uninstallCommand(other)])
    expect(readFileSync(file, 'utf8')).toBe(before)

    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir }
    delete env.AGENT_INBOX_HOOK_ENTRY
    const removed = spawnSync('/bin/bash', ['-c', uninstallCommand(other)], { encoding: 'utf8', env })
    expect(removed.status, removed.stderr).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(withOtherHook)

    const installed = installer(['--apply'], dir, entry)
    expect(installed.code, installed.err).toBe(0)
    expectOneSet(JSON.parse(readFileSync(file, 'utf8')), entry, [entry, otherEntry])
  })

  it('replaces the hooks of a moved or deleted install, which can no longer run, only with --replace-existing', () => {
    const { dir, entry, file } = home()
    // a checkout that was moved away, and one whose fnm Node was uninstalled
    const moved = join(dir, 'moved-checkout')
    const movedEntry = join(moved, 'dist', 'hook-cli.js')
    const other = otherCheckout(dir)
    const otherEntry = join(other, 'dist', 'hook-cli.js')
    const lookAlike = { hooks: [{ type: 'command', command: process.execPath, args: [join(dir, 'tool', 'notify.js'), 'stop'] }] }
    writeFileSync(file, JSON.stringify(withSets(withOtherHook,
      setOf(process.execPath, movedEntry),
      setOf(join(dir, 'fnm', 'node-versions', 'v24.0.0', 'bin', 'node'), otherEntry),
      { Stop: [lookAlike] })))
    const before = readFileSync(file, 'utf8')

    const refused = installer(['--apply'], dir, entry)

    expect(refused.code).toBe(1)
    expect(refused.err).toContain(`the install at ${moved}, which can no longer run (8 hooks)`)
    expect(refused.err).toContain(`the install at ${other}, which can no longer run (8 hooks)`)
    expect(printed(refused.err)).toEqual([replaceCommand])
    expect(readFileSync(file, 'utf8')).toBe(before)

    const r = installer(['--apply', '--replace-existing'], dir, entry)

    expect(r.code, r.err).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8')) as Settings
    expectOneSet(s, entry, [entry, movedEntry, otherEntry])
    expect(s.hooks!.PreCompact).toEqual(withOtherHook.hooks.PreCompact)
    expect(s.hooks!.Stop).toContainEqual(lookAlike)
  })

  it('never touches, or refuses beside, another tool\'s dead hook that is not a dist/hook-cli.js', () => {
    const { dir, entry, file } = home()
    const dead = { hooks: [
      { type: 'command', command: process.execPath, args: [join(dir, 'gone', 'notify.js'), 'stop'] },
      { type: 'command', command: join(dir, 'gone', 'node'), args: [join(dir, 'gone', 'hook.js'), 'watch'] },
    ] }
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [dead] } }))

    for (const flags of [['--apply'], ['--apply', '--replace-existing']]) {
      const r = installer(flags, dir, entry)
      expect(r.code, `${flags.join(' ')}: ${r.err}`).toBe(0)
      const s = JSON.parse(readFileSync(file, 'utf8')) as Settings
      expect(s.hooks!.Stop![0]).toEqual(dead)
      expectOneSet(s, entry, [entry])
    }
  })

  it('--replace-existing swaps every Agent Inbox set for exactly this one, keeps other tools\' hooks, and the dry run shows that set', () => {
    const { dir, entry, file } = home()
    const runtime = installRuntimeVersion(runtimeRootOf(dir), '1.2.4')
    const runtimeEntry = join(runtime, 'dist', 'hook-cli.js')
    const other = otherCheckout(dir)
    const otherEntry = join(other, 'dist', 'hook-cli.js')
    // another tool's hook with one of our subcommand names: never ours
    const lookAlike = { hooks: [{ type: 'command', command: 'node', args: ['tools/notify.js', 'stop'] }] }
    const before = JSON.stringify(withSets(withOtherHook,
      setOf(join(runtime, 'bin', 'node'), runtimeEntry),
      setOf(process.execPath, otherEntry),
      setOf(process.execPath, entry),
      { Stop: [lookAlike] }))
    writeFileSync(file, before)
    const known = [entry, runtimeEntry, otherEntry]

    const preview = installer(['--replace-existing'], dir, entry)

    expect(preview.code, preview.err).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(preview.err).toContain(`replacing 8 hooks of the v1.2.4 Setup runtime at ${runtime}`)
    expect(preview.err).toContain(`replacing 8 hooks of the source checkout at ${other}`)
    const planned = JSON.parse(preview.out) as Settings
    expectOneSet(planned, entry, known)

    const r = installer(['--apply', '--replace-existing'], dir, entry)

    expect(r.code, r.err).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8')) as Settings
    expect(s).toEqual(planned)
    expectOneSet(s, entry, known)
    expect(s.model).toBe('x')
    expect(s.hooks!.PreCompact).toEqual(withOtherHook.hooks.PreCompact)
    expect(s.hooks!.Stop).toContainEqual(lookAlike)
    const backups = backupsOf(file)
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dirname(file), backups[0]!), 'utf8')).toBe(before)
  })

  it('never takes another tool\'s look-alike hook for an Agent Inbox install', () => {
    const { dir, entry, file } = home()
    // our file name and subcommands, someone else's package
    const tool = join(dir, 'tool')
    mkdirSync(join(tool, 'dist'), { recursive: true })
    writeFileSync(join(tool, 'package.json'), JSON.stringify({ name: 'agent-inbox-companion' }))
    writeFileSync(join(tool, 'dist', 'hook-cli.js'), '// another tool\n')
    const lookAlikes = { hooks: [
      { type: 'command', command: process.execPath, args: [join(tool, 'dist', 'hook-cli.js'), 'stop'] },
      { type: 'command', command: 'node', args: [join(tool, 'dist', 'hook-cli.js'), 'watch'] },
      { type: 'command', command: 'node', args: ['dist/hook-cli.js', 'notification'] },
    ] }
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [lookAlikes] } }))

    for (const flags of [['--apply'], ['--apply', '--force'], ['--apply', '--replace-existing']]) {
      const r = installer(flags, dir, entry)
      expect(r.code, `${flags.join(' ')}: ${r.err}`).toBe(0)
      const s = JSON.parse(readFileSync(file, 'utf8')) as Settings
      expect(s.hooks!.Stop![0]).toEqual(lookAlikes)
      expectOneSet(s, entry, [entry])
    }
  })

  it('refuses, even with --replace-existing, beside agent-inbox-shaped hooks it cannot attribute', () => {
    const { dir, entry, file } = home()
    const runtime = installRuntimeVersion(runtimeRootOf(dir), '1.2.4')
    // no longer the runtime its manifest describes, but it still runs
    writeFileSync(join(runtime, 'dist', 'hook-cli.js'), '// tampered\n')
    writeFileSync(file, JSON.stringify(withSets(withOtherHook, setOf(join(runtime, 'bin', 'node'), join(runtime, 'dist', 'hook-cli.js')))))
    const before = readFileSync(file, 'utf8')

    for (const flags of [['--apply'], ['--apply', '--replace-existing']]) {
      const r = installer(flags, dir, entry)
      expect(r.code, flags.join(' ')).toBe(1)
      expect(r.err).toMatch(/cannot attribute/)
      expect(r.err).toContain(`  - ${join(runtime, 'bin', 'node')} ${join(runtime, 'dist', 'hook-cli.js')} (activity, notification, prompt-submit, session-end, session-start, stop, watch)`)
      // the verifier's own reason, so the folder can be fixed without editing settings.json
      expect(r.err).toContain(`\n    ${runtime} does not verify as a runtime: size mismatch for dist/hook-cli.js`)
      expect(r.err).toContain(strayFileHint)
      expect(readFileSync(file, 'utf8')).toBe(before)
    }
  })

  // #232: a runtime copied or extracted outside the runtime root, or installed
  // under another AGENT_INBOX_RUNTIME_ROOT, is still an Agent Inbox install. It
  // was taken for another tool's, so a checkout install added a second set.
  it('refuses beside the hooks of a runtime outside the runtime root, and replaces them only with --replace-existing', () => {
    const { dir, entry, file } = home()
    const copied = installRuntimeVersion(join(dir, 'Downloads'), '1.2.4')
    const copiedEntry = join(copied, 'dist', 'hook-cli.js')
    writeFileSync(file, JSON.stringify(withSets(withOtherHook, setOf(join(copied, 'bin', 'node'), copiedEntry))))
    const before = readFileSync(file, 'utf8')

    for (const flags of [[], ['--apply']]) {
      const refused = installer(flags, dir, entry)
      expect(refused.code, flags.join(' ')).toBe(1)
      expect(refused.out).toBe('')
      expect(refused.err).toContain('already has Claude hooks from another Agent Inbox install')
      expect(refused.err).toContain(`the v1.2.4 runtime at ${copied}, outside Setup's runtime folder (8 hooks)`)
      // 1.3.2 and older runtimes' own uninstall refuses their hooks outside the root
      expect(printed(refused.err)).toEqual([replaceCommand])
      expect(readFileSync(file, 'utf8')).toBe(before)
      expect(backupsOf(file)).toEqual([])
    }

    const r = installer(['--apply', '--replace-existing'], dir, entry)

    expect(r.code, r.err).toBe(0)
    expect(r.err).toContain(`replacing 8 hooks of the v1.2.4 runtime at ${copied}, outside Setup's runtime folder`)
    const s = JSON.parse(readFileSync(file, 'utf8')) as Settings
    expectOneSet(s, entry, [entry, copiedEntry])
    expect(s.hooks!.PreCompact).toEqual(withOtherHook.hooks.PreCompact)
  })

  it('refuses, even with --replace-existing, beside a runtime outside the root that it cannot verify', () => {
    const { dir, entry, file } = home()
    const tampered = installRuntimeVersion(join(dir, 'Downloads'), '1.2.4')
    writeFileSync(join(tampered, 'dist', 'hook-cli.js'), '// tampered\n')
    const borrowed = installRuntimeVersion(join(dir, 'Desktop'), '1.2.4')
    // [label, the hooks' command, their entry, why the folder does not verify]
    const cases: Array<[string, string, string, string | null]> = [
      ['a tampered runtime', join(tampered, 'bin', 'node'), join(tampered, 'dist', 'hook-cli.js'), `${tampered} does not verify as a runtime: size mismatch for dist/hook-cli.js`],
      ['a runtime\'s entry under another Node', process.execPath, join(borrowed, 'dist', 'hook-cli.js'), null],
    ]
    for (const [label, command, listed, reason] of cases) {
      writeFileSync(file, JSON.stringify(withSets(withOtherHook, setOf(command, listed))))
      const before = readFileSync(file, 'utf8')
      for (const flags of [['--apply'], ['--apply', '--replace-existing']]) {
        const r = installer(flags, dir, entry)
        expect(r.code, `${label}, ${flags.join(' ')}`).toBe(1)
        expect(r.err, label).toMatch(/cannot attribute/)
        expect(r.err, label).toContain(`  - ${command} ${listed} (activity, notification, prompt-submit, session-end, session-start, stop, watch)`)
        if (reason) {
          expect(r.err, label).toContain(`\n    ${reason}`)
          expect(r.err, label).toContain(strayFileHint)
        } else {
          expect(r.err, label).not.toContain('does not verify')
          expect(r.err, label).not.toContain(strayFileHint)
        }
        expect(readFileSync(file, 'utf8'), label).toBe(before)
      }
    }
  })

  // macOS Finder writes .DS_Store into folders the user browses, such as a
  // runtime extracted to ~/Downloads, and a runtime folder must hold exactly
  // its manifested files. The refusal names the stray file, so deleting it is
  // enough: nobody has to edit settings.json.
  it('names the stray file that stops a runtime folder from verifying, and works once it is deleted', () => {
    const { dir, entry, file } = home()
    const copied = installRuntimeVersion(join(dir, 'Downloads'), '1.2.4')
    const copiedEntry = join(copied, 'dist', 'hook-cli.js')
    writeFileSync(file, JSON.stringify(withSets(withOtherHook, setOf(join(copied, 'bin', 'node'), copiedEntry))))
    writeFileSync(join(copied, '.DS_Store'), '')
    const before = readFileSync(file, 'utf8')

    for (const flags of [['--apply'], ['--apply', '--replace-existing']]) {
      const r = installer(flags, dir, entry)
      expect(r.code, flags.join(' ')).toBe(1)
      expect(r.err).toContain(`\n    ${copied} does not verify as a runtime: unmanifested file present in payload: .DS_Store\n`)
      expect(r.err).toContain(strayFileHint)
      expect(readFileSync(file, 'utf8')).toBe(before)
    }

    rmSync(join(copied, '.DS_Store'))
    const r = installer(['--apply', '--replace-existing'], dir, entry)
    expect(r.code, r.err).toBe(0)
    expectOneSet(JSON.parse(readFileSync(file, 'utf8')) as Settings, entry, [entry, copiedEntry])
  })

  // #228: realpathSync applies `..` before it follows a symlink, the OS after,
  // so another tool's working hook written as <symlinked folder>/../bin/node
  // was called dead, and --replace-existing removed it.
  it('never removes a working hook whose path runs through a symlinked folder and .., and still replaces one the OS cannot find', () => {
    const { dir, entry, file } = home()
    const tool = join(dir, 'tool')
    mkdirSync(join(tool, 'dist'), { recursive: true })
    mkdirSync(join(tool, 'lib'))
    mkdirSync(join(tool, 'bin'))
    writeFileSync(join(tool, 'package.json'), JSON.stringify({ name: 'agent-inbox-companion' }))
    writeFileSync(join(tool, 'dist', 'hook-cli.js'), '// another tool\n')
    writeFileSync(join(tool, 'bin', 'node'), '')
    symlinkSync(join(tool, 'lib'), join(dir, 'lib'))
    // to the OS, <dir>/lib/.. is <tool>; to realpathSync it is <dir>, where neither path exists
    const working = [
      { type: 'command', command: `${dir}/lib/../bin/node`, args: [join(tool, 'dist', 'hook-cli.js'), 'stop'] },
      { type: 'command', command: process.execPath, args: [`${dir}/lib/../dist/hook-cli.js`, 'watch'] },
    ]
    for (const hook of working) {
      writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [hook] }] } }))
      const before = readFileSync(file, 'utf8')
      for (const flags of [['--apply'], ['--apply', '--replace-existing']]) {
        const r = installer(flags, dir, entry)
        const label = `${hook.command} ${hook.args[0]}, ${flags.join(' ')}`
        expect(r.code, label).toBe(1)
        expect(r.err, label).toMatch(/cannot attribute/)
        // the command is listed too: it can be the path that does not resolve
        expect(r.err, label).toContain(`  - ${hook.command} ${hook.args[0]} (${hook.args[1]})`)
        expect(r.err, label).not.toMatch(/can no longer run/)
        expect(readFileSync(file, 'utf8'), label).toBe(before)
      }
    }

    // the same shape when the OS cannot find the path either: it cannot run, so it goes
    rmSync(join(tool, 'bin', 'node'))
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [working[0]] }] } }))
    const refused = installer(['--apply'], dir, entry)
    expect(refused.code).toBe(1)
    expect(refused.err).toContain(`the install at ${tool}, which can no longer run (1 hook)`)
    const replaced = installer(['--apply', '--replace-existing'], dir, entry)
    expect(replaced.code, replaced.err).toBe(0)
    const s = JSON.parse(readFileSync(file, 'utf8')) as Settings
    expect(JSON.stringify(s)).not.toContain('/lib/../')
    expectOneSet(s, entry, [entry])
  })

  it('--uninstall still removes only this checkout\'s own entries', () => {
    const { dir, entry, file } = home()
    const runtime = installRuntimeVersion(runtimeRootOf(dir), '1.2.4')
    const runtimeSet = setOf(join(runtime, 'bin', 'node'), join(runtime, 'dist', 'hook-cli.js'))
    writeFileSync(file, JSON.stringify(withSets(withOtherHook, runtimeSet, setOf(process.execPath, entry))))

    const r = installer(['--apply', '--uninstall'], dir, entry)

    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(withSets(withOtherHook, runtimeSet))
  })

  it('refuses --replace-existing with --uninstall as a usage error, before touching anything', () => {
    const { dir, entry, file } = home(withOtherHook)
    const before = readFileSync(file, 'utf8')

    const r = installer(['--apply', '--uninstall', '--replace-existing'], dir, entry)

    expect(r.code).toBe(2)
    expect(r.err).toMatch(/--replace-existing.*--uninstall/)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})

// #641: a second Claude Code config folder (started with CLAUDE_CONFIG_DIR) gets
// the same hooks in its own settings.json, each run with `--project <name>`
// when its registration is fixed to one. The personal file, ~/.claude/settings.json,
// is neither read nor written, and the personal install writes exactly what it did.
describe('hook: installer for a second Claude Code config folder (#641)', () => {
  const SCRIPT = join(REPO, 'scripts', 'install-hooks.sh')
  const GOLDEN = join(REPO, 'test', 'fixtures', 'install-hooks-personal.json')
  const EVENTS = ['Notification', 'PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']
  const SUBS = ['activity', 'activity', 'notification', 'prompt-submit', 'session-end', 'session-start', 'stop', 'watch']
  const THEIRS = { hooks: [{ type: 'command', command: '/usr/local/bin/other-tool', args: ['notify'] }] }
  const BEFORE = {
    permissions: { allow: ['Bash(npm test)'], deny: ['Read(./secrets/**)'] },
    env: { WORK_FLAG: '1' },
    theme: 'dark',
    hooks: { Stop: [THEIRS], PreCompact: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] },
  }
  const WORK_SETTINGS = `${JSON.stringify(BEFORE, null, 2)}\n`

  type Hook = { type?: string; command: string; args: string[]; timeout?: number }
  type Settings = Record<string, unknown> & { hooks?: Record<string, Array<{ matcher?: string; hooks: Hook[] }>> }

  interface Work { home: string; entry: string; personal: string; dir: string; file: string; config: string }

  // A scratch HOME with a stand-in hook CLI and ~/.claude-work: a .claude.json
  // whose agent-inbox registration is fixed to `work` (unless told otherwise)
  // and a settings.json with permissions, env and another tool's hooks.
  function work(over: { registration?: unknown; personal?: string } = {}): Work {
    const home = scratchDir('h641-home-')
    mkdirSync(join(home, '.claude'))
    const entry = join(home, 'stub-cli.js')
    writeFileSync(entry, 'process.exit(0)\n') // stands in for a built, verified dist/hook-cli.js
    const personal = join(home, '.claude', 'settings.json')
    if (over.personal !== undefined) writeFileSync(personal, over.personal)
    const dir = join(home, '.claude-work')
    mkdirSync(dir)
    const config = join(dir, '.claude.json')
    const registration = 'registration' in over
      ? over.registration
      : { type: 'stdio', command: process.execPath, args: [join(home, 'mcp-server.js'), '--project', 'work'] }
    const servers = { other: { command: 'keep-me' }, ...(registration === undefined ? {} : { 'agent-inbox': registration }) }
    writeFileSync(config, `${JSON.stringify({ numStartups: 3, mcpServers: servers })}\n`)
    const file = join(dir, 'settings.json')
    writeFileSync(file, WORK_SETTINGS)
    return { home, entry, personal, dir, file, config }
  }

  function run(w: Pick<Work, 'home' | 'entry'>, args: string[], extra: NodeJS.ProcessEnv = {}, script = SCRIPT): { code: number | null; out: string; err: string } {
    const r = spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, HOME: w.home, AGENT_INBOX_HOOK_ENTRY: w.entry, ...extra },
    })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }

  const second = (w: Work, ...extra: string[]): string[] => ['--claude-config-dir', w.dir, '--project', 'work', ...extra]
  const read = (file: string): Settings => JSON.parse(readFileSync(file, 'utf8')) as Settings
  const backupsIn = (dir: string, base = 'settings.json'): string[] => readdirSync(dir).filter((f) => f.startsWith(`${base}.bak.`))
  /** Every Agent Inbox hook entry in `s` that runs `entry`. */
  const ours = (s: Settings, entry: string): Hook[] =>
    Object.values(s.hooks ?? {}).flatMap((groups) => groups.flatMap((g) => g.hooks)).filter((h) => h.args?.[0] === entry)
  /** `before` with the Agent Inbox set `node`/`entry`/`project` appended, as the installer merges it. */
  function merged(node: string, entry: string, project?: string): Settings {
    const hooks: Record<string, unknown[]> = { ...BEFORE.hooks }
    for (const [event, groups] of Object.entries(hooksSettingsBlock(node, entry, project).hooks)) hooks[event] = [...(hooks[event] ?? []), ...groups]
    return { ...BEFORE, hooks } as Settings
  }

  // Every path under a folder with its kind, mode and content, so "nothing was
  // written" covers new files, changed files and links alike.
  function tree(root: string): string[] {
    const out: string[] = []
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir).sort()) {
        const path = join(dir, name)
        const stat = lstatSync(path)
        if (stat.isSymbolicLink()) out.push(`${path} -> ${readlinkSync(path)}`)
        else if (stat.isDirectory()) { out.push(`${path}/`); walk(path) }
        else out.push(`${path} ${stat.mode.toString(8)} ${readFileSync(path, 'utf8')}`)
      }
    }
    walk(root)
    return out
  }

  it('the personal file is written exactly as before #641 (dry run, apply, refused re-apply, --force, uninstall)', () => {
    const w = work({ personal: WORK_SETTINGS })
    const node = join(realpathSync(dirname(process.execPath)), 'node')
    const env = { AGENT_INBOX_NODE: process.execPath }
    const norm = (text: string): string => text.split(node).join('@NODE@').split(w.home).join('@HOME@')
      .replace(/\.bak\.\d{14}\.\d+(\.\d+)?/g, '.bak.@STAMP@')
    const step = (args: string[]): [number | null, string, string, string] => {
      const r = run(w, args, env)
      return [r.code, norm(r.out), norm(r.err), norm(readFileSync(w.personal, 'utf8'))]
    }
    const got = {
      dryRun: step([]),
      apply: step(['--apply']),
      again: step(['--apply']),
      force: step(['--apply', '--force']),
      uninstall: step(['--apply', '--uninstall']),
    }
    expect(got).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')))
    // and the second folder is never touched by the personal install
    expect(readFileSync(w.file, 'utf8')).toBe(WORK_SETTINGS)
    expect(backupsIn(w.dir)).toEqual([])
  })

  it('the dry run prints the merged result and writes nothing anywhere', () => {
    const w = work()
    const before = tree(w.home)

    const r = run(w, second(w))

    expect(r.code, r.err).toBe(0)
    expect(r.err).toMatch(/dry run/i)
    const planned = JSON.parse(r.out) as Settings
    expect(planned).toEqual(merged(ours(planned, w.entry)[0]!.command, w.entry, 'work'))
    expect(tree(w.home)).toEqual(before)
    expect(existsSync(w.personal)).toBe(false)
  })

  it('--apply writes the seven events as four-argument commands into <dir>/settings.json, keeps every other key, and leaves ~/.claude alone', () => {
    const w = work()
    chmodSync(w.file, 0o600)

    const r = run(w, ['--apply', ...second(w)])

    expect(r.code, r.err).toBe(0)
    expect(r.err).toContain(`agent-inbox hooks installed in ${w.file}`)
    const s = read(w.file)
    const set = ours(s, w.entry)
    expect(set.map((h) => h.args.slice(0, 3))).toEqual(Array(8).fill([w.entry, '--project', 'work']))
    expect(set.map((h) => h.args[3]).sort()).toEqual(SUBS)
    expect(Object.keys(s.hooks!).filter((k) => !(k in BEFORE.hooks)).sort()).toEqual(EVENTS.filter((e) => e !== 'Stop'))
    expect(s).toEqual(merged(set[0]!.command, w.entry, 'work'))
    for (const key of ['permissions', 'env', 'theme'] as const) expect(JSON.stringify(s[key])).toBe(JSON.stringify(BEFORE[key]))
    expect(s.hooks!.Stop![0]).toEqual(THEIRS)
    expect(s.hooks!.PreCompact).toEqual(BEFORE.hooks.PreCompact)
    expect(lstatSync(w.file).mode & 0o777).toBe(0o600)
    const backups = backupsIn(w.dir)
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(w.dir, backups[0]!), 'utf8')).toBe(WORK_SETTINGS)
    expect(existsSync(w.personal)).toBe(false)
    expect(readdirSync(join(w.home, '.claude'))).toEqual([])
  })

  it('--apply leaves a present ~/.claude/settings.json byte for byte as it was', () => {
    const personal = '{\n  "model": "x",\n  "hooks": { "PreCompact": [ { "hooks": [ { "type": "command", "command": "echo personal" } ] } ] }\n}\n'
    const w = work({ personal })

    expect(run(w, ['--apply', ...second(w)]).code).toBe(0)
    expect(run(w, ['--apply', '--uninstall', ...second(w)]).code).toBe(0)

    expect(readFileSync(w.personal, 'utf8')).toBe(personal)
    expect(readdirSync(join(w.home, '.claude'))).toEqual(['settings.json'])
  })

  it('the block it writes with --project is the one hooksSettingsBlock describes', () => {
    const w = work()
    const fromShell = (JSON.parse(run(w, second(w)).out) as Settings).hooks!
    const fromCode = hooksSettingsBlock('NODE', w.entry, 'work').hooks
    const shape = (h: Record<string, Array<{ matcher?: string; hooks: Hook[] }>>, events: string[]): unknown =>
      Object.fromEntries(events.map((k) => [k, h[k]!.filter((g) => g.hooks.some((e) => e.args?.[0] === w.entry))
        .map((g) => ({ matcher: g.matcher, hooks: g.hooks.map((e) => ({ ...e, command: 'NODE' })) }))]))
    expect(shape(fromShell, EVENTS)).toEqual(shape(fromCode, EVENTS))
  })

  it('a second --apply changes nothing and says so; --force rewrites the same single set', () => {
    const w = work()
    expect(run(w, ['--apply', ...second(w)]).code).toBe(0)
    const once = readFileSync(w.file, 'utf8')

    const again = run(w, ['--apply', ...second(w)])

    expect(again.code).toBe(1)
    expect(again.err).toContain(`agent-inbox hooks are already installed in ${w.file}.`)
    expect(readFileSync(w.file, 'utf8')).toBe(once)
    expect(backupsIn(w.dir)).toHaveLength(1)

    const forced = run(w, ['--apply', '--force', ...second(w)])
    expect(forced.code, forced.err).toBe(0)
    expect(read(w.file)).toEqual(JSON.parse(once))
  })

  it('--uninstall removes exactly these entries and nothing else, with or without --project', () => {
    for (const args of [(w: Work) => second(w), (w: Work) => ['--claude-config-dir', w.dir]]) {
      const w = work()
      expect(run(w, ['--apply', ...second(w)]).code).toBe(0)

      const r = run(w, ['--apply', '--uninstall', ...args(w)])

      expect(r.code, r.err).toBe(0)
      expect(r.err).toContain(`agent-inbox hooks removed from ${w.file}`)
      expect(read(w.file)).toEqual(BEFORE)
      expect(existsSync(w.personal)).toBe(false)
    }
  })

  it('--uninstall works with no registration left, and ignores a --project it would refuse when installing', () => {
    const w = work()
    expect(run(w, ['--apply', ...second(w)]).code).toBe(0)
    writeFileSync(w.config, '{"mcpServers":{}}\n')

    const r = run(w, ['--apply', '--uninstall', '--claude-config-dir', w.dir, '--project', 'not-this-one'])

    expect(r.code, r.err).toBe(0)
    expect(read(w.file)).toEqual(BEFORE)
  })

  it('writes through a symlinked settings.json: the link survives, its target is backed up and updated', () => {
    const w = work()
    const target = join(w.home, 'dotfiles', 'work-settings.json')
    mkdirSync(dirname(target))
    writeFileSync(target, WORK_SETTINGS)
    rmSync(w.file)
    symlinkSync('../dotfiles/work-settings.json', w.file)

    const r = run(w, ['--apply', ...second(w)])

    expect(r.code, r.err).toBe(0)
    expect(readlinkSync(w.file)).toBe('../dotfiles/work-settings.json')
    expect(ours(read(target), w.entry)).toHaveLength(8)
    expect(backupsIn(dirname(target), 'work-settings.json')).toHaveLength(1)
    expect(readdirSync(w.dir).sort()).toEqual(['.claude.json', 'settings.json'])
  })

  it('replaces this install\'s two-argument set with the four-argument one under --force, and back, never doubling', () => {
    const w = work()
    writeFileSync(w.file, JSON.stringify(merged(process.execPath, w.entry)))

    const refused = run(w, ['--apply', ...second(w)])
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('already installed')

    expect(run(w, ['--apply', '--force', ...second(w)]).code).toBe(0)
    let set = ours(read(w.file), w.entry)
    expect(set).toHaveLength(8)
    expect(set.every((h) => h.args.length === 4 && h.args[2] === 'work')).toBe(true)

    // the registration is no longer fixed: without --project, back to two arguments
    writeFileSync(w.config, `${JSON.stringify({ mcpServers: { 'agent-inbox': { command: process.execPath, args: [join(w.home, 'mcp-server.js')] } } })}\n`)
    expect(run(w, ['--apply', '--force', '--claude-config-dir', w.dir]).code).toBe(0)
    set = ours(read(w.file), w.entry)
    expect(set).toHaveLength(8)
    expect(set.every((h) => h.args.length === 2)).toBe(true)
  })

  it('refuses beside another Agent Inbox install\'s four-argument set, replaces it only with --replace-existing, and leaves another tool\'s look-alike alone', () => {
    const w = work()
    const other = join(w.home, 'other-checkout')
    mkdirSync(join(other, 'dist'), { recursive: true })
    writeFileSync(join(other, 'package.json'), JSON.stringify({ name: 'agent-inbox', version: '3.0.0' }))
    writeFileSync(join(other, 'dist', 'hook-cli.js'), 'process.exit(0)\n')
    const otherEntry = join(other, 'dist', 'hook-cli.js')
    const lookAlike = { hooks: [{ type: 'command', command: process.execPath, args: [join(w.home, 'tool', 'notify.js'), '--project', 'work', 'stop'] }] }
    const otherSet = hooksSettingsBlock(process.execPath, otherEntry, 'work').hooks
    const hooks: Record<string, unknown[]> = { ...BEFORE.hooks, Stop: [...BEFORE.hooks.Stop, lookAlike] }
    for (const [event, groups] of Object.entries(otherSet)) hooks[event] = [...(hooks[event] ?? []), ...groups]
    writeFileSync(w.file, JSON.stringify({ ...BEFORE, hooks }))
    const before = readFileSync(w.file, 'utf8')

    const refused = run(w, ['--apply', ...second(w)])

    expect(refused.code).toBe(1)
    expect(refused.err).toContain(`${w.file} already has Claude hooks from another Agent Inbox install`)
    expect(refused.err).toContain(`the source checkout at ${other} (8 hooks)`)
    // the command it recommends acts on this folder, never the personal file
    expect(refused.err).toContain(`\n  bash '${SCRIPT}' --apply --replace-existing --claude-config-dir ${w.dir} --project work\n`)
    expect(readFileSync(w.file, 'utf8')).toBe(before)

    const replaced = run(w, ['--apply', '--replace-existing', ...second(w)])

    expect(replaced.code, replaced.err).toBe(0)
    const s = read(w.file)
    expect(ours(s, otherEntry)).toEqual([])
    expect(ours(s, w.entry)).toHaveLength(8)
    expect(s.hooks!.Stop).toContainEqual(lookAlike)

    expect(run(w, ['--apply', '--uninstall', '--claude-config-dir', w.dir]).code).toBe(0)
    expect(read(w.file).hooks!.Stop).toEqual([THEIRS, lookAlike])
  })

  it('the stop command it writes runs and nudges for the fixed project, from any working directory', () => {
    const w = work()
    // the REAL hook CLI, run from source through a Node that loads tsx
    const node = join(w.home, 'node-with-tsx')
    writeFileSync(node, `#!/bin/sh\nexec '${process.execPath}' --import '${TSX_LOADER}' "$@"\n`)
    chmodSync(node, 0o755)
    const entry = join(REPO, 'src', 'hook-cli.ts')
    const dbPath = join(w.home, 'hub', 'inbox.db')
    mkdirSync(dirname(dbPath))
    const db = openDb(dbPath)
    replyItem(db, question(db, 'work', 'Which pool?'), 'tank')
    db.close()
    const cwd = join(w.home, 'other')
    mkdirSync(cwd)

    const r = run({ home: w.home, entry }, ['--apply', ...second(w)], { AGENT_INBOX_NODE: node, AGENT_INBOX_DB: dbPath })

    expect(r.code, r.err).toBe(0)
    const stop = read(w.file).hooks!.Stop!.at(-1)!.hooks[0]!
    expect(stop.args).toEqual([entry, '--project', 'work', 'stop'])
    const hook = spawnSync(stop.command, stop.args, {
      input: JSON.stringify({ session_id: 'S9', cwd, hook_event_name: 'Stop' }),
      env: { ...process.env, HOME: w.home, AGENT_INBOX_DB: dbPath },
      encoding: 'utf8',
      cwd,
    })
    expect(hook.status, hook.stderr).toBe(0)
    const answer = JSON.parse(hook.stdout) as { decision: string; reason: string }
    expect(answer.decision).toBe('block')
    expect(answer.reason).toContain('in project work')
  })

  // [label, arguments, exit code, the message, a change to make first]
  type Refusal = [string, (w: Work) => string[], number, (w: Work) => string, ((w: Work) => void)?]
  const REFUSALS: Refusal[] = [
    ['--project without --claude-config-dir', () => ['--apply', '--project', 'work'], 2, () => 'install-hooks: --project needs --claude-config-dir <dir>'],
    ['--claude-config-dir without a folder', () => ['--apply', '--claude-config-dir'], 2, () => 'install-hooks: --claude-config-dir needs a folder'],
    ['--project without a name', (w) => ['--apply', '--claude-config-dir', w.dir, '--project'], 2, () => 'install-hooks: --project needs a project name'],
    ['the folder given twice', (w) => ['--apply', ...second(w), '--claude-config-dir', w.dir], 2, () => 'install-hooks: --claude-config-dir can be given only once'],
    ['a project name outside the pattern', (w) => ['--apply', '--claude-config-dir', w.dir, '--project', 'two words'], 2,
      () => "install-hooks: --project must be ASCII letters, digits, '.', '_' or '-', start with a letter or a digit, and be at most 64 characters"],
    ['a relative folder', () => ['--apply', '--claude-config-dir', '.claude-work', '--project', 'work'], 2, () => 'install-hooks: --claude-config-dir must be an absolute path'],
    ['a folder with a control character', (w) => ['--apply', '--claude-config-dir', `${w.dir}\nx`, '--project', 'work'], 2,
      () => 'install-hooks: --claude-config-dir must not contain a line break or another control character'],
    ['--move-only with the folder', (w) => ['--apply', '--move-only', ...second(w)], 2,
      () => "install-hooks: --move-only moves a Setup runtime's hooks; it cannot be combined with --claude-config-dir"],
    ['--migrate with the folder', (w) => ['--apply', '--migrate', ...second(w)], 2,
      () => 'install-hooks: --migrate retires the personal hand-written hooks; it cannot be combined with --claude-config-dir'],
    ['a folder that does not exist', (w) => ['--apply', '--claude-config-dir', join(w.home, 'missing'), '--project', 'work'], 1,
      (w) => `install-hooks: ${join(w.home, 'missing')} is not a folder; it is never created`],
    ['the home folder', (w) => ['--apply', '--claude-config-dir', w.home, '--project', 'work'], 1,
      (w) => `install-hooks: ${w.home} is the personal Claude Code folder; --claude-config-dir is for a second one`],
    ['~/.claude', (w) => ['--apply', '--claude-config-dir', `${join(w.home, '.claude')}/`, '--project', 'work'], 1,
      (w) => `install-hooks: ${join(w.home, '.claude')} is the personal Claude Code folder; --claude-config-dir is for a second one`],
    ['a settings.json that is the personal one', (w) => ['--apply', ...second(w)], 1,
      (w) => `install-hooks: ${w.file} is the personal ~/.claude/settings.json; --claude-config-dir is for a second one`,
      (w) => { writeFileSync(w.personal, '{}\n'); rmSync(w.file); symlinkSync(w.personal, w.file) }],
    ['a .claude.json that is the personal one', (w) => ['--apply', ...second(w)], 1,
      (w) => `install-hooks: ${w.dir}/.claude.json is the personal ~/.claude.json; --claude-config-dir is for a second one`,
      (w) => { const personal = join(w.home, '.claude.json'); writeFileSync(personal, readFileSync(w.config)); rmSync(w.config); symlinkSync(personal, w.config) }],
    ['a folder with no .claude.json', (w) => ['--apply', ...second(w)], 1,
      (w) => `install-hooks: ${w.dir} has no Agent Inbox registration, so its hooks would do nothing; run \`npm run install:agents -- --apply --claude-config-dir ${w.dir} --project work\` first`,
      (w) => rmSync(w.config)],
    ['a folder with no agent-inbox registration', (w) => ['--apply', '--claude-config-dir', w.dir], 1,
      (w) => `install-hooks: ${w.dir} has no Agent Inbox registration, so its hooks would do nothing; run \`npm run install:agents -- --apply --claude-config-dir ${w.dir}\` first`,
      (w) => writeFileSync(w.config, '{"mcpServers":{"other":{"command":"keep-me"}}}\n')],
    ['a registration fixed to a project, without --project', (w) => ['--apply', '--claude-config-dir', w.dir], 1,
      (w) => `install-hooks: the registration in ${w.dir} is fixed to the project work; pass --project work`],
    ['a registration fixed to another project', (w) => ['--apply', '--claude-config-dir', w.dir, '--project', 'home'], 1,
      (w) => `install-hooks: the registration in ${w.dir} is fixed to the project work, not home; pass --project work`],
    ['--project with a registration that is not fixed', (w) => ['--apply', ...second(w)], 1,
      (w) => `install-hooks: the registration in ${w.dir} is not fixed to a project; run this without --project, or set the folder up again first with \`npm run install:agents -- --apply --claude-config-dir ${w.dir} --project work\``,
      (w) => writeFileSync(w.config, `${JSON.stringify({ mcpServers: { 'agent-inbox': { command: 'node', args: ['/x/mcp-server.js'] } } })}\n`)],
    ['a .claude.json that is not valid JSON', (w) => ['--apply', ...second(w)], 1,
      (w) => `install-hooks: could not read ${w.dir}/.claude.json (it is not valid JSON)`,
      (w) => writeFileSync(w.config, '{"oauthAccount":"secret-value",')],
    ['a settings.json that is not valid JSON (dry run)', (w) => second(w), 1,
      (w) => `install-hooks: ${w.file} is not valid JSON — refusing to touch it`,
      (w) => writeFileSync(w.file, '{"env":{"TOKEN":"secret-value"},')],
    ['a dry run with a registration fixed to another project', (w) => ['--claude-config-dir', w.dir, '--project', 'home'], 1,
      (w) => `install-hooks: the registration in ${w.dir} is fixed to the project work, not home; pass --project work`],
  ]

  it.each(REFUSALS)('refuses %s, changing nothing', (_label, args, code, message, prepare) => {
    const w = work()
    prepare?.(w)
    const before = tree(w.home)

    const r = run(w, args(w))

    expect(r.code, r.err).toBe(code)
    expect(r.out).toBe('')
    expect(r.err).toBe(`${message(w)}\n`)
    expect(r.err).not.toContain('secret-value')
    expect(tree(w.home)).toEqual(before)
  })

  it('refuses a packaged runtime: the second folder needs a source checkout', () => {
    const w = work()
    const runtime = join(w.home, 'runtime-copy')
    mkdirSync(join(runtime, 'scripts'), { recursive: true })
    for (const name of ['install-hooks.sh', 'setup-lock.sh']) writeFileSync(join(runtime, 'scripts', name), readFileSync(join(REPO, 'scripts', name)))
    writeFileSync(join(runtime, 'runtime-manifest.json'), '{}\n')
    const before = tree(w.home)

    const r = run(w, ['--apply', ...second(w)], {}, join(runtime, 'scripts', 'install-hooks.sh'))

    expect(r.code).toBe(1)
    expect(r.err).toBe('install-hooks: a second Claude Code config folder needs a source checkout\n')
    expect(tree(w.home)).toEqual(before)
  })
})

// #466: the host's turns and tools, stamped on the linked session's presence
// row. A stamp never changes what a hook prints or returns.
describe('hook: host stamps (#466)', () => {
  const stamps = (db: ReturnType<typeof openDb>, session = 'mcp-1') => {
    const row = listActivity(db).find((r) => r.session === session)
    return { turn: row?.host_turn_at, idle: row?.host_idle_at, tool: row?.host_tool_at }
  }

  it('a prompt starts a turn and a Stop that does not block ends it, printing exactly what it did before', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    expect(await runHook(['prompt-submit'], ev(), env)).toEqual({ stdout: '' })
    expect(stamps(db)).toMatchObject({ turn: expect.any(String), idle: undefined })
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    expect(stamps(db).idle).toEqual(expect.any(String))
    db.close()
  })

  it('a Stop that blocks keeps the turn open; the continuation\'s Stop ends it', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    replyItem(db, question(db, PROJECT, 'Which pool?', 'mcp-1'), 'tank')
    expect(JSON.parse((await runHook(['stop'], ev(), env)).stdout).decision).toBe('block')
    expect(stamps(db).idle).toBeUndefined()
    expect(await runHook(['stop'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    expect(stamps(db).idle).toEqual(expect.any(String))
    db.close()
  })

  it('idle_prompt ends a turn (an interrupt fires no Stop); a permission prompt does not', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    await runHook(['notification'], ev(), env)
    expect(stamps(db).idle).toBeUndefined()
    expect(await runHook(['notification'], ev({ notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }), env)).toEqual({ stdout: '' })
    expect(stamps(db).idle).toEqual(expect.any(String))
    db.close()
  })

  it('a watch wake starts a turn: the woken turn fires no UserPromptSubmit (#473 review)', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_WATCH_SECS: '4', AGENT_INBOX_WATCH_POLL_MS: '20' })
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const id = question(db, PROJECT, 'Which pool?', 'mcp-1')
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    const idle = stamps(db).idle!
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    expect(stamps(db).turn).toBeUndefined()
    await sleep(5)
    replyItem(db, id, 'tank')
    expect(await running).toMatchObject({ stdout: '', exitCode: 2 })
    expect(stamps(db).turn! > idle).toBe(true)
    db.close()
  })

  it('activity prints nothing, stamps a tool and opens nothing again until a stamp is due', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    const tool = ev({ hook_event_name: 'PostToolUse', tool_name: 'Bash' })
    expect(await runHook(['activity'], tool, env)).toEqual({ stdout: '' })
    const first = stamps(db).tool
    expect(first).toEqual(expect.any(String))
    const marker = join(dirname(dbPath), 'hook-state', `host-${process.ppid}.tool`)
    expect(existsSync(marker)).toBe(true)
    // inside the window the marker answers; the row is not written again
    db.prepare(`UPDATE activity SET host_tool_at = NULL WHERE session = 'mcp-1'`).run()
    expect(await runHook(['activity'], tool, env)).toEqual({ stdout: '' })
    expect(stamps(db).tool).toBeUndefined()
    // a stale marker lets the next one through
    utimesSync(marker, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    await runHook(['activity'], tool, env)
    expect(stamps(db).tool).toEqual(expect.any(String))
    // the session's end removes its marker, so none outlives its Claude Code
    expect(await runHook(['session-end'], ev(), env)).toEqual({ stdout: '' })
    expect(existsSync(marker)).toBe(false)
    db.close()
  })

  it('reads Copilot CLI\'s payloads: host-turn, host-tool, host-idle and host-end, printing nothing (#466 PR 3)', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    // camelCase, as Copilot CLI sends them (no session_id, a numeric timestamp)
    const copilot = (extra: Record<string, unknown>) => JSON.stringify({ sessionId: 'c-1', timestamp: Date.now(), cwd: PROJECT_DIR, ...extra })
    expect(await runHook(['host-turn'], copilot({ prompt: 'run the tests' }), env)).toEqual({ stdout: '' })
    expect(stamps(db)).toMatchObject({ turn: expect.any(String), idle: undefined, tool: undefined })
    expect(await runHook(['host-tool'], copilot({ toolName: 'bash', toolArgs: {} }), env)).toEqual({ stdout: '' })
    expect(stamps(db).tool).toEqual(expect.any(String))
    const marker = join(dirname(dbPath), 'hook-state', `host-${process.ppid}.tool`)
    expect(existsSync(marker)).toBe(true)
    // a retried model call, or a subagent's error, is not the end of the turn
    for (const error of [{ recoverable: true, errorContext: 'model_call' }, { recoverable: false, agentId: 'sub-1' }, {}]) {
      expect(await runHook(['host-error'], copilot(error), env)).toEqual({ stdout: '' })
    }
    expect(stamps(db).idle).toBeUndefined()
    expect(await runHook(['host-error'], copilot({ recoverable: false, errorContext: 'system' }), env)).toEqual({ stdout: '' })
    const fatal = stamps(db).idle
    expect(fatal).toEqual(expect.any(String))
    await sleep(5)
    expect(await runHook(['host-idle'], copilot({ stopReason: 'end_turn', stop_hook_active: false }), env)).toEqual({ stdout: '' })
    expect(stamps(db).idle! > fatal!).toBe(true)
    expect(await runHook(['host-end'], copilot({ reason: 'complete' }), env)).toEqual({ stdout: '' })
    expect(existsSync(marker)).toBe(false)
    db.close()
  })

  it('an unknown subcommand is a silent no-op: what an older hook-cli does with host-*', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    for (const argv of [['host-later'], ['activity', 'nonsense']]) {
      expect(await runHook(argv, ev(), env)).toEqual({ stdout: '' })
    }
    expect(stamps(db)).toEqual({ turn: undefined, idle: undefined, tool: undefined })
    db.close()
  })

  it('stamps nothing with no link, in a reserved folder, or with AGENT_INBOX_HOOKS=0, and survives any stdin', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT, { host_pid: 999_999 })
    for (const sub of ['activity', 'prompt-submit'] as const) expect(await runHook([sub], ev(), env)).toEqual({ stdout: '' })
    expect(stamps(db)).toEqual({ turn: undefined, idle: undefined, tool: undefined })
    linkServer(db, 'mcp-2', PROJECT)
    const cwd = join(scratchDir('hook-reserved-'), '@sessions')
    mkdirSync(cwd)
    expect(await runHook(['activity'], ev({ cwd }), env)).toEqual({ stdout: '' })
    expect(await runHook(['activity'], ev(), { ...env, AGENT_INBOX_HOOKS: '0' })).toEqual({ stdout: '' })
    expect(stamps(db, 'mcp-2').tool).toBeUndefined()
    for (const stdin of ['', 'not json', '[]']) expect(await runHook(['activity'], stdin, env)).toEqual({ stdout: '' })
    db.close()
  })
})

describe('hook: docs contract', () => {
  it('docs/hooks.md documents every subcommand the dispatcher answers to', () => {
    const doc = readFileSync(join(REPO, 'docs', 'hooks.md'), 'utf8')
    for (const sub of SUBCOMMANDS) expect(doc).toContain(`\`${sub}\``)
  })

  it('docs/hooks.md documents every env var the runtime reads', () => {
    const doc = readFileSync(join(REPO, 'docs', 'hooks.md'), 'utf8')
    const src = readFileSync(join(REPO, 'src', 'hook.ts'), 'utf8')
    const vars = [...new Set(src.match(/AGENT_INBOX_[A-Z_]+/g) ?? [])]
    expect(vars.length).toBeGreaterThan(5)
    for (const v of vars) expect(doc).toContain(v)
  })

  it('the hook runtime never reaches past store.ts for the database', () => {
    // prose is stripped first: a comment saying "no sqlite3 CLI here" must not
    // read as a violation (the idiom test/dead-exports.test.ts already uses)
    const code = (f: string): string =>
      readFileSync(join(REPO, 'src', f), 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join('\n')
    for (const f of ['hook.ts', 'hook-cli.ts']) {
      expect(code(f)).not.toMatch(/(?<!better-)sqlite3/) // no CLI shell-out, no raw driver
      expect(code(f)).not.toMatch(/\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b/)
    }
  })
})

// Issue #412: a driver files its approval alerts in the reserved project
// `@sessions`, under the driven agent's own MCP session. No hook reports,
// wakes on or watches one, and a folder that happens to be named like a
// reserved project gets no hook behaviour at all.
describe('hook: reserved projects (#412)', () => {
  const brief = { AGENT_INBOX_WATCH_SECS: '1', AGENT_INBOX_WATCH_POLL_MS: '20' }

  function reservedAsks(db: ReturnType<typeof openDb>): void {
    replyItem(db, question(db, '@sessions', 'Allow copilot to run `npm test`?', 'mcp-1'), 'allow_once')
    const row = waitingRow(db, '@sessions')
    annotateBoardRow(db, row.id, 'allow_once')
  }

  it('never reports an answered @sessions alert raised under its own linked server', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    reservedAsks(db)
    for (const sub of ['stop', 'prompt-submit', 'session-start'] as const) {
      expect(await runHook([sub], ev(), env)).toEqual({ stdout: '' })
    }
    db.close()
  })

  it('watch never wakes for an @sessions alert, waiting at arming or raised later', async () => {
    const { env, dbPath } = freshEnv(brief)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', PROJECT)
    question(db, '@sessions', 'Allow copilot to run `git status`?', 'mcp-1')
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    reservedAsks(db)
    expect(await running).toEqual({ stdout: '' })
    db.close()
  })

  it('does nothing in a folder named @sessions: no backstop, no nudge, no watch', async () => {
    const { env, dbPath } = freshEnv(brief)
    const cwd = join(scratchDir('hook-reserved-'), '@sessions')
    mkdirSync(cwd)
    const db = openDb(dbPath)
    reservedAsks(db)
    expect(await runHook(['notification'], ev({ cwd }), env)).toEqual({ stdout: '' })
    expect(await runHook(['notification-commit', ev({ cwd })], '', env)).toEqual({ stdout: '' })
    for (const sub of ['stop', 'prompt-submit', 'session-start', 'watch'] as const) {
      expect(await runHook([sub], ev({ cwd }), env)).toEqual({ stdout: '' })
    }
    expect(listItems(db).filter((item) => item.agent === 'hook')).toEqual([])
    db.close()
  })
})

// #641: a second Claude Code config folder registers its server fixed to one
// project (`--project <name>`), so its hooks take the same fixed project, in any
// working directory. `--project <name>` comes before the subcommand; without it
// nothing changes.
describe('hook: a fixed project (--project, #641)', () => {
  // a working directory whose own project is `other`
  function otherDir(): string {
    const dir = join(scratchDir('hook-other-'), 'checkout')
    mkdirSync(dir)
    for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/example/other.git']]) {
      const git = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
      if (git.status !== 0) throw new Error(`git ${args[0]} failed: ${git.stderr}`)
    }
    return dir
  }
  const fixed = (sub: string, ...rest: string[]): string[] => ['--project', 'work', sub, ...rest]
  const logLines = (dbPath: string): string[] => {
    const file = join(dirname(dbPath), 'hook.log')
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
  }

  it('stop nudges for an answered question and an answered board row in the fixed project, naming it', async () => {
    const { env, dbPath } = freshEnv()
    const cwd = otherDir()
    const db = openDb(dbPath)
    replyItem(db, question(db, 'work', 'Which pool?'), 'tank')
    const asked = JSON.parse((await runHook(fixed('stop'), ev({ cwd }), env)).stdout) as { decision: string; reason: string }
    expect(asked.decision).toBe('block')
    expect(asked.reason).toContain('in project work')
    expect(asked.reason).toContain('pending({project:"work"})')

    const { env: env2, dbPath: dbPath2 } = freshEnv()
    const db2 = openDb(dbPath2)
    markRowHandled(db2, waitingRow(db2, 'work').id)
    const row = JSON.parse((await runHook(fixed('stop'), ev({ cwd }), env2)).stdout) as { decision: string; reason: string }
    expect(row.decision).toBe('block')
    expect(row.reason).toContain('in project work')
    db.close()
    db2.close()
  })

  it('stop ignores answers in the working directory\'s own project while nothing links the session to it', async () => {
    const { env, dbPath } = freshEnv()
    const cwd = otherDir()
    const db = openDb(dbPath)
    replyItem(db, question(db, 'other', 'Which pool?'), 'tank')
    markRowHandled(db, waitingRow(db, 'other').id)
    // today's scope from a working directory in `other` sees both
    expect(JSON.parse((await runHook(['stop'], ev({ cwd }), env)).stdout).reason).toContain('in project other')
    // fixed to `work`, and no live server of this session registered in `other`: the scope is `work` alone
    expect(await runHook(fixed('stop'), ev({ cwd }), env)).toEqual({ stdout: '' })
    // a live server of this session in `other` adds it, as today: `work` first, then `other`
    linkServer(db, 'mcp-1', 'other')
    replyItem(db, question(db, 'work', 'Which disk?'), 'ssd')
    const both = JSON.parse((await runHook(fixed('stop'), ev({ cwd }), env)).stdout).reason as string
    expect(both).toContain('(1 in project work, 2 in project other)')
    db.close()
  })

  it('session-start and prompt-submit nudge for the fixed project, not the working directory\'s', async () => {
    const { env, dbPath } = freshEnv()
    const cwd = otherDir()
    const db = openDb(dbPath)
    replyItem(db, question(db, 'other', 'Which pool?'), 'tank')
    expect(await runHook(fixed('session-start'), ev({ cwd }), env)).toEqual({ stdout: '' })
    expect(await runHook(fixed('prompt-submit'), ev({ cwd }), env)).toEqual({ stdout: '' })
    replyItem(db, question(db, 'work', 'Which disk?'), 'ssd')
    expect((await runHook(fixed('session-start'), ev({ cwd }), env)).stdout).toContain('in project work')
    const prompt = JSON.parse((await runHook(fixed('prompt-submit'), ev({ cwd }), env)).stdout)
    expect(prompt.hookSpecificOutput.additionalContext).toContain('in project work')
    expect(prompt.hookSpecificOutput.additionalContext).not.toContain('project other')
    db.close()
  })

  it('the notification backstop and its committer file under the fixed project', async () => {
    const { env, dbPath } = freshEnv()
    const cwd = otherDir()
    expect(await runHook(fixed('notification'), ev({ cwd }), env)).toEqual({ stdout: '' })
    expect(await runHook(fixed('notification-commit', ev({ cwd })), '', env)).toEqual({ stdout: '' })
    const items = listItems(openDb(dbPath))
    expect(items.map((i) => [i.project, i.agent, i.title])).toEqual([['work', 'hook', 'Waiting on a permission prompt in work']])
    // the session's next step clears it, in the fixed project
    expect(await runHook(fixed('prompt-submit'), ev({ cwd }), env)).toEqual({ stdout: '' })
    expect(listItems(openDb(dbPath), { status: 'open' })).toEqual([])
  })

  it('the detached committer the notification hook starts carries the fixed project', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOK_GRACE_MS: '150' })
    const cwd = otherDir()
    const child = spawn(process.execPath, ['--import', TSX_LOADER, join(REPO, 'src', 'hook-cli.ts'), ...fixed('notification')], {
      env: { ...process.env, ...env }, cwd: REPO,
    })
    let out = ''
    child.stdout.on('data', (d) => { out += String(d) })
    const closed = new Promise<number | null>((resolve) => child.on('close', resolve))
    child.stdin.end(ev({ cwd }))
    const code = await closed
    expect(code).toBe(0)
    expect(out).toBe('')
    const db = openDb(dbPath)
    const deadline = Date.now() + 9000
    while (listItems(db).length === 0 && Date.now() < deadline) await sleep(100)
    expect(listItems(db).map((i) => [i.project, i.agent])).toEqual([['work', 'hook']])
    db.close()
  }, 15_000)

  it('activity and an idle notification stamp the linked session in a folder whose own project is reserved', async () => {
    const { env, dbPath } = freshEnv()
    const cwd = join(scratchDir('hook-reserved-'), '@sessions')
    mkdirSync(cwd)
    const db = openDb(dbPath)
    linkServer(db, 'mcp-1', 'work')
    const tool = () => listActivity(db).find((r) => r.session === 'mcp-1')?.host_tool_at
    const idle = () => listActivity(db).find((r) => r.session === 'mcp-1')?.host_idle_at
    expect(await runHook(['activity'], ev({ cwd }), env)).toEqual({ stdout: '' })
    expect(tool()).toBeFalsy()
    expect(await runHook(fixed('activity'), ev({ cwd }), env)).toEqual({ stdout: '' })
    expect(tool()).toEqual(expect.any(String))
    expect(await runHook(['notification'], ev({ cwd, notification_type: 'idle_prompt' }), env)).toEqual({ stdout: '' })
    expect(idle()).toBeFalsy()
    expect(await runHook(fixed('notification'), ev({ cwd, notification_type: 'idle_prompt' }), env)).toEqual({ stdout: '' })
    expect(idle()).toEqual(expect.any(String))
    db.close()
  })

  it.each([
    ['a missing name', ['--project']],
    ['an empty name', ['--project', '', 'stop']],
    ['a malformed name', ['--project', 'two words', 'stop']],
    ['a name with a leading dash', ['--project', '-x', 'stop']],
    ['a reserved name', ['--project', '@sessions', 'stop']],
    ['no subcommand after the name', ['--project', 'stop']],
    ['an unknown subcommand after the name', ['--project', 'work', 'nope']],
  ])('%s gives the empty result and one log line, and never blocks the session', async (_label, argv) => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    replyItem(db, question(db, PROJECT, 'Which pool?'), 'tank')
    replyItem(db, question(db, 'work', 'Which disk?'), 'ssd')
    expect(await runHook(argv, ev(), env)).toEqual({ stdout: '' })
    const lines = logLines(dbPath)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/--project/)
    // the value itself is never quoted into the log
    if (argv[1] && argv[1] !== 'stop' && argv[1] !== 'work') expect(lines[0]).not.toContain(argv[1])
    db.close()
  })

  it('a bad --project exits 0 and prints nothing from the real CLI', () => {
    const { env } = freshEnv()
    const r = spawnSync(process.execPath, ['--import', TSX_LOADER, join(REPO, 'src', 'hook-cli.ts'), '--project', 'two words', 'stop'], {
      env: { ...process.env, ...env }, cwd: REPO, input: ev(), encoding: 'utf8',
    })
    expect({ code: r.status, out: r.stdout, err: r.stderr }).toEqual({ code: 0, out: '', err: '' })
  })

  it('AGENT_INBOX_HOOKS=0 still silences it, with nothing logged', async () => {
    const { env, dbPath } = freshEnv({ AGENT_INBOX_HOOKS: '0' })
    expect(await runHook(['--project', 'two words', 'stop'], ev(), env)).toEqual({ stdout: '' })
    expect(await runHook(fixed('stop'), ev(), env)).toEqual({ stdout: '' })
    expect(logLines(dbPath)).toEqual([])
  })
})

// Shared project, task 3.2: a joined project's questions and steps live on the other Mac. This Mac keeps
// a wake mirror (shared_asks), marked answered by the app (task 3.3; here, directly), and seen when this
// session's pending delivers it. The hooks wake a session for its own answered, unseen asks only.
describe('hook: asks in a joined project (shared project, task 3.2)', () => {
  const fast = { AGENT_INBOX_WATCH_SECS: '4', AGENT_INBOX_WATCH_POLL_MS: '20' }
  const brief = { AGENT_INBOX_WATCH_SECS: '1', AGENT_INBOX_WATCH_POLL_MS: '20' }
  const HUB = 'a1b2c3d4'
  const KEY = 'item:0b6c3f2e-4a5d-4e7f-8a9b-0c1d2e3f4a5b'
  // a process id nothing holds (above macOS's largest), for a host or server that is gone
  const GONE_PID = 2 ** 30
  const answered = (db: ReturnType<typeof openDb>, key: string) =>
    markSharedAsks(db, HUB, [{ key, answered: true, revision: 1 }], { listedAt: new Date(Date.now() + 60_000).toISOString() })

  it('Stop blocks for this session\'s answered, unseen ask, and stops once its pending saw it', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
    linkServer(db, 'mcp-1', 'garden')
    recordSharedAsk(db, KEY, 'garden', 'mcp-1')
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    answered(db, KEY)
    const out = JSON.parse((await runHook(['stop'], ev(), env)).stdout)
    expect(out.decision).toBe('block')
    expect(out.reason).toContain('1 response(s) in project garden')
    expect(await runHook(['stop'], ev({ stop_hook_active: true }), env)).toEqual({ stdout: '' })
    seeSharedAnswers(db, 'mcp-1', [KEY])
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    db.close()
  })

  it('Stop does not block for another live session\'s answered ask', async () => {
    const { env, dbPath } = freshEnv()
    const db = openDb(dbPath)
    joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
    linkServer(db, 'mcp-1', 'garden')
    // another Claude Code's session, whose server still runs
    linkServer(db, 'mcp-other', 'garden', { host_pid: GONE_PID })
    recordSharedAsk(db, KEY, 'garden', 'mcp-other')
    answered(db, KEY)
    expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
    db.close()
  })

  it('the watcher wakes when the app marks this session\'s ask answered after it armed', async () => {
    const { env, dbPath } = freshEnv(fast)
    const db = openDb(dbPath)
    joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
    linkServer(db, 'mcp-1', 'garden')
    recordSharedAsk(db, KEY, 'garden', 'mcp-1')
    const running = runHook(['watch'], ev(), env)
    await armed(dbPath)
    await sleep(60)
    answered(db, KEY)
    const result = await running
    expect(result).toMatchObject({ stdout: '', exitCode: 2 })
    expect(result.stderr).toContain('project garden')
    db.close()
  })

  it('the watcher wakes at once for an answer already waiting, and never for another live session\'s', async () => {
    const { env, dbPath } = freshEnv(brief)
    const db = openDb(dbPath)
    joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
    linkServer(db, 'mcp-1', 'garden')
    linkServer(db, 'mcp-other', 'garden', { host_pid: GONE_PID })
    recordSharedAsk(db, KEY, 'garden', 'mcp-other')
    const other = runHook(['watch'], ev(), env)
    await armed(dbPath)
    answered(db, KEY)
    expect(await other).toEqual({ stdout: '' })
    recordSharedAsk(db, 'item:mine', 'garden', 'mcp-1')
    answered(db, 'item:mine')
    expect(await runHook(['watch'], ev(), env)).toMatchObject({ stdout: '', exitCode: 2, stderr: expect.stringContaining('project garden') })
    db.close()
  })

  // PR 3b, ruling 4: a resumed Claude Code session has a new server, and an unlinked one none this hook can see;
  // an answered ask its earlier server made wakes it, once that server is gone. Never another live session's.
  describe('an ask whose session\'s server is gone', () => {
    // a session of an earlier run of this Claude Code: its row is there, its server is not
    const gone = (db: ReturnType<typeof openDb>, session: string) => linkServer(db, session, 'garden', { host_pid: GONE_PID, server_pid: GONE_PID })

    // review of PR 3b, Minor 1: "I've done my part" undone before it was delivered is no answer to wake for
    it('Stop stops blocking once the answer is undone on the other Mac', async () => {
      const { env, dbPath } = freshEnv()
      const db = openDb(dbPath)
      joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
      linkServer(db, 'mcp-1', 'garden')
      recordSharedAsk(db, KEY, 'garden', 'mcp-1')
      recordSharedAsk(db, 'item:old-1', 'garden', 'mcp-old')
      const list = (answered: boolean, revision: number) => markSharedAsks(db, HUB,
        [{ key: KEY, answered, revision }, { key: 'item:old-1', answered, revision }], { listedAt: new Date(Date.now() + 60_000).toISOString() })
      list(true, 1)
      expect(JSON.parse((await runHook(['stop'], ev(), env)).stdout).reason).toContain('2 response(s) in project garden')
      list(false, 2)
      expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
      db.close()
    })

    it('Stop blocks a resumed session for it, and stops once that session\'s pending saw it', async () => {
      const { env, dbPath } = freshEnv()
      const db = openDb(dbPath)
      joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
      gone(db, 'mcp-old')
      linkServer(db, 'mcp-new', 'garden')
      recordSharedAsk(db, KEY, 'garden', 'mcp-old')
      // and one whose session left no row at all
      recordSharedAsk(db, 'item:no-row', 'garden', 'mcp-unknown')
      expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
      markSharedAsks(db, HUB, [{ key: KEY, answered: true, revision: 1 }, { key: 'item:no-row', answered: true, revision: 1 }],
        { listedAt: new Date(Date.now() + 60_000).toISOString() })
      const out = JSON.parse((await runHook(['stop'], ev(), env)).stdout)
      expect(out.decision).toBe('block')
      expect(out.reason).toContain('2 response(s) in project garden')
      seeSharedAnswers(db, 'mcp-new', [KEY, 'item:no-row'])
      expect(await runHook(['stop'], ev(), env)).toEqual({ stdout: '' })
      db.close()
    })

    it('Stop blocks an unlinked session for one in its project', async () => {
      const { env, dbPath } = freshEnv()
      const db = openDb(dbPath)
      joinProject(db, PROJECT, HUB, 'studio', 'garden', 'ab12cd34ef567890')
      recordSharedAsk(db, KEY, PROJECT, 'mcp-old')
      answered(db, KEY)
      const out = JSON.parse((await runHook(['stop'], ev(), env)).stdout)
      expect(out.decision).toBe('block')
      expect(out.reason).toContain(`project ${PROJECT}`)
      db.close()
    })

    it('the watcher of a resumed session wakes when it is answered after it armed', async () => {
      const { env, dbPath } = freshEnv(fast)
      const db = openDb(dbPath)
      joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
      gone(db, 'mcp-old')
      linkServer(db, 'mcp-new', 'garden')
      recordSharedAsk(db, KEY, 'garden', 'mcp-old')
      const running = runHook(['watch'], ev(), env)
      await armed(dbPath)
      await sleep(60)
      answered(db, KEY)
      const result = await running
      expect(result).toMatchObject({ stdout: '', exitCode: 2 })
      expect(result.stderr).toContain('project garden')
      db.close()
    })

    it('an unlinked watcher waits on it, and wakes when it is answered', async () => {
      const { env, dbPath } = freshEnv(fast)
      const db = openDb(dbPath)
      joinProject(db, PROJECT, HUB, 'studio', 'garden', 'ab12cd34ef567890')
      recordSharedAsk(db, KEY, PROJECT, 'mcp-old')
      const running = runHook(['watch'], ev(), env)
      await armed(dbPath)
      await sleep(60)
      answered(db, KEY)
      const result = await running
      expect(result).toMatchObject({ stdout: '', exitCode: 2 })
      expect(result.stderr).toContain(`project ${PROJECT}`)
      db.close()
    })
  })
})
