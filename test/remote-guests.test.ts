// Guests at the gate (#701, slice 1): a paired Mac that sees only the projects the owner chose. Its
// entry sits in remote.json's `guests`, bound to the Tailscale login it paired from; the owner's own
// Macs stay in `devices`. Real HTTP over a raw socket against the real listener on a scratch port.
// The scoped viewers here are stand-ins that say which project list answered: what they serve is
// slice 2's (test/remote-guest-scope.test.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Server } from 'node:http'
import type Database from 'better-sqlite3'
import { Hono } from 'hono'
import { createAdaptorServer } from '@hono/node-server'
import { afterEach, describe, expect, it } from 'vitest'
import { listPeople, openDb, personName } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { startLocalViewer } from '../src/viewer-network.js'
import { readRemoteSetting, remoteGate, startRemoteEntry, syncPeople } from '../src/viewer-remote.js'
import type { RemoteEntry, RemoteSetting } from '../src/viewer-remote.js'
import { remoteCodeRoute } from '../src/remote-pair.js'
import { staticFiles } from '../src/viewer-static.js'
import remoteEntry from '../electron/remote-entry.cjs'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'
import { HOST, LOGIN, ORIGIN, device, freePort, newSecret, rawRequest, secretSha256, setting, writeSetting } from './remote-fixtures.js'
import type { RawResponse } from './remote-fixtures.js'

type Reason = 'host' | 'funnel' | 'login' | 'path' | 'origin' | 'device' | 'route' | 'pair'

const FRIEND = 'friend@example.com'
const OTHER = 'other@example.com'
const OWNER_TOKEN = 'owner-token-for-the-test-0123456789'

function guest(secret: string, id: string, login = FRIEND, projects: unknown = ['garden'], label = 'lab') {
  return { id, label, secretSha256: secretSha256(secret), login, projects, pairedAt: '2026-12-06T09:00:00.000Z' }
}

const headers = (secret: string, login: string, extra: Array<[string, string]> = []): Array<[string, string]> =>
  [['Host', HOST], ['Tailscale-User-Login', login], ['X-Agent-Inbox-Device', secret], ...extra]

interface Hub {
  dir: string
  file: string
  port: number
  localPort: number
  entry: RemoteEntry
  /** each project list a scoped viewer was built for, in order */
  built: string[][]
}

const open: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of open.splice(0)) await close()
  removeScratchDirs()
})

function viewerOpts(home: string) {
  return { agentHome: home, runtimeRoot: join(home, 'runtime'), setupInfoPath: join(home, 'setup-info.json'), stamp: async () => ({ commit: null, dirty: false }) as never }
}

/** A stand-in scoped viewer: every /api/ request answers which list it was built for. */
function standIn(projects: readonly string[]): Hono {
  const app = new Hono()
  app.all('/api/*', (c) => c.json({ scoped: projects }))
  return app
}

async function startHub(opts: { devices?: unknown[]; extra?: Record<string, unknown>; scoped?: boolean } = {}): Promise<Hub> {
  const dir = scratchDir('remote-guests-')
  const db = openDb(join(dir, 'inbox.db'))
  const port = await freePort()
  const file = writeSetting(dir, setting(port, opts.devices ?? [], opts.extra ?? {}))
  const built: string[][] = []
  const remoteApp = createViewer(db, viewerOpts(dir))
  remoteApp.get('/*', staticFiles('./public'))
  const entry = startRemoteEntry({
    app: remoteApp, dir, viewerPort: 4319, intervalMs: 3_600_000,
    ...(opts.scoped === false ? {} : { scoped: (projects: readonly string[]) => { built.push([...projects]); return standIn(projects) } }),
  })
  const app = createViewer(db, { ...viewerOpts(dir), ownerToken: OWNER_TOKEN })
  app.post('/api/remote-entry/code', remoteCodeRoute(entry, OWNER_TOKEN))
  const local = startLocalViewer(app, 0)
  open.push(async () => {
    await entry.close()
    local.close()
    db.close()
  })
  await waitUntil(() => local.listening && entry.status().listening, 'the hub')
  return { dir, file, port, localPort: (local.address() as { port: number }).port, entry, built }
}

