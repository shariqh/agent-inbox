// pending()'s default reply is lean: the human's words and the revision tokens, not the agent's own backstory.
// full:true and item_id keep the whole shapes. One in-process server over a scratch database, project "garden".
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpServer } from '../src/mcp.js'
import { leanItem, leanRow } from '../src/inbox-tools.js'
import { annotateBoardRow, annotateItem, getBoard, insertItem, markRowHandled, openDb, replyItem, stopItemWatch } from '../src/store.js'
import { quietPlace } from './quiet-place.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const ASK = {
  kind: 'question', title: 'Which bed gets the tomatoes?', detail: 'Two beds have room.', next_step: 'Pick a bed',
  action_owner: 'decision', impact: 'Planting can start', context: 'Long background on the soil survey.',
  options: [{ label: 'North bed', detail: 'more sun' }, { label: 'South bed' }],
}
const BLOCKED = {
  label: 'Lay the path', status: 'blocked', note: 'Pick a stone.', next_step: 'Choose one', action_owner: 'decision',
  impact: 'The path gets laid', next_after: 'Order the stone', context: 'Long background on the stone.', options: [{ label: 'Slate' }, { label: 'Gravel' }],
}

let db: Database.Database
let client: Client
let close: () => Promise<void>

beforeEach(async () => {
  db = openDb(join(scratchDir('lean-pending-'), 'inbox.db'))
  const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
  client = new Client({ name: 'claude-code', version: 'test' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  close = async () => { await client.close(); await server.close() }
  await call('register', { project: 'garden' })
})
afterEach(async () => {
  await close()
  db.close()
  removeScratchDirs()
})

async function call(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args })
  const text = (result.content as Array<{ text: string }>)[0]!.text
  expect(result.isError, text).not.toBe(true)
  return JSON.parse(text) as Record<string, unknown>
}
const flagged = async (args: Record<string, unknown>): Promise<string> => (await call('flag', args))['id'] as string
const list = (out: Record<string, unknown>, key: string) => out[key] as Array<Record<string, unknown>>

async function blockedRow(): Promise<{ id: string; revision: number; boardRevision: number }> {
  await call('board_upsert', { title: 'Path', rows: [BLOCKED] })
  const board = getBoard(db, 'garden', 'Path')!
  return { id: board.rows[0]!.id, revision: board.rows[0]!.revision, boardRevision: board.revision }
}

