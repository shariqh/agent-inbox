// #787 All view: one list from each Mac's half. A hub's half is checked first (the page's own validators
// for the route, and every id the prefixer touches a string), then each half is marked: the laptop's with
// `mac: 'this'`, a hub's with its prefixed ids. Every merge takes a list of halves, so a third Mac needs no
// new code. The stores' tie-breakers (SQLite rowids) are not in the bodies, so records with equal sort keys
// keep their Mac's own order, the laptop's half first.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (The routes).
import { createHash } from 'node:crypto'
import { markThis, prefixActivity, prefixBoard, prefixChat, prefixId, prefixItem, prefixMessage, prefixSpan } from './all-ids.js'

export type Half<T> = { mac: 'this' | string; body: T }

type Rec = Record<string, unknown>
type Merge = { validate(body: unknown): boolean; merge(halves: Half<unknown>[]): unknown }

// ── validators: public/snapshots.js's for the same routes, plus the ids the prefixer touches ──

const record = (value: unknown): value is Rec => value !== null && typeof value === 'object' && !Array.isArray(value)
const strings = (value: unknown, keys: readonly string[]): value is Rec => record(value) && keys.every((key) => typeof value[key] === 'string')
const optionalStrings = (value: Rec, keys: readonly string[]): boolean =>
  keys.every((key) => value[key] === undefined || value[key] === null || typeof value[key] === 'string')
const counts = (value: unknown, keys: readonly string[]): value is Rec =>
  record(value) && keys.every((key) => Number.isInteger(value[key]) && (value[key] as number) >= 0)
const listOf = (value: unknown, each: (entry: unknown) => boolean): value is unknown[] => Array.isArray(value) && value.every(each)

const item = (value: unknown): boolean => strings(value, ['id', 'title', 'project', 'agent', 'kind', 'status']) && optionalStrings(value, ['session', 'relay_conn'])
const group = (value: unknown): boolean => strings(value, ['project']) && listOf(value['items'], item)
const closedHistory = (value: unknown): boolean => value === undefined || (counts(value, ['total', 'loaded'])
  && (value['before'] === null || typeof value['before'] === 'string')
  && listOf(value['older'], (older) => strings(older, ['project', 'agent']) && counts(older, ['items', 'outcomes'])
    && (older['latest'] === undefined || older['latest'] === null || typeof older['latest'] === 'string')))
const items = (value: unknown): boolean => record(value) && listOf(value['needsYou'], group) && listOf(value['notes'], group)
  && listOf(value['done'], item) && closedHistory(value['history'])
const history = (value: unknown): boolean => record(value) && listOf(value['done'], item)
const board = (value: unknown): boolean => strings(value, ['id', 'title', 'project', 'agent']) && optionalStrings(value, ['session'])
  && listOf(value['rows'], (row) => strings(row, ['id', 'label', 'status']))
  && record(value['progress']) && ['done', 'countable', 'fraction'].every((key) => Number.isFinite((value['progress'] as Rec)[key]))
const boards = (value: unknown): boolean => listOf(value, board)
const planTags = (value: unknown): boolean => record(value) && listOf(value['plans'], (entry) => strings(entry, ['id', 'tag']))
const taggedPlans = (value: unknown): boolean => record(value) && listOf(value['plans'], (entry) => strings(entry, ['tag']) && board(entry['plan']))
const archivedSummary = (value: unknown): boolean => record(value) && boards(value['plans'])
  && (value['plans'] as Rec[]).every((plan) => counts(plan['omitted'], ['outcomes'])
    && (typeof (plan['omitted'] as Rec)['latest'] === 'string' || ((plan['omitted'] as Rec)['latest'] === null && (plan['omitted'] as Rec)['outcomes'] === 0)))
const activity = (value: unknown): boolean => listOf(value, (row) => strings(row, ['session', 'started_at']) && optionalStrings(row, ['parent_session', 'driven_launch', 'last_call_at']))
const spans = (value: unknown): boolean => listOf(value, (span) => strings(span, ['session', 'started_at']))
const closed = (value: unknown): boolean => listOf(value, (name) => typeof name === 'string')
const links = (value: unknown): boolean => listOf(value, (link) => strings(link, ['repo', 'branch']))
const HIERARCHY = new Set([undefined, null, 'ok', 'unavailable'])
const TRUNCATED = ['roots', 'ancestors', 'children', 'dependencies', 'edges'] as const
const issueGraph = (value: unknown): boolean => record(value) && value['version'] === 1
  && listOf(value['nodes'], (node) => strings(node, ['key']))
  && listOf(value['edges'], (edge) => strings(edge, ['from', 'to']))
  && listOf(value['roots'], (root) => strings(root, ['key']) && HIERARCHY.has(root['hierarchy'] as string | null | undefined))
  && record(value['aliases'])
  && (value['truncated'] === undefined || record(value['truncated']))
