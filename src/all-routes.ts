// #787 All view: the loopback-only routes the page reads while All is chosen. Each `/api/all/<path>` is the
// laptop's own `/api/<path>`, read through the app itself, merged with each hub's copy of the same list
// (src/all-cache.ts). `/api/all/status` says whether the All view is available and the state of each hub,
// from memory, with no hub read. Every route asks for the gate secret main hands the in-process viewer,
// in the X-Agent-Inbox-Shared header, as the shared location's routes do; a viewer without one refuses
// every request. src/viewer-server.ts registers them on the loopback app only, never on the remote
// entry's, so a paired Mac can never read them.
//
// A merged answer carries the laptop viewer's own boot header and never a header a hub sent. Its ETag,
// only where the laptop route has one, is a hash of the laptop's tag and, per hub, its tag, its state
// word and what its records are worth, so a hub going offline changes the tag even when no byte of a
// list moved. `x-agent-inbox-all` names each hub's half: `<hub8>=live`, `stale` or `missing`.
//
// A write goes to the Mac that holds its record, told by the ids in its path: no prefix is the laptop's
// own route, through the app itself; one hub's prefix is that hub's route through the channel, the prefix
// stripped, sent only while the hub is online and never sent twice. Ids of two Macs in one path, or of a
// Mac not in the status, are refused. A record in the hub's answer (a sent or withdrawn message) comes
// back prefixed. Closing or reopening a project needs each hub online and writes the hubs first, one at
// a time, stopping at the first that does not answer `{ ok: true }`; the laptop is written only after
// every hub did. Release 1 has one hub, so a refusal leaves both Macs as they were; with several, a hub
// before the refusing one keeps the write. A laptop write that fails after a hub's answers `hub_only`.
// A single-record write the hub answered waits, up to SETTLE_MS, until the cache has read again the lists it
// changes (`settles`), so the page's read right after it finds the change.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (The routes).
import { createHash, timingSafeEqual } from 'node:crypto'
import type { Context, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ActResult, AllChannel, AllMac, AllStatus } from './all-channel.js'
import { createHubCache, recordsOf } from './all-cache.js'
import type { HubCache, SettleTarget } from './all-cache.js'
import { HUB8, prefixMessage, splitId } from './all-ids.js'
import { MERGES } from './all-merge.js'
import type { AllRead, Half } from './all-merge.js'
import { addTimelines, gaveUp, hubUnusable, projectTokens, usageBody } from './all-usage.js'
import type { Timeline, UsageMac, UsageWhy } from './all-usage.js'
import { END_MARGIN_MS, END_SKEW_MS, USAGE_END_FLOOR, USAGE_FLOOR, meetsVersion } from './all-version.js'
import { etagMatches } from './http-tags.js'

