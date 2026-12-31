// @vitest-environment jsdom
// Release 6, pull request 5: "Agents, last 30 minutes" under the ask (H1, H3-H5, H9, P5)
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { agentTimeSeries } from '../../public/dash-tokens.js'
import { HOME_ROWS, homeLineBudget } from '../../public/timeline.js'
import { endActivity, getBoard, getItem, insertItem, listActivitySpans, recordActivityCall, touchActivity, upsertActivity, upsertBoard } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { scratchDir } from '../scratch.js'
import { freshDb as allDb, session } from '../all-fixtures.js'
import { advanceClock, attachStylesheet, bootApp, click, freshDb, holdPast, pollTick, settle, setViewport, showAgents, T0, useDomTest } from './harness.js'
import { bootAll, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges() // removes the All, guest and other-Mac bridges after each test

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  vi.restoreAllMocks()
  document.head.querySelectorAll('style').forEach((style) => style.remove())
})

const MIN = 60_000
const G = { project: 'garden', stream: 'main', agent: 'claude-code' } as const
const open = () => (db = freshDb())
// a call at `atMs` is the claim's last sign of life; Claude Code's grace is 3 minutes
function call(d: Database.Database, session: string, atMs: number): void {
  vi.setSystemTime(atMs)
  recordActivityCall(d, session)
}
function claim(d: Database.Database, session: string, startMs: number, doing = 'Weeding the beds', scope: Record<string, string> = {}): void {
  vi.setSystemTime(startMs)
  upsertActivity(d, { ...G, ...scope, session, doing })
}
function question(d: Database.Database, title: string, extra: Record<string, unknown> = {}): string {
  advanceClock()
  return insertItem(d, { ...G, kind: 'question', title, ...extra })
}
const readRepo = (path: string) => readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8')

const section = () => document.getElementById('homeTimeline')!
const rowsOf = () => [...section().querySelectorAll<HTMLElement>('.tl-row')]
// jsdom lays nothing out, so a lane's box is what the stage's row heights give it: its top is the heights of the lanes
// above, its height the stage's row plus 6 px when it is tall; the timeline's own box is its stage, band and live line
const boxesOf = () => {
  const tight = section().dataset.stage === 'tight'
  const row = tight ? HOME_ROWS.tight : HOME_ROWS.full
  let top = 0
  // Tight hides the quiet rows its head folds away, unless one holds an answer its agent has not picked up
  const lanes = rowsOf().filter((el) => !tight || el.dataset.state !== 'quiet' || el.dataset.held === 'true').map((el) => {
    const height = row + (el.dataset.tall === 'true' ? HOME_ROWS.tall : 0) + (el.querySelector('.tl-live') && section().dataset.live === 'true' ? HOME_ROWS.live : 0)
    const box = { lane: el.dataset.lane, top, height }
    top += height
    return box
  })
  return { lanes, box: [section().dataset.stage, section().dataset.band, section().dataset.live, top] }
}

// garden and kitchen work and each asks (two waiting lanes, each with a rail, so tall); orchard ended 20 minutes ago
// (a lane with no card: quiet); cellar is listed and idle with nothing in the window (the quiet line's one session)
function seedWork(d: Database.Database) {
  claim(d, 'c1', T0 - 70 * MIN, 'Racking the wine', { project: 'cellar' })
  call(d, 'c1', T0 - 65 * MIN)                 // its claim goes cold at T0 - 35: solid 5 minutes, all before the window
  claim(d, 'o1', T0 - 25 * MIN, 'Picking pears', { project: 'orchard' })
  call(d, 'o1', T0 - 20 * MIN)
  endActivity(d, 'o1')                          // solid 5 minutes; no activity row is listed after an end
  claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
  claim(d, 'k1', T0 - 12 * MIN, 'Sorting the spice rack', { project: 'kitchen' })
  call(d, 'g1', T0 - 2 * MIN)                   // under Claude Code's 3 minutes of grace: solid to now, 16 minutes
  call(d, 'k1', T0 - MIN)                       // solid to now, 12 minutes
  vi.setSystemTime(T0 - MIN)
  touchActivity(d, 'c1')                        // keeps cellar listed (15 minutes) without a call
  const soil = question(d, 'Which soil for the beds?', { session: 'g1', project: 'garden', options: [{ label: 'Loam' }, { label: 'Clay' }] })
  const jars = question(d, 'Label the jars by date?', { session: 'k1', project: 'kitchen', options: [{ label: 'Yes' }, { label: 'No' }] })
  vi.setSystemTime(T0)
  return { soil, jars }
}

async function homeWithWork() {
  const d = open()
  const asks = seedWork(d)
  await bootApp(d)
  return { d, ...asks }
}

