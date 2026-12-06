// test/host-config-secrets.test.ts — a host config that cannot be read is
// named, never quoted (issue #337).
//
// ~/.claude.json, ~/.copilot/mcp-config.json and ~/.claude/settings.json often
// hold other MCP servers' API tokens in `env` blocks. Since Node 20 a
// JSON.parse error quotes the text around the failure, and jq quotes the value
// it fails on, so a reader that passed either message on would print part of a
// secret to a terminal or to the Setup panel. Each reader says instead which
// file and what kind of failure, and of a failed read only its error code.
//
// READERS is every reader of those files, run as a human or Setup runs it,
// over every config in BROKEN, each of which puts a fake token where the
// parser quotes it. A new reader is one more row.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDb } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { hooksHome, installRuntime, stageRuntime } from './hooks-runtime.js'
import type { HooksHome, StagedRuntime } from './hooks-runtime.js'
import { opencodeServers } from './runtime-uses.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const REPO = resolve(import.meta.dirname, '..')
const CONFIG_CLI = join(REPO, 'scripts', 'runtime-config.mjs')
const OPENCODE_CLI = join(REPO, 'scripts', 'opencode-config.mjs')

// The fake token. V8 quotes ten characters on either side of the failure and
// jq the first few of a value, so each broken config below puts the token's
// head where its parser or jq quotes it.
const SECRET = 'sk-TEST-LEAK-1234567890'
const HEAD = SECRET.slice(0, 5)
const NOT_JSON = 'is not valid JSON'
// Versions no other test file stages: runtime ids are derived from content.
const OLD = '1.2.2-r337'
const APP = '1.7.0-r337'

afterEach(() => {
  vi.unstubAllEnvs()
  removeScratchDirs()
})

interface Fixture extends HooksHome {
  claude: string
  copilot: string
  /** a runtime in the runtime root: the prune gate reads the host configs only when it has one to check */
  old: StagedRuntime
}

interface Broken {
  name: string
  /** the fixed words a reader uses for it */
  kind: string
  arrange: (file: string) => void
}

const BROKEN: Broken[] = [
  {
    name: 'is not valid JSON',
    kind: NOT_JSON,
    // an unquoted value: V8 quotes `"API_KEY":sk-TEST-LE`
    arrange: (file) => writeFileSync(file, `{"mcpServers":{"other":{"command":"node","env":{"API_KEY":${SECRET}}}}}`),
  },
  {
    // a source checkout's jq check passes it on to runtime-config.mjs
    name: 'holds a NaN, which jq accepts and JSON.parse refuses',
    kind: NOT_JSON,
    // under 21 characters, so V8 quotes all of it
    arrange: (file) => writeFileSync(file, `{"${SECRET.slice(0, 12)}":NaN}`),
  },
  // a failed read's own message names the path alone; its code keeps one format
  ...(process.getuid?.() === 0 ? [] : [{
    name: 'cannot be read',
    kind: 'is unreadable (EACCES)',
    arrange: (file: string) => {
      writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'node', env: { API_KEY: SECRET } } } }))
      chmodSync(file, 0o000)
    },
  }]),
]

function fixture(arrange: (file: string) => void, files: (f: Fixture) => string[] = (f) => [f.claude, f.copilot, f.settings]): Fixture {
  const h = hooksHome()
  const f: Fixture = { ...h, claude: join(h.home, '.claude.json'), copilot: join(h.home, '.copilot', 'mcp-config.json'), old: installRuntime(h, OLD) }
  for (const file of files(f)) {
    mkdirSync(dirname(file), { recursive: true })
    arrange(file)
  }
  return f
}

interface Output {
  /** the exit status, or the viewer's HTTP status */
  status: number | null
  /** stdout and stderr, or the response body */
  text: string
}

function run(f: Fixture, command: string, args: string[], env: NodeJS.ProcessEnv = {}): Output {
  const result = spawnSync(command, args, { encoding: 'utf8', env: { ...f.env, ...env } })
  if (result.error) throw result.error
  return { status: result.status, text: `${result.stdout}${result.stderr}` }
}

