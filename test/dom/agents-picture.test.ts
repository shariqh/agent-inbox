// @vitest-environment jsdom
// Release 5 (C2): the live picture on Agents and on a session page, through the app's own render paths (L11).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { endActivity, insertItem, recordActivityCall, recordHostEvent, sendSessionMessage, touchActivity, upsertActivity } from '../../src/store.js'
import { T0, advanceClock, bootApp, click, freshDb, pollTick, settle, useDomTest } from './harness.js'

useDomTest()
let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const MIN = 60_000
const G = { project: 'garden', stream: 'main', agent: 'claude-code' } as const
const open = () => (db = freshDb())
// a call at `atMs` is the claim's last sign of life (L2); Claude Code's grace is 3 minutes
function call(d: Database.Database, session: string, atMs: number): void {
  vi.setSystemTime(atMs)
  recordActivityCall(d, session)
}
function claim(d: Database.Database, session: string, startMs: number, doing = 'Weeding the beds', scope: Record<string, string> = {}): void {
  vi.setSystemTime(startMs)
  upsertActivity(d, { ...G, ...scope, session, doing })
}
// the server's heartbeat at `atMs`: a session that has not reported for 15 minutes is no longer listed, and moves no claim
function beat(d: Database.Database, session: string, atMs: number): void {
  vi.setSystemTime(atMs)
  touchActivity(d, session)
}
async function agents(): Promise<void> {
  click(document.querySelector('button.tab[data-tab="agents"]'))
  await settle()
}
const tl = () => document.querySelector<HTMLElement>('#agentsTimeline .tl')!
const pills = () => [...document.querySelectorAll<HTMLElement>('#agentsTimeline .tl-pill')]