async function attempt(hub: Hub, request: () => Promise<RawResponse>): Promise<{ response: RawResponse; rose: Reason[] }> {
  const before = { ...hub.entry.status().refused }
  const response = await request()
  const after = hub.entry.status().refused
  return { response, rose: (Object.keys(after) as Reason[]).filter((key) => after[key] !== before[key]) }
}

async function expectRefused(hub: Hub, reason: Reason, request: () => Promise<RawResponse>) {
  const { response, rose } = await attempt(hub, request)
  expect(response.status).toBe(403)
  expect(response.body).toBe('Forbidden')
  expect(rose).toEqual([reason])
}

const get = (hub: Hub, target: string, sent: Array<[string, string]>, method = 'GET', body?: string) =>
  rawRequest(hub.port, { method, target, headers: method === 'GET' ? sent : [...sent, ['Origin', ORIGIN]], body })

const owner = newSecret()
const lab = newSecret()
const shed = newSecret()

describe('remote.json: guests', () => {
  it('reads guests apart from devices, each with its lowercased login and its projects, sorted and once each', () => {
    const dir = scratchDir('remote-guests-')
    const file = writeSetting(dir, setting(4320, [device(owner, '1111111111111111')], {
      guests: [guest(lab, '2222222222222222', 'Friend@Example.com', ['kitchen', 'garden', 'garden'])],
    }))
    const read = readRemoteSetting(file)
    expect(read.ok).toBe(true)
    const { devices, guests } = (read as { setting: RemoteSetting }).setting
    expect(devices.map((d) => d.id)).toEqual(['1111111111111111'])
    expect(guests.map(({ id, label, login, projects }) => ({ id, label, login, projects })))
      .toEqual([{ id: '2222222222222222', label: 'lab', login: FRIEND, projects: ['garden', 'kitchen'] }])
  })

  it('drops a guest it cannot read whole, and never lets one turn the owner\'s devices off', () => {
    const dir = scratchDir('remote-guests-')
    const bad = [
      guest(lab, '2222222222222222', FRIEND, ['@sessions']),
      guest(lab, '3333333333333333', FRIEND, ['garden', '@relay']),
      guest(lab, '4444444444444444', '', ['garden']),
      guest(lab, '5555555555555555', 'a,b@example.com'.replace(',', '\u0000'), ['garden']),
      guest(lab, '6666666666666666', FRIEND, 'garden'),
      guest(lab, '7777777777777777', FRIEND, [7]),
      { ...guest(lab, '8888888888888888'), secretSha256: 'nope' },
      // an id the owner's device holds, and an id an earlier guest holds: the first is the one
      guest(lab, '1111111111111111'),
      guest(shed, '9999999999999999', OTHER, []),
      guest(lab, '9999999999999999'),
    ]
    const file = writeSetting(dir, setting(4320, [device(owner, '1111111111111111')], { guests: bad }))
    const read = readRemoteSetting(file) as { ok: true; setting: RemoteSetting }
    expect(read.ok).toBe(true)
    expect(read.setting.devices.map((d) => d.id)).toEqual(['1111111111111111'])
    // an empty list is allowed: that guest sees nothing right now
    expect(read.setting.guests.map((g) => [g.id, g.login, g.projects])).toEqual([['9999999999999999', OTHER, []]])

    for (const guests of ['garden', { id: 'x' }, 7, null]) {
      writeSetting(dir, setting(4320, [device(owner, '1111111111111111')], { guests }))
      const again = readRemoteSetting(file) as { ok: true; setting: RemoteSetting }
      expect(again.ok, JSON.stringify(guests)).toBe(true)
      expect(again.setting.devices).toHaveLength(1)
      expect(again.setting.guests).toEqual([])
    }
  })

  it('keeps the first 64 guests it can read, and no more', () => {
    const dir = scratchDir('remote-guests-')
    const many = Array.from({ length: 66 }, (_, i) => guest(lab, (0x1000 + i).toString(16).padStart(16, '0')))
    // one it cannot read does not count toward the 64
    many[3] = { ...many[3]!, projects: ['@mesh'] }
    const file = writeSetting(dir, setting(4320, [], { guests: many }))
    const read = readRemoteSetting(file) as { ok: true; setting: RemoteSetting }
    expect(read.setting.guests.map((g) => g.id)).toEqual(many.filter((_, i) => i !== 3).slice(0, 64).map((g) => g.id))
  })

  it('never reads a guest as a device, even one with every device field', () => {
    const dir = scratchDir('remote-guests-')
    const file = writeSetting(dir, setting(4320, [], { guests: [guest(lab, '2222222222222222')] }))
    const read = readRemoteSetting(file) as { ok: true; setting: RemoteSetting }
    expect(read.setting.devices).toEqual([])
    expect(read.setting.guests).toHaveLength(1)
  })
})

