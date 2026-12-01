// The shared location's secrets at rest: the vault main hands over, the test switch, and the sealed
// file. VIEWER PROCESS ONLY: nothing in the stdio MCP server's import graph may reach this module
// (test/prstate.test.ts).
//
// The refresh token is kept only sealed, in shared-location.json beside the database. The file names
// the client only by its kind, the app's built-in one: the app carries the client, so the file holds
// nothing of it. A file a person's own Google client wrote (3.2.0, or an earlier build) reads as that
// kind alone, a sign-in that can only be renewed. Only the app's in-process viewer has a real
// vault (electron/shared-vault.cjs); a spawned or reused viewer has none, and the feature is off
// there. Architecture notes: docs/architecture/remote-inbox.md.
import { closeSync, constants, fstatSync, openSync, readSync, type Stats } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { createRequire } from 'node:module'
import { GOOGLE_CLIENT_ID } from './shared-google.js'
import type { SharedClient } from './shared-provider.js'

const require = createRequire(import.meta.url)
// the key, the client secret rule and the test switch's rule, shared with Electron's main
const { VAULT_KEY, CLIENT_SECRET, sharedTestOrigin: testOrigin } = require('../electron/shared-vault.cjs') as
  { VAULT_KEY: string; CLIENT_SECRET: RegExp; sharedTestOrigin: (value: string | undefined) => string | null }
// the lock main uses for its own files: temp file and rename, mode 0600, a sibling `.lock`
const { createLockedFile } = require('../electron/update-preferences.cjs') as {
  createLockedFile: (filePath: string, fsImpl: typeof fsPromises) => { atomicWrite(value: unknown): Promise<void>; mutate<T>(operation: () => Promise<T>): Promise<T> }
}

export interface Vault { available(): boolean; seal(text: string): string; open(sealed: string): string }

export const SEALED_FILE = 'shared-location.json'

export interface SealedFile {
  schema: 2
  vault: 'safe-storage' | 'test'
  endpoints: 'google' | 'test'
  client: { kind: 'built_in' }
  refresh_token: string | null
  saved_at: string
}
/**
 * A sealed file as read: `own` when a person's own Google client wrote it (3.2.0's schema 1, or schema 2
 * `own` from an earlier build). Its ID and secret are not kept: that sign-in can only be renewed.
 */
export type ReadSealed = Omit<SealedFile, 'client'> & { client: { kind: 'built_in' | 'own' } }

const FILE_MAX = 16 * 1024
// how much of a file is read to learn whether a newer Agent Inbox wrote it
const READ_MAX = 1024 * 1024
const KEYS = ['client', 'endpoints', 'refresh_token', 'saved_at', 'schema', 'vault']
// schema 1 (3.2.0): a person's own client in two plain keys
const KEYS_1 = ['client_id', 'client_secret', 'endpoints', 'refresh_token', 'saved_at', 'schema', 'vault']
const SCHEMA = 2
// the shortest gate secret taken: main makes 64 hex characters
const GATE_MIN = 32
// the made-up client AGENT_INBOX_SHARED_TEST_BUILT_IN=1 gives an unpackaged app, known only to the stand-in for Google
const TEST_BUILT_IN: SharedClient = Object.freeze({ id: '1234567890-agentinbox.apps.googleusercontent.com', secret: 'test-built-in-secret' })

/**
 * What main.cjs hands the in-process viewer (electron/shared-vault.cjs): the vault, the gate secret,
 * whether the app is packaged, and the app's built-in client (null when it has none).
 */
export interface SharedHandOver { vault: Vault | null; gate: string | null; packaged: boolean; builtIn: SharedClient | null }

const isVault = (value: unknown): value is Vault => {
  const v = value as Partial<Vault> | null
  return v !== null && typeof v === 'object' && typeof v.available === 'function' && typeof v.seal === 'function' && typeof v.open === 'function'
}
// a built-in client as a fresh object: Google's ID form, and a secret of visible characters
const clientOf = (value: unknown): SharedClient | null => {
  const c = value as { id?: unknown; secret?: unknown } | null
  if (c === null || typeof c !== 'object' || typeof c.id !== 'string' || typeof c.secret !== 'string') return null
  return GOOGLE_CLIENT_ID.test(c.id) && CLIENT_SECRET.test(c.secret) ? { id: c.id, secret: c.secret } : null
}

