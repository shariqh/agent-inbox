'use strict'
// The app's Google client: ONE public ID, of Google's "iOS" type, in release/google-client.json, and the
// link Google sends the browser back to, which macOS hands to this app (docs/architecture/remote-inbox.md).
// No secret exists: Google takes the code exchange of an iOS-type client without one, and the PKCE
// verifier, which never leaves the hub, is what makes a code useful.
//
// The hub's code (src/shared-vault.ts, src/shared-google.ts), Electron main (electron/sign-in.cjs) and
// the macOS packaging (scripts/google-url-type.mjs) all read the client here, so the ID's rule, the
// redirect link and who can sign in are each decided once.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { sharedTestOrigin } = require('./shared-vault.cjs')

/** Google's client ID form: the one rule for it. */
const GOOGLE_CLIENT_ID = /^[0-9]+-[A-Za-z0-9_]+\.apps\.googleusercontent\.com$/
const ID_SUFFIX = '.apps.googleusercontent.com'
/** The tracked file that holds the app's client ID; empty means this app has no client. */
const CLIENT_FILE = path.join(__dirname, '..', 'release', 'google-client.json')
/** The made-up client AGENT_INBOX_SHARED_TEST_BUILT_IN=1 gives an unpackaged app, known only to the stand-in for Google. */
const TEST_CLIENT_ID = '1234567890-agentinbox.apps.googleusercontent.com'
// the file is a few dozen bytes
const FILE_MAX = 4096

/**
 * The client for an ID of Google's form: the ID, the link scheme (the ID reversed: Google's
 * `com.googleusercontent.apps.<the ID without .apps.googleusercontent.com>`) and the redirect link
 * `<scheme>:/oauth2redirect`. Anything else is null.
 */
function clientFor(id) {
  if (typeof id !== 'string' || !GOOGLE_CLIENT_ID.test(id)) return null
  const scheme = `com.googleusercontent.apps.${id.slice(0, -ID_SUFFIX.length)}`
  return Object.freeze({ id, scheme, redirect: `${scheme}:/oauth2redirect` })
}

/** The client in a google-client.json: exactly `{ "schema": 1, "client_id": "<ID>" }`. Empty, missing or malformed is null. */
function readClient(file = CLIENT_FILE) {
  try {
    const bytes = readFileSync(file)
    if (bytes.length > FILE_MAX) return null
    const value = JSON.parse(bytes.toString('utf8'))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    if (Object.keys(value).sort().join() !== 'client_id,schema' || value.schema !== 1) return null
    return clientFor(value.client_id)
  } catch {
    return null
  }
}

/**
 * The client this app signs in with, or null when it can't connect. Only an app that has a client ID
 * AND receives the link can: a packaged macOS app with the ID set (its Info.plist declares the scheme),
 * or, with the test switch (AGENT_INBOX_SHARED_TEST, an unpackaged app only), the made-up client when
 * AGENT_INBOX_SHARED_TEST_BUILT_IN is exactly `1`. A packaged app ignores the test switch; set but not a
 * loopback origin, the switch leaves no client.
 */
function appClient({ packaged, platform, env, file = CLIENT_FILE }) {
  const test = packaged === true ? undefined : env?.AGENT_INBOX_SHARED_TEST
  if (test !== undefined) return sharedTestOrigin(test) !== null && env.AGENT_INBOX_SHARED_TEST_BUILT_IN === '1' ? clientFor(TEST_CLIENT_ID) : null
  return packaged === true && platform === 'darwin' ? readClient(file) : null
}

module.exports = { GOOGLE_CLIENT_ID, CLIENT_FILE, TEST_CLIENT_ID, clientFor, readClient, appClient }
