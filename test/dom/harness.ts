// test/dom/harness.ts
// The one place that knows how to boot the real viewer frontend inside jsdom.
//
// Deliberately NOT named *.test.ts — vitest's include glob is `test/**/*.test.ts`,
// so this file is imported, never collected.
//
// How it works, and why:
//  - `public/app.js` is imported UNMODIFIED, top-level side effects and all. The
//    browser's absolute `/x.js` specifiers are rewritten onto `<repo>/public/x.js`
//    by the `resolve.alias` entry in vitest.config.ts, so `public/` keeps a ZERO-line
//    diff and the browser/Electron keep resolving `/x.js` from their own root.
//    jsdom cannot execute `<script type="module">` at all (that conclusion in the
//    older test comments was correct) — importing the module graph directly is the
//    way in.
//  - Data comes from a REAL temp SQLite DB through the REAL Hono app: `globalThis.fetch`
//    is bridged onto `createViewer(db).request()`. No port is opened, no store is mocked.
//  - Fake timers turn the 3s poll into `await pollTick()`.
//
// READ THE BLIND-SPOT LIST in docs/architecture/testing.md ("DOM harness — what it can and cannot see")
// before trusting a passing assertion. In particular: `@media` never matches,
// `var()` is never resolved, and window/document listeners accumulate across boots
// within one file.
import { createChatUsage } from '../../src/chat-usage.js'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import type { Hono } from 'hono'
import { openDb, upsertActivity } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import type { ViewerOpts } from '../../src/viewer.js'
import { scratchDir } from '../scratch.js'
import { HOLD_MS } from '../../public/star.js'

// NOT `new URL('../../public/x', import.meta.url)`. The rest of test/ uses that form
// happily, but those files run in the NODE environment (ssr transform mode). A jsdom
// file runs in WEB transform mode, where Vite's asset plugin rewrites the literal
// `new URL(…, import.meta.url)` pattern into `http://localhost:3000/@fs/…` — and
// readFileSync then dies with "The URL must be of scheme file". Resolve through
// node:path instead; `import.meta.url` itself is still a plain file: URL.
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')
const readPublic = (name: string): string => readFileSync(join(PUBLIC_DIR, name), 'utf8')

// ── fixtures ────────────────────────────────────────────────────────────────

/** A real, empty, throwaway SQLite DB. Seed it through `src/store.ts` exports only. */
export function freshDb(): Database.Database {
  const root = process.env.AGENT_INBOX_TEST_DB_ROOT
  if (root) return openDb(join(root, `inbox-dom-${randomUUID()}.db`))
  return openDb(join(scratchDir('inbox-dom-'), 'inbox.db'))
}

/**
 * The frozen wall clock every DOM test starts at.
 *
 * `vi.useFakeTimers()` fakes `Date`, so EVERY row seeded inside a test shares one
 * `created_at` unless the clock is moved. That silently breaks anything that depends
 * on ordering (`listItems`' `ORDER BY created_at DESC`, `buildDeck`'s sort,
 * `sortNeedsYou`'s age tiebreak) and, worse, `seenWatermark` — whose whole job is
 * comparing stamps. Call `advanceClock()` between fixture writes.
 */
export const T0 = Date.parse('2026-07-20T10:00:00.000Z')

/** Move the frozen clock forward. Use it BETWEEN fixture writes so stamps differ. */
export function advanceClock(ms = 1000): void {
  vi.setSystemTime(Date.now() + ms)
}

// ── the viewer bridge ───────────────────────────────────────────────────────

export interface PostRecord {
  url: string
  init: RequestInit | undefined
}

export interface ViewerBridge {
  /** Every POST the app made, in order — url + the exact init it passed to fetch(). */
  posts: PostRecord[]
  /** Make every subsequent POST return this HTTP status instead of hitting the app. */
  failPostsWith(status: number | null): void
  /**
   * Let a parked payload through. Only meaningful after `bootApp(db, { holdFetch: true })`;
   * a no-op otherwise. Call it in the test, not in teardown — the point of holding is
   * to prove the app RECOVERS when the data finally lands, not merely that it survives.
   */
  releaseFetch(): void
}

