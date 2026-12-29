// @vitest-environment jsdom
// test/look-proof-probes.test.ts: the page functions the proof tool sends into the page
// (scripts/look-proof/measure.mjs). The driver sends `(${fn})(window, ...args)`, so each one is run
// here as source text: a function that reached for an outer name would throw. jsdom has no layout and
// no elementFromPoint, so the collect* functions are proven live by the tool's own run; here they are run
// on stand-in boxes only for what they skip.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  aimHover, armPress, boxesOf, clippedText, collectClips, collectColours, collectControls, collectMarks, collectTexts, drawnOf, installRecorder, isHovered,
  offMeaning, paletteOf, pressResult, takeWrites,
} from '../scripts/look-proof/measure.mjs'
import type { ClipSample, ColourSample } from '../scripts/look-proof/measure.mjs'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fn = (...args: any[]) => any
const send = (fn: Fn) => (w: unknown, a?: unknown, b?: unknown, c?: unknown) =>
  new Function('w', 'a', 'b', 'c', 'return (' + fn.toString() + ')(w, a, b, c)')(w, a, b, c)

// A canvas whose pixel is the last colour set (rgb or rgba; anything else, an empty string included, is clear),
// so a walk that reads backgrounds sees what jsdom computes. Other probe tests reuse it.
function parsingCanvas() {
  let fill = ''
  const ctx = {
    clearRect() {},
    fillRect() {},
    get fillStyle() { return fill },
    set fillStyle(v: string) { fill = v },
    getImageData: () => {
      const m = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/.exec(fill)
      if (!m) return { data: [0, 0, 0, 0] }
      return { data: [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 255 : Math.round(Number(m[4]) * 255)] }
    },
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
}

// jsdom computes no pseudo-element and says so on the console, so every test answers for them: none has content
// unless `pseudo` gives its style. `element` gives an element's own style (jsdom's, taken before any spy, by default).
const realStyle = window.getComputedStyle.bind(window)
function giveStyles(
  element: (el: Element) => CSSStyleDeclaration = realStyle,
  pseudo: (el: Element, which: string) => Record<string, string> | null = () => null,
) {
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, which?: string | null) =>
    (which ? (pseudo(el, which) ?? { content: 'none' }) : element(el)) as CSSStyleDeclaration)
}

const install = send(installRecorder)
const arm = send(armPress)
// the mark half of armPress: true when the selector matched and the press is armed
const mark = (w: unknown, selector: string) => arm(w, selector).marked as boolean
const aimHere = send(aimHover)
const hovered = send(isHovered)
const result = send(pressResult)
const take = send(takeWrites)
const texts = send(collectTexts)
const controls = send(collectControls)
const clips = send(collectClips)
const marks = send(collectMarks)
const colours = send(collectColours)
const boxes = send(boxesOf)

type Recorder = {
  polls: number
  press: { clicks: Array<{ trusted: boolean }> } | null
  writes: Array<{ method: string; path: string; at: number; keepalive: boolean }>
  inputs: Array<{ at: number; control: string }>
}
const recorder = () => (window as unknown as { __lookProof: Recorder }).__lookProof

function click(el: Element) {
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  document.body.innerHTML = '<button id="go" class="a b"><span id="in">Go</span></button><button id="other">Other</button>'
  giveStyles()
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('installRecorder', () => {
  it('starts with no polls, no press, no writes and no hold starts', () => {
    install(window)
    expect(recorder()).toEqual({ polls: 0, press: null, writes: [], inputs: [] })
  })

  it('records each write the page sends, by method and path, and passes every call through unchanged', async () => {
    const stub = vi.fn(async (..._args: unknown[]) => ({ ok: true }))
    window.fetch = stub as unknown as typeof window.fetch
    vi.spyOn(window.performance, 'now').mockReturnValue(1_000)
    install(window)
    const init = { method: 'post', keepalive: true, body: '{}' }
    await window.fetch('/api/items/k1/resolve?x', init as RequestInit)
    // a Request stands in as an object with url and method, as the recorder reads it
    const requestObject = { url: 'http://127.0.0.1:4401/api/boards/rows#r', method: 'PATCH', keepalive: false }
    const urlObject = new URL('http://127.0.0.1:4401/api/all/items')
    await window.fetch(requestObject as unknown as Request)
    await window.fetch('/api/items', { method: 'GET' })
    await window.fetch('/api/x', { method: 'HEAD', keepalive: true })
    await window.fetch(urlObject)
    expect(recorder().writes).toEqual([
      { method: 'POST', path: '/api/items/k1/resolve', at: 1_000, keepalive: true },
      { method: 'PATCH', path: '/api/boards/rows', at: 1_000, keepalive: false },
    ])
    expect(recorder().polls).toBe(2)
    expect(stub).toHaveBeenCalledTimes(5)
    // every call, not only the first: a Request reaches the real fetch as that same object (not its bare url),
    // and each later call keeps its own init
    expect(stub.mock.calls[0]).toEqual(['/api/items/k1/resolve?x', init])
    expect(stub.mock.calls[0]![1]).toBe(init)
    expect(stub.mock.calls[1]).toHaveLength(1)
    expect(stub.mock.calls[1]![0]).toBe(requestObject)
    expect(stub.mock.calls[2]).toEqual(['/api/items', { method: 'GET' }])
    expect(stub.mock.calls[3]).toEqual(['/api/x', { method: 'HEAD', keepalive: true }])
    expect(stub.mock.calls[4]).toHaveLength(1)
    expect(stub.mock.calls[4]![0]).toBe(urlObject)
  })

  it('takes no hold start from a click a script makes, even on a press control', () => {
    document.body.innerHTML = '<button id="pin" data-press-control="pin">Pin</button>'
    install(window)
    click(document.getElementById('pin') as Element)
    expect(recorder().inputs).toEqual([])
  })

  it('takeWrites hands over the writes and the hold starts, and starts both again', async () => {
    window.fetch = vi.fn(async () => ({ ok: true })) as unknown as typeof window.fetch
    vi.spyOn(window.performance, 'now').mockReturnValue(2_500)
    install(window)
    recorder().inputs.push({ at: 1_000, control: 'pin' })
    await window.fetch('/api/items/k1/pin', { method: 'POST' })
    expect(take(window)).toEqual({
      writes: [{ method: 'POST', path: '/api/items/k1/pin', at: 2_500, keepalive: false }],
      inputs: [{ at: 1_000, control: 'pin' }],
    })
    expect(take(window)).toEqual({ writes: [], inputs: [] })
  })

  it('takeWrites throws when the recorder is not installed', () => {
    delete (window as unknown as { __lookProof?: unknown }).__lookProof
    expect(() => take(window)).toThrow('look-proof recorder is not installed')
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
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'button#other' })
  })

  it('reports no click as not landed', () => {
    mark(window, '#go')
    expect(result(window)).toEqual({ clicks: 0, landed: false, trusted: false, target: null })
  })

  it('reports two clicks as not landed', () => {
    mark(window, '#go')
    click(document.getElementById('go') as Element)
    click(document.getElementById('go') as Element)
    const r = result(window)
    expect(r.clicks).toBe(2)
    expect(r.landed).toBe(false)
  })

  it('reports a click on a child of the marked element as landed, and not trusted from a script', () => {
    mark(window, '#go')
    click(document.getElementById('in') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'span#in' })
  })

  it('records whether each click was trusted: a dispatched one is not', () => {
    mark(window, '#go')
    click(document.getElementById('go') as Element)
    expect(recorder().press?.clicks.map((c) => c.trusted)).toEqual([false])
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

  it('armPress marks nothing for a missing selector and arms nothing', () => {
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

describe('a press on a label', () => {
  beforeEach(() => {
    document.body.innerHTML = '<label id="lab" for="box">Loam</label><input id="box" type="checkbox">'
      + '<label id="wrap"><span id="wt">Wrap</span> <input id="wc" type="radio"></label><button id="other">Other</button>'
    install(window)
  })

  it('counts the label and the click the browser sends its control as one landed press', () => {
    mark(window, '#lab')
    click(document.getElementById('lab') as Element)
    // the label's activation clicked its control, as Chrome does
    expect((document.getElementById('box') as HTMLInputElement).checked).toBe(true)
    expect(recorder().press?.clicks).toHaveLength(2)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'label#lab' })
  })

  it('counts a label that holds its control the same way', () => {
    mark(window, '#wrap')
    click(document.getElementById('wt') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'span#wt' })
  })

  it('marks the label alone, moves the mark to the next press, and clears it', () => {
    mark(window, '#lab')
    expect([...document.querySelectorAll('[data-look-proof-press]')].map((el) => el.id)).toEqual(['lab'])
    mark(window, '#other')
    expect([...document.querySelectorAll('[data-look-proof-press]')].map((el) => el.id)).toEqual(['other'])
    mark(window, '#lab')
    result(window)
    expect(document.querySelector('[data-look-proof-press]')).toBeNull()
  })

  it('does not take a click on the control alone for a press on its label', () => {
    mark(window, '#lab')
    click(document.getElementById('box') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'input#box' })
  })

  it('counts a marked label that stayed and the click the browser sends its control built again as one press', () => {
    mark(window, '#lab')
    // only the control is built again; the label stays, so its control is read at the click
    const box = document.createElement('input')
    box.id = 'box'
    box.type = 'checkbox'
    ;(document.getElementById('box') as Element).replaceWith(box)
    click(document.getElementById('lab') as Element)
    expect(box.checked).toBe(true)
    expect(recorder().press?.clicks).toHaveLength(2)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'label#lab' })
  })

  it('does the same for a label that holds its control, built again inside it', () => {
    mark(window, '#wrap')
    const radio = document.createElement('input')
    radio.id = 'wc'
    radio.type = 'radio'
    ;(document.getElementById('wc') as Element).replaceWith(radio)
    click(document.getElementById('wt') as Element)
    expect(radio.checked).toBe(true)
    expect(recorder().press?.clicks).toHaveLength(2)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'span#wt' })
  })

  it('still reports a second press on the label as two clicks', () => {
    mark(window, '#lab')
    click(document.getElementById('lab') as Element)
    click(document.getElementById('lab') as Element)
    const r = result(window)
    expect(r.clicks).toBe(2)
    expect(r.landed).toBe(false)
  })
})

