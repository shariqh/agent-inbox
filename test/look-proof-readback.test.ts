// @vitest-environment jsdom
// test/look-proof-readback.test.ts: the proof tool's readback (scripts/look-proof/readback.mjs): the strip's problems
// as a pure check on what the page read, the step's call into the page, and the in-page reader on a small strip.
// Fast: no Chrome, so it runs without AGENT_INBOX_LOOK_PROOF.
import { describe, expect, it, vi } from 'vitest'
import { figureProblems, pillProblems, railProblems, readFigures, readPills, readRails, readStrip, readback, stripProblems } from '../scripts/look-proof/readback.mjs'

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
      'strip-more reads "" with 1 hidden working',
    ])
    // three working items (g1 twice and zz) and a count of 3: no count line
  })
  it('wants +N working for N hidden working items, and no button with none hidden or only a quiet one', () => {
    const r = clean()
    r.items[0]!.hidden = true
    r.more = { hidden: false, text: '+1 working' }
    expect(stripProblems(r)).toEqual([])
    expect(stripProblems({ ...clean(), more: { hidden: false, text: '+1 working' } })).toEqual(['strip-more shows with no working item hidden'])
    const quiet = clean()
    quiet.items[1]!.hidden = true
    expect(stripProblems(quiet)).toEqual([])
    quiet.more = { hidden: false, text: '+1 working' }
    expect(stripProblems(quiet)).toEqual(['strip-more shows with no working item hidden'])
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

describe('pillProblems, railProblems and figureProblems (release 5, P2)', () => {
  const now = Date.parse('2026-03-04T15:00:00Z')
  const win = 1_800_000
  const track = { x: 200, y: 100, width: 600, height: 34 }
  const iso = (ms: number) => new Date(ms).toISOString()
  const at = (min: number) => now - (30 - min) * 60_000   // minute min of the window
  const pill = (key: string, from: number, to: number, solidTo = to) => ({ key, row: 'session:g1', from, solidTo, to, track,
    box: { x: track.x + (from - (now - win)) / win * track.width, y: 105, width: (to - from) / win * track.width, height: 24 } })
  const spans = [{ session: 'g1', started_at: iso(at(4)), ended_at: iso(at(18)), effective_ended_at: null }, { session: 'g1', started_at: iso(at(22)), ended_at: null, effective_ended_at: null }]

  it('passes pills that match their spans', () => {
    expect(pillProblems({ now, win, spans, pills: [pill(`g1@${iso(at(4))}:0`, at(4), at(18)), pill(`g1@${iso(at(22))}:0`, at(22), now)] })).toEqual([])
  })
  it('names a pill with no span, past its end, misplaced or overlapping', () => {
    const late = pill(`g1@${iso(at(4))}:0`, at(4), at(21))
    const moved = { ...pill(`g1@${iso(at(22))}:0`, at(22), now), box: { ...pill('x', at(22), now).box, x: 600 } }
    expect(pillProblems({ now, win, spans, pills: [late, moved, pill('k1@2026-03-04T14:40:00.000Z:0', at(10), at(12))] })).toEqual([
      `pill g1@${iso(at(4))}:0 runs past its claim's end`,
      `pill g1@${iso(at(22))}:0 is drawn 40 px from its time`,
      'pill k1@2026-03-04T14:40:00.000Z:0 names no span in history',
      `pills g1@${iso(at(4))}:0 and k1@2026-03-04T14:40:00.000Z:0 overlap`,
      `pills g1@${iso(at(4))}:0 and g1@${iso(at(22))}:0 overlap`,
    ])
  })
  it('names a pill that starts before its claim, lies outside the window or has its solid end outside it, and leaves a "Task not reported" pill out of the span checks', () => {
    const early = pill(`g1@${iso(at(22))}:0`, at(20), now)
    const outside = pill(`g1@${iso(at(4))}:0`, at(4), at(18), at(19))
    const unreported = pill('unreported:g1', at(25), now + 120_000)
    expect(pillProblems({ now, win, spans, pills: [early, outside, unreported] })).toEqual([
      `pill g1@${iso(at(22))}:0 starts before its claim`,
      `pill g1@${iso(at(4))}:0 has its solid end outside the pill`,
      'pill unreported:g1 lies outside the window',
      `pills g1@${iso(at(22))}:0 and unreported:g1 overlap`,
    ])
  })
  it('names a rail for no open ask and an ask with a lane and no rail', () => {
    const rail = (ask: string, from: number) => ({ ask, row: 'session:k1', from, track, box: { x: track.x + (from - (now - win)) / win * 600, y: 131, width: 600 - (from - (now - win)) / win * 600, height: 2 } })
    const asks = [{ id: 'q1', session: 'k1', created_at: iso(now - 49 * 60_000) }, { id: 'q2', session: 'g1', created_at: iso(at(10)) }]
    expect(railProblems({ now, win, lanes: ['session:k1', 'session:g1'], asks, rails: [rail('q1', now - win)] })).toEqual(['ask q2 has a lane and no rail'])
    expect(railProblems({ now, win, lanes: ['session:k1'], asks: [], rails: [rail('q1', now - win)] })).toEqual(['rail q1 is not an open ask'])
  })
  it('names a rail that starts at the wrong time or stops short of now', () => {
    const asks = [{ id: 'q2', session: 'g1', created_at: iso(at(10)) }]
    const from = at(13)
    const box = { x: track.x + 13 / 30 * 600, y: 131, width: 17 / 30 * 600 - 5, height: 2 }
    expect(railProblems({ now, win, lanes: ['session:g1'], asks, rails: [{ ask: 'q2', row: 'session:g1', from, track, box }] })).toEqual([
      'rail q2 starts at the wrong time',
      'rail q2 does not reach now',
    ])
  })
  // C106: the asks are moved back, so a rail runs for minutes and its start and its end can be wrong apart
  const askedNine = [{ id: 'q1', session: 'k1', created_at: iso(at(21)) }]
  const xAt = (min: number) => track.x + (min / 30) * track.width
  const nine = { ask: 'q1', row: 'session:k1', from: at(21), track, box: { x: xAt(21), y: 131, width: (9 / 30) * 600, height: 2 } }
  it('passes a rail of nine minutes that starts at its ask and reaches now (C106)', () => {
    expect(railProblems({ now, win, lanes: ['session:k1'], asks: askedNine, rails: [nine] })).toEqual([])
  })
  it('names a long rail that stops short of now (C106)', () => {
    const short = { ...nine, box: { ...nine.box, width: (7 / 30) * 600 } }
    expect(railProblems({ now, win, lanes: ['session:k1'], asks: askedNine, rails: [short] })).toEqual(['rail q1 does not reach now'])
  })
  it('names a long rail that starts late, by its time or by its box (C106)', () => {
    // its time says minute 24, three minutes after the ask; box and time agree with each other, not with the ask
    const lateTime = { ...nine, from: at(24), box: { ...nine.box, x: xAt(24), width: (6 / 30) * 600 } }
    expect(railProblems({ now, win, lanes: ['session:k1'], asks: askedNine, rails: [lateTime] })).toEqual(['rail q1 starts at the wrong time'])
    // its time is right, but it is drawn from minute 23, 40 px late, and still reaches now
    const lateBox = { ...nine, box: { ...nine.box, x: xAt(23), width: (7 / 30) * 600 } }
    expect(railProblems({ now, win, lanes: ['session:k1'], asks: askedNine, rails: [lateBox] })).toEqual(['rail q1 is drawn 40 px from its time'])
  })
  it('readback gives each rail\'s length in px and in minutes (C106)', async () => {
    const page = { evaluate: async () => ({ now, win, lanes: ['session:k1'], asks: askedNine, rails: [nine] }) }
    expect(await readback(page as never, 'rails')).toEqual({
      problems: [], mode: 'rails', selector: '#agentsTimeline', items: 1, rails: [{ ask: 'q1', px: 180, minutes: 9 }],
    })
  })
  it('checks the time tile against its words, history and its parts', () => {
    const read = { checked: '24h', tiles: [{ figure: 'time', range: '24h', endMs: now, ms: 9_000_000, said: '2h 30m', word: '', sum: 7_800_000 }], history: 9_000_000, blocks: [{ share: 80, ms: 7_200_000 }, { share: 20, ms: 1_800_000 }], tools: [{ ms: 9_000_000 }] }
    expect(figureProblems(read)).toEqual([])
    expect(figureProblems({ ...read, checked: '7d', tiles: [{ ...read.tiles[0]!, said: '2h 20m', sum: 9_500_000 }], blocks: [{ share: 80, ms: 7_200_000 }] })).toEqual([
      'the time tile reads 24h while the page shows 7d',
      'the time tile says "2h 20m" for 9000000 ms',
      'project shares add to 80, not 100',
      'project blocks add to 7200000 ms, the tile 9000000',
      'the time chart sums 9500000 ms, more than the tile\'s 9000000',
    ])
  })
  it('names a time tile with no time outside an error, and a time tile whose history could not be read (PP-4)', () => {
    const tile = { figure: 'time', range: '24h', endMs: now, ms: null as number | null, said: '2h 30m', word: '', sum: null as number | null }
    const base = { checked: '24h', tiles: [tile], history: null as number | null, blocks: [], tools: [] }
    expect(figureProblems(base)).toEqual(['the time tile has no time and does not say "History unavailable"', 'history could not be read for the time tile'])
    // the error state: no time, the page says so, and history is not asked for the sums
    expect(figureProblems({ ...base, tiles: [{ ...tile, said: '', word: 'History unavailable' }] })).toEqual([])
    // a time tile with a time but no end or range to read history over
    expect(figureProblems({ ...base, tiles: [{ ...tile, ms: 9_000_000, endMs: null as unknown as number }], blocks: [{ share: 100, ms: 9_000_000 }], tools: [{ ms: 9_000_000 }] })).toEqual([
      'history could not be read for the time tile',
    ])
  })
  it('names a time tile far from history, tool segments that do not add up, and a tokens tile with no figure', () => {
    const tiles = [
      { figure: 'time', range: '7d', endMs: now, ms: 300_000, said: '5m', word: '', sum: null },
      { figure: 'tokens', range: '7d', endMs: now, ms: null, said: '', word: '', sum: null, tokensIn: '120' },
    ]
    expect(figureProblems({ checked: '7d', tiles, history: 5_700_000, blocks: [{ share: 100, ms: 300_000 }], tools: [{ ms: 200_000 }] })).toEqual([
      'the time tile counts 300000 ms, history gives 5700000 ms',
      'tool segments add to 200000 ms, the tile 300000',
      'the tokens tile shows no figure',
    ])
  })
})

describe('the live picture readers (release 5, P2)', () => {
  it('readback picks each mode\'s reader, with its own default selector', async () => {
    const calls: unknown[][] = []
    const page = { evaluate: async (...args: unknown[]) => { calls.push(args); return null } }
    for (const mode of ['pills', 'rails', 'figures'] as const) {
      expect(await readback(page as never, mode)).toEqual({ problems: [`nothing matches ${mode === 'figures' ? '#agentsStats' : '#agentsTimeline'}`], mode, selector: mode === 'figures' ? '#agentsStats' : '#agentsTimeline', items: 0 })
    }
    expect(await readback(page as never, 'strip')).toMatchObject({ selector: '#agentSlot' })
    expect(calls).toEqual([[readPills, '#agentsTimeline'], [readRails, '#agentsTimeline'], [readFigures, '#agentsStats'], [readStrip, '#agentSlot']])
    await expect(readback(page as never, 'tiles' as never)).rejects.toThrow('unknown readback mode tiles')
  })

  const timeline = (rows: string) => `<section id="agentsTimeline"><div class="tl" data-now="1772636400000" data-win="1800000">${rows}</div></section>`
  const json = (body: unknown) => new Response(JSON.stringify(body))

  it('readPills reads each pill with its row and track, and the spans of the window from history', async () => {
    document.body.innerHTML = timeline('<div class="tl-row" data-lane="session:g1"><div class="tl-track">'
      + '<div class="tl-pill" data-span="g1@2026-03-04T14:45:00.000Z:0" data-from="1772635500000" data-solid-to="1772636400000" data-to="1772636400000"></div></div></div>')
    const fetch = vi.fn(async (_url: string) => json([{ session: 'g1', started_at: '2026-03-04T14:45:00.000Z', ended_at: null, effective_ended_at: null, doing: 'x' }]))
    const read = await readPills({ document, fetch } as never, '#agentsTimeline')
    expect(String(fetch.mock.calls[0]![0])).toBe('/api/activity/history?since_ms=1772634600000')
    expect(read).toMatchObject({
      now: 1772636400000, win: 1800000,
      spans: [{ session: 'g1', started_at: '2026-03-04T14:45:00.000Z', ended_at: null, effective_ended_at: null }],
      pills: [{ key: 'g1@2026-03-04T14:45:00.000Z:0', row: 'session:g1', from: 1772635500000, solidTo: 1772636400000, to: 1772636400000 }],
    })
    expect(Object.keys(read!.spans[0]!).sort()).toEqual(['effective_ended_at', 'ended_at', 'session', 'started_at'])
    expect(await readPills({ document, fetch } as never, '#nothing')).toBeNull()
  })

  it('readRails keeps open asks only, and reads the boards only when a row rail is drawn', async () => {
    document.body.innerHTML = timeline('<div class="tl-row" data-lane="session:k1"><div class="tl-track">'
      + '<div class="tl-rail" data-ask="q1" data-from="1772635000000"></div><div class="tl-rail" data-ask="row:r1" data-from="1772635100000"></div></div></div>')
    const items = {
      // grouped by project, as src/group.ts groups them
      needsYou: [{ project: 'kitchen', items: [
        { id: 'q1', kind: 'question', status: 'open', reply: null, agent: 'copilot', session: 'k1', created_at: '2026-03-04T14:30:00.000Z' },
        { id: 'h1', kind: 'question', status: 'open', reply: null, agent: 'hook', session: 'k1', created_at: '2026-03-04T14:31:00.000Z' },
      ] }],
      notes: [],
      done: [{ id: 'q2', kind: 'question', status: 'open', reply: 'Yes', agent: 'copilot', session: 'k1', created_at: '2026-03-04T14:32:00.000Z' }],
      history: 3,
    }
    const boards = [{ session: 'k1', rows: [
      { id: 'r1', status: 'blocked', created_at: '2026-03-04T14:20:00.000Z', action_started_at: '2026-03-04T14:33:00.000Z', updated_at: '2026-03-04T14:59:00.000Z' },
      { id: 'r2', status: 'done', created_at: '2026-03-04T14:21:00.000Z' },
    ] }]
    const fetch = vi.fn(async (url: string) => json(url === '/api/boards' ? boards : items))
    const read = await readRails({ document, fetch } as never, '#agentsTimeline')
    expect(fetch.mock.calls.map((c) => String(c[0]))).toEqual(['/api/items', '/api/boards'])
    expect(read).toMatchObject({
      now: 1772636400000, win: 1800000, lanes: ['session:k1'],
      asks: [
        { id: 'q1', session: 'k1', created_at: '2026-03-04T14:30:00.000Z' },
        { id: 'row:r1', session: 'k1', created_at: '2026-03-04T14:33:00.000Z' },
      ],
      rails: [{ ask: 'q1', row: 'session:k1', from: 1772635000000 }, { ask: 'row:r1', row: 'session:k1', from: 1772635100000 }],
    })
    document.querySelector('[data-ask="row:r1"]')!.remove()
    fetch.mockClear()
    expect((await readRails({ document, fetch } as never, '#agentsTimeline'))?.asks).toEqual([{ id: 'q1', session: 'k1', created_at: '2026-03-04T14:30:00.000Z' }])
    expect(fetch.mock.calls.map((c) => String(c[0]))).toEqual(['/api/items'])
  })

  it('readFigures reads each tile, the checked range and the panel, and sums history over the time tile\'s range', async () => {
    const end = 1772636400000
    document.body.innerHTML = '<div id="agentsRange"><button data-range="24h" aria-checked="false"></button><button data-range="7d" aria-checked="true"></button></div>'
      + `<section id="agentsStats"><div class="stat" data-figure="time" data-range="7d" data-end-ms="${end}" data-ms="5400000"><svg class="stat-chart" data-sum="5000000"></svg>`
      + '<div class="stat-figure"><span class="visually-hidden">1h 30m</span></div></div>'
      + '<div class="stat" data-figure="sessions" data-range="7d" data-end-ms="1772636400000" data-working="1"><svg class="stat-chart" data-sum="4" hidden></svg>'
      + '<div class="stat-figure"><span class="visually-hidden">1 working</span></div></div></section>'
      + '<section id="agentsUsage"><div class="ap-block" data-project="attic" data-share="100" data-ms="5400000"></div><i class="at-seg" data-ms="5400000"></i></section>'
    const fetch = vi.fn(async (_url: string) => json([
      { project: 'attic', session: 'a', started_at: new Date(end - 2 * 86_400_000).toISOString(), ended_at: new Date(end - 2 * 86_400_000 + 3_600_000).toISOString(), effective_ended_at: null },
      { project: 'garden', session: 'g', started_at: new Date(end - 1_800_000).toISOString(), ended_at: null, effective_ended_at: null },
      { project: 'cellar', session: 'c', started_at: new Date(end - 8 * 86_400_000).toISOString(), ended_at: new Date(end - 8 * 86_400_000 + 600_000).toISOString(), effective_ended_at: null },
    ]))
    const read = await readFigures({ document, fetch } as never, '#agentsStats')
    expect(String(fetch.mock.calls[0]![0])).toBe(`/api/activity/history?since_ms=${end - 604_800_000}`)
    expect(read).toEqual({
      checked: '7d',
      tiles: [
        { figure: 'time', range: '7d', endMs: end, ms: 5_400_000, said: '1h 30m', word: '', sum: 5_000_000, tokensIn: null },
        { figure: 'sessions', range: '7d', endMs: end, ms: null, said: '1 working', word: '', sum: null, tokensIn: null },
      ],
      history: 3_600_000 + 1_800_000,
      blocks: [{ share: 100, ms: 5_400_000 }],
      tools: [{ ms: 5_400_000 }],
    })
    expect(figureProblems(read!)).toEqual([])
  })

  it('readFigures reads the tiles and the panel from one paint, though the page repaints while history is fetched', async () => {
    const end = 1772636400000
    const page = (ms: number, range: string) => `<div id="agentsRange"><button data-range="${range}" aria-checked="true"></button></div>`
      + `<section id="agentsStats"><div class="stat" data-figure="time" data-range="${range}" data-end-ms="${end}" data-ms="${ms}">`
      + '<div class="stat-figure"><span class="visually-hidden">6m</span></div></div></section>'
      + `<section id="agentsUsage"><div class="ap-block" data-project="garden" data-share="100" data-ms="${ms}"></div><i class="at-seg" data-ms="${ms}"></i></section>`
    document.body.innerHTML = page(370_563, '24h')
    // the page paints again, a moment later and at another range, before the history answers
    const fetch = vi.fn(async (_url: string) => {
      document.body.innerHTML = page(370_771, '7d')
      return json([{ project: 'garden', session: 'g', started_at: new Date(end - 370_563).toISOString(), ended_at: null, effective_ended_at: null }])
    })
    const read = await readFigures({ document, fetch } as never, '#agentsStats')
    expect(read).toMatchObject({ checked: '24h', tiles: [{ figure: 'time', range: '24h', ms: 370_563 }], blocks: [{ share: 100, ms: 370_563 }], tools: [{ ms: 370_563 }] })
    expect(figureProblems(read!)).toEqual([])
  })

  it('readPills and readRails read the timeline from one paint, though it moves on a minute while they wait', async () => {
    const first = 1772636400000
    const paint = (now: number, lane: string) => {
      const tl = document.querySelector('.tl')!
      tl.setAttribute('data-now', String(now))
      tl.querySelector('.tl-row')!.setAttribute('data-lane', lane)
      const pill = tl.querySelector('.tl-pill')!
      pill.setAttribute('data-from', String(now - 900_000))
      pill.setAttribute('data-solid-to', String(now))
      pill.setAttribute('data-to', String(now))
      tl.querySelector('.tl-rail')!.setAttribute('data-from', String(now - 600_000))
    }
    document.body.innerHTML = timeline('<div class="tl-row"><div class="tl-track"><div class="tl-pill" data-span="g1@x:0"></div><div class="tl-rail" data-ask="q1"></div></div></div>')
    // the page keeps its nodes and paints them again, a minute on, before the fetch answers
    const repaint = vi.fn(async (_url: string) => { paint(first + 60_000, 'session:later'); return json([]) })
    paint(first, 'session:g1')
    expect(await readPills({ document, fetch: repaint } as never, '#agentsTimeline')).toMatchObject({ now: first, pills: [{ row: 'session:g1', from: first - 900_000, solidTo: first, to: first }] })
    paint(first, 'session:g1')
    expect(await readRails({ document, fetch: repaint } as never, '#agentsTimeline')).toMatchObject({ now: first, lanes: ['session:g1'], rails: [{ ask: 'q1', from: first - 600_000, row: 'session:g1' }] })
  })
})
