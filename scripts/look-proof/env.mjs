// scripts/look-proof/env.mjs: the proof tool's safety base. One run folder per run, made by
// makeRun() in $TMPDIR and never deleted by the tool; a closed environment for every child it
// starts, built from an allowlist and never from process.env; and a guard (checkRun,
// checkAttach, checkPort) that refuses a run before any process starts.
//
// The state each child is pinned to, all inside the run folder: HOME, TMPDIR, the database
// (AGENT_INBOX_DB), the mesh folder (AGENT_INBOX_MESH_DIR) and the runtime root
// (AGENT_INBOX_RUNTIME_ROOT), one set per Mac (`laptop`, `studio`) inside each combination's own
// folder (<runRoot>/<combination id>/), so no combination starts on files another one left. Only
// tmp/, chrome/, chrome-home/ and pids.json are shared by the run. HOME matters as much as
// the database: the viewer reads chats and agent hosts under homedir() (src/viewer.ts:953),
// so an inherited HOME would show the person's real chats in a picture. AGENT_INBOX_GH is
// /usr/bin/false, so any `gh` call fails at once (src/prstate.ts resolveGh), and the owner
// token makes a spawned viewer exit when the tool dies (src/exit-with-parent.ts).
//
// Ports are 4400-4499 only, never 4319 (the packaged app), 4392 (a checkout's Electron), 4420 or 4421
// (the default ports of the two local agents the app can start, unslop and unslop-code: src/meshctl.ts).
// A process is stopped only by the pid this file recorded, after `ps` shows the whole command it
// started (its executable and every argument) and the time it started: a pid that another program holds
// by then, even the same node running another script or another run's child with the same command, is
// left alone, and said so. macOS and Linux only. Nothing here imports from src/.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { cpus, tmpdir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export const PORT_RANGE = Object.freeze({ from: 4400, to: 4499 })
export const FORBIDDEN_PORTS = Object.freeze([4319, 4392, 4420, 4421])

// An absolute URL: the MCP servers run with their cwd in a plain temp folder, where a bare `tsx` would not resolve
export const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href

export class UnsafeRunError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UnsafeRunError'
  }
}

// the folders and the file every combination of a run shares, which a combination id may not name
const SHARED = Object.freeze(['tmp', 'chrome', 'chrome-home', 'pids.json'])
const COMBO_ID = /^[a-z0-9][a-z0-9-]*$/

/** Where one Mac's state lives: in its combination's own folder inside the run folder; tmp is shared by the run. */
export function macPaths(runRoot, combo, mac) {
  if (typeof combo !== 'string' || !COMBO_ID.test(combo) || SHARED.includes(combo)) {
    throw new UnsafeRunError(`a combination id must be one folder name of a-z, 0-9 and -, not one the run shares: ${String(combo)}`)
  }
  const base = join(runRoot, combo, mac)
  return {
    home: join(base, 'home'),
    db: join(base, 'db', 'inbox.db'),
    mesh: join(base, 'mesh'),
    runtime: join(base, 'runtime'),
    work: join(base, 'work'),
    tmp: join(runRoot, 'tmp'),
  }
}

/**
 * The MCP SDK's StdioClientTransport copies HOME, LOGNAME, PATH, SHELL, TERM and USER from the tool's own
 * environment, then lays the given one over them (@modelcontextprotocol/sdk, client/stdio.js,
 * DEFAULT_INHERITED_ENV_VARS). childEnv sets HOME and PATH, and gives the other four these fixed values, so
 * nothing of the parent's environment reaches a seeding server. SHELL is /usr/bin/false, as AGENT_INBOX_GH is.
 */
export const FIXED_ENV = Object.freeze({ LOGNAME: 'owner', SHELL: '/usr/bin/false', TERM: 'dumb', USER: 'owner' })

// every variable childEnv sets, and the only ones checkRun lets through
const CHILD_KEYS = Object.freeze([
  'PATH', 'TMPDIR', 'TZ', 'HOME', 'AGENT_INBOX_DB', 'AGENT_INBOX_MESH_DIR', 'AGENT_INBOX_RUNTIME_ROOT',
  'AGENT_INBOX_PORT', 'AGENT_INBOX_MACHINE', 'AGENT_INBOX_GH', 'AGENT_INBOX_OWNER_TOKEN', ...Object.keys(FIXED_ENV),
])
const PATH_KEYS = Object.freeze(['HOME', 'TMPDIR', 'AGENT_INBOX_DB', 'AGENT_INBOX_MESH_DIR', 'AGENT_INBOX_RUNTIME_ROOT'])

