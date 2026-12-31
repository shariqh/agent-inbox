// @vitest-environment jsdom
// #701 slice 5b: on a hub that shares some projects with this Mac, the page draws no control the
// hub would refuse a guest (GUEST_ROUTES in src/viewer-remote.ts), keeps every way to answer, and
// sends no write or read the hub refuses. The real scoped viewer serves the page, as the remote
// entry builds one per guest. Each control is first found drawn, then found hidden. Values are
// synthetic: garden and kitchen, someone's made-up files.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { archiveBoard, getBoard, getItem, insertItem, listBoards, markRowHandled, setOwnerName, snoozeItem, upsertActivity, upsertBoard, upsertPerson } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { badgeCount, bootApp, click, freshDb, holdPast, pollTick, row, rows, settle, showAgents, tabCount, useDomTest } from './harness.js'
import { scratchDir } from '../scratch.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxDesk')
})

const A = { stream: '', agent: 'claude-code' }

/** Hidden by the page's styles: the element or an ancestor computes to display: none. */
function styledAway(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return true
  }
  return false
}

/** The first match outside a panel the page has hidden. */
function shownIn(selector: string): Element | undefined {
  return [...document.querySelectorAll(selector)].find((el) => !el.closest('[hidden]'))
}

/** A guest's (or with `scope` undefined, the owner's paired Mac's) view of the hub's page on `d`, recording every request. */
async function boot(d: Database.Database, scope: string[] | undefined, agents: string[] = []) {
  // the hub view's bridge, as electron/remote-preload.cjs exposes it
  const answer = { mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: { available: async () => ({ open: false }), connection: async () => ({ ...answer }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
  })
  const viewer = createViewer(d, { agentHome: scratchDir('guest-controls-home-'), ...(scope ? { scope, guestOf: () => ({ login: 'friend@example.com', name: null, projects: scope, agents }) } : {}) })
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

function seed(d: Database.Database) {
  const question = insertItem(d, {
    project: 'garden', ...A, session: 's1', kind: 'question', title: 'Which bed first?', detail: 'See /Users/someone/beds.md',
    options: [{ label: 'Front bed', recommended: true }, { label: 'Back bed' }],
  })
  const handoff = insertItem(d, { project: 'garden', ...A, session: 's1', kind: 'done', title: 'Planted the beds', next_step: 'Look at the beds' })
  const later = insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which hose?' })
  snoozeItem(d, later, new Date(Date.now() + 3_600_000).toISOString())
  upsertBoard(d, { project: 'garden', ...A, title: 'Garden release', rows: [
    { label: 'Buy seeds', status: 'blocked', note: 'Seeds are needed.', next_step: 'Buy the seeds', action_owner: 'task', impact: 'Unblocks planting' },
    { label: 'Water', status: 'partial', note: 'Half done.' },
  ] } as never)
  upsertBoard(d, { project: 'garden', ...A, title: 'Old beds', rows: [{ label: 'Clear', status: 'done' }] } as never)
  const old = listBoards(d).find((b) => b.title === 'Old beds')
  if (old) archiveBoard(d, old.id, old.revision)
  upsertActivity(d, { session: 's1', project: 'garden', stream: '', agent: 'claude-code', doing: 'Planting', host: 'claude-code' } as never)
  return { question, handoff, later }
}

describe('a guest sees no control the hub refuses it (#701 slice 5b)', () => {
  it('hides Resolve, Dismiss, the ✕, snooze, pin and file links on an ask, and keeps every way to answer', async () => {
    db = freshDb()
    const { question } = seed(db)
    await boot(db, ['garden'])
    const line = row(question)
    expect(line).not.toBeNull()
    // release 6 (U10): the line has no ✕ for anyone
    expect(line?.querySelector('.nrow-dismiss')).toBeNull()
    click(line)
    await settle()
    const card = document.querySelector('.nrow-card') as HTMLElement
    const refused = ['[data-press-control="resolve"]', '[data-press-control="dismiss"]', '[data-press-control="pin"]',
      '[data-press-control^="snooze:"]', '[data-link-kind="file"]']
    for (const selector of refused) {
      const el = card.querySelector(selector)
      expect(el, `${selector} is drawn`).toBeTruthy()
      expect(styledAway(el as Element), `${selector} is hidden`).toBe(true)
    }
    for (const selector of ['.opt-pill', '.reply-input', '[data-press-control="send"]', '[data-note-item]',
      '[data-press-control="clarify"]', '[data-press-control="decline"]']) {
      const el = card.querySelector(selector)
      expect(el, `${selector} is drawn`).toBeTruthy()
      expect(styledAway(el as Element), `${selector} stays`).toBe(false)
    }
  })

  it('hides a hand-off\'s Acknowledge and its set-aside menu, a snoozed ask\'s wake, and the rail\'s Archive', async () => {
    db = freshDb()
    const { handoff, later } = seed(db)
    await boot(db, ['garden'])
    const close = document.querySelector('#rail .rail-close')
    expect(close).toBeTruthy()
    expect(styledAway(close as Element)).toBe(true)
    click(row(handoff))
    await settle()
    const card = document.querySelector('.nrow-card') as HTMLElement
    const ack = card.querySelector('[data-press-control="acknowledge"]')
    expect(ack).toBeTruthy()
    expect(styledAway(ack as Element)).toBe(true)
    click(card.querySelector('.ask-more > summary')); await settle()
    const more = card.querySelector('.ask-foot > details.ask-more')
    expect(more).toBeTruthy()
    expect(styledAway(more as Element)).toBe(false)
    const note = card.querySelector('.ask-more [data-note-item]')
    expect(note).toBeTruthy()
    expect(styledAway(note as Element)).toBe(false)
    for (const hidden of card.querySelectorAll('.ask-more [data-press-control^="snooze:"], .ask-more [data-press-control="pin"], .ask-more .wait-menu')) {
      expect(styledAway(hidden), hidden.textContent ?? '').toBe(true)
    }
    // release 6 (L8): a snoozed ask's way back is on its card, opened from its footer line
    for (const fold of document.querySelectorAll('#needsYouList details[data-deferred-fold]')) (fold as HTMLDetailsElement).open = true
    await settle()
    click(row(later)); await settle()
    const wake = row(later)?.querySelector('.nrow-card .nrow-wake')
    expect(wake).toBeTruthy()
    expect(styledAway(wake as Element)).toBe(true)
  })

  for (const [who, scope] of [['a guest', ['garden']], ['the owner’s own paired Mac', undefined]] as const) {
    it(`${scope ? 'hides' : 'draws'} "I’ll take a while" in More for ${who} (release 6, V2)`, async () => {
      db = freshDb()
      const id = insertItem(db, { project: 'garden', stream: '', agent: 'copilot', kind: 'question', title: 'Which rake?',
        action_owner: 'decision', options: [{ label: 'Steel' }, { label: 'Bamboo' }] })
      await boot(db, scope ? [...scope] : undefined)
      expect(row(id), 'the ask has a line').not.toBeNull()
      click(row(id))
      await settle()
      const card = row(id)!.querySelector('.nrow-card') as HTMLElement
      click(card.querySelector('.ask-more > summary')); await settle()
      const wait = card.querySelector('.ask-more .wait-menu')
      expect(wait, 'the wait menu is in More').toBeTruthy()
      expect(styledAway(wait as Element)).toBe(Boolean(scope))
    })
  }

  it('hides the session message box and Message, and the panel\'s snooze and pin', async () => {
    db = freshDb()
    seed(db)
    await boot(db, ['garden'])
    const message = document.querySelector('.sc-action[data-ah-action="message"]')
    expect(message).toBeTruthy()
    expect(styledAway(message as Element)).toBe(true)
    click(document.querySelector('.sc-action[data-ah-action="open"]'))
    await settle()
    const panel = document.getElementById('dashFocus') as HTMLElement
    // the message part is hidden whole for a guest (below), so its composer is never drawn
    for (const selector of ['[data-ask-action="snooze"]', '[data-ask-action="pin"]']) {
      const el = panel.querySelector(selector)
      expect(el, `${selector} is drawn`).toBeTruthy()
      expect(styledAway(el as Element), `${selector} is hidden`).toBe(true)
    }
    const open = panel.querySelector('[data-ask-action="open"]')
    expect(styledAway(open as Element)).toBe(false)
  })

  it('leaves the panel\'s message part hidden for a guest, whose composer is hidden: no empty band', async () => {
    db = freshDb()
    seed(db)
    await boot(db, ['garden'])
    click(document.querySelector('.sc-action[data-ah-action="open"]'))
    await settle()
    const panel = document.getElementById('dashFocus') as HTMLElement
    expect(panel.querySelector<HTMLElement>('.dash-focus-message')!.hidden).toBe(true)
    expect(panel.querySelector<HTMLElement>('.sp-resume')!.hidden).toBe(true)
  })

  it('S and P on a guest’s session page send nothing (K4)', async () => {
    db = freshDb()
    seed(db)
    const requests = await boot(db, ['garden'])
    // the landing moves focus only in a window that has it
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    click(document.querySelector('.sc-action[data-ah-action="open"]'))
    await settle()
    // it lands on the first ask's block (K3)
    expect(document.activeElement?.closest('#dashFocus [data-panel-ask]')).not.toBeNull()
    for (const key of ['s', 'p']) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await settle()
    // no snooze and no pin (a pin is the /later route) went out
    expect(requests.filter((r) => /\/(snooze|later)\b/.test(r.url))).toEqual([])
  })

  it('hides a plan\'s Archive and an archived plan\'s Un-archive, and keeps "I\'ve done my part" but not its undo', async () => {
    db = freshDb()
    seed(db)
    await boot(db, ['garden'])
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector('#boards .plan-bar'))
    await settle()
    const archive = document.querySelector('[id^="plan-archive-"]')
    expect(archive).toBeTruthy()
    expect(styledAway(archive as Element)).toBe(true)
    click(document.querySelector('#boards .answer-btn'))
    await settle()
    const mark = shownIn('.handled-btn:not(.undo-btn)')
    expect(mark, 'I’ve done my part is drawn').toBeTruthy()
    expect(styledAway(mark as Element)).toBe(false)
    click(mark)
    await settle()
    await holdPast()
    const undo = shownIn('.handled-btn.undo-btn')
    expect(undo, 'its undo is drawn').toBeTruthy()
    expect(styledAway(undo as Element)).toBe(true)
    const archived = document.querySelector('#boards .archived-fold') as HTMLDetailsElement
    expect(archived).toBeTruthy()
    archived.open = true
    archived.dispatchEvent(new Event('toggle'))
    await pollTick()
    await settle()
    const plan = [...document.querySelectorAll('#boards .archived-fold .plan-bar')].find((el) => /Old beds/.test(el.textContent ?? ''))
    if (plan) { click(plan); await settle() }
    const unarchive = [...document.querySelectorAll('#boards button')].find((el) => el.textContent === 'Un-archive')
    expect(unarchive, 'Un-archive is drawn').toBeTruthy()
    expect(styledAway(unarchive as Element)).toBe(true)
  })

  it('sends no write the hub refuses a guest, even from a key, and makes no read it refuses', async () => {
    db = freshDb()
    const { question } = seed(db)
    const requests = await boot(db, ['garden'])
    click(row(question))
    await settle()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }))
    await settle()
    click(document.getElementById('gear'))
    await settle()
    await pollTick()
    await settle()
    const refused = requests.filter((r) => (r.method === 'POST' && !/^\/api\/(items\/[^/]+\/(reply|annotate)|boards\/[^/]+\/rows\/[^/]+\/(annotate|handled))$/.test(r.url))
      || r.url.startsWith('/api/shared-location'))
    expect(refused).toEqual([])
  })

  it('draws every one of those controls for the owner\'s own paired Mac', async () => {
    db = freshDb()
    const { question } = seed(db)
    await boot(db, undefined)
    click(row(question))
    await settle()
    for (const selector of ['[data-press-control="resolve"]', '[data-press-control="dismiss"]', '[data-link-kind="file"]']) {
      const el = document.querySelector(selector)
      expect(el, `${selector} is drawn`).toBeTruthy()
      expect(styledAway(el as Element), `${selector} shows`).toBe(false)
    }
  })

  it('names studio in the Agents lead on the other Mac’s view (release 5, A7)', async () => {
    db = freshDb()
    seed(db)
    await boot(db, undefined)
    await showAgents()
    expect(document.getElementById('agentsLead')!.textContent).toMatch(/^\d+ working, \d+ quiet on studio$/)
  })

  it('names the shared projects in a guest’s Agents lead (release 5, A7)', async () => {
    db = freshDb()
    seed(db)
    await boot(db, ['garden'])
    await showAgents()
    expect(document.getElementById('agentsLead')!.textContent).toMatch(/^\d+ working, \d+ quiet in shared projects$/)
  })

  it('draws only the shared projects’ sessions in a guest’s strip (release 5, T1)', async () => {
    db = freshDb()
    seed(db)
    upsertActivity(db, { session: 'k1', project: 'kitchen', stream: '', agent: 'claude-code', doing: 'Sorting the spice rack', host: 'claude-code' } as never)
    await boot(db, ['garden'])
    const keys = [...document.querySelectorAll<HTMLElement>('#agentSlot .ag')].map((el) => el.dataset.stripSession)
    expect(keys).toEqual(['s1'])
    expect(document.querySelector('#sessionsIndicator .si-k')!.textContent).toBe('1')
  })
})

