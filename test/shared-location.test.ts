// The shared location's service and routes (spec §5.1, §8.1, §9): the sign-in's state machine, the
// poll, the sealed file, the access token and the four routes. Everything runs against the loopback
// stand-in for Google (test/fake-google.ts) with the test vault, in scratch folders; the clock and the
// poll's timers are injected, so a poll runs only when the test fires it.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { chooseSharedProjects, getSharedLocation, openDb, recordSharedCards, setSharedConnection, setSharedFolders, takeSharedDayToken } from '../src/store.js'
import { createSharedLocation, hubDay, type Schedule, type SharedLocation } from '../src/shared-location.js'
import { googleDrive, testEndpoints } from '../src/shared-google.js'
import { SEALED_FILE, readSealedFile, testVault, writeSealedFile, type Vault } from '../src/shared-vault.js'
import { createViewer } from '../src/viewer.js'
import { startLocalViewer } from '../src/viewer-network.js'
import { startRemoteEntry } from '../src/viewer-remote.js'
import { FAKE_CLIENT, startFakeGoogle, type FakeGoogle } from './fake-google.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'
import { ORIGIN, device, deviceHeaders, freePort, newSecret, rawRequest, setting, writeSetting } from './remote-fixtures.js'

const REPO = new URL('..', import.meta.url).pathname
let fake: FakeGoogle
beforeAll(async () => { fake = await startFakeGoogle() })
afterAll(async () => { await fake.close() })

interface Rig { db: Database.Database; dir: string; shared: SharedLocation; timers: Array<{ fn: () => void; ms: number; live: boolean }>; clock: { t: number } }
const rigs: Rig[] = []
afterEach(() => {
  for (const rig of rigs.splice(0)) rig.db.close()
  removeScratchDirs()
})
beforeEach(async () => { await fetch(`${fake.url}/_reset`, { method: 'POST' }) })

function rig(over: { vault?: Vault | null; dir?: string; db?: Database.Database; fetchImpl?: typeof fetch; endpoints?: 'google' | 'test' } = {}): Rig {
  const dir = over.dir ?? scratchDir('shared-location-')
  const db = over.db ?? openDb(join(dir, 'inbox.db'))
  const clock = { t: Date.UTC(2026, 10, 30, 12) }
  const timers: Rig['timers'] = []
  const schedule: Schedule = (fn, ms) => {
    const timer = { fn, ms, live: true }
    timers.push(timer)
    return { cancel: () => { timer.live = false } }
  }
  const shared = createSharedLocation({
    db, dir, vault: over.vault === undefined ? testVault() : over.vault, provider: googleDrive(testEndpoints(fake.url), over.fetchImpl),
    endpoints: over.endpoints ?? 'test', now: () => clock.t, schedule,
  })
  const made = { db, dir, shared, timers, clock }
  if (!over.db) rigs.push(made)
  return made
}

/** Fire the next live poll timer (moving the clock by its wait) and let it finish; answers the wait. */
async function firePoll(r: Rig): Promise<number> {
  const timer = await waitUntil(() => r.timers.find((t) => t.live), 'a poll timer')
  timer.live = false
  r.timers.splice(r.timers.indexOf(timer), 1)
  const before = r.timers.length
  r.clock.t += timer.ms
  const was = r.shared.state()
  timer.fn()
  await waitUntil(() => r.timers.length > before || r.shared.state() !== was || r.shared.status().problem !== null, 'the poll to finish')
  return timer.ms
}

const client = { client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret }
// the gate secret main hands the viewer, and the header the app's own window sends it in
const GATE = 'f'.repeat(64)
const GATE_HEADER = 'x-agent-inbox-shared'
const fileOf = (r: Rig) => join(r.dir, SEALED_FILE)

async function connected(r: Rig = rig()): Promise<Rig> {
  expect(await r.shared.connect(client)).toEqual({ ok: true, state: 'waiting' })
  fake.approve(r.shared.status().code!.user_code)
  await firePoll(r)
  expect(r.shared.state()).toBe('connected')
  return r
}

