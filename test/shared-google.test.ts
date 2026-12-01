// The shared location's Google Drive provider (src/shared-google.ts) against the stand-in for Google
// (test/fake-google.ts): the sign-in address and the code exchange, each request of spec §6.3 as sent,
// the rules every request follows (§6.2), and every answer of §6.5 by its word. Nothing here reaches
// Google: every address is loopback.
import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GOOGLE_ENDPOINTS, googleDrive, testEndpoints } from '../src/shared-google.js'
import { ProviderError, type SharedProvider } from '../src/shared-provider.js'
import { FAKE_CLIENT, startCatcher, startFakeGoogle, type FakeGoogle } from './fake-google.js'

interface Sent { method: string; url: string; headers: Record<string, string>; body: string; redirect: string | undefined; signal: boolean }

let fake: FakeGoogle
let sent: Sent[]
let drive: SharedProvider
// the sitting Mac's listener: a loopback port this test holds, so the stand-in's redirect lands nowhere else
let catcher: Awaited<ReturnType<typeof startCatcher>>
let REDIRECT = ''
const SCOPE = 'https://www.googleapis.com/auth/drive.file'

/** fetch, recording each request as sent */
const recording: typeof fetch = async (input, init) => {
  const headers: Record<string, string> = {}
  new Headers(init?.headers).forEach((value, key) => { headers[key] = value })
  const body = init?.body
  sent.push({
    method: init?.method ?? 'GET', url: String(input), headers, redirect: init?.redirect, signal: init?.signal instanceof AbortSignal,
    body: typeof body === 'string' ? body : body instanceof Uint8Array ? `<${body.byteLength} bytes>` : String(body ?? ''),
  })
  return fetch(input, init)
}

/** the word a call fails with, or 'ok' */
async function word(call: Promise<unknown>): Promise<string> {
  try {
    await call
    return 'ok'
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError)
    expect((error as Error).message).toBe(`shared location: ${(error as ProviderError).word}`)
    return (error as ProviderError).word
  }
}

/** a provider whose fetch answers one canned response */
const canned = (status: number, body: string, type = 'application/json', headers: Record<string, string> = {}) =>
  googleDrive(testEndpoints('http://127.0.0.1:9'), async () => new Response(body, { status, headers: { 'content-type': type, ...headers } }))

/** The browser's part: open the sign-in address on the stand-in, then Allow; answers the code and state it sent back. */
async function allow(url: string, how: 'approve' | 'deny' = 'approve'): Promise<URLSearchParams> {
  const page = await fetch(url)
  expect(page.status, await page.text()).toBe(200)
  const back = await fake[how](new URL(url).searchParams.get('state')!)
  return new URL(back!).searchParams
}

async function signIn(): Promise<{ access: string; refresh: string }> {
  const start = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
  const back = await allow(start.url)
  const done = await drive.completeSignIn(FAKE_CLIENT, { code: back.get('code')!, verifier: start.verifier, redirectUri: REDIRECT })
  return { access: done.accessToken, refresh: done.refreshToken }
}

beforeAll(async () => {
  fake = await startFakeGoogle()
  catcher = await startCatcher()
  REDIRECT = `http://127.0.0.1:${catcher.port}`
})
afterAll(async () => {
  await fake.close()
  await catcher.close()
})
afterEach(() => {
  vi.restoreAllMocks()
})
const fresh = async () => {
  await fetch(`${fake.url}/_reset`, { method: 'POST', body: '{}' })
  sent = []
  drive = googleDrive(testEndpoints(fake.url), recording)
}

describe('the endpoints and the forms a value must have', () => {
  it('Google’s four addresses, and the test switch’s one origin for all four', () => {
    expect(GOOGLE_ENDPOINTS).toEqual({ auth: 'https://accounts.google.com', oauth: 'https://oauth2.googleapis.com', api: 'https://www.googleapis.com', upload: 'https://www.googleapis.com' })
    expect(Object.isFrozen(GOOGLE_ENDPOINTS)).toBe(true)
    expect(testEndpoints('http://127.0.0.1:4555')).toEqual({ auth: 'http://127.0.0.1:4555', oauth: 'http://127.0.0.1:4555', api: 'http://127.0.0.1:4555', upload: 'http://127.0.0.1:4555' })
    const google = googleDrive(GOOGLE_ENDPOINTS)
    expect([google.kind, google.label]).toEqual(['google-drive', 'Google Drive'])
  })

  it('linkOk: https on drive.google.com or docs.google.com; with the test switch, its origin only', () => {
    const google = googleDrive(GOOGLE_ENDPOINTS)
    for (const ok of ['https://drive.google.com/file/d/abc/view', 'https://docs.google.com/document/d/abc/edit']) expect(google.linkOk(ok), ok).toBe(true)
    for (const bad of ['http://drive.google.com/file/d/abc', 'https://drive.google.com.evil.example/x', 'https://evil.example/drive.google.com',
      'https://user@evil.example', 'javascript:alert(1)', 'not a url', 'http://127.0.0.1:4555/file/d/x/view', '']) {
      expect(google.linkOk(bad), bad).toBe(false)
    }
    const test = googleDrive(testEndpoints('http://127.0.0.1:4555'))
    expect(test.linkOk('http://127.0.0.1:4555/file/d/x/view')).toBe(true)
    expect(test.linkOk('http://127.0.0.1:4556/file/d/x/view')).toBe(false)
    expect(test.linkOk('https://drive.google.com/file/d/abc/view')).toBe(false)
  })

  it('clientIdOk: Google’s client form; with the test switch, any plain short ID', () => {
    const google = googleDrive(GOOGLE_ENDPOINTS)
    expect(google.clientIdOk('123456789-abc_DEF123.apps.googleusercontent.com')).toBe(true)
    for (const bad of ['abc.apps.googleusercontent.com', '123-abc.apps.googleusercontent.com.evil', '123-a b.apps.googleusercontent.com', 'x', '']) {
      expect(google.clientIdOk(bad), bad).toBe(false)
    }
    const test = googleDrive(testEndpoints('http://127.0.0.1:4555'))
    expect(test.clientIdOk('fake-client.1')).toBe(true)
    expect(test.clientIdOk('a'.repeat(200))).toBe(true)
    for (const bad of ['a'.repeat(201), 'has space', '', 'a/b']) expect(test.clientIdOk(bad), bad).toBe(false)
  })
})

