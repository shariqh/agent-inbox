// @vitest-environment jsdom
// Release 5 (L-C): the timeline painted into its host, patched in place by key, re-fitted on resize, and its hover card.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildTimeline, clockTime, describeTimeline, installTimelineHover, paintTimeline, pillLabel } from '../../public/timeline.js'

const at = (hm: string) => Date.parse(`2026-03-04T${hm.length === 5 ? `${hm}:00` : hm}Z`)
const iso = (hm: string) => new Date(at(hm)).toISOString()
const nowMs = at('15:00')
let id = 0
const sp = (session: string, started: string, active: string, ended: string | null = null) =>
  ({ id: ++id, session, project: 'garden', stream: null, agent: 'claude-code', doing: 'Weeding the beds', started_at: iso(started), last_active_at: iso(active), ended_at: ended ? iso(ended) : null, effective_ended_at: null })
const rowOf = (session: string, more: Record<string, unknown> = {}) => ({ session, project: 'garden', agent: 'claude-code', doing: 'Weeding the beds', detail: '', last_call_at: iso('14:58'), ...more })
const cardOf = (session: string, more: Record<string, unknown> = {}) => ({
  id: `session:${session}`, session, sessions: [session], project: 'garden', branch: 'main', agent: 'claude-code',
  base: 'working', place: 'main', asks: [], answered: [], unreported: false, children: [], line: '', row: rowOf(session), ...more,
})
const model = (more: Record<string, unknown> = {}) => buildTimeline({ view: 'agents', nowMs, spans: [], cards: [], rows: [], items: [], messages: null, ...more } as never)
const m7 = (text: string) => text.length * 7
const deps = { slotOf: () => '1', toolShape: () => 'M6 1.6 10.8 10H1.2z', measure: m7 }
const g1 = cardOf('g1')
const twoPills = () => model({ cards: [g1], rows: [g1.row], spans: [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:52', '14:59')] })

let host: HTMLElement
let width = 600
const resized: Array<() => void> = []
const realRect = HTMLElement.prototype.getBoundingClientRect
const realObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
beforeEach(() => {
  document.body.innerHTML = '<section id="agentsTimeline" class="tl-card" hidden></section>'
  host = document.getElementById('agentsTimeline')!
  width = 600
  resized.length = 0
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.classList.contains('tl-track') ? ({ x: 200, y: 0, left: 200, top: 0, right: 200 + width, bottom: 34, width, height: 34 } as DOMRect) : realRect.call(this)
  }
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { constructor(cb: () => void) { resized.push(cb) } observe() {} disconnect() {} }
})
afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = realRect
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = realObserver
})

describe('pillLabel (LP Pill label)', () => {
  it('cuts at a whole word, drops a trailing small word and punctuation, and gives none under 52 px or one word', () => {
    expect(pillLabel('Weeding the beds', 200, m7)).toBe('Weeding the beds')
    expect(pillLabel('Sharpening every chisel and plane', 200, m7)).toBe('Sharpening every chisel…')
    expect(pillLabel('Sharpening every chisel and plane', 220, m7)).toBe('Sharpening every chisel…')
    expect(pillLabel('Pick pears, then plums', 160, m7)).toBe('Pick pears…')
    expect(pillLabel('Weeding', 300, m7)).toBe('Weeding')
    expect(pillLabel('Weeding the beds', 60, m7)).toBeNull()
    expect(pillLabel('Weeding the beds', 51, m7)).toBeNull()
  })
})

