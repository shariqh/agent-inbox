#!/usr/bin/env node
// Runs one command in a session of its own and relays its exit status
// (issue #211).
//
//   run-isolated.mjs [--timeout-ms <ms>] [--deadline-ms <epoch ms>] [--kill-grace-ms <ms>] [--lease-fd <fd>]
//                    [--started-file <path>] [--stdout] [--stderr] [--quiet] [--notice-after-ms <ms> --notice <text>]
//                    [--stop-file <path>] -- <command> [args...]
//
// install-agents.sh runs the Node steps of a rollback through this: a host
// CLI's `mcp remove` or `mcp get`, and the runtime reference check and prune.
// It runs the host CLI calls of an apply through it too (#691, #640), so a
// host CLI that never answers cannot stall the install.
// During a rollback the shell ignores repeat signals, but Node resets ignored
// signals other than PIPE and XFSZ to their defaults at startup, so a second
// Ctrl-C, or Setup's cancel, sent to the installer's process group would
// otherwise stop such a step partway.
//
// · This process ignores HUP, INT, QUIT, ALRM, TERM and XCPU from its first
//   statement on, so those signals cannot stop it while it waits. Node has
//   already reset them by then: a signal that lands while Node is still
//   starting ends this process before it has started anything, with status
//   128 + that signal, and the caller may simply run it again.
// · A command killed by one of those signals ends this process with the same
//   status. --started-file tells the two apart (#214): once this process
//   ignores those signals, and before it starts anything, it creates that
//   file, which must not exist yet. One of those statuses with no file means
//   nothing was started; with the file, the command may have run. If the
//   file cannot be created, nothing is started and the status is 126.
// · It starts a guard, this same script with --guard, detached: in a session
//   of its own, which no signal sent to the caller's process group reaches,
//   not even the SIGKILL Setup sends 10 s after a cancel. The guard starts the
//   command detached too, in a session and process group of its own.
// · The guard waits at most --timeout-ms (default 30000), and never past
//   --deadline-ms, a time in milliseconds since the epoch read from the
//   guard's own clock (a guard that starts at or after it starts nothing and
//   exits 124). Then it sends SIGTERM to the command's process group, SIGKILL
//   --kill-grace-ms later (default 2000), and exits 124.
//   The bound holds even when this process and its caller have been killed.
//   --quiet leaves out that stop report, for a caller that words its own.
//   --notice-after-ms and --notice print the text on stderr once, when the
//   command is still running after that long, so a wait is never silent.
//   --stop-file names a file the guard watches: once it exists, the guard
//   stops the command like a timeout would (TERM, then KILL) and exits 124.
//   The caller makes it to cancel a step it holds a lock for, by file and not
//   by process id, because the guard is in a session its caller cannot signal.
// · The command never gets this process's stdin, stdout or stderr, so it
//   cannot keep a reader's pipe open after the caller has gone. Its stdin,
//   stdout and stderr are /dev/null; with --stdout, its stdout is relayed
//   back through the guard and this process instead, and with --stderr its
//   stderr is relayed the same way. --lease-fd hands that
//   one descriptor (the setup lock) to the guard and the command, so the
//   lock is held until both have ended.
// · Otherwise it exits with the command's status: its exit code, or 128 + the
//   signal that ended it. 125 means bad usage, 126 that the command could not
//   be started, 127 that it was not found.
//
// POSIX only; Node core only.
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync, writeSync } from 'node:fs'
import { constants } from 'node:os'
import { fileURLToPath } from 'node:url'

for (const signal of ['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGALRM', 'SIGTERM', 'SIGXCPU']) {
  process.on(signal, () => {})
}

const EXIT_TIMEOUT = 124
const EXIT_USAGE = 125
const EXIT_CANNOT_RUN = 126
const EXIT_NOT_FOUND = 127
const DEFAULT_TIMEOUT_MS = 30_000
// setTimeout's own ceiling; a longer delay would fire at once.
const MAX_TIMEOUT_MS = 2_147_483_647 - 10_000
const KILL_GRACE_MS = 2_000
const STOP_POLL_MS = 50
// After SIGKILL, how long the guard waits for the command's output to close
// before giving up on it: something it started may have left its group.
const CLOSE_GRACE_MS = 1_000
// The guard always ends within its bound plus the two graces above; this
// further margin only protects the caller from a guard that does not.
const GUARD_GRACE_MS = 5_000

function writeAll(fd, bytes) {
  let offset = 0
  try {
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset)
  } catch {
    // Whoever was reading has gone.
  }
}

