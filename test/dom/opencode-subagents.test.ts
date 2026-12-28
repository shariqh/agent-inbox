// @vitest-environment jsdom
// Issue #709, through the real viewer over a real DB: an opencode subagent session that calls
// Agent Inbox is a line under its parent's card (folded, with a count, and no composer), never a
// card of its own; and the two rows that are deliberately not message targets (an opencode
// server's process session, and a row written before the handshake named its client) say so,
// instead of asking for a restart that would change nothing. The viewer's read of opencode's
// sessions table is stood in for by a reader that answers from a fixed map.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { recordActivityCall, upsertActivity } from '../../src/store.js'
import type { OpencodeSessionReader } from '../../src/opencode-sessions.js'
import { bootApp, click, freshDb, pollTick, searchFor, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

// opencode's own sessions: ses_child is a subagent of ses_parent
const PARENTS = new Map<string, string | null>([['ses_parent', null], ['ses_child', 'ses_parent'], ['ses_other', null]])
const reader: OpencodeSessionReader = (ids) => new Map(ids.filter((id) => PARENTS.has(id)).map((id) => [id, PARENTS.get(id)!]))

function work(d: Database.Database, session: string, doing: string, extra: Record<string, unknown> = {}): void {
  const row = { session, project: 'alpha', stream: 'main', agent: 'opencode', doing, idle: false, receives_messages: true, ...extra }
  upsertActivity(d, row)
  recordActivityCall(d, session)
  upsertActivity(d, row)
}

const card = (session: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].find((el) => el.dataset.sessionCard === `session:${session}`) ?? null
const cardIds = (): string[] => [...document.querySelectorAll<HTMLElement>('#dashboard [data-session-card]')].map((el) => el.dataset.sessionCard!)
const composer = (session: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('#dashboard .dash-focus .msg-composer')].find((el) => el.dataset.msgSession === session)

describe('opencode subagent sessions under their parent card (#709)', () => {
  it('draws a subagent session as a folded line on its parent card, with no card and no composer of its own', async () => {
    db = freshDb()
    work(db, 'oc-parent', 'Porting the importer', { host_session: 'ses_parent' })
    work(db, 'oc-child', 'Reading the schema', { host_session: 'ses_child' })
    work(db, 'oc-other', 'Writing the docs', { host_session: 'ses_other' })
    await bootApp(db, { viewer: { opencodeSessions: reader } })

    expect(cardIds().sort()).toEqual(['session:oc-other', 'session:oc-parent'])
    const fold = card('oc-parent')!.querySelector<HTMLDetailsElement>('details.sc-subs')!
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')?.textContent).toBe('▸ 1 subagent session')
    expect([...fold.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Reading the schema'])
    expect(fold.querySelector('.msg-composer, textarea, button, [data-ah-action]')).toBeNull()
    expect(card('oc-other')!.querySelector('details.sc-subs')).toBeNull()

    // opened, it stays open across a poll that changes what the subagent does
    fold.open = true
    fold.dispatchEvent(new Event('toggle'))
    work(db, 'oc-child', 'Checking the migration', { host_session: 'ses_child' })
    await pollTick()
    const again = card('oc-parent')!.querySelector<HTMLDetailsElement>('details.sc-subs')!
    expect(again.open).toBe(true)
    expect([...again.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Checking the migration'])
  })

  it('without a reading of opencode\'s sessions, the subagent session keeps its own card', async () => {
    db = freshDb()
    work(db, 'oc-parent', 'Porting the importer', { host_session: 'ses_parent' })
    work(db, 'oc-child', 'Reading the schema', { host_session: 'ses_child' })
    await bootApp(db, { viewer: { opencodeSessions: () => null } })
    expect(cardIds().sort()).toEqual(['session:oc-child', 'session:oc-parent'])
    expect(document.querySelector('details.sc-subs')).toBeNull()
  })
})

// review of #728: the card that shows a session is not the session a message goes to
describe('jumping to an opencode subagent session (#709)', () => {
  const panel = (): HTMLElement => document.querySelector('#dashboard .dash-focus') as HTMLElement
  const visible = (el: Element | null | undefined): boolean => Boolean(el) && !el!.closest('[hidden]')

  async function jump(query: string, title: string): Promise<void> {
    await searchFor(query)
    const option = [...document.querySelectorAll<HTMLElement>('#searchResults [role="option"]')]
      .find((el) => el.querySelector('.search-result-main')?.textContent === title)
    expect(option, `${query} → ${title}`).toBeTruthy()
    click(option)
    await settle()
  }

  it('reveals the parent card with the fold open and the child marked, and offers no composer that would reach the parent', async () => {
    db = freshDb()
    work(db, 'oc-parent', 'Porting the importer', { host_session: 'ses_parent' })
    work(db, 'oc-child', 'Reading the schema', { host_session: 'ses_child' })
    const bridge = await bootApp(db, { viewer: { opencodeSessions: reader } })
    click(document.querySelector('.tab[data-tab="dashboard"]'))
    await settle()

    // release 4: a Session row is found by a plain search; the typed prefix is gone
    await jump('reading', 'Reading the schema')
    expect(panel().dataset.session).toBe('oc-child')
    expect(panel().dataset.card).toBe('session:oc-parent')
    const fold = card('oc-parent')!.querySelector<HTMLDetailsElement>('details.sc-subs')!
    expect(fold.open).toBe(true)
    const marked = [...fold.querySelectorAll<HTMLElement>('li.sel')]
    expect(marked.map((li) => [li.dataset.subSession, li.getAttribute('aria-current')])).toEqual([['oc-child', 'true']])
    // no composer at all: not one for the child, and not the parent's under the child's name
    expect(visible(panel().querySelector('.dash-focus-message'))).toBe(false)
    expect([...panel().querySelectorAll<HTMLElement>('.msg-composer')].filter(visible)).toEqual([])
    const note = panel().querySelector('.dash-focus-sub')
    expect(visible(note)).toBe(true)
    expect(note?.textContent).toBe('Subagent session: Reading the schema. It is shown on its parent session’s card and takes no messages here. To message the parent session, open the card itself.')
    await pollTick()
    expect(visible(panel().querySelector('.dash-focus-message'))).toBe(false)
    expect(bridge.posts.filter((p) => p.url.includes('/messages'))).toEqual([])

    // the parent card's own Message reaches the parent, and says so by its own session
    click(card('oc-parent')!.querySelector('[data-ah-action="message"]'))
    await settle()
    expect(panel().dataset.session).toBe('oc-parent')
    expect(visible(panel().querySelector('.dash-focus-sub'))).toBe(false)
    const composers = [...panel().querySelectorAll<HTMLElement>('.msg-composer')].filter(visible)
    expect(composers.map((el) => el.dataset.msgSession)).toEqual(['oc-parent'])
  })
})

describe('rows that are not message targets say so (#709)', () => {
  async function delivery(session: string): Promise<[string | null | undefined, string | null | undefined, boolean | undefined]> {
    click(card(session))
    await settle()
    const el = composer(session)
    return [el?.querySelector('.msg-delivery')?.textContent, el?.querySelector('.msg-delivery')?.getAttribute('data-state'), el?.querySelector('textarea')?.disabled]
  }

  it.each([
    ['an opencode server\'s process session', { agent: 'opencode' },
      'Not a message target: this stands for OpenCode’s server, not one of its sessions. Message the session’s own card.'],
    ['a row written before the handshake named its client', { agent: 'unknown' },
      'Not a message target: this session has not finished connecting to Agent Inbox yet.'],
  ])('%s: no Message button, and the panel says it is not a message target', async (_label, fields, text) => {
    db = freshDb()
    work(db, 'plain', 'Doing a thing', { ...fields, receives_messages: undefined })
    await bootApp(db)
    expect(card('plain')!.querySelector('[data-ah-action="message"]')).toBeNull()
    expect(await delivery('plain')).toEqual([text, 'none', true])
    expect(document.body.textContent).not.toContain('restart this session')
  })

  it('a session on an older build still asks for the restart', async () => {
    db = freshDb()
    work(db, 'older', 'Doing a thing', { agent: 'copilot', receives_messages: undefined })
    await bootApp(db)
    expect(card('older')!.querySelector('[data-ah-action="message"]')).not.toBeNull()
    expect(await delivery('older')).toEqual(['Can’t receive: restart this session to load v2.2.0 or later.', 'cannot', true])
  })
})
