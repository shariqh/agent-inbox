// @vitest-environment jsdom
// test/dom/press-items.test.ts — a pressed button shows at once (#669), on a question's controls.
//
// Over a slow link (about 0.8 s a round trip) a press used to change nothing on screen until the
// write AND a whole reload had come back, a second press sent a second request, and most failures
// were silent. Now, in the same tick as the press, the pressed control reads data-press="sending"
// (aria-busy) and every other control of the ask "held"; nothing more is sent until it ends; an
// answer that took it reads "sent" until the repaint; a failure puts every control back at rest
// at once with a reason in the ask's failure slot; and a write a press made is given 30 s.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getItem, insertItem, listItems, replyItem } from '../../src/store.js'
import {
  answerInput, bootApp, buttonLabelled, click, collapseRow, expectConsoleError, freshDb, row, sendButton, settle,
  showInbox, type, useDomTest,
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

const card = (id: string) => row(id)!.querySelector<HTMLElement>('.nrow-card')!
const pill = (id: string, label: string) =>
  card(id).querySelector<HTMLElement>(`.opt-pill[data-press-control="${`option:${label}`}"]`)
const slot = (id: string) => card(id).querySelector<HTMLElement>(`.write-error[data-error-for="${id}"]`)
const slotText = (id: string) => {
  const el = slot(id)
  return el && !el.hidden ? el.textContent : ''
}
const posts = (bridge: { posts: Array<{ url: string }> }, part: string) => bridge.posts.filter((p) => p.url.includes(part)).length
const labels = (id: string) => [...card(id).querySelectorAll('button')].map((b) => b.textContent)

async function openAsk(d: Database.Database, id: string, link = slowLink()) {
  const bridge = await bootApp(d, { interceptFetch: link.intercept })
  await showInbox()
  click(row(id))
  await settle()
  return { bridge, link }
}

describe('an option pill of a question (#669)', () => {
  it('is taken in the same tick, holds the ask, sends once, survives a repaint, then reads sent until the frame', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)
    const before = labels(id)

    click(pill(id, 'Hold'))
    // the same tick: no settle, no timer
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    expect(pressOf(pill(id, 'Ship it'))).toEqual(['held', null])
    expect(pressOf(sendButton(id))).toEqual(['held', null])
    for (const label of ['Needs clarification', 'Decline', 'Not now · 4h', 'Tomorrow', 'Next week', 'Resolve', 'Dismiss']) {
      expect(pressOf(buttonLabelled(label, card(id))), label).toEqual(['held', null])
    }
    expect(labels(id)).toEqual(before)
    expect(pill(id, 'Hold')!.hasAttribute('disabled')).toBe(false)

    // a second press, of it or a sibling, and the option key, send nothing more
    click(pill(id, 'Hold'))
    click(pill(id, 'Ship it'))
    click(buttonLabelled('Decline', card(id)))
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '2', bubbles: true }))
    await settle()
    expect(posts(bridge, '/reply')).toBe(1)

    // a repaint while it is in flight draws the same states on the rebuilt controls
    click(buttonLabelled('Compare options', card(id)))
    await settle()
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    expect(pressOf(pill(id, 'Ship it'))).toEqual(['held', null])

    // answered ok: sent, until the page has repainted from the reload
    link.holdReads()
    link.post('/reply').pass()
    await settle()
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sent', null])
    expect(pressOf(pill(id, 'Ship it'))).toEqual(['held', null])
    link.releaseReads()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
    expect(card(id).textContent).toContain('Hold')
    expect(pressedControls()).toEqual([])
    expect(posts(bridge, '/reply')).toBe(1)
  })

  it('on HTTP 500 is back at rest at once with a reason, keeps the unsent response, and a new press clears it', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed: HTTP 500/)

    click(pill(id, 'Hold'))
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    link.holdReads()
    link.post('/reply').fail(500)
    await settle()
    // at once: before the reload the failure path starts has come back
    expect(pressedControls()).toEqual([])
    expect(document.querySelector(`.write-error[data-error-for="${id}"]`)?.textContent).toBe(PRESS_FAILED)
    link.releaseReads()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    // what reached the unsent responses before this change still does
    const lines = [...document.querySelectorAll('.stale-drafts-fold .stale-draft-line')].map((el) => el.textContent ?? '')
    expect(lines.some((line) => line.includes('Hold'))).toBe(true)

    // pressable again: a new press clears the reason in the same tick and sends
    click(pill(id, 'Hold'))
    expect(slotText(id)).toBe('')
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
    expect(pressedControls()).toEqual([])
  })

  it('on a dropped connection is back at rest at once with a reason', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed/)

    click(pill(id, 'Ship it'))
    expect(pressOf(pill(id, 'Ship it'))).toEqual(['sending', 'true'])
    link.post('/reply').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    const lines = [...document.querySelectorAll('.stale-drafts-fold .stale-draft-line')].map((el) => el.textContent ?? '')
    expect(lines.some((line) => line.includes('Ship it'))).toBe(true)
    click(pill(id, 'Ship it'))
    expect(posts(bridge, '/reply')).toBe(2)
  })

  it('gives its write 30 seconds, then says so and is pressable again', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed/)

    click(pill(id, 'Hold'))
    await vi.advanceTimersByTimeAsync(29_999)
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    expect(slotText(id)).toBe('')
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_TIMED_OUT)

    click(pill(id, 'Hold'))
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
  })

  it('leaves a write no press made with no time limit', async () => {
    db = freshDb()
    const id = question(db)
    const { link } = await openAsk(db, id)
    click(buttonLabelled('Note', card(id)))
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

describe('the option keys of a question (#669)', () => {
  // The keyboard layer clicks a visible pill itself (so the pill's own lock holds it). The page's own
  // key handler, runIntent, answers the selected ask when no pill of it is on screen: a selected ask
  // whose card is closed. That path is a press too.
  it('hold the key of ANOTHER option while a press is in flight, from the document with no focus in the card', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)

    click(pill(id, 'Hold'))
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    // the card closes while the write is in flight; the ask stays the selected one and no pill of it is drawn
    await collapseRow(id)
    expect(row(id)!.querySelector('.opt-pill')).toBeNull()
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(row(id)!.contains(document.activeElement)).toBe(false)
    // "1" is Ship it, the recommended option: a different option than the one pressed
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '1', bubbles: true }))
    await settle()
    expect(posts(bridge, '/reply')).toBe(1)

    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
    expect(pressedControls()).toEqual([])
  })
})

