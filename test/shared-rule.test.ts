// The shared location's upload rule (spec §3): which of a card's files may be copied with no click.
// The folder test is a pure function of real paths, so most cases run on made-up paths; the
// sharedCardFiles cases run on real files in a scratch home, which is itself under a temp root.
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SHARED_PER_CARD, SHARED_TEMP_ROOTS, insideSharedFolders, sharedCardFiles } from '../src/shared-rule.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(() => removeScratchDirs())

const HOME = '/Users/owner'
const inside = (real: string, repoRoot: string | null = null): boolean => insideSharedFolders(real, { realHome: HOME, repoRoot })

// a card naming each path on its own line; the item is its own identity, as an item's card is
const card = (paths: string[], repoRoot: string | null = null) => {
  const item = { id: 'item-1', title: 'Files', detail: paths.join('\n'), repo_root: repoRoot }
  return [item, item] as unknown as [Parameters<typeof sharedCardFiles>[0], Parameters<typeof sharedCardFiles>[1]]
}

function file(path: string, text = 'x'): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

describe('insideSharedFolders', () => {
  it('takes the project folder, the temp roots, and Downloads, Desktop and Documents', () => {
    expect(SHARED_TEMP_ROOTS).toEqual(['/tmp/', '/private/tmp/', '/var/folders/', '/private/var/folders/'])
    expect(inside('/Users/owner/dev/app/docs/plan.md', '/Users/owner/dev/app')).toBe(true)
    expect(inside('/private/tmp/report.md')).toBe(true)
    expect(inside('/private/var/folders/ab/T/shot.png')).toBe(true)
    expect(inside('/Users/owner/Downloads/a.pdf')).toBe(true)
    expect(inside('/Users/owner/Desktop/b.png')).toBe(true)
    expect(inside('/Users/owner/Documents/sub/c.md')).toBe(true)
  })

  it('leaves out another checkout, the home’s top level, Library and look-alike folders', () => {
    expect(inside('/Users/owner/dev/other/plan.md', '/Users/owner/dev/app')).toBe(false)
    expect(inside('/Users/owner/dev/app-old/plan.md', '/Users/owner/dev/app')).toBe(false)
    expect(inside('/Users/owner/notes.md')).toBe(false)
    expect(inside('/Users/owner/Library/Application Support/x.json')).toBe(false)
    expect(inside('/Users/owner/DownloadsOld/a.md')).toBe(false)
    expect(inside('/Users/owner/Downloads')).toBe(false)
    expect(inside('/Users/other/Downloads/a.md')).toBe(false)
  })

  it('counts a project folder only strictly inside the real home or a temp root', () => {
    expect(inside('/Users/owner/notes.md', '/Users/owner')).toBe(false)
    expect(inside('/Users/owner/notes.md', '/')).toBe(false)
    expect(inside('/etc/hosts.txt', '/')).toBe(false)
    expect(inside('/opt/app/plan.md', '/opt/app')).toBe(false)
    expect(inside('/private/tmp/work/plan.md', '/private/tmp/work')).toBe(true)
    expect(insideSharedFolders('/Downloads/a.md', { realHome: '/', repoRoot: null })).toBe(false)
  })
})

describe('sharedCardFiles', () => {
  it('passes the five kinds of folder, by the path as written and its real path', () => {
    const home = scratchDir('shared-home-')
    const temp = scratchDir('shared-temp-')
    const repo = join(home, 'dev', 'app')
    const paths = [
      file(join(home, 'Downloads', 'a.pdf')),
      file(join(home, 'Desktop', 'b.png')),
      file(join(home, 'Documents', 'c.md')),
      file(join(repo, 'docs', 'd.txt')),
      file(join(temp, 'e.json')),
    ]
    file(join(home, 'Downloads', 'tilde.md'))
    const named = [...paths, '~/Downloads/tilde.md']
    expect(sharedCardFiles(...card(named, repo), home)).toEqual(named.map((path) => ({
      path,
      real_path: realpathSync.native(path.startsWith('~/') ? join(home, path.slice(2)) : path),
    })))
  })

  it('drops hidden, unlisted, missing and Library files, links that leave the folders, and the 21st path', () => {
    const home = scratchDir('shared-home-')
    const down = join(home, 'Downloads')
    file(join(down, '.secret.md'))
    file(join(down, 'run.sh'))
    file(join(down, '.hidden', 'inner.md'))
    symlinkSync(join(down, '.hidden', 'inner.md'), join(down, 'via-hidden.md'))
    symlinkSync(join(down, 'run.sh'), join(down, 'script.md'))
    // named by a hidden or unlisted name, though the file they lead to would pass
    symlinkSync(file(join(down, 'good.md')), join(down, '.alias.md'))
    symlinkSync(join(down, 'good.md'), join(down, 'alias.sh'))
    // a real file outside every shared folder: this checkout's README
    symlinkSync(new URL('../README.md', import.meta.url).pathname, join(down, 'readme.md'))
    const library = join(home, 'Library', 'Prefs')
    file(join(library, 'settings.json'))
    const dropped = [
      join(down, '.secret.md'), join(down, 'run.sh'), join(down, 'via-hidden.md'), join(down, 'script.md'),
      join(down, 'readme.md'), join(down, 'gone.md'), join(library, 'settings.json'), join(down, '.alias.md'), join(down, 'alias.sh'),
    ]
    expect(sharedCardFiles(...card(dropped, library), home)).toEqual([])
    const many = Array.from({ length: SHARED_PER_CARD + 1 }, (_, n) => file(join(down, `f${n}.md`)))
    const kept = sharedCardFiles(...card([...dropped, ...many]), home)
    expect(kept.map((f) => f.path)).toEqual(many.slice(0, SHARED_PER_CARD))
  })

  it('drops the top level and other folders of a home outside the temp roots, whatever the project folder', () => {
    // this checkout stands in for a home that is not under a temp root; nothing is written there
    const home = realpathSync.native(new URL('..', import.meta.url).pathname)
    if (SHARED_TEMP_ROOTS.some((root) => `${home}/`.startsWith(root))) return
    const named = ['~/README.md', '~/docs/architecture/links.md', `${home}/README.md`]
    expect(sharedCardFiles(...card(named), home)).toEqual([])
    expect(sharedCardFiles(...card(named, home), home)).toEqual([])
    expect(sharedCardFiles(...card(named, '/'), home)).toEqual([])
    expect(sharedCardFiles(...card(named, join(home, 'src')), home)).toEqual([])
    expect(sharedCardFiles(...card(named, join(home, 'docs')), home).map((f) => f.path)).toEqual(['~/docs/architecture/links.md'])
  })
})