export interface BootOptions {
  /**
   * Boot with the first payload STILL IN FLIGHT — every fetch parks until
   * `bridge.releaseFetch()`.
   *
   * This is the only way to reach the window between "the shell is interactive" and
   * "`lastData` exists". app.js calls `load()` at module top level and does NOT await
   * it, so every listener `initSearch`/`initTabs`/`initKeys` wired a moment earlier is
   * already live while the payload is in the air — and a handler that renders in that
   * window has no data to render. Fake timers cannot model it on their own:
   * `advanceTimersByTime*` flushes microtasks first, so the load always wins the race.
   */
  holdFetch?: boolean
  /**
   * Options for the real `createViewer(db, …)` behind the bridge.
   *
   * Only `#40`'s build stamp uses it today, and it must: the default probe SPAWNS
   * GIT, and a real child process does not resolve inside `advanceTimersByTimeAsync`.
   * Inject a plain object and `/api/setup` is deterministic.
   */
  viewer?: ViewerOpts
  /**
   * Add routes to the real viewer app before the page boots, as src/viewer-server.ts adds the All view's
   * `/api/all/*` routes (#787) to the loopback app; `createViewer` alone does not serve them.
   */
  extend?: (app: Hono) => void
  /** Intercept selected viewer requests while forwarding all others to the real Hono app. */
  interceptFetch?: (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    next: () => Promise<Response>,
  ) => Promise<Response>
}

/**
 * Bridge `globalThis.fetch` onto the real Hono app. `.request()` returns a real
 * Response and preserves the `x-inbox-boot` header, so nothing listens on a port.
 * The bridge is `async` on purpose: Hono types `.request()` as
 * `Response | Promise<Response>`, which is not assignable to `fetch` directly.
 */
export function mountViewer(db: Database.Database, { holdFetch = false, viewer, extend, interceptFetch }: BootOptions = {}): ViewerBridge {
  // #197 part 2: /api/setup and /api/version read each host's registration from
  // a home directory's config files. A test reads an empty scratch home unless
  // it brings its own — never the real one.
  // #693: the token counter in this thread; a page test never starts the counter's own thread (test/chat-usage-thread.test.ts does)
  const agentHome = scratchDir('inbox-dom-home-')
  const app = createViewer(db, { agentHome, chatUsage: createChatUsage({ home: agentHome }), ...viewer })
  extend?.(app)
  const posts: PostRecord[] = []
  let failStatus: number | null = null
  let release: (() => void) | null = null
  let parked: Promise<void> | null = holdFetch ? new Promise<void>((r) => { release = r }) : null
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (init?.method === 'POST') {
      posts.push({ url, init })
      if (failStatus !== null) return new Response('boom', { status: failStatus })
    }
    if (parked) await parked
    const next = async () => await app.request(url, init)
    return interceptFetch ? await interceptFetch(input, init, next) : await next()
  }
  return {
    posts,
    failPostsWith(status: number | null) { failStatus = status },
    releaseFetch() { release?.(); release = null; parked = null },
  }
}

// ── the four jsdom gaps ─────────────────────────────────────────────────────
// Without every one of these, app.js throws inside render() and load()'s catch
// swallows it — which presents as "nothing rendered", not as an error.

interface MediaStub {
  media: string
  matches: boolean
  listeners: Array<(e: { matches: boolean; media: string }) => void>
  addEventListener(type: string, fn: (e: { matches: boolean; media: string }) => void): void
  removeEventListener(type: string, fn: (e: { matches: boolean; media: string }) => void): void
}

const mediaStubs = new Map<string, MediaStub>()
let systemDark = false

function mediaMatches(query: string): boolean {
  if (/prefers-color-scheme:\s*dark/.test(query)) return systemDark
  const max = /max-width:\s*(\d+)px/.exec(query)
  if (max?.[1]) return window.innerWidth <= Number(max[1])
  const min = /min-width:\s*(\d+)px/.exec(query)
  if (min?.[1]) return window.innerWidth >= Number(min[1])
  return false
}

