// The shared location's service and routes (spec §5.1, §8.1, §9): the sign-in's state machine, the
// code the browser brings back, the sealed file, the access token and the five routes. Everything runs
// against the loopback stand-in for Google (test/fake-google.ts) with the test vault, in scratch
// folders; the clock and the expiry timer are injected. The sitting Mac's listener is a loopback port
// this file holds (startCatcher), so the stand-in's redirect lands on no other program.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { chooseSharedProjects, getSharedLocation, openDb, recordSharedCards, setSharedConnection, setSharedFolders, takeSharedDayToken } from '../src/store.js'
import { createSharedLocation, hubDay, type Schedule, type SharedLocation, type SharedStatus } from '../src/shared-location.js'
import { googleDrive, testEndpoints } from '../src/shared-google.js'
import type { SharedClient } from '../src/shared-provider.js'
import { SEALED_FILE, readSealedFile, testVault, writeSealedFile, type Vault } from '../src/shared-vault.js'
import { createViewer } from '../src/viewer.js'
import { startLocalViewer } from '../src/viewer-network.js'
import { startRemoteEntry } from '../src/viewer-remote.js'
import { FAKE_BUILT_IN, FAKE_CLIENT, signInThrough, startCatcher, startFakeGoogle, type FakeGoogle } from './fake-google.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'
import { ORIGIN, device, deviceHeaders, freePort, newSecret, rawRequest, setting, writeSetting } from './remote-fixtures.js'

const REPO = new URL('..', import.meta.url).pathname
let fake: FakeGoogle
let catcher: Awaited<ReturnType<typeof startCatcher>>
beforeAll(async () => {
  fake = await startFakeGoogle()
  catcher = await startCatcher()
})
afterAll(async () => {
  await fake.close()
  await catcher.close()
})

interface Rig { db: Database.Database; dir: string; shared: SharedLocation; timers: Array<{ fn: () => void; ms: number; live: boolean }>; clock: { t: number } }
const rigs: Rig[] = []
afterEach(() => {
  for (const rig of rigs.splice(0)) rig.db.close()
  removeScratchDirs()
})
beforeEach(async () => { await fetch(`${fake.url}/_reset`, { method: 'POST' }) })

function rig(over: { vault?: Vault | null; dir?: string; db?: Database.Database; fetchImpl?: typeof fetch; endpoints?: 'google' | 'test'; builtIn?: SharedClient | null } = {}): Rig {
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
    endpoints: over.endpoints ?? 'test', now: () => clock.t, schedule, builtIn: over.builtIn ?? null,
  })
  const made = { db, dir, shared, timers, clock }
  if (!over.db) rigs.push(made)
  return made
}

const client = { client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret }
const port = () => catcher.port
const REDIRECT = () => `http://127.0.0.1:${catcher.port}`
// the gate secret main hands the viewer, and the header the app's own window sends it in
const GATE = 'f'.repeat(64)
const GATE_HEADER = 'x-agent-inbox-shared'
const fileOf = (r: Rig) => join(r.dir, SEALED_FILE)
const TEN_MINUTES = 600_000

type Started = { ok: true; auth_url: string; expires_at: string }
/** Connect on the catcher's port; the answer must be a sign-in address. */
async function start(r: Rig, body: Record<string, unknown> = client): Promise<Started> {
  const started = await r.shared.connect({ redirect_port: port(), ...body })
  expect(started).toMatchObject({ ok: true, auth_url: expect.any(String) })
  return started as Started
}
/** The browser's part: the sign-in page on the stand-in, then Allow or Deny; what came back. */
async function browser(authUrl: string, how: 'approve' | 'deny' = 'approve'): Promise<Record<string, string>> {
  const page = await fetch(authUrl)
  expect(page.status, await page.text()).toBe(200)
  return Object.fromEntries(new URL((await fake[how](new URL(authUrl).searchParams.get('state')!))!).searchParams)
}
const stateOf = (started: Started) => new URL(started.auth_url).searchParams.get('state')!
const clientOf = (started: Started) => new URL(started.auth_url).searchParams.get('client_id')

async function connected(r: Rig = rig(), body: Record<string, unknown> = client): Promise<Rig> {
  const answer = await signInThrough(fake, r.shared, port(), body)
  expect(answer).toMatchObject({ state: 'connected' })
  expect(r.shared.state()).toBe('connected')
  return r
}

