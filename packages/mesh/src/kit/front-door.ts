// The front door every kit agent serves A2A behind (web search design §3.2; docs/agent-kit.md;
// docs/a2a-conformance.md): node:http on 127.0.0.1, every refusal ours, then `@a2a-js/sdk`'s
// JsonRpcTransportHandler over its DefaultRequestHandler. It implements A2A 1.0 (specification
// release 1.0.1) over the JSON-RPC 2.0 binding and answers all eleven operations: SendMessage,
// SendStreamingMessage, GetTask, ListTasks, CancelTask and SubscribeToTask go to the SDK; the four
// push-notification config operations (-32003) and GetExtendedAgentCard (-32004) are refused here
// with the spec's errors, and so is a message naming a task (-32001 or -32004: one call, one task).
// Any Origin, a Host other than 127.0.0.1:<port>, a missing or wrong
// bearer token, an A2A-Version other than 1.0 or 1.0.<n>, a body over 16 KiB (or the agent's own `bodyMax`) or one not received
// within 10 s (checked every second), never reach the SDK, and at most 16 connections are open at
// once. The JSON-RPC request is rebuilt from an allowlist in camelCase, so the SDK only ever sees
// those fields: a key A2A does not define is dropped (§5.7), and a field A2A defines that the door
// does not take is refused with -32602, in either spelling, so the SDK's snake_case aliases,
// `tenant` and push configs are unreachable. No Task response
// carries `history`: the task store keeps none, and every call that takes `historyLength` hands the
// SDK 0, whatever the caller asked (§3.2.4 lets a server return fewer). Message metadata is accepted only under the
// agent's own extension URIs (at most one key), checked field by field against its schema, and
// handed to the SDK under the preferred URI. The card is serialised once, at start, and served
// as those exact bytes with the identity proof under the agent's label.
import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AgentCard } from '@a2a-js/sdk'
import { A2AError, toJsonRpcError } from '@a2a-js/sdk/errors'
import { DefaultRequestHandler, JsonRpcTransportHandler, ServerCallContext } from '@a2a-js/sdk/server'
import type { AgentExecutor } from '@a2a-js/sdk/server'
import { LIST_PARAMS, PUSH_CONFIG_METHODS, VERSION_1_0, cardHeaders, listQuery, pathOf, requestedVersion, rpcErrorObject } from '../a2a-rpc.js'
import { ConfigError } from '../files.js'
import { CARD_PATH, MESH_PROOF_LABEL, proofHeaders } from './identity.js'
import { OwnedTaskStore } from './task-store.js'

/** The default body limit; an agent that takes longer texts passes its own `bodyMax`. */
export const BODY_MAX = 16 * 1024
/** The operations the SDK serves; the other five of §3.1 are refused at the door with the spec's errors. */
const METHODS = ['SendMessage', 'SendStreamingMessage', 'GetTask', 'ListTasks', 'CancelTask', 'SubscribeToTask']
export const MAX_CONNECTIONS = 16

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const only = (v: unknown, keys: readonly string[]): v is Json => isObj(v) && Object.keys(v).every((k) => keys.includes(k))
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max
const texts = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every((s) => text(s, 253))
const int = (v: unknown, min: number, max: number): boolean => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max

/**
 * The fields A2A 1.0.1 defines on each request object (specification/a2a.proto), and A2A 0.3's names
 * for blocking and push configs. §5.7: "Implementations SHOULD ignore unrecognized fields", so any
 * other key is dropped; one of these the door does not take, in camelCase or the proto's snake_case,
 * is refused, because ignoring it would change what the caller asked for.
 */
const DEFINED = {
  envelope: ['jsonrpc', 'id', 'method', 'params'],
  send: ['tenant', 'message', 'configuration', 'metadata'],
  configuration: ['acceptedOutputModes', 'taskPushNotificationConfig', 'historyLength', 'returnImmediately', 'blocking', 'pushNotificationConfig'],
  message: ['messageId', 'contextId', 'taskId', 'role', 'parts', 'metadata', 'extensions', 'referenceTaskIds'],
  part: ['text', 'raw', 'url', 'data', 'metadata', 'filename', 'mediaType'],
  get: ['tenant', 'id', 'historyLength'],
  cancel: ['tenant', 'id', 'metadata'],
  subscribe: ['tenant', 'id'],
  list: ['tenant', ...LIST_PARAMS],
} as const
const snake = (k: string): string => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
/** An object carrying no field of `defined` but those in `taken`; the caller copies `taken` alone. */
const fields = (v: unknown, defined: readonly string[], taken: readonly string[]): v is Json => {
  const refused = new Set(defined.flatMap((k) => [k, snake(k)]).filter((k) => !taken.includes(k)))
  return isObj(v) && Object.keys(v).every((k) => !refused.has(k))
}