// The CSSOM `CSS.escape` algorithm. jsdom exposes no `CSS` namespace at all, and
// app.js calls CSS.escape throughout navigation and rendering, so a missing one
// presents as a completely blank page.
function cssEscape(value: unknown): string {
  const str = String(value)
  let out = ''
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    if (c === 0) { out += '�'; continue }
    const digit = c >= 0x30 && c <= 0x39
    if ((c >= 0x01 && c <= 0x1f) || c === 0x7f
      || (i === 0 && digit)
      || (i === 1 && digit && str.charCodeAt(0) === 0x2d)) {
      out += `\\${c.toString(16)} `
      continue
    }
    if (i === 0 && c === 0x2d && str.length === 1) { out += `\\${str[i]}`; continue }
    if (c >= 0x80 || c === 0x2d || c === 0x5f || digit
      || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) {
      out += str[i]
      continue
    }
    out += `\\${str[i]}`
  }
  return out
}

function installStubs(): void {
  // 1 · uFuzzy — a vendored IIFE browser global. The file is `var uFuzzy = …`, so a
  //     bare `new Function(src)` does NOT attach it; the trailing `return` does.
  //     app.js evaluates `new window.uFuzzy(...)` at module top level, so this must
  //     exist BEFORE the import or the import itself throws.
  const src = readPublic('ufuzzy.iife.min.js')
  const ctor: unknown = new Function(`${src}; return uFuzzy`)()
  ;(window as unknown as Record<string, unknown>)['uFuzzy'] = ctor

  // 2 · matchMedia — jsdom has none. app.js uses it for themeName() (the sidebar's
  //     signature reads it) and initResponsive(). The stub object per query is STABLE so
  //     setViewport() can mutate `matches` and fire the listener initResponsive
  //     registered, instead of swapping in a new object the listener isn't on.
  window.matchMedia = ((query: string) => {
    let stub = mediaStubs.get(query)
    if (!stub) {
      stub = {
        media: query,
        matches: mediaMatches(query),
        listeners: [],
        addEventListener(_type, fn) { this.listeners.push(fn) },
        removeEventListener(_type, fn) {
          const i = this.listeners.indexOf(fn)
          if (i >= 0) this.listeners.splice(i, 1)
        },
      }
      mediaStubs.set(query, stub)
    }
    stub.matches = mediaMatches(query)
    return stub
  }) as unknown as typeof window.matchMedia

  // 3 · scrollIntoView — jsdom does not implement it; focusItem calls it inside rAF.
  Element.prototype.scrollIntoView = function scrollIntoView() { /* layout is out of scope */ }

  // 4 · CSS.escape
  ;(globalThis as unknown as Record<string, unknown>)['CSS'] = { escape: cssEscape }
}

/**
 * Change the viewport BEFORE `bootApp()`.
 *
 * `layout` is read at app.js module top level and `initResponsive` registers its
 * `change` listener on ONE media-query object. Calling this after boot mutates the
 * same stub and fires that listener, but the top-level `layoutMode(window.innerWidth)`
 * read has already happened — so pre-boot is the only ordering that tests what you think.
 */
export function setViewport(mode: 'narrow' | 'wide' | number): void {
  const width = typeof mode === 'number' ? mode : mode === 'narrow' ? 720 : 1400
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true })
  for (const stub of mediaStubs.values()) {
    const next = mediaMatches(stub.media)
    if (next === stub.matches) continue
    stub.matches = next
    for (const fn of [...stub.listeners]) fn({ matches: next, media: stub.media })
  }
}

export function setSystemDark(dark: boolean): void {
  systemDark = dark
  for (const stub of mediaStubs.values()) {
    const next = mediaMatches(stub.media)
    if (next === stub.matches) continue
    stub.matches = next
    for (const fn of [...stub.listeners]) fn({ matches: next, media: stub.media })
  }
}

// ── mounting ────────────────────────────────────────────────────────────────

function mountShell(): void {
  const html = readPublic('index.html')
  const body = html.slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('</body>'))
  // The <script> tags come along with the slice and parse into real (inert) elements.
  // They must go, or every "no injected <script> anywhere" assertion starts at 2.
  document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, '')
}

