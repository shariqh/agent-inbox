// Run records (cards view V5 §5.3-§5.6, §8 slice V5a): the meshctl entry appends one record
// per client run under <mesh dir>/mesh/runs/. Real temp dirs, real child processes for the
// signals and the concurrent appends, fake agents on loopback; no fs mocks.
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { runClient, runMeshctl } from '../src/meshctl.js'
import { appendRun, readRuns } from '../src/mesh-runs.js'
import type { RunCollector } from '../src/mesh-runs.js'
import { requestKey } from '../src/request-post-client.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

type Json = Record<string, any>
const REPO = new URL('..', import.meta.url).pathname
const TSX = pathToFileURL(join(REPO, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href
const MESHCTL = join(REPO, 'src', 'meshctl.ts')
const FIX = join(REPO, 'test', 'fixtures', 'a2a-request-post')
const fixture = (rel: string): Json => JSON.parse(readFileSync(join(FIX, rel), 'utf8'))
const UNSLOP_CARD = {
  name: 'unslop', skills: [{ id: 'unslop' }], supportedInterfaces: [{ url: 'http://127.0.0.1/', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  capabilities: { extensions: [{ uri: 'urn:agent-inbox:ext:unslop:v1', params: { api: 1 } }] },
}
// each input carries its own canary; none may reach a runs file (§5.5)
const C = {
  draft: 'canary-draft-q1', brief: 'canary-brief-q2', title: 'canary-title-q3', url: 'https://canary-url-q4.example/x', page: 'https://www.notion.so/canary-page-q5',
  human: 'canary-human-q6', failure: 'canary-failure-q7', detail: 'canary-detail-q8', error: 'canary-error-q9',
}

const servers: Server[] = []
const children: ChildProcess[] = []
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  for (const s of servers.splice(0)) {
    s.closeAllConnections()
    await new Promise((done) => s.close(done))
  }
  removeScratchDirs()
})

const UNSLOP_TOKEN = 'u'.repeat(64)
/** A fake agent; with `prove` it answers unslop's identity challenge (#492) as the agent does. */
async function serve(onPost: (body: Json, res: ServerResponse) => void, card: unknown, prove = true): Promise<{ port: number; posted: Promise<void> }> {
  let posted!: () => void
  const seen = new Promise<void>((done) => { posted = done })
  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const nonce = req.headers['a2a-mesh-challenge']
      const proof = prove && typeof nonce === 'string' ? { 'a2a-mesh-proof': createHmac('sha256', UNSLOP_TOKEN).update(`unslop/v1\n${nonce}`).digest('base64url') } : {}
      if (req.method === 'GET') return void res.writeHead(200, { 'content-type': 'application/json', ...proof }).end(JSON.stringify(card))
      posted()
      onPost(JSON.parse(Buffer.concat(chunks).toString('utf8')), res)
    })
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { port: (server.address() as AddressInfo).port, posted: seen }
}

