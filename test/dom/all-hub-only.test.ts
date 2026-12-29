// @vitest-environment jsdom
// #787 All view, Task 6.3: what only one Mac can do. Studio's approval is answered in studio's Inbox,
// never signed here; studio's paths and its attach command are text naming studio; a file link this
// page does open names the Mac its record is on, for main's own check; Archive all says per Mac what
// failed; the tokens line says it is This Mac's (the Chats chip lists both Macs' chats). Presses are real input events.
// Synthetic values: studio `ab12cd34`; projects garden, orchard.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import {
  createLaunch, endActivity, fileLaunchAsk, getBoard, insertItem, recordActivityCall, setActivityPlace, upsertActivity, upsertBoard,
} from '../../src/store.js'
import { HUB, freshDb } from '../all-fixtures.js'
import { T0, advanceClock, row, settle, showAgents, useDomTest } from './harness.js'
import { bootAll, press } from './all-page.js'
import type { AllPage } from './all-page.js'

useDomTest()
afterEach(() => {
  for (const name of ['agentInboxConnect', 'agentInboxShared', 'agentInboxDesk', 'agentInboxLaunch', 'agentInboxLinks']) {
    Reflect.deleteProperty(window, name)
  }
})

const LAUNCH = '11111111-2222-4333-8444-555555555555'
const DAY = 24 * 60 * 60 * 1000

function launchAsk(d: Database.Database): string {
  createLaunch(d, {
    id: LAUNCH, host: 'copilot', project: 'orchard', stream: 'main', cwd: '/work/orchard', mode: 'ask', budgetActiveMs: 60_000,
    budgetToolCalls: 5, prompt: 'Prune it.', specVersion: 1, driverPid: 1,
  })
  return fileLaunchAsk(d, LAUNCH, {
    project: '@sessions', stream: 'orchard · main', agent: 'copilot', kind: 'question', title: 'Allow copilot to run `npm test`?',
    detail: 'A session Agent Inbox drives is waiting for your approval.', next_step: 'Approve or decline in the Agent Inbox app.',
    action_owner: 'approval', impact: 'The agent waits until you answer.',
    options: [{ label: 'Allow once', detail: 'Lets this one tool call run.' }, { label: 'Deny', detail: 'Declining stops the agent’s current turn.' }],
  }, [{ optionId: 'allow_once', label: 'Allow once' }, { optionId: 'reject_once', label: 'Deny' }]).itemId
}

// main's launch bridge with the sessions switch on: the approve spy must never be called for studio
function launchBridge() {
  const approve = vi.fn(async (_value: unknown) => ({ ok: true }))
  const api = {
    available: vi.fn(async () => ({ owned: true, enabled: true, available: true, canEnable: true })),
    onStartProgress: vi.fn(() => true),
    start: vi.fn(async () => ({ ok: false })),
    stop: vi.fn(async () => ({ ok: false })),
    approve,
  }
  Object.defineProperty(window, 'agentInboxLaunch', { configurable: true, value: api })
  return approve
}

// main's link bridge, in the viewer this app owns
function linkBridge() {
  const open = vi.fn(async (_request: unknown) => ({ ok: true, action: 'opened' }))
  Object.defineProperty(window, 'agentInboxLinks', { configurable: true, value: { open, filesAvailable: async () => true } })
  return open
}

const posts = (page: AllPage) => page.bridge.posts.map((p) => p.url)
const errorText = (id: string) => row(id)?.querySelector<HTMLElement>(`.write-error[data-error-for="${id}"]`)?.textContent ?? ''

describe('a studio approval is answered on studio', () => {
  it('shows a studio approval without buttons, with Show studio', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const id = `${HUB}_${launchAsk(studio)}`
    const approve = launchBridge()
    const page = await bootAll(laptop, studio)
    press(row(id))
    await settle()
    const box = row(id)!.querySelector<HTMLElement>('.mac-approval')!
    expect(box.querySelector('.mac-approval-head')!.textContent).toBe('Answer on studio')
    expect(box.querySelector('.mac-approval-line')!.textContent)
      .toBe('This session runs on studio, and this app drives it there. Approve or deny it in studio’s Inbox.')
    expect(row(id)!.querySelector('.opt-pill')).toBeNull()
    expect([...row(id)!.querySelectorAll('button')].map((el) => el.textContent)).not.toContain('Allow once')
    const show = box.querySelector<HTMLButtonElement>('.mac-approval-show')!
    expect(show.textContent).toBe('Show studio')
    press(show)
    await settle()
    expect(page.connect.show).toHaveBeenCalledTimes(1)
    expect(page.connect.show).toHaveBeenCalledWith('ab12cd34')
    expect(approve).not.toHaveBeenCalled()
  })

  it('never calls the approve bridge for a studio item', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const id = `${HUB}_${launchAsk(studio)}`
    const approve = launchBridge()
    const page = await bootAll(laptop, studio)
    press(row(id))
    await settle()
    // the keyboard's option keys: the same press as a pill would be
    for (const key of ['1', '2']) document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await settle()
    expect(approve).not.toHaveBeenCalled()
    expect(posts(page).filter((url) => url.includes('/reply'))).toEqual([])
    expect(errorText(id)).toBe('This approval is answered on its own Mac.')
  })
})

