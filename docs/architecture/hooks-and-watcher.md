---
paths:
  - "src/hook.ts"
  - "src/hook-cli.ts"
  - "src/watch.ts"
  - "src/watch-cli.ts"
  - "scripts/install-hooks.sh"
  - "docs/hooks.md"
  - "electron/reply-watch.cjs"
applyTo: "src/hook.ts,src/hook-cli.ts,src/watch.ts,src/watch-cli.ts,scripts/install-hooks.sh,docs/hooks.md,electron/reply-watch.cjs"
---

# Hooks and the Copilot answer watcher

Claude Code's backstop hooks (#10, #21, #253), the Copilot exact-question watcher (#217) and Electron's response watch.

Moved out of `CLAUDE.md` and `.github/copilot-instructions.md` by #379, nearly verbatim. Claude Code and Copilot CLI load this file automatically when they read or edit a file matching the `paths`/`applyTo` globs above (through the symlinks in `.claude/rules/` and `.github/instructions/`); anyone else should read it before changing those files.

## In brief

- The Copilot answer watcher is host-owned, exact-item, and read-only. The MCP
  server returns its launch contract but must never spawn it; only a host-owned
  detached command can wake the originating session. Preserve `process.execArgv`
  and the explicit database path so source and built execution behave alike.
  Its wait backs off statelessly from the ask's age through one function
  (`watchTimeoutMs`) that both the contract and the watcher evaluate (#217).
  opencode gets the same watcher in its own contract shape (#704, below).
  "Copilot" is `inferAgent(clientName) === 'copilot'`, which `wakeHost` reads: a name
  containing `copilot`, or exactly `github/autopilot` (the Copilot app's Projects and
  sessions, in every mode) or `github/cli`. Those two are an exact list in `src/infer.ts`,
  not a `github/` prefix; without the first, app sessions got no watcher and an Inbox
  answer never woke them.

- A joined project's asks live on the other Mac (shared project, task 3.2), so their
  wake is this Mac's mirror, `shared_asks`, which the app marks answered or closed. Copilot
  and opencode get the usual contract for `watch-cli --shared <key> <db>`: one fixed line and
  exit 0 when the ask is answered or closed (the same lines as an item or a row), 124 on
  timeout, 64 for a key that is not `item:<id>` or `row:<id>:<action_version>`; it never
  exits 3, as the human's stop lives on the other Mac. The Claude hooks count the hook's
  own linked servers' answered, unseen asks (`stop` blocks, `watch` wakes for one answered
  after it armed), and (PR 3b) those in the scope's projects whose session's server is gone
  (`orphanSharedAsks`: presence ended or stale, or its server pid gone), as a project's local
  replies are, so a resumed Claude Code session, or an unlinked hook, is still woken; an
  unlinked `watch` waits on such an unanswered ask. Another live session's are never this
  one's. `pending` marks seen the keys it delivered that its own session made or whose
  session's server is gone, never a live session's. A changed answer (a new `revision` on the
  hub's list) clears `seen_at`, so it wakes again.

- Hooks never read a reserved project (#412): a driver's `@sessions` approval
  alerts carry the driven agent's MCP session, yet no hook reports, wakes on or
  watches one, and a folder named `@sessions` or `@mesh` gets no hook behaviour.

## Invariants in detail

- **The hooks runtime is a SECOND OS process on the same db — and it still goes through
  `store.ts`.** `src/hook.ts` (+ the `src/hook-cli.ts` entry) is spawned by Claude Code, not
  by an MCP session, and writes backstop items with `insertItem`/`resolveItem` like everything
  else: **no CLI shell-out, no raw SQL** (the untracked shell hooks it replaces did exactly
  that; `test/hook.test.ts` now pins the absence). Its stdout rule is the inverse of the MCP
  server's: not "write nothing" but **"write EXACTLY the documented payload"** —
  `notification`/`session-end`/`activity`/`sweep`/`watch` emit zero bytes, `prompt-submit` and `stop`
  exactly one JSON object, `session-start` one line of text. Two things are non-negotiable:
  `stop` must never block when `stop_hook_active` is true (a double block traps the human in
  an un-exitable session), and `watch`'s **exit code 2** must reach the harness — it is the
  only thing that wakes the model, and its payload rides on **stderr**, so no wrapper may
  redirect either stream. Backstop items carry the *harness* session id, so they classify
  `parked` and can never escalate a badge; `public/attention.js` is untouched. **Test trap:**
  `test/hook.test.ts`'s `freshEnv()` pins `AGENT_INBOX_HOOK_GRACE_MS=0` so the arm/commit pair can
  be driven synchronously — which makes BOTH grace comparisons (the in-flight-committer guard and
  the committer's own wait) unreachable, and each was invisible to the whole suite until a test
  raised the window on purpose. Two do now; anything else about the window must too, or it asserts
  nothing. *(#253)* The hook's projects are not just the cwd's: `register` changes a project only
  inside the MCP server, so the server records the process that started it (`activity.host_pid`,
  plus its own `server_pid`, on its existing presence/status writes; an omitted value keeps the
  stored one), and a hook links to the live servers whose host is its OWN parent. Claude Code starts
  exec-form hooks and stdio servers directly, so both are children of the one Claude Code process.
  `CLAUDE_CODE_SESSION_ID` is not the link: a server keeps the id it was spawned with across
  `/clear`. A linked hook counts the servers' current projects and the projects of their open
  questions; no link (an older server, a hook or server started through another process such as
  the shell wrapper or `npx`, a dead server pid, any read error) means the cwd project alone and
  the set fixed at arming, though takeover and the orphan exit below still apply. `watch` reads
  what it waits on before what already waits unread, so an answer landing between those reads is
  in one of them. It keeps the project-wide set of asks unanswered at arming, adds only questions
  the linked servers raise LATER (by `items.session`, never another session's new ask), and,
  linked, stays armed with nothing waiting. Waking at once for an answer already waiting takes NO
  lease: the older watcher keeps waiting on its own asks. A watcher that starts waiting takes the
  one lease per Claude Code process (per harness session AND cwd project when unlinked, like the
  old lock) in `hook_watch_claims`; the older watcher, at its next poll, wakes if one of its own
  asks was answered since its last poll (the newer one counts it as answered at arming) and
  otherwise exits silently. Release is compare-and-delete, so a watcher never drops a newer one's
  lease. A watcher whose parent exits stops at its next poll. Full contract:
  [`docs/hooks.md`](../../docs/hooks.md).
- **The Copilot answer watcher is host-owned, exact-item, and read-only.** Copilot has no
  supported session-resume API, but a detached background command's completion notification
  does wake the owning session. `flag(kind:'question')` therefore returns `watch` metadata
  only when `inferAgent` identifies Copilot; the agent launches `src/watch-cli.ts` (source)
  or `dist/watch-cli.js` (built) itself and calls `pending()` when it completes. The MCP
  server must never spawn this watcher: a child completion inside the stdio server cannot
  wake the host. `src/watch.ts` reads only through `getItem` in `store.ts`, watches the exact
  generated item id, emits no answer content, and exits on response, close, or a bounded
  timeout. A persisted `reply_seen_at` is NOT a reason to keep sleeping — a sibling process
  may have stamped pickup first while the asking session still needs its own wake. Preserve
  `process.execArgv` in the returned command so the same contract works under source `tsx`
  and built Node execution. The command also carries the resolved database path explicitly;
  the host shell does not inherit MCP-only `AGENT_INBOX_DB` configuration.
  *(#217)* A timeout is not an answer, so every one costs the agent a whole turn to re-arm.
  The wait is therefore `watchTimeoutMs`: 30 minutes plus the ask's age (item `created_at`,
  row `action_started_at`) in whole minutes, capped at 4 hours, so re-arms of an unchanged
  ask double (30 min → 1 h → 2 h → 4 h). It is stateless and evaluated twice by ONE
  function: the server sizes `timeout_seconds` with it, and the watcher re-derives its own
  deadline at launch, so relaunching the identical question command backs off too (the
  argv carries no timeout; `AGENT_INBOX_WATCH_TIMEOUT_MS` only forces one for tests). The
  human's quiet time — a snooze, or an "I'll take a while" with a time — can only push the
  deadline out, and never more than 24 hours past the later of the watcher's launch and the
  moment the human chose that time (`watch_stopped_at`), so every offered "back in…" is kept
  in full and an orphaned watcher stops within a day. A snooze records no such moment: one
  longer than a day costs a recheck a day. Order is fixed: close, then answer, then a stop
  for good (exit 3, one stdout line telling the agent not to re-arm), then the deadline
  (exit 124, unchanged). `board_get({watch:true})` returns no watch for a row stopped for
  good: re-arming it would only cost another wake.
- **opencode wakes through its background shell (issue #704).** opencode's shell tool takes
  `background: true`: the call returns at once, and when the command exits opencode resumes
  the session with its result, an idle one included. So for a client `inferAgent` names
  `opencode` (explicit, before the `claude`/`copilot` substring rules), every place that
  hands Copilot a watcher hands opencode one in the shape `opencodeWatchLaunch` and
  `opencodeMessageWatchLaunch` build: `{shell_command, background: true, on_completion}`.
  The command is the same `watchCommand` over the same `watch-cli` modes, with the same exit
  codes (0, 124, 3, 4) and the same #217 backoff. The contract has no `shell_id`
  (opencode has no such rule), no `mode` or `detach`, and no `timeout_seconds`: a timeout the
  agent passed would have opencode kill a watcher whose real wait the server cannot know once
  the human snoozes or stops it, so the watcher bounds itself (at most 4 hours for an ask, a
  day for messages). The `on_completion` text is Copilot's minus the shell-id re-arm: a
  question's timeout says to run the same `shell_command` again. The message lease key stays
  `copilot-messages:<session>`, because renaming it would orphan running leases. For opencode
  (#705) `<session>` in the message contract and its lease is the opencode session's derived
  UUID, not the process session's, so each opencode session holds its own watcher; the
  process session of an opencode client (calls with no usable session id) gets none. `wakeHost`
  (`src/watch.ts`) is the one gate: `copilot`, `opencode` or none, used by `flag`,
  `board_upsert`, `board_row`, `board_advance`, `board_get({watch:true})`, `pending()` and
  `status({done:true})`; Claude Code and every other client get no contract. The viewer's
  "I'll take a while" control (`runsAnswerWatcher` in `public/rowview.js`) covers opencode
  asks for the same reason. Differences from Copilot: opencode runs every MCP server under
  one shared background service, so the watcher's completion reaches a session whose terminal
  is closed, and a presence row carries no tmux pane or desk for opencode (the pane the
  server inherited is the service's, not the session's). A row the 2-second fallback wrote
  before the handshake named the client cannot receive messages, and an opencode handshake ends
  it (#705): presence is the opencode sessions', registered on their first calls. Every contract
  names the database by an absolute path: a relative `AGENT_INBOX_DB` means the server's
  folder, and the host runs the watcher in its own, so it would open another database (an
  absolute path is passed as it is, for both hosts). The server also records that it issued a
  contract for an ask (`items.watch_issued_at`, `board_rows.watch_issued_version` = the action
  version), never in an agent read, and the viewer draws the wait-stop control for an opencode
  ask only with it: an older server stored `action_agent: 'opencode'` and issued none. Pinned
  in `test/copilot-watch.test.ts`, `test/watch-issued.test.ts` and `test/mcp.integration.test.ts`.
- **Every Copilot launch contract carries a fresh `shell_id` (issue #489).** Copilot CLI
  refuses a detached launch whose `shellId` an earlier command used, even one that has
  finished and been read, until `stop_bash` frees it. So `freshShellId` in `src/watch.ts`
  appends a random 8-hex suffix to the stable prefix (`agent-inbox-<item>`,
  `agent-inbox-row-<row>-<version>`, `agent-inbox-messages-<session>`), and no re-arm
  reuses an id: a message watcher re-arms through the `message_watch` of the next
  `pending()` (exit 0, 124 or 4), a row through `board_get({title, watch:true})`, and a
  question, which has no re-issue call, by relaunching the same `shell_command` under the
  contract's id plus `-2`, `-3`, … The id no longer stops a second concurrent copy. For
  messages the lease still does (exit 3), and the server still hands out no
  `message_watch` while it is fresh. Question and row watchers hold no lease: `flag` and a
  new blocked action issue one contract each, so only a `board_get({watch:true})` while a
  watcher still runs can start a second copy, which costs one extra wake (its `pending()`
  finds the answer already handled). Pinned in `test/copilot-watch.test.ts`.

- **Hooks ignore the reserved projects (issue #412, driven sessions §4.2).** A driver files
  its approval alerts in `@sessions` with the driven agent's own MCP `session`, so a hook
  linked to that server would otherwise find them through `listSessionQuestions`. The
  store keeps them out of every hook read: `listPending`, `listPendingRows` and
  `listUnansweredBoardRows` return nothing for a reserved project, and
  `listSessionQuestions` skips items filed in one. `sessionScope` drops reserved projects
  from the linked servers' set, and every subcommand but `selftest` returns at once,
  writing nothing, when the cwd project itself is reserved (a folder with no remote named
  `@sessions` or `@mesh`), so no backstop is filed where no reader could clear it. Pinned
  in `test/hook.test.ts` ("hook: reserved projects (#412)").
- **The hooks wake a linked session for the human's messages (issue #411).** Only a
  linked hook (#253) knows its servers, so only it counts messages; an unlinked one
  ignores them. It counts OPEN messages to those servers (`listOpenMessages`, ids
  only, never the text), never undelivered ones: a subagent's `pending()` stamps
  delivery for a message the top-level agent never saw. `prompt-submit` and
  `session-start` remind about every open message on each event. `stop` blocks for
  the open messages it has not yet blocked for, never on `stop_hook_active`, and
  records them in its OWN file, `<state>/host-<pid>.nudged.json`, keyed by the Claude
  Code process the link proved and written only by `stop` (temp file and rename),
  holding only ids still open. Not in the session marker: `readMarker` rebuilds a fixed
  shape, the notification hooks rewrite it whole (the commit after its grace window),
  and it is keyed by the harness session id, which `/clear` changes. So `stop` blocks
  once per message, and one the agent ignores or cannot ack never loops a Stop. `watch`
  baselines the messages open when it arms (`stop`, on the same event, owns those, as
  `answered` excludes answers), re-reads the live servers of its host on every poll (a
  server restarted under the same Claude Code process stays covered), and wakes with
  exit 2 for any other open message, unless superseded. Its lease keeps the key
  `host:<pid>`, so supersession is unchanged, and its token starts `m1:`: every hook
  since #253 claims the same key without waking for messages, so only a marked token may
  ever tell the human a message will wake the session. The nudge adds one clause per
  kind; with no messages it is byte-identical to before. A message that arrives during a
  `stop_hook_active` continuation, or after the watch window (a day since #580) ends, waits for the next
  prompt or ordinary Stop, as does one sent in the milliseconds between `stop` reading the
  open messages and `watch` reading its baseline (separate processes on the same Stop).
  A Claude Code session launched with the channel flag needs none of that window: the MCP
  server pushes it a notice per message (`mcp-server.md`). The hooks still run beside it,
  so a message can wake such a session twice; the agent's second `pending()` finds it
  acked or already in hand. A Copilot session has the message watcher below.
- **The Claude answer watcher waits up to a day (issue #580).** `watch`'s hook timeout is
  86400 s in all three writers (`hooksSettingsBlock()`, `scripts/install-hooks.sh`,
  `scripts/runtime-config.mjs`, kept identical by `test/hook.test.ts`), and `watchSecs`
  defaults to 86340, a minute inside it, so the watcher ends on its own before Claude Code's
  timer (Claude Code 2.1.319's schema has no maximum; an `asyncRewake` timeout becomes a
  millisecond timer). Its stops are unchanged: the parent process gone, a newer Stop's lease,
  or, unlinked, nothing left waiting. `watchPollDelay()` polls every `watchPollMs` (2 s) for
  `watchSlowAfterSecs` (30 min), then every `watchSlowPollMs` (10 s), never faster than the
  first. Every `watchRefreshMs` (5 min) `refreshHookWatch()` re-stamps the lease's
  `claimed_at` (only for its own token), which keeps `listActivity`'s 30-minute
  `WAKE_LEASE_MS` join true while the watcher lives. SIGTERM, SIGHUP and SIGINT release the
  lease and exit 0, so a settings.json still at 1800 s, whose timer now kills the watcher
  before its budget ends, leaves no stale "wakes"; only SIGKILL can, for at most
  `WAKE_LEASE_MS` after the last refresh. Copilot's watchers already wait a day (#217, #477).
- **The Copilot message watcher (issue #477) is host-owned, per session and
  read-only.** No documented Copilot CLI hook can re-prompt an idle session: `agentStop`
  can only `block` the turn that is ending (eight continuations at most), and a
  `notification` hook's `additionalContext` fires only on the CLI's own notifications,
  such as a background shell completing. So the background shell's completion stays the
  only wake. For a Copilot client (and, from #704, an opencode one), never for a driven session, `pending()` with
  no message to hand over and `status({done:true})` return `message_watch`, the contract
  for `watch-cli --messages <session> <db> [<seen id>...]`, which the agent
  launches detached. The server never spawns it. `seen` is the session's open messages
  already delivered, so one the agent holds but has not acked cannot wake it again. A
  message that arrives after the agent's last `pending()` is undelivered, so it wakes the
  watcher at once. The watcher exits 0 with one fixed line for any other open
  message to that session (ids only, never the text). It has no #217 ladder: nothing
  closes its wait but the session, so it waits until its server goes and times out
  (124: call `pending()` and launch the `message_watch` it returns) only at `WATCH_MAX_MS`, a day, so an idle session is
  woken at most once a day to re-arm. Exit 3 means another copy holds the session's
  lease: do not re-run. Exit 4 (`MESSAGE_WATCH_ENDED_EXIT`) means the session's server
  has gone: its presence ended, its `server_pid` is dead, or its `updated_at` is past
  the 15-minute staleness window (the liveness tick runs every 5 minutes, so a
  SIGKILLed server whose pid was reused still reads as gone). The agent then calls
  `pending()` once and launches any `message_watch` it returns: a server restarted under
  a live CLI has a new session id, so this re-arms against it, and a CLI that has gone
  is never woken. A machine that slept past the window costs one such wake on resume.
  The server issues a contract only when `sessionServerLive`, the watcher's own check,
  passes; when the day-old sweep has removed its presence row it re-registers presence
  first and otherwise issues none, so exit 4 can never loop. The
  lease is `copilot-messages:<session>`
  in `hook_watch_claims`, taken by one conditioned statement (first live copy wins),
  refreshed every 30 s and fresh for 90 s. While it is fresh the server hands out no
  second contract, and `listActivity` reports `wakes`. The contract names the reader's own
  session id; #306's "agent reads never carry a session" holds for everything else.
  Pinned in `test/copilot-watch.test.ts`.

## History (shipped since v1)

These landed after v1 and still hold invariants; the release history itself is in `CHANGELOG.md`.

- **Electron response watch + host adapter seam** — `electron/reply-watch.cjs` derives the
  work still waiting on an agent without changing `public/attention.js`: a question leaves
  the set when `pending()` stamps `reply_seen_at`, while a human-acted board row stays until
  its agent-owned status changes. New responses invoke an optional
  `AGENT_INBOX_WAKE_COMMAND` immediately; native reminders start after one minute and repeat
  every 15 minutes. The command is an absolute path, is spawned with `shell:false`, and
  receives one JSON event on stdin. This is an Electron-process integration seam, not an MCP
  capability: Claude's hook remains the supported automatic wake path, and Copilot has no
  built-in adapter until its host exposes a supported per-session resume API. Never fold
  these reminders into the attention predicate or badge — they represent work awaiting the
  agent, not work awaiting the human.
- **Copilot exact-question wake** — `src/watch.ts` + `src/watch-cli.ts` bridge the remaining
  host gap without pretending Copilot has a direct resume API. For Copilot questions only,
  `flag` returns a shell-safe detached-background launch contract. The host owns that process
  and therefore receives the completion notification; the resumed agent calls `pending()`.
  Claude gets no duplicate watcher because its hook already owns wakeup.
- **opencode wake** *(#704)* — the same exact-item and message watchers, handed to an
  opencode client as a background-shell contract; see the invariant above.
- **Copilot message wake** *(#477)* — a Copilot CLI session can wake for the human's
  messages through a per-session `watch-cli --messages` watcher; see the invariant above.
- **Watcher backoff and "I'll take a while"** *(#217)* — re-arming an unchanged ask waits
  longer each time (30 min → 1 h → 2 h → 4 h), and the human can stop a Copilot ask's
  watcher for good or ask it to wait quietly until a time. See the watcher invariant above and the watch-stop
  invariant in `attention-and-later.md`. A native-notification stop action was left out: notification buttons
  are answers today, and mixing in a non-answer needs its own design.
- **Backstop hooks** *(#10 + #21)* — `src/hook.ts` + `src/hook-cli.ts`, installed opt-in by
  `scripts/install-hooks.sh` (dry-run by default; *#206:* the app runs it only to move hooks a
  Setup runtime already installed, on the human's click, and `--move-only` makes the
  installer itself refuse, under the setup lock, where there are none). #10: a `Notification` hook arms a
  grace-windowed backstop item when a session is stuck at a permission prompt; it is
  self-clearing, rate-limited and janitored, so the badge stays trustworthy. #21: `stop`,
  `prompt-submit` and `session-start` nudge an idle agent to call `pending()`, and the
  `watch` subcommand (asyncRewake, exit 2) wakes it the moment you answer. The two legacy
  untracked `~/.claude/hooks/agent-inbox-*.sh` scripts are superseded — `--migrate` retires
  their settings entries. *(#155)* The installer's dry run stays side-effect free: its
  selftest gets a throwaway database, because opening the hub creates and migrates it.
  `--apply` writes through a symlinked `settings.json` (backup, staged copy and rename beside
  the target), refuses a dangling, non-regular or read-only target, and checks every write
  before it reports success. *(#218)* An install never adds its set beside another Agent
  Inbox install's: two sets run every hook twice. Both modes sort every agent-inbox-shaped
  entry with ONE rule, `sortHookEntries` in `runtime-config.mjs` (checkout mode calls it as
  `foreign-hooks` under the selftest-proven Node): own; replaceable (a verified Setup
  runtime's, a checkout's — `dist/hook-cli.js` beside a `package.json` named `agent-inbox`
  — or a dead `…/dist/hook-cli.js` whose entry or Node no longer resolves); unverifiable
  (a `…/dist/hook-cli.js` that runs but does not verify); or another tool's. Its launcher
  classification is `src/agent-hosts.ts`'s with Setup's `unknown` split into dead, elsewhere
  and unknown (`test/agent-hosts.test.ts` holds them to agreement). *(#232)* A
  `<dir>/dist/hook-cli.js` beside a runtime manifest is never another tool's: outside the
  runtime root it is `elsewhere` — replaceable, and own only to that folder's own
  installer — when `verifyPayload` passes (product `agent-inbox-runtime`) and the command
  is that folder's Node, else `unknown`; Setup reports both as `unknown`. Verification
  stays strict (a Finder `.DS_Store` fails it), so the refusal lists each unverifiable
  entry with its command and, for a runtime folder (under the root or not) that does not
  verify, the verifier's reason and the fix: delete what was added or reinstall it.
  *(#228)* A path
  is dead only when `statSync` on it as written fails too: `realpathSync` applies `..`
  before the symlink in front of it, so a working `<symlinked folder>/../bin/node` is
  `unknown`, never dead. Replaceable entries refuse
  (exit 1, nothing written) until `--replace-existing`, which strips exactly them by
  command + args plus the installer's own and adds one set; unverifiable ones always
  refuse; another tool's are never removed (checkout mode never refuses for them; packaged
  mode still does without the flag, as before). Every refusal is one `HookRefusal` whose
  FIRST printed command is the one-step `--replace-existing`; each other install's own
  `--apply --uninstall` follows only when it can succeed now — never a runtime's while
  anything else shaped like ours is present, because every runtime version's uninstall
  refuses then. Packaged `--uninstall` keeps that refusal and names the checkout. `--force`
  keeps its exact meaning, and `--replace-existing --uninstall` is a usage error (exit 2).
  *(#240)* So are `--move-only` with `--uninstall` or `--force`, refused by the shell in both
  modes before the lock or any preflight: a runtime never forwards `--force`, and a helper
  refusal reaches the caller as exit 1. `--move-only` without `--apply` is a dry run that
  exits 1 where there is nothing to move.
