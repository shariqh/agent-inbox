// @vitest-environment jsdom
// test/dom/card-links.test.ts — issue #300: links detected in agent text, made
// clickable inline, hoisted into a Links strip at the top of every open card,
// and opened through the one preload method (or copied, in a browser).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, recordActivityCall, recordSharedCards, resolveItem, updateSharedCopy, upsertActivity, upsertBoard, upsertSourceLink } from '../../src/store.js'
import {
  advanceClock, badgeCount, bootApp, click, freshDb, pollTick, row, settle, showInbox, tabCount, useDomTest, reach, openOnFind,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'agentInboxLinks')
  Reflect.deleteProperty(navigator, 'clipboard')
})

const REPO = 'shariqh/agent-inbox'
const SCOPE = { project: 'alpha', agent: 'claude', stream: '300-links', repo: REPO } as const
const DETAIL = 'Spec at /Users/s/docs/spec.md:12 and https://example.com/guide; see #301. Not the #1 cause, not /api/items, not v1.6.'
const CONTEXT = 'Background in ~/notes/plan.md'

function seed(d: Database.Database, over: Record<string, unknown> = {}): string {
  return insertItem(d, {
    ...SCOPE, kind: 'question', title: 'Review the links in PR #284', issue_ref: 300, detail: DETAIL, context: CONTEXT, ...over,
  })
}

function seedPr(d: Database.Database): void {
  upsertSourceLink(d, {
    repo: REPO, branch: '300-links', pr_number: 284, pr_state: 'OPEN', pr_title: 'Links in the Inbox',
    pr_url: 'https://github.com/shariqh/agent-inbox/pull/284',
  })
}

const stripOf = (root: ParentNode | null | undefined) => root?.querySelector<HTMLElement>('.card-links') ?? null
const chips = (root: ParentNode | null | undefined) =>
  [...(stripOf(root)?.querySelectorAll('.src-chip') ?? [])].map((chip) => chip.textContent?.replace(/\s+/g, ' ').trim())
const cardOf = (id: string) => row(id)?.querySelector<HTMLElement>('.nrow-card') ?? null

async function openInspector(d: Database.Database, id: string): Promise<HTMLElement> {
  await bootApp(d)
  await showInbox()
  click(row(id))
  await settle()
  return cardOf(id)!
}

// Click as a person would and report whether the app took over the default;
// then stop jsdom's own navigation, which it does not implement.
function clickPrevented(el: Element, init: MouseEventInit = {}): boolean {
  let prevented = false
  el.addEventListener('click', (event) => { prevented = event.defaultPrevented; event.preventDefault() }, { once: true })
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }))
  return prevented
}

type LinkAnswer = (request: { kind: string }) => Promise<Record<string, unknown>>

// The desktop app's bridge; `files` is main's answer to whether this page is
// the viewer the app started and owns.
function bridge(answer: LinkAnswer = async (request) => (request.kind === 'file'
  ? { ok: true, action: 'revealed', reason: 'blocked' }
  : { ok: true, action: 'opened' }), { files = true }: { files?: boolean } = {}) {
  const open = vi.fn(answer)
  const filesAvailable = vi.fn(async () => files)
  Object.defineProperty(window, 'agentInboxLinks', { configurable: true, value: { open, filesAvailable } })
  return Object.assign(open, { filesAvailable })
}