describe('paintTimeline on Agents (release 5)', () => {
  it('places pills by percent with their times, one description, and no tab stop (L1, K6)', () => {
    const m = twoPills()
    paintTimeline(host, m, deps)
    const tl = host.querySelector<HTMLElement>('.tl')!
    expect([host.hidden, tl.dataset.view, tl.dataset.now, tl.dataset.win, tl.getAttribute('role'), tl.getAttribute('aria-label')])
      .toEqual([false, 'agents', String(nowMs), '1800000', 'img', describeTimeline(m)])
    expect(host.querySelector('.tl-head h3')!.textContent).toBe('Last 30 minutes')
    expect([...host.querySelectorAll('.tl-legend li')].map((li) => li.textContent)).toEqual(['Working', 'Quiet', 'Waits on you'])
    expect([...host.querySelectorAll('.tl-ticks span')].map((s) => s.textContent)).toEqual(['30m ago', '20m', '10m', 'now'])
    expect([...host.querySelectorAll<HTMLElement>('.tl-legend [data-key="working"] i')].map((i) => i.dataset.slot)).toEqual(['1'])
    const who = host.querySelector('.tl-who')!
    expect([who.textContent, who.getAttribute('aria-hidden')]).toEqual(['garden · main', 'true'])
    expect(host.querySelectorAll('.tl-track:not([aria-hidden="true"])')).toHaveLength(0)
    const pills = [...host.querySelectorAll<HTMLElement>('.tl-pill')]
    expect(pills.map((p) => [p.style.left, p.style.width, p.dataset.from, p.dataset.solidTo, p.dataset.to, p.dataset.slot])).toEqual([
      ['13.333%', '46.667%', String(at('14:34')), String(at('14:48')), String(at('14:48')), '1'],
      ['73.333%', '26.667%', String(at('14:52')), String(nowMs), String(nowMs), '1'],
    ])
    expect(pills.every((p) => p.querySelector('.tl-tail')!.hasAttribute('hidden'))).toBe(true)
    expect(pills[0]!.querySelector('.tl-label')!.textContent).toBe('Weeding the beds')
    expect(host.querySelectorAll('.tl [tabindex], .tl button, .tl a, .tl input')).toHaveLength(0)
  })

  it("says now under the now line, at the axis's right edge, hidden from the reader and out of the tab order", () => {
    paintTimeline(host, twoPills(), deps)
    const word = host.querySelector<HTMLElement>('.tl-axis .tl-ticks .tl-tick-now')!
    expect([word.textContent, word.style.left, word.closest('.tl-axis')!.getAttribute('aria-hidden')]).toEqual(['now', '100%', 'true'])
    expect([word.hasAttribute('tabindex'), word.localName]).toEqual([false, 'span'])
  })

  it('draws a quiet tail inside its pill', () => {
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], spans: [sp('g1', '14:30', '14:40', '14:55')] }), deps)
    const tail = host.querySelector<HTMLElement>('.tl-tail')!
    expect([tail.hidden, tail.style.width]).toEqual([false, '60%'])
    expect(host.querySelector('.tl-label')!.textContent).toBe('Weeding the beds')
  })

  it('repaints when the clock moves back or jumps ahead, and gives a pill that is all tail no label', () => {
    const spans = [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:52', '14:59')]
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], spans }), deps)
    paintTimeline(host, model({ nowMs: nowMs - 5 * 60_000, cards: [g1], rows: [g1.row], spans }), deps)
    expect([host.querySelector<HTMLElement>('.tl')!.dataset.now, host.querySelector<HTMLElement>('.tl-pill')!.style.left]).toEqual([String(nowMs - 5 * 60_000), '30%'])
    paintTimeline(host, model({ nowMs: nowMs + 2 * 3_600_000, cards: [g1], rows: [g1.row], spans }), deps)
    const pill = host.querySelector<HTMLElement>('.tl-pill')!
    expect([host.querySelectorAll('.tl-pill').length, pill.style.left, pill.style.width, pill.querySelector<HTMLElement>('.tl-tail')!.style.width, pill.querySelector<HTMLElement>('.tl-label')!.hidden])
      .toEqual([1, '0%', '100%', '100%', true])
  })

  it('keeps stamps after a clock set back 5 minutes at the now line, with no time below zero', () => {
    const back = nowMs - 5 * 60_000
    const ask = { id: 'q1', kind: 'question', title: 'Keep the old boxes?', session: 'a1', agent: 'claude-code', created_at: iso('14:58'), status: 'open' }
    const done = { id: 'd1', kind: 'done', title: 'Beds dug', session: 'a1', agent: 'claude-code', created_at: iso('14:57'), handoff: null, status: 'open' }
    const answered = { id: 'q2', kind: 'question', title: 'Water the pears?', session: 'a1', agent: 'claude-code', created_at: iso('14:52'), status: 'resolved', reply: 'Yes', replied_at: iso('14:58') }
    const a1 = cardOf('a1', { base: 'idle', asks: [{ kind: 'item', item: ask }] })
    const w = cardOf('g1', { row: rowOf('g1', { detail: 'Two beds left.', host_turn_at: iso('14:58'), host_tool_at: iso('14:58') }) })
    paintTimeline(host, model({ nowMs: back, cards: [w, a1], rows: [w.row, a1.row], items: [ask, done, answered], spans: [sp('g1', '14:40', '14:54'), sp('a1', '14:40', '14:50', '14:50')] }), deps)
    const lefts = [...host.querySelectorAll<HTMLElement>('.tl-rail, .tl-mark')].map((el) => parseFloat(el.style.left) + parseFloat(el.style.width || '0'))
    expect(lefts).toHaveLength(3)
    expect(lefts.every((n) => n <= 100)).toBe(true)
    expect(host.querySelector<HTMLElement>('.tl-mark[data-mark="done"]')!.dataset.at).toBe(String(at('14:57')))
    expect([host.querySelector('.tl-wait')!.textContent, host.querySelector('.tl-live')!.textContent].join(' ')).not.toContain('-')
  })

  it('patches in place, moves once a minute and writes nothing for the same key (L11)', () => {
    paintTimeline(host, twoPills(), deps)
    const pill = host.querySelector<HTMLElement>('.tl-pill')!
    const later = model({ nowMs: nowMs + 60_000, cards: [g1], rows: [g1.row], spans: [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:52', '14:59')] })
    paintTimeline(host, later, deps)
    expect([host.querySelector('.tl-pill'), pill.style.left]).toEqual([pill, '10%'])
    const seen: MutationRecord[] = []
    const watch = new MutationObserver((records) => seen.push(...records))
    watch.observe(host, { subtree: true, attributes: true, childList: true, characterData: true })
    paintTimeline(host, { ...later }, deps)
    seen.push(...watch.takeRecords())
    watch.disconnect()
    expect(seen).toHaveLength(0)
  })

  it('writes nothing when a new key draws the same picture, and keeps rails and marks by key (L1)', () => {
    const ask = { id: 'q1', kind: 'question', title: 'Keep the old boxes?', session: 'g1', agent: 'claude-code', created_at: iso('14:40'), status: 'open' }
    const done = { id: 'd1', kind: 'done', title: 'Beds dug', session: 'g1', agent: 'claude-code', created_at: iso('14:45'), handoff: null, status: 'open' }
    const note = { id: 'n1', kind: 'note', title: 'Soil is dry', session: 'g1', agent: 'claude-code', created_at: iso('14:46'), status: 'open' }
    const a = cardOf('g1', { base: 'idle', asks: [{ kind: 'item', item: ask }] })
    const spans = [sp('g1', '14:34', '14:45', '14:45')]
    const first = model({ cards: [a], rows: [a.row], items: [ask, done], spans })
    paintTimeline(host, first, deps)
    const rail = host.querySelector('.tl-rail')
    const mark = host.querySelector('.tl-mark[data-mark="done"]')
    const pill = host.querySelector('.tl-pill')
    const same = model({ cards: [a], rows: [a.row], items: [ask, done, note], spans })
    expect(same.key).not.toBe(first.key)
    const seen: MutationRecord[] = []
    const watch = new MutationObserver((records) => seen.push(...records))
    watch.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true })
    // a style write of the same text queues no record in jsdom, so the setters are counted too
    const proto = Object.getPrototypeOf(host.style)
    const real = ['left', 'width', 'paddingLeft'].map((prop) => [prop, Object.getOwnPropertyDescriptor(proto, prop)!] as const)
    const writes: string[] = []
    for (const [prop, d] of real) Object.defineProperty(proto, prop, { ...d, set(this: CSSStyleDeclaration, v: string) { writes.push(prop); d.set!.call(this, v) } })
    try {
      paintTimeline(host, same, deps)
    } finally {
      for (const [prop, d] of real) Object.defineProperty(proto, prop, d)
    }
    seen.push(...watch.takeRecords())
    watch.disconnect()
    expect([seen, writes]).toEqual([[], []])
    paintTimeline(host, model({ nowMs: nowMs + 60_000, cards: [a], rows: [a.row], items: [ask, done], spans }), deps)
    expect([host.querySelector('.tl-rail'), host.querySelector('.tl-mark[data-mark="done"]'), host.querySelector('.tl-pill')]).toEqual([rail, mark, pill])
    expect([...host.querySelector('.tl-track')!.children]).toEqual([pill, rail])
    expect([...host.querySelector('.tl-row')!.children].slice(1)).toEqual([host.querySelector('.tl-track'), mark, host.querySelector('.tl-wait')])
  })

  it('draws a mark in its row beside the track, so a mark on the now line never widens the track (C106 item 3)', () => {
    const done = { id: 'd1', kind: 'done', title: 'Beds dug', session: 'g1', agent: 'claude-code', created_at: iso('15:00'), handoff: null, status: 'open' }
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], items: [done], spans: [sp('g1', '14:40', '14:59')] }), deps)
    const mark = host.querySelector<HTMLElement>('.tl-mark[data-mark="done"]')!
    expect([mark.parentElement, mark.style.left, host.querySelector('.tl-track .tl-mark')]).toEqual([host.querySelector('.tl-row'), '100%', null])
  })

  it('draws no bar for a claim begun at or after now, on Agents and on a session page: it shows at the next minute', () => {
    const late = cardOf('a1', { unreported: true, row: rowOf('a1', { host_turn_at: iso('15:00:10') }) })
    const spans = [sp('g1', '15:00', '15:00'), sp('g1', '15:00:20', '15:00:40', '15:00:50')]
    paintTimeline(host, model({ cards: [g1, late], rows: [g1.row, late.row], spans }), deps)
    expect(host.querySelectorAll('.tl-pill')).toHaveLength(0)
    for (const card of [g1, late]) {
      paintTimeline(host, buildTimeline({ view: 'session', nowMs, cards: [card], rows: [card.row], items: [], messages: null, spans } as never), deps)
      expect(host.querySelectorAll('.tl-pill'), card.session).toHaveLength(0)
    }
  })

  it('draws a bar narrower than its padding at its true width, with no padding and no name, so it never passes now', () => {
    // 600 px for 30 minutes: a 20 s claim is under 7 px, less than the pill's 12 px and 8 px of padding
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], spans: [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:59:40', '14:59:50')] }), deps)
    const [wide, narrow] = [...host.querySelectorAll<HTMLElement>('.tl-pill')]
    expect([wide!.hasAttribute('data-narrow'), narrow!.hasAttribute('data-narrow'), narrow!.querySelector<HTMLElement>('.tl-label')!.hidden]).toEqual([false, true, true])
    width = 2000
    for (const cb of resized) cb()
    expect(narrow!.hasAttribute('data-narrow')).toBe(false)
  })

  it("cuts a pill's label before a mark drawn on it, so a hand-over's tick never covers its words", () => {
    const g = cardOf('g1', { row: rowOf('g1', { doing: 'Sharpening every chisel and plane' }) })
    const done = { id: 'd1', kind: 'done', title: 'Chisels done', session: 'g1', agent: 'claude-code', created_at: iso('14:40'), handoff: null, status: 'open' }
    const span = { ...sp('g1', '14:30', '14:59'), doing: 'Sharpening every chisel and plane' }
    paintTimeline(host, model({ cards: [g], rows: [g.row], items: [done], spans: [span] }), deps)
    expect(host.querySelector('.tl-mark[data-mark="done"]')).not.toBeNull()
    // the tick's centre is 200 px into the 600 px track: 196 px for the label, 176 inside the pill's padding
    expect(host.querySelector('.tl-label')!.textContent).toBe('Sharpening every chisel…')
    width = 1200
    for (const cb of resized) cb()
    expect(host.querySelector('.tl-label')!.textContent).toBe('Sharpening every chisel and plane')
  })

  it('removes a lane that left and keeps the one that stayed', () => {
    const w1 = cardOf('w1', { project: 'workshop' })
    paintTimeline(host, model({ cards: [g1, w1], rows: [g1.row, w1.row], spans: [sp('g1', '14:50', '14:59'), sp('w1', '14:40', '14:59')] }), deps)
    const row = host.querySelector('.tl-row[data-lane="session:g1"]')
    paintTimeline(host, model({ nowMs: nowMs + 60_000, cards: [g1], rows: [g1.row], spans: [sp('g1', '14:50', '14:59')] }), deps)
    expect([host.querySelector('.tl-row[data-lane="session:w1"]'), host.querySelector('.tl-row[data-lane="session:g1"]')]).toEqual([null, row])
  })

  it('re-fits labels on resize and touches nothing else', () => {
    paintTimeline(host, twoPills(), deps)
    const label = host.querySelector<HTMLElement>('.tl-label')!
    width = 120
    for (const cb of resized) cb()
    expect([label.hidden, host.querySelector('.tl-label')]).toEqual([true, label])
  })

  it('runs a rail to now, marks a done note, and says the waiting line (L7)', () => {
    const ask = { id: 'q1', kind: 'question', title: 'Keep the old boxes?', session: 'a1', agent: 'copilot', created_at: iso('14:11'), status: 'open' }
    const done = { id: 'd1', kind: 'done', title: 'Beds dug', session: 'a1', agent: 'copilot', created_at: iso('14:45'), handoff: null, status: 'open' }
    const a1 = cardOf('a1', { base: 'idle', agent: 'copilot', asks: [{ kind: 'item', item: ask }] })
    paintTimeline(host, model({ cards: [a1], rows: [a1.row], items: [ask, done], spans: [sp('a1', '14:00', '14:11', '14:11')] }), deps)
    const rail = host.querySelector<HTMLElement>('.tl-rail[data-ask="q1"]')!
    expect([rail.style.left, rail.style.width, rail.dataset.from]).toEqual(['0%', '100%', String(at('14:30'))])
    expect(host.querySelector<HTMLElement>('.tl-row')!.dataset.state).toBe('waiting')
    expect(host.querySelector<HTMLElement>(`.tl-mark[data-mark="done"][data-at="${at('14:45')}"]`)!.style.left).toBe('50%')
    expect(host.querySelector('.tl-wait')!.textContent).toBe(`Stopped ${clockTime(at('14:11'))} to ask you · 49m`)
    expect(host.querySelector('.tl-wait-since')!.textContent).toBe(' · 49m')
  })

  it('says the empty line alone, and History unavailable on an error (L8)', () => {
    paintTimeline(host, model({ cards: [cardOf('k1', { base: 'idle' })] }), deps)
    expect([host.querySelector<HTMLElement>('.tl')!.hidden, host.querySelector('.tl-empty:not([hidden])')!.textContent]).toEqual([true, 'No agent work in the last 30 minutes'])
    paintTimeline(host, model({ spans: null, historyError: true }), deps)
    expect(host.querySelector('.tl-empty:not([hidden])')!.textContent).toBe('History unavailable')
  })

  it('widens the name column in All, names the other Mac and greys an offline one', () => {
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], spans: [sp('g1', '14:40', '14:59')], all: true, macName: () => 'studio', grey: () => true }), deps)
    expect([host.querySelector<HTMLElement>('.tl')!.dataset.all, host.querySelector('.tl-who')!.textContent, host.querySelector('.tl-row')!.classList.contains('mac-stale')]).toEqual(['true', 'garden · main · studio', true])
  })
})