describe('the sign-in at start (§5.1)', () => {
  it('is unavailable with no vault: status from the database, every POST refused, nothing written', async () => {
    const r = rig({ vault: null })
    chooseSharedProjects(r.db, { all: false, names: ['app'] })
    expect(r.shared.state()).toBe('unavailable')
    expect(r.shared.status()).toMatchObject({ available: false, state: 'unavailable', projects: { all: false, names: ['app'] }, client: null })
    expect(await r.shared.connect(client)).toEqual({ ok: false, reason: 'unavailable' })
    expect(await r.shared.disconnect()).toEqual({ ok: false, reason: 'unavailable' })
    expect(r.shared.chooseProjects({ all: true, names: [] })).toEqual({ ok: false, reason: 'unavailable' })
    expect(readSealedFile(fileOf(r))).toEqual({ ok: false, reason: 'missing' })
  })

  it('is disconnected with no file, and forgets an account the database still holds', () => {
    const dir = scratchDir('shared-location-')
    const db = openDb(join(dir, 'inbox.db'))
    setSharedConnection(db, { state: 'connected', account_id: 'perm-owner', account_email: 'owner@example.com' })
    chooseSharedProjects(db, { all: true, names: [] })
    recordSharedCards(db, [{ kind: 'item', id: 'i1', project: 'app', links: [{ path: '/tmp/a.md', real_path: '/private/tmp/a.md' }] }], '2026-11-30T12:00:00.000Z')
    const r = rig({ dir, db })
    rigs.push(r)
    expect(r.shared.state()).toBe('disconnected')
    expect(getSharedLocation(db)).toMatchObject({ state: 'disconnected', account_id: null, projects_all: true })
    expect(r.shared.status().counts).toEqual({ shared: 0, waiting: 0, failed: 0 })
  })

  it('drops a token the database has forgotten from the file, without revoking it', async () => {
    const r = await connected()
    setSharedConnection(r.db, { state: 'disconnected' })
    const again = rig({ dir: r.dir, db: r.db })
    expect(again.shared.state()).toBe('disconnected')
    await waitUntil(() => { const f = readSealedFile(fileOf(r)); return f.ok && f.value.refresh_token === null }, 'the token dropped')
    expect(fake.state().log.filter((e) => e.path === '/revoke')).toEqual([])
    expect(again.shared.status().client).toEqual({ id: FAKE_CLIENT.id })
  })

  it('opens the token into the database’s state', async () => {
    const r = await connected()
    setSharedConnection(r.db, { state: 'needs_reconnect' })
    expect(rig({ dir: r.dir, db: r.db }).shared.state()).toBe('needs_reconnect')
    setSharedConnection(r.db, { state: 'connected' })
    const again = rig({ dir: r.dir, db: r.db })
    expect(again.shared.state()).toBe('connected')
    expect(await again.shared.accessToken()).toMatch(/^access-/)
  })

  it.each([
    ['a file that is not JSON', (r: Rig) => writeFileSync(fileOf(r), 'not json', { mode: 0o600 }), testVault()],
    ['a file another vault sealed', (r: Rig) => { const f = readSealedFile(fileOf(r)); if (f.ok) writeFileSync(fileOf(r), JSON.stringify({ ...f.value, vault: 'safe-storage' }), { mode: 0o600 }) }, testVault()],
    ['a file for the other endpoints', (r: Rig) => { const f = readSealedFile(fileOf(r)); if (f.ok) writeFileSync(fileOf(r), JSON.stringify({ ...f.value, endpoints: 'google' }), { mode: 0o600 }) }, testVault()],
    ['a Keychain that is not available', () => {}, { ...testVault(), available: () => false }],
    ['a token the vault cannot open', () => {}, { ...testVault(), open: () => { throw new Error('locked') } }],
  ])('is unreadable for %s, and writes nothing to the database', async (_name, spoil, vault) => {
    const r = await connected()
    spoil(r)
    const before = JSON.stringify(getSharedLocation(r.db))
    const again = rig({ dir: r.dir, db: r.db, vault: vault as Vault })
    expect(again.shared.state()).toBe('unreadable')
    expect(again.shared.status()).toMatchObject({ state: 'unreadable', client: null })
    expect(JSON.stringify(getSharedLocation(r.db))).toBe(before)
  })
})

describe('Connect and the poll (§5.1, §8.1)', () => {
  it('waits with a code, polls at Google’s interval, and connects: token sealed in the file, then the database', async () => {
    const r = rig()
    expect(await r.shared.connect(client)).toEqual({ ok: true, state: 'waiting' })
    const status = r.shared.status()
    expect(status.state).toBe('waiting')
    expect(status.code).toEqual({ user_code: expect.any(String), address: `${fake.url}/device`, expires_at: new Date(r.clock.t + 1_800_000).toISOString() })
    expect(await r.shared.connect({})).toEqual({ ok: true, state: 'waiting' })
    expect(await firePoll(r)).toBe(5_000)
    expect(r.shared.state()).toBe('waiting')
    fake.approve(status.code!.user_code)
    expect(await firePoll(r)).toBe(5_000)
    expect(r.shared.status()).toMatchObject({ state: 'connected', account: { email: 'owner@example.com' }, code: null, problem: null, client: { id: FAKE_CLIENT.id } })
    const file = readSealedFile(fileOf(r))
    expect(file.ok && file.value).toMatchObject({ vault: 'test', endpoints: 'test', client_id: FAKE_CLIENT.id })
    expect(file.ok && file.value.refresh_token).toMatch(/^test:/)
    expect(getSharedLocation(r.db)).toMatchObject({ state: 'connected', account_id: 'perm-owner', account_email: 'owner@example.com' })
    expect(await r.shared.connect({})).toEqual({ ok: false, reason: 'connected' })
  })

  it('adds 5 s per slow_down, doubles on a network error, waits at most 60 s, and stops at the deadline', async () => {
    let offline = false
    const r = rig({ fetchImpl: (input, init) => (offline ? Promise.reject(new Error('down')) : fetch(input, init)) })
    await r.shared.connect(client)
    fake.fail({ route: 'token', count: 2, status: 403, error: 'slow_down' })
    expect(await firePoll(r)).toBe(5_000)
    expect(await firePoll(r)).toBe(10_000)
    offline = true
    expect(await firePoll(r)).toBe(15_000)
    expect(await firePoll(r)).toBe(30_000)
    expect(await firePoll(r)).toBe(60_000)
    expect(await firePoll(r)).toBe(60_000)
    offline = false
    r.clock.t += 1_800_000
    await firePoll(r)
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: 'expired', code: null })
    expect(r.timers.filter((t) => t.live)).toEqual([])
  })

  it.each([
    ['denied', (r: Rig) => fake.deny(r.shared.status().code!.user_code)],
    ['expired', () => fake.expire()],
    ['bad_client', () => fake.fail({ route: 'token', count: 1, status: 401, error: 'invalid_client' })],
    ['blocked', () => fake.fail({ route: 'token', count: 1, status: 400, error: 'admin_policy_enforced' })],
    ['blocked', () => fake.fail({ route: 'token', count: 1, status: 403, error: 'org_internal' })],
  ])('ends a sign-in Google refuses with %s, in the state before Connect', async (word, act) => {
    const r = rig()
    await r.shared.connect(client)
    act(r)
    await firePoll(r)
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: word, code: null })
    expect(getSharedLocation(r.db).state).toBe('disconnected')
  })

  it.each([
    ['refused', () => fake.account({ id: null, email: null })],
    ['other_account', () => fake.account({ id: 'perm-other', email: 'other@example.com' })],
  ])('revokes and drops a token whose account check fails with %s', async (word, act) => {
    const r = await connected()
    setSharedConnection(r.db, { state: 'needs_reconnect' })
    const again = rig({ dir: r.dir, db: r.db })
    await again.shared.connect({})
    act()
    fake.approve(again.shared.status().code!.user_code)
    await firePoll(again)
    await waitUntil(() => fake.state().log.some((e) => e.path === '/revoke'), 'the revoke')
    expect(again.shared.status()).toMatchObject({ state: 'needs_reconnect', problem: word })
    expect(getSharedLocation(r.db)).toMatchObject({ state: 'needs_reconnect', account_id: 'perm-owner' })
    // the first sign-in's token is the only one left
    expect(fake.state().refresh_tokens).toBe(1)
  })

  it('cancels a waiting sign-in with Disconnect: the state before Connect, no problem, no late connect', async () => {
    const r = rig()
    await r.shared.connect(client)
    const userCode = r.shared.status().code!.user_code
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: null, code: null })
    fake.approve(userCode)
    for (const timer of r.timers) timer.fn()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(r.shared.state()).toBe('disconnected')
  })

  it('keeps an unreadable state through a sign-in that fails, and leaves it on one that connects', async () => {
    const r = rig()
    writeFileSync(fileOf(r), 'garbage', { mode: 0o600 })
    const again = rig({ dir: r.dir, db: r.db })
    expect(again.shared.state()).toBe('unreadable')
    expect(await again.shared.connect({})).toEqual({ ok: false, reason: 'no_client' })
    await again.shared.connect(client)
    fake.deny(again.shared.status().code!.user_code)
    await firePoll(again)
    expect(again.shared.status()).toMatchObject({ state: 'unreadable', problem: 'denied' })
    await connected(again)
  })
})

