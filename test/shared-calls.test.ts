// Shared project, release 1, task 2.2: the friend's agents' question and plan calls reach the
// owner's hub through the guest route. A paired guest (friend@example.com) passes the real gate over a
// raw socket and is answered by the real scoped viewer, built as src/viewer-server.ts builds it; the
// owner is the loopback app or a paired device of the owner's. Every name here is synthetic: the
// shared project is garden, orchard is shared without the agents switch, kitchen is the owner's alone.
import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  annotateBoardRow, annotateItem, archiveBoard, endActivity, getBoard, getBoardByTitle, getItem, insertItem, listBoardsWithBlockedRows, listItems, markRowHandled, openDb, replyItem,
  upsertActivity, upsertBoard, upsertPerson,
} from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { openSessionsRoute } from '../src/shared-calls.js'
import { Hono } from 'hono'
import { remoteGuestOf, startRemoteEntry, syncPeople } from '../src/viewer-remote.js'
import type { RemoteEntry } from '../src/viewer-remote.js'
import { staticFiles } from '../src/viewer-static.js'
import { scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'
import { HOST, LOGIN, ORIGIN, device, freePort, newSecret, rawRequest, secretSha256, setting, writeSetting } from './remote-fixtures.js'

const FRIEND = 'friend@example.com'
const owner = newSecret()
const lab = newSecret()
const OWNER_AGENT = { stream: 'main', agent: 'claude-code' }

function viewerOpts(home: string) {
  return { agentHome: home, runtimeRoot: join(home, 'runtime'), setupInfoPath: join(home, 'setup-info.json'), stamp: async () => ({ commit: null, dirty: false }) as never }
}

interface Hub {
  dir: string
  db: Database.Database
  port: number
  entry: RemoteEntry
  /** the owner's loopback app */
  local: ReturnType<typeof createViewer>
  friend: string
  /** rewrites remote.json with this guest switch */
  setAgents(agents: string[]): void
}

function remoteFile(port: number, agents: string[]) {
  return setting(port, [device(owner, '1111111111111111')], {
    ownerName: 'Owner',
    guests: [{
      id: '2222222222222222', label: 'lab', secretSha256: secretSha256(lab), login: FRIEND, projects: ['garden', 'orchard'],
      name: 'Friend', agents, pairedAt: '2026-12-06T09:00:00.000Z',
    }],
  })
}

async function startHub(seed: (db: Database.Database) => void = () => {}, agents: string[] = ['garden']): Promise<Hub> {
  const dir = scratchDir('ai-shared-calls-')
  const db = openDb(join(dir, 'inbox.db'))
  const friend = upsertPerson(db, FRIEND, null)
  seed(db)
  const port = await freePort()
  writeSetting(dir, remoteFile(port, agents))
  // as src/viewer-server.ts builds it
  const remoteApp = createViewer(db, viewerOpts(dir))
  remoteApp.get('/*', staticFiles('./public'))
  const entry = startRemoteEntry({
    app: remoteApp, dir, viewerPort: 4319, intervalMs: 3_600_000,
    scoped: (projects) => createViewer(db, { ...viewerOpts(dir), scope: projects, guestOf: remoteGuestOf }),
    people: (value) => syncPeople(db, value),
  })
  await waitUntil(() => entry.status().listening, 'the remote entry')
  return {
    dir, db, port, entry, local: createViewer(db, viewerOpts(dir)), friend,
    setAgents: (next) => { writeSetting(dir, remoteFile(port, next)) },
  }
}

type Who = 'guest' | 'owner device'
const headers = (who: Who, extra: Array<[string, string]> = []): Array<[string, string]> => [
  ['Host', HOST], ['Tailscale-User-Login', who === 'guest' ? FRIEND : LOGIN], ['X-Agent-Inbox-Device', who === 'guest' ? lab : owner], ...extra,
]

interface Answer { status: number; json: Record<string, unknown>; body: string }

async function send(hub: Hub, method: 'GET' | 'POST', target: string, body?: string, who: Who = 'guest'): Promise<Answer> {
  const response = await rawRequest(hub.port, { method, target, headers: headers(who, method === 'POST' ? [['Origin', ORIGIN]] : []), body })
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(response.body) as Record<string, unknown>
  } catch { /* a bare 403 */ }
  return { status: response.status, json, body: response.body }
}

const CALLER = { stream: 'feature', agent: 'claude-code', session: 'sess-1', repo: null, issue: null, issue_ref: null, head_repo: null }
type Caller = Omit<typeof CALLER, 'repo' | 'head_repo' | 'issue' | 'issue_ref'> & { repo: string | null; head_repo: string | null; issue: number | null; issue_ref: number | null }

function envelope(tool: string, args: Record<string, unknown>, extra: { call?: string; project?: string; caller?: Partial<Caller> } = {}) {
  return { call: extra.call ?? randomUUID(), tool, project: extra.project ?? 'garden', args, caller: { ...CALLER, ...extra.caller } }
}

const call = (hub: Hub, value: unknown, who: Who = 'guest') => send(hub, 'POST', '/api/shared/call', JSON.stringify(value), who)

// A call that declares a body over the cap and sends none of it. The route refuses on the declared length
// before it reads a byte, so writing the whole body only races the refusal (the client meets a reset while
// still writing). Returns the whole response as text.
function declaresOversize(hub: Hub, length: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const lines = ['POST /api/shared/call HTTP/1.1', ...headers('guest', [['Origin', ORIGIN]]).map(([name, value]) => `${name}: ${value}`),
      'Connection: close', 'Content-Type: application/json', `Content-Length: ${length}`]
    const socket = connect(hub.port, '127.0.0.1')
    const chunks: Buffer[] = []
    socket.on('data', (chunk) => chunks.push(chunk))
    socket.on('error', reject)
    socket.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
  })
}

const question = (title: string) => ({
  kind: 'question', title, detail: 'Which colour for the shed?', next_step: 'Pick one', action_owner: 'decision', impact: 'The shed gets painted',
  options: [{ label: 'Green' }, { label: 'Blue' }],
})
const note = (title: string) => ({ kind: 'note', title, detail: 'The seeds arrived.', next_step: 'No action' })