describe('the sign-in requests', () => {
  it('the sign-in address: Google’s endpoint and exactly its nine parameters; no request is made', () => {
    const asked: string[] = []
    const google = googleDrive(GOOGLE_ENDPOINTS, async (input) => { asked.push(String(input)); throw new Error('no request') })
    const start = google.startSignIn(FAKE_CLIENT, { redirectUri: 'http://127.0.0.1:53682' })
    const url = new URL(start.url)
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect([url.username, url.password, url.hash]).toEqual(['', '', ''])
    expect([...url.searchParams.keys()]).toEqual(['client_id', 'redirect_uri', 'response_type', 'scope', 'code_challenge', 'code_challenge_method', 'state', 'access_type', 'prompt'])
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: FAKE_CLIENT.id, redirect_uri: 'http://127.0.0.1:53682', response_type: 'code', scope: SCOPE,
      code_challenge: createHash('sha256').update(start.verifier).digest('base64url'), code_challenge_method: 'S256',
      state: start.state, access_type: 'offline', prompt: 'consent',
    })
    expect(start.state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(start.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // the verifier stays with the caller: the address carries only its challenge
    expect(start.url).not.toContain(start.verifier)
    expect(asked).toEqual([])
    // a new state and verifier each time
    const again = google.startSignIn(FAKE_CLIENT, { redirectUri: 'http://127.0.0.1:53682' })
    expect([again.state, again.verifier]).not.toContain(start.state)
    expect(again.verifier).not.toBe(start.verifier)
  })

  it('the sign-in address with the test switch is the stand-in’s, and it takes it', async () => {
    await fresh()
    const start = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
    expect(start.url.startsWith(`${fake.url}/o/oauth2/v2/auth?`)).toBe(true)
    expect((await fetch(start.url)).status).toBe(200)
    expect(fake.state().authorizations).toEqual([Object.fromEntries(new URL(start.url).searchParams)])
    expect(sent).toEqual([])
    // the stand-in refuses a request that is not well formed, naming the parameter
    const bad = new URL(start.url)
    bad.searchParams.set('redirect_uri', `${REDIRECT}/path`)
    const refused = await fetch(bad)
    expect([refused.status, await refused.text()]).toEqual([400, expect.stringContaining('redirect_uri')])
  })

  it('the exchange: a form with the code, the verifier, the redirect, the client and its secret, no Bearer; the tokens come back', async () => {
    await fresh()
    const start = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
    const back = await allow(start.url)
    expect(back.get('state')).toBe(start.state)
    // the stand-in played the browser: its one GET reached the listener with the code and the state
    expect(catcher.caught.at(-1)?.toString()).toBe(back.toString())
    const done = await drive.completeSignIn(FAKE_CLIENT, { code: back.get('code')!, verifier: start.verifier, redirectUri: REDIRECT })
    expect(done).toEqual({ refreshToken: expect.stringMatching(/^refresh-/), accessToken: expect.stringMatching(/^access-/), expiresInS: 3599 })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ method: 'POST', url: `${fake.url}/token`, redirect: 'error', signal: true })
    expect(sent[0]!.headers['content-type']).toBe('application/x-www-form-urlencoded')
    expect(sent[0]!.headers.authorization).toBeUndefined()
    expect(Object.fromEntries(new URLSearchParams(sent[0]!.body))).toEqual({
      grant_type: 'authorization_code', code: back.get('code'), code_verifier: start.verifier, redirect_uri: REDIRECT,
      client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret,
    })
    expect(fake.state().exchanges).toEqual([['client_id', 'client_secret', 'code', 'code_verifier', 'grant_type', 'redirect_uri']])
  })

  it('the exchange: each refusal by its word', async () => {
    await fresh()
    const exchange = async (over: { client?: { id: string; secret: string }; verifier?: string; redirectUri?: string; code?: string } = {}) => {
      const start = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
      const back = await allow(start.url)
      return { start, back, call: drive.completeSignIn(over.client ?? FAKE_CLIENT, { code: over.code ?? back.get('code')!, verifier: over.verifier ?? start.verifier, redirectUri: over.redirectUri ?? REDIRECT }) }
    }
    // a code used once is spent
    const used = await exchange()
    expect(await word(used.call)).toBe('ok')
    expect(await word(drive.completeSignIn(FAKE_CLIENT, { code: used.back.get('code')!, verifier: used.start.verifier, redirectUri: REDIRECT }))).toBe('expired')
    expect(await word((await exchange({ verifier: 'v'.repeat(43) })).call)).toBe('expired')
    expect(await word((await exchange({ redirectUri: 'http://127.0.0.1:1' })).call)).toBe('expired')
    expect(await word((await exchange({ code: 'code-unknown' })).call)).toBe('expired')
    expect(await word((await exchange({ client: { id: FAKE_CLIENT.id, secret: 'wrong' } })).call)).toBe('bad_client')
    const late = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
    const lateBack = await allow(late.url)
    fake.expire()
    expect(await word(drive.completeSignIn(FAKE_CLIENT, { code: lateBack.get('code')!, verifier: late.verifier, redirectUri: REDIRECT }))).toBe('expired')
    for (const [status, error, expected] of [[400, 'admin_policy_enforced', 'blocked'], [403, 'org_internal', 'blocked'], [400, 'invalid_request', 'refused'],
      [503, 'backend_error', 'busy'], [401, 'invalid_client', 'bad_client'], [403, 'access_denied', 'refused']] as const) {
      fake.fail({ route: 'token', count: 1, status, error })
      expect(await word(drive.completeSignIn(FAKE_CLIENT, { code: 'c', verifier: 'v', redirectUri: REDIRECT })), `${status} ${error}`).toBe(expected)
    }
  })

  it('the exchange: tokens without a refresh token, or without drive.file, are no lasting sign-in', async () => {
    const tokens = (extra: Record<string, unknown>) => JSON.stringify({ access_token: 'a', expires_in: 3599, ...extra })
    const args = { code: 'c', verifier: 'v', redirectUri: 'http://127.0.0.1:1' }
    expect(await word(canned(200, tokens({ scope: SCOPE })).completeSignIn(FAKE_CLIENT, args))).toBe('no_lasting_signin')
    expect(await word(canned(200, tokens({ refresh_token: 'r', scope: 'https://www.googleapis.com/auth/drive' })).completeSignIn(FAKE_CLIENT, args))).toBe('no_lasting_signin')
    expect(await word(canned(200, tokens({ refresh_token: 'r' })).completeSignIn(FAKE_CLIENT, args))).toBe('no_lasting_signin')
    expect(await canned(200, tokens({ refresh_token: 'r', scope: `openid ${SCOPE}` })).completeSignIn(FAKE_CLIENT, args)).toEqual({ refreshToken: 'r', accessToken: 'a', expiresInS: 3599 })
    // and through the stand-in
    await fresh()
    for (const rule of [{ refresh_token: null }, { scope: 'https://www.googleapis.com/auth/drive.readonly' }] as const) {
      const start = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
      const back = await allow(start.url)
      fake.fail({ route: 'token', count: 1, ...rule })
      expect(await word(drive.completeSignIn(FAKE_CLIENT, { code: back.get('code')!, verifier: start.verifier, redirectUri: REDIRECT })), JSON.stringify(rule)).toBe('no_lasting_signin')
    }
  })

  // Fix round 1, item 3: a lasting token with the wrong scope is not kept, so it is not left live at Google either.
  it('the exchange: a refresh token that came with the wrong scope is revoked before no_lasting_signin', async () => {
    await fresh()
    const start = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
    const back = await allow(start.url)
    fake.fail({ route: 'token', count: 1, scope: 'https://www.googleapis.com/auth/drive.readonly' })
    expect(await word(drive.completeSignIn(FAKE_CLIENT, { code: back.get('code')!, verifier: start.verifier, redirectUri: REDIRECT }))).toBe('no_lasting_signin')
    expect(fake.state().log.filter((entry) => entry.path === '/revoke')).toEqual([{ method: 'POST', path: '/revoke', bearer: false }])
    expect(fake.state().refresh_tokens).toBe(0)
    // a revoke that fails still says no_lasting_signin
    const again = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
    const second = await allow(again.url)
    fake.fail({ route: 'token', count: 1, scope: 'https://www.googleapis.com/auth/drive.readonly' })
    fake.fail({ route: 'revoke', count: 1, status: 503 })
    expect(await word(drive.completeSignIn(FAKE_CLIENT, { code: second.get('code')!, verifier: again.verifier, redirectUri: REDIRECT }))).toBe('no_lasting_signin')
  })

  it('the stand-in plays the browser for a refusal: error=access_denied and the state, no code', async () => {
    await fresh()
    const start = drive.startSignIn(FAKE_CLIENT, { redirectUri: REDIRECT })
    const back = await allow(start.url, 'deny')
    expect(Object.fromEntries(back)).toEqual({ error: 'access_denied', state: start.state })
    expect(await fake.approve(start.state)).toBeNull()
  })

  it('refresh: a new access token; a revoked one is invalid_grant; the form, no Bearer', async () => {
    await fresh()
    const { refresh } = await signIn()
    sent = []
    expect(await drive.refresh(FAKE_CLIENT, refresh)).toEqual({ accessToken: expect.stringMatching(/^access-/), expiresInS: 3599 })
    expect(sent[0]).toMatchObject({ method: 'POST', url: `${fake.url}/token` })
    expect(sent[0]!.headers.authorization).toBeUndefined()
    expect(Object.fromEntries(new URLSearchParams(sent[0]!.body))).toEqual({
      client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret, refresh_token: refresh, grant_type: 'refresh_token',
    })
    fake.revokeAll()
    expect(await word(drive.refresh(FAKE_CLIENT, refresh))).toBe('invalid_grant')
  })

  it('revoke: true on a 200, or on a 400 invalid_token (already dead), false otherwise, and it never throws', async () => {
    await fresh()
    const { refresh } = await signIn()
    sent = []
    expect(await drive.revoke(refresh)).toBe(true)
    expect(sent[0]).toMatchObject({ method: 'POST', url: `${fake.url}/revoke` })
    expect(sent[0]!.headers.authorization).toBeUndefined()
    expect(Object.fromEntries(new URLSearchParams(sent[0]!.body))).toEqual({ token: refresh })
    expect(fake.state().refresh_tokens).toBe(0)
    // the stand-in answers 400 invalid_token for a token that is already dead, as Google does: nothing is left to revoke
    expect(await drive.revoke(refresh)).toBe(true)
    fake.fail({ route: 'revoke', count: 1, status: 400, error: 'invalid_request' })
    expect(await drive.revoke('r')).toBe(false)
    fake.fail({ route: 'revoke', count: 1, status: 500, error: 'invalid_token' })
    expect(await drive.revoke('r')).toBe(false)
    expect(await googleDrive(testEndpoints('http://127.0.0.1:9'), async () => { throw new TypeError('fetch failed') }).revoke('r')).toBe(false)
  })
})