const GATE_HEADER = 'x-agent-inbox-shared'
const FORBIDDEN = { ok: false, reason: 'forbidden' } as const
// the queries a route takes, in electron/all-channel.cjs ALL_ROUTES's order; any other is not passed on
const QUERIES: Partial<Record<AllRead, readonly string[]>> = {
  '/api/boards/plans': ['ids'],
  '/api/boards/archived/plans': ['ids'],
  '/api/activity/history': ['since_ms', 'project'],
  '/api/chats': ['all', 'usage'],
}
// the lists a hub answers with no ETag (chats, usage) are read by the fresh-copy rule, each waiting up to the
// channel's own deadline for the route (electron/all-channel.cjs ALL_ROUTES `deadlineMs`; a test pins them)
export const FRESH_WAIT_MS: Readonly<Record<string, number>> = { '/api/chats': 4_500, '/api/usage': 11_000 }
const FRESH_MAX_AGE_MS = 15_000
// the windows /api/usage?range= takes (src/viewer.ts USAGE_RANGES), in milliseconds; any other range is the laptop route's own 400
const RANGE_MS = new Map([['24h', 86_400_000], ['7d', 604_800_000], ['30d', 2_592_000_000]])
const USAGE_ROUTE = 'GET /api/usage'
// the laptop route's own rule for `ids` (src/viewer.ts lingeringPlanIds)
const PLAN_ID = /^[A-Za-z0-9_-]{1,64}$/
const MAX_IDS = 50
// release 1's single-record writes (electron/all-channel.cjs ALL_ROUTES), each routed by the ids in its path
const SEND_MESSAGE = '/api/sessions/:session/messages'
const WITHDRAW_MESSAGE = '/api/messages/:id/withdraw'
const WRITES = [
  ...['resolve', 'acknowledge', 'dismiss', 'annotate', 'reply', 'snooze', 'stop-waiting', 'later'].map((action) => `/api/items/:id/${action}`),
  '/api/boards/:id/archive',
  '/api/boards/:id/unarchive',
  ...['annotate', 'snooze', 'stop-waiting', 'later', 'handled'].map((action) => `/api/boards/:id/rows/:rowId/${action}`),
  SEND_MESSAGE,
  WITHDRAW_MESSAGE,
]
// the channel answered after the request may have reached the hub
const MAYBE_SENT = new Set(['not_sent', 'unreadable'])
// how long a hub write waits for the copies the page reads next to hold it
const SETTLE_MS = 2_500
const reread = (path: AllRead, id?: string): SettleTarget => ({ route: `GET ${path}`, validate: MERGES[path].validate, ...(id === undefined ? {} : { id }) })
/** The hub lists a write in WRITES changes, each read again only where the cache holds it. */
function settles(path: string, plan: string | undefined): SettleTarget[] {
  if (path.startsWith('/api/items/')) return [reread('/api/items'), reread('/api/items/history')]
  if (path.includes('/rows/')) return [reread('/api/boards/tags'), reread('/api/boards'), reread('/api/boards/plans', plan), reread('/api/boards/archived/plans', plan)]
  // an unarchived plan the active store never held, or holds from before the archive, is read too
  if (path.endsWith('/unarchive')) return [reread('/api/boards/tags'), reread('/api/boards/archived/summary'), reread('/api/boards/archived'), { ...reread('/api/boards/plans', plan), always: true }]
  if (path.startsWith('/api/boards/')) return [reread('/api/boards/tags'), reread('/api/boards/archived/summary'), reread('/api/boards/archived')]
  if (path === SEND_MESSAGE || path === WITHDRAW_MESSAGE) return [reread('/api/messages')]
  return []
}

type Local = (path: string, init?: RequestInit) => Response | Promise<Response>
type LocalHalf = { ok: true; etag: string | null; body: unknown } | { ok: false; response: Response }
type RecordsMac = AllMac & { records: 'live' | 'stale' | 'gone' }
// what a hub's usage read came to for Home's card: a body on the window asked for, or the word for why it is not added
type RangeRead = { mac: RecordsMac; why: null | UsageMac['why']; timeline: Timeline | null; end: number | null }
type HubHalf = { mac: AllMac; state: 'live' | 'stale' | 'missing'; body: unknown; tag: string | null }

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22)
const search = (query: Record<string, string>, names: readonly string[]): string => {
  const parts = names.filter((name) => query[name] !== undefined).map((name) => `${name}=${encodeURIComponent(query[name]!).replace(/%2C/g, ',')}`)
  return parts.length === 0 ? '' : `?${parts.join('&')}`
}