describe('the sign-in at start (§5.1)', () => {
  it('is unavailable with no vault: status from the database, every POST refused, nothing written', async () => {
    const r = rig({ vault: null })
    chooseSharedProjects(r.db, { all: false, names: ['app'] })
    expect(r.shared.state()).toBe('unavailable')
    expect(r.shared.status()).toMatchObject({ available: false, state: 'unavailable', projects: { all: false, names: ['app'] }, client: null, sign_in: null })
    expect(await r.shared.connect({ redirect_port: port(), ...client })).toEqual({ ok: false, reason: 'unavailable' })
    expect(await r.shared.finish({ state: 's', code: 'c' })).toEqual({ ok: false, reason: 'unavailable' })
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
    expect(again.shared.status().client).toEqual({ kind: 'own', id: FAKE_CLIENT.id })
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

  it('reads 3.2.0’s schema 1 file as the person’s own client: it refreshes, and Connect again needs no retyping', async () => {
    const r = await connected()
    const f = readSealedFile(fileOf(r))
    if (!f.ok || f.value.client.kind !== 'own') throw new Error('no own client')
    writeFileSync(fileOf(r), JSON.stringify({
      schema: 1, vault: f.value.vault, endpoints: f.value.endpoints, client_id: f.value.client.id, client_secret: f.value.client.secret,
      refresh_token: f.value.refresh_token, saved_at: f.value.saved_at,
    }), { mode: 0o600 })
    const again = rig({ dir: r.dir, db: r.db, builtIn: FAKE_BUILT_IN })
    expect(again.shared.status()).toMatchObject({ state: 'connected', client: { kind: 'own', id: FAKE_CLIENT.id }, built_in: true })
    again.shared.dropAccess()
    expect(await again.shared.accessToken()).toMatch(/^access-/)
    await again.shared.disconnect()
    // the own client in the file comes before the built-in one
    const started = await start(again, {})
    expect(clientOf(started)).toBe(FAKE_CLIENT.id)
    expect(await again.shared.finish(await browser(started.auth_url))).toMatchObject({ state: 'connected' })
    expect(JSON.parse(readFileSync(fileOf(r), 'utf8'))).toMatchObject({ schema: 2, client: { kind: 'own', id: FAKE_CLIENT.id } })
  })

  it('a sign-in with a built-in client, in a build that has none, asks to connect again; never a crash', async () => {
    const r = await connected(rig({ builtIn: FAKE_BUILT_IN }), {})
    const other = rig({ dir: r.dir, db: r.db })
    expect(other.shared.status()).toMatchObject({ state: 'needs_reconnect', client: { kind: 'built_in' }, built_in: false })
    expect(getSharedLocation(r.db).state).toBe('needs_reconnect')
    await expect(other.shared.accessToken()).rejects.toMatchObject({ word: 'auth' })
    expect(await other.shared.connect({ redirect_port: port() })).toEqual({ ok: false, reason: 'no_client' })
    // its token can still be revoked
    expect(await other.shared.disconnect()).toEqual({ ok: true, told_google: true })
    expect(fake.state().refresh_tokens).toBe(0)
  })
})

describe('Connect and finish (§5.1, §8.1)', () => {
  it('Connect answers the sign-in address and its end, and waits; finish with the code connects: token sealed in the file, then the database', async () => {
    const r = rig()
    const started = await start(r)
    expect(started).toEqual({ ok: true, auth_url: expect.stringMatching(new RegExp(`^${fake.url}/o/oauth2/v2/auth\\?`)), expires_at: new Date(r.clock.t + TEN_MINUTES).toISOString() })
    const query = new URL(started.auth_url).searchParams
    expect([query.get('client_id'), query.get('redirect_uri')]).toEqual([FAKE_CLIENT.id, REDIRECT()])
    // Connect makes no request to Google
    expect(fake.state().log).toEqual([])
    expect(r.shared.status()).toMatchObject({ state: 'waiting', problem: null })
    // exactly its end: nothing else of the sign-in
    expect(r.shared.status().sign_in).toEqual({ expires_at: started.expires_at })
    const back = await browser(started.auth_url)
    const status = await r.shared.finish(back)
    expect(status).toEqual(r.shared.status())
    expect(status).toMatchObject({ state: 'connected', account: { email: 'owner@example.com' }, sign_in: null, problem: null, client: { kind: 'own', id: FAKE_CLIENT.id }, built_in: false })
    const file = readSealedFile(fileOf(r))
    expect(file.ok && file.value).toMatchObject({ schema: 2, vault: 'test', endpoints: 'test', client: { kind: 'own', id: FAKE_CLIENT.id, secret: expect.stringMatching(/^test:/) } })
    expect(file.ok && file.value.refresh_token).toMatch(/^test:/)
    expect(getSharedLocation(r.db)).toMatchObject({ state: 'connected', account_id: 'perm-owner', account_email: 'owner@example.com' })
    expect(await r.shared.connect({ redirect_port: port() })).toEqual({ ok: false, reason: 'connected' })
    expect(fake.state().exchanges).toHaveLength(1)
  })

  it('which client: the one in the body, else the own one in the file, else the built-in one, else none', async () => {
    expect(await rig().shared.connect({ redirect_port: port() })).toEqual({ ok: false, reason: 'no_client' })
    const r = rig({ builtIn: FAKE_BUILT_IN })
    expect(r.shared.status()).toMatchObject({ built_in: true, client: null })
    const builtIn = await start(r, {})
    expect(clientOf(builtIn)).toBe(FAKE_BUILT_IN.id)
    expect(await r.shared.finish(await browser(builtIn.auth_url))).toMatchObject({ state: 'connected', client: { kind: 'built_in' }, built_in: true })
    // the file records the kind only: nothing of the built-in client
    expect(readSealedFile(fileOf(r))).toMatchObject({ ok: true, value: { client: { kind: 'built_in' } } })
    expect(readFileSync(fileOf(r), 'utf8')).not.toContain(FAKE_BUILT_IN.secret)
    expect(readFileSync(fileOf(r), 'utf8')).not.toContain(FAKE_BUILT_IN.id)
    // it refreshes with the built-in client
    r.shared.dropAccess()
    expect(await r.shared.accessToken()).toMatch(/^access-/)
    await r.shared.disconnect()
    // Connect again with no fields: the built-in client again
    expect(clientOf(await start(r, {}))).toBe(FAKE_BUILT_IN.id)
    // the body's own client
    const own = await start(r, client)
    expect(clientOf(own)).toBe(FAKE_CLIENT.id)
    expect(await r.shared.finish(await browser(own.auth_url))).toMatchObject({ state: 'connected', client: { kind: 'own', id: FAKE_CLIENT.id } })
    await r.shared.disconnect()
    // then the own client in the file, with no retyping
    expect(clientOf(await start(r, {}))).toBe(FAKE_CLIENT.id)
  })

  // Fix round 1, item 2: the page asks for the built-in client by name, so a saved own client never hides it.
  it('client "built_in" picks the built-in client even with an own client on file, and is no_client in a build with none', async () => {
    const r = rig({ builtIn: FAKE_BUILT_IN })
    const own = await start(r, client)
    expect(await r.shared.finish(await browser(own.auth_url))).toMatchObject({ state: 'connected', client: { kind: 'own', id: FAKE_CLIENT.id } })
    await r.shared.disconnect()
    expect(r.shared.status()).toMatchObject({ client: { kind: 'own', id: FAKE_CLIENT.id }, built_in: true })
    // neither choice: the sealed own client
    expect(clientOf(await start(r, {}))).toBe(FAKE_CLIENT.id)
    // choice 2: the built-in one, by name
    const builtIn = await start(r, { client: 'built_in' })
    expect(clientOf(builtIn)).toBe(FAKE_BUILT_IN.id)
    expect(await r.shared.finish(await browser(builtIn.auth_url))).toMatchObject({ state: 'connected', client: { kind: 'built_in' } })
    expect(readSealedFile(fileOf(r))).toMatchObject({ ok: true, value: { client: { kind: 'built_in' } } })
    await r.shared.disconnect()
    // neither choice now: the sealed built-in client
    expect(clientOf(await start(r, {}))).toBe(FAKE_BUILT_IN.id)

    // a build with no built-in client: by name it is no_client, and the sealed own client is not used instead
    const none = rig()
    const theirs = await start(none, client)
    await none.shared.finish(await browser(theirs.auth_url))
    await none.shared.disconnect()
    expect(await none.shared.connect({ redirect_port: port(), client: 'built_in' })).toEqual({ ok: false, reason: 'no_client' })
    expect(none.shared.status()).toMatchObject({ state: 'disconnected', problem: 'no_client' })
    expect(clientOf(await start(none, {}))).toBe(FAKE_CLIENT.id)
  })

  it('a sign-in runs out after 10 minutes: expired, and a late finish is stale with no exchange', async () => {
    const r = rig()
    const started = await start(r)
    const back = await browser(started.auth_url)
    expect(r.timers.filter((t) => t.live).map((t) => t.ms)).toEqual([TEN_MINUTES])
    r.clock.t += TEN_MINUTES - 1
    expect(r.shared.state()).toBe('waiting')
    r.clock.t += 1
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: 'expired', sign_in: null })
    expect(await r.shared.finish(back)).toEqual({ ok: false, reason: 'stale' })
    expect(fake.state().exchanges).toEqual([])
    // the expiry timer ends one too, and only its own
    const second = await start(r)
    const third = await start(r)
    expect(r.timers.filter((t) => t.live)).toHaveLength(1)
    for (const timer of r.timers) timer.fn()
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: 'expired' })
    expect(await r.shared.finish(await browser(third.auth_url))).toEqual({ ok: false, reason: 'stale' })
    expect(stateOf(second)).not.toBe(stateOf(third))
  })

  it('a finish with a foreign, replaced or repeated state is stale: no exchange, and the pending sign-in survives', async () => {
    const r = rig()
    const first = await start(r)
    const firstBack = await browser(first.auth_url)
    // a second Connect replaces the first
    const second = await start(r)
    expect(stateOf(second)).not.toBe(stateOf(first))
    expect(await r.shared.finish(firstBack)).toEqual({ ok: false, reason: 'stale' })
    expect(await r.shared.finish({ state: 'x'.repeat(43), code: firstBack.code })).toEqual({ ok: false, reason: 'stale' })
    expect(await r.shared.finish({ state: stateOf(second).slice(1), code: firstBack.code })).toEqual({ ok: false, reason: 'stale' })
    expect(await r.shared.finish({ state: stateOf(first), error: 'access_denied' })).toEqual({ ok: false, reason: 'stale' })
    expect(fake.state().exchanges).toEqual([])
    expect(r.shared.status()).toMatchObject({ state: 'waiting', sign_in: { expires_at: second.expires_at }, problem: null })
    const back = await browser(second.auth_url)
    // twice at once: one exchange
    const [a, b] = await Promise.all([r.shared.finish(back), r.shared.finish(back)])
    expect([a, b]).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'connected' }), { ok: false, reason: 'stale' }]))
    expect(await r.shared.finish(back)).toEqual({ ok: false, reason: 'stale' })
    expect(fake.state().exchanges).toHaveLength(1)
    expect(fake.state().refresh_tokens).toBe(1)
  })

  it.each([
    ['denied', async (r: Rig, s: Started) => r.shared.finish(await browser(s.auth_url, 'deny'))],
    ['refused', async (r: Rig, s: Started) => r.shared.finish({ state: stateOf(s), error: 'server_error' })],
    ['expired', async (r: Rig, s: Started) => { const back = await browser(s.auth_url); fake.expire(); return r.shared.finish(back) }],
    ['bad_client', async (r: Rig, s: Started) => { const back = await browser(s.auth_url); fake.fail({ route: 'token', count: 1, status: 401, error: 'invalid_client' }); return r.shared.finish(back) }],
    ['blocked', async (r: Rig, s: Started) => { const back = await browser(s.auth_url); fake.fail({ route: 'token', count: 1, status: 400, error: 'admin_policy_enforced' }); return r.shared.finish(back) }],
    ['blocked', async (r: Rig, s: Started) => { const back = await browser(s.auth_url); fake.fail({ route: 'token', count: 1, status: 403, error: 'org_internal' }); return r.shared.finish(back) }],
    ['no_lasting_signin', async (r: Rig, s: Started) => { const back = await browser(s.auth_url); fake.fail({ route: 'token', count: 1, refresh_token: null }); return r.shared.finish(back) }],
    ['no_lasting_signin', async (r: Rig, s: Started) => { const back = await browser(s.auth_url); fake.fail({ route: 'token', count: 1, scope: 'https://www.googleapis.com/auth/drive' }); return r.shared.finish(back) }],
    ['busy', async (r: Rig, s: Started) => { const back = await browser(s.auth_url); fake.fail({ route: 'token', count: 1, status: 503 }); return r.shared.finish(back) }],
  ])('ends a sign-in with %s, in the state before Connect, with nothing sealed', async (word, act) => {
    const r = rig()
    const status = await act(r, await start(r))
    expect(status).toMatchObject({ state: 'disconnected', problem: word, sign_in: null })
    expect(status).toEqual(r.shared.status())
    expect(getSharedLocation(r.db).state).toBe('disconnected')
    expect(readSealedFile(fileOf(r))).toEqual({ ok: false, reason: 'missing' })
  })

  // Fix round 1, item 3 (pins): a token that cannot be kept is not left live at Google.
  it('revokes the received token when sealing it fails, and when a newer file appeared meanwhile', async () => {
    let failSeal = false
    const vault = testVault()
    const r = rig({ vault: { ...vault, seal: (text: string) => { if (failSeal) throw new Error('locked'); return vault.seal(text) } } })
    const started = await start(r)
    const back = await browser(started.auth_url)
    failSeal = true
    expect(await r.shared.finish(back)).toMatchObject({ state: 'disconnected', problem: 'no_keychain' })
    await waitUntil(() => fake.state().log.some((e) => e.path === '/revoke'), 'the revoke')
    await waitUntil(() => fake.state().refresh_tokens === 0, 'no live token')
    expect(readSealedFile(fileOf(r))).toEqual({ ok: false, reason: 'missing' })

    await fetch(`${fake.url}/_reset`, { method: 'POST' })
    const newer = rig()
    const second = await start(newer)
    const came = await browser(second.auth_url)
    writeFileSync(fileOf(newer), JSON.stringify({ schema: 3 }), { mode: 0o600 })
    expect(await newer.shared.finish(came)).toMatchObject({ state: 'disconnected', problem: 'newer_file' })
    await waitUntil(() => fake.state().log.some((e) => e.path === '/revoke'), 'the revoke')
    await waitUntil(() => fake.state().refresh_tokens === 0, 'no live token')
    expect(JSON.parse(readFileSync(fileOf(newer), 'utf8'))).toEqual({ schema: 3 })
  })

  it('a finish that brings back an error asks Google nothing', async () => {
    const r = rig()
    const started = await start(r)
    expect(await r.shared.finish({ state: stateOf(started), error: 'access_denied' })).toMatchObject({ state: 'disconnected', problem: 'denied' })
    expect(fake.state().log.filter((e) => e.path === '/token')).toEqual([])
  })

  it.each([
    ['refused', () => fake.account({ id: null, email: null })],
    ['other_account', () => fake.account({ id: 'perm-other', email: 'other@example.com' })],
  ])('revokes and drops a token whose account check fails with %s', async (word, act) => {
    const r = await connected()
    setSharedConnection(r.db, { state: 'needs_reconnect' })
    const again = rig({ dir: r.dir, db: r.db })
    const started = await start(again, {})
    act()
    await again.shared.finish(await browser(started.auth_url))
    await waitUntil(() => fake.state().log.some((e) => e.path === '/revoke'), 'the revoke')
    expect(again.shared.status()).toMatchObject({ state: 'needs_reconnect', problem: word })
    expect(getSharedLocation(r.db)).toMatchObject({ state: 'needs_reconnect', account_id: 'perm-owner' })
    // the first sign-in's token is the only one left
    await waitUntil(() => fake.state().refresh_tokens === 1, 'one token left')
  })

  it('cancels a waiting sign-in with Disconnect: the state before Connect, no problem, and a late finish is stale', async () => {
    const r = rig()
    const started = await start(r)
    const back = await browser(started.auth_url)
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: null, sign_in: null })
    expect(r.timers.filter((t) => t.live)).toEqual([])
    expect(await r.shared.finish(back)).toEqual({ ok: false, reason: 'stale' })
    expect(r.shared.state()).toBe('disconnected')
    expect(fake.state().exchanges).toEqual([])
  })

  it('keeps an unreadable state through a sign-in that fails, and leaves it on one that connects', async () => {
    const r = rig()
    writeFileSync(fileOf(r), 'garbage', { mode: 0o600 })
    const again = rig({ dir: r.dir, db: r.db })
    expect(again.shared.state()).toBe('unreadable')
    expect(await again.shared.connect({ redirect_port: port() })).toEqual({ ok: false, reason: 'no_client' })
    const started = await start(again)
    await again.shared.finish(await browser(started.auth_url, 'deny'))
    expect(again.shared.status()).toMatchObject({ state: 'unreadable', problem: 'denied' })
    await connected(again)
  })
})

