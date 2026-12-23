// #693: the token counts' pure model (public/usage.js): number format, read time, the chat's Tokens fact and the panel.
import { describe, expect, it } from 'vitest'
import {
  chatTokensView, inOutText, countTokensOn, formatTokens, formatTokensSplit, panelTitle, panelView, readAgoText, readChatUsage, readUsageBody, readUsageHubs,
} from '../public/usage.js'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

describe('public/usage.js (#693)', () => {
  it('formats counts the way the design writes them, never rounding up past a unit', () => {
    const cases: Array<[number, string]> = [[0, '0'], [940, '940'], [3_100, '3.1k'], [9_999, '9.9k'], [48_000, '48k'], [999_999, '999k'],
      [1_234_567, '1.2M'], [14_000_000, '14M'], [182_400_000, '182M'], [1_400_000_000, '1.4B']]
    for (const [n, text] of cases) expect(formatTokens(n), String(n)).toBe(text)
    expect(formatTokens(-1)).toBe('—')
    expect(formatTokens(Number.NaN)).toBe('—')
  })

  it('writes the split for a sentence that has its own parentheses', () => {
    expect(inOutText({ in: 170_000, out: 12_000 })).toBe('170k in · 12k out')
  })

  it('says how long ago a source was read', () => {
    expect(readAgoText(ago(0.5), NOW)).toBe('read just now')
    expect(readAgoText(ago(2), NOW)).toBe('read 2 min ago')
    expect(readAgoText(ago(180), NOW)).toBe('read 3 h ago')
    expect(readAgoText(ago(3 * 24 * 60), NOW)).toBe('read 3 d ago')
    expect(readAgoText(null, NOW)).toBe('')
  })

  it('reads a chat\'s usage strictly: a counted one with a bad number is not counted', () => {
    const counted = { state: 'counted', in: 1, out: 2, input: 1, cacheWrite: 0, cacheRead: 0, subagentsIn: 0, subagentsOut: 0, readAt: ago(1) }
    expect(readChatUsage(counted)).toEqual(counted)
    expect(readChatUsage({ ...counted, out: -1 })).toEqual({ state: 'uncounted' })
    expect(readChatUsage({ ...counted, extra: 'x' })).toEqual(counted)
    expect(readChatUsage({ state: 'counting', in: 5 })).toEqual({ state: 'counting' })
    for (const bad of [null, 'x', {}, { state: 'other' }]) expect(readChatUsage(bad)).toBeNull()
  })

  it('draws the Tokens fact: the subagents\' line only when they used any', () => {
    const view = chatTokensView({ state: 'counted', in: 10, out: 5, input: 10, cacheWrite: 0, cacheRead: 0, subagentsIn: 0, subagentsOut: 0, readAt: ago(2) }, NOW)!
    expect(view.text).toBe('10 in · 5 out')
    expect(view.details.map(([k]) => k)).toEqual(['input', 'cache write', 'cache read', 'Source'])
    expect(view.details[3]).toEqual(['Source', 'Claude Code transcript, read 2 min ago'])
    expect(chatTokensView({ state: 'counting' }, NOW)).toEqual({ text: 'calculating…', details: [] })
    expect(chatTokensView({ state: 'uncounted' }, NOW)).toEqual({ text: 'not counted', details: [] })
    expect(chatTokensView(null, NOW)).toBeNull()
  })

  it('reads the panel body and drops model agents with a bad name or no runs', () => {
    const body = readUsageBody({
      claude: { today: { in: 1, out: 1 }, week: { in: 2, out: 2 }, chats: 1, counting: false, uncounted: 0, readAt: ago(1) },
      models: { on: true, agents: [{ name: 'unslop', runs: 2, tokens: 10 }, { name: '<b>', runs: 1, tokens: 1 }, { name: 'unslop-code', runs: 0, tokens: 0 }] },
    })!
    expect(body.models.map((a) => a.name)).toEqual(['unslop', 'unslop-code'])
    expect(panelView(body, NOW)).toEqual({
      readAgo: 'read 1 min ago',
      claude: ['today 1 in · 1 out', '7 days 2 in · 2 out', '1 chat'],
      models: ['unslop 2 runs · 10 tokens'],
    })
    expect(panelView({ ...body, claude: { ...body.claude, counting: true, uncounted: 2 } }, NOW)!.claude.slice(2)).toEqual(['1 chat · calculating…', '2 not counted'])
    expect(readUsageBody([])).toBeNull()
    expect(readUsageBody({ claude: { today: { in: -1, out: 0 }, week: { in: 0, out: 0 } } })).toBeNull()
  })

  describe('Copilot and OpenCode (#693 release 2)', () => {
    const windows = (o: Record<string, unknown> = {}) => ({ today: { in: 1_200_000, out: 40_000 }, week: { in: 3_100_000, out: 90_000 }, chats: 18, counting: false, uncounted: 0, readAt: ago(1), ...o })
    const claude = windows({ chats: 1 })

    it('reads a Copilot chat that has not ended as pending, and words it', () => {
      expect(readChatUsage({ state: 'pending', in: 5 })).toEqual({ state: 'pending' })
      expect(chatTokensView({ state: 'pending' }, NOW, 'copilot')).toEqual({ text: 'counted when the chat ends', details: [] })
    })

    it('names a Copilot chat\'s source as its session log', () => {
      const view = chatTokensView({ state: 'counted', in: 2500, out: 90, input: 500, cacheWrite: 0, cacheRead: 2000, subagentsIn: 300, subagentsOut: 20, readAt: ago(2) }, NOW, 'copilot')!
      expect(view.text).toBe('2.5k in · 90 out')
      expect(view.details).toEqual([
        ['input', '500'], ['cache write', '0'], ['cache read', '2k'], ['of which subagents', '300 in · 20 out'], ['Source', 'Copilot CLI session log, read 2 min ago'],
      ])
    })

    it('draws a row per tool with anything in its 7 days, Copilot\'s chats "that ended"', () => {
      const body = readUsageBody({ claude, copilot: windows(), opencode: windows({ chats: 3, counting: true, uncounted: 1 }), models: { on: false } })!
      const view = panelView(body, NOW)!
      expect(view.copilot).toEqual(['today 1.2M in · 40k out', '7 days 3.1M in · 90k out', '18 chats that ended'])
      expect(view.opencode).toEqual(['today 1.2M in · 40k out', '7 days 3.1M in · 90k out', '3 chats · calculating…', '1 not counted'])
    })

    it('leaves out a tool that is not there or did nothing in the 7 days', () => {
      const none = { today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 0, readAt: null }
      const view = panelView(readUsageBody({ claude, copilot: none, models: { on: false } })!, NOW)!
      expect(view.copilot).toBeUndefined()
      expect(view.opencode).toBeUndefined()
      expect(readUsageBody({ claude, copilot: { today: { in: -1, out: 0 }, week: { in: 0, out: 0 } } })!.copilot).toBeNull()
    })
  })

  it('counts tokens unless the person turned it off', () => {
    const store = (v: string | null) => ({ getItem: () => v })
    expect(countTokensOn(store(null))).toBe(true)
    expect(countTokensOn(store('true'))).toBe(true)
    expect(countTokensOn(store('false'))).toBe(false)
    expect(countTokensOn({ getItem: () => { throw new Error('no storage') } })).toBe(true)
  })

  describe('one block per Mac (#787 All view)', () => {
    const windows = (over: Record<string, unknown> = {}) => ({ today: { in: 1_300_000, out: 19_000 }, week: { in: 8_400_000, out: 96_000 }, chats: 3, counting: false, uncounted: 0, readAt: ago(1), ...over })
    const usageBody = (over: Record<string, unknown> = {}) => ({ claude: windows(over), models: { on: false } })

    it('titles the panel for This Mac or for a Mac by its label', () => {
      expect(panelTitle(null)).toBe('Usage on this Mac')
      expect(panelTitle('studio')).toBe('Usage on studio')
    })

    it('reads each hub\'s state, why it has no figures, and its body as the panel reads one', () => {
      const hubs = readUsageHubs({
        ...usageBody(),
        hubs: [
          { mac: 'ab12cd34', state: 'live', why: null, body: usageBody() },
          { mac: 'bb12cd34', state: 'stale', why: null, body: usageBody() },
          { mac: 'cc12cd34', state: 'live', why: 'update', body: null },
          { mac: 'dd12cd34', state: 'stale', why: 'not_counted', body: null },
        ],
      })
      expect(hubs.map((hub) => [hub.mac, hub.state, hub.why, hub.usage !== null])).toEqual([
        ['ab12cd34', 'live', null, true], ['bb12cd34', 'stale', null, true], ['cc12cd34', 'live', 'update', false], ['dd12cd34', 'stale', 'not_counted', false],
      ])
      expect(hubs[0]!.usage).toEqual(readUsageBody(usageBody()))
    })

    it('says not counted for a hub that has no why and a body the panel cannot read', () => {
      expect(readUsageHubs({ hubs: [{ mac: 'ab12cd34', state: 'live', why: null, body: { claude: 3 } }, { mac: 'bb12cd34', state: 'live', why: null }] })
        .map((hub) => [hub.why, hub.usage])).toEqual([['not_counted', null], ['not_counted', null]])
    })

    it('drops a bad entry and gives nothing outside All', () => {
      expect(readUsageHubs(usageBody())).toEqual([])
      expect(readUsageHubs(null)).toEqual([])
      expect(readUsageHubs({ hubs: 'ab12cd34' })).toEqual([])
      const bad = [
        null, 'studio', [], { state: 'live', why: null, body: usageBody() }, { mac: 7, state: 'live', why: null, body: usageBody() },
        { mac: 'studio', state: 'live', why: null, body: usageBody() }, { mac: 'ab12cd34', state: 'gone', why: null, body: usageBody() },
        { mac: 'ab12cd34', state: 'live', why: 'away', body: null }, { mac: 'ab12cd34', state: 'live', why: 'later', body: null },
      ]
      expect(readUsageHubs({ hubs: [...bad, { mac: 'ab12cd34', state: 'live', why: 'update', body: null }] }).map((hub) => hub.why)).toEqual(['update'])
    })
  })

  it('formats a token count with two decimals under ten of a unit, rounded down, for the sum\'s split', () => {
    const cases: Array<[number, string]> = [[1_925_000, '1.92M'], [1_983_400, '1.98M'], [577_500, '577k'], [4_100, '4.1k'], [950, '950'], [4_123, '4.12k'], [12_900_000, '12M']]
    for (const [n, text] of cases) expect(formatTokensSplit(n), String(n)).toBe(text)
    expect(formatTokensSplit(-1)).toBe('—')
  })
})
