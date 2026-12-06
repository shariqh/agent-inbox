// The write side of scripts/opencode-config.mjs (#707): the entry it merges into
// opencode's config, the file it picks, and what it refuses. The installer's own
// tests (install-agents.test.ts) cover it end to end; these pin the editing
// itself, byte for byte, over the shapes a real config comes in.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  opencodeEntry,
  opencodeServerState,
  opencodeWriteTarget,
  removeOpencodeServer,
  setOpencodeServer,
} from '../scripts/opencode-config.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(removeScratchDirs)

const CLI = resolve(import.meta.dirname, '..', 'scripts', 'opencode-config.mjs')
const SECRET = 'sk-TEST-LEAK-1234567890'
const ENTRY = opencodeEntry('/n/node', '/e/mcp-server.js')

function file(name = 'opencode.json'): string {
  const dir = scratchDir('ai-opencode-write-')
  const path = join(dir, name)
  mkdirSync(dirname(path), { recursive: true })
  return path
}

// What a person's config can look like. Each one comes back byte for byte after a set and a remove.
const SHAPES: Array<[string, string]> = [
  ['plain, two-space', '{\n  "model": "a",\n  "mcp": {\n    "servers": {\n      "pw": { "type": "local", "command": ["x"] }\n    }\n  }\n}\n'],
  ['with a trailing comma', '{\n  "model": "a",\n}\n'],
  ['tabs', '{\n\t"model": "a",\n\t"mcp": {\n\t\t"servers": {\n\t\t\t"pw": 1 // trailing\n\t\t}\n\t}\n}\n'],
  ['CRLF', '{\r\n  "model": "a",\r\n  "mcp": {\r\n    "servers": {\r\n      "pw": 1\r\n    }\r\n  }\r\n}\r\n'],
  ['a byte order mark', '\ufeff{\n  "a": 1\n}\n'],
  ['only mcp.timeout under mcp', '{\n  "mcp": {\n    "timeout": { "startup": 5 }\n  }\n}\n'],
  ['comments everywhere', '// top\n{\n  // about mcp\n  "mcp": {\n    "servers": {\n      // pw\n      "pw": { "type": "local" }, // p\n      /* last */\n    },\n  },\n  "z": 1, // end\n}\n'],
  ['no final newline', '{"model":"a","mcp":{"servers":{"pw":{"type":"local","command":["x","y"]}}}}'],
]