describe('POST /api/shared/call: the switch, the project and the person', () => {
  let hub: Hub
  let ownerQuestion: string
  let kitchenQuestion: string
  beforeAll(async () => {
    hub = await startHub((db) => {
      ownerQuestion = insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'question', title: 'owner question', action_owner: 'decision' })
      kitchenQuestion = insertItem(db, { project: 'kitchen', ...OWNER_AGENT, kind: 'question', title: 'kitchen question' })
    }, [])
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('answers agents_off while the switch is off, and saves nothing', async () => {
    const before = listItems(hub.db).length
    const response = await call(hub, envelope('flag', question('off')))
    expect(response.status).toBe(403)
    expect(response.json).toMatchObject({ ok: false, reason: 'agents_off' })
    expect(typeof response.json['message']).toBe('string')
    expect(listItems(hub.db)).toHaveLength(before)
  })

  it('answers not_shared for a project the guest does not have, and for a reserved one', async () => {
    for (const project of ['kitchen', '@sessions', '@mesh']) {
      const response = await call(hub, envelope('flag', question('elsewhere'), { project }))
      expect([project, response.status, response.json['reason']]).toEqual([project, 403, 'not_shared'])
    }
  })

  it('once on, a flag is saved with the guest\'s person, its session and branch prefixed, and no folder', async () => {
    hub.setAgents(['garden'])
    const response = await call(hub, envelope('flag', question('Shed colour')))
    expect(response.status).toBe(200)
    expect(response.json).toEqual({ ok: true, result: { id: expect.any(String) }, asks: [expect.any(String)] })
    const id = (response.json['result'] as { id: string }).id
    // the key of the ask this call made, for the friend's Mac to wake on
    expect(response.json['asks']).toEqual([`item:${id}`])
    expect(getItem(hub.db, id)).toMatchObject({
      project: 'garden', person: hub.friend, session: `${hub.friend}/sess-1`, stream: `${hub.friend}/feature`, agent: 'claude-code', repo_root: null,
    })
  })

  it('a flag\'s own `stream` is prefixed too, and pending echoes the friend\'s own ids', async () => {
    const response = await call(hub, envelope('flag', note('Seeds'), { caller: { session: 'sess-2' } }))
    const id = (response.json['result'] as { id: string }).id
    const overridden = await call(hub, envelope('flag', { ...question('Fence'), stream: 'other-branch' }))
    const other = (overridden.json['result'] as { id: string }).id
    expect(getItem(hub.db, other)).toMatchObject({ stream: `${hub.friend}/other-branch` })
    annotateItem(hub.db, id, 'Thanks', null)
    const pending = await call(hub, envelope('pending', {}))
    expect(pending.status).toBe(200)
    const items = (pending.json['result'] as { items: Array<Record<string, unknown>> }).items
    const seeds = items.find((it) => it['id'] === id)!
    expect([seeds['session'], seeds['stream']]).toEqual(['sess-2', 'feature'])
    expect(items.find((it) => it['id'] === other)!['stream']).toBe('other-branch')
    // only the friend's own: never the owner's question in garden
    expect(items.map((it) => it['id'])).not.toContain(ownerQuestion)
    expect(JSON.stringify(pending.json)).not.toContain(hub.friend)
  })

  it('a repeat call id returns the stored answer and saves no second card, even with the switch off', async () => {
    const value = envelope('flag', question('Gate hinge'))
    const first = await call(hub, value)
    const count = listItems(hub.db).length
    const again = await call(hub, value)
    expect(again.json).toEqual(first.json)
    expect(listItems(hub.db)).toHaveLength(count)
    hub.setAgents([])
    const off = await call(hub, value)
    expect(off.json).toEqual(first.json)
    expect(listItems(hub.db)).toHaveLength(count)
    hub.setAgents(['garden'])
  })

  it('a refused call can be retried with the same id', async () => {
    hub.setAgents([])
    const value = envelope('flag', question('Retry me'))
    expect((await call(hub, value)).json['reason']).toBe('agents_off')
    hub.setAgents(['garden'])
    const retried = await call(hub, value)
    expect(retried.status).toBe(200)
    expect(retried.json['ok']).toBe(true)
  })

  it('pins pending to the body\'s project: a different `project` argument is refused', async () => {
    const response = await call(hub, envelope('pending', { project: 'kitchen' }))
    expect([response.status, response.json['reason']]).toEqual([409, 'bad_request'])
    const same = await call(hub, envelope('pending', { project: 'garden' }))
    expect(same.status).toBe(200)
  })

  it('answer and resolve reach no card outside the body\'s project: it reads as unknown', async () => {
    for (const [tool, args] of [['resolve', { id: kitchenQuestion }], ['answer', { id: kitchenQuestion, text: 'x' }]] as const) {
      const response = await call(hub, envelope(tool, args))
      expect([tool, response.status, response.json]).toEqual([tool, 200, { ok: true, result: { ok: false, reason: 'not_found' }, asks: [] }])
    }
    expect(getItem(hub.db, kitchenQuestion)).toMatchObject({ status: 'open', reply: null })
  })

  // final review, finding 8: every not_yours comes back in one shape, the 403 envelope
  it('resolve or answer of the owner\'s card in the project is not the friend\'s, in the one not_yours shape', async () => {
    for (const [tool, args] of [['resolve', { id: ownerQuestion }], ['answer', { id: ownerQuestion, text: 'Green' }]] as const) {
      const response = await call(hub, envelope(tool, args))
      expect([tool, response.status, response.json]).toEqual([tool, 403, { ok: false, reason: 'not_yours', message: 'This card is Owner\'s.' }])
    }
    expect(getItem(hub.db, ownerQuestion)).toMatchObject({ status: 'open', reply: null })
  })

  it('refuses a body that names a person, or any other field, with bad_request', async () => {
    const response = await call(hub, { ...envelope('flag', question('who')), person: null })
    expect([response.status, response.json['reason']]).toEqual([409, 'bad_request'])
    const callerPerson = await call(hub, { ...envelope('flag', question('who')), caller: { ...CALLER, person: 'p_0000000000000000' } })
    expect([callerPerson.status, callerPerson.json['reason']]).toEqual([409, 'bad_request'])
  })

  it('refuses bad arguments with the path and never the input', async () => {
    const response = await call(hub, envelope('flag', { ...question('bad'), kind: 'zzz-evil-<script>' }))
    expect([response.status, response.json['reason']]).toEqual([409, 'bad_request'])
    expect(response.json['message']).toMatch(/^kind: /)
    expect(response.body).not.toContain('evil')
    const label = await call(hub, envelope('board_upsert', { title: 'p', rows: [{ label: 'zzz-evil-label', status: 'blocked' }] }))
    expect([label.status, label.json['reason']]).toEqual([409, 'bad_request'])
    expect(label.body).not.toContain('evil')
    expect(label.body).not.toMatch(/\n\s+at |\.ts:\d/)
  })

  it('refuses an unknown tool, a call id that is not a uuid, and a body over 256 KiB', async () => {
    expect((await call(hub, envelope('register', {}))).json['reason']).toBe('bad_request')
    expect((await call(hub, { ...envelope('pending', {}), call: 'not-a-uuid' })).json['reason']).toBe('bad_request')
    const big = await declaresOversize(hub, 256 * 1024 + 1)
    expect(big.split(' ')[1]).toBe('409')
    expect(big).toContain('"reason":"bad_request"')
  })

  it('gives not_yours, with its message, when the friend\'s agent changes the owner\'s step', async () => {
    upsertBoard(hub.db, { project: 'garden', ...OWNER_AGENT, title: 'Beds', rows: [{ label: 'Dig', status: 'tracked' }] })
    const board = getBoard(hub.db, 'garden', 'Beds')!
    const response = await call(hub, envelope('board_row', {
      title: 'Beds', board_version: board.revision, label: 'Dig', expected_revision: board.rows[0]!.revision, status: 'done',
    }))
    expect(response.status).toBe(403)
    expect(response.json).toMatchObject({ ok: false, reason: 'not_yours' })
    expect(response.json['message']).toMatch(/Owner/)
    expect(getBoard(hub.db, 'garden', 'Beds')!.rows[0]!.status).toBe('tracked')
  })

  it('gives conflict when the plan moved on', async () => {
    const response = await call(hub, envelope('board_upsert', { title: 'Beds', board_version: 999, rows: [] }))
    expect([response.status, response.json['reason']]).toEqual([409, 'conflict'])
  })

  it('a board_upsert that omits the owner\'s rows leaves them', async () => {
    upsertBoard(hub.db, { project: 'garden', ...OWNER_AGENT, title: 'Paths', rows: [{ label: 'Gravel', status: 'tracked' }, { label: 'Edging', status: 'partial' }] })
    const board = getBoard(hub.db, 'garden', 'Paths')!
    const response = await call(hub, envelope('board_upsert', { title: 'Paths', board_version: board.revision, rows: [{ label: 'Stepping stones', status: 'tracked' }] }))
    expect(response.status).toBe(200)
    const after = getBoard(hub.db, 'garden', 'Paths')!
    expect(after.rows.map((r) => [r.label, r.person ?? null]).sort()).toEqual([
      ['Edging', null], ['Gravel', null], ['Stepping stones', hub.friend],
    ])
    // the plan is still the owner's, on the owner's branch
    expect([after.person ?? null, after.stream]).toEqual([null, 'main'])
  })

  it('only `result` and the new asks\' keys leave the hub: never the plan the core read', async () => {
    const read = await call(hub, envelope('board_get', { title: 'Paths' }))
    expect(Object.keys(read.json).sort()).toEqual(['asks', 'ok', 'result'])
    expect(read.json['asks']).toEqual([])
    const board = getBoard(hub.db, 'garden', 'Paths')!
    const mine = board.rows.find((r) => r.label === 'Stepping stones')!
    const advanced = await call(hub, envelope('board_advance', {
      title: 'Paths', label: 'Stepping stones', board_version: board.revision, expected_revision: mine.revision,
      note: 'Pick a stone', next_step: 'Choose one', action_owner: 'decision', impact: 'Path gets laid', options: [{ label: 'Slate' }, { label: 'Sandstone' }],
    }))
    expect(advanced.status).toBe(200)
    expect(Object.keys(advanced.json).sort()).toEqual(['asks', 'ok', 'result'])
    expect(advanced.json['asks']).toEqual([`row:${mine.id}:${mine.action_version + 1}`])
    expect(advanced.body).not.toMatch(/newAsk|"board"|"label"/)
  })

  // task 3.2, ruling 2: the keys of the asks a call made, as GET /api/shared/asks names them
  it('names each ask a call made by its /api/shared/asks key: a question, newly blocked steps, none for a note', async () => {
    const noted = await call(hub, envelope('flag', note('Compost')))
    expect(noted.json['asks']).toEqual([])
    const blocked = (label: string) => ({ label, status: 'blocked', note: 'Pick one.', next_step: 'Pick one', action_owner: 'task', impact: 'Beds get dug' })
    const upsert = await call(hub, envelope('board_upsert', { title: 'Beds 3.2', rows: [blocked('Dig'), blocked('Rake'), { label: 'Hoe', status: 'tracked' }] }))
    expect(upsert.status).toBe(200)
    const board = getBoard(hub.db, 'garden', 'Beds 3.2')!
    const key = (label: string) => {
      const row = board.rows.find((r) => r.label === label)!
      return `row:${row.id}:${row.action_version}`
    }
    expect([...(upsert.json['asks'] as string[])].sort()).toEqual([key('Dig'), key('Rake')].sort())
    const hoe = board.rows.find((r) => r.label === 'Hoe')!
    const row = await call(hub, envelope('board_row', { ...blocked('Hoe'), title: 'Beds 3.2', board_version: board.revision, expected_revision: hoe.revision }))
    expect(row.status).toBe(200)
    const after = getBoard(hub.db, 'garden', 'Beds 3.2')!.rows.find((r) => r.label === 'Hoe')!
    expect(row.json['asks']).toEqual([`row:${after.id}:${after.action_version}`])
    // the same list GET /api/shared/asks gives, so the friend's Mac can match its answers
    const listed = await send(hub, 'GET', '/api/shared/asks')
    const keys = (listed.json['asks'] as Array<{ key: string }>).map((ask) => ask.key)
    for (const each of [key('Dig'), key('Rake'), `row:${after.id}:${after.action_version}`]) expect(keys).toContain(each)
    // a replayed call gives the same keys
    const value = envelope('flag', question('Trellis'))
    const first = await call(hub, value)
    expect((first.json['asks'] as string[])).toHaveLength(1)
    expect((await call(hub, value)).json).toEqual(first.json)
  })
})

