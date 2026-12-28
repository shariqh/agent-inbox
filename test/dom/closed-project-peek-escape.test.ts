// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { closedProjects, insertItem } from '../../src/store.js'
import {
  advanceClock, bootApp, click, freshDb, rowTitles, settle, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const railTab = (project: string): HTMLElement | null =>
  document.querySelector(`#rail button.rail-tab[data-project="${project}"]`)

const rowAction = (project: string): HTMLElement | null =>
  railTab(project)?.parentElement?.querySelector('.rail-close') ?? null

it('exits an archived-project peek on Escape, after the first Escape shuts the popover', async () => {
  db = freshDb()
  insertItem(db, { project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question', title: 'a-question' })
  advanceClock()
  insertItem(db, { project: 'beta', stream: 'main', agent: 'copilot', kind: 'question', title: 'b-question' })
  await bootApp(db)

  click(rowAction('beta'))
  await settle()
  click(document.getElementById('closedProjectsTrigger'))
  click(document.querySelector('#closedProjectsPopover [data-project="beta"] .closed-project-peek'))
  await settle()
  expect(document.querySelector('.closed-banner')?.textContent).toContain('beta is closed')
  expect(rowTitles()).toEqual(['b-question'])

  const escape = () => document.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  }))
  // the open popover takes the first Escape and gives focus to its trigger (Y7)
  escape()
  await settle()
  expect(document.getElementById('closedProjectsPopover')).toBeNull()
  expect(document.activeElement).toBe(document.getElementById('closedProjectsTrigger'))
  expect(rowTitles()).toEqual(['b-question'])

  escape()
  await settle()
  expect(closedProjects(db), 'exiting a peek must not reopen the project').toEqual(['beta'])
  expect(document.querySelector('.closed-banner')).toBeNull()
  expect(rowTitles()).toEqual(['a-question'])
  expect(document.querySelector('#rail .rail-tab[aria-selected="true"]')).toBeNull()
  expect(document.getElementById('projectChip')!.hidden).toBe(true)
  expect(document.activeElement).toBe(document.getElementById('closedProjectsTrigger'))
})