describe('the live picture on Agents (release 5)', () => {
  it('draws a running claim, moves it once a minute and writes nothing between', async () => {
    const d = open()
    claim(d, 'g1', T0 - 10 * MIN)
    call(d, 'g1', T0 - MIN)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    expect(document.getElementById('agentsTimeline')!.hidden).toBe(false)
    // the faked clock moves with settle() and pollTick(), so expectations come from the painted now
    // the painter writes three decimals, which a browser (and jsdom) reads back without trailing zeros
    const left = (now: number) => `${Number((((T0 - 10 * MIN) - (now - 30 * MIN)) / (30 * MIN) * 100).toFixed(3))}%`
    const first = Number(tl().dataset.now)
    expect(first - T0).toBeLessThan(MIN)
    const pill = pills()[0]!
    expect([pill.style.left, pill.dataset.from]).toEqual([left(first), String(T0 - 10 * MIN)])
    const seen: MutationRecord[] = []
    const watch = new MutationObserver((records) => seen.push(...records))
    watch.observe(document.getElementById('agentsTimeline')!, { subtree: true, attributes: true, childList: true, characterData: true })
    advanceClock(20_000)
    await pollTick()
    seen.push(...watch.takeRecords())
    expect(seen).toHaveLength(0)
    advanceClock(40_000)
    await pollTick()
    watch.disconnect()
    const second = Number(tl().dataset.now)
    expect(second - first).toBeGreaterThanOrEqual(MIN)
    expect([pills()[0], pill.style.left]).toEqual([pill, left(second)])
  })

  it('keeps the picture still while a working agent calls inside the minute (C103)', async () => {
    const d = open()
    claim(d, 'g1', T0 - 10 * MIN)
    call(d, 'g1', T0 - MIN)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    const shape = () => ({ now: tl().dataset.now, pills: pills().map((pill) => [pill.dataset.span, pill.style.left, pill.style.width]) })
    const before = shape()
    const minute = Math.floor(Date.now() / MIN)
    // the app's now is the minute: the timeline's now is on it
    expect(Number(before.now) % MIN).toBe(0)
    advanceClock(20_000)
    // the working session makes a call, so the timeline's records change inside the minute
    call(d, 'g1', Date.now())
    await pollTick()
    expect(Math.floor(Date.now() / MIN)).toBe(minute)
    expect(shape()).toEqual(before)
    advanceClock(MIN)
    call(d, 'g1', Date.now())
    await pollTick()
    const after = shape()
    expect(Number(after.now) - Number(before.now)).toBe(MIN)
    // the same pill, one minute later: its start sits one minute nearer the left edge of the 30 minute window
    expect(after.pills.map((pill) => pill[0])).toEqual(before.pills.map((pill) => pill[0]))
    expect(after.pills[0]![1]).not.toBe(before.pills[0]![1])
  })

  it('keeps a held claim solid (L12)', async () => {
    const d = open()
    claim(d, 'g1', T0 - 25 * MIN)
    d.prepare('UPDATE activity SET claim_hold_until = ? WHERE session = ?').run(new Date(T0 + 30 * MIN).toISOString(), 'g1')
    beat(d, 'g1', T0 - MIN)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    const pill = pills()[0]!
    const now = tl().dataset.now
    expect([pill.dataset.solidTo, pill.dataset.to, pill.querySelector<HTMLElement>('.tl-tail')!.hidden]).toEqual([now, now, true])
  })

  it('draws "Task not reported" for a hook turn with no claim', async () => {
    const d = open()
    claim(d, 'g1', T0 - 60 * MIN)
    vi.setSystemTime(T0 - 5 * MIN)
    recordHostEvent(d, ['g1'], 'turn', T0 - 5 * MIN)
    beat(d, 'g1', T0 - MIN)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    const pill = document.querySelector<HTMLElement>('#agentsTimeline .tl-pill[data-span="unreported:g1"]')!
    // jsdom lays nothing out, so the track is 0 px wide and no label fits: the pill's times are what this test reads
    expect([pill.dataset.from, pill.dataset.solidTo, pill.dataset.to]).toEqual([String(T0 - 5 * MIN), tl().dataset.now, tl().dataset.now])
  })

  it('gives a hook ask no rail', async () => {
    const d = open()
    claim(d, 'g1', T0 - 5 * MIN)
    insertItem(d, { ...G, session: 'g1', agent: 'hook', kind: 'question', title: 'Allow the edit?' })
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    expect(pills()).toHaveLength(1)
    expect(document.querySelectorAll('#agentsTimeline .tl-rail')).toHaveLength(0)
  })

  it("marks a message not picked up, and paints the three tiles from the page's range", async () => {
    const d = open()
    claim(d, 'g1', T0 - 20 * MIN)
    d.prepare('UPDATE activity SET receives_messages = 1 WHERE session = ?').run('g1')
    // a message goes only to a session still listed
    beat(d, 'g1', T0 - 3 * MIN)
    vi.setSystemTime(T0 - 2 * MIN)
    expect(sendSessionMessage(d, { id: '00000000-0000-4000-8000-000000000001', session: 'g1', text: 'Check the hose' }).ok).toBe(true)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    expect(document.querySelector<HTMLElement>('#agentsTimeline .tl-mark[data-mark="message"]')!.dataset.at).toBe(String(T0 - 2 * MIN))
    const time = document.querySelector<HTMLElement>('#agentsStats .stat[data-figure="time"]')!
    expect([time.dataset.range, time.dataset.ms, time.querySelector('.stat-sub')!.textContent]).toEqual(['24h', String(Number(time.dataset.endMs) - (T0 - 20 * MIN)), 'This Mac, last 24 hours'])
    expect(document.querySelector('#agentsUsage .ap-block[data-project="garden"] .ap-share')!.textContent).toBe('100%')
  })

  it('follows the Period control on the tiles, and the lens on the tiles and the timeline (A8, F4)', async () => {
    const d = open()
    // a claim two days old, which only the 7-day range holds
    claim(d, 'o1', T0 - 2 * 24 * 60 * MIN)
    vi.setSystemTime(T0 - 2 * 24 * 60 * MIN + 20 * MIN)
    endActivity(d, 'o1')
    claim(d, 'g1', T0 - 10 * MIN)
    call(d, 'g1', T0 - MIN)
    claim(d, 'k1', T0 - 20 * MIN, 'Stacking the plates', { project: 'kitchen' })
    call(d, 'k1', T0 - MIN)
    // the project rail lists what the open items name
    insertItem(d, { ...G, session: 'g1', kind: 'question', title: 'Which bed first?' })
    insertItem(d, { ...G, project: 'kitchen', session: 'k1', kind: 'question', title: 'Which shelf first?' })
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    const time = () => document.querySelector<HTMLElement>('#agentsStats .stat[data-figure="time"]')!
    const sub = () => time().querySelector('.stat-sub')!.textContent
    expect([time().dataset.range, sub()]).toEqual(['24h', 'This Mac, last 24 hours'])
    const day = Number(time().dataset.ms)
    click(document.querySelector('#agentsRange [data-range="7d"]'))
    await settle()
    expect([time().dataset.range, sub()]).toEqual(['7d', 'This Mac, last 7 days'])
    expect(Number(time().dataset.ms) - day).toBeGreaterThanOrEqual(20 * MIN)
    expect(Number(time().dataset.ms) - day).toBeLessThan(21 * MIN)
    expect(document.querySelectorAll('#agentsTimeline .tl-row')).toHaveLength(2)
    click(document.querySelector('#rail .rail-tab[data-project="kitchen"]'))
    await settle()
    expect(sub()).toBe('kitchen, last 7 days')
    expect([...document.querySelectorAll<HTMLElement>('#agentsTimeline .tl-pill')].map((p) => p.dataset.span!.split('@')[0])).toEqual(['k1'])
    expect([...document.querySelectorAll<HTMLElement>('#agentsTimeline .tl-row')].map((row) => row.dataset.lane)).toEqual(['session:k1'])
    expect(document.querySelector<HTMLElement>('#agentsStats .stat[data-figure="sessions"]')!.dataset.working).toBe('1')
  })

  it("moves Today's legend into its head and keeps no total, sum or tools line (A5)", async () => {
    const d = open()
    claim(d, 'g1', T0 - 20 * MIN)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    expect(document.querySelector('.dashboard-activity .dashboard-card-head .dash-ribbon-legend')).not.toBeNull()
    expect(document.querySelectorAll('.dashboard-activity-total, .dash-ribbon-sum, .dash-ribbon-tools')).toHaveLength(0)
  })
})

