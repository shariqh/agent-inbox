// The app's local socket for its own agents (shared project, PR 3): an agent's stdio server on the
// friend's Mac sends one JSON line per connection, and main forwards it to the hub it is connected to,
// through the connection's hub fetch, swapping the local project for the hub's.
//
// Nothing here starts Electron or reaches a network: the connection is a stand-in with a recording
// fetch, the socket is a real Unix socket in a short scratch folder, and joins are real rows in a
// scratch database. Fixtures: the hub "studio", this Mac "laptop", the project "garden".
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createConnection, createServer } from 'node:net'
import type { Server } from 'node:net'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sharedSocketModule from '../electron/shared-socket.cjs'
import { callShared } from '../src/shared-client.js'
import { joinedProject, joinProject } from '../src/shared-local.js'
import { openDb } from '../src/store.js'
import { removeScratchDirs } from './scratch.js'

const { SHARED_SOCKET_WORDS, createSharedSocket } = sharedSocketModule

const HUB = 'a1b2c3d4'
const ORIGIN = 'https://studio.example.ts.net'
const CALL = '0b6c3f2e-4a5d-4e7f-8a9b-0c1d2e3f4a5b'
const MARKER = { 'x-agent-inbox-remote-boundary': 'tailnet-v1', 'content-type': 'application/json' }

// macOS keeps a Unix socket's path under 104 bytes, and $TMPDIR there is long: a short root of our own
const dirs: string[] = []
function shortDir(): string {
  const dir = mkdtempSync('/tmp/ai-')
  dirs.push(dir)
  return dir
}

interface Sent { url: string; init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; signal?: AbortSignal } }

let dir: string
let db: Database.Database
let sent: Sent[]
let answers: Array<(sent: Sent) => Promise<Response>>
let connection: { mode: string; id?: string; state?: string; label?: string }
let lines: string[]
let socket: ReturnType<typeof createSharedSocket> | null

function respond(status: number, body: unknown, headers: Record<string, string> = MARKER): Promise<Response> {
  return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }))
}
const networkError = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))

const fakeConnect = () => ({
  connection: () => ({ ...connection }),
  hubBase: (id: string) => (id === HUB ? `${ORIGIN}/` : null),
  hubFetch: () => async (url: string, init: Sent['init']) => {
    const call = { url, init }
    sent.push(call)
    const next = answers.shift()
    if (!next) throw new Error('no answer queued')
    return next(call)
  },
})

function make(options: Record<string, unknown> = {}) {
  socket = createSharedSocket({
    socketPath: join(dir, 'shared.sock'),
    platform: 'darwin',
    connect: fakeConnect,
    joined: (project: string) => joinedProject(db, project),
    log: (line: string) => lines.push(line),
    ...options,
  })
  return socket
}

/** Sends `text` and reads everything the socket answers until it closes. */
function ask(text: string | Buffer, path = join(dir, 'shared.sock')): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = createConnection(path)
    const chunks: Buffer[] = []
    client.on('data', (chunk) => chunks.push(chunk))
    // the socket answers and closes as soon as a line is too long: the rest of the write fails
    client.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') reject(error) })
    client.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
    client.write(text)
  })
}
const askJson = async (request: unknown) => JSON.parse(await ask(`${JSON.stringify(request)}\n`)) as Record<string, unknown>
const request = (overrides: Record<string, unknown> = {}) => ({
  call: CALL,
  tool: 'flag',
  project: 'garden',
  args: { kind: 'question', title: 'Which bed gets the tomatoes?' },
  caller: { stream: 'main', agent: 'claude-code', session: 's1' },
  ...overrides,
})

beforeEach(() => {
  dir = shortDir()
  chmodSync(dir, 0o700)
  db = openDb(join(dir, 'inbox.db'))
  sent = []
  answers = []
  lines = []
  socket = null
  connection = { mode: 'hub', id: HUB, state: 'online', label: 'studio' }
})
afterEach(() => {
  socket?.stop()
  db.close()
  removeScratchDirs()
})
afterEach(() => {
  // the short roots, as removeScratchDirs() removes the ones under $TMPDIR
  for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true })
})

