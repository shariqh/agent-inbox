// What a guest reads and does (#701, slices 2 and 3): a paired Mac that sees only the projects the
// owner chose. Its requests pass the real gate over a raw socket and are answered by a viewer built as
// src/viewer-server.ts builds it, `createViewer(db, { scope })`, over real temp SQLite. The hub holds
// work in garden (shared), kitchen (not shared) and `@sessions` (reserved); the guest, lab, sees garden.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  archiveBoard, closeProject, getBoard, getItem, insertItem, listActivitySpans, listBoards, listItems, listOpenAsks, openDb, pickProjectIcon,
  projectIconRevisions, resolveItem, sendSessionMessage, setActivityPlace, setOwnerName, upsertActivity, upsertBoard, upsertPerson, upsertSourceLink,
} from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { remoteGuestOf, startRemoteEntry } from '../src/viewer-remote.js'
import type { RemoteEntry } from '../src/viewer-remote.js'
import { staticFiles } from '../src/viewer-static.js'
import { scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'
import { HOST, LOGIN, ORIGIN, device, freePort, newSecret, rawRequest, secretSha256, setting, writeSetting } from './remote-fixtures.js'

const FRIEND = 'friend@example.com'
// the page's policy, which both listeners send on every answer but a picture's
const PAGE_POLICY = "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const PICTURE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
const owner = newSecret()
const lab = newSecret()

function viewerOpts(home: string) {
  return { agentHome: home, runtimeRoot: join(home, 'runtime'), setupInfoPath: join(home, 'setup-info.json'), stamp: async () => ({ commit: null, dirty: false }) as never }
}

interface Hub { dir: string; db: Database.Database; port: number; entry: RemoteEntry }

/** The apps behind the gate, as src/viewer-server.ts builds them. */
function viewerApps(db: Database.Database, dir: string): { app: Hono; scoped: (projects: readonly string[]) => Hono } {
  const app = createViewer(db, viewerOpts(dir))
  app.get('/*', staticFiles('./public'))
  return { app, scoped: (projects) => createViewer(db, { ...viewerOpts(dir), scope: projects, guestOf: remoteGuestOf }) }
}

async function startHub(seed: (db: Database.Database) => void, apps = viewerApps): Promise<Hub> {
  const dir = scratchDir('remote-guest-scope-')
  const db = openDb(join(dir, 'inbox.db'))
  seed(db)
  const port = await freePort()
  writeSetting(dir, setting(port, [device(owner, '1111111111111111')], {
    guests: [{ id: '2222222222222222', label: 'lab', secretSha256: secretSha256(lab), login: FRIEND, projects: ['garden'], pairedAt: '2026-12-06T09:00:00.000Z' }],
  }))
  const { app, scoped } = apps(db, dir)
  const entry = startRemoteEntry({ app, dir, viewerPort: 4319, intervalMs: 3_600_000, scoped })
  await waitUntil(() => entry.status().listening, 'the remote entry')
  return { dir, db, port, entry }
}

const as = (secret: string, login: string, extra: Array<[string, string]> = []): Array<[string, string]> =>
  [['Host', HOST], ['Tailscale-User-Login', login], ['X-Agent-Inbox-Device', secret], ...extra]

async function read(hub: Hub, target: string, who: 'guest' | 'owner' = 'guest', extra: Array<[string, string]> = []) {
  const response = await rawRequest(hub.port, { target, headers: who === 'guest' ? as(lab, FRIEND, extra) : as(owner, LOGIN, extra) })
  return { status: response.status, etag: response.headers['etag'], body: response.body, json: response.status === 200 ? JSON.parse(response.body) as unknown : null }
}

async function post(hub: Hub, target: string, body: unknown, who: 'guest' | 'owner' = 'guest') {
  const headers = who === 'guest' ? as(lab, FRIEND, [['Origin', ORIGIN]]) : as(owner, LOGIN, [['Origin', ORIGIN]])
  const response = await rawRequest(hub.port, { method: 'POST', target, headers, body: JSON.stringify(body) })
  return { status: response.status, body: response.body }
}

const AGENT = { stream: '', agent: 'claude-code' }

/** One project's work: asks, history, plans (one archived with an outcome), a live session with a place, a span, a message, a PR branch and an issue. */
function seedProject(db: Database.Database, project: string, closedCount = 2) {
  const repo = `owner/${project}`
  const ask = insertItem(db, { project, ...AGENT, stream: `${project}-branch`, kind: 'question', title: `${project} question`, repo, issue_ref: 7 })
  insertItem(db, { project, ...AGENT, kind: 'done', title: `${project} hand-off`, next_step: 'Review it' })
  insertItem(db, { project, ...AGENT, kind: 'note', title: `${project} note` })
  for (let i = 0; i < closedCount; i += 1) {
    resolveItem(db, insertItem(db, { project, ...AGENT, kind: 'question', title: `${project} closed ${i}` }), i % 2 ? 'Done' : undefined)
  }
  upsertBoard(db, { project, ...AGENT, stream: `${project}-branch`, repo, title: `${project} plan`, rows: [{ label: `${project} row`, status: 'blocked' }, { label: `${project} done`, status: 'done' }] })
  const { boardId } = upsertBoard(db, { project, ...AGENT, title: `${project} old plan`, rows: [{ label: `${project} old row`, status: 'done', outcome: `${project} outcome` }] })
  const old = [...listBoards(db), ...listBoards(db, { status: 'archived' })].find((board) => board.id === boardId)!
  if (old.status === 'active') expect(archiveBoard(db, old.id, old.revision)).toBe(true)
  const session = `${project}-session`
  upsertActivity(db, { session, project, ...AGENT, doing: `${project} work`, receives_messages: true, machine: 'studio', host_session: `${project}-host-session`, server_version: '3.6.0', server_source: 'runtime' })
  setActivityPlace(db, session, { desk: `${project}-desk`, pane: '%1', remote_session: 'session_01AbCdEfGhIjKlMnOpQrStUv' })
  const sent = sendSessionMessage(db, { id: randomUUID(), session, text: `${project} message` })
  expect(sent.ok).toBe(true)
  upsertSourceLink(db, { repo, branch: `${project}-branch`, pr_number: 3, pr_title: `${project} PR`, pr_url: `https://github.com/${repo}/pull/3` })
  return { ask, session }
}

/** Every GET a guest may call, with a query that selects something, by name. */
function guestReads(ids: { active: string[]; archived: string[] }): string[] {
  return [
    '/api/items', '/api/items?scope=attention', '/api/items/history',
    '/api/boards', '/api/boards?scope=attention', '/api/boards/tags', `/api/boards/plans?ids=${ids.active.join(',')}`,
    '/api/boards/archived', '/api/boards/archived/summary', `/api/boards/archived/plans?ids=${ids.archived.join(',')}`,
    '/api/activity', '/api/activity/history', '/api/activity/history?project=kitchen', '/api/activity/history?project=garden',
    '/api/version', '/api/links', '/api/issues', '/api/messages', '/api/projects/closed',
  ]
}

const planIds = (db: Database.Database) => ({
  active: listBoards(db).map((b) => b.id),
  archived: listBoards(db, { status: 'archived' }).map((b) => b.id),
})

describe('a guest\'s reads', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub((db) => {
      seedProject(db, 'garden')
      // kitchen has more closed history than one page carries, so its counts would show if they leaked
      seedProject(db, 'kitchen', 60)
      insertItem(db, { project: '@sessions', ...AGENT, kind: 'question', title: '@sessions launch ask' })
      upsertActivity(db, { session: 'driven-session', project: '@sessions', ...AGENT, doing: 'driven' })
      closeProject(db, 'garden')
      closeProject(db, 'kitchen')
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('never carries a kitchen or `@` row on any GET it may call, while the owner\'s device sees them', async () => {
    for (const target of guestReads(planIds(hub.db))) {
      const guest = await read(hub, target)
      expect(guest.status, target).toBe(200)
      expect(guest.body, target).not.toMatch(/kitchen|@sessions|driven-session/)
    }
    for (const target of ['/api/items', '/api/boards', '/api/boards/archived', '/api/activity', '/api/messages', '/api/links']) {
      expect((await read(hub, target, 'owner')).body, target).toMatch(/kitchen/)
    }
  })

  it('carries garden\'s rows, as the owner sees them', async () => {
    const titles = (groups: Array<{ items: Array<{ title: string }> }>) => groups.flatMap((group) => group.items.map((item) => item.title)).sort()
    const items = (await read(hub, '/api/items')).json as { needsYou: Array<{ project: string; items: Array<{ title: string }> }>; history: { total: number; loaded: number; older: unknown[] } }
    expect(titles(items.needsYou)).toEqual(['garden hand-off', 'garden question'])
    // counts are built from garden's rows alone: kitchen's 60 closed items are neither carried nor counted
    expect(items.history).toEqual({ total: 2, loaded: 2, before: null, older: [] })
    const owners = (await read(hub, '/api/items', 'owner')).json as { history: { total: number; older: Array<{ project: string }> } }
    expect(owners.history.total).toBe(62)
    expect(owners.history.older.map((group) => group.project)).toContain('kitchen')

    const attention = (await read(hub, '/api/items?scope=attention')).json as { needsYou: Array<{ items: Array<{ title: string }> }> }
    expect(titles(attention.needsYou)).toEqual(['garden hand-off', 'garden question'])
    const boards = (await read(hub, '/api/boards')).json as Array<{ title: string; progress: { total: number } }>
    expect(boards.map((b) => [b.title, b.progress.total])).toEqual([['garden plan', 2]])
    const tags = (await read(hub, '/api/boards/tags')).json as { plans: Array<{ id: string }> }
    expect(tags.plans.map((plan) => plan.id)).toEqual([getBoard(hub.db, 'garden', 'garden plan')!.id])
    // an id it may not see is left out, as an unknown one is
    const plans = (await read(hub, `/api/boards/plans?ids=${planIds(hub.db).active.join(',')}`)).json as { plans: Array<{ plan: { title: string } }> }
    expect(plans.plans.map((entry) => entry.plan.title)).toEqual(['garden plan'])
    const summary = (await read(hub, '/api/boards/archived/summary')).json as { plans: Array<{ title: string; rows: Array<{ label: string }> }> }
    expect(summary.plans.map((plan) => [plan.title, plan.rows.map((row) => row.label)])).toEqual([['garden old plan', ['garden old row']]])
    const archived = (await read(hub, `/api/boards/archived/plans?ids=${planIds(hub.db).archived.join(',')}`)).json as Array<{ title: string }>
    expect(archived.map((plan) => plan.title)).toEqual(['garden old plan'])

    const messages = (await read(hub, '/api/messages')).json as { open: Array<{ text: string }> }
    expect(messages.open.map((message) => message.text)).toEqual(['garden message'])
    const links = (await read(hub, '/api/links')).json as Array<{ repo: string }>
    expect(links.map((link) => link.repo)).toEqual(['owner/garden'])
    expect((await read(hub, '/api/projects/closed')).json).toEqual(['garden'])
    expect((await read(hub, '/api/projects/closed', 'owner')).json).toEqual(['garden', 'kitchen'])
  })

  // what a session card draws, and nothing of where or how it runs on the hub
  it('shows a session of garden as its card draws it, and nothing more', async () => {
    const activity = (await read(hub, '/api/activity')).json as Array<Record<string, unknown>>
    expect(activity.map((row) => row['session'])).toEqual(['garden-session'])
    const card = ['session', 'project', 'stream', 'agent', 'doing', 'last_doing', 'detail', 'children', 'idle', 'started_at', 'updated_at', 'last_call_at']
    const optional = ['calls', 'calls_at', 'host_turn_at', 'host_idle_at', 'host_tool_at']
    for (const key of card) expect(activity[0], key).toHaveProperty(key)
    for (const key of Object.keys(activity[0]!)) expect([...card, ...optional], key).toContain(key)
    const owners = (await read(hub, '/api/activity', 'owner')).json as Array<Record<string, unknown>>
    expect(owners.find((row) => row['session'] === 'garden-session')).toMatchObject({
      desk: 'garden-desk', pane: '%1', machine: 'studio', host_session: 'garden-host-session', remote_session: expect.any(String),
      server_version: '3.6.0', receives_messages: true,
    })

    const spans = (await read(hub, '/api/activity/history')).json as Array<{ project: string }>
    expect(new Set(spans.map((span) => span.project))).toEqual(new Set(['garden']))
    expect((await read(hub, '/api/activity/history?project=kitchen')).json).toEqual([])
    expect(listActivitySpans(hub.db, { project: 'kitchen' }).length).toBeGreaterThan(0)
  })

  it('trims /api/version to the version, the hub\'s name and the guest\'s own projects', async () => {
    const version = (await read(hub, '/api/version')).json as Record<string, unknown>
    expect(Object.keys(version).filter((key) => key !== 'machine').sort()).toEqual(['current', 'mode', 'scope'])
    // shared project: and its person, where its agents are on (nowhere here), and names (none set here)
    expect(version['scope']).toEqual({ projects: ['garden'], person: expect.stringMatching(/^p_[0-9a-f]{16}$/), agents: [], names: {} })
    const owners = (await read(hub, '/api/version', 'owner')).json as Record<string, unknown>
    expect(owners).toHaveProperty('hosts')
    expect(owners).not.toHaveProperty('scope')
  })

  it('answers the guest with its own ETags, which the owner\'s never match, and revalidates them', async () => {
    for (const target of guestReads(planIds(hub.db)).filter((t) => !t.startsWith('/api/boards/plans') && !['/api/activity', '/api/version', '/api/projects/closed'].includes(t))) {
      const guest = await read(hub, target)
      const owner = await read(hub, target, 'owner')
      expect(guest.etag, target).toBeTruthy()
      expect(guest.etag, target).not.toBe(owner.etag)
      // the owner's tag never revalidates the guest's bytes, and the guest's own does
      expect((await read(hub, target, 'guest', [['If-None-Match', owner.etag!]])).status, target).toBe(200)
      expect((await read(hub, target, 'guest', [['If-None-Match', guest.etag!]])).status, target).toBe(304)
    }
  })
})

describe('a hub whose only work is kitchen\'s', () => {
  let hub: Hub
  beforeAll(async () => {
    hub = await startHub((db) => {
      seedProject(db, 'kitchen', 60)
      closeProject(db, 'kitchen')
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('gives the guest nothing, and zero everywhere', async () => {
    const items = (await read(hub, '/api/items')).json as Record<string, unknown>
    expect(items['history']).toEqual({ total: 0, loaded: 0, before: null, older: [] })
    for (const group of Object.values(items).filter(Array.isArray)) expect(group).toEqual([])
    expect(((await read(hub, '/api/items?scope=attention')).json as { needsYou: unknown[] }).needsYou).toEqual([])
    expect((await read(hub, '/api/items/history')).json).toEqual({ done: [] })
    for (const target of ['/api/boards', '/api/boards?scope=attention', '/api/boards/archived', '/api/activity', '/api/activity/history', '/api/links', '/api/projects/closed']) {
      expect((await read(hub, target)).json, target).toEqual([])
    }
    expect((await read(hub, '/api/boards/tags')).json).toEqual({ plans: [] })
    expect((await read(hub, '/api/boards/archived/summary')).json).toEqual({ plans: [] })
    expect((await read(hub, `/api/boards/plans?ids=${planIds(hub.db).active.join(',')}`)).json).toEqual({ plans: [] })
    expect((await read(hub, `/api/boards/archived/plans?ids=${planIds(hub.db).archived.join(',')}`)).json).toEqual([])
    expect((await read(hub, '/api/messages')).json).toEqual({ open: [], closed: [] })
    expect((await read(hub, '/api/issues')).body).not.toMatch(/kitchen/)
  })
})

// Project pictures: the hub's, read only. A guest's list and bytes cover the shared projects alone; an
// unshared name, sent as base64url as the page sends every name, answers as a name with no picture.
describe('a guest\'s project pictures', () => {
  let hub: Hub
  /** A PNG's signature and IHDR, `width` px square: all the hub reads of a picked picture. */
  const png = (width: number) => {
    const head = Buffer.alloc(33)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
    head.writeUInt32BE(13, 8)
    head.write('IHDR', 12, 'latin1')
    head.writeUInt32BE(width, 16)
    head.writeUInt32BE(width, 20)
    return head
  }
  const icon = (project: string, v = '') => `/api/projects/icon?p=${Buffer.from(project).toString('base64url')}&v=${v}`
  beforeAll(async () => {
    hub = await startHub((db) => {
      seedProject(db, 'garden')
      seedProject(db, 'kitchen')
      pickProjectIcon(db, 'garden', png(64))
      pickProjectIcon(db, 'kitchen', png(128))
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('lists garden\'s picture alone, while the owner\'s device lists both, each with its own ETag', async () => {
    const all = projectIconRevisions(hub.db, undefined)
    expect(Object.keys(all).sort()).toEqual(['garden', 'kitchen'])
    const guest = await read(hub, '/api/projects/icons')
    const owner = await read(hub, '/api/projects/icons', 'owner')
    expect([guest.status, guest.json]).toEqual([200, { garden: all['garden'] }])
    expect([owner.status, owner.json]).toEqual([200, all])
    expect(guest.etag).toBeTruthy()
    expect(guest.etag).not.toBe(owner.etag)
    expect((await read(hub, '/api/projects/icons', 'guest', [['If-None-Match', owner.etag!]])).status).toBe(200)
    expect((await read(hub, '/api/projects/icons', 'guest', [['If-None-Match', guest.etag!]])).status).toBe(304)
  })

  it('serves garden\'s bytes, and answers kitchen\'s as a name with no picture, even under its current revision', async () => {
    const all = projectIconRevisions(hub.db, undefined)
    const garden = await rawRequest(hub.port, { target: icon('garden', all['garden']), headers: as(lab, FRIEND) })
    expect(garden.status).toBe(200)
    expect(garden.headers['content-type']).toBe('image/png')
    expect(garden.headers['x-content-type-options']).toBe('nosniff')
    expect(garden.body).toContain('IHDR')
    const kitchen = await read(hub, icon('kitchen', all['kitchen']))
    const unknown = await read(hub, icon('cellar'))
    expect(kitchen.status).toBe(404)
    expect([kitchen.status, kitchen.body]).toEqual([unknown.status, unknown.body])
    // the owner's device reads kitchen's
    expect((await rawRequest(hub.port, { target: icon('kitchen', all['kitchen']), headers: as(owner, LOGIN) })).status).toBe(200)
  })

  it('sends the picture with its own caching and sandbox policy, while the list and a missing picture stay no-store under the page\'s', async () => {
    const all = projectIconRevisions(hub.db, undefined)
    const heads = (response: { status: number; headers: Record<string, string | string[] | undefined> }) =>
      [response.status, response.headers['cache-control'], response.headers['content-security-policy']]
    for (const [who, project] of [['guest', 'garden'], ['owner', 'kitchen']] as const) {
      const headers = who === 'guest' ? as(lab, FRIEND) : as(owner, LOGIN)
      const send = (target: string) => rawRequest(hub.port, { target, headers })
      expect([who, ...heads(await send(icon(project, all[project])))]).toEqual([who, 200, 'private, max-age=31536000, immutable', PICTURE_POLICY])
      expect([who, ...heads(await send(icon(project, 'old')))]).toEqual([who, 200, 'no-cache', PICTURE_POLICY])
      expect([who, ...heads(await send('/api/projects/icons'))]).toEqual([who, 200, 'no-store', PAGE_POLICY])
      expect([who, ...heads(await send(icon('cellar')))]).toEqual([who, 404, 'no-store', PAGE_POLICY])
    }
  })

  it('refuses the guest and the owner\'s device the picture\'s source and every change, writing nothing', async () => {
    const before = projectIconRevisions(hub.db, undefined)
    for (const who of ['guest', 'owner'] as const) {
      expect((await read(hub, '/api/projects/icons/detail', who)).status, who).toBe(403)
      const writes: Array<[string, unknown]> = [
        ['/api/projects/icon', { project: 'garden', png: png(48).toString('base64') }],
        ['/api/projects/icon/letters', { project: 'garden' }],
        ['/api/projects/icon/find-again', { project: 'garden' }],
      ]
      for (const [target, body] of writes) expect([target, who, await post(hub, target, body, who)]).toEqual([target, who, { status: 403, body: 'Forbidden' }])
    }
    expect(projectIconRevisions(hub.db, undefined)).toEqual(before)
  })
})

// A route's own headers at the gate: its Cache-Control stays, and its Content-Security-Policy stays only
// when it carries a bare `sandbox`; any other policy gives way to the page's, as before.
describe('a route\'s own headers at the gate', () => {
  let hub: Hub
  const POLICIES: Record<string, string> = {
    loose: "default-src *",
    scripts: "default-src 'none'; sandbox allow-scripts",
    sandboxed: "default-src 'none'; sandbox",
  }
  const stub = () => {
    const app = new Hono()
    app.get('/api/items', (c) => {
      const policy = POLICIES[c.req.query('policy') ?? '']
      if (policy) c.header('Content-Security-Policy', policy)
      if (c.req.query('cache') === 'own') c.header('Cache-Control', 'private, max-age=60')
      return c.text('ok')
    })
    return app
  }
  beforeAll(async () => {
    hub = await startHub(() => {}, () => ({ app: stub(), scoped: stub }))
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  it('keeps a sandbox policy and an own Cache-Control, and replaces any other policy, for another Mac and a guest', async () => {
    for (const who of ['guest', 'owner'] as const) {
      const headers = who === 'guest' ? as(lab, FRIEND) : as(owner, LOGIN)
      const heads = async (target: string) => {
        const response = await rawRequest(hub.port, { target, headers })
        return [who, target, response.status, response.headers['cache-control'], response.headers['content-security-policy']]
      }
      expect(await heads('/api/items')).toEqual([who, '/api/items', 200, 'no-store', PAGE_POLICY])
      expect(await heads('/api/items?policy=loose')).toEqual([who, '/api/items?policy=loose', 200, 'no-store', PAGE_POLICY])
      expect(await heads('/api/items?policy=scripts')).toEqual([who, '/api/items?policy=scripts', 200, 'no-store', PAGE_POLICY])
      expect(await heads('/api/items?policy=sandboxed&cache=own'))
        .toEqual([who, '/api/items?policy=sandboxed&cache=own', 200, 'private, max-age=60', POLICIES['sandboxed']])
    }
  })
})

describe('the store\'s scoped reads', () => {
  it('never return a reserved `@` project, even one a scope names', () => {
    const dir = scratchDir('remote-guest-scope-')
    const db = openDb(join(dir, 'inbox.db'))
    try {
      insertItem(db, { project: '@sessions', ...AGENT, kind: 'question', title: 'launch ask' })
      upsertBoard(db, { project: '@mesh', ...AGENT, title: 'mesh plan', rows: [{ label: 'r', status: 'blocked' }] })
      expect(listItems(db, { projects: ['@sessions'] })).toEqual([])
      expect(listOpenAsks(db, ['@sessions'])).toEqual([])
      expect(listBoards(db, { projects: ['@mesh'] })).toEqual([])
      expect(listItems(db)).toHaveLength(1)
    } finally {
      db.close()
    }
  })
})

// Slice 3: what a guest may do in a shared project, each checked against the thing's project in the
// write's own transaction. Anything it may not reach answers exactly as an unknown id does.
describe('a guest\'s answers', () => {
  let hub: Hub
  const ids: Record<string, string> = {}
  const rowOf = (project: string, title: string) => {
    const board = getBoard(hub.db, project, title)!
    return { board, row: board.rows.find((row) => row.status === 'blocked')! }
  }
  const unknownId = randomUUID()

  beforeAll(async () => {
    hub = await startHub((db) => {
      for (const project of ['garden', 'kitchen']) {
        ids[`${project} question`] = insertItem(db, { project, ...AGENT, kind: 'question', title: `${project} question` })
        ids[`${project} hand-off`] = insertItem(db, { project, ...AGENT, kind: 'done', title: `${project} hand-off`, next_step: 'Review it' })
        ids[`${project} note`] = insertItem(db, { project, ...AGENT, kind: 'note', title: `${project} note` })
        upsertBoard(db, { project, ...AGENT, title: `${project} plan`, rows: [{ label: `${project} row`, status: 'blocked' }] })
        upsertActivity(db, { session: `${project}-session`, project, ...AGENT, doing: 'work', receives_messages: true })
      }
      upsertBoard(db, { project: 'garden', ...AGENT, title: 'garden second plan', rows: [{ label: 'garden second row', status: 'blocked' }] })
      ids['launch ask'] = insertItem(db, { project: '@sessions', ...AGENT, kind: 'question', title: 'launch ask' })
    })
  })
  afterAll(async () => {
    await hub.entry.close()
    hub.db.close()
  })

  const reply = (id: string, extra: Record<string, unknown> = {}) => post(hub, `/api/items/${id}/reply`, { text: 'Use the blue one', ...extra })

  it('answers an ask in garden, and answers a kitchen or `@` one exactly as an unknown id, writing nothing', async () => {
    const unknown = await reply(unknownId)
    expect(unknown.status).toBe(200)
    for (const id of [ids['kitchen question']!, ids['launch ask']!]) {
      expect(await reply(id)).toEqual(unknown)
      expect(getItem(hub.db, id)!.reply).toBeNull()
    }
    const intent = { intent_client_id: 'lab-page', intent_sequence: 1, intent_action_id: 'a1' }
    const unknownIntent = await reply(unknownId, intent)
    expect(await reply(ids['kitchen question']!, intent)).toEqual(unknownIntent)
    expect(getItem(hub.db, ids['kitchen question']!)!.reply).toBeNull()

    const answered = await reply(ids['garden question']!)
    expect(JSON.parse(answered.body)).toMatchObject({ ok: true, wrote: true })
    expect(getItem(hub.db, ids['garden question']!)).toMatchObject({ reply: 'Use the blue one', reply_source: 'inbox', reply_by: expect.stringMatching(/^p_[0-9a-f]{16}$/) })
    // the owner's own device answers as no one in particular
    const viaOwner = await post(hub, `/api/items/${ids['garden question']}/reply`, { text: 'Use the red one' }, 'owner')
    expect(JSON.parse(viaOwner.body)).toMatchObject({ ok: true, wrote: true })
    expect(getItem(hub.db, ids['garden question']!)).toMatchObject({ reply: 'Use the red one', reply_by: null })
  })

  it('notes a garden card; kitchen\'s and `@` cards answer as unknown ids', async () => {
    const body = { text: 'Seen' }
    const unknown = await post(hub, `/api/items/${unknownId}/annotate`, body)
    expect(await post(hub, `/api/items/${ids['kitchen note']}/annotate`, body)).toEqual(unknown)
    expect(await post(hub, `/api/items/${ids['launch ask']}/annotate`, body)).toEqual(unknown)
    expect(JSON.parse((await post(hub, `/api/items/${ids['garden note']}/annotate`, body)).body)).toEqual({ ok: true })
    expect(getItem(hub.db, ids['kitchen note']!)!.annotation).toBeNull()
    expect(getItem(hub.db, ids['garden note']!)!.annotation).toBe('Seen')
  })

  // the owner's decision (2026-12-06): Acknowledge closes an item, like Resolve, so only the owner does it
  it('never acknowledges a hand-off, even in garden', async () => {
    const response = await post(hub, `/api/items/${ids['garden hand-off']}/acknowledge`, {})
    expect([response.status, response.body]).toEqual([403, 'Forbidden'])
    expect(getItem(hub.db, ids['garden hand-off']!)!.status).toBe('open')
  })

  it('never clears an "I\'ve done my part", not even its own', async () => {
    const { board, row } = rowOf('garden', 'garden second plan')
    const marked = await post(hub, `/api/boards/${board.id}/rows/${row.id}/handled`, { expected_revision: row.revision, expected_board_version: board.revision }, 'owner')
    expect(JSON.parse(marked.body)).toEqual({ ok: true })
    const now = getBoard(hub.db, 'garden', 'garden second plan')!
    const after = now.rows[0]!
    const cleared = await post(hub, `/api/boards/${now.id}/rows/${after.id}/handled`, { handled: false, expected_revision: after.revision, expected_board_version: now.revision })
    expect(JSON.parse(cleared.body)).toEqual({ ok: false })
    expect(getBoard(hub.db, 'garden', 'garden second plan')!.rows[0]).toEqual(after)
    // the owner still can
    const undone = await post(hub, `/api/boards/${now.id}/rows/${after.id}/handled`, { handled: false, expected_revision: after.revision, expected_board_version: now.revision }, 'owner')
    expect(JSON.parse(undone.body)).toEqual({ ok: true })
  })

  it('answers a blocked row and marks "I\'ve done my part" only in garden, and only on the plan the path names', async () => {
    for (const action of ['annotate', 'handled']) {
      const garden = rowOf('garden', 'garden plan')
      const kitchen = rowOf('kitchen', 'kitchen plan')
      const second = rowOf('garden', 'garden second plan')
      const body = (pins: { board: { revision: number }; row: { revision: number } }) =>
        ({ ...(action === 'annotate' ? { text: 'Done on my side' } : {}), expected_revision: pins.row.revision, expected_board_version: pins.board.revision })
      const unknown = await post(hub, `/api/boards/${garden.board.id}/rows/${unknownId}/${action}`, body(garden))
      expect(unknown.status).toBe(200)
      // a kitchen row, through its own plan or a garden one; a garden row through kitchen's plan or another garden plan
      expect(await post(hub, `/api/boards/${kitchen.board.id}/rows/${kitchen.row.id}/${action}`, body(kitchen))).toEqual(unknown)
      expect(await post(hub, `/api/boards/${garden.board.id}/rows/${kitchen.row.id}/${action}`, body(kitchen))).toEqual(unknown)
      expect(await post(hub, `/api/boards/${kitchen.board.id}/rows/${garden.row.id}/${action}`, body(garden))).toEqual(unknown)
      expect(await post(hub, `/api/boards/${second.board.id}/rows/${garden.row.id}/${action}`, body(garden))).toEqual(unknown)
      expect(rowOf('kitchen', 'kitchen plan').row).toEqual(kitchen.row)
      expect(rowOf('garden', 'garden plan').row).toEqual(garden.row)

      expect(JSON.parse((await post(hub, `/api/boards/${garden.board.id}/rows/${garden.row.id}/${action}`, body(garden))).body)).toEqual({ ok: true })
    }
    const done = rowOf('garden', 'garden plan').row
    expect([done.annotation, done.handled_at !== null]).toEqual(['Done on my side', true])
    // the owner's own Macs still act on any row through any plan id, as before
    const kitchen = rowOf('kitchen', 'kitchen plan')
    const owners = await post(hub, `/api/boards/x/rows/${kitchen.row.id}/handled`, { expected_revision: kitchen.row.revision, expected_board_version: kitchen.board.revision }, 'owner')
    expect(JSON.parse(owners.body)).toEqual({ ok: true })
  })

  it('refuses an item that moved out of garden after the guest saw it, as an unknown id', async () => {
    const id = insertItem(hub.db, { project: 'garden', ...AGENT, kind: 'question', title: 'garden moving question' })
    const seen = (await read(hub, '/api/items')).body
    expect(seen).toContain('garden moving question')
    hub.db.prepare(`UPDATE items SET project = 'kitchen' WHERE id = ?`).run(id)
    expect(await reply(id)).toEqual(await reply(unknownId))
    expect(getItem(hub.db, id)!.reply).toBeNull()
    expect((await read(hub, '/api/items')).body).not.toContain('garden moving question')
  })

  it('refuses every action the design keeps from guests, writing nothing, and every message to a session', async () => {
    const question = ids['garden question']!
    const { board, row } = rowOf('garden', 'garden second plan')
    const pins = { expected_revision: row.revision, expected_board_version: board.revision }
    const refused: Array<[string, unknown]> = [
      [`/api/items/${question}/resolve`, {}], [`/api/items/${question}/dismiss`, {}],
      [`/api/items/${question}/snooze`, { until: '2026-12-31T00:00:00.000Z' }], [`/api/items/${question}/stop-waiting`, { until: null }],
      [`/api/items/${question}/later`, { pinned: true }], [`/api/items/${ids['garden hand-off']}/acknowledge`, {}],
      [`/api/boards/${board.id}/rows/${row.id}/snooze`, { until: '2026-12-31T00:00:00.000Z', ...pins }],
      [`/api/boards/${board.id}/rows/${row.id}/stop-waiting`, { until: null, ...pins }],
      [`/api/boards/${board.id}/rows/${row.id}/later`, { pinned: true, ...pins }],
      [`/api/boards/${board.id}/archive`, { expected_version: board.revision }],
      ['/api/projects/close', { project: 'garden' }],
      ['/api/sessions/garden-session/messages', { id: randomUUID(), text: 'Please stop' }],
      [`/api/messages/${randomUUID()}/withdraw`, { revision: 1 }],
    ]
    const before = { item: getItem(hub.db, question), row: rowOf('garden', 'garden second plan').row }
    for (const [target, body] of refused) {
      const response = await post(hub, target, body)
      expect([response.status, response.body], target).toEqual([403, 'Forbidden'])
    }
    expect(getItem(hub.db, question)).toEqual(before.item)
    expect(rowOf('garden', 'garden second plan').row).toEqual(before.row)
    expect(getBoard(hub.db, 'garden', 'garden second plan')).toBeDefined()
    expect((await read(hub, '/api/projects/closed', 'owner')).json).toEqual([])
    expect(((await read(hub, '/api/messages', 'owner')).json as { open: unknown[] }).open).toEqual([])
  })
})

// #701 slice 5: every answer a guest gets names its scope in a short tag, so the guest's page and
// app see an owner's change (Change projects) on the very next request and read /api/version again
describe('the scope tag on a guest\'s answers', () => {
  it('tags every answer of a scoped viewer with its list, a different tag per list, and never the owner\'s', async () => {
    const dir = scratchDir('remote-guest-tag-')
    const db = openDb(join(dir, 'inbox.db'))
    const tagOf = async (scope: string[] | undefined, path: string, init?: RequestInit) =>
      (await createViewer(db, { ...viewerOpts(dir), ...(scope ? { scope } : {}) }).request(path, init)).headers.get('x-agent-inbox-scope')
    const garden = await tagOf(['garden'], '/api/items')
    expect(garden).toMatch(/^[0-9a-f]{8}$/)
    expect(await tagOf(['garden'], '/api/version')).toBe(garden)
    expect(await tagOf(['garden'], '/api/items/nothing/reply', { method: 'POST', body: '{"text":"x"}', headers: { 'content-type': 'application/json' } })).toBe(garden)
    expect(await tagOf(['garden', 'kitchen'], '/api/items')).not.toBe(garden)
    expect(await tagOf([], '/api/items')).toMatch(/^[0-9a-f]{8}$/)
    expect(await tagOf(undefined, '/api/items')).toBeNull()
    db.close()
  })

  // PR 4 final review, F1: the tag covers what the guest's page reads from /api/version, so a switch flip or a
  // rename makes the page and main read it again, as a change of projects does
  it('changes the tag when the owner turns the guest\'s agents on or renames anyone the guest\'s page names', async () => {
    const dir = scratchDir('remote-guest-tag-who-')
    const db = openDb(join(dir, 'inbox.db'))
    const friend = { login: FRIEND, name: null as string | null, projects: ['garden'], agents: [] as string[] }
    const other = upsertPerson(db, 'other@example.com', 'Robin')
    insertItem(db, { project: 'garden', ...AGENT, stream: `${other}/main`, person: other, kind: 'question', title: 'Which hose?' })
    const viewer = createViewer(db, { ...viewerOpts(dir), scope: ['garden'], guestOf: () => ({ ...friend }) })
    const tag = async () => (await viewer.request('/api/items')).headers.get('x-agent-inbox-scope')
    const scopeOf = async () => ((await (await viewer.request('/api/version')).json()) as { scope: unknown }).scope
    const seen = new Set<string | null>()
    const first = await tag()
    expect(first).toMatch(/^[0-9a-f]{8}$/)
    expect(await tag(), 'nothing changed, the same tag').toBe(first)
    seen.add(first)
    const changed = async (what: string) => {
      const next = await tag()
      expect(next, what).toMatch(/^[0-9a-f]{8}$/)
      expect(seen.has(next), what).toBe(false)
      seen.add(next)
    }
    friend.agents = ['garden']
    await changed('the switch turned on')
    expect(await scopeOf()).toMatchObject({ agents: ['garden'] })
    friend.name = 'Friend'
    upsertPerson(db, FRIEND, 'Friend')
    await changed('the guest named')
    setOwnerName(db, 'Sam')
    await changed('the owner named')
    upsertPerson(db, 'other@example.com', 'Robin B')
    await changed('another person in garden renamed')
    expect(await scopeOf()).toMatchObject({ names: { owner: 'Sam', [other]: 'Robin B' } })
    // a person the guest's page never names changes nothing it reads
    const before = await tag()
    upsertPerson(db, 'stranger@example.com', 'Lee')
    expect(await tag()).toBe(before)
    db.close()
  })

  it('gives every guest list the same boot mark, so the owner changing a list is not read as a restart', async () => {
    const dir = scratchDir('remote-guest-boot-')
    const db = openDb(join(dir, 'inbox.db'))
    const bootOf = async (scope: string[]) =>
      (await createViewer(db, { ...viewerOpts(dir), scope }).request('/api/items')).headers.get('x-inbox-boot')
    const garden = await bootOf(['garden'])
    expect(garden).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await bootOf(['garden', 'kitchen'])).toBe(garden)
    expect(await bootOf([])).toBe(garden)
    db.close()
  })
})

// #755: the hub keeps a guest's scope until a write that can change it, instead of reading the people
// and every person in the guest's projects again on each of the guest's requests
describe('the guest\'s scope, kept between requests', () => {
  const scopeQueries = (db: Database.Database) => {
    const prepare = vi.spyOn(db, 'prepare')
    return () => prepare.mock.calls.filter(([sql]) => /\bpeople\b/.test(sql)).length
  }

  it('reads it once, then answers an identical request without a query of its own', async () => {
    const dir = scratchDir('remote-guest-scope-kept-')
    const db = openDb(join(dir, 'inbox.db'))
    const friend = { login: FRIEND, name: 'Friend', projects: ['garden'], agents: [] as string[] }
    const viewer = createViewer(db, { ...viewerOpts(dir), scope: ['garden'], guestOf: () => friend })
    const counted = scopeQueries(db)
    const first = await viewer.request('/api/version')
    expect(counted()).toBeGreaterThan(0)
    const before = counted()
    const second = await viewer.request('/api/version')
    expect(counted() - before, 'no scope query for the same guest and an unchanged hub').toBe(0)
    expect(second.headers.get('x-agent-inbox-scope')).toBe(first.headers.get('x-agent-inbox-scope'))
    expect(await second.json()).toEqual(await first.json())
    vi.restoreAllMocks()
    db.close()
  })

  it('gives the new scope on the next request after each kind of change', async () => {
    const dir = scratchDir('remote-guest-scope-moved-')
    const db = openDb(join(dir, 'inbox.db'))
    let friend = { login: FRIEND, name: 'Friend' as string | null, projects: ['garden'], agents: [] as string[] }
    const other = upsertPerson(db, 'other@example.com', 'Robin')
    insertItem(db, { project: 'garden', ...AGENT, stream: `${other}/main`, person: other, kind: 'question', title: 'Which hose?' })
    const viewerOf = (projects: string[]) => createViewer(db, { ...viewerOpts(dir), scope: projects, guestOf: () => friend })
    let viewer = viewerOf(['garden'])
    const scopeOf = async () => ((await (await viewer.request('/api/version')).json()) as { scope: { person: string; agents: string[]; names: Record<string, string> } }).scope
    upsertPerson(db, FRIEND, 'Friend')
    setOwnerName(db, 'Sam')
    const first = await scopeOf()
    expect(first).toMatchObject({ agents: [], names: { owner: 'Sam', [first.person]: 'Friend', [other]: 'Robin' } })
    // warm: the next one is kept
    const counted = scopeQueries(db)
    await scopeOf()
    expect(counted()).toBe(0)

    // the owner lets the guest's agents work in garden
    friend = { ...friend, agents: ['garden'] }
    expect((await scopeOf()).agents).toEqual(['garden'])
    // the owner renames the guest (remote.json, then syncPeople)
    friend = { ...friend, name: 'Friend B' }
    upsertPerson(db, FRIEND, 'Friend B')
    expect((await scopeOf()).names[first.person]).toBe('Friend B')
    // the owner renames themself
    setOwnerName(db, 'Sam B')
    expect((await scopeOf()).names['owner']).toBe('Sam B')
    // another person in garden is renamed
    upsertPerson(db, 'other@example.com', 'Robin B')
    expect((await scopeOf()).names[other]).toBe('Robin B')
    // a new person's first card in garden
    const newcomer = upsertPerson(db, 'newcomer@example.com', 'Lee')
    expect((await scopeOf()).names[newcomer], 'not in garden yet').toBeUndefined()
    insertItem(db, { project: 'garden', ...AGENT, stream: `${newcomer}/main`, person: newcomer, kind: 'note', title: 'Seeds in' })
    expect((await scopeOf()).names[newcomer]).toBe('Lee')
    // the owner shares kitchen too, where a third person works: the guest's new list is a new viewer
    const cook = upsertPerson(db, 'cook@example.com', 'Kai')
    insertItem(db, { project: 'kitchen', ...AGENT, stream: `${cook}/main`, person: cook, kind: 'note', title: 'Soup' })
    friend = { ...friend, projects: ['garden', 'kitchen'] }
    viewer = viewerOf(['garden', 'kitchen'])
    expect((await scopeOf()).names[cook]).toBe('Kai')
    // ...and stops sharing it
    friend = { ...friend, projects: ['garden'] }
    viewer = viewerOf(['garden'])
    expect((await scopeOf()).names[cook]).toBeUndefined()
    // the guest is removed, then paired again with no name and its agents off
    friend = { login: FRIEND, name: null, projects: ['garden'], agents: [] }
    upsertPerson(db, FRIEND, null)
    expect(await scopeOf()).toMatchObject({ person: first.person, agents: [] })
    vi.restoreAllMocks()
    db.close()
  })
})
