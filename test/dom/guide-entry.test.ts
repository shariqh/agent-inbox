// @vitest-environment jsdom
// test/dom/guide-entry.test.ts — messages that used to name a repo file or a variable now end in a
// link to the guide page that says what to do, the Agent cards tab has its own ?, and an empty Home
// on This Mac's own window offers its first step.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import type Database from 'better-sqlite3'
import { GUIDE_PAGES } from '../../public/guide-pages.js'
import { createViewer } from '../../src/viewer.js'
import { insertItem, upsertActivity } from '../../src/store.js'
import { releaseRuntime } from '../release-runtime.js'
import type { ReleaseRuntime } from '../release-runtime.js'
import { scratchDir } from '../scratch.js'
import { bootApp, buttonLabelled, click, freshDb, pollTick, settle, useDomTest } from './harness.js'
import type { BootOptions } from './harness.js'
import { agent, fakeMesh } from './agent-cards-fake.js'
import { ALL_OFFERED, checked, fakeBridge, server } from './agent-setup-fake.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  for (const name of ['agentInboxMesh', 'agentInboxDesk', 'agentInboxSetup', 'agentInboxRemoteEntry']) Reflect.deleteProperty(window, name)
})

const TITLES = new Map(GUIDE_PAGES.map((page) => [page.id, page.title]))
const sheet = () => document.getElementById('guideSheet') as HTMLElement
const sheetTitle = () => document.getElementById('guideSheetTitle')!.textContent
const linkTo = (page: string, scope: ParentNode = document) => scope.querySelector<HTMLButtonElement>(`button.guide-link[data-guide="${page}"]`)

/** Presses a link and expects the page it names to open in the sheet, then closes the sheet again. */
function opens(link: HTMLButtonElement | null, page: string): void {
  expect(link, `a link to ${page}`).not.toBeNull()
  click(link)
  expect(sheet().hidden).toBe(false)
  expect(sheetTitle()).toBe(TITLES.get(page))
  click(document.querySelector('.guide-close'))
  expect(sheet().hidden).toBe(true)
}

async function openSettings(group: string): Promise<void> {
  click(document.getElementById('gear'))
  await settle()
  click([...document.querySelectorAll<HTMLButtonElement>('#setup .settings-nav [role="tab"]')].find((tab) => tab.textContent === group))
}

describe('no message names a repo file or a variable', () => {
  const FILE = /docs\/[\w-]+\.md/
  const VARIABLE = /[A-Z]{2,}_[A-Z0-9_]+/
  // a sentence, not a key: only strings with a space are read. Each entry here is a string a person never reads.
  const ALLOWED = new Set<string>([' is not one of PROJECT_HUES']) // a thrown developer error, never drawn

  it('holds across public/*.js', () => {
    const dir = resolve(__dirname, '../../public')
    const found: string[] = []
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.js'))) {
      const source = ts.createSourceFile(name, readFileSync(join(dir, name), 'utf8'), ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS)
      const visit = (node: ts.Node): void => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
          const text = node.text
          if (text.includes(' ') && (FILE.test(text) || VARIABLE.test(text)) && !ALLOWED.has(text)) found.push(`${name}: ${text.slice(0, 90)}`)
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    expect(found).toEqual([])
  })
})