/**
 * The whole environment of a viewer or MCP server: these fifteen variables and nothing else, its paths in the
 * combination's own folder. `db` is for attach mode only.
 */
export function childEnv({ runRoot, combo, mac, port, ownerToken, path = process.env.PATH ?? '', db }) {
  const p = macPaths(runRoot, combo, mac)
  return {
    PATH: path,
    TMPDIR: p.tmp,
    TZ: 'UTC',
    HOME: p.home,
    AGENT_INBOX_DB: db ?? p.db,
    AGENT_INBOX_MESH_DIR: p.mesh,
    AGENT_INBOX_RUNTIME_ROOT: p.runtime,
    AGENT_INBOX_PORT: String(port),
    AGENT_INBOX_MACHINE: mac,
    AGENT_INBOX_GH: '/usr/bin/false',
    AGENT_INBOX_OWNER_TOKEN: ownerToken,
    ...FIXED_ENV,
  }
}

/** Chrome's whole environment: its own home and temp folder inside the run folder. */
export function chromeEnv(runRoot, path = process.env.PATH ?? '') {
  return { PATH: path, HOME: join(runRoot, 'chrome-home'), TMPDIR: join(runRoot, 'tmp'), TZ: 'UTC' }
}

const MAX_LINKS = 40

/**
 * The path the kernel would reach: symbolic links anywhere along the existing part are followed, and a `..`
 * is taken from the folder reached so far, as the kernel takes it (so `link/..` is the link target's parent,
 * not the link's). A part that does not exist yet is kept as written.
 */
export function resolvedPath(p) {
  const segments = (text) => text.split('/').filter((s) => s !== '' && s !== '.')
  let todo = segments(isAbsolute(p) ? p : `${process.cwd()}/${p}`)
  let current = '/'
  let links = 0
  while (todo.length > 0) {
    const segment = todo.shift()
    if (segment === '..') {
      current = dirname(current)
      continue
    }
    const next = join(current, segment)
    let target = null
    try {
      if (lstatSync(next).isSymbolicLink()) target = readlinkSync(next)
    } catch {
      // missing (or under a file): kept as written
    }
    if (target === null) {
      current = next
      continue
    }
    if (++links > MAX_LINKS) throw new UnsafeRunError(`too many symbolic links in ${p}`)
    todo = [...segments(target), ...todo]
    if (isAbsolute(target)) current = '/'
  }
  return current
}

/** Every form of each home's .agent-inbox: as written and as resolved, so a symlinked one is caught by its target too. */
export function forbiddenRoots(homes = [userInfo().homedir, process.env.HOME]) {
  const roots = []
  for (const home of homes) {
    if (typeof home !== 'string' || home === '') continue
    const root = join(home, '.agent-inbox')
    for (const r of [root, resolvedPath(root)]) if (!roots.includes(r)) roots.push(r)
  }
  return roots
}

/** True when `child` is `root` or inside it, compared exactly: where a path must lie inside a folder, another case is another folder. */
function isInside(child, root) {
  return child === root || child.startsWith(root.endsWith(sep) ? root : root + sep)
}

// macOS folders are case-insensitive by default, so `.Agent-Inbox` is the same folder there: the fold is
// only used against a forbidden root, where it makes the guard stricter
const fold = (p) => (process.platform === 'darwin' ? p.toLowerCase() : p)

function forbiddenHit(resolved, forbidden) {
  return forbidden.flatMap((f) => [f, resolvedPath(f)]).find((f) => isInside(fold(resolved), fold(f)))
}

/** One sentence when `path`, resolved, lies inside a forbidden root; [] when it does not. `what` names it. */
export function checkOutside(path, forbidden, what) {
  const hit = forbiddenHit(resolvedPath(path), forbidden)
  return hit ? [`${what} ${path} lies inside ${hit}`] : []
}

/** A sentence when `port` may not be used by this run, else null. */
export function checkPort(port, taken) {
  if (FORBIDDEN_PORTS.includes(port)) return `port ${port} is forbidden: it belongs to the owner's Agent Inbox or one of its local agents`
  if (!Number.isInteger(port) || port < PORT_RANGE.from || port > PORT_RANGE.to) {
    return `port ${String(port)} is not a whole number in ${PORT_RANGE.from}-${PORT_RANGE.to}`
  }
  if (taken?.has(port)) return `port ${port} is already taken by this run`
  return null
}