const message = (value: unknown): boolean => strings(value, ['id', 'session', 'text', 'status', 'created_at']) && Number.isInteger(value['revision'])
const messages = (value: unknown): boolean => record(value) && listOf(value['open'], message) && listOf(value['closed'], message)

const CHAT_COUNTS = ['total', 'hidden', 'claude', 'copilot', 'live'] as const
const chat = (value: unknown): boolean => strings(value, ['id', 'tool']) && optionalStrings(value, ['session'])
const chatsBody = (value: unknown): boolean => record(value) && listOf(value['chats'], chat) && counts(value['counts'], CHAT_COUNTS)
  && typeof value['truncated'] === 'boolean' && record(value['retention']) && typeof value['retention']['claudeDays'] === 'number'

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const newestFirst = (key: string) => (a: Rec, b: Rec): number => byName(text(b[key]), text(a[key]))
const oldestFirst = (key: string) => (a: Rec, b: Rec): number => byName(text(a[key]), text(b[key]))
const later = (a: unknown, b: unknown): string | null => {
  const left = typeof a === 'string' ? a : null
  const right = typeof b === 'string' ? b : null
  return left === null ? right : right === null || left >= right ? left : right
}

// the laptop's half first, then each hub's in the order given
const ordered = <T>(halves: Half<T>[]): Half<T>[] => [...halves.filter((half) => half.mac === 'this'), ...halves.filter((half) => half.mac !== 'this')]
const marker = (mac: string, prefix: (hub8: string, value: Rec) => Rec) => (value: Rec): Rec => (mac === 'this' ? markThis(value) : prefix(mac, value))

/** A plan tag in the merged lists: the Mac's own tag, keyed by the Mac, so one tag never names two Macs' plans. */
export function mergedTag(mac: string, tag: string): string {
  return createHash('sha256').update(`all1\n${mac}\n${tag}`).digest('base64url').slice(0, 22)
}

/** A hub's closed project, apart from the laptop's project of the same name. public/mac.js reads the same key. */
function closedKey(hub8: string, name: string): string {
  return `${hub8}\u001f${name}`
}

function mergeHistory(halves: Rec[]): Rec | undefined {
  if (halves.length === 0) return undefined
  const older = new Map<string, Rec>()
  let before: string | null = null
  let total = 0
  let loaded = 0
  for (const part of halves) {
    total += part['total'] as number
    loaded += part['loaded'] as number
    before = later(before, part['before'])
    for (const group of part['older'] as Rec[]) {
      const key = JSON.stringify([group['project'], group['agent']])
      const held = older.get(key)
      older.set(key, held
        ? { ...held, items: (held['items'] as number) + (group['items'] as number), outcomes: (held['outcomes'] as number) + (group['outcomes'] as number), latest: later(held['latest'], group['latest']) }
        : { project: group['project'], agent: group['agent'], items: group['items'], outcomes: group['outcomes'], latest: typeof group['latest'] === 'string' ? group['latest'] : null })
    }
  }
  return {
    total, loaded, before,
    older: [...older.values()].sort((a, b) => byName(text(a['project']), text(b['project'])) || byName(text(a['agent']), text(b['agent']))),
  }
}

function mergeItems(halves: Half<unknown>[]): Rec {
  const lists = { needsYou: new Map<string, Rec[]>(), notes: new Map<string, Rec[]>() }
  const done: Rec[] = []
  const histories: Rec[] = []
  for (const { mac, body } of ordered(halves as Half<Rec>[])) {
    const mark = marker(mac, prefixItem)
    for (const key of ['needsYou', 'notes'] as const) {
      for (const group of body[key] as Rec[]) {
        const project = group['project'] as string
        const list = lists[key].get(project) ?? []
        list.push(...(group['items'] as Rec[]).map(mark))
        lists[key].set(project, list)
      }
    }
    done.push(...(body['done'] as Rec[]).map(mark))
    if (record(body['history'])) histories.push(body['history'])
  }
  const regroup = (map: Map<string, Rec[]>) => [...map.entries()]
    .map(([project, list]) => ({ project, items: list.sort(newestFirst('created_at')) }))
    .sort((a, b) => a.project.localeCompare(b.project))
  const merged: Rec = { needsYou: regroup(lists.needsYou), notes: regroup(lists.notes), done: done.sort(newestFirst('created_at')) }
  const summary = mergeHistory(histories)
  if (summary) merged['history'] = summary
  return merged
}

