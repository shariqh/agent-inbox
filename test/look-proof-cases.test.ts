// test/look-proof-cases.test.ts: the proof tool's cases as data (scripts/look-proof/cases.mjs):
// the validator's exact messages, the combinations a case expands to, and each case file's own shape.
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { expandCase, fill, loadCase, stepsFor, validateCase } from '../scripts/look-proof/cases.mjs'
import type { Case } from '../scripts/look-proof/cases.mjs'
import { planStepStates } from '../public/lanes.js'
import { peopleOf } from '../public/people.js'
import { macFolderOf } from './look-proof-findings.js'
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

  it('refuses a still step with no press, no hover and no seed in during', () => {
    const c = base()
    c.steps[2] = { do: 'still', selectors: ['.tab'], polls: 3, during: [{ do: 'wait', polls: 1 }] }
    expect(validateCase(c)).toEqual(['step 3: a still step needs a press, a hover or a seed in during'])
  })

  it('accepts a still step with a hover in during: boxes that must not move while the pointer rests on something', () => {
    const c = base()
    c.steps[2] = { do: 'still', selectors: ['.tab'], polls: 1, during: [{ do: 'hover', selector: '.tab' }] }
    expect(validateCase(c)).toEqual([])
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

  it('accepts an answer with a detail under it, and refuses one with no label, an empty detail or another key', () => {
    const c = base()
    c.seed[1].options = [{ label: 'Loam', detail: 'Drains well.' }, 'Compost']
    expect(validateCase(c)).toEqual([])
    for (const bad of [{ detail: 'Drains well.' }, { label: 'Loam', detail: '' }, { label: 'Loam', detail: 'Drains well.', recommended: true }]) {
      c.seed[1].options = [bad, 'Compost']
      expect(validateCase(c), JSON.stringify(bad)).toEqual(['seed 2: flag needs 2 to 4 options'])
    }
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

    it('refuses an action_owner that is not decision, approval or task', () => {
      const c = withSeed(row('Clear', { options: ['A', 'B'], action_owner: 'owner' }))
      expect(validateCase(c)).toEqual(['seed 2: row action_owner must be decision, approval or task'])
    })

    it('takes a blocked task row with no options', () => {
      expect(validateCase(withSeed(row('Water the beds', { action_owner: 'task' })))).toEqual([])
    })

    it('refuses options on a task row', () => {
      const c = withSeed(row('Water the beds', { action_owner: 'task', options: ['Now', 'Later'] }))
      expect(validateCase(c)).toEqual(['seed 2: a task row takes no options'])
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

    it('accepts an outcome on a done flag, and refuses one on a question or a note, or one that is not text', () => {
      expect(validateCase(withSeed({ op: 'flag', session: 'g1', kind: 'done', title: 'Beds dug', outcome: 'All four beds are dug.' }))).toEqual([])
      expect(validateCase(withSeed({ op: 'flag', session: 'g1', kind: 'note', title: 'Frost tonight', outcome: 'Covered.' })))
        .toEqual(['seed 2: flag outcome is text, and only for a done flag'])
      expect(validateCase(withSeed({ op: 'flag', session: 'g1', ref: 'beds', title: 'Dig the beds?', options: ['Yes', 'No'], outcome: 'Dug.' })))
        .toEqual(['seed 2: flag outcome is text, and only for a done flag'])
      expect(validateCase(withSeed({ op: 'flag', session: 'g1', kind: 'done', title: 'Beds dug', outcome: ' ' })))
        .toEqual(['seed 2: flag outcome is text, and only for a done flag'])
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

  // release 7: a session's work folder made a git checkout, a picture written into it, and a picture picked
  describe('project pictures: git, file and pick', () => {
    const withSeed = (...ops: Record<string, unknown>[]) => {
      const c = base()
      c.seed = [...ops, ...c.seed]
      return c
    }

    it('accepts a git session, a file of each kind in its folder and a pick', () => {
      const c = withSeed(
        { op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', git: true },
        { op: 'file', session: 'k1', path: 'public/favicon.svg', picture: 'svg' },
        { op: 'file', session: 'k1', path: 'icon.png', picture: 'png', bytes: 102400 },
        { op: 'file', session: 'k1', path: 'favicon.ico', picture: 'ico' },
        { op: 'pick', project: 'kitchen' },
        { op: 'pick', project: 'orchard' },
        { op: 'icons' },
      )
      expect(validateCase(c)).toEqual([])
    })

    it('refuses git that is not true or false', () => {
      expect(validateCase(withSeed({ op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', git: 'yes' })))
        .toEqual(['seed 1: status git must be true or false'])
    })

    it('refuses a file before its session, outside its folder, of an unknown kind or with a size out of range', () => {
      const k1 = { op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking' }
      expect(validateCase(withSeed({ op: 'file', session: 'k1', path: 'icon.svg', picture: 'svg' }, k1)))
        .toEqual(['seed 1: session "k1" has no status before it'])
      for (const path of ['/icon.svg', '../icon.svg', 'public/../../icon.svg', '.git/icon.svg', 'public\\icon.svg', 'icon.svg/', '']) {
        expect({ path, problems: validateCase(withSeed(k1, { op: 'file', session: 'k1', path, picture: 'svg' })) })
          .toEqual({ path, problems: ['seed 2: file path must be a relative path inside the work folder, with no hidden or .. segment'] })
      }
      expect(validateCase(withSeed(k1, { op: 'file', session: 'k1', path: 'icon.gif', picture: 'gif' })))
        .toEqual(['seed 2: file picture must be svg, png or ico'])
      for (const bytes of [0, 1.5, 300_001]) {
        expect({ bytes, problems: validateCase(withSeed(k1, { op: 'file', session: 'k1', path: 'icon.png', picture: 'png', bytes })) })
          .toEqual({ bytes, problems: ['seed 2: file bytes must be a whole number from 1 to 300000'] })
      }
    })

    it('refuses a pick without a project', () => {
      expect(validateCase(withSeed({ op: 'pick' }))).toEqual(['seed 1: pick needs project'])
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

  it('accepts a writes step and a fit step, and refuses writes with no whole number in equals', () => {
    const c = base()
    c.steps = [{ do: 'writes', equals: 0 }, { do: 'fit' }, { do: 'writes' }, { do: 'writes', equals: 1.5 }, { do: 'writes', equals: -1 },
      { do: 'fit', views: ['guest'], sizes: ['1000x700'] }]
    expect(validateCase(c)).toEqual(['step 3: writes needs a whole number in equals', 'step 4: writes needs a whole number in equals',
      'step 5: writes needs a whole number in equals'])
  })

  it('refuses a fit inside a still step, and takes a writes step there', () => {
    const c = base()
    c.steps = [{ do: 'still', selectors: ['.nrow'], polls: 1, during: [{ do: 'press', selector: '.tab' }, { do: 'fit' }, { do: 'writes', equals: 0 }] }]
    expect(validateCase(c)).toEqual(['step 1, during 2: fit cannot run inside a still step: it changes the window'])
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

  it('accepts a scroll step and refuses one with no selector or a dy that is 0 or not whole', () => {
    const c = base()
    c.steps = [{ do: 'scroll', dy: 40 }, { do: 'scroll', selector: '#rail', dy: 0 }, { do: 'scroll', selector: '#rail', dy: 1.5 }, { do: 'scroll', selector: '#rail', dy: -40 }]
    expect(validateCase(c)).toEqual(['step 1: scroll needs a selector',
      'step 2: scroll needs a whole number of pixels in dy, not 0', 'step 3: scroll needs a whole number of pixels in dy, not 0'])
  })

  it('takes a scroll as the earlier check a gone needs, and as putting the pointer back at rest', () => {
    const c = base()
    c.pairs = [{ a: '.p1', b: '.p2', normal: 10, simulated: 6 }]
    c.steps = [{ do: 'hover', selector: '.tab' }, { do: 'scroll', selector: '#rail', dy: 40 }, { do: 'gone', selector: '#rail' },
      { do: 'measure', scope: 'body', checks: ['cvd'] }]
    expect(validateCase(c)).toEqual([])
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

  it('takes the case\'s own sizes, 1280x800 among them, and limits a step to those', () => {
    const c = base()
    c.sizes = ['1440x900', '1280x800', '1000x700']
    c.steps.push({ do: 'see', selector: '.fold', sizes: ['1280x800'] })
    expect(validateCase(c)).toEqual([])
    c.sizes = ['1440x900']
    expect(validateCase(c)).toEqual(['step 4: sizes must name 1440x900'])
    delete c.sizes
    expect(validateCase(c)).toEqual(['step 4: sizes must name 1440x900 or 1000x700'])
  })

  it('refuses case sizes that name no size the tool has, or name one twice', () => {
    const c = base()
    for (const sizes of [['800x600'], [], '1280x800', ['1280x800', '1280x800']]) {
      c.sizes = sizes
      expect(validateCase(c), JSON.stringify(sizes)).toEqual(['sizes: expected one or more of 1440x900, 1280x800 and 1000x700, each once'])
    }
  })

  it('takes a reload, which a still step cannot hold and a page case does not have', () => {
    const c = base()
    c.steps.push({ do: 'reload' })
    expect(validateCase(c)).toEqual([])
    c.steps[3] = { do: 'still', selectors: ['.tab'], polls: 3, during: [{ do: 'press', selector: '.tab' }, { do: 'reload' }] }
    expect(validateCase(c)).toEqual(['step 4, during 2: reload cannot run inside a still step: it loads the page again'])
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

  it('keeps the hover after a press limited by size, which leaves the pointer on it at the other size', () => {
    const c = base()
    c.pairs = [{ a: '.p1', b: '.pink', normal: 12, simulated: 6 }]
    c.steps.push({ do: 'hover', selector: '.tab' }, { do: 'press', selector: '.tab', sizes: ['1440x900'] }, { do: 'measure', scope: 'main', checks: ['cvd'] })
    expect(validateCase(c)).toEqual(['step 6: cvd needs the pointer at rest; press something after the hover first'])
    // a press at every size puts the pointer back at rest
    c.steps[4] = { do: 'press', selector: '.tab' }
    expect(validateCase(c)).toEqual([])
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

  // release 5: each bad status goes on a third seed, since a status with a problem registers no session and the flag
  // on g1 would then fail too
  it('checks status detail, children and done, and wants doing unless done (release 5, P1)', () => {
    let c = base(); c.seed.push({ op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', detail: 3 })
    expect(validateCase(c)).toEqual(['seed 3: status detail must be text'])
    c = base(); c.seed.push({ op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', children: [{ name: '', doing: 'x' }] })
    expect(validateCase(c)).toEqual(['seed 3: status children must be 1 to 32 of { name, doing, state }'])
    c = base(); c.seed.push({ op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', children: [] })
    expect(validateCase(c)).toEqual(['seed 3: status children must be 1 to 32 of { name, doing, state }'])
    const helper = { name: 'helper', doing: 'Raking' }
    c = base(); c.seed.push({ op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', children: Array(33).fill(helper) })
    expect(validateCase(c)).toEqual(['seed 3: status children must be 1 to 32 of { name, doing, state }'])
    c = base(); c.seed.push({ op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', children: Array(32).fill(helper) })
    expect(validateCase(c)).toEqual([])
    c = base(); c.seed.push({ op: 'status', session: 'k1', project: 'kitchen', doing: 'Baking', done: 'yes' })
    expect(validateCase(c)).toEqual(['seed 3: status done must be true or false'])
    c = base(); c.seed.push({ op: 'status', session: 'k1', project: 'kitchen' })
    expect(validateCase(c)).toEqual(['seed 3: status needs doing unless done is true'])
    c = base(); c.seed.push({ op: 'status', session: 'g1', project: 'garden', done: true })
    expect(validateCase(c)).toEqual([])
  })

  it('checks age silent (release 5, P1)', () => {
    const c = base()
    c.seed.push({ op: 'age', session: 'g1', minutes: 5, silent: 1 })
    expect(validateCase(c)).toEqual(['seed 3: age silent must be true or false'])
    c.seed[2].silent = true
    expect(validateCase(c)).toEqual([])
  })

  it('checks a readback step (release 5, P2)', () => {
    const c = base()
    c.steps[1] = { do: 'readback', mode: 'tiles' }
    expect(validateCase(c)).toEqual(['step 2: readback mode must be strip, pills, rails or figures'])
    c.steps[1] = { do: 'readback', mode: 'pills' }
    expect(validateCase(c)).toEqual([])
    c.steps[1] = { do: 'readback', mode: 'strip', selector: '' }
    expect(validateCase(c)).toEqual(['step 2: readback selector must be text'])
    c.steps[1] = { do: 'readback', mode: 'strip' }
    expect(validateCase(c)).toEqual([])
  })

  it('checks past and message (release 5, P1)', () => {
    const c = base()
    c.seed.push({ op: 'past', session: 'attic-old', project: 'attic', doing: 'Boxing the books', ago: 43_201, minutes: 90 })
    expect(validateCase(c)).toEqual(['seed 3: past ago must be 1 to 43200'])
    c.seed[2] = { op: 'past', session: 'attic-old', project: 'attic', doing: 'Boxing the books', ago: 2880, minutes: 601 }
    expect(validateCase(c)).toEqual(['seed 3: past minutes must be 1 to 600'])
    c.seed[2] = { op: 'past', session: 'g1', project: 'attic', doing: 'Boxing the books', ago: 2880, minutes: 90 }
    expect(validateCase(c)).toEqual(['seed 3: past session "g1" is a seeded session'])
    c.seed[2] = { op: 'past', session: 'attic-old', project: 'attic', doing: 'Boxing the books', ago: 2880, minutes: 90, agent: 'other' }
    expect(validateCase(c)).toEqual(['seed 3: past agent must be claude-code or copilot or opencode'])
    c.seed[2] = { op: 'past', session: 'attic-old', project: 'attic', doing: 'Boxing the books', ago: 2880, minutes: 90 }
    expect(validateCase(c)).toEqual([])
    c.seed.push({ op: 'message', session: 'zz', text: 'Check the hose' })
    expect(validateCase(c)).toEqual(['seed 4: session "zz" has no status before it'])
    c.seed[3] = { op: 'message', session: 'g1', text: '' }
    expect(validateCase(c)).toEqual(['seed 4: message needs text'])
  })

  it('checks back: one thing moved, inside the window, after what made it (C106)', () => {
    const c = base()
    c.seed.push(
      { op: 'flag', session: 'g1', ref: 'hose', title: 'Fix the hose?', options: ['Yes', 'No'] },
      { op: 'reply', ref: 'hose', text: 'Yes' },
      { op: 'message', session: 'g1', text: 'Check the hose' },
      { op: 'row', session: 'g1', board: 'Spring plan', label: 'Pick the seeds', options: ['Tomatoes', 'Beans'] },
      { op: 'back', ref: 'soil', minutes: 9 },
      { op: 'back', ref: 'hose', minutes: 7, answered: 4 },
      { op: 'back', session: 'g1', message: 'Check the hose', minutes: 6 },
      { op: 'back', session: 'g1', board: 'Spring plan', label: 'Pick the seeds', minutes: 16 },
    )
    expect(validateCase(c)).toEqual([])
    const at = (op: Record<string, unknown>) => {
      const d = base()
      d.seed.push({ op: 'flag', session: 'g1', ref: 'hose', title: 'Fix the hose?', options: ['Yes', 'No'] }, { op: 'back', ...op })
      return validateCase(d)
    }
    expect(at({ ref: 'soil', minutes: 30 })).toEqual(['seed 4: back minutes must be 1 to 29'])
    expect(at({ ref: 'soil', minutes: 0 })).toEqual(['seed 4: back minutes must be 1 to 29'])
    expect(at({ minutes: 5 })).toEqual(['seed 4: back moves one thing: give ref, message or label'])
    expect(at({ ref: 'soil', session: 'g1', message: 'Hi', minutes: 5 })).toEqual(['seed 4: back moves one thing: give ref, message or label'])
    expect(at({ ref: 'loam', minutes: 5 })).toEqual(['seed 4: back needs a flag with ref "loam" before it'])
    expect(at({ ref: 'hose', minutes: 5, answered: 2 })).toEqual(['seed 4: back answered needs a reply to "hose" before it'])
    const answered = base()
    answered.seed.push({ op: 'flag', session: 'g1', ref: 'hose', title: 'Fix the hose?', options: ['Yes', 'No'] }, { op: 'reply', ref: 'hose', text: 'Yes' }, { op: 'back', ref: 'hose', minutes: 5, answered: 5 })
    expect(validateCase(answered)).toEqual(['seed 5: back answered must be 1 to 4, after the ask'])
    expect(at({ session: 'g1', message: 'Check the hose', minutes: 5 })).toEqual(['seed 4: back needs a message "Check the hose" to g1 before it'])
    expect(at({ session: 'g1', message: 'Check the hose', minutes: 5, answered: 2 })).toEqual([
      'seed 4: back answered is only for an ask',
      'seed 4: back needs a message "Check the hose" to g1 before it',
    ])
    expect(at({ session: 'zz', message: 'Check the hose', minutes: 5 })).toEqual([
      'seed 4: session "zz" has no status before it',
      'seed 4: back needs a message "Check the hose" to zz before it',
    ])
    expect(at({ session: 'g1', board: 'Spring plan', label: 'Pick the seeds', minutes: 5 })).toEqual(['seed 4: back needs a row "Pick the seeds" on Spring plan before it'])
    expect(at({ session: 'g1', label: 'Pick the seeds', minutes: 5 })).toEqual(['seed 4: back needs board'])
  })

  it('checks a measure step\'s boxed marks: the case\'s own, under contrast, read at rest (C106)', () => {
    const c = base()
    c.marks = ['.tl-rail', '.tl-rail::before']
    c.steps.push({ do: 'measure', scope: 'body', checks: ['contrast', 'colours'], boxed: ['.tl-rail'] })
    expect(validateCase(c)).toEqual([])
    c.steps[3] = { do: 'measure', scope: 'body', checks: ['contrast', 'colours'], boxed: ['.tl-pill'] }
    expect(validateCase(c)).toEqual(['step 4: measure boxed must list the case\'s own marks, with no ::before or ::after'])
    c.steps[3] = { do: 'measure', scope: 'body', checks: ['contrast', 'colours'], boxed: ['.tl-rail::before'] }
    expect(validateCase(c)).toEqual(['step 4: measure boxed must list the case\'s own marks, with no ::before or ::after'])
    c.steps[3] = { do: 'measure', scope: 'body', checks: ['contrast', 'colours'], boxed: [] }
    expect(validateCase(c)).toEqual(['step 4: measure boxed must list the case\'s own marks, with no ::before or ::after'])
    c.steps[3] = { do: 'measure', scope: 'body', checks: ['clip'], boxed: ['.tl-rail'] }
    expect(validateCase(c)).toEqual(['step 4: measure boxed needs contrast, under which the marks are read'])
    c.steps[3] = { do: 'hover', selector: '.tl-pill' }
    c.steps.push({ do: 'measure', scope: 'body', checks: ['contrast', 'colours'], boxed: ['.tl-rail'] })
    expect(validateCase(c)).toEqual(['step 5: boxed needs the pointer at rest; press something after the hover first'])
  })
})

describe('the bridges member (release 4, P1)', () => {
  it('accepts the stand-in launch bridge for this Mac, the one view whose page the app gives it', () => {
    expect(validateCase({ ...base(), bridges: { launch: ['this-mac'] } })).toEqual([])
  })

  it('refuses the launch bridge for a hub view, which the app never gives it (WP-8)', () => {
    const hubs = { ...base(), views: ['this-mac', 'other-mac', 'guest'] }
    expect(validateCase({ ...hubs, bridges: { launch: ['this-mac', 'other-mac'] } })).toEqual(['bridges.launch: only this-mac has the launch bridge'])
    expect(validateCase({ ...hubs, bridges: { launch: ['guest'] } })).toEqual(['bridges.launch: only this-mac has the launch bridge'])
  })

  it('refuses an unknown view, a view the case does not run, an empty list and an unknown member', () => {
    expect(validateCase({ ...base(), bridges: { launch: ['studio'] } })).toEqual(['bridges.launch: expected one or more of this-mac, other-mac, guest'])
    expect(validateCase({ ...base(), bridges: { launch: [] } })).toEqual(['bridges.launch: expected one or more of this-mac, other-mac, guest'])
    expect(validateCase({ ...base(), bridges: { launch: 'this-mac' } })).toEqual(['bridges.launch: expected one or more of this-mac, other-mac, guest'])
    expect(validateCase({ ...base(), views: ['other-mac'], bridges: { launch: ['this-mac'] } })).toEqual(['bridges.launch: this-mac is a view the case does not run'])
    expect(validateCase({ ...base(), bridges: { desk: ['this-mac'] } })).toEqual(['bridges: unknown member "desk"'])
    expect(validateCase({ ...base(), bridges: ['launch'] })).toEqual(['bridges: expected an object'])
  })

  it('refuses bridges in a page case, which has its own', () => {
    const page = { name: 'offline', about: 'The offline page.', page: 'electron/remote-offline.html', views: ['other-mac'], seed: [], steps: [{ do: 'picture', name: 'start' }] }
    expect(validateCase({ ...page, bridges: { launch: ['other-mac'] } })).toEqual(['page: a page case takes no bridges'])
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
    const reads = pageCase()
    reads.steps.push({ do: 'readback', mode: 'strip' })
    expect(validateCase(reads)).toEqual(["step 3: readback needs the app's polls, which a page case does not have"])
    const reloads = pageCase()
    reloads.steps.push({ do: 'reload' })
    expect(validateCase(reloads)).toEqual(["step 3: reload needs the app's polls, which a page case does not have"])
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

  it('gives a case\'s own sizes in the tool\'s order, 1280x800 between the two others', () => {
    expect(expandCase({ ...c, views: ['guest'], sizes: ['1000x700', '1280x800', '1440x900'] }).map((x) => x.id)).toEqual([
      'small-guest-dark-1440x900',
      'small-guest-dark-1280x800',
      'small-guest-dark-1000x700',
      'small-guest-light-1440x900',
      'small-guest-light-1280x800',
      'small-guest-light-1000x700',
    ])
    expect(expandCase({ ...c, views: ['guest'], sizes: ['1280x800'] }, { sizes: [[1280, 800]] })[0]).toMatchObject({ width: 1280, height: 800 })
    expect(expandCase({ ...c, views: ['guest'] }, { sizes: [[1280, 800]] })).toEqual([])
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
    // the answered soil ask has left the queue for the closed With the agent fold, where its line is not seen: the
    // fold's summary is
    const answered = '#needsYouList .queue-footer details[data-deferred-fold="with-agent"] > summary'
    // and, in every view, the board row's Details and More open, its recommended answer's key cap, and Show keys on
    const open = ['details.card-context[open]', 'details.disposition-menu[open]', '.opt-pill.rec[data-shortcut]']
      .map((d) => `#needsYouList .nrow.nrow-row .nrow-card ${d}`).concat('html.keys-shown')
    // first, before the still, Home's timeline is drawn (at 1440x900 only: at 1000x700 the board row's card leaves it no room)
    const drawn = '#homeTimeline:not([data-stage="gone"])'
    expect(sees('this-mac')).toEqual([drawn, answered, ...open])
    expect(sees('guest')).toEqual([drawn, answered, 'html[data-guest]', ...open])
    expect(sees('other-mac')).toEqual([drawn, answered, '#hubBrand', ...open])
    expect(c.steps.find((s) => s.do === 'see' && s.selector === drawn)).toEqual({ do: 'see', selector: drawn, sizes: ['1440x900'] })
    expect(stepsFor(c, 'other-mac').find((s) => s.do === 'see' && s.selector === '#hubBrand'))
      .toMatchObject({ text: 'studio\u2019s Inbox', exact: true })
  })

  it('counts every waiting ask in the queue, the board row too', () => {
    const steps = loadCase(file).steps as Array<{ do: string; selector?: string; equals?: number }>
    const count = steps.find((step) => step.do === 'count')
    expect(count).toEqual({ do: 'count', selector: '#needsYouList .queue-list > .nrow', equals: 4 })
  })

  it('holds Home still through the answer and the polls: the list, its head, its count, the slot and the strip\'s first dot (W56, W57)', () => {
    const still = (loadCase(file).steps as Array<{ do: string; selectors?: string[]; polls?: number; during?: unknown[] }>).find((s) => s.do === 'still')
    expect(still?.selectors).toEqual([
      // at 1000x700 the list's own box grows by the footer's rows once an ask is answered (the fold appears under the
      // card), so the compact line, which stays put, stands in for it there
      'body:not(.home-one-line) #needsYouList, body.home-one-line #needsYouList .queue-compact',
      // the head is hidden at 1180 px and below (W5), where the compact line stands in for it
      'body:not(.home-one-line) #needsYouList .queue-head, body.home-one-line #needsYouList .queue-compact',
      'body:not(.home-one-line) #needsYouList .queue-count, body.home-one-line #needsYouList .queue-compact',
      '#agentSlot',
      // the first shown item's dot, not its box: the hold renames k1's task, so an item's width changes on purpose
      '#agentSlot .strip-items > .ag:not([hidden]) .ag-dot',
      // the last 30 minutes under the ask: an answer moves no lane and a poll never grows the box. With the board row's
      // card in the queue, row 1 leaves the timeline no room at 1000x700 (data-stage "gone", drawn nothing), so there the
      // slot, which follows it, stands in; a stage that comes back during the hold reads as a move
      '#homeTimeline:not([data-stage="gone"]), #agentSlot',
    ])
    expect(still?.polls).toBe(3)
    // a pointer press on a new front ask's answers is ignored for 400 ms (L18), so one poll passes before the answer; at
    // 1000x700 the queue's list is drawn 0 high and hidden (L12), so no line can be pressed and J three times brings soil
    // forward (the board row is in front, then fence, tomatoes, soil)
    expect(still?.during).toEqual([
      { do: 'press', selector: '#needsYouList .queue-list > .nrow[data-card-id="{soil}"] .nrow-title', sizes: ['1440x900'] },
      { do: 'key', key: 'j', sizes: ['1000x700'] },
      { do: 'key', key: 'j', sizes: ['1000x700'] },
      { do: 'key', key: 'j', sizes: ['1000x700'] },
      { do: 'picture', name: 'open' },
      { do: 'wait', polls: 1 },
      { do: 'press', selector: '#needsYouList .queue-list > .nrow[data-card-id="{soil}"] .nrow-card .opt-pill.rec' },
      // the answer waits 5 seconds under the Undo line, which names it
      { do: 'see', selector: '#undoLine:not([hidden]) .undo-words', text: 'Answered “Loam” · Pick the soil for the raised beds.', exact: true },
      { do: 'seed', op: 'status', session: 'k1', project: 'kitchen', doing: 'Labelling the jars' },
    ])
  })

  it('waits out the hold, then counts one write', () => {
    // the three polls (about 9 s) outlast the 5 s hold, so the line has gone and the answer has been sent once
    const steps = loadCase(file).steps as Array<{ do: string }>
    const at = steps.findIndex((s) => s.do === 'still')
    expect(steps.slice(at + 1, at + 3)).toEqual([
      { do: 'gone', selector: '#undoLine:not([hidden]) .undo-words' },
      { do: 'writes', equals: 1 },
    ])
  })

  it('proves the answered ask left the queue, and shows its fold (W58)', () => {
    const steps = loadCase(file).steps as Array<{ do: string; selector?: string; equals?: number }>
    const at = steps.findIndex((s) => s.do === 'still') + 2
    expect(steps.slice(at + 1, at + 3)).toEqual([
      { do: 'count', selector: '#needsYouList .queue-list > .nrow[data-card-id="{soil}"]', equals: 0 },
      { do: 'see', selector: '#needsYouList .queue-footer details[data-deferred-fold="with-agent"] > summary' },
    ])
  })

  it('moves the kitchen session back as it is seeded, so its lane is drawn before the still and no minute roll adds it', () => {
    const seed = loadCase(file).seed as Array<Record<string, unknown>>
    const at = seed.findIndex((op) => op.op === 'status' && op.session === 'k1')
    expect(seed.slice(at)).toEqual([
      { op: 'status', session: 'k1', project: 'kitchen', doing: 'Sorting the spice rack' },
      { op: 'age', session: 'k1', minutes: 2 },
    ])
  })

  it('keeps the kitchen card out of home-today, since Home hides the lanes while an ask waits (W59)', () => {
    expect(JSON.stringify(loadCase(file).steps)).not.toContain('in kitchen')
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
      'press', 'key', 'press', 'see', 'picture details', 'measure', 'press', 'count', 'press', 'key', 'see', 'picture more', 'measure',
      'hover', 'picture decline-hover', 'measure', 'press', 'count', 'hover', 'picture hover', 'measure', 'hover', 'picture send-hover', 'measure',
      'hover', 'picture rec-hover', 'measure', 'see', 'key', 'see', 'picture keys-shown', 'measure', 'key', 'count',
    ])
    // Details is the foot's own button (W7), pressed twice; More's summary is as it was, pressed twice
    const card = '#needsYouList .nrow.nrow-row .nrow-card'
    expect(steps.slice(at + 1).filter((s) => s.do === 'press').map((s) => s.selector)).toEqual([
      '#needsYouList .queue-list > .nrow.nrow-row .nrow-title',
      `${card} .ask-details`,
      `${card} .ask-details`,
      `${card} details.disposition-menu > summary`,
      `${card} details.disposition-menu > summary`,
    ])
  })

  it('brings the board row forward by its line at 1440x900 and by T at 1000x700, pressed with focus still in the answered ask\'s card', () => {
    // the queue's list is drawn 0 high and hidden at 1000x700 (L12). The answered ask stays in front inside its footer line,
    // which holds the open card and so is no button (W38): T typed with focus left on the card is the page's
    const all = loadCase(file).steps as Array<{ do: string; selector?: string; key?: string; name?: string; sizes?: string[] }>
    const at = all.findIndex((s) => s.do === 'picture' && s.name === 'answered')
    expect(all.slice(at + 1, at + 3)).toEqual([
      { do: 'press', selector: '#needsYouList .queue-list > .nrow.nrow-row .nrow-title', sizes: ['1440x900'] },
      { do: 'key', key: 't', sizes: ['1000x700'] },
    ])
    expect(all.some((s) => s.do === 'blur')).toBe(false)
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
      { do: 'see', selector: `${card} .opt-pill.rec[data-shortcut]` },
      { do: 'see', selector: 'html.keys-shown' },
      { do: 'count', selector: 'html.keys-shown', equals: 0 },
    ])
    const before = (name: string) => steps[steps.findIndex((s) => s.do === 'picture' && s.name === name) - 1]
    expect(before('details')).toBe(checks[0])
    expect(before('more')).toBe(checks[2])
    // Details closes with the press that opened it, the foot's button
    const detailsPresses = steps.filter((s) => s.do === 'press' && s.selector === `${card} .ask-details`)
    expect(detailsPresses).toHaveLength(2)
    expect(steps.indexOf(detailsPresses[1]!)).toBeLessThan(steps.indexOf(checks[1]!))
  })

  it('measures the card with Details open for overlap, and with More open for clipping and colour only', () => {
    // More is a menu drawn over the card's compose area (LOOK-3), and the overlap check compares boxes without stacking, so
    // the menu's buttons would cross the reply row's under them by design
    const card = '#needsYouList .nrow.nrow-row .nrow-card'
    const steps = loadCase(file).steps as Array<{ do: string; scope?: string; checks?: string[]; name?: string }>
    const after = (name: string) => steps[steps.findIndex((s) => s.do === 'picture' && s.name === name) + 1]
    expect(after('details')).toEqual({ do: 'measure', scope: card, checks: ['overlap', 'clip', 'contrast', 'colours'] })
    expect(after('more')).toEqual({ do: 'measure', scope: card, checks: ['clip', 'contrast', 'colours'] })
  })

  it('measures the whole page first', () => {
    const steps = loadCase(file).steps as Array<{ do: string; scope?: string }>
    expect(steps.find((s) => s.do === 'measure')?.scope).toBe('body')
  })

  it('hovers Decline, a plain answer, Send and the recommended answer, and measures their contrast', () => {
    const card = '#needsYouList .nrow.nrow-row .nrow-card'
    const steps = loadCase(file).steps as Array<{ do: string; selector?: string; scope?: string; checks?: string[] }>
    const hover = steps.filter((s) => s.do === 'hover')
    expect(hover).toEqual([
      { do: 'hover', selector: `${card} .disposition-btn.decline` },
      { do: 'hover', selector: `${card} .opt-pill:not(.rec)` },
      { do: 'hover', selector: `${card} .reply-row > button[data-press-control="send"]` },
      { do: 'hover', selector: `${card} .opt-pill.rec` },
    ])
    expect(steps.at(-1)).toEqual({ do: 'count', selector: 'html.keys-shown', equals: 0 })
  })
})

/** A case's ids in expandCase's order: views, then themes, then sizes. */
const idsOf = (name: string) => ['this-mac', 'other-mac', 'guest'].flatMap((view) => [
  `${name}-${view}-dark-1440x900`,
  `${name}-${view}-dark-1000x700`,
  `${name}-${view}-light-1440x900`,
  `${name}-${view}-light-1000x700`,
])

describe('look-plans.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-plans.json')
  const STATUSES = ['done', 'partial', 'missing', 'tracked', 'na', 'blocked']
  const OTHERS = '#boards tr.board-row.waits-other:not([hidden])'
  type Loose = { do: string; selector?: string; name?: string; equals?: number; views?: string[]; polls?: number; text?: string }
  const P = '#boards .plan-page .plan-bar'
  const PLAN_SEES = [
    ...['done', 'progress', 'todo', 'na', 'missing'].map((state) => ({ do: 'see', selector: `${P} .plan-seg[data-state="${state}"]` })),
    { do: 'see', selector: `${P} .plan-seg[data-state="needs"]` },
    { do: 'see', selector: `${P} .plan-seg[data-state="others"]`, views: ['guest'] },
    { do: 'see', selector: '#boards tr.board-row:not([hidden]) .step-missing-word' },
  ]

  it('look-plans.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-plans'))
  })

  it('seeds one row of each status on one plan and archives another', () => {
    const seed = loadCase(file).seed
    const spring = seed.filter((op) => op.op === 'row' && op.board === 'Spring plan')
    expect(new Set(spring.map((op) => (op.op === 'row' ? op.status : undefined)))).toEqual(new Set(STATUSES))
    // the seven rows of the seed test, in its order, with its statuses, waits_on, options and approval row
    expect(spring).toEqual([
      { op: 'row', session: 's1', board: 'Spring plan', label: 'Clear the beds', status: 'done' },
      { op: 'row', session: 's1', board: 'Spring plan', label: 'Turn the soil', status: 'partial', waits_on: ['Clear the beds'] },
      { op: 'row', session: 's1', board: 'Spring plan', label: 'Order seeds', status: 'blocked', options: [
        { label: 'Order now', detail: 'Get the first delivery before planting.' },
        { label: 'Wait', detail: 'Check the seeds we already have.' },
        { label: 'Split the order', detail: 'Buy beans now and decide the rest later.' },
      ] },
      { op: 'row', session: 's1', board: 'Spring plan', label: 'Mend the fence', status: 'missing' },
      { op: 'row', session: 's1', board: 'Spring plan', label: 'Plant the beans', status: 'tracked', waits_on: ['Turn the soil', 'Order seeds'] },
      { op: 'row', session: 's1', board: 'Spring plan', label: 'Paint the shed', status: 'na' },
      { op: 'row', session: 's1', board: 'Spring plan', label: 'Approve costs', status: 'blocked', action_owner: 'approval', options: ['Approve', 'Decline'] },
    ])
    expect(seed[0]).toEqual({ op: 'status', session: 's1', project: 'garden', doing: 'Planning the beds' })
    expect(seed.slice(-2)).toEqual([
      { op: 'row', session: 's1', board: 'Autumn plan', label: 'Rake the leaves', status: 'done' },
      { op: 'archive', session: 's1', board: 'Autumn plan' },
    ])
    expect(seed.filter((op) => op.op === 'archive')).toHaveLength(1)
  })

  it('shows all step states on the dedicated page, after proving the list is a separate surface', () => {
    const c = loadCase(file)
    expect(c.storage).toEqual({ 'agent-inbox-hide-completed': 'false' })
    const steps = c.steps as Loose[]
    const list = steps.findIndex((s) => s.do === 'picture' && s.name === 'plans')
    const page = steps.findIndex((s) => s.do === 'picture' && s.name === 'plan')
    expect(steps.slice(0, list)).toEqual([
      { do: 'press', selector: '.tab[data-tab="boards"]' },
      { do: 'see', selector: '#boards .plan-chip[data-state="na"]' },
      { do: 'see', selector: '#boards .plan-chip[data-state="missing"] .step-missing-word', text: 'Missing' },
      { do: 'key', key: '1' },
      { do: 'count', selector: '#boards .plan-page', equals: 0 },
      { do: 'see', selector: '#boards .plan-chip[data-state="others"] .plan-step-name', text: 'Approve costs', views: ['guest'] },
      { do: 'see', selector: '#boards .plan-line', text: 'Spring plan' },
    ])
    expect(steps.slice(list + 2, page - 2)).toEqual([
      { do: 'press', selector: '#boards .board:not(.archived) > .plan-line' },
      { do: 'see', selector: '#boards .plan-page:not(.archived)' },
      ...STATUSES.map((status) => ({ do: 'see', selector: `#boards tr.board-row:not([hidden]) td.row-glyph.${status}` })),
      ...PLAN_SEES,
    ])
  })

  it('measures the plan marks, never a not-needed segment (T26.3)', () => {
    expect(loadCase(file).marks).toEqual(['.plan-seg:not([data-state="na"])', '.sc-bar > span:not([data-state="na"])', '.step-mark'])
  })

  it('excepts the partly-done stripes, and keeps no exception for the tints step 26 removed', () => {
    const colours = loadCase(file).exceptions?.colours ?? []
    expect(colours).toContainEqual({ selector: '.plan-seg[data-state="progress"]', reason: expect.stringContaining('22%') })
    expect(colours.filter((e) => /missing ~ td|tr:has\(\.missing\)|mission-node\.mission-|plan-marks/.test(`${e.selector} ${e.reason}`))).toEqual([])
  })

  it('waits for the archived plans', () => {
    const steps = loadCase(file).steps as Loose[]
    const at = steps.findIndex((s) => s.do === 'press' && s.selector === '#plans-archived-summary')
    expect(at).toBeGreaterThan(0)
    expect(steps[at + 1]).toEqual({ do: 'wait', polls: 1 })
    expect(steps[at + 2]).toEqual({ do: 'see', selector: '#boards details.archived-fold[open] .board.archived > .plan-line' })
    expect(steps.slice(-2)).toEqual([
      { do: 'press', selector: '#boards .board.archived > .plan-line' },
      { do: 'see', selector: '#boards .plan-page.archived .unarchive-btn' },
    ])
  })

  it('sees another\'s step only in guest and counts none in the owner\'s views', () => {
    const c = loadCase(file)
    const on = (view: 'this-mac' | 'other-mac' | 'guest') => stepsFor(c, view).filter((s) => (s.do === 'see' || s.do === 'count') && s.selector === OTHERS)
    expect(on('guest')).toEqual([{ do: 'see', selector: OTHERS, views: ['guest'] }])
    expect(on('this-mac')).toEqual([{ do: 'count', selector: OTHERS, equals: 0, views: ['this-mac', 'other-mac'] }])
    expect(on('other-mac')).toEqual(on('this-mac'))
  })

  it('its approval step is another\'s to a guest and the owner\'s own to the owner', () => {
    const plan = { project: 'garden', rows: [{ status: 'blocked', action_owner: 'approval', person: null }] }
    const now = Date.now()
    expect(planStepStates(plan, now, peopleOf({ scope: { projects: ['garden'], person: 'guest@example.com' } })).states).toEqual(['others'])
    expect(planStepStates(plan, now, peopleOf({})).states).toEqual(['needs'])
  })

  it('opens another step while the first reader-owned ask stays open with numbered options', () => {
    const steps = loadCase(file).steps as Loose[]
    const panel = '#boards tr.board-row.needs-answer.open + tr.row-panel-row:not([hidden])'
    const at = steps.findIndex((s) => s.do === 'press' && s.selector === '#boards tr.board-row:has(td.row-glyph.partial) .row-expand')
    expect(steps.slice(at, at + 4)).toEqual([
      { do: 'press', selector: '#boards tr.board-row:has(td.row-glyph.partial) .row-expand' },
      { do: 'see', selector: '#boards tr.board-row.open:has(.row-glyph.partial) + tr.row-panel-row' },
      { do: 'picture', name: 'step' },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
    ])
    expect(steps.slice(at + 4, at + 10)).toEqual([
      { do: 'see', selector: panel },
      { do: 'picture', name: 'answers' },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
      { do: 'hover', selector: `${panel} .opt-pill:not(.rec)` },
      { do: 'picture', name: 'answer-hover' },
      { do: 'measure', scope: 'body', checks: ['contrast', 'colours'] },
    ])
  })

  it('opens Plan flow, measures Plan flow alone, and closes it with Escape', () => {
    const steps = loadCase(file).steps as Loose[]
    const at = steps.findIndex((s) => s.do === 'press' && s.selector === '#boards .plan-flow-open')
    // Plan flow covers the page with a scrim, so its state measures the modal surface (#missionbox holds the
    // scrim, the dialog and its step detail), not the page under it, which the state before measured
    expect(steps.slice(at, at + 6)).toEqual([
      { do: 'press', selector: '#boards .plan-flow-open' },
      { do: 'see', selector: '#missionbox:not([hidden])' },
      { do: 'picture', name: 'flow' },
      { do: 'measure', scope: '#missionbox', checks: ['overlap', 'clip', 'contrast', 'colours'] },
      { do: 'key', key: 'Escape' },
      { do: 'count', selector: '#missionbox:not([hidden])', equals: 0 },
    ])
  })

  it('measures a numbered answer through three polls and expects one write', () => {
    const steps = loadCase(file).steps
    const at = steps.findIndex((s) => s.do === 'still')
    expect(steps[at]).toMatchObject({
      do: 'still', polls: 3,
      selectors: ['#boards .plan-page-head', '#boards .plan-page-progress .plan-bar', '#boards tr.board-row:first-of-type', '#agentSlot'],
      during: expect.arrayContaining([{ do: 'key', key: '2' }]),
    })
    expect(steps[at + 1]).toEqual({ do: 'writes', equals: 1 })
  })

  it('takes its pictures in order, each after a see that proves its surface', () => {
    const steps = loadCase(file).steps as Loose[]
    const pictures = steps.filter((s) => s.do === 'picture').map((s) => s.name)
    expect(pictures).toEqual(['plans', 'plan', 'step', 'answers', 'answer-hover', 'rec-hover', 'flow', 'archived'])
    for (const name of pictures.filter((n) => !n?.endsWith('-hover'))) {
      expect(steps[steps.findIndex((s) => s.do === 'picture' && s.name === name) - 1]!.do, name).toBe('see')
    }
  })
})

describe('look-find.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-find.json')
  type Loose = { do: string; selector?: string; name?: string; polls?: number; text?: string; key?: string; meta?: boolean }

  it('look-find.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-find'))
  })

  it('answers its ask with a reply and seeds a done note and a plan row', () => {
    expect(loadCase(file).seed).toEqual([
      { op: 'status', session: 'f1', project: 'garden', doing: 'Tidying the shed' },
      { op: 'flag', session: 'f1', ref: 'soil', title: 'Which soil for the raised beds?', options: ['Loam', 'Compost mix'] },
      { op: 'reply', ref: 'soil', text: 'Loam' },
      { op: 'flag', session: 'f1', kind: 'done', title: 'Beds dug' },
      { op: 'row', session: 'f1', board: 'Spring plan', label: 'Order seeds', status: 'tracked' },
    ])
  })

  it('waits for each query\'s results and sees them by text', () => {
    const steps = loadCase(file).steps as Loose[]
    const typed = steps.flatMap((s, i) => (s.do === 'type' ? [i] : []))
    expect(typed.map((i) => steps[i]!.text)).toEqual(['soil', 'Spring', 'Beds'])
    expect(typed.map((i) => steps.slice(i + 1, i + 3))).toEqual(['Which soil', 'Spring plan', 'Beds dug'].map((text) => [
      { do: 'wait', polls: 1 },
      { do: 'see', selector: '#findList:not([data-updating])', text },
    ]))
    expect(steps.filter((s) => s.do === 'key' && s.meta !== undefined)).toEqual([])
  })

  it('clears each query with Backspace, one press per letter, before the next', () => {
    const steps = loadCase(file).steps as Loose[]
    const keys = (from: number, to: number) => steps.slice(from, to).filter((s) => s.do === 'key').map((s) => s.key)
    const typed = steps.flatMap((s, i) => (s.do === 'type' ? [i] : []))
    expect(keys(typed[0]!, typed[1]!)).toEqual(Array(4).fill('Backspace'))
    expect(keys(typed[1]!, typed[2]!)).toEqual(Array(6).fill('Backspace'))
    expect(steps.slice(0, typed[0]!)).toEqual([
      { do: 'press', selector: '.tab[data-tab="find"]' },
      { do: 'press', selector: '#findQuery' },
    ])
    expect(steps.filter((s) => s.do === 'picture').map((s) => s.name)).toEqual(['answer', 'plan', 'done'])
  })
})

describe('look-agents.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-agents.json')
  const CARD = '#dashboard [data-session-card]'
  type Loose = { do: string; selector?: string; name?: string; equals?: number; views?: string[]; polls?: number; text?: string }

  it('look-agents.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-agents'))
  })

  it('look-agents seeds seven projects in order across three tools', () => {
    const seed = loadCase(file).seed
    const statuses = seed.flatMap((op) => (op.op === 'status' ? [op] : []))
    expect(statuses.map((op) => op.project)).toEqual(['garden', 'kitchen', 'orchard', 'cellar', 'attic', 'porch', 'workshop'])
    expect(new Set(statuses.map((op) => op.agent))).toEqual(new Set(['claude-code', 'copilot', 'opencode']))
    expect(seed).toEqual([
      { op: 'status', session: 'g1', project: 'garden', agent: 'claude-code', doing: 'Weeding the beds' },
      { op: 'status', session: 'k1', project: 'kitchen', agent: 'copilot', doing: 'Sorting the spice rack' },
      { op: 'status', session: 'o1', project: 'orchard', agent: 'opencode', doing: 'Pruning the trees' },
      { op: 'status', session: 'c1', project: 'cellar', agent: 'claude-code', doing: 'Stacking the jars' },
      { op: 'status', session: 'a1', project: 'attic', agent: 'copilot', doing: 'Boxing the books' },
      { op: 'status', session: 'p1', project: 'porch', agent: 'opencode', doing: 'Sweeping the steps' },
      { op: 'status', session: 'w1', project: 'workshop', agent: 'claude-code', doing: 'Sharpening the tools' },
      { op: 'flag', session: 'g1', kind: 'done', title: 'Beds dug', outcome: 'All four beds are dug.' },
      { op: 'flag', session: 'k1', kind: 'done', title: 'Spice rack sorted', outcome: 'The spices are in order.' },
      { op: 'flag', session: 'o1', kind: 'done', title: 'Trees pruned', outcome: 'Every tree is pruned.' },
      // after the done flags of the same sessions, whose calls would set each last call back to now
      { op: 'age', session: 'g1', minutes: 25 },
      { op: 'age', session: 'k1', minutes: 20 },
      { op: 'age', session: 'o1', minutes: 15 },
      { op: 'flag', session: 'c1', ref: 'jars', title: 'Which shelf for the jars?', options: ['Top', 'Bottom'] },
      { op: 'reply', ref: 'jars', text: 'Top' },
      { op: 'flag', session: 'a1', ref: 'boxes', title: 'Keep the old boxes?', options: ['Keep', 'Recycle'] },
      { op: 'reply', ref: 'boxes', text: 'Keep' },
    ])
  })

  it('look-agents counts seven session cards for the owner and one for a guest', () => {
    const c = loadCase(file)
    const counts = (view: 'this-mac' | 'other-mac' | 'guest') => stepsFor(c, view).filter((s) => s.do === 'count' && s.selector === CARD)
    expect(counts('this-mac')).toEqual([{ do: 'count', selector: CARD, equals: 7, views: ['this-mac', 'other-mac'] }])
    expect(counts('other-mac')).toEqual(counts('this-mac'))
    expect(counts('guest')).toEqual([{ do: 'count', selector: CARD, equals: 1, views: ['guest'] }])
    // Just landed and the ribbon read history, which comes with a poll, so the case waits for one before it counts
    expect(c.steps[0]).toEqual({ do: 'wait', polls: 1 })
  })

  it('look-agents proves each surface is shown, not only built: Home, then Agents, then a session page', () => {
    const steps = loadCase(file).steps as Loose[]
    const home = steps.findIndex((s) => s.do === 'picture' && s.name === 'home')
    expect(steps.slice(0, home).filter((s) => s.do === 'see')).toEqual([
      { do: 'see', selector: '.dashboard-outcome-list', text: 'Beds dug' },
      { do: 'see', selector: '.landed-count:not([hidden])' },
      { do: 'see', selector: '.dashboard-outcome > .ok-tick' },
      // seven projects on a fresh profile give six slots and one stone, whatever order they are first painted in
      { do: 'see', selector: '.project-disc[data-slot="stone"]', views: ['this-mac', 'other-mac'] },
    ])
    expect(steps[home + 1]).toEqual({ do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] })
    expect(steps.slice(home + 2)).toEqual([
      { do: 'key', key: 'g' },
      { do: 'key', key: 'l' },
      { do: 'see', selector: '#agentsTitle:focus' },
      { do: 'count', selector: '#agents [data-session-card]', equals: 7, views: ['this-mac', 'other-mac'] },
      { do: 'count', selector: '#agents [data-session-card]', equals: 1, views: ['guest'] },
      // Today is on Agents now (A4); its total left for the agent time tile (release 5, A5)
      { do: 'see', selector: '#agentsStats .stat[data-figure="time"]' },
      { do: 'see', selector: '#agents .dash-ribbon:not([hidden])' },
      { do: 'see', selector: '.dash-ribbon-mark.outcome' },
      { do: 'picture', name: 'agents' },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
      // on Agents, where the ribbon's outcome mark is drawn beside the discs and the pink mark (A4), so every pair matches;
      // a guest sees one project, so one disc, and its pairs would match nothing; the colours are the same at both sizes
      { do: 'measure', scope: 'body', checks: ['cvd'], views: ['this-mac', 'other-mac'], sizes: ['1440x900'] },
      { do: 'press', selector: '#agents [data-session-card]' },
      { do: 'see', selector: '#dashFocus:not([hidden])' },
      { do: 'picture', name: 'session' },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
      { do: 'key', key: 'Escape' },
      { do: 'see', selector: '#agents .agents-page:not([hidden])' },
    ])
    expect(steps.filter((s) => s.selector === '.dash-focus' || s.selector === '.dashboard-outcomes')).toEqual([])
  })
})

describe('look-cards.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-cards.json')
  const TAB = '.tab[data-tab="cards"]:not([hidden])'
  const OWNER = ['this-mac', 'other-mac']

  it('look-cards.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-cards'))
  })

  it('look-cards turns the mesh on first and sees the cards only in the owner\'s views', () => {
    const c = loadCase(file)
    expect(c.seed).toEqual([
      { op: 'mesh' },
      { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' },
    ])
    const measure = { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] }
    expect(stepsFor(c, 'this-mac')).toEqual([
      { do: 'see', selector: TAB, views: OWNER },
      { do: 'press', selector: '.tab[data-tab="cards"]', views: OWNER },
      { do: 'see', selector: '#agentCardsHome .ma-card', views: OWNER },
      { do: 'picture', name: 'cards', views: OWNER },
      { ...measure, views: OWNER },
      { do: 'press', selector: '#agentCardsHome .ma-card', views: OWNER },
      { do: 'see', selector: '#agentPage:not([hidden])', views: OWNER },
      { do: 'picture', name: 'agent', views: OWNER },
      { ...measure, views: OWNER },
    ])
    expect(stepsFor(c, 'other-mac')).toEqual(stepsFor(c, 'this-mac'))
    // the set-up pages open only through the desktop app's mesh bridge, so the case does not reach them
    expect(c.steps.filter((s) => 'selector' in s && /ms-add-agent|agentSetup/.test(s.selector ?? ''))).toEqual([])
    // a guest's viewer has no mesh: no cards tab, by the selector the owner's views prove matches it
    expect(stepsFor(c, 'guest')).toEqual([
      { do: 'see', selector: 'html[data-guest]', views: ['guest'] },
      { do: 'count', selector: TAB, equals: 0, views: ['guest'] },
      { do: 'picture', name: 'home', views: ['guest'] },
      { ...measure, views: ['guest'] },
    ])
  })
})

describe('look-sheets.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-sheets.json')
  type Loose = { do: string; selector?: string; name?: string; equals?: number; text?: string; scope?: string; checks?: string[] }

  it('look-sheets.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-sheets'))
  })

  it('look-sheets seeds a session and the soil ask', () => {
    expect(loadCase(file).seed).toEqual([
      { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' },
      { op: 'flag', session: 'g1', ref: 'soil', title: 'Which soil for the raised beds?', options: ['Loam', 'Compost mix'] },
    ])
  })

  it('look-sheets opens and closes its sheets in order', () => {
    const steps = loadCase(file).steps as Loose[]
    const settingsPart = steps.slice(0, steps.findIndex((s) => s.do === 'press' && s.selector === '#keyboardHelp'))
    const E = (id: string) => `.settings-nav [data-group="${id}"]`
    // the guide sheet opens from inside Settings (a group's Guide link), so it nests: it closes first, then Settings
    expect(settingsPart.filter((s) => s.do === 'press').map((s) => s.selector)).toEqual([
      '#gear', E('general'), E('inbox'), E('drive'), E('files'), E('macs'), E('agents'), E('updates'),
      E('inbox'), '#settings-section-agents .settings-fold > summary', E('updates'), '#gear', '#gear',
      '#settings-section-general .settings-head [data-guide]', '#guideSheet .guide-close',
      '#settings-section-updates .settings-head [data-guide]', '#guideSheet .guide-close', '#gear',
    ])
    expect(steps.filter((s) => s.do === 'picture').map((s) => s.name)).toEqual(['settings', 'settings-end', 'fold', 'guide-hover', 'guide', 'keys', 'keys-hover'])
    expect(settingsPart.at(-1)).toEqual({ do: 'count', selector: '#setup:not([hidden])', equals: 0 })
    const rest = steps.slice(settingsPart.length)
    expect(rest.filter((s) => s.do === 'see' || s.do === 'count').map((s) => (s.do === 'count' ? [s.do, s.selector, s.equals] : [s.do, s.selector]))).toEqual([
      ['see', '#keyboardbox:not([hidden])'],
      ['count', '#keyboardbox:not([hidden])', 0],
    ])
    expect(rest.filter((s) => s.do === 'press').map((s) => s.selector)).toEqual(['#keyboardHelp'])
    // the launcher's own proof is look-launcher's (P2): the case ends when the keyboard sheet closes
    expect(steps.at(-2)).toEqual({ do: 'key', key: 'Escape' })
    expect(steps.at(-1)).toEqual({ do: 'count', selector: '#keyboardbox:not([hidden])', equals: 0 })
    expect(JSON.stringify(steps)).not.toMatch(/#search\b|#searchResults/)
    // its README paragraph says the tool sees a page with no desktop bridge, which holds while it asks for none
    expect(loadCase(file).bridges).toBeUndefined()
  })

  it('look-sheets measures Settings over its own panel and each sheet over itself', () => {
    const steps = loadCase(file).steps as Loose[]
    // a sheet over the page is measured alone, as Plan flow is. Settings is measured over its panel, the page heading
    // it names and the gear that closes it, not the rail it dims on purpose (a person judges the dim); then over its
    // own panel at each group a press lands on and with the fold open, and a group's Guide link alone with the pointer
    // on it
    expect(steps.filter((s) => s.do === 'measure').map((s) => s.scope)).toEqual([
      '#setup, #topbar .page-heading, #gear', '#setup', '#setup', '#setup', '#setup', '#setup', '#setup', '#setup', '#setup',
      '#settings-section-general .settings-head [data-guide]', '#guideSheet',
      '#keyboardbox', '#keyboardbox',
    ])
  })
})

describe('look-dialogs.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-dialogs.json')
  const OWNER = ['this-mac', 'other-mac']
  const ARCHIVED = '#closedProjectsTrigger'
  const ARCHIVED_GROUP = '#launcher .search-result-group[data-launcher-kind="Archived project"] > .search-result-group-label'
  type Loose = { do: string; selector?: string; name?: string; equals?: number; scope?: string; views?: string[]; sizes?: string[]; key?: string; text?: string; exact?: boolean }

  it('look-dialogs.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-dialogs'))
  })

  it('look-dialogs closes cellar after every seed in it', () => {
    const seed = loadCase(file).seed
    expect(seed).toEqual([
      { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' },
      { op: 'flag', session: 'g1', ref: 'soil', title: 'Which soil for the raised beds?', options: ['Loam', 'Compost mix'], next_step: 'Pick the soil for the raised beds.' },
      { op: 'flag', session: 'g1', ref: 'fence', title: 'How tall should the fence be?', options: ['Four feet', 'Six feet'], next_step: 'Choose a height for the fence.' },
      // a done flag with its own next step is a handoff
      { op: 'flag', session: 'g1', kind: 'done', title: 'Gate hung', next_step: 'Check the new gate.' },
      { op: 'status', session: 'c1', project: 'cellar', doing: 'Stacking the jars' },
      { op: 'flag', session: 'c1', ref: 'shelf', title: 'Which shelf for the jars?', options: ['Top', 'Bottom'] },
      { op: 'close', project: 'cellar' },
    ])
    const close = seed.findIndex((op) => op.op === 'close')
    const inCellar = new Set(seed.flatMap((op) => (op.op === 'status' && op.project === 'cellar' ? [op.session] : [])))
    const last = Math.max(...seed.map((op, i) => ('session' in op && inCellar.has(op.session) ? i : -1)))
    expect(close).toBe(seed.length - 1)
    expect(last).toBeLessThan(close)
  })

  it('look-dialogs reaches the archived projects in the launcher by one path at both sizes, measured alone (P2, P3)', () => {
    const c = loadCase(file)
    const tail = (size: '1440x900' | '1000x700') => (stepsFor(c, 'other-mac', size) as Loose[]).slice(-8).map(({ views: _v, sizes: _s, ...s }) => s)
    for (const size of ['1440x900', '1000x700'] as const) {
      // the launcher lies over the page in the top layer, so its state is measured over the launcher alone; Reopen is
      // seen before Enter, which chooses the row and closes the launcher (C43)
      expect(tail(size), size).toEqual([
        { do: 'see', selector: ARCHIVED },
        { do: 'press', selector: ARCHIVED },
        { do: 'see', selector: ARCHIVED_GROUP, text: 'Archived projects (1)', exact: true },
        { do: 'picture', name: 'archived' },
        { do: 'measure', scope: '#launcher', checks: ['overlap', 'clip', 'contrast', 'colours'] },
        { do: 'see', selector: '#launcher .search-result-reopen' },
        { do: 'key', key: 'Enter' },
        { do: 'see', selector: '.closed-banner' },
      ])
      expect(stepsFor(c, 'this-mac', size), size).toEqual(stepsFor(c, 'other-mac', size))
    }
    expect((c.steps as Loose[]).some((s) => s.sizes !== undefined)).toBe(false)
    expect(JSON.stringify(c)).not.toMatch(/closed-fold|projectDisclosure|closedProjectsPopover/)
  })

  it('look-dialogs presses none of the doors Home no longer has: the queue tools, the Review queue and Handoffs', () => {
    const text = JSON.stringify(loadCase(file))
    for (const gone of ['.queue-tools-toggle', '.triage-btn', '.relay-btn', '#lightbox', '#relaybox']) expect(text, gone).not.toContain(gone)
    // the first step of every view is a see or a count of the archived trigger, not a press on a dialog
    expect((loadCase(file).steps as Loose[]).slice(0, 2)).toEqual([
      { do: 'see', selector: ARCHIVED, views: OWNER },
      { do: 'press', selector: ARCHIVED, views: OWNER },
    ])
  })

  it('look-dialogs proves a guest has no archived project by the selector the owner\'s views see', () => {
    const c = loadCase(file)
    for (const size of ['1440x900', '1000x700'] as const) {
      const owner = stepsFor(c, 'this-mac', size).filter((s) => (s.do === 'see' || s.do === 'count' || s.do === 'press') && s.selector === ARCHIVED)
      expect(owner, size).toEqual([{ do: 'see', selector: ARCHIVED, views: OWNER }, { do: 'press', selector: ARCHIVED, views: OWNER }])
      // a guest has no trigger, so it opens the launcher by its key and types the archived project's name: it finds no
      // archived project and so no Reopen (C43; the measure of Home stays, so the kept dims it finds stay). The guest is
      // given garden only, so cellar never reaches its page: that a guest's archived rows carry no Reopen is the jsdom
      // test's (WP-9)
      expect(stepsFor(c, 'guest', size), size).toEqual([
        { do: 'count', selector: ARCHIVED, equals: 0, views: ['guest'] },
        { do: 'picture', name: 'home', views: ['guest'] },
        { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'], views: ['guest'] },
        { do: 'key', key: 'k', meta: true, views: ['guest'] },
        { do: 'see', selector: '#launcher:modal', views: ['guest'] },
        { do: 'type', text: 'cellar', views: ['guest'] },
        { do: 'wait', polls: 1, views: ['guest'] },
        { do: 'count', selector: '#launcher .search-result-reopen', equals: 0, views: ['guest'] },
        { do: 'count', selector: '#launcher .search-result-group[data-launcher-kind="Archived project"]', equals: 0, views: ['guest'] },
      ])
    }
  })
})

describe('look-launcher.json (release 4, P1 to P3)', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-launcher.json')
  type Loose = { do: string; selector?: string; name?: string; equals?: number; text?: string; exact?: boolean; scope?: string; key?: string; meta?: boolean; ctrl?: boolean; views?: string[]; polls?: number; selectors?: string[]; during?: Loose[]; title?: string }
  const VIEWS3 = ['this-mac', 'other-mac', 'guest'] as const
  const steps = (view: 'this-mac' | 'other-mac' | 'guest') => stepsFor(loadCase(file), view) as Loose[]
  const flat = (list: Loose[]): Loose[] => list.flatMap((s) => [s, ...flat(s.during ?? [])])
  const label = (s: Loose) => `${s.do} ${s.key ? `${s.meta ? 'meta ' : ''}${s.ctrl ? 'ctrl ' : ''}${s.key}` : s.selector ?? s.scope ?? s.name ?? s.text ?? ''}`.trim()

  it('look-launcher.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-launcher'))
  })

  it('asks for the stand-in launch bridge on this Mac only, as a hub page never has one (P1)', () => {
    expect(loadCase(file).bridges).toEqual({ launch: ['this-mac'] })
    // the launch dialog is reached only where the bridge is
    for (const view of ['other-mac', 'guest'] as const) {
      expect(JSON.stringify(steps(view)), view).not.toMatch(/launch-dialog|ah-new|data-leave/)
    }
  })

  it('seeds three projects at work, seven pear asks, a plan with a step of every status, a done note, an answered ask and an archived attic', () => {
    const seed = loadCase(file).seed as Array<Record<string, any>>
    expect(seed.slice(0, 3).map((op) => [op.op, op.project])).toEqual([['status', 'garden'], ['status', 'kitchen'], ['status', 'orchard']])
    // moved back right after their claims, so the agents tile's lanes have a stretch in them (release 5)
    expect(seed.slice(3, 6)).toEqual([
      { op: 'age', session: 'g1', minutes: 25 },
      { op: 'age', session: 'k1', minutes: 20 },
      { op: 'age', session: 'o1', minutes: 15 },
    ])
    expect(seed.filter((op) => op.op === 'flag' && /pear/i.test(op.title)).map((op) => op.title)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `Pick pear ${n}`))
    expect(seed.filter((op) => op.op === 'row').map((op) => op.status ?? 'blocked').sort()).toEqual(['blocked', 'done', 'missing', 'na', 'partial', 'tracked'])
    expect(seed.filter((op) => op.op === 'flag' && op.kind === 'done')).toEqual([{ op: 'flag', session: 'g1', kind: 'done', title: 'Gate hung' }])
    const answered = seed.find((op) => op.op === 'reply')!
    expect(seed.find((op) => op.op === 'flag' && op.ref === answered.ref)?.title).toBe('Which soil for the raised beds?')
    expect(seed.at(-1)).toEqual({ op: 'close', project: 'attic' })
    // five pear asks in garden and two in kitchen: on the page filtered to garden, the Find row still counts all seven
    // (C6, WP-4); a guest, given garden only, sees the five
    expect(seed.filter((op) => op.op === 'flag' && /pear/i.test(op.title)).map((op) => op.session)).toEqual(['g1', 'g1', 'g1', 'g1', 'g1', 'k1', 'k1'])
    // nothing else matches the pear query, so Find counts exactly the seven asks
    expect(JSON.stringify(seed.filter((op) => !/^Pick pear \d$/.test(op.title ?? '')))).not.toMatch(/pick|pear/i)
  })

  it('follows every type with one poll, inside a hold too (L6, P3)', () => {
    for (const view of VIEWS3) {
      const check = (list: Loose[]) => list.forEach((s, i) => {
        if (s.do === 'type') expect(list[i + 1], `${view}: after type ${s.text}`).toEqual(expect.objectContaining({ do: 'wait', polls: 1 }))
        if (s.during) check(s.during)
      })
      check(steps(view))
    }
  })

  it('measures the launcher alone, and only it, after each picture of it', () => {
    for (const view of VIEWS3) {
      const list = steps(view)
      const measures = list.filter((s) => s.do === 'measure')
      expect(measures.every((s) => s.scope === '#launcher'), view).toBe(true)
      list.forEach((s, i) => {
        if (s.do === 'picture') expect(list[i + 1], `${view}: ${s.name}`).toEqual(expect.objectContaining({ do: 'measure', scope: '#launcher', checks: ['overlap', 'clip', 'contrast', 'colours'] }))
      })
    }
    expect(steps('this-mac').filter((s) => s.do === 'picture').map((s) => s.name)).toEqual(['launcher-empty', 'launcher-tile-2', 'launcher-results', 'launcher-archived', 'launcher-leave', 'launcher-setting', 'launcher-action'])
    expect(steps('other-mac').filter((s) => s.do === 'picture').map((s) => s.name)).toEqual(['launcher-empty', 'launcher-tile-2', 'launcher-results', 'launcher-archived', 'launcher-setting', 'launcher-action'])
    expect(steps('guest').filter((s) => s.do === 'picture').map((s) => s.name)).toEqual(['launcher-empty', 'launcher-tile-2', 'launcher-results', 'launcher-setting', 'launcher-action'])
    expect(loadCase(file).marks).toBeUndefined()
  })

  it("excepts only the plan tile's partly-done stripes from the colours check, as look-plans excepts the plan bar's", () => {
    const plans = loadCase(join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-plans.json'))
    const reason = (plans.exceptions?.colours as Array<{ reason: string }>)[0]!.reason
    expect(loadCase(file).exceptions).toEqual({ colours: [{
      selector: '.tile-pic-steps > i[data-state="progress"]',
      reason: reason.replace('(spec 1.4), not a family token;', '(spec 1.4), not a family token, as on the plan bar;'),
    }] })
  })

  it('(1) Command-K opens it empty in the top layer: field focused, four tiles, three pictures; ArrowRight chooses the second; Escape closes it', () => {
    expect(steps('guest').slice(0, 18).map(label)).toEqual([
      'key meta k', 'see #launcher:modal', 'see #launcherInput:focus', 'count #launcher .launcher-tile', 'count #launcher .launcher-tile .tile-pic',
      'count #launcher .tile-pic-queue .tile-disc', 'see #launcher .tile-pic-lanes .tile-lane > i', 'see #launcher .tile-pic-lanes[data-lanes="1"]',
      'see #launcher .tile-pic-steps > i[data-state="needs"]',
      'see #launcher .launcher-tile[data-tile="answer"][aria-selected="true"]', 'picture launcher-empty', 'measure #launcher',
      'key ArrowRight', 'see #launcher .launcher-tile[data-tile="agents"][aria-selected="true"]', 'picture launcher-tile-2', 'measure #launcher',
      'key Escape', 'count #launcher',
    ])
    expect(steps('guest').slice(3, 6).map((s) => s.equals)).toEqual([4, 3, 6])
    expect(steps('guest')[17]!.equals).toBe(0)
    // what each picture draws (T3, WP-10): a disc per waiting ask (8 at most), a lane per working project (3 at most) with
    // a stretch in it, and the plan's chips with the step that needs the person
    for (const view of ['this-mac', 'other-mac'] as const) {
      expect(steps(view).slice(5, 9).map(label), view).toEqual([
        'count #launcher .tile-pic-queue .tile-disc', 'see #launcher .tile-pic-lanes .tile-lane > i', 'see #launcher .tile-pic-lanes[data-lanes="3"]',
        'see #launcher .tile-pic-steps > i[data-state="needs"]',
      ])
      expect(steps(view)[5]!.equals, view).toBe(8)
    }
  })

  it('holds the frame still while it opens, takes a press and text, and closes, and the open tiles still while an ask arrives', () => {
    const list = steps('this-mac')
    const holds = list.filter((s) => s.do === 'still')
    expect(holds).toHaveLength(2)
    expect(holds[0]!.selectors).toEqual(['#topbar', '.tab[data-tab="dashboard"] .tab-count', '#rail .rail-row:first-child .rail-tab'])
    expect(holds[0]!.polls).toBe(3)
    // a press on the field is hit-tested: the launcher lies over the page in the top layer
    expect(holds[0]!.during!.map(label)).toEqual(['key meta k', 'press #launcherInput', 'type pear', 'wait', 'key Escape'])
    expect(holds[1]!.selectors).toEqual(['answer', 'agents', 'plan', 'find'].map((t) => `#launcher .launcher-tile[data-tile="${t}"]`).concat('#launcherInput'))
    expect(holds[1]!.polls).toBe(3)
    expect(holds[1]!.during!.map((s) => [s.do, s.title])).toEqual([['seed', 'Water the beds tonight?']])
    // WP-2: the second tile is chosen before the hold, so a repaint that reset the choice would move two tiles by the
    // lift; after it, the choice is kept and the answer tile counts the ask that arrived, so the launcher did repaint
    const at = list.indexOf(holds[1]!)
    const AGENTS = '#launcher .launcher-tile[data-tile="agents"][aria-selected="true"]'
    expect(list.slice(at - 3, at).map(label)).toEqual(['key meta k', 'key ArrowRight', `see ${AGENTS}`])
    const SUB = '#launcher .launcher-tile[data-tile="answer"] .launcher-tile-sub'
    expect(list.slice(at + 1, at + 3).map((s) => [label(s), s.text ?? null])).toEqual([[`see ${AGENTS}`, null], [`see ${SUB}`, '9 waiting']])
    const guest = steps('guest')
    const g = guest.findIndex((s) => s.do === 'still' && s.during?.[0]?.do === 'seed')
    expect(guest.slice(g + 1, g + 4).map((s) => [label(s), s.text ?? s.equals])).toEqual([
      [`see ${AGENTS}`, undefined], [`see ${SUB}`, '7 waiting'], ['count #launcher .tile-pic-queue .tile-disc', 7],
    ])
  })

  it('(2) slash and a project\'s first letters choose that project, a press on a group label keeps the field, and Enter filters', () => {
    const list = steps('guest')
    const at = list.findIndex((s) => s.do === 'key' && s.key === '/')
    const FIRST = '#searchResults > .search-result-group:first-child > .search-result-group-label + .search-result[data-entry="project:garden"]'
    expect(list.slice(at, at + 15).map(label)).toEqual([
      'key /', 'see #launcherInput:focus', 'type gar', 'wait', `see ${FIRST} .project-disc`,
      'press #searchResults > .search-result-group:first-child > .search-result-group-label', 'see #launcherInput:focus', 'type d', 'wait',
      `see ${FIRST}[aria-selected="true"] .project-disc`, 'picture launcher-results', 'measure #launcher',
      'key Enter', 'count #launcher', 'see #projectChip:not([hidden])',
    ])
    // WP-4: the filter stays on for (3), whose Find row clears it
    expect(list.some((s) => s.selector === '.project-chip-clear')).toBe(false)
  })

  it('(3) on the page filtered to garden, the pear asks list six and the Find row, which counts every project, clears the filter and lists them all', () => {
    const ASKS = '#searchResults .search-result-group[data-launcher-kind="Ask"] > .search-result'
    for (const [view, shown, all] of [['this-mac', 6, 7], ['other-mac', 6, 7], ['guest', 5, 5]] as const) {
      const list = steps(view)
      const at = list.findIndex((s) => s.do === 'type' && s.text === 'pick pear')
      // the page is still filtered to garden from (2), while two of the seven asks are kitchen's (C6)
      expect(list.slice(0, at).some((s) => s.selector === '.project-chip-clear'), view).toBe(false)
      expect(list.slice(at + 2, at + 9).map((s) => [label(s), s.equals ?? s.text ?? null]), view).toEqual([
        [`count ${ASKS}`, shown], ['see #searchResults .search-result-find', `All ${all} results in Find`],
        ['press #searchResults .search-result-find', null], ['count #launcher', 0], ['wait', null],
        ['gone #projectChip:not([hidden])', null], ['see #find:not([hidden]) [data-find-chip="all"][aria-pressed="true"]', null],
      ])
      expect(list[at + 9], view).toEqual(expect.objectContaining({ do: 'count', selector: '#findList > .find-row', equals: all }))
    }
  })

  it('(4) Control-K over Settings, a guide sheet and the Keys sheet: a press on the field, then Escape closes the launcher only', () => {
    const list = steps('guest')
    const ctrl = list.flatMap((s, i) => (s.do === 'key' && s.ctrl ? [i] : []))
    expect(ctrl).toHaveLength(3)
    const under = ['#setup:not([hidden])', '#guideSheet:not([hidden])', '#keyboardbox:not([hidden])']
    ctrl.forEach((i, n) => {
      const next = list.slice(i, i + 8)
      expect(next.map(label).slice(0, 4).filter((l) => l !== 'see #launcher:modal').slice(0, 3), under[n]).toEqual(['key ctrl k', 'press #launcherInput', 'key Escape'])
      expect(next.some((s) => s.do === 'see' && s.selector === under[n]), under[n]).toBe(true)
      expect(next.some((s) => s.do === 'count' && s.selector === '#launcher' && s.equals === 0), under[n]).toBe(true)
    })
    // the way back: Escape over Settings lands on the gear that opened it
    expect(list.some((s) => s.do === 'see' && s.selector === '#gear:focus')).toBe(true)
    expect(list.some((s) => s.selector === '#settings-section-general .settings-head [data-guide]')).toBe(true)
  })

  it('opens the archived projects from the rail\'s trigger in the owner\'s views, measured alone, and counts no trigger for a guest', () => {
    for (const view of ['this-mac', 'other-mac'] as const) {
      const list = steps(view)
      const at = list.findIndex((s) => s.do === 'press' && s.selector === '#closedProjectsTrigger')
      expect(list.slice(at, at + 7).map(label), view).toEqual([
        'press #closedProjectsTrigger', 'see #launcher .search-result-group[data-launcher-kind="Archived project"] > .search-result-group-label',
        'see #launcher .search-result-reopen', 'picture launcher-archived', 'measure #launcher', 'key Escape', 'count #launcher',
      ])
      expect(list[at + 1]!.text, view).toBe('Archived projects (1)')
    }
    expect(steps('guest').filter((s) => s.selector === '#closedProjectsTrigger')).toEqual([{ do: 'count', selector: '#closedProjectsTrigger', equals: 0, views: ['guest'] }])
  })

  it('(5) over New session with typed text: the leave question, Stay keeps the dialog open, its field focused, a second Escape closes it, Leave goes; a start in flight runs nothing', () => {
    const list = steps('this-mac')
    const from = list.findIndex((s) => s.do === 'press' && s.selector === '.ah-new')
    // (5) ends where the settings and actions part starts (its first Escape), checked in that part's own test
    const FLOW = [
      'press .ah-new', 'see dialog.launch-dialog[open] .launch-prompt:focus', 'type Water the beds', 'wait',
      'key meta k', 'see #launcher:modal', 'press #launcherInput', 'type plans', 'wait', 'key Enter',
      'see #launcherFoot .launcher-leave', 'see #launcherFoot button[data-leave="stay"]:focus', 'picture launcher-leave', 'measure #launcher',
      'press #launcherFoot button[data-leave="stay"]', 'count #launcher', 'see dialog.launch-dialog[open] .launch-prompt:focus',
      // WP-6: the launcher again over the dialog: the first Escape closes the launcher only, the second reaches the
      // dialog under it and closes it; New session again has the text
      'key meta k', 'see #launcher:modal', 'key Escape', 'count #launcher', 'see dialog.launch-dialog[open] .launch-prompt:focus',
      'key Escape', 'count dialog.launch-dialog', 'press .ah-new', 'see dialog.launch-dialog[open] .launch-prompt:focus',
      'key meta k', 'type plans', 'wait', 'key Enter', 'press #launcherFoot button[data-leave="go"]', 'count #launcher', 'count dialog.launch-dialog',
      'see #boards:not([hidden])',
      'key g', 'key l', 'press .ah-new', 'see dialog.launch-dialog[open] .launch-prompt:focus', 'press dialog.launch-dialog .launch-dialog-actions button.primary',
      'see dialog.launch-dialog .launch-dialog-message', 'key meta k', 'type plans', 'wait', 'key Enter', 'see #launcherLeaveText',
      'count #launcherFoot button[data-leave="go"]', 'key Escape', 'count #launcher', 'see dialog.launch-dialog[open]',
      // WP-5: nothing ran under the dialog: the page did not go to Plans
      'gone #boards:not([hidden])',
      'press dialog.launch-dialog .launch-dialog-actions button:not(.primary)', 'see dialog.launch-dialog .launch-dialog-message',
      'press dialog.launch-dialog .launch-dialog-actions button:not(.primary)', 'count dialog.launch-dialog',
    ]
    expect(list.slice(from, from + FLOW.length).map(label)).toEqual(FLOW)
    const seen = (selector: string) => list.slice(from, from + FLOW.length).filter((s) => s.do === 'see' && s.selector === selector).map((s) => s.text)
    expect(seen('#launcherFoot .launcher-leave')).toEqual(['Leave New session? What you typed is kept for next time.'])
    expect(seen('#launcherLeaveText')).toEqual(['New session is starting. Stop it in its dialog first.'])
    expect(list.slice(from - 2, from).map(label)).toEqual(['key g', 'key l'])
    const escapes = list.map((s, i) => (i > from && s.do === 'key' && s.key === 'Escape' ? i : -1)).filter((i) => i >= 0)
    expect(list[escapes[0]! + 1]).toEqual({ do: 'count', selector: '#launcher', equals: 0, views: ['this-mac'] })
    expect(list[escapes[1]! + 1]).toEqual({ do: 'count', selector: 'dialog.launch-dialog', equals: 0, views: ['this-mac'] })
  })

  it('(6) then, from Home with nothing open, it finds two settings by name and lands on each, an Updates setting only on this Mac, Dismiss on an ask only for the owner and Note for all (P3)', () => {
    const LATER = '#searchResults [data-entry="setting:inbox.later"]'
    const UPDATES = '#searchResults [data-entry="setting:updates.automatic"]'
    const DISMISS = '#searchResults [data-entry="action:act-02"]'
    const NOTE = '#searchResults [data-entry="action:act-03"]'
    const OPTION = '#searchResults [data-entry="action:act-15:0"]'
    const PEAR = '#searchResults [data-entry="item:{pear1}"]'
    // the ask in front is Pick pear 1, with focus on its title (the title draws the ask's headline, not its name)
    const PEAR_FRONT = '#needsYouList .nrow[data-open="1"][data-card-id="{pear1}"] #askTitle:focus'
    const ROW = '.settings-row:has(:focus)'
    const OPEN = 'see #launcher:modal'
    const CHOSEN = '#setup .settings-tab[aria-current="true"]'
    const part = (view: 'this-mac' | 'other-mac' | 'guest') => [
      // the reset: each view ends (5) or (4) elsewhere (this Mac on Home, the others on Find), with nothing open
      'key Escape', 'key Escape', 'press #tabs [data-tab="dashboard"]', 'see #needsYouList .nrow-item',
      'key meta k', 'type Later section', 'wait', `see ${LATER}`, 'picture launcher-setting', 'measure #launcher',
      // a poll after the landing, so the index has followed the scroll: it names the setting's group
      'key Enter', 'see #setup:not([hidden])', `see ${ROW}`, 'wait', `see ${CHOSEN}`,
      'key meta k', 'type Copy text when I select it', 'wait', 'key Enter', `see ${ROW}`, 'key Escape',
      // a 0 is read only in an open the launcher is seen in, so it is the view's filter and never a launcher that did not open
      'key meta k', 'type Check for updates automatically', 'wait',
      ...(view === 'this-mac' ? [`see ${UPDATES}`] : [OPEN, `count ${UPDATES}`]),
      // the ask is brought forward from the launcher, as a person does at either size: at 1000x700 Home draws the
      // queue as one line, with no line to press
      'key Escape', 'key meta k', 'type Pick pear 1', 'wait', `press ${PEAR}`, `see ${PEAR_FRONT}`,
      'key meta k', 'type Dismiss', 'wait', ...(view === 'guest' ? [OPEN, `count ${DISMISS}`] : [`see ${DISMISS}`]), 'key Escape',
      // the guest's control for that 0: an option answer, which like Dismiss is listed only on an ask that is an item
      ...(view === 'guest' ? ['key meta k', 'type Answer with an option: Now', 'wait', `see ${OPTION}`, 'key Escape'] : []),
      'key meta k', 'type Note', 'wait', `see ${NOTE}`, 'picture launcher-action', 'measure #launcher', 'key Escape',
    ]
    // where (5) or (4) ends in each view, so the reset meets a known page
    const BEFORE = {
      'this-mac': { do: 'count', selector: 'dialog.launch-dialog', equals: 0, views: ['this-mac'] },
      'other-mac': { do: 'count', selector: '#launcher', equals: 0 },
      'guest': { do: 'count', selector: '#closedProjectsTrigger', equals: 0, views: ['guest'] },
    }
    for (const view of VIEWS3) {
      const list = steps(view)
      const want = part(view)
      // the part is the case's end in every view, right after (5) on this Mac and (4) in the others
      const at = list.length - want.length
      expect(list.slice(at).map(label), view).toEqual(want)
      expect(list[at - 1], view).toEqual(BEFORE[view])
      const tail = list.slice(at)
      // the Home press comes before the part's first Command-K
      const home = tail.findIndex((s) => s.do === 'press' && s.selector === '#tabs [data-tab="dashboard"]')
      expect(home, view).toBe(2)
      expect(tail.findIndex((s) => s.do === 'key' && s.key === 'k' && s.meta), view).toBeGreaterThan(home)
      // no chip clear: #projectChip is hidden in every view when (5) or (4) ends, and a press on a hidden chip fails
      expect(tail.some((s) => (s.selector ?? '').includes('project-chip-clear')), view).toBe(false)
      expect(tail.filter((s) => s.do === 'see' && s.selector === ROW).map((s) => [s.text, s.exact]), view).toEqual([
        ['Later section for pinned and snoozed asks', undefined], ['Copy text when I select it', undefined],
      ])
      expect(tail.filter((s) => s.do === 'see' && s.selector === CHOSEN).map((s) => [s.text, s.exact]), view).toEqual([['Inbox', true]])
      // every action row seen names the pressed ask in its sub-line, so the owner and the guest act on the same ask
      expect(tail.filter((s) => s.do === 'see' && (s.selector ?? '').includes('action:')).map((s) => [s.selector, s.text, s.exact]), view).toEqual([
        ...(view === 'guest' ? [[OPTION, 'Pick pear 1', undefined]] : [[DISMISS, 'Pick pear 1', undefined]]),
        [NOTE, 'Pick pear 1', undefined],
      ])
      // the press aims at the ask's row in the launcher, never a plan row's, and the ask comes forward with focus on its title
      expect(tail.filter((s) => s.do === 'press').map((s) => s.selector), view).toEqual(['#tabs [data-tab="dashboard"]', PEAR])
      expect(tail[tail.findIndex((s) => s.do === 'press' && s.selector === PEAR) + 1], view).toEqual({ do: 'see', selector: PEAR_FRONT })
      expect(loadCase(file).seed.some((s) => (s as { ref?: string }).ref === 'pear1')).toBe(true)
      // the pictures sit right after the rows they show
      expect(tail[tail.findIndex((s) => s.do === 'see' && s.selector === LATER) + 1], view).toEqual({ do: 'picture', name: 'launcher-setting' })
      expect(tail[tail.findIndex((s) => s.do === 'see' && s.selector === NOTE) + 1], view).toEqual({ do: 'picture', name: 'launcher-action' })
    }
    // what a view must not list is counted 0 there, beside a see in the views that list it
    const raw = loadCase(file).steps as Loose[]
    const by = (selector: string) => raw.filter((s) => s.selector === selector).map((s) => [s.do, s.equals ?? null, s.views ?? null])
    expect(by(UPDATES)).toEqual([['see', null, ['this-mac']], ['count', 0, ['other-mac', 'guest']]])
    expect(by(DISMISS)).toEqual([['see', null, ['this-mac', 'other-mac']], ['count', 0, ['guest']]])
    expect(by(OPTION)).toEqual([['see', null, ['guest']]])
    expect(by(NOTE)).toEqual([['see', null, null]])
    expect(by(LATER)).toEqual([['see', null, null]])
    // the pins read each view's steps whatever their size, so a step kept to one size would pass them while running
    // in half the combinations: no step of the case is kept to a size
    expect(flat(raw).filter((s) => 'sizes' in s).map(label)).toEqual([])
  })

  it('uses only real input: a key, a type or a press opens, chooses and closes, never a script', () => {
    const dos = new Set(flat(loadCase(file).steps as Loose[]).map((s) => s.do))
    expect([...dos].sort()).toEqual(['count', 'gone', 'key', 'measure', 'picture', 'press', 'see', 'seed', 'still', 'type', 'wait'])
  })
})

describe('look-calm.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-calm.json')

  it('look-calm.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-calm'))
  })

  it('look-calm seeds no ask', () => {
    const c = loadCase(file)
    // two sessions at work and nothing that needs the reader: no flag, no row. Both claims start 2 minutes back, so
    // the timeline, which steps once a minute, draws their work beside the Working cards (as home-today ages k1)
    expect(c.seed).toEqual([
      { op: 'status', session: 'g1', project: 'garden', doing: 'Weeding the beds' },
      { op: 'status', session: 'k1', project: 'kitchen', doing: 'Sorting the spice rack' },
      { op: 'age', session: 'g1', minutes: 2 },
      { op: 'age', session: 'k1', minutes: 2 },
    ])
    // and so calm Home's timeline never says "No agent work" beside two Working cards
    expect(c.steps.at(-1)).toEqual({ do: 'count', selector: '#homeTimeline .tl-empty:not([hidden])', equals: 0 })
    expect(c.steps.slice(0, 8)).toEqual([
      { do: 'picture', name: 'home' },
      { do: 'see', selector: '.calm-panel' },
      { do: 'see', selector: '.calm-panel .calm-lead', text: 'New asks come to the front here as they arrive.', exact: true },
      // calm Home draws the timeline at full size at any width, and the last 24 hours under it on This Mac only
      { do: 'see', selector: '#homeTimeline[data-stage="full"] .tl[data-view="home"]' },
      { do: 'see', selector: '#homeTimeline[data-band="true"] .ht-band .hb-cols', views: ['this-mac'] },
      { do: 'count', selector: '#homeTimeline[data-band="true"]', equals: 0, views: ['other-mac', 'guest'] },
      { do: 'count', selector: '#needsYouList .nrow', equals: 0 },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
    ])
  })

  // the kitchen session's card moved here from home-today (W59): Home hides the lanes while an ask waits (L16), so only
  // a calm Home still shows it
  const KITCHEN = '#dashboard [data-session-card][aria-label*=" in kitchen"]'

  it('counts no ask in front, and proves a guest sees no kitchen card by the selector the owner\'s views see one with', () => {
    const c = loadCase(file)
    expect(c.steps.slice(8, 11)).toEqual([
      { do: 'count', selector: 'body.ask-front', equals: 0 },
      { do: 'see', selector: KITCHEN, views: ['this-mac', 'other-mac'] },
      { do: 'count', selector: KITCHEN, equals: 0, views: ['guest'] },
    ])
    const of = (view: 'this-mac' | 'other-mac' | 'guest', do_: string) => (stepsFor(c, view) as Array<{ do: string; selector?: string }>).filter((s) => s.do === do_ && s.selector === KITCHEN)
    expect(of('guest', 'count')).toEqual([{ do: 'count', selector: KITCHEN, equals: 0, views: ['guest'] }])
    expect(of('guest', 'see')).toEqual([])
    for (const view of ['this-mac', 'other-mac'] as const) {
      expect(of(view, 'see')).toHaveLength(1)
      expect(of(view, 'count')).toEqual([])
    }
  })
})

