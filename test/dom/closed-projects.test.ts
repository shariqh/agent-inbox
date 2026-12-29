// @vitest-environment jsdom
// test/dom/closed-projects.test.ts
//
// Issue #32 — close / reopen a project — driven through the REAL viewer
// frontend against a REAL temp SQLite DB. The source-text half (which data each
// call site is handed) lives in test/shell.test.ts; this file is the behaviour:
// the × actually retires a tab, the badge actually drops, a peek actually does
// NOT reopen, and a new flag actually brings the project back.
//
// Read the blind-spot list in docs/architecture/testing.md before adding a CSS assertion here:
// `@media` never matches in jsdom, so nothing about the narrow-width
// close/reopen rules can be verified from this file.
import { describe, it, expect, afterEach } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, upsertBoard, upsertActivity, closedProjects } from '../../src/store.js'
import {
  advanceClock, badgeCount, bootApp, buttonLabelled, click, freshDb, pollTick, rowTitles,
  settle, tabCount, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

function open(): Database.Database {
  db = freshDb()
  return db
}

const q = (d: Database.Database, project: string, title: string, over: { session?: string } = {}) =>
  insertItem(d, { project, stream: 'main', agent: 'claude', kind: 'question', title, ...over })

/** A project's mark in the rail; the rail holds open projects only (R14). */
const railTab = (project: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`#rail button.rail-tab[data-project="${project}"]`)

const openRailTab = railTab

const archivedTrigger = () => document.getElementById('closedProjectsTrigger')

/** Opens the launcher's Archived projects group as a person would, by the rail's Archived trigger (release 4). */
function openArchived(): void {
  const trigger = archivedTrigger()
  if (trigger && !document.getElementById('launcher')) click(trigger)
}

/** An archived project's row in the launcher's Archived projects group: a click on it peeks (release 4). */
const foldTab = (project: string): HTMLElement | null => {
  openArchived()
  return document.querySelector<HTMLElement>(`#launcher [role="option"][data-entry="archived:${CSS.escape(project)}"]`)
}

/** The × that is a SIBLING of a project's mark (never a child of it). */
const rowAction = (project: string, cls: 'rail-close'): HTMLElement | null =>
  railTab(project)?.parentElement?.querySelector<HTMLElement>(`.${cls}`) ?? null

/** An archived project's Reopen, on its row in the launcher's Archived projects group. */
const reopenAction = (project: string): HTMLElement | null => {
  openArchived()
  return document.querySelector<HTMLElement>(`#launcher [data-entry="archived:${CSS.escape(project)}"] .search-result-reopen`)
}

const banner = () => document.querySelector<HTMLElement>('.closed-banner')

describe('closing a project from the rail (issue #32)', () => {
  it('retires the mark into the Archived popover and drops the project out of every count', async () => {
    const d = open()
    q(d, 'alpha', 'a-question')
    advanceClock()
    q(d, 'beta', 'b-question')

    const bridge = await bootApp(d)
    expect(badgeCount()).toBe(2)
    expect(tabCount('dashboard')).toBe('2')

    click(rowAction('beta', 'rail-close'))
    await settle()

    expect(closedProjects(d), 'the close must reach SQLite, not just the client').toEqual(['beta'])
    expect(bridge.posts.map((p) => p.url)).toContain('/api/projects/close')
    expect(JSON.parse(String(bridge.posts.at(-1)!.init!.body))).toEqual({ project: 'beta' })
    // the number leaves the badge, the title and the tab count together
    expect(badgeCount()).toBe(1)
    expect(document.title).toBe('(1) Agent Inbox')
    expect(tabCount('dashboard')).toBe('1')
    // …and the list
    expect(rowTitles()).toEqual(['a-question'])
    // the tab moved, it was not deleted
    expect(openRailTab('beta')).toBeNull()
    expect(foldTab('beta')).toBeTruthy()
    expect(openRailTab('alpha')).toBeTruthy()
  })

  it('relocates the suppressed number into the Archived popover instead of destroying it, and never paints it red', async () => {
    const d = open()
    // a blocked board row always escalates in the open rail, said in words (R8); the popover must not
    upsertBoard(d, {
      project: 'beta', stream: 'main', agent: 'claude', title: 'Rollout',
      rows: [{ label: 'deploy', status: 'blocked' }],
    })
    advanceClock()
    q(d, 'beta', 'b-question')

    await bootApp(d)
    expect(railTab('beta')?.getAttribute('aria-description')).toBe('2 waiting on you, 1 for over an hour')

    click(rowAction('beta', 'rail-close'))
    await settle()

    // release 4: the Archived projects row says in words what the badge is no longer counting, and never alarms
    const archivedRow = foldTab('beta')!
    expect(archivedRow.querySelector('.search-result-context')?.textContent).toBe('Archived · 2 waiting')
    expect(archivedRow.querySelector('.escalated'), 'a suppressed project must not alarm').toBeNull()
    document.getElementById('launcherInput')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(archivedTrigger()?.getAttribute('aria-label')).toBe('Archived (1), 2 items muted')
    expect(archivedTrigger()?.querySelector('.rail-badge')?.textContent).toBe('1')
    expect(badgeCount()).toBe(0)
  })

  it('survives the 3s poll — closure is server state, not an optimistic client flag', async () => {
    const d = open()
    q(d, 'beta', 'b-question')
    await bootApp(d)

    click(rowAction('beta', 'rail-close'))
    await settle()
    await pollTick()

    expect(badgeCount()).toBe(0)
    expect(foldTab('beta')).toBeTruthy()
    expect(openRailTab('beta')).toBeNull()
  })

  it('cannot resurrect a closed project through the triage deck (tenet 3 names the deck)', async () => {
    const d = open()
    q(d, 'beta', 'b-question')
    await bootApp(d)

    click(rowAction('beta', 'rail-close'))
    await settle()
    click(buttonLabelled('Review queue'))
    await settle()

    expect(document.querySelector('.lb-clear')?.textContent).toContain('All clear')
  })

  it('folds a closed project\'s session out of the strip, as out of Working (release 5, T3)', async () => {
    const d = open()
    q(d, 'beta', 'b-question')
    upsertActivity(d, { session: 's1', project: 'beta', stream: 'main', agent: 'claude', doing: 'still working' })
    await bootApp(d)
    expect(document.querySelector('#sessionsIndicator .si-k')?.textContent).toBe('1')
    expect(document.querySelector('#sessionsIndicator .si-v')?.textContent).toBe('working')

    click(rowAction('beta', 'rail-close'))
    await settle()

    // release 5 (T3): the strip counts the main place's cards, as Working does; the folded card is not one
    expect(document.querySelector('#sessionsIndicator .si-k')?.textContent).toBe('0')
    expect(document.querySelector('#agentSlot [data-strip-session="s1"]')).toBeNull()
    // the Agents home keeps its card, folded under the closed projects
    expect(document.querySelector('.agents-home [data-ah-fold="closed"]')?.hasAttribute('hidden')).toBe(false)
    expect(document.querySelector('.agents-home [data-ah-fold="closed"] > summary')?.textContent).toBe('In closed projects (1)')
  })
})

describe('peeking into a closed project (issue #32)', () => {
  async function closedBeta(): Promise<Database.Database> {
    const d = open()
    q(d, 'alpha', 'a-question')
    advanceClock()
    q(d, 'beta', 'b-question')
    await bootApp(d)
    click(rowAction('beta', 'rail-close'))
    await settle()
    return d
  }

  it('shows the project without reopening it — looking is not a mutation', async () => {
    const d = await closedBeta()

    click(foldTab('beta'))
    await settle()

    expect(rowTitles()).toEqual(['b-question'])
    expect(closedProjects(d), 'a peek must not reopen').toEqual(['beta'])
    expect(foldTab('beta'), 'the project stays in the popover while peeked').toBeTruthy()
    // the peek does NOT resurrect the suppressed count
    expect(badgeCount()).toBe(1)
  })

  it('prints a banner naming the suppression, rather than leaving two numbers disagreeing', async () => {
    await closedBeta()
    click(foldTab('beta'))
    await settle()

    const text = banner()?.textContent ?? ''
    expect(text).toContain('beta is closed')
    expect(text).toContain('Needs you count or Review queue')
    // agent-authored project name never becomes live markup
    expect(banner()?.querySelectorAll('img, script')).toHaveLength(0)
  })

  it('shows the banner on every tab, not only on Needs-you', async () => {
    await closedBeta()
    click(foldTab('beta'))
    await settle()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()

    expect(banner()?.textContent).toContain('beta is closed')
  })

  it("the banner's Reopen button brings the project back into the rail and the badge", async () => {
    const d = await closedBeta()
    click(foldTab('beta'))
    await settle()

    click(buttonLabelled('Reopen', banner()!))
    await settle()

    expect(closedProjects(d)).toEqual([])
    expect(banner()).toBeNull()
    expect(openRailTab('beta')).toBeTruthy()
    expect(archivedTrigger()).toBeNull()
    expect(badgeCount()).toBe(2)
  })

  it('the popover’s Reopen reopens without needing a peek first', async () => {
    const d = await closedBeta()

    click(reopenAction('beta'))
    await settle()

    expect(closedProjects(d)).toEqual([])
    expect(openRailTab('beta')).toBeTruthy()
    expect(badgeCount()).toBe(2)
  })

  it('a closed project the human has selected is NOT evicted by renderRail’s stale-filter reconciliation', async () => {
    await closedBeta()
    click(foldTab('beta'))
    await settle()
    // three more renders' worth of reconciliation
    await pollTick()

    // release 4: the peek closed the launcher; the page holds the peek
    expect(document.querySelector('.closed-banner')).not.toBeNull()
    expect(document.querySelector('#projectChip .project-chip-name')?.textContent).toBe('beta')
    expect(rowTitles()).toEqual(['b-question'])
  })
})

describe('implicit reopen — nothing an agent raises stays muted (issue #32)', () => {
  it('a NEW question in a closed project brings it back into the rail and the badge', async () => {
    const d = open()
    q(d, 'alpha', 'a-question')
    advanceClock()
    q(d, 'beta', 'old-question')
    await bootApp(d)

    click(rowAction('beta', 'rail-close'))
    await settle()
    expect(badgeCount()).toBe(1)

    advanceClock() // the close stamped `now`; the new flag must land strictly after it
    q(d, 'beta', 'fresh-question')
    await pollTick()

    expect(closedProjects(d), 'reopen is DERIVED — nothing wrote a row').toEqual([])
    expect(openRailTab('beta')).toBeTruthy()
    expect(archivedTrigger()).toBeNull()
    // BOTH beta questions come back, not just the new one
    expect(badgeCount()).toBe(3)
    expect(rowTitles().sort()).toEqual(['a-question', 'fresh-question', 'old-question'])
  })

  it('a live session alone does NOT reopen it — presence is not new content', async () => {
    const d = open()
    q(d, 'beta', 'b-question')
    await bootApp(d)

    click(rowAction('beta', 'rail-close'))
    await settle()

    advanceClock()
    upsertActivity(d, { session: 's9', project: 'beta', stream: 'main', agent: 'claude', doing: 'reading' })
    await pollTick()

    expect(closedProjects(d)).toEqual(['beta'])
    expect(foldTab('beta')).toBeTruthy()
    expect(badgeCount()).toBe(0)
  })
})

describe('the Archived popover and keyboard reachability (issue #32)', () => {
  it('close/reopen buttons are siblings of the tab and stay out of the tab order (§13)', async () => {
    const d = open()
    q(d, 'beta', 'b-question')
    await bootApp(d)

    const close = rowAction('beta', 'rail-close')!
    expect(close.parentElement!.classList.contains('rail-row')).toBe(true)
    expect(railTab('beta')!.contains(close), 'a <button> may not contain interactive content').toBe(false)
    expect(close.tabIndex).toBe(-1)
    expect(close.querySelector('.rail-action-glyph')?.textContent).toBe('×')
    expect(close.getAttribute('aria-label')).toBe('Archive project beta')
    expect(close.title).toContain('Archive beta')
  })

  it('Delete on a focused rail tab is the keyboard path to closing it', async () => {
    const d = open()
    q(d, 'alpha', 'a-question')
    advanceClock()
    q(d, 'beta', 'b-question')
    await bootApp(d)

    railTab('beta')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    await settle()

    expect(closedProjects(d)).toEqual(['beta'])
    expect(foldTab('beta')).toBeTruthy()
  })

  it('arrow keys move between the marks only, never into the Archived popover', async () => {
    const d = open()
    q(d, 'alpha', 'a-question')
    advanceClock()
    q(d, 'beta', 'b-question')
    advanceClock()
    q(d, 'gamma', 'c-question')
    await bootApp(d)

    click(rowAction('gamma', 'rail-close'))
    await settle()
    openArchived()
    expect(foldTab('gamma')).toBeTruthy()

    railTab('beta')!.focus()
    expect(document.activeElement).toBe(railTab('beta'))
    // NOT bubbling: app.js also owns a document-level arrow-key router for the
    // Needs-you list, and this assertion is about wireTablist's own handler
    document.getElementById('rail')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown' }))

    // beta is the LAST mark, so the list wraps back to alpha; the popover is outside the tablist
    expect(document.activeElement).toBe(railTab('alpha'))
    expect(document.activeElement).not.toBe(foldTab('gamma'))
  })

  it('the Archived projects group survives the poll rebuild once opened (release 4)', async () => {
    const d = open()
    q(d, 'alpha', 'a-question')
    advanceClock()
    q(d, 'beta', 'b-question')
    await bootApp(d)

    click(rowAction('beta', 'rail-close'))
    await settle()
    expect(document.getElementById('launcher'), 'archiving opens nothing (R18)').toBeNull()
    openArchived()
    await settle()
    expect(foldTab('beta')).toBeTruthy()

    advanceClock()
    q(d, 'alpha', 'a-second')
    await pollTick()
    expect(document.getElementById('launcher')).toBeTruthy()
    expect(foldTab('beta')).toBeTruthy()
  })
})
