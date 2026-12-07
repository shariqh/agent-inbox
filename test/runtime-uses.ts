// test/runtime-uses.ts — host configs that do and do not use a Setup runtime
// (issue #294), shared by the script's tests (prune-runtimes.test.ts) and the
// viewer's agreement test (runtime-inventory.test.ts), so each case is written once.
//
// Deliberately NOT named *.test.ts: it is imported, never collected.
import { chmodSync, cpSync, mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { processIdentity } from '../scripts/runtime-pins.mjs'

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** Every host config the prune gate reads, under `home`. */
export const configFiles = (home: string) => ({
  claude: join(home, '.claude.json'),
  settings: join(home, '.claude', 'settings.json'),
  local: join(home, '.claude', 'settings.local.json'),
  copilot: join(home, '.copilot', 'mcp-config.json'),
  desktopMac: join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
  desktopLinux: join(home, '.config', 'Claude', 'claude_desktop_config.json'),
  opencode: join(home, '.config', 'opencode', 'opencode.json'),
  opencodeJsonc: join(home, '.config', 'opencode', 'opencode.jsonc'),
})

/** opencode's config files under an XDG_CONFIG_HOME of `xdg`. */
export const opencodeXdgFiles = (xdg: string) => ({
  json: join(xdg, 'opencode', 'opencode.json'),
  jsonc: join(xdg, 'opencode', 'opencode.jsonc'),
})

/** Writes `value` as opencode.json under `home`. */
export function writeOpencode(home: string, value: unknown): void {
  writeJson(join(home, '.config', 'opencode', 'opencode.json'), value)
}

/** opencode's registration of Agent Inbox, as Setup writes it: `command` is one array of strings. */
export const opencodeServers = (command: string[]) => ({ mcp: { servers: { 'agent-inbox': { type: 'local', command, codemode: false } } } })

/** opencode.jsonc as a person keeps it: comments, a trailing comma and a block comment before the command. */
export const commentedOpencode = (command: string[]): string => `// opencode config, edited by hand
{
  "$schema": "https://opencode.ai/config.json",
  /* the one server this machine runs */
  "mcp": {
    "servers": {
      "agent-inbox": {
        "type": "local", // started over stdio
        "command": ${JSON.stringify(command)},
      },
    },
  },
}
`

export const launcher = (dir: string, entry = 'mcp-server.js') => ({ command: join(dir, 'bin', 'node'), args: [join(dir, 'dist', entry)] })

/** Claude's hooks as a Setup runtime's installer writes them. */
export function hooksOf(dir: string): unknown {
  const hook = (sub: string) => ({ type: 'command', ...launcher(dir, 'hook-cli.js'), args: [join(dir, 'dist', 'hook-cli.js'), sub], timeout: 5 })
  return { hooks: { Notification: [{ hooks: [hook('notification')] }], Stop: [{ hooks: [hook('stop'), hook('watch')] }] } }
}

/** One config that uses the runtime at `dir`: its JSON `value`, or its `text` as written; and the label Setup names it by. */
export type UseShape = (dir: string, home: string) => { file: string; label: string } & ({ value: unknown } | { text: string })

/** Writes what a UseShape returned, as JSON or as the text it gave. */
export function writeUse(use: ReturnType<UseShape>): void {
  if ('text' in use) {
    mkdirSync(dirname(use.file), { recursive: true })
    writeFileSync(use.file, use.text)
  } else writeJson(use.file, use.value)
}

// Each shape names one runtime, and every one keeps it.
export const USE_SHAPES: Array<[string, UseShape]> = [
  ['a Claude Code user registration', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { 'agent-inbox': launcher(dir) } },
  })],
  ['a Claude Code project-local registration (projects.*.mcpServers)', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { projects: { '/Users/me/src/app': { mcpServers: { inbox: launcher(dir) } } } },
  })],
  ['a split pair: the runtime\'s Node with another entry', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: join(dir, 'bin', 'node'), args: ['/opt/elsewhere/server.js'] } } },
  })],
  ['a split pair: another Node with the runtime\'s entry', (dir, home) => ({
    file: configFiles(home).copilot, label: 'Copilot CLI', value: { mcpServers: { inbox: { command: '/usr/local/bin/node', args: [join(dir, 'dist', 'mcp-server.js')] } } },
  })],
  ['an env value', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: 'node', args: ['/opt/x/server.js'], env: { AGENT_INBOX_NODE: join(dir, 'bin', 'node') } } } },
  })],
  ['an sh -c wrapper', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/bin/sh', args: ['-c', `exec '${join(dir, 'bin', 'node')}' '${join(dir, 'dist', 'mcp-server.js')}'`] } } },
  })],
  ['a hook written as one command string', (dir, home) => ({
    file: configFiles(home).settings, label: 'Claude Code settings', value: { hooks: { Stop: [{ hooks: [{ type: 'command', command: `${join(dir, 'bin', 'node')} ${join(dir, 'dist', 'hook-cli.js')} stop` }] }] } },
  })],
  ['an argument after the first', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/usr/bin/env', args: ['NODE_ENV=production', join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')] } } },
  })],
  ['Claude hooks in settings.json', (dir, home) => ({ file: configFiles(home).settings, label: 'Claude Code settings', value: hooksOf(dir) })],
  ['Claude hooks in settings.local.json', (dir, home) => ({ file: configFiles(home).local, label: 'Claude Code settings', value: hooksOf(dir) })],
  ['a Copilot CLI registration', (dir, home) => ({
    file: configFiles(home).copilot, label: 'Copilot CLI', value: { mcpServers: { 'agent-inbox': launcher(dir) } },
  })],
  ['Claude Desktop on macOS', (dir, home) => ({
    file: configFiles(home).desktopMac, label: 'Claude Desktop', value: { mcpServers: { 'agent-inbox': launcher(dir) } },
  })],
  ['Claude Desktop on Linux', (dir, home) => ({
    file: configFiles(home).desktopLinux, label: 'Claude Desktop', value: { mcpServers: { 'agent-inbox': launcher(dir) } },
  })],
  ['an opencode registration, its command one array', (dir, home) => ({
    file: configFiles(home).opencode, label: 'OpenCode', value: opencodeServers([join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')]),
  })],
  // F/link -> R/dist and alias -> F/link/..: the OS follows the alias physically to R, and JS realpath normalizes its target lexically to F,
  // where nothing is. Ownership resolves natively, so the prune must too, or it would remove a runtime a host still runs (#708 review)
  ['a registration through a symlink whose target steps out of a link', (dir, home) => {
    const outside = join(home, 'outside')
    mkdirSync(outside)
    symlinkSync(join(dir, 'dist'), join(outside, 'link'))
    symlinkSync(`${outside}/link/..`, join(home, 'alias'))
    return {
      file: configFiles(home).claude,
      label: 'Claude Code',
      value: { mcpServers: { 'agent-inbox': { command: `${home}/alias/bin/node`, args: [`${home}/alias/dist/mcp-server.js`] } } },
    }
  }],
  ['an opencode registration whose node is a symlinked alias', (dir, home) => {
    mkdirSync(join(home, 'aliases'))
    symlinkSync(join(dir, 'bin', 'node'), join(home, 'aliases', 'inbox-node'))
    return { file: configFiles(home).opencode, label: 'OpenCode', value: opencodeServers([join(home, 'aliases', 'inbox-node'), '/opt/x/server.js']) }
  }],
  ['an opencode registration in a commented opencode.jsonc', (dir, home) => ({
    file: configFiles(home).opencodeJsonc, label: 'OpenCode', text: commentedOpencode([join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')]),
  })],
  ['an opencode registration in a commented opencode.json', (dir, home) => ({
    file: configFiles(home).opencode, label: 'OpenCode', text: commentedOpencode([join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')]),
  })],
  // opencode starts a relative command from its cwd (#706): a symlink there that leads into the runtime
  ['an opencode registration with relative argv, run from an absolute cwd', (dir, home) => {
    const launch = join(home, 'launch')
    mkdirSync(launch)
    symlinkSync(join(dir, 'bin', 'node'), join(launch, 'run-node'))
    symlinkSync(join(dir, 'dist', 'mcp-server.js'), join(launch, 'bridge.js'))
    return {
      file: configFiles(home).opencode,
      label: 'OpenCode',
      value: { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['./run-node', './bridge.js'], cwd: launch } } } },
    }
  }],
  ['an opencode registration with bare argv, run from an absolute cwd', (dir, home) => {
    const launch = join(home, 'launch')
    mkdirSync(launch)
    symlinkSync(join(dir, 'dist'), join(launch, 'dist'))
    return {
      file: configFiles(home).opencode,
      label: 'OpenCode',
      value: { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['/usr/bin/env', 'dist/mcp-server.js'], cwd: launch } } } },
    }
  }],
  // opencode runs no such command, but its strings still lead somewhere: reading more only keeps more
  ['an opencode command array that also holds a number', (dir, home) => {
    mkdirSync(join(home, 'aliases'))
    symlinkSync(join(dir, 'bin', 'node'), join(home, 'aliases', 'inbox-node'))
    return {
      file: configFiles(home).opencode,
      label: 'OpenCode',
      value: { mcp: { servers: { 'agent-inbox': { type: 'local', command: [join(home, 'aliases', 'inbox-node'), '/opt/x/server.js', 5] } } } },
    }
  }],
  ['an opencode registration in the older mcp.<name> layout', (dir, home) => ({
    file: configFiles(home).opencode,
    label: 'OpenCode',
    value: { mcp: { 'agent-inbox': { type: 'local', command: [join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')] } } },
  })],
  ['an opencode registration in a global .opencode folder', (dir, home) => ({
    file: join(home, '.config', 'opencode', '.opencode', 'opencode.jsonc'),
    label: 'OpenCode',
    text: commentedOpencode([join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')]),
  })],
  ['an opencode registration in a per-project overlay folder', (dir, home) => ({
    file: join(home, '.config', 'opencode', 'project', 'prj_abc123', 'opencode.json'),
    label: 'OpenCode',
    value: opencodeServers([join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')]),
  })],
  ['an opencode command array beside other servers', (dir, home) => ({
    file: configFiles(home).opencode,
    label: 'OpenCode',
    value: { mcp: { servers: { other: { type: 'remote', url: 'https://example.test/mcp' }, inbox: { type: 'local', command: ['/usr/bin/env', join(dir, 'bin', 'node'), join(dir, 'dist', 'mcp-server.js')] } } } },
  })],
  ['a value outside any launcher', (dir, home) => ({
    file: configFiles(home).settings, label: 'Claude Code settings', value: { statusLine: { type: 'script', path: join(dir, 'dist', 'watch-cli.js') } },
  })],
  ['a bare id in a shell string', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/bin/sh', args: ['-c', `exec AGENT_INBOX_RUNTIME=${dir.slice(dir.lastIndexOf('/') + 1)} node x.js`] } } },
  })],
  // paths it cannot place still count: a shell expands them where it runs
  ['a $HOME path in a shell string', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/bin/sh', args: ['-c', `exec $HOME/.agent-inbox/runtime/${dir.slice(dir.lastIndexOf('/') + 1)}/bin/node x.js`] } } },
  })],
  ['a relative path in a shell string', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/bin/sh', args: ['-c', `cd ~/.agent-inbox && exec runtime/${dir.slice(dir.lastIndexOf('/') + 1)}/bin/node x.js`] } } },
  })],
  ['a symlinked alias that does not name the runtime', (dir, home) => {
    mkdirSync(join(home, 'aliases'))
    symlinkSync(join(dir, 'bin', 'node'), join(home, 'aliases', 'inbox-node'))
    return { file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: join(home, 'aliases', 'inbox-node'), args: ['/opt/x/server.js'] } } } }
  }],
  ['a home-relative alias', (dir, home) => {
    mkdirSync(join(home, 'aliases'))
    symlinkSync(join(dir, 'dist'), join(home, 'aliases', 'inbox-dist'))
    return { file: configFiles(home).copilot, label: 'Copilot CLI', value: { mcpServers: { inbox: { command: 'node', args: ['~/aliases/inbox-dist/mcp-server.js'] } } } }
  }],
  // a path naming it that cannot be followed for another reason than absence still counts
  ['a path through a symlink loop', (dir, home) => {
    symlinkSync(join(home, 'loop'), join(home, 'loop'))
    const id = dir.slice(dir.lastIndexOf('/') + 1)
    return { file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: 'node', args: [join(home, 'loop', id, 'dist', 'mcp-server.js')] } } } }
  }],
  // a whole argument is one path, spaces and all
  ['a symlinked shortcut whose path has a space', (dir, home) => {
    const shortcut = join(home, 'Library', 'Application Support', 'agent-inbox')
    mkdirSync(shortcut, { recursive: true })
    symlinkSync(join(dir, 'bin', 'node'), join(shortcut, 'node'))
    symlinkSync(join(dir, 'dist', 'mcp-server.js'), join(shortcut, 'mcp-server.js'))
    return { file: configFiles(home).copilot, label: 'Copilot CLI', value: { mcpServers: { 'agent-inbox': { command: join(shortcut, 'node'), args: [join(shortcut, 'mcp-server.js')] } } } }
  }],
  ['an env value naming only the id', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: 'node', args: ['/opt/x/server.js'], env: { AGENT_INBOX_RUNTIME: basename(dir) } } } },
  })],
  // a runtime id is content-derived, so another root can hold the very same one
  ['another root\'s copy of the same id', (dir, home) => {
    const copy = join(home, 'other-root', basename(dir))
    cpSync(dir, copy, { recursive: true })
    return { file: configFiles(home).copilot, label: 'Copilot CLI', value: { mcpServers: { 'agent-inbox': launcher(copy) } } }
  }],
  // shell punctuation glued to the id: the text up to it still names its folder
  ['cd <R>&& in an sh -c string', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/bin/sh', args: ['-c', `cd ${dir}&&exec ./bin/node dist/mcp-server.js`] } } },
  })],
  ['a `printf %s <R>` substitution', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/bin/sh', args: ['-c', `exec \`printf %s ${dir}\`/bin/node dist/mcp-server.js`] } } },
  })],
  ['a (cd <R>) subshell', (dir, home) => ({
    file: configFiles(home).claude, label: 'Claude Code', value: { mcpServers: { inbox: { command: '/bin/sh', args: ['-c', `(cd ${dir})&&exec node dist/mcp-server.js`] } } },
  })],
  // the whole string is no path, so only the folder of the piece `<R>&&exec` decides
  ['cd <R>&& in a hook\'s one command string', (dir, home) => ({
    file: configFiles(home).settings, label: 'Claude Code settings', value: { hooks: { Stop: [{ hooks: [{ type: 'command', command: `/bin/sh -c 'cd ${dir}&&exec ./bin/node dist/hook-cli.js stop'` }] }] } },
  })],
  // the folder ending at the id is there, though the file is not
  ['a path into it to a file it does not have', (dir, home) => ({
    file: configFiles(home).settings, label: 'Claude Code settings', value: { statusLine: { type: 'command', command: join(dir, 'dist', 'status.js') } },
  })],
]

