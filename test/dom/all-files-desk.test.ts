// @vitest-environment jsdom
// #787 All view, release 2, Task 8.1: Open desk and a card's file, decided record by record (pictures F and
// G). In All a studio session gets Open desk and a studio card's listed file opens a copy from studio, both
// through the laptop window's agentInboxDesk; This Mac's sessions get no Open desk and This Mac's files keep
// opening through agentInboxLinks with data-link-mac="this". Main's bridges are fakes; presses are real
// input events. Synthetic values: studio `ab12cd34`; projects garden, kitchen, orchard.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import {
  ackMessage, getBoard, insertItem, recordActivityCall, sendSessionMessage, setActivityPlace, upsertActivity, upsertBoard,
} from '../../src/store.js'
import deskOpenModule from '../../electron/desk-open.cjs'
import hubFilesModule from '../../electron/hub-files.cjs'
import { ALL_SESSION } from '../../public/desk-open.js'
import { ALL_ENTITY_ID } from '../../public/hub-files.js'
import { HUB, freshDb, session } from '../all-fixtures.js'
import { advanceClock, pollTick, row, settle, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()
afterEach(() => {
  Reflect.deleteProperty(window, 'agentInboxLinks')
  Reflect.deleteProperty(navigator, 'clipboard')
})

const PLAN = '/Users/owner/garden/watering-plan.md'

// main's agentInboxDesk in the laptop's window: Open desk and files answered as given, each change message
// sent to every subscriber
function deskBridge(answers: { open?: boolean; files?: boolean } = {}) {
  const listeners = new Set<() => void>()
  const desk = {
    openAnswer: { open: answers.open ?? true } as unknown,
    filesAnswer: { files: answers.files ?? true } as unknown,
    connection: vi.fn(async () => ({ mode: 'local' })),
    available: vi.fn(async () => desk.openAnswer),
    open: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true })),
    filesAvailable: vi.fn(async () => desk.filesAnswer),
    openFile: vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true })),
    onConnection: vi.fn((callback: () => void) => {
      listeners.add(callback)
      return () => { listeners.delete(callback) }
    }),
    emit: () => {
      for (const listener of [...listeners]) listener()
    },
  }
  return desk
}

// main's link bridge, in the viewer this app owns
function linkBridge() {
  const open = vi.fn(async (_request: unknown) => ({ ok: true, action: 'opened' }))
  Object.defineProperty(window, 'agentInboxLinks', { configurable: true, value: { open, filesAvailable: async () => true } })
  return open
}

function clipboard() {
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return writeText
}

const status = () => document.getElementById('linkOpenStatus')?.textContent ?? ''
const sessionCard = (id: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === `session:${id}`) ?? null
const panel = () => document.querySelector<HTMLElement>('#dashFocus')!

function studioAsk(db: Database.Database, detail: string): string {
  return `${HUB}_${insertItem(db, { project: 'garden', stream: '', agent: 'planter', kind: 'question', title: 'Water the beds?', detail })}`
}

async function open(id: string): Promise<HTMLElement> {
  press(row(id))
  await settle()
  return row(id)!
}

// a working session with a tmux desk
function deskSessionOn(db: Database.Database, id: string, project: string, desk: string): void {
  upsertActivity(db, { session: id, project, stream: 'main', agent: 'planter', doing: 'Digging', idle: false, claim: true })
  recordActivityCall(db, id)
  setActivityPlace(db, id, { desk })
}

// release 5: a session opens as a page; another card is reached by going back first
async function openPanel(id: string): Promise<HTMLElement> {
  if (!panel().hidden) {
    press(panel().querySelector('.sp-back'))
    await settle()
  }
  press(sessionCard(id)!.querySelector('.sc-doing'))
  await settle()
  return panel()
}