function mergeHistoryItems(halves: Half<unknown>[]): Rec {
  return { done: ordered(halves as Half<Rec>[]).flatMap(({ mac, body }) => (body['done'] as Rec[]).map(marker(mac, prefixItem))).sort(newestFirst('created_at')) }
}

function mergeBoards(halves: Half<unknown>[]): Rec[] {
  return ordered(halves as Half<Rec[]>[]).flatMap(({ mac, body }) => body.map(marker(mac, prefixBoard))).sort(newestFirst('updated_at'))
}

function mergeSummary(halves: Half<unknown>[]): Rec {
  return { plans: mergeBoards((halves as Half<Rec>[]).map(({ mac, body }) => ({ mac, body: body['plans'] }))) }
}

function mergeTags(halves: Half<unknown>[]): Rec {
  return {
    plans: ordered(halves as Half<Rec>[]).flatMap(({ mac, body }) => (body['plans'] as Rec[]).map((entry) => ({
      id: mac === 'this' ? entry['id'] : prefixId(mac, entry['id'] as string),
      tag: mergedTag(mac, entry['tag'] as string),
    }))),
  }
}

// in the halves' order: src/all-routes.ts puts the answer in the order the ids were asked
function mergePlans(halves: Half<unknown>[]): Rec {
  return {
    plans: ordered(halves as Half<Rec>[]).flatMap(({ mac, body }) => (body['plans'] as Rec[]).map((entry) => ({
      tag: mergedTag(mac, entry['tag'] as string),
      plan: marker(mac, prefixBoard)(entry['plan'] as Rec),
    }))),
  }
}

function mergeActivity(halves: Half<unknown>[]): Rec[] {
  const lastActive = (row: Rec): string => text(row['last_call_at'] ?? row['started_at'])
  return ordered(halves as Half<Rec[]>[]).flatMap(({ mac, body }) => body.map(marker(mac, prefixActivity))).sort((a, b) => {
    if (Boolean(a['idle']) !== Boolean(b['idle'])) return a['idle'] ? 1 : -1
    if (a['idle']) return byName(lastActive(b), lastActive(a))
    return byName(text(a['started_at']), text(b['started_at']))
  })
}

function mergeSpans(halves: Half<unknown>[]): Rec[] {
  return ordered(halves as Half<Rec[]>[]).flatMap(({ mac, body }) => body.map(marker(mac, prefixSpan))).sort(oldestFirst('started_at'))
}

function mergeClosed(halves: Half<unknown>[]): string[] {
  return ordered(halves as Half<string[]>[]).flatMap(({ mac, body }) => (mac === 'this' ? body : body.map((name) => closedKey(mac, name)))).sort(byName)
}

function mergeLinks(halves: Half<unknown>[]): Rec[] {
  const triple = (link: Rec): [string, string, string] => [text(link['repo']), text(link['branch']), text(link['head_repo'])]
  const kept = new Map<string, Rec>()
  for (const { body } of ordered(halves as Half<Rec[]>[])) {
    for (const link of body) {
      const key = JSON.stringify(triple(link))
      const held = kept.get(key)
      if (!held || text(link['fetched_at']) > text(held['fetched_at'])) kept.set(key, link)
    }
  }
  return [...kept.values()].sort((a, b) => {
    const [left, right] = [triple(a), triple(b)]
    return byName(left[0], right[0]) || byName(left[1], right[1]) || byName(left[2], right[2])
  })
}

