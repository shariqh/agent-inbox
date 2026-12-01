// The shared location's service: the sign-in, its sealed file, the access token, and the five routes
// the hub's own page uses to set it up. VIEWER PROCESS ONLY: nothing in the stdio MCP server's import
// graph may reach this module (test/prstate.test.ts).
//
// Agent Inbox copies files with fixed program code, using the person's own Google sign-in and the
// drive.file permission; no AI model chooses the files, the folder or the calls. The sign-in is a
// desktop app's: Connect makes the address the sitting Mac's browser opens (with a loopback redirect
// on a port that Mac chose), and finish takes the code it brought back. The PKCE verifier and the state
// live only in this process's memory; the person's own client secret and the refresh token are kept
// only sealed (src/shared-vault.ts); the access token lives only in memory. None of them, nor the code,
// ever leaves in an answer or a log line. src/shared-uploader.ts does the copying.
// Architecture notes: docs/architecture/remote-inbox.md.
import { timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { Hono } from 'hono'
import { isReservedProject } from '../public/reserved-projects.js'
import { chooseSharedProjects, clearSharedAccount, getSharedLocation, setSharedConnection, sharedCounts, sharedDayLeft, SHARED_DAY_BYTES, SHARED_DAY_FILES } from './store.js'
import { ProviderError, type SharedClient, type SharedProvider } from './shared-provider.js'
import { readSealedFile, removeSealedFile, SEALED_FILE, vaultKind, writeSealedFile, type SealedClient, type Vault } from './shared-vault.js'

export type SharedLocationState = 'unavailable' | 'unreadable' | 'disconnected' | 'waiting' | 'connected' | 'needs_reconnect'
export interface SharedStatus {
  available: boolean
  kind: 'google-drive'
  label: 'Google Drive'
  state: SharedLocationState
  /** this app has a built-in client */
  built_in: boolean
  /** the client of the sign-in on file */
  client: { kind: 'built_in' } | { kind: 'own'; id: string } | null
  account: { email: string | null } | null
  folder: string | null
  /** a sign-in waiting for the browser, until when */
  sign_in: { expires_at: string } | null
  problem: string | null
  projects: { all: boolean; names: string[] }
  counts: { shared: number; waiting: number; failed: number }
  failures: Array<{ reason: string; count: number }>
  today: { files: number; bytes: number; files_limit: number; bytes_limit: number }
  /** the job's pause for trouble with the account or the link: its word and when it ends */
  paused: { reason: string; until: string } | null
}
type Refusal = { ok: false; reason: string }
export interface SharedLocation {
  readonly provider: SharedProvider
  state(): SharedLocationState
  status(): SharedStatus
  /** `{ redirect_port }` plus `client_id` and `client_secret`, or `client: 'built_in'`: the address for the browser, and when the sign-in runs out */
  connect(body: unknown): Promise<{ ok: true; auth_url: string; expires_at: string } | Refusal>
  /** `{ state, code }` or `{ state, error }`: the status once the sign-in it belongs to has ended, else `stale` */
  finish(body: unknown): Promise<SharedStatus | Refusal>
  /** `problem: 'revoke_failed'` when a token was held that Google was not told about */
  disconnect(): Promise<{ ok: true; told_google: boolean; problem?: 'revoke_failed' } | Refusal>
  chooseProjects(body: unknown): { ok: true } | Refusal
  /** throws ProviderError */
  accessToken(): Promise<string>
  /** forget the cached token after a 401 */
  dropAccess(): void
  markNeedsReconnect(): void
  onChange(fn: () => void): void
  /** the job's pause, for the status (src/shared-uploader.ts); null when it is over */
  setPause(pause: { reason: string; until: number } | null): void
}
export type Schedule = (fn: () => void, ms: number) => { cancel(): void }

// how long a sign-in waits for the browser
const SIGN_IN_MS = 10 * 60_000
const SECRET = /^[\x21-\x7e]{1,200}$/
const STATE = /^[A-Za-z0-9_-]{1,128}$/
const CODE = /^[\x21-\x7e]{1,512}$/
const ERROR = /^[\x21-\x7e]{1,200}$/
const CONTROL = /[\u0000-\u001f\u007f]/
// the words a sign-in that ended keeps as its problem; any other is `refused`
const SIGN_IN_WORDS = new Set(['denied', 'expired', 'bad_client', 'blocked', 'no_lasting_signin', 'offline', 'busy'])
const BAD = { ok: false, reason: 'bad_request' } as const
const UNAVAILABLE = { ok: false, reason: 'unavailable' } as const
const unref: Schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return { cancel: () => clearTimeout(timer) }
}
const wordOf = (error: unknown): string => {
  const word = error instanceof ProviderError ? error.word : 'refused'
  return SIGN_IN_WORDS.has(word) ? word : 'refused'
}

