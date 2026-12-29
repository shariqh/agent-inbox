// @vitest-environment jsdom
// The harness undoes the holds a test leaves behind (release 6, U2). jsdom's window lives for the
// whole file, and so do the hide and close listeners of every page booted in it, so a hold one test
// left (it ended, or failed, inside the 5 s) would otherwise be sent by the NEXT test's hide or
// close, through that test's fetch. These two run in order and are coupled on purpose.
// Fixtures: project garden, agent planter.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, buttonLabelled, click, freshDb, pollTick, settle, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'garden', stream: 'main', agent: 'planter' } as const
const line = () => document.getElementById('undoLine')!

// the ask the first test leaves held
let leftId = ''

async function boot(title: string) {
  db = freshDb()
  const id = insertItem(db, { ...AGENT, kind: 'question', title })
  const bridge = await bootApp(db)
  await showInbox()
  await pollTick()
  return { id, bridge }
}

describe('the harness undoes a hold a test leaves behind', () => {
  it('a test that ends inside the 5 s leaves a hold', async () => {
    const { id, bridge } = await boot('Which soil for the raised beds?')
    const card = document.querySelector<HTMLElement>('#needsYouList .queue-list > .nrow[data-open="1"] .nrow-card')!
    click(card.querySelector('.ask-more > summary'))
    click(buttonLabelled('Resolve', card))
    await settle()
    expect(line().hidden, 'the hold is running when this test ends').toBe(false)
    expect(bridge.posts.map((p) => p.url)).toEqual([])
    leftId = id
  })

  it('the next test hides the window and sends nothing of it', async () => {
    expect(leftId).not.toBe('')
    const { bridge } = await boot('How tall should the fence be?')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('beforeunload'))
      await settle()
    } finally {
      Reflect.deleteProperty(document, 'visibilityState')
    }
    expect(bridge.posts.map((p) => p.url).filter((u) => u.includes(leftId))).toEqual([])
    expect(line().hidden).toBe(true)
  })
})