/** The hand-over main.cjs set for this import, once: the global is deleted whatever it held. */
export function takeHandOver(): SharedHandOver | null {
  const slot = globalThis as Record<symbol, unknown>
  const key = Symbol.for(VAULT_KEY)
  const value = slot[key] as { vault?: unknown; gate?: unknown; packaged?: unknown; builtIn?: unknown } | null | undefined
  delete slot[key]
  if (value === null || typeof value !== 'object') return null
  return {
    vault: isVault(value.vault) ? value.vault : null,
    gate: typeof value.gate === 'string' && value.gate.length >= GATE_MIN ? value.gate : null,
    packaged: value.packaged === true,
    builtIn: clientOf(value.builtIn),
  }
}

// the vaults testVault made, so the sealed file records which kind sealed it
const TEST_VAULTS = new WeakSet<Vault>()

/** The test switch's vault: not a secret store, only a marked encoding that a real vault refuses. */
export function testVault(): Vault {
  const vault: Vault = {
    available: () => true,
    seal: (text) => `test:${Buffer.from(text, 'utf8').toString('base64')}`,
    open: (sealed) => {
      if (!sealed.startsWith('test:')) throw new Error('not a test vault value')
      return Buffer.from(sealed.slice(5), 'base64').toString('utf8')
    },
  }
  TEST_VAULTS.add(vault)
  return vault
}

/** Which kind of vault this is, as the sealed file records it. */
export const vaultKind = (vault: Vault): SealedFile['vault'] => (TEST_VAULTS.has(vault) ? 'test' : 'safe-storage')

/** AGENT_INBOX_SHARED_TEST's origin when it is exactly a loopback http origin with a port, else null. */
export function sharedTestOrigin(value: string | undefined): string | null {
  return testOrigin(value)
}

/**
 * What the viewer's shared location runs with: the vault, the test switch's origin (null: Google's own
 * endpoints), the gate secret its setup routes require, and the built-in client. A packaged app ignores
 * the test switch. The test switch's vault is the app's when it has one, else the test vault; set but
 * invalid, the feature is off. With no hand-over (a viewer run without the app) there is no gate
 * secret, except with the test switch on: then it is AGENT_INBOX_SHARED_TEST_GATE, at least 32
 * characters. The app's built-in client never meets the stand-in: with the test switch on, the built-in
 * client is the made-up one when AGENT_INBOX_SHARED_TEST_BUILT_IN is exactly `1`, else none.
 */
export function sharedSetup(handOver: SharedHandOver | null, env: Record<string, string | undefined>):
  { vault: Vault | null; origin: string | null; gate: string | null; builtIn: SharedClient | null } {
  const test = handOver?.packaged === true ? undefined : env.AGENT_INBOX_SHARED_TEST
  const origin = sharedTestOrigin(test)
  const appVault = handOver?.vault ?? null
  const testGate = env.AGENT_INBOX_SHARED_TEST_GATE
  return {
    vault: test === undefined ? appVault : origin === null ? null : appVault ?? testVault(),
    origin,
    gate: handOver !== null ? handOver.gate : origin !== null && testGate !== undefined && testGate.length >= GATE_MIN ? testGate : null,
    builtIn: test === undefined ? handOver?.builtIn ?? null : origin !== null && env.AGENT_INBOX_SHARED_TEST_BUILT_IN === '1' ? TEST_BUILT_IN : null,
  }
}

/**
 * Reads the sealed file with remote.json's checks: opened without following a symlink, a regular
 * file this user owns with no group or other bits, at most 16 KiB, UTF-8 JSON of exactly
 * SealedFile's shape, or of a person's own client's (schema 2 `own`, or schema 1), read as `own`; the
 * rest is `unreadable`. A schema above 2 is `newer` (never written over), decided first from the
 * bytes, whatever else is wrong with a file that can be read at all.
 */
