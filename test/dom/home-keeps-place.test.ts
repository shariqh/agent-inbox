// @vitest-environment jsdom
// When the ask in front leaves the list (the agent picked the answer up, or it was resolved elsewhere),
// the ask that followed it takes its place and the page stays where it was. Measured on a running page:
// removing the list node that holds keyboard focus makes Chrome move the window at the next layout
// (to 0 at 1280 by 800). jsdom has no layout, so `windowModel` plays that part.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, replyItem, resolveItem, upsertActivity } from '../../src/store.js'
import { advanceClock, bootApp, buttonLabelled, changedPollTick, click, freshDb, pollTick, row, rows, settle, setViewport, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
const scrollYOwn = Object.getOwnPropertyDescriptor(window, 'scrollY')
afterEach(() => {
  db?.close()
  db = null
  if (scrollYOwn) Object.defineProperty(window, 'scrollY', scrollYOwn)
  else delete (window as { scrollY?: number }).scrollY
})

const AGENT = { project: 'atlas', stream: 'main', agent: 'copilot' } as const

function asks(d: Database.Database, n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    advanceClock()
    return insertItem(d, { ...AGENT, kind: 'question', title: `Ask ${i + 1}` })
  })
}

const openIds = () => [...document.querySelectorAll<HTMLElement>('#needsYouList .nrow[data-open="1"]')].map((el) => el.dataset.cardId)
const selectedIds = () => [...document.querySelectorAll<HTMLElement>('#needsYouList .nrow.selected')].map((el) => el.dataset.cardId)
const front = () => document.body.classList.contains('ask-front')
const sendIn = (id: string) => buttonLabelled('Send', row(id)!)!

// The window's scroll as Chrome moves it: a list node that holds focus leaving moves it to 0.
function windowModel(start: number) {
  const page = { y: start }
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => page.y })
  const remove = Element.prototype.remove
  vi.spyOn(Element.prototype, 'remove').mockImplementation(function (this: Element) {
    if (this.closest('#needsYouList') && this.contains(document.activeElement)) page.y = 0
    remove.call(this)
  })
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(((x: number | ScrollToOptions, y?: number) => {
    page.y = typeof x === 'object' ? x.top ?? page.y : y ?? page.y
  }) as typeof window.scrollTo)
  const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  return { page, scrollTo, scrollBy }
}

describe('the ask in front leaves: the next one takes its place (wide)', () => {
  it('brings forward the ask that followed the one that left, selected, and not the first of the list', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    await bootApp(db)
    expect(rows().map((el) => el.dataset.cardId)).toEqual(ids)
    expect(openIds()).toEqual([ids[0]])
    click(row(ids[2]!))
    await settle()
    expect(openIds()).toEqual([ids[2]])
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([ids[3]])
    expect(selectedIds()).toEqual([ids[3]])
    expect(row(ids[3]!)!.getAttribute('aria-current')).toBe('true')
    expect(row(ids[0]!)!.getAttribute('aria-current')).toBe('false')
    expect(front()).toBe(true)
  })

  it('brings forward the nearest waiting ask before it when the one that left was the last waiting', async () => {
    db = freshDb()
    const ids = asks(db, 4)
    await bootApp(db)
    click(row(ids[3]!))
    await settle()
    resolveItem(db, ids[3]!)
    await pollTick()
    expect(openIds()).toEqual([ids[2]])
    expect(selectedIds()).toEqual([ids[2]])
  })

  it('passes over an answered row right after it to the next ask that still waits', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    await bootApp(db)
    replyItem(db, ids[2]!, 'Yes')
    await pollTick()
    expect(rows().map((el) => el.dataset.cardId), 'the answered row keeps its place').toEqual(ids)
    click(row(ids[1]!))
    await settle()
    resolveItem(db, ids[1]!)
    await pollTick()
    expect(openIds()).toEqual([ids[3]])
    expect(selectedIds()).toEqual([ids[3]])
  })

  it('takes the next ask still listed when two leave in the same frame, the open one among them', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    await bootApp(db)
    click(row(ids[1]!))
    await settle()
    resolveItem(db, ids[1]!)
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([ids[3]])
    expect(selectedIds()).toEqual([ids[3]])
  })

  it('moves keyboard focus to that ask, without scrolling, only when focus was in the card', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    sendIn(ids[2]!).focus()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(document.activeElement).toBe(row(ids[3]!))
    expect(focus.mock.calls.length).toBeGreaterThan(0)
    for (const call of focus.mock.calls) expect(call[0]).toEqual({ preventScroll: true })
    focus.mockClear()
    ;(document.activeElement as HTMLElement).blur()
    resolveItem(db, ids[3]!)
    await pollTick()
    expect(openIds()).toEqual([ids[4]])
    expect(document.activeElement, 'focus was not in the list, so none moves').toBe(document.body)
    expect(focus).not.toHaveBeenCalled()
  })
  it('in the Newest sort, a new ask drawn at the top is not taken for the one that followed', async () => {
    localStorage.setItem('agent-inbox-default-sort', 'newest')
    db = freshDb()
    const ids = asks(db, 4)
    await bootApp(db)
    expect(rows().map((el) => el.dataset.cardId)).toEqual([...ids].reverse())
    click(row(ids[0]!))
    await settle()
    resolveItem(db, ids[0]!)
    const [fresh] = asks(db, 1)
    await pollTick()
    expect(rows()[0]!.dataset.cardId).toBe(fresh)
    expect(openIds()).toEqual([ids[1]])
    expect(selectedIds()).toEqual([ids[1]])
  })
})

