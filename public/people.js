// Shared project (#701): whose a card, plan or step is, and who answered it, in the words the
// page draws. A `person` id (`p_` and 16 hex characters) is another person's; null is the hub's
// owner. On the owner's page "You" is the owner; on a guest's page (a hub's scoped viewer) "You"
// is the guest, and the owner goes by the name they set. Pure: the page passes its last
// /api/version, its cards and its plans.
import { isOthersApproval, isViewerPerson } from './attention.js'
import { esc } from './esc.js'
import { hostLabel } from './sessions.js'

const named = (names, key) => (Object.hasOwn(names, key) && typeof names[key] === 'string' ? names[key] : null)
const plainNames = (names) => (names && typeof names === 'object' && !Array.isArray(names) ? names : {})

/**
 * Who this page is, from its last /api/version: a guest's carries `scope` with its own person, the
 * projects where its agents are on and the names of its projects' people (the owner's under
 * `owner`); the owner's carries `names`. It is also the reader public/attention.js counts for.
 */
export function peopleOf(version) {
  const scope = version?.scope
  if (Array.isArray(scope?.projects)) {
    const agents = Array.isArray(scope.agents) ? scope.agents.filter((name) => typeof name === 'string') : []
    return { guest: true, self: typeof scope.person === 'string' ? scope.person : undefined, agents, names: plainNames(scope.names) }
  }
  return { guest: false, self: null, agents: [], names: plainNames(version?.names) }
}

/** Whether `person` (null: the owner) is the one this page belongs to. */
export function isMine(people, person) {
  return isViewerPerson(people, person)
}

/** "You", or the person's display name: a friend with no name is "a friend", an owner with none "the owner". */
export function whoLabel(people, person) {
  const id = person ?? null
  if (isMine(people, id)) return 'You'
  if (id === null) return named(people.names, 'owner') ?? 'the owner'
  return named(people.names, id) ?? 'a friend'
}

/** Whether the page has a name for every person id it shows (the owner and "You" always have one). */
export function knowsName(people, person) {
  const id = person ?? null
  return id === null || isMine(people, id) || named(people.names, id) !== null
}

/** "<b>Friend</b> · Claude Code": the person in bold, then the agent, as a step and a card name them. */
export function whoAgentHtml(people, person, agent) {
  const who = `<b>${esc(whoLabel(people, person))}</b>`
  return agent ? `${who} · ${esc(hostLabel(agent))}` : who
}

/** A stream as its writer named it: a friend's is stored as `<person>/<stream>`, so no two people's meet. */
export function ownStream(thing) {
  const stream = typeof thing?.stream === 'string' ? thing.stream : ''
  const prefix = typeof thing?.person === 'string' ? `${thing.person}/` : null
  return prefix && stream.startsWith(prefix) ? stream.slice(prefix.length) : stream
}

const MARKS = ['person', 'reply_by', 'annotation_by', 'handled_by']
const marked = (thing) => MARKS.some((key) => thing?.[key] !== null && thing?.[key] !== undefined)

/** The projects that hold another person's card, plan, step or answer. */
export function sharedProjects(items, boards) {
  const shared = new Set()
  for (const item of items) if (marked(item)) shared.add(item.project)
  for (const board of boards) if (marked(board) || (board.rows ?? []).some(marked)) shared.add(board.project)
  return shared
}

/**
 * Whether the page names people on this project's things: always on a guest's page, and on the
 * owner's only where another person has something, so an owner-only project looks as it did.
 */
export function namesPeople(people, shared, project) {
  return people.guest || shared.has(project)
}

/** An approval waiting on another person: only the asker's own person may give it. */
export function othersApproval(people, ask) {
  if (!isOthersApproval(people, ask)) return false
  return ask.label !== undefined ? ask.status === 'blocked' : ask.kind === 'question' && ask.status === 'open'
}

/** "shared with Friend" for a plan that holds another person's steps (or is theirs); '' otherwise. */
export function sharedWith(people, board) {
  const others = new Set()
  for (const person of [board.person, ...(board.rows ?? []).map((row) => row.person)]) {
    if (!isMine(people, person)) others.add(person ?? null)
  }
  return others.size ? `shared with ${[...others].map((person) => whoLabel(people, person)).join(', ')}` : ''
}

/**
 * The label over an answer someone else gave: "Friend answered", "Friend declined", "Friend asked to
 * clarify"; null for the page's own, which keeps the words it always had.
 */
export function answeredBy(people, by, kind) {
  if (isMine(people, by)) return null
  const who = whoLabel(people, by)
  if (kind === 'decline') return `${who} declined`
  if (kind === 'clarify') return `${who} asked to clarify`
  return `${who} answered`
}