/** A fake unslop agent: one working event, then (after 120 ms) the final task, or nothing ('hold'). */
const unslopAgent = (final: { state: string; data: Json } | 'hold', card: unknown = UNSLOP_CARD, prove = true) => serve((body, res) => {
  const event = (task: Json): void => void res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { task } })}\n\n`)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  event({ id: 'task-7', status: { state: 'TASK_STATE_WORKING' } })
  if (final === 'hold') return
  setTimeout(() => {
    const done = final.state === 'TASK_STATE_COMPLETED'
    event({
      id: 'task-7', status: { state: final.state, ...(done ? {} : { message: { parts: [{ text: 'no' }, { data: final.data }] } }) },
      ...(done ? { artifacts: [{ parts: [{ text: `edited ${C.draft}` }, { data: final.data }] }] } : {}),
    })
    res.end()
  }, 120)
}, card, prove)

/** A fake request-post service answering with `data` (or an R1 fixture's response). */
const requestPostService = (answer: (body: Json) => Json, card: unknown = fixture('card.json')) => serve((body, res) => {
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...answer(body), id: body.id }))
}, card)
const completed = (data: Json): Json => ({ jsonrpc: '2.0', result: { task: { id: 't', status: { state: 'TASK_STATE_COMPLETED' }, artifacts: [{ parts: [{ text: 'ok' }, { data }] }] } } })
const rejected = (data: Json): Json => ({ jsonrpc: '2.0', result: { task: { id: 't', status: { state: 'TASK_STATE_REJECTED', message: { parts: [{ text: `no ${C.error}` }, { data }] } } } } })

function privateFile(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
  writeFileSync(path, text)
  chmodSync(path, 0o600)
}

/** A mesh dir as enable --apply leaves it, with `agents` as given. */
function meshHome(agents: Json): string {
  const dir = scratchDir('runs-')
  writeFileSync(join(dir, 'mesh.json'), JSON.stringify({ schema: 1, agents }))
  privateFile(join(dir, 'mesh', 'tokens', 'unslop'), `${UNSLOP_TOKEN}\n`)
  privateFile(join(dir, 'mesh', 'tokens', 'request-post'), `${'r'.repeat(40)}\n`)
  return dir
}

async function client(command: 'unslop' | 'request-post', dir: string, args: string[], input = 'x', o: { out?: (t: string) => void } = {}) {
  const out: string[] = []
  const err: string[] = []
  const before = Date.now()
  const code = await runClient(command, args, {
    env: { AGENT_INBOX_MESH_DIR: dir }, home: '/nonexistent-home', stdin: Readable.from([Buffer.from(input)]),
    out: o.out ?? ((t) => out.push(t)), err: (t) => err.push(t),
  })
  return { code, out: out.join(''), err: err.join(''), before, after: Date.now() }
}

const runsDir = (dir: string): string => join(dir, 'mesh', 'runs')
/** Every byte under runs/, every file's name included. */
function runBytes(dir: string): string {
  if (!existsSync(runsDir(dir))) return ''
  return readdirSync(runsDir(dir)).map((name) => `${name}\n${lstatSync(join(runsDir(dir), name)).isFile() ? readFileSync(join(runsDir(dir), name), 'latin1') : ''}`).join('\n')
}
function records(dir: string): Json[] {
  if (!existsSync(runsDir(dir))) return []
  return readdirSync(runsDir(dir)).filter((n) => n.endsWith('.jsonl')).flatMap((n) => readFileSync(join(runsDir(dir), n), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
}
const localDate = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const daysAgo = (n: number): string => { const d = new Date(); return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).getTime()) }
const COMMON = ['v', 'id', 'agent', 'op', 'at', 'ms', 'exit', 'outcome']

describe('unslop: one record per exit (§5.3, §5.4)', () => {
  const RESULT = {
    rulesSha256: '3f9a1c0e7b22'.padEnd(64, '0'), model: 'chat-long', attempts: 1, hard: {}, ms: { queued: 1, load: 0, model: 90, check: 4 },
    warnings: [{ class: 'may', detail: C.detail }], failures: [{ class: 'numbers', kind: 'lost', lost: [C.failure], added: [] }],
  }
  const cases: Array<[string, { state: string; data: Json } | null, number, Json]> = [
    ['rewritten', { state: 'TASK_STATE_COMPLETED', data: { ...RESULT, code: 0, status: 'rewritten' } }, 0,
      { outcome: 'ok', status: 'rewritten', attempts: 1, model: 'chat-long', rules: '3f9a1c0e7b22', timing: { queued: 1, load: 0, model: 90, check: 4 }, warnings: ['may'], task: 'task-7' }],
    ['kept', { state: 'TASK_STATE_COMPLETED', data: { ...RESULT, code: 10, status: 'kept-original', reason: 'fidelity' } }, 10, { outcome: 'kept-original', reason: 'fidelity', status: 'kept-original' }],
    ['screen', { state: 'TASK_STATE_REJECTED', data: { ...RESULT, code: 11, status: 'rejected', reason: 'screen', screen: ['email', 'customer-path'] } }, 11,
      { outcome: 'refused', reason: 'screen', classes: ['email', 'customer-path'] }],
    ['busy', { state: 'TASK_STATE_REJECTED', data: { code: 12, status: 'busy', reason: 'queue-full', retryAfterMs: 1 } }, 12, { outcome: 'busy', reason: 'queue-full', status: 'busy' }],
    ['failed', { state: 'TASK_STATE_FAILED', data: { ...RESULT, code: 13, status: 'failed', reason: 'unreachable' } }, 13, { outcome: 'failed', reason: 'unreachable' }],
    ['card mismatch', null, 14, { outcome: 'unavailable' }],
  ]
  for (const [name, final, exit, fields] of cases) {
    it(`${name}: exit ${exit}, one record with the end time and the duration, no text`, async () => {
      const agent = await unslopAgent(final ?? 'hold', final ? UNSLOP_CARD : { ...UNSLOP_CARD, capabilities: {} })
      const dir = meshHome({ unslop: { endpoint: `http://127.0.0.1:${agent.port}` } })
      const draft = `A public draft about ${C.draft}.\n`
      const r = await client('unslop', dir, ['--kind', 'docs', '--report', join(scratchDir('report-'), 'r.json')], draft)
      expect(r.code, r.err).toBe(exit)
      const [rec, ...more] = records(dir)
      expect(more).toEqual([])
      expect(rec).toMatchObject({ v: 1, agent: 'unslop', op: 'docs', exit, bytesIn: Buffer.byteLength(draft), ...fields })
      expect(Object.keys(rec!)).toEqual(expect.arrayContaining(COMMON))
      expect(rec!.id).toMatch(/^[a-z2-7]{10}$/)
      const at = Date.parse(rec!.at)
      expect(at).toBeGreaterThanOrEqual(r.before)
      expect(at).toBeLessThanOrEqual(r.after)
      expect(at - rec!.ms).toBeGreaterThanOrEqual(r.before)
      if (final) expect(rec!.ms).toBeGreaterThanOrEqual(100)
      expect(readdirSync(runsDir(dir))).toEqual([`unslop-${localDate(at)}.jsonl`])
      expect(mode(runsDir(dir))).toBe('700')
      expect(mode(join(runsDir(dir), readdirSync(runsDir(dir))[0]!))).toBe('600')
      const bytes = runBytes(dir)
      for (const canary of [C.draft, C.failure, C.detail, 'canary', 'u'.repeat(16)]) expect(bytes).not.toContain(canary)
    })
  }

  it('another process on the port (#492): exit 14, one unavailable record, and nothing reached it', async () => {
    const squatter = await unslopAgent({ state: 'TASK_STATE_COMPLETED', data: { ...RESULT, code: 0, status: 'rewritten' } }, UNSLOP_CARD, false)
    const dir = meshHome({ unslop: { endpoint: `http://127.0.0.1:${squatter.port}` } })
    const draft = `A public draft about ${C.draft}.\n`
    const r = await client('unslop', dir, ['--kind', 'docs'], draft)
    expect([r.code, r.out], r.err).toEqual([14, ''])
    expect(r.err).toContain('another process holds the unslop port')
    expect(await Promise.race([squatter.posted.then(() => 'posted'), new Promise((done) => setTimeout(() => done('nothing'), 50))])).toBe('nothing')
    const [rec, ...more] = records(dir)
    expect(more).toEqual([])
    expect(rec).toEqual({ v: 1, id: expect.any(String), agent: 'unslop', op: 'docs', at: expect.any(String), ms: expect.any(Number), exit: 14, outcome: 'unavailable', bytesIn: Buffer.byteLength(draft) })
    const bytes = runBytes(dir)
    for (const canary of [C.draft, 'canary', 'u'.repeat(16)]) expect(bytes).not.toContain(canary)
  })

  it('an internal error after the key is armed exits 13 with one failed/internal record', async () => {
    const agent = await unslopAgent({ state: 'TASK_STATE_COMPLETED', data: { ...RESULT, code: 0, status: 'unchanged' } })
    const dir = meshHome({ unslop: { endpoint: `http://127.0.0.1:${agent.port}` } })
    const r = await client('unslop', dir, ['--kind', 'pr'], 'draft', { out: () => { throw new Error('boom') } })
    expect([r.code, r.err.split('\n').at(-2)]).toEqual([13, 'unslop: failed (internal error). Edit it in-session.'])
    expect(records(dir)).toEqual([expect.objectContaining({ op: 'pr', exit: 13, outcome: 'failed', reason: 'internal', status: 'unchanged' })])
  })
})

