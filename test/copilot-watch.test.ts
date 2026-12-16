import { describe, expect, it, vi } from 'vitest'
import {
  getItem, insertItem, markReplySeen, openDb, replyItem, resolveItem,
  upsertBoard, getBoard, annotateBoardRow, markRowHandled, markAnnotationDelivered,
  archiveBoard, advanceBoardRow, snoozeBoardRow, snoozeItem, stopBoardRowWatch, stopItemWatch,
  upsertActivity, endActivity, listActivity, sendSessionMessage, withdrawSessionMessage, ackMessage, holdMessageWatch,
  releaseMessageWatch, touchActivity, upsertPerson,
} from '../src/store.js'
import {
  boardResponseState, copilotWatchLaunch, opencodeMessageWatchLaunch, opencodeWatchLaunch, wakeHost, waitForQuestionResponse, waitForBoardResponse, watchTimeoutMs, waitForSessionMessage,
} from '../src/watch.js'
import { inferAgent } from '../src/infer.js'
import { joinProject, markSharedAsks, recordSharedAsk } from '../src/shared-local.js'
import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { EventEmitter } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpServer } from '../src/mcp.js'
import { quietPlace } from './quiet-place.js'
import { scratchDir } from './scratch.js'

const AGENT = { project: 'agent-inbox', stream: 'main', agent: 'copilot' } as const

function fresh() {
  return openDb(join(scratchDir('copilot-watch-'), 'inbox.db'))
}

function waitingRow(db: ReturnType<typeof openDb>, label = 'Upload') {
  const before = getBoard(db, AGENT.project, 'Release')
  upsertBoard(db, {
    ...AGENT, title: 'Release', expectedVersion: before?.revision,
    rows: [
      ...(before?.rows.map(({ label, status, revision }) => ({ label, status, revision })) ?? []),
      { label, status: 'blocked', action_owner: 'task' },
    ],
  })
  return getBoard(db, AGENT.project, 'Release')!.rows.find((row) => row.label === label)!
}

describe('waitForQuestionResponse', () => {
  it('returns reply for the exact item when its Inbox answer lands', async () => {
    const db = fresh()
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'which?' })
    const waiting = waitForQuestionResponse(db, id, { pollMs: 10, timeoutMs: 1_000 })
    setTimeout(() => replyItem(db, id, 'the second one'), 30)
    await expect(waiting).resolves.toBe('reply')
    db.close()
  })

  it('does not wake for a different answered question', async () => {
    const db = fresh()
    const target = insertItem(db, { ...AGENT, kind: 'question', title: 'target' })
    const other = insertItem(db, { ...AGENT, kind: 'question', title: 'other' })
    const waiting = waitForQuestionResponse(db, target, { pollMs: 10, timeoutMs: 1_000 })
    setTimeout(() => replyItem(db, other, 'not for you'), 20)
    setTimeout(() => resolveItem(db, target), 60)
    await expect(waiting).resolves.toBe('closed')
    db.close()
  })

  it('still wakes after a sibling process stamped the reply as seen', async () => {
    const db = fresh()
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'which?' })
    replyItem(db, id, 'the second one')
    const item = getItem(db, id)!
    markReplySeen(db, id, item.replied_at)
    await expect(waitForQuestionResponse(db, id, { pollMs: 10, timeoutMs: 100 })).resolves.toBe('reply')
    db.close()
  })

  it('returns closed when the target is resolved or missing', async () => {
    const db = fresh()
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'which?' })
    resolveItem(db, id)
    await expect(waitForQuestionResponse(db, id, { pollMs: 10, timeoutMs: 100 })).resolves.toBe('closed')
    await expect(waitForQuestionResponse(db, 'missing', { pollMs: 10, timeoutMs: 100 })).resolves.toBe('closed')
    db.close()
  })

  it('times out without claiming an answer arrived', async () => {
    const db = fresh()
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'which?' })
    await expect(waitForQuestionResponse(db, id, { pollMs: 10, timeoutMs: 30 })).resolves.toBe('timeout')
    db.close()
  })
})

