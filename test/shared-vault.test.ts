// The shared location's secrets (spec §7): the vault main hands the in-process viewer
// (electron/shared-vault.cjs, src/shared-vault.ts), which carries no Google client; the app's client
// (electron/google-client.cjs, read by the viewer itself); the test switch,
// and the sealed file (schema 2, naming the built-in client; a file a person's own client wrote, from
// 3.2.0 or an earlier build, reads as that kind only, a sign-in to renew) that holds the refresh token. No real safeStorage, Keychain or Google here: a fake safeStorage
// stands in, and every file is in a scratch folder.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readSealedFile, SEALED_FILE, sharedSetup, sharedTestOrigin, takeHandOver, testVault, writeSealedFile, type SealedFile, type Vault } from '../src/shared-vault.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

const { VAULT_KEY, createSharedVault, createSharedHandOver } = createRequire(import.meta.url)('../electron/shared-vault.cjs') as {
  VAULT_KEY: string
  createSharedVault: (safeStorage: unknown) => Vault
  createSharedHandOver: (safeStorage: unknown, o: { gate: string; packaged: boolean }) => { vault: Vault; gate: string; packaged: boolean }
}
// the made-up client only: a public ID and the link derived from it, no secret
const MADE_UP = Object.freeze({
  id: '1234567890-agentinbox.apps.googleusercontent.com',
  scheme: 'com.googleusercontent.apps.1234567890-agentinbox',
  redirect: 'com.googleusercontent.apps.1234567890-agentinbox:/oauth2redirect',
})
const GATE = 'a'.repeat(64)
const slot = globalThis as Record<symbol, unknown>

/** a safeStorage stand-in that records each call; its blobs start "enc:" */
function fakeSafeStorage(available: unknown = true) {
  const calls: string[] = []
  return {
    calls,
    isEncryptionAvailable: () => { calls.push('isEncryptionAvailable'); return available },
    encryptString: (text: string) => { calls.push('encryptString'); return Buffer.from(`enc:${text}`) },
    decryptString: (blob: Buffer) => {
      calls.push('decryptString')
      const text = blob.toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.')
      return text.slice(4)
    },
  }
}

// what a build before this one wrote for a person's own client
const OWN = { kind: 'own', id: '123-made-up.apps.googleusercontent.com', secret: 'test:c2VjcmV0' }
const sealed = (over: Partial<Record<keyof SealedFile, unknown>> = {}): Record<string, unknown> => ({
  schema: 2, vault: 'test', endpoints: 'test', client: { kind: 'built_in' }, refresh_token: 'test:cmVmcmVzaA==', saved_at: '2026-11-30T12:00:00.000Z', ...over,
})
// what 3.2.0 wrote: the person's own client in two plain keys
const sealedOne = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 1, vault: 'test', endpoints: 'test', client_id: OWN.id,
  client_secret: 'test:c2VjcmV0', refresh_token: 'test:cmVmcmVzaA==', saved_at: '2026-11-30T12:00:00.000Z', ...over,
})

afterEach(() => {
  delete slot[Symbol.for(VAULT_KEY)]
  removeScratchDirs()
})

