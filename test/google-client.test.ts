// The app's Google client: one public ID in release/google-client.json, of Google's iOS type, with no
// secret anywhere; the redirect link derived from it; who can sign in; and the link scheme the macOS
// app declares in its Info.plist, written before signing.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { googleUrlTypes, markGoogleUrlType, URL_TYPE_NAME } from '../scripts/google-url-type.mjs'
import { scratchDir } from './scratch.js'

const root = resolve(process.cwd())
const { GOOGLE_CLIENT_ID, CLIENT_FILE, TEST_CLIENT_ID, clientFor, readClient, appClient } = createRequire(import.meta.url)('../electron/google-client.cjs') as
  typeof import('../electron/google-client.cjs')
// Made up: never a real client.
const ID = '1234567890-agentinbox.apps.googleusercontent.com'
const SCHEME = 'com.googleusercontent.apps.1234567890-agentinbox'
const REDIRECT = `${SCHEME}:/oauth2redirect`

function clientFile(text: string) {
  const file = join(scratchDir('google-client-'), 'google-client.json')
  writeFileSync(file, text)
  return file
}

describe('electron/google-client.cjs', () => {
  it('derives the scheme and the redirect link from the ID', () => {
    expect(clientFor(ID)).toEqual({ id: ID, scheme: SCHEME, redirect: REDIRECT })
    expect(Object.isFrozen(clientFor(ID))).toBe(true)
    for (const bad of ['', 'agentinbox.apps.googleusercontent.com', `${ID}.evil`, ` ${ID}`, `${ID}\n`, 7, null]) expect(clientFor(bad), String(bad)).toBeNull()
  })

  it('reads exactly { schema: 1, client_id }; empty, missing or malformed is no client', () => {
    expect(readClient(clientFile(`{ "schema": 1, "client_id": "${ID}" }\n`))).toEqual({ id: ID, scheme: SCHEME, redirect: REDIRECT })
    for (const text of [
      '{ "schema": 1, "client_id": "" }', `{ "schema": 2, "client_id": "${ID}" }`, `{ "schema": 1, "client_id": "${ID}", "client_secret": "x" }`,
      `{ "client_id": "${ID}" }`, `["${ID}"]`, 'null', 'not json', `{ "schema": 1, "client_id": "${ID}x" }`, `{ "schema": 1, "client_id": "${' '.repeat(5000)}" }`,
    ]) expect(readClient(clientFile(text)), text.slice(0, 60)).toBeNull()
    expect(readClient(join(scratchDir('google-client-'), 'missing.json'))).toBeNull()
  })

  it('the tracked file is release/google-client.json, of that shape, with an empty or well-formed ID', () => {
    expect(CLIENT_FILE).toBe(join(root, 'release', 'google-client.json'))
    const value = JSON.parse(readFileSync(CLIENT_FILE, 'utf8')) as Record<string, unknown>
    expect(Object.keys(value).sort()).toEqual(['client_id', 'schema'])
    expect(value.schema).toBe(1)
    expect(value.client_id === '' || GOOGLE_CLIENT_ID.test(value.client_id as string)).toBe(true)
  })

  it('who can sign in: a packaged macOS app with the ID set, or test mode with the made-up client', () => {
    const set = clientFile(`{ "schema": 1, "client_id": "${ID}" }`)
    const empty = clientFile('{ "schema": 1, "client_id": "" }')
    const TEST = { AGENT_INBOX_SHARED_TEST: 'http://127.0.0.1:4555', AGENT_INBOX_SHARED_TEST_BUILT_IN: '1' }
    expect(TEST_CLIENT_ID).toBe(ID)
    expect(appClient({ packaged: true, platform: 'darwin', env: {}, file: set })?.redirect).toBe(REDIRECT)
    // a release with the empty ID, a Linux package, a build from source
    expect(appClient({ packaged: true, platform: 'darwin', env: {}, file: empty })).toBeNull()
    expect(appClient({ packaged: true, platform: 'linux', env: {}, file: set })).toBeNull()
    expect(appClient({ packaged: false, platform: 'darwin', env: {}, file: set })).toBeNull()
    // test mode, unpackaged only
    expect(appClient({ packaged: false, platform: 'linux', env: TEST, file: empty })).toEqual({ id: ID, scheme: SCHEME, redirect: REDIRECT })
    expect(appClient({ packaged: false, platform: 'darwin', env: { ...TEST, AGENT_INBOX_SHARED_TEST_BUILT_IN: 'yes' }, file: set })).toBeNull()
    expect(appClient({ packaged: false, platform: 'darwin', env: { ...TEST, AGENT_INBOX_SHARED_TEST: 'http://example.com:1' }, file: set })).toBeNull()
    // a packaged app ignores the test switch
    expect(appClient({ packaged: true, platform: 'darwin', env: TEST, file: empty })).toBeNull()
    expect(appClient({ packaged: true, platform: 'darwin', env: TEST, file: set })?.id).toBe(ID)
  })

  it('the ID rule is written once, here; the viewer takes the client from it', () => {
    expect(readFileSync(join(root, 'src', 'shared-vault.ts'), 'utf8')).toContain("require('../electron/google-client.cjs')")
    const rules = execFileSync('git', ['grep', '-l', '-F', 'apps\\.googleusercontent\\.com$/', '--', 'src', 'electron', 'scripts', 'public'], { cwd: root, encoding: 'utf8' })
    expect(rules.trim().split('\n')).toEqual(['electron/google-client.cjs'])
  })
})

