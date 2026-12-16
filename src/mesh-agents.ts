// The agent cards view's server side (design
// docs/superpowers/specs/2026-11-09-agent-cards-view-design.md §3, §4). Viewer-only, like
// prstate.ts: nothing in the stdio MCP graph may reach it (test/prstate.test.ts). It reads
// `mesh.json` lazily, by mesh-config.ts's rule, only when a page reads /api/version or
// /api/mesh/agents (one lstat per 5 s at most; no timer, no fs.watch), and fetches each
// configured agent's card from the configured endpoint only, on a trigger: an open or a
// Refresh. It never starts an agent, never sends a token and never opens mesh/tokens; the other
// files it reads are a local agent's budget (unslop, unslop-code), when it is checked, the
// run records (cards view V5 §5.7), through mesh-runs.ts's readRuns only, and what an agent runs
// on: a local agent's profile (mesh/wrappers) and a made agent's description (mesh/agents), of
// which only the server's name and the model reach the body, never an address, a key source or the
// instructions. Every user-facing
// reason, fix and the forget command live here, so no viewer, page or Electron file names the
// clients or the command (test/mesh.test.ts's text guard).
// Agent cards step 1 (D6): an agent `meshctl add` wrote is shown from the card copy meshctl keeps
// (mesh-config.ts's readCardCopy), and only when that copy still matches the entry's pin by the
// one card rule (agent-card.ts's canonicalCard). The viewer never checks or contacts an added
// agent: its state is `added`. The entry rule comes from mesh-entry.ts, never mesh-add.ts, so the
// viewer's import graph never reaches the public address check (src/public-address.ts).
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { LookupFunction } from 'node:net'
import { join } from 'node:path'
import { canonicalCard, cardJson, checkCard, summarizeCard } from './agent-card.js'
import { MODEL_NAME, SERVER_NAME, loopbackPort, meshFile, readCardCopy, readMesh, readPrivate, requestPostEndpoint } from './mesh-config.js'
import { BUILT_IN_AGENTS, addedEntry, addedPlace, idRefusal } from './mesh-entry.js'
import { madeDescription } from './mesh-made.js'
import { readRuns } from './mesh-runs.js'
import type { RunsCache, RunsRead } from './mesh-runs.js'

type Agent = 'unslop' | 'unslop-code' | 'request-post'
type State = 'unchecked' | 'checking' | 'up' | 'not-running' | 'unreachable' | 'not-a-card' | 'mismatch' | 'invalid'
type Where = 'local' | 'tailnet' | 'ssh-tunnel' | 'public' | null
type Shown = { summary: ReturnType<typeof summarizeCard>; json: string }
type Usage = { date: string; tasks: number; modelMs: number }
type Result = { state: State; reason: string | null; fix: string | null; checkedAt: number | null; card: Shown | null }

const AGENTS: readonly Agent[] = ['unslop', 'unslop-code', 'request-post']
const CARD_MAX = 64 * 1024
const STAT_EVERY_MS = 5_000
const DEADLINE_MS: Record<Agent, number> = { unslop: 3_000, 'unslop-code': 3_000, 'request-post': 5_000 }
const SKIP_MS = { open: 60_000, refresh: 5_000 }
const FIX: Record<Agent, string> = { unslop: 'rebuild packages/mesh', 'unslop-code': 'rebuild packages/mesh', 'request-post': 'update agent-inbox or the service' }
// the local agents: on 127.0.0.1, started by their first call, each with the budget file its own process keeps
const LOCAL_BUDGET: Partial<Record<Agent, string>> = { unslop: 'unslop-budget.json', 'unslop-code': 'unslop-code-budget.json' }
// one line a built-in agent's card shows only while no card text is known (never a card's own)
const BLURB: Record<Agent, string> = {
  unslop: 'Copy-edits public text by the unslop rules.',
  'unslop-code': 'Removes the comments an AI coding agent adds to code.',
  'request-post': 'Files a post request with your publishing service.',
}
// what each built-in needs before it can be turned on, for the Agent cards tab's Marketplace (step 2b, D8)
const NEEDS: Record<Agent, 'model-server' | 'address-and-token'> = { unslop: 'model-server', 'unslop-code': 'model-server', 'request-post': 'address-and-token' }
// the model a local agent's profile uses when it names none (packages/mesh's DEFAULT_MODEL and CODE_MODEL)
const DEFAULT_MODEL: Partial<Record<Agent, string>> = { unslop: 'chat-long', 'unslop-code': 'coder-next' }
const UNCHECKED: Result = { state: 'unchecked', reason: 'press Refresh', fix: null, checkedAt: null, card: null }
const OFF = { on: false, agents: [] }
const BUDGET_MAX = 4 * 1024
// every agent a run record can name; web search is configurable from V5e, so until then it is "not configured"
const RUN_AGENTS: readonly string[] = ['unslop', 'unslop-code', 'request-post', 'web-search']
const RUNS_SHOWN = 200
// the agents whose run records carry tokens (mesh-runs.ts SPENT)
const TOKEN_AGENTS: readonly Agent[] = ['unslop', 'unslop-code']
const NO_RUNS: RunsRead = { runs: [], skipped: 0, truncated: false, keptDays: 0 }

