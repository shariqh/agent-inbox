import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { emptyState, launcherGroups } from '../public/launcher.js'
import { ACTIONS } from '../public/palette.js'
import { SETTINGS_GROUPS } from '../public/settings-groups.js'
import { SETTINGS_INDEX } from '../public/settings-index.js'
import { GUIDE_ORDER, buildGuideModule, checkGuidePage, guideLabels, labelDrawn } from '../scripts/guide-pages.mjs'

const root = resolve(process.cwd())
const guideDir = join(root, 'docs', 'guide')
const read = (id: string) => readFileSync(join(guideDir, `${id}.md`), 'utf8')

const GOOD = [
  '# A page',
  '',
  'This page says one short thing.',
  '',
  '## Do the thing',
  '',
  '1. Open **Settings**.',
  '2. Press **Check now**.',
  '',
  '## What you should see',
  '',
  'The thing is done.',
  '',
  '## If something’s off',
  '',
  '- First problem.',
  '- Second problem.',
  '- Third problem.',
  '',
].join('\n')

const swap = (from: string, to: string) => GOOD.replace(from, to)

// G5: every setting in the index is named on its group's guide page
const named = (label: string, page: string) => new RegExp(`(?<![\\p{L}\\p{N}])${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(read(page).replace(/\*\*/g, ''))
const pageOf = (group: string) => SETTINGS_GROUPS.find((g) => g.id === group)!.guide
it('names every setting in the index on its group\'s guide page (G5)', () => {
  expect(SETTINGS_INDEX.filter((e) => !named(e.label, pageOf(e.group))).map((e) => e.id)).toEqual([])
})

function literalTexts(name: string, source: string): string[] {
  const texts: string[] = []
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS)
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) texts.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return texts
}

// the element text inside markup held in a string: `<button>Check now</button>` draws "Check now"
function markupTexts(texts: string[]): string[] {
  return texts.flatMap((text) => [...text.matchAll(/>([^<>]+)</g)].map((match) => match[1]!))
}

// A fold row of the action table is listed by another row (a Go to command, a Setting), so its name is never drawn.
const NEVER_DRAWN: ReadonlySet<string> = new Set(ACTIONS.filter((a) => a.run.type === 'fold').map((a) => a.name))

// the text a label can be drawn from: string literals of the scripts, element text of the page; never comments
function drawnTexts(): string[] {
  // not the generated pages themselves: they hold every label in quotes and would vouch for themselves
  const scripts = readdirSync(join(root, 'public')).filter((name) => name.endsWith('.js') && name !== 'guide-pages.js').map((name) => join(root, 'public', name))
  scripts.push(join(root, 'electron', 'help-menu.cjs'))
  const texts = scripts.filter((file) => existsSync(file)).flatMap((file) => {
    const literals = literalTexts(file, readFileSync(file, 'utf8'))
    return file === join(root, 'public', 'palette.js') ? literals.filter((text) => !NEVER_DRAWN.has(text)) : literals
  })
  texts.push(...markupTexts(texts))
  const html = readFileSync(join(root, 'public', 'index.html'), 'utf8')
  for (const match of html.matchAll(/>([^<>]+)</g)) texts.push(match[1]!)
  return texts
}

describe('guide pages', () => {
  it('every page in GUIDE_ORDER exists and no other file is in docs/guide', () => {
    expect(GUIDE_ORDER).toHaveLength(14)
    expect(readdirSync(guideDir).sort()).toEqual(GUIDE_ORDER.map((id: string) => `${id}.md`).sort())
  })

  it('every page passes checkGuidePage', () => {
    for (const id of GUIDE_ORDER) expect({ id, problems: checkGuidePage(id, read(id)) }).toEqual({ id, problems: [] })
  })

  it('a good sample passes checkGuidePage', () => {
    expect(checkGuidePage('sample', GOOD)).toEqual([])
  })

  it('checkGuidePage refuses what a page must not hold', () => {
    const bad: Record<string, string> = {
      backtick: swap('Open **Settings**.', 'Open `Settings`.'),
      'home path': swap('Open **Settings**.', 'Open ~/x for the file.'),
      'absolute path': swap('Open **Settings**.', 'Open /Users/someone for the file.'),
      'file name': swap('Open **Settings**.', 'Edit mesh.json by hand.'),
      'variable name': swap('Open **Settings**.', 'Set AGENT_INBOX_DB first.'),
      npm: swap('Open **Settings**.', 'Run npm run build.'),
      npx: swap('Open **Settings**.', 'Run npx something.'),
      meshctl: swap('Open **Settings**.', 'Run meshctl status.'),
      brew: swap('Open **Settings**.', 'Run brew install it.'),
      sudo: swap('Open **Settings**.', 'Run sudo it.'),
      'gh auth': swap('Open **Settings**.', 'Run gh auth login.'),
      'tailscale serve': swap('Open **Settings**.', 'Run tailscale serve now.'),
      flag: swap('Open **Settings**.', 'Pass --apply to it.'),
      'two summary sentences': swap('This page says one short thing.', 'This page says one thing. It says another.'),
      'long summary': swap('This page says one short thing.', 'This page says one thing that goes on and on and on and on and on and on and on and on and on and on.'),
      'six bullets': swap('- Third problem.\n', '- Third problem.\n- Fourth.\n- Fifth.\n- Sixth.\n'),
      'two bullets': swap('- Third problem.\n', ''),
      'file link': swap('Open **Settings**.', 'See [x](file.md) now.'),
      'relative link': swap('Open **Settings**.', 'See [x](../other) now.'),
      'unknown guide link': swap('Open **Settings**.', 'See [x](guide:nowhere) now.'),
      html: swap('Open **Settings**.', 'Open <b>Settings</b>.'),
      image: swap('Open **Settings**.', 'Open ![x](https://example.com/x.png).'),
      'code fence': swap('Open **Settings**.', 'Open it.\n```\nx\n```'),
      'no steps': swap('1. Open **Settings**.\n2. Press **Check now**.\n', 'Just open it.\n'),
      'no what you should see': swap('## What you should see', '## Result'),
      'wrong order': GOOD.replace('## What you should see\n\nThe thing is done.\n\n', '').replace('## If something’s off', '## If something’s off').concat('\n## What you should see\n\nLate.\n'),
      'straight apostrophe': swap('## If something’s off', "## If something's off"),
      'no title': GOOD.replace('# A page\n\n', ''),
    }
    for (const [name, markdown] of Object.entries(bad)) {
      expect({ name, problems: checkGuidePage('sample', markdown).length > 0 }).toEqual({ name, problems: true })
    }
  })

  it('allows https and known guide links', () => {
    const linked = swap('Open **Settings**.', 'See [the releases](https://github.com/shariqh/agent-inbox/releases) and [Agents](guide:agents).')
    expect(checkGuidePage('sample', linked)).toEqual([])
    const dev = swap('Open **Settings**.', 'See [the developer guide](https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md).')
    expect(checkGuidePage('sample', dev)).toEqual([])
  })

  it('every bold label is drawn by the app', () => {
    const texts = drawnTexts()
    for (const id of GUIDE_ORDER) {
      for (const label of guideLabels(read(id))) {
        expect({ page: id, label, drawn: labelDrawn(label, texts) }).toEqual({ page: id, label, drawn: true })
      }
    }
  })

  it('labelDrawn matches whole drawn texts only', () => {
    expect(labelDrawn('Check now', ['Check now'])).toBe(true)
    expect(labelDrawn('Check now', ['  Check now '])).toBe(true)
    expect(labelDrawn('Check', ['Check now'])).toBe(false)
    expect(labelDrawn('Key', ['Keyboard'])).toBe(false)
    expect(labelDrawn('X', ['// "X"'])).toBe(false)
    expect(labelDrawn('X', ['see "X" for more'])).toBe(false)
    expect(labelDrawn('Zoom In', [])).toBe(true)
    expect(labelDrawn('Zoom Out', [])).toBe(true)
    expect(labelDrawn('Actual Size', [])).toBe(true)
    expect(labelDrawn('Zoom', [])).toBe(false)
  })

  it('literalTexts reads string literals and templates, not comments', () => {
    const source = "// 'Start here'\n/* \"Start here\" */\nconst a = 'Alpha'\nconst b = `Beta ${a} Gamma`\n"
    expect(literalTexts('x.js', source)).toEqual(['Alpha', 'Beta ', ' Gamma'])
  })

  it('guideLabels lists the text of every bold span', () => {
    expect(guideLabels('Press **Check now** or **Cancel**, not *this*.')).toEqual(['Check now', 'Cancel'])
  })

  it('counts element text in markup held in a script string, and never a comment', () => {
    const drawn = (source: string) => {
      const literals = literalTexts('x.js', source)
      return [...literals, ...markupTexts(literals)]
    }
    expect(labelDrawn('Check now', drawn('el.innerHTML = `<button>Check now</button>`'))).toBe(true)
    expect(labelDrawn('Check now', drawn("el.innerHTML = '<p>Wait</p><button> Check now </button>'"))).toBe(true)
    expect(labelDrawn('Check now', drawn('// el.innerHTML = `<button>Check now</button>`'))).toBe(false)
    expect(labelDrawn('Check', drawn('el.innerHTML = `<button>Check now</button>`'))).toBe(false)
  })

  it('the agents page sends a missed wake to logs that exist', () => {
    const text = read('agents')
    expect(text).toContain('Read the Wake hooks log.')
    expect(text).toContain('Started session entry')
    expect(text).not.toContain('named after your agent')
  })

  it('public/guide-pages.js is what the generator writes', () => {
    expect(readFileSync(join(root, 'public', 'guide-pages.js'), 'utf8')).toBe(buildGuideModule(guideDir))
  })

  it('the generated module lists every page in order with its title and one-sentence summary', async () => {
    const { GUIDE_PAGES } = await import('../public/guide-pages.js')
    expect(GUIDE_PAGES.map((page: { id: string }) => page.id)).toEqual([...GUIDE_ORDER])
    expect(Object.isFrozen(GUIDE_PAGES)).toBe(true)
    for (const page of GUIDE_PAGES as readonly { id: string; title: string; summary: string; markdown: string }[]) {
      expect(page.markdown).toBe(read(page.id))
      expect(page.markdown.startsWith(`# ${page.title}\n`)).toBe(true)
      expect(page.markdown).toContain(`\n\n${page.summary}\n\n## `)
    }
  })

  it('the general page teaches the launcher by its real button, tiles and keys', () => {
    const page = read('general')
    const names = [...page.matchAll(/^## (.*)$/gm)].map((match) => match[1])
    expect(names.slice(names.indexOf('Find the keyboard shortcuts'))).toEqual(['Find the keyboard shortcuts', 'Go to or do anything', 'What you should see', 'If something’s off'])
    const section = page.split('\n## ').find((part) => part.startsWith('Go to or do anything\n'))!
    const steps = section.split('\n').filter((line) => /^\d+\. \S/.test(line))
    expect(steps.length).toBeGreaterThanOrEqual(4)
    expect(steps.length).toBeLessThanOrEqual(6)
    // the button's words are the ones the top bar draws, and the first step names it and the keys
    expect(readFileSync(join(root, 'public', 'index.html'), 'utf8')).toContain('<span>Go to or do anything</span>')
    expect(steps[0]).toContain('**Go to or do anything**')
    expect(steps[0]).toContain('Command-K')
    expect(steps[0]).toContain('Control-K')
    expect(steps[0]).toContain('slash key')
    // the four tiles named are the launcher's own, in its order, and so is the first tile's other title
    const tiles = emptyState({ queue: [{ id: 'a' }], working: 0, plans: [], recent: [] }).tiles.map((tile) => tile.title)
    expect(tiles).toEqual(['Answer the next ask', 'See what agents do', 'Open a plan', 'Find something old'])
    for (const title of tiles) expect(steps[1]).toContain(`**${title}**`)
    expect(steps[1]).toContain(`**${emptyState({ queue: [], working: 0, plans: [], recent: [] }).tiles[0]!.title}**`)
    expect(steps[2]).toContain('Command-Enter')
    expect(steps[4]).toContain('**Dismiss**')
    expect(steps[4]).toContain('**Note**')
    expect(ACTIONS.filter((action) => action.name === 'Dismiss' || action.name === 'Note')).toHaveLength(2)
    expect(steps.at(-1)).toContain('Escape')
    // the launcher finds the task by the words a person types, through its Guide row
    const entry = { id: 'guide:general', kind: 'Guide', title: 'General settings', sub: 'Guide', keywords: ['Go to or do anything'], project: null, weak: false, keys: '', guest: true, action: { type: 'guide', id: 'general' } } as const
    for (const query of ['do anything', 'go to or do', 'go to or do anything']) {
      expect({ query, found: launcherGroups(query, { entries: [{ ...entry, keywords: [...entry.keywords] }], records: [], findCount: 0 }).groups.flatMap((g) => g.items.map((item) => item.id)) }).toEqual({ query, found: ['guide:general'] })
    }
  })

  it('each page carries its task headings', async () => {
    // the generated module holds one page per line, as JSON
    const built = buildGuideModule(guideDir).split('\n').filter((line: string) => line.startsWith('  {'))
      .map((line: string) => JSON.parse(line.trim().replace(/,$/, '')) as { id: string; headings: unknown })
    expect(built.map((page) => page.id)).toEqual([...GUIDE_ORDER])
    expect(built.find((page) => page.id === 'general')!.headings)
      .toEqual(['Change how Agent Inbox looks', 'Show project names in the rail', 'Make text bigger or smaller', 'Set copying and token counting', 'Find the keyboard shortcuts', 'Go to or do anything'])
    for (const page of built) {
      const headings = page.headings as string[]
      expect({ id: page.id, list: Array.isArray(headings) }).toEqual({ id: page.id, list: true })
      expect({ id: page.id, empty: headings.length === 0 }).toEqual({ id: page.id, empty: false })
      expect(headings.every((heading) => typeof heading === 'string')).toBe(true)
      expect(headings).not.toContain('What you should see')
      expect(headings).not.toContain('If something’s off')
    }
    const { GUIDE_PAGES } = await import('../public/guide-pages.js')
    expect(GUIDE_PAGES.every((page) => Array.isArray(page.headings))).toBe(true)
  })
})
