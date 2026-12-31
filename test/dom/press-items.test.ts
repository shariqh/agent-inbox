// @vitest-environment jsdom
// test/dom/press-items.test.ts — a pressed button shows at once (#669), on a question's controls.
//
// Over a slow link (about 0.8 s a round trip) a press used to change nothing on screen until the
// write AND a whole reload had come back, a second press sent a second request, and most failures
// were silent. Now, in the same tick as the press, the pressed control reads data-press="sending"
// (aria-busy) and every other control of the ask "held"; nothing more is sent until it ends; an
// answer that took it reads "sent" until the repaint; a failure puts every control back at rest
// at once with a reason in the ask's failure slot; and a write a press made is given 30 s.
//
// Release 6, pull request 4: a way of handling a waiting question waits 5 s under the Undo line and
// leaves every list while it waits and while its write is in flight (U1 to U3); the Undo line is the
// feedback at the press, and the press states are not drawn for it. The press look is read here on
// the controls that are not held, those of an answered question (Resolve, Dismiss); a held way is read
// through what the person has after its write fails, is refused or times out (U6).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getItem, insertItem, replyItem } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, buttonLabelled, click, expectConsoleError, freshDb, frontId, holdPast, queueLines, repaint, row,
  sendButton, settle, showInbox, type, useDomTest, openMore,
} from './harness.js'
import { pressOf, pressedControls, slowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const
const PRESS_FAILED = 'Not sent. Try again.'
const PRESS_TIMED_OUT = 'No answer after 30 seconds. Try again.'
const WRITE_FAILED = 'Not sent — nothing was lost; press Send to retry.'

function question(d: Database.Database, extra: Record<string, unknown> = {}): string {
  return insertItem(d, {
    ...AGENT,
    kind: 'question',
    title: 'Ship 1.4?',
    options: [{ label: 'Ship it', recommended: true, detail: 'The build is green.' }, { label: 'Hold' }],
    ...extra,
  })
}

// an answered question waits on no one, so its Resolve and Dismiss are sent at once (U3)
function answered(d: Database.Database): string {
  const id = question(d)
  expect(replyItem(d, id, 'Hold').ok).toBe(true)
  return id
}

const card = (id: string) => row(id)!.querySelector<HTMLElement>('.nrow-card')!
const pill = (id: string, label: string) =>
  card(id).querySelector<HTMLElement>(`.opt-pill[data-press-control="${`option:${label}`}"]`)
const slot = (id: string) => card(id).querySelector<HTMLElement>(`.write-error[data-error-for="${id}"]`)
const slotText = (id: string) => {
  const el = slot(id)
  return el && !el.hidden ? el.textContent : ''
}
const posts = (bridge: { posts: Array<{ url: string }> }, part: string) => bridge.posts.filter((p) => p.url.includes(part)).length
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
const foldLines = () => [...document.querySelectorAll('.stale-drafts-fold .stale-draft-line')].map((el) => el.textContent ?? '')
// a second ask, so the queue has a place to come back to and the keyboard somewhere to be (U6)
function otherAsk(d: Database.Database): string {
  advanceClock()
  return insertItem(d, { ...AGENT, kind: 'question', title: 'Tag the release?' })
}

async function openAsk(d: Database.Database, id: string, link = slowLink()) {
  const bridge = await bootApp(d, { interceptFetch: link.intercept })
  await showInbox()
  click(row(id))
  await settle()
  return { bridge, link }
}

// U6: the press holds the ask under the Undo line (`words`) and the next ask comes forward with the
// keyboard; 5 s later the write goes and `end` answers it. The ask is back in its queue place, the ask
// in front and the keyboard stay where they were (U6), and the person opens the ask again.
async function heldThenBack(id: string, link: ReturnType<typeof slowLink>, pressIt: () => void, words: string, end: () => void | Promise<void>) {
  const order = queueIds()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  pressIt()
  await settle()
  expect(undoWords()).toBe(words)
  expect(row(id), 'the ask leaves the queue at the press').toBeNull()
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

describe('an option pill of a question (#669)', () => {
  it('held, then HTTP 500: back in its queue place with a reason, its answer kept in the unsent responses, and a new press clears it', async () => {
    db = freshDb()
    const id = question(db)
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed: HTTP 500/)

    await heldThenBack(id, link, () => click(pill(id, 'Hold')), 'Answered “Hold” · Ship 1.4?', () => link.post('/reply').fail(500))
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(id), 'U6: today’s reason beside the ask').toBe(PRESS_FAILED)
    // what reached the unsent responses before the hold still does
    expect(foldLines().some((line) => line.includes('Hold'))).toBe(true)

    // pressable again: a new press of the kept answer clears the reason and replays it at once (U3: a
    // replay is not held)
    click(pill(id, 'Hold'))
    expect(slotText(id)).toBe('')
    await settle()
    expect(undoWords()).toBeNull()
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
    expect(pressedControls()).toEqual([])
  })

  it('held, then no answer: its hold is let go 30 s after its write went, the ask is back with a reason, and pressable again', async () => {
    expectConsoleError(/\/reply failed/)
    db = freshDb()
    const id = question(db)
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)

    await heldThenBack(id, link, () => click(pill(id, 'Hold')), 'Answered “Hold” · Ship 1.4?', async () => {
      // holdPast() ends a settle past the write's start
      await vi.advanceTimersByTimeAsync(29_900)
      expect(row(id), 'still out of the queue while its write may answer').toBeNull()
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(id), 'U6: today’s reason beside the ask').toBe(PRESS_TIMED_OUT)

    // the timed-out write may have landed: the same option again replays its intent at once (F2), under no Undo line
    click(pill(id, 'Hold'))
    await settle()
    expect(undoWords()).toBeNull()
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
  })

  it('leaves a write no press made with no time limit', async () => {
    db = freshDb()
    const id = question(db)
    const { link } = await openAsk(db, id)
    // release 6 (L14): Add a note is in More
    click(buttonLabelled('Add a note', await openMore(card(id))))
    await settle()
    type(row(id)!.querySelector<HTMLTextAreaElement>('.note-editor-input'), 'check the canary first')
    click(buttonLabelled('Save', card(id)))
    await settle()
    expect(buttonLabelled('Saving note…', card(id))).not.toBeNull()
    await vi.advanceTimersByTimeAsync(120_000)
    await settle()
    expect(buttonLabelled('Saving note…', card(id)), 'a Note save is not a press: it waits as long as the link does').not.toBeNull()
    expect(link.held.map((post) => post.url)).toEqual([`/api/items/${id}/annotate`])
    link.post('/annotate').pass()
    await settle()
    expect(getItem(db, id)?.annotation).toBe('check the canary first')
  })
})

