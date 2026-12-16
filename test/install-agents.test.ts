import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { constants } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { readCliShim } from '../src/agent-hosts.js'
import { hooksHome, stageRuntime } from './hooks-runtime.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { pidIn } from './wait.js'

// A signal-driven rollback runs each undo step as its own Node process through
// scripts/run-isolated.mjs (#211), and each step may take up to its own 30 s
// bound. On a loaded CI runner, startup alone can push the whole rollback past
// the default 15 s test timeout, so these tests get room to finish (#356).
const SIGNAL_ROLLBACK_TIMEOUT_MS = 60_000
// A SIGKILLed installer cannot stop its in-flight host call: only its bound does,
// so the test that kills one shortens the bound.
const SHORT_HOST_BOUND_MS = '3000'

const REPO = resolve(import.meta.dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'install-agents.sh')
const HOOK_SCRIPT = join(REPO, 'scripts', 'install-hooks.sh')
const BEGIN = '<!-- agent-inbox:begin -->'
const END = '<!-- agent-inbox:end -->'
const SNIPPET_PATH = join(REPO, 'docs', 'reporting-snippet.md')
// The live import the owner keeps in ~/.claude/CLAUDE.md, verbatim in shape.
const IMPORT_LINE = `@${SNIPPET_PATH}`
// Two strings that exist ONLY in the shared snippet — neither host appendix
// contains them — so their presence/absence is exactly "was the snippet inlined".
const SNIPPET_LINE = 'One ask, one surface'
const SNIPPET_HEADING = '## Subagents'
// What `--target all` says on a machine without OpenCode (#707)
const OPENCODE_SKIPPED = 'opencode: not installed (no opencode command and no ~/.config/opencode); skipped\n'

afterEach(removeScratchDirs)

// Every fake below that waits on the test gives up on its own and exits 124
// after FAKE_WAIT_LIMIT_S seconds (default 120, twice the suite's longest test
// timeout), so a fake left behind by a dead Vitest worker cannot keep an
// installer waiting on it for days (#286). `perSecond` is how many times the
// calling loop runs per second; slow ticks only make the bound longer.
function boundedWait(perSecond: number): string {
  return `fake_waited=$((\${fake_waited:-0} + 1)); [ "$fake_waited" -lt $((\${FAKE_WAIT_LIMIT_S:-120} * ${perSecond})) ] || exit 124`
}

interface Fixture {
  home: string
  env: NodeJS.ProcessEnv
  claudeFile: string
  copilotFile: string
  log: string
  fakebin: string
  state: string
  // The installer's TMPDIR, so its private work directory can be inspected.
  tmp: string
}

// A CLAUDE_CONFIG_DIR, COPILOT_HOME, OPENCODE_CONFIG_DIR or OpenCode switch for CLAUDE.md exported by the shell that
// runs the tests never reaches a fixture (#641, #707, #718, #638).
function withoutConfigDir(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const {
    CLAUDE_CONFIG_DIR: _ignored, COPILOT_HOME: _copilot, OPENCODE_CONFIG_DIR: _opencode,
    OPENCODE_DISABLE_CLAUDE_CODE: _claudeCode, OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: _claudePrompt, ...rest
  } = env
  return rest
}

function fixture(): Fixture {
  const home = scratchDir('agent-installer-')
  const fakebin = join(home, 'fakebin')
  const state = join(home, 'state')
  const log = join(home, 'cli.log')
  const tmp = join(home, 'tmp')
  mkdirSync(fakebin)
  mkdirSync(state)
  mkdirSync(tmp)

  // A second Claude Code config folder (#641): with CLAUDE_CONFIG_DIR set, the
  // fake claude is that folder's CLI. Its state, its FAIL_*/HANG_* knobs and its
  // log lines use the key claude@cfg (logged as claude@<dir>), its config is
  // <dir>/.claude.json, merged like the real CLI's, and it creates the folder as
  // the real CLI does. A folder outside this HOME exits 97 before anything, so
  // no test can ever reach a real config folder. Unset, nothing changes.
  const cli = `#!/bin/sh
name="$(basename "$0")"
key="$name"
label="$name"
if [ -n "\${CLAUDE_CONFIG_DIR:-}" ]; then
  case "$CLAUDE_CONFIG_DIR" in
    "$HOME"/*) ;;
    *) echo "fake $name: CLAUDE_CONFIG_DIR is outside the test HOME" >&2; exit 97 ;;
  esac
fi
if [ "$name" = claude ]; then config="$CLAUDE_CONFIG"; else config="$COPILOT_CONFIG"; fi
if [ "$name" = claude ] && [ -n "\${CLAUDE_CONFIG_DIR:-}" ]; then
  mkdir -p "$CLAUDE_CONFIG_DIR"
  key="claude@cfg"
  label="claude@$CLAUDE_CONFIG_DIR"
  config="$CLAUDE_CONFIG_DIR/.claude.json"
fi
# Merges or deletes the agent-inbox entry of the second folder's config; the
# arguments after -- become its command and args.
cfg_write() {
  "${process.execPath}" -e '
    const fs = require("node:fs")
    const [file, op, ...rest] = process.argv.slice(1)
    let parsed = {}
    try { parsed = JSON.parse(fs.readFileSync(file, "utf8")) } catch {}
    parsed.mcpServers ??= {}
    if (op === "add") {
      const after = rest.slice(rest.indexOf("--") + 1)
      parsed.mcpServers["agent-inbox"] = { type: "stdio", command: after[0], args: after.slice(1), env: {} }
    } else delete parsed.mcpServers["agent-inbox"]
    fs.writeFileSync(file, JSON.stringify(parsed) + "\\n")
  ' "$config" "$@"
}
printf '%s %s\\n' "$label" "$*" >> "$INSTALL_LOG"
# SLOW_CLI: a healthy but slow host, this many seconds per command (an add writes first, then waits).
if [ -n "\${SLOW_CLI:-}" ] && [ "$1:$2" != mcp:add ]; then sleep "$SLOW_CLI"; fi
case "$1:$2" in
  mcp:get)
    # HANG_GET_AFTER_ADD: the check answers until this host's add has started hanging (HANG_ADD), then hangs too.
    if [ "\${HANG_GET:-}" = "$key" ] || { [ "\${HANG_GET_AFTER_ADD:-}" = "$key" ] && [ -f "$INSTALL_STATE/$key.hanging" ]; }; then
      printf '%s\\n' "$$" > "$INSTALL_STATE/$key.get-pid"
      while :; do sleep 1; ${boundedWait(1)}; done
    fi
    test "\${FAIL_GET:-}" != "$key" || exit 9
    test -f "$INSTALL_STATE/$key" || exit 1
    if [ "$name" = claude ]; then
      echo "  Scope: \${CLAUDE_SCOPE:-User config} (available in all your projects)"
    else
      echo "{ \\"agent-inbox\\": { \\"source\\": \\"\${COPILOT_SCOPE:-user}\\" } }"
    fi
    ;;
  mcp:add)
    test "\${FAIL_ADD:-}" != "$key" || exit 9
    if [ "\${CORRUPT_CONFIG_ON_ADD:-}" = "$key" ]; then
      touch "$INSTALL_STATE/$key"
      printf '{ not json\\n' > "$config"
      exit 0
    fi
    if [ "\${MUTATE_THEN_HANG_ADD:-}" = "$key" ]; then
      touch "$INSTALL_STATE/$key"
      printf '{"mcpServers":{"agent-inbox":{"command":"partial"}}}\\n' > "$config"
      touch "$INSTALL_STATE/$key.mutated"
      trap 'exit 143' TERM INT
      while :; do sleep 1; ${boundedWait(1)}; done
    fi
    if [ "\${HANG_ADD:-}" = "$key" ]; then
      printf '%s\\n' "$$" > "$INSTALL_STATE/$key.hanging-pid"
      touch "$INSTALL_STATE/$key.hanging"
      trap 'exit 143' TERM INT
      while :; do sleep 1; ${boundedWait(1)}; done
    fi
    if [ "\${FAIL_ADD_ONCE:-}" = "$key" ] && [ ! -f "$INSTALL_STATE/$key.add-failed" ]; then
      touch "$INSTALL_STATE/$key.add-failed"
      exit 9
    fi
    touch "$INSTALL_STATE/$key"
    if [ "$key" = "claude@cfg" ]; then cfg_write add "$@"
    else printf '{"mcpServers":{"agent-inbox":{"command":"%s"}}}\\n' "$*" > "$config"
    fi
    if [ -n "\${SLOW_CLI:-}" ]; then touch "$INSTALL_STATE/$key.added"; sleep "$SLOW_CLI"; fi
    ;;
  mcp:remove)
    test "\${FAIL_REMOVE:-}" != "$key" || exit 9
    if [ "\${MUTATE_THEN_HANG_REMOVE:-}" = "$key" ]; then
      printf '{"mcpServers":{}}\\n' > "$config"
      printf '%s\\n' "$$" > "$INSTALL_STATE/$key.remove-pid"
      while :; do sleep 1; ${boundedWait(1)}; done
    fi
    if [ "\${HANG_REMOVE:-}" = "$key" ]; then
      printf '%s\\n' "$$" > "$INSTALL_STATE/$key.remove-pid"
      while :; do sleep 1; ${boundedWait(1)}; done
    fi
    # Like the real hosts, refuse to remove a server that is not registered.
    if [ ! -f "$INSTALL_STATE/$key" ]; then
      echo "No user-scoped MCP server found with name: agent-inbox" >&2
      exit 1
    fi
    rm -f "$INSTALL_STATE/$key"
    if [ "$key" = "claude@cfg" ]; then cfg_write remove
    else printf '{"mcpServers":{}}\\n' > "$config"
    fi
    if [ "\${SIGNAL_AFTER_REMOVE:-}" = "$key" ]; then kill -TERM $$; fi
    if [ "\${PAUSE_AFTER_REMOVE:-}" = "$key" ]; then
      touch "$INSTALL_STATE/$key.removed"
      while [ ! -f "$INSTALL_STATE/$key.release" ]; do sleep 0.05; ${boundedWait(20)}; done
    fi
    ;;
  *) exit 2 ;;
esac
`
  for (const name of ['claude', 'copilot']) {
    const path = join(fakebin, name)
    writeFileSync(path, cli)
    chmodSync(path, 0o755)
  }
  writeFileSync(join(fakebin, 'jq'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(fakebin, 'jq'), 0o755)
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/lockf')) {
    const lockCommand = spawnSync('/bin/sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).stdout.trim()
    if (!lockCommand) throw new Error('install-agents tests require flock')
    symlinkSync(lockCommand, join(fakebin, 'flock'))
  }

  const selftest = join(home, 'selftest.js')
  const selftestMarker = join(state, 'selftest-ran')
  const entry = join(home, 'mcp-server.js')
  writeFileSync(selftest, "require('node:fs').writeFileSync(process.env.SELFTEST_MARKER, '')\n")
  writeFileSync(entry, 'process.exit(0)\n')

  const claudeFile = join(home, '.claude', 'CLAUDE.md')
  const copilotFile = join(home, '.copilot', 'copilot-instructions.md')
  mkdirSync(dirname(claudeFile), { recursive: true })
  mkdirSync(dirname(copilotFile), { recursive: true })
  writeFileSync(claudeFile, '# Claude personal rules\n\nKeep this.\n')
  writeFileSync(copilotFile, '# Copilot personal rules\n\nKeep this too.\n')
  const claudeConfig = join(home, '.claude.json')
  const copilotConfig = join(home, '.copilot', 'mcp-config.json')
  writeFileSync(claudeConfig, '{"mcpServers":{}}\n')
  writeFileSync(copilotConfig, '{"mcpServers":{}}\n')

  return {
    home,
    claudeFile,
    copilotFile,
    log,
    fakebin,
    state,
    tmp,
    env: {
      ...withoutConfigDir(process.env),
      HOME: home,
      // #703: OpenCode's folder is under this scratch HOME, and no opencode is on PATH
      XDG_CONFIG_HOME: join(home, '.config'),
      TMPDIR: tmp,
      PATH: `${fakebin}:/usr/bin:/bin`,
      AGENT_INBOX_NODE: process.execPath,
      AGENT_INBOX_MCP_ENTRY: entry,
      AGENT_INBOX_SELFTEST_ENTRY: selftest,
      SELFTEST_MARKER: selftestMarker,
      INSTALL_LOG: log,
      INSTALL_STATE: state,
      CLAUDE_CONFIG: claudeConfig,
      COPILOT_CONFIG: copilotConfig,
    },
  }
}

function run(f: Fixture, args: string[] = []) {
  const result = spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: f.env })
  return { code: result.status, out: result.stdout, err: result.stderr }
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1
}

// The managed region only, so "the installer wrote X" cannot be satisfied by an
// X the human already had somewhere else in the file.
function managedBlock(text: string): string {
  const start = text.indexOf(BEGIN)
  const stop = text.indexOf(END)
  expect(start, 'managed begin marker').toBeGreaterThanOrEqual(0)
  expect(stop, 'managed end marker').toBeGreaterThan(start)
  return text.slice(start, stop + END.length)
}

// A directive only counts if it reaches THIS repo's snippet, so a fixture that
// spells the path differently has to genuinely land on the same file.
function linkSnippet(at: string): void {
  mkdirSync(dirname(at), { recursive: true })
  symlinkSync(SNIPPET_PATH, at)
}

function backups(file: string): string[] {
  const base = file.slice(file.lastIndexOf('/') + 1)
  return readdirSync(dirname(file)).filter((name) => name.startsWith(`${base}.bak.`))
}

function shareInstructionFile(f: Fixture): string {
  const shared = join(f.home, 'dotfiles', 'shared-agent-instructions.md')
  mkdirSync(dirname(shared), { recursive: true })
  writeFileSync(shared, '# Shared agent rules\n\nKeep this shared.\n')
  rmSync(f.claudeFile)
  rmSync(f.copilotFile)
  symlinkSync(shared, f.claudeFile)
  symlinkSync(shared, f.copilotFile)
  return shared
}

async function waitFor(path: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

async function waitForGone(pid: number): Promise<void> {
  const deadline = Date.now() + 15_000
  while (true) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for pid ${pid}`)
    await new Promise((resolveWait) => setTimeout(resolveWait, 20))
  }
}

// The installer's private work directories (`mktemp -d` under its TMPDIR). A
// finished run leaves none behind unless it is keeping a recovery snapshot.
function workDirs(f: Fixture): string[] {
  return readdirSync(f.tmp)
    .filter((name) => name.startsWith('agent-inbox-install.'))
    .map((name) => join(f.tmp, name))
}

// Staged instruction copies and MCP restore temporaries are created beside the
// files they replace; none may outlive the run.
function stagedLeftovers(f: Fixture): string[] {
  const skillFolders = [join(f.home, '.claude', 'skills'), join(f.home, '.copilot', 'skills'), join(f.home, '.claude-work', 'skills'), join(f.home, '.config', 'opencode', 'skills')]
    .filter((dir) => existsSync(dir))
  return [f.home, dirname(f.claudeFile), dirname(f.copilotFile), ...skillFolders].flatMap((dir) =>
    readdirSync(dir).filter((name) => name.startsWith('.agent-inbox.') || name.startsWith('.agent-inbox-mcp.')))
}

// A user-scoped registration the installer did not write, beside an unrelated
// server, so an exact restore is distinguishable from a fresh registration.
function seedPriorRegistrations(f: Fixture): { claude: string; copilot: string } {
  const prior = (host: string): string => `${JSON.stringify({
    mcpServers: {
      'agent-inbox': { command: `/prior/${host}/node`, args: [`/prior/${host}/mcp-server.js`] },
      unrelated: { command: 'keep-me' },
    },
  }, null, 2)}\n`
  const claude = prior('claude')
  const copilot = prior('copilot')
  writeFileSync(f.env.CLAUDE_CONFIG!, claude)
  writeFileSync(f.env.COPILOT_CONFIG!, copilot)
  // The fake host CLIs report a user registration while its state file exists.
  writeFileSync(join(f.state, 'claude'), '')
  writeFileSync(join(f.state, 'copilot'), '')
  return { claude, copilot }
}

interface RunningInstaller {
  child: ChildProcess
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  stderr: () => string
}

// Spawned the way electron/setup-process.cjs runs Setup: /bin/bash leading
// its own process group, with stdout and stderr piped back to the parent.
function startInstaller(f: Fixture, args: string[]): RunningInstaller {
  const child = spawn('/bin/bash', [SCRIPT, ...args], {
    detached: true,
    env: f.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stdout!.resume()
  child.stderr!.setEncoding('utf8')
  child.stderr!.on('data', (chunk: string) => { stderr += chunk })
  // 'close', not 'exit': it also waits until everything written to stderr has
  // been read.
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child.once('close', (code, signal) => resolveExit({ code, signal }))
  })
  return { child, exited, stderr: () => stderr }
}

// What a crashed or force-quit app leaves its installer: nobody reads the pipes
// any more, so the installer's next write raises SIGPIPE.
async function closeParentPipes(child: ChildProcess): Promise<void> {
  await Promise.all([child.stdout!, child.stderr!].map((stream) =>
    new Promise<void>((resolveClose) => {
      stream.once('close', () => resolveClose())
      stream.destroy()
    })))
}

// Lets every paused fake (host CLI, mv or mktemp) finish.
function release(f: Fixture): void {
  for (const name of ['claude', 'copilot', 'mv', 'mktemp', 'rm']) writeFileSync(join(f.state, `${name}.release`), '')
}

// Never leaves a paused fake or a live installer behind a failed assertion.
function stopInstaller(f: Fixture, installer: RunningInstaller): void {
  release(f)
  if (installer.child.exitCode === null && installer.child.signalCode === null) {
    try {
      process.kill(-installer.child.pid!, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
}

type Exit = { code: number | null; signal: NodeJS.Signals | null }

const ISOLATE = join(REPO, 'scripts', 'run-isolated.mjs')

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// A cancel late in a wall-clock second: the installer's clock has whole seconds only, so this is when it is furthest off.
async function lateInSecond(): Promise<void> {
  while (Date.now() % 1000 < 950) await new Promise((resolveWait) => setTimeout(resolveWait, 5))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

// Claude Code and Copilot CLI are Node programs, and Node resets every
// inherited ignored signal except PIPE and XFSZ to its default at startup, so
// the rollback's `trap ''` cannot protect them. This fake Claude CLI runs on
// Node and, asked to remove, records its pid and pauses BEFORE removing
// anything until it is released.
function useNodeClaudeCli(f: Fixture): void {
  const cli = join(f.home, 'claude-cli.cjs')
  writeFileSync(cli, [
    "const fs = require('node:fs')",
    'const args = process.argv.slice(2)',
    // #641: a second config folder gets its own state, config and log prefix;
    // one outside the test HOME exits 97 before anything
    'const dir = process.env.CLAUDE_CONFIG_DIR || ""',
    "if (dir && !dir.startsWith(process.env.HOME + '/')) process.exit(97)",
    "if (dir) fs.mkdirSync(dir, { recursive: true })",
    "const state = process.env.INSTALL_STATE + (dir ? '/claude@cfg' : '/claude')",
    "const config = dir ? dir + '/.claude.json' : process.env.CLAUDE_CONFIG",
    "fs.appendFileSync(process.env.INSTALL_LOG, (dir ? 'claude@' + dir : 'claude') + ' ' + args.join(' ') + '\\n')",
    "const verb = args.slice(0, 2).join(' ')",
    "if (verb === 'mcp get') {",
    '  if (!fs.existsSync(state)) process.exit(1)',
    "  console.log('  Scope: User config (available in all your projects)')",
    "} else if (verb === 'mcp add') {",
    "  fs.writeFileSync(state, '')",
    "  fs.writeFileSync(config, JSON.stringify({ mcpServers: { 'agent-inbox': { command: args.join(' ') } } }) + '\\n')",
    "} else if (verb === 'mcp remove') {",
    "  fs.writeFileSync(state + '.removing', String(process.pid))",
    '  const giveUp = Date.now() + Number(process.env.FAKE_WAIT_LIMIT_S || 120) * 1000',
    '  setInterval(() => {',
    '    if (Date.now() >= giveUp) process.exit(124)',
    "    if (!fs.existsSync(state + '.release')) return",
    '    fs.rmSync(state, { force: true })',
    `    fs.writeFileSync(config, '{"mcpServers":{}}\\n')`,
    '    process.exit(0)',
    '  }, 20)',
    '} else process.exit(2)',
    '',
  ].join('\n'))
  writeFileSync(join(f.fakebin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`)
  chmodSync(join(f.fakebin, 'claude'), 0o755)
}