/** YYYY-MM-DD in local time, as packages/mesh writes the budget's date. */
function localDate(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/**
 * A local agent's own budget file (§4.6), read only: a regular file this user owns, never through a
 * symlink, at most 4 KiB, exactly `date`, `tasks` and `modelMs` of the right types. Anything
 * else, a missing file included, is null and hides the line.
 */
function readUsage(file: string): Usage | null {
  let fd: number
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return null
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.size > BUDGET_MAX || (process.getuid && s.uid !== process.getuid())) return null
    // one bounded read from the checked descriptor, so a file that grows after fstat is still refused
    const buf = Buffer.alloc(BUDGET_MAX + 1)
    const size = readSync(fd, buf, 0, buf.length, 0)
    if (size > BUDGET_MAX) return null
    const doc: unknown = JSON.parse(buf.toString('utf8', 0, size))
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || Object.keys(doc).sort().join() !== 'date,modelMs,tasks') return null
    const { date, tasks, modelMs } = doc as Record<string, unknown>
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !count(tasks) || !Number.isInteger(tasks) || !count(modelMs)) return null
    return { date, tasks, modelMs }
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

interface Rec {
  name: Agent
  endpoint: string | null
  profile: string | null
  result: Result
  good: { at: number; card: Shown } | null
  usage: Usage | null
  running: Promise<void> | null
}

/** An agent `meshctl add` wrote, valid by mesh-entry.ts's rule; its card comes from the copy. */
interface Added {
  id: string
  endpoint: string
  where: Where
  pin: string
  copy: { at: number; shown: Shown | null; fix: string | null; quiet: boolean }
}

interface Config { count: number; others: number; recs: Map<Agent, Rec>; added: Map<string, Added> }

export interface MeshAgentsOpts {
  /** the mesh dir, from mesh-config.ts's meshDir() */
  dir: string
  /** test seams: the clock and the name lookup a request uses */
  now?: () => number
  lookup?: LookupFunction
}

export interface MeshAgents {
  /** `/api/version`'s `mesh` key, or undefined when the mesh shows nothing */
  version(): { agents: number } | undefined
  /** `GET /api/mesh/agents`'s body. Never starts a check. */
  body(): object
  /** Runs the trigger's checks and waits for them; false when `name` is not configured. */
  trigger(trigger: 'open' | 'refresh', name?: string): Promise<boolean>
  /** `GET /api/mesh/agents/runs`'s body (V5 §5.7), or undefined for a name no run record can carry. */
  runs(name: string): object | undefined
  /**
   * #693: the model servers' line of the usage panel, from the run records of the agents that record tokens: per
   * configured agent, its runs since `since` and the tokens in and out they reported. Off when the mesh is off.
   */
  usage(since: number): { on: false } | { on: true; agents: Array<{ name: string; runs: number; tokens: number }> }
}

const isLocal = (name: Agent): boolean => name in LOCAL_BUDGET

/** The server's name (null: the profile's own address and key) and the model an agent runs on. */
type RunsOn = { server: string | null; model: string }