describe('the window stays put', () => {
  it('puts the scroll back in the frame where the open ask leaves, and makes no call when it did not move', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    sendIn(ids[2]!).focus()
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([ids[3]])
    expect(win.page.y).toBe(1430)
    expect(win.scrollTo).toHaveBeenCalledTimes(1)
    expect(win.scrollTo).toHaveBeenCalledWith(0, 1430)
    win.scrollTo.mockClear()
    // focus outside the list: Chrome moves nothing, and neither does the page
    ;(document.activeElement as HTMLElement).blur()
    resolveItem(db, ids[3]!)
    await pollTick()
    expect(openIds()).toEqual([ids[4]])
    expect(win.page.y).toBe(1430)
    expect(win.scrollTo).not.toHaveBeenCalled()
    expect(win.scrollBy).not.toHaveBeenCalled()
  })

  it('leaves the same-row repair and the person opening another ask as they were', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    sendIn(ids[2]!).focus()
    await changedPollTick(db)
    expect(openIds()).toEqual([ids[2]])
    expect(document.activeElement).toBe(sendIn(ids[2]!))
    // the open row's own repair (window.scrollBy against its viewport top) answers this frame
    expect(win.scrollTo).not.toHaveBeenCalled()
    click(row(ids[3]!))
    await settle()
    expect(openIds()).toEqual([ids[3]])
    expect(win.scrollTo).not.toHaveBeenCalled()
  })

  it('uses only the scroll its own frame captured, never one from an earlier frame', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    // focus out of the list: jsdom has no layout for the open row's own repair to measure
    ;(document.activeElement as HTMLElement).blur()
    await changedPollTick(db)
    // the person scrolls; an idle tick keeps the list as it is
    win.page.y = 600
    const kept = row(ids[2]!)
    await pollTick()
    expect(row(ids[2]!), 'the idle frame kept the list').toBe(kept)
    resolveItem(db, ids[4]!)
    await pollTick()
    expect(openIds(), 'a different ask leaving moves nothing').toEqual([ids[2]])
    expect(win.page.y).toBe(600)
    expect(win.scrollTo).not.toHaveBeenCalled()
    sendIn(ids[2]!).focus()
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([ids[3]])
    expect(win.page.y).toBe(600)
  })

  it('puts the scroll back when keyboard focus is on a row and no ask is open (narrow)', async () => {
    setViewport('narrow')
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    expect(openIds()).toEqual([])
    // the row toggle opens and closes the inline card; the row stays selected, and focus rests on it
    click(row(ids[2]!))
    await settle()
    click(row(ids[2]!))
    await settle()
    expect(openIds()).toEqual([])
    row(ids[2]!)!.focus()
    // the close itself took the focused card out (the model moved the window): the person scrolls back
    win.page.y = 1430
    await changedPollTick(db)
    expect(document.activeElement).toBe(row(ids[2]!))
    expect(selectedIds()).toEqual([ids[2]])
    expect(win.page.y).toBe(1430)
    expect(win.scrollTo).toHaveBeenCalledWith(0, 1430)
    win.scrollTo.mockClear()
    ;(document.activeElement as HTMLElement).blur()
    await changedPollTick(db)
    expect(win.scrollTo).not.toHaveBeenCalled()
  })
  it('puts the scroll back when a row held focus in a window in the background, and moves no focus', async () => {
    setViewport('narrow')
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    click(row(ids[2]!))
    await settle()
    expect(openIds()).toEqual([])
    row(ids[2]!)!.focus()
    win.page.y = 1430
    win.scrollTo.mockClear()
    // the person went to another window: the page keeps its focused row but no longer has the window's focus
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    await changedPollTick(db)
    expect(win.page.y).toBe(1430)
    expect(win.scrollTo).toHaveBeenCalledWith(0, 1430)
    expect(selectedIds()).toEqual([ids[2]])
    expect(document.activeElement, 'focus is not put back in a window in the background').toBe(document.body)
  })
  it('leaves the scroll to Plans when the ask Home kept open leaves while Plans shows', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    click(document.querySelector('#tabs .tab[data-tab="boards"]'))
    await settle()
    expect(document.getElementById('dashboard')!.hidden).toBe(true)
    expect(openIds(), 'Home keeps its open ask while Plans shows').toEqual([ids[2]])
    win.page.y = 300
    win.scrollTo.mockClear()
    // Plans' own rebuild moves the window after Home's list has been rebuilt in the same frame
    const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!
    vi.spyOn(Element.prototype, 'innerHTML', 'set').mockImplementation(function (this: Element, value: string) {
      if (this.matches('#boards .boards')) win.page.y = 340
      innerHTML.set!.call(this, value)
    })
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(row(ids[2]!)).toBeNull()
    expect(win.page.y).toBe(340)
    expect(win.scrollTo).not.toHaveBeenCalled()
  })
  it('puts the scroll back when an ask comes forward by itself while focus is on a row and none was open', async () => {
    db = freshDb()
    const ids = asks(db, 3)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    replyItem(db, ids[0]!, 'Yes')
    replyItem(db, ids[1]!, 'Yes')
    await pollTick()
    expect(openIds()).toEqual([ids[2]])
    sendIn(ids[2]!).focus()
    // jsdom has no layout for the open row's own repair of the frames above to measure
    win.page.y = 1430
    // the last waiting ask leaves: nothing comes forward, and focus goes to the row in its place
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([])
    expect(document.activeElement).toBe(row(ids[1]!))
    expect(win.page.y).toBe(1430)
    // the agent's next ask arrives and comes forward in a frame that removed the focused row
    const [next] = asks(db, 1)
    await pollTick()
    expect(openIds()).toEqual([next])
    expect(win.page.y).toBe(1430)
  })
})