// A non-literal specifier is REQUIRED: a literal `import('/app.js')` fails
// `npm run typecheck` with TS2307 (tsc resolves it as a path, vite does not).
const APP_MODULE = '/app.js'

/**
 * Bridge fetch → install the four stubs → mount the shell → import app.js.
 *
 * That order is load-bearing (uFuzzy is constructed at module top level, and
 * every init function queries the shell), so it lives here rather than in tests.
 */
export async function bootApp(db: Database.Database, opts: BootOptions = {}): Promise<ViewerBridge> {
  const bridge = mountViewer(db, opts)
  installStubs()
  mountShell()
  await import(/* @vite-ignore */ APP_MODULE)
  await settle()
  return bridge
}

// ── lifecycle ───────────────────────────────────────────────────────────────

const consoleErrors: string[] = []
const allowedErrors: RegExp[] = []

/**
 * Allowlist a console.error this test provokes ON PURPOSE (e.g. a forced HTTP 500),
 * and assert it actually happened. Anything not allowlisted fails the test in afterEach.
 *
 * This guard is load-bearing, not cosmetic: `load()`'s catch swallows every throw out
 * of `render()`, so without it a broken render presents as "nothing rendered".
 */
export function expectConsoleError(pattern: RegExp): void {
  allowedErrors.push(pattern)
}

/**
 * Install the per-test lifecycle. Call it once at the top of a DOM test file.
 *
 * beforeEach: reset the hash, reset the module registry (MANDATORY — without it the
 * second test in a file re-uses the first test's already-evaluated app.js and finds
 * zero rows), clear browser storage, spy on console.error, freeze the clock at T0.
 * afterEach: drain in-flight work, restore real timers (which is what kills app.js's
 * module-level `setInterval(load, 3000)`), then assert the console.error contract.
 */
export function useDomTest(): void {
  beforeEach(() => {
    // jsdom's window/location live for the whole FILE, not the test: a hash left by
    // an earlier test would deep-link the next boot before its own assertions run.
    location.hash = ''
    mediaStubs.clear()
    systemDark = false
    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true, writable: true })
    vi.resetModules()
    localStorage.clear()
    sessionStorage.clear()
    consoleErrors.length = 0
    allowedErrors.length = 0
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      consoleErrors.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : String(a))).join(' '))
    })
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'Date',
        'requestAnimationFrame',
        'cancelAnimationFrame',
      ],
    })
    vi.setSystemTime(T0)
  })

  afterEach(async () => {
    undoLeftHolds()
    // let anything already in flight settle against THIS test's fetch bridge rather
    // than resolving into the next test's DOM
    await vi.advanceTimersByTimeAsync(0)
    vi.useRealTimers()
    vi.restoreAllMocks()
    const unexpected = consoleErrors.filter((e) => !allowedErrors.some((re) => re.test(e)))
    expect(unexpected, 'unexpected console.error — load() swallows render() throws, so this is the only signal').toEqual([])
    for (const re of allowedErrors) {
      expect(consoleErrors.some((e) => re.test(e)), `expected a console.error matching ${re}, got: ${JSON.stringify(consoleErrors)}`).toBe(true)
    }
  })
}

/**
 * Undo every hold this test's page still has (release 6, U2), sending nothing. jsdom's window lives
 * for the whole file and so do each booted page's hide and close listeners, so a hold left by a
 * test that ended or failed inside the 5 s would be sent by a later test's hide or close, through
 * that test's fetch. The Undo line names the newest hold; its button undoes it, so it is pressed
 * until the line hides.
 */
function undoLeftHolds(): void {
  for (let i = 0; i < 100; i += 1) {
    const line = document.getElementById('undoLine')
    const undo = line?.querySelector<HTMLButtonElement>('.undo-line-btn')
    if (!line || line.hidden || !undo) return
    undo.click()
  }
}

/** Flush microtasks first, then timers and one jsdom rAF frame within 20ms. */
export async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  const startedAt = Date.now()
  vi.advanceTimersToNextFrame()
  await vi.advanceTimersByTimeAsync(Math.max(0, 20 - (Date.now() - startedAt)))
}

