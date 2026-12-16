#!/usr/bin/env node
// Stage a portable runtime payload — issue #74, Layer 1.
//
// This assembles the tree that installRuntime() (see runtime-payload.mjs)
// will later copy into a runtime root: a real Node 24 binary for the target
// platform/arch, this project's production node_modules installed (WITH
// lifecycle scripts — better-sqlite3's native binding has to be built) from
// the EXACT repo lockfile, the built dist/, and the install scripts + docs
// the staged runtime needs to register itself with a host agent. node_modules
// is pruned of what nothing loads at runtime first (#291: better-sqlite3's
// compile leftovers and sources, typings, source maps, non-license markdown),
// so every check below runs against exactly what ships. Before any of that
// is pinned under a manifest, `bin/node dist/hook-cli.js selftest`
// and an allocation-driven SQLite cleanup check run against the staged tree,
// proving the exact staged Node + better-sqlite3 combination loads and survives
// garbage collection. The hook selftest is the same gate
// install-hooks.sh already applies to a resolved host Node, applied here to
// what this script is about to ship. Only then is the manifest generated,
// verified, and the tree published through the same-parent transaction below.
//
// Native release staging calls this after archive validation/extraction. It
// also remains a standalone CLI that can be exercised against a real local
// Node 24 distribution without requiring a cross-architecture build.
//
//   node scripts/stage-runtime.mjs \
//     --node-root ~/.local/share/fnm/node-versions/v24.18.0/installation \
//     --platform darwin --arch arm64 \
//     --output build/runtime/darwin-arm64 \
//     [--repo-root <dir>] [--package-version <v>] [--source-commit <sha>] \
//     [--check-only] [--force]
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildManifest, copyTreePreservingMode, isMainModule, verifyPayload, writeManifestFile } from './runtime-payload.mjs'
import { copyAgentInboxLicense } from './license.mjs'
import { verifyStagedLockGraph } from './package-app-stage.mjs'
import { pruneNodeModules } from './prune-node-modules.mjs'
import { MCP_PROBE_TIMEOUT_MS, probeRuntimeMcp } from './runtime-mcp-probe.mjs'
import {
  assertPlainFile,
  nativeRuntimeAdapterFor,
  resolveNodeDistributionPaths,
} from './native-runtime-adapter.mjs'

const require = createRequire(import.meta.url)
const { createSetupFilesystem } = require('./setup-filesystem.cjs')
const setupFilesystem = createSetupFilesystem()

const PRODUCT = 'agent-inbox-runtime'
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..')

export class StageRuntimeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'StageRuntimeError'
  }
}
// ── Node-root validation ───────────────────────────────────────────────
// Runs the DISTRIBUTION's own node binary (never ambient `node`) to ask it,
// authoritatively, what it actually is — a claimed --platform/--arch on the
// command line proves nothing about the bits actually staged from.
function resolveAdapter(platform, arch) {
  try {
    return nativeRuntimeAdapterFor(`${platform}-${arch}`)
  } catch (err) {
    throw new StageRuntimeError(err.message)
  }
}

function requirePlainFile(path, label) {
  try {
    return assertPlainFile(path, label)
  } catch (err) {
    throw new StageRuntimeError(err.message)
  }
}

export function probeNodeDistribution(nodeRoot, adapter) {
  const { nodeExec: nodeBin } = resolveNodeDistributionPaths(nodeRoot, adapter)
  if (!existsSync(nodeBin)) {
    throw new StageRuntimeError(`no node binary at ${nodeBin} — is --node-root a Node distribution root?`)
  }
  requirePlainFile(nodeBin, 'Node distribution executable')
  try {
    const stdout = execFileSync(
      nodeBin,
      [
        '-e',
        'process.stdout.write(JSON.stringify({platform:process.platform,arch:process.arch,'
          + 'version:process.version,modulesAbi:process.versions.modules}))',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 },
    )
    return { nodeBin, ...JSON.parse(stdout) }
  } catch (err) {
    throw new StageRuntimeError(`failed to run ${nodeBin} to probe the distribution: ${err.message}`)
  }
}