function mergeIssues(halves: Half<unknown>[]): Rec {
  const nodes = new Map<string, Rec>()
  const edges = new Map<string, Rec>()
  const roots = new Map<string, Rec>()
  const aliases: Rec = {}
  const truncated: Record<string, number> = Object.fromEntries(TRUNCATED.map((key) => [key, 0]))
  for (const { body } of ordered(halves as Half<Rec>[])) {
    for (const node of body['nodes'] as Rec[]) {
      const held = nodes.get(node['key'] as string)
      if (!held || text(node['observed_at']) > text(held['observed_at'])) nodes.set(node['key'] as string, node)
    }
    for (const edge of body['edges'] as Rec[]) {
      const key = JSON.stringify([edge['kind'], edge['from'], edge['to']])
      if (!edges.has(key)) edges.set(key, edge)
    }
    for (const root of body['roots'] as Rec[]) if (!roots.has(root['key'] as string)) roots.set(root['key'] as string, root)
    for (const [alias, key] of Object.entries(body['aliases'] as Rec)) if (!Object.hasOwn(aliases, alias)) aliases[alias] = key
    const cut = record(body['truncated']) ? body['truncated'] : {}
    for (const key of TRUNCATED) truncated[key]! += Number.isFinite(cut[key]) ? (cut[key] as number) : 0
  }
  return { version: 1, nodes: [...nodes.values()], edges: [...edges.values()], roots: [...roots.values()], aliases, truncated }
}

// the page shows the newest closed messages of one Mac's list at most: 100 (RECENT_CLOSED_MESSAGES)
const CLOSED_MESSAGES = 100

function mergeMessages(halves: Half<unknown>[]): Rec {
  const all = ordered(halves as Half<Rec>[]).map(({ mac, body }) => ({ mark: marker(mac, prefixMessage), body }))
  return {
    open: all.flatMap(({ mark, body }) => (body['open'] as Rec[]).map(mark)).sort(oldestFirst('created_at')),
    closed: all.flatMap(({ mark, body }) => (body['closed'] as Rec[]).map(mark)).sort(newestFirst('closed_at')).slice(0, CLOSED_MESSAGES),
  }
}

// the chats list's own order (src/chat-index.ts chatsResponse): newest activity first, a chat with no time last, then by id
const activeAt = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : Number.NaN)
function byActivity(a: Rec, b: Rec): number {
  const x = activeAt(a['lastActiveAt'])
  const y = activeAt(b['lastActiveAt'])
  if (Number.isNaN(x) !== Number.isNaN(y)) return Number.isNaN(x) ? 1 : -1
  return (Number.isNaN(x) ? 0 : y - x) || byName(text(a['id']), text(b['id']))
}

function mergeChats(halves: Half<unknown>[]): Rec {
  const all = ordered(halves as Half<Rec>[])
  const total = Object.fromEntries(CHAT_COUNTS.map((key) => [key, all.reduce((sum, { body }) => sum + ((body['counts'] as Rec)[key] as number), 0)]))
  return {
    chats: all.flatMap(({ mac, body }) => (body['chats'] as Rec[]).map(marker(mac, prefixChat))).sort(byActivity),
    counts: total,
    truncated: all.some(({ body }) => body['truncated'] === true),
    // the days a Claude Code chat is kept are This Mac's setting, and the laptop's half comes first
    retention: all[0]!.body['retention'],
  }
}

/** Release 1's 14 merged reads and release 2's chats, by the laptop route each one merges. */
export const MERGES = {
  '/api/items': { validate: items, merge: mergeItems },
  '/api/items/history': { validate: history, merge: mergeHistoryItems },
  '/api/boards': { validate: boards, merge: mergeBoards },
  '/api/boards/tags': { validate: planTags, merge: mergeTags },
  '/api/boards/plans': { validate: taggedPlans, merge: mergePlans },
  '/api/boards/archived': { validate: boards, merge: mergeBoards },
  '/api/boards/archived/summary': { validate: archivedSummary, merge: mergeSummary },
  '/api/boards/archived/plans': { validate: boards, merge: mergeBoards },
  '/api/activity': { validate: activity, merge: mergeActivity },
  '/api/activity/history': { validate: spans, merge: mergeSpans },
  '/api/projects/closed': { validate: closed, merge: mergeClosed },
  '/api/links': { validate: links, merge: mergeLinks },
  '/api/issues': { validate: issueGraph, merge: mergeIssues },
  '/api/messages': { validate: messages, merge: mergeMessages },
  '/api/chats': { validate: chatsBody, merge: mergeChats },
} as const satisfies Record<string, Merge>

export type AllRead = keyof typeof MERGES
