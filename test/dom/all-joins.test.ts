// @vitest-environment jsdom
// #787 All view, Task 5.4: the same project, branch and agent on both Macs never join a session to the
// other Mac's plan; a studio plan shows its own short id; a studio session is never told to update this
// Mac's agents. Presses are real input events. Synthetic values: studio `ab12cd34`; project garden.
import { describe, expect, it } from 'vitest'
import { recordActivityCall, upsertActivity } from '../../src/store.js'
import { HUB, freshDb, plan, session } from '../all-fixtures.js'
import { settle, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

const sessionCard = (session: string) =>
  [...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].find((el) => el.dataset.sessionCard === `session:${session}`) ?? null
const planCard = (id: string) => document.querySelector<HTMLElement>(`#boards [data-card-id="${id}"]`)

async function showPlans(): Promise<void> {
  press(document.querySelector('.tab[data-tab="boards"]'))
  await settle()
}

describe('joins stay on one Mac in All', () => {
  it('never joins a session to the other Mac\'s plan', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    // a laptop session working on garden/main/planter, and studio's plan of the same project, branch and agent, a month old
    session(laptop, { session: 'dig-1', project: 'garden', started: '2026-07-20T09:00:00.000Z' })
    const beds = plan(studio, { project: 'garden', title: 'Beds', rows: ['Dig', 'Sow'], at: '2026-06-20T00:00:00.000Z' })
    await bootAll(laptop, studio)
    const card = sessionCard('dig-1')
    expect(card, 'the laptop session has its card').not.toBeNull()
    expect(card!.querySelector('.sc-plan')).toBeNull()
    // Plans: nothing in motion holds studio's plan, so it is Stalled
    await showPlans()
    expect(planCard(`${HUB}_${beds}`)?.dataset['section']).toBe('stalled')
  })

  it('shows a studio plan\'s own short id', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const beds = plan(studio, { project: 'garden', title: 'Beds', rows: ['Dig'] })
    await bootAll(laptop, studio)
    await showPlans()
    const el = planCard(`${HUB}_${beds}`)
    expect(el).not.toBeNull()
    if (el!.tagName === 'DETAILS' && !(el as HTMLDetailsElement).open) {
      press(el!.querySelector(':scope > summary'))
      await settle()
    }
    const id = planCard(`${HUB}_${beds}`)!.querySelector('.board-id')?.textContent
    expect(id).toBe(`#${beds.slice(0, 6)}`)
    expect(id).not.toBe(`#${HUB.slice(0, 6)}`)
  })

  it('asks no studio session to update agents', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    for (const [db, name, project] of [[laptop, 'old-here', 'kitchen'], [studio, 'old-there', 'orchard']] as const) {
      upsertActivity(db, { session: name, project, stream: 'main', agent: 'copilot', doing: `Working in ${project}`, server_version: '0.0.1', server_source: 'runtime' })
      recordActivityCall(db, name)
    }
    await bootAll(laptop, studio)
    // the sessions line counts the laptop's older build only (release 5, T1: in the strip's .strip-rest)
    expect(document.querySelector('#agentSlot .si-older')?.textContent).toBe('1 on an older build')
    const hintFor = async (name: string) => {
      press(sessionCard(name)?.querySelector('.sc-doing'))
      await settle()
      const el = document.querySelector<HTMLElement>('#dashboard .dash-focus .sp-hint')
      return el && !el.hidden ? el.textContent : null
    }
    expect(await hintFor('old-here')).toMatch(/^older build \(v0\.0\.1\)/)
    expect(await hintFor(`${HUB}_old-there`)).toBeNull()
    expect(document.querySelector('#dashboard .dash-focus .dash-focus-meta')?.textContent).not.toContain('v0.0.1')
  })

  it('studio sessions show as ordinary cards with no park, stop or interrupt', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    upsertActivity(studio, { session: 'dig-2', project: 'orchard', stream: 'main', agent: 'copilot', doing: 'Pruning', receives_messages: true })
    recordActivityCall(studio, 'dig-2')
    await bootAll(laptop, studio)
    const card = sessionCard(`${HUB}_dig-2`)
    expect(card).not.toBeNull()
    press(card!.querySelector('.sc-doing'))
    await settle()
    const panel = document.querySelector<HTMLElement>('#dashboard .dash-focus')!
    expect(panel.hidden).toBe(false)
    // the panel's only launch control is Resume and send, hidden: a studio session is no launch of this Mac's
    const shown = [...panel.querySelectorAll<HTMLElement>('[data-launch-action]')].filter((el) => !el.closest('[hidden]'))
    expect(shown).toEqual([])
    expect(panel.querySelector('.msg-interrupt')).toBeNull()
    expect(card!.querySelector('[data-launch-action]')).toBeNull()
  })
})
