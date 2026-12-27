import { describe, it, expect } from 'vitest'
import { projectColor, knownProjectColor } from '../public/colors.js'
import type { ProjectSlot } from '../public/colors.js'

// The stored slot map's key. Not exported (test/dead-exports.test.ts), so the tests name it.
const KEY = 'agent-inbox-project-slots'
const DAY = 86_400_000
const T0 = new Date(2026, 11, 1, 9, 0).getTime()
const D0 = new Date(2026, 11, 1).getTime()

type Entry = { slot: ProjectSlot; seen: number }

// a localStorage-shaped store that counts its writes
function counting(initial: Record<string, string> = {}) {
  const backing = new Map(Object.entries(initial))
  let writes = 0
  return {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { writes++; backing.set(key, value) },
    writes: () => writes,
    raw: (key: string) => backing.get(key),
    map: (): Record<string, Entry> => JSON.parse(backing.get(KEY) ?? '{}'),
  }
}

function seeded(entries: Record<string, [ProjectSlot, number]>) {
  const map = Object.fromEntries(Object.entries(entries).map(([name, [slot, seen]]) => [name, { slot, seen }]))
  return counting({ [KEY]: JSON.stringify(map) })
}

const SIX = ['garden', 'kitchen', 'orchard', 'cellar', 'attic', 'porch']
const held = (names: string[], seen: number, from = 1): Record<string, [ProjectSlot, number]> =>
  Object.fromEntries(names.map((name, i) => [name, [String(from + i) as ProjectSlot, seen]]))

