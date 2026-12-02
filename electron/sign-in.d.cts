// Type declarations for electron/sign-in.cjs: the shared location's browser sign-in on the Mac the
// person sits at, the check of the address it opens, the redirect link it takes back, and the test
// door of an unpackaged app in test mode. Runtime lives in the .cjs.
import type { Server } from 'node:http'
import type { GoogleClient } from './google-client.cjs'

/** Google's sign-in address for installed apps, without its query. */
export const AUTH_ADDRESS: string
/** How long a sign-in waits: 10 minutes. */
export const LIFETIME_MS: number

export type SignInAnswer =
  | { code: string; state: string }
  | { error: 'access_denied' | 'other' }
  | { problem: 'bad_url' | 'no_wait' | 'browser' | 'timeout' | 'cancelled' }

/** The webContents that began it: only it may open or cancel, and its `destroyed` event ends the wait. */
export interface SignInOwner {
  once?(event: 'destroyed', listener: () => void): unknown
  removeListener?(event: 'destroyed', listener: () => void): unknown
}

export interface SignIn {
  begin(owner: SignInOwner): boolean
  open(owner: SignInOwner, url: unknown): Promise<SignInAnswer>
  cancel(owner: SignInOwner): void
  /** a link macOS (or the test door) delivered: `code` or `error` when it ended the waiting sign-in, else `ignored` */
  link(value: unknown): 'code' | 'error' | 'ignored'
  closeAll(): void
}

export interface SignInOptions {
  client: Pick<GoogleClient, 'id' | 'scheme' | 'redirect'> | null
  openWebLink: (url: string) => unknown
  testOrigin?: string | null
  fetchImpl?: typeof fetch
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (timer: unknown) => void
  now?: () => number
  log?: (line: string) => void
  /** brings the window of the sign-in's owner to the front */
  focus?: (owner: SignInOwner) => void
}

/** The test switch's loopback origin in an unpackaged app, else null. */
export function testOriginFor(options: { packaged: boolean; env: Record<string, string | undefined> }): string | null
/** The address to open, its state and whether it is the stand-in's; null for anything else. */
export function signInAddress(value: unknown, client: Pick<GoogleClient, 'id' | 'redirect'> | null, testOrigin: string | null): { href: string; state: string; test: boolean } | null
export function createSignIn(options: SignInOptions): SignIn
/** The test door: a loopback listener that hands each POSTed link to `deliver`; null (nothing opened) without the test switch's origin. */
export function startTestDoor(options: {
  testOrigin: string | null
  deliver: (link: string) => unknown
  createServer?: typeof import('node:http').createServer
  log?: (line: string) => void
}): Server | null