describe('the gate, for a guest', () => {
  const hubWithGuests = () => startHub({
    devices: [device(owner, '1111111111111111')],
    extra: { guests: [guest(lab, '2222222222222222'), guest(shed, '3333333333333333', OTHER, ['kitchen'], 'shed')] },
  })

  it('lets a guest\'s secret through from its own login only, to its own scoped viewer', async () => {
    const hub = await hubWithGuests()
    const { response, rose } = await attempt(hub, () => get(hub, '/api/items', headers(lab, FRIEND)))
    expect([response.status, rose]).toEqual([200, []])
    expect(JSON.parse(response.body)).toEqual({ scoped: ['garden'] })
    expect(response.headers['x-agent-inbox-remote-boundary']).toBe('tailnet-v1')
    expect(response.headers['cache-control']).toBe('no-store')
    // the login is compared ignoring case, as the owner's is
    expect(JSON.parse((await get(hub, '/api/items', headers(lab, 'FRIEND@example.com'))).body)).toEqual({ scoped: ['garden'] })
    expect(JSON.parse((await get(hub, '/api/items', headers(shed, OTHER))).body)).toEqual({ scoped: ['kitchen'] })

    // the owner's device is answered by the owner's viewer, as before
    const own = await get(hub, '/api/items', headers(owner, LOGIN))
    expect(own.status).toBe(200)
    expect(JSON.parse(own.body)).toHaveProperty('needsYou')
  })

  it('refuses a guest\'s secret from any other login: the owner\'s, another guest\'s, or one it does not know', async () => {
    const hub = await hubWithGuests()
    await expectRefused(hub, 'device', () => get(hub, '/api/items', headers(lab, LOGIN)))
    await expectRefused(hub, 'device', () => get(hub, '/api/items', headers(lab, OTHER)))
    await expectRefused(hub, 'login', () => get(hub, '/api/items', headers(lab, 'stranger@example.com')))
    await expectRefused(hub, 'login', () => get(hub, '/api/items', [['Host', HOST], ['Tailscale-User-Login', `${FRIEND},${FRIEND}`], ['X-Agent-Inbox-Device', lab]]))
    await expectRefused(hub, 'login', () => get(hub, '/api/items', [['Host', HOST], ['Tailscale-User-Login', FRIEND], ['Tailscale-User-Login', FRIEND], ['X-Agent-Inbox-Device', lab]]))
  })

  it('refuses the owner\'s device secret from a guest\'s login', async () => {
    const hub = await hubWithGuests()
    await expectRefused(hub, 'device', () => get(hub, '/api/items', headers(owner, FRIEND)))
  })

  it('lets a guest\'s login through step 3 so far and no further: no secret, no pass', async () => {
    const hub = await hubWithGuests()
    await expectRefused(hub, 'device', () => get(hub, '/api/items', [['Host', HOST], ['Tailscale-User-Login', FRIEND]]))
    await expectRefused(hub, 'device', () => get(hub, '/api/items', headers(newSecret(), FRIEND)))
  })

  it.each([
    ['GET', '/api/chats'], ['GET', '/api/mesh/agents'], ['GET', '/api/shared-location'], ['GET', '/api/shared-location/files'],
    ['GET', '/api/remote/update'], ['POST', '/api/remote/update'], ['GET', '/api/remote/file'], ['GET', '/api/setup'],
    ['POST', '/api/items/x/resolve'], ['POST', '/api/items/x/dismiss'], ['POST', '/api/boards/x/archive'],
    ['POST', '/api/boards/x/rows/y/snooze'], ['POST', '/api/projects/close'], ['POST', '/api/sessions/s/messages'],
    ['POST', '/api/messages/m/withdraw'], ['POST', '/api/mesh/agents/refresh'],
  ])('refuses a guest %s %s at step 9, which a paired Mac of the owner reaches', async (method, target) => {
    const hub = await hubWithGuests()
    await expectRefused(hub, 'route', () => get(hub, target, headers(lab, FRIEND), method, method === 'POST' ? '{}' : undefined))
  })

  it('serves a guest the page\'s files from the owner\'s app, which are the same for everyone', async () => {
    const hub = await hubWithGuests()
    const page = await get(hub, '/index.html', headers(lab, FRIEND))
    expect(page.status).toBe(200)
    expect(page.headers['content-type']).toContain('text/html')
    expect(hub.built).toEqual([])
  })

  it('builds one scoped viewer per distinct list, and a new one when a guest\'s list changes', async () => {
    const hub = await startHub({ devices: [], extra: { guests: [guest(lab, '2222222222222222'), guest(shed, '3333333333333333', OTHER, ['garden'], 'shed')] } })
    await get(hub, '/api/items', headers(lab, FRIEND))
    await get(hub, '/api/boards', headers(shed, OTHER))
    await get(hub, '/api/items', headers(lab, FRIEND))
    expect(hub.built).toEqual([['garden']])
    const doc = JSON.parse(readFileSync(hub.file, 'utf8'))
    doc.guests[0].projects = ['garden', 'kitchen']
    writeSetting(hub.dir, doc)
    expect(JSON.parse((await get(hub, '/api/items', headers(lab, FRIEND))).body)).toEqual({ scoped: ['garden', 'kitchen'] })
    expect(JSON.parse((await get(hub, '/api/items', headers(shed, OTHER))).body)).toEqual({ scoped: ['garden'] })
    expect(hub.built).toEqual([['garden'], ['garden', 'kitchen']])
    // a removed guest is refused on its next request
    doc.guests = [doc.guests[1]]
    writeSetting(hub.dir, doc)
    await expectRefused(hub, 'login', () => get(hub, '/api/items', headers(lab, FRIEND)))
  })

  it('refuses every guest when the entry was given no scoped viewer to answer them with', async () => {
    const hub = await startHub({ devices: [device(owner, '1111111111111111')], extra: { guests: [guest(lab, '2222222222222222')] }, scoped: false })
    await expectRefused(hub, 'login', () => get(hub, '/api/items', headers(lab, FRIEND)))
    expect(hub.entry.makeCode({ login: FRIEND, projects: ['garden'] })).toBeNull()
    expect((await get(hub, '/api/items', headers(owner, LOGIN))).status).toBe(200)
  })
})