describe('unslop-code: counts and classes only, never a path or text (#652)', () => {
  // what the agent's data part holds: paths, line numbers, suggestion kinds, fractional timings
  const DATA = {
    code: 0, status: 'cleaned', model: 'coder-next', calls: 3, tokens: { in: 151_000, out: 61_000 }, ms: { queued: 4.4, load: 0, model: 812.6 },
    files: [{ path: 'src/canary-path-q10.ts', status: 'cleaned', removed: [3, 4], dropped: [], suggestions: [{ line: 9, kind: 'cast' }] }],
  }
  const armed = (more: RunCollector = {}): RunCollector => ({ armed: Date.now() - 50, op: 'clean', task: 'task-9', data: DATA, files: 1, bytesIn: 2048, removed: 2, suggestions: 1, ...more })

  it('records the op, the counts, the status, the model, whole-millisecond timings, and what the run spent', () => {
    const dir = scratchDir('runs-code-')
    mkdirSync(join(dir, 'mesh'), { mode: 0o700 })
    appendRun(dir, 'unslop-code', armed(), { exit: 0 })
    const [r] = records(dir)
    expect(Object.keys(r!).sort()).toEqual([...COMMON, 'task', 'status', 'files', 'bytesIn', 'removed', 'suggestions', 'model', 'timing', 'calls', 'tokensIn', 'tokensOut'].sort())
    expect(r).toMatchObject({
      agent: 'unslop-code', op: 'clean', exit: 0, outcome: 'ok', status: 'cleaned', files: 1, bytesIn: 2048, removed: 2, suggestions: 1, model: 'coder-next', timing: { queued: 4, load: 0, model: 813 },
      calls: 3, tokensIn: 151_000, tokensOut: 61_000,
    })
    expect(readdirSync(runsDir(dir))).toEqual([`unslop-code-${localDate(Date.now())}.jsonl`])
    expect(runBytes(dir)).not.toMatch(/canary|\.ts|cast/)
    // the reader takes it back under its own name only
    expect(readRuns(dir, 'unslop-code', Date.now()).runs).toHaveLength(1)
    expect(readRuns(dir, 'unslop', Date.now()).runs).toHaveLength(0)
  })

  it('each exit has its outcome; a status or op of the other agent is dropped or refused', () => {
    const dir = scratchDir('runs-code-')
    mkdirSync(join(dir, 'mesh'), { mode: 0o700 })
    for (const [exit, outcome] of [[11, 'refused'], [12, 'busy'], [13, 'failed'], [14, 'unavailable']] as const) {
      appendRun(dir, 'unslop-code', armed({ data: { ...DATA, status: 'rejected' } }), { exit })
      expect(records(dir).at(-1)).toMatchObject({ exit, outcome })
    }
    // exit 10 is unslop's word only: no record
    appendRun(dir, 'unslop-code', armed(), { exit: 10 })
    expect(records(dir)).toHaveLength(4)
    // unslop's status word and a kind as the op are not unslop-code's
    appendRun(dir, 'unslop-code', armed({ data: { ...DATA, status: 'rewritten', ms: { queued: 1, load: 2, model: 3, check: 4 } } }), { exit: 0 })
    expect(records(dir).at(-1)).not.toHaveProperty('status')
    expect(records(dir).at(-1)!.timing).toEqual({ queued: 1, load: 2, model: 3 })
    appendRun(dir, 'unslop-code', armed({ op: 'pr' }), { exit: 0 })
    expect(records(dir)).toHaveLength(5)
    // and unslop keeps its own: cleaned is not one of its words
    appendRun(dir, 'unslop', { armed: Date.now(), op: 'pr', data: { status: 'cleaned' } }, { exit: 0 })
    const unslop = records(dir).filter((r) => r.agent === 'unslop')
    expect(unslop).toHaveLength(1)
    expect(unslop[0]).toMatchObject({ outcome: 'ok' })
    expect(unslop[0]).not.toHaveProperty('status')
  })

  it('what a run spent: both model agents record calls and tokens; a bad count is left out; no other agent records them', () => {
    const dir = scratchDir('runs-spent-')
    mkdirSync(join(dir, 'mesh'), { mode: 0o700 })
    appendRun(dir, 'unslop', { armed: Date.now(), op: 'pr', data: { status: 'rewritten', calls: 2, tokens: { in: 900, out: 0 } } }, { exit: 0 })
    expect(records(dir).at(-1)).toMatchObject({ agent: 'unslop', calls: 2, tokensIn: 900, tokensOut: 0 })
    // the limits: 100 000 calls, 10^12 tokens each way, safe integers of 0 or more
    appendRun(dir, 'unslop-code', armed({ data: { ...DATA, calls: 100_000, tokens: { in: 1e12, out: 1e12 } } }), { exit: 0 })
    expect(records(dir).at(-1)).toMatchObject({ calls: 100_000, tokensIn: 1e12, tokensOut: 1e12 })
    for (const [calls, tokens] of [
      [100_001, { in: 1e12 + 1, out: -1 }], [-1, { in: 1.5, out: '7' }], [2.5, null], ['3', { in: Number.MAX_SAFE_INTEGER + 2, out: Infinity }], [undefined, undefined],
    ] as const) {
      appendRun(dir, 'unslop-code', armed({ data: { ...DATA, calls, tokens } }), { exit: 0 })
      const r = records(dir).at(-1)!
      expect(r, JSON.stringify([calls, tokens])).toMatchObject({ outcome: 'ok', status: 'cleaned' })
      for (const key of ['calls', 'tokensIn', 'tokensOut']) expect(r, `${key} ${JSON.stringify([calls, tokens])}`).not.toHaveProperty(key)
    }
    expect(records(dir)).toHaveLength(7)
    // request-post has no model: its record never carries them
    appendRun(dir, 'request-post', { armed: Date.now(), op: 'status', data: { phase: 'queued', calls: 1, tokens: { in: 1, out: 1 } } }, { exit: 0 })
    expect(records(dir).at(-1)).not.toHaveProperty('calls')
    expect(records(dir).at(-1)).not.toHaveProperty('tokensIn')
  })

  it('the reader skips and counts a record whose calls or tokens break their rule', () => {
    const dir = scratchDir('runs-spent-read-')
    const now = Date.now()
    const good = { v: 1, id: 'aaaaaaaaaa', agent: 'unslop-code', op: 'clean', at: new Date(now - 1000).toISOString(), ms: 5, exit: 0, outcome: 'ok', calls: 4, tokensIn: 10, tokensOut: 2 }
    const bad = [{ calls: -1 }, { calls: 100_001 }, { tokensIn: 0.5 }, { tokensOut: 1e12 + 1 }, { tokensIn: '10' }, { calls: null }]
      .map((over, i) => JSON.stringify({ ...good, id: `b${'a'.repeat(8)}${'abcdef'[i]}`, ...over }))
    privateFile(join(runsDir(dir), `unslop-code-${localDate(now)}.jsonl`), [JSON.stringify(good), ...bad, ''].join('\n'))
    const read = readRuns(dir, 'unslop-code', now)
    expect(read.runs).toEqual([good])
    expect(read.skipped).toBe(6)
  })
})

describe('request-post: one record per exit, and never a key, title or URL (§5.4, §5.5)', () => {
  const FILE = ['file', '--brand', 'example-brand', '--channels', 'x-standalone,blog', '--title', C.title, '--slug', 'canary-slug-q10', '--source-url', C.url]
  const fixtureData = (rel: string): Json => { const t = fixture(rel).response.result.task; return (t.artifacts?.[0] ?? t.status.message).parts.find((p: Json) => p.data).data }
  const cases: Array<[string, string[], Json, number, Json]> = [
    ['filed', FILE, completed({ ...fixtureData('file/02-created-social.json'), url: C.page, pageId: C.page }), 0,
      { op: 'file', outcome: 'ok', created: true, phase: 'queued', channels: ['x-standalone', 'blog'], brand: 'example-brand' }],
    ['refused fields', FILE, rejected(fixtureData('file/04-refused-invalid.json')), 11, { outcome: 'refused', reason: 'invalid', fields: ['category', 'sourceUrl'] }],
    ['refused screen', FILE, rejected(fixtureData('file/05-refused-screen.json')), 11, { outcome: 'refused', reason: 'screen', classes: ['letter-shape', 'private-address'] }],
    ['busy', FILE, rejected(fixtureData('file/06-busy.json')), 12, { outcome: 'busy', reason: 'daily-budget' }],
    ['outcome unknown', FILE, { jsonrpc: '2.0', result: { task: { id: 't', status: { state: 'TASK_STATE_FAILED', message: { parts: [{ data: fixtureData('file/07-uncertain.json') }] } } } } }, 13,
      { outcome: 'unknown', reason: 'create-timeout' }],
    ['conflict', FILE, rejected({ ...fixtureData('file/08-conflict.json'), conflict: { url: C.page, phase: 'drafting' } }), 16, { outcome: 'conflict', reason: 'conflict' }],
    ['status', ['status', '--key', 'acme-secret-x'], completed({ ...fixtureData('status/awaiting-go.json'), humanAction: C.human, error: { text: C.error } }), 0,
      { op: 'status', outcome: 'ok', phase: 'awaiting-go' }],
  ]
  for (const [name, args, answer, exit, fields] of cases) {
    it(`${name}: exit ${exit}`, async () => {
      const service = await requestPostService(() => answer)
      const dir = meshHome({ 'request-post': { endpoint: `http://127.0.0.1:${service.port}` } })
      const r = await client('request-post', dir, args, `The brief ${C.brief}\n`)
      expect(r.code, r.err).toBe(exit)
      const [rec, ...more] = records(dir)
      expect(more).toEqual([])
      expect(rec).toMatchObject({ v: 1, agent: 'request-post', exit, ...fields })
      if (exit !== 0) expect(rec).not.toHaveProperty('brand')
      if (exit !== 0) expect(rec).not.toHaveProperty('channels')
      expect(Object.keys(rec!).filter((k) => !COMMON.includes(k)).every((k) => ['reason', 'classes', 'phase', 'created', 'throughGo', 'channels', 'brand', 'fields'].includes(k))).toBe(true)
      const bytes = runBytes(dir)
      for (const canary of ['canary', 'acme', 'notion', 'http', 'r'.repeat(16)]) expect(bytes, canary).not.toContain(canary)
      // a derived key leaves no 8-character run of itself, nor does the key the service echoes
      const derived = requestKey({ brand: 'example-brand', channels: ['x-standalone', 'blog'], title: C.title, slug: 'canary-slug-q10', sourceUrl: C.url })
      for (const key of [derived, 'orl6k5iwi7vpgauxx4btsaikxb']) {
        for (let i = 0; i + 8 <= key.length; i++) expect(bytes).not.toContain(key.slice(i, i + 8))
      }
    })
  }

  it('file --key acme-secret-x leaves no acme; a refused brand or channel is not kept, a card mismatch is unavailable', async () => {
    const service = await requestPostService(() => rejected({ code: 11, status: 'rejected', reason: 'invalid', fields: ['brand', 'channels'] }))
    const dir = meshHome({ 'request-post': { endpoint: `http://127.0.0.1:${service.port}` } })
    expect((await client('request-post', dir, ['file', '--brand', 'acme-typo', '--channels', 'linkedin', '--title', 't', '--key', 'acme-secret-x'], 'brief')).code).toBe(11)
    const bad = await requestPostService(() => ({}), { ...fixture('card.json'), skills: [] })
    const off = meshHome({ 'request-post': { endpoint: `http://127.0.0.1:${bad.port}` } })
    expect((await client('request-post', off, ['status', '--key', 'acme-secret-x'])).code).toBe(15)
    expect(records(dir)).toEqual([expect.objectContaining({ op: 'file', outcome: 'refused', fields: ['brand', 'channels'] })])
    expect(records(off)).toEqual([expect.objectContaining({ op: 'status', exit: 15, outcome: 'unavailable' })])
    for (const d of [dir, off]) expect(runBytes(d)).not.toMatch(/acme|linkedin/)
  })

  it('a missing token with the key present is 14 and unavailable; an internal error is failed/internal', async () => {
    const service = await requestPostService(() => completed(fixtureData('status/queued.json')))
    const dir = meshHome({ 'request-post': { endpoint: `http://127.0.0.1:${service.port}` } })
    const r = await client('request-post', dir, ['status', '--page-id', 'p1'], 'x', { out: () => { throw new Error('boom') } })
    expect(r.code).toBe(13)
    chmodSync(join(dir, 'mesh', 'tokens', 'request-post'), 0o644)
    expect((await client('request-post', dir, ['status', '--page-id', 'p1'])).code).toBe(14)
    expect(records(dir)).toEqual([
      expect.objectContaining({ op: 'status', exit: 13, outcome: 'failed', reason: 'internal', phase: 'queued' }),
      expect.objectContaining({ op: 'status', exit: 14, outcome: 'unavailable' }),
    ])
  })
})

