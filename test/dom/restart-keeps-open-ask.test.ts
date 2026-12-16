// @vitest-environment jsdom
// Issue #746: a viewer restart reloads the page. A reader in the middle of an ask
// comes back to that ask, open, at the place they had scrolled to. An ask that was
// answered, resolved or dismissed while the viewer restarted is not brought back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { answerItem, dismissItem, insertItem, resolveItem, upsertBoard } from '../../src/store.js'
import {
  advanceClock, answerInput, bootApp, click, collapseRow, freshDb, pollTick, row, rows, settle, setViewport, showInbox, type,
  useDomTest,
} from './harness.js'

useDomTest()

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const
const HOUR = 60 * 60_000

let db: Database.Database | null = null
let reload: ReturnType<typeof vi.fn>
let boot = 'original-viewer'
const realEntries = Object.getOwnPropertyDescriptor(performance, 'getEntriesByType')

beforeEach(() => {
  boot = 'original-viewer'
  reload = vi.fn()
  vi.stubGlobal('location', { hash: '', reload })
})
afterEach(() => {
  db?.close()
  db = null
  vi.unstubAllGlobals()
  if (realEntries) Object.defineProperty(performance, 'getEntriesByType', realEntries)
  else delete (performance as { getEntriesByType?: unknown }).getEntriesByType
})

function markedBoot(d: Database.Database) {
  return bootApp(d, {
    interceptFetch: async (_input, _init, next) => {
      const response = await next()
      response.headers.set('x-inbox-boot', boot)
      return response
    },
  })
}

// The page location.reload() would load: the same window and storage, a fresh app.
async function reloadedPage(d: Database.Database): Promise<void> {
  const now = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(now)
  vi.resetModules()
  Object.defineProperty(performance, 'getEntriesByType', {
    configurable: true,
    value: (type: string) => (type === 'navigation' ? [{ type: 'reload' }] : []),
  })
  await markedBoot(d)
}

function card(id: string): HTMLElement | null {
  return row(id)?.querySelector<HTMLElement>('.nrow-card') ?? null
}

// Two asks; the reader opens the one that does not come to the front by itself.
async function readerInAsk(): Promise<{ id: string; other: string }> {
  setViewport('wide')
  db = freshDb()
  const first = insertItem(db, { ...AGENT, kind: 'question', title: 'Pick a release day' })
  advanceClock()
  const second = insertItem(db, {
    ...AGENT, kind: 'question', title: 'Review the long proposal',
    detail: 'The full proposal extends below the fold.', context: 'Long background '.repeat(100),
  })
  await markedBoot(db)
  await showInbox()
  const [top] = rows().map((el) => el.dataset.cardId)
  const id = top === first ? second : first
  const other = id === first ? second : first
  click(row(id))
  await settle()
  card(id)!.scrollTop = 300
  card(id)!.dispatchEvent(new Event('scroll'))
  await pollTick()
  return { id, other }
}

async function restartViewer(): Promise<void> {
  boot = 'restarted-viewer'
  await pollTick()
  expect(reload).toHaveBeenCalledTimes(1)
}

