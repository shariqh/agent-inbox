// @vitest-environment jsdom
// Release 6: an ask in front from a footer fold (With the agent, Later) takes Home's keys from its card. A fold's line
// is a button only while it is closed (W38); while it holds the open card it has no role, so a key typed on the card
// or its title is the page's, not the line's. J reaches initKeys, so this is its file's first and only test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, pinItem, replyItem } from '../../src/store.js'
import {
  bootApp, changedPollTick, click, freshDb, frontId, holdPast, queueLines, row, settle, setViewport, showInbox, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'garden', stream: 'main', agent: 'copilot' } as const
function ask(d: Database.Database, title: string, extra: Record<string, unknown> = {}): string {
  return insertItem(d, { ...AGENT, kind: 'question', title, options: [{ label: 'Yes', recommended: true }, { label: 'No' }], ...extra })
}
async function home(d: Database.Database, width: number | 'wide' = 'wide') {
  setViewport(width)
  const bridge = await bootApp(d)
  await showInbox()
  return bridge
}
const card = () => document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"] > .nrow-card')
const title = () => document.getElementById('askTitle')
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}
const queueIds = () => queueLines().map((line) => line.dataset.cardId!)
const foldLines = () => [...document.querySelectorAll<HTMLElement>('#needsYouList .nrow[data-card-id]')]
  .filter((line) => !line.parentElement?.matches('.queue-list'))
const foldOf = (id: string) => row(id)!.closest<HTMLDetailsElement>('details[data-deferred-fold]')
const more = () => card()!.querySelector<HTMLDetailsElement>('details.ask-more')!
const moreItems = () => [...more().querySelectorAll<HTMLElement>(':scope > .disposition-actions > button, :scope > .disposition-actions > details > summary')]

/** A fold's closed line is a button, its open line has no role, a queue line is a list item: never a card in a button. */
function expectLineRoles() {
  expect(document.querySelectorAll('[role="button"] .nrow-card').length).toBe(0)
  const folds = foldLines()
  expect(folds.length).toBeGreaterThan(0)
  for (const line of folds) {
    if (line.dataset.open === '1') expect(line.hasAttribute('role'), line.dataset.cardId).toBe(false)
    else expect(line.getAttribute('role'), line.dataset.cardId).toBe('button')
  }
  for (const line of queueLines()) expect(line.getAttribute('role')).toBe('listitem')
}

/** Opens a closed fold line's ask by a click on its title; focus then sits on the card's title, or is put on the card. */
async function bringForward(id: string, from: 'title' | 'card') {
  const fold = foldOf(id)!
  if (!fold.open) { click(fold.querySelector('summary')); await settle() }
  expect(row(id)!.getAttribute('role')).toBe('button')
  click(row(id)!.querySelector('.nrow-title')); await settle()
  expect(frontId()).toBe(id)
  expectLineRoles()
  expect(document.activeElement).toBe(title())
  if (from === 'card') { card()!.tabIndex = -1; card()!.focus() }
  return document.activeElement!
}

/**
 * Answers the ask in front by a mouse press on its recommended pill (a press focuses a button, as a browser does). The
 * answer waits 5 s under the Undo line (release 6, U3): the ask leaves the front at once and the next comes forward;
 * once its write lands it shows in With the agent (U6), and only its line there brings it forward again (L8).
 */
async function answerFront(): Promise<string> {
  const id = frontId()!
  const pill = card()!.querySelector<HTMLButtonElement>('.opt-pill.rec')!
  pill.focus()
  click(pill)
  await settle(); await settle()
  expect(document.getElementById('undoLine')!.hidden).toBe(false)
  expect(frontId()).not.toBe(id)
  expect(row(id), 'a held ask is in no list').toBeNull()
  await holdPast()
  expect(foldOf(id)?.dataset.deferredFold).toBe('with-agent')
  expect(frontId()).not.toBe(id)
  expect(queueIds()).not.toContain(id)
  return id
}

