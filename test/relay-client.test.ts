// electron/relay-client.cjs: this Inbox's relay key (kept only through safeStorage), its relay
// settings, the client that speaks protocol v1 to a relay (docs/relay.md), the press gate, and the
// owned IPC channels. Every dependency is injected: no Electron, no network, no Keychain.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { setTimeout as realSleep } from 'node:timers/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeScratchDirs, scratchDir } from './scratch.js'

const relay = createRequire(import.meta.url)('../electron/relay-client.cjs') as typeof import('../electron/relay-client.cjs')
const {
  CHANNELS, createPressGate, createRelayClient, createRelayKeys, createRelaySettings, relayAddress, registerRelayIpc,
} = relay

const CONN_A = `c_${'a'.repeat(32)}`
const CONN_B = `c_${'b'.repeat(32)}`
const NONCE = 'n'.repeat(43)
const ADDRESS = 'https://relay.example.com'

afterEach(() => removeScratchDirs())

// ── a safeStorage stand-in: reversible, never the plain text ─────────────────
function fakeSafeStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (text: string) => Buffer.from(`ENC1:${[...text].reverse().join('')}`, 'utf8'),
    decryptString: (bytes: Buffer) => {
      const text = bytes.toString('utf8')
      if (!text.startsWith('ENC1:')) throw new Error('not ours')
      return [...text.slice(5)].reverse().join('')
    },
  }
}

const rawPublicKey = (base64url: string) => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: base64url }, format: 'jwk' })
const verifies = (publicKey: string, message: string, signature: string) =>
  verify(null, Buffer.from(message, 'utf8'), rawPublicKey(publicKey), Buffer.from(signature, 'base64url'))

describe('the relay key', () => {
  let dir: string
  beforeEach(() => { dir = scratchDir('relay-key-') })

  it('is an Ed25519 pair whose private half is written only encrypted, 0600, and signs what the relay checks', async () => {
    const filePath = join(dir, 'relay-key')
    const keys = createRelayKeys({ safeStorage: fakeSafeStorage(), filePath })
    expect(keys.available()).toBe(true)
    const publicKey = await keys.publicKey()
    expect(publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(publicKey, 'base64url')).toHaveLength(32)
    const signature = await keys.sign(`agent-inbox-relay-v1:${ADDRESS}:${NONCE}`)
    expect(verifies(publicKey, `agent-inbox-relay-v1:${ADDRESS}:${NONCE}`, signature)).toBe(true)
    expect(verifies(publicKey, 'agent-inbox-relay-v1:other', signature)).toBe(false)

    // the file holds only safeStorage's output: no PKCS#8, PEM, JWK or base64 of the private half
    const stored = readFileSync(filePath)
    expect(stored.toString('utf8').startsWith('ENC1:')).toBe(true)
    expect(statSync(filePath).mode & 0o777).toBe(0o600)
    const plain = fakeSafeStorage().decryptString(stored)
    for (const form of [plain, 'PRIVATE KEY', '"d":', Buffer.from(plain).toString('base64')]) {
      expect(stored.includes(Buffer.from(form))).toBe(false)
    }
    // a second store on the same file reads the same key
    const again = createRelayKeys({ safeStorage: fakeSafeStorage(), filePath })
    expect(await again.publicKey()).toBe(publicKey)
  })

  it('with no encryption available: not available, and nothing is written', async () => {
    const filePath = join(dir, 'relay-key')
    const keys = createRelayKeys({ safeStorage: fakeSafeStorage(false), filePath })
    expect(keys.available()).toBe(false)
    await expect(keys.publicKey()).rejects.toThrow()
    expect(existsSync(filePath)).toBe(false)
  })

  it('on Linux’s basic_text backend: not available', () => {
    const storage = { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'basic_text' }
    expect(createRelayKeys({ safeStorage: storage, filePath: join(dir, 'k'), platform: 'linux' }).available()).toBe(false)
  })

  const settlesWithin = <T>(promise: Promise<T>, ms: number) =>
    Promise.race([promise.then(() => 'resolved', () => 'rejected'), new Promise((resolve) => setTimeout(() => resolve('still waiting'), ms))])

  it('refuses a dangling link at the key path at once, makes no key, and leaves the link', async () => {
    const filePath = join(dir, 'relay-key')
    symlinkSync(join(dir, 'nowhere'), filePath)
    let encrypts = 0
    const storage = { ...fakeSafeStorage(), encryptString: (text: string) => { encrypts += 1; return fakeSafeStorage().encryptString(text) } }
    const keys = createRelayKeys({ safeStorage: storage, filePath })
    expect(await settlesWithin(keys.publicKey(), 2_000)).toBe('rejected')
    expect(encrypts).toBe(0)
    expect(lstatSync(filePath).isSymbolicLink()).toBe(true)
    expect(existsSync(join(dir, 'nowhere'))).toBe(false)
  })

  it('refuses a folder or a link to a real file at the key path', async () => {
    mkdirSync(join(dir, 'relay-key'))
    expect(await settlesWithin(createRelayKeys({ safeStorage: fakeSafeStorage(), filePath: join(dir, 'relay-key') }).publicKey(), 2_000)).toBe('rejected')
    const real = join(dir, 'real-key')
    const good = createRelayKeys({ safeStorage: fakeSafeStorage(), filePath: real })
    await good.publicKey()
    symlinkSync(real, join(dir, 'linked-key'))
    expect(await settlesWithin(createRelayKeys({ safeStorage: fakeSafeStorage(), filePath: join(dir, 'linked-key') }).publicKey(), 2_000)).toBe('rejected')
  })

  it('tries again at most once when another process wins the race and its key cannot be found', async () => {
    let links = 0
    const fsImpl = {
      ...fsPromises,
      link: async () => { links += 1; throw Object.assign(new Error('exists'), { code: 'EEXIST' }) },
    }
    const keys = createRelayKeys({ safeStorage: fakeSafeStorage(), filePath: join(dir, 'relay-key'), fsImpl })
    expect(await settlesWithin(keys.publicKey(), 2_000)).toBe('rejected')
    expect(links).toBe(2)
  })

  it('never replaces a key file it cannot decrypt', async () => {
    const filePath = join(dir, 'relay-key')
    writeFileSync(filePath, 'someone else’s bytes')
    const keys = createRelayKeys({ safeStorage: fakeSafeStorage(), filePath })
    await expect(keys.publicKey()).rejects.toThrow()
    expect(readFileSync(filePath, 'utf8')).toBe('someone else’s bytes')
  })
})

