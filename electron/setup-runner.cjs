const { existsSync, lstatSync, readFileSync, realpathSync } = require('node:fs')
const { homedir } = require('node:os')
const { isAbsolute, join, resolve, sep } = require('node:path')
const { runTrustedSetup } = require('./setup-core.cjs')
const { createSetupProcessRunner } = require('./setup-process.cjs')
const { POSIX_SETUP_RUNTIME_KEYS } = require('./runtime-targets.cjs')
const {
  EXPECTED_NODE_MAJOR,
  EXPECTED_NODE_MODULES_ABI,
  EXPECTED_PRODUCT,
  REQUIRED_ENTRYPOINTS,
  REQUIRED_FILES,
  verifyRuntimePayload,
} = require('./runtime-verify.cjs')

// `hooks` (#206) moves Claude's hooks with the installed copy of this
// release's runtime: see installedRuntime() below. `prune-runtimes` (#294)
// removes the runtimes nothing uses, with this release's verified payload.
const TARGETS = new Set(['all', 'claude', 'copilot', 'opencode', 'hooks', 'prune-runtimes'])
const TARGET_NAMES = Object.freeze([...TARGETS])
const HOOKS_REQUIRED_FILES = Object.freeze([...REQUIRED_FILES, 'scripts/install-hooks.sh'])
const PRUNE_REQUIRED_FILES = Object.freeze([...REQUIRED_FILES, 'scripts/prune-runtimes.sh'])
// A driven session (#412 step 3) runs this release's installed runtime's driver,
// which must understand launch spec v1: launch-spec.js ships with it.
const DRIVER_REQUIRED_FILES = Object.freeze([...REQUIRED_FILES, 'dist/driver-cli.js', 'dist/launch-spec.js'])

// Setup is available only for the six targets handled by the fixed-purpose
// POSIX shell adapter. Selection is STRICT `${process.platform}-${process.arch}`
// only: never uname, cross-architecture fallback, or Windows execution.
const RUNTIME_KEYS = new Set(POSIX_SETUP_RUNTIME_KEYS)
const RELEASE_KEYS = POSIX_SETUP_RUNTIME_KEYS
const DIGEST_RE = /^(sha256:)?[0-9a-f]{64}$/i
// the path segment macOS runs a quarantined app from (as update-install-macos.cjs checks)
const TRANSLOCATION = '/AppTranslocation/'

function runtimeKey(platform, arch) {
  return `${platform}-${arch}`
}

