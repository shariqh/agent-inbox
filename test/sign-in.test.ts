// The sitting Mac's half of the browser sign-in: electron/sign-in.cjs, the wait a press begins, the
// check of the address it opens, the redirect link macOS hands the app (open-url), and the test door
// of an unpackaged app in test mode. Each test runs the module with a fake opener, fake timers and a
// fake clock: no browser, no Google, no Electron, and nothing asks the system to open a link.
import { EventEmitter } from 'node:events'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as SignInModule from '../electron/sign-in.cjs'

const require = createRequire(import.meta.url)
const { AUTH_ADDRESS, LIFETIME_MS, createSignIn, signInAddress, startTestDoor, testOriginFor } = require('../electron/sign-in.cjs') as typeof SignInModule
const { clientFor } = require('../electron/google-client.cjs') as typeof import('../electron/google-client.cjs')

const STATE = 'S'.repeat(20) + '-_' + 'a'.repeat(21)
const CHALLENGE = 'C'.repeat(43)
// made up: never a real client
const CLIENT = clientFor('1234567890-agentinbox.apps.googleusercontent.com')!
const REDIRECT = 'com.googleusercontent.apps.1234567890-agentinbox:/oauth2redirect'
const OTHER = clientFor('999-other.apps.googleusercontent.com')!

/** Google's sign-in address as the hub builds it (src/shared-google.ts startSignIn). */
function address(over: Record<string, string | string[] | null> = {}, base: string = AUTH_ADDRESS): string {
  const fields: Record<string, string | string[] | null> = {
    client_id: CLIENT.id, redirect_uri: REDIRECT, response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.file',
    code_challenge: CHALLENGE, code_challenge_method: 'S256', state: STATE, access_type: 'offline', prompt: 'consent', ...over,
  }
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) continue
    for (const one of Array.isArray(value) ? value : [value]) query.append(name, one)
  }
  return `${base}?${query}`
}
/** The link Google sends the browser back to. */
const link = (query: string, head = REDIRECT) => `${head}?${query}`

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

const worlds: Array<{ module: SignInModule.SignIn }> = []

function world(options: { client?: typeof CLIENT | null; testOrigin?: string | null; opener?: (url: string) => unknown; fetchImpl?: typeof fetch } = {}) {
  const opened: string[] = []
  const fetched: Array<[string, RequestInit | undefined]> = []
  const logs: string[] = []
  const focused: unknown[] = []
  const timers = fakeTimers()
  const clock = { t: 1_000 }
  const module = createSignIn({
    client: options.client === undefined ? CLIENT : options.client,
    openWebLink: options.opener ?? ((url: string) => { opened.push(url); return true }),
    testOrigin: options.testOrigin ?? null,
    fetchImpl: options.fetchImpl ?? (async (url, init) => { fetched.push([String(url), init]); return new Response('a page') }),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => clock.t,
    log: (line: string) => logs.push(line),
    focus: (owner) => focused.push(owner),
  })
  const w = { module, opened, fetched, logs, focused, timers, clock }
  worlds.push(w)
  return w
}

const owner = () => new EventEmitter()
const tick = () => new Promise((resolve) => setImmediate(resolve))
/** whether a promise has settled yet, without waiting for it */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false
  void promise.then(() => { done = true })
  await tick()
  return done
}

afterEach(() => {
  for (const w of worlds.splice(0)) w.module.closeAll()
})