describe('Connect refusals (§9.3)', () => {
  it.each([
    ['bad_client_id', { client_id: 'not a client', client_secret: 'x' }],
    ['bad_client_secret', { client_id: FAKE_CLIENT.id, client_secret: 'has space' }],
    ['bad_client_secret', { client_id: FAKE_CLIENT.id, client_secret: '' }],
    ['no_client', {}],
  ])('answers %s, keeps the state and sets the problem', async (reason, body) => {
    const r = rig()
    expect(await r.shared.connect(body)).toEqual({ ok: false, reason })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: reason })
  })

  it('answers bad_request for a malformed body, and sets no problem', async () => {
    const r = rig()
    for (const body of [null, [], 'x', { client_id: 1, client_secret: 'x' }, { client_id: 'a' }, { client_id: 'a', client_secret: 'b', extra: 1 }]) {
      expect(await r.shared.connect(body)).toEqual({ ok: false, reason: 'bad_request' })
    }
    expect(r.shared.status().problem).toBeNull()
  })

  it('answers no_keychain, newer_file, bad_client, busy, offline and refused', async () => {
    expect(await rig({ vault: { ...testVault(), available: () => false } }).shared.connect(client)).toEqual({ ok: false, reason: 'no_keychain' })
    const newer = rig()
    writeFileSync(fileOf(newer), JSON.stringify({ schema: 2 }), { mode: 0o600 })
    expect(await rig({ dir: newer.dir, db: newer.db }).shared.connect(client)).toEqual({ ok: false, reason: 'newer_file' })
    const r = rig()
    fake.fail({ route: 'device', count: 1, status: 401, error: 'invalid_client' })
    expect(await r.shared.connect(client)).toEqual({ ok: false, reason: 'bad_client' })
    // a client is kept only once a sign-in with it succeeds
    expect(await r.shared.connect({})).toEqual({ ok: false, reason: 'no_client' })
    fake.fail({ route: 'device', count: 1, status: 403, error: 'rate_limit_exceeded' })
    expect(await r.shared.connect(client)).toEqual({ ok: false, reason: 'busy' })
    fake.fail({ route: 'device', count: 1, status: 400, error: 'invalid_scope' })
    expect(await r.shared.connect(client)).toEqual({ ok: false, reason: 'refused' })
    expect(await rig({ fetchImpl: () => Promise.reject(new Error('down')) }).shared.connect(client)).toEqual({ ok: false, reason: 'offline' })
    // a second Connect while the first is starting
    const [first, second] = await Promise.all([r.shared.connect(client), r.shared.connect(client)])
    expect(first).toEqual({ ok: true, state: 'waiting' })
    expect(second).toEqual({ ok: false, reason: 'busy' })
  })

  it('refuses a code whose address is not the test switch’s loopback one (Google’s own in real mode)', async () => {
    const r = rig({ fetchImpl: async (input, init) => {
      const res = await fetch(input, init)
      if (!String(input).endsWith('/device/code')) return res
      const body = await res.json() as Record<string, unknown>
      return new Response(JSON.stringify({ ...body, verification_url: 'https://evil.example/device' }), { status: 200, headers: { 'content-type': 'application/json' } })
    } })
    expect(await r.shared.connect(client)).toEqual({ ok: false, reason: 'refused' })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: 'refused', code: null })
  })
})

