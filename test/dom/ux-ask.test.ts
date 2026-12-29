// @vitest-environment jsdom
// UX pass, slice 1: an ask is drawn as its question, at most one line of why
// and its answers; everything else is one step away. What is hidden at rest is
// hidden by CSS, so these tests pin the DOM that stays reachable and, with
// public/style.css attached, the rules that decide what shows.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { advanceBoardRow, annotateBoardRow, getBoard, getItem, insertItem, listBoards, markRowHandled, replyItem, upsertBoard, upsertPerson } from '../../src/store.js'
import {
  answerInput, attachStylesheet, bootApp, buttonLabelled, click, freshDb, holdPast, pollTick, repaint, row, settle, showInbox,
  type, useDomTest,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const

// the slice's own block at the end of the stylesheet
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'style.css'), 'utf8')
const block = css.slice(css.indexOf('/* UX pass, slice 1: the ask */'))
const rule = (selector: string, source = block) => {
  const at = source.indexOf(`${selector} {`)
  return at < 0 ? '' : source.slice(at, source.indexOf('}', at) + 1)
}
// the open card's wide-window layout sits beside its base rules, ahead of the one responsive block
const responsiveAt = css.indexOf('@media (max-width: 1279px)')
const wide = css.slice(css.indexOf('/* The open ask in a wide window is one scroll area'), responsiveAt)
const press = (el: Element) => el.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
const release = (el: Element) => el.dispatchEvent(new window.Event('pointerup', { bubbles: true }))

function question(d: Database.Database, extra: Record<string, unknown> = {}): string {
  return insertItem(d, {
    ...AGENT,
    kind: 'question',
    title: 'Choose the rollout',
    options: [
      { label: 'Canary', detail: 'Check a small group first, then widen.', recommended: true },
      { label: 'Full rollout', detail: 'Update every customer at once.' },
    ],
    ...extra,
  })
}

describe('option details (UX ask, point 2)', () => {
  it('draws a detail in full, never cut, and leaves the session panel’s own rules alone', () => {
    const scope = ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose)'
    expect(rule(`${scope} .options:not(.comparing) .opt-detail`)).toBe('')
    expect(rule(`${scope} .opt-detail`)).toMatch(/display:\s*block/)
    expect(rule(`${scope} .opt-detail`)).toMatch(/font-size:\s*var\(--fs-body\)/)
    expect(rule(`${scope} .opt-pill`)).toMatch(/min-height:\s*48px;[^}]*font-size:\s*var\(--fs-lead\);[^}]*font-weight:\s*600/)
    expect(block).not.toMatch(/\.sp-ask/)
  })

  it('starts every ask with its details in full and no Compare, across repaints', async () => {
    db = freshDb()
    const id = question(db)
    upsertBoard(db, {
      ...AGENT,
      title: 'Launch',
      rows: [{
        label: 'Region',
        status: 'blocked',
        options: [{ label: 'EU', detail: 'Closer to most customers.' }, { label: 'US', detail: 'Cheaper.' }],
      }],
    })
    const rowId = listBoards(db)[0]!.rows[0]!.id
    await bootApp(db)
    await showInbox()
    for (const [target, selector, details] of [
      [id, '.nrow-card-compose > .options', ['Check a small group first, then widen.', 'Update every customer at once.']],
      [rowId, '.nrow-card-compose .row-options', ['Closer to most customers.', 'Cheaper.']],
    ] as const) {
      click(row(target))
      await settle()
      const options = () => row(target)!.querySelector<HTMLElement>(selector)!
      expect(options().classList.contains('comparing')).toBe(false)
      expect([...options().querySelectorAll('.opt-detail')].map((el) => el.textContent)).toEqual(details)
      expect(row(target)!.querySelector('.compare-toggle')).toBeNull()
      await pollTick()
      await repaint()
      expect(options().classList.contains('comparing')).toBe(false)
      expect([...options().querySelectorAll('.opt-detail')].map((el) => el.textContent)).toEqual(details)
    }
  })
})