describe('narrow: the open row leaves', () => {
  it('selects the row that followed it, opens no card by itself, and keeps the scroll', async () => {
    setViewport('narrow')
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    expect(openIds()).toEqual([ids[2]])
    sendIn(ids[2]!).focus()
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([])
    expect(selectedIds()).toEqual([ids[3]])
    expect(document.activeElement).toBe(row(ids[3]!))
    expect(win.page.y).toBe(1430)
  })

  it('selects the row before it when the one that left was the last', async () => {
    setViewport('narrow')
    db = freshDb()
    const ids = asks(db, 4)
    await bootApp(db)
    click(row(ids[3]!))
    await settle()
    resolveItem(db, ids[3]!)
    await pollTick()
    expect(selectedIds()).toEqual([ids[2]])
  })
  it('in the Newest sort, selects the row before it, not a new ask drawn at the top', async () => {
    setViewport('narrow')
    localStorage.setItem('agent-inbox-default-sort', 'newest')
    db = freshDb()
    const ids = asks(db, 4)
    await bootApp(db)
    click(row(ids[0]!))
    await settle()
    resolveItem(db, ids[0]!)
    const [fresh] = asks(db, 1)
    await pollTick()
    expect(rows()[0]!.dataset.cardId).toBe(fresh)
    expect(selectedIds()).toEqual([ids[1]])
  })
})

describe('what holds as before', () => {
  it('a different ask leaving keeps the open one, its selection and the scroll', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    const win = windowModel(1430)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    resolveItem(db, ids[3]!)
    await pollTick()
    expect(openIds()).toEqual([ids[2]])
    expect(selectedIds()).toEqual([ids[2]])
    expect(win.scrollTo).not.toHaveBeenCalled()
  })

  it('an ask the person closed does not come back, and none comes forward when it leaves', async () => {
    db = freshDb()
    const ids = asks(db, 5)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    click(row(ids[2]!)!.querySelector('.nrow-card-close'))
    await settle()
    expect(openIds()).toEqual([])
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([])
    expect(front()).toBe(false)
  })

  it('while focus rests in the lanes, the next ask takes the place and focus stays there', async () => {
    db = freshDb()
    upsertActivity(db, { ...AGENT, session: 'here', doing: 'Working on it', idle: false })
    const ids = asks(db, 5)
    await bootApp(db)
    click(row(ids[2]!))
    await settle()
    const control = document.querySelector<HTMLElement>('#dashboard [data-session-card] [data-ah-action]')!
    control.focus()
    resolveItem(db, ids[2]!)
    await pollTick()
    expect(openIds()).toEqual([ids[3]])
    expect(document.activeElement).toBe(control)
  })
})