describe('setOpencodeServer and removeOpencodeServer', () => {
  it.each(SHAPES)('%s: set then remove gives the exact bytes back', (_name, text) => {
    const path = file()
    writeFileSync(path, text)

    expect(setOpencodeServer(path, ENTRY)).toBe(true)
    expect(opencodeServerState(path)).toBe('present')
    expect(readFileSync(path, 'utf8')).toContain('"protocol": "legacy"')

    expect(removeOpencodeServer(path)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(text)
  })

  it('writes the entry exactly as the issue says, and nothing else under it', () => {
    const path = file()
    writeFileSync(path, '{}\n')

    setOpencodeServer(path, ENTRY)

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      mcp: { servers: { 'agent-inbox': { type: 'local', command: ['/n/node', '/e/mcp-server.js'], codemode: false, protocol: 'legacy' } } },
    })
    expect(Object.keys(ENTRY)).toEqual(['type', 'command', 'codemode', 'protocol'])
  })

  it('creates a plain file with $schema and mode 0600 when there is none, and its folder', () => {
    const path = join(scratchDir('ai-opencode-write-'), 'new-folder', 'opencode.json')

    expect(setOpencodeServer(path, ENTRY)).toBe(true)

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ $schema: 'https://opencode.ai/config.json', mcp: { servers: { 'agent-inbox': ENTRY } } })
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('replaces an entry in place without touching its neighbours or the lines around it', () => {
    const path = file()
    const before = '{\n  "mcp": {\n    "servers": {\n      "a": { "x": 1 },\n      "agent-inbox": { "type": "local", "command": ["old"] },\n      "b": { "y": 2 }\n    }\n  }\n}\n'
    writeFileSync(path, before)

    expect(setOpencodeServer(path, ENTRY)).toBe(true)

    const after = readFileSync(path, 'utf8')
    expect(after.startsWith('{\n  "mcp": {\n    "servers": {\n      "a": { "x": 1 },\n      "agent-inbox": {')).toBe(true)
    expect(after.endsWith('      },\n      "b": { "y": 2 }\n    }\n  }\n}\n')).toBe(true)
    expect(setOpencodeServer(path, ENTRY)).toBe(false)
  })

  it('removes the servers and mcp it leaves empty, never the file, and nothing when there is no entry', () => {
    const path = file()
    writeFileSync(path, '{\n  "model": "a",\n  "mcp": {\n    "servers": {\n      "agent-inbox": { "type": "local" }\n    }\n  }\n}\n')

    expect(removeOpencodeServer(path)).toBe(true)

    expect(readFileSync(path, 'utf8')).toBe('{\n  "model": "a"\n}\n')
    expect(removeOpencodeServer(path)).toBe(false)
    expect(removeOpencodeServer(join(dirname(path), 'absent.json'))).toBe(false)
    expect(existsSync(path)).toBe(true)
  })

  it('keeps mcp when something else is in it, and servers when other servers are', () => {
    const path = file()
    writeFileSync(path, '{\n  "mcp": {\n    "timeout": { "startup": 5 },\n    "servers": {\n      "agent-inbox": {}\n    }\n  }\n}\n')

    removeOpencodeServer(path)

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ mcp: { timeout: { startup: 5 } } })
  })

  it('keeps the mode, and leaves no temporary file beside it', () => {
    const path = file()
    writeFileSync(path, '{}\n')
    chmodSync(path, 0o640)

    setOpencodeServer(path, ENTRY)

    expect(statSync(path).mode & 0o777).toBe(0o640)
    expect(readdirSync(dirname(path))).toEqual(['opencode.json'])
  })

  it('follows a symlink and keeps it', () => {
    const real = file('real.json')
    writeFileSync(real, '{}\n')
    const link = join(dirname(real), 'opencode.json')
    symlinkSync(real, link)

    setOpencodeServer(link, ENTRY)

    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(real, 'utf8')).mcp.servers['agent-inbox']).toEqual(ENTRY)
    expect(readdirSync(dirname(real)).sort()).toEqual(['opencode.json', 'real.json'])
  })

  const REFUSED: Array<[string, string, string]> = [
    ['invalid JSON', `{"mcp": {"servers": {"o": {"environment": {"API_KEY": ${SECRET}}}}}}`, 'is not valid JSON'],
    ['an array', '[]', 'is not a JSON object'],
    ['an mcp that is not an object', '{"mcp": []}', 'has an mcp that is not an object'],
    ['servers that are not an object', '{"mcp": {"servers": []}}', 'has an mcp.servers that is not an object'],
    ['the older layout', '{"mcp": {"agent-inbox": {"type": "local", "command": ["a", "b"]}}}', 'has agent-inbox in the older mcp.<name> layout'],
  ]
  it.each(REFUSED)('refuses %s with fixed words, changes nothing and quotes nothing', (_name, text, words) => {
    const path = file()
    writeFileSync(path, text)

    for (const act of [() => setOpencodeServer(path, ENTRY), () => removeOpencodeServer(path), () => opencodeServerState(path)]) {
      let message = ''
      try {
        act()
      } catch (err) {
        message = (err as Error).message
      }
      if (message === '') continue
      expect(message).toContain(`${path} ${words}`)
      expect(message).not.toContain(SECRET.slice(0, 5))
    }
    expect(readFileSync(path, 'utf8')).toBe(text)
    expect(() => setOpencodeServer(path, ENTRY)).toThrow(words)
  })

  it('refuses a folder, and a link to nothing, in fixed words', () => {
    const dir = scratchDir('ai-opencode-write-')
    mkdirSync(join(dir, 'opencode.json'))
    expect(() => setOpencodeServer(join(dir, 'opencode.json'), ENTRY)).toThrow('is not a file')
    symlinkSync(join(dir, 'gone'), join(dir, 'opencode.jsonc'))
    expect(() => setOpencodeServer(join(dir, 'opencode.jsonc'), ENTRY)).toThrow('is a symlink to something that is not there')
  })
})