/**
 * A local agent's profile, read by meshctl's rule (a private file you own): the server it names, or
 * null for its own baseUrl, and its model, else its default. Nothing else of the file is kept.
 */
function profileRunsOn(dir: string, name: Agent): RunsOn | null {
  try {
    const p: unknown = JSON.parse(readPrivate(join(dir, 'mesh', 'wrappers', `${name}.json`)))
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null
    const { server, baseUrl, model = DEFAULT_MODEL[name] } = p as Record<string, unknown>
    if (typeof model !== 'string' || !MODEL_NAME.test(model)) return null
    if (server !== undefined) return typeof server === 'string' && SERVER_NAME.test(server) ? { server, model } : null
    return typeof baseUrl === 'string' ? { server: null, model } : null
  } catch {
    return null
  }
}

/** A made agent's description, by meshctl's rule: its server and model. */
function madeRunsOn(dir: string, id: string): RunsOn | null {
  const read = madeDescription(dir, id)
  return typeof read === 'object' ? { server: read.card.server, model: read.card.model } : null
}

const where = (name: Agent, endpoint: string | null): Where =>
  isLocal(name) ? 'local' : !endpoint ? null : endpoint.startsWith('https:') ? 'tailnet' : 'ssh-tunnel'

const fail = (state: State, reason: string): Omit<Result, 'checkedAt'> => ({ state, reason, fix: null, card: null })

// Fixed words for a failed exchange, never a socket's message (§2.4).
function failWords(name: Agent, code: string): Omit<Result, 'checkedAt'> {
  if (code === 'ECONNREFUSED') return isLocal(name) ? fail('not-running', 'starts on its first call') : fail('unreachable', 'connection refused')
  if (code === 'timeout') return fail('unreachable', `no answer in ${DEADLINE_MS[name] / 1000} s`)
  if (/^(ENOTFOUND|EAI_)/.test(code)) return fail('unreachable', 'does not resolve (is this Mac on the tailnet?)')
  if (/^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO|DEPTH_ZERO|SELF_SIGNED|HOSTNAME_MISMATCH)/.test(code)) return fail('unreachable', 'TLS handshake failed')
  return fail('unreachable', 'connection cut')
}

function notACard(name: Agent, why: string): Omit<Result, 'checkedAt'> {
  return fail('not-a-card', isLocal(name) ? `something other than the ${name} agent answers (${why})` : why)
}

/**
 * One `GET /.well-known/agent-card.json` to the configured endpoint: `agent: false` (no
 * keep-alive, no proxy), `Host` the endpoint's authority, no token, cookie or Origin, no
 * redirect, 64 KiB at most, and one wall-clock timer over lookup, connect, TLS, headers and
 * body that destroys the request, so a server that drips bytes still ends at the deadline.
 */
function fetchCard(name: Agent, endpoint: string, lookup: LookupFunction | undefined): Promise<Omit<Result, 'checkedAt'>> {
  const base = new URL(endpoint)
  const tls = base.protocol === 'https:'
  return new Promise((done) => {
    let settled = false
    const finish = (result: Omit<Result, 'checkedAt'>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.destroy()
      done(result)
    }
    const read = (res: IncomingMessage): void => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400) return finish(notACard(name, 'redirect, not followed'))
      if (name === 'request-post' && (status === 401 || status === 403)) return finish(fail('unreachable', `the service refused this device (HTTP ${status})`))
      if (status !== 200) return finish(notACard(name, `HTTP ${status}`))
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        if ((size += chunk.length) > CARD_MAX) finish(notACard(name, 'larger than 64 KiB'))
        else chunks.push(chunk)
      })
      res.on('end', () => {
        let card: unknown
        try {
          card = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch { /* not JSON */ }
        if (!card || typeof card !== 'object' || Array.isArray(card)) return finish(notACard(name, 'not JSON'))
        let shown: Shown
        try {
          // once per check, not per read; a card nested past the stack's depth cannot be shown
          shown = { json: cardJson(card), summary: summarizeCard(card) }
        } catch {
          return finish(notACard(name, 'nested too deeply'))
        }
        const why = checkCard(card, name)
        finish(why ? { state: 'mismatch', reason: why, fix: FIX[name], card: shown } : { state: 'up', reason: null, fix: null, card: shown })
      })
      res.on('close', () => finish(failWords(name, 'cut')))
    }
    const req = (tls ? httpsRequest : httpRequest)({
      host: base.hostname, port: base.port || (tls ? 443 : 80), method: 'GET', path: '/.well-known/agent-card.json',
      agent: false, lookup, servername: tls ? base.hostname : undefined,
      headers: { host: base.host, accept: 'application/json' },
    }, read)
    req.on('error', (error: NodeJS.ErrnoException) => finish(failWords(name, error.code ?? 'error')))
    const timer = setTimeout(() => finish(failWords(name, 'timeout')), DEADLINE_MS[name])
    req.end()
  })
}