describe('agent setup installer', () => {
  it('is a dry run by default and changes neither instructions nor MCP config', () => {
    const f = fixture()
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')

    const result = run(f)

    expect(result.code).toBe(0)
    expect(result.err).toMatch(/dry run/i)
    expect(result.out).toContain('claude mcp add --scope user agent-inbox')
    expect(result.out).toContain('copilot mcp add agent-inbox')
    expect(result.out).toContain('One ask, one surface')
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(existsSync(f.log)).toBe(false)
    expect(existsSync(join(f.state, 'selftest-ran'))).toBe(false)
    expect(workDirs(f)).toEqual([])
  })

  it('--apply registers both MCP clients and installs distinct managed instruction blocks', () => {
    const f = fixture()
    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    const copilot = readFileSync(f.copilotFile, 'utf8')
    expect(claude).toContain('Keep this.')
    expect(copilot).toContain('Keep this too.')
    expect(claude).toContain(BEGIN)
    expect(copilot).toContain(BEGIN)
    expect(claude).toContain('Claude Code wake behavior')
    expect(claude).not.toContain('Copilot CLI wake behavior')
    expect(copilot).toContain('Copilot CLI wake behavior')
    expect(copilot).not.toContain('Claude Code wake behavior')
    expect(claude).toContain('One ask, one surface')
    expect(copilot).toContain('One ask, one surface')
    expect(claude).not.toContain('also raise a `flag')
    expect(copilot).not.toContain('also raise a `flag')
    const calls = readFileSync(f.log, 'utf8')
    expect(calls).toContain(`claude mcp add --scope user agent-inbox -- ${process.execPath}`)
    expect(calls).toContain(`copilot mcp add agent-inbox -- ${process.execPath}`)
    expect(readdirSync(dirname(f.claudeFile)).some((name) => name.startsWith('CLAUDE.md.bak.'))).toBe(true)
    expect(readdirSync(dirname(f.copilotFile)).some((name) => name.startsWith('copilot-instructions.md.bak.'))).toBe(true)
  })

  it('is idempotent: a second apply replaces its block and does not re-register either MCP', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)
    writeFileSync(f.log, '')

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(count(readFileSync(f.claudeFile, 'utf8'), BEGIN)).toBe(1)
    expect(count(readFileSync(f.copilotFile, 'utf8'), BEGIN)).toBe(1)
    const calls = readFileSync(f.log, 'utf8')
    expect(calls).toContain('claude mcp get agent-inbox')
    expect(calls).toContain('copilot mcp get agent-inbox')
    expect(calls).not.toContain('mcp add')
  })

  it('--force replaces existing registrations without touching unrelated instructions', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)
    writeFileSync(f.log, '')

    const result = run(f, ['--apply', '--force', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    const calls = readFileSync(f.log, 'utf8')
    expect(calls).toContain('copilot mcp remove agent-inbox')
    expect(calls).toContain('copilot mcp add agent-inbox')
    expect(calls).not.toContain('claude ')
    expect(readFileSync(f.copilotFile, 'utf8')).toContain('Keep this too.')
    // The replaced registration's snapshot is not kept once the install commits.
    expect(workDirs(f)).toEqual([])
  })

  it('--uninstall removes only managed content and the selected MCP registration', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)
    writeFileSync(f.log, '')

    const result = run(f, ['--apply', '--uninstall', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe('# Claude personal rules\n\nKeep this.\n')
    expect(readFileSync(f.copilotFile, 'utf8')).toContain(BEGIN)
    const calls = readFileSync(f.log, 'utf8')
    expect(calls).toContain('claude mcp remove --scope user agent-inbox')
    expect(calls).not.toContain('copilot ')
  })

  it('refuses to overwrite a file with unmatched managed markers', () => {
    const f = fixture()
    writeFileSync(f.copilotFile, `personal\n${BEGIN}\nbroken\n`)

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/unmatched managed markers/i)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(`personal\n${BEGIN}\nbroken\n`)
  })

  it('refuses reversed markers before invoking either host CLI', () => {
    const f = fixture()
    writeFileSync(f.copilotFile, `personal\n<!-- agent-inbox:end -->\nkeep\n${BEGIN}\nbroken\n`)

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/unmatched managed markers/i)
    expect(existsSync(f.log)).toBe(false)
    expect(readFileSync(f.copilotFile, 'utf8')).toContain('keep')
  })

  it('fails honestly on MCP registration errors and leaves instructions untouched', () => {
    const f = fixture()
    const before = readFileSync(f.copilotFile, 'utf8')
    f.env.FAIL_ADD = 'copilot'

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/could not register/i)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(before)
    // The add registered nothing, so the host refusing to remove it is not a
    // failed rollback: no warning, and no report or work directory left behind.
    expect(result.err).not.toMatch(/could not roll back|report retained/)
    expect(workDirs(f)).toEqual([])
  })

  it('does not delete an existing registration when the CLI probe fails', () => {
    const f = fixture()
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)
    const configBefore = readFileSync(f.env.COPILOT_CONFIG!, 'utf8')
    writeFileSync(f.log, '')
    f.env.FAIL_GET = 'copilot'

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(configBefore)
    const calls = readFileSync(f.log, 'utf8')
    expect(calls).not.toContain('copilot mcp add')
    expect(calls).not.toContain('copilot mcp remove')
  })

  it('refuses an unreadable registration state without changing instructions', () => {
    const f = fixture()
    const before = readFileSync(f.copilotFile, 'utf8')
    writeFileSync(f.env.COPILOT_CONFIG!, '{ not json')
    f.env.FAIL_GET = 'copilot'

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/could not determine/i)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(before)
    const calls = readFileSync(f.log, 'utf8')
    expect(calls).not.toContain('copilot mcp add')
    expect(calls).not.toContain('copilot mcp remove')
  })

  it('rolls back MCP registrations added earlier in the same failed run', () => {
    const f = fixture()
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    f.env.FAIL_ADD = 'copilot'

    const result = run(f, ['--apply'])

    expect(result.code).not.toBe(0)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(readFileSync(f.log, 'utf8')).toContain('claude mcp remove --scope user agent-inbox')
  })

  it('rolls back an active transaction when the process is terminated', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    f.env.HANG_ADD = 'copilot'
    const child = spawn('bash', [SCRIPT, '--apply'], {
      detached: true,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    await waitFor(join(f.state, 'copilot.hanging'))

    process.kill(-child.pid!, 'SIGTERM')
    const code = await new Promise<number | null>((resolveCode) => child.on('close', resolveCode))

    expect(code).toBe(143)
    expect(stderr).toMatch(/interrupted.+restoring/i)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    // Copilot refuses to remove what its hung add never registered; its config file, not a second `mcp get`, says so.
    const calls = readFileSync(f.log, 'utf8').trim().split('\n')
    expect(calls.at(-1)).toBe('copilot mcp remove agent-inbox')
    expect(stderr).not.toContain('could not roll back')
    expect(workDirs(f)).toEqual([])
  })

  it('serializes separate installer processes across the full transaction', async () => {
    const f = fixture()
    f.env.HANG_ADD = 'claude'
    const first = spawn('bash', [SCRIPT, '--apply', '--target', 'claude'], {
      detached: true,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitFor(join(f.state, 'claude.hanging'))
    const lock = join(f.home, '.agent-inbox', 'install-agents.lock')
    expect(lstatSync(lock).isFile()).toBe(true)
    writeFileSync(f.log, '')

    const second = run(f, ['--apply', '--target', 'copilot'])

    expect(second.code).not.toBe(0)
    expect(second.err).toMatch(/another setup is already running/i)
    expect(existsSync(f.log)).toBe(true)
    expect(readFileSync(f.log, 'utf8')).toBe('')
    const hooks = spawnSync('bash', [HOOK_SCRIPT, '--apply', '--uninstall'], {
      encoding: 'utf8',
      env: f.env,
    })
    expect(hooks.status).not.toBe(0)
    expect(hooks.stderr).toMatch(/install-hooks: another setup is already running/i)
    expect(existsSync(join(f.home, '.claude', 'settings.json'))).toBe(false)
    process.kill(-first.pid!, 'SIGTERM')
    await new Promise<number | null>((resolveCode) => first.on('close', resolveCode))
  })

  it('does not mistake an unlocked persistent lock file for ownership', () => {
    const f = fixture()
    const lock = join(f.home, '.agent-inbox', 'install-agents.lock')
    mkdirSync(dirname(lock), { recursive: true })
    writeFileSync(lock, 'left by a crashed process\n')

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    expect(lstatSync(lock).isFile()).toBe(true)
  })

  it('releases the kernel lock when an installer process group crashes', async () => {
    const f = fixture()
    f.env.HANG_ADD = 'claude'
    f.env.AGENT_INBOX_ROLLBACK_STEP_TIMEOUT_MS = SHORT_HOST_BOUND_MS
    const first = spawn('bash', [SCRIPT, '--apply', '--target', 'claude'], {
      detached: true,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitFor(join(f.state, 'claude.hanging'))
    const mutatorPid = await pidIn(join(f.state, 'claude.hanging-pid'))
    process.kill(-first.pid!, 'SIGKILL')
    await new Promise<number | null>((resolveCode) => first.on('close', resolveCode))
    await waitForGone(mutatorPid)
    delete f.env.HANG_ADD

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
  })

  it('rolls back when termination lands after an MCP write but before its command returns', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const before = readFileSync(f.copilotFile, 'utf8')
    f.env.MUTATE_THEN_HANG_ADD = 'copilot'
    const child = spawn('bash', [SCRIPT, '--apply', '--target', 'copilot'], {
      detached: true,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitFor(join(f.state, 'copilot.mutated'))

    process.kill(-child.pid!, 'SIGTERM')
    await new Promise<number | null>((resolveCode) => child.on('close', resolveCode))

    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(before)
    expect(JSON.parse(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).mcpServers).toEqual({})
  })

  it('fails honestly on MCP removal errors and keeps its instruction block', () => {
    const f = fixture()
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)
    f.env.FAIL_REMOVE = 'copilot'

    const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/could not remove/i)
    expect(readFileSync(f.copilotFile, 'utf8')).toContain(BEGIN)
  })

  it('restores a force-removed registration when replacement fails', () => {
    const f = fixture()
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)
    const originalConfig = readFileSync(f.env.COPILOT_CONFIG!, 'utf8')
    writeFileSync(f.log, '')
    f.env.FAIL_ADD_ONCE = 'copilot'

    const result = run(f, ['--apply', '--force', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(originalConfig)
    const calls = readFileSync(f.log, 'utf8')
    expect(count(calls, 'copilot mcp add agent-inbox')).toBe(1)
    expect(result.err).toMatch(/restored exact MCP configuration/i)
  })

  it('restores earlier uninstall removals when a later host fails', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    const claudeConfigBefore = readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')
    const copilotConfigBefore = readFileSync(f.env.COPILOT_CONFIG!, 'utf8')
    f.env.FAIL_REMOVE = 'copilot'

    const result = run(f, ['--apply', '--uninstall'])

    expect(result.code).not.toBe(0)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(claudeConfigBefore)
    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(copilotConfigBefore)
    expect(existsSync(join(f.state, 'copilot'))).toBe(true)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
  })

  it('does not touch MCP state when staging instruction content fails', () => {
    const f = fixture()
    const fakeCat = join(f.fakebin, 'cat')
    writeFileSync(fakeCat, `#!/bin/sh
case "\${1:-}" in
  *.rendered) test "\${FAIL_STAGE_CAT:-}" != 1 || exit 9 ;;
esac
exec /bin/cat "$@"
`)
    chmodSync(fakeCat, 0o755)
    const before = readFileSync(f.copilotFile, 'utf8')
    f.env.FAIL_STAGE_CAT = '1'

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/could not write staged instructions/i)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(before)
    expect(existsSync(f.log)).toBe(false)
  })

  it('stops before MCP changes when instruction rendering fails', () => {
    const f = fixture()
    const fakeCat = join(f.fakebin, 'cat')
    writeFileSync(fakeCat, `#!/bin/sh
case "\${1:-}" in
  *copilot-cli.md) exit 9 ;;
esac
exec /bin/cat "$@"
`)
    chmodSync(fakeCat, 0o755)

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/could not build/i)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe('# Copilot personal rules\n\nKeep this too.\n')
    expect(existsSync(f.log)).toBe(false)
  })

  it('rolls back MCP state when the final instruction replacement fails', () => {
    const f = fixture()
    const fakeMv = join(f.fakebin, 'mv')
    writeFileSync(fakeMv, `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
if [ "\${FAIL_MV_ONCE:-}" = 1 ] && [ "$last" = "$COPILOT_FILE" ] && [ ! -f "$INSTALL_STATE/mv-failed" ]; then
  touch "$INSTALL_STATE/mv-failed"
  exit 9
fi
exec /bin/mv "$@"
`)
    chmodSync(fakeMv, 0o755)
    const before = readFileSync(f.copilotFile, 'utf8')
    f.env.FAIL_MV_ONCE = '1'
    f.env.COPILOT_FILE = f.copilotFile

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/could not replace/i)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(before)
    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
  })

  it('restores instructions when termination lands after rename but before it returns', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const fakeMv = join(f.fakebin, 'mv')
    writeFileSync(fakeMv, `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
if [ "\${MUTATE_THEN_HANG_MV:-}" = 1 ] && [ "$last" = "$COPILOT_FILE" ] && [ ! -f "$INSTALL_STATE/mv-mutated" ]; then
  /bin/mv "$@"
  touch "$INSTALL_STATE/mv-mutated"
  trap 'exit 143' TERM INT
  while :; do sleep 1; ${boundedWait(1)}; done
fi
exec /bin/mv "$@"
`)
    chmodSync(fakeMv, 0o755)
    const before = readFileSync(f.copilotFile, 'utf8')
    f.env.MUTATE_THEN_HANG_MV = '1'
    f.env.COPILOT_FILE = f.copilotFile
    const child = spawn('bash', [SCRIPT, '--apply', '--target', 'copilot'], {
      detached: true,
      env: f.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitFor(join(f.state, 'mv-mutated'))

    process.kill(-child.pid!, 'SIGTERM')
    await new Promise<number | null>((resolveCode) => child.on('close', resolveCode))

    expect(readFileSync(f.copilotFile, 'utf8')).toBe(before)
    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
  })

  it('can remove its instruction block after the host CLI has been uninstalled', () => {
    const f = fixture()
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)
    const copilot = join(f.fakebin, 'copilot')
    rmSync(copilot)

    const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe('# Copilot personal rules\n\nKeep this too.\n')
    expect(result.err).toMatch(/CLI is unavailable/i)
  })

  it('rejects a runnable non-Node-24 binary even when its selftest would pass', () => {
    const f = fixture()
    const badNode = join(f.home, 'node26')
    writeFileSync(badNode, `#!/bin/sh
if [ "$1" = "-p" ]; then echo 26; exit 0; fi
exec "${process.execPath}" "$@"
`)
    chmodSync(badNode, 0o755)
    f.env.AGENT_INBOX_NODE = badNode

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(/Node 24/)
    expect(readFileSync(f.copilotFile, 'utf8')).not.toContain(BEGIN)
  })

  it('does not mistake a workspace/plugin registration for the user entry it manages', () => {
    const f = fixture()
    writeFileSync(join(f.state, 'copilot'), '')
    f.env.COPILOT_SCOPE = 'workspace'

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    const calls = readFileSync(f.log, 'utf8')
    expect(calls).toContain('copilot mcp get agent-inbox --json')
    expect(calls).toContain('copilot mcp add agent-inbox')
    expect(calls).not.toContain('copilot mcp remove')
  })

  it('never overwrites a same-second backup', () => {
    const f = fixture()
    const fakeDate = join(f.fakebin, 'date')
    writeFileSync(fakeDate, '#!/bin/sh\necho 20260731130000\n')
    chmodSync(fakeDate, 0o755)

    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)
    const installed = readFileSync(f.copilotFile, 'utf8')
    writeFileSync(f.copilotFile, installed.replace('Copilot CLI wake behavior', 'stale wake behavior'))
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)

    const backups = readdirSync(dirname(f.copilotFile)).filter((name) =>
      name.startsWith('copilot-instructions.md.bak.20260731130000.'))
    expect(backups).toHaveLength(2)
    expect(new Set(backups).size).toBe(2)
  })

  it('updates a symlink target without replacing the instruction symlink', () => {
    const f = fixture()
    const target = join(f.home, 'dotfiles', 'copilot-instructions.md')
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, '# Managed in dotfiles\n')
    rmSync(f.copilotFile)
    symlinkSync(target, f.copilotFile)

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    expect(lstatSync(f.copilotFile).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toContain('Copilot CLI wake behavior')
    expect(readdirSync(dirname(target)).some((name) =>
      name.startsWith('copilot-instructions.md.bak.'))).toBe(true)
  })

  it('writes one combined block when both host instruction paths share a file', () => {
    const f = fixture()
    const shared = shareInstructionFile(f)

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(lstatSync(f.claudeFile).isSymbolicLink()).toBe(true)
    expect(lstatSync(f.copilotFile).isSymbolicLink()).toBe(true)
    const installed = readFileSync(shared, 'utf8')
    expect(installed).toContain('Keep this shared.')
    expect(count(installed, BEGIN)).toBe(1)
    expect(count(installed, END)).toBe(1)
    const block = managedBlock(installed)
    expect(count(block, SNIPPET_LINE)).toBe(1)
    expect(count(block, SNIPPET_HEADING)).toBe(1)
    expect(count(block, 'Claude Code wake behavior')).toBe(1)
    expect(count(block, 'Copilot CLI wake behavior')).toBe(1)
    expect(block).toContain('\n\n## Copilot CLI wake behavior')
    expect(block.indexOf('Claude Code wake behavior')).toBeLessThan(block.indexOf('Copilot CLI wake behavior'))

    const second = run(f, ['--apply'])

    expect(second.code, second.err).toBe(0)
    expect(readFileSync(shared, 'utf8')).toBe(installed)

    const uninstall = run(f, ['--apply', '--uninstall'])

    expect(uninstall.code, uninstall.err).toBe(0)
    expect(readFileSync(shared, 'utf8')).toBe('# Shared agent rules\n\nKeep this shared.\n')
  })

  it('still writes both appendices for a shared file when only copilot is targeted', () => {
    const f = fixture()
    const shared = shareInstructionFile(f)

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    const block = managedBlock(readFileSync(shared, 'utf8'))
    expect(count(block, SNIPPET_LINE)).toBe(1)
    expect(count(block, 'Claude Code wake behavior')).toBe(1)
    expect(count(block, 'Copilot CLI wake behavior')).toBe(1)
    expect(block.indexOf('Claude Code wake behavior')).toBeLessThan(block.indexOf('Copilot CLI wake behavior'))
  })

  it('inlines the snippet for a shared file even when the claude path imports it', () => {
    const f = fixture()
    const shared = shareInstructionFile(f)
    writeFileSync(shared, `# Shared agent rules\n\n${IMPORT_LINE}\n`)

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    const text = readFileSync(shared, 'utf8')
    expect(text).toContain(IMPORT_LINE)
    expect(text).toContain(SNIPPET_LINE)
    expect(text).toContain(SNIPPET_HEADING)
    // #411: the session-message contract reaches every host's managed block
    expect(text).toContain('## Messages')
    expect(text).toContain('If you are a subagent, do not act on or acknowledge messages')
    expect(text).not.toContain('Not inlined here')
  })

  // #641: the snippet shortcut is per target. Copilot does not resolve
  // @-imports, so a file both hosts read must inline the snippet whichever
  // target is applied, and the claude pass must not claim it already imports it.
  for (const targets of [['--target', 'copilot'], ['--target', 'claude'], []]) {
    it(`inlines the snippet once in a shared file that imports it, for ${targets.join(' ') || 'the default targets'}`, () => {
      const f = fixture()
      const shared = shareInstructionFile(f)
      writeFileSync(shared, `# Shared agent rules\n\n${IMPORT_LINE}\n`)

      const result = run(f, ['--apply', ...targets])

      expect(result.code, result.err).toBe(0)
      const block = managedBlock(readFileSync(shared, 'utf8'))
      expect(count(block, SNIPPET_HEADING)).toBe(1)
      expect(block).not.toContain('Not inlined here')
      expect(result.err).not.toContain('already imports docs/reporting-snippet.md')
    })
  }

  it('omits the inlined snippet from the claude block when that file imports the snippet itself', () => {
    const f = fixture()
    const personal = `# Claude personal rules\n\nImported here so they can never drift:\n\n${IMPORT_LINE}\n`
    writeFileSync(f.claudeFile, personal)

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(personal)
    expect(claude).toContain(BEGIN)
    expect(claude).toContain('Not inlined here')
    expect(claude).not.toContain(SNIPPET_LINE)
    expect(claude).not.toContain(SNIPPET_HEADING)
  })

  it('still writes the claude appendix inside an import-mode block', () => {
    const f = fixture()
    writeFileSync(f.claudeFile, `# Claude personal rules\n\n${IMPORT_LINE}\n`)

    expect(run(f, ['--apply', '--target', 'claude']).code).toBe(0)

    const block = managedBlock(readFileSync(f.claudeFile, 'utf8'))
    const appendix = readFileSync(join(REPO, 'docs', 'instructions', 'claude-code.md'), 'utf8')
    expect(block).toContain(appendix)
    expect(block).toContain('Claude Code wake behavior')
    expect(block).not.toContain('Copilot CLI wake behavior')
    expect(block).toContain(SCOPE.claude)
    expect(block).toMatch(/never start a detached watcher/)
  })

  it('inlines the snippet anyway when the file only names it in prose or a code span', () => {
    const f = fixture()
    writeFileSync(
      f.claudeFile,
      '# Claude personal rules\n\nI pasted docs/reporting-snippet.md by hand once.\n' +
        '`@docs/reporting-snippet.md` is the import form I keep forgetting.\n' +
        `Someday: ${IMPORT_LINE}, maybe.\n`,
    )

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(SNIPPET_LINE)
    expect(claude).toContain(SNIPPET_HEADING)
    expect(claude).not.toContain('Not inlined here')
    expect(result.err).not.toMatch(/already imports/)
  })

  it('accepts an absolute, ~ or relative directive that resolves to this snippet', () => {
    // Every spelling has to land on the REAL file, so each fixture puts one
    // there: `~` under the temp HOME, relative from the instruction file's own
    // directory (which is where Claude Code resolves a relative import from).
    const cases: { path: string; prepare: (f: Fixture) => void }[] = [
      { path: SNIPPET_PATH, prepare: () => {} },
      {
        path: '~/Development/agent-inbox/docs/reporting-snippet.md',
        prepare: (f) =>
          linkSnippet(join(f.home, 'Development', 'agent-inbox', 'docs', 'reporting-snippet.md')),
      },
      {
        // Deliberately a name the repo root does NOT have, so this can only
        // resolve from the instruction file's directory.
        path: './agent-inbox/reporting-snippet.md',
        prepare: (f) =>
          linkSnippet(join(dirname(f.claudeFile), 'agent-inbox', 'reporting-snippet.md')),
      },
    ]

    for (const { path, prepare } of cases) {
      const f = fixture()
      prepare(f)
      writeFileSync(f.claudeFile, `# Claude personal rules\n\n@${path}\n`)

      const result = run(f, ['--apply', '--target', 'claude'])

      expect(result.code, path).toBe(0)
      expect(result.err, path).toMatch(/already imports/)
      const claude = readFileSync(f.claudeFile, 'utf8')
      expect(claude, path).not.toContain(SNIPPET_LINE)
      expect(claude, path).toContain('Claude Code wake behavior')
    }
  })

  it('ignores a relative directive that only resolves from the process working directory', () => {
    const f = fixture()
    // The premise: this path DOES resolve from where the installer runs. It is
    // a non-import only because a relative import resolves from the directory
    // of the file that carries it — and that HOME has no docs/ at all.
    expect(process.cwd()).toBe(REPO)
    expect(existsSync(join(process.cwd(), 'docs', 'reporting-snippet.md'))).toBe(true)
    writeFileSync(f.claudeFile, '# Claude personal rules\n\n@./docs/reporting-snippet.md\n')

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).not.toMatch(/already imports/)
    expect(readFileSync(f.claudeFile, 'utf8')).toContain(SNIPPET_LINE)
  })

  it('inlines the snippet when the only directive sits inside a fenced code block', () => {
    const f = fixture()
    writeFileSync(
      f.claudeFile,
      '# Claude personal rules\n\nThe import my team should add:\n\n' +
        `\`\`\`\n${IMPORT_LINE}\n\`\`\`\n`,
    )

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(SNIPPET_LINE)
    expect(claude).toContain(SNIPPET_HEADING)
    expect(claude).not.toContain('Not inlined here')
    expect(result.err).not.toMatch(/already imports/)
  })

  it('inlines the snippet when the only directive is indented into a code block', () => {
    for (const indent of ['    ', '\t']) {
      const f = fixture()
      const label = JSON.stringify(indent)
      writeFileSync(f.claudeFile, `# Claude personal rules\n\nLike this:\n\n${indent}${IMPORT_LINE}\n`)

      const result = run(f, ['--apply', '--target', 'claude'])

      expect(result.code, label).toBe(0)
      const claude = readFileSync(f.claudeFile, 'utf8')
      expect(claude, label).toContain(SNIPPET_LINE)
      expect(claude, label).toContain(SNIPPET_HEADING)
      expect(claude, label).not.toContain('Not inlined here')
      expect(result.err, label).not.toMatch(/already imports/)
    }
  })

  it('still detects a directive indented up to three spaces', () => {
    const f = fixture()
    writeFileSync(f.claudeFile, `# Claude personal rules\n\n   ${IMPORT_LINE}\n`)

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toMatch(/already imports/)
    expect(readFileSync(f.claudeFile, 'utf8')).not.toContain(SNIPPET_LINE)
  })

  it('still detects a directive written after a closed code fence', () => {
    const f = fixture()
    writeFileSync(
      f.claudeFile,
      '# Claude personal rules\n\n```sh\nnpm run install:agents -- --apply\n```\n\n' + `${IMPORT_LINE}\n`,
    )

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toMatch(/already imports/)
    expect(readFileSync(f.claudeFile, 'utf8')).not.toContain(SNIPPET_LINE)
  })

  it('inlines the snippet when the directive path does not resolve', () => {
    const f = fixture()
    writeFileSync(
      f.claudeFile,
      '# Claude personal rules\n\n@/nowhere/at/all/docs/reporting-snippet.md\n',
    )

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(SNIPPET_LINE)
    expect(claude).toContain(SNIPPET_HEADING)
    expect(claude).not.toContain('Not inlined here')
    expect(result.err).not.toMatch(/already imports/)
  })

  it('inlines the snippet when the directive resolves to a different file', () => {
    // Left: a path that merely ENDS in the snippet filename. Right: the exact
    // basename in someone else's checkout. Neither is this repo's snippet.
    for (const suffix of ['team-reporting-snippet.md', 'team/docs/reporting-snippet.md']) {
      const f = fixture()
      const other = join(f.home, suffix)
      mkdirSync(dirname(other), { recursive: true })
      writeFileSync(other, '# Somebody else’s reporting contract\n')
      writeFileSync(f.claudeFile, `# Claude personal rules\n\n@${other}\n`)

      const result = run(f, ['--apply', '--target', 'claude'])

      expect(result.code, suffix).toBe(0)
      const claude = readFileSync(f.claudeFile, 'utf8')
      expect(claude, suffix).toContain(SNIPPET_LINE)
      expect(claude, suffix).toContain(SNIPPET_HEADING)
      expect(claude, suffix).not.toContain('Not inlined here')
      expect(result.err, suffix).not.toMatch(/already imports/)
    }
  })

  it('inlines the snippet when the directive is a URL rather than a path', () => {
    const f = fixture()
    writeFileSync(
      f.claudeFile,
      '# Claude personal rules\n\n@https://example.com/docs/reporting-snippet.md\n',
    )

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(SNIPPET_LINE)
    expect(claude).toContain(SNIPPET_HEADING)
    expect(claude).not.toContain('Not inlined here')
    expect(result.err).not.toMatch(/already imports/)
  })

  it('detects a directive that reaches this snippet by a different spelling', () => {
    const f = fixture()
    const viaLink = join(f.home, 'dotfiles', 'checkout')
    mkdirSync(dirname(viaLink), { recursive: true })
    symlinkSync(REPO, viaLink)
    writeFileSync(
      f.claudeFile,
      `# Claude personal rules\n\n@${viaLink}/docs/../docs/reporting-snippet.md\n`,
    )

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toMatch(/already imports/)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).not.toContain(SNIPPET_LINE)
    expect(claude).toContain('Not inlined here')
  })

  it('does not let an import inside the managed block suppress the inlined snippet', () => {
    const f = fixture()
    writeFileSync(
      f.claudeFile,
      `# Claude personal rules\n\n${BEGIN}\n${IMPORT_LINE}\nstale managed content\n${END}\n`,
    )

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(SNIPPET_LINE)
    expect(claude).not.toContain('stale managed content')
    expect(claude).not.toContain(IMPORT_LINE)
    expect(count(claude, BEGIN)).toBe(1)
  })

  it('leaves an import-mode file byte-identical on a second apply, writing no second backup', () => {
    const f = fixture()
    writeFileSync(f.claudeFile, `# Claude personal rules\n\n${IMPORT_LINE}\n`)
    expect(run(f, ['--apply', '--target', 'claude']).code).toBe(0)
    const first = readFileSync(f.claudeFile, 'utf8')
    const backupsAfterFirst = backups(f.claudeFile).length

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(first)
    expect(count(first, BEGIN)).toBe(1)
    expect(backups(f.claudeFile).length).toBe(backupsAfterFirst)
  })

  it('sheds an already-inlined snippet on the next run once the human adds the import', () => {
    const f = fixture()
    expect(run(f, ['--apply', '--target', 'claude']).code).toBe(0)
    const inlined = readFileSync(f.claudeFile, 'utf8')
    expect(inlined).toContain(SNIPPET_LINE)
    writeFileSync(f.claudeFile, `${IMPORT_LINE}\n${inlined}`)

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(IMPORT_LINE)
    expect(claude).not.toContain(SNIPPET_LINE)
    expect(claude).toContain('Claude Code wake behavior')
    expect(count(claude, BEGIN)).toBe(1)
  })

  it('inlines the snippet again on the next run once the human deletes the import', () => {
    const f = fixture()
    writeFileSync(f.claudeFile, `# Claude personal rules\n\n${IMPORT_LINE}\n`)
    expect(run(f, ['--apply', '--target', 'claude']).code).toBe(0)
    const thin = readFileSync(f.claudeFile, 'utf8')
    expect(thin).not.toContain(SNIPPET_LINE)
    writeFileSync(f.claudeFile, thin.replace(`${IMPORT_LINE}\n`, ''))

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const claude = readFileSync(f.claudeFile, 'utf8')
    expect(claude).toContain(SNIPPET_LINE)
    expect(claude).not.toContain('Not inlined here')
    expect(count(claude, BEGIN)).toBe(1)
  })

  it('--uninstall removes an import-mode block and leaves the human import line', () => {
    const f = fixture()
    const personal = `# Claude personal rules\n\n${IMPORT_LINE}\n`
    writeFileSync(f.claudeFile, personal)
    expect(run(f, ['--apply', '--target', 'claude']).code).toBe(0)
    expect(readFileSync(f.claudeFile, 'utf8')).toContain(BEGIN)

    const result = run(f, ['--apply', '--uninstall', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(personal)
  })

  it('dry run reports the detected import and previews a block with no inlined snippet', () => {
    const f = fixture()
    const personal = `# Claude personal rules\n\n${IMPORT_LINE}\n`
    writeFileSync(f.claudeFile, personal)

    const result = run(f, ['--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toMatch(/already imports docs\/reporting-snippet\.md/)
    expect(result.err).toMatch(/skipping the inlined snippet/)
    expect(result.out).toContain('Claude Code wake behavior')
    expect(result.out).not.toContain(SNIPPET_LINE)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(personal)
  })

  it('writes copilot begin + whole snippet + copilot appendix + end when nothing imports the snippet', () => {
    const f = fixture()
    const before = readFileSync(f.copilotFile, 'utf8')

    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)

    const snippet = readFileSync(SNIPPET_PATH, 'utf8').replace(/^# /, '## ')
    const appendix = readFileSync(join(REPO, 'docs', 'instructions', 'copilot-cli.md'), 'utf8')
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(`${before}${BEGIN}\n${snippet}\n${appendix}${END}\n`)
  })

  it('keeps inlining the snippet for copilot even when its file carries an import directive', () => {
    const f = fixture()
    writeFileSync(f.copilotFile, `# Copilot personal rules\n\n${IMPORT_LINE}\n`)

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    const copilot = readFileSync(f.copilotFile, 'utf8')
    expect(copilot).toContain(SNIPPET_LINE)
    expect(copilot).toContain(SNIPPET_HEADING)
    expect(copilot).not.toContain('Not inlined here')
    expect(result.err).not.toMatch(/already imports/)
  })

  it('atomically restores a symlinked host config target after force failure', () => {
    const f = fixture()
    const logicalConfig = f.env.COPILOT_CONFIG!
    const targetConfig = join(f.home, 'dotfiles', 'copilot-mcp.json')
    mkdirSync(dirname(targetConfig), { recursive: true })
    writeFileSync(targetConfig, '{"mcpServers":{}}\n')
    rmSync(logicalConfig)
    symlinkSync(targetConfig, logicalConfig)
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)
    const originalConfig = readFileSync(targetConfig, 'utf8')
    f.env.FAIL_ADD_ONCE = 'copilot'

    const result = run(f, ['--apply', '--force', '--target', 'copilot'])

    expect(result.code).not.toBe(0)
    expect(lstatSync(logicalConfig).isSymbolicLink()).toBe(true)
    expect(readFileSync(targetConfig, 'utf8')).toBe(originalConfig)
  })
})

// issue #208. Electron Setup pipes the installer's stdout/stderr, so after an
// app crash or force quit its next write raises SIGPIPE; a closed terminal sends
// SIGHUP. Each must roll the transaction back the way SIGINT/SIGTERM do, and no
// exit may delete the only copy of a registration the installer already removed.
// Most cases pause the fake host CLI right after a `--force` removal, before the
// replacement is registered: the window the issue reproduced.
describe('agent setup installer: losing its parent mid-install (#208)', () => {
  async function interruptAfterRemoval(
    f: Fixture,
    args: string[],
    interrupt: (installer: RunningInstaller) => Promise<void> | void,
  ): Promise<{ exit: Exit; stderr: string }> {
    f.env.PAUSE_AFTER_REMOVE = 'copilot'
    const installer = startInstaller(f, args)
    try {
      await waitFor(join(f.state, 'copilot.removed'), 30_000)
      // The premise: the registration really is gone when the signal lands.
      expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).not.toContain('agent-inbox')
      await interrupt(installer)
      release(f)
      const exit = await installer.exited
      return { exit, stderr: installer.stderr() }
    } finally {
      stopInstaller(f, installer)
    }
  }

  it('restores the removed registration when the parent pipes close (SIGPIPE)', async () => {
    const f = fixture()
    const prior = seedPriorRegistrations(f)
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')

    const { exit } = await interruptAfterRemoval(f, ['--apply', '--force'], (installer) =>
      closeParentPipes(installer.child))

    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(prior.copilot)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(prior.claude)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(stagedLeftovers(f)).toEqual([])
    // Restored, so the snapshot is no longer the only copy and is not kept.
    expect(workDirs(f)).toEqual([])
    expect(exit).toEqual({ code: 141, signal: null })
  })

  it('restores the removed registration when the terminal hangs up (SIGHUP)', async () => {
    const f = fixture()
    const prior = seedPriorRegistrations(f)
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')

    const { exit } = await interruptAfterRemoval(f, ['--apply', '--force'], (installer) => {
      process.kill(installer.child.pid!, 'SIGHUP')
    })

    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(prior.copilot)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(prior.claude)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
    expect(exit).toEqual({ code: 129, signal: null })
  })

  it('finishes the rollback when a cancel arrives after the parent pipes closed (SIGTERM)', async () => {
    const f = fixture()
    const prior = seedPriorRegistrations(f)
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')

    // Only the shell is signalled, so the paused host CLI returns normally and
    // the TERM handler provably reports into pipes nobody reads any more.
    const { exit } = await interruptAfterRemoval(f, ['--apply', '--force'], async (installer) => {
      await closeParentPipes(installer.child)
      process.kill(installer.child.pid!, 'SIGTERM')
    })

    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(prior.copilot)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(prior.claude)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
    expect(exit).toEqual({ code: 143, signal: null })
  })

  it('rolls back on every other trapped signal too, exiting 128 + its number', async () => {
    for (const signal of ['SIGINT', 'SIGQUIT', 'SIGALRM', 'SIGXCPU', 'SIGXFSZ'] as const) {
      const f = fixture()
      const prior = seedPriorRegistrations(f)

      const { exit } = await interruptAfterRemoval(f, ['--apply', '--force', '--target', 'copilot'], (installer) => {
        process.kill(installer.child.pid!, signal)
      })

      expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8'), signal).toBe(prior.copilot)
      expect(workDirs(f), signal).toEqual([])
      expect(exit, signal).toEqual({ code: 128 + constants.signals[signal], signal: null })
    }
  })

  it('ignores further signals in the shell mid-restore, so it never re-runs a rollback step', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    // Claude is newly registered, Copilot's registration hangs, and the
    // rollback's own removal of Claude then pauses. These /bin/sh fakes inherit
    // the ignored signals; a Node host CLI does not (see the next test).
    f.env.HANG_ADD = 'copilot'
    f.env.PAUSE_AFTER_REMOVE = 'claude'
    const installer = startInstaller(f, ['--apply'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'copilot.hanging'), 30_000)
      process.kill(-installer.child.pid!, 'SIGTERM')
      await waitFor(join(f.state, 'claude.removed'), 30_000)
      // A second cancel and a hangup land on the whole group mid-restore.
      process.kill(-installer.child.pid!, 'SIGTERM')
      process.kill(-installer.child.pid!, 'SIGHUP')
      release(f)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    const calls = readFileSync(f.log, 'utf8')
    expect(count(calls, 'claude mcp remove')).toBe(1)
    expect(count(calls, 'copilot mcp remove')).toBe(1)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(workDirs(f)).toEqual([])
    expect(exit).toEqual({ code: 143, signal: null })
  })

  it('finishes undoing a new registration when repeat signals reach the group mid-restore (#211)', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    useNodeClaudeCli(f)
    // Claude has no registration, so undoing its new one needs its CLI's
    // `mcp remove`. Copilot's prior registration is replaced, and restoring it
    // needs only cp and mv.
    const priorCopilot = seedPriorRegistrations(f).copilot
    rmSync(join(f.state, 'claude'))
    writeFileSync(f.env.CLAUDE_CONFIG!, '{"mcpServers":{}}\n')
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    f.env.HANG_ADD = 'copilot'
    const installer = startInstaller(f, ['--apply', '--force'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'copilot.hanging'), 30_000)
      process.kill(-installer.child.pid!, 'SIGTERM')
      const cliPid = await pidIn(join(f.state, 'claude.removing'))
      // A second Ctrl-C, then Setup's cancel, reach the whole group before
      // Claude's CLI has removed anything.
      process.kill(-installer.child.pid!, 'SIGINT')
      process.kill(-installer.child.pid!, 'SIGTERM')
      await sleep(300)
      expect(alive(cliPid), 'the host CLI survives signals sent to the installer group').toBe(true)
      release(f)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    expect(exit).toEqual({ code: 143, signal: null })
    // Undone exactly once: no step was cut short and started over.
    expect(count(readFileSync(f.log, 'utf8'), 'claude mcp remove')).toBe(1)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).not.toContain('agent-inbox')
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(installer.stderr()).toContain('claude: rolled back MCP registration from failed install')
    expect(installer.stderr()).not.toContain('could not roll back')
    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(priorCopilot)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(stagedLeftovers(f)).toEqual([])
    // Everything was put back, so neither the report nor its folder is kept.
    expect(workDirs(f)).toEqual([])
  })

  it('reports a host CLI whose undo outlives the step bound, and stops waiting for it (#211)', async () => {
    const f = fixture()
    // Claude registers, Copilot's add fails, and Claude's `mcp remove` then
    // hangs before removing anything.
    f.env.FAIL_ADD = 'copilot'
    f.env.HANG_REMOVE = 'claude'
    f.env.AGENT_INBOX_ROLLBACK_STEP_TIMEOUT_MS = '400'
    const started = Date.now()
    const installer = startInstaller(f, ['--apply'])
    let exit: Exit | 'still running'
    try {
      exit = await Promise.race([installer.exited, sleep(12_000).then(() => 'still running' as const)])
    } finally {
      stopInstaller(f, installer)
    }

    expect(exit).toEqual({ code: 1, signal: null })
    expect(Date.now() - started).toBeLessThan(12_000)
    // The hung CLI was stopped, and the registration it never removed is
    // reported, not claimed as rolled back.
    await waitForGone(await pidIn(join(f.state, 'claude.remove-pid')))
    expect(existsSync(join(f.state, 'claude'))).toBe(true)
    const warning = 'install-agents: warning: could not roll back claude MCP registration: ' +
      'its mcp remove did not finish within 400 ms'
    expect(installer.stderr()).toContain(warning)
    expect(installer.stderr()).not.toContain('could not roll back copilot')
    const work = workDirs(f)
    expect(work, 'the work directory holding the report').toHaveLength(1)
    expect(readdirSync(work[0]!)).toEqual(['report.log'])
    expect(readFileSync(join(work[0]!, 'report.log'), 'utf8')).toContain(warning)
    expect(installer.stderr()).toContain(`report retained at ${join(work[0]!, 'report.log')}`)
  })

  it('runs an undo again when a repeat signal stops its helper while Node is still starting (#211)', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    // Holds the first two starts of run-isolated.mjs for an `mcp remove` (the
    // undo; an apply's own host calls run isolated too) inside Node's startup:
    // Node has already reset the signals the shell ignores, and the helper has
    // not yet ignored them itself.
    const preload = join(f.home, 'slow-isolate-start.cjs')
    writeFileSync(preload, [
      "const fs = require('node:fs')",
      "if (/run-isolated\\.mjs$/.test(process.argv[1] || '') && process.argv.includes('remove')) {",
      "  const starts = fs.readdirSync(process.env.INSTALL_STATE).filter((name) => name.startsWith('isolate-start.')).length",
      "  fs.writeFileSync(process.env.INSTALL_STATE + '/isolate-start.' + starts, String(process.pid))",
      '  if (starts < 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500)',
      '}',
      '',
    ].join('\n'))
    f.env.NODE_OPTIONS = `--require ${preload}`
    f.env.FAIL_ADD = 'copilot'
    const installer = startInstaller(f, ['--apply'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'isolate-start.0'), 30_000)
      // A second Ctrl-C lands while the helper that undoes Claude is starting.
      process.kill(-installer.child.pid!, 'SIGINT')
      await waitFor(join(f.state, 'isolate-start.1'), 30_000)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    expect(exit).toEqual({ code: 1, signal: null })
    expect(count(readFileSync(f.log, 'utf8'), 'claude mcp remove')).toBe(1)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(installer.stderr()).toContain('claude: rolled back MCP registration from failed install')
    expect(installer.stderr()).not.toContain('could not roll back')
    expect(workDirs(f)).toEqual([])
  })

  it('never runs an undo again when its command ran and was then killed by a signal (#214)', () => {
    const f = fixture()
    // Claude registers and Copilot's add fails. Undoing Claude removes its
    // registration, then SIGTERM kills the host CLI: the same 143 a helper
    // killed while its Node is still starting reports.
    f.env.FAIL_ADD = 'copilot'
    f.env.SIGNAL_AFTER_REMOVE = 'claude'

    const result = run(f, ['--apply'])

    expect(result.code).toBe(1)
    expect(count(readFileSync(f.log, 'utf8'), 'claude mcp remove')).toBe(1)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).not.toContain('agent-inbox')
    // The re-check finds nothing registered, so there is nothing to report.
    expect(result.err).not.toContain('could not roll back')
    expect(workDirs(f)).toEqual([])
  })

  it('lets an undo outlive a killed installer without holding its pipes, and keeps the lock until it ends (#211)', async () => {
    const f = fixture()
    useNodeClaudeCli(f)
    f.env.FAIL_ADD = 'copilot'
    const installer = startInstaller(f, ['--apply'])
    try {
      const cliPid = await pidIn(join(f.state, 'claude.removing'))
      // The shell dies first. Neither the helper still waiting in its group
      // nor the undo holds the pipes Setup reads, so Setup sees them close.
      process.kill(installer.child.pid!, 'SIGKILL')
      const closed = await Promise.race([installer.exited, sleep(10_000).then(() => 'pipes still open' as const)])
      expect(closed).toEqual({ code: null, signal: 'SIGKILL' })
      // Then Setup's forced stop reaches the rest of the group.
      process.kill(-installer.child.pid!, 'SIGKILL')
      await sleep(200)
      expect(alive(cliPid), 'the undo keeps running').toBe(true)
      // The undo still holds the setup lock, so another install cannot race it.
      const second = run(f, ['--apply', '--target', 'copilot'])
      expect(second.code).toBe(1)
      expect(second.err).toContain('another setup is already running')
      release(f)
      await waitForGone(cliPid)
      expect(existsSync(join(f.state, 'claude'))).toBe(false)
    } finally {
      stopInstaller(f, installer)
    }
  })

  it('stops a hung undo at its bound after Setup force-kills the installer, which frees the lock (#211)', async () => {
    const f = fixture()
    f.env.FAIL_ADD = 'copilot'
    f.env.HANG_REMOVE = 'claude'
    f.env.AGENT_INBOX_ROLLBACK_STEP_TIMEOUT_MS = '1500'
    const installer = startInstaller(f, ['--apply'])
    try {
      const hungPid = await pidIn(join(f.state, 'claude.remove-pid'))
      // Setup's forced stop: SIGKILL to the installer's whole process group.
      process.kill(-installer.child.pid!, 'SIGKILL')
      expect(await installer.exited).toEqual({ code: null, signal: 'SIGKILL' })
      // The hung undo still holds the lock, so another install cannot race it.
      const blocked = run(f, ['--apply', '--target', 'claude'])
      expect(blocked.code).toBe(1)
      expect(blocked.err).toContain('another setup is already running')
      // Its bound still applies: the hung CLI is stopped and the lock freed.
      const deadline = Date.now() + 10_000
      while (alive(hungPid) && Date.now() < deadline) await sleep(50)
      expect(alive(hungPid), 'the hung undo is stopped at its bound').toBe(false)
      await sleep(300)
      delete f.env.FAIL_ADD
      delete f.env.HANG_REMOVE
      const next = run(f, ['--apply', '--target', 'claude'])
      expect(next.err).not.toContain('another setup is already running')
      expect(next.code).toBe(0)
    } finally {
      stopInstaller(f, installer)
    }
  }, 30_000)

  it('keeps the report when it cannot undo a registration it did add', () => {
    // Claude is registered, Copilot's add then fails, and removing Claude
    // again fails too. The re-check that follows either still finds Claude's
    // registration or cannot tell at all; both count as not undone. Copilot
    // never registered, so it has nothing to undo.
    for (const recheck of ['finds it', 'cannot tell'] as const) {
      const f = fixture()
      f.env.FAIL_ADD = 'copilot'
      f.env.FAIL_REMOVE = 'claude'
      if (recheck === 'cannot tell') {
        f.env.FAIL_GET = 'claude'
        f.env.CORRUPT_CONFIG_ON_ADD = 'claude'
      }

      const result = run(f, ['--apply'])

      expect(result.code, recheck).toBe(1)
      expect(existsSync(join(f.state, 'claude')), recheck).toBe(true)
      expect(result.err, recheck).toContain('install-agents: warning: could not roll back claude MCP registration')
      expect(result.err, recheck).not.toContain('could not roll back copilot')
      const work = workDirs(f)
      expect(work, `${recheck}: the work directory holding the report`).toHaveLength(1)
      expect(readdirSync(work[0]!), recheck).toEqual(['report.log'])
      expect(readFileSync(join(work[0]!, 'report.log'), 'utf8'), recheck)
        .toContain('install-agents: warning: could not roll back claude MCP registration')
      expect(result.err, recheck).toContain(`report retained at ${join(work[0]!, 'report.log')}`)
    }
  })

  it('removes a staged instruction copy when staging fails after the reader is gone', async () => {
    const f = fixture()
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    // Claude's copy is staged; Copilot's staging then fails once nobody reads,
    // before any transaction exists, so cleanup alone must find Claude's copy.
    const fakeMktemp = join(f.fakebin, 'mktemp')
    writeFileSync(fakeMktemp, `#!/bin/sh
for arg in "$@"; do last="$arg"; done
case "$last" in
  */.agent-inbox.copilot.*)
    touch "$INSTALL_STATE/mktemp.paused"
    while [ ! -f "$INSTALL_STATE/mktemp.release" ]; do sleep 0.05; ${boundedWait(20)}; done
    exit 1 ;;
esac
exec /usr/bin/mktemp "$@"
`)
    chmodSync(fakeMktemp, 0o755)
    const installer = startInstaller(f, ['--apply'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'mktemp.paused'), 30_000)
      expect(stagedLeftovers(f)).toHaveLength(1)
      await closeParentPipes(installer.child)
      release(f)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    expect(stagedLeftovers(f)).toEqual([])
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(existsSync(f.log)).toBe(false)
    expect(workDirs(f)).toEqual([])
    expect(exit).toEqual({ code: 141, signal: null })
  })

  it('keeps the snapshot and its report when the restore itself fails after SIGPIPE', async () => {
    const f = fixture()
    const prior = seedPriorRegistrations(f)
    // A restore renames a temporary copy over the host config; fail only that.
    const fakeMv = join(f.fakebin, 'mv')
    writeFileSync(fakeMv, `#!/bin/sh
case "$(basename "$1")" in
  .agent-inbox-mcp.*) exit 9 ;;
esac
exec /bin/mv "$@"
`)
    chmodSync(fakeMv, 0o755)

    const { exit } = await interruptAfterRemoval(f, ['--apply', '--force', '--target', 'copilot'], (installer) =>
      closeParentPipes(installer.child))

    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe('{"mcpServers":{}}\n')
    const work = workDirs(f)
    expect(work, 'the work directory holding the snapshot').toHaveLength(1)
    const snapshot = join(work[0]!, 'copilot.mcp-config')
    expect(readFileSync(snapshot, 'utf8')).toBe(prior.copilot)
    expect(readFileSync(join(work[0]!, 'copilot.mcp-config-path'), 'utf8')).toBe(`${f.env.COPILOT_CONFIG}\n`)
    // Nobody could read the warning, so it stays beside the snapshot it names.
    expect(readFileSync(join(work[0]!, 'report.log'), 'utf8'))
      .toContain(`could not restore copilot MCP registration; recovery snapshot retained at ${snapshot}`)
    expect(stagedLeftovers(f)).toEqual([])
    expect(exit).toEqual({ code: 141, signal: null })
  })

  it('keeps every MCP snapshot when the shell dies mid-transaction from a signal it does not trap', async () => {
    const f = fixture()
    const prior = seedPriorRegistrations(f)

    // Bash still runs the EXIT trap for a fatal signal the script never
    // trapped, but no rollback runs: the snapshots are the only copies left.
    const { exit, stderr } = await interruptAfterRemoval(f, ['--apply', '--force'], (installer) => {
      process.kill(installer.child.pid!, 'SIGUSR1')
    })

    expect(exit).toEqual({ code: null, signal: 'SIGUSR1' })
    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe('{"mcpServers":{}}\n')
    const work = workDirs(f)
    expect(work, 'the work directory holding the snapshots').toHaveLength(1)
    expect(readFileSync(join(work[0]!, 'claude.mcp-config'), 'utf8')).toBe(prior.claude)
    expect(readFileSync(join(work[0]!, 'copilot.mcp-config'), 'utf8')).toBe(prior.copilot)
    expect(readFileSync(join(work[0]!, 'copilot.mcp-config-path'), 'utf8')).toBe(`${f.env.COPILOT_CONFIG}\n`)
    expect(stderr).toContain(`recovery snapshot retained at ${join(work[0]!, 'copilot.mcp-config')}`)
    expect(stagedLeftovers(f)).toEqual([])
  })

  it('restores published instructions and both registrations when the pipes close between instruction files', async () => {
    const f = fixture()
    const prior = seedPriorRegistrations(f)
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    // Pause right after Claude's instructions are published, before Copilot's.
    const fakeMv = join(f.fakebin, 'mv')
    writeFileSync(fakeMv, `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
/bin/mv "$@" || exit
if [ "$last" = "$PAUSE_AFTER_MV" ] && [ ! -f "$INSTALL_STATE/mv.paused" ]; then
  touch "$INSTALL_STATE/mv.paused"
  while [ ! -f "$INSTALL_STATE/mv.release" ]; do sleep 0.05; ${boundedWait(20)}; done
fi
`)
    chmodSync(fakeMv, 0o755)
    f.env.PAUSE_AFTER_MV = f.claudeFile
    const installer = startInstaller(f, ['--apply', '--force'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'mv.paused'), 30_000)
      expect(readFileSync(f.claudeFile, 'utf8')).toContain(BEGIN)
      await closeParentPipes(installer.child)
      release(f)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(prior.claude)
    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(prior.copilot)
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
    expect(exit).toEqual({ code: 141, signal: null })
  })
})

