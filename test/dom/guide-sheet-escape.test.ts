// @vitest-environment jsdom
// test/dom/guide-sheet-escape.test.ts — Escape from inside Settings closes Settings and the guide sheet
// that was opened from it. Its own file: the harness keeps a booted page's document listeners, so a
// second boot in one file would answer Escape with the first boot's state.
import { afterEach, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
})

it('closes with Settings on Escape from inside Settings', async () => {
  db = freshDb()
  insertItem(db, { project: 'garden', agent: 'claude', stream: 'main', kind: 'question', title: 'Water it?', detail: 'One ask.' })
  await bootApp(db)
  click(document.getElementById('gear'))
  await settle()
  click(document.querySelector('#settings-section-general .settings-head .guide-link'))
  const heading = document.querySelector<HTMLElement>('#settings-heading-general')!
  heading.tabIndex = -1
  heading.focus()
  heading.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await settle()
  expect(document.getElementById('setup')!.hidden).toBe(true)
  expect(document.getElementById('guideSheet')!.hidden).toBe(true)
})