describe('paintTimeline on a session page (L15, part 3)', () => {
  it('heads the lane with its solid time and turn, and lists the log outside the picture', () => {
    document.body.innerHTML = '<section class="sp-lane" hidden></section>'
    const lane = document.querySelector<HTMLElement>('.sp-lane')!
    const g = cardOf('g1', { row: rowOf('g1', { host_turn_at: iso('14:45'), host_idle_at: iso('14:30'), host_tool_at: iso('14:59:40') }) })
    paintTimeline(lane, buildTimeline({ view: 'session', nowMs, cards: [g], rows: [g.row], items: [], messages: null, spans: [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:52', '14:59')] } as never), deps)
    expect([lane.hidden, lane.querySelector('.sp-lane-head')!.textContent, lane.querySelector('.sp-turn')!.textContent]).toEqual([false, 'Working 22m of the last 30m. Turn running 15m', 'Turn running 15m'])
    expect([lane.querySelector('.tl-who'), lane.querySelector('.tl .tl-log')]).toEqual([null, null])
    const log = lane.querySelector<HTMLElement>('.tl-log')!
    expect([log.getAttribute('tabindex'), log.getAttribute('aria-label')]).toEqual(['0', 'Last 30 minutes'])
    expect([...log.querySelectorAll('.tl-log-label')].map((el) => el.textContent)).toEqual(['Weeding the beds', 'Weeding the beds'])
    expect([...log.querySelectorAll('.tl-log-length')].map((el) => el.textContent)).toEqual(['still open', '14m'])
  })

  it('draws the waiting line under the lane while the session asks (L7, part 3)', () => {
    document.body.innerHTML = '<section class="sp-lane" hidden></section>'
    const lane = document.querySelector<HTMLElement>('.sp-lane')!
    const ask = { id: 'q1', kind: 'question', title: 'Keep the old boxes?', session: 'a1', agent: 'copilot', created_at: iso('14:11'), status: 'open' }
    const a1 = cardOf('a1', { base: 'idle', agent: 'copilot', asks: [{ kind: 'item', item: ask }] })
    paintTimeline(lane, buildTimeline({ view: 'session', nowMs, cards: [a1], rows: [a1.row], items: [ask], messages: null, spans: [sp('a1', '14:00', '14:11', '14:11')] } as never), deps)
    expect(lane.querySelector('.tl .tl-wait')!.textContent).toBe(`Stopped ${clockTime(at('14:11'))} to ask you · 49m`)
  })

  it('says now under the now line, as Agents does', () => {
    document.body.innerHTML = '<section class="sp-lane" hidden></section>'
    const lane = document.querySelector<HTMLElement>('.sp-lane')!
    const g = cardOf('g1')
    paintTimeline(lane, buildTimeline({ view: 'session', nowMs, cards: [g], rows: [g.row], items: [], messages: null, spans: [sp('g1', '14:52', '14:59')] } as never), deps)
    expect([...lane.querySelectorAll('.tl-ticks span')].map((s) => s.textContent)).toEqual(['30m ago', '20m', '10m', 'now'])
    const word = lane.querySelector<HTMLElement>('.tl-tick-now')!
    expect([word.style.left, word.closest('.tl-axis')!.getAttribute('aria-hidden')]).toEqual(['100%', 'true'])
  })
})

describe('installTimelineHover (spec 4.3)', () => {
  const rect = (left: number, top: number, w: number, h: number) => ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h }) as DOMRect
  const over = (el: HTMLElement, pointerType = 'mouse') => {
    const event = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    el.dispatchEvent(event)
  }
  it("shows the claim's card above the pill, below it when it would cover the head, clamps it, and never opens on touch", () => {
    paintTimeline(host, twoPills(), deps)
    let avoid = 0
    let floor = 1000
    installTimelineHover(host, { avoid: () => avoid, floor: () => floor })
    const card = document.querySelector<HTMLElement>('.tl-hover')!
    Object.defineProperty(card, 'getBoundingClientRect', { value: () => rect(0, 0, 280, 90) })
    const pill = host.querySelector<HTMLElement>('.tl-pill')!
    Object.defineProperty(pill, 'getBoundingClientRect', { configurable: true, value: () => rect(300, 400, 200, 24) })
    over(pill, 'touch')
    expect(card.hidden).toBe(true)
    over(pill)
    expect([card.hidden, card.getAttribute('aria-hidden'), card.querySelector('.tl-hover-title')!.textContent, card.querySelector('.tl-hover-kind')!.textContent, card.style.left, card.style.top, pill.dataset.hover])
      .toEqual([false, 'true', 'Weeding the beds', 'Working', '356px', '300px', 'true'])
    pill.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: null }))
    expect([card.hidden, pill.hasAttribute('data-hover')]).toEqual([true, false])
    avoid = 350
    Object.defineProperty(pill, 'getBoundingClientRect', { configurable: true, value: () => rect(0, 400, 20, 24) })
    over(pill)
    expect([card.style.left, card.style.top, document.querySelectorAll('.tl-hover').length]).toEqual(['8px', '434px', 1])
    pill.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: null }))
    floor = 500
    over(pill)
    expect(card.style.top).toBe('402px')
  })
})

