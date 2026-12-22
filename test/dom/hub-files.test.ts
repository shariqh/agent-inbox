// @vitest-environment jsdom
// test/dom/hub-files.test.ts — #634, #645: public/hub-files.js, a card's file opened as a copy on the Mac
// that shows another Mac's Inbox. It asks `agentInboxDesk.filesAvailable()` once and again on each
// connection change; where main says yes, a listed file's chip and its inline link carry the entity and
// say "Open a copy on this Mac: <path>" in their title; any other file's chip reads as plain text, and a
// press on it copies the path and says why it stays on the other Mac; one click (public/link-open.js, the one click handler) sends
// `{ kind, id, path }` and nothing else, and what the person is told is said in the status region. The
// bridge is a stub of electron/remote-preload.cjs's; nothing opens.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HUB_FILE_EXTENSIONS, HUB_FILE_FALLBACK, HUB_FILE_REFUSALS, ONLY_THERE, OPEN_COPY, hubFileCopyReason, hubFileEntity, hubFileGroupHtml, hubFileLinkAttrs, hubFileListed,
  hubFileRefusal, hubFileWords, installHubFiles,
} from '../../public/hub-files.js'
import { initLinkOpening } from '../../public/link-open.js'
import { fileLinkHtml, linkStripHtml } from '../../public/source.js'
import { renderStructuredText } from '../../public/structured-text.js'

const ITEM = { id: '6f1c2d3e-4a5b-4c6d-8e7f-001122334455', kind: 'note', title: 'Read the spec' }
const ROW = { id: 'r1', label: 'one', status: 'tracked' }
const SPEC = { kind: 'file' as const, key: 'file:/Users/owner/docs/spec.md', path: '/Users/owner/docs/spec.md', label: 'spec.md', title: '/Users/owner/docs/spec.md', own: false }
const SCRIPT = { ...SPEC, key: 'file:/Users/owner/run.sh', path: '/Users/owner/run.sh', label: 'run.sh', title: '/Users/owner/run.sh' }
// a repo-relative file (#324): asked for by the path it names in its card's folder
const REPO_ROOT = '/Users/owner/repo'
const JOINED = '/Users/owner/repo/docs/spec.md'
const REL = { ...SPEC, key: `file:${JOINED}`, path: 'docs/spec.md', root: REPO_ROOT, title: JOINED }

function hubDesk(files = true) {
  let listener: ((value: unknown) => void) | null = null
  const desk = {
    answer: { files } as unknown,
    available: vi.fn(async () => ({ open: false })),
    open: vi.fn(),
    filesAvailable: vi.fn(async () => desk.answer),
    openFile: vi.fn(async (_request: { kind: string; id: string; path: string }): Promise<unknown> => ({ ok: true })),
    onConnection: vi.fn((callback: (value: unknown) => void) => { listener = callback; return () => { listener = null } }),
    emit: () => listener?.({ mode: 'hub', label: 'studio', state: 'online', version: '2.16.0' }),
  }
  return desk
}

// what app.js passes linkStripHtml: the group for one entity, or null
const groupFor = (entity: { kind: string; id: string } | null) => (link: { path?: string; label: string }, parts: { chip: (attrs?: string, title?: string | null) => string; copy: string }) =>
  (entity ? hubFileGroupHtml({ ...parts, link: link as { path: string; label: string }, entity }) : null)

