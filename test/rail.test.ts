// test/rail.test.ts
import { describe, it, expect } from 'vitest'
import {
  railProjects, railEntries, markText,
  splitClosed, closedRailEntries, suppressedTotal,
} from '../public/rail.js'
import * as rail from '../public/rail.js'

describe('railProjects', () => {
  it('includes a project whose only trace is a live session', () => {
    const projects = railProjects({
      items: [{ project: 'api' }],
      boards: [],
      archived: [],
      activity: [{ session: 's1', project: 'ghost' }],
    })
    expect(projects).toEqual(['api', 'ghost'])
  })

  it('dedupes across items, boards, archived and activity', () => {
    const projects = railProjects({
      items: [{ project: 'web' }, { project: 'web' }],
      boards: [{ project: 'web' }],
      archived: [{ project: 'api' }],
      activity: [{ session: 's1', project: 'api' }],
    })
    expect(projects).toEqual(['api', 'web'])
  })

  it('pins unknown to the bottom even though it sorts mid-alphabet', () => {
    const projects = railProjects({ items: [{ project: 'zeta' }, { project: 'unknown' }, { project: 'api' }] })
    expect(projects).toEqual(['api', 'zeta', 'unknown'])
  })

  it('tolerates missing collections', () => {
    expect(railProjects({})).toEqual([])
    expect(railProjects()).toEqual([])
  })

  // Issue #184: a project whose only items are old closed history keeps its tab
  // even though the page omits those items.
  it('includes a project whose only trace is omitted closed history', () => {
    const projects = railProjects({ items: [{ project: 'api' }], older: [{ project: 'archive' }] })
    expect(projects).toEqual(['api', 'archive'])
  })
})

describe('railEntries', () => {
  const counts = new Map([
    ['api', { total: 3, escalated: 1 }],
    ['web', { total: 2, escalated: 0 }],
  ])

  it('lists projects only, with no All row', () => {
    expect(railEntries(['garden', 'kitchen'], counts).map((e) => e.key)).toEqual(['garden', 'kitchen'])
  })

  it('gives projects with no attention a zero badge rather than dropping them', () => {
    const entries = railEntries(['api', 'quiet'], counts)
    expect(entries.find((e) => e.key === 'quiet')).toEqual({ key: 'quiet', label: 'quiet', total: 0, escalated: 0, unknown: false, mark: 'q' })
  })

  it('flags the unknown pseudo-project', () => {
    const entries = railEntries(['api', 'unknown'], counts)
    expect(entries.at(-1)!.unknown).toBe(true)
    expect(entries.find((e) => e.key === 'api')!.unknown).toBe(false)
  })

  it('gives each entry its mark', () => {
    expect(railEntries(['garden', 'unknown'], counts).map((e) => e.mark)).toEqual(['g', '?'])
    expect(railEntries(['cellar', 'cottage', 'garden'], counts).map((e) => e.mark)).toEqual(['ce', 'co', 'g'])
  })

  it('markText is the disc letter, lower case', () => {
    expect(markText('garden', ['garden'])).toBe('g')
    expect(markText('Garden', [])).toBe('g')   // the disc letter is lower case whatever the name's case
    expect(markText('unknown', [])).toBe('?')
  })

  it('markText adds a second character only when a first letter is shared', () => {
    const keys = ['cellar', 'cottage', 'garden']
    expect(markText('cellar', keys)).toBe('ce')
    expect(markText('cottage', keys)).toBe('co')
    expect(markText('garden', keys)).toBe('g')                          // nobody shares g
    expect(markText('cellar', ['cellar'])).toBe('c')                    // its own key is not a share
    expect(markText('Cellar', ['cottage'])).toBe('ce')                  // case does not hide a share
    expect(markText('c-2', ['c-2', 'cellar'])).toBe('c2')               // the next letter or digit, past the hyphen
    expect(markText('c', ['c', 'cellar'])).toBe('c')                    // no second character to show
    expect(markText('unknown', ['unknown', 'utility'])).toBe('?')
    expect(markText('utility', ['unknown', 'utility'])).toBe('u')       // the unknown project draws "?", so it shares nothing
    expect(markText('@relay', ['@relay', 'dairy'])).toBe('du')          // read as "Duet"
    expect(markText('dairy', ['@relay', 'dairy'])).toBe('da')
    expect(markText('-ab', ['-ab', 'a1'])).toBe('ab')                   // the second match, wherever the hyphen sits
    expect(markText('a1', ['-ab', 'a1'])).toBe('a1')
    expect(markText('@@', ['@@', '@!'])).toBe('@')                      // no letter or digit: the first character, never a second
  })

  it('markText leaves two projects alike when their first two characters match', () => {
    expect(markText('cabin', ['cabin', 'cave'])).toBe('ca')
    expect(markText('cave', ['cabin', 'cave'])).toBe('ca')              // name and tip still tell them apart
  })

  it('no longer exports the filter or the fold', () => {
    for (const n of ['filterRailEntries', 'shouldShowRailFilter', 'RAIL_FILTER_THRESHOLD', 'closedFoldLabel']) expect(Object.keys(rail)).not.toContain(n)
  })
})

