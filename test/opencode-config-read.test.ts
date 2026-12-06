// test/opencode-config-read.test.ts — how opencode's config files are read
// (issue #706): which files, JSONC, and the registration check the installer's
// ownership gate asks (`runtime-config.mjs registration --host opencode`).
// What each file does to the prune gate is in runtime-uses.ts's shared cases.
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { isOpencodeConfigFile, opencodeConfigFiles, opencodeConfigSources, opencodeEnvProblems, opencodeLauncherPaths, opencodeSystemDirectory, parseJsonc } from '../scripts/opencode-config.mjs'
import { hooksHome, installRuntime } from './hooks-runtime.js'
import { commentedOpencode, opencodeServers } from './runtime-uses.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const CONFIG_CLI = resolve(import.meta.dirname, '..', 'scripts', 'runtime-config.mjs')
// A version no other test file stages: runtime ids are derived from content.
const OLD = '1.2.2-r706'

afterEach(removeScratchDirs)

describe('opencode\'s config files', () => {
  const home = '/Users/me'
  const json = (directory: string) => [join(directory, 'opencode.json'), join(directory, 'opencode.jsonc')]
  const system = json(opencodeSystemDirectory('linux', {}))

  it('are opencode.json and opencode.jsonc in ~/.config/opencode, in its .opencode folder, and in the system directory', () => {
    const root = join(home, '.config', 'opencode')
    expect(opencodeConfigFiles(home, {}, 'linux')).toEqual([...json(root), ...json(join(root, '.opencode')), ...system])
    expect(opencodeSystemDirectory('darwin', {})).toBe('/Library/Application Support/opencode')
    expect(opencodeSystemDirectory('linux', {})).toBe('/etc/opencode')
    expect(opencodeSystemDirectory('win32', { ProgramData: 'D:\\Data' })).toMatch(/opencode$/)
  })

  it('also sit under an absolute XDG_CONFIG_HOME, and in an absolute OPENCODE_CONFIG_DIR, which is the folder itself', () => {
    const files = opencodeConfigFiles(home, { XDG_CONFIG_HOME: '/srv/config', OPENCODE_CONFIG_DIR: '/srv/opencode-here' }, 'linux')
    for (const directory of ['/srv/config/opencode', '/srv/config/opencode/.opencode', '/srv/opencode-here', '/srv/opencode-here/.opencode']) {
      expect(files).toEqual(expect.arrayContaining(json(directory)))
    }
    expect(files.some((file) => file.startsWith('/srv/config/opencode-here'))).toBe(false)
  })

  it('list each file once when XDG_CONFIG_HOME is ~/.config', () => {
    expect(opencodeConfigFiles('/Users/me', { XDG_CONFIG_HOME: '/Users/me/.config' }, 'linux')).toHaveLength(6)
  })

  it('list the per-project overlay folders that are there', () => {
    const real = scratchDir('opencode-home-')
    const root = join(real, '.config', 'opencode')
    mkdirSync(join(root, 'project', 'prj_a'), { recursive: true })
    mkdirSync(join(root, 'project', 'prj_b'), { recursive: true })
    const files = opencodeConfigFiles(real, {}, 'linux')
    expect(files).toEqual(expect.arrayContaining([...json(join(root, 'project', 'prj_a')), ...json(join(root, 'project', 'prj_b'))]))
  })

  it('name each folder that cannot be told about, by path and fixed kind, and nothing that is simply not there', () => {
    const real = scratchDir('opencode-home-')
    expect(opencodeConfigSources(real, {}, 'linux').problems).toEqual([])
    const root = join(real, '.config', 'opencode')
    mkdirSync(join(root, 'project', 'prj_a'), { recursive: true })
    writeFileSync(join(root, '.opencode'), 'not a folder')
    expect(opencodeConfigSources(real, {}, 'linux').problems).toEqual([{ file: join(root, '.opencode'), reason: 'is not a folder' }])
    if (process.getuid?.() !== 0) {
      chmodSync(join(root, 'project'), 0o111)
      try {
        const sources = opencodeConfigSources(real, {}, 'linux')
        expect(sources.problems).toContainEqual({ file: join(root, 'project'), reason: 'is unreadable (EACCES)' })
        expect(sources.files.some((file) => file.includes('prj_a'))).toBe(false)
      } finally {
        chmodSync(join(root, 'project'), 0o755)
      }
    }
  })

  it('leave out an empty variable, which opencode takes as unset', () => {
    expect(opencodeConfigFiles('/Users/me', { XDG_CONFIG_HOME: '', OPENCODE_CONFIG_DIR: '' }, 'linux')).toHaveLength(6)
    expect(opencodeEnvProblems({ XDG_CONFIG_HOME: '', OPENCODE_CONFIG_DIR: '' })).toEqual([])
  })

  it('cannot be looked for under a relative XDG_CONFIG_HOME or OPENCODE_CONFIG_DIR, which is named by variable and never by value', () => {
    expect(opencodeEnvProblems({ XDG_CONFIG_HOME: 'config', OPENCODE_CONFIG_DIR: '~/cfg' })).toEqual([
      { file: 'XDG_CONFIG_HOME', reason: 'is not an absolute path, which opencode resolves from its own working directory' },
      { file: 'OPENCODE_CONFIG_DIR', reason: 'is not an absolute path, which opencode resolves from its own working directory' },
    ])
    expect(opencodeConfigFiles('/Users/me', { XDG_CONFIG_HOME: 'config', OPENCODE_CONFIG_DIR: '~/cfg' }, 'linux')).toHaveLength(6)
  })

  it('are told by name', () => {
    expect(isOpencodeConfigFile('/x/opencode.jsonc')).toBe(true)
    expect(isOpencodeConfigFile('/x/opencode.json')).toBe(true)
    expect(isOpencodeConfigFile('/x/opencode.json.bak')).toBe(false)
    expect(isOpencodeConfigFile('/x/mcp-config.json')).toBe(false)
  })
})