describe('signInAddress: only Google’s sign-in for this app’s client, returning to its redirect link', () => {
  it('takes the hub’s address and gives back the address to open, the state and whether it is the stand-in’s', () => {
    expect(AUTH_ADDRESS).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    const url = address()
    expect(signInAddress(url, CLIENT, null)).toEqual({ href: url, state: STATE, test: false })
    // a state up to 128 characters
    const long = 'x'.repeat(128)
    expect(signInAddress(address({ state: long }), CLIENT, null)?.state).toBe(long)
    // an app with no client takes nothing
    expect(signInAddress(url, null, null)).toBeNull()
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
    expect(signInAddress(address(over), CLIENT, null)).toBeNull()
  })

  it.each([
    ['not text', 7],
    ['longer than 2,048 characters', address({ login: 'x'.repeat(2048) })],
    ['not a URL', 'accounts.google.com/o/oauth2/v2/auth'],
    ['http', address({}, 'http://accounts.google.com/o/oauth2/v2/auth')],
    ['another host', address({}, 'https://accounts.google.com.example.com/o/oauth2/v2/auth')],
    ['a look-alike host', address({}, 'https://accounts-google.com/o/oauth2/v2/auth')],
    ['another path', address({}, 'https://accounts.google.com/o/oauth2/auth')],
    ['a longer path', address({}, 'https://accounts.google.com/o/oauth2/v2/auth/x')],
    ['a user name', address({}, 'https://someone@accounts.google.com/o/oauth2/v2/auth')],
    ['a password', address({}, 'https://a:b@accounts.google.com/o/oauth2/v2/auth')],
    ['a password with no user name', address({}, 'https://:pw@accounts.google.com/o/oauth2/v2/auth')],
    ['a trailing slash after /auth', address({}, 'https://accounts.google.com/o/oauth2/v2/auth/')],
    ['a fragment', `${address()}#x`],
    ['an empty fragment', `${address()}#`],
    ['no query', AUTH_ADDRESS],
    ['the stand-in’s address with the test switch off', address({}, 'http://127.0.0.1:4555/o/oauth2/v2/auth')],
    ['no redirect_uri', address({ redirect_uri: null })],
    ['a loopback redirect', address({ redirect_uri: 'http://127.0.0.1:51234' })],
    ['another client’s redirect link', address({ redirect_uri: OTHER.redirect })],
    ['a redirect link with more path', address({ redirect_uri: `${REDIRECT}/x` })],
    ['a redirect link with two slashes', address({ redirect_uri: REDIRECT.replace(':/', '://') })],
    ['a redirect link in capitals', address({ redirect_uri: REDIRECT.toUpperCase() })],
    ['a redirect elsewhere', address({ redirect_uri: 'https://example.com/' })],
    ['response_type token', address({ response_type: 'token' })],
    ['no response_type', address({ response_type: null })],
    ['another scope', address({ scope: 'https://www.googleapis.com/auth/drive' })],
    ['a wider scope', address({ scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive' })],
    ['no scope', address({ scope: null })],
    ['plain PKCE', address({ code_challenge_method: 'plain' })],
    ['no PKCE method', address({ code_challenge_method: null })],
    ['a short challenge', address({ code_challenge: 'C'.repeat(42) })],
    ['a long challenge', address({ code_challenge: 'C'.repeat(44) })],
    ['a challenge with padding', address({ code_challenge: `${'C'.repeat(42)}=` })],
    ['no challenge', address({ code_challenge: null })],
    ['a short state', address({ state: 'x'.repeat(42) })],
    ['a long state', address({ state: 'x'.repeat(129) })],
    ['a state with other characters', address({ state: `${'x'.repeat(42)}.` })],
    ['no state', address({ state: null })],
    ['another client of Google’s form', address({ client_id: OTHER.id })],
    ['another client with this redirect', address({ client_id: OTHER.id, redirect_uri: REDIRECT })],
    ['a client ID of another form', address({ client_id: 'evil.example.com' })],
    ['no client ID', address({ client_id: null })],
    ...['client_id', 'redirect_uri', 'response_type', 'scope', 'code_challenge', 'code_challenge_method', 'state'].map((name) =>
      [`${name} twice`, `${address()}&${name}=${encodeURIComponent(new URL(address()).searchParams.get(name)!)}`] as [string, string]),
  ])('refuses %s', (_name, url) => {
    expect(signInAddress(url, CLIENT, null)).toBeNull()
  })

  it('with the test switch: the stand-in’s address too, marked so nothing opens a browser for it', () => {
    const origin = 'http://127.0.0.1:4555'
    const url = address({}, `${origin}/o/oauth2/v2/auth`)
    expect(signInAddress(url, CLIENT, origin)).toEqual({ href: url, state: STATE, test: true })
    expect(signInAddress(address(), CLIENT, origin)).toEqual({ href: address(), state: STATE, test: false })
    expect(signInAddress(address({}, 'http://127.0.0.1:4556/o/oauth2/v2/auth'), CLIENT, origin)).toBeNull()
    expect(signInAddress(address({}, `${origin}/o/oauth2/auth`), CLIENT, origin)).toBeNull()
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

describe('createSignIn: the wait, the address and the link', () => {
  it('begin waits 10 minutes; open opens the checked address itself; the link with the waiting state resolves the code once and brings the window forward', async () => {
    const w = world()
    const me = owner()
    expect(w.module.begin(me)).toBe(true)
    expect(w.timers.pending.size).toBe(1)
    expect([...w.timers.pending.values()][0]!.ms).toBe(LIFETIME_MS)
    expect(LIFETIME_MS).toBe(10 * 60_000)
    const opening = w.module.open(me, address())
    await tick()
    // the address itself: there is no hop and no listener
    expect(w.opened).toEqual([address()])
    expect(w.fetched).toEqual([])
    expect(w.module.link(link(`code=4%2F0AbC-xyz&scope=x&state=${STATE}`))).toBe('code')
    expect(await opening).toEqual({ code: '4/0AbC-xyz', state: STATE })
    expect(w.focused).toEqual([me])
    expect(w.timers.pending.size).toBe(0)
    // used: the same link again changes nothing, and a second open is no_wait
    expect(w.module.link(link(`code=4%2F0AbC-xyz&state=${STATE}`))).toBe('ignored')
    expect(await w.module.open(me, address())).toEqual({ problem: 'no_wait' })
    expect(w.opened).toHaveLength(1)
    // the log names the outcome word only, never the link, the code or the state
    expect(w.logs).toEqual(['[agent-inbox] sign-in link: code', '[agent-inbox] sign-in: code', '[agent-inbox] sign-in link: ignored'])
  })

  it('the scheme is compared as a scheme is (without regard to case), and a fragment is dropped', async () => {
    const w = world()
    const me = owner()
    w.module.begin(me)
    const opening = w.module.open(me, address())
    await tick()
    expect(w.module.link(`${REDIRECT.replace('com.googleusercontent.apps', 'COM.GoogleUserContent.Apps')}?state=${STATE}&code=c#x`)).toBe('code')
    expect(await opening).toEqual({ code: 'c', state: STATE })
  })

  it('Google’s error: access_denied as itself, any other error as other', async () => {
    for (const [error, expected] of [['access_denied', 'access_denied'], ['server_error', 'other']] as const) {
      const w = world()
      const me = owner()
      w.module.begin(me)
      const opening = w.module.open(me, address())
      await tick()
      expect(w.module.link(link(`error=${error}&state=${STATE}`))).toBe('error')
      expect(await opening).toEqual({ error: expected })
      expect(w.logs.join('\n')).not.toContain(error)
    }
  })

  // Review focus 1: any web page or program can ask the system to open a link with this scheme, at any
  // time and as often as it likes. Nothing changes, and a waiting sign-in survives.
  it('a stray link changes nothing: with no wait, a wrong state, the wrong scheme or path, malformed, too long, a thousand times', async () => {
    const w = world()
    const me = owner()
    const strays = [
      link(`code=c&state=${STATE}`),
      link('code=c&state=wrong'),
      link(`code=c&state=${STATE}x`),
      link('code=c'),
      link(`code=c&state=${STATE}&state=${STATE}`),
      link(`code=c&error=access_denied&state=${STATE}`),
      link(`code=c&code=d&state=${STATE}`),
      link(`code=a%20b&state=${STATE}`),
      link(`code=${'x'.repeat(513)}&state=${STATE}`),
      link(`state=${STATE}`),
      link(`error=&state=${STATE}`),
      link(`code=c&state=${STATE}`, OTHER.redirect),
      link(`code=c&state=${STATE}`, `${REDIRECT}/x`),
      link(`code=c&state=${STATE}`, REDIRECT.replace(':/', '://')),
      link(`code=c&state=${STATE}`, 'https://example.com/oauth2redirect'),
      link(`code=c&state=${STATE}&pad=${'x'.repeat(2048)}`),
      REDIRECT,
      `${REDIRECT}#code=c&state=${STATE}`,
      '', 7, null, { href: link(`code=c&state=${STATE}`) },
    ]
    // with no wait, nothing happens
    for (const value of strays) expect(w.module.link(value), String(value).slice(0, 60)).toBe('ignored')
    expect(w.focused).toEqual([])
    // begun but not yet opened: no state to compare, so even the right state is ignored
    w.module.begin(me)
    expect(w.module.link(link(`code=c&state=${STATE}`))).toBe('ignored')
    const opening = w.module.open(me, address())
    await tick()
    for (let i = 0; i < 1000; i++) for (const value of strays.slice(1)) expect(w.module.link(value)).toBe('ignored')
    expect(await settled(opening)).toBe(false)
    expect(w.focused).toEqual([])
    expect(w.opened).toHaveLength(1)
    // the waiting sign-in survived: the real link still ends it
    expect(w.module.link(link(`code=real&state=${STATE}`))).toBe('code')
    expect(await opening).toEqual({ code: 'real', state: STATE })
    // the log holds outcome words only
    expect(new Set(w.logs)).toEqual(new Set(['[agent-inbox] sign-in link: ignored', '[agent-inbox] sign-in link: code', '[agent-inbox] sign-in: code']))
  })

  it('after the 10 minutes a link is ignored even if the timer is late, and the timer ends the wait with timeout', async () => {
    const w = world()
    const me = owner()
    w.module.begin(me)
    const opening = w.module.open(me, address())
    await tick()
    w.clock.t += LIFETIME_MS + 1
    expect(w.module.link(link(`code=c&state=${STATE}`))).toBe('ignored')
    expect(await settled(opening)).toBe(false)
    w.timers.fire()
    expect(await opening).toEqual({ problem: 'timeout' })
    expect(w.module.link(link(`code=c&state=${STATE}`))).toBe('ignored')
    expect(await w.module.open(me, address())).toEqual({ problem: 'no_wait' })
  })

  it('an open after the 10 minutes is no_wait and opens nothing', async () => {
    const w = world()
    const me = owner()
    w.module.begin(me)
    w.clock.t += LIFETIME_MS + 1
    expect(await w.module.open(me, address())).toEqual({ problem: 'no_wait' })
    expect(w.opened).toEqual([])
  })

  it('cancel by the window that began it ends it with cancelled; another sender’s cancel does nothing', async () => {
    const w = world()
    const me = owner()
    w.module.begin(me)
    const opening = w.module.open(me, address())
    await tick()
    w.module.cancel(owner())
    expect(await settled(opening)).toBe(false)
    w.module.cancel(me)
    expect(await opening).toEqual({ problem: 'cancelled' })
    expect(w.module.link(link(`code=c&state=${STATE}`))).toBe('ignored')
    expect(w.timers.pending.size).toBe(0)
  })

  it('ends when the window that began it goes away, and when the app quits', async () => {
    const w = world()
    const me = owner()
    w.module.begin(me)
    const gone = w.module.open(me, address())
    await tick()
    me.emit('destroyed')
    expect(await gone).toEqual({ problem: 'cancelled' })
    const other = owner()
    w.module.begin(other)
    const quitting = w.module.open(other, address())
    await tick()
    w.module.closeAll()
    expect(await quitting).toEqual({ problem: 'cancelled' })
    expect(other.listenerCount('destroyed')).toBe(0)
  })

  it('one wait per app: a new begin replaces the one before, whose open resolves cancelled', async () => {
    const w = world()
    const first = owner()
    const second = owner()
    w.module.begin(first)
    const old = w.module.open(first, address())
    await tick()
    expect(w.module.begin(second)).toBe(true)
    expect(await old).toEqual({ problem: 'cancelled' })
    // the old state means nothing now
    expect(w.module.link(link(`code=c&state=${STATE}`))).toBe('ignored')
    expect(await w.module.open(first, address())).toEqual({ problem: 'no_wait' })
    const fresh = w.module.open(second, address())
    await tick()
    w.module.link(link(`code=c&state=${STATE}`))
    expect(await fresh).toEqual({ code: 'c', state: STATE })
    expect(w.focused).toEqual([second])
  })

  it('open needs the wait begin started, by the same sender; a second open is no_wait and the first goes on', async () => {
    const w = world()
    const me = owner()
    expect(await w.module.open(me, address())).toEqual({ problem: 'no_wait' })
    w.module.begin(me)
    expect(await w.module.open(owner(), address())).toEqual({ problem: 'no_wait' })
    const opening = w.module.open(me, address())
    expect(await w.module.open(me, address())).toEqual({ problem: 'no_wait' })
    await tick()
    expect(w.opened).toHaveLength(1)
    w.module.link(link(`code=c&state=${STATE}`))
    expect(await opening).toEqual({ code: 'c', state: STATE })
  })

  // Review focus 2: an address that is not Google's sign-in for this app's client and redirect opens nothing.
  it('a bad address opens nothing and ends the wait', async () => {
    for (const bad of [address({ redirect_uri: 'http://127.0.0.1:51234' }), address({ client_id: OTHER.id }), address({ redirect_uri: OTHER.redirect }), 'https://example.com/', 7]) {
      const w = world()
      const me = owner()
      w.module.begin(me)
      expect(await w.module.open(me, bad), String(bad)).toEqual({ problem: 'bad_url' })
      expect(w.opened).toEqual([])
      expect(w.fetched).toEqual([])
      expect(await w.module.open(me, address())).toEqual({ problem: 'no_wait' })
      expect(w.opened).toEqual([])
    }
  })

  it('a browser that cannot be opened ends the wait with browser', async () => {
    for (const opener of [() => false, () => { throw new Error('no browser') }, async () => { throw new Error('no browser') }]) {
      const w = world({ opener })
      const me = owner()
      w.module.begin(me)
      expect(await w.module.open(me, address())).toEqual({ problem: 'browser' })
      expect(w.module.link(link(`code=c&state=${STATE}`))).toBe('ignored')
    }
  })

  it('an app with no client begins nothing and opens nothing', async () => {
    const w = world({ client: null })
    const me = owner()
    expect(w.module.begin(me)).toBe(false)
    expect(await w.module.open(me, address())).toEqual({ problem: 'no_wait' })
    expect(w.module.link(link(`code=c&state=${STATE}`))).toBe('ignored')
    expect(w.opened).toEqual([])
    expect(w.timers.pending.size).toBe(0)
  })

  describe('the test switch', () => {
    const ORIGIN = 'http://127.0.0.1:4555'

    it('on: the stand-in’s address gets ONE plain GET, no redirect followed, and never the opener', async () => {
      const w = world({ testOrigin: ORIGIN })
      const me = owner()
      w.module.begin(me)
      const url = address({}, `${ORIGIN}/o/oauth2/v2/auth`)
      const opening = w.module.open(me, url)
      await tick()
      expect(w.opened).toEqual([])
      expect(w.fetched).toHaveLength(1)
      expect(w.fetched[0]![0]).toBe(url)
      expect(w.fetched[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' })
      w.module.link(link(`code=fake-code&state=${STATE}`))
      expect(await opening).toEqual({ code: 'fake-code', state: STATE })
      expect(w.fetched).toHaveLength(1)
    })

    it('on: a GET that fails is browser', async () => {
      const w = world({ testOrigin: ORIGIN, fetchImpl: async () => { throw new Error('refused') } })
      const me = owner()
      w.module.begin(me)
      expect(await w.module.open(me, address({}, `${ORIGIN}/o/oauth2/v2/auth`))).toEqual({ problem: 'browser' })
      expect(w.opened).toEqual([])
    })

    it('off: the stand-in’s address is bad_url, and nothing is fetched or opened', async () => {
      const w = world({ testOrigin: null })
      const me = owner()
      w.module.begin(me)
      expect(await w.module.open(me, address({}, `${ORIGIN}/o/oauth2/v2/auth`))).toEqual({ problem: 'bad_url' })
      expect(w.opened).toEqual([])
      expect(w.fetched).toEqual([])
    })
  })
})

/** One request to the door; resolves with the status, or the error code. */
function hit(port: number, { method = 'POST', path = '/', body = '' }: { method?: string; path?: string; body?: string } = {}): Promise<number | string> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path, method, agent: false }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', (err: NodeJS.ErrnoException) => resolve(err.code ?? 'error'))
    req.end(body)
  })
}

describe('startTestDoor: the link reaches a real unpackaged app in test mode, and never a packaged one', () => {
  const doors: Array<import('node:http').Server> = []
  afterEach(async () => {
    for (const door of doors.splice(0)) await new Promise((resolve) => { door.closeAllConnections(); door.close(resolve) })
  })

  it('a packaged app has no door: no test origin, and no server is ever made', () => {
    const made = vi.fn(createServer)
    const switches = { AGENT_INBOX_SHARED_TEST: 'http://127.0.0.1:4555', AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }
    const testOrigin = testOriginFor({ packaged: true, env: switches })
    expect(testOrigin).toBeNull()
    expect(startTestDoor({ testOrigin, deliver: () => {}, createServer: made as never })).toBeNull()
    // and no door without the switch, or with one that is not a loopback origin
    for (const origin of [null, '', 'https://accounts.google.com', 'http://example.com:4555']) {
      expect(startTestDoor({ testOrigin: origin, deliver: () => {}, createServer: made as never })).toBeNull()
    }
    expect(made).not.toHaveBeenCalled()
  })

  it('unpackaged with the test switch: one link per POST, handed on as open-url hands it; it answers 204 whatever came of it and prints its port', async () => {
    const delivered: string[] = []
    const logs: string[] = []
    const door = startTestDoor({
      testOrigin: testOriginFor({ packaged: false, env: { AGENT_INBOX_SHARED_TEST: 'http://127.0.0.1:4555' } }),
      deliver: (value) => { delivered.push(value); return 'ignored' },
      log: (line) => logs.push(line),
    })!
    expect(door).not.toBeNull()
    doors.push(door)
    await vi.waitFor(() => expect(logs).toHaveLength(1))
    const bound = door.address() as { address: string; port: number }
    expect(bound.address).toBe('127.0.0.1')
    expect(logs).toEqual([`[agent-inbox] sign-in test door on 127.0.0.1:${bound.port}`])
    const one = link(`code=c&state=${STATE}`)
    expect(await hit(bound.port, { body: one })).toBe(204)
    expect(delivered).toEqual([one])
    // anything else is refused, and hands nothing on
    expect(await hit(bound.port, { method: 'GET' })).toBe(404)
    expect(await hit(bound.port, { path: '/x', body: one })).toBe(404)
    expect(await hit(bound.port, { body: 'x'.repeat(2049) })).toBe(413)
    expect(delivered).toEqual([one])
    // the log never holds the link
    expect(logs.join('\n')).not.toContain(STATE)
  })

  it('wired to the sign-in, the door ends a waiting sign-in exactly as open-url does, and nothing else', async () => {
    const w = world({ testOrigin: 'http://127.0.0.1:4555' })
    const logs: string[] = []
    const door = startTestDoor({ testOrigin: 'http://127.0.0.1:4555', deliver: (value) => w.module.link(value), log: (line) => logs.push(line) })!
    doors.push(door)
    await vi.waitFor(() => expect(logs).toHaveLength(1))
    const { port } = door.address() as { port: number }
    const me = owner()
    w.module.begin(me)
    const opening = w.module.open(me, address({}, 'http://127.0.0.1:4555/o/oauth2/v2/auth'))
    await tick()
    expect(await hit(port, { body: link('code=c&state=wrong') })).toBe(204)
    expect(await settled(opening)).toBe(false)
    expect(await hit(port, { body: link(`code=c&state=${STATE}`) })).toBe(204)
    expect(await opening).toEqual({ code: 'c', state: STATE })
    expect(w.focused).toEqual([me])
  })
})
