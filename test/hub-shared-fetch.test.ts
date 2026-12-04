// Settings slice 2, decision 4: public/hub-shared-fetch.js, the page's side of the hub's Google Drive. It stands in for fetch on the
// hub's block of This Mac's Settings: it maps the five routes the block calls to the five action words of
// agentInboxConnect.hubShared (electron/hub-shared.cjs) and never passes a path, a header or an address on. The bridge is a stand-in.
import { describe, expect, it, vi } from 'vitest'
import { hubSharedFetch } from '../public/hub-shared-fetch.js'

const ID = '0a1b2c3d'
const STATUS = { state: 'connected' }

function bridge(answer: unknown | ((...args: unknown[]) => unknown) = STATUS) {
  const calls: unknown[][] = []
  const hubShared = vi.fn(async (...args: unknown[]) => {
    calls.push(args)
    return typeof answer === 'function' ? (answer as (...a: unknown[]) => unknown)(...args) : answer
  })
  return { calls, hubShared, connect: () => ({ hubShared }) as never }
}
const json = (body: unknown) => JSON.stringify(body)

describe('hubSharedFetch', () => {
  it.each([
    ['GET', '/api/shared-location', undefined, ['status']],
    ['POST', '/api/shared-location/connect', {}, ['connect', {}]],
    ['POST', '/api/shared-location/finish', { state: 's', code: 'c' }, ['finish', { state: 's', code: 'c' }]],
    ['POST', '/api/shared-location/disconnect', {}, ['disconnect', {}]],
    ['POST', '/api/shared-location/projects', { all: true, names: [] }, ['projects', { all: true, names: [] }]],
  ])('%s %s asks the bridge for %j, with the hub id and nothing of the route', async (method, path, body, expected) => {
    const b = bridge()
    const fetchRef = hubSharedFetch(ID, { connect: b.connect })
    const res = await fetchRef(path, { method, ...(body === undefined ? {} : { body: json(body), headers: { 'Content-Type': 'application/json' } }), cache: 'no-store' })
    expect(b.calls).toEqual([[ID, ...expected]])
    expect(res.ok).toBe(true)
    expect(await res.json()).toEqual(STATUS)
  })

  it.each([
    ['another path', 'GET', '/api/shared-location/files'],
    ['a path with a query', 'GET', '/api/shared-location?x=1'],
    ['an address', 'GET', 'https://evil.example/api/shared-location'],
    ['the wrong method', 'POST', '/api/shared-location'],
    ['a route with the wrong method', 'GET', '/api/shared-location/connect'],
    ['a made-up action', 'POST', '/api/shared-location/delete'],
    ['a prototype key', 'GET', '__proto__'],
  ])('refuses %s without asking anything', async (_label, method, path) => {
    const b = bridge()
    await expect(hubSharedFetch(ID, { connect: b.connect })(path, { method })).rejects.toThrow()
    expect(b.calls).toEqual([])
  })

  it('refuses a body that is not JSON, and a body for the status', async () => {
    const b = bridge()
    const fetchRef = hubSharedFetch(ID, { connect: b.connect })
    await expect(fetchRef('/api/shared-location/connect', { method: 'POST', body: '{nope' })).rejects.toThrow()
    await expect(fetchRef('/api/shared-location/connect', { method: 'POST', body: new Blob(['{}']) })).rejects.toThrow()
    await expect(fetchRef('/api/shared-location', { method: 'GET', body: '{}' })).rejects.toThrow()
    expect(b.calls).toEqual([])
  })

  it('answers a refusal as a response that is not ok, with the refusal as its body', async () => {
    const res = await hubSharedFetch(ID, { connect: bridge({ ok: false, reason: 'old_hub' }).connect })('/api/shared-location', { method: 'GET' })
    expect(res.ok).toBe(false)
    expect(await res.json()).toEqual({ ok: false, reason: 'old_hub' })
    const done = await hubSharedFetch(ID, { connect: bridge({ ok: true }).connect })('/api/shared-location/projects', { method: 'POST', body: json({ all: true, names: [] }) })
    expect(done.ok).toBe(true)
  })

  it('with no bridge, an app that says unavailable, or a bridge that throws: no_bridge, not_found or failed, never a rejection', async () => {
    const none = hubSharedFetch(ID, { connect: () => undefined })
    expect(await (await none('/api/shared-location', { method: 'GET' })).json()).toEqual({ ok: false, reason: 'no_bridge' })
    const old = hubSharedFetch(ID, { connect: () => ({}) as never })
    expect(await (await old('/api/shared-location', { method: 'GET' })).json()).toEqual({ ok: false, reason: 'no_bridge' })
    const off = hubSharedFetch(ID, { connect: bridge({ available: false }).connect })
    expect(await (await off('/api/shared-location', { method: 'GET' })).json()).toEqual({ ok: false, reason: 'not_found' })
    const broken = hubSharedFetch(ID, { connect: bridge(() => { throw new Error('gone') }).connect })
    expect(await (await broken('/api/shared-location', { method: 'GET' })).json()).toEqual({ ok: false, reason: 'failed' })
  })

  it('a status that says its Drive is unavailable is an answer to read, not main saying it is not there', async () => {
    const status = { available: false, state: 'unavailable' }
    const fetchRef = hubSharedFetch(ID, { connect: bridge(status).connect })
    const res = await fetchRef('/api/shared-location', { method: 'GET' })
    expect(res.ok).toBe(true)
    expect(await res.json()).toEqual(status)
  })

  it('asks one at a time, in order: a second call waits for the first, so main never answers too_many for the page’s own overlap', async () => {
    const order: string[] = []
    let release: (() => void) | null = null
    const hubShared = vi.fn(async (_id: unknown, action: unknown) => {
      order.push(`start ${String(action)}`)
      if (action === 'status') await new Promise<void>((resolve) => { release = resolve })
      order.push(`end ${String(action)}`)
      return STATUS
    })
    const fetchRef = hubSharedFetch(ID, { connect: () => ({ hubShared }) as never })
    const first = fetchRef('/api/shared-location', { method: 'GET' })
    const second = fetchRef('/api/shared-location/connect', { method: 'POST', body: '{}' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(order).toEqual(['start status'])
    release!()
    await Promise.all([first, second])
    expect(order).toEqual(['start status', 'end status', 'start connect', 'end connect'])
  })
})
