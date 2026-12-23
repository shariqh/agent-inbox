import { describe, expect, it, vi } from 'vitest'
import allChannelModule from '../electron/all-channel.cjs'
import { allRoutes } from '../src/all-routes.js'
import { archiveBoard, closeProject, closedProjects, createLaunch, fileLaunchAsk, getItem, listBoards, upsertActivity } from '../src/store.js'
import type { NewLaunch } from '../src/store.js'
import { ALL_GATE, HUB, allApp, ask, fakeChannel, freshDb, gated, plan, viewerOf } from './all-fixtures.js'

type Rec = Record<string, any>

const { ALL_ROUTES } = allChannelModule

function macs() {
  return { laptopDb: freshDb('all-laptop-'), hubDb: freshDb('all-hub-') }
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const settle = async (rounds = 5) => {
  for (let n = 0; n < rounds; n += 1) await flush()
}
// a write the page makes: with the gate secret, a JSON body and the loopback Origin
function post(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, path: string, body?: unknown): Promise<Response> {
  return Promise.resolve(app.request(path, {
    method: 'POST',
    headers: { 'x-agent-inbox-shared': ALL_GATE, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }))
}
const answer = async (response: Response | Promise<Response>): Promise<{ status: number; body: Rec }> => {
  const settled = await response
  return { status: settled.status, body: await settled.json() }
}
const rowOf = (db: Parameters<typeof listBoards>[0], board: string) => {
  const found = listBoards(db).find((entry) => entry.id === board)!
  return { board: found, row: found.rows[0]! }
}
const MESSAGE_ID = '0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d'
const live = (db: Parameters<typeof upsertActivity>[0], session: string) => upsertActivity(db, {
  session, project: 'garden', stream: 'main', agent: 'planter', doing: 'digging', receives_messages: true,
})
type App = Parameters<typeof gated>[0]
// studio's question as the page's next items read shows it
const studioCard = (app: App, id: string) => async (): Promise<Rec | undefined> => {
  const items = (await (await gated(app, '/api/all/items')).json())['needsYou'][0].items as Rec[]
  return items.find((item) => item['id'] === `${HUB}_${id}`)
}
// studio's plan as the page's plans reader reads it: the tags list, then the plan by id
async function studioPlan(app: App, board: string): Promise<Rec> {
  const tags = (await (await gated(app, '/api/all/boards/tags')).json())['plans'] as Rec[]
  expect(tags.map((entry) => entry['id'])).toContain(`${HUB}_${board}`)
  const read = await (await gated(app, `/api/all/boards/plans?ids=${HUB}_${board}`)).json()
  return read['plans'][0]['plan']
}
// the status a write answers with within a few turns of the event loop, or null while it still waits
async function quick(response: Promise<Response>): Promise<number | null> {
  let status: number | null = null
  void response.then((done) => { status = done.status })
  await settle(20)
  return status
}

describe('/api/all writes: each goes to the Mac that holds its record', () => {
  it('registers exactly the table\'s writes, each behind the gate secret', async () => {
    const { laptopDb, hubDb } = macs()
    const { app, channel } = allApp(laptopDb, hubDb)
    const posts = app.routes.filter((route) => route.method === 'POST' && route.path.startsWith('/api/all/')).map((route) => `POST /api/${route.path.slice('/api/all/'.length)}`)
    expect(posts.sort()).toEqual(ALL_ROUTES.filter((route) => route.method === 'POST').map((route) => route.key).sort())
    const item = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    for (const path of [`/api/all/items/${HUB}_${item}/resolve`, '/api/all/projects/close']) {
      const refused = await app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'garden' }) })
      expect(refused.status, path).toBe(403)
      expect(await refused.json()).toEqual({ ok: false, reason: 'forbidden' })
    }
    expect(channel.acts).toEqual([])
    expect(getItem(hubDb, item)?.status).toBe('open')
    expect(closedProjects(laptopDb)).toEqual([])
  })

  it('sends a prefixed id to the hub with the prefix stripped', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const mine = ask(laptopDb, { project: 'garden', title: 'Laptop asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    expect(await answer(post(app, `/api/all/items/${HUB}_${theirs}/reply`, { text: 'Yes, dig' }))).toMatchObject({ status: 200, body: { ok: true, wrote: true } })
    expect(channel.acts).toEqual([{ route: 'POST /api/items/:id/reply', params: { id: theirs }, body: JSON.stringify({ text: 'Yes, dig' }) }])
    expect(getItem(hubDb, theirs)?.reply).toBe('Yes, dig')
    expect(getItem(laptopDb, mine)?.reply).toBeNull()
    expect(getItem(laptopDb, theirs)).toBeNull()

    // a row names its plan and itself: both lose the prefix
    const board = plan(hubDb, { project: 'garden', title: 'Beds', rows: ['Dig'] })
    const { board: before, row } = rowOf(hubDb, board)
    const handled = await answer(post(app, `/api/all/boards/${HUB}_${board}/rows/${HUB}_${row.id}/handled`, { expected_revision: row.revision, expected_board_version: before.revision }))
    expect(handled).toEqual({ status: 200, body: { ok: true } })
    expect(channel.acts.at(-1)).toMatchObject({ route: 'POST /api/boards/:id/rows/:rowId/handled', params: { id: board, rowId: row.id } })
    expect(rowOf(hubDb, board).row.handled_at).not.toBeNull()
  })

  it('never sends an unprefixed id to the hub', async () => {
    const { laptopDb, hubDb } = macs()
    const mine = ask(laptopDb, { project: 'garden', title: 'Laptop asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    expect(await answer(post(app, `/api/all/items/${mine}/resolve`))).toEqual({ status: 200, body: { ok: true } })
    expect(channel.acts).toEqual([])
    expect(getItem(laptopDb, mine)?.status).toBe('resolved')
    // the laptop route's own refusal comes back as it is
    const refused = await answer(post(app, `/api/all/items/${mine}/later`, {}))
    expect(refused).toEqual({ status: 400, body: { ok: false, error: 'pinned must be a boolean' } })
    expect(channel.acts).toEqual([])
  })

  it('refuses mixed prefixes', async () => {
    const { laptopDb, hubDb } = macs()
    const mine = plan(laptopDb, { project: 'garden', title: 'Beds', rows: ['Dig'] })
    const theirs = plan(hubDb, { project: 'garden', title: 'Beds', rows: ['Dig'] })
    const { app, channel } = allApp(laptopDb, hubDb)
    const laptopRow = rowOf(laptopDb, mine)
    const hubRow = rowOf(hubDb, theirs)
    const versions = { expected_revision: hubRow.row.revision, expected_board_version: hubRow.board.revision }
    for (const path of [
      `/api/all/boards/${mine}/rows/${HUB}_${hubRow.row.id}/handled`,
      `/api/all/boards/${HUB}_${theirs}/rows/${laptopRow.row.id}/handled`,
      `/api/all/boards/${HUB}_${theirs}/rows/ffffffff_${hubRow.row.id}/handled`,
    ]) {
      expect(await answer(post(app, path, versions)), path).toEqual({ status: 400, body: { ok: false, reason: 'mixed_macs' } })
    }
    expect(channel.acts).toEqual([])
    expect(rowOf(laptopDb, mine).row.handled_at).toBeNull()
    expect(rowOf(hubDb, theirs).row.handled_at).toBeNull()
  })

  it('refuses a prefix of a Mac it does not know', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    expect(await answer(post(app, `/api/all/items/ffffffff_${theirs}/resolve`))).toEqual({ status: 400, body: { ok: false, reason: 'not_found' } })
    expect(channel.acts).toEqual([])
    expect(getItem(hubDb, theirs)?.status).toBe('open')
  })

  it('says studio can\'t be reached without sending', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    const path = `/api/all/items/${HUB}_${theirs}/resolve`
    const cases: Array<[Parameters<typeof channel.set>[0], string]> = [
      [{ state: 'offline', since: new Date().toISOString() }, 'offline'],
      [{ state: 'checking' }, 'checking'],
      [{ state: 'needs_update', version: '2.25.1', reason: 'needs_update' }, 'needs_update'],
      [{ state: 'refused', reason: 'refused' }, 'refused'],
      [{ state: 'online', version: '3.11.1', reason: 'guest' }, 'guest'],
      [{ reason: 'not_ready' }, 'not_ready'],
    ]
    for (const [change, reason] of cases) {
      channel.set(change)
      const refused = await post(app, path)
      expect(refused.headers.get('cache-control'), reason).toBe('no-store')
      expect(await answer(refused), reason).toEqual({ status: 503, body: { ok: false, reason } })
    }
    expect(channel.acts).toEqual([])
    expect(getItem(hubDb, theirs)?.status).toBe('open')
  })

  it('says busy when the channel\'s writes are full, and never sends it again', async () => {
    const { laptopDb, hubDb } = macs()
    const ids = [1, 2, 3, 4, 5].map((n) => ask(hubDb, { project: 'garden', title: `Studio asks ${n}` }))
    const { app, channel } = allApp(laptopDb, hubDb)
    const release = channel.hangWrites()
    const held = ids.slice(0, 4).map((id) => post(app, `/api/all/items/${HUB}_${id}/resolve`))
    await settle()
    expect(await answer(post(app, `/api/all/items/${HUB}_${ids[4]}/resolve`))).toEqual({ status: 503, body: { ok: false, reason: 'busy' } })
    release()
    for (const done of await Promise.all(held)) expect(done.status).toBe(200)
    await settle()
    expect(channel.acts.filter((request) => request.params['id'] === ids[4])).toHaveLength(1)
    expect(getItem(hubDb, ids[4]!)?.status).toBe('open')
    expect(ids.slice(0, 4).map((id) => getItem(hubDb, id)?.status)).toEqual(['resolved', 'resolved', 'resolved', 'resolved'])
  })

  it('says not sent when the hub may have it', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    channel.failWrites('not_sent')
    expect(await answer(post(app, `/api/all/items/${HUB}_${theirs}/resolve`))).toEqual({ status: 502, body: { ok: false, reason: 'not_sent' } })
    // the hub wrote it, but its answer was lost: the same words, sent once
    channel.failWrites('not_sent', { sent: true })
    expect(await answer(post(app, `/api/all/items/${HUB}_${theirs}/resolve`))).toEqual({ status: 502, body: { ok: false, reason: 'not_sent' } })
    expect(getItem(hubDb, theirs)?.status).toBe('resolved')
    channel.failWrites('unreadable', { sent: true })
    expect(await answer(post(app, `/api/all/items/${HUB}_${theirs}/resolve`))).toEqual({ status: 502, body: { ok: false, reason: 'unreadable' } })
    expect(channel.acts).toHaveLength(3)
  })

  it('answers a hub write once the copy the page reads next holds it', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    const card = studioCard(app, theirs)
    expect((await card())?.['reply']).toBeNull()
    await settle()
    expect((await post(app, `/api/all/items/${HUB}_${theirs}/reply`, { text: 'Yes, dig' })).status).toBe(200)
    const reads = channel.reads.length
    const release = channel.hang()
    // answered from the copy at once, with only its background refresh started
    expect((await card())?.['reply']).toBe('Yes, dig')
    expect(channel.reads.length).toBe(reads + 1)
    release()
  })

  it('answers a row write once the tags and the plan the page reads next hold it', async () => {
    for (const action of ['annotate', 'handled'] as const) {
      const { laptopDb, hubDb } = macs()
      const board = plan(hubDb, { project: 'garden', title: 'Beds', rows: ['Dig'] })
      const { app, channel } = allApp(laptopDb, hubDb)
      const before = (await studioPlan(app, board)).rows[0]
      expect(before['annotation'] ?? null, action).toBeNull()
      expect(before['handled_at'] ?? null, action).toBeNull()
      await settle()
      const versions = rowOf(hubDb, board)
      const path = `/api/all/boards/${HUB}_${board}/rows/${HUB}_${versions.row.id}/${action}`
      const sent = { expected_revision: versions.row.revision, expected_board_version: versions.board.revision, ...(action === 'annotate' ? { text: 'Hold' } : {}) }
      expect(await answer(post(app, path, sent)), action).toEqual({ status: 200, body: { ok: true } })
      const reads = channel.reads.length
      const release = channel.hang()
      const after = (await studioPlan(app, board)).rows[0]
      if (action === 'annotate') expect(after['annotation']).toBe('Hold')
      else expect(after['handled_at']).not.toBeNull()
      // the plan is held at the new tags' tag: no plans read, only the tags list's background refresh
      expect(channel.reads.slice(reads), action).toEqual(['GET /api/boards/tags'])
      release()
    }
  })

  it('answers an unarchive once the page\'s next plans read finds the plan, archived before All read it', async () => {
    const { laptopDb, hubDb } = macs()
    const paths = plan(hubDb, { project: 'garden', title: 'Paths', rows: ['Edge'] })
    const beds = plan(hubDb, { project: 'garden', title: 'Beds', rows: ['Dig'] })
    const revision = rowOf(hubDb, beds).board.revision
    expect(archiveBoard(hubDb, beds, revision)).toBe(true)
    const { app, channel } = allApp(laptopDb, hubDb)
    expect((await studioPlan(app, paths))['title']).toBe('Paths')
    expect((await gated(app, '/api/all/boards/archived/summary')).status).toBe(200)
    await settle()
    expect(await answer(post(app, `/api/all/boards/${HUB}_${beds}/unarchive`, { expected_version: revision + 1 }))).toEqual({ status: 200, body: { ok: true } })
    const release = channel.hang()
    expect((await studioPlan(app, beds))['title']).toBe('Beds')
    release()
  })

  it('answers a message send once the messages list the page reads next holds it', async () => {
    const { laptopDb, hubDb } = macs()
    live(hubDb, 'studio-session')
    const { app, channel } = allApp(laptopDb, hubDb)
    const listed = async (): Promise<string[]> => {
      const messages = await (await gated(app, '/api/all/messages')).json()
      return [...messages['open'], ...messages['closed']].map((entry: Rec) => entry['id'])
    }
    expect(await listed()).toEqual([])
    await settle()
    expect((await post(app, `/api/all/sessions/${HUB}_studio-session/messages`, { id: MESSAGE_ID, text: 'Water the beds' })).status).toBe(200)
    const release = channel.hang()
    expect(await listed()).toEqual([`${HUB}_${MESSAGE_ID}`])
    release()
  })

  it('answers a message withdraw once the messages list the page reads next shows it withdrawn', async () => {
    const { laptopDb, hubDb } = macs()
    live(hubDb, 'studio-session')
    const { app, channel } = allApp(laptopDb, hubDb)
    const sent = await answer(post(app, `/api/all/sessions/${HUB}_studio-session/messages`, { id: MESSAGE_ID, text: 'Water the beds' }))
    const statuses = async (): Promise<Rec> => {
      const messages = await (await gated(app, '/api/all/messages')).json()
      return Object.fromEntries([...messages['open'], ...messages['closed']].map((entry: Rec) => [entry['id'], entry['status']]))
    }
    expect(Object.values(await statuses())).not.toContain('withdrawn')
    await settle()
    expect((await post(app, `/api/all/messages/${HUB}_${MESSAGE_ID}/withdraw`, { revision: sent.body['message'].revision })).status).toBe(200)
    const release = channel.hang()
    expect(await statuses()).toEqual({ [`${HUB}_${MESSAGE_ID}`]: 'withdrawn' })
    release()
  })

  it('answers an archive once the tags list and the archived summary the page reads next hold it', async () => {
    const { laptopDb, hubDb } = macs()
    const board = plan(hubDb, { project: 'garden', title: 'Beds', rows: ['Dig'] })
    const { app, channel } = allApp(laptopDb, hubDb)
    const tagged = async (): Promise<string[]> => ((await (await gated(app, '/api/all/boards/tags')).json())['plans'] as Rec[]).map((entry) => entry['id'])
    const summarised = async (): Promise<string[]> => ((await (await gated(app, '/api/all/boards/archived/summary')).json())['plans'] as Rec[]).map((entry) => entry['id'])
    expect(await tagged()).toEqual([`${HUB}_${board}`])
    expect(await summarised()).toEqual([])
    await settle()
    expect(await answer(post(app, `/api/all/boards/${HUB}_${board}/archive`, { expected_version: rowOf(hubDb, board).board.revision }))).toEqual({ status: 200, body: { ok: true } })
    const release = channel.hang()
    expect(await tagged()).toEqual([])
    expect(await summarised()).toEqual([`${HUB}_${board}`])
    release()
  })

  it('answers a resolve once the items and the history the page reads next hold it', async () => {
    for (const action of ['resolve', 'dismiss'] as const) {
      const { laptopDb, hubDb } = macs()
      const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
      const { app, channel } = allApp(laptopDb, hubDb)
      const open = async (): Promise<boolean> => {
        const groups = (await (await gated(app, '/api/all/items')).json())['needsYou'] as Rec[]
        return groups.some((group) => (group['items'] as Rec[]).some((item) => item['id'] === `${HUB}_${theirs}`))
      }
      const done = async (): Promise<string[]> => ((await (await gated(app, '/api/all/items/history')).json())['done'] as Rec[]).map((entry) => entry['id'])
      expect(await open(), action).toBe(true)
      expect(await done(), action).toEqual([])
      await settle()
      expect((await post(app, `/api/all/items/${HUB}_${theirs}/${action}`)).status, action).toBe(200)
      const release = channel.hang()
      expect(await open(), action).toBe(false)
      expect(await done(), action).toEqual([`${HUB}_${theirs}`])
      release()
    }
  })

  it('reads studio\'s current row after a row write it refused', async () => {
    const { laptopDb, hubDb } = macs()
    const board = plan(hubDb, { project: 'garden', title: 'Beds', rows: ['Dig'] })
    const { app, channel } = allApp(laptopDb, hubDb)
    expect((await studioPlan(app, board)).rows.map((row: Rec) => row['label'])).toEqual(['Dig'])
    await settle()
    const versions = rowOf(hubDb, board)
    // studio's plan moves on before the write lands
    plan(hubDb, { project: 'garden', title: 'Beds', rows: ['Dig', 'Water'] })
    const path = `/api/all/boards/${HUB}_${board}/rows/${HUB}_${versions.row.id}/annotate`
    const sent = { text: 'Hold', expected_revision: versions.row.revision, expected_board_version: versions.board.revision }
    expect(await answer(post(app, path, sent))).toEqual({ status: 200, body: { ok: false, reason: 'version_mismatch' } })
    const release = channel.hang()
    expect((await studioPlan(app, board)).rows.map((row: Rec) => row['label'])).toEqual(['Dig', 'Water'])
    release()
  })

  it('answers at once when the write was not sent or its answer was lost', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb, { settleMs: 60_000 })
    await studioCard(app, theirs)()
    await settle()
    const release = channel.hang()
    channel.failWrites('not_sent')
    expect(await quick(post(app, `/api/all/items/${HUB}_${theirs}/resolve`))).toBe(502)
    channel.failWrites('unreadable', { sent: true })
    expect(await quick(post(app, `/api/all/items/${HUB}_${theirs}/resolve`))).toBe(502)
    release()
  })

  it('answers a write at the bound while studio\'s read hangs, and the next read catches up', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb, { settleMs: 100 })
    const card = studioCard(app, theirs)
    expect((await card())?.['reply']).toBeNull()
    await settle()
    const release = channel.hang()
    // the bound runs on a fake clock: on a loaded machine a real 100 ms can pass before the first check
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const posting = post(app, `/api/all/items/${HUB}_${theirs}/reply`, { text: 'Yes, dig' })
      expect(await quick(posting)).toBeNull()
      await vi.advanceTimersByTimeAsync(99)
      expect(await quick(posting)).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect((await posting).status).toBe(200)
    } finally {
      vi.useRealTimers()
    }
    expect(getItem(hubDb, theirs)?.reply).toBe('Yes, dig')
    expect((await card())?.['reply']).toBeNull()
    release()
    await settle()
    expect((await card())?.['reply']).toBe('Yes, dig')
  })

  it('reads the hub once more when a refresh sampled it before a write', async () => {
    const { laptopDb, hubDb } = macs()
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    const card = studioCard(app, theirs)
    expect((await card())?.['reply']).toBeNull()
    await settle()
    // a read samples the hub at once, and its answer is held
    const read = channel.read.bind(channel)
    let held: Promise<void> | null = null
    let release = () => {}
    channel.read = async (request) => {
      const result = await read(request)
      if (held) await held
      return result
    }
    held = new Promise<void>((resolve) => { release = resolve })
    expect((await card())?.['reply']).toBeNull()
    await settle()
    const posting = post(app, `/api/all/items/${HUB}_${theirs}/reply`, { text: 'Yes, dig' })
    await settle()
    held = null
    release()
    expect((await posting).status).toBe(200)
    expect((await card())?.['reply']).toBe('Yes, dig')
  })

  it('prefixes the message a send returns', async () => {
    const { laptopDb, hubDb } = macs()
    live(hubDb, 'studio-session')
    const { app, channel } = allApp(laptopDb, hubDb)
    const sent = await answer(post(app, `/api/all/sessions/${HUB}_studio-session/messages`, { id: MESSAGE_ID, text: 'Water the beds' }))
    expect(sent).toMatchObject({ status: 200, body: { ok: true, replayed: false, message: { id: `${HUB}_${MESSAGE_ID}`, session: `${HUB}_studio-session`, mac: HUB, text: 'Water the beds' } } })
    // the page's new message id goes to the hub as the page made it
    expect(JSON.parse(channel.acts[0]!.body)).toEqual({ id: MESSAGE_ID, text: 'Water the beds' })
    expect(channel.acts[0]!.params).toEqual({ session: 'studio-session' })
    const withdrawn = await answer(post(app, `/api/all/messages/${HUB}_${MESSAGE_ID}/withdraw`, { revision: sent.body['message'].revision }))
    expect(withdrawn).toMatchObject({ status: 200, body: { ok: true, message: { id: `${HUB}_${MESSAGE_ID}`, session: `${HUB}_studio-session`, mac: HUB, status: 'withdrawn' } } })
    // a laptop send stays unprefixed and is not the hub's
    live(laptopDb, 'laptop-session')
    const mine = await answer(post(app, '/api/all/sessions/laptop-session/messages', { id: MESSAGE_ID.replace('0a', '1a'), text: 'Water the pots' }))
    expect(mine.body['message']).toMatchObject({ id: MESSAGE_ID.replace('0a', '1a'), session: 'laptop-session' })
    expect(mine.body['message']).not.toHaveProperty('mac')
    expect(channel.acts).toHaveLength(2)
  })

  it('passes the hub\'s own refusal through', async () => {
    const { laptopDb, hubDb } = macs()
    const launch: NewLaunch = {
      id: '11111111-2222-4333-8444-000000000001', host: 'copilot', project: 'garden', stream: 'main', cwd: '/work/garden', mode: 'ask',
      model: 'claude-haiku-4.5', reasoningEffort: 'none', budgetActiveMs: 7_200_000, budgetToolCalls: 500, prompt: 'Dig the beds.', specVersion: 1, driverPid: 4242,
    }
    createLaunch(hubDb, launch)
    const { itemId } = fileLaunchAsk(hubDb, launch.id, {
      project: '@sessions', stream: '', agent: 'copilot', kind: 'question', title: 'Allow?', action_owner: 'approval',
      options: [{ label: 'Allow once' }, { label: 'Deny' }],
    }, [{ optionId: 'allow_once', label: 'Allow once' }, { optionId: 'reject_once', label: 'Deny' }])
    const { app } = allApp(laptopDb, hubDb)
    expect(await answer(post(app, `/api/all/items/${HUB}_${itemId}/reply`, { text: 'Allow once' }))).toEqual({ status: 200, body: { ok: false, reason: 'launch_ask' } })
    expect(getItem(hubDb, itemId)?.reply).toBeNull()
    // and its 400 as well
    expect(await answer(post(app, `/api/all/items/${HUB}_${itemId}/later`, {}))).toEqual({ status: 400, body: { ok: false, error: 'pinned must be a boolean' } })
  })

  it('answers a refused prefixed write on a viewer with no channel, sending nothing', async () => {
    const { laptopDb } = macs()
    const lone = viewerOf(laptopDb)
    allRoutes(lone, { channel: null, gate: ALL_GATE, local: (path, init) => lone.request(path, init) })
    expect(await answer(post(lone, `/api/all/items/${HUB}_x/resolve`))).toEqual({ status: 503, body: { ok: false, reason: 'not_in_process' } })
  })
})

