// The shared location's hand-over: main hands the in-process viewer this object under a global symbol,
// as it hands it the owner token. It carries the vault, so the viewer can keep the Google client secret
// and refresh token sealed by safeStorage (the Keychain on a Mac); the gate secret the shared location's
// setup routes require (made once at launch, never served, logged or written); whether the app is
// packaged, which turns the test switch off; and the app's built-in Google client ({ id, secret } read
// from google-client.json in a released app's resources, else null), which is never logged.
// src/shared-vault.ts takes it once and checks it. Making one calls no safeStorage method; each vault
// member calls one only when the viewer uses it.
//
// It also holds the rules both sides of the sign-in share, since Electron's code cannot load a .ts
// file: Google's client ID form (src/shared-google.ts and electron/sign-in-listener.cjs), the test
// switch's origin (src/shared-vault.ts and the listener), and the built-in client file's reader.
'use strict'

const { readFileSync } = require('node:fs')

const VAULT_KEY = 'agent-inbox.shared-vault'
/** Google's client ID form: the one rule for it. */
const GOOGLE_CLIENT_ID = /^[0-9]+-[A-Za-z0-9_]+\.apps\.googleusercontent\.com$/
/** A client secret: 1 to 200 visible ASCII characters. */
const CLIENT_SECRET = /^[\x21-\x7e]{1,200}$/
const TEST_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/
// the built-in client file is a few hundred bytes
const CLIENT_FILE_MAX = 4096
const NO_BUILT_IN = '[agent-inbox] no built-in Google client'

function createSharedVault(safeStorage) {
  return Object.freeze({
    available: () => safeStorage.isEncryptionAvailable() === true,
    seal: (text) => safeStorage.encryptString(text).toString('base64'),
    open: (sealed) => {
      // a test vault's blob (src/shared-vault.ts testVault) is never handed to the Keychain
      if (typeof sealed !== 'string' || sealed.startsWith('test:')) throw new Error('not a sealed value')
      return safeStorage.decryptString(Buffer.from(sealed, 'base64'))
    },
  })
}

function createSharedHandOver(safeStorage, { gate, packaged, builtIn = null }) {
  return Object.freeze({ vault: createSharedVault(safeStorage), gate, packaged: packaged === true, builtIn })
}

/** AGENT_INBOX_SHARED_TEST's origin when it is exactly a loopback http origin with a port, else null. */
function sharedTestOrigin(value) {
  const match = typeof value === 'string' ? TEST_ORIGIN.exec(value) : null
  return match && Number(match[1]) <= 65535 ? value : null
}

/**
 * The app's built-in Google client from google-client.json (a released app's resources, beside
 * setup-info.json): exactly `{ schema: 1, client_id, client_secret }`, the ID by Google's form and the
 * secret by CLIENT_SECRET, as a frozen `{ id, secret }`. Missing, unreadable or malformed is null, with
 * one log line that names neither value (the pattern of update-trust.cjs loadUpdateRegistry).
 */
function readBuiltInClient({ file, logger = console }) {
  try {
    const bytes = readFileSync(file)
    if (bytes.length > CLIENT_FILE_MAX) throw new Error('too large')
    const value = JSON.parse(bytes.toString('utf8'))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    if (Object.keys(value).sort().join(',') !== 'client_id,client_secret,schema' || value.schema !== 1) throw new Error('not the shape')
    const { client_id: id, client_secret: secret } = value
    if (typeof id !== 'string' || typeof secret !== 'string' || !GOOGLE_CLIENT_ID.test(id) || !CLIENT_SECRET.test(secret)) throw new Error('not a client')
    return Object.freeze({ id, secret })
  } catch (err) {
    logger.log(err?.code === 'ENOENT' ? NO_BUILT_IN : `${NO_BUILT_IN}: google-client.json is unreadable`)
    return null
  }
}

module.exports = { VAULT_KEY, GOOGLE_CLIENT_ID, CLIENT_SECRET, createSharedVault, createSharedHandOver, readBuiltInClient, sharedTestOrigin }