export function meshAgents(opts: MeshAgentsOpts): MeshAgents {
  const now = opts.now ?? Date.now
  const file = meshFile(opts.dir)
  let statAt = -Infinity
  let identity: string | undefined
  let config: Config | null = null
  const history = new Map<string, { at: number; read: RunsRead; cache: RunsCache }>()
  // what each agent runs on, by key, read again at most every 5 s: meshctl change and enable rewrite
  // the description or the profile, never mesh.json
  const runsOnRead = new Map<string, { at: number; value: RunsOn | null }>()
  function runsOnOf(key: string, read: () => RunsOn | null): { runsOn: RunsOn } | Record<string, never> {
    let entry = runsOnRead.get(key)
    if (!entry || now() - entry.at >= STAT_EVERY_MS) runsOnRead.set(key, entry = { at: now(), value: read() })
    return entry.value ? { runsOn: entry.value } : {}
  }

  // V5 §5.7: one readdir pass per agent per 5 s at most, shared by the route and lastRun; each
  // day file is parsed again only when its identity, size or mtime changed.
  function runsOf(name: string): RunsRead {
    let entry = history.get(name)
    if (!entry) history.set(name, entry = { at: -Infinity, read: NO_RUNS, cache: new Map() })
    if (now() - entry.at >= STAT_EVERY_MS) {
      entry.at = now()
      entry.read = readRuns(opts.dir, name, entry.at, entry.cache)
    }
    return entry.read
  }

  // §3.2: at most one lstat per 5 s, and a re-read by readMesh() only when the file's
  // identity, size or times changed. A changed endpoint starts a fresh record.
  function read(): Config | null {
    if (now() - statAt < STAT_EVERY_MS) return config
    statAt = now()
    let id = 'missing'
    try {
      const s = lstatSync(file)
      id = [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':')
    } catch { /* missing or unreadable: off */ }
    if (id === identity) return config
    identity = id
    const mesh = id === 'missing' ? undefined : readMesh(file)
    const agents = mesh?.kind === 'present' ? mesh.doc['agents'] : undefined
    const entries = agents && typeof agents === 'object' && !Array.isArray(agents) ? Object.entries(agents) : []
    const recs = new Map<Agent, Rec>()
    const added = new Map<string, Added>()
    for (const [key, value] of entries) {
      const read = BUILT_IN_AGENTS.includes(key) ? undefined : addedEntry(key, value)
      if (read !== undefined && read !== 'invalid') {
        const place = addedPlace(read.endpoint)
        const old = config?.added.get(key)
        added.set(key, {
          id: key, endpoint: read.endpoint, pin: read.cardSha256,
          where: read.public ? 'public' : !('refused' in place) && place.loopback ? 'local' : 'tailnet',
          // a changed pin or endpoint reads the copy again at once
          copy: old && old.pin === read.cardSha256 && old.endpoint === read.endpoint ? old.copy : { at: -Infinity, shown: null, fix: null, quiet: false },
        })
        continue
      }
      if (!AGENTS.includes(key as Agent)) continue
      const name = key as Agent
      const entry = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
      const raw = typeof entry['endpoint'] === 'string' ? entry['endpoint'] : undefined
      const port = isLocal(name) ? loopbackPort(raw) : undefined
      const endpoint = (isLocal(name) ? port && `http://127.0.0.1:${port}` : requestPostEndpoint(raw)) || null
      const named = entry['profile']
      const profile = isLocal(name) && typeof named === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(named) ? named : null
      const old = config?.recs.get(name)
      const rec: Rec = old && old.endpoint === endpoint ? old : {
        name, endpoint, profile, good: null, usage: null, running: null,
        result: endpoint ? UNCHECKED : { state: 'invalid', reason: null, fix: 'run npm run meshctl -- status', checkedAt: null, card: null },
      }
      rec.profile = profile
      recs.set(name, rec)
    }
    // "others" are entries that are neither built in nor a valid added one (D6)
    const others = entries.filter(([key]) => !BUILT_IN_AGENTS.includes(key) && !added.has(key)).length
    config = recs.size + added.size ? { count: recs.size + added.size, others, recs, added } : null
    return config
  }

  // D6: the card copy, read at most once per 5 s per agent by mesh-config.ts's rule, shown only
  // when its pin by canonicalCard equals the entry's; the fixed line says what to run otherwise
  function copyOf(rec: Added): Added['copy'] {
    if (now() - rec.copy.at < STAT_EVERY_MS) return rec.copy
    const read = readCardCopy(opts.dir, rec.id)
    // a missing copy is not a problem (the add may predate the copy): its line is quiet; a refused or mismatching one is not
    let copy: Added['copy'] = { at: now(), shown: null, fix: `Run meshctl check ${rec.id} to show its card`, quiet: read === 'missing' }
    if (typeof read === 'object') {
      try {
        const pin = createHash('sha256').update(canonicalCard(read.card)).digest('hex')
        copy = pin === rec.pin
          ? { at: copy.at, shown: { json: cardJson(read.card), summary: summarizeCard(read.card) }, fix: null, quiet: false }
          : { at: copy.at, shown: null, fix: `Its card copy does not match; run meshctl check ${rec.id}`, quiet: false }
      } catch { /* nested past the stack's depth: shown as refused */ }
    }
    rec.copy = copy
    return copy
  }

  function addedView(rec: Added) {
    const copy = copyOf(rec)
    return {
      key: `mesh.json:${rec.id}`, name: rec.id, kind: 'added', where: rec.where, endpoint: rec.endpoint, profile: null,
      // never checked, so never said to be reachable
      state: 'added', reason: null, fix: copy.fix, fixQuiet: copy.quiet, checkedAt: null,
      // the page says so in place of "checked" and Refresh; the command's name comes from here (design §3.4)
      checkNote: `The app does not check added agents. meshctl check ${rec.id} does.`,
      card: copy.shown?.summary ?? null, cardJson: copy.shown?.json ?? null, lastSeen: null,
      lastRun: ((run) => run ? { at: run['at'], op: run['op'], outcome: run['outcome'] } : null)(runsOf(rec.id).runs[0]),
      // a made agent's server and model; an agent added by its card address runs elsewhere and has none
      ...runsOnOf(`mesh.json:${rec.id}`, () => (rec.where === 'local' ? madeRunsOn(opts.dir, rec.id) : null)),
    }
  }

  // One check per agent at a time: a trigger that finds one running waits for it.
  function check(rec: Rec): Promise<void> {
    if (!rec.running && rec.endpoint) {
      rec.running = fetchCard(rec.name, rec.endpoint, opts.lookup).then((result) => {
        const at = now()
        if (result.state === 'up' && result.card) rec.good = { at, card: result.card }
        rec.result = { ...result, checkedAt: at }
        // read when the local agent is checked, so a read between triggers repaints nothing (§4.6)
        const budget = LOCAL_BUDGET[rec.name]
        if (budget) rec.usage = readUsage(join(opts.dir, 'mesh', budget))
        rec.running = null
      })
    }
    return rec.running ?? Promise.resolve()
  }

  function view(rec: Rec, today: string) {
    const r = rec.result
    const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString())
    return {
      key: `mesh.json:${rec.name}`, name: rec.name, kind: 'built-in', blurb: BLURB[rec.name], where: where(rec.name, rec.endpoint), endpoint: rec.endpoint, profile: rec.profile,
      state: rec.running ? 'checking' : r.state, reason: rec.running ? null : r.reason, fix: rec.running ? null : r.fix,
      checkedAt: iso(r.checkedAt),
      card: r.card?.summary ?? null,
      cardJson: r.card?.json ?? null,
      // a failure never reports the last good card as current (§4.7)
      lastSeen: rec.good && r.state !== 'up' ? { at: iso(rec.good.at), card: rec.good.card.summary } : null,
      // the newest record by end time; these bytes change only when a run lands (V5 §5.7)
      lastRun: ((run) => run ? { at: run['at'], op: run['op'], outcome: run['outcome'] } : null)(runsOf(rec.name).runs[0]),
      // another day's counts read as zero for today; no file, or a refused one, sends no key
      ...(rec.usage ? { usage: rec.usage.date === today ? rec.usage : { date: today, tasks: 0, modelMs: 0 } } : {}),
      // a local agent's server and model; request-post runs elsewhere and has none
      ...runsOnOf(`mesh.json:${rec.name}`, () => (isLocal(rec.name) ? profileRunsOn(opts.dir, rec.name) : null)),
    }
  }

  // step 2b (D8): the built-ins mesh.json does not name, from mesh.json alone, whether or not the mesh is on
  const offered = (cfg: Config | null) => AGENTS.filter((name) => !cfg?.recs.has(name)).map((name) => ({ name, blurb: BLURB[name], needs: NEEDS[name] }))

  return {
    version: () => {
      const cfg = read()
      return cfg ? { agents: cfg.count } : undefined
    },
    body: () => {
      const cfg = read()
      if (!cfg) return { ...OFF, available: offered(null) }
      const today = localDate(now())
      const agents = [...[...cfg.recs.values()].map((rec) => view(rec, today)), ...[...cfg.added.values()].map(addedView)]
      // D6: what to do about entries that are neither built in nor a valid added one
      return { on: true, agents: agents.sort((a, b) => a.name.localeCompare(b.name)), others: cfg.others, ...(cfg.others ? { othersFix: 'run meshctl status' } : {}), available: offered(cfg) }
    },
    trigger: async (trigger, name) => {
      const cfg = read()
      // an added agent is configured, and never checked (D6)
      if (name !== undefined && cfg?.added.has(name)) return true
      const recs = [...(cfg?.recs.values() ?? [])].filter((rec) => name === undefined || rec.name === name)
      if (name !== undefined && !recs.length) return false
      const due = (rec: Rec) => rec.running || rec.result.checkedAt === null || now() - rec.result.checkedAt >= SKIP_MS[trigger]
      await Promise.all(recs.filter(due).map(check))
      return true
    },
    usage: (since) => {
      const cfg = read()
      if (!cfg) return { on: false }
      const agents = TOKEN_AGENTS.filter((name) => cfg.recs.has(name)).map((name) => {
        const runs = runsOf(name).runs.filter((run) => Date.parse(run['at'] as string) >= since)
        const tokens = runs.reduce((sum, run) => sum + (Number(run['tokensIn']) || 0) + (Number(run['tokensOut']) || 0), 0)
        return { name, runs: runs.length, tokens }
      })
      return { on: true, agents }
    },
    runs: (name) => {
      // a built-in's name, or any id an added agent can have (D6)
      const cfg = read()
      if (!RUN_AGENTS.includes(name) && (idRefusal(name) || !cfg?.added.has(name))) return undefined
      if (!cfg) return { on: false, runs: [] }
      const isAdded = cfg.added.has(name)
      if (!cfg.recs.has(name as Agent) && !isAdded) return { ok: false, error: 'not configured' }
      const r = runsOf(name)
      return {
        on: true, name, runs: r.runs.slice(0, RUNS_SHOWN), older: r.runs.length > RUNS_SHOWN, skipped: r.skipped, truncated: r.truncated,
        keptDays: r.keptDays, forget: `npm run meshctl -- forget-runs ${isAdded ? `--id ${name}` : `--${name}`}`,
      }
    },
  }
}