// a runtime folder that is there but cannot be stat'ed could be what a symlinked launcher leads into
describe.skipIf(process.getuid?.() === 0)('scanRuntimeReferences over a runtime root that cannot be searched (#706)', () => {
  it('is unknown, naming the folder, rather than missing the identity of the runtime', async () => {
    const config = (await import(pathToFileURL(CONFIG_CLI).href)) as {
      scanRuntimeReferences(o: { runtimeRoot: string; runtimeIds: string[]; files: string[] }): { unknown: Array<{ file: string; reason: string }>; uses: Map<string, unknown> }
    }
    const root = scratchDir('opencode-root-')
    mkdirSync(join(root, 'rt-1'))
    chmodSync(root, 0o444)
    try {
      const scan = config.scanRuntimeReferences({ runtimeRoot: root, runtimeIds: ['rt-1'], files: [] })
      expect(scan.unknown).toEqual([{ file: join(root, 'rt-1'), reason: 'is unreadable (EACCES)' }])
    } finally {
      chmodSync(root, 0o755)
    }
    // a runtime that is simply not there is nothing to be told apart
    expect(config.scanRuntimeReferences({ runtimeRoot: root, runtimeIds: ['rt-2'], files: [] }).unknown).toEqual([])
  })
})

describe('opencodeLauncherPaths', () => {
  it.each([
    ['an {env:} in the command', { command: ['{env:NODE}', '/x.js'] }],
    ['an {env:} in an argument', { command: ['/usr/bin/node', '--root={env:ROOT}/x.js'] }],
    ['a {file:} in the command', { command: ['/usr/bin/node', '{file:~/entry}'] }],
    ['an {env:} in the cwd', { command: ['/usr/bin/node', '/x.js'], cwd: '/{env:WHERE}' }],
  ])('says it cannot place %s', (_label, launcher) => {
    expect(opencodeLauncherPaths(launcher)).toEqual({ problem: 'starts its command through an {env:} or {file:} variable, which cannot be resolved' })
  })

  it('places each argument that is not absolute from an absolute cwd', () => {
    expect(opencodeLauncherPaths({ command: ['./run-node', './bridge.js', '/abs/x', '-y'], cwd: '/opt/launch' })).toEqual({
      paths: ['/opt/launch/run-node', '/opt/launch/bridge.js', '/opt/launch/-y'],
    })
  })

  it.each([
    ['./run-node with no cwd', { command: ['./run-node', 'x'] }],
    ['bin/node with a relative cwd', { command: ['bin/node', 'x'], cwd: 'here' }],
    ['./bridge.js with a ~ cwd', { command: ['/usr/bin/node', './bridge.js'], cwd: '~/launch' }],
    ['../bridge.js with no cwd', { command: ['/usr/bin/node', '../bridge.js'] }],
  ])('says it cannot place %s', (_label, launcher) => {
    expect(opencodeLauncherPaths(launcher)).toEqual({ problem: 'starts its command by a relative path and has no absolute cwd to place it' })
  })

  it('leaves a command found on PATH, a package name and a flag alone', () => {
    expect(opencodeLauncherPaths({ command: ['npx', '-y', '@modelcontextprotocol/server-everything'] })).toEqual({ paths: [] })
    expect(opencodeLauncherPaths({ command: ['docker', 'run', '-i', '--rm', 'ghcr.io/example/server:1'], environment: { K: '{env:K}' } })).toEqual({ paths: [] })
  })
})