export function readSealedFile(file: string): { ok: true; value: ReadSealed } | { ok: false; reason: 'missing' | 'unreadable' | 'newer' } {
  const unreadable = { ok: false, reason: 'unreadable' } as const
  const uid = process.getuid?.()
  if (uid === undefined) return unreadable
  let fd: number
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { ok: false, reason: 'missing' } : unreadable
  }
  let stat: Stats
  let bytes: Buffer
  try {
    stat = fstatSync(fd)
    if (!stat.isFile()) return unreadable
    // one byte past what is read, so a file larger than that is never taken for a whole one
    const buffer = Buffer.alloc(READ_MAX + 1)
    let total = 0
    while (total < buffer.length) {
      const read = readSync(fd, buffer, total, buffer.length - total, null)
      if (read === 0) break
      total += read
    }
    if (total > READ_MAX) return unreadable
    bytes = buffer.subarray(0, total)
  } catch {
    return unreadable
  } finally {
    closeSync(fd)
  }
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return unreadable
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unreadable
  const v = value as Record<string, unknown>
  if (typeof v.schema === 'number' && Number.isInteger(v.schema) && v.schema > SCHEMA) return { ok: false, reason: 'newer' }
  // the size checked twice: the fstat, and the bytes, so a file that grew after the fstat is refused
  if (stat.uid !== uid || (stat.mode & 0o077) !== 0 || stat.size > FILE_MAX || bytes.length > FILE_MAX) return unreadable
  const text = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max
  const keysAre = (x: object, keys: string[]) => Object.keys(x).sort().join() === keys.join()
  const ownClient = (id: unknown, secret: unknown): ReadSealed['client'] | null => (text(id, 200) && text(secret, FILE_MAX) ? { kind: 'own' } : null)
  let client: ReadSealed['client'] | null = null
  if (v.schema === SCHEMA && keysAre(v, KEYS)) {
    const c = v.client
    if (c !== null && typeof c === 'object' && !Array.isArray(c)) {
      const k = c as Record<string, unknown>
      if (k.kind === 'built_in' && keysAre(k, ['kind'])) client = { kind: 'built_in' }
      else if (k.kind === 'own' && keysAre(k, ['id', 'kind', 'secret'])) client = ownClient(k.id, k.secret)
    }
  } else if (v.schema === 1 && keysAre(v, KEYS_1)) client = ownClient(v.client_id, v.client_secret)
  const shaped = client !== null
    && (v.vault === 'safe-storage' || v.vault === 'test') && (v.endpoints === 'google' || v.endpoints === 'test')
    && (v.refresh_token === null || text(v.refresh_token, FILE_MAX)) && text(v.saved_at, 64)
  if (!shaped) return unreadable
  return { ok: true, value: { schema: SCHEMA, vault: v.vault as SealedFile['vault'], endpoints: v.endpoints as SealedFile['endpoints'], client: client!, refresh_token: v.refresh_token as string | null, saved_at: v.saved_at as string } }
}

/** Removes the sealed file under main's file lock; false, and nothing removed, when a newer Agent Inbox wrote it. */
export async function removeSealedFile(file: string): Promise<boolean> {
  const lock = createLockedFile(file, fsPromises)
  return lock.mutate(async () => {
    const current = readSealedFile(file)
    if (!current.ok && current.reason === 'newer') return false
    await fsPromises.unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    return true
  })
}

/** Writes the sealed file under main's file lock (temp file and rename, 0600); never over a newer schema. */
export async function writeSealedFile(file: string, value: SealedFile): Promise<void> {
  const lock = createLockedFile(file, fsPromises)
  await lock.mutate(async () => {
    const current = readSealedFile(file)
    if (!current.ok && current.reason === 'newer') throw new Error('newer_file')
    await lock.atomicWrite(value)
  })
}