export function allRoutes(app: Hono, deps: { channel: AllChannel | null; gate: string | null; local: Local; now?: () => number; settleMs?: number }): void {
  const now = deps.now ?? Date.now
  const expected = deps.gate === null ? null : Buffer.from(deps.gate)
  const allowed = (given: string | undefined): boolean => {
    if (expected === null || given === undefined) return false
    const bytes = Buffer.from(given)
    return bytes.length === expected.length && timingSafeEqual(bytes, expected)
  }
  const cache = deps.channel === null ? null : createHubCache({ channel: deps.channel, now })
  // the laptop's last body of each route, to answer its own 304s: one per route, so the history window's
  // hourly move replaces it rather than adding one
  const bodies = new Map<string, { url: string; etag: string; body: unknown }>()

  function status(): Omit<AllStatus, 'macs'> & { macs: RecordsMac[] } {
    if (deps.channel === null) return { available: false, reason: 'not_in_process', macs: [] }
    let current: AllStatus
    try {
      current = deps.channel.status()
    } catch {
      return { available: false, reason: 'not_ready', macs: [] }
    }
    const at = now()
    // a hub whose id is not 8 hex cannot be told apart by its ids, so it is not in the All view
    const macs = current.macs.filter((mac) => HUB8.test(mac.id)).map((mac) => ({ ...mac, records: recordsOf(mac, at) }))
    return { available: current.available, reason: current.reason, macs }
  }

  async function localHalf(url: string): Promise<LocalHalf> {
    const route = url.split('?')[0]!
    const held = bodies.get(route)?.url === url ? bodies.get(route) : undefined
    const response = await deps.local(url, held ? { headers: { 'If-None-Match': held.etag } } : undefined)
    if (response.status === 304 && held) return { ok: true, etag: held.etag, body: held.body }
    if (response.status !== 200) {
      // a refused query answers as the laptop route would
      const headers = { 'Content-Type': response.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' }
      return { ok: false, response: new Response(response.status === 304 ? null : await response.text(), { status: response.status, headers }) }
    }
    const body: unknown = await response.json()
    const etag = response.headers.get('etag')
    if (etag === null) bodies.delete(route)
    else bodies.set(route, { url, etag, body })
    return { ok: true, etag, body }
  }

  function answer(c: Context, path: AllRead, query: string, local: { etag: string | null; body: unknown }, hubs: HubHalf[], order?: string[]): Response {
    if (hubs.length > 0) c.header('x-agent-inbox-all', hubs.map((half) => `${half.mac.id}=${half.state}`).join(','))
    if (local.etag !== null) {
      const at = now()
      const etag = `"all1-${hash([path, query, local.etag, ...hubs.map((half) => [
        half.mac.id, half.state === 'missing' ? 'none' : half.tag ?? hash(half.body), half.mac.state, recordsOf(half.mac, at),
      ])])}"`
      c.header('ETag', etag)
      if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
    }
    const halves: Half<unknown>[] = [{ mac: 'this', body: local.body }, ...hubs.filter((half) => half.state !== 'missing').map((half) => ({ mac: half.mac.id, body: half.body }))]
    let merged: unknown = MERGES[path].merge(halves)
    if (order) {
      const place = new Map(order.map((id, index) => [id, index]))
      const idOf = (entry: unknown): string => {
        const record = entry as { id?: unknown; plan?: { id?: unknown } }
        return String(path === '/api/boards/plans' ? record.plan?.id : record.id)
      }
      const list = path === '/api/boards/plans' ? (merged as { plans: unknown[] }).plans : merged as unknown[]
      const sorted = [...list].sort((a, b) => (place.get(idOf(a)) ?? 0) - (place.get(idOf(b)) ?? 0))
      merged = path === '/api/boards/plans' ? { plans: sorted } : sorted
    }
    return c.body(JSON.stringify(merged), 200, { 'Content-Type': 'application/json' })
  }

  // what a hub is asked: a studio known to be below the floor of a query is not asked it, so its list is still read
  // (the channel refuses the whole read for one query below its floor)
  function queryFor(path: AllRead, mac: AllMac, query: Record<string, string>): Record<string, string> {
    if (path === '/api/chats' && !meetsVersion(mac.version, USAGE_FLOOR)) {
      const { usage: _usage, ...rest } = query
      return rest
    }
    return query
  }

  async function hubHalf(held: HubCache, path: AllRead, route: string, mac: AllMac, query: Record<string, string>, names: readonly string[]): Promise<HubHalf> {
    const asked = queryFor(path, mac, query)
    const wait = FRESH_WAIT_MS[path]
    if (wait === undefined) return { mac, ...(await held.half(mac.id, route, asked, MERGES[path].validate)) }
    // one copy per query, but for `end_ms`: each copy keeps the end it was read with
    const slot = search(asked, names.filter((name) => name !== 'end_ms')).slice(1)
    const copy = await held.fresh(mac.id, route, asked, MERGES[path].validate, { slot, maxAgeMs: FRESH_MAX_AGE_MS, waitMs: wait })
    return { mac, state: copy.state, body: copy.body, tag: null }
  }

  async function read(c: Context, path: AllRead): Promise<Response> {
    const names = QUERIES[path] ?? []
    const query: Record<string, string> = {}
    for (const name of names) {
      const value = c.req.query(name)
      if (value !== undefined) query[name] = value
    }
    const qs = search(query, names)
    const route = `GET ${path}`
    const macs = status().macs
    if (names.includes('ids')) return plans(c, path, route, query, qs, macs)
    // the hubs are asked while the laptop answers, so a slow laptop does not add its time to a hub's wait
    const asking = cache === null ? null : Promise.all(macs.map((mac) => hubHalf(cache, path, route, mac, query, names)))
    asking?.catch(() => undefined)
    const local = await localHalf(`${path}${qs}`)
    if (!local.ok) return local.response
    return answer(c, path, qs, local, asking === null ? [] : await asking)
  }

  // the body's `timeline`, as the merge may read it: the laptop's own route always answers one with a range
  const timelineOf = (body: unknown): Timeline | null => (isRecord(body) && isRecord(body['timeline']) ? body['timeline'] as unknown as Timeline : null)
  const rangeUrl = (range: string, end: number): string => `/api/usage?range=${range}&end_ms=${end}`

  // one hub's part of Home's card: why it is not asked or added, or its timeline and the end it was read with
  async function hubRange(mac: RecordsMac, range: string, rangeMs: number, end: number): Promise<RangeRead> {
    const said = (why: UsageMac['why']): RangeRead => ({ mac, why, timeline: null, end: null })
    if (mac.records !== 'live') return said('away')
    if (!meetsVersion(mac.version, USAGE_END_FLOOR)) return said('update')
    // the hub refuses an end more than 5 minutes from its own clock, so the viewer stops short of it
    if (mac.clock_offset_ms !== null && Math.abs(mac.clock_offset_ms) > END_SKEW_MS - END_MARGIN_MS) return said('not_counted')
    const copy = await cache!.fresh(mac.id, USAGE_ROUTE, { range, end_ms: String(end) }, usageBody, { slot: `range=${range}`, maxAgeMs: FRESH_MAX_AGE_MS, waitMs: FRESH_WAIT_MS['/api/usage']! })
    const copyEnd = Number(copy.query?.['end_ms'])
    if (copy.state === 'missing' || !Number.isSafeInteger(copyEnd)) return said('not_counted')
    const timeline = timelineOf(copy.body)
    // a hub that ignored `range` or `end_ms` answers on a window of its own: it is below the floor in all but name
    if (timeline === null || timeline.startMs !== copyEnd - rangeMs) return said('update')
    // a copy that cannot be added to anything never costs the laptop a count on its end
    if (hubUnusable(timeline)) return said('not_counted')
    return { mac, why: null, timeline, end: copyEnd }
  }

  const refuse = (read: RangeRead, why: UsageWhy): void => {
    read.why = why
    read.timeline = null
    read.end = null
  }

  // Home's card: the laptop's timeline with each hub's added on one window, and a word for each Mac
  async function usageRange(c: Context, range: string, rangeMs: number): Promise<Response> {
    const end = Math.ceil(now() / 1000) * 1000
    // the laptop is counted on `end` while the hubs are read, so neither waits on the other
    const counting = localHalf(rangeUrl(range, end))
    counting.catch(() => undefined)
    const reads = cache === null ? [] : await Promise.all(status().macs.map((mac) => hubRange(mac, range, rangeMs, end)))
    const atEnd = await counting
    if (!atEnd.ok) return atEnd.response
    const own = timelineOf(atEnd.body)
    if (own === null) return c.json(atEnd.body)
    const usable = reads.filter((read) => read.timeline !== null)
    // This Mac's own count gave up: no sum could be told from studio's alone
    if (gaveUp(own)) for (const read of usable.splice(0)) refuse(read, 'not_counted')
    // a hub's copy may be an older one: the laptop is counted again on its end, and only then
    const copyEnd = usable[0]?.end ?? end
    let base = own
    let body = atEnd.body
    if (copyEnd !== end) {
      const atCopy = await localHalf(rangeUrl(range, copyEnd))
      const mine = atCopy.ok ? timelineOf(atCopy.body) : null
      if (atCopy.ok && mine !== null) {
        base = mine
        body = atCopy.body
      } else for (const read of usable.splice(0)) refuse(read, 'not_counted')
    }
    let laptop: Timeline = base
    let added = 0
    for (const read of usable) {
      // two hubs' copies on different ends cannot both be added to the one laptop half
      const sum: ReturnType<typeof addTimelines> = read.end === copyEnd ? addTimelines(laptop, read.timeline!) : { ok: false, why: 'not_counted' }
      if (sum.ok) {
        laptop = sum.timeline
        added += 1
      } else refuse(read, sum.why)
    }
    if (added === 0) {
      // nothing was added: the answer is this window's own count, which is already read
      base = own
      body = atEnd.body
      laptop = own
    }
    const usageMacs: UsageMac[] = [
      { mac: 'this', added: true, why: null, tokens: projectTokens(base) },
      ...reads.map((read): UsageMac => ({ mac: read.mac.id, added: read.timeline !== null, why: read.why, tokens: read.timeline === null ? null : projectTokens(read.timeline) })),
    ]
    return c.json({ ...(body as Record<string, unknown>), timeline: laptop, usage_macs: usageMacs })
  }

  // the panel: the laptop's body beside each hub's own, untouched
  async function usagePanel(c: Context): Promise<Response> {
    const macs = status().macs.filter((mac) => mac.records !== 'gone')
    const asking = cache === null ? [] : macs.map(async (mac) => {
      if (!meetsVersion(mac.version, USAGE_FLOOR)) return { mac: mac.id, state: mac.records as 'live' | 'stale', why: 'update' as UsageWhy | null, body: null as unknown }
      const copy = await cache.fresh(mac.id, USAGE_ROUTE, {}, usageBody, { slot: '', maxAgeMs: FRESH_MAX_AGE_MS, waitMs: FRESH_WAIT_MS['/api/usage']! })
      if (copy.state === 'missing') return { mac: mac.id, state: mac.records as 'live' | 'stale', why: 'not_counted' as UsageWhy | null, body: null as unknown }
      return { mac: mac.id, state: copy.state, why: null as UsageWhy | null, body: copy.body }
    })
    const hubs = Promise.all(asking)
    hubs.catch(() => undefined)
    const local = await localHalf('/api/usage')
    if (!local.ok) return local.response
    return c.json({ ...(local.body as Record<string, unknown>), hubs: await hubs })
  }

  // GET /api/all/usage: only `range` is taken from the page; a `end_ms` or any other query is dropped
  async function usage(c: Context): Promise<Response> {
    const range = c.req.query('range')
    if (range === undefined) return usagePanel(c)
    const rangeMs = RANGE_MS.get(range)
    if (rangeMs === undefined) {
      // a bad range answers as the laptop route does
      const refused = await localHalf(`/api/usage?range=${encodeURIComponent(range)}`)
      return refused.ok ? c.json(refused.body) : refused.response
    }
    return usageRange(c, range, rangeMs)
  }

  async function plans(c: Context, path: AllRead, route: string, query: Record<string, string>, qs: string, macs: AllMac[]): Promise<Response> {
    const ids = query['ids']?.split(',') ?? []
    if (ids.length === 0 || ids.length > MAX_IDS || !ids.every((id) => PLAN_ID.test(id))) {
      const refused = await localHalf(`${path}${qs}`)
      return refused.ok ? c.json({ ok: false, error: 'ids' }, 400) : refused.response
    }
    const mine: string[] = []
    const theirs = new Map<string, string[]>()
    for (const id of ids) {
      const split = splitId(id)
      if (split.mac === null) mine.push(id)
      else theirs.set(split.mac, [...(theirs.get(split.mac) ?? []), split.id])
    }
    const active = path === '/api/boards/plans'
    let local: { etag: string | null; body: unknown } = { etag: active ? null : 'none', body: active ? { plans: [] } : [] }
    if (mine.length > 0) {
      const read = await localHalf(`${path}?ids=${mine.join(',')}`)
      if (!read.ok) return read.response
      local = { etag: active ? null : read.etag, body: read.body }
    }
    const hubs = await Promise.all(macs.map(async (mac): Promise<HubHalf> => {
      const asked = theirs.get(mac.id) ?? []
      const records = recordsOf(mac, now())
      // none of this Mac's plans were asked: an empty half, its state only for the header and the ETag
      if (cache === null || asked.length === 0) return { mac, state: records === 'gone' || cache === null ? 'missing' : records, body: active ? { plans: [] } : [], tag: 'none' }
      const held = await cache.plans(mac.id, route, asked, MERGES[path].validate)
      return {
        mac, state: held.state, tag: hash(held.plans.map((entry) => [(entry.plan as { id?: unknown }).id, entry.tag])),
        body: active ? { plans: held.plans } : held.plans.map((entry) => entry.plan),
      }
    }))
    return answer(c, path, qs, local, hubs, ids)
  }

  /** A refusal when a write may not go to `hub8` now, before anything is sent. */
  function unwritable(c: Context, hub8: string): Response | null {
    const current = status()
    const mac = current.macs.find((entry) => entry.id === hub8)
    if (!mac) return current.available || current.reason === 'no_hub' ? c.json({ ok: false, reason: 'not_found' }, 400) : c.json({ ok: false, reason: current.reason ?? 'not_ready' }, 503)
    if (!current.available) return c.json({ ok: false, reason: current.reason ?? 'not_ready' }, 503)
    if (mac.state !== 'online') return c.json({ ok: false, reason: mac.state }, 503)
    return null
  }

  async function sendToHub(hub8: string, route: string, params: Record<string, string>, body: string): Promise<ActResult> {
    let result: ActResult
    try {
      result = await deps.channel!.act({ route, params, body })
    } catch {
      result = { ok: false, reason: 'not_sent' }
    }
    if (result.ok || MAYBE_SENT.has(result.reason)) cache?.dirty(hub8)
    return result
  }

  function hubAnswer(c: Context, hub8: string, result: ActResult): Response {
    if (!result.ok) return c.json({ ok: false, reason: result.reason }, MAYBE_SENT.has(result.reason) ? 502 : 503)
    if (!Number.isInteger(result.status) || result.status < 200 || result.status > 599 || result.status === 204 || result.status === 205 || result.status === 304) {
      return c.json({ ok: false, reason: 'unreadable' }, 502)
    }
    let body = result.body
    if (isRecord(body) && isRecord(body['message'])) body = { ...body, message: prefixMessage(hub8, body['message']) }
    return c.json(body, result.status as ContentfulStatusCode)
  }

  // the laptop's own route, as the page would have called it
  const localWrite = (c: Context, path: string, body: string): Response | Promise<Response> =>
    deps.local(path, { method: 'POST', headers: c.req.raw.headers, body })

  async function write(c: Context, path: string): Promise<Response> {
    const params = c.req.param() as Record<string, string>
    const splits = Object.entries(params).map(([name, value]) => [name, splitId(value)] as const)
    const owners = new Set(splits.map(([, split]) => split.mac))
    if (owners.size !== 1) return c.json({ ok: false, reason: 'mixed_macs' }, 400)
    const hub8 = [...owners][0]!
    const body = await c.req.text()
    if (hub8 === null) return localWrite(c, `/api/${new URL(c.req.url).pathname.slice('/api/all/'.length)}`, body)
    const refused = unwritable(c, hub8)
    if (refused) return refused
    const stripped = Object.fromEntries(splits.map(([name, split]) => [name, split.id]))
    const result = await sendToHub(hub8, `POST ${path}`, stripped, body)
    // a refusal too: the page reads again after it, and must see studio's row as it is now
    if (result.ok) await cache?.settle(hub8, settles(path, stripped['id']), deps.settleMs ?? SETTLE_MS)
    return hubAnswer(c, hub8, result)
  }

  async function project(c: Context, path: string): Promise<Response> {
    const body = await c.req.text()
    const current = status()
    if (deps.channel !== null && current.reason !== 'no_hub') {
      if (!current.available) return c.json({ ok: false, reason: current.reason ?? 'not_ready' }, 503)
      const offline = current.macs.find((mac) => mac.state !== 'online')
      if (offline) return c.json({ ok: false, reason: offline.state }, 503)
      for (const mac of current.macs) {
        const result = await sendToHub(mac.id, `POST ${path}`, {}, body)
        if (!result.ok || !isRecord(result.body) || result.body['ok'] !== true) return hubAnswer(c, mac.id, result)
      }
      if (current.macs.length > 0) {
        const hubOnly = () => c.json({ ok: false, reason: 'hub_only' }, 502)
        try {
          const local = await localWrite(c, path, body)
          return local.status >= 200 && local.status < 300 ? local : hubOnly()
        } catch {
          return hubOnly()
        }
      }
    }
    return localWrite(c, path, body)
  }

  app.get('/api/all/status', (c) => {
    c.header('Cache-Control', 'no-store')
    if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
    return c.json(status())
  })
  for (const path of Object.keys(MERGES) as AllRead[]) {
    app.get(`/api/all/${path.slice('/api/'.length)}`, (c) => {
      c.header('Cache-Control', 'no-store')
      if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
      return read(c, path)
    })
  }
  app.get('/api/all/usage', (c) => {
    c.header('Cache-Control', 'no-store')
    if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
    return usage(c)
  })
  for (const path of WRITES) {
    app.post(`/api/all/${path.slice('/api/'.length)}`, (c) => {
      c.header('Cache-Control', 'no-store')
      if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
      return write(c, path)
    })
  }
  for (const path of ['/api/projects/close', '/api/projects/reopen']) {
    app.post(`/api/all/${path.slice('/api/'.length)}`, (c) => {
      c.header('Cache-Control', 'no-store')
      if (!allowed(c.req.header(GATE_HEADER))) return c.json(FORBIDDEN, 403)
      return project(c, path)
    })
  }
}