describe('the relay address', () => {
  it.each([
    ['https://relay.example.com', 'https://relay.example.com'],
    ['https://relay.example.com/', 'https://relay.example.com'],
    ['  https://Relay.Example.com:8443  ', 'https://relay.example.com:8443'],
  ])('takes %s as %s', (given, address) => {
    expect(relayAddress(given)).toBe(address)
    expect(relayAddress(given, { loopback: true })).toBe(address)
  })

  it.each([
    ['http://127.0.0.1:8787', 'http://127.0.0.1:8787'],
    ['http://localhost:8787/', 'http://localhost:8787'],
  ])('takes the loopback %s only where loopback is allowed (an unpackaged build, for a relay under test)', (given, address) => {
    expect(relayAddress(given, { loopback: true })).toBe(address)
    expect(relayAddress(given)).toBeNull()
    expect(relayAddress(given, { loopback: false })).toBeNull()
  })

  it.each([
    'http://relay.example.com', 'ftp://relay.example.com', 'relay.example.com', 'https://user:pw@relay.example.com',
    'https://relay.example.com/path', 'https://relay.example.com/?q=1', 'https://relay.example.com/#x', 'wss://relay.example.com',
    'http://10.0.0.2:8787', '', 'x'.repeat(301), 7,
  ])('refuses %s', (given) => {
    expect(relayAddress(given)).toBeNull()
    expect(relayAddress(given, { loopback: true })).toBeNull()
  })
})

describe('the relay settings', () => {
  it('reads nothing as off, keeps what is written, 0600, and reads a damaged file as off', async () => {
    const dir = scratchDir('relay-settings-')
    const filePath = join(dir, 'relay-settings.json')
    const settings = createRelaySettings({ filePath })
    expect(await settings.read()).toEqual({ address: null, enabled: false })
    expect(await settings.write({ address: ADDRESS, enabled: true })).toBe(true)
    expect(await settings.read()).toEqual({ address: ADDRESS, enabled: true })
    expect(statSync(filePath).mode & 0o777).toBe(0o600)
    writeFileSync(filePath, '{"schema":1,"address":"http://evil.example.com","enabled":true}')
    expect(await settings.read()).toEqual({ address: null, enabled: false })
    writeFileSync(filePath, 'not json')
    expect(await settings.read()).toEqual({ address: null, enabled: false })
  })
})

// ── a fake relay on the other end of an injected socket ─────────────────────

interface FakeSocket {
  url: string
  init: unknown
  sent: string[]
  closed: { code?: number } | null
  open(): void
  receive(data: unknown): void
  drop(code: number): void
  json(): Array<Record<string, unknown>>
}

/** `silent`: a socket whose close() never reports back, as a half-open one may not. */
function socketFactory({ silent = false } = {}) {
  const sockets: FakeSocket[] = []
  const make = (url: string, init?: unknown) => {
    const socket = {
      url,
      sent: [] as string[],
      closed: null as { code?: number } | null,
      onopen: null as null | (() => void),
      onmessage: null as null | ((event: { data: unknown }) => void),
      onclose: null as null | ((event: { code: number }) => void),
      onerror: null as null | (() => void),
      send(data: string) { this.sent.push(data) },
      close(code?: number) {
        if (this.closed) return
        this.closed = { code }
        if (!silent) this.onclose?.({ code: code ?? 1005 })
      },
    }
    const fake: FakeSocket = {
      url,
      init,
      get sent() { return socket.sent },
      get closed() { return socket.closed },
      open: () => socket.onopen?.(),
      receive: (data) => socket.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) }),
      drop: (code) => {
        socket.closed ??= { code }
        socket.onclose?.({ code })
      },
      json: () => socket.sent.filter((text) => text !== 'ping').map((text) => JSON.parse(text) as Record<string, unknown>),
    }
    sockets.push(fake)
    return socket
  }
  return { sockets, make }
}

/**
 * `slowKeyMs`: every file step of making or reading the key takes that long in real time (not the fake
 * clock), as on a busy CI runner; `platform`: the platform the key store checks, as on a Linux runner.
 */