// The page can build a control again between the mark and the click (Home rebuilds its rows when a clock text
// changes): a marked node that has left the document is stood for by the selector's first match at click time.
describe('a press on a control the page built again', () => {
  beforeEach(() => {
    document.body.innerHTML = '<button class="x" id="one">1</button><button class="x" id="two">2</button>'
      + '<button class="x" id="three">3</button><button id="other">Other</button>'
    install(window)
  })

  /** Replaces `id` with a fresh button of the same text; `attrs` are the fresh one's id and class. */
  function rebuild(id: string, attrs: { id: string; className: string }) {
    const old = document.getElementById(id) as Element
    const fresh = document.createElement('button')
    fresh.id = attrs.id
    fresh.className = attrs.className
    fresh.innerHTML = `<span id="${attrs.id}-in">${old.textContent}</span>`
    old.replaceWith(fresh)
    return fresh
  }

  it('takes a click on the fresh node that matches the selector as landed, and says it was rebuilt', () => {
    mark(window, '#one')
    const fresh = rebuild('one', { id: 'one', className: 'x' })
    click(fresh)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'button#one.x', rebuilt: true })
  })

  it('takes a click inside the fresh node as landed too', () => {
    mark(window, '#one')
    rebuild('one', { id: 'one', className: 'x' })
    click(document.getElementById('one-in') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'span#one-in', rebuilt: true })
  })

  it('does not land on a fresh node that no longer matches the selector', () => {
    mark(window, '#one')
    const fresh = rebuild('one', { id: 'won', className: 'x' })
    click(fresh)
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'button#won.x' })
  })

  it('does not land on another match while the marked node is still in the document, even one now first', () => {
    mark(window, '.x')
    // a copy carries the mark's attribute; only the marked node itself counts while it is in the document
    const copy = (document.getElementById('one') as Element).cloneNode(true) as Element
    copy.id = 'copy'
    document.body.prepend(copy)
    click(copy)
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'button#copy.x' })
    mark(window, '.x')
    click(document.getElementById('two') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'button#two.x' })
  })

  it('does not land on a fresh first match while the marked node, moved elsewhere, is still in the document', () => {
    mark(window, '.x')
    const one = document.getElementById('one') as Element
    document.body.append(one)
    const fresh = document.createElement('button')
    fresh.id = 'fresh'
    fresh.className = 'x'
    document.body.prepend(fresh)
    expect(document.querySelector('.x')).toBe(fresh)
    expect(one.isConnected).toBe(true)
    click(fresh)
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'button#fresh.x' })
  })

  it('takes a click on the marked node removed and put back before the click as landed, not rebuilt', () => {
    mark(window, '#two')
    const two = document.getElementById('two') as Element
    const next = two.nextSibling
    two.remove()
    document.body.insertBefore(two, next)
    click(two)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'button#two.x' })
  })

  it('stands for the marked node with the first match only', () => {
    mark(window, '.x')
    ;(document.getElementById('one') as Element).remove()
    // #two is now the first match; a click on #three is not on it
    click(document.getElementById('three') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'button#three.x' })
  })

  it('does not land when the marked node left and nothing matches the selector', () => {
    mark(window, '#one')
    ;(document.getElementById('one') as Element).remove()
    click(document.getElementById('other') as Element)
    expect(result(window)).toEqual({ clicks: 1, landed: false, trusted: false, target: 'button#other' })
  })

  it('records an untrusted click on the fresh node as it records one on a marked node', () => {
    mark(window, '#two')
    click(document.getElementById('two') as Element)
    const marked = result(window)
    mark(window, '#two')
    click(rebuild('two', { id: 'two', className: 'x' }))
    expect(result(window)).toEqual({ ...marked, rebuilt: true })
    expect(marked).toEqual({ clicks: 1, landed: true, trusted: false, target: 'button#two.x' })
  })

  it('still fails two clicks on the fresh node', () => {
    mark(window, '#one')
    const fresh = rebuild('one', { id: 'one', className: 'x' })
    click(fresh)
    click(fresh)
    const r = result(window)
    expect(r.clicks).toBe(2)
    expect(r.landed).toBe(false)
    expect(r.rebuilt).toBeUndefined()
  })

  it('counts a rebuilt label and the click the browser sends its control as one press', () => {
    document.body.innerHTML = '<label id="lab" for="box">Loam</label><input id="box" type="checkbox">'
    mark(window, '#lab')
    // both the label and its control are built again; the fresh control carries no mark
    const box = document.createElement('input')
    box.id = 'box'
    box.type = 'checkbox'
    ;(document.getElementById('box') as Element).replaceWith(box)
    const lab = document.createElement('label')
    lab.id = 'lab'
    lab.htmlFor = 'box'
    lab.textContent = 'Loam'
    ;(document.getElementById('lab') as Element).replaceWith(lab)
    click(lab)
    expect(box.checked).toBe(true)
    expect(recorder().press?.clicks).toHaveLength(2)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'label#lab', rebuilt: true })
  })
})

// One page function marks the first match, arms the recorder and aims at it, so no page script runs between the
// mark and the aim; the only window left is from the aim to the click, which the rule for a control built again covers.
describe('armPress', () => {
  const BOX = { left: 100, top: 50, width: 40, height: 20, x: 100, y: 50, right: 140, bottom: 70, toJSON: () => ({}) } as DOMRect

  it('says nothing matches and arms nothing for a missing selector', () => {
    install(window)
    expect(arm(window, '#nope')).toEqual({ marked: false })
    expect(document.querySelector('[data-look-proof-press]')).toBeNull()
    expect(recorder().press).toBeNull()
  })

  it('marks and arms, with no aim, for an empty box', () => {
    install(window)
    expect(arm(window, '#go')).toEqual({ marked: true, aim: null })
    expect(document.getElementById('go')?.hasAttribute('data-look-proof-press')).toBe(true)
    expect(recorder().press).not.toBeNull()
  })

  it('reports hit only when elementFromPoint is the element or inside it', () => {
    install(window)
    const go = document.getElementById('go') as HTMLElement
    vi.spyOn(go, 'getBoundingClientRect').mockReturnValue(BOX)
    const from = vi.fn()
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = from

    from.mockReturnValue(document.getElementById('in'))
    expect(arm(window, '#go')).toEqual({ marked: true, aim: { x: 120, y: 60, hit: true } })
    expect(from).toHaveBeenCalledWith(120, 60)

    from.mockReturnValue(go)
    expect(arm(window, '#go').aim?.hit).toBe(true)

    // a covered centre
    from.mockReturnValue(document.getElementById('other'))
    expect(arm(window, '#go')).toEqual({ marked: true, aim: { x: 120, y: 60, hit: false } })

    from.mockReturnValue(null)
    expect(arm(window, '#go').aim?.hit).toBe(false)
  })

  it('aims at the node that was there, so a control built again after it and then clicked lands, rebuilt', () => {
    install(window)
    const go = document.getElementById('go') as HTMLElement
    vi.spyOn(go, 'getBoundingClientRect').mockReturnValue(BOX)
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = vi.fn(() => document.getElementById('in'))
    expect(arm(window, '#go')).toEqual({ marked: true, aim: { x: 120, y: 60, hit: true } })
    const fresh = document.createElement('button')
    fresh.id = 'go'
    fresh.textContent = 'Go'
    go.replaceWith(fresh)
    click(fresh)
    expect(result(window)).toEqual({ clicks: 1, landed: true, trusted: false, target: 'button#go', rebuilt: true })
  })
})

