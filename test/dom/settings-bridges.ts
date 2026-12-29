// test/dom/settings-bridges.ts: stand-in desktop bridges for the Settings groups that read one (Updates,
// Macs). Shared by settings-group-words.test.ts and the launcher's Settings tests (release 4). Each installs
// itself on `window`; the test's own afterEach deletes it.
import { vi } from 'vitest'

/**
 * The updates bridge in `status`. `offer`, when given, is the state's `available` (the update on offer, which
 * the page reads as `state.available`); the bridge value's own `available: true` is what the page checks first.
 * Returns the bridge value, so a test reads its spies.
 */
export function updatesBridge(status = 'current', offer?: Record<string, unknown>) {
  const value = {
    available: true,
    getState: vi.fn(async () => ({
      status, currentVersion: '3.3.1', automaticChecks: true, checkedAt: '2026-07-20T09:00:00.000Z',
      ...(offer === undefined ? {} : { available: offer }),
    })),
    check: vi.fn(async () => {}),
    setAutomatic: vi.fn(async () => {}),
    openRelease: vi.fn(async () => {}),
    download: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
    onState: () => () => {},
  }
  Object.defineProperty(window, 'agentInboxUpdates', { configurable: true, value })
  return value
}

/** The remote entry's view with sharing off. */
export const REMOTE_OFF = {
  available: true, enabled: false, host: null, port: 4320, devices: [], guests: [], unreadableDevices: 0, problem: null, flag: false, digest: '1'.repeat(64),
  wanted: false, stopped: null, resume: null, needsOwner: null, stateSaved: true, serve: null, removalHint: null,
  command: 'tailscale serve --bg 4320', loginItem: { available: false, openAtLogin: false, needsApproval: false }, listening: false,
  listenError: null, changes: null, refusal: null, inboxUnreachable: false,
}
/** The remote entry's view with sharing on. */
export const REMOTE_ON = { ...REMOTE_OFF, enabled: true, host: 'hub.example.ts.net', wanted: true, serve: { ok: true }, listening: true }

/** This Mac's desk bridge, showing its own Inbox. */
export const deskBridge = () => Object.defineProperty(window, 'agentInboxDesk', {
  configurable: true, value: { connection: vi.fn(async () => ({ mode: 'local' })), onConnection: () => () => {} },
})

/** The remote entry bridge answering `view`. */
export function remoteBridge(view: Record<string, unknown>) {
  Object.defineProperty(window, 'agentInboxRemoteEntry', { configurable: true, value: { get: vi.fn(async () => structuredClone(view)), onChange: () => true } })
}

/** The connect bridge with `hub` stored (null for none), its update line, its joined projects and what leaving answers. */
export function connectSettingsBridge(hub: Record<string, unknown> | null, update: Record<string, unknown> | null = null, joins: unknown[] = [], leave: Record<string, unknown> = { ok: true, posted: true }) {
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
