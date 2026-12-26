// test/look-proof-views.test.ts: the proof tool's two remote views (scripts/look-proof/views.mjs). studio's
// remote.json as the app itself reads it, the headers the stand-in for Tailscale Serve sends, its refusals,
// and the bridge that stands in for the hub view's preload. The live test runs both views end to end.
import { createHash } from 'node:crypto'
import { chmodSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { readRemoteSetting } from '../src/viewer-remote.js'
import { UnsafeRunError, pickPort, portIsFree } from '../scripts/look-proof/env.mjs'
import { startSource } from '../scripts/look-proof/proof.mjs'
import { HUB, deskBridge, newSecret, offlineBridge, proxiedHeaders, remoteSetting, startHeaderProxy } from '../scripts/look-proof/views.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  removeScratchDirs()
})

const sha256 = (secret: string) => createHash('sha256').update(secret, 'ascii').digest('hex')

describe('remoteSetting', () => {
  it('remoteSetting is read by the app as on, with one device and one guest', () => {
    const ownerSecret = newSecret()
    const guestSecret = newSecret()
    expect(ownerSecret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const setting = remoteSetting({ viewerPort: 4401, port: 4402, ownerSecret, guestSecret, taken: new Set([4401, 4402]) })
    const file = join(scratchDir('look-proof-views-'), 'remote.json')
    writeFileSync(file, JSON.stringify(setting), { mode: 0o600 })
    chmodSync(file, 0o600)

    const read = readRemoteSetting(file)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.setting).toMatchObject({ enabled: true, viewerPort: 4401, port: 4402, host: 'studio.example.ts.net', logins: ['owner@example.com'] })
    expect(read.setting.devices.map((d) => [d.id, d.label, d.digest.toString('hex')])).toEqual([['3f9c0a1b2d4e5f60', 'laptop', sha256(ownerSecret)]])
    expect(read.setting.guests).toHaveLength(1)
    expect(read.setting.guests[0]).toMatchObject({ id: 'a1b2c3d4e5f60718', label: 'guest laptop', login: 'guest@example.com', name: 'Guest' })
    expect(read.setting.guests[0]!.projects).toEqual(['garden'])
    expect(read.setting.guests[0]!.digest.toString('hex')).toBe(sha256(guestSecret))
  })

  it('remoteSetting refuses a port outside 4400-4499, 4319, and the viewer\'s own port', () => {
    const secrets = { ownerSecret: newSecret(), guestSecret: newSecret() }
    const taken = new Set([4401, 4402, 4500, 4319, 4392])
    expect(() => remoteSetting({ viewerPort: 4401, port: 4500, ...secrets, taken })).toThrow(UnsafeRunError)
    expect(() => remoteSetting({ viewerPort: 4401, port: 4319, ...secrets, taken })).toThrow('port 4319 is forbidden')
    expect(() => remoteSetting({ viewerPort: 4392, port: 4402, ...secrets, taken })).toThrow('port 4392 is forbidden')
    expect(() => remoteSetting({ viewerPort: 4401, port: 4401, ...secrets, taken })).toThrow(UnsafeRunError)
    // a port this run did not pick
    expect(() => remoteSetting({ viewerPort: 4401, port: 4403, ...secrets, taken })).toThrow(UnsafeRunError)
    // a secret that is not one pairing would hand out
    expect(() => remoteSetting({ viewerPort: 4401, port: 4402, ownerSecret: 'short', guestSecret: secrets.guestSecret, taken })).toThrow(UnsafeRunError)
  })
})

describe('proxiedHeaders', () => {
  const owner = { login: HUB.login, secret: 'S'.repeat(43) }

  it('proxiedHeaders sets the hub\'s host, login and device, and rewrites Origin only when sent', () => {
    const incoming = {
      host: '127.0.0.1:4403',
      accept: 'application/json',
      'tailscale-user-login': 'someone@example.com',
      'x-agent-inbox-device': 'X'.repeat(43),
      'sec-fetch-site': 'same-origin',
    }
    expect(proxiedHeaders(incoming, owner)).toEqual({
      accept: 'application/json',
      'sec-fetch-site': 'same-origin',
      host: 'studio.example.ts.net',
      'tailscale-user-login': 'owner@example.com',
      'x-agent-inbox-device': owner.secret,
    })
    const posted = proxiedHeaders({ ...incoming, origin: 'http://127.0.0.1:4403' }, { login: HUB.guestLogin, secret: owner.secret })
    expect(posted.origin).toBe('https://studio.example.ts.net')
    expect(posted['tailscale-user-login']).toBe('guest@example.com')
    // the incoming object is left alone
    expect(incoming.host).toBe('127.0.0.1:4403')
  })

  it('proxiedHeaders drops a sent Tailscale-Funnel-Request', () => {
    const out = proxiedHeaders({ host: '127.0.0.1:4403', 'tailscale-funnel-request': '?1' }, owner)
    expect(Object.keys(out).sort()).toEqual(['host', 'tailscale-user-login', 'x-agent-inbox-device'])
  })
})