describe('the slot rule (M1 to M4)', () => {
  it('hands out slots 1 to 6 in order of first sight', () => {
    const store = counting()
    expect(SIX.map((name) => projectColor(name, store, T0).slot)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(store.map()).toEqual(Object.fromEntries(SIX.map((name, i) => [name, { slot: String(i + 1), seen: D0 }])))
    expect(store.writes()).toBe(6)
  })

  it('gives a seventh project stone', () => {
    const store = seeded(held(SIX, D0))
    expect(projectColor('workshop', store, T0).slot).toBe('stone')
    expect(store.map().workshop).toEqual({ slot: 'stone', seen: D0 })
    expect(Object.keys(store.map())).toHaveLength(7)
    expect(store.writes()).toBe(1)
  })

  it('still holds a slot unseen for 30 days', () => {
    const store = seeded({ garden: ['1', D0 - 30 * DAY], ...held(SIX.slice(1), D0, 2) })
    expect(projectColor('workshop', store, T0).slot).toBe('stone')
    expect(store.map().garden).toEqual({ slot: '1', seen: D0 - 30 * DAY })
    expect(store.writes()).toBe(1)
  })

  it('drops an entry unseen for 31 days before it assigns, so no slot is held twice', () => {
    const store = seeded({ garden: ['1', D0 - 31 * DAY], ...held(SIX.slice(1), D0, 2) })
    expect(projectColor('workshop', store, T0).slot).toBe('1')
    expect(store.map().garden, 'the first write kept the old entry').toBeUndefined()
    expect(projectColor('garden', store, T0).slot).toBe('stone')
    const slots = Object.values(store.map()).map((entry) => entry.slot).filter((slot) => slot !== 'stone')
    expect(new Set(slots).size, 'a slot is held twice').toBe(slots.length)
    expect(store.writes()).toBe(2)
  })

  it('keeps a stone project stone when a slot frees', () => {
    const store = seeded({
      workshop: ['stone', D0 - DAY],
      kitchen: ['2', D0 - 31 * DAY],
      garden: ['1', D0],
      ...held(SIX.slice(2), D0, 3),
    })
    expect(projectColor('workshop', store, T0).slot, 'the freed slot is not its').toBe('stone')
    expect(store.map().kitchen, 'the first write kept the old entry').toBeUndefined()
    expect(projectColor('kitchen', store, T0).slot).toBe('2')
    expect(store.map().kitchen).toEqual({ slot: '2', seen: D0 })
    expect(store.writes()).toBe(2)
  })

  it('writes nothing on a second call the same local day', () => {
    const store = seeded({ garden: ['1', D0] })
    const before = store.raw(KEY)
    expect(projectColor('garden', store, T0 + 5 * 3_600_000).slot).toBe('1')
    expect(store.raw(KEY)).toBe(before)
    expect(store.writes()).toBe(0)
  })

  it('moves seen to the next day and keeps the slot', () => {
    const store = seeded({ garden: ['1', D0] })
    expect(projectColor('garden', store, T0 + DAY).slot).toBe('1')
    expect(store.map().garden).toEqual({ slot: '1', seen: D0 + DAY })
    expect(store.writes()).toBe(1)
  })

  it('keeps a closed project its slot', () => {
    const store = seeded({ garden: ['1', D0 - 2 * DAY] })
    expect(projectColor('garden', store, T0).slot).toBe('1')
    expect(store.map().garden).toEqual({ slot: '1', seen: D0 })
    expect(store.writes()).toBe(1)
  })

  it('gives an empty name stone with no letter, and touches nothing', () => {
    const store = seeded(held(SIX, D0))
    const before = store.raw(KEY)
    for (const name of ['', undefined, null, 42]) {
      expect(projectColor(name as string, store, T0), String(name)).toEqual({ slot: 'stone', dot: 'var(--app-p-stone)', letter: '' })
    }
    expect(store.raw(KEY)).toBe(before)
    expect(store.writes()).toBe(0)
  })
})

describe('storage (M5, M6)', () => {
  it('answers stone when the store throws, and starts over from junk', () => {
    const stone = { slot: 'stone', dot: 'var(--app-p-stone)', letter: 'g' }
    const readThrows = { getItem: () => { throw new Error('blocked') }, setItem: () => {} }
    expect(projectColor('garden', readThrows, T0)).toEqual(stone)
    const writeThrows = { getItem: () => null, setItem: () => { throw new Error('full') } }
    expect(projectColor('garden', writeThrows, T0)).toEqual(stone)

    for (const junk of ['not json', '[1,2]', '{"garden":{"slot":"9","seen":0}}']) {
      const store = counting({ [KEY]: junk })
      expect(projectColor('garden', store, T0).slot, junk).toBe('1')
      expect(store.map(), junk).toEqual({ garden: { slot: '1', seen: D0 } })
      expect(store.writes(), junk).toBe(1)
    }
  })

  it('answers stone with the letter when there is no store, and touches nothing', () => {
    expect(projectColor('garden', undefined, T0)).toEqual({ slot: 'stone', dot: 'var(--app-p-stone)', letter: 'g' })
    expect(projectColor('garden', null, T0)).toEqual({ slot: 'stone', dot: 'var(--app-p-stone)', letter: 'g' })
    expect(projectColor('garden')).toEqual({ slot: 'stone', dot: 'var(--app-p-stone)', letter: 'g' })
  })

  it('neither reads nor writes the old hue map', () => {
    const old = '{"garden":200}'
    const store = counting({ 'agent-inbox-hues': old })
    expect(projectColor('garden', store, T0).slot).toBe('1')
    expect(store.raw('agent-inbox-hues')).toBe(old)
    expect(store.writes()).toBe(1)
  })

  it('keeps the map in a plain object store', () => {
    const store: Record<string, string> = {}
    expect(projectColor('garden', store, T0).slot).toBe('1')
    expect(JSON.parse(store[KEY]!)).toEqual({ garden: { slot: '1', seen: D0 } })
  })
})

describe('the letter (M9)', () => {
  it.each([
    ['garden', 'g'],
    ['Kitchen', 'k'],
    ['2026-notes', '2'],
    ['_attic', 'a'],
    ['--', '-'],
    ['Éclair', 'é'],
    ['日本', '日'],
    ['🍎orchard', 'o'],
    ['🍎', '🍎'],
    ['', ''],
  ])('%j has the letter %j', (name, letter) => {
    expect(projectColor(name).letter).toBe(letter)
  })
})

describe('the module', () => {
  it('names every slot by its token', () => {
    const store = counting()
    const seen = new Set<string>()
    for (const name of [...SIX, 'workshop']) {
      const { slot, dot } = projectColor(name, store, T0)
      expect(dot, name).toBe(slot === 'stone' ? 'var(--app-p-stone)' : `var(--app-p${slot})`)
      seen.add(slot)
    }
    expect([...seen].sort()).toEqual(['1', '2', '3', '4', '5', '6', 'stone'])
  })

  it('exports projectColor and knownProjectColor', async () => {
    expect(Object.keys(await import('../public/colors.js')).sort()).toEqual(['knownProjectColor', 'projectColor'])
  })
})

describe('reading without handing out (issue 844, item 1)', () => {
  it('answers a held slot and writes nothing', () => {
    const store = seeded({ garden: ['1', D0 - 2 * DAY] })
    expect(knownProjectColor('garden', store, T0)).toEqual({ slot: '1', dot: 'var(--app-p1)', letter: 'g' })
    expect(store.writes()).toBe(0)
    expect(store.map().garden!.seen, 'a read moved the clock').toBe(D0 - 2 * DAY)
  })

  it('answers stone for a project with no entry, storing nothing', () => {
    const store = seeded(held(['garden'], D0))
    expect(knownProjectColor('kitchen', store, T0)).toEqual({ slot: 'stone', dot: 'var(--app-p-stone)', letter: 'k' })
    expect(store.writes()).toBe(0)
    expect(store.map().kitchen).toBeUndefined()
    expect(projectColor('kitchen', store, T0).slot, 'the read kept slot 2 from kitchen').toBe('2')
  })

  it('answers stone for an entry unseen for 31 days, text untouched', () => {
    const store = seeded({ garden: ['1', D0 - 31 * DAY] })
    const before = store.raw(KEY)
    expect(knownProjectColor('garden', store, T0).slot).toBe('stone')
    expect(store.raw(KEY)).toBe(before)
    expect(store.writes()).toBe(0)
  })

  it('answers stone with no store, a throwing store, or an empty name', () => {
    const stone = { slot: 'stone', dot: 'var(--app-p-stone)', letter: 'g' }
    expect(knownProjectColor('garden', undefined, T0)).toEqual(stone)
    expect(knownProjectColor('garden', null, T0)).toEqual(stone)
    expect(knownProjectColor('garden')).toEqual(stone)
    const readThrows = { getItem: () => { throw new Error('blocked') }, setItem: () => {} }
    expect(knownProjectColor('garden', readThrows, T0)).toEqual(stone)
    expect(knownProjectColor('', seeded(held(SIX, D0)), T0)).toEqual({ slot: 'stone', dot: 'var(--app-p-stone)', letter: '' })
  })
})

describe('a slot held twice (issue 844, item 2)', () => {
  it('a hand-out call repairs the map first', () => {
    const store = seeded({ garden: ['3', D0 - DAY], kitchen: ['3', D0] })
    expect(projectColor('garden', store, T0).slot).toBe('1')
  })

  it('keeps the entry seen later; the other gets a free slot next call', () => {
    const store = seeded({ garden: ['3', D0 - DAY], kitchen: ['3', D0] })
    expect(knownProjectColor('garden', store, T0).slot).toBe('stone')
    expect(knownProjectColor('kitchen', store, T0).slot).toBe('3')
    expect(store.writes()).toBe(0)
    expect(projectColor('garden', store, T0).slot).toBe('1')
    expect(store.map()).toEqual({ kitchen: { slot: '3', seen: D0 }, garden: { slot: '1', seen: D0 } })
    expect(store.writes()).toBe(1)
  })

  it('on a tie keeps the name first by code unit, whatever the key order', () => {
    const tie = { slot: '2', seen: D0 }
    const one = counting({ [KEY]: JSON.stringify({ kitchen: tie, garden: tie }) })
    const two = counting({ [KEY]: JSON.stringify({ garden: tie, kitchen: tie }) })
    for (const store of [one, two]) {
      expect(knownProjectColor('garden', store, T0).slot).toBe('2')
      expect(knownProjectColor('kitchen', store, T0).slot).toBe('stone')
    }
  })

  it('leaves stone entries alone', () => {
    const store = seeded({ ...held(SIX.slice(0, 4), D0), attic: ['stone', D0], porch: ['stone', D0] })
    expect(knownProjectColor('attic', store, T0).slot).toBe('stone')
    expect(knownProjectColor('porch', store, T0).slot).toBe('stone')
    expect(projectColor('attic', store, T0).slot).toBe('stone')
    expect(projectColor('porch', store, T0).slot).toBe('stone')
    expect(store.writes()).toBe(0)
  })
})