describe('the typed answer of a question (#669)', () => {
  it('reads sending on Send, keeps the text, holds Ctrl+Enter, and on a failure says WRITE_FAILED beside it', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed/)
    type(answerInput(id), 'ship after the canary')
    await settle()

    click(sendButton(id))
    expect(pressOf(sendButton(id))).toEqual(['sending', 'true'])
    expect(pressOf(pill(id, 'Hold'))).toEqual(['held', null])
    expect(sendButton(id)!.textContent).toBe('Send')
    expect(answerInput(id)!.value).toBe('ship after the canary')
    answerInput(id)!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    click(sendButton(id))
    await settle()
    expect(posts(bridge, '/reply')).toBe(1)

    link.post('/reply').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(answerInput(id)!.value).toBe('ship after the canary')
    expect(slotText(id)).toBe(WRITE_FAILED)

    // Ctrl+Enter is the same press
    answerInput(id)!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(pressOf(sendButton(id))).toEqual(['sending', 'true'])
    expect(slotText(id)).toBe('')
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('ship after the canary')
    expect(pressedControls()).toEqual([])
  })
})

describe('the other controls of a question (#669)', () => {
  // each: the control's label, how to reach it, the POST it makes
  const cases: Array<[string, string]> = [
    ['Resolve', '/resolve'],
    ['Dismiss', '/dismiss'],
    ['Not now · 4h', '/snooze'],
    ['Needs clarification', '/reply'],
    ['Decline', '/reply'],
  ]
  for (const [label, route] of cases) {
    it(`${label}: taken at once, inert in flight, a reason on a dropped connection`, async () => {
      db = freshDb()
      const id = question(db)
      const { bridge, link } = await openAsk(db, id)
      expectConsoleError(new RegExp(`${route} failed`))

      click(buttonLabelled(label, card(id)))
      expect(pressOf(buttonLabelled(label, card(id)))).toEqual(['sending', 'true'])
      expect(pressOf(pill(id, 'Ship it'))).toEqual(['held', null])
      click(buttonLabelled(label, card(id)))
      click(pill(id, 'Ship it'))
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

  it('Pin for later: taken at once, sent, and the ask set aside', async () => {
    db = freshDb()
    localStorage.setItem('agent-inbox-later-section', 'true')
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)

    click(buttonLabelled('Pin for later', card(id)))
    expect(pressOf(buttonLabelled('Pin for later', card(id)))).toEqual(['sending', 'true'])
    expect(pressOf(buttonLabelled('Tomorrow', card(id)))).toEqual(['held', null])
    click(buttonLabelled('Tomorrow', card(id)))
    await settle()
    expect(posts(bridge, '/api/items/')).toBe(1)
    link.holdReads()
    link.post('/later').pass()
    await settle()
    expect(pressOf(document.querySelector(`[data-press-scope="${id}"][data-press-control="pin"]`))).toEqual(['sent', null])
    link.releaseReads()
    await settle()
    expect(listItems(db).find((item) => item.id === id)?.pinned_at).not.toBeNull()
    expect(pressedControls()).toEqual([])
  })

  it('Acknowledge on a hand-off: taken at once, inert in flight, a reason beside it on a dropped connection', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, kind: 'done', title: 'Draft is ready', detail: 'The draft is written.', next_step: 'Review the draft.' })
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/acknowledge failed/)

    click(buttonLabelled('Acknowledge', card(id)))
    expect(pressOf(buttonLabelled('Acknowledge', card(id)))).toEqual(['sending', 'true'])
    expect(pressOf(buttonLabelled('Tomorrow', card(id)))).toEqual(['held', null])
    click(buttonLabelled('Acknowledge', card(id)))
    await settle()
    expect(posts(bridge, '/acknowledge')).toBe(1)
    link.post('/acknowledge').drop()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    click(buttonLabelled('Acknowledge', card(id)))
    link.post('/acknowledge').pass()
    await settle()
    expect(listItems(db).find((item) => item.id === id)?.status).toBe('resolved')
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
    const id = question(db)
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
    const id = question(db)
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

  it('Acknowledge says PRESS_FAILED beside it', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, kind: 'done', title: 'Draft is ready', detail: 'The draft is written.', next_step: 'Review the draft.' })
    const { bridge, link } = await openAsk(db, id)

    click(buttonLabelled('Acknowledge', card(id)))
    link.post('/acknowledge').refuse()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    click(buttonLabelled('Acknowledge', card(id)))
    expect(posts(bridge, '/acknowledge')).toBe(2)
  })

  it('a snooze, which has no refusal sentence, says PRESS_FAILED', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)

    click(buttonLabelled('Tomorrow', card(id)))
    link.post('/snooze').refuse()
    await settle()
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe(PRESS_FAILED)
    expect(getItem(db, id)?.snoozed_until ?? null).toBeNull()
    click(buttonLabelled('Tomorrow', card(id)))
    expect(posts(bridge, '/snooze')).toBe(2)
  })
})

