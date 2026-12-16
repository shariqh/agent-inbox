// The write side of scripts/opencode-config.mjs (#707): the entry it merges into
// opencode's config, the file it picks, and what it refuses. The installer's own
// tests (install-agents.test.ts) cover it end to end; these pin the editing
// itself, byte for byte, over the shapes a real config comes in.
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  editOpencodeInstructions,
  opencodeEntry,
  opencodeInstructionListed,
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
  // review of #714: a comment after the last value, and an mcp.servers that holds only a comment
  ['a comment after the last value', '{"model":"a" /* keep */}'],
  ['servers that hold only a comment', '{"mcp":{"servers":{/* keep */}}}'],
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

  // review of #714: a link would be written through to a file this cannot vouch for, and a
  // second hard link would be split from the copy opencode reads; both are refused, unchanged
  it('refuses a symlinked config and one with a second hard link, changing neither', () => {
    const real = file('real.json')
    writeFileSync(real, '{}\n')
    const link = join(dirname(real), 'opencode.json')
    symlinkSync(real, link)
    expect(() => setOpencodeServer(link, ENTRY)).toThrow(`${link} is a symlink; replace it with the file it points to, then run again`)
    expect(() => opencodeServerState(link)).toThrow('is a symlink')

    const hard = join(dirname(real), 'opencode.jsonc')
    linkSync(real, hard)
    expect(() => setOpencodeServer(hard, ENTRY)).toThrow(`${hard} has more than one hard link; make it a file of its own, then run again`)
    expect(readFileSync(real, 'utf8')).toBe('{}\n')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
  })

  const REFUSED: Array<[string, string, string]> = [
    ['invalid JSON', `{"mcp": {"servers": {"o": {"environment": {"API_KEY": ${SECRET}}}}}}`, 'is not valid JSON'],
    ['an array', '[]', 'is not a JSON object'],
    ['an mcp that is not an object', '{"mcp": []}', 'has an mcp that is not an object'],
    ['servers that are not an object', '{"mcp": {"servers": []}}', 'has an mcp.servers that is not an object'],
    ['the older layout', '{"mcp": {"agent-inbox": {"type": "local", "command": ["a", "b"]}}}', 'has agent-inbox in the older mcp.<name> layout'],
    // review of #714: a key twice on the managed path, where the reader takes the last and the tree the first
    ['two mcp keys', '{"mcp": {"servers": {"agent-inbox": {"type":"local","command":["/custom","x"]}}}, "mcp": {"servers": {}}}', 'has "mcp" more than once'],
    ['two servers keys', '{"mcp": {"servers": {}, "servers": {"agent-inbox": {}}}}', 'has "servers" more than once'],
    ['two agent-inbox keys', '{"mcp": {"servers": {"agent-inbox": {}, "agent-inbox": {}}}}', 'has "agent-inbox" more than once'],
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
    expect(() => setOpencodeServer(join(dir, 'opencode.jsonc'), ENTRY)).toThrow('is a symlink; replace it with the file it points to')
  })
})

// #718: the file of Agent Inbox's rules for OpenCode, named in the config's `instructions` list
const RULES = '/h/.config/opencode/agent-inbox-instructions.md'
const ADD = { path: RULES, add: true }
const DROP = { path: RULES, add: false }