/**
 * Run one 3s poll cycle.
 *
 * NOTE: a successful poll ends with `#status` cleared, so anything asserting on
 * `#status` (e.g. `write failed (500)`) must read it after `settle()` only.
 */
export async function pollTick(): Promise<void> {
  await vi.advanceTimersByTimeAsync(3000)
}

/**
 * Let every hold started so far send (release 6, U2): the clock moves exactly HOLD_MS, then the
 * page settles. A test that presses a way of handling an ask and then reads its write calls this
 * between the two.
 */
export async function holdPast(): Promise<void> {
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  await settle()
}

/**
 * Run one poll cycle that has something to paint (#298). An idle tick keeps the
 * frame on screen, so a test of what a rebuild preserves (focus, selection,
 * open state) needs a changed read. A new idle Live session changes only
 * /api/activity: no list, count or badge under test moves. It does add a
 * `harness-tick` project to the rail, since the rail lists the projects of
 * Live sessions too, so a rail test must allow for it.
 */
let changedTicks = 0
export async function changedPollTick(db: Database.Database): Promise<void> {
  changedTicks += 1
  upsertActivity(db, {
    session: `harness-tick-${changedTicks}`, project: 'harness-tick', stream: '', agent: 'harness',
    doing: 'open', idle: true, claim: false,
  })
  await pollTick()
}

// ── stale-node-safe DOM accessors ───────────────────────────────────────────
// render() rebuilds every `.nrow` from scratch, so NEVER store an Element across
// an `await`. These re-query on every call; `click()` refuses a detached node.

export function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('#needsYouList .nrow[data-card-id]')]
}

export function row(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#needsYouList .nrow[data-card-id="${cssEscape(id)}"]`)
}

export function rowTitles(): string[] {
  return rows().map((el) => el.querySelector('.nrow-title')?.textContent ?? '')
}

/** The id of the ask in front (release 6): the open line, in the queue or in a footer fold (L8); null when nothing is in front. */
/** Release 6 (L11): choose in Home's Priority menu, an Order (`queueOrder`) or a Show (`queueShow`) radio. */
export async function choosePriority(name: 'queueOrder' | 'queueShow', value: string): Promise<void> {
  if (document.getElementById('priorityPanel')?.hidden) click(document.getElementById('priorityMenu'))
  await settle()
  click(document.querySelector(`#priorityPanel input[name="${name}"][value="${value}"]`))
  await settle()
}
export function frontId(): string | null {
  return document.querySelector<HTMLElement>('#needsYouList .nrow[data-open="1"]')?.dataset.cardId ?? null
}

/** The queue's lines in order (release 6), not the footer's fold lines. */
export function queueLines(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('#needsYouList .queue-list > .nrow[data-card-id]')]
}

/**
 * The visible number beside a tab label ('' when the count badge is hidden). Throws for a
 * tab the page does not have, so a test that pins a removed tab fails loudly instead of
 * passing on an empty string.
 */
export function tabCount(tab: string): string {
  const button = document.querySelector<HTMLElement>(`.tab[data-tab="${cssEscape(tab)}"]`)
  if (!button) throw new Error(`tabCount(): the page has no "${tab}" tab`)
  const el = button.querySelector<HTMLElement>('.tab-count')
  if (!el || el.hidden) return ''
  return el.textContent ?? ''
}

/** The document-title badge as a number — 0 when the title carries no badge. */
export function badgeCount(): number {
  const m = /^\((\d+)\)\s/.exec(document.title)
  return m?.[1] ? Number(m[1]) : 0
}

/** The open Needs-you inspector's free-text answer editor (NOT its context editor). */
export function answerInput(id?: string): HTMLTextAreaElement | null {
  const scope = id ? `.nrow[data-card-id="${cssEscape(id)}"] ` : ''
  return document.querySelector<HTMLTextAreaElement>(`${scope}.nrow-card .reply-input:not(.reply-context-input)`)
}