// test/dom/guest-controls.test.ts's boot: a guest of `scope`, or with `scope` undefined the owner's other Mac, over d
async function bootHub(d: Database.Database, scope: string[] | undefined) {
  const answer = { mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: { available: async () => ({ open: false }), connection: async () => ({ ...answer }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
  })
  const viewer = createViewer(d, { agentHome: scratchDir('home-timeline-home-'), ...(scope ? { scope, guestOf: () => ({ login: 'owner@example.com', name: null, projects: scope, agents: [] }) } : {}) })
  await bootApp(d, { interceptFetch: async (input, init) => await viewer.request(String(input), init) })
  await pollTick()
  await settle()
}

describe('the Home timeline (H1)', () => {
  it('sits after the list in Needs you, titled, with one row per lane in the home view', async () => {
    await homeWithWork()
    const list = document.getElementById('needsYouList')!
    expect(section().parentElement?.id).toBe('needsYou')
    expect(list.nextElementSibling).toBe(section())
    expect(section().getAttribute('aria-label')).toBe('Agents, last 30 minutes')
    expect(section().querySelector('.tl-head h3')?.textContent).toBe('Agents, last 30 minutes')
    expect(section().querySelector('.tl')?.getAttribute('data-view')).toBe('home')
    // a lane with a rail is 'waiting'; lanes go working, then waiting, then quiet
    expect(rowsOf().map((row) => row.dataset.state)).toEqual(['waiting', 'waiting', 'quiet'])
    expect(rowsOf().map((row) => row.dataset.lane).sort()).toEqual(['session:g1', 'session:k1', 'span:o1'])
    expect(rowsOf().at(-1)?.dataset.lane).toBe('span:o1')
  })

  it('keeps one node per lane across polls and a forced frame, and writes nothing when nothing changed', async () => {
    await homeWithWork()
    const before = rowsOf()
    const seen: MutationRecord[] = []
    const watch = new MutationObserver((records) => seen.push(...records))
    watch.observe(section(), { subtree: true, childList: true, attributes: true, characterData: true })
    // the forced frame: pull request 2's resize listener re-renders Home, so renderDashboardAmbient paints the same model
    const list: MutationRecord[] = []
    const listWatch = new MutationObserver((records) => list.push(...records))
    listWatch.observe(document.getElementById('needsYouList')!, { subtree: true, childList: true, attributes: true })
    await pollTick()
    await pollTick()
    window.dispatchEvent(new Event('resize'))
    await settle()
    await pollTick()
    watch.disconnect()
    listWatch.disconnect()
    expect(list.length, 'the frame repainted').toBeGreaterThan(0)
    expect(rowsOf().every((row, i) => row === before[i])).toBe(true)
    expect(seen).toEqual([])
  })

  it('is never rebuilt by renderNeedsYou: answering the front ask keeps the section and its rows', async () => {
    const { soil } = await homeWithWork()
    const host = section()
    const before = rowsOf()
    click(document.querySelector(`#needsYouList .nrow[data-card-id="${soil}"] .opt-pill`) ?? document.querySelector('#needsYouList .nrow-card .opt-pill'))
    await settle()
    expect(section()).toBe(host)
    // an answer moves no lane: every row keeps its node and its place
    expect(rowsOf()).toEqual(before)
  })

  it('never grows the box on an answer: the answered lane turns working, and its live line waits for a refit (T24)', async () => {
    const { soil } = await homeWithWork()
    const box = () => [section().dataset.stage, section().dataset.band, section().dataset.live]
    // two tall waiting lanes and a quiet one: no lane works, so the first paint picks Full with band and no live line
    expect(box()).toEqual(['full', 'true', 'false'])
    click(document.querySelector(`#needsYouList .nrow[data-card-id="${soil}"] .opt-pill`) ?? document.querySelector('#needsYouList .nrow-card .opt-pill'))
    await settle()
    // garden's rail left with its ask, so it is the first working lane and the model gives it a live line (+20 px);
    // the answer's frame is forced (reloadAndPaint), and a paint never loosens, so the box keeps its height
    expect(section().querySelector<HTMLElement>('.tl-row[data-lane="session:g1"]')?.dataset.state).toBe('working')
    expect(box(), 'the answer’s frame').toEqual(['full', 'true', 'false'])
    await pollTick()
    expect(box(), 'the poll after it').toEqual(['full', 'true', 'false'])
  })
})

describe('an answer moves no lane (H1, H3)', () => {
  const lanesOf = () => rowsOf().map((row) => row.dataset.lane)
  const pressFront = async () => {
    click(document.querySelector('#needsYouList .nrow-card .opt-pill'))
    await settle()
  }
  const bringToFront = async (id: string) => {
    click(document.querySelector(`#needsYouList .queue-list .nrow[data-card-id="${id}"] .nrow-title`))
    await settle()
  }

  it('keeps every lane’s box when the ask in front is answered, which is the lane drawn second', async () => {
    setViewport(1440)
    const { soil } = await homeWithWork()
    const before = boxesOf()
    expect(before.lanes.map((box) => box.lane)).toEqual(['session:k1', 'session:g1', 'span:o1'])
    click(document.querySelector(`#needsYouList .nrow[data-card-id="${soil}"] .opt-pill`) ?? document.querySelector('#needsYouList .nrow-card .opt-pill'))
    await settle()
    expect(rowsOf().find((row) => row.dataset.lane === 'session:g1')?.dataset.state).toBe('working')
    expect(boxesOf()).toEqual(before)
    await pollTick()
    expect(boxesOf(), 'the poll after it').toEqual(before)
  })

  it('keeps every lane’s box when a plan row’s ask is answered', async () => {
    setViewport(1440)
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    call(d, 'g1', T0 - 2 * MIN)
    claim(d, 'k1', T0 - 12 * MIN, 'Sorting the spice rack', { project: 'kitchen' })
    call(d, 'k1', T0 - MIN)
    const board = (project: string, session: string, label: string) => {
      advanceClock()
      upsertBoard(d, { ...G, project, session, title: `Plan for ${project}`, rows: [{ label, status: 'blocked', note: 'Pick one.', next_step: `${label}.`, action_owner: 'approval', impact: 'Unblocks it.', options: [{ label: 'Loam' }, { label: 'Clay' }] }] })
    }
    board('garden', 'g1', 'Pick the soil')
    board('kitchen', 'k1', 'Pick the jars')
    vi.setSystemTime(T0)
    await bootApp(d)
    const before = boxesOf()
    expect(before.lanes.map((box) => box.lane)).toEqual(['session:k1', 'session:g1'])
    expect(rowsOf().map((row) => row.dataset.state)).toEqual(['waiting', 'waiting'])
    // the ask in front is the kitchen's, the lane drawn first; bring the garden's, the lane drawn second, to the front
    click([...document.querySelectorAll('#needsYouList .queue-list .nrow .nrow-title')].at(-1))
    await settle()
    await pressFront()
    expect(rowsOf().find((row) => row.dataset.lane === 'session:g1')?.dataset.state).toBe('working')
    expect(boxesOf(), 'the press, under the Undo line').toEqual(before)
    await pollTick()
    expect(boxesOf(), 'the poll after it, still held').toEqual(before)
    await holdPast()
    await pollTick()
    expect(getBoard(d, 'garden', 'Plan for garden')?.rows[0]?.annotation, 'the answer sent').toBeTruthy()
    expect(boxesOf(), 'the answer sent').toEqual(before)
  })

  it('keeps the place of a working lane that asks', async () => {
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    claim(d, 'k1', T0 - 12 * MIN, 'Sorting the spice rack', { project: 'kitchen' })
    claim(d, 'o1', T0 - 10 * MIN, 'Picking pears', { project: 'orchard' })
    call(d, 'g1', T0 - 2 * MIN)
    call(d, 'k1', T0 - MIN)
    call(d, 'o1', T0 - MIN)
    // orchard already asks, so Home is not calm and the new ask does not measure row 1 again
    question(d, 'Which pears?', { session: 'o1', project: 'orchard', options: [{ label: 'Anjou' }, { label: 'Bosc' }] })
    vi.setSystemTime(T0)
    await bootApp(d)
    const before = lanesOf()
    const first = before[0]!
    expect(rowsOf().map((row) => row.dataset.state)).toEqual(['working', 'working', 'waiting'])
    // the lane drawn first asks: it turns waiting and, drawn above a working lane, stays above it
    insertItem(d, { ...G, project: first === 'session:g1' ? 'garden' : 'kitchen', session: first.replace('session:', ''), kind: 'question', title: 'Which soil?', options: [{ label: 'Loam' }, { label: 'Clay' }] })
    vi.setSystemTime(T0)
    await pollTick()
    expect(rowsOf().find((row) => row.dataset.lane === first)?.dataset.state).toBe('waiting')
    expect(lanesOf()).toEqual(before)
  })

  it('keeps every lane’s box when a waiting lane drawn above the live line’s lane is answered', async () => {
    setViewport(1440)
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    claim(d, 'k1', T0 - 12 * MIN, 'Sorting the spice rack', { project: 'kitchen' })
    claim(d, 'o1', T0 - 10 * MIN, 'Picking pears', { project: 'orchard' })
    call(d, 'g1', T0 - 2 * MIN)
    call(d, 'k1', T0 - MIN)
    call(d, 'o1', T0 - MIN)
    question(d, 'Which pears?', { session: 'o1', project: 'orchard', options: [{ label: 'Anjou' }, { label: 'Bosc' }] })
    vi.setSystemTime(T0)
    await bootApp(d)
    expect(section().dataset.live).toBe('true')
    const liveLane = () => rowsOf().filter((row) => row.querySelector('.tl-live')).map((row) => row.dataset.lane)
    const [top, next] = lanesOf()
    // the lane drawn first asks: it is waiting above the working lane that now carries the live line
    const ask = insertItem(d, { ...G, project: top === 'session:g1' ? 'garden' : 'kitchen', session: top!.replace('session:', ''), kind: 'question', title: 'Which soil?', options: [{ label: 'Loam' }, { label: 'Clay' }] })
    vi.setSystemTime(T0)
    await pollTick()
    expect(rowsOf().find((row) => row.dataset.lane === top)?.dataset.state).toBe('waiting')
    expect(liveLane()).toEqual([next])
    expect(section().dataset.live).toBe('true')
    const before = boxesOf()
    await bringToFront(ask)
    await pressFront()
    expect(rowsOf().find((row) => row.dataset.lane === top)?.dataset.state).toBe('working')
    expect(liveLane(), 'the live line stays where it was').toEqual([next])
    expect(boxesOf()).toEqual(before)
    await pollTick()
    expect(boxesOf(), 'the poll after it').toEqual(before)
  })

  it('draws the live line where the refit puts it, and moves nothing at the next poll', async () => {
    setViewport(1440)
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    claim(d, 'k1', T0 - 12 * MIN, 'Sorting the spice rack', { project: 'kitchen' })
    claim(d, 'o1', T0 - 10 * MIN, 'Picking pears', { project: 'orchard' })
    call(d, 'g1', T0 - 2 * MIN)
    call(d, 'k1', T0 - MIN)
    call(d, 'o1', T0 - MIN)
    question(d, 'Which pears?', { session: 'o1', project: 'orchard', options: [{ label: 'Anjou' }, { label: 'Bosc' }] })
    vi.setSystemTime(T0)
    await bootApp(d)
    const liveLane = () => rowsOf().filter((row) => row.querySelector('.tl-live')).map((row) => row.dataset.lane)
    const [top, next] = lanesOf()
    const ask = insertItem(d, { ...G, project: top === 'session:g1' ? 'garden' : 'kitchen', session: top!.replace('session:', ''), kind: 'question', title: 'Which soil?', options: [{ label: 'Loam' }, { label: 'Clay' }] })
    vi.setSystemTime(T0)
    await pollTick()
    await bringToFront(ask)
    await pressFront()
    expect(liveLane(), 'the answer leaves the line where it was').toEqual([next])
    // the refit forgets the kept order and the kept line, and draws what the lanes say now, at once
    window.dispatchEvent(new Event('resize'))
    await settle()
    const refit = boxesOf()
    const refitLive = liveLane()
    expect(refitLive).toEqual([rowsOf().find((row) => row.dataset.state === 'working')!.dataset.lane])
    // a minute later, the poll moves nothing
    vi.setSystemTime(T0 + MIN)
    await pollTick()
    expect(liveLane(), 'the poll after the refit').toEqual(refitLive)
    expect(boxesOf().lanes.map((box) => box.top), 'the poll after the refit').toEqual(refit.lanes.map((box) => box.top))
  })

  it('keeps every lane’s box when the answer is to an agent that ended its turn', async () => {
    setViewport(1440)
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    claim(d, 'k1', T0 - 12 * MIN, 'Sorting the spice rack', { project: 'kitchen' })
    call(d, 'g1', T0 - 2 * MIN)
    call(d, 'k1', T0 - MIN)
    const soil = question(d, 'Which soil?', { session: 'g1', project: 'garden', options: [{ label: 'Loam' }, { label: 'Clay' }] })
    question(d, 'Label the jars?', { session: 'k1', project: 'kitchen', options: [{ label: 'Yes' }, { label: 'No' }] })
    // garden asked, then sent done: the session is idle, so it waits only through its rail
    vi.setSystemTime(T0 - 30_000)
    upsertActivity(d, { ...G, session: 'g1', doing: 'Weeding the beds', idle: true })
    vi.setSystemTime(T0)
    await bootApp(d)
    const before = boxesOf()
    expect(rowsOf().find((row) => row.dataset.lane === 'session:g1')?.dataset.state).toBe('waiting')
    click(document.querySelector(`#needsYouList .nrow[data-card-id="${soil}"] .opt-pill`))
    await settle()
    const row = rowsOf().find((el) => el.dataset.lane === 'session:g1')!
    expect(row.dataset.state, 'nothing picked the answer up yet').toBe('quiet')
    expect(row.dataset.held).toBe('true')
    expect(boxesOf(), 'the press, under the Undo line').toEqual(before)
    await pollTick()
    expect(boxesOf(), 'the poll after it, still held').toEqual(before)
    await holdPast()
    await pollTick()
    expect(getItem(d, soil)?.reply, 'the answer sent').toBeTruthy()
    expect(row.dataset.held, 'the answer sent').toBe('true')
    expect(boxesOf(), 'the answer sent').toEqual(before)
  })

  it('draws a quiet lane that wakes at the end of the active band, and keeps the others', async () => {
    const d = open()
    seedWork(d)
    await bootApp(d)
    const before = lanesOf()
    expect(before.at(-1)).toBe('span:o1')
    claim(d, 'o1', T0 - 1 * MIN, 'Picking pears', { project: 'orchard' })
    call(d, 'o1', T0 - 30_000)
    vi.setSystemTime(T0)
    await pollTick()
    const after = rowsOf()
    expect(after.map((row) => row.dataset.lane).slice(0, 2)).toEqual(before.slice(0, 2))
    expect(after.at(-1)?.dataset.state).not.toBe('quiet')
  })

  const pressSoil = async (soil: string) => {
    click(document.querySelector(`#needsYouList .nrow[data-card-id="${soil}"] .opt-pill`) ?? document.querySelector('#needsYouList .nrow-card .opt-pill'))
    await settle()
  }

  it('draws the first-paint order again after a resize, which is where the stage is forgotten', async () => {
    const { soil } = await homeWithWork()
    const first = lanesOf()
    await pressSoil(soil)
    // the answered lane works now, and it keeps its place
    expect(lanesOf()).toEqual(first)
    window.dispatchEvent(new Event('resize'))
    await settle()
    await pollTick()
    // refit forgot the order, so the active band is ordered by state again: the working lane first
    expect(rowsOf().map((row) => row.dataset.state)).toEqual(['working', 'waiting', 'quiet'])
  })

  it('draws the live line on the first working lane in the drawn order, after an answer too', async () => {
    const { soil } = await homeWithWork()
    const liveLane = () => rowsOf().filter((row) => row.querySelector('.tl-live')).map((row) => row.dataset.lane)
    expect(liveLane()).toEqual([])
    await pressSoil(soil)
    const firstWorking = rowsOf().find((row) => row.dataset.state === 'working')!.dataset.lane
    expect(liveLane()).toEqual([firstWorking])
  })
})

describe('the front ask (H1: setFront rebuilds nothing)', () => {
  it('moves one class to the lane of the session that asked, and creates or removes no node', async () => {
    const { jars } = await homeWithWork()
    const front = () => rowsOf().filter((row) => row.classList.contains('tl-front')).map((row) => row.dataset.state + ':' + row.querySelector('.tl-who')?.textContent)
    expect(front()).toHaveLength(1)
    const first = front()[0]
    const seen: MutationRecord[] = []
    const watch = new MutationObserver((records) => seen.push(...records))
    watch.observe(section(), { subtree: true, childList: true, attributes: true })
    // bring the kitchen ask to the front by its queue line (pull request 2's front line)
    click(document.querySelector(`#needsYouList .queue-list .nrow[data-card-id="${jars}"] .nrow-title`))
    await settle()
    watch.disconnect()
    expect(front()).toHaveLength(1)
    expect(front()[0]).not.toBe(first)
    expect(seen.filter((r) => r.type === 'childList')).toEqual([])
    expect([...new Set(seen.map((r) => r.attributeName))]).toEqual(['class'])
    expect(seen.length).toBeLessThanOrEqual(2)
  })
})

describe('the hover card (spec 4.3)', () => {
  const over = (el: Element, pointerType = 'mouse') => {
    const event = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    el.dispatchEvent(event)
  }
  const shown = () => [...document.querySelectorAll<HTMLElement>('.tl-hover')].filter((card) => !card.hidden)

  it('opens over a pill or an open ask’s rail on Home, for the mouse only, and closes when the pointer leaves', async () => {
    await homeWithWork()
    const rail = section().querySelector<HTMLElement>('.tl-row[data-lane="session:g1"] .tl-rail')!
    const pill = section().querySelector<HTMLElement>('.tl-row[data-lane="session:g1"] .tl-pill')!
    over(pill, 'touch')
    expect(shown()).toHaveLength(0)
    over(pill)
    expect(shown()).toHaveLength(1)
    expect(shown()[0]!.querySelector('.tl-hover-title')?.textContent).toBe('Weeding the beds')
    pill.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: null }))
    expect(shown()).toHaveLength(0)
    over(rail)
    expect(shown()[0]!.querySelector('.tl-hover-kind')?.textContent).toBe('Waits on you')
  })
})