describe('waitForBoardResponse', () => {
  it.each(['annotation', 'handled'] as const)('wakes for the exact row %s, without stamping pickup', async (response) => {
    const db = fresh()
    const row = waitingRow(db)
    const waiting = waitForBoardResponse(db, row.id, row.action_version, { pollMs: 10, timeoutMs: 1_000 })
    const timer = setTimeout(() => {
      if (response === 'annotation') annotateBoardRow(db, row.id, 'Continue')
      else markRowHandled(db, row.id)
    }, 20)
    await expect(waiting).resolves.toBe('reply')
    clearTimeout(timer)
    const answered = getBoard(db, AGENT.project, 'Release')!.rows[0]!
    expect(answered.annotation_seen_at).toBeNull()
    expect(answered.handled_seen_at).toBeNull()
    db.close()
  })

  it('does not wake for another row', async () => {
    const db = fresh()
    const target = waitingRow(db)
    const other = waitingRow(db, 'Choose date')
    annotateBoardRow(db, other.id, 'Tomorrow')
    await expect(waitForBoardResponse(db, target.id, target.action_version, { pollMs: 5, timeoutMs: 20 }))
      .resolves.toBe('timeout')
    db.close()
  })

  it('still wakes after a sibling has received the answer', async () => {
    const db = fresh()
    const row = waitingRow(db)
    annotateBoardRow(db, row.id, 'Continue')
    const answered = getBoard(db, AGENT.project, 'Release')!.rows[0]!
    markAnnotationDelivered(db, row.id, answered.annotated_at, 'sibling')
    await expect(waitForBoardResponse(db, row.id, row.action_version)).resolves.toBe('reply')
    db.close()
  })

  it('does not confuse a later action on the same row with the watched request', async () => {
    const db = fresh()
    const row = waitingRow(db)
    const board = getBoard(db, AGENT.project, 'Release')!
    advanceBoardRow(db, {
      project: AGENT.project, title: board.title, label: row.label,
      expectedBoardVersion: board.revision, expectedRevision: row.revision,
      note: 'A new release is ready.', next_step: 'Upload the next build.', action_owner: 'task', impact: 'Makes it available.',
    })
    annotateBoardRow(db, row.id, 'Answer to the next action')
    await expect(waitForBoardResponse(db, row.id, row.action_version)).resolves.toBe('closed')
    db.close()
  })

  it('stands down when the board is archived or the row is absent', async () => {
    const db = fresh()
    const row = waitingRow(db)
    const board = getBoard(db, AGENT.project, 'Release')!
    archiveBoard(db, board.id, board.revision)
    await expect(waitForBoardResponse(db, row.id, row.action_version)).resolves.toBe('closed')
    await expect(waitForBoardResponse(db, 'missing', 1)).resolves.toBe('closed')
    db.close()
  })
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const WATCH_CLI = fileURLToPath(new URL('../src/watch-cli.ts', import.meta.url))
const STOPPED = 'Agent Inbox: the human asked you to stop waiting; do not re-arm. Their answer will arrive via pending().\n'

// The real CLI through Node's own tsx loader, so `during` runs while it waits.
async function runWatchCli(args: string[], env: Record<string, string>, during?: () => void) {
  const started = Date.now()
  const child = spawn(process.execPath, ['--import', 'tsx', WATCH_CLI, ...args], {
    env: { ...process.env, AGENT_INBOX_WATCH_POLL_MS: '50', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  during?.()
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  return { code, stdout, stderr, elapsedMs: Date.now() - started }
}

// Issue #217 — a timeout is not an answer, so every timeout costs the agent a
// full model turn just to re-arm. The wait now grows with the ask's own age,
// and the human can stop it or ask it to wait quietly until a time.
describe('answer-watcher backoff (#217)', () => {
  it('doubles from 30 minutes on each re-arm of an unchanged ask, capped at 4 hours', () => {
    const start = '2026-10-19T12:00:00.000Z'
    const waits: number[] = []
    let waited = 0
    for (let rearm = 0; rearm < 6; rearm++) {
      const wait = watchTimeoutMs(start, Date.parse(start) + waited)
      waits.push(wait / MINUTE)
      waited += wait
    }
    expect(waits).toEqual([30, 60, 120, 240, 240, 240])
  })

  it('starts a fresh, unknown, future-dated or sub-minute-old ask at 30 minutes', () => {
    const now = Date.parse('2026-10-19T12:00:00.000Z')
    expect(watchTimeoutMs(undefined, now)).toBe(30 * MINUTE)
    expect(watchTimeoutMs('not a date', now)).toBe(30 * MINUTE)
    expect(watchTimeoutMs(new Date(now + HOUR).toISOString(), now)).toBe(30 * MINUTE)
    expect(watchTimeoutMs(new Date(now - MINUTE + 1).toISOString(), now)).toBe(30 * MINUTE)
  })

  it('a watcher with no forced timeout waits as long as its ask has already waited, plus 30 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.parse('2026-10-19T12:00:00.000Z')
    vi.setSystemTime(start)
    const db = fresh()
    try {
      const id = insertItem(db, { ...AGENT, kind: 'question', title: 'which?' })
      vi.setSystemTime(start + 2 * HOUR)
      let settled: string | undefined
      const waiting = waitForQuestionResponse(db, id, { pollMs: 5 }).then((result) => (settled = result))
      vi.setSystemTime(start + 4 * HOUR + 29 * MINUTE)
      await sleep(40)
      expect(settled).toBeUndefined()
      vi.setSystemTime(start + 4 * HOUR + 30 * MINUTE)
      await expect(waiting).resolves.toBe('timeout')
    } finally {
      db.close()
      vi.useRealTimers()
    }
  })
})

describe('the human stops a watcher (#217)', () => {
  it('ends a question watcher at once, including one already waiting, while an answer still wins', async () => {
    const db = fresh()
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'which?' })
    const waiting = waitForQuestionResponse(db, id, { pollMs: 10, timeoutMs: 5_000 })
    setTimeout(() => stopItemWatch(db, id, null), 30)
    await expect(waiting).resolves.toBe('stopped')
    await expect(waitForQuestionResponse(db, id, { pollMs: 10, timeoutMs: 5_000 })).resolves.toBe('stopped')
    replyItem(db, id, 'the second one')
    await expect(waitForQuestionResponse(db, id, { pollMs: 10, timeoutMs: 5_000 })).resolves.toBe('reply')
    db.close()
  })

  it.each(['stop until', 'snooze'] as const)('waits quietly past its own timeout through a %s, and an answer still ends it', async (kind) => {
    const db = fresh()
    const defer = (id: string, until: string) => kind === 'snooze' ? snoozeItem(db, id, until) : stopItemWatch(db, id, until)
    const quiet = insertItem(db, { ...AGENT, kind: 'question', title: 'quiet' })
    const until = new Date(Date.now() + 300).toISOString()
    expect(defer(quiet, until)).toBe(true)
    await expect(waitForQuestionResponse(db, quiet, { pollMs: 10, timeoutMs: 20 })).resolves.toBe('timeout')
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(until))

    const answered = insertItem(db, { ...AGENT, kind: 'question', title: 'answered' })
    expect(defer(answered, new Date(Date.now() + HOUR).toISOString())).toBe(true)
    const started = Date.now()
    const waiting = waitForQuestionResponse(db, answered, { pollMs: 10, timeoutMs: 20 })
    setTimeout(() => replyItem(db, answered, 'done'), 80)
    await expect(waiting).resolves.toBe('reply')
    expect(Date.now() - started).toBeLessThan(5_000)
    db.close()
  })

  it('ends only the stopped row action; the next ask on the row watches again, and the Claude hook still waits', async () => {
    const db = fresh()
    const row = waitingRow(db)
    let board = getBoard(db, AGENT.project, 'Release')!
    expect(stopBoardRowWatch(db, row.id, null, row.revision, board.revision)).toBe(true)
    await expect(waitForBoardResponse(db, row.id, row.action_version, { pollMs: 5, timeoutMs: 1_000 })).resolves.toBe('stopped')
    // The hook's watch never wakes on a timeout, so it has nothing to stop: it
    // keeps the ask open and an answer still wakes Claude.
    expect(boardResponseState(db, row.id, row.action_version)).toBeUndefined()

    board = getBoard(db, AGENT.project, 'Release')!
    advanceBoardRow(db, {
      project: AGENT.project, title: board.title, label: row.label,
      expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision,
      note: 'A new release is ready.', next_step: 'Upload the next build.', action_owner: 'task', impact: 'Makes it available.',
    })
    await expect(waitForBoardResponse(db, row.id, row.action_version + 1, { pollMs: 5, timeoutMs: 20 })).resolves.toBe('timeout')

    board = getBoard(db, AGENT.project, 'Release')!
    const next = board.rows[0]!
    const until = new Date(Date.now() + 300).toISOString()
    expect(snoozeBoardRow(db, next.id, until, next.revision, board.revision)).toBe(true)
    await expect(waitForBoardResponse(db, next.id, next.action_version, { pollMs: 10, timeoutMs: 20 })).resolves.toBe('timeout')
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(until))
    db.close()
  })

  // A "back in a while" promise is kept from when the human made it: a running
  // watcher's day-long ceiling counts from that choice, not from its launch.
  it('honours a "back tomorrow" chosen hours after launch, while a long snooze still rechecks a day after launch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.parse('2026-10-19T12:00:00.000Z')
    vi.setSystemTime(start)
    const db = fresh()
    try {
      const back = insertItem(db, { ...AGENT, kind: 'question', title: 'back tomorrow' })
      const snoozed = insertItem(db, { ...AGENT, kind: 'question', title: 'snoozed a week' })
      let backResult: string | undefined
      let snoozeResult: string | undefined
      const backWaiting = waitForQuestionResponse(db, back, { pollMs: 5, timeoutMs: 4 * HOUR }).then((result) => (backResult = result))
      void waitForQuestionResponse(db, snoozed, { pollMs: 5, timeoutMs: 4 * HOUR }).then((result) => (snoozeResult = result))
      await sleep(20)
      vi.setSystemTime(start + 3 * HOUR)
      expect(stopItemWatch(db, back, new Date(start + 27 * HOUR).toISOString())).toBe(true)
      expect(snoozeItem(db, snoozed, new Date(start + 7 * 24 * HOUR).toISOString())).toBe(true)
      vi.setSystemTime(start + 24 * HOUR + MINUTE)
      await sleep(40)
      expect(backResult).toBeUndefined()
      expect(snoozeResult).toBe('timeout')
      vi.setSystemTime(start + 27 * HOUR)
      await expect(backWaiting).resolves.toBe('timeout')
    } finally {
      db.close()
      vi.useRealTimers()
    }
  })

  // The upgrade window: an older server's re-block or board_advance knows
  // nothing of the stop, and must not hand the next action a stop the human
  // never chose. This is origin/main's beginNewRowAction statement.
  it('the next action an older server starts is watched again, not stopped', async () => {
    const dbPath = join(scratchDir('copilot-watch-older-'), 'custom.db')
    const db = openDb(dbPath)
    const row = waitingRow(db)
    const board = getBoard(db, AGENT.project, 'Release')!
    expect(stopBoardRowWatch(db, row.id, null, row.revision, board.revision)).toBe(true)
    const older = new Database(dbPath)
    const now = new Date().toISOString()
    older.prepare(`UPDATE board_rows
                      SET note = '', next_step = '', action_owner = NULL, impact = '', next_after = '', options = NULL,
                          annotation = NULL, annotation_kind = NULL, annotated_at = NULL, annotation_seen_at = NULL,
                          annotation_seen_by = NULL, handled_at = NULL, handled_seen_at = NULL, handled_seen_by = NULL,
                          snoozed_until = NULL, outcome = '', outcome_at = NULL, action_started_at = ?, action_version = ?,
                          revision = revision + 1, history = ?, updated_at = ?
                    WHERE id = ?`).run(now, row.action_version + 1, '[]', now, row.id)
    older.close()
    expect(await runWatchCli(['--row', row.id, String(row.action_version + 1), dbPath], { AGENT_INBOX_WATCH_TIMEOUT_MS: '1000' }))
      .toMatchObject({ code: 124, stdout: '', stderr: 'Agent Inbox watcher timed out.\n' })
    db.close()
  }, 20_000)

  it('the CLI exits 3 with a do-not-re-arm line for a stopped ask, and keeps the timeout exit', async () => {
    const dbPath = join(scratchDir('copilot-watch-stop-'), 'custom.db')
    const db = openDb(dbPath)
    const stopped = insertItem(db, { ...AGENT, kind: 'question', title: 'stopped' })
    stopItemWatch(db, stopped, null)
    expect(await runWatchCli([stopped, dbPath], {})).toMatchObject({ code: 3, stdout: STOPPED, stderr: '' })

    const row = waitingRow(db)
    const board = getBoard(db, AGENT.project, 'Release')!
    stopBoardRowWatch(db, row.id, null, row.revision, board.revision)
    expect(await runWatchCli(['--row', row.id, String(row.action_version), dbPath], {}))
      .toMatchObject({ code: 3, stdout: STOPPED, stderr: '' })

    const waiting = insertItem(db, { ...AGENT, kind: 'question', title: 'waiting' })
    expect(await runWatchCli([waiting, dbPath], { AGENT_INBOX_WATCH_TIMEOUT_MS: '1000' }))
      .toMatchObject({ code: 124, stdout: '', stderr: 'Agent Inbox watcher timed out.\n' })
    db.close()
  }, 20_000)

  it('the CLI outlives its own timeout through a "back in a while" and exits promptly on the answer', async () => {
    const dbPath = join(scratchDir('copilot-watch-defer-'), 'custom.db')
    const db = openDb(dbPath)
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'deferred' })
    stopItemWatch(db, id, new Date(Date.now() + 20_000).toISOString())
    const result = await runWatchCli([id, dbPath], { AGENT_INBOX_WATCH_TIMEOUT_MS: '1000' }, () => {
      setTimeout(() => replyItem(db, id, 'back now'), 3_000)
    })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('Call pending()')
    expect(result.elapsedMs).toBeGreaterThanOrEqual(3_000)
    expect(result.elapsedMs).toBeLessThan(10_000)
    db.close()
  }, 20_000)
})