// An Agent Inbox that does not know `guests` reads remote.json as this one does minus that key:
// `devices` and its parser are unchanged, and the file stays schema 1 so the owner's Macs still work.
// Run as such a build would run it: the setting this build reads, with no guests in it.
describe('an older reader', () => {
  it('fails closed: a guest is refused, never let in as a device', async () => {
    const dir = scratchDir('remote-guests-')
    const port = await freePort()
    const file = writeSetting(dir, setting(port, [device(owner, '1111111111111111')], { guests: [guest(lab, '2222222222222222', LOGIN)] }))
    const read = readRemoteSetting(file) as { ok: true; setting: RemoteSetting }
    expect(read.ok).toBe(true)
    const older: RemoteSetting = { ...read.setting, guests: [] }
    const refused = { host: 0, funnel: 0, login: 0, path: 0, origin: 0, device: 0, route: 0, pair: 0 }
    const app = new Hono()
    app.use('*', remoteGate({ setting: () => older, refused }) as never)
    app.get('/api/items', (c) => c.json({ owner: true }))
    const server = createAdaptorServer({ fetch: app.fetch }) as Server
    server.listen(port, '127.0.0.1')
    await waitUntil(() => server.listening, 'the older gate')
    try {
      // the guest's own login is not on `logins`; the owner's login with the guest's secret matches no device
      expect((await rawRequest(port, { target: '/api/items', headers: headers(lab, FRIEND) })).status).toBe(403)
      expect((await rawRequest(port, { target: '/api/items', headers: headers(lab, LOGIN) })).status).toBe(403)
      expect(refused).toMatchObject({ login: 1, device: 1 })
      expect((await rawRequest(port, { target: '/api/items', headers: headers(owner, LOGIN) })).status).toBe(200)
    } finally {
      server.close()
    }
  })
})