describe('the access token and reconnecting (§5.1, §8.1)', () => {
  it('is cached until a minute before it expires, then refreshed once for every caller', async () => {
    const r = await connected()
    const first = await r.shared.accessToken()
    r.clock.t += 3_599_000 - 61_000
    expect(await r.shared.accessToken()).toBe(first)
    r.clock.t += 2_000
    const [a, b] = await Promise.all([r.shared.accessToken(), r.shared.accessToken()])
    expect(a).toBe(b)
    expect(a).not.toBe(first)
    expect(fake.state().log.filter((e) => e.path === '/token')).toHaveLength(2)
    r.shared.dropAccess()
    expect(await r.shared.accessToken()).not.toBe(a)
  })

  it('goes to needs_reconnect when the refresh answers invalid_grant, and tells its listeners', async () => {
    const r = await connected()
    let told = 0
    r.shared.onChange(() => { told += 1 })
    fake.revokeAll()
    r.shared.dropAccess()
    await expect(r.shared.accessToken()).rejects.toMatchObject({ word: 'invalid_grant' })
    expect(r.shared.state()).toBe('needs_reconnect')
    expect(told).toBe(1)
    await expect(r.shared.accessToken()).rejects.toMatchObject({ word: 'auth' })
    // reconnecting with the same account connects again
    await connected(r)
  })
})

describe('Disconnect (§5.1)', () => {
  it('revokes the token, drops it from the file, keeps the client and forgets the account', async () => {
    const r = await connected()
    chooseSharedProjects(r.db, { all: true, names: [] })
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: true })
    expect(fake.state().refresh_tokens).toBe(0)
    const file = readSealedFile(fileOf(r))
    expect(file.ok && file.value).toMatchObject({ client_id: FAKE_CLIENT.id, refresh_token: null })
    expect(getSharedLocation(r.db)).toMatchObject({ state: 'disconnected', account_id: null, projects_all: true })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: null, account: null, client: { id: FAKE_CLIENT.id } })
  })

  it('says revoke_failed when Google does not answer 200', async () => {
    const r = await connected()
    fake.fail({ route: 'revoke', count: 1, status: 500 })
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false, problem: 'revoke_failed' })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: 'revoke_failed' })
  })
})

describe('what the first tests left loose (the checkers’ surviving mutants)', () => {
  it('a Disconnect while who-am-I is in flight wins: no late connect, the token revoked and dropped', async () => {
    let held = false
    let release = () => {}
    const r = rig({ fetchImpl: (input, init) => {
      if (!held && String(input).includes('/drive/v3/about')) {
        held = true
        return new Promise<Response>((resolve) => { release = () => resolve(fetch(input, init)) })
      }
      return fetch(input, init)
    } })
    await r.shared.connect(client)
    fake.approve(r.shared.status().code!.user_code)
    const timer = r.timers.find((t) => t.live)!
    timer.live = false
    r.clock.t += timer.ms
    timer.fn()
    await waitUntil(() => held, 'who-am-I')
    // the Cancel: the sign-in is still waiting for its account check
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false })
    release()
    await waitUntil(() => fake.state().refresh_tokens === 0, 'the received token revoked')
    expect(r.shared.state()).toBe('disconnected')
    expect(getSharedLocation(r.db).state).toBe('disconnected')
    const file = readSealedFile(fileOf(r))
    expect(file.ok && file.value.refresh_token).toBeNull()
  })

  it('today is zeros when the counted day is not today', () => {
    const r = rig()
    takeSharedDayToken(r.db, hubDay(r.clock.t - 86_400_000), 5)
    expect(r.shared.status().today).toMatchObject({ files: 0, bytes: 0 })
    // a clock set back: the later stored day still counts, and is shown
    takeSharedDayToken(r.db, hubDay(r.clock.t + 86_400_000), 7)
    expect(r.shared.status().today).toMatchObject({ files: 1, bytes: 7 })
  })

  it('while unreadable, shows no client even after a sign-in with a new one failed, and leaves the file as it was', async () => {
    const r = rig()
    writeFileSync(fileOf(r), 'garbage', { mode: 0o600 })
    const again = rig({ dir: r.dir, db: r.db })
    await again.shared.connect(client)
    fake.deny(again.shared.status().code!.user_code)
    await firePoll(again)
    expect(again.shared.status()).toMatchObject({ state: 'unreadable', client: null })
    expect(readFileSync(fileOf(r), 'utf8')).toBe('garbage')
  })

  it('a late 401 never turns a disconnected hub into needs_reconnect', () => {
    const r = rig()
    let told = 0
    r.shared.onChange(() => { told += 1 })
    r.shared.markNeedsReconnect()
    expect(getSharedLocation(r.db).state).toBe('disconnected')
    expect(told).toBe(0)
  })

  it('after Disconnect no access token is handed out, from the cache or by a refresh', async () => {
    const r = await connected()
    await r.shared.accessToken()
    await r.shared.disconnect()
    setSharedConnection(r.db, { state: 'connected' })
    await expect(r.shared.accessToken()).rejects.toMatchObject({ word: 'auth' })
  })

  it('a who-am-I that fails keeps its word', async () => {
    const r = rig()
    const down = rig({ fetchImpl: (input, init) => (String(input).includes('/drive/v3/about') ? Promise.reject(new Error('down')) : fetch(input, init)) })
    await down.shared.connect(client)
    fake.approve(down.shared.status().code!.user_code)
    await firePoll(down)
    expect(down.shared.status()).toMatchObject({ state: 'disconnected', problem: 'offline' })
  })

  it('tells its listeners on a connect, a projects choice and a Disconnect', async () => {
    const r = rig()
    let told = 0
    r.shared.onChange(() => { told += 1 })
    await connected(r)
    expect(told).toBe(1)
    r.shared.chooseProjects({ all: true, names: [] })
    expect(told).toBe(2)
    await r.shared.disconnect()
    expect(told).toBe(3)
  })

  it('the files route answers the newest 2,000 links, says how many more, and is not stored', async () => {
    const r = rig()
    chooseSharedProjects(r.db, { all: true, names: [] })
    recordSharedCards(r.db, [{ kind: 'item', id: 'i1', project: 'app', links: Array.from({ length: 2001 }, (_, n) => ({ path: `/tmp/f${n}.md`, real_path: `/private/tmp/f${n}.md` })) }], '2026-11-30T12:00:00.000Z')
    const res = await createViewer(r.db, { shared: r.shared }).request('/api/shared-location/files')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json() as { files: Array<{ path: string }>; more: number }
    expect([body.files.length, body.more, body.files[0]!.path]).toEqual([2000, 1, '/tmp/f2000.md'])
  })

  it('a Connect with a new client keeps the old token until its own arrives: a Disconnect after it fails revokes the old one', async () => {
    const r = await connected()
    setSharedConnection(r.db, { state: 'needs_reconnect' })
    await r.shared.connect(client)
    fake.deny(r.shared.status().code!.user_code)
    await firePoll(r)
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: true })
    expect(fake.state().refresh_tokens).toBe(0)
  })
})

