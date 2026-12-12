// Shared project, the friend's Mac (docs/superpowers/specs/2026-12-10-shared-project-design.md, "The
// friend's agents reach the project"): the stdio server's half of the call to the hub. The server cannot
// reach the hub itself (the device secret lives only in the app's memory), so it hands each call to the
// Agent Inbox app over the app's Unix socket beside the database (electron/shared-socket.cjs), and the app
// forwards it. One JSON line each way, at most 256 KiB each, 25 s for the whole call.
//
// In the stdio server's import graph: Node's `net` alone, for a local Unix socket, which is not the
// network. It never rejects, and it writes nothing: what the answer means is src/mcp.ts's business.
import { createConnection } from 'node:net'

const LINE_MAX = 256 * 1024
const TOTAL_MS = 25_000
const REASON = /^[a-z_]{1,40}$/
const MESSAGE_MAX = 2_000
const ASKS_MAX = 200

/** The key of an ask made on the hub, as its `GET /api/shared/asks` names it: `item:<id>` or `row:<id>:<action_version>`. */
export const SHARED_ASK_KEY = /^(?:item:[0-9A-Za-z-]{1,64}|row:[0-9A-Za-z-]{1,64}:[1-9][0-9]{0,9})$/

/** What the stdio server says when the app is not there to take the call. Nothing was sent. */
const APP_CLOSED = 'The Agent Inbox app must be open on this Mac to reach the shared project. Nothing was sent: open the app, then try again.'
/** What it says when the app's socket could not be reached for another reason before anything was sent. */
const NOT_REACHED = "Agent Inbox could not reach the app's socket on this Mac. Nothing was sent: make sure the Agent Inbox app is open, then try again."
/** What it says when the call may have run on the other Mac: the answer was lost, late or unreadable. */
const MAY_HAVE_RUN = 'The call may or may not have reached the other Mac. Read with pending or board_get before you try again.'
const TOO_LARGE = 'The call is too large to send to the other Mac (at most 256 KiB). Nothing was sent.'
/** What it says when the app turned the call away unread: it was already serving as many calls as it takes. */
const BUSY = 'Agent Inbox is busy with other calls on this Mac. Nothing was sent: try again in a moment.'
// the app's own reasons that leave the call's fate unknown read alike (task 3.2, ruling 1)
const UNKNOWN_FATE = new Set(['unreachable', 'bad_answer', 'unavailable'])

export interface SharedRequest {
  /** a fresh uuid; the hub answers a repeat of it with the answer it gave */
  call: string
  tool: string
  /** this Mac's project; the app swaps in the hub's */
  project: string
  args: Record<string, unknown>
  caller: Record<string, unknown>
}

export type SharedAnswer =
  | { ok: true; result: Record<string, unknown>; asks: string[] }
  | { ok: false; reason: string; message: string }

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (reason: string, message: string): SharedAnswer => ({ ok: false, reason, message })
const unknownFate = (reason = 'unreachable'): SharedAnswer => fail(reason, MAY_HAVE_RUN)

/** The answer a line stands for: the app's or the hub's, checked; anything else leaves the call's fate unknown. */
function readAnswer(text: string): SharedAnswer {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return unknownFate('bad_answer')
  }
  if (!isRecord(value)) return unknownFate('bad_answer')
  const answer = value
  if (answer['ok'] === true) {
    // every one of the nine tools answers an object
    const result = answer['result']
    const asks = answer['asks']
    if (!isRecord(result) || !Array.isArray(asks) || asks.length > ASKS_MAX
      || !asks.every((key) => typeof key === 'string' && SHARED_ASK_KEY.test(key))) return unknownFate('bad_answer')
    return { ok: true, result, asks: asks as string[] }
  }
  const reason = answer['reason']
  const message = answer['message']
  if (answer['ok'] !== false || typeof reason !== 'string' || !REASON.test(reason)
    || typeof message !== 'string' || message.length < 1 || message.length > MESSAGE_MAX) return unknownFate('bad_answer')
  // the app answers `busy` before reading anything of the call: nothing was sent, whatever the connect wrote
  if (reason === 'busy') return fail('busy', BUSY)
  return UNKNOWN_FATE.has(reason) ? unknownFate(reason) : { ok: false, reason, message }
}

/**
 * Sends one call to the app's socket at `socketPath` and reads its one answer: `{ ok: true, result, asks }`, or
 * `{ ok: false, reason, message }` with a message an agent can read. `app_closed` (no socket, or no app behind
 * it), `app_unreachable` (any other error before the connection was made), `busy` (the app turned it away
 * unread) and `bad_request` (too large) mean nothing was sent; `unreachable`, `bad_answer` and `unavailable` that the call may have run. Never rejects.
 */
export function callShared(socketPath: string, request: SharedRequest, options: { timeoutMs?: number } = {}): Promise<SharedAnswer> {
  const line = `${JSON.stringify(request)}\n`
  if (Buffer.byteLength(line) > LINE_MAX) return Promise.resolve(fail('bad_request', TOO_LARGE))
  return new Promise((resolve) => {
    let settled = false
    let sent = false
    const chunks: Buffer[] = []
    let size = 0
    const socket = createConnection(socketPath)
    const done = (answer: SharedAnswer): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(answer)
    }
    // nothing was sent: no connection was made
    const notSent = (code?: string): SharedAnswer => code === 'ENOENT' || code === 'ECONNREFUSED' ? fail('app_closed', APP_CLOSED) : fail('app_unreachable', NOT_REACHED)
    const timer = setTimeout(() => done(sent ? unknownFate() : notSent()), options.timeoutMs ?? TOTAL_MS)
    const finish = (): void => {
      const text = Buffer.concat(chunks).toString('utf8')
      const end = text.indexOf('\n')
      done(end === -1 && text === '' ? unknownFate() : readAnswer(end === -1 ? text : text.slice(0, end)))
    }
    socket.on('connect', () => {
      sent = true
      socket.write(line)
    })
    socket.on('data', (chunk: Buffer) => {
      // the line counts up to its newline, in the chunk that holds it too
      const end = chunk.indexOf(0x0a)
      size += end === -1 ? chunk.length : end
      if (size > LINE_MAX) {
        done(unknownFate('bad_answer'))
        return
      }
      chunks.push(chunk)
      if (end !== -1) finish()
    })
    socket.on('end', finish)
    socket.on('error', (error: NodeJS.ErrnoException) => {
      // an error before the connection was made (no socket file, one no app serves, one this process may not
      // open, something else at the path): the call never left this Mac
      done(sent ? unknownFate() : notSent(error.code))
    })
  })
}
