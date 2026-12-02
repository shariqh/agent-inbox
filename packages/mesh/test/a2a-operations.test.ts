// The A2A 1.0 operations (specification release 1.0.1, https://a2a-protocol.org/latest/specification/)
// on both server paths, over real loopback HTTP: A, the hand-written server of unslop and
// unslop-code (src/a2a.ts), and B, @a2a-js/sdk behind the kit's front door (src/kit/front-door.ts),
// as the kit's echo agent and as web search serve it. Every operation of §3.1 is answered, by doing
// it or with the error the spec names; ListTasks (§3.1.4) and SubscribeToTask (§3.1.6) work; every
// A2A error carries its google.rpc.ErrorInfo (§9.5). A run whose text starts with "hold" waits
// until the test releases it or the task is cancelled; any other run completes at once.
import { createHash, randomUUID } from 'node:crypto'
import { request } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { OPERATIONS } from '../src/a2a-rpc.js'
import { startServer } from '../src/a2a.js'
import { echoCard } from '../src/examples/echo/agent.js'
import { createExecutor, startFrontDoor } from '../src/kit/index.js'
import type { Run } from '../src/kit/index.js'
import { unslopSkill } from '../src/skills.js'
import type { RunResult } from '../src/skills.js'
import { card as webSearchCard, createExecutor as webSearchExecutor, fixtureRun } from '../src/web-search/agent.js'
import type { Run as WebSearchRun } from '../src/web-search/agent.js'
import { startFrontDoor as startWebSearchDoor } from '../src/web-search/front-door.js'

type Json = Record<string, any>
const TOKEN = 'p7'.repeat(20)
const OTHER = 'q8'.repeat(20)
const ERROR_INFO = 'type.googleapis.com/google.rpc.ErrorInfo'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

/** A gate every held run waits on; released by the test or at cleanup. */
function gate(): { wait: (signal: AbortSignal) => Promise<void>; release: () => void } {
  let open = (): void => {}
  const opened = new Promise<void>((resolve) => { open = resolve })
  cleanups.push(() => open())
  return {
    wait: (signal) => Promise.race([opened, new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))]),
    release: () => open(),
  }
}

type Agent = { port: number; release: () => void }
type Path = { name: string; contextIdAccepted: boolean; start: () => Promise<Agent> }

const unslopResult = (text: string): RunResult => ({ code: 0, status: 'rewritten', text, rulesSha256: '', model: 'm', attempts: 1, calls: 1, hard: {}, warnings: [], ms: { queued: 0, load: 0, model: 1, check: 0 } })

const PATHS: Path[] = [
  {
    name: 'A, the hand-written server (unslop)', contextIdAccepted: true,
    start: async () => {
      const g = gate()
      const s = await startServer({
        host: '127.0.0.1', port: 0, tokens: [TOKEN, OTHER], version: '0.0.0-test',
        skill: unslopSkill({
          rules: () => ({ rulesSha256: '', bytes: 0, loadedAt: '' }),
          run: async (task, onState) => {
            if (task.text.startsWith('hold')) {
              onState('editing')
              await g.wait(task.signal!)
            }
            return unslopResult(task.text.toUpperCase())
          },
        }),
      })
      cleanups.push(() => s.close())
      return { port: s.port, release: g.release }
    },
  },
  {
    name: 'B, the kit front door (echo)', contextIdAccepted: false,
    start: async () => {
      const g = gate()
      const run: Run = async (input, _o, signal, onState) => {
        if (input.startsWith('hold')) {
          onState('working')
          await g.wait(signal)
        }
        return { state: 'completed', text: input.toUpperCase() }
      }
      const executor = createExecutor(run, () => {}, { artifact: 'echo' })
      const d = await startFrontDoor({ port: 0, tokens: [TOKEN, OTHER], card: (url) => echoCard(url, []), executor, busy: () => executor.open() > 0 })
      cleanups.push(() => d.close())
      return { port: d.port, release: g.release }
    },
  },
  {
    name: 'B, web search\'s front door', contextIdAccepted: false,
    start: async () => {
      const g = gate()
      const run: WebSearchRun = async (q, o, signal, on) => {
        if (q.startsWith('hold')) {
          on('searching')
          await g.wait(signal)
        }
        return fixtureRun(q, o, signal, () => {})
      }
      const executor = webSearchExecutor(run, () => {})
      const d = await startWebSearchDoor({ port: 0, tokens: [TOKEN, OTHER], card: (url) => webSearchCard(url, '0.0.0-test'), executor, busy: () => executor.open() > 0 })
      cleanups.push(() => d.close())
      return { port: d.port, release: g.release }
    },
  },
]

