// The sitting Mac's half of the browser sign-in (spec §2): electron/sign-in-listener.cjs, a one-shot
// listener on 127.0.0.1 that catches Google's redirect, and the check of the address it opens. Each
// test runs the module on a real loopback socket with a fake opener and fake timers: no browser, no
// Google, no Electron.
import { EventEmitter } from 'node:events'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as Listener from '../electron/sign-in-listener.cjs'
import { scratchDir } from './scratch.js'

const require = createRequire(import.meta.url)
const { AUTH_ADDRESS, LIFETIME_MS, createSignInListener, signInAddress, testOriginFor } =
  require('../electron/sign-in-listener.cjs') as typeof Listener
const { openWebLink } = require('../electron/link-open.cjs') as typeof import('../electron/link-open.cjs')

const STATE = 'S'.repeat(20) + '-_' + 'a'.repeat(21)
const CHALLENGE = 'C'.repeat(43)
const CLIENT = '1234567890-agentinbox.apps.googleusercontent.com'

/** Google's sign-in address as the hub builds it (src/shared-google.ts startSignIn), for `port`. */
function address(port: number, over: Record<string, string | string[] | null> = {}, base: string = AUTH_ADDRESS): string {
  const fields: Record<string, string | string[] | null> = {
    client_id: CLIENT, redirect_uri: `http://127.0.0.1:${port}`, response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.file',
    code_challenge: CHALLENGE, code_challenge_method: 'S256', state: STATE, access_type: 'offline', prompt: 'consent', ...over,
  }
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) continue
    for (const one of Array.isArray(value) ? value : [value]) query.append(name, one)
  }
  return `${base}?${query}`
}

/** One plain request to the listener; resolves with the status, headers and body, or the error code. */
function hit(port: number, path: string, { method = 'GET', host }: { method?: string; host?: string } = {}):
  Promise<{ status: number; headers: Record<string, unknown>; body: string } | { error: string }> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path, method, agent: false, headers: host === undefined ? {} : { host } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', (err: NodeJS.ErrnoException) => resolve({ error: err.code ?? 'error' }))
    req.end()
  })
}

/** Timers the test fires by hand. */
function fakeTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>()
  let next = 1
  return {
    pending,
    setTimeout: (fn: () => void, ms: number) => { const id = next++; pending.set(id, { fn, ms }); return id },
    clearTimeout: (id: unknown) => { pending.delete(id as number) },
    fire: () => { for (const [id, t] of [...pending]) { pending.delete(id); t.fn() } },
  }
}

const worlds: Array<{ module: Listener.SignInListener }> = []

function world(options: { testOrigin?: string | null; opener?: (url: string) => unknown; fetchImpl?: typeof fetch; now?: () => number } = {}) {
  const opened: string[] = []
  const fetched: Array<[string, RequestInit | undefined]> = []
  const logs: string[] = []
  const timers = fakeTimers()
  const module = createSignInListener({
    createServer,
    openWebLink: options.opener ?? ((url: string) => { opened.push(url); return true }),
    testOrigin: options.testOrigin ?? null,
    fetchImpl: options.fetchImpl ?? (async (url, init) => { fetched.push([String(url), init]); return new Response('a page') }),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: options.now ?? (() => 1_000),
    log: (line: string) => logs.push(line),
  })
  const w = { module, opened, fetched, logs, timers }
  worlds.push(w)
  return w
}

const owner = () => new EventEmitter()

