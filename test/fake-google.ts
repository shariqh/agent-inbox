// test/fake-google.ts: a stand-in for Google's sign-in and Drive, on 127.0.0.1, for the shared
// location's tests and proof rig. It answers on Google's own paths, with Google's status codes and
// error shapes (OAuth: { error: "<word>" }; Drive: { error: { code, message, errors: [{ reason }] } }),
// so src/shared-google.ts runs unchanged against it through AGENT_INBOX_SHARED_TEST.
//
// Deliberately NOT named *.test.ts: it is imported, never collected. test/fake-google-cli.ts starts
// one by hand. Its own hooks live under /_ (state, failure rules, approving a sign-in); the viewer
// never calls them.
//
// The sign-in is Google's for a desktop app: GET /o/oauth2/v2/auth records a well-formed request and
// answers a small page; /_approve and /_deny then play the browser, sending one GET to the request's
// loopback redirect_uri with a code (or error=access_denied) and its state; the token endpoint's
// authorization_code grant checks the code (one use, 10 minutes), the redirect, the client and its
// secret, and the verifier against the recorded challenge.
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** The person's own client, as the stand-in knows it. */
export const FAKE_CLIENT = Object.freeze({ id: '123-fake.apps.googleusercontent.com', secret: 'fake-secret' })
/** The made-up built-in client that AGENT_INBOX_SHARED_TEST_BUILT_IN=1 gives an unpackaged app (src/shared-vault.ts). */
export const FAKE_BUILT_IN = Object.freeze({ id: '1234567890-agentinbox.apps.googleusercontent.com', secret: 'test-built-in-secret' })
const CLIENTS = new Map<string, string>([[FAKE_CLIENT.id, FAKE_CLIENT.secret], [FAKE_BUILT_IN.id, FAKE_BUILT_IN.secret]])
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const FOLDER = 'application/vnd.google-apps.folder'
const CODE_LIFE_MS = 10 * 60_000
const LOOPBACK_REDIRECT = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/

/** Which request a failure rule catches. */
export type FakeRoute = 'auth' | 'token' | 'revoke' | 'about' | 'folder' | 'get' | 'start' | 'patch' | 'put'
/** The next `count` requests to `route` answer `status` with `error` (or, without a status, are served with these fields replaced; null drops one). */
export interface FailRule {
  route: FakeRoute
  count: number
  status?: number
  error?: string
  location?: string | null
  /** a Range header on the answer (a session's 308) */
  range?: string
  link?: string | null
  md5?: string | null
  /** the token endpoint's code exchange: its refresh token dropped (null), or its scope replaced */
  refresh_token?: null
  scope?: string
}

interface FakeFile {
  id: string
  name: string
  mimeType: string
  parents: string[]
  trashed: boolean
  size: number
  md5: string | null
  sha256: string | null
  revisions: number
  bytes: Buffer | null
}
// a recorded sign-in request, and a code it was approved with
interface Authorization { clientId: string; redirectUri: string; state: string; challenge: string; status: 'pending' | 'approved' | 'denied' | 'expired' }
interface Code { auth: Authorization; at: number; status: 'issued' | 'used' | 'expired' }
// `done` is the file a finished session made, which a status query answers with
interface Session { fileId: string | null; name: string; parents: string[]; mime: string; length: number; done?: string }
export interface FakeState {
  folders: Array<{ id: string; name: string; parents: string[]; trashed: boolean }>
  files: Array<{ id: string; name: string; parents: string[]; trashed: boolean; mimeType: string; size: number; md5: string | null; sha256: string | null; revisions: number }>
  refresh_tokens: number
  /** method and path of each request, and whether it carried an Authorization header (never its value) */
  log: Array<{ method: string; path: string; bearer: boolean }>
  /** each sign-in request's query parameters, as received */
  authorizations: Array<Record<string, string>>
  /** each code exchange's form field names, as received */
  exchanges: string[][]
  /** each code exchange's PKCE verifier, as received, so a test can look for it where it must not be */
  verifiers: string[]
}
export interface FakeGoogle {
  url: string
  state(): FakeState
  fail(rule: FailRule): void
  /**
   * Plays the browser for a recorded sign-in (by state, else the newest pending one): a new code, then
   * one GET to `<redirect_uri>/?code=…&state=…`, no redirect followed, its outcome ignored. Answers the
   * address it asked, or null when no sign-in was pending.
   */
  approve(state?: string): Promise<string | null>
  /** as approve, with `?error=access_denied&state=…` */
  deny(state?: string): Promise<string | null>
  /** pending sign-ins and codes not yet exchanged run out */
  expire(): void
  revokeAll(): void
  trash(id: string): void
  account(a: { id: string | null; email: string | null }): void
  /** the bytes a file holds now */
  bytes(id: string): Buffer | null
  close(): Promise<void>
}

