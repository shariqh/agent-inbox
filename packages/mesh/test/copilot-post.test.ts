// The Copilot transport (Copilot as a model server): copilotPost runs a fake copilot program
// (test/copilot-fake.ts) in a scratch folder; the real copilot is never run and nothing reaches the
// network. It must pass the exact argv, the instructions in a 0600 agent file under COPILOT_HOME
// and on no command line, the user text on stdin and an allow-listed environment with no token; map
// the answer and the usage file to the HttpReply classify reads; pass the answer on as the model
// wrote it, less one trailing newline; kill a child (and what it started) that runs past its limit or is cancelled; and
// leave no call folder behind.
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classify, requestBody } from '../src/backend.js'
import { CALL_MAX_MS } from '../src/claude-post.js'
import { AGENT_TEXT_MAX, COPILOT_EXCLUDED_TOOLS, SWEEP_AFTER_MS, copilotPost } from '../src/copilot-post.js'
import { runUnslop } from '../src/unslop.js'
import { runCodeSlop } from '../src/unslop-code.js'
import { COPILOT_HOME_PATHS, COPILOT_SYSTEM_PATHS, findCopilot } from '../src/mesh-config.js'
import { fakeCopilot, usage } from './copilot-fake.js'

const made: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}
function fake(behaviour: Parameters<typeof fakeCopilot>[0]): ReturnType<typeof fakeCopilot> {
  const f = fakeCopilot(behaviour)
  made.push(f.dir)
  return f
}

const URL_ANY = new URL('http://127.0.0.1:9/copilot/v1/chat/completions')
const PROFILE = { baseUrl: 'http://127.0.0.1:9/copilot', model: 'claude-haiku-5.5', sampling: { temperature: 0.2, top_p: 0.9, presence_penalty: 0 } }
const body = (system = 'SYSTEM text', user = 'USER text', model = PROFILE.model): string =>
  requestBody({ ...PROFILE, model }, [{ role: 'system', content: system }, { role: 'user', content: user }], 512)
const ENV = {
  PATH: '/usr/bin:/bin', HOME: '/home-planted', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', TMPDIR: '/tmp/x', LANG: 'en_US.UTF-8', LC_ALL: 'C',
  COPILOT_GITHUB_TOKEN: 'github_pat_planted', GH_TOKEN: 'gho_planted', GITHUB_TOKEN: 'ghs_planted', COPILOT_HOME: '/planted-home',
  COPILOT_MODEL: 'planted-model', NODE_OPTIONS: '--planted', AGENT_INBOX_DB: '/planted.db', COPILOT_DISABLE_LOGIN_SHELL_ENV: '0',
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function seenOf(f: ReturnType<typeof fakeCopilot>): Promise<NonNullable<ReturnType<typeof f.seen>[number]>> {
  for (let i = 0; i < 250 && !f.seen().length; i++) await wait(20)
  const [seen] = f.seen()
  if (!seen) throw new Error('the fake never started')
  return seen
}
async function deadSoon(pid: number): Promise<boolean> {
  for (let i = 0; i < 50 && alive(pid); i++) await wait(20)
  return !alive(pid)
}
type FakeChild = EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; killed: string[]; kill: (s: string) => boolean }
function fakeChildren(): { spawn: typeof import('node:child_process').spawn; children: FakeChild[] } {
  const children: FakeChild[] = []
  const spawn = (() => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), killed: [] as string[] }) as FakeChild
    child.kill = (signal: string) => { child.killed.push(signal); return true }
    children.push(child)
    return child
  }) as unknown as typeof import('node:child_process').spawn
  return { spawn, children }
}
const reasonOf = (p: Promise<unknown>): Promise<string | undefined> => p.then(() => undefined, (e: { reason?: string }) => e.reason)
const call = (program: string, root: string, text = body(), timeoutMs = 10_000, signal?: AbortSignal) =>
  copilotPost({ program, env: ENV, root })(URL_ANY, text, { authorization: 'Bearer planted' }, { timeoutMs, signal })