describe('the name column (LP)', () => {
  it('is 150 px on Home and 194 in All', () => {
    const css = readRepo('public/style.css')
    expect(css).toMatch(/\.tl\[data-view="home"\] \{ --tl-name-w: 150px;[^}]*\}/)
    expect(css).toMatch(/\.tl\[data-view="home"\]\[data-all="true"\] \{ --tl-name-w: 194px; \}/)
  })
})

describe('the track Home draws (fit reads the drawn width)', () => {
  // jsdom lays nothing out: a track reads the width the test gives it, as the browser reads the drawn one, with no margin
  // of the picture's added to it
  const trackRect = (width: number) => {
    const real = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tl-track') ? ({ x: 150, y: 0, left: 150, top: 0, right: 150 + width, bottom: 26, width, height: 26 } as DOMRect) : real.call(this)
    })
  }
  const narrow = () => rowsOf().map((row) => [row.dataset.lane, row.querySelector('.tl-pill')?.hasAttribute('data-narrow')]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))

  it('fits a bar by the width its track draws: the 20 px of padding go when the bar draws narrower than that', async () => {
    trackRect(30) // garden's 16 minutes of 30 draw 16 px, kitchen's 12 draw 12 px, orchard's 5 draw 5 px
    await homeWithWork()
    expect(narrow()).toEqual([['session:g1', true], ['session:k1', true], ['span:o1', true]])
  })

  it('keeps every bar\u2019s padding when the track draws wide', async () => {
    trackRect(600)
    await homeWithWork()
    expect(narrow()).toEqual([['session:g1', false], ['session:k1', false], ['span:o1', false]])
  })
})

