// A card's files from the connecting Mac (#634), the hub's half: GET /api/remote/file on the remote
// entry serves a file a card already links, read-only, as a download, to a paired device. Every rule
// here is a table of hostile inputs: the request's form, the path's whole-path rule in a card's text,
// the file checks after symbolic links are resolved (a link to a directory, to a type off the list, a
// file swapped between the check and the read), the size limit while reading, and the route through
// the real gate and listener. Fixtures are synthetic (hub.example.ts.net, owner@example.com, laptop).
import { serveStatic } from '@hono/node-server/serve-static'
import type Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import type { Server } from 'node:http'
import { extname, join } from 'node:path'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { archiveBoard, getBoardRowWithPlan, insertItem, listBoards, openDb, upsertBoard, upsertPerson } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { startLocalViewer } from '../src/viewer-network.js'
import { GUARDED_ROUTES, remoteRouteAllowed, startRemoteEntry } from '../src/viewer-remote.js'
import type { RemoteEntry } from '../src/viewer-remote.js'
import {
  ALLOWED_ROOTS, DOCUMENT_EXTENSIONS, FILE_MAX, FILE_PATH, allowedPath, appDataPath, cardFilePaths, documentName, fileStream, hiddenPath, linkedFiles, linkedPathForm,
  openLinkedFile, readFileQuery, remoteFileRoute, servablePath,
} from '../src/remote-file.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { cardLinks } from '../public/link-strip.js'
import { repoFilePath } from '../public/source.js'
import { HUB_FILE_ROOTS, hubFileGroupHtml, hubFileListed } from '../public/hub-files.js'
import hubFilesModule from '../electron/hub-files.cjs'
import { waitUntil } from './wait.js'
import { HOST, LOGIN, deviceHeaders, freePort, newSecret, rawRequest, setting, writeSetting, device } from './remote-fixtures.js'

const b64 = (path: string) => Buffer.from(path, 'utf8').toString('base64url')
const target = (kind: string, id: string, path: string) => `${FILE_PATH}?kind=${kind}&id=${id}&path=${b64(path)}`
const ITEM = '6f1c2d3e-4a5b-4c6d-8e7f-001122334455'

describe('the document list', () => {
  it('is exactly the inert documents and images the brief names: no HTML, no SVG, nothing executable', () => {
    expect([...DOCUMENT_EXTENSIONS].sort()).toEqual(
      ['.csv', '.gif', '.jpeg', '.jpg', '.json', '.log', '.markdown', '.md', '.pdf', '.png', '.tsv', '.txt', '.webp', '.yaml', '.yml'],
    )
  })

  it.each([
    ['spec.md', true], ['notes.markdown', true], ['run.log', true], ['LOGO.PNG', true], ['a.b.json', true], ['.hidden.md', true],
    ['page.html', false], ['page.htm', false], ['icon.svg', false], ['tool.command', false], ['run.sh', false], ['app.app', false],
    ['spec.md.exe', false], ['md', false], ['.md', false], ['spec.', false], ['spec', false], ['report.pdf ', false], ['x.mdx', false],
  ])('%s is a document: %s', (name, expected) => {
    expect(documentName(name)).toBe(expected)
  })
})

describe('linkedPathForm: what a request may name', () => {
  it.each([
    '/Users/owner/docs/spec.md', '~/docs/spec.md', '/tmp/ü-notes.md', '/Users/owner/My notes.md', '/Users/owner/%2e%2e/x.md',
    '/Users/owner/a?x=1.md', '/Volumes/disk/report.pdf',
  ])('takes %s', (path) => {
    expect(linkedPathForm(path)).toBe(true)
  })

  it.each([
    ['empty', ''],
    ['relative', 'docs/spec.md'],
    ['a bare tilde', '~'],
    ['another user\'s home', '~other/spec.md'],
    ['the root', '/'],
    ['a .. segment', '/Users/owner/../etc/spec.md'],
    ['a leading .. after the home', '~/../other/spec.md'],
    ['a . segment', '/Users/./owner/spec.md'],
    ['an empty segment', '/Users//owner/spec.md'],
    ['a trailing slash', '/Users/owner/docs/'],
    ['a NUL', '/Users/owner/spec\u0000.md'],
    ['a newline', '/Users/owner/spec\n.md'],
    ['a C1 control', '/Users/owner/spec\u0085.md'],
    ['DEL', '/Users/owner/spec\u007f.md'],
    ['too long', `/${'a'.repeat(4096)}.md`],
    ['not text', 42],
  ])('refuses %s', (_name, path) => {
    expect(linkedPathForm(path)).toBe(false)
  })
})

describe('readFileQuery: the raw request target, exactly', () => {
  it('reads kind, id and a base64url path, in any order', () => {
    expect(readFileQuery(target('item', ITEM, '/Users/owner/spec.md'))).toEqual({ kind: 'item', id: ITEM, path: '/Users/owner/spec.md' })
    expect(readFileQuery(`${FILE_PATH}?path=${b64('~/a.md')}&kind=row&id=r1`)).toEqual({ kind: 'row', id: 'r1', path: '~/a.md' })
    expect(readFileQuery(target('item', ITEM, '/tmp/ü-notes.md'))).toEqual({ kind: 'item', id: ITEM, path: '/tmp/ü-notes.md' })
  })

  it.each([
    ['no query', FILE_PATH],
    ['an empty query', `${FILE_PATH}?`],
    ['a missing key', `${FILE_PATH}?kind=item&id=${ITEM}`],
    ['a repeated key', `${target('item', ITEM, '/Users/owner/spec.md')}&path=${b64('/etc/hosts.txt')}`],
    ['an extra key', `${target('item', ITEM, '/Users/owner/spec.md')}&x=1`],
    ['an empty pair', `${target('item', ITEM, '/Users/owner/spec.md')}&`],
    ['a key with no value', `${FILE_PATH}?kind&id=${ITEM}&path=${b64('/a/b.md')}`],
    ['two equals signs', `${FILE_PATH}?kind=item=row&id=${ITEM}&path=${b64('/Users/o/b.md')}`],
    ['an unknown kind', target('message', ITEM, '/Users/owner/spec.md')],
    ['an id with a slash', target('item', 'a/b', '/Users/owner/spec.md')],
    ['an id with a dot', target('item', '..', '/Users/owner/spec.md')],
    ['a plain path', `${FILE_PATH}?kind=item&id=${ITEM}&path=/Users/owner/spec.md`],
    ['padded base64', `${FILE_PATH}?kind=item&id=${ITEM}&path=${Buffer.from('/Users/o/a.md').toString('base64')}=`],
    ['standard base64', `${FILE_PATH}?kind=item&id=${ITEM}&path=${Buffer.from('/Users/o/??>.md').toString('base64')}`],
    ['base64 that is not canonical', `${FILE_PATH}?kind=item&id=${ITEM}&path=${b64('/Users/o/a.md').slice(0, -1)}B`],
    ['bytes that are not UTF-8', `${FILE_PATH}?kind=item&id=${ITEM}&path=${Buffer.from([0x2f, 0xff, 0x2e, 0x6d, 0x64]).toString('base64url')}`],
    ['a decoded path that fails the form', target('item', ITEM, '/Users/owner/../spec.md')],
    ['a fragment', `${target('item', ITEM, '/Users/owner/spec.md')}#x`],
    ['another route', `/api/remote/files?kind=item&id=${ITEM}&path=${b64('/a/b.md')}`],
    ['not text', null],
  ])('refuses %s', (_name, raw) => {
    expect(readFileQuery(raw)).toBeNull()
  })
})

// "Linked" is what the card draws: the page's own scanner (public/link-strip.js cardLinks) over the
// card's fields. These tables pin what that scanner makes of hostile and ordinary text.
const linkedIn = (text: string) => {
  const item = { id: ITEM, kind: 'note', title: text }
  return cardFilePaths(item, item)
}