// ── issue #32: the open/closed split and the fold's pure view models ─────────

describe('splitClosed', () => {
  it('moves closed names into the closed list, preserving railProjects order', () => {
    expect(splitClosed(['api', 'dead', 'web'], ['dead'])).toEqual({ open: ['api', 'web'], closed: ['dead'] })
  })

  it('keeps unknown pinned last on whichever side it lands', () => {
    expect(splitClosed(['api', 'web', 'unknown'], ['unknown'])).toEqual({ open: ['api', 'web'], closed: ['unknown'] })
    expect(splitClosed(['api', 'web', 'unknown'], ['web'])).toEqual({ open: ['api', 'unknown'], closed: ['web'] })
  })

  it('ignores a closed name with no remaining trace in the rail', () => {
    expect(splitClosed(['api'], ['ghost'])).toEqual({ open: ['api'], closed: [] })
  })

  it('returns everything open for an empty, missing or Set-shaped closed list', () => {
    expect(splitClosed(['api', 'web'], [])).toEqual({ open: ['api', 'web'], closed: [] })
    expect(splitClosed(['api', 'web'])).toEqual({ open: ['api', 'web'], closed: [] })
    expect(splitClosed(['api', 'web'], new Set(['web']))).toEqual({ open: ['api'], closed: ['web'] })
  })
})

describe('closedRailEntries', () => {
  const counts = new Map([
    ['dead', { total: 4, escalated: 3 }],
    ['quiet', { total: 0, escalated: 0 }],
  ])

  it("carries each closed project's live attention total — the number is relocated, not destroyed", () => {
    expect(closedRailEntries(['dead'], counts)[0]).toEqual({
      key: 'dead', label: 'dead', total: 4, escalated: 0, unknown: false,
    })
  })

  it('never marks a closed row escalated — a suppressed project must not paint red', () => {
    expect(closedRailEntries(['dead'], counts).every((e) => e.escalated === 0)).toBe(true)
  })

  it('gives a closed project with no attention a zero row rather than dropping it', () => {
    expect(closedRailEntries(['quiet', 'never-seen'], counts).map((e) => e.total)).toEqual([0, 0])
  })

  it('flags the unknown pseudo-project on the closed side too', () => {
    expect(closedRailEntries(['unknown'], counts)[0]!.unknown).toBe(true)
  })
})

describe('suppressedTotal', () => {
  it('sums the attention hidden behind the fold', () => {
    const counts = new Map([['a', { total: 2, escalated: 0 }], ['b', { total: 3, escalated: 1 }]])
    expect(suppressedTotal(closedRailEntries(['a', 'b'], counts))).toBe(5)
  })

  it('is 0 for an empty or missing fold', () => {
    expect(suppressedTotal([])).toBe(0)
    expect(suppressedTotal()).toBe(0)
  })
})
