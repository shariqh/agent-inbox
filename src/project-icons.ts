// A project's picture, found in its own folder. VIEWER PROCESS ONLY: nothing in the stdio MCP server's
// import graph may reach this module (test/prstate.test.ts).
//
// The search reads only folders already recorded as a project's git top folder (projectRoots: `repo_root`
// on items and plans, launch worktrees left out): the root whose folder name is the project's, then the
// newest, at most three, first find wins. A root under a place macOS asks before opening, or whose files
// may be cloud placeholders (SKIPPED), is skipped before any file system call and again after realpath.
// In each root it tries FIXED_PATHS in order, then one bounded walk for an Xcode app icon. Every file is
// opened through openRegularFile (no link anywhere in its path, a regular file by its descriptor, at most
// ICON_MAX), and kept only if checkPicture names its type. The search runs in the background, one project
// and one file at a time, never on a request: at start, when a root is first seen, and on Find again.
import { lstat, opendir } from 'node:fs/promises'
import { closeSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type Database from 'better-sqlite3'
import { openRegularFile } from './remote-file.js'
import {
  closedProjects, findProjectIconAgain, getProjectIcon, projectIconStates, projectRoots, readSnapshotState, recordIconSearch,
} from './store.js'
import type { FoundIcon, IconSearchResult, SnapshotReadState } from './store.js'

export const ICON_MAX = 64 * 1024
const MAX_ROOTS = 3
const WALK_DEPTH = 2
const WALK_ENTRIES = 200
// Next.js app icons (app/ and src/app/), SvelteKit's static/ and its current template's src/lib/assets/
export const FIXED_PATHS: readonly string[] = [
  'icon.svg', 'icon.png', 'logo.svg', 'logo.png',
  'assets/icon.svg', 'assets/icon.png', 'assets/logo.svg', 'assets/logo.png', 'assets/icon-1024.png',
  'public/favicon.svg', 'public/icon.svg', 'public/apple-touch-icon.png', 'public/icon-512.png', 'public/icon-192.png',
  'public/logo.svg', 'public/logo.png', 'public/favicon.png', 'public/favicon.ico',
  'app/icon.svg', 'app/icon.png', 'app/favicon.ico', 'src/app/icon.png', 'src/app/favicon.ico',
  'static/favicon.svg', 'static/favicon.png', 'src/lib/assets/favicon.svg',
  'build/icon.png', 'resources/icon.png', 'docs/logo.svg', 'docs/logo.png', 'favicon.ico',
]
// Files and Folders privacy asks before an app opens Desktop, Documents or Downloads; iCloud Drive and the
// cloud folders hold placeholders a read would download; /Volumes holds network and removable volumes.
const SKIPPED = ['Documents', 'Desktop', 'Downloads', 'Library/Mobile Documents', 'Library/CloudStorage']

const under = (path: string, place: string): boolean => path === place || path.startsWith(`${place}/`)
const skippedPlace = (path: string, home: string): boolean =>
  under(path, '/Volumes') || SKIPPED.some((place) => under(path, join(home, place)))

/** The type of a picture the search keeps, or null: PNG of at least 32 px, JPEG, ICO, or a plain UTF-8 SVG. */
export function checkPicture(bytes: Buffer): string | null {
  if (bytes.length > ICON_MAX) return null
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return bytes.length >= 24 && bytes.toString('latin1', 12, 16) === 'IHDR' && bytes.readUInt32BE(16) >= 32 ? 'image/png' : null
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && bytes.readUInt32BE(0) === 0x00000100) return 'image/x-icon'
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  if (/<!(DOCTYPE|ENTITY)/i.test(text)) return null
  // the first element, past a BOM, an XML declaration and comments
  const start = text.replace(/^\uFEFF/, '').replace(/^\s*(<\?xml[^>]*\?>)?(\s*<!--[\s\S]*?-->)*\s*/, '')
  return /^<svg[\s>/]/.test(start) ? 'image/svg+xml' : null
}

export type Opener = typeof openRegularFile
type Read = { bytes: Buffer; mime: string; size: number; mtime: string } | 'too_large' | null

// One file: opened by the hardened opener, at most ICON_MAX + 1 bytes read from its descriptor, then checked.
function readPicture(path: string, open: Opener): Read {
  const opened = open(path, ICON_MAX)
  if (!opened.ok) return opened.reason === 'too_large' ? 'too_large' : null
  try {
    const buffer = Buffer.alloc(ICON_MAX + 1)
    let length = 0
    for (let n = 1; n > 0 && length < buffer.length; length += n) n = readSync(opened.fd, buffer, length, buffer.length - length, length)
    if (length > ICON_MAX) return 'too_large'
    const bytes = Buffer.from(buffer.subarray(0, length))
    const mime = checkPicture(bytes)
    return mime ? { bytes, mime, size: length, mtime: new Date(opened.mtimeMs).toISOString() } : null
  } catch {
    return null
  } finally {
    closeSync(opened.fd)
  }
}

const step = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

