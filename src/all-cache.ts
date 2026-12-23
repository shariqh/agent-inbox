// #787 All view: the viewer's copy of each hub list. A merged read never waits for the hub once it holds
// a body: it answers at once with what it holds and queues a background refresh of that hub route, and
// the next page tick gets the refreshed body. The one wait is the first ask of a list in a generation
// (after All is chosen, or after the hub restarted); a later ask that finds no copy answers `missing` at
// once and reads in the background. A refresh sends the held ETag, so an unchanged list costs a 304.
//
// Every hub read goes through one queue per hub that sends at most 5 at once, leaving the channel's sixth
// read slot free. A read the channel refuses as `busy` goes back in the queue. A read sent before the
// hub's copies were dropped is sent once more, so a list asked across a restart still gets its body.
//
// What the hub's records are worth follows its state (recordsOf): live while online; greyed ("stale")
// while the pairing is checked again, and for 10 minutes after it goes offline; then gone, and its
// copies are dropped. A hub whose boot changed (it restarted) has every copy dropped.
//
// Chats and usage answer with no ETag, so a refresh can never be a 304 and the rule above would show a
// Refresh the list from the read before. `fresh` keeps one copy per (Mac, route, slot) beside those entries,
// with the time it was read and the query it was read with: a copy under maxAgeMs answers at once; an older
// one is read again, and the merged answer waits for that read up to the route's own deadline, then falls
// back to the old copy or answers `missing`. A new boot or gone records drop it like every other copy.
//
// Plans are held by plan, not by query: the page's plans reader (public/plans-reader.js) asks a new set
// of ids whenever a tag moves. Active plans are read again only when the hub's tags list says they moved;
// archived ones are read again on every ask, with the chunk's ETag.
//
// After a write the hub answered, `settle` reads again the copies that write changed, only those the cache
// already holds, and waits for them up to a bound; reads themselves never wait.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (The page's one-server rules, Timing).
import { createHash } from 'node:crypto'
import type { AllChannel, AllMac, ReadResult } from './all-channel.js'

const STALE_MS = 600_000
const ACTIVE_PLANS = 'GET /api/boards/plans'
const TAGS = 'GET /api/boards/tags'
// ids per plans read, as the page's reader asks them
const CHUNK = 10
// the channel takes 6 reads at once; one stays free
const READS_AT_ONCE = 5
const BUSY_RETRY_MS = 250
// the channel's deadline: a first ask waits no longer, behind other reads or not, and its reads go on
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
type Request = Parameters<AllChannel['read']>[0]
/** A list to read again after a write; with `id`, that one plan in the plans store of `route`, and with `always` even when the store does not hold it. */
export type SettleTarget = { route: string; validate: Validate; id?: string; always?: boolean }
interface Entry { mac: string; query: string; body: unknown; tag: string | null }
interface Job { key: string; request: () => Request; settle: (result: ReadResult | null) => void; done: Promise<void>; finish: () => void; resent: boolean }
interface MacMemo {
  boot: string | null
  // moves at every drop, so a read sent before it is sent again
  generation: number
  queue: Job[]
  jobs: Map<string, Job>
  sending: number
  // the query each list was first asked with in this generation: only that ask waits
  tried: Map<string, string>
  due: Set<string>
  plans: Map<string, Map<string, Held>>
  answered: Set<string>
  reading: Set<string>
  chunkTags: Map<string, string>
}

interface FreshAnswer {
  state: HalfState
  body: unknown
  readAt: number | null
  /** the query the copy was read with, so a reused usage copy keeps its own `end_ms` */
  query: Record<string, string> | null
}

export interface HubCache {
  fresh(mac: string, route: string, query: Record<string, string>, validate: Validate, opts: { slot: string; maxAgeMs: number; waitMs: number }): Promise<FreshAnswer>
  half(mac: string, route: string, query: Record<string, string>, validate: Validate): Promise<{ state: HalfState; body: unknown; tag: string | null }>
  plans(mac: string, route: string, ids: string[], validate: Validate): Promise<{ state: HalfState; plans: Held[] }>
  dirty(mac: string): void
  settle(mac: string, targets: SettleTarget[], waitMs: number): Promise<void>
}

