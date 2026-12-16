# Agent time and tokens on Home's activity card (#693) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Home's activity card says how much agent time and how many Claude Code tokens went into each project and each tool over its range (24 hours, 7 days, 30 days), with an instant tooltip per block.

**Architecture:**
- The token counter keeps 31 days of per-message records and gains `timeline()`: per project, tokens in fixed time buckets for a window, each message id counted once across chats, the same rule as Find's panel.
- `GET /api/usage?range=24h|7d|30d` adds that timeline to today's reply. The viewer maps chat ids to projects from the chat index it already keeps.
- The page reads it once per range (cached; every 5 s while counting, for at most 2 minutes, then at most once a minute). A pure module turns spans and buckets into the card's words, so a hover sums buckets already in the page and never waits on the network.

**Tech stack:** TypeScript (Node 24, Hono, `worker_threads`), plain ES modules in `public/`, vitest (node for pure modules, jsdom for `test/dom/*`), CSS container queries.

**Spec:** `docs/superpowers/specs/2026-12-15-dashboard-hours-tokens-design.md` (approved 2026-12-15). Read it whole, including "Calls made after the builder check", which are decided. The approved look is the throwaway build at commit `5d51c84b` (`git show 5d51c84b`): its markup and CSS are the reference for Tasks 6 and 7. Its made-up token source (`/api/usage/projects`, `projectTokens`, `tokensOf`) is not approved and must not be copied.

**Background to read before any task:** `docs/architecture/chats.md`, section "Token counts (#693, release 1)"; the header comment of `src/chat-usage.ts`; `docs/architecture/viewer-dashboard-and-shell.md`, the paragraph that starts "The Today ribbon, Just landed and "Since you last looked" read only what the poll already reads".

## Global Constraints

- `public/style.css` keeps exactly one width `@media` rule (`@media (max-width: 1279px)`). No new rule uses CSS `order`. The narrow card uses `@container dash-activity (max-width: 520px)`, as the spike does.
- No `animation` or `transition` on any rule whose selector contains `dash-ribbon` (`test/motion-css.test.ts` refuses them). The tooltip appears and hides at once.
- The counter's rules stand (`docs/architecture/chats.md`, "Token counts"): it counts only when a request asks, in its worker thread, sliced and capped, numbers only (no message text, no message id string, no model name leaves the counter or reaches a reply), failing closed. A page repaint never starts a pass.
- `/api/usage` stays on `REMOTE_ROUTES` and off `GUEST_ROUTES` (`test/remote-routes.test.ts`). No new route.
- Public repository: fixtures use only made-up names: studio, laptop, garden, kitchen, orchard, greenhouse, seed-library, `owner@example.com`.
- Implementers run only the test files their task names or touches, plus `npm run typecheck`. Never the full `npm test`; CI is the gate.
- Tests keep state in temp folders (`scratchDir()` from `test/scratch.ts`; the DOM harness's own scratch home). Nothing reads or writes the real `~/.agent-inbox` or `~/.claude`.
- Shell rules for every worker: no `rm` (move to `~/.Trash` with `mv`), no inline `bash -c` or `sh -c`, never `pkill`, `killall` or `kill` by pattern (stop only a recorded pid after `ps -o pid=,command= -p <pid>` confirms it). Do not push.
- Every commit message ends with these two lines:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01PZpW72hYW8y211ive2SsyC
  ```
- Project names and other untrusted text reach the DOM only through `textContent` and attributes, never `innerHTML`.
- Times use `formatDuration` (`1h 5m`, moved to `public/dash-tokens.js` in Task 4). Token counts use `formatTokens` from `public/usage.js`. A token split uses `splitText` (Task 4), which carries `OUT_MAY_BE_LOW`.

### Exact copy (owner-approved; tests pin it)

| Where | Text |
|---|---|
| Total, after the bold time | ` of agent time`, then ` · 2.2M tokens` / ` · counting…` / ` · not counted` / ` · no tokens counted`, or nothing |
| Tools line entries, in this order | `Claude Code 5h 47m · 2.2M tokens` (+ ` · 2 chats not counted` / ` · 1 chat not counted`), `Copilot 1h 35m · tokens not counted yet`, `OpenCode 20m · no token counts`, `Other 20m` |
| Tools line, counting off | each tool with its time only, then `Tokens off · ` and a button `Turn on in Settings` |
| Lane tail | `3h 12m · 1.2M`, `30m · —`, `3h 12m · counting…`, `3h 12m · not counted`, or `3h 12m` (off, guest) |
| Lane sentence (title, start of aria-label) | `garden: 3h 12m of agent time over 3 chats · 1.2M tokens (1.1M in · 40k out, may be low)`; `…; Copilot's 1h 5m not counted`; `…; Copilot's 1h 5m and OpenCode's 20m not counted`; `kitchen: 1h 5m of agent time over 1 chat · Copilot: tokens not counted yet`; `greenhouse: 20m of agent time over 1 chat · OpenCode: no token counts`; `… · Copilot: tokens not counted yet, OpenCode: no token counts` |
| Block tooltip | `<from>–<to> · 1h 35m · 182k tokens (170k in · 12k out, may be low)`; `<to>` is `now` for a running block; token part `no tokens counted`, `counting…`, `not counted`, or the lane's Copilot/OpenCode wording |

`<from>`/`<to>` use the card's existing `ribbonTime()` format. `, may be low` appears only while `OUT_MAY_BE_LOW` is true.

## Rulings on the spec (planner's calls, for the owner's pictures)

1. **Reply shape.** The spec's `timeline` shape gains two fields: `chats` (counted chats with tokens in the window) and `uncounted` on each project. The page needs `chats` to tell "no chat could be counted" (`not counted`) from "counted, none used" (`no tokens counted`), and per-project `uncounted` so `· N chats not counted` follows Home's filters like every other figure.
2. **`(may be low)` inside the split.** The spec writes the split in parentheses and call 5 adds `(may be low)` after "out". Nested parentheses read badly, so it is `(1.1M in · 40k out, may be low)`.
3. **What "a chat with records in the range not reached yet" means.** The counter cannot know what an unread chat holds. A chat that is not counted yet, or not counted at all, is "in the range" when its newest file changed at or after the window's start (`chat.mtimeMs >= startMs`). Until the counter's first pass has finished, `counting` is always true.
4. **Which lanes get tokens.** A lane shows tokens only when it has Claude Code time (`claude-code` or `claude` spans) in the range. This also covers the agent filter: a filter that leaves out Claude Code leaves no lane with Claude Code time, so there are no token figures.
5. **The block tooltip's events.** `pointerenter` does not bubble, so "one delegated listener" is one capture-phase listener on the card. On touch, the browser fires `pointerleave` right after the tap, so a touch tooltip ignores `pointerleave`. It hides on a tap elsewhere or on Escape.
6. **Native bar tooltips go.** A bar's `title` (shown after the browser's delay) is replaced by `data-from`/`data-to`/`data-live`, so the instant tooltip is not doubled. The lane's aria-label wording "of work" becomes the spec's sentence.
7. **Tail width.** The spike's 8.5em tail column cannot hold `3h 12m · counting…` or `not counted`. The column widens to fit `12h 30m · counting…` (start at 10.5em). The pictures show it.
8. **A failed read.** With no reply for a range and a failed read, token figures say `not counted` (not `counting…` forever) and the read is retried after a minute.
9. **`unknown` projects.** The route leaves chats whose project is `unknown` out of `projectOf`, so they reach no bucket. Find's panel still counts them.
10. **A guest's page.** It shows hours only, with no `Tokens off` link: the setting is not the guest's to use there.

## Review Focus