describe('an ask in front from a footer fold takes Home’s keys from its card (W38, K1, K4)', () => {
  it('opens fold lines as buttons, then takes T, J, K, M and Space from the card and its title, after a click on a line and after an answer', async () => {
    db = freshDb()
    for (let i = 1; i <= 10; i++) ask(db, `Orchard ask ${i}`)
    const pinned = ask(db, 'Name the kitchen release')
    pinItem(db, pinned, true)
    const done = ask(db, 'Paint the gate green?')
    replyItem(db, done, 'Yes')
    await home(db)
    const ids = queueIds()
    expect(ids).toHaveLength(10)
    expectLineRoles()

    // A closed fold line is still a button: Enter on it brings its ask forward, focus on the title
    click(foldOf(pinned)!.querySelector('summary')); await settle()
    expect(row(pinned)!.getAttribute('role')).toBe('button')
    row(pinned)!.focus()
    const enter = key(row(pinned)!, 'Enter'); await settle()
    expect(enter.defaultPrevented).toBe(true)
    expect(frontId()).toBe(pinned)
    expect(row(pinned)!.hasAttribute('role')).toBe(false)
    expect(document.activeElement).toBe(title())
    expectLineRoles()
    // a click on the open line's own header puts focus back on the title
    document.body.focus()
    click(row(pinned)!.querySelector('.nrow-l1')); await settle()
    expect(frontId()).toBe(pinned)
    expect(document.activeElement).toBe(title())
    // a click on another fold's closed line brings it forward; the first fold's line is a button again
    if (!foldOf(done)!.open) { click(foldOf(done)!.querySelector('summary')); await settle() }
    click(row(done)); await settle()
    expect(frontId()).toBe(done)
    expect(row(done)!.hasAttribute('role')).toBe(false)
    expect(row(pinned)!.getAttribute('role')).toBe('button')
    expectLineRoles()
    // closing the fold that holds the ask in front brings the queue's first forward, drawn in place
    click(foldOf(done)!.querySelector('summary')); await settle()
    expect(frontId()).toBe(ids[0])
    expect(row(done)!.getAttribute('role')).toBe('button')
    expectLineRoles()

    // An ask a closed fold line brought forward: T, J and K act as from any ask outside the queue (W44), M opens More
    for (const id of [pinned, done]) {
      for (const from of ['title', 'card'] as const) {
        const label = `${from} of ${id === pinned ? 'Later' : 'With the agent'}`
        key(await bringForward(id, from), 't'); await settle()
        expect(frontId(), `T from ${label}`).toBe(ids[0])
        expect(document.activeElement).toBe(title())
        expectLineRoles()

        key(await bringForward(id, from), 'j'); await settle()
        expect(frontId(), `J from ${label}`).toBe(ids[0])
        expect(document.activeElement).toBe(title())

        key(await bringForward(id, from), 'k'); await settle()
        expect(frontId(), `K from ${label}`).toBe(ids[9])
        expect(document.activeElement).toBe(title())

        key(await bringForward(id, from), 'm'); await settle()
        expect(more().open, `M from ${label}`).toBe(true)
        expect(document.activeElement).toBe(moreItems()[0])
        expect(frontId()).toBe(id)
        key(moreItems()[0]!, 'Escape'); await settle()
        expect(more().open).toBe(false)
        // the fold's ask leaves the front, so the next round starts from its closed line
        key(title()!, 't'); await settle()
        expect(frontId()).toBe(ids[0])
      }
    }
    // Space opens the pinned ask's Details from its title
    key(await bringForward(pinned, 'title'), ' '); await settle()
    expect((document.getElementById('askDetails') as HTMLDetailsElement).open).toBe(true)
    expect(frontId()).toBe(pinned)
    // a poll's repaint keeps the rule while the fold's ask is in front
    await changedPollTick(db); await settle()
    expect(frontId()).toBe(pinned)
    expectLineRoles()
    key(title()!, 't'); await settle()
    expect(frontId()).toBe(ids[0])

    // An ask answered by a click, its write landed, brought forward again from its With the agent line: focus on
    // its card or on its title
    const fromAnswer = async (prepare: 'card' | 'title') => bringForward(await answerFront(), prepare)
    // T brings the queue's first waiting ask forward, focus on its title, with the fade of a person's change (L17)
    for (const prepare of ['card', 'title'] as const) {
      const at = await fromAnswer(prepare)
      const first = queueIds()[0]
      key(at, 't'); await settle()
      expect(frontId(), `T from ${prepare} after an answer`).toBe(first)
      expect(document.activeElement).toBe(title())
      expect(card()!.classList.contains('enter')).toBe(true)
      expectLineRoles()
    }
    // J goes to the queue's first line and K to its last
    for (const [k, prepare] of [['j', 'card'], ['j', 'title'], ['k', 'card'], ['k', 'title']] as const) {
      const at = await fromAnswer(prepare)
      const now = queueIds()
      key(at, k); await settle()
      expect(frontId(), `${k} from ${prepare} after an answer`).toBe(k === 'j' ? now[0] : now[now.length - 1])
      expect(document.activeElement).toBe(title())
      expectLineRoles()
      // back to the first, so the next answer takes the queue's first ask
      key(title()!, 't'); await settle()
    }
    // M opens More on the answered ask, focus on its first item
    for (const prepare of ['card', 'title'] as const) {
      const at = await fromAnswer(prepare)
      const front = frontId()
      key(at, 'm'); await settle()
      expect(more().open, `M from ${prepare} after an answer`).toBe(true)
      expect(document.activeElement).toBe(moreItems()[0])
      expect(frontId()).toBe(front)
      key(moreItems()[0]!, 'Escape'); await settle()
      expect(more().open).toBe(false)
      // Esc leaves focus on More's own summary, whose keys are its own: the next answer starts from the title
      key(title()!, 't'); await settle()
    }
    // a poll's repaint keeps the rule while the answered ask is in front
    const last = await answerFront()
    await bringForward(last, 'title')
    await changedPollTick(db); await settle()
    expect(frontId()).toBe(last)
    expectLineRoles()
  }, 60_000) // about 18 s on a loaded machine, over the 15 s default
})