/**
 * Configs that name the runtime at `dir` without using it: absolute and `~/`
 * paths that are not there (the one exception to a named id), a config key,
 * and longer names that begin or end with the id.
 */
export function notUses(dir: string, home: string): Array<{ file: string; value: unknown }> {
  const id = basename(dir)
  return [
    { file: configFiles(home).copilot, value: { mcpServers: { gone: launcher(join(home, 'deleted-root', id)), home: { command: `~/deleted-root/${id}/bin/node` } } } },
    { file: configFiles(home).claude, value: { projects: { [dir]: { allowedTools: [] } }, notes: [`${dir}.tar.gz`, `${id}-backup`, `x${id}`] } },
    {
      file: configFiles(home).opencode,
      value: {
        mcp: {
          servers: {
            'agent-inbox': { type: 'local', command: [join(home, 'deleted-root', id, 'bin', 'node'), join(home, 'deleted-root', id, 'dist', 'mcp-server.js')] },
            // a variable in an environment value, a package name with a slash, and a command found on PATH are placed without trouble
            everything: { type: 'local', command: ['npx', '-y', '@modelcontextprotocol/server-everything'], environment: { API_KEY: '{env:API_KEY}', NOTES: '{file:~/notes.txt}' } },
            remote: { type: 'remote', url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer {env:TOKEN}' } },
          },
        },
      },
    },
  ]
}

// A config that exists but proves nothing could hide the one launcher that
// still uses a runtime, so nothing at all may be removed. Each returns the
// path a refusal names, and says what the refusal says about it.
export const UNREADABLE_CONFIGS: Array<[string, (home: string) => string, string]> = [
  ['is not valid JSON', (home) => {
    writeJson(configFiles(home).copilot, {})
    // an unquoted value: V8's message for this one quotes the text around it
    writeFileSync(configFiles(home).copilot, '{"mcpServers": {"x": {"env": {"TOKEN": s3cret-value}}}}')
    return configFiles(home).copilot
  }, 'is not valid JSON'],
  // opencode's own: JSONC parses, and a file that is not is named, never quoted
  ['is an opencode.json with an unquoted value', (home) => {
    mkdirSync(dirname(configFiles(home).opencode), { recursive: true })
    writeFileSync(configFiles(home).opencode, '{"mcp": {"servers": {"x": {"type": "local", "environment": {"TOKEN": s3cret-value}}}}}')
    return configFiles(home).opencode
  }, 'is not valid JSON'],
  ['is an opencode.jsonc with a comment that never ends', (home) => {
    mkdirSync(dirname(configFiles(home).opencodeJsonc), { recursive: true })
    writeFileSync(configFiles(home).opencodeJsonc, '{"mcp": {"servers": {}}, /* s3cret-value')
    return configFiles(home).opencodeJsonc
  }, 'is not valid JSON'],
  // opencode replaces {env:NAME} and {file:path} in a config's text: what a command made of one starts cannot be told (#706)
  ['has a launcher whose command uses an {env:} variable', (home) => {
    writeOpencode(home, { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['{env:INBOX_NODE}', '/opt/x/server.js'], environment: { TOKEN: 's3cret-value' } } } } })
    return configFiles(home).opencode
  }, 'starts its command through an {env:} or {file:} variable'],
  ['has a launcher whose command uses a {file:} variable', (home) => {
    writeOpencode(home, { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['/usr/bin/env', '{file:~/.config/inbox/entry.txt}'], environment: { TOKEN: 's3cret-value' } } } } })
    return configFiles(home).opencode
  }, 'starts its command through an {env:} or {file:} variable'],
  ['has a launcher whose cwd uses an {env:} variable', (home) => {
    writeOpencode(home, { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['/usr/bin/node', '/opt/x/server.js'], cwd: '{env:INBOX_HOME}', environment: { TOKEN: 's3cret-value' } } } } })
    return configFiles(home).opencode
  }, 'starts its command through an {env:} or {file:} variable'],
  ['has a launcher with relative argv and no cwd', (home) => {
    writeOpencode(home, { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['./run-node', './bridge.js'], environment: { TOKEN: 's3cret-value' } } } } })
    return configFiles(home).opencode
  }, 'starts its command by a relative path and has no absolute cwd'],
  ['has a launcher with relative argv and a relative cwd', (home) => {
    writeOpencode(home, { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['bin/node', 'dist/mcp-server.js'], cwd: '.', environment: { TOKEN: 's3cret-value' } } } } })
    return configFiles(home).opencode
  }, 'starts its command by a relative path and has no absolute cwd'],
  ['has a launcher with a relative executable and no cwd', (home) => {
    writeOpencode(home, { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['bin/node', '/opt/x/server.js'] } } } })
    return configFiles(home).opencode
  }, 'starts its command by a relative path and has no absolute cwd'],
  // a project folder opencode can open by id but this cannot list could hold the config that uses a runtime (#706)
  ...(process.getuid?.() === 0 ? [] : [[
    'has an opencode project folder that cannot be listed',
    (home: string) => {
      const folder = join(home, '.config', 'opencode', 'project')
      writeJson(join(folder, 'prj_abc123', 'opencode.json'), opencodeServers(['/opt/gone/bin/node', '/opt/gone/dist/mcp-server.js']))
      chmodSync(folder, 0o111)
      return folder
    },
    'is unreadable (EACCES)',
  ] as [string, (home: string) => string, string]]),
  ['has an opencode folder that is a file', (home) => {
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
    writeFileSync(join(home, '.config', 'opencode', '.opencode'), 'not a folder')
    return join(home, '.config', 'opencode', '.opencode')
  }, 'is not a folder'],
  ['has an opencode project folder that is a file', (home) => {
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
    writeFileSync(join(home, '.config', 'opencode', 'project'), 'not a folder')
    return join(home, '.config', 'opencode', 'project')
  }, 'is unreadable (ENOTDIR)'],
  ['has an opencode project folder that is a link to nothing', (home) => {
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
    symlinkSync(join(home, 'unmounted', 'project'), join(home, '.config', 'opencode', 'project'))
    return join(home, '.config', 'opencode', 'project')
  }, 'is a symlink to something that is not there'],
  ['is a directory', (home) => {
    mkdirSync(configFiles(home).settings, { recursive: true })
    return configFiles(home).settings
  }, 'is not a regular file'],
  ['is a symlink to nothing', (home) => {
    mkdirSync(join(home, '.claude'), { recursive: true })
    symlinkSync(join(home, 'dotfiles', 'settings.json'), configFiles(home).settings)
    return configFiles(home).settings
  }, 'is a symlink to something that is not there'],
  ['sits under a symlinked folder whose target is gone', (home) => {
    symlinkSync(join(home, 'unmounted', 'claude'), join(home, '.claude'))
    return join(home, '.claude')
  }, 'is a symlink to something that is not there'],
  // stat's own message names the path alone; the code keeps one format (#337)
  ['is a symlink loop', (home) => {
    mkdirSync(join(home, '.claude'), { recursive: true })
    symlinkSync(configFiles(home).settings, configFiles(home).settings)
    return configFiles(home).settings
  }, 'is unreadable (ELOOP)'],
  ['is larger than 64 MB', (home) => {
    writeJson(configFiles(home).desktopMac, {})
    truncateSync(configFiles(home).desktopMac, 64 * 1024 * 1024 + 1)
    return configFiles(home).desktopMac
  }, 'is larger than 64 MB'],
  ['names more than 4096 paths in its launchers', (home) => {
    const args = Array.from({ length: 4097 }, (_, i) => `/opt/tool-${i}`)
    writeJson(configFiles(home).claude, { mcpServers: { many: { command: 'node', args } } })
    return configFiles(home).claude
  }, 'names more than 4096 paths in its launchers'],
]