describe('aimHover and isHovered', () => {
  const BOX = { left: 10, top: 10, width: 40, height: 20, x: 10, y: 10, right: 50, bottom: 30, toJSON: () => ({}) } as DOMRect

  it('aimHover returns the centre and hit for the element', () => {
    const go = document.getElementById('go') as HTMLElement
    vi.spyOn(go, 'getBoundingClientRect').mockReturnValue(BOX)
    const from = vi.fn()
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = from
    from.mockReturnValue(document.getElementById('in'))
    expect(aimHere(window, '#go')).toEqual({ x: 30, y: 20, hit: true })
    expect(from).toHaveBeenCalledWith(30, 20)
    from.mockReturnValue(document.getElementById('other'))
    expect(aimHere(window, '#go')).toEqual({ x: 30, y: 20, hit: false })
  })

  it('aimHover returns null for a missing selector', () => {
    expect(aimHere(window, '#nothing')).toBeNull()
  })

  it('aimHover returns null for an empty box', () => {
    expect(aimHere(window, '#go')).toBeNull()
  })

  it('isHovered is false for a missing selector', () => {
    expect(hovered(window, '#nothing')).toBe(false)
  })

  it('isHovered asks the first match whether it matches :hover', () => {
    const go = document.getElementById('go') as HTMLElement
    const matches = vi.spyOn(go, 'matches').mockReturnValue(true)
    expect(hovered(window, '#go')).toBe(true)
    expect(matches).toHaveBeenCalledWith(':hover')
  })
})

describe('what is not rendered', () => {
  // Chrome lays out the content of a closed <details> and gives it a box, but does not render it, and its
  // checkVisibility() is false (checked in headless Chrome 159, scripts/look-proof/README.md). jsdom has no
  // layout and no checkVisibility, so a box, a canvas and, where a test says so, checkVisibility stand in.
  const BOX = { left: 10, top: 10, width: 50, height: 20, x: 10, y: 10, right: 60, bottom: 30, toJSON: () => ({}) } as DOMRect
  const proto = Element.prototype as unknown as { checkVisibility?: () => boolean }
  // Chrome's answer for this page: false inside a closed details, apart from its summary
  const chromeLike = function (this: Element) {
    return this.closest('details:not([open]) > :not(summary)') === null
  }
  const clipped = (id: string) => {
    const el = document.getElementById(id) as HTMLElement
    Object.defineProperty(el, 'scrollHeight', { value: 40 })
    Object.defineProperty(el, 'clientHeight', { value: 20 })
    Object.defineProperty(el, 'clientWidth', { value: 50 })
  }

  beforeEach(() => {
    document.body.innerHTML = '<main id="m"><p id="seen">Seen</p><button id="shown">Shown</button><div id="vc">Clipped</div>'
      + '<details id="d"><summary id="s">Details</summary><p id="hid">Hidden</p><button id="hb">Decline</button>'
      + '<div id="hc">Clipped inside</div></details></main>'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX)
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([BOX] as unknown as DOMRectList)
    let fill = ''
    const ctx = {
      clearRect() {},
      fillRect() {},
      get fillStyle() { return fill },
      set fillStyle(v: string) { fill = v },
      getImageData: () => ({ data: [0, 0, 0, 255] }),
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    clipped('vc')
    clipped('hc')
  })
  afterEach(() => {
    delete proto.checkVisibility
  })

  const measured = () => ({
    texts: (texts(window, 'main', []) as Array<{ text: string }>).map((t) => t.text).sort(),
    controls: (controls(window, 'main', []) as Array<{ path: string }>).map((c) => c.path.split(' > ').pop()).sort(),
    clips: (clips(window, 'main', []) as Array<{ path: string }>).map((c) => c.path.split(' > ').pop()).sort(),
    marks: (marks(window, ['#shown', '#hb']) as Array<{ path: string }>).map((m) => m.path.split(' > ').pop()).sort(),
    boxes: Object.entries(boxes(window, ['#shown', '#hb']) as Record<string, unknown>).filter(([, b]) => b !== null).map(([s]) => s),
  })

  it('measures nothing inside a closed details, though it has a box', () => {
    proto.checkVisibility = chromeLike
    expect(measured()).toEqual({
      texts: ['Clipped', 'Details', 'Seen', 'Shown'],
      controls: ['button#shown'],
      clips: ['div#vc'],
      marks: ['button#shown'],
      boxes: ['#shown'],
    })
  })

  it('measures it once the details is open', () => {
    proto.checkVisibility = chromeLike
    ;(document.getElementById('d') as HTMLDetailsElement).open = true
    expect(measured()).toEqual({
      texts: ['Clipped', 'Clipped inside', 'Decline', 'Details', 'Hidden', 'Seen', 'Shown'],
      controls: ['button#hb', 'button#shown'],
      clips: ['div#hc', 'div#vc'],
      marks: ['button#hb', 'button#shown'],
      boxes: ['#shown', '#hb'],
    })
  })

  it('takes every element with a box as rendered where checkVisibility is missing, as in jsdom', () => {
    expect(proto.checkVisibility).toBeUndefined()
    expect(measured().texts).toEqual(['Clipped', 'Clipped inside', 'Decline', 'Details', 'Hidden', 'Seen', 'Shown'])
  })
})

describe('what is clipped away entirely', () => {
  // The screen-reader-only pattern (.visually-hidden in public/style.css) paints nothing: a clip-path inset() of 50%
  // or more on every side, or the legacy clip rect(0, 0, 0, 0) on an absolute or fixed box, on the element or an
  // ancestor. jsdom computes both from a style attribute in the forms Chrome writes (`inset(50%)`,
  // `rect(0px, 0px, 0px, 0px)`); a box, a canvas and scroll sizes stand in for layout.
  const BOX = { left: 10, top: 10, width: 50, height: 20, x: 10, y: 10, right: 60, bottom: 30, toJSON: () => ({}) } as DOMRect
  const PAINT = 'background: rgb(1, 2, 3); color: rgb(250, 250, 250)'
  const AWAY: Record<string, string> = {
    vh: 'position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); clip-path: inset(50%); white-space: nowrap',
    inset: 'clip-path: inset(50%)',
    insetMore: 'clip-path: inset(60% 50%)',
    round: 'clip-path: inset(50% round 4px)',
    rect: 'position: absolute; clip: rect(0, 0, 0, 0)',
    fixed: 'position: fixed; clip: rect(0, 0, 0, 0)',
  }
  // still painted: a smaller inset, an inset short of 50% on one side, the legacy clip on a box it does not apply
  // to or with an area left, and no clip at all
  const SHOWN: Record<string, string> = {
    ten: 'clip-path: inset(10%)',
    side: 'clip-path: inset(50% 50% 50% 40%)',
    static: 'clip: rect(0, 0, 0, 0)',
    some: 'position: absolute; clip: rect(0, 10px, 10px, 0)',
    none: 'clip-path: none',
    // a pixel inset is not taken as clipped away, whatever its size: the rule reads percentages only
    px: 'clip-path: inset(50px)',
  }
  const ids = [...Object.keys(AWAY), 'wrap', 'child', 'legacy', 'kid', ...Object.keys(SHOWN)]
  const MEASURED = Object.keys(SHOWN).sort()
  const idsIn = (paths: string[]) => [...new Set(paths.map((p) => /#(\w+)(?:::\w+)?$/.exec(p)?.[1]).filter((id): id is string => !!id && ids.includes(id)))].sort()

  beforeEach(() => {
    const button = (id: string, style: string) => `<button id="${id}" style="${style}; ${PAINT}">Text ${id}</button>`
    document.body.innerHTML = '<main>'
      + Object.entries(AWAY).map(([id, style]) => button(id, style)).join('')
      + `<div id="wrap" style="${AWAY.vh}; ${PAINT}">Wrap ${button('child', '')}</div>`
      // an ancestor hidden by the legacy clip alone hides its child too
      + `<div id="legacy" style="${AWAY.rect}; ${PAINT}">Legacy ${button('kid', '')}</div>`
      + Object.entries(SHOWN).map(([id, style]) => button(id, style)).join('')
      + '</main>'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX)
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([BOX] as unknown as DOMRectList)
    parsingCanvas()
    for (const id of ids) {
      const el = document.getElementById(id) as HTMLElement
      Object.defineProperty(el, 'scrollHeight', { value: 40 })
      Object.defineProperty(el, 'clientHeight', { value: 20 })
      Object.defineProperty(el, 'clientWidth', { value: 50 })
    }
  })

  it('jsdom computes the forms the rule reads', () => {
    const style = (id: string) => window.getComputedStyle(document.getElementById(id) as Element)
    expect([style('vh').clipPath, style('vh').clip, style('vh').position]).toEqual(['inset(50%)', 'rect(0px, 0px, 0px, 0px)', 'absolute'])
    expect(style('child').clipPath).toBe('none')
    expect([style('round').clipPath, style('px').clipPath]).toEqual(['inset(50% round 4px)', 'inset(50px)'])
    expect([style('legacy').clipPath, style('legacy').clip, style('legacy').position, style('kid').clip])
      .toEqual(['none', 'rect(0px, 0px, 0px, 0px)', 'absolute', 'auto'])
  })

  it('every page function has the same clippedAway, as each is sent into the page on its own', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'scripts', 'look-proof', 'measure.mjs'), 'utf8')
    const copies = source.match(/^ {2}const away = new Map\(\)\n {2}const clippedAway = \(el\) => \{\n[\s\S]*?\n {2}\}\n/gm) ?? []
    // one copy beside each rendered(), which is what calls it
    expect(copies).toHaveLength((source.match(/^ {2}const rendered = /gm) ?? []).length)
    expect(copies.length).toBeGreaterThanOrEqual(6)
    // and no copy at another indent or in another form escapes the count
    expect(copies).toHaveLength((source.match(/const clippedAway = /g) ?? []).length)
    expect(new Set(copies).size).toBe(1)
  })

  it('collectTexts measures no text clipped away, nor text inside it', () => {
    expect(idsIn((texts(window, 'main', []) as Array<{ path: string }>).map((t) => t.path))).toEqual(MEASURED)
  })

  it('collectControls takes no control clipped away, nor one inside it', () => {
    expect(idsIn((controls(window, 'main', []) as Array<{ path: string }>).map((c) => c.path))).toEqual(MEASURED)
  })

  it('collectClips reports nothing clipped away as clipped, nor anything inside it', () => {
    expect(idsIn((clips(window, 'main', []) as Array<{ path: string }>).map((c) => c.path))).toEqual(MEASURED)
  })

  it('collectMarks reads no mark clipped away, nor one inside it', () => {
    expect(idsIn((marks(window, ids.map((id) => `#${id}`)) as Array<{ path: string }>).map((m) => m.path))).toEqual(MEASURED)
  })

  it('collectColours reads no colour clipped away, nor one inside it', () => {
    expect(idsIn((colours(window, 'main', [], []) as ColourSample[]).map((s) => s.path))).toEqual(MEASURED)
  })

  it('boxesOf gives no box for what is clipped away, nor for what is inside it', () => {
    const found = boxes(window, ids.map((id) => `#${id}`)) as Record<string, unknown>
    expect(Object.entries(found).filter(([, b]) => b !== null).map(([s]) => s.slice(1)).sort()).toEqual(MEASURED)
  })
})