describe('Connect and finish refusals (§9.3)', () => {
  it.each([
    ['bad_client_id', { client_id: 'not a client', client_secret: 'x' }],
    ['bad_client_secret', { client_id: FAKE_CLIENT.id, client_secret: 'has space' }],
    ['bad_client_secret', { client_id: FAKE_CLIENT.id, client_secret: '' }],
    ['no_client', {}],
  ])('answers %s, keeps the state and sets the problem', async (reason, body) => {
    const r = rig()
    expect(await r.shared.connect({ redirect_port: port(), ...body })).toEqual({ ok: false, reason })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: reason })
  })

  it('answers bad_request for a malformed Connect body, and sets no problem', async () => {
    const r = rig({ builtIn: FAKE_BUILT_IN })
    for (const body of [null, [], 'x', {}, client, { redirect_port: 1023 }, { redirect_port: 65536 }, { redirect_port: '4000' }, { redirect_port: 4000.5 }, { redirect_port: -1 },
      { redirect_port: 4000, client_id: FAKE_CLIENT.id }, { redirect_port: 4000, client_secret: 'x' }, { redirect_port: 4000, client_id: 1, client_secret: 'x' },
      { redirect_port: 4000, extra: 1 }, { ...client, redirect_port: 4000, extra: 1 }, { redirect_port: 4000, client_id: 'a'.repeat(2001), client_secret: 'x' },
      // at most one client choice, and "built_in" is the only named one
      { ...client, redirect_port: 4000, client: 'built_in' }, { redirect_port: 4000, client_id: FAKE_CLIENT.id, client: 'built_in' },
      { redirect_port: 4000, client: 'own' }, { redirect_port: 4000, client: 'BUILT_IN' }, { redirect_port: 4000, client: '' },
      { redirect_port: 4000, client: true }, { redirect_port: 4000, client: null }, { redirect_port: 4000, client: { kind: 'built_in' } }]) {
      expect(await r.shared.connect(body), JSON.stringify(body)).toEqual({ ok: false, reason: 'bad_request' })
    }
    expect(r.shared.status()).toMatchObject({ problem: null, state: 'disconnected' })
    for (const ok of [1024, 65535]) expect(await r.shared.connect({ redirect_port: ok }), String(ok)).toMatchObject({ ok: true })
  })

  it('answers bad_request for a malformed finish body', async () => {
    const r = rig()
    const started = await start(r)
    const state = stateOf(started)
    for (const body of [null, [], 'x', {}, { state }, { code: 'c' }, { state, code: 'c', error: 'e' }, { state, code: 'c', extra: 1 }, { state, code: 1 }, { state: 1, code: 'c' },
      { state, code: '' }, { state, code: 'a b' }, { state, code: 'x'.repeat(513) }, { state, code: 'é' }, { state: '', code: 'c' }, { state: `${state}+`, code: 'c' },
      { state: 's'.repeat(129), code: 'c' }, { state, error: '' }, { state, error: 'x'.repeat(201) }, { state, error: 'a\nb' }]) {
      expect(await r.shared.finish(body), JSON.stringify(body)).toEqual({ ok: false, reason: 'bad_request' })
    }
    expect(r.shared.status()).toMatchObject({ state: 'waiting', problem: null })
    expect(await r.shared.finish({ state, code: '~'.repeat(512) })).toMatchObject({ state: 'disconnected', problem: 'expired' })
  })

  it('answers no_keychain and newer_file', async () => {
    expect(await rig({ vault: { ...testVault(), available: () => false } }).shared.connect({ redirect_port: port(), ...client })).toEqual({ ok: false, reason: 'no_keychain' })
    expect(await rig({ vault: { ...testVault(), available: () => false }, builtIn: FAKE_BUILT_IN }).shared.connect({ redirect_port: port() })).toEqual({ ok: false, reason: 'no_keychain' })
    const newer = rig()
    writeFileSync(fileOf(newer), JSON.stringify({ schema: 3 }), { mode: 0o600 })
    expect(await rig({ dir: newer.dir, db: newer.db }).shared.connect({ redirect_port: port(), ...client })).toEqual({ ok: false, reason: 'newer_file' })
    expect(await rig({ dir: newer.dir, db: newer.db, builtIn: FAKE_BUILT_IN }).shared.connect({ redirect_port: port() })).toEqual({ ok: false, reason: 'newer_file' })
  })

  it('a client is kept only once a sign-in with it succeeds', async () => {
    const r = rig()
    const started = await start(r)
    await r.shared.finish(await browser(started.auth_url, 'deny'))
    expect(await r.shared.connect({ redirect_port: port() })).toEqual({ ok: false, reason: 'no_client' })
    expect(r.shared.status().client).toBeNull()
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
    expect(file.ok && file.value).toMatchObject({ client: { kind: 'own', id: FAKE_CLIENT.id }, refresh_token: null })
    expect(getSharedLocation(r.db)).toMatchObject({ state: 'disconnected', account_id: null, projects_all: true })
    expect(r.shared.status()).toMatchObject({ state: 'disconnected', problem: null, account: null, client: { kind: 'own', id: FAKE_CLIENT.id } })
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
    const started = await start(r)
    const finishing = r.shared.finish(await browser(started.auth_url))
    await waitUntil(() => held, 'who-am-I')
    // the Cancel: the sign-in is still waiting for its account check
    expect(r.shared.state()).toBe('waiting')
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false })
    release()
    await finishing
    await waitUntil(() => fake.state().refresh_tokens === 0, 'the received token revoked')
    expect(r.shared.state()).toBe('disconnected')
    expect(getSharedLocation(r.db).state).toBe('disconnected')
    const file = readSealedFile(fileOf(r))
    expect(file.ok && file.value.refresh_token).toBeNull()
  })

  it('a Connect while the exchange is in flight replaces the sign-in: the late token is revoked, and the new one survives', async () => {
    let held = false
    let release = () => {}
    const r = rig({ fetchImpl: (input, init) => {
      if (!held && String(input).endsWith('/token')) {
        held = true
        return new Promise<Response>((resolve) => { release = () => resolve(fetch(input, init)) })
      }
      return fetch(input, init)
    } })
    const first = await start(r)
    const finishing = r.shared.finish(await browser(first.auth_url))
    await waitUntil(() => held, 'the exchange')
    const second = await start(r)
    release()
    expect(await finishing).toMatchObject({ state: 'waiting', sign_in: { expires_at: second.expires_at } })
    await waitUntil(() => fake.state().refresh_tokens === 0, 'the late token revoked')
    expect(await r.shared.finish(await browser(second.auth_url))).toMatchObject({ state: 'connected' })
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
    const started = await start(again)
    await again.shared.finish(await browser(started.auth_url, 'deny'))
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
    const down = rig({ fetchImpl: (input, init) => (String(input).includes('/drive/v3/about') ? Promise.reject(new Error('down')) : fetch(input, init)) })
    const started = await start(down)
    await down.shared.finish(await browser(started.auth_url))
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
    const started = await start(r)
    await r.shared.finish(await browser(started.auth_url, 'deny'))
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: true })
    expect(fake.state().refresh_tokens).toBe(0)
  })
})

