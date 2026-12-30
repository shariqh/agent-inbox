// @vitest-environment jsdom
// Release 6: while an ask waits, Home hides its lanes (body.home-waits hides #dashboard, W73). A landing that would
// put focus on #dashboard or in a lane puts it on the title of the ask in front instead, the place Home's own landing
// uses (showFront); calm Home, with nothing waiting, keeps the landing it had. Each way back to Home has its test:
// G D, the launcher's Home, the rail's Home button, and back from a session page by Escape or its back button.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordActivityCall, upsertActivity } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, frontId, pollTick, searchFor, settle, setViewport, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'garden', stream: 'main', agent: 'claude-code' } as const
function work(d: Database.Database, session: string, doing: string) {
  upsertActivity(d, { ...AGENT, session, doing })
  recordActivityCall(d, session)
  advanceClock()
}
function ask(d: Database.Database, title: string): string {
  const id = insertItem(d, { ...AGENT, kind: 'question', title, options: [{ label: 'Loam', recommended: true }, { label: 'Compost mix' }] })
  advanceClock()
  return id
}
function press(key: string, target: EventTarget = document.activeElement ?? document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}
async function goHome() {
  press('g')
  press('d')
  await settle()
}
const waits = () => document.body.classList.contains('home-waits')
const title = () => document.getElementById('askTitle')
const lanes = () => document.getElementById('dashboard')!
const openOf = (session: string) => document.querySelector<HTMLElement>(`[data-session-card="session:${session}"] [data-ah-action="open"]`)!
const page = () => document.getElementById('dashFocus') as HTMLElement

async function boot(d: Database.Database) {
  setViewport('wide')
  await bootApp(d)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
}

describe('a landing on Home while an ask waits (release 6, W73)', () => {
  it('G D lands on the ask in front\'s title, from Home and from another page', async () => {
    db = freshDb()
    const soil = ask(db, 'Which soil for the raised beds?')
    await boot(db)
    expect(waits()).toBe(true)
    await goHome()
    expect(frontId()).toBe(soil)
    expect(document.activeElement).toBe(title())
    press('g')
    press('p')
    await settle()
    expect(document.getElementById('boards')!.hidden).toBe(false)
    await goHome()
    expect(waits()).toBe(true)
    expect(document.activeElement).toBe(title())
    expect(lanes().contains(document.activeElement)).toBe(false)
  })

  it('G D on calm Home keeps its landing on #dashboard', async () => {
    db = freshDb()
    work(db, 'g1', 'Weeding the beds')
    await boot(db)
    expect(waits()).toBe(false)
    await goHome()
    expect(document.activeElement).toBe(lanes())
  })

  it('the launcher\'s Home lands on the ask in front\'s title', async () => {
    db = freshDb()
    ask(db, 'Which soil for the raised beds?')
    await boot(db)
    press('g')
    press('p')
    await settle()
    await searchFor('Home')
    click(document.querySelector('#searchResults [data-entry="go:dashboard"]'))
    await settle()
    expect(waits()).toBe(true)
    expect(document.activeElement).toBe(title())
  })

  it('the launcher\'s Home on calm Home lands on #dashboard', async () => {
    db = freshDb()
    work(db, 'g1', 'Weeding the beds')
    await boot(db)
    await searchFor('Home')
    click(document.querySelector('#searchResults [data-entry="go:dashboard"]'))
    await settle()
    expect(waits()).toBe(false)
    expect(document.activeElement).toBe(lanes())
  })

  it('the rail\'s Home button keeps focus on itself, never in the hidden lanes', async () => {
    db = freshDb()
    ask(db, 'Which soil for the raised beds?')
    await boot(db)
    press('g')
    press('p')
    await settle()
    const home = document.querySelector<HTMLElement>('#tabs .tab[data-tab="dashboard"]')!
    home.focus()
    click(home)
    await settle()
    expect(waits()).toBe(true)
    expect(document.activeElement).toBe(document.querySelector('#tabs .tab[data-tab="dashboard"]'))
    expect(lanes().contains(document.activeElement)).toBe(false)
  })

  for (const way of ['Escape', 'the back button'] as const) {
    it(`back from a session page by ${way}: an opener in the lanes gives way to the ask in front's title once an ask waits`, async () => {
      db = freshDb()
      work(db, 'g1', 'Weeding the beds')
      await boot(db)
      expect(waits()).toBe(false)
      openOf('g1').focus()
      click(openOf('g1'))
      await settle()
      expect(page().hidden).toBe(false)
      const soil = ask(db, 'Which soil for the raised beds?')
      await pollTick()
      await settle()
      if (way === 'Escape') press('Escape')
      else click(page().querySelector('.sp-back'))
      await settle()
      expect(page().hidden).toBe(true)
      expect(waits()).toBe(true)
      expect(frontId()).toBe(soil)
      expect(document.activeElement).toBe(title())
      expect(lanes().contains(document.activeElement)).toBe(false)
    })
  }

  it('back from a session page on calm Home still lands on its opener in the lanes', async () => {
    db = freshDb()
    work(db, 'g1', 'Weeding the beds')
    await boot(db)
    openOf('g1').focus()
    click(openOf('g1'))
    await settle()
    press('Escape')
    await settle()
    expect(waits()).toBe(false)
    expect(document.activeElement).toBe(openOf('g1'))
  })
})