// ── mesh agents (#695) ──────────────────────────────────────────────────────
// meshctl writes each local or made agent's start profile to
// <mesh dir>/mesh/wrappers/<id>.json, whose `start` runs the runtime's own Node
// and packages/mesh, and the agents' shims to <mesh dir>/bin, beside the
// meshctl shim install-agents.sh writes. Each names the runtime that wrote it.

/** Where the default mesh dir keeps start profiles and shims, under `home`. */
export const meshPaths = (home: string) => ({
  wrappers: join(home, '.agent-inbox', 'mesh', 'wrappers'),
  bin: join(home, '.agent-inbox', 'bin'),
})

/** Writes `text` as meshctl writes a profile or shim: in a 0700 folder, at `mode`. */
export function writePrivate(path: string, text: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, text, { mode })
  chmodSync(path, mode)
}

const sq = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/** A made agent's start profile, as meshctl new writes it, run from the runtime at `dir`. */
export const madeProfile = (dir: string, id: string): string =>
  `${JSON.stringify({ made: true, port: 41234, start: [join(dir, 'bin', 'node'), join(dir, 'packages', 'mesh', 'dist', 'made-agent.js'), '--id', id] }, null, 2)}\n`

/** unslop's profile, as meshctl enable --unslop writes it and the person fills it in. */
export const unslopProfile = (dir: string): string => `${JSON.stringify({
  _about: 'The unslop agent\'s profile (agent-inbox #483).',
  skill: '/Users/someone/skills/unslop',
  server: 'box',
  model: 'chat-long',
  start: [join(dir, 'bin', 'node'), join(dir, 'packages', 'mesh', 'dist', 'wrap.js'), '--agent', 'openai-compatible', '--profile', 'unslop'],
}, null, 2)}\n`

