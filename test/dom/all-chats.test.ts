// @vitest-environment jsdom
// #787 All view, release 2, PR 5: the chats of both Macs on Find's Chats chip (pictures A and B). The
// laptop is the harness's own viewer and studio a second real viewer behind the fake channel; both list
// chats from a stand-in index that reads no file. Presses are real input events. Synthetic values:
// studio `ab12cd34`; projects garden, kitchen, orchard.
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatEntry } from '../../src/chat-index.js'
import { HUB, freshDb } from '../all-fixtures.js'
import { T0, chatRowFor, openFindChats, useDomTest } from './harness.js'
import { bootAll, useAllBridges } from './all-page.js'
import type { AllPage } from './all-page.js'

useDomTest()
useAllBridges()
afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard')
})

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ago = (minutes: number) => new Date(T0 - minutes * 60_000).toISOString()

function chat(n: number, minutes: number, over: Partial<ChatEntry> = {}): ChatEntry {
  return {
    id: uuid(n), tool: 'claude', title: `Chat ${n}`, titleAuto: false, project: 'garden', cwd: '/Users/owner/garden', branch: 'main',
    createdAt: ago(600), lastActiveAt: ago(minutes), live: false, pr: null, hidden: [], ...over,
  }
}

// picture A: seven rows, studio's first
const LAPTOP = [
  chat(1, 2, { title: 'Draft the watering schedule', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
  chat(2, 60, { title: 'Sort the pantry list', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
  chat(3, 300, { title: 'Fix seed tray' }),
]
const STUDIO = [
  chat(11, 1, { title: 'Map the drip line layout' }),
  chat(12, 38, { title: 'Write up the pear pruning', project: 'orchard', cwd: '/Users/owner/orchard' }),
  chat(13, 120, { title: 'Price a new worktop', project: 'kitchen', cwd: '/Users/owner/kitchen' }),
  chat(14, 240, { title: 'Fix seed tray' }),
]

const titles = () => [...document.querySelectorAll<HTMLElement>('#findList > .find-row[data-find-type="chat"] .find-title')].map((el) => el.textContent)

const chatReads = (page: AllPage) => page.fetched.map((read) => read.url).filter((url) => /^\/api\/(all\/)?chats/.test(url))

describe('Chats from both Macs in All', () => {
  it('lists both Macs\' chats newest first', async () => {
    await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    expect(titles()).toEqual([
      'Map the drip line layout', 'Draft the watering schedule', 'Write up the pear pruning', 'Sort the pantry list',
      'Price a new worktop', 'Fix seed tray', 'Fix seed tray',
    ])
    // studio's rows hold its chats under the prefixed id
    expect(chatRowFor(`claude:${HUB}_${uuid(11)}`)).not.toBeNull()
    expect(chatRowFor(`claude:${uuid(1)}`)).not.toBeNull()
  })

  it('reads /api/all/chats in All and /api/chats on This Mac', async () => {
    const all = await bootAll(freshDb(), freshDb(), { laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    // Settings' token count is on by default, so the read asks for it
    expect(chatReads(all)).toEqual(['/api/all/chats?usage=1'])
  })

  it('reads /api/chats on This Mac', async () => {
    const page = await bootAll(freshDb(), freshDb(), { mode: 'this', laptopChats: LAPTOP, studioChats: STUDIO })
    await openFindChats()
    expect(chatReads(page)).toEqual(['/api/chats?usage=1'])
    expect(titles()).toEqual(['Draft the watering schedule', 'Sort the pantry list', 'Fix seed tray'])
  })
})
