// Shared project, release 1, task 1.3: an answer says who gave it, and only the asker's person
// answers an approval. A paired guest (friend@example.com) reaches the owner's database through the
// real gate and the real scoped viewer, as test/remote-guest-scope.test.ts does; the owner is the
// loopback app (no gate) or a paired device of the owner's. Every name here is synthetic.
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  NotYoursError, annotateBoardRow, annotateItem, answerItem, clearRowHandled, getBoard, getItem, insertItem, markRowHandled, openDb,
  replyItem, resolveItem, upsertBoard, upsertPerson,
} from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { remoteGuestOf, startRemoteEntry } from '../src/viewer-remote.js'
import type { RemoteEntry } from '../src/viewer-remote.js'
import { staticFiles } from '../src/viewer-static.js'
import { scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'
import { HOST, LOGIN, ORIGIN, device, freePort, newSecret, rawRequest, secretSha256, setting, writeSetting } from './remote-fixtures.js'

const FRIEND = 'friend@example.com'
const owner = newSecret()
const lab = newSecret()
const AGENT = { stream: '', agent: 'claude-code' }

function viewerOpts(home: string) {
  return { agentHome: home, runtimeRoot: join(home, 'runtime'), setupInfoPath: join(home, 'setup-info.json'), stamp: async () => ({ commit: null, dirty: false }) as never }
}

interface Hub { dir: string; db: Database.Database; port: number; entry: RemoteEntry; local: ReturnType<typeof createViewer>; friend: string }

async function startHub(seed: (db: Database.Database, friend: string) => void): Promise<Hub> {
  const dir = scratchDir('ai-answer-person-')
  const db = openDb(join(dir, 'inbox.db'))
  // the viewer makes the guest's person the same way: by login, a null name
  const friend = upsertPerson(db, FRIEND, null)
  seed(db, friend)
  const port = await freePort()
  writeSetting(dir, setting(port, [device(owner, '1111111111111111')], {
    guests: [{ id: '2222222222222222', label: 'lab', secretSha256: secretSha256(lab), login: FRIEND, projects: ['garden'], pairedAt: '2026-12-06T09:00:00.000Z' }],
  }))
  const remoteApp = createViewer(db, viewerOpts(dir))
  remoteApp.get('/*', staticFiles('./public'))
  const entry = startRemoteEntry({
    app: remoteApp, dir, viewerPort: 4319, intervalMs: 3_600_000,
    scoped: (projects) => createViewer(db, { ...viewerOpts(dir), scope: projects, guestOf: remoteGuestOf }),
  })
  await waitUntil(() => entry.status().listening, 'the remote entry')
  return { dir, db, port, entry, local: createViewer(db, viewerOpts(dir)), friend }
}

type Who = 'guest' | 'owner device' | 'loopback'
const as = (secret: string, login: string): Array<[string, string]> =>
  [['Host', HOST], ['Tailscale-User-Login', login], ['X-Agent-Inbox-Device', secret], ['Origin', ORIGIN]]

async function post(hub: Hub, who: Who, target: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  if (who === 'loopback') {
    const response = await hub.local.request(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, json: await response.json() as Record<string, unknown> }
  }
  const headers = who === 'guest' ? as(lab, FRIEND) : as(owner, LOGIN)
  const response = await rawRequest(hub.port, { method: 'POST', target, headers, body: JSON.stringify(body) })
  return { status: response.status, json: JSON.parse(response.body) as Record<string, unknown> }
}

const NOT_YOURS = { ok: false, reason: 'not_yours' }

describe('who gave an answer, through the real gate and the scoped viewer', () => {
  let hub: Hub
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    hub = await startHub((db, friend) => {
      const ask = (name: string, extra: Record<string, unknown> = {}) => {
        ids[name] = insertItem(db, { project: 'garden', ...AGENT, kind: 'question', title: name, ...extra })
      }
      ask('owner decision', { action_owner: 'decision' })
      ask('owner approval', { action_owner: 'approval' })
      ask('friend approval', { action_owner: 'approval', person: friend })
      ask('friend decision', { action_owner: 'decision', person: friend })
      ask('guest decision reply 2', { action_owner: 'decision' })
      ids['owner approval note'] = insertItem(db, { project: 'garden', ...AGENT, kind: 'note', title: 'owner approval note', action_owner: 'approval' })
      ids['owner note'] = insertItem(db, { project: 'garden', ...AGENT, kind: 'note', title: 'owner note' })
      const plan = (title: string, rows: Parameters<typeof upsertBoard>[1]['rows'], person?: string) =>
        upsertBoard(db, { project: 'garden', ...AGENT, title, rows, ...(person ? { person } : {}) })
      plan('owner plan', [
        { label: 'owner approval row', status: 'blocked', action_owner: 'approval', note: 'ok?', next_step: 'Approve', impact: 'ships' },
        { label: 'owner decision row', status: 'blocked', action_owner: 'decision', note: 'which?', next_step: 'Pick', impact: 'ships' },
        { label: 'owner task row', status: 'blocked', action_owner: 'task', note: 'do it', next_step: 'Do', impact: 'ships' },
        { label: 'owner open approval row', status: 'tracked', action_owner: 'approval' },
      ])
      plan('friend plan', [
        { label: 'friend approval row', status: 'blocked', action_owner: 'approval', note: 'ok?', next_step: 'Approve', impact: 'ships' },
      ], friend)
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  const row = (title: string, label: string) => {
    const board = getBoard(hub.db, 'garden', title)!
    return { board, row: board.rows.find((r) => r.label === label)! }
  }
  const pins = (target: ReturnType<typeof row>) => ({ expected_revision: target.row.revision, expected_board_version: target.board.revision })
  const rowPath = (target: ReturnType<typeof row>, action: string) => `/api/boards/${target.board.id}/rows/${target.row.id}/${action}`

  describe('replying to a card', () => {
    it('a guest\'s reply to the owner\'s decision is saved, and says the guest gave it', async () => {
      const response = await post(hub, 'guest', `/api/items/${ids['owner decision']}/reply`, { text: 'Blue' })
      expect(response.status).toBe(200)
      expect(response.json).toMatchObject({ ok: true, wrote: true })
      expect(getItem(hub.db, ids['owner decision']!)).toMatchObject({ reply: 'Blue', reply_by: hub.friend })
      expect(hub.friend).toMatch(/^p_[0-9a-f]{16}$/)
    })

    it('a guest\'s reply with an intent says the guest gave it too', async () => {
      const intent = { intent_client_id: 'lab', intent_sequence: 1, intent_action_id: 'a1' }
      const response = await post(hub, 'guest', `/api/items/${ids['guest decision reply 2']}/reply`, { text: 'Green', ...intent })
      expect(response.json).toMatchObject({ ok: true, wrote: true })
      expect(getItem(hub.db, ids['guest decision reply 2']!)!.reply_by).toBe(hub.friend)
    })

    it('a guest\'s reply to the owner\'s approval gets a 403 not_yours, and the card is unchanged', async () => {
      const before = getItem(hub.db, ids['owner approval']!)
      const response = await post(hub, 'guest', `/api/items/${ids['owner approval']}/reply`, { text: 'Approved' })
      expect([response.status, response.json]).toEqual([403, NOT_YOURS])
      expect(getItem(hub.db, ids['owner approval']!)).toEqual(before)
    })

    it('a guest\'s reply with an intent to the owner\'s approval is refused and leaves no intent behind', async () => {
      const intent = { intent_client_id: 'lab', intent_sequence: 2, intent_action_id: 'a2' }
      const response = await post(hub, 'guest', `/api/items/${ids['owner approval']}/reply`, { text: 'Approved', ...intent })
      expect([response.status, response.json]).toEqual([403, NOT_YOURS])
      expect(hub.db.prepare('SELECT COUNT(*) FROM item_reply_intents WHERE item_id = ?').pluck().get(ids['owner approval'])).toBe(0)
    })

    it('a guest approves its own agent\'s approval, and says so', async () => {
      const response = await post(hub, 'guest', `/api/items/${ids['friend approval']}/reply`, { text: 'Approved' })
      expect(response.json).toMatchObject({ ok: true, wrote: true })
      expect(getItem(hub.db, ids['friend approval']!)).toMatchObject({ reply: 'Approved', reply_by: hub.friend })
    })

    it('the owner, on the loopback app or a paired device, cannot answer the guest\'s approval', async () => {
      hub.db.prepare(`UPDATE items SET reply = NULL, reply_by = NULL, replied_at = NULL, reply_source = NULL, reply_kind = NULL WHERE id = ?`).run(ids['friend approval'])
      for (const who of ['loopback', 'owner device'] as const) {
        const response = await post(hub, who, `/api/items/${ids['friend approval']}/reply`, { text: 'Approved by owner' })
        expect([who, response.status, response.json]).toEqual([who, 403, NOT_YOURS])
        expect(getItem(hub.db, ids['friend approval']!)!.reply).toBeNull()
      }
    })

    it('the owner answers its own approval and its own decision with no one named; a decision of the guest\'s is open to it', async () => {
      const approval = await post(hub, 'loopback', `/api/items/${ids['owner approval']}/reply`, { text: 'Approved' })
      expect(approval.json).toMatchObject({ ok: true, wrote: true })
      expect(getItem(hub.db, ids['owner approval']!)).toMatchObject({ reply: 'Approved', reply_by: null })
      const viaDevice = await post(hub, 'owner device', `/api/items/${ids['friend decision']}/reply`, { text: 'Fine' })
      expect(viaDevice.json).toMatchObject({ ok: true, wrote: true })
      expect(getItem(hub.db, ids['friend decision']!)).toMatchObject({ reply: 'Fine', reply_by: null })
    })

    it('clearing an answer leaves no author behind', async () => {
      const cleared = await post(hub, 'loopback', `/api/items/${ids['owner approval']}/reply`, { text: '' })
      expect(cleared.json).toMatchObject({ ok: true })
      expect(getItem(hub.db, ids['owner approval']!)).toMatchObject({ reply: null, reply_by: null })
    })
  })

  describe('noting a card', () => {
    it('a guest\'s note on the owner\'s approval is refused with 403 and writes nothing', async () => {
      const response = await post(hub, 'guest', `/api/items/${ids['owner approval']}/annotate`, { text: 'Looks fine' })
      expect([response.status, response.json]).toEqual([403, NOT_YOURS])
      expect(getItem(hub.db, ids['owner approval']!)!.annotation).toBeNull()
    })

    it('the owner\'s note on the guest\'s approval is refused too', async () => {
      const response = await post(hub, 'loopback', `/api/items/${ids['friend approval']}/annotate`, { text: 'No' })
      expect([response.status, response.json]).toEqual([403, NOT_YOURS])
    })

    it('a note on a card that is not a question is never refused, even one that says approval', async () => {
      for (const name of ['owner approval note', 'owner note']) {
        const response = await post(hub, 'guest', `/api/items/${ids[name]}/annotate`, { text: 'Seen' })
        expect([name, response.status, response.json]).toEqual([name, 200, { ok: true }])
        expect(getItem(hub.db, ids[name]!)!.annotation).toBe('Seen')
      }
    })
  })

  describe('answering a step', () => {
    it('a guest\'s answer on the owner\'s approval step is refused with 403 and writes nothing', async () => {
      const target = row('owner plan', 'owner approval row')
      const response = await post(hub, 'guest', rowPath(target, 'annotate'), { text: 'Approved', ...pins(target) })
      expect([response.status, response.json]).toEqual([403, NOT_YOURS])
      expect(row('owner plan', 'owner approval row').row).toEqual(target.row)
      const handled = await post(hub, 'guest', rowPath(target, 'handled'), pins(target))
      expect([handled.status, handled.json]).toEqual([403, NOT_YOURS])
      expect(row('owner plan', 'owner approval row').row).toEqual(target.row)
    })

    it('a guest answers the owner\'s decision and task steps, and the step says who', async () => {
      const decision = row('owner plan', 'owner decision row')
      const answered = await post(hub, 'guest', rowPath(decision, 'annotate'), { text: 'Blue', ...pins(decision) })
      expect(answered.json).toEqual({ ok: true })
      expect(row('owner plan', 'owner decision row').row).toMatchObject({ annotation: 'Blue', annotation_by: hub.friend, handled_by: null })

      const task = row('owner plan', 'owner task row')
      const done = await post(hub, 'guest', rowPath(task, 'handled'), pins(task))
      expect(done.json).toEqual({ ok: true })
      expect(row('owner plan', 'owner task row').row).toMatchObject({ handled_by: hub.friend, annotation_by: null })
    })

    it('a step that is not blocked is never refused, even one that says approval', async () => {
      const target = row('owner plan', 'owner open approval row')
      const response = await post(hub, 'guest', rowPath(target, 'annotate'), { text: 'Noted', ...pins(target) })
      expect(response.json).toEqual({ ok: true })
      expect(row('owner plan', 'owner open approval row').row).toMatchObject({ annotation: 'Noted', annotation_by: hub.friend })
    })

    it('the guest answers its own approval step, and the owner cannot', async () => {
      const target = row('friend plan', 'friend approval row')
      for (const who of ['loopback', 'owner device'] as const) {
        const refused = await post(hub, who, rowPath(target, 'annotate'), { text: 'Approved by owner', ...pins(target) })
        expect([who, refused.status, refused.json]).toEqual([who, 403, NOT_YOURS])
        const refusedHandled = await post(hub, who, rowPath(target, 'handled'), pins(target))
        expect([who, refusedHandled.status, refusedHandled.json]).toEqual([who, 403, NOT_YOURS])
      }
      expect(row('friend plan', 'friend approval row').row).toEqual(target.row)
      const answered = await post(hub, 'guest', rowPath(target, 'annotate'), { text: 'Approved', ...pins(target) })
      expect(answered.json).toEqual({ ok: true })
      expect(row('friend plan', 'friend approval row').row).toMatchObject({ annotation: 'Approved', annotation_by: hub.friend })
    })

    it('the owner answers its own approval step with no one named, and takes "done" back, clearing who', async () => {
      const target = row('owner plan', 'owner approval row')
      const answered = await post(hub, 'loopback', rowPath(target, 'annotate'), { text: 'Approved', ...pins(target) })
      expect(answered.json).toEqual({ ok: true })
      expect(row('owner plan', 'owner approval row').row).toMatchObject({ annotation: 'Approved', annotation_by: null })

      const task = row('owner plan', 'owner task row')
      expect(task.row.handled_by).toBe(hub.friend)
      const undone = await post(hub, 'loopback', rowPath(task, 'handled'), { handled: false, ...pins(task) })
      expect(undone.json).toEqual({ ok: true })
      expect(row('owner plan', 'owner task row').row).toMatchObject({ handled_at: null, handled_by: null })
    })

    it('the owner cannot take back "done" on the guest\'s approval step', async () => {
      const target = row('friend plan', 'friend approval row')
      const marked = await post(hub, 'guest', rowPath(target, 'handled'), pins(target))
      expect(marked.json).toEqual({ ok: true })
      const after = row('friend plan', 'friend approval row')
      expect(after.row).toMatchObject({ handled_by: hub.friend })
      const undone = await post(hub, 'loopback', rowPath(after, 'handled'), { handled: false, ...pins(after) })
      expect([undone.status, undone.json]).toEqual([403, NOT_YOURS])
      expect(row('friend plan', 'friend approval row').row).toEqual(after.row)
    })
  })

  describe('the owner\'s Resolve', () => {
    it('closes any card in the Inbox, the guest\'s approval included', async () => {
      const response = await post(hub, 'loopback', `/api/items/${ids['friend approval']}/resolve`, {})
      expect(response.json).toEqual({ ok: true })
      expect(getItem(hub.db, ids['friend approval']!)!.status).toBe('resolved')
    })
  })
})

describe('the store keeps the rule in the write\'s own transaction', () => {
  let dir: string
  let db: Database.Database
  let friend: string
  const fresh = () => {
    dir = scratchDir('ai-answer-person-store-')
    db = openDb(join(dir, 'inbox.db'))
    friend = upsertPerson(db, FRIEND, null)
  }
  const ask = (extra: Record<string, unknown> = {}) => insertItem(db, { project: 'garden', ...AGENT, kind: 'question', title: 'ok?', ...extra })

  it('refuses a reply or a note from another person once the card has become an approval, and allows it while it is a decision', () => {
    fresh()
    const id = ask({ action_owner: 'decision' })
    expect(replyItem(db, id, 'Blue', undefined, 'answer', undefined, undefined, friend).ok).toBe(true)
    expect(annotateItem(db, id, 'Seen', friend)).toBe(true)
    db.prepare(`UPDATE items SET action_owner = 'approval' WHERE id = ?`).run(id)
    expect(() => replyItem(db, id, 'Red', undefined, 'answer', undefined, undefined, friend)).toThrow(NotYoursError)
    expect(() => annotateItem(db, id, 'Again', friend)).toThrow(NotYoursError)
    expect(getItem(db, id)).toMatchObject({ reply: 'Blue', annotation: 'Seen' })
    // the asker's own person still answers
    expect(replyItem(db, id, 'Red', undefined, 'answer', undefined, undefined, null).ok).toBe(true)
    expect(getItem(db, id)).toMatchObject({ reply: 'Red', reply_by: null })
  })

  it('refuses an owner\'s mark or answer on a step of the guest\'s that has become an approval, and says so with the person it belongs to', () => {
    fresh()
    upsertBoard(db, { project: 'garden', ...AGENT, title: 'beds', person: friend, rows: [{ label: 'dig', status: 'blocked', action_owner: 'task', note: 'a', next_step: 'b', impact: 'c' }] })
    const target = () => { const board = getBoard(db, 'garden', 'beds')!; return { board, row: board.rows[0]! } }
    db.prepare(`UPDATE board_rows SET action_owner = 'approval'`).run()
    const { board, row } = target()
    for (const run of [
      () => annotateBoardRow(db, row.id, 'Yes', 'answer', row.revision, board.revision, null),
      () => markRowHandled(db, row.id, row.revision, board.revision, null),
      () => clearRowHandled(db, row.id, row.revision, board.revision, null),
    ]) {
      try {
        run()
        expect.unreachable('the write was not refused')
      } catch (error) {
        expect(error).toBeInstanceOf(NotYoursError)
        expect((error as NotYoursError).owner).toBe(friend)
      }
    }
    expect(target().row).toEqual(row)
    expect(markRowHandled(db, row.id, row.revision, board.revision, friend)).toBe(true)
    expect(target().row.handled_by).toBe(friend)
  })

  it('answerItem, an agent recording an answer the human gave in chat, says that agent\'s person gave it', () => {
    fresh()
    const mine = ask({ person: friend })
    expect(answerItem(db, mine, 'Blue', undefined, 'answer', { person: friend })).toMatchObject({ ok: true })
    expect(getItem(db, mine)).toMatchObject({ reply: 'Blue', reply_source: 'agent', reply_by: friend })
    const owners = ask()
    expect(answerItem(db, owners, 'Red')).toMatchObject({ ok: true })
    expect(getItem(db, owners)).toMatchObject({ reply: 'Red', reply_by: null })
    expect(answerItem(db, owners, 'Red', undefined, 'answer', { person: friend })).toEqual({ ok: false, reason: 'not_yours' })
  })

  it('resolveItem is strict for an agent and open to the human\'s Resolve with `anyone`', () => {
    fresh()
    const theirs = ask({ person: friend })
    expect(resolveItem(db, theirs, 'done', undefined, { person: null })).toEqual({ ok: false, reason: 'not_yours' })
    expect(resolveItem(db, theirs, 'done', undefined, { anyone: true })).toEqual({ ok: true })
    expect(getItem(db, theirs)!.status).toBe('resolved')
  })
})
