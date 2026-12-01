// The shared location's upload rule (spec §3): which of a card's files may be copied with no click.
// The folder test is a pure function of real paths, so most cases run on made-up paths; the
// sharedCardFiles cases run on real files in a scratch home, with the temp roots replaced by a scratch
// folder so the home is outside them. Nothing here reads this checkout's own files.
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
    // a home that is not an absolute path counts for nothing
    expect(insideSharedFolders('Users/owner/Downloads/a.md', { realHome: 'Users/owner', repoRoot: null })).toBe(false)
  })
})

describe('sharedCardFiles', () => {
  // A scratch home that is NOT under a temp root: the scratch folder is itself under $TMPDIR, so the
  // rule's temp roots are replaced by one scratch folder of their own, and everything else must pass
  // or fail for the rule's own reasons.
  function places() {
    const top = realpathSync.native(scratchDir('shared-rule-'))
    const home = join(top, 'home')
    const temp = join(top, 'tmp')
    mkdirSync(home)
    mkdirSync(temp)
    return { top, home, temp, roots: [`${temp}/`] }
  }

  it('copies at most 20 per card', () => {
    expect(SHARED_PER_CARD).toBe(20)
  })

  it('passes the five kinds of folder, by the path as written and its real path', () => {
    const { home, temp, roots } = places()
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
    expect(sharedCardFiles(...card(named, repo), home, roots)).toEqual(named.map((path) => ({
      path,
      real_path: path.startsWith('~/') ? join(home, path.slice(2)) : path,
    })))
  })

  it('drops another checkout, the home’s top level, and a project folder of the home itself or of /', () => {
    const { home, roots } = places()
    const named = [file(join(home, 'notes.md')), file(join(home, 'dev', 'other', 'plan.md')), '~/notes.md']
    expect(sharedCardFiles(...card(named), home, roots)).toEqual([])
    expect(sharedCardFiles(...card(named, join(home, 'dev', 'app')), home, roots)).toEqual([])
    expect(sharedCardFiles(...card(named, home), home, roots)).toEqual([])
    expect(sharedCardFiles(...card(named, '/'), home, roots)).toEqual([])
    expect(sharedCardFiles(...card(named, join(home, 'dev', 'other')), home, roots).map((f) => f.path)).toEqual([join(home, 'dev', 'other', 'plan.md')])
  })

  it('compares the project folder by its real path', () => {
    const { top, home, roots } = places()
    const plan = file(join(home, 'dev', 'app', 'plan.md'))
    symlinkSync(join(home, 'dev', 'app'), join(top, 'app-link'))
    expect(sharedCardFiles(...card([plan], join(top, 'app-link')), home, roots)).toEqual([{ path: plan, real_path: plan }])
  })

  it('copies a picture whose path has spaces when it ends its line after a short label, and nothing for a longer line', () => {
    const { home, roots } = places()
    const shot = file(join(home, 'Downloads', 'Shop colours (comparison)', 'colour-options.png'))
    expect(sharedCardFiles(...card([`The picture: ${shot}`]), home, roots)).toEqual([{ path: shot, real_path: shot }])
    // as before: the path is cut at its first space, which names no file
    expect(sharedCardFiles(...card([`The picture: ${shot} is ready`]), home, roots)).toEqual([])
  })

  it('drops hidden, unlisted, missing and Library files, links that leave the folders, and the 21st path', () => {
    const { home, roots } = places()
    const down = join(home, 'Downloads')
    file(join(down, '.secret.md'))
    file(join(down, 'run.sh'))
    file(join(down, '.hidden', 'inner.md'))
    symlinkSync(join(down, '.hidden', 'inner.md'), join(down, 'via-hidden.md'))
    symlinkSync(join(down, 'run.sh'), join(down, 'script.md'))
    // named by a hidden or unlisted name, though the file they lead to would pass
    symlinkSync(file(join(down, 'good.md')), join(down, '.alias.md'))
    symlinkSync(join(down, 'good.md'), join(down, 'alias.sh'))
    // a real document outside every shared folder
    symlinkSync(file(join(home, 'elsewhere', 'readme.md')), join(down, 'readme.md'))
    const library = join(home, 'Library', 'Prefs')
    file(join(library, 'settings.json'))
    const dropped = [
      join(down, '.secret.md'), join(down, 'run.sh'), join(down, 'via-hidden.md'), join(down, 'script.md'),
      join(down, 'readme.md'), join(down, 'gone.md'), join(library, 'settings.json'), join(down, '.alias.md'), join(down, 'alias.sh'),
    ]
    expect(sharedCardFiles(...card(dropped, library), home, roots)).toEqual([])
    const many = Array.from({ length: 21 }, (_, n) => file(join(down, `f${n}.md`)))
    const kept = sharedCardFiles(...card([...dropped, ...many]), home, roots)
    expect(kept.map((f) => f.path)).toEqual(many.slice(0, 20))
  })
})
