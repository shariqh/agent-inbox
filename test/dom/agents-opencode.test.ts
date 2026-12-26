// @vitest-environment jsdom
// test/dom/agents-opencode.test.ts
//
// Issue #708, through the real viewer over a real DB and real host config files in a scratch home:
// the Setup panel's agents block shows OpenCode as a host like Claude Code and Copilot. It says plainly
// when OpenCode is not installed, names the Setup runtime it is registered to (opencode.json or a
// commented opencode.jsonc), offers the ONE action that moves it ("Update agents" / "Match agents"),
// which runs the existing bridge's fixed `opencode` target and nothing else, and never says a running
// OpenCode session needs a restart, since OpenCode applies a changed registration itself.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { installRuntimeVersion, registerHost, releaseRuntime } from '../release-runtime.js'
import type { ReleaseRuntime } from '../release-runtime.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'
import type { BootOptions } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  delete (window as unknown as Record<string, unknown>).agentInboxSetup
})

type InstallResult = { ok: boolean; exitCode: number | null; target: string; timedOut: boolean; cancelled?: boolean; output: string }
type Install = (...args: unknown[]) => Promise<InstallResult>

function bridge(install: Install, available = true): void {
  Object.defineProperty(window, 'agentInboxSetup', {
    configurable: true,
    value: { available: async () => available, install },
  })
}

async function boot(release: ReleaseRuntime, opts: Pick<BootOptions, 'interceptFetch'> = {}): Promise<void> {
  db = freshDb()
  await bootApp(db, { viewer: { ...release.viewer, stamp: async () => null as never }, ...opts })
  await settle()
}

const folder = (r: ReleaseRuntime): string => join(r.home, '.config', 'opencode')
const lineOf = (host: string): string => {
  const li = document.querySelector(`.agents-hosts li[data-host="${host}"]`)
  // a drawn tick counts as the ✓ it replaced
  return li ? (li.textContent ?? '') + (li.querySelector('.agents-mark .ok-tick') ? '✓' : '') : ''
}
const hostOrder = (): string[] => [...document.querySelectorAll('.agents-hosts li')].map((li) => li.getAttribute('data-host') ?? '')
const updateButton = (): HTMLButtonElement | null => document.querySelector('.agents-update-btn')
const setupButton = (): HTMLButtonElement | null => document.querySelector('.agents-setup-btn')
const agentsText = (): string => document.querySelector('.agents-status')?.textContent ?? ''
const restart = (): HTMLElement => document.querySelector('.agents-restart') as HTMLElement
const ok = (target: string): InstallResult => ({ ok: true, exitCode: 0, target, timedOut: false, output: `${target}: registered agent-inbox MCP` })