describe('the answer area (UX ask, point 3)', () => {
  const contextRow = (id: string) => row(id)!.querySelector<HTMLElement>('.nrow-card-compose > .options > .reply-context-row')!
  const contextInput = (id: string) => contextRow(id).querySelector<HTMLTextAreaElement>('.reply-context-input')!
  // jsdom keeps a computed style until the DOM changes, so a focus change is read
  // through the rule's own selector, against the live document
  const hideRule = block.match(/([^{}]*\.reply-context-row[^{}]*)\{([^}]*)\}/)!
  // the selector alone, without the comment above it
  const hideSelector = hideRule[1]!.split('*/').pop()!.trim()
  const shown = (el: HTMLElement) => !el.matches(hideSelector)

  it('hides it with a rule that keeps it in the DOM and focusable', () => {
    expect(hideRule[2]).toMatch(/position:\s*absolute/)
    expect(hideRule[2]).toMatch(/clip-path:\s*inset\(50%\)/)
    expect(hideRule[2]).not.toMatch(/display:\s*none|visibility:\s*hidden/)
  })

  it('never ties the context editor to focus: a row that enters the layout on a press moves the control under the pointer', () => {
    expect(hideSelector).not.toMatch(/:focus/)
    expect(hideSelector).toMatch(/:not\(\.shown, :has\(> \.reply-context-input:not\(:placeholder-shown\)\)\)/)
  })

  it('keeps the context editor out of sight through a press, and shows it once the click lands', async () => {
    db = freshDb()
    const id = question(db)
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    expect(contextInput(id).isConnected).toBe(true)
    expect(shown(contextRow(id))).toBe(false)
    expect(getComputedStyle(contextRow(id)).position).toBe('absolute')
    // the press moves focus into the answer area: nothing may enter the layout yet
    // (release 6, L14: More is in the card's foot, so the answer box is the control pressed here)
    const more = answerInput(id)!
    press(more)
    more.focus()
    expect(shown(contextRow(id))).toBe(false)
    release(more)
    expect(shown(contextRow(id))).toBe(false)
    click(more)
    expect(shown(contextRow(id))).toBe(true)
    // and it does not leave again when focus does: that would move the controls under the next press
    ;(document.activeElement as HTMLElement).blur()
    expect(shown(contextRow(id))).toBe(true)
    await repaint()
    expect(shown(contextRow(id))).toBe(true)
  })

  it('shows the context editor on keyboard focus, and draws it shown after a control that repaints', async () => {
    db = freshDb()
    const id = question(db)
    const second = question(db, { title: 'Second' })
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    answerInput(id)!.focus()
    expect(shown(contextRow(id))).toBe(true)
    // another ask opens at rest, and so does this one when it is opened again
    click(row(second))
    await settle()
    expect(shown(contextRow(second))).toBe(false)
    // release 6 (L14): More is in the card's foot; a click in the answer box is the control here
    click(answerInput(second))
    await settle()
    expect(shown(contextRow(second))).toBe(true)
    click(row(id))
    await settle()
    expect(shown(contextRow(id))).toBe(false)
  })

  it('keeps the context editor out when the click sends the answer, and shows it on a click in the text box', async () => {
    db = freshDb()
    const id = question(db)
    const second = question(db, { title: 'Second' })
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    // a press that sends: the row would grow by the editor and shrink again once the answered look drew
    const pill = row(id)!.querySelector<HTMLElement>('.nrow-card-compose .opt-pill')!
    expect(shown(contextRow(id))).toBe(false)
    click(pill.firstElementChild ?? pill)
    // release 6 (U3): the answer waits 5 s under the Undo line and its ask leaves the front on the press, so no
    // editor grows in it
    expect(row(id)).toBeNull()
    await settle()
    expect(getItem(db, id)?.reply).toBeNull()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('Canary')
    const after = row(id)?.querySelector<HTMLElement>('.nrow-card-compose > .options > .reply-context-row')
    if (after) expect(shown(after)).toBe(false)
    click(row(second))
    await settle()
    click(buttonLabelled('Send', row(second)!))
    expect(shown(contextRow(second))).toBe(false)
    click(answerInput(second))
    expect(shown(contextRow(second))).toBe(true)
  })

  it('does not bring the context editor in when a repaint puts focus back into the card', async () => {
    db = freshDb()
    const id = question(db)
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    // pressed and let go off the control: focus is on the answer box, and no click landed
    // (release 6, L14: More is in the card's foot)
    const more = () => answerInput(id)!
    press(more())
    more().focus()
    release(more())
    await vi.advanceTimersByTimeAsync(1500)
    await repaint()
    expect(document.activeElement).toBe(more())
    expect(shown(contextRow(id))).toBe(false)
  })

  it('always shows a context editor that holds text', async () => {
    db = freshDb()
    const id = question(db)
    const second = question(db, { title: 'Second' })
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    type(contextInput(id), 'Ship on Friday')
    click(row(second))
    await settle()
    click(row(id))
    await settle()
    expect(contextInput(id).value).toBe('Ship on Friday')
    expect(shown(contextRow(id))).toBe(true)
  })

  it('keeps a context draft and its focus across a repaint', async () => {
    db = freshDb()
    const id = question(db)
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    contextInput(id).focus()
    type(contextInput(id), 'Only after the backup')
    await repaint()
    expect(contextInput(id).value).toBe('Only after the backup')
    expect(document.activeElement).toBe(contextInput(id))
    expect(shown(contextRow(id))).toBe(true)
  })

  it('calls the secondary responses More, while the compact surface keeps More…', async () => {
    db = freshDb()
    const id = question(db)
    upsertBoard(db, { ...AGENT, title: 'Launch', rows: [{ label: 'Upload', status: 'blocked', note: 'Ready.' }] })
    const rowId = listBoards(db)[0]!.rows[0]!.id
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    expect(row(id)!.querySelector('.disposition-menu > summary')?.textContent).toBe('More')
    click(row(rowId))
    await settle()
    expect(row(rowId)!.querySelector('.disposition-menu > summary')?.textContent).toBe('More')
  })

  it('makes I’ve done my part the main control of a task row: first on its line, so Tab reaches it first', async () => {
    db = freshDb()
    upsertBoard(db, { ...AGENT, title: 'Launch', rows: [{ label: 'Upload', status: 'blocked', note: 'Ready.' }] })
    const rowId = listBoards(db)[0]!.rows[0]!.id
    await bootApp(db)
    await showInbox()
    click(row(rowId))
    await settle()
    const replyRow = row(rowId)!.querySelector('.nrow-card-compose .reply-row')!
    expect([...replyRow.children].map((el) => el.className || el.textContent))
      .toEqual(['handled-btn', 'reply-input', 'Send', 'write-error'])
    expect(buttonLabelled('I’ve done my part', replyRow)?.className).toBe('handled-btn')
    // where it is drawn is where it is in the DOM: no rule reorders the line
    expect(rule('.reply-row > .handled-btn:not(.undo-btn)')).not.toMatch(/order:/)
    expect(rule('.reply-row > .handled-btn:not(.undo-btn)')).toMatch(/background:\s*var\(--app-primary\)/)
  })

  it('keeps the undo of I’ve done my part after Send', async () => {
    db = freshDb()
    upsertBoard(db, { ...AGENT, title: 'Launch', rows: [{ label: 'Upload', status: 'blocked', note: 'Ready.' }] })
    const rowId = listBoards(db)[0]!.rows[0]!.id
    markRowHandled(db, rowId)
    await bootApp(db)
    await showInbox()
    click(row(rowId))
    await settle()
    const replyRow = row(rowId)!.querySelector('.nrow-card-compose .reply-row')!
    expect([...replyRow.children].map((el) => el.className || el.textContent))
      .toEqual(['reply-input', 'Send', 'handled-btn undo-btn', 'write-error'])
  })

  it('builds a plan step’s answer area in the order it is drawn, so Tab follows what is seen', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Launch',
      rows: [{
        label: 'Region',
        status: 'blocked',
        note: 'Two regions fit.',
        next_step: 'Choose the region.',
        action_owner: 'decision',
        impact: 'The server waits.',
        options: [{ label: 'Near', detail: 'Faster.', recommended: true }, { label: 'Cheap', detail: 'Slower.' }],
      }],
    })
    const rowId = listBoards(db)[0]!.rows[0]!.id
    await bootApp(db)
    await showInbox()
    click(row(rowId))
    await settle()
    const answer = row(rowId)!.querySelector('.nrow-card-compose > .row-answer')!
    // release 6 (L14): More, and the wait inside it, sit in the card's foot after the answers
    expect([...answer.children].map((el) => el.className.split(' ')[0]))
      .toEqual(['options', 'reply-row'])
    expect(row(rowId)!.querySelector('.nrow-card > .ask-foot > .ask-more .wait-menu')).not.toBeNull()
    expect(css).not.toMatch(/\.row-answer > [^{]*\{[^}]*\border:/)
  })

  it('keeps the card’s actions, quieter', async () => {
    db = freshDb()
    const id = question(db)
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    // release 6 (L14): Resolve, Dismiss and Add a note are in More, after the snoozes and the wait
    const more = row(id)!.querySelector('.nrow-card > .ask-foot > .ask-more')!
    const names = [...more.querySelectorAll('button')].map((b) => b.textContent)
    expect(names.filter((name) => ['Resolve', 'Dismiss', 'Add a note'].includes(name!))).toEqual(['Add a note', 'Resolve', 'Dismiss'])
    expect(more.querySelector('[data-shortcut-id="resolve"]')).not.toBeNull()
    expect(rule(':is(.lb-card > .card, .nrow-card-compose) > .actions button:not(.confirm)')).toMatch(/border-color:\s*transparent/)
  })
})

