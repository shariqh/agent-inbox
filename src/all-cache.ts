// #787 All view: the viewer's copy of each hub list. A merged read never waits for the hub once it holds
// a body: it answers at once with what it holds and starts a background refresh of that hub route if none
// is running, and the next page tick gets the refreshed body. The one wait is the first read of a list
// after All is chosen or after the hub restarted, up to the channel's 4.5 s. A refresh sends the held
// ETag, so an unchanged list costs the hub a 304.
//
// What the hub's records are worth follows its state (recordsOf): live while online; greyed ("stale")
// while the pairing is checked again, and for 10 minutes after it goes offline; then gone, and its
// copies are dropped. A hub whose boot changed (it restarted) has every copy dropped.
//
// Plans are held by plan, not by query: the page's plans reader (public/plans-reader.js) asks a new set
// of ids whenever a tag moves, so a copy per query would make most of its reads wait. Active plans are
// read again only when the hub's tags list says they moved; archived ones are read again in the
// background on every ask.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (The page's one-server rules, Timing).
import { createHash } from 'node:crypto'
import type { AllChannel, AllMac, ReadResult } from './all-channel.js'

const STALE_MS = 600_000
const ACTIVE_PLANS = 'GET /api/boards/plans'
const TAGS = 'GET /api/boards/tags'
// ids per plans read, as the page's reader asks them
const CHUNK = 10
// the channel's deadline: the first plans read of a boot waits no longer
const FIRST_WAIT_MS = 4_500
// an ETag the channel takes back (electron/all-channel.cjs VALIDATOR)
const VALIDATOR = /^[\x20-\x7e]{1,512}$/

/** What a Mac's records are worth now: `live`, `stale` (greyed, still counted) or `gone`. */
export function recordsOf(mac: AllMac, nowMs: number, staleMs = STALE_MS): 'live' | 'stale' | 'gone' {
  if (mac.state === 'online') return 'live'
  if (mac.state === 'checking') return 'stale'
  if (mac.state !== 'offline' || mac.since === null) return 'gone'
  const since = Date.parse(mac.since)
  return Number.isFinite(since) && nowMs < since + staleMs ? 'stale' : 'gone'
}

type Validate = (body: unknown) => boolean
type HalfState = 'live' | 'stale' | 'missing'
type Held = { tag: string; plan: unknown }
interface Entry { mac: string; body: unknown; tag: string | null; due: boolean }
interface MacMemo {
  boot: string | null
  // moves at every drop, so a read sent before it is not kept
  generation: number
  plans: Map<string, Map<string, Held>>
  answered: Set<string>
  runs: Map<string, Promise<void>>
}

export interface HubCache {
  half(mac: string, route: string, query: Record<string, string>, validate: Validate): Promise<{ state: HalfState; body: unknown; tag: string | null }>
  plans(mac: string, route: string, ids: string[], validate: Validate): Promise<{ state: HalfState; plans: Held[] }>
  dirty(mac: string): void
}