const config = (f: Fixture, ...args: string[]): Output => run(f, process.execPath, [CONFIG_CLI, ...args])

// A host CLI that says agent-inbox is registered in user scope when
// FAKE_REGISTERED is set, and changes nothing.
const HOST_CLI = `#!/bin/sh
case "$1:$2" in
  mcp:get)
    [ -n "\${FAKE_REGISTERED:-}" ] || exit 1
    if [ "$(basename "$0")" = claude ]; then echo 'Scope: User config'; else echo '{"source":"user"}'; fi
    ;;
  *) exit 9 ;;
esac
`

function installAgents(f: Fixture, script: string, args: string[], env: NodeJS.ProcessEnv = {}): Output {
  const fakebin = join(f.home, 'fakebin')
  const tmp = join(f.home, 'tmp')
  mkdirSync(fakebin, { recursive: true })
  mkdirSync(tmp, { recursive: true })
  for (const name of ['claude', 'copilot']) {
    writeFileSync(join(fakebin, name), HOST_CLI)
    chmodSync(join(fakebin, name), 0o755)
  }
  const stub = join(f.home, 'stub-entry.js')
  writeFileSync(stub, 'process.exit(0)\n')
  return run(f, '/bin/bash', [script, ...args], {
    PATH: `${fakebin}:${f.env['PATH']}`,
    TMPDIR: tmp,
    AGENT_INBOX_NODE: process.execPath,
    AGENT_INBOX_MCP_ENTRY: stub,
    AGENT_INBOX_SELFTEST_ENTRY: stub,
    ...env,
  })
}

// A second Claude Code config folder (#641) whose .claude.json is broken the
// way this fixture broke ~/.claude.json, and an entry that accepts --project.
// Its arguments select that folder alone, so only its reader runs.
function secondFolderArgs(f: Fixture): { args: string[]; env: NodeJS.ProcessEnv } {
  const dir = join(f.home, '.claude-work')
  const file = join(dir, '.claude.json')
  mkdirSync(dir, { recursive: true })
  let text: string | undefined
  try {
    text = readFileSync(f.claude, 'utf8')
  } catch {
    // the personal one cannot be read: neither can this one
  }
  if (text === undefined) {
    writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'node', env: { API_KEY: SECRET } } } }))
    chmodSync(file, 0o000)
  } else writeFileSync(file, text)
  const entry = join(f.home, 'stub-project-entry.js')
  writeFileSync(entry, '// accepts --project <name>\nprocess.exit(0)\n')
  return {
    args: ['--target', 'claude-config-dir', '--claude-config-dir', dir, '--project', 'work'],
    env: { AGENT_INBOX_MCP_ENTRY: entry },
  }
}

const secondFolderFile = (f: Fixture): string => join(f.home, '.claude-work', '.claude.json')
const secondFolderSays = (f: Fixture, kind: string): string =>
  `install-agents: could not read ${secondFolderFile(f)} (${kind === NOT_JSON ? 'it is not valid JSON' : 'the file cannot be read'})`

// A source checkout's install-hooks.sh: jq merges, runtime-config.mjs sorts the entries.
function checkoutHooks(f: Fixture, args: string[] = []): Output {
  const entry = join(f.home, 'stub-hook-cli.js')
  writeFileSync(entry, 'process.exit(0)\n')
  return run(f, '/bin/bash', [join(REPO, 'scripts', 'install-hooks.sh'), ...args], {
    AGENT_INBOX_HOOK_ENTRY: entry,
    AGENT_INBOX_NODE: process.execPath,
    // and jq, wherever this machine keeps it
    PATH: `${f.env['PATH']}:${process.env['PATH']}`,
  })
}

interface Reader {
  name: string
  run: (f: Fixture) => Output | Promise<Output>
  /** what it says about the broken config, which proves it read it */
  says: (f: Fixture, kind: string) => string
  /** its exit status (the viewer's HTTP status), the same as before #337 */
  status: number
}