describe('the typed answer of a question (#669)', () => {
  it('held, then a dropped connection: back in its queue place with the text in its editor and WRITE_FAILED beside it; Ctrl+Enter holds it again', async () => {
    db = freshDb()
    const id = question(db)
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed/)
    type(answerInput(id), 'ship after the canary')
    await settle()

    await heldThenBack(id, link, () => click(sendButton(id)), 'Sent “ship after the canary” · Ship 1.4?', () => link.post('/reply').drop())
    expect(pressedControls()).toEqual([])
    expect(answerInput(id)!.value).toBe('ship after the canary')
    expect(slotText(id)).toBe(WRITE_FAILED)

    // Ctrl+Enter is the same way: held again, the reason cleared
    answerInput(id)!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    await settle()
    expect(undoWords()).toBe('Sent “ship after the canary” · Ship 1.4?')
    await holdPast()
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('ship after the canary')
    expect(pressedControls()).toEqual([])
  })
})

describe('the other controls of a question (#669)', () => {
  // Resolve and Dismiss of an answered question, which waits on no one, are sent at once (U3): each,
  // its sibling and the POST it makes
  const unheld: Array<[string, string, string]> = [
    ['Resolve', 'Dismiss', '/resolve'],
    ['Dismiss', 'Resolve', '/dismiss'],
  ]
  for (const [label, sibling, route] of unheld) {
    it(`${label}: taken at once, inert in flight, a reason on a dropped connection`, async () => {
      db = freshDb()
      const id = answered(db)
      const { bridge, link } = await openAsk(db, id)
      expectConsoleError(new RegExp(`${route} failed`))

      click(buttonLabelled(label, card(id)))
      expect(pressOf(buttonLabelled(label, card(id)))).toEqual(['sending', 'true'])
      expect(pressOf(buttonLabelled(sibling, card(id)))).toEqual(['held', null])
      click(buttonLabelled(label, card(id)))
      click(buttonLabelled(sibling, card(id)))
      await settle()
      expect(posts(bridge, '/api/items/')).toBe(1)

      link.post(route).drop()
      await settle()
      expect(pressedControls()).toEqual([])
      expect(slotText(id)).toBe(PRESS_FAILED)
      click(buttonLabelled(label, card(id)))
      expect(posts(bridge, '/api/items/')).toBe(2)
      link.post(route).pass()
      await settle()
      expect(pressedControls()).toEqual([])
    })
  }

  // on a waiting question these wait under the Undo line (U3): each, its words and the POST it makes
  const held: Array<[string, string, string]> = [
    ['Not now · 4h', 'Not now, back in 4 hours · Ship 1.4?', '/snooze'],
    ['Decline', 'Declined · Ship 1.4?', '/reply'],
  ]
  for (const [label, words, route] of held) {
    it(`${label}: held, then a dropped connection: back in its queue place with a reason, and pressable again`, async () => {
      db = freshDb()
      const id = question(db)
      otherAsk(db)
      const { bridge, link } = await openAsk(db, id)
      expectConsoleError(new RegExp(`${route} failed`))

      await heldThenBack(id, link, () => click(buttonLabelled(label, card(id))), words, () => link.post(route).drop())
      expect(pressedControls()).toEqual([])
      expect.soft(slotText(id), 'U6: today’s reason beside the ask').toBe(PRESS_FAILED)
      click(buttonLabelled(label, card(id)))
      await settle()
      expect(undoWords()).toBe(words)
      await holdPast()
      expect(posts(bridge, '/api/items/')).toBe(2)
      link.post(route).pass()
      await settle()
      expect(pressedControls()).toEqual([])
    })
  }

  it('Acknowledge on a hand-off: held, then a dropped connection: back in its queue place with a reason beside it', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, kind: 'done', title: 'Draft is ready', detail: 'The draft is written.', next_step: 'Review the draft.' })
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/acknowledge failed/)

    await heldThenBack(id, link, () => click(buttonLabelled('I’ve done my part', card(id))), 'Marked done · Review the draft.', () => link.post('/acknowledge').drop())
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(id), 'U6: today’s reason beside the ask').toBe(PRESS_FAILED)
    click(buttonLabelled('I’ve done my part', card(id)))
    await settle()
    await holdPast()
    expect(posts(bridge, '/acknowledge')).toBe(2)
    link.post('/acknowledge').pass()
    await settle()
    expect(getItem(db, id)?.status).toBe('resolved')
    expect(pressedControls()).toEqual([])
  })

  it('“I’ll take a while”: a choice is taken at once, inert in flight, a reason on a dropped connection', async () => {
    db = freshDb()
    localStorage.setItem('agent-inbox-later-section', 'false')
    const id = question(db, { agent: 'copilot' })
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/stop-waiting failed/)

    click(buttonLabelled('Back in ~1 h', card(id)))
    expect(pressOf(buttonLabelled('Back in ~1 h', card(id)))).toEqual(['sending', 'true'])
    expect(pressOf(buttonLabelled('Stop waiting', card(id)))).toEqual(['held', null])
    expect(pressOf(pill(id, 'Hold'))).toEqual(['held', null])
    click(buttonLabelled('Stop waiting', card(id)))
    await settle()
    expect(posts(bridge, '/stop-waiting')).toBe(1)
    link.post('/stop-waiting').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
  })

  it('the resolve key is the same press as Resolve', async () => {
    db = freshDb()
    // an answered question's Resolve is not held (U3), so it is a press
    const id = answered(db)
    const { bridge, link } = await openAsk(db, id)
    click(buttonLabelled('Resolve', card(id)))
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', bubbles: true }))
    await settle()
    expect(posts(bridge, '/resolve')).toBe(1)
    link.post('/resolve').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })
})

