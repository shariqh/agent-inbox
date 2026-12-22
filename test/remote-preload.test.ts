// The two bridges of the hub view (#617, PR 3b; design §3.3 "The bridge"):
// electron/remote-preload.cjs is the hub view's only preload and exposes exactly `agentInboxDesk`;
// electron/setup-preload.cjs gains the local `agentInboxDesk` and `agentInboxConnect`. Each preload
// runs for real against a fake `electron`, so its checks are exercised rather than pinned as text.
// Every answer is rebuilt field by field, so a hostile or careless main cannot pass more through.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import hubViewModule from '../electron/hub-view.cjs'

const read = (rel: string) => readFileSync(join(import.meta.dirname, '..', rel), 'utf8')

type Listener = (...args: unknown[]) => void
type Bridge = Record<string, (...args: unknown[]) => unknown>

// `window`: what the preload sees as its window (a sandboxed preload's global), for the view preferences it
// seeds into the page's storage before the page's own scripts run; none by default
function loadPreload(file: string, answer: (channel: string, ...args: unknown[]) => unknown, options: { window?: unknown } = {}) {
  const exposed: Record<string, unknown> = {}
  const listeners = new Map<string, Set<Listener>>()
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => answer(channel, ...args))
  const sendSync = vi.fn((channel: string, ...args: unknown[]) => answer(channel, ...args))
  const electron = {
    contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api } },
    ipcRenderer: {
      invoke,
      sendSync,
      on: (channel: string, fn: Listener) => { if (!listeners.has(channel)) listeners.set(channel, new Set()); listeners.get(channel)!.add(fn) },
      removeListener: (channel: string, fn: Listener) => { listeners.get(channel)?.delete(fn) },
    },
  }
  const required: string[] = []
  const factory = vm.runInThisContext(`(function (require, process, window) {\n${read(file)}\n})`, { filename: file }) as
    (require: (id: string) => unknown, process: { argv: string[] }, window: unknown) => void
  factory((id) => {
    required.push(id)
    if (id !== 'electron') throw new Error(`unexpected require ${id}`)
    return electron
  }, { argv: [] }, options.window)
  const emit = (channel: string, ...args: unknown[]) => { for (const fn of listeners.get(channel) ?? []) fn({ sender: 'main' }, ...args) }
  return { exposed, invoke, sendSync, emit, listeners, required }
}

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)) }

const HUB = { mode: 'hub', label: 'studio', state: 'online', version: '2.12.0' }
const HOSTILE = {
  ...HUB, id: '0123abcd', origin: 'https://hub.example.ts.net', reason: 'node_changed', secret: 'q7Rk2mVx9LpZt4WcYb8NsDf3HjGu6EaQo1XiKvTn0yM',
  node: 'nHubStable1CNTRL', device: '3f9c0a1b2d4e5f60', nested: { secret: 'x' },
}

