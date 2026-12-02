// What both A2A servers (src/a2a.ts, hand-written, and src/kit/front-door.ts, on @a2a-js/sdk) read
// from the A2A 1.0 specification (release 1.0.1, https://a2a-protocol.org/latest/specification/)
// the same way: the eleven operation names (§3.1, §9.4), the `error.data` ErrorInfo entry (§9.5),
// the A2A-Version request parameter (§3.6.1), the card's caching headers (§8.6.1), and ListTasks'
// parameters, order and cursor (§3.1.4). Node core only, so unslop's server never loads the SDK.
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

type Json = Record<string, unknown>

/** §3.1: every operation an A2A implementation answers, by its JSON-RPC method name (§9.4). */
export const OPERATIONS = [
  'SendMessage', 'SendStreamingMessage', 'GetTask', 'ListTasks', 'CancelTask', 'SubscribeToTask',
  'CreateTaskPushNotificationConfig', 'GetTaskPushNotificationConfig', 'ListTaskPushNotificationConfigs', 'DeleteTaskPushNotificationConfig',
  'GetExtendedAgentCard',
] as const
/** §3.3.4: with `capabilities.pushNotifications` false these answer PushNotificationNotSupportedError (-32003). */
export const PUSH_CONFIG_METHODS: readonly string[] = OPERATIONS.slice(6, 10)

/** §9.5 / §5.4: the A2A error codes and the ErrorInfo reason each carries (the spec's example: TASK_NOT_FOUND, domain a2a-protocol.org). */
const REASONS: Record<number, string> = {
  [-32001]: 'TASK_NOT_FOUND', [-32002]: 'TASK_NOT_CANCELABLE', [-32003]: 'PUSH_NOTIFICATION_NOT_SUPPORTED',
  [-32004]: 'UNSUPPORTED_OPERATION', [-32005]: 'CONTENT_TYPE_NOT_SUPPORTED', [-32006]: 'INVALID_AGENT_RESPONSE',
  [-32007]: 'EXTENDED_AGENT_CARD_NOT_CONFIGURED', [-32008]: 'EXTENSION_SUPPORT_REQUIRED', [-32009]: 'VERSION_NOT_SUPPORTED',
}
export const ERROR_INFO = 'type.googleapis.com/google.rpc.ErrorInfo'

/** A JSON-RPC error object; an A2A error (-32001 to -32009) carries `data: [ErrorInfo]` (§9.5: each entry "MUST include a `@type` key"). */
export function rpcErrorObject(code: number, message: string): Json {
  const reason = REASONS[code]
  return { code, message, ...(reason ? { data: [{ '@type': ERROR_INFO, reason, domain: 'a2a-protocol.org' }] } : {}) }
}

/** The request's path without its query: `POST /?A2A-Version=1.0` is `POST /` (§3.6.1). */
export const pathOf = (url: string | undefined): string => (url ?? '').split('?')[0]!

/**
 * The requested A2A version: the `A2A-Version` header, or when it is absent the `A2A-Version` request
 * parameter (§3.6.1 "Clients MAY provide the `A2A-Version` as a request parameter instead of a
 * header"). Missing or empty means 0.3 (§3.6.2), which these servers refuse.
 */
export function requestedVersion(req: IncomingMessage): string {
  const header = req.headers['a2a-version']
  if (header !== undefined) return String(header)
  const query = (req.url ?? '').split('?')[1]
  return query === undefined ? '' : new URLSearchParams(query).get('A2A-Version') ?? ''
}
export const VERSION_1_0 = /^1\.0(?:\.\d+)?$/

/** §8.6.1: a `max-age` and an ETag from a hash of the card's bytes. */
export const cardHeaders = (bytes: string): Record<string, string> => ({
  'cache-control': 'max-age=60', etag: `"${createHash('sha256').update(bytes).digest('hex')}"`,
})

export const TASK_STATES = [
  'TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING', 'TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED',
  'TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_REJECTED', 'TASK_STATE_AUTH_REQUIRED',
] as const

/** ListTasks' parameters (§3.1.4), checked. */
export type ListQuery = {
  contextId?: string; status?: string; pageSize: number; after?: [string, string]
  statusTimestampAfter?: number; includeArtifacts: boolean; historyLength?: number
}
/** The parameters §3.1.4 defines (but `tenant`: these agents serve one tenant). */
export const LIST_PARAMS = ['contextId', 'status', 'pageSize', 'pageToken', 'historyLength', 'statusTimestampAfter', 'includeArtifacts'] as const

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/