// what app.js's textContext hands the text renderer for the item or row that owns it
const ownedBy = (entity: { kind: string; id: string } | null) => (entity ? (path: string) => hubFileLinkAttrs(path, entity) : null)

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.replaceChildren()
})
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('the words and the rules', () => {
  it('has one plain sentence per refusal main can answer, and a fallback for anything else', () => {
    expect(Object.keys(HUB_FILE_REFUSALS).sort()).toEqual(
      ['busy', 'no_gesture', 'not_a_document', 'not_found', 'not_linked', 'old_hub', 'open_failed', 'refused', 'too_large', 'unreachable', 'unreadable'],
    )
    // the update idea for an older hub, in a sentence of its own
    expect(HUB_FILE_REFUSALS.old_hub).toContain('Check for Updates')
    expect(HUB_FILE_REFUSALS.refused).not.toContain('Check for Updates')
    for (const reason of ['failed', 'unavailable', 'bad_request', 'toString', '__proto__', undefined, 7]) expect(hubFileRefusal(reason)).toBe(HUB_FILE_FALLBACK)
    expect(hubFileRefusal('too_large')).toBe(HUB_FILE_REFUSALS.too_large)
    // #645: the press is now a click on the file itself
    expect(HUB_FILE_REFUSALS.no_gesture).toBe('Click the file again.')
    expect(HUB_FILE_REFUSALS.busy).toBe('One moment: a file was just opened.')
    expect(OPEN_COPY).toBe('Open a copy on this Mac')
    expect(ONLY_THERE).toBe('This file opens only on the other Mac.')
  })

  // Said after "Copied the path." when a press on a file link that cannot open copies its path instead.
  it.each([
    ['a hidden file', '~/.config/gh/hosts.yml', 'Hidden files stay on the other Mac.'],
    ['a hidden folder that also holds a script', '/Users/owner/.local/bin/tool', 'Hidden files stay on the other Mac.'],
    ['a climbing segment', '/Users/owner/../etc/x.md', 'Hidden files stay on the other Mac.'],
    ['a system file', '/etc/hosts.txt', 'Apps and system files stay on the other Mac.'],
    // hidden is said first, even outside the allowed roots
    ['a hidden folder in a system folder', '/etc/.x/a.md', 'Hidden files stay on the other Mac.'],
    ['a hidden folder in an app folder', '/opt/.hidden/a.md', 'Hidden files stay on the other Mac.'],
    ['an app', '/Applications/QLMarkdown.app', 'Apps and system files stay on the other Mac.'],
    ['a volume', '/Volumes/Disk/a.md', 'Apps and system files stay on the other Mac.'],
    ['a Windows-form path', 'C:\\repo/docs/spec.md', 'Apps and system files stay on the other Mac.'],
    ['an app\'s settings', '~/Library/Application Support/SomeApp/config.json', 'Apps and system files stay on the other Mac.'],
    ['an app\'s container', '/Users/owner/Library/Containers/com.example/Data/settings.json', 'Apps and system files stay on the other Mac.'],
    ['a hidden file in an app\'s folder', '~/Library/Application Support/SomeApp/.token.json', 'Hidden files stay on the other Mac.'],
    ['a document in a cloud folder', '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', ONLY_THERE],
    ['a listed document', '/Users/owner/docs/spec.md', ONLY_THERE],
    ['a listed document under ~/', '~/notes/plan.md', ONLY_THERE],
    ['a script', '/Users/owner/run.sh', HUB_FILE_REFUSALS.not_a_document],
    ['a folder', '/Users/owner/docs/', HUB_FILE_REFUSALS.not_a_document],
    ['a name with no extension', '~/notes/Makefile', HUB_FILE_REFUSALS.not_a_document],
    ['an empty segment', '/Users//owner/a.md', HUB_FILE_REFUSALS.not_a_document],
    ['not a path', 7, HUB_FILE_REFUSALS.not_a_document],
  ])('says why %s only copies', (_name, path, reason) => {
    expect(hubFileCopyReason(path)).toBe(reason)
  })

  // A repo-relative link is judged on its joined path; the hub serves a joined path only when it starts with
  // `/`, so a listed file in a `~/` folder is "anything else", and the other reasons still come first.
  it.each([
    ['a listed file in a ~/ folder', 'docs/spec.md', '~/repo', HUB_FILE_REFUSALS.not_a_document],
    ['a hidden file in a ~/ folder', '.github/ci.yml', '~/repo', 'Hidden files stay on the other Mac.'],
    ['a listed file in a hidden ~/ folder', 'docs/spec.md', '~/.claude/worktrees/x', 'Hidden files stay on the other Mac.'],
    ['a listed file in an absolute folder', 'docs/spec.md', '/Users/owner/repo', ONLY_THERE],
    ['a listed file in a system folder', 'docs/spec.md', '/repo', 'Apps and system files stay on the other Mac.'],
    ['a listed file in an app\'s folder', 'docs/notes.md', '/Users/owner/Library/Application Support/SomeApp', 'Apps and system files stay on the other Mac.'],
  ])('says why a repo-relative link to %s only copies', (_name, path, root, reason) => {
    expect(hubFileCopyReason(path, root)).toBe(reason)
  })

  it('lists the same document types as the hub', () => {
    expect([...HUB_FILE_EXTENSIONS]).toEqual(['.md', '.markdown', '.txt', '.log', '.json', '.yaml', '.yml', '.csv', '.tsv', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp'])
  })

  it.each([
    ['/Users/owner/docs/spec.md', true], ['~/notes/a.TXT', true], ['/tmp/shot.png', true],
    ['/Users/owner/page.html', false], ['/Users/owner/icon.svg', false], ['/Users/owner/run.sh', false], ['/Users/owner/.md', false],
    ['docs/spec.md', false], ['', false], [7, false],
    // hidden files and folders stay on the other Mac, and so does a path the hub's form rule refuses
    ['~/.ssh/config.json', false], ['/Users/owner/.config/gh/hosts.yml', false], ['/Users/owner/repo/.env.json', false],
    ['/Users/owner/repo/.git/HEAD.txt', false], ['/Users/owner/../etc/x.md', false], ['/Users//owner/a.md', false], ['/Users/owner/a\u0007.md', false],
    // system locations stay on the other Mac
    ['/etc/hosts.txt', false], ['/private/etc/x.json', false], ['/Library/Logs/x.log', false], ['/var/log/system.log', false],
    ['/Applications/X.app/Contents/Info.json', false], ['/private/tmp/a.md', true], ['/var/folders/ab/T/a.md', true], ['/Volumes/Disk/a.md', false],
    // apps' settings under a home's Library stay there too; the cloud folders a sync app keeps there open
    ['~/Library/Application Support/SomeApp/config.json', false], ['/Users/owner/Library/Containers/com.example/Data/settings.json', false],
    ['~/library/application support/x.json', false], ['~/Library/notes.md', false],
    ['~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', true], ['~/Library/Mobile Documents/com~apple~CloudDocs/Notes/plan.md', true],
    ['/Users/owner/Documents/Library/a.md', true],
  ])('%s may open as a copy: %s', (path, expected) => {
    expect(hubFileListed(path)).toBe(expected)
  })

  it('names an item or a plan row by kind and id; a plan or anything else is nothing', () => {
    expect(hubFileEntity(ITEM)).toEqual({ kind: 'item', id: ITEM.id })
    expect(hubFileEntity(ROW)).toEqual({ kind: 'row', id: 'r1' })
    for (const other of [{ id: 'b1', title: 'Plan', rows: [] }, { ...ITEM, id: 'a/b' }, { ...ROW, id: '' }, null, 'x']) expect(hubFileEntity(other)).toBeNull()
  })
})

describe('a file chip in another Mac\'s Inbox', () => {
  const entity = { kind: 'item' as const, id: ITEM.id }
  const chipOf = () => document.querySelector<HTMLButtonElement>('button[data-link-kind="file"]')!

  it('carries the entity and says Open a copy on this Mac in its title, and keeps Copy path as it is', () => {
    document.body.innerHTML = linkStripHtml([SPEC], { copyFiles: true, hubFiles: groupFor(entity) })
    const chip = chipOf()
    expect(chip.dataset).toMatchObject({ hubFileKind: 'item', hubFileId: ITEM.id, linkKind: 'file', linkPath: SPEC.path })
    expect(chip.title).toBe(`${OPEN_COPY}: ${SPEC.path}`)
    const copy = document.querySelector('[data-link-action="copy"]')!
    expect(copy.getAttribute('data-link-path')).toBe(SPEC.path)
    expect(copy.getAttribute('title')).toBe('Copy path')
    expect(document.querySelector('[data-link-action="reveal"]')).toBeNull()
    // the separate button, its listener's marker and its note are gone
    expect(document.querySelector('[data-hub-file-open], .hub-file-open, .hub-file-note, [data-hub-file-path]')).toBeNull()
    expect(document.querySelector('.link-file')?.getAttribute('role')).toBe('group')
    expect(document.body.textContent).not.toContain(ONLY_THERE)
  })

  it('names a plan row by its kind', () => {
    document.body.innerHTML = linkStripHtml([SPEC], { copyFiles: true, hubFiles: groupFor({ kind: 'row', id: 'r1' }) })
    expect(chipOf().dataset).toMatchObject({ hubFileKind: 'row', hubFileId: 'r1' })
  })

  it('gives a hidden file its chip, read as plain text, and Copy path, with today\'s title, no entity and no line beside it', () => {
    const hidden = { ...SPEC, key: 'file:~/.config/gh/hosts.yml', path: '~/.config/gh/hosts.yml', label: 'hosts.yml', title: '~/.config/gh/hosts.yml' }
    document.body.innerHTML = linkStripHtml([hidden], { copyFiles: true, hubFiles: groupFor(entity) })
    expect(chipOf().hasAttribute('data-hub-file-kind')).toBe(false)
    expect(chipOf().hasAttribute('data-hub-file-id')).toBe(false)
    expect(chipOf().title).toBe(`Copy path: ${hidden.path}`)
    expect(chipOf().classList.contains('hub-file-plain')).toBe(true)
    expect(document.querySelector('.link-file[role="group"] [data-link-action="copy"]')).not.toBeNull()
    expect(document.querySelector('.hub-file-only, .hub-file-note, .hub-file')).toBeNull()
    expect(document.body.textContent).not.toContain(ONLY_THERE)
  })

  it('gives any other file its chip, read as plain text, and Copy path, never the entity and no line beside it', () => {
    document.body.innerHTML = linkStripHtml([SCRIPT, { ...REL, path: 'docs/run.sh', key: 'file:/Users/owner/repo/docs/run.sh' }], { copyFiles: true, hubFiles: groupFor(entity) })
    const chips = [...document.querySelectorAll<HTMLButtonElement>('button[data-link-kind="file"]')]
    expect(chips.map((chip) => chip.hasAttribute('data-hub-file-kind'))).toEqual([false, false])
    expect(chips.map((chip) => chip.title)).toEqual([`Copy path: ${SCRIPT.path}`, 'Copy path: /Users/owner/repo/docs/run.sh'])
    expect(chips.map((chip) => chip.classList.contains('hub-file-plain'))).toEqual([true, true])
    expect(chips.map((chip) => chip.className)).toEqual(['src-chip tone-link hub-file-plain', 'src-chip tone-link hub-file-plain'])
    expect(document.querySelectorAll('.link-file[role="group"] [data-link-action="copy"]')).toHaveLength(2)
    expect(document.querySelector('.hub-file-only, .hub-file-note, .hub-file')).toBeNull()
  })

  it('draws an app\'s settings under a home\'s Library as the plain chip, and a document in a cloud folder there as one that opens', () => {
    const settings = { ...SPEC, key: 'file:~/Library/Application Support/SomeApp/config.json', path: '~/Library/Application Support/SomeApp/config.json', label: 'config.json', title: '~/Library/Application Support/SomeApp/config.json' }
    const garden = { ...SPEC, key: 'file:~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', path: '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf', label: 'Garden plan.pdf', title: '~/Library/CloudStorage/Drive/My Drive/Garden plan.pdf' }
    document.body.innerHTML = linkStripHtml([settings, garden], { copyFiles: true, hubFiles: groupFor(entity) })
    const [plain, opens] = [...document.querySelectorAll<HTMLButtonElement>('button[data-link-kind="file"]')]
    expect(plain!.hasAttribute('data-hub-file-kind')).toBe(false)
    expect(plain!.classList.contains('hub-file-plain')).toBe(true)
    expect(plain!.title).toBe(`Copy path: ${settings.path}`)
    expect(opens!.dataset).toMatchObject({ hubFileKind: 'item', hubFileId: ITEM.id })
    expect(opens!.classList.contains('hub-file-plain')).toBe(false)
  })

  it('offers no open for a repo-relative file in a ~/ folder, which the hub does not serve', () => {
    const tilde = { ...REL, key: 'file:~/repo/docs/spec.md', root: '~/repo', title: '~/repo/docs/spec.md' }
    document.body.innerHTML = linkStripHtml([tilde], { copyFiles: true, hubFiles: groupFor(entity) })
    const chip = chipOf()
    expect(chip.hasAttribute('data-hub-file-kind')).toBe(false)
    expect(chip.hasAttribute('data-hub-file-id')).toBe(false)
    expect(chip.title).toBe('Copy path: ~/repo/docs/spec.md')
    expect(chip.classList.contains('hub-file-plain')).toBe(true)
    expect(chip.dataset).toMatchObject({ linkPath: 'docs/spec.md', linkRoot: '~/repo' })
    expect(document.querySelectorAll('.link-file[role="group"] [data-link-action="copy"]')).toHaveLength(1)
  })

  it('keeps the link look for a chip that opens', () => {
    document.body.innerHTML = linkStripHtml([SPEC, REL], { copyFiles: true, hubFiles: groupFor(entity) })
    expect([...document.querySelectorAll('button[data-link-kind="file"]')].map((chip) => chip.className)).toEqual(['src-chip tone-link', 'src-chip tone-link'])
  })

  it('gives a repo-relative listed file the entity, its group and the full path in its title, and keeps the path as written', () => {
    document.body.innerHTML = linkStripHtml([REL], { copyFiles: true, hubFiles: groupFor(entity) })
    const chip = chipOf()
    expect(chip.dataset).toMatchObject({ hubFileKind: 'item', hubFileId: ITEM.id, linkKind: 'file', linkPath: 'docs/spec.md', linkRoot: REPO_ROOT })
    expect(chip.title).toBe(`${OPEN_COPY}: ${JOINED}`)
    const copy = document.querySelector<HTMLElement>('[data-link-action="copy"]')!
    expect(copy.dataset).toMatchObject({ linkPath: 'docs/spec.md', linkRoot: REPO_ROOT })
    expect(document.querySelector('.link-file')?.getAttribute('role')).toBe('group')
    expect(document.body.textContent).not.toContain(ONLY_THERE)
  })

  it('keeps today\'s chip for a link with no entity, and without the option', () => {
    for (const html of [
      linkStripHtml([REL], { copyFiles: true, hubFiles: groupFor(null) }),
      linkStripHtml([SPEC], { copyFiles: true, hubFiles: groupFor(null) }),
      linkStripHtml([SPEC], { copyFiles: true }),
    ]) {
      document.body.innerHTML = html
      expect(chipOf().hasAttribute('data-hub-file-kind')).toBe(false)
      expect(chipOf().title).toMatch(/^Copy path: /)
      expect(document.querySelector('.hub-file-only')).toBeNull()
      expect(chipOf().classList.contains('hub-file-plain')).toBe(false)
      expect(document.querySelector('[data-link-action]')).toBeNull()
    }
  })

  it('escapes the path and the label: nothing in them becomes markup', () => {
    const hostile = { ...SPEC, path: '/Users/owner/"><img src=x onerror=alert(1)>.md', label: '<b>x</b>.md' }
    document.body.innerHTML = linkStripHtml([hostile], { copyFiles: true, hubFiles: groupFor(entity) })
    expect(document.querySelector('img, b')).toBeNull()
    expect(chipOf().dataset.linkPath).toBe(hostile.path)
    expect(chipOf().title).toBe(`${OPEN_COPY}: ${hostile.path}`)
  })

  it('writes no entity whose id is not one main accepts', () => {
    document.body.innerHTML = linkStripHtml([SPEC], { copyFiles: true, hubFiles: groupFor({ kind: 'item', id: 'a"><i>' }) })
    expect(document.querySelector('i')).toBeNull()
    expect(chipOf().hasAttribute('data-hub-file-id')).toBe(false)
    expect(chipOf().title).toBe(`Copy path: ${SPEC.path}`)
  })
})

describe('an inline file link in another Mac\'s Inbox', () => {
  const entity = { kind: 'item' as const, id: ITEM.id }
  const linkOf = () => document.querySelector<HTMLElement>('a[data-link-kind="file"]')!

  it('carries the entity and says Open a copy on this Mac in its title, beside its existing attributes', () => {
    document.body.innerHTML = renderStructuredText(`Read ${SPEC.path} please`, { hubFile: ownedBy(entity) })
    const link = linkOf()
    expect(link.dataset).toMatchObject({ hubFileKind: 'item', hubFileId: ITEM.id, linkKind: 'file', linkPath: SPEC.path })
    expect(link.title).toBe(`${OPEN_COPY}: ${SPEC.path}`)
    expect(link.getAttribute('role')).toBe('button')
    expect(link.getAttribute('tabindex')).toBe('0')
    expect(link.hasAttribute('href')).toBe(false)
  })

  it('carries the entity for a repo-relative listed file, titled with the path it names in its folder', () => {
    document.body.innerHTML = renderStructuredText('Read docs/spec.md please', { hubFile: ownedBy(entity), root: REPO_ROOT })
    const link = linkOf()
    expect(link.dataset).toMatchObject({ hubFileKind: 'item', hubFileId: ITEM.id, linkPath: 'docs/spec.md', linkRoot: REPO_ROOT })
    expect(link.title).toBe(`${OPEN_COPY}: ${JOINED}`)
  })

  // The scanner takes only an absolute folder (links.js ROOT_RE), so a card never draws a `~/` one; a
  // link drawn with one anyway gets no open, as the hub serves a joined path only when it starts with `/`.
  it('does not for a repo-relative file in a ~/ folder', () => {
    document.body.innerHTML = fileLinkHtml('docs/spec.md', 'docs/spec.md', null, true, '~/repo', ownedBy(entity))
    expect(linkOf().hasAttribute('data-hub-file-kind')).toBe(false)
    expect(linkOf().hasAttribute('data-hub-file-id')).toBe(false)
    expect(linkOf().title).toBe('Copy path: ~/repo/docs/spec.md')
    expect(linkOf().dataset).toMatchObject({ linkPath: 'docs/spec.md', linkRoot: '~/repo' })
  })

  it('does not, for an unlisted file, a repo-relative one the rule refuses, no owner, or a page with no hub files', () => {
    for (const [text, ctx] of [
      [`Run ${SCRIPT.path}`, { hubFile: ownedBy(entity) }],
      ['Read docs/spec.md', { hubFile: ownedBy(entity), root: '/repo' }],
      ['Read docs/spec.md', { hubFile: ownedBy(entity), root: '/Users/owner/.claude/worktrees/x' }],
      ['Read docs/run.sh:3', { hubFile: ownedBy(entity), root: REPO_ROOT }],
      [`Read ${SPEC.path}`, { hubFile: null }],
      [`Read ${SPEC.path}`, {}],
      [`Read ${SPEC.path}`, { copyFiles: true }],
    ] as const) {
      document.body.innerHTML = renderStructuredText(text, ctx)
      expect(linkOf().hasAttribute('data-hub-file-kind')).toBe(false)
      expect(linkOf().hasAttribute('data-hub-file-id')).toBe(false)
      expect(linkOf().title).not.toContain(OPEN_COPY)
    }
    expect(linkOf().title).toBe(`Copy path: ${SPEC.path}`)
  })

  it('escapes what it writes, and writes no entity whose id is not one main accepts', () => {
    document.body.innerHTML = fileLinkHtml('/Users/owner/"><img src=x>.md', '<b>a.md</b>', 'title', false, null, ownedBy(entity))
    expect(document.querySelector('b, img')).toBeNull()
    expect(linkOf().dataset.linkPath).toBe('/Users/owner/"><img src=x>.md')
    document.body.innerHTML = fileLinkHtml('/Users/owner/a.md', 'a.md', 'title', false, null, ownedBy({ kind: 'item', id: 'x"><i>' }))
    expect(document.querySelector('i')).toBeNull()
    expect(linkOf().hasAttribute('data-hub-file-id')).toBe(false)
  })
})

describe('installHubFiles', () => {
  it('asks filesAvailable() once at load and again on each connection change, and repaints on a change', async () => {
    const desk = hubDesk()
    const onChange = vi.fn()
    const files = installHubFiles({ desk: () => desk, onChange })
    await files.ready()
    expect(files.available()).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    desk.answer = { files: false }
    desk.emit()
    await files.ready()
    expect(files.available()).toBe(false)
    expect(desk.filesAvailable).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('offers nothing in a browser, on This Mac\'s own bridge, or with a bridge that throws', async () => {
    for (const desk of [() => undefined, () => ({ available: async () => ({ open: false }), connection: async () => ({ mode: 'local' }) }), () => { throw new Error('x') }]) {
      const files = installHubFiles({ desk: desk as never })
      await files.ready()
      expect(files.available()).toBe(false)
    }
    const odd = hubDesk()
    odd.answer = { files: 'yes' }
    const files = installHubFiles({ desk: () => odd })
    await files.ready()
    expect(files.available()).toBe(false)
  })

  it('adds no click listener of its own', async () => {
    const add = vi.spyOn(document, 'addEventListener')
    const files = installHubFiles({ desk: () => hubDesk() })
    await files.ready()
    expect(add).not.toHaveBeenCalled()
    add.mockRestore()
  })

  async function ready(desk = hubDesk()) {
    const files = installHubFiles({ desk: () => desk })
    await files.ready()
    return { desk, files }
  }
  const chipFor = (html: string) => {
    document.body.innerHTML = html
    return document.querySelector<HTMLElement>('[data-link-kind="file"]')!
  }

  it('reads a request from a link that names the entity and a listed path, and from nothing else', async () => {
    const { files } = await ready()
    const entity = { kind: 'item' as const, id: ITEM.id }
    expect(files.request(chipFor(linkStripHtml([SPEC], { hubFiles: groupFor(entity) })))).toEqual({ kind: 'item', id: ITEM.id, path: SPEC.path })
    expect(files.request(chipFor(renderStructuredText(`Read ${SPEC.path}`, { hubFile: ownedBy({ kind: 'row', id: 'r1' }) })))).toEqual({ kind: 'row', id: 'r1', path: SPEC.path })
    // no attributes, an unlisted path, a rooted link, a forged entity
    expect(files.request(chipFor(linkStripHtml([SPEC], {})))).toBeNull()
    expect(files.request(chipFor(linkStripHtml([SCRIPT], { hubFiles: groupFor(entity) })))).toBeNull()
    const forged = chipFor(linkStripHtml([SPEC], { hubFiles: groupFor(entity) }))
    forged.dataset.hubFileKind = 'board'
    expect(files.request(forged)).toBeNull()
    forged.dataset.hubFileKind = 'item'
    forged.dataset.hubFileId = 'a/b'
    expect(files.request(forged)).toBeNull()
    forged.dataset.hubFileId = ITEM.id
    forged.dataset.linkRoot = '/repo'
    expect(files.request(forged)).toBeNull()
    expect(files.request(null)).toBeNull()
  })

  it('reads a repo-relative link\'s request by the path it names in its folder, from the chip and the inline link', async () => {
    const { files } = await ready()
    const entity = { kind: 'item' as const, id: ITEM.id }
    expect(files.request(chipFor(linkStripHtml([REL], { hubFiles: groupFor(entity) })))).toEqual({ kind: 'item', id: ITEM.id, path: JOINED })
    expect(files.request(chipFor(renderStructuredText('Read docs/spec.md', { hubFile: ownedBy(entity), root: REPO_ROOT })))).toEqual({ kind: 'item', id: ITEM.id, path: JOINED })
  })

  it('reads no request for a repo-relative link in a ~/ folder, from the chip and the inline link', async () => {
    const { files } = await ready()
    const entity = { kind: 'item' as const, id: ITEM.id }
    const tilde = { ...REL, root: '~/repo' }
    expect(files.request(chipFor(linkStripHtml([tilde], { hubFiles: groupFor(entity) })))).toBeNull()
    expect(files.request(chipFor(fileLinkHtml('docs/spec.md', 'docs/spec.md', null, false, '~/repo', ownedBy(entity))))).toBeNull()
    // even when the entity is written on by hand
    const forged = chipFor(fileLinkHtml('docs/spec.md', 'docs/spec.md', null, false, '~/repo', ownedBy(entity)))
    forged.dataset.hubFileKind = 'item'
    forged.dataset.hubFileId = ITEM.id
    expect(files.request(forged)).toBeNull()
  })

  it.each([
    '/Users/owner/.claude/worktrees/x', '/etc', 'C:\\repo', '/Users//owner', '/Users/owner/..', '/repo', '~/repo', '~',
  ])('never lets a forged folder %j make the request name a path the rule refuses', async (root) => {
    const { files } = await ready()
    const forged = chipFor(linkStripHtml([REL], { hubFiles: groupFor({ kind: 'item', id: ITEM.id }) }))
    forged.dataset.linkRoot = root
    expect(files.request(forged)).toBeNull()
  })

  it('reads no request while main has not said files open here', async () => {
    const { files } = await ready(hubDesk(false))
    expect(files.request(chipFor(linkStripHtml([SPEC], { hubFiles: groupFor({ kind: 'item', id: ITEM.id }) })))).toBeNull()
  })

  it('sends exactly { kind, id, path } and answers ok', async () => {
    const { desk, files } = await ready()
    expect(await files.open({ kind: 'item', id: ITEM.id, path: SPEC.path })).toEqual({ ok: true })
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id: ITEM.id, path: SPEC.path }]])
  })

  it('answers a refusal as its sentence, and anything odd as the fallback', async () => {
    const { desk, files } = await ready()
    const request = { kind: 'item' as const, id: ITEM.id, path: SPEC.path }
    desk.openFile.mockResolvedValueOnce({ ok: false, reason: 'old_hub' })
    expect(await files.open(request)).toEqual({ ok: false, message: HUB_FILE_REFUSALS.old_hub })
    desk.openFile.mockResolvedValueOnce({ ok: false, reason: 'weird' })
    expect(await files.open(request)).toEqual({ ok: false, message: HUB_FILE_FALLBACK })
    desk.openFile.mockResolvedValueOnce(null)
    expect(await files.open(request)).toEqual({ ok: false, message: HUB_FILE_FALLBACK })
    desk.openFile.mockRejectedValueOnce(new Error('gone'))
    expect(await files.open(request)).toEqual({ ok: false, message: HUB_FILE_FALLBACK })
  })

  it('answers the fallback, and sends nothing, for a bad request or a bridge that has gone', async () => {
    const { desk, files } = await ready()
    for (const bad of [null, { kind: 'board', id: 'b', path: SPEC.path }, { kind: 'item', id: 'a/b', path: SPEC.path }, { kind: 'item', id: 'a', path: SCRIPT.path }]) {
      expect(await files.open(bad as never)).toEqual({ ok: false, message: HUB_FILE_FALLBACK })
    }
    expect(desk.openFile).not.toHaveBeenCalled()
    let present = true
    const files2 = installHubFiles({ desk: () => (present ? desk : undefined) })
    await files2.ready()
    present = false
    expect(await files2.open({ kind: 'item', id: ITEM.id, path: SPEC.path })).toEqual({ ok: false, message: HUB_FILE_FALLBACK })
  })
})

