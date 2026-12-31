// @vitest-environment jsdom
// Release 6, pull request 2 (K8): a guest's X sends nothing and stages nothing. A key test that reaches initKeys is
// its file's only one (W47), so this sits apart from guest-controls. Values are synthetic: garden.
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { bootApp, freshDb, pollTick, settle, useDomTest } from './harness.js'
import { scratchDir } from '../scratch.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

/** A guest's (or with `scope` undefined, the owner's paired Mac's) view of the hub's page on `d`, recording every request. */
async function boot(d: Database.Database, scope: string[] | undefined, agents: string[] = []) {
  // the hub view's bridge, as electron/remote-preload.cjs exposes it
  const answer = { mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: { available: async () => ({ open: false }), connection: async () => ({ ...answer }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
  })
  const viewer = createViewer(d, { agentHome: scratchDir('guest-x-key-home-'), ...(scope ? { scope, guestOf: () => ({ login: 'friend@example.com', name: null, projects: scope, agents }) } : {}) })
  const requests: Array<{ method: string; url: string }> = []
  await bootApp(d, {
    interceptFetch: async (input, init) => {
      requests.push({ method: (init?.method ?? 'GET').toUpperCase(), url: String(input) })
      return await viewer.request(String(input), init)
    },
  })
  await pollTick()
  await settle()
  return requests
}

describe('a guest’s X (K8)', () => {
  it('sends nothing on X from a guest, and shows no staged state', async () => {
    db = freshDb()
    insertItem(db, {
      project: 'garden', stream: '', agent: 'claude-code', kind: 'question', title: 'Which bed first?',
      options: [{ label: 'Front bed' }, { label: 'Back bed' }],
    })
    const requests = await boot(db, ['garden'])
    const title = document.getElementById('askTitle')!
    title.focus()
    title.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
    await settle()
    expect(requests.filter((r) => r.method === 'POST')).toEqual([])
    expect(document.querySelector('.staged')).toBeNull()
  })
})