const MISSING = Object.freeze({ state: 'missing' as const, body: null, tag: null })
const planOf = (plan: unknown): string | null => {
  const id = (plan as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : null
}
const bytesTag = (plan: unknown): string => createHash('sha256').update(JSON.stringify(plan)).digest('base64url').slice(0, 22)

export function createHubCache(opts: { channel: AllChannel; now?: () => number; staleMs?: number; maxEntries?: number; maxPlans?: number }): HubCache {
  const now = opts.now ?? Date.now
  const staleMs = opts.staleMs ?? STALE_MS
  const maxEntries = opts.maxEntries ?? 64
  const maxPlans = opts.maxPlans ?? 500
  // least recently used first
  const entries = new Map<string, Entry>()
  const running = new Map<string, Promise<void>>()
  const macs = new Map<string, MacMemo>()

  const keyOf = (mac: string, route: string, query: Record<string, string>): string =>
    JSON.stringify([mac, route, Object.entries(query).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))])
  const memoOf = (mac: string): MacMemo => {
    let memo = macs.get(mac)
    if (!memo) {
      memo = { boot: null, generation: 0, plans: new Map(), answered: new Set(), runs: new Map() }
      macs.set(mac, memo)
    }
    return memo
  }
  const storeOf = (memo: MacMemo, route: string): Map<string, Held> => {
    let store = memo.plans.get(route)
    if (!store) {
      store = new Map()
      memo.plans.set(route, store)
    }
    return store
  }
  const statusOf = (mac: string): AllMac | null => {
    try {
      return opts.channel.status().macs.find((entry) => entry.id === mac) ?? null
    } catch {
      return null
    }
  }
  const recordsNow = (mac: string): { status: AllMac | null; records: 'live' | 'stale' | 'gone' } => {
    const status = statusOf(mac)
    return { status, records: status === null ? 'gone' : recordsOf(status, now(), staleMs) }
  }
  // a refresh runs while the Mac is online, and while it is checking: the first good read ends checking
  const refreshes = (status: AllMac | null): boolean => status?.state === 'online' || status?.state === 'checking'

  function put<T>(map: Map<string, T>, key: string, value: T, max: number): void {
    map.delete(key)
    map.set(key, value)
    while (map.size > max) map.delete(map.keys().next().value as string)
  }

  function drop(mac: string): void {
    for (const [key, entry] of entries) if (entry.mac === mac) entries.delete(key)
    const memo = memoOf(mac)
    memo.generation += 1
    memo.plans.clear()
    memo.answered.clear()
  }

  /** Whether a read sent at `generation` may be kept. A new boot drops the Mac's copies first, all but `keep`. */
  function admit(mac: string, generation: number, boot: string | null, keep?: string): boolean {
    const memo = memoOf(mac)
    if (memo.generation !== generation) return false
    if (boot !== null && memo.boot !== null && boot !== memo.boot) {
      const kept = keep === undefined ? undefined : entries.get(keep)
      drop(mac)
      if (keep !== undefined && kept) entries.set(keep, kept)
    }
    if (boot !== null) memo.boot = boot
    return true
  }

  async function readOnce(request: Parameters<AllChannel['read']>[0]): Promise<ReadResult> {
    try {
      return await opts.channel.read(request)
    } catch {
      return { ok: false, reason: 'unreadable' }
    }
  }

  function refresh(key: string, mac: string, route: string, query: Record<string, string>, validate: Validate): Promise<void> {
    const current = running.get(key)
    if (current) return current
    const job = (async () => {
      for (;;) {
        const generation = memoOf(mac).generation
        const held = entries.get(key)
        if (held) held.due = false
        const result = await readOnce({ route, query, ifNoneMatch: held?.tag ?? null })
        if (result.ok && admit(mac, generation, result.boot, result.status === 304 ? key : undefined)) {
          const due = entries.get(key)?.due === true
          if (result.status === 200) {
            if (validate(result.body)) {
              const tag = typeof result.etag === 'string' && VALIDATOR.test(result.etag) ? result.etag : null
              put(entries, key, { mac, body: result.body, tag, due }, maxEntries)
            } else {
              entries.delete(key)
            }
          }
        }
        // written to while this read ran: read once more, so the answer holds the write
        if (entries.get(key)?.due !== true) break
      }
    })().finally(() => running.delete(key))
    running.set(key, job)
    return job
  }

  async function half(mac: string, route: string, query: Record<string, string>, validate: Validate) {
    const { status, records } = recordsNow(mac)
    if (records === 'gone') {
      drop(mac)
      return MISSING
    }
    const key = keyOf(mac, route, query)
    const held = entries.get(key)
    if (held) {
      put(entries, key, held, maxEntries)
      if (refreshes(status)) void refresh(key, mac, route, query, validate)
      return { state: records === 'live' ? 'live' as const : 'stale' as const, body: held.body, tag: held.tag }
    }
    if (!refreshes(status)) return MISSING
    await refresh(key, mac, route, query, validate)
    const read = entries.get(key)
    const after = recordsNow(mac).records
    if (!read || after === 'gone') return MISSING
    return { state: after === 'live' ? 'live' as const : 'stale' as const, body: read.body, tag: read.tag }
  }

  // the hub's own tag of each active plan, from the tags list this cache holds
  function latestTags(mac: string): Map<string, string> {
    const body = entries.get(keyOf(mac, TAGS, {}))?.body as { plans?: Array<{ id: string; tag: string }> } | undefined
    return new Map((body?.plans ?? []).map((entry) => [entry.id, entry.tag]))
  }

  function readPlans(mac: string, memo: MacMemo, route: string, wanted: string[], validate: Validate): Promise<void> {
    const job = (async () => {
      let generation = memo.generation
      for (let start = 0; start < wanted.length; start += CHUNK) {
        const chunk = wanted.slice(start, start + CHUNK)
        const result = await readOnce({ route, query: { ids: chunk.join(',') } })
        if (!result.ok || result.status !== 200 || !admit(mac, generation, result.boot)) return
        generation = memo.generation
        if (!validate(result.body)) return
        const read: Held[] = route === ACTIVE_PLANS
          ? (result.body as { plans: Held[] }).plans
          : (result.body as unknown[]).map((plan) => ({ tag: bytesTag(plan), plan }))
        const store = storeOf(memo, route)
        const returned = new Set<string>()
        for (const entry of read) {
          const id = planOf(entry.plan)
          if (id === null) continue
          put(store, id, { tag: entry.tag, plan: entry.plan }, maxPlans)
          returned.add(id)
        }
        // archived (or unarchived) between the lists: no longer the hub's in this list
        for (const id of chunk) if (!returned.has(id)) store.delete(id)
        memo.answered.add(route)
      }
    })().finally(() => memo.runs.delete(route))
    memo.runs.set(route, job)
    return job
  }

  async function plans(mac: string, route: string, ids: string[], validate: Validate) {
    const { status, records } = recordsNow(mac)
    if (records === 'gone') {
      drop(mac)
      return { state: 'missing' as const, plans: [] }
    }
    const memo = memoOf(mac)
    if (refreshes(status) && !memo.runs.has(route)) {
      const store = storeOf(memo, route)
      const latest = route === ACTIVE_PLANS ? latestTags(mac) : null
      const wanted = latest === null ? ids : ids.filter((id) => {
        const held = store.get(id)
        return !held || (latest.has(id) && latest.get(id) !== held.tag)
      })
      if (wanted.length > 0) void readPlans(mac, memo, route, wanted, validate)
    }
    const run = memo.runs.get(route)
    if (run && !memo.answered.has(route)) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([run, new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FIRST_WAIT_MS)
        timer.unref?.()
      })])
      clearTimeout(timer)
    }
    const after = recordsNow(mac).records
    if (after === 'gone' || !memo.answered.has(route)) return { state: 'missing' as const, plans: [] }
    const store = storeOf(memo, route)
    const found: Held[] = []
    for (const id of ids) {
      const held = store.get(id)
      if (held) {
        put(store, id, held, maxPlans)
        found.push(held)
      }
    }
    return { state: after === 'live' ? 'live' as const : 'stale' as const, plans: found }
  }

  function dirty(mac: string): void {
    for (const entry of entries.values()) if (entry.mac === mac) entry.due = true
  }

  return { half, plans, dirty }
}