describe('off and usage write nothing (§5.3)', () => {
  it('no key, a key whose endpoint fails its rule, and usage errors leave no runs folder', async () => {
    const cases: Array<[Json, 'unslop' | 'request-post', string[]]> = [
      [{}, 'unslop', ['--kind', 'docs']], [{ unslop: { endpoint: 'http://example.com:4420' } }, 'unslop', ['--kind', 'docs']],
      [{}, 'request-post', ['status', '--key', 'k']], [{ 'request-post': { endpoint: 'https://example.com' } }, 'request-post', ['status', '--key', 'k']],
      [{ unslop: { endpoint: 'http://127.0.0.1:9' } }, 'unslop', ['--kind']], [{ 'request-post': { endpoint: 'http://127.0.0.1:9' } }, 'request-post', ['status']],
    ]
    for (const [agents, command, args] of cases) {
      const dir = meshHome(agents)
      const r = await client(command, dir, args)
      expect([4, 14], `${command} ${args.join(' ')}`).toContain(r.code)
      expect(existsSync(runsDir(dir))).toBe(false)
    }
  })

  it('enable then disable leaves the tree as before, with no runs folder', () => {
    const dir = scratchDir('runs-onoff-')
    const token = join(scratchDir('runs-token-'), 't')
    writeFileSync(token, 'x'.repeat(40))
    const script = join(scratchDir('runs-bin-'), 'meshctl.js')
    writeFileSync(script, '')
    const io = { env: { AGENT_INBOX_MESH_DIR: dir }, home: '/nonexistent-home', out: () => {}, err: () => {}, script, tailnet: () => 'tail1234.ts.net' }
    expect(runMeshctl(['enable', '--request-post', '--endpoint', 'https://box.tail1234.ts.net', '--token-file', token, '--apply'], io)).toBe(0)
    expect(runMeshctl(['disable', '--request-post', '--apply'], io)).toBe(0)
    expect(readdirSync(dir).filter((name) => !name.startsWith('mesh.json.bak-'))).toEqual([])
  })
})

/** The real client in its own process, as a shim runs it. */
function child(dir: string, args: string[], stdin?: string): { proc: ChildProcess; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }> } {
  const proc = spawn(process.execPath, ['--import', TSX, MESHCTL, ...args], { env: { AGENT_INBOX_MESH_DIR: dir, PATH: process.env['PATH'] }, stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(proc)
  let stderr = ''
  proc.stderr!.on('data', (c: Buffer) => { stderr += c })
  if (stdin !== undefined) proc.stdin!.end(stdin)
  return { proc, exited: new Promise((done) => proc.once('exit', (code, signal) => done({ code, signal, stderr }))) }
}

describe('signals (§5.3)', () => {
  it('SIGTERM, SIGHUP and SIGINT each end a held run by that signal, with one interrupted record', async () => {
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) {
      const agent = await unslopAgent('hold')
      const dir = meshHome({ unslop: { endpoint: `http://127.0.0.1:${agent.port}` } })
      const c = child(dir, ['unslop', '--kind', 'blog'], `draft ${C.draft}`)
      await agent.posted
      await new Promise((done) => setTimeout(done, 300))
      c.proc.kill(signal)
      const end = await c.exited
      expect([end.code, end.signal], end.stderr).toEqual([null, signal])
      expect(records(dir)).toEqual([expect.objectContaining({ agent: 'unslop', op: 'blog', exit: null, signal, outcome: 'interrupted', task: 'task-7' })])
      expect(runBytes(dir)).not.toContain('canary')
    }
  }, 60_000)

  it('an interrupted wait records the last phase it saw; a signal before the key is armed leaves nothing', async () => {
    const service = await requestPostService(() => completed(fixture('status/drafting.json').response.result.task.artifacts[0].parts[1].data))
    const dir = meshHome({ 'request-post': { endpoint: `http://127.0.0.1:${service.port}` } })
    const c = child(dir, ['request-post', 'wait', '--key', 'acme-secret-x', '--through-go'])
    await service.posted
    await new Promise((done) => setTimeout(done, 1000))
    c.proc.kill('SIGTERM')
    expect((await c.exited).signal).toBe('SIGTERM')
    expect(records(dir)).toEqual([expect.objectContaining({ op: 'wait', exit: null, signal: 'SIGTERM', outcome: 'interrupted', phase: 'drafting', throughGo: true })])
    expect(runBytes(dir)).not.toContain('acme')

    // still reading its draft: the key is not resolved yet
    const early = meshHome({ unslop: { endpoint: 'http://127.0.0.1:9' } })
    const e = child(early, ['unslop', '--kind', 'docs'])
    e.proc.stdin!.write('half a draft')
    await new Promise((done) => setTimeout(done, 1500))
    e.proc.kill('SIGTERM')
    expect((await e.exited).signal).toBe('SIGTERM')
    expect(existsSync(runsDir(early))).toBe(false)
  }, 60_000)
})

const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8)

