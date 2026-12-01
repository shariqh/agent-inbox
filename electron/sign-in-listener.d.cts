// Type declarations for electron/sign-in-listener.cjs: the shared location's browser sign-in on the Mac
// the person sits at, a one-shot loopback listener and the check of the address it opens. Runtime
// lives in the .cjs.
import type { Server } from 'node:http'

/** Google's sign-in address for installed apps, without its query. */
export const AUTH_ADDRESS: string
/** How long a listener lives: 10 minutes. */
export const LIFETIME_MS: number

export type SignInAnswer =
  | { code: string; state: string }
  | { error: 'access_denied' | 'other' }
  | { problem: 'bad_url' | 'no_listener' | 'browser' | 'timeout' | 'cancelled' | 'interrupted' }

/** The webContents that asked: only it may open or cancel, and its `destroyed` event closes the listener. */
export interface SignInOwner {
  once?(event: 'destroyed', listener: () => void): unknown
  removeListener?(event: 'destroyed', listener: () => void): unknown
}

export interface SignInListener {
  listen(owner: SignInOwner): Promise<{ port: number } | null>
  open(owner: SignInOwner, url: unknown): Promise<SignInAnswer>
  cancel(owner: SignInOwner): void
  closeAll(): void
}

export interface SignInListenerOptions {
  openWebLink: (url: string) => unknown
  createServer?: () => Server
  testOrigin?: string | null
  fetchImpl?: typeof fetch
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (timer: unknown) => void
  now?: () => number
  log?: (line: string) => void
}

/** The test switch's loopback origin in an unpackaged app, else null. */
export function testOriginFor(options: { packaged: boolean; env: Record<string, string | undefined> }): string | null
/** The address to open, its state and whether it is the stand-in's; null for anything else. */
export function signInAddress(value: unknown, port: number, testOrigin: string | null): { href: string; state: string; test: boolean } | null
export function createSignInListener(options: SignInListenerOptions): SignInListener