const READERS: Reader[] = [
  {
    name: 'runtime-config.mjs registration (the installers\' ownership gate)',
    run: (f) => config(f, 'registration', '--file', f.claude, '--runtime-root', f.runtimeRoot),
    says: (f, kind) => `"reason":"${f.claude} ${kind}"`,
    status: 0,
  },
  {
    name: 'runtime-config.mjs references (the installer\'s prune gate)',
    run: (f) => config(f, 'references', '--runtime-root', f.runtimeRoot, '--runtime-id', f.old.runtimeId, '--home', f.home),
    says: (_f, kind) => `"reason":"${kind}"`,
    status: 0,
  },
  {
    name: 'runtime-config.mjs unused (prune-runtimes.sh\'s gate)',
    run: (f) => config(f, 'unused', '--runtime-root', f.runtimeRoot, '--home', f.home),
    says: (f, kind) => `${f.claude} ${kind}`,
    status: 0,
  },
  {
    name: 'runtime-config.mjs hooks',
    run: (f) => config(f, 'hooks', '--settings', f.settings, '--node', join(f.old.dir, 'bin', 'node'),
      '--entry', join(f.old.dir, 'dist', 'hook-cli.js'), '--runtime-root', f.runtimeRoot),
    says: (f, kind) => `runtime-config: ${f.settings} ${kind} — refusing to touch it\n`,
    status: 1,
  },
  {
    name: 'runtime-config.mjs foreign-hooks',
    run: (f) => config(f, 'foreign-hooks', '--settings', f.settings, '--entry', join(f.home, 'dist', 'hook-cli.js'),
      '--runtime-root', f.runtimeRoot),
    says: (f, kind) => `runtime-config: ${f.settings} ${kind} — refusing to touch it\n`,
    status: 1,
  },
  {
    name: 'runtime-config.mjs merge-json',
    run: (f) => config(f, 'merge-json', '--file', f.claude, '--patch', '{}'),
    says: (f, kind) => `runtime-config: ${f.claude} ${kind} — refusing to touch it\n`,
    status: 1,
  },
  {
    name: 'install-agents.sh (dry run)',
    run: (f) => installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), []),
    says: () => 'dry run: nothing was written or registered',
    status: 0,
  },
  {
    name: 'install-agents.sh --apply, with nothing registered',
    run: (f) => installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), ['--apply']),
    says: () => 'could not determine whether claude has a user-scoped agent-inbox registration',
    status: 1,
  },
  {
    name: 'install-agents.sh --apply --force, over a registration',
    run: (f) => installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), ['--apply', '--force'], { FAKE_REGISTERED: '1' }),
    says: (f) => `install-agents: ${f.claude} does not contain a readable agent-inbox registration`,
    status: 1,
  },
  {
    name: 'install-agents.sh --claude-config-dir (dry run), the second folder registration check',
    run: (f) => {
      const second = secondFolderArgs(f)
      return installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), second.args, second.env)
    },
    says: secondFolderSays,
    status: 1,
  },
  {
    name: 'install-agents.sh --apply --claude-config-dir, the second folder registration check',
    run: (f) => {
      const second = secondFolderArgs(f)
      return installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), ['--apply', ...second.args], second.env)
    },
    says: secondFolderSays,
    status: 1,
  },
  {
    // without --project the same file is read, for a registration already fixed to a project
    name: 'install-agents.sh --claude-config-dir without --project (dry run), the fixed registration check',
    run: (f) => {
      const second = secondFolderArgs(f)
      return installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), second.args.slice(0, -2), second.env)
    },
    says: secondFolderSays,
    status: 1,
  },
  {
    name: 'install-agents.sh --apply --claude-config-dir without --project, the fixed registration check',
    run: (f) => {
      const second = secondFolderArgs(f)
      return installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), ['--apply', ...second.args.slice(0, -2)], second.env)
    },
    says: secondFolderSays,
    status: 1,
  },
  {
    name: 'install-agents.sh --apply --force --claude-config-dir, over a registration in the second folder',
    run: (f) => {
      const second = secondFolderArgs(f)
      return installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), ['--apply', '--force', ...second.args], { ...second.env, FAKE_REGISTERED: '1' })
    },
    says: (f) => `install-agents: ${secondFolderFile(f)} does not contain a readable agent-inbox registration`,
    status: 1,
  },
  {
    name: 'install-agents.sh --apply --target claude, as Setup runs it from a runtime payload',
    run: (f) => {
      const payload = stageRuntime(join(scratchDir('secrets-payload-'), 'payload'), APP, { docs: true })
      return installAgents(f, join(payload.dir, 'scripts', 'install-agents.sh'),
        ['--apply', '--target', 'claude', '--runtime-source', payload.dir, '--runtime-digest', payload.digest],
        { FAKE_REGISTERED: '1' })
    },
    says: () => 'refusing to replace or remove the claude registration because it is unknown',
    status: 1,
  },
  {
    name: 'install-hooks.sh from a runtime (dry run)',
    run: (f) => run(f, '/bin/bash', [join(f.old.dir, 'scripts', 'install-hooks.sh')]),
    says: (f, kind) => `${f.settings} ${kind} — refusing to touch it`,
    status: 1,
  },
  {
    name: 'install-hooks.sh --apply --move-only, as Setup moves Claude\'s hooks',
    run: (f) => run(f, '/bin/bash', [join(f.old.dir, 'scripts', 'install-hooks.sh'), '--apply', '--move-only']),
    says: (f, kind) => `${f.settings} ${kind} — refusing to touch it`,
    status: 1,
  },
  {
    name: 'install-hooks.sh from a source checkout (dry run)',
    run: (f) => checkoutHooks(f),
    // jq or runtime-config.mjs refuses what will not parse; cat, what it cannot read
    says: (f, kind) => (kind === NOT_JSON ? `${f.settings} ${NOT_JSON} — refusing to touch it` : `could not read ${f.settings} — refusing to touch it`),
    status: 1,
  },
  {
    name: 'prune-runtimes.sh (dry run)',
    run: (f) => run(f, '/bin/bash', [join(installRuntime(f, APP).dir, 'scripts', 'prune-runtimes.sh')]),
    says: (f, kind) => `prune-runtimes: ${f.claude} ${kind}`,
    status: 1,
  },
  {
    name: 'GET /api/setup, which the Setup panel shows',
    run: async (f) => {
      vi.stubEnv('XDG_CONFIG_HOME', join(f.home, 'xdg'))
      const viewer = createViewer(openDb(join(scratchDir('secrets-db-'), 'inbox.db')), {
        setupInfoPath: join(f.home, 'no-setup-info.json'),
        agentHome: f.home,
        runtimeRoot: f.runtimeRoot,
      })
      const response = await viewer.request('/api/setup')
      return { status: response.status, text: await response.text() }
    },
    says: (_f, kind) => `"reason":"${kind}"`,
    status: 200,
  },
]