describe('a card with no answer area (#669)', () => {
  it('an answered question keeps the failure slot beside Resolve and Dismiss, where a reason shows', async () => {
    db = freshDb()
    const id = question(db)
    expect(replyItem(db, id, 'Hold').ok).toBe(true)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/resolve failed/)
    // answered: the card draws no editor and no pills, only its actions
    expect(card(id).querySelector('textarea, .opt-pill')).toBeNull()
    const actions = card(id).querySelector<HTMLElement>('.actions')!
    expect(actions.querySelector(`.write-error[data-error-for="${id}"]`)).not.toBeNull()

    click(buttonLabelled('Resolve', card(id)))
    expect(pressOf(buttonLabelled('Resolve', card(id)))).toEqual(['sending', 'true'])
    expect(pressOf(buttonLabelled('Dismiss', card(id)))).toEqual(['held', null])
    click(buttonLabelled('Dismiss', card(id)))
    await settle()
    expect(posts(bridge, '/api/items/')).toBe(1)
    link.post('/resolve').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    // the slot beside the actions says it (the card is drawn again, so it is looked up again)
    expect(card(id).querySelector<HTMLElement>(`.actions .write-error[data-error-for="${id}"]`)?.textContent).toBe(PRESS_FAILED)
  })
})

describe('a refusal with no sentence of its own (#669)', () => {
  // an answer 200 { ok: false }: the store's refusal. The page has no sentence for these, so PRESS_FAILED
  // stands beside the control, and the ask's controls are pressable again.
  it('Resolve says PRESS_FAILED, and a new press sends again', async () => {
    db = freshDb()
    // an answered question's Resolve is not held (U3), so it is a press
    const id = answered(db)
    const { bridge, link } = await openAsk(db, id)

    click(buttonLabelled('Resolve', card(id)))
    expect(pressOf(buttonLabelled('Resolve', card(id)))).toEqual(['sending', 'true'])
    link.post('/resolve').refuse()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    click(buttonLabelled('Resolve', card(id)))
    expect(slotText(id)).toBe('')
    expect(posts(bridge, '/resolve')).toBe(2)
    link.post('/resolve').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })

  it('Acknowledge, held, then refused: back in its queue place with PRESS_FAILED beside it', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, kind: 'done', title: 'Draft is ready', detail: 'The draft is written.', next_step: 'Review the draft.' })
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)

    await heldThenBack(id, link, () => click(buttonLabelled('I’ve done my part', card(id))), 'Marked done · Review the draft.', () => link.post('/acknowledge').refuse())
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(id), 'U6: today’s reason beside the ask').toBe(PRESS_FAILED)
    click(buttonLabelled('I’ve done my part', card(id)))
    await settle()
    await holdPast()
    expect(posts(bridge, '/acknowledge')).toBe(2)
  })

  it('a snooze, held, then refused, which has no refusal sentence: back in its queue place with PRESS_FAILED', async () => {
    db = freshDb()
    const id = question(db)
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)

    await heldThenBack(id, link, () => click(buttonLabelled('Tomorrow', card(id))), 'Back tomorrow · Ship 1.4?', () => link.post('/snooze').refuse())
    expect(pressedControls()).toEqual([])
    expect.soft(slotText(id), 'U6: today’s reason beside the ask').toBe(PRESS_FAILED)
    expect(getItem(db, id)?.snoozed_until ?? null).toBeNull()
    click(buttonLabelled('Tomorrow', card(id)))
    await settle()
    await holdPast()
    expect(posts(bridge, '/snooze')).toBe(2)
  })
})