describe('the instructions entry (#718)', () => {
  it.each(SHAPES)('%s: set with the entry, then remove with it, gives the exact bytes back', (_name, text) => {
    const path = file()
    writeFileSync(path, text)

    expect(setOpencodeServer(path, ENTRY, undefined, ADD)).toBe(true)
    expect(opencodeInstructionListed(path, RULES)).toBe(true)
    expect(opencodeServerState(path)).toBe('present')

    expect(removeOpencodeServer(path, undefined, DROP)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(text)
  })

  it.each(SHAPES)('%s: the entry alone, added then dropped, gives the exact bytes back', (_name, text) => {
    const path = file()
    writeFileSync(path, text)

    expect(editOpencodeInstructions(path, ADD)).toBe(true)
    expect(opencodeInstructionListed(path, RULES)).toBe(true)
    expect(editOpencodeInstructions(path, ADD)).toBe(false)

    expect(editOpencodeInstructions(path, DROP)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(text)
    expect(editOpencodeInstructions(path, DROP)).toBe(false)
  })

  it('appends to the person\'s own list once, keeping their entries, their order and their comments', () => {
    const path = file('opencode.jsonc')
    const text = '{\n  "instructions": [\n    "CONTRIBUTING.md", // mine\n    "~/rules/*.md"\n  ],\n  "model": "a"\n}\n'
    writeFileSync(path, text)

    expect(setOpencodeServer(path, ENTRY, undefined, ADD)).toBe(true)
    expect(setOpencodeServer(path, ENTRY, undefined, ADD)).toBe(false)

    const after = readFileSync(path, 'utf8')
    expect(after).toContain('"CONTRIBUTING.md", // mine\n    "~/rules/*.md",\n    "/h/.config/opencode/agent-inbox-instructions.md"\n  ],')
    expect(removeOpencodeServer(path, undefined, DROP)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(text)
  })

  it('adds to a list on one line on that line, and fills an empty list', () => {
    const inline = file()
    writeFileSync(inline, '{"instructions": ["a.md", "b.md"]}\n')
    editOpencodeInstructions(inline, ADD)
    expect(readFileSync(inline, 'utf8')).toBe(`{"instructions": ["a.md", "b.md", "${RULES}"]}\n`)
    editOpencodeInstructions(inline, DROP)
    expect(readFileSync(inline, 'utf8')).toBe('{"instructions": ["a.md", "b.md"]}\n')
    writeFileSync(inline, `{"instructions": ["${RULES}", "a.md", /* c */ "${RULES}"]}\n`)
    editOpencodeInstructions(inline, DROP)
    expect(readFileSync(inline, 'utf8')).toBe('{"instructions": ["a.md" /* c */ ]}\n')

    const empty = file()
    writeFileSync(empty, '{"instructions": []}\n')
    editOpencodeInstructions(empty, ADD)
    expect(readFileSync(empty, 'utf8')).toBe(`{"instructions": ["${RULES}"]}\n`)
    // a list the entry leaves empty goes with it
    editOpencodeInstructions(empty, DROP)
    expect(JSON.parse(readFileSync(empty, 'utf8'))).toEqual({})
  })

  it('drops only its own entry, every copy of it, and keeps a list that still has others', () => {
    const path = file()
    writeFileSync(path, JSON.stringify({ instructions: [RULES, 'a.md', RULES, `${RULES}.bak`] }, null, 2))

    expect(editOpencodeInstructions(path, DROP)).toBe(true)

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ instructions: ['a.md', `${RULES}.bak`] })
  })

  it('creates a plain file with $schema and the entry when there is none', () => {
    const path = join(scratchDir('ai-opencode-write-'), 'opencode.json')
    expect(editOpencodeInstructions(path, ADD)).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ $schema: 'https://opencode.ai/config.json', instructions: [RULES] })
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(editOpencodeInstructions(join(dirname(path), 'absent.json'), DROP)).toBe(false)
    expect(existsSync(join(dirname(path), 'absent.json'))).toBe(false)
  })

  it.each([
    ['instructions that are not a list', '{"instructions": "a.md"}', 'has an instructions that is not a list'],
    ['two instructions keys', '{"instructions": [], "instructions": ["a.md"]}', 'has "instructions" more than once'],
  ])('refuses %s, changing nothing', (_name, text, words) => {
    const path = file()
    writeFileSync(path, text)
    for (const act of [() => setOpencodeServer(path, ENTRY, undefined, ADD), () => editOpencodeInstructions(path, DROP), () => opencodeInstructionListed(path, RULES)]) {
      expect(act).toThrow(`${path} ${words}`)
    }
    expect(readFileSync(path, 'utf8')).toBe(text)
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

  // review of #714: opencode loads .opencode/ under its global folder only when started there,
  // so the writer never targets it; an entry there is refused, never doubled
  it('is the first existing of opencode.json and opencode.jsonc, never a file in .opencode/', () => {
    const h = home()
    const dir = join(h, '.config', 'opencode')
    mkdirSync(join(dir, '.opencode'), { recursive: true })
    writeFileSync(join(dir, '.opencode', 'opencode.json'), '{}\n')
    writeFileSync(join(dir, '.opencode', 'opencode.jsonc'), '{}\n')
    expect(opencodeWriteTarget(h, {}).file).toBe(join(dir, 'opencode.json'))
    writeFileSync(join(dir, 'opencode.jsonc'), '{}\n')
    expect(opencodeWriteTarget(h, {}).file).toBe(join(dir, 'opencode.jsonc'))
    writeFileSync(join(dir, 'opencode.json'), '{}\n')
    expect(opencodeWriteTarget(h, {}).file).toBe(join(dir, 'opencode.json'))
  })

  it('refuses an entry in .opencode/, naming the file', () => {
    const h = home()
    const nested = join(h, '.config', 'opencode', '.opencode', 'opencode.jsonc')
    mkdirSync(dirname(nested), { recursive: true })
    writeFileSync(nested, '{"mcp": {"servers": {"agent-inbox": {}}}}\n')
    expect(() => opencodeWriteTarget(h, {})).toThrow(`${nested} defines agent-inbox, which opencode loads only when started in that folder; remove it there, then run again`)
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

  it('lists, adds and drops the instructions entry (#718), with or without the server', () => {
    const h = scratchDir('ai-opencode-cli-')
    const target = join(h, 'opencode.json')
    const rules = join(h, 'agent-inbox-instructions.md')

    expect(cli(['listed', '--file', target, '--path', rules]).status).toBe(0)
    expect(cli(['set', '--file', target, '--node', '/n/node', '--entry', '/e/x.js', '--add-instruction', rules]).status).toBe(0)
    expect(cli(['listed', '--file', target, '--path', rules]).status).toBe(10)
    expect(cli(['instructions', '--file', target, '--drop-instruction', rules]).status).toBe(0)
    expect(cli(['listed', '--file', target, '--path', rules]).status).toBe(0)
    expect(cli(['state', '--file', target]).status).toBe(10)
    expect(cli(['instructions', '--file', target, '--add-instruction', rules]).status).toBe(0)
    expect(cli(['remove', '--file', target, '--drop-instruction', rules]).status).toBe(0)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ $schema: 'https://opencode.ai/config.json' })
    expect(cli(['instructions', '--file', target]).status).toBe(2)
    expect(cli(['instructions', '--file', target, '--add-instruction', rules, '--drop-instruction', rules]).status).toBe(2)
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
