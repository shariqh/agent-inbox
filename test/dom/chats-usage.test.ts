// @vitest-environment jsdom
// #693 release 1: token counts in Find's Chats list. A Claude Code chat's Tokens fact, the usage panel at the top of
// the Chats line with the model servers' runs, the re-read of an unfinished count, and Settings' "Count tokens in
// chats", which turns all of it off. The real routes run over a fake chat index and a fake counter. Synthetic only.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { ChatEntry, ChatIndex } from '../../src/chat-index.js'
import type { ChatUsage, ChatUsageCounter, ClaudeUsageSummary, ToolSummaries } from '../../src/chat-usage.js'
import type { MeshAgents } from '../../src/mesh-agents.js'
import { bootApp, chatRowFor, click, freshDb, openChatRow, openFindChats, settle, T0, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
})

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ago = (minutes: number) => new Date(T0 - minutes * 60_000).toISOString()
const entry = (n: number, over: Partial<ChatEntry> = {}): ChatEntry => ({
  id: uuid(n), tool: 'claude', title: `Chat ${n}`, titleAuto: false, project: 'garden', cwd: '/Users/tester/dev/garden', branch: 'main',
  createdAt: ago(600), lastActiveAt: ago(n * 60), live: false, pr: null, hidden: [], ...over,
})
const COUNTED: ChatUsage = {
  state: 'counted', readAt: ago(2), in: 1_234_567, out: 48_000, input: 3_100, cacheWrite: 210_000, cacheRead: 990_000, subagentsIn: 310_000, subagentsOut: 12_000,
}
const SUMMARY: ClaudeUsageSummary = {
  today: { in: 14_000_000, out: 160_000 }, week: { in: 182_000_000, out: 1_400_000 }, chats: 41, counting: false, uncounted: 0, readAt: ago(1),
}

function fakeCounter(state: { chat: (id: string) => ChatUsage | null; summary: ClaudeUsageSummary; copilot?: (id: string) => ChatUsage | null; tools?: ToolSummaries }): ChatUsageCounter & { passes: number } {
  const c = {
    // #693 release 2: present only when a test gives them, as a release 1 counter had neither
    ...(state.copilot ? { copilotChat: (id: string) => state.copilot!(id) } : {}),
    ...(state.tools ? { tools: () => state.tools! } : {}),
    passes: 0,
    pass: async () => {
      c.passes++
      return { files: 0, filesRead: 0, bytesRead: 0, ms: 0, longestSliceMs: 0, longestSliceCpuMs: 0, done: true }
    },
    chat: (id: string) => state.chat(id),
    summary: () => state.summary,
    work: () => ({ passes: c.passes, filesRead: 0, bytesRead: 0 }),
    counts: () => { throw new Error('not used') },
    timeline: () => { throw new Error('not used') },
  }
  return c
}

const mesh = (agents: Array<{ name: string; runs: number; tokens: number }>): MeshAgents => ({
  version: () => undefined,
  body: () => ({ on: false, agents: [] }),
  trigger: async () => true,
  runs: () => undefined,
  usage: () => ({ on: true, agents }),
})

async function boot(opts: {
  chat?: (id: string) => ChatUsage | null; summary?: ClaudeUsageSummary; models?: Array<{ name: string; runs: number; tokens: number }>
  copilot?: (id: string) => ChatUsage | null; tools?: ToolSummaries; copilotLive?: boolean
} = {}) {
  db = freshDb()
  const state = { chat: opts.chat ?? ((id: string) => (id === uuid(1) ? COUNTED : null)), summary: opts.summary ?? SUMMARY, copilot: opts.copilot, tools: opts.tools }
  const counter = fakeCounter(state)
  const chatIndex: ChatIndex = {
    read: () => ({ chats: [entry(1), entry(2, { tool: 'copilot', title: 'Copilot chat', live: opts.copilotLive ?? false })], truncated: false, work: { filesRead: 0, bytesRead: 0 } }),
    readCopilot: () => null,
    claudeDays: () => 30,
  }
  const reads: string[] = []
  const ctl = { failUsage: false }
  await bootApp(db, {
    viewer: { chatIndex, chatUsage: counter, ...(opts.models ? { mesh: mesh(opts.models) } : {}) },
    interceptFetch: async (input, _init, next) => {
      const url = String(input)
      if (url.startsWith('/api/chats') || url === '/api/usage' || (url.startsWith('/api/usage?') && !url.includes('range='))) reads.push(url)
      if (ctl.failUsage && url === '/api/usage') return new Response('no', { status: 500 })
      return await next()
    },
  })
  return { reads, state, counter, ctl }
}

