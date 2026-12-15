import { createHash } from 'node:crypto'
import { OPENCODE_AGENT } from './infer.js'

// Issue #705 — opencode runs one MCP server per open directory, shared by every
// opencode session there and by their subagents, so the server process alone
// cannot be "the session". Opencode names the session each tool call is made for
// in the request's metadata (https://opencode.ai/docs/mcp-servers#context;
// packages/core/src/mcp/client.ts in opencode v2.4.5). This module is pure: it
// decides whether a call names a usable opencode session and which Agent Inbox
// session id that is. src/mcp.ts owns everything the id is used for.

/** The `_meta` key opencode sends on `tools/call`. */
export const OPENCODE_SESSION_META = 'ai.opencode/sessionID'

/**
 * How long an opencode session may go without a tool call and still be ticked as live. Past
 * this its card ages out of the presence window, and the day-old sweep may remove its row; a
 * call after that registers it again. One day matches the sweep.
 */
export const HOST_SESSION_LIVE_MS = 24 * 60 * 60_000

/** How many opencode sessions' in-memory entries one server keeps; the least recently used is evicted and rebuilt if it returns. */
export const HOST_SESSION_CAP = 256

// Opaque to us (opencode's own ids are `ses_` and 26 characters, but its docs
// promise nothing), so only a bound: 1–128 printable ASCII characters, no space.
const USABLE = /^[\x21-\x7e]{1,128}$/

/**
 * The opencode session a call is made for, or null when the call is not scoped:
 * any client but opencode (a Claude Code or Copilot client that sent the key is
 * ignored), no `_meta`, or a value that is not a usable id.
 */
export function hostSessionOf(agent: string, meta: unknown): string | null {
  if (agent !== OPENCODE_AGENT || meta === null || typeof meta !== 'object') return null
  const value = (meta as Record<string, unknown>)[OPENCODE_SESSION_META]
  return typeof value === 'string' && USABLE.test(value) ? value : null
}

/**
 * The Agent Inbox session id of one opencode session on this server: a UUID
 * (RFC 9562 version 8, "custom") from sha256(<process session id> "\n" <opencode id>).
 * Stable while this server runs, distinct per server, and shaped like every other
 * session id, so watch-cli's UUID check passes. A restart gives new ids, as a
 * restart gives a new process session.
 */
export function derivedSessionId(processSession: string, hostSession: string): string {
  const hex = createHash('sha256').update(`${processSession}\n${hostSession}`).digest('hex').slice(0, 32).split('')
  hex[12] = '8'
  hex[16] = (0x8 | (parseInt(hex[16]!, 16) & 0x3)).toString(16)
  const h = hex.join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/**
 * A per-server map from opencode session id to its in-memory entry, built by
 * `create` on first use and kept for at most `cap` sessions, least recently used
 * first out. A valid id never falls back to the process session (#705 review):
 * the id is derived, so a session that returns after its entry was evicted gets
 * the same Agent Inbox session, mailbox and lease back from a fresh entry.
 * `evicted` is told of each entry dropped, so the caller can keep what the entry
 * alone held. `ids` lists every session id this map ever handed out, evicted or
 * not, oldest first: 36 characters each, for the exit. `recentIds` lists the ones with a
 * call within `maxAgeMs`, which are the only ones the liveness tick keeps listed, and
 * `quietFor` says how long a session was silent before the call that is about to use it.
 */
export function makeHostSessions<T>(
  processSession: string,
  create: (id: string, hostSession: string) => T,
  options: { cap?: number; evicted?: (entry: T, hostSession: string) => void } = {},
): { get(hostSession: string): T; ids(): string[]; recentIds(maxAgeMs: number): string[]; quietFor(hostSession: string): number } {
  const cap = Math.max(1, options.cap ?? HOST_SESSION_CAP)
  const entries = new Map<string, T>()
  const handedOut = new Set<string>()
  const lastUsed = new Map<string, { id: string; at: number }>()
  return {
    get(hostSession) {
      let entry = entries.get(hostSession)
      const id = derivedSessionId(processSession, hostSession)
      if (entry !== undefined) {
        // most recently used last: a Map iterates in insertion order
        entries.delete(hostSession)
      } else {
        if (entries.size >= cap) {
          const [oldest, evicted] = entries.entries().next().value as [string, T]
          entries.delete(oldest)
          options.evicted?.(evicted, oldest)
        }
        entry = create(id, hostSession)
        handedOut.add(id)
      }
      entries.set(hostSession, entry)
      lastUsed.set(hostSession, { id, at: Date.now() })
      return entry
    },
    ids: () => [...handedOut],
    recentIds: (maxAgeMs) => {
      const cutoff = Date.now() - maxAgeMs
      return [...lastUsed.values()].filter((used) => used.at > cutoff).map((used) => used.id)
    },
    quietFor: (hostSession) => {
      const used = lastUsed.get(hostSession)
      return used === undefined ? 0 : Date.now() - used.at
    },
  }
}
