// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProject, closedProjects, insertItem, reopenProject } from '../../src/store.js'
import {
  advanceClock, bootApp, changedPollTick, click, expectConsoleError, freshDb, pollTick, rowTitles, rows, searchFor,
  setViewport, settle, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

function open(): Database.Database {
  db = freshDb()
  return db
}

function question(d: Database.Database, project: string): void {
  insertItem(d, {
    project,
    stream: 'main',
    agent: 'copilot',
    kind: 'question',
    title: `${project} question`,
  })
}

const projectTab = (project: string): HTMLButtonElement | null =>
  document.querySelector(`#rail .rail-tab[data-project="${project}"]`)

const archiveAction = (project: string): HTMLButtonElement | null =>
  projectTab(project)?.parentElement?.querySelector('.rail-close') ?? null

const archivedTrigger = (): HTMLButtonElement | null =>
  document.getElementById('closedProjectsTrigger') as HTMLButtonElement | null

// Release 4: the Archived trigger opens the launcher's Archived projects group; there is no popover.
const archivedPopover = (): HTMLElement | null =>
  document.getElementById('launcher')

/** An archived project's row in the launcher's Archived projects group (Enter or a click peeks). */
const archivedRow = (project: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`#launcher [role="option"][data-entry="archived:${CSS.escape(project)}"]`)

/** An archived project's Reopen on its launcher row, the launcher opened by the trigger first when it is shut. */
const archivedReopen = (project: string): HTMLElement | null => {
  if (!archivedPopover()) click(archivedTrigger())
  return archivedRow(project)?.querySelector<HTMLElement>('.search-result-reopen') ?? null
}

/** Escape typed in the launcher's field, where focus is while it is open. */
const escapeLauncher = (): void => {
  document.getElementById('launcherInput')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

const chip = (): HTMLElement => document.getElementById('projectChip')!

const markDisc = (project: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`#rail .rail-tab[data-project="${project}"] .project-disc`)

// fifteen projects, seeded in this order; cellar and cottage share a first letter
const FIFTEEN = ['garden', 'kitchen', 'orchard', 'cellar', 'porch', 'workshop', 'cottage', 'barn', 'dairy', 'field', 'hall', 'larder', 'meadow', 'shed', 'terrace']

function seedFifteen(d: Database.Database): void {
  for (const project of FIFTEEN) {
    question(d, project)
    advanceClock()
  }
}

function pointer(el: Element, type: 'pointerdown' | 'pointerup'): void {
  el.dispatchEvent(new window.PointerEvent(type, { bubbles: true }))
}

function holdNextRequest(method: 'GET' | 'POST'): () => void {
  const fetchNow = globalThis.fetch
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  globalThis.fetch = async (input, init) => {
    if ((init?.method ?? 'GET') === method) {
      await gate
      globalThis.fetch = fetchNow
    }
    return await fetchNow(input, init)
  }
  return release
}

function failNextRequest(method: 'GET' | 'POST'): void {
  const fetchNow = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    if ((init?.method ?? 'GET') === method) {
      globalThis.fetch = fetchNow
      return new Response('not json', { status: 500 })
    }
    return await fetchNow(input, init)
  }
}

function failNextUrl(url: string): void {
  const fetchNow = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    if (String(input) === url) {
      globalThis.fetch = fetchNow
      return new Response('boom', { status: 500 })
    }
    return await fetchNow(input, init)
  }
}

function holdUrlFailure(url: string): { started: Promise<void>; release(): void } {
  const fetchNow = globalThis.fetch
  let release!: () => void
  let started!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const startedPromise = new Promise<void>((resolve) => { started = resolve })
  globalThis.fetch = async (input, init) => {
    if (String(input) !== url) return await fetchNow(input, init)
    globalThis.fetch = fetchNow
    started()
    await gate
    throw new Error('stale load failure')
  }
  return { started: startedPromise, release }
}

function holdClosedProjectsSnapshot(): { started: Promise<void>; release(): void } {
  const fetchNow = globalThis.fetch
  let release!: () => void
  let started!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const startedPromise = new Promise<void>((resolve) => { started = resolve })
  globalThis.fetch = async (input, init) => {
    if ((init?.method ?? 'GET') !== 'GET' || String(input) !== '/api/projects/closed') {
      return await fetchNow(input, init)
    }
    globalThis.fetch = fetchNow
    const snapshot = await fetchNow(input, init)
    started()
    await gate
    return snapshot
  }
  return { started: startedPromise, release }
}

function holdArchivePosts(): { release(index: number): void } {
  const fetchNow = globalThis.fetch
  const releases: Array<() => void> = []
  globalThis.fetch = async (input, init) => {
    if (init?.method !== 'POST' || String(input) !== '/api/projects/close') {
      return await fetchNow(input, init)
    }

    const index = releases.length
    await new Promise<void>((resolve) => { releases.push(resolve) })
    if (index === 0) return new Response('boom', { status: 500 })
    return await fetchNow(input, init)
  }
  return {
    release(index) {
      const release = releases[index]
      if (!release) throw new Error(`archive POST ${index} is not pending`)
      release()
    },
  }
}

