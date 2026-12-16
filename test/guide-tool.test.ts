import { describe, expect, it } from 'vitest'
import { GUIDE_ORDER } from '../scripts/guide-pages.mjs'
import { GUIDE_INSTRUCTION, guideList, guideRead } from '../src/guide.js'

describe('guide pages for agents', () => {
  it('lists every page in the guide order, one line each', () => {
    const list = guideList()
    expect(list.map((entry) => entry.page)).toEqual([...GUIDE_ORDER])
    for (const entry of list) {
      expect(entry.title).not.toBe('')
      expect(entry.summary).not.toBe('')
    }
  })

  it('reads a page as its Markdown', () => {
    const page = guideRead('agents')
    expect(page?.page).toBe('agents')
    expect(page?.title).toBe('Agents')
    expect(page?.text.startsWith('# Agents')).toBe(true)
  })

  it('returns null for a page that does not exist', () => {
    expect(guideRead('nope')).toBeNull()
  })

  it('keeps the one line agents are told, word for word', () => {
    expect(GUIDE_INSTRUCTION).toBe(
      'To help the person turn something on, call guide, tell them the Settings path, and never change their settings or Agent Inbox\'s files yourself.',
    )
  })
})