describe('the parts the width decides, and the rest of the hover (release 5, L-C)', () => {
  it('starts the live line under the running claim at most 40% in, or at the left when its sentence would get under 150 px', () => {
    const g = cardOf('g1', { row: rowOf('g1', { detail: 'Two beds left.', host_turn_at: iso('14:45'), host_tool_at: iso('14:59:40') }) })
    width = 1200
    paintTimeline(host, model({ cards: [g], rows: [g.row], spans: [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:52', '14:59')] }), deps)
    const live = host.querySelector<HTMLElement>('.tl-live')!
    // a margin, not a padding, so the line's box and its ground hold only the letters
    expect([live.textContent, live.querySelector('.tl-live-words')!.textContent, live.style.marginLeft, live.style.maxWidth, live.style.paddingLeft])
      .toEqual(['Two beds left. · turn running 15m · last tool use just now', ' · turn running 15m · last tool use just now', '40%', '60%', ''])
    width = 600
    for (const cb of resized) cb()
    expect([host.querySelector('.tl-live'), live.style.marginLeft, live.style.maxWidth]).toEqual([live, '0%', '100%'])
  })

  it("gives an answer in the gap its words beside its line only while the gap leaves 22 px to spare", () => {
    const answered = { id: 'q2', kind: 'question', title: 'Water the pears?', session: 'g1', agent: 'claude-code', created_at: iso('14:35'), status: 'resolved', reply: 'Yes', replied_at: iso('14:45') }
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], items: [answered], spans: [sp('g1', '14:30', '14:36', '14:36'), sp('g1', '14:50', '14:59')] }), deps)
    const mark = host.querySelector<HTMLElement>('.tl-mark[data-mark="answer"]')!
    // proof finding A: the words are no child of the 1 px line, they follow it in the row and start where it starts
    expect(mark.children).toHaveLength(0)
    const words = mark.nextElementSibling as HTMLElement
    expect([words.className, words.dataset.for, words.style.left]).toEqual(['tl-mark-words', `answer@${at('14:45')}`, '16.667%'])
    expect([mark.dataset.from, mark.dataset.at, mark.dataset.place, mark.style.left, words.hidden, words.textContent])
      .toEqual([String(at('14:35')), String(at('14:45')), 'gap', '16.667%', false, 'asked you · 10m'])
    width = 300
    for (const cb of resized) cb()
    expect([words.hidden, words.textContent]).toEqual([false, 'asked you'])
    width = 270
    for (const cb of resized) cb()
    expect(words.hidden).toBe(true)
  })

  it('gives an answer under its pill no words, since the pill holds the place above its line (proof finding B)', () => {
    const answered = { id: 'q2', kind: 'question', title: 'Water the pears?', session: 'g1', agent: 'claude-code', created_at: iso('14:35'), status: 'resolved', reply: 'Yes', replied_at: iso('14:45') }
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], items: [answered], spans: [sp('g1', '14:34', '14:59')] }), deps)
    const mark = host.querySelector<HTMLElement>('.tl-mark[data-mark="answer"]')!
    const words = mark.nextElementSibling as HTMLElement
    expect([mark.dataset.place, words.className, words.hidden]).toEqual(['under', 'tl-mark-words', true])
  })

  it("opens the answer's card from its words too", () => {
    const answered = { id: 'q2', kind: 'question', title: 'Water the pears?', session: 'g1', agent: 'claude-code', created_at: iso('14:35'), status: 'resolved', reply: 'Yes', replied_at: iso('14:45') }
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], items: [answered], spans: [sp('g1', '14:30', '14:36', '14:36'), sp('g1', '14:50', '14:59')] }), deps)
    installTimelineHover(host, { avoid: () => 0, floor: () => 1000 })
    const words = host.querySelector<HTMLElement>('.tl-mark-words')!
    const event = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: 'mouse' })
    words.dispatchEvent(event)
    const card = document.querySelector<HTMLElement>('.tl-hover')!
    expect([card.hidden, card.querySelector('.tl-hover-kind')!.textContent, card.querySelector('.tl-hover-title')!.textContent]).toEqual([false, 'Answered', 'Water the pears?'])
  })

  it("shows a tail's own card and rings its pill", () => {
    paintTimeline(host, model({ cards: [g1], rows: [g1.row], spans: [sp('g1', '14:30', '14:40', '14:55')] }), deps)
    installTimelineHover(host, { avoid: () => 0, floor: () => 1000 })
    const tail = host.querySelector<HTMLElement>('.tl-tail')!
    const event = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: 'mouse' })
    tail.dispatchEvent(event)
    const card = document.querySelector<HTMLElement>('.tl-hover')!
    expect([card.hidden, card.querySelector('.tl-hover-kind')!.textContent, card.querySelector<HTMLElement>('.tl-hover-dot')!.dataset.dot, host.querySelector<HTMLElement>('.tl-pill')!.dataset.hover])
      .toEqual([false, 'Quiet', 'quiet', 'true'])
    expect(card.querySelector('.tl-hover-line')!.textContent).toBe(`No Agent Inbox call since ${clockTime(at('14:40'))}.`)
  })

  it('measures with a hidden span in the host when no measure is given, and draws a stone swatch with no lane', () => {
    paintTimeline(host, twoPills(), { slotOf: () => '2', toolShape: () => null })
    expect(host.querySelectorAll('.tl-measure[aria-hidden="true"]')).toHaveLength(1)
    expect(host.querySelector('.tl-who svg circle')).not.toBeNull()
    paintTimeline(host, model({ nowMs: nowMs + 3_600_000 }), deps)
    expect([...host.querySelectorAll<HTMLElement>('.tl-swatches i')].map((i) => i.dataset.slot ?? null)).toEqual([null])
  })

  it('keeps the session lane free of the name, the live line and the quiet count', () => {
    document.body.innerHTML = '<section class="sp-lane" hidden></section>'
    const lane = document.querySelector<HTMLElement>('.sp-lane')!
    const g = cardOf('g1', { row: rowOf('g1', { detail: 'Two beds left.', host_turn_at: iso('14:45') }) })
    paintTimeline(lane, buildTimeline({ view: 'session', nowMs, cards: [g], rows: [g.row], items: [], messages: null, spans: [sp('g1', '14:52', '14:59')] } as never), deps)
    expect([lane.querySelector('.tl-head'), lane.querySelector('.tl-live'), lane.querySelector('.tl-quiet'), lane.querySelector<HTMLElement>('.tl')!.dataset.view])
      .toEqual([null, null, null, 'session'])
    expect(lane.querySelector<HTMLElement>('.tl-log-row[data-kind="solid"] i')!.dataset.slot).toBe('1')
  })
})

