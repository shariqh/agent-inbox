// @vitest-environment jsdom
// test/dom/press-rows.test.ts — a pressed button shows at once (#669), on a plan step's controls.
//
// The same states as a question's (press-items.test.ts): sending in the same tick, the step's
// other controls held and inert, sent until the repaint, and back at rest with a reason when the
// write fails. The step's refused save (#636: re-read, then one resend) runs inside the one press.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, updateBoardRow, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, click, expectConsoleError, freshDb, reach, row, sendButton, settle,
  showInbox, type, useDomTest,
} from './harness.js'
import { pressOf, pressedControls, slowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const
const TITLE = 'Release 1.4'
const LABEL = 'Install test'
const PRESS_FAILED = 'Not sent. Try again.'
const WRITE_FAILED = 'Not sent — nothing was lost; press Send to retry.'

function seed(options: boolean, agent: string = AGENT.agent): { d: Database.Database, rowId: string } {
  db = freshDb()
  upsertBoard(db, {
    ...AGENT,
    agent,
    title: TITLE,
    rows: [
      {
        label: LABEL,
        status: 'blocked',
        note: 'The 1.4 build is ready.',
        next_step: 'Do the install test.',
        action_owner: options ? 'decision' : 'task',
        impact: 'Gates the release.',
        ...(options ? { options: [{ label: 'Ship it', recommended: true }, { label: 'Hold' }] } : {}),
      },
      { label: 'Notes', status: 'partial', note: 'Drafting.' },
    ],
  })
  return { d: db, rowId: getBoard(db, 'alpha', TITLE)!.rows.find((r) => r.label === LABEL)!.id }
}

const step = (d: Database.Database) => getBoard(d, 'alpha', TITLE)!.rows.find((r) => r.label === LABEL)!
const card = (id: string) => row(id)!.querySelector<HTMLElement>('.nrow-card')!
const pill = (scope: ParentNode, label: string) =>
  scope.querySelector<HTMLElement>(`.opt-pill[data-press-control="${`option:${label}`}"]`)
const slotText = (scope: ParentNode, id: string) => {
  const el = scope.querySelector<HTMLElement>(`.write-error[data-error-for="${id}"]`)
  return el && !el.hidden ? el.textContent : ''
}
const annotates = (bridge: { posts: Array<{ url: string }> }) => bridge.posts.filter((p) => p.url.includes('/annotate')).length

async function openStep(d: Database.Database, id: string, link = slowLink()) {
  const bridge = await bootApp(d, { interceptFetch: link.intercept })
  await showInbox()
  click(row(id))
  await settle()
  return { bridge, link }
}

describe('an option pill of a plan step (#669)', () => {
  it('is taken at once, holds the step, sends once, reads sent until the frame, then the step is answered', async () => {
    const { d, rowId } = seed(true)
    const { bridge, link } = await openStep(d, rowId)
    const labels = [...card(rowId).querySelectorAll('button')].map((b) => b.textContent)

    click(pill(card(rowId), 'Hold'))
    expect(pressOf(pill(card(rowId), 'Hold'))).toEqual(['sending', 'true'])
    expect(pressOf(pill(card(rowId), 'Ship it'))).toEqual(['held', null])
    expect(pressOf(sendButton(rowId))).toEqual(['held', null])
    for (const label of ['Needs clarification', 'Decline', 'Not now · 4h', 'Tomorrow', 'Next week']) {
      expect(pressOf(buttonLabelled(label, card(rowId))), label).toEqual(['held', null])
    }
    expect([...card(rowId).querySelectorAll('button')].map((b) => b.textContent)).toEqual(labels)
    click(pill(card(rowId), 'Ship it'))
    click(buttonLabelled('Tomorrow', card(rowId)))
    await settle()
    expect(bridge.posts.filter((p) => p.url.includes('/rows/'))).toHaveLength(1)

    link.holdReads()
    link.post('/annotate').pass()
    await settle()
    expect(pressOf(pill(card(rowId), 'Hold'))).toEqual(['sent', null])
    expect(pressOf(sendButton(rowId))).toEqual(['held', null])
    link.releaseReads()
    await settle()
    expect(step(d).annotation).toBe('Hold')
    expect(pressedControls()).toEqual([])
  })

  it('on a dropped connection is back at rest at once with its reason, and pressable again', async () => {
    const { d, rowId } = seed(true)
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/annotate failed/)

    click(pill(card(rowId), 'Hold'))
    link.post('/annotate').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    // the step's own sentence for a click that got no answer (#636), as before
    expect(slotText(card(rowId), rowId)).toBe(WRITE_FAILED)
    click(pill(card(rowId), 'Hold'))
    expect(slotText(card(rowId), rowId)).toBe('')
    expect(pressOf(pill(card(rowId), 'Hold'))).toEqual(['sending', 'true'])
    expect(annotates(bridge)).toBe(2)
    link.post('/annotate').pass()
    await settle()
    expect(step(d).annotation).toBe('Hold')
    expect(pressedControls()).toEqual([])
  })
})