/** The open Needs-you inspector's Send button — `btn('Send', …)` has no class of its own. */
export function sendButton(id?: string): HTMLButtonElement | null {
  const scope = id ? `.nrow[data-card-id="${cssEscape(id)}"] ` : ''
  return [...document.querySelectorAll<HTMLButtonElement>(`${scope}.nrow-card .reply-row button`)]
    .find((b) => b.textContent === 'Send') ?? null
}

/** Find a button anywhere in the document by its exact label. */
export function buttonLabelled(label: string, scope: ParentNode = document): HTMLButtonElement | null {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label) ?? null
}

/**
 * Where click() and type() enforce reachability: the Plans page and Find (UX pass, slice 4),
 * plus the two search fields. Pointed at the whole document it also trips on 190-odd older
 * clicks on Home and Settings (a hidden queue-tools drawer, a closed disposition menu, a
 * hidden Settings panel) that this slice did not touch; widen it to '*' once those tests are
 * repaired.
 */
const REACHABILITY_SCOPE = '#boards, #find, #search, #findQuery, #cards'

/**
 * What stands between a person and a control: the outermost element that hides it (the
 * hidden attribute) or the closed <details> around it. A closed <details> shows only its
 * own first <summary>. Null when the control can be reached.
 */
function blockerOf(el: Element): { kind: 'hidden' | 'closed'; node: Element; why: string } | null {
  let found: { kind: 'hidden' | 'closed'; node: Element; why: string } | null = null
  let child: Element = el
  const climb = (node: Element | null) => {
    for (; node; child = node, node = node.parentElement) {
      if (child.hasAttribute('hidden')) found = { kind: 'hidden', node: child, why: `it is inside ${describeNode(child)}, which has the hidden attribute` }
      if (node.tagName === 'DETAILS' && !(node as HTMLDetailsElement).open) {
        const own = [...node.children].find((c) => c.tagName === 'SUMMARY')
        if (child !== own) found = { kind: 'closed', node, why: `it is inside the closed ${describeNode(node)}; open it first, as a person would` }
      }
    }
  }
  climb(el.parentElement)
  return found
}

/** Why a person cannot reach a control, or null when they can. The test DOM applies neither the hidden attribute nor a closed <details> to what it clicks. */
export function unreachableReason(el: Element): string | null {
  return blockerOf(el)?.why ?? (el.hasAttribute('hidden') ? 'it has the hidden attribute' : null)
}

function describeNode(el: Element): string {
  const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''
  return `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls}>`
}

/**
 * Click a node, refusing one that a re-render has already replaced and one a person
 * cannot reach: open the plan, the fold or View first, by clicking what a person would
 * (see reach()).
 */
export function click(el: Element | null | undefined): void {
  if (!el) throw new Error('click(): nothing to click — the selector matched nothing')
  if (!document.contains(el)) throw new Error('click(): stale node — re-query after every render/await')
  const why = el.closest(REACHABILITY_SCOPE) ? unreachableReason(el) : null
  if (why) throw new Error(`click(): ${describeNode(el)} is not reachable: ${why}`)
  ;(el as HTMLElement).click()
}

/**
 * Do first what a person does to reach a control on the Plans page: open the fold, open the
 * only listed plan's page, press View. `locate` finds the control
 * afresh, because every press rebuilds the page; the control found last is returned.
 * Throws when pressing those would not reach it.
 */
export async function reach<T extends Element>(locate: () => T | null | undefined): Promise<T> {
  for (let step = 0; step < 6; step++) {
    let el = locate()
    if (!el && step === 0) {
      // a plan's steps are drawn only on its own page: with exactly one plan listed, open it as a person would
      const lines = document.querySelectorAll('#boards .plan-line')
      if (lines.length === 1) {
        click(lines[0])
        await settle()
        el = locate()
      }
    }
    if (!el) throw new Error('reach(): nothing to reach — the selector matched nothing')
    if (!el.closest(REACHABILITY_SCOPE)) return el
    const blocker = blockerOf(el)
    if (!blocker) return el
    let press: Element | null = null
    if (blocker.kind === 'closed') press = [...blocker.node.children].find((c) => c.tagName === 'SUMMARY') ?? null
    else if (blocker.node.closest('#plansTools')) press = document.getElementById('plans-view-toggle')
    if (!press) throw new Error(`reach(): ${describeNode(el)} cannot be reached by opening anything: ${blocker.why}`)
    click(press)
    await settle()
  }
  throw new Error('reach(): still not reachable after pressing everything a person would')
}

