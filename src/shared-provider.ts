// The shared location's provider seam: the calls a cloud location answers, and the one error they
// throw. VIEWER PROCESS ONLY: nothing in the stdio MCP server's import graph may reach this module
// (test/prstate.test.ts). Google Drive (src/shared-google.ts) is the only provider; the wording stays
// generic so another can follow. Architecture notes: docs/architecture/remote-inbox.md.

/** Every way a provider call can fail, as one word the service and the job act on. */
export type ProviderWord =
  | 'auth' | 'invalid_grant' | 'offline' | 'busy' | 'storage_full' | 'not_found' | 'parent_gone' | 'upload_host'
  | 'refused' | 'denied' | 'expired' | 'bad_client' | 'blocked' | 'no_lasting_signin'

/** A failed provider call. Its message is fixed by its word: never the provider's answer, a token or a path. */
export class ProviderError extends Error {
  readonly word: ProviderWord

  constructor(word: ProviderWord) {
    super(`shared location: ${word}`)
    this.name = 'ProviderError'
    this.word = word
  }
}

/** The person's own OAuth client: its ID (not secret) and its secret. */
export interface SharedClient { id: string; secret: string }

export interface SignInStart { deviceCode: string; userCode: string; address: string; expiresInS: number; intervalS: number }
export type SignInPoll =
  | { done: false; slowDown: boolean }
  | { done: true; refreshToken: string; accessToken: string; expiresInS: number }
export interface SharedUpload { remoteId: string | null; name: string; parentId: string; mime: string; bytes: Buffer }

/**
 * One cloud location. Every call but revoke throws a ProviderError; `signal` aborts the request in
 * flight (the job's stop and nudge). `check` and `makeFolder` answer a link only when it passes
 * linkOk; `upload` answers Drive's link and checksum raw, and the caller checks them.
 */
export interface SharedProvider {
  readonly kind: 'google-drive'
  readonly label: 'Google Drive'
  clientIdOk(id: string): boolean
  linkOk(url: string): boolean
  startSignIn(client: SharedClient, signal?: AbortSignal): Promise<SignInStart>
  pollSignIn(client: SharedClient, deviceCode: string, signal?: AbortSignal): Promise<SignInPoll>
  refresh(client: SharedClient, refreshToken: string, signal?: AbortSignal): Promise<{ accessToken: string; expiresInS: number }>
  /** true on a 200, or on a 400 invalid_token (the token was already dead); never throws */
  revoke(refreshToken: string, signal?: AbortSignal): Promise<boolean>
  whoAmI(access: string, signal?: AbortSignal): Promise<{ id: string; email: string | null }>
  check(access: string, id: string, signal?: AbortSignal): Promise<{ usable: boolean; link: string | null }>
  makeFolder(access: string, f: { name: string; parentId: string | null }, signal?: AbortSignal): Promise<{ id: string; link: string | null }>
  /** `onBytes` runs just before each bytes request; when it throws, no bytes are sent and upload throws its error. */
  upload(access: string, u: SharedUpload, signal?: AbortSignal, onBytes?: () => void): Promise<{ id: string; link: string | null; md5: string | null }>
  /** The bytes request's time limit for a file of `size` bytes. */
  sendLimitMs(size: number): number
}
