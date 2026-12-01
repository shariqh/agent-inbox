// The built-in Google client: two build secrets that reach one step of the protected
// signing job and one file inside the signed macOS app, and nowhere else.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  GOOGLE_CLIENT_FILE,
  MacReleaseError,
  takeGoogleClient,
  writeGoogleClient,
} from '../scripts/assemble-macos-release.mjs'
import { scratchDir } from './scratch.js'

const root = resolve(process.cwd())
const assemblePath = join(root, 'scripts', 'assemble-macos-release.mjs')
// Made up: never a real client.
const ID = '1234567890-agentinbox.apps.googleusercontent.com'
const SECRET = 'test-built-in-secret'

function appResources() {
  const dir = join(scratchDir('google-client-'), 'Agent Inbox.app', 'Contents', 'Resources', 'app')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'setup-info.json'), '{}\n')
  return dir
}

function failure(env: Record<string, string>) {
  try {
    takeGoogleClient({ ...env })
  } catch (err) {
    expect(err).toBeInstanceOf(MacReleaseError)
    return (err as Error).message
  }
  throw new Error('takeGoogleClient accepted it')
}

describe('takeGoogleClient', () => {
  it('reads both values and takes them out of the environment', () => {
    const env: Record<string, string> = { GOOGLE_OAUTH_CLIENT_ID: ID, GOOGLE_OAUTH_CLIENT_SECRET: SECRET, OTHER: 'kept' }
    expect(takeGoogleClient(env)).toEqual({ client_id: ID, client_secret: SECRET })
    expect(env).toEqual({ OTHER: 'kept' })
  })

  it('means no built-in client when both are unset or empty', () => {
    expect(takeGoogleClient({})).toBeNull()
    const empty: Record<string, string> = { GOOGLE_OAUTH_CLIENT_ID: '', GOOGLE_OAUTH_CLIENT_SECRET: '' }
    expect(takeGoogleClient(empty)).toBeNull()
    expect(empty).toEqual({})
  })

  it('fails naming the variable, never the value', () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ GOOGLE_OAUTH_CLIENT_ID: ID }, 'GOOGLE_OAUTH_CLIENT_SECRET is not set but GOOGLE_OAUTH_CLIENT_ID is: set both or neither'],
      [{ GOOGLE_OAUTH_CLIENT_ID: ID, GOOGLE_OAUTH_CLIENT_SECRET: '' }, 'GOOGLE_OAUTH_CLIENT_SECRET is not set but GOOGLE_OAUTH_CLIENT_ID is: set both or neither'],
      [{ GOOGLE_OAUTH_CLIENT_SECRET: SECRET }, 'GOOGLE_OAUTH_CLIENT_ID is not set but GOOGLE_OAUTH_CLIENT_SECRET is: set both or neither'],
    ]
    const badIds = ['agentinbox.apps.googleusercontent.com', `${ID}.evil`, `${ID}\n`, ` ${ID}`, '1234567890-agent inbox.apps.googleusercontent.com']
    for (const id of badIds) {
      cases.push([{ GOOGLE_OAUTH_CLIENT_ID: id, GOOGLE_OAUTH_CLIENT_SECRET: SECRET }, 'GOOGLE_OAUTH_CLIENT_ID does not look like a Google client ID'])
    }
    const badSecrets = ['short-sec', 'x'.repeat(201), `${SECRET}\n`, 'test built-in secret', 'test-built-in-sécret']
    for (const secret of badSecrets) {
      cases.push([{ GOOGLE_OAUTH_CLIENT_ID: ID, GOOGLE_OAUTH_CLIENT_SECRET: secret }, 'GOOGLE_OAUTH_CLIENT_SECRET must be 10 to 200 visible ASCII characters'])
    }
    for (const [env, sentence] of cases) {
      const message = failure(env)
      expect(message).toBe(sentence)
      for (const value of Object.values(env)) if (value) expect(message).not.toContain(value.trim())
    }
    // The edges of the secret rule.
    expect(takeGoogleClient({ GOOGLE_OAUTH_CLIENT_ID: ID, GOOGLE_OAUTH_CLIENT_SECRET: 'x'.repeat(10) })).not.toBeNull()
    expect(takeGoogleClient({ GOOGLE_OAUTH_CLIENT_ID: ID, GOOGLE_OAUTH_CLIENT_SECRET: '~'.repeat(200) })).not.toBeNull()
  })

  it('takes a bad value out of the environment too', () => {
    const env: Record<string, string> = { GOOGLE_OAUTH_CLIENT_ID: 'nope', GOOGLE_OAUTH_CLIENT_SECRET: SECRET }
    expect(() => takeGoogleClient(env)).toThrow(MacReleaseError)
    expect(env).toEqual({})
  })

  // The rule lives in electron/shared-vault.cjs; src/shared-google.ts takes it from there.
  it('uses the client ID rule of electron/shared-vault.cjs', () => {
    const rule = /const GOOGLE_CLIENT_ID = (\/.+\/)\n/
    const vault = readFileSync(join(root, 'electron', 'shared-vault.cjs'), 'utf8').match(rule)?.[1]
    expect(vault).toBeTruthy()
    expect(readFileSync(assemblePath, 'utf8').match(rule)?.[1]).toBe(vault)
    expect(readFileSync(join(root, 'src', 'shared-google.ts'), 'utf8')).toContain("('../electron/shared-vault.cjs')")
  })
})