describe('the Drive requests', () => {
  it('who am I: the permission ID and email with a Bearer; no permission ID is refused', async () => {
    await fresh()
    const { access } = await signIn()
    sent = []
    expect(await drive.whoAmI(access)).toEqual({ id: 'perm-owner', email: 'owner@example.com' })
    const url = new URL(sent[0]!.url)
    expect([sent[0]!.method, url.origin + url.pathname, url.searchParams.get('fields')]).toEqual(['GET', `${fake.url}/drive/v3/about`, 'user(emailAddress,permissionId)'])
    expect(sent[0]!.headers.authorization).toBe(`Bearer ${access}`)
    fake.account({ id: 'perm-owner', email: null })
    expect(await drive.whoAmI(access)).toEqual({ id: 'perm-owner', email: null })
    fake.account({ id: null, email: 'owner@example.com' })
    expect(await word(drive.whoAmI(access))).toBe('refused')
    expect(await word(drive.whoAmI('access-not-its-own'))).toBe('auth')
  })

  it('make a folder and check it: the root has no parent, a project folder has the root; a binned one is not usable, nor what is in it; a missing parent is parent_gone', async () => {
    await fresh()
    const { access } = await signIn()
    sent = []
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    expect(root).toEqual({ id: expect.any(String), link: `${fake.url}/drive/folders/${root.id}` })
    const project = await drive.makeFolder(access, { name: 'agent-inbox', parentId: root.id })
    expect(sent.map((s) => [s.method, s.url, s.headers['content-type'], JSON.parse(s.body)])).toEqual([
      ['POST', `${fake.url}/drive/v3/files?fields=id%2CwebViewLink`, 'application/json; charset=UTF-8', { name: 'Agent Inbox', mimeType: 'application/vnd.google-apps.folder' }],
      ['POST', `${fake.url}/drive/v3/files?fields=id%2CwebViewLink`, 'application/json; charset=UTF-8', { name: 'agent-inbox', mimeType: 'application/vnd.google-apps.folder', parents: [root.id] }],
    ])
    expect(sent.every((s) => s.headers.authorization === `Bearer ${access}`)).toBe(true)
    expect(fake.state().folders).toEqual([
      { id: root.id, name: 'Agent Inbox', parents: [], trashed: false },
      { id: project.id, name: 'agent-inbox', parents: [root.id], trashed: false },
    ])

    sent = []
    expect(await drive.check(access, project.id)).toEqual({ usable: true, link: `${fake.url}/drive/folders/${project.id}` })
    expect([sent[0]!.method, sent[0]!.url]).toEqual(['GET', `${fake.url}/drive/v3/files/${project.id}?fields=id%2Ctrashed%2CwebViewLink`])
    fake.trash(root.id)
    expect(await drive.check(access, root.id)).toEqual({ usable: false, link: null })
    // binning a folder bins what is in it
    expect(await drive.check(access, project.id)).toEqual({ usable: false, link: null })
    expect(sent.at(-1)!.url).toContain('fields=id%2Ctrashed%2CwebViewLink')
    expect(await drive.check(access, 'no-such-id')).toEqual({ usable: false, link: null })
    // a folder made in a binned one is made, in the bin
    const binned = await drive.makeFolder(access, { name: 'another', parentId: root.id })
    expect(await drive.check(access, binned.id)).toEqual({ usable: false, link: null })
    expect(await word(drive.makeFolder(access, { name: 'another', parentId: 'no-such-id' }))).toBe('parent_gone')
    // an id that could leave the path is never sent
    sent = []
    expect(await word(drive.check(access, '../about'))).toBe('refused')
    expect(sent).toEqual([])
  })

  it('a link that fails linkOk is null in check and makeFolder', async () => {
    const folder = JSON.stringify({ id: 'f1', trashed: false, webViewLink: 'https://evil.example/f1' })
    expect(await canned(200, folder).check('a', 'f1')).toEqual({ usable: true, link: null })
    expect(await canned(200, folder).makeFolder('a', { name: 'x', parentId: null })).toEqual({ id: 'f1', link: null })
  })

  it('upload a new file: start with its metadata, then the bytes with no Bearer; Drive keeps them byte for byte', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    sent = []
    const bytes = Buffer.from('# spec\n\nFirst draft.\n')
    const md5 = createHash('md5').update(bytes).digest('hex')
    const result = await drive.upload(access, { remoteId: null, name: 'spec.md', parentId: root.id, mime: 'text/markdown', bytes })
    expect(result).toEqual({ id: expect.any(String), link: `${fake.url}/file/d/${result.id}/view`, md5 })
    const [start, put] = sent
    expect(sent).toHaveLength(2)
    expect([start!.method, start!.url]).toEqual(['POST', `${fake.url}/upload/drive/v3/files?uploadType=resumable&fields=id%2CwebViewLink%2Cmd5Checksum`])
    expect(start!.headers).toMatchObject({
      authorization: `Bearer ${access}`, 'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-type': 'text/markdown', 'x-upload-content-length': String(bytes.length),
    })
    expect(JSON.parse(start!.body)).toEqual({ name: 'spec.md', parents: [root.id] })
    expect(put!.method).toBe('PUT')
    expect(new URL(put!.url).origin).toBe(fake.url)
    expect(put!.headers.authorization).toBeUndefined()
    expect(put!.headers).toMatchObject({ 'content-type': 'text/markdown', 'content-length': String(bytes.length) })
    expect(fake.bytes(result.id)?.equals(bytes)).toBe(true)
    expect(fake.state().files).toEqual([{ id: result.id, name: 'spec.md', parents: [root.id], trashed: false, mimeType: 'text/markdown', size: bytes.length, md5,
      sha256: createHash('sha256').update(bytes).digest('hex'), revisions: 1 }])
    // the stand-in saw a Bearer on every Drive call but the PUT, and on no sign-in call
    for (const entry of fake.state().log) expect(entry.bearer, `${entry.method} ${entry.path}`).toBe(!entry.path.startsWith('/upload/session/') && !['/o/oauth2/v2/auth', '/token', '/revoke'].includes(entry.path))
  })

  it('replace: checks the id first, then PATCHes it with {}; the same id gets a second revision', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    const first = await drive.upload(access, { remoteId: null, name: 'spec.md', parentId: root.id, mime: 'text/markdown', bytes: Buffer.from('one') })
    sent = []
    const second = await drive.upload(access, { remoteId: first.id, name: 'spec.md', parentId: root.id, mime: 'text/markdown', bytes: Buffer.from('two!') })
    expect(second.id).toBe(first.id)
    expect(second.link).toBe(first.link)
    expect(sent.map((s) => [s.method, s.url.replace(/session\/.*$/, 'session/…')])).toEqual([
      ['GET', `${fake.url}/drive/v3/files/${first.id}?fields=id%2Ctrashed%2CwebViewLink`],
      ['PATCH', `${fake.url}/upload/drive/v3/files/${first.id}?uploadType=resumable&fields=id%2CwebViewLink%2Cmd5Checksum`],
      ['PUT', `${fake.url}/upload/session/…`],
    ])
    expect(sent[1]!.body).toBe('{}')
    expect(sent[1]!.headers).toMatchObject({ 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'text/markdown', 'x-upload-content-length': '4' })
    expect(fake.state().files.map((f) => [f.id, f.size, f.revisions])).toEqual([[first.id, 4, 2]])
    expect(fake.bytes(first.id)?.toString()).toBe('two!')

    // a binned copy is uploaded as new
    fake.trash(first.id)
    const third = await drive.upload(access, { remoteId: first.id, name: 'spec.md', parentId: root.id, mime: 'text/markdown', bytes: Buffer.from('three') })
    expect(third.id).not.toBe(first.id)
    // the check says usable but the PATCH finds nothing: not_found
    fake.fail({ route: 'patch', count: 1, status: 404, error: 'notFound' })
    expect(await word(drive.upload(access, { remoteId: third.id, name: 'spec.md', parentId: root.id, mime: 'text/markdown', bytes: Buffer.from('x') }))).toBe('not_found')
    // a new file into a missing folder: parent_gone; into a binned one: made, in the bin
    expect(await word(drive.upload(access, { remoteId: null, name: 'b.md', parentId: 'no-such-id', mime: 'text/markdown', bytes: Buffer.from('x') }))).toBe('parent_gone')
    fake.trash(root.id)
    const inBin = await drive.upload(access, { remoteId: null, name: 'b.md', parentId: root.id, mime: 'text/markdown', bytes: Buffer.from('x') })
    expect(await drive.check(access, inBin.id)).toEqual({ usable: false, link: null })
  })

  it('a 404 on the bytes starts the session again once, then is busy', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    const upload = () => drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('a') })
    fake.fail({ route: 'put', count: 1, status: 404, error: 'notFound' })
    sent = []
    expect(await word(upload())).toBe('ok')
    expect(sent.map((s) => s.method)).toEqual(['POST', 'PUT', 'POST', 'PUT'])
    fake.fail({ route: 'put', count: 2, status: 404, error: 'notFound' })
    sent = []
    expect(await word(upload())).toBe('busy')
    expect(sent.map((s) => s.method)).toEqual(['POST', 'PUT', 'POST', 'PUT'])
  })

  it('the bytes’ answer: no id is refused; link and checksum come back raw for the caller to check', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    const upload = () => drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('a') })
    fake.fail({ route: 'put', count: 1, link: 'https://evil.example/x', md5: 'not-ours' })
    expect(await upload()).toMatchObject({ link: 'https://evil.example/x', md5: 'not-ours' })
    fake.fail({ route: 'put', count: 1, link: null, md5: null })
    expect(await upload()).toMatchObject({ link: null, md5: null })
    expect(await word(canned(200, JSON.stringify({ webViewLink: 'x' }), 'application/json', { location: 'http://127.0.0.1:9/upload/session/s' })
      .upload('a', { remoteId: null, name: 'a', parentId: 'p', mime: 'text/plain', bytes: Buffer.from('a') }))).toBe('refused')
  })
})

