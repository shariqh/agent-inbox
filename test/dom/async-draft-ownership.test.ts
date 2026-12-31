// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import {
  getBoard, getItem, insertItem, markReplySeen, replyItem, resolveItem, upsertBoard,
} from '../../src/store.js'
import {
  answerInput, bootApp, buttonLabelled, click, expectConsoleError, freshDb, holdPast, pollTick, row,
  settle, type, useDomTest,
  changedPollTick, reach,
} from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => { db?.close(); db = null })

const AGENT = { project: 'alpha', stream: 'main', agent: 'copilot' } as const

function removeAnswerEditor(d: Database.Database, id: string): void {
  // Another window's answer removes the editor without closing response admission.
  // Resolving the item would now correctly reject every held new reply.
  expect(replyItem(d, id, 'Answered in another window', undefined, 'answer', {
    clientId: 'editor-removal-window',
    sequence: 1,
    actionId: 'editor-removal',
  }).ok).toBe(true)
}

function deferPost(match: string, response?: Response): () => void {
  const fetchNow = globalThis.fetch
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  globalThis.fetch = async (input, init) => {
    if (init?.method === 'POST' && String(input).includes(match)) {
      await gate
      if (response) return response
    }
    return fetchNow(input, init)
  }
  return release
}

function holdFirstPost(match: string): {
  release: () => void
  started: () => number
} {
  const fetchNow = globalThis.fetch
  let count = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  globalThis.fetch = async (input, init) => {
    if (init?.method === 'POST' && String(input).includes(match) && ++count === 1) {
      await gate
    }

    return fetchNow(input, init)
  }
  return { release, started: () => count }
}

function stubNavigationType(type: 'navigate' | 'reload'): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(window.performance, 'getEntriesByType')
  Object.defineProperty(window.performance, 'getEntriesByType', {
    configurable: true,
    value: () => [{ type }],
  })
  return () => {
    if (descriptor) Object.defineProperty(window.performance, 'getEntriesByType', descriptor)
    else Reflect.deleteProperty(window.performance, 'getEntriesByType')
  }
}

function failSecondPost(match: string, status: number): void {
  const fetchNow = globalThis.fetch
  let count = 0
  globalThis.fetch = async (input, init) => {
    if (init?.method === 'POST' && String(input).includes(match) && ++count === 2) {
      return new Response('failed', { status })
    }
    return fetchNow(input, init)
  }
}

// #669: while a press of an ask is in flight, a press of any control of that ask sends nothing.
// A second answer can still overlap the first through the row's ★, which is not a press and
// sends after its 5 s undo, so the intent rules below are exercised that way.
async function starWhileInFlight(id: string): Promise<void> {
  click(row(id)!.querySelector('.star-btn'))
  await vi.advanceTimersByTimeAsync(5000)
}

function boardPanelInput(rowId: string): HTMLInputElement {
  return document.querySelector<HTMLInputElement>(
    `#boards [data-row-id="${rowId}"] + .row-panel-row .reply-input`,
  )!
}

// Release 6, pull request 4: a waiting step's Send waits 5 s under the Undo line and the step leaves
// Home while it waits and while its write is in flight (U1 to U3), but Plans still draws it with its
// editor (test/dom/undo-held-elsewhere.test.ts): a person types there while the write is out.
async function openOnPlans(rowId: string): Promise<HTMLTextAreaElement> {
  click(document.querySelector('.tab[data-tab="boards"]'))
  await settle()
  const plan = document.querySelector<HTMLDetailsElement>('#boards details.board')
  if (plan && !plan.open) {
    click(plan.querySelector('summary'))
    await settle()
  }
  const expand = document.querySelector(`#boards [data-row-id="${rowId}"] .row-expand`)
  if (expand && expand.getAttribute('aria-expanded') !== 'true') {
    click(expand)
    await settle()
  }
  return await reach(() => planInput(rowId))
}
const planInput = (rowId: string) => document.querySelector<HTMLTextAreaElement>(`#boards [data-draft-focus-key="row:${rowId}"]`)

