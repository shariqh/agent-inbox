// electron/setup-preload.cjs's agentInboxRelay: each call sends its one channel with checked
// arguments, and every answer is rebuilt field by field before the page sees it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const CONN = `c_${'a'.repeat(32)}`
const KEY = 'k'.repeat(43)
const CONNECTOR_KEY = `irk_${'Z'.repeat(43)}`

function loadPreload(answer: (channel: string, ...args: unknown[]) => unknown) {
  const exposed: Record<string, unknown> = {}
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => answer(channel, ...args))
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const electron = {
    contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api } },
    ipcRenderer: {
      invoke,
      on: (channel: string, fn: (...args: unknown[]) => void) => { listeners.set(channel, [...(listeners.get(channel) ?? []), fn]) },
      removeListener: (channel: string, fn: (...args: unknown[]) => void) => { listeners.set(channel, (listeners.get(channel) ?? []).filter((f) => f !== fn)) },
    },
  }
  const source = readFileSync(join(import.meta.dirname, '..', 'electron', 'setup-preload.cjs'), 'utf8')
  const factory = vm.runInThisContext(`(function (require, process) {\n${source}\n})`, { filename: 'setup-preload.cjs' }) as
    (require: (id: string) => unknown, process: { argv: string[] }) => void
  factory((id) => {
    if (id !== 'electron') throw new Error(`unexpected require ${id}`)
    return electron
  }, { argv: [] })
  const emit = (channel: string, ...args: unknown[]) => { for (const fn of listeners.get(channel) ?? []) fn({ sender: 'main' }, ...args) }
  type Bridge = Record<string, (...args: unknown[]) => unknown>
  return { bridge: exposed.agentInboxRelay as Bridge, invoke, emit, listeners }
}

const VIEW = {
  available: true, address: 'https://relay.example.com', enabled: true, state: 'online', status: 'Connected.', key: KEY, added: true,
  connections: [{ id: CONN, label: 'Claude', keys: 1 }],
}

