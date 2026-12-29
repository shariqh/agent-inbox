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
  // C103: the timeline's now is the minute, so a claim must start before this minute to have a bar now
  const started = new Date(Date.now() - 5 * 60_000).toISOString()
  const laptop = freshDb()
  const studio = freshDb()
  session(laptop, { session: 'label-1', project: 'kitchen', started })
  session(laptop, { session: 'nap-1', project: 'kitchen', started, idle: true })
  session(studio, { session: 'frost-1', project: 'orchard', started })
  session(studio, { session: 'rest-1', project: 'orchard', started, idle: true })
  // the claims' own history starts when they were made; age it to match
  for (const db of [laptop, studio]) db.prepare('UPDATE activity_spans SET started_at = ?').run(started)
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
