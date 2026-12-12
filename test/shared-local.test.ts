// A joined project on the friend's Mac (shared project, PR 3): which of this Mac's projects is joined
// to a project on another Mac's Inbox, and the wake mirror of the asks its agents made there.
// Real temp SQLite through openDb(); fixtures are the project "garden" and the hub "studio".
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answeredSharedAsks, joinedProject, joinProject, leaveHub, leaveProject, markSharedAsks, openSharedAsks, openSharedLocal, orphanSharedAsks, recordSharedAsk,
  seeSharedAnswers, sharedAsk, sweepJoins,
} from '../src/shared-local.js'
import { SHARED_ASK_KEY } from '../src/shared-client.js'
import { endActivity, openDb, upsertActivity } from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const HUB = 'a1b2c3d4'
const OTHER_HUB = 'e5f6a7b8'
const ITEM = 'item:11111111-2222-4333-8444-555555555555'
const ROW = 'row:r-1:2'
// the pairing a join was made under: a hash of this app's pairing-file location (remoteConnect.pairing)
const PAIRING = '0123456789abcdef'
const OTHER_PAIRING = 'fedcba9876543210'

let db: Database.Database
let dbPath: string

beforeEach(() => {
  dbPath = join(scratchDir('ai-'), 'inbox.db')
  db = openDb(dbPath)
})
afterEach(() => {
  db.close()
  removeScratchDirs()
})

const openAsks = () => db.prepare(`SELECT key, answered_at, seen_at, closed_at FROM shared_asks ORDER BY key`).all() as Array<Record<string, string | null>>