describe('the writer refuses what it does not own (§5.6)', () => {
  async function statusRun(prepare: (dir: string, file: string) => void) {
    const service = await requestPostService(() => completed(fixture('status/queued.json').response.result.task.artifacts[0].parts[1].data))
    const dir = meshHome({ 'request-post': { endpoint: `http://127.0.0.1:${service.port}` } })
    prepare(dir, join(runsDir(dir), `request-post-${localDate(Date.now())}.jsonl`))
    const r = await client('request-post', dir, ['status', '--page-id', 'p1'])
    return { dir, seen: [r.code, r.out, r.err] }
  }

  it('a symlinked folder or day file, a group-writable folder, a foreign file or a read-only folder: nothing written, same exit and output', async () => {
    const baseline = (await statusRun(() => {})).seen
    expect(baseline[0]).toBe(0)
    const elsewhere = scratchDir('runs-elsewhere-')
    const target = join(elsewhere, 'target')
    writeFileSync(target, '')
    const cases: Array<[string, (dir: string, file: string) => void]> = [
      ['symlinked folder', (dir) => symlinkSync(elsewhere, runsDir(dir))],
      ['symlinked day file', (dir, file) => { mkdirSync(runsDir(dir), { mode: 0o700 }); symlinkSync(target, file) }],
      ['group-writable folder', (dir) => { mkdirSync(runsDir(dir)); chmodSync(runsDir(dir), 0o770) }],
      ['read-only folder', (dir) => { mkdirSync(runsDir(dir)); chmodSync(runsDir(dir), 0o500) }],
    ]
    for (const [name, prepare] of cases) {
      const r = await statusRun(prepare)
      expect(r.seen, name).toEqual(baseline)
      expect(records(r.dir).length + readdirSync(elsewhere).length + readFileSync(target, 'utf8').length, name).toBe(1)
      chmodSync(runsDir(r.dir), 0o700)
    }
    // a file another user owns: a hard link to a root-owned file, where the system allows one
    let linked = false
    const r = await statusRun((dir, file) => {
      mkdirSync(runsDir(dir), { mode: 0o700 })
      for (const source of ['/private/etc/hosts', '/etc/hosts', '/etc/passwd']) {
        try { if (statSync(source).uid !== process.getuid!()) { linkSync(source, file); linked = true; return } } catch { /* next */ }
      }
    })
    expect(r.seen).toEqual(baseline)
    if (linked) expect(readdirSync(runsDir(r.dir))).toHaveLength(1)
  })
})

describe('concurrent appends, torn lines and the cap (§5.6)', () => {
  const armed = (): RunCollector => ({ armed: Date.now() - 5, op: 'docs', data: { status: 'rewritten' } })

  it('eight processes append 50 records each into a missing runs folder: 400 lines that all parse', async () => {
    const dir = scratchDir('runs-race-')
    mkdirSync(join(dir, 'mesh'), { mode: 0o700 })
    const start = Date.now() + 2500
    const code = `const { appendRun } = await import(${JSON.stringify(pathToFileURL(join(REPO, 'src', 'mesh-runs.ts')).href)})
while (Date.now() < ${start}) {}
for (let i = 0; i < 50; i++) appendRun(${JSON.stringify(dir)}, 'unslop', { armed: Date.now(), op: 'docs', data: { status: 'rewritten', model: 'chat-long' } }, { exit: 0 })`
    const runs = Array.from({ length: 8 }, () => {
      const proc = spawn(process.execPath, ['--import', TSX, '--input-type=module', '-e', code], { stdio: 'ignore' })
      children.push(proc)
      return new Promise<number | null>((done) => proc.once('exit', done))
    })
    expect(await Promise.all(runs)).toEqual(Array(8).fill(0))
    const files = readdirSync(runsDir(dir))
    expect(files).toHaveLength(1)
    const text = readFileSync(join(runsDir(dir), files[0]!), 'utf8')
    // every write is "\n<record>\n", so the file is exactly 400 of them with nothing torn between
    expect(text.endsWith('\n')).toBe(true)
    const all = text.split('\n')
    // on failure, name each non-empty line that is not a record and where it sits
    const unexpected = all.flatMap((line, i) => { try { if (line) JSON.parse(line); return [] } catch { return [`line ${i + 1}: ${JSON.stringify(line)}`] } })
    expect(unexpected).toEqual([])
    const lines = all.filter(Boolean)
    expect(lines).toHaveLength(400)
    expect(all).toHaveLength(801)
    const parsed = lines.map((line) => JSON.parse(line))
    expect(new Set(parsed.map((r) => r.id)).size).toBe(400)
    expect(parsed.every((r) => r.v === 1 && r.outcome === 'ok')).toBe(true)
  }, 60_000)

  it('repairs a torn last line: the next record parses and the partial line is the only one skipped', () => {
    const dir = scratchDir('runs-torn-')
    const file = join(runsDir(dir), `unslop-${localDate(Date.now())}.jsonl`)
    privateFile(file, '{"v":1,"id":"aaaaaaaaaa"}\n{"v":1,"id":"part')
    appendRun(dir, 'unslop', armed(), { exit: 0 })
    appendRun(dir, 'unslop', armed(), { exit: 0 })
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    const bad = lines.filter((line) => { try { JSON.parse(line); return false } catch { return true } })
    expect(bad).toEqual(['{"v":1,"id":"part'])
    expect(lines.slice(2).map((l) => JSON.parse(l).outcome)).toEqual(['ok', 'ok'])
  })

  it('the cap is size + line, and the largest record with its repair newline is at most 512 bytes', () => {
    const dir = scratchDir('runs-cap-')
    const big: RunCollector = {
      armed: Date.now() - 1e9, op: 'release-notes', task: 'T'.repeat(64), bytesIn: 12_289, internal: false,
      data: {
        reason: `r${'x'.repeat(39)}`, screen: Array.from({ length: 9 }, (_, i) => `${'c'.repeat(23)}${i}`), status: 'kept-original', attempts: 9, model: 'M'.repeat(64),
        rulesSha256: 'f'.repeat(64), ms: { queued: 1e12, load: 1e12, model: 1e12, check: 1e12 }, warnings: Array.from({ length: 9 }, (_, i) => ({ class: `${'w'.repeat(23)}${i}`, detail: C.detail })),
        calls: 100_000, tokens: { in: 1e12, out: 1e12 },
      },
    }
    const file = join(runsDir(dir), `unslop-${localDate(Date.now())}.jsonl`)
    privateFile(file, 'x')
    appendRun(dir, 'unslop', big, { exit: 10 })
    const line = readFileSync(file).subarray(1)
    expect(line.length).toBeGreaterThan(400)
    expect(line.length).toBeLessThanOrEqual(512)
    const unslop = JSON.parse(line.toString('utf8'))
    expect(unslop).toMatchObject({ outcome: 'kept-original', reason: `r${'x'.repeat(39)}`, status: 'kept-original' })
    // what it spent went first, as one unit; the facts after it in the drop order are still there
    for (const key of ['calls', 'tokensIn', 'tokensOut']) expect(unslop).not.toHaveProperty(key)
    expect(Object.keys(unslop)).toEqual(expect.arrayContaining(['timing', 'rules']))

    // unslop-code's largest record fits too; what it spent is the first thing it gives up
    const code: RunCollector = {
      armed: Date.now() - 1e9, op: 'clean', task: 'T'.repeat(64), files: 40, bytesIn: Number.MAX_SAFE_INTEGER, removed: Number.MAX_SAFE_INTEGER, suggestions: Number.MAX_SAFE_INTEGER,
      data: { reason: `r${'x'.repeat(39)}`, status: 'failed', model: 'M'.repeat(64), ms: { queued: 1e12, load: 1e12, model: 1e12 }, calls: 100_000, tokens: { in: 1e12, out: 1e12 } },
    }
    const codeFile = join(runsDir(dir), `unslop-code-${localDate(Date.now())}.jsonl`)
    privateFile(codeFile, 'x')
    appendRun(dir, 'unslop-code', code, { exit: 13 })
    const codeLine = readFileSync(codeFile).subarray(1)
    expect(codeLine.length).toBeLessThanOrEqual(512)
    const kept = JSON.parse(codeLine.toString('utf8'))
    expect(kept).toMatchObject({ outcome: 'failed', status: 'failed', files: 40, removed: Number.MAX_SAFE_INTEGER, task: 'T'.repeat(64) })
    expect(kept.timing).toEqual({ queued: 1e12, load: 1e12, model: 1e12 })
    for (const key of ['calls', 'tokensIn', 'tokensOut']) expect(kept).not.toHaveProperty(key)

    // at every size around the cap the three go together: never a token count without the others
    for (let length = 1; length <= 64; length++) {
      appendRun(dir, 'unslop-code', { ...code, task: 'T'.repeat(length) }, { exit: 13 })
      const last = readFileSync(codeFile, 'utf8').split('\n').filter(Boolean).at(-1)!
      expect(Buffer.byteLength(last) + 2, String(length)).toBeLessThanOrEqual(512)
      const record = JSON.parse(last)
      const present = ['calls', 'tokensIn', 'tokensOut'].filter((key) => key in record)
      expect(present.length === 0 || present.length === 3, `${length}: ${present.join()}`).toBe(true)
      expect(record, String(length)).toHaveProperty('timing')
    }

    // 300 bytes under the cap: a record over 300 bytes is refused, a shorter one fits
    privateFile(file, `${'x'.repeat(256 * 1024 - 301)}\n`)
    appendRun(dir, 'unslop', big, { exit: 10 })
    expect(statSync(file).size).toBe(256 * 1024 - 300)
    appendRun(dir, 'unslop', { armed: Date.now(), op: 'pr' }, { exit: 14 })
    expect(statSync(file).size).toBeGreaterThan(256 * 1024 - 300)
    expect(statSync(file).size).toBeLessThanOrEqual(256 * 1024)
  })
})