describe('remote-preload.cjs: the hub view’s only bridge', () => {
  it('exposes exactly agentInboxDesk, with exactly its thirteen members, and requires only electron', () => {
    const { exposed, required } = loadPreload('electron/remote-preload.cjs', () => null)
    expect(Object.keys(exposed)).toEqual(['agentInboxDesk'])
    // #617 PR 4b: `open` added deliberately, for Open desk; #634: `filesAvailable` and `openFile`, for a card's files;
    // the shared location's browser sign-in: `signInBegin`, `signInOpen` and `signInCancel`; Settings slice 2:
    // `openSettings` (This Mac's Settings), `preferences` and `onPreferences` (this Mac's view preferences, read only)
    expect(Object.keys(exposed.agentInboxDesk as object).sort()).toEqual([
      'available', 'connection', 'filesAvailable', 'onConnection', 'onPreferences', 'open', 'openFile', 'openSettings', 'preferences', 'retry',
      'signInBegin', 'signInCancel', 'signInOpen',
    ])
    expect(required).toEqual(['electron'])
  })

  // #617 PR 4b
  it('available() asks main, and passes on only whether Open desk may show', async () => {
    const yes = loadPreload('electron/remote-preload.cjs', () => ({ open: true, command: 'ssh -t studio {attach}' }))
    const desk = yes.exposed.agentInboxDesk as Bridge
    expect(await desk.available!()).toEqual({ open: true })
    expect(yes.invoke.mock.calls).toEqual([['agent-inbox:desk-available']])
    expect(await desk.available!('extra')).toEqual({ open: false })
    expect(yes.invoke).toHaveBeenCalledTimes(1)
    for (const answer of [{ open: 'yes' }, { available: false }, null, [true], { open: 1 }]) {
      expect(await (loadPreload('electron/remote-preload.cjs', () => answer).exposed.agentInboxDesk as Bridge).available!()).toEqual({ open: false })
    }
    const failing = loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') })
    expect(await (failing.exposed.agentInboxDesk as Bridge).available!()).toEqual({ open: false })
  })

  it('open() sends a fresh { session } and nothing else', async () => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ok: true }))
    const desk = exposed.agentInboxDesk as Bridge
    const given = { session: '00000000-0000-4000-8000-000000000001' }
    expect(await desk.open!(given)).toEqual({ ok: true })
    expect(await desk.open!({ session: 'launch:11111111-2222-4333-8444-555555555555' })).toEqual({ ok: true })
    expect(invoke.mock.calls).toEqual([
      ['agent-inbox:desk-open', { session: '00000000-0000-4000-8000-000000000001' }],
      ['agent-inbox:desk-open', { session: 'launch:11111111-2222-4333-8444-555555555555' }],
    ])
    expect(invoke.mock.calls[0]![1]).not.toBe(given)
  })

  it.each([
    ['nothing', []],
    ['two arguments', [{ session: 'abc' }, 'extra']],
    ['a string', ['abc']],
    ['null', [null]],
    ['a list', [['abc']]],
    ['another key beside session', [{ session: 'abc', desk: 'my-desk' }]],
    ['a desk instead of a session', [{ desk: 'my-desk' }]],
    ['a session that is not text', [{ session: 7 }]],
    ['an empty session', [{ session: '' }]],
    ['a session with a space', [{ session: 'a b' }]],
    ['a session with a quote', [{ session: "a'b" }]],
    ['a session that starts with a dash', [{ session: '-x' }]],
    ['a session of 129 characters', [{ session: 'a'.repeat(129) }]],
  ])('open() refuses %s itself, without asking main', async (_label, args) => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ok: true }))
    expect(await (exposed.agentInboxDesk as Bridge).open!(...args)).toEqual({ ok: false, reason: 'bad_request' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it.each([
    ['an open', { ok: true, terminal: 'iterm2', file: '/Users/x/desk.command' }, { ok: true }],
    ['an open with a notice', { ok: true, notice: 'iTerm2 could not be opened, so Terminal was opened instead.' },
      { ok: true, notice: 'iTerm2 could not be opened, so Terminal was opened instead.' }],
    ['a notice with a control character', { ok: true, notice: 'a\u0000b' }, { ok: true }],
    ['a notice over 200 characters', { ok: true, notice: 'x'.repeat(201) }, { ok: true }],
    ['each fixed refusal', { ok: false, reason: 'not_on_hub', detail: 'studio' }, { ok: false, reason: 'not_on_hub' }],
    ['a refusal word that is not one of them', { ok: false, reason: 'rm -rf' }, { ok: false, reason: 'failed' }],
    ['ok that is not true', { ok: 'yes' }, { ok: false, reason: 'failed' }],
    ['nothing', null, { ok: false, reason: 'failed' }],
  ])('open() reduces %s', async (_label, value, expected) => {
    const { exposed } = loadPreload('electron/remote-preload.cjs', () => value)
    expect(await (exposed.agentInboxDesk as Bridge).open!({ session: 'abc' })).toEqual(expected)
  })

  // #634
  it('filesAvailable() asks main, and passes on only whether files may open here', async () => {
    const yes = loadPreload('electron/remote-preload.cjs', () => ({ files: true, dir: '/Users/x/hub-files' }))
    const desk = yes.exposed.agentInboxDesk as Bridge
    expect(await desk.filesAvailable!()).toEqual({ files: true })
    expect(yes.invoke.mock.calls).toEqual([['agent-inbox:desk-files-available']])
    expect(await desk.filesAvailable!('extra')).toEqual({ files: false })
    expect(yes.invoke).toHaveBeenCalledTimes(1)
    for (const answer of [{ files: 'yes' }, { open: true }, null, [true], { files: 1 }]) {
      expect(await (loadPreload('electron/remote-preload.cjs', () => answer).exposed.agentInboxDesk as Bridge).filesAvailable!()).toEqual({ files: false })
    }
    const failing = loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') })
    expect(await (failing.exposed.agentInboxDesk as Bridge).filesAvailable!()).toEqual({ files: false })
  })

  it('openFile() sends a fresh { kind, id, path } and nothing else', async () => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ok: true, file: '/Users/x/hub-files/spec.md' }))
    const desk = exposed.agentInboxDesk as Bridge
    const given = { kind: 'item', id: '6f1c2d3e-4a5b-4c6d-8e7f-001122334455', path: '/Users/owner/docs/spec.md' }
    expect(await desk.openFile!(given)).toEqual({ ok: true })
    expect(await desk.openFile!({ path: '~/notes/ü.txt', kind: 'row', id: 'r1' })).toEqual({ ok: true })
    expect(invoke.mock.calls).toEqual([
      ['agent-inbox:desk-open-file', { kind: 'item', id: '6f1c2d3e-4a5b-4c6d-8e7f-001122334455', path: '/Users/owner/docs/spec.md' }],
      ['agent-inbox:desk-open-file', { kind: 'row', id: 'r1', path: '~/notes/ü.txt' }],
    ])
    expect(invoke.mock.calls[0]![1]).not.toBe(given)
  })

  it.each([
    ['nothing', []],
    ['two arguments', [{ kind: 'item', id: 'i1', path: '/a/b.md' }, 'extra']],
    ['a string', ['/a/b.md']],
    ['null', [null]],
    ['an extra key', [{ kind: 'item', id: 'i1', path: '/a/b.md', root: '/a' }]],
    ['a missing key', [{ kind: 'item', path: '/a/b.md' }]],
    ['another kind', [{ kind: 'message', id: 'i1', path: '/a/b.md' }]],
    ['an id with a slash', [{ kind: 'item', id: 'a/b', path: '/a/b.md' }]],
    ['a path that is not text', [{ kind: 'item', id: 'i1', path: 7 }]],
    ['an empty path', [{ kind: 'item', id: 'i1', path: '' }]],
    ['a path with a control character', [{ kind: 'item', id: 'i1', path: '/a/b\u0000.md' }]],
    ['a path over 4,096 characters', [{ kind: 'item', id: 'i1', path: `/${'a'.repeat(4096)}.md` }]],
  ])('openFile() refuses %s itself, without asking main', async (_label, args) => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ok: true }))
    expect(await (exposed.agentInboxDesk as Bridge).openFile!(...args)).toEqual({ ok: false, reason: 'bad_request' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('openFile() passes each fixed word on, and anything else, or a main that throws, reads as failed', async () => {
    for (const reason of ['unavailable', 'bad_request', 'no_gesture', 'busy', 'unreachable', 'old_hub', 'refused', 'not_linked', 'not_a_document', 'too_large', 'not_found', 'unreadable', 'failed', 'open_failed']) {
      const { exposed } = loadPreload('electron/remote-preload.cjs', () => ({ ok: false, reason, file: '/x' }))
      expect(await (exposed.agentInboxDesk as Bridge).openFile!({ kind: 'item', id: 'i1', path: '/a/b.md' })).toEqual({ ok: false, reason })
    }
    for (const value of [{ ok: false, reason: 'no_desk' }, { ok: 'yes' }, null]) {
      const { exposed } = loadPreload('electron/remote-preload.cjs', () => value)
      expect(await (exposed.agentInboxDesk as Bridge).openFile!({ kind: 'item', id: 'i1', path: '/a/b.md' })).toEqual({ ok: false, reason: 'failed' })
    }
    const failing = loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') })
    expect(await (failing.exposed.agentInboxDesk as Bridge).openFile!({ kind: 'item', id: 'i1', path: '/a/b.md' })).toEqual({ ok: false, reason: 'failed' })
  })

  it('open() passes each fixed refusal word on, and a main that throws reads as failed', async () => {
    for (const reason of ['unavailable', 'bad_request', 'no_gesture', 'busy', 'no_command', 'unreachable', 'not_found', 'no_desk', 'not_on_hub', 'failed', 'terminal_failed']) {
      const { exposed } = loadPreload('electron/remote-preload.cjs', () => ({ ok: false, reason }))
      expect(await (exposed.agentInboxDesk as Bridge).open!({ session: 'abc' })).toEqual({ ok: false, reason })
    }
    const failing = loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') })
    expect(await (failing.exposed.agentInboxDesk as Bridge).open!({ session: 'abc' })).toEqual({ ok: false, reason: 'failed' })
  })

  it('connection() rebuilds main’s answer field by field: mode, label, state and version only', async () => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => HOSTILE)
    const desk = exposed.agentInboxDesk as Bridge
    const answer = await desk.connection!()
    expect(answer).toEqual(HUB)
    expect(Object.keys(answer as object)).toEqual(['mode', 'label', 'state', 'version'])
    expect(invoke.mock.calls).toEqual([['agent-inbox:desk-connection']])
  })

  it.each([
    ['main refused', { available: false }, null],
    ['not a hub', { mode: 'local' }, null],
    ['an unknown state', { ...HUB, state: 'gone' }, null],
    ['a list', [HUB], null],
    ['nothing', null, null],
    ['a label over 40 characters', { ...HUB, label: 'x'.repeat(41) }, { ...HUB, label: '' }],
    ['a label with a control character', { ...HUB, label: 'stu\u0000dio' }, { ...HUB, label: '' }],
    ['a label that is not text', { ...HUB, label: { toString: (): string => 'x' } }, { ...HUB, label: '' }],
    ['a version over 64 characters', { ...HUB, version: '1'.repeat(65) }, { ...HUB, version: null }],
    ['a version that is a number', { ...HUB, version: 2 }, { ...HUB, version: null }],
    ['no version', { ...HUB, version: null }, { ...HUB, version: null }],
  ])('connection() for %s', async (_label, value, expected) => {
    const { exposed } = loadPreload('electron/remote-preload.cjs', () => value)
    expect(await (exposed.agentInboxDesk as Bridge).connection!()).toEqual(expected)
  })

  it('connection() with arguments, or a main that throws, answers null', async () => {
    const extra = loadPreload('electron/remote-preload.cjs', () => HUB)
    expect(await (extra.exposed.agentInboxDesk as Bridge).connection!('please')).toBeNull()
    expect(extra.invoke).not.toHaveBeenCalled()
    const failing = loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') })
    expect(await (failing.exposed.agentInboxDesk as Bridge).connection!()).toBeNull()
  })

  it('onConnection(callback) asks main again on each change, ignores what the message carries, and unsubscribes', async () => {
    let state = 'online'
    const { exposed, emit, listeners, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ...HOSTILE, state }))
    const desk = exposed.agentInboxDesk as Bridge
    const seen: unknown[] = []
    const unsubscribe = desk.onConnection!((value: unknown) => seen.push(value)) as () => void
    expect(typeof unsubscribe).toBe('function')
    emit('agent-inbox:desk-changed', { ...HOSTILE, carried: 'x' })
    await settle()
    state = 'retrying'
    emit('agent-inbox:desk-changed')
    await settle()
    expect(seen).toEqual([HUB, { ...HUB, state: 'retrying' }])
    expect(invoke.mock.calls).toEqual([['agent-inbox:desk-connection'], ['agent-inbox:desk-connection']])
    unsubscribe()
    expect(listeners.get('agent-inbox:desk-changed')!.size).toBe(0)
    emit('agent-inbox:desk-changed')
    await settle()
    expect(seen).toHaveLength(2)
  })

  it('onConnection() calls back nothing main refuses, and survives a callback that throws', async () => {
    let answer: unknown = { available: false }
    const { exposed, emit } = loadPreload('electron/remote-preload.cjs', () => answer)
    const desk = exposed.agentInboxDesk as Bridge
    const seen: unknown[] = []
    desk.onConnection!((value: unknown) => seen.push(value))
    desk.onConnection!(() => { throw new Error('page bug') })
    emit('agent-inbox:desk-changed')
    await settle()
    expect(seen).toEqual([])
    answer = HUB
    emit('agent-inbox:desk-changed')
    await settle()
    expect(seen).toEqual([HUB])
  })

  it('onConnection() without a function registers nothing', () => {
    const { exposed, listeners } = loadPreload('electron/remote-preload.cjs', () => HUB)
    const unsubscribe = (exposed.agentInboxDesk as Bridge).onConnection!('not a function')
    expect(typeof unsubscribe).toBe('function')
    expect(listeners.size).toBe(0)
  })

  it('retry() asks main and passes on only whether it was taken', async () => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ok: true, state: 'online', secret: 'x' }))
    const desk = exposed.agentInboxDesk as Bridge
    expect(await desk.retry!()).toEqual({ ok: true })
    expect(invoke.mock.calls).toEqual([['agent-inbox:desk-retry']])
    expect(await desk.retry!('now')).toEqual({ ok: false })
    expect(invoke).toHaveBeenCalledTimes(1)
    const refused = loadPreload('electron/remote-preload.cjs', () => ({ ok: 'yes' }))
    expect(await (refused.exposed.agentInboxDesk as Bridge).retry!()).toEqual({ ok: false })
    const failing = loadPreload('electron/remote-preload.cjs', () => { throw new Error('x') })
    expect(await (failing.exposed.agentInboxDesk as Bridge).retry!()).toEqual({ ok: false })
  })

  // the shared location's browser sign-in, the same shapes as agentInboxShared's on This Mac (test/main-ipc.test.ts)
  it('signInBegin() asks with nothing and passes on only true; anything else is false', async () => {
    const yes = loadPreload('electron/remote-preload.cjs', () => true)
    const desk = yes.exposed.agentInboxDesk as Bridge
    expect(await desk.signInBegin!()).toBe(true)
    expect(yes.invoke.mock.calls).toEqual([['agent-inbox:desk-sign-in-begin']])
    expect(await desk.signInBegin!('more')).toBe(false)
    expect(yes.invoke).toHaveBeenCalledTimes(1)
    for (const answer of [null, false, 'true', 1, { ok: true }, { port: 51234 }]) {
      expect(await (loadPreload('electron/remote-preload.cjs', () => answer).exposed.agentInboxDesk as Bridge).signInBegin!(), JSON.stringify(answer)).toBe(false)
    }
    expect(await (loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') }).exposed.agentInboxDesk as Bridge).signInBegin!()).toBe(false)
  })

  it('signInOpen(url) passes on only a string of at most 2,048 characters, and only a fresh answer of the known shapes', async () => {
    const STATE = 'b'.repeat(64)
    const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth?x=1'
    const answers: unknown[] = [
      { code: '4/0AbC', state: STATE }, { error: 'access_denied' }, { error: 'other' },
      ...['bad_url', 'no_wait', 'browser', 'timeout', 'cancelled'].map((problem) => ({ problem })),
    ]
    for (const answer of answers) {
      const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ...answer as object, extra: 'x' }))
      expect(await (exposed.agentInboxDesk as Bridge).signInOpen!(AUTH)).toEqual(answer)
      expect(invoke.mock.calls).toEqual([['agent-inbox:desk-sign-in-open', AUTH]])
    }
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => answers[0])
    const desk = exposed.agentInboxDesk as Bridge
    for (const args of [[], [7], [{ url: AUTH }], [AUTH, 'more'], ['x'.repeat(2049)]]) {
      expect(await desk.signInOpen!(...args)).toEqual({ problem: 'bad_url' })
    }
    expect(invoke).not.toHaveBeenCalled()
    for (const odd of [null, { code: 'c', state: 'short' }, { error: 'server_error' }, { problem: 'failed' }, { problem: 'no_listener' }, { problem: 'interrupted' }, { ok: true },
      { code: 'a b', state: STATE }, { code: 'x'.repeat(513), state: STATE }]) {
      expect(await (loadPreload('electron/remote-preload.cjs', () => odd).exposed.agentInboxDesk as Bridge).signInOpen!(AUTH), JSON.stringify(odd).slice(0, 60)).toEqual({ problem: 'bad_url' })
    }
    // the longest code it passes on
    expect(await (loadPreload('electron/remote-preload.cjs', () => ({ code: '~'.repeat(512), state: STATE })).exposed.agentInboxDesk as Bridge).signInOpen!(AUTH))
      .toEqual({ code: '~'.repeat(512), state: STATE })
  })

  it('signInCancel() asks with nothing and answers null', async () => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', () => ({ ok: true }))
    const desk = exposed.agentInboxDesk as Bridge
    expect(await desk.signInCancel!()).toBeNull()
    expect(await desk.signInCancel!('more')).toBeNull()
    expect(invoke.mock.calls).toEqual([['agent-inbox:desk-sign-in-cancel']])
  })

  // Settings slice 2, decision 1: the hub page's Settings button asks for This Mac's Settings
  it('openSettings() asks main with nothing, and passes on only ok or a fixed refusal word', async () => {
    const yes = loadPreload('electron/remote-preload.cjs', () => ({ ok: true, window: 7 }))
    const desk = yes.exposed.agentInboxDesk as Bridge
    expect(await desk.openSettings!()).toEqual({ ok: true })
    expect(yes.invoke.mock.calls).toEqual([['agent-inbox:desk-open-settings']])
    for (const args of [['now'], [{}], [null], [undefined]]) expect(await desk.openSettings!(...args)).toEqual({ ok: false, reason: 'bad_request' })
    expect(yes.invoke).toHaveBeenCalledTimes(1)
    for (const reason of ['unavailable', 'bad_request', 'no_gesture', 'failed']) {
      expect(await (loadPreload('electron/remote-preload.cjs', () => ({ ok: false, reason, detail: 'x' })).exposed.agentInboxDesk as Bridge).openSettings!()).toEqual({ ok: false, reason })
    }
    for (const odd of [{ ok: false, reason: 'busy' }, { ok: false, reason: 'Nope <b>' }, { ok: 'yes' }, null, [true], 'ok']) {
      expect(await (loadPreload('electron/remote-preload.cjs', () => odd).exposed.agentInboxDesk as Bridge).openSettings!(), JSON.stringify(odd)).toEqual({ ok: false, reason: 'failed' })
    }
    expect(await (loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') }).exposed.agentInboxDesk as Bridge).openSettings!()).toEqual({ ok: false, reason: 'failed' })
  })

  // Settings slice 2, decision 3: this Mac's view preferences, read only
  const PREFS = { theme: 'light', motion: 'calm', sort: 'newest', later: false, groupPlans: true, copy: true }
  const answerPrefs = (value: unknown) => (channel: string) => (channel === 'agent-inbox:desk-preferences' || channel === 'agent-inbox:desk-preferences-seed' ? value : null)

  it('preferences() asks main with nothing, and rebuilds exactly the six values, each from its own list', async () => {
    const { exposed, invoke } = loadPreload('electron/remote-preload.cjs', answerPrefs({ ...PREFS, secret: 'x', hues: { a: 1 } }))
    const desk = exposed.agentInboxDesk as Bridge
    expect(await desk.preferences!()).toEqual(PREFS)
    expect(invoke.mock.calls).toEqual([['agent-inbox:desk-preferences']])
    expect(await desk.preferences!('more')).toBeNull()
    expect(invoke).toHaveBeenCalledTimes(1)
    for (const [key, odd] of [['theme', 'sepia'], ['motion', 'none'], ['sort', 'alpha'], ['later', 'false'], ['groupPlans', 1], ['copy', null], ['theme', undefined]] as const) {
      const got = await (loadPreload('electron/remote-preload.cjs', answerPrefs({ ...PREFS, [key]: odd })).exposed.agentInboxDesk as Bridge).preferences!()
      expect(got, `${key}: ${String(odd)}`).toBeNull()
    }
    for (const odd of [null, [PREFS], 'light', { available: false }]) {
      expect(await (loadPreload('electron/remote-preload.cjs', answerPrefs(odd)).exposed.agentInboxDesk as Bridge).preferences!()).toBeNull()
    }
    expect(await (loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') }).exposed.agentInboxDesk as Bridge).preferences!()).toBeNull()
  })

  it('onPreferences(callback) asks main again on each change, ignores what the message carries, skips a refusal, and unsubscribes', async () => {
    let answer: unknown = PREFS
    const { exposed, emit, listeners, invoke } = loadPreload('electron/remote-preload.cjs', (channel) => (channel === 'agent-inbox:desk-preferences' ? answer : null))
    const desk = exposed.agentInboxDesk as Bridge
    const seen: unknown[] = []
    const unsubscribe = desk.onPreferences!((value: unknown) => seen.push(value)) as () => void
    desk.onPreferences!(() => { throw new Error('page bug') })
    emit('agent-inbox:desk-preferences-changed', { ...PREFS, theme: 'dark' })
    await settle()
    answer = null
    emit('agent-inbox:desk-preferences-changed')
    await settle()
    answer = { ...PREFS, theme: 'system' }
    emit('agent-inbox:desk-preferences-changed')
    await settle()
    expect(seen).toEqual([PREFS, { ...PREFS, theme: 'system' }])
    expect(invoke.mock.calls.every(([channel]) => channel === 'agent-inbox:desk-preferences')).toBe(true)
    unsubscribe()
    expect(listeners.get('agent-inbox:desk-preferences-changed')!.size).toBe(1)
    expect(typeof desk.onPreferences!('not a function')).toBe('function')
    expect(listeners.get('agent-inbox:desk-preferences-changed')!.size).toBe(1)
  })

  it('seeds the six values into the page’s storage once, synchronously, as it loads, in the page’s own formats', () => {
    const stored = new Map<string, string>()
    const storage = { setItem: (key: string, value: string) => { stored.set(key, value) } }
    const { sendSync, invoke } = loadPreload('electron/remote-preload.cjs', answerPrefs({ ...PREFS, extra: 'x' }), { window: { localStorage: storage } })
    expect(sendSync.mock.calls).toEqual([['agent-inbox:desk-preferences-seed']])
    expect(invoke).not.toHaveBeenCalled()
    expect(Object.fromEntries(stored)).toEqual({
      'agent-inbox-theme': 'light', 'agent-inbox-motion': 'calm', 'agent-inbox-default-sort': 'newest',
      'agent-inbox-later-section': 'false', 'agent-inbox-group-plans': 'true', 'agent-inbox-copy-on-select': 'true',
    })
  })

  it('seeds nothing when main has nothing, answers a wrong shape, or throws, and a storage that throws stops nothing', () => {
    for (const odd of [null, { ...PREFS, theme: 'sepia' }, { ...PREFS, copy: 'yes' }, 'light', [PREFS]]) {
      const stored = new Map<string, string>()
      const preload = loadPreload('electron/remote-preload.cjs', answerPrefs(odd), { window: { localStorage: { setItem: (k: string, v: string) => stored.set(k, v) } } })
      expect(stored.size, JSON.stringify(odd)).toBe(0)
      expect(Object.keys(preload.exposed)).toEqual(['agentInboxDesk'])
    }
    const throwing = loadPreload('electron/remote-preload.cjs', () => { throw new Error('gone') }, { window: { localStorage: { setItem: () => {} } } })
    expect(Object.keys(throwing.exposed)).toEqual(['agentInboxDesk'])
    const full = loadPreload('electron/remote-preload.cjs', answerPrefs(PREFS), { window: { localStorage: { setItem: () => { throw new Error('quota') } } } })
    expect(Object.keys(full.exposed)).toEqual(['agentInboxDesk'])
    // no window (or none with storage): nothing to write to
    expect(Object.keys(loadPreload('electron/remote-preload.cjs', answerPrefs(PREFS), { window: {} }).exposed)).toEqual(['agentInboxDesk'])
  })

  it('writes the keys the page reads, and the three lists agree with the page’s own', async () => {
    const source = read('electron/remote-preload.cjs')
    const { THEME_STORAGE_KEY, THEME_PREFERENCES } = await import('../public/theme.js')
    const { ASK_SORT_OPTIONS } = await import('../public/rowview.js')
    const app = read('public/app.js')
    for (const key of [THEME_STORAGE_KEY, 'agent-inbox-motion', 'agent-inbox-default-sort', 'agent-inbox-later-section', 'agent-inbox-group-plans', 'agent-inbox-copy-on-select']) {
      expect(source, key).toContain(`'${key}'`)
    }
    expect(read('public/motion.js')).toContain("const MOTION_STORAGE_KEY = 'agent-inbox-motion'")
    expect(read('public/motion.js')).toContain("const MOTION_LEVELS = Object.freeze(['full', 'calm'])")
    expect(read('public/copy-on-select.js')).toContain("const PREFERENCE_KEY = 'agent-inbox-copy-on-select'")
    for (const line of ["const DEFAULT_SORT_KEY = 'agent-inbox-default-sort'", "const LATER_SECTION_KEY = 'agent-inbox-later-section'", "const GROUP_PLANS_KEY = 'agent-inbox-group-plans'"]) expect(app).toContain(line)
    expect(source).toContain(`theme: Object.freeze(${JSON.stringify(THEME_PREFERENCES).replaceAll('"', "'").replaceAll(',', ', ')})`)
    expect(source).toContain(`sort: Object.freeze(${JSON.stringify(ASK_SORT_OPTIONS.map((o) => o.value)).replaceAll('"', "'").replaceAll(',', ', ')})`)
    expect(source).toContain("motion: Object.freeze(['full', 'calm'])")
  })

  it('names no channel but its own twelve and the two change messages', () => {
    const source = read('electron/remote-preload.cjs')
    // Settings slice 2: desk-open-settings, desk-preferences, desk-preferences-seed and desk-preferences-changed added deliberately
    expect([...new Set([...source.matchAll(/'agent-inbox:[a-z-]+'/g)].map((m) => m[0]))].sort()).toEqual([
      "'agent-inbox:desk-available'", "'agent-inbox:desk-changed'", "'agent-inbox:desk-connection'", "'agent-inbox:desk-files-available'",
      "'agent-inbox:desk-open'", "'agent-inbox:desk-open-file'", "'agent-inbox:desk-open-settings'",
      "'agent-inbox:desk-preferences'", "'agent-inbox:desk-preferences-changed'", "'agent-inbox:desk-preferences-seed'", "'agent-inbox:desk-retry'",
      "'agent-inbox:desk-sign-in-begin'", "'agent-inbox:desk-sign-in-cancel'", "'agent-inbox:desk-sign-in-open'",
    ])
    expect(source.match(/exposeInMainWorld\(/g)).toHaveLength(1)
  })
})

describe('setup-preload.cjs: agentInboxDesk on This Mac', () => {
  // #787 All view, release 2: the laptop's window asks main's All channels for Open desk and a studio card's file;
  // main answers yes only while that window shows All (electron/desk-open.cjs and hub-files.cjs openFromAll)
  const SESSION = 'ab12cd34_00000000-0000-4000-8000-000000000001'
  const FILE = { kind: 'item', id: 'ab12cd34_6f1c2d3e-4a5b-4c6d-8e7f-001122334455', path: '/Users/owner/garden/watering-plan.md' }

  it('the local agentInboxDesk asks the All channels, with only the checked fields', async () => {
    const answers: Record<string, unknown> = {
      'agent-inbox:all-desk-available': { open: true, command: 'ssh -t studio {attach}' },
      'agent-inbox:all-desk-open': { ok: true, notice: 'Terminal was opened.', file: '/Users/owner/x.command' },
      'agent-inbox:all-files-available': { files: true, dir: '/Users/owner/hub-files' },
      'agent-inbox:all-open-file': { ok: false, reason: 'old_hub', detail: 'x' },
    }
    const { exposed, invoke } = loadPreload('electron/setup-preload.cjs', (channel) => answers[channel] ?? HOSTILE)
    const desk = exposed.agentInboxDesk as Bridge
    expect(Object.keys(desk).sort()).toEqual(['available', 'connection', 'filesAvailable', 'onConnection', 'open', 'openFile'])
    expect(await desk.available!()).toEqual({ open: true })
    const request = { session: SESSION }
    expect(await desk.open!(request)).toEqual({ ok: true, notice: 'Terminal was opened.' })
    expect(await desk.filesAvailable!()).toEqual({ files: true })
    expect(await desk.openFile!(FILE)).toEqual({ ok: false, reason: 'old_hub' })
    expect(await desk.connection!()).toEqual({ mode: 'local' })
    expect(invoke.mock.calls).toEqual([
      ['agent-inbox:all-desk-available'],
      ['agent-inbox:all-desk-open', { session: SESSION }],
      ['agent-inbox:all-files-available'],
      ['agent-inbox:all-open-file', FILE],
    ])
    // each request is a fresh copy
    expect(invoke.mock.calls[1]![1]).not.toBe(request)
    expect(invoke.mock.calls[3]![1]).not.toBe(FILE)

    // an extra key never reaches main, nor a long session, a bad kind, a path with a control character, or extra arguments
    invoke.mockClear()
    for (const args of [[{ session: SESSION, desk: 'api' }], [{ session: `ab12cd34_${'a'.repeat(129)}` }], [{ session: 7 }], [SESSION], [], [request, 'x']]) {
      expect(await desk.open!(...args), JSON.stringify(args)).toEqual({ ok: false, reason: 'bad_request' })
    }
    for (const args of [[{ ...FILE, mac: 'ab12cd34' }], [{ ...FILE, kind: 'board' }], [{ ...FILE, id: 'a'.repeat(138) }], [{ ...FILE, path: 'a\u0000b' }],
      [{ ...FILE, path: '' }], [{ kind: FILE.kind, id: FILE.id }], [], [FILE, 'x']]) {
      expect(await desk.openFile!(...args), JSON.stringify(args)).toEqual({ ok: false, reason: 'bad_request' })
    }
    expect(await desk.available!('x')).toEqual({ open: false })
    expect(await desk.filesAvailable!('x')).toEqual({ files: false })
    expect(invoke).not.toHaveBeenCalled()

    // answers are rebuilt field by field; anything odd, or a main that throws, says no or failed
    for (const [value, open, file] of [
      [{ open: 'yes', files: 1 }, { ok: false, reason: 'failed' }, { ok: false, reason: 'failed' }],
      [{ ok: false, reason: 'no_command' }, { ok: false, reason: 'no_command' }, { ok: false, reason: 'failed' }],
      [{ ok: false, reason: 'rm -rf' }, { ok: false, reason: 'failed' }, { ok: false, reason: 'failed' }],
      [{ ok: true, path: '/Users/owner/x' }, { ok: true }, { ok: true }],
      [null, { ok: false, reason: 'failed' }, { ok: false, reason: 'failed' }],
    ] as const) {
      const odd = loadPreload('electron/setup-preload.cjs', () => value).exposed.agentInboxDesk as Bridge
      expect(await odd.available!(), JSON.stringify(value)).toEqual({ open: false })
      expect(await odd.filesAvailable!(), JSON.stringify(value)).toEqual({ files: false })
      expect(await odd.open!({ session: SESSION }), JSON.stringify(value)).toEqual(open)
      expect(await odd.openFile!(FILE), JSON.stringify(value)).toEqual(file)
    }
    const failing = loadPreload('electron/setup-preload.cjs', () => { throw new Error('gone') }).exposed.agentInboxDesk as Bridge
    expect(await failing.available!()).toEqual({ open: false })
    expect(await failing.open!({ session: SESSION })).toEqual({ ok: false, reason: 'failed' })
    expect(await failing.filesAvailable!()).toEqual({ files: false })
    expect(await failing.openFile!(FILE)).toEqual({ ok: false, reason: 'failed' })
  })

  it('onConnection follows the connect change message', async () => {
    const { exposed, emit, listeners } = loadPreload('electron/setup-preload.cjs', () => HOSTILE)
    const desk = exposed.agentInboxDesk as Bridge
    const seen = vi.fn()
    const unsubscribe = desk.onConnection!(seen) as () => void
    emit('agent-inbox:connect-changed', HOSTILE)
    await settle()
    expect(seen).toHaveBeenCalledTimes(1)
    // the message carries nothing to the page
    expect(seen.mock.calls[0]).toEqual([])
    unsubscribe()
    emit('agent-inbox:connect-changed')
    await settle()
    expect(seen).toHaveBeenCalledTimes(1)
    expect(typeof desk.onConnection!('not a function')).toBe('function')
    expect([...listeners.keys()].filter((name) => name.includes('desk'))).toEqual([])
  })

  it('the preload\'s channel names equal ALL_DESK_CHANNELS and CONNECT_CHANNELS.changed', () => {
    const source = read('electron/setup-preload.cjs')
    const { ALL_DESK_CHANNELS, CONNECT_CHANNELS } = hubViewModule
    const desk = source.slice(source.indexOf("contextBridge.exposeInMainWorld('agentInboxDesk'"), source.indexOf("contextBridge.exposeInMainWorld('agentInboxConnect'"))
    for (const channel of [ALL_DESK_CHANNELS.available, ALL_DESK_CHANNELS.open, ALL_DESK_CHANNELS.filesAvailable, ALL_DESK_CHANNELS.openFile, CONNECT_CHANNELS.changed]) {
      expect(desk, channel).toContain(`'${channel}'`)
    }
    expect(desk.match(/'agent-inbox:[a-z-]+'/g)!.sort()).toEqual([
      `'${ALL_DESK_CHANNELS.available}'`, `'${ALL_DESK_CHANNELS.filesAvailable}'`, `'${ALL_DESK_CHANNELS.open}'`, `'${ALL_DESK_CHANNELS.openFile}'`,
      `'${CONNECT_CHANNELS.changed}'`, `'${CONNECT_CHANNELS.changed}'`,
    ].sort())
  })
})

const VIEW = {
  available: true, keychain: true, problem: null, showing: '0123abcd',
  hub: { id: '0123abcd', label: 'studio', origin: 'https://hub.example.ts.net', machine: 'studio', state: 'online', reason: null, deskCommand: 'ssh -t studio {attach}', scope: null, agents: null, ownerName: null, guest: false },
  joins: [],
}

describe('setup-preload.cjs: agentInboxConnect', () => {
  const load = (answer: (channel: string, ...args: unknown[]) => unknown) => {
    const loaded = loadPreload('electron/setup-preload.cjs', answer)
    return { ...loaded, connect: loaded.exposed.agentInboxConnect as Bridge }
  }

  it('has exactly its twelve members', () => {
    // #617 PR 4b: setDeskCommand added deliberately; #637: hubUpdate and updateHub; Settings slice 2: setViewPreferences and hubShared
    // Task 4.2: joinProject and leaveProject added deliberately
    expect(Object.keys(load(() => null).connect).sort()).toEqual([
      'connect', 'forget', 'hubShared', 'hubUpdate', 'joinProject', 'leaveProject', 'onChange', 'setDeskCommand', 'setViewPreferences', 'show', 'updateHub', 'view',
    ])
  })

  // Task 4.2: the friend's join choice, written by main
  describe('joinProject() and leaveProject()', () => {
    it('send exactly one hub id and two names, or one name, and rebuild the answer field by field', async () => {
      const { connect, invoke } = load((channel) => (channel === 'agent-inbox:connect-join-project'
        ? { ok: true, secret: 'x' }
        : { ok: true, posted: false, extra: 1 }))
      expect(await connect.joinProject!('0123abcd', 'garden', 'garden')).toEqual({ ok: true })
      expect(await connect.leaveProject!('garden')).toEqual({ ok: true, posted: false })
      expect(invoke.mock.calls).toEqual([['agent-inbox:connect-join-project', '0123abcd', 'garden', 'garden'], ['agent-inbox:connect-leave-project', 'garden']])
    })

    it.each([
      ['a refusal word', { ok: false, reason: 'not_shared', body: 'x' }, { ok: false, reason: 'not_shared' }],
      ['an odd word', { ok: false, reason: 'Not <b>' }, { ok: false, reason: 'failed' }],
      ['a leave whose post did not land', { ok: false, reason: 'unavailable', posted: false }, { ok: false, reason: 'unavailable', posted: false }],
      ['posted that is not a boolean', { ok: true, posted: 'yes' }, { ok: true }],
      ['main refusing the sender', { available: false, rules: [] }, { available: false }],
      ['nothing', undefined, { ok: false, reason: 'failed' }],
    ])('rebuild %s', async (_label, value, expected) => {
      const { connect } = load(() => value)
      expect(await connect.joinProject!('0123abcd', 'garden', 'garden')).toEqual(expected)
      expect(await connect.leaveProject!('garden')).toEqual(expected)
    })

    it.each([
      ['joinProject', []],
      ['joinProject', ['0123abcd', 'garden']],
      ['joinProject', ['0123ABCD', 'garden', 'garden']],
      ['joinProject', ['0123abcd', '', 'garden']],
      ['joinProject', ['0123abcd', 'garden', '@sessions']],
      ['joinProject', ['0123abcd', 'x'.repeat(255), 'garden']],
      ['joinProject', ['0123abcd', 'garden', 'garden', 'extra']],
      ['leaveProject', []],
      ['leaveProject', ['']],
      ['leaveProject', ['@mesh']],
      ['leaveProject', [7]],
      ['leaveProject', ['garden', 'extra']],
    ])('refuses %s with %j without asking main', async (method, args) => {
      const { connect, invoke } = load(() => ({ ok: true }))
      expect(await connect[method]!(...args)).toEqual({ available: false })
      expect(invoke).not.toHaveBeenCalled()
    })
  })

  it('passes where a guest hub lets this Mac\'s agents work, its owner\'s name and the joins, and reads anything else as none', async () => {
    const hubOf = async (hub: Record<string, unknown>, joins: unknown = []) =>
      (await load(() => ({ ...VIEW, hub: { ...VIEW.hub, scope: ['garden'], ...hub }, joins })).connect.view!()) as { hub: Record<string, unknown>; joins: unknown }
    expect((await hubOf({ agents: ['garden'], ownerName: 'Sam' })).hub).toMatchObject({ agents: ['garden'], ownerName: 'Sam' })
    expect((await hubOf({ agents: [] })).hub.agents).toEqual([])
    for (const bad of ['garden', [7], ['@sessions'], [''], Array(257).fill('a'), null, undefined]) {
      expect((await hubOf({ agents: bad })).hub.agents, JSON.stringify(bad)).toBeNull()
    }
    for (const bad of [7, '', 'x'.repeat(41), null, ' Sam', 'S\u0007m', '🌱'.repeat(41)]) expect((await hubOf({ ownerName: bad })).hub.ownerName, JSON.stringify(bad)).toBeNull()
    // main counts a name in code points (electron/remote-connect.cjs), so 40 emoji, 80 UTF-16 units, is a name
    expect((await hubOf({ ownerName: '🌱'.repeat(40) })).hub.ownerName).toBe('🌱'.repeat(40))
    expect((await hubOf({ ownerName: `${'x'.repeat(39)}🌱` })).hub.ownerName).toBe(`${'x'.repeat(39)}🌱`)
    expect((await hubOf({}, [{ project: 'shed', hubProject: 'garden', hub: 'x' }])).joins).toEqual([{ project: 'shed', hubProject: 'garden' }])
    for (const bad of ['shed', [{ project: '@mesh', hubProject: 'garden' }], [{ project: 'shed' }], [7], null]) {
      expect((await hubOf({}, bad)).joins, JSON.stringify(bad)).toEqual([])
    }
  })

  // Settings slice 2, decision 4: the hub's Google Drive, asked through main (electron/hub-shared.cjs)
  describe('hubShared()', () => {
    const ID = '0123abcd'
    const STATE = 's'.repeat(43)
    const STATUS = {
      available: true, kind: 'google-drive', label: 'Google Drive', state: 'connected', built_in: true, account: { email: 'owner@example.com' },
      folder: 'https://drive.google.com/drive/folders/abc', sign_in: null, problem: null, projects: { all: false, names: ['alpha'], open: ['alpha', 'beta'] },
      counts: { shared: 3, waiting: 1, failed: 2 }, failures: [{ reason: 'too_large', count: 2 }],
      today: { files: 4, bytes: 1234, files_limit: 300, bytes_limit: 524288000 }, paused: null,
    }

    it.each([
      ['status', [], []],
      ['connect', [{}], [{}]],
      ['finish', [{ state: STATE, code: '4/0Abc' }], [{ state: STATE, code: '4/0Abc' }]],
      ['finish', [{ state: STATE, error: 'access_denied' }], [{ state: STATE, error: 'access_denied' }]],
      ['disconnect', [{}], [{}]],
      ['projects', [{ all: false, names: ['alpha'] }], [{ all: false, names: ['alpha'] }]],
    ])('%s sends the id, the word and a fresh copy of exactly the hub\u2019s body', async (action, args, sent) => {
      const { connect, invoke } = load(() => ({ ok: true }))
      await connect.hubShared!(ID, action, ...args)
      expect(invoke.mock.calls).toEqual([['agent-inbox:connect-hub-shared', ID, action, ...sent]])
      if (args.length > 0) expect(invoke.mock.calls[0]![3]).not.toBe(args[0])
    })

    it.each([
      ['no arguments', []],
      ['an id in capitals', ['0123ABCD', 'status']],
      ['an id that is not text', [7, 'status']],
      ['an unknown action', [ID, 'delete']],
      ['a path as the action', [ID, '/api/shared-location']],
      ['a body for status', [ID, 'status', {}]],
      ['connect with no body', [ID, 'connect']],
      ['connect with a key', [ID, 'connect', { client_id: 'x' }]],
      ['two bodies', [ID, 'connect', {}, {}]],
      ['finish with a code and an error', [ID, 'finish', { state: STATE, code: 'c', error: 'e' }]],
      ['finish with a code holding a space', [ID, 'finish', { state: STATE, code: 'a b' }]],
      ['finish with a long state', [ID, 'finish', { state: 's'.repeat(129), code: 'c' }]],
      ['projects with a text switch', [ID, 'projects', { all: 'false', names: [] }]],
      ['projects with 201 names', [ID, 'projects', { all: false, names: Array.from({ length: 201 }, (_, i) => `p${i}`) }]],
      ['projects with a reserved name', [ID, 'projects', { all: false, names: ['@mesh'] }]],
      ['projects naming the relay’s reserved project', [ID, 'projects', { all: false, names: ['@relay'] }]],
      ['a body that is a list', [ID, 'disconnect', []]],
    ])('refuses %s without asking main', async (_label, args) => {
      const { connect, invoke } = load(() => ({ ok: true }))
      expect(await connect.hubShared!(...args)).toEqual({ available: false })
      expect(invoke).not.toHaveBeenCalled()
    })

    it('rebuilds the status field by field: nothing main did not mean to say gets through', async () => {
      const hostile = { ...STATUS, secret: 'q7Rk2mVx9LpZt4WcYb8NsDf3HjGu6EaQo1XiKvTn0yM', refresh_token: 'rt', account: { email: 'owner@example.com', token: 'x' }, projects: { ...STATUS.projects, extra: 1 } }
      expect(await load(() => hostile).connect.hubShared!(ID, 'status')).toEqual(STATUS)
      expect(await load(() => ({ ...STATUS, projects: { all: true, names: [] } })).connect.hubShared!(ID, 'status')).toMatchObject({ projects: { all: true, names: [] } })
      expect(await load(() => ({ ...STATUS, state: 'exploded' })).connect.hubShared!(ID, 'status')).toEqual({ ok: false, reason: 'failed' })
    })

    it('rebuilds the other answers, and any refusal word it does not know is failed', async () => {
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=abc'
      expect(await load(() => ({ ok: true, auth_url: url, expires_at: '2026-12-03T12:10:00.000Z', verifier: 'v' })).connect.hubShared!(ID, 'connect', {}))
        .toEqual({ ok: true, auth_url: url, expires_at: '2026-12-03T12:10:00.000Z' })
      expect(await load(() => ({ ok: true, auth_url: 'http://x/', expires_at: '2026-12-03T12:10:00.000Z' })).connect.hubShared!(ID, 'connect', {})).toEqual({ ok: false, reason: 'failed' })
      expect(await load(() => ({ ok: true, told_google: true, token: 'x' })).connect.hubShared!(ID, 'disconnect', {})).toEqual({ ok: true, told_google: true })
      expect(await load(() => ({ ok: true, told_google: false, problem: 'revoke_failed' })).connect.hubShared!(ID, 'disconnect', {})).toEqual({ ok: true, told_google: false, problem: 'revoke_failed' })
      expect(await load(() => ({ ok: true, names: ['x'] })).connect.hubShared!(ID, 'projects', { all: true, names: [] })).toEqual({ ok: true })
      for (const reason of ['old_hub', 'not_paired', 'unreachable', 'too_many', 'stale', 'no_keychain']) {
        expect(await load(() => ({ ok: false, reason, more: 1 })).connect.hubShared!(ID, 'connect', {})).toEqual({ ok: false, reason })
      }
      for (const odd of [{ ok: false, reason: 'forbidden' }, { ok: false, reason: 7 }, { ok: false }, 'text', null, []]) {
        expect(await load(() => odd).connect.hubShared!(ID, 'connect', {}), JSON.stringify(odd)).toEqual({ ok: false, reason: 'failed' })
      }
      expect(await load(() => ({ available: false })).connect.hubShared!(ID, 'status')).toEqual({ available: false })
      expect(await load(() => { throw new Error('gone') }).connect.hubShared!(ID, 'status')).toEqual({ ok: false, reason: 'failed' })
    })
  })

  // Settings slice 2, decision 3: the local page tells main its six view preferences; nothing comes back but ok
  const PREFS = { theme: 'system', motion: 'full', sort: 'oldest', later: true, groupPlans: false, copy: false }
  it('setViewPreferences() sends a fresh copy of exactly the six values, and rebuilds the answer', async () => {
    const { connect, invoke } = load(() => ({ ok: true, preferences: PREFS }))
    expect(await connect.setViewPreferences!(PREFS)).toEqual({ ok: true })
    expect(invoke.mock.calls).toEqual([['agent-inbox:connect-view-preferences', PREFS]])
    expect(invoke.mock.calls[0]![1]).not.toBe(PREFS)
    expect(await load(() => ({ available: false })).connect.setViewPreferences!(PREFS)).toEqual({ available: false })
    expect(await load(() => { throw new Error('gone') }).connect.setViewPreferences!(PREFS)).toEqual({ ok: false, reason: 'failed' })
  })

  it.each([
    ['nothing', []],
    ['two arguments', [PREFS, 'extra']],
    ['a seventh key', [{ ...PREFS, hues: '{}' }]],
    ['a missing key', [{ theme: 'dark', motion: 'full', sort: 'priority', later: true, groupPlans: false }]],
    ['a theme off the list', [{ ...PREFS, theme: 'sepia' }]],
    ['a motion off the list', [{ ...PREFS, motion: 'off' }]],
    ['a sort off the list', [{ ...PREFS, sort: 'alpha' }]],
    ['a switch as text', [{ ...PREFS, later: 'true' }]],
    ['a list', [[PREFS]]],
    ['null', [null]],
  ])('setViewPreferences() refuses %s without asking main', async (_label, args) => {
    const { connect, invoke } = load(() => ({ ok: true }))
    expect(await connect.setViewPreferences!(...args)).toEqual({ available: false })
    expect(invoke).not.toHaveBeenCalled()
  })

  // #637
  it('hubUpdate() and updateHub() send exactly one hub id, and rebuild the answer field by field', async () => {
    const answer = {
      ok: true, phase: 'idle', version: '2.14.1', status: 'available', newer: '2.15.0', canStart: true, reason: null,
      url: 'https://example.com/', secret: 'x'.repeat(43),
    }
    const { connect, invoke } = load((channel) => (channel === 'agent-inbox:connect-hub-update' ? answer : { ok: true, version: '9.9.9' }))
    expect(await connect.hubUpdate!('0123abcd')).toEqual({ ok: true, phase: 'idle', version: '2.14.1', status: 'available', newer: '2.15.0', canStart: true, reason: null })
    expect(await connect.updateHub!('0123abcd')).toEqual({ ok: true })
    expect(invoke.mock.calls).toEqual([['agent-inbox:connect-hub-update', '0123abcd'], ['agent-inbox:connect-hub-update-start', '0123abcd']])
  })

  it.each(['idle', 'updating', 'restarting', 'done', 'failed', 'not_back', 'offline', 'old_hub', 'refused', 'unreadable'])('hubUpdate() takes the phase word %s', async (phase) => {
    expect(await load(() => ({ ok: true, phase, version: null, status: null, newer: null, canStart: false, reason: null })).connect.hubUpdate!('0123abcd'))
      .toMatchObject({ ok: true, phase })
  })

  it('hubUpdate() drops a field of the wrong shape, and refuses an unknown phase whole', async () => {
    const odd = { ok: true, phase: 'idle', version: '2.14.1 (beta)', status: 'Some Words', newer: 7, canStart: 'yes', reason: 'not_here' }
    expect(await load(() => odd).connect.hubUpdate!('0123abcd')).toEqual({ ok: true, phase: 'idle', version: null, status: null, newer: null, canStart: false, reason: 'not_here' })
    expect(await load(() => ({ ...odd, phase: 'exploded' })).connect.hubUpdate!('0123abcd')).toEqual({ ok: false, reason: 'not_here' })
    expect(await load(() => ({ ok: false, reason: 'not_found' })).connect.hubUpdate!('0123abcd')).toEqual({ ok: false, reason: 'not_found' })
    expect(await load(() => ({ available: false })).connect.hubUpdate!('0123abcd')).toEqual({ available: false })
    expect(await load(() => { throw new Error('gone') }).connect.hubUpdate!('0123abcd')).toEqual({ ok: false, reason: 'failed' })
    expect(await load(() => ({ ok: false, reason: 'setup_running' })).connect.updateHub!('0123abcd')).toEqual({ ok: false, reason: 'setup_running' })
  })

  it.each([
    ['nothing', []],
    ['two arguments', ['0123abcd', 'extra']],
    ['a version', ['2.15.0']],
    ['an id in capitals', ['0123ABCD']],
    ['an object', [{ id: '0123abcd' }]],
  ])('hubUpdate() and updateHub() refuse %s without asking main', async (_label, args) => {
    const { connect, invoke } = load(() => ({ ok: true }))
    expect(await connect.hubUpdate!(...args)).toEqual({ available: false })
    expect(await connect.updateHub!(...args)).toEqual({ available: false })
    expect(invoke).not.toHaveBeenCalled()
  })

  // #617 PR 4b
  it('setDeskCommand() sends a fresh { id, command } and nothing else, and rebuilds the answer', async () => {
    const { connect, invoke } = load(() => ({ ok: false, reason: 'cancelled', command: 'x' }))
    const given = { id: '0123abcd', command: 'ssh -t studio {attach}' }
    expect(await connect.setDeskCommand!(given)).toEqual({ ok: false, reason: 'cancelled' })
    expect(await connect.setDeskCommand!({ id: '0123abcd', command: '' })).toEqual({ ok: false, reason: 'cancelled' })
    expect(invoke.mock.calls).toEqual([
      ['agent-inbox:connect-desk-command', { id: '0123abcd', command: 'ssh -t studio {attach}' }],
      ['agent-inbox:connect-desk-command', { id: '0123abcd', command: '' }],
    ])
    expect(invoke.mock.calls[0]![1]).not.toBe(given)
    expect(await load(() => ({ ok: true, deskCommand: 'x' })).connect.setDeskCommand!(given)).toEqual({ ok: true })
  })

  it.each([
    ['nothing', []],
    ['two arguments', [{ id: '0123abcd', command: 'x {desk}' }, 'extra']],
    ['no command', [{ id: '0123abcd' }]],
    ['no id', [{ command: 'x {desk}' }]],
    ['a third key', [{ id: '0123abcd', command: 'x {desk}', host: 'studio' }]],
    ['a command that is not text', [{ id: '0123abcd', command: 7 }]],
    ['an id that is not text', [{ id: 7, command: 'x {desk}' }]],
    ['a list', [['0123abcd', 'x {desk}']]],
  ])('setDeskCommand() refuses %s without asking main', async (_label, args) => {
    const { connect, invoke } = load(() => ({ ok: true }))
    expect(await connect.setDeskCommand!(...args)).toEqual({ available: false })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('passes each call on with exactly its arguments, as a fresh copy', async () => {
    const { connect, invoke } = load(() => ({ ok: true }))
    await connect.view!()
    await connect.connect!({ address: 'hub.example.ts.net', code: '7K3QX-9M2PD', replace: true, extra: 'dropped' })
    await connect.connect!({ address: 'hub.example.ts.net', code: '7K3QX-9M2PD' })
    await connect.forget!('0123abcd')
    await connect.show!(null)
    await connect.show!('0123abcd')
    expect(invoke.mock.calls).toEqual([
      ['agent-inbox:connect-view'],
      ['agent-inbox:connect-connect', { address: 'hub.example.ts.net', code: '7K3QX-9M2PD', replace: true }],
      ['agent-inbox:connect-connect', { address: 'hub.example.ts.net', code: '7K3QX-9M2PD', replace: false }],
      ['agent-inbox:connect-forget', '0123abcd'],
      ['agent-inbox:connect-show', null],
      ['agent-inbox:connect-show', '0123abcd'],
    ])
  })

  it.each([
    ['view', ['extra']],
    ['connect', []],
    ['connect', ['hub.example.ts.net']],
    ['connect', [{ address: 'hub.example.ts.net' }]],
    ['connect', [{ address: 1, code: '7K3QX-9M2PD' }]],
    ['connect', [{ address: 'hub.example.ts.net', code: '7K3QX-9M2PD', replace: 'yes' }]],
    ['connect', [{ address: 'h', code: 'c' }, 'extra']],
    ['forget', []],
    ['forget', [7]],
    ['forget', ['x'.repeat(65)]],
    ['show', []],
    ['show', [undefined]],
    ['show', [7]],
    ['show', ['0123abcd', 'extra']],
  ])('refuses %s with %j without asking main', async (method, args) => {
    const { connect, invoke } = load(() => ({ ok: true }))
    expect(await connect[method]!(...args)).toEqual({ available: false })
    expect(invoke).not.toHaveBeenCalled()
  })

  // #787: which of the three Inboxes is on screen
  it('passes mode', async () => {
    for (const mode of ['this', 'hub', 'all']) {
      expect(await load(() => ({ ...VIEW, mode })).connect.view!(), mode).toEqual({ ...VIEW, mode })
    }
  })

  it('drops an unknown mode', async () => {
    for (const mode of ['both', 'All', '', 7, null, { mode: 'all' }, undefined]) {
      const got = await load(() => ({ ...VIEW, mode })).connect.view!() as Record<string, unknown>
      expect(got, JSON.stringify(mode)).toEqual(VIEW)
      expect(got).not.toHaveProperty('mode')
    }
  })

  it('show(\'all\') reaches connect-show', async () => {
    const { connect, invoke } = load(() => ({ ok: true, extra: 'x' }))
    expect(await connect.show!('all')).toEqual({ ok: true })
    expect(invoke.mock.calls).toEqual([['agent-inbox:connect-show', 'all']])
  })

  it('rebuilds view() field by field', async () => {
    const hostile = { ...VIEW, secret: 'x', hub: { ...VIEW.hub, node: 'nHub', device: '3f9c0a1b2d4e5f60', secret: 'blob' } }
    const { connect } = load(() => hostile)
    expect(await connect.view!()).toEqual(VIEW)
    const odd = load(() => ({ ...VIEW, hub: { ...VIEW.hub, id: 'ZZZ', origin: 'javascript:x' }, problem: 'forget_not_saved', showing: 'nope' }))
    expect(await odd.connect.view!()).toEqual({ available: true, keychain: true, problem: 'forget_not_saved', showing: null, hub: null, joins: [] })
    // #617 PR 4b: a saved command that is not text of 1 to 512 characters reads as none
    for (const deskCommand of [7, '', 'x'.repeat(513), null]) {
      const got = await load(() => ({ ...VIEW, hub: { ...VIEW.hub, deskCommand } })).connect.view!() as { hub: { deskCommand: unknown } }
      expect(got.hub.deskCommand).toBeNull()
    }
  })

  it('passes whether the stored pairing is a guest\'s (#701), as exactly true or false', async () => {
    const guestOf = async (guest: unknown) => ((await load(() => ({ ...VIEW, hub: { ...VIEW.hub, guest } })).connect.view!()) as { hub: { guest: unknown } }).hub.guest
    expect(await guestOf(true)).toBe(true)
    for (const other of [false, 'true', 1, null, undefined]) expect(await guestOf(other), String(other)).toBe(false)
  })

  it('passes a guest hub\'s projects (#701), and reads any other scope as none', async () => {
    const scopeOf = async (scope: unknown) => ((await load(() => ({ ...VIEW, hub: { ...VIEW.hub, scope } })).connect.view!()) as { hub: { scope: unknown } }).hub.scope
    expect(await scopeOf(['garden', 'kitchen'])).toEqual(['garden', 'kitchen'])
    expect(await scopeOf([])).toEqual([])
    for (const bad of ['garden', [7], ['@sessions'], [''], ['x'.repeat(255)], Array(257).fill('a'), { projects: ['garden'] }, null, undefined]) {
      expect(await scopeOf(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it.each([
    ['a connect that worked', { ok: true, id: '0123abcd', label: 'studio', state: 'online', reason: null, replacedHub: true, secret: 'x' },
      { ok: true, id: '0123abcd', label: 'studio', state: 'online', reason: null, replacedHub: true }],
    ['a refusal', { ok: false, reason: 'refused', pairedOnHub: true, body: 'x' }, { ok: false, reason: 'refused', pairedOnHub: true }],
    ['a refusal with an odd word', { ok: false, reason: 'Refused <b>' }, { ok: false, reason: 'failed' }],
    ['a show', { ok: true, showing: null }, { ok: true, showing: null }],
    ['main refusing the sender', { available: false, rules: [] }, { available: false }],
    ['nothing', undefined, { ok: false, reason: 'failed' }],
  ])('rebuilds %s', async (_label, value, expected) => {
    const { connect } = load(() => value)
    expect(await connect.connect!({ address: 'hub.example.ts.net', code: '7K3QX-9M2PD' })).toEqual(expected)
  })

  it('onChange(callback) calls back with nothing on each change message, and unsubscribes', () => {
    const { connect, emit, listeners } = load(() => null)
    const seen: unknown[][] = []
    const unsubscribe = connect.onChange!((...args: unknown[]) => seen.push(args)) as () => void
    emit('agent-inbox:connect-changed', { secret: 'x' })
    expect(seen).toEqual([[]])
    unsubscribe()
    expect(listeners.get('agent-inbox:connect-changed')!.size).toBe(0)
    expect(typeof connect.onChange!('nope')).toBe('function')
  })
})