function harness(over: {
  settings?: { address: string | null; enabled: boolean }; ops?: unknown; openOps?: () => unknown; random?: () => number; silent?: boolean; loopback?: boolean
  slowKeyMs?: number; platform?: string
} = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-12-04T12:00:00.000Z'))
  const dir = scratchDir('relay-client-')
  // every call on safeStorage, and on keys.available(), is counted: the Keychain is touched only when the relay is on
  const storageCalls: string[] = []
  const storage = over.platform === 'linux' ? { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'gnome_libsecret' } : fakeSafeStorage()
  const counted = Object.fromEntries(Object.entries(storage).map(([name, fn]) => [name, (...args: unknown[]) => {
    storageCalls.push(name)
    return (fn as (...a: unknown[]) => unknown)(...args)
  }])) as unknown as ReturnType<typeof fakeSafeStorage>
  const slow = over.slowKeyMs
  const fsImpl = slow === undefined ? fsPromises : Object.fromEntries(Object.entries(fsPromises).map(([name, fn]) => [name,
    typeof fn === 'function' ? async (...args: unknown[]) => { await realSleep(slow); return (fn as (...a: unknown[]) => unknown)(...args) } : fn]))
  const realKeys = createRelayKeys({ safeStorage: counted, filePath: join(dir, 'relay-key'), fsImpl, ...(over.platform ? { platform: over.platform } : {}) })
  const availableCalls: number[] = []
  const keys = { ...realKeys, available: () => { availableCalls.push(1); return realKeys.available() } }
  let stored = over.settings ?? { address: ADDRESS, enabled: true }
  const writes: Array<{ address: string | null; enabled: boolean }> = []
  const settings = {
    read: async () => ({ ...stored }),
    write: async (next: { address: string | null; enabled: boolean }) => { stored = { ...next }; writes.push({ ...next }); return true },
  }
  const calls: Array<[string, string, unknown]> = []
  const contexts: unknown[] = []
  const ops = over.ops === undefined
    ? { call: (conn: string, tool: string, args: unknown, context?: unknown) => { calls.push([conn, tool, args]); contexts.push(context); return { ok: true, data: { id: 'item-1' } } } }
    : over.ops
  const { sockets, make } = socketFactory({ silent: over.silent === true })
  const changes: number[] = []
  const logged: string[] = []
  const client = createRelayClient({
    keys, settings, openOps: (over.openOps ?? (() => ops)) as never, socket: make, version: '3.5.0', allowLoopback: over.loopback ?? true,
    random: over.random ?? (() => 1), onChange: () => changes.push(1), log: (line: string) => logged.push(line),
  })
  return { client, keys, sockets, calls, contexts, writes, changes, logged, stored: () => stored, dir, storageCalls, availableCalls }
}

/** Lets the client's own awaits (settings, keys, signing) run. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(0)
}

/**
 * Waits for `done()` itself, for work that takes real time (the key's file steps), never for a fixed
 * number of turns: the fake clock's due work runs, then a real pause lets file I/O finish. Gives up
 * after `ms` of real time, naming what it waited for.
 */
async function until(done: () => boolean, what: string, ms = 10_000) {
  const end = performance.now() + ms
  while (!done()) {
    if (performance.now() > end) throw new Error(`until(): ${what} did not happen within ${ms} ms`)
    await vi.advanceTimersByTimeAsync(0)
    await realSleep(5)
  }
}

async function online(h: ReturnType<typeof harness>, connections: unknown[] = [{ id: CONN_A, label: 'Claude', keys: 1 }]) {
  await h.client.start()
  await settle()
  const socket = h.sockets.at(-1)!
  socket.open()
  socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
  await settle()
  socket.receive({ t: 'welcome', v: 1, inbox: 'in_0123', entitled: true, status: 'Connected.', retry_after: 0, connections })
  await settle()
  return socket
}