const MISSING = Object.freeze({ state: 'missing' as const, body: null, tag: null })
const MISSING_FRESH: FreshAnswer = Object.freeze({ state: 'missing' as const, body: null, readAt: null, query: null })
interface FreshEntry { mac: string; body: unknown; readAt: number; query: Record<string, string> }
const planOf = (plan: unknown): string | null => {
  const id = (plan as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : null
}
const validTag = (etag: string | null): string | null => (etag !== null && VALIDATOR.test(etag) ? etag : null)

export function createHubCache(opts: { channel: AllChannel; now?: () => number; staleMs?: number; maxEntries?: number; maxPlans?: number }): HubCache {
  const now = opts.now ?? Date.now
  const staleMs = opts.staleMs ?? STALE_MS
  const maxEntries = opts.maxEntries ?? 64
  const maxPlans = opts.maxPlans ?? 500
  // one slot per (Mac, route), least recently used first: a new query (the history window moves each hour) takes the slot
  const entries = new Map<string, Entry>()
  const macs = new Map<string, MacMemo>()
  // lists with no ETag, one per (Mac, route, slot), least recently used first
  const freshCopies = new Map<string, FreshEntry>()

  const keyOf = (mac: string, route: string): string => JSON.stringify([mac, route])
  const queryOf = (query: Record<string, string>): string => JSON.stringify(Object.entries(query).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  const memoOf = (mac: string): MacMemo => {
    let memo = macs.get(mac)
    if (!memo) {
      memo = { boot: null, generation: 0, queue: [], jobs: new Map(), sending: 0, tried: new Map(), due: new Set(), plans: new Map(), answered: new Set(), reading: new Set(), chunkTags: new Map() }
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
  const recordsNow = (mac: string): { status: AllMac | null; records: 'live' | 'stale' | 'gone' } => {
    let status: AllMac | null = null
    try {
      status = opts.channel.status().macs.find((entry) => entry.id === mac) ?? null
    } catch {
      status = null
    }
    return { status, records: status === null ? 'gone' : recordsOf(status, now(), staleMs) }
  }
  // a refresh runs while the Mac is online, and while it is checking: the first good read ends checking
  const refreshes = (status: AllMac | null): boolean => status?.state === 'online' || status?.state === 'checking'
  const held = (key: string, query: string): Entry | undefined => {
    const entry = entries.get(key)
    return entry?.query === query ? entry : undefined
  }

  function put<T>(map: Map<string, T>, key: string, value: T, max: number): void {
    map.delete(key)
    map.set(key, value)
    while (map.size > max) map.delete(map.keys().next().value as string)
  }

  function drop(mac: string): void {
    for (const [key, entry] of entries) if (entry.mac === mac) entries.delete(key)
    for (const [key, entry] of freshCopies) if (entry.mac === mac) freshCopies.delete(key)
    const memo = memoOf(mac)
    memo.generation += 1
    for (const field of [memo.tried, memo.plans, memo.chunkTags]) field.clear()
    memo.answered.clear()
  }

  /** Whether a read may be kept; a new boot drops the Mac's copies first, all but `keep`. */
  function admit(mac: string, boot: string | null, keep?: string): void {
    const memo = memoOf(mac)
    if (boot !== null && memo.boot !== null && boot !== memo.boot) {
      const kept = keep === undefined ? undefined : entries.get(keep)
      drop(mac)
      if (keep !== undefined && kept) entries.set(keep, kept)
    }
    if (boot !== null) memo.boot = boot
  }

  async function capped(pending: Promise<unknown>, waitMs = FIRST_WAIT_MS): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([pending, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs)
      timer.unref()
    })])
    clearTimeout(timer)
  }

  async function readOnce(request: Request): Promise<ReadResult> {
    try {
      return await opts.channel.read(request)
    } catch {
      return { ok: false, reason: 'unreadable' }
    }
  }

  function schedule(mac: string, key: string, request: () => Request, settle: (result: ReadResult | null) => void): Promise<void> {
    const memo = memoOf(mac)
    const known = memo.jobs.get(key)
    if (known) return known.done
    let finish = () => {}
    const done = new Promise<void>((resolve) => { finish = resolve })
    const job: Job = { key, request, settle, done, finish, resent: false }
    memo.jobs.set(key, job)
    memo.queue.push(job)
    pump(mac, memo)
    return done
  }

  function pump(mac: string, memo: MacMemo): void {
    while (memo.sending < READS_AT_ONCE && memo.queue.length > 0) {
      const job = memo.queue.shift()!
      const generation = memo.generation
      memo.sending += 1
      void readOnce(job.request()).then((result) => {
        memo.sending -= 1
        if (!result.ok && result.reason === 'busy') {
          // the next read to end sends it again, or a timer when none is out
          memo.queue.push(job)
          if (memo.sending === 0) setTimeout(() => pump(mac, memo), BUSY_RETRY_MS).unref()
          return
        }
        if (memo.generation !== generation && !job.resent) {
          job.resent = true
          memo.queue.push(job)
        } else {
          job.settle(memo.generation === generation ? result : null)
          memo.jobs.delete(job.key)
          job.finish()
          // written to while it ran: read once more, so the copy holds the write
          if (memo.due.delete(job.key)) void schedule(mac, job.key, job.request, job.settle)
        }
        pump(mac, memo)
      })
    }
  }

  function readList(mac: string, route: string, query: Record<string, string>, validate: Validate): Promise<void> {
    const key = keyOf(mac, route)
    const asked = queryOf(query)
    return schedule(mac, `${key}\n${asked}`, () => ({ route, query, ifNoneMatch: held(key, asked)?.tag ?? null }), (result) => {
      if (!result?.ok) return
      admit(mac, result.boot, result.status === 304 ? key : undefined)
      if (result.status === 304) return
      if (validate(result.body)) put(entries, key, { mac, query: asked, body: result.body, tag: validTag(result.etag) }, maxEntries)
      else entries.delete(key)
    })
  }

  async function half(mac: string, route: string, query: Record<string, string>, validate: Validate) {
    const { status, records } = recordsNow(mac)
    if (records === 'gone') {
      drop(mac)
      return MISSING
    }
    const memo = memoOf(mac)
    const key = keyOf(mac, route)
    const asked = queryOf(query)
    const read = () => readList(mac, route, query, validate)
    const copy = held(key, asked)
    if (copy) {
      put(entries, key, copy, maxEntries)
      if (refreshes(status)) void read()
      return { state: records === 'live' ? 'live' as const : 'stale' as const, body: copy.body, tag: copy.tag }
    }
    if (!refreshes(status)) return MISSING
    const first = memo.tried.get(key) !== asked
    memo.tried.set(key, asked)
    const pending = read()
    if (!first) return MISSING
    await capped(pending)
    const after = held(key, asked)
    const state = recordsNow(mac).records
    if (!after || state === 'gone') return MISSING
    return { state: state === 'live' ? 'live' as const : 'stale' as const, body: after.body, tag: after.tag }
  }

  async function fresh(mac: string, route: string, query: Record<string, string>, validate: Validate, rule: { slot: string; maxAgeMs: number; waitMs: number }): Promise<FreshAnswer> {
    const { status, records } = recordsNow(mac)
    if (records === 'gone') {
      drop(mac)
      return MISSING_FRESH
    }
    const key = JSON.stringify([mac, route, rule.slot])
    const answerOf = (copy: FreshEntry | undefined): FreshAnswer => {
      const state = recordsNow(mac).records
      if (!copy || state === 'gone') return MISSING_FRESH
      put(freshCopies, key, copy, maxEntries)
      return { state: state === 'live' ? 'live' : 'stale', body: copy.body, readAt: copy.readAt, query: { ...copy.query } }
    }
    const copy = freshCopies.get(key)
    if (copy && now() - copy.readAt < rule.maxAgeMs) return answerOf(copy)
    if (!refreshes(status)) return answerOf(copy)
    const pending = schedule(mac, `fresh\n${key}`, () => ({ route, query }), (result) => {
      if (!result?.ok || result.status !== 200) return
      admit(mac, result.boot)
      if (validate(result.body)) put(freshCopies, key, { mac, body: result.body, readAt: now(), query: { ...query } }, maxEntries)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([pending, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, rule.waitMs)
      timer.unref()
    })])
    clearTimeout(timer)
    return answerOf(freshCopies.get(key))
  }

  // the hub's own tag of each active plan, from the tags list this cache holds
  function latestTags(mac: string): Map<string, string> {
    const body = held(keyOf(mac, TAGS), queryOf({}))?.body as { plans?: Array<{ id: string; tag: string }> } | undefined
    return new Map((body?.plans ?? []).map((entry) => [entry.id, entry.tag]))
  }

  function readChunk(mac: string, memo: MacMemo, route: string, chunk: string[], validate: Validate): Promise<void> {
    const key = `${route}\n${chunk.join(',')}`
    for (const id of chunk) memo.reading.add(`${route}\n${id}`)
    return schedule(mac, key, () => ({ route, query: { ids: chunk.join(',') }, ...(route === ACTIVE_PLANS ? {} : { ifNoneMatch: memo.chunkTags.get(key) ?? null }) }), (result) => {
      for (const id of chunk) memo.reading.delete(`${route}\n${id}`)
      if (!result?.ok) return
      admit(mac, result.boot)
      const store = storeOf(memo, route)
      if (result.status === 304) {
        // a plan let go since: read the chunk whole next time
        if (chunk.every((id) => store.has(id))) memo.answered.add(route)
        else memo.chunkTags.delete(key)
        return
      }
      if (!validate(result.body)) return
      const read: Held[] = route === ACTIVE_PLANS
        ? (result.body as { plans: Held[] }).plans
        : (result.body as unknown[]).map((plan) => ({ tag: createHash('sha256').update(JSON.stringify(plan)).digest('base64url').slice(0, 22), plan }))
      const returned = new Set<string>()
      for (const entry of read) {
        const id = planOf(entry.plan)
        if (id === null) continue
        put(store, id, { tag: entry.tag, plan: entry.plan }, maxPlans)
        returned.add(id)
      }
      // archived (or unarchived) between the lists: no longer the hub's in this list
      for (const id of chunk) if (!returned.has(id)) store.delete(id)
      const tag = validTag(result.etag)
      if (tag !== null && route !== ACTIVE_PLANS) put(memo.chunkTags, key, tag, maxEntries)
      memo.answered.add(route)
    })
  }

  async function plans(mac: string, route: string, ids: string[], validate: Validate) {
    const { status, records } = recordsNow(mac)
    if (records === 'gone') {
      drop(mac)
      return { state: 'missing' as const, plans: [] }
    }
    const memo = memoOf(mac)
    const pending: Promise<void>[] = []
    if (refreshes(status)) {
      const store = storeOf(memo, route)
      const latest = route === ACTIVE_PLANS ? latestTags(mac) : null
      const wanted = ids.filter((id) => {
        if (memo.reading.has(`${route}\n${id}`)) return false
        const copy = store.get(id)
        return latest === null || !copy || (latest.has(id) && latest.get(id) !== copy.tag)
      })
      for (let start = 0; start < wanted.length; start += CHUNK) pending.push(readChunk(mac, memo, route, wanted.slice(start, start + CHUNK), validate))
    }
    const tried = `plans\n${route}`
    if (!memo.tried.has(tried)) {
      memo.tried.set(tried, '')
      await capped(Promise.all(pending))
    }
    const after = recordsNow(mac).records
    if (after === 'gone' || !memo.answered.has(route)) return { state: 'missing' as const, plans: [] }
    const store = storeOf(memo, route)
    const found: Held[] = []
    for (const id of ids) {
      const copy = store.get(id)
      if (copy) {
        put(store, id, copy, maxPlans)
        found.push(copy)
      }
    }
    return { state: after === 'live' ? 'live' as const : 'stale' as const, plans: found }
  }

  function dirty(mac: string): void {
    const memo = memoOf(mac)
    // a fresh copy is read again on its own age, so a write never queues one more read of it
    for (const key of memo.jobs.keys()) if (!key.startsWith('fresh\n')) memo.due.add(key)
  }

  // a read sent before the write may have sampled the hub before it: wait for it and for the read after it;
  // one still queued builds its request when it is sent, after the write
  async function rereadOf(memo: MacMemo, key: string): Promise<void> {
    const running = memo.jobs.get(key)
    if (!running) return
    if (memo.queue.includes(running)) return running.done
    memo.due.add(key)
    await running.done
    await memo.jobs.get(key)?.done
  }

  async function settle(mac: string, targets: SettleTarget[], waitMs: number): Promise<void> {
    if (recordsNow(mac).records !== 'live') return
    const memo = memoOf(mac)
    const reads = targets.map(({ route, validate, id, always }) => {
      if (id !== undefined) {
        if (!always && !memo.plans.get(route)?.has(id)) return null
        const chunks = [...memo.jobs.keys()].filter((key) => key.startsWith(`${route}\n`) && key.slice(route.length + 1).split(',').includes(id))
        return chunks.length > 0 ? Promise.all(chunks.map((key) => rereadOf(memo, key))) : readChunk(mac, memo, route, [id], validate)
      }
      const copy = entries.get(keyOf(mac, route))
      if (!copy) return null
      const key = `${keyOf(mac, route)}\n${copy.query}`
      return memo.jobs.has(key) ? rereadOf(memo, key) : readList(mac, route, Object.fromEntries(JSON.parse(copy.query) as Array<[string, string]>), validate)
    })
    await capped(Promise.all(reads), waitMs)
  }

  return { fresh, half, plans, dirty, settle }
}
