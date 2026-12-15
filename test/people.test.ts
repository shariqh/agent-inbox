// Shared project (#701), task 4.1: who a card, plan or step is, in the page's words.
import { describe, expect, it } from 'vitest'
import {
  answeredBy, isMine, knowsName, namesPeople, othersApproval, ownStream, peopleOf, sharedProjects, sharedWith, whoAgentHtml, whoLabel,
} from '../public/people.js'

const FRIEND = 'p_0123456789abcdef'
const OTHER = 'p_fedcba9876543210'
const owner = peopleOf({ current: '3.9.0', mode: 'dev', names: { [FRIEND]: 'Friend' } })
const guest = peopleOf({ current: '3.9.0', scope: { projects: ['garden'], person: FRIEND, agents: ['garden'], names: { owner: 'Sam', [FRIEND]: 'Friend' } } })

describe('who is who', () => {
  it('on the owner\'s page, "You" is the owner and a friend goes by their name, or "a friend"', () => {
    expect(owner.guest).toBe(false)
    expect(whoLabel(owner, null)).toBe('You')
    expect(whoLabel(owner, undefined)).toBe('You')
    expect(whoLabel(owner, FRIEND)).toBe('Friend')
    expect(whoLabel(owner, OTHER)).toBe('a friend')
    expect(isMine(owner, null)).toBe(true)
    expect(isMine(owner, FRIEND)).toBe(false)
  })

  it('on the friend\'s page it is the reverse, and the owner with no name is "the owner"', () => {
    expect(guest.guest).toBe(true)
    expect(whoLabel(guest, FRIEND)).toBe('You')
    expect(whoLabel(guest, null)).toBe('Sam')
    expect(whoLabel(peopleOf({ scope: { projects: ['garden'], person: FRIEND } }), null)).toBe('the owner')
    expect(isMine(guest, null)).toBe(false)
    expect(isMine(guest, FRIEND)).toBe(true)
  })

  it('never takes a name from the prototype or a value that is not text', () => {
    expect(whoLabel(peopleOf({ names: { [FRIEND]: 7 } }), FRIEND)).toBe('a friend')
    expect(whoLabel(owner, 'constructor')).toBe('a friend')
    expect(whoLabel(peopleOf(null), FRIEND)).toBe('a friend')
  })

  it('knows when a name is missing, so the page can read the names again', () => {
    expect(knowsName(owner, null)).toBe(true)
    expect(knowsName(owner, FRIEND)).toBe(true)
    expect(knowsName(owner, OTHER)).toBe(false)
    expect(knowsName(guest, FRIEND)).toBe(true)
  })

  it('puts the person in bold before the agent, escaped', () => {
    expect(whoAgentHtml(owner, FRIEND, 'claude-code')).toBe('<b>Friend</b> · Claude Code')
    expect(whoAgentHtml(owner, null, 'copilot')).toBe('<b>You</b> · Copilot')
    expect(whoAgentHtml(owner, null, '')).toBe('<b>You</b>')
    expect(whoAgentHtml(peopleOf({ names: { [FRIEND]: '<i>x</i>' } }), FRIEND, '<script>')).toBe('<b>&lt;i&gt;x&lt;/i&gt;</b> · &lt;script&gt;')
  })

  it('shows a friend\'s stream without the person it is stored under', () => {
    expect(ownStream({ stream: `${FRIEND}/main`, person: FRIEND })).toBe('main')
    expect(ownStream({ stream: 'main', person: null })).toBe('main')
    expect(ownStream({ stream: `${OTHER}/main`, person: FRIEND })).toBe(`${OTHER}/main`)
    expect(ownStream({ person: FRIEND })).toBe('')
  })
})

describe('where the page names people', () => {
  it('only in a project holding another person\'s card, plan, step or answer, or on a guest\'s page', () => {
    const items = [
      { project: 'garden', person: FRIEND },
      { project: 'kitchen', person: null, reply_by: null },
      { project: 'orchard', reply_by: FRIEND },
    ]
    const boards = [
      { project: 'shed', person: null, rows: [{ person: null, handled_by: FRIEND }] },
      { project: 'attic', person: null, rows: [{ person: null }] },
    ]
    const shared = sharedProjects(items, boards)
    expect([...shared].sort()).toEqual(['garden', 'orchard', 'shed'])
    expect(namesPeople(owner, shared, 'kitchen')).toBe(false)
    expect(namesPeople(owner, shared, 'garden')).toBe(true)
    expect(namesPeople(guest, new Set(), 'kitchen')).toBe(true)
  })

  it('says whom a plan is shared with, by the other people\'s names', () => {
    expect(sharedWith(owner, { person: null, rows: [{ person: null }, { person: FRIEND }] })).toBe('shared with Friend')
    expect(sharedWith(owner, { person: null, rows: [{ person: null }] })).toBe('')
    expect(sharedWith(guest, { person: null, rows: [{ person: FRIEND }] })).toBe('shared with Sam')
  })
})

describe('approvals and answers', () => {
  const approval = { kind: 'question', status: 'open', action_owner: 'approval' }
  const step = { label: 'Check the prices', status: 'blocked', action_owner: 'approval' }

  it('an open approval is someone else\'s unless the asker\'s person is this page\'s', () => {
    expect(othersApproval(owner, { ...approval, person: FRIEND })).toBe(true)
    expect(othersApproval(owner, { ...approval, person: null })).toBe(false)
    expect(othersApproval(guest, { ...approval, person: null })).toBe(true)
    expect(othersApproval(guest, { ...approval, person: FRIEND })).toBe(false)
    expect(othersApproval(owner, { ...step, person: FRIEND })).toBe(true)
    expect(othersApproval(owner, { ...step, status: 'partial', person: FRIEND })).toBe(false)
    expect(othersApproval(owner, { ...approval, status: 'resolved', person: FRIEND })).toBe(false)
    expect(othersApproval(owner, { ...approval, action_owner: 'decision', person: FRIEND })).toBe(false)
  })

  it('labels an answer someone else gave, and leaves this page\'s own alone', () => {
    expect(answeredBy(owner, FRIEND, 'answer')).toBe('Friend answered')
    expect(answeredBy(owner, FRIEND, 'decline')).toBe('Friend declined')
    expect(answeredBy(owner, FRIEND, 'clarify')).toBe('Friend asked to clarify')
    expect(answeredBy(owner, null, 'answer')).toBeNull()
    expect(answeredBy(guest, null, 'answer')).toBe('Sam answered')
    expect(answeredBy(guest, FRIEND, 'answer')).toBeNull()
  })
})

// task 4.3: the page is the reader its counts are for, so it carries where a guest's agents are on
describe('the page as a reader (task 4.3)', () => {
  it('a guest\'s page carries the projects where its agents are on; the owner\'s and an older hub\'s, none', () => {
    expect(guest.agents).toEqual(['garden'])
    expect(owner.agents).toEqual([])
    expect(peopleOf({ scope: { projects: ['garden'], person: FRIEND } }).agents).toEqual([])
    expect(peopleOf({ scope: { projects: ['garden'], agents: 'garden' } }).agents).toEqual([])
    expect(peopleOf({ scope: { projects: ['garden'], agents: ['garden', 7] } }).agents).toEqual(['garden'])
    expect(peopleOf(null).agents).toEqual([])
  })
})
