// #787 All view, release 2: the token figures of two Macs added on one window, or the reason they are not. All of it is
// pure. A timeline is a grid of buckets from `startMs`, one per `bucketMs`; two Macs' figures add only on the same grid,
// as a sum over two misaligned grids would be wrong in every bucket. The viewer asks both Macs for the same end
// (src/all-routes.ts), so a body that still differs came from a Mac that ignored it.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (Version floor, Home's card).

interface Project { in: number[]; out: number[]; uncounted: number }
interface Span { in: number; out: number }
/** One tool's part of a timeline: the shape src/copilot-usage.ts's `ToolTimeline` has and the page's `readPart` demands. */
interface Part { projects: Record<string, Project>; total: Span; chats: number; counting: boolean; uncounted: number }
export interface Timeline extends Part { startMs: number; bucketMs: number; copilot?: Part; opencode?: Part }

export type UsageWhy = 'update' | 'not_counted'
/** What Home's card knows of each Mac's tokens: This Mac first, then each hub. `away` is a hub not asked (checking, offline or gone). */
export type UsageMac = { mac: 'this' | string; added: boolean; why: null | UsageWhy | 'away'; tokens: Record<string, number> | null }

const TOOLS = ['copilot', 'opencode'] as const
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const numbers = (value: unknown): value is number[] => Array.isArray(value) && value.every(finiteNumber)
const num = (value: unknown): number => (finiteNumber(value) ? value : 0)
const entries = (projects: Record<string, Project> | undefined): Array<[string, Project]> => (isRecord(projects) ? Object.entries(projects) : [])
const partsOf = (timeline: Timeline): Part[] => [timeline, ...TOOLS.map((tool) => timeline[tool]).filter((part): part is Part => part !== undefined)]

/** The usage panel's summary of one tool's day windows. */
function summaryBody(value: unknown): boolean {
  return isRecord(value) && isRecord(value['today']) && isRecord(value['week']) && finiteNumber(value['chats'])
    && typeof value['counting'] === 'boolean' && finiteNumber(value['uncounted'])
}

/** The bucket counts of every list a part names; more than one value means the lists do not agree. */
function lengthsOf(parts: Part[]): Set<number> {
  const found = new Set<number>()
  for (const part of parts) {
    for (const [, project] of entries(part.projects)) {
      found.add(project.in.length)
      found.add(project.out.length)
    }
  }
  return found
}

/** The most buckets the page reads in one list (public/dash-tokens.js TIMELINE_MAX_BUCKETS). */
const MAX_BUCKETS = 1000
const count = (value: unknown): value is number => finiteNumber(value) && value >= 0
const countList = (value: unknown): value is number[] => Array.isArray(value) && value.length <= MAX_BUCKETS && value.every(count)

/** Whether one tool's part is what the page's `readPart` (public/dash-tokens.js) reads: a part it would drop costs this Mac's own figures too. */
function readablePart(part: unknown): boolean {
  if (!isRecord(part) || typeof part['counting'] !== 'boolean' || !count(part['chats']) || !count(part['uncounted']) || !isRecord(part['projects'])) return false
  return Object.values(part['projects']).every((project) => isRecord(project) && countList(project['in']) && countList(project['out']) && count(project['uncounted']))
}

/** Whether `body` is a `/api/usage` answer the merge may add: every part of its timeline is one the page reads, on one bucket count. */
export function usageBody(body: unknown): boolean {
  if (!isRecord(body) || !summaryBody(body['claude']) || !isRecord(body['models'])) return false
  for (const tool of TOOLS) if (body[tool] !== undefined && !summaryBody(body[tool])) return false
  const timeline = body['timeline']
  if (timeline === undefined) return true
  if (!isRecord(timeline) || !finiteNumber(timeline['startMs']) || !finiteNumber(timeline['bucketMs']) || timeline['bucketMs'] <= 0) return false
  const parts: Part[] = []
  for (const part of [timeline, ...TOOLS.map((tool) => timeline[tool])]) {
    if (part === undefined) continue
    if (!readablePart(part)) return false
    parts.push(part as unknown as Part)
  }
  return lengthsOf(parts).size <= 1
}

/** The stalled answer of src/viewer.ts: nothing counted and one chat given up on. A Mac that gave up has no figures to add. */
export function gaveUp(timeline: Timeline): boolean {
  return num(timeline.chats) === 0 && num(timeline.uncounted) > 0 && entries(timeline.projects).length === 0
}

/** Whether a hub's timeline cannot be added to anything: its count gave up or its own lists disagree. */
export function hubUnusable(timeline: Timeline): boolean {
  return gaveUp(timeline) || lengthsOf(partsOf(timeline)).size > 1
}

/** Two Macs' versions of one part: a project only one Mac has is kept as that Mac's, and the flags and counts add. */
function addPart(laptop: Part | undefined, hub: Part | undefined): Part | undefined {
  if (laptop === undefined || hub === undefined) return laptop ?? hub
  const mine = new Map(entries(laptop.projects))
  const theirs = new Map(entries(hub.projects))
  const projects = new Map<string, Project>()
  for (const name of new Set([...mine.keys(), ...theirs.keys()])) {
    const a = mine.get(name)
    const b = theirs.get(name)
    if (a && b) projects.set(name, { in: a.in.map((value, index) => value + num(b.in[index])), out: a.out.map((value, index) => value + num(b.out[index])), uncounted: num(a.uncounted) + num(b.uncounted) })
    else projects.set(name, { ...(a ?? b)! })
  }
  return {
    projects: Object.fromEntries(projects),
    total: { in: num(laptop.total?.in) + num(hub.total?.in), out: num(laptop.total?.out) + num(hub.total?.out) },
    chats: num(laptop.chats) + num(hub.chats),
    counting: laptop.counting === true || hub.counting === true,
    uncounted: num(laptop.uncounted) + num(hub.uncounted),
  }
}

/**
 * The laptop's timeline and a hub's added, per project and tool. `update` when the two are not on one grid (a hub that
 * answered on another window); `not_counted` when either Mac's own count gave up or its lists disagree.
 */
export function addTimelines(laptop: Timeline, hub: Timeline): { ok: true; timeline: Timeline } | { ok: false; why: UsageWhy } {
  const lengths = lengthsOf(partsOf(laptop))
  const theirs = lengthsOf(partsOf(hub))
  if (laptop.startMs !== hub.startMs || laptop.bucketMs !== hub.bucketMs) return { ok: false, why: 'update' }
  if (lengths.size > 1 || theirs.size > 1) return { ok: false, why: 'not_counted' }
  const [mine] = lengths
  const [other] = theirs
  if (mine !== undefined && other !== undefined && mine !== other) return { ok: false, why: 'update' }
  // either Mac's count that gave up: the other's figures alone would read as both Macs' sum
  if (gaveUp(laptop) || gaveUp(hub)) return { ok: false, why: 'not_counted' }
  const timeline: Timeline = { ...laptop, ...addPart(laptop, hub)! }
  for (const tool of TOOLS) {
    const added = addPart(laptop[tool], hub[tool])
    if (added) timeline[tool] = added
  }
  return { ok: true, timeline }
}

/** Per project, `in + out` over every bucket and every tool. */
export function projectTokens(timeline: Timeline): Record<string, number> {
  const tokens = new Map<string, number>()
  for (const part of partsOf(timeline)) {
    for (const [name, project] of entries(part.projects)) {
      const sum = project.in.reduce((total, value) => total + value, 0) + project.out.reduce((total, value) => total + value, 0)
      tokens.set(name, (tokens.get(name) ?? 0) + sum)
    }
  }
  return Object.fromEntries(tokens)
}