describe('collectClips: how far content passes the edge', () => {
  // jsdom has no layout: a rect per element id, a rect per text by its parent's id, and the sizes of #box stand in.
  // jsdom 29.1.1 has no Range.getClientRects and no checkVisibility, so the describe assigns both and deletes them.
  type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number; x: number; y: number }
  const at = (right: number, bottom = 16, left = 0, top = 0): Rect =>
    ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top })
  const EMPTY = at(0, 0)
  let boxRects: Record<string, Rect> = {}
  let textRects: Record<string, Rect> = {}
  const range = window.Range.prototype as unknown as { getClientRects?: () => Rect[] }
  const element = Element.prototype as unknown as { checkVisibility?: () => boolean }
  const define = (id: string, sizes: Record<string, number>) => {
    const el = document.getElementById(id) as HTMLElement
    for (const [name, value] of Object.entries(sizes)) Object.defineProperty(el, name, { value, configurable: true })
  }
  const spill = (id: string) => {
    const sample = (clips(window, 'main', []) as Array<{ path: string; spillX?: number | null; spillY?: number | null }>)
      .find((c) => c.path.endsWith('#' + id))
    return { spillX: sample?.spillX, spillY: sample?.spillY }
  }
  const by = (id: string) => {
    const sample = (clips(window, 'main', []) as Array<{ path: string; spillByX?: string | null; spillByY?: string | null }>)
      .find((c) => c.path.endsWith('#' + id))
    return { spillByX: sample?.spillByX, spillByY: sample?.spillByY }
  }

  beforeEach(() => {
    document.body.innerHTML = `<main><div id="box">Beds<span id="handle" style="position: absolute"></span><div id="kid">Loam</div>
  <span id="badge" style="position: absolute">12</span><span id="gone" style="display: none">Gone</span>
  <span id="toast" style="position: fixed">Saved</span>
  <div id="cut" style="overflow-x: hidden; overflow-y: hidden"><span id="long">A long note</span></div>
  <svg id="pic"></svg><span id="sr" class="vh" style="position: absolute; clip-path: inset(50%)">for screen readers</span>
  <span id="wrap" style="display: contents"><span id="inner">Rows</span></span>
  <div id="icon"><span id="iconsr" style="position: absolute; clip-path: inset(50%)">Close</span></div><span id="dot"></span><span id="nudge" style="position: relative; background-color: rgb(136, 136, 136)"></span></div>
<div id="hid" style="overflow-x: hidden; overflow-y: hidden">x</div><textarea id="ta">Soil</textarea></main>`
    boxRects = { box: at(100, 20) }
    textRects = {}
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (boxRects[this.id] ?? EMPTY) as unknown as DOMRect
    })
    range.getClientRects = function (this: Range) {
      const id = this.startContainer.parentElement?.id
      return id && textRects[id] ? [textRects[id]] : []
    }
    // CSSOM View, checkVisibility step 1: an element with no box (display: contents) gives false
    element.checkVisibility = function (this: Element) {
      return getComputedStyle(this).display !== 'contents'
    }
    define('box', { clientWidth: 100, clientHeight: 20, scrollWidth: 140, scrollHeight: 40 })
  })
  afterEach(() => {
    delete range.getClientRects
    delete element.checkVisibility
  })

  it('gives 0, not -Infinity, for a box whose only overflow is decoration', () => {
    boxRects = { ...boxRects, handle: at(140), toast: at(300), gone: at(300) }
    textRects = { toast: at(300), gone: at(300), sr: at(300) }
    expect(spill('box')).toEqual({ spillX: 0, spillY: 0 })
  })

  it('counts the box\'s own text, a descendant\'s text, and a positioned descendant\'s text', () => {
    textRects = { box: at(112) }
    expect(spill('box').spillX).toBe(12)
    textRects = { badge: at(130) }
    expect(spill('box').spillX).toBe(30)
    textRects = {}
    boxRects = { ...boxRects, badge: at(130) }
    expect(spill('box').spillX).toBe(0)
  })

  it('counts an in-flow descendant that holds text, and an svg', () => {
    boxRects = { ...boxRects, kid: at(50, 35) }
    textRects = { kid: at(50, 16) }
    expect(spill('box')).toEqual({ spillX: 0, spillY: 15 })
    boxRects = { box: at(100, 20), pic: at(125, 10) }
    textRects = {}
    expect(spill('box')).toEqual({ spillX: 25, spillY: 0 })
  })

  it('cuts text at the edge of a child that hides its overflow', () => {
    textRects = { long: at(160) }
    boxRects = { ...boxRects, cut: at(0, 20) }
    define('cut', { clientWidth: 100, clientHeight: 20 })
    expect(spill('box').spillX).toBe(0)
    define('cut', { clientWidth: 110, clientHeight: 20 })
    expect(spill('box').spillX).toBe(10)
  })

  it('walks through a display: contents wrapper', () => {
    textRects = { inner: at(130) }
    expect(spill('box').spillX).toBe(30)
  })

  it('counts an in-flow element by its box, though its only text is for screen readers', () => {
    boxRects = { ...boxRects, icon: at(150) }
    textRects = { iconsr: at(150) }
    expect(spill('box').spillX).toBe(50)
  })

  it('counts an in-flow element that holds nothing by its box, as a dot', () => {
    boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
    expect(spill('box')).toEqual({ spillX: 4, spillY: 0 })
  })
  it('counts a relative or sticky element that holds nothing as in flow, and not an absolute one', () => {
    boxRects = { ...boxRects, nudge: at(106), handle: at(140) }
    expect(spill('box').spillX).toBe(6)
    document.getElementById('nudge')!.style.position = 'sticky'
    expect(spill('box').spillX).toBe(6)
  })
  it('names the element that passes each edge farthest, and null where nothing passes or the axis is cut', () => {
    boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
    textRects = { box: at(112) }
    expect(by('box')).toEqual({ spillByX: 'main > div#box', spillByY: null })
    define('hid', { scrollWidth: 50 })
    expect(by('hid').spillByX).toBeNull()
  })
  it('names a dot with no text when its box passes the edge farther than any text, and null on the axis that is cut', () => {
    // y is cut and x is not; on y the dot would also pass farther than the text
    document.getElementById('box')!.style.overflowY = 'clip'
    boxRects = { ...boxRects, dot: at(108, 30, 96, 4) }
    textRects = { box: at(102, 24) }
    expect(by('box')).toEqual({ spillByX: 'main > div#box > span#dot', spillByY: null })
    expect(spill('box')).toEqual({ spillX: 8, spillY: null })
  })

  it('measures no spill for a box that is itself a form control or an image, or on an axis that is cut', () => {
    define('hid', { scrollWidth: 50 })
    define('ta', { scrollWidth: 50 })
    expect(spill('hid').spillX).toBeNull()
    expect(spill('ta')).toEqual({ spillX: null, spillY: null })
  })

  // the box as clippedText judges it: its path and the axes it flags
  const judged = (id: string) => clippedText(clips(window, 'main', []) as ClipSample[])
    .filter((c) => c.path.endsWith('#' + id)).map((c) => c.axes)

  it('counts content that passes the top edge of a box that cuts nothing', () => {
    boxRects = { box: at(100, 130, 0, 100), kid: at(50, 116, 0, 96) }
    textRects = { kid: at(50, 116, 0, 96) }
    define('box', { clientTop: 0, clientHeight: 30, scrollHeight: 40, scrollWidth: 100 })
    expect(spill('box').spillY).toBe(4)
    expect(judged('box')).toEqual([['y']])
  })

  it('counts content that passes the left edge', () => {
    boxRects = { box: at(150, 20, 50) }
    textRects = { box: at(90, 16, 44) }
    define('box', { clientLeft: 0, clientWidth: 100, scrollWidth: 150, scrollHeight: 20 })
    expect(spill('box').spillX).toBe(6)
    expect(judged('box')).toEqual([['x']])
  })

  it('takes the larger of the two edges of an axis', () => {
    boxRects = { box: at(100, 130, 0, 100) }
    define('box', { clientHeight: 30 })
    // 2 px past the top and 5 px past the bottom, then the other way round
    textRects = { box: at(90, 135, 0, 98) }
    expect(spill('box').spillY).toBe(5)
    textRects = { box: at(90, 132, 0, 95) }
    expect(spill('box').spillY).toBe(5)
  })

  it('cuts text at a cutting descendant\'s left edge too', () => {
    boxRects = { box: at(150, 20, 50), cut: at(150, 20, 50) }
    define('box', { clientWidth: 100 })
    define('cut', { clientWidth: 100, clientHeight: 20 })
    textRects = { long: at(100, 16, 30) }
    expect(spill('box').spillX).toBe(0)
  })
})

