// The shared location's upload rule: which of a card's files are copied with no click.
// VIEWER PROCESS ONLY: nothing in the stdio MCP server's import graph may reach this module
// (test/prstate.test.ts).
//
// Stricter than the click-to-open rule of src/remote-file.ts, which it reuses: a path the card draws
// as a file link (cardFilePaths) and that the file route could serve by its form (servablePath),
// whose real path has no hidden segment, is not in a home's Library, ends in a listed extension and
// is inside one of the shared folders below. At most SHARED_PER_CARD per card, in card order. At copy
// time openLinkedFile checks the file again. Architecture notes: docs/architecture/remote-inbox.md.
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { appDataPath, cardFilePaths, documentName, hiddenPath, servablePath } from './remote-file.js'

/** The most files one card has copied: the first that pass, in card order. */
export const SHARED_PER_CARD = 20
/** Folders whose every file may be copied, wherever the home is. */
export const SHARED_TEMP_ROOTS: readonly string[] = Object.freeze(['/tmp/', '/private/tmp/', '/var/folders/', '/private/var/folders/'])
// the home's folders whose files may be copied
const HOME_FOLDERS: readonly string[] = Object.freeze(['Downloads/', 'Desktop/', 'Documents/'])

const folder = (path: string): string => (path.endsWith('/') ? path : `${path}/`)
const strictlyUnder = (path: string, root: string): boolean => path.startsWith(root) && path.length > root.length

/**
 * Whether a real path is inside a shared folder: a temp root; the real home's Downloads, Desktop or
 * Documents; or the card's project folder (its real path), which counts only when strictly inside
 * the real home or a temp root, so a project folder of the home itself or of `/` adds nothing.
 */
export function insideSharedFolders(real: string, where: { realHome: string; repoRoot: string | null; tempRoots?: readonly string[] }): boolean {
  const temps = where.tempRoots ?? SHARED_TEMP_ROOTS
  if (temps.some((root) => real.startsWith(root))) return true
  const home = where.realHome.startsWith('/') && where.realHome !== '/' ? folder(where.realHome) : null
  if (home !== null && HOME_FOLDERS.some((name) => real.startsWith(home + name))) return true
  const repo = where.repoRoot
  if (repo === null || !repo.startsWith('/')) return false
  const roots = home === null ? temps : [home, ...temps]
  return roots.some((root) => strictlyUnder(folder(repo), root)) && real.startsWith(folder(repo))
}

const realOrNull = (path: string): string | null => {
  try {
    return realpathSync.native(path)
  } catch {
    return null
  }
}

/**
 * The card's files the shared location may copy, each as the card names it and by its real path.
 * `tempRoots` is for tests, which run in scratch folders that are themselves under a temp root.
 */
export function sharedCardFiles(
  entity: Parameters<typeof cardFilePaths>[0],
  identity: Parameters<typeof cardFilePaths>[1],
  home: string,
  tempRoots: readonly string[] = SHARED_TEMP_ROOTS,
): Array<{ path: string; real_path: string }> {
  const realHome = realOrNull(home) ?? home
  const root = (identity as { repo_root?: unknown } | null)?.repo_root
  const repoRoot = typeof root === 'string' && root !== '' ? realOrNull(root) : null
  const files: Array<{ path: string; real_path: string }> = []
  for (const path of cardFilePaths(entity, identity)) {
    if (files.length === SHARED_PER_CARD) break
    if (!servablePath(path)) continue
    const real = realOrNull(path.startsWith('~/') ? join(home, path.slice(2)) : path)
    if (real === null || hiddenPath(real) || appDataPath(real, realHome) || !documentName(real.slice(real.lastIndexOf('/') + 1))) continue
    if (insideSharedFolders(real, { realHome, repoRoot, tempRoots })) files.push({ path, real_path: real })
  }
  return files
}