/** One sentence per problem with a child's environment; [] means it is safe to start. */
export function checkRun(env, { runRoot, forbidden }) {
  const problems = []
  const root = resolvedPath(runRoot)
  const rootHit = forbiddenHit(root, forbidden)
  if (rootHit) problems.push(`the run folder ${runRoot} lies inside ${rootHit}`)
  for (const key of Object.keys(env)) {
    if (!CHILD_KEYS.includes(key)) problems.push(`${key} is not a variable the tool sets`)
  }
  // a missing one would be filled from the tool's own environment by the MCP SDK
  for (const [key, fixed] of Object.entries(FIXED_ENV)) {
    if (env[key] === undefined) problems.push(`${key} is missing: it must be ${fixed}`)
    else if (env[key] !== fixed) problems.push(`${key} is ${env[key]}: it must be ${fixed}`)
  }
  for (const key of PATH_KEYS) {
    const value = env[key]
    if (typeof value !== 'string' || value === '') {
      problems.push(`${key} is missing`)
      continue
    }
    if (!isAbsolute(value)) {
      problems.push(`${key} is not an absolute path: ${value}`)
      continue
    }
    const resolved = resolvedPath(value)
    if (!isInside(resolved, root)) problems.push(`${key} (${value}) lies outside the run folder ${root}`)
    const hit = forbiddenHit(resolved, forbidden)
    if (hit) problems.push(`${key} (${value}) lies inside ${hit}`)
  }
  const port = env.AGENT_INBOX_PORT
  const portProblem = checkPort(typeof port === 'string' && /^\d+$/.test(port) ? Number(port) : port)
  if (portProblem) problems.push(`AGENT_INBOX_PORT: ${portProblem}`)
  return problems
}

/** One sentence per problem with attaching to a store another run made; [] means it is safe. */
export function checkAttach({ db, viewerPort, devtoolsPort, forbidden, tmp }) {
  const problems = []
  if (typeof db !== 'string' || !isAbsolute(db)) {
    problems.push(`the database is not an absolute path: ${String(db)}`)
  } else {
    const resolved = resolvedPath(db)
    const temporary = resolvedPath(tmp ?? tmpdir())
    if (!isInside(resolved, temporary)) problems.push(`the database ${db} lies outside the temporary folder ${temporary}`)
    const hit = forbiddenHit(resolved, forbidden)
    if (hit) problems.push(`the database ${db} lies inside ${hit}`)
  }
  const viewerProblem = checkPort(viewerPort)
  if (viewerProblem) problems.push(`viewer ${viewerProblem}`)
  const devtoolsProblem = checkPort(devtoolsPort)
  if (devtoolsProblem) problems.push(`DevTools ${devtoolsProblem}`)
  if (viewerPort === devtoolsPort) problems.push(`the viewer and DevTools cannot share port ${viewerPort}`)
  return problems
}

export function assertSafe(problems) {
  if (problems.length > 0) throw new UnsafeRunError(problems.join('; '))
}

/**
 * The lowest port in the range that checkPort allows and nothing listens on; added to `taken`. With `used`, a
 * port the run has not used yet comes first (so each combination gets a fresh browser origin while the range
 * lasts), then one it freed; the port is added to `used` too.
 */
export async function pickPort(isFree, taken, used) {
  for (const fresh of used ? [true, false] : [false]) {
    for (let port = PORT_RANGE.from; port <= PORT_RANGE.to; port++) {
      if (checkPort(port, taken) !== null || (fresh && used.has(port))) continue
      if (await isFree(port)) {
        taken.add(port)
        used?.add(port)
        return port
      }
    }
  }
  throw new UnsafeRunError(`no free port in ${PORT_RANGE.from}-${PORT_RANGE.to}`)
}

/**
 * Takes each of `ports` off `taken` once `isFree` shows nothing listens on it, for a combination whose processes
 * have stopped; returns the ones still open, which stay taken.
 */
export async function releasePorts(ports, taken, isFree) {
  const open = []
  for (const port of ports) {
    if (await isFree(port)) taken.delete(port)
    else open.push(port)
  }
  return open
}

/** Binds 127.0.0.1:<port> and closes it again: true when the bind worked. */
export function portIsFree(port) {
  const problem = checkPort(port)
  if (problem) return Promise.reject(new UnsafeRunError(problem))
  return new Promise((done) => {
    const server = createServer()
    server.once('error', () => done(false))
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => done(true)))
  })
}

