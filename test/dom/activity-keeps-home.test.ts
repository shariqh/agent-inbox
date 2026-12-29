// @vitest-environment jsdom
// test/dom/activity-keeps-home.test.ts
//
// Issue #747: a session's calls, its new doing text and the 30 s clock are the
// live bar's and the session cards', not the list of asks'. Home's list keeps
// its nodes through them (node identity is the observable: a rebuild replaces
// every row) and rebuilds only when something it shows changed. Its times
// still move.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import {
  endActivity, insertItem, recordActivityCall, replyItem, stopItemWatch, upsertActivity,
} from '../../src/store.js'
import {
  advanceClock, bootApp, click, freshDb, pollTick, row, rowTitles, setSystemDark, setViewport, settle, showInbox,
  useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const

function open(): Database.Database {
  setViewport('wide')
  db = freshDb()
  return db
}

async function openOnHome(d: Database.Database, id: string): Promise<HTMLElement> {
  await bootApp(d)
  await showInbox()
  click(row(id))
  await settle()
  await pollTick() // the frame the click asked for
  expect(row(id)!.querySelector('.nrow-card')).not.toBeNull()
  return row(id)!
}

const sessionDoing = (session: string) =>
  document.querySelector(`[data-session-card="session:${session}"] .sc-doing`)?.textContent ?? null
// release 5 (T7): the strip's figure and its word
const sessionsLine = () => [document.querySelector('#sessionsIndicator .si-k')?.textContent, document.querySelector('#sessionsIndicator .si-v')?.textContent].filter(Boolean).join(' ')
const asked = (id: string) => row(id)?.querySelector('.nrow-asked')?.textContent ?? ''
const chip = (id: string) => row(id)?.querySelector('.nrow-meta > .chip')?.lastChild?.textContent?.trim() ?? ''

describe('Home keeps its list through what only the live bar shows (#747)', () => {
  it('keeps an open ask through calls and a new doing text, while the session card moves', async () => {
    const d = open()
    upsertActivity(d, { ...AGENT, session: 'worker', doing: 'Building the frame' })
    recordActivityCall(d, 'worker')
    const id = insertItem(d, { ...AGENT, session: 'worker', kind: 'question', title: 'Keep me still' })
    const before = await openOnHome(d, id)
    const card = before.querySelector('.nrow-card')
    expect(sessionDoing('worker')).toBe('Building the frame')

    advanceClock()
    recordActivityCall(d, 'worker')
    await pollTick()
    expect(row(id), 'a call rebuilt the list').toBe(before)

    upsertActivity(d, { ...AGENT, session: 'worker', doing: 'Reviewing the frame' })
    await pollTick()
    expect(sessionDoing('worker')).toBe('Reviewing the frame')
    expect(row(id), 'a new doing text rebuilt the list').toBe(before)
    expect(row(id)!.querySelector('.nrow-card')).toBe(card)
  })

  it('keeps the list through the clock and ages its times in place', async () => {
    const d = open()
    upsertActivity(d, { ...AGENT, session: 'worker', doing: 'Long build' })
    recordActivityCall(d, 'worker')
    const id = insertItem(d, { ...AGENT, session: 'worker', kind: 'question', title: 'How long ago?' })
    const before = await openOnHome(d, id)
    expect(asked(id)).toBe('now')
    expect(chip(id)).toBe('Waiting moments')
    expect(sessionsLine()).toBe('1 working')
    // 75 s: two 30 s clock repaints and a minute boundary
    for (let tick = 0; tick < 25; tick++) {
      await pollTick()
      expect(row(id), `tick ${tick + 1} rebuilt the list`).toBe(before)
    }
    expect(asked(id)).toBe('1m')
    expect(chip(id)).toBe('Waiting 1m')
    expect(row(id)!.getAttribute('aria-label')).toContain('Waiting 1m')
  })

  it('rebuilds an open card when a time the card shows moves', async () => {
    const d = open()
    const id = insertItem(d, {
      ...AGENT, kind: 'question', title: 'Approve the release?',
      options: [{ label: 'Approve', recommended: true }, { label: 'Hold' }],
    })
    expect(stopItemWatch(d, id, null)).toBe(true)
    const before = await openOnHome(d, id)
    const note = () => row(id)?.querySelector('.wait-stop-note')?.textContent ?? ''
    expect(note()).toBe('Agent stopped waiting moments ago · message it after you answer')
    await pollTick()
    expect(row(id), 'nothing the card shows moved yet').toBe(before)
    for (let tick = 0; tick < 25 && note().includes('moments'); tick++) await pollTick()
    expect(note()).toBe('Agent stopped waiting 1m ago · message it after you answer')
  })
})

describe('Home still rebuilds for what it shows (#747)', () => {
  it('rebuilds for a new ask', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'First' })
    const before = await openOnHome(d, id)
    advanceClock()
    insertItem(d, { ...AGENT, kind: 'question', title: 'Second' })
    await pollTick()
    expect(rowTitles()).toContain('Second')
    expect(row(id)).not.toBe(before)
  })

  it('rebuilds for an answer given elsewhere', async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'Answer me' })
    const other = insertItem(d, { ...AGENT, kind: 'question', title: 'Answered elsewhere' })
    const before = await openOnHome(d, id)
    advanceClock()
    expect(replyItem(d, other, 'Done').ok).toBe(true)
    await pollTick()
    expect(row(other)?.classList.contains('answered')).toBe(true)
    expect(row(id)).not.toBe(before)
  })

  it('rebuilds when the asking session ends', async () => {
    const d = open()
    upsertActivity(d, { ...AGENT, session: 'worker', doing: 'Waiting on you' })
    recordActivityCall(d, 'worker')
    const id = insertItem(d, { ...AGENT, session: 'worker', kind: 'question', title: 'Still there?' })
    await openOnHome(d, id)
    expect(row(id)?.querySelector('.nrow-session')?.textContent).toBe('live · main')
    endActivity(d, 'worker')
    await pollTick()
    expect(row(id)?.querySelector('.nrow-session')?.textContent).toBe('session ended')
  })

  it("repaints the sidebar and keeps a row's slot when the OS switches theme with no input", async () => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'Colour me' })
    await bootApp(d)
    click(document.getElementById('gear'))
    click(document.querySelector('input[name="theme-preference"][value="system"]'))
    click(document.getElementById('gear'))
    await settle()
    await showInbox()
    await pollTick()
    await pollTick()
    const dot = () => { const d = row(id)?.querySelector<HTMLElement>('.pdot'); return d ? `${d.dataset.slot} ${d.textContent} ${d.style.background}` : undefined }
    const sig = () => document.getElementById('rail')!.dataset.sig
    const light = dot()
    expect(light).toMatch(/^(?:[1-6]|stone) a $/)
    const before = sig()
    setSystemDark(true)
    await settle()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(sig(), 'the theme change never reached the idle page').not.toBe(before)
    expect(dot(), 'a theme switch never moves a project to another slot').toBe(light)
  })
})
