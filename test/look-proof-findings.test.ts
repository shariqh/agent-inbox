// test/look-proof-findings.test.ts: the live test's findings helpers (test/look-proof-findings.ts), on literal step results.
// Fast: no Chrome, so it runs without AGENT_INBOX_LOOK_PROOF.
import { describe, expect, it } from 'vitest'
import type { Case, Step } from '../scripts/look-proof/cases.mjs'
import type { StepResult } from '../scripts/look-proof/proof.mjs'
import { findingsOf, heldOf, macFolderOf, otherProblems, pressesOf, readbacksOf, readmeCounts, statesOf } from './look-proof-findings.js'

const step = (s: Record<string, unknown>) => s as unknown as Step
const caseOf = (seed: Case['seed'], steps: Step[] = []): Case => ({ name: 'x', about: 'x', seed, steps })

describe('statesOf', () => {
  it('names each measure by the picture before it', () => {
    const steps = [
      step({ do: 'picture', name: 'home' }), step({ do: 'measure', scope: 'main', checks: ['overlap'] }),
      step({ do: 'press', selector: '.a' }), step({ do: 'picture', name: 'more' }),
      step({ do: 'measure', scope: 'main', checks: ['overlap'] }), step({ do: 'measure', scope: 'main', checks: ['clip'] }),
    ]
    expect(statesOf(steps)).toEqual(['home', 'more', 'more'])
  })

  it('gives an empty name when no picture comes first', () => {
    expect(statesOf([step({ do: 'measure', scope: 'main', checks: ['overlap'] })])).toEqual([''])
  })

  it('reads top-level steps only', () => {
    const steps = [step({ do: 'still', selectors: ['#a'], polls: 1, during: [step({ do: 'picture', name: 'inner' }), step({ do: 'measure', scope: 'main', checks: ['clip'] })] })]
    expect(statesOf(steps)).toEqual([])
  })
})

describe('heldOf', () => {
  it('gives every still step\'s selectors as written, and none when there is no still step', () => {
    expect(heldOf([step({ do: 'still', selectors: ['#a', '#b'], polls: 3, during: [] })])).toEqual([['#a', '#b']])
    expect(heldOf([step({ do: 'picture', name: 'home' })])).toEqual([])
  })

  it('heldOf lists every still step, and findingsOf names a move in each (P3)', () => {
    const two = [step({ do: 'still', selectors: ['#a'], polls: 3, during: [] }), step({ do: 'picture', name: 'x' }), step({ do: 'still', selectors: ['#b', '#c'], polls: 3, during: [] })]
    expect(heldOf(two)).toEqual([['#a'], ['#b', '#c']])
    const results = [
      { index: 1, do: 'still', ok: false, problems: ['#a moved (poll 1)'], selectors: ['#a'], moved: [{ selector: '#a', at: 'poll 1' }], during: [] },
      { index: 3, do: 'still', ok: false, problems: ['#c moved (poll 2)'], selectors: ['#b', '#c'], moved: [{ selector: '#c', at: 'poll 2' }], during: [] },
    ] as never[]
    expect(findingsOf(results, [], [['#a'], ['#b', '#c']])).toEqual(['moved #a', 'moved #c'])
  })
})

const result = (r: Partial<StepResult> & { index: number; do: string }): StepResult => ({ ok: true, problems: [], ...r })

describe('findingsOf', () => {
  it("writes every kind of failure in TODAY's terms", () => {
    const results = [
      result({
        index: 1, do: 'measure', ok: false,
        failures: {
          contrast: [{ path: 'p', ratio: 4.26 }],
          clip: [{ path: 'c' }],
          overlap: [{ a: 'a', b: 'b' }],
          marks: [{ path: 'm', ratio: 2.5 }],
          colours: [{ path: 'r', colour: 'pink', properties: ['background-color'] }],
          cvd: [{ a: '.p1', b: '.pink', vision: 'deutan', distance: 2.1, target: 6 }],
        },
      }),
      result({ index: 2, do: 'still', selectors: ['.x-1', '.x-2'], moved: [{ selector: '.x-2' }] }),
    ]
    expect(findingsOf(results, ['home'], [['#a', '#b']])).toEqual([
      'home: clip c', 'home: colour pink at r', 'home: contrast 4.26 at p', 'home: cvd .p1 and .pink 2.1 deutan',
      'home: mark 2.5 at m', 'home: overlap a and b', 'moved #b',
    ])
  })

  it('names a repeated finding once', () => {
    const measure = (index: number) => result({ index, do: 'measure', failures: { clip: [{ path: 'c' }] } })
    expect(findingsOf([measure(1), measure(2)], ['home', 'home'], [])).toEqual(['home: clip c'])
  })

  it("refuses a run whose measure steps differ from the case's", () => {
    const results = [result({ index: 1, do: 'measure', failures: {} })]
    expect(() => findingsOf(results, ['home', 'more'], [])).toThrow('the run has 1 measure steps, the case 2')
  })
})