describe('the vault main hands the viewer', () => {
  it('electron/shared-vault.cjs: its key, and making a vault calls no safeStorage method', () => {
    expect(VAULT_KEY).toBe('agent-inbox.shared-vault')
    const storage = fakeSafeStorage()
    const vault = createSharedVault(storage)
    expect(storage.calls).toEqual([])
    expect(Object.isFrozen(vault)).toBe(true)
    expect(Object.keys(vault).sort()).toEqual(['available', 'open', 'seal'])
  })

  it('available only when safeStorage says exactly true; seal is base64 of encryptString, open reverses it', () => {
    expect(createSharedVault(fakeSafeStorage(true)).available()).toBe(true)
    for (const answer of [false, 'true', 1, null]) expect(createSharedVault(fakeSafeStorage(answer)).available(), String(answer)).toBe(false)
    const storage = fakeSafeStorage()
    const vault = createSharedVault(storage)
    const blob = vault.seal('a refresh token')
    expect(blob).toBe(Buffer.from('enc:a refresh token').toString('base64'))
    expect(vault.open(blob)).toBe('a refresh token')
    expect(storage.calls).toEqual(['encryptString', 'decryptString'])
  })

  it('real and test blobs never cross', () => {
    const storage = fakeSafeStorage()
    const real = createSharedVault(storage)
    const test = testVault()
    const testBlob = test.seal('secret')
    expect(testBlob).toBe(`test:${Buffer.from('secret').toString('base64')}`)
    expect(test.open(testBlob)).toBe('secret')
    expect(test.available()).toBe(true)
    // the real vault refuses a test blob before safeStorage sees it
    expect(() => real.open(testBlob)).toThrow()
    expect(storage.calls).toEqual([])
    expect(() => test.open(real.seal('secret'))).toThrow()
    expect(() => test.open('secret')).toThrow()
  })

  it('the hand-over: the vault, the gate secret and whether the app is packaged, and no client, frozen; making it calls no safeStorage method', () => {
    const storage = fakeSafeStorage()
    const handOver = createSharedHandOver(storage, { gate: GATE, packaged: true })
    expect(Object.isFrozen(handOver)).toBe(true)
    expect(Object.keys(handOver).sort()).toEqual(['gate', 'packaged', 'vault'])
    expect(handOver).toMatchObject({ gate: GATE, packaged: true })
    expect(Object.keys(handOver.vault).sort()).toEqual(['available', 'open', 'seal'])
    expect(createSharedHandOver(storage, { gate: GATE, packaged: 'yes' as unknown as boolean }).packaged).toBe(false)
    expect(storage.calls).toEqual([])
  })

  it('takeHandOver takes it once and deletes it; a vault without the three functions, or a gate under 32 characters, is null', () => {
    const key = Symbol.for(VAULT_KEY)
    const handOver = createSharedHandOver(fakeSafeStorage(), { gate: GATE, packaged: false })
    slot[key] = handOver
    expect(takeHandOver()).toEqual({ vault: handOver.vault, gate: GATE, packaged: false })
    expect(key in slot).toBe(false)
    expect(takeHandOver()).toBeNull()
    for (const bad of [null, 'vault', 1]) {
      slot[key] = bad
      expect(takeHandOver(), JSON.stringify(bad)).toBeNull()
      expect(key in slot).toBe(false)
    }
    for (const vault of [{ available: () => true, seal: (t: string) => t }, { available: true, seal: () => '', open: () => '' }, { available: () => true, seal: 'x', open: () => '' }]) {
      slot[key] = { vault, gate: GATE, packaged: true }
      expect(takeHandOver()).toEqual({ vault: null, gate: GATE, packaged: true })
    }
    for (const gate of ['a'.repeat(31), 32, null]) {
      slot[key] = { vault: handOver.vault, gate, packaged: 'true' }
      expect(takeHandOver(), String(gate)).toEqual({ vault: handOver.vault, gate: null, packaged: false })
    }
  })

  it('takeHandOver takes no client from the hand-over: the viewer reads the app’s own', () => {
    slot[Symbol.for(VAULT_KEY)] = { vault: null, gate: GATE, packaged: true, builtIn: { id: MADE_UP.id, secret: 'x' }, client: MADE_UP }
    expect(takeHandOver()).toEqual({ vault: null, gate: GATE, packaged: true })
  })
})