describe('POST /api/shared/call: repositories and issues', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub((db) => {
      insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'note', title: 'owner card', repo: 'owner/garden' })
      upsertBoard(db, { project: 'garden', ...OWNER_AGENT, title: 'Owner plan', repo: 'owner/plans', rows: [{ label: 'x', status: 'tracked' }] })
      // another project's repo, and another person's card in garden, do not count
      insertItem(db, { project: 'kitchen', ...OWNER_AGENT, kind: 'note', title: 'kitchen card', repo: 'owner/kitchen' })
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  const withRepo = (repo: string, head = repo) => ({ caller: { repo, head_repo: head, issue: 4, issue_ref: 9 } })

  it('keeps a repo the owner\'s cards or plans in the project already use', async () => {
    for (const repo of ['owner/garden', 'Owner/Plans']) {
      const response = await call(hub, envelope('flag', note(`in ${repo}`), withRepo(repo)))
      const item = getItem(hub.db, (response.json['result'] as { id: string }).id)!
      expect([item.repo?.toLowerCase(), item.issue_ref, item.repo_root]).toEqual([repo.toLowerCase(), 9, null])
    }
  })

  it('drops a foreign repo with its issue and head repo', async () => {
    for (const repo of ['friend/secret', 'owner/kitchen']) {
      const response = await call(hub, envelope('flag', note(`in ${repo}`), withRepo(repo)))
      const item = getItem(hub.db, (response.json['result'] as { id: string }).id)!
      expect([item.repo, item.issue_ref, item.head_repo, item.repo_root]).toEqual([null, null, null, null])
    }
  })

  it('drops a head repo the project does not use, though the repo is kept', async () => {
    const response = await call(hub, envelope('flag', note('fork'), withRepo('owner/garden', 'friend/fork')))
    const item = getItem(hub.db, (response.json['result'] as { id: string }).id)!
    expect([item.repo, item.head_repo]).toEqual(['owner/garden', null])
  })

  it('refuses an explicit issue in any other repository, and saves nothing', async () => {
    const sentence = 'Issue links in a shared project must use a repository the project already uses.'
    const attempts = [
      envelope('board_upsert', { title: 'Mine', issue: 'friend/secret#3', rows: [] }),
      envelope('board_upsert', { title: 'Mine', rows: [{ label: 'a', status: 'tracked', issue: 'https://github.com/friend/secret/issues/3' }] }),
      envelope('board_row', { title: 'Mine', label: 'b', status: 'tracked', issue: 'owner/kitchen#1' }),
    ]
    for (const value of attempts) {
      const response = await call(hub, value)
      expect([response.status, response.json]).toEqual([409, { ok: false, reason: 'bad_request', message: sentence }])
    }
    expect(getBoard(hub.db, 'garden', 'Mine')).toBeUndefined()
    // a bare number needs a repository, and the dropped one is none
    const bare = await call(hub, envelope('board_upsert', { title: 'Mine', issue: '#3', rows: [] }, withRepo('friend/secret')))
    expect([bare.status, bare.json['reason']]).toEqual([409, 'bad_request'])
    expect(bare.body).not.toContain('friend/secret')
  })

  it('takes an issue in a repository the project uses, and a bare number in a kept repo', async () => {
    const ok = await call(hub, envelope('board_upsert', { title: 'Mine', issue: 'owner/plans#5', rows: [{ label: 'a', status: 'tracked', issue: '#6' }] }, withRepo('owner/garden')))
    expect(ok.status).toBe(200)
    const board = getBoard(hub.db, 'garden', 'Mine')!
    expect([board.issue_pin_repo, board.issue_pin_number, board.rows[0]!.issue_repo, board.rows[0]!.issue_number]).toEqual(['owner/plans', 5, 'owner/garden', 6])
  })
})

