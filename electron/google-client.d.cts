// Type declarations for electron/google-client.cjs: the app's one public Google client ID and the
// redirect link derived from it. Runtime lives in the .cjs.

/** The app's Google client: its public ID, the link scheme and the redirect link. */
export interface GoogleClient { id: string; scheme: string; redirect: string }

export const GOOGLE_CLIENT_ID: RegExp
export const CLIENT_FILE: string
export const TEST_CLIENT_ID: string
export function clientFor(id: unknown): GoogleClient | null
export function readClient(file?: string): GoogleClient | null
export function appClient(options: { packaged: boolean; platform: string; env: Record<string, string | undefined>; file?: string }): GoogleClient | null