/**
 * Validate that --node-root really is Node 24 for the requested
 * --platform/--arch. Throws StageRuntimeError with a specific reason
 * otherwise; never guesses.
 */
export function validateNodeDistribution({ nodeRoot, platform, arch }) {
  const adapter = resolveAdapter(platform, arch)
  const probe = probeNodeDistribution(nodeRoot, adapter)
  const major = Number(String(probe.version).replace(/^v/, '').split('.')[0])
  if (major !== 24) {
    throw new StageRuntimeError(`--node-root is Node ${probe.version}, but the runtime requires Node 24`)
  }
  if (probe.platform !== platform || probe.arch !== arch) {
    throw new StageRuntimeError(
      `--node-root's own binary reports ${probe.platform}/${probe.arch}, not the requested ${platform}/${arch}`,
    )
  }
  return probe
}

/**
 * The distribution's OWN npm CLI script — always invoked as
 * `nodeBin npmCli ...args`, never through PATH or a shebang, so ambient npm
 * is never used to install this runtime's dependencies.
 */
export function resolveNpmCli(nodeRoot, adapter) {
  const { npmCli } = resolveNodeDistributionPaths(nodeRoot, adapter)
  if (!existsSync(npmCli)) {
    throw new StageRuntimeError(`no npm CLI found at ${npmCli} — --node-root does not look like a full Node distribution`)
  }
  return requirePlainFile(npmCli, 'Node distribution npm CLI')
}

/**
 * A minimal, production-only ESM package.json: name/version/deps/bin carried
 * over so it stays exactly in sync with the repo's own lockfile, with every
 * dev-only field (scripts, devDependencies, ...) stripped — except
 * `allowScripts`, which IS carried over: staging deliberately runs `npm ci`
 * WITH lifecycle scripts enabled (better-sqlite3's postinstall build step
 * has to run, or its native binding is never produced — see stageInto()),
 * and the repo's own `allowScripts` allow-list is the one piece of config
 * that says exactly which packages are trusted to do that. Carrying it into
 * the staged package.json keeps that trust boundary visible in the shipped
 * artifact rather than silently dropping it.
 */
export function buildRuntimePackageJson(repoPkg) {
  const pkg = {
    name: repoPkg.name,
    productName: PRODUCT,
    version: repoPkg.version,
    private: true,
    type: 'module',
    engines: { node: '>=24' },
    main: 'dist/mcp-server.js',
    bin: repoPkg.bin,
    dependencies: repoPkg.dependencies,
  }
  if (repoPkg.allowScripts) pkg.allowScripts = repoPkg.allowScripts
  return pkg
}

function bestEffortSourceCommit(repoRoot) {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }).trim()
    return /^[0-9a-f]{7,64}$/i.test(sha) ? sha : undefined
  } catch {
    return undefined // no git, not a checkout, an empty repo, a timeout — never guess
  }
}

function copyFilePreserving(src, dest) {
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
  chmodSync(dest, statSync(src).mode & 0o777)
}

// dist/ imports a few pure browser modules from ../public/ (issue #103 PR2:
// the MCP server's titled board_get summary uses public/issue-key.js). A
// runtime ships no viewer, so stage exactly the public modules dist/ reaches,
// following their own relative imports; without them dist/mcp-server.js
// cannot even load.
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/g

function distFiles(dir, rel = 'dist') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
    ? distFiles(join(dir, entry.name), posix.join(rel, entry.name))
    : entry.name.endsWith('.js') ? [posix.join(rel, entry.name)] : [])
}