describe('writeGoogleClient', () => {
  it('writes the client beside setup-info.json, mode 0644, and says so without the values', () => {
    const resources = appResources()
    const lines: string[] = []
    expect(writeGoogleClient(resources, { client_id: ID, client_secret: SECRET }, (line) => lines.push(line))).toBe(true)
    const path = join(resources, GOOGLE_CLIENT_FILE)
    expect(GOOGLE_CLIENT_FILE).toBe('google-client.json')
    expect(readFileSync(path, 'utf8')).toBe(`{"schema":1,"client_id":"${ID}","client_secret":"${SECRET}"}\n`)
    expect(statSync(path).mode & 0o777).toBe(0o644)
    expect(lines).toEqual(['built-in Google client written'])
  })

  it('writes no file and one log line when there is no client', () => {
    const resources = appResources()
    const lines: string[] = []
    expect(writeGoogleClient(resources, null, (line) => lines.push(line))).toBe(false)
    expect(existsSync(join(resources, GOOGLE_CLIENT_FILE))).toBe(false)
    expect(lines).toEqual(['no built-in Google client'])
  })

  it('refuses a thin app that already holds the file, with or without a client', () => {
    for (const client of [null, { client_id: ID, client_secret: SECRET }]) {
      const resources = appResources()
      writeFileSync(join(resources, GOOGLE_CLIENT_FILE), '{}\n')
      expect(() => writeGoogleClient(resources, client, () => {})).toThrow(
        'the thin app already holds google-client.json; only the Developer ID assembly writes it',
      )
      expect(readFileSync(join(resources, GOOGLE_CLIENT_FILE), 'utf8')).toBe('{}\n')
    }
  })

  // The arm64 release builders set umask 077; the file must still be 0644.
  it('writes mode 0644 under umask 077', () => {
    const resources = appResources()
    const code = [
      'process.umask(0o077)',
      `const { writeGoogleClient } = await import(${JSON.stringify(pathToFileURL(assemblePath).href)})`,
      `writeGoogleClient(${JSON.stringify(resources)}, { client_id: ${JSON.stringify(ID)}, client_secret: ${JSON.stringify(SECRET)} }, () => {})`,
    ].join('\n')
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' })
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    expect(statSync(join(resources, GOOGLE_CLIENT_FILE)).mode & 0o777).toBe(0o644)
  })

  // The same seal the outer Developer ID signature puts on Contents/Resources.
  it.skipIf(process.platform !== 'darwin')('is sealed by the app signature written after it', () => {
    const temp = scratchDir('google-client-sign-')
    const app = join(temp, 'Agent Inbox.app')
    const resources = join(app, 'Contents', 'Resources', 'app')
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
    mkdirSync(resources, { recursive: true })
    writeFileSync(join(temp, 'main.c'), 'int main(void) { return 0; }\n')
    execFileSync('/usr/bin/xcrun', ['clang', '-arch', 'arm64', join(temp, 'main.c'), '-o', join(app, 'Contents', 'MacOS', 'Agent Inbox')])
    writeFileSync(join(app, 'Contents', 'Info.plist'), [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>CFBundleExecutable</key><string>Agent Inbox</string>',
      '<key>CFBundleIdentifier</key><string>com.example.google-client-test</string>',
      '<key>CFBundlePackageType</key><string>APPL</string>',
      '</dict></plist>',
      '',
    ].join('\n'))
    writeFileSync(join(resources, 'setup-info.json'), '{}\n')
    writeGoogleClient(resources, { client_id: ID, client_secret: SECRET }, () => {})
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', app], { stdio: 'pipe' })
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', app], { stdio: 'pipe' })
    const sealed = readFileSync(join(app, 'Contents', '_CodeSignature', 'CodeResources'), 'utf8')
    expect(sealed).toContain('<key>Resources/app/google-client.json</key>')
    writeFileSync(join(resources, GOOGLE_CLIENT_FILE), '{}\n')
    expect(spawnSync('/usr/bin/codesign', ['--verify', '--strict', app]).status).not.toBe(0)
  })
})