describe('a viewer restart keeps the open ask', () => {
  it('reopens the ask the reader had open, at the offset they had scrolled to', async () => {
    const { id, other } = await readerInAsk()
    await restartViewer()
    await reloadedPage(db!)
    await settle()
    expect(row(id)?.getAttribute('aria-expanded')).toBe('true')
    expect(card(other)).toBeNull()
    expect(card(id)?.scrollTop).toBe(300)
  })

  it('keeps the Details the reader opened, which the offset is measured against', async () => {
    const { id } = await readerInAsk()
    const details = () => card(id)?.querySelector<HTMLDetailsElement>('details.card-context') ?? null
    details()!.open = true
    details()!.dispatchEvent(new Event('toggle'))
    await restartViewer()
    await reloadedPage(db!)
    await settle()
    expect(details()?.open).toBe(true)
    expect(card(id)?.scrollTop).toBe(300)
  })

  it('keeps it across later polls of the restarted viewer', async () => {
    const { id } = await readerInAsk()
    await restartViewer()
    await reloadedPage(db!)
    await settle()
    await pollTick()
    await settle()
    expect(card(id)?.scrollTop).toBe(300)
  })

  for (const [what, close] of [
    ['answered in chat', (d: Database.Database, id: string) => { answerItem(d, id, 'Thursday.') }],
    ['resolved', (d: Database.Database, id: string) => { resolveItem(d, id, 'Done.') }],
    ['dismissed', (d: Database.Database, id: string) => { dismissItem(d, id) }],
  ] as const) {
    it(`does not bring back an ask ${what} while the viewer restarted`, async () => {
      const { id } = await readerInAsk()
      await restartViewer()
      close(db!, id)
      await reloadedPage(db!)
      await settle()
      expect(card(id)).toBeNull()
      expect(row(id)?.getAttribute('aria-expanded') ?? 'false').toBe('false')
    })
  }

  it('restores once: the next reload brings back only what a new restart saved', async () => {
    const { id } = await readerInAsk()
    await restartViewer()
    await reloadedPage(db!)
    await settle()
    await collapseRow(id)
    await reloadedPage(db!)
    await settle()
    expect(card(id)).toBeNull()
  })

  // #746 review: a notification click, a search jump or a plan link leaves #item/<id> in
  // the URL for the life of the window. The saved ask is newer than that hash.
  for (const [what, target] of [
    ['another waiting ask', (_d: Database.Database, other: string) => other],
    ['an answered ask', (d: Database.Database) => {
      const answered = insertItem(d, { ...AGENT, project: 'beta', kind: 'question', title: 'Answered earlier' })
      answerItem(d, answered, 'Yes.')
      return answered
    }],
    ['a plan', (d: Database.Database) => upsertBoard(d, {
      ...AGENT, project: 'beta', title: 'Rollout', rows: [{ label: 'Ship it', status: 'tracked' }],
    }).boardId],
  ] as const) {
    it(`keeps the restored ask over a deep-link hash left on ${what}`, async () => {
      const { id, other } = await readerInAsk()
      location.hash = `#item/${encodeURIComponent(target(db!, other))}`
      await restartViewer()
      await reloadedPage(db!)
      await settle()
      expect(document.querySelector<HTMLElement>('#tabs .tab[aria-selected="true"]')?.dataset.tab).toBe('dashboard')
      expect(row(id)?.getAttribute('aria-expanded')).toBe('true')
      expect(card(id)?.scrollTop).toBe(300)
      expect(card(other)).toBeNull()
    })
  }

  it('still lands on the hash when there is no saved ask to restore', async () => {
    const { id, other } = await readerInAsk()
    await collapseRow(id)
    location.hash = `#item/${other}`
    await restartViewer()
    await reloadedPage(db!)
    await settle()
    expect(row(other)?.getAttribute('aria-expanded')).toBe('true')
  })

  it('reopens an ask the reader had open from the stale fold', async () => {
    setViewport('wide')
    db = freshDb()
    const stale = insertItem(db, {
      ...AGENT, kind: 'question', title: 'Old question',
      detail: 'Nobody is listening any more.', context: 'Long background '.repeat(100),
    })
    vi.setSystemTime(Date.now() + 73 * HOUR)
    const fresh = insertItem(db, { ...AGENT, kind: 'question', title: 'New question' })
    await markedBoot(db)
    await showInbox()
    const fold = () => row(stale)!.closest<HTMLDetailsElement>('.stale-fold')!
    fold().open = true
    fold().dispatchEvent(new Event('toggle'))
    await settle()
    click(row(stale))
    await settle()
    card(stale)!.scrollTop = 300
    card(stale)!.dispatchEvent(new Event('scroll'))
    await pollTick()
    await restartViewer()
    await reloadedPage(db!)
    await settle()
    expect(fold().open).toBe(true)
    expect(row(stale)?.getAttribute('aria-expanded')).toBe('true')
    expect(card(stale)?.scrollTop).toBe(300)
    expect(card(fresh)).toBeNull()
  })

  it('holds the reload while an answer is typed, and the text stays in its editor', async () => {
    const { id } = await readerInAsk()
    type(answerInput(id), 'Thursday, after the backup.')
    boot = 'restarted-viewer'
    await pollTick()
    expect(reload).not.toHaveBeenCalled()
    expect(answerInput(id)?.value).toBe('Thursday, after the backup.')
  })
})