describe('the lean default reply', () => {
  it('an unanswered question is its id, kind and title and nothing else', async () => {
    const id = await flagged(ASK)
    const out = await call('pending')
    expect(list(out, 'items')).toEqual([{ id, kind: 'question', title: ASK.title }])
    expect(out).toHaveProperty('rows', [])
    expect(out).toHaveProperty('messages', [])
    expect(out).not.toHaveProperty('requests')
    expect(out).not.toHaveProperty('requests_acknowledged')
  })

  it('a snoozed or pinned question says so', async () => {
    const id = await flagged(ASK)
    db.prepare(`UPDATE items SET pinned_at = ? WHERE id = ?`).run('2026-12-01T00:00:00.000Z', id)
    expect(list(await call('pending'), 'items')).toEqual([{ id, kind: 'question', title: ASK.title, pinned_at: '2026-12-01T00:00:00.000Z' }])
  })

  it('an answered question carries the reply and its revision, and resolve accepts that revision', async () => {
    const id = await flagged(ASK)
    replyItem(db, id, 'North bed', 'because of the sun', 'clarify')
    const [item] = list(await call('pending'), 'items')
    expect(Object.keys(item!).sort()).toEqual(['id', 'reply', 'reply_context', 'reply_kind', 'response_revision', 'title'])
    expect(item).toMatchObject({ id, reply: 'North bed', reply_kind: 'clarify', reply_context: 'because of the sun' })
    expect(await call('resolve', { id, outcome: 'Planted in the north bed', expected_response_revision: item!['response_revision'] })).toMatchObject({ ok: true })
  })

  it('an answered question the human also wrote a note on carries both, and a note alone keeps the kind', async () => {
    const id = await flagged(ASK)
    annotateItem(db, id, 'Mind the frost')
    const [noted] = list(await call('pending'), 'items')
    expect(noted).toMatchObject({ id, kind: 'question', title: ASK.title, annotation: 'Mind the frost' })
    expect(noted).toHaveProperty('response_revision')
    replyItem(db, id, 'North bed')
    const [both] = list(await call('pending'), 'items')
    expect(both).toMatchObject({ id, reply: 'North bed', annotation: 'Mind the frost' })
    expect(both).not.toHaveProperty('kind')
  })

  it('says whose ask it is when another session or stream raised it, and nothing when it is the caller\'s own', async () => {
    const own = await flagged(ASK)
    const theirs = insertItem(db, { project: 'garden', stream: 'feat-y', agent: 'copilot', session: 'asking-session', kind: 'question', title: 'Merge PR #12?' })
    replyItem(db, own, 'North bed')
    replyItem(db, theirs, 'Yes')
    const items = list(await call('pending'), 'items')
    expect(items.find((it) => it['id'] === own)).not.toHaveProperty('agent')
    expect(items.find((it) => it['id'] === own)).not.toHaveProperty('stream')
    expect(items.find((it) => it['id'] === own)).not.toHaveProperty('session')
    expect(items.find((it) => it['id'] === theirs)).toMatchObject({ stream: 'feat-y', agent: 'copilot', session: 'asking-session', reply: 'Yes' })
    const asked = insertItem(db, { project: 'garden', stream: 'feat-y', agent: 'copilot', session: 'asking-session', kind: 'question', title: 'Which tap?' })
    expect(list(await call('pending'), 'items').find((it) => it['id'] === asked)).toMatchObject({ kind: 'question', stream: 'feat-y', agent: 'copilot', session: 'asking-session' })
  })

  it('an unanswered question with response history still carries its revision, so resolve can use it', async () => {
    const id = await flagged(ASK)
    replyItem(db, id, 'North bed')
    replyItem(db, id, '')
    const [item] = list(await call('pending'), 'items')
    expect(item).toMatchObject({ id, kind: 'question', response_revision: 2 })
    expect(item).not.toHaveProperty('reply')
    expect(await call('resolve', { id, outcome: 'Moot', expected_response_revision: item!['response_revision'] })).toMatchObject({ ok: true })
  })

  it('a question whose watch the human stopped says so, for good or until a time', async () => {
    const id = await flagged(ASK)
    expect(list(await call('pending'), 'items')[0]).not.toHaveProperty('watch_stopped_at')
    expect(stopItemWatch(db, id, null)).toBe(true)
    expect(list(await call('pending'), 'items')[0]).toMatchObject({ id, watch_stopped_at: expect.any(String), watch_stopped_until: null })
    const later = await flagged({ ...ASK, title: 'Which tap?' })
    expect(stopItemWatch(db, later, '2099-01-01T00:00:00.000Z')).toBe(true)
    replyItem(db, later, 'Left')
    expect(list(await call('pending'), 'items').find((it) => it['id'] === later)).toMatchObject({ reply: 'Left', watch_stopped_until: '2099-01-01T00:00:00.000Z' })
  })

  it('leaves reply_context out when the human sent none', async () => {
    const id = await flagged(ASK)
    replyItem(db, id, 'South bed')
    const [item] = list(await call('pending'), 'items')
    expect(Object.keys(item!).sort()).toEqual(['id', 'reply', 'reply_kind', 'response_revision', 'title'])
  })

  it('a note with an annotation carries it with its revision, and a cleared one keeps annotation as an empty string', async () => {
    const id = await flagged({ kind: 'note', title: 'Used the old irrigation map', detail: 'It is from 2019.', next_step: 'No action', context: 'long' })
    annotateItem(db, id, 'Please redo it')
    const [item] = list(await call('pending'), 'items')
    expect(item).toMatchObject({ id, kind: 'note', title: 'Used the old irrigation map', annotation: 'Please redo it' })
    expect(item).toHaveProperty('annotated_at')
    expect(item).toHaveProperty('response_revision')
    expect(item).not.toHaveProperty('detail')
    expect(item).not.toHaveProperty('context')

    // picked up, then cleared: the clear is delivered and says it is a clear
    db.prepare(`UPDATE items SET annotation_seen_at = NULL WHERE id = ?`).run(id)
    annotateItem(db, id, '')
    db.prepare(`UPDATE items SET annotation_seen_at = NULL WHERE id = ?`).run(id)
    const [cleared] = list(await call('pending'), 'items')
    expect(cleared).toMatchObject({ id, annotation: '' })
    expect(cleared!['annotated_at']).toBeTruthy()
  })

  it('a blocked row with the human\'s done mark carries its revisions and none of its backstory, and a write with them is accepted', async () => {
    const row = await blockedRow()
    expect(markRowHandled(db, row.id, row.revision, row.boardRevision)).toBe(true)
    const [lean] = list(await call('pending'), 'rows')
    expect(lean!['handled_at']).toBeTruthy()
    expect(lean).toMatchObject({ board_title: 'Path', label: 'Lay the path', status: 'blocked', note: 'Pick a stone.', next_step: 'Choose one' })
    expect(typeof lean!['revision']).toBe('number')
    expect(typeof lean!['board_revision']).toBe('number')
    for (const gone of ['options', 'impact', 'next_after', 'context', 'context_chars', 'outcome', 'board_id', 'row_id', 'action_started_at', 'updated_at', 'annotation_seen_at', 'annotation_seen_by', 'handled_seen_at', 'handled_seen_by', 'project', 'stream', 'agent', 'action_owner']) {
      expect(lean, gone).not.toHaveProperty(gone)
    }
    expect(Object.values(lean!).some((value) => value === null || value === '')).toBe(false)
    const written = await call('board_row', {
      title: 'Path', label: 'Lay the path', expected_revision: lean!['revision'], board_version: lean!['board_revision'], status: 'done', outcome: 'Laid',
    })
    expect(written).toMatchObject({ rowId: row.id })
    expect(list(await call('pending'), 'rows')).toEqual([])
  })

  it('a row note carries the annotation and its kind, and keeps the stream and agent only when they differ', async () => {
    const row = await blockedRow()
    annotateBoardRow(db, row.id, 'Slate', 'answer', row.revision, row.boardRevision)
    const [lean] = list(await call('pending'), 'rows')
    expect(lean).toMatchObject({ annotation: 'Slate', annotation_kind: 'answer' })
    expect(lean).not.toHaveProperty('stream')
    db.prepare(`UPDATE boards SET agent = 'copilot' WHERE title = 'Path'`).run()
    expect(list(await call('pending'), 'rows')[0]).toMatchObject({ agent: 'copilot' })
  })

  it('keeps the project when another project is read', async () => {
    const row = await blockedRow()
    annotateBoardRow(db, row.id, 'Slate', 'answer', row.revision, row.boardRevision)
    db.prepare(`UPDATE boards SET project = 'shed' WHERE title = 'Path'`).run()
    expect(list(await call('pending', { project: 'shed' }), 'rows')[0]).toMatchObject({ project: 'shed', label: 'Lay the path' })
  })
})