describe('the Inbox list row (UX ask, point 4)', () => {
  it('draws a row as one line at rest: dot, title, change marker, a telling chip and the short age', async () => {
    db = freshDb()
    const id = question(db, { detail: 'A second line that stays in the DOM.' })
    upsertBoard(db, { ...AGENT, title: 'Launch', rows: [{ label: 'Upload', status: 'blocked', note: 'Ready.' }] })
    const rowId = listBoards(db)[0]!.rows[0]!.id
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    const display = (el: Element | null) => (el ? getComputedStyle(el).display : 'absent')
    for (const target of [id, rowId]) {
      const el = row(target)!
      // release 6 (L6): the line's other parts are not drawn at all
      for (const selector of ['.nrow-owner', '.nrow-session', '.chip', '.nrow-src', '.nrow-l2']) {
        expect(el.querySelector(selector), `${selector} on ${target}`).toBeNull()
      }
      for (const selector of ['.pdot', '.nrow-title', '.nrow-asked']) expect(display(el.querySelector(selector)), selector).not.toBe('none')
    }
  })

})

describe('the open card in a wide window (UX ask, from the real app)', () => {

  it('puts the meta, the title, the Details part, the answers and the foot in one card, in reading order', async () => {
    db = freshDb()
    const id = question(db, { context: 'Why this matters.\n'.repeat(25) })
    await bootApp(db)
    click(row(id))
    await settle()
    const card = row(id)!.querySelector('.nrow-card')!
    // release 6 (L13): meta, title, body, answers, then the foot with Details and More
    expect([...card.children].map((el) => el.className.split(' ')[0])).toEqual(['ask-meta', 'ask-title', 'nrow-card-scroll', 'nrow-card-compose', 'ask-foot'])
    expect(card.querySelectorAll(':scope > .nrow-card-compose .opt-detail')).toHaveLength(2)
  })

})