describe('the Agents group', () => {
  const setupBridge = () => Object.defineProperty(window, 'agentInboxSetup', {
    configurable: true,
    value: { available: async () => true, install: vi.fn(async (target: unknown) => ({ ok: true, exitCode: 0, target: String(target), timedOut: false, output: '' })) },
  })
  async function boot(release: ReleaseRuntime, opts: Pick<BootOptions, 'interceptFetch'> = {}): Promise<void> {
    db = freshDb()
    setupBridge()
    await bootApp(db, { viewer: { ...release.viewer, stamp: async () => null as never }, ...opts })
    await settle()
    await openSettings('Agents')
  }

  it('has no Set up by hand link', async () => {
    await boot(releaseRuntime('2.0.0'))
    expect(document.querySelector('#settings-group-agents')!.textContent).not.toContain('Set up by hand')
    expect(document.querySelectorAll('#settings-group-agents a')).toHaveLength(0)
  })

  it('hooks Setup cannot move: a plain sentence, then a link to the Agents page', async () => {
    const release = releaseRuntime('2.0.0', { hostPayload: false })
    release.registerHooks(release.installVersion('1.2.4'))
    await boot(release)
    const hint = [...document.querySelectorAll('.agents-status .setup-hint')].find((p) => p.textContent?.startsWith('Setup can\'t move these hooks.'))!
    expect(hint.textContent).toBe('Setup can\'t move these hooks. Guide')
    opens(linkTo('agents', hint), 'agents')
  })

  it('OpenCode\'s folder setting: no variable names, then a link to the Agents page', async () => {
    const release = releaseRuntime('2.0.0')
    await boot(release, {
      interceptFetch: async (input, _init, next) => {
        const response = await next()
        if (String(input) !== '/api/setup') return response
        const body = await response.json() as { agents: { opencode: unknown } }
        body.agents.opencode = { kind: 'unknown', reason: 'folder' }
        return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
      },
    })
    const line = document.querySelector<HTMLElement>('.agents-hosts li[data-host="opencode"]')!
    expect(line.textContent).toBe('OpenCode can’t be checked: its config folder setting is not a full path Guide')
    opens(linkTo('agents', line), 'agents')
  })

  it('old runtimes this build cannot remove: a plain sentence, then a link to the Agents page', async () => {
    const release = releaseRuntime('2.0.0', { pruneScript: false })
    release.installVersion('1.2.2')
    await boot(release)
    const note = document.querySelector<HTMLElement>('.runtimes-status')!
    expect(note.textContent).toContain('Only the released app removes old runtimes. Guide')
    opens(linkTo('agents', note), 'agents')
  })
})

describe('the Macs group', () => {
  it('sharing on the Inbox\'s own port: a plain sentence, then a link to the Macs page', async () => {
    const view = {
      available: true, enabled: false, host: null, port: 4320, devices: [], guests: [], unreadableDevices: 0, problem: null, flag: false, digest: '1'.repeat(64),
      wanted: false, stopped: null, resume: null, needsOwner: null, stateSaved: true, serve: null, removalHint: null,
      command: 'tailscale serve --bg 4320', loginItem: { available: true, openAtLogin: false, needsApproval: false }, listening: false,
      listenError: null, changes: null, inboxUnreachable: false,
      refusal: { reason: 'port_clash', step: 'file', devices: null, at: Date.now() },
    }
    Object.defineProperty(window, 'agentInboxRemoteEntry', {
      configurable: true,
      value: new Proxy({ get: vi.fn(async () => structuredClone(view)), onChange: vi.fn(() => true) }, { get: (target, key) => (key in target ? target[key as keyof typeof target] : vi.fn(async () => ({ ok: true }))) }),
    })
    db = freshDb()
    await bootApp(db)
    await settle()
    await openSettings('Macs')
    const message = document.querySelector<HTMLElement>('#remote-settings .remote-refusal p')!
    expect(message.textContent).toBe('Switching on didn’t work: sharing would have used the Inbox’s own port. Sharing can’t use the same port as the Inbox itself. Guide')
    opens(linkTo('macs', message), 'macs')
  })
})

