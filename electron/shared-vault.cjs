// The shared location's hand-over: main hands the in-process viewer this object under a global symbol,
// as it hands it the owner token. It carries the vault, so the viewer can keep the Google refresh token
// sealed by safeStorage (the Keychain on a Mac); the gate secret the shared location's
// setup routes require (made once at launch, never served, logged or written); and whether the app is
// packaged, which turns the test switch off. src/shared-vault.ts takes it once. Making one calls no
// safeStorage method; each vault member calls one only when the viewer uses it.
//
// It also holds the test switch's origin rule, which both sides share (src/shared-vault.ts and
// electron/google-client.cjs), since Electron's code cannot load a .ts file.
'use strict'

const VAULT_KEY = 'agent-inbox.shared-vault'
const TEST_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/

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

function createSharedHandOver(safeStorage, { gate, packaged }) {
  return Object.freeze({ vault: createSharedVault(safeStorage), gate, packaged: packaged === true })
}

/** AGENT_INBOX_SHARED_TEST's origin when it is exactly a loopback http origin with a port, else null. */
function sharedTestOrigin(value) {
  const match = typeof value === 'string' ? TEST_ORIGIN.exec(value) : null
  return match && Number(match[1]) <= 65535 ? value : null
}

module.exports = { VAULT_KEY, createSharedVault, createSharedHandOver, sharedTestOrigin }
