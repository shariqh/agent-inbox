// @vitest-environment jsdom
// test/dom/project-pictures.test.ts: a project's picture (release 7). The rail's mark, closed and open, and the bar's
// chip draw the picture This Mac's icons list names, in a tile, and letters for a project with none, for a picture that
// fails to load and for a list that cannot be read. Settings has a Projects group on this Mac only: each of This Mac's
// open projects with its picture or letters, where it comes from and the buttons that change it. Another Mac's page and
// a guest's draw the hub's pictures and get no group; in All, This Mac's pictures are drawn and the group lists This
// Mac's projects alone.
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProject, insertItem, pickProjectIcon, recordIconSearch, useProjectLetters } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { ask, freshDb as freshAllDb } from '../all-fixtures.js'
import { scratchDir } from '../scratch.js'
import { bootAll, useAllBridges } from './all-page.js'
import { attachStylesheet, bootApp, click, freshDb, pollTick, settle, useDomTest } from './harness.js'

useDomTest()
useAllBridges()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

/** A small PNG's bytes: what the page draws is the store's business, so only `v` matters here. */
const png = (seed: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([seed])])
const vOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 12)
const srcOf = (project: string, v: string) => `/api/projects/icon?p=${Buffer.from(project).toString('base64url')}&v=${v}`

function seed(...projects: string[]): Database.Database {
  db = freshDb()
  for (const project of projects) {
    insertItem(db, { project, stream: 'main', agent: 'copilot', kind: 'question', title: `Which path for the ${project}?`, options: [{ label: 'Gravel', recommended: true }, { label: 'Stone' }] })
  }
  return db
}

const mark = (project: string) => document.querySelector<HTMLElement>(`#rail .rail-tab[data-project="${project}"] .rail-dot`)!
const chipMark = () => document.querySelector<HTMLElement>('#projectChip .chip-dot')!
const img = (el: Element) => el.querySelector<HTMLImageElement>('img')

/** A picture in its tile: no colour slot, no letter, one image with no words of its own. */
function expectPicture(el: HTMLElement, src: string) {
  expect(el.classList.contains('project-tile'), el.className).toBe(true)
  expect(el.classList.contains('project-disc'), el.className).toBe(false)
  expect(el.hasAttribute('data-slot')).toBe(false)
  expect(el.getAttribute('aria-hidden')).toBe('true')
  expect(el.children).toHaveLength(1)
  expect(img(el)?.getAttribute('src')).toBe(src)
  expect(img(el)?.getAttribute('alt')).toBe('')
}

function expectLetters(el: HTMLElement, letter: string) {
  expect(el.classList.contains('project-disc'), el.className).toBe(true)
  expect(el.classList.contains('project-tile'), el.className).toBe(false)
  expect(el.dataset.slot).toMatch(/^(?:[1-6]|stone)$/)
  expect(img(el)).toBeNull()
  expect(el.textContent).toBe(letter)
}