function holdProjectPosts(): { count(): number; release(index: number, status?: number): void } {
  const fetchNow = globalThis.fetch
  const pending: Array<{ release(): void; status: number }> = []
  globalThis.fetch = async (input, init) => {
    if (init?.method !== 'POST' || !String(input).startsWith('/api/projects/')) {
      return await fetchNow(input, init)
    }
    const request = { release() {}, status: 200 }
    await new Promise<void>((resolve) => {
      request.release = resolve
      pending.push(request)
    })
    if (request.status !== 200) return new Response('boom', { status: request.status })
    return await fetchNow(input, init)
  }
  return {
    count: () => pending.length,
    release(index, status = 200) {
      const request = pending[index]
      if (!request) throw new Error(`project POST ${index} is not pending`)
      request.status = status
      request.release()
    },
  }
}


it('keeps archived projects closed while the workspace search index changes', async () => {
  const d = open()
  question(d, 'alpha')
  advanceClock()
  insertItem(d, {
    project: 'beta',
    stream: 'main',
    agent: 'copilot',
    kind: 'question',
    title: 'first second archived match',
  })
  closeProject(d, 'beta')
  await bootApp(d)

  await searchFor('first')
  expect(document.querySelector('#searchResults [data-search-target]')?.textContent).toContain('first second archived match')
  expect(closedProjects(d)).toEqual(['beta'])

  await searchFor('absent')
  expect(document.querySelector('#searchResults .launcher-empty')?.textContent).toContain('Nothing is called')
  expect(closedProjects(d)).toEqual(['beta'])
})

it('keeps an Escape dismissal coherent through polling, and a peek closes the launcher (release 4)', async () => {
  const d = open()
  question(d, 'alpha')
  advanceClock()
  question(d, 'beta')
  closeProject(d, 'beta')
  await bootApp(d)

  click(archivedTrigger())
  expect(archivedPopover()).toBeTruthy()
  escapeLauncher()
  expect(archivedPopover()).toBeNull()
  await pollTick()
  expect(archivedPopover()).toBeNull()

  click(archivedTrigger())
  click(archivedRow('beta'))
  await settle()
  expect(archivedPopover()).toBeNull()
  expect(chip().querySelector('.project-chip-name')?.textContent).toBe('beta')
  await pollTick()
  expect(archivedPopover()).toBeNull()
})