describe('cardFilePaths: the file links a card draws, absolute or ~/', () => {
  const P = '/Users/owner/docs/spec.md'
  it.each([
    ['alone', P],
    ['after a space, before a space', `read ${P} first`],
    ['in backticks', `read \`${P}\` first`],
    ['in quotes', `"${P}" and '${P}'`],
    ['in curly quotes', `“${P}” and ‘${P}’`],
    ['in guillemets', `«${P}»`],
    ['in parentheses', `(see ${P})`],
    ['in brackets', `[${P}]`],
    ['in braces', `{${P}}`],
    ['as a Markdown link target', `[spec](${P})`],
    ['after an equals sign', `file=${P}`],
    ['before a comma', `${P}, then`],
    ['before a semicolon', `${P}; then`],
    ['before a colon and a space', `read ${P}: it says`],
    ['before an exclamation mark', `${P}!`],
    ['before a question mark', `${P}?`],
    ['before an ellipsis', `${P}…`],
    ['with a line', `${P}:12 is where`],
    ['with a line and a column', `${P}:12:3`],
    ['with a line range', `${P}:12-20`],
    ['at the end of a sentence', `Read ${P}.`],
    ['before a sentence', `Read ${P}. Then`],
    ['after a newline', `line one\n${P}`],
    ['before a spaced dash', `${P} — next`],
  ])('links it %s', (_name, text) => {
    expect(linkedIn(text)).toContain(P)
  })

  it.each([
    ['nowhere', 'nothing here', P],
    ['as a prefix of a longer name', `${P}x`, P],
    ['as a prefix of a longer path', `${P}/more`, P],
    ['as a prefix with a second extension', `${P}.bak`, P],
    ['as a suffix of a longer path', `/Volumes/x${P}`, P],
    ['as the tail of another path', P, '/docs/spec.md'],
    ['glued to a word before it', `see:${P}`, P],
    ['in angle brackets', `<${P}>`, P],
    ['glued to a dash after it', `${P}—next`, P],
    ['with a query-like tail', `${P}?raw=1`, P],
    ['with a fragment', `${P}#L3`, P],
    ['inside a fenced block', `\`\`\`\n${P}\n\`\`\``, P],
    ['as a file URL', `file://${P}`, P],
    ['in bold', `**${P}**`, P],
    ['shorter than what the text names', '/Users/owner/docs/spec.mdx', P],
    ['percent-encoded in the text', '/Users/owner/docs/%73pec.md', P],
    ['as the plain path when the text has it encoded', P, '/Users/owner/docs/%73pec.md'],
    ['the home form when the text names the full path', P, '~/docs/spec.md'],
    ['a root the page does not link', '/dev/notes.md', '/dev/notes.md'],
    ['across a space, in a sentence', 'see /Users/owner/My Documents/a.md here', '/Users/owner/My'],
    ['with spaces, in a sentence', 'see /Users/owner/My Documents/a.md here', '/Users/owner/My Documents/a.md'],
    ['another user\'s home', '~other/a.md', '~other/a.md'],
  ])('does not link it %s', (_name, text, path) => {
    expect(linkedIn(text)).not.toContain(path)
  })

  it('links a path with spaces that stands alone on its line, whole and only whole', () => {
    const shot = '/Users/owner/Downloads/Site menu change (7a)/1-before-after.png'
    const item = { id: ITEM, kind: 'note', title: 'Menu change', context: `Shots:\n- ${shot}\n- \`~/Desktop/Budget decisions.xlsx\`` }
    expect(cardFilePaths(item, item)).toEqual([shot, '~/Desktop/Budget decisions.xlsx'])
    expect(cardFilePaths(item, item)).not.toContain('/Users/owner/Downloads/Site')
  })

  // A repo-relative link is served by the path it names in the card's recorded folder (repoFilePath, the
  // page's own join), the string the page sends: no other normalisation.
  it('answers a repo-relative link of an item by its joined path, once', () => {
    const item = { id: ITEM, kind: 'note', title: 'see docs/spec.md and /Users/o/a.md', context: 'again docs/spec.md:3', repo_root: '/Users/o/repo' }
    expect(cardLinks(item, item, null).filter((link) => link.kind === 'file').map((link) => link.path)).toEqual(['docs/spec.md', '/Users/o/a.md'])
    expect(cardFilePaths(item, item)).toEqual(['/Users/o/repo/docs/spec.md', '/Users/o/a.md'])
    // the same file named both ways is one chip, and one path
    const both = { ...item, title: 'see docs/spec.md and /Users/o/repo/docs/spec.md', context: undefined }
    expect(cardFilePaths(both, both)).toEqual(['/Users/o/repo/docs/spec.md'])
    // a folder recorded with a trailing slash joins with one
    const slash = { ...item, repo_root: '/Users/o/repo/' }
    expect(cardFilePaths(slash, slash)).toEqual(['/Users/o/repo/docs/spec.md', '/Users/o/a.md'])
  })

  // The joined path must start with /, as the page offers an open only for one that does. The scanner
  // takes only an absolute folder (public/links.js ROOT_RE), so a card never gives a `~/` one: the hub's
  // own guard is pinned with the card's links stubbed.
  it('adds nothing for a link in a ~/ folder, by the scanner and by its own guard', async () => {
    const item = { id: ITEM, kind: 'note', title: 'see docs/spec.md and /Users/o/a.md', repo_root: '~/repo' }
    expect(cardFilePaths(item, item)).toEqual(['/Users/o/a.md'])
    vi.resetModules()
    vi.doMock('../public/link-strip.js', () => ({
      cardLinks: () => [
        { kind: 'file', key: 'file:~/repo/docs/spec.md', path: 'docs/spec.md', root: '~/repo', label: 'spec.md' },
        { kind: 'file', key: 'file:~/docs/plan.md', path: 'docs/plan.md', root: '~', label: 'plan.md' },
        { kind: 'file', key: 'file:/Users/o/repo/docs/spec.md', path: 'docs/spec.md', root: '/Users/o/repo', label: 'spec.md' },
      ],
    }))
    try {
      const stubbed = await import('../src/remote-file.js')
      expect(stubbed.linkedPathForm('~/repo/docs/spec.md')).toBe(true)
      expect(stubbed.cardFilePaths(item, item)).toEqual(['/Users/o/repo/docs/spec.md'])
    } finally {
      vi.doUnmock('../public/link-strip.js')
      vi.resetModules()
    }
  })

  it('answers a repo-relative link of a row by its plan\'s folder, and none for a row of another repository', () => {
    const plan = { id: 'b1', title: 'Plan', repo: 'owner/repo', repo_root: '/Users/o/repo' }
    expect(cardFilePaths({ id: 'r1', label: 'one', note: 'see docs/plan.md' }, plan)).toEqual(['/Users/o/repo/docs/plan.md'])
    expect(cardFilePaths({ id: 'r2', label: 'two', note: 'see docs/plan.md', issue_repo: 'owner/other', issue_number: 7 }, plan)).toEqual([])
  })

  it.each([
    ['a Windows-form folder', 'C:\\Users\\o\\repo'],
    ['a folder with //', '/Users//o/repo'],
    ['a folder with a . segment', '/Users/o/./repo'],
  ])('adds nothing for %s', (_name, root) => {
    const item = { id: ITEM, kind: 'note', title: 'see docs/spec.md and /Users/o/a.md', repo_root: root }
    expect(cardLinks(item, item, null).filter((link) => link.kind === 'file').map((link) => link.path)).toEqual(['docs/spec.md', '/Users/o/a.md'])
    expect(cardFilePaths(item, item)).toEqual(['/Users/o/a.md'])
  })

  it('reads an item\'s title, detail, context, next step, impact, next-after, outcome and options, never the human\'s words', () => {
    const at = (name: string) => `/Users/owner/${name}.md`
    const item = {
      id: ITEM, kind: 'question', title: at('t'), detail: at('d'), context: at('c'), next_step: at('n'), impact: at('i'), next_after: at('a'),
      outcome: at('o'), options: [{ label: at('ol'), detail: at('od') }], reply: at('reply'), annotation: at('annotation'), reply_context: at('rc'),
    }
    expect(cardFilePaths(item, item).sort()).toEqual(['a', 'c', 'd', 'i', 'n', 'o', 'od', 'ol', 't'].map(at).sort())
  })

  it('reads a row\'s label, note and the same others, never its annotation or history', () => {
    const at = (name: string) => `/Users/owner/${name}.md`
    const row = {
      id: 'r1', label: at('l'), note: at('no'), context: at('c'), next_step: at('n'), impact: at('i'), next_after: at('a'), outcome: at('o'),
      options: [{ label: at('x'), detail: at('y') }], annotation: at('annotation'), history: [{ note: at('history') }],
    }
    expect(cardFilePaths(row, { id: 'b1' }).sort()).toEqual(['a', 'c', 'i', 'l', 'n', 'no', 'o', 'x', 'y'].map(at).sort())
  })
})

describe('the root allowlist', () => {
  it.each([
    ['~/notes/a.md', true], ['/Users/owner/a.md', true], ['/Volumes/Disk/a.md', false], ['/Volumes/Macintosh HD/Users/owner/a.md', false], ['/tmp/a.md', true], ['/private/tmp/a.md', true],
    ['/var/folders/ab/T/a.md', true], ['/private/var/folders/ab/a.md', true],
    ['/etc/hosts.txt', false], ['/private/etc/x.json', false], ['/Library/Logs/x.log', false], ['/var/log/system.log', false],
    ['/Applications/X.app/Contents/Info.json', false], ['/usr/share/x.md', false], ['/opt/x.md', false], ['/System/x.json', false],
    ['/private/var/db/x.json', false], ['/home/owner/a.md', false], ['/Users', false], ['/tmpx/a.md', false], ['/Usersx/a.md', false],
  ])('%s is under an allowed root: %s', (path, expected) => {
    expect(allowedPath(path)).toBe(expected)
    expect(servablePath(path)).toBe(expected)
  })

  it('takes the real home folder as allowed for a resolved target', () => {
    expect(allowedPath('/home/owner/a.md', '/home/owner')).toBe(true)
    expect(allowedPath('/home/ownerx/a.md', '/home/owner')).toBe(false)
    expect(allowedPath('/home/owner', '/home/owner')).toBe(false)
  })
})