describe('look-home-ask.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-home-ask.json')
  const BIG = '1440x900'
  const SMALL = '1000x700'
  type Loose = { do: string; selector?: string; key?: string; shift?: boolean; sizes?: string[]; views?: string[]; equals?: number; name?: string; scope?: string }
  const steps = (size: '1440x900' | '1000x700'): Loose[] => stepsFor(loadCase(file), 'this-mac', size) as Loose[]

  it('validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-home-ask'))
  })

  it('runs in all three views, oldest first, with home-today\'s colour allowances', () => {
    const c = loadCase(file)
    expect(c.views).toBeUndefined()
    expect(c.storage).toEqual({ 'agent-inbox-default-sort': 'oldest' })
    expect(c.allow).toEqual(loadCase(join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'home-today.json')).allow)
  })

  it('seeds four shapes first, then sixteen plain asks and one answered ask', () => {
    const seed = loadCase(file).seed as Array<Record<string, unknown>>
    expect(seed.slice(0, 5).map((op) => [op.op, op.ref ?? op.label])).toEqual([
      ['status', undefined], ['flag', 'soil'], ['flag', 'orchard'], ['row', 'Order seeds'], ['row', 'Water the beds'],
    ])
    // a short question, a question past 90 characters with four answers, a plan step with answers, a task step
    // its first answer has a detail and its second none, so the pictures show two tiles of one height beside a detail
    expect(seed[1]).toMatchObject({ options: [{ label: 'Loam', detail: 'Drains well and holds nutrients. It costs more per bag than the compost mix.' }, 'Compost mix'] })
    // the headline an open question shows is its next step, not its title (actionPresentation), so the next step is the
    // one past 90 characters, which draws `.ask-title.long`
    expect(String(seed[2]!.next_step).length).toBeGreaterThan(90)
    expect(seed[2]!.options).toHaveLength(4)
    expect(seed[3]).toMatchObject({ board: 'Spring plan', options: ['Order now', 'Wait'] })
    expect(seed[4]).toMatchObject({ board: 'Spring plan', action_owner: 'task' })
    expect(seed[4]!.options).toBeUndefined()
    const plain = seed.slice(5, 21)
    expect(plain.map((op) => op.ref)).toEqual(Array.from({ length: 16 }, (_, i) => `q${String(i + 1).padStart(2, '0')}`))
    expect(plain.map((op) => op.title)).toEqual(Array.from({ length: 16 }, (_, i) => `Which seed for row ${i + 1}?`))
    expect(plain.every((op) => op.op === 'flag' && JSON.stringify(op.options) === '["Beans","Peas"]')).toBe(true)
    expect(seed.slice(21)).toEqual([
      { op: 'flag', session: 'g1', ref: 'gate', title: 'Paint the gate green?', options: ['Green', 'Leave it'] },
      { op: 'reply', ref: 'gate', text: 'Green' },
    ])
  })

  it('sees the long headline drawn when the long question is in front', () => {
    const list = loadCase(file).steps as Loose[]
    const at = list.findIndex((s) => s.do === 'see' && String(s.selector).includes('{orchard}'))
    expect(list.slice(at, at + 3)).toEqual([
      list[at],
      { do: 'see', selector: '#askTitle.ask-title:focus' },
      { do: 'see', selector: '#askTitle.ask-title.long' },
    ])
  })

  it('fits six times at 1440x900 and five at 1000x700, and checks writes four times', () => {
    expect(steps(BIG).filter((s) => s.do === 'fit')).toHaveLength(6)
    expect(steps(SMALL).filter((s) => s.do === 'fit')).toHaveLength(5)
    for (const size of [BIG, SMALL] as const) expect(steps(size).filter((s) => s.do === 'writes').map((s) => s.equals), size).toEqual([0, 0, 0, 0])
    // the first writes step comes before any key or press, so a page that writes on load fails it (W65)
    const all = loadCase(file).steps as Loose[]
    expect(all.findIndex((s) => s.do === 'writes')).toBeLessThan(all.findIndex((s) => s.do === 'key' || s.do === 'press'))
    expect(all.find((s) => s.do === 'count')).toEqual({ do: 'count', selector: '#needsYouList .queue-list > .nrow', equals: 20 })
  })

  it('limits the Tab order, Priority, the last fit and the queue\'s own scroll to 1440x900', () => {
    const all = loadCase(file).steps as Loose[]
    const only = all.filter((s) => s.sizes !== undefined)
    // the Priority label press, a fit, the Tab order and Priority steps and the queue's scroll run at 1440x900 only: at
    // 1000x700 the queue's list is drawn 0 high and hidden (L12), so a wheel or the pointer cannot be put on it
    const big = only.filter((s) => s.sizes!.join() === BIG)
    expect(big.map((s) => s.do)).toEqual([
      'key', 'see', 'key', 'see', 'press', 'see', 'press', 'see', 'see', 'picture', 'measure', 'key', 'count', 'see', 'fit', 'scroll', 'hover', 'still',
    ])
    expect(big.filter((s) => s.do === 'key').map((s) => [s.key, s.shift ?? null])).toEqual([['Tab', true], ['Tab', true], ['Escape', null]])
    expect(big.find((s) => s.do === 'fit')).toEqual({ do: 'fit', sizes: [BIG] })
    expect(only.filter((s) => s.sizes!.join() === SMALL)).toEqual([])
    // the head and Priority are hidden at 1180 px and below (W5), and an open footer fold pushes the page (W34)
    for (const s of steps(SMALL)) expect(JSON.stringify(s), JSON.stringify(s)).not.toContain('priorityMenu')
    expect(steps(SMALL).filter((s) => s.do === 'press').map((s) => s.selector)).toEqual([
      '#needsYouList .queue-footer details[data-deferred-fold="with-agent"] > summary',
      '#needsYouList details[data-deferred-fold="with-agent"] .nrow[data-card-id="{gate}"] .nrow-title',
    ])
    expect(steps(BIG).filter((s) => s.do === 'press')).toHaveLength(4)
  })

  it('pictures the card with keyboard focus on an answer and the context editor in, at both sizes', () => {
    const card = '#needsYouList .nrow[data-open="1"] .nrow-card'
    for (const size of [BIG, SMALL] as const) {
      const list = steps(size)
      const at = list.findIndex((s) => s.do === 'picture' && s.name === 'answer')
      // fit: with the context editor in, the card keeps its height and Home does not scroll (L2, L3)
      expect(list.slice(at - 3, at + 3), size).toEqual([
        { do: 'key', key: 'Tab' },
        { do: 'see', selector: `${card} .opt-pill:focus` },
        { do: 'see', selector: `${card} .reply-context-row.shown` },
        { do: 'picture', name: 'answer' },
        { do: 'fit' },
        { do: 'key', key: 'Space' },
      ])
    }
  })

  it('moves the front ask with J, K and T, each time with focus on its title', () => {
    const list = steps(SMALL)
    const keys = list.filter((s) => s.do === 'key').map((s) => s.key)
    expect(keys).toEqual(['j', 'j', 'j', 'k', 't', 'Enter', 'Tab', 'Space', 'Escape', 't', 'm', 'Escape'])
    const focus = list.filter((s) => s.do === 'see' && String(s.selector).endsWith(':focus')).map((s) => s.selector)
    expect(focus).toEqual([
      '#askTitle.ask-title:focus', '#askTitle.ask-title:focus', '#askTitle.ask-title:focus', '#askTitle.ask-title:focus', '#askTitle.ask-title:focus',
      '#needsYouList .nrow[data-open="1"] .nrow-card .opt-pill:focus',
    ])
    expect(steps(BIG).filter((s) => s.do === 'see' && String(s.selector).endsWith(':focus'))).toHaveLength(9)
  })

  it('presses the T that follows a footer line with focus still on the card\'s title, no blur step before it, in both sizes', () => {
    // the ask a footer line brings forward is drawn inside that line, which holds the open card and so is no button (W38):
    // T typed on its title is the page's and brings the queue's first ask forward
    for (const size of [BIG, SMALL] as const) {
      const list = steps(size)
      const at = list.findLastIndex((s) => s.do === 'key' && s.key === 't')
      expect(list.slice(at - 1, at + 2), size).toEqual([
        size === BIG ? { do: 'fit', sizes: [BIG] } : { do: 'measure', scope: '#needsYouList', checks: ['overlap', 'clip'] },
        { do: 'key', key: 't' },
        { do: 'see', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{soil}"]' },
      ])
      expect(list.some((s) => s.do === 'blur'), size).toBe(false)
    }
  })

  it('presses the words of a Priority choice and finds the panel still open on the same choice', () => {
    const list = steps(BIG)
    const at = list.findIndex((s) => s.do === 'press' && String(s.selector).includes('label:has('))
    expect(list.slice(at - 1, at + 3)).toEqual([
      { do: 'see', selector: '#priorityPanel:not([hidden])', sizes: [BIG] },
      { do: 'press', selector: '#priorityPanel label:has(> input[name="queueOrder"][value="oldest"])', sizes: [BIG] },
      { do: 'see', selector: '#priorityPanel:not([hidden])', sizes: [BIG] },
      { do: 'see', selector: '#priorityPanel input[name="queueOrder"][value="oldest"]:checked', sizes: [BIG] },
    ])
    // the choice pressed is the one already chosen, so the order the later steps rely on does not change
    expect(loadCase(file).storage).toEqual({ 'agent-inbox-default-sort': 'oldest' })
  })

  it('opens More with M and measures it for clipping, then holds the queue\'s own scroll still through a poll', () => {
    for (const size of [BIG, SMALL] as const) {
      const list = steps(size)
      const at = list.findIndex((s) => s.do === 'key' && s.key === 'm')
      const card = '#needsYouList .nrow[data-open="1"] .nrow-card details.ask-more[open]'
      expect(list.slice(at, at + 6), size).toMatchObject([
        { do: 'key', key: 'm' }, { do: 'see', selector: card }, { do: 'picture', name: 'more' },
        { do: 'measure', scope: '#needsYouList', checks: ['clip'] }, { do: 'key', key: 'Escape' }, { do: 'count', selector: card, equals: 0 },
      ])
    }
    expect(steps(SMALL).some((s) => s.do === 'scroll' || s.do === 'hover' || s.do === 'still')).toBe(false)
    const big = steps(BIG)
    expect(big.slice(-3)).toMatchObject([
      { do: 'scroll', selector: '#needsYouList .queue-list', dy: 200 },
      { do: 'hover', selector: '#needsYouList .queue-list' },
      { do: 'still', selectors: ['#needsYouList .queue-list > .nrow[data-card-id="{q08}"]'], polls: 2 },
    ])
  })
})