describe('the macOS app declares the link scheme', () => {
  const thin = readFileSync(join(root, 'scripts', 'build-thin-app.mjs'), 'utf8')
  const assemble = readFileSync(join(root, 'scripts', 'assemble-macos-release.mjs'), 'utf8')

  it('one CFBundleURLTypes entry with the scheme when the ID is set, none when it is empty', () => {
    expect(googleUrlTypes(clientFile(`{ "schema": 1, "client_id": "${ID}" }`))).toEqual({
      CFBundleURLTypes: [{ CFBundleURLName: URL_TYPE_NAME, CFBundleURLSchemes: [SCHEME] }],
    })
    expect(googleUrlTypes(clientFile('{ "schema": 1, "client_id": "" }'))).toEqual({})
  })

  it('the thin app: packager writes it from the staged release/google-client.json', () => {
    const made = thin.indexOf('const extendInfo = {')
    const extend = thin.slice(made, thin.indexOf('}\n', made))
    expect(extend).toContain("...googleUrlTypes(join(stageRoot, 'release', 'google-client.json')),")
    expect(thin.indexOf('copyRequiredTree(repoRoot, stageRoot)')).toBeLessThan(made)
    const pack = thin.slice(thin.indexOf('await packager({'), thin.indexOf('if (paths.length !== 1)'))
    expect(pack).toContain('      extendInfo,\n')
    expect(made).toBeLessThan(thin.indexOf('await packager({'))
    expect(thin).toContain("import { googleUrlTypes } from './google-url-type.mjs'")
  })

  it('the assembled release: set again from its copy’s own file, after the copy and before any signing', () => {
    const body = assemble.slice(assemble.indexOf('export async function assembleMacRelease('), assemble.indexOf('async function main('))
    const mark = body.indexOf("markGoogleUrlType(join(app, 'Contents', 'Info.plist'), join(appResources, 'release', 'google-client.json'))")
    expect(mark).toBeGreaterThan(body.indexOf("execFileSync('/usr/bin/ditto', [resolve(arm64App), app], {"))
    expect(mark).toBeGreaterThan(body.indexOf("const appResources = join(app, 'Contents', 'Resources', 'app')"))
    expect(mark).toBeLessThan(body.indexOf('signPortableRuntime({'))
    expect(mark).toBeLessThan(body.indexOf('await signElectronEnvelope({'))
    expect(mark).toBeLessThan(body.indexOf('const appTreeDigest = treeIdentity(app)'))
    expect(body.split('markGoogleUrlType(').length - 1).toBe(1)
  })

  it('PlistBuddy is told to replace any entry with exactly one, or to leave none', () => {
    const calls: string[][] = []
    const run = (args: string[]) => { calls.push(args) }
    expect(markGoogleUrlType('/x/Info.plist', clientFile(`{ "schema": 1, "client_id": "${ID}" }`), run)).toBe(SCHEME)
    expect(calls).toEqual([
      ['-c', 'Delete :CFBundleURLTypes', '/x/Info.plist'],
      ['-c', 'Add :CFBundleURLTypes array', '-c', 'Add :CFBundleURLTypes:0 dict', '-c', `Add :CFBundleURLTypes:0:CFBundleURLName string ${URL_TYPE_NAME}`,
        '-c', 'Add :CFBundleURLTypes:0:CFBundleURLSchemes array', '-c', `Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${SCHEME}`, '/x/Info.plist'],
    ])
    calls.length = 0
    expect(markGoogleUrlType('/x/Info.plist', clientFile('{ "schema": 1, "client_id": "" }'), run)).toBeNull()
    expect(calls).toEqual([['-c', 'Delete :CFBundleURLTypes', '/x/Info.plist']])
  })

  // The same Info.plist the outer signature then seals.
  it.skipIf(process.platform !== 'darwin')('a real Info.plist: the scheme is there when the ID is set, gone when it is empty, and the signature covers it', () => {
    const temp = scratchDir('google-url-type-')
    const app = join(temp, 'Agent Inbox.app')
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(join(temp, 'main.c'), 'int main(void) { return 0; }\n')
    execFileSync('/usr/bin/xcrun', ['clang', '-arch', 'arm64', join(temp, 'main.c'), '-o', join(app, 'Contents', 'MacOS', 'Agent Inbox')])
    const plist = join(app, 'Contents', 'Info.plist')
    writeFileSync(plist, [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>CFBundleExecutable</key><string>Agent Inbox</string>',
      '<key>CFBundleIdentifier</key><string>com.example.google-url-type-test</string>',
      '<key>CFBundlePackageType</key><string>APPL</string>',
      '</dict></plist>',
      '',
    ].join('\n'))
    const read = () => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' })) as Record<string, unknown>
    markGoogleUrlType(plist, clientFile(`{ "schema": 1, "client_id": "${ID}" }`))
    // twice: still one entry
    markGoogleUrlType(plist, clientFile(`{ "schema": 1, "client_id": "${ID}" }`))
    expect(read().CFBundleURLTypes).toEqual([{ CFBundleURLName: URL_TYPE_NAME, CFBundleURLSchemes: [SCHEME] }])
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', app], { stdio: 'pipe' })
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', app], { stdio: 'pipe' })
    // a change after signing breaks the seal
    markGoogleUrlType(plist, clientFile('{ "schema": 1, "client_id": "" }'))
    expect(read().CFBundleURLTypes).toBeUndefined()
    expect(spawnSync('/usr/bin/codesign', ['--verify', '--strict', app]).status).not.toBe(0)
  })
})