describe('where the client is written', () => {
  const source = readFileSync(assemblePath, 'utf8')
  const body = source.slice(source.indexOf('export async function assembleMacRelease('), source.indexOf('async function main('))

  it('reads the values before the copy and writes into the copied app before any signing', () => {
    const take = body.indexOf('const googleClient = takeGoogleClient(process.env)')
    const copy = body.indexOf("execFileSync('/usr/bin/ditto', [resolve(arm64App), app], {")
    const resources = body.indexOf("const appResources = join(app, 'Contents', 'Resources', 'app')")
    const write = body.indexOf('writeGoogleClient(appResources, googleClient)')
    expect(take).toBeGreaterThan(-1)
    expect(copy).toBeGreaterThan(take)
    expect(write).toBeGreaterThan(resources)
    expect(resources).toBeGreaterThan(copy)
    expect(write).toBeLessThan(body.indexOf('signPortableRuntime({'))
    expect(write).toBeLessThan(body.indexOf('await signElectronEnvelope({'))
    expect(write).toBeLessThan(body.indexOf('const appTreeDigest = treeIdentity(app)'))
    expect(body.split('takeGoogleClient(').length - 1).toBe(1)
    expect(body.split('writeGoogleClient(').length - 1).toBe(1)
  })

  // Build scripts and workflows only: documentation may name the file.
  it('is named by no other build script, and the repository holds no such file', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
    expect(tracked.filter((path) => path.endsWith(GOOGLE_CLIENT_FILE))).toEqual([])
    for (const dir of ['', 'release', 'electron', 'dist']) expect(existsSync(join(root, dir, GOOGLE_CLIENT_FILE)), dir).toBe(false)
    const naming = tracked.filter((path) => /^(scripts|release|\.github\/(workflows|windows-msi))\//.test(path))
      .filter((path) => /GOOGLE_OAUTH|google-client/i.test(readFileSync(join(root, path), 'utf8')))
    expect(naming.sort()).toEqual(['.github/workflows/macos-release-protected.yml', 'scripts/assemble-macos-release.mjs'])
  })
})

describe('repository scan', () => {
  // Shapes, not values: a Google client secret, and a client ID with a long project number
  // and a long random part, as Google issues them.
  const SECRET_SHAPE = /GOCSPX-[A-Za-z0-9_-]{10,}/g
  const REAL_ID_SHAPE = /[0-9]{6,}-[a-z0-9]{16,}\.apps\.googleusercontent\.com/g
  const MADE_UP_IDS = new Set([ID])

  function findings(text: string) {
    return [
      ...[...text.matchAll(SECRET_SHAPE)].map((match) => match[0]),
      ...[...text.matchAll(REAL_ID_SHAPE)].map((match) => match[0]).filter((id) => !MADE_UP_IDS.has(id)),
    ]
  }

  it('recognises the shapes it scans for', () => {
    // Built here so that no committed line has the shape.
    const secret = `GOC${'SPX-'}${'aB3_-'.repeat(6)}`
    const id = `${'4'.repeat(12)}-${'q7'.repeat(16)}.apps.googleusercontent.com`
    expect(findings(`x "${secret}" y`)).toEqual([secret])
    expect(findings(`client_id: '${id}'`)).toEqual([id])
    expect(findings(`${ID} 123-fake.apps.googleusercontent.com fake-secret`)).toEqual([])
  })

  it('finds no Google client secret and no real-looking client ID in any tracked file', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
    expect(tracked.length).toBeGreaterThan(100)
    const found: string[] = []
    for (const path of tracked) {
      const full = join(root, path)
      if (!existsSync(full) || !statSync(full).isFile()) continue
      const bytes = readFileSync(full)
      if (bytes.subarray(0, 8000).includes(0)) continue
      // The path only: never the value in a test report.
      if (findings(bytes.toString('utf8')).length) found.push(path)
    }
    expect(found).toEqual([])
  })
})
