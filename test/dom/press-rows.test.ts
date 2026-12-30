// @vitest-environment jsdom
// test/dom/press-rows.test.ts — a pressed button shows at once (#669), on a plan step's controls.
//
// The same states as a question's (press-items.test.ts): sending in the same tick, the step's
// other controls held and inert, sent until the repaint, and back at rest with a reason when the
// write fails. The step's refused save (#636: re-read, then one resend) runs inside the one press.
//
// Release 6, pull request 4: a waiting step's answer, "I've done my part", snooze and pin wait 5 s under
// the Undo line and the step leaves Home's lists while it waits and while its write is in flight (U1
// to U3); the press states are not drawn for a held way until its hold is let go with its write still
// out, when the step is back on Home and shows them. Plans still draws the held step at rest
// (test/dom/undo-held-elsewhere.test.ts). A held way is read here through what the person has after
// its write fails, is refused or times out (U6); "I'll take a while" with the Later section off is
// not held, and keeps its press look.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, insertItem, updateBoardRow, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, click, expectConsoleError, freshDb, frontId, holdPast, pollTick, queueLines, row,
  sendButton, settle, showInbox, type, useDomTest,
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

const undoWords = () => {
  const line = document.getElementById('undoLine')!
  return line.hidden ? null : line.querySelector('.undo-words')!.textContent
}
const queueIds = () => queueLines().map((line) => line.dataset.cardId!)
// where the keyboard is, read so a control drawn again in the same place reads the same
const keyboardAt = () => {
  const el = document.activeElement
  return !el || el === document.body ? 'body' : `${el.tagName}.${el.className}|${el.closest('[data-card-id]')?.getAttribute('data-card-id') ?? ''}`
}
// a second ask, so the queue has a place to come back to and the keyboard somewhere to be (U6)
function otherAsk(d: Database.Database): void {
  advanceClock()
  insertItem(d, { ...AGENT, kind: 'question', title: 'Tag the release?' })
}

// U6: the press holds the step under the Undo line (`words`) and the next ask comes forward with the
// keyboard; 5 s later the write goes and `end` answers it. The step is back in its queue place, the ask
// in front and the keyboard stay where they were (U6), and the person opens the step again.
async function heldThenBack(id: string, link: ReturnType<typeof slowLink>, pressIt: () => void, words: string, end: () => void | Promise<void>) {
  const order = queueIds()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  pressIt()
  await settle()
  expect(undoWords()).toBe(words)
  expect(row(id), 'the step leaves the queue at the press').toBeNull()
  expect(link.held, 'nothing is sent during the hold').toEqual([])
  const front = frontId()
  const focused = keyboardAt()
  await holdPast()
  await end()
  await settle()
  expect(queueIds(), 'back in its queue place').toEqual(order)
  expect(frontId(), 'the ask in front stays').toBe(front)
  expect(keyboardAt(), 'the keyboard stays').toBe(focused)
  click(row(id))
  await settle()
}

async function openStep(d: Database.Database, id: string, link = slowLink()) {
  const bridge = await bootApp(d, { interceptFetch: link.intercept })
  await showInbox()
  click(row(id))
  await settle()
  return { bridge, link }
}

describe('an option pill of a plan step (#669)', () => {
  it('held, then a dropped connection: back in its queue place with its reason and the choice in the editor, and pressable again', async () => {
    const { d, rowId } = seed(true)
    otherAsk(d)
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/annotate failed/)

    await heldThenBack(rowId, link, () => click(pill(card(rowId), 'Hold')), 'Answered “Hold” · Do the install test.', () => link.post('/annotate').drop())
    expect(pressedControls()).toEqual([])
    // the step's own sentence for a click that got no answer (#636), as before
    expect(slotText(card(rowId), rowId)).toBe(WRITE_FAILED)
    expect(answerInput(rowId)!.value).toBe('Hold')
    click(pill(card(rowId), 'Hold'))
    await settle()
    expect(undoWords()).toBe('Answered “Hold” · Do the install test.')
    await holdPast()
    expect(annotates(bridge)).toBe(2)
    link.post('/annotate').pass()
    await settle()
    expect(step(d).annotation).toBe('Hold')
    expect(pressedControls()).toEqual([])
  })
})

