// A joined project on the friend's Mac (shared project, PR 3;
// docs/superpowers/specs/2026-12-10-shared-project-design.md, "The friend's agents reach the project").
// One of this Mac's projects may be joined to a project on another Mac's Inbox (the hub). Its agents'
// questions and plans then live on the hub, and this Mac keeps two things: the join, and a wake mirror
// of the asks its agents made there, so the hooks and watchers here can wake a session when the hub
// answers.
//
// Read by Electron main (from dist/, as src/relay-ops.ts is: the socket in electron/shared-socket.cjs
// looks joins up) and by the stdio MCP server, so it imports only the store and the pure reserved-name
// list: no network, nothing viewer-only. Every value is checked here; the SQL is in src/store.ts.
import type Database from 'better-sqlite3'
import { isReservedProject } from '../public/reserved-projects.js'
import {
  applySharedAsks, dropJoinedProjects, getJoinedProject, getSharedAsk, hubSharedAskState, insertSharedAsk, listAnsweredSharedAsks,
  listJoinedProjects, listUnseenSharedAsksIn, markSharedAsksSeen, openDb, putJoinedProject, sessionServerLive,
} from './store.js'

export interface JoinedProject { project: string; hub: string; hubLabel: string; hubProject: string; joinedAt: string }

// the connection's id for a hub (electron/remote-connect-rules.cjs HUB_ID)
const HUB_ID = /^[0-9a-f]{8}$/
// the pairing a join is made under: a hash of the app's pairing-file location (electron/remote-connect.cjs `pairing`)
const PAIRING = /^[0-9a-f]{16}$/
const CONTROL = /[\u0000-\u001f\u007f]/
const PROJECT_MAX = 254
const LABEL_MAX = 40
const KEY_MAX = 200
const SESSION_MAX = 128
const ASKS_MAX = 1000
// The key of an ask made on the hub, as its GET /api/shared/asks names it: `item:<id>` or
// `row:<id>:<action_version>`. The same rule as src/shared-client.ts SHARED_ASK_KEY (a test pins the two),
// kept here so this module imports only the store. A key reaches a watch's shell_id: nothing else is recorded.
const ASK_KEY = /^(?:item:[0-9A-Za-z-]{1,64}|row:[0-9A-Za-z-]{1,64}:[1-9][0-9]{0,9})$/

const line = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= max && !CONTROL.test(value)
const projectName = (value: unknown): value is string => line(value, PROJECT_MAX) && !isReservedProject(value)
const now = (): string => new Date().toISOString()

const id = (value: unknown, rule: RegExp): value is string => typeof value === 'string' && rule.test(value)

/**
 * Joins this Mac's `project` to `hubProject` on hub `hub`, under the app's pairing `pairing`; false, and nothing
 * written, for a value that is not one.
 */
export function joinProject(db: Database.Database, project: string, hub: string, hubLabel: string, hubProject: string, pairing: string): boolean {
  if (!projectName(project) || !projectName(hubProject) || !id(hub, HUB_ID) || !line(hubLabel, LABEL_MAX) || !id(pairing, PAIRING)) return false
  putJoinedProject(db, { project, hub, hub_label: hubLabel, hub_project: hubProject, joined_at: now(), pairing })
  return true
}

/** Leaves the project: the join goes, and its open asks close. False when it was not joined. */
export function leaveProject(db: Database.Database, project: string): boolean {
  if (!projectName(project)) return false
  return dropJoinedProjects(db, { project }, now()) > 0
}

/** Leaves every project joined to hub `hub` under pairing `pairing` (the hub was removed), closing their open asks; how many were joined. */
export function leaveHub(db: Database.Database, pairing: string, hub: string): number {
  return id(pairing, PAIRING) && id(hub, HUB_ID) ? dropJoinedProjects(db, { pairing, hub }, now()) : 0
}

/**
 * Leaves every project joined under pairing `pairing` to a hub other than `keep`, the one its pairing file holds
 * (every one when null), closing their open asks; how many were joined. Another pairing's joins, and joins with
 * none, are never touched.
 */
export function sweepJoins(db: Database.Database, pairing: string, keep: string | null): number {
  if (!id(pairing, PAIRING) || (keep !== null && !id(keep, HUB_ID))) return 0
  return dropJoinedProjects(db, { pairing, except: keep }, now())
}

/** The join of this Mac's `project`, or null. */
export function joinedProject(db: Database.Database, project: string): JoinedProject | null {
  if (!projectName(project)) return null
  const row = getJoinedProject(db, project)
  return row === null ? null : { project: row.project, hub: row.hub, hubLabel: row.hub_label, hubProject: row.hub_project, joinedAt: row.joined_at }
}

/**
 * Records a question or blocked step a session of this Mac made on the hub; false when not recorded (a repeat,
 * a key that is not an ask's, or a bad value).
 */
export function recordSharedAsk(db: Database.Database, key: string, project: string, session: string): boolean {
  if (typeof key !== 'string' || !ASK_KEY.test(key) || !projectName(project) || !line(session, SESSION_MAX)) return false
  return insertSharedAsk(db, key, project, session, now())
}

/**
 * Applies the hub's `GET /api/shared/asks` list to the open asks of the projects joined to `hub`:
 * answered ones are marked, ones it no longer lists are closed, and an answer seen before is unseen again when
 * its revision moved. `listedAt` is when the list was asked for (default now): an ask recorded since is kept.
 * A list that is not all `{ key, answered, revision }` (a whole number from 0) changes nothing.
 */
