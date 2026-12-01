// The shared location's service: the sign-in, its sealed file, the access token, and the four routes
// the hub's own page uses to set it up. VIEWER PROCESS ONLY: nothing in the stdio MCP server's import
// graph may reach this module (test/prstate.test.ts).
//
// Agent Inbox copies files with fixed program code, using the person's own Google sign-in and the
// drive.file permission; no AI model chooses the files, the folder or the calls. The client secret
// and the refresh token are kept only sealed (src/shared-vault.ts); the access token and the device
// code live only in memory and never leave in an answer. src/shared-uploader.ts does the copying.
// Architecture notes: docs/architecture/remote-inbox.md.
import { timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { Hono } from 'hono'
import { isReservedProject } from '../public/reserved-projects.js'
import { chooseSharedProjects, clearSharedAccount, getSharedLocation, setSharedConnection, sharedCounts, sharedDayLeft, SHARED_DAY_BYTES, SHARED_DAY_FILES } from './store.js'
import { ProviderError, type SharedClient, type SharedProvider } from './shared-provider.js'
import { readSealedFile, removeSealedFile, SEALED_FILE, vaultKind, writeSealedFile, type Vault } from './shared-vault.js'

export type SharedLocationState = 'unavailable' | 'unreadable' | 'disconnected' | 'waiting' | 'connected' | 'needs_reconnect'
export interface SharedStatus {
  available: boolean
  kind: 'google-drive'
  label: 'Google Drive'
  state: SharedLocationState
  client: { id: string } | null
  account: { email: string | null } | null
  folder: string | null
  code: { user_code: string; address: string; expires_at: string } | null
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
  connect(body: unknown): Promise<{ ok: true; state: 'waiting' } | Refusal>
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

const POLL_MAX_MS = 60_000
const SECRET = /^[\x21-\x7e]{1,200}$/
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
function parseConnect(body: unknown): { client_id: string; client_secret: string } | Record<string, never> | null {
  if (!isObject(body)) return null
  if (keysAre(body, [])) return {}
  return keysAre(body, ['client_id', 'client_secret']) && shortText(body.client_id) && shortText(body.client_secret)
    ? { client_id: body.client_id, client_secret: body.client_secret } : null
}
function parseProjects(body: unknown): { all: boolean; names: string[] } | null {
  if (!isObject(body) || !keysAre(body, ['all', 'names']) || typeof body.all !== 'boolean' || !Array.isArray(body.names) || body.names.length > 200) return null
  const names = body.names as unknown[]
  const ok = names.every((n) => typeof n === 'string' && n.length >= 1 && n.length <= 200 && !CONTROL.test(n) && !isReservedProject(n))
  return ok ? { all: body.all, names: names as string[] } : null
}

export function createSharedLocation(o: {
  db: Database.Database; dir: string; vault: Vault | null; provider: SharedProvider; endpoints: 'google' | 'test'
  now?: () => number; schedule?: Schedule
}): SharedLocation {
  const { db, vault, provider } = o
  const now = o.now ?? Date.now
  const schedule = o.schedule ?? unref
  const file = join(o.dir, SEALED_FILE)
  const listeners: Array<() => void> = []
  const changed = () => { for (const fn of listeners) fn() }
  // a state the database does not hold: no vault here, or a sealed file or Keychain that can't be used
  let held: 'unavailable' | 'unreadable' | null = vault === null ? 'unavailable' : null
  let problem: string | null = null
  let saved: { id: string; sealedSecret: string } | null = null
  let client: SharedClient | null = null
  let token: string | null = null
  let access: { token: string; until: number } | null = null
  let refreshing: Promise<string> | null = null
  // `saved` is the client the sealed file gets once the sign-in's tokens arrive, not before
  let code: { deviceCode: string; userCode: string; address: string; expiresAt: number; intervalMs: number; client: SharedClient
    saved: { id: string; sealedSecret: string }; before: 'unreadable' | null; timer: { cancel(): void } | null } | null = null
  let starting = false
  let pause: { reason: string; until: number } | null = null
  // a sign-in's generation: a Disconnect or a new Connect ends the one in flight
  let generation = 0

  const save = (refreshToken: string | null) => writeSealedFile(file, {
    schema: 1, vault: vaultKind(vault!), endpoints: o.endpoints, client_id: saved!.id, client_secret: saved!.sealedSecret,
    refresh_token: refreshToken, saved_at: new Date(now()).toISOString(),
  })

  if (vault !== null) {
    const read = readSealedFile(file)
    const dbState = getSharedLocation(db).state
    if (read.ok && read.value.vault === vaultKind(vault) && read.value.endpoints === o.endpoints) {
      saved = { id: read.value.client_id, sealedSecret: read.value.client_secret }
      if (read.value.refresh_token === null) {
        if (dbState !== 'disconnected') clearSharedAccount(db)
      } else if (dbState === 'disconnected') {
        // a sign-in the database has forgotten: dropped from the file, not revoked
        save(null).catch(() => {})
      } else {
        try {
          if (!vault.available()) throw new Error('no keychain')
          token = vault.open(read.value.refresh_token)
          client = { id: saved.id, secret: vault.open(saved.sealedSecret) }
        } catch {
          held = 'unreadable'
          saved = token = client = null
        }
      }
    } else if (!read.ok && read.reason === 'missing') {
      if (dbState !== 'disconnected') clearSharedAccount(db)
    } else held = 'unreadable'
  }

  const state = (): SharedLocationState => (code !== null ? 'waiting' : held ?? getSharedLocation(db).state)

  function endSignIn(g: number, word: string | null, received: string | null = null): void {
    if (received !== null) void provider.revoke(received)
    if (g !== generation || code === null) return
    code.timer?.cancel()
    held = code.before
    code = null
    problem = word
  }

  async function pollOnce(g: number): Promise<void> {
    const c = code
    if (c === null || g !== generation) return
    if (now() >= c.expiresAt) return endSignIn(g, 'expired')
    let answer
    try {
      answer = await provider.pollSignIn(c.client, c.deviceCode)
    } catch (error) {
      // a network error or a busy answer (5xx, 429): the sign-in keeps waiting; the code's own expiry ends it
      if (error instanceof ProviderError && (error.word === 'offline' || error.word === 'busy')) {
        c.intervalMs = Math.min(c.intervalMs * 2, POLL_MAX_MS)
        return nextPoll(g)
      }
      return endSignIn(g, wordOf(error))
    }
    if (!answer.done) {
      if (answer.slowDown) c.intervalMs += 5_000
      return nextPoll(g)
    }
    const received = answer.refreshToken
    if (g !== generation) return endSignIn(g, null, received)
    let who
    try {
      who = await provider.whoAmI(answer.accessToken)
    } catch (error) {
      return endSignIn(g, wordOf(error), received)
    }
    const stored = getSharedLocation(db).account_id
    if (stored !== null && stored !== who.id) return endSignIn(g, 'other_account', received)
    // the sign-in's client goes into the sealed file only now, with its tokens
    const before = saved
    saved = c.saved
    try {
      await save(vault!.seal(received))
    } catch (error) {
      saved = before
      return endSignIn(g, (error as Error).message === 'newer_file' ? 'newer_file' : 'no_keychain', received)
    }
    if (g !== generation) {
      await save(null).catch(() => {})
      return endSignIn(g, null, received)
    }
    setSharedConnection(db, { state: 'connected', account_id: who.id, account_email: who.email })
    token = received
    client = c.client
    access = { token: answer.accessToken, until: now() + answer.expiresInS * 1000 }
    code = null
    held = null
    problem = null
    changed()
  }
  const nextPoll = (g: number) => {
    if (code !== null && g === generation) code.timer = schedule(() => void pollOnce(g), Math.min(code.intervalMs, POLL_MAX_MS))
  }

  async function connect(body: unknown): Promise<{ ok: true; state: 'waiting' } | Refusal> {
    const asked = parseConnect(body)
    if (asked === null) return BAD
    const current = state()
    if (current === 'unavailable') return UNAVAILABLE
    if (current === 'waiting') return { ok: true, state: 'waiting' }
    if (current === 'connected') return { ok: false, reason: 'connected' }
    if (starting) return { ok: false, reason: 'busy' }
    starting = true
    problem = null
    const refuse = (reason: string): Refusal => {
      problem = reason
      return { ok: false, reason }
    }
    try {
      let next: SharedClient
      let nextSaved: { id: string; sealedSecret: string }
      if ('client_id' in asked) {
        if (!provider.clientIdOk(asked.client_id)) return refuse('bad_client_id')
        if (!SECRET.test(asked.client_secret)) return refuse('bad_client_secret')
        let sealedSecret: string
        try {
          if (!vault!.available()) return refuse('no_keychain')
          sealedSecret = vault!.seal(asked.client_secret)
        } catch {
          return refuse('no_keychain')
        }
        // a newer file is never written over: refused now, though the new client is written only once its tokens arrive
        const current = readSealedFile(file)
        if (!current.ok && current.reason === 'newer') return refuse('newer_file')
        nextSaved = { id: asked.client_id, sealedSecret }
        next = { id: asked.client_id, secret: asked.client_secret }
      } else {
        if (saved === null) return refuse('no_client')
        try {
          if (!vault!.available()) return refuse('no_keychain')
          next = { id: saved.id, secret: vault!.open(saved.sealedSecret) }
        } catch {
          return refuse('no_keychain')
        }
        nextSaved = saved
      }
      // a Cancel (Disconnect) while the first request is in flight ends this sign-in when it returns
      const g = ++generation
      let started
      try {
        started = await provider.startSignIn(next)
      } catch (error) {
        if (g !== generation) return { ok: false, reason: 'cancelled' }
        const word = error instanceof ProviderError ? error.word : 'refused'
        return refuse(word === 'bad_client' || word === 'busy' || word === 'offline' || word === 'blocked' ? word : 'refused')
      }
      if (g !== generation) return { ok: false, reason: 'cancelled' }
      code = { deviceCode: started.deviceCode, userCode: started.userCode, address: started.address, client: next, saved: nextSaved,
        expiresAt: now() + started.expiresInS * 1000, intervalMs: started.intervalS * 1000, before: held === 'unreadable' ? 'unreadable' : null, timer: null }
      nextPoll(g)
      return { ok: true, state: 'waiting' }
    } finally {
      starting = false
    }
  }

  async function disconnect(): Promise<{ ok: true; told_google: boolean; problem?: 'revoke_failed' } | Refusal> {
    if (state() === 'unavailable') return UNAVAILABLE
    if (code !== null || starting) {
      // the Cancel of a sign-in that is waiting for its code, or for its first answer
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

  return {
    provider,
    state,
    connect,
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
    status() {
      const s = getSharedLocation(db)
      const current = state()
      const counts = sharedCounts(db)
      // what the stored day has used, while it is the day the counts are taken against
      const left = sharedDayLeft(db, hubDay(now()))
      return {
        available: current !== 'unavailable', kind: provider.kind, label: provider.label, state: current,
        client: saved !== null && current !== 'unreadable' ? { id: saved.id } : null,
        account: s.account_id !== null ? { email: s.account_email } : null,
        folder: s.root_link,
        code: code !== null ? { user_code: code.userCode, address: code.address, expires_at: new Date(code.expiresAt).toISOString() } : null,
        problem,
        projects: { all: s.projects_all, names: s.projects },
        counts: { shared: counts.shared, waiting: counts.waiting, failed: counts.failed },
        failures: counts.failures,
        today: { files: SHARED_DAY_FILES - left.files, bytes: SHARED_DAY_BYTES - left.bytes, files_limit: SHARED_DAY_FILES, bytes_limit: SHARED_DAY_BYTES },
        paused: pause !== null && pause.until > now() ? { reason: pause.reason, until: new Date(pause.until).toISOString() } : null,
      }
    },
  }
}

/** What the status route answers on a viewer built with no shared location. */
const UNAVAILABLE_STATUS: SharedStatus = Object.freeze({
  available: false, kind: 'google-drive', label: 'Google Drive', state: 'unavailable', client: null, account: null, folder: null,
  code: null, problem: null, projects: { all: false, names: [] }, counts: { shared: 0, waiting: 0, failed: 0 }, failures: [],
  today: { files: 0, bytes: 0, files_limit: SHARED_DAY_FILES, bytes_limit: SHARED_DAY_BYTES }, paused: null,
}) as SharedStatus

/** The header the app's own window sends the gate secret in. */
const GATE_HEADER = 'x-agent-inbox-shared'

/**
 * The status and its three POSTs. On the loopback app each first requires the gate secret main handed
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
  const post = (path: string, act: (body: unknown) => Promise<{ ok: boolean; reason?: string }> | { ok: boolean; reason?: string }) =>
    app.post(path, async (c) => {
      if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
      const json = /^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')
      const body: unknown = json ? await c.req.json().catch(() => undefined) : undefined
      const answer = await act(body)
      return c.json(answer, answer.reason === 'bad_request' ? 400 : 200)
    })
  post('/api/shared-location/connect', (body) => (shared ? shared.connect(body) : parseConnect(body) ? UNAVAILABLE : BAD))
  post('/api/shared-location/disconnect', (body) => {
    if (!isObject(body) || !keysAre(body, [])) return BAD
    return shared ? shared.disconnect() : UNAVAILABLE
  })
  post('/api/shared-location/projects', (body) => (shared ? shared.chooseProjects(body) : parseProjects(body) ? UNAVAILABLE : BAD))
}