describe('an upload whose answer was lost (research-drive-api.md §2: the resumable session’s status)', () => {
  // the bytes' PUT reaches the stand-in, then `lose` decides what the caller sees instead of its answer
  async function lost(lose: (landed: Response) => Response | never, query: 'ask' | 'offline' = 'ask') {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    let puts = 0
    drive = googleDrive(testEndpoints(fake.url), async (input, init) => {
      if (init?.method !== 'PUT') return recording(input, init)
      puts += 1
      if (puts === 1) return lose(await recording(input, init))
      if (query === 'offline') throw new TypeError('fetch failed')
      return recording(input, init)
    })
    sent = []
    const bytes = Buffer.from('# spec\n')
    const call = drive.upload(access, { remoteId: null, name: 'spec.md', parentId: root.id, mime: 'text/markdown', bytes })
    return { call, bytes }
  }
  const timedOut = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }

  it('a PUT that landed and then timed out: the session is asked, with no Bearer and no bytes, and its file is the answer', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const { call, bytes } = await lost(timedOut)
    const result = await call
    const [file] = fake.state().files
    expect(fake.state().files).toHaveLength(1)
    expect(result).toEqual({ id: file!.id, link: `${fake.url}/file/d/${file!.id}/view`, md5: createHash('md5').update(bytes).digest('hex') })
    const [put, query] = sent.filter((s) => s.method === 'PUT')
    expect(query!.url).toBe(put!.url)
    expect(query!.headers).toEqual({ 'content-range': `bytes */${bytes.length}` })
    expect(query!.body).toBe('')
    expect(timeout.mock.calls.map((c) => c[0]).slice(-2)).toEqual([121_000, 15_000])
  })

  it('a 5xx or a 429 to the bytes: the session is asked too, and its file is the answer', async () => {
    for (const status of [500, 503, 429]) {
      const { call } = await lost(() => new Response(JSON.stringify({ error: { code: status, errors: [{ reason: 'backendError' }] } }), { status, headers: { 'content-type': 'application/json' } }))
      expect(await word(call), String(status)).toBe('ok')
      expect(fake.state().files).toHaveLength(1)
      expect(sent.filter((s) => s.method === 'PUT').map((s) => s.headers['content-range'] ?? 'bytes')).toEqual(['bytes', 'bytes */7'])
    }
    // the session holds nothing: the answer's own word
    expect(await word((await lost(() => new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } }), 'offline')).call)).toBe('busy')
  })

  it('a 200 or 201 answer that is not JSON, or has no id: the session is asked too', async () => {
    for (const landed of [
      (r: Response) => new Response('done', { status: r.status, headers: { 'content-type': 'text/plain' } }),
      () => new Response('{"webViewLink":"x"}', { status: 201, headers: { 'content-type': 'application/json' } }),
    ]) {
      const { call } = await lost(landed)
      expect(await word(call)).toBe('ok')
      expect(fake.state().files).toHaveLength(1)
    }
  })

  it('a session that can’t be asked, or holds nothing, fails as before', async () => {
    expect(await word((await lost(timedOut, 'offline')).call)).toBe('offline')
    expect(await word((await lost(() => new Response('done', { status: 200, headers: { 'content-type': 'text/plain' } }), 'offline')).call)).toBe('refused')
    // the bytes never arrived: the session answers 308, and nothing was made
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    let puts = 0
    drive = googleDrive(testEndpoints(fake.url), async (input, init) => {
      if (init?.method === 'PUT' && ++puts === 1) throw new TypeError('fetch failed')
      return recording(input, init)
    })
    sent = []
    expect(await word(drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('a') }))).toBe('offline')
    expect(sent.filter((s) => s.method === 'PUT').map((s) => s.headers['content-range'])).toEqual(['bytes */1'])
    expect(fake.state().files).toEqual([])
    // a caller that stopped the upload asks nothing more
    const stop = new AbortController()
    sent = []
    drive = googleDrive(testEndpoints(fake.url), async (input, init) => {
      if (init?.method === 'PUT') stop.abort()
      return recording(input, init)
    })
    expect(await word(drive.upload(access, { remoteId: null, name: 'b.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('b') }, stop.signal))).toBe('offline')
    expect(sent.filter((s) => s.method === 'PUT')).toHaveLength(1)
  })
})