const panel = () => document.querySelector<HTMLElement>('#findChats .chats-usage')
const parts = (sel: string) => [...(panel()?.querySelectorAll<HTMLElement>(`${sel} .chats-usage-part`) ?? [])].map((el) => el.textContent)
const shown = (el: Element | null | undefined) => Boolean(el) && !(el as HTMLElement).hidden && !(el as HTMLElement).closest('[hidden]')

describe('token counts in Find\'s Chats list (#693)', () => {
  it('reads the chats with their tokens and the panel, and draws the panel at the top of the Chats line', async () => {
    const { reads } = await boot({ models: [{ name: 'unslop', runs: 38, tokens: 410_000 }, { name: 'unslop-code', runs: 1, tokens: 95_000 }] })
    await openFindChats()
    expect(reads.sort()).toEqual(['/api/chats?usage=1', '/api/usage'])
    const p = panel()!
    expect(shown(p)).toBe(true)
    expect(p.parentElement!.firstElementChild).toBe(p)
    expect(p.querySelector('.chats-usage-title')!.textContent).toBe('Usage on this Mac')
    expect(p.querySelector('.chats-usage-ago')!.textContent).toBe('read 1 min ago')
    expect(p.querySelector('.chats-usage-refresh')!.textContent).toBe('Refresh')
    expect(p.querySelector('.chats-usage-claude .chats-usage-label')!.textContent).toBe('Claude Code')
    expect(parts('.chats-usage-claude')).toEqual(['today 14M in · 160k out', '7 days 182M in · 1.4M out', '41 chats'])
    expect(p.querySelector('.chats-usage-plan')!.textContent).toBe('Plan limits: see /usage in Claude Code')
    expect(p.querySelector('.chats-usage-models .chats-usage-label')!.textContent).toBe('Model servers7 days')
    expect(p.querySelector('.chats-usage-models .chats-usage-window')!.textContent).toBe('7 days')
    expect(parts('.chats-usage-models')).toEqual(['unslop 38 runs · 410k tokens', 'unslop-code 1 run · 95k tokens'])
    expect(shown(p.querySelector('.chats-usage-off'))).toBe(false)
  })

  it('has no model servers line when the mesh is off', async () => {
    await boot()
    await openFindChats()
    expect(shown(panel()!.querySelector('.chats-usage-models'))).toBe(false)
  })

  it('gives an open Claude Code chat its Tokens fact with the split, the subagents\' part and the source; a Copilot chat none', async () => {
    await boot()
    await openFindChats()
    const row = await openChatRow(`claude:${uuid(1)}`)
    const tokens = row.querySelector<HTMLElement>('.chats-tokens')!
    expect(shown(tokens)).toBe(true)
    expect(tokens.previousElementSibling!.textContent).toBe('Tokens')
    expect(tokens.querySelector('.chats-tokens-text')!.textContent).toBe('1.2M in · 48k out')
    const split = [...tokens.querySelectorAll('.chats-tokens-split > *')].map((el) => el.textContent)
    expect(split).toEqual(['input', '3.1k', 'cache write', '210k', 'cache read', '990k', 'of which subagents', '310k in · 12k out', 'Source', 'Claude Code transcript, read 2 min ago'])
    const copilot = await openChatRow(`copilot:${uuid(2)}`)
    expect(shown(copilot.querySelector('.chats-tokens'))).toBe(false)
  })

  it('says calculating… and reads again while Find shows chats, until the count is done; not counted stays', async () => {
    let usage: ChatUsage = { state: 'counting' }
    const { reads, state } = await boot({ chat: (id) => (id === uuid(1) ? usage : null), summary: { ...SUMMARY, counting: true } })
    await openFindChats()
    const row = await openChatRow(`claude:${uuid(1)}`)
    expect(row.querySelector('.chats-tokens-text')!.textContent).toBe('calculating…')
    expect(shown(row.querySelector('.chats-tokens-split'))).toBe(false)
    expect(parts('.chats-usage-claude').at(-1)).toBe('41 chats · calculating…')
    const before = reads.length
    usage = COUNTED
    state.summary = SUMMARY
    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    expect(reads.length - before).toBe(2)
    expect(chatRowFor(`claude:${uuid(1)}`)!.querySelector('.chats-tokens-text')!.textContent).toBe('1.2M in · 48k out')
    expect(parts('.chats-usage-claude').at(-1)).toBe('41 chats')
    // nothing is unfinished now: no more reads
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads.length - before).toBe(2)
  })

  it('reads an unfinished count again only while Find shows chats', async () => {
    const { reads } = await boot({ chat: () => ({ state: 'counting' }) })
    await openFindChats()
    const before = reads.length
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await vi.advanceTimersByTimeAsync(6000)
    expect(reads.length).toBe(before)
  })

  it('says not counted for a chat whose records did not read as expected', async () => {
    await boot({ chat: () => ({ state: 'uncounted' }), summary: { ...SUMMARY, uncounted: 1 } })
    await openFindChats()
    const row = await openChatRow(`claude:${uuid(1)}`)
    expect(row.querySelector('.chats-tokens-text')!.textContent).toBe('not counted')
    expect(parts('.chats-usage-claude')).toContain('1 not counted')
  })

  it('with Settings\' "Count tokens in chats" off, nothing counts and the panel says so, with a way to Settings', async () => {
    localStorage.setItem('agent-inbox-count-tokens', 'false')
    const { reads, counter } = await boot()
    await openFindChats()
    expect(reads).toEqual(['/api/chats'])
    expect(counter.passes).toBe(0)
    const p = panel()!
    expect(shown(p)).toBe(true)
    expect(shown(p.querySelector('.chats-usage-head'))).toBe(false)
    expect(shown(p.querySelector('.chats-usage-claude'))).toBe(false)
    expect(p.querySelector('.chats-usage-off')!.textContent).toBe('Token counting is off · Settings')
    const row = await openChatRow(`claude:${uuid(1)}`)
    expect(shown(row.querySelector('.chats-tokens'))).toBe(false)

    click(p.querySelector('.chats-usage-settings'))
    await settle()
    const toggle = document.querySelector<HTMLInputElement>('#setup .count-tokens-toggle')!
    expect(toggle.closest('label')!.textContent).toContain('Count tokens in chats')
    expect(toggle.checked).toBe(false)
    click(toggle)
    expect(localStorage.getItem('agent-inbox-count-tokens')).toBe('true')
    await openFindChats()
    expect(reads.slice(1).sort()).toEqual(['/api/chats?usage=1', '/api/usage'])
    expect(counter.passes).toBeGreaterThan(0)
    expect(shown(panel()!.querySelector('.chats-usage-off'))).toBe(false)
  })

  it('is on by default in Settings, and the panel\'s Refresh reads both again', async () => {
    const { reads } = await boot()
    await openFindChats()
    const before = reads.length
    click(panel()!.querySelector('.chats-usage-refresh'))
    await settle()
    expect(reads.slice(before).sort()).toEqual(['/api/chats?usage=1', '/api/usage'])
    click(document.getElementById('gear'))
    await settle()
    expect(document.querySelector<HTMLInputElement>('#setup .count-tokens-toggle')!.checked).toBe(true)
  })

  it('counts only while the chats are on screen: another chip reads the plain list, and switching to Chats counts (A1)', async () => {
    const { reads, counter } = await boot()
    await openFindChats()
    click(document.querySelector('#find [data-find-chip="notes"]'))
    await settle()
    const passes = counter.passes
    // past the 60-second rule, Find entered on the Notes chip reads the plain list only
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    await vi.advanceTimersByTimeAsync(61_000)
    const before = reads.length
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    expect(reads.slice(before)).toEqual(['/api/chats'])
    expect(counter.passes).toBe(passes)
    click(document.querySelector('#find [data-find-chip="chats"]'))
    await settle()
    expect(reads.slice(before + 1).sort()).toEqual(['/api/chats?usage=1', '/api/usage'])
    expect(counter.passes).toBe(passes + 2)
  })

  it('drops a counting read that comes back after the chip changed (A2)', async () => {
    let release: () => void = () => {}
    const { counter } = await boot()
    const gate = new Promise<void>((done) => { release = done })
    const pass = counter.pass
    counter.pass = async () => { await gate; return pass() }
    await openFindChats()
    click(document.querySelector('#find [data-find-chip="notes"]'))
    await settle()
    release()
    await settle()
    click(document.querySelector('#find [data-find-chip="chats"]'))
    await settle()
    expect(panel()!.querySelector('.chats-usage-title')!.textContent).toBe('Usage on this Mac')
  })

  it('after a failed read tries again later and later, and only while the chats are on screen (A3)', async () => {
    const { reads, ctl } = await boot({ chat: () => ({ state: 'counting' }) })
    ctl.failUsage = true
    await openFindChats()
    // the moments each panel read starts, on the fake clock, over 100 seconds
    const starts: number[] = []
    let seen = reads.filter((u) => u === '/api/usage').length
    for (let t = 0; t < 100_000; t += 250) {
      await vi.advanceTimersByTimeAsync(250)
      const n = reads.filter((u) => u === '/api/usage').length
      if (n > seen) starts.push(t)
      seen = n
    }
    const gaps = starts.slice(1).map((t, i) => t - starts[i]!)
    // twice as long each time, then at most 30 s
    expect(gaps.length).toBeGreaterThan(2)
    for (const [i, gap] of gaps.entries()) if (i > 0) expect(gap).toBe(Math.min(2 * gaps[i - 1]!, 30_000))
    expect(gaps.at(-1)).toBe(30_000)
    // and none while the chats are off screen
    click(document.querySelector('#find [data-find-chip="notes"]'))
    await settle()
    const off = reads.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads.length).toBe(off)
  })

  it('reads an unfinished count at once on coming back to Find, whatever the 60-second rule says (A3)', async () => {
    const { reads } = await boot({ chat: () => ({ state: 'counting' }) })
    await openFindChats()
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()
    const before = reads.length
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    expect(reads.slice(before)).toContain('/api/chats?usage=1')
  })

  it('keeps a retry pending when the chip moves between Chats and All, which count by the same rule', async () => {
    const { reads, ctl } = await boot({ chat: () => ({ state: 'counting' }) })
    ctl.failUsage = true
    await openFindChats()
    await vi.advanceTimersByTimeAsync(30_000)
    const before = reads.length
    click(document.querySelector('#find [data-find-chip="all"]'))
    await settle()
    expect(reads.length).toBe(before)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reads.length).toBeGreaterThan(before)
  })

  it('reads afresh after the setting changes while the first read is still out', async () => {
    let release: () => void = () => {}
    const { reads, counter } = await boot()
    const gate = new Promise<void>((done) => { release = done })
    const pass = counter.pass
    counter.pass = async () => { await gate; return pass() }
    click(document.querySelector('.tab[data-tab="find"]'))
    click(document.querySelector('#find [data-find-chip="chats"]'))
    await settle()
    click(document.getElementById('gear'))
    await settle()
    click(document.querySelector<HTMLInputElement>('#setup .count-tokens-toggle'))
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    release()
    await settle()
    expect(reads).toContain('/api/chats')
    expect(document.querySelectorAll('#findList > .find-row[data-find-type="chat"]').length).toBeGreaterThan(0)
    expect(panel()!.querySelector('.chats-usage-off')!.textContent).toBe('Token counting is off · Settings')
  })
})