/** An agent's shim, as meshctl enable writes it (src/meshctl.ts shimText). */
export const agentShim = (agent: string, dir: string, meshDir: string): string => `#!/bin/sh
# agent-inbox ${agent} shim (#483), written by meshctl enable --${agent}. Do not edit.
AGENT_INBOX_MESH_DIR=${sq(meshDir)}; export AGENT_INBOX_MESH_DIR
node=${sq(join(dir, 'bin', 'node'))}
meshctl=${sq(join(dir, 'dist', 'meshctl.js'))}
if [ ! -x "$node" ] || [ ! -f "$meshctl" ]; then
  echo 'agent-inbox ${agent}: this shim is stale: run meshctl enable --${agent} again' >&2
  exit 18
fi
exec "$node" "$meshctl" ${agent} "$@"
`

/** The meshctl shim, as install-agents.sh writes it for a Setup runtime. */
export const meshctlShim = (dir: string): string => `#!/bin/sh
# agent-inbox meshctl shim (#540), kind=runtime, written by install-agents.sh. Do not edit.
node=${sq(join(dir, 'bin', 'node'))}
meshctl=${sq(join(dir, 'dist', 'meshctl.js'))}
exec "$node" "$meshctl" "$@"
`

/** One mesh file that uses the runtime at `dir`, written under `home`, and the label Setup names it by. */
export type AgentUseShape = (dir: string, home: string) => string

