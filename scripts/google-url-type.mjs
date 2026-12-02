// The link scheme the macOS app declares in its Info.plist, so that macOS hands the app the link Google
// sends the browser back to after a sign-in (the redirect of the app's Google client,
// electron/google-client.cjs). One CFBundleURLTypes entry, with the scheme derived from the app's own
// release/google-client.json; no entry when that ID is empty. The thin app gets it from packager's
// extendInfo; the assembled release sets it again from its copy's file, before it is signed.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

const { readClient } = createRequire(import.meta.url)('../electron/google-client.cjs')

export const URL_TYPE_NAME = 'google-sign-in'

/** `{ CFBundleURLTypes: [one entry] }` for the client in `clientFile`, or `{}` when it has none. */
export function googleUrlTypes(clientFile) {
  const client = readClient(clientFile)
  return client === null ? {} : { CFBundleURLTypes: [{ CFBundleURLName: URL_TYPE_NAME, CFBundleURLSchemes: [client.scheme] }] }
}

/**
 * Makes `plist` declare exactly that entry, or none, with PlistBuddy. Answers the scheme, or null.
 * `run` takes PlistBuddy's arguments (a test passes its own).
 */
export function markGoogleUrlType(plist, clientFile, run = (args) => execFileSync('/usr/libexec/PlistBuddy', args, { stdio: 'ignore' })) {
  try {
    run(['-c', 'Delete :CFBundleURLTypes', plist])
  } catch {
    // none yet
  }
  const scheme = googleUrlTypes(clientFile).CFBundleURLTypes?.[0].CFBundleURLSchemes[0] ?? null
  if (scheme === null) return null
  run([
    '-c', 'Add :CFBundleURLTypes array',
    '-c', 'Add :CFBundleURLTypes:0 dict',
    '-c', `Add :CFBundleURLTypes:0:CFBundleURLName string ${URL_TYPE_NAME}`,
    '-c', 'Add :CFBundleURLTypes:0:CFBundleURLSchemes array',
    '-c', `Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${scheme}`,
    plist,
  ])
  return scheme
}
