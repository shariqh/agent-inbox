import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { openDb, pickProjectIcon, projectIconRevisions } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { startLocalViewer } from '../src/viewer-network.js'
import { staticFiles } from '../src/viewer-static.js'
import { scratchDir } from './scratch.js'

// #412: scripts only from this origin, no plugins, <base> or form submissions, no framing.
const CSP = "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
// A route's own policy stays only when it carries a bare `sandbox`; any other gives way to CSP.
const POLICIES: Record<string, string> = {
  loose: 'default-src *',
  scripts: "default-src 'none'; sandbox allow-scripts",
  sandboxed: "default-src 'none'; sandbox",
}

interface HttpResult {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

describe('local viewer network boundary', () => {
  let server: Server
  let port: number

  beforeAll(async () => {
    const app = new Hono()
    app.get('/', (c) => c.text('viewer'))
    app.get('/api/secret', (c) => c.json({ secret: true }))
    app.post('/api/mutate', (c) => c.json({ mutated: true }))
    app.get('/api/policy', (c) => {
      const policy = POLICIES[c.req.query('policy') ?? '']
      if (policy) c.header('Content-Security-Policy', policy)
      if (c.req.query('cache') === 'own') c.header('Cache-Control', 'private, max-age=60')
      return c.text('ok')
    })
    app.get('/*', staticFiles('./public'))

    server = startLocalViewer(app, 0)
    if (!server.listening) await once(server, 'listening')
    port = (server.address() as AddressInfo).port
  })

  afterAll(async () => {
    if (!server.listening) return
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
  })

  function send(
    path: string,
    {
      method = 'GET',
      host = `127.0.0.1:${port}`,
      origin,
      fetchSite,
    }: {
      method?: string
      host?: string
      origin?: string
      fetchSite?: string
    } = {},
  ): Promise<HttpResult> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { host }
      if (origin !== undefined) headers.origin = origin
      if (fetchSite !== undefined) headers['sec-fetch-site'] = fetchSite
      const req = request(
        { hostname: '127.0.0.1', port, path, method, headers },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => { body += chunk })
          res.on('end', () => resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
          }))
        },
      )
      req.on('error', reject)
      req.end()
    })
  }

  it('opens a real IPv4 socket on 127.0.0.1 rather than a wildcard interface', () => {
    expect(server.address()).toMatchObject({
      address: '127.0.0.1',
      family: 'IPv4',
      port,
    })
  })

  it('serves the canonical authority and attests the hardened boundary', async () => {
    const response = await send('/')
    expect(response.status).toBe(200)
    expect(response.body).toBe('viewer')
    expect(response.headers['x-agent-inbox-local-boundary']).toBe('loopback-v1')
    expect(response.headers['content-security-policy']).toBe(CSP)
    expect(response.headers['x-frame-options']).toBe('DENY')
  })

  it.each([
    ['GET', '/index.html', 200, 'text/html'],
    ['HEAD', '/index.html', 200, 'text/html'],
    ['GET', '/app.js', 200, 'javascript'],
    ['GET', '/api/secret', 200, 'application/json'],
    ['GET', '/missing-module.js', 404, undefined],
  ] as const)('sends the full CSP on %s %s', async (method, path, status, type) => {
    const response = await send(path, { method })
    expect(response.status).toBe(status)
    if (type) expect(String(response.headers['content-type'])).toContain(type)
    expect(response.headers['content-security-policy']).toBe(CSP)
    expect(response.headers['x-frame-options']).toBe('DENY')
  })

  it('keeps Electron reuse independent of the CSP string', () => {
    // An older app (v2.2.0) accepts a newer viewer, and a newer app an older one,
    // because reuse and ownership compare only the boundary marker. Never bump the
    // marker or make main read the CSP to tighten the policy.
    const main = readFileSync(join(process.cwd(), 'electron/main.cjs'), 'utf8')
    const network = readFileSync(join(process.cwd(), 'src/viewer-network.ts'), 'utf8')
    expect(main).toContain("const BOUNDARY_VERSION = 'loopback-v1'")
    expect(network).toContain("const BOUNDARY_VERSION = 'loopback-v1'")
    expect(main.toLowerCase()).not.toContain('content-security-policy')
  })

  describe.each(['GET', 'HEAD'])('%s cache policy', (method) => {
    // no-cache, never a heuristic: the browser keeps the file but asks before each use, so two
    // releases of the unversioned ESM graph never mix (test/slow-link-server.test.ts revalidates)
    it.each(['/index.html', '/app.js', '/card.js', '/rowview.js', '/style.css'])(
      'makes the unversioned resource %s revalidate before every use',
      async (path) => {
        const response = await send(path, { method })
        expect(response.status).toBe(200)
        expect(response.headers['last-modified']).toBeDefined()
        expect(response.headers['etag']).toMatch(/^"[A-Za-z0-9_-]{43}"$/)
        expect(response.headers['cache-control']).toBe('no-cache')
        if (method === 'HEAD') expect(response.body).toBe('')
      },
    )
  })

  it.each([
    ['/', 200],
    ['/api/secret', 200],
    ['/missing-module.js', 404],
  ] as const)('keeps the cache policy on viewer response %s', async (path, status) => {
    const response = await send(path)
    expect(response.status).toBe(status)
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it.each([
    ['/api/policy', 'no-store', CSP],
    ['/api/policy?policy=loose', 'no-store', CSP],
    ['/api/policy?policy=scripts', 'no-store', CSP],
    ['/api/policy?cache=own', 'private, max-age=60', CSP],
    ['/api/policy?policy=sandboxed&cache=own', 'private, max-age=60', POLICIES['sandboxed']],
  ] as const)('keeps a route\'s own Cache-Control and sandbox policy, and replaces any other policy, on %s', async (path, cache, policy) => {
    const response = await send(path)
    expect([response.status, response.headers['cache-control'], response.headers['content-security-policy']]).toEqual([200, cache, policy])
  })

  it('keeps localhost as an exact browser alias', async () => {
    const response = await send('/api/mutate', {
      method: 'POST',
      host: `localhost:${port}`,
      origin: `http://localhost:${port}`,
      fetchSite: 'same-origin',
    })
    expect(response.status).toBe(200)
    expect(response.body).toContain('"mutated":true')
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it('rejects attacker-controlled Host before the viewer app', async () => {
    const response = await send('/api/secret', { host: `inbox.attacker.example:${port}` })
    expect(response.status).toBe(403)
    expect(response.body).not.toContain('secret')
  })

  it('rejects hostile and opaque browser origins', async () => {
    expect((await send('/api/secret', {
      origin: 'https://attacker.example',
      fetchSite: 'cross-site',
    })).status).toBe(403)
    expect((await send('/api/mutate', {
      method: 'POST',
      origin: 'null',
      fetchSite: 'cross-site',
    })).status).toBe(403)
  })

  it('rejects cross-site Fetch Metadata even when Origin is forged as trusted', async () => {
    const response = await send('/api/mutate', {
      method: 'POST',
      origin: `http://127.0.0.1:${port}`,
      fetchSite: 'cross-site',
    })
    expect(response.status).toBe(403)
  })

  it('requires a trusted Origin for every browser or native loopback mutation', async () => {
    expect((await send('/api/mutate', {
      method: 'POST',
      origin: `http://127.0.0.1:${port}`,
      fetchSite: 'same-origin',
    })).status).toBe(200)
    expect((await send('/api/mutate', {
      method: 'POST',
      origin: `http://127.0.0.1:${port}`,
    })).status).toBe(200)
    expect((await send('/api/mutate', { method: 'POST' })).status).toBe(403)
  })
})

// A project's picture through the loopback listener, from a real viewer over temp SQLite: the route's
// own caching and sandbox policy reach the page, while the list keeps no-store and the page's policy.
describe('a project picture through the loopback listener', () => {
  const PICTURE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
  let server: Server
  let port: number
  let db: ReturnType<typeof openDb>

  beforeAll(async () => {
    const dir = scratchDir('viewer-network-')
    db = openDb(join(dir, 'inbox.db'))
    // a PNG's signature and a 64 px square IHDR: all the hub reads of a picked picture
    const png = Buffer.alloc(33)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0)
    png.writeUInt32BE(13, 8)
    png.write('IHDR', 12, 'latin1')
    png.writeUInt32BE(64, 16)
    png.writeUInt32BE(64, 20)
    pickProjectIcon(db, 'garden', png)
    const opts = { agentHome: dir, runtimeRoot: join(dir, 'runtime'), setupInfoPath: join(dir, 'setup-info.json'), stamp: async () => ({ commit: null, dirty: false }) as never }
    server = startLocalViewer(createViewer(db, opts), 0)
    if (!server.listening) await once(server, 'listening')
    port = (server.address() as AddressInfo).port
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
    db.close()
  })

  const heads = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`)
    await response.arrayBuffer()
    return [response.status, response.headers.get('cache-control'), response.headers.get('content-security-policy')]
  }
  const icon = (v: string) => `/api/projects/icon?p=${Buffer.from('garden').toString('base64url')}&v=${v}`

  it('sends the picture under its current revision for good, and sandboxed', async () => {
    const v = projectIconRevisions(db, undefined)['garden']!
    expect(await heads(icon(v))).toEqual([200, 'private, max-age=31536000, immutable', PICTURE_POLICY])
    expect(await heads(icon('old'))).toEqual([200, 'no-cache', PICTURE_POLICY])
  })

  it('keeps no-store and the page\'s policy on the list and on a missing picture', async () => {
    expect(await heads('/api/projects/icons')).toEqual([200, 'no-store', CSP])
    expect(await heads(`/api/projects/icon?p=${Buffer.from('cellar').toString('base64url')}`)).toEqual([404, 'no-store', CSP])
  })
})
