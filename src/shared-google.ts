// Google Drive as the shared location's provider: the sign-in of a desktop app (the system browser,
// a loopback redirect and PKCE), and the few Drive calls that make folders and copy files into them. VIEWER PROCESS ONLY: nothing in the stdio MCP server's
// import graph may reach this module (test/prstate.test.ts).
//
// Fixed program code with the person's own sign-in and the drive.file permission only: no other
// scope, no permissions call, nothing deleted or trashed, plain fetch. Every request: no redirect
// followed, a timeout, an answer read only as JSON and only up to 1 MiB, a Bearer only to the API
// and upload hosts, and errors reduced to a ProviderError word (never Google's text). The test switch
// (AGENT_INBOX_SHARED_TEST) points all four endpoints at the loopback stand-in, test/fake-google.ts.
// Architecture notes: docs/architecture/remote-inbox.md.
import { createHash, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { ProviderError, type ProviderWord, type SharedProvider, type SharedUpload } from './shared-provider.js'

/** `auth` is where the browser signs in; `oauth` takes the code, the refresh and the revoke. */
export interface GoogleEndpoints { auth: string; oauth: string; api: string; upload: string }

// The sign-in address is Google's for installed apps:
// https://developers.google.com/identity/protocols/oauth2/native-app (read 2026-12-01)
export const GOOGLE_ENDPOINTS: Readonly<GoogleEndpoints> = Object.freeze({
  auth: 'https://accounts.google.com',
  oauth: 'https://oauth2.googleapis.com',
  api: 'https://www.googleapis.com',
  upload: 'https://www.googleapis.com',
})

/** The test switch's endpoints: all four are its loopback origin. */
export function testEndpoints(origin: string): GoogleEndpoints {
  return { auth: origin, oauth: origin, api: origin, upload: origin }
}

const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const AUTH_PATH = '/o/oauth2/v2/auth'
const FOLDER = 'application/vnd.google-apps.folder'
const TIMEOUT_MS = 15_000
// the bytes request: 120 s, plus 1 s for each 32 KiB begun (a 25 MB file gets about 15 minutes)
const sendLimitMs = (size: number): number => 120_000 + Math.ceil(size / 32_768) * 1000
const BODY_MAX = 1024 * 1024
// a Drive id, before it goes into a path
const DRIVE_ID = /^[A-Za-z0-9_-]{1,200}$/
/**
 * Google's client ID form: the one rule for it, kept in electron/shared-vault.cjs so the sitting Mac's
 * sign-in listener checks the address by it too (the hand-over checks the built-in client by it).
 */
export const GOOGLE_CLIENT_ID = (createRequire(import.meta.url)('../electron/shared-vault.cjs') as { GOOGLE_CLIENT_ID: RegExp }).GOOGLE_CLIENT_ID
const TEST_CLIENT_ID = /^[A-Za-z0-9._-]{1,200}$/
const LINK_HOSTS = new Set(['drive.google.com', 'docs.google.com'])
const BUSY_REASONS = new Set(['userRateLimitExceeded', 'rateLimitExceeded'])
const BUSY_STATUS = new Set([429, 500, 502, 503, 504])
// the answers that have their own word, by "<status> <error>"; a code that is spent, too old, or whose
// verifier or redirect does not match is invalid_grant, one word with no detail kept
const EXCHANGE_WORDS: Record<string, ProviderWord> = {
  '401 invalid_client': 'bad_client', '400 invalid_grant': 'expired', '400 admin_policy_enforced': 'blocked', '403 org_internal': 'blocked',
}
const REFRESH_WORDS: Record<string, ProviderWord> = { '400 invalid_grant': 'invalid_grant', '401 invalid_client': 'bad_client' }

type Json = Record<string, unknown>
interface Answer { status: number; body: Json | null; location: string | null }
type Uploaded = Awaited<ReturnType<SharedProvider['upload']>>

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const seconds = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)
const urlOf = (url: unknown): URL | null => {
  if (typeof url !== 'string') return null
  try {
    return new URL(url)
  } catch {
    return null
  }
}
// 32 random bytes as base64url: 43 characters, a PKCE verifier's shortest length
const random43 = (): string => randomBytes(32).toString('base64url')

/** The body as a JSON object: only when the answer says it is JSON, and at most BODY_MAX bytes. */
async function readJson(res: Response): Promise<Json | null> {
  if (!res.body) return null
  if (!/^application\/json\s*(;|$)/i.test(res.headers.get('content-type') ?? '')) {
    await res.body.cancel().catch(() => {})
    return null
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > BODY_MAX) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as unknown
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
  } catch {
    return null
  }
}

/** An error's key: OAuth's `error` word, or Drive's first reason, else `error_code`. */
function errorKey(body: Json | null): string | null {
  const error = body?.error
  if (typeof error === 'string') return error
  if (error !== null && typeof error === 'object') {
    const first = (error as { errors?: unknown }).errors
    const reason = Array.isArray(first) ? (first[0] as { reason?: unknown } | undefined)?.reason : undefined
    if (typeof reason === 'string') return reason
  }
  return typeof body?.error_code === 'string' ? body.error_code : null
}

