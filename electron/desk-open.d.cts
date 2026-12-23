// Type declarations for electron/desk-open.cjs (#617, PR 4b): Open desk, a session's tmux desk on the
// connected hub opened in this Mac's terminal. Runtime lives in the .cjs.
import type { TerminalCommand, TerminalRun } from './terminal-launch.cjs'

export type DeskOpenReason =
  | 'unavailable' | 'bad_request' | 'no_gesture' | 'busy' | 'no_command' | 'unreachable' | 'not_found' | 'no_desk' | 'not_on_hub' | 'failed'
  | 'terminal_failed'
export type DeskOpenResult = { ok: true; notice?: string } | { ok: false; reason: DeskOpenReason }

/** The hub's activity body read for one open is at most this many bytes. */
export const ACTIVITY_MAX: number
/** `desk-<16 hex>.command`: the only names this module writes or sweeps. */
export const DESK_SCRIPT: RegExp
/** The desk the confirmation dialog fills the command for. */
export const EXAMPLE_DESK: 'example-desk'
export const REASONS: readonly DeskOpenReason[]
/** A session id the page may name: `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`. */
export const SESSION: RegExp
/** A hub's session as the All view names it, `<hub8>_<SESSION>`: the hub's id in group 1, its own session id in group 2. */
export const ALL_SESSION: RegExp

/** The template filled for `desk`: `{desk}` bare, `{attach}` as one shell word; null unless both pass their rules. */
export function fillDeskCommand(template: unknown, desk: unknown): string | null
/**
 * The native confirmation's message, detail (the command filled for the example desk, a blank line,
 * and where it runs, naming the hub when `label` passes the device label rule) and buttons; null for an invalid command.
 */
export function deskConfirmation(command: unknown, label?: unknown): { message: string; detail: string; buttons: ['Save', 'Cancel'] } | null
/** `shell` when absolute, free of control characters, listed in `shells` (the text of /etc/shells) and not csh or tcsh; else /bin/zsh. */
export function loginShell(shell: unknown, shells: unknown): string
/** The script's whole text: `#!/bin/sh`, a comment, `exec '<shell>' -l -i -c '<command>'`. */
export function deskScript(shell: string, command: string): string
/** The session from exactly `[{ session }]`, or null. */
export function deskRequest(args: unknown): string | null

export interface DeskOpen {
  available(event: unknown, args: unknown[]): Promise<{ open: boolean }>
  open(event: unknown, args: unknown[]): Promise<DeskOpenResult>
  /** All view: `{ open: true }` only for the owned window showing All, for the owner's pairing with a valid command, its hub online. */
  availableFromAll(event: unknown, args: unknown[]): Promise<{ open: boolean }>
  /** All view: a studio session's desk from `[{ session: '<hub8>_<id>' }]`, checked in order, on the same rate limit as `open`. */
  openFromAll(event: unknown, args: unknown[]): Promise<DeskOpenResult>
}

export function createDeskOpen(options: {
  platform: string
  hubView: () => { trusts(event: unknown): 'hub' | 'offline' | null; takeGesture(event: unknown): string | null } | null
  /** All view: the laptop's own window, its mode and its fresh press (main's allPressFrom); null or left out refuses every All request. */
  allWindow?: () => { owns(event: unknown): boolean; showsAll(): boolean; takePress(event: unknown): boolean } | null
  /** All view: the connection's state (remoteConnect.connection()); null or left out reads as no hub online. */
  connection?: () => Record<string, unknown> | null
  storedHub: () => Promise<{ id: string; machine: string | null; deskCommand: string | null; guest?: boolean } | null>
  hubFetch: () => (input: unknown, init?: RequestInit) => Promise<Response>
  hubBase: (id: string) => string | null
  scriptDir: string
  terminal: { read(): Promise<unknown>; run(command: TerminalCommand): Promise<TerminalRun> }
  now?: () => number
  randomBytes?: (size: number) => Uint8Array
  /** os.userInfo().shell */
  userShell?: () => unknown
  /** the text of /etc/shells */
  readShells?: () => unknown
  writeScript?: (dir: string, name: string, text: string) => string | null
  log?: (line: string) => void
}): DeskOpen