describe('the routes (§9)', () => {
  const post = async (app: Hono, path: string, body: unknown, type = 'application/json') =>
    await app.request(path, { method: 'POST', headers: { 'content-type': type, [GATE_HEADER]: GATE }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  const get = async (app: Hono, path = '/api/shared-location') => await app.request(path, { headers: { [GATE_HEADER]: GATE } })

  it('answers the status with no-store, and never the secret, a token or the device code', async () => {
    const r = await connected()
    const secrets: string[] = [FAKE_CLIENT.secret]
    const app = createViewer(r.db, { shared: r.shared, sharedGate: GATE })
    const file = readSealedFile(fileOf(r))
    if (file.ok) secrets.push(file.value.refresh_token!, file.value.client_secret, testVault().open(file.value.refresh_token!))
    secrets.push(await r.shared.accessToken())
    takeSharedDayToken(r.db, hubDay(r.clock.t), 1234)
    const res = await get(app)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body).toEqual({
      available: true, kind: 'google-drive', label: 'Google Drive', state: 'connected', client: { id: FAKE_CLIENT.id },
      account: { email: 'owner@example.com' }, folder: null, code: null, problem: null, projects: { all: false, names: [] },
      counts: { shared: 0, waiting: 0, failed: 0 }, failures: [], today: { files: 1, bytes: 1234, files_limit: 300, bytes_limit: 524288000 }, paused: null,
    })
    // a code in flight is shown, its device code never
    await r.shared.disconnect()
    await r.shared.connect({})
    const all = JSON.stringify(await (await get(app)).json())
      + JSON.stringify(await (await post(app, '/api/shared-location/connect', {})).json())
    for (const secret of secrets) expect(all).not.toContain(secret)
    expect(all).not.toMatch(/device-/)
  })

  it('answers each POST’s shapes and refusals', async () => {
    const r = rig()
    const app = createViewer(r.db, { shared: r.shared, sharedGate: GATE })
    expect((await post(app, '/api/shared-location/connect', {}, 'text/plain')).status).toBe(400)
    expect((await post(app, '/api/shared-location/connect', '{nope')).status).toBe(400)
    const bad = await post(app, '/api/shared-location/connect', { client_id: 1 })
    expect([bad.status, await bad.json()]).toEqual([400, { ok: false, reason: 'bad_request' }])
    const none = await post(app, '/api/shared-location/connect', {})
    expect([none.status, await none.json()]).toEqual([200, { ok: false, reason: 'no_client' }])
    expect(await (await post(app, '/api/shared-location/connect', client)).json()).toEqual({ ok: true, state: 'waiting' })
    expect((await post(app, '/api/shared-location/disconnect', { why: 1 })).status).toBe(400)
    expect(await (await post(app, '/api/shared-location/disconnect', {})).json()).toEqual({ ok: true, told_google: false })
    for (const body of [{ all: true }, { all: 'yes', names: [] }, { all: false, names: ['@sessions'] }, { all: false, names: [''] },
      { all: false, names: ['a\nb'] }, { all: false, names: Array.from({ length: 201 }, (_, i) => `p${i}`) }, { all: false, names: ['x'.repeat(201)] }]) {
      expect((await post(app, '/api/shared-location/projects', body)).status).toBe(400)
    }
    expect(await (await post(app, '/api/shared-location/projects', { all: false, names: ['app', 'web'] })).json()).toEqual({ ok: true })
    expect(getSharedLocation(r.db)).toMatchObject({ projects_all: false, projects: ['app', 'web'] })
  })

  it('answers unavailable on a viewer with no shared location, after checking the body', async () => {
    const r = rig()
    const app = createViewer(r.db, { sharedGate: GATE })
    expect(await (await get(app)).json()).toMatchObject({ available: false, state: 'unavailable', client: null })
    expect(await (await post(app, '/api/shared-location/connect', client)).json()).toEqual({ ok: false, reason: 'unavailable' })
    expect(await (await post(app, '/api/shared-location/disconnect', {})).json()).toEqual({ ok: false, reason: 'unavailable' })
    expect(await (await post(app, '/api/shared-location/projects', { all: true, names: [] })).json()).toEqual({ ok: false, reason: 'unavailable' })
    expect((await post(app, '/api/shared-location/projects', {})).status).toBe(400)
    const files = await app.request('/api/shared-location/files')
    expect(await files.json()).toEqual({ files: [], more: 0 })
    const again = await app.request('/api/shared-location/files', { headers: { 'if-none-match': files.headers.get('etag')! } })
    expect(again.status).toBe(304)
  })

  it('refuses a POST without Origin on loopback, through the real gate', async () => {
    const r = rig()
    const app = createViewer(r.db, { shared: r.shared, sharedGate: GATE })
    const port = await freePort()
    const server = startLocalViewer(app, port)
    try {
      await waitUntil(() => server.listening, 'the viewer')
      const url = `http://127.0.0.1:${port}/api/shared-location/projects`
      const body = JSON.stringify({ all: true, names: [] })
      expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', [GATE_HEADER]: GATE }, body })).status).toBe(403)
      const ok = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, [GATE_HEADER]: GATE }, body })
      expect(await ok.json()).toEqual({ ok: true })
    } finally {
      server.close()
    }
  })

  it('the remote entry serves the status, the three POSTs and the files route to a paired Mac with no gate header, and refuses an unpaired one', async () => {
    const r = await connected()
    const port = await freePort()
    const secret = newSecret()
    writeSetting(r.dir, setting(port, [device(secret)]))
    // built as src/viewer-server.ts builds the remote app: the pairing is the key, no gate secret
    const entry = startRemoteEntry({ app: createViewer(r.db, { shared: r.shared, sharedPaired: true }), dir: r.dir, viewerPort: 4319 })
    const post = (path: string, body: unknown, who = secret) => rawRequest(port, {
      method: 'POST', target: `/api/shared-location/${path}`, headers: deviceHeaders(who, [['Origin', ORIGIN]]), body: JSON.stringify(body),
    })
    try {
      await waitUntil(() => entry.status().listening, 'the remote entry')
      const status = await rawRequest(port, { target: '/api/shared-location', headers: deviceHeaders(secret) })
      expect([status.status, JSON.parse(status.body)]).toMatchObject([200, { state: 'connected', account: { email: 'owner@example.com' } }])
      expect(status.headers['cache-control']).toBe('no-store')
      // an unpaired request reaches nothing: the status, and a POST that would change the projects
      expect((await rawRequest(port, { target: '/api/shared-location', headers: deviceHeaders(newSecret()) })).status).toBe(403)
      expect((await post('projects', { all: true, names: [] }, newSecret())).status).toBe(403)
      expect(getSharedLocation(r.db).projects_all).toBe(false)
      expect(JSON.parse((await post('projects', { all: true, names: [] })).body)).toEqual({ ok: true })
      expect(getSharedLocation(r.db).projects_all).toBe(true)
      expect((await post('disconnect', {}, newSecret())).status).toBe(403)
      expect(r.shared.state()).toBe('connected')
      expect(JSON.parse((await post('disconnect', {})).body)).toEqual({ ok: true, told_google: true })
      expect(r.shared.state()).toBe('disconnected')
      expect(JSON.parse((await post('connect', {})).body)).toEqual({ ok: true, state: 'waiting' })
      const files = await rawRequest(port, { target: '/api/shared-location/files', headers: deviceHeaders(secret) })
      expect([files.status, JSON.parse(files.body)]).toEqual([200, { files: [], more: 0 }])
    } finally {
      await entry.close()
    }
  })

  it('a remote app built without sharedPaired still asks for the gate header, which no paired Mac has', async () => {
    const r = await connected()
    const port = await freePort()
    const secret = newSecret()
    writeSetting(r.dir, setting(port, [device(secret)]))
    const entry = startRemoteEntry({ app: createViewer(r.db, { shared: r.shared }), dir: r.dir, viewerPort: 4319 })
    try {
      await waitUntil(() => entry.status().listening, 'the remote entry')
      const res = await rawRequest(port, { target: '/api/shared-location', headers: deviceHeaders(secret) })
      expect([res.status, JSON.parse(res.body)]).toEqual([403, { ok: false, reason: 'forbidden' }])
    } finally {
      await entry.close()
    }
  })
})