describe('no secret, no release secrets', () => {
  it('no build script, workflow or app code names a client secret or the old release variables', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
    const naming = tracked.filter((path) => /^(scripts|release|electron|src|public|\.github)\//.test(path) && existsSync(join(root, path)) && lstatSync(join(root, path)).isFile())
      .filter((path) => /GOOGLE_OAUTH|client_secret|clientSecret/i.test(readFileSync(join(root, path), 'utf8')))
    // the one name left: src/shared-vault.ts recognises the key in a sealed file version 3.2.0 wrote, to
    // read that file as a sign-in to renew; it sends nothing
    expect(naming).toEqual(['src/shared-vault.ts'])
    const vault = readFileSync(join(root, 'src', 'shared-vault.ts'), 'utf8')
    expect(vault.split('\n').filter((line) => /client_secret/.test(line)).map((line) => line.trim())).toEqual([
      "const KEYS_1 = ['client_id', 'client_secret', 'endpoints', 'refresh_token', 'saved_at', 'schema', 'vault']",
      "} else if (v.schema === 1 && keysAre(v, KEYS_1)) client = ownClient(v.client_id, v.client_secret)",
    ])
    // only the tracked file: never one written into a build
    expect(tracked.filter((path) => path.endsWith('google-client.json'))).toEqual(['release/google-client.json'])
    for (const dir of ['', 'electron', 'dist']) expect(existsSync(join(root, dir, 'google-client.json')), dir).toBe(false)
  })
})

describe('repository scan', () => {
  // Shapes, not values: a Google client secret, and a client ID with a long project number
  // and a long random part, as Google issues them.
  const SECRET_SHAPE = /GOCSPX-[A-Za-z0-9_-]{10,}/g
  const REAL_ID_SHAPE = /[0-9]{6,}-[a-z0-9]{16,}\.apps\.googleusercontent\.com/g
  const MADE_UP_IDS = new Set([ID])
  // the app's own client ID is public and allowed in its one file, and nowhere else
  const OWN_FILE = 'release/google-client.json'
  const ownId = (JSON.parse(readFileSync(join(root, OWN_FILE), 'utf8')) as { client_id: string }).client_id

  function findings(text: string, path = '', own = ownId) {
    return [
      ...[...text.matchAll(SECRET_SHAPE)].map((match) => match[0]),
      ...[...text.matchAll(REAL_ID_SHAPE)].map((match) => match[0])
        .filter((id) => !MADE_UP_IDS.has(id) && !(path === OWN_FILE && own !== '' && id === own)),
    ]
  }

  it('recognises the shapes it scans for, and allows the app’s own ID in its own file only', () => {
    // Built here so that no committed line has the shape.
    const secret = `GOC${'SPX-'}${'aB3_-'.repeat(6)}`
    const id = `${'4'.repeat(12)}-${'q7'.repeat(16)}.apps.googleusercontent.com`
    expect(findings(`x "${secret}" y`)).toEqual([secret])
    expect(findings(`client_id: '${id}'`)).toEqual([id])
    expect(findings(`${ID} 123-fake.apps.googleusercontent.com fake-secret`)).toEqual([])
    expect(findings(`{ "schema": 1, "client_id": "${id}" }`, OWN_FILE, id)).toEqual([])
    expect(findings(`{ "client_id": "${id}" }`, 'docs/shared-location.md', id)).toEqual([id])
    // a secret is never allowed, in that file either
    expect(findings(`{ "client_id": "${id}", "x": "${secret}" }`, OWN_FILE, id)).toEqual([secret])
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
      if (findings(bytes.toString('utf8'), path).length) found.push(path)
    }
    expect(found).toEqual([])
  })
})