describe('the last 24 hours (H5, P5)', () => {
  it('shows on This Mac and its sum is agentTimeSeries’ over the day', async () => {
    const { d } = await homeWithWork()
    const band = section().querySelector<HTMLElement>('.ht-band')!
    // the band ends at the painted minute (T9); the boot moves the faked clock a few ms past T0
    const now = Math.floor(Number(section().querySelector('.tl')!.getAttribute('data-now')) / 60_000) * 60_000
    expect(now).toBe(T0)
    // the store's own spans, with the effective end it gives an open claim gone cold (cellar's, at T0 - 35)
    const day = agentTimeSeries(listActivitySpans(d) as never, now - 86_400_000, now, 3_600_000)
    expect(section().dataset.band).toBe('true')
    expect(band.querySelectorAll('.hb-col')).toHaveLength(24)
    expect(Number(band.dataset.sum)).toBe(day.reduce((a: number, b: number) => a + b, 0))
    // solid time: garden 16, kitchen 12, orchard 5, cellar 5
    expect(Number(band.dataset.sum)).toBe(38 * MIN)
    expect(band.querySelector('.hb-sum')?.textContent).toBe('38m agent time')
    expect([...band.querySelectorAll('.hb-axis span')].map((s) => s.textContent)).toEqual(['24h ago', '12h', 'now'])
  })

  it('never shows in All', async () => {
    const laptop = open()
    seedWork(laptop)
    const studio = allDb()
    session(studio, { session: 'k9', project: 'kitchen', started: new Date(T0 - 5 * MIN).toISOString() })
    vi.setSystemTime(T0)
    await bootAll(laptop, studio)
    expect(section().querySelector('.tl')?.getAttribute('data-all')).toBe('true')
    expect(section().dataset.band).toBe('false')
    studio.close()
  })

  it('never shows on the other Mac', async () => {
    const d = open()
    seedWork(d)
    await bootHub(d, undefined)
    expect(rowsOf()).toHaveLength(3)
    expect(section().dataset.band).toBe('false')
  })

  it('never shows to a guest, who sees the shared project’s lanes only', async () => {
    const d = open()
    seedWork(d)
    await bootHub(d, ['garden'])
    expect(section().dataset.band).toBe('false')
    expect(rowsOf().map((row) => row.querySelector('.tl-who')?.textContent?.split(' · ')[0])).toEqual(['garden'])
  })
})