/** Read setup-info.json fail-open — a missing or corrupt file is simply "no info". */
function readSetupInfo(appRoot) {
  const bakedPath = join(appRoot, 'setup-info.json')
  if (!existsSync(bakedPath)) return null
  try {
    const raw = JSON.parse(readFileSync(bakedPath, 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  } catch {
    return null
  }
}

function normalizeDigest(digest) {
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) return null
  return digest.replace(/^sha256:/i, '').toLowerCase()
}

function nodeMajor(version) {
  const match = typeof version === 'string' ? /^v?(\d+)\.\d+\.\d+(?:[-+].*)?$/.exec(version) : null
  return match ? Number(match[1]) : null
}

/**
 * Select and verify the EXACT runtime payload DIRECTORY for this host from a
 * release `setup-info.json` (issue #74). Every failure mode returns a
 * distinct `reason` instead of silently falling back to something else:
 *
 *   - 'no-release-payloads' — this is a dev/legacy bundle (no `runtimePayloads`
 *     map at all); callers should fall back to the dev-checkout path untouched.
 *   - 'unsupported-platform' — this host's `${platform}-${arch}` key is not
 *     one of the four POSIX Setup architectures. No `uname` or arch fallback.
 *   - 'missing-payload' — the map exists but has no entry for this key.
 *   - 'invalid-path' — the payload's `path` is absolute, empty, or contains a
 *     `..` traversal segment.
 *   - 'invalid-digest' — the payload's `digest` is not a well-formed SHA-256.
 *   - 'not-found' — nothing exists at the resolved path.
 *   - 'unreadable' — the payload directory entry cannot be read (EACCES,
 *     ENOTDIR, ELOOP): never treated as absent.
 *   - 'not-contained' — the resolved (or its REAL, symlink-followed) path
 *     escapes `appRoot` — including a symlinked payload directory used to
 *     point outside the app bundle.
 *   - 'symlinked-payload' — the payload directory entry itself (or its
 *     `runtime-manifest.json`) is a symlink. Rejected outright, regardless of
 *     where it resolves — a real directory is required, never a link to one.
 *   - 'not-a-directory' — the resolved path exists but is not a directory.
 *   - 'missing-manifest' — no `runtime-manifest.json` inside the directory.
 *   - 'invalid-manifest' — the manifest is not parseable JSON, or is missing
 *     the `platform`/`arch` fields this function needs to validate.
 *   - 'digest-mismatch' — the manifest file's actual SHA-256 does not match
 *     the digest baked into `setup-info.json`.
 *   - 'manifest-mismatch' — the manifest's own `platform`/`arch` do not match
 *     the `${platform}-${arch}` key it was selected under.
 *   - 'payload-integrity' — a manifested file is missing/tampered, its mode
 *     changed, an extra file or symlink exists, or the file list/digest/runtime
 *     identity cannot be re-derived exactly.
 *   - 'missing-installer' — the payload directory has no
 *     `scripts/install-agents.sh` to run.
 *
 * On success, `path` is the verified runtime payload DIRECTORY (never a single
 * file) — the same directory a release install both runs its installer from
 * and reports back to `electron/main.cjs` as the repoRoot/script root.
 */
function selectRuntimePayload({
  appRoot,
  platform = process.platform,
  arch = process.arch,
  info = readSetupInfo(appRoot),
} = {}) {
  const key = runtimeKey(platform, arch)
  const payloads = info && typeof info === 'object' ? info.runtimePayloads : null
  if (!payloads || typeof payloads !== 'object') {
    return { ok: false, reason: 'no-release-payloads', key }
  }
  if (!RUNTIME_KEYS.has(key)) {
    return { ok: false, reason: 'unsupported-platform', key }
  }
  const payload = payloads[key]
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'missing-payload', key }
  }
  const packageVersion = typeof info.version === 'string' && info.version.trim() ? info.version : null
  if (!packageVersion) return { ok: false, reason: 'invalid-release-identity', key }

  const relPath = payload.path
  if (typeof relPath !== 'string' || !relPath || isAbsolute(relPath)) {
    return { ok: false, reason: 'invalid-path', key }
  }
  if (relPath.split(/[\\/]+/).some((segment) => segment === '..')) {
    return { ok: false, reason: 'invalid-path', key }
  }

  const digest = normalizeDigest(payload.digest)
  if (!digest) {
    return { ok: false, reason: 'invalid-digest', key }
  }

  let realRoot
  try {
    realRoot = realpathSync(appRoot)
  } catch {
    return { ok: false, reason: 'not-found', key }
  }
  const root = resolve(appRoot)
  const resolved = resolve(appRoot, relPath)
  if (resolved !== root && !resolved.startsWith(root + sep)) {
    return { ok: false, reason: 'not-contained', key }
  }
  if (!existsSync(resolved)) {
    return { ok: false, reason: 'not-found', key }
  }
  // The payload directory ENTRY itself must not be a symlink — rejected
  // outright regardless of where it resolves, never merely trusted because
  // the pre-symlink join looked contained.
  let topStat
  try {
    topStat = lstatSync(resolved)
  } catch {
    return { ok: false, reason: 'not-found', key }
  }
  if (topStat.isSymbolicLink()) {
    return { ok: false, reason: 'symlinked-payload', key }
  }

  let realResolved
  try {
    realResolved = realpathSync(resolved)
  } catch {
    return { ok: false, reason: 'not-found', key }
  }
  // Containment is checked on the REAL path too — this is what catches an
  // ancestor symlink (not the payload entry itself) that escapes appRoot.
  if (realResolved !== realRoot && !realResolved.startsWith(realRoot + sep)) {
    return { ok: false, reason: 'not-contained', key }
  }
  let verified
  try {
    verified = verifyRuntimePayload({
      root: realResolved,
      expectedManifestDigest: `sha256:${digest}`,
      expectedPlatform: platform,
      expectedArch: arch,
      expectedProduct: EXPECTED_PRODUCT,
      expectedPackageVersion: packageVersion,
      expectedNodeMajor: EXPECTED_NODE_MAJOR,
      expectedNodeModulesAbi: EXPECTED_NODE_MODULES_ABI,
      requiredEntrypoints: REQUIRED_ENTRYPOINTS,
      requiredFiles: REQUIRED_FILES,
    })
  } catch (err) {
    return { ok: false, reason: err?.code ?? 'payload-integrity', key }
  }

  if (!existsSync(installerPath(realResolved))) {
    return { ok: false, reason: 'missing-installer', key }
  }

  return {
    ok: true,
    key,
    path: realResolved,
    relativePath: relPath,
    digest: `sha256:${digest}`,
    manifest: verified.manifest,
    packageVersion,
    product: EXPECTED_PRODUCT,
    nodeMajor: EXPECTED_NODE_MAJOR,
    nodeModulesAbi: EXPECTED_NODE_MODULES_ABI,
  }
}