/** The hub day of a time: its local date, `YYYY-MM-DD`. */
export function hubDay(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const isObject = (body: unknown): body is Record<string, unknown> => body !== null && typeof body === 'object' && !Array.isArray(body)
const keysAre = (body: Record<string, unknown>, keys: string[]): boolean => Object.keys(body).sort().join() === keys.join()
const shortText = (value: unknown): value is string => typeof value === 'string' && value.length <= 2000
// at most one client choice: the person's own from the fields, or the built-in one by name; neither is the sealed file's
function parseConnect(body: unknown): { redirect_port: number; client_id?: string; client_secret?: string; client?: 'built_in' } | null {
  if (!isObject(body)) return null
  const port = body.redirect_port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) return null
  if (keysAre(body, ['redirect_port'])) return { redirect_port: port }
  if (keysAre(body, ['client', 'redirect_port'])) return body.client === 'built_in' ? { redirect_port: port, client: 'built_in' } : null
  return keysAre(body, ['client_id', 'client_secret', 'redirect_port']) && shortText(body.client_id) && shortText(body.client_secret)
    ? { redirect_port: port, client_id: body.client_id, client_secret: body.client_secret } : null
}
function parseFinish(body: unknown): { state: string; code: string } | { state: string; error: string } | null {
  if (!isObject(body) || typeof body.state !== 'string' || !STATE.test(body.state)) return null
  if (keysAre(body, ['code', 'state'])) return typeof body.code === 'string' && CODE.test(body.code) ? { state: body.state, code: body.code } : null
  if (keysAre(body, ['error', 'state'])) return typeof body.error === 'string' && ERROR.test(body.error) ? { state: body.state, error: body.error } : null
  return null
}
// two states compared without the time telling how much of them matched
const sameState = (a: string, b: string): boolean => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
const iso = (ms: number): string => new Date(ms).toISOString()
function parseProjects(body: unknown): { all: boolean; names: string[] } | null {
  if (!isObject(body) || !keysAre(body, ['all', 'names']) || typeof body.all !== 'boolean' || !Array.isArray(body.names) || body.names.length > 200) return null
  const names = body.names as unknown[]
  const ok = names.every((n) => typeof n === 'string' && n.length >= 1 && n.length <= 200 && !CONTROL.test(n) && !isReservedProject(n))
  return ok ? { all: body.all, names: names as string[] } : null
}

// the client the sealed file names: the built-in one, or the person's own with its secret still sealed
type SavedClient = { kind: 'built_in' } | { kind: 'own'; id: string; sealedSecret: string }