describe('the hidden-file rule', () => {
  it.each([
    ['~/.ssh/config.json', true], ['/Users/owner/.config/gh/hosts.yml', true], ['/Users/owner/repo/.env.json', true],
    ['/Users/owner/repo/.git/HEAD.txt', true], ['~/notes/.draft.md', true], ['/Users/owner/docs/spec.md', false], ['~/notes/a.b.md', false],
  ])('%s is hidden: %s', (path, hidden) => {
    expect(hiddenPath(path)).toBe(hidden)
    expect(servablePath(path)).toBe(!hidden)
  })
})

// A home's Library holds apps' settings and data, often with tokens: the Mac's counterpart of ~/.config,
// which stays on the hub. The cloud folders a sync app keeps there hold documents.
describe('the app-data rule', () => {
  it.each([
    ['~/Library/Application Support/SomeApp/config.json', true], ['~/Library/Group Containers/group.x/settings.json', true],
    ['/Users/owner/Library/Containers/com.example/Data/settings.json', true], ['/Users/owner/Library/Application Support/SomeApp/config.json', true],
    ['~/Library/Logs/app.log', true], ['~/Library/notes.md', true], ['~/Library/CloudStorage.json', true],
    // the Mac's file system ignores case by default, so the rule does too
    ['~/library/application support/x.json', true], ['~/LIBRARY/CloudStorage/x.md', false],
    ['~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', false], ['~/Library/Mobile Documents/com~apple~CloudDocs/Notes/plan.md', false],
    ['/Users/owner/Library/CloudStorage/Drive/a.md', false],
    ['/Users/owner/Documents/Library/a.md', false], ['/Users/owner/repo/Library/a.md', false], ['/tmp/Library/a.md', false], ['~/Libraryx/a.md', false],
  ])('%s is app data: %s', (path, appData) => {
    expect(appDataPath(path)).toBe(appData)
    expect(servablePath(path)).toBe(!appData)
  })

  it('counts the real home folder\'s Library for a resolved target', () => {
    expect(appDataPath('/home/owner/Library/Application Support/a.json', '/home/owner')).toBe(true)
    expect(appDataPath('/home/owner/Library/CloudStorage/a.json', '/home/owner/')).toBe(false)
    expect(appDataPath('/home/ownerx/Library/a.json', '/home/owner')).toBe(false)
    expect(appDataPath('/home/owner/docs/a.json', '/home/owner')).toBe(false)
  })
})

// The page offers Open a copy on this Mac for exactly the links the hub accepts on form, and the
// connecting Mac's main asks for exactly those: the same texts through all three rules.
describe('one rule on three sides: the page, the connecting Mac and the hub', () => {
  const texts = [
    '/Users/owner/colon.md: it says', '/x/spec.md: not a root the page links', '/Users/owner/spec.md! done', '/Users/owner/spec.md? maybe', '“/Users/owner/curly.md”', '{/Users/owner/brace.md}',
    'x=/Users/owner/eq.md', '/Users/owner/col.md:12:3', '/Users/owner/range.md:12-20', '~/notes/plan.txt', '/Users/owner/page.html',
    '/Users/owner/run.sh', '/Users/owner/../etc/x.md', 'x /Users//owner/a.md', '/Users/owner/.ssh/id.json', '~/.config/gh/hosts.yml',
    '/Users/owner/repo/.git/HEAD.txt', '/Users/owner/repo/.env.json', '/Users/owner/LOGO.PNG', '/Users/owner/ü-plan.md', '/Users/owner/a%2Fb.md',
    '/Users/owner/.', '/tmp/x', '[spec](/Users/owner/md-link.md)', '`/Users/owner/code.md:4`', '/Users/owner/a-.md-',
    // system locations stay on the hub; the allowed roots besides the home are served
    '/etc/hosts.txt', '/private/etc/x.json', '/Library/Logs/x.log', '/var/log/system.log', '/Applications/X.app/Contents/Info.json',
    '/usr/share/notes.md', '/opt/tool/readme.md', '/System/Library/x.json', '/private/var/db/x.json',
    '/tmp/tmp-note.md', '/private/tmp/private-tmp.md', '/var/folders/ab/cd/T/folders.md', '/private/var/folders/ab/T/pv.md', '/Volumes/Disk/vol.md',
    // a path with spaces alone on its line links whole on every side; a hidden or system one is still refused
    '/Users/owner/Site menu (7a)/shot 1.png', '~/.secret notes/a b.md', '/etc/a b/c d.txt', '/Users/owner/a b/run me.sh',
    // apps' settings under a home's Library stay on the hub; the cloud folders a sync app keeps there are served
    '~/Library/Application Support/SomeApp/config.json', '/Users/owner/Library/Containers/com.example/Data/settings.json',
    '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', '~/Library/Mobile Documents/com~apple~CloudDocs/Notes/plan.md',
  ]
  const { fileRequest, servablePath: mainServable } = hubFilesModule

  // a repo-relative link is judged on the path it names in its folder, the one the page sends; what the page
  // offers is read from its own chip (hubFileGroupHtml), and the connecting Mac's main sees only what it sends
  const sent = (link: ReturnType<typeof cardLinks>[number]) => (link.root === undefined ? link.path! : repoFilePath(link.root, link.path!))
  const offered = (link: ReturnType<typeof cardLinks>[number]) =>
    hubFileGroupHtml({ chip: (attrs = '') => (attrs ? 'OPEN' : 'PLAIN'), copy: '', link: link as never, entity: { kind: 'item', id: ITEM } }).includes('OPEN')
  const agree = (item: Record<string, unknown>) => {
    const strip = cardLinks(item as never, item as never, null).filter((link) => link.kind === 'file')
    const page = strip.filter(offered).map(sent)
    const hub = cardFilePaths(item as never, item as never).filter((path) => servablePath(path))
    const main = page.filter((path) => fileRequest([{ kind: 'item', id: ITEM, path }]) !== null && mainServable(path))
    expect(page).toEqual(hub)
    expect(main).toEqual(hub)
  }

  it.each(texts)('agrees on %j', (text) => {
    agree({ id: ITEM, kind: 'note', title: text })
  })

  // "Label: path" with spaces links the whole path on every side; a refused shape gives what it gave before.
  it('reads a path with spaces after a short label whole, and a refused shape as before', () => {
    const shot = '/Users/owner/Downloads/Shop colours (comparison)/colour-options.png'
    const cases: Array<[string, string[]]> = [
      [`The picture: ${shot}`, [shot]],
      [`- Before: \`${shot}\``, [shot]],
      [`The picture: ${shot} is ready`, ['/Users/owner/Downloads/Shop']],
      [`${'x'.repeat(59)}: ${shot}`, ['/Users/owner/Downloads/Shop']],
      ['Note: ~/a.md and ~/b.md', ['~/a.md', '~/b.md']],
    ]
    for (const [text, paths] of cases) {
      const item = { id: ITEM, kind: 'note', title: 'Colours', context: text }
      expect(cardFilePaths(item, item), text).toEqual(paths)
      agree(item)
    }
  })

  const rooted = 'see docs/spec.md, docs/page.html, .github/ci.yml, docs/plan.txt:3 and /Users/owner/a.md'
  it.each([
    '/Users/owner/repo', '/Users/owner/repo/', '/Users/owner/.claude/worktrees/x', '/etc/repo', '/', 'C:\\repo', '/Users//owner/repo', '/tmp/repo',
    '~/repo', '~', '/Users/owner/Library/Application Support/SomeApp', '/Users/owner/Library/CloudStorage/Drive/My Drive/repo',
  ])('agrees on repo-relative links in the folder %j', (root) => {
    agree({ id: ITEM, kind: 'note', title: rooted, repo_root: root })
  })

  it('keeps one list of allowed roots per side, the same on all three', () => {
    expect([...ALLOWED_ROOTS]).toEqual(['/Users/', '/tmp/', '/private/tmp/', '/var/folders/', '/private/var/folders/'])
    expect([...hubFilesModule.ALLOWED_ROOTS]).toEqual([...ALLOWED_ROOTS])
    expect([...HUB_FILE_ROOTS]).toEqual([...ALLOWED_ROOTS])
  })

  it('accepts the forms the old boundary rule refused, and refuses the hidden, climbing and system ones', () => {
    const served = texts.flatMap((text) => {
      const item = { id: ITEM, kind: 'note', title: text }
      return cardFilePaths(item, item).filter((path) => servablePath(path))
    })
    expect(served).toEqual([
      '/Users/owner/colon.md', '/Users/owner/spec.md', '/Users/owner/spec.md', '/Users/owner/curly.md', '/Users/owner/brace.md', '/Users/owner/eq.md',
      '/Users/owner/col.md', '/Users/owner/range.md', '~/notes/plan.txt', '/Users/owner/LOGO.PNG', '/Users/owner/ü-plan.md',
      '/Users/owner/a%2Fb.md', '/Users/owner/md-link.md', '/Users/owner/code.md',
      '/tmp/tmp-note.md', '/private/tmp/private-tmp.md', '/var/folders/ab/cd/T/folders.md', '/private/var/folders/ab/T/pv.md',
      '/Users/owner/Site menu (7a)/shot 1.png',
      '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', '~/Library/Mobile Documents/com~apple~CloudDocs/Notes/plan.md',
    ])
  })
})