function stagePublicModules(repoRoot, stageDir) {
  const queue = distFiles(join(stageDir, 'dist'))
  const staged = new Set()
  while (queue.length) {
    const rel = queue.pop()
    const code = readFileSync(join(stageDir, ...rel.split('/')), 'utf8')
    for (const [, , spec] of code.matchAll(RELATIVE_IMPORT)) {
      const target = posix.normalize(posix.join(posix.dirname(rel), spec))
      if (target.startsWith('scripts/') && !REQUIRED_SCRIPTS.includes(target.slice('scripts/'.length))) {
        throw new StageRuntimeError(`${rel} imports ${target}, which the runtime does not ship (REQUIRED_SCRIPTS)`)
      }
      if (!target.startsWith('public/') || staged.has(target)) continue
      const src = join(repoRoot, ...target.split('/'))
      if (!existsSync(src)) throw new StageRuntimeError(`${rel} imports ${target}, which is missing from the repo`)
      copyFilePreserving(src, join(stageDir, ...target.split('/')))
      staged.add(target)
      queue.push(target)
    }
  }
  return [...staged].sort()
}

function writeJsonFile(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * Copy node_modules from a real `npm ci` output into the staged payload,
 * dropping `.bin` directories (symlink farms this payload never needs — its
 * own dist/ scripts are invoked directly by the staged bin/node) and
 * dereferencing any other symlink encountered into a plain regular file, so
 * the resulting tree upholds the payload's "no symlinks, ever" invariant.
 * A directory symlink (other than .bin) is skipped rather than followed,
 * since nothing this runtime needs is reachable only through one.
 */
function copyNodeModulesDereferenced(srcRoot, destRoot) {
  const stack = ['']
  while (stack.length > 0) {
    const relDir = stack.pop()
    const absDir = relDir ? join(srcRoot, relDir) : srcRoot
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name === '.bin') continue
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
      const absSrc = join(absDir, entry.name)
      const lst = lstatSync(absSrc)
      if (lst.isSymbolicLink()) {
        const followed = statSync(absSrc)
        if (!followed.isDirectory()) copyFilePreserving(absSrc, join(destRoot, relPath))
      } else if (entry.isDirectory()) {
        stack.push(relPath)
      } else if (entry.isFile()) {
        copyFilePreserving(absSrc, join(destRoot, relPath))
      }

    }
  }
}

// #694: meshctl starts these from <runtime>/packages/mesh/dist for unslop,
// unslop-code and every agent made with `meshctl new`. packages/mesh is a
// separate package with its own lockfile and is not built by `npm run build`.
const MESH_DIR = ['packages', 'mesh']
const MESH_RUNNERS = ['wrap.js', 'made-agent.js']

function buildMeshPackageJson(meshPkg) {
  const { name, version, private: isPrivate, type, license, engines, bin, dependencies } = meshPkg
  return { name, version, private: isPrivate, type, license, engines, bin, dependencies }
}

/**
 * Stage packages/mesh: its built dist/, a production-only package.json, and
 * exactly its own lockfile's production graph, installed by the distribution's
 * npm without lifecycle scripts (nothing in it builds anything) and verified
 * against that lockfile as package-app.sh verifies the app's graph: versions,
 * npm's recorded integrity, no dev-only or unlocked package, no symlink.
 */
function stageMeshPackage(stageDir, { repoRoot, nodeBin, npmCli }) {
  const source = join(repoRoot, ...MESH_DIR)
  const dest = join(stageDir, ...MESH_DIR)
  for (const rel of ['package.json', 'package-lock.json', ...MESH_RUNNERS.map((name) => `dist/${name}`)]) {
    if (!existsSync(join(source, ...rel.split('/')))) {
      throw new StageRuntimeError(`repo is missing packages/mesh/${rel} at ${source} — run \`npm run build:mesh\` first`)
    }
  }
  writeJsonFile(join(dest, 'package.json'), buildMeshPackageJson(JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))))
  const lockFile = join(source, 'package-lock.json')
  copyFilePreserving(lockFile, join(dest, 'package-lock.json'))
  execFileSync(nodeBin, [npmCli, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: dest,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10 * 60_000,
  })
  // dereferenced and pruned as the runtime's own node_modules is (#291)
  const modules = join(dest, 'node_modules')
  if (existsSync(modules)) {
    const dereffed = join(dest, '.node_modules_deref')
    copyNodeModulesDereferenced(modules, dereffed)
    rmSync(modules, { recursive: true, force: true })
    renameSync(dereffed, modules)
    pruneNodeModules(dest)
  }
  try {
    verifyStagedLockGraph({ lockPath: lockFile, appRoot: dest })
  } catch (err) {
    throw new StageRuntimeError(`staged packages/mesh: ${err.message}`)
  }
  copyTreePreservingMode(join(source, 'dist'), join(dest, 'dist'))
}

