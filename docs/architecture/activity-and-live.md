---
paths:
  - "src/mcp.ts"
  - "src/version.ts"
  - "src/server-source.ts"
  - "src/session-place.ts"
  - "public/livebar.js"
  - "public/place.js"
  - "test/live-tick.test.ts"
applyTo: "src/mcp.ts,src/version.ts,src/server-source.ts,src/session-place.ts,public/livebar.js,public/place.js,test/live-tick.test.ts"
---

# Activity, presence and the Agents home

Liveness versus work (#45), the call trace and plan bars (#306), session presence and the session build shown on its card (#197). #454 retired the Live footer strip, its drawer and the Dashboard lanes: every session is a card in the Dashboard's Agents home (`public/agents-home.js` over `public/sessions.js`), and the sidebar's Sessions line is the one global signal.

Moved out of `CLAUDE.md` and `.github/copilot-instructions.md` by #379, nearly verbatim. Claude Code and Copilot CLI load this file automatically when they read or edit a file matching the `paths`/`applyTo` globs above (through the symlinks in `.claude/rules/` and `.github/instructions/`); anyone else should read it before changing those files.

## In brief

- Activity has two meanings: `updated_at` is process liveness and
  `last_call_at` is real MCP work. The periodic liveness tick must call only
  `touchActivity`; tool calls record work with `recordActivityCall`.
  `server_version`/`server_source` (#197) are display-only build identity carried
  by existing presence/status writes; an omitted value keeps the stored one, and
  neither is ever evidence of liveness, work or attention.
- The call trace (#306) is `activity.call_minute`/`call_counts`: 30 one-minute
  MCP call counts, written only by `recordActivityCall` (an `.immediate()` read
  then write), never by `touchActivity`, `livenessTick`, registration or claims.
  It rolls to now on each call (a clock moved back counts the stored minute as
  now), is served as `calls`/`calls_at` only while inside the window, stays
  within 150 bytes a session, and the browser rolls it to its own clock. The
  card's sparkline is one static SVG path updated by attribute; never animate it.
- `boards.session` (#306) is the writing MCP session's id, stamped by
  `board_upsert`/`board_row` (null/omitted keeps, `''` clears). A writer change
  alone moves neither `updated_at` nor the board revision; `board_advance`, human
  writes and older servers never touch it; this build's agent reads never carry
  it (an older server's titled `board_get` on a migrated hub passes it through,
  as with `repo_root`). Existing hubs keep the old `boards` update trigger
  beside the new one, so a boards UPDATE moves that version twice, harmlessly.
  The Dashboard puts a plan on its stamped session's card first, then falls
  back to project + branch + agent, skipping plans another WORKING session
  stamped (an idle or gone session's stamp joins); an ask on that plan goes to
  one card only (`attributeAsks` in `public/sessions.js`).
- **One session per opencode session** *(#705)*. A presence row is normally one MCP server
  process. Opencode runs one server per open directory for every opencode session there (and
  their subagents, which are child sessions), so for an opencode client a tool call that carries
  `_meta["ai.opencode/sessionID"]` (1–128 printable ASCII characters, no space) speaks for that
  opencode session: its id is a UUID derived from sha256 of the process session id, a newline and
  the opencode id (`src/host-session.ts`), and it has its own presence row, `status` claim,
  heartbeat, messages, requests, `items.session`, `boards.session`, `register` scope and message
  watcher lease. The row carries the opencode id as `activity.host_session` (nullable, written
  only on such rows, kept on omission, served by `listActivity` only while set). Every such row
  records the same `host_pid`/`server_pid`; the liveness interval ticks the process session and each
  opencode session with a tool call in the last day (`HOST_SESSION_LIVE_MS`, still only `livenessTick`), so
  a session that was closed ages out of the 15-minute presence window instead of staying listed for as long
  as the server runs (#718); a call after a day of silence registers its row again (the day-old sweep may
  have removed it); the process's exit ends every session the server has served. A call without a usable id
  uses the process session. For an opencode client that row registers on its first use, not at
  the handshake (it would be a card for the directory, not a session), and a row the 2-second
  fallback wrote before the handshake named the client is ended; that row, written before the
  client is known, never carries `receives_messages`, so no message is accepted for it. The
  opencode process session never receives either (every call without an id shares it): no
  messages, no watcher, and `request` answers `no_session`. A valid id never falls back: one
  server keeps at most 256 opencode sessions' scope objects in memory, least recently used out,
  and an evicted session keeps its derived id, its ticked row and its `register` overrides
  (replayed when it returns). A Claude Code or Copilot client that sent the key is ignored. The context ledger and the Claude channel push stay per process.
- `receives_messages` and `push_wake` (#411) are capability flags carried by the
  same presence writes, kept on omission and served only as `true`.
  `push_wake` says a message is pushed into the session at once: its Claude
  Code was launched with `--dangerously-load-development-channels
  server:agent-inbox` (read from the parent process's arguments, since Claude
  Code reports nothing). It is evidence, not proof: an org policy, a non-claude.ai
  login or a refused registration drops the push silently. A launch through a
  wrapper process, a session Claude Code hosts through its background daemon
  (parent `claude bg-spare … claim.sock`, whose arguments lack the user's flags)
  or one under another registration name reads as absent; and on macOS, where
  `ps` arguments are re-split on spaces, a quoted prompt holding the flag tokens
  can read as true. So absent means unknown, never "won't wake": the composer
  says "when it next checks", never "can't receive", which only a missing
  `receives_messages` means. Never liveness, work or attention; `/api/activity`
  stays a bare array.
- `wakes` (#411 PR 2) is the third: true while a message-capable Claude hook watch
  is armed for the session's Claude Code process, read by `listActivity` in its one
  query (a `LEFT JOIN` on `hook_watch_claims`' unique key `host:<host_pid>`, so it
  adds no row): the lease's token starts `m1:` and was claimed within 30 minutes
  (`WAKE_LEASE_MS`; the watch gives up at 29). Served only as `true`, like the
  other two. An older hook's lease (no `m1:`), an unlinked watcher's `session:`/
  `project:` key, a released lease or one older than 30 minutes reads as absent. It
  is evidence too: a watcher killed without releasing its lease reads as armed for
  up to 30 minutes. *(#477)* A Copilot message watcher's `copilot-messages:<session>`
  lease, claimed within 90 s, also reads as `wakes`, through a third `LEFT JOIN`. The composer's delivery state (`deliveryState` in
  `public/messages.js`) reads these three and nothing else: no `receives_messages`
  is "can't receive" (Send disabled); `driven`, `push_wake` or `wakes` is "arrives
  now"; anything else is "when it next checks Agent Inbox". `activityFrameKey`
  compares bytes, so a flip repaints.
- `driven` (#412) is the fourth: true while an Agent Inbox driver holds the
  session's `driven:<session>` lease in `hook_watch_claims`, claimed within the
  last 90 s (the driver refreshes it every 30 s), read by the same query through a
  second `LEFT JOIN` on the unique key. Served only as `true`. The lease's token is
  `<launch id>:<driver pid>:<nonce>`; a Claude hook's `host:` lease never reads as
  driven, and a `driven:` lease never as `wakes`. The composer says "Arrives now:
  Agent Inbox runs this session."
- **Where a session runs** *(#617, PR 1)* is four nullable `activity` columns, each served by
  `listActivity` (and so `/api/activity`) only while set and matching its pattern, and shown by the
  card, the Quiet row and the session panel (`public/place.js`, `viewer-dashboard-and-shell.md`).
  Presence, never liveness, work or attention: no write of them moves `updated_at` or
  `last_call_at`, and none counts as a call.
  - `machine`: `AGENT_INBOX_MACHINE`, else the host name up to its first dot. A bad override is
    dropped, not replaced by the host name. `/api/version` carries the viewer's own `machine` by
    the same rule, read once when the viewer starts (as each session's server reads it once at its
    start), for a later connecting app. **The two can still differ.** An `AGENT_INBOX_MACHINE` set
    only in a shell profile reaches the servers a terminal starts but not an app started from
    Finder, and a host name that changes (a network switch) changes only processes that start
    later. A later PR must not treat a mismatch between `/api/version`'s `machine` and a session's
    as proof of a different machine without saying so.
  - `pane`: `TMUX_PANE`.
  - `desk`: the tmux session name, from `tmux display-message -p -t <pane> '#{session_name}'`,
    run with `execFile` (an argument list, never a shell) with a 1 second timeout and a 1 KiB
    buffer, only when `TMUX` is set and the pane is valid.
  - `remote_session`: `bridgeSessionId` in the host's `~/.claude/sessions/<host pid>.json`, read
    for a Claude Code host only. The file is opened with `O_NOFOLLOW`, which refuses a symbolic link
    as the file itself but covers only the last path component: a symlinked `sessions` folder is
    followed, and the checks that still hold are the regular-file, owner (this user's) and size
    (at most 16 KiB) checks and that the file's own `pid` is the host's.
  - **A reading is a value, null (absent) or undefined (failed).** Absent means the thing is
    cleanly not there, so a stored value is stale and is cleared. Failed means the read itself did
    not work, so nothing is known and the stored value stays.
    - `desk` is absent when there is no `TMUX` or the pane is bad, when `tmux` is not installed,
      when `tmux` ran and says there is no such pane, session or server (a non-zero exit whose
      message says so), and when the name fails its pattern (the session's real name is then one we
      will not store). It is failed for a timeout or a signal, more than 1 KiB of output, any other
      exit and any other error.
    - `remote_session` is absent for no file or folder, a symbolic link as the file, a file that is
      not regular, not ours or over 16 KiB, JSON that is complete but not an object, another pid's
      file, no `bridgeSessionId`, or one that fails its pattern. It is failed for text that does not
      parse (an empty or partial file, as Claude Code leaves it while it rewrites) and any other
      error opening or reading.
  - **The patterns are the safety, checked at three points.** `machine` and `desk`:
    `/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/` (so none starts with `-` or `.`). `pane`:
    `/^%[0-9]{1,6}$/`. `remote_session`: `/^session_[A-Za-z0-9]{1,64}$/`. The product's writer
    (`src/session-place.ts`) stores only a value that matches, `listActivity` leaves out a stored
    value that does not (as if it were null), and the page checks again before it builds a link or
    a command. The store checks nothing on write. A value that fails is never trimmed or cut to fit.
  - **Why the Remote Control id is read from the live file, not the environment.** The server
    starts before its session registers for Remote Control, so `CLAUDE_CODE_BRIDGE_SESSION_ID` is
    mostly absent when the server starts, while the host's live file carries `bridgeSessionId` once
    it has registered. `src/session-place.ts` therefore reads that file, by `process.ppid`, and
    cannot reuse `parseClaudeLiveFile`: `src/chat-parse.ts` and `src/chat-index.ts` are viewer-only
    and must stay out of the stdio server's import graph (`test/prstate.test.ts`).
  - **Two columns ride the upsert, two do not.** `machine` and `pane` never change while the
    server runs, so every presence write carries them (`place()` beside `host()` in `buildMcpServer`)
    and `upsertActivityTxn` keeps each with `COALESCE`, like the build. `desk` and `remote_session`
    can change or go away (a tmux session is renamed or closed, Remote Control registers late), so
    the upsert never names them: only `setActivityPlace` writes them, as one `UPDATE` of the given
    values, nulls included, with no `COALESCE`, naming no other column. A field that is undefined (a
    failed read) is left as stored. The `UPDATE` matches a live row only where a given value differs
    (`IS NOT`), so an unchanged reading writes nothing, and a row the day-old sweep deleted and the
    next `status` or `register` call recreated with nulls gets its place back at the next reading.
  - **A renamed or closed tmux session can leave its old name for up to five minutes.** The reading
    is taken every five minutes, so until the next one a stored desk may be stale, and the command
    `tmux attach -t '=<desk>'` would match any tmux session that now has that exact name, including
    a new one made after the old one closed. A later "open desk" must say so or re-check first.
  - **A timer of its own, not the liveness tick.** The tick must stay one call
    (`livenessTick`; `test/live-tick.test.ts`), so `startPlaceRefresh` (`src/session-place.ts`)
    runs on its own `unref()`ed timer: once at start, again 30 seconds later (Remote Control may
    register just after the server starts), then every five minutes. It remembers nothing about what
    was written: every reading goes to `setActivityPlace`. The latest reading is written again when
    the server registers (`registerPresence` flushes it), so a reading taken before the row existed
    lands once it does; the first registration of a Claude Code client also reads once at once,
    because the agent is known only after the handshake.
  - **Driven sessions do not inherit the launcher's tmux.** `childEnv` (`src/driver-policy.ts`) and
    `launchEnv` (`electron/launch-controller.cjs`) remove `TMUX` and `TMUX_PANE`: an app started from
    a terminal inside tmux would otherwise give a session it launches the pane and desk of that tmux.
  - **Tests never start the developer's tmux or open its home.** `buildMcpServer(db, cwd, { place })`
    takes its readers as an option (the real tmux and home by default); every in-process test passes
    `quietPlace` (`test/quiet-place.ts`), and `test/place-presence.test.ts` fails for a call that does
    not. `test/env-setup.ts` removes `TMUX` and `TMUX_PANE` from every test's environment, so a server
    a test spawns starts no tmux either.
  - An older server's statements never name the columns, so its rows have none, and a page that
    finds none draws exactly what it drew before.

## Invariants in detail

- **Two activity stamps, and only one of them means work** *(issue #45)*. `activity.updated_at` is
  LIVENESS: the 5-minute `touchActivity` timer bumps it whether or not the agent has done
  anything, so `listActivity`'s 15-minute cutoff can only ever catch a **crashed** process and is
  not evidence of activity — that is why a row was observed advertising a 2-day-old effort.
  `activity.last_call_at` is written by `recordActivityCall` ONLY, called from `heartbeat()` in
  `src/mcp.ts`, i.e. by real MCP calls; **the timer must never call it**, and that one line is the
  whole distinction — which is why the timer's body is the named export `livenessTick` rather than
  an anonymous callback: inline it was unreachable, and a `recordActivityCall` added beside it
  reinstated the whole bug with the suite green. `test/live-tick.test.ts` pins both halves (what
  the tick does over 12 modelled hours of silence, and that the interval calls nothing else).
  A `doing` claim is live while that stamp is within `CLAIM_COLD_MS` (30 min), **or
  while a hold (#724) reaches now**, and otherwise decays to `doing:'open', idle:true,
  children:[]`. The hold is `activity.claim_hold_until`, set by a `status` call (not by
  registration) to `CLAIM_HOLD_MS` (3 h) after that call when the call's resulting children
  include a running one (`childIsRunning`: a `state` that does not start with done, finished,
  complete(d), failed, error(ed), stopped, cancel(l)ed, killed, aborted, exited, ended,
  succeeded, success, merged, passed, shipped, resolved, closed or skipped; no state counts as running), and cleared by a `status` call that lists
  none, by `done`, and by the call that finds the claim lapsed. A call that leaves `children`
  out keeps the stored list and counts it. Other calls never move it, so the hold ends 3 h
  after the status call whatever the session does between; after it, the 30-minute rule counts
  from the last call as before. `listActivity` serves `claim_until` only while it holds, and
  `isWorking` (`public/lanes.js`) reads it, so the page and the store agree. The claim's open
  span carries the same hold as `activity_spans.held_until` (#744), written by the same `status`
  call, so the ribbon's span runs while the hold reaches now and, once it lapses, ends at the
  later of the hold's end and 30 minutes after its last call (`cappedSpanEnd`, `spanIsStale`,
  the overlap in `listActivitySpans`, and the stale-open prune all read it). **The decay is in two places on
  purpose.** It is derived on every read in `listActivity` (a session that goes quiet forever needs
  no further write to stop lying) *and* cleared by `recordActivityCall` when the call it is
  stamping lands after a cold gap — read-side alone would let a routine `pending()` poll resurrect
  a two-day-old claim, which is exactly what the observed rows were doing. Both comparisons share
  `CLAIM_COLD_MS`/`claimCutoff` and both fall back to `started_at` when `last_call_at` is NULL, so
  a just-registered session is never born cold and a legacy row always is. **The row itself is
  never dropped for being idle:** `public/attention.js` calls an item `waiting` iff its session id
  is in `/api/activity`, so expiring a quiet-but-live session would silently demote a genuine
  blocker to `parked` (and the same list sizes Electron's dock badge). Long-idle sessions sink to
  the bottom of the fold and render `dormant` instead — sorted, dimmed, never removed.
  No call is not evidence of no work (#466): a terminal session busy with other tools makes
  none, so the Agents home calls a non-working terminal card **Quiet** ("no Agent Inbox call
  for 40m"), never Idle. Idle is kept for a driven row or a running launch whose driver
  reports no running turn (no `driven_turn`); mid-turn or at an approval it is Quiet too.
  The state key stays `idle`; only the label and the time line differ.
- **Host stamps are a third kind of evidence (#466 PR 2).** `activity.host_turn_at`,
  `host_idle_at` and `host_tool_at` are written by `recordHostEvent` ALONE, from the
  Claude Code hooks (`docs/hooks.md`), on the rows of the hook's own linked servers
  (#253). One conditioned UPDATE naming only that column (a tool stamp at most once
  per `HOST_TOOL_STAMP_MS`); it never moves `updated_at`, `last_call_at`, the trace, a
  claim or a span, and `listActivity`'s claim decay is unchanged, so host work never
  revives a cold claim. Served only while set. `hostState` (`public/lanes.js`) reads
  `busy` (a turn newer than its idle, the newest stamp under an hour old), `waiting` or
  `unknown`. A turn a hook starts fires no UserPromptSubmit: `watch` stamps one before
  its exit-2 wake, and a tool stamp more than 5 s after the idle stamp counts as a turn
  (the margin absorbs the last tool's async PostToolUse landing after its Stop); `isBusy` = `isWorking` or `busy`. A busy card with no claim is Working,
  "Task not reported", "turn running 35m · last tool 20s ago"; `waiting` is Idle, "turn
  ended 12m ago"; the Sessions line and the Dashboard's Working chip (a card whose base state is working) use `isBusy`.
  Plan joins, lanes and `linkedPlan` keep `isWorking`; dormancy and card order also
  read the newest host stamp. Presence, not attention: no badge, Needs you or count.
  Older servers never name the columns; a row no hook links to reads as before.
  Copilot CLI sessions get the same stamps from an opt-in hooks file (#466 PR 3,
  `scripts/install-copilot-hooks.sh`): every Copilot hook is a direct child of the
  `copilot` process its MCP server records as `host_pid`, so the join is unchanged.
  `activity.last_doing` is a separate, historical caption for that idle UI. Only an explicit
  non-idle claim updates it; registration and both claim-decay paths preserve it; and it never
  participates in working/idle state, freshness, attention, or sorting. Its additive migration
  backfills atomically from a legacy non-`open` claim (or a preserved idle detail) so upgrading
  cannot erase the only synopsis a session reported.
- **The call trace counts work, never liveness (issue #306, D5).** `activity.call_minute` (the
  epoch minute the newest bucket counts) and `activity.call_counts` (comma-separated counts,
  oldest first, at most 30, no leading zeros, each capped at 999) are written by
  `recordActivityCall` ALONE, inside its `.immediate()` transaction (it reads the buckets
  before it writes them). `touchActivity`/`livenessTick`, registration and claims never name
  them; `test/live-tick.test.ts`'s AST pins plus `test/store.test.ts` hold that. A write rolls
  the window to now: a gap appends empty minutes, 30 or more starts over, and a stored minute
  ahead of the clock (it moved back) counts as now. `listActivity` serves them as `calls`
  (array) and `calls_at` only while `calls_at` is within 30 minutes of now, and omits both
  otherwise; at most 150 bytes a session (`test/viewer.test.ts` measures the saturated case).
  The browser rolls them to its own clock (`callTrace` in `public/lanes.js`), so
  `/api/activity`'s bytes move only with a call (which moves `last_call_at` anyway) and once
  at expiry; `activityFrameKey` needs nothing new. The card's sparkline is one static SVG
  path (`tracePath`), written by attribute only when its bars change and never animated (the
  #304 rule); the 30-second clock repaint (#298) rolls it with no new read. `activity` is in
  no snapshot, so none of this rebuilds anything; older servers' statements never name the
  columns (their calls record no trace, and they never clear one).
- **`boards.session` puts a plan on its card (issue #306, D4; lanes until #454).** Additive, nullable: the
  writing MCP server's `sessionId` (the same id its presence row carries), stamped by
  `board_upsert` and `board_row` through `ensureBoard`. The plan follows its latest writer,
  like `stream` and `agent`: null or omitted keeps it, `''` clears it. A change of writer
  ALONE is not content: it moves neither `updated_at` nor the board revision, so a sibling's
  `board_version` stays valid; `/api/boards` still rebuilds, because the whole-table `boards`
  domain's trigger fires on the `ensureBoard` UPDATE (column domains do not read it;
  `REVIEWED_COLUMNS` says so). `board_advance` restamps no plan field, this one included, and
  neither do the human's writes or any older server's statements. This build's agent reads
  never carry it (`shapeBoard` strips it; `pending()` and the title-less summary never select
  it); an older server sharing a migrated hub (v1.8.0's `shapeBoard` spreads the row) passes
  it through on a titled `board_get`, as with #324's `repo_root`. The
  Dashboard's join (`linkedPlan` in `public/lanes.js`): a plan stamped with the card's
  session wins (the newest such); otherwise D4's project + branch + agent join, leaving out
  plans stamped with another session that is WORKING (`isWorking`); a stamp naming a session
  that is idle or gone joins as before, so an idle CLI's plan never drops off every card.
  Existing hubs keep v1.8.0's `boards` update trigger beside the new one that also watches
  `session`, so one boards UPDATE moves that domain's version twice: harmless, as #297 allows.

## History (shipped since v1)

These landed after v1 and still hold invariants; the release history itself is in `CHANGELOG.md`.

- **Session presence** *(#28, corrected by #45)* — every MCP session is a presence row, drawn as a card in the Agents home (#454); `status()`
  upgrades it, process exit ends it, and a row that stops being heartbeated expires after ~15 min.
  That expiry only ever fires for a **crashed** process: a live one heartbeats itself, so what
  decays for an idle-but-running session is its `doing` CLAIM, not its row (see the two-stamps
  invariant above). `status({doing})` re-asserts instantly; agents never need to keep one alive.
- **Session build** *(#197, part 1; on the session cards since #454)* — `src/version.ts` is the one place the release version
  lives in code: `AGENT_INBOX_VERSION` is what the MCP handshake reports AND what presence records.
  A release bumps it beside package.json (`test/release-pipeline.test.ts` pins the pair). At startup
  the server also detects where it runs from (`src/server-source.ts`): `'runtime'` when
  `runtime-manifest.json` sits beside its `dist/` — the installer's own marker, true of Setup's
  `~/.agent-inbox/runtime/<id>/` and of a payload under the app's `runtime/<platform-arch>/` — and
  `'checkout'` otherwise. Registration and `status` write both to the additive
  `activity.server_version`/`server_source` columns; a write that omits either keeps the stored value,
  and legacy rows stay NULL. They ride on writes that already happen and are never evidence of
  liveness or work: `updated_at`, `last_call_at`, claims and spans are untouched. `/api/activity`
  rows carry both (still a bare array — electron/main.cjs reads it as one).
  `GET /api/version` answers `{current, mode, runtimeInstalled}`: a release's baked setup-info version
  with `mode:'release'` and whether THIS release's exact runtime is installed for this host (`true`),
  is not but Setup can install it because its source payload verifies (`false`), or neither (`null`);
  a checkout answers its own constant with `mode:'dev', runtimeInstalled:null`. `/api/setup` and
  `/api/version` share ONE cached verified lookup (`installedRuntime` + `resolveReleaseRuntimeSource`),
  because each hashes a whole runtime on the viewer thread — Electron main in the packaged app. Its
  key stamps (identity, size, mtime, ctime) the runtime root, each installed runtime directory and its
  manifest, and the source payload and its manifest, so an install, removal, atomic rename-over or
  manifest edit re-verifies on the next read; a 10-minute backstop covers edits deep inside a
  runtime. The viewer reads it at page load, when the Dashboard's session lanes (the Sessions line, G L)
  or a session panel opens, and after a Setup install — never on the poll. `sessionBuild()` in `public/livebar.js` compares strict semver only and **gives only the
  advice that backs THAT session**: a checkout session is told to update and rebuild its checkout; a
  runtime session's advice follows its host's registration (part 2, in `setup-and-installers.md`) in a release viewer; anything
  else, including a legacy row with no source, says only "older build (vY)". Unknown versions on either
  side render no hint. The session panel shows every label and the full hint; a card adds only an
  "older build" (or "newer build") chip carrying the hint, and the Sessions line counts older builds. Presence, not attention: no badge, Needs-you, count or
  notification. Part 1's "installed" was per machine, so a host Setup had not moved still restarted into
  its old runtime; part 2 (in `setup-and-installers.md`) narrows the runtime advice per host.