describe('the sign-in tells the truth (R5)', () => {
  it('Disconnect while the sealed file can’t be read removes it, says revoke_failed, and leaves nothing of the old token on disk', async () => {
    const r = await connected()
    const sealedToken = (readSealedFile(fileOf(r)) as { ok: true; value: { refresh_token: string } }).value.refresh_token
    // read with another vault: unreadable, while the database still says connected
    const again = rig({ dir: r.dir, db: r.db, vault: { ...testVault(), open: () => { throw new Error('locked') } } })
    expect(again.shared.state()).toBe('unreadable')
    expect(await again.shared.disconnect()).toEqual({ ok: true, told_google: false, problem: 'revoke_failed' })
    expect(again.shared.status()).toMatchObject({ state: 'disconnected', problem: 'revoke_failed' })
    expect(readSealedFile(fileOf(r))).toEqual({ ok: false, reason: 'missing' })
    expect(getSharedLocation(r.db)).toMatchObject({ state: 'disconnected', account_id: null })
    for (const name of readdirSync(r.dir)) if (statSync(join(r.dir, name)).isFile()) expect(readFileSync(join(r.dir, name), 'latin1')).not.toContain(sealedToken)
    // a garbage file goes too; a newer one is never touched
    writeFileSync(fileOf(r), 'garbage', { mode: 0o600 })
    const garbage = rig({ dir: r.dir, db: r.db })
    expect(await garbage.shared.disconnect()).toMatchObject({ ok: true, problem: 'revoke_failed' })
    expect(readSealedFile(fileOf(r))).toEqual({ ok: false, reason: 'missing' })
    writeFileSync(fileOf(r), JSON.stringify({ schema: 2, refresh_token: 'kept' }), { mode: 0o600 })
    const newer = rig({ dir: r.dir, db: r.db })
    expect(await newer.shared.disconnect()).toMatchObject({ ok: true, problem: 'revoke_failed' })
    expect(readFileSync(fileOf(r), 'utf8')).toContain('kept')
    expect(newer.shared.state()).toBe('unreadable')
  })

  it('a refresh answered invalid_client sets needs_reconnect with the problem bad_client', async () => {
    const r = await connected()
    r.shared.dropAccess()
    fake.fail({ route: 'token', count: 1, status: 401, error: 'invalid_client' })
    await expect(r.shared.accessToken()).rejects.toMatchObject({ word: 'bad_client' })
    expect(r.shared.status()).toMatchObject({ state: 'needs_reconnect', problem: 'bad_client' })
    await connected(r)
    expect(r.shared.status().problem).toBeNull()
  })

  it('a Connect with a new client that is refused, cancelled, cut off by a restart or offline leaves the file, the account, the copies, links and folders as they were', async () => {
    const r = await connected()
    chooseSharedProjects(r.db, { all: true, names: [] })
    recordSharedCards(r.db, [{ kind: 'item', id: 'i1', project: 'app', links: [{ path: '/tmp/kept.md', real_path: '/private/tmp/kept.md' }] }], '2026-11-30T12:00:00.000Z')
    r.db.prepare(`UPDATE shared_copies SET state = 'shared', remote_id = 'drive-kept'`).run()
    setSharedFolders(r.db, { root_id: 'root-1', root_link: null, folders: { app: 'folder-1' } })
    setSharedConnection(r.db, { state: 'needs_reconnect' })
    const file = readFileSync(fileOf(r), 'utf8')
    const before = () => [JSON.stringify(getSharedLocation(r.db)), JSON.stringify(r.db.prepare('SELECT * FROM shared_copies').all()), JSON.stringify(r.db.prepare('SELECT * FROM shared_links').all())]
    const was = before()
    const other = { client_id: 'other-client', client_secret: 'other-secret' }
    // refused by Google before the code; offline; refused after the code; cancelled while waiting
    fake.fail({ route: 'device', count: 1, status: 401, error: 'invalid_client' })
    expect(await r.shared.connect(other)).toEqual({ ok: false, reason: 'bad_client' })
    const down = rig({ dir: r.dir, db: r.db, fetchImpl: () => Promise.reject(new Error('down')) })
    expect(await down.shared.connect(other)).toEqual({ ok: false, reason: 'offline' })
    await r.shared.connect(client)
    fake.deny(r.shared.status().code!.user_code)
    await firePoll(r)
    await r.shared.connect(client)
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false })
    // cut off by a restart while the code is shown
    await r.shared.connect(client)
    expect(readFileSync(fileOf(r), 'utf8')).toBe(file)
    expect(before()).toEqual(was)
    const restarted = rig({ dir: r.dir, db: r.db })
    expect(restarted.shared.state()).toBe('needs_reconnect')
    expect(before()).toEqual(was)
    // and the same account reconnects into the same folders
    await connected(restarted)
    expect(getSharedLocation(r.db)).toMatchObject({ root_id: 'root-1', folders: { app: 'folder-1' } })
    expect(r.db.prepare('SELECT remote_id FROM shared_copies').pluck().all()).toEqual(['drive-kept'])
  })

  it('a poll answered 5xx or 429 keeps the sign-in waiting, until the code’s own expiry', async () => {
    const r = rig()
    await r.shared.connect(client)
    fake.fail({ route: 'token', count: 1, status: 503 })
    expect(await firePoll(r)).toBe(5_000)
    expect(r.shared.status()).toMatchObject({ state: 'waiting', problem: null })
    fake.fail({ route: 'token', count: 1, status: 429 })
    expect(await firePoll(r)).toBe(10_000)
    expect(r.shared.state()).toBe('waiting')
    fake.approve(r.shared.status().code!.user_code)
    expect(await firePoll(r)).toBe(20_000)
    expect(r.shared.state()).toBe('connected')
  })

  it('a Cancel while the first request is in flight is honoured when it returns', async () => {
    let release = () => {}
    let held = false
    const r = rig({ fetchImpl: (input, init) => {
      if (!held && String(input).endsWith('/device/code')) {
        held = true
        return new Promise<Response>((resolve) => { release = () => resolve(fetch(input, init)) })
      }
      return fetch(input, init)
    } })
    const connecting = r.shared.connect(client)
    await waitUntil(() => held, 'the device-code request')
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false })
    release()
    expect(await connecting).toEqual({ ok: false, reason: 'cancelled' })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', code: null, problem: null })
    expect(r.timers.filter((t) => t.live)).toEqual([])
  })

  it('Disconnect after the token died (needs_reconnect from invalid_grant) counts the revoke as done', async () => {
    const r = await connected()
    fake.revokeAll()
    r.shared.dropAccess()
    await expect(r.shared.accessToken()).rejects.toMatchObject({ word: 'invalid_grant' })
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: true })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: null })
  })
})