/**
 * A started process's command as `ps -o command=` shows it: the executable and every argument, joined by single
 * spaces. ps prints a process's whole argument list when its output is not a terminal (man ps, -w), so a child
 * spawned without a shell shows exactly this.
 */
export function commandOf(executable, args) {
  return [executable, ...args].join(' ')
}

// `ps -o lstart=`: the day and month names are the C locale's, and the time is the one the ps process was told (TZ),
// so the text a run records is the text any later ps gives for the same process
const PS_ENV = Object.freeze({ PATH: '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC' })
const PS_LINE = /^\s*(\d+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.*)$/

/** One `ps -ww -o pid=,lstart=,command=` line as { pid, started, command }; null when it is not one. */
export function parsePsLine(line) {
  const match = PS_LINE.exec(line)
  return match ? { pid: Number(match[1]), started: match[2], command: match[3] } : null
}

/**
 * True only when a `ps -ww -o pid=,lstart=,command=` line shows `pid` running exactly `identity.command`, started at
 * exactly `identity.started`. The command alone is the same for every run from one checkout, so a pid that another
 * run's child holds by then would match it; the start time tells them apart. An identity without a start time is
 * never matched.
 */
export function isOurProcess(psLine, pid, identity) {
  const shown = parsePsLine(psLine)
  if (shown === null || typeof identity.started !== 'string' || identity.started === '') return false
  return shown.pid === pid && shown.command === identity.command && shown.started === identity.started
}

/** Adds one started process to <runRoot>/pids.json, so a leftover can be stopped by its id after the tool was killed. */
export function recordPid(runRoot, entry) {
  const file = join(runRoot, 'pids.json')
  const entries = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  entries.push({ pid: entry.pid, command: entry.command, ...(typeof entry.started === 'string' ? { started: entry.started } : {}), what: entry.what })
  const partial = `${file}.partial`
  writeFileSync(partial, `${JSON.stringify(entries, null, 2)}\n`)
  renameSync(partial, file)
}

// how much of another program's command a report may repeat
const SHOWN_MAX = 200

/** What `ps` shows for `pid` right now, as one `pid lstart command` line, whole however wide the terminal; null when there is no such process. */
export function psLine(pid) {
  try {
    return execFileSync('/bin/ps', ['-ww', '-o', 'pid=,lstart=,command=', '-p', String(pid)], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: PS_ENV,
    }).split('\n')[0] ?? ''
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 1) return null
    throw error
  }
}

/**
 * The start time `ps` shows for `pid`, but only while it shows exactly `command` there; null when the process is gone,
 * runs something else, or `ps` itself failed. Read right after a start, it is what the record keeps beside the pid.
 */
export function startedOf(pid, command) {
  let line
  try {
    line = psLine(pid)
  } catch {
    // a ps that fails right after a start must not keep the pid from being recorded: no start time, and the stop leaves it
    return null
  }
  const shown = line === null ? null : parsePsLine(line)
  return shown !== null && shown.pid === pid && shown.command === command ? shown.started : null
}

/**
 * The sentence for a recorded pid that is alive but is not the recorded process: the pid, what is recorded, and what ps
 * shows. The process there is not ours, so only its executable and start time are repeated, never its arguments.
 */
export function leftAlone(pid, line, identity) {
  const cut = (text) => (text.length > SHOWN_MAX ? `${text.slice(0, SHOWN_MAX)}...` : text)
  const shown = parsePsLine(line)
  const now = shown === null ? 'a line that is not a process line' : `${cut(shown.command.split(/\s+/)[0])} (started ${shown.started}; its arguments are not shown)`
  const timed = typeof identity.started === 'string' && identity.started !== ''
  const then = `${cut(identity.command)}${timed ? ` (started ${identity.started})` : ''}`
  const lead = timed ? `pid ${pid} is not the process this run recorded` : `pid ${pid} has no recorded start time to match`
  return `${lead}, so it was left alone: ps shows ${now}, the recorded ${then}`
}

/** One line on stderr, for a report that has no better place; a closed stderr is not an error. */
export function reportToStderr(text) {
  try {
    process.stderr.write(`look-proof: ${text}\n`)
  } catch {
    // a closed stderr has nowhere to say it
  }
}

/**
 * Calls `signal` only when `ps` shows `pid` still running exactly the recorded `identity.command`, started at exactly
 * `identity.started`; false when it is gone or someone else's. A pid that is alive but not that process is reported
 * through `report` (stderr by default): the pid and what ps shows.
 */
