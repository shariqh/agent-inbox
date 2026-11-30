// The shared location's vault: main hands the in-process viewer this object under a global symbol,
// as it hands it the owner token, so the viewer can keep the Google client secret and refresh token
// sealed by safeStorage (the Keychain on a Mac). src/shared-vault.ts takes it once. Making one calls
// no safeStorage method; each member calls one only when the viewer uses it.
'use strict'

const VAULT_KEY = 'agent-inbox.shared-vault'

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

module.exports = { VAULT_KEY, createSharedVault }
