import { Hono } from 'hono'
import type { Context, Handler } from 'hono'
import type { IncomingMessage } from 'node:http'
import { createHash } from 'node:crypto'
import { closeSync, readFileSync, existsSync, fstatSync, openSync, readSync, readdirSync, lstatSync, realpathSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path'
import type Database from 'better-sqlite3'
import {
  listItems, listItemsPage, listOpenAsks, acknowledgeHandoff, resolveItem, dismissItem, annotateItem, replyItem, snoozeItem,
  stopItemWatch, stopBoardRowWatch, pinItem, pinBoardRow, listArchivedSummary, listArchivedPlans,
  listBoards, listBoardsWithBlockedRows, archiveBoard, unarchiveBoard, annotateBoardRow, snoozeBoardRow,
  markRowHandled, clearRowHandled, listActivity, listActivitySpans, listSourceLinks, listSharedFiles, defaultDbPath,
  closeProject, reopenProject, closedProjects, readSnapshotState, sameSnapshotState, listIssueEntities, listIssueSnapshots,
  listSessionMessages, sendSessionMessage, whileInScope, withdrawSessionMessage, validMessageId, validMessageText, MESSAGE_MAX_TEXT,
  listLaunches, launchForChat, getLaunch, launchView, launchDriverAlive, isLaunchAsk, requestLaunchStop, closeLostLaunch, getLaunchAsk, handOffForTerminal, withdrawLaunchHandOff,
  forgetLaunch, NotYoursError, upsertPerson, listPeople,
  answerLaunchAsk, listLaunchFolders, requestLaunchInterrupt, requestLaunchPark, listHostSessions,
  drawnProjectIcon, findProjectIconAgain, pickProjectIcon, projectIconDetails, projectIconRevisions, useProjectLetters,
} from './store.js'
import type { Activity, ExpectedAnswer, ResponseKind, SnapshotDomain, SnapshotReadState } from './store.js'
import { groupItems } from './group.js'
import { buildIssueGraph } from './issue-graph.js'
import { issueKeySets } from '../public/issue-key.js'
import { hooksSettingsBlock } from './hook.js'
import { agentConfigFiles, readAgentHosts, readCliShim, registeredRuntimeVersion } from './agent-hosts.js'
import type { AgentHosts, CliShim, HostRegistration, RuntimeVerifier } from './agent-hosts.js'
import { agentsTold } from './agents-told.js'
import { readLogs } from './logs.js'
import { measureRuntime, meshDirsOf, readRuntimes, referenceFiles } from './runtime-inventory.js'
import type { RuntimeInventory, RuntimeMeasure, RuntimeMeasurer } from './runtime-inventory.js'
import { buildStamp, readBakedInfo } from './stamp.js'
import type { BakedInfo, BuildStamp } from './stamp.js'
import { AGENT_INBOX_VERSION } from './version.js'
import type { MeshAgents } from './mesh-agents.js'
import { chatsResponse, claudeProjectOf, copilotProjectOf, createChatIndex } from './chat-index.js'
import type { ChatIndex } from './chat-index.js'
import { sharedChatUsageThread } from './chat-usage-thread.js'
import type { ChatUsage, ChatUsageCounter, UsageTimeline, UsageTimelineProject } from './chat-usage.js'
import type { ToolTimeline } from './copilot-usage.js'
import { isChatId } from './chat-parse.js'
import { readPlace } from './session-place.js'
import { sharedLocationRoutes } from './shared-location.js'
import { guestScope, readBody, sharedCallRoutes } from './shared-calls.js'
import type { SharedGuest } from './shared-calls.js'
import type { SharedLocation } from './shared-location.js'
import { opencodeLinks } from './opencode-sessions.js'
import type { OpencodeSessionReader } from './opencode-sessions.js'
import { etagMatches } from './http-tags.js'
import { checkPicture } from './project-icons.js'
import type { IconSearch } from './project-icons.js'

const require = createRequire(import.meta.url)
const {
  EXPECTED_NODE_MAJOR,
  EXPECTED_NODE_MODULES_ABI,
  EXPECTED_PRODUCT,
  MANIFEST_FILE,
  REQUIRED_ENTRYPOINTS,
  REQUIRED_FILES,
  verifyRuntimePayload,
} = require('../electron/runtime-verify.cjs') as {
  EXPECTED_NODE_MAJOR: number
  EXPECTED_NODE_MODULES_ABI: string
  EXPECTED_PRODUCT: string
  MANIFEST_FILE: string
  REQUIRED_ENTRYPOINTS: string[]
  REQUIRED_FILES: string[]
  verifyRuntimePayload: RuntimeVerifier
}

/** Seams, both test-only today — the production path passes neither. */
export interface ViewerOpts {
  /** where the packaged app's setup-info.json lives (a checkout has none) */
  setupInfoPath?: string
  /** the #40 build-stamp probe, injected so a test never shells out to git */
  stamp?: (baked: BakedInfo | null, cwd: string) => Promise<BuildStamp>
  /** Electron-only readiness capability; absent for browser/dev viewers. */
  ownerToken?: string
  /** issue #74: `${process.platform}-${process.arch}` override, so a test can
   *  pin a host key without touching the real process. */
  runtimeHostKey?: string
  /** issue #74: root directory a portable runtime gets installed under
   *  (an absolute AGENT_INBOX_RUNTIME_ROOT, else `~/.agent-inbox/runtime`, as
   *  Setup's installers use it, #294); overridable so a test never touches the
   *  real home directory. */
  runtimeRoot?: string
  /** issue #74: the app bundle root a release payload's contained relative
   *  path is resolved against (the directory setup-info.json itself lives
   *  in); overridable so a test never depends on cwd. Production derives it
   *  from `dirname(setupInfoPath)`. */
  appRoot?: string
  /** issue #197: the runtime payload verifier, injected so a test can count
   *  the whole-runtime hashing the shared runtime lookup exists to avoid. */
  runtimeVerifier?: RuntimeVerifier
  /** issue #197 part 2: the home directory whose ~/.claude.json,
   *  ~/.copilot/mcp-config.json, ~/.claude/settings.json and opencode's
   *  opencode.json(c) say which build each host's agents are registered to run; overridable so a test never
   *  reads the real one. */
  agentHome?: string
  /** The folder holding reporting-snippet.md and instructions/ for GET /api/agents-told; defaults to ./docs. */
  docsDir?: string
  /** issue #294: how one runtime folder is measured, injected so a test can
   *  count the manifest reads and walks its cache exists to avoid. */
  runtimeMeasurer?: RuntimeMeasurer
  /** The agent cards view (src/mesh-agents.ts); viewer-server.ts passes it. Without it
   *  `/api/version` has no `mesh` key and the mesh routes answer off, touching no file. */
  mesh?: MeshAgents
  /** The background search for projects' pictures (src/project-icons.ts); viewer-server.ts passes it. Without
   *  it the picture routes serve what is stored and queue no search. */
  projectIcons?: IconSearch
  /** #586: the chat index behind GET /api/chats. Production builds one over `agentHome`; a test passes its own. */
  chatIndex?: ChatIndex
  /** #693: the token counter behind GET /api/usage and GET /api/chats?usage=1. Production builds one over `agentHome`. */
  chatUsage?: ChatUsageCounter
  /** #693: how long GET /api/usage?range= waits for the counter's timeline before it answers "not counted" (default 10 s). */
  usageTimelineWaitMs?: number
  /** The shared location (src/shared-location.ts); viewer-server.ts passes it. Without it its routes answer `unavailable`. */
  shared?: SharedLocation
  /** The gate secret its status and setup routes require (src/shared-location.ts); without one they answer 403. */
  sharedGate?: string | null
  /** The remote entry's app only: a request reaches it only past the pairing, which is the key of those routes there. */
  sharedPaired?: boolean
  /**
   * #701: the projects a guest sees. Only the remote entry builds a viewer with it, one per guest's list,
   * and reaches it only on the remote entry's GUEST_ROUTES: those routes read through the store with
   * the list, so nothing of another project, or of an `@` one, is read, counted or tagged for it.
   */
  scope?: readonly string[]
  /**
   * Shared project: which guest a request came from, for a scoped viewer. The remote entry's gate knows
   * it, and viewer-server.ts passes it as the gate's own answer; the app never imports the gate.
   * A scoped viewer without it refuses to record an answer rather than give a guest's to the owner.
   */
  guestOf?: (incoming: IncomingMessage | undefined) => SharedGuest | null
  /**
   * #709: reads opencode's sessions table (src/opencode-sessions.ts); viewer-server.ts passes it.
   * Without it /api/activity groups no subagent session, touching no file.
   */
  opencodeSessions?: OpencodeSessionReader
}

/** Split a fixed `darwin-arm64`/`darwin-x64` runtime key into platform/arch —
 *  the same convention scripts/write-setup-info.mjs and electron/setup-
 *  runner.cjs use to validate a runtime-manifest.json against its map key. */
function platformArchOf(key: string): { platform: string; arch: string } {
  const i = key.indexOf('-')
  return { platform: key.slice(0, i), arch: key.slice(i + 1) }
}

/** A contained relative path: never absolute, never a `..` traversal segment —
 *  the exact same rule write-setup-info.mjs and setup-runner.cjs enforce. */
function isContainedRelativePath(p: unknown): p is string {
  if (typeof p !== 'string' || !p) return false
  if (isAbsolute(p)) return false
  const segments = p.split(/[\\/]+/)
  return segments.every((s) => s !== '' && s !== '.' && s !== '..')
}

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/i
/**
 * Resolves and verifies the release's SOURCE runtime payload directory for
 * this exact host (issue #74). Containment is established here, then the same
 * trusted, Electron-independent verifier used immediately before spawn checks
 * every manifested file/hash/mode, rejects symlinks and extras, and re-derives
 * the payload digest/runtime ID before this API exposes a command.
 *
 * A payload verifying here means it is safe to REFERENCE in the one-click
 * install command (running that command is what installs it) — it does NOT
 * mean the runtime is already installed; that is `installedRuntime()` below.
 */
function resolveReleaseRuntimeSource(
  appRoot: string,
  hostKey: string,
  payload: { path: string; digest: string } | null | undefined,
  packageVersion: string,
  verify: RuntimeVerifier,
): ReleaseRuntime['source'] {
  if (!payload) return null
  if (!isContainedRelativePath(payload.path)) return null
  if (!DIGEST_RE.test(payload.digest)) return null
  if (!isAbsolute(appRoot) || !existsSync(appRoot)) return null
  const realRoot = realpathSync(appRoot)
  const resolved = resolve(appRoot, payload.path)
  if (resolved !== resolve(appRoot) && !resolved.startsWith(resolve(appRoot) + sep)) return null
  if (!existsSync(resolved) || lstatSync(resolved).isSymbolicLink()) return null
  const realResolved = realpathSync(resolved)
  if (realResolved !== realRoot && !realResolved.startsWith(realRoot + sep)) return null
  if (!lstatSync(realResolved).isDirectory()) return null

  const { platform, arch } = platformArchOf(hostKey)
  let runtimeId: string
  try {
    runtimeId = verify({
      root: realResolved,
      expectedManifestDigest: payload.digest,
      expectedPlatform: platform,
      expectedArch: arch,
      expectedProduct: EXPECTED_PRODUCT,
      expectedPackageVersion: packageVersion,
      expectedNodeMajor: EXPECTED_NODE_MAJOR,
      expectedNodeModulesAbi: EXPECTED_NODE_MODULES_ABI,
      requiredEntrypoints: REQUIRED_ENTRYPOINTS,
      requiredFiles: REQUIRED_FILES,
    }).manifest.runtimeId
  } catch {
    return null
  }

  const installer = resolve(realResolved, 'scripts', 'install-agents.sh')
  if (!existsSync(installer)) return null
  // issue #294: the verified payload's own prune script, which Setup's
  // prune-runtimes target runs; a verified payload holds no file it does not list
  const prunable = existsSync(resolve(realResolved, 'scripts', 'prune-runtimes.sh'))
  return { dir: realResolved, installer, runtimeId, prunable }
}

/**
 * Whether a portable runtime matching THIS release's exact source payload for
 * THIS host is already installed under `runtimeRoot` (issue #74). Scans
 * `runtimeRoot`'s direct children (never symlinked — an installer contract,
 * not agent-authored text) for a `runtime-manifest.json` whose declared
 * `runtimeId` equals the child directory's OWN name, whose `platform`/`arch`/
 * `packageVersion` match this host's release, and whose manifest file is
 * byte-identical (SHA-256) to the SOURCE manifest digest baked into
 * setup-info.json — a valid identity check because the installer that copies
 * a verified payload into `runtimeRoot/<runtimeId>` copies the whole payload
 * tree, so the installed manifest is byte-for-byte the source manifest.
 *
 * The trusted verifier checks the complete installed file list as well; a
 * matching manifest alone can never make manual commands appear.
 */
function installedRuntime(
  runtimeRoot: string,
  version: string,
  hostKey: string,
  expectedDigest: string,
  verify: RuntimeVerifier,
): { dir: string; nodeBin: string; entry: string; hookEntry: string } | null {
  let entries: string[]
  try {
    entries = readdirSync(runtimeRoot)
  } catch {
    return null
  }
  const { platform, arch } = platformArchOf(hostKey)
  for (const name of entries) {
    const dir = resolve(runtimeRoot, name)
    let dirStat: import('node:fs').Stats
    try {
      dirStat = lstatSync(dir)
    } catch {
      continue
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue
    let verified: { manifest: { runtimeId: string } }
    try {
      verified = verify({
        root: dir,
        expectedManifestDigest: expectedDigest,
        expectedPlatform: platform,
        expectedArch: arch,
        expectedPackageVersion: version,
        expectedProduct: EXPECTED_PRODUCT,
        expectedNodeMajor: EXPECTED_NODE_MAJOR,
        expectedNodeModulesAbi: EXPECTED_NODE_MODULES_ABI,
        requiredEntrypoints: REQUIRED_ENTRYPOINTS,
        requiredFiles: REQUIRED_FILES,
      })
    } catch {
      continue
    }
    if (verified.manifest.runtimeId !== name) continue

    const nodeBin = resolve(dir, 'bin', 'node')
    const entry = resolve(dir, 'dist', 'mcp-server.js')
    const hookEntry = resolve(dir, 'dist', 'hook-cli.js')
    if (!existsSync(nodeBin) || !existsSync(entry)) continue
    return { dir, nodeBin, entry, hookEntry }
  }
  return null
}

interface SetupInfoResult {
  /** 'release' for a signed release build (setup-info schema 2, issue #74);
   *  'dev' for a source checkout or a pre-#74 packaged bundle. */
  mode: 'dev' | 'release'
  /** the released version, or null outside release mode */
  version: string | null
  /** `${process.platform}-${process.arch}`, or null outside release mode */
  runtimeKey: string | null
  /** whether an installed runtime matching this host's exact payload validated */
  runtimeAvailable: boolean
  agentInstallCommand: string
  claudeInstallCommand: string
  copilotInstallCommand: string
  opencodeInstallCommand: string
  claudeCommand: string
  copilotConfig: string
  opencodeConfig: string
  snippet: string
  dbPath: string
  note: string
  hooksSettings: string
  hooksNote: string
}

// opencode's entry as scripts/opencode-config.mjs opencodeEntry writes it, for the person who sets it up by hand
function opencodeSnippet(nodeBin: string, entry: string): string {
  return JSON.stringify(
    { mcp: { servers: { 'agent-inbox': { type: 'local', command: [nodeBin, entry], codemode: false, protocol: 'legacy' } } } },
    null,
    2,
  )
}

function shellQuote(value: string): string {
  return `'${value.replaceAll(`'`, `'\\''`)}'`
}

function devSetupInfo(baked: BakedInfo | null): SetupInfoResult {
  let nodeBin = process.execPath
  let root = process.cwd()
  let note = ''
  // In a checkout the Node serving this request has demonstrably loaded
  // better-sqlite3 (it is holding the db open); in the packaged app the baked
  // path is whatever ran the packaging script and is NOT proven.
  let nodeProven = true
  // Both fields or neither: a half-written file would otherwise put `undefined`
  // into the very command the human is told to paste.
  if (baked?.repoRoot && baked.nodeBin) {
    root = baked.repoRoot
    nodeBin = baked.nodeBin
    nodeProven = false
    note = `Paths were captured when this app was packaged and assume the agent-inbox repo still lives at ${root} (agents run the MCP server from the repo, not from this app).`
  }
  const entry = resolve(root, 'dist', 'mcp-server.js')
  const snippetPath = resolve(process.cwd(), 'docs', 'reporting-snippet.md')
  const install = `cd ${shellQuote(root)} && npm run install:agents -- --apply`
  return {
    mode: 'dev',
    version: null,
    runtimeKey: null,
    runtimeAvailable: false,
    agentInstallCommand: install,
    claudeInstallCommand: `${install} --target claude`,
    copilotInstallCommand: `${install} --target copilot`,
    opencodeInstallCommand: `${install} --target opencode`,
    claudeCommand: `claude mcp add --scope user agent-inbox -- ${nodeBin} ${entry}`,
    copilotConfig: JSON.stringify(
      { mcpServers: { 'agent-inbox': { command: nodeBin, args: [entry] } } },
      null,
      2,
    ),
    opencodeConfig: opencodeSnippet(nodeBin, entry),
    snippet: existsSync(snippetPath) ? readFileSync(snippetPath, 'utf8') : '',
    dbPath: defaultDbPath(),
    note,
    hooksSettings: JSON.stringify(hooksSettingsBlock(nodeBin, resolve(root, 'dist', 'hook-cli.js')), null, 2),
    // This panel cannot run `selftest`, so it cannot prove the baked Node can
    // load better-sqlite3 — and a hook spawned under the wrong Node dies
    // silently, forever. Say so instead of implying safety.
    hooksNote:
      (nodeProven
        ? 'Optional. Merge into ~/.claude/settings.json, then restart Claude Code. '
        : '⚠ The Node path below was captured when this app was packaged and has NOT been verified against better-sqlite3. ') +
      'Prefer `npm run install:hooks` from the repo — it proves the Node binary with a selftest before writing anything, backs the file up, and is a dry run by default. See docs/hooks.md.',
  }
}

// A release build (issue #74) never bakes repoRoot/nodeBin at all — there is
// no checkout to `cd` into, so the shell one-liners that assume one are
// simply absent (empty string), never a fabricated command pointing at a
// path that does not exist. The one-click install commands become truthful
// as soon as this host's SOURCE runtime payload verifies (contained,
// non-symlink, digest+platform/arch-matched, installer present) — running
// that very command is what installs the runtime, so it does not need to be
// installed first. Direct MCP/hook registration commands are different: they
// name an ALREADY-INSTALLED runtime's exact paths, so they stay withheld
// until `installedRuntime()` validates a matching install — never a
// "success-shaped" command aimed at a runtime that is not there. Both verified
// lookups arrive in `lookup` (see `releaseRuntimeLookup`, issue #197).
function releaseSetupInfo(baked: BakedInfo, hostKey: string, lookup: ReleaseRuntime | null): SetupInfoResult {
  const version = baked.version ?? null
  const payload = baked.runtimePayloads?.[hostKey] ?? null
  const snippetPath = resolve(process.cwd(), 'docs', 'reporting-snippet.md')
  const snippet = existsSync(snippetPath) ? readFileSync(snippetPath, 'utf8') : ''
  const dbPath = defaultDbPath()

  const result: SetupInfoResult = {
    mode: 'release',
    version,
    runtimeKey: hostKey,
    runtimeAvailable: false,
    agentInstallCommand: '',
    claudeInstallCommand: '',
    copilotInstallCommand: '',
    opencodeInstallCommand: '',
    claudeCommand: '',
    copilotConfig: '',
    opencodeConfig: '',
    snippet,
    dbPath,
    note: version
      ? `The portable MCP runtime for Agent Inbox v${version} (${hostKey}) has not been installed yet. Run setup from this panel to install it.`
      : 'This release build has no runtime metadata for this host — one-click and manual agent setup are unavailable.',
    hooksSettings: '',
    hooksNote: '',
  }
  if (!version || !payload) return result
  if (!DIGEST_RE.test(payload.digest)) return result

  // The embedded installer script lives INSIDE the verified source payload
  // directory — never a builder's own checkout path.
  const source = lookup?.source ?? null
  if (source) {
    const install = `bash ${shellQuote(source.installer)} --apply --runtime-source ${shellQuote(source.dir)} --runtime-digest ${shellQuote(payload.digest)}`
    result.agentInstallCommand = install
    result.claudeInstallCommand = `${install} --target claude`
    result.copilotInstallCommand = `${install} --target copilot`
    result.opencodeInstallCommand = `${install} --target opencode`
    result.note = `Run setup below to install the portable MCP runtime for Agent Inbox v${version} (${hostKey}).`
  }

  const runtime = lookup?.runtime ?? null
  if (!runtime) return result

  return {
    ...result,
    runtimeAvailable: true,
    note: '',
    claudeCommand: `claude mcp add --scope user agent-inbox -- ${runtime.nodeBin} ${runtime.entry}`,
    copilotConfig: JSON.stringify(
      { mcpServers: { 'agent-inbox': { command: runtime.nodeBin, args: [runtime.entry] } } },
      null,
      2,
    ),
    opencodeConfig: opencodeSnippet(runtime.nodeBin, runtime.entry),
    hooksSettings: JSON.stringify(hooksSettingsBlock(runtime.nodeBin, runtime.hookEntry), null, 2),
    hooksNote: 'Optional. Merge into ~/.claude/settings.json, then restart Claude Code.',
  }
}

function setupInfo(baked: BakedInfo | null, hostKey: string, lookup: ReleaseRuntime | null): SetupInfoResult {
  if (baked?.schema === 2) return releaseSetupInfo(baked, hostKey, lookup)
  return devSetupInfo(baked)
}

// ── issue #197: one verified runtime lookup for /api/setup and /api/version ──
//
// Both routes need the same two answers for this host: does the bundled SOURCE
// payload verify (Setup can install it), and is that exact runtime INSTALLED.
// Each answer hashes a whole runtime (~166 MB) on the viewer thread, which is
// Electron's main process in the packaged app. So both routes share one cached
// lookup, recomputed only when something it examined changed: the runtime
// root's listing, each installed runtime directory and its manifest, and the
// source payload directory and its manifest — identity, size and change times.
// That catches an install, a removal, an atomic rename-over and any manifest
// edit on the next read. An edit deep inside an installed runtime changes none
// of them, so a long backstop re-verifies anyway; executing a runtime is still
// guarded separately, immediately before spawn, by electron/setup-runner.cjs.
interface ReleaseRuntime {
  source: { dir: string; installer: string; runtimeId: string; prunable: boolean } | null
  runtime: { dir: string; nodeBin: string; entry: string; hookEntry: string } | null
}

const RUNTIME_LOOKUP_BACKSTOP_MS = 10 * 60_000

function releaseRuntimeLookup(
  baked: BakedInfo,
  hostKey: string,
  runtimeRoot: string,
  appRoot: string,
  verify: RuntimeVerifier,
): ReleaseRuntime | null {
  const version = baked.version
  const payload = baked.runtimePayloads?.[hostKey]
  if (!version || !payload || !DIGEST_RE.test(payload.digest)) return null
  return {
    source: resolveReleaseRuntimeSource(appRoot, hostKey, payload, version, verify),
    runtime: installedRuntime(runtimeRoot, version, hostKey, payload.digest, verify),
  }
}

// Identity, size and both change times of one entry, without following a
// symlink or reading any content — or null when it is absent.
function entryStamp(path: string): string | null {
  try {
    const st = lstatSync(path, { bigint: true })
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
  } catch {
    return null
  }
}

// The same stamp for whatever a symlink points at: a host config file kept in
// a dotfiles repo changes there, not at the link.
function targetStamp(path: string): string | null {
  try {
    const st = statSync(path, { bigint: true })
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
  } catch {
    return null
  }
}

// The runtime root and each installed runtime directory and its manifest.
function runtimeRootStamp(runtimeRoot: string): [string | null, Array<[string, string | null, string | null]> | null] {
  let installed: Array<[string, string | null, string | null]> | null
  try {
    installed = readdirSync(runtimeRoot).sort().map((name) => {
      const dir = resolve(runtimeRoot, name)
      return [name, entryStamp(dir), entryStamp(resolve(dir, MANIFEST_FILE))]
    })
  } catch {
    installed = null
  }
  return [entryStamp(runtimeRoot), installed]
}

// Issue #412: the driver pins under `<runtime root>/.pins/<id>/`. A pin added
// or removed moves its folder's stamp, so Setup's list follows a driver
// starting or stopping; a driver that crashed leaves its pin until a prune
// sweeps it, and reads as used until then.
function pinsStamp(runtimeRoot: string): [string | null, Array<[string, string | null]> | null] {
  const pins = resolve(runtimeRoot, '.pins')
  let ids: Array<[string, string | null]> | null
  try {
    ids = readdirSync(pins).sort().map((name) => [name, entryStamp(resolve(pins, name))])
  } catch {
    ids = null
  }
  return [entryStamp(pins), ids]
}

// #695: the folders holding the mesh agents' start profiles and shims, and
// each entry in them. A profile or shim written, rewritten or removed moves
// its folder's or its own stamp.
function meshAgentsStamp(meshDirs: string[]): Array<[string, string | null, Array<[string, string | null]> | null]> {
  return meshDirs.flatMap((dir) => [resolve(dir, 'mesh', 'wrappers'), resolve(dir, 'bin')]).map((folder) => {
    let entries: Array<[string, string | null]> | null
    try {
      entries = readdirSync(folder).sort().map((name) => [name, entryStamp(resolve(folder, name))])
    } catch {
      entries = null
    }
    return [folder, targetStamp(folder), entries]
  })
}

function releaseRuntimeKey(baked: BakedInfo, hostKey: string, runtimeRoot: string, appRoot: string): string {
  const payload = baked.runtimePayloads?.[hostKey]
  const source = payload && isContainedRelativePath(payload.path) ? resolve(appRoot, payload.path) : null
  const [root, installed] = runtimeRootStamp(runtimeRoot)
  return JSON.stringify([
    baked.version ?? null,
    payload?.path ?? null,
    payload?.digest ?? null,
    source ? [entryStamp(source), entryStamp(resolve(source, MANIFEST_FILE))] : null,
    root,
    installed,
  ])
}

// What a restarted agent session would load, for Live's older-build hint. A
// release answers with its baked version, the one /api/setup and the build
// stamp report; anything else with the version this viewer's own code is,
// which a release bump keeps equal to package.json. `runtimeInstalled` comes
// from the shared lookup, so Live and Setup never disagree:
//   true  — this release's exact runtime is installed for this host
//   false — it is not, but Setup can install it (the source payload verifies)
//   null  — a checkout (not applicable), or nothing Setup could install here
// `hosts` (part 2) is what each host is REGISTERED to run, because that, not
// what is installed, is what a restarted session loads: its kind and, for
// Setup's runtime, its version. No path, runtime id or config content.
// `updatable` is whether Setup can move agents onto this release's runtime
// (see `canUpdateAgents`), so Live points at Setup only when Setup offers it.
interface AgentVersion {
  current: string | null
  mode: 'dev' | 'release'
  runtimeInstalled: boolean | null
  updatable: boolean
  hosts: { claude: HostVersion; copilot: HostVersion; opencode: HostVersion }
  /** #617 — this viewer's own machine (the short host name, or AGENT_INBOX_MACHINE), only when it is a valid name */
  machine?: string
  mesh?: { agents: number }
  /** shared project: the other people's display names by person id, only when the hub knows one */
  names?: Record<string, string>
}

type HostVersion = Pick<HostRegistration, 'kind' | 'version'>

function hostVersion({ kind, version }: HostRegistration): HostVersion {
  return version ? { kind, version } : { kind }
}

// Whether Setup can move agents onto this release's runtime: a release with a
// version whose own runtime payload verifies for this host, installed or not.
// The ONE condition the Setup panel's action and Live's "update agents from
// Setup" advice share, so Live never points at an action Setup does not show.
function canUpdateAgents(baked: BakedInfo | null, lookup: ReleaseRuntime | null): boolean {
  return baked?.schema === 2 && !!baked.version && !!lookup?.source
}

// The Setup panel's per-host view (#197 part 2). `current` is the runtime
// version Setup installs, a release's baked one; a checkout has none to offer.
// `updatable` (`canUpdateAgents`) lets the panel offer its one action for a
// Setup-managed host whose runtime differs, older or newer.
// `hooksCommand` moves Claude's hooks onto the installed current runtime: the
// agent installer never touches hooks, so the panel can only hand this over.
// `checkoutHooksCommand` (#278) points them at the source checkout Claude Code
// runs from instead, present only while they are not that checkout's: Setup
// never switches a checkout, so it never installs this runtime on its behalf.
// `cli` (#540) is the command-line shim the agent installer writes under
// ~/.agent-inbox/bin: its kind and the words agent-hosts.ts builds, never its paths.
interface AgentsInfo {
  current: string | null
  updatable: boolean
  claude: HostRegistration
  copilot: HostRegistration
  opencode: HostRegistration
  hooks: HostRegistration
  hooksCommand: string
  checkoutHooksCommand?: string
  cli: CliShim
}

// The checkout's own hook installer. `--replace-existing` because the hooks
// there belong to another install, which it otherwise refuses beside (#218).
function checkoutHooksCommand({ claude, hooks }: AgentHosts): string | null {
  if (claude.kind !== 'checkout' || !claude.path) return null
  if (hooks.kind === 'none' || (hooks.kind === 'checkout' && hooks.path === claude.path)) return null
  return `cd ${shellQuote(claude.path)} && npm run install:hooks -- --apply --replace-existing`
}

function agentsInfo(baked: BakedInfo | null, lookup: ReleaseRuntime | null, hosts: AgentHosts, cli: CliShim): AgentsInfo {
  const current = baked?.schema === 2 ? baked.version ?? null : null
  const installed = lookup?.runtime ?? null
  const hooksInstaller = installed ? resolve(installed.dir, 'scripts', 'install-hooks.sh') : null
  const moveHooks = hooksInstaller !== null && hosts.hooks.kind === 'runtime' &&
    hosts.hooks.runtimeId !== basename(installed!.dir) && existsSync(hooksInstaller)
  const fromCheckout = checkoutHooksCommand(hosts)
  return {
    current,
    updatable: canUpdateAgents(baked, lookup),
    claude: hosts.claude,
    copilot: hosts.copilot,
    opencode: hosts.opencode,
    hooks: hosts.hooks,
    hooksCommand: moveHooks ? `bash ${shellQuote(hooksInstaller)} --apply` : '',
    ...(fromCheckout ? { checkoutHooksCommand: fromCheckout } : {}),
    cli,
  }
}

const UNKNOWN_HOSTS: AgentHosts = { claude: { kind: 'unknown' }, copilot: { kind: 'unknown' }, opencode: { kind: 'unknown' }, hooks: { kind: 'unknown' } }

// The Setup panel's Runtimes block (#294): each folder under the runtime root,
// its size and what uses it. `removable` is whether Setup can run its prune
// here: a release whose verified payload carries prune-runtimes.sh, the one
// script Setup's `prune-runtimes` target runs. That script decides again,
// under the setup lock, and also keeps a runtime a running process uses.
interface RuntimesInfo extends RuntimeInventory {
  removable: boolean
}

function canPrune(baked: BakedInfo | null, lookup: ReleaseRuntime | null): boolean {
  return baked?.schema === 2 && lookup?.source?.prunable === true
}

// A close/reopen body carries one agent-authored project name. An unparseable
// body arrives here as null (the caller's .catch) and is refused like any other
// missing name — a 400, never a 500.
function validProject(body: unknown): string | null {
  const project = (body as { project?: unknown } | null)?.project
  return typeof project === 'string' && project.trim() ? project : null
}

function responseKind(value: unknown): ResponseKind | null {
  return value === 'answer' || value === 'clarify' || value === 'decline' ? value : null
}

// The whole snooze instruction (issue #163): null wakes, a parseable date
// snoozes. A date is stored as UTC ISO with a 4-digit year because the store
// compares snoozed_until as TEXT (`> now`); a verbatim "tomorrow" or "" sorts
// wrongly there and reads as awake to the viewer's Date.parse — a silent wake
// answered with 200. undefined = invalid, refused before any store call.
function snoozeUntil(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string') return undefined
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return undefined
  const iso = new Date(ms).toISOString()
  return /^\d{4}-/.test(iso) ? iso : undefined
}

// #321: the answer a reply expects to replace, the one the page last showed.
// Optional (undefined: an unconditional reply, as from an older page); when
// present, all four fields are required with their stored types. null =
// invalid, refused before any store call.
function expectedAnswer(value: unknown): ExpectedAnswer | null | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { replied_at: at, reply_source: source, reply_kind: kind, reply } = value as Record<string, unknown>
  const textOrNull = (field: unknown): field is string | null => field === null || typeof field === 'string'
  if (!textOrNull(at) || !textOrNull(reply)) return null
  if (source !== null && source !== 'inbox' && source !== 'agent') return null
  if (kind !== null && responseKind(kind) === null) return null
  return { replied_at: at, reply_source: source, reply_kind: kind as ResponseKind | null, reply }
}

// #247: `defer` on the stop-waiting routes is optional and means "no" when
// absent; a present value must be a boolean. null = invalid, refused before any
// store call.
function deferField(value: unknown): boolean | null {
  if (value === undefined) return false
  return typeof value === 'boolean' ? value : null
}

// Issue #184: closed items the default /api/items snapshot carries, newest touch
// first. Fifty fill ten History pages (PAGE.done = 5) while bounding a changed
// tick at about a tenth of a long-lived hub's full history. Anything beyond is
// summarized in `history` and fetched from /api/items/history only while a
// surface needs it.
const RECENT_CLOSED_ITEMS = 50
// Plus the newest outcome-bearing closed items of open projects: the four the
// Dashboard lists, so its default lens never needs older history, however many
// closures without an outcome (Inbox resolve/dismiss, hook sweeps) fill the
// recently touched slots. The archived summary (#299) carries as many of each
// project's newest archived outcomes, for the same lens.
const RECENT_OUTCOMES = 4

// Issue #297: what each conditional snapshot's bytes are built from, as store
// domains (SNAPSHOT_DOMAINS in src/store.ts). A body is rebuilt only when one
// of its domains moved, or the schema did; a write anywhere else cannot change
// it, so presence, liveness and claim writes rebuild nothing.
// test/snapshot-domains.test.ts holds each list to the reads behind its route.
export const SNAPSHOT_SOURCES = {
  // listItemsPage: every item column, and closedProjects() for its outcome lens
  items: ['items', 'projects', 'boards_closure'],
  // listOpenAsks (open questions and open hand-offs): items alone. The dock's waiting/parked split reads
  // /api/activity, which is never retained, not this body.
  'attention-items': ['items'],
  'history-items': ['items'],
  boards: ['boards', 'board_rows'],
  // slow links, step 2: each active plan's tag, over the same reads as `boards`
  'boards-tags': ['boards', 'board_rows'],
  'attention-boards': ['boards', 'board_rows'],
  'archived-boards': ['boards', 'board_rows'],
  // listArchivedSummary: archived plans and every one of their rows (#299)
  'archived-summary': ['boards', 'board_rows'],
  // listSourceLinks, and listLinkTargets() once a cached preview needs it
  links: ['source_links_by_head', 'items_links', 'boards_links', 'projects'],
  // buildIssueGraph over listIssueSnapshots, listIssueEntities and the links
  issues: ['issue_snapshots', 'source_links_by_head_issues', 'items_issues', 'boards_issues', 'board_rows_issues', 'projects'],
  // listSessionMessages (#411)
  messages: ['session_messages'],
  // listLaunches (#412 step 3): launch facts only, no clock-derived state
  launches: ['launches'],
} as const satisfies Record<string, readonly SnapshotDomain[]>

type SnapshotName = keyof typeof SNAPSHOT_SOURCES

// Issue #373: how many lingering plans one read of /api/boards/archived/plans
// may name; public/app.js reads the complete list for more.
const MAX_LINGERING_PLANS = 50
// #693: the rolling windows of Home's card and the bucket each is counted in (a Map, so `__proto__` is no key)
const USAGE_RANGES = new Map([
  ['24h', { ms: 86_400_000, bucketMs: 300_000 }],
  ['7d', { ms: 604_800_000, bucketMs: 1_800_000 }],
  ['30d', { ms: 2_592_000_000, bucketMs: 7_200_000 }],
])
// #787: how far from this Mac's clock a window's end_ms may be
const USAGE_END_SKEW_MS = 300_000
const LAUNCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PLAN_ID = /^[A-Za-z0-9_-]{1,64}$/

// The ids /api/boards/archived/plans (and /api/boards/plans) names: 1 to
// MAX_LINGERING_PLANS plan ids, comma-separated. null = invalid, refused before
// any store call.
function lingeringPlanIds(value: string | undefined): string[] | null {
  const ids = value?.split(',') ?? []
  if (!ids.length || ids.length > MAX_LINGERING_PLANS || !ids.every((id) => PLAN_ID.test(id))) return null
  return ids
}

// Slow links, step 2: a plan's tag is taken from the bytes it has inside /api/boards (one element
// of that array, serialized alone), so equal bytes share a tag and any change to the plan or its
// rows moves it. 22 base64url characters of SHA-256 (132 bits).
function planTag(plan: object): string {
  return createHash('sha256').update(JSON.stringify(plan)).digest('base64url').slice(0, 22)
}

const LAUNCH_EVENTS_MAX = 256 * 1024

function launchEventsPath(db: Database.Database, id: string): string | null {
  const name = db.name
  return name && isAbsolute(name) ? resolve(dirname(name), 'launches', id, 'events.ndjson') : null
}

// Whole lines from `after`, at most 256 KiB, each parsed (an unreadable one is
// skipped). `next` is where the next read starts. `more` only when this read
// stopped at the cap: an unfinished last line (a driver that died mid-write)
// is waited on at the page's own pace, never re-read at once in a loop.
function readLaunchEvents(file: string | null, after: number): { events: unknown[]; next: number; more: boolean; rotated: boolean } {
  const empty = { events: [], next: 0, more: false, rotated: false }
  if (!file) return empty
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return empty
  }
  try {
    const size = fstatSync(fd).size
    const rotated = after > size
    const start = rotated ? 0 : after
    const length = Math.min(LAUNCH_EVENTS_MAX, size - start)
    const buffer = Buffer.alloc(Math.max(0, length))
    const read = length > 0 ? readSync(fd, buffer, 0, length, start) : 0
    const end = buffer.subarray(0, read).lastIndexOf(0x0a)
    // no whole line yet; a line longer than one read is skipped, never waited on
    const capped = read === LAUNCH_EVENTS_MAX
    if (end < 0) return { events: [], next: capped ? start + read : start, more: capped, rotated }
    const events: unknown[] = []
    for (const line of buffer.subarray(0, end).toString('utf8').split('\n')) {
      if (!line) continue
      try {
        events.push(JSON.parse(line))
      } catch { /* a line this cannot read is skipped */ }
    }
    const next = start + end + 1
    return { events, next, more: capped && next < size, rotated }
  } finally {
    closeSync(fd)
  }
}