export function stopRecorded(pid, identity, signal, report = reportToStderr) {
  const line = psLine(pid)
  if (line === null) return false
  if (!isOurProcess(line, pid, identity)) {
    if (line.trim() !== '') report(leftAlone(pid, line, identity))
    return false
  }
  signal()
  return true
}

/**
 * A new run folder in $TMPDIR, resolved, with its shared tmp and Chrome's home made. A $TMPDIR that resolves
 * inside a forbidden root is refused before the folder is made. The tool never deletes it.
 */
export function makeRun(forbidden = forbiddenRoots()) {
  const parent = tmpdir()
  assertSafe(checkOutside(parent, forbidden, 'the temporary folder'))
  const root = realpathSync(mkdtempSync(join(parent, 'look-proof-')))
  assertSafe(checkOutside(root, forbidden, 'the run folder'))
  mkdirSync(join(root, 'tmp'))
  mkdirSync(join(root, 'chrome-home'))
  return root
}

const TAIL_BYTES = 8 * 1024
const STOP_WAIT_MS = 5_000
const READY_STEP_MS = 100
const READY_LIMIT_MS = 30_000

/**
 * Spawns one child, records its pid, and keeps the last 8 KiB of its output. `track(handle)` is called as soon as the
 * pid is recorded, before the wait, so a stop that comes while the child is still starting reaches it. A stop that finds
 * its pid alive with another command says so through `report`. Once the child has printed a line
 * matching `printed`, `ready(match)` is asked every 100 ms until it is true; a child that exits first, or is
 * not ready in 30 s, fails with its tail. A child that did not become ready is stopped before the error leaves, through
 * its own handle (not yet reaped, so its pid cannot have been given to anything else), whether or not a start time was read.
 */
export async function startChild({ executable, args, options, runRoot, what, printed, ready, report = reportToStderr, track = () => {} }) {
  const child = spawn(executable, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  const last = (buffer) => (buffer.length > TAIL_BYTES ? buffer.subarray(buffer.length - TAIL_BYTES) : buffer)
  let output = Buffer.alloc(0)
  let match = null
  // each stream is searched on its own, so a line split across chunks is still found and the other
  // stream's output cannot land inside it; the match is kept once seen, so later output cannot push it out
  const listen = (stream) => {
    let own = Buffer.alloc(0)
    stream.on('data', (chunk) => {
      output = last(Buffer.concat([output, chunk]))
      own = Buffer.concat([own, chunk])
      match ??= printed.exec(own.toString('utf8'))
      own = last(own)
    })
  }
  listen(child.stdout)
  listen(child.stderr)
  const tail = () => output.toString('utf8')
  let exited = false
  const exit = new Promise((done) => child.once('exit', () => { exited = true; done() }))
  await new Promise((done, fail) => {
    child.once('spawn', done)
    child.once('error', (error) => fail(new Error(`${what} did not start: ${error.message}\n${tail()}`)))
  })
  const exitWithin = (ms) => Promise.race([exit.then(() => true), delay(ms, false)])
  try {
    const pid = child.pid
    const command = commandOf(executable, args)
    // read now, while the child is surely still the one just started: ps must show exactly its command
    const started = startedOf(pid, command)
    recordPid(runRoot, { pid, command, started, what })
    if (started === null) report(`pid ${pid} (${what}) was recorded without a start time, so a stop will leave it alone`)
    const identity = { command, started }
    const handle = {
      pid,
      command,
      started,
      tail,
      async stop() {
        if (exited) return
        if (!stopRecorded(pid, identity, () => child.kill('SIGTERM'), report)) return
        if (await exitWithin(STOP_WAIT_MS)) return
        if (!stopRecorded(pid, identity, () => child.kill('SIGKILL'), report)) return
        await exitWithin(STOP_WAIT_MS)
      },
    }
    track(handle)

    const deadline = Date.now() + READY_LIMIT_MS
    while (Date.now() < deadline) {
      if (exited) throw new Error(`${what} exited before it was ready (code ${child.exitCode}, signal ${child.signalCode})\n${tail()}`)
      if (match !== null && (await ready(match)) && !exited) return handle
      await delay(READY_STEP_MS)
    }
    throw new Error(`${what} was not ready after ${READY_LIMIT_MS / 1000} s\n${tail()}`)
  } catch (error) {
    if (!exited) {
      child.kill('SIGTERM')
      if (!(await exitWithin(STOP_WAIT_MS))) {
        child.kill('SIGKILL')
        await exitWithin(STOP_WAIT_MS)
      }
    }
    throw error
  }
}

async function answers(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) })
    return response.ok ? response : null
  } catch {
    return null
  }
}