describe('“I’ve done my part” on a plan step (#669)', () => {
  it('is taken at once, holds the step, reads sent until the frame, then the step is marked', async () => {
    const { d, rowId } = seed(false)
    const { bridge, link } = await openStep(d, rowId)
    const done = () => buttonLabelled('I’ve done my part', card(rowId))

    click(done())
    expect(pressOf(done())).toEqual(['sending', 'true'])
    expect(pressOf(sendButton(rowId))).toEqual(['held', null])
    expect(pressOf(buttonLabelled('Next week', card(rowId)))).toEqual(['held', null])
    click(done())
    await settle()
    expect(bridge.posts.filter((p) => p.url.includes('/handled'))).toHaveLength(1)

    link.holdReads()
    link.post('/handled').pass()
    await settle()
    expect(pressOf(done())).toEqual(['sent', null])
    link.releaseReads()
    await settle()
    expect(step(d).handled_at).not.toBeNull()
    expect(pressedControls()).toEqual([])
  })

  it('on a dropped connection is back at rest at once with a reason beside it (silent before)', async () => {
    const { d, rowId } = seed(false)
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/handled failed/)
    const done = () => buttonLabelled('I’ve done my part', card(rowId))

    click(done())
    link.post('/handled').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe(PRESS_FAILED)
    expect(step(d).handled_at).toBeNull()
    click(done())
    expect(pressOf(done())).toEqual(['sending', 'true'])
    expect(bridge.posts.filter((p) => p.url.includes('/handled'))).toHaveLength(2)
  })
})

describe('the typed answer of a plan step (#669)', () => {
  it('reads sending on Send and keeps the text; Ctrl+Enter is held; sent, then the step is answered', async () => {
    const { d, rowId } = seed(false)
    const { bridge, link } = await openStep(d, rowId)
    type(answerInput(rowId), 'installed, all green')

    click(sendButton(rowId))
    expect(pressOf(sendButton(rowId))).toEqual(['sending', 'true'])
    expect(pressOf(buttonLabelled('I’ve done my part', card(rowId)))).toEqual(['held', null])
    expect(answerInput(rowId)!.value).toBe('installed, all green')
    answerInput(rowId)!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
    await settle()
    expect(annotates(bridge)).toBe(1)

    link.holdReads()
    link.post('/annotate').pass()
    await settle()
    expect(pressOf(sendButton(rowId))).toEqual(['sent', null])
    link.releaseReads()
    await settle()
    expect(step(d).annotation).toBe('installed, all green')
    expect(pressedControls()).toEqual([])
  })

  it('on HTTP 500 is back at rest at once with today’s sentence, and the text stays in the editor', async () => {
    const { d, rowId } = seed(false)
    const { link } = await openStep(d, rowId)
    expectConsoleError(/\/annotate failed: HTTP 500/)
    type(answerInput(rowId), 'installed, all green')

    click(sendButton(rowId))
    link.post('/annotate').fail(500)
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe(WRITE_FAILED)
    expect(answerInput(rowId)!.value).toBe('installed, all green')
    expect(step(d).annotation).toBeNull()
  })

  it('keeps one press through the refused save, its re-read and its one resend (#636)', async () => {
    const { d, rowId } = seed(false)
    const { bridge, link } = await openStep(d, rowId)
    type(answerInput(rowId), 'installed, all green')
    // another row of the plan moves: the first send is refused on the plan's version
    const board = getBoard(d, 'alpha', TITLE)!
    advanceClock()
    updateBoardRow(d, {
      ...AGENT, title: TITLE, label: 'Notes', expectedBoardVersion: board.revision,
      expectedRevision: board.rows.find((r) => r.label === 'Notes')!.revision, note: 'Drafting, page two.',
    })

    click(sendButton(rowId))
    link.post('/annotate').pass()
    await settle()
    // refused, re-read, and sent once more: still the one press, still sending
    expect(annotates(bridge)).toBe(2)
    expect(pressOf(sendButton(rowId))).toEqual(['sending', 'true'])
    click(sendButton(rowId))
    await settle()
    expect(annotates(bridge)).toBe(2)
    link.post('/annotate').pass()
    await settle()
    expect(step(d).annotation).toBe('installed, all green')
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe('')
  })
})