// scripts/run-isolated.mjs on its own: the helper the rollback runs its Node
// steps through.
describe('rollback step isolation (#211)', () => {
  function scratch(): string {
    return scratchDir('run-isolated-')
  }

  function isolate(args: string[]) {
    return spawnSync(process.execPath, [ISOLATE, ...args], { encoding: 'utf8', timeout: 20_000 })
  }

  // A Node command that records its pid, then exits 0 once released.
  function waitingCommand(dir: string): { args: string[]; pidFile: string; releaseFile: string } {
    const pidFile = join(dir, 'pid')
    const releaseFile = join(dir, 'release')
    const script = [
      "const fs = require('node:fs')",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
      'const giveUp = Date.now() + Number(process.env.FAKE_WAIT_LIMIT_S || 120) * 1000',
      `setInterval(() => { if (fs.existsSync(${JSON.stringify(releaseFile)})) process.exit(0); if (Date.now() >= giveUp) process.exit(124) }, 20)`,
    ].join('\n')
    return { args: [process.execPath, '-e', script], pidFile, releaseFile }
  }

  function exitOf(child: ChildProcess, event: 'exit' | 'close' = 'exit'): Promise<Exit> {
    return new Promise((resolveExit) => child.once(event, (code, signal) => resolveExit({ code, signal })))
  }

  it('relays the command\'s stderr only when asked to, and says nothing more of its own', () => {
    const noisy = ['--', '/bin/sh', '-c', 'echo out; echo "host says no" >&2; exit 3']
    const quiet = isolate(noisy)
    expect(quiet.status).toBe(3)
    expect(quiet.stderr).toBe('')
    const relayed = isolate(['--stderr', ...noisy])
    expect(relayed.status).toBe(3)
    expect(relayed.stdout).toBe('')
    expect(relayed.stderr).toBe('host says no\n')
  })

  it('prints its notice once while a command is still running, and not for one that finishes first', () => {
    const slow = isolate(['--notice-after-ms', '200', '--notice', 'still waiting', '--', '/bin/sh', '-c', 'sleep 1'])
    expect(slow.status).toBe(0)
    expect(slow.stderr).toBe('still waiting\n')
    const fast = isolate(['--notice-after-ms', '5000', '--notice', 'still waiting', '--', '/bin/sh', '-c', 'exit 0'])
    expect(fast.status).toBe(0)
    expect(fast.stderr).toBe('')
    expect(isolate(['--notice', 'x', '--', '/bin/sh', '-c', 'exit 0']).status).toBe(125)
  })

  it('stops its command when the stop file appears, and exits 124 without waiting for the bound', async () => {
    const dir = scratch()
    const stopFile = join(dir, 'stop')
    const { args, pidFile } = waitingCommand(dir)
    const child = spawn(process.execPath, [ISOLATE, '--quiet', '--stop-file', stopFile, '--', ...args], { stdio: 'ignore' })
    const pid = await pidIn(pidFile)
    const exited = exitOf(child)
    writeFileSync(stopFile, '')
    expect(await exited).toEqual({ code: 124, signal: null })
    await waitForGone(pid)
  })

  it('never runs a command past --deadline-ms, and starts none once it has passed', () => {
    const dir = scratch()
    const marker = join(dir, 'ran')
    const late = isolate(['--quiet', '--deadline-ms', String(Date.now() - 1), '--', '/bin/sh', '-c', `touch ${marker}`])
    expect(late.status).toBe(124)
    expect(existsSync(marker)).toBe(false)
    const started = Date.now()
    const cut = isolate(['--timeout-ms', '30000', '--deadline-ms', String(started + 1500), '--', '/bin/sh', '-c', 'sleep 30'])
    expect(cut.status).toBe(124)
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(isolate(['--deadline-ms', 'soon', '--', '/bin/sh', '-c', 'exit 0']).status).toBe(125)
  })

  it('sends SIGKILL --kill-grace-ms after SIGTERM to a command that ignores it', () => {
    const started = Date.now()
    const result = isolate(['--quiet', '--timeout-ms', '100', '--kill-grace-ms', '100', '--', '/bin/sh', '-c', 'trap "" TERM; sleep 30'])
    expect(result.status).toBe(124)
    // The default grace alone would take 2 s.
    expect(Date.now() - started).toBeLessThan(2_100)
    expect(isolate(['--kill-grace-ms', '5000', '--', '/bin/sh', '-c', 'exit 0']).status).toBe(125)
  })

  it('does not wait for a background process that keeps its stderr open once the command has exited', () => {
    const started = Date.now()
    const result = isolate(['--stderr', '--', '/bin/sh', '-c', '(sleep 8) & echo done >&2; exit 0'])
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('done\n')
    expect(Date.now() - started).toBeLessThan(7_500)
  })

  it('leaves out its own stop report when asked to be quiet, and still exits 124', () => {
    const stopped = isolate(['--timeout-ms', '300', '--', '/bin/sh', '-c', 'sleep 30'])
    expect(stopped.status).toBe(124)
    expect(stopped.stderr).toContain('did not finish within 300 ms')
    const quiet = isolate(['--quiet', '--timeout-ms', '300', '--', '/bin/sh', '-c', 'sleep 30'])
    expect(quiet.status).toBe(124)
    expect(quiet.stderr).toBe('')
  })

  it('relays the command\'s exit status, and its stdout only when asked to', () => {
    expect(isolate(['--', '/bin/sh', '-c', 'exit 7']).status).toBe(7)
    expect(isolate(['--', '/bin/sh', '-c', 'kill -TERM $$']).status).toBe(128 + constants.signals.SIGTERM)
    expect(isolate(['--', join(scratch(), 'no-such-command')]).status).toBe(127)
    expect(isolate(['--timeout-ms', '0', '--', '/bin/sh', '-c', 'exit 0']).status).toBe(125)

    const quiet = isolate(['--', '/bin/sh', '-c', 'echo out; echo err >&2'])
    expect([quiet.status, quiet.stdout, quiet.stderr]).toEqual([0, '', ''])
    const relayed = isolate(['--stdout', '--', '/bin/sh', '-c', 'printf "%s" "{\\"status\\":\\"ok\\"}"; echo err >&2'])
    expect([relayed.status, relayed.stdout, relayed.stderr]).toEqual([0, '{"status":"ok"}', ''])
  })

  it('creates its start marker before it starts anything, and starts nothing without one (#214)', async () => {
    const dir = scratch()
    const started = join(dir, 'started')
    // The command runs only once the marker exists, and still finds it there
    // when it is then killed by a signal.
    const killed = isolate(['--started-file', started, '--', '/bin/sh', '-c', `test -f '${started}' && kill -TERM $$`])
    expect(killed.status).toBe(128 + constants.signals.SIGTERM)
    expect(existsSync(started)).toBe(true)

    // A marker already there, or one that cannot be created, starts nothing.
    const ran = join(dir, 'ran')
    for (const marker of [started, join(dir, 'missing', 'started')]) {
      const refused = isolate(['--started-file', marker, '--', '/bin/sh', '-c', `touch '${ran}'`])
      expect(refused.status, marker).toBe(126)
      expect(refused.stderr, marker).toContain('could not create its start marker')
    }
    expect(isolate(['--started-file', '', '--', '/bin/sh', '-c', 'exit 0']).status).toBe(125)
    // Nor did a detached guard start the command after the helper had gone.
    await sleep(1000)
    expect(existsSync(ran)).toBe(false)
  })

  it('stops a command that outlives its bound, with everything in its process group, and exits 124', async () => {
    const pids = join(scratch(), 'pids')
    const started = Date.now()
    // Both the command and its background child ignore SIGTERM, so only the
    // SIGKILL that follows can stop them.
    const result = isolate(['--timeout-ms', '300', '--', '/bin/sh', '-c',
      `trap '' TERM; sleep 60 & echo "$$ $!" > '${pids}'; while :; do sleep 0.1; ${boundedWait(10)}; done`])

    expect(result.status).toBe(124)
    expect(result.stderr).toContain('did not finish within 300 ms')
    expect(Date.now() - started).toBeLessThan(10_000)
    for (const pid of readFileSync(pids, 'utf8').trim().split(' ').map(Number)) await waitForGone(pid)
  })

  it('keeps waiting through signals sent to its process group, which never reach the command', async () => {
    const command = waitingCommand(scratch())
    // Leading its own group, like the installer it runs inside.
    const helper = spawn(process.execPath, [ISOLATE, '--', ...command.args], { detached: true, stdio: 'ignore' })
    const exit = exitOf(helper)
    try {
      const commandPid = await pidIn(command.pidFile)
      for (const signal of ['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGALRM', 'SIGTERM', 'SIGXCPU'] as const) {
        process.kill(-helper.pid!, signal)
      }
      await sleep(300)
      expect(alive(commandPid)).toBe(true)
      expect([helper.exitCode, helper.signalCode]).toEqual([null, null])
      writeFileSync(command.releaseFile, '')
      expect(await exit).toEqual({ code: 0, signal: null })
    } finally {
      writeFileSync(command.releaseFile, '')
      try {
        process.kill(-helper.pid!, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
  })

  it('never hands the command its own stdout or stderr, so a reader sees them close when it is killed', async () => {
    const command = waitingCommand(scratch())
    const helper = spawn(process.execPath, [ISOLATE, '--', ...command.args], {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    helper.stdout!.resume()
    helper.stderr!.resume()
    const closed = exitOf(helper, 'close')
    try {
      const commandPid = await pidIn(command.pidFile)
      // Setup's forced stop: SIGKILL to the whole process group.
      process.kill(-helper.pid!, 'SIGKILL')
      expect(await Promise.race([closed, sleep(10_000).then(() => 'pipes still open')]))
        .toEqual({ code: null, signal: 'SIGKILL' })
      expect(alive(commandPid)).toBe(true)
      writeFileSync(command.releaseFile, '')
      await waitForGone(commandPid)
    } finally {
      writeFileSync(command.releaseFile, '')
    }
  })

  it('still stops the command at its bound after it is killed itself', async () => {
    const command = waitingCommand(scratch())
    const helper = spawn(process.execPath, [ISOLATE, '--timeout-ms', '1000', '--', ...command.args], {
      detached: true,
      stdio: 'ignore',
    })
    try {
      const commandPid = await pidIn(command.pidFile)
      // Setup's forced stop kills the helper with the installer's group.
      process.kill(-helper.pid!, 'SIGKILL')
      await sleep(300)
      expect(alive(commandPid), 'the command outlives the helper').toBe(true)
      // The never-released command is stopped once its bound runs out.
      const deadline = Date.now() + 8000
      while (alive(commandPid) && Date.now() < deadline) await sleep(50)
      expect(alive(commandPid), 'the command is stopped at its bound').toBe(false)
    } finally {
      writeFileSync(command.releaseFile, '')
    }
  })
})

// #540: every --apply writes ~/.agent-inbox/bin/meshctl, which runs this install's meshctl. From a
// checkout that is the resolved Node 24 and the dist/meshctl.js beside the MCP entry.
describe('the meshctl shim (#540)', () => {
  const shimPath = (f: Fixture): string => join(f.home, '.agent-inbox', 'bin', 'meshctl')
  // a meshctl.js beside the fixture's MCP entry that prints what it was given
  const withMeshctl = (f: Fixture): string => {
    const script = join(f.home, 'meshctl.js')
    writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n')\n")
    return script
  }
  const marker = (kind: string): string => `# agent-inbox meshctl shim (#540), kind=${kind}, written by install-agents.sh. Do not edit.`

  it('dry run prints the shim and the PATH line and writes nothing', () => {
    const f = fixture()
    withMeshctl(f)
    const result = run(f)
    expect(result.code, result.err).toBe(0)
    expect(result.out).toContain(`── ${shimPath(f)} (0755) ──`)
    expect(result.out).toContain(marker('checkout'))
    expect(result.err).toContain('export PATH="$HOME/.agent-inbox/bin:$PATH"')
    expect(existsSync(join(f.home, '.agent-inbox', 'bin'))).toBe(false)
  })

  it('writes an executable shim of its own, atomically, that runs the checkout\'s meshctl with every argument', () => {
    const f = fixture()
    const script = withMeshctl(f)
    const result = run(f, ['--apply'])
    expect(result.code, result.err).toBe(0)
    const shim = shimPath(f)
    const at = lstatSync(shim)
    expect(at.isFile()).toBe(true)
    expect(at.mode & 0o777).toBe(0o755)
    expect(at.uid).toBe(process.getuid!())
    const text = readFileSync(shim, 'utf8').split('\n')
    expect(text.slice(0, 4)).toEqual(['#!/bin/sh', marker('checkout'), `node='${process.execPath}'`, `meshctl='${script}'`])
    // no staging file is left beside it
    expect(readdirSync(dirname(shim))).toEqual(['meshctl'])
    expect(result.err).toContain(`meshctl: wrote ${shim} (checkout: ${script})`)
    expect(result.err).toContain('export PATH="$HOME/.agent-inbox/bin:$PATH"')
    // never a shell profile
    for (const profile of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc', '.profile']) expect(existsSync(join(f.home, profile))).toBe(false)

    const ran = spawnSync(shim, ['status', 'two words'], { encoding: 'utf8', env: f.env })
    expect(ran.status, ran.stderr).toBe(0)
    expect(JSON.parse(ran.stdout)).toEqual(['status', 'two words'])
    expect(readCliShim(f.home)).toMatchObject({ kind: 'checkout', command: 'export PATH="$HOME/.agent-inbox/bin:$PATH"' })

    // a build that is gone: the shim says so and exits 14
    rmSync(script)
    const stale = spawnSync(shim, ['status'], { encoding: 'utf8', env: f.env, input: '' })
    expect(stale.status).toBe(14)
    expect(stale.stderr).toContain('this shim is stale')
    expect(readCliShim(f.home)).toEqual({ kind: 'checkout', stale: true, name: 'meshctl', text: '~/.agent-inbox/bin/meshctl runs a source checkout whose build is gone (not managed by Setup)' })
  })

  it('a stale shim exits 14 at once, without reading a stdin pipe its caller never closes', async () => {
    const f = fixture()
    withMeshctl(f)
    expect(run(f, ['--apply']).code).toBe(0)
    rmSync(join(f.home, 'meshctl.js'))
    const started = Date.now()
    const child = spawn(shimPath(f), ['status'], { env: f.env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    try {
      const code = await new Promise<number | null>((done, fail) => {
        const timer = setTimeout(() => fail(new Error('the stale shim is still running after 5 s')), 5000)
        child.on('close', (status) => { clearTimeout(timer); done(status) })
      })
      expect(code).toBe(14)
      expect(stderr).toContain('agent-inbox meshctl: this shim is stale')
      expect(Date.now() - started).toBeLessThan(5000)
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('quotes a path holding a quote or a space so the shim still runs it', () => {
    const f = fixture()
    const dir = join(f.home, "it's here")
    mkdirSync(dir)
    const entry = join(dir, 'mcp-server.js')
    writeFileSync(entry, 'process.exit(0)\n')
    writeFileSync(join(dir, 'meshctl.js'), "process.stdout.write('ran\\n')\n")
    const result = run({ ...f, env: { ...f.env, AGENT_INBOX_MCP_ENTRY: entry } }, ['--apply'])
    expect(result.code, result.err).toBe(0)
    const ran = spawnSync(shimPath(f), [], { encoding: 'utf8', env: f.env })
    expect(ran.stdout).toBe('ran\n')
    expect(readCliShim(f.home)).toMatchObject({ kind: 'checkout', command: 'export PATH="$HOME/.agent-inbox/bin:$PATH"' })
  })

  // eight installer runs in a row: 16 s under full-suite load (#471)
  it('reports a file it did not write, or a symlink, and leaves it alone', { timeout: 60_000 }, () => {
    for (const plant of ['file', 'symlink'] as const) {
      const f = fixture()
      withMeshctl(f)
      const shim = shimPath(f)
      mkdirSync(dirname(shim), { recursive: true })
      const target = join(f.home, 'my-meshctl')
      writeFileSync(target, '#!/bin/sh\necho mine\n')
      if (plant === 'file') writeFileSync(shim, '#!/bin/sh\necho mine\n')
      else symlinkSync(target, shim)
      for (const args of [[], ['--apply'], ['--apply', '--force'], ['--apply', '--uninstall']]) {
        const result = run(f, args)
        expect(result.code, `${plant} ${args.join(' ')}: ${result.err}`).toBe(0)
        expect(result.err).toContain(`meshctl: left ${shim} alone: it was not written by this installer`)
      }
      expect(lstatSync(shim).isSymbolicLink()).toBe(plant === 'symlink')
      expect(readFileSync(shim, 'utf8')).toBe('#!/bin/sh\necho mine\n')
      expect(readCliShim(f.home)).toEqual({ kind: 'foreign', name: 'meshctl', text: '~/.agent-inbox/bin/meshctl was not written by Setup, so Setup leaves it alone' })
    }
  })

  it('leaves an app runtime\'s shim alone unless --force, and --uninstall removes only its own kind', () => {
    const f = fixture()
    const script = withMeshctl(f)
    const shim = shimPath(f)
    mkdirSync(dirname(shim), { recursive: true })
    const runtimeShim = `#!/bin/sh\n${marker('runtime')}\nnode='/nowhere/bin/node'\nmeshctl='/nowhere/dist/meshctl.js'\n`
    writeFileSync(shim, runtimeShim, { mode: 0o755 })

    const kept = run(f, ['--apply'])
    expect(kept.code, kept.err).toBe(0)
    expect(kept.err).toContain(`meshctl: left ${shim} alone: it runs an Agent Inbox app's runtime (use --force to replace it)`)
    expect(readFileSync(shim, 'utf8')).toBe(runtimeShim)
    expect(run(f, ['--apply', '--uninstall']).err).toContain(`left ${shim} alone: it runs an Agent Inbox app's runtime`)
    expect(readFileSync(shim, 'utf8')).toBe(runtimeShim)

    const forced = run(f, ['--apply', '--force'])
    expect(forced.code, forced.err).toBe(0)
    expect(readFileSync(shim, 'utf8')).toContain(`meshctl='${script}'`)

    // one host's uninstall keeps it; every host's removes it
    const one = run(f, ['--apply', '--uninstall', '--target', 'claude'])
    expect(one.code, one.err).toBe(0)
    expect(one.err).toContain('only --uninstall for every host removes it')
    expect(existsSync(shim)).toBe(true)
    const dry = run(f, ['--uninstall'])
    expect(dry.out).toContain(`── would remove ${shim} ──`)
    expect(existsSync(shim)).toBe(true)
    const all = run(f, ['--apply', '--uninstall'])
    expect(all.code, all.err).toBe(0)
    expect(all.err).toContain(`meshctl: removed ${shim}`)
    expect(existsSync(shim)).toBe(false)
  })

  it('writes no shim, and says why, when the checkout has no dist/meshctl.js', () => {
    const f = fixture()
    const result = run(f, ['--apply'])
    expect(result.code, result.err).toBe(0)
    expect(result.err).toContain(`meshctl: no shim: ${join(f.home, 'meshctl.js')} is missing (run npm run build first)`)
    expect(existsSync(join(f.home, '.agent-inbox', 'bin'))).toBe(false)
  })

  it('rolls the whole install back when the shim cannot be written', () => {
    const f = fixture()
    withMeshctl(f)
    // ~/.agent-inbox/bin is a file, so the folder cannot be made
    mkdirSync(join(f.home, '.agent-inbox'), { recursive: true })
    writeFileSync(join(f.home, '.agent-inbox', 'bin'), 'not a folder\n')
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const result = run(f, ['--apply'])
    expect(result.code).toBe(1)
    expect(result.err).toContain('could not update')
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe('{"mcpServers":{}}\n')
    expect(statSync(join(f.home, '.agent-inbox', 'bin')).isFile()).toBe(true)
  })
})

// ── Proof that the personal install is unchanged (#641) ──────────────────────
// Golden transcripts captured on the code BEFORE a second Claude Code config
// folder existed: a run without the new flags must stay byte-identical. The
// shared snippet and the host appendices are replaced by placeholders, so an
// edit to those documents does not touch the goldens; the fixture home, the
// Node path, backup timestamps and pids are replaced too. Their fixture homes
// have no OpenCode, so `--target all` prints one line more (#707), that it is
// skipped, and is otherwise the same; three-shared and opencode-only are the
// runs that do register it.
const GOLDEN_DIR = join(REPO, 'test', 'fixtures', 'install-agents-r2')
const GOLDEN_STEPS = [
  ['dry-run', []],
  ['apply', ['--apply']],
  ['uninstall', ['--apply', '--uninstall']],
] as const

function realDir(path: string): string {
  return spawnSync('/bin/sh', ['-c', 'cd "$1" && pwd -P', 'sh', path], { encoding: 'utf8' }).stdout.trim()
}

function normalizeTranscript(f: Fixture, text: string): string {
  const snippet = readFileSync(SNIPPET_PATH, 'utf8').replace(/^# /, '## ')
  const appendix = (name: string) => readFileSync(join(REPO, 'docs', 'instructions', name), 'utf8')
  const node = process.execPath
  const stableNode = join(realDir(dirname(node)), node.slice(node.lastIndexOf('/') + 1))
  let out = text
    .split(snippet).join('<SNIPPET>\n')
    .split(appendix('claude-code.md')).join('<CLAUDE_APPENDIX>\n')
    .split(appendix('copilot-cli.md')).join('<COPILOT_APPENDIX>\n')
    .split(appendix('opencode.md')).join('<OPENCODE_APPENDIX>\n')
  for (const [from, to] of [[stableNode, '<NODE>'], [node, '<NODE>'], [realDir(f.home), '<HOME>'], [f.home, '<HOME>'], [REPO, '<REPO>']] as const) {
    out = out.split(from).join(to)
  }
  return out.replace(/\.bak\.\d{14}\.[A-Za-z0-9]+(\.\d+)?/g, '.bak.<TS>.<PID>')
}

function describeFile(path: string): string {
  if (!existsSync(path) && !lstatSync(path, { throwIfNoEntry: false })) return '(absent)\n'
  const link = lstatSync(path).isSymbolicLink() ? `(symlink to ${spawnSync('readlink', [path], { encoding: 'utf8' }).stdout.trim()})\n` : ''
  return `${link}${readFileSync(path, 'utf8')}`
}

interface StepResult { code: number | null; out: string; err: string; log: string }

function runStep(f: Fixture, args: readonly string[]): StepResult {
  if (existsSync(f.log)) writeFileSync(f.log, '')
  const result = run(f, [...args])
  return { ...result, log: existsSync(f.log) ? readFileSync(f.log, 'utf8') : '(no host CLI call)\n' }
}

// A skill folder as the goldens show it: its files by name and whether they are the shipped ones, never their text.
function describeSkill(path: string): string {
  if (!lstatSync(path, { throwIfNoEntry: false })) return '(absent)\n'
  const names = (dir: string, prefix = ''): string[] => readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? names(dir, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]))
    .sort()
  const same = spawnSync('diff', ['-rq', SKILL_SOURCE, path]).status === 0
  return `${names(path).join('\n')}\n(${same ? 'matches' : 'differs from'} docs/skills/agent-inbox)\n`
}

function transcript(f: Fixture, step: StepResult, extra: ReadonlyArray<readonly [string, string]> = [], extraSkills: ReadonlyArray<readonly [string, string]> = []): string {
  const files = [
    ['~/.claude/CLAUDE.md', f.claudeFile],
    ['~/.copilot/copilot-instructions.md', f.copilotFile],
    ['~/.claude.json', f.env.CLAUDE_CONFIG!],
    ['~/.copilot/mcp-config.json', f.env.COPILOT_CONFIG!],
    ...extra,
  ]
  const skills = [
    ['~/.claude/skills/agent-inbox/', skillDir(f, 'claude')],
    ['~/.copilot/skills/agent-inbox/', skillDir(f, 'copilot')],
    ...extraSkills,
  ]
  return normalizeTranscript(f, [
    `exit: ${step.code}\n`,
    `=== stdout ===\n${step.out}`,
    `=== stderr ===\n${step.err}`,
    `=== host CLI log ===\n${step.log}`,
    ...files.map(([label, path]) => `=== ${label} ===\n${describeFile(path!)}`),
    ...skills.map(([label, path]) => `=== ${label} ===\n${describeSkill(path!)}`),
  ].join(''))
}

const GOLDEN_FIXTURES = {
  separate: (): Fixture => fixture(),
  shared: (): Fixture => {
    const f = fixture()
    shareInstructionFile(f)
    return f
  },
}

describe('the personal install without the new flags (#641)', () => {
  for (const [name, make] of Object.entries(GOLDEN_FIXTURES)) {
    it(`matches the golden transcripts for the ${name}-files fixture`, async () => {
      const f = make()
      for (const [step, args] of GOLDEN_STEPS) {
        await expect(transcript(f, runStep(f, args))).toMatchFileSnapshot(join(GOLDEN_DIR, `${name}.${step}.txt`))
      }
    })
  }

  for (const missing of ['copilot', 'claude']) {
    it(`refuses an apply with exit 1 when the ${missing} CLI is not installed, and writes nothing`, () => {
      const f = fixture()
      renameSync(join(f.fakebin, missing), join(f.tmp, `${missing}-away`))
      const paths = [f.claudeFile, f.copilotFile, f.env.CLAUDE_CONFIG!, f.env.COPILOT_CONFIG!]
      const before = paths.map((path) => readFileSync(path, 'utf8'))

      const result = run(f, ['--apply'])

      expect(result.code).toBe(1)
      expect(result.err).toBe(`${OPENCODE_SKIPPED}install-agents: '${missing}' CLI is not installed; choose a different --target\n`)
      expect(result.out).toBe('')
      expect(existsSync(f.log)).toBe(false)
      expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(before)
      for (const dir of [dirname(f.claudeFile), dirname(f.copilotFile), f.home]) {
        expect(readdirSync(dir).filter((name) => name.includes('.bak.'))).toEqual([])
      }
    })
  }

  // GNU realpath resolves a link whose target is missing while its folder
  // exists; BSD realpath fails. The refusal must not depend on which one runs.
  for (const which of ['claude', 'copilot'] as const) {
    for (const apply of [false, true]) {
      it(`refuses a dangling personal ${which} instruction link (${apply ? 'apply' : 'dry run'})`, () => {
        const f = fixture()
        const file = which === 'claude' ? f.claudeFile : f.copilotFile
        const other = which === 'claude' ? f.copilotFile : f.claudeFile
        const target = join(dirname(file), 'moved-away.md')
        rmSync(file)
        symlinkSync(target, file)
        const otherBefore = readFileSync(other, 'utf8')

        const result = run(f, apply ? ['--apply'] : [])

        expect(result.code, result.err).toBe(1)
        expect(result.err).toMatch(/is a dangling symlink — refusing to replace it/)
        expect(existsSync(f.log)).toBe(false)
        expect(lstatSync(file).isSymbolicLink()).toBe(true)
        expect(existsSync(target)).toBe(false)
        expect(readFileSync(other, 'utf8')).toBe(otherBefore)
      })
    }
  }

  it('prints the personal Claude command line exactly in the dry run', () => {
    const f = fixture()
    const node = process.execPath
    const stableNode = join(realDir(dirname(node)), node.slice(node.lastIndexOf('/') + 1))
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const result = run(f)
    expect(result.code, result.err).toBe(0)
    expect(result.out).toMatch(new RegExp(`^  claude mcp add --scope user agent-inbox -- ${escape(stableNode)} ${escape(f.env.AGENT_INBOX_MCP_ENTRY!)} $`, 'm'))
  })
})

// Two runs that do register OpenCode (#707): all three hosts reading one file,
// and OpenCode alone over a commented JSONC config with another server in it.
const OPENCODE_GOLDEN_FIXTURES = {
  'three-shared': {
    args: [] as string[],
    make: (): Fixture => {
      const f = fixture()
      const shared = shareInstructionFile(f)
      installOpencode(f)
      symlinkSync(shared, join(opencodeDir(f), 'AGENTS.md'))
      return f
    },
  },
  'opencode-only': {
    args: ['--target', 'opencode'],
    make: (): Fixture => {
      const f = fixture()
      installOpencode(f)
      writeFileSync(join(opencodeDir(f), 'AGENTS.md'), '# OpenCode personal rules\n\nKeep this.\n')
      writeFileSync(join(opencodeDir(f), 'opencode.jsonc'), [
        '// my opencode config',
        '{',
        '  "$schema": "https://opencode.ai/config.json",',
        '  "model": "provider/model", // keep this',
        '  "mcp": {',
        '    "servers": {',
        '      "playwright": { "type": "local", "command": ["npx", "playwright-mcp"] },',
        '    },',
        '  },',
        '}',
        '',
      ].join('\n'))
      return f
    },
  },
}

describe('the OpenCode transcripts (#707)', () => {
  for (const [name, { args, make }] of Object.entries(OPENCODE_GOLDEN_FIXTURES)) {
    it(`matches the golden transcripts for the ${name} fixture`, async () => {
      const f = make()
      const dir = opencodeDir(f)
      const extra = [
        ['~/.config/opencode/AGENTS.md', join(dir, 'AGENTS.md')],
        ['~/.config/opencode/opencode.json', join(dir, 'opencode.json')],
        ['~/.config/opencode/opencode.jsonc', join(dir, 'opencode.jsonc')],
      ] as const
      const skills = [['~/.config/opencode/skills/agent-inbox/', skillDir(f, 'opencode')]] as const
      for (const [step, stepArgs] of GOLDEN_STEPS) {
        await expect(transcript(f, runStep(f, [...stepArgs, ...args]), extra, skills)).toMatchFileSnapshot(join(GOLDEN_DIR, `${name}.${step}.txt`))
      }
    })
  }
})

describe('the fake host CLIs and a second config folder (#641)', () => {
  it('refuse a CLAUDE_CONFIG_DIR outside the test HOME before doing anything', () => {
    const f = fixture()
    const outside = join(f.tmp, '..', '..', `outside-${process.pid}`)
    for (const useNode of [false, true]) {
      if (useNode) useNodeClaudeCli(f)
      const result = spawnSync(join(f.fakebin, 'claude'), ['mcp', 'get', 'agent-inbox'], {
        encoding: 'utf8', env: { ...f.env, CLAUDE_CONFIG_DIR: resolve(outside) },
      })
      expect(result.status).toBe(97)
      expect(existsSync(resolve(outside))).toBe(false)
      expect(existsSync(f.log)).toBe(false)
    }
  })

  it('keep the second folder apart: its own key, config, log prefix and arguments', () => {
    const f = fixture()
    const dir = join(f.home, '.claude-work')
    const env = { ...f.env, CLAUDE_CONFIG_DIR: dir }
    const add = spawnSync(join(f.fakebin, 'claude'), ['mcp', 'add', '--scope', 'user', 'agent-inbox', '--', '/n/node', '/e/mcp-server.js', '--project', 'work'], { encoding: 'utf8', env })
    expect(add.status).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8'))).toEqual({
      mcpServers: { 'agent-inbox': { type: 'stdio', command: '/n/node', args: ['/e/mcp-server.js', '--project', 'work'], env: {} } },
    })
    expect(existsSync(join(f.state, 'claude@cfg'))).toBe(true)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe('{"mcpServers":{}}\n')
    expect(readFileSync(f.log, 'utf8')).toBe(`claude@${dir} mcp add --scope user agent-inbox -- /n/node /e/mcp-server.js --project work\n`)
    const failing = spawnSync(join(f.fakebin, 'claude'), ['mcp', 'remove', '--scope', 'user', 'agent-inbox'], { encoding: 'utf8', env: { ...env, FAIL_REMOVE: 'claude' } })
    expect(failing.status).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8'))).toEqual({ mcpServers: {} })
  })
})

// ── a second Claude Code config folder (#641) ────────────────────────────────

const FIXED_SECTION = '## This config folder reports under one project'

interface SecondFolder {
  dir: string
  config: string
  // the CLAUDE.md path in the folder, and the file it links to
  file: string
  target: string
  args: (...extra: string[]) => string[]
}

// ~/.claude-work with its own .claude.json and a CLAUDE.md that links into
// another folder's build output, and an MCP entry that accepts --project.
function secondFolder(f: Fixture, options: { link?: boolean } = {}): SecondFolder {
  const dir = join(f.home, '.claude-work')
  mkdirSync(dir)
  const config = join(dir, '.claude.json')
  writeFileSync(config, '{"mcpServers":{"other":{"command":"keep-me"}},"numStartups":3}\n')
  writeFileSync(join(dir, 'settings.json'), '{"theme":"dark"}\n')
  const file = join(dir, 'CLAUDE.md')
  const target = join(f.home, 'build', 'AGENTS.work.md')
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, '# Work rules\n\nKeep this work.\n')
  if (options.link ?? true) symlinkSync(target, file)
  else writeFileSync(file, '# Work rules\n\nKeep this work.\n')
  writeFileSync(f.env.AGENT_INBOX_MCP_ENTRY!, '// accepts --project <name>\nprocess.exit(0)\n')
  return {
    dir,
    config,
    file,
    target: options.link ?? true ? target : file,
    args: (...extra) => ['--claude-config-dir', dir, '--project', 'work', ...extra],
  }
}

// Every path under a folder with its kind and content, so "nothing was
// written" covers new files, changed files and links alike.
function tree(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) out.push(`${path} -> ${spawnSync('readlink', [path], { encoding: 'utf8' }).stdout.trim()}`)
      else if (stat.isDirectory()) { out.push(`${path}/`); walk(path) }
      else out.push(`${path} ${stat.mode.toString(8)} ${readFileSync(path, 'utf8')}`)
    }
  }
  walk(root)
  return out
}

function secondConfig(second: SecondFolder): { mcpServers: Record<string, { command: string; args?: string[] }> } & Record<string, unknown> {
  return JSON.parse(readFileSync(second.config, 'utf8'))
}

function logLines(f: Fixture): string[] {
  return existsSync(f.log) ? readFileSync(f.log, 'utf8').split('\n').filter(Boolean) : []
}

describe('a second Claude Code config folder (#641)', () => {
  it('dry run shows the second folder last, with its env prefix and its block, and touches nothing', () => {
    const f = fixture()
    const second = secondFolder(f)
    const before = tree(f.home)

    const result = run(f, second.args())

    expect(result.code, result.err).toBe(0)
    const headers = result.out.split('\n').filter((line) => / MCP command ──$/.test(line))
    expect(headers).toEqual(['── claude MCP command ──', '── copilot MCP command ──', '── claude-config-dir MCP command ──'])
    const node = join(realDir(dirname(process.execPath)), process.execPath.slice(process.execPath.lastIndexOf('/') + 1))
    expect(result.out).toContain(`\n  env CLAUDE_CONFIG_DIR=${second.dir} claude mcp add --scope user agent-inbox -- ${node} ${f.env.AGENT_INBOX_MCP_ENTRY} --project work \n── ${second.file} ──\n# Work rules\n`)
    const section = result.out.slice(result.out.indexOf('── claude-config-dir MCP command ──'))
    expect(managedBlock(section)).toContain('Claude Code wake behavior')
    expect(managedBlock(section)).toContain(FIXED_SECTION)
    expect(managedBlock(section)).toContain('`work` is the correct Agent Inbox project for every session of this Claude Code config folder')
    expect(result.out.slice(0, result.out.indexOf('── claude-config-dir MCP command ──'))).not.toContain(FIXED_SECTION)
    expect(existsSync(f.log)).toBe(false)
    expect(workDirs(f)).toEqual([])
    expect(tree(f.home)).toEqual(before)
  })

  it('--apply registers only agent-inbox in the second folder, fixed to the project, beside the personal install', () => {
    const f = fixture()
    const second = secondFolder(f)
    const settings = readFileSync(join(second.dir, 'settings.json'), 'utf8')

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code, result.err).toBe(0)
    const config = secondConfig(second)
    expect(Object.keys(config.mcpServers).sort()).toEqual(['agent-inbox', 'other'])
    expect(config.mcpServers.other).toEqual({ command: 'keep-me' })
    expect(config.numStartups).toBe(3)
    expect(config.mcpServers['agent-inbox']!.args!.slice(-3)).toEqual([f.env.AGENT_INBOX_MCP_ENTRY, '--project', 'work'])
    expect(readFileSync(join(second.dir, 'settings.json'), 'utf8')).toBe(settings)
    expect(readdirSync(second.dir).sort()).toEqual(['.claude.json', 'CLAUDE.md', 'settings.json', 'skills'])
    // the personal registration carries no project argument
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).not.toContain('--project')
    const calls = logLines(f)
    expect(calls.filter((line) => !line.startsWith('claude@'))).toEqual([
      'claude mcp get agent-inbox',
      `claude mcp add --scope user agent-inbox -- ${calls.find((line) => line.startsWith('claude mcp add'))!.split(' -- ')[1]}`,
      'copilot mcp get agent-inbox --json',
      expect.stringMatching(/^copilot mcp add agent-inbox -- /),
    ])
    expect(calls.filter((line) => line.startsWith('claude@'))).toEqual([
      `claude@${second.dir} mcp get agent-inbox`,
      expect.stringMatching(new RegExp(`^claude@${second.dir} mcp add --scope user agent-inbox -- .+ --project work$`)),
    ])
    expect(result.err).toContain('claude-config-dir: registered agent-inbox MCP with')
    expect(workDirs(f)).toEqual([])
    expect([...stagedLeftovers(f), ...readdirSync(dirname(second.target)).filter((name) => name.startsWith('.agent-inbox'))]).toEqual([])
  })

  it('writes one block through a symlinked CLAUDE.md, with the fixed-project section only there', () => {
    const f = fixture()
    const second = secondFolder(f)

    expect(run(f, ['--apply', ...second.args()]).code).toBe(0)
    const once = readFileSync(second.target, 'utf8')
    const again = run(f, ['--apply', ...second.args()])

    expect(again.code, again.err).toBe(0)
    expect(lstatSync(second.file).isSymbolicLink()).toBe(true)
    const text = readFileSync(second.target, 'utf8')
    expect(text).toBe(once)
    expect(count(text, BEGIN)).toBe(1)
    expect(text.startsWith('# Work rules\n\nKeep this work.\n')).toBe(true)
    const block = managedBlock(text)
    expect(block).toContain(SNIPPET_LINE)
    expect(block).toContain('Claude Code wake behavior')
    expect(block).not.toContain('Copilot CLI wake behavior')
    expect(block).toContain(FIXED_SECTION)
    expect(block.endsWith(`because it belongs to another session.\n${END}`)).toBe(true)
    expect(readFileSync(f.claudeFile, 'utf8')).not.toContain(FIXED_SECTION)
    expect(readFileSync(f.copilotFile, 'utf8')).not.toContain(FIXED_SECTION)
    expect(backups(second.target)).toHaveLength(1)
    expect(again.err).toContain('claude-config-dir: agent-inbox MCP is already registered')
  })

  it('without --project the second block is exactly the personal Claude block', () => {
    const f = fixture()
    const second = secondFolder(f)

    const result = run(f, ['--apply', '--claude-config-dir', second.dir])

    expect(result.code, result.err).toBe(0)
    expect(managedBlock(readFileSync(second.target, 'utf8'))).toBe(managedBlock(readFileSync(f.claudeFile, 'utf8')))
    expect(readFileSync(second.target, 'utf8')).not.toContain(FIXED_SECTION)
    expect(secondConfig(second).mcpServers['agent-inbox']!.args).toEqual([f.env.AGENT_INBOX_MCP_ENTRY])
  })

  it('creates an absent CLAUDE.md in the second folder with just the block', () => {
    const f = fixture()
    const second = secondFolder(f, { link: false })
    rmSync(second.file)

    const result = run(f, ['--apply', '--target', 'claude-config-dir', ...second.args()])

    expect(result.code, result.err).toBe(0)
    const text = readFileSync(second.file, 'utf8')
    expect(text.startsWith(`${BEGIN}\n`)).toBe(true)
    expect(text.endsWith(`${END}\n`)).toBe(true)
  })

  it('gives the second folder the Claude appendix only when the personal hosts share one real file', () => {
    const f = fixture()
    shareInstructionFile(f)
    const second = secondFolder(f)

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code, result.err).toBe(0)
    const block = managedBlock(readFileSync(second.target, 'utf8'))
    expect(block).toContain('Claude Code wake behavior')
    expect(block).not.toContain('Copilot CLI wake behavior')
    expect(block).toContain(SNIPPET_LINE)
  })

  it('cites an import in the second folder file by that file alone, whatever the personal hosts share', () => {
    const f = fixture()
    shareInstructionFile(f)
    const second = secondFolder(f)
    writeFileSync(second.target, `# Work rules\n\n${IMPORT_LINE}\n`)

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toContain(`claude-config-dir: ${second.file} already imports docs/reporting-snippet.md`)
    expect(managedBlock(readFileSync(second.target, 'utf8'))).not.toContain(SNIPPET_LINE)
  })

  it('--target claude-config-dir touches only the second folder', () => {
    const f = fixture()
    const second = secondFolder(f)
    const personal = [f.claudeFile, f.copilotFile, f.env.CLAUDE_CONFIG!, f.env.COPILOT_CONFIG!].map((path) => readFileSync(path, 'utf8'))

    const result = run(f, ['--apply', '--target', 'claude-config-dir', '--claude-config-dir', `${second.dir}/`, '--project', 'work'])

    expect(result.code, result.err).toBe(0)
    expect([f.claudeFile, f.copilotFile, f.env.CLAUDE_CONFIG!, f.env.COPILOT_CONFIG!].map((path) => readFileSync(path, 'utf8'))).toEqual(personal)
    expect(logLines(f).every((line) => line.startsWith(`claude@${second.dir} `))).toBe(true)
    expect(logLines(f)).toHaveLength(2)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
    expect(secondConfig(second).mcpServers['agent-inbox']!.args!.slice(-2)).toEqual(['--project', 'work'])
    expect(count(readFileSync(second.target, 'utf8'), BEGIN)).toBe(1)
  })

  it('uninstalls the second folder only', () => {
    const f = fixture()
    const second = secondFolder(f)
    expect(run(f, ['--apply', ...second.args()]).code).toBe(0)
    const personal = [f.claudeFile, f.copilotFile, f.env.CLAUDE_CONFIG!, f.env.COPILOT_CONFIG!].map((path) => readFileSync(path, 'utf8'))
    writeFileSync(f.log, '')

    const result = run(f, ['--apply', '--uninstall', '--target', 'claude-config-dir', ...second.args()])

    expect(result.code, result.err).toBe(0)
    expect(readFileSync(second.target, 'utf8')).toBe('# Work rules\n\nKeep this work.\n')
    expect(secondConfig(second).mcpServers).toEqual({ other: { command: 'keep-me' } })
    expect([f.claudeFile, f.copilotFile, f.env.CLAUDE_CONFIG!, f.env.COPILOT_CONFIG!].map((path) => readFileSync(path, 'utf8'))).toEqual(personal)
    expect(logLines(f)).toEqual([`claude@${second.dir} mcp get agent-inbox`, `claude@${second.dir} mcp remove --scope user agent-inbox`])
    expect(existsSync(join(f.state, 'claude'))).toBe(true)
    expect(existsSync(join(f.state, 'copilot'))).toBe(true)
  })

  it('rolls the personal targets back when the second folder add fails', () => {
    const f = fixture()
    const second = secondFolder(f)
    const before = tree(f.home)
    f.env.FAIL_ADD = 'claude@cfg'

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code).toBe(1)
    expect(result.err).toContain('could not register the claude-config-dir user-scoped MCP')
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
    expect(logLines(f)).toContain('claude mcp remove --scope user agent-inbox')
    expect(logLines(f)).toContain('copilot mcp remove agent-inbox')
    // apart from the lock, the log and the fake CLIs' state, nothing changed
    const settled = (lines: string[]) => lines.filter((line) => !line.startsWith(`${f.log} `) && !line.startsWith(join(f.state, '/')) &&
      !line.startsWith(join(f.home, '.agent-inbox')))
    expect(settled(tree(f.home))).toEqual(settled(before))
    expect(workDirs(f)).toEqual([])
  })

  it('rolls the personal targets back when the second folder instruction write fails', () => {
    const f = fixture()
    const second = secondFolder(f)
    const fakeMv = join(f.fakebin, 'mv')
    writeFileSync(fakeMv, `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
if [ "$last" = "$FAIL_MV_TO" ]; then exit 9; fi
exec /bin/mv "$@"
`)
    chmodSync(fakeMv, 0o755)
    f.env.FAIL_MV_TO = realpathOf(second.target)
    const personal = [f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code).toBe(1)
    expect(result.err).toMatch(/could not replace/)
    expect([f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))).toEqual(personal)
    expect(readFileSync(second.target, 'utf8')).toBe('# Work rules\n\nKeep this work.\n')
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(existsSync(join(f.state, 'claude@cfg'))).toBe(false)
    expect(secondConfig(second).mcpServers).toEqual({ other: { command: 'keep-me' } })
  })

  it('makes no second-folder call when a personal MCP change fails', () => {
    const f = fixture()
    const second = secondFolder(f)
    f.env.FAIL_ADD = 'copilot'

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code).toBe(1)
    expect(logLines(f).some((line) => line.startsWith('claude@'))).toBe(false)
    expect(readFileSync(second.config, 'utf8')).toBe('{"mcpServers":{"other":{"command":"keep-me"}},"numStartups":3}\n')
  })

  it('removes the second folder fresh registration when a personal instruction write fails', () => {
    const f = fixture()
    const second = secondFolder(f)
    const fakeMv = join(f.fakebin, 'mv')
    writeFileSync(fakeMv, `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
if [ "$last" = "$FAIL_MV_TO" ]; then exit 9; fi
exec /bin/mv "$@"
`)
    chmodSync(fakeMv, 0o755)
    f.env.FAIL_MV_TO = f.claudeFile

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code).toBe(1)
    expect(logLines(f)).toContain(`claude@${second.dir} mcp remove --scope user agent-inbox`)
    expect(existsSync(join(f.state, 'claude@cfg'))).toBe(false)
    expect(secondConfig(second).mcpServers).toEqual({ other: { command: 'keep-me' } })
    expect(readFileSync(second.target, 'utf8')).toBe('# Work rules\n\nKeep this work.\n')
  })

  it('restores both folders and exits 143 when terminated mid-run', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const second = secondFolder(f)
    const personal = [f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))
    f.env.HANG_ADD = 'claude@cfg'
    const installer = startInstaller(f, ['--apply', ...second.args()])
    try {
      await waitFor(join(f.state, 'claude@cfg.hanging'))
      process.kill(-installer.child.pid!, 'SIGTERM')
      const exit = await installer.exited

      expect(exit.code).toBe(143)
      expect(installer.stderr()).toMatch(/interrupted by SIGTERM.+restoring/i)
      expect(existsSync(join(f.state, 'claude'))).toBe(false)
      expect(existsSync(join(f.state, 'copilot'))).toBe(false)
      expect([f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))).toEqual(personal)
      expect(readFileSync(second.target, 'utf8')).toBe('# Work rules\n\nKeep this work.\n')
      expect(secondConfig(second).mcpServers).toEqual({ other: { command: 'keep-me' } })
    } finally {
      stopInstaller(f, installer)
    }
  })

  it('ignores an exported CLAUDE_CONFIG_DIR: the personal install stays personal', () => {
    const f = fixture()
    const second = secondFolder(f)
    writeFileSync(f.env.AGENT_INBOX_MCP_ENTRY!, 'process.exit(0)\n')
    const config = readFileSync(second.config, 'utf8')
    f.env.CLAUDE_CONFIG_DIR = second.dir

    const step = runStep(f, ['--apply'])

    expect(readFileSync(second.config, 'utf8')).toBe(config)
    expect(readFileSync(second.target, 'utf8')).toBe('# Work rules\n\nKeep this work.\n')
    expect(transcript(f, step)).toBe(readFileSync(join(GOLDEN_DIR, 'separate.apply.txt'), 'utf8'))
  })

  it('with the flags, the personal transcripts equal the no-flag goldens once the second folder lines are removed', () => {
    const f = fixture()
    shareInstructionFile(f)
    const second = secondFolder(f)
    writeFileSync(f.env.AGENT_INBOX_MCP_ENTRY!, 'process.exit(0)\n')
    const secondWrite = realpathOf(second.target)
    // each line keeps its own line break, so removing lines keeps the rest exact
    const lines = (text: string): string[] => text.split(/(?<=\n)/)
    const withoutSecond = (step: StepResult): StepResult => {
      const out: string[] = []
      let skipping = false
      for (const line of lines(step.out)) {
        if (line === '── claude-config-dir MCP command ──\n') skipping = true
        else if (skipping && line.startsWith('── ') && line !== `── ${second.file} ──\n`) skipping = false
        if (!skipping && !line.includes(`${second.dir}/skills/agent-inbox`)) out.push(line)
      }
      return {
        code: step.code,
        out: out.join(''),
        err: lines(step.err).filter((line) => !line.startsWith('claude-config-dir: ') && !line.startsWith(`backed up → ${secondWrite}.bak.`)).join(''),
        log: lines(step.log).filter((line) => !line.startsWith('claude@')).join(''),
      }
    }
    for (const [name, args] of GOLDEN_STEPS) {
      const step = runStep(f, [...args, '--claude-config-dir', second.dir])
      expect(step.out).toContain(name === 'dry-run' ? '── claude-config-dir MCP command ──' : '')
      expect(transcript(f, withoutSecond(step)), name).toBe(readFileSync(join(GOLDEN_DIR, `shared.${name}.txt`), 'utf8'))
    }
    expect(readFileSync(second.target, 'utf8')).toBe('# Work rules\n\nKeep this work.\n')
  })

  it('accepts and ignores --project with --uninstall', () => {
    const f = fixture()
    const second = secondFolder(f)
    expect(run(f, ['--apply', '--target', 'claude-config-dir', ...second.args()]).code).toBe(0)
    writeFileSync(f.env.AGENT_INBOX_MCP_ENTRY!, 'process.exit(0)\n')

    const result = run(f, ['--apply', '--uninstall', '--target', 'claude-config-dir', '--claude-config-dir', second.dir, '--project', 'other.name'])

    expect(result.code, result.err).toBe(0)
    expect(secondConfig(second).mcpServers).toEqual({ other: { command: 'keep-me' } })
    expect(readFileSync(second.target, 'utf8')).toBe('# Work rules\n\nKeep this work.\n')
  })
})

