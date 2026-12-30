// test/look-proof-cdp.test.ts: the proof tool's DevTools driver (scripts/look-proof/cdp.mjs) against a fake
// DevTools endpoint: HTTP for /json/new, /json/list and /json/close/<id>, and a page WebSocket that records
// every message and answers each one. No browser runs here.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeStartTabs, openPage, type Page } from '../scripts/look-proof/cdp.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

type Message = { id: number; method: string; params?: Record<string, unknown> }
type Target = { id: string; type: string; url: string; webSocketDebuggerUrl: string }

const servers: Server[] = []
const pages: Page[] = []
afterEach(async () => {
  for (const page of pages.splice(0)) await page.close().catch(() => {})
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => {
    server.closeAllConnections()
    server.close(done)
  })))
  removeScratchDirs()
})

/** A DevTools endpoint; `answer` gives each message's reply (default `{ result: {} }`). */
async function fakeDevTools(answer: (message: Message) => object = () => ({ result: {} })) {
  const seen = { messages: [] as Message[], closed: [] as string[], requests: [] as string[] }
  const targets: Target[] = []
  let next = 1
  const server = createServer((request, response) => {
    const { port } = server.address() as AddressInfo
    const url = request.url ?? ''
    seen.requests.push(`${request.method} ${url}`)
    const json = (body: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url.startsWith('/json/new?') && request.method === 'PUT') {
      const id = `T${next++}`
      const target = { id, type: 'page', url: decodeURIComponent(url.slice('/json/new?'.length)), webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${id}` }
      targets.push(target)
      json(target)
    } else if (url === '/json/list') {
      json(targets)
    } else if (url.startsWith('/json/close/')) {
      seen.closed.push(url.slice('/json/close/'.length))
      response.writeHead(200).end('Target is closing')
    } else {
      response.writeHead(404).end()
    }
  })
  server.on('upgrade', (request, socket) => {
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    let pending = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk])
      while (pending.length >= 2) {
        const opcode = pending[0]! & 0x0f
        let length = pending[1]! & 0x7f
        let offset = 2
        if (length === 126) {
          if (pending.length < 4) return
          length = pending.readUInt16BE(2)
          offset = 4
        }
        if (pending.length < offset + 4 + length) return
        const mask = pending.subarray(offset, offset + 4)
        const payload = Buffer.from(pending.subarray(offset + 4, offset + 4 + length).map((byte, index) => byte ^ mask[index % 4]!))
        pending = pending.subarray(offset + 4 + length)
        if (opcode === 0x8) {
          socket.end(Buffer.from([0x88, 0x00]))
          return
        }
        if (opcode !== 0x1) continue
        const message = JSON.parse(payload.toString('utf8')) as Message
        seen.messages.push(message)
        const reply = Buffer.from(JSON.stringify({ id: message.id, ...answer(message) }))
        const header = reply.length < 126
          ? Buffer.from([0x81, reply.length])
          : Buffer.from([0x81, 126, reply.length >> 8, reply.length & 0xff])
        socket.write(Buffer.concat([header, reply]))
      }
    })
    socket.on('error', () => {})
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as AddressInfo).port
  return { port, seen, targets }
}

async function opened(devtools: Awaited<ReturnType<typeof fakeDevTools>>, url?: string): Promise<Page> {
  const page = await openPage(devtools.port, url)
  pages.push(page)
  return page
}

const sent = (messages: Message[]) => messages.map(({ method, params }) => ({ method, params }))

describe('openPage', () => {
  it('opens a tab with PUT /json/new and talks to its WebSocket', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools, 'data:text/html,<p>x</p>')
    expect(page.id).toBe('T1')
    expect(devtools.seen.requests[0]).toBe(`PUT /json/new?${encodeURIComponent('data:text/html,<p>x</p>')}`)
    expect(devtools.targets[0]!.url).toBe('data:text/html,<p>x</p>')
    expect(await page.send('Page.enable')).toEqual({})
    expect(sent(devtools.seen.messages)).toEqual([{ method: 'Page.enable', params: {} }])
  })

  it('mouse sends moved, pressed and released with the left button', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.mouse(120.5, 48)
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 120.5, y: 48 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 120.5, y: 48, button: 'left', buttons: 1, clickCount: 1 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', x: 120.5, y: 48, button: 'left', buttons: 0, clickCount: 1 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 2, y: 2 } },
    ])
  })

  it('hover sends one mouseMoved and nothing else', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.hover(120.5, 48)
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 120.5, y: 48 } },
    ])
  })

  it('wheel moves the pointer to the point and sends one mouseWheel there, leaving the pointer on it; rest moves it to rest', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.wheel(32, 300.5, 400)
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 32, y: 300.5 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x: 32, y: 300.5, deltaX: 0, deltaY: 400 } },
    ])
    await page.rest()
    expect(sent(devtools.seen.messages).slice(2)).toEqual([
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 2, y: 2 } },
    ])
  })

  it('vision sends the deficiency to emulate', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.vision('deuteranopia')
    await page.vision('none')
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Emulation.setEmulatedVisionDeficiency', params: { type: 'deuteranopia' } },
      { method: 'Emulation.setEmulatedVisionDeficiency', params: { type: 'none' } },
    ])
  })

  it('scheme sends prefers-color-scheme and forced-colors none', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.scheme('dark')
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Emulation.setEmulatedMedia', params: { features: [
        { name: 'prefers-color-scheme', value: 'dark' }, { name: 'forced-colors', value: 'none' }] } },
    ])
  })

  it('scheme with forced sends forced-colors active', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.scheme('light', { forced: true })
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Emulation.setEmulatedMedia', params: { features: [
        { name: 'prefers-color-scheme', value: 'light' }, { name: 'forced-colors', value: 'active' }] } },
    ])
  })

  it('key sends keyDown with text for a letter and rawKeyDown with Meta', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.key({ key: 'k' })
    await page.key({ key: 'k', meta: true })
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 0, text: 'k' } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 0 } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 4 } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 4 } },
    ])
  })

  it('key sends Enter with a carriage return, Escape raw, and a digit by its code', async () => {
    const devtools = await fakeDevTools()
    const page = await opened(devtools)
    await page.key('Enter')
    await page.key({ key: 'Escape', shift: true })
    await page.type('7 ')
    const downs = sent(devtools.seen.messages).filter((m) => m.params?.type !== 'keyUp')
    expect(downs).toEqual([
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0, text: '\r' } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, modifiers: 8 } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: '7', code: 'Digit7', windowsVirtualKeyCode: 55, modifiers: 0, text: '7' } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers: 0, text: ' ' } },
    ])
  })

  it('evaluate sends a page function with its arguments and returns the value', async () => {
    const devtools = await fakeDevTools(() => ({ result: { result: { type: 'number', value: 3 } } }))
    const page = await opened(devtools)
    const value = await page.evaluate((win: Window, a: number, b: string) => a + b.length, 1, 'xy')
    expect(value).toBe(3)
    const [message] = devtools.seen.messages
    expect(message!.method).toBe('Runtime.evaluate')
    expect(message!.params).toMatchObject({ returnByValue: true, awaitPromise: true })
    expect(String(message!.params!.expression)).toMatch(/^\(.*\)\(window, 1, "xy"\)$/s)
  })

  it('evaluate throws on exceptionDetails', async () => {
    const devtools = await fakeDevTools(() => ({
      result: { result: { type: 'object' }, exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: look-proof recorder is not installed' } } },
    }))
    const page = await opened(devtools)
    await expect(page.evaluate('window.__lookProof.polls')).rejects.toThrow('Error: look-proof recorder is not installed')
  })

  it('send throws the protocol error', async () => {
    const devtools = await fakeDevTools(() => ({ error: { code: -32601, message: "'Page.nothing' wasn't found" } }))
    const page = await opened(devtools)
    await expect(page.send('Page.nothing')).rejects.toThrow("Page.nothing: 'Page.nothing' wasn't found")
  })

  it('size and picture send their emulation and screenshot calls', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const devtools = await fakeDevTools((m) => ({ result: m.method === 'Page.captureScreenshot' ? { data: png.toString('base64') } : {} }))
    const page = await opened(devtools)
    const file = join(scratchDir('look-proof-cdp-'), 'home.png')
    await page.size(1000, 700)
    await page.picture(file)
    expect(sent(devtools.seen.messages)).toEqual([
      { method: 'Emulation.setDeviceMetricsOverride', params: { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false } },
      { method: 'Page.captureScreenshot', params: { format: 'png' } },
    ])
    expect(readFileSync(file)).toEqual(png)
  })

  it('close closes its own target', async () => {
    const devtools = await fakeDevTools()
    const page = await openPage(devtools.port)
    await page.close()
    expect(devtools.seen.closed).toEqual(['T1'])
  })
})

describe('closeStartTabs', () => {
  it('closeStartTabs closes every other page', async () => {
    const devtools = await fakeDevTools()
    const keep = await opened(devtools)
    await opened(devtools)
    await opened(devtools)
    devtools.targets.push({ id: 'W1', type: 'service_worker', url: 'http://127.0.0.1:4401/sw.js', webSocketDebuggerUrl: 'ws://x/sw' })
    await closeStartTabs(devtools.port, keep.id)
    expect(devtools.seen.closed).toEqual(['T2', 'T3'])
  })
})