describe('Setup shows OpenCode\'s registration (#708)', () => {
  it('says plainly that OpenCode is not installed, and offers nothing for it', async () => {
    const release = releaseRuntime('2.0.0')
    const install = vi.fn<Install>(async (t) => ok(String(t)))
    bridge(install)

    await boot(release)

    expect(lineOf('opencode')).toBe('OpenCode not installed')
    expect(hostOrder()).toEqual(['claude', 'copilot', 'opencode', 'hooks', 'cli'])
    expect(updateButton()).toBeNull()

    // and the one-click set up never starts a step that could only refuse
    click(setupButton())
    await settle()
    expect(install.mock.calls).toEqual([['claude'], ['copilot']])
  })

  it('says not set up once OpenCode has a folder but no registration, and sets it up as the third step', async () => {
    const release = releaseRuntime('2.0.0')
    mkdirSync(folder(release), { recursive: true })
    const install = vi.fn<Install>(async (t) => ok(String(t)))
    bridge(install)

    await boot(release)
    expect(lineOf('opencode')).toBe('OpenCode not set up')
    expect(setupButton()?.textContent).toBe('Set up agents')

    click(setupButton())
    await settle()

    expect(install.mock.calls).toEqual([['claude'], ['copilot'], ['opencode']])
    expect(document.querySelector('.agents-result')?.textContent)
      .toBe('Claude Code: claude: registered agent-inbox MCP\n\nCopilot: copilot: registered agent-inbox MCP\n\nOpenCode: opencode: registered agent-inbox MCP')
    expect(restart().textContent).toBe('New sessions load it; running ones keep their build until you restart them. OpenCode applies it in running sessions on its own, so none needs a restart.')
  })

  it('marks a registration on this app\'s runtime as set up, in opencode.json', async () => {
    const release = releaseRuntime('2.0.0')
    release.register('opencode', release.install())

    await boot(release)

    expect(lineOf('opencode')).toBe('OpenCode ✓')
  })

  it('reads a commented opencode.jsonc the same way', async () => {
    const release = releaseRuntime('2.0.0')
    const current = release.install()
    mkdirSync(folder(release), { recursive: true })
    writeFileSync(join(folder(release), 'opencode.jsonc'), `// kept by hand
{
  /* the one server this machine runs */
  "mcp": { "servers": { "agent-inbox": { "type": "local", "command": ${JSON.stringify([join(current, 'bin', 'node'), join(current, 'dist', 'mcp-server.js')])}, }, }, },
}
`)

    await boot(release)

    expect(lineOf('opencode')).toBe('OpenCode ✓')
  })

  it('with OpenCode on another runtime version, offers Update agents for it alone and runs only its fixed target', async () => {
    const release = releaseRuntime('2.0.0')
    const current = release.install()
    release.register('claude', current)
    release.register('copilot', current)
    release.register('opencode', release.installVersion('1.2.8'))
    const install = vi.fn<Install>(async (t) => {
      release.register('opencode', current)
      return ok(String(t))
    })
    bridge(install)

    await boot(release)

    expect(lineOf('opencode')).toBe('OpenCode v1.2.8, older than this app')
    expect(document.querySelector('.agents-hosts li[data-host="opencode"]')?.classList.contains('outdated')).toBe(true)
    expect(updateButton()?.textContent).toBe('Update agents')
    expect(agentsText()).toContain('Update agents moves OpenCode to the v2.0.0 runtime. OpenCode applies the change in running sessions on its own, so none needs a restart.')
    expect(agentsText()).not.toContain('Running sessions keep their build')

    click(updateButton())
    await settle()

    expect(install.mock.calls).toEqual([['opencode']])
    expect(document.querySelector('.agents-result')?.textContent).toBe('opencode: registered agent-inbox MCP')
    expect(lineOf('opencode')).toBe('OpenCode ✓')
    expect(updateButton()).toBeNull()
    // no "keep their build" lead and no resume command for a host that applies the change itself
    expect(restart().hidden).toBe(false)
    expect(restart().textContent).toBe('OpenCode: it applies the change in running sessions on its own, so none needs a restart.')
  })

  it('moves OpenCode after Claude Code in one action, and still advises the restart for Claude Code', async () => {
    const release = releaseRuntime('2.0.0')
    const old = release.installVersion('1.2.8')
    const current = release.install()
    release.register('claude', old)
    release.register('copilot', current)
    release.register('opencode', old)
    const install = vi.fn<Install>(async (t) => {
      release.register(t === 'claude' ? 'claude' : 'opencode', current)
      return ok(String(t))
    })
    bridge(install)

    await boot(release)
    expect(agentsText()).toContain('Update agents moves Claude Code and OpenCode to the v2.0.0 runtime. Running sessions keep their build until you restart them. OpenCode applies the change in running sessions on its own, so none needs a restart.')
    click(updateButton())
    await settle()

    expect(install.mock.calls).toEqual([['claude'], ['opencode']])
    expect(restart().textContent).toContain('Running sessions keep the build they started with until you restart them.')
    expect(restart().textContent).toContain('Claude Code: no running sessions.')
    expect(restart().textContent).toContain('OpenCode: it applies the change in running sessions on its own')
  })

  it('matches OpenCode back when it runs a newer runtime than this app', async () => {
    const release = releaseRuntime('2.0.0')
    release.register('opencode', release.installVersion('2.1.0'))
    const install = vi.fn<Install>(async (t) => ok(String(t)))
    bridge(install)

    await boot(release)

    expect(lineOf('opencode')).toBe('OpenCode v2.1.0, newer than this app')
    expect(updateButton()?.textContent).toBe('Match agents to v2.0.0')
    click(updateButton())
    await settle()
    expect(install.mock.calls).toEqual([['opencode']])
  })

  // #708 review: Set up again never submits `opencode` for a registration Setup leaves alone
  it.each([
    ['a runtime of another product, which the installer must not replace either', (r: ReleaseRuntime) => r.register('opencode', installRuntimeVersion(r.runtimeRoot, '1.2.8', { product: 'other-tool' })), 'OpenCode can’t be checked'],
    ['a custom command', (r: ReleaseRuntime) => registerHost(r.home, 'opencode', process.execPath, join(r.home, 'elsewhere.js')), 'OpenCode custom command'],
  ])('Set up again leaves OpenCode out for %s', async (_label, arrange, line) => {
    const release = releaseRuntime('2.0.0')
    const current = release.install()
    release.register('claude', current)
    release.register('copilot', current)
    writeFileSync(join(release.home, 'elsewhere.js'), '')
    arrange(release)
    const install = vi.fn<Install>(async (t) => ok(String(t)))
    bridge(install)

    await boot(release)
    expect(lineOf('opencode')).toBe(line)
    click(setupButton())
    await settle()

    expect(install.mock.calls).toEqual([['claude'], ['copilot']])
  })

  it('in a browser tab, says where to update OpenCode', async () => {
    const release = releaseRuntime('2.0.0')
    release.register('opencode', release.installVersion('1.2.8'))
    bridge(vi.fn<Install>(async (t) => ok(String(t))), false)

    await boot(release)

    expect(updateButton()).toBeNull()
    expect(agentsText()).toContain('Update OpenCode to v2.0.0 in the Agent Inbox app.')
  })

  it('reports the bridge as a source checkout and never moves it', async () => {
    const release = releaseRuntime('2.0.0')
    const root = join(release.home, 'src', 'agent-inbox')
    mkdirSync(join(root, 'dist'), { recursive: true })
    writeFileSync(join(root, 'package.json'), '{"name":"agent-inbox"}')
    writeFileSync(join(root, 'dist', 'mcp-server.js'), '')
    registerHost(release.home, 'opencode', process.execPath, join(root, 'dist', 'mcp-server.js'))
    const install = vi.fn<Install>(async (t) => ok(String(t)))
    bridge(install)

    await boot(release)

    expect(lineOf('opencode')).toBe('OpenCode source checkout')
    expect(updateButton()).toBeNull()
    expect(agentsText()).toContain('Setup leaves a source checkout alone')
    expect(install).not.toHaveBeenCalled()
  })

  // the words are the viewer's closed set: nothing from the file is ever shown
  const ENTRY = { mcp: { servers: { 'agent-inbox': { type: 'local', command: ['/n/node', '/e/mcp-server.js'] } } } }
  it.each([
    ['a config that is not valid JSON', (d: string) => writeFileSync(join(d, 'opencode.json'), '{"mcp": {"servers": {"x": {"environment": {"API_KEY": sk-TEST-LEAK-1234567890}}}}}'),
      'OpenCode can’t be checked: its config file is not valid JSON'],
    ['agent-inbox in both files', (d: string) => {
      writeFileSync(join(d, 'opencode.json'), JSON.stringify(ENTRY))
      writeFileSync(join(d, 'opencode.jsonc'), JSON.stringify(ENTRY))
    }, 'OpenCode can’t be checked: agent-inbox is in both opencode.json and opencode.jsonc'],
    ['the older mcp.<name> layout', (d: string) => writeFileSync(join(d, 'opencode.json'), JSON.stringify({ mcp: { 'agent-inbox': ENTRY.mcp.servers['agent-inbox'] } })),
      'OpenCode can’t be checked: agent-inbox is in the older mcp.<name> layout'],
  ])('says in fixed words why it cannot check %s, and leaves it unchanged', async (_label, arrange, expected) => {
    const release = releaseRuntime('2.0.0')
    mkdirSync(folder(release), { recursive: true })
    arrange(folder(release))
    const install = vi.fn<Install>(async (t) => ok(String(t)))
    bridge(install)

    await boot(release)

    expect(lineOf('opencode')).toBe(expected)
    expect(updateButton()).toBeNull()
    expect(document.body.textContent).not.toContain('sk-TEST')
    expect(install).not.toHaveBeenCalled()
  })

  it('shows a reason it does not know as a plain "can’t be checked", never as the viewer sent it', async () => {
    const release = releaseRuntime('2.0.0')

    // a reason from another build, or one carrying text it must not: nothing of it reaches the panel
    await boot(release, {
      interceptFetch: async (input, _init, next) => {
        const response = await next()
        if (String(input) !== '/api/setup') return response
        const body = await response.json() as { agents: { opencode: unknown } }
        body.agents.opencode = { kind: 'unknown', reason: '/Users/me/.config/opencode/opencode.json has sk-TEST-LEAK' }
        return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
      },
    })

    expect(lineOf('opencode')).toBe('OpenCode can’t be checked')
    expect(document.body.textContent).not.toContain('sk-TEST')
  })
})