describe('the menus of a plan step (#669)', () => {
  // each: the control's label, the route it writes to, and the sentence it gives on a dropped connection
  // (a typed-answer choice has the step's own: the click is kept as the editor's text and Send retries it)
  const cases: Array<[string, string, string]> = [
    ['Pin for later', '/later', PRESS_FAILED],
    ['Tomorrow', '/snooze', PRESS_FAILED],
    ['Needs clarification', '/annotate', WRITE_FAILED],
    ['Decline', '/annotate', WRITE_FAILED],
    ['Back in ~1 h', '/stop-waiting', PRESS_FAILED],
  ]
  for (const [label, route, sentence] of cases) {
    it(`${label}: taken at once, a second press and a sibling send nothing, a reason on a dropped connection`, async () => {
      const { d, rowId } = seed(true, 'copilot')
      const { bridge, link } = await openStep(d, rowId)
      expectConsoleError(new RegExp(`${route} failed`))
      const writes = () => bridge.posts.filter((p) => p.url.includes('/rows/')).length
      const control = () => buttonLabelled(label, card(rowId))

      click(control())
      expect(pressOf(control())).toEqual(['sending', 'true'])
      expect(pressOf(pill(card(rowId), 'Ship it'))).toEqual(['held', null])
      expect(pressOf(buttonLabelled('Next week', card(rowId)))).toEqual(['held', null])
      click(control())
      click(pill(card(rowId), 'Ship it'))
      click(buttonLabelled('Next week', card(rowId)))
      await settle()
      expect(writes()).toBe(1)

      link.post(route).drop()
      await settle()
      expect(pressedControls()).toEqual([])
      expect(slotText(card(rowId), rowId)).toBe(sentence)
      // pressable again, and a new press clears the reason in the same tick
      click(control())
      expect(slotText(card(rowId), rowId)).toBe('')
      expect(pressOf(control())).toEqual(['sending', 'true'])
      expect(writes()).toBe(2)
    })
  }
})

