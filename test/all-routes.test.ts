import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { allRoutes } from '../src/all-routes.js'
import { closeProject, resolveItem } from '../src/store.js'
import { ALL_GATE, HUB, allApp, ask, freshDb, gated, plan, viewerOf } from './all-fixtures.js'

type Rec = Record<string, any>
const PLANS = 'GET /api/boards/plans'

function macs() {
  return { laptopDb: freshDb('all-laptop-'), hubDb: freshDb('all-hub-') }
}
const json = async (response: Response | Promise<Response>): Promise<Rec> => (await response).json()
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
// a viewer made in a later millisecond has another boot
const later = async () => {
  const start = Date.now()
  while (Date.now() === start) await new Promise<void>((resolve) => setTimeout(resolve, 1))
}

describe('the /api/all routes', () => {
  it('refuses without the gate secret, and always without one', async () => {
    const { laptopDb, hubDb } = macs()
    const { app } = allApp(laptopDb, hubDb)
    for (const path of ['/api/all/status', '/api/all/items', '/api/all/boards/plans?ids=x']) {
      for (const headers of [{}, { 'x-agent-inbox-shared': 'b'.repeat(64) }, { 'x-agent-inbox-shared': ALL_GATE.slice(1) }] as Array<Record<string, string>>) {
        const response = await app.request(path, { headers })
        expect(response.status, path).toBe(403)
        expect(await response.json()).toEqual({ ok: false, reason: 'forbidden' })
      }
    }
    const closed = viewerOf(laptopDb)
    allRoutes(closed, { channel: null, gate: null, local: (path, init) => closed.request(path, init) })
    const refused = await gated(closed, '/api/all/status')
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ ok: false, reason: 'forbidden' })
  })

  it('says why All is not available', async () => {
    const { laptopDb, hubDb } = macs()
    const lone = viewerOf(laptopDb)
    allRoutes(lone, { channel: null, gate: ALL_GATE, local: (path, init) => lone.request(path, init) })
    const none = await gated(lone, '/api/all/status')
    expect(none.headers.get('cache-control')).toBe('no-store')
    expect(await none.json()).toEqual({ available: false, reason: 'not_in_process', macs: [] })
    // a laptop with no channel still answers its own half
    expect((await json(gated(lone, '/api/all/items')))['needsYou']).toEqual([])

    const { app, channel } = allApp(laptopDb, hubDb)
    const online = await json(gated(app, '/api/all/status'))
    expect(online).toEqual({ available: true, reason: null, macs: [{ id: HUB, label: 'studio', state: 'online', since: null, version: '3.11.1', clock_offset_ms: 0, records: 'live' }] })
    channel.set({ reason: 'guest' })
    expect(await json(gated(app, '/api/all/status'))).toMatchObject({ available: false, reason: 'guest' })
    channel.set({ reason: 'refused', state: 'refused' })
    expect(await json(gated(app, '/api/all/status'))).toMatchObject({ available: false, reason: 'refused', macs: [{ state: 'refused', records: 'gone' }] })
    channel.set({ reason: 'needs_update', state: 'needs_update', version: '2.25.1' })
    expect(await json(gated(app, '/api/all/status'))).toMatchObject({ available: false, reason: 'needs_update', macs: [{ state: 'needs_update', version: '2.25.1', records: 'gone' }] })
  })

  it('merges /api/all/items from both Macs', async () => {
    const { laptopDb, hubDb } = macs()
    const mine = ask(laptopDb, { project: 'garden', title: 'Laptop asks' })
    const theirs = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app } = allApp(laptopDb, hubDb)
    const response = await gated(app, '/api/all/items')
    expect(response.headers.get('x-agent-inbox-all')).toBe(`${HUB}=live`)
    const items = (await response.json())['needsYou'][0].items as Rec[]
    expect(items.find((item) => item['title'] === 'Studio asks')).toMatchObject({ id: `${HUB}_${theirs}`, mac: HUB })
    expect(items.find((item) => item['title'] === 'Laptop asks')).toMatchObject({ id: mine, mac: 'this' })
  })

  it('answers with the laptop\'s boot when the hub\'s boot changes', async () => {
    const { laptopDb, hubDb } = macs()
    ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const hub = viewerOf(hubDb)
    await later()
    const { app, channel } = allApp(laptopDb, hubDb, { hub })
    const own = (await app.request('/api/items')).headers.get('x-inbox-boot')
    const first = await gated(app, '/api/all/items')
    expect(first.headers.get('x-inbox-boot')).toBe(own)
    expect(first.headers.get('x-inbox-boot')).not.toBe((await hub.request('/api/items')).headers.get('x-inbox-boot'))
    await later()
    channel.set({ hub: viewerOf(hubDb) })
    for (let round = 0; round < 3; round += 1) {
      const answer = await gated(app, '/api/all/items')
      expect(answer.headers.get('x-inbox-boot')).toBe(own)
      expect((await answer.json())['needsYou'][0].items).toHaveLength(1)
      await flush()
    }
  })

  it('never passes the hub\'s x-agent-inbox-scope or ETag through', async () => {
    const { laptopDb, hubDb } = macs()
    ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const inner = viewerOf(hubDb)
    const hub = new Hono()
    hub.use('*', async (c, next) => {
      await next()
      c.res.headers.set('x-agent-inbox-scope', 'scope-tag')
    })
    hub.route('/', inner)
    const { app } = allApp(laptopDb, hubDb, { hub })
    const hubTag = (await hub.request('/api/items')).headers.get('etag')
    const answer = await gated(app, '/api/all/items')
    expect(answer.headers.get('x-agent-inbox-scope')).toBeNull()
    expect(answer.headers.get('etag')).toMatch(/^"all1-[A-Za-z0-9_-]{22}"$/)
    expect(answer.headers.get('etag')).not.toBe(hubTag)
    expect(answer.headers.get('etag')).not.toBe((await app.request('/api/items')).headers.get('etag'))
  })

  it('answers 304 to its own ETag, and changes the ETag when studio goes offline', async () => {
    const { laptopDb, hubDb } = macs()
    ask(laptopDb, { project: 'garden', title: 'Laptop asks' })
    ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const clock = { now: Date.now() }
    const { app, channel } = allApp(laptopDb, hubDb, { now: () => clock.now })
    const first = await gated(app, '/api/all/items')
    const tag = first.headers.get('etag')!
    await flush()
    const again = await gated(app, '/api/all/items', { 'If-None-Match': tag })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
    expect(again.headers.get('etag')).toBe(tag)
    await flush()
    channel.set({ state: 'offline', since: new Date(clock.now).toISOString() })
    const offline = await gated(app, '/api/all/items', { 'If-None-Match': tag })
    expect(offline.status).toBe(200)
    expect(offline.headers.get('etag')).not.toBe(tag)
    expect(offline.headers.get('x-agent-inbox-all')).toBe(`${HUB}=stale`)
    expect((await offline.json())['needsYou'][0].items).toHaveLength(2)
  })

  it('answers the laptop half alone when the hub body is bad', async () => {
    const { laptopDb, hubDb } = macs()
    ask(laptopDb, { project: 'garden', title: 'Laptop asks' })
    ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const hub = new Hono()
    hub.get('/api/items', (c) => c.json({}))
    hub.route('/', viewerOf(hubDb))
    const { app } = allApp(laptopDb, hubDb, { hub })
    const answer = await gated(app, '/api/all/items')
    expect(answer.headers.get('x-agent-inbox-all')).toBe(`${HUB}=missing`)
    expect((await answer.json())['needsYou']).toMatchObject([{ project: 'garden', items: [{ title: 'Laptop asks', mac: 'this' }] }])
    // another route of the same hub is not touched
    expect((await gated(app, '/api/all/boards')).headers.get('x-agent-inbox-all')).toBe(`${HUB}=live`)
  })

  it('serves the plans reader', async () => {
    const { laptopDb, hubDb } = macs()
    const mine = plan(laptopDb, { project: 'garden', title: 'Spring planting', rows: ['Dig'] })
    const theirs = plan(hubDb, { project: 'garden', title: 'Spring planting', rows: ['Dig', 'Sow'] })
    const { app, channel } = allApp(laptopDb, hubDb)
    const tags = await gated(app, '/api/all/boards/tags')
    const named = (await tags.json())['plans'] as Array<{ id: string; tag: string }>
    expect(named.map((entry) => entry.id)).toEqual([mine, `${HUB}_${theirs}`])
    const plans = await gated(app, `/api/all/boards/plans?ids=${HUB}_${theirs},${mine}`)
    expect(plans.headers.get('x-inbox-boot')).toBe(tags.headers.get('x-inbox-boot'))
    expect(plans.headers.get('etag')).toBeNull()
    const answered = (await plans.json())['plans'] as Array<{ tag: string; plan: Rec }>
    expect(answered.map((entry) => [entry.plan['id'], entry.plan['mac'], entry.tag])).toEqual([
      [`${HUB}_${theirs}`, HUB, named[1]!.tag], [mine, 'this', named[0]!.tag],
    ])
    // ten studio plans the reader asks in one chunk make one hub read
    const ten = Array.from({ length: 10 }, (_, n) => plan(hubDb, { project: 'kitchen', title: `Batch ${n}`, rows: ['Bake'] }))
    const before = channel.reads.filter((route) => route === PLANS).length
    const asked = `/api/all/boards/plans?ids=${ten.map((id) => `${HUB}_${id}`).join(',')}`
    // plans not held yet are read in the background: this round leaves them out, the reader asks again
    expect((await json(gated(app, asked)))['plans']).toEqual([])
    await flush()
    const batch = await json(gated(app, asked))
    expect((batch['plans'] as Array<{ plan: Rec }>).map((entry) => entry.plan['id'])).toEqual(ten.map((id) => `${HUB}_${id}`))
    expect(channel.reads.filter((route) => route === PLANS).length - before).toBe(1)
    // the laptop route's own refusal of a bad id list
    expect((await gated(app, '/api/all/boards/plans?ids=a,,b')).status).toBe(400)
  })

  it('answers laptop plans alone while studio is online, on both plans routes', async () => {
    const { laptopDb, hubDb } = macs()
    const mine = plan(laptopDb, { project: 'garden', title: 'Laptop plan', rows: ['Dig'] })
    plan(hubDb, { project: 'garden', title: 'Studio plan', rows: ['Dig'] })
    const { app } = allApp(laptopDb, hubDb)
    const active = await gated(app, `/api/all/boards/plans?ids=${mine}`)
    expect(active.status).toBe(200)
    expect(active.headers.get('x-agent-inbox-all')).toBe(`${HUB}=live`)
    expect(((await active.json())['plans'] as Array<{ plan: Rec }>).map((entry) => [entry.plan['id'], entry.plan['mac']])).toEqual([[mine, 'this']])
    laptopDb.prepare(`UPDATE boards SET status = 'archived' WHERE id = ?`).run(mine)
    const archived = await gated(app, `/api/all/boards/archived/plans?ids=${mine}`)
    expect(archived.status).toBe(200)
    expect((await archived.json() as Rec[]).map((board) => [board['id'], board['mac']])).toEqual([[mine, 'this']])
  })

  it('leaves out ids of a hub it does not know', async () => {
    const { laptopDb, hubDb } = macs()
    const { app } = allApp(laptopDb, hubDb)
    const active = await gated(app, '/api/all/boards/plans?ids=deadbeef_x')
    expect(active.status).toBe(200)
    expect(await active.json()).toEqual({ plans: [] })
    const archived = await gated(app, '/api/all/boards/archived/plans?ids=deadbeef_x')
    expect(archived.status).toBe(200)
    expect(await archived.json()).toEqual([])
  })

  it('reads a page tick\'s nine lists through the channel\'s six-read limit', async () => {
    const { laptopDb, hubDb } = macs()
    ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const { app, channel } = allApp(laptopDb, hubDb)
    const tick = ['/api/all/items', '/api/all/boards/tags', '/api/all/boards/archived/summary', '/api/all/activity', `/api/all/activity/history?since_ms=${Date.now() - 86_400_000}`,
      '/api/all/projects/closed', '/api/all/links', '/api/all/issues', '/api/all/messages']
    for (let round = 0; round < 3; round += 1) {
      const release = channel.hang()
      const answers = tick.map((path) => gated(app, path))
      for (let n = 0; n < 5; n += 1) await flush()
      release()
      for (const answer of await Promise.all(answers)) {
        expect(answer.status).toBe(200)
        expect(answer.headers.get('x-agent-inbox-all')).toBe(`${HUB}=live`)
      }
      await flush()
    }
    expect(channel.most).toBe(5)
    expect(channel.busy).toBe(0)
  })

  it('serves the lingering archived plans in the order asked', async () => {
    const { laptopDb, hubDb } = macs()
    const mine = plan(laptopDb, { project: 'garden', title: 'Old', rows: ['Dig'] })
    const theirs = plan(hubDb, { project: 'garden', title: 'Old', rows: ['Dig'] })
    for (const [db, id] of [[laptopDb, mine], [hubDb, theirs]] as const) db.prepare(`UPDATE boards SET status = 'archived' WHERE id = ?`).run(id)
    const { app } = allApp(laptopDb, hubDb)
    const first = await gated(app, `/api/all/boards/archived/plans?ids=${mine},${HUB}_${theirs}`)
    expect((await first.json() as Rec[]).map((board) => [board['id'], board['mac']])).toEqual([[mine, 'this'], [`${HUB}_${theirs}`, HUB]])
    const tag = first.headers.get('etag')!
    expect(tag).toMatch(/^"all1-/)
    expect((await gated(app, `/api/all/boards/archived/plans?ids=${mine},${HUB}_${theirs}`, { 'If-None-Match': tag })).status).toBe(304)
  })

  it('never slows the laptop\'s half once the hub has answered', async () => {
    const { laptopDb, hubDb } = macs()
    ask(laptopDb, { project: 'garden', title: 'Laptop asks' })
    const studioAsk = ask(hubDb, { project: 'garden', title: 'Studio asks' })
    const mine = plan(laptopDb, { project: 'garden', title: 'Laptop plan', rows: ['Dig'] })
    const theirs = plan(hubDb, { project: 'garden', title: 'Studio plan', rows: ['Dig'] })
    const { app, channel } = allApp(laptopDb, hubDb)
    await gated(app, '/api/all/items')
    await gated(app, '/api/all/boards/tags')
    await gated(app, `/api/all/boards/plans?ids=${mine},${HUB}_${theirs}`)
    await flush()
    const release = channel.hang()
    try {
      // every hub read is held until the end: an answer that waited for one would never come
      const fast = async (path: string): Promise<Rec> => {
        const response = await gated(app, path)
        expect(response.status, path).toBe(200)
        return response.json()
      }
      expect((await fast('/api/all/items'))['needsYou'][0].items.map((item: Rec) => item['title']).sort()).toEqual(['Laptop asks', 'Studio asks'])
      // a new laptop plan, and a studio plan whose tag moved
      const fresh = plan(laptopDb, { project: 'orchard', title: 'New laptop plan', rows: ['Pick'] })
      plan(hubDb, { project: 'garden', title: 'Studio plan', rows: ['Dig', 'Sow'] })
      const mixed = await fast(`/api/all/boards/plans?ids=${fresh},${HUB}_${theirs}`)
      expect((mixed['plans'] as Array<{ plan: Rec }>).map((entry) => entry.plan['id'])).toEqual([fresh, `${HUB}_${theirs}`])
      // a studio write: the next read still answers at once with the laptop's records whole
      resolveItem(hubDb, studioAsk, 'Done', undefined, { anyone: true })
      const after = await fast('/api/all/items')
      expect(after['needsYou'][0].items.map((item: Rec) => item['title'])).toContain('Laptop asks')
    } finally {
      release()
    }
  })

  it('answers the laptop half alone after 10 minutes offline', async () => {
    const { laptopDb, hubDb } = macs()
    ask(laptopDb, { project: 'garden', title: 'Laptop asks' })
    ask(hubDb, { project: 'garden', title: 'Studio asks' })
    closeProject(hubDb, 'kitchen')
    const clock = { now: Date.now() }
    const { app, channel } = allApp(laptopDb, hubDb, { now: () => clock.now })
    expect((await json(gated(app, '/api/all/items')))['needsYou'][0].items).toHaveLength(2)
    expect(await json(gated(app, '/api/all/projects/closed'))).toEqual([`${HUB}\u001fkitchen`])
    channel.set({ state: 'offline', since: new Date(clock.now).toISOString() })
    clock.now += 600_000
    const answer = await gated(app, '/api/all/items')
    expect(answer.headers.get('x-agent-inbox-all')).toBe(`${HUB}=missing`)
    expect((await answer.json())['needsYou']).toMatchObject([{ project: 'garden', items: [{ title: 'Laptop asks', mac: 'this' }] }])
    expect(await json(gated(app, '/api/all/projects/closed'))).toEqual([])
    expect(await json(gated(app, '/api/all/status'))).toMatchObject({ macs: [{ state: 'offline', records: 'gone' }] })
  })
})
