import { describe, expect, it } from 'vitest'
import { fileLabel, findPlainLinks, githubRef, linkedHtml, webLabel } from '../public/links.js'
import type { FoundLink } from '../public/links.js'
import { renderStructuredText } from '../public/structured-text.js'
import { cardLinks } from '../public/link-strip.js'

const REPO = 'shariqh/agent-inbox'

// What one run of plain text yields: [kind, text, target] per link, in order.
function found(text: string, repo: string | null = REPO): Array<[string, string, string]> {
  return findPlainLinks(text, 0, text.length, { repo }).map((link) => [
    link.kind,
    link.text,
    link.kind === 'file' ? link.path : link.url,
  ])
}

describe('GitHub references (issue #300)', () => {
  it.each([
    ['See #287.', 'issue', '#287', 'https://github.com/shariqh/agent-inbox/issues/287'],
    ['PR #284 is green', 'pr', '#284', 'https://github.com/shariqh/agent-inbox/pull/284'],
    ['merged PR#284 today', 'pr', '#284', 'https://github.com/shariqh/agent-inbox/pull/284'],
    ['the pull request #12 needs review', 'pr', '#12', 'https://github.com/shariqh/agent-inbox/pull/12'],
    ['Fixes #3', 'issue', '#3', 'https://github.com/shariqh/agent-inbox/issues/3'],
    ['blocked on issue #5 still', 'issue', '#5', 'https://github.com/shariqh/agent-inbox/issues/5'],
    ['Answer-back (#7)', 'issue', '#7', 'https://github.com/shariqh/agent-inbox/issues/7'],
    ["PR #12's checks", 'pr', '#12', 'https://github.com/shariqh/agent-inbox/pull/12'],
    ['Refs: #301', 'issue', '#301', 'https://github.com/shariqh/agent-inbox/issues/301'],
    ['see shariqh/other#12 too', 'issue', 'shariqh/other#12', 'https://github.com/shariqh/other/issues/12'],
    ['and octo-org/repo.js#4', 'issue', 'octo-org/repo.js#4', 'https://github.com/octo-org/repo.js/issues/4'],
    ['PR shariqh/other#9 merged', 'pr', 'shariqh/other#9', 'https://github.com/shariqh/other/pull/9'],
  ])('links %j', (text, kind, label, url) => {
    expect(found(text)).toEqual([[kind, label, url]])
  })

  it('finds several references in one run and keeps prose between them', () => {
    expect(found('#287, #288 and #290; also (#12)–#15')).toEqual([
      ['issue', '#287', 'https://github.com/shariqh/agent-inbox/issues/287'],
      ['issue', '#288', 'https://github.com/shariqh/agent-inbox/issues/288'],
      ['issue', '#290', 'https://github.com/shariqh/agent-inbox/issues/290'],
      ['issue', '#12', 'https://github.com/shariqh/agent-inbox/issues/12'],
      ['issue', '#15', 'https://github.com/shariqh/agent-inbox/issues/15'],
    ])
  })

  it('keys a reference by its lowercased repository and number', () => {
    const [link] = findPlainLinks('Shariqh/Agent-Inbox#12', 0, 22, { repo: REPO })
    expect(link).toMatchObject({ kind: 'issue', key: 'shariqh/agent-inbox#12', repo: 'Shariqh/Agent-Inbox', number: 12 })
  })

  it.each([
    'the #1 priority',
    'option #2 is safer',
    'step #12 failed',
    'CI run #1234 failed',
    'build #567 is red',
    'Task #12 in the plan',
    'line #40 of the log',
    'color: #111',
    'use #fff or #000000',
    'C#12 and F# are languages',
    'entity &#60; stays',
    'version 1.2.3 on 2026-10-22',
    'ratio #12.5 or #12,345',
    '#0 and #012',
    '#12abc #12_x #12-beta',
    'issue#12',
    'a `#12` code span',
    'x/owner/name#12 is a path',
    'see #12345678 too long',
    'https#12',
  ])('leaves %j plain', (text) => {
    expect(found(text)).toEqual([])
  })

  it('needs the entity repository for a bare reference, but not for owner/name#N', () => {
    expect(found('See #287', null)).toEqual([])
    expect(found('PR #284', 'not a repo')).toEqual([])
    expect(found('see shariqh/other#12', null)).toEqual([
      ['issue', 'shariqh/other#12', 'https://github.com/shariqh/other/issues/12'],
    ])
  })

  it('never names a repository GitHub could not have', () => {
    expect(found('-bad/name#12 and bad-/name#12 and a_b/c#12 and o/..#12')).toEqual([])
  })
})