function conditionalSnapshot(
  db: Database.Database,
  name: SnapshotName,
  read: () => object,
  salt = '',
): Handler {
  const domains: readonly SnapshotDomain[] = SNAPSHOT_SOURCES[name]
  // One representation per registration, local to this viewer instance.
  let cached: { state: SnapshotReadState; body: string; etag: string } | undefined
  return (c) => {
    c.header('Cache-Control', 'no-store')
    const before = readSnapshotState(db)
    let current = cached
    if (!current || !sameSnapshotState(domains, current.state, before)) {
      cached = undefined
      const body = JSON.stringify(read())
      const after = readSnapshotState(db)
      current = {
        state: before,
        body,
        // #701: a scoped viewer's tags hash its list too, so the owner's never revalidate its bytes
        etag: `"${name}-${createHash('sha256').update(salt).update(body).digest('hex')}"`,
      }
      // Never publish old bytes under a token read after a concurrent commit.
      // An unstable/transactional read retains the uncached response behavior.
      if (sameSnapshotState(domains, before, after)) cached = current
    }
    c.header('ETag', current.etag)
    if (etagMatches(c.req.header('If-None-Match'), current.etag)) return c.body(null, 304)
    return c.body(current.body, 200, { 'Content-Type': 'application/json' })
  }
}