// A question's held write leaves it in no list until it settles; a kept response's Retry is not held
// (U3), so the question stays drawn, with its editor, while the Retry is in flight. `option` fails
// once as a held write and waits in the unsent responses with its Retry.
async function keptOption(bridge: { failPostsWith(status: number | null): void }, id: string, option: string) {
  bridge.failPostsWith(503)
  click(buttonLabelled(option, row(id)!))
  await settle()
  await holdPast()
  bridge.failPostsWith(null)
  const fold = document.querySelector<HTMLElement>('.stale-drafts-fold')!
  expect(fold.textContent).toContain(option)
  return fold
}

describe('async draft ownership', () => {

  it('does not restore a failed row submission over a newer draft', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Failed save',
      rows: [{ label: 'Approve launch', status: 'blocked', note: 'Choose now.' }],
    })
    const rowId = getBoard(db, 'alpha', 'Failed save')!.rows[0]!.id
    await bootApp(db)

    click(row(rowId))
    await settle()
    type(answerInput(rowId), 'submission A')
    expectConsoleError(/annotate failed: HTTP 503/)
    const release = deferPost(`/rows/${rowId}/annotate`, new Response('offline', { status: 503 }))
    click(buttonLabelled('Send', row(rowId)!))
    await settle()
    // the step leaves Home; Plans still draws it, with its editor
    expect((await openOnPlans(rowId)).value).toBe('submission A')
    await holdPast()
    // the held write is out; the person types newer text into the step's editor on Plans
    type(planInput(rowId), 'newer draft B')
    release()
    await settle()
    await holdPast()

    expect(planInput(rowId)?.value).toBe('newer draft B')
    expect(document.querySelector('.stale-drafts-fold')?.textContent ?? '').not.toContain('submission A')
  })

  it('does not let a late row CAS refusal displace a newer draft', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Refused save',
      rows: [{ label: 'Approve launch', status: 'blocked', note: 'Choose now.' }],
    })
    const rowId = getBoard(db, 'alpha', 'Refused save')!.rows[0]!.id
    await bootApp(db)

    click(row(rowId))
    await settle()
    type(answerInput(rowId), 'submission A')
    const release = deferPost(`/rows/${rowId}/annotate`, new Response(
      JSON.stringify({ ok: false }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    click(buttonLabelled('Send', row(rowId)!))
    await settle()
    // the step leaves Home; Plans still draws it, with its editor
    expect((await openOnPlans(rowId)).value).toBe('submission A')
    await holdPast()
    // the held write is out; the person types newer text into the step's editor on Plans
    type(planInput(rowId), 'newer draft B')
    release()
    await settle()
    await holdPast()

    expect(planInput(rowId)?.value).toBe('newer draft B')
    expect(document.querySelector('.stale-drafts-fold')?.textContent ?? '').not.toContain('submission A')
  })

  // #669: a plan step has no ★, so since its option pills are held while one is in flight, two
  // clicks of one window can no longer race: the second sends nothing. (A choice whose step moved
  // meanwhile is stranded-answers.test.ts's.)
  it('does not apply the later of two option clicks: it is held while the earlier one is in flight (#636, #669)', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Option race',
      rows: [{
        label: 'Choose rollout',
        status: 'blocked',
        note: 'Pick one.',
        options: [{ label: 'Ship now' }, { label: 'Hold' }],
      }],
    })
    const rowId = getBoard(db, 'alpha', 'Option race')!.rows[0]!.id
    const bridge = await bootApp(db)
    click(row(rowId))
    await settle()

    const release = deferPost(`/rows/${rowId}/annotate`)
    click(buttonLabelled('Ship now', row(rowId)!))
    // release 6 (U3): the step leaves the front for its 5 s hold, so its other option is out of reach
    expect(row(rowId)).toBeNull()
    release()
    await settle()
    await holdPast()

    expect(getBoard(db, 'alpha', 'Option race')!.rows[0]!.annotation).toBe('Ship now')
    // the second click is never sent over the first
    expect(bridge.posts.filter((post) => post.url.includes(`/rows/${rowId}/annotate`))).toHaveLength(1)
    expect(row(rowId)?.querySelector('.write-error')?.textContent ?? '').toBe('')
    expect(document.querySelector('.stale-drafts-fold')).toBeNull()
  })

  it('preserves a newer item answer when an earlier successful reply completes', async () => {
    db = freshDb()
    const id = insertItem(db, { ...AGENT, kind: 'question', title: 'Ship it?', options: [{ label: 'Ship now' }] })
    const bridge = await bootApp(db)
    expectConsoleError(new RegExp(`/items/${id}/reply failed: HTTP 503`))

    click(row(id))
    await settle()
    const fold = await keptOption(bridge, id, 'Ship now')
    // the earlier reply is the kept answer's Retry, which is not held: the question stays drawn
    const release = deferPost(`/items/${id}/reply`)
    click(buttonLabelled('Retry', fold))
    await settle()
    type(answerInput(id), 'newer draft B')
    release()
    await settle()
    await holdPast()

    expect(document.querySelector('.stale-drafts-fold')?.textContent).toContain('newer draft B')
    expect(row(id)?.textContent).toContain('Ship now')
  })

  it('regenerates corrupt window reply intent state before sending', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Corrupt intent state',
      options: [{ label: 'Safe reply' }],
    })
    sessionStorage.setItem('agent-inbox-reply-intent', JSON.stringify({
      clientId: '   ',
      sequence: Number.MAX_SAFE_INTEGER,
    }))
    const bridge = await bootApp(db)

    click(row(id))
    await settle()
    click(buttonLabelled('Safe reply', row(id)!))
    await settle()
    await holdPast()

    const request = bridge.posts.find((post) => post.url.includes(`/items/${id}/reply`))
    const body = JSON.parse(String(request?.init?.body))
    expect(body.intent_client_id.trim()).not.toBe('')
    expect(body.intent_client_id.length).toBeLessThanOrEqual(128)
    expect(body.intent_sequence).toBe(1)
    expect(body.intent_action_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(getItem(db, id)?.reply).toBe('Safe reply')
  })

  it('keeps a failed option intent separate from an existing text draft', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Draft plus option',
      options: [{ label: 'Option Y' }],
    })
    const bridge = await bootApp(db)
    click(row(id))
    await settle()
    type(answerInput(id), 'Draft X')
    expectConsoleError(new RegExp(`/items/${id}/reply failed: HTTP 503`))

    // Option Y's held write fails once, and its Retry (not held) is in flight while the draft is revised
    const kept = await keptOption(bridge, id, 'Option Y')
    expect(answerInput(id)?.value).toBe('Draft X')
    const release = deferPost(`/items/${id}/reply`)
    click(buttonLabelled('Retry', kept))
    await settle()
    type(answerInput(id), 'Draft X, revised while Y sends')
    bridge.failPostsWith(503)
    release()
    await settle()
    bridge.failPostsWith(null)

    expect(answerInput(id)?.value).toBe('Draft X, revised while Y sends')
    const recovery = document.querySelector<HTMLElement>('.stale-drafts-fold')!
    expect(recovery.textContent).toContain('Option Y')
    click(buttonLabelled('Retry', recovery))
    await settle()

    expect(getItem(db, id)?.reply).toBe('Option Y')
    const remaining = document.querySelector('.stale-drafts-fold')?.textContent ?? ''
    expect(remaining).toContain('Draft X, revised while Y sends')
    expect(remaining).not.toContain('answer: Option Y')
    // #321: the draft's Retry would replace the option this window sent, and says so
    expect(remaining).toContain('Your earlier send went through: “Option Y”. Retry replaces it.')
  })

  it('keeps failed option and orphaned text recoveries distinct and clears only the chosen entry', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Distinct item recoveries',
      options: [{ label: 'Option Y' }],
    })
    const bridge = await bootApp(db)
    click(row(id))
    await settle()
    type(answerInput(id), 'Text X')

    const release = deferPost(`/items/${id}/reply`)
    click(buttonLabelled('Option Y', row(id)!))
    await holdPast()
    resolveItem(db, id)
    expectConsoleError(new RegExp(`/items/${id}/reply failed: HTTP 503`))
    bridge.failPostsWith(503)
    release()
    await settle()
    bridge.failPostsWith(null)

    const lines = [...document.querySelectorAll<HTMLElement>('.stale-drafts-fold .stale-draft-line')]
    expect(lines).toHaveLength(2)
    expect(lines.some((line) => line.textContent?.includes('Option Y'))).toBe(true)
    expect(lines.some((line) => line.textContent?.includes('Text X'))).toBe(true)
    const optionLine = lines.find((line) => line.textContent?.includes('Option Y'))!
    expect(buttonLabelled('Retry', optionLine)).not.toBeNull()
    click(buttonLabelled('Discard', optionLine))

    const remaining = document.querySelector('.stale-drafts-fold')?.textContent ?? ''
    expect(remaining).toContain('Text X')
    expect(remaining).not.toContain('Option Y')
  })

  it('retires an uncertain option the server already holds without resetting pickup', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Exact recovery replay',
      options: [{ label: 'Option Y' }],
    })
    const bridge = await bootApp(db)
    const fetchNow = globalThis.fetch
    let loseFirstResponse = true
    globalThis.fetch = async (input, init) => {
      if (
        loseFirstResponse
        && init?.method === 'POST'
        && String(input).includes(`/items/${id}/reply`)
      ) {
        loseFirstResponse = false
        await fetchNow(input, init)
        throw new Error('lost response')
      }
      return fetchNow(input, init)
    }
    expectConsoleError(/lost response/)

    click(row(id))
    await settle()
    click(buttonLabelled('Option Y', row(id)!))
    await settle()
    await holdPast()
    const applied = getItem(db, id)!
    expect(applied.reply).toBe('Option Y')
    expect(markReplySeen(db, id, applied.replied_at)).toBe(true)

    const recovery = document.querySelector<HTMLElement>('.stale-drafts-fold')!
    click(buttonLabelled('Retry', recovery))
    await settle()

    // the server holds exactly that answer, so the Retry sends nothing (#279)
    expect(bridge.posts.filter((post) => post.url.includes(`/items/${id}/reply`))).toHaveLength(1)
    expect(getItem(db, id)?.reply_seen_at).not.toBeNull()
    expect(document.querySelector('.stale-drafts-fold')).toBeNull()
  })

  it('allows only one in-flight exact retry from the same recovery control', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Single retry lease',
      options: [{ label: 'Option Y' }],
    })
    await bootApp(db)
    const fetchNow = globalThis.fetch
    let loseFirstResponse = true
    globalThis.fetch = async (input, init) => {
      if (
        loseFirstResponse
        && init?.method === 'POST'
        && String(input).includes(`/items/${id}/reply`)
      ) {
        loseFirstResponse = false
        // lost before it reached the server, so the Retry is an exact replay
        throw new Error('lost initial response')
      }
      return fetchNow(input, init)
    }
    expectConsoleError(/lost initial response/)

    click(row(id))
    await settle()
    click(buttonLabelled('Option Y', row(id)!))
    await settle()
    await holdPast()

    const held = holdFirstPost(`/items/${id}/reply`)
    const recovery = document.querySelector<HTMLElement>('.stale-drafts-fold')!
    const retry = buttonLabelled('Retry', recovery)
    click(retry)
    click(retry)
    await vi.advanceTimersByTimeAsync(0)
    expect(held.started()).toBe(1)

    held.release()
    await settle()
    expect(document.querySelector('.stale-drafts-fold')).toBeNull()
  })

  it('retires an older identical option recovery after a newer direct action succeeds', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Direct option retry',
      options: [{ label: 'Option Y' }],
    })
    const bridge = await bootApp(db)
    click(row(id))
    await settle()

    expectConsoleError(new RegExp(`/items/${id}/reply failed: HTTP 503`))
    bridge.failPostsWith(503)
    click(buttonLabelled('Option Y', row(id)!))
    await settle()
    await holdPast()
    expect(document.querySelector('.stale-drafts-fold')?.textContent).toContain('Option Y')

    bridge.failPostsWith(null)
    click(buttonLabelled('Option Y', row(id)!))
    await settle()
    await holdPast()

    expect(getItem(db, id)?.reply).toBe('Option Y')
    expect(document.querySelector('.stale-drafts-fold')).toBeNull()
  })

  it('sends an unchanged free-text draft afresh after an ambiguous failure once a later reply replaced it', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Ambiguous free text',
    })
    const bridge = await bootApp(db)
    const fetchNow = globalThis.fetch
    let loseFirstResponse = true
    globalThis.fetch = async (input, init) => {
      if (
        loseFirstResponse
        && init?.method === 'POST'
        && String(input).includes(`/items/${id}/reply`)
      ) {
        loseFirstResponse = false
        await fetchNow(input, init)
        throw new Error('lost text response')
      }
      return fetchNow(input, init)
    }
    expectConsoleError(/lost text response/)

    click(row(id))
    await settle()
    type(answerInput(id), 'Original X')
    click(buttonLabelled('Send', row(id)!))
    await settle()
    await holdPast()
    expect(getItem(db, id)?.reply).toBe('Original X')

    expect(replyItem(db, id, 'Later Y', undefined, 'answer', {
      clientId: 'other-window',
      sequence: 1,
      actionId: 'later-y',
    }).ok).toBe(true)
    const later = getItem(db, id)!
    expect(markReplySeen(db, id, later.replied_at)).toBe(true)
    await pollTick()

    // #321: the paused editor never showed Later Y, so the first Send names it
    click(buttonLabelled('Send', row(id)!))
    await settle()
    await holdPast()
    expect(bridge.posts.filter((post) => post.url.includes(`/items/${id}/reply`))).toHaveLength(1)
    expect(row(id)?.querySelector('.write-error')?.textContent)
      .toBe('A newer reply was sent: “Later Y”. Send replaces it.')
    click(buttonLabelled('Send', row(id)!))
    await settle()
    await holdPast()

    // Replaying the landed send's identity would be answered from the record
    // without writing, and the human's text would be lost: the Send is fresh (#279).
    const replyPosts = bridge.posts.filter((post) => post.url.includes(`/items/${id}/reply`))
    const first = JSON.parse(String(replyPosts[0]?.init?.body))
    const retry = JSON.parse(String(replyPosts[1]?.init?.body))
    expect(retry.intent_action_id).not.toBe(first.intent_action_id)
    expect(retry.intent_sequence).toBeGreaterThan(first.intent_sequence)
    expect(getItem(db, id)).toMatchObject({ reply: 'Original X', reply_source: 'inbox', reply_seen_at: null })
  })

  it('invalidates an ambiguous free-text action as soon as the draft is edited', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Edited ambiguous text',
    })
    const bridge = await bootApp(db)
    const fetchNow = globalThis.fetch
    let loseFirstResponse = true
    globalThis.fetch = async (input, init) => {
      if (
        loseFirstResponse
        && init?.method === 'POST'
        && String(input).includes(`/items/${id}/reply`)
      ) {
        loseFirstResponse = false
        await fetchNow(input, init)
        throw new Error('lost edited response')
      }
      return fetchNow(input, init)
    }
    expectConsoleError(/lost edited response/)

    click(row(id))
    await settle()
    const input = answerInput(id)
    type(input, 'Draft A')
    click(buttonLabelled('Send', row(id)!))
    await settle()
    await holdPast()
    // the held Send's answer was lost: the ask is back, its card drawn anew, and the draft is edited there
    click(row(id))
    await settle()
    expect(answerInput(id)?.value).toBe('Draft A')
    type(answerInput(id), 'Draft B')
    click(buttonLabelled('Send', row(id)!))
    await settle()
    await holdPast()

    const replyPosts = bridge.posts.filter((post) => post.url.includes(`/items/${id}/reply`))
    const first = JSON.parse(String(replyPosts[0]?.init?.body))
    const edited = JSON.parse(String(replyPosts[1]?.init?.body))
    expect(edited.intent_action_id).not.toBe(first.intent_action_id)
    expect(edited.intent_sequence).toBeGreaterThan(first.intent_sequence)
    // #321: the edited send expected the unanswered question its editor showed,
    // but Draft A had landed: the server refused it, and the notice says whose
    // text that is. Only the next click replaces it. The refusal comes 5 s after the press, with the
    // question answered and in its fold: it opens no card (U6), and the text waits in the unsent
    // responses with that notice
    expect(getItem(db, id)?.reply).toBe('Draft A')
    const kept = document.querySelector<HTMLElement>('.stale-drafts-fold')!
    expect(kept.textContent).toContain('answer: Draft B')
    expect(kept.textContent).toContain('Your earlier send went through: “Draft A”. Retry replaces it.')
    click(buttonLabelled('Retry', kept))
    await settle()
    expect(getItem(db, id)?.reply).toBe('Draft B')
  })

  it('rekeys an inherited client on ordinary navigation so a dormant cloned tab can submit', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Cloned navigation',
      options: [{ label: 'Clone answer' }],
    })
    expect(replyItem(db, id, 'Other clone sequence 2', undefined, 'answer', {
      clientId: 'inherited-client',
      sequence: 2,
      actionId: 'other-clone-action',
    }).ok).toBe(true)
    expect(replyItem(db, id, '').ok).toBe(true)
    sessionStorage.setItem('agent-inbox-reply-intent', JSON.stringify({
      clientId: 'inherited-client',
      sequence: 0,
    }))
    const restoreNavigation = stubNavigationType('navigate')
    const bridge = await bootApp(db)
    restoreNavigation()

    click(row(id))
    await settle()
    click(buttonLabelled('Clone answer', row(id)!))
    await settle()
    await holdPast()

    const request = bridge.posts.find((post) => post.url.includes(`/items/${id}/reply`))
    const body = JSON.parse(String(request?.init?.body))
    expect(body.intent_client_id).not.toBe('inherited-client')
    expect(body.intent_sequence).toBe(1)
    expect(getItem(db, id)?.reply).toBe('Clone answer')
  })

  it('reuses the persisted client and counter only for a verified same-tab reload', async () => {
    db = freshDb()
    const id = insertItem(db, {
      ...AGENT,
      kind: 'question',
      title: 'Reload navigation',
      options: [{ label: 'Reload answer' }],
    })
    sessionStorage.setItem('agent-inbox-reply-intent', JSON.stringify({
      clientId: 'same-tab-client',
      sequence: 4,
    }))
    const restoreNavigation = stubNavigationType('reload')
    const bridge = await bootApp(db)
    restoreNavigation()

    click(row(id))
    await settle()
    click(buttonLabelled('Reload answer', row(id)!))
    await settle()
    await holdPast()

    const request = bridge.posts.find((post) => post.url.includes(`/items/${id}/reply`))
    const body = JSON.parse(String(request?.init?.body))
    expect(body.intent_client_id).toBe('same-tab-client')
    expect(body.intent_sequence).toBe(5)
  })
})