describe('the routes (§9)', () => {
  const post = async (app: Hono, path: string, body: unknown, type = 'application/json') =>
    await app.request(path, { method: 'POST', headers: { 'content-type': type, [GATE_HEADER]: GATE }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  const get = async (app: Hono, path = '/api/shared-location') => await app.request(path, { headers: { [GATE_HEADER]: GATE } })

  it('answers the status with no-store, and never a secret, a token, the code or the verifier', async () => {
    // a fetch that keeps what went to Google's token endpoint: the codes and verifiers
    const forms: URLSearchParams[] = []
    const r = rig({ builtIn: FAKE_BUILT_IN, fetchImpl: (input, init) => {
      if (String(input).endsWith('/token') && typeof init?.body === 'string') forms.push(new URLSearchParams(init.body))
      return fetch(input, init)
    } })
    const app = createViewer(r.db, { shared: r.shared, sharedGate: GATE })
    const answers: string[] = []
    const keep = async (res: Response) => { const text = await res.text(); answers.push(text); return JSON.parse(text) as Record<string, unknown> }
    // the whole sign-in through the routes, with the person's own client
    const started = await keep(await post(app, '/api/shared-location/connect', { redirect_port: port(), ...client }))
    answers.push(JSON.stringify(await keep(await get(app))))
    const back = await browser(started.auth_url as string)
    expect(await keep(await post(app, '/api/shared-location/finish', back))).toMatchObject({ state: 'connected' })
    const secrets: string[] = [FAKE_CLIENT.secret, FAKE_BUILT_IN.secret, back.code!]
    for (const form of forms) secrets.push(form.get('code_verifier')!, form.get('code')!)
    const file = readSealedFile(fileOf(r))
    if (file.ok && file.value.client.kind === 'own') secrets.push(file.value.refresh_token!, file.value.client.secret, testVault().open(file.value.refresh_token!))
    secrets.push(await r.shared.accessToken())
    expect(secrets.every((s) => typeof s === 'string' && s.length > 5)).toBe(true)
    takeSharedDayToken(r.db, hubDay(r.clock.t), 1234)
    const res = await get(app)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await keep(res)).toEqual({
      available: true, kind: 'google-drive', label: 'Google Drive', state: 'connected', built_in: true, client: { kind: 'own', id: FAKE_CLIENT.id },
      account: { email: 'owner@example.com' }, folder: null, sign_in: null, problem: null, projects: { all: false, names: [] },
      counts: { shared: 0, waiting: 0, failed: 0 }, failures: [], today: { files: 1, bytes: 1234, files_limit: 300, bytes_limit: 524288000 }, paused: null,
    })
    // a sign-in in flight shows its end, never its verifier; a refused finish says only its word
    await keep(await post(app, '/api/shared-location/disconnect', {}))
    const again = await keep(await post(app, '/api/shared-location/connect', { redirect_port: port() }))
    expect(Object.keys(again).sort()).toEqual(['auth_url', 'expires_at', 'ok'])
    const waiting = await keep(await get(app))
    expect(waiting).toMatchObject({ state: 'waiting', client: { kind: 'own', id: FAKE_CLIENT.id } })
    expect(waiting.sign_in).toEqual({ expires_at: again.expires_at })
    expect(await keep(await post(app, '/api/shared-location/finish', { state: 'x'.repeat(43), code: back.code }))).toEqual({ ok: false, reason: 'stale' })
    const denied = await browser(again.auth_url as string, 'deny')
    expect(await keep(await post(app, '/api/shared-location/finish', denied))).toMatchObject({ problem: 'denied' })
    const all = answers.join('\n')
    for (const secret of secrets) expect(all).not.toContain(secret)
  })

  it('answers each POST’s shapes and refusals', async () => {
    const r = rig()
    const app = createViewer(r.db, { shared: r.shared, sharedGate: GATE })
    expect((await post(app, '/api/shared-location/connect', { redirect_port: port() }, 'text/plain')).status).toBe(400)
    expect((await post(app, '/api/shared-location/connect', '{nope')).status).toBe(400)
    const bad = await post(app, '/api/shared-location/connect', { client_id: 1 })
    expect([bad.status, await bad.json()]).toEqual([400, { ok: false, reason: 'bad_request' }])
    expect((await post(app, '/api/shared-location/connect', {})).status).toBe(400)
    const none = await post(app, '/api/shared-location/connect', { redirect_port: port() })
    expect([none.status, await none.json()]).toEqual([200, { ok: false, reason: 'no_client' }])
    const started = await (await post(app, '/api/shared-location/connect', { redirect_port: port(), ...client })).json() as Started
    expect(started).toEqual({ ok: true, auth_url: expect.any(String), expires_at: expect.any(String) })
    for (const body of [{}, { state: stateOf(started) }, { state: stateOf(started), code: 'a b' }]) {
      const res = await post(app, '/api/shared-location/finish', body)
      expect([res.status, await res.json()], JSON.stringify(body)).toEqual([400, { ok: false, reason: 'bad_request' }])
    }
    expect((await post(app, '/api/shared-location/finish', { state: stateOf(started), code: 'c' }, 'text/plain')).status).toBe(400)
    const stale = await post(app, '/api/shared-location/finish', { state: 'x'.repeat(43), code: 'c' })
    expect([stale.status, await stale.json()]).toEqual([200, { ok: false, reason: 'stale' }])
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
    expect(await (await get(app)).json()).toMatchObject({ available: false, state: 'unavailable', client: null, built_in: false, sign_in: null })
    expect(await (await post(app, '/api/shared-location/connect', { redirect_port: port(), ...client })).json()).toEqual({ ok: false, reason: 'unavailable' })
    expect((await post(app, '/api/shared-location/connect', client)).status).toBe(400)
    expect(await (await post(app, '/api/shared-location/finish', { state: 's', code: 'c' })).json()).toEqual({ ok: false, reason: 'unavailable' })
    expect((await post(app, '/api/shared-location/finish', {})).status).toBe(400)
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
    const viewerPort = await freePort()
    const server = startLocalViewer(app, viewerPort)
    try {
      await waitUntil(() => server.listening, 'the viewer')
      const url = `http://127.0.0.1:${viewerPort}/api/shared-location/projects`
      const body = JSON.stringify({ all: true, names: [] })
      expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', [GATE_HEADER]: GATE }, body })).status).toBe(403)
      const ok = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${viewerPort}`, [GATE_HEADER]: GATE }, body })
      expect(await ok.json()).toEqual({ ok: true })
    } finally {
      server.close()
    }
  })

  it('the remote entry serves the status, the four POSTs and the files route to a paired Mac with no gate header, and refuses an unpaired one; a paired Mac finishes a sign-in the hub’s own window started', async () => {
    const r = await connected()
    const entryPort = await freePort()
    const secret = newSecret()
    writeSetting(r.dir, setting(entryPort, [device(secret)]))
    // built as src/viewer-server.ts builds the remote app: the pairing is the key, no gate secret
    const entry = startRemoteEntry({ app: createViewer(r.db, { shared: r.shared, sharedPaired: true }), dir: r.dir, viewerPort: 4319 })
    const local = createViewer(r.db, { shared: r.shared, sharedGate: GATE })
    const post = (path: string, body: unknown, who = secret) => rawRequest(entryPort, {
      method: 'POST', target: `/api/shared-location/${path}`, headers: deviceHeaders(who, [['Origin', ORIGIN]]), body: JSON.stringify(body),
    })
    try {
      await waitUntil(() => entry.status().listening, 'the remote entry')
      const status = await rawRequest(entryPort, { target: '/api/shared-location', headers: deviceHeaders(secret) })
      expect([status.status, JSON.parse(status.body)]).toMatchObject([200, { state: 'connected', account: { email: 'owner@example.com' } }])
      expect(status.headers['cache-control']).toBe('no-store')
      // an unpaired request reaches nothing: the status, and a POST that would change the projects
      expect((await rawRequest(entryPort, { target: '/api/shared-location', headers: deviceHeaders(newSecret()) })).status).toBe(403)
      expect((await post('projects', { all: true, names: [] }, newSecret())).status).toBe(403)
      expect(getSharedLocation(r.db).projects_all).toBe(false)
      expect(JSON.parse((await post('projects', { all: true, names: [] })).body)).toEqual({ ok: true })
      expect(getSharedLocation(r.db).projects_all).toBe(true)
      expect((await post('disconnect', {}, newSecret())).status).toBe(403)
      expect(r.shared.state()).toBe('connected')
      expect(JSON.parse((await post('disconnect', {})).body)).toEqual({ ok: true, told_google: true })
      expect(r.shared.state()).toBe('disconnected')
      // Connect from the paired Mac
      const remoteStart = JSON.parse((await post('connect', { redirect_port: port() })).body) as Started
      expect(remoteStart).toMatchObject({ ok: true, auth_url: expect.any(String) })
      // the hub's own window starts a newer one; the paired Mac's finish brings its code back
      const started = await (await local.request('/api/shared-location/connect', {
        method: 'POST', headers: { 'content-type': 'application/json', [GATE_HEADER]: GATE }, body: JSON.stringify({ redirect_port: port() }),
      })).json() as Started
      const back = await browser(started.auth_url)
      expect((await post('finish', back, newSecret())).status).toBe(403)
      expect(r.shared.state()).toBe('waiting')
      const finished = await post('finish', back)
      expect([finished.status, JSON.parse(finished.body)]).toMatchObject([200, { state: 'connected' }])
      const files = await rawRequest(entryPort, { target: '/api/shared-location/files', headers: deviceHeaders(secret) })
      expect([files.status, JSON.parse(files.body)]).toEqual([200, { files: [], more: 0 }])
    } finally {
      await entry.close()
    }
  })

  it('a remote app built without sharedPaired still asks for the gate header, which no paired Mac has', async () => {
    const r = await connected()
    const entryPort = await freePort()
    const secret = newSecret()
    writeSetting(r.dir, setting(entryPort, [device(secret)]))
    const entry = startRemoteEntry({ app: createViewer(r.db, { shared: r.shared }), dir: r.dir, viewerPort: 4319 })
    try {
      await waitUntil(() => entry.status().listening, 'the remote entry')
      const res = await rawRequest(entryPort, { target: '/api/shared-location', headers: deviceHeaders(secret) })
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
    writeFileSync(fileOf(r), JSON.stringify({ schema: 3, refresh_token: 'kept' }), { mode: 0o600 })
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
    // a client Google does not know: its sign-in page refuses it, and nothing comes back; a later Connect replaces it
    const unknown = await start(r, other)
    expect((await fetch(unknown.auth_url)).status).toBe(400)
    // refused at the exchange
    const refused = await start(r, client)
    const refusedBack = await browser(refused.auth_url)
    fake.fail({ route: 'token', count: 1, status: 401, error: 'invalid_client' })
    expect(await r.shared.finish(refusedBack)).toMatchObject({ problem: 'bad_client' })
    // offline at the exchange
    const down = rig({ dir: r.dir, db: r.db, fetchImpl: () => Promise.reject(new Error('down')) })
    const offline = await start(down, other)
    expect(await down.shared.finish({ state: stateOf(offline), code: 'code-any' })).toMatchObject({ problem: 'offline' })
    // denied
    const denied = await start(r, client)
    await r.shared.finish(await browser(denied.auth_url, 'deny'))
    // cancelled while waiting
    await start(r, client)
    expect(await r.shared.disconnect()).toEqual({ ok: true, told_google: false })
    // cut off by a restart while the browser is open
    await start(r, client)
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
    ['POST', '/api/shared-location/connect', { redirect_port: 4000 }],
    ['POST', '/api/shared-location/disconnect', {}],
    ['POST', '/api/shared-location/projects', { all: true, names: [] }],
    ['POST', '/api/shared-location/finish', { state: 'x'.repeat(43), code: 'c' }],
  ]
  const call = (app: Hono, [method, path, body]: [string, string, unknown], secret?: string) => app.request(path, {
    method, headers: { 'content-type': 'application/json', ...(secret === undefined ? {} : { [GATE_HEADER]: secret }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  it('the status and the four POSTs answer 403 forbidden with no secret, a wrong one or one of another length, and do nothing', async () => {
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
    expect(r.shared.status()).toMatchObject({ state: 'connected', sign_in: null, problem: null })
    expect(fake.state().log.filter((e) => e.path === '/revoke')).toEqual([])
    // the right one: each route does its work
    expect((await call(app, ROUTES[0]!, GATE)).status).toBe(200)
    expect(await (await call(app, ROUTES[3]!, GATE)).json()).toEqual({ ok: true })
    expect(await (await call(app, ROUTES[4]!, GATE)).json()).toEqual({ ok: false, reason: 'stale' })
    expect(await (await call(app, ROUTES[2]!, GATE)).json()).toEqual({ ok: true, told_google: true })
    expect(await (await call(app, ROUTES[1]!, GATE)).json()).toMatchObject({ ok: true, auth_url: expect.any(String) })
  })

  it('a viewer handed no gate secret answers 403 on the five routes always; the files route stays open', async () => {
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
    let viewerPort = await freePort()
    while (viewerPort === 4319 || viewerPort === 4320) viewerPort = await freePort()
    const gate = randomBytes(32).toString('hex')
    const out: Buffer[] = []
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/viewer-server.ts'], {
      cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, CI: 'true', TZ: 'UTC', AGENT_INBOX_DB: join(dir, 'db', 'inbox.db'), AGENT_INBOX_MESH_DIR: join(dir, 'mesh'),
        AGENT_INBOX_PORT: String(viewerPort), AGENT_INBOX_SHARED_TEST: fake.url, AGENT_INBOX_SHARED_TEST_GATE: gate, AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' },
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
    const local = (method: string, path: string, body?: unknown, secret?: string) => fetch(`http://127.0.0.1:${viewerPort}${path}`, {
      method, headers: { origin: `http://127.0.0.1:${viewerPort}`, 'content-type': 'application/json', ...(secret ? { [GATE_HEADER]: secret } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).then(async (res) => {
      const text = await res.text()
      answers.push(text)
      return { status: res.status, body: res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) as Record<string, unknown> : null }
    })
    let code = ''
    try {
      await until(async () => (await local('GET', '/api/version').catch(() => null)) !== null, 'the viewer')
      // the test switch's made-up built-in client: Connect needs no fields
      expect((await local('GET', '/api/shared-location', undefined, gate)).body).toMatchObject({ built_in: true, client: null })
      // the person, through the app's own window, connects and turns on project alpha
      const started = (await local('POST', '/api/shared-location/connect', { redirect_port: port() }, gate)).body as Started
      expect(clientOf(started)).toBe(FAKE_BUILT_IN.id)
      const back = await browser(started.auth_url)
      code = back.code!
      // another local process with no secret cannot bring the code back
      expect((await local('POST', '/api/shared-location/finish', back)).status).toBe(403)
      expect((await local('POST', '/api/shared-location/finish', back, gate)).body).toMatchObject({ state: 'connected', client: { kind: 'built_in' } })
      expect((await local('POST', '/api/shared-location/projects', { all: false, names: ['alpha'] }, gate)).body).toEqual({ ok: true })
      // another local process, with no secret: step 1, Disconnect, is refused, and so is each later step
      expect(await local('POST', '/api/shared-location/disconnect', {})).toEqual({ status: 403, body: { ok: false, reason: 'forbidden' } })
      fake.account({ id: 'attacker-B', email: 'mallory@example.com' })
      expect((await local('POST', '/api/shared-location/connect', { redirect_port: port(), ...client })).status).toBe(403)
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
    expect(code.length).toBeGreaterThan(5)
    // the PKCE verifier, as the stand-in's token request received it, is in no answer and no log line
    const verifiers = fake.state().verifiers
    expect(verifiers).toHaveLength(1)
    expect(verifiers[0]).toMatch(/^[A-Za-z0-9_-]{43}$/)
    for (const text of [...answers, log]) expect(text).not.toContain(verifiers[0])
    for (const text of [...answers, log]) expect(text).not.toContain(gate)
    for (const text of [...answers, log]) for (const secret of [code, FAKE_BUILT_IN.secret]) expect(text).not.toContain(secret)
  }, 60_000)
})

describe('the sealed file it writes', () => {
  it('is written over by a Connect with a client when unreadable, once its tokens arrive', async () => {
    const r = rig()
    await writeSealedFile(fileOf(r), {
      schema: 2, vault: 'test', endpoints: 'google', client: { kind: 'own', id: 'old', secret: 'test:eA==' }, refresh_token: null, saved_at: 'x',
    })
    const again = rig({ dir: r.dir, db: r.db })
    expect(again.shared.state()).toBe('unreadable')
    const started = await start(again)
    expect(readSealedFile(fileOf(r))).toMatchObject({ ok: true, value: { endpoints: 'google', client: { id: 'old' } } })
    await again.shared.finish(await browser(started.auth_url))
    const file = readSealedFile(fileOf(r))
    expect(file.ok && file.value).toMatchObject({ schema: 2, endpoints: 'test', client: { kind: 'own', id: FAKE_CLIENT.id }, refresh_token: expect.stringMatching(/^test:/) })
  })

  it('the status type has no code and no verifier', () => {
    const keys: Array<keyof SharedStatus> = ['sign_in', 'built_in', 'client']
    expect(Object.keys(rig().shared.status())).toEqual(expect.arrayContaining(keys))
    expect(Object.keys(rig().shared.status())).not.toContain('code')
  })
})
