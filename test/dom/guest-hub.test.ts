// @vitest-environment jsdom
// #701 slice 5: the hub's own page as a guest's Mac shows it. The real scoped viewer serves it
// (createViewer with `scope`, as the remote entry builds one per guest), so /api/version carries the
// guest's projects and every answer the scope tag. Values are synthetic: garden and kitchen.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { getItem, insertItem } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { answerInput, bootApp, click, freshDb, pollTick, row, sendButton, settle, type, useDomTest } from './harness.js'
import { scratchDir } from '../scratch.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { stream: '', agent: 'claude-code' }

/** Boots the page on a guest's viewer whose list the test can change, recording every read. */
async function bootGuest(d: Database.Database, first: string[]) {
  const home = scratchDir('guest-hub-home-')
  let viewer = createViewer(d, { agentHome: home, scope: first })
  const urls: string[] = []
  await bootApp(d, {
    interceptFetch: async (input, init) => {
      urls.push(String(input))
      return await viewer.request(String(input), init)
    },
  })
  return { urls, share(projects: string[]) { viewer = createViewer(d, { agentHome: home, scope: projects }) } }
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
    await settle()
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
    await settle()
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