describe('retention, purge and forget-runs (§5.6, §5.9)', () => {
  function seeded() {
    const dir = scratchDir('runs-keep-')
    const runs = runsDir(dir)
    const old = daysAgo(40)
    for (const agent of ['unslop', 'request-post', 'web-search']) {
      privateFile(join(runs, `${agent}-${old}.jsonl`), '{}\n')
      privateFile(join(runs, `${agent}-${daysAgo(29)}.jsonl`), '{}\n{}\n')
    }
    privateFile(join(runs, `unslop-${old}.txt`), '')
    const outside = join(scratchDir('runs-out-'), 'x')
    writeFileSync(outside, 'keep')
    symlinkSync(outside, join(runs, `unslop-${daysAgo(41)}.jsonl`))
    return { dir, runs, old, list: () => readdirSync(runs).sort() }
  }
  const sorted = (names: string[]): string[] => [...names].sort()
  const ctl = (dir: string, ...argv: string[]) => {
    const out: string[] = []
    const code = runMeshctl(argv, { env: { AGENT_INBOX_MESH_DIR: dir }, home: '/nonexistent-home', out: (t) => out.push(t), err: (t) => out.push(t) })
    return { code, out: out.join('') }
  }

  it('a new day file deletes only this agent’s expired files: never another agent’s, a symlink or another name', () => {
    const s = seeded()
    appendRun(s.dir, 'unslop', { armed: Date.now(), op: 'docs' }, { exit: 0 })
    expect(s.list()).toEqual(sorted([`request-post-${s.old}.jsonl`, `request-post-${daysAgo(29)}.jsonl`, `unslop-${daysAgo(29)}.jsonl`, `unslop-${daysAgo(41)}.jsonl`,
      `unslop-${localDate(Date.now())}.jsonl`, `unslop-${s.old}.txt`, `web-search-${s.old}.jsonl`, `web-search-${daysAgo(29)}.jsonl`]))
  })

  it('a 40-day-old file of each agent, an added one included (#530), is deleted by disable --request-post (dry run and --apply) and by enable --unslop', () => {
    const kept = (s: ReturnType<typeof seeded>) => sorted([`request-post-${daysAgo(29)}.jsonl`, `search-copy-${daysAgo(29)}.jsonl`, `unslop-${daysAgo(29)}.jsonl`, `unslop-${daysAgo(41)}.jsonl`, `unslop-${s.old}.txt`, `web-search-${daysAgo(29)}.jsonl`])
    for (const argv of [['disable', '--request-post'], ['disable', '--request-post', '--apply'], ['enable', '--unslop', '--checkout', '/nonexistent']]) {
      const s = seeded()
      for (const date of [s.old, daysAgo(29)]) privateFile(join(s.runs, `search-copy-${date}.jsonl`), '{}\n')
      ctl(s.dir, ...argv)
      expect(s.list(), argv.join(' ')).toEqual(kept(s))
    }
    const s = seeded()
    expect(ctl(s.dir, 'disable', '--request-post', '--bogus').code).toBe(2)
    expect(s.list()).toHaveLength(8)
  })

  it('disable --unslop --purge and disable --request-post --purge remove that agent’s run files only', () => {
    const s = seeded()
    const dry = ctl(s.dir, 'disable', '--request-post', '--purge')
    expect(dry.out).toContain(`Would delete ${join(s.runs, `request-post-${daysAgo(29)}.jsonl`)}.`)
    expect(ctl(s.dir, 'disable', '--request-post', '--purge', '--apply').code).toBe(0)
    expect(s.list()).toEqual(sorted([`unslop-${daysAgo(29)}.jsonl`, `unslop-${daysAgo(41)}.jsonl`, `unslop-${s.old}.txt`, `web-search-${daysAgo(29)}.jsonl`]))
    expect(ctl(s.dir, 'disable', '--unslop', '--purge', '--apply').code).toBe(0)
    expect(s.list()).toEqual(sorted([`unslop-${daysAgo(41)}.jsonl`, `unslop-${s.old}.txt`, `web-search-${daysAgo(29)}.jsonl`]))
    // a folder left empty goes
    const e = scratchDir('runs-empty-')
    privateFile(join(runsDir(e), `request-post-${daysAgo(1)}.jsonl`), '{}\n')
    expect(ctl(e, 'disable', '--request-post', '--purge', '--apply').code).toBe(0)
    expect(readdirSync(e)).toEqual([])
  })

  it('forget-runs lists without --apply, deletes with it, leaves symlinks and other agents alone, and works with the agent off', () => {
    const s = seeded()
    // a dry run deletes nothing, expired files included
    const before = s.list()
    const dry = ctl(s.dir, 'forget-runs', '--unslop')
    expect(dry).toEqual({ code: 0, out: 'Would delete 2 run files (3 runs) for unslop.\nWould also delete 2 expired run files of other agents (older than 30 days).\nNothing changed. Re-run with --apply.\n' })
    expect(s.list()).toEqual(before)
    expect(before).toHaveLength(8)
    expect(ctl(s.dir, 'forget-runs', '--unslop', '--apply')).toEqual({ code: 0, out: 'Deleted 2 run files (3 runs) for unslop.\nDeleted 2 expired run files of other agents (older than 30 days).\n' })
    expect(s.list()).toEqual(sorted([`request-post-${daysAgo(29)}.jsonl`, `unslop-${daysAgo(41)}.jsonl`, `unslop-${s.old}.txt`, `web-search-${daysAgo(29)}.jsonl`]))
    const link = join(s.runs, `unslop-${daysAgo(41)}.jsonl`)
    expect([lstatSync(link).isSymbolicLink(), readFileSync(link, 'utf8')]).toEqual([true, 'keep'])
    expect(ctl(s.dir, 'forget-runs', '--all', '--apply').out).toBe('No run records for unslop.\nNo run records for unslop-code.\nDeleted 1 run file (2 runs) for request-post.\nDeleted 1 run file (2 runs) for web-search.\n')
  })
})