// Each shape names one runtime, and every one keeps it.
export const AGENT_USE_SHAPES: Array<[string, AgentUseShape]> = [
  ['a made agent\'s start profile', (dir, home) => {
    writePrivate(join(meshPaths(home).wrappers, 'action-items.json'), madeProfile(dir, 'action-items'))
    return 'agent action-items'
  }],
  ['unslop\'s profile', (dir, home) => {
    writePrivate(join(meshPaths(home).wrappers, 'unslop.json'), unslopProfile(dir))
    return 'agent unslop'
  }],
  ['an agent\'s shim', (dir, home) => {
    writePrivate(join(meshPaths(home).bin, 'unslop-code'), agentShim('unslop-code', dir, join(home, '.agent-inbox')), 0o755)
    return 'agent unslop-code'
  }],
  ['the meshctl shim', (dir, home) => {
    writePrivate(join(meshPaths(home).bin, 'meshctl'), meshctlShim(dir), 0o755)
    return 'the meshctl command'
  }],
  // the person may have edited it by hand: a profile that is no JSON still names its runtime
  ['a profile that is not valid JSON', (dir, home) => {
    writePrivate(join(meshPaths(home).wrappers, 'notes.json'), `{"start": ["${join(dir, 'bin', 'node')}", `)
    return 'agent notes'
  }],
  ['a profile whose start reaches the runtime through a symlinked alias', (dir, home) => {
    mkdirSync(join(home, 'aliases'))
    symlinkSync(join(dir, 'bin', 'node'), join(home, 'aliases', 'inbox-node'))
    writePrivate(join(meshPaths(home).wrappers, 'digest.json'), JSON.stringify({ made: true, port: 41235, start: [join(home, 'aliases', 'inbox-node'), '/opt/x/made-agent.js'] }))
    return 'agent digest'
  }],
  ['a shim anyone may write', (dir, home) => {
    writePrivate(join(meshPaths(home).bin, 'request-post'), agentShim('request-post', dir, join(home, '.agent-inbox')), 0o777)
    return 'agent request-post'
  }],
]