describe('the inspector head (UX ask, point 6)', () => {
  it('names the project and the agent in the card’s meta line, and the agent in Details too', async () => {
    db = freshDb()
    const id = question(db)
    question(db, { agent: 'claude-code', title: 'A second agent in the project names agents on rows' })
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    // release 6 (L6, L13): the line names no agent; the card's meta names the project, then the agent and the age
    expect(row(id)!.querySelector('.nrow-agent')).toBeNull()
    expect(row(id)!.querySelector('.nrow-card > .ask-meta')?.textContent).toContain('alpha')
    expect(row(id)!.querySelector('.nrow-card > .ask-meta')?.textContent).toContain('copilot · Asked')
    expect(row(id)!.querySelector('.card-context .card-meta')?.textContent).toContain('copilot')
  })
})

describe('shortcut tiles (UX ask, point 7)', () => {
  const keysShown = () => document.documentElement.classList.contains('keys-shown')

  it('draws the answer tiles at rest and every other tile only while Show keys is on, the shortcuts decorated either way', async () => {
    db = freshDb()
    const id = question(db)
    attachStylesheet()
    await bootApp(db)
    await showInbox()
    click(row(id))
    await settle()
    expect(rule(':root:not(.keys-shown) [data-shortcut]:not(.opt-pill)::after')).toMatch(/display:\s*none/)
    // release 2 (T8): the field's key cap always shows
    expect(rule(':root:not(.keys-shown) .floating-search-key')).toBe('')
    expect(keysShown()).toBe(false)
    const pills = [...row(id)!.querySelectorAll('.opt-pill')]
    expect(pills.map((pill) => pill.getAttribute('data-shortcut'))).toEqual(['1', '2'])
    expect(document.getElementById('needsYouTitle')?.getAttribute('data-shortcut')).toBe('G I')
    expect(buttonLabelled('Send', row(id)!)?.getAttribute('data-shortcut')).toBeTruthy()
    // release 2 (Y2): no Show keys button; F shows the keys, and Escape leaves them
    expect(document.getElementById('keyboardHints')).toBeNull()
    const typed = (k: string) => document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
    typed('f')
    expect(keysShown()).toBe(true)
    typed('Escape')
    expect(keysShown()).toBe(false)
  })
})

