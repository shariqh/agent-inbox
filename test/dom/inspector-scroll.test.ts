// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import {
  answerInput, bootApp, buttonLabelled, click, freshDb, holdPast, openMore, pollTick, row, sendButton, settle, showInbox, T0, type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

describe('item inspector scroll', () => {
  // release 6: the card's head is gone; its meta line and title do not scroll
  const scrollHosts = ['.nrow-card', '.nrow-card-scroll', '.nrow-card-compose']

  it.each(scrollHosts)('keeps %s in position when the 3-second poll rebuilds the open card', async (selector) => {
    const d = freshDb()
    db = d
    const id = insertItem(d, {
      project: 'alpha',
      stream: 'viewer',
      agent: 'copilot',
      session: 'session-scroll',
      kind: 'question',
      title: 'Review the long proposal',
      detail: 'The full proposal extends below the inspector fold.',
      context: 'Long background '.repeat(100),
    })

    await bootApp(d)
    click(row(id))
    await settle()

    const before = row(id)?.querySelector<HTMLElement>(selector)
    before!.scrollTop = 240
    before!.dispatchEvent(new Event('scroll'))

    await pollTick()
    await settle()

    const after = row(id)?.querySelector<HTMLElement>(selector)
    expect(after, 'the open item should survive the poll rebuild').not.toBeNull()
    expect(after).not.toBe(before)
    expect(after?.scrollTop).toBe(240)
  })

  it('restores the footer against decorated geometry without moving its focused action', async () => {
    const nativeSet = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!.set!
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, value: number) {
      // jsdom does not lay out/clamp scroll containers. Model the measured phone
      // footer's shorter range until decoration and editor sizing are complete.
      const sized = [...this.querySelectorAll<HTMLTextAreaElement>('textarea')]
        .every((editor) => Boolean(editor.style.height))
      const maximum = this.matches('.nrow-card-compose')
        ? this.querySelector('.opt-pill[data-shortcut]') ? sized ? 170 : 149 : 99
        : Infinity
      nativeSet.call(this, Math.min(value, maximum))
    })
    db = freshDb()
    const id = insertItem(db, {
      project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question',
      title: 'Keep the focused footer action visible',
      options: [
        { label: 'Approve', detail: 'Continue the rollout.', recommended: true },
        { label: 'Hold', detail: 'Keep it unchanged.' },
      ],
    })
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    // release 6 (L14): Add a note is in More
    buttonLabelled('Add a note', await openMore(row(id)))!.focus()
    await settle()
    const before = row(id)!.querySelector<HTMLElement>('.nrow-card-compose')!
    expect(before.querySelector('.opt-pill[data-shortcut]')).not.toBeNull()
    before.scrollTop = 158
    before.dispatchEvent(new Event('scroll'))

    await pollTick()
    await settle()

    const after = row(id)!.querySelector<HTMLElement>('.nrow-card-compose')!
    expect(after).not.toBe(before)
    expect(after.querySelector('.opt-pill[data-shortcut]')).not.toBeNull()
    expect(after.scrollTop).toBe(158)
    expect(document.activeElement).toBe(buttonLabelled('Add a note', row(id)!))
  })

  it.each(scrollHosts)('does not replace the inspector while %s is still scrolling', async (selector) => {
    const d = freshDb()
    db = d
    const id = insertItem(d, {
      project: 'alpha',
      stream: 'viewer',
      agent: 'copilot',
      session: 'session-scroll',
      kind: 'question',
      title: 'Review the long proposal',
      context: 'Long background '.repeat(100),
    })

    await bootApp(d)
    click(row(id))
    await settle()

    const before = row(id)?.querySelector<HTMLElement>(selector)
    before!.scrollTop = 240

    // Land a scroll event immediately before the 3-second poll. Replacing this
    // node would stop Chromium's in-flight wheel/trackpad momentum even if the
    // replacement receives the same scrollTop.
    const untilNextPoll = 3000 - ((Date.now() - T0) % 3000)
    await vi.advanceTimersByTimeAsync(untilNextPoll - 50)
    before!.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(50)
    await settle()

    expect(row(id)?.querySelector(selector)).toBe(before)

    // Continued momentum moves the quiet deadline instead of letting the first
    // event's timer replace the card underneath a still-moving gesture.
    await vi.advanceTimersByTimeAsync(100)
    before!.scrollTop = 320
    before!.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(150)
    expect(row(id)?.querySelector(selector)).toBe(before)

    // Once scrolling has settled, the held fresh frame should paint normally.
    await vi.advanceTimersByTimeAsync(50)
    await settle()
    const after = row(id)?.querySelector<HTMLElement>(selector)
    expect(after).not.toBe(before)
    expect(after?.scrollTop).toBe(320)
  })

  it('keeps the card of the ask in front at the same viewport position across a poll rebuild', async () => {
    const d = freshDb()
    db = d
    const id = insertItem(d, {
      project: 'alpha',
      stream: 'viewer',
      agent: 'copilot',
      session: 'session-page-scroll',
      kind: 'question',
      title: 'Keep this card visually anchored',
      context: 'Long background '.repeat(100),
    })

    await bootApp(d)
    click(row(id))
    await settle()

    const before = row(id)
    const beforeCard = before!.querySelector('.nrow-card')
    // the card is what keeps its place (release 6: it is placed in row 1, wherever its line is), so its line's
    // own move (700) does not count
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const top = this === beforeCard
          ? 420
          : this.classList.contains('nrow-card')
            ? 300
            : this.classList.contains('nrow')
              ? 700
              : 0
        return DOMRect.fromRect({ y: top, width: 400, height: 600 })
      })
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})

    await pollTick()
    await settle()

    expect(row(id)).not.toBe(before)
    expect(scrollBy).toHaveBeenCalledWith(0, -120)
    rect.mockRestore()
    scrollBy.mockRestore()
  })

  // U6, R1: at the press the next ask comes forward and nothing else on Home moves: the window does not
  // scroll, and the queue's head and count change only by the one ask leaving. When the held answer
  // lands 5 s later, nothing on Home moves at all: the answered ask's line waits in With the agent.
  it('holds Home still when an answer is held and when it lands: the next ask comes forward at the press, and the landing moves nothing', async () => {
    const d = freshDb()
    db = d
    const id = insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'Which soil for the raised beds?' })
    const next = insertItem(d, { project: 'garden', stream: 'main', agent: 'copilot', kind: 'question', title: 'How tall should the fence be?' })
    await bootApp(d)
    click(row(id))
    await settle()
    expect(row(id)!.closest('.queue-list')).not.toBeNull()
    // the card is placed in row 1 wherever its line is; an answered ask's line is in the footer
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const top = this.classList.contains('nrow-card') ? 110
          : this.classList.contains('nrow') ? (this.closest('.queue-footer') ? 600 : 140)
            : 0
        return DOMRect.fromRect({ y: top, width: 400, height: 36 })
      })
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const head = () => document.querySelector('#needsYouList .queue-head')?.textContent ?? ''
    const count = () => Number(document.querySelector('#needsYouList .queue-count')?.textContent || 0)
    const headBefore = head()
    expect(count()).toBe(2)
    type(answerInput(id), 'Loam')
    click(sendButton(id))
    await settle()

    // the press: the next ask is in front, the answered one has left every list, and only the count moved
    const front = () => document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"]')?.dataset.cardId ?? null
    expect(front()).toBe(next)
    expect(row(id)).toBeNull()
    expect(count()).toBe(1)
    expect(head().replace(/\d+/g, '#')).toBe(headBefore.replace(/\d+/g, '#'))
    expect(scrollBy).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
    const headAtPress = head()

    // the landing, 5 s later, and the poll after it: nothing on Home moves
    await holdPast()
    await pollTick()
    expect(row(id)!.closest('.queue-footer [data-deferred-fold="with-agent"]')).not.toBeNull()
    expect(row(id)!.dataset.open).not.toBe('1')
    expect(front()).toBe(next)
    expect(count()).toBe(1)
    expect(head()).toBe(headAtPress)
    expect(scrollBy).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
    rect.mockRestore()
    scrollBy.mockRestore()
    scrollTo.mockRestore()
  })

  it.each(scrollHosts)('starts %s at the top after the human changes or reopens the item', async (selector) => {
    const d = freshDb()
    db = d
    const firstId = insertItem(d, {
      project: 'alpha',
      stream: 'viewer',
      agent: 'copilot',
      session: 'session-scroll',
      kind: 'question',
      title: 'First proposal',
    })
    const secondId = insertItem(d, {
      project: 'alpha',
      stream: 'viewer',
      agent: 'copilot',
      session: 'session-scroll',
      kind: 'question',
      title: 'Second proposal',
    })

    await bootApp(d)
    click(row(firstId))
    await settle()
    row(firstId)!.querySelector<HTMLElement>(selector)!.scrollTop = 180

    click(row(secondId))
    await settle()
    expect(row(secondId)?.querySelector<HTMLElement>(selector)?.scrollTop).toBe(0)

    click(row(firstId))
    await settle()
    expect(row(firstId)?.querySelector<HTMLElement>(selector)?.scrollTop).toBe(0)
  })

  it('restores the focused inspector control after a polling rebuild', async () => {
    const d = freshDb()
    db = d
    const id = insertItem(d, {
      project: 'alpha',
      stream: 'viewer',
      agent: 'copilot',
      session: 'session-focus',
      kind: 'question',
      title: 'Choose a release window',
    })

    await bootApp(d)
    click(row(id))
    await settle()

    const before = buttonLabelled('Send', row(id)!)
    before!.focus()
    expect(document.activeElement).toBe(before)

    await pollTick()
    await settle()

    const after = buttonLabelled('Send', row(id)!)
    expect(after).not.toBe(before)
    expect(document.activeElement).toBe(after)
  })
})