describe('startHeaderProxy', () => {
  const who = { login: HUB.login, secret: 'S'.repeat(43) }

  it('startHeaderProxy refuses 4392 and 4500', async () => {
    const taken = new Set([4392, 4401, 4500, 4319])
    await expect(startHeaderProxy({ listenPort: 4392, targetPort: 4401, who, taken })).rejects.toThrow(UnsafeRunError)
    await expect(startHeaderProxy({ listenPort: 4401, targetPort: 4500, who, taken })).rejects.toThrow(UnsafeRunError)
    await expect(startHeaderProxy({ listenPort: 4401, targetPort: 4319, who, taken })).rejects.toThrow('port 4319 is forbidden')
  })

  it('startHeaderProxy refuses a port this run did not pick, before anything listens', async () => {
    const taken = new Set<number>()
    const listenPort = await pickPort(portIsFree, taken)
    const targetPort = await pickPort(portIsFree, taken)
    taken.delete(listenPort)
    await expect(startHeaderProxy({ listenPort, targetPort, who, taken })).rejects.toThrow(`the proxy: port ${listenPort} was not picked by this run`)
    expect(await portIsFree(listenPort)).toBe(true)
    taken.add(listenPort)
    taken.delete(targetPort)
    await expect(startHeaderProxy({ listenPort, targetPort, who, taken })).rejects.toThrow(`the remote entry: port ${targetPort} was not picked by this run`)
  })

  it('forwards the request target, method and body as sent, with the hub\'s headers', async () => {
    const taken = new Set<number>()
    const targetPort = await pickPort(portIsFree, taken)
    const seen: Array<{ method?: string; url?: string; headers: IncomingHttpHeaders; raw: string[]; body: string }> = []
    const target: Server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, headers: req.headers, raw: req.rawHeaders, body: Buffer.concat(chunks).toString('utf8') })
        res.writeHead(201, { 'content-type': 'text/plain', 'x-from': 'target' })
        res.end('made')
      })
    })
    await new Promise<void>((done) => target.listen(targetPort, '127.0.0.1', done))
    closers.push(() => new Promise((done) => target.close(() => done())))
    const listenPort = await pickPort(portIsFree, taken)
    const proxy = await startHeaderProxy({ listenPort, targetPort, who, taken })
    closers.push(() => proxy.close())
    expect(proxy.port).toBe(listenPort)

    const response = await fetch(`http://127.0.0.1:${listenPort}/api/items/abc/reply?x=1`, {
      method: 'POST',
      headers: { origin: `http://127.0.0.1:${listenPort}`, 'content-type': 'application/json' },
      body: '{"text":"Loam"}',
    })
    expect(response.status).toBe(201)
    expect(response.headers.get('x-from')).toBe('target')
    expect(await response.text()).toBe('made')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/items/abc/reply?x=1', body: '{"text":"Loam"}' })
    expect(seen[0]!.headers).toMatchObject({
      host: 'studio.example.ts.net',
      origin: 'https://studio.example.ts.net',
      'tailscale-user-login': 'owner@example.com',
      'x-agent-inbox-device': who.secret,
    })
    // the gate counts each header line: each of these is sent once
    const lines = (name: string) => seen[0]!.raw.filter((_, i) => i % 2 === 0 && seen[0]!.raw[i]!.toLowerCase() === name).length
    expect([lines('host'), lines('origin'), lines('tailscale-user-login'), lines('x-agent-inbox-device')]).toEqual([1, 1, 1, 1])
  })
})

describe('deskBridge', () => {
  it('names studio as the hub, online, with the version it is given, on the page\'s origin only', async () => {
    const origin = 'http://127.0.0.1:4403'
    const source = startSource({ origin, theme: 'dark', marker: 'look-proof-eee', desk: deskBridge('3.15.1') })
    const storage = () => ({ getItem: () => '1', setItem: () => {}, clear: () => {} })
    const page = (at: string): Record<string, any> => {
      const doc: Record<string, any> = { location: { origin: at }, sessionStorage: storage(), localStorage: storage(), __lookProof: { polls: 0 } }
      doc.window = doc
      return doc
    }
    const hub = page(origin)
    runInNewContext(source, hub)
    const desk = hub.agentInboxDesk
    expect(await desk.connection()).toEqual({ mode: 'hub', label: 'studio', state: 'online', version: '3.15.1' })
    expect(typeof desk.onConnection(() => {})).toBe('function')
    expect(await desk.available()).toEqual({ open: false })
    expect(await desk.filesAvailable()).toEqual({ files: false })
    const other = page('http://127.0.0.1:4404')
    runInNewContext(source, other)
    expect(other.agentInboxDesk).toBeUndefined()
  })
})

describe('offlineBridge', () => {
  it('offlineBridge names studio as retrying, with retry and onConnection', async () => {
    const win: Record<string, any> = {}
    new Function('window', offlineBridge())(win)
    const desk = win.agentInboxDesk
    expect(await desk.connection()).toEqual({ mode: 'hub', label: 'studio', state: 'retrying', version: null })
    expect(await desk.retry()).toEqual({ ok: false })
    expect(typeof desk.onConnection(() => {})).toBe('function')
  })
})
