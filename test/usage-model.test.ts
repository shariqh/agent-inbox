// #693: the token counts' pure model (public/usage.js): number format, read time, the chat's Tokens fact and the panel.
import { describe, expect, it } from 'vitest'
import { chatTokensView, countTokensOn, formatTokens, panelView, readAgoText, readChatUsage, readUsageBody, splitText } from '../public/usage.js'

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
    expect(splitText({ in: 170_000, out: 12_000 })).toBe('170k in · 12k out, may be low')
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
    expect(view.text).toBe('10 in · 5 out (may be low)')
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
      claude: ['today 1 in · 1 out (may be low)', '7 days 2 in · 2 out (may be low)', '1 chat'],
      models: ['unslop 2 runs · 10 tokens'],
    })
    expect(panelView({ ...body, claude: { ...body.claude, counting: true, uncounted: 2 } }, NOW)!.claude.slice(2)).toEqual(['1 chat · calculating…', '2 not counted'])
    expect(readUsageBody([])).toBeNull()
    expect(readUsageBody({ claude: { today: { in: -1, out: 0 }, week: { in: 0, out: 0 } } })).toBeNull()
  })

  it('counts tokens unless the person turned it off', () => {
    const store = (v: string | null) => ({ getItem: () => v })
    expect(countTokensOn(store(null))).toBe(true)
    expect(countTokensOn(store('true'))).toBe(true)
    expect(countTokensOn(store('false'))).toBe(false)
    expect(countTokensOn({ getItem: () => { throw new Error('no storage') } })).toBe(true)
  })
})