describe('“I’ve done my part” on a plan step (#669)', () => {
  it('held, then a dropped connection: back in its queue place with a reason beside it (silent before)', async () => {
    const { d, rowId } = seed(false)
    otherAsk(d)
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/handled failed/)
    const done = () => buttonLabelled('I’ve done my part', card(rowId))

    await heldThenBack(rowId, link, () => click(done()), 'Marked done · Do the install test.', () => link.post('/handled').drop())
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(card(rowId), rowId), 'U6: today’s reason beside the step').toBe(PRESS_FAILED)
    expect(step(d).handled_at).toBeNull()
    click(done())
    await settle()
    expect(undoWords()).toBe('Marked done · Do the install test.')
    await holdPast()
    expect(bridge.posts.filter((p) => p.url.includes('/handled'))).toHaveLength(2)
  })
})

describe('the typed answer of a plan step (#669)', () => {
  it('held, then HTTP 500: back in its queue place with today’s sentence, and the text stays in the editor', async () => {
    const { d, rowId } = seed(false)
    otherAsk(d)
    const { link } = await openStep(d, rowId)
    expectConsoleError(/\/annotate failed: HTTP 500/)
    type(answerInput(rowId), 'installed, all green')

    await heldThenBack(rowId, link, () => click(sendButton(rowId)), 'Sent “installed, all green” · Do the install test.', () => link.post('/annotate').fail(500))
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe(WRITE_FAILED)
    expect(answerInput(rowId)!.value).toBe('installed, all green')
    expect(step(d).annotation).toBeNull()
  })

  it('a held Send refused on the plan’s version re-reads and sends once more, once (#636)', async () => {
    const { d, rowId } = seed(false)
    otherAsk(d)
    const link = slowLink()
    // another row of the plan moves as the held Send leaves, after the page's last read: the send is
    // refused on the plan's version (a poll inside the hold would have shown it, H20)
    let moved = false
    const bridge = await bootApp(d, {
      interceptFetch: async (input, init, next) => {
        if (!moved && init?.method === 'POST' && String(input).includes('/annotate')) {
          moved = true
          const board = getBoard(d, 'alpha', TITLE)!
          advanceClock()
          updateBoardRow(d, {
            ...AGENT, title: TITLE, label: 'Notes', expectedBoardVersion: board.revision,
            expectedRevision: board.rows.find((r) => r.label === 'Notes')!.revision, note: 'Drafting, page two.',
          })
        }
        return link.intercept(input, init, next)
      },
    })
    await showInbox()
    click(row(rowId))
    await settle()
    type(answerInput(rowId), 'installed, all green')

    click(sendButton(rowId))
    await settle()
    expect(undoWords()).toBe('Sent “installed, all green” · Do the install test.')
    await holdPast()
    link.post('/annotate').pass()
    await settle()
    // refused, re-read, and sent once more
    expect(annotates(bridge)).toBe(2)
    link.post('/annotate').pass()
    await settle()
    expect(annotates(bridge)).toBe(2)
    expect(step(d).annotation).toBe('installed, all green')
    expect(pressedControls()).toEqual([])
    expect(document.querySelector(`.write-error[data-error-for="${rowId}"]:not([hidden])`)?.textContent ?? '').toBe('')
  })
})

