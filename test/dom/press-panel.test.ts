// @vitest-environment jsdom
// test/dom/press-panel.test.ts — a pressed button shows at once (#669), on the session panel's own controls.
//
// The panel's Acknowledge, its Snooze 4h icon and its Pin icon are presses of the ask they sit under, like
// the controls of the card in Home: taken at once, inert in flight, and a reason beside the ask on a failure.
//
// Release 6, pull request 4: on a waiting ask all three wait 5 s under the Undo line, and the ask leaves
// the panel while it waits and while its write is in flight (U1 to U3). The panel is read here through
// what the person has after a held write fails (U6): the page stays, and the ask is back in the panel.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertActivity } from '../../src/store.js'
import {
  advanceClock, bootApp, click, expectConsoleError, freshDb, holdPast, settle, useDomTest,
} from './harness.js'
import { pressedControls, slowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const
const PRESS_FAILED = 'Not sent. Try again.'

const panel = () => document.querySelector<HTMLElement>('#dashFocus')!
const block = (id: string) => panel().querySelector<HTMLElement>(`[data-panel-ask="${id}"]`)!
const askAction = (id: string, name: string) => block(id).querySelector<HTMLButtonElement>(`[data-ask-action="${name}"]`)
const slotText = (id: string) => {
  const el = block(id).querySelector<HTMLElement>(`.write-error[data-error-for="${id}"]`)
  return el && !el.hidden ? el.textContent : ''
}

async function openPanel(d: Database.Database) {
  upsertActivity(d, { ...AGENT, session: 'here', doing: 'Working on it', idle: false })
  advanceClock()
  const link = slowLink()
  const bridge = await bootApp(d, { interceptFetch: link.intercept })
  click(document.querySelector<HTMLElement>('[data-session-card="session:here"] .sc-doing'))
  await settle()
  return { bridge, link }
}
const writes = (bridge: { posts: Array<{ url: string }> }) => bridge.posts.filter((p) => p.url.includes('/api/items/')).length

const undoWords = () => {
  const line = document.getElementById('undoLine')!
  return line.hidden ? null : line.querySelector('.undo-words')!.textContent
}

describe('the session panel’s controls (#669)', () => {
  it('the Snooze 4h icon: held, then a dropped connection: the ask is back in the panel with a reason, and pressable again', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, session: 'here', kind: 'question', title: 'Ship 1.4?' })
    const { bridge, link } = await openPanel(db)
    expectConsoleError(/\/snooze failed/)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)

    click(askAction(id, 'snooze'))
    await settle()
    expect(undoWords()).toBe('Not now, back in 4 hours · Ship 1.4?')
    expect(panel().querySelector(`[data-panel-ask="${id}"]`), 'the ask leaves the panel at the press').toBeNull()
    expect(writes(bridge)).toBe(0)
    await holdPast()
    expect(writes(bridge)).toBe(1)
    link.post('/snooze').drop()
    await settle()
    // the page stays (U6), and the ask is back in the panel
    expect(panel().hidden).toBe(false)
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(id), 'U6: today’s reason beside the ask').toBe(PRESS_FAILED)
    click(askAction(id, 'snooze'))
    await settle()
    expect(undoWords()).toBe('Not now, back in 4 hours · Ship 1.4?')
    await holdPast()
    expect(writes(bridge)).toBe(2)
  })
})