function installerPath(repoRoot) {
  return join(repoRoot, 'scripts', 'install-agents.sh')
}

function installerRepoRoot(appRoot) {
  const bakedPath = join(appRoot, 'setup-info.json')
  if (existsSync(bakedPath)) {
    try {
      const root = JSON.parse(readFileSync(bakedPath, 'utf8')).repoRoot
      if (typeof root === 'string' && isAbsolute(root) && existsSync(installerPath(root))) {
        return resolve(root)
      }
    } catch {
      // Fall through to the development checkout.
    }
  }
  return existsSync(installerPath(appRoot)) ? resolve(appRoot) : null
}

function isTrustedSetupSender(senderUrl, viewerUrl) {
  try {
    return new URL(senderUrl).origin === new URL(viewerUrl).origin
  } catch {
    return false
  }
}

function canRunSetup(senderUrl, viewerUrl, senderId, authorizedWebContentsId) {
  return Number.isInteger(senderId) &&
    senderId === authorizedWebContentsId &&
    isTrustedSetupSender(senderUrl, viewerUrl)
}

function setupFailure(target, output) {
  return { ok: false, exitCode: null, output, target, timedOut: false, cancelled: false }
}

// Where the installers put runtimes, from the environment they run with:
// install-agents.sh and install-hooks.sh both read
// ${AGENT_INBOX_RUNTIME_ROOT:-$HOME/.agent-inbox/runtime}.
function setupRuntimeRoot(env) {
  const configured = env.AGENT_INBOX_RUNTIME_ROOT
  if (configured) return isAbsolute(configured) ? configured : null
  return join(env.HOME || homedir(), '.agent-inbox', 'runtime')
}

/**
 * The installed copy of the runtime the trusted core just verified (#206):
 * <runtimeRoot>/<runtimeId>, re-verified against the same signed manifest
 * digest, file list, hashes and modes immediately before its own
 * install-hooks.sh runs. That installer writes ITS directory's bin/node and
 * dist/hook-cli.js into Claude's settings, so it never runs from the app
 * bundle, whose payload the next app update replaces.
 */
function installedRuntime({ runtimeRoot, operation, host }) {
  const target = operation.target
  if (runtimeRoot === null) {
    return { error: setupFailure(target, 'Claude hooks were not moved: AGENT_INBOX_RUNTIME_ROOT must be an absolute path.') }
  }
  const dir = join(runtimeRoot, operation.runtimeId)
  try {
    const { manifest } = verifyRuntimePayload({
      root: dir,
      expectedManifestDigest: operation.manifestDigest,
      expectedPlatform: host.platform,
      expectedArch: host.arch,
      expectedProduct: EXPECTED_PRODUCT,
      expectedPackageVersion: operation.packageVersion,
      expectedNodeMajor: EXPECTED_NODE_MAJOR,
      expectedNodeModulesAbi: EXPECTED_NODE_MODULES_ABI,
      requiredEntrypoints: REQUIRED_ENTRYPOINTS,
      requiredFiles: HOOKS_REQUIRED_FILES,
    })
    if (manifest.runtimeId !== operation.runtimeId) throw new Error('runtime id mismatch')
  } catch (err) {
    return {
      error: setupFailure(target, absentOrUnreadable(err)
        ? `Claude hooks were not moved: this app's v${operation.packageVersion} runtime is not installed yet.`
        : `Claude hooks were not moved: the installed v${operation.packageVersion} runtime failed integrity verification.`),
    }
  }
  return { dir }
}