describe('local file paths (issue #300)', () => {
  it.each([
    ['Open /Users/s/Development/agent-inbox/docs/x.md now', '/Users/s/Development/agent-inbox/docs/x.md', '/Users/s/Development/agent-inbox/docs/x.md'],
    ['`/Users/s/a.md`', '/Users/s/a.md', '/Users/s/a.md'],
    ['(/Users/s/a.md)', '/Users/s/a.md', '/Users/s/a.md'],
    ['Read /Users/s/a.md.', '/Users/s/a.md', '/Users/s/a.md'],
    ['"/Users/s/a.md"', '/Users/s/a.md', '/Users/s/a.md'],
    ['flag --db=/Users/s/inbox.db', '/Users/s/inbox.db', '/Users/s/inbox.db'],
    ['~/Development/agent-inbox/README.md', '~/Development/agent-inbox/README.md', '~/Development/agent-inbox/README.md'],
    ['in /home/runner/work/x/y.txt', '/home/runner/work/x/y.txt', '/home/runner/work/x/y.txt'],
    ['log at /tmp/run/out.log', '/tmp/run/out.log', '/tmp/run/out.log'],
    ['/Applications/QLMarkdown.app', '/Applications/QLMarkdown.app', '/Applications/QLMarkdown.app'],
    ['folder /Users/s/dir/ here', '/Users/s/dir/', '/Users/s/dir/'],
    ['/Users/s/Résumé.pdf', '/Users/s/Résumé.pdf', '/Users/s/Résumé.pdf'],
    ['/Users/s/node_modules/@scope/pkg/index.js', '/Users/s/node_modules/@scope/pkg/index.js', '/Users/s/node_modules/@scope/pkg/index.js'],
    ['~/.agent-inbox/inbox.db', '~/.agent-inbox/inbox.db', '~/.agent-inbox/inbox.db'],
  ])('links %j', (text, label, path) => {
    expect(found(text)).toEqual([['file', label, path]])
  })

  it('keeps a :line suffix in the text and out of the path', () => {
    const text = 'at /Users/s/src/store.ts:1234:7, then ~/a.ts:12.'
    expect(findPlainLinks(text, 0, text.length, {})).toMatchObject([
      { kind: 'file', text: '/Users/s/src/store.ts:1234:7', path: '/Users/s/src/store.ts', line: 1234 },
      { kind: 'file', text: '~/a.ts:12', path: '~/a.ts', line: 12 },
    ])
  })

  it('finds several paths separated by prose or punctuation', () => {
    expect(found('Files: /Users/s/a.md, /Users/s/b.md and ~/c.md')).toEqual([
      ['file', '/Users/s/a.md', '/Users/s/a.md'],
      ['file', '/Users/s/b.md', '/Users/s/b.md'],
      ['file', '~/c.md', '~/c.md'],
    ])
  })

  it.each([
    'the /api/items route',
    'GET /api/version',
    'writes to /tmp',
    'everything under /Users today',
    'and/or w/o 1/2 s/foo/bar/',
    'file:///etc/passwd',
    '/Users/s/*.md',
    '/Users/s/a.md:symbol',
    'x/Users/s/a.md',
    '~user/x and ~/ alone',
    '/dev/null and /proc/1/status',
    '$HOME/x',
    '/Users/s/a.md#L12',
    'See /Users/s/My Documents/a.md here',
    'See /Users/s/Project Notes.md here',
    '/^\\/Users\\//',
  ])('leaves %j plain', (text) => {
    expect(found(text)).toEqual([])
  })

  it('does not end a path inside a token the next run continues', () => {
    // a URL candidate that structured-text could not link starts right after
    const text = '/Users/s/a.mdhttps://x.example'
    expect(findPlainLinks(text, 0, text.indexOf('https'), {})).toEqual([])
  })

  it('never reads a link past the end of its run', () => {
    expect(findPlainLinks('/Users/s/a.md rest', 0, 9, {})).toEqual([])
    expect(findPlainLinks('see #287 now', 0, 7, { repo: REPO })).toEqual([])
  })
})

describe('linkedHtml (issue #300)', () => {
  it('escapes the prose and renders a reference as an anchor and a path as an inert control', () => {
    const text = 'See #287 <b> & /Users/s/a "b".md and /Users/s/c.md:3'
    const html = linkedHtml(text, 0, text.length, { repo: REPO })
    expect(html).toContain('&lt;b&gt;')
    expect(html).toContain('<a href="https://github.com/shariqh/agent-inbox/issues/287" target="_blank" rel="noopener noreferrer" class="structured-link" data-link-kind="issue">#287</a>')
    expect(html).toContain('<a class="structured-link file-link" role="button" tabindex="0" data-link-kind="file" data-link-path="/Users/s/c.md" title="/Users/s/c.md:3">/Users/s/c.md:3</a>')
    expect(html).not.toMatch(/href="[^"]*\/Users/)
  })

  it('collects every link it renders, in order, when asked to', () => {
    const found: FoundLink[] = []
    const text = 'PR #284 then ~/x.md'
    linkedHtml(text, 0, text.length, { repo: REPO, found })
    expect(found.map((link) => link.kind)).toEqual(['pr', 'file'])
  })
})

describe('structured text with detected links (issue #300)', () => {
  it('links references against the field repository and paths everywhere', () => {
    const html = renderStructuredText('See #287 and /Users/s/a.md', { repo: REPO })
    expect(html).toContain('href="https://github.com/shariqh/agent-inbox/issues/287"')
    expect(html).toContain('data-link-path="/Users/s/a.md"')
    expect(renderStructuredText('See #287')).not.toContain('<a ')
    expect(renderStructuredText('See /Users/s/a.md')).toContain('data-link-kind="file"')
  })

  it('marks web autolinks with their kind and collects them with the rest', () => {
    const found: FoundLink[] = []
    const html = renderStructuredText('Read https://example.com/a, then #12 at ~/b.md', { repo: REPO, found })
    expect(html).toContain('class="structured-link" data-link-kind="web">https://example.com/a</a>')
    expect(found.map((link) => link.kind)).toEqual(['web', 'issue', 'file'])
  })

  it('keeps fenced code and quarantined markup inert', () => {
    const found: FoundLink[] = []
    const html = renderStructuredText([
      '```sh',
      'cat /Users/s/a.md # see #287',
      '```',
      '',
      '<Component path="/Users/s/b.md"> #288',
      '',
      'Then /Users/s/c.md',
    ].join('\n'), { repo: REPO, found })
    expect(found.map((link) => ('text' in link ? link.text : link.url))).toEqual(['/Users/s/c.md'])
    expect(html).not.toContain('data-link-path="/Users/s/a.md"')
    expect(html).not.toContain('data-link-path="/Users/s/b.md"')
    expect(html).not.toContain('issues/288')
  })

  it('does not link a path glued to a URL candidate that stayed plain', () => {
    expect(renderStructuredText('/Users/s/a.mdhttps://x.example')).not.toContain('data-link-kind')
  })

  it('stays linear on hostile reference and path candidates', () => {
    const hostile = `${'#1 a/b#2 x/Users/a /Users/a* ~'.repeat(20_000)}\nSee /Users/s/ok.md`
    const started = performance.now()
    const html = renderStructuredText(hostile, { repo: REPO })
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(html).toContain('data-link-path="/Users/s/ok.md"')
  }, 10_000)
})