describe('Copilot and OpenCode in Find\'s Chats list (#693 release 2)', () => {
  const COPILOT: ChatUsage = { state: 'counted', readAt: ago(3), in: 2_500_000, out: 90_000, input: 500_000, cacheWrite: 0, cacheRead: 2_000_000, subagentsIn: 0, subagentsOut: 0 }
  const windows = (o: Partial<ClaudeUsageSummary> = {}): ClaudeUsageSummary => ({ today: { in: 1_200_000, out: 40_000 }, week: { in: 3_100_000, out: 90_000 }, chats: 18, counting: false, uncounted: 0, readAt: ago(1), ...o })
  const TOOLS: ToolSummaries = { copilot: windows(), opencode: windows({ today: { in: 48_000, out: 6_000 }, week: { in: 410_000, out: 22_000 }, chats: 3 }) }

  it('gives an ended Copilot chat its Tokens fact, sourced from its session log', async () => {
    await boot({ copilot: (id) => (id === uuid(2) ? COPILOT : null), tools: TOOLS })
    await openFindChats()
    const row = await openChatRow(`copilot:${uuid(2)}`)
    const tokens = row.querySelector<HTMLElement>('.chats-tokens')!
    expect(shown(tokens)).toBe(true)
    expect(tokens.querySelector('.chats-tokens-text')!.textContent).toBe('2.5M in · 90k out')
    const split = [...tokens.querySelectorAll('.chats-tokens-split > *')].map((el) => el.textContent)
    expect(split).toEqual(['input', '500k', 'cache write', '0', 'cache read', '2M', 'Source', 'Copilot CLI session log, read 3 min ago'])
  })

  it('says a running Copilot chat is counted when it ends', async () => {
    await boot({ copilot: () => COPILOT, tools: TOOLS, copilotLive: true })
    await openFindChats()
    const row = await openChatRow(`copilot:${uuid(2)}`)
    expect(row.querySelector('.chats-tokens-text')!.textContent).toBe('counted when the chat ends')
    expect(shown(row.querySelector('.chats-tokens-split'))).toBe(false)
  })

  it('adds a Copilot CLI row and an OpenCode row to the panel, under Claude Code\'s plan line', async () => {
    await boot({ copilot: () => null, tools: TOOLS })
    await openFindChats()
    const p = panel()!
    const rows = [...p.querySelectorAll<HTMLElement>('.chats-usage-row')].filter(shown).map((el) => el.querySelector('.chats-usage-label')!.textContent)
    expect(rows).toEqual(['Claude Code', 'Copilot CLI', 'OpenCode'])
    expect(p.querySelector('.chats-usage-plan')!.nextElementSibling).toBe(p.querySelector('.chats-usage-copilot'))
    expect(parts('.chats-usage-copilot')).toEqual(['today 1.2M in · 40k out', '7 days 3.1M in · 90k out', '18 chats that ended'])
    expect(parts('.chats-usage-opencode')).toEqual(['today 48k in · 6k out', '7 days 410k in · 22k out', '3 chats'])
  })

  it('leaves a tool\'s row out when it has nothing in the 7 days', async () => {
    const none = windows({ today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0 })
    await boot({ copilot: () => null, tools: { copilot: none, opencode: none } })
    await openFindChats()
    expect(shown(panel()!.querySelector('.chats-usage-copilot'))).toBe(false)
    expect(shown(panel()!.querySelector('.chats-usage-opencode'))).toBe(false)
  })
})