describe('the recovery reads are unchanged', () => {
  it('full:true returns the whole shapes, and the context is not lost to an earlier lean poll', async () => {
    const id = await flagged(ASK)
    const made = await blockedRow()
    annotateBoardRow(db, made.id, 'Slate', 'answer', made.revision, made.boardRevision)
    await call('pending')
    await call('pending')
    const out = await call('pending', { full: true })
    const [item] = list(out, 'items')
    expect(item).toMatchObject({ id, detail: ASK.detail, context: ASK.context, reply: null })
    expect((item!['options'] as unknown[]).length).toBe(2)
    const [row] = list(out, 'rows')
    expect(row).toMatchObject({ context: BLOCKED.context, impact: BLOCKED.impact, next_after: BLOCKED.next_after })
    expect(row).toHaveProperty('row_id')
    expect(out).toHaveProperty('requests', [])
    // the full poll counts as the delivery: the next full one is the ledger's usual size
    const again = list(await call('pending', { full: true }), 'items')[0]!
    expect(again['context']).toBe(ASK.context)
  })

  it('item_id returns the whole item, context and options included', async () => {
    const id = await flagged(ASK)
    await call('pending')
    const out = await call('pending', { item_id: id })
    expect(list(out, 'items')[0]).toMatchObject({ id, kind: 'question', detail: ASK.detail, context: ASK.context, reply: null, response_revision: 0 })
    expect(out).toHaveProperty('rows', [])
    expect(out).not.toHaveProperty('requests')
  })
})

const SCOPE = { project: 'garden', stream: 'main', agent: 'claude-code', session: 's1', read: 'garden' }
describe('whose card it is', () => {
  it('keeps the names the hub added, and the shared files', () => {
    const asked = { id: 'q1', kind: 'question', title: 'Which bed?', detail: 'long', options: [{ label: 'a' }], context: 'c', reply: null, by: 'Friend', shared_files: [{ path: '/x', state: 'copied' }] }
    expect(leanItem(asked, SCOPE)).toEqual({ id: 'q1', kind: 'question', title: 'Which bed?', by: 'Friend', shared_files: [{ path: '/x', state: 'copied' }] })
    const answered = { id: 'q1', kind: 'question', title: 'Which bed?', reply: 'North', reply_kind: 'answer', response_revision: 2, by: 'Friend', answered_by: 'Sam' }
    expect(leanItem(answered, SCOPE)).toEqual({ id: 'q1', title: 'Which bed?', reply: 'North', reply_kind: 'answer', response_revision: 2, by: 'Friend', answered_by: 'Sam' })
    const row = { row_id: 'r1', board_title: 'Path', label: 'Stones', revision: 3, board_revision: 4, action_version: 1, status: 'blocked', annotation: 'Slate', project: 'garden', stream: 'main', agent: 'claude-code', by: 'Friend', answered_by: 'Sam', context: 'c' }
    expect(leanRow(row, SCOPE)).toEqual({
      board_title: 'Path', label: 'Stones', revision: 3, board_revision: 4, action_version: 1, status: 'blocked', annotation: 'Slate', by: 'Friend', answered_by: 'Sam',
    })
  })
})
