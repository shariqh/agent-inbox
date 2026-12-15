// @vitest-environment jsdom
// test/dom/settings-group-words.test.ts — the rows and the exact words of each Settings group in the
// states the approved drawings show (slice 1 of the Settings redesign): a row is a label and a
// control, a hint only where the design has one. Groups whose words come from the desktop bridges
// are drawn from stand-in bridges into a bare host; the rest boot the real app.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { releaseRuntime } from '../release-runtime.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  for (const name of [
    'agentInboxUpdates', 'agentInboxSetup', 'agentInboxLaunch', 'agentInboxLinks', 'agentInboxLinkSettings',
    'agentInboxRemoteEntry', 'agentInboxConnect', 'agentInboxDesk',
  ]) Reflect.deleteProperty(window, name)
  document.body.replaceChildren()
})

/** The words a person sees: no hidden element, the chosen option of a select, a closed disclosure's summary only. */
function visibleText(root: Element): string {
  const out: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out.push(node.textContent ?? '')
      return
    }
    if (!(node instanceof Element) || (node as HTMLElement).hidden) return
    if (node.tagName === 'SELECT') {
      out.push(` ${(node as HTMLSelectElement).selectedOptions[0]?.textContent ?? ''} `)
      return
    }
    if (node.tagName === 'DETAILS' && !(node as HTMLDetailsElement).open) {
      const summary = node.querySelector(':scope > summary')
      if (summary) walk(summary)
      return
    }
    out.push(' ')
    for (const child of node.childNodes) walk(child)
    out.push(' ')
  }
  // the group itself may be one not shown now: its own words are still read
  for (const child of root.childNodes) walk(child)
  return out.join('').replace(/\s+/g, ' ').trim()
}
const words = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
const pane = (id: string) => document.getElementById(`settings-group-${id}`)!

/** A switch as the drawings show it: the app's checkbox, on the right of its row. */
function expectSwitch(label: string, scope: ParentNode = document) {
  const row = [...scope.querySelectorAll('.settings-row')].find((r) => r.querySelector('.settings-row-label')?.textContent === label)
  expect(row, label).toBeDefined()
  const input = row!.querySelector('input[type="checkbox"]')
  expect(input, label).not.toBeNull()
  expect(row!.lastElementChild, label).toBe(input)
  return input as HTMLInputElement
}

function updatesBridge(status = 'current') {
  Object.defineProperty(window, 'agentInboxUpdates', {
    configurable: true,
    value: {
      available: true,
      getState: vi.fn(async () => ({ status, currentVersion: '3.3.1', automaticChecks: true, checkedAt: '2026-07-20T09:00:00.000Z' })),
      check: vi.fn(async () => {}),
      setAutomatic: vi.fn(async () => {}),
      openRelease: vi.fn(async () => {}),
      onState: () => () => {},
    },
  })
}