function clipboard() {
  const writeText = vi.fn(async () => undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return writeText
}

const fileCalls = (open: ReturnType<typeof bridge>) => open.mock.calls.filter(([request]) => request.kind === 'file')

const status = () => document.getElementById('linkOpenStatus')?.textContent ?? ''

describe('the Links strip (issue #300)', () => {
  it('lists the card’s links under its TL;DR: own PR and issue first, then first appearance, once each', async () => {
    bridge()
    db = freshDb()
    const id = seed(db)
    seedPr(db)
    const card = await openInspector(db, id)

    expect(chips(card)).toEqual(['PR #284', 'Issue #300', 'File spec.md:12', 'Web example.com/guide', 'Issue #301', 'File plan.md'])
    const strip = stripOf(card)!
    expect(strip.getAttribute('role')).toBe('group')
    expect(strip.getAttribute('aria-label')).toBe('Links')
    // UX pass, slice 1: the strip follows the TL;DR; the PR and issue chips stay at rest in the origin line
    expect(strip.previousElementSibling?.classList.contains('card-tldr')).toBe(true)
    const ownPr = card.querySelector('.card-origin a[href="https://github.com/shariqh/agent-inbox/pull/284"]')
    expect(ownPr).not.toBeNull()
    expect(ownPr?.closest('details')).toBeNull()

    const pr = strip.querySelector<HTMLAnchorElement>('a[data-link-kind="pr"]')!
    expect(pr.href).toBe('https://github.com/shariqh/agent-inbox/pull/284')
    expect(pr.target).toBe('_blank')
    expect(pr.rel).toBe('noopener noreferrer')
    const file = strip.querySelector<HTMLButtonElement>('button[data-link-kind="file"]')!
    expect(file.dataset.linkPath).toBe('/Users/s/docs/spec.md')
    expect(file.hasAttribute('href')).toBe(false)
    expect(file.title).toBe('/Users/s/docs/spec.md:12')
  })

  it('makes references and paths clickable inline, read against the item’s repository, and leaves prose alone', async () => {
    db = freshDb()
    const id = seed(db)
    const card = await openInspector(db, id)

    const tldr = card.querySelector('.card-tldr-body')!
    expect(tldr.querySelector<HTMLAnchorElement>('a[data-link-kind="issue"]')?.href).toBe('https://github.com/shariqh/agent-inbox/issues/301')
    const path = tldr.querySelector<HTMLElement>('.file-link')!
    expect(path.textContent).toBe('/Users/s/docs/spec.md:12')
    expect(path.getAttribute('role')).toBe('button')
    expect(path.tabIndex).toBe(0)
    expect(path.hasAttribute('href')).toBe(false)
    expect(tldr.querySelectorAll('[data-link-kind]')).toHaveLength(3)
    expect(card.querySelector('.nrow-card-head .card-title a[data-link-kind="pr"]')?.getAttribute('href'))
      .toBe('https://github.com/shariqh/agent-inbox/pull/284')
  })

  it('draws no strip when the text names nothing beyond the card’s own PR and issue', async () => {
    db = freshDb()
    const id = seed(db, { detail: 'PR #284 closes #300.', context: undefined })
    seedPr(db)
    const card = await openInspector(db, id)
    expect(stripOf(card)).toBeNull()
    expect(card.querySelector('.card-origin a[href="https://github.com/shariqh/agent-inbox/pull/284"]')).not.toBeNull()
  })

  it('appears on every card surface: Review queue, Find\'s notes and finished things, and the Plans row panel', async () => {
    db = freshDb()
    seed(db)
    advanceClock()
    const note = insertItem(db, { ...SCOPE, kind: 'note', title: 'Wrote the notes', detail: 'Read ~/notes/today.md' })
    advanceClock()
    const done = insertItem(db, { ...SCOPE, kind: 'question', title: 'Ship?', detail: 'Ready' })
    resolveItem(db, done, 'Shipped; changelog at https://example.com/changelog')
    upsertBoard(db, {
      ...SCOPE, title: 'Links plan',
      rows: [{ label: 'Draft the spec', status: 'tracked', note: 'Draft in /Users/s/docs/draft.md' }],
    })
    await bootApp(db)

    click(document.querySelector('.triage-btn'))
    await settle()
    expect(chips(document.querySelector('#lightbox .lb-card'))).toContain('File spec.md:12')
    click(document.querySelector('#lightbox .lb-close'))
    await settle()

    // UX pass, slice 4: Notes and History are rows on Find that open in place
    expect(chips(await openOnFind(note))).toEqual(['File today.md'])

    // an ask closed without a reply is listed on Find when a query finds it
    expect(chips(await openOnFind(done, 'Ship?'))).toEqual(['Web example.com/changelog'])

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .board-row')))
    await settle()
    expect(chips(document.querySelector('#boards .row-panel'))).toEqual(['File draft.md'])
  })

  it('folds links past six into “+N more”, and a poll keeps it open and focus on its chip', async () => {
    db = freshDb()
    const many = Array.from({ length: 9 }, (_, i) => `https://example.com/${i}`).join(' ')
    const id = insertItem(db, { ...SCOPE, kind: 'question', title: 'Many links', detail: many })
    const card = await openInspector(db, id)

    expect(stripOf(card)!.querySelectorAll(':scope > .src-chip')).toHaveLength(6)
    const more = card.querySelector<HTMLDetailsElement>('details.card-links-more')!
    expect(more.querySelector('summary')?.textContent).toBe('+3 more')
    more.open = true
    more.dispatchEvent(new Event('toggle'))
    card.querySelector<HTMLAnchorElement>('details.card-links-more a[href="https://example.com/7"]')!.focus()
    advanceClock()
    const arrival = insertItem(db, { ...SCOPE, kind: 'question', title: 'Unrelated arrival' })

    await pollTick()

    expect(row(arrival)).not.toBeNull()
    expect(cardOf(id)?.querySelector<HTMLDetailsElement>('details.card-links-more')?.open).toBe(true)
    expect(document.activeElement?.getAttribute('href')).toBe('https://example.com/7')
    expect(cardOf(id)?.contains(document.activeElement)).toBe(true)
  })

  it('never takes focus: a poll that brings new links leaves the search box focused', async () => {
    db = freshDb()
    const id = seed(db)
    await openInspector(db, id)
    const search = document.getElementById('search') as HTMLInputElement
    search.focus()
    advanceClock()
    insertItem(db, { ...SCOPE, kind: 'question', title: 'Arrival with ~/x.md and #302' })

    await pollTick()

    expect(document.activeElement).toBe(search)
  })

  it('keeps a selection across a poll that rebuilds linked text', async () => {
    db = freshDb()
    const id = seed(db)
    const card = await openInspector(db, id)
    const tldr = card.querySelector('.card-tldr-body')!
    const start = [...tldr.childNodes].flatMap((node) => [...node.childNodes]).find((node) => node.textContent?.startsWith('Spec at'))!
    const end = tldr.querySelector('a[data-link-kind="issue"]')!.firstChild!
    document.getSelection()!.setBaseAndExtent(start, 0, end, 4)
    const selected = document.getSelection()!.toString()
    expect(selected).toBe('Spec at /Users/s/docs/spec.md:12 and https://example.com/guide; see #301')
    advanceClock()
    insertItem(db, { ...SCOPE, kind: 'question', title: 'Unrelated arrival' })

    await pollTick()

    expect(start.isConnected).toBe(false)
    expect(document.getSelection()?.toString()).toBe(selected)
  })
})

describe('opening a link (issue #300)', () => {
  it('in the desktop app, asks main through the one preload method and says what it did', async () => {
    const open = bridge()
    db = freshDb()
    const id = seed(db)
    const card = await openInspector(db, id)
    const strip = stripOf(card)!

    click(strip.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(open).toHaveBeenLastCalledWith({ kind: 'file', path: '/Users/s/docs/spec.md', reveal: false })
    expect(status()).toContain('Agent Inbox never opens apps, scripts, installers or aliases.')

    expect(clickPrevented(strip.querySelector('a[data-link-kind="web"]')!)).toBe(true)
    expect(open).toHaveBeenLastCalledWith({ kind: 'web', url: 'https://example.com/guide' })
    expect(clickPrevented(card.querySelector('.card-tldr-body a[data-link-kind="issue"]')!)).toBe(true)
    expect(open).toHaveBeenLastCalledWith({ kind: 'web', url: 'https://github.com/shariqh/agent-inbox/issues/301' })

    open.mockClear()
    expect(clickPrevented(strip.querySelector('a[data-link-kind="web"]')!, { metaKey: true })).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  it('opens an inline path from the keyboard, and says a missing file with no folder to show isn’t there', async () => {
    const open = bridge(async () => ({ ok: false, reason: 'missing' }))
    db = freshDb()
    const id = seed(db)
    const card = await openInspector(db, id)
    const path = card.querySelector<HTMLElement>('.card-tldr-body .file-link')!
    path.focus()
    path.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(open).toHaveBeenCalledWith({ kind: 'file', path: '/Users/s/docs/spec.md', reveal: false })
    expect(status()).toBe('spec.md isn’t there.')
    expect(row(id)?.getAttribute('aria-expanded')).toBe('true')
  })

  it('says when a file was only shown because Agent Inbox does not open its type', async () => {
    bridge(async () => ({ ok: true, action: 'revealed', reason: 'type' }))
    db = freshDb()
    const id = seed(db)
    const card = await openInspector(db, id)
    click(stripOf(card)!.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(status()).toMatch(/^Shown in .+: this type isn’t opened automatically\.$/)
  })

  // The owner's report: a click on a file link only copied its path. In the
  // viewer the app owns, a click on any file (here a type no rule names) asks
  // main, which shows it in Finder; copying is only ever the chip's own action.
  it('in its own viewer, a click on a file of a type nothing opens asks main and never copies', async () => {
    const open = bridge(async () => ({ ok: true, action: 'revealed', reason: 'type' }))
    const writeText = clipboard()
    db = freshDb()
    const id = seed(db, { detail: 'Output at /Users/s/build/out.weird and /Users/s/build/NOTES' })
    const card = await openInspector(db, id)
    const inline = [...card.querySelectorAll<HTMLElement>('.card-tldr-body .file-link')]
    expect(inline.map((el) => el.dataset.linkPath)).toEqual(['/Users/s/build/out.weird', '/Users/s/build/NOTES'])
    for (const el of inline) {
      expect(el.title).not.toMatch(/^Copy path/)
      click(el)
      await settle()
    }
    expect(fileCalls(open)).toEqual([
      [{ kind: 'file', path: '/Users/s/build/out.weird', reveal: false }],
      [{ kind: 'file', path: '/Users/s/build/NOTES', reveal: false }],
    ])
    expect(writeText).not.toHaveBeenCalled()
    expect(status()).toMatch(/^Shown in .+: this type isn’t opened automatically\.$/)
  })

  it('shows a missing file’s nearest folder, and copies nothing', async () => {
    const open = bridge(async () => ({ ok: true, action: 'revealed', reason: 'missing', folder: 'docs' }))
    const writeText = clipboard()
    db = freshDb()
    const card = await openInspector(db, seed(db))
    click(stripOf(card)!.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(fileCalls(open)).toEqual([[{ kind: 'file', path: '/Users/s/docs/spec.md', reveal: false }]])
    expect(status()).toMatch(/^spec\.md isn’t there; showing docs in .+\.$/)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('in a viewer the app does not own, a file link copies its path and says why; web links still open', async () => {
    const open = bridge(undefined, { files: false })
    const writeText = clipboard()
    db = freshDb()
    const id = seed(db)
    await openInspector(db, id)
    await pollTick()
    const strip = stripOf(cardOf(id))!
    const chip = strip.querySelector<HTMLElement>('button[data-link-kind="file"]')!
    expect(chip.title).toBe('Copy path: /Users/s/docs/spec.md')
    expect(cardOf(id)!.querySelector<HTMLElement>('.card-tldr-body .file-link')!.title).toBe('Copy path: /Users/s/docs/spec.md')

    click(chip)
    await settle()
    expect(writeText).toHaveBeenCalledWith('/Users/s/docs/spec.md')
    expect(status()).toBe('Copied the path. Files open only in Agent Inbox’s own window.')
    expect(fileCalls(open)).toEqual([])

    expect(clickPrevented(stripOf(cardOf(id))!.querySelector('a[data-link-kind="web"]')!)).toBe(true)
    expect(open).toHaveBeenLastCalledWith({ kind: 'web', url: 'https://example.com/guide' })
  })

  it('in its own viewer, a file link opens, and copies instead if main refuses it', async () => {
    let owned = true
    const open = bridge(async (request) => (request.kind === 'web' || owned
      ? { ok: true, action: 'opened' }
      : { ok: false, reason: 'unowned' }))
    const writeText = clipboard()
    db = freshDb()
    const id = seed(db)
    await openInspector(db, id)
    await pollTick()
    const chip = () => stripOf(cardOf(id))!.querySelector<HTMLElement>('button[data-link-kind="file"]')!
    expect(chip().title).not.toMatch(/^Copy path/)
    click(chip())
    await settle()
    expect(fileCalls(open)).toEqual([[{ kind: 'file', path: '/Users/s/docs/spec.md', reveal: false }]])
    expect(writeText).not.toHaveBeenCalled()

    // main is the boundary: a page it no longer owns is refused whatever it was told
    owned = false
    click(chip())
    await settle()
    expect(fileCalls(open)).toHaveLength(2)
    expect(writeText).toHaveBeenCalledWith('/Users/s/docs/spec.md')
    expect(status()).toBe('Copied the path. Files open only in Agent Inbox’s own window.')
    await pollTick()
    expect(chip().title).toBe('Copy path: /Users/s/docs/spec.md')
  })

  it('asks main again when Settings opens, and before copying, as a reload’s re-proof can finish late', async () => {
    const open = bridge(undefined, { files: false })
    const writeText = clipboard()
    db = freshDb()
    const id = seed(db)
    await openInspector(db, id)
    expect(open.filesAvailable).toHaveBeenCalledOnce()

    open.filesAvailable.mockResolvedValue(true)
    click(document.getElementById('gear'))
    await settle()
    expect(open.filesAvailable).toHaveBeenCalledTimes(2)
    click(document.getElementById('gear'))
    await settle()
    await pollTick()
    expect(stripOf(cardOf(id))!.querySelector<HTMLElement>('button[data-link-kind="file"]')!.title).not.toMatch(/^Copy path/)

    // told no at boot, then granted without Settings: a click asks first, and opens
    open.filesAvailable.mockResolvedValue(false)
    click(document.getElementById('gear'))
    await settle()
    click(document.getElementById('gear'))
    await settle()
    open.filesAvailable.mockResolvedValue(true)
    click(stripOf(cardOf(id))!.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(fileCalls(open)).toEqual([[{ kind: 'file', path: '/Users/s/docs/spec.md', reveal: false }]])
    expect(writeText).not.toHaveBeenCalled()
  })

  it('in a browser, a file link copies its path and says why; web links keep their own behaviour', async () => {
    const writeText = clipboard()
    db = freshDb()
    const id = seed(db)
    const card = await openInspector(db, id)
    const strip = stripOf(card)!
    expect(strip.querySelector<HTMLElement>('button[data-link-kind="file"]')!.title).toBe('Copy path: /Users/s/docs/spec.md')

    click(strip.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(writeText).toHaveBeenCalledWith('/Users/s/docs/spec.md')
    expect(status()).toBe('Copied the path. Files open only in Agent Inbox’s own window.')
    expect(clickPrevented(strip.querySelector('a[data-link-kind="web"]')!)).toBe(false)
  })
})

describe('links are never attention (issue #300)', () => {
  it.each([
    ['without links', 'nothing to open here'],
    ['with links', 'see #301, PR #284, https://example.com/x and /Users/s/a.md'],
  ])('the badge, tabs and queue read the same %s', async (_name, text) => {
    db = freshDb()
    seed(db, { title: `Decide: ${text}`, detail: text, context: text })
    advanceClock()
    insertItem(db, { ...SCOPE, kind: 'note', title: text, detail: text })
    upsertBoard(db, {
      ...SCOPE, title: 'Plan',
      rows: [{ label: 'Row', status: 'blocked', note: text, next_step: 'Do it', action_owner: 'task', impact: text }],
    })
    await bootApp(db)
    await showInbox()
    expect([badgeCount(), tabCount('dashboard'), tabCount('find'), document.querySelectorAll('#needsYouList .nrow[data-card-id]').length])
      .toEqual([2, '2', '1', 2])
  })

  it('no attention module reads links', () => {
    const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
    for (const file of ['public/attention.js', 'public/badge.js', 'public/card.js', 'public/relay.js', 'electron/reply-watch.cjs']) {
      const code = readFileSync(join(repo, file), 'utf8')
      expect(code, file).not.toMatch(/link-strip|links\.js|link-open|data-link/)
    }
  })
})

// Issue #324: repo-relative paths link only in a card whose item (or plan)
// recorded its repository's folder; main opens them with that folder, and
// where the folder does not have the file the click shows its nearest folder.
describe('repo-relative paths (issue #324)', () => {
  const ROOT = '/Users/s/Development/agent-inbox'
  const SPEC = 'docs/superpowers/specs/spec.md'
  const REL_DETAIL = `Spec at ${SPEC}:12; code in public/app.js:7491. Not and/or, not v1.6/v1.7.`
  const seedRel = (d: Database.Database, over: Record<string, unknown> = {}) =>
    insertItem(d, { ...SCOPE, kind: 'question', title: 'Review the spec', detail: REL_DETAIL, repo_root: ROOT, ...over })
  const inlineSpec = (card: HTMLElement) => card.querySelector<HTMLElement>('.card-tldr-body .file-link')!
  const stripSpec = (card: HTMLElement) => stripOf(card)!.querySelector<HTMLElement>('button[data-link-kind="file"]')!

  it('link inline and in the strip with their folder, and title the full path', async () => {
    bridge()
    db = freshDb()
    const card = await openInspector(db, seedRel(db))
    const inline = inlineSpec(card)
    expect([inline.textContent, inline.dataset.linkPath, inline.dataset.linkRoot, inline.title])
      .toEqual([`${SPEC}:12`, SPEC, ROOT, `${ROOT}/${SPEC}:12`])
    expect(inline.hasAttribute('href')).toBe(false)
    expect(card.querySelectorAll('.card-tldr-body [data-link-kind]')).toHaveLength(2)
    expect(chips(card)).toEqual(['File spec.md:12', 'File app.js:7491'])
    expect([stripSpec(card).dataset.linkPath, stripSpec(card).dataset.linkRoot, stripSpec(card).title]).toEqual([SPEC, ROOT, `${ROOT}/${SPEC}:12`])
  })

  it('stay plain text, as before, in a card that recorded no folder', async () => {
    db = freshDb()
    const card = await openInspector(db, seedRel(db, { repo_root: null }))
    expect(card.querySelector('.card-tldr-body')!.textContent).toContain(`${SPEC}:12`)
    expect(card.querySelectorAll('[data-link-kind="file"]')).toHaveLength(0)
    expect(stripOf(card)).toBeNull()
  })

  it('open through main with the folder beside the path, and say so when the file points outside it', async () => {
    const open = bridge(async () => ({ ok: true, action: 'opened' }))
    const writeText = clipboard()
    db = freshDb()
    const id = seedRel(db)
    const card = await openInspector(db, id)
    click(inlineSpec(card))
    await settle()
    expect(fileCalls(open)).toEqual([[{ kind: 'file', path: SPEC, root: ROOT, reveal: false }]])
    expect(status()).toBe('')

    open.mockImplementation(async () => ({ ok: false, reason: 'outside' }))
    click(stripSpec(cardOf(id)!))
    await settle()
    expect(status()).toBe(`Not opened: ${SPEC} points outside its repository.`)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('show the nearest folder inside the repository when it does not have the file, and copy nothing', async () => {
    const open = bridge(async () => ({ ok: true, action: 'revealed', reason: 'missing', folder: 'superpowers' }))
    const writeText = clipboard()
    db = freshDb()
    const id = seedRel(db)
    const card = await openInspector(db, id)
    const inline = inlineSpec(card)
    inline.focus()
    inline.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(fileCalls(open)).toEqual([[{ kind: 'file', path: SPEC, root: ROOT, reveal: false }]])
    expect(status()).toMatch(/^spec\.md isn’t there; showing superpowers in .+\.$/)

    // the chip's Reveal is the same request, revealing, and answers the same way
    click(stripOf(cardOf(id))!.querySelector('[data-link-action="reveal"]'))
    await settle()
    expect(fileCalls(open).at(-1)).toEqual([{ kind: 'file', path: SPEC, root: ROOT, reveal: true }])

    // with not even the repository's folder left, it says so
    open.mockImplementation(async () => ({ ok: false, reason: 'missing' }))
    click(stripSpec(cardOf(id)!))
    await settle()
    expect(status()).toBe(`Not found in agent-inbox: ${SPEC}`)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('Copy path, a browser and a viewer the app does not own copy the full path', async () => {
    const writeText = clipboard()
    db = freshDb()
    const id = seedRel(db)

    // the desktop app's own viewer: the chip's Copy path
    const owned = bridge()
    await openInspector(db, id)
    click(stripOf(cardOf(id))!.querySelector('[data-link-action="copy"]'))
    await settle()
    expect(writeText).toHaveBeenLastCalledWith(`${ROOT}/${SPEC}`)
    expect(fileCalls(owned)).toEqual([])

    // a viewer the app does not own: never asks main, copies, and says why
    const unowned = bridge(undefined, { files: false })
    click(document.getElementById('gear'))
    await settle()
    click(document.getElementById('gear'))
    await settle()
    await pollTick()
    expect(stripSpec(cardOf(id)!).title).toBe(`Copy path: ${ROOT}/${SPEC}`)
    click(stripSpec(cardOf(id)!))
    await settle()
    expect(writeText).toHaveBeenLastCalledWith(`${ROOT}/${SPEC}`)
    expect(status()).toBe('Copied the path. Files open only in Agent Inbox’s own window.')
    expect(fileCalls(unowned)).toEqual([])
  })

  it('in a browser, copy the full path and say why', async () => {
    const writeText = clipboard()
    db = freshDb()
    const card = await openInspector(db, seedRel(db))
    expect(inlineSpec(card).title).toBe(`Copy path: ${ROOT}/${SPEC}`)
    click(inlineSpec(card))
    await settle()
    expect(writeText).toHaveBeenCalledWith(`${ROOT}/${SPEC}`)
    expect(status()).toBe('Copied the path. Files open only in Agent Inbox’s own window.')
  })

  // Review of #330: one open card whose text held such a shape kept the main
  // thread busy for seconds on every render, and the poll renders every 3 s.
  it('render a card holding hostile path and URL shapes, open and through a poll, without stalling', async () => {
    bridge()
    db = freshDb()
    const slashes = '/'.repeat(40_000)
    const context = `See docs/${'A'.repeat(40_000)}.1:5, /Users/s${slashes}x.md and https://example.com${slashes}x`
    const started = performance.now()
    const id = seedRel(db, { context })
    await openInspector(db, id)
    await pollTick()
    const elapsed = performance.now() - started
    expect(chips(cardOf(id))).toEqual(['File spec.md:12', 'File app.js:7491', 'File x.md', 'Web example.com/…/x'])
    expect(elapsed).toBeLessThan(3_000)
  })

  it('read a plan row against its plan’s folder', async () => {
    const open = bridge(async () => ({ ok: true, action: 'opened' }))
    db = freshDb()
    upsertBoard(db, {
      ...SCOPE, title: 'Links plan', repoRoot: ROOT,
      rows: [{ label: 'Draft the spec', status: 'tracked', note: `Draft in ${SPEC}` }],
    })
    await bootApp(db)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .board-row')))
    await settle()
    const panel = document.querySelector<HTMLElement>('#boards .row-panel')!
    expect(chips(panel)).toEqual(['File spec.md'])
    click(panel.querySelector('.card-links button[data-link-kind="file"]'))
    await settle()
    expect(fileCalls(open)).toEqual([[{ kind: 'file', path: SPEC, root: ROOT, reveal: false }]])
  })

  it.each([
    ['without a folder', null],
    ['with a folder', ROOT],
  ])('never reach attention: the badge, tabs and queue read the same %s', async (_name, root) => {
    db = freshDb()
    const text = `see ${SPEC}:12 and public/app.js`
    seedRel(db, { title: `Decide: ${text}`, detail: text, context: text, repo_root: root })
    advanceClock()
    insertItem(db, { ...SCOPE, kind: 'note', title: text, detail: text, repo_root: root })
    upsertBoard(db, {
      ...SCOPE, title: 'Plan', repoRoot: root,
      rows: [{ label: 'Row', status: 'blocked', note: text, next_step: 'Do it', action_owner: 'task', impact: text }],
    })
    await bootApp(db)
    await showInbox()
    expect([badgeCount(), tabCount('dashboard'), tabCount('find'), document.querySelectorAll('#needsYouList .nrow[data-card-id]').length])
      .toEqual([2, '2', '1', 2])
  })
})

// Issue #588: a bare #N on a plan row reads against the row's own issue link,
// so a row linked to another repository links there, inline and in the strip.
describe('a plan row linked to another repository (issue #588)', () => {
  const OTHER = 'octo/other'
  const NOTE = 'Merged as PR #585, then #586; see shariqh/agent-inbox#12 and docs/spec.md'

  async function openRowPanel(d: Database.Database): Promise<HTMLElement> {
    await bootApp(d)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .board-row')))
    await settle()
    return document.querySelector<HTMLElement>('#boards .row-panel')!
  }
  const hrefs = (root: ParentNode) => [...root.querySelectorAll<HTMLAnchorElement>('a[data-link-kind="pr"], a[data-link-kind="issue"]')].map((a) => a.href)

  it('links its #N inline and in the strip to the row’s repository, and a written owner/name#N still to its own', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...SCOPE, title: 'Links plan', repoRoot: '/Users/s/Development/agent-inbox',
      rows: [{ label: 'Land the fix', status: 'tracked', note: NOTE, issue: { repo: OTHER, number: 585 } }],
    })
    const panel = await openRowPanel(db)
    expect(hrefs(panel.querySelector('.card-tldr-body')!)).toEqual([
      'https://github.com/octo/other/pull/585',
      'https://github.com/octo/other/issues/586',
      'https://github.com/shariqh/agent-inbox/issues/12',
    ])
    // repo-relative paths belong to the plan's folder, not the other repository's
    expect(panel.querySelectorAll('[data-link-kind="file"]')).toHaveLength(0)
    expect(hrefs(stripOf(panel)!)).toEqual([
      'https://github.com/octo/other/issues/585',
      'https://github.com/octo/other/issues/586',
      'https://github.com/shariqh/agent-inbox/issues/12',
    ])
    expect(chips(panel)).toEqual(['Issue #585', 'Issue #586', 'Issue shariqh/agent-inbox#12'])
  })

  it('reads a row with no link of its own against the plan’s repository, folder included', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...SCOPE, title: 'Links plan', repoRoot: '/Users/s/Development/agent-inbox',
      rows: [{ label: 'Land the fix', status: 'tracked', note: 'PR #585 and docs/spec.md' }],
    })
    const panel = await openRowPanel(db)
    expect(hrefs(panel.querySelector('.card-tldr-body')!)).toEqual(['https://github.com/shariqh/agent-inbox/pull/585'])
    expect(panel.querySelectorAll('.card-tldr-body [data-link-kind="file"]')).toHaveLength(1)
  })
  // The Inbox is where the bug was seen: a blocked row reaches it through the
  // Needs-you card (title and inline card) and its option details.
  it('reads a blocked row in the Inbox against the row’s repository, title, card and option detail', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...SCOPE, title: 'Links plan', repoRoot: '/Users/s/Development/agent-inbox',
      rows: [{
        label: 'Land the fix', status: 'blocked', issue: { repo: OTHER, number: 585 },
        note: 'Merged as PR #585', next_step: 'Approve PR #585', action_owner: 'approval', impact: 'Blocks #586',
        options: [{ label: 'Merge', detail: 'Squash PR #585', recommended: true }, { label: 'Hold', detail: 'Wait on #586' }],
      }],
    })
    await bootApp(db)
    await showInbox()
    const entry = document.querySelector<HTMLElement>('#needsYouList .nrow[data-card-id]')!
    click(entry)
    await settle()
    const card = entry.querySelector<HTMLElement>('.nrow-card')!
    const inline = [...card.querySelectorAll<HTMLAnchorElement>('a[data-link-kind="pr"], a[data-link-kind="issue"]')].map((a) => a.href)
    expect(inline.length).toBeGreaterThan(0)
    for (const href of inline) expect(href.startsWith('https://github.com/octo/other/')).toBe(true)
    // the title, the inline row card (impact) and the option details each link there
    expect(card.querySelector('.card-title a')?.getAttribute('href')).toBe('https://github.com/octo/other/pull/585')
    expect([...card.querySelectorAll<HTMLAnchorElement>('a')].map((a) => a.href)).not.toContain('https://github.com/shariqh/agent-inbox/pull/585')
    expect([...card.querySelectorAll<HTMLAnchorElement>('.opt-detail a')].map((a) => a.href)).toEqual([
      'https://github.com/octo/other/pull/585',
      'https://github.com/octo/other/issues/586',
    ])
  })
  // The heading and outcome of the triage card, and the other row call sites,
  // are not all reachable from one card: pin that none reads a row without it.
  it('never builds a row’s text context from the plan alone', () => {
    const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../public/app.js'), 'utf8')
    const calls = [...app.matchAll(/textContext\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)].map((m) => (m[1] ?? '').trim())
    expect(calls).not.toContain('b')
    expect(calls).not.toContain('entry.board')
    expect(calls.filter((c) => c === 'b, r')).toHaveLength(7)
    expect(calls).toContain('entry.board, entry.row')
  })
})

// #634, #645: in another Mac's Inbox (the hub's page in this app's sealed view), main says files open here
// as copies; a click on a listed file's chip or inline link then opens its copy, with no separate button
describe('a card’s files in another Mac’s Inbox (issue #634)', () => {
  function hubDesk(files = true) {
    const openFile = vi.fn(async (_request: unknown): Promise<unknown> => ({ ok: true }))
    const desk = {
      available: async () => ({ open: false }),
      open: vi.fn(),
      connection: async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '2.16.0' }),
      onConnection: () => () => {},
      retry: async () => ({ ok: false }),
      filesAvailable: vi.fn(async () => ({ files })),
      openFile,
    }
    Object.defineProperty(window, 'agentInboxDesk', { configurable: true, value: desk })
    return desk
  }
  afterEach(() => { Reflect.deleteProperty(window, 'agentInboxDesk') })

  it('opens a listed file of an item from its chip or its inline link, keeps Copy path, and sends the item and the path', async () => {
    const desk = hubDesk()
    db = freshDb()
    const id = seed(db, { detail: 'Spec at /Users/s/docs/spec.md:12, the script at /Users/s/bin/run.sh' })
    const card = await openInspector(db, id)
    await pollTick()
    await settle()
    const strip = stripOf(cardOf(id) ?? card)!
    const chipsOpen = [...strip.querySelectorAll<HTMLButtonElement>('button[data-hub-file-kind]')]
    expect(chipsOpen.map((chip) => chip.dataset.linkPath)).toEqual(['/Users/s/docs/spec.md', '~/notes/plan.md'])
    expect(chipsOpen.map((chip) => chip.title)).toEqual(['Open a copy on this Mac: /Users/s/docs/spec.md', 'Open a copy on this Mac: ~/notes/plan.md'])
    expect(strip.querySelectorAll('[data-link-action="copy"]')).toHaveLength(3)
    // the script's chip only copies: it reads as plain text, keeps its group, and no line is printed beside it
    expect(strip.querySelector('.hub-file-only, .hub-file-note, .hub-file')).toBeNull()
    expect(strip.textContent).not.toContain('This file opens only on the other Mac.')
    expect([...strip.querySelectorAll<HTMLButtonElement>('button.hub-file-plain')].map((chip) => chip.dataset.linkPath)).toEqual(['/Users/s/bin/run.sh'])
    expect(document.querySelector('[data-hub-file-open]')).toBeNull()
    click(chipsOpen[0]!)
    await settle()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id, path: '/Users/s/docs/spec.md' }]])
    expect(document.getElementById('linkOpenStatus')?.textContent).toBe('Opened a copy on this Mac.')
    // the same file inline, in the card's text
    const inline = [...(cardOf(id) ?? card).querySelectorAll<HTMLElement>('a.file-link[data-hub-file-kind]')]
    expect(inline.map((link) => link.dataset.linkPath)).toContain('/Users/s/docs/spec.md')
    expect(inline.every((link) => link.dataset.hubFileId === id && link.title.startsWith('Open a copy on this Mac: '))).toBe(true)
    // the unlisted script keeps its inline link as it was
    const script = [...(cardOf(id) ?? card).querySelectorAll<HTMLElement>('a.file-link')].find((link) => link.dataset.linkPath === '/Users/s/bin/run.sh')!
    expect(script.hasAttribute('data-hub-file-kind')).toBe(false)
    desk.openFile.mockClear()
    click(inline.find((link) => link.dataset.linkPath === '/Users/s/docs/spec.md')!)
    await settle()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id, path: '/Users/s/docs/spec.md' }]])
  })

  it('sends a plan row as the entity for its own file', async () => {
    const desk = hubDesk()
    db = freshDb()
    upsertBoard(db, { ...SCOPE, title: 'Links plan', rows: [{ label: 'Draft the spec', status: 'tracked', note: 'Draft in /Users/s/docs/draft.md' }] })
    await bootApp(db)
    await pollTick()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .board-row')))
    await settle()
    const open = document.querySelector<HTMLButtonElement>('#boards .row-panel button[data-hub-file-kind]')!
    expect(open.dataset.hubFileKind).toBe('row')
    click(open)
    await settle()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'row', id: open.dataset.hubFileId, path: '/Users/s/docs/draft.md' }]])
    expect(open.dataset.hubFileId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('opens a repo-relative file by the path it names in the card\'s folder, from its chip and its inline link', async () => {
    const desk = hubDesk()
    db = freshDb()
    const root = '/Users/s/Development/agent-inbox'
    const id = seed(db, { detail: 'Spec at docs/spec.md:12', context: 'nothing else', repo_root: root })
    const card = await openInspector(db, id)
    await pollTick()
    await settle()
    const strip = stripOf(cardOf(id) ?? card)!
    const chip = strip.querySelector<HTMLButtonElement>('button[data-hub-file-kind]')!
    expect([chip.dataset.linkPath, chip.dataset.linkRoot, chip.title]).toEqual(['docs/spec.md', root, `Open a copy on this Mac: ${root}/docs/spec.md`])
    expect(strip.querySelector<HTMLElement>('[data-link-action="copy"]')?.dataset.linkRoot).toBe(root)
    click(chip)
    await settle()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id, path: `${root}/docs/spec.md` }]])
    desk.openFile.mockClear()
    const inline = (cardOf(id) ?? card).querySelector<HTMLElement>('a.file-link[data-hub-file-kind]')!
    expect(inline.dataset.linkPath).toBe('docs/spec.md')
    click(inline)
    await settle()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id, path: `${root}/docs/spec.md` }]])
  })

  // the session panel's strip also holds files its plan's own text names, which belong to no item or row
  it('draws a file only the plan\'s own text names, in the session panel\'s strip, as the plain group that only copies', async () => {
    const desk = hubDesk()
    db = freshDb()
    const session = 'mine'
    upsertBoard(db, { ...SCOPE, title: 'Release /Users/s/notes/plan.md', session, rows: [{ label: 'Ship it', status: 'tracked' }] })
    upsertActivity(db, { ...SCOPE, session, doing: 'Shipping', idle: false })
    recordActivityCall(db, session)
    insertItem(db, { ...SCOPE, kind: 'question', title: 'Which spec?', session, detail: 'See /Users/s/docs/spec.md now' })
    await bootApp(db)
    await pollTick()
    await settle()
    click(document.querySelector(`#dashboard [data-session-card="session:${session}"] .sc-doing`))
    await settle()
    const strip = document.querySelector<HTMLElement>('#dashboard .dash-focus .dash-focus-links')!
    const plan = strip.querySelector<HTMLButtonElement>('button[data-link-kind="file"][data-link-path="/Users/s/notes/plan.md"]')!
    expect(plan.classList.contains('hub-file-plain')).toBe(true)
    expect(plan.hasAttribute('data-hub-file-kind')).toBe(false)
    expect(plan.title).toBe('Copy path: /Users/s/notes/plan.md')
    expect(plan.closest('.link-file[role="group"]')?.querySelector('[data-link-action="copy"]')).not.toBeNull()
    // the ask's own file still opens
    const spec = strip.querySelector<HTMLButtonElement>('button[data-link-kind="file"][data-link-path="/Users/s/docs/spec.md"]')!
    expect(spec.dataset.hubFileKind).toBe('item')
    expect(spec.classList.contains('hub-file-plain')).toBe(false)
    const writeText = clipboard()
    click(plan)
    await settle()
    expect(writeText).toHaveBeenCalledWith('/Users/s/notes/plan.md')
    expect(status()).toBe('Copied the path. This file opens only on the other Mac.')
    expect(desk.openFile).not.toHaveBeenCalled()
  })

  it('offers nothing where main does not say files open here', async () => {
    hubDesk(false)
    db = freshDb()
    const id = seed(db)
    const card = await openInspector(db, id)
    await pollTick()
    await settle()
    expect((cardOf(id) ?? card).querySelector('[data-hub-file-kind], [data-hub-file-id], .hub-file-only, .hub-file-plain')).toBeNull()
  })

  it('puts Open the shared copy before Copy path in a file’s group, and the chip still opens its copy', async () => {
    const desk = hubDesk()
    db = freshDb()
    const id = seed(db)
    recordSharedCards(db, [{ kind: 'item', id, project: 'alpha', links: [{ path: '/Users/s/docs/spec.md', real_path: '/Users/s/docs/spec.md' }] }], new Date().toISOString())
    updateSharedCopy(db, '/Users/s/docs/spec.md', 'waiting', { state: 'shared', link: 'https://drive.google.com/file/d/f1/view' })
    await openInspector(db, id)
    await pollTick()
    await settle()
    const action = stripOf(cardOf(id))!.querySelector<HTMLAnchorElement>('a.link-shared')!
    expect([...action.parentElement!.children].map((el) => (el as HTMLElement).dataset.linkAction ?? el.className))
      .toEqual(['src-chip tone-link', 'link-file-action link-shared', 'copy'])
    click(action.parentElement!.querySelector('button[data-hub-file-kind]'))
    await settle()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id, path: '/Users/s/docs/spec.md' }]])
  })
})