describe('forgetting an added agent\'s runs (#530 review)', () => {
  const ctl = (dir: string, ...argv: string[]) => {
    const out: string[] = []
    const code = runMeshctl(argv, { env: { AGENT_INBOX_MESH_DIR: dir }, home: '/nonexistent-home', out: (t) => out.push(t), err: (t) => out.push(t) })
    return { code, out: out.join('') }
  }

  it('forget-runs --id forgets one added agent, and --all every agent with a day file', () => {
    const dir = scratchDir('runs-forget-')
    const runs = runsDir(dir)
    mkdirSync(runs, { recursive: true, mode: 0o700 })
    const old = daysAgo(40)
    for (const name of [`search-copy-${daysAgo(1)}.jsonl`, `search-copy-${daysAgo(2)}.jsonl`, `other-agent-${daysAgo(1)}.jsonl`, `other-agent-${old}.jsonl`, `unslop-${daysAgo(1)}.jsonl`]) {
      privateFile(join(runs, name), '{}\n')
    }
    const list = () => readdirSync(runs).sort()
    const before = list()
    expect(ctl(dir, 'forget-runs', '--id', 'search-copy')).toEqual({ code: 0, out: 'Would delete 2 run files (2 runs) for search-copy.\nWould also delete 1 expired run file of other agents (older than 30 days).\nNothing changed. Re-run with --apply.\n' })
    expect(list()).toEqual(before)
    expect(ctl(dir, 'forget-runs', '--id', 'search-copy', '--apply').code).toBe(0)
    expect(list()).toEqual([`other-agent-${daysAgo(1)}.jsonl`, `unslop-${daysAgo(1)}.jsonl`])
    expect(ctl(dir, 'forget-runs', '--all')).toEqual({ code: 0, out: 'Would delete 1 run file (1 run) for unslop.\nNo run records for unslop-code.\nNo run records for request-post.\nNo run records for web-search.\nWould delete 1 run file (1 run) for other-agent.\nNothing changed. Re-run with --apply.\n' })
    expect(list()).toHaveLength(2)
    expect(ctl(dir, 'forget-runs', '--all', '--apply').code).toBe(0)
    expect(existsSync(runs)).toBe(false)
    // a built-in name or a bad id is not an --id, and --id takes one value alone
    for (const argv of [['--id', 'unslop'], ['--id', 'unslop-code'], ['--id', 'Bad!'], ['--id'], ['--id', 'a', '--unslop'], ['--id', 'a', '--all'], ['--id', 'a', '--id', 'b']]) {
      expect(ctl(dir, 'forget-runs', ...argv).code, argv.join(' ')).toBe(2)
    }
  })
})

describe('the reader (§5.7, slice V5b)', () => {
  const HOUR = 60 * 60 * 1000
  const now = Date.now()
  const today = localDate(now)
  let n = 0
  /** A valid unslop record ending `ago` ms before now, as one line. */
  const rec = (ago: number, extra: Json = {}): Json => ({
    v: 1, id: `${'abcdefgh'[n % 8]}${String.fromCharCode(97 + (Math.floor(n++ / 8) % 26))}aaaaaaaa`, agent: 'unslop', op: 'docs',
    at: new Date(now - ago).toISOString(), ms: 200, exit: 0, outcome: 'ok', ...extra,
  })
  const line = (r: Json): string => `\n${JSON.stringify(r)}\n`
  const home = () => {
    const dir = scratchDir('runs-read-')
    mkdirSync(join(dir, 'mesh'), { mode: 0o700 })
    mkdirSync(runsDir(dir), { mode: 0o700 })
    return dir
  }
  const day = (dir: string, date: string, text: string, agent = 'unslop'): string => {
    const file = join(runsDir(dir), `${agent}-${date}.jsonl`)
    privateFile(file, text)
    return file
  }

  it('ignores empty lines and a torn last line, drops unknown fields, skips and counts a bad line', () => {
    const dir = home()
    const good = rec(1000, { status: 'rewritten', title: 'canary-title-r1' })
    day(dir, today, [
      line(good), line(rec(2000, { reason: 'Has Spaces' })), '\nnot json\n', line({ ...rec(3000), agent: 'request-post', op: 'file' }),
      line(rec(4000, { v: 2 })), '\n{"v":1,"id":"torn',
    ].join(''))
    const { title: _, ...kept } = good
    const read = readRuns(dir, 'unslop', now)
    expect(read).toEqual({ runs: [kept], skipped: 4, truncated: false, keptDays: 30 })
    expect(JSON.stringify(read)).not.toContain('canary')
  })

  it('a hand-edited file with text in every place still yields no text (the canary)', () => {
    const dir = home()
    const C2 = 'canary-hand-edit-z9'
    const text = [
      rec(1, { draft: C2, brief: C2, title: C2, url: `https://${C2}.example`, timing: { queued: 1, load: 1, model: 1, check: 1, note: C2 } }),
      rec(2, { reason: `${C2} free text` }), rec(3, { classes: [`a b ${C2}`] }), rec(4, { model: `${C2} x` }), rec(5, { task: `${C2}/x` }),
      { ...rec(6), agent: 'request-post', op: 'file', title: C2, brand: 'acme', channels: ['blog'], fields: [C2] },
      rec(7, { warnings: [{ class: 'x', detail: C2 }] }), rec(8, { [C2]: 1 }), rec(9, { nested: { deep: C2 } }),
    ].map(line).join('')
    day(dir, today, text)
    day(dir, today, text.replaceAll('"agent":"unslop","op":"docs"', '"agent":"request-post","op":"file"'), 'request-post')
    for (const agent of ['unslop', 'request-post'] as const) expect(JSON.stringify(readRuns(dir, agent, now)), agent).not.toContain(C2)
    // the records that survive carry only schema fields
    expect(readRuns(dir, 'unslop', now).runs.map((r) => Object.keys(r).sort().join())).toEqual(Array(2).fill(['agent', 'at', 'exit', 'id', 'ms', 'op', 'outcome', 'v'].join()))
  })

  it('skips and counts a symlinked, group-writable or foreign file; a symlinked folder reads nothing', () => {
    const dir = home()
    day(dir, today, line(rec(1)))
    const elsewhere = join(scratchDir('runs-read-out-'), 'x.jsonl')
    writeFileSync(elsewhere, line(rec(2)))
    symlinkSync(elsewhere, join(runsDir(dir), `unslop-${daysAgo(1)}.jsonl`))
    chmodSync(day(dir, daysAgo(2), line(rec(3))), 0o620)
    let foreign = false
    for (const source of ['/private/etc/hosts', '/etc/hosts', '/etc/passwd']) {
      try { if (statSync(source).uid !== process.getuid!()) { linkSync(source, join(runsDir(dir), `unslop-${daysAgo(3)}.jsonl`)); foreign = true; break } } catch { /* next */ }
    }
    const read = readRuns(dir, 'unslop', now)
    expect(read.runs).toHaveLength(1)
    expect(read.skipped).toBe(foreign ? 3 : 2)
    const linked = scratchDir('runs-read-link-')
    mkdirSync(join(linked, 'mesh'))
    symlinkSync(runsDir(dir), runsDir(linked))
    expect(readRuns(linked, 'unslop', now)).toEqual({ runs: [], skipped: 0, truncated: false, keptDays: 30 })
  })

  it('reads a 330 KiB file up to 320 KiB and marks it truncated instead of skipping it', () => {
    const dir = home()
    const one = line(rec(1)).slice(1)
    const count = Math.ceil((330 * 1024) / one.length)
    day(dir, today, one.repeat(count))
    const read = readRuns(dir, 'unslop', now)
    expect(statSync(join(runsDir(dir), `unslop-${today}.jsonl`)).size).toBeGreaterThanOrEqual(330 * 1024)
    expect(read.truncated).toBe(true)
    expect(read.runs).toHaveLength(Math.floor((320 * 1024) / one.length))
    expect(read.skipped).toBe(0)
  })

  it('shows the 30 local dates ending today only, and a read never writes, deletes or prunes', () => {
    const dir = home()
    day(dir, daysAgo(29), line(rec(29 * 24 * HOUR)))
    day(dir, daysAgo(30), line(rec(30 * 24 * HOUR)))
    day(dir, daysAgo(40), line(rec(40 * 24 * HOUR)))
    day(dir, today, line(rec(1)), 'request-post')
    const listing = () => readdirSync(runsDir(dir)).sort().map((name) => [name, statSync(join(runsDir(dir), name)).mtimeMs, statSync(join(runsDir(dir), name)).size])
    const before = listing()
    const folder = statSync(runsDir(dir)).mtimeMs
    const read = readRuns(dir, 'unslop', now)
    expect(read.runs.map((r) => r['at'])).toEqual([new Date(now - 29 * 24 * HOUR).toISOString()])
    expect(read.skipped).toBe(0)
    expect(listing()).toEqual(before)
    expect(statSync(runsDir(dir)).mtimeMs).toBe(folder)
  })

  it('merges day files and sorts by end time: a 4-hour run that ended last comes first', () => {
    const dir = home()
    const long = rec(1000, { ms: 4 * HOUR })
    const shorter = [rec(3 * HOUR), rec(2 * HOUR), rec(1 * HOUR)]
    // the long run's line first, as if the file were in start order, and an older run on yesterday's file
    day(dir, today, [long, ...shorter].map(line).join(''))
    const yesterday = rec(26 * HOUR)
    day(dir, daysAgo(1), line(yesterday))
    const tie = { ...rec(1000), id: 'zzzzzzzzzz' }
    appendFileSync(join(runsDir(dir), `unslop-${today}.jsonl`), line(tie))
    expect(readRuns(dir, 'unslop', now).runs.map((r) => r['id'])).toEqual([tie['id'], long['id'], ...shorter.reverse().map((r) => r['id']), yesterday['id']])
  })

  it('parses a day file again only when its identity, size or mtime changed', () => {
    const dir = home()
    const file = day(dir, today, line(rec(1)))
    const stamp = Math.floor(now / 1000) - 60
    utimesSync(file, stamp, stamp)
    const cache = new Map()
    const first = readRuns(dir, 'unslop', now, cache)
    // same size and mtime: the cached parse stands
    writeFileSync(file, line(rec(2)))
    utimesSync(file, stamp, stamp)
    expect(readRuns(dir, 'unslop', now, cache).runs).toEqual(first.runs)
    appendFileSync(file, line(rec(3)))
    expect(readRuns(dir, 'unslop', now, cache).runs).toHaveLength(2)
  })
})