// A runtime folder that is not there, or whose entry cannot be read (EACCES,
// ENOTDIR, ELOOP): reported with the same "not installed yet" copy, but only
// `not-found` lets a driver fall back to the bundle (#435).
function absentOrUnreadable(err) {
  return err?.code === 'not-found' || err?.code === 'unreadable'
}

function hasDriverSelection(selection) {
  return Boolean(selection && selection.ok === true && selection.manifest && typeof selection.manifest.runtimeId === 'string')
}

// `dir` is exactly this release's runtime, re-verified against the signed
// manifest digest with the driver and launch spec v1 required; throws otherwise.
function verifyDriverRuntime(dir, { selection, platform, arch, verify }) {
  const { manifest } = verify({
    root: dir,
    expectedManifestDigest: selection.digest,
    expectedPlatform: platform,
    expectedArch: arch,
    expectedProduct: EXPECTED_PRODUCT,
    expectedPackageVersion: selection.packageVersion,
    expectedNodeMajor: EXPECTED_NODE_MAJOR,
    expectedNodeModulesAbi: EXPECTED_NODE_MODULES_ABI,
    requiredEntrypoints: REQUIRED_ENTRYPOINTS,
    requiredFiles: DRIVER_REQUIRED_FILES,
  })
  if (manifest.runtimeId !== selection.manifest.runtimeId) throw new Error('runtime id mismatch')
  return { node: join(dir, 'bin', 'node'), entry: join(dir, 'dist', 'driver-cli.js') }
}

/**
 * The driver of a driven session (#412 step 3, design §8): the installed copy
 * of THIS release's runtime, <runtimeRoot>/<runtimeId>, re-verified against the
 * signed manifest digest (as `hooks` is, #206) and required to carry the driver
 * and launch spec v1. Its own bin/node and dist/driver-cli.js are the argv;
 * nothing else is ever run. A runtime not installed yet is marked
 * `notInstalled`, the one refusal driverRuntime() may answer from the bundle.
 */
function installedDriverRuntime({ runtimeRoot, selection, platform = process.platform, arch = process.arch, verify = verifyRuntimePayload }) {
  if (!hasDriverSelection(selection)) {
    return { error: 'This build of Agent Inbox has no verified runtime to run sessions with.' }
  }
  if (runtimeRoot === null) return { error: 'AGENT_INBOX_RUNTIME_ROOT must be an absolute path.' }
  try {
    return verifyDriverRuntime(join(runtimeRoot, selection.manifest.runtimeId), { selection, platform, arch, verify })
  } catch (err) {
    return absentOrUnreadable(err)
      ? {
          ...(err.code === 'not-found' ? { notInstalled: true } : {}),
          error: `This app's v${selection.packageVersion} runtime is not installed yet. Setup installs it only while it `
            + 'registers Claude Code or Copilot CLI to this app (Settings → Agents), never over a source checkout or a '
            + "custom registration. If your agents run from a checkout, start sessions from that checkout's own build: "
            + 'npm run build, then npm run electron.',
        }
      : { error: `The installed v${selection.packageVersion} runtime failed integrity verification: reinstall it from Settings → Agents.` }
  }
}

/**
 * The payload inside this app's own bundle (#435), the one Setup runs its
 * installers from: `selection.path`, still the real path it resolved to at
 * startup and not under App Translocation, whose mount goes when the app
 * quits and would take a detached driver with it. Re-verified against the
 * signed digest with the driver and launch spec v1 required. Fails closed.
 */
function bundledDriverRuntime({ selection, platform = process.platform, arch = process.arch, verify = verifyRuntimePayload }) {
  const dir = hasDriverSelection(selection) ? selection.path : null
  if (typeof dir !== 'string' || !isAbsolute(dir)) return { error: 'This app has no runtime of its own to run sessions from.' }
  let real = null
  try {
    real = realpathSync(dir)
  } catch { /* moved or gone: refused below */ }
  if (dir.includes(TRANSLOCATION) || (real !== null && real.includes(TRANSLOCATION))) {
    return {
      error: 'macOS is running this copy of Agent Inbox from a temporary location (App Translocation), so it cannot run '
        + 'sessions from its own runtime either: move Agent Inbox to the Applications folder and open it again.',
    }
  }
  if (real !== dir) {
    return { error: 'Agent Inbox moved since it started, so it cannot run sessions from its own runtime either: quit it and open it again.' }
  }
  try {
    return verifyDriverRuntime(dir, { selection, platform, arch, verify })
  } catch {
    return { error: "This app's own runtime failed integrity verification too: reinstall Agent Inbox." }
  }
}