// The rail and its Archived trigger are the same frame at every width (F6, R14), so these run wide and at 1000.
describe.each([1000, 1440])('archived projects at %ipx', (width) => {
  it('archives through an x-only project action and reopens from the launcher\'s Archived group', async () => {
    const d = open()
    question(d, 'alpha-project')
    advanceClock()
    question(d, 'beta-project')
    setViewport(width)
    await bootApp(d)

    const archive = archiveAction('beta-project')!
    expect(archive.querySelector('.rail-action-glyph')?.textContent).toBe('×')
    expect(archive.querySelector('.rail-action-label')?.textContent).toBe('Archive')
    expect(archive.tabIndex).toBe(-1)
    expect(archive.getAttribute('aria-label')).toBe('Archive project beta-project')

    click(archive)
    await settle()

    expect(closedProjects(d)).toEqual(['beta-project'])
    expect(archivedTrigger()?.getAttribute('aria-label')).toBe('Archived (1), 1 item muted')
    // archiving opens nothing (R18): the person opens the group
    expect(archivedPopover()).toBeNull()
    click(archivedTrigger())
    expect(archivedPopover()).toBeTruthy()
    const row = archivedRow('beta-project')!
    expect(row.querySelector('.search-result-main')?.textContent).toBe('beta project')
    expect(row.querySelector('.project-disc')?.textContent).toBe('b')
    expect(row.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter')

    const reopen = archivedReopen('beta-project')!
    expect(reopen.textContent).toBe('Reopen')
    click(reopen)
    await settle()

    expect(closedProjects(d)).toEqual([])
    expect(archivedPopover()).toBeNull()
    expect(projectTab('beta-project')).toBeTruthy()
    expect(archivedTrigger()).toBeNull()
    expect(document.activeElement).toBe(projectTab('beta-project'))
    expect(projectTab('beta-project')?.tabIndex).toBe(0)
  })

  it('restores trigger focus on Escape', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)

    archivedTrigger()!.focus()
    click(archivedTrigger())
    expect(archivedPopover()).toBeTruthy()
    expect(document.activeElement).toBe(document.getElementById('launcherInput'))

    escapeLauncher()
    expect(archivedPopover()).toBeNull()
    expect(document.activeElement).toBe(archivedTrigger())
  })

  it('a press on a mark\'s × is not detached before its click lands', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)

    const alphaArchive = archiveAction('alpha')!
    pointer(alphaArchive, 'pointerdown')
    await pollTick()
    expect(document.contains(alphaArchive)).toBe(true)
    expect(archiveAction('alpha')).toBe(alphaArchive)

    pointer(alphaArchive, 'pointerup')
    click(alphaArchive)
    await settle()
    expect(closedProjects(d).sort()).toEqual(['alpha', 'beta'])
  })

  it('keeps logical focus when opening and when fresh data rebuilds focused project actions', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)

    const trigger = archivedTrigger()!
    trigger.focus()
    click(trigger)
    expect(archivedTrigger()).toBe(trigger)
    const field = document.getElementById('launcherInput')
    expect(document.activeElement).toBe(field)

    // fresh data keeps focus in the open launcher's field
    advanceClock()
    question(d, 'gamma')
    await pollTick()
    expect(document.activeElement).toBe(field)
    escapeLauncher()
    expect(document.activeElement).toBe(archivedTrigger())

    const archive = archiveAction('alpha')!
    archive.focus()
    advanceClock()
    question(d, 'delta')
    await pollTick()

    const currentArchive = archiveAction('alpha')!
    expect(currentArchive).not.toBe(archive)
    expect(document.activeElement).toBe(currentArchive)
  })

  it('a project reopened by a poll leaves the open Archived group, and the launcher stays open', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)

    click(archivedTrigger())
    expect(archivedRow('beta')).toBeTruthy()
    reopenProject(d, 'beta')
    await pollTick()

    expect(archivedPopover()).toBeTruthy()
    expect(archivedRow('beta')).toBeNull()
    expect(document.activeElement).toBe(document.getElementById('launcherInput'))
    expect(projectTab('beta')).toBeTruthy()
  })

  it('Escape after the trigger left gives focus to #search', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)
    archivedTrigger()!.focus()
    click(archivedTrigger())
    reopenProject(d, 'beta')
    await pollTick()
    expect(archivedTrigger()).toBeNull()
    escapeLauncher()
    expect(archivedPopover()).toBeNull()
    expect(document.activeElement).toBe(document.getElementById('search'))
  })

  it('promotes the sole poll-reopened project tab when focus was on the archived trigger', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)

    archivedTrigger()?.focus()
    reopenProject(d, 'beta')
    await pollTick()

    const beta = projectTab('beta')!
    expect(archivedTrigger()).toBeNull()
    expect(document.activeElement).toBe(beta)
    expect(beta.tabIndex).toBe(0)
    expect([...document.querySelectorAll<HTMLButtonElement>('#rail .rail-tab')]
      .filter((tab) => tab.tabIndex === 0)).toEqual([beta])
  })

  it('makes a restored project tab the sole roving tab stop after a poll rebuild', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    setViewport(width)
    await bootApp(d)

    const beta = projectTab('beta')!
    beta.focus()
    advanceClock()
    question(d, 'gamma')
    await pollTick()

    const restored = projectTab('beta')!
    const tabbable = [...document.querySelectorAll<HTMLButtonElement>('#rail .rail-tab')]
      .filter((tab) => tab.tabIndex === 0)
    expect(document.activeElement).toBe(restored)
    expect(restored.tabIndex).toBe(0)
    expect(tabbable).toEqual([restored])
  })

  it('keeps archived project selection as a separate non-mutating peek beside Reopen', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)

    click(archivedTrigger())
    expect(archivedRow('beta')).toBeTruthy()
    expect(archivedReopen('beta')).toBeTruthy()

    // Enter on the chosen row peeks
    document.getElementById('launcherInput')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()

    expect(closedProjects(d)).toEqual(['beta'])
    expect(rowTitles()).toEqual(['beta question'])
    expect(archivedPopover()).toBeNull()
    expect(chip().querySelector('.project-chip-name')?.textContent).toBe('beta')
    expect(document.querySelector('.closed-banner')).not.toBeNull()
  })

  it('indexes archived-only search matches without opening either project menu', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    insertItem(d, {
      project: 'beta',
      stream: 'main',
      agent: 'copilot',
      kind: 'question',
      title: 'unique archived needle',
    })
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)

    await searchFor('needle')
    expect(document.querySelector('#searchResults [data-search-target]')?.textContent).toContain('unique archived needle')
    expect(closedProjects(d)).toEqual(['beta'])
    escapeLauncher()

    click(archivedTrigger())
    const beta = archivedRow('beta')
    expect(beta).toBeTruthy()
    expect(beta?.querySelector('mark')).toBeNull()
  })

  it('keeps a large archived set in one labelled group with explicit reopen actions', async () => {
    const d = open()
    for (let i = 1; i <= 16; i += 1) {
      const project = `archived-project-${String(i).padStart(2, '0')}`
      question(d, project)
      closeProject(d, project)
      advanceClock()
    }
    setViewport(width)
    await bootApp(d)

    expect(archivedTrigger()?.getAttribute('aria-label')).toBe('Archived (16), 16 items muted')
    click(archivedTrigger())

    // opened by its trigger, the group is uncapped (C9)
    const group = document.querySelector<HTMLElement>('#launcher [role="group"][data-launcher-kind="Archived project"]')!
    expect(group.querySelector('.search-result-group-label')?.textContent).toBe('Archived projects (16)')
    expect(group.querySelectorAll('[role="option"]')).toHaveLength(16)
    expect(group.querySelectorAll('.search-result-reopen')).toHaveLength(16)
  })

  it('over Settings, the launcher takes the first Escape and Settings the next', async () => {
    const d = open()
    question(d, 'alpha')
    closeProject(d, 'alpha')
    setViewport(width)
    await bootApp(d)

    click(document.getElementById('gear'))
    expect(document.body.classList.contains('settings-open')).toBe(true)
    click(archivedTrigger())
    expect(archivedPopover()).toBeTruthy()

    escapeLauncher()
    expect(archivedPopover()).toBeNull()
    expect(document.body.classList.contains('settings-open')).toBe(true)
    ;(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(document.body.classList.contains('settings-open')).toBe(false)
  })

  it('15 marks scroll inside #rail and the foot stays', async () => {
    const d = open()
    seedFifteen(d)
    setViewport(width)
    await bootApp(d)
    expect(document.querySelectorAll('#rail .rail-tab')).toHaveLength(15)
    const rail = document.getElementById('rail')!
    for (const id of ['keyboardHelp', 'gear']) {
      const el = document.getElementById(id)!
      expect(rail.contains(el), id).toBe(false)
      expect(rail.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING, id).toBeTruthy()
    }
  })

  it('writes #rail scrollTop back across a changed poll', async () => {
    const d = open()
    seedFifteen(d)
    setViewport(width)
    await bootApp(d)
    const rail = document.getElementById('rail')!
    const writes: number[] = []
    // jsdom keeps a set scrollTop, so reading it back proves nothing: record the writes instead
    Object.defineProperty(rail, 'scrollTop', { configurable: true, get: () => 120, set: (value: number) => { writes.push(value) } })
    writes.length = 0
    advanceClock()
    question(d, 'garden')
    await changedPollTick(d)
    expect(writes).toContain(120)
  })

  it('asks for every rail item\'s F code at its bottom left, in the rail\'s gutter, and for no other control\'s (Y6 for the rail)', async () => {
    const d = open()
    seedFifteen(d)
    question(d, 'beta')
    closeProject(d, 'beta')
    setViewport(width)
    await bootApp(d)
    const marks = [...document.querySelectorAll('#rail .rail-tab')]
    expect(marks).toHaveLength(15)
    // the places (Agent cards among them, hidden while the mesh is off), each mark, Archived, Keys and Settings
    const items = [...document.querySelectorAll('#tabs .tab'), ...marks, archivedTrigger(), document.getElementById('keyboardHelp'), document.getElementById('gear')]
    expect(items.filter((el) => !el)).toEqual([])
    for (const item of items) expect(item!.hasAttribute('data-key-hint-gutter'), item!.getAttribute('data-project') ?? item!.id ?? item!.getAttribute('data-tab')).toBe(true)
    expect([...document.querySelectorAll('[data-key-hint-gutter]')].filter((el) => !items.includes(el))).toEqual([])
    expect(document.querySelector('[data-key-hint-end]')).toBeNull()
  })

  it('hands focus back to a focused mark across a changed poll without scrolling the rail to it (R12)', async () => {
    const d = open()
    seedFifteen(d)
    setViewport(width)
    await bootApp(d)
    projectTab('garden')!.focus()
    expect(document.activeElement).toBe(projectTab('garden'))
    // jsdom lays nothing out, so a scroll is seen only in the calls that would make one
    const scrolled: Element[] = []
    const focused: Array<{ el: Element; options: FocusOptions | undefined }> = []
    const realFocus = HTMLElement.prototype.focus
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this)
    })
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      focused.push({ el: this, options })
      realFocus.call(this, options)
    })
    try {
      advanceClock()
      question(d, 'kitchen')
      await changedPollTick(d)
      expect(scrolled.filter((el) => el.matches('#rail .rail-tab'))).toEqual([])
      const marks = focused.filter(({ el }) => el.matches('#rail .rail-tab'))
      expect(marks.length).toBeGreaterThan(0)
      for (const { options } of marks) expect(options).toEqual({ preventScroll: true })
      expect(document.activeElement).toBe(projectTab('garden'))
    } finally {
      scrollSpy.mockRestore()
      focusSpy.mockRestore()
    }
  })

  it('the chip clears the filter and focuses the mark', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'kitchen')
    setViewport(width)
    await bootApp(d)
    click(projectTab('garden'))
    await settle()
    expect(chip().hidden).toBe(false)
    expect(chip().querySelector('.project-chip-name')?.textContent).toBe('garden')
    click(chip().querySelector('.project-chip-clear'))
    await settle()
    expect(chip().hidden).toBe(true)
    expect(projectTab('garden')?.getAttribute('aria-selected')).toBe('false')
    expect(document.activeElement).toBe(projectTab('garden'))
  })

  it('the chip clears an archived project\'s filter and focuses the Archived trigger', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'cellar')
    closeProject(d, 'cellar')
    setViewport(width)
    await bootApp(d)
    click(archivedTrigger())
    click(archivedRow('cellar'))
    await settle()
    expect(chip().hidden).toBe(false)
    expect(chip().querySelector('.project-chip-name')?.textContent).toBe('cellar')
    click(chip().querySelector('.project-chip-clear'))
    await settle()
    expect(chip().hidden).toBe(true)
    // the project lives behind the Archived trigger, not on a mark
    expect(document.activeElement).toBe(archivedTrigger())
  })

  it('pressing the selected mark keeps the filter', async () => {
    const d = open()
    // twelve garden asks: the queue shows ten and a Show more, so a press that re-filtered would
    // put the list back to its first page
    for (let index = 0; index < 12; index += 1) {
      question(d, 'garden')
      advanceClock()
    }
    question(d, 'kitchen')
    setViewport(width)
    await bootApp(d)
    click(projectTab('garden'))
    await settle()
    expect(rows()).toHaveLength(10)
    click(document.querySelector<HTMLButtonElement>('#needsYouList .show-more'))
    await settle()
    expect(rows()).toHaveLength(12)
    click(projectTab('garden'))
    await settle()
    expect(projectTab('garden')?.getAttribute('aria-selected')).toBe('true')
    expect(chip().hidden).toBe(false)
    expect(new Set(rowTitles())).toEqual(new Set(['garden question']))
    expect(rows(), 'the press keeps the page the person had shown').toHaveLength(12)
  })

  it('pressing the selected mark leaves Settings and keeps the filter', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'kitchen')
    setViewport(width)
    await bootApp(d)
    click(projectTab('garden'))
    await settle()
    click(document.getElementById('gear'))
    expect(document.body.classList.contains('settings-open')).toBe(true)
    click(projectTab('garden'))
    await settle()
    expect(document.body.classList.contains('settings-open')).toBe(false)
    expect(document.getElementById('setup')!.hidden).toBe(true)
    expect(projectTab('garden')?.getAttribute('aria-selected')).toBe('true')
    expect(chip().hidden).toBe(false)
    expect(rowTitles()).toEqual(['garden question'])
  })

  it('names the Archived trigger and its tip', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'cellar')
    advanceClock()
    question(d, 'cellar')
    closeProject(d, 'cellar')
    setViewport(width)
    await bootApp(d)
    const trigger = archivedTrigger()!
    expect(trigger.getAttribute('aria-label')).toBe('Archived (1), 2 items muted')
    expect(trigger.dataset.tip).toBe('Archived (1), 2 items muted')
    expect(trigger.hasAttribute('title')).toBe(false)
  })

  it('the trigger opens the group with focus in the field and the first row chosen; Escape returns to the trigger', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'cellar')
    advanceClock()
    question(d, 'kitchen')
    closeProject(d, 'cellar')
    closeProject(d, 'kitchen')
    setViewport(width)
    await bootApp(d)
    archivedTrigger()!.focus()
    click(archivedTrigger())
    expect(document.activeElement).toBe(document.getElementById('launcherInput'))
    const options = [...document.querySelectorAll<HTMLElement>('#launcher [role="option"]')]
    expect(options.map((o) => o.dataset.entry).sort()).toEqual(['archived:cellar', 'archived:kitchen'])
    expect(options[0]?.getAttribute('aria-selected')).toBe('true')
    escapeLauncher()
    expect(archivedPopover()).toBeNull()
    expect(document.activeElement).toBe(archivedTrigger())
  })

  it('the name tip leaves when the launcher opens and stays away after its Escape', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'cellar')
    closeProject(d, 'cellar')
    setViewport(width)
    await bootApp(d)
    const tip = document.getElementById('railTip')!
    archivedTrigger()!.focus()
    expect(tip.hidden).toBe(false)
    expect(tip.textContent).toBe('Archived (1), 1 item muted')
    click(archivedTrigger())
    expect(archivedPopover()).not.toBeNull()
    expect(tip.hidden).toBe(true)
    escapeLauncher()
    expect(archivedPopover()).toBeNull()
    expect(document.activeElement).toBe(archivedTrigger())
    // ruling 24: focus coming back to the trigger shows no tip
    expect(tip.hidden).toBe(true)
  })

  it('a backdrop press gives focus back as Escape does: no name tip, and a rebuilt trigger found again (WC-3)', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'cellar')
    closeProject(d, 'cellar')
    setViewport(width)
    await bootApp(d)
    const tip = document.getElementById('railTip')!
    archivedTrigger()!.focus()
    click(archivedTrigger())
    const dialog = document.getElementById('launcher')!
    dialog.getBoundingClientRect = () => ({ left: 100, top: 100, right: 780, bottom: 500, width: 680, height: 400, x: 100, y: 100, toJSON: () => ({}) })
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    expect(document.getElementById('launcher')).toBeNull()
    expect(document.activeElement).toBe(archivedTrigger())
    // ruling 24: focus coming back to the trigger shows no tip, whichever way the launcher closed
    expect(tip.hidden).toBe(true)

    // the trigger rebuilt by a poll while the launcher was open: the backdrop's close finds it again (B1 ruling 10)
    click(archivedTrigger())
    const before = archivedTrigger()!
    before.replaceWith(before.cloneNode(true))
    const again = document.getElementById('launcher')!
    again.getBoundingClientRect = dialog.getBoundingClientRect
    again.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    again.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    expect(document.activeElement).toBe(archivedTrigger())
    expect(tip.hidden).toBe(true)
  })

  it('a poll during a peek opens no launcher', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    const id = insertItem(d, { project: 'cellar', stream: 'main', agent: 'copilot', kind: 'note', title: 'Count the jars' })
    closeProject(d, 'cellar')
    setViewport(width)
    await bootApp(d)
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    // a landing on Find peeks the closed project (one hashchange, as a browser fires for one navigation)
    history.replaceState(null, '', `#item/${id}`)
    window.dispatchEvent(new window.HashChangeEvent('hashchange'))
    await settle()
    await vi.advanceTimersByTimeAsync(50)
    expect(chip().querySelector('.project-chip-name')?.textContent).toBe('cellar')
    expect(archivedPopover()).toBeNull()
    await changedPollTick(d)
    expect(archivedPopover()).toBeNull()
    expect(archivedTrigger()?.hasAttribute('aria-expanded')).toBe(false)
  })

  it('archiving opens no launcher and focuses the trigger', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'kitchen')
    setViewport(width)
    await bootApp(d)
    projectTab('garden')!.focus()
    projectTab('garden')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    await settle()
    expect(closedProjects(d)).toEqual(['garden'])
    expect(archivedPopover()).toBeNull()
    expect(archivedTrigger()?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(document.activeElement).toBe(archivedTrigger())
  })

  it('two marks with one first letter draw two characters each', async () => {
    const d = open()
    for (const project of ['cellar', 'cottage', 'garden']) {
      question(d, project)
      advanceClock()
    }
    setViewport(width)
    await bootApp(d)
    expect(markDisc('cellar')?.textContent).toBe('ce')
    expect(markDisc('cellar')?.dataset.chars).toBe('2')
    expect(markDisc('cottage')?.textContent).toBe('co')
    expect(markDisc('cottage')?.dataset.chars).toBe('2')
    expect(markDisc('garden')?.textContent).toBe('g')
    expect(markDisc('garden')?.hasAttribute('data-chars')).toBe(false)
    expect(projectTab('cellar')?.getAttribute('aria-label')).toBe('cellar')
    expect(projectTab('cottage')?.getAttribute('aria-label')).toBe('cottage')
    expect(projectTab('cellar')?.dataset.tip).not.toBe(projectTab('cottage')?.dataset.tip)
  })

  it('a mark goes back to one letter when its twin is archived', async () => {
    const d = open()
    for (const project of ['cellar', 'cottage', 'garden']) {
      question(d, project)
      advanceClock()
    }
    setViewport(width)
    await bootApp(d)
    projectTab('cottage')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    await settle()
    expect(closedProjects(d)).toEqual(['cottage'])
    expect(markDisc('cellar')?.textContent).toBe('c')
    expect(markDisc('cellar')?.hasAttribute('data-chars')).toBe(false)
  })

  it('the chip and the Archived rows keep one letter', async () => {
    const d = open()
    for (const project of ['cellar', 'cottage', 'garden']) {
      question(d, project)
      advanceClock()
    }
    setViewport(width)
    await bootApp(d)
    click(projectTab('cellar'))
    await settle()
    expect(markDisc('cellar')?.textContent).toBe('ce')
    expect(chip().querySelector('.project-disc')?.textContent).toBe('c')
    projectTab('cottage')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    await settle()
    click(archivedTrigger())
    expect(archivedRow('cottage')?.querySelector('.project-disc')?.textContent).toBe('c')
  })

  it('one letter of two code points is still one character', async () => {
    const d = open()
    question(d, 'İstasyon')
    setViewport(width)
    await bootApp(d)
    // its letter lower-cases to two code points: still release 1's one letter
    expect(markDisc('İstasyon')?.textContent).toBe('İ'.toLocaleLowerCase('en'))
    expect(markDisc('İstasyon')?.hasAttribute('data-chars')).toBe(false)
  })

  it('draws no marks before the version is read, then draws them', async () => {
    const d = open()
    question(d, 'garden')
    advanceClock()
    question(d, 'kitchen')
    setViewport(width)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    await bootApp(d, {
      interceptFetch: async (input, _init, next) => {
        if (String(input) === '/api/version') await gate
        return await next()
      },
    })
    expect(rows().length).toBeGreaterThan(0)
    expect(document.querySelectorAll('#rail .rail-tab')).toHaveLength(0)
    release()
    await settle()
    expect([...document.querySelectorAll<HTMLElement>('#rail .rail-tab')].map((tab) => tab.dataset.project)).toEqual(['garden', 'kitchen'])
  })
})