describe('the agentInboxRelay bridge', () => {
  it('has exactly its members, each sending its own channel with checked arguments only', async () => {
    const { bridge, invoke } = loadPreload(() => ({ ok: true }))
    expect(Object.keys(bridge).sort()).toEqual(['createKey', 'onChange', 'remove', 'turnOff', 'turnOn', 'view'])
    await bridge.view!()
    await bridge.turnOn!('https://relay.example.com')
    await bridge.turnOff!()
    await bridge.createKey!('Claude')
    await bridge.remove!(CONN)
    expect(invoke.mock.calls).toEqual([
      ['agent-inbox:relay-view'], ['agent-inbox:relay-turn-on', 'https://relay.example.com'], ['agent-inbox:relay-turn-off'],
      ['agent-inbox:relay-create-key', 'Claude'], ['agent-inbox:relay-remove', CONN],
    ])
  })

  it.each([
    ['view', [1]], ['turnOn', []], ['turnOn', [{ address: 'x' }]], ['turnOn', ['x'.repeat(301)]], ['turnOff', [true]],
    ['createKey', []], ['createKey', [7]], ['createKey', ['x'.repeat(201)]], ['remove', ['c_short']], ['remove', [CONN, CONN]],
  ])('%s with %j sends nothing', async (name, args) => {
    const { bridge, invoke } = loadPreload(() => ({ ok: true }))
    const out = await bridge[name]!(...args)
    expect(invoke).not.toHaveBeenCalled()
    expect(out).toEqual(name === 'view' ? { available: false, reason: 'failed', enabled: false, address: null } : { ok: false, reason: 'bad_request' })
  })

  it('rebuilds a view field by field', async () => {
    const { bridge } = loadPreload(() => ({ ...VIEW, extra: 'dropped', connections: [{ ...VIEW.connections[0], secret: 'x' }] }))
    expect(await bridge.view!()).toEqual(VIEW)
  })

  it.each([
    ['a state it does not know', { ...VIEW, state: 'hacked' }],
    ['a status with a control character', { ...VIEW, status: 'a\u0007b' }],
    ['a status over 200 characters', { ...VIEW, status: 'x'.repeat(201) }],
    ['an address that is not https', { ...VIEW, address: 'javascript:alert(1)' }],
    ['a key that is not one', { ...VIEW, key: 'short' }],
    ['eleven connections', { ...VIEW, connections: Array.from({ length: 11 }, () => VIEW.connections[0]) }],
    ['a connection with a bad id', { ...VIEW, connections: [{ id: 'x', label: 'L', keys: 1 }] }],
    ['a connection label over 60', { ...VIEW, connections: [{ id: CONN, label: 'x'.repeat(61), keys: 1 }] }],
  ])('a view with %s is a failed one', async (_name, value) => {
    const { bridge } = loadPreload(() => value)
    expect(await bridge.view!()).toMatchObject({ available: false, reason: 'failed' })
  })

  it('a view that fails its checks still carries whether it is on, and its address, so Turn off stays', async () => {
    const { bridge } = loadPreload(() => ({ ...VIEW, status: '\u{1F600}'.repeat(101) }))
    expect(await bridge.view!()).toEqual({ available: false, reason: 'failed', enabled: true, address: 'https://relay.example.com' })
    const bad = loadPreload(() => ({ ...VIEW, status: 'x'.repeat(300), address: 'javascript:x' }))
    expect(await bad.bridge.view!()).toEqual({ available: false, reason: 'failed', enabled: true, address: null })
    const keychain = loadPreload(() => ({ available: false, reason: 'no_keychain', enabled: true, address: 'https://relay.example.com' }))
    expect(await keychain.bridge.view!()).toEqual({ available: false, reason: 'no_keychain', enabled: true, address: 'https://relay.example.com' })
  })

  it('takes a status of 200 UTF-16 units, emoji included', async () => {
    const status = '\u{1F600}'.repeat(100)
    expect(await loadPreload(() => ({ ...VIEW, status })).bridge.view!()).toEqual({ ...VIEW, status })
  })

  it('added is true only when main says exactly true', async () => {
    expect(await loadPreload(() => ({ ...VIEW, added: 'yes' })).bridge.view!()).toMatchObject({ added: false })
    expect(await loadPreload(() => ({ ...VIEW, added: undefined })).bridge.view!()).toMatchObject({ added: false })
  })

  it('passes an unavailable view on with its word only', async () => {
    expect(await loadPreload(() => ({ available: false, reason: 'no_keychain', more: 1 })).bridge.view!()).toEqual({ available: false, reason: 'no_keychain', enabled: false, address: null })
    expect(await loadPreload(() => ({ available: false })).bridge.view!()).toEqual({ available: false, reason: 'unavailable', enabled: false, address: null })
    expect(await loadPreload(() => { throw new Error('gone') }).bridge.view!()).toEqual({ available: false, reason: 'failed', enabled: false, address: null })
  })

  it('rebuilds a connector key answer, and refuses one that is not', async () => {
    const good = { ok: true, key: CONNECTOR_KEY, url: 'https://relay.example.com/mcp', label: 'Claude' }
    expect(await loadPreload(() => ({ ...good, more: 1 })).bridge.createKey!('Claude')).toEqual(good)
    for (const bad of [{ ...good, key: 'nope' }, { ...good, url: 'javascript:x' }, { ...good, label: '' }]) {
      expect(await loadPreload(() => bad).bridge.createKey!('Claude')).toEqual({ ok: false, reason: 'failed' })
    }
    expect(await loadPreload(() => ({ ok: false, reason: 'no_press' })).bridge.createKey!('Claude')).toEqual({ ok: false, reason: 'no_press' })
    expect(await loadPreload(() => ({ ok: false, reason: 'Not A Word' })).bridge.createKey!('Claude')).toEqual({ ok: false, reason: 'failed' })
  })

  it('rebuilds the other answers to { ok } or { ok: false, reason }', async () => {
    expect(await loadPreload(() => ({ ok: true, extra: 1 })).bridge.turnOff!()).toEqual({ ok: true })
    expect(await loadPreload(() => ({ available: false })).bridge.turnOn!('https://relay.example.com')).toEqual({ ok: false, reason: 'unavailable' })
    expect(await loadPreload(() => 'weird').bridge.remove!(CONN)).toEqual({ ok: false, reason: 'failed' })
  })

  it('onChange calls back with nothing, and stops when asked', () => {
    const { bridge, emit } = loadPreload(() => ({ ok: true }))
    const heard: unknown[][] = []
    const stop = bridge.onChange!((...args: unknown[]) => heard.push(args)) as () => void
    emit('agent-inbox:relay-changed', 'payload')
    stop()
    emit('agent-inbox:relay-changed')
    expect(heard).toEqual([[]])
  })
})
