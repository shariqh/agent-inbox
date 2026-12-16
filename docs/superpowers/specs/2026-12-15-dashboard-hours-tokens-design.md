# Agent time and tokens on Home's activity card (#693)

Status: approved by the owner on 2026-12-15 from pictures of a throwaway build (commit `5d51c84b`, branch `spike/dashboard-hours-tokens`, not merged), with one addition: hovering a block shows at once how many tokens that block used. Pictures from the real build go to the owner before any release.

## Intent

The owner wants Home's timeline to answer "how much time and how many tokens went into my agents, per project and per tool", for the range the card already shows (24 hours, 7 days or 30 days). They chose "each project, with each tool's total" over a per-agent view. Release 1 of #693 (`docs/superpowers/specs/2026-12-14-token-usage-design.md`, built in #748) already counts Claude Code tokens per chat, but only shows them in Find's Chats list. This puts them where the owner looks.

## What the person sees

On Home's activity card ("Today", "Last 7 days", "Last 30 days"):

1. **Total line.** The big number says what it is: `7h 42m of agent time · 2.2M tokens`. Agent time adds up chats working at the same time, as the lanes already do (`lane.workMs`): three chats for an hour is three hours.
2. **Tools line**, under the total. Each tool with time in the range, in this order: `Claude Code 5h 47m · 2.2M tokens`, `Copilot 1h 35m · tokens not counted yet`, `OpenCode 20m · no token counts`. A tool with no time in the range is left out.
3. **Lane tail.** Each project lane ends with its time and tokens, right-aligned in one column: `3h 12m · 1.2M`. A lane with no counted tokens shows `30m · —`.
4. **Lane hover.** The lane's title, and the start of its aria-label, is the full sentence: `garden: 3h 12m of agent time over 3 chats · 1.2M tokens (1.1M in · 40k out)`. A lane with Claude Code and Copilot time adds `; Copilot's 1h 5m not counted`. A Copilot-only lane ends `· Copilot: tokens not counted yet`, an OpenCode-only lane `· OpenCode: no token counts`.
5. **Block hover (the owner's addition).** Pointing at a block on a lane shows a small tooltip at once, with no browser delay: the block's start and end, its length and its tokens, for example `10:05–11:40 · 1h 35m · 182k tokens (170k in · 12k out)`. A block still running ends at `now`. A block with no counted tokens says `no tokens counted`, or the Copilot or OpenCode wording above. On a touch screen, a tap on a block shows the tooltip and a tap elsewhere hides it. Escape hides it.
6. **Token counting off** ("Count tokens in chats" in Settings → General): the card shows hours only, keeps `of agent time` in the total, and the tools line ends `Tokens off · Turn on in Settings`, which opens Settings → General at that switch. No token request is made.
7. **Still counting.** Until the counter's first pass has reached every chat in the range, token figures show `counting…`, and the hours show as usual.
8. **Phone width.** Each lane's name and figures sit on one line above its bar, and the tools stack one per line (the spike's layout).

The range menu changes all of it.

## Goals, non-goals, anti-goals

Goals: the eight points above, on the owner's Mac and on their paired Mac, counted by the same rule as Find's usage panel. The card's ranges roll back from now (24 hours, 7 days, 30 days), while Find's are calendar windows (since midnight, the last 7 dates), so the card's "Today" and Find's "today" can differ; that is accepted.

Non-goals:
- Copilot tokens (#693 release 2) and OpenCode tokens. The wording already says so.
- A breakdown per chat or per model on the card; Find's Chats list has that.
- Money. Plan limits.
- Chats in a second Claude Code configuration folder: the counter reads only `~/.claude`.
- Token figures for a guest in a shared project. A guest's window never asks for them (`/api/usage` is not on `GUEST_ROUTES`) and shows hours only.
- A keyboard path to the block tooltip. The lane's aria-label carries the lane's totals; blocks stay out of the tab order.

Anti-goals (failure even if it works):
- Home gets slower. The card must never start a counting pass on a repaint, and the hover must never wait on the network.
- A figure counted by a different rule or de-duplication than Find's panel.
- Token figures that cover different projects or agents than the hours beside them.
- `0 tokens` shown when the truth is "not counted".
- Any message text read or kept. The counter's numbers-only rule stands.

## Constraints

- The counter's rules in `docs/architecture/chats.md` ("Token counts") stand: it runs only when a request asks, in its worker thread, sliced and capped, numbers only, failing closed.
- The stylesheet keeps exactly one width `@media` rule and no CSS `order`; narrow layouts use container queries (the spike adds one on the card, at 520px or narrower).
- `/api/usage` is on `REMOTE_ROUTES` (the owner's paired device) and not on `GUEST_ROUTES`. The card's token data goes through `/api/usage`, so no new route needs classifying.
- Public repository: fixtures use studio, laptop, garden, kitchen, orchard and similar; no real names.

## Approaches

The look was settled by the pictures. The open part was how a block learns its tokens.

1. **Time buckets (chosen).** For the card's range, the counter returns each project's tokens in fixed time buckets: 5 minutes for 24 hours (288 buckets), 30 minutes for 7 days (336), 2 hours for 30 days (360). The page sums the buckets under a block for its tooltip and all of a lane's buckets for its tail. One request per range, cached; the hover is instant because the numbers are already in the page. A block's edges are rounded to its buckets, which the figures' own rounding (`182k`) mostly hides.
2. **Exact sums per block.** The page sends each drawn block's window and the server sums exactly. Exact, but a request per render and range, and the hover cannot be instant before the reply.
3. **A chat id on every span.** Record which Claude Code chat each Agent Inbox session belongs to and sum per session. Claude Code does not tell the MCP server its chat id today (only OpenCode's `_meta` does, `src/host-session.ts`), and past spans would have none.

The owner's ask was "instantly", and only approach 1 gives that without a round trip.

## How it works

### Which tokens belong to a project

A chat's project is the chat index's `project` (`inferProject`, `src/chat-index.ts`), the same name the MCP server gives the sessions that draw the lanes.

The card's token figures cover exactly what its hours cover. The hours follow Home's project filter, agent filter and closed projects (`lensSpans()`), so the route returns every project and the page sums only the projects whose hours it shows. When the agent filter leaves out Claude Code, the card shows no token figures (only Claude Code's are counted). A chat whose project is `unknown`, or a project with tokens but no hours in the range, is left off the card; Find's panel still counts it.

A lane's tail counts every message of its project's chats in the range, including messages while no Agent Inbox claim was held. A block counts its project's messages inside the block's time window. So a lane's blocks can add up to less than its tail, and the tooltip never claims otherwise.

A session whose project was renamed with `register({ project })`, or fixed with `--project`, draws a lane under that name while its chat counts under the inferred name, so that lane shows `—`. This is accepted for now and written down in `docs/architecture/chats.md`; linking chats to sessions is a later change.

### The counter (`src/chat-usage.ts`, its worker)

- Keep each chat's recent records for 31 days instead of 8 (`RECENT_MS`), so the 30-day range has data. Measure the extra memory on the existing synthetic cost corpus and record it in `docs/architecture/chats.md`; the design's 200 MB ceiling for a count stands. If it would break the ceiling, stop and report rather than shorten the range quietly.
- A new counter call, `timeline(startMs, endMs, bucketMs, projectOf)`, where `projectOf` maps chat id to project name. It walks the recent records of counted chats whose time falls in `[startMs, endMs)`, counts each message id once across chats (the rule `summary()` already uses, so `/branch` copies do not double), and adds "in" and "out" to that chat's project's bucket. It returns `{ startMs, bucketMs, projects: { [name]: { in: number[], out: number[] } }, total: { in, out }, counting, uncounted }`. Totals per project equal the sum of its buckets. `counting` is true while any chat with records in the range is not reached yet.
- The worker thread answers it like `summary`; it receives the map and sends numbers only.

### The route

`GET /api/usage?range=24h|7d|30d` adds a `timeline` object to today's reply; the existing reply stays the same without `range`. Any other `range` value answers 400. The viewer builds `projectOf` from the chat index it already keeps for `/api/chats`, then asks the counter for a pass (joined if one is running) and the timeline. End is now; start is now minus the range.

### The page

- `renderDashRibbon` asks for `/api/usage?range=…` only when the card shows, counting is on, the page is visible and the reader is not a guest: once when the card mounts and again when the range changes. While the reply says `counting`, it asks again every 5 seconds for at most 2 minutes (each request joins the running pass; the pass runs in the counter's own thread, so Home's thread does no counting work); after that, and once counting is done, at most once a minute. Repaints reuse the cached reply. While no reply has come, token figures say `counting…`.
- Agent time per tool comes from the spans the card already has (`agent`: `claude-code` and `claude` are Claude Code, `copilot` is Copilot, `opencode` is OpenCode, anything else is `Other`), summed like `lane.workMs` and clipped to the range. The tools line ends with `Other 20m` when other agents have time, so the tools add up to the total.
- Times use the app's own duration formatter (`1h 5m`); tokens use `public/usage.js`'s formatter from #748, and the "out" figure carries the same `(may be low)` as Find's panel while `OUT_MAY_BE_LOW` is true, through one shared helper. The lane tail's single number is in plus out.
- Chats not counted: when the reply's `uncounted` is above zero, the Claude Code entry in the tools line adds `· 2 chats not counted`. When no chat in the range could be counted (the counter's thread failed or hit its limit), token figures say `not counted` instead of `0`, and the tooltip says the same.
- The block tooltip is one element per card, shown on `pointerenter` over a block (one delegated listener), moved with the pointer, hidden on `pointerleave`, a tap elsewhere or Escape, with `role="tooltip"`. It must not cover the block it describes, and it stays inside the card's width.

## Tests

- Counter: buckets for a single chat; a message id in two chats counts once; records on a range edge; a chat still counting sets `counting`; a not-counted chat adds to `uncounted` and to no bucket; 31-day retention keeps a 20-day-old record; the project totals equal Find's day windows for the same window.
- Route: `range` values, the 400, the reply without `range` unchanged; a guest's window never requests it.
- Page (DOM tests): the total and tools lines; lane tails and their right edge; the lane sentence; the tooltip appears on the first `pointerenter` with the block's own figures and hides on leave and on Escape; a tap shows it on touch; tokens off makes no request and shows the Settings link that opens the switch; `counting…`; Copilot-only and OpenCode-only wording; a lane with both tools.
- Style: the house rules (one width `@media`, no `order`).
- Pictures: the real build on made-up data, wide and phone, light and dark, 24 hours and 7 days, tokens off, and the tooltip open over a block, pressed with real input events. These go to the owner before any version is cut.

## Calls made after the builder check (for the owner to check in the pictures)

1. Token figures follow Home's filters, exactly as the hours do.
2. `· N chats not counted` on the Claude Code entry, and `not counted` rather than `0`.
3. Every 5 seconds while counting, for at most 2 minutes, then once a minute.
4. A renamed session's lane shows `—`; accepted and documented.
5. `(may be low)` after "out", as in Find.
6. An `Other` entry in the tools line.
7. Rolling ranges on the card, calendar windows in Find.

## Left to the builder

The tooltip's exact styling and placement rules, the CSS for the tails and tools line (the spike's is a fair start), how the page caches the reply, and the file split. Every choice that changes what the owner sees goes in the pictures.