describe('async project mutation focus', () => {
  it('promotes the restored project tab when Archive fails', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    const bridge = await bootApp(d)
    bridge.failPostsWith(500)
    archiveAction('beta')?.focus()
    click(archiveAction('beta'))
    await settle()
    const beta = projectTab('beta')!
    expect(document.activeElement).toBe(beta)
    expect(beta.tabIndex).toBe(0)
  })

  it('does not let an older failed Archive steal focus from a newer Archive', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    advanceClock()
    question(d, 'gamma')
    await bootApp(d)

    const posts = holdArchivePosts()
    click(archiveAction('alpha'))
    await settle()
    click(archiveAction('beta'))
    await settle()

    posts.release(1)
    await settle()
    expect(document.activeElement).toBe(archivedTrigger())

    posts.release(0)
    await settle()

    expect(document.activeElement).toBe(archivedTrigger())
    expect(closedProjects(d)).toEqual(['beta'])
  })

  it('keeps a newer Archive intent painted while an older Reopen completes', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    await bootApp(d)

    const posts = holdProjectPosts()
    click(archivedTrigger())
    click(archivedReopen('beta'))
    await settle()
    click(archiveAction('beta'))
    await settle()
    expect(posts.count()).toBe(1)

    posts.release(0)
    await settle()
    expect(posts.count()).toBe(2)
    expect(projectTab('beta')).toBeNull()

    posts.release(1)
    await settle()
    expect(closedProjects(d)).toEqual(['beta'])
    expect(projectTab('beta')).toBeNull()
  })

  it('rolls back only the latest failed Reopen after an older Archive succeeds', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    const posts = holdProjectPosts()
    click(archiveAction('beta'))
    await settle()
    click(archivedTrigger())
    click(archivedReopen('beta'))
    await settle()
    expect(posts.count()).toBe(1)

    posts.release(0)
    await settle()
    expect(posts.count()).toBe(2)
    expect(projectTab('beta')).toBeTruthy()

    posts.release(1, 500)
    await settle()
    expect(closedProjects(d)).toEqual(['beta'])
    expect(projectTab('beta')).toBeNull()
  })

  it('keeps another pending Reopen painted through out-of-order success and failure', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    advanceClock()
    question(d, 'gamma')
    closeProject(d, 'beta')
    closeProject(d, 'gamma')
    await bootApp(d)

    const posts = holdProjectPosts()
    click(archivedTrigger())
    click(archivedReopen('beta'))
    await settle()
    click(archivedTrigger())
    click(archivedReopen('gamma'))
    await settle()

    posts.release(1)
    await settle()
    expect(projectTab('beta')).toBeTruthy()
    expect(projectTab('gamma')).toBeTruthy()

    posts.release(0, 500)
    await settle()
    expect(closedProjects(d)).toEqual(['beta'])
    expect(projectTab('beta')).toBeNull()
    expect(projectTab('gamma')).toBeTruthy()
  })

  it('recomputes from a derived authoritative reopen after successful Archive', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    const release = holdNextRequest('GET')
    click(archiveAction('beta'))
    await settle()
    advanceClock()
    question(d, 'beta')
    release()
    await settle()

    expect(closedProjects(d)).toEqual([])
    expect(projectTab('beta')).toBeTruthy()
  })

  it('keeps a confirmed Archive intent until a failed authoritative refresh recovers', async () => {
    expectConsoleError(/^Snapshot \/api\/items failed \(HTTP 500\)(?:\n|$)/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    failNextRequest('GET')
    click(archiveAction('beta'))
    await settle()
    expect(projectTab('beta')).toBeNull()

    advanceClock()
    question(d, 'beta')
    await pollTick()

    expect(closedProjects(d)).toEqual([])
    expect(projectTab('beta')).toBeTruthy()
  })

  it('does not retire a confirmed Archive from an older poll snapshot', async () => {
    expectConsoleError(/^Snapshot \/api\/items failed \(HTTP 500\)(?:\n|$)/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    const stale = holdClosedProjectsSnapshot()
    const oldPoll = pollTick()
    await stale.started
    failNextRequest('GET')
    click(archiveAction('beta'))
    await settle()
    expect(projectTab('beta')).toBeNull()

    stale.release()
    await oldPoll
    expect(projectTab('beta')).toBeNull()

    await pollTick()
    expect(closedProjects(d)).toEqual(['beta'])
    expect(projectTab('beta')).toBeNull()
  })

  it('does not install a failed closed-project response as authoritative', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    failNextUrl('/api/projects/closed')
    click(archiveAction('beta'))
    await settle()

    expect(closedProjects(d)).toEqual(['beta'])
    expect(projectTab('beta')).toBeNull()

    await pollTick()
    expect(projectTab('beta')).toBeNull()
  })

  it('does not block a later Reopen POST while Archive reconciliation waits', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    const posts = holdProjectPosts()
    failNextUrl('/api/projects/closed')
    click(archiveAction('beta'))
    await settle()
    posts.release(0)
    await settle()

    click(archivedTrigger())
    click(archivedReopen('beta'))
    await settle()
    expect(posts.count()).toBe(2)

    posts.release(1, 500)
    await settle()
    expect(projectTab('beta')).toBeNull()

    await pollTick()
    await settle()
    expect(closedProjects(d)).toEqual(['beta'])
    expect(projectTab('beta')).toBeNull()
  })

  // Slow links, step 1: one round at a time. A poll while a round is held starts no read; the held
  // round's failure reads as one, and the one follow-up queued behind it then reads and clears it.
  it('queues the next poll behind a held round, whose failure the follow-up then clears', async () => {
    expectConsoleError(/stale load failure/)
    const d = open()
    question(d, 'alpha')
    await bootApp(d)

    // every read after the held one, counted beneath the hold (which steps aside once it has its read)
    const reads: string[] = []
    const fetchNow = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      if ((init?.method ?? 'GET') === 'GET') reads.push(String(input))
      return await fetchNow(input, init)
    }
    const stale = holdUrlFailure('/api/items')
    const oldPoll = pollTick()
    await stale.started
    const during = reads.length
    await pollTick()
    await pollTick()
    expect(reads.length, 'no read starts while a round is running').toBe(during)
    expect(document.getElementById('status')?.textContent).toBe('')

    stale.release()
    await oldPoll
    await settle()
    // exactly one follow-up round, and it succeeded
    expect(reads.filter((url) => url === '/api/items')).toHaveLength(1)
    expect(document.getElementById('status')?.textContent).toBe('')
  })

  it('restores confirmed open state when queued Archive and Reopen both fail', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    const posts = holdProjectPosts()
    click(archiveAction('beta'))
    await settle()
    click(archivedTrigger())
    click(archivedReopen('beta'))
    await settle()

    posts.release(0, 500)
    await settle()
    posts.release(1, 500)
    await settle()

    expect(closedProjects(d)).toEqual([])
    expect(projectTab('beta')).toBeTruthy()
  })

  it('restores confirmed closed state when queued Reopen and Archive both fail', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    await bootApp(d)

    const posts = holdProjectPosts()
    click(archivedTrigger())
    click(archivedReopen('beta'))
    await settle()
    click(archiveAction('beta'))
    await settle()

    posts.release(0, 500)
    await settle()
    posts.release(1, 500)
    await settle()

    expect(closedProjects(d)).toEqual(['beta'])
    expect(projectTab('beta')).toBeNull()
  })

  it('does not steal deliberate Search focus when Archive finishes', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    await bootApp(d)

    const release = holdNextRequest('GET')
    click(archiveAction('beta'))
    await settle()
    const search = document.getElementById('search') as HTMLElement
    search.focus()

    release()
    await settle()

    expect(document.activeElement).toBe(search)
    expect(closedProjects(d)).toEqual(['beta'])
  })

  it('does not steal deliberate Search focus when Reopen finishes', async () => {
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    await bootApp(d)

    click(archivedTrigger())
    const release = holdNextRequest('GET')
    click(archivedReopen('beta'))
    await settle()
    const search = document.getElementById('search') as HTMLElement
    search.focus()

    release()
    await settle()

    expect(document.activeElement).toBe(search)
    expect(closedProjects(d)).toEqual([])
  })

  it('does not steal deliberate Search focus when Archive fails', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    const bridge = await bootApp(d)
    bridge.failPostsWith(500)

    const release = holdNextRequest('POST')
    click(archiveAction('beta'))
    await settle()
    const search = document.getElementById('search') as HTMLElement
    search.focus()

    release()
    await settle()

    expect(document.activeElement).toBe(search)
    expect(closedProjects(d)).toEqual([])
  })

  it('does not steal deliberate Search focus when Reopen fails', async () => {
    expectConsoleError(/HTTP 500/)
    const d = open()
    question(d, 'alpha')
    advanceClock()
    question(d, 'beta')
    closeProject(d, 'beta')
    const bridge = await bootApp(d)
    bridge.failPostsWith(500)

    click(archivedTrigger())
    const release = holdNextRequest('POST')
    click(archivedReopen('beta'))
    await settle()
    const search = document.getElementById('search') as HTMLElement
    search.focus()

    release()
    await settle()

    expect(document.activeElement).toBe(search)
    expect(closedProjects(d)).toEqual(['beta'])
  })
})

it('clears stale tablet archived state when the last archived project disappears', async () => {
  const d = open()
  question(d, 'alpha')
  advanceClock()
  question(d, 'beta')
  advanceClock()
  question(d, 'gamma')
  closeProject(d, 'beta')
  await bootApp(d)

  expect(archivedPopover()).toBeNull()
  click(archivedTrigger())
  expect(archivedPopover()).toBeTruthy()

  reopenProject(d, 'beta')
  await pollTick()
  expect(archivedTrigger()).toBeNull()
  expect(archivedRow('beta')).toBeNull()
  escapeLauncher()
  expect(archivedPopover()).toBeNull()
  // no stale listener holds the page's next Escape
  const escape = new window.KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  })
  let propagated = false
  document.addEventListener('keydown', () => { propagated = true }, { once: true })
  document.dispatchEvent(escape)
  expect(propagated).toBe(true)

  closeProject(d, 'gamma')
  await pollTick()
  expect(archivedTrigger()?.hasAttribute('aria-expanded')).toBe(false)
  expect(archivedPopover()).toBeNull()
})