/** The one address the opener received: the hop on this listener, holding nothing of Google's address. */
function onlyHop(w: { opened: string[] }, port: number): string {
  expect(w.opened).toHaveLength(1)
  const hop = w.opened[0]!
  expect(hop).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/go/[A-Za-z0-9_-]{43}$`))
  expect(hop).not.toMatch(/state|code_challenge|accounts\.google\.com|client_id|redirect_uri/)
  expect(hop).not.toContain(STATE)
  expect(hop).not.toContain(CHALLENGE)
  return hop
}

afterEach(() => {
  for (const w of worlds.splice(0)) w.module.closeAll()
})

describe('signInAddress: only Google’s sign-in, returning to this listener', () => {
  const PORT = 51_234

  it('takes the hub’s address and gives back the address to open, the state and whether it is the stand-in’s', () => {
    expect(AUTH_ADDRESS).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    const url = address(PORT)
    expect(signInAddress(url, PORT, null)).toEqual({ href: url, state: STATE, test: false })
    // a state up to 128 characters
    const long = 'x'.repeat(128)
    expect(signInAddress(address(PORT, { state: long }), PORT, null)?.state).toBe(long)
  })

  // Exactly the hub's nine parameters, each once (src/shared-google.ts startSignIn): an extra one could
  // change what Google does (prompt=none, include_granted_scopes, response_mode=form_post).
  it.each([
    ['prompt=none', { prompt: 'none' }],
    ['prompt=select_account', { prompt: 'select_account' }],
    ['no prompt', { prompt: null }],
    ['prompt twice', { prompt: ['consent', 'consent'] }],
    ['access_type=online', { access_type: 'online' }],
    ['no access_type', { access_type: null }],
    ['access_type twice', { access_type: ['offline', 'offline'] }],
    ['include_granted_scopes', { include_granted_scopes: 'true' }],
    ['response_mode=form_post', { response_mode: 'form_post' }],
    ['login_hint', { login_hint: 'owner@example.com' }],
    ['an empty extra parameter', { x: '' }],
  ] as Array<[string, Record<string, string | string[] | null>]>)('refuses %s', (_name, over) => {
    expect(signInAddress(address(PORT, over), PORT, null)).toBeNull()
  })

  it.each([
    ['not text', 7],
    ['longer than 2,048 characters', address(PORT, { client_id: `1-${'a'.repeat(2048)}.apps.googleusercontent.com` })],
    ['not a URL', 'accounts.google.com/o/oauth2/v2/auth'],
    ['http', address(PORT, {}, 'http://accounts.google.com/o/oauth2/v2/auth')],
    ['another host', address(PORT, {}, 'https://accounts.google.com.example.com/o/oauth2/v2/auth')],
    ['a look-alike host', address(PORT, {}, 'https://accounts-google.com/o/oauth2/v2/auth')],
    ['another path', address(PORT, {}, 'https://accounts.google.com/o/oauth2/auth')],
    ['a longer path', address(PORT, {}, 'https://accounts.google.com/o/oauth2/v2/auth/x')],
    ['a user name', address(PORT, {}, 'https://someone@accounts.google.com/o/oauth2/v2/auth')],
    ['a password', address(PORT, {}, 'https://a:b@accounts.google.com/o/oauth2/v2/auth')],
    ['a password with no user name', address(PORT, {}, 'https://:pw@accounts.google.com/o/oauth2/v2/auth')],
    ['a trailing slash after /auth', address(PORT, {}, 'https://accounts.google.com/o/oauth2/v2/auth/')],
    ['a fragment', `${address(PORT)}#x`],
    ['an empty fragment', `${address(PORT)}#`],
    ['no query', AUTH_ADDRESS],
    ['the stand-in’s address with the test switch off', address(PORT, {}, 'http://127.0.0.1:4555/o/oauth2/v2/auth')],
    ['no redirect_uri', address(PORT, { redirect_uri: null })],
    ['a redirect to another port', address(PORT, { redirect_uri: `http://127.0.0.1:${PORT + 1}` })],
    ['a redirect with a path', address(PORT, { redirect_uri: `http://127.0.0.1:${PORT}/` })],
    ['a redirect to localhost', address(PORT, { redirect_uri: `http://localhost:${PORT}` })],
    ['a redirect elsewhere', address(PORT, { redirect_uri: 'https://example.com/' })],
    ['response_type token', address(PORT, { response_type: 'token' })],
    ['no response_type', address(PORT, { response_type: null })],
    ['another scope', address(PORT, { scope: 'https://www.googleapis.com/auth/drive' })],
    ['a wider scope', address(PORT, { scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive' })],
    ['no scope', address(PORT, { scope: null })],
    ['plain PKCE', address(PORT, { code_challenge_method: 'plain' })],
    ['no PKCE method', address(PORT, { code_challenge_method: null })],
    ['a short challenge', address(PORT, { code_challenge: 'C'.repeat(42) })],
    ['a long challenge', address(PORT, { code_challenge: 'C'.repeat(44) })],
    ['a challenge with padding', address(PORT, { code_challenge: `${'C'.repeat(42)}=` })],
    ['no challenge', address(PORT, { code_challenge: null })],
    ['a short state', address(PORT, { state: 'x'.repeat(42) })],
    ['a long state', address(PORT, { state: 'x'.repeat(129) })],
    ['a state with other characters', address(PORT, { state: `${'x'.repeat(42)}.` })],
    ['no state', address(PORT, { state: null })],
    ['a client ID of another form', address(PORT, { client_id: 'evil.example.com' })],
    ['no client ID', address(PORT, { client_id: null })],
    ...['client_id', 'redirect_uri', 'response_type', 'scope', 'code_challenge', 'code_challenge_method', 'state'].map((name) =>
      [`${name} twice`, `${address(PORT)}&${name}=${encodeURIComponent(new URL(address(PORT)).searchParams.get(name)!)}`] as [string, string]),
  ])('refuses %s', (_name, url) => {
    expect(signInAddress(url, PORT, null)).toBeNull()
  })

  it('with the test switch: the stand-in’s address too, marked so nothing opens a browser for it', () => {
    const origin = 'http://127.0.0.1:4555'
    const url = address(PORT, {}, `${origin}/o/oauth2/v2/auth`)
    expect(signInAddress(url, PORT, origin)).toEqual({ href: url, state: STATE, test: true })
    expect(signInAddress(address(PORT), PORT, origin)).toEqual({ href: address(PORT), state: STATE, test: false })
    expect(signInAddress(address(PORT, {}, 'http://127.0.0.1:4556/o/oauth2/v2/auth'), PORT, origin)).toBeNull()
    expect(signInAddress(address(PORT, {}, `${origin}/o/oauth2/auth`), PORT, origin)).toBeNull()
  })
})