export async function startFakeGoogle({ port = 0 }: { port?: number } = {}): Promise<FakeGoogle> {
  let url = ''
  let auths: Authorization[] = []
  let authLog: Array<Record<string, string>> = []
  let exchanges: string[][] = []
  let verifiers: string[] = []
  let codes = new Map<string, Code>()
  // each refresh token, and the client it was issued to
  let refreshTokens = new Map<string, string>()
  let accessTokens = new Map<string, string>()
  let files = new Map<string, FakeFile>()
  let sessions = new Map<string, Session>()
  let rules: FailRule[] = []
  let log: FakeState['log'] = []
  let who: { id: string | null; email: string | null } = { id: 'perm-owner', email: 'owner@example.com' }
  const token = (prefix: string) => `${prefix}-${randomBytes(12).toString('hex')}`

  const api = {
    fail: (rule: FailRule) => { rules.push({ ...rule }) },
    approve: (state?: string) => playBrowser(state, 'approved'),
    deny: (state?: string) => playBrowser(state, 'denied'),
    expire: () => {
      for (const a of auths) if (a.status === 'pending') a.status = 'expired'
      for (const c of codes.values()) if (c.status === 'issued') c.status = 'expired'
    },
    revokeAll: () => { refreshTokens = new Map(); accessTokens = new Map() },
    // binning a folder bins what is in it: `trashedNow` reads a file as binned when it or a folder above it is
    trash: (id: string) => { const f = files.get(id); if (f) f.trashed = true },
    account: (a: { id: string | null; email: string | null }) => { who = { ...a } },
    reset: () => {
      auths = []; authLog = []; exchanges = []; verifiers = []; codes = new Map(); refreshTokens = new Map(); accessTokens = new Map(); files = new Map(); sessions = new Map()
      rules = []; log = []; who = { id: 'perm-owner', email: 'owner@example.com' }
    },
  }
  async function playBrowser(state: string | undefined, status: 'approved' | 'denied'): Promise<string | null> {
    const auth = state === undefined ? auths.filter((a) => a.status === 'pending').at(-1) : auths.find((a) => a.state === state && a.status === 'pending')
    if (!auth) return null
    auth.status = status
    const query = new URLSearchParams()
    if (status === 'approved') {
      const code = token('code')
      codes.set(code, { auth, at: Date.now(), status: 'issued' })
      query.set('code', code)
    } else query.set('error', 'access_denied')
    query.set('state', auth.state)
    const address = `${auth.redirectUri}/?${query}`
    await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(5_000) }).then((res) => res.body?.cancel()).catch(() => {})
    return address
  }
  function trashedNow(f: FakeFile, seen = new Set<string>()): boolean {
    if (f.trashed) return true
    seen.add(f.id)
    return f.parents.some((p) => { const parent = files.get(p); return parent !== undefined && !seen.has(p) && trashedNow(parent, seen) })
  }
  function state(): FakeState {
    const all = [...files.values()]
    return {
      folders: all.filter((f) => f.mimeType === FOLDER).map((f) => ({ id: f.id, name: f.name, parents: f.parents, trashed: trashedNow(f) })),
      files: all.filter((f) => f.mimeType !== FOLDER).map(({ bytes: _bytes, ...f }) => ({ ...f, trashed: trashedNow(files.get(f.id)!) })),
      refresh_tokens: refreshTokens.size,
      log: log.map((entry) => ({ ...entry })),
      authorizations: authLog.map((entry) => ({ ...entry })),
      exchanges: exchanges.map((keys) => [...keys]),
      verifiers: [...verifiers],
    }
  }
  /** the first rule for this route, used up by one request */
  function takeRule(route: FakeRoute): FailRule | null {
    const rule = rules.find((r) => r.route === route && r.count > 0)
    if (!rule) return null
    rule.count -= 1
    rules = rules.filter((r) => r.count > 0)
    return rule
  }

  function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=UTF-8', ...headers })
    res.end(JSON.stringify(body))
  }
  const oauthError = (res: ServerResponse, status: number, error: string) => send(res, status, { error, error_description: 'fake' })
  const driveError = (res: ServerResponse, status: number, reason: string) =>
    send(res, status, { error: { code: status, message: 'fake', errors: [{ reason, message: 'fake' }] } })
  const usable = (id: string | undefined) => { const f = id ? files.get(id) : undefined; return f && !trashedNow(f) ? f : null }
  // a create under a binned parent is made, in the bin (as the research says Drive does); a missing parent is 404
  const exists = (id: string | undefined) => (id ? files.get(id) ?? null : null)
  const folderLink = (id: string) => `${url}/drive/folders/${id}`
  const fileLink = (id: string) => `${url}/file/d/${id}/view`

  async function readBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks)
  }
  const form = (body: Buffer) => new URLSearchParams(body.toString('utf8'))
  function json(body: Buffer): Record<string, unknown> | null {
    try {
      const value = JSON.parse(body.toString('utf8')) as unknown
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  const bearerOk = (req: IncomingMessage) => {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')
    return match !== null && accessTokens.has(match[1]!)
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const target = new URL(req.url ?? '/', 'http://fake')
    const path = target.pathname
    const method = req.method ?? 'GET'
    const body = await readBody(req)
    if (path.startsWith('/_')) return hook(method, path, body, res)
    log.push({ method, path, bearer: req.headers.authorization !== undefined })

    const route = routeOf(method, path)
    if (!route) return send(res, 404, { error: 'no_route' })
    const rule = takeRule(route)
    const oauth = route === 'token' || route === 'revoke'
    if (rule?.status !== undefined) {
      const headers: Record<string, string> = typeof rule.location === 'string' ? { location: rule.location } : {}
      if (rule.range !== undefined) headers.range = rule.range
      if (oauth) return send(res, rule.status, { error: rule.error ?? 'fake_error' }, headers)
      return send(res, rule.status, { error: { code: rule.status, message: 'fake', errors: [{ reason: rule.error ?? 'fake' }] } }, headers)
    }

    if (route === 'auth') {
      const query = Object.fromEntries(target.searchParams)
      authLog.push(query)
      const problem = authProblem(target.searchParams)
      if (problem !== null) return page(res, 400, `Bad sign-in request: ${problem}`)
      auths.push({ clientId: query.client_id!, redirectUri: query.redirect_uri!, state: query.state!, challenge: query.code_challenge!, status: 'pending' })
      return page(res, 200, 'Sign in to the stand-in for Google, then Allow.')
    }
    if (route === 'token') {
      const f = form(body)
      const clientId = f.get('client_id') ?? ''
      if (!CLIENTS.has(clientId) || f.get('client_secret') !== CLIENTS.get(clientId)) return oauthError(res, 401, 'invalid_client')
      const grant = f.get('grant_type')
      if (grant === 'refresh_token') {
        const refresh = f.get('refresh_token') ?? ''
        if (refreshTokens.get(refresh) !== clientId) return oauthError(res, 400, 'invalid_grant')
        const access = token('access')
        accessTokens.set(access, refresh)
        return send(res, 200, { access_token: access, expires_in: 3599, scope: SCOPE, token_type: 'Bearer' })
      }
      if (grant !== 'authorization_code') return oauthError(res, 400, 'unsupported_grant_type')
      exchanges.push([...f.keys()].sort())
      verifiers.push(f.get('code_verifier') ?? '')
      const code = codes.get(f.get('code') ?? '')
      if (!code || code.status !== 'issued' || Date.now() - code.at > CODE_LIFE_MS) return oauthError(res, 400, 'invalid_grant')
      // one use, whatever the outcome
      code.status = 'used'
      const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url')
      if (code.auth.clientId !== clientId || code.auth.redirectUri !== f.get('redirect_uri') || code.auth.challenge !== challenge) return oauthError(res, 400, 'invalid_grant')
      const refresh = token('refresh')
      const access = token('access')
      refreshTokens.set(refresh, clientId)
      accessTokens.set(access, refresh)
      const answer: Record<string, unknown> = { access_token: access, expires_in: 3599, refresh_token: refresh, scope: SCOPE, token_type: 'Bearer' }
      if (rule?.refresh_token === null) delete answer.refresh_token
      if (rule?.scope !== undefined) answer.scope = rule.scope
      return send(res, 200, answer)
    }
    if (route === 'revoke') {
      const refresh = form(body).get('token') ?? ''
      if (!refreshTokens.delete(refresh)) return oauthError(res, 400, 'invalid_token')
      for (const [access, owner] of accessTokens) if (owner === refresh) accessTokens.delete(access)
      return send(res, 200, {})
    }

    if (!bearerOk(req) && route !== 'put') return driveError(res, 401, 'authError')
    if (route === 'about') {
      const user: Record<string, string> = {}
      if (who.email !== null) user.emailAddress = who.email
      if (who.id !== null) user.permissionId = who.id
      return send(res, 200, { user })
    }
    if (route === 'get') {
      const f = files.get(path.split('/').pop() ?? '')
      if (!f) return driveError(res, 404, 'notFound')
      const answer: Record<string, unknown> = { id: f.id, trashed: trashedNow(f), webViewLink: f.mimeType === FOLDER ? folderLink(f.id) : fileLink(f.id) }
      if (rule?.link !== undefined) answer.webViewLink = rule.link ?? undefined
      return send(res, 200, answer)
    }
    if (route === 'folder') {
      const meta = json(body)
      const parents = Array.isArray(meta?.parents) ? (meta.parents as string[]) : []
      if (meta?.mimeType !== FOLDER || typeof meta.name !== 'string') return driveError(res, 400, 'badRequest')
      if (parents.some((p) => !exists(p))) return driveError(res, 404, 'notFound')
      const id = token('folder')
      files.set(id, { id, name: meta.name, mimeType: FOLDER, parents, trashed: false, size: 0, md5: null, sha256: null, revisions: 0, bytes: null })
      return send(res, 200, { id, webViewLink: folderLink(id) })
    }
    if (route === 'start' || route === 'patch') {
      const meta = json(body)
      const mime = req.headers['x-upload-content-type']
      const length = Number(req.headers['x-upload-content-length'])
      if (!meta || typeof mime !== 'string' || !Number.isSafeInteger(length) || target.searchParams.get('uploadType') !== 'resumable') {
        return driveError(res, 400, 'badRequest')
      }
      let session: Session
      if (route === 'start') {
        const parents = Array.isArray(meta.parents) ? (meta.parents as string[]) : []
        if (typeof meta.name !== 'string' || parents.length !== 1 || !exists(parents[0])) return driveError(res, 404, 'notFound')
        session = { fileId: null, name: meta.name, parents, mime, length }
      } else {
        const f = usable(path.split('/').pop())
        if (!f) return driveError(res, 404, 'notFound')
        session = { fileId: f.id, name: f.name, parents: f.parents, mime, length }
      }
      const sid = token('session')
      sessions.set(sid, session)
      const location = rule && rule.location !== undefined ? rule.location : `${url}/upload/session/${sid}`
      return send(res, 200, {}, location === null ? {} : { location })
    }
    // route === 'put'
    const sid = path.split('/').pop() ?? ''
    const session = sessions.get(sid)
    if (!session) return driveError(res, 404, 'notFound')
    // a status query (an empty PUT with `Content-Range: bytes */<size>`): the file when the bytes
    // arrived, else 308 with no Range (nothing received)
    if (body.length === 0 && req.headers['content-range'] === `bytes */${session.length}`) {
      const made = session.done === undefined ? undefined : files.get(session.done)
      if (!made) {
        res.writeHead(308)
        return res.end()
      }
      return send(res, 200, { id: made.id, webViewLink: fileLink(made.id), md5Checksum: made.md5 })
    }
    if (session.done !== undefined) return driveError(res, 404, 'notFound')
    if (body.length !== session.length || Number(req.headers['content-length']) !== session.length) return driveError(res, 400, 'badContent')
    const md5 = createHash('md5').update(body).digest('hex')
    const sha256 = createHash('sha256').update(body).digest('hex')
    const previous = session.fileId ? files.get(session.fileId) : undefined
    const id = previous?.id ?? token('file')
    const file: FakeFile = {
      id, name: session.name, parents: session.parents, trashed: false, mimeType: session.mime, size: body.length, md5, sha256,
      revisions: (previous?.revisions ?? 0) + 1, bytes: body,
    }
    files.set(id, file)
    session.done = id
    const answer: Record<string, unknown> = { id, webViewLink: fileLink(id), md5Checksum: md5 }
    if (rule?.link !== undefined) answer.webViewLink = rule.link ?? undefined
    if (rule?.md5 !== undefined) answer.md5Checksum = rule.md5 ?? undefined
    return send(res, 200, answer)
  }

  function routeOf(method: string, path: string): FakeRoute | null {
    if (method === 'GET' && path === '/o/oauth2/v2/auth') return 'auth'
    if (method === 'POST' && path === '/token') return 'token'
    if (method === 'POST' && path === '/revoke') return 'revoke'
    if (method === 'GET' && path === '/drive/v3/about') return 'about'
    if (method === 'POST' && path === '/drive/v3/files') return 'folder'
    if (method === 'GET' && /^\/drive\/v3\/files\/[^/]+$/.test(path)) return 'get'
    if (method === 'POST' && path === '/upload/drive/v3/files') return 'start'
    if (method === 'PATCH' && /^\/upload\/drive\/v3\/files\/[^/]+$/.test(path)) return 'patch'
    if (method === 'PUT' && /^\/upload\/session\/[^/]+$/.test(path)) return 'put'
    return null
  }

  // a sign-in request's first fault, by parameter name; null when it is well formed
  function authProblem(q: URLSearchParams): string | null {
    const once = (name: string) => q.getAll(name).length === 1
    const checks: Array<[string, (v: string) => boolean]> = [
      ['client_id', (v) => CLIENTS.has(v)],
      ['redirect_uri', (v) => { const m = LOOPBACK_REDIRECT.exec(v); return m !== null && Number(m[1]) <= 65535 }],
      ['response_type', (v) => v === 'code'],
      ['scope', (v) => v === SCOPE],
      ['code_challenge', (v) => BASE64URL_43.test(v)],
      ['code_challenge_method', (v) => v === 'S256'],
      ['state', (v) => v !== ''],
      ['access_type', (v) => v === 'offline'],
      ['prompt', (v) => v === 'consent'],
    ]
    for (const [name, ok] of checks) if (!once(name) || !ok(q.get(name)!)) return name
    return null
  }
  function page(res: ServerResponse, status: number, words: string) {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Stand-in for Google</title><p>${words}</p>`)
  }

  function hook(method: string, path: string, body: Buffer, res: ServerResponse) {
    if (method === 'GET' && path === '/_state') return send(res, 200, state())
    if (method !== 'POST') return send(res, 404, { error: 'no_route' })
    const value = json(body) ?? {}
    const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : '')
    if (path === '/_fail') api.fail(value as unknown as FailRule)
    else if (path === '/_approve') return api.approve(text('state') || undefined).then((to) => send(res, 200, { ok: to !== null }))
    else if (path === '/_deny') return api.deny(text('state') || undefined).then((to) => send(res, 200, { ok: to !== null }))
    else if (path === '/_expire') api.expire()
    else if (path === '/_revoke-all') api.revokeAll()
    else if (path === '/_trash') api.trash(text('id'))
    else if (path === '/_account') api.account({ id: (value.id as string | null) ?? null, email: (value.email as string | null) ?? null })
    else if (path === '/_reset') api.reset()
    else return send(res, 404, { error: 'no_route' })
    return send(res, 200, { ok: true })
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) send(res, 500, { error: 'fake_crashed' }) })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url,
    state,
    fail: api.fail,
    approve: api.approve,
    deny: api.deny,
    expire: api.expire,
    revokeAll: api.revokeAll,
    trash: api.trash,
    account: api.account,
    bytes: (id: string) => files.get(id)?.bytes ?? null,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

/**
 * A loopback listener the tests own, standing in for the sitting Mac's one-shot listener: its port is
 * the `redirect_port` a test sends Connect, so the stand-in's redirect lands on a port no other program
 * holds. It answers every request 204 and keeps each request's query.
 */
export async function startCatcher(): Promise<{ port: number; caught: URLSearchParams[]; close(): Promise<void> }> {
  const caught: URLSearchParams[] = []
  const server = createServer((req, res) => {
    caught.push(new URL(req.url ?? '/', 'http://catcher').searchParams)
    res.writeHead(204)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    caught,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

/**
 * A hub test's whole sign-in, playing the page, the sitting Mac and the browser: Connect with `body`
 * and `port` as the redirect port, the browser's request to the sign-in page, the stand-in's Allow (or
 * Deny), then finish with what came back. Answers what finish answered.
 */
export async function signInThrough(
  fake: FakeGoogle, shared: { connect(body: unknown): Promise<unknown>; finish(body: unknown): Promise<unknown> }, port: number,
  body: Record<string, unknown> = { client_id: FAKE_CLIENT.id, client_secret: FAKE_CLIENT.secret }, how: 'approve' | 'deny' = 'approve',
): Promise<unknown> {
  const started = await shared.connect({ redirect_port: port, ...body }) as { ok: boolean; auth_url?: string; reason?: string }
  if (!started.ok || started.auth_url === undefined) throw new Error(`Connect refused: ${started.reason}`)
  const page = await fetch(started.auth_url)
  await page.body?.cancel()
  if (page.status !== 200) throw new Error(`the stand-in refused the sign-in request (${page.status})`)
  const back = await fake[how](new URL(started.auth_url).searchParams.get('state')!)
  return shared.finish(Object.fromEntries(new URL(back!).searchParams))
}