describe('pairing a guest', () => {
  const pairWith = (hub: Hub, login: string, code: string) => rawRequest(hub.port, {
    method: 'POST', target: '/api/remote/pair', headers: [['Host', HOST], ['Tailscale-User-Login', login], ['Origin', ORIGIN]],
    body: JSON.stringify({ code, label: 'lab' }),
  })
  const ownerCode = async (hub: Hub): Promise<string> => {
    const response = await fetch(`http://127.0.0.1:${hub.localPort}/api/remote-entry/code`, {
      method: 'POST', headers: { Origin: `http://127.0.0.1:${hub.localPort}`, 'X-Agent-Inbox-Owner': OWNER_TOKEN },
    })
    return ((await response.json()) as { code: string }).code
  }

  it('pairs a guest code from its own login only, into `guests` with that login and those projects', async () => {
    const hub = await startHub({ devices: [device(owner, '1111111111111111')] })
    const made = hub.entry.makeCode({ login: 'Friend@Example.com', projects: ['kitchen', 'garden'] })!
    expect(made.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/)
    // the owner's login cannot use it, nor can another account (not even past step 3)
    await expectRefused(hub, 'pair', () => pairWith(hub, LOGIN, made.code))
    await expectRefused(hub, 'login', () => pairWith(hub, OTHER, made.code))
    expect(hub.entry.status().codePending).toBe(true)

    const paired = await pairWith(hub, FRIEND, made.code)
    expect(paired.status).toBe(200)
    // #701 slice 5: the answer says it is a guest pairing, which the guest's Mac needs before it keeps a shared-in hub
    expect(JSON.parse(paired.body)).toMatchObject({ ok: true, guest: true })
    const { device: id, secret } = JSON.parse(paired.body) as { device: string; secret: string }
    const doc = JSON.parse(readFileSync(hub.file, 'utf8'))
    expect(doc.schema).toBe(1)
    expect(doc.devices.map((d: { id: string }) => d.id)).toEqual(['1111111111111111'])
    expect(doc.guests).toEqual([{ id, label: 'lab', secretSha256: secretSha256(secret), login: FRIEND, projects: ['garden', 'kitchen'], pairedAt: expect.any(String) }])
    expect(hub.entry.status().codePending).toBe(false)

    expect(JSON.parse((await get(hub, '/api/items', headers(secret, FRIEND))).body)).toEqual({ scoped: ['garden', 'kitchen'] })
    await expectRefused(hub, 'device', () => get(hub, '/api/items', headers(secret, LOGIN)))
  })

  // shared project: one login is one person, so a second Mac of theirs joins with the name and switch they have
  it('a guest\'s second Mac inherits the login\'s name and agents switch, limited to the new entry\'s projects', async () => {
    const named = { ...guest(lab, '2222222222222222', FRIEND, ['garden', 'orchard']), name: 'Friend', agents: ['garden', 'orchard'] }
    const unnamed = guest(shed, '3333333333333333', OTHER, ['garden'])
    const hub = await startHub({ devices: [], extra: { guests: [named, unnamed] } })
    const made = hub.entry.makeCode({ login: 'Friend@Example.com', projects: ['garden', 'kitchen'] })!
    const paired = await pairWith(hub, FRIEND, made.code)
    expect(paired.status).toBe(200)
    const { device: id } = JSON.parse(paired.body) as { device: string }
    const added = (JSON.parse(readFileSync(hub.file, 'utf8')).guests as Array<Record<string, unknown>>).find((entry) => entry['id'] === id)
    expect(added).toMatchObject({ login: FRIEND, projects: ['garden', 'kitchen'], name: 'Friend', agents: ['garden'] })
    // a login with no name gets neither
    const other = hub.entry.makeCode({ login: OTHER, projects: ['garden'] })!
    const second = await pairWith(hub, OTHER, other.code)
    const { device: otherId } = JSON.parse(second.body) as { device: string }
    const plain = (JSON.parse(readFileSync(hub.file, 'utf8')).guests as Array<Record<string, unknown>>).find((entry) => entry['id'] === otherId)!
    expect(Object.keys(plain).sort()).toEqual(['id', 'label', 'login', 'pairedAt', 'projects', 'secretSha256'])
  })

  it('refuses the owner\'s code to a guest, and keeps it for the owner', async () => {
    const hub = await startHub({ devices: [], extra: { guests: [guest(lab, '2222222222222222')] } })
    const code = await ownerCode(hub)
    // a paired guest's login reaches pairing only while a guest code made for it is pending
    await expectRefused(hub, 'login', () => pairWith(hub, FRIEND, code))
    const doc = JSON.parse(readFileSync(hub.file, 'utf8'))
    expect([doc.devices, doc.guests.length]).toEqual([[], 1])
    const paired = await pairWith(hub, LOGIN, code)
    expect(paired.status).toBe(200)
    expect(Object.keys(JSON.parse(paired.body)).sort()).toEqual(['device', 'ok', 'secret'])
    expect(JSON.parse(readFileSync(hub.file, 'utf8')).devices).toHaveLength(1)
  })

  it('lets no login through step 3 for pairing unless a guest code is waiting for it', async () => {
    const hub = await startHub({ devices: [] })
    await expectRefused(hub, 'login', () => pairWith(hub, FRIEND, 'AAAAA-AAAAA'))
    const made = hub.entry.makeCode({ login: FRIEND, projects: ['garden'] })!
    expect(made).not.toBeNull()
    await expectRefused(hub, 'pair', () => pairWith(hub, FRIEND, 'AAAAA-AAAAA'))
    // a newer code voids it, and with it the guest's way through step 3
    await ownerCode(hub)
    await expectRefused(hub, 'login', () => pairWith(hub, FRIEND, made.code))
  })

  it('refuses a guest with 64 guests in the file, and the code stays void', async () => {
    const many = Array.from({ length: 64 }, (_, i) => guest(shed, (0x1000 + i).toString(16).padStart(16, '0'), OTHER))
    const hub = await startHub({ devices: [], extra: { guests: many } })
    const before = readFileSync(hub.file, 'utf8')
    const made = hub.entry.makeCode({ login: FRIEND, projects: ['garden'] })!
    await expectRefused(hub, 'pair', () => pairWith(hub, FRIEND, made.code))
    expect(readFileSync(hub.file, 'utf8')).toBe(before)
    expect(hub.entry.status().codePending).toBe(false)
  })

  it('still pairs a guest with 63 in the file', async () => {
    const many = Array.from({ length: 63 }, (_, i) => guest(shed, (0x1000 + i).toString(16).padStart(16, '0'), OTHER))
    const hub = await startHub({ devices: [], extra: { guests: many } })
    const made = hub.entry.makeCode({ login: FRIEND, projects: ['garden'] })!
    expect((await pairWith(hub, FRIEND, made.code)).status).toBe(200)
    expect(JSON.parse(readFileSync(hub.file, 'utf8')).guests).toHaveLength(64)
  })

  // #701 slice 4: Settings → Macs asks main, and main asks this route, for a guest code
  it('the loopback code route makes a guest code from a `guest` body, and an owner\'s code from none', async () => {
    const hub = await startHub({ devices: [] })
    const post = (body?: string) => fetch(`http://127.0.0.1:${hub.localPort}/api/remote-entry/code`, {
      method: 'POST',
      headers: { Origin: `http://127.0.0.1:${hub.localPort}`, 'X-Agent-Inbox-Owner': OWNER_TOKEN, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body }),
    })
    const made = await post(JSON.stringify({ guest: { login: FRIEND, projects: ['garden'] } }))
    expect(made.status).toBe(200)
    const { code } = (await made.json()) as { code: string }
    // a guest code: the owner's login cannot use it, the guest's can
    await expectRefused(hub, 'pair', () => pairWith(hub, LOGIN, code))
    expect((await pairWith(hub, FRIEND, code)).status).toBe(200)
    expect(JSON.parse(readFileSync(hub.file, 'utf8')).guests).toHaveLength(1)
    for (const bad of ['not json', '{"guest":{"login":"friend@example.com"}}', '{"guest":{"login":"friend@example.com","projects":["@mesh"]}}', '{"guest":"x"}']) {
      const refused = await post(bad)
      expect(refused.status, bad).toBe(400)
      expect(await refused.json()).toEqual({ error: 'bad_guest' })
    }
    expect(hub.entry.status().codePending).toBe(false)
    expect((await post()).status).toBe(200)
  })

  it.each([
    [{ login: '', projects: ['garden'] }],
    [{ login: FRIEND, projects: ['@sessions'] }],
    [{ login: FRIEND, projects: ['garden', 'bad\u0000name'] }],
    [{ login: 'a\u0007b', projects: [] }],
  ])('makes no guest code for a login or a project the reader would refuse: %j', async (grant) => {
    const hub = await startHub({ devices: [] })
    expect(hub.entry.makeCode(grant)).toBeNull()
    expect(hub.entry.status().codePending).toBe(false)
  })
})