describe("the session page's lane (part 3)", () => {
  it('draws the lane, its head and its log, and Tab reaches the log', async () => {
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN)
    call(d, 'g1', T0 - 12 * MIN)
    endActivity(d, 'g1')
    claim(d, 'g1', T0 - 8 * MIN, 'Pick pears')
    call(d, 'g1', T0 - MIN)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    click(document.querySelector('.strip-items .ag'))
    await settle()
    const lane = document.querySelector<HTMLElement>('#dashFocus .sp-lane')!
    expect([lane.hidden, lane.querySelector('.sp-lane-head')!.firstChild!.textContent]).toEqual([false, 'Working 12m of the last 30m'])
    expect([...lane.querySelectorAll('.tl-log-label')].map((el) => el.textContent)).toEqual(['Pick pears', 'Weeding the beds'])
    expect(lane.querySelector('.tl-log')!.getAttribute('tabindex')).toBe('0')
  })

  it("keeps the lane still while the session calls inside the minute, and moves it a minute later (C103)", async () => {
    const d = open()
    claim(d, 'g1', T0 - 10 * MIN)
    call(d, 'g1', T0 - MIN)
    vi.setSystemTime(T0)
    await bootApp(d)
    await agents()
    click(document.querySelector('.strip-items .ag'))
    await settle()
    const lane = () => document.querySelector<HTMLElement>('#dashFocus .sp-lane')!
    const shape = () => ({ now: lane().querySelector<HTMLElement>('.tl')!.dataset.now, pills: [...lane().querySelectorAll<HTMLElement>('.tl-pill')].map((pill) => [pill.style.left, pill.style.width]) })
    const before = shape()
    expect(before.pills).toHaveLength(1)
    const minute = Math.floor(Date.now() / MIN)
    advanceClock(20_000)
    call(d, 'g1', Date.now())
    await pollTick()
    expect(Math.floor(Date.now() / MIN)).toBe(minute)
    expect(shape()).toEqual(before)
    advanceClock(MIN)
    call(d, 'g1', Date.now())
    await pollTick()
    expect(Number(shape().now) - Number(before.now)).toBe(MIN)
    expect(shape().pills[0]![0]).not.toBe(before.pills[0]![0])
  })
})