describe('collectControls: what a sticky or fixed bar covers', () => {
  // jsdom has no layout and no elementFromPoint: a rect per element id, a scroll offset on the root (and on main where
  // a test says so) and a stub elementFromPoint that returns one element stand in. jsdom's window is 1024 by 768.
  type Place = { left: number; top: number; right: number; bottom: number; width: number; height: number; x: number; y: number }
  const place = (left: number, top: number, width: number, height: number): Place =>
    ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top })
  const NOTHING = place(0, 0, 0, 0)
  const PLACES: Record<string, Place> = {
    bar: place(0, 0, 400, 60), key: place(300, 10, 100, 40), open: place(310, 20, 60, 30), away: place(290, 0, 120, 60),
    side: place(0, 90, 100, 60), menu: place(0, 140, 40, 10), free: place(10, 100, 60, 30), low: place(500, 300, 60, 30),
    glass: place(480, 290, 100, 60), veil: place(480, 290, 100, 60), fab: place(520, 310, 20, 20),
    dock: place(600, 400, 40, 40), pin: place(600, 400, 40, 40), pinmark: place(610, 410, 20, 20), under: place(605, 405, 30, 30),
    tray: place(700, 400, 60, 40), tool: place(700, 400, 60, 40), beneath: place(705, 405, 30, 30),
    strip: place(800, 500, 80, 40), shaded: place(805, 505, 30, 30),
    box: place(0, 600, 200, 120), m1: place(0, 600, 160, 40), m3: place(0, 680, 160, 40), m4: place(0, 720, 160, 40),
    top: place(0, 0, 400, 80),
    card: place(600, 0, 400, 768), slot: place(0, 720, 1024, 48), sessions: place(0, 724, 1024, 40), send: place(600, 730, 120, 30),
    ledge: place(600, 700, 400, 68), shelf: place(600, 400, 400, 368),
    crown: place(0, 0, 1024, 48), find: place(0, 4, 1024, 40), gem: place(600, 10, 120, 30),
    lip: place(600, 0, 400, 68), well: place(600, 0, 400, 368),
    deep: place(600, 400, 400, 340), tail: place(600, 725, 120, 30), brim: place(600, 30, 400, 370), cap: place(600, 15, 120, 30),
    rim: place(600, 700, 400, 68), hull: place(600, 400, 400, 368), core: place(600, 300, 400, 800), nest: place(600, 730, 120, 30),
  }
  const page = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null }
  const scroll = (el: Element, top: number) => Object.defineProperty(el, 'scrollTop', { value: top, configurable: true })
  // the stub elementFromPoint: whatever the point, the element with this id is on top
  const onTop = (id: string) => {
    const stub = vi.fn((_x: number, _y: number) => document.getElementById(id))
    page.elementFromPoint = stub
    return stub
  }
  const samples = () => controls(window, 'body', []) as Array<{ path: string; covered: unknown }>
  const coveredOf = (id: string) => samples().find((c) => c.path.endsWith('button#' + id))?.covered

  beforeEach(() => {
    document.body.innerHTML = `<header id="bar" style="position: sticky; background-color: rgb(255, 255, 255)"><button id="key">Keyboard</button></header>
<main><button id="open">Open</button><button id="free">Free</button><button id="low">Low</button><button id="under">Under</button><button id="beneath">Beneath</button><button id="shaded">Shaded</button></main>
<nav id="away" style="position: fixed; display: none"><button>Menu</button></nav>
<nav id="side" style="position: fixed; background-color: rgb(255, 255, 255)"><button id="menu">Menu</button></nav>
<div id="glass" style="position: fixed"></div><div id="veil" style="position: fixed; background-color: rgb(0, 0, 0); opacity: 0"></div>
<button id="fab" style="position: fixed; background-color: rgb(0, 0, 0)">+</button>
<div id="dock" style="position: fixed"><button id="pin" style="background-color: rgb(0, 0, 0)"><span id="pinmark" style="background-color: rgb(255, 0, 0)">+</span></button></div>
<div id="tray" style="position: fixed; background-color: rgb(255, 255, 255)"><button id="tool" style="background-color: rgb(0, 0, 0)">Tool</button></div>
<a id="go" href="#garden"><div id="strip" style="position: fixed; background-color: rgb(255, 255, 255)">Garden</div></a>`
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (PLACES[this.id] ?? NOTHING) as unknown as DOMRect
    })
    scroll(document.documentElement, 440)
    // the press tests above leave their stand-in on the document: start from jsdom's own, which has none
    delete page.elementFromPoint
  })
  afterEach(() => {
    delete (document.documentElement as unknown as { scrollTop?: number }).scrollTop
    delete (document.documentElement as unknown as { scrollHeight?: number }).scrollHeight
    delete (document.documentElement as unknown as { clientHeight?: number }).clientHeight
    const main = document.querySelector('main')
    if (main) delete (main as unknown as { scrollTop?: number }).scrollTop
    delete page.elementFromPoint
  })

  it('covers nothing where the page has no elementFromPoint, as in jsdom', () => {
    expect(page.elementFromPoint).toBeUndefined()
    const all = samples()
    expect(all.length).toBeGreaterThan(0)
    for (const sample of all) expect(sample.covered).toEqual([])
  })

  it('records the part of a control a sticky bar draws over, by what is on top at its centre', () => {
    const stub = onTop('key')
    expect(coveredOf('open')).toEqual([{ x: 310, y: 20, width: 60, height: 30 }])
    expect(stub).toHaveBeenCalledWith(340, 35)
  })

  it('records the part of a control a fixed bar draws over', () => {
    const stub = onTop('side')
    expect(coveredOf('free')).toEqual([{ x: 10, y: 100, width: 60, height: 30 }])
    expect(stub).toHaveBeenCalledWith(40, 115)
  })

  it('records nothing where the control itself is on top', () => {
    onTop('open')
    expect(coveredOf('open')).toEqual([])
  })

  it('never takes a bar that holds the control, nor one not displayed', () => {
    const stub = onTop('key')
    expect(coveredOf('key')).toEqual([])
    // the centre of #key, which #bar holds and the undisplayed #away would cover
    expect(stub).not.toHaveBeenCalledWith(350, 30)
  })

  it('takes no bar that paints nothing, nor one that is a control', () => {
    // transparent, then opacity: 0, then a fixed button
    for (const id of ['glass', 'veil', 'fab']) {
      onTop(id)
      expect(coveredOf('low')).toEqual([])
    }
  })

  it('takes no bar through the paint of a control inside it, nor of what the control holds', () => {
    for (const id of ['pin', 'pinmark']) {
      onTop(id)
      expect(coveredOf('under')).toEqual([])
    }
  })
  it('still takes a bar that paints itself when a control inside it is on top', () => {
    onTop('tool')
    expect(coveredOf('beneath')).toEqual([{ x: 705, y: 405, width: 30, height: 30 }])
  })
  it('keeps the paint of a bar that sits inside a link', () => {
    onTop('strip')
    expect(coveredOf('shaded')).toEqual([{ x: 805, y: 505, width: 30, height: 30 }])
  })

  it('takes no sticky bar on a page nothing scrolled, and one only when what scrolled holds it', () => {
    scroll(document.documentElement, 0)
    const stub = onTop('key')
    expect(coveredOf('open')).toEqual([])
    expect(stub).not.toHaveBeenCalledWith(340, 35)
    // main scrolled, the root still not: main does not hold the sticky #bar
    scroll(document.querySelector('main') as Element, 50)
    expect(coveredOf('open')).toEqual([])
  })

  const tall = (h: number) => {
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: h, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 768, configurable: true })
  }
  it('takes a fixed bar at rest when the page can still scroll the control clear of it', () => {
    scroll(document.documentElement, 0); tall(2000); onTop('side')   // band above #side: 90 - 60 (#bar) = 30
    expect(coveredOf('free')).toEqual([{ x: 10, y: 100, width: 60, height: 30 }])
  })
  it('takes no fixed bar where no scroll is left to bring the control clear, scrolled or not', () => {
    scroll(document.documentElement, 0); tall(768); onTop('side')
    expect(coveredOf('free')).toEqual([])
    scroll(document.documentElement, 20)   // #free needs 50 to pass below #side
    expect(coveredOf('free')).toEqual([])
  })
  it('takes no fixed bar where the only band a scroll reaches lies under another bar', () => {
    document.body.insertAdjacentHTML('afterbegin', '<header id="top" style="position: sticky; background-color: rgb(255, 255, 255)"></header>')
    scroll(document.documentElement, 20); tall(2000); onTop('side')   // above: 90 - 80 = 10 free; below needs 50
    expect(coveredOf('free')).toEqual([])
  })
  it('takes no fixed bar over a control inside another fixed panel, which the page cannot scroll', () => {
    tall(2000); document.querySelector('main')!.setAttribute('style', 'position: fixed'); onTop('side')
    expect(coveredOf('free')).toEqual([])
  })
  // a fixed panel holding a scroll box, beside a fixed bar that holds a control of its own: the box brings `control`
  // clear only inside the part of it shown beside the bar
  const panel = (box: string, at: number, bar: string, held: string, control: string, length = 1000) => {
    document.body.innerHTML = `<aside id="card" style="position: fixed"><div id="${box}" style="overflow-x: hidden; overflow-y: auto"><button id="${control}">Send</button></div></aside>
<footer id="${bar}" style="position: fixed; background-color: rgb(255, 255, 255)"><button id="${held}">Sessions</button></footer>`
    const el = document.getElementById(box)!
    scroll(el, at)
    Object.defineProperty(el, 'scrollHeight', { value: length, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: PLACES[box]!.height, configurable: true })
    onTop(bar)
    return coveredOf(control)
  }
  it('takes no fixed bar where the scroll box shows less than the control beside it, and takes it where the box shows more', () => {
    expect(panel('ledge', 0, 'slot', 'sessions', 'send')).toEqual([])   // the box shows 700 to 720 above #slot: 20 for 30
    expect(panel('shelf', 0, 'slot', 'sessions', 'send')).toEqual([{ x: 600, y: 730, width: 120, height: 30 }])
    expect(panel('lip', 200, 'crown', 'find', 'gem')).toEqual([])   // the box shows 48 to 68 below #crown: 20 for 30
    expect(panel('well', 200, 'crown', 'find', 'gem')).toEqual([{ x: 600, y: 10, width: 120, height: 30 }])
  })
  // #deep shows 400 to 740, so #tail (725 to 755) shows 725 to 740: freeing all of it above #slot takes 35 px of scroll
  it('takes no fixed bar over a control its scroll box cuts in half when the box has too little left to scroll', () => {
    expect(panel('deep', 300, 'slot', 'sessions', 'tail', 665)).toEqual([])   // 25 px left down: it stops 10 px under
    expect(panel('deep', 300, 'slot', 'sessions', 'tail')).toEqual([{ x: 600, y: 725, width: 120, height: 15 }])
  })
  // #brim shows 30 to 400, so #cap (15 to 45) shows 30 to 45: freeing all of it below #crown takes 33 px of scroll
  it('takes no fixed bar over a control cut in half at the top of its scroll box when the box has too little to scroll up', () => {
    expect(panel('brim', 20, 'crown', 'find', 'cap')).toEqual([])   // 20 px left up: it stops 13 px under
    expect(panel('brim', 40, 'crown', 'find', 'cap')).toEqual([{ x: 600, y: 30, width: 120, height: 15 }])
  })
  // a scroll box inside another: the inner box's band counts only where the outer box shows it
  const nested = (outer: string) => {
    document.body.innerHTML = `<aside id="card" style="position: fixed"><div id="${outer}" style="overflow-x: hidden; overflow-y: auto"><div id="core" style="overflow-x: hidden; overflow-y: auto"><button id="nest">Send</button></div></div></aside>
<footer id="slot" style="position: fixed; background-color: rgb(255, 255, 255)"><button id="sessions">Sessions</button></footer>`
    for (const [id, at, size] of [[outer, 400, PLACES[outer]!.height], ['core', 0, 800]] as const) {
      const el = document.getElementById(id)!
      scroll(el, at)
      Object.defineProperty(el, 'scrollHeight', { value: 2000, configurable: true })
      Object.defineProperty(el, 'clientHeight', { value: size, configurable: true })
    }
    onTop('slot')
    return coveredOf('nest')
  }
  it('takes no fixed bar where an outer scroll box shows less than the control of an inner one beside it', () => {
    expect(nested('rim')).toEqual([])   // #rim shows 700 to 720 above #slot: 20 for 30, however far #core scrolls
    expect(nested('hull')).toEqual([{ x: 600, y: 730, width: 120, height: 30 }])
  })

  const hide = 'overflow-x: hidden; overflow-y: hidden'
  const last = () => samples().map((c) => c.path.split(' > ').pop())
  it('takes no control its scroll box clips out, and the shown part of one it cuts', () => {
    document.body.innerHTML = `<div id="box" style="${hide}"><button id="m1">Garden</button><button id="m3">Kitchen</button><button id="m4">Orchard</button></div>`
    expect(samples().map((c) => [c.path.split(' > ').pop(), (c as unknown as { box: unknown }).box]))
      .toEqual([['button#m1', { x: 0, y: 600, width: 160, height: 40 }], ['button#m3', { x: 0, y: 680, width: 160, height: 40 }]])
  })
  it('lets an absolute control out of a static scroll box, and a fixed one out of any', () => {
    document.body.innerHTML = `<div id="box" style="${hide}"><button id="m4" style="position: absolute">Out</button></div>`
    expect(last()).toEqual(['button#m4'])
    document.body.innerHTML = `<div id="box" style="${hide}; position: relative"><button id="m4" style="position: absolute">In</button></div>`
    expect(samples()).toEqual([])
    document.body.innerHTML = `<div id="box" style="${hide}; position: relative"><button id="m4" style="position: fixed">Float</button></div>`
    expect(last()).toEqual(['button#m4'])
  })
})