describe('the menus of a plan step (#669)', () => {
  // "I'll take a while" with the Later section off is not held (U3): taken at once, a second press and a
  // sibling send nothing, a reason on a dropped connection
  it('Back in ~1 h: taken at once, a second press and a sibling send nothing, a reason on a dropped connection', async () => {
    localStorage.setItem('agent-inbox-later-section', 'false')
    const { d, rowId } = seed(true, 'copilot')
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/stop-waiting failed/)
    const writes = () => bridge.posts.filter((p) => p.url.includes('/rows/')).length
    const control = () => buttonLabelled('Back in ~1 h', card(rowId))

    click(control())
    expect(pressOf(control())).toEqual(['sending', 'true'])
    expect(pressOf(pill(card(rowId), 'Ship it'))).toEqual(['held', null])
    expect(pressOf(buttonLabelled('Next week', card(rowId)))).toEqual(['held', null])
    click(control())
    click(pill(card(rowId), 'Ship it'))
    click(buttonLabelled('Next week', card(rowId)))
    await settle()
    expect(writes()).toBe(1)

    link.post('/stop-waiting').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe(PRESS_FAILED)
    // pressable again, and a new press clears the reason in the same tick
    click(control())
    expect(slotText(card(rowId), rowId)).toBe('')
    expect(pressOf(control())).toEqual(['sending', 'true'])
    expect(writes()).toBe(2)
  })

  it('Tomorrow: held, then a dropped connection: back in its queue place with a reason, and pressable again', async () => {
    const { d, rowId } = seed(true, 'copilot')
    otherAsk(d)
    const { bridge, link } = await openStep(d, rowId)
    expectConsoleError(/\/snooze failed/)
    const writes = () => bridge.posts.filter((p) => p.url.includes('/rows/')).length

    await heldThenBack(rowId, link, () => click(buttonLabelled('Tomorrow', card(rowId))), 'Back tomorrow · Do the install test.', () => link.post('/snooze').drop())
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(card(rowId), rowId), 'U6: today’s reason beside the step').toBe(PRESS_FAILED)
    click(buttonLabelled('Tomorrow', card(rowId)))
    await settle()
    expect(undoWords()).toBe('Back tomorrow · Do the install test.')
    await holdPast()
    expect(writes()).toBe(2)
  })
})

describe('the resend after a refused save is the same press (#669, #636)', () => {
  it('a held Send’s resend that never answers: after 30 s the text is in the editor with the step’s own sentence', async () => {
    expectConsoleError(/\/annotate failed/)
    const { d, rowId } = seed(false)
    otherAsk(d)
    const link = slowLink()
    let moved = false
    const bridge = await bootApp(d, {
      interceptFetch: async (input, init, next) => {
        // another row moves as the held Send leaves (see the test above)
        if (!moved && init?.method === 'POST' && String(input).includes('/annotate')) {
          moved = true
          const board = getBoard(d, 'alpha', TITLE)!
          advanceClock()
          updateBoardRow(d, {
            ...AGENT, title: TITLE, label: 'Notes', expectedBoardVersion: board.revision,
            expectedRevision: board.rows.find((r) => r.label === 'Notes')!.revision, note: 'Drafting, page two.',
          })
        }
        return link.intercept(input, init, next)
      },
    })
    await showInbox()
    click(row(rowId))
    await settle()
    type(answerInput(rowId), 'installed, all green')

    click(sendButton(rowId))
    await settle()
    await holdPast()
    link.post('/annotate').pass() // refused on the plan's version; the page re-reads and sends it once more
    await settle()
    expect(annotates(bridge)).toBe(2)
    expect(link.held.map((post) => post.url)).toHaveLength(1) // the resend, waiting
    expect(row(rowId), 'out of the queue while its resend is out').toBeNull()

    // the hold is let go 30 s after the first write went
    await vi.advanceTimersByTimeAsync(31_000)
    await settle()
    expect(pressedControls()).toEqual([])
    click(row(rowId))
    await settle()
    // the step's own sentence for a send that got no answer, as before
    expect.soft(slotText(card(rowId), rowId), 'U6: today’s sentence beside the step').toBe(WRITE_FAILED)
    expect(answerInput(rowId)!.value).toBe('installed, all green')
  })
})

