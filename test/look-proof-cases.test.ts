// test/look-proof-cases.test.ts: the proof tool's cases as data (scripts/look-proof/cases.mjs):
// the validator's exact messages, the combinations a case expands to, and today's Home case.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { expandCase, fill, loadCase, stepsFor, validateCase } from '../scripts/look-proof/cases.mjs'
import type { Case } from '../scripts/look-proof/cases.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(removeScratchDirs)

/** A small case that is valid; each test breaks one thing in a copy. */
function base(): Record<string, any> {
  return {
    name: 'small',
    about: 'A small case.',
    seed: [
      { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding' },
      { op: 'flag', session: 'g1', ref: 'soil', title: 'Which soil?', options: ['Loam', 'Compost'] },
    ],
    steps: [
      { do: 'picture', name: 'start' },
      { do: 'count', selector: '.nrow', equals: 1 },
      { do: 'press', selector: '.tab' },
    ],
  }
}

describe('validateCase', () => {
  it('accepts the small case', () => {
    expect(validateCase(base())).toEqual([])
  })

  it('refuses a name outside a-z, 0-9 and -', () => {
    const c = base()
    c.name = 'Bad Name'
    expect(validateCase(c)).toEqual(['name: expected 1 to 40 of a-z, 0-9 and -'])
  })

  it('refuses an unknown step, counting from 1', () => {
    const c = base()
    c.steps[1] = { do: 'click', selector: '.x' }
    expect(validateCase(c)).toEqual(['step 2: unknown do "click"'])
  })

  it('refuses a still step with no press and no seed in during', () => {
    const c = base()
    c.steps[2] = { do: 'still', selectors: ['.tab'], polls: 3, during: [{ do: 'wait', polls: 1 }] }
    expect(validateCase(c)).toEqual(['step 3: a still step needs a press or a seed in during'])
  })

  it('accepts a still step with a seed in during', () => {
    const c = base()
    c.steps[2] = {
      do: 'still',
      selectors: ['.tab'],
      polls: 3,
      during: [{ do: 'seed', op: 'status', session: 'k1', project: 'kitchen', doing: 'Jars' }],
    }
    expect(validateCase(c)).toEqual([])
  })

  it('refuses a flag with one option', () => {
    const c = base()
    c.seed[1].options = ['Loam']
    expect(validateCase(c)).toEqual(['seed 2: flag needs 2 to 4 options'])
  })

  it('accepts a flag with its own next step, and refuses one that is not text', () => {
    const c = base()
    c.seed[1].next_step = 'Pick the soil for the beds.'
    expect(validateCase(c)).toEqual([])
    c.seed[1].next_step = ' '
    expect(validateCase(c)).toEqual(['seed 2: flag next_step must be text'])
    c.seed[1].next_step = 3
    expect(validateCase(c)).toEqual(['seed 2: flag next_step must be text'])
  })

  it('numbers a seed from 1', () => {
    const c = base()
    c.seed = [
      { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding' },
      { op: 'status', session: 'g2', project: 'garden', doing: 'Raking' },
      { op: 'status', session: 'g3', project: 'garden', doing: 'Mulching' },
      { op: 'age', session: 'g1', minutes: 30 },
    ]
    expect(validateCase(c)).toEqual(['seed 4: age minutes must be 1 to 29'])
  })

  it('refuses a missing reason, counting the exception entry from 1', () => {
    const c = base()
    c.exceptions = { contrast: [{ selector: '.dim', reason: '' }] }
    expect(validateCase(c)).toEqual(['exceptions.contrast 1: a reason is required'])
  })

  it('refuses a seed for a session with no status before it', () => {
    const c = base()
    c.seed[1].session = 'g9'
    expect(validateCase(c)).toEqual(['seed 2: session "g9" has no status before it'])
  })

  describe('plan rows and archives', () => {
    const row = (label: string, extra: Record<string, unknown> = {}) => ({ op: 'row', session: 'g1', board: 'Spring plan', label, ...extra })
    const withSeed = (...ops: Record<string, unknown>[]) => {
      const c = base()
      c.seed = [c.seed[0], ...ops]
      return c
    }

    it('refuses a row status the store does not know', () => {
      const c = withSeed(row('Clear', { status: 'waiting', options: ['A', 'B'] }))
      expect(validateCase(c)).toEqual(['seed 2: row status must be one of done, partial, missing, tracked, na, blocked'])
    })

    it('refuses options on a row that is not blocked', () => {
      const c = withSeed(row('Clear', { status: 'done', options: ['A', 'B'] }))
      expect(validateCase(c)).toEqual(['seed 2: row options are only for a blocked row'])
    })

    it('refuses an action_owner on a row that is not blocked', () => {
      const c = withSeed(row('Clear', { status: 'tracked', action_owner: 'approval' }))
      expect(validateCase(c)).toEqual(['seed 2: row action_owner is only for a blocked row'])
    })

    it('refuses an action_owner that is neither decision nor approval', () => {
      const c = withSeed(row('Clear', { options: ['A', 'B'], action_owner: 'task' }))
      expect(validateCase(c)).toEqual(['seed 2: row action_owner must be decision or approval'])
    })

    it('refuses a blocked row with one option, as before', () => {
      const c = withSeed(row('Clear', { options: ['A'] }))
      expect(validateCase(c)).toEqual(['seed 2: row needs 2 to 4 options'])
    })

    it('refuses waits_on that is not a list of labels', () => {
      const c = withSeed(row('Clear', { status: 'done' }), row('Turn', { status: 'done', waits_on: 'Clear' }))
      expect(validateCase(c)).toEqual(['seed 3: row waits_on must be a list of labels'])
    })

    it('refuses waits_on naming a row not seeded before it', () => {
      const c = withSeed(row('Turn', { status: 'partial', waits_on: ['Clear'] }), row('Clear', { status: 'done' }))
      expect(validateCase(c)).toEqual(['seed 2: row waits_on "Clear" names no earlier row of Spring plan'])
    })

    it('refuses a second row with the same label on one board', () => {
      const c = withSeed(row('Clear', { status: 'done' }), row('Clear', { status: 'partial' }))
      expect(validateCase(c)).toEqual(['seed 3: row "Clear" is already on Spring plan'])
    })

    it('keeps the same label apart on boards of two projects', () => {
      const c = withSeed(
        row('Clear', { status: 'done' }),
        { op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking' },
        { op: 'row', session: 'k1', board: 'Spring plan', label: 'Clear', status: 'done' },
        { op: 'archive', session: 'k1', board: 'Spring plan' },
        row('Turn', { status: 'done' }),
      )
      expect(validateCase(c)).toEqual([])
    })

    it('refuses a row on a board after its archive', () => {
      const c = withSeed(row('Clear', { status: 'done' }), { op: 'archive', session: 'g1', board: 'Spring plan' }, row('Turn', { status: 'done' }))
      expect(validateCase(c)).toEqual(['seed 4: row on Spring plan comes after its archive'])
    })

    it('refuses an archive of a board with no row', () => {
      const c = withSeed({ op: 'archive', session: 'g1', board: 'Spring plan' })
      expect(validateCase(c)).toEqual(['seed 2: archive needs an earlier row on Spring plan in the same project'])
    })

    it('refuses an archive of a board another project made', () => {
      const c = withSeed(
        row('Clear', { status: 'done' }),
        { op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking' },
        { op: 'archive', session: 'k1', board: 'Spring plan' },
      )
      expect(validateCase(c)).toEqual(['seed 4: archive needs an earlier row on Spring plan in the same project'])
    })

    it('refuses an archive without a board, and a second archive', () => {
      const c = withSeed(row('Clear', { status: 'done' }), { op: 'archive', session: 'g1' })
      expect(validateCase(c)).toEqual(['seed 3: archive needs board'])
      const d = withSeed(row('Clear', { status: 'done' }), { op: 'archive', session: 'g1', board: 'Spring plan' }, { op: 'archive', session: 'g1', board: 'Spring plan' })
      expect(validateCase(d)).toEqual(['seed 4: Spring plan is already archived'])
    })

    it('accepts every status, waits_on, an approval row and an archive', () => {
      const c = withSeed(
        row('Clear the beds', { status: 'done' }),
        row('Turn the soil', { status: 'partial', waits_on: ['Clear the beds'] }),
        row('Order seeds', { options: ['Order now', 'Wait'] }),
        row('Mend the fence', { status: 'missing' }),
        row('Plant the beans', { status: 'tracked', waits_on: ['Turn the soil', 'Order seeds'] }),
        row('Paint the shed', { status: 'na' }),
        row('Approve the budget', { status: 'blocked', action_owner: 'approval', options: ['Approve', 'Decline'] }),
        { op: 'row', session: 'g1', board: 'Autumn plan', label: 'Rake the leaves', status: 'done' },
        { op: 'archive', session: 'g1', board: 'Autumn plan' },
      )
      expect(validateCase(c)).toEqual([])
    })
  })

  describe('notes, OpenCode sessions, a closed project and the mesh', () => {
    const withSeed = (...ops: Record<string, unknown>[]) => {
      const c = base()
      c.seed = [c.seed[0], ...ops]
      return c
    }

    it('accepts an opencode session, done and note flags, a close and a mesh', () => {
      const c = withSeed(
        { op: 'mesh' },
        { op: 'status', session: 'o1', project: 'kitchen', doing: 'Baking', agent: 'opencode' },
        { op: 'flag', session: 'o1', kind: 'done', title: 'Bread baked' },
        { op: 'flag', session: 'g1', kind: 'note', title: 'Frost tonight' },
        { op: 'flag', session: 'g1', kind: 'done', ref: 'gate', title: 'Gate hung', next_step: 'Check the new gate.' },
        { op: 'flag', session: 'g1', kind: 'question', ref: 'soil', title: 'Which soil?', options: ['Loam', 'Compost'] },
        { op: 'reply', ref: 'soil', text: 'Loam' },
        { op: 'status', session: 'c1', project: 'cellar', doing: 'Sorting jars' },
        { op: 'close', project: 'cellar' },
      )
      expect(validateCase(c)).toEqual([])
    })

    it('refuses an agent that is not claude-code, copilot or opencode', () => {
      const c = withSeed({ op: 'status', session: 'o1', project: 'kitchen', doing: 'Baking', agent: 'cursor' })
      expect(validateCase(c)).toEqual(['seed 2: status agent must be claude-code or copilot or opencode'])
    })

    it('refuses a flag kind the store does not know', () => {
      const c = withSeed({ op: 'flag', session: 'g1', kind: 'milestone', title: 'Beds dug' })
      expect(validateCase(c)).toEqual(['seed 2: flag kind must be question, done or note'])
    })

    it('refuses options on a done or note flag', () => {
      const c = withSeed({ op: 'flag', session: 'g1', kind: 'note', title: 'Frost tonight', options: ['Cover', 'Leave'] })
      expect(validateCase(c)).toEqual(['seed 2: flag options are only for a question'])
    })

    it('still needs a ref and options for a question', () => {
      const c = withSeed({ op: 'flag', session: 'g1', kind: 'question', title: 'Which soil?' })
      expect(validateCase(c)).toEqual(['seed 2: flag needs ref', 'seed 2: flag needs 2 to 4 options'])
    })

    it('refuses a close without a project', () => {
      const c = withSeed({ op: 'close' })
      expect(validateCase(c)).toEqual(['seed 2: close needs project'])
    })

    it('refuses a close of a project no session worked in before it', () => {
      const c = withSeed({ op: 'close', project: 'cellar' }, { op: 'status', session: 'c1', project: 'cellar', doing: 'Sorting jars' })
      expect(validateCase(c)).toEqual(['seed 2: close needs a session in cellar before it'])
    })

    it('refuses a flag or row in a project after its close', () => {
      const c = withSeed(
        { op: 'close', project: 'garden' },
        { op: 'row', session: 'g1', board: 'Spring plan', label: 'Clear the beds', status: 'done' },
      )
      expect(validateCase(c)).toEqual(['seed 3: row in garden comes after its close, which would reopen it'])
      const d = withSeed({ op: 'close', project: 'garden' })
      d.steps = [...d.steps, { do: 'seed', op: 'flag', session: 'g1', kind: 'note', title: 'Frost tonight' }]
      expect(validateCase(d)).toEqual(['step 4: seed flag in garden comes after its close, which would reopen it'])
    })

    it('refuses a second mesh', () => {
      const c = withSeed({ op: 'mesh' }, { op: 'mesh' })
      expect(validateCase(c)).toEqual(['seed 3: mesh is seeded once'])
    })
  })

  it('refuses a step limited to a view the case does not run', () => {
    const c = base()
    c.views = ['this-mac']
    c.steps = [
      { do: 'picture', name: 'a' },
      { do: 'picture', name: 'b' },
      { do: 'picture', name: 'c' },
      { do: 'picture', name: 'd' },
      { do: 'picture', name: 'e' },
      { do: 'picture', name: 'f', views: ['other-mac'] },
    ]
    expect(validateCase(c)).toEqual(['step 6: views must name views the case runs'])
  })

  it('refuses a count with no whole number in equals', () => {
    const c = base()
    c.steps = [
      { do: 'picture', name: 'a' },
      { do: 'picture', name: 'b' },
      { do: 'picture', name: 'c' },
      { do: 'picture', name: 'd' },
      { do: 'count', selector: '.nrow', equals: 1.5 },
    ]
    expect(validateCase(c)).toEqual(['step 5: count needs a whole number in equals'])
  })

  it('refuses a reply to a flag that was never seeded, and a ref no step can fill', () => {
    const c = base()
    c.seed.push({ op: 'reply', ref: 'nope', text: 'Loam' })
    c.steps[2] = { do: 'press', selector: '[data-card-id="{ghost}"]' }
    expect(validateCase(c)).toEqual(['seed 3: reply needs a flag with ref "nope" before it', 'step 3: unknown ref {ghost}'])
  })

  it('refuses a gone whose selector no earlier see, press or hover checked, naming the step', () => {
    const c = base()
    c.steps.push({ do: 'gone', selector: '.answered' })
    expect(validateCase(c)).toEqual(['step 4: gone needs an earlier see, press or hover of .answered in view this-mac, other-mac, guest'])
  })

  it('refuses a gone whose see comes after it', () => {
    const c = base()
    c.steps.push({ do: 'gone', selector: '.answered' }, { do: 'see', selector: '.answered' })
    expect(validateCase(c)).toEqual(['step 4: gone needs an earlier see, press or hover of .answered in view this-mac, other-mac, guest'])
  })

  it('does not take a count, or a see of another selector, for the earlier step', () => {
    const c = base()
    c.steps.push({ do: 'count', selector: '.answered', equals: 1 }, { do: 'see', selector: '.answered ' }, { do: 'gone', selector: '.answered' })
    expect(validateCase(c)).toEqual(['step 6: gone needs an earlier see, press or hover of .answered in view this-mac, other-mac, guest'])
  })

  it('accepts a step limited to a size, inside during too', () => {
    const c = base()
    c.steps.push(
      { do: 'see', selector: '.fold', sizes: ['1440x900'] },
      { do: 'still', selectors: ['.tab'], polls: 3, during: [{ do: 'press', selector: '.pop', sizes: ['1000x700'] }, { do: 'press', selector: '.tab' }] },
      { do: 'press', selector: '.both', sizes: ['1440x900', '1000x700'], views: ['this-mac'] },
    )
    expect(validateCase(c)).toEqual([])
  })

  it('refuses sizes that name no size the tool runs', () => {
    const c = base()
    c.steps.push({ do: 'see', selector: '.fold', sizes: ['800x600'] })
    expect(validateCase(c)).toEqual(['step 4: sizes must name 1440x900 or 1000x700'])
    c.steps[3] = { do: 'see', selector: '.fold', sizes: [] }
    expect(validateCase(c)).toEqual(['step 4: sizes must name 1440x900 or 1000x700'])
    c.steps[3] = { do: 'see', selector: '.fold', sizes: '1440x900' }
    expect(validateCase(c)).toEqual(['step 4: sizes must name 1440x900 or 1000x700'])
    c.steps[3] = { do: 'still', selectors: ['.tab'], polls: 3, during: [{ do: 'press', selector: '.pop', sizes: ['1x1'] }] }
    expect(validateCase(c)).toEqual(['step 4, during 1: sizes must name 1440x900 or 1000x700'])
  })

  it('a see limited by sizes does not count for a later gone', () => {
    const c = base()
    c.steps.push({ do: 'see', selector: '.x', sizes: ['1000x700'] }, { do: 'gone', selector: '.x' })
    expect(validateCase(c)).toEqual(['step 5: gone needs an earlier see, press or hover of .x in view this-mac, other-mac, guest'])
  })

  it('a press limited by sizes does not count for a later gone', () => {
    const c = base()
    c.steps.push({ do: 'press', selector: '.x', sizes: ['1000x700'] }, { do: 'gone', selector: '.x' })
    expect(validateCase(c)).toEqual(['step 5: gone needs an earlier see, press or hover of .x in view this-mac, other-mac, guest'])
  })

  it('a hover limited by sizes does not count for a later gone', () => {
    const c = base()
    c.steps.push({ do: 'hover', selector: '.x', sizes: ['1000x700'] }, { do: 'gone', selector: '.x' })
    expect(validateCase(c)).toEqual(['step 5: gone needs an earlier see, press or hover of .x in view this-mac, other-mac, guest'])
  })

  it('accepts a gone after a press or a see of the same selector, inside a still step too', () => {
    const c = base()
    c.steps.push({ do: 'gone', selector: '.tab' }, { do: 'see', selector: '.card' }, {
      do: 'still',
      selectors: ['.tab'],
      polls: 1,
      during: [{ do: 'press', selector: '.pill' }, { do: 'gone', selector: '.pill' }, { do: 'gone', selector: '.card' }],
    })
    expect(validateCase(c)).toEqual([])
  })

  it('accepts a hover step', () => {
    const c = base()
    c.steps.push({ do: 'hover', selector: '.tab' })
    expect(validateCase(c)).toEqual([])
  })

  it('refuses a hover step with no selector', () => {
    const c = base()
    c.steps.push({ do: 'hover' })
    expect(validateCase(c)).toContain('step 4: hover needs a selector')
  })

  it('accepts a gone after a hover of the same selector', () => {
    const c = base()
    c.steps.push({ do: 'hover', selector: '.card' }, { do: 'gone', selector: '.card' })
    expect(validateCase(c)).toEqual([])
  })

  it('names the during step of a gone whose selector nothing checked', () => {
    const c = base()
    c.steps.push({ do: 'still', selectors: ['.tab'], polls: 1, during: [{ do: 'press', selector: '.tab' }, { do: 'gone', selector: '.pill' }] })
    expect(validateCase(c)).toEqual(['step 4, during 2: gone needs an earlier see, press or hover of .pill in view this-mac, other-mac, guest'])
  })

  it('accepts colours and an allow table', () => {
    const c = base()
    c.allow = { pink: ['.dot'], project: ['.project-disc'] }
    c.steps.push({ do: 'measure', scope: 'main', checks: ['contrast', 'colours'] })
    expect(validateCase(c)).toEqual([])
  })

  it('refuses an allow that is not an object', () => {
    const c = base()
    c.allow = ['.dot']
    expect(validateCase(c)).toEqual(['allow: expected an object'])
  })

  it('refuses an allow family it does not know', () => {
    const c = base()
    c.allow = { teal: ['.dot'] }
    expect(validateCase(c)).toEqual(['allow: unknown family "teal"'])
  })

  it('refuses an allow family that is not a list', () => {
    const c = base()
    c.allow = { pink: '.dot' }
    expect(validateCase(c)).toEqual(['allow.pink: expected a list of selectors'])
  })

  it('refuses an empty selector in an allow list, counting from 1', () => {
    const c = base()
    c.allow = { pink: ['.dot', ' '] }
    expect(validateCase(c)).toEqual(['allow.pink 2: a selector is required'])
  })

  describe('a selector with a pseudo-element suffix', () => {
    const LIST = (at: string) => `${at}: a selector ending in ::before or ::after is one selector, not a list; write one selector per entry`
    const COLON = (at: string, which: string) => `${at}: a selector ending in :${which} with one colon matches nothing; write ::${which}`

    it('refuses a list ending in a suffix in every place that reads the suffix', () => {
      const c = base()
      c.allow = { pink: ['.chip, .dot::after'] }
      c.marks = ['.a, .b::before']
      c.exceptions = { contrast: [{ selector: '.a, .b::after', reason: 'r' }], colours: [{ selector: '.a, .b::before', reason: 'r' }] }
      c.pairs = [{ a: '.p1, .p2::after', b: '.pink, .p3::before', normal: 12, simulated: 6 }]
      expect(validateCase(c)).toEqual([
        LIST('marks 1'),
        LIST('allow.pink 1'),
        LIST('pairs 1 a'),
        LIST('pairs 1 b'),
        LIST('exceptions.contrast 1'),
        LIST('exceptions.colours 1'),
      ])
    })

    it('refuses a single-colon :before or :after in every place that reads the suffix', () => {
      const c = base()
      c.allow = { green: ['.dot:after'] }
      c.marks = ['.a:before']
      c.exceptions = { contrast: [{ selector: '.a:AFTER', reason: 'r' }], colours: [{ selector: '.a:before ', reason: 'r' }] }
      c.pairs = [{ a: '.p1:after', b: '.p2:before', normal: 12, simulated: 6 }]
      expect(validateCase(c)).toEqual([
        COLON('marks 1', 'before'),
        COLON('allow.green 1', 'after'),
        COLON('pairs 1 a', 'after'),
        COLON('pairs 1 b', 'before'),
        COLON('exceptions.contrast 1', 'after'),
        COLON('exceptions.colours 1', 'before'),
      ])
    })

    it('accepts a lone suffix, a list with no suffix, and a comma inside parentheses, brackets or quotes', () => {
      const c = base()
      c.allow = { pink: ['.a::after', '.a, .b', ':is(.a, .b)::after', '[data-x="a,b"]::before', ".a[title='x, y']::after", ':not(.a, .b)::before'] }
      c.marks = ['.a::before', '.a, .b']
      c.exceptions = { contrast: [{ selector: ':is(.a, .b)::after', reason: 'r' }], colours: [{ selector: '.a, .b', reason: 'r' }] }
      c.pairs = [{ a: '.p1::after', b: ':is(.p2, .p3)::before', normal: 12, simulated: 6 }]
      expect(validateCase(c)).toEqual([])
    })
  })

  it('accepts a colours exception with a reason, and refuses one without', () => {
    const c = base()
    c.exceptions = { colours: [{ selector: '.logo', reason: 'The app icon keeps its own colours.' }] }
    expect(validateCase(c)).toEqual([])
    c.exceptions = { colours: [{ selector: '.logo' }] }
    expect(validateCase(c)).toEqual(['exceptions.colours 1: a reason is required'])
  })

  it('accepts cvd with pairs and a cvd exception', () => {
    const c = base()
    c.pairs = [{ a: '.p1', b: '.pink', normal: 12, simulated: 6 }]
    c.exceptions = { cvd: [{ a: '.p1', b: '.pink', reason: 'Carried by letters and dots.', themes: ['dark'] }, { a: '.a', b: '.b', reason: 'Both themes.' }] }
    c.steps.push({ do: 'measure', scope: 'main', checks: ['cvd'] })
    expect(validateCase(c)).toEqual([])
  })

  it('refuses a cvd check in a case with no pairs', () => {
    const c = base()
    c.steps.push({ do: 'measure', scope: 'main', checks: ['cvd'] })
    expect(validateCase(c)).toEqual(['step 4: cvd needs pairs in the case'])
    c.pairs = []
    expect(validateCase(c)).toEqual(['step 4: cvd needs pairs in the case'])
  })

  it('refuses a cvd check while the pointer may still be on a hovered element', () => {
    const c = base()
    c.pairs = [{ a: '.p1', b: '.pink', normal: 12, simulated: 6 }]
    c.steps.push({ do: 'hover', selector: '.tab' }, { do: 'measure', scope: 'main', checks: ['contrast', 'cvd'] })
    expect(validateCase(c)).toEqual(['step 5: cvd needs the pointer at rest; press something after the hover first'])
    // a check that is still judged after a hover is accepted
    c.steps[4] = { do: 'measure', scope: 'main', checks: ['contrast', 'colours'] }
    expect(validateCase(c)).toEqual([])
    // a press puts the pointer back at rest
    c.steps[4] = { do: 'press', selector: '.tab' }
    c.steps.push({ do: 'measure', scope: 'main', checks: ['cvd'] })
    expect(validateCase(c)).toEqual([])
  })

  it('tracks the hover by view, inside a still step too', () => {
    const c = base()
    c.pairs = [{ a: '.p1', b: '.pink', normal: 12, simulated: 6 }]
    // a hover in guest only leaves the pointer at rest in the other views
    c.steps.push({ do: 'hover', selector: '.tab', views: ['guest'] })
    c.steps.push({ do: 'measure', scope: 'main', checks: ['cvd'], views: ['this-mac'] })
    expect(validateCase(c)).toEqual([])
    c.steps.push({ do: 'measure', scope: 'main', checks: ['cvd'] })
    expect(validateCase(c)).toEqual(['step 6: cvd needs the pointer at rest; press something after the hover first'])
    // a hover inside during carries on after the still step
    const d = base()
    d.pairs = [{ a: '.p1', b: '.pink', normal: 12, simulated: 6 }]
    d.steps.push({ do: 'still', selectors: ['.nrow'], polls: 1, during: [{ do: 'press', selector: '.tab' }, { do: 'hover', selector: '.tab' }] })
    d.steps.push({ do: 'measure', scope: 'main', checks: ['cvd'] })
    expect(validateCase(d)).toEqual(['step 5: cvd needs the pointer at rest; press something after the hover first'])
  })

  it('refuses pairs that are not a list, or a pair that is incomplete', () => {
    const c = base()
    c.pairs = { a: '.p1' }
    expect(validateCase(c)).toEqual(['pairs: expected a list'])
    c.pairs = [{ a: '.p1', normal: 12, simulated: 6 }]
    expect(validateCase(c)).toEqual(['pairs 1: a and b are required'])
    c.pairs = [{ a: '.p1', b: ' ', normal: 12, simulated: 6 }]
    expect(validateCase(c)).toEqual(['pairs 1: a and b are required'])
    c.pairs = [{ a: '.p1', b: '.p2', normal: 12, simulated: 0 }]
    expect(validateCase(c)).toEqual(['pairs 1: normal and simulated must be numbers above 0'])
    c.pairs = [{ a: '.p1', b: '.p2', normal: '12', simulated: 6 }]
    expect(validateCase(c)).toEqual(['pairs 1: normal and simulated must be numbers above 0'])
    c.pairs = [{ a: '.p1', b: '.p2', normal: Infinity, simulated: 6 }]
    expect(validateCase(c)).toEqual(['pairs 1: normal and simulated must be numbers above 0'])
    c.pairs = [{ a: '.p1', b: '.p2', normal: 12, simulated: Infinity }]
    expect(validateCase(c)).toEqual(['pairs 1: normal and simulated must be numbers above 0'])
  })

  it('refuses a cvd exception without both selectors, a reason, or known themes', () => {
    const c = base()
    c.exceptions = { cvd: [{ a: '.p1', reason: 'x' }] }
    expect(validateCase(c)).toEqual(['exceptions.cvd 1: a and b are required'])
    c.exceptions = { cvd: [{ a: '.p1', b: '.p2' }] }
    expect(validateCase(c)).toEqual(['exceptions.cvd 1: a reason is required'])
    c.exceptions = { cvd: [{ a: '.p1', b: '.p2', reason: 'x', themes: ['dim'] }] }
    expect(validateCase(c)).toEqual(['exceptions.cvd 1: themes must name dark or light'])
    c.exceptions = { cvd: [{ a: '.p1', b: '.p2', reason: 'x', themes: [] }] }
    expect(validateCase(c)).toEqual(['exceptions.cvd 1: themes must name dark or light'])
  })

  it('accepts a picture vision and refuses one it does not know', () => {
    const c = base()
    c.steps.push({ do: 'picture', name: 'deutan', vision: 'deuteranopia' }, { do: 'picture', name: 'protan', vision: 'protanopia' })
    expect(validateCase(c)).toEqual([])
    c.steps.push({ do: 'picture', name: 'tri', vision: 'tritanopia' })
    expect(validateCase(c)).toEqual(['step 6: picture vision must be protanopia or deuteranopia'])
  })

  it('refuses something that is not an object, and an unknown key', () => {
    expect(validateCase(null)).toEqual(['a case must be an object'])
    const c = base()
    c.stpes = []
    expect(validateCase(c)).toEqual(['unknown key "stpes"'])
  })
})

describe('a page case', () => {
  /** The offline page in the other-mac view, as the live test runs it; each test breaks one thing in a copy. */
  function pageCase(): Record<string, any> {
    return {
      name: 'offline-page',
      about: 'The page the hub view shows when studio does not answer.',
      page: 'electron/remote-offline.html',
      views: ['other-mac'],
      seed: [],
      steps: [{ do: 'picture', name: 'start' }, { do: 'see', selector: '#title' }],
    }
  }
  const PATH_MESSAGE = 'page: expected a repository path to an .html file'

  it('accepts a page case', () => {
    expect(validateCase(pageCase())).toEqual([])
  })

  it('refuses a page path that leaves the repository', () => {
    for (const page of ['electron/../../x.html', '../x.html']) {
      expect(validateCase({ ...pageCase(), page }), page).toEqual([PATH_MESSAGE])
    }
  })

  it('refuses an absolute page path', () => {
    expect(validateCase({ ...pageCase(), page: '/Users/owner/x.html' })).toEqual([PATH_MESSAGE])
  })

  it('refuses a page that is not html', () => {
    expect(validateCase({ ...pageCase(), page: 'electron/remote-offline.css' })).toEqual([PATH_MESSAGE])
  })

  it('refuses a page path with a backslash or that is not text', () => {
    expect(validateCase({ ...pageCase(), page: 'electron\\remote-offline.html' })).toEqual([PATH_MESSAGE])
    expect(validateCase({ ...pageCase(), page: 7 })).toEqual([PATH_MESSAGE])
  })

  it('refuses seeds, storage, other views and polls in a page case', () => {
    const seeded = pageCase()
    seeded.seed = [{ op: 'status', session: 'g1', project: 'garden', doing: 'Weeding' }]
    expect(validateCase(seeded)).toEqual(['page: a page case seeds nothing'])
    expect(validateCase({ ...pageCase(), storage: { 'agent-inbox-motion': 'full' } })).toEqual(['page: a page case sets no storage'])
    expect(validateCase({ ...pageCase(), views: ['other-mac', 'guest'] })).toEqual(['page: a page case runs only the other-mac view'])
    expect(validateCase({ ...pageCase(), views: ['this-mac'] })).toEqual(['page: a page case runs only the other-mac view'])
    const everyView = pageCase()
    delete everyView.views
    expect(validateCase(everyView)).toEqual(['page: a page case runs only the other-mac view'])
    const waits = pageCase()
    waits.steps.push({ do: 'wait', polls: 1 })
    expect(validateCase(waits)).toEqual(["step 3: wait needs the app's polls, which a page case does not have"])
    const holds = pageCase()
    holds.steps.push({ do: 'still', selectors: ['#title'], polls: 1, during: [{ do: 'press', selector: '#retry' }] })
    expect(validateCase(holds)).toEqual(["step 3: still needs the app's polls, which a page case does not have"])
    const seeds = pageCase()
    seeds.steps.push({ do: 'seed', op: 'status', session: 'g1', project: 'garden', doing: 'Weeding' })
    expect(validateCase(seeds)).toEqual(["step 3: seed needs the app's polls, which a page case does not have"])
  })
})

describe('expandCase', () => {
  const c = base() as Case

  it('gives every view, theme and size in order, views first', () => {
    expect(expandCase(c).map((x) => x.id)).toEqual(['this-mac', 'other-mac', 'guest'].flatMap((view) => [
      `small-${view}-dark-1440x900`,
      `small-${view}-dark-1000x700`,
      `small-${view}-light-1440x900`,
      `small-${view}-light-1000x700`,
    ]))
  })

  it('gives only the views a case names', () => {
    expect(expandCase({ ...c, views: ['guest'] }).map((x) => x.id)).toEqual([
      'small-guest-dark-1440x900',
      'small-guest-dark-1000x700',
      'small-guest-light-1440x900',
      'small-guest-light-1000x700',
    ])
  })

  it('carries the parts of each combination', () => {
    expect(expandCase(c)[1]).toEqual({ case: c, view: 'this-mac', theme: 'dark', width: 1000, height: 700, id: 'small-this-mac-dark-1000x700' })
  })

  it('a theme filter keeps two in each view', () => {
    expect(expandCase(c, { themes: ['light'] }).map((x) => x.id)).toEqual(['this-mac', 'other-mac', 'guest'].flatMap((view) => [
      `small-${view}-light-1440x900`,
      `small-${view}-light-1000x700`,
    ]))
  })

  it('a size filter and a view filter narrow it further', () => {
    expect(expandCase(c, { sizes: [[1000, 700]], views: ['this-mac'] }).map((x) => x.id)).toEqual([
      'small-this-mac-dark-1000x700',
      'small-this-mac-light-1000x700',
    ])
  })
})

describe('stepsFor', () => {
  it('drops a step limited to another view, inside during too', () => {
    const c = base() as Case
    ;(c as any).steps = [
      { do: 'picture', name: 'both' },
      { do: 'picture', name: 'other-only', views: ['other-mac'] },
      {
        do: 'still',
        selectors: ['.tab'],
        polls: 3,
        during: [
          { do: 'press', selector: '.a' },
          { do: 'press', selector: '.b', views: ['other-mac'] },
          { do: 'press', selector: '.c', views: ['this-mac', 'other-mac'] },
        ],
      },
    ]
    const steps = stepsFor(c, 'this-mac')
    expect(steps.map((s) => s.do)).toEqual(['picture', 'still'])
    expect((steps[1] as any).during.map((s: any) => s.selector)).toEqual(['.a', '.c'])
    // the case itself is left alone
    expect((c.steps[2] as any).during).toHaveLength(3)
  })
})

describe('stepsFor by size', () => {
  const sized = () => {
    const c = base() as Case
    ;(c as any).steps = [
      { do: 'picture', name: 'both' },
      { do: 'press', selector: '.fold', sizes: ['1440x900'] },
      {
        do: 'still',
        selectors: ['.tab'],
        polls: 3,
        during: [
          { do: 'press', selector: '.a' },
          { do: 'press', selector: '.b', sizes: ['1000x700'] },
          { do: 'press', selector: '.c', sizes: ['1440x900'], views: ['other-mac'] },
        ],
      },
    ]
    return c
  }

  it('drops a step limited to another size, inside during too', () => {
    const c = sized()
    const wide = stepsFor(c, 'this-mac', '1440x900')
    expect(wide.map((s) => s.do)).toEqual(['picture', 'press', 'still'])
    expect((wide[2] as any).during.map((s: any) => s.selector)).toEqual(['.a'])
    const small = stepsFor(c, 'other-mac', '1000x700')
    expect(small.map((s) => s.do)).toEqual(['picture', 'still'])
    expect((small[1] as any).during.map((s: any) => s.selector)).toEqual(['.a', '.b'])
    expect((c.steps[2] as any).during).toHaveLength(3)
  })

  it("keeps every size's steps when no size is given", () => {
    const steps = stepsFor(sized(), 'other-mac')
    expect(steps.map((s) => s.do)).toEqual(['picture', 'press', 'still'])
    expect((steps[2] as any).during.map((s: any) => s.selector)).toEqual(['.a', '.b', '.c'])
  })
})

describe('fill', () => {
  it('replaces refs and refuses an unknown one', () => {
    expect(fill('.nrow[data-card-id="{soil}"] .{soil}', { soil: 'abc' })).toBe('.nrow[data-card-id="abc"] .abc')
    expect(() => fill('{missing}', { soil: 'abc' })).toThrow('unknown ref {missing}')
  })

  it('leaves text with no braces alone', () => {
    expect(fill('.tab[data-tab="dashboard"]', {})).toBe('.tab[data-tab="dashboard"]')
  })
})

describe('loadCase', () => {
  it('throws the file and the first problem', () => {
    const file = join(scratchDir('look-cases-'), 'bad.json')
    writeFileSync(file, JSON.stringify({ ...base(), name: 'NO' }))
    expect(() => loadCase(file)).toThrow(`${file}: name: expected 1 to 40 of a-z, 0-9 and -`)
  })

  it('throws the file and a parse error for text that is not JSON', () => {
    const file = join(scratchDir('look-cases-'), 'broken.json')
    writeFileSync(file, '{ not json')
    expect(() => loadCase(file)).toThrow(`${file}: `)
  })
})

describe('home-today.json', () => {
  const KITCHEN = '#dashboard [data-session-card][aria-label*=" in kitchen"]'
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'home-today.json')

  it('validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expandCase gives twelve combinations for home-today', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(['this-mac', 'other-mac', 'guest'].flatMap((view) => [
      `home-today-${view}-dark-1440x900`,
      `home-today-${view}-dark-1000x700`,
      `home-today-${view}-light-1440x900`,
      `home-today-${view}-light-1000x700`,
    ]))
  })

  it('checks the guest mark only in guest and the hub\'s name only in other-mac', () => {
    const c = loadCase(file)
    const sees = (view: 'this-mac' | 'other-mac' | 'guest') => stepsFor(c, view).filter((s) => s.do === 'see').map((s) => s.selector)
    const answered = '#needsYouList .nrow.answered[data-card-id="{soil}"]'
    // and, in every view, the board row's Details and More open
    const open = ['details.card-context[open]', 'details.disposition-menu[open]'].map((d) => `#needsYouList .nrow.nrow-row .nrow-card ${d}`)
    expect(sees('this-mac')).toEqual([answered, KITCHEN, ...open])
    expect(sees('guest')).toEqual([answered, 'html[data-guest]', ...open])
    expect(sees('other-mac')).toEqual([answered, '.brand-copy small', KITCHEN, ...open])
    expect(stepsFor(c, 'other-mac').find((s) => s.do === 'see' && s.selector === '.brand-copy small'))
      .toMatchObject({ text: 'studio\u2019s Inbox', exact: true })
  })

  it('counts the asks by their item class, so the board row (nrow-row) is not counted', () => {
    const steps = loadCase(file).steps as Array<{ do: string; selector?: string; equals?: number }>
    const count = steps.find((step) => step.do === 'count')
    expect(count).toEqual({ do: 'count', selector: '#needsYouList .nrow.nrow-item', equals: 3 })
  })

  it('proves a guest sees no kitchen card by the selector the owner\'s views see one with', () => {
    const c = loadCase(file)
    const counts = (view: 'this-mac' | 'other-mac' | 'guest') => stepsFor(c, view).filter((s) => s.do === 'count' && s.selector === KITCHEN)
    expect(counts('guest')).toEqual([{ do: 'count', selector: KITCHEN, equals: 0, views: ['guest'] }])
    expect(counts('this-mac')).toEqual([])
    expect(counts('other-mac')).toEqual([])
  })

  it('gives each ask its own next step, so their rows are told apart in pictures', () => {
    const flags = loadCase(file).seed.filter((op) => op.op === 'flag')
    const steps = flags.map((op) => (op.op === 'flag' ? op.next_step : undefined))
    expect(steps.every((step) => typeof step === 'string')).toBe(true)
    expect(new Set(steps).size).toBe(flags.length)
    expect(flags).toHaveLength(3)
  })

  it('opens each disclosure of the board row\'s card with a press, takes its picture and measures it', () => {
    const steps = loadCase(file).steps as Array<{ do: string; selector?: string; name?: string; scope?: string }>
    const at = steps.findIndex((s) => s.do === 'picture' && s.name === 'answered')
    expect(steps.slice(at + 1).map((s) => s.do + (s.name ? ` ${s.name}` : ''))).toEqual([
      'press', 'press', 'see', 'picture details', 'measure', 'press', 'count', 'press', 'key', 'see', 'picture more', 'measure',
      'press', 'count', 'hover', 'picture hover', 'measure',
    ])
  })

  it('proves each disclosure is open before its picture and measure, and Details closed again before More', () => {
    // the measure scope is the whole card, whose own text and controls are always shown, so a measure alone
    // passes on a card whose disclosure never opened; the card itself is removed when it closes
    const card = '#needsYouList .nrow.nrow-row .nrow-card'
    const steps = loadCase(file).steps as Array<{ do: string; selector?: string; name?: string; equals?: number; views?: string[] }>
    const at = steps.findIndex((s) => s.do === 'picture' && s.name === 'answered')
    const checks = steps.slice(at + 1).filter((s) => s.do === 'see' || s.do === 'count')
    expect(checks).toEqual([
      { do: 'see', selector: `${card} details.card-context[open]` },
      { do: 'count', selector: `${card} details.card-context[open]`, equals: 0 },
      { do: 'see', selector: `${card} details.disposition-menu[open]` },
      { do: 'count', selector: `${card} details.disposition-menu[open]`, equals: 0 },
    ])
    const before = (name: string) => steps[steps.findIndex((s) => s.do === 'picture' && s.name === name) - 1]
    expect(before('details')).toBe(checks[0])
    expect(before('more')).toBe(checks[2])
  })

  it('measures the whole page first', () => {
    const steps = loadCase(file).steps as Array<{ do: string; scope?: string }>
    expect(steps.find((s) => s.do === 'measure')?.scope).toBe('body')
  })

  it('hovers a plain answer after closing More, and measures its contrast', () => {
    const card = '#needsYouList .nrow.nrow-row .nrow-card'
    const steps = loadCase(file).steps as Array<{ do: string; selector?: string; scope?: string; checks?: string[] }>
    const hover = steps.filter((s) => s.do === 'hover')
    expect(hover).toEqual([{ do: 'hover', selector: `${card} .opt-pill:not(.rec)` }])
    expect(steps.at(-1)).toEqual({ do: 'measure', scope: card, checks: ['contrast'] })
  })
})