type Reply = { status: number; headers: IncomingHttpHeaders; body: string }
type CallOptions = { method?: string; path?: string; headers?: Record<string, string | undefined>; body?: string; onEvent?: (event: Json) => void; onResponse?: (close: () => void) => void }
function call(port: number, o: CallOptions = {}): Promise<Reply> {
  const headers: Record<string, string> = {}
  const all = { host: `127.0.0.1:${port}`, authorization: `Bearer ${TOKEN}`, 'a2a-version': '1.0', 'content-type': 'application/json', ...o.headers }
  for (const [k, v] of Object.entries(all)) if (v !== undefined) headers[k] = v
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: o.method ?? 'POST', path: o.path ?? '/', headers }, (res) => {
      let body = ''
      let seen = 0
      o.onResponse?.(() => req.destroy())
      res.setEncoding('utf8')
      res.on('data', (c: string) => {
        body += c
        const done = body.split('\n\n').slice(0, -1)
        for (const chunk of done.slice(seen)) o.onEvent?.(JSON.parse(chunk.replace(/^data: /, '')) as Json)
        seen = done.length
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
      res.on('error', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', (e) => (o.onResponse ? resolve({ status: 0, headers: {}, body: '' }) : reject(e)))
    req.end(o.body)
  })
}
const envelope = (method: string, params: unknown, id: unknown = 1): string => JSON.stringify({ jsonrpc: '2.0', id, method, params })
async function rpc(port: number, method: string, params: unknown, headers: Record<string, string | undefined> = {}): Promise<Json> {
  return JSON.parse((await call(port, { headers, body: envelope(method, params) })).body) as Json
}
const events = (body: string): Json[] => body.split('\n\n').filter(Boolean).map((chunk) => JSON.parse(chunk.replace(/^data: /, '')) as Json)
const ask = (text: string, message: Json = {}, configuration?: Json): Json => ({
  message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text }], ...message }, ...(configuration ? { configuration } : {}),
})
const asOther = { authorization: `Bearer ${OTHER}` }
/** The A2A error with its ErrorInfo entry (§9.5). */
const a2aError = (code: number, reason: string): Json => ({ code, message: expect.any(String), data: [{ '@type': ERROR_INFO, reason, domain: 'a2a-protocol.org' }] })
const TERMINAL = ['TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED', 'TASK_STATE_REJECTED']
async function finished(port: number, id: string): Promise<Json> {
  for (let i = 0; i < 300; i++) {
    const task = (await rpc(port, 'GetTask', { id })).result as Json
    if (TERMINAL.includes(task.status.state)) return task
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('task did not finish')
}
const held = async (port: number, text = 'hold'): Promise<string> => (await rpc(port, 'SendMessage', ask(text, {}, { returnImmediately: true }))).result.task.id as string
const done = async (port: number, text = 'hello', headers: Record<string, string> = {}): Promise<Json> => (await rpc(port, 'SendMessage', ask(text), headers)).result.task as Json
const list = async (port: number, params: Json, headers: Record<string, string> = {}): Promise<Json> => rpc(port, 'ListTasks', params, headers)

describe.each(PATHS)('$name', (path) => {
  describe('every operation of §3.1 is answered', () => {
    const params: Record<string, Json> = {
      SendMessage: ask('hello'), SendStreamingMessage: ask('hello'), GetTask: { id: randomUUID() }, ListTasks: {}, CancelTask: { id: randomUUID() },
      SubscribeToTask: { id: randomUUID() }, CreateTaskPushNotificationConfig: { taskId: randomUUID(), url: 'https://example.com/hook' },
      GetTaskPushNotificationConfig: { taskId: randomUUID(), id: 'p1' }, ListTaskPushNotificationConfigs: { taskId: randomUUID() },
      DeleteTaskPushNotificationConfig: { taskId: randomUUID(), id: 'p1' }, GetExtendedAgentCard: {},
    }
    it.each([...OPERATIONS])('%s does not answer -32601', async (method) => {
      const a = await path.start()
      const res = await call(a.port, { body: envelope(method, params[method]) })
      expect(res.status).toBe(200)
      const first = res.headers['content-type'] === 'text/event-stream' ? events(res.body)[0]! : JSON.parse(res.body) as Json
      expect(first.jsonrpc).toBe('2.0')
      expect(first.error?.code).not.toBe(-32601)
    })

    it('an unknown method, or an A2A 0.3 name, answers -32601 (§9.5)', async () => {
      const a = await path.start()
      expect((await rpc(a.port, 'DoSomethingUnsupported', {})).error).toEqual({ code: -32601, message: 'Method not found' })
      expect((await rpc(a.port, 'message/send', ask('hello'))).error.code).toBe(-32601)
      expect((await rpc(a.port, 'FooPushNotificationConfig', {})).error.code).toBe(-32601)
    })
  })

  describe('ListTasks (§3.1.4)', () => {
    it('lists nothing at first, with every response field present', async () => {
      const a = await path.start()
      expect((await list(a.port, {})).result).toEqual({ tasks: [], nextPageToken: '', pageSize: 50, totalSize: 0 })
    })

    it('lists one task without artifacts unless asked for, and never another caller\'s', async () => {
      const a = await path.start()
      const task = await done(a.port)
      const got = (await list(a.port, {})).result
      expect(got).toEqual({ tasks: [expect.objectContaining({ id: task.id, contextId: task.contextId, status: expect.objectContaining({ state: 'TASK_STATE_COMPLETED' }) })], nextPageToken: '', pageSize: 50, totalSize: 1 })
      expect(Object.keys(got.tasks[0])).not.toContain('artifacts')
      expect(Object.keys(got.tasks[0])).not.toContain('history')
      const withArtifacts = (await list(a.port, { includeArtifacts: true })).result.tasks[0]
      expect(withArtifacts.artifacts).toEqual(task.artifacts)
      expect((await list(a.port, { includeArtifacts: false })).result.tasks[0].artifacts).toBeUndefined()
      expect((await list(a.port, {}, asOther)).result).toEqual({ tasks: [], nextPageToken: '', pageSize: 50, totalSize: 0 })
      await done(a.port, 'theirs', asOther)
      expect((await list(a.port, {})).result.tasks.map((t: Json) => t.id)).toEqual([task.id])
    })

    it('pages by an opaque cursor at 1, 50 and 100, newest status first, the last token empty', async () => {
      const a = await path.start()
      for (let i = 0; i < 66; i++) await done(a.port, `task ${i}`)
      // only the last 64 finished tasks are kept
      const all = (await list(a.port, { pageSize: 100 })).result
      expect([all.tasks.length, all.nextPageToken, all.pageSize, all.totalSize]).toEqual([64, '', 100, 64])
      const keyed = all.tasks.map((t: Json) => [Date.parse(t.status.timestamp), t.id as string] as const)
      for (let i = 1; i < keyed.length; i++) {
        const [pt, pid] = keyed[i - 1]!
        const [t, id] = keyed[i]!
        expect(pt > t || (pt === t && pid > id), `row ${i} is out of order`).toBe(true)
      }
      const walk = async (pageSize: number): Promise<{ ids: string[]; pages: number }> => {
        const ids: string[] = []
        let pageToken: string | undefined
        let pages = 0
        do {
          const page = (await list(a.port, { pageSize, ...(pageToken ? { pageToken } : {}) })).result
          expect(page.pageSize).toBe(pageSize)
          expect(page.totalSize).toBe(64)
          expect(typeof page.nextPageToken).toBe('string')
          ids.push(...page.tasks.map((t: Json) => t.id))
          pageToken = page.nextPageToken
          pages++
        } while (pageToken)
        return { ids, pages }
      }
      const ids = all.tasks.map((t: Json) => t.id)
      expect(await walk(1)).toEqual({ ids, pages: 64 })
      expect(await walk(50)).toEqual({ ids, pages: 2 })
      expect((await list(a.port, {})).result.tasks).toHaveLength(50)
    })

    it('filters by contextId, status and statusTimestampAfter (inclusive), and takes historyLength', async () => {
      const a = await path.start()
      const first = await done(a.port, 'one')
      await new Promise((r) => setTimeout(r, 5))
      const second = await done(a.port, 'two')
      const id = await held(a.port)
      expect((await rpc(a.port, 'CancelTask', { id })).result.status.state).toBe('TASK_STATE_CANCELED')
      const ids = async (params: Json): Promise<string[]> => (await list(a.port, params)).result.tasks.map((t: Json) => t.id)
      expect(await ids({ contextId: first.contextId })).toEqual([first.id])
      expect(await ids({ status: 'TASK_STATE_CANCELED' })).toEqual([id])
      expect((await ids({ status: 'TASK_STATE_COMPLETED' })).sort()).toEqual([first.id, second.id].sort())
      expect(await ids({ status: 'TASK_STATE_WORKING' })).toEqual([])
      const secondNow = (await rpc(a.port, 'GetTask', { id: second.id })).result
      expect((await ids({ statusTimestampAfter: secondNow.status.timestamp })).sort()).toEqual([second.id, id].sort())
      expect(await ids({ statusTimestampAfter: '2999-01-01T00:00:00Z' })).toEqual([])
      for (const historyLength of [0, 3]) {
        const got = (await list(a.port, { historyLength })).result
        expect(got.totalSize).toBe(3)
        expect(JSON.stringify(got)).not.toContain('"history"')
      }
    })

    it.each([
      ['a cursor this server never issued', { pageToken: 'not a cursor' }],
      ['a base64url cursor of junk', { pageToken: Buffer.from('junk').toString('base64url') }],
      ['pageSize 0', { pageSize: 0 }], ['pageSize 101', { pageSize: 101 }], ['pageSize 1.5', { pageSize: 1.5 }], ['pageSize "10"', { pageSize: '10' }],
      ['an unknown status', { status: 'TASK_STATE_DONE' }], ['a timestamp that is not ISO 8601', { statusTimestampAfter: 'yesterday' }],
      ['historyLength -1', { historyLength: -1 }], ['includeArtifacts "yes"', { includeArtifacts: 'yes' }],
    ])('refuses %s with -32602', async (_name, params) => {
      const a = await path.start()
      await done(a.port)
      expect((await list(a.port, params)).error.code).toBe(-32602)
    })
  })

  describe('SubscribeToTask (§3.1.6)', () => {
    it('streams a running task: the Task first, then its updates, ending at the terminal state; two streams get the same events', async () => {
      const a = await path.start()
      const id = await held(a.port)
      await new Promise((r) => setTimeout(r, 20))
      const firsts: Array<() => void> = []
      const seen = [0, 1].map(() => {
        const got: Json[] = []
        let arrived = (): void => {}
        firsts.push(() => arrived())
        const first = new Promise<void>((resolve) => { arrived = resolve })
        const reply = call(a.port, { body: envelope('SubscribeToTask', { id }, 'sub-1'), onEvent: (e) => { got.push(e); arrived() } })
        return { got, first, reply }
      })
      await Promise.all(seen.map((s) => s.first))
      a.release()
      const [one, two] = await Promise.all(seen.map((s) => s.reply))
      expect(one!.headers['content-type']).toBe('text/event-stream')
      const results = events(one!.body)
      expect(events(two!.body)).toEqual(results)
      for (const e of results) {
        expect(Object.keys(e).sort()).toEqual(['id', 'jsonrpc', 'result'])
        expect([e.jsonrpc, e.id]).toEqual(['2.0', 'sub-1'])
        // §3.2.3: exactly one of task, message, statusUpdate, artifactUpdate
        expect(Object.keys(e.result)).toHaveLength(1)
      }
      expect(results[0]!.result.task).toMatchObject({ id, status: { state: expect.stringMatching(/SUBMITTED|WORKING/) } })
      const last = results.at(-1)!.result
      expect(last.statusUpdate).toMatchObject({ taskId: id, status: { state: 'TASK_STATE_COMPLETED' } })
      const artifact = results.find((e) => e.result.artifactUpdate)!.result.artifactUpdate
      expect(artifact).toMatchObject({ taskId: id, artifact: { parts: expect.any(Array) } })
    })

    it('closing one stream does not end another for the same task (§3.5)', async () => {
      const a = await path.start()
      const id = await held(a.port)
      let closeFirst = (): void => {}
      let firstArrived = (): void => {}
      const firstEvent = new Promise<void>((resolve) => { firstArrived = resolve })
      const dropped = call(a.port, { body: envelope('SubscribeToTask', { id }), onEvent: () => firstArrived(), onResponse: (close) => { closeFirst = close } })
      await firstEvent
      let secondArrived = (): void => {}
      const secondEvent = new Promise<void>((resolve) => { secondArrived = resolve })
      const kept = call(a.port, { body: envelope('SubscribeToTask', { id }), onEvent: () => secondArrived() })
      await secondEvent
      closeFirst()
      await dropped
      a.release()
      const results = events((await kept).body)
      expect(results.at(-1)!.result.statusUpdate.status.state).toBe('TASK_STATE_COMPLETED')
    })

    it('a finished task is UnsupportedOperationError (-32004); an unknown task and another caller\'s are TaskNotFoundError (-32001)', async () => {
      const a = await path.start()
      const task = await done(a.port)
      const ended = await call(a.port, { body: envelope('SubscribeToTask', { id: task.id }) })
      expect(ended.headers['content-type']).toBe('application/json')
      expect(JSON.parse(ended.body).error).toEqual(a2aError(-32004, 'UNSUPPORTED_OPERATION'))
      expect((await rpc(a.port, 'SubscribeToTask', { id: randomUUID() })).error).toEqual(a2aError(-32001, 'TASK_NOT_FOUND'))
      const id = await held(a.port)
      expect((await rpc(a.port, 'SubscribeToTask', { id }, asOther)).error).toEqual(a2aError(-32001, 'TASK_NOT_FOUND'))
    })
  })

  describe('refusals carry the code §3.3.4 / §9.5 name and an ErrorInfo', () => {
    it('the extended agent card is UnsupportedOperationError (-32004)', async () => {
      const a = await path.start()
      expect((await rpc(a.port, 'GetExtendedAgentCard', {})).error).toEqual(a2aError(-32004, 'UNSUPPORTED_OPERATION'))
    })

    it.each(['CreateTaskPushNotificationConfig', 'GetTaskPushNotificationConfig', 'ListTaskPushNotificationConfigs', 'DeleteTaskPushNotificationConfig'])('%s is PushNotificationNotSupportedError (-32003)', async (method) => {
      const a = await path.start()
      expect((await rpc(a.port, method, { taskId: randomUUID(), id: 'p1' })).error).toEqual(a2aError(-32003, 'PUSH_NOTIFICATION_NOT_SUPPORTED'))
    })

    it('a message naming a task: unknown or another caller\'s is -32001, this caller\'s is -32004 (§3.4.2, §3.3.2)', async () => {
      const a = await path.start()
      const mine = await done(a.port)
      const theirs = await done(a.port, 'theirs', asOther)
      const running = await held(a.port)
      for (const method of ['SendMessage', 'SendStreamingMessage']) {
        expect((await rpc(a.port, method, ask('again', { taskId: randomUUID() }))).error).toEqual(a2aError(-32001, 'TASK_NOT_FOUND'))
        expect((await rpc(a.port, method, ask('again', { taskId: theirs.id }))).error).toEqual(a2aError(-32001, 'TASK_NOT_FOUND'))
        expect((await rpc(a.port, method, ask('again', { taskId: mine.id }))).error).toEqual(a2aError(-32004, 'UNSUPPORTED_OPERATION'))
        expect((await rpc(a.port, method, ask('again', { taskId: running }))).error).toEqual(a2aError(-32004, 'UNSUPPORTED_OPERATION'))
      }
    })

    it('a part whose media type the card does not take is ContentTypeNotSupportedError (-32005)', async () => {
      const a = await path.start()
      for (const method of ['SendMessage', 'SendStreamingMessage']) {
        for (const part of [{ data: { q: 'a' } }, { data: { q: 'a' }, mediaType: 'image/png' }, { text: 'a', mediaType: 'image/png' }, { url: 'https://example.com/a.png', mediaType: 'image/png' }, { raw: 'aGk=', mediaType: 'application/octet-stream' }]) {
          expect((await rpc(a.port, method, ask('x', { parts: [part] }))).error, JSON.stringify(part)).toEqual(a2aError(-32005, 'CONTENT_TYPE_NOT_SUPPORTED'))
        }
      }
    })

    it('a wrong version, an unknown task and a finished task\'s cancel carry their ErrorInfo too', async () => {
      const a = await path.start()
      expect((await rpc(a.port, 'SendMessage', ask('hello'), { 'a2a-version': '0.3' })).error).toEqual(a2aError(-32009, 'VERSION_NOT_SUPPORTED'))
      expect((await rpc(a.port, 'GetTask', { id: randomUUID() })).error).toEqual(a2aError(-32001, 'TASK_NOT_FOUND'))
      expect((await rpc(a.port, 'CancelTask', { id: randomUUID() })).error).toEqual(a2aError(-32001, 'TASK_NOT_FOUND'))
      const task = await done(a.port)
      expect((await rpc(a.port, 'CancelTask', { id: task.id })).error).toEqual(a2aError(-32002, 'TASK_NOT_CANCELABLE'))
    })
  })

  describe('the other MUSTs of the audit', () => {
    it('a malformed envelope is -32600 (§9.3, G9)', async () => {
      const a = await path.start()
      const res = async (body: Json): Promise<Json> => JSON.parse((await call(a.port, { body: JSON.stringify(body) })).body) as Json
      expect((await res({ jsonrpc: '2.0', id: 1, params: ask('hello') })).error.code).toBe(-32600)
      expect((await res({ jsonrpc: '1.0', id: 1, method: 'SendMessage', params: ask('hello') })).error.code).toBe(-32600)
      expect((await res({ jsonrpc: '2.0', id: 1, method: 7, params: ask('hello') })).error.code).toBe(-32600)
    })

    it('takes every id JSON-RPC 2.0 allows: a string, any number, or null (§9.1)', async () => {
      const a = await path.start()
      const ask = async (id: unknown): Promise<Json> => JSON.parse((await call(a.port, { body: JSON.stringify({ jsonrpc: '2.0', id, method: 'GetTask', params: { id: 'no-such-task' } }) })).body) as Json
      for (const id of ['x', '', 0, -1, null]) {
        const answer = await ask(id)
        expect([id, answer.id, answer.error.code]).toEqual([id, id, -32001])
      }
      // a fractional id, which JSON-RPC says a client SHOULD NOT send: the hand-written server takes it, the kit's door refuses the request
      expect((await ask(1.5)).error.code).toBe(path.contextIdAccepted ? -32001 : -32600)
    })

    it('takes the version as a request parameter when no header is sent (§3.6.1, G12)', async () => {
      const a = await path.start()
      const served = await call(a.port, { path: '/?A2A-Version=1.0', headers: { 'a2a-version': undefined }, body: envelope('SendMessage', ask('hello')) })
      expect(JSON.parse(served.body).result.task.status.state).toBe('TASK_STATE_COMPLETED')
      const old = await call(a.port, { path: '/?A2A-Version=0.3', headers: { 'a2a-version': undefined }, body: envelope('SendMessage', ask('hello')) })
      expect(JSON.parse(old.body).error.code).toBe(-32009)
      const none = await call(a.port, { headers: { 'a2a-version': undefined }, body: envelope('SendMessage', ask('hello')) })
      expect(JSON.parse(none.body).error.code).toBe(-32009)
    })

    it('a message needs a messageId and parts of exactly one kind (§4.1.4, §4.1.6, G13)', async () => {
      const a = await path.start()
      expect((await rpc(a.port, 'SendMessage', { message: { role: 'ROLE_USER', parts: [{ text: 'hello' }] } })).error.code).toBe(-32602)
      expect((await rpc(a.port, 'SendMessage', ask('x', { messageId: '' }))).error.code).toBe(-32602)
      expect((await rpc(a.port, 'SendMessage', ask('x', { parts: [{ text: 'a', data: { q: 'a' } }] }))).error.code).toBe(-32602)
      expect((await rpc(a.port, 'SendMessage', ask('x', { parts: [{ mediaType: 'text/plain' }] }))).error.code).toBe(-32602)
    })

    it('a contextId is kept as sent or refused with -32602, never replaced (§3.4.1, G6)', async () => {
      const a = await path.start()
      const kept = await rpc(a.port, 'SendMessage', ask('hello', { contextId: 'ctx-1' }))
      if (path.contextIdAccepted) expect(kept.result.task.contextId).toBe('ctx-1')
      else expect(kept.error.code).toBe(-32602)
      for (const contextId of ['c'.repeat(129), 7, '']) {
        expect((await rpc(a.port, 'SendMessage', ask('hello', { contextId }))).error.code).toBe(-32602)
      }
    })

    it('returnImmediately: true answers before the task ends; GetTask then sees it complete (§3.2.2, G7)', async () => {
      const a = await path.start()
      const sent = await rpc(a.port, 'SendMessage', ask('hold on', {}, { returnImmediately: true }))
      expect(sent.result.task.status.state).toMatch(/SUBMITTED|WORKING/)
      a.release()
      expect((await finished(a.port, sent.result.task.id)).status.state).toBe('TASK_STATE_COMPLETED')
      expect((await rpc(a.port, 'SendMessage', ask('hello', {}, { returnImmediately: false }))).result.task.status.state).toBe('TASK_STATE_COMPLETED')
    })

    it('takes historyLength on GetTask and on a send, and returns no history (§3.2.4, G8)', async () => {
      const a = await path.start()
      const sent = await rpc(a.port, 'SendMessage', ask('hello', {}, { historyLength: 2 }))
      expect(sent.result.task.status.state).toBe('TASK_STATE_COMPLETED')
      for (const historyLength of [0, 5]) {
        const got = await rpc(a.port, 'GetTask', { id: sent.result.task.id, historyLength })
        expect(got.result.id).toBe(sent.result.task.id)
        expect(got.result.history).toBeUndefined()
      }
      expect((await rpc(a.port, 'GetTask', { id: sent.result.task.id, historyLength: -1 })).error.code).toBe(-32602)
    })

    it('cancelling a cancelled task returns it (§3.3.1, G16)', async () => {
      const a = await path.start()
      const id = await held(a.port)
      expect((await rpc(a.port, 'CancelTask', { id })).result.status.state).toBe('TASK_STATE_CANCELED')
      expect((await rpc(a.port, 'CancelTask', { id })).result).toMatchObject({ id, status: { state: 'TASK_STATE_CANCELED' } })
    })

    it('serves the card with a max-age and an ETag of its bytes (§8.6.1, G17)', async () => {
      const a = await path.start()
      const res = await call(a.port, { method: 'GET', path: '/.well-known/agent-card.json', headers: { authorization: undefined } })
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toMatch(/max-age=\d+/)
      expect(res.headers.etag).toBe(`"${createHash('sha256').update(res.body).digest('hex')}"`)
    })
  })
})