describe('the Keychain is touched only when the relay is on (a launch with it off never is)', () => {
  afterEach(() => vi.useRealTimers())

  it('start(), view() and the Settings block with the relay off call nothing on safeStorage, and no key is shown', async () => {
    const h = harness({ settings: { address: null, enabled: false } })
    await h.client.start()
    await settle()
    for (let n = 0; n < 3; n += 1) expect(await h.client.view()).toMatchObject({ available: true, enabled: false, state: 'off', key: null })
    expect(h.storageCalls).toEqual([])
    expect(h.availableCalls).toEqual([])
    expect(h.sockets).toHaveLength(0)
  })

  it('also when the settings say off at a saved address', async () => {
    const h = harness({ settings: { address: ADDRESS, enabled: false } })
    await h.client.start()
    await h.client.view()
    await h.client.turnOff()
    await h.client.view()
    expect(h.storageCalls).toEqual([])
    expect(h.availableCalls).toEqual([])
  })

  it('Turn on makes the key; after Turn off the key loaded this run is still shown, with no new safeStorage call', async () => {
    // a busy Linux runner: making the key takes real time, after Turn on has answered
    const h = harness({ settings: { address: null, enabled: false }, slowKeyMs: 150, platform: 'linux' })
    await h.client.start()
    expect(await h.client.turnOn(ADDRESS)).toEqual({ ok: true })
    // the key is made in the background after Turn on answers: wait for it, and for the connect it starts
    await until(() => h.keys.peek() !== null && h.sockets.length === 1, 'the key made and the socket opened')
    expect(h.storageCalls).toContain('encryptString')
    expect(h.availableCalls.length).toBeGreaterThan(0)
    expect(await h.client.turnOff()).toEqual({ ok: true })
    const before = { storage: h.storageCalls.length, available: h.availableCalls.length }
    const key = await h.keys.publicKey()
    expect(await h.client.view()).toMatchObject({ state: 'off', key })
    expect(h.storageCalls.length).toBe(before.storage)
    expect(h.availableCalls.length).toBe(before.available)
  })

  it('keys.available() is asked only by Turn on: never by start, connect or view with the relay on', async () => {
    const h = harness()
    await online(h)
    await h.client.view()
    expect(h.availableCalls).toEqual([])
    // the relay is on: the key is read (safeStorage) to connect and to show it
    expect(h.storageCalls.length).toBeGreaterThan(0)
  })

  it('stop() returns at once and leaves no timer or socket to keep the process alive', async () => {
    const h = harness()
    const socket = await online(h)
    const made = h.client.createKey('Claude')
    await settle()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    expect(h.client.stop()).toBeUndefined()
    expect(socket.closed).toEqual({ code: 1000 })
    expect(vi.getTimerCount()).toBe(0)
    expect(await made).toEqual({ ok: false, reason: 'offline' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.sockets).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop() while waiting to retry clears that wait too', async () => {
    const h = harness()
    await h.client.start()
    await settle()
    h.sockets[0]!.drop(1006)
    await settle()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    h.client.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the client against a fake relay', () => {
  afterEach(() => vi.useRealTimers())

  it('connects to <relay>/connect and answers the challenge with a signature over the protocol’s words', async () => {
    const h = harness()
    await h.client.start()
    await settle()
    const socket = h.sockets[0]!
    expect(socket.url).toBe('wss://relay.example.com/connect')
    socket.open()
    socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    const [hello] = socket.json()
    expect(hello).toEqual({ t: 'hello', v: 1, key: await h.keys.publicKey(), sig: expect.any(String), app: '3.5.0' })
    // the signed words name the relay this Inbox dialed, so the signature is good at that relay alone
    expect(verifies(hello!.key as string, `agent-inbox-relay-v1:${ADDRESS}:${NONCE}`, hello!.sig as string)).toBe(true)
    expect(verifies(hello!.key as string, `agent-inbox-relay-v1:${NONCE}`, hello!.sig as string)).toBe(false)
  })

  it('a relay at another origin cannot use the signature: it checks against its own origin and fails', async () => {
    const h = harness({ settings: { address: 'http://127.0.0.1:8787', enabled: true } })
    await h.client.start()
    await settle()
    const socket = h.sockets[0]!
    expect(socket.url).toBe('ws://127.0.0.1:8787/connect')
    socket.open()
    socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    const [hello] = socket.json()
    const relayCheck = (origin: string) => verifies(hello!.key as string, `agent-inbox-relay-v1:${origin}:${NONCE}`, hello!.sig as string)
    expect(relayCheck('http://127.0.0.1:8787')).toBe(true)
    for (const other of [ADDRESS, 'https://127.0.0.1:8787', 'http://127.0.0.1:8788', 'http://localhost:8787', 'http://127.0.0.1:8787/']) {
      expect(relayCheck(other), other).toBe(false)
    }
  })

  it('sends nothing but ping between its hello and the welcome', async () => {
    const h = harness()
    await h.client.start()
    await settle()
    const socket = h.sockets[0]!
    socket.open()
    socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    expect(socket.sent).toHaveLength(1)
    expect(await h.client.createKey('Claude')).toEqual({ ok: false, reason: 'offline' })
    expect(await h.client.removeConnection(CONN_A)).toEqual({ ok: false, reason: 'not_found' })
    socket.receive({ t: 'ack', req: 'r', ok: true })
    socket.receive('pong')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(socket.sent.slice(1).filter((frame) => frame !== 'ping')).toEqual([])
    // a call before the welcome is refused by closing, never answered
    socket.receive({ t: 'call', id: 'r1', conn: CONN_A, tool: 'pending', args: {} })
    await settle()
    expect(socket.sent.slice(1).filter((frame) => frame !== 'ping')).toEqual([])
    expect(h.calls).toEqual([])
  })

  it('sends the public key in X-Agent-Inbox-Key on every connect, the same key the hello carries', async () => {
    const h = harness({ random: () => 0 })
    await h.client.start()
    await settle()
    const socket = h.sockets[0]!
    expect(socket.init).toEqual({ headers: { 'X-Agent-Inbox-Key': await h.keys.publicKey() } })
    socket.open()
    socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    expect(socket.json()[0]!.key).toBe((socket.init as { headers: Record<string, string> }).headers['X-Agent-Inbox-Key'])
    socket.drop(1006)
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(h.sockets).toHaveLength(2)
    expect(h.sockets[1]!.init).toEqual(socket.init)
  })

  it('goes online on welcome, with the relay’s status as plain text and its connections', async () => {
    const h = harness()
    await online(h, [{ id: CONN_A, label: 'Claude', keys: 1 }, { id: CONN_B, label: 'Phone', keys: 0 }])
    expect(await h.client.view()).toMatchObject({
      available: true, address: ADDRESS, enabled: true, state: 'online', status: 'Connected.',
      key: await h.keys.publicKey(),
      connections: [{ id: CONN_A, label: 'Claude', keys: 1 }, { id: CONN_B, label: 'Phone', keys: 0 }],
    })
  })

  it('cuts the relay’s status to 200 characters and drops its control characters', async () => {
    const h = harness()
    await h.client.start()
    await settle()
    const socket = h.sockets[0]!
    socket.open()
    socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    socket.receive({ t: 'welcome', v: 1, inbox: 'in_0123', entitled: true, status: `a\u0007b‮${'x'.repeat(300)}`, retry_after: 0, connections: [] })
    await settle()
    const view = await h.client.view() as { status: string }
    expect(view.status).toHaveLength(200)
    expect(view.status).not.toMatch(/[\u0000-\u001f\u007f‮]/)
  })

  it.each([
    ['101 emoji', '\u{1F600}'.repeat(101)],
    ['199 letters and an emoji across the cut', `${'x'.repeat(199)}\u{1F600}`],
  ])('cuts the status by UTF-16 units, as the page counts, with no half emoji left: %s', async (_name, status) => {
    const h = harness()
    const socket = await online(h, [{ id: CONN_A, label: '\u{1F600}'.repeat(31), keys: 1 }])
    socket.receive({ t: 'replaced' })
    const view = await h.client.view() as { status: string; connections: Array<{ label: string }> }
    expect(view.connections[0]!.label.length).toBeLessThanOrEqual(60)
    expect(view.connections[0]!.label).not.toMatch(/[\uD800-\uDBFF]$/)
    vi.useRealTimers()
    const again = harness()
    await again.client.start()
    await settle()
    const s2 = again.sockets[0]!
    s2.open()
    s2.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    s2.receive({ t: 'welcome', v: 1, inbox: 'in_0123', entitled: true, status, retry_after: 0, connections: [] })
    await settle()
    const seen = (await again.client.view() as { status: string }).status
    expect(seen.length).toBeLessThanOrEqual(200)
    expect(seen).not.toMatch(/[\uD800-\uDBFF]$/)
    expect(seen.startsWith(status.slice(0, 2))).toBe(true)
  })

  it('an unavailable view still says whether the settings are on, and where', async () => {
    const h = harness({ ops: null })
    await h.client.start()
    expect(await h.client.view()).toEqual({ available: false, reason: 'store', enabled: true, address: ADDRESS })
  })

  it('sends ping every 30 seconds while online', async () => {
    const h = harness()
    const socket = await online(h)
    const pings = () => socket.sent.filter((text) => text === 'ping').length
    expect(pings()).toBe(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(pings()).toBe(1)
    for (let n = 0; n < 2; n += 1) {
      socket.receive('pong')
      await vi.advanceTimersByTimeAsync(30_000)
    }
    expect(pings()).toBe(3)
  })

  it('runs a call against the store for its connection and answers with the same id', async () => {
    const h = harness()
    const socket = await online(h)
    socket.receive({ t: 'call', id: '6d1f3c1e-0000-4000-8000-000000000001', conn: CONN_A, tool: 'ask', args: { title: 'Pick one' } })
    await settle()
    expect(h.calls).toEqual([[CONN_A, 'ask', { title: 'Pick one' }]])
    expect(socket.json().at(-1)).toEqual({ t: 'result', id: '6d1f3c1e-0000-4000-8000-000000000001', ok: true, data: { id: 'item-1' } })
  })

  it('answers at most 30 calls a minute per connection, then busy until the minute refills', async () => {
    const h = harness()
    const socket = await online(h, [{ id: CONN_A, label: 'Claude', keys: 1 }, { id: CONN_B, label: 'Phone', keys: 1 }])
    for (let n = 0; n < 31; n += 1) socket.receive({ t: 'call', id: `a${n}`, conn: CONN_A, tool: 'pending', args: {} })
    socket.receive({ t: 'call', id: 'b0', conn: CONN_B, tool: 'pending', args: {} })
    await settle()
    const results = socket.json().filter((frame) => frame.t === 'result')
    expect(results.filter((frame) => frame.ok === true)).toHaveLength(31)
    expect(results.find((frame) => frame.id === 'a30')).toEqual({ t: 'result', id: 'a30', ok: false, error: 'busy' })
    expect(results.find((frame) => frame.id === 'b0')).toMatchObject({ ok: true })
    expect(h.calls).toHaveLength(31)
    await vi.advanceTimersByTimeAsync(2_000)
    socket.receive({ t: 'call', id: 'a31', conn: CONN_A, tool: 'pending', args: {} })
    await settle()
    expect(socket.json().at(-1)).toMatchObject({ id: 'a31', ok: true })
  })

  it('tells the store the connection’s label, for the item’s stream', async () => {
    const h = harness()
    const socket = await online(h, [{ id: CONN_A, label: 'Claude', keys: 1 }])
    socket.receive({ t: 'call', id: 'r', conn: CONN_A, tool: 'ask', args: { title: 't' } })
    await settle()
    expect(h.contexts).toEqual([{ label: 'Claude' }])
  })

  it('says whether the relay has added this Inbox in this run (added), for the key’s place in Settings', async () => {
    const h = harness()
    await h.client.start()
    await settle()
    expect(await h.client.view()).toMatchObject({ added: false })
    const socket = h.sockets[0]!
    socket.open()
    socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    socket.receive({ t: 'welcome', v: 1, inbox: null, entitled: false, status: '', retry_after: 3600, connections: [] })
    expect(await h.client.view()).toMatchObject({ added: false, state: 'not_added' })
    vi.useRealTimers()
    const later = harness()
    await online(later)
    expect(await later.client.view()).toMatchObject({ added: true })
    expect(await later.client.turnOff()).toEqual({ ok: true })
    expect(await later.client.view()).toMatchObject({ added: true, state: 'off' })
  })

  it('passes a store refusal on as its word, and refuses a connection it does not have', async () => {
    const h = harness({ ops: { call: () => ({ ok: false, error: 'bad_request' }) } })
    const socket = await online(h)
    socket.receive({ t: 'call', id: 'r1', conn: CONN_A, tool: 'ask', args: {} })
    socket.receive({ t: 'call', id: 'r2', conn: CONN_B, tool: 'ask', args: { title: 't' } })
    await settle()
    expect(socket.json().slice(-2)).toEqual([
      { t: 'result', id: 'r1', ok: false, error: 'bad_request' },
      { t: 'result', id: 'r2', ok: false, error: 'unknown_connection' },
    ])
  })

  it.each([
    ['text that is not JSON', 'not json'],
    ['an array', '[1]'],
    ['an unknown frame', { t: 'shell', cmd: 'ls' }],
    ['a frame over 64 KiB', { t: 'call', id: 'r', conn: CONN_A, tool: 'ask', args: { title: 'x'.repeat(70_000) } }],
    ['a call with no id', { t: 'call', conn: CONN_A, tool: 'ask', args: {} }],
  ])('closes with 1008 on %s, echoing nothing', async (_name, frame) => {
    const h = harness()
    const socket = await online(h)
    const before = socket.sent.length
    socket.receive(frame)
    await settle()
    expect(socket.closed).toEqual({ code: 1008 })
    expect(socket.sent.length).toBe(before)
    expect(h.calls).toEqual([])
  })

  it('closes with 1008 on a call before the welcome', async () => {
    const h = harness()
    await h.client.start()
    await settle()
    const socket = h.sockets[0]!
    socket.open()
    socket.receive({ t: 'call', id: 'r', conn: CONN_A, tool: 'ask', args: { title: 't' } })
    await settle()
    expect(socket.closed).toEqual({ code: 1008 })
    expect(h.calls).toEqual([])
  })

  it('creates a connector key: a new connection, the key’s hash to the relay, the key once to the caller', async () => {
    const h = harness()
    const socket = await online(h, [])
    const made = h.client.createKey('Claude')
    await settle()
    const add = socket.json().at(-1)!
    expect(add).toMatchObject({ t: 'key_add', label: 'Claude' })
    expect(add.conn).toMatch(/^c_[0-9a-f]{32}$/)
    expect(add.req).toMatch(/^[0-9a-f-]{36}$/)
    expect(add.hash).toMatch(/^[0-9a-f]{64}$/)
    socket.receive({ t: 'ack', req: add.req, ok: true })
    const answer = await made as { ok: true; key: string; url: string }
    expect(answer).toEqual({ ok: true, key: expect.stringMatching(/^irk_[A-Za-z0-9_-]{43}$/), url: `${ADDRESS}/mcp`, label: 'Claude' })
    expect(createHash('sha256').update(answer.key).digest('hex')).toBe(add.hash)
    // only the hash went out
    expect(socket.sent.join('\n')).not.toContain(answer.key)
    expect(await h.client.view()).toMatchObject({ connections: [{ id: add.conn, label: 'Claude', keys: 1 }] })
    // and a call on the new connection is served
    socket.receive({ t: 'call', id: 'r', conn: add.conn, tool: 'pending', args: {} })
    await settle()
    expect(h.calls.at(-1)).toEqual([add.conn, 'pending', {}])
  })

  it('a refused key_add returns the relay’s word and adds nothing', async () => {
    const h = harness()
    const socket = await online(h, [])
    const made = h.client.createKey('Claude')
    await settle()
    socket.receive({ t: 'ack', req: socket.json().at(-1)!.req, ok: false, error: 'too_many' })
    expect(await made).toEqual({ ok: false, reason: 'too_many' })
    expect(await h.client.view()).toMatchObject({ connections: [] })
  })

  it('an unanswered key_add gives up after 10 seconds', async () => {
    const h = harness()
    await online(h, [])
    const made = h.client.createKey('Claude')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await made).toEqual({ ok: false, reason: 'no_answer' })
  })

  it('refuses a key while offline, with a bad label, and past ten connections', async () => {
    const offline = harness({ settings: { address: ADDRESS, enabled: false } })
    await offline.client.start()
    expect(await offline.client.createKey('Claude')).toEqual({ ok: false, reason: 'offline' })
    vi.useRealTimers()
    const h = harness()
    const ten = Array.from({ length: 10 }, (_, n) => ({ id: `c_${String(n).padStart(32, '0')}`, label: `L${n}`, keys: 1 }))
    const socket = await online(h, ten)
    const before = socket.sent.length
    expect(await h.client.createKey('')).toEqual({ ok: false, reason: 'bad_label' })
    expect(await h.client.createKey('x'.repeat(61))).toEqual({ ok: false, reason: 'bad_label' })
    expect(await h.client.createKey('a\nb')).toEqual({ ok: false, reason: 'bad_label' })
    expect(await h.client.createKey('Claude')).toEqual({ ok: false, reason: 'too_many' })
    expect(socket.sent.length).toBe(before)
  })

  it('removes a connection: key_remove, then it is gone', async () => {
    const h = harness()
    const socket = await online(h, [{ id: CONN_A, label: 'Claude', keys: 2 }])
    const removed = h.client.removeConnection(CONN_A)
    await settle()
    const sent = socket.json().at(-1)!
    expect(sent).toEqual({ t: 'key_remove', req: expect.any(String), conn: CONN_A })
    socket.receive({ t: 'ack', req: sent.req, ok: true })
    expect(await removed).toEqual({ ok: true })
    expect(await h.client.view()).toMatchObject({ connections: [] })
    expect(await h.client.removeConnection(CONN_B)).toEqual({ ok: false, reason: 'not_found' })
  })

  it('replaced: says so, turns itself off and does not reconnect', async () => {
    const h = harness()
    const socket = await online(h)
    socket.receive({ t: 'replaced' })
    socket.drop(4000)
    await settle()
    expect(await h.client.view()).toMatchObject({ state: 'replaced', enabled: false })
    expect(h.stored()).toEqual({ address: ADDRESS, enabled: false })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.sockets).toHaveLength(1)
    // until the person turns it on again
    expect(await h.client.turnOn(ADDRESS)).toEqual({ ok: true })
    await settle()
    expect(h.sockets).toHaveLength(2)
  })

  it('reconnects with backoff from 1 second, doubling, up to 5 minutes, with jitter', async () => {
    const h = harness({ random: () => 0 })
    await h.client.start()
    await settle()
    const delays: number[] = []
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const count = h.sockets.length
      h.sockets.at(-1)!.drop(1006)
      await settle()
      let waited = 0
      while (h.sockets.length === count && waited < 400_000) {
        await vi.advanceTimersByTimeAsync(100)
        waited += 100
      }
      delays.push(waited)
    }
    // jitter 0 is half the step: 0.5 s, 1 s, 2 s … then half of 5 minutes
    expect(delays.slice(0, 4)).toEqual([500, 1000, 2000, 4000])
    expect(delays.at(-1)).toBe(150_000)
    expect(Math.max(...delays)).toBe(150_000)
  })

  it('with full jitter waits the whole step, and a welcome resets the steps', async () => {
    const h = harness({ random: () => 1 })
    const first = await online(h)
    first.drop(1006)
    await settle()
    await vi.advanceTimersByTimeAsync(999)
    expect(h.sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(h.sockets).toHaveLength(2)
  })

  it.each([
    [4003, null, true, 'This Inbox isn’t added to the relay yet.', 'not_added'],
    [4002, 'in_0123', false, 'Remote access isn’t active for this Inbox.', 'not_active'],
  ])('on %s waits the welcome’s retry_after before trying again', async (code, inbox, entitled, status, state) => {
    const h = harness()
    await h.client.start()
    await settle()
    const socket = h.sockets[0]!
    socket.open()
    socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
    await settle()
    socket.receive({ t: 'welcome', v: 1, inbox, entitled, status, retry_after: 3600, connections: [] })
    socket.drop(code)
    await settle()
    expect(await h.client.view()).toMatchObject({ state, status })
    await vi.advanceTimersByTimeAsync(3_599_000)
    expect(h.sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(h.sockets).toHaveLength(2)
  })

  it('a socket that never reports its close: a bad frame still moves to retrying, and a new socket comes', async () => {
    const h = harness({ silent: true })
    const first = await online(h)
    first.receive('not json')
    await settle()
    expect(first.closed).toEqual({ code: 1008 })
    expect(await h.client.view()).toMatchObject({ state: 'retrying' })
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(h.sockets).toHaveLength(2)
  })

  it('a late close from the old socket leaves the new connection alone', async () => {
    const h = harness({ silent: true })
    const first = await online(h)
    first.receive('not json')
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    const second = await online(h)
    expect(second).not.toBe(first)
    expect(await h.client.view()).toMatchObject({ state: 'online' })
    first.drop(1006)
    await settle()
    expect(await h.client.view()).toMatchObject({ state: 'online' })
    // ten minutes with the new relay answering every ping: no other socket is made
    for (let n = 0; n < 20; n += 1) {
      await vi.advanceTimersByTimeAsync(30_000)
      second.receive('pong')
    }
    expect(h.sockets).toHaveLength(2)
    // and the new one still serves calls
    second.receive({ t: 'call', id: 'r', conn: CONN_A, tool: 'pending', args: {} })
    await settle()
    expect(second.json().at(-1)).toMatchObject({ t: 'result', id: 'r', ok: true })
  })

  it('a relay that stops answering ping: after two missed pongs the socket is ended and a new one comes', async () => {
    const h = harness({ silent: true })
    const socket = await online(h)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(socket.closed).toBeNull()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(socket.closed).not.toBeNull()
    expect(await h.client.view()).toMatchObject({ state: 'retrying' })
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(h.sockets).toHaveLength(2)
  })

  it('a relay that answers every ping keeps its socket', async () => {
    const h = harness()
    const socket = await online(h)
    for (let n = 0; n < 10; n += 1) {
      await vi.advanceTimersByTimeAsync(30_000)
      socket.receive('pong')
    }
    expect(socket.closed).toBeNull()
    expect(h.sockets).toHaveLength(1)
  })

  it('a refusal that names no Inbox is told apart by its close: 4002 is not active, 4003 not added', async () => {
    for (const [code, state, added] of [[4002, 'not_active', true], [4003, 'not_added', false]] as const) {
      const h = harness()
      await h.client.start()
      await settle()
      const socket = h.sockets[0]!
      socket.open()
      socket.receive({ t: 'challenge', v: 1, nonce: NONCE })
      await settle()
      socket.receive({ t: 'welcome', v: 1, inbox: null, entitled: false, status: '', retry_after: 3600, connections: [] })
      socket.drop(code)
      await settle()
      expect(await h.client.view()).toMatchObject({ state, added })
      vi.useRealTimers()
    }
  })

  it('turning off closes the socket and stops every retry', async () => {
    const h = harness()
    const socket = await online(h)
    expect(await h.client.turnOff()).toEqual({ ok: true })
    expect(socket.closed).toEqual({ code: 1000 })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.sockets).toHaveLength(1)
    expect(await h.client.view()).toMatchObject({ state: 'off', enabled: false })
  })

  it('turning on refuses an address that is not one, and saves nothing', async () => {
    const h = harness({ settings: { address: null, enabled: false } })
    await h.client.start()
    expect(await h.client.turnOn('http://relay.example.com')).toEqual({ ok: false, reason: 'bad_address' })
    expect(h.writes).toEqual([])
    expect(h.sockets).toHaveLength(0)
  })

  it('without encryption it is not available and never connects', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const dir = scratchDir('relay-client-')
    const { sockets, make } = socketFactory()
    const client = createRelayClient({
      keys: createRelayKeys({ safeStorage: fakeSafeStorage(false), filePath: join(dir, 'relay-key') }),
      settings: { read: async () => ({ address: ADDRESS, enabled: true }), write: async () => true },
      openOps: () => ({ call: () => ({ ok: true, data: {} }) }), socket: make, version: '3.5.0',
    })
    await client.start()
    await settle()
    expect(sockets).toHaveLength(0)
    expect(await client.view()).toEqual({ available: false, reason: 'no_keychain', enabled: true, address: ADDRESS })
    expect(await client.turnOn(ADDRESS)).toEqual({ ok: false, reason: 'no_keychain' })
    // Turn off clears it, and a refused Turn on leaves the block able to try again
    expect(await client.turnOff()).toMatchObject({ ok: true })
    expect(await client.turnOn(ADDRESS)).toEqual({ ok: false, reason: 'no_keychain' })
    expect(await client.view()).toMatchObject({ available: true, enabled: false, key: null })
  })

  it('a packaged build refuses a loopback address to turn on, and does not connect to one it finds saved', async () => {
    const h = harness({ settings: { address: 'http://127.0.0.1:8787', enabled: true }, loopback: false })
    await h.client.start()
    await settle()
    expect(h.sockets).toHaveLength(0)
    expect(await h.client.turnOn('http://127.0.0.1:8787')).toEqual({ ok: false, reason: 'bad_address' })
    expect(h.sockets).toHaveLength(0)
  })

  it('asks for the store again on the next call when it could not load the first time', async () => {
    let tries = 0
    const h = harness({ openOps: () => (++tries === 1 ? null : { call: () => ({ ok: true, data: {} }) }) })
    expect(await h.client.view()).toMatchObject({ available: false, reason: 'store' })
    expect(await h.client.view()).toMatchObject({ available: true })
    expect(tries).toBe(2)
  })

  it('without the store it is not available', async () => {
    const h = harness({ ops: null })
    await h.client.start()
    await settle()
    expect(h.sockets).toHaveLength(0)
    expect(await h.client.view()).toMatchObject({ available: false, reason: 'store' })
  })

  it('logs reason words only: never a key, a status, an argument or an address', async () => {
    const h = harness()
    const socket = await online(h, [])
    socket.receive({ t: 'call', id: 'r', conn: CONN_A, tool: 'ask', args: { title: 'SECRET-TITLE' } })
    socket.receive('not json SECRET-FRAME')
    await settle()
    const text = h.logged.join('\n')
    for (const leak of ['SECRET', 'relay.example.com', await h.keys.publicKey(), 'Connected.']) expect(text).not.toContain(leak)
    for (const line of h.logged) expect(line).toMatch(/^relay: [a-z_ ]+$/)
  })
})

// ── the press gate and the owned channels ───────────────────────────────────

describe('the press gate', () => {
  it('opens for a key press or click in the last 5 seconds in a focused window, once', () => {
    let t = 1_000
    const gate = createPressGate({ now: () => t })
    expect(gate.take(true)).toBe(false)
    gate.record({ type: 'mouseMove' })
    expect(gate.take(true)).toBe(false)
    gate.record({ type: 'mouseDown' })
    t += 4_999
    expect(gate.take(false)).toBe(false)
    expect(gate.take(true)).toBe(true)
    expect(gate.take(true)).toBe(false)
    gate.record({ type: 'keyDown' })
    t += 5_000
    expect(gate.take(true)).toBe(false)
  })
})

describe('the owned IPC channels', () => {
  type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
  function register(over: { owned?: boolean; press?: boolean } = {}) {
    const handlers = new Map<string, Handler>()
    const ipcMain = { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) }
    const used: string[] = []
    const client = new Proxy({}, {
      get: (_t, name) => (name === 'then' ? undefined : async (...args: unknown[]) => { used.push(`${String(name)}(${JSON.stringify(args)})`); return { ok: true } }),
    })
    const pressed: unknown[] = []
    registerRelayIpc({
      ipcMain, settled: async () => {}, relay: () => client as never,
      isOwned: () => over.owned !== false,
      takePress: (event: unknown) => { pressed.push(event); return over.press !== false },
    })
    return { handlers, used, pressed }
  }
  const event = { sender: {} }

  it('registers exactly its five channels, all agent-inbox:relay-*', () => {
    const { handlers } = register()
    expect([...handlers.keys()].sort()).toEqual(Object.values(CHANNELS).filter((c) => c !== CHANNELS.changed).sort())
    for (const channel of handlers.keys()) expect(channel).toMatch(/^agent-inbox:relay-[a-z-]+$/)
  })

  it('a sender that is not this Mac’s own page gets { available: false } and reaches nothing, not even the press', async () => {
    const { handlers, used, pressed } = register({ owned: false })
    expect(await handlers.get(CHANNELS.view)!(event)).toEqual({ available: false })
    expect(await handlers.get(CHANNELS.turnOn)!(event, ADDRESS)).toEqual({ available: false })
    expect(await handlers.get(CHANNELS.turnOff)!(event)).toEqual({ available: false })
    expect(await handlers.get(CHANNELS.createKey)!(event, 'Claude')).toEqual({ available: false })
    expect(await handlers.get(CHANNELS.remove)!(event, CONN_A)).toEqual({ available: false })
    expect(used).toEqual([])
    expect(pressed).toEqual([])
  })

  it('turning on, creating a key and removing need a fresh press; viewing and turning off do not', async () => {
    const { handlers, used } = register({ press: false })
    expect(await handlers.get(CHANNELS.turnOn)!(event, ADDRESS)).toEqual({ ok: false, reason: 'no_press' })
    expect(await handlers.get(CHANNELS.createKey)!(event, 'Claude')).toEqual({ ok: false, reason: 'no_press' })
    expect(await handlers.get(CHANNELS.remove)!(event, CONN_A)).toEqual({ ok: false, reason: 'no_press' })
    expect(used).toEqual([])
    await handlers.get(CHANNELS.view)!(event)
    await handlers.get(CHANNELS.turnOff)!(event)
    expect(used).toEqual(['view([])', 'turnOff([])'])
  })

  it('with a press, each passes exactly its one argument on', async () => {
    const { handlers, used } = register()
    await handlers.get(CHANNELS.turnOn)!(event, ADDRESS)
    await handlers.get(CHANNELS.createKey)!(event, 'Claude')
    await handlers.get(CHANNELS.remove)!(event, CONN_A)
    expect(used).toEqual([`turnOn(["${ADDRESS}"])`, 'createKey(["Claude"])', `removeConnection(["${CONN_A}"])`])
  })

  it.each([
    ['view', [1]],
    ['turnOn', []], ['turnOn', [7]], ['turnOn', [ADDRESS, 'more']], ['turnOn', ['x'.repeat(301)]],
    ['turnOff', [true]],
    ['createKey', []], ['createKey', [{ label: 'Claude' }]], ['createKey', ['x'.repeat(201)]],
    ['remove', []], ['remove', ['c_short']], ['remove', [CONN_A, CONN_B]],
  ] as const)('%s refuses the arguments %j before anything else', async (name, args) => {
    const { handlers, used, pressed } = register()
    expect(await handlers.get(CHANNELS[name])!(event, ...args)).toEqual({ ok: false, reason: 'bad_request' })
    expect(used).toEqual([])
    expect(pressed).toEqual([])
  })
})

it('has no plan, price or host words (public repository)', () => {
  const text = readFileSync(join(import.meta.dirname, '..', 'electron', 'relay-client.cjs'), 'utf8')
  expect(text).not.toMatch(/hosted|\bplan\b|price|subscription|stripe/i)
})