// Shared project (#701), task 4.1: on the friend's page "You" is the friend, and the owner goes
// by the name they set; the owner's approval is the owner's to give.
describe('the friend\'s page names whose each thing is (task 4.1)', () => {
  it('draws "You" on the friend\'s own step and the owner\'s name on the owner\'s, and shares the plan with the owner', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    setOwnerName(db, 'Sam')
    upsertBoard(db, { project: 'garden', ...A, title: 'Seed catalogue', rows: [
      { label: 'Write the descriptions', status: 'partial' }, { label: 'Check the prices', status: 'partial' },
    ] } as never)
    db.prepare(`UPDATE board_rows SET person = ? WHERE label = 'Check the prices'`).run(friend)
    const b = getBoard(db, 'garden', 'Seed catalogue')!
    await boot(db, ['garden'])
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(document.querySelector(`#boards [data-card-id="${b.id}"] > summary`))
    await settle()
    const who = (label: string) => document.querySelector(`#boards tr.board-row[data-row-id="${b.rows.find((r) => r.label === label)!.id}"] .row-who`)
    expect(who('Check the prices')?.textContent).toBe('You · Claude Code')
    expect(who('Write the descriptions')?.textContent).toBe('Sam · Claude Code')
    expect(document.querySelector(`#boards [data-card-id="${b.id}"] > .board-meta`)?.textContent).toContain('shared with Sam')
  })

  // PR 4 picture fixes: at 390 the who line took the width and cut the step labels; at narrow widths it
  // goes under the label (a copy in the label cell that only the narrow container query shows)
  it('carries the who line under each step label for narrow widths; an owner-only plan has none', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', 'Friend')
    upsertBoard(db, { project: 'garden', ...A, title: 'Seed catalogue', rows: [{ label: 'Collect the seeds', status: 'partial' }, { label: 'Sow the beds', status: 'missing' }] } as never)
    db.prepare(`UPDATE board_rows SET person = ? WHERE label IN ('Collect the seeds', 'Sow the beds')`).run(friend)
    upsertBoard(db, { project: 'kitchen', ...A, title: 'Pans', rows: [{ label: 'Wash the pans', status: 'partial' }] } as never)
    await boot(db, undefined)
    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    for (const title of ['Seed catalogue', 'Pans']) {
      const b = listBoards(db).find((each) => each.title === title)!
      click(document.querySelector(`#boards [data-card-id="${b.id}"] > summary`))
      await settle()
    }
    const label = (text: string) => [...document.querySelectorAll<HTMLElement>('#boards tr.board-row .row-label')].find((td) => td.textContent?.startsWith(text))!
    expect(label('Collect the seeds').querySelector('.row-label-who')?.textContent).toBe('Friend · Claude Code')
    expect(label('Collect the seeds').closest('tr')!.querySelector('.row-note .row-who')?.textContent).toBe('Friend · Claude Code')
    // a missing step: the label and Missing share one line, and the who line stays after it
    expect([...label('Sow the beds').children].map((el) => el.className)).toEqual(['row-label-line', 'row-label-who'])
    expect(label('Sow the beds').querySelector('.row-label-line')!.textContent).toBe('Sow the bedsMissing')
    expect(label('Sow the beds').querySelector('.row-label-who')?.textContent).toBe('Friend · Claude Code')
    // owner-only: the label cell is the label alone, as before
    expect(label('Wash the pans').innerHTML).toBe('Wash the pans')
    const css = readFileSync(resolve('public/style.css'), 'utf8')
    const start = css.lastIndexOf('@container (max-width: 560px)')
    const narrow = css.slice(start, css.indexOf('\n}\n', start))
    expect(css.indexOf('.board-table.matrix .row-label-who { display: none; }')).toBeGreaterThan(-1)
    expect(start, 'after the shared-project rules it overrides').toBeGreaterThan(css.indexOf('.board-table.matrix .row-note.has-who { display: table-cell;'))
    expect(narrow).toContain('.board-table.matrix .row-label-who { display: block;')
    expect(narrow).toContain('.board-table.matrix .row-note.has-who { display: none; }')
    expect(narrow).toContain('.board-table.matrix:has(.row-note.has-who) col.col-4 { width: 72px; }')
  })

  it('shows the owner\'s approval waiting for the owner, with no answers, and a card in a project with only the owner\'s things names the owner too', async () => {
    db = freshDb()
    upsertPerson(db, 'friend@example.com', 'Friend')
    const ask = insertItem(db, { project: 'garden', ...A, kind: 'question', title: 'Approve the prices?', action_owner: 'approval',
      options: [{ label: 'Approve', recommended: true }, { label: 'Hold' }] })
    await boot(db, ['garden'])
    expect(row(ask)?.querySelector('.star-btn')).toBeNull()
    click(row(ask))
    await settle()
    const card = row(ask)!
    // release 6 (L6): whose ask it is is said on its card (Details), no longer on its line
    expect(card.querySelector('.nrow-card .card-who')?.textContent).toBe('the owner · Claude Code')
    expect(card.querySelector('.option button, .opt-pill, .reply-input')).toBeNull()
    expect(card.querySelector('.not-yours')?.textContent).toContain('Waiting for the owner to approve')
  })
})