describe('POST /api/shared/call: limits', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub()
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('the 61st write in a minute gives limit', async () => {
    for (let i = 0; i < 60; i += 1) {
      const response = await call(hub, envelope('flag', note(`note ${i}`)))
      expect([i, response.status]).toEqual([i, 200])
    }
    const over = await call(hub, envelope('flag', note('note 60')))
    expect([over.status, over.json['reason']]).toEqual([409, 'limit'])
    expect(listItems(hub.db).filter((it) => it.person === hub.friend)).toHaveLength(60)
    // reads have their own budget
    expect((await call(hub, envelope('pending', {}))).status).toBe(200)
  })

  it('the 121st read in a minute gives limit', async () => {
    let last: Answer | null = null
    for (let i = 0; i < 120; i += 1) {
      // the one read above counts
      last = await call(hub, envelope('board_get', {}))
      if (last.status !== 200) break
    }
    expect([last!.status, last!.json['reason']]).toEqual([409, 'limit'])
  })
})

describe('POST /api/shared/call: at most 50 open questions', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub((db) => {
      const friend = upsertPerson(db, FRIEND, null)
      // across all projects: 49 here and one in a project no longer shared
      for (let i = 0; i < 49; i += 1) insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'question', title: `q${i}`, person: friend })
      insertItem(db, { project: 'old', ...OWNER_AGENT, kind: 'question', title: 'old', person: friend })
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('the 51st open question gives limit; a note still goes in', async () => {
    const over = await call(hub, envelope('flag', question('one too many')))
    expect([over.status, over.json['reason']]).toEqual([409, 'limit'])
    expect((await call(hub, envelope('flag', note('fine')))).status).toBe(200)
  })
})

