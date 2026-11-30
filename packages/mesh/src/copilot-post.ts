// The model call for a Copilot server (Copilot as a model server): a Post that runs the installed
// copilot program once, signed in with the person's own Copilot plan, in place of an HTTP request.
// It takes the OpenAI-style body the callers already build (requestBody), reads the model and the
// first system and user messages from it, and ignores the URL, the headers, max_tokens, sampling and
// chat_template_kwargs. Each call gets its own private folder, <root>/<16 hex>/, removed whatever the
// outcome: `home/` is the program's COPILOT_HOME (so nothing of the person's Copilot settings,
// instructions, agents or MCP servers is read), holding the system message as a custom agent's
// text in a 0600 file (never on the command line, where other processes could read it); `cwd/` is
// its empty working folder; `logs/` and `usage.json` take what it writes. It runs without a shell,
// with every tool, the built-in MCP servers, custom instructions, account history sync and the
// retrieval of the person's skills switched off, an allow-listed environment (so no
// COPILOT_GITHUB_TOKEN, GH_TOKEN or GITHUB_TOKEN reaches it: it runs on the stored Copilot
// sign-in or not at all), and the user text on stdin. Its stdout
// is the answer; its stderr, its error sentence and its path are never forwarded, logged or printed.
import { spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { transportError } from './backend.js'
import type { HttpReply, Post } from './backend.js'
import { CALL_MAX_MS, CLAUDE_ENV, FLOOR_TOKENS_PER_S, STDOUT_MAX } from './claude-post.js'
import { launchOf, modelFits } from './mesh-config.js'

/** The tools the program is denied: every one it has, so the model can only answer in text. */
export const COPILOT_EXCLUDED_TOOLS: readonly string[] = [
  'bash', 'list_bash', 'read_bash', 'stop_bash', 'apply_patch', 'create', 'edit', 'view', 'list_agents', 'read_agent', 'task',
  'write_agent', 'ask_user', 'glob', 'grep', 'rg', 'skill', 'web_fetch', 'sql', 'fetch_copilot_cli_documentation', 'store_memory',
]
/** The most a custom agent's text may hold (Copilot's documented limit). */
export const AGENT_TEXT_MAX = 30_000
/** The custom agent each call names, `home/agents/<name>.agent.md`. */
const AGENT = 'inbox'
const USAGE_MAX = 1024 * 1024

export type CopilotPostOptions = { program: string; env: NodeJS.ProcessEnv; root: string; spawn?: typeof nodeSpawn; now?: () => number }

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
/** A token figure: a safe integer of at least 0. */
const count = (v: unknown): number | undefined => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined)

/** The model and the first system and user messages of a requestBody, or undefined. */
function request(body: string): { model: string; system: string; user: string } | undefined {
  try {
    const parsed = obj(JSON.parse(body))
    const messages = Array.isArray(parsed.messages) ? parsed.messages.map(obj) : []
    const system = messages.find((m) => m.role === 'system')?.content
    const user = messages.find((m) => m.role === 'user')?.content
    const model = parsed.model
    // only a plain name reaches --model, and never one that reads as a switch
    if (!modelFits('copilot', model)) return undefined
    return typeof system === 'string' && system.length <= AGENT_TEXT_MAX && typeof user === 'string' ? { model, system, user } : undefined
  } catch {
    return undefined
  }
}

/** A call folder's name: 8 random bytes in hex. */
const CALL_NAME = /^[0-9a-f]{16}$/
/** No call outlives its time limit, so a call folder older than that and a minute is a dead caller's. */
export const SWEEP_AFTER_MS = CALL_MAX_MS + 60_000

/**
 * Removes what dead callers left under `root` (a crash, a kill, a quit mid-call): folders named as a
 * call's are, last changed over SWEEP_AFTER_MS ago. One call runs at a time per server, so such a
 * folder has no live owner. A link is never followed, and no other name is touched.
 */
export function sweepCalls(root: string, now = Date.now()): void {
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return
  }
  for (const name of names) {
    if (!CALL_NAME.test(name)) continue
    const folder = join(root, name)
    try {
      const stat = lstatSync(folder)
      if (stat.isDirectory() && now - stat.mtimeMs > SWEEP_AFTER_MS) rmSync(folder, { recursive: true, force: true })
    } catch {
      // gone already, or not this user's to remove
    }
  }
}

/** The custom agent file: no tools, the system message as its text. */
const agentText = (system: string): string => `---\ndescription: Agent Inbox model call\ntools: []\n---\n${system}`

/** The token figures and API time in the usage file, when it is a JSON object (never more than 1 MiB is read). */
function readUsage(file: string): { input?: number; output?: number; apiMs?: number } {
  let fd: number | undefined
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > USAGE_MAX) return {}
    const parsed = obj(JSON.parse(readFileSync(fd, 'utf8')))
    const details = obj(parsed.tokenDetails)
    const figure = (name: string): number | undefined => count(obj(details[name]).tokenCount)
    const [input, read, written, output] = [figure('input'), figure('cache_read'), figure('cache_write'), figure('output')]
    return {
      ...(input !== undefined && read !== undefined && written !== undefined ? { input: input + read + written } : {}),
      ...(output !== undefined ? { output } : {}),
      ...(num(parsed.totalApiDurationMs) !== undefined ? { apiMs: num(parsed.totalApiDurationMs) } : {}),
    }
  } catch {
    return {}
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* closed */ }
  }
}