describe('General, Inbox and Updates', () => {
  it('say the drawn words, with segmented Appearance and Motion and the switches on the right', async () => {
    updatesBridge()
    db = freshDb()
    insertItem(db, { project: 'garden', agent: 'claude', stream: 'main', kind: 'question', title: 'Water it?', detail: 'One ask.' })
    localStorage.setItem('agent-inbox-copy-on-select', 'true')
    await bootApp(db)
    click(document.getElementById('gear'))
    await settle()

    expect(visibleText(pane('general'))).toBe('Appearance Light Dark System Motion Full Calm Copy text when I select it Count tokens in chats')
    expect(expectSwitch('Copy text when I select it', pane('general')).checked).toBe(true)
    expect(expectSwitch('Count tokens in chats', pane('general'))).toBeTruthy()
    for (const [name, values] of [['Appearance', ['light', 'dark', 'system']], ['Motion', ['full', 'calm']]] as const) {
      const group = pane('general').querySelector(`[role="radiogroup"][aria-label="${name}"]`)!
      expect(group, name).not.toBeNull()
      const radios = [...group.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      expect(radios.map((r) => r.value)).toEqual(values)
      expect(new Set(radios.map((r) => r.name)).size).toBe(1)
      expect(radios.filter((r) => r.checked)).toHaveLength(1)
    }

    expect(visibleText(pane('inbox'))).toBe('Order Priority Later section for pinned and snoozed asks Group plans by their GitHub parent issue')
    expect(pane('inbox').querySelector('select')?.getAttribute('aria-label')).toBe('Order')
    expect(expectSwitch('Later section for pinned and snoozed asks', pane('inbox')).checked).toBe(true)
    expect(expectSwitch('Group plans by their GitHub parent issue', pane('inbox')).checked).toBe(false)

    expect(visibleText(pane('updates'))).toBe('Agent Inbox 3.3.1 · Up to date Check now Check for updates automatically')
    expect(expectSwitch('Check for updates automatically', pane('updates')).checked).toBe(true)
  })

  it('choose a theme and a motion as radios: one press, one stored choice', async () => {
    db = freshDb()
    await bootApp(db)
    click(document.getElementById('gear'))
    await settle()
    const radio = (value: string) => pane('general').querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!
    click(radio('dark'))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(radio('dark').checked).toBe(true)
    expect(radio('light').checked).toBe(false)
    click(radio('calm'))
    expect(document.documentElement.dataset.motion).toBe('calm')
    expect(localStorage.getItem('agent-inbox-motion')).toBe('calm')
    expect(radio('full').checked).toBe(false)
  })

  it('says the build in one line where this build has no updates', async () => {
    db = freshDb()
    const stamp = { commit: null, builtAt: null, head: 'b'.repeat(40), repoRoot: '/repo', drift: 'dev', version: null }
    await bootApp(db, { viewer: { stamp: async () => stamp as never } })
    click(document.getElementById('gear'))
    await settle()
    expect(document.getElementById('updates-settings')).toBeNull()
    expect(visibleText(pane('updates'))).toBe('Running from the checkout at /repo · HEAD bbbbbbb.')
    expect(pane('updates').children).toHaveLength(1)
  })
})

describe('Google Drive', () => {
  const STATUS = {
    state: 'connected', built_in: true, account: { email: 'owner@example.com' }, folder: 'https://drive.google.com/drive/folders/abc',
    projects: { all: false, names: ['garden'] }, counts: { shared: 12, waiting: 1, failed: 0 }, failures: [],
    today: { files: 0, files_limit: 300, bytes: 0, bytes_limit: 500 * 1024 * 1024 }, paused: null, problem: null, sign_in: null,
  }
  async function draw(status: Record<string, unknown>, hubName: string | null = null) {
    const mod = await import('../../public/shared-settings.js')
    const host = document.createElement('div')
    document.body.append(host)
    mod.renderSharedSettings(host, {
      hubName,
      fetchRef: async () => new Response(JSON.stringify(status), { status: 200, headers: { 'content-type': 'application/json' } }),
      bridge: () => ({ gate: async () => 'ab'.repeat(32) }),
      projects: () => ['garden', 'kitchen'],
    })
    await settle()
    return host
  }

  it('connected: the account, Open the folder and Disconnect, one switch per project, one status line', async () => {
    const host = await draw(STATUS)
    expect(visibleText(host)).toBe('Connected as owner@example.com Open the folder Disconnect Projects All garden kitchen 12 copied · 1 waiting')
    expect(expectSwitch('garden', host).checked).toBe(true)
    expect(expectSwitch('All', host).checked).toBe(false)
    expect(expectSwitch('kitchen', host).checked).toBe(false)
  })

  it('connected with nothing chosen: says nothing is copied until a project is on', async () => {
    const host = await draw({ ...STATUS, projects: { all: false, names: [] } })
    expect(visibleText(host)).toContain('Projects Nothing is copied until one is on. All garden kitchen')
  })

  it('not connected: one line, Connect Google Drive, and What is copied', async () => {
    const host = await draw({ ...STATUS, state: 'disconnected', account: null, folder: null, projects: { all: false, names: [] }, counts: { shared: 0, waiting: 0, failed: 0 } })
    expect(visibleText(host)).toBe('Copies the documents and pictures your cards name into a folder in your Google Drive. Connect Google Drive What is copied')
    const what = host.querySelector('details')!
    what.open = true
    expect(visibleText(what)).toMatch(/up to 25 MB/)
  })

  it('on the other Mac’s page: headed with that Mac’s Inbox', async () => {
    const host = await draw(STATUS, 'studio')
    expect(host.querySelector('h3')?.textContent).toBe('studio’s Inbox')
  })
})

describe('Opening files', () => {
  it('web links, Markdown, the added types, the terminal as two choices, and one hint under the list', async () => {
    const rules = [
      { id: 'web', label: 'Web links', kind: 'web', handler: 'default', appName: null, removable: false, systemDefault: true },
      { id: 'markdown', label: 'Markdown (.md, .markdown)', kind: 'file', handler: 'default', appName: null, removable: false, systemDefault: true },
      { id: 'ext:pdf', label: '.pdf', kind: 'file', handler: 'app', appName: 'Preview', removable: true, systemDefault: true },
      { id: 'ext:csv', label: '.csv', kind: 'file', handler: 'app', appName: 'Numbers', removable: true, systemDefault: true },
    ]
    const setTerminal = vi.fn(async (terminal: string) => ({ available: true, terminal }))
    Object.defineProperty(window, 'agentInboxLinkSettings', {
      configurable: true,
      value: {
        get: vi.fn(async () => ({ available: true, rules })),
        setHandler: vi.fn(), chooseApp: vi.fn(), addType: vi.fn(), removeType: vi.fn(),
        getTerminal: vi.fn(async () => ({ available: true, terminal: 'terminal' })),
        setTerminal,
      },
    })
    db = freshDb()
    await bootApp(db)
    click(document.getElementById('gear'))
    await settle()
    expect(visibleText(pane('files'))).toBe('Web links Default browser Markdown System default Other file types Add a type pdf Preview csv Numbers Terminal for sessions Terminal iTerm2 Apps and installers are never opened.')
    const terminal = pane('files').querySelector('[role="radiogroup"][aria-label="Terminal for sessions"]')!
    expect([...terminal.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => [r.value, r.checked])).toEqual([['terminal', true], ['iterm2', false]])
    click(terminal.querySelector('input[value="iterm2"]'))
    await settle()
    expect(setTerminal).toHaveBeenCalledWith('iterm2')
    // the hint is the group's last line
    expect(pane('files').lastElementChild?.textContent).toBe('Apps and installers are never opened.')
  })
})

describe('Macs', () => {
  const OFF = {
    available: true, enabled: false, host: null, port: 4320, devices: [], guests: [], unreadableDevices: 0, problem: null, flag: false, digest: '1'.repeat(64),
    wanted: false, stopped: null, resume: null, needsOwner: null, stateSaved: true, serve: null, removalHint: null,
    command: 'tailscale serve --bg 4320', loginItem: { available: false, openAtLogin: false, needsApproval: false }, listening: false,
    listenError: null, changes: null, refusal: null, inboxUnreachable: false,
  }
  const ON = { ...OFF, enabled: true, host: 'hub.example.ts.net', wanted: true, serve: { ok: true }, listening: true }
  const desk = () => Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true, value: { connection: vi.fn(async () => ({ mode: 'local' })), onConnection: () => () => {} },
  })
  function remote(view: Record<string, unknown>) {
    Object.defineProperty(window, 'agentInboxRemoteEntry', { configurable: true, value: { get: vi.fn(async () => structuredClone(view)), onChange: () => true } })
  }
  function connect(hub: Record<string, unknown> | null, update: Record<string, unknown> | null = null, joins: unknown[] = [], leave: Record<string, unknown> = { ok: true, posted: true }) {
    Object.defineProperty(window, 'agentInboxConnect', {
      configurable: true,
      value: {
        view: vi.fn(async () => ({ available: true, keychain: true, hub, problem: null, showing: null, joins })),
        joinProject: vi.fn(async () => ({ ok: true })),
        leaveProject: vi.fn(async () => leave),
        connect: vi.fn(), forget: vi.fn(), show: vi.fn(), setDeskCommand: vi.fn(),
        hubUpdate: vi.fn(async () => update),
        updateHub: vi.fn(async () => ({ ok: true })),
        onChange: () => () => {},
      },
    })
  }
  async function draw() {
    const remoteMod = await import('../../public/remote-settings.js')
    const connectMod = await import('../../public/connect-settings.js')
    const host = document.createElement('div')
    document.body.append(host)
    remoteMod.renderRemoteSettings(host)
    connectMod.renderConnectSettings(host, { projects: () => ['garden', 'shed'] })
    await settle()
    await settle()
    return host
  }

  it('on the Mac that holds the Inbox, sharing on with one paired Mac', async () => {
    desk()
    remote({ ...ON, devices: [{ id: 'a'.repeat(16), label: 'laptop', pairedAt: '2026-07-19T09:00:00.000Z' }] })
    connect(null)
    const host = await draw()
    expect(visibleText(host)).toBe('Let my other Macs use this Inbox A paired Mac can read everything here and send messages to your sessions, which may act without asking. Paired Macs Add a Mac Add someone else’s Mac Test laptop Sees everything paired Jul 19 Remove Connect to another Mac')
    expect(expectSwitch('Let my other Macs use this Inbox', host).checked).toBe(true)
  })

  it('on a Mac that uses studio’s Inbox: one switch line, studio with its two buttons and its update line', async () => {
    desk()
    remote(OFF)
    connect(
      { id: 'abcd0123', label: 'studio', origin: 'https://studio.example.ts.net', machine: 'studio', state: 'online', reason: null, deskCommand: null },
      { ok: true, phase: 'idle', status: 'idle', version: '3.3.0', newer: '3.3.1', canStart: true },
    )
    const host = await draw()
    expect(visibleText(host)).toBe('Let my other Macs use this Inbox A paired Mac can read everything here and send messages to your sessions, which may act without asking. studio Online Show its Inbox Disconnect studio runs 3.3.0 · Update Open desk command')
  })

  // Task 4.2 (shared project): the owner names a guest and himself, and lets a named guest's agents work in a project
  const GUEST = { id: 'b'.repeat(16), label: 'lab', pairedAt: '2026-12-05T09:00:00.000Z', account: 'friend@example.com', projects: ['garden'], name: null, agents: [] }
  const LAPTOP = { id: 'a'.repeat(16), label: 'laptop', pairedAt: '2026-07-19T09:00:00.000Z' }
  const OWNER_START = 'Let my other Macs use this Inbox A paired Mac can read everything here and send messages to your sessions, which may act without asking. Paired Macs Add a Mac Add someone else’s Mac Test laptop Sees everything paired Jul 19 Remove lab Sees garden friend@example.com · paired Dec 5 Change projects Remove'

  it('on the owner’s Mac with a guest: its Name, its switch off with the hint until named, then Your name', async () => {
    desk()
    remote({ ...ON, devices: [LAPTOP], guests: [GUEST], ownerName: null })
    connect(null)
    const host = await draw()
    expect(visibleText(host)).toBe(`${OWNER_START} Name Save Let lab’s agents work in garden Your agents read lab’s steps and questions here. Only permission checks stop a command your agents run. Give lab a name first. Your name Save Connect to another Mac`)
    const input = expectSwitch('Let lab’s agents work in garden', host)
    expect([input.checked, input.disabled]).toEqual([false, true])
  })

  it('on the owner’s Mac with a named guest: the switch on offer, with no name hint', async () => {
    desk()
    remote({ ...ON, devices: [LAPTOP], guests: [{ ...GUEST, name: 'Friend' }], ownerName: 'Sam' })
    connect(null)
    const host = await draw()
    expect(visibleText(host)).toBe(`${OWNER_START} Name Save Let Friend’s agents work in garden Your agents read Friend’s steps and questions here. Only permission checks stop a command your agents run. Your name Save Connect to another Mac`)
    const input = expectSwitch('Let Friend’s agents work in garden', host)
    expect([input.checked, input.disabled]).toEqual([false, false])
  })

  // PR 4 final review, F6: the spec's "Keeping it safe" line, under each switch, on or off
  it('on the owner’s Mac, each agents switch says what only permission checks stop, on or off', async () => {
    desk()
    remote({ ...ON, devices: [LAPTOP], guests: [{ ...GUEST, name: 'Friend', projects: ['garden', 'shed'], agents: ['garden'] }], ownerName: 'Sam' })
    connect(null)
    const host = await draw()
    const RISK = 'Your agents read Friend’s steps and questions here. Only permission checks stop a command your agents run.'
    const rows = [...host.querySelectorAll('.remote-agents')]
    expect(rows.map((row) => [row.querySelector('input')?.checked, visibleText(row)])).toEqual([
      [true, `Let Friend’s agents work in garden ${RISK}`],
      [false, `Let Friend’s agents work in shed ${RISK}`],
    ])
    for (const row of rows) {
      const described = row.querySelector('input')!.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent)
      expect(described).toContain(RISK)
    }
  })

  it('on the owner’s Mac, emptying the name of a guest whose agents work asks first, in these words', async () => {
    desk()
    remote({ ...ON, devices: [LAPTOP], guests: [{ ...GUEST, name: 'Friend', agents: ['garden'] }], ownerName: 'Sam' })
    connect(null)
    const host = await draw()
    const field = host.querySelector<HTMLInputElement>(`#remote-guest-name-${GUEST.id}`)!
    field.value = ''
    field.dispatchEvent(new Event('input', { bubbles: true }))
    click(host.querySelector<HTMLButtonElement>(`#remote-guest-name-${GUEST.id}-save`))
    await settle()
    expect(visibleText(host.querySelector('.remote-guest-share .remote-confirm')!)).toBe('Clear Friend’s name? Their agents stop working in your projects. Clear Keep')
  })

  it.each([
    ['old_sessions', 2, '2 sessions in garden run an older Agent Inbox. Restart them first.'],
    ['old_sessions', 1, '1 session in garden runs an older Agent Inbox. Restart it first.'],
    ['no_name', null, 'Give Friend a name first.'],
    ['other_guest', null, 'Another person’s agents already work in garden. Turn theirs off first.'],
    ['not_shared', null, 'garden isn’t shared with Friend.'],
    ['unreachable', null, 'Couldn’t check garden’s sessions. Try again.'],
  ])('a refused switch, %s (%s), says it in one line', async (reason, count, words) => {
    desk()
    remote({ ...ON, devices: [LAPTOP], guests: [{ ...GUEST, name: 'Friend' }], ownerName: 'Sam' })
    const bridge = (window as unknown as { agentInboxRemoteEntry: Record<string, unknown> }).agentInboxRemoteEntry
    bridge.setGuestAgents = vi.fn(async () => (count === null ? { ok: false, reason } : { ok: false, reason, count }))
    connect(null)
    const host = await draw()
    click(expectSwitch('Let Friend’s agents work in garden', host))
    await settle()
    expect(host.querySelector('.remote-share-message')?.textContent).toBe(words)
  })

  it('a refused switch of a guest with no name yet names its Mac', async () => {
    const { agentsWords } = await import('../../public/remote-words.js')
    expect(agentsWords('no_name', { guest: 'lab', project: 'garden' })).toBe('Give lab a name first.')
    expect(agentsWords('not_shared', { guest: 'lab', project: 'garden' })).toBe('garden isn’t shared with lab.')
  })

  // the friend's Mac, connected to the owner's studio as its guest
  const STUDIO = { id: 'abcd0123', label: 'studio', origin: 'https://studio.example.ts.net', machine: 'studio', state: 'online', reason: null, deskCommand: null, scope: ['garden'], guest: true }

  it('on the friend’s Mac: each project its agents may work in, the choice of the project that joins it, and where its asks go', async () => {
    desk()
    remote(OFF)
    connect({ ...STUDIO, agents: ['garden'], ownerName: 'Sam' })
    const host = await draw()
    expect(visibleText(host)).toBe('Let my other Macs use this Inbox A paired Mac can read everything here and send messages to your sessions, which may act without asking. studio Online Show its Inbox Disconnect studio shares garden with you. You can read it and answer its asks. garden Your project that joins it Don’t join Once you join, your agents’ questions and plans in this project go to Sam’s Mac. It must be on, and this app open. Plans already in garden stay on this Mac, and your agents can’t update them after you join.')
    expect([...host.querySelectorAll('#connect-join option')].map((option) => option.textContent)).toEqual(['Don’t join', 'garden (suggested)', 'shed'])
  })

  // PR 4 final review, F2 and F3: the plans line names the project chosen; leaving asks first, in these words
  it('on the friend’s Mac, a joined project: the plans line names it, and leaving asks first', async () => {
    desk()
    remote(OFF)
    connect({ ...STUDIO, agents: ['garden'], ownerName: 'Sam' }, null, [{ project: 'shed', hubProject: 'garden' }])
    const host = await draw()
    const join = host.querySelector('#connect-join')!
    expect(visibleText(join)).toBe('garden Your project that joins it shed Your agents’ questions and plans in this project go to Sam’s Mac. It must be on, and this app open. Plans made in shed before you joined stay on this Mac, and your agents can’t update them.')
    const select = host.querySelector<HTMLSelectElement>('#connect-join select')!
    select.value = ''
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(visibleText(join)).toBe('garden Your project that joins it Don’t join Leave garden? Your agents’ open questions there close. Leave Stay Your agents’ questions and plans in this project go to Sam’s Mac. It must be on, and this app open.')
  })

  it('on the friend’s Mac, leaving when the owner’s Mac couldn’t be told says so', async () => {
    desk()
    remote(OFF)
    connect({ ...STUDIO, agents: ['garden'], ownerName: 'Sam' }, null, [{ project: 'garden', hubProject: 'garden' }], { ok: true, posted: false })
    const host = await draw()
    const select = host.querySelector<HTMLSelectElement>('#connect-join select')!
    select.value = ''
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    click(host.querySelector('#connect-join .remote-confirm button'))
    await settle()
    await settle()
    expect(host.querySelector('.connect-join-message')?.textContent).toBe('Left here. Sam’s Mac wasn’t told; its open questions stay until it’s back.')
  })

  it.each([
    ['joined', 'shed already joins a shared project.'],
    ['taken', 'Another of your projects already joins this one.'],
    ['changed', 'The connection changed. Pick again.'],
    ['offline', 'studio isn’t online. Try again when it is.'],
    ['not_shared', 'Sam hasn’t let your agents work in garden.'],
    ['failed', 'Couldn’t join. Try again.'],
  ])('on the friend’s Mac, a join refused as %s says it in one line', async (reason, words) => {
    desk()
    remote(OFF)
    connect({ ...STUDIO, agents: ['garden'], ownerName: 'Sam' })
    const bridge = (window as unknown as { agentInboxConnect: Record<string, unknown> }).agentInboxConnect
    bridge.joinProject = vi.fn(async () => ({ ok: false, reason }))
    const host = await draw()
    const select = host.querySelector<HTMLSelectElement>('#connect-join select')!
    select.value = 'shed'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    await settle()
    expect(host.querySelector('.connect-join-message')?.textContent).toBe(words)
  })

  it('on the friend’s Mac, an older owner’s Mac: one line to update it', async () => {
    desk()
    remote(OFF)
    connect({ ...STUDIO, agents: null, ownerName: null })
    const host = await draw()
    expect(visibleText(host)).toBe('Let my other Macs use this Inbox A paired Mac can read everything here and send messages to your sessions, which may act without asking. studio Online Show its Inbox Disconnect studio shares garden with you. You can read it and answer its asks. Update Agent Inbox on studio to let your agents join.')
  })

  it('with none connected, Connect to another Mac shows the address and the code when pressed', async () => {
    desk()
    remote(OFF)
    connect(null)
    const host = await draw()
    const form = host.querySelector<HTMLFormElement>('#connect-form')!
    expect(form.hidden).toBe(true)
    click(host.querySelector('#connect-open'))
    await settle()
    expect(form.hidden).toBe(false)
    expect(document.activeElement).toBe(host.querySelector('#connect-address'))
    expect(visibleText(host)).toContain('Settings → Macs → Add a Mac')
  })
})