describe('otherProblems', () => {
  it("keeps a measure step's own problems and drops one per failure", () => {
    const results = [result({
      index: 1, do: 'measure', ok: false,
      problems: ['no colour under body could be read (0 found, 0 unmeasured)', 'contrast ...', 'colour ...', 'cvd ...'],
      failures: { contrast: [{ path: 'p', ratio: 3 }], colours: [{ path: 'r', colour: 'pink', properties: [] }], cvd: [{ a: 'a', b: 'b', vision: 'normal', distance: 1, target: 2 }] },
    })]
    expect(otherProblems(results)).toEqual(['step 1 measure: no colour under body could be read (0 found, 0 unmeasured)'])
  })

  it("drops a still step's moved boxes and failed steps, and keeps what a step during it says", () => {
    const results = [result({
      index: 2, do: 'still', ok: false, problems: ['box moved', 'step 1 press did not land'], moved: [{ selector: '#a' }],
      during: [result({ index: 1, do: 'press', ok: false, problems: ['did not land'] })],
    })]
    expect(otherProblems(results, 'c: ')).toEqual(['c: step 2 during, step 1 press: did not land'])
  })

  it('keeps none of a step that carries more failures than problems, and never slices from the end', () => {
    const measure = result({
      index: 1, do: 'measure', ok: false, problems: ['a', 'b', 'c'],
      failures: { contrast: [{ path: 'p', ratio: 3 }, { path: 'q', ratio: 3 }], clip: [{ path: 'r' }, { path: 's' }] },
    })
    const still = result({
      index: 2, do: 'still', ok: false, problems: ['a', 'b', 'c'], moved: [{ selector: '#a' }, { selector: '#b' }, { selector: '#c' }],
      during: [result({ index: 1, do: 'seed', ok: false, problems: [] })],
    })
    expect(otherProblems([measure, still])).toEqual([])
  })
})

describe('pressesOf', () => {
  it('counts the press steps, those during a still step included, and the rebuilt ones among them', () => {
    const results = [
      result({ index: 1, do: 'press', ok: true, problems: [], landed: true }),
      result({ index: 2, do: 'see', ok: true, problems: [] }),
      result({
        index: 3, do: 'still', ok: true, problems: [],
        during: [result({ index: 1, do: 'press', ok: true, problems: [], rebuilt: true }), result({ index: 2, do: 'seed', ok: true, problems: [] })],
      }),
      result({ index: 4, do: 'press', ok: true, problems: [], rebuilt: true }),
    ]
    expect(pressesOf(results)).toEqual({ presses: 3, rebuilt: 2 })
    expect(pressesOf([])).toEqual({ presses: 0, rebuilt: 0 })
  })
})

describe('readbacksOf', () => {
  it('says each readback step in order: its mode, what it read under which selector, and each rail\'s length', () => {
    const results = [
      result({ index: 1, do: 'readback', mode: 'pills', selector: '#agentsTimeline', items: 4 }),
      result({ index: 2, do: 'see' }),
      result({
        index: 3, do: 'readback', mode: 'rails', selector: '#agentsTimeline', items: 2,
        rails: [{ ask: 'item:7', px: 331.6, minutes: 9.1 }, { ask: 'row:2', px: 587.3, minutes: 16.1 }],
      }),
      result({ index: 4, do: 'still', during: [result({ index: 1, do: 'readback', mode: 'strip', selector: '#agentSlot', items: 3 })] }),
      result({ index: 5, do: 'readback', mode: 'rails', selector: '#dashFocus .sp-lane', items: 0, rails: [] }),
    ]
    expect(readbacksOf(results)).toBe(
      'pills 4 in #agentsTimeline; rails 2 in #agentsTimeline (item:7 331.6 px 9.1 min, row:2 587.3 px 16.1 min); ' +
      'strip 3 in #agentSlot; rails 0 in #dashFocus .sp-lane',
    )
  })

  it('is empty when no step read anything back', () => {
    expect(readbacksOf([result({ index: 1, do: 'press' })])).toBe('')
  })
})

describe('macFolderOf', () => {
  it('lists the store alone when a case seeds nothing', () => {
    expect(macFolderOf(caseOf([]))).toEqual(['db'])
  })

  it('adds work for a status, and mesh for the mesh switch', () => {
    const status = { op: 'status', session: 's1', project: 'garden', doing: 'x' } as const
    expect(macFolderOf(caseOf([status]))).toEqual(['db', 'work'])
    expect(macFolderOf(caseOf([status, { op: 'mesh' }]))).toEqual(['db', 'mesh', 'work'])
  })

  it('also reads a seed step, one inside a still step too', () => {
    const steps = [step({ do: 'still', selectors: ['#a'], polls: 1, during: [step({ do: 'seed', op: 'status', session: 's', project: 'garden', doing: 'x' })] }), step({ do: 'seed', op: 'mesh' })]
    expect(macFolderOf(caseOf([], steps))).toEqual(['db', 'mesh', 'work'])
  })
})

describe('readmeCounts', () => {
  it("reads each case's line", () => {
    const readme = [
      '## Other', '', '### home-today', 'Lines in `TODAY`: 7.', '',
      '## What each case fails on look/1', '', 'Intro text.', '',
      '### home-today', '', 'Lines in `TODAY`: 108.', 'More text.', '',
      '### look-calm', '', 'Lines in `TODAY`: 0.', '',
      '### look-empty', '', 'No line here.', '',
      '## What only a person can check', '', '### look-after', 'Lines in `TODAY`: 5.', '',
    ].join('\n')
    expect(readmeCounts(readme)).toEqual({ 'home-today': 108, 'look-calm': 0 })
  })

  it('gives nothing when the section is missing', () => {
    expect(readmeCounts('## Nothing\n')).toEqual({})
  })
})
