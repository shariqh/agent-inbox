// A project's picture, found in its recorded git folder and stored on this Mac (src/project-icons.ts, the
// project_icons table in src/store.ts, and the routes in src/viewer.ts). Every folder, home and database is
// a scratch one: nothing here reads the person's own folders or ~/.agent-inbox.
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { openDb, insertItem, closeProject, closedProjects, getProjectIcon, projectIconRevisions, projectRoots, pickProjectIcon, useProjectLetters } from '../src/store.js'
import { FIXED_PATHS, checkPicture, createIconSearch, findPicture } from '../src/project-icons.js'
import { openRegularFile } from '../src/remote-file.js'
import { createViewer } from '../src/viewer.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(() => removeScratchDirs())

/** A PNG of `width` x `height` with `pad` extra bytes: only its signature and IHDR are read. */
function png(width: number, height = width, pad = 0): Buffer {
  const head = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'latin1')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return Buffer.concat([head, Buffer.alloc(pad)])
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>'

function folder(files: Record<string, string | Buffer>): string {
  const root = realpathSync(scratchDir('icons-root-'))
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), body)
  }
  return root
}
const home = () => realpathSync(scratchDir('icons-home-'))

describe('what counts as a picture', () => {
  it('keeps PNG of at least 32 px, JPEG, ICO and a plain SVG, and refuses the rest', () => {
    expect(checkPicture(png(32))).toBe('image/png')
    expect(checkPicture(png(31))).toBeNull()
    expect(checkPicture(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg')
    expect(checkPicture(Buffer.from([0, 0, 1, 0, 1, 0]))).toBe('image/x-icon')
    expect(checkPicture(Buffer.from(SVG))).toBe('image/svg+xml')
    expect(checkPicture(Buffer.from(`<?xml version="1.0"?>\n<!-- a mark -->\n${SVG}`))).toBe('image/svg+xml')
    expect(checkPicture(Buffer.from(`<!DOCTYPE svg [<!ENTITY a "b">]>${SVG}`))).toBeNull()
    expect(checkPicture(Buffer.from(`${SVG}<!ENTITY a "b">`))).toBeNull()
    expect(checkPicture(Buffer.from('<html><svg/></html>'))).toBeNull()
    expect(checkPicture(Buffer.from('GIF89a'))).toBeNull()
    expect(checkPicture(Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff, 0xfe]))).toBeNull()
  })

  it('looks at the fixed paths in order, first find wins', async () => {
    const root = folder({ 'public/favicon.svg': SVG, 'assets/icon.svg': SVG, 'public/icon-512.png': png(512), 'public/apple-touch-icon.png': png(180) })
    expect(await findPicture([root], { home: home() })).toMatchObject({ result: 'found', file: 'assets/icon.svg', root, mime: 'image/svg+xml' })
    const site = folder({ 'public/icon-512.png': png(512), 'public/apple-touch-icon.png': png(180) })
    expect(await findPicture([site], { home: home() })).toMatchObject({ file: 'public/apple-touch-icon.png' })
    expect(FIXED_PATHS.indexOf('assets/icon.svg')).toBeLessThan(FIXED_PATHS.indexOf('public/favicon.svg'))
  })

  it('skips a file over 64 KiB, a wrong magic, a small PNG, an entity SVG, a pipe and a link', async () => {
    const root = folder({
      'icon.svg': `<!DOCTYPE svg [<!ENTITY a "b">]>${SVG}`,
      'logo.svg': 'not a picture',
      'logo.png': png(16),
      'assets/icon.png': png(64, 64, 70 * 1024),
      'public/favicon.svg': SVG,
    })
    execFileSync('mkfifo', [join(root, 'icon.png')])
    symlinkSync(join(root, 'public/favicon.svg'), join(root, 'assets/icon.svg'))
    expect(await findPicture([root], { home: home() })).toMatchObject({ result: 'found', file: 'public/favicon.svg' })
    const linked = folder({})
    const real = folder({ 'icon.svg': SVG })
    symlinkSync(real, join(linked, 'public'))
    writeFileSync(join(real, 'favicon.svg'), SVG)
    expect(await findPicture([linked], { home: home() }), 'a link in a folder of the path').toMatchObject({ result: 'none' })
    // the open without macOS's O_NOFOLLOW_ANY, as on Linux, refuses it too
    const plain: typeof openRegularFile = (path, limit) => openRegularFile(path, limit, { anyLink: false })
    expect(await findPicture([linked], { home: home(), open: plain }), 'a link in a folder, without O_NOFOLLOW_ANY').toMatchObject({ result: 'none' })
    expect(await findPicture([root], { home: home(), open: plain }), 'the rest, without O_NOFOLLOW_ANY').toMatchObject({ result: 'found', file: 'public/favicon.svg' })
    expect(await findPicture([folder({ 'icon.png': png(64, 64, 70 * 1024) })], { home: home() })).toMatchObject({ result: 'too_large' })
  })

  it('refuses a file over the limit by its opened descriptor\'s size, and a missing one', () => {
    const root = folder({ 'big.png': png(64, 64, 200 * 1024) })
    const opened = openRegularFile(join(root, 'big.png'), 1024)
    expect(opened).toMatchObject({ ok: false, reason: 'too_large' })
    expect(openRegularFile(join(root, 'nothing.png'), 1024)).toMatchObject({ ok: false, reason: 'not_found' })
  })

  it('walks to an app icon one and two folders down, not three, and skips hidden folders and node_modules', async () => {
    const icon = (dir: string) => ({ [`${dir}/Assets.xcassets/AppIcon.appiconset/small.png`]: png(64), [`${dir}/Assets.xcassets/AppIcon.appiconset/large.png`]: png(256, 256, 4000) })
    expect(await findPicture([folder(icon('Mark'))], { home: home() })).toMatchObject({ result: 'found', file: 'Mark/Assets.xcassets/AppIcon.appiconset/large.png' })
    expect(await findPicture([folder(icon('ios/Mark'))], { home: home() })).toMatchObject({ result: 'found', file: 'ios/Mark/Assets.xcassets/AppIcon.appiconset/large.png' })
    expect(await findPicture([folder(icon('a/ios/Mark'))], { home: home() })).toMatchObject({ result: 'none' })
    expect(await findPicture([folder(icon('.hidden'))], { home: home() })).toMatchObject({ result: 'none' })
    expect(await findPicture([folder(icon('node_modules'))], { home: home() })).toMatchObject({ result: 'none' })
    const large = { 'Mark/Assets.xcassets/AppIcon.appiconset/one.png': png(1024, 1024, 80 * 1024) }
    expect(await findPicture([folder(large)], { home: home() })).toMatchObject({ result: 'too_large' })
  })

  it('never lists an AppIcon.appiconset that is a link', async () => {
    const elsewhere = folder({ 'only-elsewhere.png': png(256) })
    const root = folder({ 'Mark/Assets.xcassets/Contents.json': '{}' })
    symlinkSync(elsewhere, join(root, 'Mark/Assets.xcassets/AppIcon.appiconset'))
    const open = vi.fn(openRegularFile)
    expect(await findPicture([root], { home: home(), open })).toMatchObject({ result: 'none' })
    expect(open.mock.calls.map(([path]) => path).filter((path) => path.includes('AppIcon.appiconset'))).toEqual([])
  })

  it('reads at most 200 entries of a root in the walk', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 210; i++) files[`f${String(i).padStart(3, '0')}.txt`] = ''
    const icon = { 'zz/Assets.xcassets/AppIcon.appiconset/a.png': png(64) }
    expect(await findPicture([folder({ ...files, ...icon })], { home: home() })).toMatchObject({ result: 'none' })
    const fewer = Object.fromEntries(Object.entries(files).slice(0, 150))
    expect(await findPicture([folder({ ...fewer, ...icon })], { home: home() })).toMatchObject({ result: 'found' })
  })

  it('skips a root in Documents with no file system call, and one whose real path is there', async () => {
    const h = home()
    const docs = join(h, 'Documents', 'garden')
    mkdirSync(docs, { recursive: true })
    writeFileSync(join(docs, 'icon.svg'), SVG)
    const open = vi.fn(openRegularFile)
    expect(await findPicture([docs], { home: h, open })).toMatchObject({ result: 'skipped' })
    expect(open).not.toHaveBeenCalled()
    const outside = folder({})
    symlinkSync(docs, join(outside, 'garden'))
    expect(await findPicture([join(outside, 'garden')], { home: h, open })).toMatchObject({ result: 'skipped' })
    expect(open).not.toHaveBeenCalled()
    for (const place of ['Desktop', 'Downloads', 'Library/Mobile Documents', 'Library/CloudStorage']) {
      expect(await findPicture([join(h, place, 'x')], { home: h, open }), place).toMatchObject({ result: 'skipped' })
    }
    expect(await findPicture(['/Volumes/x/garden'], { home: h, open })).toMatchObject({ result: 'skipped' })
    expect(open).not.toHaveBeenCalled()
  })

  it('skips a recorded root in Documents before resolving it, even one that links out of the home', async () => {
    const h = home()
    mkdirSync(join(h, 'Documents'))
    symlinkSync(folder({ 'icon.svg': SVG }), join(h, 'Documents', 'kitchen'))
    const open = vi.fn(openRegularFile)
    expect(await findPicture([join(h, 'Documents', 'kitchen')], { home: h, open })).toMatchObject({ result: 'skipped' })
    expect(open).not.toHaveBeenCalled()
  })
})

