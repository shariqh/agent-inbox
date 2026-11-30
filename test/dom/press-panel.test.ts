// @vitest-environment jsdom
// test/dom/press-panel.test.ts — a pressed button shows at once (#669), on the session panel's own controls.
//
// The panel's Acknowledge, its Snooze 4h icon and its Pin icon are presses of the ask they sit under, like
// the controls of the card in Home: taken at once, inert in flight, and a reason beside the ask on a failure.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getItem, insertItem, upsertActivity } from '../../src/store.js'
import {
  advanceClock, bootApp, buttonLabelled, click, expectConsoleError, freshDb, settle, useDomTest,
} from './harness.js'
import { pressOf, pressedControls, slowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const
const PRESS_FAILED = 'Not sent. Try again.'

const panel = () => document.querySelector<HTMLElement>('#dashboard .dash-focus')!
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
  click(document.querySelector<HTMLElement>('#dashboard [data-session-card="session:here"] .sc-doing'))
  await settle()
  return { bridge, link }
}
const writes = (bridge: { posts: Array<{ url: string }> }) => bridge.posts.filter((p) => p.url.includes('/api/items/')).length

describe('the session panel’s controls (#669)', () => {
  it('Acknowledge on a hand-off: taken at once, inert in flight, a reason beside it on a dropped connection', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, session: 'here', kind: 'done', title: 'Draft is ready', detail: 'It is written.', next_step: 'Review the draft.' })
    const { bridge, link } = await openPanel(db)
    expectConsoleError(/\/acknowledge failed/)

    click(buttonLabelled('Acknowledge', block(id)))
    expect(pressOf(buttonLabelled('Acknowledge', block(id)))).toEqual(['sending', 'true'])
    expect(pressOf(askAction(id, 'snooze'))).toEqual(['held', null])
    click(buttonLabelled('Acknowledge', block(id)))
    click(askAction(id, 'snooze'))
    click(askAction(id, 'pin'))
    await settle()
    expect(writes(bridge)).toBe(1)

    link.post('/acknowledge').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    click(buttonLabelled('Acknowledge', block(id)))
    expect(slotText(id)).toBe('')
    expect(writes(bridge)).toBe(2)
    link.post('/acknowledge').pass()
    await settle()
    expect(getItem(db, id)).toMatchObject({ status: 'resolved', outcome: 'Acknowledged' })
    expect(pressedControls()).toEqual([])
  })

  for (const [name, route, label] of [['snooze', '/snooze', 'Snooze 4h icon'], ['pin', '/later', 'Pin icon']] as const) {
    it(`the ${label}: taken at once, inert in flight, a reason on a dropped connection`, async () => {
      db = freshDb()
      const id = insertItem(db, { ...AGENT, session: 'here', kind: 'question', title: 'Ship 1.4?' })
      const { bridge, link } = await openPanel(db)
      expectConsoleError(new RegExp(`${route} failed`))
      const other = name === 'snooze' ? 'pin' : 'snooze'

      click(askAction(id, name))
      expect(pressOf(askAction(id, name))).toEqual(['sending', 'true'])
      expect(pressOf(askAction(id, other))).toEqual(['held', null])
      expect(pressOf(buttonLabelled('Send', block(id)))).toEqual(['held', null])
      click(askAction(id, name))
      click(askAction(id, other))
      await settle()
      expect(writes(bridge)).toBe(1)

      link.post(route).drop()
      await settle()
      expect(pressedControls()).toEqual([])
      expect(slotText(id)).toBe(PRESS_FAILED)
      click(askAction(id, name))
      expect(pressOf(askAction(id, name))).toEqual(['sending', 'true'])
      expect(writes(bridge)).toBe(2)
    })
  }
})