describe('look-home-timeline.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-home-timeline.json')
  type Loose = { do: string; selector?: string; selectors?: string[]; polls?: number; sizes?: string[]; views?: string[]; equals?: number; during?: Loose[] }

  it('look-home-timeline.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-home-timeline'))
  })

  it('runs in all three views, oldest first, so the soil ask is in front, with home-today\'s colour allowances', () => {
    const c = loadCase(file)
    expect(c.views).toBeUndefined()
    expect(c.storage).toEqual({ 'agent-inbox-default-sort': 'oldest' })
    expect(c.allow).toEqual(loadCase(join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'home-today.json')).allow)
  })

  it('seeds a working session, one that asks twice, and a quiet lane, each moved back so its pill and rails have width', () => {
    const c = loadCase(file)
    expect(c.seed.map((s) => s.op)).toEqual(['status', 'status', 'status', 'flag', 'age', 'status', 'flag', 'flag', 'age', 'age', 'back', 'back'])
    expect(c.seed.filter((s) => s.op === 'age').map((s) => [s.session, s.minutes, s.silent])).toEqual([['o1', 20, true], ['g1', 12, undefined], ['k1', 8, undefined]])
    // a plan row's card is drawn taller than a question's: with one, row 1 leaves no room for the one line at 1000x700
    expect(c.seed.filter((s) => s.op === 'row')).toEqual([])
    expect(c.seed.filter((s) => s.op === 'back')).toEqual([{ op: 'back', ref: 'soil', minutes: 6 }, { op: 'back', ref: 'tomatoes', minutes: 4 }])
  })

  it('checks Home does not scroll twice and holds five boxes still through the answer', () => {
    const steps = loadCase(file).steps as Loose[]
    expect(steps.filter((s) => s.do === 'fit')).toHaveLength(2)
    const still = steps.find((s) => s.do === 'still')!
    // the whole list at every size (the one-line footer row is reserved as tall as the fold an answer adds), then
    // home-today's head, count and slot, then the timeline, not the strip's dot
    const today = (loadCase(join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'home-today.json')).steps as Loose[]).find((s) => s.do === 'still')!
    expect(still.selectors).toEqual(['#needsYouList', ...today.selectors!.slice(1, 4), '#homeTimeline'])
    // the press alone, so the record after it lands inside the 5-second hold, and polls 2 and 3 come after the send
    expect(still.polls).toBe(3)
    expect(still.during).toEqual([
      { do: 'press', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{soil}"] .nrow-card .opt-pill.rec' },
    ])
    expect(steps.filter((s) => s.do === 'press')).toEqual([])
  })

  it('reads the pills and rails back at 1440x900 before the answer and after its hold: two rails, then one', () => {
    const steps = loadCase(file).steps as Loose[]
    const at = (pred: (s: Loose) => boolean) => steps.findIndex(pred)
    const measure = at((s) => s.do === 'measure')
    const still = at((s) => s.do === 'still')
    const readbacks = steps.map((s, i) => [i, s] as const).filter(([, s]) => s.do === 'readback')
    expect(readbacks.map(([, s]) => s)).toEqual([
      { do: 'readback', mode: 'pills', selector: '#homeTimeline', sizes: ['1440x900'] },
      { do: 'readback', mode: 'rails', selector: '#homeTimeline', sizes: ['1440x900'] },
      { do: 'readback', mode: 'pills', selector: '#homeTimeline', sizes: ['1440x900'] },
      { do: 'readback', mode: 'rails', selector: '#homeTimeline', sizes: ['1440x900'] },
    ])
    expect(readbacks.map(([i]) => (i < measure ? 'before' : i > still ? 'after' : 'between'))).toEqual(['before', 'before', 'after', 'after'])
    const rails = steps.map((s, i) => [i, s] as const).filter(([, s]) => s.do === 'count' && s.selector === '#homeTimeline .tl-rail')
    expect(rails.map(([i, s]) => [i < measure ? 'before' : 'after', s.equals, s.sizes])).toEqual([['before', 2, ['1440x900']], ['after', 1, ['1440x900']]])
    // past the hold first, as look-timeline waits four polls after an answer
    expect(steps[still + 1]).toEqual({ do: 'wait', polls: 4 })
  })

  it('sees the pills and the rail at 1440x900, the one line at 1000x700, and no band in a remote view', () => {
    const steps = loadCase(file).steps as Loose[]
    const sees = (size: string) => steps.filter((s) => s.do === 'see' && s.sizes?.includes(size)).map((s) => s.selector)
    expect(sees('1440x900')).toEqual([
      '#homeTimeline:is([data-stage="full"], [data-stage="tight"]) .tl[data-view="home"] .tl-row[data-state="working"] .tl-pill',
      '#homeTimeline:is([data-stage="full"], [data-stage="tight"]) .tl[data-view="home"] .tl-row[data-state="waiting"] .tl-pill',
      '#homeTimeline:is([data-stage="full"], [data-stage="tight"]) .tl-row[data-tall="true"] .tl-rail',
      '#homeTimeline:is([data-stage="full"], [data-stage="tight"]) .tl-row[data-tall="true"] .tl-rail',
    ])
    // the guest sees garden only, which waits on its asks, so no lane of theirs is working
    const pills = steps.filter((s) => s.do === 'see' && String(s.selector).endsWith('.tl-pill'))
    expect(pills.map((s) => [String(s.selector).match(/data-state="(\w+)"/)?.[1], s.views])).toEqual([['working', ['this-mac', 'other-mac']], ['waiting', ['guest']]])
    expect(sees('1000x700')).toEqual(['#homeTimeline[data-stage="line"] .ht-item .ht-pill'])
    expect(steps.filter((s) => s.do === 'count' && String(s.selector).includes('data-band'))).toEqual([
      { do: 'count', selector: '#homeTimeline[data-band="true"]', equals: 0, views: ['other-mac', 'guest'] },
    ])
  })
})