describe('a gradient on the way up', () => {
  const BOX = { left: 10, top: 10, width: 50, height: 20, x: 10, y: 10, right: 60, bottom: 30, toJSON: () => ({}) } as DOMRect
  const GRADIENT = 'linear-gradient(rgb(255, 255, 255), rgb(239, 239, 239))'
  type Sample = { gradient: { at: number; stops: number[][] } | null; image: boolean; backgrounds: number[][] }

  // jsdom computes no background-image, so the chosen elements are given one
  function giveGradients(ids: string[]) {
    giveStyles((el: Element) => {
      const style = realStyle(el)
      if (!ids.includes(el.id) && !(el === document.body && ids.includes('body'))) return style
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'backgroundImage') return GRADIENT
          const value = Reflect.get(target, key) as unknown
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    })
  }

  beforeEach(() => {
    document.body.innerHTML = '<div id="g"><span id="t">Key</span></div>'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX)
    parsingCanvas()
  })

  it('collectTexts records the first gradient and where it sits', () => {
    giveGradients(['g'])
    const [key] = texts(window, '#g', []) as Sample[]
    expect(key?.gradient?.at).toBe(0)
    expect(key?.gradient?.stops).toHaveLength(2)
    expect(key?.image).toBe(false)
  })

  it('collectTexts takes a second gradient as an image', () => {
    giveGradients(['g', 'body'])
    const [key] = texts(window, '#g', []) as Sample[]
    expect(key?.image).toBe(true)
  })

  it('collectMarks records the first gradient above the mark', () => {
    giveGradients(['g'])
    const [mark] = marks(window, ['#t']) as Sample[]
    expect(mark?.gradient?.at).toBe(0)
    expect(mark?.gradient?.stops).toHaveLength(2)
    expect(mark?.image).toBe(false)
  })
})

