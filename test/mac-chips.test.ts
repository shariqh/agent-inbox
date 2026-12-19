// #787 All view, Task 6.1: which records carry a Mac chip. A hub record always says its Mac; a This Mac
// record says "This Mac" only when a hub record with the same key sits in the same list. Synthetic values:
// studio `ab12cd34`; projects garden, kitchen.
import { describe, expect, it } from 'vitest'
import { macChips } from '../public/mac.js'

const HUB = 'ab12cd34'
const label = (mac: string): string | null => (mac === 'this' ? 'This Mac' : mac === HUB ? 'studio' : null)
const byProject = (record: { project: string }) => record.project

describe('macChips', () => {
  it('chips both Macs where a key is on both, and nothing where only This Mac has it', () => {
    const tomato = { id: 'l1', project: 'garden' }
    const beds = { id: 'l2', project: 'garden' }
    const drip = { id: `${HUB}_s1`, project: 'garden', mac: HUB }
    const labels = { id: 'l3', project: 'kitchen' }
    const chips = macChips([tomato, beds, drip, labels], byProject, label)
    expect(chips.get(tomato)).toBe('This Mac')
    expect(chips.get(beds)).toBe('This Mac')
    expect(chips.get(drip)).toBe('studio')
    expect(chips.get(labels)).toBeNull()
  })

  it('always chips a hub record, alone or not', () => {
    const pear = { id: `${HUB}_s2`, project: 'orchard' }
    expect(macChips([pear], byProject, label).get(pear)).toBe('studio')
  })

  it('reads the Mac by id, whatever mac says', () => {
    const row = { id: `${HUB}_r1`, project: 'garden', mac: 'this' }
    const mine = { id: 'l4', project: 'garden' }
    const chips = macChips([row, mine], byProject, label)
    expect(chips.get(row)).toBe('studio')
    expect(chips.get(mine)).toBe('This Mac')
  })

  it('chips nothing in a list of This Mac records only', () => {
    const records = [{ id: 'l1', project: 'garden' }, { id: 'l2', project: 'garden' }]
    const chips = macChips(records, byProject, label)
    expect([...chips.values()]).toEqual([null, null])
  })
})