describe('what the viewer runs with (sharedSetup)', () => {
  const vault = createSharedVault(fakeSafeStorage())
  const origin = 'http://127.0.0.1:4555'
  const testGate = 'g'.repeat(32)
  const clientFile = (id: string) => {
    const file = join(scratchDir('shared-client-'), 'google-client.json')
    writeFileSync(file, JSON.stringify({ schema: 1, client_id: id }))
    return file
  }
  const mac = (id: string) => ({ platform: 'darwin', file: clientFile(id) })

  it('the app’s hand-over: its vault and its gate, Google’s endpoints, and the client a packaged Mac app carries', () => {
    expect(sharedSetup({ vault, gate: GATE, packaged: true }, {}, mac(MADE_UP.id))).toEqual({ vault, origin: null, gate: GATE, builtIn: MADE_UP })
    // a release with the empty ID, a Linux package, an app run from source: no client
    expect(sharedSetup({ vault, gate: GATE, packaged: true }, {}, mac(''))).toEqual({ vault, origin: null, gate: GATE, builtIn: null })
    expect(sharedSetup({ vault, gate: GATE, packaged: true }, {}, { platform: 'linux', file: clientFile(MADE_UP.id) }).builtIn).toBeNull()
    expect(sharedSetup({ vault, gate: GATE, packaged: false }, {}, mac(MADE_UP.id)).builtIn).toBeNull()
    // the test client's switch means nothing without the test switch
    expect(sharedSetup({ vault, gate: GATE, packaged: false }, { AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }, mac(''))).toMatchObject({ builtIn: null })
    // by default, the tracked release/google-client.json and this process's platform
    expect(sharedSetup({ vault, gate: GATE, packaged: false }, {}).builtIn).toBeNull()
  })

  it('a packaged app ignores the test switch, its gate and its made-up client', () => {
    expect(sharedSetup({ vault, gate: GATE, packaged: true }, { AGENT_INBOX_SHARED_TEST: origin, AGENT_INBOX_SHARED_TEST_GATE: testGate, AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }, mac('')))
      .toEqual({ vault, origin: null, gate: GATE, builtIn: null })
  })

  it('an app that is not packaged takes the test switch, with its own vault and gate; the client is the made-up one, or none', () => {
    expect(sharedSetup({ vault, gate: GATE, packaged: false }, { AGENT_INBOX_SHARED_TEST: origin, AGENT_INBOX_SHARED_TEST_GATE: testGate }, mac(MADE_UP.id)))
      .toEqual({ vault, origin, gate: GATE, builtIn: null })
    // AGENT_INBOX_SHARED_TEST_BUILT_IN=1, exactly: the made-up client
    expect(sharedSetup({ vault, gate: GATE, packaged: false }, { AGENT_INBOX_SHARED_TEST: origin, AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }))
      .toEqual({ vault, origin, gate: GATE, builtIn: MADE_UP })
    for (const value of ['0', 'true', '', ' 1']) {
      expect(sharedSetup(null, { AGENT_INBOX_SHARED_TEST: origin, AGENT_INBOX_SHARED_TEST_BUILT_IN: value }).builtIn, value).toBeNull()
    }
    expect(sharedSetup(null, { AGENT_INBOX_SHARED_TEST: origin, AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }).builtIn).toEqual(MADE_UP)
    // set but invalid, the feature is off, and so is the test client
    expect(sharedSetup(null, { AGENT_INBOX_SHARED_TEST: 'https://evil.example', AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }).builtIn).toBeNull()
  })

  it('no hand-over: no vault and no gate, unless the test switch is on; then the test vault, and the gate from AGENT_INBOX_SHARED_TEST_GATE', () => {
    expect(sharedSetup(null, { AGENT_INBOX_SHARED_TEST_GATE: testGate })).toEqual({ vault: null, origin: null, gate: null, builtIn: null })
    const on = sharedSetup(null, { AGENT_INBOX_SHARED_TEST: origin, AGENT_INBOX_SHARED_TEST_GATE: testGate })
    expect(on).toMatchObject({ origin, gate: testGate })
    expect(on.vault!.seal('x')).toMatch(/^test:/)
    expect(sharedSetup(null, { AGENT_INBOX_SHARED_TEST: origin, AGENT_INBOX_SHARED_TEST_GATE: 'g'.repeat(31) })).toMatchObject({ origin, gate: null })
    expect(sharedSetup(null, { AGENT_INBOX_SHARED_TEST: origin })).toMatchObject({ origin, gate: null })
    // a test switch that is set but not a loopback origin turns the feature off
    expect(sharedSetup(null, { AGENT_INBOX_SHARED_TEST: 'https://evil.example', AGENT_INBOX_SHARED_TEST_GATE: testGate })).toEqual({ vault: null, origin: null, gate: null, builtIn: null })
  })
})

describe('the test switch', () => {
  it('accepts only http://127.0.0.1:<port> and http://[::1]:<port>', () => {
    expect(sharedTestOrigin('http://127.0.0.1:4555')).toBe('http://127.0.0.1:4555')
    expect(sharedTestOrigin('http://[::1]:1')).toBe('http://[::1]:1')
    expect(sharedTestOrigin('http://127.0.0.1:65535')).toBe('http://127.0.0.1:65535')
    for (const bad of [undefined, '', 'http://127.0.0.1', 'http://127.0.0.1:', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:04555',
      'https://127.0.0.1:4555', 'http://localhost:4555', 'http://127.0.0.2:4555', 'http://0.0.0.0:4555', 'http://127.0.0.1:4555/', 'http://[::1]:4555/x',
      ' http://127.0.0.1:4555', 'http://127.0.0.1:4555\n', 'http://user@127.0.0.1:4555', 'HTTP://127.0.0.1:4555', 'https://oauth2.googleapis.com']) {
      expect(sharedTestOrigin(bad), String(bad)).toBeNull()
    }
  })
})