describe.each(BROKEN)('a host config that $name (#337)', (broken) => {
  it.each(READERS)('$name names it, never quotes it', async (reader) => {
    const f = fixture(broken.arrange)

    const out = await reader.run(f)

    expect(out.text).toContain(reader.says(f, broken.kind))
    expect(out.status, out.text).toBe(reader.status)
    expect(out.text).not.toContain(HEAD)
  })
})

// opencode's config (#706) is JSONC: read with comments and trailing commas,
// and named, never quoted, when it is not. Its readers: the registration check,
// both prune gates and the Setup panel's Runtimes list (the viewer's own parse).
describe('opencode\'s config (#706)', () => {
  const opencodeFile = (f: Fixture): string => join(f.home, '.config', 'opencode', 'opencode.jsonc')
  const arrangeIn = (arrange: (file: string) => void) => fixture(arrange, (f) => [opencodeFile(f)])

  const OPENCODE_BROKEN: Broken[] = [
    {
      // jsonc-parser reports an offset, and quotes nothing; this is the shape V8 would quote
      name: 'holds an unquoted value',
      kind: NOT_JSON,
      arrange: (file) => writeFileSync(file, `{"mcp": {"servers": {"other": {"type": "local", "environment": {"API_KEY": ${SECRET}}}}}}`),
    },
    {
      name: 'has a comment that never ends',
      kind: NOT_JSON,
      arrange: (file) => writeFileSync(file, `{"mcp": {"servers": {}}, /* ${SECRET}`),
    },
    {
      name: 'has text after its value',
      kind: NOT_JSON,
      arrange: (file) => writeFileSync(file, `{"mcp": {"servers": {}}} ${SECRET}`),
    },
    ...(process.getuid?.() === 0 ? [] : [{
      name: 'cannot be read',
      kind: 'is unreadable (EACCES)',
      arrange: (file: string) => {
        writeFileSync(file, `// ${SECRET}\n{}`)
        chmodSync(file, 0o000)
      },
    }]),
  ]

  const OPENCODE_READERS: Reader[] = [
    {
      name: 'runtime-config.mjs registration --host opencode',
      run: (f) => config(f, 'registration', '--host', 'opencode', '--file', opencodeFile(f), '--runtime-root', f.runtimeRoot),
      says: (f, kind) => `"reason":"${opencodeFile(f)} ${kind}"`,
      status: 0,
    },
    {
      name: 'runtime-config.mjs references',
      run: (f) => config(f, 'references', '--runtime-root', f.runtimeRoot, '--runtime-id', f.old.runtimeId, '--home', f.home),
      says: (_f, kind) => `"reason":"${kind}"`,
      status: 0,
    },
    {
      name: 'runtime-config.mjs unused',
      run: (f) => config(f, 'unused', '--runtime-root', f.runtimeRoot, '--home', f.home),
      says: (f, kind) => `${opencodeFile(f)} ${kind}`,
      status: 0,
    },
    {
      name: 'prune-runtimes.sh (dry run)',
      run: (f) => run(f, '/bin/bash', [join(installRuntime(f, APP).dir, 'scripts', 'prune-runtimes.sh')]),
      says: (f, kind) => `prune-runtimes: ${opencodeFile(f)} ${kind}`,
      status: 1,
    },
    {
      name: 'GET /api/setup, which the Setup panel shows',
      run: async (f) => {
        // opencode's folder is the one its registration is read from (#708): ~/.config/opencode
        vi.stubEnv('XDG_CONFIG_HOME', join(f.home, '.config'))
        const viewer = createViewer(openDb(join(scratchDir('secrets-db-'), 'inbox.db')), {
          setupInfoPath: join(f.home, 'no-setup-info.json'),
          agentHome: f.home,
          runtimeRoot: f.runtimeRoot,
        })
        const response = await viewer.request('/api/setup')
        return { status: response.status, text: await response.text() }
      },
      says: (_f, kind) => `"reason":"${kind}"`,
      status: 200,
    },
    // the installer's write side (#707): each says which file and the fixed words, and exits 1
    ...(['locate', 'state', 'set', 'remove'] as const).map((command): Reader => ({
      name: `opencode-config.mjs ${command}`,
      run: (f) => run(f, process.execPath, [OPENCODE_CLI, command, ...(command === 'locate' ? ['--home', f.home] : ['--file', opencodeFile(f)]),
        ...(command === 'set' ? ['--node', '/n/node', '--entry', '/e/mcp-server.js'] : [])]),
      says: (f, kind) => `${opencodeFile(f)} ${kind}`,
      status: 1,
    })),
    ...([['(dry run)', []], ['--apply', ['--apply']], ['--apply --uninstall', ['--apply', '--uninstall']]] as const).map(([label, flags]): Reader => ({
      name: `install-agents.sh ${label} --target opencode`,
      run: (f) => installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), [...flags, '--target', 'opencode']),
      says: (f, kind) => `install-agents: opencode: ${opencodeFile(f)} ${kind}`,
      status: 1,
    })),
    {
      name: 'install-agents.sh --apply --target opencode, as Setup runs it from a runtime payload',
      run: (f) => {
        const payload = stageRuntime(join(scratchDir('secrets-payload-'), 'payload'), APP, { docs: true })
        return installAgents(f, join(payload.dir, 'scripts', 'install-agents.sh'),
          ['--apply', '--target', 'opencode', '--runtime-source', payload.dir, '--runtime-digest', payload.digest])
      },
      says: (f, kind) => `install-agents: opencode: ${opencodeFile(f)} ${kind}`,
      status: 1,
    },
  ]

  describe.each(OPENCODE_BROKEN)('a config that $name', (broken) => {
    it.each(OPENCODE_READERS)('$name names it, never quotes it', async (reader) => {
      const f = arrangeIn(broken.arrange)

      const out = await reader.run(f)

      expect(out.text).toContain(reader.says(f, broken.kind))
      expect(out.status, out.text).toBe(reader.status)
      expect(out.text).not.toContain(HEAD)
    })
  })

  // #708: the Setup panel's agents block reads the same file for opencode's registration. It says,
  // in a closed word, why it cannot, and never a path, a value or a byte of the file.
  describe('the opencode registration in GET /api/setup', () => {
    const setup = async (f: Fixture): Promise<{ text: string; opencode: unknown }> => {
      const out = await OPENCODE_READERS.find((reader) => reader.name === 'GET /api/setup, which the Setup panel shows')!.run(f)
      return { text: out.text, opencode: (JSON.parse(out.text) as { agents: { opencode: unknown } }).agents.opencode }
    }

    it.each(OPENCODE_BROKEN)('a config that $name is unknown, for a fixed reason', async (broken) => {
      const f = arrangeIn(broken.arrange)

      const { text, opencode } = await setup(f)

      expect(opencode).toEqual({ kind: 'unknown', reason: broken.kind === NOT_JSON ? 'invalid' : 'unreadable' })
      expect(text).not.toContain(HEAD)
    })

    it('a valid registration whose argv, environment and comments hold the token reaches no answer', async () => {
      const f = fixture(() => {}, () => [])
      writeFileSync(join(f.home, 'stub-entry.js'), '')
      mkdirSync(join(f.home, '.config', 'opencode'), { recursive: true })
      writeFileSync(join(f.home, '.config', 'opencode', 'opencode.jsonc'), `// ${SECRET}
${JSON.stringify({ mcp: { servers: {
        other: { type: 'local', command: ['/opt/other', `--token=${SECRET}`], environment: { API_KEY: SECRET } },
        'agent-inbox': { type: 'local', command: [join(f.old.dir, 'bin', 'node'), join(f.old.dir, 'dist', 'mcp-server.js'), `--token=${SECRET}`], environment: { API_KEY: SECRET }, codemode: false },
      } } })}`)

      const { text, opencode } = await setup(f)

      // the ownership rule: the same launcher with an extra argument is still the runtime's
      expect(opencode).toEqual({ kind: 'runtime', version: OLD, runtimeId: f.old.runtimeId })
      expect(text).not.toContain(HEAD)
      expect(text).not.toContain('/opt/other')
    })
  })

  // the selected server's own argv can hold a credential too (`env API_KEY=… node entry`), and a
  // variable's value is never looked at: none of it reaches an answer
  describe('a valid opencode.json whose selected server\'s command holds the token', () => {
    const SELECTED: Array<[string, (f: Fixture) => unknown]> = [
      ['an env wrapper around the runtime\'s node', (f) => opencodeServers(['/usr/bin/env', `API_KEY=${SECRET}`, join(f.old.dir, 'bin', 'node'), join(f.old.dir, 'dist', 'mcp-server.js')])],
      ['an argument that is a credential', (f) => opencodeServers([join(f.old.dir, 'bin', 'node'), join(f.old.dir, 'dist', 'mcp-server.js'), `--token=${SECRET}`])],
      ['a command through an {env:} variable', () => opencodeServers(['{env:INBOX_NODE}', `--token=${SECRET}`])],
      ['relative argv with no cwd', () => opencodeServers(['./run-node', `--token=${SECRET}`])],
    ]

    it.each(SELECTED)('%s: every reader that sees the selected server names no argument', async (_label, build) => {
      const f = fixture(() => {}, () => [])
      mkdirSync(join(f.home, '.config', 'opencode'), { recursive: true })
      writeFileSync(join(f.home, '.config', 'opencode', 'opencode.json'), JSON.stringify(build(f)))

      for (const reader of OPENCODE_READERS) {
        const out = await reader.run(f)
        expect(out.text, reader.name).not.toContain(HEAD)
        expect(out.text, reader.name).not.toContain('INBOX_NODE')
      }
    })
  })

  // valid JSONC whose comment, and whose other server's key, hold the token
  describe('a valid opencode.jsonc whose comment holds the token', () => {
    const text = `// the other server's key: ${SECRET}
{
  /* ${SECRET} */
  "mcp": {
    "servers": {
      "other": {
        "type": "local",
        "command": ["node", "/opt/other/server.js"],
        "environment": { "API_KEY": "${SECRET}", },
      },
    },
  },
}
`
    const arrange = (file: string) => writeFileSync(file, text)
    const reads: Array<[string, Reader, string]> = [
      [OPENCODE_READERS[0]!.name, OPENCODE_READERS[0]!, '"status":"absent"'],
      [OPENCODE_READERS[1]!.name, OPENCODE_READERS[1]!, '"status":"unreferenced"'],
      [OPENCODE_READERS[2]!.name, OPENCODE_READERS[2]!, '"status":"ok"'],
      // it read the config, found the old runtime unused, and would remove it
      [OPENCODE_READERS[3]!.name, OPENCODE_READERS[3]!, 'Would remove v1.2.2-r337'],
    ]

    it.each(reads)('%s reads it and never prints the token', async (_name, reader, proof) => {
      const f = arrangeIn(arrange)

      const out = await reader.run(f)

      expect(out.status, out.text).toBe(0)
      expect(out.text).toContain(proof)
      expect(out.text).not.toContain(HEAD)
      expect(out.text).not.toContain(NOT_JSON)
    })

    it('GET /api/setup lists the runtimes and never prints the token', async () => {
      const f = arrangeIn(arrange)

      const out = await OPENCODE_READERS[4]!.run(f)

      expect(out.status).toBe(200)
      expect(out.text).not.toContain(HEAD)
      expect(out.text).not.toContain(NOT_JSON)
    })

    // the installer edits it, so the comment holding the token is written back too: the file keeps it, the output has none
    it.each([['(dry run)', []], ['--apply', ['--apply']], ['--apply --uninstall', ['--apply', '--uninstall']]] as const)(
      'install-agents.sh %s --target opencode edits it, keeps the comment and never prints the token', (_label, flags) => {
        const f = arrangeIn(arrange)

        const out = installAgents(f, join(REPO, 'scripts', 'install-agents.sh'), [...flags, '--target', 'opencode'])

        expect(out.status, out.text).toBe(0)
        expect(out.text).not.toContain(HEAD)
        expect(readFileSync(opencodeFile(f), 'utf8')).toContain(`/* ${SECRET} */`)
      })
  })
})