describe('a studio card\'s files', () => {
  it('opens a copy of a studio card\'s file from its chip', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const id = studioAsk(studio, `See ${PLAN} first.`)
    const desk = deskBridge()
    const links = linkBridge()
    await bootAll(laptop, studio, { desk })
    const card = await open(id)
    const chip = card.querySelector<HTMLElement>('.card-links [data-link-kind="file"]')!
    expect(chip.dataset.linkMac).toBe(HUB)
    expect(chip.title).toBe(`Open a copy on this Mac: ${PLAN}`)
    press(chip)
    await settle()
    expect(desk.openFile).toHaveBeenCalledTimes(1)
    expect(desk.openFile).toHaveBeenCalledWith({ kind: 'item', id, path: PLAN })
    expect(links).not.toHaveBeenCalled()
    expect(status()).toBe('Opened a copy from studio.')
  })

  it('copies studio\'s path from Copy path, titled Copy path (on studio)', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    upsertBoard(studio, {
      project: 'garden', stream: 'main', agent: 'planter', title: 'Spring watering', repoRoot: '/Users/owner/garden',
      rows: [{ label: 'Choose the hose', status: 'blocked', note: 'Read docs/watering.md and pick one.' }],
    })
    const rowId = `${HUB}_${getBoard(studio, 'garden', 'Spring watering')!.rows[0]!.id}`
    const desk = deskBridge()
    const links = linkBridge()
    const writeText = clipboard()
    await bootAll(laptop, studio, { desk })
    const card = await open(rowId)
    const copy = card.querySelector<HTMLElement>('.card-links [data-link-action="copy"]')!
    expect(copy.title).toBe('Copy path (on studio)')
    expect(copy.dataset.linkMac).toBe(HUB)
    press(copy)
    await settle()
    expect(writeText).toHaveBeenCalledWith('/Users/owner/garden/docs/watering.md')
    expect(desk.openFile).not.toHaveBeenCalled()
    expect(desk.open).not.toHaveBeenCalled()
    expect(links).not.toHaveBeenCalled()
  })

  it('keeps This Mac\'s files opening through agentInboxLinks with data-link-mac="this"', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const mine = insertItem(laptop, { project: 'kitchen', stream: '', agent: 'planter', kind: 'question', title: 'Print the labels?', detail: 'See /Users/owner/kitchen/labels.md first.' })
    const desk = deskBridge()
    const links = linkBridge()
    await bootAll(laptop, studio, { desk })
    const card = await open(mine)
    const chip = card.querySelector<HTMLElement>('.card-links [data-link-kind="file"]')!
    expect(chip.dataset.linkMac).toBe('this')
    expect(chip.hasAttribute('data-hub-file-kind') || chip.hasAttribute('data-hub-file-id')).toBe(false)
    press(chip)
    await settle()
    expect(links).toHaveBeenCalledTimes(1)
    expect(links).toHaveBeenCalledWith({ kind: 'file', path: '/Users/owner/kitchen/labels.md', reveal: false, mac: 'this' })
    expect(desk.openFile).not.toHaveBeenCalled()
  })

  it('copies a studio file without copy attributes and says why', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const id = studioAsk(studio, 'See /Users/owner/garden/.notes/x.md first.')
    const desk = deskBridge()
    const links = linkBridge()
    const writeText = clipboard()
    await bootAll(laptop, studio, { desk })
    const card = await open(id)
    const chip = card.querySelector<HTMLElement>('.card-links [data-link-kind="file"]')!
    expect(chip.dataset.linkMac).toBe(HUB)
    expect(chip.hasAttribute('data-hub-file-id')).toBe(false)
    press(chip)
    await settle()
    expect(writeText).toHaveBeenCalledWith('/Users/owner/garden/.notes/x.md')
    expect(status()).toBe('Copied the path. Hidden files stay on studio.')
    expect(desk.openFile).not.toHaveBeenCalled()
    expect(links).not.toHaveBeenCalled()
  })

  it('decides each chip of a session panel\'s strip by the record that linked it', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    deskSessionOn(laptop, 'label-1', 'kitchen', 'kit')
    insertItem(laptop, { project: 'kitchen', stream: 'main', agent: 'planter', kind: 'question', title: 'Read a?', session: 'label-1', detail: 'See /Users/owner/kitchen/a.md.' })
    advanceClock()
    upsertBoard(studio, {
      project: 'garden', stream: 'main', agent: 'planter', title: 'Beds', session: 'beds-1',
      rows: [{ label: 'Read b', status: 'blocked', note: 'See /Users/owner/garden/b.md.' }],
    })
    linkBridge()
    // the merge never puts a studio plan on This Mac's session; the answer is rewritten so one panel holds a
    // record of each Mac, as a guard of the rule that each chip takes its Mac from its own record
    let rewritten = 0
    await bootAll(laptop, studio, {
      desk: deskBridge(),
      boot: {
        interceptFetch: async (_input, _init, next) => {
          const res = await next()
          if (res.status !== 200 || !String(res.headers.get('content-type')).includes('json')) return res
          const text = await res.text()
          const changed = text.replaceAll(`"session":"${HUB}_beds-1"`, '"session":"label-1"')
          if (changed !== text) rewritten += 1
          return new Response(changed, { status: res.status, headers: res.headers })
        },
      },
    })
    expect(rewritten).toBeGreaterThan(0)
    const aside = await openPanel('label-1')
    const strip = aside.querySelector<HTMLElement>('.dash-focus-links')!
    const a = strip.querySelector<HTMLElement>('[data-link-kind="file"][data-link-path="/Users/owner/kitchen/a.md"]')!
    const b = strip.querySelector<HTMLElement>('[data-link-kind="file"][data-link-path="/Users/owner/garden/b.md"]')!
    expect(a.dataset.linkMac).toBe('this')
    expect(a.hasAttribute('data-hub-file-kind') || a.hasAttribute('data-hub-file-id')).toBe(false)
    expect(b.dataset.linkMac).toBe(HUB)
    expect([b.dataset.hubFileKind, b.dataset.hubFileId?.startsWith(`${HUB}_`)]).toEqual(['row', true])
    expect(document.querySelector('[data-hub-file-id][data-link-mac="this"], [data-hub-file-kind][data-link-mac="this"]')).toBeNull()
  })

  it('every file link drawn in All carries data-link-mac', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const mine = insertItem(laptop, { project: 'kitchen', stream: '', agent: 'planter', kind: 'question', title: 'Print the labels?', detail: 'See /Users/owner/kitchen/labels.md first.' })
    advanceClock()
    const theirs = studioAsk(studio, `See ${PLAN} first.`)
    advanceClock()
    upsertBoard(laptop, {
      project: 'kitchen', stream: 'main', agent: 'planter', title: 'Spice rack', repoRoot: '/Users/owner/kitchen',
      rows: [{ label: 'Pick jars', status: 'blocked', note: 'Read docs/jars.md and /Users/owner/kitchen/sizes.md.' }],
    })
    const planRow = getBoard(laptop, 'kitchen', 'Spice rack')!.rows[0]!.id
    deskSessionOn(studio, 'dig-1', 'garden', 'api')
    insertItem(studio, { project: 'garden', stream: 'main', agent: 'planter', kind: 'question', title: 'Read c?', session: 'dig-1', detail: 'See /Users/owner/garden/c.md.' })
    deskSessionOn(laptop, 'label-1', 'kitchen', 'kit')
    upsertActivity(laptop, { session: 'label-1', project: 'kitchen', stream: 'main', agent: 'planter', doing: 'Digging', idle: false, claim: true, receives_messages: true })
    const message = '00000000-0000-4000-8000-000000000001'
    sendSessionMessage(laptop, { id: message, session: 'label-1', text: 'Write the notes.' })
    ackMessage(laptop, { id: message, session: 'label-1', outcome: 'Wrote /Users/owner/kitchen/notes.md.' })
    linkBridge()
    await bootAll(laptop, studio, { desk: deskBridge() })
    const files = () => [...document.querySelectorAll<HTMLElement>('[data-link-kind="file"], [data-link-action]')]
    const seen = new Set<string>()
    const check = (where: string) => {
      for (const el of files()) {
        expect(['this', HUB], `${where}: ${el.outerHTML}`).toContain(el.dataset.linkMac)
        seen.add(el.dataset.linkPath ?? '')
      }
    }
    await open(mine)
    check('This Mac card')
    await open(theirs)
    check('studio card')
    await open(planRow)
    check('plan row')
    await openPanel(`${HUB}_dig-1`)
    check('studio session panel')
    await openPanel('label-1')
    check('session message')
    expect([...seen].sort()).toEqual(expect.arrayContaining([
      '/Users/owner/garden/c.md', '/Users/owner/kitchen/labels.md', '/Users/owner/kitchen/notes.md', '/Users/owner/kitchen/sizes.md', 'docs/jars.md', PLAN,
    ]))
  })

  it('every This Mac file link in the Handoffs lanes and a plan\'s map carries data-link-mac="this"', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    insertItem(laptop, { project: 'kitchen', stream: '', agent: 'planter', kind: 'question', title: 'Print the labels?', detail: 'See /Users/owner/kitchen/labels.md first.' })
    upsertBoard(laptop, {
      project: 'kitchen', stream: 'main', agent: 'planter', title: 'Spice rack', repoRoot: '/Users/owner/kitchen',
      rows: [{ label: 'Pick jars', status: 'blocked', note: 'Read docs/jars.md and /Users/owner/kitchen/sizes.md.' }],
    })
    linkBridge()
    await bootAll(laptop, studio, { desk: deskBridge() })
    const filesIn = (root: Element) => [...root.querySelectorAll<HTMLElement>('[data-link-kind="file"], [data-link-action]')]
    press(document.querySelector('.relay-btn'))
    await settle()
    const relay = document.getElementById('relaybox')!
    expect(relay.hidden).toBe(false)
    const lanes = filesIn(relay)
    expect(lanes.map((el) => el.dataset.linkPath)).toEqual(expect.arrayContaining(['/Users/owner/kitchen/labels.md', '/Users/owner/kitchen/sizes.md']))
    for (const el of lanes) expect(el.dataset.linkMac, `Handoffs: ${el.outerHTML}`).toBe('this')
    press(relay.querySelector('.relay-close'))
    await settle()
    press(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    const plan = () => document.querySelector<HTMLElement>(`#boards [data-card-id]:not([data-card-id^="${HUB}_"])`)!
    press(plan().querySelector(':scope > summary'))
    await settle()
    press(plan().querySelector('.plan-flow-open'))
    await settle()
    const map = document.getElementById('missionbox')!
    expect(map.hidden).toBe(false)
    const steps = filesIn(map.querySelector('.mission-paths')!)
    expect(steps.map((el) => el.dataset.linkPath)).toContain('/Users/owner/kitchen/sizes.md')
    for (const el of steps) expect(el.dataset.linkMac, `plan map: ${el.outerHTML}`).toBe('this')
  })

  it('keeps a path in a studio card\'s text as (on studio) text', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const id = studioAsk(studio, `See ${PLAN} first.`)
    await bootAll(laptop, studio, { desk: deskBridge() })
    const card = await open(id)
    const text = card.querySelector<HTMLElement>('.card-tldr')!
    expect(text.querySelector('[data-link-kind], [data-link-action]')).toBeNull()
    expect(text.textContent).toContain(`${PLAN} (on studio)`)
  })

  it('draws studio chips as (on studio) text while studio is offline or files are not available', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const id = studioAsk(studio, `See ${PLAN} first.`)
    const desk = deskBridge({ files: false })
    const { channel } = await bootAll(laptop, studio, { desk })
    let card = await open(id)
    const plain = () => {
      expect(card.querySelector('.card-links [data-link-kind], .card-links [data-link-action]')).toBeNull()
      expect(card.querySelector('.card-links .file-elsewhere')!.textContent).toContain('(on studio)')
    }
    plain()
    desk.filesAnswer = { files: true }
    desk.emit()
    await pollTick()
    card = row(id)!
    expect(card.querySelector<HTMLElement>('.card-links [data-link-kind="file"]')!.dataset.linkMac).toBe(HUB)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    card = row(id)!
    plain()
  })
})