describe('studio\'s paths are text naming studio', () => {
  // the merged reads with every record's `mac` turned to 'this': only the prefixed ids still say studio
  let rewritten = 0
  const thisMacEverywhere: Parameters<typeof bootAll>[2] = {
    boot: {
      interceptFetch: async (_input, _init, next) => {
        const res = await next()
        if (res.status !== 200 || !String(res.headers.get('content-type')).includes('json')) return res
        const body = await res.text()
        const text = body.replaceAll(`"mac":"${HUB}"`, '"mac":"this"')
        if (text !== body) rewritten += 1
        return new Response(text, { status: res.status, headers: res.headers })
      },
    },
  }

  it('draws a studio file link as text', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const open = linkBridge()
    const mine = insertItem(laptop, { project: 'garden', stream: '', agent: 'planter', kind: 'question', title: 'Water the beds?', detail: 'See /Users/s/garden/beds.md first.' })
    advanceClock()
    const theirs = insertItem(studio, { project: 'orchard', stream: '', agent: 'planter', kind: 'question', title: 'Prune the pears?', detail: 'See /Users/s/orchard/pears.md first.' })
    advanceClock()
    upsertBoard(studio, {
      project: 'orchard', stream: 'main', agent: 'planter', title: 'Spring planting', repoRoot: '/Users/s/orchard',
      rows: [{ label: 'Choose the rootstock', status: 'blocked', note: 'Read docs/rootstock.md and pick one.' }],
    })
    const rowId = `${HUB}_${getBoard(studio, 'orchard', 'Spring planting')!.rows[0]!.id}`
    await bootAll(laptop, studio, thisMacEverywhere)
    expect(rewritten).toBeGreaterThan(0)

    const studioCard = `${HUB}_${theirs}`
    press(row(studioCard))
    await settle()
    expect(row(studioCard)!.querySelector('[data-link-kind="file"], [data-link-action]')).toBeNull()
    expect(row(studioCard)!.textContent).toContain('/Users/s/orchard/pears.md (on studio)')

    press(row(rowId))
    await settle()
    expect(row(rowId)!.querySelector('[data-link-kind="file"], [data-link-action]')).toBeNull()
    expect(row(rowId)!.textContent).toContain('docs/rootstock.md (on studio)')

    // This Mac's own file link still opens, and names This Mac to main
    press(row(mine))
    await settle()
    const link = row(mine)!.querySelector<HTMLElement>('.card-tldr [data-link-kind="file"]')!
    expect(link.dataset.linkMac).toBe('this')
    press(link)
    await settle()
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith({ kind: 'file', path: '/Users/s/garden/beds.md', reveal: false, mac: 'this' })
  })

  it('shows a studio session\'s attach command as text naming studio, with no Copy', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    upsertActivity(studio, { session: 'dig-1', project: 'orchard', stream: 'main', agent: 'planter', doing: 'Pruning the pears', idle: false, claim: true })
    recordActivityCall(studio, 'dig-1')
    setActivityPlace(studio, 'dig-1', { desk: 'api', remote_session: 'session_abc123' })
    await bootAll(laptop, studio)
    const card = [...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === `session:${HUB}_dig-1`)!
    press(card.querySelector('.sc-doing'))
    await settle()
    const place = document.querySelector<HTMLElement>('#dashFocus .sp-place')!
    expect(place.textContent).toContain("tmux attach -t '=api' (on studio)")
    expect(place.querySelector('button')).toBeNull()
    expect(place.querySelector('a')!.textContent).toBe('Open in claude.ai')
  })
})