describe('labels for the Links strip (issue #300)', () => {
  it.each([
    ['https://github.com/shariqh/agent-inbox/pull/284', { kind: 'pr', repo: 'shariqh/agent-inbox', number: 284, key: 'shariqh/agent-inbox#284' }],
    ['https://github.com/Shariqh/Other/issues/12/', { kind: 'issue', repo: 'Shariqh/Other', number: 12, key: 'shariqh/other#12' }],
    ['https://github.com/o/n/pull/284/files', null],
    ['https://github.com/o/n/issues/12#issuecomment-1', null],
    ['https://example.com/o/n/pull/1', null],
    ['https://github.com/o/n/issues/0', null],
  ])('reads %s as a GitHub reference or not', (url, ref) => {
    expect(githubRef(url)).toEqual(ref)
  })

  it.each([
    ['https://www.example.com/', 'example.com'],
    ['https://docs.example.com/guide/start?x=1#top', 'docs.example.com/guide/start'],
    ['http://127.0.0.1:4319/api/items', '127.0.0.1:4319/api/items'],
    ['https://example.com/a/very/long/path/that/keeps/going/and/going/file.html', 'example.com/…/file.html'],
  ])('labels %s as host and path', (url, label) => {
    expect(webLabel(url)).toBe(label)
  })
})

