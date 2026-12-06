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

/** How many opencode sessions one server keeps apart; later ones share the process session. */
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
 * A per-server map from opencode session id to its entry, built by `create` on
 * first use. At most `cap` entries, never evicted while the server runs: past
 * the cap, `get` returns null and the caller uses the process session.
 */
export function makeHostSessions<T>(
  processSession: string,
  create: (id: string, hostSession: string) => T,
  cap: number = HOST_SESSION_CAP,
): { get(hostSession: string): T | null; all(): T[] } {
  const entries = new Map<string, T>()
  return {
    get(hostSession) {
      const known = entries.get(hostSession)
      if (known !== undefined) return known
      if (entries.size >= cap) return null
      const entry = create(derivedSessionId(processSession, hostSession), hostSession)
      entries.set(hostSession, entry)
      return entry
    },
    all: () => [...entries.values()],
  }
}