1. **A reply for the old range lands after the range changed.** The 7-day card must never show a late 24-hour reply. Tested in Task 5 (`keeps a reply to its own range`).
2. **A project named `__proto__` or `constructor`.** It must count like any name, on the server and in the page, with no prototype lookups. Tested in Task 1 and Task 4.
3. **A poll rebuilds a lane's track while its tooltip is open.** The tooltip must hide, or keep describing a bar that is still drawn, never a removed one. Tested in Task 7.
4. **Counting is turned on or off in Settings while Home shows.** Off stops every read and timer. On reads at once and shows `counting…` until the reply comes. Tested in Task 6 and Task 5 (`reset`).
5. **The counter thread fails mid-session.** Figures say `not counted`, never `0` or `no tokens counted`. Tested in Task 2 (the thread's failed timeline) and Task 4 (`tokenMode`).

---

## File map

| File | Responsibility | Task |
|---|---|---|
| `src/chat-usage.ts` | 31-day records; `timeline()` on the in-process counter | 1 |
| `src/chat-usage-thread.ts`, `src/chat-usage-worker.ts` | `timeline()` across the thread, with a message `kind` and `seq` | 2 |
| `test/usage-bench.ts` | times a 30-day timeline; memory measured on the cost corpus | 2 |
| `src/viewer.ts` | `GET /api/usage?range=` | 3 |
| `public/usage.js` | `splitText()` | 4 |
| `public/dash-tokens.js` (new, pure) | tools, agent time, reading the reply, bucket sums, every string on the card, tooltip placement | 4 |
| `public/dash-usage.js` (new) | when to read `/api/usage?range=`, and the reply cache per range | 5 |
| `public/app.js` | wiring: total, tools line, tails, sentences, off link, tooltip | 6, 7 |
| `public/style.css` | tails, tools line, container query, tooltip | 6, 7 |
| `docs/architecture/chats.md`, `docs/architecture/viewer-dashboard-and-shell.md` | what changed, measured memory, the renamed-session caveat | 2, 3, 6, 7 |

---

### Task 1: The counter keeps 31 days and answers `timeline()`

**Files:**
- Modify: `src/chat-usage.ts` (`RECENT_MS` at line 138, the `Recent` comment at line 258, `summary()` at lines 699–748, the returned object, the header comment)
- Test: `test/chat-usage.test.ts` (new `describe('the timeline (#693, Home's card)')`, reusing the file's `asst`, `main`, `sub`, `worked`, `counter`, `full`, `NOW`, `HOUR`)

**Interfaces:**
- Produces (exported from `src/chat-usage.ts`):
  ```ts
  export const TIMELINE_MAX_BUCKETS = 1000
  export interface UsageTimelineProject { in: number[]; out: number[]; uncounted: number }
  export interface UsageTimeline {
    startMs: number
    bucketMs: number
    /** own keys only (built with Object.fromEntries) */
    projects: Record<string, UsageTimelineProject>
    total: UsageSpan
    /** counted chats with a record in the window */
    chats: number
    counting: boolean
    uncounted: number
  }
  ```
  `createChatUsage()`'s return type becomes `ChatUsageCounter & { all(): …; timeline(startMs: number, endMs: number, bucketMs: number, projectOf: ReadonlyMap<string, string>): Promise<UsageTimeline> }`. Task 2 moves `timeline` into `ChatUsageCounter` once the thread implements it. Do not add it to the interface here, or the thread stops type-checking.

- [ ] **Step 1: Write the failing tests** in `test/chat-usage.test.ts`. Use `const P = (pairs: Array<[string, string]>) => new Map(pairs)` and `const MIN = 60_000`.
  - `puts one chat's records in their buckets, and each project's total is its buckets' sum`: chat `S` with `asst('m1', [10, 0, 0, 5], { at: NOW - 2 * HOUR })` and `asst('m2', [20, 0, 0, 7], { at: NOW - 2 * HOUR + 4 * MIN })` and `asst('m3', [1, 2, 3, 4], { at: NOW - 10 * MIN })`. After `full(c)`, `await c.timeline(NOW - 24 * HOUR, NOW, 5 * MIN, P([[S, 'garden']]))` gives `startMs: NOW - 24 * HOUR`, `bucketMs: 300000`, `projects.garden.in.length === 288`. The bucket at index `(22 * HOUR) / (5 * MIN)` (264) holds `in` 30 and `out` 12, index 286 holds `in` 6 and `out` 4, every other bucket is 0, `total` is `{ in: 36, out: 16 }`, `chats: 1`, `counting: false`, `uncounted: 0`.
  - `counts a message id in two chats once (a /branch copy)`: `worked(h)` with `P([[S, 'garden'], [B, 'garden']])` over `[NOW - 24 * HOUR, NOW)` gives `total` `{ in: 5073, out: 165 }`, the same as the worked example's `summary(NOW).today`.
  - `takes a record at the window's start and leaves one at its end`: records at exactly `startMs` (bucket 0), `endMs - 1` (last bucket) and `endMs` (in no bucket).
  - `equals Find's 7-day window over the same window`: `worked(h)` plus a record 3 days old. `timeline(weekStart, NOW, 30 * MIN, …)`.total equals `summary(NOW).week`, where `weekStart` is local midnight 6 days before `NOW`, computed as `summary()` computes it.
  - `says counting while a chat changed in the window is not counted yet, and not for an older one`: follow the existing byte-cap test (`stops a pass at its byte cap`, line 197): `counter(h, { passBytes: 3000, sliceBytes: 1000 })` and one `pass()`, so the older chat `B` is not reached. With `B`'s file mtime at `NOW - 10 * HOUR`, a 24-hour timeline says `counting: true`. In a second scratch home, the same setup with `B`'s mtime at `NOW - 30 * HOUR` says `counting: false`.
  - `says counting before the first pass has finished`: `timeline()` on a fresh counter with no pass gives `counting: true`.
  - `adds a not-counted chat to uncounted, its project's included, and to no bucket`: a chat with a record that lacks the expected numbers (as the existing fail-closed test at line 146 writes it), mapped to `kitchen`, gives `uncounted: 1`, `projects.kitchen.uncounted: 1`, every kitchen bucket 0, and `chats: 0`.
  - `keeps a 20-day-old record and not a 32-day-old one (31 days kept)`: records at `NOW - 20 * DAY` and `NOW - 32 * DAY`. `timeline(NOW - 40 * DAY, NOW, DAY, …)` has the first in bucket 20 and nothing at bucket 8.
  - `skips chats projectOf does not name, and counts projects named __proto__ and constructor as own keys`: `S` mapped to `__proto__`, `B` unmapped. `Object.hasOwn(t.projects, '__proto__')` is true, `Object.getPrototypeOf(t.projects) === Object.prototype`, and `t.total` holds only S's tokens. With `S` mapped to `constructor`, `Object.hasOwn(t.projects, 'constructor')` is true.
  - `refuses a window it cannot bucket`: `bucketMs` 0, `endMs <= startMs`, a non-finite value, or more than `TIMELINE_MAX_BUCKETS` buckets each reject with a `RangeError`.
  - `keeps no text and no message id`: `JSON.stringify(await c.timeline(…))` does not match `/SECRET|msg_|claude-x/`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run test/chat-usage.test.ts`
  Expected: the new tests FAIL (`c.timeline is not a function`); the old ones pass.

- [ ] **Step 3: Implement**
  - Set `RECENT_MS = 31 * DAY_MS`. Rewrite the comments that say 8 days or eight days (line 137, line 258, the header) to say 31 days, for Home's 30-day card.
  - In `summary()`, size the seen table from the records inside its own window: count `at >= week` records in a first loop, instead of every kept record. Thirty-one days of records must not grow the summary's scratch tables. The existing summary tests must still pass unchanged.
  - Add `timeline(startMs, endMs, bucketMs, projectOf)` to the returned object. It is `async` and does its work synchronously:
    1. `n = Math.ceil((endMs - startMs) / bucketMs)`. Throw `RangeError` unless all three numbers are finite, `bucketMs > 0`, `endMs > startMs` and `n <= TIMELINE_MAX_BUCKETS`.
    2. Build the projects in a `Map<string, UsageTimelineProject>` (arrays `new Array(n).fill(0)`, created on first use), and return `Object.fromEntries(map)`.
    3. `counting` starts as `lastPassAt === null`.
    4. For each chat that `projectOf` names: if `chat.bad`, then when `chat.mtimeMs >= startMs` add 1 to its project's `uncounted` and the total `uncounted`, and go to the next chat. If `chat.readAt === null && chat.mtimeMs >= startMs`, set `counting = true`. Then, for each recent record with `startMs <= at < endMs`, skip an `(hi, lo)` already seen in this call (the same open-addressing table `summary()` uses, sized from the in-window count). Otherwise add `tokensIn`/`tokensOut` to bucket `Math.floor((at - startMs) / bucketMs)` and to `total`. A chat that added any record counts in `chats`.

- [ ] **Step 4: Run them and see them pass**
  Run: `npx vitest run test/chat-usage.test.ts test/chat-usage-corpus.test.ts` and `npm run typecheck`
  Expected: PASS; typecheck clean.

- [ ] **Step 5: Commit**
  ```bash
  git add src/chat-usage.ts test/chat-usage.test.ts
  git commit -m "Token counter: keep 31 days of records and answer a per-project timeline (#693)" -m "<the two trailer lines>"
  ```

---

### Task 2: The counter thread answers `timeline()`, and the memory is measured

**Files:**
- Modify: `src/chat-usage.ts` (add `timeline` to `ChatUsageCounter`)
- Modify: `src/chat-usage-thread.ts`, `src/chat-usage-worker.ts`
- Modify: `test/usage-bench.ts` (time a 30-day timeline)
- Modify: `docs/architecture/chats.md` ("Token counts": "Where it runs", "Incremental, sliced, capped", "Cost")
- Test: `test/chat-usage-thread.test.ts`
- Check: `test/chat-usage-routes.test.ts` and any other file that builds a `ChatUsageCounter` literal must still type-check (`{ ...counter, pass }` spreads keep `timeline`)

**Interfaces:**
- Consumes: `UsageTimeline` and the counter's `timeline()` from Task 1.
- Produces:
  - `ChatUsageCounter.timeline(startMs: number, endMs: number, bucketMs: number, projectOf: ReadonlyMap<string, string>): Promise<UsageTimeline>` (never rejects on the thread: a failed thread answers the failed timeline below).
  - In `src/chat-usage-thread.ts`:
    ```ts
    export type ToUsageThread =
      | { kind: 'pass'; nowMs: number }
      | { kind: 'timeline'; seq: number; startMs: number; endMs: number; bucketMs: number; projectOf: Array<[string, string]> }
    export type FromUsageThread =
      | { kind: 'pass'; stats: UsagePassStats; chats: Array<[string, ChatUsage]>; summary: ClaudeUsageSummary; work: { passes: number; filesRead: number; bytesRead: number }; counts: UsageCounts }
      | { kind: 'timeline'; seq: number; timeline: UsageTimeline }
    ```

- [ ] **Step 1: Write the failing tests** in `test/chat-usage-thread.test.ts`:
  - `answers a timeline in its own thread with the counter's own buckets`: on the tiny corpus the file's first test already builds, after counting to the end, `await thread.timeline(now - 30 * DAY, now, 2 * HOUR, projectOf)` deep-equals `await createChatUsage({ home, now: () => now }).timeline(…)` after that counter's full count. `projectOf` maps every chat in `expected.chats` to `garden`. The JSON does not match `/SECRET|msg_/`.
  - `answers two timelines at once, each its own`: two calls in parallel with different `bucketMs` (`HOUR`, `DAY`) resolve with `bucketMs` 3600000 and 86400000.
  - In the existing parameterized failure test (line 53, "a thread that … makes every chat and the panel "not counted""), also assert `await counter.timeline(0, DAY, HOUR, new Map())` resolves to `{ startMs: 0, bucketMs: HOUR, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false }`, with `uncounted >= 1`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run test/chat-usage-thread.test.ts`
  Expected: FAIL (`timeline` is missing on the thread).

- [ ] **Step 3: Implement**
  - Worker: dispatch on `kind`. `'pass'` keeps today's reply, now with `kind: 'pass'`. `'timeline'` answers `{ kind: 'timeline', seq, timeline: await counter.timeline(startMs, endMs, bucketMs, new Map(projectOf)) }`. A timeline message that arrives while a pass is running is answered from the state so far; the counter's `counting` covers it.
  - Thread: keep `pendingTimelines: Map<number, (t: UsageTimeline) => void>` and a `seq` counter. `timeline()` starts the worker if needed (`worker ??= start()`) and posts `[...projectOf]`. The message handler routes by `kind`. `fail()` resolves every pending timeline with the failed timeline: `{ startMs, bucketMs, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: Math.max(1, chats.size) }`. After failing, `timeline()` answers that at once.
  - Move `timeline` into `ChatUsageCounter`, with a doc comment: "Per project, tokens in fixed buckets over [startMs, endMs), each message id once across chats; chats projectOf does not name are left out."

- [ ] **Step 4: Run them and see them pass**
  Run: `npx vitest run test/chat-usage-thread.test.ts test/chat-usage-routes.test.ts test/chat-usage.test.ts` and `npm run typecheck`
  Expected: PASS.

- [ ] **Step 5: Add the timeline to the bench.** In `test/usage-bench.ts`, after the "one chat grew" step, map every chat in `expected.chats` to one of the five corpus slugs' names (`garden`, `garden-wt-x`, `studio`, `laptop`, `notes`, by index modulo 5). Then `measure(() => counter.timeline(Date.now() - 30 * DAY, Date.now(), 2 * HOUR, projectOf))`, and print `timeline30d: { wallMs, stallMs, peakRssAboveStartMB, mainHeapPeakMB, buckets: 360, projects: <count>, total }`.

- [ ] **Step 6: Measure on the cost corpus (the spec's memory gate)**
  1. Check free disk: `df -g /private/tmp`. The corpus needs about 7 GB. With under 12 GB free, stop and report.
  2. Build it in a new scratch folder: `npx tsx test/usage-corpus.ts /private/tmp/claude-501/-Users-shariqhirani-Development-a2a-marketplace/61e3bcd7-7579-4181-88ed-100127d10da2/scratchpad/usage-corpus-693-timeline 1` (an empty folder; the script refuses a used one or writes beside it, so create it fresh).
  3. Run the bench twice, with its output going to files in the same scratch folder: `node --expose-gc --import tsx test/usage-bench.ts <corpus dir> > <scratch>/bench-timeline-1.json` (then `-2.json`).
  4. Read `firstCount.peakRssAboveStartMB`, `heldAfterFirstCountMB` and `timeline30d`. The "before" figures are in PR #748's body (`gh pr view 748 --repo shariqh/agent-inbox --json body`): 156 MB / 140 MB peak.
  5. **Gate:** if either run's `firstCount.peakRssAboveStartMB` or `timeline30d.peakRssAboveStartMB` is above 200, STOP. Do not shorten the range, and do not commit Step 7. Report both JSON files to the coordinator. A likely fix to propose (not apply) is storing `Recent.at` as whole seconds in a `Uint32Array`.
  6. When done, move the corpus folder to `~/.Trash` with `mv`.

- [ ] **Step 7: Write it down** in `docs/architecture/chats.md`, "Token counts":
  - "Incremental, sliced, capped": records from the last 31 days (numbers only), for the day windows and Home's card.
  - "Where it runs": the thread also answers a timeline, by message `kind` and `seq`; a failed thread answers it as not counted.
  - "Cost": one line with this run's first-count peak, held memory and the 30-day timeline's time and peak, next to #748's figures. Also the extra bytes a record costs (32 bytes per kept record: 2 × 4 + 3 × 8).
  - Update the `maxIds` comment in `ChatUsageLimits` if the measured bytes per id changed.

- [ ] **Step 8: Commit**
  ```bash
  git add src/chat-usage.ts src/chat-usage-thread.ts src/chat-usage-worker.ts test/chat-usage-thread.test.ts test/usage-bench.ts docs/architecture/chats.md
  git commit -m "Token counter thread: answer the timeline; 31 days measured on the cost corpus (#693)" -m "<the two trailer lines>"
  ```

---

### Task 3: `GET /api/usage?range=24h|7d|30d`

**Files:**
- Modify: `src/viewer.ts` (the `/api/usage` route at lines 1362–1372, near `passBriefly` at line 962)
- Modify: `docs/architecture/chats.md` ("Routes" paragraph; a new short paragraph "Home's card" with the renamed-session caveat)
- Modify: `src/chat-index.ts` (export `claudeProjectOf`)
- Test: `test/chat-usage-routes.test.ts` (new `describe('the timeline on /api/usage (#693, Home's card)')`, reusing `rig()`), `test/chat-index.test.ts`
- Check: `test/remote-routes.test.ts`, `test/remote-guest-scope.test.ts` (unchanged and passing)

**Interfaces:**
- Consumes: `ChatUsageCounter.timeline` (Task 2); `chats.read().chats` (`ChatEntry`: `id`, `tool`, `project`).
- Produces: `export function claudeProjectOf(chats: readonly ChatEntry[]): Map<string, string>` in `src/chat-index.ts` (Claude Code chats only, hidden ones included, `unknown` left out). The reply `{ claude, models, timeline?: UsageTimeline }`. `timeline` is present only with `range`. Ranges are `24h` → 86,400,000 ms / 300,000 ms buckets, `7d` → 604,800,000 / 1,800,000, `30d` → 2,592,000,000 / 7,200,000.

- [ ] **Step 1: Write the failing tests**
  - `adds a timeline for each range, with its bucket size and count`: for `[['24h', 300000, 288], ['7d', 1800000, 336], ['30d', 7200000, 360]]`, `body.timeline.bucketMs` and `body.timeline.projects.garden.in.length` match. `endMs - startMs` is the range within 1 s of `Date.now()`. `Cache-Control` is `no-store`.
  - `puts the garden chat's tokens under garden, and nothing for the Copilot chat`: the `rig()` chat's `total` is `{ in: 5073, out: 165 }` (the worked example). `Object.keys(projects)` is exactly the one project `/api/chats?all=1` gives that Claude Code chat (expected `garden`).
  - `answers 400 for any other range, before anything is counted`: `?range=1d`, `?range=`, `?range=24H` and `?range=__proto__` each give 400 with `{ ok: false, error: 'expected ?range=24h, 7d or 30d' }`, and `passes()` stays 0.
  - `keeps the reply without range exactly as it was`: `Object.keys(body).sort()` is `['claude', 'models']`.
  - In `test/chat-index.test.ts`, `claudeProjectOf maps Claude Code chats to their project and leaves out unknown and Copilot`: from hand-built `ChatEntry` objects (a Claude Code chat on garden, a hidden Claude Code chat on studio, a Claude Code chat on `unknown`, a Copilot chat on kitchen), the result is `new Map([[<garden id>, 'garden'], [<studio id>, 'studio']])`. (A real `unknown` chat is hard to build on disk: the index falls back to the folder slug.)
  - `stays behind the local boundary with a range too`: extend the existing boundary test's path list (line 101) with `/api/usage?range=24h`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run test/chat-usage-routes.test.ts`
  Expected: FAIL (no `timeline`; no 400).

- [ ] **Step 3: Implement** in `src/viewer.ts`:
  - A module-level `const USAGE_RANGES = new Map([['24h', { ms: 86_400_000, bucketMs: 300_000 }], ['7d', { ms: 604_800_000, bucketMs: 1_800_000 }], ['30d', { ms: 2_592_000_000, bucketMs: 7_200_000 }]])`. A `Map`, so `__proto__` is no key.
  - In the route: read `range` first. Any value that `USAGE_RANGES` lacks answers 400 before `passBriefly()`. After today's body is built, with a range, add `timeline: await usage.timeline(at - ms, at, bucketMs, claudeProjectOf(chats.read().chats))`. It uses the full read, hidden chats included, because Find's panel counts them too.
  - Update the route's comment to say what `range` adds.

- [ ] **Step 4: Run them and see them pass**
  Run: `npx vitest run test/chat-usage-routes.test.ts test/chat-index.test.ts test/remote-routes.test.ts test/remote-guest-scope.test.ts` and `npm run typecheck`
  Expected: PASS.

- [ ] **Step 5: Write it down** in `docs/architecture/chats.md`:
  - "Routes": `GET /api/usage?range=24h|7d|30d` adds `timeline` (`startMs`, `bucketMs`, `projects` with `in`/`out`/`uncounted`, `total`, `chats`, `counting`, `uncounted`). Any other `range` is a 400. A chat's project is the index's `project`; `unknown` is left out.
  - A short paragraph "Home's card": the card's ranges roll back from now, while Find's are calendar windows. A session renamed with `register({ project })` or `--project` draws a lane whose chats count under the inferred name, so that lane shows `—`. This is accepted; linking chats to sessions is a later change.

- [ ] **Step 6: Commit**
  ```bash
  git add src/viewer.ts src/chat-index.ts test/chat-usage-routes.test.ts test/chat-index.test.ts docs/architecture/chats.md
  git commit -m "/api/usage?range=24h|7d|30d: tokens per project in time buckets for Home's card (#693)" -m "<the two trailer lines>"
  ```

---

### Task 4: The card's pure model (`public/dash-tokens.js`)

**Files:**
- Create: `public/dash-tokens.js` (pure: no DOM, no clock, no fetch)
- Modify: `public/usage.js` (add `splitText`)
- Modify: `public/app.js` (delete `formatDuration` at lines 3680–3686; import it from `/dash-tokens.js`)
- Test: `test/dash-tokens.test.ts` (new, node), `test/usage-model.test.ts` (add `splitText`)

**Interfaces:**
- Consumes: `formatTokens`, `OUT_MAY_BE_LOW` (`public/usage.js`); the reply shape from Task 3.
- Produces (`public/dash-tokens.js`; `Tool = 'claude-code'|'copilot'|'opencode'|'other'`; `Mode = 'hidden'|'off'|'counting'|'uncounted'|'ready'`; `Figure = { kind: 'hidden'|'off'|'counting'|'uncounted'|'none' } | { kind: 'tokens', in: number, out: number }`):
  ```js
  export const RANGE_KEYS            // Map: 86400000 → '24h', 604800000 → '7d', 2592000000 → '30d'
  export const TOOL_LABELS           // { 'claude-code': 'Claude Code', copilot: 'Copilot', opencode: 'OpenCode', other: 'Other' }
  export function formatDuration(ms)                 // moved unchanged from app.js
  export function toolOf(agent)                      // 'claude-code' | 'claude' → 'claude-code'; 'copilot'; 'opencode'; anything else → 'other'
  export function agentTime(spans, startMs, endMs)   // → { totalMs, byTool: Map<Tool, ms>, byProject: Map<project, { tools: Map<Tool, ms>, chats: number }> }
  export function readTimelineBody(body)             // → Timeline | null
  //   Timeline = { startMs, bucketMs, buckets, projects: Map<string, { in: number[], out: number[], uncounted: number }>, chats, counting, uncounted }
  export function bucketSum(timeline, project, fromMs = -Infinity, toMs = Infinity)  // → { in, out } | null
  export function tokenMode({ owner, on, timeline, failed })                        // → Mode
  export function figureFor({ mode, timeline, project, tools, fromMs, toMs })       // → Figure
  export function totalFigure({ mode, timeline, byProject })                        // → { figure: Figure | null, uncounted: number }
  export function sumText(figure)                    // → ' of agent time…'
  export function toolsLine({ byTool, figure, uncounted, mode })  // → Array<{ name: string, rest: string }>
  export function laneTail(workMs, figure)
  export function laneSentence({ project, workMs, chats, tools, figure })
  export function blockTip({ from, to, ms, figure, tools })       // from/to are already formatted; to is 'now' for a running block
  export function tipPlacement({ bar, card, tip, pointerX, gap = 6, inset = 8 })  // rects { left, top, right, bottom, width, height } → { left, top } in card coordinates
  ```
  `public/usage.js`: `export function splitText(span)` → `'170k in · 12k out, may be low'` (no `, may be low` when `OUT_MAY_BE_LOW` is false).

- [ ] **Step 1: Write the failing tests** in `test/dash-tokens.test.ts` (node environment), with `const H = 3_600_000, M = 60_000`. Spans are `{ session, project, agent, started_at, ended_at, effective_ended_at }`, as `/api/activity/history` sends them.
  - `formatDuration`: `0` → `0m`, `65 * M` → `1h 5m`, `2 * H` → `2h` (the app's existing outputs).
  - `toolOf`: `claude-code` and `claude` → `claude-code`, `copilot`, `opencode`, `gemini` → `other`.
  - `agentTime clips to the range and adds up chats working at once`: three `claude-code` spans of 1 h each on garden at the same hour, plus one span starting 1 h before `startMs`, which counts only its in-range part. Expect `byTool.get('claude-code')` to be 3 h plus that part, `byProject.get('garden').chats` 4, a live span (no end of either kind) counted to `endMs`, and `totalMs` equal to the sum over tools. A span with no `project` is skipped, as `buildRibbon` skips it.
  - `readTimelineBody` accepts the Task 3 reply's `timeline` and gives `projects` as a `Map`. It returns null for: no `timeline`; `bucketMs` ≤ 0; arrays of unequal length or longer than 1000; a negative or non-finite count; `counting` not a boolean. Review Focus 2: a body parsed from `'{"timeline":{…,"projects":{"__proto__":{"in":[1],"out":[2],"uncounted":0},"constructor":{…}}}}'` gives a Map with both keys, and `bucketSum(t, 'toString')` is null.
  - `bucketSum uses each bucket's midpoint`: with `startMs = 0`, `bucketMs = 10`, garden `in: [1, 2, 4, 8]`, `out: [0, 0, 0, 1]`. The window is first clipped to `[0, 40)`; a window that clips to nothing sums to `{ in: 0, out: 0 }`. `(0, 40)` → `{ in: 15, out: 1 }`. `(5, 25)` → buckets 0 and 1 (midpoints 5 and 15) → `{ in: 3, out: 0 }`. `(16, 19)` holds no midpoint, so it takes the bucket holding its own midpoint (bucket 1) → `{ in: 2, out: 0 }`. `(38, 99)` clips to `(38, 40)`, which holds no midpoint, so it takes bucket 3 → `{ in: 8, out: 1 }`. `(50, 60)` → `{ in: 0, out: 0 }`. No arguments sums everything. An unknown project → null.
  - `tokenMode`: `owner: false` → `hidden`; `on: false` → `off`; no timeline and not failed → `counting`; no timeline and failed → `uncounted`; `timeline.counting` → `counting`; `chats: 0, uncounted: 2` → `uncounted`; otherwise `ready`. Review Focus 5: the failed thread's timeline from Task 2 gives `uncounted`, and `laneTail(30 * M, figureFor(…))` is `30m · not counted`, never `0` or `no tokens counted`.
  - `figureFor`: a lane with no Claude Code time → `{ kind: 'none' }` in `ready`, `counting` and `uncounted` modes, and `{ kind: 'off' }` / `{ kind: 'hidden' }` in those modes. A lane with Claude Code time and a zero sum → `none`; a nonzero sum → `tokens`.
  - `totalFigure` sums only projects with Claude Code time and adds their `uncounted`. With no such project, `figure` is null.
  - Every string in the "Exact copy" table, one `it` per row: `sumText` (5 cases), `toolsLine` (all four tools in order, a tool with 0 ms left out, `· 2 chats not counted` and `· 1 chat not counted` only in `ready`, `off` mode with times only), `laneTail` (5 cases), `laneSentence` (the eight sentences in the table, plus `counting…`, `not counted`, `no tokens counted`, an `Other`-only lane with no suffix, and `off` with no suffix), `blockTip` (tokens, `now`, `no tokens counted`, the Copilot lane's wording, `counting…`, `off` with times and length only). Use `formatTokens` figures that give the table's numbers, e.g. `{ in: 1_100_000, out: 40_000 }` for `1.1M` / `40k` / `1.1M in · 40k out, may be low`.
  - `tipPlacement`: card `{ left: 100, top: 50, width: 400, right: 500 }`, tip `{ width: 200, height: 30 }`. A bar at `top: 150, bottom: 164` with `pointerX: 300` gives `{ left: 100, top: 64 }` (centred on the pointer, above the bar with a 6 px gap). `pointerX: 480` clamps `left` to `192`, and `pointerX: 105` clamps it to `8`. A bar at `top: 60, bottom: 74` (no room above) puts the tip below: `top: 30` (74 − 50 + 6). For every case, `[top, top + height]` does not overlap `[bar.top - card.top, bar.bottom - card.top]`. A tip wider than the card minus the insets gets `left: 8`.
  - In `test/usage-model.test.ts`: `splitText({ in: 170_000, out: 12_000 })` is `170k in · 12k out, may be low`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run test/dash-tokens.test.ts test/usage-model.test.ts`
  Expected: FAIL (module not found; `splitText` missing).

- [ ] **Step 3: Implement** `public/dash-tokens.js` and `splitText`. Import `formatTokens`, `splitText` and `OUT_MAY_BE_LOW` from `./usage.js` (relative, as `public/chats-view.js` does). `agentTime` clips exactly as `buildRibbon` does (`public/ribbon.js` lines 33–50: `isLive`, `spanEnd`). Write `plural` locally (`1 chat`, `3 chats`). Move `formatDuration` here unchanged, and change `public/app.js` to `import { formatDuration } from '/dash-tokens.js'`.

- [ ] **Step 4: Run them and see them pass**
  Run: `npx vitest run test/dash-tokens.test.ts test/usage-model.test.ts test/dom/dashboard.test.ts` and `npm run typecheck`
  Expected: PASS. `dashboard.test.ts` proves the move of `formatDuration` broke nothing.

- [ ] **Step 5: Commit**
  ```bash
  git add public/dash-tokens.js public/usage.js public/app.js test/dash-tokens.test.ts test/usage-model.test.ts
  git commit -m "Home's card: the pure model for agent time and tokens per project and tool (#693)" -m "<the two trailer lines>"
  ```

---

### Task 5: When the card reads `/api/usage?range=` (`public/dash-usage.js`)

**Files:**
- Create: `public/dash-usage.js`
- Test: `test/dash-usage.test.ts` (new, node, `vi.useFakeTimers()`)

**Interfaces:**
- Consumes: `readTimelineBody` (Task 4).
- Produces:
  ```js
  export const COUNTING_EVERY_MS = 5_000
  export const COUNTING_FOR_MS = 120_000
  export const REFRESH_EVERY_MS = 60_000
  /**
   * wanted(): '24h' | '7d' | '30d' | null. Null when the card is not shown, the page is hidden,
   * counting is off or the page is a guest's.
   * changed(): a reply landed (the page repaints through renderIfIdle).
   */
  export function createDashUsage({ fetch, now, setTimeout, clearTimeout, wanted, changed })
  // → { poke(): void, view(key): { timeline: Timeline | null, failed: boolean }, state(): number, reset(): void }
  ```

- [ ] **Step 1: Write the failing tests** with a fake `fetch` that records URLs and resolves replies the test controls, and `now: () => Date.now()` under fake timers:
  - `reads once when the card first wants a range, and a repaint reads nothing more`: `poke()` three times → one read of `/api/usage?range=24h` with `{ cache: 'no-store' }`. After the reply, `view('24h').timeline` is set, `state()` went up by 1 and `changed` was called once.
  - `reads every 5 s while the reply says counting, for at most 2 minutes, then once a minute`: every reply has `counting: true`. Advance 5 s at a time: reads at 0, 5, 10 … up to 120 s (each read's reply resolved before the next tick), then the next read at 60 s after the last.
  - `reads once a minute once counting is done`: after a `counting: false` reply, `advanceTimersByTime(59_999)` → no read; `+1` → one read.
  - `reads nothing while nothing wants it, and the timer stops`: `wanted` returns null → `poke()` reads nothing, and an already-armed timer fires without reading and arms nothing new (`vi.getTimerCount()` 0).
  - `keeps a reply to its own range` (Review Focus 1): poke with `24h`, then switch `wanted` to `7d` and poke (a second read starts). Resolve the 24h reply last. `view('7d').timeline` is null until the 7d reply lands, and `view('24h')` holds the 24h reply.
  - `uses a range's cached reply when the range comes back within a minute`: 24h → 7d → 24h within 10 s makes two reads, not three.
  - `reset drops replies, timers and a read in flight` (Review Focus 4): after `reset()`, a reply that resolves for the earlier read is not stored, `view('24h')` is `{ timeline: null, failed: false }`, and the next `poke()` reads at once.
  - `a failed read says failed for its range and is tried again after a minute`: `fetch` rejects (and, separately, answers 500, and answers a body `readTimelineBody` refuses) → `view('24h').failed` is true and `timeline` null. The next read comes 60 s later. A later good reply clears `failed`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run test/dash-usage.test.ts`
  Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `createDashUsage`:
  - One entry per range key: `{ reply, failed, at, inflight, firstAt }`; a `generation` number that `reset()` bumps, so late replies are dropped; one timer.
  - `poke()`: `key = wanted()`. With null, clear the timer and stop. If the entry is in flight, stop. A read is due when the entry has never been read, or `now() - at >= interval`. The interval is `COUNTING_EVERY_MS` while `reply?.counting && now() - firstAt < COUNTING_FOR_MS`, otherwise `REFRESH_EVERY_MS`. `firstAt` is set at the range's first read since the last `reset()`. When not due, re-arm the one timer for the time left, calling `poke`.
  - On a reply of the current generation: store `readTimelineBody(body)` (null → `failed`), set `at`, bump the version, call `changed()`, then `poke()` to arm the next timer.

- [ ] **Step 4: Run them and see them pass**
  Run: `npx vitest run test/dash-usage.test.ts` and `npm run typecheck`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add public/dash-usage.js test/dash-usage.test.ts
  git commit -m "Home's card: read /api/usage?range= once per range, again while counting, then once a minute (#693)" -m "<the two trailer lines>"
  ```

---

### Task 6: The card shows agent time and tokens

**Files:**
- Modify: `public/app.js`: `dashRibbonEl` (line 3732), `renderDashRibbon` (line 3763), `updateRibbonLane` (line 3836), `frameInputs` (line 4240), `renderTokenSettings` (line 14104), and a new `ownerPage()` beside `sharedFilesReadable` (line 7645)
- Modify: `public/style.css`, at the `.dash-ribbon*` rules (lines 1853–1893), the `.dash-ribbon-lane` line inside `@media (max-width: 1279px)` (about line 2513), and a new `@container dash-activity (max-width: 520px)` block. Take all of these from `git show 5d51c84b -- public/style.css`, with the tail column widened (Ruling 7).
- Modify: `docs/architecture/viewer-dashboard-and-shell.md` (the ribbon paragraph, line 637: it now also reads `/api/usage?range=`, with when and why)
- Test: `test/dom/dashboard-hours-tokens.test.ts` (new, jsdom), `test/dashboard-hours-tokens-style.test.ts` (new, node)
- Update expectations (by design, not regressions): `test/dom/dashboard.test.ts:92` (the lane aria-label now starts with the sentence); `test/dom/chats-usage.test.ts:71` and `test/dom/chats-continue.test.ts:529` (their read filters must leave out the card's `/api/usage?range=` reads: match `url === '/api/usage'` or `url.startsWith('/api/usage?')` with a `range` exclusion, not `startsWith('/api/usage')`)
- Check unchanged: `test/dom/dashboard-ribbon.test.ts` (the ten-poll-reads tests at lines 361 and 583 must still pass with no edit: the card's read happens at mount and range change, never in a poll tick under a minute), `test/motion-css.test.ts`, `test/find-style.test.ts`, `test/press-style.test.ts`, `test/agent-cards-narrow-tab.test.ts`

**Interfaces:**
- Consumes: everything in Task 4's `public/dash-tokens.js`; `createDashUsage` (Task 5); `openSettingsGroup('general')`; `countTokensOn(localStorage)`; `guestHub()`, `versionSettled`, `hubMode.local()`.
- Produces (used by Task 7):
  - `ownerPage()`: `!guestHub() && (versionSettled || hubMode.local())`.
  - A module-level `dashTokens` holding the last paint's `{ mode, timeline, byProject }`, which the tooltip reads.
  - DOM: `.dash-ribbon-sum` in `.dashboard-activity-total`; `.dash-ribbon-tools` with `.dash-ribbon-tool` > `.dash-ribbon-tool-name`; `.dash-ribbon-tokens-off` > `button.dash-ribbon-settings.chats-usage-settings`; `.dash-ribbon-tail` as each lane's last child.

- [ ] **Step 1: Write the failing DOM tests** in `test/dom/dashboard-hours-tokens.test.ts`:
  - Use the harness (`bootApp`, `freshDb`, `pollTick`, `settle`, `useDomTest`, `T0`), `upsertActivity`/`endActivity` spans as `test/dom/dashboard-ribbon.test.ts`'s `span()` does with an `agent` field, and `interceptFetch` that answers `/api/usage?range=…` with a made-up body. Write a helper `timelineBody({ startMs, bucketMs, buckets, projects: { garden: [[msFromStart, in, out], …] }, counting = false, chats = 1, uncounted = 0 })` that builds the Task 3 reply.
  - Fixtures: garden with three overlapping `claude-code` sessions and one `copilot` session; kitchen `copilot` only; greenhouse `opencode` only; studio `gemini` (Other).
  1. `says what the total is and lists each tool with time, in order`: `.dashboard-activity-total` text is `<time> of agent time · <n> tokens`, and the `.dash-ribbon-tool` texts are in the order Claude Code, Copilot, OpenCode, Other, each in the table's wording.
  2. `ends each lane with its time and tokens`: each `.dash-ribbon-lane`'s last child is `.dash-ribbon-tail`. garden's reads `<time> · <tokens>`; kitchen's and greenhouse's read `<time> · —`.
  3. `gives each lane the full sentence as its title and the start of its aria-label`: garden's `title` is the sentence with `; Copilot's <time> not counted`, and `aria-label` starts with that `title` and then `, working now` or the asks part, as today. kitchen's ends `· Copilot: tokens not counted yet` and greenhouse's `· OpenCode: no token counts`.
  4. `says counting… until the reply comes`: hold the reply (a promise the test resolves) → total, Claude Code entry and garden's tail say `counting…`, and the hours show. Resolve with `counting: true` → still `counting…`. A later reply with `counting: false` (after `advanceTimersByTimeAsync(5_000)`) → figures.
  5. `says 2 chats not counted on Claude Code, and not counted instead of 0`: `projects.garden.uncounted: 2` → `· 2 chats not counted`. A body with `chats: 0, uncounted: 1` → `not counted` in the total, tools and tail.
  6. `with counting off, reads nothing and offers Settings at the switch`: `localStorage.setItem('agent-inbox-count-tokens', 'false')` before boot. No read starts with `/api/usage`. The total is `<time> of agent time`, tails have no `·`, and the tools line ends `Tokens off · Turn on in Settings`. Clicking the button opens Settings → General, and `document.activeElement` is `.count-tokens-toggle`.
  7. `reads at once when counting is turned on in Settings, and stops when it is turned off` (Review Focus 4): boot with counting off, open Settings, toggle `.count-tokens-toggle` on and close Settings → exactly one `/api/usage?range=24h` read at the next paint (none while Settings is open), and `counting…` until it answers. Toggle it off the same way → no read across `advanceTimersByTimeAsync(5 * 60_000)` with `pollTick()`s.
  8. `follows the range menu`: picking 7 days reads `/api/usage?range=7d` and shows that reply's figures. Picking 24 hours again within a minute reads nothing new.
  9. `follows the project and agent filters`: `#agentSelect` set to `copilot` → no `tokens` in the total and no Claude Code entry. The project filter on kitchen → only kitchen's figures (use the project filter the way `test/dom/dashboard.test.ts` sets it).
  10. `a guest's page never reads /api/usage and shows hours only`: boot as `test/dom/guest-hub.test.ts`'s `bootGuest` does (a scoped `createViewer`), with spans in a shared project. No read starts with `/api/usage`, there is no `Tokens off` entry, and tails are times only.
  11. `counts through the real route on a scratch home`: pass `viewer: { agentHome: home, chatUsage: createChatUsage({ home }) }` (the harness spreads it after its own). Write one transcript whose user record's `cwd` is `<home>/garden` (create the folder), with two assistant records at `T0 - 20 min` and `T0 - 10 min`, and a `claude-code` span on `garden`. garden's tail shows those tokens via `formatTokens`.
- [ ] **Step 2: Write the failing style tests** in `test/dashboard-hours-tokens-style.test.ts` (pinned on the stylesheet source, as `test/chats-style.test.ts` does):
  - exactly one `@media (max-width|min-width` rule (`[...css.matchAll(/@media \((?:max|min)-width/g)]` has length 1);
  - no rule whose selector contains `dash-ribbon` or `dashboard-activity` declares `order`;
  - `.dashboard-activity` declares `container: dash-activity / inline-size` and `position: relative`;
  - `.dash-ribbon-lane` declares a three-column grid ending in `var(--dash-tail)`, with `grid-template-areas: "name track tail"`;
  - `.dash-ribbon-tail` has `text-align: right` and `font-variant-numeric: tabular-nums`;
  - `.dash-ribbon-axis` reserves the tail column on its right (its `padding-right` names `--dash-tail` or the same width);
  - `@container dash-activity (max-width: 520px)` sets `.dash-ribbon-lane` to `grid-template-areas: "name tail" "track track"` and `.dash-ribbon-tools` to `flex-direction: column`.
- [ ] **Step 3: Run them and see them fail**
  Run: `npx vitest run test/dom/dashboard-hours-tokens.test.ts test/dashboard-hours-tokens-style.test.ts`
  Expected: FAIL.
- [ ] **Step 4: Implement**
  - `const dashUsage = createDashUsage({ fetch: (u, i) => fetch(u, i), now: Date.now, setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t), wanted: dashUsageWanted, changed: () => renderIfIdle() })`. `dashUsageWanted()` returns `RANGE_KEYS.get(dashboardRangeMs)` when `activeTab === 'dashboard' && !settingsOpen() && document.visibilityState !== 'hidden' && countTokensOn(localStorage) && ownerPage()`, else null.
  - Add `dashUsage.state()` to `frameInputs()`. In `renderTokenSettings`' change listener, call `dashUsage.reset()` beside `chatsView.countingChanged()`.
  - `dashRibbonEl`: the spike's markup (`.dash-ribbon-sum`, `.dash-ribbon-tools`, the lane's `.dash-ribbon-tail`).
  - `renderDashRibbon`: call `dashUsage.poke()`, then compute `times = agentTime(lensSpans or [], startMs, endMs)`, `mode = tokenMode({ owner: ownerPage(), on: countTokensOn(localStorage), ...dashUsage.view(key) })`, `totalFigure`, and write the total, the tools line and each lane. Redraw the tools line only when its words change (the spike's `dataset.says` key), so the Settings button keeps its node and focus. The button's handler is `openSettingsGroup('general')`, then focus `.count-tokens-toggle` and `scrollIntoView({ block: 'nearest' })`. Hide `.dash-ribbon-tools` with the empty and error states, like the total.
  - `updateRibbonLane(el, lane, use, mode, timeline)`: the tail through `laneTail`; `title` through `laneSentence`; the aria-label is that sentence followed by today's `working now`, asks and outcomes parts. Write in place with `setText`/`setAttr`.
  - CSS from the spike, with `--dash-tail` widened (Ruling 7), `position: relative` on `.dashboard-activity`, and the spike's "SPIKE" comments rewritten as ordinary comments.
  - Docs: in `viewer-dashboard-and-shell.md`, change "read only what the poll already reads" to say the card also reads `/api/usage?range=` once per range (and when). Name `public/dash-tokens.js` and `public/dash-usage.js`.
- [ ] **Step 5: Run them and see them pass**
  Run: `npx vitest run test/dom/dashboard-hours-tokens.test.ts test/dashboard-hours-tokens-style.test.ts test/dom/dashboard.test.ts test/dom/dashboard-ribbon.test.ts test/dom/chats-usage.test.ts test/dom/chats-continue.test.ts test/dom/guest-hub.test.ts test/motion-css.test.ts test/find-style.test.ts test/press-style.test.ts test/agent-cards-narrow-tab.test.ts` and `npm run typecheck`
  Expected: PASS. The only edits to existing tests are the three named under Files.
- [ ] **Step 6: Commit**
  ```bash
  git add public/app.js public/style.css docs/architecture/viewer-dashboard-and-shell.md test/dom/dashboard-hours-tokens.test.ts test/dashboard-hours-tokens-style.test.ts test/dom/dashboard.test.ts test/dom/chats-usage.test.ts test/dom/chats-continue.test.ts
  git commit -m "Home's card: agent time and tokens in the total, per tool and per project lane (#693)" -m "<the two trailer lines>"
  ```

---

### Task 7: The block tooltip

**Files:**
- Modify: `public/app.js` (`dashRibbonEl`, `updateRibbonLane`'s bar loop at lines 3858–3862, `renderDashRibbon`)
- Modify: `public/style.css` (`.dash-ribbon-tip`)
- Modify: `docs/architecture/viewer-dashboard-and-shell.md` (the ribbon paragraph: "tooltips are written in place" now means the bars' data attributes; the instant tooltip, its events and its placement)
- Test: `test/dom/dashboard-hours-tokens.test.ts` (new `describe('the block tooltip')`), `test/dashboard-hours-tokens-style.test.ts`
- Update by design: `test/dom/conditional-history.test.ts:23` (its geometry fingerprint reads `bar.title`; read `bar.dataset.from` and `bar.dataset.to` instead)

**Interfaces:**
- Consumes: `blockTip`, `figureFor`, `tipPlacement` (Task 4); `dashTokens` and `ribbonTime` (Task 6 / existing).
- Produces: one `div.dash-ribbon-tip[role="tooltip"][hidden]` per card; bars carry `data-from`, `data-to` (ISO) and `data-live="1"` for a running bar, and no `title`.

- [ ] **Step 1: Write the failing tests**
  - `shows a block's own times, length and tokens on the first pointerenter, with no delay`: `bar.dispatchEvent(new PointerEvent('pointerenter', { clientX, clientY, pointerType: 'mouse' }))` on garden's first bar. The tip is not hidden, with no timer advanced, and its text equals `blockTip(…)` for that bar's `data-from`/`data-to` and the buckets under it (pick fixture buckets so the bar's sum is distinct from the lane's).
  - `says now for a running block`: the live bar's tip contains `–now ·`.
  - `hides on pointerleave and on Escape`: `pointerleave` (mouse) → hidden. Show again, then `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))` → hidden.
  - `on touch, a tap shows it and a tap elsewhere hides it`: `pointerenter` + `pointerdown` + `pointerup` + `pointerleave` with `pointerType: 'touch'` on a bar → shown. A `pointerdown` (touch) on `document.body` → hidden.
  - `uses the lane's wording on a lane without Claude Code time`: kitchen's bar tip ends `· Copilot: tokens not counted yet`.
  - `keeps blocks out of the tab order and drops the browser's own tooltip`: no `.dash-ribbon-bar` has `tabindex` or `title`.
  - `hides when a poll rebuilds the lane under it` (Review Focus 3): show garden's tip, then add a span that changes garden's bar count, then `pollTick()` → the tip is hidden. With a poll that changes nothing, the tip stays shown with the same text.
  - Style: `.dash-ribbon-tip` declares `position: absolute`, `pointer-events: none` and a `max-width` within the card; `.dash-ribbon-bar` has no `transition`.
- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run test/dom/dashboard-hours-tokens.test.ts test/dashboard-hours-tokens-style.test.ts`
  Expected: the new tests FAIL.
- [ ] **Step 3: Implement**
  - In `dashRibbonEl`, append the tip. Add one capture-phase `pointerenter` and one capture-phase `pointerleave` listener on the panel, acting only when `event.target.closest('.dash-ribbon-bar')` (Ruling 5). Add a `pointermove` on `.dash-ribbon` that moves a shown mouse tip, a document `pointerdown` (capture) that hides a touch tip when the press is outside its bar, and a document `keydown` that hides on Escape. A `pointerleave` with `pointerType === 'touch'` is ignored.
  - Show: the text is `blockTip({ from: ribbonTime(from), to: live ? 'now' : ribbonTime(to), ms: to - from, figure: figureFor({ …dashTokens, project, tools, fromMs, toMs }), tools })`. Set `hidden = false` first so its size can be read, then position with `tipPlacement` from `getBoundingClientRect()` of the bar, the card and the tip.
  - In `updateRibbonLane`, write `data-from`, `data-to` and `data-live` with `setAttr` in place of `title`, and remove `title`.
  - At the end of `renderDashRibbon`: if the tip is shown and its bar is no longer connected, hide it; otherwise rewrite its text.
  - CSS: `.dash-ribbon-tip { position: absolute; z-index: …; pointer-events: none; max-width: calc(100% - 16px); … }`, in the app's surface and text colours for light and dark. No `transition` or `animation`. The existing `.dashboard-activity [hidden] { display: none; }` covers `hidden`.
- [ ] **Step 4: Run them and see them pass**
  Run: `npx vitest run test/dom/dashboard-hours-tokens.test.ts test/dashboard-hours-tokens-style.test.ts test/dom/dashboard-ribbon.test.ts test/dom/conditional-history.test.ts test/dom/dashboard.test.ts test/motion-css.test.ts` and `npm run typecheck`
  Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add public/app.js public/style.css docs/architecture/viewer-dashboard-and-shell.md test/dom/dashboard-hours-tokens.test.ts test/dashboard-hours-tokens-style.test.ts test/dom/conditional-history.test.ts
  git commit -m "Home's card: an instant tooltip with each block's time and tokens (#693)" -m "<the two trailer lines>"
  ```

---

### Task 8: Pictures of the real build (no code)

The owner sees these before any version is cut. This task commits nothing.

**Files:** none in the repository. Everything goes in `R=/private/tmp/claude-501/-Users-shariqhirani-Development-a2a-marketplace/61e3bcd7-7579-4181-88ed-100127d10da2/scratchpad/dashboard-build-pics`.

**Reference rig:** `/private/tmp/claude-501/-Users-shariqhirani-Development-a2a-marketplace/61e3bcd7-7579-4181-88ed-100127d10da2/scratchpad/dashboard-pics/rig/` (`up.mjs`, `cdp.mjs`, `make-data.mjs`, `pics.mjs`, `press.mjs`). Copy it to `$R/rig/`; do not edit the old one. Drop `pics.mjs`'s `Fetch` handler for `/api/usage/projects`: the real build serves real counts.

- [ ] **Step 1: Build.** In the worktree, `npm run build`, with output to `$R/build.log`. Expected: exit 0.
- [ ] **Step 2: Start the viewer and headless Chrome on new ports.** In `$R/rig/cdp.mjs` and `up.mjs`, change `PORT` to 4975 and `CDP` to 4976 (the earlier rig's processes may still hold 4971/4972). Run `R=$R WT=/Users/shariqhirani/Development/agent-inbox-wt-dash node $R/rig/up.mjs`. It starts the viewer with `HOME=$R/home`, a scratch DB and runtime root, and records both pids in `$R/pids.json`. The viewer's counter therefore reads only `$R/home/.claude`, never the real one.
- [ ] **Step 3: Made-up data.**
  - `node $R/rig/make-data.mjs <worktree> $R/data/inbox.db` (the spans: garden three parallel Claude Code chats, kitchen Claude Code + Copilot, orchard Claude Code, greenhouse OpenCode, seed-library Copilot, plus the older 7-day spans).
  - Write `$R/rig/make-transcripts.mjs`. It refuses any home path outside `/scratchpad/`, and writes Claude Code transcripts to `$R/home/.claude/projects/-dev-<project>/<uuid>.jsonl`. Each has a first user record with `cwd: $R/home/dev/<project>` (create those folders, not git repositories, so the project is the folder name), and assistant records every 5 minutes inside each Claude Code span (input about 12k, cache read about 30k, output about 400, varied). Add one `/branch` copy in garden that repeats ten of another garden chat's message ids, and one kitchen chat in the range with an assistant record that lacks `output_tokens` (so `· 1 chat not counted` shows).
  - Expected: `curl -s 'http://127.0.0.1:4975/api/usage?range=24h'` shows `timeline.projects` with garden, kitchen and orchard, `uncounted: 1` and `counting: false` (call it twice if the first answers `counting: true`).
- [ ] **Step 4: Pictures.** Adapt `pics.mjs`. Every press and hover is a real input event through `Input.dispatchMouseEvent` (`mouseMoved`, `mousePressed`, `mouseReleased`), never `element.click()`. For the range menu, focus it with a real click, then `Input.dispatchKeyEvent` ArrowDown/Enter. If headless Chrome on macOS opens a popup that the keys cannot drive, set the value and dispatch `change`, and say so in the report: the menu is not under test. Run the geometry check (`geom()`) for every shot, and save its JSON lines to `$R/geometry.log`. Shots (`<n>-<name>.png` in `$R/`):
  1. `1-24h-wide-light` (1440×900), `2-24h-wide-dark`
  2. `3-24h-phone-light` (390×844, mobile), `4-24h-phone-dark`
  3. `5-7d-wide-light`, `6-7d-phone-light`
  4. `7-tokens-off-wide-light`, then a real click on `Turn on in Settings` and `8-tokens-off-settings-switch` (Settings → General open with the switch focused)
  5. `9-counting-wide-light`: `Fetch.enable` for `*api/usage?range=*`, reload, screenshot while the request is paused (the page shows `counting…`), then `Fetch.continueRequest`
  6. `10-tooltip-wide-light` and `11-tooltip-wide-dark`: a `mouseMoved` to the centre of garden's widest bar, then the screenshot. Also hover a kitchen bar for `12-tooltip-copilot-lane-wide-light`.
  7. `13-tooltip-phone-light`: `Emulation.setTouchEmulationEnabled({ enabled: true })`, then `Input.dispatchTouchEvent` `touchStart`/`touchEnd` on a garden bar, then the screenshot.
- [ ] **Step 5: Check the pictures yourself.** Open each PNG with the Read tool. Check against `geometry.log`: no horizontal overflow; one right edge for all tails (wide); the tooltip inside the card and not over its bar; nothing clipped except by design. Check the words against the "Exact copy" table. A defect is reported, not fixed in this task.
- [ ] **Step 6: Stop the processes.** For each pid in `$R/pids.json`, run `ps -o pid=,command= -p <pid>`. Only if the command is the viewer (`dist/viewer-server.js`) or the headless Chrome with `--user-data-dir=$R/chrome-profile`, `kill <pid>`.
- [ ] **Step 7: Report** the list of PNG paths (absolute), the geometry log path, any defect seen, and the range-menu note if the fallback was used.

---

## Self-review notes

- Spec coverage: points 1–8 → Tasks 4 and 6 (1, 2, 3, 4, 6, 7, 8) and 7 (5). Counter, worker and 31 days → Tasks 1 and 2. Route → Task 3. Page reading rules → Task 5. Tests list: counter (Task 1), route (Task 3), page (Tasks 6, 7), style (Tasks 6, 7), pictures (Task 8). The memory gate → Task 2, Step 6. The renamed-session caveat → Task 3, Step 5. Calls 1–7: filters (Task 6, test 9), `chats not counted` / `not counted` (Tasks 4, 6), 5 s / 2 min / 1 min (Task 5), `—` for a renamed lane (Task 3 docs), `may be low` (Task 4), `Other` (Tasks 4, 6), rolling ranges (Task 3).
- Names used across tasks: `timeline`, `UsageTimeline`, `TIMELINE_MAX_BUCKETS`, `readTimelineBody`, `bucketSum`, `tokenMode`, `figureFor`, `totalFigure`, `createDashUsage`, `ownerPage`, `dashTokens`, `.dash-ribbon-tip`.
