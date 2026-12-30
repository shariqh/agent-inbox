// @vitest-environment jsdom
// #701 slice 5: the hub's own page as a guest's Mac shows it. The real scoped viewer serves it
// (createViewer with `scope`, as the remote entry builds one per guest), so /api/version carries the
// guest's projects and every answer the scope tag. Values are synthetic: garden and kitchen.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getBoard, getItem, insertItem, upsertBoard } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { answerInput, bootApp, click, freshDb, holdPast, pollTick, row, sendButton, settle, type, useDomTest } from './harness.js'
import { scratchDir } from '../scratch.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

const AGENT = { stream: '', agent: 'claude-code' }

/** Boots the page on a guest's viewer whose list the test can change, recording every read. */
async function bootGuest(d: Database.Database, first: string[]) {
  const home = scratchDir('guest-hub-home-')
  let viewer = createViewer(d, { agentHome: home, scope: first, guestOf: () => ({ login: 'friend@example.com', name: null, projects: first, agents: [] }) })
  const urls: string[] = []
  // while this Mac's main checks the hub again it sends no device header, and the hub refuses
  let withheld = false
  await bootApp(d, {
    interceptFetch: async (input, init) => {
      urls.push(String(input))
      if (withheld && String(input) === '/api/version') return new Response('Forbidden', { status: 403 })
      return await viewer.request(String(input), init)
    },
  })
  return {
    urls,
    share(projects: string[]) { viewer = createViewer(d, { agentHome: home, scope: projects, guestOf: () => ({ login: 'friend@example.com', name: null, projects, agents: [] }) }) },
    withhold(on: boolean) { withheld = on },
  }
}

describe('a hub that shares some projects with this Mac (#701)', () => {
  it('offers no Chats and never reads them', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...AGENT, kind: 'question', title: 'Which bed first?' })
    const guest = await bootGuest(db, ['garden'])
    click(document.querySelector('.tab[data-tab="find"]'))
    await settle()
    expect((document.querySelector('#find [data-find-chip="chats"]') as HTMLElement).hidden).toBe(true)
    location.hash = '#chats'
    await settle()
    expect(guest.urls.some((url) => url.startsWith('/api/chats'))).toBe(false)
  })

  it('reads /api/version again within one poll when the owner changes what it shares', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...AGENT, kind: 'question', title: 'Which bed first?' })
    const guest = await bootGuest(db, ['garden', 'kitchen'])
    const versions = () => guest.urls.filter((url) => url === '/api/version').length
    const before = versions()
    await pollTick()
    expect(versions()).toBe(before)
    guest.share(['garden'])
    await pollTick()
    await settle()
    expect(versions()).toBe(before + 1)
  })

  // a new scope tag makes this Mac's main check the hub again, and until it passes the hub refuses
  // the page's /api/version: the page stays a guest's, and reads the new list once it is online
  it('stays a guest\'s page while the connection is checked again, and reads the new list once it is online', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...AGENT, kind: 'question', title: 'Which bed first?' })
    const desk: { changed: ((answer: unknown) => void) | null } = { changed: null }
    const online = { mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: {
        available: async () => ({ open: false }), connection: async () => ({ ...online }), retry: async () => ({ ok: false }),
        onConnection: (callback: (answer: unknown) => void) => { desk.changed = callback; return () => {} },
      },
    })
    const guest = await bootGuest(db, ['garden', 'kitchen'])
    await pollTick()
    await settle()
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    const versions = () => guest.urls.filter((url) => url === '/api/version').length

    guest.withhold(true)
    guest.share(['garden'])
    await pollTick()
    await settle()
    const refused = versions()
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)

    guest.withhold(false)
    desk.changed!({ ...online })
    await settle()
    await settle()
    expect(versions()).toBe(refused + 1)
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    // read once: another online answer reads nothing more
    desk.changed!({ ...online })
    await settle()
    expect(versions()).toBe(refused + 1)
  })

  it('keeps an answer sent on a project the owner stopped sharing, and says why', async () => {
    db = freshDb()
    const id = insertItem(db, { project: 'kitchen', ...AGENT, kind: 'question', title: 'Which pan?' })
    const guest = await bootGuest(db, ['garden', 'kitchen'])
    click(row(id))
    await settle()
    type(answerInput(id), 'The iron one.')
    guest.share(['garden'])
    click(sendButton(id))
    await settle()
    await holdPast()
    expect(getItem(db, id)).toMatchObject({ status: 'open', reply: null })
    const fold = document.querySelector('.stale-drafts-fold')?.textContent ?? ''
    expect(fold).toContain('This project is no longer shared with you')
    expect(fold).toContain('The iron one.')
    // the hub did not restart: the page must not hold a reload behind the kept answer
    await pollTick()
    await settle()
    expect(document.getElementById('pauseHint')?.textContent ?? '').not.toContain('Viewer updated')
  })

  it('offers no Retry for an answer kept because its project was unshared, only Copy and Discard, until it is shared again', async () => {
    db = freshDb()
    const id = insertItem(db, { project: 'kitchen', ...AGENT, kind: 'question', title: 'Which pan?' })
    const guest = await bootGuest(db, ['garden', 'kitchen'])
    click(row(id))
    await settle()
    type(answerInput(id), 'The iron one.')
    guest.share(['garden'])
    click(sendButton(id))
    await settle()
    await holdPast()
    const buttons = () => [...document.querySelectorAll('.stale-drafts-fold .stale-draft-line button')].map((b) => b.textContent)
    expect(document.querySelector('.stale-drafts-fold')?.textContent).toContain('The iron one.')
    expect(buttons()).toEqual(['Copy', 'Discard'])
    expect(document.querySelector('.stale-drafts-help')?.textContent).toBe('Copy copies the text; Discard removes an entry for good.')
    guest.share(['garden', 'kitchen'])
    await pollTick()
    await settle()
    await pollTick()
    await settle()
    expect(buttons()).toContain('Retry')
  })

  // H20: a held step's write never lands on a project the owner stopped sharing during the hold
  it('never marks a held step of a project the owner stopped sharing during the hold', async () => {
    db = freshDb()
    upsertBoard(db, { project: 'kitchen', ...AGENT, title: 'Kitchen plan', rows: [
      { label: 'Season the pan', status: 'blocked', next_step: 'Season it', action_owner: 'task' },
    ] } as never)
    const step = getBoard(db, 'kitchen', 'Kitchen plan')!.rows[0]!
    const guest = await bootGuest(db, ['garden', 'kitchen'])
    click(row(step.id))
    await settle()
    click(row(step.id)!.querySelector('[data-press-control="handled"]'))
    await settle()
    expect(document.querySelector('#undoLine .undo-words')?.textContent).toBe('Marked done · Season the pan')
    guest.share(['garden'])
    await pollTick()
    await settle()
    await holdPast()
    expect(getBoard(db, 'kitchen', 'Kitchen plan')!.rows[0]!.handled_at ?? null).toBeNull()
  })

  it('says no sessions in plain words, not the owner\'s set-up advice', async () => {
    db = freshDb()
    insertItem(db, { project: 'garden', ...AGENT, kind: 'question', title: 'Which bed first?' })
    await bootGuest(db, ['garden'])
    await pollTick()
    await settle()
    const text = [...document.querySelectorAll('.ah-empty-text')].map((el) => el.textContent).join(' ')
    expect(text).toContain('No sessions in the projects shared with you.')
    expect(text).not.toContain('MCP server')
  })
})
