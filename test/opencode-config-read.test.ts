// test/opencode-config-read.test.ts — how opencode's config files are read
// (issue #706): which files, JSONC, and the registration check the installer's
// ownership gate asks (`runtime-config.mjs registration --host opencode`).
// What each file does to the prune gate is in runtime-uses.ts's shared cases.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isOpencodeConfigFile, opencodeConfigFiles, parseJsonc } from '../scripts/opencode-config.mjs'
import { hooksHome, installRuntime } from './hooks-runtime.js'
import { commentedOpencode, opencodeServers } from './runtime-uses.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const CONFIG_CLI = resolve(import.meta.dirname, '..', 'scripts', 'runtime-config.mjs')
// A version no other test file stages: runtime ids are derived from content.
const OLD = '1.2.2-r706'

afterEach(removeScratchDirs)

describe('opencode\'s config files', () => {
  it('are opencode.json and opencode.jsonc under ~/.config/opencode', () => {
    expect(opencodeConfigFiles('/Users/me', {})).toEqual([
      '/Users/me/.config/opencode/opencode.json',
      '/Users/me/.config/opencode/opencode.jsonc',
    ])
  })

  it('also sit under an absolute XDG_CONFIG_HOME, and are listed once when it is ~/.config', () => {
    expect(opencodeConfigFiles('/Users/me', { XDG_CONFIG_HOME: '/srv/config' })).toEqual([
      '/Users/me/.config/opencode/opencode.json',
      '/Users/me/.config/opencode/opencode.jsonc',
      '/srv/config/opencode/opencode.json',
      '/srv/config/opencode/opencode.jsonc',
    ])
    expect(opencodeConfigFiles('/Users/me', { XDG_CONFIG_HOME: '/Users/me/.config' })).toHaveLength(2)
  })

  it('leave out a relative or empty XDG_CONFIG_HOME', () => {
    for (const xdg of ['config', '', '~/.config']) expect(opencodeConfigFiles('/Users/me', { XDG_CONFIG_HOME: xdg })).toHaveLength(2)
  })

  it('are told by name', () => {
    expect(isOpencodeConfigFile('/x/opencode.jsonc')).toBe(true)
    expect(isOpencodeConfigFile('/x/opencode.json')).toBe(true)
    expect(isOpencodeConfigFile('/x/opencode.json.bak')).toBe(false)
    expect(isOpencodeConfigFile('/x/mcp-config.json')).toBe(false)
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

  function register(h: ReturnType<typeof hooksHome>, file: string, extra: string[] = ['--host', 'opencode']): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(process.execPath, [CONFIG_CLI, 'registration', '--file', file, '--runtime-root', h.runtimeRoot, ...extra], { encoding: 'utf8', env: h.env })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  }

  function answer(h: ReturnType<typeof hooksHome>, file: string, extra?: string[]): Registration {
    const result = register(h, file, extra)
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
    write(file, JSON.stringify(opencodeServers([node, entry, '--legacy'])))

    expect(answer(h, file)).toMatchObject({ status: 'owned', runtimeId: runtime.runtimeId, node, entry, server: 'agent-inbox' })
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