describe('the socket path and its folder', () => {
  it('keeps the test socket path under the 104-byte limit', () => {
    expect(Buffer.byteLength(join(dir, 'shared.sock'))).toBeLessThan(104)
  })

  it('starts with mode 0600, and removes its file on stop', async () => {
    expect(await make().start()).toEqual({ ok: true })
    const stat = lstatSync(join(dir, 'shared.sock'))
    expect(stat.isSocket()).toBe(true)
    expect(stat.mode & 0o777).toBe(0o600)
    expect(stat.uid).toBe(process.getuid!())
    socket!.stop()
    expect(existsSync(join(dir, 'shared.sock'))).toBe(false)
    expect(lines).toEqual([])
  })

  it('closes and serves nothing when its folder is swapped while it binds, with one fixed line', async () => {
    const real = fs.lstatSync
    let folderChecks = 0
    // the folder is replaced by another one of the same name between the first check and the bind's end
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((file: string, ...rest: never[]) => {
      if (file === dir && ++folderChecks === 2) {
        renameSync(dir, `${dir}-was`)
        dirs.push(`${dir}-was`)
        mkdirSync(dir, { mode: 0o700 })
      }
      return (real as (...args: unknown[]) => unknown)(file, ...rest)
    }) as typeof fs.lstatSync)
    try {
      expect(await make().start()).toEqual({ ok: false, reason: 'moved' })
    } finally {
      spy.mockRestore()
    }
    expect(folderChecks).toBe(2)
    expect(lines).toEqual([SHARED_SOCKET_WORDS.moved])
    // nothing answers on the socket that was bound in the old folder
    await expect(new Promise((resolve, reject) => {
      const client = createConnection(join(`${dir}-was`, 'shared.sock'))
      client.on('connect', () => { client.destroy(); resolve('connected') })
      client.on('error', reject)
    })).rejects.toMatchObject({ code: expect.stringMatching(/^(ECONNREFUSED|ENOENT)$/) })
    expect(existsSync(join(dir, 'shared.sock'))).toBe(false)
  })

  it('refuses a folder with a group or other write bit, with one fixed line', async () => {
    chmodSync(dir, 0o770)
    expect(await make().start()).toEqual({ ok: false, reason: 'folder' })
    expect(existsSync(join(dir, 'shared.sock'))).toBe(false)
    expect(lines).toEqual([SHARED_SOCKET_WORDS.folder])
    chmodSync(dir, 0o702)
    lines = []
    expect(await make().start()).toEqual({ ok: false, reason: 'folder' })
    expect(lines).toEqual([SHARED_SOCKET_WORDS.folder])
  })

  it('refuses a folder that is a symlink, or missing', async () => {
    const real = shortDir()
    chmodSync(real, 0o700)
    const link = join(dir, 'link')
    symlinkSync(real, link)
    expect(await make({ socketPath: join(link, 'shared.sock') }).start()).toEqual({ ok: false, reason: 'folder' })
    // a missing folder has its own reason: keepStarting() tries again while it may yet be made
    expect(await make({ socketPath: join(dir, 'missing', 'shared.sock') }).start()).toEqual({ ok: false, reason: 'no_folder' })
    expect(existsSync(join(real, 'shared.sock'))).toBe(false)
  })

  it('refuses a path of 104 bytes or more', async () => {
    const long = join(dir, `${'x'.repeat(104 - dir.length - 1)}`)
    expect(Buffer.byteLength(long)).toBe(104)
    expect(await make({ socketPath: long }).start()).toEqual({ ok: false, reason: 'too_long' })
    expect(lines).toEqual([SHARED_SOCKET_WORDS.too_long])
  })

  it('does not start off macOS', async () => {
    expect(await make({ platform: 'linux' }).start()).toEqual({ ok: false, reason: 'unsupported' })
    expect(existsSync(join(dir, 'shared.sock'))).toBe(false)
  })

  it('never replaces a regular file or a symlink at its path', async () => {
    writeFileSync(join(dir, 'shared.sock'), 'keep me')
    expect(await make().start()).toEqual({ ok: false, reason: 'occupied' })
    expect(lstatSync(join(dir, 'shared.sock')).isFile()).toBe(true)
    expect(lines).toEqual([SHARED_SOCKET_WORDS.occupied])
    const other = join(dir, 'other.sock')
    const target = join(dir, 'pointed')
    symlinkSync(target, other)
    expect(await make({ socketPath: other }).start()).toEqual({ ok: false, reason: 'occupied' })
    expect(lstatSync(other).isSymbolicLink()).toBe(true)
    expect(existsSync(target)).toBe(false)
  })

  it('replaces a stale socket of this user, but not one another app still serves', async () => {
    const path = join(dir, 'shared.sock')
    const live: Server = createServer((c) => c.end())
    await new Promise<void>((resolve) => live.listen(path, resolve))
    expect(await make().start()).toEqual({ ok: false, reason: 'in_use' })
    expect(lines).toEqual([SHARED_SOCKET_WORDS.in_use])
    expect(lstatSync(path).isSocket()).toBe(true)
    await new Promise<void>((resolve) => { live.close(() => resolve()) })
    // what a crashed app leaves behind: a socket file nobody serves. Closing a listener removes the
    // path it bound, so bind elsewhere, move the file into place, then close.
    const aside = join(dir, 'aside.sock')
    const stale: Server = createServer()
    await new Promise<void>((resolve) => stale.listen(aside, resolve))
    renameSync(aside, path)
    await new Promise<void>((resolve) => { stale.close(() => resolve()) })
    expect(lstatSync(path).isSocket()).toBe(true)
    lines = []
    expect(await make().start()).toEqual({ ok: true })
    expect(lstatSync(path).mode & 0o777).toBe(0o600)
    expect(lines).toEqual([])
    // and it serves
    expect(JSON.parse(await ask('{}\n'))).toMatchObject({ ok: false, reason: 'bad_request' })
  })

  it('does not start twice, and a stopped socket does not start again', async () => {
    const first = make()
    expect(await first.start()).toEqual({ ok: true })
    expect(await first.start()).toEqual({ ok: false, reason: 'started' })
    first.stop()
    expect(await first.start()).toEqual({ ok: false, reason: 'started' })
    expect(existsSync(join(dir, 'shared.sock'))).toBe(false)
  })
})

