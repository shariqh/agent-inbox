// scripts/look-proof/cdp.mjs: the proof tool's DevTools client. It opens or attaches to one tab over
// Chrome's HTTP endpoints (`PUT /json/new?<url>`, `/json/list`, `/json/close/<id>`) and talks to it over
// Node's own WebSocket: commands and events, page functions, real mouse, wheel and key input, pictures and the
// window size. The parameters follow the running browser's own /json/protocol (Chrome 159, protocol 1.3):
// modifiers are a bit field, Alt 1, Ctrl 2, Meta 4, Shift 8. It imports nothing from src/.
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const COMMAND_LIMIT_MS = 30_000
const PRESS_HOLD_MS = 60
// where the pointer rests after a press, so no hover stays on the pressed control
const REST = Object.freeze({ x: 2, y: 2 })

// named keys: the DOM key, its code, the Windows virtual key code and, for the two that type, their text
const NAMED = Object.freeze({
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
})

/** One key as the protocol wants it; a single character other than a letter or digit types with no code. */
function keyOf(name) {
  if (Object.hasOwn(NAMED, name)) return NAMED[name]
  if (/^[a-z]$/i.test(name)) return { key: name, code: `Key${name.toUpperCase()}`, vk: name.toUpperCase().charCodeAt(0), text: name }
  if (/^[0-9]$/.test(name)) return { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), text: name }
  if ([...name].length === 1) return { key: name, text: name }
  throw new Error(`unknown key ${JSON.stringify(name)}`)
}

const httpBase = (devtoolsPort) => `http://127.0.0.1:${devtoolsPort}`

async function answered(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(COMMAND_LIMIT_MS) })
  if (!response.ok) throw new Error(`${init?.method ?? 'GET'} ${url} answered ${response.status}: ${await response.text()}`)
  return response
}

/** A new tab at `url`, connected. */
export async function openPage(devtoolsPort, url = 'about:blank') {
  const response = await answered(`${httpBase(devtoolsPort)}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  return attachPage(await response.json())
}

/** Closes every `page` target but `keepId`, so the tool's own tab is the only one and in front. */
export async function closeStartTabs(devtoolsPort, keepId) {
  const list = await (await answered(`${httpBase(devtoolsPort)}/json/list`)).json()
  for (const target of Array.isArray(list) ? list : []) {
    if (target?.type !== 'page' || target.id === keepId || typeof target.id !== 'string') continue
    await answered(`${httpBase(devtoolsPort)}/json/close/${encodeURIComponent(target.id)}`)
  }
}

/** Connects to a tab that exists; `close()` closes the tab, `detach()` only the connection. */
export async function attachPage(target) {
  const { id, webSocketDebuggerUrl } = target ?? {}
  if (typeof id !== 'string' || typeof webSocketDebuggerUrl !== 'string') throw new Error('a page needs an id and a webSocketDebuggerUrl')
  const socketUrl = new URL(webSocketDebuggerUrl)
  const base = `http://${socketUrl.host}`
  const socket = new WebSocket(webSocketDebuggerUrl)
  await new Promise((done, fail) => {
    socket.addEventListener('open', done, { once: true })
    socket.addEventListener('error', () => fail(new Error(`could not connect to ${webSocketDebuggerUrl}`)), { once: true })
  })

  let nextId = 1
  const waiting = new Map()
  const listeners = new Map()
  let gone = null
  socket.addEventListener('message', (event) => {
    let message
    try {
      message = JSON.parse(String(event.data))
    } catch {
      return
    }
    if (typeof message.id === 'number') {
      const call = waiting.get(message.id)
      if (!call) return
      waiting.delete(message.id)
      clearTimeout(call.timer)
      if (message.error) call.fail(new Error(`${call.method}: ${message.error.message ?? JSON.stringify(message.error)}`))
      else call.done(message.result ?? {})
    } else if (typeof message.method === 'string') {
      for (const cb of listeners.get(message.method) ?? []) cb(message.params ?? {})
    }
  })
  socket.addEventListener('close', () => {
    gone = new Error(`the connection to page ${id} closed`)
    for (const call of waiting.values()) {
      clearTimeout(call.timer)
      call.fail(gone)
    }
    waiting.clear()
  })

  function send(method, params = {}) {
    if (gone) return Promise.reject(gone)
    const callId = nextId++
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        waiting.delete(callId)
        fail(new Error(`${method}: no answer within ${COMMAND_LIMIT_MS / 1000} s`))
      }, COMMAND_LIMIT_MS)
      waiting.set(callId, { method, done, fail, timer })
      socket.send(JSON.stringify({ id: callId, method, params }))
    })
  }

  async function evaluate(fnOrExpr, ...args) {
    const expression = typeof fnOrExpr === 'function'
      ? `(${fnOrExpr.toString()})(${['window', ...args.map((a) => (a === undefined ? 'undefined' : JSON.stringify(a)))].join(', ')})`
      : fnOrExpr
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (reply.exceptionDetails) {
      const d = reply.exceptionDetails
      throw new Error(`the page threw: ${d.exception?.description ?? d.text ?? JSON.stringify(d)}`)
    }
    return reply.result?.value
  }

  async function mouse(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await delay(PRESS_HOLD_MS)
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...REST })
  }

  // one real pointer move and nothing else: no press, and no move back to REST, so a hover stays until the next press
  async function hover(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  }

  // the pointer moved onto (x, y), then one real wheel there, `dy` CSS px down when positive; the pointer stays on what
  // it wheels, as a person's does, until `rest` (or the next press) puts it back at REST
  async function wheel(x, y, dy) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy })
  }

  // the pointer back at REST, so no hover stays
  async function rest() {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...REST })
  }

  async function key(spec) {
    const { key: name, alt = false, ctrl = false, meta = false, shift = false } = typeof spec === 'string' ? { key: spec } : spec
    const k = keyOf(name)
    const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0)
    const fields = { key: k.key }
    if (k.code !== undefined) fields.code = k.code
    if (k.vk !== undefined) fields.windowsVirtualKeyCode = k.vk
    fields.modifiers = modifiers
    const types = k.text !== undefined && !meta && !ctrl
    await send('Input.dispatchKeyEvent', types ? { type: 'keyDown', ...fields, text: k.text } : { type: 'rawKeyDown', ...fields })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...fields })
  }

  let closed = false
  const page = {
    id,
    send,
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(cb)
      return () => listeners.get(event)?.delete(cb)
    },
    evaluate,
    mouse,
    hover,
    wheel,
    rest,
    key,
    async type(text) {
      for (const ch of text) await key(ch)
    },
    async picture(file) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(file, Buffer.from(data, 'base64'))
    },
    async vision(type) {
      await send('Emulation.setEmulatedVisionDeficiency', { type })
    },
    async scheme(theme, { forced = false } = {}) {
      await send('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: theme },
        { name: 'forced-colors', value: forced ? 'active' : 'none' },
      ] })
    },
    async size(width, height) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    },
    detach() {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close()
    },
    async close() {
      if (closed) return
      closed = true
      page.detach()
      await answered(`${base}/json/close/${encodeURIComponent(id)}`)
    },
  }
  return page
}