describe('the rail and the chip draw a project\'s picture', () => {
  it('draws the picture in the mark, closed and open, and letters for a project with none', async () => {
    const d = seed('garden', 'kitchen')
    const bytes = png(1)
    pickProjectIcon(d, 'garden', bytes)
    await bootApp(d)
    expectPicture(mark('garden'), srcOf('garden', vOf(bytes)))
    expectLetters(mark('kitchen'), 'k')
    click(document.getElementById('railNames'))
    await settle()
    expect(document.documentElement.dataset.rail).toBe('open')
    expectPicture(mark('garden'), srcOf('garden', vOf(bytes)))
    expectLetters(mark('kitchen'), 'k')
  })

  it('draws the rail\'s picture as a 26 px tile with the lane corner on the light tile, closed and open', async () => {
    // style.css's plain-dot rules (`.rail-dot:not(…)`) outrank `.project-tile`, so they must leave the tile out
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    attachStylesheet()
    await bootApp(d)
    const tile = () => document.querySelector<HTMLElement>('#rail .rail-tab > .rail-dot.project-tile')!
    const expectTile = () => {
      const s = getComputedStyle(tile())
      expect([s.width, s.height]).toEqual(['26px', '26px'])
      expect(s.borderRadius).toBe('var(--radius-lane)')
      expect(s.background).toBe('var(--app-launcher-chosen)')
      // jsdom keeps a margin-inline with var() as written, so a plain dot's side margin would read back here
      expect(s.getPropertyValue('margin-inline')).toBe('')
    }
    expectTile()
    click(document.getElementById('railNames'))
    await settle()
    expect(document.documentElement.dataset.rail).toBe('open')
    expectTile()
  })

  it('a change in a picture\'s v alone repaints that mark and the chip', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    await bootApp(d)
    click(document.querySelector('#rail .rail-tab[data-project="garden"]'))
    await settle()
    expectPicture(chipMark(), srcOf('garden', vOf(png(1))))
    const kitchen = mark('kitchen')
    pickProjectIcon(d, 'garden', png(2))
    await pollTick()
    expectPicture(mark('garden'), srcOf('garden', vOf(png(2))))
    expectPicture(chipMark(), srcOf('garden', vOf(png(2))))
    // nothing else changed, so kitchen's mark is drawn as it was
    expectLetters(mark('kitchen'), 'k')
    expect(mark('kitchen').textContent).toBe(kitchen.textContent)
  })

  it('a picture that fails to load draws letters, in the mark and the chip, until its v changes', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    await bootApp(d)
    img(mark('garden'))!.dispatchEvent(new window.Event('error'))
    await settle()
    expectLetters(mark('garden'), 'g')
    await pollTick()
    expectLetters(mark('garden'), 'g')
    click(document.querySelector('#rail .rail-tab[data-project="garden"]'))
    await settle()
    expectLetters(chipMark(), 'g')
    pickProjectIcon(d, 'garden', png(2))
    await pollTick()
    expectPicture(mark('garden'), srcOf('garden', vOf(png(2))))
    expectPicture(chipMark(), srcOf('garden', vOf(png(2))))
    img(chipMark())!.dispatchEvent(new window.Event('error'))
    await settle()
    expectLetters(chipMark(), 'g')
    expectLetters(mark('garden'), 'g')
  })

  it('a picture that loads is marked drawn; one that loads with no width is a failed load', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    pickProjectIcon(d, 'kitchen', png(2))
    await bootApp(d)
    const garden = img(mark('garden'))!
    Object.defineProperty(garden, 'naturalWidth', { value: 64, configurable: true })
    garden.dispatchEvent(new window.Event('load'))
    await settle()
    expect(mark('garden').dataset.icon).toBe('drawn')
    expect(mark('kitchen').dataset.icon).toBeUndefined()
    const kitchen = img(mark('kitchen'))!
    Object.defineProperty(kitchen, 'naturalWidth', { value: 0, configurable: true })
    kitchen.dispatchEvent(new window.Event('load'))
    await settle()
    expectLetters(mark('kitchen'), 'k')
  })

  it('an icons read the viewer does not serve draws letters everywhere, and the page still works', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    await bootApp(d, {
      interceptFetch: async (input, init, next) => (String(input).startsWith('/api/projects/icons')
        ? new Response('<!doctype html><title>Not found</title>', { status: 404, headers: { 'content-type': 'text/html' } })
        : await next()),
    })
    expectLetters(mark('garden'), 'g')
    expectLetters(mark('kitchen'), 'k')
    expect(document.getElementById('status')!.textContent).toBe('')
    expect(document.querySelectorAll('#rail .rail-tab')).toHaveLength(2)
  })
})

describe('Settings → Projects on this Mac', () => {
  const row = (project: string) => document.querySelector<HTMLElement>(`#settings-group-projects .project-row[data-project="${project}"]`)!
  const source = (project: string) => row(project).querySelector('.project-source')!.textContent
  const buttons = (project: string) => [...row(project).querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden).map((b) => b.textContent)
  async function openSettings() {
    click(document.getElementById('gear'))
    await settle()
  }

  it('lists each open project in rail order with its picture or letters, its source and its buttons', async () => {
    const d = seed('cellar', 'garden', 'kitchen', 'orchard', 'pantry', 'attic')
    pickProjectIcon(d, 'garden', png(1))
    recordIconSearch(d, 'kitchen', { root: '/work/kitchen', file: 'public/favicon.svg', size: 9, mtime: '2026-12-30T10:00:00.000Z', bytes: png(2), mime: 'image/svg+xml' }, 'found')
    recordIconSearch(d, 'pantry', null, 'too_large')
    recordIconSearch(d, 'cellar', null, 'skipped')
    recordIconSearch(d, 'orchard', null, 'none')
    closeProject(d, 'attic')
    await bootApp(d)
    await openSettings()
    expect(document.querySelector('#settings-section-projects .settings-heading')!.textContent).toBe('Projects')
    expect([...document.querySelectorAll<HTMLElement>('#settings-group-projects .project-row')].map((r) => r.dataset.project))
      .toEqual(['cellar', 'garden', 'kitchen', 'orchard', 'pantry'])
    expect(row('garden').querySelector('.project-row-name')!.textContent).toBe('garden')
    expectPicture(row('garden').querySelector<HTMLElement>('.project-mark')!, srcOf('garden', vOf(png(1))))
    expectLetters(row('pantry').querySelector<HTMLElement>('.project-mark')!, 'p')
    expect(source('garden')).toBe('Your picture')
    expect(source('kitchen')).toBe('Found in public/favicon.svg')
    expect(source('pantry')).toBe('Letters: the picture in its folder is over 64 KB')
    expect(source('cellar')).toBe('Letters: its folder is in Documents or another place it skips')
    expect(source('orchard')).toBe('Letters: no picture in its folder')
    expect(buttons('garden')).toEqual(['Choose picture…', 'Use letters'])
    expect(buttons('kitchen')).toEqual(['Choose picture…', 'Use letters', 'Find again'])
    expect(buttons('pantry')).toEqual(['Choose picture…', 'Find again'])
    // a project's name is the row's own words, so each button says whose picture it changes
    expect(row('garden').querySelector('.project-letters')!.getAttribute('aria-label')).toBe('Use letters for garden')
    expect(row('kitchen').querySelector('.project-find')!.getAttribute('aria-label')).toBe('Find again for kitchen')
    expect(row('pantry').querySelector('.project-choose')!.getAttribute('aria-label')).toBe('Choose picture for pantry')
    const input = row('pantry').querySelector<HTMLInputElement>('input[type="file"]')!
    expect(input.accept).toBe('image/png,image/jpeg,image/svg+xml,image/x-icon,.ico')
    expect(input.hidden).toBe(true)
  })

  it('says Letters for letters by choice and for a project with no folder yet', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    useProjectLetters(d, 'garden')
    await bootApp(d)
    await openSettings()
    expect(source('garden')).toBe('Letters')
    expect(buttons('garden')).toEqual(['Choose picture…', 'Find again'])
    expect(source('kitchen')).toBe('Letters: no folder known yet')
  })

  it('Use letters and Find again write to This Mac, and the row and the mark follow', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    const bridge = await bootApp(d)
    await openSettings()
    click(row('garden').querySelector('.project-letters'))
    await settle()
    const letters = bridge.posts.find((p) => p.url === '/api/projects/icon/letters')!
    expect(JSON.parse(String(letters.init!.body))).toEqual({ project: 'garden' })
    expect(source('garden')).toBe('Letters')
    expect(buttons('garden')).toEqual(['Choose picture…', 'Find again'])
    await pollTick()
    expectLetters(mark('garden'), 'g')
    click(row('garden').querySelector('.project-find'))
    await settle()
    const find = bridge.posts.find((p) => p.url === '/api/projects/icon/find-again')!
    expect(JSON.parse(String(find.init!.body))).toEqual({ project: 'garden' })
  })

  it('Choose picture… opens the file chooser', async () => {
    await bootApp(seed('garden'))
    await openSettings()
    const input = row('garden').querySelector<HTMLInputElement>('input[type="file"]')!
    const opened = vi.spyOn(input, 'click').mockImplementation(() => {})
    click(row('garden').querySelector('.project-choose'))
    expect(opened).toHaveBeenCalledTimes(1)
  })
})