function probeStagedNativeDependency(stageDir, nodeBin, phase) {
  try {
    execFileSync(nodeBin, ['-e', "const Database=require('better-sqlite3'); new Database(':memory:').close()"], {
      cwd: stageDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    })
  } catch (err) {
    throw new StageRuntimeError(`staged better-sqlite3 failed ${phase}: ${err.message}`)
  }
}

// @electron/packager always strips these paths, even from nested runtime
// payloads. Remove them before manifesting so the signed app cannot contain a
// manifest for bytes the packager silently omitted.
function removePackagerIgnoredArtifacts(root) {
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === '.bin' || entry.name === 'node_gyp_bins') {
          rmSync(path, { recursive: true, force: true })
        } else {
          stack.push(path)
        }
        continue
      }
      if (
        entry.name === 'package-lock.json' ||
        entry.name === 'yarn.lock' ||
        entry.name === 'pnpm-lock.yaml' ||
        /\.o(bj)?$/.test(entry.name)
      ) {
        rmSync(path, { force: true })
      }
    }
  }
}

const REQUIRED_SCRIPTS = [
  'install-agents.sh',
  'install-hooks.sh',
  // Setup's `prune-runtimes` target runs this one from the app's payload (#294)
  'prune-runtimes.sh',
  'runtime-payload.mjs',
  'runtime-config.mjs',
  // #412: the pins rule, which runtime-config.mjs, runtime-payload.mjs's prune
  // and dist/driver-cli.js all import
  'runtime-pins.mjs',
  // #706: how opencode's configs are read; runtime-config.mjs imports it, and it loads jsonc-parser
  'opencode-config.mjs',
  'setup-filesystem.cjs',
  'setup-lock.sh',
  'run-isolated.mjs',
]
const REQUIRED_DOCS = [
  'reporting-snippet.md',
  'hooks.md',
  join('instructions', 'claude-code.md'),
  join('instructions', 'copilot-cli.md'),
  join('instructions', 'opencode.md'),
  join('skills', 'agent-inbox', 'SKILL.md'),
  join('skills', 'agent-inbox', 'references', 'claude-code.md'),
  join('skills', 'agent-inbox', 'references', 'copilot-cli.md'),
  join('skills', 'agent-inbox', 'references', 'opencode.md'),
]

// The allocation-driven check runs 300,000 statements on purpose (#135). It took
// GitHub's Intel macOS runners roughly 25-30 s when #187 raised this ceiling, after a
// 30 s one timed out about a quarter of darwin-x64 (macos-15-intel) stagings; in recent
// runs it has taken anywhere from about 20 s to just over a minute there. The loop is
// bounded and a real hang still fails.
const SQLITE_CHECK_TIMEOUT_MS = 180_000

/**
 * Prove the exact staged Node + better-sqlite3 combination actually loads,
 * BEFORE this tree is ever allowed to become a manifest or a published
 * runtime. Mirrors install-hooks.sh's own `"$NODE" "$ENTRY" selftest` gate —
 * docs/hooks.md documents `selftest` as the one subcommand "allowed to exit
 * non-zero on failure", which is exactly the signal this needs — but runs it
 * against the STAGED tree's own bin/node + dist/hook-cli.js, not the source
 * repo's, since it is the staged copy (and its staged node_modules) that
 * ships. Runs against a scratch, disposable database path (never the real
 * ~/.agent-inbox/inbox.db) so staging a runtime can never touch host state.
 * The separate allocation-driven check catches native statement cleanup
 * failures that open/close and explicit GC miss (#135). On failure this throws
 * before the caller can manifest or publish the tree. Each check that passes
 * is reported on stderr with the staged Node it ran and its time, so a native
 * staging log shows what proved that runtime (#362).
 */