/** §6.5's word for an answer no request gave its own meaning. */
function failure(a: Answer): ProviderWord {
  const key = errorKey(a.body)
  if (a.status === 401) return 'auth'
  if (BUSY_STATUS.has(a.status) || (a.status === 403 && key !== null && BUSY_REASONS.has(key))) return 'busy'
  if (a.status === 403 && key === 'storageQuotaExceeded') return 'storage_full'
  return 'refused'
}

const refusal = (a: Answer, words: Record<string, ProviderWord> = {}): ProviderError =>
  new ProviderError(words[`${a.status} ${errorKey(a.body)}`] ?? failure(a))

export function googleDrive(endpoints: GoogleEndpoints, fetchImpl: typeof fetch = fetch): SharedProvider {
  const apiOrigin = new URL(endpoints.api).origin
  const uploadOrigin = new URL(endpoints.upload).origin
  // only the test switch's endpoints are plain http (a loopback origin)
  const test = new URL(endpoints.api).protocol === 'http:'

  async function send(url: string, init: { method: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; timeoutMs?: number; manual?: boolean },
    signal?: AbortSignal): Promise<Answer> {
    const timeout = AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS)
    try {
      const res = await fetchImpl(url, {
        method: init.method, headers: init.headers, body: init.body, redirect: init.manual ? 'manual' : 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      })
      return { status: res.status, location: res.headers.get('location'), body: await readJson(res) }
    } catch {
      throw new ProviderError('offline')
    }
  }
  // the sign-in host: a form, never a Bearer
  const oauth = (path: string, form: Record<string, string>, signal?: AbortSignal) =>
    send(`${endpoints.oauth}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }, signal)
  // the API and upload hosts: the Bearer goes only here
  const drive = (base: 'api' | 'upload', method: string, path: string, query: Record<string, string>, access: string, signal?: AbortSignal, json?: { body: unknown; headers?: Record<string, string> }) =>
    send(`${endpoints[base]}${path}?${new URLSearchParams(query)}`, {
      method,
      headers: { authorization: `Bearer ${access}`, ...(json ? { 'content-type': 'application/json; charset=UTF-8', ...json.headers } : {}) },
      ...(json ? { body: JSON.stringify(json.body) } : {}),
    }, signal)

  function linkOk(url: string): boolean {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      return false
    }
    if (u.username !== '' || u.password !== '') return false
    if (test) return u.origin === apiOrigin
    return u.protocol === 'https:' && u.port === '' && LINK_HOSTS.has(u.hostname)
  }
  const link = (value: unknown): string | null => (typeof value === 'string' && linkOk(value) ? value : null)
  const driveId = (value: unknown): string => {
    if (typeof value !== 'string' || !DRIVE_ID.test(value)) throw new ProviderError('refused')
    return value
  }

  async function revoke(refreshToken: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const a = await oauth('/revoke', { token: refreshToken }, signal)
      // a 400 invalid_token: the token was already dead, so nothing is left to revoke
      return a.status === 200 || (a.status === 400 && errorKey(a.body) === 'invalid_token')
    } catch {
      return false
    }
  }

  async function check(access: string, id: string, signal?: AbortSignal) {
    const a = await drive('api', 'GET', `/drive/v3/files/${driveId(id)}`, { fields: 'id,trashed,webViewLink' }, access, signal)
    if (a.status === 404) return { usable: false, link: null }
    if (a.status !== 200 || !a.body) throw refusal(a)
    const usable = a.body.trashed !== true
    return { usable, link: usable ? link(a.body.webViewLink) : null }
  }

  /** Requests 8 and 9: a resumable session, new or replacing; answers its address. */
  async function startSession(access: string, u: SharedUpload, replaceId: string | null, signal?: AbortSignal): Promise<string> {
    const headers = { 'x-upload-content-type': u.mime, 'x-upload-content-length': String(u.bytes.length) }
    const query = { uploadType: 'resumable', fields: 'id,webViewLink,md5Checksum' }
    const a = replaceId === null
      ? await drive('upload', 'POST', '/upload/drive/v3/files', query, access, signal, { body: { name: u.name, parents: [u.parentId] }, headers })
      : await drive('upload', 'PATCH', `/upload/drive/v3/files/${replaceId}`, query, access, signal, { body: {}, headers })
    if (a.status === 404) throw new ProviderError(replaceId === null ? 'parent_gone' : 'not_found')
    if (a.status !== 200) throw refusal(a)
    const at = urlOf(a.location)
    if (at === null || at.username !== '' || at.password !== '' || at.origin !== uploadOrigin) throw new ProviderError('upload_host')
    return a.location!
  }

  // a finished upload's answer: the file, when it carries an id
  const fileOf = (a: Answer): Uploaded | null => {
    const id = a.body?.id
    return typeof id === 'string' && DRIVE_ID.test(id) ? { id, link: text(a.body?.webViewLink), md5: text(a.body?.md5Checksum) } : null
  }
  /**
   * After the bytes' answer was unclear (it timed out, was a 5xx or a 429, was not JSON or had no id), what the session
   * holds: an empty PUT with `Content-Range: bytes *\/<size>`, Google's status query for a resumable
   * session. Its 200 or 201 carries the file, so a retry does not make a second one; null when it
   * can't be asked or the upload is incomplete. Sent with `redirect: 'manual'`, so the 308 that says
   * "incomplete" is read as such, not as a network error; no resume is built on it.
   */
  async function sessionFile(session: string, size: number, signal?: AbortSignal): Promise<Uploaded | null> {
    try {
      const a = await send(session, { method: 'PUT', headers: { 'content-range': `bytes */${size}` }, body: '', manual: true }, signal)
      return a.status === 200 || a.status === 201 ? fileOf(a) : null
    } catch {
      return null
    }
  }

  return {
    kind: 'google-drive',
    label: 'Google Drive',
    clientIdOk: (id) => typeof id === 'string' && (test ? TEST_CLIENT_ID : GOOGLE_CLIENT_ID).test(id),
    linkOk,

    startSignIn(client, { redirectUri }) {
      const state = random43()
      const verifier = random43()
      const query = new URLSearchParams({
        client_id: client.id, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        state, access_type: 'offline', prompt: 'consent',
      })
      return { url: `${endpoints.auth}${AUTH_PATH}?${query}`, state, verifier }
    },

    async completeSignIn(client, { code, verifier, redirectUri }, signal) {
      const a = await oauth('/token', {
        grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: client.id, client_secret: client.secret,
      }, signal)
      if (a.status !== 200) throw refusal(a, EXCHANGE_WORDS)
      const accessToken = text(a.body?.access_token)
      const expiresInS = seconds(a.body?.expires_in)
      if (accessToken === null || expiresInS === null) throw new ProviderError('refused')
      const refreshToken = text(a.body?.refresh_token)
      const scopes = typeof a.body?.scope === 'string' ? a.body.scope.split(' ') : []
      if (refreshToken === null || !scopes.includes(SCOPE)) {
        // a lasting token that is not kept is not left live at Google either
        if (refreshToken !== null) await revoke(refreshToken, signal)
        throw new ProviderError('no_lasting_signin')
      }
      return { refreshToken, accessToken, expiresInS }
    },

    async refresh(client, refreshToken, signal) {
      const a = await oauth('/token', { client_id: client.id, client_secret: client.secret, refresh_token: refreshToken, grant_type: 'refresh_token' }, signal)
      if (a.status !== 200) throw refusal(a, REFRESH_WORDS)
      const accessToken = text(a.body?.access_token)
      const expiresInS = seconds(a.body?.expires_in)
      if (accessToken === null || expiresInS === null) throw new ProviderError('refused')
      return { accessToken, expiresInS }
    },

    revoke,

    async whoAmI(access, signal) {
      const a = await drive('api', 'GET', '/drive/v3/about', { fields: 'user(emailAddress,permissionId)' }, access, signal)
      if (a.status !== 200) throw refusal(a)
      const user = a.body?.user as Json | undefined
      const id = text(user?.permissionId)
      if (id === null) throw new ProviderError('refused')
      return { id, email: text(user?.emailAddress) }
    },

    check,

    async makeFolder(access, f, signal) {
      const body = { name: f.name, mimeType: FOLDER, ...(f.parentId === null ? {} : { parents: [driveId(f.parentId)] }) }
      const a = await drive('api', 'POST', '/drive/v3/files', { fields: 'id,webViewLink' }, access, signal, { body })
      if (a.status === 404 && f.parentId !== null) throw new ProviderError('parent_gone')
      if (a.status !== 200) throw refusal(a)
      return { id: driveId(a.body?.id), link: link(a.body?.webViewLink) }
    },

    sendLimitMs,

    async upload(access, u, signal, onBytes) {
      driveId(u.parentId)
      const replaceId = u.remoteId !== null && (await check(access, u.remoteId, signal)).usable ? u.remoteId : null
      for (let attempt = 0; ; attempt++) {
        const session = await startSession(access, u, replaceId, signal)
        onBytes?.()
        // the bytes go to the session address alone: no Bearer
        let a: Answer
        try {
          a = await send(session, {
            method: 'PUT', headers: { 'content-type': u.mime, 'content-length': String(u.bytes.length) }, body: new Uint8Array(u.bytes), timeoutMs: sendLimitMs(u.bytes.length),
          }, signal)
        } catch (error) {
          const held = signal?.aborted ? null : await sessionFile(session, u.bytes.length, signal)
          if (held !== null) return held
          throw error
        }
        if (a.status === 200 || a.status === 201) {
          const file = fileOf(a) ?? (await sessionFile(session, u.bytes.length, signal))
          if (file !== null) return file
          throw new ProviderError('refused')
        }
        // a 5xx or a 429 may come after the bytes landed: the session is asked before giving up
        if (a.status >= 500 || a.status === 429) {
          const file = await sessionFile(session, u.bytes.length, signal)
          if (file !== null) return file
        }
        if (a.status !== 404) throw refusal(a)
        if (attempt > 0) throw new ProviderError('busy')
      }
    },
  }
}