describe('who sees the pictures', () => {
  function otherMac() {
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: {
        available: vi.fn(async () => ({ open: false })),
        connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.3.1' })),
        onConnection: vi.fn(() => () => {}),
        retry: vi.fn(async () => ({ ok: false })),
      },
    })
  }

  it('another Mac\'s page draws the hub\'s pictures and has no Projects group', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    otherMac()
    await bootApp(d)
    expectPicture(mark('garden'), srcOf('garden', vOf(png(1))))
    click(document.getElementById('gear'))
    await settle()
    expect(document.getElementById('settings-section-projects')).toBeNull()
  })

  it('a guest\'s page draws the shared project\'s picture only, and has no Projects group', async () => {
    const d = seed('garden', 'kitchen')
    pickProjectIcon(d, 'garden', png(1))
    pickProjectIcon(d, 'kitchen', png(2))
    const viewer = createViewer(d, {
      agentHome: scratchDir('project-pictures-guest-'),
      scope: ['garden'],
      guestOf: () => ({ login: 'friend@example.com', name: null, projects: ['garden'], agents: [] }),
    })
    otherMac()
    const asked: string[] = []
    await bootApp(d, { interceptFetch: async (input, init) => { asked.push(String(input)); return await viewer.request(String(input), init) } })
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    expectPicture(mark('garden'), srcOf('garden', vOf(png(1))))
    expect(document.querySelector('#rail .rail-tab[data-project="kitchen"]')).toBeNull()
    click(document.getElementById('gear'))
    await settle()
    expect(document.getElementById('settings-section-projects')).toBeNull()
    expect(asked.filter((url) => url.startsWith('/api/projects/icons/detail'))).toEqual([])
  })

  it('in All, This Mac\'s projects draw their pictures, the other Mac\'s draw letters, and the group lists This Mac\'s', async () => {
    const laptop = freshAllDb()
    const studio = freshAllDb()
    ask(laptop, { project: 'garden', title: 'Water the beds?' })
    ask(studio, { project: 'orchard', title: 'Prune the pears?' })
    pickProjectIcon(laptop, 'garden', png(1))
    pickProjectIcon(studio, 'orchard', png(2))
    const { fetched } = await bootAll(laptop, studio)
    expectPicture(mark('garden'), srcOf('garden', vOf(png(1))))
    expectLetters(mark('orchard'), 'o')
    const reads = fetched.filter((f) => f.method === 'GET').map((f) => f.url)
    expect(reads).toContain('/api/projects/icons')
    expect(reads.some((url) => url.startsWith('/api/all/projects/icon'))).toBe(false)
    click(document.getElementById('gear'))
    await settle()
    expect([...document.querySelectorAll<HTMLElement>('#settings-group-projects .project-row')].map((r) => r.dataset.project)).toEqual(['garden'])
    laptop.close()
    studio.close()
  })
})