describe('Archive all, Chats and tokens in All', () => {
  it('reports Archive all per Mac', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    upsertBoard(laptop, { project: 'garden', stream: 'main', agent: 'planter', title: 'Quiet beds', rows: [{ label: 'Weed', status: 'tracked' }] })
    upsertBoard(studio, { project: 'orchard', stream: 'main', agent: 'planter', title: 'Quiet pears', rows: [{ label: 'Prune', status: 'tracked' }] })
    upsertBoard(studio, { project: 'orchard', stream: 'main', agent: 'planter', title: 'Quiet plums', rows: [{ label: 'Thin', status: 'tracked' }] })
    advanceClock(8 * DAY)
    const page = await bootAll(laptop, studio)
    page.channel.failWrites('not_sent')
    press(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    const archiveAll = () => document.getElementById('plans-archive-stalled')!
    press(archiveAll())
    expect(archiveAll().textContent).toBe('Really archive 3 plans?')
    await vi.advanceTimersByTimeAsync(500)
    press(archiveAll())
    await settle()
    expect(document.querySelector('#boards .plans-notice')!.firstChild!.textContent).toBe('Archived 1 of 3 plans. 2 on studio could not be archived.')
  })

  it('heads the Chats chip plainly and labels the tokens line This Mac', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    // an hour of Claude Code time on This Mac, ended
    vi.setSystemTime(T0 - 2 * 60 * 60_000)
    upsertActivity(laptop, { session: 'dig-1', project: 'garden', stream: 'main', agent: 'claude-code', doing: 'Digging' })
    vi.setSystemTime(T0 - 60 * 60_000)
    endActivity(laptop, 'dig-1')
    vi.setSystemTime(T0)
    // in All the card reads the merged route, whose answer says studio's tokens are not in the sum
    const usage = {
      timeline: { startMs: Date.now() - DAY, bucketMs: 5 * 60_000, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: true, uncounted: 0 },
      usage_macs: [{ mac: 'this', added: true, why: null, tokens: {} }, { mac: HUB, added: false, why: 'update', tokens: null }],
    }
    await bootAll(laptop, studio, {
      boot: {
        interceptFetch: async (input, _init, next) => String(input).startsWith('/api/all/usage')
          ? new Response(JSON.stringify(usage), { headers: { 'content-type': 'application/json' } })
          : next(),
      },
    })
    // release 5 (A4, A9): the card and its usage read are on Agents
    await showAgents()
    expect(document.querySelector('#find [data-find-chip="chats"]')!.textContent).toBe('Chats')
    // release 5 (A5, F7): the Tokens tile carries the sum, and the by-tool legend the studio line
    const tokens = document.querySelector<HTMLElement>('#agentsStats .stat[data-figure="tokens"]')!
    expect([tokens.querySelector('.stat-word')?.textContent, tokens.querySelector('.stat-sub')!.textContent]).toEqual(['calculating…', 'This Mac only'])
    expect(document.querySelector('#agentsUsage .at-legend li[data-tool="mac"]')!.textContent).toBe('studio: update to add its figures')
  })

  it('keeps the plain words outside All', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    await bootAll(laptop, studio, { mode: 'this' })
    expect(document.querySelector('#find [data-find-chip="chats"]')!.textContent).toBe('Chats')
    // release 5 (A5, F7): only All's Tokens tile says This Mac only
    expect(document.querySelector('#agentsStats .stat[data-figure="tokens"] .stat-sub')!.textContent).not.toBe('This Mac only')
  })
})

describe('outside All, ids that look prefixed are This Mac\'s', () => {
  it('keeps a session 1a2b3c4d_work\'s Copy attach command and its file links', async () => {
    const laptop = freshDb()
    const studio = freshDb()
    const open = linkBridge()
    upsertActivity(laptop, { session: '1a2b3c4d_work', project: 'garden', stream: 'main', agent: 'planter', doing: 'Weeding the beds', idle: false, claim: true })
    recordActivityCall(laptop, '1a2b3c4d_work')
    setActivityPlace(laptop, '1a2b3c4d_work', { desk: 'api', remote_session: 'session_abc123' })
    const id = insertItem(laptop, {
      project: 'garden', stream: 'main', agent: 'planter', kind: 'question', title: 'Water the beds?', session: '1a2b3c4d_work',
      detail: 'See /Users/s/garden/beds.md first.',
    })
    await bootAll(laptop, studio, { mode: 'this' })
    press(row(id))
    await settle()
    expect(row(id)!.textContent).not.toContain('(on ')
    const link = row(id)!.querySelector<HTMLElement>('.card-tldr [data-link-kind="file"]')!
    expect(link.dataset.linkMac).toBeUndefined()
    press(link)
    await settle()
    // the request is the one main has always had: no `mac`
    expect(open).toHaveBeenCalledWith({ kind: 'file', path: '/Users/s/garden/beds.md', reveal: false })
    const card = [...document.querySelectorAll<HTMLElement>('[data-session-card]')].find((el) => el.dataset.sessionCard === 'session:1a2b3c4d_work')!
    press(card.querySelector('.sc-doing'))
    await settle()
    const place = document.querySelector<HTMLElement>('#dashFocus .sp-place')!
    expect([...place.querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Copy attach command'])
    expect(place.textContent).not.toContain('(on ')
  })
})