/**
 * The driver runtime of a release app (#435): the installed runtime first;
 * on macOS only, when it is not installed at all (never when it is there but
 * fails verification), this app's own verified payload. A driver run from the
 * bundle pins nothing (locateRuntime() calls it `checkout`), and no prune
 * touches the bundle. Never on Linux, where an AppImage's payload is a mount
 * that goes away when the app quits.
 */
function driverRuntime({ runtimeRoot, selection, platform = process.platform, arch = process.arch, verify = verifyRuntimePayload }) {
  const installed = installedDriverRuntime({ runtimeRoot, selection, platform, arch, verify })
  if (!installed.notInstalled) return installed
  if (platform !== 'darwin') return { error: installed.error }
  const bundled = bundledDriverRuntime({ selection, platform, arch, verify })
  return bundled.error ? { error: `${installed.error} ${bundled.error}` } : bundled
}

function createReleaseSetupAdapter({
  repoRoot,
  runtimeRoot,
  processRunner,
}) {
  const host = Object.freeze({
    platform: process.platform,
    arch: process.arch,
    key: runtimeKey(process.platform, process.arch),
  })

  return Object.freeze({
    id: 'posix-shell-v1',
    host,
    releaseKeys: RELEASE_KEYS,
    targets: TARGET_NAMES,
    verify(request) {
      const { selection } = request
      if (realpathSync(selection.sourceRoot) !== realpathSync(repoRoot)) {
        throw new Error('runtime root mismatch')
      }
      const verified = verifyRuntimePayload({
        root: selection.sourceRoot,
        expectedManifestDigest: selection.manifestDigest,
        expectedPlatform: host.platform,
        expectedArch: host.arch,
        expectedProduct: EXPECTED_PRODUCT,
        expectedPackageVersion: selection.packageVersion,
        expectedNodeMajor: EXPECTED_NODE_MAJOR,
        expectedNodeModulesAbi: EXPECTED_NODE_MODULES_ABI,
        requiredEntrypoints: REQUIRED_ENTRYPOINTS,
        // the prune runs this payload's own script, so it must be one of its verified files
        requiredFiles: request.target === 'prune-runtimes' ? PRUNE_REQUIRED_FILES : REQUIRED_FILES,
      })
      const { manifest } = verified
      return {
        sourceRoot: selection.sourceRoot,
        manifestDigest: `sha256:${verified.manifestDigest}`,
        packageVersion: manifest.packageVersion,
        product: manifest.product,
        runtimeId: manifest.runtimeId,
        payloadDigest: manifest.payloadDigest,
        platform: manifest.platform,
        arch: manifest.arch,
        nodeMajor: nodeMajor(manifest.nodeVersion),
        nodeModulesAbi: manifest.nodeModulesAbi,
      }
    },
    start(operation, { onCancel }) {
      if (operation.target === 'hooks') {
        const installed = installedRuntime({ runtimeRoot, operation, host })
        if (installed.error) return Promise.resolve(installed.error)
        return processRunner.start({ repoRoot: installed.dir, target: 'hooks', runtime: null }, { onCancel })
      }
      // The verified payload's own prune-runtimes.sh, which keeps this
      // payload's runtime and decides everything else itself (#294).
      if (operation.target === 'prune-runtimes') {
        return processRunner.start({ repoRoot: operation.sourceRoot, target: 'prune-runtimes', runtime: null }, { onCancel })
      }
      return processRunner.start({
        repoRoot,
        target: operation.target,
        runtime: {
          sourceRoot: operation.sourceRoot,
          manifestDigest: operation.manifestDigest,
        },
      }, { onCancel })
    },
  })
}

/**
 * The one Setup install in flight, and whether the app has begun to quit
 * (#205 review). Once any quit begins — Cmd+Q, the menu, logout, the last
 * window closing, or an update restart — no install may start: one started
 * then can be killed halfway by the exit, after it removed a registration it
 * was about to replace and before it added the new one. So every path that
 * ends the app calls `beginQuit()` first. It refuses every later install, for
 * good, and cancels the running one, returning a promise (never rejecting)
 * that settles once nothing runs; it may be called again, as `before-quit`
 * fires again, and cancels and waits again while anything still runs.
 */