describe('the one-line form (T18)', () => {
  it('draws its lanes on the first paint at 1000 px, with the budget from the window', async () => {
    setViewport(1000)
    await homeWithWork()
    expect(section().dataset.stage).toBe('line')
    expect([...section().querySelectorAll<HTMLElement>('.ht-item')].map((el) => el.dataset.lane).sort()).toEqual(['session:g1', 'session:k1'])
    expect(section().querySelector('.ht-quiet')?.textContent).toBe('2 quiet')
  })

  it('names each session between its dot and its lane, as the full form does (spec 4.2)', async () => {
    setViewport(1000)
    await homeWithWork()
    const items = [...section().querySelectorAll<HTMLElement>('.ht-item')]
    expect(items).toHaveLength(2)
    for (const item of items) {
      expect([...item.children].map((el) => el.className)).toEqual(['ht-dot', 'ht-name', 'ht-lane'])
      const who = section().querySelector(`.tl-row[data-lane="${item.dataset.lane}"] .tl-who`)!.textContent
      expect(item.querySelector('.ht-name')?.textContent).toBe(who)
    }
    expect(items.map((item) => item.querySelector('.ht-name')?.textContent).sort()).toEqual(['garden · main', 'kitchen · main'])
  })

  it('draws a lane whose work and ask just began as the full form does: a straight now-edge and the ask\u2019s dot, never a lone bracket', async () => {
    attachStylesheet()
    setViewport(1000)
    const d = open()
    claim(d, 'f1', T0 - 1000, 'Stacking the jars')
    question(d, 'Which shelf?', { session: 'f1', options: [{ label: 'Top' }, { label: 'Bottom' }] })
    vi.setSystemTime(T0)
    await bootApp(d)
    expect(section().dataset.stage).toBe('line')
    const item = section().querySelector<HTMLElement>('.ht-item[data-lane="session:f1"]')!
    expect(item.dataset.state).toBe('waiting')
    const lane = item.querySelector<HTMLElement>('.ht-lane')!
    // the 1.5 px now-edge is an inset shadow on the lane's right side: a rounded lane bends it into a ")"
    expect(['', '0px']).toContain(getComputedStyle(lane).borderRadius)
    expect(['', 'visible']).toContain(getComputedStyle(lane).overflow)
    // the segments carry the corner instead
    expect(getComputedStyle(item.querySelector('.ht-pill')!).borderRadius).toBe('var(--radius-seg)')
    // the open ask's rail, 0 wide while the ask is new, shows its 6 px dot under the lane (jsdom computes no ::before)
    const rail = lane.querySelector<HTMLElement>('.ht-rail')!
    expect(rail.style.width).toBe('0%')
    const dot = /\n\.ht-rail::before \{([^}]*)\}/.exec(readRepo('public/style.css'))?.[1] ?? ''
    expect(dot).toMatch(/width: 6px; height: 6px;[^}]*content: "";/)
  })
})