describe('the Agent cards tab', () => {
  const BLURB: Record<string, string> = Object.fromEntries(ALL_OFFERED.map((offer) => [offer['name'], offer['blurb']])) as Record<string, string>
  async function boot(agents: Record<string, unknown>[], bridge: Parameters<typeof fakeBridge>[0] | null = null) {
    db = freshDb()
    const mesh = fakeMesh(agents)
    if (!agents.length) mesh.s.version = undefined
    mesh.s.body = agents.length ? { on: true, agents, others: 0, available: ALL_OFFERED } : { on: false, agents: [], available: ALL_OFFERED }
    const fake = bridge === null ? null : fakeBridge(bridge)
    await bootApp(db, { viewer: { mesh: mesh.mesh } })
    await settle()
    click(document.querySelector('.tab[data-tab="cards"]'))
    await settle()
    await pollTick()
    return fake
  }
  const question = () => document.getElementById('cardsGuide') as HTMLButtonElement
  const offer = (name: string) => document.querySelector<HTMLElement>(`.ms-market li[data-offer="${name}"]`)!
  const row = (name: string) => document.querySelector<HTMLElement>(`.ms-servers li[data-server="${name}"]`)!

  it('has a ? that opens agent-cards, and none on Home', async () => {
    await boot([agent('unslop', { blurb: BLURB['unslop'] })])
    expect(question().hidden).toBe(false)
    expect(question().getAttribute('aria-label')).toBe('Guide: Agent cards')
    opens(question(), 'agent-cards')
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    expect(question().hidden).toBe(true)
  })

  it('on an unslop-code agent\'s page the ? opens unslop-code, and back on the tab it opens agent-cards again', async () => {
    await boot([agent('unslop-code', { blurb: BLURB['unslop-code'] })])
    click([...document.querySelectorAll<HTMLElement>('#cards .ma-card')].find((el) => el.querySelector('.ma-name')?.textContent === 'unslop-code'))
    await settle()
    await pollTick()
    expect(document.getElementById('pageTitle')!.textContent).toBe('unslop-code')
    expect(question().dataset['guide']).toBe('unslop-code')
    opens(question(), 'unslop-code')
    click(document.querySelector('#agentPage .map-back'))
    await settle()
    expect(question().dataset['guide']).toBe('agent-cards')
  })

  it('unslop\'s terminal line: a plain sentence, then a link to the unslop page', async () => {
    await boot([], {})
    const line = offer('unslop').querySelector<HTMLElement>('.ms-terminal')!
    expect(line.textContent).toBe('Set up in a terminal for now. Guide')
    opens(linkTo('unslop', line), 'unslop')
  })

  it('a key the app cannot read says so in plain words, then links to agent-cards', async () => {
    const bridge = await boot([], { servers: [server('by-command', { key: 'command' }), server('by-variable', { key: 'env' })] })
    bridge!.s.answers['check-server'] = () => checked('key')
    const WORDS: Record<string, string> = {
      'by-command': 'The command gave no key. The app runs it without your terminal’s settings. Guide',
      'by-variable': 'The app cannot see your terminal’s variables, so it cannot read this key. Guide',
    }
    for (const [name, words] of Object.entries(WORDS)) {
      click(buttonLabelled('Check', row(name)))
      await settle()
      const note = row(name).querySelector<HTMLElement>('.ms-row-note')!
      expect(note.textContent).toBe(words)
      opens(linkTo('agent-cards', note), 'agent-cards')
    }
  })
})

describe('an empty Home', () => {
  const connect = () => linkTo('get-started', document.querySelector('.ah-empty')!)
  const setUp = () => buttonLabelled('Set up agents', document.querySelector('.ah-empty')!)
  const offered = () => !document.querySelector<HTMLElement>('.ah-empty-first')!.hidden

  it('offers Connect your agents and Set up agents on This Mac\'s own window', async () => {
    db = freshDb()
    await bootApp(db)
    await pollTick()
    await settle()
    expect(document.querySelector<HTMLElement>('.ah-empty')!.hidden).toBe(false)
    expect(offered()).toBe(true)
    expect(connect()!.textContent).toBe('Connect your agents')
    opens(connect(), 'get-started')
    expect(setUp()!.classList.contains('secondary-btn')).toBe(true)
    click(setUp())
    await settle()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    expect(document.querySelector('#setup .settings-heading')!.textContent).toBe('Agents')
  })

  it('offers neither once a session shows', async () => {
    db = freshDb()
    upsertActivity(db, { session: 'garden-1', project: 'garden', stream: 'main', agent: 'claude', doing: 'Watering', idle: false })
    await bootApp(db)
    await pollTick()
    await settle()
    expect(document.querySelector<HTMLElement>('.ah-empty')!.hidden).toBe(true)
  })

  it('offers neither on a guest\'s page', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', agent: 'claude-code', stream: '', kind: 'question', title: 'Which bed first?' })
    const home = scratchDir('guide-entry-guest-home-')
    const viewer = createViewer(db, { agentHome: home, scope: ['garden'], guestOf: () => ({ login: 'friend@example.com', name: null, projects: ['garden'], agents: [] }) })
    await bootApp(db, { interceptFetch: async (input, init) => await viewer.request(String(input), init) })
    await pollTick()
    await settle()
    expect(document.querySelector('.ah-empty-text')!.textContent).toContain('No sessions in the projects shared with you.')
    expect(offered()).toBe(false)
  })

  it('offers neither on another Mac\'s page', async () => {
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: { available: async () => ({ open: false }), connection: async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '2.22.0' }), onConnection: () => () => {} },
    })
    db = freshDb()
    await bootApp(db)
    await pollTick()
    await settle()
    expect(offered()).toBe(false)
  })
})
