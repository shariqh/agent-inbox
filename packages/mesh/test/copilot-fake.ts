// A fake copilot program for the tests (Copilot as a model server): a Node script named `copilot`
// in a scratch folder that records its argv, cwd, environment, stdin and pid, and the text and mode
// of the agent file `--agent <name>` names under COPILOT_HOME (read while it runs), then behaves as
// `<folder>/behaviour.json` says: it writes the usage file `--usage-output-file` names and prints
// its answer. The real copilot is never run. Its environment is the agent's allow-list, so it reads
// its behaviour from that file, never from a variable.
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'

export type Behaviour = {
  /** what it prints on stdout, as is */
  stdout?: string
  code?: number
  /** what it writes to the usage file (a string as is, anything else as JSON); none when undefined */
  usage?: unknown
  /** wait this long before answering */
  delayMs?: number
  /** never answer */
  hang?: boolean
  /** start a child of its own that never ends (as the npm loader runs the native program), then never answer */
  hangWithChild?: boolean
  /** ignore SIGTERM */
  stubborn?: boolean
  /** answer without reading stdin */
  skipStdin?: boolean
  /** print this many bytes of x */
  flood?: number
  /** write `text` to stderr again and again, `bytes` in all, before it answers */
  stderr?: { text: string; bytes: number }
}
export type Seen = {
  argv: string[]; cwd: string; env: Record<string, string>; stdin: string; pid: number
  agentFile?: string; agentMode?: number; childPid?: number
  /** the modes of the call folder (its working folder's parent) and of home, home/agents, cwd and logs */
  modes?: Record<'call' | 'home' | 'agents' | 'cwd' | 'logs', number>
}

/** A fake or its child that nothing stopped ends itself after this long: a run that was interrupted cannot clean up (#786). */
const LIFETIME_MS = 120_000

const SCRIPT = `
setTimeout(() => process.exit(137), ${LIFETIME_MS}).unref()
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process')
const dir = path.dirname(fs.realpathSync(process.argv[1]))
const b = JSON.parse(fs.readFileSync(path.join(dir, 'behaviour.json'), 'utf8'))
const arg = (name) => { const at = process.argv.indexOf(name); return at >= 0 ? process.argv[at + 1] : undefined }
let before = 0
const record = (stdin, extra) => {
  const seenFile = path.join(dir, 'seen.json')
  const seen = fs.existsSync(seenFile) ? JSON.parse(fs.readFileSync(seenFile, 'utf8')) : []
  before = seen.length
  const home = process.env.COPILOT_HOME, agent = arg('--agent')
  const file = home && agent ? path.join(home, 'agents', agent + '.agent.md') : undefined
  const found = file && fs.existsSync(file) ? { agentFile: fs.readFileSync(file, 'utf8'), agentMode: fs.statSync(file).mode & 0o777 } : {}
  const call = path.dirname(process.cwd())
  const modeOf = (p) => (fs.existsSync(p) ? fs.statSync(p).mode & 0o777 : -1)
  const modes = home ? { call: modeOf(call), home: modeOf(home), agents: modeOf(path.join(home, 'agents')), cwd: modeOf(process.cwd()), logs: modeOf(arg('--log-dir') ?? path.join(call, 'logs')) } : undefined
  seen.push({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env, stdin, pid: process.pid, ...found, ...(modes ? { modes } : {}), ...extra })
  // written whole, then renamed, so a test never reads half of it
  fs.writeFileSync(seenFile + '.tmp', JSON.stringify(seen))
  fs.renameSync(seenFile + '.tmp', seenFile)
}
if (b.stubborn) process.on('SIGTERM', () => {})
const answer = () => {
  if (b.hang) return setInterval(() => {}, 1000)
  if (b.stderr) {
    let left = b.stderr.bytes
    while (left > 0) { const piece = b.stderr.text.slice(0, left); process.stderr.write(piece); left -= piece.length }
  }
  const usageFile = arg('--usage-output-file')
  if (usageFile && b.usage !== undefined) fs.writeFileSync(usageFile, typeof b.usage === 'string' ? b.usage : JSON.stringify(b.usage))
  if (b.flood) process.stdout.write('x'.repeat(b.flood))
  else if (b.stdout !== undefined) process.stdout.write(b.stdout)
  process.exitCode = b.code ?? 0
}
const go = (stdin) => {
  if (b.hangWithChild) {
    const child = cp.spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); setTimeout(() => process.exit(137), ${LIFETIME_MS})'], { stdio: 'ignore' })
    record(stdin, { childPid: child.pid })
    return setInterval(() => {}, 1000)
  }
  record(stdin, {})
  b.delayMs ? setTimeout(answer, b.delayMs) : answer()
}
if (b.skipStdin) go('')
else { let text = ''; process.stdin.setEncoding('utf8').on('data', (c) => { text += c }).on('end', () => go(text)) }
`

const folders: string[] = []
const killed = new Set<number>()

/**
 * SIGKILLs every process the fakes made so far recorded: each fake copilot and the stubborn child it started.
 * Only recorded ids, never a name, and each id once, so a reused id is never hit. Runs after every test that
 * imports this file, so a test that failed or timed out leaves nothing behind (#786).
 */
export function killRecorded(): void {
  for (const dir of folders) {
    const file = join(dir, 'seen.json')
    if (!existsSync(file)) continue
    let calls: Seen[] = []
    try { calls = JSON.parse(readFileSync(file, 'utf8')) as Seen[] } catch { /* half written: the lifetime limit ends it */ }
    for (const pid of calls.flatMap((c) => [c.pid, c.childPid])) {
      if (pid === undefined || killed.has(pid)) continue
      killed.add(pid)
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    }
  }
}
// Registered only under vitest, so a script can still import the fake.
if (process.env['VITEST']) afterEach(killRecorded)

/**
 * A folder holding a fake `copilot` (0755) behaving as `behaviour` says; with `envNode`, its first line
 * is `#!/usr/bin/env node`, as on the npm-installed program, instead of this Node's own path.
 */
export function fakeCopilot(behaviour: Behaviour, dir = mkdtempSync(join(tmpdir(), 'copilot-fake-')), { envNode = false } = {}): { dir: string; program: string; set: (b: Behaviour) => void; seen: () => Seen[] } {
  folders.push(dir)
  const program = join(dir, 'copilot')
  writeFileSync(program, `#!${envNode ? '/usr/bin/env node' : process.execPath}\n${SCRIPT}`)
  chmodSync(program, 0o755)
  const set = (b: Behaviour): void => writeFileSync(join(dir, 'behaviour.json'), JSON.stringify(b))
  set(behaviour)
  const seen = (): Seen[] => (existsSync(join(dir, 'seen.json')) ? JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) as Seen[] : [])
  return { dir, program, set, seen }
}

/** The usage file copilot writes when a session ends, with the figures that matter here. */
export const usage = (input = 4, cacheRead = 1571, cacheWrite = 2460, output = 10, apiMs: number | null = 900): Record<string, unknown> => ({
  totalPremiumRequestCost: 1, totalUserRequests: 1, totalNanoAiu: 32861000,
  tokenDetails: { input: { tokenCount: input }, cache_read: { tokenCount: cacheRead }, cache_write: { tokenCount: cacheWrite }, output: { tokenCount: output } },
  ...(apiMs === null ? {} : { totalApiDurationMs: apiMs }),
  lastCallInputTokens: input + cacheRead + cacheWrite, lastCallOutputTokens: output,
})
