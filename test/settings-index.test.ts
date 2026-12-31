// @vitest-environment jsdom
// test/settings-index.test.ts: the settings index (public/settings-index.js), the table that names
// each setting by where it is drawn, and the two readers over it: `resolve` finds a setting's
// control now, and `folded` lists the settings a group's fold names because they show only in
// another state (F1 to F4, F6, F9; X5's static check).
import { afterEach, describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SETTINGS_INDEX, folded, resolve } from '../public/settings-index.js'

const REPO = join(import.meta.dirname, '..')
const GROUPS = ['general', 'inbox', 'projects', 'drive', 'files', 'macs', 'agents', 'updates']

// The table once more, so a change to any word a person reads is a deliberate edit in two places.
const EXPECTED: Array<[string, string, string | null]> = [
  ['general.appearance', 'Appearance', null],
  ['general.motion', 'Motion', null],
  ['general.rail-open', 'Show names in the rail', null],
  ['general.copy', 'Copy text when I select it', null],
  ['general.count-tokens', 'Count tokens in chats', null],
  ['inbox.order', 'Order', null],
  ['inbox.later', 'Later section for pinned and snoozed asks', null],
  ['inbox.group-plans', 'Group plans by their GitHub parent issue', null],
  ['projects.choose', 'Choose picture…', 'a project is open'],
  ['projects.letters', 'Use letters', 'a project shows a picture'],
  ['projects.find-again', 'Find again', 'a project shows letters or a found picture'],
  ['drive.connect', 'Connect Google Drive', 'Google Drive is not connected'],
  ['drive.what', 'What is copied', 'Google Drive is not connected'],
  ['drive.cancel', 'Cancel', 'a sign-in is waiting'],
  ['drive.connect-again', 'Connect again', 'Google asks you to sign in again'],
  ['drive.open-folder', 'Open the folder', 'Google Drive is connected'],
  ['drive.disconnect', 'Disconnect', 'Google Drive is connected'],
  ['drive.projects', 'Projects', 'Google Drive is connected'],
  ['drive.mine', 'This Mac’s Inbox', 'another Mac’s Inbox is in use'],
  ['files.web', 'Web links', null],
  ['files.markdown', 'Markdown', null],
  ['files.add-type', 'Add a type', null],
  ['files.terminal', 'Terminal for sessions', null],
  ['macs.share', 'Let my other Macs use this Inbox', null],
  ['macs.login', 'Open at login', null],
  ['macs.add-mac', 'Add a Mac', 'sharing is on'],
  ['macs.test', 'Test', 'sharing is on'],
  ['macs.add-guest', 'Add someone else’s Mac', 'sharing is on'],
  ['macs.your-name', 'Your name', 'someone else’s Mac is paired'],
  ['macs.paired', 'Paired Macs', 'a Mac is paired'],
  ['macs.make-private', 'Make it private', 'the sharing settings file can be read by others'],
  ['macs.looks-right', 'Looks right', 'the sharing settings were changed outside Agent Inbox'],
  ['macs.switch-on-remove', 'Switch on and remove them', 'this Mac’s Tailscale name changed'],
  ['macs.connect', 'Connect to another Mac', 'no other Mac is set up'],
  ['macs.show-inbox', 'Show its Inbox', 'another Mac is set up'],
  ['macs.show-all', 'Show all Inboxes', 'another Mac is set up'],
  ['macs.disconnect', 'Disconnect', 'another Mac is set up'],
  ['macs.desk', 'Open desk command', 'your own other Mac is set up'],
  ['macs.update', 'Update', 'the other Mac has a newer release'],
  ['macs.join', 'Your project that joins it', 'the other Mac shares projects with you'],
  ['macs.relay-address', 'Relay address', 'the relay is off'],
  ['macs.relay-turn-on', 'Turn on', 'the relay is off'],
  ['macs.relay-turn-off', 'Turn off', 'the relay is on'],
  ['macs.relay-key', 'Create connector key', 'the relay is connected'],
  ['macs.relay-connections', 'Connections', 'a connector key exists'],
  ['agents.status', 'Agents', null],
  ['agents.setup', 'Set up agents', null],
  ['agents.runtimes', 'Old runtimes', 'old runtimes are kept'],
  ['agents.start-sessions', 'Start sessions from Agent Inbox', null],
  ['agents.max-sessions', 'At most', 'Start sessions is on'],
  ['agents.worktree', 'Worktree folder', 'Start sessions is on'],
  ['updates.check', 'Check now', null],
  ['updates.automatic', 'Check for updates automatically', null],
  ['updates.download', 'Download update', 'an update is available'],
  ['updates.review', 'Review release', 'an update is available'],
  ['updates.install', 'Install and restart', 'an update is downloaded'],
  ['updates.restart', 'Restart Agent Inbox', 'an update waits for a restart'],
  ['updates.cancel-download', 'Cancel download', 'an update is downloading'],
  ['updates.releases', 'Open Releases', 'updates can’t be checked'],
]