// Fix round 1: the cap of 50 covers every open ask of the person: questions, hand-offs waiting for an
// acknowledge, and blocked steps; a guest's whole-plan write carries at most 200 rows.
describe('POST /api/shared/call: at most 50 open asks of every kind', () => {
  let hub: Hub
  const blocked = (label: string) => ({ label, status: 'blocked' as const, note: 'n', next_step: 'Do it', action_owner: 'task' as const, impact: 'i' })
  const handoff = (title: string) => ({ kind: 'done', title, detail: 'Built it.', next_step: 'Review the bed' })
  beforeAll(async () => {
    hub = await startHub((db) => {
      const friend = upsertPerson(db, FRIEND, null)
      // 47 questions, one hand-off and one blocked step: 49 open asks
      for (let i = 0; i < 47; i += 1) insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'question', title: `q${i}`, person: friend })
      insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'done', title: 'handed off', next_step: 'Review it', person: friend })
      upsertBoard(db, { project: 'garden', ...OWNER_AGENT, title: 'Seeded', person: friend, rows: [blocked('Seeded step')] })
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('refuses a whole-plan write of more than 200 rows with bad_request', async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({ label: `r${i}`, status: 'tracked' }))
    const response = await call(hub, envelope('board_upsert', { title: 'Huge', rows }))
    expect([response.status, response.json['reason']]).toEqual([409, 'bad_request'])
    expect(getBoard(hub.db, 'garden', 'Huge')).toBeUndefined()
    const fits = await call(hub, envelope('board_upsert', { title: 'Big', rows: rows.slice(0, 200) }))
    expect(fits.status).toBe(200)
  })

  it('refuses blocked steps that would pass 50 open asks, and takes them up to it', async () => {
    const two = await call(hub, envelope('board_upsert', { title: 'Mine', rows: [blocked('a'), blocked('b')] }))
    expect([two.status, two.json['reason']]).toEqual([409, 'limit'])
    expect(getBoard(hub.db, 'garden', 'Mine')).toBeUndefined()
    const one = await call(hub, envelope('board_upsert', { title: 'Mine', rows: [blocked('a'), { label: 'b', status: 'tracked' }] }))
    expect(one.status).toBe(200)
  })

  it('at 50, a new blocked step, a new hand-off and a question are refused; writes that ask nothing still go in', async () => {
    const board = getBoard(hub.db, 'garden', 'Mine')!
    const b = board.rows.find((r) => r.label === 'b')!
    const row = await call(hub, envelope('board_row', { title: 'Mine', board_version: board.revision, expected_revision: b.revision, ...blocked('b') }))
    expect([row.status, row.json['reason']]).toEqual([409, 'limit'])
    expect((await call(hub, envelope('flag', handoff('Another')))).json['reason']).toBe('limit')
    expect((await call(hub, envelope('flag', question('Another')))).json['reason']).toBe('limit')
    // re-sending the plan as it is adds no ask
    const again = getBoard(hub.db, 'garden', 'Mine')!
    const resend = await call(hub, envelope('board_upsert', {
      title: 'Mine', board_version: again.revision, rows: again.rows.map((r) => ({ label: r.label, status: r.status, revision: r.revision })),
    }))
    expect(resend.status).toBe(200)
    expect((await call(hub, envelope('flag', note('fine')))).status).toBe(200)
    // closing one makes room
    const open = listItems(hub.db).find((it) => it.person === hub.friend && it.kind === 'question' && it.status === 'open')!
    expect((await call(hub, envelope('resolve', { id: open.id }))).json).toEqual({ ok: true, result: { ok: true }, asks: [] })
    expect((await call(hub, envelope('flag', question('Now there is room')))).status).toBe(200)
  })
})