/**
 * Mesh files that name the runtime at `dir` without anything starting from
 * them: a profile meshctl never reads (a backup, a symlink, a name no agent
 * has), a file in bin that is no shim, and a profile naming a runtime that is
 * not there.
 */
export function agentNotUses(dir: string, home: string): void {
  const { wrappers, bin } = meshPaths(home)
  writePrivate(join(wrappers, 'unslop.json.bak-20261204T101010'), unslopProfile(dir))
  writePrivate(join(wrappers, 'unslop-code.json.tmp-123'), unslopProfile(dir))
  writePrivate(join(home, 'elsewhere', 'digest.json'), madeProfile(dir, 'digest'))
  symlinkSync(join(home, 'elsewhere', 'digest.json'), join(wrappers, 'digest.json'))
  writePrivate(join(wrappers, 'Not An Id.json'), madeProfile(dir, 'x'))
  mkdirSync(join(wrappers, 'folder.json'))
  writePrivate(join(wrappers, 'gone.json'), madeProfile(join(home, 'deleted-root', basename(dir)), 'gone'))
  writePrivate(join(bin, 'notes'), `#!/bin/sh\nexec ${join(dir, 'bin', 'node')} "$@"\n`, 0o755)
  writePrivate(join(home, 'elsewhere', 'meshctl'), meshctlShim(dir), 0o755)
  symlinkSync(join(home, 'elsewhere', 'meshctl'), join(bin, 'meshctl'))
}