describe('the bar\'s agent picker (T7)', () => {
  it('names the chosen agent in its title, then All agents', async () => {
    db = freshDb()
    question(db)
    insertItem(db, { ...AGENT, agent: 'claude', kind: 'question', title: 'Another ask' })
    await bootApp(db)
    const select = document.getElementById('agentSelect') as HTMLSelectElement
    expect(select.title).toBe('All agents')
    select.value = 'claude'
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
    await settle()
    expect((document.getElementById('agentSelect') as HTMLSelectElement).title).toBe('claude')
    const again = document.getElementById('agentSelect') as HTMLSelectElement
    again.value = ''
    again.dispatchEvent(new window.Event('change', { bubbles: true }))
    await settle()
    expect((document.getElementById('agentSelect') as HTMLSelectElement).title).toBe('All agents')
  })

  it('writes the title only when it changes', async () => {
    db = freshDb()
    question(db)
    insertItem(db, { ...AGENT, agent: 'claude', kind: 'question', title: 'Another ask' })
    await bootApp(db)
    const select = document.getElementById('agentSelect') as HTMLSelectElement
    const writes: MutationRecord[] = []
    const watch = new MutationObserver((records) => writes.push(...records))
    watch.observe(select, { attributes: true, attributeFilter: ['title'] })
    // a new ask from an agent already listed repaints the frame and leaves the choice as it was
    insertItem(db, { ...AGENT, agent: 'claude', kind: 'question', title: 'A third ask' })
    await pollTick()
    await settle()
    expect(document.querySelectorAll('#needsYouList .nrow[data-card-id]')).toHaveLength(3)
    writes.push(...watch.takeRecords())
    watch.disconnect()
    expect(select.title).toBe('All agents')
    expect(writes, 'a repaint with the same choice writes no title').toHaveLength(0)
  })
})

