// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, pollTick, row, settle, setViewport, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const HEAD_BOTTOM = 139
const realScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
const realHidden = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidden')!

// jsdom lays nothing out: pin the head (sticky, bottom at 139) and put focusable targets by hand.
function pinHead(detailsRect: { top: number; bottom: number }): void {
  const real = window.getComputedStyle
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
    const style = real(el, pseudo)
    return el.classList?.contains('nrow-card-head') ? ({ ...style, position: 'sticky' } as CSSStyleDeclaration) : style
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const at = this.classList.contains('nrow-card-head') ? { top: 0, bottom: HEAD_BOTTOM }
      : this.classList.contains('nrow-card') ? { top: 0, bottom: 700 }
      : this.classList.contains('card-context-label') ? detailsRect
      : { top: 400, bottom: 430 }
    return { ...at, left: 0, right: 100, width: 100, height: at.bottom - at.top, x: 0, y: at.top, toJSON: () => ({}) } as DOMRect
  })
}

async function openAsk(): Promise<string> {
  setViewport('wide')
  db = freshDb()
  const id = insertItem(db, {
    project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question',
    title: 'Review the long proposal',
    detail: 'The full proposal extends below the fold.',
    context: 'Long background '.repeat(100),
  })
  await bootApp(db)
  await showInbox()
  click(row(id))
  await settle()
  return id
}

function card(id: string): HTMLElement {
  return row(id)!.querySelector<HTMLElement>('.nrow-card')!
}

describe('an open card keeps its scroll position', () => {
  it('through a rebuild with the card itself focused', async () => {
    const id = await openAsk()
    pinHead({ top: 400, bottom: 430 })
    card(id).focus()
    card(id).scrollTop = 300
    card(id).dispatchEvent(new Event('scroll'))
    await pollTick()
    await settle()
    expect(document.activeElement).toBe(card(id))
    expect(card(id).scrollTop).toBe(300)
  })

  it('through a rebuild with a control focused that is scrolled out of view', async () => {
    const id = await openAsk()
    const control = card(id).querySelector<HTMLElement>('.card-context-label')!
    pinHead({ top: 30, bottom: 60 })
    control.focus()
    await settle()
    card(id).scrollTop = 600
    card(id).dispatchEvent(new Event('scroll'))
    await pollTick()
    await settle()
    expect(card(id).scrollTop).toBe(600)
  })

  it('still brings a control the person Tabs to out from under the pinned head', async () => {
    const id = await openAsk()
    const control = card(id).querySelector<HTMLElement>('.card-context-label')!
    pinHead({ top: 100, bottom: 130 })
    card(id).scrollTop = 300
    control.focus()
    expect(card(id).scrollTop).toBe(300 - (HEAD_BOTTOM - 100 + 8))
  })

  // A browser gives a hidden element no layout box: it reads 0, ignores writes, and loses its offset
  function behaveLikeABrowser(): void {
    const stored = new WeakMap<Element, number>()
    const read = realScrollTop.get!
    const write = realScrollTop.set!
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return this.closest('[hidden]') ? 0 : (stored.get(this) ?? read.call(this))
    })
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, v: number) {
      if (!this.closest('[hidden]')) { stored.set(this, v); write.call(this, v) }
    })
    const hidden = realHidden
    Object.defineProperty(HTMLElement.prototype, 'hidden', {
      configurable: true,
      get() { return hidden.get!.call(this) },
      set(v: boolean) {
        hidden.set!.call(this, v)
        if (v) for (const el of [this, ...this.querySelectorAll('*')]) stored.set(el, 0)
      },
    })
    onTestFinished(() => { Object.defineProperty(HTMLElement.prototype, 'hidden', realHidden) })
  }

  it('keeps the offsets while another tab covers Home', async () => {
    behaveLikeABrowser()
    const id = await openAsk()
    card(id).scrollTop = 300
    card(id).dispatchEvent(new Event('scroll'))
    await pollTick()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    await showInbox()
    expect(card(id).scrollTop).toBe(300)
  })

  it('keeps the offsets when a repaint runs while Home is covered', async () => {
    behaveLikeABrowser()
    const id = await openAsk()
    card(id).scrollTop = 300
    card(id).dispatchEvent(new Event('scroll'))
    await pollTick()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    await pollTick()
    await settle()
    await showInbox()
    expect(card(id).scrollTop).toBe(300)
  })
})