describe('the model server and model of each run (agent server and model)', () => {
  const home = () => {
    const dir = scratchDir('runs-server-')
    mkdirSync(join(dir, 'mesh'), { mode: 0o700 })
    return dir
  }

  it('unslop and unslop-code record the server their result names beside its model', () => {
    const dir = home()
    appendRun(dir, 'unslop-code', { armed: Date.now() - 5, op: 'clean', data: { code: 0, status: 'cleaned', model: 'llama-max', server: 'garden' } }, { exit: 0 })
    appendRun(dir, 'unslop', { armed: Date.now() - 5, op: 'docs', data: { code: 0, status: 'rewritten', model: 'sonnet', server: 'claude' } }, { exit: 0 })
    expect(readRuns(dir, 'unslop-code', Date.now()).runs[0]).toMatchObject({ server: 'garden', model: 'llama-max' })
    expect(readRuns(dir, 'unslop', Date.now()).runs[0]).toMatchObject({ server: 'claude', model: 'sonnet' })
  })

  it('a made agent\'s call records the server and model it reported; an added agent that reports none records neither, as before', () => {
    const dir = home()
    appendRun(dir, 'action-items', { armed: Date.now() - 5, op: 'call', server: 'garden', model: 'llama-max' }, { exit: 0 })
    appendRun(dir, 'pdf-reader', { armed: Date.now() - 5, op: 'call' }, { exit: 0 })
    const [made] = readRuns(dir, 'action-items', Date.now()).runs
    expect(made).toMatchObject({ agent: 'action-items', op: 'call', outcome: 'ok', server: 'garden', model: 'llama-max' })
    const [plain] = records(dir).filter((r) => r['agent'] === 'pdf-reader')
    expect(Object.keys(plain!).sort()).toEqual([...COMMON].sort())
  })

  it('a server or model that breaks its name rule is left out, never the record; request-post never records either', () => {
    const dir = home()
    appendRun(dir, 'action-items', { armed: Date.now() - 5, op: 'call', server: 'https://box.example/llm', model: 'a model with spaces' }, { exit: 0 })
    appendRun(dir, 'unslop-code', { armed: Date.now() - 5, op: 'clean', data: { code: 0, status: 'cleaned', model: 'coder-next', server: 'Box Name' } }, { exit: 0 })
    appendRun(dir, 'request-post', { armed: Date.now() - 5, op: 'status', data: { server: 'garden', model: 'llama-max' } }, { exit: 0 })
    const all = records(dir)
    expect(all).toHaveLength(3)
    for (const r of all) expect(r).not.toHaveProperty('server')
    expect(all.find((r) => r['agent'] === 'action-items')).not.toHaveProperty('model')
    expect(all.find((r) => r['agent'] === 'unslop-code')).toMatchObject({ model: 'coder-next' })
    expect(runBytes(dir)).not.toMatch(/box\.example|spaces|Box Name/)
  })

  it('the reader takes records with and without them: an older record stays valid, one with a bad server is skipped and counted', () => {
    const dir = home()
    mkdirSync(runsDir(dir), { mode: 0o700 })
    const at = new Date(Date.now() - 1000).toISOString()
    const base = { v: 1, agent: 'action-items', op: 'call', at, ms: 20, exit: 0, outcome: 'ok' }
    privateFile(join(runsDir(dir), `action-items-${localDate(Date.now())}.jsonl`), [
      { ...base, id: 'aaaaaaaaaa' }, { ...base, id: 'bbbbbbbbbb', server: 'garden', model: 'llama-max' }, { ...base, id: 'cccccccccc', server: 'not a name' },
    ].map((r) => `\n${JSON.stringify(r)}\n`).join(''))
    const read = readRuns(dir, 'action-items', Date.now())
    expect(read.skipped).toBe(1)
    expect(read.runs.map((r) => [r['id'], r['server'], r['model']]).sort()).toEqual([['aaaaaaaaaa', undefined, undefined], ['bbbbbbbbbb', 'garden', 'llama-max']])
  })
})