/** The OpenAI-shaped 200 for an answer, with the usage file's figures when it has them. */
function reply(content: string, used: { input?: number; output?: number; apiMs?: number }, wallMs: number): HttpReply {
  const counts = { ...(used.input !== undefined ? { prompt_tokens: used.input } : {}), ...(used.output !== undefined ? { completion_tokens: used.output } : {}) }
  // as claudePost: the start-up counts as prompt time, so no model load is booked, and the rate
  // never reads below the callers' default
  const api = used.apiMs
  const timings = api === undefined ? undefined : {
    prompt_ms: Math.max(0, wallMs - api), predicted_ms: api, predicted_n: Math.max(used.output ?? 0, Math.ceil((FLOOR_TOKENS_PER_S * api) / 1000)),
  }
  return {
    status: 200,
    body: JSON.stringify({
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      ...(Object.keys(counts).length ? { usage: counts } : {}),
      ...(timings ? { timings } : {}),
    }),
  }
}

/** A Post that runs `program` once per call, in a new folder under `root`; `spawn` and `now` are test seams. */
export function copilotPost(options: CopilotPostOptions): Post {
  const spawn = options.spawn ?? nodeSpawn
  const now = options.now ?? (() => performance.now())
  const allowed = Object.fromEntries(CLAUDE_ENV.filter((name) => options.env[name] !== undefined).map((name) => [name, options.env[name]]))
  // made when an agent or a made agent starts on the server: what a dead caller left goes now
  sweepCalls(options.root)
  return (_url, body, _headers, { timeoutMs, signal }) => new Promise((resolve, reject) => {
    const asked = request(body)
    if (!asked) return reject(transportError('invalid'))
    if (signal?.aborted) return reject(transportError('aborted'))
    sweepCalls(options.root)
    const call = join(options.root, randomBytes(8).toString('hex'))
    const remove = (): void => { try { rmSync(call, { recursive: true, force: true }) } catch { /* gone */ } }
    const home = join(call, 'home')
    const usageFile = join(call, 'usage.json')
    try {
      mkdirSync(call, { mode: 0o700 })
      for (const folder of [home, join(home, 'agents'), join(call, 'cwd'), join(call, 'logs')]) mkdirSync(folder, { mode: 0o700 })
      const fd = openSync(join(home, 'agents', `${AGENT}.agent.md`), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try {
        writeFileSync(fd, agentText(asked.system))
      } finally {
        closeSync(fd)
      }
    } catch {
      remove()
      return reject(transportError('unreachable'))
    }
    const argv = [
      '-s', '--model', asked.model, '--agent', AGENT, '--excluded-tools', ...COPILOT_EXCLUDED_TOOLS, '--disable-builtin-mcps',
      '--no-custom-instructions', '--no-ask-user', '--no-auto-update', '--disable-client-telemetry', '--no-color', '--sync-session=off',
      // the person's skills are never offered to the model by embedding retrieval (kept in this call's home only)
      '--dynamic-retrieval', 'skills=off', '--log-dir', join(call, 'logs'), '--usage-output-file', usageFile,
    ]
    const started = now()
    let child: ChildProcess
    try {
      // a #!/usr/bin/env node program runs with this Node, never one the child's PATH finds first
      const { command, args } = launchOf(options.program)
      // its own process group, so the time limit also stops the program the npm loader starts.
      // COPILOT_DISABLE_LOGIN_SHELL_ENV: on macOS the program otherwise runs `bash -l` once and
      // applies what the person's login profile exports, which can hold tokens
      child = spawn(command, [...args, ...argv], { cwd: join(call, 'cwd'), env: { ...allowed, COPILOT_DISABLE_LOGIN_SHELL_ENV: '1', COPILOT_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: true })
    } catch {
      remove()
      return reject(transportError('unreachable'))
    }
    let settled = false
    // killed outright, with everything it started: nothing it holds is worth a graceful stop
    const stop = (): void => {
      try {
        if (child.pid === undefined) throw new Error('no pid')
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    const finish = (error?: Error, value?: HttpReply): void => {
      if (settled) return
      settled = true
      remove()
      clearTimeout(deadline)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value!)
    }
    const fail = (reason: 'deadline' | 'aborted' | 'too-large'): void => {
      if (settled) return
      stop()
      finish(transportError(reason))
    }
    const onAbort = (): void => fail('aborted')
    const deadline = setTimeout(() => fail('deadline'), Math.max(0, Math.min(timeoutMs, CALL_MAX_MS)))
    signal?.addEventListener('abort', onAbort, { once: true })
    const chunks: Buffer[] = []
    let size = 0
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > STDOUT_MAX) fail('too-large')
      else chunks.push(chunk)
    })
    // stderr is drained and dropped; a stdin the program closed early is not an error here
    child.stderr?.resume()
    child.stdin?.on('error', () => {})
    child.on('error', () => finish(transportError('unreachable')))
    child.on('close', (code: number | null) => {
      // a call that already ended (time limit, cancel) is removed again now that nothing writes to it
      if (settled) return remove()
      const stdout = Buffer.concat(chunks).toString('utf8')
      // a refused model exits non-zero before any answer: the word claudePost gives a model it refuses
      if (code !== 0) return finish(transportError(stdout ? 'unreachable' : 'invalid'))
      // the answer as the model wrote it: its callers deal with a fence themselves
      const content = stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout
      if (!content) return finish(transportError('unreachable'))
      finish(undefined, reply(content, readUsage(usageFile), now() - started))
    })
    child.stdin?.end(asked.user)
  })
}