describe('the stored pictures and the search queue', () => {
  const setup = () => {
    const dir = scratchDir('icons-db-')
    const db = openDb(join(dir, 'inbox.db'))
    return { db, dir, home: home() }
  }
  const flagIn = (db: Database.Database, project: string, root: string) =>
    insertItem(db, { project, stream: '', agent: 'a', kind: 'note', title: 'x', repo_root: root })

  it('finds a project\'s picture at start and keeps its file relative to its root', async () => {
    const { db, home: h } = setup()
    const root = folder({ 'public/favicon.svg': SVG })
    flagIn(db, 'garden', root)
    const search = createIconSearch(db, { home: h })
    search.start()
    await search.idle()
    const row = getProjectIcon(db, 'garden')!
    expect(row).toMatchObject({ found_file: 'public/favicon.svg', found_root: root, search_result: 'found', mime: 'image/svg+xml' })
    expect(row.v).toMatch(/^[0-9a-f]{12}$/)
    expect(projectIconRevisions(db, undefined)).toEqual({ garden: row.v })
    expect(projectIconRevisions(db, ['kitchen'])).toEqual({})
    db.close()
  })

  it('prefers the root named as the project, then the newest, at most three', async () => {
    const { db, home: h } = setup()
    const named = join(folder({}), 'garden')
    mkdirSync(named)
    writeFileSync(join(named, 'icon.svg'), SVG)
    flagIn(db, 'garden', named)
    for (let i = 0; i < 4; i++) flagIn(db, 'garden', folder({ 'logo.svg': SVG }))
    expect(projectRoots(db).filter((r) => r.project === 'garden')).toHaveLength(5)
    const search = createIconSearch(db, { home: h })
    search.queue('garden')
    await search.idle()
    expect(getProjectIcon(db, 'garden')).toMatchObject({ found_root: named, found_file: 'icon.svg' })
    db.close()
  })

  it('records no folder and the letters by choice, which a search never replaces until Find again', async () => {
    const { db, home: h } = setup()
    const search = createIconSearch(db, { home: h })
    insertItem(db, { project: 'orchard', stream: '', agent: 'a', kind: 'note', title: 'x' })
    search.queue('orchard')
    await search.idle()
    expect(getProjectIcon(db, 'orchard')).toMatchObject({ search_result: 'no_folder', v: null })
    const root = folder({ 'icon.svg': SVG })
    flagIn(db, 'garden', root)
    useProjectLetters(db, 'garden')
    search.queue('garden')
    await search.idle()
    expect(getProjectIcon(db, 'garden')).toMatchObject({ letters: 1, v: null, searched_at: null })
    expect(projectIconRevisions(db, undefined)).toEqual({})
    search.findAgain('garden')
    await search.idle()
    expect(getProjectIcon(db, 'garden')).toMatchObject({ letters: 0, search_result: 'found' })
    db.close()
  })

  it('a picked picture wins over a found one and survives a search', async () => {
    const { db, home: h } = setup()
    flagIn(db, 'kitchen', folder({ 'icon.svg': SVG }))
    const search = createIconSearch(db, { home: h })
    search.queue('kitchen')
    await search.idle()
    const found = getProjectIcon(db, 'kitchen')!.v
    pickProjectIcon(db, 'kitchen', png(128))
    const picked = getProjectIcon(db, 'kitchen')!.v
    expect(picked).not.toBe(found)
    search.queue('kitchen')
    await search.idle()
    expect(getProjectIcon(db, 'kitchen')!.v).toBe(picked)
    db.close()
  })

  it('queues a search for a root first seen after the last one, and reads roots only after an item or plan moved', async () => {
    const { db, home: h } = setup()
    flagIn(db, 'pantry', folder({}))
    const roots = vi.fn(projectRoots)
    const search = createIconSearch(db, { home: h, roots })
    search.start()
    await search.idle()
    expect(getProjectIcon(db, 'pantry')).toMatchObject({ search_result: 'none' })
    const before = roots.mock.calls.length
    search.check()
    search.check()
    await search.idle()
    expect(roots.mock.calls.length - before, 'two reads with nothing written run the root query once').toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const root = folder({ 'logo.png': png(48) })
    flagIn(db, 'pantry', root)
    search.check()
    await search.idle()
    expect(getProjectIcon(db, 'pantry')).toMatchObject({ search_result: 'found', found_root: root, found_file: 'logo.png' })
    db.close()
  })

  it('queues a root recorded while the project\'s search ran', async () => {
    const { db, home: h } = setup()
    flagIn(db, 'larder', folder({}))
    const later = folder({ 'logo.png': png(48) })
    const pause = () => {
      for (const until = Date.now() + 3; Date.now() < until;) { /* the clock moves past the search's start */ }
    }
    let recorded = false
    const open: typeof openRegularFile = (path, limit) => {
      if (!recorded) {
        recorded = true
        pause()
        flagIn(db, 'larder', later)
        pause()
      }
      return openRegularFile(path, limit)
    }
    const search = createIconSearch(db, { home: h, open })
    search.start()
    await search.idle()
    expect(recorded).toBe(true)
    expect(getProjectIcon(db, 'larder')).toMatchObject({ search_result: 'none' })
    search.check()
    await search.idle()
    expect(getProjectIcon(db, 'larder')).toMatchObject({ search_result: 'found', found_root: later })
    db.close()
  })

  it('queues open projects only when a root is first seen, as at start', async () => {
    const { db, home: h } = setup()
    flagIn(db, 'cellar', folder({ 'icon.svg': SVG }))
    closeProject(db, 'cellar')
    flagIn(db, 'garden', folder({ 'icon.svg': SVG }))
    expect(closedProjects(db)).toEqual(['cellar'])
    const search = createIconSearch(db, { home: h })
    search.check()
    await search.idle()
    expect(getProjectIcon(db, 'garden')).toMatchObject({ search_result: 'found' })
    expect(getProjectIcon(db, 'cellar')).toBeNull()
    db.close()
  })

  it('searches again at start when a found file changed', async () => {
    const { db, home: h } = setup()
    const root = folder({ 'icon.svg': SVG })
    flagIn(db, 'cellar', root)
    const first = createIconSearch(db, { home: h })
    first.start()
    await first.idle()
    const v = getProjectIcon(db, 'cellar')!.v
    writeFileSync(join(root, 'icon.svg'), SVG.replace('8"/>', '6"/>'))
    utimesSync(join(root, 'icon.svg'), new Date(), new Date(Date.now() + 5000))
    const second = createIconSearch(db, { home: h })
    second.start()
    await second.idle()
    expect(getProjectIcon(db, 'cellar')!.v).not.toBe(v)
    db.close()
  })
})