// Shared project: names, and the per-project switch for a guest's agents
describe('remote.json: names and the agents switch (shared project)', () => {
  const read = (extra: Record<string, unknown>, guests: unknown[]) => {
    const dir = scratchDir('remote-guests-')
    const file = writeSetting(dir, setting(4320, [device(owner, '1111111111111111')], { guests, ...extra }))
    const result = readRemoteSetting(file)
    expect(result.ok).toBe(true)
    return (result as { setting: RemoteSetting }).setting
  }
  const named = (id: string, over: Record<string, unknown>, projects: unknown = ['garden', 'kitchen']) => ({ ...guest(lab, id, FRIEND, projects), ...over })

  it('reads a guest\'s name and switch, and the owner\'s own name', () => {
    const read1 = read({ ownerName: 'Owner' }, [named('2222222222222222', { name: 'Friend', agents: ['kitchen', 'garden'] })])
    expect(read1.ownerName).toBe('Owner')
    expect(read1.guests[0]).toMatchObject({ name: 'Friend', agents: ['garden', 'kitchen'] })
  })

  it('reads a file written by 3.7.1, with none of the new fields, as no name and no agents', () => {
    const got = read({}, [guest(lab, '2222222222222222')])
    expect(got.ownerName).toBeNull()
    expect(got.guests[0]).toMatchObject({ name: null, agents: [] })
  })

  it('drops an agents entry outside the guest\'s projects, and a switch it cannot read, never the guest', () => {
    const got = read({}, [
      named('2222222222222222', { agents: ['garden', 'shed'] }),
      named('3333333333333333', { agents: 'garden' }),
      named('4444444444444444', { agents: ['garden', '@mesh'] }),
      named('5555555555555555', { agents: ['garden', 7] }),
    ])
    expect(got.guests.map((g) => [g.id, g.agents])).toEqual([
      ['2222222222222222', ['garden']], ['3333333333333333', []], ['4444444444444444', []], ['5555555555555555', []],
    ])
  })

  it.each([
    ['empty', ''], ['blank', '   '], ['too long', 'x'.repeat(41)], ['a control character', 'Fri\u0007end'], ['a line break inside', 'Fri\nend'], ['not text', 7],
  ])('drops a name that is %s, never the guest or the file', (_why, bad) => {
    const got = read({ ownerName: bad }, [named('2222222222222222', { name: bad })])
    expect(got.ownerName).toBeNull()
    expect(got.guests).toHaveLength(1)
    expect(got.guests[0]!.name).toBeNull()
  })

  it('trims a name, and counts 40 characters, not UTF-16 units', () => {
    const got = read({ ownerName: '  Owner \t' }, [named('2222222222222222', { name: `${'🌱'.repeat(40)}` })])
    expect(got.ownerName).toBe('Owner')
    expect(got.guests[0]!.name).toBe('🌱'.repeat(40))
  })

  it('pins the floor for the switch to 3.8.0, the first release with the person rules', () => {
    expect(remoteEntry.SHARED_MIN_SERVER_VERSION).toBe('3.8.0')
  })
})