describe('direct overlay draft reconciliation', () => {

  it('recovers a removed mission editor before navigating to another Plan row', async () => {
    db = freshDb()
    upsertBoard(db, {
      ...AGENT,
      title: 'Mission owners',
      rows: [
        { label: 'Draft owner A', status: 'blocked', note: 'Choose A.' },
        { label: 'Mission target B', status: 'blocked', note: 'Choose B.' },
      ],
    })
    const original = getBoard(db, 'alpha', 'Mission owners')!
    const owner = original.rows[0]!
    await bootApp(db)

    click(document.querySelector('.tab[data-tab="boards"]'))
    await settle()
    click(await reach(() => buttonLabelled('Plan flow')))
    const missionBox = document.getElementById('missionbox')!
    const missionButton = (label: string): HTMLButtonElement =>
      [...missionBox.querySelectorAll<HTMLButtonElement>('.mission-node')]
        .find((button) => button.textContent?.includes(label))!
    click(missionButton('Draft owner A'))
    await settle()
    type(document.querySelector<HTMLInputElement>('#missionbox .mission-detail .reply-input'), 'mission draft A')
    upsertBoard(db, {
      ...AGENT,
      title: 'Mission owners',
      expectedVersion: original.revision,
      rows: [{
        label: 'Mission target B',
        revision: original.rows[1]!.revision,
        status: 'blocked',
        note: 'Choose B.',
      }],
    })
    await pollTick()

    click(missionButton('Mission target B'))
    await settle()

    expect(document.getElementById('missionbox')?.hidden).toBe(true)
    expect(document.querySelector('.stale-drafts-fold')?.textContent).toContain('mission draft A')
  })

})