describe('the axis', () => {
  it('says now under the now line, after the ticks, and takes no focus', async () => {
    await homeWithWork()
    const axis = section().querySelector<HTMLElement>('.ht-full .tl-axis')!
    expect(axis.getAttribute('aria-hidden')).toBe('true')
    expect([...axis.querySelectorAll('.tl-ticks span')].map((s) => s.textContent)).toEqual(['30m ago', '20m', '10m', 'now'])
    const word = axis.querySelector<HTMLElement>('.tl-tick-now')!
    expect([word.style.left, word.hasAttribute('tabindex')]).toEqual(['100%', false])
  })
})

describe('the quiet line (H9)', () => {
  it('is a button that opens Agents', async () => {
    await homeWithWork()
    const quiet = section().querySelector<HTMLButtonElement>('.ht-full > .tl-quiet')!
    expect(quiet.tagName).toBe('BUTTON')
    expect(quiet.getAttribute('type')).toBe('button')
    // a control inside the picture (role="img") or its aria-hidden axis has no name for a reader (WCAG 4.1.2)
    expect(quiet.closest('[aria-hidden="true"], [role="img"]')).toBeNull()
    expect(section().querySelector('.tl .tl-quiet')).toBeNull()
    // cellar is the one quiet session with no lane, and orchard's lane is quiet
    expect(quiet.textContent).toBe('1 more quiet')
    click(quiet)
    await settle()
    expect(document.querySelector('.tab[data-tab="agents"]')?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement?.id).toBe('agentsTitle')
  })

  it('is the last Tab stop on Home, after the queue’s footer (L19)', async () => {
    await homeWithWork()
    const quiet = section().querySelector('.tl-quiet')!
    const footer = document.querySelector('#needsYouList .queue-footer')!
    expect(footer.compareDocumentPosition(quiet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect([...section().querySelectorAll('[tabindex]')].filter((el) => Number(el.getAttribute('tabindex')) > 0)).toEqual([])
  })
})

describe('no lanes (H4)', () => {
  it('draws the head and the empty line', async () => {
    const d = open()
    question(d, 'Which soil for the beds?', { session: 'g1', project: 'garden' })
    await bootApp(d)
    expect(section().querySelector('.tl-empty')?.textContent).toBe('No agent work in the last 30 minutes')
    expect(section().querySelector('.ht-empty')?.textContent).toBe('No agent work in the last 30 minutes')
    expect(section().querySelector('.ht-line-head')?.textContent).toBe('Last 30 min')
  })
})

describe('the lens (H5)', () => {
  it('follows the project lens', async () => {
    await homeWithWork()
    click(document.querySelector('#rail button.rail-tab[data-project="kitchen"]'))
    await settle()
    expect(rowsOf().map((row) => row.dataset.state)).toEqual(['waiting'])
  })
})

describe('the stage under the ask (H2, U9, L4)', () => {
  const stage = () => section().dataset.stage
  const tall = (px: number) => Object.defineProperty(window, 'innerHeight', { value: px, configurable: true })
  const resize = async () => { window.dispatchEvent(new Event('resize')); await settle() }
  afterEach(() => tall(768))

  // In jsdom every part measured reads 0 and the ask's height is 0, so the timeline's room is the window less 60
  // (the undo line) less the gap (32 wide, 12 narrow).
  it('picks the stage from the room, tightens on a resize and never loosens on a poll', async () => {
    setViewport(1440)
    tall(400)
    await homeWithWork()
    await resize()
    expect([stage(), section().dataset.band]).toEqual(['full', 'true'])
    tall(220)
    await resize()
    expect(stage()).toBe('tight')
    tall(400)
    await pollTick()
    expect(stage(), 'a poll never loosens').toBe('tight')
    await resize()
    expect(stage(), 'a resize may loosen').toBe('full')
  })

  it('loosens on a forced frame: coming back to Home', async () => {
    setViewport(1440)
    tall(220)
    await homeWithWork()
    await resize()
    expect(stage()).toBe('tight')
    tall(400)
    await showAgents()
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    expect(stage()).toBe('full')
  })

  it('starts at one line at 1180 or narrower', async () => {
    setViewport(1180)
    tall(400)
    await homeWithWork()
    await resize()
    expect(stage()).toBe('line')
    expect(section().dataset.band).toBe('false')
  })

  it('reads the width Home folds by, so the guide sheet beside it takes the timeline to one line (L4)', async () => {
    setViewport(1500)
    tall(400)
    await homeWithWork()
    await resize()
    expect(stage()).toBe('full')
    // jsdom lays nothing out: main's padding is what the stylesheet gives it while the side sheet is open (home-ask's W4 test)
    const real = window.getComputedStyle
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      const style = real(el, pseudo)
      const open = el.matches('main') && document.getElementById('guideSheet')?.hidden === false
      return open ? ({ ...style, paddingLeft: '24px', paddingRight: '444px' } as CSSStyleDeclaration) : style
    })
    document.getElementById('guideSheet')!.hidden = false
    await resize()
    expect(document.body.classList.contains('home-one-line')).toBe(true)
    expect(stage()).toBe('line')
    // the line's budget reads the same 1080 px
    expect([...section().querySelectorAll('.ht-item')].length).toBeLessThanOrEqual(homeLineBudget(1080))
  })

  it('keeps an answered lane its height, so nothing jumps on an answer (H3)', async () => {
    setViewport(1440)
    tall(400)
    const { soil } = await homeWithWork()
    const garden = () => section().querySelector<HTMLElement>('.tl-row[data-lane="session:g1"]')
    expect(garden()?.dataset.tall).toBe('true')
    click(document.querySelector(`#needsYouList .nrow[data-card-id="${soil}"] .opt-pill`))
    await settle()
    await pollTick()
    expect(garden()?.dataset.tall).toBe('true')
  })

  it('keeps a lane tall when its plan-row ask is answered, so the lanes under it do not move up (H3)', async () => {
    setViewport(1440)
    tall(400)
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    call(d, 'g1', T0 - 2 * MIN)
    claim(d, 'k1', T0 - 12 * MIN, 'Sorting the spice rack', { project: 'kitchen' })
    call(d, 'k1', T0 - MIN)
    advanceClock()
    upsertBoard(d, { ...G, session: 'g1', title: 'Plan for the beds', rows: [{ label: 'Pick the soil', status: 'blocked', note: 'Pick one.', next_step: 'Pick the soil.', action_owner: 'approval', impact: 'Unblocks the beds.', options: [{ label: 'Loam' }, { label: 'Clay' }] }] })
    vi.setSystemTime(T0)
    await bootApp(d)
    const lane = (key: string) => section().querySelector<HTMLElement>(`.tl-row[data-lane="${key}"]`)
    expect(lane('session:g1')?.dataset.state).toBe('waiting')
    expect(lane('session:g1')?.dataset.tall).toBe('true')
    expect(lane('session:k1')?.dataset.tall).toBeUndefined()
    click(document.querySelector('#needsYouList .nrow-card .opt-pill'))
    await settle()
    // the rail left with the ask, and a row has no answer mark: the card's answered entry is what keeps the 6 px
    expect(lane('session:g1')?.dataset.state).toBe('working')
    expect(lane('session:g1')?.querySelector('.tl-rail')).toBeNull()
    expect(lane('session:g1')?.dataset.tall, 'the press, under the Undo line').toBe('true')
    await pollTick()
    expect(lane('session:g1')?.dataset.tall, 'the poll after it, still held').toBe('true')
    await holdPast()
    await pollTick()
    expect(getBoard(d, 'garden', 'Plan for the beds')?.rows[0]?.annotation, 'the answer sent').toBeTruthy()
    expect(lane('session:g1')?.dataset.tall, 'the answer sent').toBe('true')
    expect(lane('session:k1')?.dataset.tall).toBeUndefined()
  })

  it('counts the undo line whatever --undo-room reads, and its gap is the CSS’s', () => {
    const app = readRepo('public/app.js')
    expect(app).toMatch(/undo: px\('--undo-room'\),/)
    expect(app).toMatch(/undo: homeRoomParts\.undo \|\| 60/)
    const css = readRepo('public/style.css')
    expect(css).toMatch(/\n\.home-timeline \{ max-width: [^;]+; margin: var\(--sp-6\) auto 0; \}/)
    expect(css).toMatch(/\nbody\.home-one-line \.home-timeline \{ max-width: 760px; margin-top: var\(--sp-3\); \}/)
  })
})

