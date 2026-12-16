// Shared project, release 1, task 1.4: one core for the question and plan tools. The stdio
// server calls it with `person: null` (the owner); the hub's guest route will call it with a
// guest's person id. These tests drive the core directly, as that second caller will.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { ZodError } from 'zod'
import { annotateBoardRow, annotateItem, getItem, markRowHandled, openDb, replyItem, setOwnerName, upsertPerson } from '../src/store.js'
import { makeContextLedger } from '../src/shape.js'
import { runInboxTool } from '../src/inbox-tools.js'
import type { ToolCaller } from '../src/inbox-tools.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

let db: Database.Database
let friend: string

beforeEach(() => {
  db = openDb(join(scratchDir('ai-'), 'inbox.db'))
  friend = upsertPerson(db, 'friend@example.com', 'Friend')
})
afterEach(() => {
  db.close()
  removeScratchDirs()
})

const caller = (person: string | null, extra: Partial<ToolCaller> = {}): ToolCaller => ({
  project: 'garden',
  stream: 'main',
  agent: 'claude-code',
  session: person === null ? 's-owner' : 's-friend',
  person,
  repo: null,
  issue: null,
  issueRef: () => null,
  headRepo: () => null,
  repoRoot: null,
  ...extra,
})
const run = (person: string | null, tool: Parameters<typeof runInboxTool>[2], args: unknown) =>
  runInboxTool(db, caller(person), tool, args, makeContextLedger())

const question = { kind: 'question', title: 'Water the beds?', detail: 'The beds are dry.', next_step: 'Choose one.', action_owner: 'decision', impact: 'The seedlings wilt.', options: [{ label: 'Yes' }, { label: 'No' }] }
const blockedRow = { label: 'dig', status: 'blocked', note: 'The spade is lost.', next_step: 'Find the spade.', action_owner: 'task', impact: 'Nothing gets dug.' }

