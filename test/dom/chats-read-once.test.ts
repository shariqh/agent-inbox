// @vitest-environment jsdom
// Release 4 (C4): the launcher lists chats. When none has been read yet, it asks the chats view for
// one read with readOnce(): passive, quiet and never counted, so it asks for no tokens and no usage
// panel even while Settings' "Count tokens in chats" is on and Find shows the chats (#693). It reads
// only when nothing is listed and no read is in flight. Synthetic only.
import { describe, expect, it, vi } from 'vitest'
import { installChatsView } from '../../public/chats-view.js'

const CHATS = {
  chats: [{
    id: '00000000-0000-4000-8000-000000000001', tool: 'claude', title: 'Weed the garden', titleAuto: false, project: 'garden',
    cwd: '/work/garden', branch: 'main', createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T01:00:00.000Z', live: false,
  }],
  counts: { total: 1, hidden: 0, claude: 1, copilot: 0, live: 0 },
  truncated: false,
}

function view() {
  const requests: string[] = []
  const held: Array<() => void> = []
  let hold = false
  let shown = true
  const fetch = vi.fn(async (url: string) => {
    requests.push(url)
    const json = url === '/api/usage' ? { claude: null } : CHATS
    const response = new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } })
    if (!hold) return response
    return await new Promise<Response>((resolve) => { held.push(() => resolve(response)) })
  })
  const chats = installChatsView({ doc: document, fetch, now: () => Date.parse('2026-01-01T02:00:00.000Z'), countTokens: () => true, visible: () => shown })
  return {
    chats, requests,
    holdReads: () => { hold = true },
    release: () => { hold = false; for (const go of held.splice(0)) go() },
    show: (on: boolean) => { shown = on },
  }
}

describe('chats read once for the launcher', () => {
  it('one uncounted read', async () => {
    const { chats, requests, holdReads, release } = view()
    holdReads()
    const first = chats.readOnce()
    expect(first).toBeInstanceOf(Promise)
    expect(chats.readOnce()).toBeUndefined()
    release()
    await first
    expect(requests).toEqual(['/api/chats'])
    expect(chats.list()?.map((chat) => chat.title)).toEqual(['Weed the garden'])
    expect(chats.readOnce()).toBeUndefined()
    expect(requests).toEqual(['/api/chats'])
  })

  it('a read already listed reads nothing', async () => {
    const { chats, requests } = view()
    chats.opened()
    await vi.waitFor(() => expect(chats.loading()).toBe(false))
    const before = requests.length
    expect(before).toBeGreaterThan(0)
    expect(chats.list()).not.toBeNull()
    expect(chats.readOnce()).toBeUndefined()
    expect(requests.length).toBe(before)
  })

  it('Find entered while the launcher\'s read is in flight still counts', async () => {
    const { chats, requests, holdReads, release, show } = view()
    show(false)
    holdReads()
    const first = chats.readOnce()
    expect(first).toBeInstanceOf(Promise)
    show(true)
    chats.opened()
    release()
    await first
    await vi.waitFor(() => expect(chats.loading()).toBe(false))
    expect(requests).toContain('/api/usage')
    expect(requests.filter((url) => url.startsWith('/api/chats'))).toHaveLength(2)
    expect(requests.some((url) => url.includes('usage=1'))).toBe(true)
  })
})