describe('collectColours', () => {
  const BOX = { left: 10, top: 10, width: 50, height: 20, x: 10, y: 10, right: 60, bottom: 30, toJSON: () => ({}) } as DOMRect
  type Sample = ColourSample
  const read = (scope: string, allow: string[] = [], exceptions: unknown[] = []) => colours(window, scope, allow, exceptions) as Sample[]
  const propertiesAt = (samples: Sample[], end: string) => samples.filter((s) => s.path.endsWith(end)).map((s) => s.property)

  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX)
    parsingCanvas()
  })

  it('collectColours reads a background, a border and a word', () => {
    document.body.innerHTML = '<main><div id="row" style="background: rgb(1, 2, 3); border-top: 1px solid rgb(4, 5, 6)">Row</div></main>'
    const samples = read('main')
    expect(propertiesAt(samples, 'div#row')).toEqual(expect.arrayContaining(['background-color', 'border-top-color', 'color']))
    const fill = samples.find((s) => s.path.endsWith('div#row') && s.property === 'background-color')
    expect(fill?.colour).toEqual([1, 2, 3, 1])
    const border = samples.find((s) => s.path.endsWith('div#row') && s.property === 'border-top-color')
    expect(border?.colour).toEqual([4, 5, 6, 1])
    // a border is laid over the element's own background
    expect(border?.backgrounds[0]).toEqual([1, 2, 3, 1])
  })

  it('collectColours marks allowed selectors by closest', () => {
    document.body.innerHTML = '<main><div id="row"><span class="dot">x</span></div></main>'
    const samples = read('main', ['.dot', '#row'])
    const dot = samples.filter((s) => s.path.endsWith('span.dot'))
    expect(dot.length).toBeGreaterThan(0)
    for (const s of dot) expect(s.allowedBy).toEqual(['.dot', '#row'])
    for (const s of samples.filter((x) => x.path.endsWith('div#row'))) expect(s.allowedBy).toEqual(['#row'])
  })

  it('collectColours skips color on an element with no text of its own', () => {
    document.body.innerHTML = '<main><div id="wrap"> <p id="t">Text</p> </div></main>'
    const samples = read('main')
    expect(propertiesAt(samples, 'div#wrap')).not.toContain('color')
    expect(propertiesAt(samples, 'p#t')).toContain('color')
  })

  // the style of an element that paints nothing, as Chrome computes it; a test lays its own values over it
  const PLAIN: Record<string, string> = {
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    color: 'rgb(0, 0, 0)',
    webkitTextFillColor: '',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    borderTopWidth: '0px',
    borderTopStyle: 'none',
    borderTopColor: 'rgb(0, 0, 0)',
    borderRightWidth: '0px',
    borderRightStyle: 'none',
    borderRightColor: 'rgb(0, 0, 0)',
    borderBottomWidth: '0px',
    borderBottomStyle: 'none',
    borderBottomColor: 'rgb(0, 0, 0)',
    borderLeftWidth: '0px',
    borderLeftStyle: 'none',
    borderLeftColor: 'rgb(0, 0, 0)',
    outlineWidth: '0px',
    outlineStyle: 'none',
    outlineColor: 'rgb(0, 0, 0)',
    textShadow: 'none',
    boxShadow: 'none',
    fill: 'rgb(0, 0, 0)',
    stroke: 'none',
    accentColor: 'auto',
  }
  // each element with an id in `byId` gets PLAIN with its values over it; any other element jsdom's own style
  const giveById = (byId: Record<string, Record<string, string>>) =>
    giveStyles((el) => (el.id in byId ? ({ ...PLAIN, ...byId[el.id] } as unknown as CSSStyleDeclaration) : realStyle(el)))
  const light = () => paletteOf(JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'look-proof-tokens.json'), 'utf8')), 'light')
  const sampleOf = (samples: Sample[], end: string, property: string) => samples.find((s) => s.path.endsWith(end) && s.property === property)

  it('collectColours reads a shadow, a gradient stop, an outline and an SVG fill', () => {
    document.body.innerHTML =
      '<main style="background: rgb(255, 255, 255)"><div id="glow">Glow</div><svg id="icon"><path id="leaf" d="M0 0h4v4z"></path></svg></main>'
    giveById({
      glow: {
        backgroundColor: 'rgb(255, 255, 255)',
        backgroundImage: 'linear-gradient(rgb(208, 80, 127), rgb(255, 255, 255))',
        outlineWidth: '2px',
        outlineStyle: 'solid',
        outlineColor: 'rgb(208, 80, 127)',
        textShadow: 'rgba(208, 80, 127, 0.5) 0px 1px 2px',
        boxShadow: 'rgba(208, 80, 127, 0.3) 0px 2px 8px 0px',
      },
      leaf: { fill: 'rgb(208, 80, 127)' },
    })
    const samples = read('main')
    const glow = (property: string) => sampleOf(samples, 'div#glow', property)
    // the gradient gives one sample per stop, laid over the element's own background
    expect(samples.filter((s) => s.path.endsWith('div#glow') && s.property === 'background-image').map((s) => s.colour))
      .toEqual([[208, 80, 127, 1], [255, 255, 255, 1]])
    expect(glow('outline-color')?.colour).toEqual([208, 80, 127, 1])
    expect(glow('text-shadow')?.colour?.slice(0, 3)).toEqual([208, 80, 127])
    expect(glow('text-shadow')?.colour?.[3]).toBeCloseTo(0.5, 2)
    expect(glow('text-shadow')?.backgrounds[0]).toEqual([255, 255, 255, 1])
    // a box shadow lies under the element, so over its parent's background
    expect(glow('box-shadow')?.colour?.slice(0, 3)).toEqual([208, 80, 127])
    expect(glow('box-shadow')?.colour?.[3]).toBeCloseTo(0.3, 2)
    expect(glow('box-shadow')?.backgrounds[0]).toEqual([255, 255, 255, 1])
    // an SVG shape's fill is laid over the nearest HTML ancestor's background
    expect(sampleOf(samples, 'path#leaf', 'fill')).toMatchObject({ colour: [208, 80, 127, 1], backgrounds: [[255, 255, 255, 1]] })

    // with nothing allowed, each of them fails: the opaque pink as the family, a faded one as the colour it shows
    const { failures, unmeasured } = offMeaning(samples, {}, light())
    expect(unmeasured).toEqual([])
    const at = (end: string) => failures.filter((f) => f.path.endsWith(end))
    expect(at('div#glow')).toContainEqual({ path: 'main > div#glow', colour: 'pink', properties: ['background-image', 'outline-color'] })
    expect(at('div#glow').find((f) => f.properties.includes('text-shadow'))?.colour).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
    expect(at('div#glow').find((f) => f.properties.includes('box-shadow'))?.colour).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
    expect(at('path#leaf')).toEqual([{ path: 'main > svg#icon > path#leaf', colour: 'pink', properties: ['fill'] }])
  })

  it('collectColours reads the accent of a checkbox, a radio, a range and a progress bar, checked or not', () => {
    document.body.innerHTML = '<main style="background: rgb(255, 255, 255)"><input id="on" type="checkbox" checked>'
      + '<input id="off" type="checkbox"><input id="pick" type="radio"><input id="vol" type="range"><progress id="load"></progress>'
      + '<input id="name" type="text"><input id="plain" type="checkbox"></main>'
    const OLD_ACCENT = { accentColor: 'rgb(166, 56, 100)' }
    // a text field does not draw its accent, and `auto` is the browser's own
    giveById({ on: OLD_ACCENT, off: OLD_ACCENT, pick: OLD_ACCENT, vol: OLD_ACCENT, load: OLD_ACCENT, name: OLD_ACCENT, plain: {} })
    const samples = read('main')
    const accents = samples.filter((s) => s.property === 'accent-color')
    expect(accents.map((s) => s.path)).toEqual(['main > input#on', 'main > input#off', 'main > input#pick', 'main > input#vol', 'main > progress#load'])
    for (const s of accents) expect(s).toMatchObject({ colour: [166, 56, 100, 1], backgrounds: [[255, 255, 255, 1]] })
    // the old light accent is in no family, so even an allowed pink does not pass it
    const allowed = read('main', ['main'])
    const { failures } = offMeaning(allowed, { pink: ['main'] }, light())
    expect(failures.map((f) => [f.path, f.colour, f.properties])).toContainEqual(['main > input#on', 'rgb(166, 56, 100)', ['accent-color']])
    expect(failures).toHaveLength(5)
  })

  it('collectColours marks a sample inside an exception as excepted', () => {
    document.body.innerHTML = '<main><div id="logo" style="background: rgb(1, 2, 3)">L</div><p id="t">Text</p></main>'
    const samples = read('main', [], [{ selector: '#logo', reason: 'The app icon.' }])
    expect(samples.filter((s) => s.path.endsWith('div#logo')).every((s) => s.excepted)).toBe(true)
    expect(samples.filter((s) => s.path.endsWith('p#t')).every((s) => !s.excepted)).toBe(true)
  })
})