function realpathOf(path: string): string {
  return join(realDir(dirname(path)), path.slice(path.lastIndexOf('/') + 1))
}

describe('refusals for a second Claude Code config folder (#641)', () => {
  const refusals: Array<[string, (f: Fixture, second: SecondFolder) => string[], RegExp]> = [
    ['--project alone', () => ['--project', 'work'], /--project needs --claude-config-dir/],
    ['the target value alone', () => ['--target', 'claude-config-dir'], /--target claude-config-dir needs --claude-config-dir/],
    ['the flag twice', (_f, s) => [...s.args(), '--claude-config-dir', s.dir], /can be given only once/],
    ['a project name with a space', (_f, s) => ['--claude-config-dir', s.dir, '--project', 'two words'], /--project must be ASCII/],
    ['a project name with a non-ASCII letter', (_f, s) => ['--claude-config-dir', s.dir, '--project', 'wörk'], /--project must be ASCII/],
    ['a project name starting with @', (_f, s) => ['--claude-config-dir', s.dir, '--project', '@sessions'], /--project must be ASCII/],
    ['a relative path', () => ['--claude-config-dir', '.claude-work'], /must be an absolute path/],
    ['a path with a line break', (f) => ['--claude-config-dir', `${f.home}/x\ny`], /line break or another control character/],
    ['a missing folder', (f) => ['--claude-config-dir', join(f.home, '.claude-missing')], /is not a folder; it is never created/],
    ['$HOME', (f) => ['--claude-config-dir', f.home], /is the personal Claude Code folder/],
    ['$HOME/.claude', (f) => ['--claude-config-dir', join(f.home, '.claude')], /is the personal Claude Code folder/],
    ['a symlink to $HOME', (f) => {
      symlinkSync(f.home, join(f.home, 'home-alias'))
      return ['--claude-config-dir', join(f.home, 'home-alias')]
    }, /is the personal Claude Code folder/],
    ['a plain folder without .claude.json', (f) => {
      mkdirSync(join(f.home, 'Development'))
      return ['--claude-config-dir', join(f.home, 'Development')]
    }, /has no \.claude\.json/],
    ['a .claude.json that is the personal one', (f) => {
      mkdirSync(join(f.home, 'alias'))
      symlinkSync(f.env.CLAUDE_CONFIG!, join(f.home, 'alias', '.claude.json'))
      return ['--claude-config-dir', join(f.home, 'alias')]
    }, /is the personal ~\/\.claude\.json/],
    ['runtime mode by flags', (_f, s) => [...s.args(), '--runtime-source', '/nonexistent', '--runtime-digest', `sha256:${'0'.repeat(64)}`], /needs a source checkout/],
  ]
  for (const [name, args, message] of refusals) {
    for (const apply of [false, true]) {
      it(`refuses ${name} (${apply ? 'apply' : 'dry run'}) with exit 2, no host call and no file written`, () => {
        const f = fixture()
        const second = secondFolder(f)
        const argv = [...(apply ? ['--apply'] : []), ...args(f, second)]
        const before = tree(f.home)

        const result = run(f, argv)

        expect(result.code, result.err).toBe(2)
        expect(result.err.trim().split('\n')).toHaveLength(1)
        expect(result.err).toMatch(/^install-agents: /)
        expect(result.err).toMatch(message)
        expect(existsSync(f.log)).toBe(false)
        expect(tree(f.home)).toEqual(before)
        expect(existsSync(join(f.home, '.claude-missing'))).toBe(false)
      })
    }
  }

  // On a case-insensitive file system (macOS by default) a differently-cased
  // spelling is the same folder, and `pwd -P` keeps the case that was typed.
  // The cases are skipped where the file system tells the two spellings apart.
  const swapCase = (text: string) => text.replace(/[A-Za-z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
  for (const apply of [false, true]) {
    for (const spelling of ['~/.claude', '$HOME'] as const) {
      it(`refuses a different-case spelling of ${spelling} (${apply ? 'apply' : 'dry run'}) with exit 2 and nothing written`, (context) => {
        const f = fixture()
        secondFolder(f) // only for its MCP entry, which accepts --project
        // no personal CLAUDE.md, so check 9 cannot be what refuses it, and no
        // personal ~/.claude.json, so the .claude.json check cannot either
        renameSync(f.claudeFile, join(f.tmp, 'CLAUDE.md.away'))
        renameSync(f.env.CLAUDE_CONFIG!, join(f.tmp, 'claude.json.away'))
        // a folder that holds its own .claude.json, as after a first run of Claude Code
        writeFileSync(join(f.home, '.claude', '.claude.json'), '{"mcpServers":{}}\n')
        const dir = spelling === '~/.claude' ? join(f.home, '.CLAUDE') : join(dirname(f.home), swapCase(f.home.slice(f.home.lastIndexOf('/') + 1)))
        if (dir === f.home || !existsSync(spelling === '~/.claude' ? dir : join(dir, '.claude'))) {
          // a case-sensitive file system: the other spelling is another folder
          context.skip()
          return
        }
        const before = tree(f.home)

        const result = run(f, [...(apply ? ['--apply'] : []), '--claude-config-dir', dir, '--project', 'work'])

        expect(result.code, result.err).toBe(2)
        expect(result.err).toMatch(/is the personal Claude Code folder/)
        expect(existsSync(f.log)).toBe(false)
        expect(tree(f.home)).toEqual(before)
      })
    }
  }

  it('refuses a self-detected runtime install with exit 2 before anything', () => {
    const f = fixture()
    const second = secondFolder(f)
    // a copy of the checkout's script beside a runtime-manifest.json, as an
    // installed runtime runs it
    const runtime = join(f.home, 'runtime-copy')
    mkdirSync(join(runtime, 'scripts'), { recursive: true })
    for (const name of ['install-agents.sh', 'setup-lock.sh', 'run-isolated.mjs']) {
      writeFileSync(join(runtime, 'scripts', name), readFileSync(join(REPO, 'scripts', name)))
    }
    writeFileSync(join(runtime, 'runtime-manifest.json'), '{}\n')
    const before = tree(f.home)

    const result = spawnSync('bash', [join(runtime, 'scripts', 'install-agents.sh'), '--apply', ...second.args()], { encoding: 'utf8', env: f.env })

    expect(result.status, result.stderr).toBe(2)
    expect(result.stderr).toBe('install-agents: a second Claude Code config folder needs a source checkout\n')
    expect(existsSync(f.log)).toBe(false)
    expect(tree(f.home)).toEqual(before)
  })
})

describe('preflight checks for a second Claude Code config folder (#641)', () => {
  const checks: Array<[string, (f: Fixture, second: SecondFolder) => void, RegExp]> = [
    ['a CLAUDE.md that is the personal Claude file', (f, s) => {
      rmSync(s.file)
      symlinkSync(f.claudeFile, s.file)
    }, /is the same file as the personal instruction file of Claude Code; two targets cannot share one managed block/],
    ['a CLAUDE.md that is the personal Copilot file', (f, s) => {
      rmSync(s.file)
      symlinkSync(f.copilotFile, s.file)
    }, /is the same file as the personal instruction file of Copilot CLI; two targets cannot share one managed block/],
    ['a dangling CLAUDE.md link', (_f, s) => rmSync(s.target), /is a dangling symlink — refusing to replace it/],
    ['unmatched markers in the second file', (_f, s) => writeFileSync(s.target, `work\n${BEGIN}\n`), /unmatched managed markers/],
    ['an entry that does not support --project', (f) => writeFileSync(f.env.AGENT_INBOX_MCP_ENTRY!, 'process.exit(0)\n'), /does not support --project yet; run npm run build first/],
    ['a registration not fixed to the project', (_f, s) => writeFileSync(s.config, JSON.stringify({ mcpServers: { 'agent-inbox': { command: '/n', args: ['/e'] } } })), /is not fixed to the project work; remove it with `--apply --uninstall --target claude-config-dir --claude-config-dir .+`, then apply again/],
    ['a registration fixed to another project', (_f, s) => writeFileSync(s.config, JSON.stringify({ mcpServers: { 'agent-inbox': { command: '/n', args: ['/e', '--project', 'other'] } } })), /is not fixed to the project work/],
    ['an unreadable .claude.json', (_f, s) => writeFileSync(s.config, '{ "token": "sk-should-never-print", broken\n'), /could not read .+\.claude\.json \(it is not valid JSON\)/],
  ]
  // The command another repository runs selects only the second folder, and
  // both personal files still count, selected or not.
  for (const which of ['claude', 'copilot'] as const) {
    for (const apply of [false, true]) {
      it(`refuses a CLAUDE.md that is the personal ${which} file with --target claude-config-dir alone (${apply ? 'apply' : 'dry run'})`, () => {
        const f = fixture()
        const second = secondFolder(f)
        const personal = which === 'claude' ? f.claudeFile : f.copilotFile
        rmSync(second.file)
        symlinkSync(personal, second.file)
        const before = tree(f.home)
        const personalBefore = readFileSync(personal, 'utf8')

        const result = run(f, [...(apply ? ['--apply'] : []), '--target', 'claude-config-dir', ...second.args()])

        expect(result.code, result.err).toBe(1)
        expect(result.err).toMatch(`is the same file as the personal instruction file of ${which === 'claude' ? 'Claude Code' : 'Copilot CLI'}; two targets`)
        expect(existsSync(f.log)).toBe(false)
        expect(readFileSync(personal, 'utf8')).toBe(personalBefore)
        const unlocked = (lines: string[]) => lines.filter((line) => !line.startsWith(join(f.home, '.agent-inbox')) &&
          !line.startsWith(join(f.state, 'selftest-ran')))
        expect(unlocked(tree(f.home))).toEqual(unlocked(before))
      })
    }
  }

  for (const [name, setup, message] of checks) {
    for (const apply of [false, true]) {
      it(`refuses ${name} (${apply ? 'apply' : 'dry run'}) before any host call`, () => {
        const f = fixture()
        const second = secondFolder(f)
        setup(f, second)
        const before = tree(f.home)

        const result = run(f, [...(apply ? ['--apply'] : []), ...second.args()])

        expect(result.code, result.err).toBe(1)
        expect(result.err).toMatch(message)
        expect(result.err).not.toContain('sk-should-never-print')
        expect(result.err).not.toMatch(/"command"|\/n\b/)
        expect(existsSync(f.log)).toBe(false)
        expect(workDirs(f)).toEqual([])
        // an apply takes the setup lock and runs the selftest before its
        // preflight, as it always has
        const unlocked = (lines: string[]) => lines.filter((line) => !line.startsWith(join(f.home, '.agent-inbox')) &&
          !line.startsWith(join(f.state, 'selftest-ran')))
        expect(unlocked(tree(f.home))).toEqual(unlocked(before))
      })
    }
  }

  it('replaces a mismatched registration with --force, and the named remedy works too', () => {
    const f = fixture()
    const second = secondFolder(f)
    writeFileSync(second.config, `${JSON.stringify({ mcpServers: { 'agent-inbox': { command: '/n', args: ['/e'] }, other: { command: 'keep-me' } } })}\n`)
    writeFileSync(join(f.state, 'claude@cfg'), '')

    const forced = run(f, ['--apply', '--force', '--target', 'claude-config-dir', ...second.args()])

    expect(forced.code, forced.err).toBe(0)
    expect(secondConfig(second).mcpServers['agent-inbox']!.args!.slice(-2)).toEqual(['--project', 'work'])
    expect(secondConfig(second).mcpServers.other).toEqual({ command: 'keep-me' })

    const f2 = fixture()
    const second2 = secondFolder(f2)
    writeFileSync(second2.config, `${JSON.stringify({ mcpServers: { 'agent-inbox': { command: '/n', args: ['/e'] } } })}\n`)
    writeFileSync(join(f2.state, 'claude@cfg'), '')
    expect(run(f2, ['--apply', '--uninstall', '--target', 'claude-config-dir', '--claude-config-dir', second2.dir]).code).toBe(0)
    const again = run(f2, ['--apply', '--target', 'claude-config-dir', ...second2.args()])
    expect(again.code, again.err).toBe(0)
    expect(secondConfig(second2).mcpServers['agent-inbox']!.args!.slice(-2)).toEqual(['--project', 'work'])
  })

  it('fails closed when the host reports a registration the file does not show fixed', () => {
    const f = fixture()
    const second = secondFolder(f)
    // the fake CLI says "registered" while .claude.json has no entry
    writeFileSync(join(f.state, 'claude@cfg'), '')
    const before = [f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code).toBe(1)
    expect(result.err).toContain(`could not confirm that the registration in ${second.dir} is fixed to the project work; refusing to keep it`)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect([f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))).toEqual(before)
  })

  it('keeps a registration already fixed to the project without a second add', () => {
    const f = fixture()
    const second = secondFolder(f)
    expect(run(f, ['--apply', '--target', 'claude-config-dir', ...second.args()]).code).toBe(0)
    writeFileSync(f.log, '')

    const result = run(f, ['--apply', '--target', 'claude-config-dir', ...second.args()])

    expect(result.code, result.err).toBe(0)
    expect(logLines(f)).toEqual([`claude@${second.dir} mcp get agent-inbox`])
  })

  // A registration already fixed to a project, and an apply that leaves --project
  // out: the registration would be kept but the block written without the
  // fixed-project section, so the two would disagree. It is refused instead, and
  // the message never carries what the folder's .claude.json holds.
  const FIXED_REMEDY = (dir: string) => `install-agents: the registration in ${dir} is fixed to a project; pass --project <name> again, or uninstall the second folder first with \`--apply --uninstall --target claude-config-dir --claude-config-dir ${dir}\`\n`
  const SECRET_PROJECT = 'zebra-proj'
  const fixedSecond = (f: Fixture): SecondFolder => {
    const second = secondFolder(f)
    expect(run(f, ['--apply', '--target', 'claude-config-dir', '--claude-config-dir', second.dir, '--project', SECRET_PROJECT]).code).toBe(0)
    writeFileSync(f.log, '')
    return second
  }

  for (const apply of [false, true]) {
    for (const targets of [['--target', 'claude-config-dir'], []]) {
      it(`refuses ${targets.length ? '--target claude-config-dir' : 'the default targets'} without --project over a fixed registration (${apply ? 'apply' : 'dry run'}), changing nothing`, () => {
        const f = fixture()
        const second = fixedSecond(f)
        const before = tree(f.home)

        const result = run(f, [...(apply ? ['--apply'] : []), ...targets, '--claude-config-dir', second.dir])

        expect(result.code, result.err).toBe(1)
        expect(result.err).toBe(`${targets.length ? '' : OPENCODE_SKIPPED}${FIXED_REMEDY(second.dir)}`)
        expect(result.err).not.toContain(SECRET_PROJECT)
        expect(result.out).not.toContain(SECRET_PROJECT)
        expect(logLines(f)).toEqual([])
        expect(workDirs(f)).toEqual([])
        const unlocked = (lines: string[]) => lines.filter((line) => !line.startsWith(join(f.home, '.agent-inbox')) &&
          !line.startsWith(join(f.state, 'selftest-ran')))
        expect(unlocked(tree(f.home))).toEqual(unlocked(before))
        expect(readFileSync(second.target, 'utf8')).toContain(FIXED_SECTION)
      })
    }
  }

  it('still allows --force, --uninstall and the named remedy without --project over a fixed registration', () => {
    const f = fixture()
    const second = fixedSecond(f)
    const bare = ['--target', 'claude-config-dir', '--claude-config-dir', second.dir]

    const forced = run(f, ['--apply', '--force', ...bare])

    expect(forced.code, forced.err).toBe(0)
    expect(secondConfig(second).mcpServers['agent-inbox']!.args!).not.toContain('--project')
    expect(readFileSync(second.target, 'utf8')).not.toContain(FIXED_SECTION)

    expect(run(f, ['--apply', '--target', 'claude-config-dir', '--claude-config-dir', second.dir, '--project', SECRET_PROJECT, '--force']).code).toBe(0)
    expect(run(f, ['--apply', '--uninstall', ...bare]).code).toBe(0)
    expect(secondConfig(second).mcpServers['agent-inbox']).toBeUndefined()
    const plain = run(f, ['--apply', ...bare])
    expect(plain.code, plain.err).toBe(0)
    expect(secondConfig(second).mcpServers['agent-inbox']!.args!).not.toContain('--project')
  })

  it('keeps a plain registration without --project, as before', () => {
    const f = fixture()
    const second = secondFolder(f)
    const bare = ['--apply', '--target', 'claude-config-dir', '--claude-config-dir', second.dir]
    expect(run(f, bare).code).toBe(0)
    writeFileSync(f.log, '')

    const result = run(f, bare)

    expect(result.code, result.err).toBe(0)
    expect(logLines(f)).toEqual([`claude@${second.dir} mcp get agent-inbox`])
  })

  it('checks again where it keeps the registration, when the file changed after the preflight', () => {
    const f = fixture()
    const second = secondFolder(f)
    // registered without a project, so the preflight passes
    expect(run(f, ['--apply', '--target', 'claude-config-dir', '--claude-config-dir', second.dir]).code).toBe(0)
    const original = readFileSync(second.config, 'utf8')
    // a front-of-PATH claude that, when the personal one is added, fixes the second folder's registration
    const race = join(f.home, 'race-bin')
    mkdirSync(race)
    writeFileSync(join(race, 'claude'), `#!/bin/sh
if [ -z "\${CLAUDE_CONFIG_DIR:-}" ] && [ "$1:$2" = "mcp:add" ]; then
  "${process.execPath}" -e 'const fs=require("node:fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));j.mcpServers["agent-inbox"].args.push("--project","${SECRET_PROJECT}");fs.writeFileSync(process.argv[1],JSON.stringify(j))' "${second.config}"
fi
exec "${join(f.fakebin, 'claude')}" "$@"
`)
    chmodSync(join(race, 'claude'), 0o755)
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')

    const result = spawnSync('bash', [SCRIPT, '--apply', '--claude-config-dir', second.dir], { encoding: 'utf8', env: { ...f.env, PATH: `${race}:${f.env.PATH}` } })

    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain(FIXED_REMEDY(second.dir))
    expect(result.stderr).not.toContain(SECRET_PROJECT)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(second.config, 'utf8')).not.toBe(original)
    expect(readFileSync(second.target, 'utf8')).not.toContain(FIXED_SECTION)
  })

  it('the source MCP entry names --project in code, which the entry check looks for', () => {
    const code = readFileSync(join(REPO, 'src', 'mcp-server.ts'), 'utf8').split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n')
    expect(code).toContain('--project')
  })
})

describe('usage text for a second Claude Code config folder (#641)', () => {
  it('--help prints the whole usage block, the second folder included', () => {
    const f = fixture()
    const result = run(f, ['--help'])
    expect(result.code).toBe(0)
    const header = readFileSync(SCRIPT, 'utf8').split('\n')
    const end = header.findIndex((line) => line === 'set -u')
    expect(result.out).toBe(`${header.slice(1, end).join('\n')}\n`)
    expect(result.out).toContain('--target claude-config-dir --claude-config-dir ~/.claude-work --project work')
    expect(result.out).toContain('install-agents.sh --apply --runtime-source <dir> --runtime-digest sha256:<hex>')
    expect(existsSync(f.log)).toBe(false)
  })

  it('names the new target value in both --target errors', () => {
    const f = fixture()
    expect(run(f, ['--target', 'work'])).toMatchObject({ code: 2, err: 'install-agents: --target must be all, claude, copilot, opencode, or claude-config-dir\n' })
    expect(run(f, ['--target'])).toMatchObject({ code: 2, err: 'install-agents: --target needs all, claude, copilot, opencode, or claude-config-dir\n' })
  })
})

// ── One managed block for every host that reads a file (#703) ────────────────
// OpenCode reads ~/.config/opencode/AGENTS.md, or ~/.claude/CLAUDE.md when that
// is missing, and counts only when it is installed (its command on PATH or its
// config folder). It is a target of its own (#707), and `--target all` includes it
// when it is present; a claude or copilot target also adds its appendix to the
// block it writes on a file OpenCode reads. Without an AGENTS.md its block goes to
// a file of its own (#718), so CLAUDE.md carries OpenCode's part only as an
// install from before #718 left it.
const HOSTS = ['claude', 'copilot', 'opencode'] as const
type Host = typeof HOSTS[number]
const APPENDIX: Record<Host, string> = { claude: 'claude-code.md', copilot: 'copilot-cli.md', opencode: 'opencode.md' }
const WAKE_HEADING: Record<Host, string> = {
  claude: '## Claude Code wake behavior',
  copilot: '## Copilot CLI wake behavior',
  opencode: '## OpenCode wake behavior',
}

const SCOPE: Record<Host, string> = {
  claude: 'In Claude Code sessions only (Copilot CLI and OpenCode follow their own wake section):',
  copilot: 'In Copilot CLI and Copilot app sessions only (Claude Code and OpenCode follow their own wake section):',
  opencode: 'In OpenCode sessions only (Claude Code and Copilot CLI follow their own wake section):',
}
// A sentence only its own host's wake section holds
const OWN_SENTENCE: Record<Host, RegExp> = {
  claude: /never start a detached watcher/,
  copilot: /Immediately launch each returned `shell_command`/,
  opencode: /Run each `shell_command` with the\s+shell tool and `background: true`/,
}