/**
 * What a request may carry beyond one text part: the agent's extension URIs, preferred first
 * (none: no metadata at all), and one check per metadata field. A field without a check is refused.
 */
export type RequestSpec = { extensions: readonly string[]; metadata: Record<string, (v: unknown) => boolean> }

/**
 * An id a JSON-RPC 2.0 request may carry and this door takes: a string (capped), a whole number or
 * null. A number with a fractional part, which JSON-RPC says a client SHOULD NOT send, is refused.
 */
const requestId = (id: unknown): boolean => id === null || (typeof id === 'string' && id.length <= 128) || Number.isSafeInteger(id)

/** A new request holding only allowed fields, or undefined to refuse it. */
export function rebuildRequest(body: unknown, spec: RequestSpec): Json | undefined {
  if (!fields(body, DEFINED.envelope, DEFINED.envelope) || body.jsonrpc !== '2.0') return
  const { id, method, params } = body
  // JSON-RPC 2.0: an id is a string, a number or null (A2A 1.0 §9.1); the door has already refused any other
  if (!requestId(id)) return
  const history = (v: unknown): boolean => v === undefined || int(v, 0, Number.MAX_SAFE_INTEGER)
  // a caller's historyLength is checked, then replaced by 0: the store keeps no history, so CancelTask and SubscribeToTask (which have no such field) echo nothing
  if (method === 'GetTask') return fields(params, DEFINED.get, ['id', 'historyLength']) && text(params.id, 128) && history(params.historyLength) ? { jsonrpc: '2.0', id, method, params: { id: params.id, historyLength: 0 } } : undefined
  if (method === 'CancelTask' || method === 'SubscribeToTask') return fields(params, method === 'CancelTask' ? DEFINED.cancel : DEFINED.subscribe, ['id']) && text(params.id, 128) ? { jsonrpc: '2.0', id, method, params: { id: params.id } } : undefined
  if (method === 'ListTasks') {
    // A2A 1.0 §3.1.4's parameters, each checked (a page token not in the form of this door's cursors included); `tenant` is not taken
    const p = params ?? {}
    if (!fields(p, DEFINED.list, LIST_PARAMS) || !listQuery(p)) return
    const kept = Object.fromEntries(LIST_PARAMS.filter((k) => k !== 'historyLength' && p[k] !== undefined).map((k) => [k, p[k]]))
    return { jsonrpc: '2.0', id, method, params: { ...kept, historyLength: 0 } }
  }
  if ((method !== 'SendMessage' && method !== 'SendStreamingMessage') || !fields(params, DEFINED.send, ['message', 'configuration'])) return
  const { message: m, configuration: c = {} } = params
  // a taskId is kept only for the door to answer it (-32001 or -32004); it never reaches the SDK
  if (!fields(m, DEFINED.message, ['messageId', 'role', 'parts', 'metadata', 'taskId']) || !text(m.messageId, 128) || m.role !== 'ROLE_USER' || (m.taskId !== undefined && !text(m.taskId, 128))) return
  const part: unknown = Array.isArray(m.parts) && m.parts.length === 1 ? m.parts[0] : undefined
  if (!fields(part, DEFINED.part, ['text', 'mediaType']) || typeof part.text !== 'string' || (part.mediaType !== undefined && part.mediaType !== 'text/plain')) return
  const preferred = spec.extensions[0]
  const meta = m.metadata ?? {}
  // at most one key, under any of the agent's URIs; two at once is ambiguous and refused
  const keys = isObj(meta) ? Object.keys(meta) : []
  const ext = isObj(meta) && keys.length <= 1 ? (meta[keys[0] ?? preferred ?? ''] ?? {}) : undefined
  if (!only(meta, spec.extensions) || !only(ext, Object.keys(spec.metadata)) || !Object.entries(ext).every(([k, v]) => spec.metadata[k]!(v))) return
  // §3.2.2: returnImmediately true "returns immediately after creating the task, even if processing is still in progress"
  if (!fields(c, DEFINED.configuration, ['returnImmediately', 'acceptedOutputModes', 'historyLength']) || (c.returnImmediately !== undefined && typeof c.returnImmediately !== 'boolean') || !history(c.historyLength)) return
  if (c.acceptedOutputModes !== undefined && !texts(c.acceptedOutputModes, 8)) return
  const metadata = m.metadata === undefined || preferred === undefined ? {} : { metadata: { [preferred]: structuredClone(ext) } }
  const configuration = {
    historyLength: 0, ...(c.returnImmediately === true ? { returnImmediately: true } : {}),
    ...(c.acceptedOutputModes === undefined ? {} : { acceptedOutputModes: [...c.acceptedOutputModes] }),
  }
  const taskId = m.taskId === undefined ? {} : { taskId: m.taskId }
  return { jsonrpc: '2.0', id, method, params: { message: { messageId: m.messageId, role: 'ROLE_USER', parts: [{ text: part.text, mediaType: 'text/plain' }], ...taskId, ...metadata }, configuration } }
}