// Synchronous, so a message is never lost to the process.exit() that follows.
function report(message) {
  writeAll(2, Buffer.from(`run-isolated: ${message}\n`))
}

function fail(status, message) {
  report(message)
  process.exit(status)
}

function parseOptions(argv) {
  const options = {
    guard: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    deadlineMs: null,
    killGraceMs: KILL_GRACE_MS,
    leaseFd: null,
    startedFile: null,
    relayStdout: false,
    relayStderr: false,
    quiet: false,
    noticeAfterMs: null,
    notice: null,
    stopFile: null,
    command: [],
  }
  let index = 0
  while (index < argv.length && argv[index] !== '--') {
    const flag = argv[index]
    const value = argv[index + 1] ?? ''
    if (flag === '--stdout' || flag === '--stderr' || flag === '--quiet' || flag === '--guard') {
      if (flag === '--stdout') options.relayStdout = true
      else if (flag === '--stderr') options.relayStderr = true
      else if (flag === '--quiet') options.quiet = true
      else options.guard = true
      index += 1
    } else if (flag === '--notice-after-ms' && /^[1-9][0-9]*$/.test(value) && Number(value) <= MAX_TIMEOUT_MS) {
      options.noticeAfterMs = Number(value)
      index += 2
    } else if (flag === '--notice' && value !== '') {
      options.notice = value
      index += 2
    } else if (flag === '--stop-file' && value !== '') {
      options.stopFile = value
      index += 2
    } else if (flag === '--timeout-ms' && /^[1-9][0-9]*$/.test(value) && Number(value) <= MAX_TIMEOUT_MS) {
      options.timeoutMs = Number(value)
      index += 2
    } else if (flag === '--deadline-ms' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))) {
      options.deadlineMs = Number(value)
      index += 2
    } else if (flag === '--kill-grace-ms' && /^[1-9][0-9]*$/.test(value) && Number(value) <= KILL_GRACE_MS) {
      options.killGraceMs = Number(value)
      index += 2
    } else if (flag === '--lease-fd' && /^[1-9][0-9]*$/.test(value) && Number(value) > 2 && Number(value) < 1024) {
      options.leaseFd = Number(value)
      index += 2
    } else if (flag === '--started-file' && value !== '') {
      options.startedFile = value
      index += 2
    } else {
      fail(EXIT_USAGE, `invalid option: ${flag}\nusage: run-isolated.mjs [--timeout-ms <ms>] [--deadline-ms <epoch ms>] [--kill-grace-ms <ms>] [--lease-fd <fd>] [--started-file <path>] [--stdout] [--stderr] [--quiet] [--notice-after-ms <ms> --notice <text>] [--stop-file <path>] -- <command> [args...]`)
    }
  }
  if ((options.noticeAfterMs === null) !== (options.notice === null)) {
    fail(EXIT_USAGE, '--notice-after-ms and --notice go together')
  }
  options.command = argv.slice(index + 1)
  if (argv[index] !== '--' || options.command.length === 0 || options.command[0] === '') {
    fail(EXIT_USAGE, 'missing -- <command>')
  }
  return options
}

function statusOf(code, signal) {
  if (code !== null) return code >= 0 ? code : EXIT_CANNOT_RUN
  return 128 + (constants.signals[signal] ?? 0)
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
  } catch {
    // The whole group is gone already.
  }
}

// Starts a detached child whose stdin is /dev/null and whose stdout and
// stderr are either a pipe back to this process or /dev/null, never this
// process's own. Only the lease descriptor is handed on.
function startDetached(file, args, { stdout, stderr, leaseFd }) {
  const stdio = ['ignore', stdout, stderr]
  if (leaseFd !== null) {
    while (stdio.length < leaseFd) stdio.push('ignore')
    stdio[leaseFd] = leaseFd
  }
  return spawn(file, args, { detached: true, stdio })
}

function collect(stream) {
  const chunks = []
  stream?.on('data', (chunk) => chunks.push(chunk))
  return () => Buffer.concat(chunks)
}

