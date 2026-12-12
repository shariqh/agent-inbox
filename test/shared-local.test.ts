// A joined project on the friend's Mac (shared project, PR 3): which of this Mac's projects is joined
// to a project on another Mac's Inbox, and the wake mirror of the asks its agents made there.
// Real temp SQLite through openDb(); fixtures are the project "garden" and the hub "studio".
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answeredSharedAsks, hasOpenSharedAsks, joinedHubs, joinedProject, joinProject, leaveHub, leaveProject, markSharedAsks, openSharedLocal, recordSharedAsk,
  seeSharedAnswers, sharedAsk,
} from '../src/shared-local.js'
import { SHARED_ASK_KEY } from '../src/shared-client.js'
import { openDb } from '../src/store.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const HUB = 'a1b2c3d4'
const OTHER_HUB = 'e5f6a7b8'
const ITEM = 'item:11111111-2222-4333-8444-555555555555'
const ROW = 'row:r-1:2'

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
    expect(joinProject(db, 'garden', HUB, 'studio', 'garden-shared')).toBe(true)
    const joined = joinedProject(db, 'garden')
    expect(joined).toMatchObject({ project: 'garden', hub: HUB, hubLabel: 'studio', hubProject: 'garden-shared' })
    expect(typeof joined?.joinedAt).toBe('string')
    expect(leaveProject(db, 'garden')).toBe(true)
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(leaveProject(db, 'garden')).toBe(false)
  })

  it('refuses a reserved project, a bad hub id and an empty or control-character name', () => {
    expect(joinProject(db, '@sessions', HUB, 'studio', 'garden')).toBe(false)
    expect(joinProject(db, 'garden', HUB, 'studio', '@relay')).toBe(false)
    expect(joinProject(db, 'garden', 'not-a-hub', 'studio', 'garden')).toBe(false)
    expect(joinProject(db, '', HUB, 'studio', 'garden')).toBe(false)
    expect(joinProject(db, 'garden', HUB, 'stu\ndio', 'garden')).toBe(false)
    expect(joinProject(db, 'garden', HUB, 'studio', 'x'.repeat(255))).toBe(false)
    expect(joinedProject(db, 'garden')).toBeNull()
    expect(joinedProject(db, '@sessions')).toBeNull()
  })

  it('leaving a project closes its open asks; leaving a hub drops its joins and closes theirs only', () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden')
    joinProject(db, 'shed', HUB, 'studio', 'shed')
    joinProject(db, 'pond', OTHER_HUB, 'laptop', 'pond')
    recordSharedAsk(db, ITEM, 'garden', 's1')
    recordSharedAsk(db, ROW, 'shed', 's1')
    recordSharedAsk(db, 'item:pond-1', 'pond', 's2')
    leaveProject(db, 'garden')
    expect(openAsks().find((a) => a.key === ITEM)?.closed_at).toEqual(expect.any(String))
    expect(openAsks().find((a) => a.key === ROW)?.closed_at).toBeNull()
    expect(leaveHub(db, HUB)).toBe(1)
    expect(joinedProject(db, 'shed')).toBeNull()
    expect(openAsks().find((a) => a.key === ROW)?.closed_at).toEqual(expect.any(String))
    expect(joinedProject(db, 'pond')).not.toBeNull()
    expect(openAsks().find((a) => a.key === 'item:pond-1')?.closed_at).toBeNull()
  })

  it('lists the hubs projects are joined to, each once', () => {
    expect(joinedHubs(db)).toEqual([])
    joinProject(db, 'garden', HUB, 'studio', 'garden')
    joinProject(db, 'shed', HUB, 'studio', 'shed')
    joinProject(db, 'pond', OTHER_HUB, 'laptop', 'pond')
    expect(joinedHubs(db)).toEqual([HUB, OTHER_HUB].sort())
    const opened = openSharedLocal(dbPath)
    try {
      expect(opened.joinedHubs()).toEqual([HUB, OTHER_HUB].sort())
    } finally {
      opened.close()
    }
  })

  it('opens its own connection for Electron main: joins, open asks, the hub\'s list and leaving', () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden-shared')
    joinProject(db, 'shed', HUB, 'studio', 'shed-shared')
    const local = openSharedLocal(dbPath)
    try {
      expect(local.joinedProject('garden')).toMatchObject({ hub: HUB, hubProject: 'garden-shared' })
      expect(local.joinedProject('pond')).toBeNull()
      expect(local.hasOpenAsks(HUB)).toBe(false)
      recordSharedAsk(db, ITEM, 'garden', 's1')
      recordSharedAsk(db, ROW, 'shed', 's1')
      expect(local.hasOpenAsks(HUB)).toBe(true)
      expect(local.markAsks(HUB, [{ key: ITEM, answered: true }, { key: ROW, answered: false }], { listedAt: new Date(Date.now() + 1_000).toISOString() }))
        .toEqual({ answered: 1, closed: 0 })
      expect(sharedAsk(db, ITEM)?.answered_at).toEqual(expect.any(String))
      expect(local.leaveProject('garden')).toBe(true)
      expect(joinedProject(db, 'garden')).toBeNull()
      expect(sharedAsk(db, ITEM)?.closed_at).toEqual(expect.any(String))
      expect(local.leaveHub(HUB)).toBe(1)
      expect(joinedProject(db, 'shed')).toBeNull()
      expect(local.hasOpenAsks(HUB)).toBe(false)
    } finally {
      local.close()
    }
  })

  it('has open asks for a hub only while an open ask belongs to a project joined to that hub', () => {
    expect(hasOpenSharedAsks(db, HUB)).toBe(false)
    joinProject(db, 'garden', HUB, 'studio', 'garden')
    joinProject(db, 'shed', OTHER_HUB, 'laptop', 'shed')
    // an ask of a project joined to another hub is that hub's
    recordSharedAsk(db, ITEM, 'shed', 's1')
    expect(hasOpenSharedAsks(db, HUB)).toBe(false)
    expect(hasOpenSharedAsks(db, OTHER_HUB)).toBe(true)
    // an ask of a project no longer joined counts for no hub
    recordSharedAsk(db, ROW, 'pond', 's1')
    expect(hasOpenSharedAsks(db, HUB)).toBe(false)
    recordSharedAsk(db, 'item:22222222-2222-4333-8444-555555555555', 'garden', 's1')
    expect(hasOpenSharedAsks(db, HUB)).toBe(true)
    // a closed ask is not open
    markSharedAsks(db, HUB, [], { listedAt: new Date(Date.now() + 1_000).toISOString() })
    expect(hasOpenSharedAsks(db, HUB)).toBe(false)
    // a value that is not a hub id has none
    expect(hasOpenSharedAsks(db, 'studio')).toBe(false)
    expect(hasOpenSharedAsks(db, 42 as unknown as string)).toBe(false)
  })
})