describe('opencodeWriteTarget', () => {
  const home = (): string => scratchDir('ai-opencode-home-')

  it('is ~/.config/opencode/opencode.json when there is nothing', () => {
    const h = home()
    expect(opencodeWriteTarget(h, {}).file).toBe(join(h, '.config', 'opencode', 'opencode.json'))
  })

  it('takes OPENCODE_CONFIG_DIR, then XDG_CONFIG_HOME, then the home folder; an empty one is unset', () => {
    const h = home()
    expect(opencodeWriteTarget(h, { XDG_CONFIG_HOME: '/x', OPENCODE_CONFIG_DIR: '/d' }).file).toBe('/d/opencode.json')
    expect(opencodeWriteTarget(h, { XDG_CONFIG_HOME: '/x', OPENCODE_CONFIG_DIR: '' }).file).toBe('/x/opencode/opencode.json')
    expect(opencodeWriteTarget(h, { XDG_CONFIG_HOME: '', OPENCODE_CONFIG_DIR: '' }).file).toBe(join(h, '.config', 'opencode', 'opencode.json'))
  })

  it('refuses a relative XDG_CONFIG_HOME or OPENCODE_CONFIG_DIR, naming the variable only', () => {
    const h = home()
    expect(() => opencodeWriteTarget(h, { XDG_CONFIG_HOME: `rel/${SECRET}` })).toThrow(/^XDG_CONFIG_HOME is not an absolute path/)
    expect(() => opencodeWriteTarget(h, { OPENCODE_CONFIG_DIR: 'rel' })).toThrow(/^OPENCODE_CONFIG_DIR is not an absolute path/)
    try {
      opencodeWriteTarget(h, { XDG_CONFIG_HOME: `rel/${SECRET}` })
    } catch (err) {
      expect((err as Error).message).not.toContain(SECRET)
    }
  })

  it('is the first existing of the four files, in opencode\'s order', () => {
    const h = home()
    const dir = join(h, '.config', 'opencode')
    const names = ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc']
    for (const name of [...names].reverse()) {
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      writeFileSync(join(dir, name), '{}\n')
      expect(opencodeWriteTarget(h, {}).file).toBe(join(dir, name))
    }
  })

  it('is the file that has the entry, and refuses when two do or one cannot be read', () => {
    const h = home()
    const dir = join(h, '.config', 'opencode')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'opencode.json'), '{}\n')
    writeFileSync(join(dir, 'opencode.jsonc'), '{"mcp": {"servers": {"agent-inbox": {}}}}\n')
    expect(opencodeWriteTarget(h, {}).file).toBe(join(dir, 'opencode.jsonc'))

    writeFileSync(join(dir, 'opencode.json'), '// c\n{"mcp": {"servers": {"agent-inbox": {}}}}\n')
    expect(() => opencodeWriteTarget(h, {})).toThrow(`more than one opencode config file (${join(dir, 'opencode.json')}, ${join(dir, 'opencode.jsonc')})`)

    writeFileSync(join(dir, 'opencode.json'), `{"x": ${SECRET}}`)
    expect(() => opencodeWriteTarget(h, {})).toThrow(`${join(dir, 'opencode.json')} is not valid JSON`)
  })
})

describe('the command line', () => {
  function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
    const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
    return { status: result.status, out: result.stdout, err: result.stderr }
  }

  it('locates, reads state, sets, shows and removes, with the exit codes the installer relies on', () => {
    const h = scratchDir('ai-opencode-cli-')
    const target = join(h, '.config', 'opencode', 'opencode.json')

    expect(cli(['locate', '--home', h])).toEqual({ status: 0, out: `${target}\n`, err: '' })
    expect(cli(['state', '--file', target]).status).toBe(0)
    expect(cli(['set', '--file', target, '--node', '/n/node', '--entry', '/e/x.js'])).toEqual({ status: 0, out: '', err: '' })
    expect(cli(['state', '--file', target]).status).toBe(10)
    expect(JSON.parse(cli(['show', '--node', '/n/node', '--entry', '/e/x.js']).out)).toEqual({ mcp: { servers: { 'agent-inbox': { type: 'local', command: ['/n/node', '/e/x.js'], codemode: false, protocol: 'legacy' } } } })
    expect(cli(['remove', '--file', target]).status).toBe(0)
    expect(cli(['state', '--file', target]).status).toBe(0)
  })

  it('exits 1 with one fixed-word line for a refusal, and 2 for a usage error', () => {
    const h = scratchDir('ai-opencode-cli-')
    const target = join(h, 'opencode.json')
    writeFileSync(target, `{"x": ${SECRET}}`)

    const refused = cli(['state', '--file', target])
    expect(refused).toEqual({ status: 1, out: '', err: `${target} is not valid JSON\n` })
    expect(cli(['locate', '--home', h], { XDG_CONFIG_HOME: 'relative' }).status).toBe(1)
    expect(cli(['set', '--file', target]).status).toBe(2)
    expect(cli(['nothing']).status).toBe(2)
    expect(cli(['state', '--nope']).status).toBe(2)
    expect(cli(['state', '--file', target]).err).not.toContain(SECRET)
  })
})
