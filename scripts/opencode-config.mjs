// How opencode's config files are read: the one place scripts/ depends on a
// package (jsonc-parser), so runtime-config.mjs stays Node core only.
//
// opencode keeps its global config in opencode.json or opencode.jsonc under
// $XDG_CONFIG_HOME/opencode, or ~/.config/opencode, and either may carry
// comments and trailing commas. Its MCP servers are
// `mcp.servers.<name> = {type: "local", command: [node, entry, ...]}`. This is
// the read side (#706): which files to read, and how. The prune gate
// (runtime-config.mjs scanRuntimeReferences) must read a commented file
// instead of calling it unknown, which would block every prune for good.
//
// src/runtime-inventory.ts mirrors this rule for the viewer, which ships
// without scripts/; test/runtime-inventory.test.ts holds the two to agreement.
//
// A file that cannot be read is named by its path and a fixed kind, never by
// the parser's or the file system's own text (#337): the file can hold other
// MCP servers' API tokens. Only the count of parse errors is looked at.
import { createRequire } from 'node:module'
import { basename, isAbsolute, join } from 'node:path'

export const OPENCODE_CONFIG_NAMES = ['opencode.json', 'opencode.jsonc']

export const NOT_VALID_JSON = 'is not valid JSON'
const PARSER_MISSING = 'cannot be read: jsonc-parser is not installed'

/**
 * opencode's config files, under `home` and under an absolute
 * `XDG_CONFIG_HOME` in `env`. Both roots are read because the process that
 * asks and opencode can see different environments; reading more only keeps
 * more.
 */
export function opencodeConfigFiles(home, env = process.env) {
  const roots = [join(home, '.config', 'opencode')]
  const xdg = env.XDG_CONFIG_HOME
  if (typeof xdg === 'string' && isAbsolute(xdg)) roots.push(join(xdg, 'opencode'))
  return [...new Set(roots)].flatMap((root) => OPENCODE_CONFIG_NAMES.map((name) => join(root, name)))
}

/** Is `path` named like one of opencode's config files? */
export function isOpencodeConfigFile(path) {
  return OPENCODE_CONFIG_NAMES.includes(basename(path))
}

// Loaded on the first parse, not at import, so nothing that never reads an
// opencode config needs the package.
const require = createRequire(import.meta.url)
let parser

function loadParser() {
  if (parser === undefined) {
    try {
      parser = require('jsonc-parser')
    } catch {
      parser = null
    }
  }
  return parser
}

/**
 * The value of JSONC `raw`, as opencode's own reader takes it: comments and
 * trailing commas allowed, a file with nothing in it (blank, or comments
 * alone) holding `{}`. `{ok: true, value}`, or `{ok: false, reason}` in fixed
 * words.
 */
export function parseJsonc(raw) {
  const jsonc = loadParser()
  if (jsonc === null) return { ok: false, reason: PARSER_MISSING }
  const errors = []
  const value = jsonc.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw, errors, {
    allowTrailingComma: true,
    disallowComments: false,
    allowEmptyContent: true,
  })
  if (errors.length > 0) return { ok: false, reason: NOT_VALID_JSON }
  return { ok: true, value: value === undefined ? {} : value }
}
