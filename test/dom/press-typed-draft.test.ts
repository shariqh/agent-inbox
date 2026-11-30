// @vitest-environment jsdom
// test/dom/press-typed-draft.test.ts — a held Send still keeps the typed words (#669, review P1).
//
// Before the press lock, a Send pressed while an option of the same ask was in flight went out:
// its press took the draft from the option's write (a newer submission), so the option's success
// left the typed words in the editor. With the lock the Send sends nothing, and the option's
// success used to clear the draft, so the words were gone with no trace. A Send the lock holds
// now takes the draft from the in-flight choice all the same, without sending.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, getItem, insertItem, upsertBoard } from '../../src/store.js'
import {
  answerInput, bootApp, click, freshDb, row, sendButton, settle, showInbox, type, useDomTest,
} from './harness.js'
import { pressOf, pressedControls, slowLink, type SlowLink } from './press-link.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'claude' } as const
const WORDS = 'my own typed words'

const card = (id: string) => row(id)!.querySelector<HTMLElement>('.nrow-card')!
const pill = (id: string, label: string) =>
  card(id).querySelector<HTMLElement>(`.opt-pill[data-press-control="option:${label}"]`)
const contextInput = (id: string) => card(id).querySelector<HTMLTextAreaElement>('.reply-context-input')
const ctrlEnter = (el: HTMLElement | null) => {
  if (!el) throw new Error('ctrlEnter(): no editor')
  el.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
}

// the words are still somewhere the person can send them from: the editor, or the unsent responses
function wordsKept(id: string): boolean {
  if (row(id) && answerInput(id)?.value.includes(WORDS)) return true
  return [...document.querySelectorAll('.stale-drafts-fold')].some((el) => (el.textContent ?? '').includes(WORDS))
}

async function passAll(link: SlowLink) {
  for (let round = 0; round < 6; round += 1) {
    for (const post of [...link.held]) post.pass()
    await settle()
  }
}

describe('a Send held behind an option of the same question keeps the typed words (#669, P1)', () => {
  const ways: Array<[string, (id: string) => void]> = [
    ['the Send button', (id) => click(sendButton(id))],
    ['Ctrl/Cmd+Enter in the answer editor', (id) => ctrlEnter(answerInput(id))],
    ['Ctrl/Cmd+Enter in the context editor', (id) => ctrlEnter(contextInput(id))],
  ]
  for (const [how, pressSend] of ways) {
    it(`by ${how}`, async () => {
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
      type(answerInput(id), WORDS)
      await settle()

      click(pill(id, 'Hold'))
      expect(pressOf(pill(id, 'Hold'))).toEqual(['sending', 'true'])
      pressSend(id)
      await settle()
      // the lock holds: nothing more is sent
      expect(bridge.posts.filter((p) => p.url.includes('/reply')).length).toBe(1)

      await passAll(link)
      expect(getItem(db, id)?.reply).toBe('Hold')
      expect(pressedControls()).toEqual([])
      expect(wordsKept(id), 'the typed words are still in the editor or in the unsent responses').toBe(true)
    })
  }
})

describe('a Send held behind an option of the same plan step keeps the typed words (#669, P1)', () => {
  const ways: Array<[string, (id: string) => void]> = [
    ['the Send button', (id) => click(sendButton(id))],
    ['Ctrl/Cmd+Enter in the editor', (id) => ctrlEnter(answerInput(id))],
  ]
  for (const [how, pressSend] of ways) {
    it(`by ${how}`, async () => {
      db = freshDb()
      upsertBoard(db, {
        ...AGENT, title: 'Release 1.4', rows: [{
          label: 'Install test', status: 'blocked', note: 'n', next_step: 'Do it.', action_owner: 'decision', impact: 'i',
          options: [{ label: 'Ship it', recommended: true }, { label: 'Hold' }],
        }],
      })
      const rowId = getBoard(db, 'alpha', 'Release 1.4')!.rows[0]!.id
      const link = slowLink()
      const bridge = await bootApp(db, { interceptFetch: link.intercept })
      await showInbox()
      click(row(rowId))
      await settle()
      type(answerInput(rowId), WORDS)
      await settle()

      click(pill(rowId, 'Hold'))
      expect(pressOf(pill(rowId, 'Hold'))).toEqual(['sending', 'true'])
      pressSend(rowId)
      await settle()
      expect(bridge.posts.filter((p) => p.url.includes('/annotate')).length).toBe(1)

      await passAll(link)
      expect(getBoard(db, 'alpha', 'Release 1.4')!.rows[0]!.annotation).toBe('Hold')
      expect(pressedControls()).toEqual([])
      expect(wordsKept(rowId), 'the typed words are still in the editor or in the unsent responses').toBe(true)
    })
  }
})