function createInstallGate() {
  let quitting = false
  let current = null
  return Object.freeze({
    quitting() {
      return quitting
    },
    /** True from the moment an install starts until its promise settles, either way. */
    running() {
      return current !== null
    },
    /**
     * Start one install, `start(onCancel)`, or refuse: 'quitting' once a quit
     * has begun, 'running' while another install runs. A refusal never calls
     * `start`.
     */
    run(start) {
      if (quitting) return { refused: 'quitting' }
      if (current) return { refused: 'running' }
      const entry = { cancel: null, promise: null }
      current = entry
      let started
      try {
        started = Promise.resolve(start((cancel) => { entry.cancel = cancel }))
      } catch (err) {
        started = Promise.reject(err)
      }
      entry.promise = started.finally(() => {
        if (current === entry) current = null
      })
      return { promise: entry.promise }
    },
    beginQuit() {
      quitting = true
      if (!current) return null
      current.cancel?.()
      return current.promise.then(() => undefined, () => undefined)
    },
  })
}

/**
 * Which grants — agent Setup, update installs and opening local files from
 * links (#300) — one window holds (#216). The
 * window is bound at its first main-frame navigation, because startup has just
 * proven that the viewer is the one this app started (`waitForOwnership()`).
 * Every later main-frame navigation, a reload included, revokes them all at once.
 * They come back only after that navigation commits to the viewer origin AND
 * `proveOwnership()` passes again. The proof starts after the commit, so it
 * covers the page the window has just loaded. A newer navigation, a renderer
 * crash or the window closing discards a proof still running; nothing binds
 * once the app has begun to quit (#205), and a closed window never binds again.
 * Electron starts a navigation (`did-start-navigation`) before main's
 * `will-navigate` handler may cancel it, so a navigation main cancels itself
 * (an external link or a dropped file or URL) would otherwise leave the page
 * still shown revoked until its next load: `navigationPrevented(url)` gives a
 * window that was bound when that navigation started its grants back.
 *
 * `setupAllowed()`, `updateAllowed()` and `filesAllowed()` (none by default)
 * say what this app may grant at all; when none holds, nothing is probed.
 * `apply({ setup, update, files })` sets the window's grants in main.
 * `settled()` waits out a proof still running, so a question about the grants
 * asked during a reload gets the settled answer.
 */