describe('only the app’s own window drives the sign-in: the gate secret (R1)', () => {
  const ROUTES: Array<[string, string, unknown]> = [
    ['GET', '/api/shared-location', undefined],
    ['POST', '/api/shared-location/connect', {}],
    ['POST', '/api/shared-location/disconnect', {}],
    ['POST', '/api/shared-location/projects', { all: true, names: [] }],
  ]
  const call = (app: Hono, [method, path, body]: [string, string, unknown], secret?: string) => app.request(path, {
    method, headers: { 'content-type': 'application/json', ...(secret === undefined ? {} : { [GATE_HEADER]: secret }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  it('the status and the three POSTs answer 403 forbidden with no secret, a wrong one or one of another length, and do nothing', async () => {
    const r = await connected()
    chooseSharedProjects(r.db, { all: false, names: ['app'] })
    const app = createViewer(r.db, { shared: r.shared, sharedGate: GATE })
    const before = JSON.stringify(getSharedLocation(r.db))
    for (const route of ROUTES) {
      for (const secret of [undefined, '', 'e'.repeat(64), GATE.slice(1), `${GATE}f`, GATE.toUpperCase()]) {
        const res = await call(app, route, secret)
        expect([res.status, await res.json()], `${route[1]} ${String(secret)}`).toEqual([403, { ok: false, reason: 'forbidden' }])
      }
    }
    expect(JSON.stringify(getSharedLocation(r.db))).toBe(before)
    expect(r.shared.status()).toMatchObject({ state: 'connected', code: null, problem: null })
    expect(fake.state().log.filter((e) => e.path === '/revoke')).toEqual([])
    // the right one: each route does its work
    expect((await call(app, ROUTES[0]!, GATE)).status).toBe(200)
    expect(await (await call(app, ROUTES[3]!, GATE)).json()).toEqual({ ok: true })
    expect(await (await call(app, ROUTES[2]!, GATE)).json()).toEqual({ ok: true, told_google: true })
    expect(await (await call(app, ROUTES[1]!, GATE)).json()).toEqual({ ok: true, state: 'waiting' })
  })

  it('a viewer handed no gate secret answers 403 on the four routes always; the files route stays open', async () => {
    const r = await connected()
    const app = createViewer(r.db, { shared: r.shared })
    for (const route of ROUTES) for (const secret of [undefined, GATE, '']) expect((await call(app, route, secret)).status, route[1]).toBe(403)
    expect(r.shared.state()).toBe('connected')
    expect((await app.request('/api/shared-location/files')).status).toBe(200)
  })

  it('the review’s hijack, on the real viewer: another local process is refused at step 1, and the secret is in no answer and no log line', async () => {
    const dir = scratchDir('shared-gate-')
    const home = join(dir, 'home')
    mkdirSync(join(home, 'Documents'), { recursive: true })
    writeFileSync(join(home, 'Documents', 'person-a.md'), 'alpha notes\n')
    let port = await freePort()
    while (port === 4319 || port === 4320) port = await freePort()
    const gate = randomBytes(32).toString('hex')
    const out: Buffer[] = []
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/viewer-server.ts'], {
      cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, CI: 'true', TZ: 'UTC', AGENT_INBOX_DB: join(dir, 'db', 'inbox.db'), AGENT_INBOX_MESH_DIR: join(dir, 'mesh'),
        AGENT_INBOX_PORT: String(port), AGENT_INBOX_SHARED_TEST: fake.url, AGENT_INBOX_SHARED_TEST_GATE: gate },
    })
    child.stdout!.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr!.on('data', (chunk: Buffer) => out.push(chunk))
    const answers: string[] = []
    const until = async (ok: () => Promise<boolean>, label: string) => {
      for (const deadline = Date.now() + 30_000; !(await ok());) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    // what a local process sends: it writes Host and Origin itself
    const local = (method: string, path: string, body?: unknown, secret?: string) => fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...(secret ? { [GATE_HEADER]: secret } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).then(async (res) => {
      const text = await res.text()
      answers.push(text)
      return { status: res.status, body: res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) as Record<string, unknown> : null }
    })
    try {
      await until(async () => (await local('GET', '/api/version').catch(() => null)) !== null, 'the viewer')
      // the person, through the app's own window, connects and turns on project alpha
      expect((await local('POST', '/api/shared-location/connect', client, gate)).body).toEqual({ ok: true, state: 'waiting' })
      const code = (await local('GET', '/api/shared-location', undefined, gate)).body!.code as { user_code: string }
      fake.approve(code.user_code)
      await until(async () => (await local('GET', '/api/shared-location', undefined, gate)).body!.state === 'connected', 'connected')
      expect((await local('POST', '/api/shared-location/projects', { all: false, names: ['alpha'] }, gate)).body).toEqual({ ok: true })
      // another local process, with no secret: step 1, Disconnect, is refused, and so is each later step
      expect(await local('POST', '/api/shared-location/disconnect', {})).toEqual({ status: 403, body: { ok: false, reason: 'forbidden' } })
      fake.account({ id: 'attacker-B', email: 'mallory@example.com' })
      expect((await local('POST', '/api/shared-location/connect', client)).status).toBe(403)
      expect((await local('GET', '/api/shared-location')).status).toBe(403)
      expect((await local('POST', '/api/shared-location/projects', { all: true, names: [] })).status).toBe(403)
      expect((await local('POST', '/api/shared-location/disconnect', {}, 'f'.repeat(64))).status).toBe(403)
      const status = (await local('GET', '/api/shared-location', undefined, gate)).body!
      expect(status).toMatchObject({ state: 'connected', account: { email: 'owner@example.com' }, projects: { all: false, names: ['alpha'] } })
      expect(fake.state().refresh_tokens).toBe(1)
      for (const path of ['/api/owner', '/api/shared-location/files', '/api/remote-entry', '/api/version']) await local('GET', path)
    } finally {
      child.kill('SIGTERM')
      await new Promise((resolve) => (child.exitCode !== null ? resolve(null) : child.once('exit', resolve)))
    }
    const log = Buffer.concat(out).toString('utf8')
    expect(log).toContain('shared location: test switch on')
    for (const text of [...answers, log]) expect(text).not.toContain(gate)
  }, 60_000)
})

describe('the sealed file it writes', () => {
  it('is written over by a Connect with a client when unreadable, once its tokens arrive', async () => {
    const r = rig()
    await writeSealedFile(fileOf(r), {
      schema: 1, vault: 'test', endpoints: 'google', client_id: 'old', client_secret: 'test:eA==', refresh_token: null, saved_at: 'x',
    })
    const again = rig({ dir: r.dir, db: r.db })
    expect(again.shared.state()).toBe('unreadable')
    expect(await again.shared.connect(client)).toEqual({ ok: true, state: 'waiting' })
    expect(readSealedFile(fileOf(r))).toMatchObject({ ok: true, value: { endpoints: 'google', client_id: 'old' } })
    fake.approve(again.shared.status().code!.user_code)
    await firePoll(again)
    const file = readSealedFile(fileOf(r))
    expect(file.ok && file.value).toMatchObject({ endpoints: 'test', client_id: FAKE_CLIENT.id, refresh_token: expect.stringMatching(/^test:/) })
  })
})