/**
 * A2A 1.0 §3.1.1 ContentTypeNotSupportedError: "A Media Type provided in the request's message
 * parts is not supported by the agent." The kit's executor reads text, so a well-formed part (one
 * of text, raw, url and data) is supported only as text/plain, and only when the card takes it.
 */
function unsupportedContent(params: unknown, takesText: boolean): boolean {
  const parts = isObj(params) && isObj(params.message) && Array.isArray(params.message.parts) ? params.message.parts : []
  return parts.some((p) => {
    if (!isObj(p) || ['text', 'raw', 'url', 'data'].filter((k) => p[k] !== undefined).length !== 1) return false
    if (p.mediaType !== undefined && typeof p.mediaType !== 'string') return false
    return p.text === undefined || (p.mediaType ?? 'text/plain') !== 'text/plain' || !takesText
  })
}

export type FrontDoorOptions = {
  port: number
  /** Each caller's bearer token; the first also answers the identity challenge. */
  tokens: string[]
  /** The card for the bound URL, built once at start: the bytes served are exactly these. */
  card: (url: string) => Json
  executor: AgentExecutor
  busy: () => boolean
  now?: () => number
  /** Defaults to no extension and no metadata. */
  request?: RequestSpec
  /** The identity proof's label; `a2a-mesh/v1` (the default) is the one `meshctl call` and `check` prove. */
  proofLabel?: string
  /** The largest request body in bytes, JSON escapes included: 16 KiB (BODY_MAX) when not given. */
  bodyMax?: number
}
export type FrontDoor = { port: number; url: string; idleMs(): number; close(): Promise<void> }