describe('Agents', () => {
  function shim(home: string) {
    const bin = join(home, '.agent-inbox', 'bin')
    mkdirSync(bin, { recursive: true })
    const script = join(home, 'meshctl.js')
    writeFileSync(script, '// cli\n')
    const file = join(bin, 'meshctl')
    writeFileSync(file, `#!/bin/sh\n# agent-inbox meshctl shim (#540), kind=runtime, written by install-agents.sh. Do not edit.\nnode='${process.execPath}'\nmeshctl='${script}'\nexec "$node" "$meshctl" "$@"\n`)
    chmodSync(file, 0o755)
  }

  it('all set up: one mark per agent, Set up again, the sessions switch with its hint, old runtimes, Set up by hand', async () => {
    const release = releaseRuntime('3.3.1')
    const dir = release.install()
    release.register('claude', dir)
    release.register('copilot', dir)
    release.register('opencode', dir)
    release.registerHooks(dir)
    release.installVersion('3.2.0')
    release.installVersion('3.1.0')
    shim(release.home)
    Object.defineProperty(window, 'agentInboxSetup', { configurable: true, value: { available: async () => true, install: vi.fn() } })
    Object.defineProperty(window, 'agentInboxLaunch', {
      configurable: true,
      value: { available: vi.fn(async () => ({ owned: true, enabled: false, canEnable: true })), setEnabled: vi.fn() },
    })
    db = freshDb()
    await bootApp(db, { viewer: { ...release.viewer, stamp: async () => null as never } })
    await settle()
    click(document.getElementById('gear'))
    await settle()
    const text = visibleText(pane('agents'))
    expect(text).toMatch(/^Claude Code ✓ Copilot ✓ OpenCode ✓ Wake hooks ✓ \S+ ✓ Set up again Start sessions from Agent Inbox A session can run any command once one is allowed\. 2 old runtimes, \d+(\.\d)? [KM]B Remove Set up by hand$/)
    expect(expectSwitch('Start sessions from Agent Inbox', pane('agents')).checked).toBe(false)
    // the manual blocks are gone from the page
    expect(pane('agents').querySelector('pre:not([hidden])')).toBeNull()
    expect(document.querySelector('#setup')!.textContent).not.toMatch(/Advanced ·|Manual|mcpServers|claude mcp add|Everything lands in/)
  })

  it('Set up by hand opens the guide’s manual section through the app’s own web-link opener', async () => {
    const open = vi.fn(async () => ({ ok: true, action: 'opened' }))
    Object.defineProperty(window, 'agentInboxLinks', { configurable: true, value: { open, filesAvailable: vi.fn(async () => true) } })
    db = freshDb()
    await bootApp(db, { viewer: { stamp: async () => null as never } })
    click(document.getElementById('gear'))
    await settle()
    const link = [...pane('agents').querySelectorAll<HTMLAnchorElement>('a')].find((a) => a.textContent === 'Set up by hand')!
    expect(link.href).toBe('https://github.com/shariqh/agent-inbox/blob/main/docs/INSTALL.md#manual-mcp-registration')
    expect(link.dataset.linkKind).toBe('web')
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    link.dispatchEvent(event)
    await settle()
    expect(event.defaultPrevented).toBe(true)
    expect(open).toHaveBeenCalledWith({ kind: 'web', url: link.href })
  })
})

describe('the word count', () => {
  it('stays near 160 words across the drawn states (counted in the report; General, Inbox and Updates here)', async () => {
    updatesBridge()
    db = freshDb()
    await bootApp(db)
    click(document.getElementById('gear'))
    await settle()
    const total = ['general', 'inbox', 'updates'].reduce((sum, id) => sum + words(visibleText(pane(id))), 0)
    expect(total).toBeLessThanOrEqual(45)
  })
})