function expectedBlock(readers: readonly Host[]): string {
  const snippet = readFileSync(SNIPPET_PATH, 'utf8').replace(/^# /, '## ')
  const appendices = readers.map((host) => readFileSync(join(REPO, 'docs', 'instructions', APPENDIX[host]), 'utf8'))
  return `${BEGIN}\n${snippet}\n${appendices.join('\n')}${END}`
}

// OpenCode's file of its own when OpenCode already reads the snippet in Claude Code's block in
// ~/.claude/CLAUDE.md, through its fallback (#718)
const FALLBACK_NOTE = `## Agent Inbox — reporting instructions

Not inlined here: OpenCode already reads the shared reporting contract from the Agent Inbox
block in \`~/.claude/CLAUDE.md\`, so a copy in this file would load it twice.
`
function expectedOwnBlock(): string {
  return `${BEGIN}\n${FALLBACK_NOTE}\n${readFileSync(join(REPO, 'docs', 'instructions', APPENDIX.opencode), 'utf8')}${END}`
}

function opencodeDir(f: Fixture): string {
  return join(f.home, '.config', 'opencode')
}

// Makes OpenCode present: its config folder, or only its command on PATH.
function installOpencode(f: Fixture, how: 'folder' | 'command' = 'folder'): void {
  if (how === 'folder') {
    mkdirSync(opencodeDir(f), { recursive: true })
  } else {
    writeFileSync(join(f.fakebin, 'opencode'), '#!/bin/sh\nexit 0\n')
    chmodSync(join(f.fakebin, 'opencode'), 0o755)
  }
}

// Links each named host's instruction file to one shared file; the others keep
// files of their own (OpenCode, when present, its own AGENTS.md).
function shareAmong(f: Fixture, readers: readonly Host[]): { shared: string; agents: string } {
  const shared = join(f.home, 'dotfiles', 'AGENTS.md')
  const agents = join(opencodeDir(f), 'AGENTS.md')
  mkdirSync(dirname(shared), { recursive: true })
  writeFileSync(shared, '# Shared agent rules\n\nKeep this shared.\n')
  installOpencode(f)
  writeFileSync(agents, '# OpenCode personal rules\n')
  const files: Record<Host, string> = { claude: f.claudeFile, copilot: f.copilotFile, opencode: agents }
  for (const host of readers) {
    rmSync(files[host])
    symlinkSync(shared, files[host])
  }
  return { shared, agents }
}

describe('one managed block for every host that reads a file (#703)', () => {
  it('the fixture has no OpenCode: no opencode command on its PATH and no config folder', () => {
    const f = fixture()
    expect(spawnSync('/bin/sh', ['-c', 'command -v opencode'], { env: f.env }).status).not.toBe(0)
    expect(existsSync(opencodeDir(f))).toBe(false)
  })

  const subsets: Host[][] = [['claude', 'copilot'], ['claude', 'opencode'], ['copilot', 'opencode'], ['claude', 'copilot', 'opencode']]
  for (const readers of subsets) {
    for (const target of ['all', 'claude', 'copilot'] as const) {
      it(`${readers.join(' + ')} share one file, --target ${target}: one block, the snippet once, each reader's appendix in order`, () => {
        const f = fixture()
        const { shared, agents } = shareAmong(f, readers)
        const agentsBefore = readFileSync(agents, 'utf8')

        const result = run(f, ['--apply', '--target', target])

        expect(result.code, result.err).toBe(0)
        // shareAmong makes OpenCode present, so `all` includes it
        const selected: Host[] = target === 'all' ? ['claude', 'copilot', 'opencode'] : [target]
        const writesShared = selected.some((host) => readers.includes(host))
        const text = readFileSync(shared, 'utf8')
        if (writesShared) {
          expect(text.startsWith('# Shared agent rules\n\nKeep this shared.\n')).toBe(true)
          expect(count(text, BEGIN)).toBe(1)
          expect(count(text, END)).toBe(1)
          expect(managedBlock(text)).toBe(expectedBlock(readers))
          expect(count(text, SNIPPET_HEADING)).toBe(1)
        } else {
          expect(text).toBe('# Shared agent rules\n\nKeep this shared.\n')
        }
        // a selected host on a file of its own gets a block of its own
        for (const host of selected.filter((h) => !readers.includes(h))) {
          const own = readFileSync(host === 'claude' ? f.claudeFile : host === 'copilot' ? f.copilotFile : agents, 'utf8')
          expect(managedBlock(own)).toBe(expectedBlock([host]))
        }
        if (!readers.includes('opencode') && !selected.includes('opencode')) expect(readFileSync(agents, 'utf8')).toBe(agentsBefore)

        // a second run changes nothing
        const again = run(f, ['--apply', '--target', target])
        expect(again.code, again.err).toBe(0)
        expect(readFileSync(shared, 'utf8')).toBe(text)
      })
    }
  }

  it('separate files keep separate blocks, OpenCode\'s own AGENTS.md keeping its own lines', () => {
    const f = fixture()
    const { agents } = shareAmong(f, [])

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude']))
    expect(managedBlock(readFileSync(f.copilotFile, 'utf8'))).toBe(expectedBlock(['copilot']))
    const own = readFileSync(agents, 'utf8')
    expect(own.startsWith('# OpenCode personal rules\n')).toBe(true)
    expect(managedBlock(own)).toBe(expectedBlock(['opencode']))
  })

  for (const how of ['folder', 'command'] as const) {
    it(`without its AGENTS.md, OpenCode (${how}) gets a file of its own: CLAUDE.md keeps Claude Code's block alone, and AGENTS.md is never created`, () => {
      const f = fixture()
      installOpencode(f, how)

      const dry = run(f, ['--target', 'claude'])
      expect(dry.code, dry.err).toBe(0)
      expect(dry.out).not.toContain(WAKE_HEADING.opencode)

      const result = run(f, ['--apply'])

      expect(result.code, result.err).toBe(0)
      expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude']))
      expect(managedBlock(readFileSync(f.copilotFile, 'utf8'))).toBe(expectedBlock(['copilot']))
      // OpenCode reads the snippet in Claude Code's block through its CLAUDE.md fallback
      expect(managedBlock(readFileSync(join(opencodeDir(f), 'agent-inbox-instructions.md'), 'utf8'))).toBe(expectedOwnBlock())
      expect(existsSync(join(opencodeDir(f), 'AGENTS.md'))).toBe(false)
      // the registration is its own file, so a machine with only the command gets its folder
      expect(existsSync(join(opencodeDir(f), 'opencode.json'))).toBe(true)
    })
  }

  it('reads OpenCode\'s folder from an absolute XDG_CONFIG_HOME, and ignores a relative one', () => {
    const f = fixture()
    const xdg = join(f.home, 'xdg')
    mkdirSync(join(xdg, 'opencode'), { recursive: true })
    symlinkSync(f.copilotFile, join(xdg, 'opencode', 'AGENTS.md'))

    const result = run({ ...f, env: { ...f.env, XDG_CONFIG_HOME: xdg } }, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(managedBlock(readFileSync(f.copilotFile, 'utf8'))).toBe(expectedBlock(['copilot', 'opencode']))
    expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude']))

    // relative: the installer's own policy is to look in ~/.config/opencode then
    // (OpenCode itself would use the relative value), which does not exist here
    const g = fixture()
    mkdirSync(join(g.home, 'xdg', 'opencode'), { recursive: true })
    const relative = spawnSync('bash', [SCRIPT, '--apply'], { encoding: 'utf8', env: { ...g.env, XDG_CONFIG_HOME: 'xdg' }, cwd: g.home })
    expect(relative.status, relative.stderr).toBe(0)
    expect(managedBlock(readFileSync(g.claudeFile, 'utf8'))).toBe(expectedBlock(['claude']))
  })

  it('inlines the snippet in a CLAUDE.md that imports it while OpenCode still reads its block there, and says why', () => {
    const f = fixture()
    installOpencode(f)
    // as an install from before #718 left it
    writeFileSync(f.claudeFile, `# Claude personal rules\n\n${IMPORT_LINE}\n\n${expectedBlock(['claude', 'opencode'])}\n`)

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const text = readFileSync(f.claudeFile, 'utf8')
    expect(text).toContain(IMPORT_LINE)
    expect(managedBlock(text)).toBe(expectedBlock(['claude', 'opencode']))
    expect(text).not.toContain('Not inlined here')
    expect(result.err).toContain(`claude: ${f.claudeFile} imports docs/reporting-snippet.md, but OpenCode also reads it and resolves no imports — inlining the snippet\n`)
    expect(result.err).not.toContain('already imports docs/reporting-snippet.md')
  })

  it('says it once for a file both targets write', () => {
    const f = fixture()
    const { shared } = shareAmong(f, ['claude', 'copilot', 'opencode'])
    writeFileSync(shared, `# Shared agent rules\n\n${IMPORT_LINE}\n`)

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(managedBlock(readFileSync(shared, 'utf8'))).toBe(expectedBlock(['claude', 'copilot', 'opencode']))
    expect(count(result.err, 'but OpenCode also reads it')).toBe(1)
  })

  describe('uninstall', () => {
    it('a one-host uninstall keeps the block for the other readers, and --target all removes it', () => {
      const f = fixture()
      const { shared } = shareAmong(f, ['claude', 'copilot', 'opencode'])
      expect(run(f, ['--apply']).code).toBe(0)

      const dry = run(f, ['--uninstall', '--target', 'copilot'])
      expect(dry.code, dry.err).toBe(0)
      expect(dry.out).toContain(WAKE_HEADING.opencode)
      expect(dry.out).not.toContain(WAKE_HEADING.copilot)

      const copilot = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

      expect(copilot.code, copilot.err).toBe(0)
      expect(copilot.err).toContain(`copilot: ${f.copilotFile} is also read by claude, opencode; keeping the managed block for them\n`)
      expect(managedBlock(readFileSync(shared, 'utf8'))).toBe(expectedBlock(['claude', 'opencode']))
      expect(existsSync(join(f.state, 'copilot'))).toBe(false)
      expect(existsSync(join(f.state, 'claude'))).toBe(true)

      const all = run(f, ['--apply', '--uninstall'])

      expect(all.code, all.err).toBe(0)
      expect(readFileSync(shared, 'utf8')).toBe('# Shared agent rules\n\nKeep this shared.\n')
    })

    it('Copilot\'s uninstall on a file it shares with Claude keeps Claude\'s part', () => {
      const f = fixture()
      const shared = shareInstructionFile(f)
      expect(run(f, ['--apply']).code).toBe(0)

      const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

      expect(result.code, result.err).toBe(0)
      const text = readFileSync(shared, 'utf8')
      expect(managedBlock(text)).toBe(expectedBlock(['claude']))
      expect(count(text, BEGIN)).toBe(1)
    })

    it('a remaining reader whose host is no longer installed does not keep the block', () => {
      const f = fixture()
      const shared = shareInstructionFile(f)
      expect(run(f, ['--apply']).code).toBe(0)
      rmSync(join(f.fakebin, 'claude'))

      const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

      expect(result.code, result.err).toBe(0)
      expect(readFileSync(shared, 'utf8')).toBe('# Shared agent rules\n\nKeep this shared.\n')
    })

    it('Claude\'s uninstall keeps OpenCode\'s part of a CLAUDE.md from before #718, and removes it once OpenCode is gone', () => {
      const f = fixture()
      installOpencode(f)
      writeFileSync(f.claudeFile, `# Claude personal rules\n\nKeep this.\n${expectedBlock(['claude', 'opencode'])}\n`)

      const result = run(f, ['--apply', '--uninstall', '--target', 'claude'])

      expect(result.code, result.err).toBe(0)
      expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['opencode']))
      expect(existsSync(join(f.state, 'claude'))).toBe(false)

      renameSync(opencodeDir(f), join(f.tmp, 'opencode-away'))
      const again = run(f, ['--apply', '--uninstall', '--target', 'claude'])

      expect(again.code, again.err).toBe(0)
      expect(readFileSync(f.claudeFile, 'utf8')).toBe('# Claude personal rules\n\nKeep this.\n')
    })

    it('cites the import again once Claude is the only reader left of a file that imports the snippet', () => {
      const f = fixture()
      const shared = shareInstructionFile(f)
      writeFileSync(shared, `# Shared agent rules\n\n${IMPORT_LINE}\n`)
      expect(run(f, ['--apply']).code).toBe(0)
      expect(managedBlock(readFileSync(shared, 'utf8'))).toBe(expectedBlock(['claude', 'copilot']))

      const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

      expect(result.code, result.err).toBe(0)
      const block = managedBlock(readFileSync(shared, 'utf8'))
      expect(block).toContain('Not inlined here')
      expect(block).not.toContain(SNIPPET_HEADING)
      expect(count(block, WAKE_HEADING.claude)).toBe(1)
      expect(block).not.toContain(WAKE_HEADING.copilot)
      expect(result.err).toContain('the managed block carries the claude appendix only\n')
    })

    it('a one-host uninstall adds no block to a file that has none', () => {
      const f = fixture()
      const shared = shareInstructionFile(f)

      const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

      expect(result.code, result.err).toBe(0)
      expect(readFileSync(shared, 'utf8')).toBe('# Shared agent rules\n\nKeep this shared.\n')
      expect(result.err).not.toContain('keeping the managed block')
    })

    it('says it updates the block when the uninstalled host\'s CLI is gone but another reader keeps it', () => {
      const f = fixture()
      const shared = shareInstructionFile(f)
      expect(run(f, ['--apply']).code).toBe(0)
      rmSync(join(f.fakebin, 'copilot'))

      const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

      expect(result.code, result.err).toBe(0)
      expect(result.err).toContain('copilot: CLI is unavailable; updating the managed instruction block only\n')
      expect(managedBlock(readFileSync(shared, 'utf8'))).toBe(expectedBlock(['claude']))
    })
  })

  // #718: OpenCode still falls back to CLAUDE.md, but its block is in a file of its own
  it('names Claude Code alone when a second folder\'s CLAUDE.md is the CLAUDE.md OpenCode falls back to', () => {
    const f = fixture()
    const second = join(f.home, '.claude-work')
    mkdirSync(second)
    writeFileSync(join(second, '.claude.json'), '{}\n')
    installOpencode(f)
    symlinkSync(f.claudeFile, join(second, 'CLAUDE.md'))

    const result = run(f, ['--target', 'claude-config-dir', '--claude-config-dir', second])

    expect(result.code).toBe(1)
    expect(result.err).toContain('is the same file as the personal instruction file of Claude Code; two targets')
  })

  describe('preflight refusals for the file OpenCode reads (#703 review)', () => {
    // Every refusal comes before any change: the instruction files, the host
    // configs and the CLI log stay as they were, in the dry run and with --apply.
    function expectRefused(f: Fixture, args: string[], message: string, files: string[]): { err: string } {
      const before = files.map((path) => (existsSync(path) ? readFileSync(path, 'utf8') : null))
      const configs = [f.env.CLAUDE_CONFIG!, f.env.COPILOT_CONFIG!].map((path) => readFileSync(path, 'utf8'))
      const result = run(f, args)
      expect(result.code, result.err).toBe(1)
      expect(result.err).toContain(message)
      expect(result.out).toBe('')
      expect(existsSync(f.log)).toBe(false)
      expect(files.map((path) => (existsSync(path) ? readFileSync(path, 'utf8') : null))).toEqual(before)
      expect([f.env.CLAUDE_CONFIG!, f.env.COPILOT_CONFIG!].map((path) => readFileSync(path, 'utf8'))).toEqual(configs)
      for (const path of files) expect(backups(path)).toEqual([])
      return result
    }

    // review of #714: only --target opencode refuses; --target all skips OpenCode (see
    // "OpenCode's refusals never fail another host" below) and the other targets never look.
    const OPENCODE_ONLY = [['--target', 'opencode'], ['--apply', '--target', 'opencode'], ['--apply', '--uninstall', '--target', 'opencode']]

    for (const args of OPENCODE_ONLY) {
      it(`refuses a dangling AGENTS.md link, even to a file this run would create (${args.join(' ')})`, () => {
        const f = fixture()
        installOpencode(f)
        rmSync(f.copilotFile)
        const agents = join(opencodeDir(f), 'AGENTS.md')
        symlinkSync(f.copilotFile, agents)

        expectRefused(f, args, `install-agents: ${agents} is a dangling symlink — refusing to replace it\n`, [f.claudeFile, f.copilotFile])
        expect(lstatSync(agents).isSymbolicLink()).toBe(true)
        expect(existsSync(f.copilotFile)).toBe(false)
      })
    }

    for (const args of OPENCODE_ONLY.slice(0, 2)) {
      it.skipIf(process.getuid?.() === 0)(`refuses an AGENTS.md it cannot read, and never shows its content (${args.join(' ')})`, () => {
        const f = fixture()
        installOpencode(f)
        writeFileSync(f.claudeFile, `# Claude personal rules\n\n${IMPORT_LINE}\n`)
        const agents = join(opencodeDir(f), 'AGENTS.md')
        writeFileSync(agents, 'token sk-should-never-print\n')
        chmodSync(agents, 0o000)
        try {
          const result = expectRefused(f, args, `install-agents: ${agents} is unreadable — OpenCode would skip it; make it readable or remove it, then run again\n`, [f.claudeFile, f.copilotFile])
          expect(result.err).not.toContain('sk-should-never-print')
        } finally {
          chmodSync(agents, 0o600)
        }
      })
    }

    it('refuses an AGENTS.md that is a folder', () => {
      const f = fixture()
      installOpencode(f)
      const agents = join(opencodeDir(f), 'AGENTS.md')
      mkdirSync(agents)
      expectRefused(f, ['--apply', '--target', 'opencode'], `install-agents: ${agents} is not a regular file — refusing to guess what OpenCode reads\n`, [f.claudeFile, f.copilotFile])
    })

    const hardLinks: Array<[string, (f: Fixture) => [string, string]]> = [
      ['AGENTS.md hard-linked to the Copilot file', (f) => {
        installOpencode(f)
        linkSync(f.copilotFile, join(opencodeDir(f), 'AGENTS.md'))
        return ['~/.copilot/copilot-instructions.md', '~/.config/opencode/AGENTS.md']
      }],
      ['AGENTS.md hard-linked to CLAUDE.md', (f) => {
        installOpencode(f)
        linkSync(f.claudeFile, join(opencodeDir(f), 'AGENTS.md'))
        return ['~/.claude/CLAUDE.md', '~/.config/opencode/AGENTS.md']
      }],
      ['AGENTS.md symlinked to a hard link of CLAUDE.md', (f) => {
        installOpencode(f)
        const other = join(f.home, 'dotfiles', 'AGENTS.md')
        mkdirSync(dirname(other), { recursive: true })
        linkSync(f.claudeFile, other)
        symlinkSync(other, join(opencodeDir(f), 'AGENTS.md'))
        return ['~/.claude/CLAUDE.md', '~/.config/opencode/AGENTS.md']
      }],
      ['the Claude and Copilot files hard-linked, without OpenCode', (f) => {
        rmSync(f.copilotFile)
        linkSync(f.claudeFile, f.copilotFile)
        return ['~/.claude/CLAUDE.md', '~/.copilot/copilot-instructions.md']
      }],
    ]
    for (const [name, make] of hardLinks) {
      const withOpencode = name.startsWith('AGENTS.md')
      for (const args of withOpencode ? OPENCODE_ONLY.slice(0, 2) : [[], ['--apply'], ['--apply', '--target', 'copilot']]) {
        it(`refuses ${name} (${args.join(' ') || 'dry run'})`, () => {
          const f = fixture()
          const [a, b] = make(f)
          const files = [f.claudeFile, f.copilotFile, join(opencodeDir(f), 'AGENTS.md')]
          const message = `install-agents: ${a.replace('~', f.home)} and ${b.replace('~', f.home)} are hard links to one file — replace one with a symlink to the other, then run again\n`
          expectRefused(f, args, message, files.filter((path) => existsSync(path)))
        })
      }
    }

    it('accepts AGENTS.md and CLAUDE.md symlinked to one file through a linked folder', () => {
      const f = fixture()
      const dotfiles = join(f.home, 'dotfiles', 'claude')
      mkdirSync(dotfiles, { recursive: true })
      renameSync(f.claudeFile, join(dotfiles, 'CLAUDE.md'))
      rmSync(dirname(f.claudeFile), { recursive: true })
      symlinkSync(dotfiles, dirname(f.claudeFile))
      installOpencode(f)
      symlinkSync(join(dotfiles, 'CLAUDE.md'), join(opencodeDir(f), 'AGENTS.md'))

      const result = run(f, ['--apply'])

      expect(result.code, result.err).toBe(0)
      expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude', 'opencode']))
    })
  })

  it('refuses a second Claude Code folder whose CLAUDE.md is OpenCode\'s AGENTS.md', () => {
    const f = fixture()
    const second = join(f.home, '.claude-work')
    mkdirSync(second)
    writeFileSync(join(second, '.claude.json'), '{}\n')
    installOpencode(f)
    writeFileSync(join(second, 'CLAUDE.md'), '# Work rules\n')
    symlinkSync(join(second, 'CLAUDE.md'), join(opencodeDir(f), 'AGENTS.md'))

    const result = run(f, ['--target', 'claude-config-dir', '--claude-config-dir', second])

    expect(result.code).toBe(1)
    expect(result.err).toBe(`install-agents: ${second}/CLAUDE.md is the same file as the personal instruction file of OpenCode; two targets cannot share one managed block\n`)
  })
})

// ── registering with OpenCode (#707) ─────────────────────────────────────────
// OpenCode needs no CLI: the registration is an entry merged into its global
// opencode.json or opencode.jsonc by scripts/opencode-config.mjs, and a rollback
// is cp and mv, or removing the file the run created.
const OPENCODE_SCHEMA = 'https://opencode.ai/config.json'

function stableNode(): string {
  return join(realDir(dirname(process.execPath)), process.execPath.slice(process.execPath.lastIndexOf('/') + 1))
}

function entryFor(f: Fixture) {
  return { type: 'local', command: [stableNode(), f.env.AGENT_INBOX_MCP_ENTRY!], codemode: false, protocol: 'legacy' }
}

// The hand-written bridge a person may have: a checkout entry without `protocol`.
function bridgeEntry() {
  return { type: 'local', command: [stableNode(), join(REPO, 'dist', 'mcp-server.js')], codemode: false }
}

function opencodeFile(f: Fixture, name = 'opencode.json'): string {
  return join(opencodeDir(f), name)
}

function seed(file: string, text: string, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  if (mode !== undefined) chmodSync(file, mode)
}

// Shaped like a real config: other keys, other MCP servers and a list of policies.
const OTHER_SERVERS = {
  'computer-use': { type: 'local', command: ['/opt/cu/server'], codemode: false },
  playwright: { type: 'local', command: ['npx', '@playwright/mcp'] },
}
const REAL_SHAPE = `${JSON.stringify({
  $schema: OPENCODE_SCHEMA,
  model: 'provider/model',
  default_agent: 'build',
  policies: [{ action: 'shell', resource: '*', effect: 'allow' }, { action: 'edit', resource: '/etc/*', effect: 'deny' }],
  agents: { build: { model: 'provider/other' } },
  mcp: { servers: OTHER_SERVERS },
}, null, 2)}\n`

const COMMENTED = `// my opencode config
{
  "$schema": "${OPENCODE_SCHEMA}",
  // about mcp
  "mcp": {
    "servers": {
      // the browser
      "playwright": { "type": "local", "command": ["npx", "pw"] }, // pinned
      /* last */
    },
  },
  "model": "provider/model", // keep
}
`

function readJson(file: string): { mcp?: { servers?: Record<string, unknown> } } & Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function withEnv(f: Fixture, env: NodeJS.ProcessEnv): Fixture {
  return { ...f, env: { ...f.env, ...env } }
}

// A fake mv that fails the first move onto `FAIL_MV_TO`, or pauses after one
// onto `PAUSE_AFTER_MV` until released: the instruction write, which comes
// after OpenCode's registration. The rollback's own move onto that file goes through.
function useFakeMv(f: Fixture): void {
  const fakeMv = join(f.fakebin, 'mv')
  writeFileSync(fakeMv, `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
if [ "$last" = "\${FAIL_MV_TO:-}" ] && [ ! -f "$INSTALL_STATE/mv.failed" ]; then touch "$INSTALL_STATE/mv.failed"; exit 9; fi
/bin/mv "$@" || exit
if [ "$last" = "\${PAUSE_AFTER_MV:-}" ] && [ ! -f "$INSTALL_STATE/mv.paused" ]; then
  touch "$INSTALL_STATE/mv.paused"
  while [ ! -f "$INSTALL_STATE/mv.release" ]; do sleep 0.05; ${boundedWait(20)}; done
fi
`)
  chmodSync(fakeMv, 0o755)
}

function opencodeLeftovers(f: Fixture): string[] {
  const dir = opencodeDir(f)
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith('.agent-inbox') || name.startsWith('.opencode-config')) : []
}

// The tree without what any --apply leaves: the setup lock and the selftest marker.
function unlocked(f: Fixture): string[] {
  return tree(f.home).filter((line) => !line.startsWith(join(f.home, '.agent-inbox')) && !line.startsWith(join(f.state, 'selftest-ran')))
}

describe('registering with OpenCode (#707)', () => {
  it('the dry run shows the merged entry and writes nothing', () => {
    const f = fixture()
    const file = opencodeFile(f)
    seed(file, REAL_SHAPE)
    const before = unlocked(f)

    const result = run(f, ['--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    const section = result.out.split(`── opencode MCP entry merged into ${file} ──\n`)[1]!.split('\n── ')[0]!
    expect(JSON.parse(section)).toEqual({ mcp: { servers: { 'agent-inbox': entryFor(f) } } })
    expect(existsSync(f.log)).toBe(false)
    expect(unlocked(f)).toEqual(before)
  })

  it('applies into an absent file: a plain opencode.json with $schema, mode 0600, and no host CLI run', () => {
    const f = fixture()
    installOpencode(f)

    const result = run(f, ['--apply', '--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    const file = opencodeFile(f)
    const rules = join(opencodeDir(f), 'agent-inbox-instructions.md')
    expect(readJson(file)).toEqual({ $schema: OPENCODE_SCHEMA, mcp: { servers: { 'agent-inbox': entryFor(f) } }, instructions: [rules] })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(opencodeDir(f))).toEqual(['agent-inbox-instructions.md', 'opencode.json', 'skills'])
    expect(result.err).toContain(`opencode: registered agent-inbox MCP with ${stableNode()}\n`)
    expect(result.err).toContain('OpenCode applies MCP and instruction changes in running sessions on its own')
    expect(existsSync(f.log)).toBe(false)
    expect(managedBlock(readFileSync(rules, 'utf8'))).toBe(expectedBlock(['opencode']))
    expect(readFileSync(f.claudeFile, 'utf8')).toBe('# Claude personal rules\n\nKeep this.\n')
  })

  it('applies into a JSON file: every other key and server comes through, the mode is kept, and uninstall gives the exact bytes back', () => {
    const f = fixture()
    const file = opencodeFile(f)
    seed(file, REAL_SHAPE, 0o640)

    const applied = run(f, ['--apply', '--target', 'opencode'])

    expect(applied.code, applied.err).toBe(0)
    const merged = readJson(file)
    expect(merged.mcp!.servers).toEqual({ ...OTHER_SERVERS, 'agent-inbox': entryFor(f) })
    expect({ ...merged, mcp: undefined, instructions: undefined }).toEqual({ ...JSON.parse(REAL_SHAPE), mcp: undefined })
    expect(merged.instructions).toEqual([join(opencodeDir(f), 'agent-inbox-instructions.md')])
    expect(statSync(file).mode & 0o777).toBe(0o640)
    expect(opencodeLeftovers(f)).toEqual([])

    const removed = run(f, ['--apply', '--uninstall', '--target', 'opencode'])

    expect(removed.code, removed.err).toBe(0)
    expect(removed.err).toContain('opencode: removed existing agent-inbox MCP registration\n')
    expect(readFileSync(file, 'utf8')).toBe(REAL_SHAPE)
  })

  it('applies into a commented JSONC file: the comments stay, the file keeps its name, and uninstall gives the exact bytes back', () => {
    const f = fixture()
    const file = opencodeFile(f, 'opencode.jsonc')
    seed(file, COMMENTED)

    const applied = run(f, ['--apply', '--target', 'opencode'])

    expect(applied.code, applied.err).toBe(0)
    const text = readFileSync(file, 'utf8')
    for (const comment of ['// my opencode config', '// about mcp', '// the browser', '// pinned', '/* last */', '// keep']) {
      expect(text, comment).toContain(comment)
    }
    expect(text).toContain('"agent-inbox": {')
    expect(existsSync(opencodeFile(f))).toBe(false)

    expect(run(f, ['--apply', '--uninstall', '--target', 'opencode']).code).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(COMMENTED)
  })

  it('does not rewrite an entry that is already right, and keeps it without --force', () => {
    const f = fixture()
    installOpencode(f)
    expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
    const file = opencodeFile(f)
    const before = readFileSync(file, 'utf8')
    const stamp = statSync(file).mtimeMs

    const again = run(f, ['--apply', '--target', 'opencode'])

    expect(again.code, again.err).toBe(0)
    expect(again.err).toContain('opencode: agent-inbox MCP is already registered (use --force to replace it)\n')
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(statSync(file).mtimeMs).toBe(stamp)
    const forced = run(f, ['--apply', '--force', '--target', 'opencode'])
    expect(forced.code, forced.err).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  describe('which file', () => {
    it('picks the first existing of opencode.json and opencode.jsonc, and never a file in .opencode/', () => {
      const names = ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc']
      for (let first = 0; first < names.length; first++) {
        const f = fixture()
        for (const name of names.slice(first)) seed(opencodeFile(f, name), '{}\n')

        const result = run(f, ['--apply', '--target', 'opencode'])

        expect(result.code, `${names[first]}: ${result.err}`).toBe(0)
        // with only .opencode/ files there, a new opencode.json is the one opencode loads globally
        const written = first < 2 ? first : 0
        names.forEach((name, at) => {
          const file = opencodeFile(f, name)
          const has = existsSync(file) && 'agent-inbox' in (readJson(file).mcp?.servers ?? {})
          expect(has, `${names[first]} then ${name}`).toBe(at === written)
        })
        if (first >= 2) expect(readJson(opencodeFile(f)).mcp!.servers).toEqual({ 'agent-inbox': entryFor(f) })
      }
    })

    it('refuses an entry in .opencode/ instead of adding a second one', () => {
      const f = fixture()
      const nested = opencodeFile(f, '.opencode/opencode.json')
      seed(nested, `${JSON.stringify({ mcp: { servers: { 'agent-inbox': bridgeEntry() } } })}\n`)
      const before = unlocked(f)

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code).toBe(1)
      expect(result.err).toBe(`install-agents: opencode: ${nested} defines agent-inbox, which opencode loads only when started in that folder; remove it there, then run again\n`)
      expect(unlocked(f)).toEqual(before)
    })

    it('edits the one file that already has the entry, not a first file beside it', () => {
      const f = fixture()
      seed(opencodeFile(f), '{"model":"a"}\n')
      seed(opencodeFile(f, 'opencode.jsonc'), `// c\n{"mcp":{"servers":{"agent-inbox":${JSON.stringify(bridgeEntry())}}}}\n`)

      const result = run(f, ['--apply', '--force', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(readFileSync(opencodeFile(f), 'utf8')).toBe('{"model":"a"}\n')
      expect(readFileSync(opencodeFile(f, 'opencode.jsonc'), 'utf8')).toContain('"protocol": "legacy"')
    })

    it('uses OPENCODE_CONFIG_DIR before XDG_CONFIG_HOME, and creates nothing under the default folder', () => {
      const f = fixture()
      installOpencode(f, 'command')
      const dir = join(f.home, 'moved-opencode')

      const result = run(withEnv(f, { OPENCODE_CONFIG_DIR: dir }), ['--apply', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(readJson(join(dir, 'opencode.json')).mcp!.servers).toEqual({ 'agent-inbox': entryFor(f) })
      expect(existsSync(join(f.home, '.config'))).toBe(false)
    })

    it('treats an empty OPENCODE_CONFIG_DIR as unset', () => {
      const f = fixture()
      installOpencode(f)

      const result = run(withEnv(f, { OPENCODE_CONFIG_DIR: '' }), ['--apply', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(existsSync(opencodeFile(f))).toBe(true)
    })

    for (const name of ['OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']) {
      for (const apply of [false, true]) {
        it(`refuses a relative ${name} (${apply ? 'apply' : 'dry run'}), writing nothing`, () => {
          const f = fixture()
          installOpencode(f, 'command')
          const before = unlocked(f)

          const result = run(withEnv(f, { [name]: 'relative/dir' }), [...(apply ? ['--apply'] : []), '--target', 'opencode'])

          expect(result.code).toBe(1)
          expect(result.err).toBe(`install-agents: opencode: ${name} is not an absolute path, which opencode resolves from its own working directory\n`)
          expect(unlocked(f)).toEqual(before)
          expect(workDirs(f)).toEqual([])
        })
      }
    }

    // review of #714: a symlinked config is refused in the dry run too, and nothing changes
    it('refuses a symlinked config, naming it, and changes nothing', () => {
      const f = fixture()
      const real = join(f.home, 'dotfiles', 'opencode.json')
      seed(real, REAL_SHAPE)
      mkdirSync(opencodeDir(f), { recursive: true })
      symlinkSync(real, opencodeFile(f))
      const before = unlocked(f)

      for (const args of [[], ['--apply']]) {
        const result = run(f, [...args, '--target', 'opencode'])

        expect(result.code).toBe(1)
        expect(result.err).toBe(`install-agents: opencode: ${opencodeFile(f)} is a symlink; replace it with the file it points to, then run again\n`)
        expect(unlocked(f)).toEqual(before)
      }
    })

    // review of #714: an instruction file that IS a config file would get Markdown written into it
    for (const args of [[], ['--apply']]) {
      it(`refuses an AGENTS.md that is the same file as an opencode config (${args.join(' ') || 'dry run'}), printing none of it`, () => {
        const f = fixture()
        const file = opencodeFile(f)
        seed(file, REAL_SHAPE.replace('@playwright/mcp', 'sk-TEST-LEAK-1234567890'))
        symlinkSync(file, join(opencodeDir(f), 'AGENTS.md'))
        const before = unlocked(f)

        const result = run(f, [...args, '--target', 'opencode'])

        expect(result.code).toBe(1)
        expect(result.err).toBe(`install-agents: ${join(opencodeDir(f), 'AGENTS.md')} is the same file as the opencode config ${file}; point one of them elsewhere, then run again\n`)
        expect(result.out).toBe('')
        expect(unlocked(f)).toEqual(before)
      })
    }
  })

  describe('the hand-written bridge', () => {
    const bridge = `${JSON.stringify({ mcp: { servers: { ...OTHER_SERVERS, 'agent-inbox': bridgeEntry() } } }, null, 2)}\n`

    it('is kept by --apply, replaced by --apply --force, and removed by --uninstall', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, bridge)

      const kept = run(f, ['--apply', '--target', 'opencode'])
      expect(kept.code, kept.err).toBe(0)
      expect(kept.err).toContain('opencode: agent-inbox MCP is already registered (use --force to replace it)\n')
      expect(readJson(file)).toEqual({ ...JSON.parse(bridge), instructions: [join(opencodeDir(f), 'agent-inbox-instructions.md')] })

      const replaced = run(f, ['--apply', '--force', '--target', 'opencode'])
      expect(replaced.code, replaced.err).toBe(0)
      expect(replaced.err).toContain('opencode: replaced existing agent-inbox MCP registration\n')
      expect(readJson(file).mcp!.servers).toEqual({ ...OTHER_SERVERS, 'agent-inbox': entryFor(f) })

      seed(file, bridge)
      const removed = run(f, ['--apply', '--uninstall', '--target', 'opencode'])
      expect(removed.code, removed.err).toBe(0)
      expect(readJson(file).mcp!.servers).toEqual(OTHER_SERVERS)
    })
  })

  describe('refusals, in the dry run too, writing nothing', () => {
    const entry = JSON.stringify({ mcp: { servers: { 'agent-inbox': bridgeEntry() } } })

    for (const args of [[], ['--apply'], ['--apply', '--uninstall']]) {
      it(`refuses the entry in both opencode.json and opencode.jsonc (${args.join(' ') || 'dry run'})`, () => {
        const f = fixture()
        seed(opencodeFile(f), `${entry}\n`)
        seed(opencodeFile(f, 'opencode.jsonc'), `// second\n${entry}\n`)
        const before = unlocked(f)

        const result = run(f, [...args, '--target', 'opencode'])

        expect(result.code).toBe(1)
        expect(result.err).toBe(`install-agents: opencode: agent-inbox is defined in more than one opencode config file (${opencodeFile(f)}, ${opencodeFile(f, 'opencode.jsonc')}); remove it from all but one, then run again\n`)
        expect(unlocked(f)).toEqual(before)
        expect(existsSync(f.log)).toBe(false)
      })

      it(`refuses an entry in the older mcp.<name> layout instead of adding one beside it (${args.join(' ') || 'dry run'})`, () => {
        const f = fixture()
        const file = opencodeFile(f)
        seed(file, `${JSON.stringify({ mcp: { 'agent-inbox': { type: 'local', command: ['node', 'x.js'] } } })}\n`)
        const before = unlocked(f)

        const result = run(f, [...args, '--target', 'opencode'])

        expect(result.code).toBe(1)
        expect(result.err).toContain(`install-agents: opencode: ${file} has agent-inbox in the older mcp.<name> layout`)
        expect(unlocked(f)).toEqual(before)
      })
    }

    it('refuses a config that is not valid JSON, naming the file and never its text', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, '{"mcp": {"servers": {"other": {"environment": {"API_KEY": sk-TEST-LEAK-1234567890}}}}}')

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code).toBe(1)
      expect(result.err).toBe(`install-agents: opencode: ${file} is not valid JSON\n`)
    })

    it('refuses an mcp that is not an object', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, '{"mcp": []}\n')

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code).toBe(1)
      expect(result.err).toContain(`${file} has an mcp that is not an object`)
      expect(readFileSync(file, 'utf8')).toBe('{"mcp": []}\n')
    })
  })

  describe('uninstall', () => {
    it('removes the entry, and the servers and mcp it empties, but never the file', () => {
      const f = fixture()
      installOpencode(f)
      expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)

      const result = run(f, ['--apply', '--uninstall', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(readJson(opencodeFile(f))).toEqual({ $schema: OPENCODE_SCHEMA })
      const again = run(f, ['--apply', '--uninstall', '--target', 'opencode'])
      expect(again.code, again.err).toBe(0)
      expect(again.err).toContain('opencode: no user-scoped agent-inbox MCP registration found\n')
    })

    it('with --target all removes it along with the other hosts', () => {
      const f = fixture()
      installOpencode(f)
      expect(run(f, ['--apply']).code).toBe(0)
      expect(readJson(opencodeFile(f)).mcp!.servers).toEqual({ 'agent-inbox': entryFor(f) })

      const result = run(f, ['--apply', '--uninstall'])

      expect(result.code, result.err).toBe(0)
      expect(readJson(opencodeFile(f)).mcp).toBeUndefined()
      expect(readFileSync(f.claudeFile, 'utf8')).not.toContain(BEGIN)
    })
  })

  describe('--target all', () => {
    it('registers OpenCode with the other two when it is installed', () => {
      const f = fixture()
      installOpencode(f)

      const result = run(f, ['--apply'])

      expect(result.code, result.err).toBe(0)
      expect(result.err).not.toContain('not installed')
      expect(logLines(f).filter((line) => / mcp add /.test(line)).map((line) => line.split(' ')[0])).toEqual(['claude', 'copilot'])
      expect(readJson(opencodeFile(f)).mcp!.servers).toEqual({ 'agent-inbox': entryFor(f) })
      expect(result.err).toContain('OpenCode applies MCP and instruction changes in running sessions on its own')
    })

    for (const args of [[], ['--apply'], ['--apply', '--uninstall']]) {
      it(`without OpenCode skips it with one line, exits 0 and writes nothing for it (${args.join(' ') || 'dry run'})`, () => {
        const f = fixture()

        const result = run(f, [...args, '--target', 'all'])

        expect(result.code, result.err).toBe(0)
        expect(result.err.startsWith(OPENCODE_SKIPPED)).toBe(true)
        expect(count(result.err, OPENCODE_SKIPPED)).toBe(1)
        expect(result.out).not.toContain('opencode')
        expect(existsSync(join(f.home, '.config'))).toBe(false)
        expect(result.err).not.toContain('OpenCode applies')
      })
    }

    for (const args of [[], ['--apply'], ['--apply', '--uninstall']]) {
      it(`refuses --target opencode without OpenCode with exit 1 (${args.join(' ') || 'dry run'})`, () => {
        const f = fixture()
        const before = unlocked(f)

        const result = run(f, [...args, '--target', 'opencode'])

        expect(result.code).toBe(1)
        expect(result.err).toBe('install-agents: opencode is not installed; choose a different --target\n')
        expect(result.out).toBe('')
        expect(unlocked(f)).toEqual(before)
      })
    }
  })

  it('never creates the global AGENTS.md, even when there is no Claude file (#718)', () => {
    const f = fixture()
    installOpencode(f)
    rmSync(f.claudeFile)

    const result = run(f, ['--apply', '--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    expect(managedBlock(readFileSync(join(opencodeDir(f), 'agent-inbox-instructions.md'), 'utf8'))).toBe(expectedBlock(['opencode']))
    expect(existsSync(join(opencodeDir(f), 'AGENTS.md'))).toBe(false)
    expect(existsSync(f.claudeFile)).toBe(false)
  })

  describe('as Setup runs it, from a runtime payload', () => {
    function payloadFor(version: string) {
      return stageRuntime(join(scratchDir('ai707-payload-'), 'payload'), version, { docs: true })
    }

    function runFromRuntime(f: Fixture, payload: ReturnType<typeof payloadFor>, args: string[]) {
      const result = spawnSync('bash', [join(payload.dir, 'scripts', 'install-agents.sh'), ...args, '--runtime-source', payload.dir, '--runtime-digest', payload.digest], {
        encoding: 'utf8',
        env: f.env,
      })
      return { code: result.status, out: result.stdout, err: result.stderr }
    }

    // #708 review: Setup's update replaces the WHOLE entry, so an entry with keys Setup never writes is left alone, file untouched
    it.each([
      ['a disabled server', { disabled: true }, []],
      ['its own environment', { environment: { TOKEN: 'x' } }, []],
      ['a --project restriction after the entry', {}, ['--project', 'alpha']],
    ])('refuses to update or remove an entry that has %s, and leaves the file as it was', (_label, extra, trailing) => {
      const f = fixture()
      installOpencode(f)
      const first = payloadFor('9.7.1-r708')
      expect(runFromRuntime(f, first, ['--apply', '--target', 'opencode']).code).toBe(0)
      const config = readJson(opencodeFile(f)) as { mcp: { servers: Record<string, object> } }
      const registered = config.mcp.servers['agent-inbox'] as { command: string[] }
      config.mcp.servers['agent-inbox'] = { ...registered, ...extra, command: [...registered.command, ...trailing] }
      writeFileSync(opencodeFile(f), `${JSON.stringify(config, null, 2)}\n`)
      const before = readFileSync(opencodeFile(f), 'utf8')

      for (const args of [['--apply', '--target', 'opencode'], ['--apply', '--force', '--target', 'opencode'], ['--apply', '--uninstall', '--target', 'opencode']]) {
        const result = runFromRuntime(f, payloadFor('9.7.2-r708'), args)
        expect(result.code, `${args.join(' ')}: ${result.err}`).toBe(1)
        expect(result.err).toContain('because it is custom')
        expect(readFileSync(opencodeFile(f), 'utf8')).toBe(before)
      }
    })

    it('registers the installed runtime, replaces its own entry on an update, and removes it on uninstall', () => {
      const f = fixture()
      installOpencode(f)
      const first = payloadFor('9.7.1-r707')

      const applied = runFromRuntime(f, first, ['--apply', '--target', 'opencode'])

      expect(applied.code, applied.err).toBe(0)
      const entry = readJson(opencodeFile(f)).mcp!.servers!['agent-inbox'] as { command: string[]; codemode: boolean; protocol: string }
      expect(entry.command[0]).toMatch(new RegExp(`/runtime/${first.runtimeId}/bin/node$`))
      expect(entry.command[1]).toMatch(new RegExp(`/runtime/${first.runtimeId}/dist/mcp-server\\.js$`))
      expect([entry.codemode, entry.protocol]).toEqual([false, 'legacy'])

      const second = payloadFor('9.7.2-r707')
      const updated = runFromRuntime(f, second, ['--apply', '--target', 'opencode'])
      expect(updated.code, updated.err).toBe(0)
      const next = readJson(opencodeFile(f)).mcp!.servers!['agent-inbox'] as { command: string[] }
      expect(next.command[1]).toMatch(new RegExp(`/runtime/${second.runtimeId}/dist/mcp-server\\.js$`))

      const removed = runFromRuntime(f, second, ['--apply', '--uninstall', '--target', 'opencode'])
      expect(removed.code, removed.err).toBe(0)
      expect(readJson(opencodeFile(f)).mcp).toBeUndefined()
    })

    it('refuses to replace or remove a checkout entry, and changes nothing', () => {
      const f = fixture()
      const file = opencodeFile(f)
      const entry = join(f.home, 'checkout', 'dist', 'mcp-server.js')
      seed(entry, 'process.exit(0)\n')
      const bridge = `${JSON.stringify({ mcp: { servers: { 'agent-inbox': { type: 'local', command: [stableNode(), entry], codemode: false } } } }, null, 2)}\n`
      seed(file, bridge)
      const payload = payloadFor('9.7.3-r707')

      for (const args of [['--apply'], ['--apply', '--force'], ['--apply', '--uninstall']]) {
        const result = runFromRuntime(f, payload, [...args, '--target', 'opencode'])

        expect(result.code, result.err).toBe(1)
        expect(result.err).toContain('refusing to replace or remove the opencode registration because it is custom, not an exact manifest-owned release runtime')
        expect(readFileSync(file, 'utf8')).toBe(bridge)
      }
    })

    // review of #714: Setup's default target installs Claude and Copilot beside an entry it does not own
    describe('beside an entry no release runtime owns', () => {
      const CUSTOM = 'refusing to replace or remove the opencode registration because it is custom, not an exact manifest-owned release runtime'
      function customEntry(f: Fixture): string {
        const entry = join(f.home, 'checkout', 'dist', 'mcp-server.js')
        seed(entry, 'process.exit(0)\n')
        const bridge = `${JSON.stringify({ mcp: { servers: { ...OTHER_SERVERS, 'agent-inbox': { type: 'local', command: [stableNode(), entry], codemode: false } } } }, null, 2)}\n`
        seed(opencodeFile(f), bridge)
        return bridge
      }
      const added = (f: Fixture): string[] => (existsSync(f.log) ? logLines(f) : []).filter((line) => / mcp add /.test(line)).map((line) => line.split(' ')[0]!)

      it('--target all skips OpenCode with one line and registers Claude and Copilot', () => {
        const f = fixture()
        const bridge = customEntry(f)
        const payload = payloadFor('9.7.4-r714')

        const result = runFromRuntime(f, payload, ['--apply', '--target', 'all'])

        expect(result.code, result.err).toBe(0)
        expect(count(result.err, `opencode: ${CUSTOM}; skipped\n`)).toBe(1)
        expect(added(f)).toEqual(['claude', 'copilot'])
        expect(readFileSync(f.claudeFile, 'utf8')).toContain(BEGIN)
        expect(readFileSync(f.copilotFile, 'utf8')).toContain(BEGIN)
        expect(readFileSync(opencodeFile(f), 'utf8')).toBe(bridge)
        expect(readdirSync(opencodeDir(f))).toEqual(['opencode.json'])
        expect(result.err).not.toContain('rolled back')
        expect(result.err).not.toContain('OpenCode applies')
      })

      it('the dry run of --target all shows the skip; of --target opencode, the refusal', () => {
        const f = fixture()
        const bridge = customEntry(f)
        const payload = payloadFor('9.7.5-r714')

        const all = runFromRuntime(f, payload, ['--target', 'all'])
        expect(all.code, all.err).toBe(0)
        expect(count(all.err, `opencode: ${CUSTOM}; skipped\n`)).toBe(1)
        expect(all.out).not.toContain('opencode MCP entry')

        const only = runFromRuntime(f, payload, ['--target', 'opencode'])
        expect(only.code).toBe(1)
        expect(only.err).toBe(`install-agents: ${CUSTOM}\n`)
        expect(only.out).toBe('')
        expect(readFileSync(opencodeFile(f), 'utf8')).toBe(bridge)
        expect(existsSync(f.log)).toBe(false)
      })
    })
  })

  // ── the opencode step is the commit (#714) ────────────────────────────────
  // It runs last, after the runtime, the other hosts, the instruction files and
  // meshctl; its publish is the commit, so the installer never undoes the config.
  // Anything that fails before it leaves the config as it was, and the helper
  // never edits it; a refusal at that step rolls the other hosts back.
  describe('the opencode step is the commit', () => {
    // A Node 24 that logs each opencode-config.mjs command, then runs `hook` (shell) before it.
    function loggingNode(f: Fixture, hook = ''): void {
      const path = join(f.home, 'logging-node')
      writeFileSync(path, `#!/bin/sh
case "$1" in *opencode-config.mjs) echo "$2" >> "$INSTALL_STATE/helper.log"; ${hook} ;; esac
exec "${process.execPath}" "$@"
`)
      chmodSync(path, 0o755)
      f.env.AGENT_INBOX_NODE = path
    }
    const helperCalls = (f: Fixture): string[] =>
      existsSync(join(f.state, 'helper.log')) ? readFileSync(join(f.state, 'helper.log'), 'utf8').split('\n').filter(Boolean) : []
    const backupsOf = (f: Fixture): string[] => readdirSync(opencodeDir(f)).filter((name) => name.includes('.bak.'))

    function withConfig(): Fixture {
      const f = fixture()
      seed(opencodeFile(f), REAL_SHAPE)
      loggingNode(f)
      return f
    }

    const EARLIER: Array<[string, (f: Fixture) => void]> = [
      ['a Claude registration', (f) => { f.env.FAIL_ADD = 'claude' }],
      ['an instruction file move', (f) => { useFakeMv(f); f.env.FAIL_MV_TO = f.copilotFile }],
      ['the skill folder', (f) => { useFakeMv(f); f.env.FAIL_MV_TO = join(f.home, '.claude', 'skills', 'agent-inbox') }],
      ['the meshctl shim', (f) => {
        writeFileSync(join(f.home, 'meshctl.js'), 'process.exit(0)\n')
        mkdirSync(join(f.home, '.agent-inbox'), { recursive: true })
        writeFileSync(join(f.home, '.agent-inbox', 'bin'), 'not a folder\n')
      }],
    ]
    it.each(EARLIER)('a failure in %s leaves the config byte-identical and never runs the edit', (_step, fail) => {
      const f = withConfig()
      fail(f)

      const result = run(f, ['--apply'])

      expect(result.code).toBe(1)
      expect(readFileSync(opencodeFile(f), 'utf8')).toBe(REAL_SHAPE)
      expect(helperCalls(f)).not.toContain('set')
      expect(backupsOf(f)).toEqual([])
      expect(existsSync(join(f.state, 'claude'))).toBe(false)
      expect(existsSync(join(f.state, 'copilot'))).toBe(false)
    })

    it('a refusal at the opencode step rolls back Claude, Copilot and the instruction files, and leaves the config untouched', () => {
      const f = withConfig()
      loggingNode(f, 'if [ "$2" = set ]; then echo "refused by the test" >&2; exit 1; fi')
      const instructions = [f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))

      const result = run(f, ['--apply'])

      expect(result.code).toBe(1)
      expect(result.err).toContain('install-agents: could not change the opencode MCP registration (refused by the test); rolling back the other hosts\n')
      expect(result.err).toContain('claude: rolled back MCP registration from failed install\n')
      expect([f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))).toEqual(instructions)
      expect(existsSync(join(f.state, 'claude'))).toBe(false)
      expect(existsSync(join(f.state, 'copilot'))).toBe(false)
      expect(readFileSync(opencodeFile(f), 'utf8')).toBe(REAL_SHAPE)
      expect(backupsOf(f)).toEqual([])
    })

    it('refuses a config another writer created after the snapshot, and leaves it, rolling the rest back', () => {
      const f = fixture()
      installOpencode(f)
      loggingNode(f, `if [ "$2" = set ]; then printf '{"model": "theirs"}\\n' > "${opencodeFile(f)}"; fi`)

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code).toBe(1)
      expect(result.err).toContain(`${opencodeFile(f)} changed while it was being edited`)
      expect(readFileSync(opencodeFile(f), 'utf8')).toBe('{"model": "theirs"}\n')
      expect(readFileSync(f.claudeFile, 'utf8')).toBe('# Claude personal rules\n\nKeep this.\n')
    })

    for (const signal of ['SIGTERM', 'SIGHUP'] as const) {
      it(`a ${signal} before the opencode step leaves the config untouched`, async () => {
        const f = withConfig()
        useFakeMv(f)
        f.env.PAUSE_AFTER_MV = f.claudeFile
        const installer = startInstaller(f, ['--apply'])
        let exit: Exit
        try {
          await waitFor(join(f.state, 'mv.paused'), 30_000)
          expect(readFileSync(opencodeFile(f), 'utf8')).toBe(REAL_SHAPE)
          process.kill(installer.child.pid!, signal)
          release(f)
          exit = await installer.exited
        } finally {
          stopInstaller(f, installer)
        }

        expect(exit).toEqual({ code: 128 + constants.signals[signal], signal: null })
        expect(readFileSync(opencodeFile(f), 'utf8')).toBe(REAL_SHAPE)
        expect(helperCalls(f)).not.toContain('set')
        expect(existsSync(join(f.state, 'claude'))).toBe(false)
        expect(workDirs(f)).toEqual([])
      })
    }

    it('uninstall removes the entry last, after the instruction blocks are gone', () => {
      const f = withConfig()
      expect(run(f, ['--apply']).code).toBe(0)
      loggingNode(f, `if [ "$2" = remove ]; then grep -c 'agent-inbox:begin' "${f.claudeFile}" > "$INSTALL_STATE/blocks-at-remove"; fi`)

      const result = run(f, ['--apply', '--uninstall'])

      expect(result.code, result.err).toBe(0)
      expect(readFileSync(join(f.state, 'blocks-at-remove'), 'utf8')).toBe('0\n')
      expect(readJson(opencodeFile(f)).mcp!.servers).toEqual(OTHER_SERVERS)
    })

    it('keeps one dated copy beside a config it changed, which neither opencode nor the prune reads', async () => {
      const f = withConfig()

      const applied = run(f, ['--apply', '--target', 'opencode'])

      expect(applied.code, applied.err).toBe(0)
      const [backup, ...more] = backupsOf(f)
      expect(more).toEqual([])
      expect(backup).toMatch(/^opencode\.json\.bak\.\d{14}\.[A-Za-z0-9]+$/)
      expect(readFileSync(join(opencodeDir(f), backup!), 'utf8')).toBe(REAL_SHAPE)
      expect(applied.err).toContain(`backed up → ${join(opencodeDir(f), backup!)}\n`)
      const { opencodeConfigFiles } = await import('../scripts/opencode-config.mjs')
      expect(opencodeConfigFiles(f.home, f.env).filter((file) => file.includes('.bak.'))).toEqual([])
      // an unchanged config gets no copy
      expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
      expect(backupsOf(f)).toHaveLength(1)
    })

    // the new inode cannot carry an access control list, so a config with one is refused
    it('refuses a config with an access control list, changing nothing', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, REAL_SHAPE)
      const user = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim()
      const acl = process.platform === 'darwin'
        ? spawnSync('/bin/chmod', ['+a', `user:${user} allow read`, file])
        : spawnSync('setfacl', ['-m', `u:${user}:r`, file])
      if (acl.status !== 0) return // no way to set an ACL on this runner
      const before = unlocked(f)

      for (const args of [[], ['--apply']]) {
        const result = run(f, [...args, '--target', 'opencode'])

        expect(result.code).toBe(1)
        expect(result.err).toBe(`install-agents: opencode: ${file} has an access control list, which rewriting it would drop; remove it (chmod -N on macOS, setfacl -b on Linux), then run again\n`)
        expect(unlocked(f)).toEqual(before)
      }
    })
  })
})