describe('the routes', () => {
  const app = (scope?: string[]) => {
    const dir = scratchDir('icons-viewer-')
    const db = openDb(join(dir, 'inbox.db'))
    const search = createIconSearch(db, { home: home() })
    return { db, dir, search, viewer: createViewer(db, { agentHome: dir, runtimeRoot: join(dir, 'runtime'), projectIcons: search, ...(scope ? { scope } : {}) }) }
  }
  const b64 = (name: string) => Buffer.from(name).toString('base64url')
  const post = (body: string, type = 'application/json') => ({ method: 'POST', headers: { 'content-type': type, 'content-length': String(Buffer.byteLength(body)) }, body })

  it('lists revisions only, with a content ETag, and serves the bytes with their type and a sandbox', async () => {
    const { db, viewer, search } = app()
    insertItem(db, { project: 'garden', stream: '', agent: 'a', kind: 'note', title: 'x', repo_root: folder({ 'public/favicon.svg': SVG }) })
    search.start()
    await search.idle()
    const list = await viewer.request('/api/projects/icons')
    const text = await list.text()
    const v = getProjectIcon(db, 'garden')!.v!
    expect(JSON.parse(text)).toEqual({ garden: v })
    expect(text).not.toMatch(/favicon|\//)
    const etag = list.headers.get('etag')!
    expect((await viewer.request('/api/projects/icons', { headers: { 'If-None-Match': etag } })).status).toBe(304)
    const icon = await viewer.request(`/api/projects/icon?p=${b64('garden')}&v=${v}`)
    expect(icon.status).toBe(200)
    expect(icon.headers.get('content-type')).toBe('image/svg+xml')
    expect(icon.headers.get('x-content-type-options')).toBe('nosniff')
    expect(icon.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox")
    expect(icon.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect(await icon.text()).toBe(SVG)
    expect((await viewer.request(`/api/projects/icon?p=${b64('garden')}&v=000000000000`)).headers.get('cache-control')).toBe('no-cache')
    expect((await viewer.request(`/api/projects/icon?p=${b64('kitchen')}`)).status).toBe(404)
    expect((await viewer.request('/api/projects/icon?p=%zz')).status).toBe(404)
    const detail = await (await viewer.request('/api/projects/icons/detail')).json()
    expect(detail).toEqual([{ project: 'garden', from: 'found', found_file: 'public/favicon.svg', search_result: 'found' }])
    db.close()
  })

  it('the icons read queues a search for a folder first recorded after start', async () => {
    const { db, viewer, search } = app()
    search.start()
    await search.idle()
    expect(await (await viewer.request('/api/projects/icons')).json()).toEqual({})
    insertItem(db, { project: 'garden', stream: '', agent: 'a', kind: 'note', title: 'x', repo_root: folder({ 'icon.svg': SVG }) })
    expect((await viewer.request('/api/projects/icons')).status).toBe(200)
    await search.idle()
    const v = getProjectIcon(db, 'garden')?.v
    expect(v).toMatch(/^[0-9a-f]{12}$/)
    expect(await (await viewer.request('/api/projects/icons')).json()).toEqual({ garden: v })
    db.close()
  })

  it('answers 404 for a project out of a guest\'s scope', async () => {
    const { db, viewer, search } = app(['kitchen'])
    insertItem(db, { project: 'garden', stream: '', agent: 'a', kind: 'note', title: 'x', repo_root: folder({ 'icon.svg': SVG }) })
    search.start()
    await search.idle()
    const v = getProjectIcon(db, 'garden')!.v
    expect(await (await viewer.request('/api/projects/icons')).json()).toEqual({})
    expect((await viewer.request(`/api/projects/icon?p=${b64('garden')}&v=${v}`)).status).toBe(404)
    db.close()
  })

  it('takes a picked PNG within the caps, refuses a body over the cap before parsing and anything but a PNG', async () => {
    const { db, viewer, search } = app()
    const pick = (body: object) => viewer.request('/api/projects/icon', post(JSON.stringify(body)))
    expect((await pick({ project: 'kitchen', png: png(128).toString('base64') })).status).toBe(200)
    expect(getProjectIcon(db, 'kitchen')!.picked).not.toBeNull()
    expect((await pick({ project: 'kitchen', png: Buffer.from(SVG).toString('base64') })).status).toBe(400)
    expect((await pick({ project: 'kitchen', png: png(300).toString('base64') })).status).toBe(400)
    expect((await pick({ project: 'kitchen', png: png(16).toString('base64') })).status).toBe(400)
    expect((await pick({ project: 'kitchen', png: png(128, 128, 65 * 1024).toString('base64') })).status).toBe(400)
    const huge = `{"project":"kitchen","png":"${'A'.repeat(100 * 1024)}"}`
    expect((await viewer.request('/api/projects/icon', post(huge))).status).toBe(413)
    const letters = await viewer.request('/api/projects/icon/letters', post(JSON.stringify({ project: 'kitchen' })))
    expect(letters.status).toBe(200)
    expect(getProjectIcon(db, 'kitchen')).toMatchObject({ picked: null, letters: 1, v: null })
    expect((await viewer.request('/api/projects/icon/find-again', post(JSON.stringify({ project: 'kitchen' })))).status).toBe(200)
    await search.idle()
    expect(getProjectIcon(db, 'kitchen')).toMatchObject({ letters: 0, search_result: 'no_folder' })
    db.close()
  })
})