describe('::before and ::after', () => {
  const BOX = { left: 10, top: 10, width: 50, height: 20, x: 10, y: 10, right: 60, bottom: 30, toJSON: () => ({}) } as DOMRect
  type Text = { path: string; text: string; color: number[] | null; opacity: number; backgrounds: number[][]; excepted: boolean }
  type Mark = { path: string; fill: number[] | null; backgrounds: number[][] }
  type Colour = { path: string; property: string; colour: number[] | null; backgrounds: number[][]; allowedBy: string[]; excepted: boolean }
  // the key cap's style, as Chrome computes it for `#k::after`
  const KEY_CAP = {
    content: 'attr(data-shortcut)',
    display: 'inline-flex',
    visibility: 'visible',
    opacity: '1',
    color: 'rgb(119, 119, 119)',
    webkitTextFillColor: '',
    backgroundColor: 'rgb(255, 255, 255)',
    backgroundImage: 'none',
    borderTopWidth: '0px',
    borderTopStyle: 'none',
    borderTopColor: 'rgb(0, 0, 0)',
    borderRightWidth: '0px',
    borderRightStyle: 'none',
    borderRightColor: 'rgb(0, 0, 0)',
    borderBottomWidth: '0px',
    borderBottomStyle: 'none',
    borderBottomColor: 'rgb(0, 0, 0)',
    borderLeftWidth: '0px',
    borderLeftStyle: 'none',
    borderLeftColor: 'rgb(0, 0, 0)',
    outlineWidth: '0px',
    outlineStyle: 'none',
    outlineColor: 'rgb(0, 0, 0)',
    textShadow: 'none',
    boxShadow: 'none',
  }

  // `#k::after` is given the key cap's style with `style` over it
  function giveAfter(style: Record<string, string>) {
    giveStyles(undefined, (el, which) => (el.id === 'k' && which === '::after' ? { ...KEY_CAP, ...style } : null))
  }
  const readTexts = (exceptions: unknown[] = []) => texts(window, 'main', exceptions) as Text[]
  const readMarks = (selectors: string[]) => marks(window, selectors) as Mark[]
  const readColours = () => colours(window, 'main', [], []) as Colour[]
  const after = <T extends { path: string }>(samples: T[]) => samples.filter((s) => s.path.endsWith('::after'))

  beforeEach(() => {
    document.body.innerHTML = '<main><button id="k" data-shortcut="K">Go</button></main>'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX)
    parsingCanvas()
  })

  it('collectTexts reads a key cap drawn by ::after with attr()', () => {
    giveAfter({})
    const cap = readTexts().find((t) => t.path.endsWith('button#k::after'))
    expect(cap).toMatchObject({ text: 'K', color: [119, 119, 119, 1], opacity: 1, excepted: false })
    // its own background comes first
    expect(cap?.backgrounds[0]).toEqual([255, 255, 255, 1])
  })

  it('collectTexts reads a quoted content string', () => {
    giveAfter({ content: '"·"' })
    expect(after(readTexts()).map((t) => t.text)).toEqual(['·'])
  })

  it('collectTexts unquotes escaped quotes and joins strings and attr()', () => {
    giveAfter({ content: '"\\"" attr(data-shortcut) \'\\\'\' counter(item) open-quote' })
    expect(after(readTexts()).map((t) => t.text)).toEqual(['"K\''])
  })

  it('collectTexts skips a pseudo-element whose content is none or empty', () => {
    giveAfter({ content: '""' })
    expect(after(readTexts())).toEqual([])
    giveAfter({ content: 'none' })
    expect(after(readTexts())).toEqual([])
  })

  it('collectTexts reads a key cap drawn on an empty element', () => {
    document.body.innerHTML = '<main><span id="k" data-shortcut="K"></span></main>'
    giveAfter({})
    expect(readTexts().map((t) => [t.path, t.text])).toEqual([['main > span#k::after', 'K']])
  })

  it('collectMarks reads a selector ending in ::after', () => {
    giveAfter({})
    const samples = readMarks(['#k::after'])
    expect(samples).toHaveLength(1)
    expect(samples[0]?.path.endsWith('::after')).toBe(true)
    expect(samples[0]?.fill).not.toBeNull()
  })

  it('collectMarks reads a host and its ::after when both are listed', () => {
    giveAfter({})
    expect(readMarks(['#k', '#k::after']).map((m) => m.path)).toEqual(['main > button#k', 'main > button#k::after'])
  })

  it.each([['opacity', '0'], ['visibility', 'hidden'], ['display', 'none']])('skips a hidden tooltip drawn by ::after (%s: %s)', (key, value) => {
    giveAfter({ [key]: value })
    expect(after(readTexts())).toEqual([])
    expect(after(readMarks(['#k::after']))).toEqual([])
    expect(after(readColours())).toEqual([])
    expect(readTexts().map((t) => [t.path, t.text])).toEqual([['main > button#k', 'Go']])
  })

  it('collectColours reads a pseudo-element from its own style', () => {
    giveAfter({ borderTopWidth: '2px', borderTopStyle: 'solid', borderTopColor: 'rgb(169, 22, 16)' })
    const samples = after(readColours())
    expect(samples.map((s) => s.property).sort()).toEqual(['background-color', 'border-top-color', 'color'])
    const border = samples.find((s) => s.property === 'border-top-color')
    expect(border?.colour).toEqual([169, 22, 16, 1])
    // a border is drawn over the pseudo-element's own background
    expect(border?.backgrounds[0]).toEqual([255, 255, 255, 1])
    expect(samples.every((s) => s.path === 'main > button#k::after')).toBe(true)
  })

  it('a contrast exception with ::after excepts only the pseudo-element', () => {
    giveAfter({})
    const only = readTexts(['#k::after'])
    expect(only.map((t) => [t.text, t.excepted])).toEqual([['Go', false], ['K', true]])
    const both = readTexts([{ selector: '#k', reason: 'The key cap.' }])
    expect(both.map((t) => [t.text, t.excepted])).toEqual([['Go', true], ['K', true]])
  })

  it('an allow selector with ::after matches only the pseudo-element', () => {
    giveAfter({})
    const samples = colours(window, 'main', ['#k::after', 'main'], []) as Colour[]
    expect(after(samples).length).toBeGreaterThan(0)
    for (const s of after(samples)) expect(s.allowedBy).toEqual(['#k::after', 'main'])
    for (const s of samples.filter((x) => x.path.endsWith('button#k'))) expect(s.allowedBy).toEqual(['main'])
  })
})

describe('drawnOf, the finder half of a measure step\'s boxed option', () => {
  const drawn = send(drawnOf)
  const proto = Element.prototype as unknown as { checkVisibility?: () => boolean }
  const widthById: Record<string, number> = { a: 180.04, b: 0, c: 320.26, h: 75 }

  beforeEach(() => {
    document.body.innerHTML = '<main><i class="tl-rail" id="a"></i><i class="tl-rail" id="b"></i><i class="tl-rail" id="c"></i>'
      + '<i class="tl-mark" id="h"></i></main>'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const width = widthById[this.id] ?? 0
      return { left: 0, top: 0, width, height: 7, x: 0, y: 0, right: width, bottom: 7, toJSON: () => ({}) } as DOMRect
    })
  })
  afterEach(() => {
    delete proto.checkVisibility
  })

  it('gives one width for each match of the selector, to a tenth of a px, in document order', () => {
    expect(drawn(window, '.tl-rail')).toEqual([180, 0, 320.3])
    expect(drawn(window, '.tl-mark')).toEqual([75])
  })

  it('leaves out a match whose checkVisibility() is false, and keeps the others', () => {
    const hidden = document.getElementById('b')
    proto.checkVisibility = function (this: Element) { return this !== hidden }
    expect(drawn(window, '.tl-rail')).toEqual([180, 320.3])
  })

  it('counts every match where checkVisibility is missing, as in jsdom', () => {
    expect(proto.checkVisibility).toBeUndefined()
    expect(drawn(window, '.tl-rail')).toHaveLength(3)
  })

  it('gives none for a selector with no match', () => {
    expect(drawn(window, '.tl-nothing')).toEqual([])
  })
})