describe('a refusal ends the press at once (#669, review P2)', () => {
  // the reload a refusal starts takes about 5 s on a slow link; the controls must not stay sending
  // and inert through it while the slot already says to try again
  it('a refused Resolve, reads held: no press state, the reason, and a new press sends', async () => {
    db = freshDb()
    // an answered question's Resolve is not held (U3), so it is a press
    const id = answered(db)
    const { bridge, link } = await openAsk(db, id)

    click(buttonLabelled('Resolve', card(id)))
    link.holdReads()
    link.post('/resolve').refuse()
    await settle()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    click(buttonLabelled('Resolve', card(id)))
    expect(pressOf(buttonLabelled('Resolve', card(id)))).toEqual(['sending', 'true'])
    expect(posts(bridge, '/resolve')).toBe(2)
    link.releaseReads()
    link.post('/resolve').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })

  it('a Pin for later, held, then refused: back in its queue place with its own sentence, and a new press holds it again', async () => {
    db = freshDb()
    localStorage.setItem('agent-inbox-later-section', 'true')
    const id = question(db)
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)

    await heldThenBack(id, link, () => click(buttonLabelled('Pin for later', card(id))), 'Pinned for later · Ship 1.4?', () => link.post('/later').refuse())
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe('This question changed before your click, so nothing was applied. Check it and try again.')
    click(buttonLabelled('Pin for later', card(id)))
    await settle()
    expect(undoWords()).toBe('Pinned for later · Ship 1.4?')
    await holdPast()
    expect(posts(bridge, '/later')).toBe(2)
    link.post('/later').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })
})