describe('copilotPost (Copilot as a model server)', () => {
  it('runs the program once with the exact argv, the instructions in the agent file only, the user text on stdin and only the allow-listed variables plus COPILOT_HOME', async () => {
    const f = fake({ stdout: 'the answer\n', usage: usage() })
    const root = scratch('copilot-root-')
    const reply = await call(f.program, root, body('SYSTEM -- secret-ish text', 'USER\ntext'))
    expect(f.seen()).toHaveLength(1)
    const [seen] = f.seen()
    // <root>/<16 hex>/cwd, gone by now (seen.cwd is the real path)
    const folder = join(seen!.cwd, '..')
    expect(folder).toMatch(new RegExp(`^${realpathSync(root)}/[0-9a-f]{16}$`))
    expect(seen!.cwd).toBe(join(folder, 'cwd'))
    expect(seen!.argv).toEqual([
      '-s', '--model', 'claude-haiku-5.5', '--agent', 'inbox', '--excluded-tools',
      'bash', 'list_bash', 'read_bash', 'stop_bash', 'apply_patch', 'create', 'edit', 'view', 'list_agents', 'read_agent', 'task',
      'write_agent', 'ask_user', 'glob', 'grep', 'rg', 'skill', 'web_fetch', 'sql', 'fetch_copilot_cli_documentation', 'store_memory',
      '--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--no-auto-update', '--disable-client-telemetry', '--no-color', '--sync-session=off',
      '--dynamic-retrieval', 'skills=off',
      expect.any(String), expect.any(String), expect.any(String), expect.any(String),
    ])
    expect(COPILOT_EXCLUDED_TOOLS).toHaveLength(21)
    const at = seen!.argv.indexOf('--log-dir')
    expect(seen!.argv.slice(at)).toEqual(['--log-dir', expect.any(String), '--usage-output-file', expect.any(String)])
    expect(realpathSync(root) + seen!.argv[at + 1]!.slice(root.length)).toBe(join(folder, 'logs'))
    expect(realpathSync(root) + seen!.argv[at + 3]!.slice(root.length)).toBe(join(folder, 'usage.json'))
    // the instructions: a 0600 custom agent with no tools, on no command line
    expect([seen!.agentFile, seen!.agentMode]).toEqual(['---\ndescription: Agent Inbox model call\ntools: []\n---\nSYSTEM -- secret-ish text', 0o600])
    // the call folder and every folder in it are this user's alone, as the program saw them
    expect(seen!.modes).toEqual({ call: 0o700, home: 0o700, agents: 0o700, cwd: 0o700, logs: 0o700 })
    expect(JSON.stringify(seen!.argv)).not.toMatch(/SYSTEM|secret-ish|USER/)
    expect(seen!.stdin).toBe('USER\ntext')
    const keys = Object.keys(seen!.env).filter((k) => !k.startsWith('__CF'))
    expect(keys.sort()).toEqual(['COPILOT_DISABLE_LOGIN_SHELL_ENV', 'COPILOT_HOME', 'HOME', 'LANG', 'LC_ALL', 'LOGNAME', 'PATH', 'SHELL', 'TMPDIR', 'USER'])
    expect(realpathSync(root) + seen!.env['COPILOT_HOME']!.slice(root.length)).toBe(join(folder, 'home'))
    // the person's login shell is never run: its profile can hold tokens, and it costs start-up time
    expect(seen!.env['COPILOT_DISABLE_LOGIN_SHELL_ENV']).toBe('1')
    expect(JSON.stringify(seen!.env)).not.toMatch(/_planted|gho_|ghs_|TOKEN|planted-home|planted-model|--planted|planted\.db/)
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.body)).toEqual({
      choices: [{ message: { role: 'assistant', content: 'the answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4035, completion_tokens: 10 },
      timings: { prompt_ms: expect.any(Number), predicted_ms: 900, predicted_n: 40 },
    })
    expect(classify(reply)).toMatchObject({ ok: true, content: 'the answer', promptTokens: 4035, completionTokens: 10 })
    expect(readdirSync(root)).toEqual([])
  })

  it('passes the answer on as the model wrote it: one trailing newline removed, and nothing else (a fence included)', async () => {
    const cases: Array<[string, string]> = [
      ['plain\n', 'plain'],
      ['plain\n\n', 'plain\n'],
      ['```\nconst a = 1\n```\n', '```\nconst a = 1\n```'],
      ['```typescript\n{"remove":[]}\n```\n', '```typescript\n{"remove":[]}\n```'],
      ['Here it is:\n```js\nconst a = 1\n```\n', 'Here it is:\n```js\nconst a = 1\n```'],
      ['```\n```\n', '```\n```'],
    ]
    const f = fake({ stdout: '' })
    for (const [stdout, expected] of cases) {
      f.set({ stdout })
      const reply = await call(f.program, scratch('copilot-root-'))
      expect(JSON.parse(reply.body).choices[0].message.content, JSON.stringify(stdout)).toBe(expected)
    }
  })

  it('unslop on a Copilot server: a draft that is one fenced block, handed back unchanged, ends unchanged after one call, as on an address server', async () => {
    const rules = { text: '# Rules\nCut filler words.', sha256: 'f'.repeat(64) }
    for (const draft of ['```sh\nnpm ci --omit=dev\n```\n', '```\nThe build is slow on the shared runner.\n```\n']) {
      const f = fake({ stdout: draft, usage: usage() })
      const post = copilotPost({ program: f.program, env: ENV, root: scratch('copilot-root-') })
      const result = await runUnslop({ text: draft, kind: 'pr', taskId: 't1' }, { profile: { baseUrl: 'http://127.0.0.1:9/copilot', model: 'gpt-6-luna' }, rules, post })
      expect([result.code, result.status, f.seen().length], JSON.stringify(draft)).toEqual([0, 'unchanged', 1])
    }
  })

  it('unslop-code on a Copilot server reads a fenced answer as it reads a plain one', async () => {
    const SLOPPY = 'export function one(): number {\n  // Return one\n  return 1\n}\n'
    const outcome = async (stdout: string): Promise<unknown> => {
      const f = fake({ stdout, usage: usage() })
      const post = copilotPost({ program: f.program, env: ENV, root: scratch('copilot-root-') })
      const result = await runCodeSlop({ files: [{ path: 'a.ts', text: SLOPPY, added: [1, 2, 3, 4] }] }, { profile: { baseUrl: 'http://127.0.0.1:9/copilot', model: 'gpt-6-luna' }, post })
      return { code: result.code, status: result.status, files: result.files.map((r) => r.status), calls: f.seen().length }
    }
    const plain = await outcome('{"remove":[2],"keep":[],"suggest":[]}\n')
    // the comment is really removed, so an answer the reader could not read would end differently
    expect(plain).toMatchObject({ code: 0, status: 'cleaned', files: ['cleaned'] })
    expect(await outcome('```json\n{"remove":[2],"keep":[],"suggest":[]}\n```\n')).toEqual(plain)
    expect(await outcome('no answer here\n')).not.toEqual(plain)
  })

  it('a fenced answer reaches the caller with its fence; an answer with no usage file has no counts and no timings', async () => {
    const f = fake({ stdout: '```json\n{"remove":[3]}\n```\n' })
    const reply = await call(f.program, scratch('copilot-root-'))
    expect(JSON.parse(reply.body)).toEqual({ choices: [{ message: { role: 'assistant', content: '```json\n{"remove":[3]}\n```' }, finish_reason: 'stop' }] })
    // a usage file that is not JSON, or holds figures that are not counts, gives none of them
    for (const [written, expected] of [
      ['not json', undefined],
      [{ tokenDetails: { input: { tokenCount: '4' }, cache_read: { tokenCount: 0 }, cache_write: { tokenCount: 0 }, output: { tokenCount: -1 } } }, undefined],
      [{ tokenDetails: { input: { tokenCount: 4 }, output: { tokenCount: 2 } } }, { completion_tokens: 2 }],
      [usage(4, 0, 0, 3, null), { prompt_tokens: 4, completion_tokens: 3 }],
    ] as Array<[unknown, unknown]>) {
      f.set({ stdout: 'ok\n', usage: written })
      const got = JSON.parse((await call(f.program, scratch('copilot-root-'))).body)
      expect(got.usage, JSON.stringify(written)).toEqual(expected)
      expect(got.choices[0].message.content).toBe('ok')
    }
    // the timings follow claudePost's rule: 3 tokens after 2000 ms of API time read as 44 a second
    f.set({ stdout: 'ok\n', usage: usage(1, 0, 0, 3, 2000) })
    const shaped = classify(await call(f.program, scratch('copilot-root-')))
    if (!shaped.ok || !shaped.timings) throw new Error('expected an answer with timings')
    expect(shaped.timings.predictedN / (shaped.timings.predictedMs / 1000)).toBe(44)
  })

  it('a refused model (non-zero exit before any answer) is invalid; an exit after an answer, empty text or a missing program is unreachable', async () => {
    // the program's error sentence goes to stderr: it reaches no error text
    const PLANTED = 'Execution failed: Model "PLANTED-model" is not available.\n'
    const stderr = { text: PLANTED, bytes: PLANTED.length }
    const cases: Array<[Parameters<typeof fakeCopilot>[0], string]> = [
      [{ stdout: '', code: 1, stderr }, 'invalid'],
      [{ stdout: '', code: 2, usage: usage(), stderr }, 'invalid'],
      [{ stdout: 'partial answer', code: 1, stderr }, 'unreachable'],
      [{ stdout: '', stderr }, 'unreachable'],
      [{ stdout: '\n', stderr }, 'unreachable'],
    ]
    for (const [behaviour, reason] of cases) {
      const f = fake(behaviour)
      const root = scratch('copilot-root-')
      const error = await call(f.program, root).then(() => undefined, (e: Error & { reason?: string }) => e)
      expect(error?.reason, JSON.stringify(behaviour)).toBe(reason)
      expect(`${error?.message} ${error?.stack} ${JSON.stringify(error)}`).not.toContain('PLANTED')
      expect(readdirSync(root)).toEqual([])
    }
    expect(await reasonOf(call(join(scratch('copilot-none-'), 'copilot'), scratch('copilot-root-')))).toBe('unreachable')
    const throwing = (() => { throw new Error('ERR_INVALID_ARG_VALUE') }) as unknown as typeof import('node:child_process').spawn
    const root = scratch('copilot-root-')
    expect(await reasonOf(copilotPost({ program: '/x/copilot', env: ENV, root, spawn: throwing })(URL_ANY, body(), {}, { timeoutMs: 10_000 }))).toBe('unreachable')
    expect(readdirSync(root)).toEqual([])
    // a root that cannot take the call's folder spawns nothing
    expect(await reasonOf(call('/x/copilot', join(scratch('copilot-root-'), 'missing', 'deeper')))).toBe('unreachable')
  })

  it('refuses before any spawn: a body that is not a requestBody, a malformed model, one that reads as a switch, and instructions over 30,000 characters', async () => {
    let spawned = 0
    const counting = ((..._args: unknown[]) => { spawned++; throw new Error('x') }) as unknown as typeof import('node:child_process').spawn
    const root = scratch('copilot-root-')
    const post = copilotPost({ program: '/x/copilot', env: ENV, root, spawn: counting })
    expect(await reasonOf(post(URL_ANY, '{"model":"claude-haiku-5.5","messages":[]}', {}, { timeoutMs: 10_000 }))).toBe('invalid')
    for (const model of ['', 'gpt 6', 'a'.repeat(65), 'model\n--yolo', '--yolo', '-x']) {
      expect(await reasonOf(post(URL_ANY, body('s', 'u', model), {}, { timeoutMs: 10_000 })), model).toBe('invalid')
    }
    expect(AGENT_TEXT_MAX).toBe(30_000)
    expect(await reasonOf(post(URL_ANY, body('x'.repeat(30_001)), {}, { timeoutMs: 10_000 }))).toBe('invalid')
    expect(spawned).toBe(0)
    expect(readdirSync(root)).toEqual([])
    // 30,000 is taken: it reaches the spawn, which this test makes fail
    expect(await reasonOf(post(URL_ANY, body('x'.repeat(30_000)), {}, { timeoutMs: 10_000 }))).toBe('unreachable')
    expect(spawned).toBe(1)
    expect(readdirSync(root)).toEqual([])
  })

  it('a hang is killed with SIGKILL at the time limit (deadline), with the program it started, and its folder is gone', async () => {
    for (const behaviour of [{ hang: true, stubborn: true }, { hangWithChild: true }]) {
      const f = fake(behaviour)
      const root = scratch('copilot-root-')
      const started = Date.now()
      expect(await reasonOf(call(f.program, root, body(), 2000)), JSON.stringify(behaviour)).toBe('deadline')
      expect(Date.now() - started).toBeLessThan(5000)
      const seen = await seenOf(f)
      expect(await deadSoon(seen.pid)).toBe(true)
      if (behaviour.hangWithChild) expect(await deadSoon(seen.childPid!), 'the program the loader started').toBe(true)
      for (let i = 0; i < 50 && readdirSync(root).length; i++) await wait(20)
      expect(readdirSync(root)).toEqual([])
    }
  }, 20_000)

  it('the abort signal kills it (aborted) and removes its folder; an already aborted signal spawns nothing', async () => {
    const f = fake({ hangWithChild: true })
    const root = scratch('copilot-root-')
    const controller = new AbortController()
    const running = call(f.program, root, body(), 10_000, controller.signal)
    const seen = await seenOf(f)
    controller.abort()
    expect(await reasonOf(running)).toBe('aborted')
    expect(await deadSoon(seen.pid)).toBe(true)
    expect(await deadSoon(seen.childPid!)).toBe(true)
    for (let i = 0; i < 50 && readdirSync(root).length; i++) await wait(20)
    expect(readdirSync(root)).toEqual([])
    let spawned = 0
    const counting = ((..._args: unknown[]) => { spawned++; throw new Error('x') }) as unknown as typeof import('node:child_process').spawn
    expect(await reasonOf(copilotPost({ program: '/x/copilot', env: ENV, root, spawn: counting })(URL_ANY, body(), {}, { timeoutMs: 10_000, signal: AbortSignal.abort() }))).toBe('aborted')
    expect(spawned).toBe(0)
  }, 20_000)

  it('a program whose first line is #!/usr/bin/env node runs with this process\'s own Node: a node planted earlier in PATH never runs', async () => {
    const f = fakeCopilot({ stdout: 'the answer\n' }, undefined, { envNode: true })
    made.push(f.dir)
    const plant = scratch('copilot-plant-')
    const marker = join(plant, 'ran')
    writeFileSync(join(plant, 'node'), `#!/bin/sh\necho ran > '${marker}'\necho PLANTED interpreter\n`)
    chmodSync(join(plant, 'node'), 0o755)
    const reply = await copilotPost({ program: f.program, env: { ...ENV, PATH: `${plant}:/usr/bin:/bin` }, root: scratch('copilot-root-') })(URL_ANY, body(), {}, { timeoutMs: 10_000 })
    expect(JSON.parse(reply.body).choices[0].message.content).toBe('the answer')
    expect(existsSync(marker)).toBe(false)
    // the script is the interpreter's first argument: the program still sees only its own argv
    expect(f.seen()[0]!.argv.slice(0, 3)).toEqual(['-s', '--model', 'claude-haiku-5.5'])
  })

  it('stdout over 1 MiB is too-large; a program that never reads stdin does not crash the caller', async () => {
    const f = fake({ flood: 1024 * 1024 + 10 })
    expect(await reasonOf(call(f.program, scratch('copilot-root-')))).toBe('too-large')
    const quick = fake({ stdout: 'fine\n', skipStdin: true })
    const reply = await call(quick.program, scratch('copilot-root-'), body('s', 'u'.repeat(4 * 1024 * 1024)))
    expect(reply.status).toBe(200)
  })

  it('drains a large stderr: the call still ends, and a token in it reaches no reply, no error and no file', async () => {
    const TOKEN = 'gho_PLANTEDstderrTOKEN0123456789'
    const stderr = { text: `Error: auth failed for token ${TOKEN}\n`, bytes: 200 * 1024 }
    const f = fake({ stdout: 'the answer\n', usage: usage(), stderr })
    const root = scratch('copilot-root-')
    const started = Date.now()
    const reply = await call(f.program, root, body(), 5000)
    expect(Date.now() - started).toBeLessThan(5000)
    expect(reply.status).toBe(200)
    expect(JSON.stringify(reply)).not.toContain('PLANTED')
    expect(readdirSync(root)).toEqual([])
    // the same on a failure: the error carries a reason word only
    f.set({ stdout: '', code: 1, stderr })
    const error = await call(f.program, root, body(), 5000).then(() => undefined, (e: Error & { reason?: string }) => e)
    expect(error?.reason).toBe('invalid')
    expect(`${error?.message} ${error?.stack} ${JSON.stringify(error)}`).not.toContain('PLANTED')
    expect(readdirSync(root)).toEqual([])
  }, 20_000)

  it('books the start-up as prompt time: prompt_ms is the wall time less the API time in the usage file', async () => {
    const f = fake({ stdout: 'ok\n', usage: usage(4, 0, 0, 100, 900) })
    const clock = [1000, 4000]
    const post = copilotPost({ program: f.program, env: ENV, root: scratch('copilot-root-'), now: () => clock.shift() ?? 4000 })
    const reply = await post(URL_ANY, body(), {}, { timeoutMs: 10_000 })
    expect(JSON.parse(reply.body).timings).toEqual({ prompt_ms: 2100, predicted_ms: 900, predicted_n: 100 })
  })

  it('removes the call folder again when the program closes after the call already ended', async () => {
    vi.useFakeTimers()
    const seenOpts: Array<{ cwd: string }> = []
    const { spawn: base, children } = fakeChildren()
    const spawn = ((program: string, argv: string[], opts: { cwd: string }) => { seenOpts.push(opts); return base(program, argv, opts) }) as unknown as typeof base
    const root = scratch('copilot-root-')
    const running = reasonOf(copilotPost({ program: '/x/copilot', env: ENV, root, spawn })(URL_ANY, body(), {}, { timeoutMs: 1000 }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(await running).toBe('deadline')
    expect(readdirSync(root)).toEqual([])
    // a program that wrote into its folder while it was being killed: the close removes that too
    mkdirSync(join(seenOpts[0]!.cwd, '..', 'logs'), { recursive: true })
    writeFileSync(join(seenOpts[0]!.cwd, '..', 'logs', 'late.log'), 'late')
    children[0]!.emit('close', null)
    expect(readdirSync(root)).toEqual([])
  })

  it('caps one call at 120 seconds whatever time the task has left', async () => {
    vi.useFakeTimers()
    const { spawn, children } = fakeChildren()
    const root = scratch('copilot-root-')
    const running = reasonOf(copilotPost({ program: '/x/copilot', env: ENV, root, spawn })(URL_ANY, body(), {}, { timeoutMs: 600_000 }))
    await vi.advanceTimersByTimeAsync(CALL_MAX_MS - 1)
    expect(children[0]!.killed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(await running).toBe('deadline')
    expect(children[0]!.killed).toEqual(['SIGKILL'])
    expect(readdirSync(root)).toEqual([])
  })
})

describe('the leftovers of a dead caller (Copilot as a model server)', () => {
  const OLD = (Date.now() - SWEEP_AFTER_MS - 60_000) / 1000
  /** A folder named `name` in `root`, holding a file, its time set to `secs` (seconds since 1970). */
  const folder = (root: string, name: string, secs = Date.now() / 1000): string => {
    const path = join(root, name)
    mkdirSync(join(path, 'home'), { recursive: true })
    writeFileSync(join(path, 'home', 'events.jsonl'), 'USER TEXT')
    utimesSync(path, secs, secs)
    return path
  }

  it('are swept when the post is made and before each call: an old call folder goes; a fresh one, another name and an old file stay', async () => {
    expect(SWEEP_AFTER_MS).toBe(CALL_MAX_MS + 60_000)
    const root = scratch('copilot-root-')
    folder(root, 'aaaaaaaaaaaaaaaa', OLD)
    folder(root, 'bbbbbbbbbbbbbbbb')
    folder(root, 'not-a-call-folder', OLD)
    folder(root, 'ABCDEF0123456789', OLD)
    folder(root, 'aaaaaaaaaaaaaaa', OLD)
    writeFileSync(join(root, 'cccccccccccccccc'), 'a file')
    utimesSync(join(root, 'cccccccccccccccc'), OLD, OLD)
    const f = fake({ stdout: 'ok\n' })
    const post = copilotPost({ program: f.program, env: ENV, root })
    const left = ['ABCDEF0123456789', 'aaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc', 'not-a-call-folder']
    expect(readdirSync(root).sort()).toEqual(left)
    // a folder a caller left after the post was made goes before the next call
    folder(root, 'dddddddddddddddd', OLD)
    await post(URL_ANY, body(), {}, { timeoutMs: 10_000 })
    expect(readdirSync(root).sort()).toEqual(left)
  })

  it('a link planted in the call root, or in an old call folder, is never followed', async () => {
    const root = scratch('copilot-root-')
    const elsewhere = scratch('copilot-elsewhere-')
    const kept = folder(elsewhere, 'eeeeeeeeeeeeeeee', OLD)
    symlinkSync(kept, join(root, 'ffffffffffffffff'))
    const old = folder(root, '0123456789abcdef')
    symlinkSync(elsewhere, join(old, 'home', 'link'))
    utimesSync(old, OLD, OLD)
    copilotPost({ program: '/x/copilot', env: ENV, root })
    expect(readdirSync(root)).toEqual(['ffffffffffffffff'])
    expect(readdirSync(join(kept, 'home'))).toEqual(['events.jsonl'])
    expect(readdirSync(elsewhere)).toEqual(['eeeeeeeeeeeeeeee'])
  })
})

describe('findCopilot (Copilot as a model server)', () => {
  it('finds copilot, not claude, by findClaude\'s rule: PATH, then the fixed places, then home; an untrusted first find gives none', () => {
    const dir = realpathSync(scratch('copilot-finder-'))
    const program = (rel: string, mode = 0o755): string => {
      const file = join(dir, rel)
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, '#!/bin/sh\nexit 0\n')
      chmodSync(file, mode)
      return file
    }
    program('a/claude')
    expect(findCopilot({ PATH: join(dir, 'a') }, join(dir, 'home'), [])).toBeUndefined()
    const fixed = program('fixed/copilot')
    expect(findCopilot({ PATH: join(dir, 'a') }, join(dir, 'home'), [fixed])).toBe(fixed)
    const onPath = program('b/copilot')
    expect(findCopilot({ PATH: `${join(dir, 'a')}:${join(dir, 'b')}` }, join(dir, 'home'), [fixed])).toBe(onPath)
    const inHome = program('home/.local/bin/copilot')
    expect(findCopilot({}, join(dir, 'home'), [])).toBe(inHome)
    program('c/copilot', 0o775)
    expect(findCopilot({ PATH: join(dir, 'c') }, join(dir, 'home'), [fixed])).toBeUndefined()
  })

  it('looks in PATH, /opt/homebrew/bin, /usr/local/bin, ~/.local/bin and ~/.npm-global/bin, never in ~/.claude/local', () => {
    expect(COPILOT_SYSTEM_PATHS).toEqual(['/opt/homebrew/bin/copilot', '/usr/local/bin/copilot'])
    expect(COPILOT_HOME_PATHS).toEqual(['.local/bin', '.npm-global/bin'])
    const home = realpathSync(scratch('copilot-finder-'))
    const program = (rel: string): string => {
      const file = join(home, rel)
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, '#!/bin/sh\nexit 0\n')
      chmodSync(file, 0o755)
      return file
    }
    program('.claude/local/copilot')
    expect(findCopilot({}, home, [])).toBeUndefined()
    const npm = program('.npm-global/bin/copilot')
    expect(findCopilot({}, home, [])).toBe(npm)
    const local = program('.local/bin/copilot')
    expect(findCopilot({}, home, [])).toBe(local)
  })
})
