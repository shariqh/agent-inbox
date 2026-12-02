// Types for scripts/google-url-type.mjs: the macOS app's link scheme for the Google sign-in.
export const URL_TYPE_NAME: string
export function googleUrlTypes(clientFile: string): { CFBundleURLTypes?: Array<{ CFBundleURLName: string; CFBundleURLSchemes: string[] }> }
export function markGoogleUrlType(plist: string, clientFile: string, run?: (args: string[]) => unknown): string | null