// ── #715: the installer follow-ups for OpenCode ──────────────────────────────
describe('the OpenCode installer follow-ups (#715)', () => {
  function pinned(): Fixture {
    const f = fixture()
    return withEnv(f, { AGENT_INBOX_DB: join(f.home, 'ai715.db'), OPENCODE_CONFIG_DIR: '' })
  }

  it('leaves no empty OpenCode folder behind when the move into its rules file fails', () => {
    const f = pinned()
    installOpencode(f, 'command')
    useFakeMv(f)
    f.env.FAIL_MV_TO = join(opencodeDir(f), 'agent-inbox-instructions.md')

    const result = run(f, ['--apply', '--target', 'opencode'])

    expect(result.code).toBe(1)
    expect(result.err).toContain(`install-agents: could not replace ${join(opencodeDir(f), 'agent-inbox-instructions.md')}`)
    expect(existsSync(opencodeDir(f))).toBe(false)
    expect(existsSync(join(f.home, '.config'))).toBe(false)
  })

  describe('an unresolved {env:} or {file:} launcher', () => {
    const entryWith = (command: string[]) => `${JSON.stringify({ mcp: { servers: { ...OTHER_SERVERS, 'agent-inbox': { type: 'local', command, codemode: false } } } }, null, 2)}\n`
    const REFUSAL = (file: string) => `${file} has an agent-inbox entry that starts its command through an {env:} or {file:} variable, which cannot be resolved, so it cannot be told from another server's; remove it by hand, then run again`

    it('is never removed by a checkout uninstall, which refuses with --target opencode and skips under all', () => {
      const f = pinned()
      const file = opencodeFile(f)
      const text = entryWith(['{env:NODE_BIN}', join(REPO, 'dist', 'mcp-server.js')])
      seed(file, text)

      const only = run(f, ['--apply', '--uninstall', '--target', 'opencode'])
      expect(only.code).toBe(1)
      expect(only.err).toBe(`install-agents: opencode: ${REFUSAL(file)}\n`)
      expect(only.err).not.toContain('NODE_BIN')

      const all = run(f, ['--apply', '--uninstall'])
      expect(all.code, all.err).toBe(0)
      expect(count(all.err, `opencode: ${REFUSAL(file)}; skipped\n`)).toBe(1)
      expect(readFileSync(file, 'utf8')).toBe(text)
    })

    it('is still replaced by --force, and kept without it', () => {
      const f = pinned()
      const file = opencodeFile(f)
      seed(file, entryWith(['{env:NODE_BIN}', join(REPO, 'dist', 'mcp-server.js')]))

      const forced = run(f, ['--apply', '--force', '--target', 'opencode'])

      expect(forced.code, forced.err).toBe(0)
      expect(readJson(file).mcp!.servers).toEqual({ ...OTHER_SERVERS, 'agent-inbox': entryFor(f) })
    })

    for (const [name, path] of [['{env:}', '{env:HOME}/mcp-server.js'], ['{file:}', '{file:/etc/passwd}/mcp-server.js']] as const) {
      it(`refuses a new absolute MCP server path containing ${name}, without echoing it`, () => {
        const f = pinned()
        installOpencode(f)
        const entry = join(f.home, path)
        seed(entry, 'process.exit(0)\n')
        f.env.AGENT_INBOX_MCP_ENTRY = entry
        const REASON = 'opencode: the Node or MCP server path contains an {env:} or {file:} variable, which opencode would substitute; use a path without one'

        const only = run(f, ['--apply', '--target', 'opencode'])
        expect(only.code).toBe(1)
        expect(only.err).toBe(`install-agents: ${REASON}\n`)
        expect(existsSync(opencodeFile(f))).toBe(false)

        const all = run(f, ['--apply'])
        expect(all.code, all.err).toBe(0)
        expect(count(all.err, `opencode: ${REASON.slice('opencode: '.length)}; skipped\n`)).toBe(1)
        expect(existsSync(opencodeFile(f))).toBe(false)
      })
    }
  })

  it('makes the dated copy of the config readable by its owner only, whatever the config\'s own mode', () => {
    const f = pinned()
    seed(opencodeFile(f), REAL_SHAPE, 0o644)

    const result = run(f, ['--apply', '--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    const [backup] = readdirSync(opencodeDir(f)).filter((name) => name.includes('.bak.'))
    expect(statSync(join(opencodeDir(f), backup!)).mode & 0o777).toBe(0o600)
    expect(statSync(opencodeFile(f)).mode & 0o777).toBe(0o644)
  })

  describe('the dated copy of the config (rounds 1 and 2 of the #720 review)', () => {
    const backups = (f: Fixture): string[] => readdirSync(opencodeDir(f)).filter((name) => name.includes('.bak.'))
    const realMktemp = '/usr/bin/mktemp'

    // mktemp makes a new regular file at 0600 under a name nobody holds, so nothing at a predictable name matters
    it('is a fresh file at 0600 from the moment it exists, whatever sits at a name the installer might guess', () => {
      const f = pinned()
      const dir = opencodeDir(f)
      seed(opencodeFile(f), REAL_SHAPE, 0o644)
      writeFileSync(join(f.fakebin, 'mktemp'), `#!/bin/sh
out="$(${realMktemp} "$@")" || exit
case "$out" in *.bak.*) ls -ld "$out" > "$INSTALL_STATE/bak-at-creation" ;; esac
echo "$out"
`)
      chmodSync(join(f.fakebin, 'mktemp'), 0o755)
      // a pipe, which no reader opens, at every name the old scheme could pick
      writeFileSync(join(f.fakebin, 'date'), `#!/bin/sh
case "$1" in +%Y%m%d%H%M%S) ;; *) exec /bin/date "$@" ;; esac
stamp=20260101000000
for p in "$PPID" "$(ps -o ppid= -p "$PPID" | tr -d ' ')"; do [ -n "$p" ] && /usr/bin/mkfifo "${dir}/opencode.json.bak.$stamp.$p" 2>/dev/null; done
echo $stamp
`)
      chmodSync(join(f.fakebin, 'date'), 0o755)

      const result = spawnSync('bash', [SCRIPT, '--apply', '--target', 'opencode'], { encoding: 'utf8', env: f.env, timeout: 60_000 })

      expect(result.status, result.stderr).toBe(0)
      const names = backups(f)
      const fifos = names.filter((name) => lstatSync(join(dir, name)).isFIFO())
      const regular = names.filter((name) => lstatSync(join(dir, name)).isFile())
      expect(fifos.length).toBeGreaterThanOrEqual(1)
      expect(regular).toHaveLength(1)
      expect(regular[0]).toMatch(/^opencode\.json\.bak\.\d{14}\.[A-Za-z0-9]+$/)
      expect(readFileSync(join(dir, regular[0]!), 'utf8')).toBe(REAL_SHAPE)
      expect(statSync(join(dir, regular[0]!)).mode & 0o777).toBe(0o600)
      expect(readFileSync(join(f.state, 'bak-at-creation'), 'utf8')).toMatch(/^-rw-------[@.]? /)
      expect(result.stderr).toContain(`backed up → ${join(dir, regular[0]!)}\n`)
    })

    it('keeps the oldest copy, the person\'s own, and the newest, and removes those between', () => {
      const f = pinned()
      const dir = opencodeDir(f)
      // one stamp per call, always later than the last, so the runs have a known order
      writeFileSync(join(f.fakebin, 'date'), `#!/bin/sh
case "$1" in +%Y%m%d%H%M%S) ;; *) exec /bin/date "$@" ;; esac
n=$(cat "$INSTALL_STATE/stamp" 2>/dev/null || echo 0)
n=$((n + 1))
echo $n > "$INSTALL_STATE/stamp"
printf '2026010100%04d\\n' $n
`)
      chmodSync(join(f.fakebin, 'date'), 0o755)
      const text = (n: number) => REAL_SHAPE.replace('{', `{"note":"config ${n}",`)
      const copies = () => readdirSync(dir).filter((name) => /^opencode\.json\.bak\.\d{14}\.[A-Za-z0-9]+$/.test(name) && lstatSync(join(dir, name)).isFile()).sort()
      // files that merely look alike, a link and another config's copy are never touched
      const lookAlikes = [
        'opencode.json.bak.notes',
        'opencode.json.bak.2026.AbC123',
        'opencode.json.bak.keep.bak.20260101000000.abc',
        'opencode.jsonc.bak.20260101000000.AbC123',
        'opencode.json.bak.20260102000000.Link12',
      ]
      const runWith = (n: number, force: boolean) => {
        seed(opencodeFile(f), text(n))
        for (const name of lookAlikes) {
          if (name.endsWith('Link12')) { if (!existsSync(join(dir, name))) symlinkSync(join(dir, 'opencode.json.bak.notes'), join(dir, name)) } else if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), 'mine\n')
        }
        const result = run(f, ['--apply', '--target', 'opencode', ...(force ? ['--force'] : [])])
        expect(result.code, result.err).toBe(0)
        return result
      }

      runWith(1, false)
      const [a] = copies()
      expect(readFileSync(join(dir, a!), 'utf8')).toBe(text(1))
      runWith(2, true)
      expect(copies()).toHaveLength(2)
      const [, b] = copies()
      const third = runWith(3, true)

      const kept = copies()
      expect(kept).toHaveLength(2)
      expect(kept[0]).toBe(a)
      expect(kept).not.toContain(b)
      expect(readFileSync(join(dir, kept[0]!), 'utf8')).toBe(text(1))
      expect(readFileSync(join(dir, kept[1]!), 'utf8')).toBe(text(3))
      expect(third.err).toContain(`removed earlier copy → ${join(dir, b!)}\n`)
      expect(third.err).not.toContain(`removed earlier copy → ${join(dir, a!)}`)
      expect(readdirSync(dir).filter((name) => lookAlikes.includes(name)).sort()).toEqual([...lookAlikes].sort())
    })

    it('is skipped with a warning when no private file can be made, and the run still succeeds', () => {
      const f = pinned()
      seed(opencodeFile(f), REAL_SHAPE, 0o644)
      writeFileSync(join(f.fakebin, 'mktemp'), `#!/bin/sh\ncase "$*" in *.bak.*) exit 1 ;; esac\nexec ${realMktemp} "$@"\n`)
      chmodSync(join(f.fakebin, 'mktemp'), 0o755)

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(result.err).toContain('install-agents: warning: could not make a private copy of the opencode config; no backup was written\n')
      expect(readJson(opencodeFile(f)).mcp!.servers!['agent-inbox']).toEqual(entryFor(f))
      expect(backups(f)).toEqual([])
    })
  })

  it('prints a warning from the helper only after the commit, so a closed pipe cannot roll a published config back', async () => {
    const f = pinned()
    installOpencode(f)
    const node = join(f.home, 'warning-node')
    writeFileSync(node, `#!/bin/sh
case "$1" in *opencode-config.mjs) if [ "$2" = set ]; then
  touch "$INSTALL_STATE/set.paused"
  while [ ! -f "$INSTALL_STATE/mv.release" ]; do sleep 0.05; ${boundedWait(20)}; done
  "${process.execPath}" "$@" || exit
  echo "warning: test leftover" >&2
  exit 0
fi ;; esac
exec "${process.execPath}" "$@"
`)
    chmodSync(node, 0o755)
    f.env.AGENT_INBOX_NODE = node
    const installer = startInstaller(f, ['--apply'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'set.paused'), 20_000)
      await closeParentPipes(installer.child)
      release(f)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    expect(exit).toEqual({ code: 141, signal: null })
    expect(readJson(opencodeFile(f)).mcp!.servers).toHaveProperty('agent-inbox')
    expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toContain('agent-inbox')
    expect(readFileSync(f.copilotFile, 'utf8')).toContain(BEGIN)
    expect(existsSync(join(f.state, 'claude'))).toBe(true)
  }, SIGNAL_ROLLBACK_TIMEOUT_MS)

  describe('folders this run creates (round 1 of the #720 review)', () => {
    function failingMove(f: Fixture): string {
      installOpencode(f, 'command')
      rmSync(f.claudeFile)
      useFakeMv(f)
      const agents = join(f.env.XDG_CONFIG_HOME!, 'opencode', 'AGENTS.md')
      f.env.FAIL_MV_TO = agents
      return agents
    }

    it('takes back no folder that another process created first', () => {
      const f = pinned()
      failingMove(f)
      const raced = join(opencodeDir(f))
      writeFileSync(join(f.fakebin, 'mkdir'), `#!/bin/sh
for arg in "$@"; do last="$arg"; done
if [ "$last" = "\${RACE_DIR:-}" ] && [ ! -d "$last" ]; then /bin/mkdir "$last"; exit 1; fi
exec /bin/mkdir "$@"
`)
      chmodSync(join(f.fakebin, 'mkdir'), 0o755)
      f.env.RACE_DIR = raced

      run(f, ['--apply', '--target', 'opencode'])

      expect(existsSync(raced)).toBe(true)
      expect(existsSync(join(f.home, '.config'))).toBe(true)
    })

    it('never treats a line break in a folder name as two folders', () => {
      const f = pinned()
      const bystander = join(f.home, 'a')
      mkdirSync(bystander)
      const xdg = `${bystander}\nb`
      f.env.XDG_CONFIG_HOME = xdg
      installOpencode(f, 'command')
      useFakeMv(f)
      f.env.FAIL_MV_TO = join(xdg, 'opencode', 'agent-inbox-instructions.md')

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code).toBe(1)
      expect(existsSync(bystander)).toBe(true)
      expect(existsSync(xdg)).toBe(false)
    })
  })

  it('does not print a {file:} MCP server path that does not exist', () => {
    const f = pinned()
    installOpencode(f)
    f.env.AGENT_INBOX_MCP_ENTRY = join(f.home, '{file:/secret/token}', 'nowhere.js')

    for (const args of [[], ['--apply', '--target', 'opencode']]) {
      const result = run(f, args)

      expect(result.code).toBe(1)
      expect(result.err).not.toContain('{file:')
      expect(result.err).not.toContain('/secret/token')
      expect(result.err).toContain('is missing — run')
    }
  })

  // the ACL is read last, just before the helper edits: a config that gains one while the installer works is caught
  // there, and a run that will not call the helper does not look
  it('checks for an access control list just before the edit, not before the entry is judged', () => {
    const f = pinned()
    const file = opencodeFile(f)
    seed(file, REAL_SHAPE)
    const user = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim()
    const setAcl = process.platform === 'darwin' ? ['/bin/chmod', '+a', `user:${user} allow read`] : ['setfacl', '-m', `u:${user}:r`]
    const probe = join(f.tmp, 'ai715-acl-probe')
    writeFileSync(probe, '')
    if (spawnSync(setAcl[0]!, [...setAcl.slice(1), probe]).status !== 0) return // no way to set an ACL on this runner
    writeFileSync(join(f.fakebin, 'ls'), `#!/bin/sh
if [ "$1" = -lde ]; then
  n=$(cat "$INSTALL_STATE/ls.count" 2>/dev/null || echo 0)
  echo $((n + 1)) > "$INSTALL_STATE/ls.count"
  if [ "$n" = 1 ]; then ${setAcl.map((word) => `'${word}'`).join(' ')} "$2"; fi
fi
exec /bin/ls "$@"
`)
    chmodSync(join(f.fakebin, 'ls'), 0o755)
    const checks = (): number => Number(readFileSync(join(f.state, 'ls.count'), 'utf8'))
    const entry = readJson(file)
    entry.mcp!.servers!['agent-inbox'] = entryFor(f)
    entry.instructions = [join(opencodeDir(f), 'agent-inbox-instructions.md')]
    seed(file, `${JSON.stringify(entry, null, 2)}\n`)

    // already registered: the helper is never called, so the second look does not happen
    const kept = run(f, ['--apply', '--target', 'opencode'])
    expect(kept.code, kept.err).toBe(0)
    expect(kept.err).toContain('opencode: agent-inbox MCP is already registered (use --force to replace it)')
    expect(checks()).toBe(1)

    // replacing it: the look just before the edit finds the ACL, and nothing is written
    const before = readFileSync(file, 'utf8')
    writeFileSync(join(f.state, 'ls.count'), '0\n')
    const forced = run(f, ['--apply', '--force', '--target', 'opencode'])
    expect(forced.code).toBe(1)
    expect(forced.err).toContain(`install-agents: opencode: ${file} has an access control list, which rewriting it would drop`)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})

// ── review of #714: OpenCode's refusals never fail another host ──────────────
// Under --target all a refusal from OpenCode's part (its AGENTS.md, its config)
// prints one line, changes nothing of OpenCode's, and Claude and Copilot install
// as they did before OpenCode was a target. A run that does not select OpenCode
// never looks at its files; --target opencode still fails with the reason.
describe('OpenCode\'s refusals never fail another host (review of #714)', () => {
  const skipped = (reason: string): string => `opencode: ${reason}; skipped\n`
  const added = (f: Fixture): string[] => (existsSync(f.log) ? logLines(f) : []).filter((line) => / mcp add /.test(line)).map((line) => line.split(' ')[0]!)

  function expectOthersInstalled(f: Fixture, result: { code: number | null; err: string; out: string }, reason: string): void {
    expect(result.code, result.err).toBe(0)
    expect(count(result.err, skipped(reason))).toBe(1)
    expect(count(result.err, 'opencode: ')).toBe(1)
    expect(added(f)).toEqual(['claude', 'copilot'])
    expect(existsSync(join(f.state, 'claude'))).toBe(true)
    expect(existsSync(join(f.state, 'copilot'))).toBe(true)
    expect(readFileSync(f.copilotFile, 'utf8')).toContain(BEGIN)
    expect(readFileSync(f.claudeFile, 'utf8')).toContain(BEGIN)
    expect(result.err).not.toContain('OpenCode applies')
    expect(result.err).not.toContain('rolled back')
  }

  function symlinkedConfig(f: Fixture): string {
    const real = join(f.home, 'dotfiles', 'opencode.json')
    seed(real, REAL_SHAPE)
    mkdirSync(opencodeDir(f), { recursive: true })
    symlinkSync(real, opencodeFile(f))
    return real
  }

  it('--target all with a symlinked opencode.json installs Claude and Copilot and leaves the link and its file', () => {
    const f = fixture()
    const real = symlinkedConfig(f)

    const result = run(f, ['--apply'])

    expectOthersInstalled(f, result, `${opencodeFile(f)} is a symlink; replace it with the file it points to, then run again`)
    expect(lstatSync(opencodeFile(f)).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe(REAL_SHAPE)
    expect(readdirSync(opencodeDir(f))).toEqual(['opencode.json'])
    expect(readdirSync(dirname(real))).toEqual(['opencode.json'])
  })

  it('the dry run of --target all shows the skip and no OpenCode entry', () => {
    const f = fixture()
    symlinkedConfig(f)
    const before = unlocked(f)

    const result = run(f, [])

    expect(result.code, result.err).toBe(0)
    expect(count(result.err, skipped(`${opencodeFile(f)} is a symlink; replace it with the file it points to, then run again`))).toBe(1)
    expect(result.out).not.toContain('opencode MCP entry')
    expect(result.out).toContain('── claude MCP command ──')
    expect(result.out).toContain('── copilot MCP command ──')
    expect(unlocked(f)).toEqual(before)
  })

  it('--target all skips an older mcp.<name> entry and still installs the others', () => {
    const f = fixture()
    const file = opencodeFile(f)
    const older = `${JSON.stringify({ mcp: { 'agent-inbox': { type: 'local', command: ['node', 'x.js'] } } })}\n`
    seed(file, older)

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toMatch(new RegExp(`^opencode: ${file.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} has agent-inbox in the older mcp\\.<name> layout.*; skipped$`, 'm'))
    expect(added(f)).toEqual(['claude', 'copilot'])
    expect(readFileSync(file, 'utf8')).toBe(older)
  })

  it('--target all skips a relative XDG_CONFIG_HOME and still installs the others', () => {
    const f = fixture()
    installOpencode(f, 'command')
    const g = withEnv(f, { XDG_CONFIG_HOME: 'relative/dir' })

    const result = run(g, ['--apply'])

    expectOthersInstalled(g, result, 'XDG_CONFIG_HOME is not an absolute path, which opencode resolves from its own working directory')
  })

  const agentsCases: Array<[string, (f: Fixture, agents: string) => string]> = [
    ['a dangling AGENTS.md link', (_f, agents) => {
      symlinkSync(join(dirname(agents), 'nowhere', 'AGENTS.md'), agents)
      return `${agents} is a dangling symlink — refusing to replace it`
    }],
    ['an AGENTS.md that is a folder', (_f, agents) => {
      mkdirSync(agents)
      return `${agents} is not a regular file — refusing to guess what OpenCode reads`
    }],
    ['an AGENTS.md hard-linked to the Copilot file', (f, agents) => {
      linkSync(f.copilotFile, agents)
      return `${f.copilotFile} and ${agents} are hard links to one file — replace one with a symlink to the other, then run again`
    }],
    ['an AGENTS.md with unmatched markers', (_f, agents) => {
      writeFileSync(agents, `# OpenCode rules\n${BEGIN}\n`)
      return `unmatched managed markers in ${agents} — refusing to overwrite it`
    }],
  ]
  for (const [name, make] of agentsCases) {
    it(`--target all skips OpenCode for ${name}, and installs Claude and Copilot`, () => {
      const f = fixture()
      installOpencode(f)
      const agents = join(opencodeDir(f), 'AGENTS.md')
      const reason = make(f, agents)
      const shape = lstatSync(agents)
      const text = shape.isFile() ? readFileSync(agents, 'utf8') : null

      const result = run(f, ['--apply'])

      expectOthersInstalled(f, result, reason)
      expect(lstatSync(agents).mode).toBe(shape.mode)
      if (text !== null) expect(readFileSync(agents, 'utf8')).toBe(text)
      expect(existsSync(opencodeFile(f))).toBe(false)
      expect(backups(agents)).toEqual([])
    })
  }

  it.skipIf(process.getuid?.() === 0)('--target all skips an AGENTS.md it cannot read, never showing it', () => {
    const f = fixture()
    installOpencode(f)
    const agents = join(opencodeDir(f), 'AGENTS.md')
    writeFileSync(agents, 'token sk-should-never-print\n')
    chmodSync(agents, 0o000)
    try {
      const result = run(f, ['--apply'])
      expectOthersInstalled(f, result, `${agents} is unreadable — OpenCode would skip it; make it readable or remove it, then run again`)
      expect(result.err).not.toContain('sk-should-never-print')
    } finally {
      chmodSync(agents, 0o600)
    }
    expect(readFileSync(agents, 'utf8')).toBe('token sk-should-never-print\n')
  })

  for (const target of ['claude', 'copilot']) {
    for (const apply of [false, true]) {
      it(`--target ${target} never looks at a dangling AGENTS.md (${apply ? 'apply' : 'dry run'})`, () => {
        const f = fixture()
        installOpencode(f)
        const agents = join(opencodeDir(f), 'AGENTS.md')
        symlinkSync(join(opencodeDir(f), 'nowhere', 'AGENTS.md'), agents)
        symlinkedConfig(f)

        const result = run(f, [...(apply ? ['--apply'] : []), '--target', target])

        expect(result.code, result.err).toBe(0)
        expect(result.err).not.toContain('opencode')
        expect(result.err).not.toContain('AGENTS.md')
        if (apply) expect(added(f)).toEqual([target])
        expect(lstatSync(agents).isSymbolicLink()).toBe(true)
        expect(existsSync(agents)).toBe(false)
      })
    }
  }

  describe('the dry run says what --apply would do with the entry', () => {
    const bridge = `${JSON.stringify({ mcp: { servers: { ...OTHER_SERVERS, 'agent-inbox': bridgeEntry() } } }, null, 2)}\n`

    it('kept: a registered entry without --force', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, bridge)

      const result = run(f, ['--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(result.out).toContain(`── opencode MCP entry kept in ${file}: agent-inbox is already registered (use --force to replace it) ──\n`)
      expect(result.out).not.toContain('── opencode MCP entry merged')
      expect(readFileSync(file, 'utf8')).toBe(bridge)
    })

    it('replaced: a registered entry with --force', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, bridge)

      const result = run(f, ['--force', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      const section = result.out.split(`── opencode MCP entry replaced in ${file} ──\n`)[1]!.split('\n── ')[0]!
      expect(JSON.parse(section)).toEqual({ mcp: { servers: { 'agent-inbox': entryFor(f) } } })
      expect(result.out).not.toContain('── opencode MCP entry merged')
    })

    it('nothing to remove: an uninstall with no entry', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, REAL_SHAPE)

      const result = run(f, ['--uninstall', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(result.out).toContain(`── opencode: no agent-inbox MCP entry in ${file}; nothing to remove ──\n`)
      expect(result.out).not.toContain('removed from')
    })

    it('removed: an uninstall with an entry', () => {
      const f = fixture()
      const file = opencodeFile(f)
      seed(file, bridge)

      const result = run(f, ['--uninstall', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(result.out).toContain(`── opencode MCP entry removed from ${file} ──\n  mcp.servers.agent-inbox\n`)
    })
  })
})

describe('a host CLI that never answers (#691, #640)', () => {
  // The fake host CLIs live in the fixture's fakebin: no test here can reach a real claude, copilot or opencode.
  // Long enough that a healthy fake on a loaded machine never reaches it.
  const LIMIT_MS = '4000'
  const GET_TEXT = '`claude mcp get agent-inbox`'

  function hungFixture(): Fixture {
    const f = fixture()
    f.env.AGENT_INBOX_ROLLBACK_STEP_TIMEOUT_MS = LIMIT_MS
    return f
  }

  // A second apply on the same HOME takes the same lock; it only succeeds once the first run has let go of it.
  function lockIsFree(f: Fixture): boolean {
    const env = { ...f.env }
    delete env.HANG_GET
    delete env.HANG_ADD
    delete env.HANG_REMOVE
    delete env.HANG_GET_AFTER_ADD
    const again = spawnSync('bash', [SCRIPT, '--apply', '--target', 'copilot'], { encoding: 'utf8', env })
    return again.status === 0 && !/another setup is already running/i.test(again.stderr)
  }

  it('decides from the config file when the registration check times out, and says so once', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = hungFixture()
    f.env.HANG_GET = 'claude'

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    const configPath = join(f.home, '.claude.json')
    const line = `install-agents: ${GET_TEXT} did not answer within 4 s; reading ${configPath} instead\n`
    expect(count(result.err, line)).toBe(1)
    expect(result.err).toContain(`install-agents: still waiting for ${GET_TEXT}; it is stopped after 4 s\n`)
    expect(result.err).not.toContain('run-isolated')
    // The file shows no registration, so the apply went on to register.
    expect(readFileSync(f.log, 'utf8')).toContain('claude mcp add')
    expect(result.err).toContain('claude: registered agent-inbox MCP')
    expect(readFileSync(f.claudeFile, 'utf8')).toContain(BEGIN)
    await waitForGone(await pidIn(join(f.state, 'claude.get-pid')))
    expect(workDirs(f)).toEqual([])
    expect(lockIsFree(f)).toBe(true)
  })

  it('keeps a registration its config file shows, with no second add', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, () => {
    const f = hungFixture()
    seedPriorRegistrations(f)
    f.env.HANG_GET = 'claude'

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toContain(`${GET_TEXT} did not answer within 4 s; reading ${join(f.home, '.claude.json')} instead`)
    expect(result.err).toContain('claude: agent-inbox MCP is already registered')
    expect(readFileSync(f.log, 'utf8')).not.toMatch(/mcp (add|remove)/)
  })

  it('stops that host, naming the command, when the config file cannot decide either', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = hungFixture()
    const before = readFileSync(f.claudeFile, 'utf8')
    writeFileSync(f.env.CLAUDE_CONFIG!, '{ not json')
    f.env.HANG_GET = 'claude'

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code).toBe(1)
    expect(result.err).toContain(
      `install-agents: ${GET_TEXT} did not answer within 4 s, and ${join(f.home, '.claude.json')} could not be read to decide instead`)
    expect(result.err).toContain('could not determine whether claude has a user-scoped agent-inbox registration; refusing to change it')
    expect(result.err).toContain('if macOS asked whether to allow claude to open, approve it, then run this again')
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(before)
    expect(readFileSync(f.log, 'utf8')).not.toMatch(/mcp (add|remove)/)
    await waitForGone(await pidIn(join(f.state, 'claude.get-pid')))
    expect(workDirs(f)).toEqual([])
    expect(lockIsFree(f)).toBe(true)
  })

  it('bounds the second Claude Code folder\'s check the same way', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, () => {
    const f = hungFixture()
    const second = join(f.home, '.claude-work')
    mkdirSync(second)
    writeFileSync(join(second, '.claude.json'), '{"mcpServers":{}}\n')
    f.env.HANG_GET = 'claude@cfg'

    const result = run(f, ['--apply', '--target', 'claude-config-dir', '--claude-config-dir', second])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toContain(`did not answer within 4 s; reading ${join(second, '.claude.json')} instead`)
    expect(existsSync(join(f.state, 'claude@cfg'))).toBe(true)
  })

  it('stops a host whose add never returns, rolls back, and frees the lock', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = hungFixture()
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    const copilotBefore = readFileSync(f.copilotFile, 'utf8')
    f.env.HANG_ADD = 'copilot'

    const result = run(f, ['--apply'])

    expect(result.code).toBe(1)
    expect(result.err).toContain(
      'could not register the copilot user-scoped MCP (`copilot mcp add agent-inbox` did not finish within 4 s); instructions were not changed')
    expect(result.err).toContain('if macOS asked whether to allow copilot to open, approve it, then run this again')
    expect(result.err).toContain('claude: rolled back MCP registration from failed install')
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    expect(readFileSync(f.copilotFile, 'utf8')).toBe(copilotBefore)
    await waitForGone(await pidIn(join(f.state, 'copilot.hanging-pid')))
    expect(workDirs(f)).toEqual([])
    expect(lockIsFree(f)).toBe(true)
  })

  it('stops a host whose remove never returns, puts its registration back, and frees the lock', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = hungFixture()
    const prior = seedPriorRegistrations(f)
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    f.env.HANG_REMOVE = 'claude'

    const result = run(f, ['--apply', '--force', '--target', 'claude'])

    expect(result.code).toBe(1)
    expect(result.err).toContain(
      'could not remove the claude user-scoped MCP registration (`claude mcp remove agent-inbox` did not finish within 4 s); instructions were not changed')
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(prior.claude)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    await waitForGone(await pidIn(join(f.state, 'claude.remove-pid')))
    expect(workDirs(f)).toEqual([])
    expect(lockIsFree(f)).toBe(true)
  })

  it('rolls claude back inside Setup\'s 10 s window when a cancel lands during a hung copilot add, at the default limit', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    f.env.HANG_ADD = 'copilot'
    const installer = startInstaller(f, ['--apply'])
    let outcome: Exit | 'still running'
    try {
      await waitFor(join(f.state, 'copilot.hanging'))
      expect(existsSync(join(f.state, 'claude'))).toBe(true)
      // What electron/setup-process.cjs does on a cancel: TERM now, KILL after 10 s.
      process.kill(-installer.child.pid!, 'SIGTERM')
      outcome = await Promise.race([installer.exited, sleep(10_000).then(() => 'still running' as const)])
    } finally {
      stopInstaller(f, installer)
    }

    expect(outcome).toEqual({ code: 143, signal: null })
    expect(installer.stderr()).toMatch(/interrupted by SIGTERM.+restoring/i)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).not.toContain('agent-inbox')
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    await waitForGone(await pidIn(join(f.state, 'copilot.hanging-pid')))
    expect(lockIsFree(f)).toBe(true)
  })

  // #752: Copilot's CLI hangs on every command, so the rollback's own `copilot mcp remove` (and any `mcp get` after it)
  // hangs too. Claude's replaced registration is put back from its snapshot before any host CLI runs, and the whole
  // interrupted rollback ends before Setup's force kill, so cleanup still runs and deletes the snapshot.
  it('restores a replaced claude and ends inside Setup\'s 10 s window when copilot hangs on add, remove and get', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const prior = seedPriorRegistrations(f)
    rmSync(join(f.state, 'copilot'))
    writeFileSync(f.env.COPILOT_CONFIG!, '{"mcpServers":{}}\n')
    const claudeBefore = readFileSync(f.claudeFile, 'utf8')
    f.env.HANG_ADD = 'copilot'
    f.env.HANG_REMOVE = 'copilot'
    f.env.HANG_GET_AFTER_ADD = 'copilot'
    const installer = startInstaller(f, ['--apply', '--force'])
    let outcome: Exit | 'still running'
    let snapshots: string[] = []
    let claudeWhenCopilotRemoves = ''
    try {
      await waitFor(join(f.state, 'copilot.hanging'))
      expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).not.toBe(prior.claude)
      await lateInSecond()
      // What electron/setup-process.cjs does on a cancel: TERM to the group now, KILL to the group after 10 s.
      const cancelledAt = Date.now()
      process.kill(-installer.child.pid!, 'SIGTERM')
      // Claude is back before the rollback asks copilot for anything.
      await waitFor(join(f.state, 'copilot.remove-pid'))
      claudeWhenCopilotRemoves = readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')
      outcome = await Promise.race([installer.exited, sleep(10_000 - (Date.now() - cancelledAt)).then(() => 'still running' as const)])
      if (outcome === 'still running') process.kill(-installer.child.pid!, 'SIGKILL')
      snapshots = workDirs(f).flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith('.mcp-config')))
    } finally {
      stopInstaller(f, installer)
    }

    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(prior.claude)
    expect(snapshots).toEqual([])
    expect(outcome).toEqual({ code: 143, signal: null })
    expect(claudeWhenCopilotRemoves).toBe(prior.claude)
    expect(installer.stderr()).toMatch(/interrupted by SIGTERM.+restoring/i)
    expect(installer.stderr()).toContain('claude: restored exact MCP configuration')
    // Copilot's hung add wrote nothing, and its config file says so: nothing is left to roll back or to keep.
    expect(installer.stderr()).not.toContain('could not roll back copilot')
    expect(installer.stderr()).not.toContain('could not be read to decide')
    expect(workDirs(f)).toEqual([])
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
    await waitForGone(await pidIn(join(f.state, 'copilot.hanging-pid')))
    await waitForGone(await pidIn(join(f.state, 'copilot.remove-pid')))
    expect(lockIsFree(f)).toBe(true)
  })

  it('gives a hung remove in an interrupted rollback 2 s, then lets the config file decide without asking the CLI again', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    f.env.MUTATE_THEN_HANG_ADD = 'copilot'
    f.env.HANG_REMOVE = 'copilot'
    const installer = startInstaller(f, ['--apply', '--target', 'copilot'])
    let outcome: Exit | 'still running'
    try {
      await waitFor(join(f.state, 'copilot.mutated'))
      process.kill(-installer.child.pid!, 'SIGTERM')
      outcome = await Promise.race([installer.exited, sleep(10_000).then(() => 'still running' as const)])
    } finally {
      stopInstaller(f, installer)
    }

    expect(outcome).toEqual({ code: 143, signal: null })
    expect(installer.stderr()).toContain(
      'install-agents: warning: could not roll back copilot MCP registration: its mcp remove did not finish in the time an interrupted rollback allows')
    const calls = readFileSync(f.log, 'utf8').trim().split('\n')
    expect(calls.at(-1)).toBe('copilot mcp remove agent-inbox')
    await waitForGone(await pidIn(join(f.state, 'copilot.remove-pid')))
  })

  // A cancel while Setup adds hosts whose CLIs are healthy but slow (about 1 s a command, as the real ones are): the
  // interrupted rollback still has the time to remove every one of them before Setup's force kill.
  it('removes every newly added host after a cancel when each host CLI takes a second per command', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, async () => {
    const f = fixture()
    const second = secondFolder(f)
    f.env.SLOW_CLI = '1'
    const installer = startInstaller(f, ['--apply', '--claude-config-dir', second.dir])
    let outcome: Exit | 'still running'
    try {
      await waitFor(join(f.state, 'claude@cfg.added'), 30_000)
      await lateInSecond()
      const cancelledAt = Date.now()
      process.kill(-installer.child.pid!, 'SIGTERM')
      outcome = await Promise.race([installer.exited, sleep(10_000 - (Date.now() - cancelledAt)).then(() => 'still running' as const)])
    } finally {
      stopInstaller(f, installer)
    }

    expect(outcome, installer.stderr()).toEqual({ code: 143, signal: null })
    for (const host of ['claude', 'copilot', 'claude-config-dir']) {
      expect(installer.stderr()).toContain(`${host}: rolled back MCP registration from failed install`)
    }
    expect(installer.stderr()).not.toContain('could not roll back')
    expect(JSON.parse(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).mcpServers['agent-inbox']).toBeUndefined()
    expect(JSON.parse(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).mcpServers['agent-inbox']).toBeUndefined()
    expect(secondConfig(second).mcpServers['agent-inbox']).toBeUndefined()
    expect(workDirs(f)).toEqual([])
  })

  it('puts a config back that a hung add wrote before it hung, once the limit passes', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, () => {
    const f = hungFixture()
    const before = readFileSync(f.env.COPILOT_CONFIG!, 'utf8')
    f.env.MUTATE_THEN_HANG_ADD = 'copilot'

    const result = run(f, ['--apply', '--target', 'copilot'])

    expect(result.code).toBe(1)
    expect(result.err).toContain('`copilot mcp add agent-inbox` did not finish within 4 s')
    expect(readFileSync(f.env.COPILOT_CONFIG!, 'utf8')).toBe(before)
    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
    expect(workDirs(f)).toEqual([])
  })

  it('puts a registration back that a hung forced remove rewrote before it hung, once the limit passes', { timeout: SIGNAL_ROLLBACK_TIMEOUT_MS }, () => {
    const f = hungFixture()
    const prior = seedPriorRegistrations(f)
    f.env.MUTATE_THEN_HANG_REMOVE = 'claude'

    const result = run(f, ['--apply', '--force', '--target', 'claude'])

    expect(result.code).toBe(1)
    expect(result.err).toContain('`claude mcp remove agent-inbox` did not finish within 4 s')
    expect(readFileSync(f.env.CLAUDE_CONFIG!, 'utf8')).toBe(prior.claude)
    expect(existsSync(join(f.state, 'claude'))).toBe(true)
    expect(workDirs(f)).toEqual([])
  })

  it('needs no Node binary for an uninstall that runs no host CLI, and names the need when one would run', () => {
    const f = fixture()
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(0)
    delete f.env.AGENT_INBOX_NODE
    const gone = join(f.fakebin, 'copilot')
    const kept = readFileSync(gone)
    rmSync(gone)

    const without = run(f, ['--apply', '--uninstall', '--target', 'copilot'])
    expect(without.code, without.err).toBe(0)
    expect(without.err).toMatch(/CLI is unavailable/i)

    writeFileSync(gone, kept, { mode: 0o755 })
    expect(run(f, ['--apply', '--target', 'copilot']).code).toBe(1)
    const needs = run(f, ['--apply', '--uninstall', '--target', 'copilot'])
    expect(needs.code).toBe(1)
    expect(needs.err).toContain('no Node binary found')
    expect(needs.err).toContain('`copilot mcp get agent-inbox`')
  })

  it('prints nothing extra when every host answers at once', () => {
    const f = fixture()

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).not.toMatch(/still waiting|did not answer|did not finish|run-isolated/)
  })

  it('still shows the host\'s own error when an add fails', () => {
    const f = fixture()
    writeFileSync(join(f.fakebin, 'claude'), '#!/bin/sh\n[ "$2" = add ] && echo "claude says no" >&2 && exit 9\nexit 1\n')
    chmodSync(join(f.fakebin, 'claude'), 0o755)

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code).toBe(1)
    expect(result.err).toContain('claude says no')
    expect(result.err).toContain('could not register the claude user-scoped MCP; instructions were not changed')
  })
})

