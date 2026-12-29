// @vitest-environment jsdom
// test/look-proof-readback.test.ts: the proof tool's readback (scripts/look-proof/readback.mjs): the strip's problems
// as a pure check on what the page read, the step's call into the page, and the in-page reader on a small strip.
// Fast: no Chrome, so it runs without AGENT_INBOX_LOOK_PROOF.
import { describe, expect, it, vi } from 'vitest'
import { readStrip, readback, stripProblems } from '../scripts/look-proof/readback.mjs'

const box = (x: number) => ({ x, y: 860, width: 200, height: 32 })
const clean = () => ({
  sessions: ['g1', 'k1'], launches: [], slot: { x: 64, y: 852, width: 1376, height: 48 }, count: '1',
  more: { hidden: true, text: '' },
  items: [
    { key: 'g1', asking: false, working: true, hidden: false, mark: false, box: box(200) },
    { key: 'k1', asking: true, working: false, hidden: false, mark: true, box: box(420) },
  ],
})

describe('stripProblems (release 5, P2)', () => {
  it('passes a strip that matches the routes', () => expect(stripProblems(clean())).toEqual([]))
  it('names each mismatch', () => {
    const r = clean()
    r.items.push({ ...r.items[0]!, box: box(640) })
    r.items.push({ key: 'zz', asking: false, working: true, hidden: true, mark: false, box: box(0) })
    r.items[1]!.mark = false
    r.items[0]!.box = box(1400)
    r.count = '3'
    expect(stripProblems(r)).toEqual([
      'strip item g1 lies outside the strip',
      'strip item k1 is asking with no "asking you" mark',
      'strip item g1 shows twice',
      'strip item zz is not a listed session',
      'strip-more reads "" with 1 hidden',
    ])
    // three working items (g1 twice and zz) and a count of 3: no count line
  })
  it('wants +N working for N hidden items, and no button with none hidden', () => {
    const r = clean()
    r.items[0]!.hidden = true
    r.more = { hidden: false, text: '+1 working' }
    expect(stripProblems(r)).toEqual([])
    expect(stripProblems({ ...clean(), more: { hidden: false, text: '+1 working' } })).toEqual(['strip-more shows with no item hidden'])
  })
  it('names a count that differs from the working items', () => {
    expect(stripProblems({ ...clean(), count: '2' })).toEqual(['the strip says 2 working, but it holds 1 working items'])
  })
  it('names an "asking you" mark on an item that is not asking', () => {
    const r = clean()
    r.items[0]!.mark = true
    expect(stripProblems(r)).toEqual(['strip item g1 shows "asking you" but is not asking'])
  })
})

describe('readback', () => {
  it('reads the strip in the page and reports its problems', async () => {
    const calls: unknown[][] = []
    const page = { evaluate: async (...args: unknown[]) => { calls.push(args); return clean() } }
    expect(await readback(page as never, 'strip', '#agentSlot')).toEqual({ problems: [], mode: 'strip', selector: '#agentSlot', items: 2 })
    expect(calls).toEqual([[readStrip, '#agentSlot']])
  })

  it('readStrip takes the window first and reads the strip and the page’s own route', async () => {
    document.body.innerHTML = '<footer id="agentSlot"><button id="sessionsIndicator"><span class="si-k">1</span></button>'
      + '<div class="strip-items"><button class="ag" data-strip-session="g1" data-asking="false" data-working="true"><span class="ask-mark" hidden>asking you</span></button></div>'
      + '<button class="strip-more" hidden></button></footer>'
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify([{ session: 'g1' }])))
    const read = await readStrip({ document, fetch } as never, '#agentSlot')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0]![0])).toBe('/api/activity')
    expect(read).toMatchObject({
      sessions: ['g1'], launches: [], count: '1', more: { hidden: true, text: '' },
      items: [{ key: 'g1', asking: false, working: true, hidden: false, mark: false }],
    })
  })

  it('readStrip reads the launches route only while a launch item is drawn', async () => {
    document.body.innerHTML = '<footer id="agentSlot"><button id="sessionsIndicator"><span class="si-k">1</span></button>'
      + '<div class="strip-items"><button class="ag" data-strip-session="launch:x" data-asking="false" data-working="true"><span class="ask-mark" hidden>asking you</span></button></div>'
      + '<button class="strip-more" hidden></button></footer>'
    const fetch = vi.fn(async (url: string) =>
      new Response(JSON.stringify(url === '/api/launches' ? [{ id: 'x' }] : [{ session: 'g1' }])))
    const read = await readStrip({ document, fetch } as never, '#agentSlot')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(String(fetch.mock.calls[1]![0])).toBe('/api/launches')
    expect(read?.launches).toEqual(['launch:x'])
    expect(stripProblems(read!)).toEqual([])
  })
})