describe('the people table follows remote.json (shared project)', () => {
  const settingOf = (extra: Record<string, unknown>, guests: unknown[]) => {
    const dir = scratchDir('remote-guests-')
    const file = writeSetting(dir, setting(4320, [], { guests, ...extra }))
    return { dir, file, setting: (readRemoteSetting(file) as { setting: RemoteSetting }).setting }
  }
  const db = () => openDb(join(scratchDir('remote-guests-'), 'inbox.db'))

  it('gives each guest a person with its name, keeps the name when the file drops it, and follows the owner\'s name', () => {
    const store = db()
    const first = settingOf({ ownerName: 'Owner' }, [{ ...guest(lab, '2222222222222222'), name: 'Friend' }, guest(shed, '3333333333333333', FRIEND, ['kitchen'])])
    syncPeople(store, first.setting)
    const [person] = listPeople(store)
    expect(listPeople(store)).toHaveLength(1)
    expect(personName(store, person!.id)).toBe('Friend')
    expect(personName(store, null)).toBe('Owner')
    // the name is removed from the file: a person's name survives, for their old cards; the owner's does not
    const second = settingOf({}, [guest(lab, '2222222222222222')])
    syncPeople(store, second.setting)
    expect(listPeople(store)).toEqual([person])
    expect(personName(store, person!.id)).toBe('Friend')
    expect(personName(store, null)).toBeNull()
    // a new name replaces it
    syncPeople(store, settingOf({}, [{ ...guest(lab, '2222222222222222'), name: 'Friend B' }]).setting)
    expect(personName(store, person!.id)).toBe('Friend B')
  })

  it('syncs on every re-read of the file by the entry that reads it, and again after a failure', async () => {
    const dir = scratchDir('remote-guests-')
    const store = openDb(join(dir, 'inbox.db'))
    const port = await freePort()
    const file = writeSetting(dir, setting(port, [], { guests: [{ ...guest(lab, '2222222222222222'), name: 'Friend' }], ownerName: 'Owner' }))
    let broken = true
    const entry = startRemoteEntry({
      app: new Hono(), dir, viewerPort: 4319, intervalMs: 3_600_000,
      people: (read) => { if (broken) throw new Error('database is locked'); syncPeople(store, read) },
    })
    open.push(async () => { await entry.close(); store.close() })
    expect(listPeople(store)).toEqual([])
    broken = false
    entry.status()
    expect(personName(store, null)).toBe('Owner')
    expect(personName(store, listPeople(store)[0]!.id)).toBe('Friend')
    writeSetting(dir, setting(port, [], { guests: [{ ...guest(lab, '2222222222222222'), name: 'Friend C' }] }))
    entry.status()
    expect(personName(store, listPeople(store)[0]!.id)).toBe('Friend C')
    expect(personName(store, null)).toBeNull()
    expect(file).toContain('remote.json')
  })
})