// Fix round 2: archiving a plan frees no room. An archived plan that is not complete comes back with any
// write, so its blocked steps still count. The loop: 50 blocked steps on P1, archive it, 50 more on P2,
// archive it, then re-send both, which would bring 100 blocked steps back into the owner's attention.
describe('POST /api/shared/call: archiving a plan frees no room under the 50', () => {
  let hub: Hub
  const blocked = (label: string) => ({ label, status: 'blocked' as const, note: 'n', next_step: 'Do it', action_owner: 'task' as const, impact: 'i' })
  const fifty = (prefix: string) => Array.from({ length: 50 }, (_, i) => blocked(`${prefix}${i}`))
  const archive = (title: string) => call(hub, envelope('board_archive', { title, board_version: getBoard(hub.db, 'garden', title)!.revision }))
  const resend = (title: string) => {
    const plan = getBoardByTitle(hub.db, 'garden', title)!
    return call(hub, envelope('board_upsert', {
      title, board_version: plan.revision, rows: plan.rows.map((r) => ({ ...blocked(r.label), revision: r.revision })),
    }))
  }
  beforeAll(async () => {
    hub = await startHub()
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('refuses a second plan of blocked steps after the first is archived, and re-sending never passes 50', async () => {
    expect((await call(hub, envelope('board_upsert', { title: 'P1', rows: fifty('a') }))).status).toBe(200)
    expect((await archive('P1')).json).toEqual({ ok: true, result: { ok: true }, asks: [] })
    expect(getBoardByTitle(hub.db, 'garden', 'P1')!.status).toBe('archived')

    const p2 = await call(hub, envelope('board_upsert', { title: 'P2', rows: fifty('b') }))
    expect([p2.status, p2.json['reason']]).toEqual([409, 'limit'])
    expect(getBoardByTitle(hub.db, 'garden', 'P2')).toBeUndefined()
    expect((await call(hub, envelope('flag', question('After archiving')))).json['reason']).toBe('limit')

    // re-sending the archived plan adds no ask and brings it back; still 50 in the owner's attention
    expect((await resend('P1')).status).toBe(200)
    expect(getBoard(hub.db, 'garden', 'P1')!.status).toBe('active')
    const theirs = listBoardsWithBlockedRows(hub.db, ['garden']).flatMap((b) => b.rows).filter((r) => r.person === hub.friend)
    expect(theirs).toHaveLength(50)
  })
})

describe('the guest\'s person is read, not written, on every poll', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub()
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('takes no write for /asks, /leave and /version once the person and its name are stored', async () => {
    // the gate's first read of remote.json stores the name
    await send(hub, 'GET', '/api/shared/asks')
    const stamp = () => hub.db.prepare('SELECT updated_at FROM people WHERE id = ?').pluck().get(hub.friend)
    const before = stamp()
    await new Promise((resolve) => setTimeout(resolve, 5))
    await send(hub, 'GET', '/api/shared/asks')
    await send(hub, 'GET', '/api/version')
    await send(hub, 'POST', '/api/shared/leave', JSON.stringify({ project: 'garden' }))
    await call(hub, envelope('pending', {}))
    expect(stamp()).toBe(before)
  })
})

describe('GET /api/shared/asks and POST /api/shared/leave', () => {
  let hub: Hub
  let orchardQuestion: string
  let ownerQuestion: string
  beforeAll(async () => {
    hub = await startHub((db) => {
      const friend = upsertPerson(db, FRIEND, null)
      orchardQuestion = insertItem(db, { project: 'orchard', ...OWNER_AGENT, kind: 'question', title: 'orchard ask', person: friend })
      ownerQuestion = insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'question', title: 'owner ask' })
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('lists the friend\'s open question and blocked step, and flips answered after the owner replies', async () => {
    const flagged = await call(hub, envelope('flag', question('Shed colour')))
    const id = (flagged.json['result'] as { id: string }).id
    await call(hub, envelope('board_upsert', { title: 'Friend plan', rows: [{ label: 'Pick', status: 'blocked', note: 'n', next_step: 'Do it', action_owner: 'task', impact: 'i' }] }))
    const row = getBoard(hub.db, 'garden', 'Friend plan')!.rows[0]!
    const before = await send(hub, 'GET', '/api/shared/asks')
    expect(before.status).toBe(200)
    // PR 3b, ruling 3: each ask carries the revision of its answer, 0 while it has none
    expect(before.json).toEqual({ asks: expect.arrayContaining([
      { key: `item:${id}`, answered: false, revision: 0 }, { key: `row:${row.id}:${row.action_version}`, answered: false, revision: 0 },
    ]) })
    const keys = (before.json['asks'] as Array<{ key: string }>).map((a) => a.key)
    // never the owner's, never one where the switch is off
    expect(keys).not.toContain(`item:${ownerQuestion}`)
    expect(keys).not.toContain(`item:${orchardQuestion}`)
    expect(keys).toHaveLength(2)

    replyItem(hub.db, id, 'Green')
    annotateBoardRow(hub.db, row.id, 'Done that', 'answer')
    const after = await send(hub, 'GET', '/api/shared/asks')
    const answeredRow = getBoard(hub.db, 'garden', 'Friend plan')!.rows[0]!
    expect(after.json).toEqual({ asks: expect.arrayContaining([
      { key: `item:${id}`, answered: true, revision: getItem(hub.db, id)!.response_revision },
      { key: `row:${row.id}:${row.action_version}`, answered: true, revision: Date.parse(answeredRow.annotated_at!) },
    ]) })
  })

  // PR 3b, ruling 3: a changed answer moves its revision, so the friend's Mac wakes its agent again
  it('moves an ask\'s revision when the person\'s answer changes, and only then', async () => {
    const flagged = await call(hub, envelope('flag', question('Fence height')))
    const id = (flagged.json['result'] as { id: string }).id
    await call(hub, envelope('board_upsert', { title: 'Fence plan', rows: [{ label: 'Post', status: 'blocked', note: 'n', next_step: 'Do it', action_owner: 'task', impact: 'i' }] }))
    const rowId = getBoard(hub.db, 'garden', 'Fence plan')!.rows[0]!.id
    const revisions = async () => {
      const asks = (await send(hub, 'GET', '/api/shared/asks')).json['asks'] as Array<{ key: string; revision: number }>
      return [asks.find((a) => a.key === `item:${id}`)!.revision, asks.find((a) => a.key.startsWith(`row:${rowId}:`))!.revision]
    }
    replyItem(hub.db, id, 'Low')
    annotateBoardRow(hub.db, rowId, 'Oak', 'answer')
    const first = await revisions()
    // the agent edits its own step and reads its answers: no answer changed, no revision moved
    const board = getBoard(hub.db, 'garden', 'Fence plan')!
    await call(hub, envelope('board_row', { title: 'Fence plan', label: 'Post', status: 'blocked', note: 'edited', next_step: 'Do it', action_owner: 'task', impact: 'i',
      board_version: board.revision, expected_revision: board.rows[0]!.revision }))
    await call(hub, envelope('pending', {}))
    expect(await revisions()).toEqual(first)
    await new Promise((resolve) => setTimeout(resolve, 5))
    replyItem(hub.db, id, 'High')
    annotateBoardRow(hub.db, rowId, 'Pine', 'answer')
    const second = await revisions()
    expect(second[0]).toBeGreaterThan(first[0]!)
    expect(second[1]).toBeGreaterThan(first[1]!)
    // "I've done my part" is an answer too
    await new Promise((resolve) => setTimeout(resolve, 5))
    markRowHandled(hub.db, rowId)
    expect((await revisions())[1]).toBeGreaterThan(second[1]!)
  })

  it('leave resolves only the friend\'s open questions in that project, as no longer shared', async () => {
    const response = await send(hub, 'POST', '/api/shared/leave', JSON.stringify({ project: 'garden' }))
    expect(response.status).toBe(200)
    expect(response.json).toMatchObject({ ok: true })
    const mine = listItems(hub.db).filter((it) => it.person === hub.friend && it.project === 'garden' && it.kind === 'question')
    expect(mine.length).toBeGreaterThan(0)
    for (const it of mine) expect([it.status, it.outcome]).toEqual(['resolved', 'No longer shared'])
    expect(getItem(hub.db, ownerQuestion)!.status).toBe('open')
    expect(getItem(hub.db, orchardQuestion)!.status).toBe('open')
    // the plan is left as it was
    expect(getBoard(hub.db, 'garden', 'Friend plan')!.rows[0]!.status).toBe('blocked')
  })

  it('leave refuses a project the guest does not have', async () => {
    const response = await send(hub, 'POST', '/api/shared/leave', JSON.stringify({ project: 'kitchen' }))
    expect([response.status, response.json['reason']]).toEqual([403, 'not_shared'])
  })
})

describe('only a guest reaches the shared routes', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub()
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('the owner\'s paired device gets a bare 403 on all three', async () => {
    const before = hub.entry.status().refused.route
    for (const [method, target, body] of [
      ['POST', '/api/shared/call', JSON.stringify(envelope('flag', note('owner')))],
      ['POST', '/api/shared/leave', JSON.stringify({ project: 'garden' })],
      ['GET', '/api/shared/asks', undefined],
    ] as const) {
      const response = await send(hub, method, target, body, 'owner device')
      expect([target, response.status, response.body]).toEqual([target, 403, 'Forbidden'])
    }
    expect(hub.entry.status().refused.route).toBe(before + 3)
    expect(listItems(hub.db)).toHaveLength(0)
  })

  it('the loopback viewer does not serve them', async () => {
    for (const [method, target] of [['POST', '/api/shared/call'], ['POST', '/api/shared/leave'], ['GET', '/api/shared/asks']] as const) {
      const response = await hub.local.request(target, { method, headers: { 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) })
      expect([target, response.status]).toEqual([target, 404])
    }
    expect(hub.local.routes.map((r) => r.path).filter((p) => p.startsWith('/api/shared/'))).toEqual([])
  })
})

describe('/api/version for a guest', () => {
  let hub: Hub
  let other: string
  let stranger: string
  beforeAll(async () => {
    hub = await startHub((db) => {
      // a person whose answer is in garden is named; one only in kitchen is not
      other = upsertPerson(db, 'other@example.com', 'Other')
      stranger = upsertPerson(db, 'stranger@example.com', 'Stranger')
      const ask = insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'question', title: 'owner ask', action_owner: 'decision' })
      replyItem(db, ask, 'Yes', undefined, 'answer', undefined, undefined, other)
      insertItem(db, { project: 'kitchen', ...OWNER_AGENT, kind: 'note', title: 'stranger card', person: stranger })
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('names the guest\'s person, its agents, and only the people of its projects, the owner under `owner`', async () => {
    const response = await send(hub, 'GET', '/api/version')
    expect(response.status).toBe(200)
    expect(response.json['scope']).toEqual({
      projects: ['garden', 'orchard'],
      person: hub.friend,
      agents: ['garden'],
      names: { owner: 'Owner', [hub.friend]: 'Friend', [other]: 'Other' },
    })
    expect(response.body).not.toContain(stranger)
    expect(response.body).not.toContain(FRIEND)
  })
})

// task 4.1: the owner's page names a friend's steps and cards by the names the hub knows
describe('/api/version for the owner', () => {
  it('names the other people the hub knows by id, never their logins, and adds nothing while it knows none', async () => {
    const dir = scratchDir('ai-shared-version-')
    const db = openDb(join(dir, 'inbox.db'))
    try {
      const viewer = createViewer(db, viewerOpts(dir))
      const before = await (await viewer.request('/api/version')).json() as Record<string, unknown>
      expect(before).not.toHaveProperty('names')
      const friend = upsertPerson(db, FRIEND, 'Friend')
      upsertPerson(db, 'other@example.com', null)
      const response = await viewer.request('/api/version')
      const body = await response.text()
      expect((JSON.parse(body) as Record<string, unknown>)['names']).toEqual({ [friend]: 'Friend' })
      expect(body).not.toContain('example.com')
    } finally {
      db.close()
    }
  })
})

describe('PR 1 leftovers, now that guests write', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub()
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('a whitespace-only note on the friend\'s card is no answer, so pending names no one', async () => {
    const flagged = await call(hub, envelope('flag', note('Bulbs')))
    const id = (flagged.json['result'] as { id: string }).id
    annotateItem(hub.db, id, '   ', hub.friend)
    const pending = await call(hub, envelope('pending', {}))
    const item = (pending.json['result'] as { items: Array<Record<string, unknown>> }).items.find((it) => it['id'] === id)!
    expect(item).toBeDefined()
    expect(item['answered_by']).toBeUndefined()
  })

  it('advancing a step to its next action forgets who answered the last one', async () => {
    await call(hub, envelope('board_upsert', { title: 'Steps', rows: [{ label: 'Water', status: 'blocked', note: 'n', next_step: 'Do it', action_owner: 'task', impact: 'i' }] }))
    let board = getBoard(hub.db, 'garden', 'Steps')!
    annotateBoardRow(hub.db, board.rows[0]!.id, 'Done', 'answer', undefined, undefined, hub.friend)
    board = getBoard(hub.db, 'garden', 'Steps')!
    markRowHandled(hub.db, board.rows[0]!.id, board.rows[0]!.revision, board.revision, hub.friend)
    board = getBoard(hub.db, 'garden', 'Steps')!
    expect([board.rows[0]!.annotation_by, board.rows[0]!.handled_by]).toEqual([hub.friend, hub.friend])
    const advanced = await call(hub, envelope('board_advance', {
      title: 'Steps', label: 'Water', board_version: board.revision, expected_revision: board.rows[0]!.revision,
      note: 'Again', next_step: 'Water once more', action_owner: 'task', impact: 'i',
    }))
    expect(advanced.json).toMatchObject({ ok: true, result: { ok: true } })
    const row = getBoard(hub.db, 'garden', 'Steps')!.rows[0]!
    expect([row.annotation, row.handled_at, row.annotation_by, row.handled_by]).toEqual([null, null, null, null])
  })
})

// The final security review of PR 2: findings 1, 4, 5 and 7 through the guest route.
describe('POST /api/shared/call: the final review', () => {
  let hub: Hub
  const OWNER_FILE = '/Users/owner/Documents/plan.pdf'
  beforeAll(async () => {
    hub = await startHub((db) => {
      // the owner's plan with an approval waiting on the owner, then archived unfinished
      upsertBoard(db, { project: 'garden', ...OWNER_AGENT, title: 'Old', rows: [
        { label: 'Deploy', status: 'blocked', note: 'n', next_step: 'Approve the deploy', action_owner: 'approval', impact: 'i', options: [{ label: 'Yes' }, { label: 'No' }] },
      ] })
      const old = getBoard(db, 'garden', 'Old')!
      archiveBoard(db, old.id, old.revision)
      // the owner's plan with a step that names a file the shared location holds
      upsertBoard(db, { project: 'garden', ...OWNER_AGENT, title: 'Files', rows: [{ label: 'Read', status: 'tracked', note: `see ${OWNER_FILE}` }] })
      const row = getBoard(db, 'garden', 'Files')!.rows[0]!
      db.prepare(`INSERT INTO shared_copies (real_path, project, name, state, link, updated_at) VALUES (?, 'garden', 'plan.pdf', 'shared', 'https://drive.google.com/file/d/OWNERFILE/view', ?)`)
        .run(OWNER_FILE, new Date().toISOString())
      db.prepare(`INSERT INTO shared_links (kind, entity_id, path, project, real_path) VALUES ('row', ?, ?, 'garden', ?)`).run(row.id, OWNER_FILE, OWNER_FILE)
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('finding 1: the friend\'s write never brings the owner\'s archived plan back, with board_upsert or board_row', async () => {
    const blockedBefore = listBoardsWithBlockedRows(hub.db, ['garden']).length
    const board = getBoardByTitle(hub.db, 'garden', 'Old')!
    expect(board.status).toBe('archived')
    const upsert = await call(hub, envelope('board_upsert', { title: 'Old', board_version: board.revision, rows: [{ label: 'Mine', status: 'tracked' }] }))
    const row = await call(hub, envelope('board_row', { title: 'Old', board_version: board.revision, label: 'Mine', status: 'tracked' }))
    for (const response of [upsert, row]) {
      expect([response.status, response.json]).toEqual([403, { ok: false, reason: 'not_yours', message: 'This plan is archived. Ask Owner.' }])
    }
    const after = getBoardByTitle(hub.db, 'garden', 'Old')!
    expect([after.status, after.revision, after.rows.map((r) => r.label)]).toEqual(['archived', board.revision, ['Deploy']])
    expect(listBoardsWithBlockedRows(hub.db, ['garden'])).toHaveLength(blockedBefore)
  })

  it('finding 4: board_get hands the friend no shared-location copy of the owner\'s step', async () => {
    const read = await call(hub, envelope('board_get', { title: 'Files' }))
    expect(read.status).toBe(200)
    const rows = (read.json['result'] as { rows: Array<Record<string, unknown>> }).rows
    expect(rows[0]).not.toHaveProperty('shared_files')
    // the step's own words are the owner's to show; the copy's Drive link is not
    expect(read.body).not.toContain('OWNERFILE')
    expect(read.body).not.toContain('drive.google.com')
  })

  it('finding 7: a flag\'s own stream over 255 characters or with a control character is refused', async () => {
    for (const stream of ['x'.repeat(256), 'feature\nmain', 'tab\there', 'del\u007f']) {
      const response = await call(hub, envelope('flag', { ...note('Long stream'), stream }))
      expect([JSON.stringify(stream).slice(0, 20), response.status, response.json['reason']]).toEqual([JSON.stringify(stream).slice(0, 20), 409, 'bad_request'])
      expect(response.body).not.toContain('xxxxxxxx')
    }
    const fits = await call(hub, envelope('flag', { ...note('Long stream'), stream: 'y'.repeat(255) }))
    expect(fits.status).toBe(200)
    for (const stream of [7, null]) {
      expect((await call(hub, envelope('flag', { ...note('Odd stream'), stream }))).json['reason']).toBe('bad_request')
    }
  })
})

// Finding 5: a guest's volume is capped too, not only its asks: 200 open cards, 1000 steps.
describe('POST /api/shared/call: at most 200 open cards and 1000 steps', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub((db) => {
      const friend = upsertPerson(db, FRIEND, null)
      // 199 open notes, one in a project no longer shared, and closed cards that do not count
      for (let i = 0; i < 198; i += 1) insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'note', title: `n${i}`, person: friend })
      insertItem(db, { project: 'old', ...OWNER_AGENT, kind: 'note', title: 'old', person: friend })
      for (let i = 0; i < 3; i += 1) {
        const closed = insertItem(db, { project: 'garden', ...OWNER_AGENT, kind: 'note', title: `closed${i}`, person: friend })
        db.prepare(`UPDATE items SET status = 'resolved' WHERE id = ?`).run(closed)
      }
      // 999 steps: 600 on an active plan, 399 on an archived one
      upsertBoard(db, { project: 'garden', ...OWNER_AGENT, title: 'Big', person: friend, rows: Array.from({ length: 600 }, (_, i) => ({ label: `s${i}`, status: 'tracked' as const })) })
      upsertBoard(db, { project: 'orchard', ...OWNER_AGENT, title: 'Done', person: friend, rows: Array.from({ length: 399 }, (_, i) => ({ label: `d${i}`, status: 'done' as const })) })
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('the 200th open card goes in and the 201st of any kind gives limit', async () => {
    expect((await call(hub, envelope('flag', note('200th')))).status).toBe(200)
    const over = await call(hub, envelope('flag', note('201st')))
    expect([over.status, over.json['reason']]).toEqual([409, 'limit'])
    expect(typeof over.json['message']).toBe('string')
    expect((await call(hub, envelope('flag', question('201st question')))).json['reason']).toBe('limit')
  })

  it('a write that would pass 1000 steps gives limit; one that reaches it, or adds none, goes in', async () => {
    expect(getBoardByTitle(hub.db, 'orchard', 'Done')!.status).toBe('archived')
    const two = await call(hub, envelope('board_upsert', { title: 'More', rows: [{ label: 'a', status: 'tracked' }, { label: 'b', status: 'tracked' }] }))
    expect([two.status, two.json['reason']]).toEqual([409, 'limit'])
    expect(getBoard(hub.db, 'garden', 'More')).toBeUndefined()
    expect((await call(hub, envelope('board_row', { title: 'More', label: 'a', status: 'tracked' }))).status).toBe(200)
    const more = getBoard(hub.db, 'garden', 'More')!
    const row = await call(hub, envelope('board_row', { title: 'More', board_version: more.revision, label: 'b', status: 'tracked' }))
    expect([row.status, row.json['reason']]).toEqual([409, 'limit'])
    // changing a step that is there adds none
    const a = more.rows[0]!
    const change = await call(hub, envelope('board_row', { title: 'More', board_version: more.revision, label: 'a', expected_revision: a.revision, status: 'partial' }))
    expect(change.status).toBe(200)
  })
})

// Final review, finding 2: main's check before a guest's agents go on reads every open session of the
// project from the loopback app, with no staleness cutoff: /api/activity drops one idle 15 minutes.
describe('GET /api/remote-entry/sessions (loopback, owner token)', () => {
  const TOKEN = 'owner-token-for-the-test'
  it('lists every open session of the project, idle or not, with its version, machine, pid and time; nothing else', async () => {
    const db = openDb(join(scratchDir('ai-open-sessions-'), 'inbox.db'))
    try {
      const at = (session: string, ms: number) =>
        db.prepare('UPDATE activity SET updated_at = ?, last_call_at = ? WHERE session = ?').run(new Date(Date.now() - ms).toISOString(), new Date(Date.now() - ms).toISOString(), session)
      upsertActivity(db, { session: 'old-371', project: 'garden', stream: 'main', agent: 'claude-code', doing: 'idle', server_version: '3.7.1', server_pid: 4242, machine: 'studio' })
      at('old-371', 16 * 60_000)
      upsertActivity(db, { session: 'hours-old', project: 'garden', stream: 'main', agent: 'claude-code', doing: 'idle', server_version: '3.7.0' })
      at('hours-old', 20 * 3_600_000)
      upsertActivity(db, { session: 'ended', project: 'garden', stream: 'main', agent: 'claude-code', doing: 'idle', server_version: '3.7.1' })
      endActivity(db, 'ended')
      upsertActivity(db, { session: 'kitchen', project: 'kitchen', stream: 'main', agent: 'claude-code', doing: 'idle', server_version: '3.7.1' })
      const app = new Hono()
      app.get('/api/remote-entry/sessions', openSessionsRoute(db, TOKEN))
      const get = (target: string, token?: string) => app.request(target, token === undefined ? {} : { headers: { 'X-Agent-Inbox-Owner': token } })

      expect((await get('/api/remote-entry/sessions?project=garden')).status).toBe(403)
      expect((await get('/api/remote-entry/sessions?project=garden', 'wrong')).status).toBe(403)
      for (const target of ['/api/remote-entry/sessions', '/api/remote-entry/sessions?project=', `/api/remote-entry/sessions?project=${'x'.repeat(255)}`]) {
        expect([target.slice(0, 50), (await get(target, TOKEN)).status]).toEqual([target.slice(0, 50), 400])
      }
      const response = await get('/api/remote-entry/sessions?project=garden', TOKEN)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const rows = await response.json() as Array<Record<string, unknown>>
      expect(rows.map((r) => r['session'])).toEqual(['hours-old', 'old-371'])
      expect(rows[1]).toEqual({
        session: 'old-371', project: 'garden', server_version: '3.7.1', server_pid: 4242, machine: 'studio', updated_at: expect.any(String),
      })
      expect(Date.now() - Date.parse(rows[1]!['updated_at'] as string)).toBeGreaterThanOrEqual(16 * 60_000)
    } finally {
      db.close()
    }
  })
})