// A start profile or shim that is there but cannot be read could hide the one
// agent that still uses a runtime, so nothing at all may be removed. Each
// returns the path a refusal names, and says what the refusal says about it.
export const UNREADABLE_AGENT_FILES: Array<[string, (home: string) => string, string]> = [
  ['a profile that cannot be read', (home) => {
    const file = join(meshPaths(home).wrappers, 'unslop.json')
    writePrivate(file, '{"apiKey": "s3cret"}', 0o000)
    return file
  }, 'is unreadable (EACCES)'],
  ['a profile larger than 64 KiB', (home) => {
    const file = join(meshPaths(home).wrappers, 'unslop.json')
    writePrivate(file, '{"apiKey": "s3cret"}')
    truncateSync(file, 64 * 1024 + 1)
    return file
  }, 'is larger than 64 KiB'],
  ['a profile folder that cannot be listed', (home) => {
    const folder = meshPaths(home).wrappers
    writePrivate(join(folder, 'unslop.json'), '{"apiKey": "s3cret"}')
    chmodSync(folder, 0o000)
    return folder
  }, 'is unreadable (EACCES)'],
  ['a file in the shim folder that cannot be read', (home) => {
    const file = join(meshPaths(home).bin, 'unslop')
    writePrivate(file, '#!/bin/sh\n# s3cret\n', 0o000)
    return file
  }, 'is unreadable (EACCES)'],
]

