// @vitest-environment jsdom
// #787 All view, Task 5.1: the page reads both Macs while All is chosen. The page enters All only when
// main's view says `mode: 'all'` and hands it the gate secret; it then reads release 1's lists through
// `/api/all/*` and keeps every other route This Mac's own. Synthetic values: studio `ab12cd34`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HUB, ask, freshDb, viewerOf } from '../all-fixtures.js'
import { advanceClock, pollTick, rowTitles, settle, useDomTest } from './harness.js'
import { bootAll, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

let reload: ReturnType<typeof vi.fn>
beforeEach(() => {
  reload = vi.fn()
  vi.stubGlobal('location', { hash: '', reload })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const reads = (fetched: Array<{ url: string; method: string }>) => fetched.filter((f) => f.method === 'GET').map((f) => f.url)

describe('the page reads both Macs in All', () => {
  it('the first tick of a remembered All reads /api/all/items, never /api/items', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    ask(laptop, { project: 'garden', title: 'Water the beds?' })
    const { fetched } = await bootAll(laptop, studio)
    const urls = reads(fetched)
    expect(urls).toContain('/api/all/items')
    expect(urls).toContain('/api/all/status')
    expect(urls).toContain('/api/all/activity')
    expect(urls).toContain('/api/all/projects/closed')
    expect(urls.filter((url) => url === '/api/items' || url === '/api/activity' || url === '/api/projects/closed')).toEqual([])
  })

  it('shows both Macs\' questions in Needs you', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    ask(laptop, { project: 'garden', title: 'Water the beds?' })
    advanceClock()
    ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    await bootAll(laptop, studio)
    expect(rowTitles()).toEqual(expect.arrayContaining(['Water the beds?', 'Prune the pear trees?']))
    const studioRow = document.querySelector<HTMLElement>(`#needsYouList .nrow[data-card-id^="${HUB}_"]`)
    expect(studioRow?.querySelector('.nrow-title')?.textContent).toBe('Prune the pear trees?')
  })

  it('keeps /api/version local', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const { fetched } = await bootAll(laptop, studio)
    await pollTick()
    const urls = reads(fetched)
    expect(urls).toContain('/api/version')
    expect(urls.some((url) => url.startsWith('/api/all/version') || url.startsWith('/api/all/launches') || url.startsWith('/api/all/setup'))).toBe(false)
  })

  it('goes back to This Mac\'s reads when the mode changes', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    ask(laptop, { project: 'garden', title: 'Water the beds?' })
    ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const { fetched, connect } = await bootAll(laptop, studio)
    expect(rowTitles()).toContain('Prune the pear trees?')
    connect.set('this')
    await settle()
    fetched.length = 0
    await pollTick()
    const urls = reads(fetched)
    expect(urls).toContain('/api/items')
    // the page reads nothing of All's, but the strip's state word reads its status (public/hub-strip.js)
    expect(urls.filter((url) => url.startsWith('/api/all/') && url !== '/api/all/status')).toEqual([])
    expect(rowTitles()).toEqual(['Water the beds?'])
    connect.set('all')
    await settle()
    expect(rowTitles()).toEqual(expect.arrayContaining(['Water the beds?', 'Prune the pear trees?']))
  })

  it('does not reload when studio restarts', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    ask(studio, { project: 'orchard', title: 'Prune the pear trees?' })
    const { channel } = await bootAll(laptop, studio)
    await pollTick()
    expect(rowTitles()).toContain('Prune the pear trees?')
    // a new viewer over the same database: a new boot id, the same records
    channel.set({ hub: viewerOf(studio) })
    advanceClock()
    ask(studio, { project: 'orchard', title: 'Graft the apple?' })
    await pollTick()
    await pollTick()
    expect(reload).not.toHaveBeenCalled()
    expect(rowTitles()).toEqual(expect.arrayContaining(['Prune the pear trees?', 'Graft the apple?']))
  })
})