export function createSharedLocation(o: {
  db: Database.Database; dir: string; vault: Vault | null; provider: SharedProvider; endpoints: 'google' | 'test'
  /** this app's built-in client (src/shared-vault.ts sharedSetup); null when it has none */
  builtIn?: SharedClient | null
  now?: () => number; schedule?: Schedule
}): SharedLocation {
  const { db, vault, provider } = o
  const builtIn = o.builtIn ?? null
  const now = o.now ?? Date.now
  const schedule = o.schedule ?? unref
  const file = join(o.dir, SEALED_FILE)
  const listeners: Array<() => void> = []
  const changed = () => { for (const fn of listeners) fn() }
  // a state the database does not hold: no vault here, or a sealed file or Keychain that can't be used
  let held: 'unavailable' | 'unreadable' | null = vault === null ? 'unavailable' : null
  let problem: string | null = null
  let saved: SavedClient | null = null
  let client: SharedClient | null = null
  let token: string | null = null
  let access: { token: string; until: number } | null = null
  let refreshing: Promise<string> | null = null
  // the sign-in waiting for the browser: memory only. `saved` is the client the sealed file gets once
  // the sign-in's tokens arrive, not before; `finishing` is set once its code is being exchanged.
  let pending: { state: string; verifier: string; redirectUri: string; expiresAt: number; client: SharedClient; saved: SavedClient
    before: 'unreadable' | null; timer: { cancel(): void } | null; finishing: boolean } | null = null
  let pause: { reason: string; until: number } | null = null
  // a sign-in's generation: a Disconnect or a new Connect ends the one in flight
  let generation = 0

  const sealedClient = (c: SavedClient): SealedClient => (c.kind === 'built_in' ? { kind: 'built_in' } : { kind: 'own', id: c.id, secret: c.sealedSecret })
  const save = (refreshToken: string | null) => writeSealedFile(file, {
    schema: 2, vault: vaultKind(vault!), endpoints: o.endpoints, client: sealedClient(saved!), refresh_token: refreshToken, saved_at: iso(now()),
  })
  // the client a saved one stands for: the built-in one when this app has it; throws when the vault can't open an own secret
  const openSaved = (c: SavedClient): SharedClient | null => (c.kind === 'built_in' ? builtIn : { id: c.id, secret: vault!.open(c.sealedSecret) })

  if (vault !== null) {
    const read = readSealedFile(file)
    const dbState = getSharedLocation(db).state
    if (read.ok && read.value.vault === vaultKind(vault) && read.value.endpoints === o.endpoints) {
      const c = read.value.client
      saved = c.kind === 'built_in' ? { kind: 'built_in' } : { kind: 'own', id: c.id, sealedSecret: c.secret }
      if (read.value.refresh_token === null) {
        if (dbState !== 'disconnected') clearSharedAccount(db)
      } else if (dbState === 'disconnected') {
        // a sign-in the database has forgotten: dropped from the file, not revoked
        save(null).catch(() => {})
      } else {
        try {
          if (!vault.available()) throw new Error('no keychain')
          token = vault.open(read.value.refresh_token)
          client = openSaved(saved)
        } catch {
          held = 'unreadable'
          saved = token = client = null
        }
        // a sign-in with a built-in client this build does not have: it can't refresh, so it asks to connect again
        if (token !== null && client === null && dbState === 'connected') setSharedConnection(db, { state: 'needs_reconnect' })
      }
    } else if (!read.ok && read.reason === 'missing') {
      if (dbState !== 'disconnected') clearSharedAccount(db)
    } else held = 'unreadable'
  }

  function endSignIn(g: number, word: string | null, received: string | null = null): void {
    if (received !== null) void provider.revoke(received)
    if (g !== generation || pending === null) return
    pending.timer?.cancel()
    held = pending.before
    pending = null
    problem = word
  }
  // a sign-in past its 10 minutes ends as expired, unless its code is already being exchanged
  const expireIfDue = () => {
    if (pending !== null && !pending.finishing && now() >= pending.expiresAt) endSignIn(generation, 'expired')
  }
  const state = (): SharedLocationState => {
    expireIfDue()
    return pending !== null ? 'waiting' : held ?? getSharedLocation(db).state
  }

  async function connect(body: unknown): Promise<{ ok: true; auth_url: string; expires_at: string } | Refusal> {
    const asked = parseConnect(body)
    if (asked === null) return BAD
    const current = state()
    if (current === 'unavailable') return UNAVAILABLE
    if (current === 'connected') return { ok: false, reason: 'connected' }
    problem = null
    const refuse = (reason: string): Refusal => {
      problem = reason
      return { ok: false, reason }
    }
    // the client: the one in the body, or the built-in one by name; else the one the sealed file names (an own
    // client, or the built-in one), and with none on file this app's built-in one
    let next: SharedClient
    let nextSaved: SavedClient
    if (asked.client === 'built_in') {
      if (builtIn === null) return refuse('no_client')
      if (!vault!.available()) return refuse('no_keychain')
      next = builtIn
      nextSaved = { kind: 'built_in' }
    } else if (asked.client_id !== undefined && asked.client_secret !== undefined) {
      if (!provider.clientIdOk(asked.client_id)) return refuse('bad_client_id')
      if (!SECRET.test(asked.client_secret)) return refuse('bad_client_secret')
      let sealedSecret: string
      try {
        if (!vault!.available()) return refuse('no_keychain')
        sealedSecret = vault!.seal(asked.client_secret)
      } catch {
        return refuse('no_keychain')
      }
      nextSaved = { kind: 'own', id: asked.client_id, sealedSecret }
      next = { id: asked.client_id, secret: asked.client_secret }
    } else if (saved?.kind === 'own') {
      try {
        if (!vault!.available()) return refuse('no_keychain')
        next = { id: saved.id, secret: vault!.open(saved.sealedSecret) }
      } catch {
        return refuse('no_keychain')
      }
      nextSaved = saved
    } else if (builtIn !== null) {
      if (!vault!.available()) return refuse('no_keychain')
      next = builtIn
      nextSaved = { kind: 'built_in' }
    } else return refuse('no_client')
    // a newer file is never written over: refused now, though the client is written only once its tokens arrive
    const onDisk = readSealedFile(file)
    if (!onDisk.ok && onDisk.reason === 'newer') return refuse('newer_file')
    // a new Connect replaces a sign-in that is waiting, and ends one whose code is being exchanged
    endSignIn(generation, null)
    const g = ++generation
    const redirectUri = `http://127.0.0.1:${asked.redirect_port}`
    const started = provider.startSignIn(next, { redirectUri })
    const expiresAt = now() + SIGN_IN_MS
    pending = { state: started.state, verifier: started.verifier, redirectUri, expiresAt, client: next, saved: nextSaved,
      before: held === 'unreadable' ? 'unreadable' : null, timer: null, finishing: false }
    pending.timer = schedule(() => {
      if (g === generation && pending !== null && !pending.finishing) endSignIn(g, 'expired')
    }, SIGN_IN_MS)
    return { ok: true, auth_url: started.url, expires_at: iso(expiresAt) }
  }

  async function finish(body: unknown): Promise<SharedStatus | Refusal> {
    const asked = parseFinish(body)
    if (asked === null) return BAD
    if (state() === 'unavailable') return UNAVAILABLE
    const c = pending
    // not the sign-in waiting now (replaced, ended, run out, or already brought back): nothing changes
    if (c === null || c.finishing || !sameState(c.state, asked.state)) return { ok: false, reason: 'stale' }
    const g = generation
    c.finishing = true
    c.timer?.cancel()
    if ('error' in asked) {
      endSignIn(g, asked.error === 'access_denied' ? 'denied' : 'refused')
      return status()
    }
    let tokens
    try {
      tokens = await provider.completeSignIn(c.client, { code: asked.code, verifier: c.verifier, redirectUri: c.redirectUri })
    } catch (error) {
      endSignIn(g, wordOf(error))
      return status()
    }
    const received = tokens.refreshToken
    if (g !== generation) {
      endSignIn(g, null, received)
      return status()
    }
    let who
    try {
      who = await provider.whoAmI(tokens.accessToken)
    } catch (error) {
      endSignIn(g, wordOf(error), received)
      return status()
    }
    const stored = getSharedLocation(db).account_id
    if (stored !== null && stored !== who.id) {
      endSignIn(g, 'other_account', received)
      return status()
    }
    // the sign-in's client goes into the sealed file only now, with its tokens
    const before = saved
    saved = c.saved
    try {
      await save(vault!.seal(received))
    } catch (error) {
      saved = before
      endSignIn(g, (error as Error).message === 'newer_file' ? 'newer_file' : 'no_keychain', received)
      return status()
    }
    if (g !== generation) {
      await save(null).catch(() => {})
      endSignIn(g, null, received)
      return status()
    }
    setSharedConnection(db, { state: 'connected', account_id: who.id, account_email: who.email })
    token = received
    client = c.client
    access = { token: tokens.accessToken, until: now() + tokens.expiresInS * 1000 }
    pending = null
    held = null
    problem = null
    changed()
    return status()
  }

  async function disconnect(): Promise<{ ok: true; told_google: boolean; problem?: 'revoke_failed' } | Refusal> {
    if (state() === 'unavailable') return UNAVAILABLE
    if (pending !== null) {
      // the Cancel of a sign-in that is waiting for the browser, or for its code's exchange
      endSignIn(generation, null)
      generation++
      return { ok: true, told_google: false }
    }
    generation++
    const had = token
    const unreadable = held === 'unreadable'
    token = null
    access = null
    refreshing = null
    // the job stops first: the change aborts its requests in flight, then Google is told
    clearSharedAccount(db)
    changed()
    const told = had !== null && (await provider.revoke(had))
    if (unreadable) {
      // a token that can't be read can't be revoked: nothing of it stays on disk (a newer file is left alone)
      if (await removeSealedFile(file).catch(() => false)) {
        held = null
        saved = client = null
      }
    } else if (saved !== null) await save(null).catch(() => {})
    problem = unreadable || (had !== null && !told) ? 'revoke_failed' : null
    return problem === null ? { ok: true, told_google: told } : { ok: true, told_google: told, problem: 'revoke_failed' }
  }

  function markNeedsReconnect(): void {
    access = null
    if (getSharedLocation(db).state !== 'connected') return
    setSharedConnection(db, { state: 'needs_reconnect' })
    changed()
  }

  function status(): SharedStatus {
    const s = getSharedLocation(db)
    const current = state()
    const counts = sharedCounts(db)
    // what the stored day has used, while it is the day the counts are taken against
    const left = sharedDayLeft(db, hubDay(now()))
    return {
      available: current !== 'unavailable', kind: provider.kind, label: provider.label, state: current, built_in: builtIn !== null,
      client: saved === null || current === 'unreadable' ? null : saved.kind === 'built_in' ? { kind: 'built_in' } : { kind: 'own', id: saved.id },
      account: s.account_id !== null ? { email: s.account_email } : null,
      folder: s.root_link,
      sign_in: pending !== null ? { expires_at: iso(pending.expiresAt) } : null,
      problem,
      projects: { all: s.projects_all, names: s.projects },
      counts: { shared: counts.shared, waiting: counts.waiting, failed: counts.failed },
      failures: counts.failures,
      today: { files: SHARED_DAY_FILES - left.files, bytes: SHARED_DAY_BYTES - left.bytes, files_limit: SHARED_DAY_FILES, bytes_limit: SHARED_DAY_BYTES },
      paused: pause !== null && pause.until > now() ? { reason: pause.reason, until: iso(pause.until) } : null,
    }
  }

  return {
    provider,
    state,
    status,
    connect,
    finish,
    disconnect,
    markNeedsReconnect,
    chooseProjects(body) {
      const chosen = parseProjects(body)
      if (chosen === null) return BAD
      if (state() === 'unavailable') return UNAVAILABLE
      chooseSharedProjects(db, chosen)
      changed()
      return { ok: true }
    },
    async accessToken() {
      if (access !== null && access.until - 60_000 > now()) return access.token
      const signedIn = client
      const refreshToken = token
      if (state() !== 'connected' || signedIn === null || refreshToken === null) throw new ProviderError('auth')
      refreshing ??= (async () => {
        try {
          const fresh = await provider.refresh(signedIn, refreshToken)
          access = { token: fresh.accessToken, until: now() + fresh.expiresInS * 1000 }
          return fresh.accessToken
        } catch (error) {
          // a dead token, or a client deleted or with a new secret: the person must Connect again
          if (error instanceof ProviderError && (error.word === 'invalid_grant' || error.word === 'bad_client')) {
            markNeedsReconnect()
            if (error.word === 'bad_client') problem = 'bad_client'
          }
          throw error
        } finally {
          refreshing = null
        }
      })()
      return refreshing
    },
    dropAccess() {
      access = null
    },
    onChange(fn) {
      listeners.push(fn)
    },
    setPause(p) {
      pause = p
    },
  }
}

