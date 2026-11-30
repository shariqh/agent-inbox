// test/fake-google.ts: a stand-in for Google's sign-in and Drive, on 127.0.0.1, for the shared
// location's tests and proof rig. It answers on Google's own paths, with Google's status codes and
// error shapes (OAuth: { error: "<word>" }; Drive: { error: { code, message, errors: [{ reason }] } }),
// so src/shared-google.ts runs unchanged against it through AGENT_INBOX_SHARED_TEST.
//
// Deliberately NOT named *.test.ts: it is imported, never collected. test/fake-google-cli.ts starts
// one by hand. Its own hooks live under /_ (state, failure rules, approving a code); the viewer never
// calls them.
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export const FAKE_CLIENT = Object.freeze({ id: '123-fake.apps.googleusercontent.com', secret: 'fake-secret' })
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const FOLDER = 'application/vnd.google-apps.folder'

/** Which request a failure rule catches. */
export type FakeRoute = 'device' | 'token' | 'revoke' | 'about' | 'folder' | 'get' | 'start' | 'patch' | 'put'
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
interface Device { code: string; userCode: string; status: 'pending' | 'approved' | 'denied' | 'expired' | 'used' }
// `done` is the file a finished session made, which a status query answers with
interface Session { fileId: string | null; name: string; parents: string[]; mime: string; length: number; done?: string }
export interface FakeState {
  folders: Array<{ id: string; name: string; parents: string[]; trashed: boolean }>
  files: Array<{ id: string; name: string; parents: string[]; trashed: boolean; mimeType: string; size: number; md5: string | null; sha256: string | null; revisions: number }>
  refresh_tokens: number
  /** method and path of each request, and whether it carried an Authorization header (never its value) */
  log: Array<{ method: string; path: string; bearer: boolean }>
}
export interface FakeGoogle {
  url: string
  state(): FakeState
  fail(rule: FailRule): void
  approve(userCode: string): void
  deny(userCode: string): void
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
  let devices = new Map<string, Device>()
  let refreshTokens = new Set<string>()
  let accessTokens = new Map<string, string>()
  let files = new Map<string, FakeFile>()
  let sessions = new Map<string, Session>()
  let rules: FailRule[] = []
  let log: FakeState['log'] = []
  let who: { id: string | null; email: string | null } = { id: 'perm-owner', email: 'owner@example.com' }
  const token = (prefix: string) => `${prefix}-${randomBytes(12).toString('hex')}`

  const api = {
    fail: (rule: FailRule) => { rules.push({ ...rule }) },
    approve: (userCode: string) => setDevice(userCode, 'approved'),
    deny: (userCode: string) => setDevice(userCode, 'denied'),
    expire: () => { for (const d of devices.values()) if (d.status === 'pending') d.status = 'expired' },
    revokeAll: () => { refreshTokens = new Set(); accessTokens = new Map() },
    // binning a folder bins what is in it: `trashedNow` reads a file as binned when it or a folder above it is
    trash: (id: string) => { const f = files.get(id); if (f) f.trashed = true },
    account: (a: { id: string | null; email: string | null }) => { who = { ...a } },
    reset: () => {
      devices = new Map(); refreshTokens = new Set(); accessTokens = new Map(); files = new Map(); sessions = new Map()
      rules = []; log = []; who = { id: 'perm-owner', email: 'owner@example.com' }
    },
  }
  function setDevice(userCode: string, status: Device['status']) {
    for (const d of devices.values()) if (d.userCode === userCode && d.status === 'pending') d.status = status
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
    const oauth = route === 'device' || route === 'token' || route === 'revoke'
    if (rule?.status !== undefined) {
      const headers: Record<string, string> = typeof rule.location === 'string' ? { location: rule.location } : {}
      if (rule.range !== undefined) headers.range = rule.range
      if (oauth) return send(res, rule.status, { error: rule.error ?? 'fake_error' }, headers)
      return send(res, rule.status, { error: { code: rule.status, message: 'fake', errors: [{ reason: rule.error ?? 'fake' }] } }, headers)
    }

    if (route === 'device') {
      const f = form(body)
      if (f.get('client_id') !== FAKE_CLIENT.id) return oauthError(res, 401, 'invalid_client')
      if (f.get('scope') !== SCOPE) return oauthError(res, 400, 'invalid_scope')
      const device: Device = { code: token('device'), userCode: randomBytes(4).toString('hex').toUpperCase(), status: 'pending' }
      devices.set(device.code, device)
      return send(res, 200, { device_code: device.code, user_code: device.userCode, verification_url: `${url}/device`, expires_in: 1800, interval: 5 })
    }
    if (route === 'token') {
      const f = form(body)
      if (f.get('client_id') !== FAKE_CLIENT.id || f.get('client_secret') !== FAKE_CLIENT.secret) return oauthError(res, 401, 'invalid_client')
      const grant = f.get('grant_type')
      if (grant === 'refresh_token') {
        const refresh = f.get('refresh_token') ?? ''
        if (!refreshTokens.has(refresh)) return oauthError(res, 400, 'invalid_grant')
        const access = token('access')
        accessTokens.set(access, refresh)
        return send(res, 200, { access_token: access, expires_in: 3599, scope: SCOPE, token_type: 'Bearer' })
      }
      if (grant !== 'urn:ietf:params:oauth:grant-type:device_code') return oauthError(res, 400, 'unsupported_grant_type')
      const device = devices.get(f.get('device_code') ?? '')
      if (!device || device.status === 'used') return oauthError(res, 400, 'invalid_grant')
      if (device.status === 'pending') return oauthError(res, 428, 'authorization_pending')
      if (device.status === 'denied') return oauthError(res, 403, 'access_denied')
      if (device.status === 'expired') return oauthError(res, 400, 'expired_token')
      device.status = 'used'
      const refresh = token('refresh')
      const access = token('access')
      refreshTokens.add(refresh)
      accessTokens.set(access, refresh)
      return send(res, 200, { access_token: access, expires_in: 3599, refresh_token: refresh, scope: SCOPE, token_type: 'Bearer' })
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
    if (method === 'POST' && path === '/device/code') return 'device'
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

  function hook(method: string, path: string, body: Buffer, res: ServerResponse) {
    if (method === 'GET' && path === '/_state') return send(res, 200, state())
    if (method !== 'POST') return send(res, 404, { error: 'no_route' })
    const value = json(body) ?? {}
    const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : '')
    if (path === '/_fail') api.fail(value as unknown as FailRule)
    else if (path === '/_approve') api.approve(text('user_code'))
    else if (path === '/_deny') api.deny(text('user_code'))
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