// Where Setup's installers and prune keep runtimes: an absolute
// AGENT_INBOX_RUNTIME_ROOT, as electron/setup-runner.cjs setupRuntimeRoot
// reads it (a relative one is ignored here; Setup refuses it), else
// ~/.agent-inbox/runtime (#294).
function setupRuntimeRoot(): string {
  const configured = process.env['AGENT_INBOX_RUNTIME_ROOT']
  return configured && isAbsolute(configured) ? configured : resolve(homedir(), '.agent-inbox', 'runtime')
}

// #701: what a guest gets of a session, the fields its card draws
const GUEST_SESSION_FIELDS = [
  'session', 'project', 'stream', 'agent', 'doing', 'last_doing', 'detail', 'children', 'idle', 'started_at', 'updated_at',
  'last_call_at', 'claim_until', 'calls', 'calls_at', 'host_turn_at', 'host_idle_at', 'host_tool_at',
] as const satisfies ReadonlyArray<keyof Activity>

// every guest viewer this process builds answers with the same boot mark
const GUEST_BOOT = new Date().toISOString()

export function createViewer(db: Database.Database, opts: ViewerOpts = {}): Hono {
  const app = new Hono()
  // #701: a guest's projects (undefined for the owner), and what its tags hash beside the bytes
  const scope = opts.scope
  const salt = scope ? `${JSON.stringify(scope)}\n` : ''
  const snapshot = (name: SnapshotName, read: () => object) => conditionalSnapshot(db, name, read, salt)
  // #701: a guest acts only on a thing in its projects, checked in the write's own transaction; null
  // means it is not, answered as an unknown id. The owner's actions run as they always have.
  const shared = <T>(target: { item: string } | { row: string; plan: string }, act: () => T): T | null =>
    (scope ? whileInScope(db, scope, target, act) : act())
  // Shared project: who is giving this answer. NULL is the owner: the loopback app, or a paired device of
  // the owner's. A guest is the person made from its login, so the answer says who gave it.
  const guestOf = (c: Context): SharedGuest | null => opts.guestOf?.((c.env as { incoming?: IncomingMessage } | undefined)?.incoming) ?? null
  const answererOf = (c: Context): string | null => {
    const guest = guestOf(c)
    if (scope && !guest) throw new Error('a guest\'s viewer cannot tell which guest answered')
    return guest ? upsertPerson(db, guest.login, null) : null
  }
  // An approval is the asker's person's to give: the store refuses that write itself, in its own statement or transaction
  const unlessNotYours = <T>(c: Context, act: () => T): T | Response => {
    try {
      return act()
    } catch (error) {
      if (error instanceof NotYoursError) return c.json({ ok: false, reason: 'not_yours' }, 403)
      throw error
    }
  }
  // #617: which machine this hub is, read once when the viewer starts by the rule each session's
  // server uses at its own start (AGENT_INBOX_MACHINE, else the host name up to its first dot), so
  // the two agree until the environment changes; an older viewer sends none
  const { machine } = readPlace(process.env)
  const where = machine ? { machine } : {}
  const bakedPath = opts.setupInfoPath ?? resolve(process.cwd(), 'setup-info.json')
  const stamp = opts.stamp ?? buildStamp
  const runtimeHostKey = opts.runtimeHostKey ?? `${process.platform}-${process.arch}`
  const runtimeRoot = opts.runtimeRoot ?? setupRuntimeRoot()
  // A release payload's contained relative path is resolved against the app
  // bundle root — the same directory setup-info.json itself lives in.
  const appRoot = opts.appRoot ?? dirname(bakedPath)

  // Issue #197: the one cached runtime lookup /api/setup and /api/version share
  // (see releaseRuntimeKey). A lookup that throws is answered as unavailable and
  // never cached, so the next read tries again.
  const verify = opts.runtimeVerifier ?? verifyRuntimePayload
  let runtimeCache: { key: string; at: number; value: ReleaseRuntime | null } | undefined
  const releaseRuntime = (baked: BakedInfo): ReleaseRuntime | null => {
    const key = releaseRuntimeKey(baked, runtimeHostKey, runtimeRoot, appRoot)
    const now = Date.now()
    if (runtimeCache && runtimeCache.key === key && now - runtimeCache.at < RUNTIME_LOOKUP_BACKSTOP_MS) {
      return runtimeCache.value
    }
    try {
      const value = releaseRuntimeLookup(baked, runtimeHostKey, runtimeRoot, appRoot, verify)
      runtimeCache = { key, at: now, value }
      return value
    } catch {
      runtimeCache = undefined
      return null
    }
  }

  // Issue #197 part 2: what each host is REGISTERED to run (src/agent-hosts.ts),
  // shared by /api/setup and /api/version the same way. Re-read when one of the
  // host config files, opencode's folder and its files included (link or target), or the runtime root changes —
  // which every install does — and otherwise after the same backstop. Checking
  // a registered runtime hashes it, so each one is checked once per stamp of
  // its directory and manifest; the current runtime the release lookup above
  // already verified (more strictly) is not hashed again.
  const agentHome = opts.agentHome ?? homedir()
  // lazy: nothing is read until the first GET /api/chats (#586)
  const chats = opts.chatIndex ?? createChatIndex({ home: agentHome })
  // #693: lazy too, and it counts only for the two routes that ask for usage, never for a plain /api/chats, which
  // Resume and the launch controller also read
  const usage = opts.chatUsage ?? sharedChatUsageThread(agentHome)
  // #693: a route waits for the counting pass at most this long, then answers from the counter's last state while
  // the pass carries on, so a long or stuck count never holds the list back
  const USAGE_WAIT_MS = 500
  const passBriefly = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([usage.pass(), new Promise<void>((done) => { timer = setTimeout(done, USAGE_WAIT_MS) })])
    clearTimeout(timer)
  }
  // #693: the timeline's project map is one scan of the chat index. It is reused while the projects folder is unchanged
  // (no transcript added or removed) for at most a minute, the index's own origin cache; a scan that was cut short is not kept.
  const PROJECT_MAP_MS = 60_000
  type ProjectMaps = { claude: Map<string, string>; copilot: Map<string, string> }
  let projectMap: { stamp: string; at: number; map: ProjectMaps } | null = null
  const timelineProjects = (at: number): ProjectMaps => {
    const stamp = chats.claudeStamp?.()
    if (stamp !== undefined && projectMap && projectMap.stamp === stamp && at - projectMap.at < PROJECT_MAP_MS) return projectMap.map
    const read = chats.read()
    // #693 release 2: Copilot's chats from the same read; a chat new since then waits for the next read (a minute at most)
    const map = { claude: claudeProjectOf(read.chats), copilot: copilotProjectOf(read.chats) }
    projectMap = stamp === undefined || read.truncated ? null : { stamp, at, map }
    return map
  }
  // #693 release 2: OpenCode's part comes keyed by the folder each session ran in; each folder is named as the index
  // names a chat's (a stand-in index without the helper names it by the folder alone), `unknown` is left out, and two
  // folders of one project (a worktree) add up
  const opencodeProjects = (part: ToolTimeline): ToolTimeline => {
    const projects = new Map<string, UsageTimelineProject>()
    for (const [folder, p] of Object.entries(part.projects)) {
      const name = chats.projectOfFolder ? chats.projectOfFolder(folder) : basename(folder) || 'unknown'
      if (name === 'unknown') continue
      const into = projects.get(name)
      if (!into) { projects.set(name, { in: [...p.in], out: [...p.out], uncounted: p.uncounted }); continue }
      p.in.forEach((v, k) => { into.in[k] = (into.in[k] ?? 0) + v })
      p.out.forEach((v, k) => { into.out[k] = (into.out[k] ?? 0) + v })
      into.uncounted += p.uncounted
    }
    return { ...part, projects: Object.fromEntries(projects) }
  }
  // Jump to session (#586): a live chat's session card. An MCP server records the process that started it as its
  // presence row's host, and that process is the one whose session file or lock makes the chat live. Of that host's
  // open rows the newest whose server still runs answers, so a row a reused pid left behind names nothing. A row that
  // reports as the other tool never answers: a lock or session file a crashed tool left can name a pid the other tool
  // now runs under. With two processes on one chat, the first that has a session answers.
  const serverRuns = (pid: number | null): boolean => {
    if (pid === null || !Number.isInteger(pid) || pid <= 1) return false
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const OTHER_TOOL: Record<string, string> = { claude: 'copilot', copilot: 'claude-code' }
  const chatSession = (pids: readonly number[], tool: string): string | null => {
    const other = OTHER_TOOL[tool]
    for (const pid of pids) {
      const row = listHostSessions(db, pid).findLast((candidate) => candidate.agent !== other && serverRuns(candidate.server_pid))
      if (row) return row.session
    }
    return null
  }
  const ownership = new Map<string, { key: string; at: number; value: { version: string | null } | null }>()
  let hostsCache: { key: string; at: number; value: AgentHosts } | undefined
  const agentHosts = (baked: BakedInfo | null): AgentHosts => {
    const lookup = baked?.schema === 2 ? releaseRuntime(baked) : null
    const installedDir = lookup?.runtime?.dir ?? null
    const key = JSON.stringify([
      agentConfigFiles(agentHome).map((file) => [entryStamp(file), targetStamp(file)]),
      runtimeRootStamp(runtimeRoot),
      installedDir,
      baked?.version ?? null,
    ])
    const now = Date.now()
    if (hostsCache && hostsCache.key === key && now - hostsCache.at < RUNTIME_LOOKUP_BACKSTOP_MS) {
      return hostsCache.value
    }
    try {
      let verifiedDir: string | null = null
      try {
        verifiedDir = installedDir ? realpathSync(installedDir) : null
      } catch {
        verifiedDir = null
      }
      const checked = new Set<string>()
      const value = readAgentHosts({
        home: agentHome,
        runtimeRoot,
        checkRuntime: (dir, runtimeId) => {
          if (dir === verifiedDir) return { version: baked?.version ?? null }
          checked.add(dir)
          const stamp = `${entryStamp(dir)}|${entryStamp(resolve(dir, MANIFEST_FILE))}`
          const hit = ownership.get(dir)
          if (hit && hit.key === stamp && now - hit.at < RUNTIME_LOOKUP_BACKSTOP_MS) return hit.value
          const verified = registeredRuntimeVersion(dir, runtimeId, verify)
          ownership.set(dir, { key: stamp, at: now, value: verified })
          return verified
        },
      })
      for (const dir of ownership.keys()) if (!checked.has(dir)) ownership.delete(dir)
      hostsCache = { key, at: now, value }
      return value
    } catch {
      hostsCache = undefined
      return UNKNOWN_HOSTS
    }
  }

  // Issue #294: what Setup's Runtimes block lists. Re-read when a host config
  // the prune gate reads (link or target), a mesh agent's start profile or
  // shim (#695) or the runtime root changes, and
  // otherwise after the same backstop. Each runtime folder's manifest is read
  // once per stamp of the folder and its manifest, and an unused one's folder
  // walked once (the only walk, about 40 ms for a 4,000-file runtime), so a
  // read with nothing changed reads stamps alone and a host config change
  // walks nothing. A read that throws is answered as unavailable and never
  // cached.
  const measureFolder = opts.runtimeMeasurer ?? measureRuntime
  const measures = new Map<string, { key: string; at: number; value: RuntimeMeasure | null }>()
  let runtimesCache: { key: string; at: number; value: RuntimeInventory } | undefined
  const runtimeInventory = (current: string | null): RuntimeInventory | null => {
    const meshDirs = meshDirsOf(agentHome)
    const key = JSON.stringify([
      referenceFiles(agentHome).map((file) => [entryStamp(file), targetStamp(file)]),
      meshAgentsStamp(meshDirs),
      runtimeRootStamp(runtimeRoot),
      pinsStamp(runtimeRoot),
      current,
    ])
    const now = Date.now()
    if (runtimesCache && runtimesCache.key === key && now - runtimesCache.at < RUNTIME_LOOKUP_BACKSTOP_MS) {
      return runtimesCache.value
    }
    try {
      const seen = new Set<string>()
      const value = readRuntimes({
        home: agentHome,
        runtimeRoot,
        current,
        meshDirs,
        measure: (dir, runtimeId, walk) => {
          seen.add(dir)
          const stamp = `${entryStamp(dir)}|${entryStamp(resolve(dir, MANIFEST_FILE))}`
          const hit = measures.get(dir)
          if (hit && hit.key === stamp && now - hit.at < RUNTIME_LOOKUP_BACKSTOP_MS && (!walk || hit.value?.intact !== null)) {
            return hit.value
          }
          const measured = measureFolder(dir, runtimeId, walk)
          measures.set(dir, { key: stamp, at: now, value: measured })
          return measured
        },
      })
      for (const dir of measures.keys()) if (!seen.has(dir)) measures.delete(dir)
      runtimesCache = { key, at: now, value }
      return value
    } catch {
      runtimesCache = undefined
      return null
    }
  }

  // boot id lets a long-lived tab detect a server restart (= likely deploy)
  // and reload itself instead of polling forever with stale frontend code. A guest's viewer is
  // built anew when the owner changes its list (#701), which is no restart, so guests share one
  const boot = scope ? GUEST_BOOT : new Date().toISOString()
  app.use('*', async (c, next) => {
    await next()
    c.res.headers.set('x-inbox-boot', boot)
    // #701 slice 5: a guest's every answer names its list in a short tag, so the guest's Mac sees
    // the owner's Change projects on its next request and reads /api/version again. PR 4: the tag
    // covers all of /api/version's scope (agents and names too), so a switch flip or a rename does the same
    const tag = scopeTagOf(c)
    if (tag) c.res.headers.set('x-agent-inbox-scope', tag)
  })
  function scopeTagOf(c: Context): string | null {
    if (!scope) return null
    let shown: unknown = scope
    try {
      const guest = guestOf(c)
      if (guest) shown = { projects: scope, ...guestScope(db, guest) }
    } catch {
      // the answer goes out tagged with its list alone
    }
    return createHash('sha256').update(JSON.stringify(shown)).digest('hex').slice(0, 8)
  }

  const allItems = snapshot('items', () => {
    const page = listItemsPage(db, RECENT_CLOSED_ITEMS, RECENT_OUTCOMES, scope)
    return { ...groupItems(page.items), history: page.history }
  })
  // Issue #184: the complete History list (closed items plus open milestones,
  // exactly the `done` group of the unpaged items), fetched only while a surface
  // needs older history. Its own representation and validator: it changes only
  // when closed history or a milestone does, and no other route can revalidate it.
  app.get('/api/items/history', snapshot('history-items', () => ({ done: groupItems(listItems(db, { projects: scope })).done })))
  // Issue #156: the Electron dock watcher polls every 3 seconds from the main
  // process and reads only needsYou. `?scope=attention` serves the same Grouped
  // shape built from the open questions alone. It is a separate cached
  // representation with its own validator, so neither can revalidate the other;
  // any other query string keeps the full response.
  const attentionItems = snapshot('attention-items', () => groupItems(listOpenAsks(db, scope)))
  app.get('/api/items', (c, next) => (c.req.query('scope') === 'attention' ? attentionItems : allItems)(c, next))

  // The build stamp (#40) rides along here rather than on its own route: the
  // Setup panel is the one surface that asks "which build is this", and it is
  // fetched ONCE per page load, never on the 3s poll. The git probe behind it is
  // memoized for STAMP_TTL_MS, so a reload storm costs no extra processes.
  app.get('/api/setup', async (c) => {
    const baked = readBakedInfo(bakedPath)
    // The stamp is a nicety; the registration commands are the reason this panel
    // exists. A probe that throws must cost the human the ONE line, never the
    // whole panel — which is what a 500 here would do (renderSetup's catch
    // leaves the section empty).
    let build: BuildStamp | null = null
    try {
      build = await stamp(baked, process.cwd())
    } catch {
      build = null
    }
    const lookup = baked?.schema === 2 ? releaseRuntime(baked) : null
    const agents = agentsInfo(baked, lookup, agentHosts(baked), readCliShim(agentHome))
    const inventory = runtimeInventory(lookup?.source?.runtimeId ?? null)
    const runtimes: RuntimesInfo | null = inventory && { ...inventory, removable: canPrune(baked, lookup) }
    return c.json({ ...setupInfo(baked, runtimeHostKey, lookup), agents, runtimes, build })
  })

  if (opts.ownerToken) {
    app.get('/api/owner', (c) => c.json({ token: opts.ownerToken }))
  }

  // #701: a guest sees its projects' sessions as their cards draw them, and nothing of where or how
  // one runs on the hub (machine, desk, pane, server, host or remote session, launch, messages)
  // #709: an opencode subagent session's row names the card it goes under (`parent_session`).
  // Read-only and fail-open: no answer from opencode's database means no link.
  app.get('/api/activity', (c) => {
    const rows = listActivity(db, scope ? { projects: scope } : {})
    const parentOf = opencodeLinks(rows, opts.opencodeSessions)
    const linked = rows.map((row) => {
      const parent = parentOf.get(row.session)
      return parent ? { ...row, parent_session: parent } : row
    })
    return c.json(scope
      ? linked.map((row) => Object.fromEntries([...GUEST_SESSION_FIELDS, 'parent_session'].filter((key) => key in row).map((key) => [key, (row as Record<string, unknown>)[key]])))
      : linked)
  })

  // Read by the viewer at page load, whenever the Agents home or a session panel
  // opens and after a Setup install — never on the poll. Local reads only, no git, no network.
  // `mesh` only when mesh.json names an agent this build knows; otherwise the bytes are
  // exactly as before the agent cards view (its design §3.3).
  app.get('/api/version', (c) => {
    const baked = readBakedInfo(bakedPath)
    // #701: a guest learns the hub's version and name, and its own projects; nothing of the hub's agents.
    // Shared project: and its person, where its agents are on, and the names of its projects' people
    if (scope) {
      const guest = guestOf(c)
      return c.json({
        current: baked?.schema === 2 ? baked.version ?? null : AGENT_INBOX_VERSION, mode: baked?.schema === 2 ? 'release' : 'dev', ...where,
        scope: { projects: scope, ...(guest ? guestScope(db, guest) : {}) },
      })
    }
    const registered = agentHosts(baked)
    const hosts = { claude: hostVersion(registered.claude), copilot: hostVersion(registered.copilot), opencode: hostVersion(registered.opencode) }
    const meshKey = opts.mesh?.version()
    const mesh = meshKey ? { mesh: meshKey } : {}
    // Shared project: the names the page draws on a friend's cards and steps; ids only, never a login
    const named = listPeople(db).filter((person): person is { id: string; name: string } => person.name !== null)
    const names = named.length ? { names: Object.fromEntries(named.map((person) => [person.id, person.name])) } : {}
    if (baked?.schema !== 2) {
      return c.json({ current: AGENT_INBOX_VERSION, mode: 'dev', runtimeInstalled: null, updatable: false, hosts, ...where, ...mesh, ...names } satisfies AgentVersion)
    }
    const lookup = releaseRuntime(baked)
    return c.json({
      current: baked.version ?? null,
      mode: 'release',
      runtimeInstalled: lookup?.runtime ? true : lookup?.source ? false : null,
      updatable: canUpdateAgents(baked, lookup),
      hosts,
      ...where,
      ...mesh,
      ...names,
    } satisfies AgentVersion)
  })

  // The agent cards view (design 2026-11-09-agent-cards-view-design.md §4.5, §4.7). Built
  // fresh per read from src/mesh-agents.ts's in-memory records, not a retained snapshot: the
  // tag hashes the bytes, so a 304 means identical bytes. Reading never starts a check.
  app.get('/api/mesh/agents', (c) => {
    c.header('Cache-Control', 'no-store')
    const body = JSON.stringify(opts.mesh?.body() ?? { on: false, agents: [] })
    const etag = `"mesh-agents-${createHash('sha256').update(body).digest('hex')}"`
    c.header('ETag', etag)
    if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
    return c.body(body, 200, { 'Content-Type': 'application/json' })
  })
  // Run history (cards view V5 §5.7): one agent's run records, read only when a page asks.
  // Built fresh per read like /api/mesh/agents, with an ETag over the bytes; no snapshot.
  // Without opts.mesh, or with the mesh off, it is off and touches no run file.
  app.get('/api/mesh/agents/runs', (c) => {
    c.header('Cache-Control', 'no-store')
    const name = c.req.query('name')
    const data = !name ? undefined : opts.mesh ? opts.mesh.runs(name) : { on: false, runs: [] }
    if (!data) return c.json({ ok: false, error: 'expected ?name=<agent>' }, 400)
    const body = JSON.stringify(data)
    const etag = `"mesh-runs-${createHash('sha256').update(body).digest('hex')}"`
    c.header('ETag', etag)
    if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
    return c.body(body, 200, { 'Content-Type': 'application/json' })
  })
  // The only way a check starts: an open or a Refresh press, for every agent or (with `name`)
  // one, as opening an agent tab does (cards view V5 §3.4). Answers once the checks end.
  app.post('/api/mesh/agents/refresh', async (c) => {
    const body = await c.req.json().catch(() => null) as unknown
    const { trigger, name, ...rest } = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>
    if ((trigger !== 'open' && trigger !== 'refresh') || Object.keys(rest).length
      || (name !== undefined && typeof name !== 'string')) {
      return c.json({ ok: false, error: 'expected {"trigger":"open"|"refresh","name"?:string}' }, 400)
    }
    const known = await (opts.mesh?.trigger(trigger, name as string | undefined) ?? Promise.resolve(name === undefined))
    return c.json(known ? { ok: true } : { ok: false, error: 'not configured' })
  })

  // Read-only, truthful claim-interval history for the dashboard: independent
  // of `/api/activity` and never imported into any attention/badge path.
  // `since_ms` is optional; when present it must be a finite number of epoch
  // milliseconds — a malformed value is a 400, not a silently-ignored filter.
  //
  // Conditional (issue #185), but never on database tokens: time alone changes
  // these bytes once an open span goes cold and gains its capped end. The tag
  // hashes the bytes plus the window and project that selected them, so a 304
  // means identical bytes and no two windows share a validator. Nothing is
  // cached; a failed read throws before any tag exists.
  app.get('/api/activity/history', (c) => {
    const project = c.req.query('project') || null
    const sinceParam = c.req.query('since_ms')
    let sinceMs: number | null = null
    if (sinceParam !== undefined) {
      const parsed = Number(sinceParam)
      if (!Number.isFinite(parsed) || !Number.isFinite(new Date(parsed).getTime())) {
        return c.json({ ok: false, error: 'since_ms must be a valid epoch-millisecond date' }, 400)
      }
      sinceMs = parsed
    }
    c.header('Cache-Control', 'no-store')
    const body = JSON.stringify(listActivitySpans(db, { project: project ?? undefined, sinceMs: sinceMs ?? undefined, projects: scope }))
    // JSON.stringify never emits a raw newline, so the key cannot run into the body.
    const etag = `"activity-history-${createHash('sha256')
      .update(salt).update(`${JSON.stringify([project, sinceMs])}\n`).update(body).digest('hex')}"`
    c.header('ETag', etag)
    if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
    return c.body(body, 200, { 'Content-Type': 'application/json' })
  })

  // issue #30 — the cached PR state, one row per (repo, branch). Deliberately
  // PURE: it never triggers a gh fetch, so the frontend's 3s poll can hit it
  // freely. The only writer is the poller src/viewer-server.ts starts.
  // Issue #288: its bytes depend on the database alone (the poller writes them
  // through store.ts, and the previews it keeps follow open items and active
  // plans), so it is a retained representation with its own validator.
  app.get('/api/links', snapshot('links', () => listSourceLinks(db, scope)))

  // Help → Logs: the tail of this Mac's own log files, read fresh each time (src/logs.ts). Hub-only.
  app.get('/api/logs', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ logs: readLogs({ dbPath: db.name, meshDirs: meshDirsOf(agentHome) }) })
  })

  // Help → What agents are told: what Set up agents installs, from this build's docs and the mesh dir's skills. Hub-only.
  app.get('/api/agents-told', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(agentsTold({ docsDir: opts.docsDir ?? resolve(process.cwd(), 'docs'), meshDir: meshDirsOf(agentHome)[0]!, home: agentHome }))
  })

  // The shared location's copies of the files cards name (src/shared-location.ts): the newest 2,000
  // links, built fresh per read like /api/mesh/agents, with an ETag over the bytes; no snapshot reads
  // its tables. Read-only, for the page and a paired Mac alike. Its status and setup routes follow.
  app.get('/api/shared-location/files', (c) => {
    c.header('Cache-Control', 'no-store')
    const body = JSON.stringify(listSharedFiles(db, 2000))
    const etag = `"shared-files-${createHash('sha256').update(body).digest('hex')}"`
    c.header('ETag', etag)
    if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
    return c.body(body, 200, { 'Content-Type': 'application/json' })
  })
  sharedLocationRoutes(app, opts.shared, opts.sharedPaired === true ? 'paired' : opts.sharedGate ?? null)
  // Shared project: a guest's agents' calls, on a guest's scoped viewer only; never the loopback app or
  // the owner's remote app, and on the remote entry only past GUEST_ROUTES (src/shared-calls.ts)
  if (scope) sharedCallRoutes(app, db, guestOf)

  // Issue #103: the sub-issue graph, reconciled purely from cached GitHub
  // snapshots and the issues that open items and active or archived plans link
  // (src/issue-graph.ts). Its bytes depend on the database alone, so it is its
  // own retained representation with its own validator. /api/items and
  // /api/boards carry no GitHub data, so a snapshot write never changes their
  // bytes. Empty until the viewer's poller (PR1b) writes snapshots.
  app.get('/api/issues', snapshot('issues', () =>
    buildIssueGraph(listIssueSnapshots(db), issueKeySets(listIssueEntities(db, scope), listSourceLinks(db, scope)))))

  // Issue #411: the human's messages to MCP sessions, open ones and the newest
  // closed ones. Built from the database alone, so it is a retained
  // representation with its own validator.
  app.get('/api/messages', snapshot('messages', () => listSessionMessages(db, scope)))

  // Issue #412 step 3: driven-session launches. The list is launch facts only
  // (no prompt, no process ids), so it is a retained representation; whether a
  // running launch's driver is alive is read fresh, per launch, from its lease.
  // The page reads none of these unless the app's "Start sessions from Agent
  // Inbox" switch is on (design §9).
  app.get('/api/launches', conditionalSnapshot(db, 'launches', () => listLaunches(db)))
  app.get('/api/launches/:id', (c) => {
    c.header('Cache-Control', 'no-store')
    const launch = getLaunch(db, c.req.param('id'))
    if (!launch) return c.json({ ok: false, error: 'no such launch' }, 404)
    const driver = launch.status !== 'running' ? null : launchDriverAlive(db, launch.id) ? 'running' : 'lost'
    return c.json({ ...launchView(launch), driver })
  })
  app.get('/api/launches/:id/prompt', (c) => {
    c.header('Cache-Control', 'no-store')
    const launch = getLaunch(db, c.req.param('id'))
    if (!launch) return c.json({ ok: false, error: 'no such launch' }, 404)
    return c.json({ prompt: launch.prompt })
  })

  // #586: every Claude Code and Copilot CLI chat on this Mac, from metadata only. Read-only.
  app.get('/api/chats', async (c) => {
    const all = c.req.query('all')
    if (all !== undefined && all !== '1') return c.json({ ok: false, error: 'expected ?all=1' }, 400)
    const withUsage = c.req.query('usage')
    if (withUsage !== undefined && withUsage !== '1') return c.json({ ok: false, error: 'expected ?usage=1' }, 400)
    c.header('Cache-Control', 'no-store')
    const body = chatsResponse(chats.read(), { all: all === '1', claudeDays: chats.claudeDays(), sessionFor: chatSession })
    if (withUsage !== '1') return c.json(body)
    // #693: each Claude Code chat's tokens, "counting" while the counter has not reached it. A chat the counter has no
    // transcript for once nothing is counting (gone since the index read it) carries none.
    // Release 2: each Copilot chat's, from its log's shutdowns. A chat still running says "pending" (its tokens come when
    // it ends), whatever earlier legs it has: a total without the running leg would read as the chat's.
    await passBriefly()
    const at = Date.now()
    const counting = usage.summary(at).counting
    const copilotCounting = usage.tools?.(at).copilot.counting ?? false
    const copilotUsage = (chat: { id: string; live: boolean }): ChatUsage | null => {
      if (!usage.copilotChat) return null
      const counted = usage.copilotChat(chat.id) ?? (copilotCounting ? { state: 'counting' as const } : null)
      if (chat.live && counted?.state !== 'uncounted') return { state: 'pending' }
      return counted
    }
    return c.json({
      ...body,
      chats: body.chats.map((chat) => {
        const counted = chat.tool === 'claude' ? usage.chat(chat.id) ?? (counting ? { state: 'counting' as const } : null)
          : chat.tool === 'copilot' ? copilotUsage(chat) : null
        return counted ? { ...chat, usage: counted } : chat
      }),
    })
  })

  // #693: the usage panel at the top of Find's Chats list: Claude Code's day windows, each message id once, and the
  // model servers' runs from their run records. Read-only; it waits for a counting pass like ?usage=1. With ?range=
  // (24h, 7d or 30d, rolling back from now, or from ?end_ms= on a whole second within 5 minutes of this Mac's clock,
  // #787) the reply also carries Home's card's token timeline; end_ms without range, and any other range or end_ms,
  // is refused before anything is counted.
  app.get('/api/usage', async (c) => {
    c.header('Cache-Control', 'no-store')
    const requested = c.req.query('range')
    const range = requested === undefined ? undefined : USAGE_RANGES.get(requested)
    if (requested !== undefined && !range) return c.json({ ok: false, error: 'expected ?range=24h, 7d or 30d' }, 400)
    const endParam = c.req.query('end_ms')
    if (endParam !== undefined && !range) return c.json({ ok: false, error: 'expected end_ms with range' }, 400)
    const endMs = endParam === undefined ? undefined : Number(endParam)
    if (endParam !== undefined && (!/^\d{1,15}$/.test(endParam) || endMs! % 1000 !== 0 || Math.abs(endMs! - Date.now()) > USAGE_END_SKEW_MS)) {
      return c.json({ ok: false, error: 'expected end_ms on a whole second within 5 minutes' }, 400)
    }
    await passBriefly()
    const at = Date.now()
    const midnight = new Date(at)
    midnight.setHours(0, 0, 0, 0)
    midnight.setDate(midnight.getDate() - 6)
    // #693 release 2: Copilot's and OpenCode's day windows beside Claude Code's (absent from a stand-in counter)
    const body = { claude: usage.summary(at), ...(usage.tools?.(at) ?? {}), models: { ...(opts.mesh?.usage(midnight.getTime()) ?? { on: false }), readAt: new Date(at).toISOString() } }
    if (!range) return c.json(body)
    // both edges on whole seconds, as the counter keeps a record's time, so a record lands in the bucket its millisecond does
    const end = endMs ?? Math.ceil(at / 1000) * 1000
    const start = end - range.ms
    let timer: ReturnType<typeof setTimeout> | undefined
    const stalled = new Promise<UsageTimeline>((done) => {
      timer = setTimeout(() => done({ startMs: start, bucketMs: range.bucketMs, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 1 }), opts.usageTimelineWaitMs ?? 10_000)
    })
    const maps = timelineProjects(at)
    const timeline = await Promise.race([usage.timeline(start, end, range.bucketMs, maps.claude, maps.copilot), stalled])
    clearTimeout(timer)
    return c.json({ ...body, timeline: timeline.opencode ? { ...timeline, opencode: opencodeProjects(timeline.opencode) } : timeline })
  })

  // #586 phase 2: one Copilot chat and the launch that holds it, read fresh. Main reads it before it continues a
  // chat. It writes nothing and starts nothing, and nothing calls it yet. The id is a lowercase UUID before it
  // becomes a path segment under the Copilot home; the index reads only that chat's own folder.
  app.get('/api/chats/copilot/:id', (c) => {
    const id = c.req.param('id')
    if (!isChatId(id)) return c.json({ ok: false, error: 'expected a chat id' }, 400)
    c.header('Cache-Control', 'no-store')
    return c.json({ chat: chats.readCopilot(id), launch: launchForChat(db, id) })
  })

  // Issue #412 step 3: what Electron main reads and writes for a launch, as it
  // answers native notifications (it cannot load the store itself in a dev
  // build). None of these starts anything or approves anything: a launch starts
  // only from main after its native confirmation, and an approval counts only
  // with main's signature, which the driver checks.
  app.get('/api/launch-folders', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(listLaunchFolders(db))
  })
  app.post('/api/launches/:id/stop', (c) => {
    const id = c.req.param('id')
    const status = LAUNCH_ID.test(id) ? requestLaunchStop(db, id) : null
    return c.json(status ? { ok: true, status } : { ok: false })
  })
  app.post('/api/launches/:id/close', (c) => c.json(closeLostLaunch(db, c.req.param('id'))))
  // Interrupt and send (§5.3): the page has sent the message; the driver
  // cancels its running turn and sends it with the interrupt notice.
  app.post('/api/launches/:id/interrupt', (c) => c.json({ ok: requestLaunchInterrupt(db, c.req.param('id')) }))
  // Park now (§7): the driver parks at its next idle point, keeping the session
  // to resume. Like Stop, the human's own capability over a running launch.
  app.post('/api/launches/:id/park', (c) => c.json({ ok: requestLaunchPark(db, c.req.param('id')) }))
  // Take over in Terminal (step 5, §3.5): Electron main hands the launch off (a
  // parked one at once, a running one through its driver) and polls this until
  // it is handed off, then opens Terminal on `copilot --resume=<session>` itself.
  // Like Stop, the human's own capability; it starts nothing.
  app.post('/api/launches/:id/hand-off', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(handOffForTerminal(db, c.req.param('id')))
  })
  app.post('/api/launches/:id/hand-off/withdraw', (c) => c.json({ ok: withdrawLaunchHandOff(db, c.req.param('id')) }))
  // Forget (#478): Electron main deletes an ended launch at the revision its own confirmation
  // showed, then its log folders go, as the 30-day prune's do. Exactly { revision }; like Stop,
  // the human's own capability, and it removes no worktree, branch or Copilot session.
  app.post('/api/launches/:id/forget', async (c) => {
    const body = await c.req.json().catch(() => null) as unknown
    const fields = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
    if (!fields || Object.keys(fields).join() !== 'revision' || !Number.isSafeInteger(fields.revision) || (fields.revision as number) < 1) {
      return c.json({ ok: false, error: 'the body must be exactly { revision }' }, 400)
    }
    const id = c.req.param('id')
    const result = forgetLaunch(db, id, fields.revision as number)
    if (result.ok && isAbsolute(db.name)) {
      for (const dir of ['launches', 'drivers']) rmSync(resolve(dirname(db.name), dir, id), { recursive: true, force: true })
    }
    return c.json(result)
  })
  // The transcript panel (§3.6): the driver's event log from a byte offset, at
  // most 256 KiB of whole lines a read, read only while the panel is open. An
  // offset past the end means the log rotated: it starts again from 0.
  app.get('/api/launches/:id/events', (c) => {
    c.header('Cache-Control', 'no-store')
    const launch = getLaunch(db, c.req.param('id'))
    if (!launch) return c.json({ ok: false, error: 'no such launch' }, 404)
    const raw = c.req.query('after') ?? '0'
    const after = /^\d{1,15}$/.test(raw) ? Number(raw) : null
    if (after === null) return c.json({ ok: false, error: 'after must be a byte offset' }, 400)
    return c.json(readLaunchEvents(launchEventsPath(db, launch.id), after))
  })
  app.get('/api/launch-asks/:id', (c) => {
    c.header('Cache-Control', 'no-store')
    const ask = getLaunchAsk(db, c.req.param('id'))
    return ask ? c.json(ask) : c.json({ ok: false, error: 'no such ask' }, 404)
  })
  // Exactly { revision, optionId, signature }: a non-negative integer, an option
  // id and 64 lowercase hex characters. Anything else is a 400 before any store
  // call; the driver still verifies the signature itself.
  app.post('/api/launch-asks/:id/answer', async (c) => {
    const body = await c.req.json().catch(() => null) as unknown
    const fields = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
    const { revision, optionId, signature } = fields ?? {}
    if (!fields || Object.keys(fields).sort().join() !== 'optionId,revision,signature'
      || !Number.isSafeInteger(revision) || (revision as number) < 0
      || typeof optionId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(optionId)
      || typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) {
      return c.json({ ok: false, error: 'the body must be exactly { revision, optionId, signature }' }, 400)
    }
    return c.json(answerLaunchAsk(db, c.req.param('id'), { revision: revision as number, optionId, signature }))
  })

  // Issue #412 step 3: closing an app launch's ask here would leave its driver
  // waiting on a request nobody can answer, so these refuse it like the reply
  // route (a store-level refusal, 200); the driver settles its own asks.
  app.post('/api/items/:id/resolve', (c) => {
    if (isLaunchAsk(db, c.req.param('id'))) return c.json({ ok: false, reason: 'launch_ask' })
    // shared project: the human's Resolve closes any card in the owner's Inbox, a guest's agent's included
    resolveItem(db, c.req.param('id'), undefined, undefined, { anyone: true })
    return c.json({ ok: true })
  })

  // Issue #612: Acknowledge resolves an open hand-off and refuses anything else.
  // A refusal (an unknown id, a question, a milestone, a closed hand-off) is a
  // store-level 200 { ok: false, reason }, like the launch-ask and later routes.
  app.post('/api/items/:id/acknowledge', (c) => c.json(shared({ item: c.req.param('id') }, () => acknowledgeHandoff(db, c.req.param('id')))
    ?? { ok: false, reason: 'not_found' }))

  app.post('/api/items/:id/dismiss', (c) => {
    if (isLaunchAsk(db, c.req.param('id'))) return c.json({ ok: false, reason: 'launch_ask' })
    dismissItem(db, c.req.param('id'))
    return c.json({ ok: true })
  })

  app.post('/api/items/:id/annotate', async (c) => {
    const body = await c.req.json<{ text?: unknown }>().catch(() => null)
    if (typeof body?.text !== 'string') return c.json({ ok: false, error: 'text must be a string' }, 400)
    const id = c.req.param('id')
    const text = body.text
    const by = answererOf(c)
    const answered = unlessNotYours(c, () => shared({ item: id }, () => (isLaunchAsk(db, id) ? { ok: false, reason: 'launch_ask' } : { ok: annotateItem(db, id, text, by) })))
    return answered instanceof Response ? answered : c.json(answered ?? { ok: false })
  })

  app.post('/api/items/:id/reply', async (c) => {
    const {
      text,
      context,
      kind,
      intent_client_id: intentClientId,
      intent_sequence: intentSequence,
      intent_action_id: intentActionId,
      expect_answer: expectAnswer,
    } = (await c.req.json<{
      text?: unknown
      context?: unknown
      kind?: unknown
      intent_client_id?: unknown
      intent_sequence?: unknown
      intent_action_id?: unknown
      expect_answer?: unknown
    }>().catch(() => null)) ?? {}
    // Invalid input is a 400 before any store call (issue #163); it used to
    // throw out as a 500. An explicit '' is still the clear.
    if (typeof text !== 'string') return c.json({ ok: false, error: 'text must be a string' }, 400)
    if (context !== undefined && typeof context !== 'string') {
      return c.json({ ok: false, error: 'context must be a string' }, 400)
    }
    const parsedKind = kind === undefined ? 'answer' : responseKind(kind)
    if (parsedKind === null) return c.json({ ok: false, error: 'invalid response kind' }, 400)
    const expected = expectedAnswer(expectAnswer)
    if (expected === null) return c.json({ ok: false, error: 'invalid expected answer' }, 400)
    const hasIntentClient = intentClientId !== undefined
    const hasIntentSequence = intentSequence !== undefined
    const hasIntentAction = intentActionId !== undefined
    if (new Set([hasIntentClient, hasIntentSequence, hasIntentAction]).size !== 1) {
      return c.json({ ok: false, error: 'reply intent metadata must be complete' }, 400)
    }
    const clientId = typeof intentClientId === 'string' ? intentClientId.trim() : ''
    const actionId = typeof intentActionId === 'string' ? intentActionId.trim() : ''
    if (hasIntentClient && (
      !clientId
      || clientId.length > 128
      || !actionId
      || actionId.length > 128
      || typeof intentSequence !== 'number'
      || !Number.isSafeInteger(intentSequence)
      || intentSequence < 1
    )) {
      return c.json({ ok: false, error: 'invalid reply intent metadata' }, 400)
    }
    // Issue #412 step 3: an app launch's ask is answered only by Electron main's
    // signed answer (the driver ignores any other), so this route refuses it, a
    // store-level refusal like any other (200), rather than record an answer
    // that nothing will act on.
    // A refusal is ok:false (an already-picked-up reply cannot be silently
    // blanked out, src/store.ts). Issue #322 adds, additively, whether this
    // request wrote anything (an exact replay is answered from its record) and
    // the answer it left; a page that reads only `ok` sees what it always did.
    // Issue #321: a reply that expected another answer is refused with
    // reason 'answer_changed', still a 200.
    const id = c.req.param('id')
    const by = answererOf(c)
    const result = unlessNotYours(c, () => shared({ item: id }, () => (isLaunchAsk(db, id) ? { ok: false, reason: 'launch_ask' } : replyItem(
      db,
      id,
      text,
      context,
      parsedKind,
      clientId && actionId && typeof intentSequence === 'number'
        ? { clientId, sequence: intentSequence, actionId }
        : undefined,
      expected,
      by,
    ))))
    return result instanceof Response ? result : c.json(result ?? { ok: false, wrote: false, replayed: false, answer: null })
  })

  app.post('/api/items/:id/snooze', async (c) => {
    const body = await c.req.json<{ until?: unknown }>().catch(() => null)
    const until = snoozeUntil(body?.until)
    if (until === undefined) return c.json({ ok: false, error: 'until must be a date or null' }, 400)
    const ok = snoozeItem(db, c.req.param('id'), until)
    return c.json({ ok })
  })

  // Issue #217 — "I'll take a while". `until` is required: a date asks the
  // asking Copilot session's watcher to wait quietly until then, and an explicit
  // null stops it for good. A dropped field is a 400, never the final stop.
  // #247: an optional `defer: true` (the Later section) also pins the question
  // or snoozes it to the same time, in the same write.
  app.post('/api/items/:id/stop-waiting', async (c) => {
    const body = await c.req.json<{ until?: unknown; defer?: unknown }>().catch(() => null)
    const until = snoozeUntil(body?.until)
    if (until === undefined) return c.json({ ok: false, error: 'until must be a date or null' }, 400)
    const defer = deferField(body?.defer)
    if (defer === null) return c.json({ ok: false, error: 'defer must be a boolean' }, 400)
    const ok = stopItemWatch(db, c.req.param('id'), until, { defer })
    return c.json({ ok })
  })

  // Issue #247 — "Pin for later". `pinned` is the whole instruction: true sets
  // the question aside, false brings it back. There is no default, so a dropped
  // field is a 400 rather than a silent pin or unpin.
  app.post('/api/items/:id/later', async (c) => {
    const body = await c.req.json<{ pinned?: unknown }>().catch(() => null)
    const pinned = body?.pinned
    if (typeof pinned !== 'boolean') return c.json({ ok: false, error: 'pinned must be a boolean' }, 400)
    const ok = pinItem(db, c.req.param('id'), pinned)
    return c.json(ok ? { ok: true } : { ok: false, reason: 'not_pinnable' })
  })

  const allBoards = snapshot('boards', () => listBoards(db, { projects: scope }))
  // Issue #287: the same dock watcher read every plan, every row and all of their
  // background every 3 seconds as well. `?scope=attention` serves the same shape
  // narrowed to the plans holding a blocked row and to those rows, as its own
  // cached representation with its own validator, so neither can revalidate or
  // evict the other; any other query string keeps the full response.
  const attentionBoards = snapshot('attention-boards', () => listBoardsWithBlockedRows(db, scope))
  app.get('/api/boards', (c, next) => (c.req.query('scope') === 'attention' ? attentionBoards : allBoards)(c, next))

  // Slow links, step 2: the page reads the whole list only in pieces. `/tags` names each active
  // plan, in the list's order, with a tag of its bytes (its own conditional snapshot), and
  // `/plans?ids=` returns the plans the page does not hold at their current tag, each exactly as
  // the list carries it, with that tag. `ids` follows the rule of /api/boards/archived/plans. The
  // page never revalidates `/plans`, so it carries no ETag and nothing is retained.
  app.get('/api/boards/tags', snapshot('boards-tags', () => ({
    plans: listBoards(db, { projects: scope }).map((plan) => ({ id: plan.id, tag: planTag(plan) })),
  })))
  app.get('/api/boards/plans', (c) => {
    const ids = lingeringPlanIds(c.req.query('ids'))
    if (!ids) return c.json({ ok: false, error: `ids must be 1-${MAX_LINGERING_PLANS} comma-separated plan ids` }, 400)
    c.header('Cache-Control', 'no-store')
    const wanted = new Set(ids)
    // one snapshot: a plan's own fields and its rows come from the same commit
    const plans = db.transaction(() => listBoards(db, { projects: scope }))()
      .filter((plan) => wanted.has(plan.id)).map((plan) => ({ tag: planTag(plan), plan }))
    return c.body(JSON.stringify({ plans }), 200, { 'Content-Type': 'application/json' })
  })

  // Issue #299: the complete archived plans, every row with all of its
  // background, read only while a surface needs them (the archived fold, a plan
  // lingering after its agent archived it, search, a deep link, Handoffs or Plan
  // flow). The poll reads the summary below instead: each archived plan in
  // brief, so counts, the rail, issue activity and the Dashboard stay exact
  // without the list. Each is its own representation with its own validator.
  app.get('/api/boards/archived', snapshot('archived-boards', () => listBoards(db, { status: 'archived', projects: scope })))
  app.get('/api/boards/archived/summary', snapshot('archived-summary', () => listArchivedSummary(db, RECENT_OUTCOMES, scope)))

  // Issue #373: the archived plans a viewer draws whole while they linger in
  // Plans (§9), named by `ids`, so a lingering plan no longer keeps the
  // complete list above loading. Like /api/activity/history (#185) the query
  // selects the representation: its bytes are built fresh on every read (a few
  // plans) and depend on the database alone, and its tag hashes them with the
  // ids that selected them, so a 304 means identical bytes and no two sets
  // share a validator. Nothing is retained server-side.
  app.get('/api/boards/archived/plans', (c) => {
    const ids = lingeringPlanIds(c.req.query('ids'))
    if (!ids) return c.json({ ok: false, error: `ids must be 1-${MAX_LINGERING_PLANS} comma-separated plan ids` }, 400)
    c.header('Cache-Control', 'no-store')
    const body = JSON.stringify(listArchivedPlans(db, ids, scope))
    // JSON.stringify never emits a raw newline, so the key cannot run into the body.
    const etag = `"archived-plans-${createHash('sha256').update(salt).update(`${JSON.stringify(ids)}\n`).update(body).digest('hex')}"`
    c.header('ETag', etag)
    if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
    return c.body(body, 200, { 'Content-Type': 'application/json' })
  })

  app.post('/api/boards/:id/archive', async (c) => {
    const body = await c.req.json<{ expected_version?: number }>().catch(() => null)
    if (!Number.isInteger(body?.expected_version)) return c.json({ ok: false, error: 'expected_version required' }, 400)
    const ok = archiveBoard(db, c.req.param('id'), body!.expected_version!)
    return c.json(ok ? { ok: true } : { ok: false, reason: 'version_mismatch' })
  })

  app.post('/api/boards/:id/unarchive', async (c) => {
    const body = await c.req.json<{ expected_version?: number }>().catch(() => null)
    if (!Number.isInteger(body?.expected_version)) return c.json({ ok: false, error: 'expected_version required' }, 400)
    const ok = unarchiveBoard(db, c.req.param('id'), body!.expected_version!)
    return c.json(ok ? { ok: true } : { ok: false, reason: 'version_mismatch' })
  })

  app.post('/api/boards/:id/rows/:rowId/annotate', async (c) => {
    const { text, kind, expected_revision, expected_board_version } = (await c.req.json<{
      text?: unknown
      kind?: unknown
      expected_revision?: number
      expected_board_version?: number
    }>().catch(() => null)) ?? {}
    // As for an item reply (issue #163): invalid input is a 400, never a 500.
    if (typeof text !== 'string') return c.json({ ok: false, error: 'text must be a string' }, 400)
    const parsedKind = kind === undefined ? 'answer' : responseKind(kind)
    if (parsedKind === null) return c.json({ ok: false, error: 'invalid response kind' }, 400)
    if (!Number.isInteger(expected_revision) || !Number.isInteger(expected_board_version)) {
      return c.json({ ok: false, error: 'expected_revision and expected_board_version required' }, 400)
    }
    const by = answererOf(c)
    const ok = unlessNotYours(c, () => shared({ row: c.req.param('rowId'), plan: c.req.param('id') }, () => annotateBoardRow(
      db,
      c.req.param('rowId'),
      text,
      parsedKind,
      expected_revision,
      expected_board_version,
      by,
    )))
    if (ok instanceof Response) return ok
    return c.json(ok ? { ok: true } : { ok: false, reason: 'version_mismatch' })
  })

  app.post('/api/boards/:id/rows/:rowId/snooze', async (c) => {
    const body = await c.req.json<{
      until?: unknown
      expected_revision?: number
      expected_board_version?: number
    }>().catch(() => null)
    if (!Number.isInteger(body?.expected_revision) || !Number.isInteger(body?.expected_board_version)) {
      return c.json({ ok: false, error: 'expected_revision and expected_board_version required' }, 400)
    }
    const until = snoozeUntil(body?.until)
    if (until === undefined) return c.json({ ok: false, error: 'until must be a date or null' }, 400)
    const rowId = c.req.param('rowId')
    const ok = snoozeBoardRow(
      db,
      rowId,
      until,
      body?.expected_revision,
      body?.expected_board_version,
    )
    if (ok) return c.json({ ok: true })
    // Refused against the caller's CURRENT snapshot ⇒ the row itself cannot be
    // snoozed (answered, handled, not blocked, or archived). Anything else, a moved
    // revision or a vanished row, is a stale snapshot (#160).
    const currentBoard = [
      ...listBoards(db),
      ...listBoards(db, { status: 'archived' }),
    ].find((board) => board.rows.some((row) => row.id === rowId))
    const current = currentBoard?.rows.find((row) => row.id === rowId)
    return c.json(
      current
        && current.revision === body?.expected_revision
        && currentBoard?.revision === body?.expected_board_version
        ? { ok: false, reason: 'not_snoozable' }
        : { ok: false, reason: 'version_mismatch' },
    )
  })

  // Issue #217 — the row twin of /api/items/:id/stop-waiting, pinned to the row
  // and board revisions like every other human row action. A refusal against
  // the caller's current pins means the row cannot be stopped (answered, handled,
  // no longer blocked, archived, or already stopped for good).
  app.post('/api/boards/:id/rows/:rowId/stop-waiting', async (c) => {
    const body = await c.req.json<{
      until?: unknown
      defer?: unknown
      expected_revision?: unknown
      expected_board_version?: unknown
    }>().catch(() => null)
    const revision = body?.expected_revision
    const boardRevision = body?.expected_board_version
    if (!Number.isInteger(revision) || !Number.isInteger(boardRevision)) {
      return c.json({ ok: false, error: 'expected_revision and expected_board_version required' }, 400)
    }
    const until = snoozeUntil(body?.until)
    if (until === undefined) return c.json({ ok: false, error: 'until must be a date or null' }, 400)
    const defer = deferField(body?.defer)
    if (defer === null) return c.json({ ok: false, error: 'defer must be a boolean' }, 400)
    const rowId = c.req.param('rowId')
    if (stopBoardRowWatch(db, rowId, until, revision as number, boardRevision as number, { defer })) return c.json({ ok: true })
    const currentBoard = [
      ...listBoards(db),
      ...listBoards(db, { status: 'archived' }),
    ].find((board) => board.rows.some((row) => row.id === rowId))
    const current = currentBoard?.rows.find((row) => row.id === rowId)
    return c.json(
      current && current.revision === revision && currentBoard?.revision === boardRevision
        ? { ok: false, reason: 'not_stoppable' }
        : { ok: false, reason: 'version_mismatch' },
    )
  })

  // Issue #247 — the row twin of /api/items/:id/later, pinned to the row and
  // board revisions like every other human row action. A refusal against the
  // caller's current pins means the row cannot be pinned (answered, handled, no
  // longer blocked, archived, or nothing to unpin); anything else is stale (#160).
  app.post('/api/boards/:id/rows/:rowId/later', async (c) => {
    const body = await c.req.json<{
      pinned?: unknown
      expected_revision?: unknown
      expected_board_version?: unknown
    }>().catch(() => null)
    const pinned = body?.pinned
    const revision = body?.expected_revision
    const boardRevision = body?.expected_board_version
    if (!Number.isInteger(revision) || !Number.isInteger(boardRevision)) {
      return c.json({ ok: false, error: 'expected_revision and expected_board_version required' }, 400)
    }
    if (typeof pinned !== 'boolean') return c.json({ ok: false, error: 'pinned must be a boolean' }, 400)
    const rowId = c.req.param('rowId')
    if (pinBoardRow(db, rowId, pinned, revision as number, boardRevision as number)) return c.json({ ok: true })
    const currentBoard = [
      ...listBoards(db),
      ...listBoards(db, { status: 'archived' }),
    ].find((board) => board.rows.some((row) => row.id === rowId))
    const current = currentBoard?.rows.find((row) => row.id === rowId)
    return c.json(
      current && current.revision === revision && currentBoard?.revision === boardRevision
        ? { ok: false, reason: 'not_pinnable' }
        : { ok: false, reason: 'version_mismatch' },
    )
  })

  // issue #36 — the human's OTHER answer on a blocked row: "I have done my part".
  // The annotate route above is the words; this is the deed, and it is what makes
  // a blocked TASK row clearable at all without the asking agent still being alive.
  //
  // `{ handled: false }` is the undo, and it is the ONE thing here that can be
  // REFUSED: clearRowHandled will not blank a mark an agent has already been
  // handed (un-marking cannot un-tell them). That refusal is a 200 with
  // `{ ok: false }`, never a 4xx — postJSON() in public/app.js keys on the HTTP
  // status to decide "the write never happened", so a refusal dressed as an error
  // would show the human WRITE_FAILED and invite a retry that can never succeed.
  // Exactly the /api/items/:id/reply precedent.
  //
  // A missing `handled` ⇒ MARK. The affirmative action is the default because it
  // is the one the human reaches for, and because a POST that quietly UN-marked
  // would be the most destructive possible reading of a dropped field. A PRESENT
  // non-boolean is no instruction either way (the string "false" must not
  // re-mark), so it is a 400 before any store call — as is an unparseable body,
  // which cannot carry the revision pins (issue #163).
  // `ok:false` also covers an unknown row id: both store writes report whether they
  // matched a row, so the route never claims a success that never touched the
  // database.
  //
  // What the HUMAN sees in that case is NOT a message, despite an earlier version of
  // this comment saying so. A stale click on a row an agent has since deleted is
  // refused here, and then `reloadAndPaint()` destroys the row — and the error slot
  // with it — so the row simply disappears. That is defensible (the row is genuinely
  // gone, and disappearing is the truth) but it is silent, and the client's refusal
  // branch renders the UN-MARK wording for it, which is the wrong sentence. Both are
  // cosmetic only because the frame is unreachable; fix them together if this route
  // ever gains a failure mode that leaves the row on screen.
  app.post('/api/boards/:id/rows/:rowId/handled', async (c) => {
    const body = await c.req.json<{
      handled?: unknown
      expected_revision?: number
      expected_board_version?: number
    }>().catch(() => null)
    if (!Number.isInteger(body?.expected_revision) || !Number.isInteger(body?.expected_board_version)) {
      return c.json({ ok: false, error: 'expected_revision and expected_board_version required' }, 400)
    }
    if (body?.handled !== undefined && typeof body.handled !== 'boolean') {
      return c.json({ ok: false, error: 'handled must be a boolean' }, 400)
    }
    // #701: a guest marks "I've done my part" but never takes one back, the owner's or its own
    if (scope && body?.handled === false) return c.json({ ok: false })
    const rowId = c.req.param('rowId')
    const by = answererOf(c)
    const ok = unlessNotYours(c, () => shared({ row: rowId, plan: c.req.param('id') }, () => (body?.handled === false
      ? clearRowHandled(db, rowId, body?.expected_revision, body?.expected_board_version, by)
      : markRowHandled(db, rowId, body?.expected_revision, body?.expected_board_version, by))))
    if (ok instanceof Response) return ok
    // #701: not in a guest's projects, or not on the plan it named: as an unknown row
    if (ok === null) return c.json({ ok: false })
    if (ok) return c.json({ ok: true })
    const currentBoard = [
      ...listBoards(db, { projects: scope }),
      ...listBoards(db, { status: 'archived', projects: scope }),
    ].find((board) => board.rows.some((row) => row.id === rowId))
    const current = currentBoard?.rows.find((row) => row.id === rowId)
    return c.json(
      current && (
        current.revision !== body?.expected_revision
        || currentBoard?.revision !== body?.expected_board_version
      )
        ? { ok: false, reason: 'version_mismatch' }
        : { ok: false },
    )
  })

  // ── project closure (issue #32) ───────────────────────────────────────────
  // The EFFECTIVE closed set — closures the derived reopen rule has not already
  // undone. Read by public/app.js (title badge, rail fold) AND by
  // electron/main.cjs (dock badge): tenet 3 says one attention set, and the main
  // process cannot see the renderer's localStorage, so this has to be server
  // state rather than a client-side toggle.
  app.get('/api/projects/closed', (c) => c.json(closedProjects(db, scope)))

  // A project's picture (src/project-icons.ts, the project_icons table). The list carries revisions only,
  // tagged by its bytes; reading it may queue a search for a folder first seen, never waits for one. The
  // picture travels by its name as base64url (the remote gate refuses `%`) and goes out sandboxed, cached
  // for good under its current `v`. The detail read and the writes are this Mac's own (not on the remote lists).
  app.get('/api/projects/icons', (c) => {
    opts.projectIcons?.check()
    c.header('Cache-Control', 'no-store')
    const body = JSON.stringify(projectIconRevisions(db, scope))
    const etag = `"project-icons-${createHash('sha256').update(salt + body).digest('hex')}"`
    c.header('ETag', etag)
    if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
    return c.body(body, 200, { 'Content-Type': 'application/json' })
  })
  app.get('/api/projects/icon', (c) => {
    const p = c.req.query('p') ?? ''
    let project = ''
    try {
      if (/^[A-Za-z0-9_-]{1,700}$/.test(p)) project = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(p, 'base64url'))
    } catch {
      // not UTF-8: no such project
    }
    const icon = project && Buffer.from(project).toString('base64url') === p ? drawnProjectIcon(db, project, scope) : null
    if (!icon) return c.json({ ok: false, reason: 'not_found' }, 404)
    return c.body(new Uint8Array(icon.bytes), 200, {
      'Content-Type': icon.mime,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': c.req.query('v') === icon.v ? 'private, max-age=31536000, immutable' : 'no-cache',
    })
  })
  app.get('/api/projects/icons/detail', (c) => c.json(projectIconDetails(db)))
  app.post('/api/projects/icon', async (c) => {
    const text = await readBody(c, 96 * 1024)
    if (text === null) return c.json({ ok: false, error: 'a JSON body of at most 96 KiB' }, 413)
    let body: unknown = null
    try {
      body = JSON.parse(text)
    } catch {
      // answered below
    }
    const project = validProject(body)
    const data = (body as { png?: unknown } | null)?.png
    const png = typeof data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(data) ? Buffer.from(data, 'base64') : null
    // checkPicture: PNG magic, an IHDR at least 32 px wide, at most 64 KiB
    if (project === null || !png || checkPicture(png) !== 'image/png' || png.readUInt32BE(16) > 256 || png.readUInt32BE(20) < 32 || png.readUInt32BE(20) > 256) {
      return c.json({ ok: false, error: 'a project and a PNG of 32 to 256 px, at most 64 KiB' }, 400)
    }
    pickProjectIcon(db, project, png)
    return c.json({ ok: true })
  })
  app.post('/api/projects/icon/letters', async (c) => {
    const project = validProject(await c.req.json().catch(() => null))
    if (project === null) return c.json({ ok: false, error: 'project required' }, 400)
    useProjectLetters(db, project)
    return c.json({ ok: true })
  })
  app.post('/api/projects/icon/find-again', async (c) => {
    const project = validProject(await c.req.json().catch(() => null))
    if (project === null) return c.json({ ok: false, error: 'project required' }, 400)
    if (opts.projectIcons) opts.projectIcons.findAgain(project)
    else findProjectIconAgain(db, project)
    return c.json({ ok: true })
  })

  // Project names are agent-authored free text and routinely contain '/' and
  // spaces, which Hono's :param will not match — hence a JSON body, never a path
  // param. The 400 matters: app.js's postJSON() keys on res.ok, so a rejected
  // close surfaces to the human instead of vanishing into an optimistic UI.
  app.post('/api/projects/close', async (c) => {
    const project = validProject(await c.req.json().catch(() => null))
    if (project === null) return c.json({ ok: false, error: 'project required' }, 400)
    // #412: a reserved project (`@sessions`, `@mesh`) holds approvals; closing it is refused
    if (!closeProject(db, project)) return c.json({ ok: false, reason: 'reserved_project' })
    return c.json({ ok: true })
  })

  app.post('/api/projects/reopen', async (c) => {
    const project = validProject(await c.req.json().catch(() => null))
    if (project === null) return c.json({ ok: false, error: 'project required' }, 400)
    reopenProject(db, project)
    return c.json({ ok: true })
  })

  // Issue #411: send a message to one listed MCP session. The id is generated
  // by the page, so a retry of an unconfirmed send replays exactly and never
  // adds a second message. Like every unsafe request, it needs a trusted
  // Origin (src/viewer-network.ts).
  app.post('/api/sessions/:session/messages', async (c) => {
    const session = c.req.param('session')
    const body = await c.req.json<{ id?: unknown; text?: unknown }>().catch(() => null)
    if (!session || session.length > 200) return c.json({ ok: false, error: 'session required' }, 400)
    if (!validMessageId(body?.id)) return c.json({ ok: false, error: 'id must be a lowercase UUID' }, 400)
    if (!validMessageText(body?.text)) {
      return c.json({ ok: false, error: `text must be a non-blank string of at most ${MESSAGE_MAX_TEXT} characters` }, 400)
    }
    return c.json(sendSessionMessage(db, { id: body.id, session, text: body.text }))
  })

  app.post('/api/messages/:id/withdraw', async (c) => {
    const body = await c.req.json<{ revision?: unknown }>().catch(() => null)
    const revision = body?.revision
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) {
      return c.json({ ok: false, error: 'revision must be a positive integer' }, 400)
    }
    return c.json(withdrawSessionMessage(db, c.req.param('id'), revision as number))
  })

  return app
}