describe('parseJsonc', () => {
  it('takes comments and trailing commas', () => {
    expect(parseJsonc('// note\n{ /* a */ "a": [1, 2,], "b": { "c": "// not a comment", },\n}')).toEqual({
      ok: true,
      value: { a: [1, 2], b: { c: '// not a comment' } },
    })
  })

  it.each([['blank', ''], ['whitespace', ' \n'], ['comments alone', '// nothing yet\n/* here */']])('reads %s as {}', (_label, text) => {
    expect(parseJsonc(text)).toEqual({ ok: true, value: {} })
  })

  it('reads a file that begins with a byte order mark', () => {
    expect(parseJsonc('\uFEFF{"a": 1}')).toEqual({ ok: true, value: { a: 1 } })
  })

  it.each([
    ['an unquoted value', '{"a": s3cret-value}'],
    ['a comment that never ends', '{"a": 1, /* s3cret-value'],
    ['text after the value', '{"a": 1} s3cret-value'],
    ['a stray bracket', '}'],
  ])('says only that %s is not valid JSON', (_label, text) => {
    expect(parseJsonc(text)).toEqual({ ok: false, reason: 'is not valid JSON' })
  })
})

describe('runtime-config.mjs registration --host opencode', () => {
  interface Registration { status: string; reason?: string; node?: string; entry?: string; runtimeId?: string }

  function register(h: ReturnType<typeof hooksHome>, file: string, extra: string[] = ['--host', 'opencode'], cwd?: string): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(process.execPath, [CONFIG_CLI, 'registration', '--file', file, '--runtime-root', h.runtimeRoot, ...extra], { encoding: 'utf8', env: h.env, cwd })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  }

  function answer(h: ReturnType<typeof hooksHome>, file: string, extra?: string[], cwd?: string): Registration {
    const result = register(h, file, extra, cwd)
    expect(result.status, result.stderr).toBe(0)
    return JSON.parse(result.stdout) as Registration
  }

  const fileIn = (h: ReturnType<typeof hooksHome>, name = 'opencode.json') => join(h.home, '.config', 'opencode', name)

  function write(file: string, text: string): void {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, text)
  }

  it('is owned for a command array that leads into a Setup runtime, and names its node and entry', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const node = join(runtime.dir, 'bin', 'node')
    const entry = join(runtime.dir, 'dist', 'mcp-server.js')
    const file = fileIn(h)
    write(file, JSON.stringify(opencodeServers([node, entry])))

    expect(answer(h, file)).toMatchObject({ status: 'owned', runtimeId: runtime.runtimeId, node, entry, server: 'agent-inbox' })
    // an element after the entry is one Update would drop (a --project restriction): not Setup's (#708)
    write(file, JSON.stringify(opencodeServers([node, entry, '--legacy'])))
    expect(answer(h, file)).toMatchObject({ status: 'custom', server: 'agent-inbox' })
  })

  it('reads a commented opencode.jsonc', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const file = fileIn(h, 'opencode.jsonc')
    write(file, commentedOpencode([join(runtime.dir, 'bin', 'node'), join(runtime.dir, 'dist', 'mcp-server.js')]))

    expect(answer(h, file)).toMatchObject({ status: 'owned', runtimeId: runtime.runtimeId })
  })

  it('is owned through a symlinked node, as for the other hosts', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    mkdirSync(join(h.home, 'aliases'))
    symlinkSync(join(runtime.dir, 'bin', 'node'), join(h.home, 'aliases', 'inbox-node'))
    const file = fileIn(h)
    write(file, JSON.stringify(opencodeServers([join(h.home, 'aliases', 'inbox-node'), join(runtime.dir, 'dist', 'mcp-server.js')])))

    expect(answer(h, file)).toMatchObject({ status: 'owned', runtimeId: runtime.runtimeId })
  })

  it('is custom for a checkout or a node of the person\'s own', () => {
    const h = hooksHome()
    installRuntime(h, OLD)
    const elsewhere = scratchDir('opencode-own-')
    mkdirSync(join(elsewhere, 'dist'))
    writeFileSync(join(elsewhere, 'node'), '')
    writeFileSync(join(elsewhere, 'dist', 'mcp-server.js'), '')
    const file = fileIn(h)
    write(file, JSON.stringify(opencodeServers([join(elsewhere, 'node'), join(elsewhere, 'dist', 'mcp-server.js')])))

    expect(answer(h, file)).toMatchObject({ status: 'custom' })
  })

  // opencode starts relative argv from the entry's cwd; this is told from the config, never from where it runs (#706)
  // #708 review: only an absolute path is placed. A cwd, a link beside it or a . or .. segment is refused, never classified
  it('is unknown for relative argv even from an absolute cwd, and echoes nothing it did not verify', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const launch = join(h.home, 'launch')
    mkdirSync(launch)
    symlinkSync(join(runtime.dir, 'bin', 'node'), join(launch, 'run-node'))
    symlinkSync(join(runtime.dir, 'dist', 'mcp-server.js'), join(launch, 'bridge.js'))
    const file = fileIn(h)
    write(file, JSON.stringify({ mcp: { servers: { 'agent-inbox': { type: 'local', command: ['./run-node', './bridge.js'], cwd: launch } } } }))

    expect(answer(h, file)).toEqual({
      status: 'unknown',
      server: 'agent-inbox',
      reason: 'mcp.servers.agent-inbox starts its command by a name, a relative path or a path with a . or .. segment, which cannot be placed',
    })
  })

  it.each([
    ['no cwd', undefined],
    ['a relative cwd', '.'],
  ])('is unknown for relative argv with %s, whatever the check runs from', (_label, cwd) => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const file = fileIn(h)
    write(file, JSON.stringify({ mcp: { servers: { 'agent-inbox': { type: 'local', command: ['./bin/node', './dist/mcp-server.js'], ...(cwd === undefined ? {} : { cwd }) } } } }))

    // run from the runtime itself, where ./bin/node is there: still not placed from the process's own directory
    for (const from of [h.home, runtime.dir]) {
      expect(answer(h, file, undefined, from)).toEqual({
        status: 'unknown',
        server: 'agent-inbox',
        reason: 'mcp.servers.agent-inbox starts its command by a relative path and has no absolute cwd to place it',
      })
    }
  })

  it('is unknown for a bare command name, which a host looks up on PATH', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const file = fileIn(h)
    write(file, JSON.stringify({ mcp: { servers: { 'agent-inbox': { type: 'local', command: ['node', join(runtime.dir, 'dist', 'mcp-server.js')] } } } }))
    expect(answer(h, file)).toMatchObject({ status: 'unknown', reason: expect.stringContaining('cannot be placed') })
  })

  it.each([
    ['a {env:} command', { command: ['{env:INBOX_NODE}', '/opt/x/server.js'] }],
    ['a {file:} argument', { command: ['/usr/bin/node', '{file:~/entry.txt}'] }],
    ['a {env:} cwd', { command: ['/usr/bin/node', '/opt/x/server.js'], cwd: '{env:HOME}/x' }],
  ])('is unknown for %s, and never reads what it names', (_label, entry) => {
    const h = hooksHome()
    installRuntime(h, OLD)
    const file = fileIn(h)
    write(file, JSON.stringify({ mcp: { servers: { 'agent-inbox': { type: 'local', ...entry, environment: { TOKEN: 's3cret-value' } } } } }))

    const out = register(h, file)
    expect(JSON.parse(out.stdout)).toEqual({
      status: 'unknown',
      server: 'agent-inbox',
      reason: 'mcp.servers.agent-inbox starts its command through an {env:} or {file:} variable, which cannot be resolved',
    })
    expect(out.stdout + out.stderr).not.toContain('s3cret')
  })

  // V2 folds V1's mcp.<name> into the same servers
  it.each([
    ['the older mcp.<name> layout', (node: string, entry: string) => ({ mcp: { 'agent-inbox': { type: 'local', command: [node, entry] } } })],
    ['both layouts at once', (node: string, entry: string) => ({ mcp: { 'agent-inbox': { type: 'local', command: ['/usr/bin/node', '/opt/old.js'] }, servers: { 'agent-inbox': { type: 'local', command: [node, entry] } } } })],
  ])('is unknown for %s', (_label, build) => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const file = fileIn(h)
    write(file, JSON.stringify(build(join(runtime.dir, 'bin', 'node'), join(runtime.dir, 'dist', 'mcp-server.js'))))
    expect(answer(h, file)).toMatchObject({ status: 'unknown', reason: expect.stringContaining('older mcp.<name> layout') })
  })

  it('is unknown, never absent, for a config that is a link to nothing, or under one', () => {
    const h = hooksHome()
    installRuntime(h, OLD)
    const file = fileIn(h)
    mkdirSync(join(file, '..'), { recursive: true })
    symlinkSync(join(h.home, 'dotfiles', 'opencode.json'), file)
    expect(answer(h, file)).toMatchObject({ status: 'unknown', reason: expect.stringContaining('is a symlink to something that is not there') })

    const under = join(h.home, 'elsewhere', 'opencode', 'opencode.jsonc')
    symlinkSync(join(h.home, 'unmounted'), join(h.home, 'elsewhere'))
    expect(answer(h, under)).toMatchObject({ status: 'unknown', reason: expect.stringContaining('is a symlink to something that is not there') })
  })

  it('reads through a link that is there', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const real = join(h.home, 'dotfiles', 'opencode.json')
    write(real, JSON.stringify(opencodeServers([join(runtime.dir, 'bin', 'node'), join(runtime.dir, 'dist', 'mcp-server.js')])))
    const file = fileIn(h)
    mkdirSync(join(file, '..'), { recursive: true })
    symlinkSync(real, file)
    expect(answer(h, file)).toMatchObject({ status: 'owned', runtimeId: runtime.runtimeId })
  })

  it('names no argument of a wrapper it cannot place, though one may hold a credential', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const file = fileIn(h)
    write(file, JSON.stringify(opencodeServers(['/usr/bin/env', 'API_KEY=sk-TEST-LEAK-1234567890', join(runtime.dir, 'bin', 'node'), join(runtime.dir, 'dist', 'mcp-server.js')])))

    const out = register(h, file)
    expect(out.status).toBe(0)
    const result = JSON.parse(out.stdout) as Registration
    expect(result.status).not.toBe('owned')
    expect(result).not.toHaveProperty('entry')
    expect(result).not.toHaveProperty('node')
    expect(out.stdout + out.stderr).not.toContain('sk-TEST')
  })

  it('is absent without the file, without mcp.servers, or without the server; and reads --server', () => {
    const h = hooksHome()
    installRuntime(h, OLD)
    const file = fileIn(h)
    expect(answer(h, file).status).toBe('absent')
    for (const config of [{}, { mcp: {} }, { mcp: { servers: {} } }, { mcp: { servers: { other: { type: 'local', command: ['x', 'y'] } } } }]) {
      write(file, JSON.stringify(config))
      expect(answer(h, file).status).toBe('absent')
    }
    write(file, JSON.stringify({ mcp: { servers: { 'my-inbox': { type: 'local', command: ['/bin/sh', '/bin/sh'] } } } }))
    expect(answer(h, file).status).toBe('absent')
    expect(answer(h, file, ['--host', 'opencode', '--server', 'my-inbox']).status).toBe('custom')
  })

  it('does not take opencode\'s layout from a Claude-style file: only mcp.servers counts', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const file = fileIn(h)
    write(file, JSON.stringify({ mcpServers: { 'agent-inbox': { command: join(runtime.dir, 'bin', 'node'), args: [join(runtime.dir, 'dist', 'mcp-server.js')] } } }))
    expect(answer(h, file).status).toBe('absent')
  })

  it.each([
    ['a remote server', { type: 'remote', url: 'https://example.test/mcp' }],
    ['a command that is a string', { type: 'local', command: '/usr/bin/node' }],
    ['an empty command array', { type: 'local', command: [] }],
    ['a command array with only a node', { type: 'local', command: ['/usr/bin/node'] }],
    ['a command array holding a number', { type: 'local', command: ['/usr/bin/node', 5] }],
    ['a server with no type', { command: ['/usr/bin/node', '/opt/x.js'] }],
    ['an entry that is no object', 'agent-inbox'],
  ])('is unknown for %s, which it cannot tell', (_label, entry) => {
    const h = hooksHome()
    installRuntime(h, OLD)
    const file = fileIn(h)
    write(file, JSON.stringify({ mcp: { servers: { 'agent-inbox': entry } } }))

    expect(answer(h, file)).toMatchObject({ status: 'unknown', reason: expect.stringContaining('mcp.servers.agent-inbox') })
  })

  it('is unknown for a file that is not valid JSONC, naming it and never quoting it', () => {
    const h = hooksHome()
    installRuntime(h, OLD)
    const file = fileIn(h, 'opencode.jsonc')
    write(file, '{"mcp": {"servers": {"x": {"environment": {"TOKEN": s3cret-value}}}}}')

    const out = register(h, file)
    expect(out.status).toBe(0)
    expect(JSON.parse(out.stdout)).toEqual({ status: 'unknown', server: 'agent-inbox', reason: `${file} is not valid JSON` })
    expect(out.stdout + out.stderr).not.toContain('s3cret')
  })

  it('never places a relative command from its own directory for the other hosts either', () => {
    const h = hooksHome()
    const runtime = installRuntime(h, OLD)
    const file = join(h.home, 'config.json')
    write(file, JSON.stringify({ mcpServers: { 'agent-inbox': { command: './bin/node', args: ['./dist/mcp-server.js'] } } }))
    expect(answer(h, file, [], runtime.dir)).toMatchObject({ status: 'unknown' })
  })

  it('refuses a comment in a file read as the default Claude-style JSON, as before', () => {
    const h = hooksHome()
    const file = join(h.home, 'config.json')
    write(file, '// hand-written\n{"mcpServers": {}}')
    expect(answer(h, file, []).status).toBe('unknown')
  })

  it('exits 2 for a host it does not know', () => {
    const h = hooksHome()
    const result = register(h, fileIn(h), ['--host', 'emacs'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('--host')
  })
})