describe('“Try again” after the limit applies an answer once (#669, review F2)', () => {
  it('a re-press of the same option replays the timed-out write’s intent, so the server applies it once', async () => {
    db = freshDb()
    const id = question(db)
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)

    expectConsoleError(/No bytes for 30 s/)
    expectConsoleError(/\/reply failed/)
    await heldThenBack(id, link, () => click(pill(id, 'Hold')), 'Answered “Hold” · Ship 1.4?', async () => {
      link.holdReads()
      await vi.advanceTimersByTimeAsync(30_000)
    })
    // the write lands on the server after its hold was let go
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
    const landed = getItem(db, id)!
    // the person presses it again while the page has not read since
    click(pill(id, 'Hold'))
    await settle()
    await holdPast()
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    link.releaseReads()
    await settle()
    const after = getItem(db, id)!
    expect(after.response_revision).toBe(landed.response_revision)
    expect(after.replied_at).toBe(landed.replied_at)
    expect(pressedControls()).toEqual([])
  })

  it('a press of a different option after the limit is a new answer', async () => {
    db = freshDb()
    const id = question(db)
    otherAsk(db)
    const { bridge, link } = await openAsk(db, id)

    expectConsoleError(/\/reply failed/)
    await heldThenBack(id, link, () => click(pill(id, 'Hold')), 'Answered “Hold” · Ship 1.4?', async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    click(pill(id, 'Ship it'))
    await settle()
    expect(undoWords()).toBe('Answered “Ship it” · Ship 1.4?')
    await holdPast()
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Ship it')
  })
})

describe('a held control says so (#669, review A11Y-1)', () => {
  it('reads aria-disabled while held, never the disabled attribute, and loses it when the press ends', async () => {
    db = freshDb()
    // an answered question's Resolve is not held (U3), so it is a press, and its siblings are held
    const id = answered(db)
    const { link } = await openAsk(db, id)

    click(buttonLabelled('Resolve', card(id)))
    expect(buttonLabelled('Resolve', card(id))!.hasAttribute('aria-disabled')).toBe(false)
    const siblings = () => [buttonLabelled('Dismiss', card(id))]
    for (const el of siblings()) {
      expect(el!.getAttribute('aria-disabled')).toBe('true')
      expect(el!.hasAttribute('disabled')).toBe(false)
    }
    // a repaint while it is in flight draws it again
    await repaint()
    expect(buttonLabelled('Dismiss', card(id))!.getAttribute('aria-disabled')).toBe('true')
    link.holdReads()
    link.post('/resolve').pass()
    await settle()
    // sent: the siblings stay held
    expect(buttonLabelled('Dismiss', card(id))!.getAttribute('aria-disabled')).toBe('true')
    link.releaseReads()
    await settle()
    expect(document.querySelectorAll(`[data-press-scope="${id}"][aria-disabled]`)).toHaveLength(0)
  })

  it('a failed press leaves no aria-disabled behind', async () => {
    db = freshDb()
    // an answered question's Resolve is not held (U3), so it is a press
    const id = answered(db)
    const { link } = await openAsk(db, id)
    expectConsoleError(/\/resolve failed/)

    click(buttonLabelled('Resolve', card(id)))
    expect(buttonLabelled('Dismiss', card(id))!.getAttribute('aria-disabled')).toBe('true')
    link.post('/resolve').drop()
    await settle()
    expect(document.querySelectorAll(`[data-press-scope="${id}"][aria-disabled]`)).toHaveLength(0)
  })
})