describe('joined projects', () => {
  it('joins, reads back and leaves a project', () => {
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(joinProject(db, 'garden', HUB, 'studio', 'garden-shared', PAIRING)).toBe(true)
    const joined = joinedProject(db, 'garden')
    expect(joined).toMatchObject({ project: 'garden', hub: HUB, hubLabel: 'studio', hubProject: 'garden-shared' })
    expect(typeof joined?.joinedAt).toBe('string')
    expect(leaveProject(db, 'garden')).toBe(true)
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(leaveProject(db, 'garden')).toBe(false)
  })

  it('refuses a reserved project, a bad hub id and an empty or control-character name', () => {
    expect(joinProject(db, '@sessions', HUB, 'studio', 'garden', PAIRING)).toBe(false)
    expect(joinProject(db, 'garden', HUB, 'studio', '@relay', PAIRING)).toBe(false)
    expect(joinProject(db, 'garden', 'not-a-hub', 'studio', 'garden', PAIRING)).toBe(false)
    expect(joinProject(db, '', HUB, 'studio', 'garden', PAIRING)).toBe(false)
    expect(joinProject(db, 'garden', HUB, 'stu\ndio', 'garden', PAIRING)).toBe(false)
    expect(joinProject(db, 'garden', HUB, 'studio', 'x'.repeat(255), PAIRING)).toBe(false)
    // PR 3b, ruling 1: a join is made under one pairing, named by its id
    for (const pairing of ['', 'not-a-pairing', '0123456789ABCDEF', '/Users/friend/Library', undefined, 42]) {
      expect(joinProject(db, 'garden', HUB, 'studio', 'garden', pairing as never), String(pairing)).toBe(false)
    }
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(joinedProject(db, '@sessions')).toBeNull()
  })

  it('leaving a project closes its open asks; leaving a hub drops its joins and closes theirs only', () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden', PAIRING)
    joinProject(db, 'shed', HUB, 'studio', 'shed', PAIRING)
    joinProject(db, 'pond', OTHER_HUB, 'laptop', 'pond', PAIRING)
    recordSharedAsk(db, ITEM, 'garden', 's1')
    recordSharedAsk(db, ROW, 'shed', 's1')
    recordSharedAsk(db, 'item:pond-1', 'pond', 's2')
    leaveProject(db, 'garden')
    expect(openAsks().find((a) => a.key === ITEM)?.closed_at).toEqual(expect.any(String))
    expect(openAsks().find((a) => a.key === ROW)?.closed_at).toBeNull()
    // a hub's joins are dropped for this pairing only
    expect(leaveHub(db, OTHER_PAIRING, HUB)).toBe(0)
    expect(joinedProject(db, 'shed')).not.toBeNull()
    expect(leaveHub(db, PAIRING, HUB)).toBe(1)
    expect(joinedProject(db, 'shed')).toBeNull()
    expect(openAsks().find((a) => a.key === ROW)?.closed_at).toEqual(expect.any(String))
    expect(joinedProject(db, 'pond')).not.toBeNull()
    expect(openAsks().find((a) => a.key === 'item:pond-1')?.closed_at).toBeNull()
  })

  // PR 3b, ruling 1: joins belong to the pairing they were made under. Another app instance with its own
  // pairing file (a dev or proof run) shares this database, and its sweep must never drop these joins.
  it('records the pairing a join was made under, and sweeps only that pairing\'s joins to other hubs', () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden', PAIRING)
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    joinProject(db, 'pond', OTHER_HUB, 'laptop', 'pond', OTHER_PAIRING)
    expect(db.prepare(`SELECT project, pairing FROM joined_projects ORDER BY project`).all()).toEqual([
      { project: 'garden', pairing: PAIRING }, { project: 'pond', pairing: OTHER_PAIRING }, { project: 'shed', pairing: PAIRING },
    ])
    recordSharedAsk(db, ROW, 'shed', 's1')
    recordSharedAsk(db, 'item:pond-1', 'pond', 's2')
    // the file holds HUB: this pairing's join to OTHER_HUB goes, and its open ask closes
    expect(sweepJoins(db, PAIRING, HUB)).toBe(1)
    expect(joinedProject(db, 'shed')).toBeNull()
    expect(openAsks().find((a) => a.key === ROW)?.closed_at).toEqual(expect.any(String))
    expect(joinedProject(db, 'garden')).not.toBeNull()
    // another pairing's join to the same hub is not this pairing's to drop
    expect(joinedProject(db, 'pond')).not.toBeNull()
    expect(openAsks().find((a) => a.key === 'item:pond-1')?.closed_at).toBeNull()
    // no hub stored: every join of this pairing goes, and only those
    expect(sweepJoins(db, PAIRING, null)).toBe(1)
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(joinedProject(db, 'pond')).not.toBeNull()
    // a value that is not a pairing id or a hub id drops nothing
    expect(sweepJoins(db, 'not-a-pairing', null)).toBe(0)
    expect(sweepJoins(db, OTHER_PAIRING, 'studio')).toBe(0)
    expect(joinedProject(db, 'pond')).not.toBeNull()
  })

  it('never sweeps a join with no pairing (one made before the column existed)', () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden', PAIRING)
    db.prepare(`UPDATE joined_projects SET pairing = NULL`).run()
    expect(sweepJoins(db, PAIRING, null)).toBe(0)
    expect(leaveHub(db, PAIRING, HUB)).toBe(0)
    expect(joinedProject(db, 'garden')).not.toBeNull()
  })

  it('adds the pairing column to a joined_projects table made without it', () => {
    const path = join(scratchDir('ai-'), 'inbox.db')
    const old = new BetterSqlite3(path)
    old.exec(`CREATE TABLE joined_projects (project TEXT PRIMARY KEY, hub TEXT NOT NULL, hub_label TEXT NOT NULL, hub_project TEXT NOT NULL, joined_at TEXT NOT NULL);
              INSERT INTO joined_projects VALUES ('garden', '${HUB}', 'studio', 'garden', '2026-12-10T00:00:00.000Z')`)
    old.close()
    const migrated = openDb(path)
    try {
      expect(migrated.prepare(`SELECT project, pairing FROM joined_projects`).all()).toEqual([{ project: 'garden', pairing: null }])
      expect(sweepJoins(migrated, PAIRING, null)).toBe(0)
      expect(joinProject(migrated, 'shed', HUB, 'studio', 'shed', PAIRING)).toBe(true)
      expect(sweepJoins(migrated, PAIRING, null)).toBe(1)
      expect(joinedProject(migrated, 'garden')).not.toBeNull()
    } finally {
      migrated.close()
    }
  })

  it('opens its own connection for Electron main: joins, open asks, the hub\'s list and leaving', () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden-shared', PAIRING)
    joinProject(db, 'shed', HUB, 'studio', 'shed-shared', PAIRING)
    const local = openSharedLocal(dbPath)
    try {
      expect(local.joinedProject('garden')).toMatchObject({ hub: HUB, hubProject: 'garden-shared' })
      expect(local.joinedProject('pond')).toBeNull()
      expect(local.openAsks(HUB)).toBe('none')
      recordSharedAsk(db, ITEM, 'garden', 's1')
      recordSharedAsk(db, ROW, 'shed', 's1')
      expect(local.openAsks(HUB)).toBe('unseen')
      expect(local.markAsks(HUB, [{ key: ITEM, answered: true, revision: 1 }, { key: ROW, answered: false, revision: 0 }], { listedAt: new Date(Date.now() + 1_000).toISOString() }))
        .toEqual({ answered: 1, closed: 0 })
      expect(sharedAsk(db, ITEM)?.answered_at).toEqual(expect.any(String))
      expect(local.leaveProject('garden')).toBe(true)
      expect(joinedProject(db, 'garden')).toBeNull()
      expect(sharedAsk(db, ITEM)?.closed_at).toEqual(expect.any(String))
      expect(local.leaveHub(PAIRING, HUB)).toBe(1)
      expect(joinedProject(db, 'shed')).toBeNull()
      expect(local.openAsks(HUB)).toBe('none')
    } finally {
      local.close()
    }
  })

  it('has open asks for a hub only while an open ask belongs to a project joined to that hub', () => {
    expect(openSharedAsks(db, HUB)).toBe('none')
    joinProject(db, 'garden', HUB, 'studio', 'garden', PAIRING)
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed', PAIRING)
    // an ask of a project joined to another hub is that hub's
    recordSharedAsk(db, ITEM, 'shed', 's1')
    expect(openSharedAsks(db, HUB)).toBe('none')
    expect(openSharedAsks(db, OTHER_HUB)).toBe('unseen')
    // an ask of a project no longer joined counts for no hub
    recordSharedAsk(db, ROW, 'pond', 's1')
    expect(openSharedAsks(db, HUB)).toBe('none')
    recordSharedAsk(db, 'item:22222222-2222-4333-8444-555555555555', 'garden', 's1')
    expect(openSharedAsks(db, HUB)).toBe('unseen')
    // a closed ask is not open
    markSharedAsks(db, HUB, [], { listedAt: new Date(Date.now() + 1_000).toISOString() })
    expect(openSharedAsks(db, HUB)).toBe('none')
    // PR 3b, ruling 5: 'seen' once every open ask is answered and seen, 'unseen' while one is not
    recordSharedAsk(db, 'item:33333333-2222-4333-8444-555555555555', 'garden', 's1')
    markSharedAsks(db, HUB, [{ key: 'item:33333333-2222-4333-8444-555555555555', answered: true, revision: 1 }], { listedAt: new Date(Date.now() + 1_000).toISOString() })
    expect(openSharedAsks(db, HUB)).toBe('unseen')
    seeSharedAnswers(db, 's1', ['item:33333333-2222-4333-8444-555555555555'])
    expect(openSharedAsks(db, HUB)).toBe('seen')
    recordSharedAsk(db, 'item:44444444-2222-4333-8444-555555555555', 'garden', 's1')
    expect(openSharedAsks(db, HUB)).toBe('unseen')
    // a value that is not a hub id has none
    expect(openSharedAsks(db, 'studio')).toBe('none')
    expect(openSharedAsks(db, 42 as unknown as string)).toBe('none')
  })
})

