import type { View } from './cases.mjs'

export const HUB: Readonly<{ host: 'studio.example.ts.net'; login: 'owner@example.com'; guestLogin: 'guest@example.com' }>

export type Who = { login: string; secret: string }

/** 32 random bytes as 43 base64url characters, as pairing hands a secret out. */
export function newSecret(): string

export type RemoteDevice = { id: string; label: string; secretSha256: string }
export type RemoteGuest = RemoteDevice & { login: string; projects: string[]; name: string }
export type RemoteSettingFile = {
  schema: 1
  enabled: true
  viewerPort: number
  port: number
  host: string
  logins: string[]
  devices: RemoteDevice[]
  guests: RemoteGuest[]
}

/** Throws UnsafeRunError for a port checkPort refuses or this run did not pick, equal ports, or a malformed secret. */
export function remoteSetting(o: {
  viewerPort: number
  port: number
  ownerSecret: string
  guestSecret: string
  taken: ReadonlySet<number>
}): RemoteSettingFile

export function proxiedHeaders(incoming: Record<string, string | string[] | undefined>, who: Who): Record<string, string | string[] | undefined>

/** Rejects with UnsafeRunError for a port checkPort refuses or this run did not pick (`taken`), before anything listens. */
export function startHeaderProxy(o: {
  listenPort: number
  targetPort: number
  who: Who
  taken: ReadonlySet<number>
}): Promise<{ port: number; close(): Promise<void> }>

/** Start-up source that defines `window.agentInboxDesk` as the hub view's bridge for studio. */
export function deskBridge(version: string): string
/** Start-up source that defines `window.agentInboxDesk` as the hub view's bridge for studio while studio does not answer (retrying). */
export function offlineBridge(): string
/** Start-up source that defines `window.agentInboxLaunch` as a stand-in for the app's launch bridge: granted, and a start that never ends until stopped. */
export function launchBridge(): string
/** `desk`, then launchBridge when the case's `bridges.launch` lists `view`; undefined when there is neither. */
export function bridgeSource(c: { bridges?: { launch?: readonly View[] } }, view: View, desk: string | undefined): string | undefined