describe('the wake mirror of asks made on the hub', () => {
  beforeEach(() => {
    joinProject(db, 'garden', HUB, 'studio', 'garden')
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
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true }], { listedAt })).toEqual({ answered: 1, closed: 1 })
    const [item, row] = [openAsks().find((a) => a.key === ITEM)!, openAsks().find((a) => a.key === ROW)!]
    expect(item.answered_at).toEqual(expect.any(String))
    expect(item.closed_at).toBeNull()
    expect(row.closed_at).toEqual(expect.any(String))
    // an answer already marked is not marked again
    expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true }], { listedAt })).toEqual({ answered: 0, closed: 0 })
    // an ask recorded after the list was read is not closed by that list
    recordSharedAsk(db, 'item:new', 'garden', 's1')
    expect(markSharedAsks(db, HUB, [], { listedAt: '2000-01-01T00:00:00.000Z' })).toEqual({ answered: 0, closed: 0 })
    // another hub's list touches nothing here
    expect(markSharedAsks(db, OTHER_HUB, [], {})).toEqual({ answered: 0, closed: 0 })
    expect(openAsks().find((a) => a.key === 'item:new')?.closed_at).toBeNull()
  })

  // task 3.2, ruling 3: one session's pending never marks another session's answers seen
  it('lists the answered, unseen asks of the given sessions only, and marks seen only a session\'s own keys', () => {
    joinProject(db, 'shed', HUB, 'studio', 'shed')
    recordSharedAsk(db, ITEM, 'garden', 's1')
    recordSharedAsk(db, ROW, 'shed', 's2')
    recordSharedAsk(db, 'item:open-1', 'garden', 's1')
    markSharedAsks(db, HUB, [{ key: ITEM, answered: true }, { key: ROW, answered: true }, { key: 'item:open-1', answered: false }],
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

  it('an answer pending delivered before the app marked it is marked answered and seen together, so it never wakes later', () => {
    recordSharedAsk(db, ITEM, 'garden', 's1')
    expect(seeSharedAnswers(db, 's1', [ITEM])).toBe(1)
    const ask = sharedAsk(db, ITEM)!
    expect(ask).toMatchObject({ key: ITEM, project: 'garden', session: 's1', closed_at: null })
    expect([typeof ask.answered_at, typeof ask.seen_at]).toEqual(['string', 'string'])
    // the app's list then marks nothing new, and no session sees it as unseen
    markSharedAsks(db, HUB, [{ key: ITEM, answered: true }], { listedAt: new Date(Date.now() + 1000).toISOString() })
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
      // both still open and unanswered on the hub: nothing changes, nothing is written
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: false }, { key: ROW, answered: false }], { listedAt })).toEqual({ answered: 0, closed: 0 })
      // an ask left out, but recorded after the list was asked for: nothing changes either
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: false }], { listedAt: '2000-01-01T00:00:00.000Z' })).toEqual({ answered: 0, closed: 0 })
      expect(transaction).not.toHaveBeenCalled()
      // an answer: written, in one transaction
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true }, { key: ROW, answered: false }], { listedAt })).toEqual({ answered: 1, closed: 0 })
      expect(transaction).toHaveBeenCalledTimes(1)
      // the same list again changes nothing, and takes no lock
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true }, { key: ROW, answered: false }], { listedAt })).toEqual({ answered: 0, closed: 0 })
      expect(transaction).toHaveBeenCalledTimes(1)
      // an ask the hub no longer lists is closed, in one transaction
      expect(markSharedAsks(db, HUB, [{ key: ITEM, answered: true }], { listedAt })).toEqual({ answered: 0, closed: 1 })
      expect(transaction).toHaveBeenCalledTimes(2)
    } finally {
      transaction.mockRestore()
    }
  })

  it('ignores a list that is not one of { key, answered }', () => {
    recordSharedAsk(db, ITEM, 'garden', 's1')
    expect(markSharedAsks(db, HUB, 'nope' as never, {})).toEqual({ answered: 0, closed: 0 })
    expect(markSharedAsks(db, HUB, [{ key: 5, answered: 'yes' }] as never, {})).toEqual({ answered: 0, closed: 0 })
    expect(openAsks()[0]?.closed_at).toBeNull()
  })
})