// Shared project (#701), task 4.3: a guest's page counts its own person's asks, and the owner's
// where its agents are off (there it reads and answers for the owner, as before); never the owner's
// approval. The rest are listed apart. The hub stamps the guest's own asks with its person.
describe('the friend\'s page counts the friend\'s asks (task 4.3)', () => {
  const listed = () => rows().filter((el) => !el.closest('[data-deferred-fold]')).map((el) => el.dataset.cardId)
  const apart = () => [...document.querySelectorAll<HTMLElement>('#needsYouList [data-deferred-fold="others"] .nrow[data-card-id]')].map((el) => el.dataset.cardId)
  const seedGarden = (d: Database.Database) => {
    const friend = upsertPerson(d, 'friend@example.com', null)
    const owners = insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Which bed first?' })
    const ownersOk = insertItem(d, { project: 'garden', ...A, kind: 'question', title: 'Approve the prices?', action_owner: 'approval',
      options: [{ label: 'Approve', recommended: true }, { label: 'Hold' }] })
    const own = insertItem(d, { project: 'garden', ...A, stream: `${friend}/main`, person: friend, kind: 'question', title: 'Which seeds?' })
    return { owners, ownersOk, own }
  }

  it('with its agents off, counts the owner\'s question as before, and lists the owner\'s approval apart', async () => {
    db = freshDb()
    const { owners, ownersOk, own } = seedGarden(db)
    await boot(db, ['garden'])
    expect(listed().sort()).toEqual([owners, own].sort())
    expect(apart()).toEqual([ownersOk])
    expect(badgeCount()).toBe(2)
    expect(tabCount('dashboard')).toBe('2')
  })

  // the hub answers a guest's snooze with 403 (GUEST_ROUTES has no snooze route), so the page hides it
  it('with its agents off, the owner\'s question draws its snooze but hides it (GUEST_HIDDEN), and the hub refuses it (fix round 1)', async () => {
    db = freshDb()
    const { owners } = seedGarden(db)
    await boot(db, ['garden'])
    click(row(owners))
    await settle()
    const snooze = [...row(owners)!.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Not now · 4h')
    expect(snooze).toBeDefined()
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    expect(getComputedStyle(snooze!).display).toBe('none')
  })

  it('with its agents on, the owner\'s question has no snooze (fix round 1)', async () => {
    db = freshDb()
    const again = seedGarden(db)
    await boot(db, ['garden'], ['garden'])
    const apart = document.querySelector<HTMLDetailsElement>('#needsYouList [data-deferred-fold="others"]')!
    click(apart.querySelector('summary'))
    click(row(again.owners))
    await settle()
    expect([...row(again.owners)!.querySelectorAll('button')].some((b) => b.textContent === 'Not now · 4h')).toBe(false)
  })

  // PR 4 final review, F1: the owner flipping the switch or renaming someone changes the hub's tag, so the
  // page reads /api/version again and its counts and names follow without a reload
  it('follows the owner turning its agents on, and a rename, on the next poll', async () => {
    db = freshDb()
    const { owners, ownersOk, own } = seedGarden(db)
    const friend = { login: 'friend@example.com', name: null as string | null, projects: ['garden'], agents: [] as string[] }
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: { available: async () => ({ open: false }), connection: async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.6.0' }), onConnection: () => () => {}, retry: async () => ({ ok: false }) },
    })
    const viewer = createViewer(db, { agentHome: scratchDir('guest-controls-home-'), scope: ['garden'], guestOf: () => ({ ...friend }) })
    await bootApp(db, { interceptFetch: async (input, init) => await viewer.request(String(input), init) })
    await pollTick()
    await settle()
    expect(badgeCount()).toBe(2)
    // release 6 (L6): whose ask it is is said on its card (Details), no longer on its line
    click(row(ownersOk))
    await settle()
    expect(row(ownersOk)?.querySelector('.nrow-card .card-who')?.textContent).toBe('the owner · Claude Code')
    friend.agents = ['garden']
    await pollTick()
    await settle()
    await settle()
    expect(listed()).toEqual([own])
    expect(apart().sort()).toEqual([owners, ownersOk].sort())
    expect(badgeCount()).toBe(1)
    expect(tabCount('dashboard')).toBe('1')
    setOwnerName(db, 'Sam')
    await pollTick()
    await settle()
    await settle()
    expect(row(ownersOk)?.querySelector('.nrow-card .card-who')?.textContent).toBe('Sam · Claude Code')
  })

  it('with its agents on, counts its own person\'s asks only', async () => {
    db = freshDb()
    const { owners, ownersOk, own } = seedGarden(db)
    await boot(db, ['garden'], ['garden'])
    expect(listed()).toEqual([own])
    expect(apart().sort()).toEqual([owners, ownersOk].sort())
    expect(badgeCount()).toBe(1)
    expect(tabCount('dashboard')).toBe('1')
  })
})