describe('the bytes request’s time and the session question (R3)', () => {
  it('a 21 MB bytes request that takes 5 minutes passes (its limit grows with the size); the onBytes hook runs just before it', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    // a thousandth of the time: a limit of N seconds aborts after N milliseconds, and 5 minutes is 300 ms
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    const limits: number[] = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === 15_000 ? realTimeout(ms) : (limits.push(ms), realTimeout(ms / 1000))))
    const order: string[] = []
    drive = googleDrive(testEndpoints(fake.url), async (input, init) => {
      if (init?.method !== 'PUT') return fetch(input, init)
      order.push('bytes')
      await new Promise((resolve) => setTimeout(resolve, 300))
      return fetch(input, init)
    })
    const bytes = Buffer.alloc(21 * 1024 * 1024, 7)
    const result = await drive.upload(access, { remoteId: null, name: 'big.pdf', parentId: root.id, mime: 'application/pdf', bytes }, undefined, () => order.push('onBytes'))
    expect(fake.state().files).toEqual([expect.objectContaining({ id: result.id, size: bytes.length })])
    expect(limits).toEqual([120_000 + 672_000])
    expect(order).toEqual(['onBytes', 'bytes'])
  }, 30_000)

  it('an onBytes hook that throws sends no bytes', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    sent = []
    await expect(drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('a') }, undefined, () => { throw new Error('the day is used up') }))
      .rejects.toThrow('the day is used up')
    expect(sent.map((s) => s.method)).toEqual(['POST'])
  })

  it('a 308 to the session question is read as incomplete, not as a network error', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    const outcomes: string[] = []
    let puts = 0
    drive = googleDrive(testEndpoints(fake.url), async (input, init) => {
      if (init?.method === 'PUT' && ++puts === 1) throw new TypeError('fetch failed')
      if (init?.method !== 'PUT') return fetch(input, init)
      try {
        const res = await recording(input, init)
        outcomes.push(`${res.status} ${res.headers.get('range')}`)
        return res
      } catch (error) {
        outcomes.push(`threw ${(error as Error).message}`)
        throw error
      }
    })
    sent = []
    fake.fail({ route: 'put', count: 1, status: 308, range: 'bytes=0-0' })
    expect(await word(drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('ab') }))).toBe('offline')
    expect(sent.filter((s) => s.method === 'PUT').map((s) => [s.headers['content-range'], s.redirect])).toEqual([['bytes */2', 'manual']])
    expect(outcomes).toEqual(['308 bytes=0-0'])
    expect(fake.state().files).toEqual([])
  })
})

