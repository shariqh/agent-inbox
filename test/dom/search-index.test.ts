// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { archiveBoard, getBoard, insertItem, listBoards, upsertBoard } from '../../src/store.js'
import {
  advanceClock, bootApp, click, freshDb, pollTick, row, rowTitles, searchFor, settle, type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
})

function open(): Database.Database {
  db = freshDb()
  return db
}

// Release 4: search is the launcher (⌘K). Its field and its list (#searchResults) exist only while it is open.
const launcherOpen = (): boolean => document.getElementById('launcher') !== null

/** The launcher's field, the launcher opened by ⌘K first when it is shut. */
function input(): HTMLInputElement {
  if (!launcherOpen()) {
    ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
  }
  return document.getElementById('launcherInput') as HTMLInputElement
}

function results(): HTMLElement {
  return document.getElementById('searchResults')!
}

function option(target: string): HTMLElement | null {
  return results().querySelector(`[role="option"][data-search-target="${target}"]`)
}

describe('workspace search index', () => {
  it('closes the launcher on Escape without letting a pending debounce reopen it', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Choose the launch window',
    })
    await bootApp(d)

    const field = input()
    expect(field.getAttribute('role')).toBe('combobox')
    expect(field.getAttribute('aria-controls')).toBe('searchResults')

    type(field, 'launch')
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    field.dispatchEvent(escape)
    await vi.advanceTimersByTimeAsync(200)

    expect(escape.defaultPrevented).toBe(true)
    expect(launcherOpen()).toBe(false)
    expect(document.getElementById('searchResults')).toBeNull()
    expect(document.activeElement).not.toBe(field)
  })

  it('shows clickable item results without narrowing the queue, then opens the selected item', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Unrelated budget review',
    })
    advanceClock()
    const target = insertItem(d, {
      project: 'beta',
      stream: 'release',
      agent: 'claude',
      kind: 'question',
      title: 'Choose the launch window',
      detail: 'Pick the safest production slot.',
    })
    await bootApp(d)
    const before = rowTitles().sort()

    await searchFor('launch')

    expect(rowTitles().sort()).toEqual(before)
    expect(launcherOpen()).toBe(true)
    expect(option(target)?.textContent).toContain('Choose the launch window')
    expect(option(target)?.textContent).toContain('Ask')
    expect(option(target)?.textContent).toContain('beta')
    expect(option(target)?.tabIndex).toBe(-1)
    // the ask and the setting "Start sessions from Agent Inbox", whose keyword is "launch" (release 4, C12)
    expect(document.getElementById('searchStatus')?.textContent).toContain('2 search results')

    const pointerDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    option(target)?.dispatchEvent(pointerDown)
    expect(pointerDown.defaultPrevented).toBe(true)
    click(option(target))
    await settle()

    expect(launcherOpen()).toBe(false)
    expect(row(target)?.dataset['open']).toBe('1')
  })

  it('opens and highlights the exact Background source when activating an item result', async () => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha',
      stream: 'release',
      agent: 'copilot',
      kind: 'question',
      title: 'Choose the launch window',
      context: 'The canary window is the safest production slot.',
    })
    await bootApp(d)
    await searchFor('canary')

    click(option(target))
    await settle()

    let background = row(target)?.querySelector<HTMLDetailsElement>('.card-context')
    expect(background?.open).toBe(true)
    expect(background?.querySelector('.search-jump-highlight')?.textContent).toBe('canary')
    expect(document.activeElement).toBe(background?.querySelector('summary'))

    await pollTick()
    background = row(target)?.querySelector<HTMLDetailsElement>('.card-context')
    expect(background?.open).toBe(true)
    expect(background?.querySelector('.search-jump-highlight')?.textContent).toBe('canary')

    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await settle()
    background = row(target)?.querySelector<HTMLDetailsElement>('.card-context')
    expect(background?.querySelector('.search-jump-highlight')?.textContent).toBe('canary')

    background!.open = false
    background!.dispatchEvent(new window.Event('toggle'))
    await pollTick()
    expect(row(target)?.querySelector<HTMLDetailsElement>('.card-context')?.open).toBe(false)
  })

  it('opens the owning plan row and highlights its matched Background source', async () => {
    const d = open()
    upsertBoard(d, {
      project: 'alpha',
      stream: 'release',
      agent: 'copilot',
      title: 'Launch readiness',
      rows: [{
        label: 'Deploy canary',
        status: 'tracked',
        note: 'The build is ready.',
        context: 'The Portugal region is the safest canary.',
      }],
    })
    const board = listBoards(d)[0]!
    const targetRow = board.rows[0]!
    await bootApp(d)
    await searchFor('Portugal')

    click(option(board.id))
    await settle()

    const panel = document.querySelector(`.row-panel-row[data-row-id="${targetRow.id}"]`)
    const background = panel?.querySelector<HTMLDetailsElement>('.card-context')
    expect(document.getElementById('boards')?.hidden).toBe(false)
    expect(background?.open).toBe(true)
    expect(background?.querySelector('.search-jump-highlight')?.textContent).toBe('Portugal')
    expect(document.activeElement).toBe(background?.querySelector('summary'))
  })

  it('highlights a matched plan-row label at its visible source', async () => {
    const d = open()
    upsertBoard(d, {
      project: 'alpha',
      stream: 'release',
      agent: 'copilot',
      title: 'Regional rollout',
      rows: [{
        label: 'Auckland deployment lane',
        status: 'tracked',
        note: 'The build is ready.',
      }],
    })
    const board = listBoards(d)[0]!
    await bootApp(d)
    await searchFor('Auckland')

    click(option(board.id))
    await settle()

    expect(document.querySelector('.board-row .row-label .search-jump-highlight')?.textContent)
      .toBe('Auckland')
  })

  it.each([
    ['quartz-internal', '.card-original-title'],
    ['release-canary-132', '.card-meta'],
  ])('reveals quieter tracking metadata when searching for %s', async (query, selector) => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha', stream: 'release-canary-132', agent: 'copilot', kind: 'question',
      title: 'quartz-internal handoff', next_step: 'Choose a release date.',
      detail: 'The update is ready.',
    })
    await bootApp(d)
    await searchFor(query)
    click(option(target))
    await settle()
    const details = row(target)?.querySelector<HTMLDetailsElement>('.card-context')
    expect(row(target)?.querySelector('.nrow-title')?.textContent).toBe('Choose a release date.')
    expect(details?.open).toBe(true)
    expect(details?.querySelector(selector)?.textContent).toContain(query)
    expect([...details!.querySelectorAll(`${selector} .search-jump-highlight`)].map((mark) => mark.textContent))
      .toEqual(query.split('-'))
    expect(document.activeElement).toBe(details?.querySelector('summary'))
    await pollTick()
    expect(row(target)?.querySelector<HTMLDetailsElement>('.card-context')?.open).toBe(true)
    expect([...row(target)!.querySelectorAll(`${selector} .search-jump-highlight`)].map((mark) => mark.textContent))
      .toEqual(query.split('-'))
  })

  it.each([
    ['impact', 'zircon', '.card-impact'],
    ['next_after', 'basalt', '.card-after'],
  ])('opens Details for a hit in the %s, which sits inside it', async (field, query, selector) => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question',
      title: 'Gate 140', next_step: 'Confirm the window.',
      detail: 'The update is ready.',
      [field]: `A ${query} reason to read before choosing.`,
    })
    await bootApp(d)
    await searchFor(query)
    click(option(target))
    await settle()
    const details = row(target)?.querySelector<HTMLDetailsElement>('.card-context')
    expect(details?.open).toBe(true)
    expect(details?.querySelector(`${selector} .search-jump-highlight`)?.textContent).toBe(query)
    await pollTick()
    expect(row(target)?.querySelector<HTMLDetailsElement>('.card-context')?.open).toBe(true)
  })

  it('opens Details when a deep link names a hit in a row’s impact', async () => {
    const d = open()
    upsertBoard(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', title: 'Launch',
      rows: [{ label: 'Outreach', status: 'blocked', note: 'Ready.', impact: 'Outreach waits on the tracker.' }],
    })
    const board = listBoards(d)[0]!
    await bootApp(d)
    await searchFor('tracker')
    click(option(board.id))
    await settle()
    expect(document.querySelector<HTMLDetailsElement>('#boards .row-panel .card-context')?.open).toBe(true)
    await pollTick()
    expect(document.querySelector<HTMLDetailsElement>('#boards .row-panel .card-context')?.open).toBe(true)
  })

  it('reveals a promoted request and an exact duplicate explanation at their remaining source', async () => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question',
      title: 'Gate 132', next_step: 'Confirm the backup.',
      detail: 'An incomplete backup risks losing customer data.',
      impact: 'An incomplete backup risks losing customer data.',
    })
    await bootApp(d)
    await searchFor('backup')
    click(option(target))
    await settle()
    expect(row(target)?.querySelector('.search-jump-highlight')?.textContent).toBe('backup')
    expect(row(target)?.querySelector('.card-impact')).toBeNull()
    expect(row(target)?.querySelector('.card-tldr')?.textContent).toContain('risks losing customer data')
  })

  it('lands on a matching option consequence, shown in full with no Compare to open', async () => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question',
      title: 'Deployment gate', next_step: 'Choose a deployment path.',
      options: [
        { label: 'Canary', detail: 'Avoid downtime by checking a small group first.' },
        { label: 'Full rollout', detail: 'Update every customer at once.' },
      ],
    })
    await bootApp(d)
    click(row(target))
    await settle()
    expect(row(target)?.querySelector('.options.comparing')).toBeNull()
    expect(row(target)?.querySelector('.compare-toggle')).toBeNull()

    await searchFor('downtime')
    click(option(target))
    await settle()
    expect(row(target)?.querySelector('.options.comparing')).toBeNull()
    expect(row(target)?.querySelector('.options .opt-detail .search-jump-highlight')?.textContent)
      .toBe('downtime')
    await pollTick()
    expect(row(target)?.querySelector('.options .opt-detail .search-jump-highlight')?.textContent)
      .toBe('downtime')
  })

  it('ranks the strongest match first and highlights it instead of preserving queue order', async () => {
    const d = open()
    const strongest = insertItem(d, {
      project: 'zeta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Search results index',
    })
    advanceClock()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Search validation',
      detail: 'Results index coverage is pending.',
    })
    await bootApp(d)

    await searchFor('search results')

    const options = [...results().querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options[0]?.dataset['searchTarget']).toBe(strongest)
    expect(options[0]?.getAttribute('aria-selected')).toBe('true')
    expect(input().getAttribute('aria-activedescendant')).toBe(options[0]?.id)
  })

  it('highlights visible title matches and explains hidden-field matches without parsing authored HTML', async () => {
    const d = open()
    const titleTarget = insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Covered policy <img src=x onerror=alert(1)>',
    })
    advanceClock()
    const detailTarget = insertItem(d, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Policy explanation',
      detail: 'This service is covered by the approved controls.',
    })
    await bootApp(d)

    await searchFor('covered')

    expect(option(titleTarget)?.querySelector('.search-result-main mark')?.textContent).toBe('Covered')
    expect(option(titleTarget)?.querySelector('img')).toBeNull()
    expect(option(detailTarget)?.querySelector('.search-result-match-source')?.textContent).toBe('Details')
    expect(option(detailTarget)?.querySelector('.search-result-match mark')?.textContent).toBe('covered')
  })

  it('groups open work, plans, notes, finished work and archived plans by kind (release 4)', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Covered open item',
    })
    advanceClock()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'note',
      title: 'Covered note',
    })
    advanceClock()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'done',
      title: 'Covered history',
    })
    upsertBoard(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      title: 'Covered active plan',
      rows: [],
    })
    upsertBoard(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      title: 'Covered archived plan',
      rows: [],
    })
    const archived = getBoard(d, 'alpha', 'Covered archived plan')!
    expect(archiveBoard(d, archived.id, archived.revision)).toBe(true)
    await bootApp(d)

    await searchFor('covered')

    // the ask in front lends its title to its actions' sub-line ("Action · Covered open item"), so they are found too
    expect([...results().querySelectorAll<HTMLElement>('[role="group"]')].map((group) => group.dataset['launcherKind']).sort())
      .toEqual(['Action', 'Archived plan', 'Ask', 'Finished', 'Note', 'Plan'])
  })

  it('closes on a press outside the launcher, and ⌘K opens it again empty (release 4)', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Choose the launch window',
    })
    await bootApp(d)
    await searchFor('launch')
    const field = input()

    // a press on the backdrop, outside the dialog's box
    const dialog = document.getElementById('launcher')!
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }))
    expect(launcherOpen()).toBe(false)
    expect(document.activeElement).not.toBe(field)

    expect(input().value).toBe('')
    expect(launcherOpen()).toBe(true)
  })

  it('cancels a pending query when a press outside closes it, so the debounce cannot reopen the list', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Choose the launch window',
    })
    await bootApp(d)

    const field = input()
    type(field, 'launch')
    // a press on the backdrop, outside the dialog's box
    const dialog = document.getElementById('launcher')!
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }))
    await vi.advanceTimersByTimeAsync(200)

    expect(launcherOpen()).toBe(false)
    expect(document.getElementById('searchResults')).toBeNull()
    expect(document.activeElement).not.toBe(field)
  })

  it('keeps stale results mounted but inert while a changed query is debouncing', async () => {
    const d = open()
    const stale = insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Alpha launch',
    })
    advanceClock()
    const fresh = insertItem(d, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Beta deployment',
    })
    await bootApp(d)
    await searchFor('alpha')
    input().focus()
    const listbox = results()
    const staleOption = option(stale)

    type(input(), 'beta')
    expect(results()).toBe(listbox)
    expect(results().hidden).toBe(false)
    expect(results().getAttribute('aria-busy')).toBe('true')
    expect(results().hasAttribute('inert')).toBe(true)
    input().dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))
    // an inert list takes no press (a person's click cannot reach it; the event is sent by hand)
    staleOption?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    // a result opens its ask through focusItem, which writes the hash; on a wide window the ask
    // may already be in front by itself (UX slice 2), so the hash is what says nothing navigated
    expect(location.hash, 'an inert result navigates nowhere').toBe('')

    await vi.advanceTimersByTimeAsync(200)
    expect(results()).toBe(listbox)
    expect(results().hasAttribute('aria-busy')).toBe(false)
    expect(option(fresh)).toBeTruthy()
  })

  it('updates the highlight when the best results stay in the same order', async () => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Alpha beta launch',
    })
    await bootApp(d)
    await searchFor('alpha')
    const before = option(target)
    expect(before?.querySelector('mark')?.textContent).toBe('Alpha')

    type(input(), 'beta')
    await vi.advanceTimersByTimeAsync(200)

    // release 4: a changed query draws its options again; the same target leads with the new marks
    expect(results().querySelector('[role="option"]')).toBe(option(target))
    expect(option(target)?.querySelector('mark')?.textContent).toBe('beta')
  })

  it('restores activation and the active descendant after a rapid query revert', async () => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Alpha launch',
    })
    await bootApp(d)
    await searchFor('alpha')
    const chosenEntry = () => document.getElementById(input().getAttribute('aria-activedescendant') ?? '')?.dataset['entry']
    const before = chosenEntry()
    expect(before).toBeTruthy()

    type(input(), 'alphax')
    type(input(), 'alpha')
    // release 4: a revert waits out the launcher's debounce like any edit
    await vi.advanceTimersByTimeAsync(200)

    expect(results().hasAttribute('aria-busy')).toBe(false)
    expect(chosenEntry()).toBe(before)
    click(option(target))
    await settle()
    expect(row(target)?.dataset['open']).toBe('1')
  })

  it('lets a first query commit when a poll repaint lands inside its debounce window', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Choose the launch window',
    })
    await bootApp(d)

    await vi.advanceTimersByTimeAsync(2900)
    input().focus()
    type(input(), 'launch')
    await vi.advanceTimersByTimeAsync(100)
    await vi.advanceTimersByTimeAsync(30)

    expect(input().value).toBe('launch')
    expect(results().hidden).toBe(false)
    expect(input().getAttribute('aria-expanded')).toBe('true')
  })

  it('opens a query entered before the initial workspace payload arrives', async () => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Early search target',
    })
    const bridge = await bootApp(d, { holdFetch: true })

    type(input(), 'early')
    await vi.advanceTimersByTimeAsync(200)
    // nothing to read yet: the list waits, busy
    expect(results().getAttribute('aria-busy')).toBe('true')

    bridge.releaseFetch()
    await settle()

    expect(option(target)).toBeTruthy()
    expect(launcherOpen()).toBe(true)
  })

  it('preserves the active result and result DOM across polls', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch alpha',
    })
    await bootApp(d)
    await searchFor('launch')
    const activeId = input().getAttribute('aria-activedescendant')!
    const active = document.getElementById(activeId)!
    const activeTarget = active.dataset['searchTarget']

    await pollTick()
    expect(document.getElementById(activeId)).toBe(active)

    advanceClock()
    insertItem(d, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch beta',
    })
    await pollTick()
    const refreshed = document.getElementById(input().getAttribute('aria-activedescendant')!)
    expect(refreshed?.dataset['searchTarget']).toBe(activeTarget)
  })

  it('indexes plan rows, provides a useful empty state, and navigates a plan result to Plans', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Unrelated inbox item',
    })
    advanceClock()
    upsertBoard(d, {
      project: 'beta',
      stream: 'release',
      agent: 'claude',
      title: 'Release readiness',
      rows: [{
        label: 'Deploy canary',
        status: 'tracked',
        note: 'The canary is ready for the first region.',
      }],
    })
    const boardId = listBoards(d)[0]!.id
    await bootApp(d)

    await searchFor('nothing matches this')
    expect(launcherOpen()).toBe(true)
    expect(results().querySelector('.launcher-empty')?.textContent)
      .toContain('Nothing is called “nothing matches this”')

    await searchFor('canary')
    expect(option(boardId)?.textContent).toContain('Release readiness')
    expect(option(boardId)?.textContent).toContain('Deploy canary')
    expect(option(boardId)?.textContent).toContain('Plan')

    click(option(boardId))
    await settle()

    expect(document.querySelector('[data-tab="boards"]')?.getAttribute('aria-selected')).toBe('true')
    expect(launcherOpen()).toBe(false)
  })

  it('uses Arrow keys and Enter to activate an indexed result while focus stays in the combobox', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch alpha',
    })
    advanceClock()
    insertItem(d, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch beta',
    })
    await bootApp(d)

    await searchFor('launch')
    input().focus()
    input().dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    }))

    const activeId = input().getAttribute('aria-activedescendant')
    expect(activeId).toBeTruthy()
    expect(document.getElementById(activeId!)?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(input())
    const activatedTarget = document.getElementById(activeId!)?.dataset['searchTarget']

    input().dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))
    await settle()

    expect(activatedTarget).toBeTruthy()
    expect(row(activatedTarget!)?.dataset['open']).toBe('1')
    expect(launcherOpen()).toBe(false)
  })

  it('resets the highlight to the best result when the query changes', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch alpha',
    })
    advanceClock()
    insertItem(d, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch beta',
    })
    await bootApp(d)
    await searchFor('launch')
    input().focus()
    const bestTarget = results().querySelector<HTMLElement>('[role="option"]')?.dataset['searchTarget']!
    input().dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    }))
    const selectedId = input().getAttribute('aria-activedescendant')!
    const selectedTarget = document.getElementById(selectedId)?.dataset['searchTarget']!
    expect(selectedTarget).not.toBe(bestTarget)

    await searchFor('launc')
    const active = document.getElementById(input().getAttribute('aria-activedescendant')!)
    expect(active).toBe(results().querySelector('[role="option"]'))
    expect(active?.dataset['searchTarget']).toBe(bestTarget)
    input().dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))
    await settle()

    expect(row(bestTarget)?.dataset['open']).toBe('1')
  })

  it('keeps visual and Enter selection aligned after a trim-equivalent query edit', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch alpha',
    })
    advanceClock()
    insertItem(d, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Launch beta',
    })
    await bootApp(d)
    await searchFor('launch')
    input().focus()
    input().dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    }))
    await searchFor('launch ')
    // release 4: a changed query, a trailing space included, chooses the best row again; Enter opens the row shown
    const selectedTarget = document.getElementById(input().getAttribute('aria-activedescendant')!)?.dataset['searchTarget']!
    expect(selectedTarget).toBe(results().querySelector<HTMLElement>('[role="option"]')?.dataset['searchTarget'])
    input().dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))
    await settle()

    expect(row(selectedTarget)?.dataset['open']).toBe('1')
  })

  it('refreshes query-specific empty text when consecutive queries have no results', async () => {
    const d = open()
    insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Choose the launch window',
    })
    await bootApp(d)

    await searchFor('first missing query')
    await searchFor('second missing query')

    expect(results().querySelector('.launcher-empty')?.textContent)
      .toContain('Nothing is called “second missing query”')
  })

  it('leaves IME composition keys to the text input without navigating or clearing', async () => {
    const d = open()
    const target = insertItem(d, {
      project: 'alpha',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'Choose the launch window',
    })
    await bootApp(d)
    await searchFor('launch')
    input().focus()

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    })
    input().dispatchEvent(enter)
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    })
    input().dispatchEvent(escape)
    await settle()

    expect(enter.defaultPrevented).toBe(false)
    expect(escape.defaultPrevented).toBe(false)
    expect(input().value).toBe('launch')
    expect(launcherOpen()).toBe(true)
    expect(location.hash, 'composition keys navigate nowhere').toBe('')
  })

  it('keeps rapid queries, newer data and Escape authoritative with multiword plan search', async () => {
    const d = open()
    const history = insertItem(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', kind: 'done',
      title: 'Release completed work 900',
    })
    const latest = insertItem(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', kind: 'question',
      title: 'Latest decision',
    })
    upsertBoard(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', title: 'Release plan',
      rows: Array.from({ length: 3 }, (_, index) => ({
        label: `Step ${index}`, status: 'tracked',
        context: 'The release plan is ready. The completed work is verified. '.repeat(5),
      })),
    })
    await bootApp(d)
    await searchFor('release completed work 900')
    expect(option(history)).not.toBeNull()
    const field = input()
    const oldOption = option(history)
    type(field, 'release plan')
    type(field, 'latest')
    expect(results().hasAttribute('inert')).toBe(true)
    oldOption?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(document.getElementById('find')?.hidden).toBe(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(option(latest)).not.toBeNull()
    expect(option(history)).toBeNull()

    advanceClock()
    const arrival = insertItem(d, {
      project: 'beta', stream: 'main', agent: 'copilot', kind: 'question',
      title: 'Latest arrival',
    })
    await pollTick()
    expect(option(arrival)).not.toBeNull()
    expect(document.activeElement).toBe(field)
    type(field, 'release completed work 900')
    field.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    }))
    await vi.advanceTimersByTimeAsync(200)
    await pollTick()
    expect(launcherOpen()).toBe(false)
    expect(document.activeElement).not.toBe(field)
  })

  it('opens the distant multiword Background match with safe highlights on its exact row', async () => {
    const d = open()
    const context = `${'Earlier release background. '.repeat(800)}Auckland rotation <img src=x onerror=alert(1)>`
    upsertBoard(d, {
      project: 'alpha', stream: 'main', agent: 'copilot', title: 'Regional release',
      rows: [
        { label: 'Build', status: 'tracked', context: 'Unrelated release background.' },
        { label: 'Canary gate', status: 'tracked', context },
      ],
    })
    const board = getBoard(d, 'alpha', 'Regional release')!
    const target = board.rows[1]!
    await bootApp(d)
    await searchFor('auckland rotation')
    const result = option(board.id)!
    expect([...result.querySelectorAll('.search-result-match mark')].map((mark) => mark.textContent))
      .toEqual(['Auckland', 'rotation'])
    expect(result.querySelector('img')).toBeNull()
    click(result)
    await settle()
    const background = () => document.querySelector<HTMLDetailsElement>(
      `.row-panel-row[data-row-id="${target.id}"] .card-context`,
    )
    expect(background()?.open).toBe(true)
    expect([...background()!.querySelectorAll('.search-jump-highlight')].map((mark) => mark.textContent))
      .toEqual(['Auckland', 'rotation'])
    expect(background()?.querySelector('img')).toBeNull()
    expect(document.activeElement).toBe(background()?.querySelector('summary'))
    await pollTick()
    expect(background()?.open).toBe(true)
    expect([...background()!.querySelectorAll('.search-jump-highlight')].map((mark) => mark.textContent))
      .toEqual(['Auckland', 'rotation'])
  })
})