// The shared location: a file whose copy has a link gets one more small action, "Open the shared copy",
// an ordinary web link; the chip's own press is unchanged everywhere. The page reads the links from the
// real GET /api/shared-location/files, answering what the store holds.
describe('the shared copy of a card’s file', () => {
  const LINK = 'https://drive.google.com/file/d/f1/view'
  function share(d: Database.Database, id: string, path: string, link: string | null) {
    recordSharedCards(d, [{ kind: 'item', id, project: 'alpha', links: [{ path, real_path: path }] }], new Date().toISOString())
    if (link !== null) updateSharedCopy(d, path, 'waiting', { state: 'shared', link })
  }
  const shared = (root: ParentNode) => [...root.querySelectorAll<HTMLAnchorElement>('a.link-shared')]
  async function cardWithShared(over: { link?: string; desk?: boolean } = {}) {
    db = freshDb()
    const id = seed(db)
    share(db, id, '/Users/s/docs/spec.md', over.link ?? LINK)
    await openInspector(db, id)
    await pollTick()
    await settle()
    return id
  }

  it('in a browser: the chip and the action as one group, the action a plain web link; the chip still copies; inline too', async () => {
    const writeText = clipboard()
    const id = await cardWithShared()
    const strip = stripOf(cardOf(id))!
    const [action] = shared(strip)
    expect(shared(strip)).toHaveLength(1)
    expect([action!.getAttribute('href'), action!.target, action!.rel, action!.dataset.linkKind, action!.title, action!.getAttribute('aria-label')])
      .toEqual([LINK, '_blank', 'noopener noreferrer', 'web', 'Open the shared copy', 'Open the shared copy: spec.md:12'])
    const group = action!.parentElement!
    expect([group.className, group.getAttribute('role'), group.getAttribute('aria-label')]).toEqual(['link-file', 'group', 'File spec.md:12'])
    expect([...group.children].map((el) => el.className)).toEqual(['src-chip tone-link', 'link-file-action link-shared'])
    // the file nothing copied keeps its plain chip
    expect(strip.querySelectorAll('.link-file')).toHaveLength(1)
    click(group.querySelector('button[data-link-kind="file"]'))
    await settle()
    expect(writeText).toHaveBeenCalledWith('/Users/s/docs/spec.md')
    const inline = [...cardOf(id)!.querySelectorAll<HTMLElement>('a.file-link')].find((link) => link.dataset.linkPath === '/Users/s/docs/spec.md')!
    const after = inline.nextElementSibling as HTMLAnchorElement
    expect([after.className, after.getAttribute('href'), after.dataset.linkKind, after.title]).toEqual(['link-shared-inline', LINK, 'web', 'Open the shared copy'])
    expect(cardOf(id)!.querySelectorAll('a.link-shared-inline')).toHaveLength(1)
  })

  it('in the desktop app it follows Copy path', async () => {
    bridge()
    const id = await cardWithShared()
    const group = shared(stripOf(cardOf(id))!)[0]!.parentElement!
    expect([...group.children].map((el) => (el as HTMLElement).dataset.linkAction ?? el.className)).toEqual(['src-chip tone-link', 'reveal', 'copy', 'link-file-action link-shared'])
  })

  it('draws nothing for a link that is not http(s)', async () => {
    await cardWithShared({ link: 'javascript:alert(1)' })
    expect(document.querySelector('a.link-shared, a.link-shared-inline, [href^="javascript"]')).toBeNull()
  })

  it('draws nothing for a copy with no link yet', async () => {
    db = freshDb()
    const id = seed(db)
    share(db, id, '/Users/s/docs/spec.md', null)
    await openInspector(db, id)
    await pollTick()
    expect(document.querySelector('a.link-shared, a.link-shared-inline')).toBeNull()
  })

  it('on the dashboard\'s focus card, the strip of the session\'s asks offers the file\'s copy', async () => {
    db = freshDb()
    const session = 'mine'
    upsertBoard(db, { ...SCOPE, title: 'Release', session, rows: [{ label: 'Ship it', status: 'tracked' }] })
    upsertActivity(db, { ...SCOPE, session, doing: 'Shipping', idle: false })
    recordActivityCall(db, session)
    const id = insertItem(db, { ...SCOPE, kind: 'question', title: 'Which spec?', session, detail: 'See /Users/s/docs/spec.md now' })
    share(db, id, '/Users/s/docs/spec.md', LINK)
    await bootApp(db)
    await pollTick()
    await settle()
    click(document.querySelector(`#dashboard [data-session-card="session:${session}"] .sc-doing`))
    await settle()
    const strip = document.querySelector<HTMLElement>('#dashboard .dash-focus .dash-focus-links')!
    const actions = shared(strip)
    expect(actions.map((a) => [a.getAttribute('href'), a.target, a.rel, a.dataset.linkKind, a.title])).toEqual([[LINK, '_blank', 'noopener noreferrer', 'web', 'Open the shared copy']])
    expect(actions[0]!.parentElement!.className).toBe('link-file')
  })

  it('on a Find row it appears when the copy\'s link is made after the row is open, with no other change', async () => {
    db = freshDb()
    const id = seed(db, { kind: 'note', title: 'Spec today', detail: 'The spec is at /Users/s/docs/spec.md' })
    share(db, id, '/Users/s/docs/spec.md', null)
    await bootApp(db)
    await pollTick()
    const open = await openOnFind(id)
    expect(open.querySelector('a.link-shared, a.link-shared-inline')).toBeNull()
    updateSharedCopy(db, '/Users/s/docs/spec.md', 'waiting', { state: 'shared', link: LINK })
    await pollTick()
    await settle()
    expect([...document.querySelectorAll('#find a.link-shared')].map((a) => a.getAttribute('href'))).toEqual([LINK])
  })

  it('is keyed by the path the card\'s text names joined to the card\'s folder, and by the card that names it', async () => {
    db = freshDb()
    const a = insertItem(db, { ...SCOPE, kind: 'question', title: 'A', detail: 'Spec at docs/spec.md:12', context: 'nothing', repo_root: '/Users/s/Development/agent-inbox' })
    const b = insertItem(db, { ...SCOPE, kind: 'question', title: 'B', detail: 'Spec at docs/spec.md:12', context: 'nothing', repo_root: '/Users/s/Development/other' })
    share(db, a, '/Users/s/Development/agent-inbox/docs/spec.md', LINK)
    await bootApp(db)
    await showInbox()
    click(row(a))
    await settle()
    await pollTick()
    await settle()
    expect(shared(stripOf(cardOf(a))!)).toHaveLength(1)
    expect(cardOf(a)!.querySelectorAll('a.link-shared-inline')).toHaveLength(1)
    click(row(b))
    await settle()
    await pollTick()
    await settle()
    expect(cardOf(b)!.querySelectorAll('a.link-shared, a.link-shared-inline')).toHaveLength(0)
  })

  it('a plan row\'s file is keyed by the row', async () => {
    db = freshDb()
    upsertBoard(db, { ...SCOPE, title: 'Links plan', rows: [{ label: 'Draft the spec', status: 'tracked', note: 'Draft in /Users/s/docs/draft.md' }] })
    const rowId = (db.prepare('SELECT id FROM board_rows').get() as { id: string }).id
    recordSharedCards(db, [{ kind: 'row', id: rowId, project: 'alpha', links: [{ path: '/Users/s/docs/draft.md', real_path: '/Users/s/docs/draft.md' }] }], new Date().toISOString())
    updateSharedCopy(db, '/Users/s/docs/draft.md', 'waiting', { state: 'shared', link: LINK })
    await bootApp(db)
    await pollTick()
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => document.querySelector('#boards .board-row')))
    await settle()
    expect([...document.querySelectorAll('#boards .row-panel a.link-shared')].map((a) => a.getAttribute('href'))).toEqual([LINK])
  })
})
