// Issue #103, PR1a: the issue_snapshots cache behind store.ts (§4.3, §4.4).
// Snapshots are written only by these tests for now; PR1b's poller is the
// production writer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  archiveBoard, closeProject, getBoard, insertItem, listBoards, listIssueEntities, listIssueSnapshots, listItems,
  openDb, pruneIssueSnapshots, recordIssueFailure, resolveItem, upsertBoard, upsertIssueSnapshot,
} from '../src/store.js'
import type { IssueDependencies, IssueSnapshot } from '../src/store.js'
import { at, facts, snapshot } from './issue-fixtures.js'
import { scratchDir } from './scratch.js'

const FROZEN_V131 = readFileSync(new URL('./fixtures/v1.3.1-schema.sql', import.meta.url), 'utf8')
const KEY = { repo: 'shariqh/agent-inbox', number: 120 }
const SCOPE = { project: 'agent-inbox', stream: '120-ahp-input', agent: 'test' }

describe('issue snapshot store (issue #103)', () => {
  let dir: string
  let db: Database.Database

  beforeEach(() => {
    // Writes prune rows unchecked for 30 days by the wall clock, so the fixed
    // fixture evening must also be "now" or these tests would age out.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse(at(60)))
    dir = scratchDir('issue-store-')
    db = openDb(join(dir, 'inbox.db'))
  })

  afterEach(() => {
    if (db.open) db.close()
    rmSync(dir, { recursive: true, force: true })
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const child = snapshot('shariqh/agent-inbox#120', {
    ancestors: [facts('shariqh/agent-inbox#117', { children_total: 10, children_completed: 0 })],
  })
  // slice 2 §5.3: what the poller fetched with `child`
  const DEPS: IssueDependencies = {
    status: 'ok',
    blocked_by: {
      open: 1, total: 2, truncated: false,
      list: [facts('shariqh/agent-inbox#118', { state: 'CLOSED', state_reason: 'COMPLETED' }), facts('shariqh/agent-inbox#119')],
    },
    blocking: { open: 1, total: 1, truncated: true, list: [] },
  }
  const storedDependencies = () =>
    (db.prepare(`SELECT dependencies FROM issue_snapshots`).get() as { dependencies: string | null }).dependencies

  function columns(connection: Database.Database, table: string) {
    return connection.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table)
  }

  describe('the additive migration', () => {
    it('creates issue_snapshots exactly as §4.3 declares it, keyed case-insensitively', () => {
      expect(columns(db, 'issue_snapshots')).toEqual([
        { name: 'repo', type: 'TEXT', notnull: 1, dflt_value: null, pk: 1 },
        { name: 'number', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 2 },
        { name: 'provider', type: 'TEXT', notnull: 1, dflt_value: "'github'", pk: 0 },
        { name: 'snapshot', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 },
        { name: 'fetched_at', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 },
        { name: 'checked_at', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'error', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 },
        { name: 'revision', type: 'INTEGER', notnull: 1, dflt_value: '1', pk: 0 },
        // slice 2 §5.3, appended by ensureColumn
        { name: 'dependencies', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 },
      ])
      const ddl = db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'issue_snapshots'`).get() as { sql: string }
      expect(ddl.sql).toMatch(/repo TEXT NOT NULL COLLATE NOCASE/)
    })

    it('migrates a v1.3.1-shaped hub additively: old tables, columns and rows are untouched', () => {
      const path = join(dir, 'v131.db')
      const old = new Database(path)
      old.exec(FROZEN_V131)
      old.prepare(`INSERT INTO items (id, project, stream, agent, kind, title, status, created_at, updated_at, repo, issue_ref)
        VALUES ('legacy', 'agent-inbox', '120-ahp-input', 'old', 'question', 'Still here?', 'open', ?, ?, 'shariqh/agent-inbox', 120)`)
        .run(at(1), at(1))
      const tables = (connection: Database.Database) => (connection.prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence' ORDER BY name`,
      ).all() as Array<{ name: string }>).map((t) => t.name)
      const before = new Map(tables(old).map((name) => [name, columns(old, name)]))
      old.close()

      // #217, #103 PR1b/PR2/slice 2, #253, #247, #324, #306, #411, #612, #612 (requests), #617 (where a session runs), #704 (a watcher's contract was issued), #705 (the host's session id), #724 (a claim held for its running children), #744 (that hold on the claim's span), the relay's connection and its project label append nullable columns of their own; every v1.3.1 column stays in place.
      const appended: Record<string, string[]> = {
        source_links_by_head: ['closing_refs'],
        items: ['relay_conn', 'relay_project', 'watch_stopped_at', 'watch_stopped_until', 'action_agent', 'watch_issued_at', 'pinned_at', 'repo_root', 'handoff', 'person', 'reply_by', 'annotation_by'],
        boards: ['issue_pin_repo', 'issue_pin_number', 'repo_root', 'session', 'person'],
        board_rows: ['watch_stopped_at', 'watch_stopped_until', 'action_agent', 'action_agent_version', 'watch_issued_version', 'issue_repo', 'issue_number', 'pinned_at', 'waits_on', 'person', 'annotation_by', 'handled_by', 'removing'],
        activity: ['claim_hold_until', 'host_pid', 'server_pid', 'call_minute', 'call_counts', 'receives_messages', 'push_wake', 'host_turn_at', 'host_idle_at', 'host_tool_at', 'tracks_requests', 'machine', 'desk', 'pane', 'remote_session', 'host_session'],
        activity_spans: ['held_until'],
      }
      const migrated = openDb(path)
      try {
        // #297 adds the snapshot domain versions, kept by triggers
        // and #411 its session messages, #412 step 3 its launches, #612 its requests, the shared location its three
        // and the shared project's friend's Mac its joins and wake mirror, and the project pictures their table
        expect(tables(migrated)).toEqual([
          ...before.keys(), 'hook_watch_claims', 'issue_refresh_claims', 'issue_snapshots', 'joined_projects', 'launch_asks', 'launches', 'people', 'project_icons', 'requests',
          'session_messages', 'shared_asks', 'shared_copies', 'shared_links', 'shared_location', 'snapshot_domains',
        ].sort())
        for (const [name, shape] of before) {
          const now = columns(migrated, name) as Array<{ name: string; notnull: number; dflt_value: unknown; pk: number }>
          expect(now.slice(0, shape.length), name).toEqual(shape)
          expect(now.slice(shape.length).map((column) => column.name), name).toEqual(appended[name] ?? [])
          expect(now.slice(shape.length).every((column) => !column.notnull && column.dflt_value === null && !column.pk), name).toBe(true)
        }
        for (const trigger of ['reset_row_action_watch_state', 'clear_row_pin_when_ask_ends', 'clear_item_pin_when_ask_ends']) {
          expect(migrated.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?`).get(trigger), trigger)
            .toBeTruthy()
        }
        expect(listItems(migrated).map((item) => [item.id, item.title, item.issue_ref])).toEqual([['legacy', 'Still here?', 120]])
        expect(listIssueSnapshots(migrated)).toEqual([])
      } finally {
        migrated.close()
      }
      // a second open is a no-op
      const again = openDb(path)
      expect(columns(again, 'issue_snapshots')).toHaveLength(9)
      again.close()
    })
  })

  describe('writes', () => {
    it('stores a validated v1 snapshot and reads it back parsed, with failure null', () => {
      expect(upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(10) })).toBe(true)
      expect(listIssueSnapshots(db)).toEqual([{
        ...KEY, provider: 'github', snapshot: child, dependencies: null, fetched_at: at(10), checked_at: at(10),
        error: null, failure: null, revision: 1,
      }])
    })

    it('keeps one row per repo-qualified key, whatever the casing', () => {
      upsertIssueSnapshot(db, { repo: 'Shariqh/Agent-Inbox', number: 120, snapshot: child, startedAt: at(10) })
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(20) })
      recordIssueFailure(db, { repo: 'SHARIQH/agent-INBOX', number: 120, error: 'offline', startedAt: at(30) })
      const rows = listIssueSnapshots(db)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ number: 120, fetched_at: at(20), checked_at: at(30), error: 'offline', revision: 3 })
    })

    it('never merges equal numbers from different repositories', () => {
      upsertIssueSnapshot(db, { repo: 'a/x', number: 5, snapshot: snapshot('a/x#5'), startedAt: at(1) })
      upsertIssueSnapshot(db, { repo: 'b/y', number: 5, snapshot: snapshot('b/y#5'), startedAt: at(1) })
      expect(listIssueSnapshots(db).map((r) => `${r.repo}#${r.number}`)).toEqual(['a/x#5', 'b/y#5'])
    })

    it('stores only the v1 fields it knows (normalized JSON)', () => {
      const noisy = {
        ...child,
        extra: 'dropped',
        issue: { ...child.issue, body: 'never cached', url: 'javascript:alert(1)' },
      } as unknown as IssueSnapshot
      upsertIssueSnapshot(db, { ...KEY, snapshot: noisy, startedAt: at(10) })
      const stored = db.prepare(`SELECT snapshot FROM issue_snapshots`).get() as { snapshot: string }
      expect(JSON.parse(stored.snapshot)).toEqual(child)
      expect(stored.snapshot).not.toMatch(/never cached|javascript|extra/)
    })

    const tooLong = 'x'.repeat(302)
    it.each<[string, (s: IssueSnapshot) => unknown]>([
      ['a version other than 1', (s) => ({ ...s, v: 2 })],
      ['a missing issue', (s) => ({ ...s, issue: undefined })],
      ['a different issue number than the key', (s) => ({ ...s, issue: { ...s.issue, number: 121 } })],
      ['an unsafe repository slug', (s) => ({ ...s, issue: { ...s.issue, repo: '../agent-inbox' } })],
      ['a dot segment in a slug', (s) => ({ ...s, ancestors: [facts('owner/..#117')] })],
      ['a non-integer number', (s) => ({ ...s, ancestors: [{ ...facts('a/b#1'), number: 1.5 }] })],
      ['a number beyond GraphQL Int', (s) => ({ ...s, ancestors: [{ ...facts('a/b#1'), number: 2 ** 31 }] })],
      ['an unknown state', (s) => ({ ...s, issue: { ...s.issue, state: 'MERGED' } })],
      ['an unknown state reason', (s) => ({ ...s, issue: { ...s.issue, state_reason: 'WONTFIX' } })],
      ['a non-string title', (s) => ({ ...s, issue: { ...s.issue, title: 42 } })],
      ['a title beyond the clip', (s) => ({ ...s, issue: { ...s.issue, title: tooLong } })],
      ['an unknown ancestors_end', (s) => ({ ...s, ancestors_end: 'bottom' })],
      ['a limit walk with no ancestor', (s) => ({ ...s, ancestors: [], ancestors_end: 'limit' })],
      ['more than eight ancestors', (s) => ({ ...s, ancestors: Array.from({ length: 9 }, (_, i) => facts(`a/b#${i + 1}`)) })],
      ['counts on a higher ancestor', (s) => ({
        ...s, ancestors: [facts('a/b#1'), facts('a/b#2', { children_total: 1, children_completed: 0 })],
      })],
      ['only one of the two counts', (s) => ({ ...s, ancestors: [{ ...facts('a/b#1'), children_total: 3 }] })],
      ['more completed than total', (s) => ({ ...s, ancestors: [facts('a/b#1', { children_total: 1, children_completed: 2 })] })],
      ['a negative count', (s) => ({ ...s, hierarchy: { status: 'ok', total: -1, completed: 0, truncated: false, children: [] } })],
      ['an unknown hierarchy status', (s) => ({ ...s, hierarchy: { status: 'partial' } })],
      ['a non-boolean truncated', (s) => ({ ...s, hierarchy: { status: 'ok', total: 0, completed: 0, truncated: 'no', children: [] } })],
      ['more than 100 children', (s) => ({
        ...s, hierarchy: {
          status: 'ok', total: 101, completed: 0, truncated: true,
          children: Array.from({ length: 101 }, (_, i) => facts(`a/b#${i + 1}`)),
        },
      })],
    ])('refuses %s on write and stores nothing', (_why, mutate) => {
      expect(() => upsertIssueSnapshot(db, { ...KEY, snapshot: mutate(child) as IssueSnapshot, startedAt: at(10) }))
        .toThrow(/invalid issue snapshot/)
      expect(listIssueSnapshots(db)).toEqual([])
    })

    it('accepts a title at the clip length and an unavailable hierarchy', () => {
      const clipped = snapshot('shariqh/agent-inbox#120', { issue: { title: `${'x'.repeat(300)}…` }, unavailable: true })
      expect(upsertIssueSnapshot(db, { ...KEY, snapshot: clipped, startedAt: at(10) })).toBe(true)
      expect(listIssueSnapshots(db)[0]!.snapshot).toEqual(clipped)
    })

    it.each([
      ['a slug', { repo: 'not a slug' }],
      ['a number', { number: 0 }],
      ['a startedAt', { startedAt: '2026-10-19 22:00' }],
      ['an error code', { error: 'teapot' }],
    ])('refuses an invalid %s', (_what, bad) => {
      expect(() => recordIssueFailure(db, { ...KEY, error: 'offline', startedAt: at(1), ...bad } as never)).toThrow()
      if (!('error' in bad)) {
        expect(() => upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(1), ...bad } as never)).toThrow()
      }
      expect(listIssueSnapshots(db)).toEqual([])
    })
  })

  describe('the attempt rule: the most recently started attempt wins', () => {
    it('ignores a late success from an older attempt', () => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: DEPS, startedAt: at(20) })
      const older = snapshot('shariqh/agent-inbox#120', { issue: { title: 'Stale title' } })
      const none: IssueDependencies = { status: 'unavailable' }
      expect(upsertIssueSnapshot(db, { ...KEY, snapshot: older, dependencies: none, startedAt: at(10) })).toBe(false)
      expect(upsertIssueSnapshot(db, { ...KEY, snapshot: older, startedAt: at(20) })).toBe(false)
      expect(listIssueSnapshots(db)[0]).toMatchObject({ snapshot: child, dependencies: DEPS, fetched_at: at(20), revision: 1 })
    })

    it('ignores a late failure from an older attempt, soft or hard', () => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(20) })
      expect(recordIssueFailure(db, { ...KEY, error: 'offline', startedAt: at(10) })).toBe(false)
      expect(recordIssueFailure(db, { ...KEY, error: 'not-found', startedAt: at(19) })).toBe(false)
      expect(listIssueSnapshots(db)[0]).toMatchObject({ snapshot: child, error: null, checked_at: at(20) })
    })

    it('never lets an older success overwrite a newer failure', () => {
      recordIssueFailure(db, { ...KEY, error: 'forbidden', startedAt: at(20) })
      expect(upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(10) })).toBe(false)
      expect(listIssueSnapshots(db)[0]).toMatchObject({ snapshot: null, error: 'forbidden', failure: 'hard' })
    })

    it('bumps the revision on every applied write only', () => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(1) })
      recordIssueFailure(db, { ...KEY, error: 'offline', startedAt: at(2) })
      recordIssueFailure(db, { ...KEY, error: 'offline', startedAt: at(2) })
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(3) })
      expect(listIssueSnapshots(db)[0]!.revision).toBe(3)
    })
  })

  describe('failures', () => {
    it.each(['offline', 'rate-limit', 'gh-failed', 'no-gh', 'auth'] as const)(
      'a soft %s keeps the snapshot, its dependencies and its fetched_at, and ages checked_at',
      (error) => {
        upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: DEPS, startedAt: at(10) })
        expect(recordIssueFailure(db, { ...KEY, error, startedAt: at(20) })).toBe(true)
        expect(listIssueSnapshots(db)[0]).toMatchObject({
          snapshot: child, dependencies: DEPS, fetched_at: at(10), checked_at: at(20), error, failure: 'soft',
        })
      },
    )

    it.each(['not-found', 'forbidden', 'moved'] as const)(
      'a hard %s deletes the snapshot, its dependencies and fetched_at in the same statement',
      (error) => {
        upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: DEPS, startedAt: at(10) })
        const writes: string[] = []
        const prepare = db.prepare.bind(db)
        db.prepare = ((sql: string) => {
          if (/issue_snapshots/.test(sql) && !/^\s*SELECT/i.test(sql)) writes.push(sql)
          return prepare(sql)
        }) as typeof db.prepare
        try {
          expect(recordIssueFailure(db, { ...KEY, error, startedAt: at(20) })).toBe(true)
        } finally {
          db.prepare = prepare
        }
        expect(writes).toHaveLength(1)
        expect(listIssueSnapshots(db)[0]).toMatchObject({
          snapshot: null, dependencies: null, fetched_at: null, checked_at: at(20), error, failure: 'hard',
        })
        const stored = db.prepare(`SELECT snapshot FROM issue_snapshots`).get() as { snapshot: string | null }
        expect(stored.snapshot).toBeNull()
        // unbound by the cleared fetched_at already; this build clears the column too
        expect(storedDependencies()).toBeNull()
      },
    )

    it('records a first failure for a key never fetched, and a later success revives it', () => {
      expect(recordIssueFailure(db, { ...KEY, error: 'not-found', startedAt: at(10) })).toBe(true)
      expect(listIssueSnapshots(db)[0]).toMatchObject({ snapshot: null, fetched_at: null, checked_at: at(10) })
      expect(upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(20) })).toBe(true)
      expect(listIssueSnapshots(db)[0]).toMatchObject({
        snapshot: child, fetched_at: at(20), checked_at: at(20), error: null, failure: null, revision: 2,
      })
    })

    it('a soft failure after a hard one keeps GitHub’s last answer and only advances checked_at', () => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(10) })
      recordIssueFailure(db, { ...KEY, error: 'forbidden', startedAt: at(20) })
      expect(recordIssueFailure(db, { ...KEY, error: 'offline', startedAt: at(30) })).toBe(true)
      expect(listIssueSnapshots(db)[0]).toMatchObject({
        snapshot: null, fetched_at: null, checked_at: at(30), error: 'forbidden', failure: 'hard', revision: 3,
      })
      // a newer hard answer still replaces the older one
      recordIssueFailure(db, { ...KEY, error: 'moved', startedAt: at(40) })
      expect(listIssueSnapshots(db)[0]).toMatchObject({ error: 'moved', checked_at: at(40) })
    })
  })

  describe('the dependency section, bound to its fetch (slice 2 §5.3)', () => {
    const ok = DEPS as Extract<IssueDependencies, { status: 'ok' }>

    it('is written in the same statement as the snapshot, bound to its fetched_at, and read back parsed', () => {
      const writes: string[] = []
      const prepare = db.prepare.bind(db)
      db.prepare = ((sql: string) => {
        if (/^\s*(INSERT|UPDATE)/i.test(sql) && /issue_snapshots/.test(sql)) writes.push(sql)
        return prepare(sql)
      }) as typeof db.prepare
      try {
        expect(upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: DEPS, startedAt: at(10) })).toBe(true)
      } finally {
        db.prepare = prepare
      }
      expect(writes).toHaveLength(1)
      expect(listIssueSnapshots(db)).toEqual([{
        ...KEY, provider: 'github', snapshot: child, dependencies: DEPS, fetched_at: at(10), checked_at: at(10),
        error: null, failure: null, revision: 1,
      }])
      expect(JSON.parse(storedDependencies()!)).toEqual({ v: 1, fetched_at: at(10), ...DEPS })
    })

    it('keeps an unavailable section as unavailable, and a success without one as unknown', () => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: { status: 'unavailable' }, startedAt: at(10) })
      expect(listIssueSnapshots(db)[0]!.dependencies).toEqual({ status: 'unavailable' })
      expect(JSON.parse(storedDependencies()!)).toEqual({ v: 1, fetched_at: at(10), status: 'unavailable' })
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(20) })
      expect(storedDependencies()).toBeNull()
      expect(listIssueSnapshots(db)[0]).toMatchObject({ snapshot: child, dependencies: null })
    })

    it('stores only the fields it knows (normalized JSON)', () => {
      const noisy = {
        ...ok,
        extra: 'dropped',
        blocked_by: { ...ok.blocked_by, list: [{ ...facts('a/b#1'), body: 'never cached' }] },
      } as unknown as IssueDependencies
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: noisy, startedAt: at(10) })
      expect(JSON.parse(storedDependencies()!)).toEqual({
        v: 1, fetched_at: at(10), ...ok, blocked_by: { ...ok.blocked_by, list: [facts('a/b#1')] },
      })
      expect(storedDependencies()).not.toMatch(/never cached|extra/)
      // an unavailable section carries no lists
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: { ...ok, status: 'unavailable' } as IssueDependencies, startedAt: at(20) })
      expect(JSON.parse(storedDependencies()!)).toEqual({ v: 1, fetched_at: at(20), status: 'unavailable' })
    })

    it.each<[string, () => unknown]>([
      ['an unknown status', () => ({ ...ok, status: 'partial' })],
      ['a missing half', () => ({ status: 'ok', blocked_by: ok.blocked_by })],
      ['more open than total', () => ({ ...ok, blocking: { ...ok.blocking, open: 2 } })],
      ['a negative count', () => ({ ...ok, blocking: { ...ok.blocking, open: -1 } })],
      ['a non-integer count', () => ({ ...ok, blocked_by: { ...ok.blocked_by, total: 2.5 } })],
      ['a non-boolean truncated', () => ({ ...ok, blocking: { ...ok.blocking, truncated: 'no' } })],
      ['a list that is no array', () => ({ ...ok, blocking: { ...ok.blocking, list: {} } })],
      ['more than 50 issues', () => ({
        ...ok, blocking: { open: 51, total: 51, truncated: false, list: Array.from({ length: 51 }, (_, i) => facts(`a/b#${i + 1}`)) },
      })],
      ['an unsafe slug in the list', () => ({ ...ok, blocking: { ...ok.blocking, list: [facts('../x#1')] } })],
      ['an unknown state in the list', () => ({ ...ok, blocking: { ...ok.blocking, list: [facts('a/b#1', { state: 'MERGED' as never })] } })],
      ['child counts on a listed issue', () => ({ ...ok, blocking: { ...ok.blocking, list: [facts('a/b#1', { children_total: 1, children_completed: 0 })] } })],
      ['a listed title beyond the clip', () => ({ ...ok, blocking: { ...ok.blocking, list: [facts('a/b#1', { title: 'x'.repeat(302) })] } })],
    ])('refuses %s on write and stores nothing', (_why, mutate) => {
      expect(() => upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: mutate() as IssueDependencies, startedAt: at(10) }))
        .toThrow(/invalid issue dependencies/)
      expect(listIssueSnapshots(db)).toEqual([])
    })

    // Deliberate fixture instrumentation: production writes go through
    // upsertIssueSnapshot, which can never store these.
    it.each<[string, (text: string) => string | null]>([
      ['corrupt JSON', () => '{"v":1,'],
      ['a JSON scalar', () => '42'],
      ['a newer section version', (text) => JSON.stringify({ ...JSON.parse(text), v: 2 })],
      ['a shape that fails validation', (text) => JSON.stringify({ ...JSON.parse(text), status: 'partial' })],
      ['no fetched_at', (text) => JSON.stringify({ ...JSON.parse(text), fetched_at: undefined })],
      ['another fetch’s fetched_at: unbound', (text) => JSON.stringify({ ...JSON.parse(text), fetched_at: at(9) })],
    ])('reads %s as "unknown" and keeps the snapshot', (_why, mutate) => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: DEPS, startedAt: at(10) })
      db.prepare(`UPDATE issue_snapshots SET dependencies = ?`).run(mutate(storedDependencies()!))
      expect(listIssueSnapshots(db)[0]).toMatchObject({ snapshot: child, dependencies: null, fetched_at: at(10) })
    })

    it('reads no section beside a snapshot it cannot read', () => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, dependencies: DEPS, startedAt: at(10) })
      db.prepare(`UPDATE issue_snapshots SET snapshot = '{}'`).run()
      expect(listIssueSnapshots(db)[0]).toMatchObject({ snapshot: null, dependencies: null })
    })
  })

  describe('reads never throw', () => {
    // Deliberate fixture instrumentation: production writes go through
    // upsertIssueSnapshot, which can never store these.
    it.each([
      ['corrupt JSON', '{"v":1,'],
      ['a JSON scalar', '42'],
      ['a newer snapshot version', JSON.stringify({ ...child, v: 2 })],
      ['a shape that fails v1 validation', JSON.stringify({ ...child, ancestors_end: 'bottom' })],
      ['another issue number than the key', JSON.stringify({ ...child, issue: { ...child.issue, number: 7 } })],
    ])('reads %s as "no snapshot"', (_why, text) => {
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: at(10) })
      db.prepare(`UPDATE issue_snapshots SET snapshot = ?`).run(text)
      expect(listIssueSnapshots(db)).toEqual([{
        ...KEY, provider: 'github', snapshot: null, dependencies: null, fetched_at: at(10), checked_at: at(10),
        error: null, failure: null, revision: 1,
      }])
    })

    it('classifies an error code it does not know as soft', () => {
      recordIssueFailure(db, { ...KEY, error: 'offline', startedAt: at(10) })
      db.prepare(`UPDATE issue_snapshots SET error = 'from-a-newer-build'`).run()
      expect(listIssueSnapshots(db)[0]).toMatchObject({ error: 'from-a-newer-build', failure: 'soft' })
    })
  })

  describe('pruning', () => {
    const DAY = 24 * 60 * 60_000

    it('deletes rows unchecked for 30 days, and keeps the boundary', () => {
      const now = Date.parse(at(60)) + 40 * DAY
      upsertIssueSnapshot(db, { repo: 'a/x', number: 1, snapshot: snapshot('a/x#1'), startedAt: new Date(now - 30 * DAY - 1).toISOString() })
      upsertIssueSnapshot(db, { repo: 'a/x', number: 2, snapshot: snapshot('a/x#2'), startedAt: new Date(now - 30 * DAY).toISOString() })
      recordIssueFailure(db, { repo: 'a/x', number: 3, error: 'no-gh', startedAt: new Date(now - 31 * DAY).toISOString() })
      pruneIssueSnapshots(db, { nowMs: now })
      expect(listIssueSnapshots(db).map((r) => r.number)).toEqual([2])
    })

    it('runs after every applied snapshot write', () => {
      vi.setSystemTime(Date.parse(at(0)) + 31 * DAY)
      recordIssueFailure(db, { repo: 'a/x', number: 1, error: 'offline', startedAt: at(0) })
      upsertIssueSnapshot(db, { ...KEY, snapshot: child, startedAt: new Date().toISOString() })
      expect(listIssueSnapshots(db).map((r) => r.number)).toEqual([120])
    })
  })

  describe('listIssueEntities', () => {
    it('lists open items and active and archived plans with their link fields and project state', () => {
      const open = insertItem(db, { ...SCOPE, kind: 'question', title: 'Q', repo: 'shariqh/agent-inbox', issue_ref: 120, head_repo: 'fork/agent-inbox' })
      const closedItem = insertItem(db, { ...SCOPE, kind: 'note', title: 'Done with', repo: 'shariqh/agent-inbox', issue_ref: 121 })
      resolveItem(db, closedItem)
      upsertBoard(db, { ...SCOPE, title: 'Active plan', rows: [{ label: 'Step', status: 'tracked' }], repo: 'shariqh/agent-inbox', issueRef: 117 })
      upsertBoard(db, { ...SCOPE, title: 'Old plan', rows: [], repo: 'shariqh/agent-inbox', issueRef: 119 })
      const old = getBoard(db, SCOPE.project, 'Old plan')!
      archiveBoard(db, old.id, old.revision)
      const elsewhere = insertItem(db, { ...SCOPE, project: 'retired', kind: 'question', title: 'Peek', repo: 'a/x', issue_ref: 5 })
      closeProject(db, 'retired')

      const active = listBoards(db)[0]!
      const archived = listBoards(db, { status: 'archived' })[0]!
      const item = listItems(db).find((i) => i.id === open)!
      expect(listIssueEntities(db)).toEqual(expect.arrayContaining([
        {
          kind: 'item', id: open, project: 'agent-inbox', project_closed: false, archived: false,
          repo: 'shariqh/agent-inbox', stream: '120-ahp-input', head_repo: 'fork/agent-inbox', issue_ref: 120,
          issue_pin_repo: null, issue_pin_number: null, issue_repo: null, issue_number: null, updated_at: item.updated_at,
        },
        {
          kind: 'plan', id: active.id, project: 'agent-inbox', project_closed: false, archived: false,
          repo: 'shariqh/agent-inbox', stream: '120-ahp-input', head_repo: null, issue_ref: 117, updated_at: active.updated_at,
          issue_pin_repo: null, issue_pin_number: null, issue_repo: null, issue_number: null,
        },
        {
          kind: 'plan', id: archived.id, project: 'agent-inbox', project_closed: false, archived: true,
          repo: 'shariqh/agent-inbox', stream: '120-ahp-input', head_repo: null, issue_ref: 119, updated_at: archived.updated_at,
          issue_pin_repo: null, issue_pin_number: null, issue_repo: null, issue_number: null,
        },
        expect.objectContaining({ kind: 'item', id: elsewhere, project: 'retired', project_closed: true, archived: false }),
      ]))
      expect(listIssueEntities(db)).toHaveLength(4)
      expect(listIssueEntities(db).map((e) => e.id)).not.toContain(closedItem)
    })

    it('carries plan pins and lists linked rows of active and archived plans (PR2)', () => {
      upsertBoard(db, {
        ...SCOPE, title: 'Pinned', issuePin: { repo: 'Shariqh/Agent-Inbox', number: 117 },
        rows: [{ label: 'Linked', status: 'tracked', issue: { repo: 'o/r', number: 5 } }, { label: 'Plain', status: 'tracked' }],
      })
      upsertBoard(db, { ...SCOPE, title: 'Done', rows: [{ label: 'Old', status: 'done', issue: { repo: 'o/r', number: 6 } }] })
      const pinned = getBoard(db, SCOPE.project, 'Pinned')!
      const linked = pinned.rows.find((r) => r.label === 'Linked')!
      const old = listBoards(db, { status: 'archived' })[0]!
      closeProject(db, SCOPE.project)
      const entities = listIssueEntities(db)
      expect(entities.find((e) => e.id === pinned.id)).toMatchObject({ kind: 'plan', issue_pin_repo: 'shariqh/agent-inbox', issue_pin_number: 117 })
      expect(entities.filter((e) => e.kind === 'row')).toHaveLength(2)
      expect(entities.filter((e) => e.kind === 'row')).toEqual(expect.arrayContaining([
        {
          kind: 'row', id: linked.id, project: 'agent-inbox', project_closed: true, archived: false,
          repo: null, stream: '', head_repo: null, issue_ref: null, issue_pin_repo: null, issue_pin_number: null,
          issue_repo: 'o/r', issue_number: 5, updated_at: linked.updated_at,
        },
        expect.objectContaining({ kind: 'row', id: old.rows[0]!.id, archived: true, issue_repo: 'o/r', issue_number: 6 }),
      ]))
    })

    it('follows the derived reopen of a closed project (#32)', () => {
      vi.setSystemTime(Date.parse(at(1)))
      insertItem(db, { ...SCOPE, kind: 'question', title: 'Before', repo: 'a/x', issue_ref: 5 })
      closeProject(db, SCOPE.project)
      expect(listIssueEntities(db).every((e) => e.project_closed)).toBe(true)
      vi.setSystemTime(Date.parse(at(2)))
      insertItem(db, { ...SCOPE, kind: 'question', title: 'After', repo: 'a/x', issue_ref: 6 })
      expect(listIssueEntities(db).every((e) => !e.project_closed)).toBe(true)
    })

    it('falls back to created_at for a legacy item with no updated_at', () => {
      const id = insertItem(db, { ...SCOPE, kind: 'question', title: 'Legacy', repo: 'a/x', issue_ref: 5 })
      db.prepare(`UPDATE items SET updated_at = NULL WHERE id = ?`).run(id)
      const created = listItems(db)[0]!.created_at
      expect(listIssueEntities(db)[0]).toMatchObject({ id, updated_at: created })
    })
  })
})