// The one click handler for a file link is link-open.js, which asks the hub files first.
describe('a click on a file link', () => {
  const entity = { kind: 'item' as const, id: ITEM.id }
  const status = () => document.getElementById('linkOpenStatus')!
  let writeText: ReturnType<typeof vi.fn>

  beforeEach(() => {
    writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  })
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard')
    Reflect.deleteProperty(window, 'agentInboxLinks')
  })

  async function boot(html: string, { files = true, desk = hubDesk(files), links }: { files?: boolean; desk?: ReturnType<typeof hubDesk>; links?: unknown } = {}) {
    const hub = installHubFiles({ desk: () => desk })
    await hub.ready()
    document.body.innerHTML = html
    initLinkOpening({ documentRef: document, bridge: () => links as never, hubFiles: hub })
    await flush()
    return { desk, hub }
  }
  const inline = (text = `Read ${SPEC.path}`) => renderStructuredText(text, { hubFile: ownedBy(entity) })
  const chip = linkStripHtml([SPEC], { hubFiles: groupFor(entity) })
  const target = (selector = '[data-link-kind="file"]') => document.querySelector<HTMLElement>(selector)!

  it.each([['the chip', chip], ['the inline link', inline()]])('opens the copy once from %s, and copies nothing', async (_name, html) => {
    const { desk } = await boot(html)
    target().click()
    await flush()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id: ITEM.id, path: SPEC.path }]])
    expect(writeText).not.toHaveBeenCalled()
  })

  it.each([
    ['the chip', linkStripHtml([REL], { hubFiles: groupFor(entity) })],
    ['the inline link', renderStructuredText('Read docs/spec.md', { hubFile: ownedBy(entity), root: REPO_ROOT })],
  ])('opens a repo-relative file\'s copy from %s by the path it names in its folder', async (_name, html) => {
    const { desk } = await boot(html)
    target().click()
    await flush()
    expect(desk.openFile.mock.calls).toEqual([[{ kind: 'item', id: ITEM.id, path: JOINED }]])
    expect(writeText).not.toHaveBeenCalled()
  })

  it('copies a repo-relative file\'s full path from its Copy path icon', async () => {
    const { desk } = await boot(linkStripHtml([REL], { hubFiles: groupFor(entity) }))
    target('[data-link-action="copy"]').click()
    await flush()
    expect(writeText).toHaveBeenCalledWith(JOINED)
    expect(status().textContent).toBe('Copied the path.')
    expect(desk.openFile).not.toHaveBeenCalled()
  })

  it('says Getting the file at once, and Opened a copy on this Mac once it answers, for the usual 2.6 seconds', async () => {
    const { desk } = await boot(inline())
    let release: (value: unknown) => void = () => {}
    desk.openFile.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    target().click()
    await flush()
    expect(status().textContent).toBe('Getting the file from the other Mac…')
    // it stays until the answer, however long
    vi.advanceTimersByTime(60_000)
    expect(status().textContent).toBe('Getting the file from the other Mac…')
    release({ ok: true })
    await flush()
    expect(status().textContent).toBe('Opened a copy on this Mac.')
    expect(status().dataset.state).toBe('success')
    vi.advanceTimersByTime(2599)
    expect(status().textContent).toBe('Opened a copy on this Mac.')
    vi.advanceTimersByTime(2)
    expect(status().textContent).toBe('')
  })

  it('says a refusal as its sentence in the error state for 6 seconds', async () => {
    const { desk } = await boot(chip)
    desk.openFile.mockResolvedValue({ ok: false, reason: 'no_gesture' })
    target().click()
    await flush()
    expect(status().textContent).toBe('Click the file again.')
    expect(status().dataset.state).toBe('error')
    vi.advanceTimersByTime(5999)
    expect(status().textContent).toBe('Click the file again.')
    vi.advanceTimersByTime(2)
    expect(status().textContent).toBe('')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('says the fallback sentence, and never copies the path, when openFile throws or answers oddly', async () => {
    const { desk } = await boot(chip)
    desk.openFile.mockRejectedValueOnce(new Error('gone'))
    target().click()
    await flush()
    expect(status().textContent).toBe(HUB_FILE_FALLBACK)
    expect(status().dataset.state).toBe('error')
    desk.openFile.mockResolvedValueOnce(undefined)
    target().click()
    await flush()
    expect(status().textContent).toBe(HUB_FILE_FALLBACK)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('ignores a second click on the same element while it runs, marking it busy until it answers', async () => {
    const { desk } = await boot(inline())
    let release: (value: unknown) => void = () => {}
    desk.openFile.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const link = target()
    link.click()
    link.click()
    await flush()
    expect(desk.openFile).toHaveBeenCalledTimes(1)
    expect(link.getAttribute('aria-busy')).toBe('true')
    release({ ok: true })
    await flush()
    expect(link.hasAttribute('aria-busy')).toBe(false)
    link.click()
    await flush()
    expect(desk.openFile).toHaveBeenCalledTimes(2)
  })

  it('does not throw when the link was repainted while it ran', async () => {
    const { desk } = await boot(inline())
    let release: (value: unknown) => void = () => {}
    desk.openFile.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const link = target()
    link.click()
    await flush()
    document.body.replaceChildren()
    expect(() => release({ ok: false, reason: 'busy' })).not.toThrow()
    await flush()
    expect(link.hasAttribute('aria-busy')).toBe(false)
  })

  it('opens with Enter and Space on the inline link, once each', async () => {
    const { desk } = await boot(inline())
    for (const key of ['Enter', ' ']) {
      target().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      await flush()
    }
    expect(desk.openFile).toHaveBeenCalledTimes(2)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('leaves the Copy path icon as it is: it copies and opens nothing', async () => {
    const { desk } = await boot(chip)
    target('[data-link-action="copy"]').click()
    await flush()
    expect(writeText).toHaveBeenCalledWith(SPEC.path)
    expect(status().textContent).toBe('Copied the path.')
    expect(desk.openFile).not.toHaveBeenCalled()
  })

  // a file link that cannot open copies its full path and says why, for the usual 2.6 seconds
  const HIDDEN = 'Hidden files stay on the other Mac.'
  const SYSTEM = 'Apps and system files stay on the other Mac.'
  const UNLISTED = HUB_FILE_REFUSALS.not_a_document
  const file = (path: string, root?: string) => ({ ...SPEC, key: `file:${path}`, path, label: path.slice(path.lastIndexOf('/') + 1), title: path, ...(root ? { root } : {}) })
  it.each([
    ['a hidden file', linkStripHtml([file('~/.config/gh/hosts.yml')], { hubFiles: groupFor(entity) }), '~/.config/gh/hosts.yml', HIDDEN],
    ['a system file', linkStripHtml([file('/etc/hosts.txt')], { hubFiles: groupFor(entity) }), '/etc/hosts.txt', SYSTEM],
    ['an app\'s settings', linkStripHtml([file('~/Library/Application Support/SomeApp/config.json')], { hubFiles: groupFor(entity) }), '~/Library/Application Support/SomeApp/config.json', SYSTEM],
    ['a file with no owner', linkStripHtml([SPEC], { hubFiles: groupFor(null) }), SPEC.path, ONLY_THERE],
    ['an unlisted file', linkStripHtml([SCRIPT], { hubFiles: groupFor(entity) }), SCRIPT.path, UNLISTED],
    ['a repo-relative hidden file', linkStripHtml([file('.github/ci.yml', REPO_ROOT)], { hubFiles: groupFor(entity) }), `${REPO_ROOT}/.github/ci.yml`, HIDDEN],
    ['a repo-relative file in a hidden folder', linkStripHtml([file('docs/spec.md', '/Users/owner/.claude/worktrees/x')], { hubFiles: groupFor(entity) }), '/Users/owner/.claude/worktrees/x/docs/spec.md', HIDDEN],
    ['a repo-relative file in a system folder', linkStripHtml([file('docs/spec.md', '/repo')], { hubFiles: groupFor(entity) }), '/repo/docs/spec.md', SYSTEM],
    ['a repo-relative file with no owner', linkStripHtml([REL], { hubFiles: groupFor(null) }), JOINED, ONLY_THERE],
    ['a repo-relative unlisted file', linkStripHtml([file('docs/run.sh', REPO_ROOT)], { hubFiles: groupFor(entity) }), `${REPO_ROOT}/docs/run.sh`, UNLISTED],
    ['a repo-relative listed file in a ~/ folder', linkStripHtml([file('docs/spec.md', '~/repo')], { hubFiles: groupFor(entity) }), '~/repo/docs/spec.md', UNLISTED],
    ['an inline hidden file', renderStructuredText('Read ~/.config/gh/hosts.yml', { hubFile: ownedBy(entity) }), '~/.config/gh/hosts.yml', HIDDEN],
    ['an inline app', renderStructuredText('Open /Applications/QLMarkdown.app', { hubFile: ownedBy(entity) }), '/Applications/QLMarkdown.app', SYSTEM],
    ['an inline link with no owner', renderStructuredText(`Read ${SPEC.path}`, {}), SPEC.path, ONLY_THERE],
    ['an inline unlisted file', renderStructuredText(`Run ${SCRIPT.path}`, { hubFile: ownedBy(entity) }), SCRIPT.path, UNLISTED],
    ['an inline repo-relative hidden file', renderStructuredText('Read .github/ci.yml', { hubFile: ownedBy(entity), root: REPO_ROOT }), `${REPO_ROOT}/.github/ci.yml`, HIDDEN],
    ['an inline repo-relative file in a system folder', renderStructuredText('Read docs/spec.md', { hubFile: ownedBy(entity), root: '/repo' }), '/repo/docs/spec.md', SYSTEM],
    ['an inline repo-relative link with no owner', renderStructuredText('Read docs/spec.md', { root: REPO_ROOT }), JOINED, ONLY_THERE],
    ['an inline repo-relative unlisted file', renderStructuredText('Run docs/run.sh:3', { hubFile: ownedBy(entity), root: REPO_ROOT }), `${REPO_ROOT}/docs/run.sh`, UNLISTED],
    ['an inline repo-relative listed file in a ~/ folder', fileLinkHtml('docs/spec.md', 'docs/spec.md', null, false, '~/repo', ownedBy(entity)), '~/repo/docs/spec.md', UNLISTED],
  ])('copies the path of %s and says why it stays on the other Mac', async (_name, html, path, reason) => {
    const { desk } = await boot(html)
    target().click()
    await flush()
    expect(writeText).toHaveBeenCalledWith(path)
    expect(status().textContent).toBe(`Copied the path. ${reason}`)
    expect(status().dataset.state).toBe('success')
    vi.advanceTimersByTime(2599)
    expect(status().textContent).toBe(`Copied the path. ${reason}`)
    vi.advanceTimersByTime(2)
    expect(status().textContent).toBe('')
    expect(desk.openFile).not.toHaveBeenCalled()
  })

  it('says the reason on Enter and Space on an inline link that cannot open', async () => {
    const { desk } = await boot(renderStructuredText('Read ~/.config/gh/hosts.yml and /etc/hosts.txt', { hubFile: ownedBy(entity) }))
    const [hidden, system] = [...document.querySelectorAll<HTMLElement>('a[data-link-kind="file"]')]
    hidden!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flush()
    expect(status().textContent).toBe(`Copied the path. ${HIDDEN}`)
    system!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    await flush()
    expect(status().textContent).toBe(`Copied the path. ${SYSTEM}`)
    expect(writeText.mock.calls).toEqual([['~/.config/gh/hosts.yml'], ['/etc/hosts.txt']])
    expect(desk.openFile).not.toHaveBeenCalled()
  })

  it('says only that the copy failed when the clipboard refuses', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'))
    await boot(linkStripHtml([SCRIPT], { hubFiles: groupFor(entity) }))
    target().click()
    await flush()
    expect(status().textContent).toBe('Couldn’t copy the path.')
    expect(status().dataset.state).toBe('error')
  })

  it('keeps today\'s note where hub files are not available, and a browser unchanged', async () => {
    const { desk } = await boot(linkStripHtml([SPEC], { copyFiles: true }), { files: false })
    target().click()
    await flush()
    expect(writeText).toHaveBeenCalledWith(SPEC.path)
    expect(status().textContent).toBe('Copied the path. Files open only in Agent Inbox’s own window.')
    expect(desk.openFile).not.toHaveBeenCalled()
  })

  it('in the app\'s own window, opens the file locally through agentInboxLinks and never calls openFile', async () => {
    const open = vi.fn(async () => ({ ok: true, action: 'opened' }))
    const links = { open, filesAvailable: async () => true }
    const { desk } = await boot(linkStripHtml([SPEC], { copyFiles: false }), { files: false, links })
    target().click()
    await flush()
    expect(open).toHaveBeenCalledWith({ kind: 'file', path: SPEC.path, reveal: false })
    expect(desk.openFile).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
  })

  it('asks the hub files first even when a links bridge is present, and never both', async () => {
    const open = vi.fn(async () => ({ ok: true, action: 'opened' }))
    const { desk } = await boot(chip, { links: { open, filesAvailable: async () => true } })
    target().click()
    await flush()
    expect(desk.openFile).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it('adds one click listener per document, and does not stop a click\'s propagation', async () => {
    const { desk } = await boot(chip)
    const seen = vi.fn()
    document.body.addEventListener('click', seen)
    target().click()
    await flush()
    expect(seen).toHaveBeenCalledTimes(1)
    expect(desk.openFile).toHaveBeenCalledTimes(1)
    document.body.removeEventListener('click', seen)
  })
})

// #787 All view, release 2: on a studio record in All every note says studio, never "the other Mac"
describe('the words in All', () => {
  const STUDIO = {
    unreachable: 'studio’s Inbox could not be reached. Try again.',
    old_hub: 'studio runs an older Agent Inbox that can’t send files. Update it once on studio: Agent Inbox → Check for Updates…',
    refused: 'studio didn’t accept this Mac’s request. Check that this Mac is still listed under Settings → Macs on studio.',
    not_a_document: 'Only documents and images open from studio.',
    not_found: 'The file isn’t there on studio.',
    unreadable: 'studio couldn’t read the file.',
  }
  const status = () => document.getElementById('linkOpenStatus')!
  // a press as a person makes it: pointer down and up, then the click
  const press = (el: Element) => {
    el.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    el.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
  }
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('names the Mac in every file note in All', async () => {
    const words = hubFileWords('studio')
    expect(words.getting).toBe('Getting the file from studio…')
    expect(words.opened).toBe('Opened a copy from studio.')
    for (const [reason, sentence] of Object.entries(STUDIO)) expect(words.refusal(reason), reason).toBe(sentence)
    for (const reason of ['no_gesture', 'busy', 'not_linked', 'too_large', 'open_failed']) expect(words.refusal(reason), reason).toBe(HUB_FILE_REFUSALS[reason])
    for (const reason of ['failed', 'unavailable', 'toString', undefined]) expect(words.refusal(reason)).toBe(HUB_FILE_FALLBACK)
    expect(words.copyReason('/Users/owner/garden/.notes/x.md')).toBe('Hidden files stay on studio.')
    expect(words.copyReason('/etc/hosts.txt')).toBe('Apps and system files stay on studio.')
    expect(words.copyReason('/Users/owner/garden/plan.md')).toBe('This file opens only on studio.')
    expect(words.copyReason('/Users/owner/run.sh')).toBe('Only documents and images open from studio.')
    expect(words.copyReason('docs/spec.md', '~/repo')).toBe('Only documents and images open from studio.')

    // what link-open.js says beside a studio chip, its Mac read through labelOf
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const desk = hubDesk()
    const hub = installHubFiles({ desk: () => desk, all: () => true })
    await hub.ready()
    const entity = { kind: 'item' as const, id: `ab12cd34_${ITEM.id}` }
    const labelOf = vi.fn((mac: string) => (mac === 'ab12cd34' ? 'studio' : null))
    document.body.innerHTML = linkStripHtml([SPEC, { ...SPEC, key: 'file:/Users/owner/.notes/x.md', path: '/Users/owner/.notes/x.md', label: 'x.md' }],
      { hubFiles: groupFor(entity), mac: 'ab12cd34' })
    initLinkOpening({ documentRef: document, bridge: () => undefined, hubFiles: hub, labelOf })
    await flush()
    let release: (value: unknown) => void = () => {}
    desk.openFile.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const chip = document.querySelector<HTMLElement>(`[data-link-kind="file"][data-link-path="${SPEC.path}"]`)!
    press(chip)
    await flush()
    expect(status().textContent).toBe('Getting the file from studio…')
    release({ ok: true })
    await flush()
    expect(status().textContent).toBe('Opened a copy from studio.')
    desk.openFile.mockResolvedValueOnce({ ok: false, reason: 'old_hub' })
    vi.advanceTimersByTime(3000)
    press(chip)
    await flush()
    expect(status().textContent).toBe(STUDIO.old_hub)
    press(document.querySelector<HTMLElement>('[data-link-kind="file"][data-link-path="/Users/owner/.notes/x.md"]')!)
    await flush()
    expect(status().textContent).toBe('Copied the path. Hidden files stay on studio.')
    expect(labelOf).toHaveBeenCalledWith('ab12cd34')
  })

  it('keeps the hub view\'s words', () => {
    const words = hubFileWords(null)
    expect(words.getting).toBe('Getting the file from the other Mac…')
    expect(words.opened).toBe('Opened a copy on this Mac.')
    for (const reason of [...Object.keys(HUB_FILE_REFUSALS), 'failed', undefined]) expect(words.refusal(reason)).toBe(hubFileRefusal(reason))
    for (const [path, root] of [['~/.config/gh/hosts.yml', null], ['/etc/hosts.txt', null], ['/Users/owner/docs/spec.md', null], ['/Users/owner/run.sh', null],
      ['docs/spec.md', '~/repo'], ['docs/spec.md', '/Users/owner/repo']] as const) {
      expect(words.copyReason(path, root)).toBe(hubFileCopyReason(path, root))
    }
    expect(words.copyReason('/Users/owner/docs/spec.md')).toBe(ONLY_THERE)
  })
})