// The code that draws the settings: the page's modules (but this table and the guide pages' words),
// the page, and the Electron side.
const SOURCES = [
  ...readdirSync(join(REPO, 'public'))
    .filter((f) => f.endsWith('.js') && f !== 'settings-index.js' && f !== 'guide-pages.js')
    .map((f) => readFileSync(join(REPO, 'public', f), 'utf8')),
  readFileSync(join(REPO, 'public', 'index.html'), 'utf8'),
  ...readdirSync(join(REPO, 'electron'))
    .filter((f) => f.endsWith('.cjs'))
    .map((f) => readFileSync(join(REPO, 'electron', f), 'utf8')),
].join('\n')

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const bounded = (name: string): RegExp => new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(name)}(?![A-Za-z0-9_-])`)
const camel = (key: string): string => key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())

/** What a selector names: its ids, its classes, and its `[data-key="value"]` pairs. */
function namesIn(selector: string): { ids: string[]; classes: string[]; data: Array<[string, string]> } {
  const data = [...selector.matchAll(/\[data-([\w-]+)="([^"]*)"\]/g)].map((m) => [m[1] ?? '', m[2] ?? ''] as [string, string])
  const bare = selector.replace(/\[[^\]]*\]/g, ' ')
  return {
    ids: [...bare.matchAll(/#([A-Za-z][\w-]*)/g)].map((m) => m[1] ?? ''),
    classes: [...bare.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1] ?? ''),
    data,
  }
}

// The words besides the label a person may type, by entry id: a second copy, so a change is a deliberate edit in two places.
const KEYWORDS: Record<string, string[]> = {
  'general.appearance': ['theme', 'dark', 'light', 'system'],
  'general.motion': ['calm', 'animation'],
  'general.rail-open': ['sidebar', 'project names'],
  'general.copy': ['clipboard'],
  'general.count-tokens': ['tokens', 'usage'],
  'inbox.order': ['sort', 'priority', 'newest', 'oldest'],
  'inbox.later': ['pin', 'snooze'],
  'inbox.group-plans': ['parent issue', 'github'],
  'projects.choose': ['icon', 'picture', 'logo'],
  'drive.connect': ['sign in', 'google'],
  'drive.connect-again': ['sign in', 'google'],
  'drive.disconnect': ['sign out'],
  'files.web': ['links', 'browser'],
  'files.markdown': ['md'],
  'files.add-type': ['file type', 'extension'],
  'files.terminal': ['shell'],
  'macs.share': ['sharing', 'remote'],
  'macs.login': ['startup'],
  'macs.add-mac': ['pair'],
  'macs.add-guest': ['share', 'guest'],
  'macs.connect': ['remote'],
  'macs.update': ['update'],
  'macs.relay-key': ['connector'],
  'agents.setup': ['install', 'claude code', 'copilot', 'opencode'],
  'agents.start-sessions': ['launch', 'new session'],
  'agents.worktree': ['folder'],
  'updates.check': ['update', 'version'],
  'updates.automatic': ['update'],
  'updates.download': ['update'],
  'updates.install': ['update', 'restart'],
}

/** The names in `selector` the drawing code does not hold. */
function missing(selector: string): string[] {
  const { ids, classes, data } = namesIn(selector)
  const out: string[] = []
  for (const name of [...ids, ...classes]) if (!bounded(name).test(SOURCES)) out.push(name)
  for (const [key, value] of data) {
    const ck = camel(key)
    const keyed =
      bounded(`data-${key}`).test(SOURCES) ||
      new RegExp(`dataset\\.${ck}(?![A-Za-z0-9_])`).test(SOURCES) ||
      SOURCES.includes(`dataset['${ck}']`)
    if (!keyed) out.push(`data-${key}`)
    if (!SOURCES.includes(`'${value}'`) && !SOURCES.includes(`"${value}"`)) out.push(`data-${key}="${value}"`)
  }
  return out
}

describe('SETTINGS_INDEX', () => {
  it('names each setting once, as <group>.<slug>, in the eight groups', () => {
    const ids = SETTINGS_INDEX.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const e of SETTINGS_INDEX) {
      expect(e.id, e.id).toMatch(/^[a-z]+\.[a-z][a-z-]*$/)
      expect(e.id.split('.')[0], e.id).toBe(e.group)
      expect(GROUPS, e.id).toContain(e.group)
    }
  })

  it("has the decisions' labels and \"Shows when\" words", () => {
    expect(SETTINGS_INDEX.map((e) => [e.id, e.label, e.when])).toEqual(EXPECTED)
  })

  it('finds every id, class and data key it names in the code that draws it', () => {
    const groupsJs = readFileSync(join(REPO, 'public', 'settings-groups.js'), 'utf8')
    for (const e of SETTINGS_INDEX) {
      expect(missing(e.selector), `${e.id} selector ${e.selector}`).toEqual([])
      if (e.off !== undefined) expect(missing(e.off), `${e.id} off ${e.off}`).toEqual([])
      const card = /^#settings-group-([a-z]+)$/.exec(e.within)
      if (card) {
        // the five cards' ids are drawn from a template, so only the group word is checked
        expect(GROUPS, `${e.id} within ${e.within}`).toContain(card[1])
        expect(groupsJs).toContain('settings-group-${')
      } else {
        expect(missing(e.within), `${e.id} within ${e.within}`).toEqual([])
      }
    }
  })

  it('every entry is weak exactly when it shows only in some state', () => {
    for (const e of SETTINGS_INDEX) expect(e.weak, e.id).toBe(e.when !== null)
  })

  it('keywords are lower-case words, and only these', () => {
    for (const e of SETTINGS_INDEX) {
      expect(Array.isArray(e.keywords), `${e.id} keywords`).toBe(true)
      expect(Object.isFrozen(e.keywords), `${e.id} keywords are frozen`).toBe(true)
      for (const word of e.keywords) {
        expect(word, `${e.id} keyword`).toBe(word.trim().toLowerCase())
        expect(word.length, `${e.id} keyword is not empty`).toBeGreaterThan(0)
      }
    }
    const withKeywords = Object.fromEntries(SETTINGS_INDEX.filter((e) => e.keywords.length > 0).map((e) => [e.id, [...e.keywords]]))
    expect(withKeywords).toEqual(KEYWORDS)
    expect(Object.keys(withKeywords)).toHaveLength(30)
  })

  it('keywords name ids that exist', () => {
    const ids = new Set(SETTINGS_INDEX.map((e) => e.id))
    for (const id of Object.keys(KEYWORDS)) expect(ids.has(id), id).toBe(true)
  })
})

describe('resolve and folded', () => {
  let root: HTMLElement
  const setup = (html: string): HTMLElement => {
    root = document.createElement('div')
    root.id = 'setup'
    root.innerHTML = html
    document.body.append(root)
    return root
  }
  const entry = (id: string) => {
    const e = SETTINGS_INDEX.find((x) => x.id === id)
    if (!e) throw new Error(`no entry ${id}`)
    return e
  }
  afterEach(() => { root.remove() })

  it('resolve looks only inside within', () => {
    setup('<div id="settings-group-macs"><button id="relay-turn-on">Turn on</button><section id="relay-settings"></section></div>')
    expect(resolve(root, entry('macs.relay-turn-on'))).toBeNull()
    root.querySelector('#relay-settings')?.append(root.querySelector('#relay-turn-on') as Element)
    expect(resolve(root, entry('macs.relay-turn-on'))?.id).toBe('relay-turn-on')
  })

  it('resolve skips a hidden match and a match under a hidden ancestor', () => {
    setup(
      '<div id="settings-group-updates"><section id="updates-settings">' +
        '<button class="updates-download" hidden>Download update</button>' +
        '<div hidden><button class="updates-review">Review release</button></div>' +
        '<div><button class="updates-install" id="shown">Install and restart</button></div>' +
        '</section></div>',
    )
    expect(resolve(root, entry('updates.download'))).toBeNull()
    expect(resolve(root, entry('updates.review'))).toBeNull()
    expect(resolve(root, entry('updates.install'))?.id).toBe('shown')
  })

  it('resolve tells two controls apart by text', () => {
    setup('<div id="settings-group-drive"><section id="shared-settings" data-state="needs_reconnect"><button data-shared-focus="connect">Connect again</button></section></div>')
    expect(resolve(root, entry('drive.connect'))).toBeNull()
    expect(resolve(root, entry('drive.connect-again'))?.textContent).toBe('Connect again')
  })

  it('resolve gives null when within is missing', () => {
    setup('<div id="settings-group-macs"><button id="relay-turn-on">Turn on</button></div>')
    expect(resolve(root, entry('macs.relay-turn-on'))).toBeNull()
  })

  it('folded names the relay entries its block does not draw now', () => {
    setup(
      '<div id="settings-group-macs"><section id="relay-settings">' +
        '<p id="relay-unavailable" hidden>Unavailable</p>' +
        '<input id="relay-address">' +
        '<button id="relay-turn-on">Turn on</button>' +
        '<button id="relay-turn-off" hidden>Turn off</button>' +
        '</section></div>',
    )
    expect(folded(root, 'macs').map((e) => e.id)).toEqual(['macs.relay-turn-off', 'macs.relay-key', 'macs.relay-connections'])
  })

  it('folded skips a block whose off matches within itself', () => {
    setup(
      '<div id="settings-group-drive">' +
        '<section id="shared-settings" data-state="unavailable"><p>Set this up in the Agent Inbox app.</p></section>' +
        '<div id="shared-settings-mine"></div>' +
        '</div>',
    )
    // every Drive entry is skipped: the block's off is within itself, and drive.mine's off is inside its within
    expect(folded(root, 'drive')).toEqual([])
  })

  it('folded drops Open the folder and Disconnect while Disconnect waits for its confirm (B-4)', () => {
    const drive = (body: string, state = 'connected') =>
      '<div id="settings-group-drive">' +
        `<section id="shared-settings" data-state="${state}"><p class="shared-intro" hidden></p><div class="shared-body">${body}<div class="shared-projects"></div></div>` +
        '<details class="shared-what" hidden><summary>What is copied</summary></details></section>' +
        '</div>'
    const account = '<div class="settings-row shared-account-row"><p class="settings-row-label shared-account">Connected</p></div>'
    const confirm = '<p>Disconnect Google Drive?</p><div class="shared-actions"><button data-shared-focus="disconnect-confirm">Disconnect</button><button data-shared-focus="keep">Keep connected</button></div>'
    setup(drive(account + confirm))
    expect(folded(root, 'drive').map((e) => e.id)).toEqual(['drive.connect', 'drive.what', 'drive.cancel', 'drive.connect-again', 'drive.mine'])
    root.remove()
    // the same wait while Google asks to sign in again
    setup(drive('<p>Sign in again.</p>' + confirm, 'needs_reconnect'))
    expect(folded(root, 'drive').map((e) => e.id)).not.toContain('drive.disconnect')
    root.remove()
    // without the confirm, Disconnect is drawn and Open the folder is named for the connected state
    setup(drive('<p>Sign in again.</p><div class="shared-actions"><button data-shared-focus="connect">Connect again</button><button data-shared-focus="disconnect">Disconnect</button></div>', 'needs_reconnect'))
    expect(folded(root, 'drive').map((e) => e.id)).toEqual(['drive.connect', 'drive.what', 'drive.cancel', 'drive.open-folder', 'drive.mine'])
  })

  it('folded never names Connect again while Google asks to sign in again, as on a build that cannot sign in (B-4)', () => {
    setup(
      '<div id="settings-group-drive">' +
        '<section id="shared-settings" data-state="needs_reconnect"><p class="shared-intro" hidden></p><div class="shared-body">' +
        '<p>This build can’t connect to Google Drive. The released Mac app can.</p>' +
        '<div class="shared-actions"><button data-shared-focus="disconnect">Disconnect</button></div><div class="shared-projects"></div></div>' +
        '<details class="shared-what" hidden><summary>What is copied</summary></details></section>' +
        '</div>',
    )
    expect(folded(root, 'drive').map((e) => e.id)).toEqual(['drive.connect', 'drive.what', 'drive.cancel', 'drive.open-folder', 'drive.mine'])
  })

  it('folded skips a block whose off matches inside within', () => {
    setup(
      '<div id="settings-group-macs"><section id="relay-settings">' +
        '<p id="relay-unavailable">The relay needs the Agent Inbox app.</p>' +
        '</section></div>',
    )
    expect(folded(root, 'macs').filter((e) => e.id.startsWith('macs.relay-'))).toEqual([])
  })

  it('folded skips a block whose within is hidden', () => {
    setup(
      '<div id="settings-group-agents">' +
        '<div class="agents-status">Agents</div><button class="agents-setup-btn">Set up agents</button>' +
        '<div class="runtimes-status">Old runtimes</div>' +
        '<section id="launch-settings" hidden><input id="launch-switch"></section>' +
        '</div>',
    )
    expect(folded(root, 'agents').map((e) => e.id)).not.toContain('agents.max-sessions')
    expect(folded(root, 'agents')).toEqual([])
  })

  it('folded never names an entry without when words', () => {
    setup('<div id="settings-group-general"></div><div id="settings-group-inbox"></div>')
    expect(folded(root, 'general')).toEqual([])
    expect(folded(root, 'inbox')).toEqual([])
  })
})