/** Open a plan's own page from the Plans list by its card id or its title (the first card without one), as a click on its line does; Back first when another plan's page is open. */
export async function openPlan(idOrTitle?: string): Promise<HTMLElement> {
  const page = (): HTMLElement | null => document.querySelector<HTMLElement>('#boards .plan-page')
  const named = (el: Element | null): boolean =>
    idOrTitle === undefined || el?.getAttribute('data-card-id') === idOrTitle || el?.querySelector('.board-title')?.textContent === idOrTitle
  if (page() && named(page())) return page()!
  if (page()) {
    click(document.querySelector('#boards .plan-back'))
    await settle()
  }
  click([...document.querySelectorAll<HTMLElement>('#boards .board[data-card-id] > .plan-line')].find((el) => named(el.parentElement)))
  await settle()
  if (!page()) throw new Error(`openPlan(): no plan page opened for ${idOrTitle ?? 'the first plan'}`)
  return page()!
}

/** Select Home, where the list of asks lives (the Inbox tab folded into it); the name stays for its callers. */
export async function showInbox(): Promise<void> {
  click(document.querySelector('.tab[data-tab="dashboard"]'))
  await settle()
}

/** Select Agents (release 5), where the lanes, the range and Today live. */
export async function showAgents(): Promise<void> {
  click(document.querySelector('.tab[data-tab="agents"]'))
  await settle()
}

/** Set an editor's value and fire the bubbling `input` event app.js listens for. */
export function type(el: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string): void {
  if (!el) throw new Error('type(): nothing to type into — the selector matched nothing')
  if (!document.contains(el)) throw new Error('type(): stale node — re-query after every render/await')
  const why = el.closest(REACHABILITY_SCOPE) ? unreachableReason(el) : null
  if (why) throw new Error(`type(): ${describeNode(el)} is not reachable: ${why}`)
  el.value = value
  el.dispatchEvent(new window.Event('input', { bubbles: true }))
}

/** The open inline Note editor's text box inside a card (UX pass, slice 4, step 0). */
export function noteEditor(scope: ParentNode | null | undefined): HTMLTextAreaElement | null {
  return scope?.querySelector<HTMLTextAreaElement>('.note-editor textarea') ?? null
}

/** Release 6 (L14): open the More menu of the ask in `scope` (its line or its card) and return it. */
export async function openMore(scope: ParentNode | null | undefined): Promise<HTMLElement> {
  const more = scope?.querySelector<HTMLDetailsElement>('.ask-more')
  if (!more) throw new Error('openMore(): no More menu here')
  if (!more.open) click(more.querySelector('summary'))
  await settle()
  return more
}

/**
 * Write a Note the way a person does: press Note on the card, type into the editor that
 * opens in place, press Save. `locate` finds the card afresh after every press.
 */
export async function writeItemNote(locate: () => ParentNode | null | undefined, text: string): Promise<void> {
  // release 6 (L14): on Home the card's Note is "Add a note", in More
  const more = locate()?.querySelector('.ask-more') ? await openMore(locate()) : null
  click(buttonLabelled(more ? 'Add a note' : 'Note', more ?? locate() ?? document.createElement('div')))
  await settle()
  type(noteEditor(locate()), text)
  click(buttonLabelled('Save', locate()?.querySelector('.note-editor') ?? document.createElement('div')))
  await settle()
}

/**
 * Open the launcher (release 4) with ⌘K when it is not open, type `query` into its field and advance past
 * its 120 ms debounce. Throws when the launcher does not open.
 */
export async function searchFor(query: string): Promise<void> {
  if (!document.getElementById('launcher')) {
    const target = document.activeElement ?? document.body
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
  }
  const input = document.getElementById('launcherInput') as HTMLInputElement | null
  if (!input) throw new Error('searchFor(): the launcher did not open')
  type(input, query)
  await vi.advanceTimersByTimeAsync(200)
}