// Task 2.3 (shared project): a path on a friend's card means nothing on this Mac, so it is drawn as plain text
describe('a friend\'s card shows paths as plain text', () => {
  const KEY = '/Users/owner/.ssh/id_ed25519'
  const TEXT = `Check ${KEY} and ~/notes/plan.md, then see #12.`
  const links = (el: Element, kind: string) => el.querySelectorAll(`[data-link-kind="${kind}"]`)

  it('an owner\'s ask links the path and a friend\'s ask, with the same words, does not, nor in its strip; its issue chip stays', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const base = { project: 'garden', agent: 'claude', kind: 'question' as const, repo: 'example/garden', detail: TEXT, context: `Background: ${KEY}`, next_step: `Open ${KEY}`, impact: TEXT, next_after: TEXT,
      options: [{ label: 'Yes', detail: `Because of ${KEY}`, recommended: true }, { label: 'No' }] }
    const mine = insertItem(db, { ...base, stream: 'main', title: `Owner asks about ${KEY}` })
    const theirs = insertItem(db, { ...base, stream: `${friend}/main`, person: friend, title: `Friend asks about ${KEY}` })
    await bootApp(db)
    await showInbox()
    click(row(mine))
    await settle()
    expect(links(row(mine)!, 'file').length).toBeGreaterThan(0)
    click(row(theirs))
    await settle()
    const card = row(theirs)!
    expect(links(card, 'file')).toHaveLength(0)
    expect(card.querySelectorAll('[data-link-path]')).toHaveLength(0)
    // the words are all still there, as text
    expect(card.textContent).toContain(`Friend asks about ${KEY}`)
    expect(card.textContent).toContain('~/notes/plan.md')
    expect(card.textContent).toContain(`Because of ${KEY}`)
    // a reference is still a link, read against the owner's repository
    expect(card.querySelector<HTMLAnchorElement>('.card-tldr-body a[data-link-kind="issue"]')?.href).toBe('https://github.com/example/garden/issues/12')
  })

  it('a friend\'s step draws its note, outcome and context as text, in the friend\'s plan and in the owner\'s', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const step = (label: string) => ({ label, status: 'blocked' as const, action_owner: 'decision' as const, next_step: `Open ${KEY}`, note: `See ${KEY}`, context: KEY, outcome: `Saw ${KEY}` })
    upsertBoard(db, { project: 'garden', stream: `${friend}/x`, agent: 'claude', title: 'Friend plan', person: friend, rows: [step('theirs')] })
    upsertBoard(db, { project: 'garden', stream: 'main', agent: 'claude', title: 'Owner plan', rows: [step('shared step')] })
    db.prepare(`UPDATE board_rows SET person = ? WHERE label = 'shared step'`).run(friend)
    upsertBoard(db, { project: 'garden', stream: 'main2', agent: 'claude', title: 'Own plan', rows: [step('mine')] })
    const rows = new Map(listBoards(db).flatMap((b) => b.rows.map((r) => [r.label, r.id] as const)))
    await bootApp(db)
    await showInbox()
    for (const label of ['theirs', 'shared step']) {
      click(row(rows.get(label)!))
      await settle()
      const card = row(rows.get(label)!)!
      expect(card.querySelectorAll('[data-link-path]'), label).toHaveLength(0)
      expect(card.textContent, label).toContain(KEY)
    }
    click(row(rows.get('mine')!))
    await settle()
    expect(row(rows.get('mine')!)!.querySelectorAll('[data-link-path]').length).toBeGreaterThan(0)
  })

  it('a prior step\'s outcome (Details, Prior steps) is text for a friend\'s step, and still a link for the owner\'s', async () => {
    db = freshDb()
    const d = db
    const friend = upsertPerson(d, 'friend@example.com', 'Friend')
    const make = (title: string, person: string | null) => {
      upsertBoard(d, { project: 'garden', stream: person ? `${person}/x` : 'main', agent: 'claude', title, ...(person ? { person } : {}),
        rows: [{ label: 'step', status: 'blocked', action_owner: 'task', note: 'first', next_step: 'do it', outcome: KEY }] })
      const board = getBoard(d, 'garden', title)!
      const advanced = advanceBoardRow(d, { project: 'garden', title, label: 'step', expectedBoardVersion: board.revision, expectedRevision: board.rows[0]!.revision,
        note: 'second', next_step: 'then this', action_owner: 'task', impact: 'why', next_after: 'then', ...(person ? { person } : {}) })
      expect(advanced.ok).toBe(true)
      return getBoard(d, 'garden', title)!.rows[0]!.id
    }
    const theirs = make('Friend plan', friend)
    const mine = make('Owner plan', null)
    await bootApp(d)
    await showInbox()
    for (const [id, linked] of [[theirs, false], [mine, true]] as const) {
      click(row(id))
      await settle()
      const history = row(id)!.querySelector('.action-history')!
      expect(history.textContent, id).toContain(KEY)
      expect(history.querySelectorAll('[data-link-path]').length > 0, id).toBe(linked)
    }
  })
})