function runStagedSelftest(stageDir, adapter, { nodeVersion, nodeModulesAbi }) {
  const stagedNode = join(stageDir, ...adapter.payloadNodeExecRelPath.split('/'))
  const hookCli = join(stageDir, 'dist', 'hook-cli.js')
  if (!existsSync(hookCli)) {
    throw new StageRuntimeError(`staged dist/ is missing hook-cli.js at ${hookCli} — cannot run the selftest gate`)
  }
  const runtime = `${adapter.key} runtime (Node ${nodeVersion}, ABI ${nodeModulesAbi})`
  const passed = (label, started, timeout) => {
    const seconds = (Number(process.hrtime.bigint() - started) / 1e9).toFixed(1)
    process.stderr.write(`stage-runtime: ${runtime} passed its ${label} in ${seconds} s (limit ${timeout / 1000} s)\n`)
  }
  const scratchDir = mkdtempSync(join(tmpdir(), 'stage-runtime-selftest-'))
  try {
    for (const [label, args, timeout] of [
      [`selftest (${adapter.payloadNodeExecRelPath} dist/hook-cli.js selftest)`, [hookCli, 'selftest'], 30_000],
      ['allocation-driven SQLite check (#135)', [
        join(SCRIPT_DIR, 'runtime-sqlite-check.mjs'), join(stageDir, 'dist', 'store.js'),
      ], SQLITE_CHECK_TIMEOUT_MS],
    ]) {
      const started = process.hrtime.bigint()
      try {
        execFileSync(stagedNode, args, {
          cwd: stageDir,
          env: { ...process.env, AGENT_INBOX_DB: join(scratchDir, 'inbox.db') },
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout,
        })
      } catch (err) {
        throw new StageRuntimeError(`staged runtime failed its ${label} — refusing to publish: ${err.message}`)
      }
      passed(label, started, timeout)
    }
    // hook-cli reaches no public/ module; only starting the MCP server proves
    // the runtime carries everything dist/mcp-server.js imports (#103 PR2)
    const started = process.hrtime.bigint()
    try {
      probeRuntimeMcp(stagedNode, stageDir)
    } catch (err) {
      throw new StageRuntimeError(`staged runtime failed its MCP server probe — refusing to publish: ${err.message}`)
    }
    passed('MCP server probe (initialize + tools/list)', started, MCP_PROBE_TIMEOUT_MS)
    // #694: with no arguments each runner loads its whole module graph, then
    // exits 4 on the usage error, so any other exit is a graph that does not load
    const meshStarted = process.hrtime.bigint()
    const runners = MESH_RUNNERS.map((name) => `dist/${name}`)
    for (const runner of runners) {
      const run = spawnSync(stagedNode, [join(stageDir, ...MESH_DIR, ...runner.split('/'))], {
        cwd: stageDir,
        env: { ...process.env, AGENT_INBOX_DB: join(scratchDir, 'inbox.db'), AGENT_INBOX_MESH_DIR: scratchDir },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
      })
      if (run.status !== 4) {
        const how = run.error?.message ?? (run.signal ? `signal ${run.signal}` : `exit ${run.status}`)
        throw new StageRuntimeError(
          `staged runtime failed its packages/mesh runner check — refusing to publish: ${runner} ended with ${how}: ${(run.stderr ?? '').trim()}`,
        )
      }
    }
    passed(`packages/mesh runner check (${runners.join(', ')})`, meshStarted, 30_000)
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

function stageInto(stageDir, {
  repoRoot, repoPkg, nodeRoot, nodeBin, adapter, platform, arch, packageVersion, sourceCommit, nodeVersion, nodeModulesAbi,
}) {
  mkdirSync(stageDir, { recursive: true })

  const stagedNode = join(stageDir, ...adapter.payloadNodeExecRelPath.split('/'))
  copyFilePreserving(nodeBin, stagedNode)
  if (adapter.payloadNodeMode !== null) chmodSync(stagedNode, adapter.payloadNodeMode)

  const nodeLicense = join(nodeRoot, 'LICENSE')
  if (!existsSync(nodeLicense)) {
    throw new StageRuntimeError(`Node distribution is missing its LICENSE at ${nodeLicense}`)
  }
  copyFilePreserving(nodeLicense, join(stageDir, 'LICENSE'))
  copyAgentInboxLicense(repoRoot, join(stageDir, 'LICENSE.agent-inbox'))

  writeJsonFile(join(stageDir, 'package.json'), buildRuntimePackageJson(repoPkg))

  const lockFile = join(repoRoot, 'package-lock.json')
  if (!existsSync(lockFile)) {
    throw new StageRuntimeError(`repo is missing package-lock.json at ${lockFile}; cannot install exact production deps`)
  }
  copyFilePreserving(lockFile, join(stageDir, 'package-lock.json'))

  const npmCli = resolveNpmCli(nodeRoot, adapter)
  execFileSync(nodeBin, [npmCli, 'ci', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: stageDir,
    env: {
      ...process.env,
      npm_config_runtime: 'node',
      npm_config_target: nodeVersion.replace(/^v/, ''),
      npm_config_platform: platform,
      npm_config_arch: arch,
      npm_config_build_from_source: 'true',
      npm_config_nodedir: nodeRoot,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10 * 60_000,
  })
  const hasBetterSqlite = Object.hasOwn(repoPkg.dependencies ?? {}, 'better-sqlite3')
  if (hasBetterSqlite) probeStagedNativeDependency(stageDir, nodeBin, 'immediately after npm ci')

  const srcModules = join(stageDir, 'node_modules')
  if (existsSync(srcModules)) {
    const dereffed = join(stageDir, '.node_modules_deref')
    copyNodeModulesDereferenced(srcModules, dereffed)
    rmSync(srcModules, { recursive: true, force: true })
    renameSync(dereffed, srcModules)
    // #291: better-sqlite3's compile leftovers, typings, source maps and
    // markdown go before anything below tests, manifests or signs the tree
    pruneNodeModules(stageDir)
    if (hasBetterSqlite) probeStagedNativeDependency(stageDir, nodeBin, 'after node_modules normalization and pruning')
  }

  const distDir = join(repoRoot, 'dist')
  if (!existsSync(distDir)) {
    throw new StageRuntimeError(`repo is missing a built dist/ at ${distDir} — run \`npm run build\` first`)
  }
  copyTreePreservingMode(distDir, join(stageDir, 'dist'))
  stagePublicModules(repoRoot, stageDir)
  stageMeshPackage(stageDir, { repoRoot, nodeBin, npmCli })

  runStagedSelftest(stageDir, adapter, { nodeVersion, nodeModulesAbi })

  for (const name of REQUIRED_SCRIPTS) {
    const src = join(repoRoot, 'scripts', name)
    if (!existsSync(src)) throw new StageRuntimeError(`missing required script: ${src}`)
    copyFilePreserving(src, join(stageDir, 'scripts', name))
  }
  for (const relDoc of REQUIRED_DOCS) {
    const src = join(repoRoot, 'docs', relDoc)
    if (!existsSync(src)) throw new StageRuntimeError(`missing required doc: ${src}`)
    copyFilePreserving(src, join(stageDir, 'docs', relDoc))
  }

  removePackagerIgnoredArtifacts(stageDir)

  const entrypoints = Object.values(repoPkg.bin ?? {}).map((p) => p.replace(/^\.\//, ''))
  if (entrypoints.length === 0) {
    throw new StageRuntimeError('repo package.json has no "bin" entries to use as runtime entrypoints')
  }
  const manifest = buildManifest({
    root: stageDir,
    product: PRODUCT,
    packageVersion,
    sourceCommit,
    platform,
    arch,
    nodeVersion,
    nodeModulesAbi,
    entrypoints,
  })
  writeManifestFile(stageDir, manifest)
  return manifest
}

/**
 * Stage a full runtime payload and publish it to `output`.
 * Returns {runtimeId, output, manifest}. On any failure the in-progress
 * staging directory is removed — nothing partial is ever left where a
 * caller might mistake it for a finished payload. A new output is published
 * with one same-parent rename. Replacing an existing --output requires
 * --force and uses a two-rename backup swap with a visibility gap and
 * explicit recovery retention; it is not a globally atomic replacement.
 */
export function stageRuntime({
  nodeRoot, platform, arch, output, repoRoot = DEFAULT_REPO_ROOT, packageVersion, sourceCommit, force = false,
}) {
  const adapter = resolveAdapter(platform, arch)
  const probe = validateNodeDistribution({ nodeRoot, platform, arch })
  const repoPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  const resolvedVersion = packageVersion ?? repoPkg.version
  const resolvedCommit = sourceCommit ?? bestEffortSourceCommit(repoRoot)

  const outputResolved = resolve(output)
  try {
    const publication = setupFilesystem.stageDirectory({
      destination: outputResolved,
      replacement: force ? 'swap' : 'refuse',
      // The selftests have just run the staged node, and Windows refuses to
      // rename a folder while anything in it is still open (#333)
      retryBusyRename: true,
      prepare(stageDir) {
        return stageInto(stageDir, {
          repoRoot,
          repoPkg,
          nodeRoot,
          nodeBin: probe.nodeBin,
          adapter,
          platform,
          arch,
          packageVersion: resolvedVersion,
          sourceCommit: resolvedCommit,
          nodeVersion: probe.version,
          nodeModulesAbi: probe.modulesAbi,
        })
      },
      validate(stageDir) {
        verifyPayload({
          root: stageDir,
          expect: {
            platform,
            arch,
            packageVersion: resolvedVersion,
            nodeVersion: probe.version,
            product: PRODUCT,
          },
        })
      },
    })
    return { runtimeId: publication.prepared.runtimeId, output: publication.path, manifest: publication.prepared }
  } catch (err) {
    if (err?.code === 'already-exists' && !force) {
      throw new StageRuntimeError(`--output already exists: ${outputResolved} (pass --force to replace it)`)
    }
    const wrapped = new StageRuntimeError(err.message)
    for (const field of ['code', 'committed', 'recoveryPath']) {
      if (err?.[field] !== undefined) wrapped[field] = err[field]
    }
    throw wrapped
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────
function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'node-root': { type: 'string' },
      platform: { type: 'string' },
      arch: { type: 'string' },
      output: { type: 'string' },
      'repo-root': { type: 'string' },
      'package-version': { type: 'string' },
      'source-commit': { type: 'string' },
      'check-only': { type: 'boolean' },
      force: { type: 'boolean' },
    },
  })
  for (const required of ['node-root', 'platform', 'arch']) {
    if (!values[required]) throw new StageRuntimeError(`--${required} is required`)
  }
  if (!values['check-only'] && !values.output) {
    throw new StageRuntimeError('--output is required (unless --check-only)')
  }
  return values
}

function main(argv) {
  try {
    const values = parseCliArgs(argv)
    const nodeRoot = resolve(values['node-root'])
    const repoRoot = values['repo-root'] ? resolve(values['repo-root']) : DEFAULT_REPO_ROOT

    if (values['check-only']) {
      const probe = validateNodeDistribution({ nodeRoot, platform: values.platform, arch: values.arch })
      process.stdout.write(`${JSON.stringify({ ok: true, ...probe })}\n`)
      return
    }

    const result = stageRuntime({
      nodeRoot,
      platform: values.platform,
      arch: values.arch,
      output: resolve(values.output),
      repoRoot,
      packageVersion: values['package-version'],
      sourceCommit: values['source-commit'],
      force: Boolean(values.force),
    })
    process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`)
  } catch (err) {
    process.stderr.write(`stage-runtime: ${err.message}\n`)
    process.exitCode = 1
  }
}

// See runtime-payload.mjs's isMainModule() doc comment: a naive
// fileURLToPath(import.meta.url) === resolve(process.argv[1]) breaks
// whenever only one side has been canonicalized through a symlinked
// ancestor directory (e.g. macOS's /var -> /private/var, under which every
// staged runtime and os.tmpdir() live) — this helper compares
// realpathSync()-canonicalized paths on both sides instead.
const isMain = isMainModule(import.meta.url)
if (isMain) {
  main(process.argv.slice(2))
}