describe('a refusal ends the press at once (#669, review P2)', () => {
  // the reload a refusal starts takes about 5 s on a slow link; the controls must not stay sending
  // and inert through it while the slot already says to try again
  it('a refused Resolve, reads held: no press state, the reason, and a new press sends', async () => {
    db = freshDb()
    const id = question(db)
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

  it('a refused Pin for later, reads held: its own sentence, no press state, and a new press sends', async () => {
    db = freshDb()
    localStorage.setItem('agent-inbox-later-section', 'true')
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)

    click(buttonLabelled('Pin for later', card(id)))
    link.holdReads()
    link.post('/later').refuse()
    await settle()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pressedControls()).toEqual([])
    expect(slotText(id)).toBe('This question changed before your click, so nothing was applied. Check it and try again.')
    click(buttonLabelled('Pin for later', card(id)))
    expect(posts(bridge, '/later')).toBe(2)
    link.releaseReads()
    link.post('/later').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })
})

describe('“Try again” after the limit applies an answer once (#669, review F2)', () => {
  it('a re-press of the same option replays the timed-out write’s intent, so the server applies it once', async () => {
    db = freshDb()
    const id = question(db)
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed/)

    click(pill(id, 'Hold'))
    link.holdReads()
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    expect(slotText(id)).toBe(PRESS_TIMED_OUT)
    // the aborted write lands on the server after the abort
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Hold')
    const landed = getItem(db, id)!
    // the person does what the slot says while the reload is still on its way
    click(pill(id, 'Hold'))
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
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
    const { bridge, link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed/)

    click(pill(id, 'Hold'))
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    expect(slotText(id)).toBe(PRESS_TIMED_OUT)
    click(pill(id, 'Ship it'))
    expect(posts(bridge, '/reply')).toBe(2)
    link.post('/reply').pass()
    await settle()
    expect(getItem(db, id)?.reply).toBe('Ship it')
  })
})