// Shared project (#701), task 4.1: an approval is its asker's person's to give (the server's
// approval rule), and an answer says who gave it when someone else did.
describe('whose approval, and who answered (task 4.1)', () => {
  const GARDEN = { project: 'garden', stream: 'main', agent: 'claude-code' } as const
  const approval = (d: Database.Database, person: string | null, title: string) => insertItem(d, {
    ...GARDEN, ...(person ? { stream: `${person}/main`, person } : {}), kind: 'question', title, action_owner: 'approval',
    options: [{ label: 'Approve', recommended: true, detail: 'Publish the prices.' }, { label: 'Hold' }],
  })

  it('the friend\'s approval has no .option button, box, Note or star on the owner\'s page, and says who it waits for', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const theirs = approval(db, friend, 'Approve the prices?')
    const mine = approval(db, null, 'Approve the photos?')
    await bootApp(db)
    await showInbox()
    // release 6 (U10): no line draws a star
    click(row(theirs))
    await settle()
    const card = row(theirs)!
    expect(card.querySelector('.option button, .opt-pill')).toBeNull()
    expect(card.querySelector('.reply-input, [data-note-item]')).toBeNull()
    const waiting = card.querySelector<HTMLElement>('.not-yours')!
    expect(waiting.textContent).toContain('Waiting for Friend to approve')
    expect(waiting.textContent).toContain('Approve')
    expect(waiting.textContent).toContain('Publish the prices.')
    // the owner's own approval in the same project keeps its answers
    click(row(mine))
    await settle()
    expect(row(mine)!.querySelectorAll('.option button.opt-pill')).toHaveLength(2)
    expect(row(mine)!.querySelector('.not-yours')).toBeNull()
  })

  it('draws the friend\'s approval view-only: no More (snooze, pin) and no "I\'ll take a while" (task 4.3)', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    // a Copilot asker runs the answer watcher, so "I'll take a while" applies
    const theirs = insertItem(db, { ...GARDEN, agent: 'copilot', stream: `${friend}/main`, person: friend, kind: 'question', title: 'Approve the prices?',
      action_owner: 'approval', options: [{ label: 'Approve', recommended: true }, { label: 'Hold' }] })
    await bootApp(db)
    await showInbox()
    click(row(theirs))
    await settle()
    const card = row(theirs)!
    expect(card.querySelector('.not-yours')?.textContent).toContain('Waiting for Friend to approve')
    // a snooze, a pin or a stop would set the shared ask aside for Friend too
    // (release 6, L14: the card's More stays, W75, and holds none of them)
    expect(card.querySelector('.wait-stop, .wait-menu')).toBeNull()
    expect(card.querySelector('[data-press-control="clarify"], [data-press-control="decline"], .opt-pill, .reply-input')).toBeNull()
    for (const label of ['Pin for later', 'Not now · 4h', 'Tomorrow', 'Next week', 'Stop waiting']) expect(buttonLabelled(label, card), label).toBeNull()
    expect(getItem(db, theirs)?.snoozed_until ?? null).toBeNull()
  })

  // the friend answers the owner's question (their agents off in garden); a friend's own answered
  // question is not in the owner's foot (PR 4, F4), so the owner's ask is where the owner reads it
  it('says "Friend answered" over the friend\'s answer, and keeps "You answered" for the owner\'s', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    const theirs = insertItem(db, { ...GARDEN, kind: 'question', title: 'Which seeds?', action_owner: 'decision' })
    const mine = insertItem(db, { ...GARDEN, kind: 'question', title: 'Which pots?', action_owner: 'decision' })
    replyItem(db, theirs, 'Tomatoes', undefined, 'answer', undefined, undefined, friend)
    replyItem(db, mine, 'Clay', undefined, 'answer')
    await bootApp(db)
    await showInbox()
    for (const [id, label] of [[theirs, 'Friend answered'], [mine, 'You answered:']] as const) {
      click(row(id))
      await settle()
      expect(row(id)!.querySelector('.reply-block')?.textContent, id).toContain(label)
    }
  })

  it('says "Friend answered" over the friend\'s answer on a step of the owner\'s plan', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    upsertBoard(db, { ...GARDEN, title: 'Seed catalogue', rows: [
      { label: 'Pick the seeds', status: 'blocked', note: 'Pick.', next_step: 'Pick the seeds', action_owner: 'decision' },
    ] })
    // the owner's own step, answered by the friend (PR 4, F4: a friend's own answered step leaves the owner's foot)
    const step = getBoard(db, 'garden', 'Seed catalogue')!.rows[0]!
    annotateBoardRow(db, step.id, 'Tomatoes', 'answer', undefined, undefined, friend)
    await bootApp(db)
    await showInbox()
    click(row(step.id))
    await settle()
    const said = row(step.id)!.querySelector('.annotation')
    expect(said?.textContent).toContain('Friend answered')
    expect(said?.textContent).toContain('Tomatoes')
  })
})