describe('the wake mirror of asks made on the hub', () => {
  beforeEach(() => {
    joinProject(db, 'garden', HUB, 'studio', 'garden', PAIRING)
  })

  it('records an ask once; a repeat changes nothing', () => {
    expect(recordSharedAsk(db, ITEM, 'garden', 's1')).toBe(true)
    expect(recordSharedAsk(db, ITEM, 'garden', 's2')).toBe(false)
    expect(db.prepare(`SELECT session FROM shared_asks WHERE key = ?`).get(ITEM)).toEqual({ session: 's1' })
    expect(recordSharedAsk(db, '', 'garden', 's1')).toBe(false)
    expect(recordSharedAsk(db, ROW, 'garden', '')).toBe(false)
  })

  // final review, finding 2: a key reaches a watch's shell_id, so only an ask key's shape is recorded
  it('records only a key of an ask\'s shape: item:<id> or row:<id>:<positive action_version>', () => {
    const hostile = "x' $(touch /tmp/ai-pwned) '"
    for (const key of [`row:${hostile}:7`, `item:${hostile}`, 'row:abc:0', 'row:abc:-1', 'row:abc:', 'row:a_b:2', 'item:', 'thing:abc', `item:${'a'.repeat(65)}`]) {
      expect(recordSharedAsk(db, key, 'garden', 's1'), key).toBe(false)
    }
    expect(openAsks()).toEqual([])
    expect(recordSharedAsk(db, 'row:abc:1', 'garden', 's1')).toBe(true)
    expect(recordSharedAsk(db, `item:${'a'.repeat(64)}`, 'garden', 's1')).toBe(true)
  })

  it('checks the same key shape the client and the watcher check', () => {
    // src/shared-local.ts keeps its own copy (it imports only the store); the two must stay one rule
    const local = readFileSync(join(import.meta.dirname, '..', 'src', 'shared-local.ts'), 'utf8')
    expect(local).toContain(SHARED_ASK_KEY.source)
  })

  it('marks listed answers, closes asks the hub no longer lists, and leaves an ask newer than the list', () => {
    recordSharedAsk(db, ITEM, 'garden', 's1')
    recordSharedAsk(db, ROW, 'garden', 's1')
    const listedAt = new Date(Date.now() + 1000).toISOString()
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }], { listedAt })).toEqual({ answered: 1, closed: 1 })
    const [item, row] = [openAsks().find((a) => a.key === ITEM)!, openAsks().find((a) => a.key === ROW)!]
    expect(item.answered_at).toEqual(expect.any(String))
    expect(item.closed_at).toBeNull()
    expect(row.closed_at).toEqual(expect.any(String))
    // an answer already marked is not marked again
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }], { listedAt })).toEqual({ answered: 0, closed: 0 })
    // an ask recorded after the list was read is not closed by that list
    recordSharedAsk(db, 'item:new', 'garden', 's1')
    expect(markSharedAsks(db, HUB, [], { listedAt: '2000-01-01T00:00:00.000Z' })).toEqual({ answered: 0, closed: 0 })
    // another hub's list touches nothing here
    expect(markSharedAsks(db, OTHER_HUB, [], {})).toEqual({ answered: 0, closed: 0 })
    expect(openAsks().find((a) => a.key === 'item:new')?.closed_at).toBeNull()
  })

  // task 3.2, ruling 3: one session's pending never marks another session's answers seen
  it('lists the answered, unseen asks of the given sessions only, and marks seen only a session\'s own keys', () => {
    joinProject(db, 'shed', HUB, 'studio', 'shed', PAIRING)
    // both sessions' servers still run (PR 3b: a gone one's asks may be marked by the session that delivered them)
    for (const session of ['s1', 's2']) {
      upsertActivity(db, { session, project: 'garden', stream: '', agent: 'claude-code', doing: 'open', idle: true, claim: false, server_pid: process.pid })
    }
    recordSharedAsk(db, ITEM, 'garden', 's1')
    recordSharedAsk(db, ROW, 'shed', 's2')
    recordSharedAsk(db, 'item:open-1', 'garden', 's1')
    markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }, { key: ROW, answered: true, revision: 1 }, { key: 'item:open-1', answered: false, revision: 0 }],
      { listedAt: new Date(Date.now() + 1000).toISOString() })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([{ key: ITEM, project: 'garden', session: 's1' }])
    expect(answeredSharedAsks(db, ['s1', 's2']).map((a) => a.key).sort()).toEqual([ITEM, ROW].sort())
    expect(answeredSharedAsks(db, [])).toEqual([])
    // s1 cannot mark s2's answer seen, even when it names the key
    expect(seeSharedAnswers(db, 's1', [ITEM, ROW])).toBe(1)
    expect(answeredSharedAsks(db, ['s1', 's2'])).toEqual([{ key: ROW, project: 'shed', session: 's2' }])
    expect(seeSharedAnswers(db, 's1', [ITEM])).toBe(0)
    expect(seeSharedAnswers(db, 's2', [ROW])).toBe(1)
    expect(answeredSharedAsks(db, ['s1', 's2'])).toEqual([])
  })

  // PR 3b, ruling 4: a resumed Claude Code session, or one with no host link, has a new server; the asks its
  // earlier server made would otherwise wake no one, and never be marked seen
  describe('asks of a session whose server is gone', () => {
    const live = (session: string) => upsertActivity(db, {
      session, project: 'garden', stream: '', agent: 'claude-code', doing: 'open', idle: true, claim: false, server_pid: process.pid,
    })
    const listedAt = () => new Date(Date.now() + 1000).toISOString()

    it('are listed for a project, unseen ones only, with whether each is answered; a live session\'s never are', () => {
      joinProject(db, 'shed', HUB, 'studio', 'shed', PAIRING)
      live('s-live')
      live('s-ended')
      endActivity(db, 's-ended')
      recordSharedAsk(db, ITEM, 'garden', 's-gone')
      recordSharedAsk(db, ROW, 'garden', 's-ended')
      recordSharedAsk(db, 'item:live-1', 'garden', 's-live')
      recordSharedAsk(db, 'item:shed-1', 'shed', 's-gone')
      recordSharedAsk(db, 'item:mine-1', 'garden', 's-me')
      markSharedAsks(db, HUB, [
        { key: ITEM, answered: true, revision: 1 }, { key: ROW, answered: false, revision: 0 }, { key: 'item:live-1', answered: true, revision: 1 },
        { key: 'item:shed-1', answered: true, revision: 1 }, { key: 'item:mine-1', answered: true, revision: 1 },
      ], { listedAt: listedAt() })
      // the caller's own servers are its own business: answeredSharedAsks covers them
      expect(orphanSharedAsks(db, ['garden'], ['s-me'])).toEqual([
        { key: ITEM, project: 'garden', session: 's-gone', answered: true },
        { key: ROW, project: 'garden', session: 's-ended', answered: false },
      ])
      expect(orphanSharedAsks(db, ['garden', 'shed', '@sessions'], ['s-me']).map((a) => a.key)).toEqual([ITEM, ROW, 'item:shed-1'])
      expect(orphanSharedAsks(db, [], [])).toEqual([])
      seeSharedAnswers(db, 's-me', [ITEM])
      expect(orphanSharedAsks(db, ['garden'], ['s-me']).map((a) => a.key)).toEqual([ROW])
    })

    it('are marked seen by the pending of any session that delivered them; a live session\'s never are', () => {
      live('s-live')
      recordSharedAsk(db, ITEM, 'garden', 's-gone')
      recordSharedAsk(db, 'item:live-1', 'garden', 's-live')
      markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }, { key: 'item:live-1', answered: true, revision: 1 }], { listedAt: listedAt() })
      expect(seeSharedAnswers(db, 's-resumed', [ITEM, 'item:live-1'])).toBe(1)
      expect(sharedAsk(db, ITEM)?.seen_at).toEqual(expect.any(String))
      expect(sharedAsk(db, 'item:live-1')?.seen_at).toBeNull()
      expect(answeredSharedAsks(db, ['s-live'])).toEqual([{ key: 'item:live-1', project: 'garden', session: 's-live' }])
    })
  })

  it('an answer pending delivered before the app marked it is marked answered and seen together, so it never wakes later', () => {
    recordSharedAsk(db, ITEM, 'garden', 's1')
    expect(seeSharedAnswers(db, 's1', [ITEM])).toBe(1)
    const ask = sharedAsk(db, ITEM)!
    expect(ask).toMatchObject({ key: ITEM, project: 'garden', session: 's1', closed_at: null })
    expect([typeof ask.answered_at, typeof ask.seen_at]).toEqual(['string', 'string'])
    // the app's list then marks nothing new, and no session sees it as unseen
    markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }], { listedAt: new Date(Date.now() + 1000).toISOString() })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([])
    expect(sharedAsk(db, 'item:missing')).toBeNull()
    expect(seeSharedAnswers(db, 's1', ['', 5 as never])).toBe(0)
  })

  // final review, finding 4: main applies the list every 5 s; a pass that changes nothing takes no write lock
  it('takes the write lock only when the list would change an ask', () => {
    recordSharedAsk(db, ITEM, 'garden', 's1')
    recordSharedAsk(db, ROW, 'garden', 's1')
    const listedAt = new Date(Date.now() + 1000).toISOString()
    const transaction = vi.spyOn(db, 'transaction')
    try {
      // the first list keeps each ask's revision (PR 3b), in one transaction
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: false, revision: 0 }, { key: ROW, answered: false, revision: 0 }], { listedAt })).toEqual({ answered: 0, closed: 0 })
      expect(transaction).toHaveBeenCalledTimes(1)
      // both still open and unanswered on the hub: nothing changes, nothing is written
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: false, revision: 0 }, { key: ROW, answered: false, revision: 0 }], { listedAt })).toEqual({ answered: 0, closed: 0 })
      // an ask left out, but recorded after the list was asked for: nothing changes either
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: false, revision: 0 }], { listedAt: '2000-01-01T00:00:00.000Z' })).toEqual({ answered: 0, closed: 0 })
      expect(transaction).toHaveBeenCalledTimes(1)
      // an answer: written, in one transaction
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }, { key: ROW, answered: false, revision: 0 }], { listedAt })).toEqual({ answered: 1, closed: 0 })
      expect(transaction).toHaveBeenCalledTimes(2)
      // the same list again changes nothing, and takes no lock
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }, { key: ROW, answered: false, revision: 0 }], { listedAt })).toEqual({ answered: 0, closed: 0 })
      expect(transaction).toHaveBeenCalledTimes(2)
      // an ask the hub no longer lists is closed, in one transaction
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }], { listedAt })).toEqual({ answered: 0, closed: 1 })
      expect(transaction).toHaveBeenCalledTimes(3)
    } finally {
      transaction.mockRestore()
    }
  })

  it('ignores a list that is not one of { key, answered, revision }', () => {
    recordSharedAsk(db, ITEM, 'garden', 's1')
    expect(markSharedAsks(db, HUB, 'nope' as never, {})).toEqual({ answered: 0, closed: 0 })
    expect(markSharedAsks(db, HUB, [{ key: 5, answered: 'yes' }] as never, {})).toEqual({ answered: 0, closed: 0 })
    // PR 3b, ruling 3: a missing or invalid revision fails the whole list closed
    for (const revision of [undefined, null, -1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1]) {
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision }] as never, {}), String(revision)).toEqual({ answered: 0, closed: 0 })
    }
    expect(openAsks()[0]).toMatchObject({ answered_at: null, closed_at: null })
  })

  // PR 3b, ruling 3: the person changed an answer the agent had already seen, so the agent is woken again
  it('a newer revision of an answer already seen marks it unseen again; an unchanged one, or an unanswered one, does not', () => {
    const listedAt = new Date(Date.now() + 1000).toISOString()
    recordSharedAsk(db, ITEM, 'garden', 's1')
    recordSharedAsk(db, ROW, 'garden', 's1')
    markSharedAsks(db, HUB, [{ key: ITEM, answered: false, revision: 0 }, { key: ROW, answered: false, revision: 0 }], { listedAt })
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }, { key: ROW, answered: true, revision: 1765400000000 }], { listedAt }))
      .toEqual({ answered: 2, closed: 0 })
    expect(seeSharedAnswers(db, 's1', [ITEM, ROW])).toBe(2)
    expect(answeredSharedAsks(db, ['s1'])).toEqual([])
    // the same revisions again: nothing changes, and no write lock is taken
    const transaction = vi.spyOn(db, 'transaction')
    try {
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }, { key: ROW, answered: true, revision: 1765400000000 }], { listedAt }))
        .toEqual({ answered: 0, closed: 0 })
      expect(transaction).not.toHaveBeenCalled()
    } finally {
      transaction.mockRestore()
    }
    // the person changes the question's answer: it is unseen again, and its session wakes for it
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 2 }, { key: ROW, answered: true, revision: 1765400000000 }], { listedAt }))
      .toEqual({ answered: 1, closed: 0 })
    expect(sharedAsk(db, ITEM)).toMatchObject({ seen_at: null, answered_at: expect.any(String) })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([{ key: ITEM, project: 'garden', session: 's1' }])
    expect(seeSharedAnswers(db, 's1', [ITEM])).toBe(1)
    // the step's note is cleared: nothing to wake for, but the revision is kept, so a new note wakes it
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 2 }, { key: ROW, answered: false, revision: 1765400005000 }], { listedAt }))
      .toEqual({ answered: 0, closed: 0 })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([])
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 2 }, { key: ROW, answered: true, revision: 1765400009000 }], { listedAt }))
      .toEqual({ answered: 1, closed: 0 })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([{ key: ROW, project: 'garden', session: 's1' }])
  })

  // review of PR 3b, Minor 1: the hub allows undoing "I've done my part" only while it is undelivered, which is
  // when the mirror holds it answered and unseen; the undo must clear the answer, or it wakes for nothing forever
  it('an answer undone before it was seen is unanswered again, and counts as an open, unanswered ask', () => {
    const listedAt = new Date(Date.now() + 1000).toISOString()
    recordSharedAsk(db, ROW, 'garden', 's1')
    markSharedAsks(db, HUB, [{ key: ROW, answered: true, revision: 1765400000000 }], { listedAt })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([{ key: ROW, project: 'garden', session: 's1' }])
    expect(markSharedAsks(db, HUB, [{ key: ROW, answered: false, revision: 1765400003000 }], { listedAt })).toEqual({ answered: 0, closed: 0 })
    expect(sharedAsk(db, ROW)).toMatchObject({ answered_at: null, seen_at: null, closed_at: null })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([])
    expect(orphanSharedAsks(db, ['garden'], [])).toEqual([{ key: ROW, project: 'garden', session: 's1', answered: false }])
    expect(openSharedAsks(db, HUB)).toBe('unseen')
    // answered again: it wakes again
    expect(markSharedAsks(db, HUB, [{ key: ROW, answered: true, revision: 1765400009000 }], { listedAt })).toEqual({ answered: 1, closed: 0 })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([{ key: ROW, project: 'garden', session: 's1' }])
  })

  it('an answer pending saw before the app read any revision of it is not woken again by the first one read', () => {
    recordSharedAsk(db, ITEM, 'garden', 's1')
    expect(seeSharedAnswers(db, 's1', [ITEM])).toBe(1)
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true, revision: 1 }], { listedAt: new Date(Date.now() + 1000).toISOString() }))
      .toEqual({ answered: 0, closed: 0 })
    expect(answeredSharedAsks(db, ['s1'])).toEqual([])
  })
})