describe('runInboxTool', () => {
  it('writes the friend’s card when the caller is the friend, and says it is a new ask', () => {
    const out = run(friend, 'flag', question)
    const id = out.result.id as string
    expect(getItem(db, id)?.person).toBe(friend)
    expect(out.newAsk).toEqual({ kind: 'item', id })
  })

  it('writes the owner’s card for person null, with no by or answered_by on the owner’s own reads', () => {
    const id = run(null, 'flag', question).result.id as string
    expect(getItem(db, id)?.person).toBeNull()
    replyItem(db, id, 'Yes')
    const items = run(null, 'pending', {}).result.items as Array<Record<string, unknown>>
    expect(items).toHaveLength(1)
    expect(items[0]).not.toHaveProperty('by')
    expect(items[0]).not.toHaveProperty('answered_by')
  })

  it('board_get shows the owner’s rows to the friend with by: "the owner", and the friend’s own rows without it', () => {
    run(null, 'board_upsert', { title: 'beds', rows: [{ label: 'rake', status: 'tracked' }] })
    const board = run(friend, 'board_get', { title: 'beds' }).result as { revision: number; rows: Array<Record<string, unknown>> }
    expect(board.rows.find((r) => r.label === 'rake')?.by).toBe('the owner')
    run(friend, 'board_row', { title: 'beds', board_version: board.revision, label: 'seed', status: 'tracked' })
    const again = run(friend, 'board_get', { title: 'beds' }).result as { rows: Array<Record<string, unknown>> }
    expect(again.rows.find((r) => r.label === 'rake')?.by).toBe('the owner')
    expect(again.rows.find((r) => r.label === 'seed')).not.toHaveProperty('by')
    // and the owner sees the friend's step by the friend's name, in the titled and the summary read
    const owners = run(null, 'board_get', { title: 'beds' }).result as { rows: Array<Record<string, unknown>> }
    expect(owners.rows.find((r) => r.label === 'seed')?.by).toBe('Friend')
    expect(owners.rows.find((r) => r.label === 'rake')).not.toHaveProperty('by')
    const summary = run(null, 'board_get', {}).result as { boards: Array<{ rows: Array<Record<string, unknown>> }> }
    expect(summary.boards[0]!.rows.find((r) => r.label === 'seed')?.by).toBe('Friend')
  })

  it('names the owner by their stored name once they set one', () => {
    setOwnerName(db, 'Sam')
    run(null, 'board_upsert', { title: 'beds', rows: [{ label: 'rake', status: 'tracked' }] })
    const board = run(friend, 'board_get', { title: 'beds' }).result as { rows: Array<Record<string, unknown>> }
    expect(board.rows[0]?.by).toBe('Sam')
  })

  it('pending gives the friend their own cards and steps, with answered_by when the owner answered', () => {
    const id = run(friend, 'flag', question).result.id as string
    replyItem(db, id, 'Yes')
    const upsert = run(friend, 'board_upsert', { title: 'beds', rows: [blockedRow] })
    expect(upsert.newAsks).toEqual([expect.objectContaining({ kind: 'row', label: 'dig', actionVersion: 1 })])
    const row = (run(friend, 'board_get', { title: 'beds' }).result as { rows: Array<{ id: string; revision: number }> }).rows[0]!
    annotateBoardRow(db, row.id, 'It is in the shed.')
    // the owner's own pending never sees the friend's
    const owners = run(null, 'pending', {}).result as { items: unknown[]; rows: unknown[] }
    expect(owners.items).toEqual([])
    expect(owners.rows).toEqual([])
    const out = run(friend, 'pending', {}).result as { items: Array<Record<string, unknown>>; rows: Array<Record<string, unknown>> }
    expect(out.items.map((it) => [it.id, it.answered_by, 'by' in it])).toEqual([[id, 'the owner', false]])
    expect(out.rows.map((r) => [r.label, r.answered_by, 'by' in r])).toEqual([['dig', 'the owner', false]])
    // the store's person columns of a pending row are read for this and not handed over
    expect(out.rows[0]).not.toHaveProperty('annotation_by')
    expect(out.rows[0]).not.toHaveProperty('person')
  })

  it('a friend cannot change, resolve or answer the owner’s', () => {
    const id = run(null, 'flag', question).result.id as string
    expect(run(friend, 'resolve', { id }).result).toEqual({ ok: false, reason: 'not_yours' })
    expect(run(friend, 'answer', { id, text: 'Yes' }).result).toMatchObject({ ok: false, reason: 'not_yours' })
    run(null, 'board_upsert', { title: 'beds', rows: [{ label: 'rake', status: 'tracked' }] })
    const board = run(friend, 'board_get', { title: 'beds' }).result as { revision: number; rows: Array<{ revision: number }> }
    expect(() => run(friend, 'board_row', { title: 'beds', board_version: board.revision, label: 'rake', expected_revision: board.rows[0]!.revision, status: 'done' }))
      .toThrow(/the owner/)
    expect(() => run(friend, 'board_archive', { title: 'beds', board_version: board.revision })).toThrow(/the owner/)
  })

  it('board_get stamps delivery on the caller’s own steps only, both ways', () => {
    const task = (label: string) => ({ ...blockedRow, label })
    run(null, 'board_upsert', { title: 'beds', rows: [task('rake')] })
    const first = run(friend, 'board_get', { title: 'beds' }).result as { revision: number }
    run(friend, 'board_row', { title: 'beds', board_version: first.revision, ...task('seed') })
    const ids = (run(null, 'board_get', { title: 'beds' }).result as { rows: Array<{ id: string; label: string }> }).rows
    const idOf = (label: string) => ids.find((r) => r.label === label)!.id
    for (const label of ['rake', 'seed']) {
      annotateBoardRow(db, idOf(label), 'It is in the shed.')
      markRowHandled(db, idOf(label))
    }
    const seen = (label: string) => db.prepare('SELECT annotation_seen_at, annotation_seen_by, handled_seen_at FROM board_rows WHERE id = ?').get(idOf(label)) as
      { annotation_seen_at: string | null; annotation_seen_by: string | null; handled_seen_at: string | null }
    const unseen = { annotation_seen_at: null, annotation_seen_by: null, handled_seen_at: null }

    // the friend's read leaves the owner's step unstamped and stamps the friend's own
    runInboxTool(db, caller(friend, { agent: 'friend-agent' }), 'board_get', { title: 'beds' }, makeContextLedger())
    expect(seen('rake')).toEqual(unseen)
    expect(seen('seed')).toMatchObject({ annotation_seen_by: 'friend-agent', handled_seen_at: expect.any(String) })

    // and the reverse, on fresh answers: the owner's read leaves the friend's step alone
    for (const label of ['rake', 'seed']) {
      annotateBoardRow(db, idOf(label), 'Try the garage.')
      markRowHandled(db, idOf(label))
    }
    run(null, 'board_get', { title: 'beds' })
    run(null, 'board_get', {})
    expect(seen('seed')).toEqual(unseen)
    expect(seen('rake')).toMatchObject({ annotation_seen_by: 'claude-code', handled_seen_at: expect.any(String) })
  })

  it('a note on a card is credited to who wrote it: the guest’s reaches the owner’s agent with answered_by, the owner’s does not', () => {
    const note = { kind: 'note', title: 'Beds dug', detail: 'All dug.', next_step: 'No action' }
    const owners = run(null, 'flag', note).result.id as string
    annotateItem(db, owners, 'Looks good.', friend)
    const first = run(null, 'pending', {}).result as { items: Array<Record<string, unknown>> }
    expect(first.items.map((it) => [it.id, it.annotation, it.answered_by, 'by' in it])).toEqual([[owners, 'Looks good.', 'Friend', false]])
    // a cleared note answers nothing, and the next note is credited to its own writer
    annotateItem(db, owners, '', friend)
    expect(db.prepare('SELECT annotation_by FROM items WHERE id = ?').pluck().get(owners)).toBeNull()
    annotateItem(db, owners, 'Thanks.')
    const second = run(null, 'pending', {}).result as { items: Array<Record<string, unknown>> }
    expect(second.items.map((it) => [it.id, it.annotation, 'answered_by' in it, 'by' in it])).toEqual([[owners, 'Thanks.', false, false]])
    // the friend's own card, noted by the owner: the friend's agent hears it from the owner
    const theirs = run(friend, 'flag', note).result.id as string
    annotateItem(db, theirs, 'Nice.')
    const mine = run(friend, 'pending', {}).result as { items: Array<Record<string, unknown>> }
    expect(mine.items.map((it) => [it.id, it.answered_by])).toEqual([[theirs, 'the owner']])
  })

  // final review of PR 2, finding 4: a shared-location copy goes only to the person whose card or step names it
  it('board_get and pending attach shared_files only to the caller’s own cards and steps', () => {
    const link = (kind: 'item' | 'row', id: string, path: string) => {
      db.prepare(`INSERT INTO shared_copies (real_path, project, name, state, link, updated_at) VALUES (?, 'garden', ?, 'shared', ?, ?)`)
        .run(path, path.split('/').pop(), `https://drive.google.com/file/d/${path.split('/').pop()}/view`, new Date().toISOString())
      db.prepare(`INSERT INTO shared_links (kind, entity_id, path, project, real_path) VALUES (?, ?, ?, 'garden', ?)`).run(kind, id, path, path)
    }
    run(null, 'board_upsert', { title: 'beds', rows: [{ label: 'rake', status: 'tracked' }] })
    const first = run(friend, 'board_get', { title: 'beds' }).result as { revision: number }
    run(friend, 'board_row', { title: 'beds', board_version: first.revision, ...blockedRow, label: 'seed' })
    const ids = (run(null, 'board_get', { title: 'beds' }).result as { rows: Array<{ id: string; label: string }> }).rows
    const idOf = (label: string) => ids.find((r) => r.label === label)!.id
    link('row', idOf('rake'), '/Users/owner/rake.pdf')
    link('row', idOf('seed'), '/Users/owner/seed.pdf')
    const filesOf = (person: string | null) => Object.fromEntries((run(person, 'board_get', { title: 'beds' }).result as { rows: Array<Record<string, unknown>> }).rows
      .map((r) => [r.label, (r.shared_files as Array<{ path: string }> | undefined)?.map((f) => f.path) ?? null]))
    expect(filesOf(null)).toEqual({ rake: ['/Users/owner/rake.pdf'], seed: null })
    expect(filesOf(friend)).toEqual({ rake: null, seed: ['/Users/owner/seed.pdf'] })

    const owners = run(null, 'flag', { kind: 'note', title: 'Owner note', detail: 'd', next_step: 'No action' }).result.id as string
    const theirs = run(friend, 'flag', { kind: 'note', title: 'Friend note', detail: 'd', next_step: 'No action' }).result.id as string
    link('item', owners, '/Users/owner/owner-note.pdf')
    link('item', theirs, '/Users/owner/friend-note.pdf')
    annotateItem(db, owners, 'Seen.')
    annotateItem(db, theirs, 'Seen.')
    annotateBoardRow(db, idOf('seed'), 'In the shed.')
    const pendingFiles = (person: string | null) => {
      const out = run(person, 'pending', {}).result as { items: Array<Record<string, unknown>>; rows: Array<Record<string, unknown>> }
      return [...out.items, ...out.rows].map((x) => [x.title ?? x.label, (x.shared_files as Array<{ path: string }> | undefined)?.map((f) => f.path) ?? null])
    }
    expect(pendingFiles(null)).toEqual([['Owner note', ['/Users/owner/owner-note.pdf']]])
    expect(pendingFiles(friend)).toEqual([['Friend note', ['/Users/owner/friend-note.pdf']], ['seed', ['/Users/owner/seed.pdf']]])
  })

  describe('an owner-only hub keeps the keys the owner’s agents had before shared projects', () => {
    // sorted key sets, taken from the code at ed40344b (origin/main) on the same data
    const BEFORE = JSON.parse(readFileSync(new URL('./fixtures/owner-tool-keys.json', import.meta.url), 'utf8')) as Record<string, string[]>
    const keys = (o: object) => Object.keys(o).sort()

    const seed = () => {
      const q = run(null, 'flag', question).result.id as string
      replyItem(db, q, 'Yes')
      const n = run(null, 'flag', { kind: 'note', title: 'Note', detail: 'd', next_step: 'No action' }).result.id as string
      annotateItem(db, n, 'thanks')
      run(null, 'board_upsert', { title: 'beds', rows: [blockedRow, { label: 'rake', status: 'tracked' }] })
      const dig = (run(null, 'board_get', { title: 'beds' }).result as { rows: Array<{ id: string; label: string }> }).rows.find((r) => r.label === 'dig')!
      annotateBoardRow(db, dig.id, 'note')
      markRowHandled(db, dig.id)
    }

    it('pending items and rows', () => {
      seed()
      const out = run(null, 'pending', {}).result as { items: Array<Record<string, unknown>>; rows: Array<Record<string, unknown>> }
      const byKind = (kind: string) => out.items.find((it) => it.kind === kind)!
      expect(keys(byKind('question'))).toEqual(BEFORE['pending item (question)'])
      expect(keys(byKind('note'))).toEqual(BEFORE['pending item (note)'])
      expect(keys(out.rows[0]!)).toEqual(BEFORE['pending row'])
    })

    it('board_get with a title: the plan and its rows', () => {
      seed()
      const board = run(null, 'board_get', { title: 'beds' }).result as { rows: Array<Record<string, unknown>> }
      // a titled read leaves out what is empty; every other key is the one the owner's agents had
      const without = (list: string[] | undefined, empty: string[]) => list!.filter((k) => !empty.includes(k))
      const unsetRow = ['next_after', 'options', 'outcome', 'outcome_at', 'pinned_at', 'snoozed_until', 'watch_stopped_at', 'watch_stopped_until', 'annotation_seen_at', 'annotation_seen_by', 'handled_seen_at', 'handled_seen_by']
      expect(keys(board)).toEqual(without(BEFORE['board_get plan'], ['repo', 'issue_ref', 'head_repo']))
      expect(keys(board.rows.find((r) => r.label === 'dig')!)).toEqual(without(BEFORE['board_get row (annotated, handled)'], unsetRow))
      expect(keys(board.rows.find((r) => r.label === 'rake')!)).toEqual(without(BEFORE['board_get row (plain)'], [...unsetRow, 'action_owner', 'annotated_at', 'annotation', 'annotation_kind', 'handled_at', 'impact', 'next_step', 'note']))
    })

    it('board_get with no title: the summary', () => {
      seed()
      const out = run(null, 'board_get', {}).result as { boards: Array<{ rows: Array<Record<string, unknown>> }> }
      const board = out.boards[0]!
      expect(keys(board)).toEqual(BEFORE['summary board'])
      expect(keys(board.rows.find((r) => r.label === 'dig')!)).toEqual(BEFORE['summary row (annotated, handled)'])
      expect(keys(board.rows.find((r) => r.label === 'rake')!)).toEqual(BEFORE['summary row (plain)'])
    })
  })

  it('throws zod’s error on a bad args shape', () => {
    expect(() => run(null, 'flag', { kind: 'question' })).toThrow(ZodError)
    expect(() => run(null, 'board_row', { title: 'beds', label: 7 })).toThrow(ZodError)
    expect(() => run(null, 'pending', null)).toThrow(ZodError)
  })
})