describe('Open desk on studio\'s sessions', () => {
  it('shows Open desk on a studio session card, Quiet row and panel, and never on This Mac\'s', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    deskSessionOn(studio, 'dig-1', 'garden', 'api')
    deskSessionOn(laptop, 'label-1', 'kitchen', 'kit')
    session(studio, { session: 'rest-1', project: 'orchard', started: '2026-07-20T09:00:00.000Z', idle: true })
    setActivityPlace(studio, 'rest-1', { desk: 'nap' })
    session(laptop, { session: 'rest-2', project: 'kitchen', started: '2026-07-20T09:00:00.000Z', idle: true })
    setActivityPlace(laptop, 'rest-2', { desk: 'nook' })
    const desk = deskBridge()
    await bootAll(laptop, studio, { desk })
    const studioCard = sessionCard(`${HUB}_dig-1`)!
    expect(studioCard.querySelector<HTMLElement>('.sc-where .desk-open')!.dataset.deskSession).toBe(`${HUB}_dig-1`)
    expect(sessionCard('label-1')!.querySelector('.desk-open')).toBeNull()
    expect(sessionCard(`${HUB}_rest-1`)!.querySelector<HTMLElement>('.desk-open')!.dataset.deskSession).toBe(`${HUB}_rest-1`)
    expect(sessionCard('rest-2')!.querySelector('.desk-open')).toBeNull()

    press(studioCard.querySelector('.desk-open-button'))
    await settle()
    expect(desk.open).toHaveBeenCalledTimes(1)
    expect(desk.open).toHaveBeenCalledWith({ session: `${HUB}_dig-1` })

    const aside = await openPanel(`${HUB}_dig-1`)
    const place = aside.querySelector<HTMLElement>('.dash-focus-place')!
    // release 5 (S8): the command's text stays in the head; Open desk is behind "…"
    const text = place.querySelector<HTMLElement>('.dash-focus-place-text')!
    expect(text.textContent).toBe("tmux attach -t '=api' (on studio)")
    expect(place.querySelector('.dash-focus-place-desk')).toBeNull()
    press(aside.querySelector('.sp-more'))
    const button = aside.querySelector<HTMLElement>('#dashFocusMore .dash-focus-place-desk')!
    expect([button.textContent, button.dataset.deskSession]).toEqual(['Open desk', `${HUB}_dig-1`])
    press(button)
    await settle()
    expect(desk.open).toHaveBeenCalledTimes(2)
    expect(desk.open).toHaveBeenLastCalledWith({ session: `${HUB}_dig-1` })

    const mine = (await openPanel('label-1')).querySelector<HTMLElement>('.dash-focus-place')!
    expect(panel().querySelector('.dash-focus-place-desk')).toBeNull()
    expect([...mine.querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Copy attach command'])
  })

  it('shows no Open desk until the bridge says a command is saved, then after the change message', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    deskSessionOn(studio, 'dig-1', 'garden', 'api')
    const desk = deskBridge({ open: false })
    await bootAll(laptop, studio, { desk })
    expect(sessionCard(`${HUB}_dig-1`)!.querySelector('.desk-open')).toBeNull()
    const asked = desk.available.mock.calls.length
    desk.openAnswer = { open: true }
    desk.emit()
    await settle()
    expect(desk.available.mock.calls.length).toBeGreaterThan(asked)
    expect(sessionCard(`${HUB}_dig-1`)!.querySelector<HTMLElement>('.desk-open')!.dataset.deskSession).toBe(`${HUB}_dig-1`)
  })

  it('hides Open desk on a greyed studio session', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    deskSessionOn(studio, 'dig-1', 'garden', 'api')
    const { channel } = await bootAll(laptop, studio, { desk: deskBridge() })
    expect(sessionCard(`${HUB}_dig-1`)!.querySelector('.desk-open')).not.toBeNull()
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    const card = sessionCard(`${HUB}_dig-1`)!
    expect(card.classList.contains('mac-stale')).toBe(true)
    expect(card.querySelector('.desk-open')).toBeNull()
  })

  it('mirrors main\'s prefixed forms', () => {
    expect(ALL_SESSION.source).toBe(deskOpenModule.ALL_SESSION.source)
    expect(ALL_ENTITY_ID.source).toBe(hubFilesModule.ALL_ENTITY_ID.source)
  })
})