describe('/api/all projects: close and reopen on both Macs or neither', () => {
  // the laptop's viewer with each step recorded: the hub's write, then the laptop's
  function traced(laptopDb: ReturnType<typeof freshDb>, hubDb: ReturnType<typeof freshDb>) {
    const order: string[] = []
    const channel = fakeChannel(viewerOf(hubDb))
    const act = channel.act.bind(channel)
    channel.act = async (request) => {
      order.push(`hub ${request.route}`)
      return act(request)
    }
    const app = viewerOf(laptopDb)
    allRoutes(app, {
      channel, gate: ALL_GATE, local: (path, init) => {
        order.push(`laptop ${init?.method ?? 'GET'} ${path}`)
        return app.request(path, init)
      },
    })
    return { app, channel, order }
  }

  it('closes on both Macs, hub first', async () => {
    const { laptopDb, hubDb } = macs()
    const { app, order } = traced(laptopDb, hubDb)
    expect(await answer(post(app, '/api/all/projects/close', { project: 'garden' }))).toEqual({ status: 200, body: { ok: true } })
    expect(order).toEqual(['hub POST /api/projects/close', 'laptop POST /api/projects/close'])
    expect(closedProjects(hubDb)).toEqual(['garden'])
    expect(closedProjects(laptopDb)).toEqual(['garden'])
    const closed = await (await gated(app, '/api/all/projects/closed')).json()
    expect([...closed].sort()).toEqual([`${HUB}\u001fgarden`, 'garden'])
  })

  it('writes nothing on the laptop when the hub write fails', async () => {
    const { laptopDb, hubDb } = macs()
    const { app, channel, order } = traced(laptopDb, hubDb)
    // the hub's own refusal, as it is
    expect(await answer(post(app, '/api/all/projects/close', { project: '@sessions' }))).toEqual({ status: 200, body: { ok: false, reason: 'reserved_project' } })
    expect(await answer(post(app, '/api/all/projects/close', {}))).toEqual({ status: 400, body: { ok: false, error: 'project required' } })
    channel.failWrites('not_sent')
    expect(await answer(post(app, '/api/all/projects/close', { project: 'garden' }))).toEqual({ status: 502, body: { ok: false, reason: 'not_sent' } })
    channel.failWrites('not_sent', { sent: true })
    expect(await answer(post(app, '/api/all/projects/close', { project: 'kitchen' }))).toEqual({ status: 502, body: { ok: false, reason: 'not_sent' } })
    channel.failWrites('unreadable', { sent: true })
    expect(await answer(post(app, '/api/all/projects/close', { project: 'orchard' }))).toEqual({ status: 502, body: { ok: false, reason: 'unreadable' } })
    expect(order.filter((step) => step.startsWith('laptop'))).toEqual([])
    expect(closedProjects(laptopDb)).toEqual([])
    // the hub may hold a close whose answer was lost; the laptop never does
    expect(closedProjects(hubDb).sort()).toEqual(['kitchen', 'orchard'])
  })

  it('says hub only when the laptop write fails after the hub\'s', async () => {
    for (const [path, before, after] of [['close', [], ['garden']], ['reopen', ['garden'], []]] as const) {
      for (const failing of ['throws', 'answers 500'] as const) {
        const { laptopDb, hubDb } = macs()
        for (const project of before) {
          closeProject(laptopDb, project)
          closeProject(hubDb, project)
        }
        const app = viewerOf(laptopDb)
        allRoutes(app, {
          channel: fakeChannel(viewerOf(hubDb)), gate: ALL_GATE, local: () => {
            if (failing === 'throws') throw new Error('SQLITE_BUSY')
            return new Response('Internal Server Error', { status: 500 })
          },
        })
        expect(await answer(post(app, `/api/all/projects/${path}`, { project: 'garden' })), `${path} ${failing}`).toEqual({ status: 502, body: { ok: false, reason: 'hub_only' } })
        expect(closedProjects(hubDb), `${path} ${failing}`).toEqual(after)
        expect(closedProjects(laptopDb), `${path} ${failing}`).toEqual(before)
      }
    }
  })

  it('refuses while the hub is not online, writing nothing', async () => {
    const { laptopDb, hubDb } = macs()
    const { app, channel, order } = traced(laptopDb, hubDb)
    const cases: Array<[Parameters<typeof channel.set>[0], string]> = [
      [{ state: 'offline', since: new Date().toISOString() }, 'offline'],
      [{ state: 'checking' }, 'checking'],
      [{ state: 'needs_update', version: '2.25.1', reason: 'needs_update' }, 'needs_update'],
      [{ state: 'refused', reason: 'refused' }, 'refused'],
      [{ state: 'online', version: '3.11.1', reason: 'guest' }, 'guest'],
      [{ reason: 'not_ready' }, 'not_ready'],
    ]
    for (const [change, reason] of cases) {
      channel.set(change)
      for (const path of ['/api/all/projects/close', '/api/all/projects/reopen']) {
        expect(await answer(post(app, path, { project: 'garden' })), `${path} ${reason}`).toEqual({ status: 503, body: { ok: false, reason } })
      }
    }
    expect(order).toEqual([])
    expect(closedProjects(laptopDb)).toEqual([])
    expect(closedProjects(hubDb)).toEqual([])
  })

  it('refuses while the channel\'s writes are full, writing nothing', async () => {
    const { laptopDb, hubDb } = macs()
    const ids = [1, 2, 3, 4].map((n) => ask(hubDb, { project: 'kitchen', title: `Studio asks ${n}` }))
    const { app, channel } = traced(laptopDb, hubDb)
    const release = channel.hangWrites()
    const held = ids.map((id) => post(app, `/api/all/items/${HUB}_${id}/resolve`))
    await settle()
    expect(await answer(post(app, '/api/all/projects/close', { project: 'garden' }))).toEqual({ status: 503, body: { ok: false, reason: 'busy' } })
    release()
    await Promise.all(held)
    await settle()
    expect(closedProjects(laptopDb)).toEqual([])
    expect(closedProjects(hubDb)).toEqual([])
    expect(channel.acts.filter((request) => request.route === 'POST /api/projects/close')).toHaveLength(1)
  })

  it('leaves a project already closed on one Mac only as it is', async () => {
    const { laptopDb, hubDb } = macs()
    closeProject(laptopDb, 'garden')
    const { app, channel, order } = traced(laptopDb, hubDb)
    expect(await (await gated(app, '/api/all/projects/closed')).json()).toEqual(['garden'])
    await settle()
    expect(await (await gated(app, '/api/all/projects/closed')).json()).toEqual(['garden'])
    expect(channel.acts).toEqual([])
    expect(order.filter((step) => !step.startsWith('laptop GET'))).toEqual([])
    expect(closedProjects(hubDb)).toEqual([])
  })

  it('reopens on both', async () => {
    const { laptopDb, hubDb } = macs()
    closeProject(laptopDb, 'garden')
    closeProject(hubDb, 'garden')
    const { app, order } = traced(laptopDb, hubDb)
    expect(await answer(post(app, '/api/all/projects/reopen', { project: 'garden' }))).toEqual({ status: 200, body: { ok: true } })
    expect(order).toEqual(['hub POST /api/projects/reopen', 'laptop POST /api/projects/reopen'])
    expect(closedProjects(hubDb)).toEqual([])
    expect(closedProjects(laptopDb)).toEqual([])
  })

  it('closes on the laptop alone when no hub is paired', async () => {
    const { laptopDb, hubDb } = macs()
    const { app, channel, order } = traced(laptopDb, hubDb)
    const status = channel.status
    channel.status = () => ({ ...status(), available: false, reason: 'no_hub', macs: [] })
    expect(await answer(post(app, '/api/all/projects/close', { project: 'garden' }))).toEqual({ status: 200, body: { ok: true } })
    expect(order).toEqual(['laptop POST /api/projects/close'])
    expect(closedProjects(laptopDb)).toEqual(['garden'])
    expect(closedProjects(hubDb)).toEqual([])
  })
})
