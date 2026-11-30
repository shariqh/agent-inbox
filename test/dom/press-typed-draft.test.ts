// @vitest-environment jsdom
// test/dom/press-typed-draft.test.ts — a Send that carries typed words is never swallowed by another
// control's press (#669, fix round 3, S1).
//
// The press lock holds every control of an ask while one of them is sending or sent. A typed Send
// is the exception: when its editor holds words and the live press is another control's, the Send
// runs as it did before the lock (origin/main), outside the lock, with no press of its own, so the
// intents, the submission tokens, the row's revision check and the recovery stores decide what
// becomes of the words, as they always did. Holding it lost them: the other control's success
// cleared the draft and the repaint erased the editor. Each case below ends as it does on main.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, getItem, insertItem, upsertBoard } from '../../src/store.js'
import {
  answerInput, bootApp, click, freshDb, row, sendButton, settle, showInbox, type, useDomTest,
  type ViewerBridge,
} from './harness.js'
import { pressedControls, slowLink, type SlowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const
const WORDS = 'my own typed words'
const ITEM_NAMES_HOLD = 'Your earlier send went through: “Hold”. Send replaces it.'
const ROW_CHANGED_FIRST = 'The response on this step changed before yours was sent. Read it, then send yours.'

const card = (id: string) => row(id)!.querySelector<HTMLElement>('.nrow-card')!
const pill = (id: string, label: string) =>
  [...card(id).querySelectorAll<HTMLElement>('.opt-pill')].find((el) => el.textContent?.startsWith(label)) ?? null
const contextInput = (id: string) => card(id).querySelector<HTMLTextAreaElement>('.reply-context-input')
const slot = (id: string) => {
  const el = row(id)?.querySelector<HTMLElement>(`.write-error[data-error-for="${id}"]`)
  return el && !el.hidden ? el.textContent : ''
}
const ctrlEnter = (el: HTMLElement | null) => {
  if (!el) throw new Error('ctrlEnter(): no editor')
  el.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
}
const unsentHolds = (text: string) =>
  [...document.querySelectorAll('.stale-drafts-fold')].some((el) => (el.textContent ?? '').includes(text))

async function passAll(link: SlowLink) {
  for (let round = 0; round < 6; round += 1) {
    for (const post of [...link.held]) post.pass()
    await settle()
  }
}

interface Ask { id: string, link: SlowLink, bridge: ViewerBridge, writes: () => number }

async function openQuestion(): Promise<Ask> {
  db = freshDb()
  const id = insertItem(db, {
    ...AGENT, kind: 'question', title: 'Ship 1.4?',
    options: [{ label: 'Ship it', recommended: true }, { label: 'Hold' }],
  })
  const link = slowLink()
  const bridge = await bootApp(db, { interceptFetch: link.intercept })
  await showInbox()
  click(row(id))
  await settle()
  return { id, link, bridge, writes: () => bridge.posts.filter((p) => p.url.includes('/reply')).length }
}

async function openStep(): Promise<Ask> {
  db = freshDb()
  upsertBoard(db, {
    ...AGENT, title: 'Release 1.4', rows: [{
      label: 'Install test', status: 'blocked', note: 'n', next_step: 'Do it.', action_owner: 'decision', impact: 'i',
      options: [{ label: 'Ship it', recommended: true }, { label: 'Hold' }],
    }],
  })
  const id = getBoard(db, 'alpha', 'Release 1.4')!.rows[0]!.id
  const link = slowLink()
  const bridge = await bootApp(db, { interceptFetch: link.intercept })
  await showInbox()
  click(row(id))
  await settle()
  return { id, link, bridge, writes: () => bridge.posts.filter((p) => p.url.includes('/annotate')).length }
}

const step = () => getBoard(db!, 'alpha', 'Release 1.4')!.rows[0]!

describe('a typed Send pressed while an option of the same question is in flight goes out, as on main (#669, S1)', () => {
  const ways: Array<[string, (id: string) => void]> = [
    ['the Send button', (id) => click(sendButton(id))],
    ['Ctrl/Cmd+Enter in the answer editor', (id) => ctrlEnter(answerInput(id))],
    ['Ctrl/Cmd+Enter in the context editor', (id) => ctrlEnter(contextInput(id))],
  ]
  for (const [how, pressSend] of ways) {
    it(`by ${how}`, async () => {
      const { id, link, writes } = await openQuestion()
      type(answerInput(id), WORDS)
      await settle()

      click(pill(id, 'Hold'))
      pressSend(id)
      await settle()
      // the Send went out beside the option's write
      expect(writes()).toBe(2)

      await passAll(link)
      // the option landed first; the Send expected the question unanswered and was refused, so
      // the words stay in the editor with that answer named, and only a further Send replaces it
      expect(getItem(db!, id)?.reply).toBe('Hold')
      expect(getItem(db!, id)?.response_revision).toBe(1)
      expect(answerInput(id)?.value).toBe(WORDS)
      expect(slot(id)).toBe(ITEM_NAMES_HOLD)
      expect(unsentHolds(WORDS)).toBe(false)
      expect(pressedControls()).toEqual([])
    })
  }
})

describe('a typed Send pressed while an option of the same plan step is in flight goes out, as on main (#669, S1)', () => {
  const ways: Array<[string, (id: string) => void]> = [
    ['the Send button', (id) => click(sendButton(id))],
    ['Ctrl/Cmd+Enter in the editor', (id) => ctrlEnter(answerInput(id))],
  ]
  for (const [how, pressSend] of ways) {
    it(`by ${how}`, async () => {
      const { id, link, writes } = await openStep()
      type(answerInput(id), WORDS)
      await settle()

      click(pill(id, 'Hold'))
      pressSend(id)
      await settle()
      expect(writes()).toBe(2)

      await passAll(link)
      // the option landed first; the Send was refused against the moved row and its words stay
      expect(step().annotation).toBe('Hold')
      expect(step().revision).toBe(2)
      expect(answerInput(id)?.value).toBe(WORDS)
      expect(slot(id)).toBe(ROW_CHANGED_FIRST)
      expect(pressedControls()).toEqual([])
    })
  }
})

describe('the bypassed Send makes no press of its own (#669, S1)', () => {
  it('a question: the option keeps the one press, and only its write is given the time limit', async () => {
    const { id, link, writes } = await openQuestion()
    type(answerInput(id), WORDS)
    await settle()
    click(pill(id, 'Hold'))
    click(sendButton(id))
    await settle()
    expect(writes()).toBe(2)
    // the Send takes no look of its own: the option's press is the ask's one press
    expect(sendButton(id)?.getAttribute('data-press')).toBe('held')
    expect(pill(id, 'Hold')?.getAttribute('data-press')).toBe('sending')

    // both writes wait past the press limit: the option's is given up, the Send's still waits
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    expect(slot(id)).toBe('No answer after 30 seconds. Try again.')
    expect(pressedControls()).toEqual([])
    expect(answerInput(id)?.value).toBe(WORDS)
    expect(link.held.length).toBe(2)
    await passAll(link)
    expect(getItem(db!, id)?.response_revision).toBe(1)
    expect(pressedControls()).toEqual([])
  })
})

describe('a typed Send pressed in the "sent" window of an option ends as on main (#669, S1)', () => {
  // the option's write was answered ok and its repaint has not come back yet (the reads are held)
  async function optionSent(ask: Ask) {
    type(answerInput(ask.id), WORDS)
    await settle()
    click(pill(ask.id, 'Hold'))
    await settle()
    ask.link.holdReads()
    expect(ask.link.held.length).toBe(1)
    ask.link.held[0]!.pass()
    await settle()
    expect(pill(ask.id, 'Hold')?.getAttribute('data-press')).toBe('sent')
  }
  async function repaint(ask: Ask) {
    ask.link.releaseReads()
    await settle()
    await passAll(ask.link)
    expect(pressedControls()).toEqual([])
  }

  const twice: Array<[string, (id: string) => void]> = [
    ['Send, then Send again', (id) => { click(sendButton(id)); click(sendButton(id)) }],
    ['Send, then Ctrl/Cmd+Enter', (id) => { click(sendButton(id)); ctrlEnter(answerInput(id)) }],
  ]
  for (const [how, pressSend] of twice) {
    it(`a question, ${how}: the first names the answer that landed, the second sends the words as the newer one`, async () => {
      const ask = await openQuestion()
      await optionSent(ask)
      pressSend(ask.id)
      await settle()
      await repaint(ask)
      expect(ask.writes()).toBe(2)
      expect(getItem(db!, ask.id)?.reply).toBe(WORDS)
      expect(getItem(db!, ask.id)?.response_revision).toBe(2)
    })
  }

  const once: Array<[string, (id: string) => void]> = [
    ['the Send button', (id) => click(sendButton(id))],
    ['Ctrl/Cmd+Enter in the answer editor', (id) => ctrlEnter(answerInput(id))],
    ['Ctrl/Cmd+Enter in the context editor', (id) => ctrlEnter(contextInput(id))],
  ]
  for (const [how, pressSend] of once) {
    it(`a question, once by ${how}: it names the answer that landed and sends nothing`, async () => {
      const ask = await openQuestion()
      await optionSent(ask)
      pressSend(ask.id)
      await settle()
      expect(slot(ask.id)).toBe(ITEM_NAMES_HOLD)
      expect(answerInput(ask.id)?.value).toBe(WORDS)
      await repaint(ask)
      expect(ask.writes()).toBe(1)
      expect(getItem(db!, ask.id)?.reply).toBe('Hold')
      // the answered card has no Send, so the sentence about Send is not drawn beside Resolve and Dismiss
      expect(slot(ask.id)).toBe('')
    })
  }

  const rowWays: Array<[string, (id: string) => void]> = [
    ['the Send button', (id) => click(sendButton(id))],
    ['Ctrl/Cmd+Enter in the editor', (id) => ctrlEnter(answerInput(id))],
  ]
  for (const [how, pressSend] of rowWays) {
    it(`a plan step, by ${how}: the Send goes out against the moved row and nothing is applied twice`, async () => {
      const ask = await openStep()
      await optionSent(ask)
      pressSend(ask.id)
      await settle()
      expect(ask.writes()).toBe(2)
      await repaint(ask)
      expect(step().annotation).toBe('Hold')
      expect(step().revision).toBe(2)
    })
  }
})

describe('a double Send still sends once (#669)', () => {
  it('a question', async () => {
    const { id, link, writes } = await openQuestion()
    type(answerInput(id), WORDS)
    await settle()
    click(sendButton(id))
    click(sendButton(id))
    ctrlEnter(answerInput(id))
    await settle()
    expect(writes()).toBe(1)
    await passAll(link)
    expect(getItem(db!, id)?.reply).toBe(WORDS)
    expect(getItem(db!, id)?.response_revision).toBe(1)
  })

  it('a plan step', async () => {
    const { id, link, writes } = await openStep()
    type(answerInput(id), WORDS)
    await settle()
    click(sendButton(id))
    click(sendButton(id))
    ctrlEnter(answerInput(id))
    await settle()
    expect(writes()).toBe(1)
    await passAll(link)
    expect(step().annotation).toBe(WORDS)
    expect(step().revision).toBe(2)
  })
})
