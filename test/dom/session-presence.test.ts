// @vitest-environment jsdom
// Session presence on the Agents home (#454, once the Live drawer): project
// identity, reported work against mere connection, and the empty state.
import { describe, it, expect, afterEach } from 'vitest'
import type Database from 'better-sqlite3'
import { upsertActivity, recordActivityCall } from '../../src/store.js'
import { projectColor } from '../../public/colors.js'
import { advanceClock, bootApp, freshDb, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

function open(): Database.Database {
  db = freshDb()
  return db
}

const card = (session: string) => document.querySelector<HTMLElement>(`#dashboard [data-session-card="session:${session}"]`)
const indicator = (part: string) => document.querySelector(`#sessionsIndicator .${part}`)?.textContent

describe('session presence and project identity', () => {
  it('uses project colors while distinguishing reported work from connection presence', async () => {
    const d = open()
    upsertActivity(d, { session: 'active', project: 'alpha', stream: 'main', agent: 'copilot', doing: 'Reviewing session state' })
    recordActivityCall(d, 'active')
    upsertActivity(d, { session: 'idle', project: 'beta', stream: 'main', agent: 'claude', doing: 'Preparing the release' })
    recordActivityCall(d, 'idle')
    upsertActivity(d, { session: 'idle', project: 'beta', stream: 'main', agent: 'claude', doing: 'open', idle: true, children: [] })
    // a saved dark choice: with nothing saved, appearance follows the system, which jsdom reports as light
    localStorage.setItem('agent-inbox-theme', 'dark')

    await bootApp(d)

    expect(card('active')?.querySelector('.sc-state')?.textContent).toBe('Working')
    expect(card('idle')?.querySelector('.sc-state')?.textContent).toBe('Quiet')
    // #466: its time is a sentence on its own line, and a working card keeps the one-line head
    expect(card('idle')?.classList.contains('quiet')).toBe(true)
    expect(card('active')?.classList.contains('quiet')).toBe(false)
    expect(card('idle')?.querySelector('.sc-doing')?.textContent).toMatch(/^Last reported: Preparing the release · /)
    // a Working card takes its project group's colour, a Quiet row its own (dashboard lanes design §3.3, §3.4)
    expect(card('active')?.closest<HTMLElement>('.ah-group')?.querySelector<HTMLElement>('.ah-group-head i')?.dataset.slot).toBe(projectColor('alpha', localStorage).slot)
    expect(card('idle')?.dataset.slot).toBe(projectColor('beta', localStorage).slot)
    expect(indicator('si-k')).toBe('1')
    expect(indicator('si-v')).toBe('working')
    // release 5 (T7): the strip drops "N connected" and "all quiet" (.si-s); the idle one is quiet
    expect(document.querySelector('#agentSlot .strip-quiet')?.textContent).toBe('1 quiet')
    expect(document.getElementById('sessionsIndicator')?.dataset.tone).not.toBe('idle')
  })

  it('separates a session that has made a call from a connection that never has', async () => {
    const d = open()
    upsertActivity(d, { session: 'called', project: 'alpha', stream: 'main', agent: 'copilot', doing: 'open', idle: true })
    recordActivityCall(d, 'called')
    upsertActivity(d, { session: 'uncalled', project: 'beta', stream: 'main', agent: 'claude', doing: 'open', idle: true })
    advanceClock(2 * 60_000)

    await bootApp(d)

    for (const session of ['called', 'uncalled']) {
      expect(card(session)?.querySelector('.sc-state')?.textContent, session).toBe('Quiet')
      expect(card(session)?.querySelector('.sc-doing')?.textContent, session).toBe('No task reported yet')
    }
    // release 5 (T7): the strip drops "N connected" and "all quiet" (.si-s): both are quiet
    expect(indicator('si-k')).toBe('0')
    expect(document.querySelector('#agentSlot .strip-quiet')?.textContent).toBe('2 quiet')
    // neither is drawn as work: both are Quiet rows, and Working says it has none
    expect(document.querySelector('.agents-home .ah-groups')?.textContent).toBe('')
    expect(document.querySelector('.agents-home .qt-rows')?.textContent).not.toMatch(/\bWorking\b|no agents running/)
  })

  it('says there are no sessions only when none are present', async () => {
    await bootApp(open())
    expect(document.querySelector<HTMLElement>('.agents-home .ah-empty')?.hidden).toBe(false)
    expect(indicator('si-k')).toBe('0')
    expect(document.querySelector('#agentSlot .strip-quiet')?.textContent).toBe('0 quiet')
    expect(document.getElementById('sessionsIndicator')?.dataset.tone).toBe('idle')
  })
})