/** Puts back what UNREADABLE_AGENT_FILES took away, so the scratch folder can be removed. */
export function readableAgain(home: string): void {
  const { wrappers, bin } = meshPaths(home)
  for (const path of [wrappers, join(wrappers, 'unslop.json'), join(bin, 'unslop')]) {
    try {
      chmodSync(path, 0o700)
    } catch {
      // not there in this case
    }
  }
}

// ── driver pins (#412) ──────────────────────────────────────────────────────
// A running agent-inbox-driver pins the runtime it runs from in
// <runtime root>/.pins/<runtime id>/<launch id>. These cases are shared by the
// script's tests (runtime-pins.test.ts) and the viewer's agreement test.

export const PIN_LAUNCH = '11111111-2222-4333-8444-555555555555'

/** `pid`'s start identity, exactly as a driver records it (scripts/runtime-pins.mjs processIdentity). */
export function startOf(pid: number): string {
  const started = processIdentity(pid)
  if (!started) throw new Error(`the start identity of ${pid} cannot be read`)
  return started
}

/** A pid that is no longer running. */
export function goneProcess(): number {
  return spawnSync(process.execPath, ['-e', '']).pid!
}

/** Writes a pin file, as a driver does, and returns its path. */
export function writePinFile(runtimeRoot: string, runtimeId: string, pin: { pid: number; startedAt: string; launchId?: string }, raw?: string): string {
  const launchId = pin.launchId ?? PIN_LAUNCH
  const dir = join(runtimeRoot, '.pins', runtimeId)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, launchId)
  writeFileSync(path, raw ?? JSON.stringify({ v: 1, launchId, pid: pin.pid, startedAt: pin.startedAt }))
  return path
}

const livePin = () => ({ pid: process.pid, startedAt: startOf(process.pid) })

/** Pins and look-alikes, and whether each keeps the runtime `runtimeId` (this process stands in for the driver). */
export const PIN_CASES: Array<[string, (runtimeRoot: string, runtimeId: string) => void, boolean]> = [
  ['a running driver\'s pin', (root, id) => { writePinFile(root, id, livePin()) }, true],
  ['a pin whose driver has exited', (root, id) => { writePinFile(root, id, { pid: goneProcess(), startedAt: 'Thu Jan 1 00:00:00 1970' }) }, false],
  ['a running driver\'s pin on another runtime', (root) => { writePinFile(root, 'another-runtime', livePin()) }, false],
  ['a pin whose name is no launch id', (root, id) => { writePinFile(root, id, { ...livePin(), launchId: 'not-a-launch' }) }, false],
  ['a pin naming another launch than its own', (root, id) => {
    writePinFile(root, id, livePin(), JSON.stringify({ v: 1, launchId: '99999999-2222-4333-8444-555555555555', ...livePin() }))
  }, false],
  ['a pin that is not JSON', (root, id) => { writePinFile(root, id, livePin(), '{"v":1,') }, false],
  ['a pin whose start identity is too long to be one', (root, id) => { writePinFile(root, id, { pid: process.pid, startedAt: 'x'.repeat(129) }) }, false],
  ['a symlink to a running driver\'s pin', (root, id) => {
    const real = writePinFile(join(root, '..', 'elsewhere'), id, livePin())
    mkdirSync(join(root, '.pins', id), { recursive: true })
    symlinkSync(real, join(root, '.pins', id, PIN_LAUNCH))
  }, false],
  ['a symlinked pin folder', (root, id) => {
    writePinFile(join(root, '..', 'elsewhere'), id, livePin())
    mkdirSync(join(root, '.pins'), { recursive: true })
    symlinkSync(join(root, '..', 'elsewhere', '.pins', id), join(root, '.pins', id))
  }, false],
  ['a symlinked .pins', (root, id) => {
    writePinFile(join(root, '..', 'elsewhere'), id, livePin())
    symlinkSync(join(root, '..', 'elsewhere', '.pins'), join(root, '.pins'))
  }, false],
]