describe('look-undo.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-undo.json')
  const LINE = '#undoLine:not([hidden]) .undo-words'
  const BTN = '#undoLine .undo-line-btn'
  const OWNER = ['this-mac', 'other-mac']
  type Loose = { do: string; selector?: string; key?: string; meta?: boolean; polls?: number; equals?: number; views?: string[]; text?: string; exact?: boolean; scope?: string; checks?: string[]; selectors?: string[]; during?: Loose[] }
  const top = (): Loose[] => loadCase(file).steps as Loose[]
  const flat = (steps: Loose[]): Loose[] => steps.flatMap((s) => [s, ...flat(s.during ?? [])])

  it('validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('runs in all three views, oldest first, with home-today\'s colour allowances', () => {
    const c = loadCase(file)
    expect(c.views).toBeUndefined()
    expect(expandCase(c).map((x) => x.id)).toEqual(idsOf('look-undo'))
    expect(c.storage).toEqual({ 'agent-inbox-default-sort': 'oldest' })
    expect(c.allow).toEqual(loadCase(join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'home-today.json')).allow)
  })

  it('seeds five questions and four steps of one plan, one of them a task', () => {
    const seed = loadCase(file).seed as Array<Record<string, unknown>>
    expect(seed.map((op) => [op.op, op.ref ?? op.label ?? op.doing])).toEqual([
      ['status', 'Weeding the beds'], ['flag', 'q1'], ['flag', 'q2'], ['flag', 'q3'], ['flag', 'q4'], ['flag', 'q5'],
      ['row', 'Order seeds'], ['row', 'Water the beds'], ['row', 'Turn the compost'], ['row', 'Mend the hose'],
    ])
    expect(seed.filter((op) => op.op === 'row').every((op) => op.board === 'Spring plan')).toBe(true)
    expect(seed[7]).toMatchObject({ action_owner: 'task' })
    expect(seed[1]).toMatchObject({ title: 'Which soil for the raised beds?', options: ['Loam', 'Compost mix'] })
  })

  it('measures the Undo line once it has risen, and then sees its words, so the line is measured inside its hold', () => {
    // the line rises from transparent in 150 ms (calm motion keeps one-shots), so one more press, on the title of the
    // ask that came forward, comes between the first press and the measure
    const steps = top()
    const at = steps.findIndex((s) => s.do === 'press')
    expect(steps.slice(at, at + 4)).toEqual([
      { do: 'press', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{q1}"] .nrow-card .opt-pill.rec' },
      { do: 'press', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{q2}"] .nrow-card #askTitle' },
      { do: 'measure', scope: '#undoLine', checks: ['overlap', 'clip', 'contrast', 'colours'] },
      { do: 'see', selector: LINE, text: 'Answered “Loam” · Choose one option.', exact: true },
    ])
  })

  it('counts nine let through for the owner and seven for a guest in three spans, then none undone, one held through the still and the launcher\'s one', () => {
    // each span is pressed in less than the 5 s hold, so no held write lands, and redraws the card, while a press is
    // under way
    expect(top().filter((s) => s.do === 'writes').map((s) => [s.equals, s.views])).toEqual([
      [3, undefined], [3, OWNER], [2, ['guest']], [3, OWNER], [2, ['guest']], [0, undefined], [1, undefined], [1, OWNER], [0, undefined],
    ])
    // the last count waits two polls after the case's last write, so a late second send is counted too, before the last picture
    const all = top()
    expect(all.slice(-3)).toEqual([{ do: 'wait', polls: 2 }, { do: 'writes', equals: 0 }, { do: 'picture', name: 'after' }])
  })

  it('counts each run of writes after a wait that outlasts every hold in its span, but the still\'s, which outlasts its own', () => {
    // a held write that lands loads the page once, and the tool counts that load as a poll: so a wait of N polls
    // outlasts the last hold only when N is at least two (the page's own polls in 5 s) plus the holds before it in
    // the span that may land meanwhile
    const guarded = (s: Loose) => s.do === 'press' && /\.opt-pill|\[data-press-control=/.test(s.selector ?? '')
    const c = loadCase(file)
    for (const view of ['this-mac', 'other-mac', 'guest'] as const) {
      const steps = flat(stepsFor(c, view, '1440x900') as Loose[]).filter((s) => s.do !== 'still')
      let holds = 0
      steps.forEach((s, i) => {
        if (s.do === 'writes') {
          const before = steps[i - 1]!
          const ok = before.do === 'wait' ? (before.polls ?? 0) >= 2 + Math.max(0, holds - 1) : before.do === 'see' && before.selector === LINE
          expect(ok, `${view} step ${i + 1}`).toBe(true)
          holds = 0
        } else if (guarded(s) || (s.do === 'press' && String(s.selector).startsWith('#searchResults')) || (s.do === 'key' && s.key === 'Enter')) holds += 1
        // an undone hold sends nothing
        else if ((s.do === 'press' && s.selector === BTN) || (s.do === 'key' && s.key === 'z')) holds = Math.max(0, holds - 1)
      })
    }
    const all = top()
    const still = all.findIndex((s) => s.do === 'still')
    expect(all[still + 1]!.do).toBe('writes')
  })

  it('holds Home still through a held answer with home-today\'s selectors and three polls, and sees the line inside', () => {
    const still = top().find((s) => s.do === 'still')!
    const today = (loadCase(join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'home-today.json')).steps as Loose[]).find((s) => s.do === 'still')!
    expect(still.selectors).toEqual(today.selectors)
    expect(still.polls).toBe(3)
    // right before it, Home's timeline is drawn at 1440x900 (at 1000x700 the board rows' cards leave it no room)
    const all = top()
    expect(all[all.findIndex((s) => s.do === 'still') - 1]).toEqual({ do: 'see', selector: '#homeTimeline:not([data-stage="gone"])', sizes: ['1440x900'] })
    // the draft typed and undone earlier is still in the field, so Send alone sends it (U6: Undo leaves the text intact)
    expect(still.during).toEqual([
      { do: 'press', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{c1}"] .nrow-card .reply-row > button[data-press-control="send"]' },
      { do: 'see', selector: LINE, text: 'Sent “Next week then” · Choose one option.', exact: true },
    ])
  })

  it('presses a guest\'s N where Esc leaves focus, on More\'s closed summary, with no press to move focus first', () => {
    const all = top()
    const at = all.findIndex((s) => s.do === 'key' && s.key === 'n')
    expect(all.slice(at - 3, at + 2)).toEqual([
      { do: 'key', key: 'Escape', views: ['guest'] },
      { do: 'count', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{c1}"] .nrow-card details.ask-more[open]', equals: 0, views: ['guest'] },
      { do: 'see', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{c1}"] .nrow-card details.ask-more:not([open]) > summary:focus', views: ['guest'] },
      { do: 'key', key: 'n', views: ['guest'] },
      { do: 'see', selector: '#needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{c1}"] .nrow-card .note-editor textarea', views: ['guest'] },
    ])
  })

  it('takes no fit step', () => {
    expect(flat(top()).filter((s) => s.do === 'fit')).toEqual([])
  })

  it('presses Tomorrow in More with the pointer on the short card a calm Home measured, after measuring the open list with the top bar', () => {
    // row 1 is measured again when the emptied Home gains the cancels' asks, shorter than More's list: the pointer press
    // fails when an item is under the top bar, and the measure finds the list crossing the top bar's field
    const all = top()
    const at = all.findIndex((s) => s.do === 'press' && String(s.selector).endsWith('[data-press-control="snooze:Tomorrow"]'))
    expect(at).toBeGreaterThan(0)
    expect(all[at - 1]).toEqual({
      do: 'measure',
      scope: '#topbar, #needsYouList .queue-list > .nrow[data-open="1"][data-card-id="{c1}"] .nrow-card details.ask-more[open] > .disposition-actions',
      checks: ['overlap', 'clip'],
      views: OWNER,
    })
    expect(all[at]!.views).toEqual(OWNER)
    expect(all.filter((s) => s.do === 'key' && s.key === 'Enter')).toEqual([])
  })

  it('undoes every way by the button, Z or Command-Z, in a fixed order in each view', () => {
    const all = top()
    const from = all.findIndex((s) => s.do === 'writes' && s.equals === 7)
    const to = all.findIndex((s) => s.do === 'writes' && s.equals === 0)
    const undos = (view: string) => all.slice(from + 1, to)
      .filter((s) => !s.views || s.views.includes(view))
      .flatMap((s) => (s.do === 'press' && s.selector === BTN ? ['button'] : s.do === 'key' && s.key === 'z' ? [s.meta ? 'meta' : 'z'] : []))
    const owner = ['button', 'z', 'meta', 'button', 'z', 'meta', 'button', 'z', 'z', 'button', 'meta', 'button']
    expect(undos('this-mac')).toEqual(owner)
    expect(undos('other-mac')).toEqual(owner)
    expect(undos('guest')).toEqual(['button', 'z', 'meta', 'button', 'meta'])
  })

  it('gives the page\'s 400 ms guard on a new front ask its time: three timed presses, or a poll, before a press on its controls', () => {
    // a pointer press on an answer or a pressed control of an ask that has just come forward is dropped for 400 ms (L18);
    // each press step waits 150 ms after its click, and a key none, so every step that may bring another ask forward
    // starts the count again
    const guarded = (s: Loose) => s.do === 'press' && /\.opt-pill|\[data-press-control=/.test(s.selector ?? '') && !String(s.selector).startsWith('#searchResults')
    const forward = (s: Loose) => guarded(s) || (s.do === 'press' && (s.selector === BTN || String(s.selector).endsWith('.nrow-title') || String(s.selector).startsWith('#searchResults')))
      || (s.do === 'key' && ['z', 't', 'j', 'k'].includes(s.key ?? ''))
    const c = loadCase(file)
    for (const view of ['this-mac', 'other-mac', 'guest'] as const) {
      for (const size of ['1440x900', '1000x700'] as const) {
        let presses = Number.POSITIVE_INFINITY
        for (const [i, s] of flat(stepsFor(c, view, size) as Loose[]).entries()) {
          if (guarded(s)) expect(presses, `${view} ${size} step ${i + 1}: ${s.selector}`).toBeGreaterThanOrEqual(3)
          if (s.do === 'wait') presses = Number.POSITIVE_INFINITY
          else if (forward(s)) presses = s.do === 'press' ? 1 : 0
          else if (s.do === 'press') presses += 1
        }
      }
    }
  })
})

describe('look-empty.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-empty.json')

  it('look-empty.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('expands to twelve combinations', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual(idsOf('look-empty'))
  })

  it('look-empty seeds nothing', () => {
    const c = loadCase(file)
    expect(c.seed).toEqual([])
    // a store with nothing in it: the Mac's folder holds the store alone
    expect(macFolderOf(c)).toEqual(['db'])
    expect(c.steps).toEqual([
      { do: 'picture', name: 'home' },
      { do: 'count', selector: '#needsYouList .nrow', equals: 0 },
      { do: 'count', selector: '#dashboard [data-session-card]', equals: 0 },
      // Home's timeline says there was no agent work
      { do: 'see', selector: '#homeTimeline[data-stage="full"] .tl-empty', text: 'No agent work in the last 30 minutes', exact: true },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
      { do: 'see', selector: '#sessionsIndicator .si-k', text: '0', exact: true },
      { do: 'see', selector: '#agentSlot .strip-quiet', text: '0 quiet', exact: true },
      { do: 'count', selector: '#agentSlot .ag', equals: 0 },
      { do: 'key', key: 'g' },
      { do: 'key', key: 'l' },
      { do: 'see', selector: '#agentsLead', text: '0 working, 0 quiet on This Mac', exact: true, views: ['this-mac'] },
      { do: 'see', selector: '#agentsLead', text: '0 working, 0 quiet on studio', exact: true, views: ['other-mac'] },
      { do: 'see', selector: '#agentsLead', text: '0 working, 0 quiet in shared projects', exact: true, views: ['guest'] },
      // release 5: the live picture with no agent work (L8, F6), on the Agents page G L opened, before its picture
      { do: 'see', selector: '#agentsTimeline .tl-empty', text: 'No agent work in the last 30 minutes' },
      { do: 'see', selector: '#agentsStats .stat[data-figure="time"] .stat-figure', text: '0m' },
      // PP-9: the Tokens tile's word on an empty Mac, read once usage has answered with no chat (agent-figures.js paintTokens):
      // right after G L the tile says "calculating…" while the Agents page's own range is read, so a poll comes first
      { do: 'wait', polls: 1 },
      { do: 'see', selector: '#agentsStats .stat[data-figure="tokens"] .stat-word', text: 'no tokens counted', exact: true, views: ['this-mac'] },
      { do: 'count', selector: '[data-span]', equals: 0 },
      { do: 'picture', name: 'agents' },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
    ])
  })
})

describe('look-offline.json', () => {
  const file = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases', 'look-offline.json')

  it('look-offline.json validates', () => {
    expect(validateCase(loadCase(file))).toEqual([])
  })

  it('look-offline expands to four combinations in other-mac', () => {
    expect(expandCase(loadCase(file)).map((x) => x.id)).toEqual([
      'look-offline-other-mac-dark-1440x900',
      'look-offline-other-mac-dark-1000x700',
      'look-offline-other-mac-light-1440x900',
      'look-offline-other-mac-light-1000x700',
    ])
  })

  it('look-offline opens the offline page with no seed and reads studio by name', () => {
    const c = loadCase(file)
    expect([c.page, c.views, c.seed, c.storage]).toEqual(['electron/remote-offline.html', ['other-mac'], [], undefined])
    expect(c.steps).toEqual([
      { do: 'picture', name: 'offline' },
      { do: 'see', selector: '#title', text: 'Can’t reach studio', exact: true },
      { do: 'see', selector: '#retry' },
      { do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast', 'colours'] },
    ])
  })
})

describe('the rail and keys cases (release 2)', () => {
  const dir = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases')
  const at = (name: string) => loadCase(join(dir, `${name}.json`))
  type Loose = { do: string; selector?: string; equals?: number; text?: string; views?: string[]; sizes?: string[]; dy?: number; during?: Loose[] }
  const R15 = /^The archive cross \(R15\) sits at the selected mark's top right/
  const FIFTEEN = ['garden', 'kitchen', 'orchard', 'cellar', 'porch', 'workshop', 'cottage', 'barn', 'dairy', 'field', 'hall', 'larder', 'meadow', 'shed', 'terrace']

  it.each(['look-rail-few', 'look-rail-many', 'look-rail-open', 'look-rail-peek', 'look-keys', 'look-strip'])('%s validates', (name) => {
    expect(validateCase(at(name))).toEqual([])
  })

  it('look-strip reads the strip back twice and holds the strip still through a start and an end', () => {
    const c = at('look-strip')
    type Read = { do: string; mode?: string; selectors?: string[]; op?: string; done?: boolean; during?: Read[] }
    const steps = c.steps as Read[]
    expect(steps.filter((s) => s.do === 'readback').map((s) => s.mode)).toEqual(['strip', 'strip'])
    const still = steps.find((s) => s.do === 'still')!
    expect(still.selectors).toEqual(['#agentSlot', '#sessionsIndicator', '#agentSlot .strip-items > .ag:not([hidden])', '#agentSlot .strip-rest'])
    expect(still.during!.map((s) => [s.op, s.done ?? false])).toEqual([['status', false], ['status', true]])
    expect(c.marks).toEqual(['.ag[data-working="true"] .ag-dot'])
    expect(expandCase(c)).toHaveLength(12)
  })

  it('look-strip proves at 1000x700 that an item that gave way is not drawn, and a guest that a mark that is off is not drawn', () => {
    const steps = at('look-strip').steps as Array<Loose & { exact?: boolean }>
    const gaveWay = steps.findIndex((s) => s.selector === '#agentSlot .strip-more:not([hidden])')
    // an item gave way in the owner's views at 1000x700 ("+N working" shows), so the strip's list holds one that is
    // not drawn; were it drawn, the list (overflow hidden) would hold more than its width and the clip check would find it
    expect(steps[gaveWay]).toEqual({ do: 'see', selector: '#agentSlot .strip-more:not([hidden])', text: 'working', views: ['this-mac', 'other-mac'], sizes: ['1000x700'] })
    expect(steps[gaveWay + 1]).toEqual({ do: 'measure', scope: '#agentSlot', checks: ['overlap', 'clip'], sizes: ['1000x700'] })
    // a guest's strip holds g1 alone, never asking, at both sizes: a drawn element's innerText leaves out what is not
    // drawn, so the item reads without "asking you" only when its hidden mark is not drawn
    expect(steps.filter((s) => s.exact && s.views?.join() === 'guest' && s.selector === '#agentSlot .ag[data-asking="false"]')).toEqual([
      { do: 'see', selector: '#agentSlot .ag[data-asking="false"]', text: 'Weeding the beds garden \u00b7 1m', exact: true, views: ['guest'] },
    ])
    // g1 is moved back one minute, so its age reads 1m, not "now", and keeps its width through the hold (tabular figures)
    expect(at('look-strip').seed.filter((op) => op.op === 'age' && op.session === 'g1')).toEqual([{ op: 'age', session: 'g1', minutes: 1 }])
  })

  it('look-rail-few and look-keys run in every view, look-rail-many in the owner\'s two', () => {
    expect(expandCase(at('look-rail-few')).map((x) => x.id)).toEqual(idsOf('look-rail-few'))
    expect(expandCase(at('look-keys')).map((x) => x.id)).toEqual(idsOf('look-keys'))
    expect(expandCase(at('look-rail-many')).map((x) => x.id)).toEqual(idsOf('look-rail-many').filter((id) => !id.includes('-guest-')))
  })

  it('the cases that choose a mark list the archive cross as an overlap, with R15\'s reason', () => {
    for (const name of ['look-rail-few', 'look-rail-many', 'look-rail-open']) {
      const overlap = at(name).exceptions?.overlap ?? []
      expect(overlap.map((e) => e.selector), name).toEqual(['.rail-close'])
      expect(overlap[0]!.reason, name).toMatch(R15)
    }
  })

  it('look-rail-few counts three marks for the owner and one for a guest, none of two characters, then the tip and the chip', () => {
    const c = at('look-rail-few')
    const counts = (view: 'this-mac' | 'other-mac' | 'guest') => (stepsFor(c, view) as Loose[]).filter((s) => s.do === 'count').map((s) => [s.selector, s.equals])
    expect(counts('this-mac')).toEqual([['#rail .rail-tab', 3], ['#rail .project-disc[data-chars]', 0]])
    expect(counts('other-mac')).toEqual(counts('this-mac'))
    expect(counts('guest')).toEqual([['#rail .rail-tab', 1], ['#rail .project-disc[data-chars]', 0]])
    const flow = (c.steps as Loose[]).filter((s) => s.do !== 'count').map((s) => `${s.do} ${s.selector ?? ''}`.trim())
    expect(flow).toEqual([
      // the tip on focus: a pointer resting on the closed rail pops it out after 300 ms (look-rail-peek), so G O reaches
      // garden's mark, the first in the rail
      'key', 'key', 'see #rail .rail-tab[data-project="garden"]:focus', 'see #railTip:not([hidden])', 'picture',
      'press #rail .rail-tab[data-project="garden"]', 'see #projectChip:not([hidden])', 'picture', 'measure',
      'press .project-chip-clear', 'gone #projectChip:not([hidden])', 'picture', 'measure',
      // release 7: Show names opens the rail, garden's name drawn, and Hide names closes it
      'press #railNames', 'see html[data-rail="open"]', 'see #rail .rail-tab[data-project="garden"] .rail-name', 'picture', 'measure',
      'press #railNames', 'see html[data-rail="closed"]',
    ])
  })

  it('look-rail-open runs look-rail-many\'s seed in every view at three sizes, names chosen before the page loads', () => {
    const c = at('look-rail-open')
    expect(c.seed).toEqual(at('look-rail-many').seed)
    expect(c.storage).toEqual({ 'agent-inbox-rail-open': 'true' })
    expect(expandCase(c).map((x) => x.id)).toEqual(['this-mac', 'other-mac', 'guest'].flatMap((view) => ['dark', 'light'].flatMap((theme) =>
      ['1440x900', '1280x800', '1000x700'].map((size) => `look-rail-open-${view}-${theme}-${size}`))))
    const flow = (view: 'this-mac' | 'other-mac' | 'guest', size: '1440x900' | '1280x800' | '1000x700') =>
      (stepsFor(c, view, size) as Loose[]).map((s) => `${s.do} ${(s as { key?: string }).key ?? s.selector ?? (s as { scope?: string }).scope ?? ''}`.trim())
    // open from the first paint, each name drawn, measured over the page; a chosen mark; F; then closed, and kept closed by a reload
    expect(flow('this-mac', '1440x900').slice(0, 2)).toEqual(['see html[data-rail="open"]', 'see #railNames[aria-expanded="true"]'])
    for (const view of ['this-mac', 'other-mac', 'guest'] as const) {
      expect(flow(view, '1000x700').slice(-7), view).toEqual([
        'press #railNames', 'see html[data-rail="closed"]', 'see #railNames[aria-expanded="false"]',
        'reload', 'see html[data-rail="closed"]', 'see #railNames[aria-expanded="false"]', 'picture',
      ])
    }
    // Settings and General's guide sheet beside the open rail, at 1280x800 on this Mac only
    const sheet = ['press #gear', 'see #setup:not([hidden])', 'press #settings-section-general .settings-head [data-guide]', 'see #guideSheet:not([hidden])', 'picture', 'measure #topbar, #setup, #guideSheet']
    expect(flow('this-mac', '1280x800').join('|')).toContain(sheet.join('|'))
    for (const [view, size] of [['this-mac', '1440x900'], ['other-mac', '1280x800'], ['guest', '1280x800']] as const) {
      expect(flow(view, size).join('|'), `${view} ${size}`).not.toContain('#guideSheet')
    }
    expect((stepsFor(c, 'guest', '1440x900') as Loose[]).filter((s) => s.do === 'count').map((s) => s.equals)).toEqual([1])
    expect((stepsFor(c, 'other-mac', '1440x900') as Loose[]).filter((s) => s.do === 'count').map((s) => s.equals)).toEqual([15])
  })

  it('look-rail-icons scrolls all five Projects rows into view and lets Settings finish fading in before its picture', () => {
    const c = at('look-rail-icons')
    expect(validateCase(c)).toEqual([])
    for (const size of ['1440x900', '1280x800'] as const) {
      const steps = stepsFor(c, 'this-mac', size) as (Loose & { name?: string; polls?: number })[]
      const picture = steps.findIndex((s) => s.do === 'picture' && s.name === 'settings')
      expect(steps.slice(picture - 2, picture), size).toEqual([
        { do: 'scroll', selector: '#settings-section-projects', dy: 600, views: ['this-mac'] },
        { do: 'wait', polls: 1, views: ['this-mac'] },
      ])
    }
    for (const view of ['other-mac', 'guest'] as const) expect((stepsFor(c, view, '1440x900') as Loose[]).some((s) => s.do === 'scroll'), view).toBe(false)
  })

  it('look-rail-many seeds FIFTEEN, an ask in cellar and an archived attic, and scrolls the rail before the hold', () => {
    const c = at('look-rail-many')
    expect(c.seed.filter((op) => op.op === 'status').map((op) => (op as { project: string }).project)).toEqual([...FIFTEEN, 'attic'])
    expect(c.seed.at(-1)).toEqual({ op: 'close', project: 'attic' })
    const steps = c.steps as Loose[]
    expect(steps.filter((s) => s.do === 'count').map((s) => [s.selector, s.equals])).toEqual([['#rail .rail-tab', 15], ['#rail .project-disc[data-chars="2"]', 2]])
    const scroll = steps.findIndex((s) => s.do === 'scroll')
    const still = steps.findIndex((s) => s.do === 'still')
    expect(steps[scroll]).toEqual({ do: 'scroll', selector: '#rail', dy: 400 })
    // a mark holds focus while the rail scrolls and polls: a rebuild hands it back without scrolling to it (R12)
    expect(steps[scroll - 1]).toEqual({ do: 'press', selector: '#rail .rail-row:first-child .rail-tab' })
    expect(still).toBe(scroll + 1)
    expect(steps[still]!.during!.map((s) => s.do)).toEqual(['seed'])
    // F over the scrolled rail, a mark cut at its top among them (Y6), then Escape before the last mark is pressed
    expect(steps.slice(still + 1, still + 7).map((s) => `${s.do} ${(s as { key?: string }).key ?? s.selector ?? ''}`.trim())).toEqual([
      'key f', 'see html.keys-shown', 'picture', 'key Escape', 'gone html.keys-shown', 'press #rail .rail-row:last-child .rail-tab',
    ])
    // the trigger opens the launcher on its archived group, which lies over the page in the top layer, so it is
    // measured alone, as look-dialogs measures it
    expect(steps.slice(-5).map((s) => `${s.do} ${s.selector ?? (s as { scope?: string }).scope ?? ''}`.trim())).toEqual([
      'press #closedProjectsTrigger', 'see #launcher .search-result-group[data-launcher-kind="Archived project"] > .search-result-group-label',
      'see #launcher .search-result-group[data-launcher-kind="Archived project"] .search-result-main', 'picture', 'measure #launcher',
    ])
    expect(steps.at(-4)!.text).toBe('Archived projects (1)')
    // WP-14: attic's own row is listed in the group
    expect(steps.at(-3)).toMatchObject({ text: 'attic', exact: true })
    // the hold keeps the trigger still, as before
    expect(steps.find((s) => s.do === 'still') as { selectors?: string[] }).toMatchObject({ selectors: ['#rail .rail-row:last-child .rail-tab', '#closedProjectsTrigger'] })
    expect(JSON.stringify(c)).not.toMatch(/closedProjectsPopover/)
  })

  it('look-keys presses each G key, M and S on this Mac only, then F, Escape and ?', () => {
    const c = at('look-keys')
    const keys = (view: 'this-mac' | 'other-mac' | 'guest') => (stepsFor(c, view) as Array<Loose & { key?: string }>).filter((s) => s.do === 'key').map((s) => s.key).join(' ')
    // release 7: [ opens the rail's names and closes them, before F
    expect(keys('this-mac')).toBe('g d g i g p g f Escape g n g h g c Escape g m g s g a g o g l [ [ f Escape ?')
    expect(keys('other-mac')).toBe('g d g i g p g f Escape g n g h g c Escape g a g o g l [ [ f Escape ?')
    expect(keys('guest')).toBe(keys('other-mac'))
    expect(c.seed[0]).toEqual({ op: 'mesh' })
  })

  it('look-keys sees the ask in front\'s title focused after G D: Home shows from the start, so only the focus proves the key, and with the ask waiting Home hides its lanes (#dashboard), so G D lands on the ask', () => {
    for (const view of ['this-mac', 'other-mac', 'guest'] as const) {
      const steps = stepsFor(at('look-keys'), view) as Array<Loose & { key?: string; selector?: string }>
      const d = steps.findIndex((s, i) => s.key === 'd' && steps[i - 1]?.key === 'g')
      expect(steps[d + 1], view).toEqual({ do: 'see', selector: '#askTitle:focus' })
    }
  })

  it('look-keys sees Chats after G C for the owner, and All with no Chats chip for a guest, who has no chats, and Find\'s field focused in every view', () => {
    const sees = (view: 'this-mac' | 'other-mac' | 'guest') => {
      const steps = stepsFor(at('look-keys'), view) as Array<Loose & { key?: string; selector?: string }>
      const c = steps.findIndex((s, i) => s.key === 'c' && steps[i - 1]?.key === 'g')
      const next = steps.slice(c + 1)
      return next.slice(0, next.findIndex((s) => s.do !== 'see')).map((s) => s.selector)
    }
    // G C opens Find with its field focused (openFind's focus: 'field') in every view, a guest's All included
    for (const view of ['this-mac', 'other-mac'] as const) {
      expect(sees(view)).toEqual(['#find:not([hidden]) [data-find-chip="chats"][aria-pressed="true"]', '#findQuery:focus'])
    }
    expect(sees('guest')).toEqual(['#find:not([hidden]) [data-find-chip="all"][aria-pressed="true"]', '#find:not([hidden]) [data-find-chip="chats"][hidden]', '#findQuery:focus'])
  })
})

describe('the live picture cases (release 5, P1, P2, P7)', () => {
  const dir = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases')
  const at = (name: string) => loadCase(join(dir, `${name}.json`))
  type Loose = { do: string; selector?: string; mode?: string; key?: string; views?: string[]; op?: string; session?: string; minutes?: number; silent?: boolean }
  const DESIGN_9 = 'Design 9: under 3:1, a known exception to section 3: '

  it('look-timeline validates, runs in every view, and starts on Agents with the pills and rails read back', () => {
    const c = at('look-timeline')
    expect(validateCase(c)).toEqual([])
    expect(expandCase(c).map((x) => x.id)).toEqual(idsOf('look-timeline'))
    expect((c.steps as Loose[]).slice(0, 10)).toEqual([
      { do: 'wait', polls: 1 },
      { do: 'press', selector: 'button.tab[data-tab="agents"]' },
      { do: 'see', selector: '#agentsTimeline .tl:not([hidden])' },
      // a readback passes when nothing is drawn, so the pills and the plan row's rail are counted before it (PP-1), and
      // every rail: kitchen's open ask, orchard's plan row and orchard's ask
      { do: 'count', selector: '#agentsTimeline .tl-pill', equals: 4, views: ['this-mac', 'other-mac'] },
      { do: 'count', selector: '#agentsTimeline .tl-pill', equals: 1, views: ['guest'] },
      { do: 'count', selector: '#agentsTimeline .tl-rail[data-ask^="row:"]', equals: 1, views: ['this-mac', 'other-mac'] },
      { do: 'count', selector: '#agentsTimeline .tl-rail', equals: 3, views: ['this-mac', 'other-mac'] },
      { do: 'readback', mode: 'pills' },
      { do: 'readback', mode: 'rails' },
      { do: 'count', selector: '#agentsTimeline .tl [tabindex], #agentsTimeline .tl button, #agentsTimeline .tl a, #agentsTimeline .tl input', equals: 0 },
    ])
    // PP-6: a run with no exception for the pills found no pill text under the floor. PQ-2: the tail's hatch holds no
    // text, so an exception for it excepted nothing; the case has no exception of any kind
    expect(c.exceptions).toBeUndefined()
  })

  it('look-timeline ages every claim it reads, after its last call, the one that ends before it ends (C103)', () => {
    const seed = at('look-timeline').seed as Loose[]
    const ages = seed.filter((op) => op.op === 'age')
    expect(ages).toEqual([
      { op: 'age', session: 'c1', minutes: 5 },
      { op: 'age', session: 'g1', minutes: 14 },
      { op: 'age', session: 'k1', minutes: 9 },
      { op: 'age', session: 'o1', minutes: 20, silent: true },
    ])
    // each age comes after every MCP call of its session but c1's done, which would leave no open claim to move
    const lastCall = (session: string) => seed.findLastIndex((op) => op.session === session && (op.op === 'status' || op.op === 'flag' || op.op === 'row'))
    for (const age of ages.filter((op) => op.session !== 'c1')) expect(seed.indexOf(age), age.session).toBeGreaterThan(lastCall(age.session!))
    const c1Done = seed.findIndex((op) => op.session === 'c1' && (op as { done?: boolean }).done === true)
    expect(seed.indexOf(ages[0]!)).toBe(c1Done - 1)
    // the working, the asking and the ending claims are moved back by different spans of at least three minutes
    const minutes = ages.slice(0, 3).map((op) => op.minutes!).sort((a, b) => a - b)
    expect(minutes[0]).toBeGreaterThanOrEqual(3)
    expect(minutes[1]! - minutes[0]!).toBeGreaterThanOrEqual(3)
    expect(minutes[2]! - minutes[1]!).toBeGreaterThanOrEqual(3)
  })

  it('look-timeline moves what the seed made at run time back, so each rail and line has length and no mark sits on now (C106)', () => {
    const seed = at('look-timeline').seed as Array<Loose & { ref?: string; answered?: number; message?: string; board?: string; label?: string }>
    const backs = seed.filter((op) => op.op === 'back')
    expect(backs).toEqual([
      { op: 'back', ref: 'q1', minutes: 9 },
      { op: 'back', ref: 'q2', minutes: 7, answered: 4 },
      { op: 'back', ref: 'd1', minutes: 3 },
      { op: 'back', session: 'g1', message: 'Check the hose', minutes: 6 },
      { op: 'back', session: 'o1', board: 'Orchard plan', label: 'Choose the ladder', minutes: 16 },
      { op: 'back', ref: 'q3', minutes: 4 },
      { op: 'back', ref: 'q4', minutes: 22, answered: 12 },
    ])
    // the open ask's rail runs about 9 minutes (the plan's sketch) and the plan row's is visibly longer
    expect(backs[0]!.minutes).toBe(9)
    expect(backs[4]!.minutes! - backs[0]!.minutes!).toBeGreaterThanOrEqual(5)
    // the answered ask's line is at least two minutes wide
    expect(backs[1]!.minutes! - backs[1]!.answered!).toBeGreaterThanOrEqual(2)
    // the hand-over (the done note) and the message sit two minutes or more off the now line and three apart
    expect(backs[2]!.minutes).toBeGreaterThanOrEqual(2)
    expect(backs[3]!.minutes! - backs[2]!.minutes!).toBeGreaterThanOrEqual(3)
    // each comes after everything that made what it moves, the claims' ages included
    const lastAge = seed.findLastIndex((op) => op.op === 'age')
    for (const op of backs) expect(seed.indexOf(op)).toBeGreaterThan(lastAge)
    expect(seed.find((op) => op.op === 'flag' && op.ref === 'd1')).toMatchObject({ session: 'c1', kind: 'done' })
  })

  it('look-timeline measures every rail and answered line it draws, and pictures the session lane the small window hides (C106)', () => {
    const steps = at('look-timeline').steps as Array<Loose & { boxed?: string[]; scope?: string; text?: string; name?: string; sizes?: string[] }>
    expect(steps.filter((s) => s.do === 'measure').map((s) => [s.scope, s.boxed])).toEqual([
      ['body', ['.tl-mark[data-mark="done"] svg', '.tl-mark[data-mark="answer"]', '.tl-rail']],
      ['#dashFocus .sp-lane', ['.tl-rail', '.tl-mark[data-mark="answer"]']],
      ['#dashFocus .sp-lane', ['.tl-mark[data-mark="answer"]']],
    ])
    expect(steps.filter((s) => s.do === 'picture').map((s) => s.name)).toEqual(['agents', 'hover', 'session-asks', 'session', 'session-lane'])
    // PP-7: the lane says how long it worked, not only that it worked
    expect(steps.filter((s) => s.do === 'see' && s.selector === '#dashFocus .sp-lane-head').map((s) => s.text)).toEqual(['Working', 'of the last 30m'])
    expect(steps.slice(-2)).toEqual([
      { do: 'hover', selector: '#dashFocus .sp-lane .tl-log', views: ['this-mac', 'other-mac'], sizes: ['1000x700'] },
      { do: 'picture', name: 'session-lane', views: ['this-mac', 'other-mac'], sizes: ['1000x700'] },
    ])
  })

  it('look-timeline pictures kitchen\'s lane before the `1` key, where an open ask\'s rail and an answer under the pill overlap in time, and measures both (PQ-4, C107)', () => {
    const c = at('look-timeline')
    const seed = c.seed as Array<Loose & { ref?: string; minutes?: number; answered?: number }>
    // q1 is open from 9 minutes back and q2 was asked 7 back and answered 4 back, both kitchen's: the two overlap in time
    const q1 = seed.find((op) => op.op === 'back' && op.ref === 'q1')!
    const q2 = seed.find((op) => op.op === 'back' && op.ref === 'q2')!
    expect(q1.minutes).toBeGreaterThan(q2.minutes!)
    expect(q2.answered).toBeGreaterThan(0)
    const steps = c.steps as Array<Loose & { boxed?: string[]; scope?: string; checks?: string[]; name?: string; dy?: number; selector?: string; sizes?: string[]; views?: string[] }>
    const owner = ['this-mac', 'other-mac']
    const readback = steps.findIndex((s) => s.do === 'readback' && s.selector === '#dashFocus .sp-lane')
    const key = steps.findIndex((s) => s.do === 'key' && s.key === '1')
    // the rail and the line are measured at rest, then pictured the way session-lane is: a hover on the log brings the
    // lane into view in the small window
    expect(steps.slice(readback + 1, key)).toEqual([
      { do: 'measure', scope: '#dashFocus .sp-lane', checks: ['clip', 'contrast', 'colours'], boxed: ['.tl-rail', '.tl-mark[data-mark="answer"]'], views: owner },
      { do: 'hover', selector: '#dashFocus .sp-lane .tl-log', views: owner, sizes: ['1000x700'] },
      { do: 'picture', name: 'session-asks', views: owner },
    ])
    // a press on the lane's head (it holds no control) puts the pointer at rest, as the later boxed measure needs, and
    // only after the key: a press before it would take the focus off the ask the key answers. A wheel back up leaves
    // the page as the later pictures found it
    const session = steps.findIndex((s) => s.do === 'picture' && s.name === 'session')
    expect(steps.slice(session - 2, session)).toEqual([
      { do: 'press', selector: '#dashFocus .sp-lane-head', views: owner },
      { do: 'scroll', selector: '#dashFocus .sp-lane', dy: -2000, views: owner, sizes: ['1000x700'] },
    ])
    expect(session).toBeGreaterThan(key)
  })

  it('look-timeline draws an answered ask in a gap, so the words beside its line are seen and measured (finding A)', () => {
    const c = at('look-timeline')
    const seed = c.seed as Array<Loose & { ref?: string; answered?: number; minutes?: number }>
    // cellar asked and was answered before its claim, so no solid part of a pill covers the line
    expect(seed.find((op) => op.op === 'flag' && op.ref === 'q4')).toMatchObject({ session: 'c1', kind: 'question' })
    const reply = seed.findIndex((op) => op.op === 'reply' && op.ref === 'q4')
    expect(reply).toBeGreaterThan(seed.findIndex((op) => op.op === 'flag' && op.ref === 'q4'))
    const back = seed.find((op) => op.op === 'back' && op.ref === 'q4')!
    const c1Age = seed.find((op) => op.op === 'age' && op.session === 'c1')!
    expect(back.answered!).toBeGreaterThan(c1Age.minutes!)
    // a line of eight minutes or more leaves the words room at 1000x700
    expect(back.minutes! - back.answered!).toBeGreaterThanOrEqual(8)
    const steps = c.steps as Array<Loose & { text?: string; name?: string }>
    const words = steps.findIndex((s) => s.do === 'see' && s.selector === '#agentsTimeline .tl-mark-words:not([hidden])')
    expect(steps[words]).toMatchObject({ text: 'asked you', views: ['this-mac', 'other-mac'] })
    expect(words).toBeLessThan(steps.findIndex((s) => s.do === 'picture' && s.name === 'agents'))
  })

  it('look-timeline proves the `1` key answered kitchen\'s ask, by no rail left on the session page once its hold has sent it (PP-2)', () => {
    const steps = at('look-timeline').steps as Loose[]
    const key = steps.findIndex((s) => s.do === 'key' && s.key === '1')
    expect(key).toBeGreaterThan(0)
    // the answer waits 5 seconds under the Undo line; four polls let it reach the server before the rails are read back
    expect(steps.slice(key, key + 4)).toEqual([
      { do: 'key', key: '1', views: ['this-mac', 'other-mac'] },
      { do: 'wait', polls: 4 },
      { do: 'count', selector: '#dashFocus .tl-rail', equals: 0, views: ['this-mac', 'other-mac'] },
      { do: 'readback', mode: 'rails', selector: '#dashFocus .sp-lane', views: ['this-mac', 'other-mac'] },
    ])
  })

  it('look-timeline proves a guest\'s own view and the owner\'s session page by its rails', () => {
    const c = at('look-timeline')
    const guest = (stepsFor(c, 'guest') as Loose[]).filter((s) => s.views?.join() === 'guest')
    expect(guest.map((s) => s.selector)).toEqual([
      '#agentsTimeline .tl-pill', '#agentsTimeline .tl-mark[data-mark="message"]', '#agentsTimeline .tl-row', '#agentsTimeline .tl-rail',
    ])
    expect((stepsFor(c, 'this-mac') as Loose[]).filter((s) => s.do === 'readback').map((s) => [s.mode, s.selector])).toEqual([
      ['pills', undefined], ['rails', undefined], ['rails', '#dashFocus .sp-lane'], ['rails', '#dashFocus .sp-lane'],
    ])
    expect((stepsFor(c, 'guest') as Loose[]).filter((s) => s.do === 'readback').map((s) => s.mode)).toEqual(['pills', 'rails'])
  })

  it('look-agent-time validates, runs in every view, and reads the figures back at each range', () => {
    const c = at('look-agent-time')
    expect(validateCase(c)).toEqual([])
    expect(expandCase(c).map((x) => x.id)).toEqual(idsOf('look-agent-time'))
    const steps = c.steps as Loose[]
    expect(steps.slice(0, 5)).toEqual([
      { do: 'wait', polls: 1 },
      { do: 'press', selector: 'button.tab[data-tab="agents"]' },
      { do: 'count', selector: '#agentsStats .stat', equals: 3, views: ['this-mac', 'other-mac'] },
      { do: 'count', selector: '#agentsStats .stat', equals: 2, views: ['guest'] },
      { do: 'readback', mode: 'figures' },
    ])
    expect(steps.filter((s) => s.do === 'press').map((s) => s.selector)).toEqual([
      'button.tab[data-tab="agents"]', '#agentsRange [data-range="30d"]', '#agentsRange [data-range="7d"]', '#agentsRange [data-range="24h"]',
    ])
    expect(steps.filter((s) => s.do === 'readback').map((s) => s.mode)).toEqual(['figures', 'figures', 'figures', 'figures'])
    expect(c.exceptions).toEqual({ contrast: [{ selector: '.stat-chart', reason: `${DESIGN_9}the chart fills, which are decoration.` }] })
    expect(c.seed).toEqual([
      { op: 'status', session: 'g1', project: 'garden', agent: 'claude-code', doing: 'Weeding the beds' },
      { op: 'age', session: 'g1', minutes: 6 },
      { op: 'past', session: 'attic-old', project: 'attic', agent: 'copilot', doing: 'Boxing the books', ago: 2880, minutes: 90 },
      { op: 'past', session: 'cellar-old', project: 'cellar', agent: 'opencode', doing: 'Stacking the jars', ago: 28800, minutes: 120 },
    ])
  })
})

describe('every case', () => {
  const dir = join(import.meta.dirname, '..', 'scripts', 'look-proof', 'cases')
  type Loose = { do: string; checks?: string[]; during?: Loose[] }
  const all = (steps: Loose[]): Loose[] => steps.flatMap((s) => [s, ...all(s.during ?? [])])

  it('turns colours on in every case and cvd in look-agents only (P14)', () => {
    const names = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort()
    for (const name of names) {
      const c = loadCase(join(dir, `${name}.json`))
      const measures = all(c.steps as Loose[]).filter((s) => s.do === 'measure')
      for (const s of measures.filter((m) => m.checks?.includes('contrast'))) {
        expect(s.checks?.[s.checks.indexOf('contrast') + 1], name).toBe('colours')
      }
      const cvd = measures.filter((m) => m.checks?.includes('cvd'))
      if (name === 'look-agents') {
        expect(cvd).toHaveLength(1)
        expect(c.pairs).toHaveLength(35)
      } else {
        expect(cvd, name).toEqual([])
        expect(c.pairs, name).toBeUndefined()
      }
    }
  })
})