export function markSharedAsks(
  db: Database.Database, hub: string, asks: ReadonlyArray<{ key: string; answered: boolean; revision: number }>, options: { listedAt?: string } = {},
): { answered: number; closed: number } {
  const none = { answered: 0, closed: 0 }
  if (typeof hub !== 'string' || !HUB_ID.test(hub) || !Array.isArray(asks) || asks.length > ASKS_MAX) return none
  const valid = (ask: unknown): ask is { key: string; answered: boolean; revision: number } => {
    const { key, answered, revision } = (ask ?? {}) as Record<string, unknown>
    return typeof ask === 'object' && line(key, KEY_MAX) && typeof answered === 'boolean' && Number.isSafeInteger(revision) && (revision as number) >= 0
  }
  if (!asks.every(valid)) return none
  const listedAt = options.listedAt !== undefined && !Number.isNaN(Date.parse(options.listedAt)) ? new Date(options.listedAt).toISOString() : now()
  return applySharedAsks(db, hub, asks.map(({ key, answered, revision }) => ({ key, answered, revision })), listedAt, now())
}

/**
 * The open asks of the projects joined to hub `hub`: 'none', 'unseen' while one is not yet seen, or 'seen' when
 * all are answered and seen; 'none' for a value that is not a hub id.
 */
export function openSharedAsks(db: Database.Database, hub: string): 'none' | 'unseen' | 'seen' {
  return id(hub, HUB_ID) ? hubSharedAskState(db, hub) : 'none'
}

/** The recorded ask `key`, or null. */
export function sharedAsk(db: Database.Database, key: string): ReturnType<typeof getSharedAsk> {
  return line(key, KEY_MAX) ? getSharedAsk(db, key) : null
}

/** The asks the sessions `sessions` made that the hub has answered and none of them has seen yet, oldest first. */
export function answeredSharedAsks(db: Database.Database, sessions: readonly string[]): Array<{ key: string; project: string; session: string }> {
  const valid = sessions.filter((session) => line(session, SESSION_MAX))
  return valid.length === 0 ? [] : listAnsweredSharedAsks(db, valid)
}

/**
 * The unseen open asks in `projects` (never an `@` one) made by a session that is not one of `servers` and whose
 * server is gone: a resumed or unlinked session in the project is woken for their answers instead (PR 3b). A
 * session whose server still runs is never in it: its asks are its own to wake for.
 */
export function orphanSharedAsks(db: Database.Database, projects: readonly string[], servers: readonly string[]): Array<{ key: string; project: string; session: string; answered: boolean }> {
  const own = new Set(servers)
  const live = new Map<string, boolean>()
  const gone = (session: string): boolean => {
    if (!live.has(session)) live.set(session, sessionServerLive(db, session))
    return live.get(session) === false
  }
  return listUnseenSharedAsksIn(db, projects.filter(projectName)).filter((ask) => !own.has(ask.session) && gone(ask.session))
}

/**
 * Marks seen the asks of `keys` that session `session` delivered: those it made, and those of a session whose
 * server is gone (a resumed session's earlier one, PR 3b). A live session's ask is never marked, so its own wake
 * is kept. An answer delivered before the app marked it is marked answered too, so it cannot wake a session
 * later. How many were marked.
 */
export function seeSharedAnswers(db: Database.Database, session: string, keys: readonly string[]): number {
  if (!line(session, SESSION_MAX)) return 0
  const asks = keys.filter((key) => line(key, KEY_MAX)).map((key) => getSharedAsk(db, key))
    .filter((ask) => ask !== null && ask.seen_at === null && (ask.session === session || !sessionServerLive(db, ask.session)))
    .map((ask) => ({ key: ask!.key, session: ask!.session }))
  return asks.length === 0 ? 0 : markSharedAsksSeen(db, asks, now())
}

/** What Electron main does with this Mac's joins and its wake mirror (electron/shared-socket.cjs, electron/shared-asks-watch.cjs). */
export interface SharedLocal {
  joinedProject(project: string): JoinedProject | null
  /** Task 4.2: joins this Mac's `project` to `hubProject` on `hub` (the friend's choice in Settings); false when a value is not one. */
  joinProject(project: string, hub: string, hubLabel: string, hubProject: string, pairing: string): boolean
  /** Task 4.2: the joins made under `pairing`, by project; none for a value that is not a pairing id. */
  joins(pairing: string): Array<{ project: string; hub: string; hubProject: string }>
  openAsks(hub: string): 'none' | 'unseen' | 'seen'
  markAsks(hub: string, asks: ReadonlyArray<{ key: string; answered: boolean; revision: number }>, options?: { listedAt?: string }): { answered: number; closed: number }
  leaveProject(project: string): boolean
  leaveHub(pairing: string, hub: string): number
  sweepJoins(pairing: string, keep: string | null): number
  close(): void
}

/**
 * Electron main's own connection to this Mac's database: the socket's join lookups, and the app's wake
 * mirror (the hub's list applied, a project left, a removed hub's joins dropped).
 */
export function openSharedLocal(path: string): SharedLocal {
  const db = openDb(path)
  return {
    joinedProject: (project) => joinedProject(db, project),
    joinProject: (project, hub, hubLabel, hubProject, pairing) => joinProject(db, project, hub, hubLabel, hubProject, pairing),
    joins: (pairing) => (id(pairing, PAIRING) ? listJoinedProjects(db, pairing).map((row) => ({ project: row.project, hub: row.hub, hubProject: row.hub_project })) : []),
    openAsks: (hub) => openSharedAsks(db, hub),
    markAsks: (hub, asks, options) => markSharedAsks(db, hub, asks, options),
    leaveProject: (project) => leaveProject(db, project),
    leaveHub: (pairing, hub) => leaveHub(db, pairing, hub),
    sweepJoins: (pairing, keep) => sweepJoins(db, pairing, keep),
    close: () => db.close(),
  }
}