describe('a held step whose hold is let go while its write is still out shows the press', () => {
  it('a resend still out at 30 s: back on Home its options read sending and held, another option sends nothing, and after the limit it is pressable again', async () => {
    expectConsoleError(/\/annotate failed/)
    const { d, rowId } = seed(true)
    otherAsk(d)
    const { bridge, link } = await openStep(d, rowId)
    click(pill(card(rowId), 'Ship it'))
    await settle()
    await holdPast()
    await vi.advanceTimersByTimeAsync(29_000)
    link.post('/annotate').refuse() // refused on its versions: the page re-reads and sends it once more
    await settle()
    expect(annotates(bridge)).toBe(2)
    expect(link.held).toHaveLength(1) // the resend, waiting

    // the hold is let go 30 s after the first write went: the step is back on Home while its resend is out
    await vi.advanceTimersByTimeAsync(2_000)
    await settle()
    click(row(rowId))
    await settle()
    expect(pressOf(pill(card(rowId), 'Ship it'))).toEqual(['sending', 'true'])
    expect(pill(card(rowId), 'Hold')!.getAttribute('data-press')).toBe('held')
    expect(pill(card(rowId), 'Hold')!.getAttribute('aria-disabled')).toBe('true')
    click(pill(card(rowId), 'Hold'))
    await settle()
    expect(undoWords(), 'a held control takes no press').toBeNull()
    expect(annotates(bridge)).toBe(2)

    // the resend gets no answer within its 30 s: the controls are at rest with the step's sentence
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    link.post('/annotate').drop()
    await settle()
    if (!row(rowId)?.querySelector('.nrow-card')) click(row(rowId))
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe(WRITE_FAILED)
    click(pill(card(rowId), 'Hold'))
    await settle()
    expect(undoWords()).toBe('Answered “Hold” · Do the install test.')
    await holdPast()
    link.post('/annotate').pass()
    await settle()
    expect(annotates(bridge)).toBe(3)
    expect(step(d).annotation).toBe('Hold')
  })
})

describe('a refusal ends the press at once (#669, review P2)', () => {
  it('a held Pin for later on a step, then refused: back in its queue place with ROW_CHANGED_REFUSAL, and a new press holds it again', async () => {
    localStorage.setItem('agent-inbox-later-section', 'true')
    const { d, rowId } = seed(true)
    otherAsk(d)
    const { bridge, link } = await openStep(d, rowId)

    await heldThenBack(rowId, link, () => click(buttonLabelled('Pin for later', card(rowId))), 'Pinned for later · Do the install test.', () => link.post('/later').refuse())
    expect(pressedControls()).toEqual([])
    expect(slotText(card(rowId), rowId)).toBe('This step changed before your click, so nothing was applied. Check it and try again.')
    click(buttonLabelled('Pin for later', card(rowId)))
    await settle()
    expect(undoWords()).toBe('Pinned for later · Do the install test.')
    await holdPast()
    expect(bridge.posts.filter((p) => p.url.includes('/later'))).toHaveLength(2)
    link.post('/later').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })
})

describe('“Try again” after the limit applies a step’s choice once (#669, review F2)', () => {
  it('a held option whose write landed after its hold was let go is read as answered: no “press Send to retry”', async () => {
    expectConsoleError(/\/annotate failed/)
    const { d, rowId } = seed(true)
    otherAsk(d)
    const { bridge, link } = await openStep(d, rowId)

    click(pill(card(rowId), 'Hold'))
    await settle()
    await holdPast()
    link.holdReads()
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    // the write lands on the server after its hold was let go, before the page reads again
    link.post('/annotate').pass()
    await settle()
    expect(step(d).annotation).toBe('Hold')
    link.releaseReads()
    await settle()
    await pollTick()
    await settle()
    // answered: the step is in its fold, and opened there it says nothing of a send to retry (L8)
    expect(queueIds()).not.toContain(rowId)
    click(row(rowId))
    await settle()
    expect(answerInput(rowId)?.value ?? '').toBe('')
    expect(slotText(card(rowId), rowId)).not.toBe(WRITE_FAILED)
    expect(card(rowId).textContent).not.toContain(WRITE_FAILED)
    expect(annotates(bridge)).toBe(1)
    expect(pressedControls()).toEqual([])
  })
})
