// @vitest-environment jsdom
// test/look-proof-probes.test.ts: the page functions the proof tool sends into the page
// (scripts/look-proof/measure.mjs). The driver sends `(${fn})(window, ...args)`, so each one is run
// here as source text: a function that reached for an outer name would throw. jsdom has no layout and
// no elementFromPoint, so the collect* functions are proven live by the tool's own run, not here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aimPress, installRecorder, markPress, pressResult } from '../scripts/look-proof/measure.mjs'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fn = (...args: any[]) => any
const send = (fn: Fn) => (w: unknown, a?: unknown, b?: unknown) =>
  new Function('w', 'a', 'b', 'return (' + fn.toString() + ')(w, a, b)')(w, a, b)

const install = send(installRecorder)
const mark = send(markPress)
const aim = send(aimPress)
const result = send(pressResult)

type Recorder = { polls: number; press: unknown }
const recorder = () => (window as unknown as { __lookProof: Recorder }).__lookProof

function click(el: Element) {
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  document.body.innerHTML = '<button id="go" class="a b"><span id="in">Go</span></button><button id="other">Other</button>'
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('installRecorder', () => {
  it('starts with no polls and no press', () => {
    install(window)
    expect(recorder()).toEqual({ polls: 0, press: null })
  })

  it('counts /api/items and /api/all/items reads only', async () => {
    const stub = vi.fn(async (..._args: unknown[]) => ({ ok: true }))
    window.fetch = stub as unknown as typeof window.fetch
    install(window)
    await window.fetch('/api/items?x')
    await window.fetch('/api/all/items')
    await window.fetch('/api/boards/plans')
    await window.fetch('http://127.0.0.1:4401/api/items#frag')
    expect(recorder().polls).toBe(3)
    // every call still reached the real fetch, with its own arguments
    expect(stub).toHaveBeenCalledTimes(4)
    expect(stub.mock.calls[2]?.[0]).toBe('/api/boards/plans')
  })

  it('counts a Request and a URL object by their path', async () => {
    window.fetch = vi.fn(async () => ({ ok: true })) as unknown as typeof window.fetch
    install(window)
    await window.fetch(new URL('http://127.0.0.1:4401/api/all/items'))
    expect(recorder().polls).toBe(1)
  })

  it('counts two reads as 2 for the documented example', async () => {
    window.fetch = vi.fn(async () => ({ ok: true })) as unknown as typeof window.fetch
    install(window)
    await window.fetch('/api/items?x')
    await window.fetch('/api/all/items')
    await window.fetch('/api/boards/plans')
    expect(recorder().polls).toBe(2)
  })
})

describe('the press recorder', () => {
  beforeEach(() => install(window))

  it('reports a click on another element as not landed', () => {
    expect(mark(window, '#go')).toBe(true)
    click(document.getElementById('other') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: false, target: 'button#other' })
  })

  it('reports no click as not landed', () => {
    mark(window, '#go')
    expect(result(window)).toEqual({ clicks: 0, landed: false, target: null })
  })

  it('reports two clicks as not landed', () => {
    mark(window, '#go')
    click(document.getElementById('go') as Element)
    click(document.getElementById('go') as Element)
    const r = result(window)
    expect(r.clicks).toBe(2)
    expect(r.landed).toBe(false)
  })

  it('reports a click on a child of the marked element as landed', () => {
    mark(window, '#go')
    click(document.getElementById('in') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: true, target: 'span#in' })
  })

  it('names the tag, id and classes of the target', () => {
    mark(window, '#other')
    click(document.getElementById('go') as Element)
    expect(result(window).target).toBe('button#go.a.b')
  })

  it('records nothing while no press is armed', () => {
    click(document.getElementById('go') as Element)
    mark(window, '#go')
    expect(result(window).clicks).toBe(0)
  })

  it('markPress returns false for a missing selector and arms nothing', () => {
    expect(mark(window, '#nope')).toBe(false)
    expect(document.querySelector('[data-look-proof-press]')).toBeNull()
    expect(recorder().press).toBeNull()
  })

  it('marks only the first match and moves the mark on the next press', () => {
    document.body.insertAdjacentHTML('beforeend', '<button class="x">1</button><button class="x">2</button>')
    mark(window, '.x')
    expect(document.querySelectorAll('[data-look-proof-press]')).toHaveLength(1)
    expect(document.querySelector('[data-look-proof-press]')?.textContent).toBe('1')
    mark(window, '#go')
    expect(document.querySelectorAll('[data-look-proof-press]')).toHaveLength(1)
    expect(document.getElementById('go')?.hasAttribute('data-look-proof-press')).toBe(true)
  })

  it('clears the mark and disarms after pressResult', () => {
    mark(window, '#go')
    click(document.getElementById('go') as Element)
    result(window)
    expect(document.querySelector('[data-look-proof-press]')).toBeNull()
    expect(recorder().press).toBeNull()
    click(document.getElementById('go') as Element)
    expect(result(window).clicks).toBe(0)
  })
})

describe('aimPress', () => {
  it('returns null when nothing is marked', () => {
    install(window)
    expect(aim(window)).toBeNull()
  })

  it('returns null for an empty box', () => {
    install(window)
    mark(window, '#go')
    expect(aim(window)).toBeNull()
  })

  it('reports hit only when elementFromPoint is the element or inside it', () => {
    install(window)
    mark(window, '#go')
    const go = document.getElementById('go') as HTMLElement
    vi.spyOn(go, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 50, width: 40, height: 20, x: 100, y: 50, right: 140, bottom: 70, toJSON: () => ({}),
    } as DOMRect)
    const from = vi.fn()
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = from

    from.mockReturnValue(document.getElementById('in'))
    expect(aim(window)).toEqual({ x: 120, y: 60, hit: true })
    expect(from).toHaveBeenCalledWith(120, 60)

    from.mockReturnValue(go)
    expect(aim(window)?.hit).toBe(true)

    from.mockReturnValue(document.getElementById('other'))
    expect(aim(window)).toEqual({ x: 120, y: 60, hit: false })

    from.mockReturnValue(null)
    expect(aim(window)?.hit).toBe(false)
  })
})