/** One viewer from the worktree, on the environment checkRun just accepted. */
export async function startViewer({ repo, runRoot, env, forbidden, report, track }) {
  assertSafe(checkRun(env, { runRoot, forbidden }))
  const port = env.AGENT_INBOX_PORT
  // the printed line (src/viewer-server.ts) proves the answer comes from this child, not a leftover viewer on the port
  return startChild({
    executable: process.execPath,
    args: ['--import', TSX, 'src/viewer-server.ts'],
    options: { cwd: repo, env },
    runRoot,
    report,
    track,
    what: `viewer ${env.AGENT_INBOX_MACHINE} on ${port}`,
    printed: new RegExp(`^agent-inbox viewer on http://127\\.0\\.0\\.1:${port}$`, 'm'),
    ready: async () => (await answers(`http://127.0.0.1:${port}/api/version`)) !== null,
  })
}

/** Chrome's arguments: headless, its profile in the run folder, and no network beyond 127.0.0.1. */
export function CHROME_ARGS(port, runRoot) {
  return [
    '--headless',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${join(runRoot, 'chrome')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--password-store=basic', // found to have no effect on the Chrome the tool was built against; kept for other builds
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-breakpad',
    '--disable-crash-reporter', // found to have no effect on the Chrome the tool was built against; kept for other builds
    '--disable-client-side-phishing-detection', // found to have no effect on the Chrome the tool was built against; kept for other builds
    '--disable-component-extensions-with-background-pages',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--metrics-recording-only',
    '--force-color-profile=srgb',
    '--mute-audio',
    '--hide-scrollbars',
    '--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE 127.0.0.1',
    'about:blank',
  ]
}

/** One headless Chrome on `port`, with its own home and profile inside a run folder that lies outside every forbidden root. */
export async function startChrome({ chrome, port, runRoot, forbidden = forbiddenRoots(), report, track }) {
  const problem = checkPort(port)
  if (problem) throw new UnsafeRunError(problem)
  assertSafe(checkOutside(runRoot, forbidden, 'the run folder'))
  // Chrome prints the browser's socket when it listens; the answer must name the same one, so a
  // leftover Chrome on the port is never taken for ours
  return startChild({
    executable: chrome,
    args: CHROME_ARGS(port, runRoot),
    options: { env: chromeEnv(runRoot) },
    runRoot,
    report,
    track,
    what: `Chrome on ${port}`,
    printed: new RegExp(`^DevTools listening on (ws://127\\.0\\.0\\.1:${port}/devtools/browser/\\S+)`, 'm'),
    ready: async (match) => {
      const response = await answers(`http://127.0.0.1:${port}/json/version`)
      const version = response === null ? null : await response.json().catch(() => null)
      return version?.webSocketDebuggerUrl === match[1]
    },
  })
}

/** The idle part (0 to 1) of the time every core spent between two `os.cpus()` samples; 1 when no time passed. */
export function idleShare(before, after) {
  let idle = 0
  let total = 0
  after.forEach((core, i) => {
    for (const [kind, time] of Object.entries(core.times)) {
      const spent = time - (before[i]?.times[kind] ?? 0)
      total += spent
      if (kind === 'idle') idle += spent
    }
  })
  return total > 0 ? idle / total : 1
}

/** The idle share of the machine over the next `ms` milliseconds. */
export async function sampleIdle(ms = 2000) {
  const before = cpus()
  await delay(ms)
  return idleShare(before, cpus())
}

/** The sentence that refuses a run when the machine was idle less than `min` over `ms`; null at or above it. Both are compared as the rounded percentages it prints. */
export function busyRefusal(idle, min, ms) {
  const [was, least] = [Math.round(idle * 100), Math.round(min * 100)]
  if (was >= least) return null
  return `look-proof: the machine is ${was}% idle over ${ms / 1000} s, under ${least}%; a run now would fail for the machine, not the page. Run it when the machine is quiet.`
}

/** What a refusal does: it stops the run, unless LOOK_PROOF_BUSY is exactly "run", when it is only a warning. */
export function busyStart(refusal, env) {
  if (refusal === null) return { stop: null, warn: null }
  if (env.LOOK_PROOF_BUSY === 'run') return { stop: null, warn: `${refusal} Running anyway: LOOK_PROOF_BUSY=run.` }
  return { stop: refusal, warn: null }
}