/** What the status route answers on a viewer built with no shared location. */
const UNAVAILABLE_STATUS: SharedStatus = Object.freeze({
  available: false, kind: 'google-drive', label: 'Google Drive', state: 'unavailable', built_in: false, client: null, account: null, folder: null,
  sign_in: null, problem: null, projects: { all: false, names: [] }, counts: { shared: 0, waiting: 0, failed: 0 }, failures: [],
  today: { files: 0, bytes: 0, files_limit: SHARED_DAY_FILES, bytes_limit: SHARED_DAY_BYTES }, paused: null,
}) as SharedStatus

/** The header the app's own window sends the gate secret in. */
const GATE_HEADER = 'x-agent-inbox-shared'

/**
 * The status and its four POSTs (connect, finish, disconnect, projects). On the loopback app each first requires the gate secret main handed
 * the viewer, in the X-Agent-Inbox-Shared header, so a local program that can forge Host and Origin
 * still cannot drive the sign-in: absent or wrong, 403 `forbidden` and nothing else; a viewer with no
 * gate secret answers 403 always. On the remote entry's app (`'paired'`) a request arrives only past
 * the remote gate, which authenticated a paired Mac: that pairing is the key, and no header is asked
 * (the owner's decision, 2026-11-30). A body that is not `application/json`, not a
 * JSON object, or of the wrong shape is 400 `bad_request`; any other refusal is 200 `{ ok: false, reason }`.
 * Without a shared location every route answers `unavailable`.
 */