describe('testOriginFor: the test switch, in an unpackaged app only', () => {
  it('is the stand-in’s loopback origin unpackaged, and nothing packaged or malformed', () => {
    expect(testOriginFor({ packaged: false, env: { AGENT_INBOX_SHARED_TEST: 'http://127.0.0.1:4555' } })).toBe('http://127.0.0.1:4555')
    expect(testOriginFor({ packaged: true, env: { AGENT_INBOX_SHARED_TEST: 'http://127.0.0.1:4555' } })).toBeNull()
    expect(testOriginFor({ packaged: false, env: {} })).toBeNull()
    expect(testOriginFor({ packaged: false, env: { AGENT_INBOX_SHARED_TEST: 'https://accounts.google.com' } })).toBeNull()
  })
})

describe('createSignInListener: the one-shot listener', () => {
  it('binds 127.0.0.1 on a free port, opens the checked address through the opener, and resolves the code from the redirect once', async () => {
    const w = world()
    const me = owner()
    const listened = await w.module.listen(me)
    expect(listened).toEqual({ port: expect.any(Number) })
    const port = listened!.port
    expect(port).toBeGreaterThanOrEqual(1024)
    expect(w.timers.pending.size).toBe(1)
    expect([...w.timers.pending.values()][0]!.ms).toBe(LIFETIME_MS)
    expect(LIFETIME_MS).toBe(10 * 60_000)
    const opening = w.module.open(me, address(port))
    await new Promise((resolve) => setImmediate(resolve))
    // the opener gets the hop on this listener, never Google's address
    const hop = onlyHop(w, port)
    expect(w.fetched).toEqual([])
    const hopped = await hit(port, new URL(hop).pathname, { host: `127.0.0.1:${port}` })
    expect(hopped).toMatchObject({ status: 302, headers: { location: address(port) } })
    const page = await hit(port, `/?state=${STATE}&code=4%2F0AbC-xyz&scope=x`)
    expect(await opening).toEqual({ code: '4/0AbC-xyz', state: STATE })
    expect(page).toMatchObject({ status: 200 })
    if (!('status' in page)) throw new Error('no answer')
    expect(page.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff',
    })
    expect(page.body).toContain('<title>Agent Inbox</title>')
    expect(page.body).toContain('You can close this tab and go back to Agent Inbox.')
    expect(page.body).not.toContain('Sign-in was not finished')
    expect(page.body).not.toContain(STATE)
    expect(page.body).not.toContain('AbC')
    // closed: a second redirect finds nobody, and the timer is gone
    expect(await hit(port, `/?state=${STATE}&code=second`)).toEqual({ error: 'ECONNREFUSED' })
    expect(w.timers.pending.size).toBe(0)
    // the log names the host and the outcome word, never the code, the state or the address
    expect(w.logs.join('\n')).toContain('127.0.0.1')
    expect(w.logs.join('\n')).not.toMatch(/AbC|SSSS|aaaa|oauth2|accounts\.google|\/go\//)
    expect(w.logs.join('\n')).not.toContain(hop.split('/go/')[1])
    // used: a second open is no_listener
    expect(await w.module.open(me, address(port))).toEqual({ problem: 'no_listener' })
  })

  it('binds only the IPv4 loopback address', async () => {
    let bound: unknown = null
    const w = world()
    const spying = createSignInListener({
      createServer: () => {
        const server = createServer()
        server.on('listening', () => { bound = server.address() })
        return server
      },
      openWebLink: () => true, setTimeout: w.timers.setTimeout, clearTimeout: w.timers.clearTimeout,
    })
    worlds.push({ module: spying })
    await spying.listen(owner())
    expect(bound).toMatchObject({ address: '127.0.0.1', family: 'IPv4' })
  })

  it('Google’s error: access_denied as itself, any other error as other, with the not-finished page', async () => {
    for (const [error, expected] of [['access_denied', 'access_denied'], ['server_error', 'other']] as const) {
      const w = world()
      const me = owner()
      const { port } = (await w.module.listen(me))!
      const opening = w.module.open(me, address(port))
      const page = await hit(port, `/?error=${error}&state=${STATE}`)
      expect(await opening).toEqual({ error: expected })
      expect(page).toMatchObject({ status: 200 })
      if (!('body' in page)) throw new Error('no answer')
      expect(page.body).toContain('Sign-in was not finished. You can close this tab and go back to Agent Inbox.')
      expect(page.body).not.toContain(error)
    }
  })

  it('a stray local request neither finishes nor ends the sign-in: wrong state, wrong Host, POST, other paths, a malformed redirect', async () => {
    const w = world()
    const me = owner()
    const { port } = (await w.module.listen(me))!
    // before the address is opened, even the right state is refused
    expect(await hit(port, `/?state=${STATE}&code=early`)).toMatchObject({ status: 400 })
    let settled: unknown = 'pending'
    const opening = w.module.open(me, address(port)).then((value) => { settled = value; return value })
    const strays: Array<[string, Parameters<typeof hit>[2], number]> = [
      [`/?state=${'x'.repeat(43)}&code=c`, {}, 400],
      [`/?state=${STATE.slice(0, -1)}&code=c`, {}, 400],
      ['/?code=c', {}, 400],
      [`/?state=${STATE}&code=c`, { host: `localhost:${port}` }, 400],
      [`/?state=${STATE}&code=c`, { host: `127.0.0.1:${port + 1}` }, 400],
      [`/?state=${STATE}&code=c`, { host: 'evil.example.com' }, 400],
      [`/?state=${STATE}&code=c`, { method: 'POST' }, 400],
      [`/?state=${STATE}&code=c`, { method: 'HEAD' }, 400],
      [`/favicon.ico`, {}, 404],
      [`/callback?state=${STATE}&code=c`, {}, 404],
      [`//evil.example.com/?state=${STATE}&code=c`, {}, 400],
      [`/?state=${STATE}`, {}, 400],
      [`/?state=${STATE}&code=c&error=access_denied`, {}, 400],
      [`/?state=${STATE}&code=a&code=b`, {}, 400],
      [`/?state=${STATE}&state=${STATE}&code=c`, {}, 400],
      [`/?state=${STATE}&code=`, {}, 400],
      [`/?state=${STATE}&code=${'c'.repeat(513)}`, {}, 400],
      [`/?state=${STATE}&code=a%20b`, {}, 400],
      [`/?state=${STATE}&error=`, {}, 400],
    ]
    for (const [path, how, status] of strays) {
      const answer = await hit(port, path, how)
      expect(answer, `${how?.method ?? 'GET'} ${path} ${how?.host ?? ''}`).toMatchObject({ status })
      if ('body' in answer) expect(answer.body).toBe('')
    }
    // a flood of them changes nothing either
    await Promise.all(Array.from({ length: 50 }, () => hit(port, `/?state=${'y'.repeat(43)}&code=c`)))
    expect(settled).toBe('pending')
    expect(await hit(port, `/?state=${STATE}&code=good`)).toMatchObject({ status: 200 })
    expect(await opening).toEqual({ code: 'good', state: STATE })
  })

  it('a request after the deadline is refused even if the timer is late', async () => {
    let clock = 1_000
    const w = world({ now: () => clock })
    const me = owner()
    const { port } = (await w.module.listen(me))!
    const opening = w.module.open(me, address(port))
    clock += LIFETIME_MS + 1
    expect(await hit(port, `/?state=${STATE}&code=late`)).toMatchObject({ status: 400 })
    w.timers.fire()
    expect(await opening).toEqual({ problem: 'timeout' })
  })

  it('times out after 10 minutes: the open resolves timeout and the port closes', async () => {
    const w = world()
    const me = owner()
    const { port } = (await w.module.listen(me))!
    const opening = w.module.open(me, address(port))
    w.timers.fire()
    expect(await opening).toEqual({ problem: 'timeout' })
    expect(await hit(port, `/?state=${STATE}&code=c`)).toEqual({ error: 'ECONNREFUSED' })
    // timed out before an open: there is no listener to open
    const idle = owner()
    await w.module.listen(idle)
    w.timers.fire()
    expect(await w.module.open(idle, address(port))).toEqual({ problem: 'no_listener' })
  })

  it('cancel by the window that started it closes it and the open resolves cancelled; another sender’s cancel does nothing', async () => {
    const w = world()
    const me = owner()
    const { port } = (await w.module.listen(me))!
    const opening = w.module.open(me, address(port))
    w.module.cancel(owner())
    expect(await hit(port, `/?state=${'z'.repeat(43)}&code=c`)).toMatchObject({ status: 400 })
    w.module.cancel(me)
    expect(await opening).toEqual({ problem: 'cancelled' })
    expect(await hit(port, `/?state=${STATE}&code=c`)).toEqual({ error: 'ECONNREFUSED' })
    expect(w.timers.pending.size).toBe(0)
  })

  it('closes when the window that started it goes away, and when the app quits', async () => {
    const w = world()
    const me = owner()
    const { port } = (await w.module.listen(me))!
    const opening = w.module.open(me, address(port))
    me.emit('destroyed')
    expect(await opening).toEqual({ problem: 'cancelled' })
    expect(await hit(port, `/?state=${STATE}&code=c`)).toEqual({ error: 'ECONNREFUSED' })
    expect(me.listenerCount('destroyed')).toBe(0)

    const again = owner()
    const second = (await w.module.listen(again))!
    const pending = w.module.open(again, address(second.port))
    w.module.closeAll()
    expect(await pending).toEqual({ problem: 'cancelled' })
    expect(again.listenerCount('destroyed')).toBe(0)
  })

  it('one listener at a time: a new listen closes the one before it', async () => {
    const w = world()
    const first = owner()
    const one = (await w.module.listen(first))!
    const opening = w.module.open(first, address(one.port))
    const second = owner()
    const two = (await w.module.listen(second))!
    expect(await opening).toEqual({ problem: 'cancelled' })
    expect(await hit(one.port, `/?state=${STATE}&code=c`)).toEqual({ error: 'ECONNREFUSED' })
    // the first sender has no listener now; the second's open works
    expect(await w.module.open(first, address(two.port))).toEqual({ problem: 'no_listener' })
    const later = w.module.open(second, address(two.port))
    await hit(two.port, `/?state=${STATE}&code=c2`)
    expect(await later).toEqual({ code: 'c2', state: STATE })
  })

  it('open needs a live listener started by the same sender', async () => {
    const w = world()
    expect(await w.module.open(owner(), address(50_000))).toEqual({ problem: 'no_listener' })
    const me = owner()
    const { port } = (await w.module.listen(me))!
    expect(await w.module.open(owner(), address(port))).toEqual({ problem: 'no_listener' })
    expect(w.opened).toEqual([])
    // the right sender still can
    const opening = w.module.open(me, address(port))
    await hit(port, `/?state=${STATE}&code=c`)
    expect(await opening).toEqual({ code: 'c', state: STATE })
  })

  it('a bad address opens nothing and ends the sign-in', async () => {
    const w = world()
    const me = owner()
    const { port } = (await w.module.listen(me))!
    expect(await w.module.open(me, address(port, { redirect_uri: `http://127.0.0.1:${port + 1}` }))).toEqual({ problem: 'bad_url' })
    expect(w.opened).toEqual([])
    expect(w.fetched).toEqual([])
    expect(await hit(port, `/?state=${STATE}&code=c`)).toEqual({ error: 'ECONNREFUSED' })
    expect(await w.module.open(me, address(port))).toEqual({ problem: 'no_listener' })
    expect(w.opened).toEqual([])
  })

  it('a browser that cannot be opened ends the sign-in with browser', async () => {
    for (const opener of [() => false, () => { throw new Error('no browser') }, async () => { throw new Error('no browser') }]) {
      const w = world({ opener })
      const me = owner()
      const { port } = (await w.module.listen(me))!
      expect(await w.module.open(me, address(port))).toEqual({ problem: 'browser' })
      expect(await hit(port, `/?state=${STATE}&code=c`)).toEqual({ error: 'ECONNREFUSED' })
    }
  })

  it('a second open while the first is pending is no_listener, and the first goes on', async () => {
    const w = world()
    const me = owner()
    const { port } = (await w.module.listen(me))!
    const opening = w.module.open(me, address(port))
    expect(await w.module.open(me, address(port))).toEqual({ problem: 'no_listener' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(w.opened).toHaveLength(1)
    await hit(port, `/?state=${STATE}&code=c`)
    expect(await opening).toEqual({ code: 'c', state: STATE })
  })

  it('two listens in one tick: the replaced one resolves null and the second binds', async () => {
    const w = world()
    const first = owner()
    const second = owner()
    const one = w.module.listen(first)
    const two = w.module.listen(second)
    const settled = await Promise.race([one, new Promise((resolve) => setTimeout(() => resolve('unsettled'), 2_000))])
    expect(settled).toBeNull()
    const bound = await two
    expect(bound).toEqual({ port: expect.any(Number) })
    expect(await w.module.open(first, address(bound!.port))).toEqual({ problem: 'no_listener' })
    const opening = w.module.open(second, address(bound!.port))
    await hit(bound!.port, `/?state=${STATE}&code=c`)
    expect(await opening).toEqual({ code: 'c', state: STATE })
    expect(first.listenerCount('destroyed')).toBe(0)
  })

  // Fix round 1, item 1: Google's address (state, challenge, port) never reaches an opener, where a
  // Settings → Links rule puts it on a command line any local user can read with ps. The opener gets
  // http://127.0.0.1:<port>/go/<token>, and the listener sends the browser on to Google from there.
  describe('the hop', () => {
    async function opened() {
      const w = world()
      const me = owner()
      const { port } = (await w.module.listen(me))!
      let settled: unknown = 'pending'
      const opening = w.module.open(me, address(port)).then((value) => { settled = value; return value })
      await new Promise((resolve) => setImmediate(resolve))
      const hop = onlyHop(w, port)
      return { w, me, port, hop, path: new URL(hop).pathname, opening, settled: () => settled }
    }

    it('the first GET of the hop is a 302 to the checked address, with no-store and no-referrer and no body', async () => {
      const { port, path, opening, settled } = await opened()
      const answer = await hit(port, path)
      expect(answer).toMatchObject({ status: 302, body: '' })
      if (!('headers' in answer)) throw new Error('no answer')
      expect(answer.headers).toMatchObject({ location: address(port), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      expect(settled()).toBe('pending')
      expect(await hit(port, `/?state=${STATE}&code=after-hop`)).toMatchObject({ status: 200 })
      expect(await opening).toEqual({ code: 'after-hop', state: STATE })
    })

    it('a second GET of the hop ends the sign-in with interrupted and closes the listener', async () => {
      const { w, port, path, opening } = await opened()
      expect(await hit(port, path)).toMatchObject({ status: 302 })
      const second = await hit(port, path)
      expect(second).toMatchObject({ status: 400, body: '' })
      expect(await opening).toEqual({ problem: 'interrupted' })
      expect(await hit(port, `/?state=${STATE}&code=c`)).toEqual({ error: 'ECONNREFUSED' })
      expect(w.timers.pending.size).toBe(0)
      expect(w.logs.join('\n')).toContain('interrupted')
    })

    it('another token is a 404 and the sign-in goes on', async () => {
      const { port, path, hop, opening, settled } = await opened()
      const token = hop.split('/go/')[1]!
      const other = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')
      for (const stray of [`/go/${other}`, '/go/', '/go/x', `/go/${token}x`, `/go/${token}/`, `/go/${token.slice(1)}`, `/go${token}`]) {
        const answer = await hit(port, stray)
        expect(answer, stray).toMatchObject({ status: 404, body: '' })
      }
      expect(settled()).toBe('pending')
      expect(await hit(port, path)).toMatchObject({ status: 302 })
      expect(await hit(port, `/?state=${STATE}&code=c`)).toMatchObject({ status: 200 })
      expect(await opening).toEqual({ code: 'c', state: STATE })
    })

    it('a wrong Host or another method on the hop is refused without ending it, and the hop still serves once', async () => {
      const { port, path, opening, settled } = await opened()
      for (const [how, status] of [
        [{ host: `localhost:${port}` }, 400], [{ host: 'evil.example.com' }, 400], [{ host: `127.0.0.1:${port + 1}` }, 400],
        [{ method: 'POST' }, 400], [{ method: 'HEAD' }, 400],
      ] as Array<[Parameters<typeof hit>[2], number]>) {
        expect(await hit(port, path, how), JSON.stringify(how)).toMatchObject({ status })
      }
      expect(settled()).toBe('pending')
      expect(await hit(port, path)).toMatchObject({ status: 302, headers: { location: address(port) } })
      expect(await hit(port, `/?state=${STATE}&code=c`)).toMatchObject({ status: 200 })
      expect(await opening).toEqual({ code: 'c', state: STATE })
    })

    it('the redirect works before any hop request (the browser may have the page cached)', async () => {
      const { port, path, opening } = await opened()
      expect(await hit(port, `/?state=${STATE}&code=c`)).toMatchObject({ status: 200 })
      expect(await opening).toEqual({ code: 'c', state: STATE })
      expect(await hit(port, path)).toEqual({ error: 'ECONNREFUSED' })
    })

    it('before the address is opened there is no hop', async () => {
      const w = world()
      const me = owner()
      const { port } = (await w.module.listen(me))!
      expect(await hit(port, `/go/${'A'.repeat(43)}`)).toMatchObject({ status: 404 })
      const opening = w.module.open(me, address(port))
      await new Promise((resolve) => setImmediate(resolve))
      expect(await hit(port, new URL(onlyHop(w, port)).pathname)).toMatchObject({ status: 302 })
      await hit(port, `/?state=${STATE}&code=c`)
      expect(await opening).toEqual({ code: 'c', state: STATE })
    })

    it('each open makes a new hop token', async () => {
      const tokens = new Set<string>()
      for (let i = 0; i < 3; i++) {
        const { port, hop, opening } = await opened()
        tokens.add(hop.split('/go/')[1]!)
        await hit(port, `/?state=${STATE}&code=c`)
        await opening
      }
      expect(tokens.size).toBe(3)
    })

    // The reviewer's scenario (argv-leak.cjs, inject.mts): a Links rule names a browser app, so the
    // app runs /usr/bin/open -a <app> -- <address>. The arguments must hold only the hop.
    it('with a Links rule naming a browser app, the spawn’s arguments hold no state and no challenge', async () => {
      const root = scratchDir('sign-in-hop-')
      const app = join(root, 'Browser.app')
      mkdirSync(join(app, 'Contents'), { recursive: true })
      writeFileSync(join(app, 'Contents', 'Info.plist'), '<plist/>')
      const spawned: Array<{ command: string; args: string[] }> = []
      const spawnImpl = (command: string, args: string[]) => {
        spawned.push({ command, args })
        const child = Object.assign(new EventEmitter(), { unref: () => {} })
        queueMicrotask(() => { child.emit('spawn'); child.emit('exit', 0) })
        return child
      }
      const external: string[] = []
      const shell = { openExternal: async (url: string) => { external.push(url) } }
      const rules = { web: { handler: 'app', app }, markdown: { handler: 'default' }, types: [] }
      const timers = fakeTimers()
      const module = createSignInListener({
        createServer,
        openWebLink: (url: string) => openWebLink(url, shell as never, { readRules: async () => rules as never, platform: 'darwin', spawnImpl: spawnImpl as never }),
        setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
      })
      worlds.push({ module })
      const me = owner()
      const { port } = (await module.listen(me))!
      const opening = module.open(me, address(port))
      await vi.waitFor(() => expect(spawned).toHaveLength(1), { timeout: 2_000 })
      expect(external).toEqual([])
      const [{ command, args }] = spawned as [{ command: string; args: string[] }]
      expect(command).toBe('/usr/bin/open')
      expect(args.slice(0, 3)).toEqual(['-a', realpathSync(app), '--'])
      expect(args).toHaveLength(4)
      onlyHop({ opened: [args[3]!] }, port)
      const line = args.join(' ')
      for (const leak of [STATE, CHALLENGE, 'state=', 'code_challenge', 'accounts.google.com', 'redirect_uri', CLIENT]) expect(line).not.toContain(leak)
      await hit(port, `/?state=${STATE}&code=c`)
      expect(await opening).toEqual({ code: 'c', state: STATE })
    })
  })

  describe('the test switch', () => {
    const ORIGIN = 'http://127.0.0.1:4555'

    it('on: the stand-in’s address gets ONE plain GET, no redirect followed, and never the opener', async () => {
      const w = world({ testOrigin: ORIGIN })
      const me = owner()
      const { port } = (await w.module.listen(me))!
      const url = address(port, {}, `${ORIGIN}/o/oauth2/v2/auth`)
      const opening = w.module.open(me, url)
      await new Promise((resolve) => setImmediate(resolve))
      expect(w.opened).toEqual([])
      expect(w.fetched).toHaveLength(1)
      expect(w.fetched[0]![0]).toBe(url)
      expect(w.fetched[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' })
      // no hop in test mode
      expect(await hit(port, `/go/${'A'.repeat(43)}`)).toMatchObject({ status: 404 })
      await hit(port, `/?state=${STATE}&code=fake-code`)
      expect(await opening).toEqual({ code: 'fake-code', state: STATE })
      expect(w.fetched).toHaveLength(1)
    })

    it('on: a GET that fails is browser', async () => {
      const w = world({ testOrigin: ORIGIN, fetchImpl: async () => { throw new Error('refused') } })
      const me = owner()
      const { port } = (await w.module.listen(me))!
      expect(await w.module.open(me, address(port, {}, `${ORIGIN}/o/oauth2/v2/auth`))).toEqual({ problem: 'browser' })
      expect(w.opened).toEqual([])
    })

    it('off: the stand-in’s address is bad_url, and nothing is fetched or opened', async () => {
      const w = world({ testOrigin: null })
      const me = owner()
      const { port } = (await w.module.listen(me))!
      expect(await w.module.open(me, address(port, {}, `${ORIGIN}/o/oauth2/v2/auth`))).toEqual({ problem: 'bad_url' })
      expect(w.opened).toEqual([])
      expect(w.fetched).toEqual([])
    })
  })

  it('the listen answer is null when the port cannot be bound', async () => {
    const w = world()
    const failing = createSignInListener({
      createServer: () => {
        const server = new EventEmitter() as EventEmitter & Record<string, unknown>
        server.listen = () => { setImmediate(() => server.emit('error', new Error('EADDRNOTAVAIL'))); return server }
        server.close = () => server
        server.closeAllConnections = () => {}
        return server as never
      },
      openWebLink: () => true, setTimeout: w.timers.setTimeout, clearTimeout: w.timers.clearTimeout,
    })
    worlds.push({ module: failing })
    const me = owner()
    expect(await failing.listen(me)).toBeNull()
    expect(await failing.open(me, address(50_000))).toEqual({ problem: 'no_listener' })
    expect(w.timers.pending.size).toBe(0)
  })
})