// ── #718: OpenCode's rules in a file of its own ──────────────────────────────
// Without a global AGENTS.md, OpenCode's block goes into a file the installer owns beside its config,
// named in the `instructions` list of its opencode.json, and never into ~/.claude/CLAUDE.md: Claude
// Code then reads the rules once. OpenCode still reads CLAUDE.md through its own fallback, so no
// AGENTS.md is ever created. With an AGENTS.md, the block goes there and no entry is listed.
describe('OpenCode\'s rules in a file of its own (#718)', () => {
  const rulesFile = (f: Fixture): string => join(opencodeDir(f), 'agent-inbox-instructions.md')
  const instructionsOf = (f: Fixture, name = 'opencode.json'): unknown => (readJson(opencodeFile(f, name)) as { instructions?: unknown }).instructions
  // a CLAUDE.md as an installer before #718 left it: one block for Claude Code and OpenCode
  const legacyClaude = (f: Fixture, head = '# Claude personal rules\n\nKeep this.\n'): string => {
    const text = `${head}\n${expectedBlock(['claude', 'opencode'])}\n`
    writeFileSync(f.claudeFile, text)
    return text
  }
  function loggingNode(f: Fixture, hook: string): void {
    const path = join(f.home, 'logging-node')
    writeFileSync(path, `#!/bin/sh
case "$1" in *opencode-config.mjs) ${hook} ;; esac
exec "${process.execPath}" "$@"
`)
    chmodSync(path, 0o755)
    f.env.AGENT_INBOX_NODE = path
  }

  for (const how of ['folder', 'command'] as const) {
    it(`writes OpenCode's block to its own file and lists it, leaving CLAUDE.md to Claude Code (${how})`, () => {
      const f = fixture()
      installOpencode(f, how)

      const result = run(f, ['--apply'])

      expect(result.code, result.err).toBe(0)
      expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude']))
      expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedOwnBlock()}\n`)
      expect(result.err).toContain(`opencode: OpenCode reads the reporting snippet from Claude Code's block in ~/.claude/CLAUDE.md; ${rulesFile(f)} carries the OpenCode appendix only\n`)
      expect(statSync(rulesFile(f)).mode & 0o077).toBe(0)
      expect(readJson(opencodeFile(f))).toEqual({ $schema: OPENCODE_SCHEMA, mcp: { servers: { 'agent-inbox': entryFor(f) } }, instructions: [rulesFile(f)] })
      expect(existsSync(join(opencodeDir(f), 'AGENTS.md'))).toBe(false)
      expect(readdirSync(opencodeDir(f)).filter((name) => name.includes('.bak.'))).toEqual([])
      expect(result.err).toContain(`opencode: listed ${rulesFile(f)} in the instructions of ${opencodeFile(f)}\n`)

      // a second run changes nothing
      const files = [f.claudeFile, rulesFile(f), opencodeFile(f)].map((path) => readFileSync(path, 'utf8'))
      const again = run(f, ['--apply'])
      expect(again.code, again.err).toBe(0)
      expect([f.claudeFile, rulesFile(f), opencodeFile(f)].map((path) => readFileSync(path, 'utf8'))).toEqual(files)
      expect(again.err).not.toContain('listed')
    })
  }

  it('--target opencode leaves CLAUDE.md alone, and a CLAUDE.md that imports the snippet keeps only the citation', () => {
    const f = fixture()
    installOpencode(f)
    const before = readFileSync(f.claudeFile, 'utf8')

    const result = run(f, ['--apply', '--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    expect(readFileSync(f.claudeFile, 'utf8')).toBe(before)
    expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedBlock(['opencode'])}\n`)

    writeFileSync(f.claudeFile, `# Claude personal rules\n\n${IMPORT_LINE}\n`)
    const claude = run(f, ['--apply', '--target', 'claude'])
    expect(claude.code, claude.err).toBe(0)
    const block = managedBlock(readFileSync(f.claudeFile, 'utf8'))
    expect(block).toContain('Not inlined here')
    expect(block).not.toContain(SNIPPET_HEADING)
    expect(block).not.toContain(WAKE_HEADING.opencode)
    expect(claude.err).not.toContain('but OpenCode also reads it')
  })

  it('the dry run shows the file and the entry, and writes nothing', () => {
    const f = fixture()
    installOpencode(f)
    const before = unlocked(f)

    const result = run(f, ['--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    expect(result.out).toContain(`── opencode instructions entry added to ${opencodeFile(f)} ──\n  ${rulesFile(f)}\n`)
    expect(result.out).toContain(`── ${rulesFile(f)} ──\n${expectedBlock(['opencode'])}\n`)
    expect(unlocked(f)).toEqual(before)
  })

  it('keeps the person\'s own instructions, keys and comments, and uninstall gives the exact bytes back', () => {
    const f = fixture()
    const file = opencodeFile(f, 'opencode.jsonc')
    const text = COMMENTED.replace('"model": "provider/model", // keep', '"instructions": ["CONTRIBUTING.md", /* mine */ "~/rules/*.md"],\n  "model": "provider/model", // keep')
    seed(file, text)

    const applied = run(f, ['--apply', '--target', 'opencode'])

    expect(applied.code, applied.err).toBe(0)
    const after = readFileSync(file, 'utf8')
    for (const comment of ['// my opencode config', '// about mcp', '/* mine */', '// keep']) expect(after, comment).toContain(comment)
    expect(after).toContain(`"instructions": ["CONTRIBUTING.md", /* mine */ "~/rules/*.md", ${JSON.stringify(rulesFile(f))}],`)
    expect(run(f, ['--apply', '--force', '--target', 'opencode']).code).toBe(0)
    expect(count(readFileSync(file, 'utf8'), rulesFile(f))).toBe(1)

    const removed = run(f, ['--apply', '--uninstall', '--target', 'opencode'])

    expect(removed.code, removed.err).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(existsSync(rulesFile(f))).toBe(false)
    expect(removed.err).toContain(`opencode: removed ${rulesFile(f)} from the instructions of ${file}\n`)
  })

  it('lists the file beside an entry it keeps (already registered, no --force)', () => {
    const f = fixture()
    const file = opencodeFile(f)
    const bridge = `${JSON.stringify({ mcp: { servers: { 'agent-inbox': bridgeEntry() } } }, null, 2)}\n`
    seed(file, bridge)

    const result = run(f, ['--apply', '--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toContain('opencode: agent-inbox MCP is already registered (use --force to replace it)\n')
    expect(readJson(file)).toEqual({ mcp: { servers: { 'agent-inbox': bridgeEntry() } }, instructions: [rulesFile(f)] })
    expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedBlock(['opencode'])}\n`)
  })

  describe('moving an install from before #718', () => {
    function legacy(f: Fixture): string {
      installOpencode(f)
      seed(opencodeFile(f), `${JSON.stringify({ mcp: { servers: { 'agent-inbox': entryFor(f) } } }, null, 2)}\n`)
      return legacyClaude(f)
    }

    for (const target of ['opencode', 'all'] as const) {
      it(`--target ${target} takes OpenCode's part out of CLAUDE.md and moves it to its own file`, () => {
        const f = fixture()
        legacy(f)

        const result = run(f, ['--apply', '--target', target])

        expect(result.code, result.err).toBe(0)
        const text = readFileSync(f.claudeFile, 'utf8')
        expect(text.startsWith('# Claude personal rules\n\nKeep this.\n')).toBe(true)
        expect(managedBlock(text)).toBe(expectedBlock(['claude']))
        expect(count(text, BEGIN)).toBe(1)
        expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedOwnBlock()}\n`)
        expect(instructionsOf(f)).toEqual([rulesFile(f)])
        expect(readJson(opencodeFile(f)).mcp!.servers).toEqual({ 'agent-inbox': entryFor(f) })
        expect(existsSync(join(opencodeDir(f), 'AGENTS.md'))).toBe(false)
        if (target === 'opencode') expect(existsSync(f.log)).toBe(false)
      })
    }

    it('cites the import again in a CLAUDE.md that imports the snippet', () => {
      const f = fixture()
      installOpencode(f)
      legacyClaude(f, `# Claude personal rules\n\n${IMPORT_LINE}\n`)

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      const block = managedBlock(readFileSync(f.claudeFile, 'utf8'))
      expect(block).toContain('Not inlined here')
      expect(block).not.toContain(SNIPPET_HEADING)
      expect(block).toContain(WAKE_HEADING.claude)
      expect(block).not.toContain(WAKE_HEADING.opencode)
    })

    // Setup's PATH may not find a `claude` from nvm, fnm or volta, or one only in the desktop app
    for (const layout of ['plain', 'import'] as const) {
      it(`keeps Claude Code's part of CLAUDE.md when no claude is on PATH (${layout})`, () => {
        const f = fixture()
        installOpencode(f)
        seed(opencodeFile(f), `${JSON.stringify({ mcp: { servers: { 'agent-inbox': entryFor(f) } } }, null, 2)}\n`)
        legacyClaude(f, layout === 'import' ? `# Claude personal rules\n\n${IMPORT_LINE}\n` : undefined)
        rmSync(join(f.fakebin, 'claude'))

        const result = run(f, ['--apply', '--target', 'opencode'])

        expect(result.code, result.err).toBe(0)
        const block = managedBlock(readFileSync(f.claudeFile, 'utf8'))
        if (layout === 'plain') {
          expect(block).toBe(expectedBlock(['claude']))
          expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedOwnBlock()}\n`)
        } else {
          expect(block).toContain('Not inlined here')
          expect(block).toContain(WAKE_HEADING.claude)
          expect(block).not.toContain(WAKE_HEADING.opencode)
          expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedBlock(['opencode'])}\n`)
        }
      })
    }

    it('--target claude keeps OpenCode\'s part in CLAUDE.md until OpenCode has moved', () => {
      const f = fixture()
      const text = legacy(f)

      const claude = run(f, ['--apply', '--target', 'claude'])

      expect(claude.code, claude.err).toBe(0)
      expect(readFileSync(f.claudeFile, 'utf8')).toBe(text)
      expect(existsSync(rulesFile(f))).toBe(false)
      expect(instructionsOf(f)).toBeUndefined()
    })

    it('--target all keeps OpenCode\'s part in CLAUDE.md when it skips OpenCode', () => {
      const f = fixture()
      installOpencode(f)
      const real = join(f.home, 'dotfiles', 'opencode.json')
      seed(real, '{}\n')
      symlinkSync(real, opencodeFile(f))
      legacyClaude(f)

      const result = run(f, ['--apply'])

      expect(result.code, result.err).toBe(0)
      expect(result.err).toContain('is a symlink; replace it with the file it points to, then run again; skipped\n')
      expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude', 'opencode']))
      expect(existsSync(rulesFile(f))).toBe(false)
    })

    it('--uninstall --target opencode takes its part out of CLAUDE.md and keeps Claude Code\'s', () => {
      const f = fixture()
      legacy(f)

      const result = run(f, ['--apply', '--uninstall', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude']))
      expect(readJson(opencodeFile(f)).mcp).toBeUndefined()
      expect(existsSync(rulesFile(f))).toBe(false)
    })

    it('a refusal at the opencode step puts CLAUDE.md back and leaves no file of its own', () => {
      const f = fixture()
      const text = legacy(f)
      const config = readFileSync(opencodeFile(f), 'utf8')
      loggingNode(f, 'if [ "$2" = instructions ] || [ "$2" = set ]; then echo "refused by the test" >&2; exit 1; fi')

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code).toBe(1)
      expect(result.err).toContain('refused by the test')
      expect(readFileSync(f.claudeFile, 'utf8')).toBe(text)
      expect(existsSync(rulesFile(f))).toBe(false)
      expect(readFileSync(opencodeFile(f), 'utf8')).toBe(config)
    })
  })

  describe('uninstall', () => {
    it('removes its own entry and its file, and nothing of the person\'s', () => {
      const f = fixture()
      seed(opencodeFile(f), `${JSON.stringify({ instructions: ['CONTRIBUTING.md'], model: 'a' }, null, 2)}\n`)
      expect(run(f, ['--apply']).code).toBe(0)
      expect(instructionsOf(f)).toEqual(['CONTRIBUTING.md', rulesFile(f)])

      const result = run(f, ['--apply', '--uninstall'])

      expect(result.code, result.err).toBe(0)
      expect(readJson(opencodeFile(f))).toEqual({ instructions: ['CONTRIBUTING.md'], model: 'a' })
      expect(existsSync(rulesFile(f))).toBe(false)
      expect(readFileSync(f.claudeFile, 'utf8')).not.toContain(BEGIN)
      expect(readdirSync(opencodeDir(f)).filter((name) => name.startsWith('agent-inbox'))).toEqual([])
    })

    it('drops an entry whose file is already gone, and a file whose entry is', () => {
      const f = fixture()
      installOpencode(f)
      expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
      rmSync(rulesFile(f))

      expect(run(f, ['--apply', '--uninstall', '--target', 'opencode']).code).toBe(0)
      expect(instructionsOf(f)).toBeUndefined()

      expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
      writeFileSync(opencodeFile(f), `${JSON.stringify({ $schema: OPENCODE_SCHEMA }, null, 2)}\n`)
      expect(run(f, ['--apply', '--uninstall', '--target', 'opencode']).code).toBe(0)
      expect(existsSync(rulesFile(f))).toBe(false)
    })

    it('a refusal at the opencode step puts its file back', () => {
      const f = fixture()
      installOpencode(f)
      expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
      const rules = readFileSync(rulesFile(f), 'utf8')
      const config = readFileSync(opencodeFile(f), 'utf8')
      loggingNode(f, 'if [ "$2" = remove ]; then echo "refused by the test" >&2; exit 1; fi')

      const result = run(f, ['--apply', '--uninstall', '--target', 'opencode'])

      expect(result.code).toBe(1)
      expect(readFileSync(rulesFile(f), 'utf8')).toBe(rules)
      expect(readFileSync(opencodeFile(f), 'utf8')).toBe(config)
    })
  })

  describe('with a global AGENTS.md', () => {
    it('writes the block there as before, and lists no file', () => {
      const f = fixture()
      installOpencode(f)
      const agents = join(opencodeDir(f), 'AGENTS.md')
      writeFileSync(agents, '# OpenCode personal rules\n')

      const result = run(f, ['--apply'])

      expect(result.code, result.err).toBe(0)
      expect(managedBlock(readFileSync(agents, 'utf8'))).toBe(expectedBlock(['opencode']))
      expect(managedBlock(readFileSync(f.claudeFile, 'utf8'))).toBe(expectedBlock(['claude']))
      expect(existsSync(rulesFile(f))).toBe(false)
      expect(instructionsOf(f)).toBeUndefined()
    })

    it('takes back a file and an entry listed before the AGENTS.md was made, so OpenCode reads the rules once', () => {
      const f = fixture()
      installOpencode(f)
      expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
      const agents = join(opencodeDir(f), 'AGENTS.md')
      writeFileSync(agents, '# OpenCode personal rules\n')

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      expect(managedBlock(readFileSync(agents, 'utf8'))).toBe(expectedBlock(['opencode']))
      expect(existsSync(rulesFile(f))).toBe(false)
      expect(instructionsOf(f)).toBeUndefined()
      expect(readJson(opencodeFile(f)).mcp!.servers).toEqual({ 'agent-inbox': entryFor(f) })
    })
  })

  // What each host loads: Claude Code its CLAUDE.md, plus the snippet once more through an import; OpenCode
  // its AGENTS.md or, without one, ~/.claude/CLAUDE.md through its fallback, plus its file of its own.
  describe('each host reads the snippet once (review of #718)', () => {
    function reads(f: Fixture): { claude: number; opencode: number } {
      const text = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')
      const claude = text(f.claudeFile)
      const agents = join(opencodeDir(f), 'AGENTS.md')
      const fallback = existsSync(agents) ? text(agents) : claude
      return {
        claude: count(claude, SNIPPET_HEADING) + (claude.split('\n').includes(IMPORT_LINE) ? 1 : 0),
        opencode: count(fallback + text(rulesFile(f)), SNIPPET_HEADING),
      }
    }
    const personal = (layout: 'plain' | 'import'): string =>
      layout === 'import' ? `# Claude personal rules\n\n${IMPORT_LINE}\n` : '# Claude personal rules\n'

    for (const layout of ['plain', 'import'] as const) {
      it(`a fresh install, each host again on its own, and Claude Code's uninstall and install (${layout})`, () => {
        const f = fixture()
        installOpencode(f)
        writeFileSync(f.claudeFile, personal(layout))

        const result = run(f, ['--apply'])

        expect(result.code, result.err).toBe(0)
        expect(reads(f)).toEqual({ claude: 1, opencode: 1 })
        for (const target of ['opencode', 'claude', 'all']) {
          const again = run(f, ['--apply', '--target', target])
          expect(again.code, again.err).toBe(0)
          expect(reads(f), target).toEqual({ claude: 1, opencode: 1 })
        }

        const removed = run(f, ['--apply', '--uninstall', '--target', 'claude'])
        expect(removed.code, removed.err).toBe(0)
        expect(readFileSync(f.claudeFile, 'utf8')).not.toContain(BEGIN)
        expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedBlock(['opencode'])}\n`)
        expect(reads(f).opencode).toBe(1)

        const back = run(f, ['--apply', '--target', 'claude'])
        expect(back.code, back.err).toBe(0)
        expect(reads(f)).toEqual({ claude: 1, opencode: 1 })
      })

      it(`OpenCode alone first, then Claude Code (${layout})`, () => {
        const f = fixture()
        installOpencode(f)
        writeFileSync(f.claudeFile, personal(layout))

        expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
        expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${expectedBlock(['opencode'])}\n`)
        const dry = run(f, ['--target', 'claude'])
        expect(dry.code, dry.err).toBe(0)
        if (layout === 'plain') expect(dry.out).toContain(`── ${rulesFile(f)} ──\n${expectedOwnBlock()}\n`)
        const claude = run(f, ['--apply', '--target', 'claude'])

        expect(claude.code, claude.err).toBe(0)
        expect(reads(f)).toEqual({ claude: 1, opencode: 1 })
        expect(readFileSync(rulesFile(f), 'utf8')).toBe(`${layout === 'plain' ? expectedOwnBlock() : expectedBlock(['opencode'])}\n`)
      })
    }

    it('keeps the snippet in OpenCode\'s file when OpenCode is set to skip CLAUDE.md', () => {
      for (const flag of ['OPENCODE_DISABLE_CLAUDE_CODE', 'OPENCODE_DISABLE_CLAUDE_CODE_PROMPT']) {
        const f = withEnv(fixture(), { [flag]: 'true' })
        installOpencode(f)

        const result = run(f, ['--apply'])

        expect(result.code, result.err).toBe(0)
        expect(readFileSync(rulesFile(f), 'utf8'), flag).toBe(`${expectedBlock(['opencode'])}\n`)
        expect(managedBlock(readFileSync(f.claudeFile, 'utf8')), flag).toBe(expectedBlock(['claude']))
      }
    })

    it('a Claude Code run that fails after its files are written puts OpenCode\'s file back too', () => {
      const f = fixture()
      installOpencode(f)
      expect(run(f, ['--apply', '--target', 'opencode']).code).toBe(0)
      const claudeBefore = readFileSync(f.claudeFile, 'utf8')
      const rules = readFileSync(rulesFile(f), 'utf8')
      // the meshctl shim is written after the instruction files, and ~/.agent-inbox/bin is a file
      writeFileSync(join(f.home, 'meshctl.js'), '\n')
      mkdirSync(join(f.home, '.agent-inbox'), { recursive: true })
      writeFileSync(join(f.home, '.agent-inbox', 'bin'), 'not a folder\n')

      const result = run(f, ['--apply', '--target', 'claude'])

      expect(result.code).toBe(1)
      expect(result.err).toContain('could not update')
      expect(readFileSync(f.claudeFile, 'utf8')).toBe(claudeBefore)
      expect(readFileSync(rulesFile(f), 'utf8')).toBe(rules)
    })

    it('an install from before #718 that has an AGENTS.md now: an OpenCode run takes its part out of CLAUDE.md', () => {
      const f = fixture()
      installOpencode(f)
      seed(opencodeFile(f), `${JSON.stringify({ mcp: { servers: { 'agent-inbox': entryFor(f) } } }, null, 2)}\n`)
      legacyClaude(f, `# Claude personal rules\n\n${IMPORT_LINE}\n`)
      const agents = join(opencodeDir(f), 'AGENTS.md')
      writeFileSync(agents, '# OpenCode personal rules\n')

      const result = run(f, ['--apply', '--target', 'opencode'])

      expect(result.code, result.err).toBe(0)
      const block = managedBlock(readFileSync(f.claudeFile, 'utf8'))
      expect(block).toContain('Not inlined here')
      expect(block).toContain(WAKE_HEADING.claude)
      expect(block).not.toContain(WAKE_HEADING.opencode)
      expect(managedBlock(readFileSync(agents, 'utf8'))).toBe(expectedBlock(['opencode']))
      expect(reads(f)).toEqual({ claude: 1, opencode: 1 })
      expect(instructionsOf(f)).toBeUndefined()
    })

    it('decides AGENTS.md or its own file once: an AGENTS.md made during the run is never touched', () => {
      const f = fixture()
      installOpencode(f)
      expect(run(f, ['--apply']).code).toBe(0)
      const agents = join(opencodeDir(f), 'AGENTS.md')
      // made by another process while the run is under way: here, while the claude step runs
      const claude = join(f.fakebin, 'claude')
      const real = join(f.home, 'real-bin', 'claude')
      mkdirSync(dirname(real))
      renameSync(claude, real)
      writeFileSync(claude, `#!/bin/sh\n[ -e "${agents}" ] || printf '# made meanwhile\\n' > "${agents}"\nexec "${real}" "$@"\n`)
      chmodSync(claude, 0o755)

      const result = run(f, ['--apply', '--uninstall'])

      expect(result.code, result.err).toBe(0)
      expect(readFileSync(agents, 'utf8')).toBe('# made meanwhile\n')
      expect(readdirSync(opencodeDir(f)).filter((name) => name.startsWith('AGENTS.md.'))).toEqual([])
      expect(existsSync(rulesFile(f))).toBe(false)
      expect(instructionsOf(f)).toBeUndefined()
    })
  })

  it('refuses a config folder whose path OpenCode would read as a pattern or a variable, writing nothing', () => {
    const f = fixture()
    installOpencode(f, 'command')
    const dir = join(f.home, 'opencode[1]')
    const before = unlocked(f)

    const result = run(withEnv(f, { OPENCODE_CONFIG_DIR: dir }), ['--apply', '--target', 'opencode'])

    expect(result.code).toBe(1)
    expect(result.err).toBe(`install-agents: opencode: ${join(dir, 'agent-inbox-instructions.md')} has a character OpenCode reads as a pattern or a variable (*, ?, [, ], { or }); set OPENCODE_CONFIG_DIR or XDG_CONFIG_HOME to a folder without one, then run again\n`)
    expect(unlocked(f)).toEqual(before)
  })
})