describe('the rules for every request (§6.2)', () => {
  it('a session address off the upload host is upload_host, and nothing is sent to it', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    const port = Number(new URL(fake.url).port)
    for (const location of ['https://evil.example/upload/session/x', `http://127.0.0.1:${port + 1}/upload/session/x`, `http://[::1]:${port}/upload/session/x`, 'not a url', null,
      `http://user:pw@127.0.0.1:${port}/upload/session/x`]) {
      fake.fail({ route: 'start', count: 1, location })
      sent = []
      expect(await word(drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('a') })), String(location)).toBe('upload_host')
      expect(sent.map((s) => s.method)).toEqual(['POST'])
    }
    // with Google's endpoints only https on www.googleapis.com passes
    const seen: string[] = []
    const google = googleDrive(GOOGLE_ENDPOINTS, async (input, init) => {
      seen.push(`${init?.method} ${String(input)}`)
      if (init?.method === 'PUT') return new Response(JSON.stringify({ id: 'f1' }), { status: 200, headers: { 'content-type': 'application/json' } })
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json', location: (globalThis as Record<string, unknown>).__location as string } })
    })
    const up = () => google.upload('a', { remoteId: null, name: 'a', parentId: 'p', mime: 'text/plain', bytes: Buffer.from('a') })
    for (const [location, expected] of [['https://www.googleapis.com/upload/drive/v3/files?upload_id=x', 'ok'], ['http://www.googleapis.com/upload/x', 'upload_host'],
      ['https://storage.googleapis.com/upload/x', 'upload_host'], ['https://www.googleapis.com:8443/upload/x', 'upload_host'],
      // a user name or password in the address: refused as upload_host, not tried and reported offline
      ['https://user:pw@www.googleapis.com/upload/x', 'upload_host'], ['https://user@www.googleapis.com/upload/x', 'upload_host'],
      ['https://:pw@www.googleapis.com/upload/x', 'upload_host']]) {
      ;(globalThis as Record<string, unknown>).__location = location
      expect(await word(up()), location).toBe(expected)
    }
    delete (globalThis as Record<string, unknown>).__location
    expect(seen.filter((s) => s.startsWith('PUT'))).toEqual(['PUT https://www.googleapis.com/upload/drive/v3/files?upload_id=x'])
  })

  it('a redirect is never followed: the request fails as offline', async () => {
    await fresh()
    const { access } = await signIn()
    fake.fail({ route: 'about', count: 1, status: 302, location: `${fake.url}/drive/v3/about` })
    expect(await word(drive.whoAmI(access))).toBe('offline')
    expect(sent.at(-1)!.redirect).toBe('error')
  })

  it('timeouts: 15 seconds, the bytes 120 seconds plus 1 per 32 KiB begun; a caller’s signal aborts too', async () => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    await drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('a') })
    expect(timeout.mock.calls.map((c) => c[0])).toEqual([15_000, 121_000])
    expect([0, 1, 32_768, 32_769, 25 * 1024 * 1024].map((size) => drive.sendLimitMs(size))).toEqual([120_000, 121_000, 121_000, 122_000, 920_000])
    const stop = new AbortController()
    stop.abort()
    expect(await word(drive.whoAmI(access, stop.signal))).toBe('offline')
  })

  it('answers are read as JSON only when they say so, and only up to 1 MiB', async () => {
    const ok = JSON.stringify({ user: { permissionId: 'p', emailAddress: 'owner@example.com' } })
    expect(await canned(200, ok).whoAmI('a')).toEqual({ id: 'p', email: 'owner@example.com' })
    expect(await canned(200, ok, 'application/json; charset=UTF-8').whoAmI('a')).toEqual({ id: 'p', email: 'owner@example.com' })
    expect(await word(canned(200, ok, 'text/plain').whoAmI('a'))).toBe('refused')
    expect(await word(canned(200, ok, 'text/html').whoAmI('a'))).toBe('refused')
    const big = JSON.stringify({ user: { permissionId: 'p', emailAddress: 'owner@example.com', pad: 'x'.repeat(1024 * 1024) } })
    expect(await word(canned(200, big).whoAmI('a'))).toBe('refused')
    expect(await word(canned(200, '{not json').whoAmI('a'))).toBe('refused')
  })

  it('an error’s key is `error` (a word, or Drive’s first reason), else `error_code`', async () => {
    expect(await word(canned(403, JSON.stringify({ error: { code: 403, errors: [{ reason: 'storageQuotaExceeded' }] } })).whoAmI('a'))).toBe('storage_full')
    expect(await word(canned(403, JSON.stringify({ error_code: 'rateLimitExceeded' })).whoAmI('a'))).toBe('busy')
    expect(await word(canned(403, JSON.stringify({ error: 'rateLimitExceeded' })).whoAmI('a'))).toBe('busy')
    expect(await word(canned(400, JSON.stringify({ error_code: 'invalid_grant' })).refresh(FAKE_CLIENT, 'r'))).toBe('invalid_grant')
    // a word in the body of an answer that is not JSON is not read
    expect(await word(canned(403, '{"error":"rateLimitExceeded"}', 'text/plain').whoAmI('a'))).toBe('refused')
  })

  it('no error or message carries Google’s words, a token or a secret', async () => {
    await fresh()
    const errors: unknown[] = []
    try { await drive.refresh({ id: FAKE_CLIENT.id, secret: 'wrong-secret' }, 'refresh-planted') } catch (error) { errors.push(error) }
    try { await drive.whoAmI('access-planted') } catch (error) { errors.push(error) }
    expect(errors).toHaveLength(2)
    for (const error of errors) {
      const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack}`
      for (const planted of ['wrong-secret', 'refresh-planted', 'access-planted', 'authError']) expect(text).not.toContain(planted)
    }
  })
})

describe('what the first tests left loose (the checkers’ surviving mutants)', () => {
  const json = (status: number, body: unknown, type = 'application/json') =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } })
  // a provider whose fetch answers by request, recording each method and URL
  function scripted(answer: (method: string, url: string) => Response, endpoints = testEndpoints('http://127.0.0.1:9')) {
    const asked: string[] = []
    const provider = googleDrive(endpoints, async (input, init) => {
      asked.push(`${init?.method} ${String(input)}`)
      return answer(init?.method ?? 'GET', String(input))
    })
    return { provider, asked }
  }

  it('linkOk refuses a user name or password, and a port, in any mode', () => {
    const google = googleDrive(GOOGLE_ENDPOINTS)
    for (const bad of ['https://user:pw@drive.google.com/x', 'https://:pw@drive.google.com/x', 'https://user@drive.google.com/x', 'https://drive.google.com:8443/x']) {
      expect(google.linkOk(bad), bad).toBe(false)
    }
    const test = googleDrive(testEndpoints('http://127.0.0.1:4555'))
    expect(test.linkOk('http://user@127.0.0.1:4555/file/d/x/view')).toBe(false)
    expect(test.linkOk('http://:pw@127.0.0.1:4555/file/d/x/view')).toBe(false)
  })

  it('clientIdOk anchors Google’s form at the start, and takes only text', () => {
    expect(googleDrive(GOOGLE_ENDPOINTS).clientIdOk('x123-abc.apps.googleusercontent.com')).toBe(false)
    expect(googleDrive(testEndpoints('http://127.0.0.1:4555')).clientIdOk(undefined as unknown as string)).toBe(false)
  })

  it('an id that is not a plain Drive id is never sent, nor taken from an answer', async () => {
    const { provider, asked } = scripted(() => json(200, { id: 'f1' }))
    for (const id of ['..', 'a.b', 'a/b', 'x'.repeat(201)]) {
      expect(await word(provider.check('a', id)), id).toBe('refused')
      expect(await word(provider.makeFolder('a', { name: 'n', parentId: id })), id).toBe('refused')
      expect(await word(provider.upload('a', { remoteId: null, name: 'n', parentId: id, mime: 'text/plain', bytes: Buffer.from('a') })), id).toBe('refused')
    }
    expect(asked).toEqual([])
    expect(await word(scripted(() => json(200, { id: '../x' })).provider.makeFolder('a', { name: 'n', parentId: null }))).toBe('refused')
    expect((await scripted(() => json(200, { id: 'x'.repeat(200) })).provider.makeFolder('a', { name: 'n', parentId: null })).id).toHaveLength(200)
  })

  it('a check without a trashed field is usable; a body that is an array is no answer', async () => {
    expect(await scripted(() => json(200, { id: 'f1' })).provider.check('a', 'f1')).toEqual({ usable: true, link: null })
    expect(await word(scripted(() => json(200, '[]')).provider.check('a', 'f1'))).toBe('refused')
  })

  it('JSON only by its exact type, and only valid UTF-8', async () => {
    const ok = { user: { permissionId: 'p', emailAddress: null } }
    for (const type of ['application/jsonx', 'text/json', 'application/problem+json']) {
      expect(await word(scripted(() => json(200, ok, type)).provider.whoAmI('a')), type).toBe('refused')
    }
    const bytes = Buffer.concat([Buffer.from('{"user":{"permissionId":"p'), Buffer.from([0xff]), Buffer.from('"}}')])
    expect(await word(googleDrive(testEndpoints('http://127.0.0.1:9'), async () => new Response(bytes, { status: 200, headers: { 'content-type': 'application/json' } })).whoAmI('a'))).toBe('refused')
  })

  it('busy and storage_full need a 403 with their reason; a 400 with the same reason is refused', async () => {
    for (const reason of ['rateLimitExceeded', 'userRateLimitExceeded', 'storageQuotaExceeded']) {
      expect(await word(scripted(() => json(400, { error: { code: 400, errors: [{ reason }] } })).provider.whoAmI('a')), reason).toBe('refused')
    }
  })

  it('the exchange: an access token missing, or a zero or negative lifetime, is refused', async () => {
    const args = { code: 'c', verifier: 'v', redirectUri: 'http://127.0.0.1:1' }
    const scope = 'https://www.googleapis.com/auth/drive.file'
    expect(await word(scripted(() => json(200, { refresh_token: 'r', expires_in: 3599, scope })).provider.completeSignIn(FAKE_CLIENT, args))).toBe('refused')
    for (const expires of [0, -5, '3599']) {
      expect(await word(scripted(() => json(200, { access_token: 'a', refresh_token: 'r', expires_in: expires, scope })).provider.completeSignIn(FAKE_CLIENT, args))).toBe('refused')
    }
    expect(await word(scripted(() => json(200, { expires_in: 3599 })).provider.refresh(FAKE_CLIENT, 'r'))).toBe('refused')
  })

  it('refresh with a client Google refuses is bad_client; revoke is true on exactly 200, or a 400 invalid_token', async () => {
    await fresh()
    const { refresh } = await signIn()
    expect(await word(drive.refresh({ id: FAKE_CLIENT.id, secret: 'wrong' }, refresh))).toBe('bad_client')
    expect(await scripted(() => new Response(null, { status: 204 })).provider.revoke('r')).toBe(false)
    expect(await scripted(() => json(401, { error: 'invalid_token' })).provider.revoke('r')).toBe(false)
    expect(await scripted(() => json(400, { error: 'invalid_token' })).provider.revoke('r')).toBe(true)
  })

  it('a folder with no parent that Drive answers 404 is refused, not parent_gone', async () => {
    expect(await word(scripted(() => json(404, { error: { code: 404, errors: [{ reason: 'notFound' }] } })).provider.makeFolder('a', { name: 'n', parentId: null }))).toBe('refused')
  })

  it('a 201 for the bytes is a finished upload; the session address is checked against the upload host, not the API’s', async () => {
    const endpoints = { auth: 'https://accounts.google.com', oauth: 'https://oauth2.googleapis.com', api: 'https://www.googleapis.com', upload: 'https://upload.googleapis.example' }
    const { provider, asked } = scripted((method) => (method === 'PUT'
      ? json(201, { id: 'f1', webViewLink: 'https://drive.google.com/file/d/f1/view' })
      : new Response('{}', { status: 200, headers: { 'content-type': 'application/json', location: 'https://upload.googleapis.example/session/s1' } })), endpoints)
    expect(await provider.upload('a', { remoteId: null, name: 'n', parentId: 'p1', mime: 'text/plain', bytes: Buffer.from('a') }))
      .toEqual({ id: 'f1', link: 'https://drive.google.com/file/d/f1/view', md5: null })
    expect(asked.filter((a) => a.startsWith('PUT'))).toEqual(['PUT https://upload.googleapis.example/session/s1'])
    // a status query that answers 201 carries the file too
    let puts = 0
    const lost = googleDrive(endpoints, async (_input, init) => {
      if (init?.method !== 'PUT') return new Response('{}', { status: 200, headers: { 'content-type': 'application/json', location: 'https://upload.googleapis.example/session/s2' } })
      if (++puts === 1) throw new TypeError('fetch failed')
      return json(201, { id: 'f2' })
    })
    expect(await lost.upload('a', { remoteId: null, name: 'n', parentId: 'p1', mime: 'text/plain', bytes: Buffer.from('a') })).toEqual({ id: 'f2', link: null, md5: null })
  })
})

describe('the outcomes of §6.5, by word', () => {
  const cases: Array<[string, { status: number; error?: string }, string]> = [
    ['429', { status: 429, error: 'rateLimitExceeded' }, 'busy'],
    ['403 userRateLimitExceeded', { status: 403, error: 'userRateLimitExceeded' }, 'busy'],
    ['403 rateLimitExceeded', { status: 403, error: 'rateLimitExceeded' }, 'busy'],
    ['500', { status: 500 }, 'busy'],
    ['502', { status: 502 }, 'busy'],
    ['503', { status: 503 }, 'busy'],
    ['504', { status: 504 }, 'busy'],
    ['401', { status: 401, error: 'authError' }, 'auth'],
    ['403 storageQuotaExceeded', { status: 403, error: 'storageQuotaExceeded' }, 'storage_full'],
    ['403 another reason', { status: 403, error: 'insufficientFilePermissions' }, 'refused'],
    ['400', { status: 400, error: 'badRequest' }, 'refused'],
    ['409', { status: 409, error: 'conflict' }, 'refused'],
    ['501', { status: 501 }, 'refused'],
  ]

  it.each(cases)('%s on any Drive request', async (_name, answer, expected) => {
    await fresh()
    const { access } = await signIn()
    const root = await drive.makeFolder(access, { name: 'Agent Inbox', parentId: null })
    for (const route of ['about', 'folder', 'get', 'start', 'put'] as const) {
      fake.fail({ route, count: 1, ...answer })
      const call = route === 'about' ? drive.whoAmI(access)
        : route === 'folder' ? drive.makeFolder(access, { name: 'p', parentId: root.id })
          : route === 'get' ? drive.check(access, root.id)
            : drive.upload(access, { remoteId: null, name: 'a.txt', parentId: root.id, mime: 'text/plain', bytes: Buffer.from('a') })
      expect(await word(call), route).toBe(expected)
    }
  })

  it('a fetch that throws, or an address nothing answers, is offline', async () => {
    const closed = await startFakeGoogle()
    await closed.close()
    expect(await word(googleDrive(testEndpoints(closed.url)).whoAmI('a'))).toBe('offline')
    expect(await word(googleDrive(testEndpoints(closed.url)).completeSignIn(FAKE_CLIENT, { code: 'c', verifier: 'v', redirectUri: 'http://127.0.0.1:1' }))).toBe('offline')
    expect(await word(googleDrive(GOOGLE_ENDPOINTS, async () => { throw new TypeError('fetch failed') }).check('a', 'f1'))).toBe('offline')
  })
})
