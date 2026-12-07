const { existsSync } = require('node:fs')
const { homedir } = require('node:os')
const { isAbsolute, join } = require('node:path')
const { spawn } = require('node:child_process')

// `hooks` (#206) moves Claude's hooks with an INSTALLED runtime's own hook
// installer, and `prune-runtimes` (#294) removes the runtimes nothing uses
// with the app's own runtime payload; every other target is an agent install.
const TARGETS = new Set(['all', 'claude', 'copilot', 'opencode', 'hooks', 'prune-runtimes'])
// The targets that run a runtime's own script, in runtime mode, with no
// runtime arguments; every other runs install-agents.sh.
const RUNTIME_SCRIPTS = Object.freeze({ hooks: 'install-hooks.sh', 'prune-runtimes': 'prune-runtimes.sh' })
const SUPPORTED_PLATFORMS = new Set(['darwin', 'linux'])
const RUNTIME_MANIFEST = 'runtime-manifest.json'
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/i
const DEFAULT_MAX_OUTPUT = 64 * 1024
const DEFAULT_TIMEOUT_MS = 120_000
const FORCE_KILL_MS = 10_000

function setupResult(target, output) {
  return {
    ok: false,
    exitCode: null,
    output,
    target: String(target),
    timedOut: false,
    cancelled: false,
  }
}

function installerPath(repoRoot, target) {
  return join(repoRoot, 'scripts', Object.hasOwn(RUNTIME_SCRIPTS, target) ? RUNTIME_SCRIPTS[target] : 'install-agents.sh')
}

function installerEnv(env) {
  const home = env.HOME || homedir()
  const extra = [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
  ]
  return { ...env, PATH: [...extra, env.PATH || ''].filter(Boolean).join(':') }
}

function validatedOperation(operation, platform) {
  const target = operation?.target
  if (!TARGETS.has(target)) {
    return { error: setupResult(target, `Invalid setup target: ${String(target)}`) }
  }
  if (!SUPPORTED_PLATFORMS.has(platform)) {
    return { error: setupResult(target, `Agent Inbox Setup is unsupported on ${platform}.`) }
  }

  const repoRoot = operation?.repoRoot
  if (typeof repoRoot !== 'string' || !isAbsolute(repoRoot)) {
    return { error: setupResult(target, 'Invalid Setup repository root.') }
  }
  const script = installerPath(repoRoot, target)
  if (!existsSync(script)) {
    return { error: setupResult(target, `Installer not found at ${script}`) }
  }

  const runtime = operation?.runtime
  if (target === 'hooks') {
    // Its installer bakes its own bin/node and dist/hook-cli.js into Claude's
    // settings, so it runs only from an installed runtime, in runtime mode.
    if (runtime !== null || !existsSync(join(repoRoot, RUNTIME_MANIFEST))) {
      return { error: setupResult(target, 'Claude hooks move only from an installed runtime.') }
    }
  } else if (target === 'prune-runtimes') {
    // It runs on its runtime's own Node and helpers, and keeps that runtime.
    if (runtime !== null || !existsSync(join(repoRoot, RUNTIME_MANIFEST))) {
      return { error: setupResult(target, 'Setup removes runtimes only with a release build\'s verified runtime.') }
    }
  } else if (runtime !== null) {
    if (
      !runtime ||
      typeof runtime !== 'object' ||
      typeof runtime.sourceRoot !== 'string' ||
      !isAbsolute(runtime.sourceRoot) ||
      typeof runtime.manifestDigest !== 'string' ||
      !DIGEST_RE.test(runtime.manifestDigest)
    ) {
      return { error: setupResult(target, 'Invalid runtime source or manifest digest.') }
    }
  }

  return { target, repoRoot, script, runtime }
}

function createSetupProcessRunner({
  platform = process.platform,
  env = process.env,
  maxOutput = DEFAULT_MAX_OUTPUT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  spawnImpl = spawn,
  killImpl = process.kill.bind(process),
} = {}) {
  return Object.freeze({
    id: 'posix-shell-v1',
    async start(operation, { onCancel = () => {} } = {}) {
      const validated = validatedOperation(operation, platform)
      if (validated.error) return validated.error

      const { target, repoRoot, script, runtime } = validated
      const runtimeArgs = runtime === null
        ? []
        : [
            '--runtime-source',
            runtime.sourceRoot,
            '--runtime-digest',
            runtime.manifestDigest,
          ]
      // Never --force, --replace-existing or --uninstall: the runtime's
      // installer replaces only Setup runtimes' hooks and refuses beside any
      // other. --move-only makes it refuse, under the setup lock, where no
      // Setup runtime's hooks are there to move: Setup never adds a fresh set.
      // The prune (#294) takes nothing but --apply: it decides what to remove
      // itself, under the setup lock, and never from a list the caller names.
      const argv = target === 'hooks'
        ? [script, '--apply', '--move-only']
        : target === 'prune-runtimes'
          ? [script, '--apply']
          : [script, '--apply', '--target', target, ...runtimeArgs]

      return new Promise((resolveResult) => {
        let output = ''
        let truncated = false
        let timedOut = false
        let cancelled = false
        let settled = false
        let terminating = false
        let timer = null
        let forceTimer = null
        const append = (chunk) => {
          output += String(chunk)
          if (output.length > maxOutput) {
            output = output.slice(-maxOutput)
            truncated = true
          }
        }
        const finish = (exitCode, extra = '') => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          clearTimeout(forceTimer)
          if (extra) append(extra)
          resolveResult({
            ok: exitCode === 0 && !timedOut,
            exitCode,
            output: `${truncated ? '[output truncated]\n' : ''}${output}`.trim(),
            target,
            timedOut,
            cancelled,
          })
        }

        let child
        try {
          child = spawnImpl('/bin/bash', argv, {
            cwd: repoRoot,
            detached: true,
            env: installerEnv(env),
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        } catch (err) {
          finish(null, `Could not start installer: ${err.message}`)
          return
        }
        child.stdout?.on('data', append)
        child.stderr?.on('data', append)
        child.on('error', (err) => finish(null, `\nCould not start installer: ${err.message}`))
        child.on('close', (code) => finish(code))
        const terminate = (reason, timeout = false) => {
          if (settled || terminating) return
          terminating = true
          timedOut = timeout
          cancelled = !timeout
          append(`\n${reason}`)
          try {
            killImpl(-child.pid, 'SIGTERM')
          } catch {
            child.kill('SIGTERM')
          }
          forceTimer = setTimeout(() => {
            try {
              killImpl(-child.pid, 'SIGKILL')
            } catch {
              child.kill('SIGKILL')
            }
            finish(null)
          }, FORCE_KILL_MS)
        }
        onCancel(() => terminate('Installer cancelled because Agent Inbox is closing.'))
        timer = setTimeout(() => terminate(`Installer timed out after ${timeoutMs}ms.`, true), timeoutMs)
      })
    },
  })
}

module.exports = { createSetupProcessRunner }