function runGuard({ timeoutMs, deadlineMs, killGraceMs, leaseFd, relayStdout, relayStderr, quiet, stopFile, command }) {
  const boundMs = deadlineMs === null ? timeoutMs : Math.min(timeoutMs, deadlineMs - Date.now())
  if (boundMs <= 0) process.exit(EXIT_TIMEOUT)
  let child
  try {
    child = startDetached(command[0], command.slice(1), {
      stdout: relayStdout ? 'pipe' : 'ignore',
      stderr: relayStderr ? 'pipe' : 'ignore',
      leaseFd,
    })
  } catch (error) {
    fail(EXIT_CANNOT_RUN, `could not start ${command[0]}: ${error.message}`)
  }
  const output = collect(child.stdout)
  const errors = collect(child.stderr)
  let timedOut = false
  let finished = false
  const timers = []
  const finish = (status) => {
    if (finished) return
    finished = true
    for (const timer of timers) clearTimeout(timer)
    writeAll(1, output())
    writeAll(2, errors())
    process.exit(status)
  }
  const stopCommand = () => {
    if (timedOut) return
    timedOut = true
    signalGroup(child.pid, 'SIGTERM')
    timers.push(setTimeout(() => {
      signalGroup(child.pid, 'SIGKILL')
      timers.push(setTimeout(() => finish(EXIT_TIMEOUT), CLOSE_GRACE_MS))
    }, killGraceMs))
  }

  timers.push(setTimeout(() => {
    if (!quiet) report(`${command[0]} did not finish within ${boundMs} ms; stopping it`)
    stopCommand()
  }, boundMs))
  if (stopFile !== null) {
    timers.push(setInterval(() => {
      if (existsSync(stopFile)) stopCommand()
    }, STOP_POLL_MS))
  }

  child.on('error', (error) => {
    report(`could not start ${command[0]}: ${error.message}`)
    finish(error.code === 'ENOENT' ? EXIT_NOT_FOUND : EXIT_CANNOT_RUN)
  })
  const ended = (code, signal) => {
    if (timedOut) {
      // Anything the command started that is still in its group goes too.
      signalGroup(child.pid, 'SIGKILL')
      finish(EXIT_TIMEOUT)
    } else {
      finish(statusOf(code, signal))
    }
  }
  child.on('close', ended)
  // A background process the command left holding its output must not keep
  // the step open: once the command has exited, its pipes get one grace.
  child.on('exit', (code, signal) => timers.push(setTimeout(() => ended(code, signal), CLOSE_GRACE_MS)))
}

function runFront({ timeoutMs, deadlineMs, killGraceMs, leaseFd, relayStdout, relayStderr, quiet, noticeAfterMs, notice, stopFile, startedFile, command }) {
  const args = [...process.execArgv, fileURLToPath(import.meta.url), '--guard', '--timeout-ms', String(timeoutMs)]
  if (relayStdout) args.push('--stdout')
  if (relayStderr) args.push('--stderr')
  if (quiet) args.push('--quiet')
  if (stopFile !== null) args.push('--stop-file', stopFile)
  if (deadlineMs !== null) args.push('--deadline-ms', String(deadlineMs))
  args.push('--kill-grace-ms', String(killGraceMs))
  if (leaseFd !== null) args.push('--lease-fd', String(leaseFd))
  args.push('--', ...command)
  if (startedFile !== null) {
    try {
      writeFileSync(startedFile, '', { flag: 'wx', mode: 0o600 })
    } catch (error) {
      fail(EXIT_CANNOT_RUN, `could not create its start marker: ${error.message}`)
    }
  }
  let guard
  try {
    guard = startDetached(process.execPath, args, {
      stdout: relayStdout ? 'pipe' : 'ignore',
      stderr: 'pipe',
      leaseFd,
    })
  } catch (error) {
    fail(EXIT_CANNOT_RUN, `could not start its guard: ${error.message}`)
  }
  const output = collect(guard.stdout)
  const errors = collect(guard.stderr)
  let finished = false
  const finish = (status) => {
    if (finished) return
    finished = true
    clearTimeout(fallback)
    clearTimeout(noticeTimer)
    writeAll(1, output())
    writeAll(2, errors())
    process.exit(status)
  }
  const fallback = setTimeout(() => {
    signalGroup(guard.pid, 'SIGKILL')
    report(`its guard did not end ${GUARD_GRACE_MS} ms after the ${timeoutMs} ms bound; stopped it`)
    finish(EXIT_TIMEOUT)
  }, timeoutMs + KILL_GRACE_MS + CLOSE_GRACE_MS + GUARD_GRACE_MS)

  const noticeTimer = notice === null ? null : setTimeout(() => writeAll(2, Buffer.from(`${notice}\n`)), noticeAfterMs)

  guard.on('error', (error) => {
    report(`could not start its guard: ${error.message}`)
    finish(EXIT_CANNOT_RUN)
  })
  guard.on('close', (code, signal) => finish(statusOf(code, signal)))
}

const options = parseOptions(process.argv.slice(2))
if (options.guard) runGuard(options)
else runFront(options)