describe('the painter and hover over many paints (release 5, L-C)', () => {
  const rect = (left: number, top: number, w: number, h: number) => ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h }) as DOMRect
  const over = (el: HTMLElement) => {
    const event = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: 'mouse' })
    el.dispatchEvent(event)
  }
  const hoverDeps = { avoid: () => 0, floor: () => 2000 }

  it('keeps one hover card and one resize observer per host however often it is painted', () => {
    for (let i = 0; i < 10; i += 1) {
      paintTimeline(host, model({ nowMs: nowMs + i * 60_000, cards: [g1], rows: [g1.row], spans: [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:52', '14:59')] }), deps)
      installTimelineHover(host, hoverDeps)
    }
    expect([document.querySelectorAll('.tl-hover').length, resized.length]).toEqual([1, 1])
  })

  it('hides the card when a repaint takes its pill away', () => {
    paintTimeline(host, twoPills(), deps)
    installTimelineHover(host, hoverDeps)
    const pill = host.querySelector<HTMLElement>('.tl-pill')!
    over(pill)
    const card = document.querySelector<HTMLElement>('.tl-hover')!
    expect(card.hidden).toBe(false)
    paintTimeline(host, model({ nowMs: nowMs + 60_000, cards: [g1], rows: [g1.row], spans: [sp('g1', '14:52', '14:59')] }), deps)
    expect([pill.isConnected, card.hidden]).toEqual([false, true])
  })

  it('keeps the card inside the right edge', () => {
    paintTimeline(host, twoPills(), deps)
    installTimelineHover(host, hoverDeps)
    const card = document.querySelector<HTMLElement>('.tl-hover')!
    Object.defineProperty(card, 'getBoundingClientRect', { value: () => rect(0, 0, 280, 90) })
    const pill = host.querySelector<HTMLElement>('.tl-pill')!
    Object.defineProperty(pill, 'getBoundingClientRect', { configurable: true, value: () => rect(1100, 400, 100, 24) })
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
    try {
      over(pill)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    }
    expect(card.style.left).toBe('708px')
  })

  it("names a live pill's helpers, and gives the live line no separator without a sentence", () => {
    const children = [{ name: 'a', doing: 'x', state: 'working' }, { name: 'b', doing: 'y', state: 'working' }]
    const g = cardOf('g1', { children, row: rowOf('g1', { host_turn_at: iso('14:45'), host_tool_at: iso('14:59:40') }) })
    paintTimeline(host, model({ cards: [g], rows: [g.row], spans: [sp('g1', '14:52', '14:59')] }), deps)
    const helpers = host.querySelector<HTMLElement>('.tl-helpers')!
    expect([helpers.hidden, helpers.textContent]).toEqual([false, '2 helpers'])
    expect(host.querySelector('.tl-live')!.textContent).toBe('turn running 15m · last tool use just now')
  })

  it('opens the "Task not reported" card', () => {
    const g = cardOf('g1', { unreported: true, row: rowOf('g1', { host_turn_at: iso('14:50') }) })
    paintTimeline(host, model({ cards: [g], rows: [g.row] }), deps)
    installTimelineHover(host, hoverDeps)
    over(host.querySelector<HTMLElement>('.tl-pill')!)
    const card = document.querySelector<HTMLElement>('.tl-hover')!
    expect([card.hidden, card.querySelector('.tl-hover-title')!.textContent, card.querySelector('.tl-hover-kind')!.textContent])
      .toEqual([false, 'Task not reported', 'Working'])
    expect([...card.querySelectorAll('.tl-hover-meta')].map((p) => p.textContent)).toEqual([`since ${clockTime(at('14:50'))} · 10m so far`, 'garden · main · This Mac'])
  })

  it("removes the session log's rows when the log grows shorter", () => {
    document.body.innerHTML = '<section class="sp-lane" hidden></section>'
    const lane = document.querySelector<HTMLElement>('.sp-lane')!
    const done = { id: 'd1', kind: 'done', title: 'Beds dug', session: 'g1', agent: 'claude-code', created_at: iso('14:48'), handoff: null, status: 'open' }
    const page = (more: Record<string, unknown>) => buildTimeline({ view: 'session', nowMs, cards: [g1], rows: [g1.row], items: [], messages: null, spans: [], ...more } as never)
    paintTimeline(lane, page({ items: [done], spans: [sp('g1', '14:34', '14:48', '14:48'), sp('g1', '14:52', '14:59')] }), deps)
    expect(lane.querySelectorAll('.tl-log-row')).toHaveLength(3)
    paintTimeline(lane, page({ spans: [sp('g1', '14:52', '14:59')] }), deps)
    expect([...lane.querySelectorAll<HTMLElement>('.tl-log-row')].map((li) => li.dataset.kind)).toEqual(['solid'])
  })
})
