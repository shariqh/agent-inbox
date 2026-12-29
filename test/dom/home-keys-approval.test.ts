// @vitest-environment jsdom
// Release 6, pull request 2: on another person's approval, the ask in front takes none of E, X, S, P, M, N and 1
// (K8). One key-pressing test (W47).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertPerson } from '../../src/store.js'
import { bootApp, click, freshDb, frontId, row, settle, setViewport, showInbox, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null; vi.restoreAllMocks() })

async function home(d: Database.Database, width: number | 'wide' = 'wide') {
  setViewport(width)
  const bridge = await bootApp(d)
  await showInbox()
  return bridge
}
const card = () => document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"] > .nrow-card')
const title = () => document.getElementById('askTitle')
const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const event = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

const GARDEN = { project: 'garden', stream: 'main', agent: 'claude-code' } as const
const approval = (d: Database.Database, person: string | null, title: string) => insertItem(d, {
  ...GARDEN, ...(person ? { stream: `${person}/main`, person } : {}), kind: 'question', title, action_owner: 'approval',
  options: [{ label: 'Approve', recommended: true, detail: 'Publish the prices.' }, { label: 'Hold' }],
})

describe('the keys on another person’s approval (K8)', () => {
  it('makes E, X, S, P, M, N and 1 inert on another person’s approval', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const theirs = approval(db, friend, 'Approve the prices?')
    approval(db, null, 'Approve the photos?')
    const bridge = await home(db)
    // another person's ask waits under the footer's "for others" line (L7), so its fold opens first
    const fold = () => document.querySelector<HTMLDetailsElement>('#needsYouList details[data-deferred-fold="others"]')!
    if (!fold().open) { click(fold().querySelector('summary')); await settle() }
    click(row(theirs)!.querySelector('.nrow-title')); await settle()
    expect(frontId()).toBe(theirs)
    title()!.focus()
    for (const k of ['e', 'x', 's', 'p', 'm', 'n', '1']) key(title()!, k)
    await settle()
    expect(bridge.posts).toEqual([])
    expect(card()!.querySelector('details.ask-more[open]')).toBeNull()
    expect(frontId()).toBe(theirs)
  })
})
