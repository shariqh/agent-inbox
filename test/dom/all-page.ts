// #787 All view: the page booted in All over two Macs. The laptop is the harness's own viewer with the
// All routes added (as src/viewer-server.ts adds them); the hub studio is a second real viewer behind
// test/all-fixtures.ts's fake channel. Main's bridges are fakes: `agentInboxConnect` answers the view
// with a mode, `agentInboxShared` hands the gate secret, `agentInboxDesk` says this is the local page.
// Not a test file: it is imported, never collected.
import { afterEach, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { ChatEntry } from '../../src/chat-index.js'
import { allRoutes } from '../../src/all-routes.js'
import type { ChatUsageCounter } from '../../src/chat-usage.js'
import type { ViewerOpts } from '../../src/viewer.js'
import { ALL_GATE, HUB, fakeChannel, fakeChatIndex, fakeUsage, viewerOf } from '../all-fixtures.js'
import type { FakeChannel, FakeFigures } from '../all-fixtures.js'
import { bootApp } from './harness.js'
import type { BootOptions, ViewerBridge } from './harness.js'

type Mode = 'this' | 'hub' | 'all'

/** A token counter that counts nothing, as a Mac with no transcript has: the real one reads a thread on real time. */
function noCounts(): ChatUsageCounter {
  return {
    pass: async () => ({ files: 0, filesRead: 0, bytesRead: 0, ms: 0, longestSliceMs: 0, longestSliceCpuMs: 0, done: true }),
    chat: () => null,
    summary: () => ({ today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 0, readAt: null }),
    work: () => ({ passes: 0, filesRead: 0, bytesRead: 0 }),
    counts: () => { throw new Error('not used') },
    // the Agents page reads its Tokens tile whatever Today holds (release 5), so the timeline is read: an empty one
    timeline: async (startMs, _endMs, bucketMs) => ({ startMs, bucketMs, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 0 }),
  }
}

const STUDIO = { id: HUB, label: 'studio', origin: 'https://studio.example.ts.net', machine: 'studio', state: 'online', reason: null }

/**
 * Main's `agentInboxConnect`, answering the view with `mode` (the hub's view shows studio); `set` changes it and
 * tells the page, `setHub` changes what the view says of studio.
 */
export function connectBridge(start: Mode, hub: Record<string, unknown> = {}) {
  let mode: Mode = start
  let studio: Record<string, unknown> = { ...STUDIO, ...hub }
  const listeners = new Set<() => void>()
  const tell = () => {
    for (const listener of [...listeners]) listener()
  }
  return {
    view: vi.fn(async () => ({ available: true, keychain: true, hub: { ...studio }, problem: null, showing: mode === 'hub' ? HUB : null, joins: [], mode })),
    show: vi.fn(async (_to: string | null) => ({ ok: true })),
    connect: vi.fn(async () => ({ ok: false, reason: 'failed' })),
    forget: vi.fn(async () => ({ ok: true })),
    onChange: vi.fn((callback: () => void) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }),
    set(next: Mode) {
      mode = next
      tell()
    },
    setHub(change: Record<string, unknown>) {
      studio = { ...studio, ...change }
      tell()
    },
  }
}

const BRIDGES = ['agentInboxConnect', 'agentInboxShared', 'agentInboxDesk'] as const

/** Removes the fake bridges after each test: jsdom's window lives for the whole file. */
export function useAllBridges(): void {
  afterEach(() => {
    for (const name of BRIDGES) delete (window as unknown as Record<string, unknown>)[name]
  })
}

export interface AllPage {
  bridge: ViewerBridge
  channel: FakeChannel
  connect: ReturnType<typeof connectBridge>
  /** Every URL the page fetched, in order, with its method. */
  fetched: Array<{ url: string; method: string }>
}

/** Boots the page in `mode` over the laptop's database and studio's. */
export async function bootAll(
  laptop: Database.Database, studio: Database.Database,
  opts: {
    mode?: Mode; boot?: BootOptions; hub?: Record<string, unknown>; mac?: Parameters<typeof fakeChannel>[1]; desk?: Record<string, unknown>
    /** The chats each Mac's viewer lists, through a stand-in index that reads no file. */
    laptopChats?: ChatEntry[]; studioChats?: ChatEntry[]
    /** More options for studio's viewer (over `studioChats`'s index). */
    studioViewer?: Partial<ViewerOpts>
    /** The token figures each Mac's viewer counts, through a stand-in counter that reads no transcript (test/all-fixtures.ts `fakeUsage`). */
    laptopUsage?: FakeFigures; studioUsage?: FakeFigures
    /** What the channel stand-in's status says of studio: its `version` and its `clock_offset_ms`. */
    studioVersion?: string; clockOffsetMs?: number | null
  } = {},
): Promise<AllPage> {
  const studioOpts: Partial<ViewerOpts> = {
    ...(opts.studioChats ? { chatIndex: fakeChatIndex(opts.studioChats), chatUsage: noCounts() } : {}),
    ...(opts.studioUsage ? { chatUsage: fakeUsage(opts.studioUsage) } : {}),
    ...opts.studioViewer,
  }
  const channel = fakeChannel(viewerOf(studio, studioOpts), {
    ...(opts.studioVersion !== undefined ? { version: opts.studioVersion } : {}),
    ...(opts.clockOffsetMs !== undefined ? { clock_offset_ms: opts.clockOffsetMs } : {}),
    ...opts.mac,
  })
  const connect = connectBridge(opts.mode ?? 'all', opts.hub)
  const fetched: AllPage['fetched'] = []
  const win = window as unknown as Record<string, unknown>
  win['agentInboxConnect'] = connect
  win['agentInboxShared'] = { gate: async () => ALL_GATE }
  // `desk`: main's agentInboxDesk for the laptop's window, in place of one that offers nothing
  win['agentInboxDesk'] = opts.desk ?? { connection: async () => ({ mode: 'local' }), onConnection: () => () => {}, available: async () => ({ open: false }) }
  const given = opts.boot ?? {}
  const bridge = await bootApp(laptop, {
    ...given,
    ...(opts.laptopChats || opts.laptopUsage
      ? { viewer: { ...(opts.laptopChats ? { chatIndex: fakeChatIndex(opts.laptopChats), chatUsage: noCounts() } : {}), ...(opts.laptopUsage ? { chatUsage: fakeUsage(opts.laptopUsage) } : {}), ...given.viewer } }
      : {}),
    extend: (app) => {
      allRoutes(app, { channel, gate: ALL_GATE, local: (path, init) => app.request(path, init) })
      given.extend?.(app)
    },
    interceptFetch: async (input, init, next) => {
      fetched.push({ url: String(input), method: init?.method ?? 'GET' })
      return given.interceptFetch ? given.interceptFetch(input, init, next) : next()
    },
  })
  return { bridge, channel, connect, fetched }
}

/** Press a control as a person does: pointer down and up, then the click the browser makes of them. */
export function press(el: Element | null | undefined): void {
  if (!el) throw new Error('press(): nothing to press')
  if (!document.contains(el)) throw new Error('press(): stale node')
  el.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
  el.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, cancelable: true }))
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
}