describe('the sealed file', () => {
  const place = () => join(scratchDir('shared-vault-'), SEALED_FILE)
  const put = (file: string, content: string | Buffer, mode = 0o600) => {
    writeFileSync(file, content, { mode })
    chmodSync(file, mode)
  }

  it('is shared-location.json; a file that is not there is missing', () => {
    expect(SEALED_FILE).toBe('shared-location.json')
    expect(readSealedFile(place())).toEqual({ ok: false, reason: 'missing' })
  })

  it('reads a well-formed file, with or without a refresh token; one an own client wrote as that kind only, its ID and secret dropped', () => {
    const file = place()
    put(file, JSON.stringify(sealed()))
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed() })
    put(file, JSON.stringify(sealed({ refresh_token: null, vault: 'safe-storage', endpoints: 'google' })))
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed({ refresh_token: null, vault: 'safe-storage', endpoints: 'google' }) })
    put(file, JSON.stringify(sealed({ client: OWN })))
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed({ client: { kind: 'own' } }) })
  })

  it('reads a schema 1 file (3.2.0’s) as an own client’s: a sign-in to renew, its ID and secret dropped', () => {
    const file = place()
    put(file, JSON.stringify(sealedOne()))
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed({ client: { kind: 'own' } }) })
    put(file, JSON.stringify(sealedOne({ refresh_token: null })))
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed({ client: { kind: 'own' }, refresh_token: null }) })
    // schema 1 keeps its own shape: a client object in it is unreadable, as are two plain keys in schema 2
    put(file, JSON.stringify({ ...sealed(), schema: 1 }))
    expect(readSealedFile(file)).toEqual({ ok: false, reason: 'unreadable' })
    put(file, JSON.stringify({ ...sealedOne(), schema: 2 }))
    expect(readSealedFile(file)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('a newer schema is newer, whatever else it holds', () => {
    const file = place()
    put(file, JSON.stringify({ schema: 3, something: 'else' }))
    expect(readSealedFile(file)).toEqual({ ok: false, reason: 'newer' })
  })

  it('refuses each case of §7.2 as unreadable', () => {
    const cases: Array<[string, (file: string) => void]> = [
      ['a symlink', (file) => { const target = `${file}.real`; put(target, JSON.stringify(sealed())); symlinkSync(target, file) }],
      ['a folder', (file) => mkdirSync(file)],
      ['open to the group', (file) => put(file, JSON.stringify(sealed()), 0o640)],
      ['open to others', (file) => put(file, JSON.stringify(sealed()), 0o604)],
      // a well-formed file, padded past the limit with trailing spaces
      ['over 16 KiB', (file) => put(file, JSON.stringify(sealed()).padEnd(16 * 1024 + 1))],
      ['not UTF-8', (file) => put(file, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]))],
      ['not JSON', (file) => put(file, '{"schema": 1,')],
      ['an array', (file) => put(file, '[1]')],
      ['schema 0', (file) => put(file, JSON.stringify(sealed({ schema: 0 })))],
      ['schema "1"', (file) => put(file, JSON.stringify(sealed({ schema: '1' })))],
      ['schema 1.5', (file) => put(file, JSON.stringify(sealed({ schema: 1.5 })))],
      ['another vault', (file) => put(file, JSON.stringify(sealed({ vault: 'keychain' })))],
      ['other endpoints', (file) => put(file, JSON.stringify(sealed({ endpoints: 'http://127.0.0.1:1' })))],
      ['an unknown key', (file) => put(file, JSON.stringify({ ...sealed(), extra: 1 }))],
      ['a missing key', (file) => { const { saved_at: _gone, ...rest } = sealed(); put(file, JSON.stringify(rest)) }],
      ['an empty client ID', (file) => put(file, JSON.stringify(sealed({ client: { ...OWN, id: '' } })))],
      ['a client ID of 201 characters', (file) => put(file, JSON.stringify(sealed({ client: { ...OWN, id: 'a'.repeat(201) } })))],
      ['a missing secret', (file) => put(file, JSON.stringify(sealed({ client: { ...OWN, secret: '' } })))],
      ['an own client with no secret key', (file) => put(file, JSON.stringify(sealed({ client: { kind: 'own', id: OWN.id } })))],
      ['a built-in client with an ID', (file) => put(file, JSON.stringify(sealed({ client: { kind: 'built_in', id: OWN.id } })))],
      ['a built-in client with a secret', (file) => put(file, JSON.stringify(sealed({ client: { kind: 'built_in', secret: OWN.secret } })))],
      ['another kind of client', (file) => put(file, JSON.stringify(sealed({ client: { ...OWN, kind: 'shared' } })))],
      ['a client that is not an object', (file) => put(file, JSON.stringify(sealed({ client: 'own' })))],
      ['a client that is an array', (file) => put(file, JSON.stringify(sealed({ client: [OWN] })))],
      ['no client', (file) => put(file, JSON.stringify(sealed({ client: null })))],
      ['schema 1 with an empty client ID', (file) => put(file, JSON.stringify(sealedOne({ client_id: '' })))],
      ['schema 1 with a missing secret', (file) => put(file, JSON.stringify(sealedOne({ client_secret: '' })))],
      ['a refresh token that is not text', (file) => put(file, JSON.stringify(sealed({ refresh_token: 7 })))],
      ['an empty refresh token', (file) => put(file, JSON.stringify(sealed({ refresh_token: '' })))],
      ['no saving time', (file) => put(file, JSON.stringify(sealed({ saved_at: null })))],
    ]
    for (const [name, make] of cases) {
      const file = place()
      make(file)
      expect(readSealedFile(file), name).toEqual({ ok: false, reason: 'unreadable' })
    }
  })

  it('refuses a file another user owns, a field that is not UTF-8, and a saving time over 64 characters', () => {
    const file = place()
    put(file, JSON.stringify(sealed()))
    const uid = process.getuid!()
    const spy = vi.spyOn(process, 'getuid').mockReturnValue(uid + 1)
    try {
      expect(readSealedFile(file)).toEqual({ ok: false, reason: 'unreadable' })
    } finally {
      spy.mockRestore()
    }
    expect(readSealedFile(file).ok).toBe(true)
    const text = JSON.stringify(sealed({ client: { ...OWN, id: 'aXb' } }))
    put(file, Buffer.concat([Buffer.from(text.slice(0, text.indexOf('aXb') + 1)), Buffer.from([0xff]), Buffer.from(text.slice(text.indexOf('aXb') + 2))]))
    expect(readSealedFile(file)).toEqual({ ok: false, reason: 'unreadable' })
    put(file, JSON.stringify(sealed({ saved_at: 'x'.repeat(65) })))
    expect(readSealedFile(file)).toEqual({ ok: false, reason: 'unreadable' })
    put(file, JSON.stringify(sealed({ saved_at: 'x'.repeat(64) })))
    expect(readSealedFile(file).ok).toBe(true)
  })

  it('a FIFO is refused without waiting for a writer', () => {
    const file = place()
    execFileSync('mkfifo', ['-m', '600', file])
    expect(statSync(file).isFIFO()).toBe(true)
    expect(readSealedFile(file)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('is written 0600 by temp file and rename, and read back the same', async () => {
    const file = place()
    const old = process.umask(0)
    try {
      await writeSealedFile(file, sealed() as unknown as SealedFile)
    } finally {
      process.umask(old)
    }
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed() })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(sealed())
    await writeSealedFile(file, sealed({ refresh_token: null }) as unknown as SealedFile)
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed({ refresh_token: null }) })
    // no temp file or lock is left beside it
    expect(readdirSync(join(file, '..'))).toEqual([SEALED_FILE])
  })

  it('writes over an unreadable file, but never over a newer one', async () => {
    const file = place()
    put(file, 'not json', 0o644)
    await writeSealedFile(file, sealed() as unknown as SealedFile)
    expect(readSealedFile(file)).toEqual({ ok: true, value: sealed() })
    const newer = JSON.stringify({ schema: 3, client_id: 'kept' })
    put(file, newer)
    await expect(writeSealedFile(file, sealed() as unknown as SealedFile)).rejects.toThrow('newer_file')
    expect(readFileSync(file, 'utf8')).toBe(newer)
  })

  it('a newer file is newer whatever else is wrong with it, and is never written over', async () => {
    const cases: Array<[string, (file: string) => string]> = [
      ['open to others', (file) => { const text = JSON.stringify({ schema: 3, x: 1 }); put(file, text, 0o644); return text }],
      ['open to the group', (file) => { const text = JSON.stringify({ schema: 4 }); put(file, text, 0o660); return text }],
      ['over 16 KiB', (file) => { const text = JSON.stringify({ schema: 3, pad: 'x'.repeat(20 * 1024) }); put(file, text); return text }],
    ]
    for (const [name, make] of cases) {
      const file = place()
      const text = make(file)
      expect(readSealedFile(file), name).toEqual({ ok: false, reason: 'newer' })
      await expect(writeSealedFile(file, sealed() as unknown as SealedFile), name).rejects.toThrow('newer_file')
      expect(readFileSync(file, 'utf8'), name).toBe(text)
    }
    // a file that can't be read as a file at all is still unreadable
    const link = place()
    put(`${link}.real`, JSON.stringify({ schema: 3 }))
    symlinkSync(`${link}.real`, link)
    expect(readSealedFile(link)).toEqual({ ok: false, reason: 'unreadable' })
  })
})
