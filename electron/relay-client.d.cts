// Type declarations for electron/relay-client.cjs: remote access through a relay (docs/relay.md).
// Runtime lives in the .cjs.
import type { SafeStorageLike } from './launch-key.cjs'

export const CHANNELS: Readonly<{
  view: 'agent-inbox:relay-view'
  turnOn: 'agent-inbox:relay-turn-on'
  turnOff: 'agent-inbox:relay-turn-off'
  createKey: 'agent-inbox:relay-create-key'
  remove: 'agent-inbox:relay-remove'
  changed: 'agent-inbox:relay-changed'
}>

/** The relay's origin from what was typed: https; with `loopback`, also http on 127.0.0.1 or localhost; else null. */
export function relayAddress(value: unknown, options?: { loopback?: boolean }): string | null

export interface RelayKeys {
  available(): boolean
  /** The public key if already loaded in this run, else null; never touches safeStorage. */
  peek(): string | null
  /** The raw 32-byte Ed25519 public key, base64url; makes the pair on first use. */
  publicKey(): Promise<string>
  /** An Ed25519 signature over the UTF-8 bytes of `text`, base64url. */
  sign(text: string): Promise<string>
}
export function createRelayKeys(options: {
  safeStorage: SafeStorageLike
  filePath: string
  platform?: string
  fsImpl?: unknown
  random?: (size: number) => Buffer
}): RelayKeys

export interface RelaySettingsValue { address: string | null; enabled: boolean }
export interface RelaySettings {
  read(): Promise<RelaySettingsValue>
  write(value: RelaySettingsValue): Promise<boolean>
}
export function createRelaySettings(options: { filePath: string; fsImpl?: unknown; random?: (size: number) => Buffer; allowLoopback?: boolean }): RelaySettings

export interface PressGate {
  record(input: { type?: string } | null | undefined): void
  take(focused: boolean): boolean
}
export function createPressGate(options?: { now?: () => number }): PressGate

export type RelayState = 'off' | 'connecting' | 'online' | 'retrying' | 'not_added' | 'not_active' | 'replaced' | 'key_unreadable'
export interface RelayConnection { id: string; label: string; keys: number }
export type RelayView =
  /** Not available, but still whether the settings say on, and where, so the page keeps Turn off. */
  | { available: false; reason: 'no_keychain' | 'store'; enabled: boolean; address: string | null }
  | {
    available: true
    address: string | null
    enabled: boolean
    state: RelayState
    /** The relay's own status, plain text of at most 200 characters. */
    status: string
    /** This Inbox's public key, base64url, for the relay's owner to add; null when it cannot be read. */
    key: string | null
    /** The relay has added this Inbox, in this run. */
    added: boolean
    connections: RelayConnection[]
  }
export type RelayAnswer = { ok: true } | { ok: false; reason: string }
export type RelayKeyAnswer = { ok: true; key: string; url: string; label: string } | { ok: false; reason: string }

export interface RelayStoreOps {
  call(conn: string, tool: string, args: unknown, context?: { label?: string }): { ok: true; data: object } | { ok: false; error: string }
  close?(): void
}
export interface RelaySocket {
  send(data: string): void
  close(code?: number): void
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number }) => void) | null
  onerror: (() => void) | null
}

export interface RelayClient {
  start(): Promise<void>
  stop(): void
  view(): Promise<RelayView>
  turnOn(address: string): Promise<RelayAnswer>
  turnOff(): Promise<RelayAnswer>
  createKey(label: string): Promise<RelayKeyAnswer>
  removeConnection(conn: string): Promise<RelayAnswer>
}
export function createRelayClient(options: {
  keys: RelayKeys
  settings: RelaySettings
  openOps: () => RelayStoreOps | null
  /** Opens the WebSocket; `init.headers` carries X-Agent-Inbox-Key, the public key. */
  socket: (url: string, init: { headers: Record<string, string> }) => RelaySocket
  version: string
  /** Takes http on 127.0.0.1 or localhost as an address too: an unpackaged build only. */
  allowLoopback?: boolean
  now?: () => number
  random?: () => number
  randomBytes?: (size: number) => Buffer
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
  onChange?: () => void
  log?: (line: string) => void
}): RelayClient

export function registerRelayIpc(options: {
  ipcMain: { handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void }
  settled: () => Promise<unknown>
  isOwned: (event: unknown) => boolean
  takePress: (event: unknown) => boolean
  relay: () => RelayClient | null
}): void
