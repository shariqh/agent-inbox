// @vitest-environment jsdom
// test/dom/settings-one-place-keys.test.ts — Settings slice 2, decision 1, by the keyboard: G S on the hub's page
// takes the same way as its Settings button (showPanel('setup') holds the guard), and falls back the same way.
// In its own file, one boot per file: the DOM harness keeps every boot's document listeners for the whole file.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

const key = (name: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
const settingsOpen = () => !(document.getElementById('setup')?.hidden ?? true)

describe('G S on the hub’s page', () => {
  it('asks main for This Mac’s Settings, and opens the hub page’s own only when main says no', async () => {
    const answers: unknown[] = [{ ok: true }, { ok: false, reason: 'no_gesture' }]
    const openSettings = vi.fn(async () => answers.shift())
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: {
        available: async () => ({ open: false }),
        connection: async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.4.0' }),
        onConnection: () => () => {},
        openSettings,
      },
    })
    db = freshDb()
    insertItem(db, { project: 'alpha', agent: 'claude', stream: 'main', kind: 'question', title: 'Ship it?', detail: 'One ask.' })
    await bootApp(db)
    key('g')
    key('s')
    await settle()
    expect(openSettings).toHaveBeenCalledTimes(1)
    expect(settingsOpen()).toBe(false)
    key('g')
    key('s')
    await settle()
    expect(openSettings).toHaveBeenCalledTimes(2)
    expect(settingsOpen()).toBe(true)
  })
})