export function sharedLocationRoutes(app: Hono, shared: SharedLocation | undefined, gate: string | null | 'paired'): void {
  const expected = gate === null || gate === 'paired' ? null : Buffer.from(gate)
  const allowed = (given: string | undefined): boolean => {
    if (gate === 'paired') return true
    if (expected === null || given === undefined) return false
    const bytes = Buffer.from(given)
    return bytes.length === expected.length && timingSafeEqual(bytes, expected)
  }
  const FORBIDDEN = { ok: false, reason: 'forbidden' } as const
  app.get('/api/shared-location', (c) => {
    c.header('Cache-Control', 'no-store')
    if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
    return c.json(shared?.status() ?? UNAVAILABLE_STATUS)
  })
  const post = (path: string, act: (body: unknown) => Promise<object> | object) =>
    app.post(path, async (c) => {
      if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
      const json = /^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')
      const body: unknown = json ? await c.req.json().catch(() => undefined) : undefined
      const answer = await act(body)
      return c.json(answer, (answer as { reason?: unknown }).reason === 'bad_request' ? 400 : 200)
    })
  post('/api/shared-location/connect', (body) => (shared ? shared.connect(body) : parseConnect(body) ? UNAVAILABLE : BAD))
  post('/api/shared-location/finish', (body) => (shared ? shared.finish(body) : parseFinish(body) ? UNAVAILABLE : BAD))
  post('/api/shared-location/disconnect', (body) => {
    if (!isObject(body) || !keysAre(body, [])) return BAD
    return shared ? shared.disconnect() : UNAVAILABLE
  })
  post('/api/shared-location/projects', (body) => (shared ? shared.chooseProjects(body) : parseProjects(body) ? UNAVAILABLE : BAD))
}