// Valid JSON whose hooks are not the shape Claude Code writes. A source
// checkout merges settings.json with jq, and jq quotes the value it fails on:
// the first three fail its strip step that way, the last two its count and
// merge steps without a value. None of jq's own words reach the output.
describe('install-hooks.sh from a source checkout, over hooks of another shape (#337)', () => {
  const SHAPES: Array<[string, unknown, string[]]> = [
    ['an event that is not a list', { hooks: { Stop: SECRET } }, []],
    ['a group whose hooks are not a list', { hooks: { Stop: [{ hooks: SECRET }] } }, []],
    ['a hook command that is not a string, with --migrate', { hooks: { Stop: [{ hooks: [{ command: [SECRET], args: [] }] }] } }, ['--migrate']],
    ['a group that is not an object', { hooks: { Stop: [SECRET] } }, []],
    ['hooks that are not an object', { hooks: SECRET }, []],
  ]

  it.each(SHAPES)('names the file, never quotes it: %s', (_label, settings, flags) => {
    const f = fixture((file) => writeFileSync(file, JSON.stringify(settings)), (f) => [f.settings])

    const out = checkoutHooks(f, flags)

    expect(out.text).toContain(`install-hooks: could not merge the agent-inbox hooks into ${f.settings} — nothing was written`)
    expect(out.status).toBe(1)
    expect(out.text).not.toContain('jq: error')
    expect(out.text).not.toContain(HEAD)
  })
})