describe('one call through the socket', () => {
  beforeEach(async () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden-hub', 'ab12cd34ef567890')
    expect(await make().start()).toEqual({ ok: true })
  })

  it('forwards a joined call to the hub with the hub project and nothing else changed', async () => {
    answers.push(() => respond(200, { ok: true, result: { id: 'q1' } }))
    const req = request()
    expect(await askJson(req)).toEqual({ ok: true, result: { id: 'q1' }, asks: [] })
    expect(sent).toHaveLength(1)
    const [call] = sent
    expect(call!.url).toBe(`${ORIGIN}/api/shared/call`)
    expect(call!.init.method).toBe('POST')
    expect(call!.init.timeoutMs).toBe(20_000)
    expect(call!.init.headers).toEqual({ 'Content-Type': 'application/json', Origin: ORIGIN })
    expect(JSON.parse(call!.init.body!)).toEqual({ ...req, project: 'garden-hub' })
  })

  it('refuses a project that is not joined, and sends nothing', async () => {
    const answer = await askJson(request({ project: 'shed' }))
    expect(answer).toMatchObject({ ok: false, reason: 'not_joined' })
    expect(typeof answer['message']).toBe('string')
    expect(sent).toHaveLength(0)
  })

  it('refuses while the joined hub is not the active, online one', async () => {
    for (const state of [{ mode: 'hub', id: HUB, state: 'retrying' }, { mode: 'hub', id: 'ffffffff', state: 'online' }, { mode: 'local' }]) {
      connection = state
      expect(await askJson(request())).toMatchObject({ ok: false, reason: 'hub_not_connected', message: expect.any(String) })
    }
    expect(sent).toHaveLength(0)
  })

  it('sends once more with the same call id after a network error', async () => {
    answers.push(networkError, () => respond(200, { ok: true, result: { id: 'q1' } }))
    expect(await askJson(request())).toEqual({ ok: true, result: { id: 'q1' }, asks: [] })
    expect(sent).toHaveLength(2)
    expect(sent[1]!.init.body).toBe(sent[0]!.init.body)
    expect(JSON.parse(sent[1]!.init.body!).call).toBe(CALL)
  })

  it('answers unreachable when both tries fail, and tries no third time', async () => {
    answers.push(networkError, networkError, () => respond(200, { ok: true, result: {} }))
    const answer = await askJson(request())
    expect(answer).toEqual({ ok: false, reason: 'unreachable', message: SHARED_SOCKET_WORDS.unreachable })
    expect(String(answer['message'])).toMatch(/may or may not/)
    expect(String(answer['message'])).toMatch(/pending/)
    expect(String(answer['message'])).toMatch(/board_get/)
    expect(sent).toHaveLength(2)
  })

  it("passes the hub's own refusal through, and never retries an answered call", async () => {
    answers.push(() => respond(409, { ok: false, reason: 'conflict', message: 'The plan changed since it was read.' }))
    expect(await askJson(request())).toEqual({ ok: false, reason: 'conflict', message: 'The plan changed since it was read.' })
    answers.push(() => respond(403, { ok: false, reason: 'agents_off', message: 'The owner has not turned on your agents in this project.' }))
    expect(await askJson(request())).toEqual({ ok: false, reason: 'agents_off', message: 'The owner has not turned on your agents in this project.' })
    expect(sent).toHaveLength(2)
  })

  it("answers refused for a bare 403 from the hub's gate", async () => {
    answers.push(() => respond(403, 'Forbidden', { 'content-type': 'text/plain' }))
    const answer = await askJson(request())
    expect(answer).toEqual({ ok: false, reason: 'refused', message: SHARED_SOCKET_WORDS.refused })
    expect(String(answer['message'])).toMatch(/newer Agent Inbox/)
    expect(sent).toHaveLength(1)
  })

  it('answers bad_answer for anything else the hub sends, without retrying', async () => {
    answers.push(() => respond(500, 'boom', { 'content-type': 'text/plain' }))
    expect(await askJson(request())).toMatchObject({ ok: false, reason: 'bad_answer' })
    answers.push(() => respond(200, { ok: true, result: {} }, { 'content-type': 'application/json' }))
    expect(await askJson(request())).toMatchObject({ ok: false, reason: 'bad_answer' })
    answers.push(() => respond(200, `{"ok":true,"result":"${'x'.repeat(300 * 1024)}"}`))
    expect(await askJson(request())).toMatchObject({ ok: false, reason: 'bad_answer' })
    answers.push(() => Promise.reject(Object.assign(new Error('the hub answered with a redirect'), { code: 'redirect' })))
    expect(await askJson(request())).toMatchObject({ ok: false, reason: 'bad_answer' })
    expect(sent).toHaveLength(4)
  })

  it('a real redirect from the hub is bad_answer, sent once and never again', async () => {
    // the hub fetch's own way: fetch with redirect: 'error' (electron/remote-connect.cjs), against a real server
    let hits = 0
    const server = createHttpServer((_request, response) => {
      hits += 1
      response.writeHead(302, { location: '/elsewhere' })
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    const realFetch = {
      connection: () => ({ ...connection }),
      hubBase: (id: string) => (id === HUB ? base : null),
      hubFetch: () => (url: string, init: Sent['init']) => fetch(url, {
        method: init.method, headers: init.headers, body: init.body, redirect: 'error', signal: init.signal,
      }),
    }
    const other = createSharedSocket({
      socketPath: join(dir, 'real.sock'),
      platform: 'darwin',
      connect: () => realFetch,
      joined: (project: string) => joinedProject(db, project),
      log: (line: string) => lines.push(line),
    })
    try {
      expect(await other.start()).toEqual({ ok: true })
      const answer = JSON.parse(await ask(`${JSON.stringify(request())}\n`, join(dir, 'real.sock'))) as Record<string, unknown>
      expect(answer).toMatchObject({ ok: false, reason: 'bad_answer' })
      expect(hits).toBe(1)
    } finally {
      other.stop()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('refuses a line over 256 KiB, and sends nothing', async () => {
    const big = JSON.stringify(request({ args: { title: 'x'.repeat(300 * 1024) } }))
    const answer = JSON.parse(await ask(`${big}\n`))
    expect(answer).toMatchObject({ ok: false, reason: 'bad_request' })
    expect(sent).toHaveLength(0)
  })

  it('refuses a line that is not a call, and sends nothing', async () => {
    for (const text of ['not json\n', '[1,2]\n', `${JSON.stringify(request({ call: 'nope' }))}\n`, `${JSON.stringify(request({ project: '' }))}\n`]) {
      expect(JSON.parse(await ask(text))).toMatchObject({ ok: false, reason: 'bad_request' })
    }
    expect(sent).toHaveLength(0)
  })

  it('answers once and closes, whatever else the line holds', async () => {
    answers.push(() => respond(200, { ok: true, result: 1 }))
    const text = await ask(`${JSON.stringify(request())}\n${JSON.stringify(request())}\n`)
    expect(text.trimEnd().split('\n')).toHaveLength(1)
    expect(sent).toHaveLength(1)
  })

  it('takes a line that ends with the connection instead of a newline', async () => {
    answers.push(() => respond(200, { ok: true, result: 2 }))
    const answer = await new Promise<string>((resolve, reject) => {
      const client = createConnection(join(dir, 'shared.sock'))
      const chunks: Buffer[] = []
      client.on('data', (chunk) => chunks.push(chunk))
      client.on('error', reject)
      client.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
      client.end(JSON.stringify(request()))
    })
    expect(JSON.parse(answer)).toEqual({ ok: true, result: 2, asks: [] })
  })

  // task 3.2, ruling 2: the keys of the asks the call made on the hub reach the agent's server unchanged
  it('passes the hub\'s ask keys through, and answers bad_answer for keys that are not ask keys', async () => {
    const ITEM_KEY = 'item:0b6c3f2e-4a5d-4e7f-8a9b-0c1d2e3f4a5b'
    const ROW_KEY = 'row:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f:3'
    answers.push(() => respond(200, { ok: true, result: { id: 'q1' }, asks: [ITEM_KEY, ROW_KEY] }))
    expect(await askJson(request())).toEqual({ ok: true, result: { id: 'q1' }, asks: [ITEM_KEY, ROW_KEY] })
    for (const asks of [ITEM_KEY, [1], ['item:'], ['row:abc:0'], ['row:abc'], ['note:abc'], ['item:a b'], Array.from({ length: 201 }, (_, i) => `item:k${i}`)]) {
      answers.push(() => respond(200, { ok: true, result: { id: 'q1' }, asks }))
      expect(await askJson(request())).toMatchObject({ ok: false, reason: 'bad_answer' })
    }
    answers.push(() => respond(200, { ok: true, result: {}, asks: Array.from({ length: 200 }, (_, i) => `item:k${i}`) }))
    expect(((await askJson(request()))['asks'] as string[])).toHaveLength(200)
  })
})

// final review, finding 1: a hostile hub's answer must never become an unhandled rejection in main
describe('an answer that cannot be sent on', () => {
  it('answers bad_answer at once for a result nested too deep to write, with no unhandled rejection', async () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden-hub', 'ab12cd34ef567890')
    expect(await make({ totalMs: 4_000, answerMarginMs: 500 }).start()).toEqual({ ok: true })
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      // fits in 256 KiB and parses, but JSON.stringify of it throws a RangeError
      const depth = 120_000
      const body = `{"ok":true,"result":${'['.repeat(depth)}${']'.repeat(depth)},"asks":[]}`
      expect(body.length).toBeLessThan(256 * 1024)
      answers.push(() => respond(200, body))
      const started = Date.now()
      expect(await askJson(request())).toEqual({ ok: false, reason: 'bad_answer', message: SHARED_SOCKET_WORDS.bad_answer })
      expect(Date.now() - started).toBeLessThan(2_000)
      expect(sent).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

// final review, finding 3: two refusals where nothing was sent must say so
describe('refusals where nothing was sent', () => {
  beforeEach(async () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden-hub', 'ab12cd34ef567890')
    expect(await make().start()).toEqual({ ok: true })
  })

  it('a hub fetch that refuses the origin before sending is hub_not_connected, sent once', async () => {
    answers.push(() => Promise.reject(Object.assign(new Error('not the hub origin'), { code: 'not_hub_origin' })))
    expect(await askJson(request())).toEqual({ ok: false, reason: 'hub_not_connected', message: SHARED_SOCKET_WORDS.hub_not_connected })
    expect(sent).toHaveLength(1)
    // and the agent reads that nothing was sent
    answers.push(() => Promise.reject(Object.assign(new Error('not the hub origin'), { code: 'not_hub_origin' })))
    const out = await callShared(join(dir, 'shared.sock'), request() as never)
    expect(out).toMatchObject({ ok: false, reason: 'hub_not_connected' })
    expect(out.ok === false && out.message).toMatch(/Nothing was sent/)
  })

  it('after a network error, a refused origin on the second try is still unreachable: the first may have run', async () => {
    answers.push(networkError, () => Promise.reject(Object.assign(new Error('not the hub origin'), { code: 'not_hub_origin' })))
    expect(await askJson(request())).toEqual({ ok: false, reason: 'unreachable', message: SHARED_SOCKET_WORDS.unreachable })
    expect(sent).toHaveLength(2)
  })

  it('a socket already serving 16 calls answers busy, and the agent reads that nothing was sent', async () => {
    // sixteen calls held at the hub until their connection ends
    for (let i = 0; i < 16; i += 1) {
      answers.push(({ init }) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      }))
    }
    const held = Array.from({ length: 16 }, () => ask(`${JSON.stringify(request())}\n`))
    await vi.waitFor(() => expect(sent).toHaveLength(16))
    expect(JSON.parse(await ask(`${JSON.stringify(request())}\n`))).toEqual({ ok: false, reason: 'busy', message: SHARED_SOCKET_WORDS.busy })
    const out = await callShared(join(dir, 'shared.sock'), request() as never)
    expect(out).toMatchObject({ ok: false, reason: 'busy' })
    expect(out.ok === false && out.message).toMatch(/Nothing was sent/)
    expect(out.ok === false && out.message).not.toMatch(/may or may not/)
    // nothing more reached the hub
    expect(sent).toHaveLength(16)
    socket!.stop()
    await Promise.all(held)
  })
})

// final review, finding 5: a start that may yet succeed is tried again, every 5 s, at most 12 times
describe('keepStarting', () => {
  interface Timer { fn: () => void; ms: number; cleared: boolean }
  let timers: Timer[]
  const timerOptions = () => ({
    setTimeout: (fn: () => void, ms: number) => {
      const timer = { fn, ms, cleared: false }
      timers.push(timer)
      return timer
    },
    clearTimeout: (timer: Timer) => { timer.cleared = true },
  })
  /** Fires the one waiting retry. */
  const fire = () => {
    const due = timers.filter((t) => !t.cleared)
    expect(due).toHaveLength(1)
    due[0]!.cleared = true
    due[0]!.fn()
  }
  beforeEach(() => {
    timers = []
  })

  it('starts once the socket another app served goes away, trying again every 5 s', async () => {
    const path = join(dir, 'shared.sock')
    const live: Server = createServer((c) => c.end())
    await new Promise<void>((resolve) => live.listen(path, resolve))
    const started = make(timerOptions()).keepStarting()
    await vi.waitFor(() => expect(timers).toHaveLength(1))
    expect(timers[0]!.ms).toBe(5_000)
    expect(lines).toEqual([SHARED_SOCKET_WORDS.in_use])
    // the old app quits: its listener closes and its file goes
    await new Promise<void>((resolve) => { live.close(() => resolve()) })
    fire()
    expect(await started).toEqual({ ok: true })
    expect(lstatSync(path).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await ask('{}\n'))).toMatchObject({ ok: false, reason: 'bad_request' })
  })

  it('starts once a missing folder is made', async () => {
    const folder = join(dir, 'later')
    const started = make({ ...timerOptions(), socketPath: join(folder, 'shared.sock') }).keepStarting()
    await vi.waitFor(() => expect(timers).toHaveLength(1))
    mkdirSync(folder, { mode: 0o700 })
    fire()
    expect(await started).toEqual({ ok: true })
  })

  it('gives up after 12 tries more, logging the line once', async () => {
    const live: Server = createServer((c) => c.end())
    await new Promise<void>((resolve) => live.listen(join(dir, 'shared.sock'), resolve))
    try {
      const started = make(timerOptions()).keepStarting()
      for (let i = 1; i <= 12; i += 1) {
        await vi.waitFor(() => expect(timers).toHaveLength(i))
        fire()
      }
      expect(await started).toEqual({ ok: false, reason: 'in_use' })
      expect(timers).toHaveLength(12)
      expect(lines).toEqual([SHARED_SOCKET_WORDS.in_use])
    } finally {
      await new Promise<void>((resolve) => { live.close(() => resolve()) })
    }
  })

  it('never tries again after an occupied path or a folder others may write: those stay final', async () => {
    writeFileSync(join(dir, 'shared.sock'), 'keep me')
    expect(await make(timerOptions()).keepStarting()).toEqual({ ok: false, reason: 'occupied' })
    chmodSync(dir, 0o770)
    expect(await make(timerOptions()).keepStarting()).toEqual({ ok: false, reason: 'folder' })
    expect(timers).toEqual([])
  })

  it('stops trying on stop(), at quit', async () => {
    const live: Server = createServer((c) => c.end())
    await new Promise<void>((resolve) => live.listen(join(dir, 'shared.sock'), resolve))
    try {
      const made = make(timerOptions())
      const started = made.keepStarting()
      await vi.waitFor(() => expect(timers).toHaveLength(1))
      made.stop()
      expect(timers[0]!.cleared).toBe(true)
      expect(await started).toEqual({ ok: false, reason: 'stopped' })
    } finally {
      await new Promise<void>((resolve) => { live.close(() => resolve()) })
    }
  })
})

describe('time limits', () => {
  it('closes a connection that sends no line within the total time', async () => {
    expect(await make({ totalMs: 150 }).start()).toEqual({ ok: true })
    const started = Date.now()
    const text = await new Promise<string>((resolve, reject) => {
      const client = createConnection(join(dir, 'shared.sock'))
      const chunks: Buffer[] = []
      client.on('data', (chunk) => chunks.push(chunk))
      client.on('error', reject)
      client.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
      client.write('{"call":')
    })
    expect(text).toBe('')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('answers unreachable when the hub does not answer before the time runs out', async () => {
    joinProject(db, 'garden', HUB, 'studio', 'garden', 'ab12cd34ef567890')
    expect(await make({ totalMs: 400, answerMarginMs: 100 }).start()).toEqual({ ok: true })
    answers.push(({ init }) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    }))
    expect(await askJson(request())).toEqual({ ok: false, reason: 'unreachable', message: SHARED_SOCKET_WORDS.unreachable })
    expect(sent).toHaveLength(1)
  })
})

describe('electron/main.cjs starts it beside the connection (source)', () => {
  const main = readFileSync(join(import.meta.dirname, '..', 'electron', 'main.cjs'), 'utf8')

  it('on macOS only, after the connection exists, with the socket beside the database, and stops it at quit', () => {
    expect(main).toContain("const { createSharedSocket } = require('./shared-socket.cjs')")
    const start = main.slice(main.indexOf('function startSharedSocket() {'), main.indexOf('function stopSharedSocket() {'))
    expect(start).toContain("if (process.platform !== 'darwin' || remoteConnect === null || sharedSocket !== null) return")
    expect(start).toContain("socketPath: path.join(path.dirname(launchHubPath()), 'shared.sock'),")
    // the hub is reached only through the connection's own hub fetch
    expect(start).toContain('connect: () => remoteConnect,')
    // a start that may yet succeed (another app still serving, the folder not made yet) is tried again
    expect(start).toContain('sharedSocket.keepStarting().catch(() => {})')
    expect(start).not.toMatch(/\bfetch\(|safeStorage|deviceHeaderFor/)
    expect(main.indexOf('  startSharedSocket()')).toBeGreaterThan(main.indexOf('  startRemoteConnect(win)\n'))
    expect(main).toContain("const { openSharedLocal } = require('../dist/shared-local.js')")
    const quit = main.slice(main.indexOf("app.on('will-quit', () => {"))
    expect(quit.slice(0, quit.indexOf('\n})'))).toContain('stopSharedSocket()')
    // the module holds no secret and makes no request of its own
    const module = readFileSync(join(import.meta.dirname, '..', 'electron', 'shared-socket.cjs'), 'utf8')
    expect(module).not.toMatch(/\bfetch\(|globalThis\.fetch|safeStorage|deviceHeaderFor|x-agent-inbox-device/i)
    expect(module).not.toMatch(/\bstatSync\(|\bfs\.stat\(/)
  })
})