function createInstallBinding({
  viewerUrl, setupAllowed, updateAllowed, filesAllowed = () => false, launchAllowed = () => false, isQuitting, proveOwnership, apply,
}) {
  let loaded = false
  let closed = false
  let navigation = 0
  let awaitingCommit = null
  // the navigation awaiting its commit: its url and whether the page it would
  // leave held the grants
  let started = null
  let inFlight = null
  // whether the window's current document holds its grants (bound, not revoked)
  let bound = false
  const grants = () => ({
    setup: setupAllowed() === true,
    update: updateAllowed() === true,
    files: filesAllowed() === true,
    // driven sessions (#412 step 3): the owned viewer with the switch on
    launch: launchAllowed() === true && !isQuitting(),
  })
  const none = () => ({ setup: false, update: false, files: false, launch: false })
  const mayBind = (url) => !closed && !isQuitting() && isTrustedSetupSender(url, viewerUrl)

  function revoke() {
    navigation += 1
    awaitingCommit = null
    bound = false
    apply(none())
  }

  async function rebind(url, proving) {
    let proven = false
    try {
      proven = (await proveOwnership()) === true
    } catch {
      proven = false
    }
    if (!proven || proving !== navigation || !mayBind(url)) return false
    bound = true
    apply(grants())
    return true
  }

  return Object.freeze({
    /** A new document started loading in the main frame (`did-start-navigation`). */
    navigationStarted(url) {
      if (!loaded) {
        loaded = true
        if (mayBind(url)) {
          bound = true
          apply(grants())
        }
        return
      }
      const wasBound = bound
      revoke()
      awaitingCommit = navigation
      started = { navigation, url, wasBound }
    },
    /**
     * Main cancelled the navigation that just started at `url` (`will-navigate`'s
     * preventDefault), so the window still shows the page it showed before.
     * Gives that page back the grants it held, and only those: never after a
     * newer navigation, a crash, a close or once a quit has begun, and never to
     * a page that was not bound (one whose own re-proof was still running stays
     * revoked until its next load). Returns whether it bound the window again.
     */
    navigationPrevented(url) {
      if (!started || started.navigation !== navigation || awaitingCommit !== navigation || started.url !== url) return false
      const { wasBound } = started
      started = null
      if (!wasBound || closed || isQuitting()) return false
      awaitingCommit = null
      bound = true
      apply(grants())
      return true
    },
    /**
     * The main frame committed a new document at `url` (`did-navigate`).
     * Resolves true once the window is bound again; a proof that fails or
     * throws resolves false.
     */
    navigationCommitted(url) {
      if (awaitingCommit === null || awaitingCommit !== navigation) return Promise.resolve(false)
      awaitingCommit = null
      const wanted = grants()
      // the launch grant needs the owned viewer, as files do, so a window that
      // could hold it later (refresh) is re-proved whenever files are wanted
      if ((!wanted.setup && !wanted.update && !wanted.files && !wanted.launch) || !mayBind(url)) return Promise.resolve(false)
      const proof = rebind(url, navigation)
      inFlight = proof
      const done = () => {
        if (inFlight === proof) inFlight = null
      }
      proof.then(done, done)
      return proof
    },
    /** Resolves once no proof is in flight, its grants (if any) applied. Never rejects. */
    settled() {
      return inFlight === null ? Promise.resolve() : inFlight.then(() => undefined, () => undefined)
    },
    /**
     * A grant's condition changed (the driven-sessions switch, #412 step 3):
     * re-applies the grants to a window still bound to its proven document,
     * and never binds one that is not.
     */
    refresh() {
      if (bound && !closed && !isQuitting()) apply(grants())
    },
    /** The renderer crashed (`render-process-gone`); the window's next load may bind again. */
    rendererGone: revoke,
    /** The window closed: revoked for good. */
    closed() {
      closed = true
      revoke()
    },
  })
}

function runAgentInstall({
  repoRoot,
  target,
  runtimePayload = null,
  env,
  maxOutput,
  timeoutMs,
  spawnImpl,
  onCancel = () => {},
}) {
  const processRunner = createSetupProcessRunner({ env, maxOutput, timeoutMs, spawnImpl })
  if (!TARGETS.has(target)) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      output: `Invalid setup target: ${String(target)}`,
      target: String(target),
      timedOut: false,
      cancelled: false,
    })
  }
  const script = installerPath(repoRoot)
  if (!existsSync(script)) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      output: `Installer not found at ${script}`,
      target,
      timedOut: false,
      cancelled: false,
    })
  }

  if (runtimePayload === null) {
    // A checkout's hook installer would bake the checkout's own paths, and
    // Setup manages only its runtimes' hooks.
    if (target === 'hooks') {
      return Promise.resolve(setupFailure(target, "Setup moves Claude hooks only from a release build's verified runtime."))
    }
    // The prune runs on a verified runtime's own Node and keeps that runtime;
    // a checkout has neither (#294).
    if (target === 'prune-runtimes') {
      return Promise.resolve(setupFailure(target, "Setup removes runtimes only with a release build's verified runtime."))
    }
    return processRunner.start({
      repoRoot,
      target,
      runtime: null,
    }, { onCancel })
  }

  const digest = normalizeDigest(runtimePayload?.digest)
  const selection = {
    key: runtimePayload?.key,
    sourceRoot: runtimePayload?.path,
    manifestDigest: digest ? `sha256:${digest}` : runtimePayload?.digest,
    packageVersion: runtimePayload?.packageVersion,
  }
  const adapter = createReleaseSetupAdapter({
    repoRoot,
    runtimeRoot: setupRuntimeRoot(env ?? process.env),
    processRunner,
  })
  return runTrustedSetup({
    request: { target, selection },
    adapter,
    onCancel,
  })
}

module.exports = {
  canRunSetup,
  createInstallBinding,
  createInstallGate,
  driverRuntime,
  installedDriverRuntime,
  installerRepoRoot,
  isTrustedSetupSender,
  readSetupInfo,
  runAgentInstall,
  runtimeKey,
  selectRuntimePayload,
  setupRuntimeRoot,
}
