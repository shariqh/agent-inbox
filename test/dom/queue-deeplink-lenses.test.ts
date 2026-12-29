// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import {
  advanceClock, bootApp, buttonLabelled, click, freshDb, navigateToHash, row, rowTitles,
  settle, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

describe('Needs-you deep-link lens reconciliation', () => {
  it('includes a target beyond page ten and clears filters that exclude the explicit target', async () => {
    db = freshDb()
    localStorage.setItem('agent-inbox-last-visit', new Date(Date.now() + 60_000).toISOString())
    const target = insertItem(db, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Explicit target',
      action_owner: 'approval',
      options: [{ label: 'Approve', recommended: true }],
    })
    for (let i = 0; i < 11; i++) {
      advanceClock()
      insertItem(db, {
        project: 'alpha',
        stream: 'main',
        agent: 'copilot',
        kind: 'question',
        title: `Alpha newer ${i}`,
        action_owner: 'approval',
      })
    }
    advanceClock()
    insertItem(db, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Beta copilot task',
      action_owner: 'task',
    })
    advanceClock()
    insertItem(db, {
      project: 'beta',
      stream: 'main',
      agent: 'claude',
      kind: 'question',
      title: 'Beta claude task',
      action_owner: 'task',
    })
    await bootApp(db)

    // release 6 (L11): the Priority menu's Order radios
    const sort = document.querySelector<HTMLInputElement>('#priorityPanel input[name="queueOrder"][value="newest"]')!
    sort.checked = true
    sort.dispatchEvent(new Event('change', { bubbles: true }))
    click(document.querySelector('#rail button[data-project="beta"]'))
    const agent = document.getElementById('agentSelect') as HTMLSelectElement
    agent.value = 'claude'
    agent.dispatchEvent(new Event('change', { bubbles: true }))
    // release 6 (L11): Show is one choice; Updates leaves the target out
    const updates = document.querySelector<HTMLInputElement>('#priorityPanel input[name="queueShow"][value="updates"]')!
    updates.checked = true
    updates.dispatchEvent(new Event('change', { bubbles: true }))
    expect(row(target)).toBeNull()

    navigateToHash(`#item/${target}`)
    await settle()

    // release 4: a landing leaves no launcher open
    expect(document.getElementById('launcher')).toBeNull()
    expect((document.getElementById('agentSelect') as HTMLSelectElement).value).toBe('')
    expect(document.querySelector('#rail button[data-project="alpha"]')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector<HTMLInputElement>('#priorityPanel input[name="queueShow"]:checked')?.value).toBe('all')
    expect(rowTitles()).toContain('Explicit target')
    expect(row(target)?.dataset.open).toBe('1')
    expect(row(target)?.classList.contains('selected')).toBe(true)
    // release 6 (L9): a link brings its ask forward, focus on its title inside its line
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
    expect(row(target)!.contains(document.activeElement)).toBe(true)
  })
})
