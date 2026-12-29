// @vitest-environment jsdom
// Release 5: Agents is a place: its head, the one set of lanes, and Today at its foot (A1 to A9, K1).
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordActivityCall, upsertActivity } from '../../src/store.js'
import { advanceClock, bootApp, click, freshDb, pollTick, settle, showAgents, showInbox, useDomTest } from './harness.js'

useDomTest()
let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })
const work = (d: Database.Database, session: string, project: string, doing: string) => {
  upsertActivity(d, { session, project, stream: 'main', agent: 'claude-code', doing })
  recordActivityCall(d, session)
  advanceClock()
}
const idle = (d: Database.Database, session: string, project: string) => {
  upsertActivity(d, { session, project, stream: 'main', agent: 'claude-code', doing: 'open', idle: true, claim: false })
  advanceClock()
}
const press = (key: string, target: Element = document.body) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

describe('the Agents page (release 5)', () => {
  it('shows its head, the one set of lanes and Today, and gives the lanes back to Home', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    idle(db, 'k1', 'kitchen')
    await bootApp(db)
    expect(document.querySelector('#dashboard .lanes-slot .agents-home')).not.toBeNull()
    expect(document.querySelector('#dashboard .dashboard-activity')).toBeNull()
    await showAgents()
    expect(document.getElementById('agents')!.hidden).toBe(false)
    expect(document.getElementById('dashboard')!.hidden).toBe(true)
    expect(document.querySelector('.tab[data-tab="agents"]')!.getAttribute('aria-selected')).toBe('true')
    expect(document.getElementById('pageTitle')!.textContent).toContain('Agents')
    expect(document.getElementById('agentsLead')!.textContent).toBe('1 working, 1 quiet on This Mac')
    expect(document.querySelector('#agents .lanes-slot .agents-home')).not.toBeNull()
    expect(document.querySelectorAll('#workingLaneTitle')).toHaveLength(1)
    const page = document.querySelector('#agents .agents-page')!
    expect([...page.children].map((el) => el.id || el.className)).toEqual([
      'agents-head', 'agentsTimeline', 'agentsStats', 'agentsUsage', 'lanes-slot', expect.stringContaining('dashboard-activity'),
    ])
    expect(document.querySelector('.tab[data-tab="agents"] .tab-count')!.hasAttribute('hidden')).toBe(true)
    await showInbox()
    expect(document.querySelector('#dashboard .lanes-slot .agents-home')).not.toBeNull()
    expect(document.querySelector('#agents .agents-home')).toBeNull()
  })

  it('follows the lens: the lead names the project', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    await showAgents()
    expect(document.getElementById('agentsLead')!.textContent).toBe('2 working, 0 quiet on This Mac')
    click(document.querySelector('#rail button.rail-tab[data-project="garden"]'))
    await settle()
    expect(document.getElementById('agentsLead')!.textContent).toBe('1 working, 0 quiet in garden')
  })

  it('G L opens Agents with its heading focused (K1)', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    press('g'); press('l')
    await settle()
    expect(document.getElementById('agents')!.hidden).toBe(false)
    expect(document.activeElement?.id).toBe('agentsTitle')
  })

  it('the strip’s count opens Agents', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    await bootApp(db)
    click(document.getElementById('sessionsIndicator'))
    await settle()
    expect(document.getElementById('agents')!.hidden).toBe(false)
    expect(document.activeElement?.id).toBe('agentsTitle')
  })
})

describe('the Period control (A6)', () => {
  it('arrows, Home and End move the radio and the range, not a lane', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    await showAgents()
    const radio = (r: string) => document.querySelector<HTMLElement>(`#agentsRange [data-range="${r}"]`)!
    const stop = document.querySelector('[data-session-card][tabindex="0"]')
    radio('24h').focus()
    press('ArrowRight', radio('24h'))
    await settle()
    expect(radio('7d').getAttribute('aria-checked')).toBe('true')
    expect(radio('24h').getAttribute('aria-checked')).toBe('false')
    expect([radio('24h').tabIndex, radio('7d').tabIndex, radio('30d').tabIndex]).toEqual([-1, 0, -1])
    expect(document.activeElement).toBe(radio('7d'))
    expect(document.querySelector('#agents .dash-ribbon-title')!.textContent).toBe('Last 7 days')
    press('End', radio('7d'))
    await settle()
    expect(document.querySelector('#agents .dash-ribbon-title')!.textContent).toBe('Last 30 days')
    press('Home', radio('30d'))
    await settle()
    expect(document.querySelector('#agents .dash-ribbon-title')!.textContent).toBe('Today')
    expect(document.querySelector('[data-session-card][tabindex="0"]')).toBe(stop)
    expect(document.querySelector('select.dashboard-range')).toBeNull()
  })
})

describe('what moved to Agents (A9)', () => {
  it('pulses a working card once on a new call while Agents is shown', async () => {
    db = freshDb()
    work(db, 'g1', 'garden', 'Weeding the beds')
    work(db, 'k1', 'kitchen', 'Sorting the spice rack')
    await bootApp(db)
    await showAgents()
    expect(document.getElementById('dashboard')!.hidden).toBe(true)
    recordActivityCall(db, 'k1')
    advanceClock()
    await pollTick()
    const card = document.querySelector<HTMLElement>('#agents [data-session-card="session:k1"]')!
    expect(card.classList.contains('pulse')).toBe(true)
  })
})