describe('copilotWatchLaunch', () => {
  it('returns a detached-background launch contract with shell-safe paths', () => {
    const options = {
      execPath: "/Node 24/bin/node's",
      execArgv: [],
      moduleUrl: 'file:///repo%20path/dist/watch.js',
      dbPath: '/custom db/inbox.db',
    }
    const launch = copilotWatchLaunch('item-1', options)
    expect(launch).toEqual({
      shell_command: `'/Node 24/bin/node'\\''s' '/repo path/dist/watch-cli.js' 'item-1' '/custom db/inbox.db'`,
      mode: 'async',
      detach: true,
      shell_id: expect.stringMatching(/^agent-inbox-item-1-[0-9a-f]{8}$/),
      timeout_seconds: 1800,
      on_completion: 'Call pending() immediately, act on the reply, then resolve the question. '
        + 'A timeout (exit 124) is not an answer: if still waiting, launch this same shell_command again under a new shell_id '
        + '(this one plus -2, then -3, …); it waits longer each time. '
        + 'Exit 3 means the human asked you to stop waiting: do not re-arm; their answer still arrives through pending() or chat.',
    })
    // Issue #489: Copilot refuses a used shellId even after that command finished.
    expect(launch.on_completion).not.toContain('re-run this same command')
    const again = copilotWatchLaunch('item-1', options)
    expect(again.shell_command).toBe(launch.shell_command)
    expect(again.shell_id).not.toBe(launch.shell_id)
  })

  it('includes the exact board action and response project in a row launch contract', () => {
    const launch = copilotWatchLaunch('row-1', {
      execPath: '/node', execArgv: [], moduleUrl: 'file:///repo/dist/watch.js',
      dbPath: '/custom db/inbox.db', rowActionVersion: 2, project: 'another-project',
    })
    expect(launch.shell_command).toBe("'/node' '/repo/dist/watch-cli.js' '--row' 'row-1' '2' '/custom db/inbox.db'")
    expect(launch.shell_id).toMatch(/^agent-inbox-row-row-1-2-[0-9a-f]{8}$/)
    expect(copilotWatchLaunch('row-1', { rowActionVersion: 2 }).shell_id).not.toBe(launch.shell_id)
    expect(launch.on_completion).toContain('pending({project:"another-project"})')
    expect(launch.on_completion).toContain('outcome')
    expect(launch.on_completion).toContain('re-arm with board_get({title, watch:true}); it waits longer each time')
    expect(launch.on_completion).toContain('Exit 3 means the human asked you to stop waiting: do not re-arm')
  })

  it('opencode gets the same command with background: true and none of Copilot\'s launch fields (#704)', () => {
    const options = {
      execPath: "/Node 24/bin/node's", execArgv: [], moduleUrl: 'file:///repo%20path/dist/watch.js', dbPath: '/custom db/inbox.db',
    }
    const copilot = copilotWatchLaunch('item-1', options)
    const launch = opencodeWatchLaunch('item-1', options)
    expect(launch).toEqual({
      shell_command: copilot.shell_command,
      background: true,
      on_completion: 'Call pending() immediately, act on the reply, then resolve the question. '
        + 'A timeout (exit 124) is not an answer: if still waiting, run this same shell_command again with background: true; it waits longer each time. '
        + 'Exit 3 means the human asked you to stop waiting: do not re-arm; their answer still arrives through pending() or chat.',
    })
    for (const field of ['shell_id', 'mode', 'detach', 'timeout_seconds']) expect(launch).not.toHaveProperty(field)
    expect(launch.on_completion).not.toContain('shell_id')
    expect(opencodeWatchLaunch('item-1', options).shell_command).toBe(launch.shell_command)
  })

  it('an opencode row contract names the exact action and the response project, and rejects a bad version', () => {
    const launch = opencodeWatchLaunch('row-1', {
      execPath: '/node', execArgv: [], moduleUrl: 'file:///repo/dist/watch.js',
      dbPath: '/custom db/inbox.db', rowActionVersion: 2, project: 'another-project',
    })
    expect(launch.shell_command).toBe("'/node' '/repo/dist/watch-cli.js' '--row' 'row-1' '2' '/custom db/inbox.db'")
    expect(launch.on_completion).toContain('pending({project:"another-project"})')
    expect(launch.on_completion).toContain('re-arm with board_get({title, watch:true}); it waits longer each time')
    expect(launch.on_completion).toContain('Exit 3 means the human asked you to stop waiting: do not re-arm')
    expect(Object.keys(launch)).toEqual(['shell_command', 'background', 'on_completion'])
    expect(() => opencodeWatchLaunch('row-1', { rowActionVersion: 0 })).toThrow('rowActionVersion must be a positive safe integer')
  })

  it('names the database by an absolute path: a relative one is resolved against the server\'s folder, an absolute one is untouched (#704)', () => {
    const base = { execPath: '/node', execArgv: [], moduleUrl: 'file:///repo/dist/watch.js' }
    for (const launch of [copilotWatchLaunch, opencodeWatchLaunch]) {
      expect(launch('item-1', { ...base, dbPath: '/var/data/../data/inbox.db' }).shell_command)
        .toBe("'/node' '/repo/dist/watch-cli.js' 'item-1' '/var/data/../data/inbox.db'")
      expect(launch('item-1', { ...base, dbPath: 'rel dir/inbox.db' }).shell_command)
        .toBe(`'/node' '/repo/dist/watch-cli.js' 'item-1' '${resolve('rel dir/inbox.db')}'`)
    }
    expect(opencodeMessageWatchLaunch('s', [], { ...base, dbPath: 'inbox.db' }).shell_command)
      .toBe(`'/node' '/repo/dist/watch-cli.js' '--messages' 's' '${resolve('inbox.db')}'`)
    const saved = process.env['AGENT_INBOX_DB']
    process.env['AGENT_INBOX_DB'] = 'from-env.db'
    try {
      expect(copilotWatchLaunch('item-1', base).shell_command).toContain(`'${resolve('from-env.db')}'`)
    } finally {
      if (saved === undefined) delete process.env['AGENT_INBOX_DB']
      else process.env['AGENT_INBOX_DB'] = saved
    }
  })

  it('wakeHost names the two hosts that are handed a contract', () => {
    expect([wakeHost('copilot'), wakeHost('opencode'), wakeHost('claude-code'), wakeHost('unknown'), wakeHost('aider')])
      .toEqual(['copilot', 'opencode', null, null, null])
  })

  it('the CLI can watch a board row in the explicit database', async () => {
    const dbPath = join(scratchDir('copilot-row-watch-cli-'), 'custom.db')
    const db = openDb(dbPath)
    const row = waitingRow(db)
    markRowHandled(db, row.id)
    const entry = fileURLToPath(new URL('../src/watch-cli.ts', import.meta.url))
    const child = spawn('npx', ['tsx', entry, '--row', row.id, String(row.action_version), dbPath], {
      env: { ...process.env, AGENT_INBOX_WATCH_TIMEOUT_MS: '1000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    expect(code, stderr).toBe(0)
    expect(stdout).toContain('Call pending()')
    expect(getBoard(db, AGENT.project, 'Release')!.rows[0]!.handled_seen_at).toBeNull()
    db.close()
  })

  it.each(['0', '-1', '01', '2x', '9007199254740992'])('the CLI refuses action version %s before opening a database', (version) => {
    const dbPath = join(scratchDir('copilot-watch-invalid-'), 'must-not-exist.db')
    const entry = fileURLToPath(new URL('../src/watch-cli.ts', import.meta.url))
    const result = spawnSync(process.execPath, ['--import', 'tsx', entry, '--row', 'row-1', version, dbPath], {
      encoding: 'utf8', timeout: 5_000,
    })
    expect(result.status, result.stderr).toBe(64)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('usage:')
    expect(existsSync(dbPath)).toBe(false)
  })

  it('the CLI watches the explicit non-default database path', async () => {
    const dbPath = join(scratchDir('copilot-watch-cli-'), 'custom.db')
    const db = openDb(dbPath)
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'which?' })
    const entry = fileURLToPath(new URL('../src/watch-cli.ts', import.meta.url))
    const child = spawn('npx', ['tsx', entry, id, dbPath], {
      env: {
        ...process.env,
        AGENT_INBOX_DB: join(tmpdir(), 'deliberately-wrong.db'),
        AGENT_INBOX_WATCH_POLL_MS: '10',
        AGENT_INBOX_WATCH_TIMEOUT_MS: '1000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    setTimeout(() => replyItem(db, id, 'the second one'), 50)
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    expect(code, stderr).toBe(0)
    expect(stdout).toContain('Call pending()')
    db.close()
  })
})

// Shared project (fix round 1 of task 2.2): a session watches only asks of its own person. The owner's
// stdio server speaks for the owner, so a friend's blocked step on the owner's plan gets no watch.
describe('board_get({watch:true}) watches only the caller\'s own person\'s steps', () => {
  it('hands out no watch for a friend\'s blocked step on the owner\'s plan', async () => {
    const db = fresh()
    const events: EventEmitter = process
    const listeners = new Map((['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const).map((signal) => [signal, events.listeners(signal)]))
    const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
    const client = new Client({ name: 'copilot', version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    }
    const ask = (label: string) => ({ label, status: 'blocked', note: 'Human input is required.', next_step: 'Do it.', action_owner: 'task', impact: 'Unblocks it.' })
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      await call('register', { project: 'garden' })
      await call('board_upsert', { title: 'Beds', rows: [ask('Owner step')] })
      const friend = upsertPerson(db, 'friend@example.com', 'Friend')
      const before = getBoard(db, 'garden', 'Beds')!
      upsertBoard(db, {
        project: 'garden', stream: `${friend}/b`, agent: 'claude-code', title: 'Beds', person: friend, expectedVersion: before.revision,
        rows: [{ label: 'Friend step', status: 'blocked', action_owner: 'task', note: 'n', next_step: 'Do it.' }],
      })
      const read = await call('board_get', { title: 'Beds', watch: true })
      expect(read.rows.map((row: { label: string }) => row.label).sort()).toEqual(['Friend step', 'Owner step'])
      expect(read.watches.map((watch: { label: string }) => watch.label)).toEqual(['Owner step'])
    } finally {
      await client.close()
      await server.close()
      for (const [signal, before] of listeners) {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      }
      db.close()
    }
  })
})

// The Copilot app's Projects and sessions connect as `github/autopilot`, a name with no
// "copilot" in it, and so got no watcher: an Inbox answer never woke them.
describe('the Copilot app (github/autopilot) gets the Copilot watch contract', () => {
  it('hands a watch to its question flag, blocked board rows and board_get({watch:true})', async () => {
    const db = fresh()
    const events: EventEmitter = process
    const listeners = new Map((['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const).map((signal) => [signal, events.listeners(signal)]))
    const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
    const client = new Client({ name: 'github/autopilot', version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    }
    const ask = (label: string) => ({ label, status: 'blocked', note: 'Human input is required.', next_step: 'Do it.', action_owner: 'task', impact: 'Unblocks it.' })
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      await call('register', { project: 'garden' })
      const flagged = await call('flag', { kind: 'question', title: 'Plant tomatoes?', detail: 'The bed is ready.', next_step: 'Choose one.', action_owner: 'decision', impact: 'Sets the bed.', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] })
      expect(flagged.watch).toMatchObject({ mode: 'async', detach: true })
      expect(flagged.watch.shell_command).toContain(flagged.id)
      const upserted = await call('board_upsert', { title: 'Beds', rows: [ask('Owner step')] })
      expect(upserted.watches.map((watch: { label: string }) => watch.label)).toEqual(['Owner step'])
      const read = await call('board_get', { title: 'Beds', watch: true })
      expect(read.watches.map((watch: { label: string }) => watch.label)).toEqual(['Owner step'])
    } finally {
      await client.close()
      await server.close()
      for (const [signal, before] of listeners) {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      }
      db.close()
    }
  })
})

// The contract the MCP server hands out sizes the same wait the watcher will
// take, from the ask's age on an injected clock, so a re-arm reports it too.
describe('Copilot watch contracts size their wait (#217)', () => {
  it('re-arms an unchanged row with a longer wait, honours quiet time up to a day, and skips a stopped row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.parse('2026-10-19T12:00:00.000Z')
    vi.setSystemTime(start)
    const db = fresh()
    const events: EventEmitter = process
    const listeners = new Map((['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const).map((signal) => [signal, events.listeners(signal)]))
    const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
    const client = new Client({ name: 'copilot', version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    }
    const ask = (label: string) => ({
      label, status: 'blocked', note: 'Human input is required.', next_step: 'Do it.',
      action_owner: 'task', impact: 'Unblocks the release.',
    })
    const waits = async () => ((await call('board_get', { title: 'Release', watch: true })).watches as Array<{ label: string; timeout_seconds: number }>)
      .map((watch) => [watch.label, watch.timeout_seconds])
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      await call('register', { project: 'backoff' })
      const created = await call('board_upsert', { title: 'Release', rows: [ask('Upload'), ask('Sign')] })
      expect(created.watches.map((watch: { timeout_seconds: number }) => watch.timeout_seconds)).toEqual([1800, 1800])

      vi.setSystemTime(start + 90 * MINUTE)
      expect(await waits()).toEqual([['Upload', 7200], ['Sign', 7200]])
      vi.setSystemTime(start + 10 * HOUR)
      expect(await waits()).toEqual([['Upload', 14400], ['Sign', 14400]])

      const board = getBoard(db, 'backoff', 'Release')!
      const [upload, sign] = board.rows
      expect(stopBoardRowWatch(db, upload!.id, null, upload!.revision, board.revision)).toBe(true)
      expect(snoozeBoardRow(db, sign!.id, new Date(start + 58 * HOUR).toISOString(), sign!.revision, board.revision)).toBe(true)
      expect(await waits()).toEqual([['Sign', 24 * 3600]])

      // A new ask on the stopped row starts fresh, not from the old action's start.
      const current = getBoard(db, 'backoff', 'Release')!
      expect(current.rows.map((row) => row.action_agent)).toEqual(['copilot', 'copilot'])
      const advanced = await call('board_advance', {
        title: 'Release', label: 'Upload', board_version: current.revision, expected_revision: current.rows[0]!.revision,
        note: 'The signed build is ready.', next_step: 'Upload it.', action_owner: 'task', impact: 'Unblocks the release.',
      })
      expect(advanced.watch).toMatchObject({ label: 'Upload', action_version: 2, timeout_seconds: 1800 })
      expect(getBoard(db, 'backoff', 'Release')!.rows[0]).toMatchObject({ action_version: 2, action_agent: 'copilot' })
      expect(await waits()).toEqual([['Upload', 1800], ['Sign', 24 * 3600]])

      const question = await call('flag', {
        kind: 'question', title: 'Which build?', detail: 'Two builds are ready.', next_step: 'Pick one.',
        action_owner: 'decision', impact: 'Picks the release.', options: [{ label: 'A' }, { label: 'B' }],
      })
      expect(question.watch.timeout_seconds).toBe(1800)
      expect(question.watch.on_completion).toContain('under a new shell_id (this one plus -2, then -3, …); it waits longer each time')
    } finally {
      await client.close()
      await server.close()
      for (const [signal, before] of listeners) {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      }
      db.close()
      vi.useRealTimers()
    }
  })
})

// Issue #477 — a Copilot CLI session wakes only when a detached shell it
// launched completes, so the human's messages get a watcher of their own.
describe('Copilot message watch (#477)', () => {
  const SESSION = '00000000-0000-4000-8000-0000000000a1'
  const OTHER = '00000000-0000-4000-8000-0000000000b2'
  const msg = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const present = (db: ReturnType<typeof openDb>, session: string, serverPid = process.pid) =>
    upsertActivity(db, { session, ...AGENT, doing: 'open', idle: true, claim: false, receives_messages: true, server_pid: serverPid })
  const send = (db: ReturnType<typeof openDb>, n: number, session = SESSION) => {
    const sent = sendSessionMessage(db, { id: msg(n), session, text: `secret text ${n}` })
    if (!sent.ok) throw new Error(sent.reason)
    return sent.message
  }
  const wakes = (db: ReturnType<typeof openDb>) => listActivity(db).find((row) => row.session === SESSION)?.wakes === true

  it('wakes only for a new open message to this session, holding one lease while it waits', async () => {
    const db = fresh()
    present(db, SESSION)
    present(db, OTHER)
    send(db, 1)
    expect(withdrawSessionMessage(db, msg(2), send(db, 2).revision).ok).toBe(true)
    const waiting = waitForSessionMessage(db, SESSION, { pollMs: 10, timeoutMs: 2_000, seen: [msg(1)] })
    await sleep(40)
    expect(wakes(db)).toBe(true)
    await expect(waitForSessionMessage(db, SESSION, { pollMs: 10, timeoutMs: 1_000 })).resolves.toBe('running')
    send(db, 3, OTHER)
    send(db, 4)
    expect(ackMessage(db, { id: msg(4), session: SESSION, outcome: 'done' }).ok).toBe(true)
    await sleep(40)
    send(db, 5)
    await expect(waiting).resolves.toBe('message')
    expect(wakes(db)).toBe(false)
    db.close()
  })

  it('times out, and ends when the session or its server process has gone', async () => {
    const db = fresh()
    present(db, SESSION)
    await expect(waitForSessionMessage(db, SESSION, { pollMs: 10, timeoutMs: 50 })).resolves.toBe('timeout')
    endActivity(db, SESSION)
    await expect(waitForSessionMessage(db, SESSION, { pollMs: 10, timeoutMs: 1_000 })).resolves.toBe('ended')
    const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' })
    present(db, OTHER, Number(gone.stdout))
    await expect(waitForSessionMessage(db, OTHER, { pollMs: 10, timeoutMs: 1_000 })).resolves.toBe('ended')
    db.close()
  })

  it('waits a day while its server ticks, with no #217 ladder, and ends once the presence goes stale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.parse('2026-11-06T12:00:00.000Z')
    vi.setSystemTime(start)
    const db = fresh()
    try {
      present(db, SESSION)
      let settled: string | undefined
      const waiting = waitForSessionMessage(db, SESSION, { pollMs: 5 }).then((result) => (settled = result))
      for (let at = 5 * MINUTE; at < 24 * HOUR; at += 5 * MINUTE) {
        vi.setSystemTime(start + at)
        touchActivity(db, SESSION)
      }
      await sleep(40)
      expect(settled).toBeUndefined()
      vi.setSystemTime(start + 24 * HOUR)
      await expect(waiting).resolves.toBe('timeout')

      // A SIGKILLed server never ends its row; past the staleness window it has gone.
      touchActivity(db, SESSION)
      vi.setSystemTime(start + 24 * HOUR + 16 * MINUTE)
      await expect(waitForSessionMessage(db, SESSION, { pollMs: 5 })).resolves.toBe('ended')
    } finally {
      db.close()
      vi.useRealTimers()
    }
  })

  it('the CLI exits 0 without the text, 124 on timeout, 3 beside a running copy, 4 once its server ended, and 64 on bad input', async () => {
    const dbPath = join(scratchDir('copilot-message-watch-cli-'), 'custom.db')
    const db = openDb(dbPath)
    present(db, SESSION)
    send(db, 1)
    const woken = await runWatchCli(['--messages', SESSION, dbPath, msg(1)], { AGENT_INBOX_WATCH_TIMEOUT_MS: '5000' }, () => {
      setTimeout(() => send(db, 2), 300)
    })
    expect(woken.code, woken.stderr).toBe(0)
    expect(woken.stdout).toBe('Agent Inbox message ready. Call pending().\n')
    const timedOut = await runWatchCli(['--messages', SESSION, dbPath, msg(1), msg(2)], { AGENT_INBOX_WATCH_TIMEOUT_MS: '1000' })
    expect(timedOut.code, timedOut.stderr).toBe(124)
    expect(holdMessageWatch(db, SESSION, 'another-copy')).toBe(true)
    const second = await runWatchCli(['--messages', SESSION, dbPath], { AGENT_INBOX_WATCH_TIMEOUT_MS: '5000' })
    expect(second.code, second.stderr).toBe(3)
    expect(second.stdout).toContain('already running')
    releaseMessageWatch(db, SESSION, 'another-copy')
    endActivity(db, SESSION)
    const ended = await runWatchCli(['--messages', SESSION, dbPath], { AGENT_INBOX_WATCH_TIMEOUT_MS: '5000' })
    expect(ended.code, ended.stderr).toBe(4)
    expect(ended.stdout).toContain('Call pending() once and launch any message_watch it returns')
    for (const bad of [['--messages', 'not-a-session', dbPath], ['--messages', SESSION], ['--messages', SESSION, dbPath, 'x']]) {
      expect(spawnSync(process.execPath, ['--import', 'tsx', WATCH_CLI, ...bad], { encoding: 'utf8', timeout: 5_000 }).status).toBe(64)
    }
    db.close()
  })

  it('re-registers presence the day-old sweep removed before issuing a contract, and issues none it cannot back', async () => {
    const db = fresh()
    const events: EventEmitter = process
    const listeners = new Map((['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const).map((signal) => [signal, events.listeners(signal)]))
    const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
    const client = new Client({ name: 'copilot', version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const call = async (tool: string, args: Record<string, unknown> = {}) =>
      JSON.parse(((await client.callTool({ name: tool, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const sweep = (session: string) => {
      db.prepare(`UPDATE activity SET updated_at = ? WHERE session = ?`).run(new Date(Date.now() - 25 * HOUR).toISOString(), session)
      present(db, OTHER)
      expect(listActivity(db, { staleMinutes: 48 * 60 }).some((row) => row.session === session)).toBe(false)
    }
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      await call('status', { doing: 'Testing' })
      const session = listActivity(db).find((row) => row.doing === 'Testing')!.session
      for (let round = 0; round < 3; round++) {
        sweep(session)
        expect((await call('pending')).message_watch).toBeDefined()
        expect(listActivity(db).some((row) => row.session === session)).toBe(true)
        await expect(waitForSessionMessage(db, session, { pollMs: 10, timeoutMs: 100 })).resolves.toBe('timeout')
      }

      // Presence that cannot be re-established gets no contract.
      sweep(session)
      db.exec(`CREATE TEMP TRIGGER no_presence BEFORE INSERT ON activity BEGIN SELECT RAISE(IGNORE); END`)
      expect((await call('pending')).message_watch).toBeUndefined()
      expect((await call('status', { done: true })).message_watch).toBeUndefined()
    } finally {
      await client.close()
      await server.close()
      for (const [signal, before] of listeners) {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      }
      db.close()
    }
  })

  it('the MCP server hands its contract to Copilot clients only, from pending() and status({done:true})', async () => {
    const db = fresh()
    const events: EventEmitter = process
    const listeners = new Map((['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const).map((signal) => [signal, events.listeners(signal)]))
    const connect = async (name: string) => {
      const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
      const client = new Client({ name, version: 'test' })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      await client.callTool({ name: 'status', arguments: { doing: 'Testing' } })
      const call = async (tool: string, args: Record<string, unknown> = {}) =>
        JSON.parse(((await client.callTool({ name: tool, arguments: args })).content as Array<{ text: string }>)[0]!.text)
      const session = listActivity(db).find((row) => row.agent === inferAgent(name) && row.doing === 'Testing')!.session
      return { server, client, call, session }
    }
    const copilot = await connect('copilot')
    const claude = await connect('claude-code')
    try {
      const first = (await copilot.call('pending')).message_watch
      expect(first).toMatchObject({ mode: 'async', detach: true, timeout_seconds: 24 * 3600 })
      expect(first.shell_id).toMatch(new RegExp(`^agent-inbox-messages-${copilot.session}-[0-9a-f]{8}$`))
      expect(first.on_completion).toContain('A timeout (exit 124, after a day) is not a message: call pending() and launch the message_watch it returns.')
      expect(first.on_completion).not.toContain('re-run this same command')
      expect(first.shell_command).toMatch(new RegExp(`'--messages' '${copilot.session}' '[^']+'$`))
      expect(first.on_completion).toContain('Exit 4: this session\'s Agent Inbox server ended; call pending() once')
      expect(first.on_completion).toContain('Call pending()')
      expect((await claude.call('pending')).message_watch).toBeUndefined()
      expect((await claude.call('status', { done: true })).message_watch).toBeUndefined()

      // An open message is handed over with no contract; status({done:true}) then baselines it.
      expect(sendSessionMessage(db, { id: msg(7), session: copilot.session, text: 'Run the tests.' }).ok).toBe(true)
      const delivered = await copilot.call('pending')
      expect(delivered.messages.map((m: { id: string }) => m.id)).toEqual([msg(7)])
      expect(delivered.message_watch).toBeUndefined()
      const done = await copilot.call('status', { done: true })
      expect(done.message_watch.shell_command).toMatch(new RegExp(`'${msg(7)}'$`))
      // Issue #489: each contract for the same session gets its own shell id.
      expect(done.message_watch.shell_id).not.toBe(first.shell_id)
      expect(done.message_watch.shell_id.startsWith(`agent-inbox-messages-${copilot.session}-`)).toBe(true)

      // None while a watcher for this session runs.
      expect(holdMessageWatch(db, copilot.session, 'running-copy')).toBe(true)
      expect((await copilot.call('status', { done: true })).message_watch).toBeUndefined()
    } finally {
      for (const { client, server } of [copilot, claude]) {
        await client.close()
        await server.close()
      }
      for (const [signal, before] of listeners) {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      }
      db.close()
    }
  })
})

// Issue #704 — an opencode session wakes when a background shell it started
// finishes, so the server hands it the same watchers in opencode's shape:
// `{shell_command, background: true, on_completion}`.
describe('opencode watch contracts (#704)', () => {
  const SHAPE = ['background', 'on_completion', 'shell_command']

  async function connect(db: ReturnType<typeof openDb>, name: string) {
    const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
    const client = new Client({ name, version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    // #705: opencode names the session each call is for; its process session receives nothing
    const meta = name === 'opencode' ? { _meta: { 'ai.opencode/sessionID': 'ses_wake' } } : {}
    await client.callTool({ name: 'register', arguments: { project: 'opencode-wake' }, ...meta })
    await client.callTool({ name: 'status', arguments: { doing: 'Testing' }, ...meta })
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name: tool, arguments: args, ...meta })
      return { isError: result.isError === true, body: (result.content as Array<{ text: string }>)[0]!.text }
    }
    const json = async (tool: string, args: Record<string, unknown> = {}) => {
      const { isError, body } = await call(tool, args)
      expect(isError, body).toBe(false)
      return JSON.parse(body)
    }
    return { server, client, call, json }
  }

  const ask = (label: string) => ({
    label, status: 'blocked', note: 'Human input is required.', next_step: 'Do it.',
    action_owner: 'task', impact: 'Unblocks the release.',
  })
  const question = {
    kind: 'question', title: 'Which build?', detail: 'Two builds are ready.', next_step: 'Pick one.',
    action_owner: 'decision', impact: 'Picks the release.', options: [{ label: 'A' }, { label: 'B' }],
  }
  const keys = (value: object) => Object.keys(value).sort()

  async function withClients<T>(names: string[], body: (db: ReturnType<typeof openDb>, clients: Awaited<ReturnType<typeof connect>>[]) => Promise<T>): Promise<T> {
    const db = fresh()
    const events: EventEmitter = process
    const listeners = new Map((['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const).map((signal) => [signal, events.listeners(signal)]))
    const clients: Awaited<ReturnType<typeof connect>>[] = []
    try {
      for (const name of names) clients.push(await connect(db, name))
      return await body(db, clients)
    } finally {
      for (const { client, server } of clients) {
        await client.close()
        await server.close()
      }
      for (const [signal, before] of listeners) {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      }
      db.close()
    }
  }

  it('hands flag(question), board_upsert, board_row, board_advance and board_get({watch}) an opencode contract', async () => {
    await withClients(['opencode'], async (db, [oc]) => {
      const q = await oc!.json('flag', question)
      expect(keys(q.watch)).toEqual(SHAPE)
      expect(q.watch.background).toBe(true)
      expect(q.watch.shell_command).toMatch(new RegExp(`'${q.id}' '[^']+'$`))
      expect(q.watch.on_completion).toContain('run this same shell_command again with background: true')

      const created = await oc!.json('board_upsert', { title: 'Release', rows: [ask('Upload'), ask('Sign')] })
      expect(created.watches.map((w: object) => keys(w))).toEqual([
        ['action_version', 'background', 'label', 'on_completion', 'row_id', 'shell_command'],
        ['action_version', 'background', 'label', 'on_completion', 'row_id', 'shell_command'],
      ])
      const board = getBoard(db, 'opencode-wake', 'Release')!
      expect(created.watches.map((w: { row_id: string; action_version: number }) => [w.row_id, w.action_version]))
        .toEqual(board.rows.map((row) => [row.id, row.action_version]))
      expect(created.watches[0].shell_command).toMatch(new RegExp(`'--row' '${board.rows[0]!.id}' '1' '[^']+'$`))
      expect(created.watches[0].on_completion).toContain('re-arm with board_get({title, watch:true})')
      expect(created.watches[0].on_completion).toContain('pending({project:"opencode-wake"})')

      const added = await oc!.json('board_row', { title: 'Release', board_version: board.revision, ...ask('Docs') })
      expect(keys(added.watch)).toEqual(['action_version', 'background', 'label', 'on_completion', 'row_id', 'shell_command'])
      expect(added.watch).toMatchObject({ label: 'Docs', action_version: 1, background: true })

      const current = getBoard(db, 'opencode-wake', 'Release')!
      const advanced = await oc!.json('board_advance', {
        title: 'Release', label: 'Upload', board_version: current.revision, expected_revision: current.rows[0]!.revision,
        note: 'The signed build is ready.', next_step: 'Upload it.', action_owner: 'task', impact: 'Unblocks the release.',
      })
      expect(advanced.watch).toMatchObject({ label: 'Upload', action_version: 2, background: true })
      expect(advanced.watch).not.toHaveProperty('shell_id')

      const rearmed = await oc!.json('board_get', { title: 'Release', watch: true })
      expect(rearmed.watches.map((w: { label: string }) => w.label)).toEqual(['Upload', 'Sign', 'Docs'])
      for (const w of rearmed.watches) {
        expect(keys(w)).toEqual(['action_version', 'background', 'label', 'on_completion', 'row_id', 'shell_command'])
      }
      expect(getBoard(db, 'opencode-wake', 'Release')!.rows.map((row) => row.action_agent)).toEqual(['opencode', 'opencode', 'opencode'])
    })
  })

  it('a row the human stopped for good gets no opencode watch, and a stopped question still gets its flag contract', async () => {
    await withClients(['opencode'], async (db, [oc]) => {
      await oc!.json('board_upsert', { title: 'Release', rows: [ask('Upload'), ask('Sign')] })
      const board = getBoard(db, 'opencode-wake', 'Release')!
      expect(stopBoardRowWatch(db, board.rows[0]!.id, null, board.rows[0]!.revision, board.revision)).toBe(true)
      const rearmed = await oc!.json('board_get', { title: 'Release', watch: true })
      expect(rearmed.watches.map((w: { label: string }) => w.label)).toEqual(['Sign'])
      expect(await oc!.json('board_get', { title: 'Nope', watch: true })).toEqual({ found: false })
    })
  })

  it('board_get({watch}) still needs a title; a Claude Code client is not offered watch, and one it sends is ignored (#638)', async () => {
    await withClients(['opencode', 'claude-code'], async (_db, [oc, claude]) => {
      const noTitle = await oc!.call('board_get', { watch: true })
      expect(noTitle.isError).toBe(true)
      expect(noTitle.body).toContain('watch requires a board title and a Copilot or OpenCode client')
      const ignored = await claude!.call('board_get', { title: 'Release', watch: true })
      expect(ignored.isError).toBe(false)
      expect(JSON.parse(ignored.body)).toEqual({ found: false })
      const summary = await claude!.call('board_get', { watch: true })
      expect(summary.isError).toBe(false)
      expect(JSON.parse(summary.body)).not.toHaveProperty('watches')
    })
  })

  it('returns message_watch from pending() and status({done:true}), with the lease key and baseline Copilot uses', async () => {
    await withClients(['opencode'], async (db, [oc]) => {
      const session = listActivity(db).find((row) => row.agent === 'opencode' && row.doing === 'Testing')!.session
      const first = (await oc!.json('pending')).message_watch
      expect(keys(first)).toEqual(SHAPE)
      expect(first.background).toBe(true)
      expect(first.shell_command).toMatch(new RegExp(`'--messages' '${session}' '[^']+'$`))
      expect(first.on_completion).toContain('A timeout (exit 124, after a day) is not a message: call pending() and run the message_watch it returns.')
      expect(first.on_completion).toContain('Exit 3: another copy is already running; do not re-run this command.')
      expect(first.on_completion).toContain("Exit 4: this session's Agent Inbox server ended; call pending() once and run any message_watch it returns.")

      const mid = '00000000-0000-4000-8000-000000000007'
      expect(sendSessionMessage(db, { id: mid, session, text: 'Run the tests.' }).ok).toBe(true)
      const delivered = await oc!.json('pending')
      expect(delivered.messages.map((m: { id: string }) => m.id)).toEqual([mid])
      expect(delivered.message_watch).toBeUndefined()
      const done = await oc!.json('status', { done: true })
      expect(keys(done.message_watch)).toEqual(SHAPE)
      expect(done.message_watch.shell_command).toMatch(new RegExp(`'${mid}'$`))

      // the watcher's lease is the one Copilot's takes, so a running copy hides the contract
      expect(holdMessageWatch(db, session, 'running-copy')).toBe(true)
      expect((await oc!.json('status', { done: true })).message_watch).toBeUndefined()
      expect((await oc!.json('pending')).message_watch).toBeUndefined()
    })
  })

  it('records that a contract was issued for each ask, and leaves that evidence out of every agent read (#704)', async () => {
    await withClients(['opencode', 'claude-code'], async (db, [oc, claude]) => {
      const q = await oc!.json('flag', question)
      expect(getItem(db, q.id)!.watch_issued_at).toMatch(/^\d{4}-/)
      const claudeQ = await claude!.json('flag', question)
      expect(getItem(db, claudeQ.id)!.watch_issued_at).toBeNull()

      await oc!.json('board_upsert', { title: 'Release', rows: [ask('Upload'), { label: 'Docs', status: 'tracked' }] })
      let board = getBoard(db, 'opencode-wake', 'Release')!
      expect(board.rows.map((row) => row.watch_issued_version)).toEqual([1, null])
      await oc!.json('board_row', { title: 'Release', board_version: board.revision, ...ask('Sign') })
      board = getBoard(db, 'opencode-wake', 'Release')!
      expect(board.rows.map((row) => row.watch_issued_version)).toEqual([1, null, 1])
      await oc!.json('board_advance', {
        title: 'Release', label: 'Upload', board_version: board.revision, expected_revision: board.rows[0]!.revision,
        note: 'Next.', next_step: 'Again.', action_owner: 'task', impact: 'Ships.',
      })
      expect(getBoard(db, 'opencode-wake', 'Release')!.rows.map((row) => [row.action_version, row.watch_issued_version])).toEqual([[2, 2], [1, null], [1, 1]])

      // an ask the server issued no contract for (a Claude Code ask, or an older server's) has none
      await claude!.json('board_upsert', { title: 'Claude board', rows: [ask('Ship')] })
      expect(getBoard(db, 'opencode-wake', 'Claude board')!.rows[0]!.watch_issued_version).toBeNull()

      // the agent's own reads never carry it
      const pendingText = (await oc!.call('pending')).body
      expect(pendingText).not.toContain('watch_issued')
      expect((await oc!.call('board_get', { title: 'Release' })).body).not.toContain('watch_issued')
      expect((await oc!.call('board_get', { title: 'Release', watch: true })).body).not.toContain('watch_issued')
      expect((await oc!.call('board_get')).body).not.toContain('watch_issued')
    })
  })

  it('leaves Copilot contracts as they were and gives Claude Code none', async () => {
    await withClients(['copilot', 'claude-code'], async (db, [copilot, claude]) => {
      const q = await copilot!.json('flag', question)
      expect(keys(q.watch)).toEqual(['detach', 'mode', 'on_completion', 'shell_command', 'shell_id', 'timeout_seconds'])
      expect(q.watch).toMatchObject({ mode: 'async', detach: true, timeout_seconds: 1800 })
      const rows = await copilot!.json('board_upsert', { title: 'Release', rows: [ask('Upload')] })
      expect(keys(rows.watches[0])).toEqual(['action_version', 'detach', 'label', 'mode', 'on_completion', 'row_id', 'shell_command', 'shell_id', 'timeout_seconds'])
      expect(keys((await copilot!.json('pending')).message_watch)).toEqual(['detach', 'mode', 'on_completion', 'shell_command', 'shell_id', 'timeout_seconds'])

      expect(await claude!.json('flag', question)).not.toHaveProperty('watch')
      expect(await claude!.json('board_upsert', { title: 'Claude board', rows: [ask('Upload')] })).not.toHaveProperty('watches')
      expect((await claude!.json('pending')).message_watch).toBeUndefined()
      expect((await claude!.json('status', { done: true })).message_watch).toBeUndefined()
      expect(listActivity(db).map((row) => row.agent).sort()).toEqual(['claude-code', 'copilot'])
    })
  })

  it('opencode tool descriptions name both hosts and the background shell', async () => {
    await withClients(['opencode'], async (_db, [oc]) => {
      const tools = new Map((await oc!.client.listTools()).tools.map((tool) => [tool.name, tool]))
      for (const name of ['flag', 'pending', 'status', 'board_upsert', 'board_row', 'board_advance']) {
        expect(tools.get(name)!.description, name).toContain('OpenCode')
      }
      expect(tools.get('board_get')!.inputSchema.properties!['watch']).toMatchObject({ description: expect.stringContaining('OpenCode') })
      expect(opencodeMessageWatchLaunch('s', []).background).toBe(true)
    })
  })
})

// Shared project, task 3.2: an ask in a joined project lives on the other Mac, so its watcher waits on
// this Mac's wake mirror (shared_asks), which the app marks answered or closed (task 3.3; here, directly).
describe('watch-cli --shared <key> <db>', () => {
  const HUB = 'a1b2c3d4'
  const ITEM_KEY = 'item:0b6c3f2e-4a5d-4e7f-8a9b-0c1d2e3f4a5b'
  const ROW_KEY = 'row:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f:2'
  const setup = () => {
    const dbPath = join(scratchDir('shared-watch-cli-'), 'inbox.db')
    const db = openDb(dbPath)
    joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
    return { db, dbPath }
  }
  const later = () => new Date(Date.now() + 60_000).toISOString()

  it('exits 0 with the reply line when the app marks the ask answered', async () => {
    const { db, dbPath } = setup()
    recordSharedAsk(db, ITEM_KEY, 'garden', 's1')
    const result = await runWatchCli(['--shared', ITEM_KEY, dbPath], {}, () => {
      setTimeout(() => markSharedAsks(db, HUB, [{ key: ITEM_KEY, answered: true, revision: 1 }], { listedAt: later() }), 200)
    })
    expect(result).toMatchObject({ code: 0, stdout: 'Agent Inbox reply ready. Call pending().\n' })
    db.close()
  })

  it('exits with the closed code when the ask closes, or is not here at all', async () => {
    const { db, dbPath } = setup()
    recordSharedAsk(db, ROW_KEY, 'garden', 's1')
    const closed = await runWatchCli(['--shared', ROW_KEY, dbPath], {}, () => {
      setTimeout(() => markSharedAsks(db, HUB, [], { listedAt: later() }), 200)
    })
    expect(closed).toMatchObject({ code: 0, stdout: 'Agent Inbox row action closed.\n' })
    const missing = await runWatchCli(['--shared', ITEM_KEY, dbPath], {})
    expect(missing).toMatchObject({ code: 0, stdout: 'Agent Inbox question closed.\n' })
    db.close()
  })

  it('times out with 124 like the other watchers, and refuses a bad key with 64', async () => {
    const { db, dbPath } = setup()
    recordSharedAsk(db, ITEM_KEY, 'garden', 's1')
    const timedOut = await runWatchCli(['--shared', ITEM_KEY, dbPath], { AGENT_INBOX_WATCH_TIMEOUT_MS: '1000' })
    expect(timedOut).toMatchObject({ code: 124, stdout: '', stderr: 'Agent Inbox watcher timed out.\n' })
    for (const bad of [['--shared', 'note:1', dbPath], ['--shared', ITEM_KEY], ['--shared', 'row:abc', dbPath], ['--shared', ITEM_KEY, dbPath, 'extra']]) {
      expect(spawnSync(process.execPath, ['--import', 'tsx', WATCH_CLI, ...bad], { encoding: 'utf8', timeout: 5_000 }).status).toBe(64)
    }
    db.close()
  })

  it('the launch contracts name --shared with the key, for Copilot and opencode', () => {
    const copilot = copilotWatchLaunch(ROW_KEY, { shared: true, rowActionVersion: 2, project: 'garden', execPath: '/node', execArgv: [], moduleUrl: 'file:///repo/dist/watch.js', dbPath: '/db/inbox.db' })
    expect(copilot.shell_command).toBe(`'/node' '/repo/dist/watch-cli.js' '--shared' '${ROW_KEY}' '/db/inbox.db'`)
    expect(copilot.shell_id).toMatch(/^agent-inbox-shared-row-1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f-2-[0-9a-f]{8}$/)
    expect(copilot.on_completion).toContain('pending({project:"garden"})')
    const opencode = opencodeWatchLaunch(ITEM_KEY, { shared: true, execPath: '/node', execArgv: [], moduleUrl: 'file:///repo/dist/watch.js', dbPath: '/db/inbox.db' })
    expect(opencode).toMatchObject({ background: true, shell_command: `'/node' '/repo/dist/watch-cli.js' '--shared' '${ITEM_KEY}' '/db/inbox.db'` })
    expect(opencode.on_completion).toContain('resolve the question')
  })
})