// Issue #324: a repo-relative path links only in a card that recorded the folder
// of the repository its session ran in, and only when it looks unmistakably
// like a file: a folder and a name, an extension or a :line, no `.` or `..`.
describe('repo-relative paths, only where the card knows its repository folder (issue #324)', () => {
  const ROOT = '/Users/s/Development/agent-inbox'
  const rel = (text: string, root: unknown = ROOT): Array<[string, string, string]> =>
    findPlainLinks(text, 0, text.length, { repo: REPO, root } as never).map((link) => [
      link.kind,
      link.text,
      link.kind === 'file' ? link.path : link.url,
    ])

  it.each([
    ['See docs/superpowers/specs/2026-10-21-plan-dependencies-design.md §4', 'docs/superpowers/specs/2026-10-21-plan-dependencies-design.md', 'docs/superpowers/specs/2026-10-21-plan-dependencies-design.md'],
    ['at public/app.js:7491.', 'public/app.js:7491', 'public/app.js'],
    ['`src/store.ts`', 'src/store.ts', 'src/store.ts'],
    ['(electron/main.cjs:374-380)', 'electron/main.cjs:374-380', 'electron/main.cjs'],
    ['"test/dom/card-links.test.ts"', 'test/dom/card-links.test.ts', 'test/dom/card-links.test.ts'],
    ['“docs/a.md”', 'docs/a.md', 'docs/a.md'],
    ['edit .github/copilot-instructions.md', '.github/copilot-instructions.md', '.github/copilot-instructions.md'],
    ['run ./scripts/install-agents.sh --apply', './scripts/install-agents.sh', 'scripts/install-agents.sh'],
    ['public/links.d.ts', 'public/links.d.ts', 'public/links.d.ts'],
    ['node_modules/@types/node/index.d.ts', 'node_modules/@types/node/index.d.ts', 'node_modules/@types/node/index.d.ts'],
    ['assets/LOGO.PNG', 'assets/LOGO.PNG', 'assets/LOGO.PNG'],
    ['docs/résumé.md', 'docs/résumé.md', 'docs/résumé.md'],
    ['bin/agent-inbox:12', 'bin/agent-inbox:12', 'bin/agent-inbox'],
    ['.husky/pre-commit:3', '.husky/pre-commit:3', '.husky/pre-commit'],
    ['docker/Dockerfile:12', 'docker/Dockerfile:12', 'docker/Dockerfile'],
    ['zsh/.zshrc:4', 'zsh/.zshrc:4', 'zsh/.zshrc'],
    ['config/.env.local', 'config/.env.local', 'config/.env.local'],
    ['notes/2026/10/report.md', 'notes/2026/10/report.md', 'notes/2026/10/report.md'],
    ['in src/a.ts:12:5, then', 'src/a.ts:12:5', 'src/a.ts'],
    ["src/store.ts's tests", 'src/store.ts', 'src/store.ts'],
    ['--file=docs/x.md', 'docs/x.md', 'docs/x.md'],
    ['see docs/x.md…', 'docs/x.md', 'docs/x.md'],
  ])('links %j', (text, label, path) => {
    expect(rel(text)).toEqual([['file', label, path]])
  })

  it('carries the folder and the full path it opens, and a :line out of the path', () => {
    const text = 'Read ./docs/spec.md:12 and public/app.js'
    expect(findPlainLinks(text, 0, text.length, { root: ROOT })).toEqual([
      { kind: 'file', start: 5, end: 22, text: './docs/spec.md:12', path: 'docs/spec.md', line: 12, root: ROOT, title: `${ROOT}/docs/spec.md:12` },
      { kind: 'file', start: 27, end: 40, text: 'public/app.js', path: 'public/app.js', line: null, root: ROOT, title: `${ROOT}/public/app.js` },
    ])
    expect(findPlainLinks('docs/a.md', 0, 9, { root: '/' })).toMatchObject([{ path: 'docs/a.md', title: '/docs/a.md' }])
    expect(findPlainLinks('docs/a.md', 0, 9, { root: 'C:/Users/s/repo' })).toMatchObject([{ title: 'C:/Users/s/repo/docs/a.md' }])
  })

  it('links none without a usable folder: relative paths stay plain text, as before', () => {
    const text = 'Read docs/spec.md and public/app.js:7491'
    for (const root of [undefined, null, '', 'relative/root', 'Users/s', 42, '/Users/s/\nrepo', '/Users/s/\u0000repo', `/${'a'.repeat(5000)}`]) {
      expect(findPlainLinks(text, 0, text.length, { repo: REPO, root } as never), String(root)).toEqual([])
    }
    expect(findPlainLinks(text, 0, text.length, { repo: REPO })).toEqual([])
    expect(rel(text)).toHaveLength(2)
  })

  it.each([
    // prose
    'and/or', 'read/write access', 'client/server', 'yes/no', 'w/o tests', 'n/a', 'I/O', 'CI/CD', 'UI/UX', 'A/B testing',
    '24/7', '50/50', 'km/h', 'MB/s', 'TCP/IP', 'either/or.', 'the read/write.Then we', 'e.g./i.e.', 'docs/ and specs/',
    // versions
    'v1.6/v1.7', '1.6.0/1.7.0', 'node/24.1.0', 'release/2.1', 'release/v1.6', 'python3.12/site-packages/x.py', 'library/node:24.1',
    // git refs, with or without a line
    'PRE-EXISTING on main (origin/main:238; this PR)', 'upstream/master:12', 'refs/heads/main:3', 'origin/main',
    // dates and times
    '2026/10/23', '10/23/2026', '23/10/2026.', 'on 2026-10-23/24', 'at 3/4:12', 'on 2026/10-11:30',
    // code
    '`node:fs/promises`', '`@modelcontextprotocol/sdk/server/mcp.js`', '`zod/v4`', '`react-dom/client`', "import x from './links.js'",
    '`../src/store.ts`', 'src/../etc/passwd.md', 'docs/./x.md', 'docs//x.md', '`x/*.ts`', 'src/**/*.test.ts', '`text/html`',
    '`application/json`', '`application/vnd.api+json`', '`image/svg+xml`', '`foo/bar.baz()`', '`a/b.md#L12`', '`a/b.md?raw=1`',
    '`a.b/c.d`', '`this.state/props.x`', 'ms/1000.0', '`$HOME/x.md`', '`%APPDATA%/x.md`', 'C:/Users/s/x.md', '`~user/x.md`',
    '/\\d+/g.test(x)', 'docs/x.md_', '_docs/x.md_', './Dockerfile:3', "require('./links.js')", 'docs/Release.1:5',
    // an elision stands for folders left out
    'oris-engine-src/.../ImportDelivery.swift:247', 'src/…/x.ts',
    // URLs and hosts without a scheme
    'github.com/shariqh/agent-inbox/blob/main/docs/x.md', 'docs.python.org/3/library/os.html', 'example.com/guide.html',
    'localhost:4319/x.md', 'user@host.com/x.md',
    // folders, names with no folder, globs
    'docs/', 'docs/specs/', 'README.md', 'CLAUDE.md', 'Makefile:12', 'docs/*.md', '.md/.markdown', '.../x.md',
    // glued to a neighbour, or quoted as something else
    'see:docs/x.md', '**docs/x.md**', '<docs/x.md>', 'x/docs/../a.md',
    // a path that went on across a space: never its second half
    'See /Users/s/My Documents/a.md here', 'See ~/My Notes/x.md here', 'docs/My Notes.md', 'docs/My Folder/notes.md',
    // an ellipsis stands for what was left out
    'docs/superpowers/specs/….md', '…/specs/x.md',
  ])('leaves %j plain', (text) => {
    expect(rel(text)).toEqual([])
  })

  it('leaves owner/name#N to the references, and every other kind where it was', () => {
    expect(rel('shariqh/agent-inbox#324 and vercel/next.js#123')).toEqual([
      ['issue', 'shariqh/agent-inbox#324', 'https://github.com/shariqh/agent-inbox/issues/324'],
      ['issue', 'vercel/next.js#123', 'https://github.com/vercel/next.js/issues/123'],
    ])
    expect(rel('See /Users/s/a.md, docs/b.md, #301 and ~/c.md, then docs/d.md docs/e.md')).toEqual([
      ['file', '/Users/s/a.md', '/Users/s/a.md'],
      ['file', 'docs/b.md', 'docs/b.md'],
      ['issue', '#301', 'https://github.com/shariqh/agent-inbox/issues/301'],
      ['file', '~/c.md', '~/c.md'],
      ['file', 'docs/d.md', 'docs/d.md'],
      ['file', 'docs/e.md', 'docs/e.md'],
    ])
    const [absolute] = findPlainLinks('/Users/s/a.md', 0, 13, { root: ROOT })
    expect(absolute).not.toHaveProperty('root')
  })

  it('renders one as an inert control carrying its path and folder, never an href, all escaped', () => {
    const root = '/Users/s/<b>"repo"'
    const text = 'Spec at docs/spec.md:12'
    const html = linkedHtml(text, 0, text.length, { root })
    expect(html).toBe('Spec at <a class="structured-link file-link" role="button" tabindex="0" data-link-kind="file" data-link-path="docs/spec.md"' +
      ' data-link-root="/Users/s/&lt;b&gt;&quot;repo&quot;" title="/Users/s/&lt;b&gt;&quot;repo&quot;/docs/spec.md:12">docs/spec.md:12</a>')
    expect(linkedHtml(text, 0, text.length, { root: ROOT, copyFiles: true })).toContain(`title="Copy path: ${ROOT}/docs/spec.md"`)
    expect(renderStructuredText('```\ncat docs/spec.md\n```\n\nThen docs/next.md', { root: ROOT })).not.toContain('data-link-path="docs/spec.md"')
  })

  it('stays linear on hostile relative candidates', () => {
    const hostile = [
      `${'a/'.repeat(60_000)}x.md`,
      'a/b '.repeat(60_000),
      'x/y.md#'.repeat(30_000),
      `${'a'.repeat(200)}/`.repeat(2_000),
      'z/ '.repeat(60_000),
    ].join('\n')
    const started = performance.now()
    const html = renderStructuredText(`${hostile}\nSee docs/ok.md`, { repo: REPO, root: ROOT })
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(html).toContain('data-link-path="docs/ok.md"')
  }, 10_000)

  // Review of #330: a long name whose dot starts no extension, then a :line,
  // made the :line name check backtrack quadratically (9 s at 80k characters),
  // on every render of a card that showed it.
  it.each([
    ['capitals', `docs/${'A'.repeat(40_000)}.1:5`],
    ['a_ pairs', `docs/${'a_'.repeat(20_000)}.1:5`],
    ['a- pairs', `docs/${'a-'.repeat(20_000)}.1:5`],
    ['Ä', `docs/${'Ä'.repeat(40_000)}.1:5`],
    ['a long first folder', `${'A'.repeat(40_000)}/x.1:5`],
    ['a long path of short folders', `${'a/'.repeat(20_000)}A.1:5`],
  ])('reads a long name (%s) in linear time, and links none of it', (_shape, text) => {
    const started = performance.now()
    expect(findPlainLinks(`See ${text}`, 0, text.length + 4, { root: ROOT })).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('links no segment longer than a file name may be, and no path longer than 1024 characters: never a part of one', () => {
    const named = (length: number) => `${'n'.repeat(length - 3)}.md`
    expect(rel(`docs/${named(255)}`)).toEqual([['file', `docs/${named(255)}`, `docs/${named(255)}`]])
    expect(rel(`docs/${named(256)}`)).toEqual([])
    expect(rel(`docs/${'s'.repeat(256)}/a.md`)).toEqual([])
    expect(rel(`${'d'.repeat(255)}/a.md`)).toHaveLength(1)
    expect(rel(`${'d'.repeat(256)}/a.md`)).toEqual([])
    const deep = (length: number) => {
      let folders = ''
      while (folders.length + 110 < length) folders += `${'d'.repeat(99)}/`
      return `${folders}${'n'.repeat(length - folders.length - 3)}.md`
    }
    expect([deep(1024).length, deep(1025).length]).toEqual([1024, 1025])
    expect(rel(`See ${deep(1024)} now`)).toEqual([['file', deep(1024), deep(1024)]])
    expect(rel(`See ${deep(1025)} now`)).toEqual([])
  })

  it('labels a path or a URL with a long run of slashes in linear time', () => {
    const slashes = '/'.repeat(40_000)
    const started = performance.now()
    expect(fileLabel(`/Users/s${slashes}x.md`)).toBe('x.md')
    expect(fileLabel(`/Users/s/dir${slashes}`)).toBe('dir/')
    expect(webLabel(`https://example.com${slashes}x`)).toBe('example.com/…/x')
    expect(performance.now() - started).toBeLessThan(500)
  })
})

// A path with spaces (a folder named "Site menu change (7a)") links whole only when it stands alone on
// its line or list item: the run the scanner is given is the whole line, and nothing else is on it but
// one pair of backticks. Anywhere else the rules above decide, unchanged.
describe('a path with spaces, alone on its line', () => {
  const P = '/Users/owner/Downloads/Site menu change (7a)/1-before-after.png'
  const spaced = (length: number) => {
    let path = '/Users/owner/'
    while (path.length < length - 10) path += 'a b/'
    return `${path}${'x'.repeat(length - path.length - 4)}.png`
  }

  it.each([
    ['bare', P, P, P],
    ['in one pair of backticks', `\`${P}\``, P, P],
    ['with blank space around', `  ${P}\t`, P, P],
    ['with a line', `${P}:12`, `${P}:12`, P],
    ['with a line and a column', `${P}:12:3`, `${P}:12:3`, P],
    ['with a trailing dot', `${P}.`, P, P],
    ['under ~/', '~/Desktop/Budget decisions.xlsx', '~/Desktop/Budget decisions.xlsx', '~/Desktop/Budget decisions.xlsx'],
    ['with a comma, an apostrophe, an ampersand and [1] in a folder', "/Users/owner/Shots (7a),draft owner's & co [1]/a.png", "/Users/owner/Shots (7a),draft owner's & co [1]/a.png", "/Users/owner/Shots (7a),draft owner's & co [1]/a.png"],
    ['with (7a), a comma, an apostrophe, an ampersand and [1] in the file name', "/Users/owner/x/menu (7a),draft owner's & co [1].png", "/Users/owner/x/menu (7a),draft owner's & co [1].png", "/Users/owner/x/menu (7a),draft owner's & co [1].png"],
    ['under ~/ with a space in a folder', '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf'],
    ['with dots inside the name', '/Users/owner/Desktop/Screenshot 2026-11-30 at 3.45.12 PM.png', '/Users/owner/Desktop/Screenshot 2026-11-30 at 3.45.12 PM.png', '/Users/owner/Desktop/Screenshot 2026-11-30 at 3.45.12 PM.png'],
    ['with the narrow space macOS puts before PM in a screenshot name', '/Users/owner/Desktop/Screenshot 2026-11-30 at 3.45.12\u202fPM.png', '/Users/owner/Desktop/Screenshot 2026-11-30 at 3.45.12\u202fPM.png', '/Users/owner/Desktop/Screenshot 2026-11-30 at 3.45.12\u202fPM.png'],
    ['with a no-break space in a folder name', '/Users/owner/My\u00a0Files/Plan v2.pdf', '/Users/owner/My\u00a0Files/Plan v2.pdf', '/Users/owner/My\u00a0Files/Plan v2.pdf'],
    ['with dots in a folder before the first space', '~/Library/CloudStorage/GoogleDrive-owner@example.com/My Drive/Garden plan.pdf', '~/Library/CloudStorage/GoogleDrive-owner@example.com/My Drive/Garden plan.pdf', '~/Library/CloudStorage/GoogleDrive-owner@example.com/My Drive/Garden plan.pdf'],
    ['with unicode letters before an ASCII extension', '/Users/owner/Müller Straße/Grüße Äpfel.pdf', '/Users/owner/Müller Straße/Grüße Äpfel.pdf', '/Users/owner/Müller Straße/Grüße Äpfel.pdf'],
    ['with an extension that starts with a digit', '/Users/owner/a b/c.7z', '/Users/owner/a b/c.7z', '/Users/owner/a b/c.7z'],
    ['in a folder whose name only starts with bin', '~/Desktop/bin files/a.png', '~/Desktop/bin files/a.png', '~/Desktop/bin files/a.png'],
    ['of 1,024 characters', spaced(1024), spaced(1024), spaced(1024)],
  ])('links it whole %s', (_name, text, linkText, path) => {
    const links = findPlainLinks(text, 0, text.length, {})
    expect(links.map((link) => [link.kind, link.text, link.kind === 'file' ? link.path : '']), text).toEqual([['file', linkText, path]])
    const [link] = links
    expect(text.slice(link!.start, link!.end)).toBe(linkText)
  })

  it('no longer links /Users/owner/Downloads/Site for the real case', () => {
    const paths = (text: string) => findPlainLinks(text, 0, text.length, {}).map((link) => (link.kind === 'file' ? link.path : ''))
    expect(paths(P)).toEqual([P])
    expect(paths(`\`${P}\``)).toEqual([P])
    expect(paths(P)).not.toContain('/Users/owner/Downloads/Site')
  })

  it.each([
    ['a bulleted item', `- ${P}`],
    ['a numbered item', `1. ${P}`],
    ['a paragraph line', `The shots:\n${P}\nend`],
    ['a bulleted item in backticks', `* \`${P}\``],
  ])('links it as %s through the renderer', (_name, text) => {
    const found: FoundLink[] = []
    const html = renderStructuredText(text, { found })
    expect(found.map((link) => (link.kind === 'file' ? link.path : ''))).toEqual([P])
    expect(html).toContain(`data-link-path="${P}"`)
  })

  it('gives two chips, labelled with the file names, for a context that lists two pictures', () => {
    const second = '/Users/owner/Downloads/Site menu change (7a)/2 after,final.png'
    const item = { id: 'i1', kind: 'note', title: 'Menu change', context: `Shots:\n- ${P}\n- \`${second}\`` }
    expect(cardLinks(item, item, null).map((link) => [link.kind, link.label, link.path])).toEqual([
      ['file', '1-before-after.png', P],
      ['file', '2 after,final.png', second],
    ])
  })

  it.each([
    ['in a sentence', `See ${P} for the shot`, [['/Users/owner/Downloads/Site', '/Users/owner/Downloads/Site']]],
    ['in a sentence, going on across a space', 'See /Users/owner/My Documents/report.pdf for details.', []],
    ['in a code span inside a sentence', `See \`${P}\` here`, [['/Users/owner/Downloads/Site', '/Users/owner/Downloads/Site']]],
    ['two paths on a line', '/Users/owner/a b.md /Users/owner/c d.md', []],
    ['two paths in backticks on a line', '`/Users/owner/a b.md` and `/Users/owner/c d.md`', []],
    ['a command line in backticks', '`cd ~/Development/site && npm test`', [['~/Development/site', '~/Development/site']]],
    ['an executable with its flags', '~/.agent-inbox/bin/tool --kind pr --report r.json', [['~/.agent-inbox/bin/tool', '~/.agent-inbox/bin/tool']]],
    ['a spaced folder with no extension', '/Users/owner/My Documents', [['/Users/owner/My', '/Users/owner/My']]],
    ['a spaced folder with a trailing slash', '/Users/owner/My Documents/', []],
    ['a word starting with -', '/Users/owner/a -b/c.png', []],
    ['&&', '/Users/owner/a && b/c.png', [['/Users/owner/a', '/Users/owner/a']]],
    ['&& inside a name', '/Users/owner/a&&b c/d.png', []],
    ['two spaces in a row', '/Users/owner/a  b/c.png', [['/Users/owner/a', '/Users/owner/a']]],
    ['a segment ending in a space', '/Users/owner/a /c.png', []],
    ['a segment starting with a space', '/Users/owner/a b/ c.png', []],
    ['a root the page does not link', '/dev/a b/c.png', []],
    ['an extension longer than 8', '/Users/owner/a b/c.toolongext', []],
    ['over 1,024 characters', spaced(1025), []],
  ])('leaves it as today %s', (_name, text, expected) => {
    expect(findPlainLinks(text, 0, text.length, {}).map((link) => [link.kind === 'file' ? link.text : '', link.kind === 'file' ? link.path : '']), text).toEqual(expected)
  })

  // A line that starts with a path and goes on as a sentence, or names a second path, is not one path
  // with spaces: it gives exactly the links it gave before the whole-line rule.
  it.each([
    ['a second path after the first', '~/a.md and ~/b.md', [['~/a.md', 0], ['~/b.md', 11]]],
    ['a second path under another root', '/tmp/a.md and ~/b.md', [['/tmp/a.md', 0], ['~/b.md', 14]]],
    ['a folder, then a second path', '/Users/owner/repo has ~/notes/a.md', [['/Users/owner/repo', 0], ['~/notes/a.md', 22]]],
    ['a spaced path, then a second path', '/Users/owner/My Documents/a.md and ~/b.md', [['~/b.md', 35]]],
    ['a file, then a second name', '/Users/owner/repo/src/foo.ts and bar.ts', [['/Users/owner/repo/src/foo.ts', 0]]],
    ['a file, then a sentence', '/Users/owner/repo/README.md updated, see CHANGELOG.md', [['/Users/owner/repo/README.md', 0]]],
    ['a file in a list of names', '/Users/owner/a.md, b.md and c.md', [['/Users/owner/a.md', 0]]],
    ['a file, a remark and a second name', '/Users/owner/x.md (new) and y.md', [['/Users/owner/x.md', 0]]],
    ['a file & a second name', '~/x.md & y.md', [['~/x.md', 0]]],
    ['a folder, then a sentence with a comma', '/Users/owner/repo is the folder, see README.md', [['/Users/owner/repo', 0]]],
    ['a folder, then two sentences', '/Users/owner/repo/docs is where it lives. See notes.md', [['/Users/owner/repo/docs', 0]]],
    ['a version, not an extension', '/Users/owner/Release notes v1.2', [['/Users/owner/Release', 0]]],
    ['a version ending in 0', '/Users/owner/Notes about v2.0', [['/Users/owner/Notes', 0]]],
    ['a non-ASCII extension', '/Users/owner/a b/c.pdé', []],
    ['an extension of digits only', '/Users/owner/a b/c.0', []],
    // a command line: a program in a bin or sbin folder, then its arguments (the links origin/main gives)
    ['a program, then a script', '/usr/local/bin/node server.js', []],
    ['env, then a program and a script', '/usr/bin/env python3 script.py', [['/usr/bin/env', 0]]],
    ['a tool in ~/bin, then a document', '~/bin/tool docs/a.md', []],
    ['a tool in sbin, then a document', '/usr/local/sbin/tool run.md', []],
    ['a program in backticks, then a script', '`/usr/local/bin/node server.js`', []],
    ['a program in a folder\'s bin, then a script', '/opt/homebrew/bin/python3 tools/x.py', []],
  ])('gives the links of before for %s', (_name, text, expected) => {
    for (const ctx of [{}, { root: '/Users/owner/repo', repo: 'o/r' }]) {
      const links = findPlainLinks(text, 0, text.length, ctx)
      expect(links.map((link) => [link.kind === 'file' ? link.path : link.text, link.start]), text).toEqual(expected)
      expect(links.every((link) => link.kind === 'file' && link.text === link.path), text).toBe(true)
    }
  })

  it('leaves a repo-relative path with spaces plain', () => {
    const text = 'docs/My Notes.md'
    expect(findPlainLinks(text, 0, text.length, { root: '/Users/owner/repo' })).toEqual([])
  })

  it('reads only a whole run: a part of a line is decided as today', () => {
    const text = `${P} and more`
    expect(findPlainLinks(text, 0, P.length, {}).map((link) => (link.kind === 'file' ? link.path : ''))).toEqual(['/Users/owner/Downloads/Site'])
    const line = `x ${P}`
    expect(findPlainLinks(line, 2, line.length, {}).map((link) => (link.kind === 'file' ? link.path : ''))).toEqual(['/Users/owner/Downloads/Site'])
  })

  // The edges of the form, each against the links the line gave before the whole-line rule.
  const before = (text: string, from = 0, to = text.length) =>
    findPlainLinks(text, from, to, {}).map((link) => [link.kind === 'file' ? link.path : link.text, link.start, link.end, link.kind === 'file' ? link.line : null])
  const segment = (length: number) => `/Users/owner/a b/${'x'.repeat(length - 4)}.png`

  it.each([
    ['in two pairs of backticks', `\`\`${P}\`\``, [['/Users/owner/Downloads/Site', 2, 29, null]]],
    ['in backticks with more after them', `\`${P}\` and more`, [['/Users/owner/Downloads/Site', 1, 28, null]]],
    // with no space, the rules above decide, a folder too
    ['with no space, a folder', '/Users/owner/x', [['/Users/owner/x', 0, 14, null]]],
    ['with no space, a file', '/Users/owner/x/a.md', [['/Users/owner/x/a.md', 0, 19, null]]],
    ['with no space and a line', '~/x/a.md:12', [['~/x/a.md', 0, 11, 12]]],
    ['with no space, parentheses', '/Users/owner/(draft)/a.md', []],
    ['with no space, a comma', '/Users/owner/a,b.md', []],
    ['with no space, an ampersand', '/Users/owner/Q&A/a.md', []],
    ['with no space, brackets', '/Users/owner/[1]/a.md', []],
    ["with no space, an apostrophe", "/Users/owner/o'brien/a.md", [['/Users/owner/o', 0, 14, null]]],
    // the extension: 1 to 8 letters or digits
    ['an extension of 9', '/Users/owner/a b/c.abcdefghi', []],
    ['an empty extension', '/Users/owner/a b/c.', []],
    ['an empty extension before a line', '/Users/owner/a b/c.:12', []],
    // segments: at most 255 characters, never . or .. or dots only
    ['a segment of 256 characters', segment(256), []],
    ['a .. segment', '/Users/owner/a b/../c.png', []],
    ['a . segment', '/Users/owner/a b/./c.png', []],
    ['a dots-only segment', '/Users/owner/a b/.../c.png', []],
  ])('leaves it as before %s', (_name, text, expected) => {
    expect(before(text), text).toEqual(expected)
  })

  it.each([
    ['an extension of 8', '/Users/owner/a b/c.abcdefgh'],
    ['a segment of 255 characters', segment(255)],
  ])('links it whole with %s', (_name, text) => {
    expect(before(text)).toEqual([[text, 0, text.length, null]])
  })

  it('reads the line of a spaced path', () => {
    expect(before(`${P}:12`)).toEqual([[P, 0, P.length + 3, 12]])
    expect(before(`${P}:12:3`)).toEqual([[P, 0, P.length + 5, 12]])
  })

  it('links it whole only when the run is the whole value', () => {
    expect(before(P, 0, P.length - 1)).toEqual([['/Users/owner/Downloads/Site', 0, 27, null]])
    expect(before(P, 0, 5)).toEqual([])
    expect(before(P, 1, P.length)).toEqual([])
    expect(before(P)).toEqual([[P, 0, P.length, null]])
  })

  it('reads a long line in linear time', () => {
    const hostile = `/Users/owner/${'a b'.repeat(200_000)}.png`
    const started = performance.now()
    expect(findPlainLinks(hostile, 0, hostile.length, {}).map((link) => (link.kind === 'file' ? link.path : ''))).toEqual(['/Users/owner/a'])
    expect(performance.now() - started).toBeLessThan(500)
  })
})

// The second shape: a path with spaces that ends its line after a short label ("The picture: <path>").
// The label stays plain text; the path passes every check the whole-line shape makes.
describe('a path with spaces, after a short label', () => {
  const R = '/Users/owner/Downloads/Shop colours (comparison)/colour-options.png'
  const LINE = `The picture: ${R}`
  const links = (text: string) =>
    findPlainLinks(text, 0, text.length, {}).map((link) => [link.kind === 'file' ? link.path : link.text, link.start, link.end, link.kind === 'file' ? link.line : null])

  it.each([
    ['the report\'s line', LINE, 13, R, R, null],
    ['with a list marker', `- The picture: ${R}`, 15, R, R, null],
    ['with a number marker', `2. The report: ${R}`, 15, R, R, null],
    ['with the path in backticks', `The picture: \`${R}\``, 14, R, R, null],
    ['with a trailing full stop', `The picture: ${R}.`, 13, R, R, null],
    ['with a line', `The picture: ${R}:12`, 13, `${R}:12`, R, 12],
    ['after a label of 60 characters', `${'x'.repeat(58)}: ${R}`, 60, R, R, null],
    ['under ~/', 'Sheet: ~/Desktop/Budget decisions.xlsx', 7, '~/Desktop/Budget decisions.xlsx', '~/Desktop/Budget decisions.xlsx', null],
    ['after a label that was cut at its first space before', `Shots: ${'/Users/owner/Downloads/Site menu change (7a)/1-before-after.png'}`, 7,
      '/Users/owner/Downloads/Site menu change (7a)/1-before-after.png', '/Users/owner/Downloads/Site menu change (7a)/1-before-after.png', null],
  ])('links the whole path and nothing before it: %s', (_name, text, start, linkText, path, line) => {
    const found = findPlainLinks(text, 0, text.length, {})
    expect(found.map((link) => [link.kind, link.text, link.kind === 'file' ? link.path : '', link.kind === 'file' ? link.line : null]), text)
      .toEqual([['file', linkText, path, line]])
    expect(found[0]!.start).toBe(start)
    expect(text.slice(found[0]!.start, found[0]!.end)).toBe(linkText)
  })

  it('keeps the label as plain text through the renderer, on a line and in a list item', () => {
    for (const text of [LINE, `Shots:\n- ${LINE}`, `1. ${LINE}`]) {
      const found: FoundLink[] = []
      const html = renderStructuredText(text, { found })
      expect(found.map((link) => (link.kind === 'file' ? link.path : '')), text).toEqual([R])
      expect(html, text).toContain('The picture: <a class="structured-link file-link"')
      expect(html, text).toContain(`data-link-path="${R}"`)
    }
  })

  it('gives one chip named after the picture', () => {
    const item = { id: 'i1', kind: 'note', title: 'Colours', context: LINE }
    expect(cardLinks(item, item, null).map((link) => [link.kind, link.label, link.path])).toEqual([['file', 'colour-options.png', R]])
  })

  // Each refused shape gives exactly what the reader gave before this rule (recorded on main at 3e0371a).
  const SHOP = '/Users/owner/Downloads/Shop'
  it.each([
    ['a label longer than 60 characters', `${'x'.repeat(59)}: ${R}`, [[SHOP, 61, 88, null]]],
    ['a label holding a /', `See a/b: ${R}`, [[SHOP, 9, 36, null]]],
    ['a label holding a ~', `Home ~: ${R}`, [[SHOP, 8, 35, null]]],
    ['a label holding a backtick', `\`code\`: ${R}`, [[SHOP, 8, 35, null]]],
    ['two labels', 'A: B: /p q.md', []],
    ['two labels before a rooted path', `A: B: ${R}`, [[SHOP, 6, 33, null]]],
    ['a colon with no space', `The picture:${R}`, []],
    ['a colon with two spaces', `The picture:  ${R}`, [[SHOP, 14, 41, null]]],
    ['a path followed by more words', `The picture: ${R} is ready`, [[SHOP, 13, 40, null]]],
    ['a file, then a sentence', 'Error: /var/log/app.log not found in config.yaml', [['/var/log/app.log', 7, 23, null]]],
    ['a command line', 'Run: /usr/local/bin/tool --flag file.txt', [['/usr/local/bin/tool', 5, 24, null]]],
    ['two paths', 'Note: ~/a.md and ~/b.md', [['~/a.md', 6, 12, null], ['~/b.md', 17, 23, null]]],
    ['a folder, then a sentence with a comma', 'See: /Users/owner/repo is ready, then open notes.md', [['/Users/owner/repo', 5, 22, null]]],
    ['a label followed by a URL', 'Docs: https://example.com/Shop colours/colour-options.png', []],
  ])('leaves it as before: %s', (_name, text, expected) => {
    expect(links(text), text).toEqual(expected)
  })

  it('still links a reference written in the label', () => {
    const shape = (text: string) => findPlainLinks(text, 0, text.length, { repo: 'owner/name' }).map((link) => [link.kind, link.text, link.start, link.end])
    expect(shape(`PR #12: ${R}`)).toEqual([['pr', '#12', 3, 6], ['file', R, 8, 8 + R.length]])
    expect(shape(`Fixes #284: ${R}`)).toEqual([['issue', '#284', 6, 10], ['file', R, 12, 12 + R.length]])
  })

  it('reads a label whose colon sits inside bold markers', () => {
    expect(links(`**File:** ${R}`)).toEqual([[R, 10, 10 + R.length, null]])
    expect(links(`**File**: ${R}`)).toEqual([[R, 10, 10 + R.length, null]])
    expect(links(`- **Before:** \`${R}\``)).toEqual([[R, 15, 15 + R.length, null]])
  })

  it('ends the link before trailing whitespace', () => {
    expect(links(`File: ${R}   `)).toEqual([[R, 6, 6 + R.length, null]])
  })

  // recorded on main at 3e0371a, as the table above
  it.each([
    ['a command under a bin folder, after a label', 'Run: /Users/owner/My Tool/bin/tool a.js', []],
    ['a colon with no label before it', ': /tmp/a b.md', []],
    ['a bold label with two spaces after it', `**File:**  ${R}`, [[SHOP, 11, 38, null]]],
  ])('leaves it as before: %s', (_name, text, expected) => {
    expect(links(text), text).toEqual(expected)
  })

  it('reads a line of 20,000 characters in linear time', () => {
    const long = `The picture: /Users/owner/${'a b'.repeat(6_660)}.png`
    const labels = 'x: '.repeat(6_667)
    expect(long.length).toBeGreaterThanOrEqual(20_000)
    expect(labels.length).toBeGreaterThanOrEqual(20_000)
    const started = performance.now()
    expect(links(long)).toEqual([['/Users/owner/a', 13, 27, null]])
    expect(links(labels)).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('files: false (a friend\'s card)', () => {
  const text = 'Read /Users/owner/.ssh/id_ed25519 and ~/a.md, then see #12.'
  it('finds the reference and no path, with no folder and with one', () => {
    for (const ctx of [{ repo: REPO, files: false }, { repo: REPO, root: '/Users/owner/repo', files: false }]) {
      expect(findPlainLinks(text, 0, text.length, ctx).map((l) => l.kind)).toEqual(['issue'])
    }
    expect(findPlainLinks(text, 0, text.length, { repo: REPO }).map((l) => l.kind)).toEqual(['file', 'file', 'issue'])
  })
  it('a whole line that is one path with spaces is plain text too', () => {
    const line = '~/My notes/Garden plan.pdf'
    expect(findPlainLinks(line, 0, line.length, { repo: REPO }).map((l) => l.kind)).toEqual(['file'])
    expect(findPlainLinks(line, 0, line.length, { repo: REPO, files: false })).toEqual([])
    expect(renderStructuredText(line, { files: false })).not.toContain('data-link-path')
    expect(renderStructuredText(line, { files: false })).toContain(line)
    expect(renderStructuredText(line, {})).toContain('data-link-path')
  })
})