describe('linkedFiles and getBoardRowWithPlan: the card from the store', () => {
  let db: Database.Database
  beforeAll(() => {
    db = openDb(join(scratchDir('remote-file-store-'), 'inbox.db'))
  })
  afterAll(() => db.close())

  it('finds an item, a row of an active plan and a row of an archived plan; an unknown id is null', () => {
    const id = insertItem(db, { project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Read /Users/owner/a.md', context: 'and ~/b.txt' })
    const read = linkedFiles(db)
    expect(read('item', id)).toEqual(['/Users/owner/a.md', '~/b.txt'])
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'Plan', rows: [{ label: 'one', status: 'tracked', note: 'see /Users/owner/c.md' }] })
    const board = listBoards(db)[0]!
    const rowId = board.rows[0]!.id
    expect(read('row', rowId)).toEqual(['/Users/owner/c.md'])
    expect(archiveBoard(db, board.id, board.revision)).toBe(true)
    expect(getBoardRowWithPlan(db, rowId)).toMatchObject({ row: { id: rowId, note: 'see /Users/owner/c.md' }, board: { id: board.id, status: 'archived' } })
    expect(read('row', rowId)).toEqual(['/Users/owner/c.md'])
    expect(read('item', 'no-such-item')).toBeNull()
    expect(read('row', 'no-such-row')).toBeNull()
    // an item id never names a row, nor the other way round
    expect(read('row', id)).toBeNull()
    expect(read('item', rowId)).toBeNull()
  })

  it('reads a row against its plan, as the page does: a relative path is served by the plan\'s folder', () => {
    upsertBoard(db, {
      project: 'p', stream: 's', agent: 'a', title: 'Rooted plan', repoRoot: '/Users/owner/repo',
      rows: [{ label: 'two', status: 'tracked', note: 'see docs/spec.md and /Users/owner/d.md' }],
    })
    const rowId = listBoards(db).find((plan) => plan.title === 'Rooted plan')!.rows[0]!.id
    expect(linkedFiles(db)('row', rowId)).toEqual(['/Users/owner/repo/docs/spec.md', '/Users/owner/d.md'])
  })
})

describe('linkedFiles: a friend\'s card names no file on this Mac', () => {
  const KEY = '/Users/owner/.ssh/id_ed25519.md'
  let db: Database.Database
  let friend: string
  beforeAll(() => {
    db = openDb(join(scratchDir('remote-file-friend-'), 'inbox.db'))
    friend = upsertPerson(db, 'friend@example.com', 'Friend')
  })
  afterAll(() => db.close())

  it('serves the owner\'s card and refuses a friend\'s item, with the same text', () => {
    const text = { title: `Read ${KEY}`, context: 'and ~/notes.md and /Users/owner/spec.md:3' }
    const mine = insertItem(db, { project: 'garden', stream: 's', agent: 'a', kind: 'note', ...text })
    const theirs = insertItem(db, { project: 'garden', stream: `${friend}/s`, agent: 'a', kind: 'note', person: friend, ...text })
    const read = linkedFiles(db)
    expect(read('item', mine)).toEqual([KEY, '~/notes.md', '/Users/owner/spec.md'])
    expect(read('item', theirs)).toEqual([])
  })

  it('refuses a friend\'s step, in the friend\'s plan or in the owner\'s, and still serves the owner\'s step beside it', () => {
    upsertBoard(db, { project: 'garden', stream: 'main', agent: 'a', title: 'Owner plan', rows: [
      { label: 'mine', status: 'tracked', note: `see ${KEY}` }, { label: 'theirs', status: 'tracked', note: `see ${KEY}` },
    ] })
    upsertBoard(db, { project: 'garden', stream: `${friend}/x`, agent: 'a', title: 'Friend plan', person: friend, rows: [{ label: 'own', status: 'tracked', note: `see ${KEY}` }] })
    const plans = listBoards(db)
    const owner = plans.find((p) => p.title === 'Owner plan')!
    const guest = plans.find((p) => p.title === 'Friend plan')!
    db.prepare(`UPDATE board_rows SET person = ? WHERE id = ?`).run(friend, owner.rows.find((r) => r.label === 'theirs')!.id)
    const read = linkedFiles(db)
    expect(read('row', owner.rows.find((r) => r.label === 'mine')!.id)).toEqual([KEY])
    expect(read('row', owner.rows.find((r) => r.label === 'theirs')!.id)).toEqual([])
    expect(read('row', guest.rows[0]!.id)).toEqual([])
    // an owner's step in the friend's plan reads against a plan that is not the owner's
    db.prepare(`UPDATE board_rows SET person = NULL WHERE id = ?`).run(guest.rows[0]!.id)
    expect(read('row', guest.rows[0]!.id)).toEqual([])
  })

  it('the file route answers 404 for it, even for a file that exists and is named in the text, and 200 for the owner\'s card', async () => {
    const dir = scratchDir('remote-file-friend-route-')
    const file = join(dir, 'secret.md')
    writeFileSync(file, 'owner only')
    const text = `Read ${file}`
    const mine = insertItem(db, { project: 'garden', stream: 't', agent: 'a', kind: 'note', title: text })
    const theirs = insertItem(db, { project: 'garden', stream: `${friend}/t`, agent: 'a', kind: 'note', person: friend, title: text })
    const app = new Hono()
    app.get(FILE_PATH, remoteFileRoute({ linked: linkedFiles(db), deviceOf: () => '3f9c0a1b2d4e5f60', home: dir }))
    const ask = (id: string) => {
      const url = target('item', id, file)
      return app.request(url, { method: 'GET' }, { incoming: { url, headers: {} } })
    }
    expect((await ask(mine)).status).toBe(200)
    const refused = await ask(theirs)
    expect(refused.status).toBe(404)
    expect(await refused.text()).not.toContain('owner only')
  })
})