// The walk: an Assets.xcassets at most WALK_DEPTH folders below the root, read with opendir, at most
// WALK_ENTRIES entries in all; hidden folders, node_modules and anything not a plain folder are skipped.
// Inside its AppIcon.appiconset, itself a plain folder and not a link, the largest PNG within the cap.
// Paths are relative to the root.
async function walkAppIcon(real: string, open: Opener): Promise<{ file: string; read: Read }> {
  let entries = 0
  let large = false
  const read = async function* (rel: string) {
    const dir = await opendir(join(real, rel)).catch(() => null)
    if (!dir) return
    for await (const entry of dir) {
      if (++entries > WALK_ENTRIES) return
      yield entry
    }
  }
  const queue: Array<[string, number]> = [['', 0]]
  for (let at = 0; at < queue.length; at++) {
    const [rel, depth] = queue[at]!
    for await (const entry of read(rel)) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.name !== 'Assets.xcassets') {
        if (depth < WALK_DEPTH) queue.push([path, depth + 1])
        continue
      }
      let best: { file: string; read: Read } | null = null
      const set = `${path}/AppIcon.appiconset`
      // opendir follows a link, so the set is opened only if it is a plain folder itself
      if (!(await lstat(join(real, set)).catch(() => null))?.isDirectory()) continue
      for await (const icon of read(set)) {
        if (!icon.isFile() || !icon.name.toLowerCase().endsWith('.png')) continue
        await step()
        const got = readPicture(join(real, set, icon.name), open)
        if (got === 'too_large') large = true
        else if (got && got.mime === 'image/png' && (!best || got.size > (best.read as { size: number }).size)) best = { file: `${set}/${icon.name}`, read: got }
      }
      if (best) return best
    }
  }
  return { file: '', read: large ? 'too_large' : null }
}

/** The first picture in `roots`, in order, or why there is none. */
export async function findPicture(roots: readonly string[], opts: { home: string; open?: Opener }): Promise<(FoundIcon & { result: 'found' }) | { result: IconSearchResult }> {
  const open = opts.open ?? openRegularFile
  let realHome = opts.home
  try {
    realHome = realpathSync.native(opts.home)
  } catch {
    // a home that cannot be resolved counts only as written
  }
  if (!roots.length) return { result: 'no_folder' }
  let searched = false
  let large = false
  for (const root of roots) {
    if (skippedPlace(root, opts.home)) continue
    let real: string
    try {
      real = realpathSync.native(root)
    } catch {
      continue
    }
    if (skippedPlace(real, realHome)) continue
    searched = true
    for (const file of FIXED_PATHS) {
      await step()
      const got = readPicture(join(real, file), open)
      if (got === 'too_large') large = true
      else if (got) return { result: 'found', root, file, ...got }
    }
    const walked = await walkAppIcon(real, open)
    if (walked.read === 'too_large') large = true
    else if (walked.read) return { result: 'found', root, file: walked.file, ...walked.read }
  }
  return { result: large ? 'too_large' : searched ? 'none' : 'skipped' }
}

export type IconSearch = ReturnType<typeof createIconSearch>

/**
 * The background search over this database, one project at a time: `queue` one project (a picked picture or
 * letters by choice is left alone); `start` every open project, once; `check`, from the icons read, queues an
 * open project whose root was first seen after its last search began, reading roots only once an item or plan
 * moved; `findAgain` ends letters by choice and queues; `idle` resolves once the queue is empty. `roots` is for
 * tests.
 */
export function createIconSearch(db: Database.Database, opts: { home?: string; open?: Opener; roots?: typeof projectRoots } = {}) {
  const home = opts.home ?? homedir()
  const roots = opts.roots ?? projectRoots
  const pending = new Set<string>()
  let running: Promise<void> | null = null
  let seen: SnapshotReadState['domains'] | null = null

  const rootsOf = (project: string, all: ReturnType<typeof projectRoots>): string[] => {
    const mine = all.filter((row) => row.project === project).map((row) => row.root)
    const named = mine.filter((root) => basename(root) === project)
    return [...new Set([...named, ...mine])].slice(0, MAX_ROOTS)
  }
  const run = async (): Promise<void> => {
    for (const project of pending) {
      pending.delete(project)
      const row = getProjectIcon(db, project)
      if (row?.picked || row?.letters) continue
      const began = new Date().toISOString()
      const found = await findPicture(rootsOf(project, roots(db)), { home, ...(opts.open ? { open: opts.open } : {}) })
      const now = getProjectIcon(db, project)
      if (now?.picked || now?.letters) continue
      recordIconSearch(db, project, 'root' in found ? found : null, found.result, began)
    }
    running = null
  }
  const queue = (project: string): void => {
    pending.add(project)
    running ??= step().then(run).catch(() => {
      running = null
    })
  }
  return {
    queue,
    start() {
      const closed = new Set(closedProjects(db))
      for (const { project } of roots(db)) if (!closed.has(project)) queue(project)
    },
    check() {
      const { domains } = readSnapshotState(db)
      if (seen && seen.items === domains.items && seen.boards === domains.boards) return
      seen = domains
      const states = projectIconStates(db)
      const closed = new Set(closedProjects(db))
      for (const { project, first_at } of roots(db)) {
        const state = states.get(project)
        if (!closed.has(project) && !state?.picked && !state?.letters && (!state?.searched_at || first_at > state.searched_at)) queue(project)
      }
    },
    findAgain(project: string) {
      findProjectIconAgain(db, project)
      queue(project)
    },
    async idle() {
      while (running) await running
    },
  }
}