// ── the agent-inbox skill (#638) ─────────────────────────────────────────────

const SKILL_SOURCE = join(REPO, 'docs', 'skills', 'agent-inbox')
const SKILL_MANAGED_LINE = "<!-- Managed by Agent Inbox's installer (install-agents); local edits are replaced. -->"
const SKILL_WRITE_TAIL = '(SKILL.md and 3 references) ──'
const SKILL_REFUSAL_TAIL = 'is in the way of the agent-inbox skill: it is a link, a file, or a folder Agent Inbox did not write. Move it aside, then run this again.'

type SkillHost = Host | 'claude-config-dir'

function skillDir(f: Fixture, host: SkillHost): string {
  switch (host) {
    case 'claude': return join(f.home, '.claude', 'skills', 'agent-inbox')
    case 'copilot': return join(f.home, '.copilot', 'skills', 'agent-inbox')
    case 'opencode': return join(opencodeDir(f), 'skills', 'agent-inbox')
    case 'claude-config-dir': return join(f.home, '.claude-work', 'skills', 'agent-inbox')
  }
}

function copySkill(to: string): void {
  mkdirSync(join(to, 'references'), { recursive: true })
  for (const file of ['SKILL.md', 'references/claude-code.md', 'references/copilot-cli.md', 'references/opencode.md']) {
    writeFileSync(join(to, file), readFileSync(join(SKILL_SOURCE, file)))
  }
}

function seedSkill(path: string, kind: 'current' | 'stale' | 'foreign' | 'link' | 'file'): void {
  mkdirSync(dirname(path), { recursive: true })
  if (kind === 'file') {
    writeFileSync(path, 'not a folder\n')
  } else if (kind === 'link') {
    const elsewhere = join(dirname(path), '..', '..', 'elsewhere', 'agent-inbox')
    copySkill(elsewhere)
    symlinkSync(elsewhere, path)
  } else {
    copySkill(path)
    const skill = join(path, 'SKILL.md')
    if (kind === 'stale') writeFileSync(skill, `${readFileSync(skill, 'utf8')}\nlocal edit\n`)
    if (kind === 'foreign') writeFileSync(skill, readFileSync(skill, 'utf8').split('\n').filter((line) => line !== SKILL_MANAGED_LINE).join('\n'))
  }
}

// The installer's own lines about a skill folder, not the instruction text it prints that says "skill"
function isSkillLine(line: string): boolean {
  return line.startsWith('── would ') && line.includes(' skill ')
}

function writeLine(path: string): string {
  return `── would write skill ${path} ${SKILL_WRITE_TAIL}`
}

describe('the agent-inbox skill (#638)', () => {
  it('never takes a host folder from the test runner’s environment', () => {
    const outside = { COPILOT_HOME: '/outside/copilot', OPENCODE_CONFIG_DIR: '/outside/opencode', CLAUDE_CONFIG_DIR: '/outside/claude', XDG_CONFIG_HOME: '/outside/xdg' }
    const before = Object.fromEntries(Object.keys(outside).map((name) => [name, process.env[name]]))
    Object.assign(process.env, outside)
    try {
      const f = fixture()
      const h = hooksHome()
      for (const env of [f.env, h.env]) {
        for (const name of ['COPILOT_HOME', 'OPENCODE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) expect(env[name], name).toBeUndefined()
      }
      expect(f.env.XDG_CONFIG_HOME!.startsWith(f.home)).toBe(true)
      expect(h.env.XDG_CONFIG_HOME).toBeUndefined()
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })

  it('the dry run names each skill folder it would write, and writes none', () => {
    const f = fixture()
    const before = tree(f.home)

    const result = run(f)

    expect(result.code, result.err).toBe(0)
    const lines = result.out.split('\n').filter(isSkillLine)
    expect(lines).toEqual([writeLine(skillDir(f, 'claude')), writeLine(skillDir(f, 'copilot'))])
    expect(existsSync(skillDir(f, 'claude'))).toBe(false)
    expect(existsSync(skillDir(f, 'copilot'))).toBe(false)
    expect(tree(f.home)).toEqual(before)
  })

  it('prints the skill lines after every instruction file and before the meshctl lines', () => {
    const f = fixture()
    writeFileSync(join(f.home, 'meshctl.js'), '\n')
    const result = run(f)
    const at = (needle: string) => result.out.indexOf(needle)
    const shim = at(`── ${join(f.home, '.agent-inbox', 'bin', 'meshctl')} (0755) ──`)
    expect(shim).toBeGreaterThan(0)
    expect(at(writeLine(skillDir(f, 'claude')))).toBeGreaterThan(at(`── ${f.copilotFile} ──`))
    expect(at(writeLine(skillDir(f, 'copilot')))).toBeLessThan(shim)
  })

  it('the dry run says replace for a stale folder and nothing for a current one', () => {
    const f = fixture()
    seedSkill(skillDir(f, 'claude'), 'stale')
    seedSkill(skillDir(f, 'copilot'), 'current')
    const before = tree(f.home)

    const result = run(f)

    expect(result.code, result.err).toBe(0)
    expect(result.out.split('\n').filter(isSkillLine)).toEqual([
      `── would replace skill ${skillDir(f, 'claude')} ${SKILL_WRITE_TAIL}`,
    ])
    expect(tree(f.home)).toEqual(before)
  })

  it('the dry run of an uninstall names the folders it would remove', () => {
    const f = fixture()
    seedSkill(skillDir(f, 'claude'), 'current')
    seedSkill(skillDir(f, 'copilot'), 'stale')
    const before = tree(f.home)

    const result = run(f, ['--uninstall'])

    expect(result.code, result.err).toBe(0)
    expect(result.out.split('\n').filter(isSkillLine)).toEqual([
      `── would remove skill ${skillDir(f, 'claude')} ──`,
      `── would remove skill ${skillDir(f, 'copilot')} ──`,
    ])
    expect(tree(f.home)).toEqual(before)
  })

  it('says nothing about an uninstall when no skill folder exists', () => {
    const f = fixture()
    const result = run(f, ['--uninstall'])
    expect(result.code, result.err).toBe(0)
    expect(result.out).not.toContain('skill')
    expect(result.err).not.toContain('skill')
  })

  for (const kind of ['foreign', 'link', 'file'] as const) {
    it(`refuses a ${kind} in the skill path, in the dry run and with --apply and --force, changing nothing`, () => {
      const f = fixture()
      seedSkill(skillDir(f, 'copilot'), kind)
      const before = unlocked(f)
      const instructions = [f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))

      for (const args of [[], ['--apply'], ['--apply', '--force']]) {
        const result = run(f, args)

        expect(result.code, args.join(' ')).toBe(1)
        expect(result.err).toContain(`install-agents: ${skillDir(f, 'copilot')} ${SKILL_REFUSAL_TAIL}\n`)
        expect(result.out).toBe('')
        expect([f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))).toEqual(instructions)
        expect(existsSync(f.log)).toBe(false)
        expect(workDirs(f)).toEqual([])
        expect(unlocked(f)).toEqual(before)
      }
    })
  }

  it('an uninstall leaves a foreign folder in place and says so', () => {
    const f = fixture()
    seedSkill(skillDir(f, 'claude'), 'foreign')
    seedSkill(skillDir(f, 'copilot'), 'current')

    for (const args of [['--uninstall'], ['--apply', '--uninstall']]) {
      const result = run(f, args)

      expect(result.code, result.err).toBe(0)
      expect(result.err).toContain(`claude: ${skillDir(f, 'claude')} is not Agent Inbox's skill folder; leaving it in place\n`)
      expect(result.out).not.toContain(skillDir(f, 'claude'))
    }
    expect(existsSync(join(skillDir(f, 'claude'), 'SKILL.md'))).toBe(true)
  })

  it('puts Copilot’s skill under an absolute COPILOT_HOME, and ignores a relative one', () => {
    const f = fixture()
    const home = join(f.home, 'copilot-home')
    mkdirSync(home)

    const absolute = run(withEnv(f, { COPILOT_HOME: home }), ['--target', 'copilot'])
    expect(absolute.out).toContain(writeLine(join(home, 'skills', 'agent-inbox')))
    expect(absolute.out).not.toContain(skillDir(f, 'copilot'))

    for (const value of ['relative/copilot', '']) {
      const result = run(withEnv(f, { COPILOT_HOME: value }), ['--target', 'copilot'])
      expect(result.out, value).toContain(writeLine(skillDir(f, 'copilot')))
    }
  })

  it('puts OpenCode’s skill in its config folder: OPENCODE_CONFIG_DIR, else XDG_CONFIG_HOME/opencode', () => {
    const f = fixture()
    installOpencode(f, 'command')

    const byDefault = run(f, ['--target', 'opencode'])
    expect(byDefault.out).toContain(writeLine(skillDir(f, 'opencode')))

    const xdg = join(f.home, 'xdg')
    const viaXdg = run(withEnv(f, { XDG_CONFIG_HOME: xdg }), ['--target', 'opencode'])
    expect(viaXdg.out).toContain(writeLine(join(xdg, 'opencode', 'skills', 'agent-inbox')))

    const dir = join(f.home, 'oc-config')
    const viaDir = run(withEnv(f, { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: dir }), ['--target', 'opencode'])
    expect(viaDir.out).toContain(writeLine(join(dir, 'skills', 'agent-inbox')))
  })

  it('puts OpenCode’s skill in the lines of an all-hosts run only when OpenCode is there', () => {
    const f = fixture()
    expect(run(f).out).not.toContain(skillDir(f, 'opencode'))
    installOpencode(f)
    expect(run(f).out).toContain(writeLine(skillDir(f, 'opencode')))
  })

  it('puts the second config folder’s skill in <dir>/skills/agent-inbox', () => {
    const f = fixture()
    const second = secondFolder(f)

    const all = run(f, second.args())
    expect(all.code, all.err).toBe(0)
    expect(all.out).toContain(writeLine(skillDir(f, 'claude-config-dir')))

    const only = run(f, ['--target', 'claude-config-dir', ...second.args()])
    expect(only.out.split('\n').filter(isSkillLine)).toEqual([writeLine(skillDir(f, 'claude-config-dir'))])
  })

  it('a second folder whose skills link to the personal ones: uninstalling claude takes its skill, and --claude-config-dir does not spare it', () => {
    const second = (f: Fixture) => {
      const folder = secondFolder(f)
      mkdirSync(join(f.home, '.claude', 'skills'), { recursive: true })
      symlinkSync(join(f.home, '.claude', 'skills'), join(folder.dir, 'skills'))
      return folder
    }

    const plain = fixture()
    const plainSecond = second(plain)
    expect(run(plain, ['--apply', ...plainSecond.args()]).code).toBe(0)
    const claudeOnly = run(plain, ['--apply', '--uninstall', '--target', 'claude'])
    expect(claudeOnly.code, claudeOnly.err).toBe(0)
    expect(existsSync(join(plainSecond.dir, 'skills', 'agent-inbox'))).toBe(false)
    expect(readFileSync(plainSecond.target, 'utf8')).toContain(BEGIN)

    const restored = run(plain, ['--apply', '--target', 'claude-config-dir', ...plainSecond.args()])
    expect(restored.code, restored.err).toBe(0)
    expect(readFileSync(join(plainSecond.dir, 'skills', 'agent-inbox', 'SKILL.md'), 'utf8')).toContain('Managed by Agent Inbox')

    const flagged = fixture()
    const flaggedSecond = second(flagged)
    expect(run(flagged, ['--apply', ...flaggedSecond.args()]).code).toBe(0)
    const both = run(flagged, ['--apply', '--uninstall', '--target', 'claude', ...flaggedSecond.args()])
    expect(both.code, both.err).toBe(0)
    expect(existsSync(join(flaggedSecond.dir, 'skills', 'agent-inbox'))).toBe(false)
    expect(readFileSync(flaggedSecond.target, 'utf8')).not.toContain(BEGIN)
    expect(secondConfig(flaggedSecond).mcpServers).toEqual({ other: { command: 'keep-me' } })

    const doc = readFileSync(join(REPO, 'docs', 'INSTALL.md'), 'utf8')
    expect(doc).not.toContain('pass\n`--claude-config-dir` on `--uninstall` too')
    expect(doc).toContain('also uninstalls the second folder\'s registration and instruction block')
  }, SIGNAL_ROLLBACK_TIMEOUT_MS)

  it('names one folder once when two hosts’ skill paths are the same folder', () => {
    const f = fixture()
    const claudeSkills = join(f.home, '.claude', 'skills')
    mkdirSync(claudeSkills, { recursive: true })
    symlinkSync(claudeSkills, join(f.home, '.copilot', 'skills'))

    const result = run(f)

    expect(result.code, result.err).toBe(0)
    expect(result.out.split('\n').filter(isSkillLine)).toEqual([writeLine(skillDir(f, 'claude'))])
  })

  it('names one folder once when its parents do not exist yet but one skills folder is a link', () => {
    const f = fixture()
    const real = join(f.home, 'dotfiles', 'skills')
    mkdirSync(real, { recursive: true })
    for (const dir of ['.claude', '.copilot']) symlinkSync(real, join(f.home, dir, 'skills'))

    const result = run(f)

    expect(result.out.split('\n').filter(isSkillLine)).toEqual([writeLine(skillDir(f, 'claude'))])
  })

  it('a one-host uninstall keeps a folder another host shares, and says so', () => {
    const f = fixture()
    const claudeSkills = join(f.home, '.claude', 'skills')
    mkdirSync(claudeSkills, { recursive: true })
    symlinkSync(claudeSkills, join(f.home, '.copilot', 'skills'))
    seedSkill(skillDir(f, 'claude'), 'current')

    const result = run(f, ['--uninstall', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toContain(`copilot: ${skillDir(f, 'copilot')} is also Claude Code's skill folder; keeping it\n`)
    expect(result.out).not.toContain('would remove skill')

    const all = run(f, ['--uninstall'])
    expect(all.out.split('\n').filter(isSkillLine)).toEqual([`── would remove skill ${skillDir(f, 'claude')} ──`])
    expect(all.err).not.toContain('keeping it')
  })

  it('writes a real folder per host that matches docs/skills/agent-inbox', () => {
    const f = fixture()

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    for (const host of ['claude', 'copilot'] as const) {
      const path = skillDir(f, host)
      expect(lstatSync(path).isDirectory(), host).toBe(true)
      expect(lstatSync(path).isSymbolicLink(), host).toBe(false)
      expect(spawnSync('diff', ['-rq', SKILL_SOURCE, path]).status, host).toBe(0)
      expect(result.err).toContain(`${host}: wrote skill ${path}\n`)
    }
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
  })

  it('writes OpenCode’s and the second config folder’s too', () => {
    const f = fixture()
    installOpencode(f)
    const second = secondFolder(f)

    const result = run(f, ['--apply', ...second.args()])

    expect(result.code, result.err).toBe(0)
    for (const host of ['claude', 'copilot', 'opencode', 'claude-config-dir'] as const) {
      expect(spawnSync('diff', ['-rq', SKILL_SOURCE, skillDir(f, host)]).status, host).toBe(0)
      expect(result.err).toContain(`${host}: wrote skill ${skillDir(f, host)}\n`)
    }
    expect(stagedLeftovers(f)).toEqual([])
  })

  it('leaves a current folder alone on a second apply', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)
    const inodes = (['claude', 'copilot'] as const).map((host) => statSync(skillDir(f, host)).ino)

    const again = run(f, ['--apply'])

    expect(again.code, again.err).toBe(0)
    expect((['claude', 'copilot'] as const).map((host) => statSync(skillDir(f, host)).ino)).toEqual(inodes)
    expect(again.err).not.toContain('wrote skill')
    expect(again.err).not.toContain('replaced skill')
    expect(stagedLeftovers(f)).toEqual([])
  })

  it('replaces a stale folder whole', () => {
    const f = fixture()
    seedSkill(skillDir(f, 'claude'), 'stale')
    writeFileSync(join(skillDir(f, 'claude'), 'extra.md'), 'left over\n')

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    expect(spawnSync('diff', ['-rq', SKILL_SOURCE, skillDir(f, 'claude')]).status).toBe(0)
    expect(existsSync(join(skillDir(f, 'claude'), 'extra.md'))).toBe(false)
    expect(result.err).toContain(`claude: replaced skill ${skillDir(f, 'claude')}\n`)
    expect(result.err).toContain(`copilot: wrote skill ${skillDir(f, 'copilot')}\n`)
    expect(stagedLeftovers(f)).toEqual([])
  })

  it('removes every managed folder on --uninstall and keeps the skills folder', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)

    const result = run(f, ['--apply', '--uninstall'])

    expect(result.code, result.err).toBe(0)
    for (const host of ['claude', 'copilot'] as const) {
      expect(existsSync(skillDir(f, host)), host).toBe(false)
      expect(existsSync(dirname(skillDir(f, host))), host).toBe(true)
      expect(result.err).toContain(`${host}: removed skill ${skillDir(f, host)}\n`)
    }
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
  })

  it('a one-host uninstall removes only that host’s folder', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)

    const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    expect(existsSync(skillDir(f, 'copilot'))).toBe(false)
    expect(spawnSync('diff', ['-rq', SKILL_SOURCE, skillDir(f, 'claude')]).status).toBe(0)
    expect(result.err).not.toContain(`removed skill ${skillDir(f, 'claude')}`)
  })

  it('writes through a linked skills folder', () => {
    const f = fixture()
    const real = join(f.home, 'dotfiles', 'skills')
    mkdirSync(real, { recursive: true })
    symlinkSync(real, join(f.home, '.claude', 'skills'))

    const result = run(f, ['--apply', '--target', 'claude'])

    expect(result.code, result.err).toBe(0)
    expect(lstatSync(join(f.home, '.claude', 'skills')).isSymbolicLink()).toBe(true)
    expect(spawnSync('diff', ['-rq', SKILL_SOURCE, join(real, 'agent-inbox')]).status).toBe(0)
    expect(readdirSync(real)).toEqual(['agent-inbox'])
    const before = tree(real)

    const again = run(f, ['--apply', '--target', 'claude'])

    expect(again.code, again.err).toBe(0)
    expect(again.err).not.toContain('skill')
    expect(tree(real)).toEqual(before)
  })

  it('a skills folder two hosts share is written once and kept for the other host', () => {
    const f = fixture()
    const claudeSkills = join(f.home, '.claude', 'skills')
    mkdirSync(claudeSkills, { recursive: true })
    symlinkSync(claudeSkills, join(f.home, '.copilot', 'skills'))

    const written = run(f, ['--apply'])

    expect(written.code, written.err).toBe(0)
    expect(count(written.err, 'wrote skill')).toBe(1)
    expect(readdirSync(claudeSkills)).toEqual(['agent-inbox'])

    const result = run(f, ['--apply', '--uninstall', '--target', 'copilot'])

    expect(result.code, result.err).toBe(0)
    expect(result.err).toContain(`copilot: ${skillDir(f, 'copilot')} is also Claude Code's skill folder; keeping it\n`)
    expect(result.err).not.toContain('removed skill')
    expect(spawnSync('diff', ['-rq', SKILL_SOURCE, skillDir(f, 'claude')]).status).toBe(0)
  })

  it.skipIf(process.getuid?.() === 0)('refuses a skills folder it cannot write, changing nothing', () => {
    const f = fixture()
    const skills = join(f.home, '.claude', 'skills')
    mkdirSync(skills)
    const instructions = [f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))
    chmodSync(skills, 0o555)
    try {
      const before = unlocked(f)

      const result = run(f, ['--apply'])

      expect(result.code).toBe(1)
      expect(result.err).toContain(`install-agents: could not stage the agent-inbox skill in ${skills}\n`)
      expect([f.claudeFile, f.copilotFile].map((path) => readFileSync(path, 'utf8'))).toEqual(instructions)
      expect(existsSync(f.log) ? readFileSync(f.log, 'utf8') : '').not.toContain('mcp add')
      expect(existsSync(join(f.state, 'claude'))).toBe(false)
      expect(unlocked(f)).toEqual(before)
      expect(stagedLeftovers(f)).toEqual([])
      expect(workDirs(f)).toEqual([])
    } finally {
      chmodSync(skills, 0o755)
    }
  })

  it.each(['absent', 'stale'] as const)('a failed commit puts back the %s state', (state) => {
    const f = fixture()
    const path = skillDir(f, 'claude')
    if (state === 'stale') seedSkill(path, 'stale')
    const skillBefore = state === 'stale' ? tree(path) : []
    const instructions = [f.claudeFile, f.copilotFile].map((file) => readFileSync(file, 'utf8'))
    useFakeMv(f)
    f.env.FAIL_MV_TO = path

    const result = run(f, ['--apply'])

    expect(result.code).toBe(1)
    expect(result.err).toContain(`install-agents: could not update ${path}; host configuration was not changed\n`)
    expect(result.err).toContain('claude: restored the skill folder after failed install\n')
    expect([f.claudeFile, f.copilotFile].map((file) => readFileSync(file, 'utf8'))).toEqual(instructions)
    expect(existsSync(join(f.state, 'claude'))).toBe(false)
    expect(existsSync(join(f.state, 'copilot'))).toBe(false)
    if (state === 'absent') {
      expect(existsSync(path)).toBe(false)
      expect(existsSync(join(f.home, '.claude', 'skills'))).toBe(false)
    } else {
      expect(tree(path)).toEqual(skillBefore)
    }
    expect(existsSync(join(f.home, '.copilot', 'skills'))).toBe(false)
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
  })

  it('a rollback that cannot put the old folder back says where it is and keeps it', () => {
    const f = fixture()
    const path = skillDir(f, 'claude')
    seedSkill(path, 'stale')
    const skillBefore = tree(path)
    writeFileSync(join(f.fakebin, 'mv'), `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
if [ "$last" = "$FAIL_MV_TO" ]; then exit 9; fi
exec /bin/mv "$@"
`)
    chmodSync(join(f.fakebin, 'mv'), 0o755)
    f.env.FAIL_MV_TO = path

    const result = run(f, ['--apply'])

    expect(result.code).toBe(1)
    const held = readdirSync(dirname(path)).filter((name) => name.startsWith('.agent-inbox.skill-old.'))
    expect(held).toHaveLength(1)
    const old = join(dirname(path), held[0]!)
    expect(result.err).toContain(`install-agents: warning: could not restore ${path}; its earlier copy is at ${old}/agent-inbox\n`)
    expect(result.err).not.toContain('claude: restored the skill folder')
    expect(existsSync(path)).toBe(false)
    expect(tree(join(old, 'agent-inbox'))).toEqual(skillBefore.map((line) => line.replace(path, join(old, 'agent-inbox'))))
    expect(readdirSync(dirname(path)).filter((name) => name.startsWith('.agent-inbox.skill.'))).toEqual([])
  })

  it('a refused OpenCode registration after the commit puts every skill folder back', () => {
    const f = fixture()
    const config = opencodeFile(f)
    seed(config, REAL_SHAPE)
    const loggingPath = join(f.home, 'logging-node')
    writeFileSync(loggingPath, `#!/bin/sh
case "$1" in *opencode-config.mjs) if [ "$2" = set ]; then echo "refused by the test" >&2; exit 1; fi ;; esac
exec "${process.execPath}" "$@"
`)
    chmodSync(loggingPath, 0o755)
    f.env.AGENT_INBOX_NODE = loggingPath
    seedSkill(skillDir(f, 'claude'), 'stale')
    const skillBefore = tree(skillDir(f, 'claude'))
    const instructions = [f.claudeFile, f.copilotFile].map((file) => readFileSync(file, 'utf8'))

    const result = run(f, ['--apply'])

    expect(result.code).toBe(1)
    expect(result.err).toContain('install-agents: could not change the opencode MCP registration (refused by the test); rolling back the other hosts\n')
    expect(result.err).toContain('claude: restored the skill folder after failed install\n')
    expect(tree(skillDir(f, 'claude'))).toEqual(skillBefore)
    expect(existsSync(join(f.home, '.copilot', 'skills'))).toBe(false)
    expect(existsSync(join(opencodeDir(f), 'skills'))).toBe(false)
    expect([f.claudeFile, f.copilotFile].map((file) => readFileSync(file, 'utf8'))).toEqual(instructions)
    expect(readFileSync(config, 'utf8')).toBe(REAL_SHAPE)
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
  })

  it('SIGTERM after the new folder moved in restores the old one', async () => {
    const f = fixture()
    const path = skillDir(f, 'claude')
    seedSkill(path, 'stale')
    const skillBefore = tree(path)
    useFakeMv(f)
    f.env.PAUSE_AFTER_MV = path
    const installer = startInstaller(f, ['--apply'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'mv.paused'), 30_000)
      expect(spawnSync('diff', ['-rq', SKILL_SOURCE, path]).status).toBe(0)
      process.kill(installer.child.pid!, 'SIGTERM')
      release(f)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    expect(exit).toEqual({ code: 128 + constants.signals.SIGTERM, signal: null })
    expect(tree(path)).toEqual(skillBefore)
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
  }, SIGNAL_ROLLBACK_TIMEOUT_MS)

  it('copies only the skill’s own files, even when the source folder holds strays', () => {
    const f = fixture()
    const root = join(f.home, 'checkout')
    mkdirSync(root)
    for (const name of ['scripts', 'docs']) spawnSync('cp', ['-R', join(REPO, name), join(root, name)])
    const source = join(root, 'docs', 'skills', 'agent-inbox')
    writeFileSync(join(source, '.DS_Store'), 'finder\n')
    writeFileSync(join(source, 'references', '.notes.md.swp'), 'editor\n')
    mkdirSync(join(source, 'drafts'))
    writeFileSync(join(source, 'drafts', 'idea.md'), 'unfinished\n')

    const result = spawnSync('bash', [join(root, 'scripts', 'install-agents.sh'), '--apply'], { encoding: 'utf8', env: f.env })

    expect(result.status, result.stderr).toBe(0)
    for (const host of ['claude', 'copilot'] as const) {
      expect(tree(skillDir(f, host)).map((line) => line.slice(skillDir(f, host).length).split(' ')[0]), host).toEqual([
        '/SKILL.md', '/references/', '/references/claude-code.md', '/references/copilot-cli.md', '/references/opencode.md',
      ])
      for (const file of ['SKILL.md', 'references/claude-code.md', 'references/copilot-cli.md', 'references/opencode.md']) {
        expect(readFileSync(join(skillDir(f, host), file), 'utf8'), `${host} ${file}`).toBe(readFileSync(join(SKILL_SOURCE, file), 'utf8'))
      }
    }
    expect(stagedLeftovers(f)).toEqual([])
  })

  it('a stray file in an installed folder does not make it stale, so a second run changes nothing', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)
    writeFileSync(join(skillDir(f, 'claude'), '.DS_Store'), 'finder\n')
    writeFileSync(join(skillDir(f, 'claude'), 'references', 'extra.md'), 'mine\n')
    const inode = statSync(skillDir(f, 'claude')).ino

    const again = run(f, ['--apply'])

    expect(again.code, again.err).toBe(0)
    expect(again.err).not.toContain('replaced skill')
    expect(again.err).not.toContain('wrote skill')
    expect(statSync(skillDir(f, 'claude')).ino).toBe(inode)
    expect(readFileSync(join(skillDir(f, 'claude'), '.DS_Store'), 'utf8')).toBe('finder\n')
    // the dry run's own skill lines; the instruction text it also prints names the skill since #638's cut
    expect(run(f).out.split('\n').filter((line) => /^── would (write|replace|remove) skill /.test(line))).toEqual([])
  })

  it('a declared file that is a link, or missing, makes the installed folder stale', () => {
    for (const damage of ['link', 'missing'] as const) {
      const f = fixture()
      expect(run(f, ['--apply']).code).toBe(0)
      const reference = join(skillDir(f, 'claude'), 'references', 'opencode.md')
      spawnSync('/bin/mv', [reference, join(f.tmp, 'moved-away.md')])
      if (damage === 'link') symlinkSync(join(f.tmp, 'moved-away.md'), reference)

      const again = run(f, ['--apply'])

      expect(again.code, again.err).toBe(0)
      expect(again.err, damage).toContain(`claude: replaced skill ${skillDir(f, 'claude')}\n`)
      expect(lstatSync(reference).isFile(), damage).toBe(true)
      expect(readFileSync(reference, 'utf8'), damage).toBe(readFileSync(join(SKILL_SOURCE, 'references', 'opencode.md'), 'utf8'))
    }
  }, SIGNAL_ROLLBACK_TIMEOUT_MS)

  it('--uninstall removes a managed folder with a stray file in it', () => {
    const f = fixture()
    expect(run(f, ['--apply']).code).toBe(0)
    writeFileSync(join(skillDir(f, 'claude'), '.DS_Store'), 'finder\n')

    const result = run(f, ['--apply', '--uninstall'])

    expect(result.code, result.err).toBe(0)
    expect(existsSync(skillDir(f, 'claude'))).toBe(false)
    expect(result.err).toContain(`claude: removed skill ${skillDir(f, 'claude')}\n`)
    expect(stagedLeftovers(f)).toEqual([])
  })

  it('SIGTERM after the run committed but before the earlier copy is removed leaves no holder behind', async () => {
    const f = fixture()
    const path = skillDir(f, 'claude')
    seedSkill(path, 'stale')
    writeFileSync(join(f.fakebin, 'rm'), `#!/bin/sh
last=""
for arg in "$@"; do last="$arg"; done
case "$last" in
  */.agent-inbox.skill-old.*)
    if [ ! -f "$INSTALL_STATE/rm.paused" ]; then
      touch "$INSTALL_STATE/rm.paused"
      while [ ! -f "$INSTALL_STATE/rm.release" ]; do sleep 0.05; ${boundedWait(20)}; done
      exit 0
    fi
    ;;
esac
exec /bin/rm "$@"
`)
    chmodSync(join(f.fakebin, 'rm'), 0o755)
    const installer = startInstaller(f, ['--apply'])
    let exit: Exit
    try {
      await waitFor(join(f.state, 'rm.paused'), 30_000)
      expect(readdirSync(dirname(path)).filter((name) => name.startsWith('.agent-inbox.skill-old.'))).toHaveLength(1)
      process.kill(installer.child.pid!, 'SIGTERM')
      release(f)
      exit = await installer.exited
    } finally {
      stopInstaller(f, installer)
    }

    expect(exit).toEqual({ code: 128 + constants.signals.SIGTERM, signal: null })
    expect(spawnSync('diff', ['-rq', SKILL_SOURCE, path]).status).toBe(0)
    expect(stagedLeftovers(f)).toEqual([])
    expect(workDirs(f)).toEqual([])
  }, SIGNAL_ROLLBACK_TIMEOUT_MS)

  it('stops when the checkout lacks the skill', () => {
    const f = fixture()
    const root = join(f.home, 'checkout')
    mkdirSync(root)
    for (const name of ['scripts', 'docs']) {
      spawnSync('cp', ['-R', join(REPO, name), join(root, name)])
    }
    spawnSync('/bin/mv', [join(root, 'docs', 'skills'), join(f.tmp, 'skills-away')])

    const result = spawnSync('bash', [join(root, 'scripts', 'install-agents.sh')], { encoding: 'utf8', env: f.env })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`install-agents: the agent-inbox skill is missing from ${join(root, 'docs', 'skills', 'agent-inbox')}; this checkout or runtime is incomplete\n`)
    expect(result.stdout).toBe('')
    expect(workDirs(f)).toEqual([])
  })
})

describe('each host reads only its own wake rules (#638)', () => {
  const layouts: Record<string, (f: Fixture) => void> = {
    separate: (f) => void shareAmong(f, []),
    shared: (f) => void shareAmong(f, ['claude', 'copilot']),
    'three-shared': (f) => void shareAmong(f, ['claude', 'copilot', 'opencode']),
    'opencode-own-file': (f) => installOpencode(f),
  }

  it.each(Object.keys(layouts))('in the %s layout, every wake section is scoped and holds only its host’s launch rule', (layout) => {
    const f = fixture()
    layouts[layout]!(f)

    const result = run(f, ['--apply'])

    expect(result.code, result.err).toBe(0)
    const opencodeFiles = [join(opencodeDir(f), 'AGENTS.md'), join(opencodeDir(f), 'agent-inbox-instructions.md')].filter(existsSync)
    const files = [f.claudeFile, f.copilotFile, ...opencodeFiles]
    const seen = new Set<string>()
    let sections = 0
    for (const file of files) {
      const real = realpathSync(file)
      if (seen.has(real)) continue
      seen.add(real)
      const text = readFileSync(file, 'utf8')
      if (!text.includes(BEGIN)) continue
      const block = managedBlock(text)
      const parts = block.split(/^(?=## (?:Claude Code|Copilot CLI|OpenCode) wake behavior$)/m)
      const core = parts.shift()!
      for (const host of HOSTS) expect(core, `${layout} ${file} core`).not.toMatch(OWN_SENTENCE[host])
      for (const part of parts) {
        const host = HOSTS.find((candidate) => part.startsWith(`${WAKE_HEADING[candidate]}\n`))!
        expect(host, part.split('\n')[0]).toBeDefined()
        const lines = part.split('\n')
        expect(lines[1], `${layout} ${host}`).toBe('')
        expect(lines[2], `${layout} ${host}`).toBe(SCOPE[host])
        for (const other of HOSTS) {
          if (other === host) expect(part, `${layout} ${host} own`).toMatch(OWN_SENTENCE[other])
          else expect(part, `${layout} ${host} has ${other}'s rule`).not.toMatch(OWN_SENTENCE[other])
        }
        sections += 1
      }
    }
    expect(sections).toBeGreaterThanOrEqual(3)
  })

  it('recognises a CLAUDE.md block written before #638, so OpenCode reads the rules once (#761 probe)', () => {
    const f = fixture()
    installOpencode(f)
    const before = readFileSync(join(REPO, 'test', 'fixtures', 'reporting-snippet-before-638.md'), 'utf8').replace(/^# /, '## ')
    const appendix = readFileSync(join(REPO, 'docs', 'instructions', 'claude-code.md'), 'utf8')
    writeFileSync(f.claudeFile, `# Claude personal rules\n\n${BEGIN}\n${before}\n${appendix}${END}\n`)

    const result = run(f, ['--apply', '--target', 'opencode'])

    expect(result.code, result.err).toBe(0)
    const own = managedBlock(readFileSync(join(opencodeDir(f), 'agent-inbox-instructions.md'), 'utf8'))
    expect(own).toBe(expectedOwnBlock())
    expect(own).not.toContain(SNIPPET_LINE)
  })
})
