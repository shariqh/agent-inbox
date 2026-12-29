// @vitest-environment jsdom
// Release 6, pull request 4: Undo brings the ask back in front (U6), and Z and ⌘Z undo the newest
// hold outside a field and a dialog, calling preventDefault only then (K9). Keys first (W47).
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, click, freshDb, frontId, holdPast, pollTick, queueLines, sendButton,
  settle, showInbox, type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })
// each DOM file keeps its own fixture agent and store, as the older DOM tests do (the harness exports neither)
const AGENT = { project: 'garden', stream: 'main', agent: 'planter' } as const
function open(): Database.Database {
  db = freshDb()
  return db
}
// the queue's ids in order, read through pull request 2's harness helper queueLines()
const queueIds = () => queueLines().map((line) => line.dataset.cardId!)

const FRONT = '#needsYouList .queue-list > .nrow[data-open="1"] .nrow-card'
const resolveFront = () => { const c = document.querySelector<HTMLElement>(FRONT)!; click(c.querySelector('.ask-more > summary')); click(buttonLabelled('Resolve', c)) }
const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  return e
}
const held = () => !document.getElementById('undoLine')!.hidden

async function boot() {
  const db = open()
  const titles = ['Which soil for the raised beds?', 'How tall should the fence be?', 'Plant the tomatoes this week?']
  for (const title of titles) { advanceClock(); insertItem(db, { ...AGENT, project: 'garden', kind: 'question', title, options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }) }
  const bridge = await bootApp(db)
  await showInbox()
  await pollTick()
  return { bridge, order: queueIds() }
}

describe('Z and ⌘Z (K9)', () => {
  it('undo the newest hold outside fields and dialogs, and leave the key alone otherwise', async () => {
    const { bridge, order: [a] } = await boot()
    resolveFront()
    await settle()
    const z = key({ key: 'z' })
    await settle()
    expect(z.defaultPrevented).toBe(true)
    expect(held()).toBe(false)
    expect(frontId()).toBe(a)
    expect(document.activeElement?.id).toBe('askTitle')

    resolveFront()
    await settle()
    expect(key({ key: 'z', metaKey: true }).defaultPrevented).toBe(true)
    expect(held()).toBe(false)

    resolveFront()
    await settle()
    expect(key({ key: 'z', ctrlKey: true }).defaultPrevented).toBe(true)
    expect(held()).toBe(false)

    // nothing held: the key is left to the page and the Edit menu, and nothing shows
    expect(key({ key: 'z' }).defaultPrevented).toBe(false)
    expect(key({ key: 'z', metaKey: true }).defaultPrevented).toBe(false)
    expect(document.getElementById('status')!.textContent).toBe('')

    // Shift, Alt and a repeat do not undo
    resolveFront()
    await settle()
    expect(key({ key: 'Z', shiftKey: true }).defaultPrevented).toBe(false)
    expect(key({ key: 'z', altKey: true }).defaultPrevented).toBe(false)
    expect(key({ key: 'z', repeat: true }).defaultPrevented).toBe(false)
    expect(held()).toBe(true)

    // on a focused button it undoes (K9 branches before nativeKeyOwner)
    const priority = document.getElementById('priorityMenu')!
    priority.focus()
    expect(key({ key: 'z' }, priority).defaultPrevented).toBe(true)
    expect(held()).toBe(false)

    // in a field it types: nothing undone, nothing prevented
    resolveFront()
    await settle()
    const field = answerInput(frontId()!)!
    field.focus()
    expect(key({ key: 'z' }, field).defaultPrevented).toBe(false)
    expect(key({ key: 'z', metaKey: true }, field).defaultPrevented).toBe(false)
    expect(held()).toBe(true)

    // in a dialog (the Keys sheet) it does nothing
    field.blur()
    key({ key: '?', shiftKey: true })
    await settle()
    expect(document.getElementById('keyboardbox')!.hidden).toBe(false)
    expect(key({ key: 'z' }).defaultPrevented).toBe(false)
    expect(held()).toBe(true)
    key({ key: 'Escape' })
    await settle()

    // on Find it undoes, and the page stays Find
    click(document.querySelector('#tabs [data-tab="find"]'))
    await settle()
    expect(key({ key: 'z' }).defaultPrevented).toBe(true)
    expect(held()).toBe(false)
    expect(document.getElementById('find')!.hidden).toBe(false)

    await holdPast()
    expect(bridge.posts.filter((p) => p.url.endsWith('/resolve'))).toEqual([])
  })

  it('Undo puts the ask back in front, its title focused and its typed answer intact (U6)', async () => {
    const { order: [a] } = await boot()
    type(answerInput(a!)!, 'In March')
    click(sendButton(a!))
    await settle()
    expect(frontId()).not.toBe(a)
    click(document.querySelector('#undoLine .undo-line-btn'))
    await settle()
    expect(frontId()).toBe(a)
    expect(document.activeElement?.id).toBe('askTitle')
    expect(answerInput(a!)!.value).toBe('In March')
  })

  it('Undo off Home leaves the page and the focus where they are', async () => {
    await boot()
    resolveFront()
    await settle()
    click(document.querySelector('#tabs [data-tab="boards"]'))
    await settle()
    const before = document.activeElement
    click(document.querySelector('#undoLine .undo-line-btn'))
    await settle()
    expect(document.getElementById('boards')!.hidden).toBe(false)
    expect(document.activeElement).toBe(before)
  })
})