describe('the resend after a refused save is the same press (#669, #636)', () => {
  it('is given the 30 seconds too: held and never answered, it ends sending and says why', async () => {
    const { d, rowId } = seed(false)
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/annotate failed/)
    type(answerInput(rowId), 'installed, all green')
    const board = getBoard(d, 'alpha', TITLE)!
    advanceClock()
    updateBoardRow(d, {
      ...AGENT, title: TITLE, label: 'Notes', expectedBoardVersion: board.revision,
      expectedRevision: board.rows.find((r) => r.label === 'Notes')!.revision, note: 'Drafting, page two.',
    })

    click(sendButton(rowId))
    link.post('/annotate').pass() // refused on the plan's version; the page re-reads and sends it once more
    await settle()
    expect(annotates(bridge)).toBe(2)
    expect(link.held.map((post) => post.url)).toHaveLength(1) // the resend, waiting
    expect(pressOf(sendButton(rowId))).toEqual(['sending', 'true'])

    // the resend's own 30 seconds started a moment after the first send was answered
    await vi.advanceTimersByTimeAsync(25_000)
    expect(pressOf(sendButton(rowId))).toEqual(['sending', 'true'])
    await vi.advanceTimersByTimeAsync(6_000)
    await settle()
    expect(pressedControls()).toEqual([])
    // the step's own sentence for a send that got no answer, as before
    expect(slotText(card(rowId), rowId)).toBe(WRITE_FAILED)
    expect(answerInput(rowId)!.value).toBe('installed, all green')
    click(sendButton(rowId))
    expect(pressOf(sendButton(rowId))).toEqual(['sending', 'true'])
  })
})

describe('the same step on two surfaces (#669)', () => {
  it('shows the press on the Home card and in the opened plan at once', async () => {
    const { d, rowId } = seed(true)
    const link = slowLink()
    await bootApp(d, { interceptFetch: link.intercept })
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector(`#boards [data-row-id="${rowId}"] .answer-btn`)))
    await settle()
    const plan = () => document.querySelector<HTMLElement>(`#boards [data-row-id="${rowId}"] + .row-panel-row`)!
    expect(pill(plan(), 'Hold')).not.toBeNull()
    await showInbox()
    click(row(rowId))
    await settle()
    expect(pill(plan(), 'Hold'), 'the plan is still drawn while Home shows').not.toBeNull()

    click(pill(card(rowId), 'Hold'))
    expect(pressOf(pill(card(rowId), 'Hold'))).toEqual(['sending', 'true'])
    expect(pressOf(pill(plan(), 'Hold'))).toEqual(['sending', 'true'])
    expect(pressOf(pill(plan(), 'Ship it'))).toEqual(['held', null])
    expect(pressOf(buttonLabelled('Send', plan()))).toEqual(['held', null])
    link.post('/annotate').pass()
    await settle()
    expect(step(d).annotation).toBe('Hold')
    expect(pressedControls()).toEqual([])
  })
})

describe('a refusal ends the press at once (#669, review P2)', () => {
  it('a refused Pin for later on a step, reads held: ROW_CHANGED_REFUSAL, no press state, and a new press sends', async () => {
    localStorage.setItem('agent-inbox-later-section', 'true')
    const { d, rowId } = seed(true)
    const { bridge, link } = await openStep(d, rowId)

    click(buttonLabelled('Pin for later', card(rowId)))
    link.holdReads()
    link.post('/later').refuse()
    await settle()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe('This step changed before your click, so nothing was applied. Check it and try again.')
    click(buttonLabelled('Pin for later', card(rowId)))
    expect(bridge.posts.filter((p) => p.url.includes('/later'))).toHaveLength(2)
    link.releaseReads()
    link.post('/later').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })
})

describe('“Try again” after the limit applies a step’s choice once (#669, review F2)', () => {
  it('a timed-out option whose write landed is recognised by a re-read: no “press Send to retry”', async () => {
    const { d, rowId } = seed(true)
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/annotate failed/)

    click(pill(card(rowId), 'Hold'))
    link.holdReads()
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    // the aborted write lands on the server after the abort, before the re-read comes back
    link.post('/annotate').pass()
    await settle()
    expect(step(d).annotation).toBe('Hold')
    link.releaseReads()
    await settle()
    await settle()
    expect(answerInput(rowId)?.value ?? '').toBe('')
    expect(slotText(card(rowId), rowId)).not.toBe(WRITE_FAILED)
    expect(card(rowId).textContent).not.toContain(WRITE_FAILED)
    expect(annotates(bridge)).toBe(1)
    expect(pressedControls()).toEqual([])
  })
})
