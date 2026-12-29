// @vitest-environment jsdom
// Release 5 (V2): Agents' timeline in All. A studio lane is named " · studio", greys while studio is offline, and the
// quiet line, like the strip, counts online Macs only. Synthetic values: studio `ab12cd34`; projects kitchen, orchard.
import { describe, expect, it } from 'vitest'
import { HUB, freshDb, session } from '../all-fixtures.js'
import { advanceClock, pollTick, settle, showAgents, useDomTest } from './harness.js'
import { bootAll, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

function seed() {
  const laptop = freshDb()
  const studio = freshDb()
  session(laptop, { session: 'label-1', project: 'kitchen', started: new Date().toISOString() })
  session(laptop, { session: 'nap-1', project: 'kitchen', started: new Date().toISOString(), idle: true })
  session(studio, { session: 'frost-1', project: 'orchard', started: new Date().toISOString() })
  session(studio, { session: 'rest-1', project: 'orchard', started: new Date().toISOString(), idle: true })
  advanceClock()
  return { laptop, studio }
}

describe("Agents' timeline in All (V2)", () => {
  it('names a studio lane, greys it while studio is offline, and counts only online Macs as quiet', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    await showAgents()
    const lanes = () => [...document.querySelectorAll<HTMLElement>('#agentsTimeline .tl-row')]
    const studioLane = () => document.querySelector<HTMLElement>(`#agentsTimeline .tl-row[data-lane="session:${HUB}_frost-1"]`)
    const quiet = () => document.querySelector<HTMLElement>('#agentsTimeline .tl-quiet')!
    const stripQuiet = () => document.querySelector('#agentSlot .strip-quiet')!.textContent
    expect(lanes().map((l) => l.dataset.lane)).toEqual([`session:${HUB}_frost-1`, 'session:label-1'])
    expect([quiet().textContent, stripQuiet()]).toEqual(['2 quiet sessions', '2 quiet'])
    expect(studioLane()!.querySelector('.tl-who')!.textContent).toBe('orchard · main · studio')
    expect(studioLane()!.classList.contains('mac-stale')).toBe(false)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    await settle()
    expect(studioLane()!.classList.contains('mac-stale')).toBe(true)
    expect([quiet().textContent, stripQuiet()]).toEqual(['1 quiet session', '1 quiet'])
  })
})