/** An item's row on Find (UX pass, slice 4), or null when the list does not hold it. */
export function findRowFor(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#find .find-row[data-card-id="${cssEscape(id)}"]`)
}

/**
 * Reach an item the way a person does on Find: open the Find tab, type `query` when given
 * (or clear a query left in the field), and press the row's main button so it opens in
 * place. Returns the open row; throws when the list does not hold the item or it will not
 * open.
 */
export async function openOnFind(id: string, query = ''): Promise<HTMLElement> {
  const tab = document.querySelector('.tab[data-tab="find"]')
  if (tab?.getAttribute('aria-selected') !== 'true') {
    click(tab)
    await settle()
  }
  const field = document.getElementById('findQuery') as HTMLInputElement | null
  if (query || field?.value) await findFor(query)
  const row = findRowFor(id)
  if (!row) throw new Error(`openOnFind(): Find lists no row for ${id}${query ? ` under "${query}"` : ''}`)
  const main = row.querySelector(':scope > .find-row-main')
  if (main?.getAttribute('aria-expanded') === 'false') {
    click(main)
    await settle()
  }
  const open = findRowFor(id)
  if (!open?.querySelector(':scope > .find-row-body')) throw new Error(`openOnFind(): the row for ${id} does not open in place`)
  return open
}

/** Type into Find's own field and advance past its debounce. Refuses while Find is not showing. */
export async function findFor(query: string): Promise<void> {
  const input = document.getElementById('findQuery') as HTMLInputElement | null
  if (!input) throw new Error('findFor(): the page has no Find field (#findQuery)')
  const why = unreachableReason(input)
  if (why) throw new Error(`findFor(): Find is not showing (${why}); open it first, as a person would`)
  type(input, query)
  await vi.advanceTimersByTimeAsync(200)
}

/**
 * Reach the chats the way a person does (UX pass, slice 4, step B): open the Find tab and press
 * its Chats chip. Settles twice, so a read the entry started has landed.
 */
export async function openFindChats(): Promise<void> {
  const tab = document.querySelector('.tab[data-tab="find"]')
  if (tab?.getAttribute('aria-selected') !== 'true') {
    click(tab)
    await settle()
  }
  const chip = document.querySelector('#find [data-find-chip="chats"]')
  if (chip?.getAttribute('aria-pressed') !== 'true') {
    click(chip)
    await settle()
  }
  await settle()
}

/** A chat's row on Find by `<tool>:<id>`, or null when the list does not hold it. */
export function chatRowFor(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#findList > .find-row[data-find-key="${cssEscape(`chat:${key}`)}"]`)
}

/** Open a chat's row in place by pressing its main button, as a person does; returns the open row. */
export async function openChatRow(key: string): Promise<HTMLElement> {
  const row = chatRowFor(key)
  if (!row) throw new Error(`openChatRow(): Find lists no chat ${key}`)
  const main = row.querySelector(':scope > .find-row-main')
  if (main?.getAttribute('aria-expanded') === 'false') {
    click(main)
    await settle()
  }
  const open = chatRowFor(key)
  if (!open?.querySelector(':scope > .find-row-body')) throw new Error(`openChatRow(): the row for ${key} does not open in place`)
  return open
}

/** Force the editable frame to reconcile without coupling a test to search behavior. */
export async function repaint(): Promise<void> {
  const width = window.innerWidth
  setViewport(width <= 1279 ? 1400 : 720)
  setViewport(width)
  await settle()
}

/** Drive the real hashchange → applyFocusHash → focusItem path. */
export function navigateToHash(hash: string): void {
  location.hash = hash
  window.dispatchEvent(new window.HashChangeEvent('hashchange'))
}

/**
 * Attach public/style.css as a real <style> (a <link> never loads in jsdom).
 *
 * Only literal lengths and keywords are trustworthy afterwards — see the blind-spot
 * list in docs/architecture/testing.md.
 */
export function attachStylesheet(): void {
  const css = readPublic('style.css')
  const style = document.createElement('style')
  style.textContent = css
  document.head.appendChild(style)
}