/** The opaque cursor: the last row's status timestamp and id. */
export const encodeCursor = (ts: string, id: string): string => Buffer.from(JSON.stringify([ts, id])).toString('base64url')
function decodeCursor(token: string): [string, string] | undefined {
  if (!/^[\w-]+$/.test(token)) return undefined
  try {
    const v = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as unknown
    return Array.isArray(v) && v.length === 2 && v.every((s) => typeof s === 'string') ? [v[0] as string, v[1] as string] : undefined
  } catch {
    return undefined
  }
}

/**
 * ListTasks' parameters, or undefined for an invalid one (-32602). §3.1.4: `pageSize` "If
 * unspecified, at most 50 tasks will be returned", "The minimum value is 1", "The maximum value is
 * 100"; a `pageToken` this server did not issue is invalid. Unknown keys are the caller's concern.
 */
export function listQuery(p: Json): ListQuery | undefined {
  const q: ListQuery = { pageSize: 50, includeArtifacts: false }
  if (p.contextId !== undefined) {
    if (typeof p.contextId !== 'string') return
    if (p.contextId !== '') q.contextId = p.contextId
  }
  if (p.status !== undefined) {
    if (p.status !== 'TASK_STATE_UNSPECIFIED' && !(TASK_STATES as readonly unknown[]).includes(p.status)) return
    if (p.status !== 'TASK_STATE_UNSPECIFIED') q.status = p.status as string
  }
  if (p.pageSize !== undefined) {
    if (!Number.isSafeInteger(p.pageSize) || (p.pageSize as number) < 1 || (p.pageSize as number) > 100) return
    q.pageSize = p.pageSize as number
  }
  if (p.pageToken !== undefined) {
    if (typeof p.pageToken !== 'string') return
    if (p.pageToken !== '') {
      const after = decodeCursor(p.pageToken)
      if (!after) return
      q.after = after
    }
  }
  if (p.historyLength !== undefined) {
    if (!Number.isSafeInteger(p.historyLength) || (p.historyLength as number) < 0) return
    q.historyLength = p.historyLength as number
  }
  if (p.statusTimestampAfter !== undefined) {
    if (typeof p.statusTimestampAfter !== 'string' || !ISO.test(p.statusTimestampAfter) || Number.isNaN(Date.parse(p.statusTimestampAfter))) return
    q.statusTimestampAfter = Date.parse(p.statusTimestampAfter)
  }
  if (p.includeArtifacts !== undefined) {
    if (typeof p.includeArtifacts !== 'boolean') return
    q.includeArtifacts = p.includeArtifacts
  }
  return q
}

export type ListRow<T> = { id: string; contextId: string; state: string; timestamp: string; value: T }
export type ListPage<T> = { items: T[]; nextPageToken: string; pageSize: number; totalSize: number }

/**
 * One page of a caller's tasks (§3.1.4): filtered by `contextId`, `status` and `statusTimestampAfter`
 * ("Only tasks with a status timestamp time greater than or equal to this value will be
 * returned"), "sorted by their status timestamp time in descending order" (ties by id, descending),
 * after the cursor; `totalSize` counts the matches before paging, and `nextPageToken` is "" on the
 * last page ("the field MUST be set to an empty string"). A cursor names a position, not a row, so a
 * page stays right when the row it ended on has since been dropped.
 */
export function listPage<T>(rows: ListRow<T>[], q: ListQuery): ListPage<T> {
  const time = (r: ListRow<T>): number => Date.parse(r.timestamp)
  const matches = rows
    .filter((r) => (q.contextId === undefined || r.contextId === q.contextId) && (q.status === undefined || r.state === q.status)
      && (q.statusTimestampAfter === undefined || time(r) >= q.statusTimestampAfter))
    .sort((a, b) => (time(b) - time(a)) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  const after = q.after
  const rest = after ? matches.filter((r) => time(r) < Date.parse(after[0]) || (time(r) === Date.parse(after[0]) && r.id < after[1])) : matches
  const page = rest.slice(0, q.pageSize)
  const last = page.at(-1)
  return {
    items: page.map((r) => r.value),
    nextPageToken: last && rest.length > page.length ? encodeCursor(last.timestamp, last.id) : '',
    pageSize: q.pageSize, totalSize: matches.length,
  }
}