describe('openLinkedFile: the file checks after links are resolved', () => {
  afterEach(() => removeScratchDirs())
  const home = () => scratchDir('remote-file-home-')
  const close = (opened: ReturnType<typeof openLinkedFile>) => { if (opened.ok) closeSync(opened.fd) }

  it('opens a regular listed file, by its path or under the home for ~/', () => {
    const dir = home()
    mkdirSync(join(dir, 'docs'))
    writeFileSync(join(dir, 'docs', 'spec.md'), '# spec\n')
    const full = openLinkedFile(join(dir, 'docs', 'spec.md'), '/nonexistent-home')
    expect(full).toMatchObject({ ok: true, size: 7 })
    close(full)
    const tilde = openLinkedFile('~/docs/spec.md', dir)
    expect(tilde).toMatchObject({ ok: true, size: 7 })
    close(tilde)
  })

  it('follows a link to a listed regular file', () => {
    const dir = home()
    writeFileSync(join(dir, 'real.txt'), 'hello')
    symlinkSync(join(dir, 'real.txt'), join(dir, 'alias.md'))
    const opened = openLinkedFile(join(dir, 'alias.md'), dir)
    expect(opened).toMatchObject({ ok: true, size: 5 })
    close(opened)
  })

  it.each([
    ['a missing file', (dir: string) => join(dir, 'missing.md'), 'not_found'],
    ['a missing folder on the way', (dir: string) => join(dir, 'nope', 'missing.md'), 'not_found'],
    ['a folder named like a document', (dir: string) => { mkdirSync(join(dir, 'folder.md')); return join(dir, 'folder.md') }, 'not_found'],
    ['a link to a folder named like a document', (dir: string) => { mkdirSync(join(dir, 'real.md')); symlinkSync(join(dir, 'real.md'), join(dir, 'dir.md')); return join(dir, 'dir.md') }, 'not_found'],
    // the resolved target's own name is checked first
    ['a link to a folder', (dir: string) => { mkdirSync(join(dir, 'real')); symlinkSync(join(dir, 'real'), join(dir, 'dir.md')); return join(dir, 'dir.md') }, 'not_a_document'],
    ['a path through a linked folder to a type off the list', (dir: string) => { mkdirSync(join(dir, 'real')); writeFileSync(join(dir, 'real', 'x.sh'), 'x'); symlinkSync(join(dir, 'real', 'x.sh'), join(dir, 'real', 'x.md')); symlinkSync(join(dir, 'real'), join(dir, 'via')); return join(dir, 'via', 'x.md') }, 'not_a_document'],
    ['a link to a type off the list', (dir: string) => { writeFileSync(join(dir, 'page.html'), '<p>'); symlinkSync(join(dir, 'page.html'), join(dir, 'page.md')); return join(dir, 'page.md') }, 'not_a_document'],
    ['a visible name that resolves into a hidden folder', (dir: string) => { mkdirSync(join(dir, '.secret')); writeFileSync(join(dir, '.secret', 'keys.json'), '{}'); symlinkSync(join(dir, '.secret', 'keys.json'), join(dir, 'keys.json')); return join(dir, 'keys.json') }, 'not_found'],
    ['a visible name that resolves to a hidden file', (dir: string) => { writeFileSync(join(dir, '.env.json'), '{}'); symlinkSync(join(dir, '.env.json'), join(dir, 'env.json')); return join(dir, 'env.json') }, 'not_found'],
    ['a link to a file with no extension', (dir: string) => { writeFileSync(join(dir, 'secret'), 'x'); symlinkSync(join(dir, 'secret'), join(dir, 'note.txt')); return join(dir, 'note.txt') }, 'not_a_document'],
    ['a dangling link', (dir: string) => { symlinkSync(join(dir, 'gone.md'), join(dir, 'dangling.md')); return join(dir, 'dangling.md') }, 'not_found'],
    ['a link loop', (dir: string) => { symlinkSync(join(dir, 'b.md'), join(dir, 'a.md')); symlinkSync(join(dir, 'a.md'), join(dir, 'b.md')); return join(dir, 'a.md') }, 'not_found'],
    ['a named pipe', (dir: string) => { execFileSync('/usr/bin/mkfifo', [join(dir, 'pipe.log')]); return join(dir, 'pipe.log') }, 'not_found'],
    ['a file over 25 MB', (dir: string) => { writeFileSync(join(dir, 'big.log'), ''); truncateSync(join(dir, 'big.log'), FILE_MAX + 1); return join(dir, 'big.log') }, 'too_large'],
  ])('refuses %s', (_name, make, reason) => {
    const dir = home()
    expect(openLinkedFile(make(dir), dir)).toEqual({ ok: false, reason })
  })

  // a visible, allowed path that resolves to a system location is refused there, before it is read
  const systemFile = ['/etc/racoon/psk.txt', '/usr/share/misc/syscalls.json', '/usr/share/icu/icutzformat.txt'].find((file) => existsSync(file))
  it.skipIf(systemFile === undefined)('refuses a link in the home folder to a listed file in a system location', () => {
    const dir = home()
    symlinkSync(systemFile!, join(dir, `system${extname(systemFile!)}`))
    expect(openLinkedFile(`~/system${extname(systemFile!)}`, dir)).toEqual({ ok: false, reason: 'not_found' })
    expect(openLinkedFile(join(dir, `system${extname(systemFile!)}`), dir)).toEqual({ ok: false, reason: 'not_found' })
  })

  it('refuses a link in the home folder to a folder outside the allowed roots', () => {
    const dir = home()
    symlinkSync('/etc', join(dir, 'etc'))
    expect(openLinkedFile('~/etc/hosts.txt', dir)).toEqual({ ok: false, reason: 'not_found' })
  })

  // A target outside the rule answers as a missing one does, so a refusal never says whether it exists.
  it('answers a target outside the rule, or hidden, as it answers a missing one', () => {
    const dir = home()
    const outside = mkdtempSync('/var/tmp/remote-file-oracle-')
    try {
      writeFileSync(join(outside, 'there.md'), 'x')
      writeFileSync(join(outside, 'there.sh'), 'x')
      mkdirSync(join(dir, '.hidden'))
      writeFileSync(join(dir, '.hidden', 'there.md'), 'x')
      symlinkSync(outside, join(dir, 'out'))
      symlinkSync(join(dir, '.hidden'), join(dir, 'hid'))
      const missing = { ok: false, reason: 'not_found' }
      for (const [there, gone] of [
        ['out/there.md', 'out/gone.md'], ['out/there.sh', 'out/gone.sh'], ['hid/there.md', 'hid/gone.md'],
      ] as const) {
        expect(openLinkedFile(join(dir, gone), dir)).toEqual(missing)
        expect(openLinkedFile(join(dir, there), dir)).toEqual(missing)
        expect(openLinkedFile(`~/${there}`, dir)).toEqual(missing)
      }
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('keeps not_a_document for a type off the list inside the rule', () => {
    const dir = home()
    writeFileSync(join(dir, 'page.html'), '<p>')
    symlinkSync(join(dir, 'page.html'), join(dir, 'page.md'))
    expect(openLinkedFile(join(dir, 'page.md'), dir)).toEqual({ ok: false, reason: 'not_a_document' })
  })

  it('serves a path under /tmp that resolves to /private/tmp', () => {
    const tmp = mkdtempSync('/tmp/remote-file-tmp-')
    try {
      writeFileSync(join(tmp, 'note.md'), 'in tmp')
      const opened = openLinkedFile(join(tmp, 'note.md'), '/nonexistent-home')
      expect(opened).toMatchObject({ ok: true, size: 6 })
      close(opened)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('takes a file of exactly 25 MB', () => {
    const dir = home()
    writeFileSync(join(dir, 'edge.log'), '')
    truncateSync(join(dir, 'edge.log'), FILE_MAX)
    const opened = openLinkedFile(join(dir, 'edge.log'), dir)
    expect(opened).toMatchObject({ ok: true, size: FILE_MAX })
    close(opened)
  })

  it.skipIf(process.getuid?.() === 0)('refuses a file it may not read as unreadable', () => {
    const dir = home()
    writeFileSync(join(dir, 'locked.md'), 'x')
    chmodSync(join(dir, 'locked.md'), 0o000)
    expect(openLinkedFile(join(dir, 'locked.md'), dir)).toEqual({ ok: false, reason: 'unreadable' })
    chmodSync(join(dir, 'locked.md'), 0o600)
  })

  it('refuses a file replaced by a link between the check and the open', () => {
    const dir = home()
    writeFileSync(join(dir, 'spec.md'), 'fine')
    writeFileSync(join(dir, 'other.md'), 'other')
    const opened = openLinkedFile(join(dir, 'spec.md'), dir, {
      beforeOpen: () => {
        renameSync(join(dir, 'spec.md'), join(dir, 'moved.md'))
        symlinkSync(join(dir, 'other.md'), join(dir, 'spec.md'))
      },
    })
    expect(opened).toEqual({ ok: false, reason: 'not_found' })
  })

  // the open is the check: type and size come from the descriptor, so a file swapped for another file
  // at the same checked path is the file at that path, which the same path rules already allowed
  it('serves the file at the checked path when another file replaces it before the open', () => {
    const dir = home()
    writeFileSync(join(dir, 'spec.md'), 'fine')
    writeFileSync(join(dir, 'other.md'), 'other!')
    const opened = openLinkedFile(join(dir, 'spec.md'), dir, { beforeOpen: () => renameSync(join(dir, 'other.md'), join(dir, 'spec.md')) })
    expect(opened).toMatchObject({ ok: true, size: 6 })
    close(opened)
  })

  it('takes the size from the opened file, not from an earlier look at the path', () => {
    const dir = home()
    writeFileSync(join(dir, 'spec.md'), 'fine')
    writeFileSync(join(dir, 'big.md'), '')
    truncateSync(join(dir, 'big.md'), FILE_MAX + 1)
    expect(openLinkedFile(join(dir, 'spec.md'), dir, { beforeOpen: () => renameSync(join(dir, 'big.md'), join(dir, 'spec.md')) })).toEqual({ ok: false, reason: 'too_large' })
  })

  it('refuses a named pipe that replaces the file before the open, without waiting on it', () => {
    const dir = home()
    writeFileSync(join(dir, 'spec.md'), 'fine')
    const opened = openLinkedFile(join(dir, 'spec.md'), dir, {
      beforeOpen: () => { renameSync(join(dir, 'spec.md'), join(dir, 'moved.md')); execFileSync('/usr/bin/mkfifo', [join(dir, 'spec.md')]) },
    })
    expect(opened).toEqual({ ok: false, reason: 'not_found' })
  })

  // A folder on the way swapped for a link after the path was resolved and checked (world-writable
  // places such as /tmp allow it) must not widen what is served: the open fails on any link in the path.
  describe.skipIf(process.platform !== 'darwin')('a folder swapped for a link after the path was checked (macOS)', () => {
    it('refuses a file in a hidden folder', () => {
      const dir = home()
      mkdirSync(join(dir, 'a'))
      mkdirSync(join(dir, '.vault'))
      writeFileSync(join(dir, 'a', 'x.md'), 'benign')
      writeFileSync(join(dir, '.vault', 'x.md'), 'SECRET-FROM-HIDDEN-FOLDER')
      const opened = openLinkedFile(join(dir, 'a', 'x.md'), dir, {
        beforeOpen: () => { renameSync(join(dir, 'a'), join(dir, 'a-old')); symlinkSync(join(dir, '.vault'), join(dir, 'a')) },
      })
      expect(opened).toEqual({ ok: false, reason: 'not_found' })
    })

    it('refuses a file outside every allowed root', () => {
      const outside = mkdtempSync('/var/tmp/remote-file-outside-')
      try {
        const dir = home()
        mkdirSync(join(dir, 'a'))
        writeFileSync(join(dir, 'a', 'x.md'), 'benign')
        writeFileSync(join(outside, 'x.md'), 'OUTSIDE-THE-ROOTS')
        const opened = openLinkedFile(join(dir, 'a', 'x.md'), dir, {
          beforeOpen: () => { renameSync(join(dir, 'a'), join(dir, 'a-old')); symlinkSync(outside, join(dir, 'a')) },
        })
        expect(opened).toEqual({ ok: false, reason: 'not_found' })
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    })

    it('refuses a file swapped for a link, as before', () => {
      const dir = home()
      writeFileSync(join(dir, 'spec.md'), 'fine')
      writeFileSync(join(dir, 'other.md'), 'other')
      expect(openLinkedFile(join(dir, 'spec.md'), dir, {
        beforeOpen: () => { renameSync(join(dir, 'spec.md'), join(dir, 'moved.md')); symlinkSync(join(dir, 'other.md'), join(dir, 'spec.md')) },
      })).toEqual({ ok: false, reason: 'not_found' })
    })
  })
})

describe('fileStream: the size held while reading', () => {
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const chunks: Uint8Array[] = []
    const reader = stream.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  }
  // a fake file of `bytes`, read at a position; `grow` adds bytes once the first read is done
  const fake = (bytes: Buffer, grow = 0) => {
    let content = bytes
    let reads = 0
    const closed: number[] = []
    return {
      closed,
      read: async (_fd: number, length: number, position: number) => {
        reads += 1
        const chunk = content.subarray(position, position + length)
        if (reads === 1 && grow > 0) content = Buffer.concat([content, Buffer.alloc(grow, 0x41)])
        return Buffer.from(chunk)
      },
      close: (fd: number) => { closed.push(fd) },
      shrink: () => { content = content.subarray(0, 2) },
    }
  }

  it('reads exactly the size and closes the file', async () => {
    const file = fake(Buffer.from('hello world'))
    const changed = vi.fn()
    expect((await collect(fileStream(7, 11, { read: file.read, close: file.close, onChanged: changed }))).toString()).toBe('hello world')
    expect(file.closed).toEqual([7])
    expect(changed).not.toHaveBeenCalled()
  })

  it('serves an empty file', async () => {
    const file = fake(Buffer.alloc(0))
    expect((await collect(fileStream(7, 0, { read: file.read, close: file.close }))).length).toBe(0)
    expect(file.closed).toEqual([7])
  })

  it('fails a file that grows while it is read, before its last bytes go out', async () => {
    const file = fake(Buffer.alloc(200_000, 0x61), 10)
    const changed = vi.fn()
    const sent: number[] = []
    const reader = fileStream(7, 200_000, { read: file.read, close: file.close, onChanged: changed }).getReader()
    await expect((async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        sent.push(value.length)
      }
    })()).rejects.toThrow('the file changed while it was read')
    // what went out is short of the length the response promised
    expect(sent.reduce((a, b) => a + b, 0)).toBeLessThan(200_000)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(file.closed).toEqual([7])
  })

  it('fails a file that shrinks while it is read', async () => {
    const file = fake(Buffer.alloc(200_000, 0x61))
    const changed = vi.fn()
    const stream = fileStream(7, 200_000, { read: async (fd, length, position) => { if (position > 0) file.shrink(); return file.read(fd, length, position) }, close: file.close, onChanged: changed })
    await expect(collect(stream)).rejects.toThrow('the file changed while it was read')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(file.closed).toEqual([7])
  })

  it('fails a read error, and closes the file', async () => {
    const closed: number[] = []
    const stream = fileStream(7, 10, { read: async () => { throw new Error('EIO') }, close: (fd) => closed.push(fd) })
    await expect(collect(stream)).rejects.toThrow()
    expect(closed).toEqual([7])
  })

  it('never takes a size over the limit', async () => {
    const file = fake(Buffer.alloc(1))
    await expect(collect(fileStream(7, FILE_MAX + 1, { read: file.read, close: file.close }))).rejects.toThrow()
    expect(file.closed).toEqual([7])
  })

  it('closes the file when the reader cancels', async () => {
    const file = fake(Buffer.alloc(200_000))
    const reader = fileStream(7, 200_000, { read: file.read, close: file.close }).getReader()
    await reader.read()
    await reader.cancel()
    expect(file.closed).toEqual([7])
  })
})

// the handler by itself, behind a gate that is not the real one
describe('remoteFileRoute: the handler on its own', () => {
  afterEach(() => removeScratchDirs())

  const build = (device: string | null) => {
    const dir = scratchDir('remote-file-route-')
    writeFileSync(join(dir, 'spec.md'), 'the spec')
    const texts = vi.fn(() => [join(dir, 'spec.md')])
    const app = new Hono()
    app.get(FILE_PATH, remoteFileRoute({ linked: texts, deviceOf: () => device, home: dir }))
    const url = target('item', ITEM, join(dir, 'spec.md'))
    const call = (headers: Record<string, string> = {}) => app.request(url, { method: 'GET' }, { incoming: { url, headers } })
    return { call, texts }
  }

  it('refuses a request that carries no matched device with a bare 403, reading nothing', async () => {
    const { call, texts } = build(null)
    const response = await call()
    expect(response.status).toBe(403)
    expect(await response.text()).toBe('Forbidden')
    expect(texts).not.toHaveBeenCalled()
  })

  // the name a download is offered under: ASCII letters, digits, `.`, `_` and `-`, no leading dot, at most 120 characters
  it.each([
    ['spec.md', 'spec.md'],
    ['ü-plan.md', '_-plan.md'],
    ['My notes "draft".txt', 'My_notes__draft_.txt'],
    [`${'a'.repeat(200)}.md`, `${'a'.repeat(117)}.md`],
  ])('offers %s as %s', async (name, offered) => {
    const dir = scratchDir('remote-file-name-')
    writeFileSync(join(dir, name), 'x')
    const app = new Hono()
    app.get(FILE_PATH, remoteFileRoute({ linked: () => [join(dir, name)], deviceOf: () => '3f9c0a1b2d4e5f60', home: dir }))
    const url = target('item', ITEM, join(dir, name))
    const response = await app.request(url, { method: 'GET' }, { incoming: { url, headers: {} } })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${offered}"`)
    await response.text()
  })

  it('refuses a request that carries a body', async () => {
    const { call } = build('3f9c0a1b2d4e5f60')
    for (const headers of [{ 'content-length': '2' }, { 'transfer-encoding': 'chunked' }] as Array<Record<string, string>>) {
      const response = await call(headers)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ ok: false, reason: 'bad_request' })
    }
    const fine = await call({ 'content-length': '0' })
    expect(fine.status).toBe(200)
    expect(await fine.text()).toBe('the spec')
  })
})

// How many files a hub serves at once, and for how long: a device cannot hold the hub's files open without limit.
describe('remoteFileRoute: at most two files at once, and a time limit', () => {
  afterEach(() => removeScratchDirs())

  // a file of more than one 64 KiB chunk, so an unread response keeps its descriptor open
  const BIG = 200_000
  const build = () => {
    const dir = scratchDir('remote-file-slots-')
    const names = ['one.log', 'two.log', 'three.log', 'four.log']
    for (const name of names) writeFileSync(join(dir, name), 'x'.repeat(BIG))
    const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
    const linked = vi.fn(() => names.map((name) => join(dir, name)))
    const app = new Hono()
    app.get(FILE_PATH, remoteFileRoute({
      linked, deviceOf: () => '3f9c0a1b2d4e5f60', home: dir,
      timer: {
        set: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
        clear: (handle) => { (handle as { cleared: boolean }).cleared = true },
      },
    }))
    const destroyed: string[] = []
    const call = (name: string) => {
      const url = target('item', ITEM, join(dir, name))
      const outgoing = new EventEmitter()
      const socket = { destroy: () => { destroyed.push(name) } }
      const response = app.request(url, { method: 'GET' }, { incoming: { url, headers: {}, socket }, outgoing })
      return Promise.resolve(response).then((r) => ({ response: r, outgoing }))
    }
    return { call, linked, timers, destroyed, dir }
  }
  const busy = async (response: Response) => {
    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({ ok: false, reason: 'busy' })
  }

  it('answers a third request busy while two files are served, reading nothing', async () => {
    const { call, linked } = build()
    const first = await call('one.log')
    const second = await call('two.log')
    expect(first.response.status).toBe(200)
    expect(second.response.status).toBe(200)
    const asked = linked.mock.calls.length
    // a linked file and one the card does not link: nothing is read for either, so both are busy
    await busy((await call('three.log')).response)
    await busy((await call('missing.log')).response)
    expect(linked.mock.calls.length).toBe(asked)
    await first.response.body!.cancel()
    await second.response.body!.cancel()
  })

  it('frees a slot when a response ends', async () => {
    const { call } = build()
    const first = await call('one.log')
    const second = await call('two.log')
    await busy((await call('three.log')).response)
    expect((await first.response.arrayBuffer()).byteLength).toBe(BIG)
    const third = await call('three.log')
    expect(third.response.status).toBe(200)
    await busy((await call('four.log')).response)
    await second.response.body!.cancel()
    await third.response.body!.cancel()
  })

  it('frees a slot when the reader goes away', async () => {
    const { call } = build()
    const first = await call('one.log')
    const second = await call('two.log')
    await busy((await call('three.log')).response)
    await first.response.body!.cancel()
    const third = await call('three.log')
    expect(third.response.status).toBe(200)
    await second.response.body!.cancel()
    await third.response.body!.cancel()
  })

  it('frees a slot when the client disconnects, even if nothing cancels the body', async () => {
    const { call } = build()
    const first = await call('one.log')
    const second = await call('two.log')
    await busy((await call('three.log')).response)
    first.outgoing.emit('close')
    const third = await call('three.log')
    expect(third.response.status).toBe(200)
    await second.response.body!.cancel()
    await third.response.body!.cancel()
  })

  it('cuts off a response still being read after 120 seconds, and frees its slot', async () => {
    const { call, timers, destroyed } = build()
    const first = await call('one.log')
    const second = await call('two.log')
    expect(timers.map((timer) => timer.ms)).toEqual([120_000, 120_000])
    await busy((await call('three.log')).response)
    timers[0]!.fn()
    expect(destroyed).toEqual(['one.log'])
    // the stream is dead: what was queued may be read, then it errors
    await expect(first.response.arrayBuffer()).rejects.toThrow()
    const third = await call('three.log')
    expect(third.response.status).toBe(200)
    await busy((await call('four.log')).response)
    await second.response.body!.cancel()
    await third.response.body!.cancel()
  })

  it('clears the timer when a response ends first', async () => {
    const { call, timers } = build()
    const first = await call('one.log')
    await first.response.arrayBuffer()
    expect(timers).toHaveLength(1)
    expect(timers[0]!.cleared).toBe(true)
  })

  it('counts only a file being served: a refusal takes no slot', async () => {
    const { call } = build()
    for (let index = 0; index < 5; index += 1) expect((await call('missing.log')).response.status).toBe(404)
    const first = await call('one.log')
    const second = await call('two.log')
    expect([first.response.status, second.response.status]).toEqual([200, 200])
    await first.response.body!.cancel()
    await second.response.body!.cancel()
  })
})

// ── through the real gate and listener ─────────────────────────────────────

describe('GET /api/remote/file through the remote entry', () => {
  const laptop = newSecret()
  let dir: string
  let home: string
  let db: Database.Database
  let port: number
  let localPort: number
  let entry: RemoteEntry
  let local: Server
  let itemId: string
  let rowId: string
  let docs: string

  beforeAll(async () => {
    dir = scratchDir('remote-file-entry-')
    home = scratchDir('remote-file-entry-home-')
    docs = join(home, 'docs')
    mkdirSync(docs)
    writeFileSync(join(docs, 'spec.md'), '# The spec\n')
    writeFileSync(join(docs, 'page.html'), '<script>alert(1)</script>')
    writeFileSync(join(docs, 'big.log'), '')
    truncateSync(join(docs, 'big.log'), FILE_MAX + 1)
    writeFileSync(join(docs, 'plan.txt'), 'row file')
    mkdirSync(join(home, '.private'))
    writeFileSync(join(home, '.private', 'notes.md'), 'hidden')
    mkdirSync(join(home, 'Site menu change (7a)'))
    writeFileSync(join(home, 'Site menu change (7a)', '1-before-after.png'), SHOT_BYTES)
    mkdirSync(join(home, 'repo', 'docs'), { recursive: true })
    writeFileSync(join(home, 'repo', 'docs', 'build-log.md'), '# Build log\n')
    writeFileSync(join(home, 'repo', 'docs', 'other.md'), 'not linked')
    symlinkSync(join(home, '.private', 'notes.md'), join(home, 'repo', 'docs', 'secret.md'))
    mkdirSync(join(home, '.worktrees', 'repo', 'docs'), { recursive: true })
    writeFileSync(join(home, '.worktrees', 'repo', 'docs', 'build-log.md'), 'hidden worktree')
    db = openDb(join(dir, 'inbox.db'))
    itemId = insertItem(db, {
      project: 'p', stream: 's', agent: 'a', kind: 'note',
      title: `Read ${join(docs, 'spec.md')}: it says`,
      context: `Also ${join(docs, 'page.html')}, ${join(docs, 'big.log')}, ${join(docs, 'gone.md')}, ${join(home, '.private', 'notes.md')} and ~/docs/spec.md:3`,
    })
    upsertBoard(db, { project: 'p', stream: 's', agent: 'a', title: 'Plan', rows: [{ label: 'one', status: 'tracked', note: `see \`${join(docs, 'plan.txt')}\`` }] })
    rowId = listBoards(db)[0]!.rows[0]!.id
    port = await freePort()
    writeSetting(dir, setting(port, [device(laptop)]))
    const remoteApp = createViewer(db, { agentHome: dir, runtimeRoot: join(dir, 'runtime') })
    remoteApp.get('/*', serveStatic({ root: './public' }))
    entry = startRemoteEntry({ app: remoteApp, dir, viewerPort: 4319, files: { linked: linkedFiles(db), home } })
    const app = createViewer(db, { agentHome: dir, runtimeRoot: join(dir, 'runtime') })
    app.get('/*', serveStatic({ root: './public' }))
    local = startLocalViewer(app, 0)
    await waitUntil(() => entry.status().listening && local.listening, 'both listeners')
    localPort = (local.address() as { port: number }).port
  })
  afterAll(async () => {
    local.close()
    await entry.close()
    db.close()
  })

  // a picture's bytes that read back unchanged as UTF-8, so the raw response can be compared byte for byte
  const SHOT_BYTES = Buffer.from('\u0089PNG\r\n\u001a\n é ü (7a) ✓\n', 'utf8')

  const get = (path: string, kind = 'item', id = itemId, extra: Array<[string, string]> = []) =>
    rawRequest(port, { target: target(kind, id, path), headers: deviceHeaders(laptop, extra) })
  const refusal = async (response: Awaited<ReturnType<typeof get>>) => ({ status: response.status, body: JSON.parse(response.body) as unknown })

  it('is one of the guarded app\'s own routes, never on the allowlist the wrapped app serves', () => {
    expect(GUARDED_ROUTES).toContainEqual({ method: 'GET', path: FILE_PATH })
    expect(GUARDED_ROUTES).not.toContainEqual({ method: 'POST', path: FILE_PATH })
    expect(remoteRouteAllowed('GET', FILE_PATH)).toBe(false)
  })

  it('serves a linked document as a download, never as a page, with the remote marker', async () => {
    const response = await get(join(docs, 'spec.md'))
    expect(response.status).toBe(200)
    expect(response.body).toBe('# The spec\n')
    expect(response.headers['content-type']).toBe('application/octet-stream')
    expect(response.headers['content-disposition']).toBe('attachment; filename="spec.md"')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers['content-length']).toBe('11')
    expect(response.headers['x-agent-inbox-remote-boundary']).toBe('tailnet-v1')
  })

  it('serves a ~/ path the card names under the hub user\'s home, and a row\'s file', async () => {
    const tilde = await get('~/docs/spec.md')
    expect(tilde.status).toBe(200)
    expect(tilde.body).toBe('# The spec\n')
    const row = await get(join(docs, 'plan.txt'), 'row', rowId)
    expect(row.status).toBe(200)
    expect(row.body).toBe('row file')
  })

  it('serves a picture in a folder named with spaces and parentheses, listed alone on its line, byte for byte', async () => {
    const shot = join(home, 'Site menu change (7a)', '1-before-after.png')
    const id = insertItem(db, { project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Menu change', context: `Shots:\n- ${shot}` })
    const response = await get(shot, 'item', id)
    expect(response.status).toBe(200)
    expect(Buffer.from(response.body, 'utf8').equals(SHOT_BYTES)).toBe(true)
    expect(response.headers['content-length']).toBe(String(SHOT_BYTES.length))
    expect(response.headers['content-disposition']).toBe('attachment; filename="1-before-after.png"')
    // the folder the old scanner cut it to is not linked
    expect(await refusal(await get(shot.slice(0, shot.indexOf(' ')), 'item', id))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
  })

  it('serves a repo-relative document by the path it names in the card\'s folder, and refuses the rest as an absolute path would be', async () => {
    const repo = join(home, 'repo')
    const id = insertItem(db, { project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Read docs/build-log.md', context: 'and docs/secret.md', repo_root: repo })
    const joined = repoFilePath(repo, 'docs/build-log.md')
    const served = await get(joined, 'item', id)
    expect(served.status).toBe(200)
    expect(served.body).toBe('# Build log\n')
    expect(served.headers['content-disposition']).toBe('attachment; filename="build-log.md"')
    // a link that leads to a hidden file answers as a missing one
    expect(await refusal(await get(repoFilePath(repo, 'docs/secret.md'), 'item', id))).toEqual({ status: 404, body: { ok: false, reason: 'not_found' } })
    // a file in the same folder the card does not link
    expect(await refusal(await get(repoFilePath(repo, 'docs/other.md'), 'item', id))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
    // the relative path itself is no request
    expect(await refusal(await get('docs/build-log.md', 'item', id))).toEqual({ status: 400, body: { ok: false, reason: 'bad_request' } })
    // a folder under a hidden one (a worktree in a dot-folder) stays on the hub
    const hidden = join(home, '.worktrees', 'repo')
    const inHidden = insertItem(db, { project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Read docs/build-log.md', repo_root: hidden })
    expect(await refusal(await get(repoFilePath(hidden, 'docs/build-log.md'), 'item', inHidden))).toEqual({ status: 415, body: { ok: false, reason: 'not_a_document' } })
  })

  // Apps' settings under a home's Library stay on the hub, by the card's path before any file system call and
  // on the real path after links are resolved; the cloud folders a sync app keeps there are documents.
  it('keeps apps\' settings under a home\'s Library on the hub, and serves the cloud folders there', async () => {
    const support = join(home, 'Library', 'Application Support', 'SomeApp')
    mkdirSync(support, { recursive: true })
    writeFileSync(join(support, 'config.json'), '{"token":"t"}')
    mkdirSync(join(support, 'docs'))
    writeFileSync(join(support, 'docs', 'notes.md'), 'app notes')
    symlinkSync(join(support, 'config.json'), join(docs, 'settings.json'))
    const drive = join(home, 'Library', 'CloudStorage', 'Drive', 'My Drive')
    mkdirSync(drive, { recursive: true })
    writeFileSync(join(drive, 'Garden plan.pdf'), 'garden')
    const icloud = join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Notes')
    mkdirSync(icloud, { recursive: true })
    writeFileSync(join(icloud, 'plan.md'), 'plan')
    const containers = '/Users/owner/Library/Containers/com.example/Data/settings.json'
    const id = insertItem(db, {
      project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Where things live',
      context: [
        '- ~/Library/Application Support/SomeApp/config.json', `- ${containers}`, `- ${join(docs, 'settings.json')}`,
        '- ~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', '- ~/Library/Mobile Documents/com~apple~CloudDocs/Notes/plan.md',
      ].join('\n'),
    })
    const notDocument = { status: 415, body: { ok: false, reason: 'not_a_document' } }
    expect(await refusal(await get('~/Library/Application Support/SomeApp/config.json', 'item', id))).toEqual(notDocument)
    expect(await refusal(await get(containers, 'item', id))).toEqual(notDocument)
    // a repo-relative link whose recorded folder is in there
    const appRoot = '/Users/owner/Library/Application Support/SomeApp'
    const appRooted = insertItem(db, { project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Read docs/notes.md', repo_root: appRoot })
    expect(await refusal(await get(repoFilePath(appRoot, 'docs/notes.md'), 'item', appRooted))).toEqual(notDocument)
    // a link in an ordinary folder that leads in there answers as the other refused real paths do, and so does
    // a recorded folder in the real home's Library named by its absolute path
    const notFound = { status: 404, body: { ok: false, reason: 'not_found' } }
    expect(await refusal(await get(join(docs, 'settings.json'), 'item', id))).toEqual(notFound)
    const realRooted = insertItem(db, { project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Read docs/notes.md', repo_root: support })
    expect(await refusal(await get(repoFilePath(support, 'docs/notes.md'), 'item', realRooted))).toEqual(notFound)
    const garden = await get('~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', 'item', id)
    expect(garden.status).toBe(200)
    expect(garden.body).toBe('garden')
    const plan = await get('~/Library/Mobile Documents/com~apple~CloudDocs/Notes/plan.md', 'item', id)
    expect(plan.status).toBe(200)
    expect(plan.body).toBe('plan')
  })

  it('answers each refusal with one word and nothing else', async () => {
    expect(await refusal(await get(join(docs, 'page.html')))).toEqual({ status: 415, body: { ok: false, reason: 'not_a_document' } })
    expect(await refusal(await get(join(docs, 'big.log')))).toEqual({ status: 413, body: { ok: false, reason: 'too_large' } })
    expect(await refusal(await get(join(docs, 'gone.md')))).toEqual({ status: 404, body: { ok: false, reason: 'not_found' } })
    // a hidden folder stays on the hub, linked or not
    expect(await refusal(await get(join(home, '.private', 'notes.md')))).toEqual({ status: 415, body: { ok: false, reason: 'not_a_document' } })
    // a file that exists but this card does not link, and an entity that does not exist, read the same
    expect(await refusal(await get(join(docs, 'plan.txt')))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
    expect(await refusal(await get(join(docs, 'spec.md'), 'item', 'no-such-item'))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
    expect(await refusal(await get(join(docs, 'spec.md'), 'row', rowId))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
    expect(await refusal(await get('/etc/hosts.txt'))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
    const bad = await rawRequest(port, { target: `${FILE_PATH}?kind=item&id=${itemId}`, headers: deviceHeaders(laptop) })
    expect(await refusal(bad)).toEqual({ status: 400, body: { ok: false, reason: 'bad_request' } })
  })

  // The request must be one of the card's links, as a whole: not a longer path that starts with one.
  it('matches the requested path exactly, never by prefix', async () => {
    writeFileSync(join(docs, 'spec.md.txt'), 'a longer name that starts with a linked path')
    const prefixed = join(docs, 'spec.md.txt')
    expect(await refusal(await get(prefixed))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
    // and the same file once a card links it
    const own = insertItem(db, { project: 'p', stream: 's', agent: 'a', kind: 'note', title: `Read ${prefixed}` })
    expect((await get(prefixed, 'item', own)).status).toBe(200)
    expect(await refusal(await get(join(docs, 'spec.md'), 'item', own))).toEqual({ status: 404, body: { ok: false, reason: 'not_linked' } })
  })

  // The rule is applied to the path the card names, not only to where it resolves: a hidden or
  // unlisted name that is a link to a visible listed file is refused.
  it('applies the rule to the card\'s own path: a hidden or unlisted name that links to a visible file is refused', async () => {
    symlinkSync(join(docs, 'spec.md'), join(home, '.notes.md'))
    symlinkSync(join(docs, 'spec.md'), join(docs, 'view.html'))
    const id = insertItem(db, {
      project: 'p', stream: 's', agent: 'a', kind: 'note', title: 'Read ~/.notes.md',
      context: `and ${join(docs, 'view.html')}, and ${join(docs, 'spec.md')}`,
    })
    expect(await refusal(await get('~/.notes.md', 'item', id))).toEqual({ status: 415, body: { ok: false, reason: 'not_a_document' } })
    expect(await refusal(await get(join(docs, 'view.html'), 'item', id))).toEqual({ status: 415, body: { ok: false, reason: 'not_a_document' } })
    expect((await get(join(docs, 'spec.md'), 'item', id)).status).toBe(200)
  })

  it('refuses a HEAD before it opens anything', async () => {
    const response = await rawRequest(port, { method: 'HEAD', target: target('item', itemId, join(docs, 'spec.md')), headers: deviceHeaders(laptop) })
    expect(response.status).toBe(400)
  })

  it('refuses at the gate without a paired device\'s secret, and a percent-encoded target', async () => {
    const before = entry.status().refused
    const none = await rawRequest(port, { target: target('item', itemId, join(docs, 'spec.md')), headers: [['Host', HOST], ['Tailscale-User-Login', LOGIN]] })
    expect(none.status).toBe(403)
    expect(none.body).toBe('Forbidden')
    const encoded = await rawRequest(port, { target: `${FILE_PATH}?kind=item&id=${itemId}&path=%2F`, headers: deviceHeaders(laptop) })
    expect(encoded.status).toBe(403)
    const post = await rawRequest(port, { method: 'POST', target: target('item', itemId, join(docs, 'spec.md')), headers: deviceHeaders(laptop, [['Origin', `https://${HOST}`]]), body: '' })
    expect(post.status).toBe(403)
    const after = entry.status().refused
    expect(after.device).toBe(before.device + 1)
    expect(after.path).toBe(before.path + 1)
    expect(after.route).toBe(before.route + 1)
  })

  it('does not exist on the loopback app', async () => {
    const response = await rawRequest(localPort, { target: target('item', itemId, join(docs, 'spec.md')), headers: [['Host', `127.0.0.1:${localPort}`]] })
    expect(response.status).toBe(404)
    expect(response.body).not.toContain('The spec')
  })
})
