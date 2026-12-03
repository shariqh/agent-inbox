// The test-only harness in scripts/acts/ that runs the A2A project's conformance suite (ACTS) against
// both server paths: the test agent's tck-* behaviours (a stand-in run, never a model call), the
// proxy that serves an open default instance (the card without its security fields, every other
// request forwarded byte for byte with the server's token added), and the contract file.
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BEHAVIOURS, act, behaviourOf } from '../../../scripts/acts/test-agent.mjs'
import { isLoopback, openCard } from '../../../scripts/acts/proxy.mjs'
import { startHarness } from '../../../scripts/acts/launcher.mjs'
import type { Harness } from '../../../scripts/acts/launcher.mjs'

type Json = Record<string, any>
const CONTRACT = fileURLToPath(new URL('../../../scripts/acts/sut-behaviors.yaml', import.meta.url))
const TOKEN = 'itk-valid-token'
const TIMING = { longRunningMs: 300, cancelSafetyMs: 3000 }

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function call(url: string, o: { method?: string; path?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const u = new URL(o.path ?? '/', url)
  return new Promise((resolve, reject) => {
    const req = request({ host: u.hostname, port: u.port, method: o.method ?? 'POST', path: u.pathname, headers: { 'content-type': 'application/json', 'a2a-version': '1.0', ...o.headers } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => { body += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end(o.body)
  })
}
const rpc = async (url: string, method: string, params: Json, headers: Record<string, string> = {}): Promise<Json> =>
  JSON.parse((await call(url, { headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).body) as Json
let n = 0
const ask = (text: string, configuration?: Json): Json => ({ message: { messageId: `m${++n}`, role: 'ROLE_USER', parts: [{ text }] }, ...(configuration ? { configuration } : {}) })
const events = (body: string): Json[] => body.split('\n\n').filter(Boolean).map((chunk) => JSON.parse(chunk.replace(/^data: /, '')) as Json)

describe('the test agent', () => {
  it('reads the behaviour from the first word, to its end, so a longer name is never taken for a shorter one', () => {
    expect(behaviourOf('tck-cancel start')).toBe('tck-cancel')
    expect(behaviourOf('tck-artifact-file-url x')).toBe('tck-artifact-file-url')
    expect(behaviourOf('tck-cancelled')).toBe('tck-cancelled')
    expect(behaviourOf('tck-long-running')).toBe('tck-long-running')
    expect(behaviourOf('hello tck-cancel')).toBeUndefined()
    expect(behaviourOf('')).toBeUndefined()
  })

  it('implements exactly the declared behaviours, and the contract file declares exactly those', () => {
    expect([...BEHAVIOURS].sort()).toEqual(['tck-artifact-data', 'tck-artifact-text', 'tck-cancel', 'tck-complete-task', 'tck-long-running', 'tck-stream-basic', 'tck-task-failure'])
    const declared = [...readFileSync(CONTRACT, 'utf8').matchAll(/^\s*- prefix: "([^"]+)"/gm)].map((m) => m[1])
    expect(declared.sort()).toEqual([...BEHAVIOURS].sort())
  })

  it('completes, fails, waits and stops on a cancel as each behaviour says, and fails any other tck- name', async () => {
    const never = new AbortController().signal
    const states: string[] = []
    expect(await act('tck-complete-task hi', never, (s) => states.push(s), TIMING)).toEqual({ outcome: 'completed', text: 'TCK-COMPLETE-TASK HI' })
    expect(states).toEqual(['working'])
    expect(await act('plain text', never, () => {}, TIMING)).toEqual({ outcome: 'completed', text: 'PLAIN TEXT' })
    expect(await act('tck-artifact-data x', never, () => {}, TIMING)).toEqual({ outcome: 'completed', text: 'TCK-ARTIFACT-DATA X', data: { behaviour: 'tck-artifact-data', chars: 19 } })
    expect(await act('tck-task-failure x', never, () => {}, TIMING)).toEqual({ outcome: 'failed', reason: 'tck-task-failure' })
    expect(await act('tck-message-response x', never, () => {}, TIMING)).toEqual({ outcome: 'failed', reason: 'not-implemented: tck-message-response' })

    const started = Date.now()
    expect(await act('tck-long-running x', never, () => {}, TIMING)).toMatchObject({ outcome: 'completed' })
    expect(Date.now() - started).toBeGreaterThanOrEqual(TIMING.longRunningMs - 20)

    const cancel = new AbortController()
    const waiting = act('tck-cancel x', cancel.signal, () => {}, TIMING)
    cancel.abort()
    expect(await waiting).toEqual({ outcome: 'aborted' })
    expect(await act('tck-cancel x', never, () => {}, { ...TIMING, cancelSafetyMs: 50 })).toEqual({ outcome: 'failed', reason: 'cancel-timeout' })
  })
})

describe('the proxy', () => {
  it('serves the card open: no security fields or signatures, its interface at the proxy, nothing else changed', () => {
    const card = {
      name: 'x', supportedInterfaces: [{ url: 'http://127.0.0.1:1/', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
      capabilities: { streaming: true }, securitySchemes: { bearer: {} }, securityRequirements: [{ schemes: { bearer: { list: [] } } }], signatures: [{ protected: 'p', signature: 's' }],
    }
    const before = structuredClone(card)
    expect(openCard(card, 'http://127.0.0.1:2/')).toEqual({ name: 'x', supportedInterfaces: [{ url: 'http://127.0.0.1:2/', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }], capabilities: { streaming: true } })
    expect(card).toEqual(before)
  })

  it('takes loopback addresses only', () => {
    expect(['127.0.0.1', '::1', '::ffff:127.0.0.1'].map(isLoopback)).toEqual([true, true, true])
    expect(['192.168.1.4', '::ffff:10.0.0.1', '100.64.0.1', '', undefined].map(isLoopback)).toEqual([false, false, false, false, false])
  })
})

describe.each(['a', 'b'] as const)('path %s through the harness', (path) => {
  async function harness(): Promise<Harness> {
    const h = await startHarness({ paths: [path], token: TOKEN, timing: TIMING })
    cleanups.push(() => h.close())
    return h
  }

  it('the proxy serves an open card and forwards with the token; the server itself still requires it', async () => {
    const h = await harness()
    const { proxy, server } = h.suts[path]!
    const open = JSON.parse((await call(proxy, { method: 'GET', path: '/.well-known/agent-card.json' })).body) as Json
    const closed = JSON.parse((await call(server, { method: 'GET', path: '/.well-known/agent-card.json' })).body) as Json
    expect(open.securitySchemes).toBeUndefined()
    expect(open.securityRequirements).toBeUndefined()
    expect(open.supportedInterfaces).toEqual([{ url: proxy, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }])
    expect(closed.securitySchemes).toBeDefined()
    expect(closed.supportedInterfaces[0].url).toBe(server)

    expect((await rpc(proxy, 'SendMessage', ask('tck-complete-task hi'))).result.task.status.state).toBe('TASK_STATE_COMPLETED')
    expect((await call(server, { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: ask('tck-complete-task hi') }) })).status).toBe(401)
    expect((await rpc(server, 'SendMessage', ask('tck-complete-task hi'), { authorization: `Bearer ${TOKEN}` })).result.task.status.state).toBe('TASK_STATE_COMPLETED')
    // the body goes through as sent: the server itself answers a malformed one
    expect(JSON.parse((await call(proxy, { body: '{"jsonrpc":' })).body).error.code).toBe(-32700)
  })

  it('tck-task-failure ends FAILED with a status message; tck-artifact-data carries a data part; another tck- name fails', async () => {
    const { proxy } = (await harness()).suts[path]!
    const failed = (await rpc(proxy, 'SendMessage', ask('tck-task-failure trigger error'))).result.task
    expect(failed.status.state).toBe('TASK_STATE_FAILED')
    expect(failed.status.message.parts[0].text).toContain('tck-task-failure')
    const data = (await rpc(proxy, 'SendMessage', ask('tck-artifact-data structured'))).result.task
    expect(data.status.state).toBe('TASK_STATE_COMPLETED')
    expect(data.artifacts.flatMap((a: Json) => a.parts).some((p: Json) => p.data && typeof p.data === 'object')).toBe(true)
    expect((await rpc(proxy, 'SendMessage', ask('tck-multi-turn start'))).result.task.status.state).toBe('TASK_STATE_FAILED')
  })

  it('tck-long-running answers WORKING with returnImmediately, then completes', async () => {
    const { proxy } = (await harness()).suts[path]!
    const started = (await rpc(proxy, 'SendMessage', ask('tck-long-running start', { returnImmediately: true }))).result.task
    expect(['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING']).toContain(started.status.state)
    await vi.waitFor(async () => expect((await rpc(proxy, 'GetTask', { id: started.id })).result.status.state).toBe('TASK_STATE_COMPLETED'), { timeout: 5000, interval: 100 })
  })

  it('tck-cancel stays WORKING until CancelTask, which returns it CANCELED and frees the agent', async () => {
    const { proxy } = (await harness()).suts[path]!
    const started = (await rpc(proxy, 'SendMessage', ask('tck-cancel start', { returnImmediately: true }))).result.task
    expect(['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING']).toContain(started.status.state)
    const cancelled = (await rpc(proxy, 'CancelTask', { id: started.id })).result
    expect(cancelled).toMatchObject({ id: started.id, status: { state: 'TASK_STATE_CANCELED' } })
    expect((await rpc(proxy, 'SendMessage', ask('tck-complete-task next'))).result.task.status.state).toBe('TASK_STATE_COMPLETED')
  })

  it('tck-stream-basic streams through the proxy: the Task, WORKING, the artifact, then COMPLETED', async () => {
    const { proxy } = (await harness()).suts[path]!
    const res = await call(proxy, { body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'SendStreamingMessage', params: ask('tck-stream-basic go') }) })
    expect(res.headers['content-type']).toBe('text/event-stream')
    const results = events(res.body).map((e) => e.result as Json)
    expect(results[0]!.task).toBeDefined()
    expect(results.some((r) => r.statusUpdate?.status.state === 'TASK_STATE_WORKING')).toBe(true)
    expect(results.some((r) => r.artifactUpdate)).toBe(true)
    expect(results.at(-1)!.statusUpdate.status.state).toBe('TASK_STATE_COMPLETED')
  })
})
