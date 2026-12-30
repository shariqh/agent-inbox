// @vitest-environment jsdom
// Release 6, pull request 2: the launcher's item actions run only on an item (K6); with a plan step in front it
// lists no Dismiss.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { upsertBoard } from '../../src/store.js'
import { bootApp, freshDb, searchFor, setViewport, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

const AGENT = { project: 'garden', stream: 'main', agent: 'copilot' } as const
async function home(d: Database.Database, width: number | 'wide' = 'wide') {
  setViewport(width)
  const bridge = await bootApp(d)
  await showInbox()
  return bridge
}

describe('the launcher with a plan step in front (K6)', () => {
  it('lists no Dismiss for a plan step', async () => {
    db = freshDb()
    upsertBoard(db, { ...AGENT, title: 'Spring plan', rows: [{ label: 'Order seeds', status: 'blocked', options: [{ label: 'Order now' }, { label: 'Wait' }] }] } as never)
    await home(db)
    expect(document.querySelector('#needsYouList .nrow[data-open="1"]')!.classList.contains('nrow-row')).toBe(true)
    await searchFor('Dismiss')
    expect(document.querySelectorAll('#searchResults [data-entry="action:act-02"]')).toHaveLength(0)
  })
})