describe('calm Home (H6, H8)', () => {
  afterEach(() => Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true }))
  async function calmWithWork() {
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    call(d, 'g1', T0 - 2 * MIN) // a claim with a call is listed: it has a card and its project has a rail tab
    vi.setSystemTime(T0)
    await bootApp(d)
  }

  it('reads title, lead, timeline Full with band, then Working and Quiet, then Just landed, at any width', async () => {
    setViewport(1000)
    Object.defineProperty(window, 'innerHeight', { value: 700, configurable: true }) // the describe's afterEach puts 768 back
    await calmWithWork()
    const order = ['#needsYouList .calm-head', '#needsYouList .calm-lead', '#homeTimeline', '#dashboard .lanes-slot[data-tab="dashboard"]', '#dashboard .dashboard-outcomes']
      .map((sel) => document.querySelector(sel))
    expect(order.every(Boolean)).toBe(true)
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy()
    expect(order[0]!.textContent).toBe('Nothing needs you')
    expect([section().dataset.stage, section().dataset.band]).toEqual(['full', 'true'])
    expect(document.body.classList.contains('home-waits')).toBe(false)
    expect(document.getElementById('dashboard')!.hidden).toBe(false)
    expect(document.querySelector('#dashboard .lanes-slot[data-tab="dashboard"] [data-session-card]')).not.toBeNull()
    expect(document.querySelector('.plans-lane, [data-pl-plan]')).toBeNull()
  })

  it('leads with the filter words under a lens', async () => {
    await calmWithWork()
    click(document.querySelector('#rail button.rail-tab[data-project="garden"]'))
    await settle()
    expect(document.querySelector('#needsYouList .calm-lead')?.textContent).toBe('Nothing waits in this view. Clear the filter to see every ask.')
  })

  it('leads with the filter words when a Show choice empties the queue', async () => {
    const d = open()
    claim(d, 'g1', T0 - 16 * MIN, 'Weeding the beds')
    question(d, 'Which soil for the beds?', { session: 'g1', project: 'garden' }) // a question is a decision, never To do
    vi.setSystemTime(T0)
    await bootApp(d)
    const task = document.querySelector<HTMLInputElement>('#priorityPanel input[name="queueShow"][value="task"]')!
    task.checked = true
    task.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(document.querySelectorAll('.queue-list > .nrow[data-card-id]')).toHaveLength(0)
    expect(document.querySelector('#needsYouList .calm-lead')?.textContent).toBe('Nothing waits in this view. Clear the filter to see every ask.')
  })
})