export async function startFrontDoor(o: FrontDoorOptions): Promise<FrontDoor> {
  const now = o.now ?? Date.now
  const spec = o.request ?? { extensions: [], metadata: {} }
  const label = o.proofLabel ?? MESH_PROOF_LABEL
  const bodyMax = o.bodyMax ?? BODY_MAX
  const keys = o.tokens.map((t) => Buffer.from(t))
  let lastActivity = now()
  let host = ''
  let cardBytes = '{}'
  let takesText = false
  let transport: JsonRpcTransportHandler | undefined
  const store = new OwnedTaskStore()

  const reply = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body))
  }
  const rpcError = (res: ServerResponse, id: unknown, code: number, message: string): void =>
    reply(res, 200, { jsonrpc: '2.0', id: typeof id === 'string' || typeof id === 'number' ? id : null, error: rpcErrorObject(code, message) })
  const owner = (header: string | undefined): number => {
    const presented = Buffer.from(/^Bearer ([\x21-\x7E]+)$/.exec(header ?? '')?.[1] ?? '')
    return presented.length ? keys.findIndex((k) => k.length === presented.length && timingSafeEqual(k, presented)) : -1
  }
  const readBody = (req: IncomingMessage): Promise<string | undefined> => new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > bodyMax) resolve(undefined)
      else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(undefined))
    req.on('close', () => resolve(undefined))
  })

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.origin !== undefined) return reply(res, 403, { error: 'origin' })
    if (req.headers.host !== host) return reply(res, 403, { error: 'host' })
    // §8.6.1: the card's bytes are fixed at start, so a max-age and an ETag of those bytes
    if (req.method === 'GET' && pathOf(req.url) === CARD_PATH) return reply(res, 200, cardBytes, { ...cardHeaders(cardBytes), ...proofHeaders(req.headers['a2a-mesh-challenge'], o.tokens[0]!, label) })
    // §3.6.1: the version may come as a request parameter, `POST /?A2A-Version=1.0`
    if (req.method !== 'POST' || pathOf(req.url) !== '/') return reply(res, 404, { error: 'not found' })
    const who = owner(req.headers.authorization)
    if (who < 0) return reply(res, 401, { error: 'token' }, { 'www-authenticate': 'Bearer' })
    lastActivity = now()
    if (Number(req.headers['content-length'] ?? 0) > bodyMax) return reply(res, 413, { error: 'too large' }, { connection: 'close' })
    const body = await readBody(req)
    if (res.destroyed || res.headersSent) return
    if (body === undefined) return reply(res, 413, { error: 'too large' }, { connection: 'close' })
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return rpcError(res, null, -32700, 'Invalid JSON payload')
    }
    const id = isObj(parsed) ? parsed.id : null
    // §9.3 / JSON-RPC 2.0: a request that is not a Request object is -32600 (InvalidRequestError)
    if (!isObj(parsed) || parsed.jsonrpc !== '2.0' || typeof parsed.method !== 'string' || !requestId(id)) return rpcError(res, id, -32600, 'Request payload validation error')
    if (!VERSION_1_0.test(requestedVersion(req))) return rpcError(res, id, -32009, 'A2A-Version 1.0 is required')
    const method = parsed.method
    // §3.3.4: pushNotifications and extendedAgentCard are off on every kit card, so these "MUST return"
    // PushNotificationNotSupportedError and UnsupportedOperationError
    if (PUSH_CONFIG_METHODS.includes(method)) return rpcError(res, id, -32003, 'Push notifications are not supported')
    if (method === 'GetExtendedAgentCard') return rpcError(res, id, -32004, 'The extended agent card is not supported')
    if (!METHODS.includes(method)) return rpcError(res, id, -32601, 'Method not found')
    const sending = method === 'SendMessage' || method === 'SendStreamingMessage'
    if (sending && unsupportedContent(parsed.params, takesText)) return rpcError(res, id, -32005, 'Content type not supported: this agent takes text/plain')
    const request = rebuildRequest(parsed, spec)
    if (!request || !transport) return rpcError(res, id, -32602, 'Invalid params')
    // the SDK sees version 1.0, the card's, never a patch number
    const context = new ServerCallContext({ user: { isAuthenticated: true, userName: `token-${who}` }, requestedVersion: '1.0' })
    const continues = sending ? (request.params as { message: Json }).message.taskId : undefined
    if (typeof continues === 'string') {
      // §3.4.2: a taskId "MUST reference an existing task", else TaskNotFoundError; another token's
      // task is not found either (§3.3.2); one of this token's tasks is not continued (one call, one task)
      return (await store.load(continues, context))
        ? rpcError(res, id, -32004, 'One call is one task: a message cannot continue a task')
        : rpcError(res, id, -32001, 'Task not found')
    }
    const result = await transport.handle(request, context)
    if (!(Symbol.asyncIterator in result)) return reply(res, 200, result)
    // the first event before any header: an error there (SubscribeToTask on an unknown or finished
    // task, §3.1.6) is answered as a JSON-RPC error with its ErrorInfo, not inside a stream
    const events = result[Symbol.asyncIterator]()
    let next: IteratorResult<unknown>
    try {
      next = await events.next()
    } catch (error) {
      return reply(res, 200, { jsonrpc: '2.0', id: request.id, error: error instanceof A2AError ? toJsonRpcError(error) : { code: -32603, message: 'Internal error' } })
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    // a send is drained to the end even after the caller leaves: the SDK records the task's later
    // states only while its stream is read; a subscriber that leaves stops only its own stream (§3.5)
    try {
      for (; !next.done; next = await events.next()) {
        if (!res.destroyed) res.write(`data: ${JSON.stringify(next.value)}\n\n`)
        else if (method === 'SubscribeToTask') {
          await events.return?.(undefined)
          break
        }
      }
    } catch {
      if (!res.destroyed) res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'Internal error' } })}\n\n`)
    }
    res.end()
  }

  // Node enforces both timeouts only on its connection sweep, every 30 s by default
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, connectionsCheckingInterval: 1_000, maxHeaderSize: 16 * 1024 }, (req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) reply(res, 500, { error: 'internal' }); else res.end() })
  })
  server.maxConnections = MAX_CONNECTIONS
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => reject(new ConfigError(`cannot listen on 127.0.0.1:${o.port} (${error.code ?? 'error'})`)))
    server.listen(o.port, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  host = `127.0.0.1:${port}`
  const url = `http://${host}/`
  try {
    const card = o.card(url)
    cardBytes = JSON.stringify(card)
    takesText = Array.isArray(card.defaultInputModes) && card.defaultInputModes.includes('text/plain')
    transport = new JsonRpcTransportHandler(new DefaultRequestHandler(AgentCard.fromJSON(card), store, o.executor))
  } catch (error) {
    server.close()
    throw error
  }
  return {
    port, url,
    idleMs: () => (o.busy() ? 0 : now() - lastActivity),
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