describe('a held control says so (#669, review A11Y-1)', () => {
  it('reads aria-disabled while held, never the disabled attribute, and loses it when the press ends', async () => {
    db = freshDb()
    const id = question(db)
    const { link } = await openAsk(db, id)

    click(pill(id, 'Hold'))
    expect(pill(id, 'Hold')!.hasAttribute('aria-disabled')).toBe(false)
    for (const el of [pill(id, 'Ship it'), sendButton(id), buttonLabelled('Tomorrow', card(id)), buttonLabelled('Resolve', card(id))]) {
      expect(el!.getAttribute('aria-disabled')).toBe('true')
      expect(el!.hasAttribute('disabled')).toBe(false)
    }
    // a repaint while it is in flight draws it again
    click(buttonLabelled('Compare options', card(id)))
    await settle()
    expect(pill(id, 'Ship it')!.getAttribute('aria-disabled')).toBe('true')
    link.holdReads()
    link.post('/reply').pass()
    await settle()
    // sent: the siblings stay held
    expect(pill(id, 'Ship it')!.getAttribute('aria-disabled')).toBe('true')
    link.releaseReads()
    await settle()
    expect(document.querySelectorAll(`[data-press-scope="${id}"][aria-disabled]`)).toHaveLength(0)
  })

  it('a failed press leaves no aria-disabled behind', async () => {
    db = freshDb()
    const id = question(db)
    const { link } = await openAsk(db, id)
    expectConsoleError(/\/reply failed/)

    click(pill(id, 'Hold'))
    expect(pill(id, 'Ship it')!.getAttribute('aria-disabled')).toBe('true')
    link.post('/reply').drop()
    await settle()
    expect(document.querySelectorAll(`[data-press-scope="${id}"][aria-disabled]`)).toHaveLength(0)
  })
})

describe('a refusal reason belongs to its own press (#669, review P3)', () => {
  it('a staged dismiss refused while an option is in flight neither says PRESS_FAILED nor ends that press', async () => {
    db = freshDb()
    const id = question(db)
    const { link } = await openAsk(db, id)

    click(pill(id, 'Hold'))
    // the staged ✕ (the dismiss key) is not a press; its send calls act() five seconds later
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'x', bubbles: true }))
    await vi.advanceTimersByTimeAsync(5_100)
    await settle()
    expect(link.held.some((post) => post.url.includes('/dismiss'))).toBe(true)
    link.post('/dismiss').refuse()
    await settle()
    expect(slotText(id)).toBe('')
    expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
    expect(pressOf(pill(id, 'Ship it'))).toEqual(['held', null])
    link.post('/reply').pass()
    await settle()
    expect(pressedControls()).toEqual([])
  })
})
