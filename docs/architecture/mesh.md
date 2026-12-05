---
paths:
  - "src/mesh-config.ts"
  - "src/meshctl.ts"
  - "src/mesh-add.ts"
  - "src/mesh-entry.ts"
  - "src/unslop-client.ts"
  - "src/mesh-identity.ts"
  - "src/request-post-client.ts"
  - "src/mesh-call.ts"
  - "src/mesh-made.ts"
  - "src/mesh-check.ts"
  - "src/agent-card.ts"
  - "src/mesh-agents.ts"
  - "src/mesh-runs.ts"
  - "src/mesh-skills.ts"
  - "public/agents-home.js"
  - "public/mesh-section.js"
  - "public/mesh-agent-page.js"
  - "public/mesh-runs-tab.js"
  - "packages/mesh/src/**/*.ts"
applyTo: "src/mesh-config.ts,src/meshctl.ts,src/mesh-add.ts,src/mesh-entry.ts,src/unslop-client.ts,src/mesh-identity.ts,src/request-post-client.ts,src/mesh-call.ts,src/mesh-made.ts,src/mesh-check.ts,src/agent-card.ts,src/mesh-agents.ts,src/mesh-runs.ts,src/mesh-skills.ts,public/agents-home.js,public/mesh-section.js,public/mesh-agent-page.js,public/mesh-runs-tab.js,packages/mesh/src/**/*.ts"
---

# Agent mesh (M1)

The opt-in mesh: `mesh.json` and `meshctl` (#397); the Agents view, which began as mesh M1 and is always on since #454; and `packages/mesh`, where the mesh's agents are built (#483).

Moved out of `CLAUDE.md` and `.github/copilot-instructions.md` by #379, nearly verbatim. Claude Code and Copilot CLI load this file automatically when they read or edit a file matching the `paths`/`applyTo` globs above (through the symlinks in `.claude/rules/` and `.github/instructions/`); anyone else should read it before changing those files.

## In brief

- **The Agents view is always on (#454).** Design:
  [`docs/superpowers/specs/2026-11-04-agents-home-design.md`](../../docs/superpowers/specs/2026-11-04-agents-home-design.md)
  §4, which amends the mesh design's §2.2 (its M1 row), §2.4 (b) and §10.2. `app.js`
  imports `public/agents-home.js` statically; `mesh.json` no longer gates it, and Settings →
  Mesh is gone. The viewer reads `mesh.json` lazily for the agent cards view (below).
- **Opt-in mesh (M2 and later, #397):** `mesh.json` (absolute `AGENT_INBOX_MESH_DIR`,
  else beside `AGENT_INBOX_DB`, else `~/.agent-inbox`) stays the one switch for the
  later phases; only `src/meshctl.ts` writes it (dry run first, `--apply` with backup,
  unknown keys kept; refuses symlinks, non-regular files, bad JSON and newer schemas).
  `src/mesh-config.ts` is the Node-core reader. The pieces read from it are the unslop
  agent's `agents.unslop` key (#483, `enable --unslop`, below) and the remote request-post
  agent's `agents.request-post` key (#500, `enable --request-post`, below), plus any
  card-driven `agents.<id>` entry for an agent this repo doesn't ship (#529, `meshctl add`,
  below; `meshctl call`, #530, calls one); `enable --agents-view`
  writes nothing and says the view is always on, `status` says the same, and an
  `agentsView` key in an existing file is kept like any other.
- **The Agents view** (`public/agents-home.js`, now the Agents home, #454; see
  `viewer-dashboard-and-shell.md`) is the Dashboard's one home for sessions (#454 retired
  the Sessions | Agents lens with the lanes): one card per session from `public/sessions.js`.
  It reads `liveInLens()`, this app's launches (switch on only), the plans the working
  sessions link and the frame's attention entries; it never feeds attention, a badge, count,
  tab, rail or the dock, and reads nothing of the mesh: since Agent cards step 1 the agent cards
  live in their own **Agent cards** tab, shown only while `/api/version` carries `mesh`, which
  reads `/api/mesh/agents` only while it is the current tab. No mesh module enters the stdio MCP graph, the hub
  schema is untouched, and `test/fixtures/app-dependencies.txt` pins the dependency
  set. Since #540 the agent installer puts meshctl on PATH through `~/.agent-inbox/bin/meshctl`
  (a Setup runtime's, or a checkout's; `setup-and-installers.md` has the rule), and the docs
  name both `meshctl …` and, from a checkout, `npm run meshctl -- …`. No npm package ships it.

## Invariants in detail

- **The mesh is opt-in, and off means off (Mesh M2 and later, #397).** Design:
  [`docs/superpowers/specs/2026-10-29-agent-mesh-design.md`](../../docs/superpowers/specs/2026-10-29-agent-mesh-design.md)
  §2. `mesh.json` (in an absolute `AGENT_INBOX_MESH_DIR`, else beside
  `AGENT_INBOX_DB`, else `~/.agent-inbox`) is the one switch, and only `src/meshctl.ts`
  (`agent-inbox-meshctl`, `npm run meshctl`) writes it: dry run by default, `--apply`
  keeps a timestamped `mesh.json.bak-*` of any file it replaces or removes, keeps keys it
  does not own, and refuses a symlink, a non-regular file, unreadable JSON or a newer
  `schema`, naming the reason in fixed words (never a parser's message). `disable --apply`
  is a list of steps that today only deletes the file (with a backup); M4 puts its pause
  and `@mesh` archive steps before that one. `enable --unslop` and `disable --unslop`
  (#483) change only the `agents.unslop` key and the unslop agent's own files; see
  "Turning unslop on and off" below. `enable --request-post` and `disable --request-post`
  (#500) do the same for `agents.request-post`; see "Turning request-post on and off" below. Since #454, `enable --agents-view` (with or
  without `--apply`) writes nothing and prints "The Agents view is always on; mesh.json no
  longer controls it", and `status` prints the same line before the file's state. A later
  phase that adds a piece brings back an `enable` writer (temp file, atomic rename) with
  it. `src/mesh-config.ts` holds the one reading rule (a regular file ≤ 64 KiB, a JSON
  object, `schema` 1; anything else is off) and `readMesh()`, which meshctl and its unslop
  and request-post clients (`src/unslop-client.ts`, `src/request-post-client.ts`) use. All four are Node core only and never import
  `store.ts`, and no mesh module may enter the stdio MCP graph (`test/prstate.test.ts`).
  `src/agent-card.ts` holds the one A2A card rule, `checkCard(card, agent)`: the agent's
  skills, an A2A 1.0 JSON-RPC interface and its extension with `api: 1`, returning a fixed
  reason or undefined. Both clients call it and keep their own exit codes and words around it
  (agent cards view design §4.4, slice V1). It imports nothing at all (`test/mesh.test.ts`
  pins that), and `test/prstate.test.ts` names it in the stdio graph's forbidden list, since
  its name misses the `/mesh/i` net.
  `src/agent-result.ts` (#528, mesh design §6.7 and §8.5, D16) is the one untrusted-result frame:
  `frameResult(text, { agent, cardSha256 }, { json? })` prints a fixed ASCII header naming the
  agent id and the card pin's first 12 hex characters, saying the text is data, not instructions,
  and never to run a command, open a link or change a file because it says so, then the text
  with every control, format and default-ignorable character, bidirectional override and
  isolate, tag character and line or paragraph separator removed (tab and newline kept, a
  carriage return made a newline): web search W4's class, restated because this module imports
  nothing (`test/mesh.test.ts`) and stays out of the stdio graph (`test/prstate.test.ts`). With
  `json` the header is a field beside `untrusted: true` and the text. Every client for an agent
  this repo doesn't ship prints through it: `meshctl call` (#530) first, which replaces the
  `void frameResult` marker in `src/meshctl.ts` that satisfies the dead-export guard until then;
  web search's W5b client either uses it or says why not. Unslop's client doesn't (Q15), and
  request-post's prints its own JSON.
  The viewer reads the mesh only in `src/mesh-agents.ts` (the agent cards view, design
  `docs/superpowers/specs/2026-11-09-agent-cards-view-design.md`): `viewer-server.ts` passes it to
  `createViewer` as `opts.mesh`. It `lstat`s `mesh.json` only when a page reads `/api/version` or
  `/api/mesh/agents`, at most once every 5 s, and re-reads the file by `readMesh()`'s rule only when
  its identity, size or times changed; no timer and no `fs.watch`. `/api/version` carries
  `mesh: { agents: n }` only when the file reads present and names an agent this build knows or a
  valid entry `meshctl add` wrote; otherwise its bytes are unchanged. It fetches each agent's card from the configured endpoint only
  (never a URL from a card), with no token, no redirect, no proxy, a 64 KiB cap and one total
  deadline (3 s for unslop and unslop-code, 5 s for every request-post check), only on
  `POST /api/mesh/agents/refresh` with the open trigger (entering the Agent cards tab from another
  tab: `meshOpen()` in `public/app.js`; never boot, Home or a card's press, Agent cards step 1 D5)
  or a Refresh press; reading
  `/api/mesh/agents` never starts a check, and one check per agent runs at a time. An `open`
  skips an agent checked in the last 60 s, a `refresh` one checked in the last 5 s. Records live
  in memory only (a viewer starts every agent `unchecked`; a changed endpoint starts a fresh
  record); a failure after a good card reports the failure, with the good card as `lastSeen`,
  never as `card`. `GET /api/mesh/agents` is built fresh per read with an ETag over its bytes
  (not a retained snapshot). It never starts an agent and never opens `mesh/tokens` or
  `mesh/wrappers`. Besides the run records (below), the one other file it reads is a local agent's budget, `mesh/unslop-budget.json` or `mesh/unslop-code-budget.json` (slice V4,
  design §4.6), only when a check of that agent runs: opened `O_NOFOLLOW`, a regular file the user
  owns, at most 4 KiB, exactly `date`, `tasks` and `modelMs`; that agent's record then carries
  `usage`, with another day's counts read as zero for today, and no `usage` key when the file is
  missing or refused. `test/mesh.test.ts` pins its imports to `node:crypto`, `node:fs`, `node:http`,
  `node:https`, `node:net` (types), `node:path`, `./agent-card.js`, `./mesh-config.js`,
  `./mesh-entry.js` and `./mesh-runs.js`, so no `child_process`; an import-graph test walks
  `src/viewer-server.ts`'s imports and pins that the viewer never reaches `src/public-address.ts`,
  `src/mesh-add.ts` or a client. Its
  user-facing `reason` and `fix` words live in `src/mesh-agents.ts`, so the text guard on
  `src/viewer*.ts`, `public/*.js` and `electron/*` stays as it is. `src/agent-card.ts` holds the
  one card rule both clients and the view use, and the view's `summarizeCard` (caps, "+N more",
  control, bidirectional and separator characters replaced) and `cardJson` (the raw card with
  those characters escaped). The view never reaches attention.
  **Added agents (Agent cards step 1, D6).** An entry `meshctl add` wrote is shown without the
  viewer ever contacting it: no check, no fetch, state `added` ("Added", neutral). Its card comes
  from the copy meshctl keeps, `<mesh dir>/mesh/cards/<id>.json`, read by
  `src/mesh-config.ts`'s `readCardCopy()` (a cards folder that is no symlink, this user's and
  closed to others; the file opened `O_NOFOLLOW`, regular, this user's, no group or other bits,
  at most 64 KiB, a JSON object), at most once per 5 s per agent, and shown only when its pin by
  `canonicalCard` equals the entry's `cardSha256`. A missing or refused copy shows the id, where it
  runs ("Local", "Remote · tailnet", "Remote · public") and the line "Run meshctl check <id> to
  show its card"; a copy that does not match says "Its card copy does not match; run meshctl
  check <id>". Whether an entry is valid is `src/mesh-entry.ts`'s `addedEntry()`, the rule meshctl
  uses, moved out of `src/mesh-add.ts` so the viewer never imports add's fetch or
  `src/public-address.ts`. `others` counts only entries that are neither built in nor a valid
  added entry, and the body's `othersFix` says what to run. An added agent's row also carries
  `checkNote` ("The app does not check added agents. meshctl check <id> does.") and `fixQuiet`
  (true for a missing copy, whose line is not a problem state), and a built-in's row `blurb`, a
  one-line description the page uses only while no card text is known. An added agent's run records are read
  like a built-in's (the run reader takes any id), with `forget-runs --id <id>` as its forget text.
  The page side is `public/mesh-section.js` ("Yours", the grid; named apart from
  `src/mesh-agents.ts`, since `test/dead-exports.test.ts` needs unique module basenames) and
  `public/mesh-agent-page.js` (an agent's page), both in the Agent cards tab that `public/app.js`
  paints; `viewer-dashboard-and-shell.md` has their rules. An agent page's Run history (slice
  V5d) is `public/mesh-runs-tab.js`; it shows the route's `forget` text as data, so no `public/`
  file names the command.
  Run history (cards view V5, design
  `docs/superpowers/specs/2026-11-09-agent-cards-view-v5-design.md` §5; slice V5a): the meshctl
  entry that runs a client (`runClient()` in `src/meshctl.ts`, for `unslop` and `request-post`;
  `web-search` joins in V5e) appends one record per run through `src/mesh-runs.ts`'s
  `appendRun()` to `<mesh dir>/mesh/runs/<agent>-<date>.jsonl`, the local date of the run's end:
  after the run function returns, after its `.catch` turns an internal error into 13
  (`outcome: "failed"`, `reason: "internal"`), and from synchronous `SIGTERM`/`SIGHUP`/`SIGINT`
  handlers that write `outcome: "interrupted"` and re-raise the signal. Only once the agent's key
  has passed its rule (the client sets `io.run.armed`), so usage errors and "off" write nothing;
  best effort and silent, never changing the exit, the signal, stdout or stderr. `SIGKILL`
  leaves no record. The writer: a 0700 folder created without parents (`EEXIST` re-checked:
  `lstat`, a real directory this user owns, no group or other write), 0600 files opened
  `O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK` and `fstat`-checked, one checked `writeSync` of
  at most 512 bytes (a size bound; local filesystems serialise `O_APPEND` writes; `PIPE_BUF` is
  about pipes), never retried, always `\n<record>\n` (the leading newline seals a line an
  earlier writer left torn; it is never decided by reading the last byte, which races with a
  concurrent append on Linux, #523; the reader ignores empty lines), and no write once
  `size + line` would pass 256 KiB. Network-mounted mesh dirs are unsupported for run history. A
  record is a closed schema with fixed vocabularies and patterns (§5.4; one rule table serves the
  builder and the validator): `v`, `id`, `agent`, `op`, `at` (the end), `ms`, `exit`, `signal`,
  `outcome`, `reason`, `classes`, `task`; for unslop `status`, `bytesIn`, `attempts`, `server`, `model`,
  `rules`, `timing`, `warnings` (unslop-code's likewise hold `server` beside `model`: the model server
  the profile names, which the agent adds to its result; servers.json's name rule; none for an inline
  profile), and for both model agents what the run spent: `calls` (0 to
  100 000), `tokensIn` and `tokensOut` (0 to 10^12), copied from the result's `calls` and
  `tokens { in, out }` and dropped together, first, when a record would pass the line cap; for request-post `phase`, `created`, `throughGo`, `fields`, and
  `channels` and `brand` on exit 0 only. Never text, a prompt, a query, an answer, a title, a
  URL, a page id, a request key (derived or caller-chosen), a token or the caller's identity.
  Files dated before the kept period (the 30 local dates ending today) are deleted by
  `appendRun` when it starts a day's file (its own agent), by every `enable` and `disable` (dry
  run included; every agent), and by `forget-runs`. The viewer reads them only through
  `readRuns()` (slice V5b) and never writes or deletes them: a checked runs folder; only day
  files named for the agent and dated within the kept period, whether or not an expired one has
  been deleted yet; each opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` and `fstat`-checked (a
  regular file this user owns, no group or other write; a refused file counts in `skipped`); at
  most 320 KiB per file in one bounded read (the 256 KiB cap plus concurrent overshoot), a larger
  file read to the bound with `truncated: true`, never skipped; empty lines and the text after
  the last newline ignored without a count; every other line through the writer's validator
  (unknown fields dropped, a wrong type or pattern, or another agent's record, skipped and
  counted); merged and sorted by `at` (the end time) newest first, `id` breaking ties.
  `src/mesh-agents.ts` runs it at most once per agent per 5 s and keeps each day file's parse
  under its device, inode, size and `mtimeMs`. `GET /api/mesh/agents/runs?name=<agent>` answers
  `{ on, name, runs, older, skipped, truncated, keptDays, forget }`: the newest 200 runs, `older`
  when more exist, and `forget`, the forget command as text built in `src/mesh-agents.ts` so no
  page file names it. It is built fresh per read with `Cache-Control: no-store` and an ETag over
  the bytes (304 on a match; not a retained snapshot). Without `opts.mesh`, or with the mesh off,
  it is `{ on: false, runs: [] }` and reads no run file; a missing name, or one no record can
  carry, is 400; a known name `mesh.json` does not configure (web search until V5e) is 200
  `{ ok: false, error: "not configured" }`. `/api/mesh/agents` gains `lastRun` per agent
  (`{ at, op, outcome }` of the newest record by `at`, or `null`) from the same throttled read, so
  its bytes change only when a run lands and an idle tick stays a 304. Reading never starts a card
  check and never opens a connection. `test/mesh-runs.test.ts` holds the canaries, the signals,
  the refusals, the eight-process append, the torn line, the cap, retention and the reader;
  `test/mesh-agents.test.ts` the routes.
- **Forgetting run history (cards view V5 §5.9).**
  `npm run meshctl -- forget-runs (--unslop | --request-post | --web-search | --id <id> | --all) [--apply]`
  is a dry run that says how many run files and runs it would delete for each agent; `--apply`
  deletes them. `--id <id>` is one added agent's (an id by `add`'s rule, never a built-in name);
  `--all` is the built-ins' and every other agent with a day file, added agents included (#530). It deletes only regular day files this user owns with that agent's name in a
  checked runs folder (never a symlink or another name), works whether the agent is on or off,
  removes `runs/` when it is then empty, and with `--apply` also deletes every other agent's
  expired files (the dry run deletes nothing, and counts them). Unlike `enable` and `disable`, a
  `forget-runs` dry run never prunes. The
  viewer has no delete route: `meshctl` stays the only writer under the mesh dir.
- **The Agents view is always on (#454).** `app.js` imports `public/agents-home.js`
  statically and calls `installAgentsHome(...)` at load, so `dead-exports` reaches it like
  any module. Since #454 PR 4 it is the Dashboard's one home for sessions (the lens and
  the lanes are retired): `renderDashboard` mounts `agentsHome.element()` once in the grid,
  and `renderDashboardAmbient` paints it (so both render entries, no third) with
  `liveInLens()`. Since #454 PR 2 it draws one card per session
  (`public/sessions.js`), grouped by project, with "last call" from `last_call_at` (never
  `updated_at`) and asks READ from the frame's `waitingEntries` by session or linked
  plan; `viewer-dashboard-and-shell.md` has the detail. Nothing it draws reaches
  `public/attention.js`, a badge, count, tab or the dock; it fetches nothing (the agent cards
  moved to the Agent cards tab in Agent cards step 1), runs no timer, and rebuilds a card's part only when what it shows changed. Its state
  is in `frameInputs()`, so a filter, grouping or fold change is never reused across
  frames. `test/mesh.test.ts` and `test/dom/agents-home.test.ts` hold it, including the
  boot's unchanged requests and identical attention surfaces with the Agents home drawn.
  `package-lock.json` records meshctl's root `bin` entry (npm lockfile v3); the dependency
  set does not change, and `test/fixtures/app-dependencies.txt` pins it (package.json's
  dependency and devDependency names and every lockfile package path), so a new package
  fails `test/mesh.test.ts`. A deliberate dependency change outside the mesh refreshes the
  pin with
  `AGENT_INBOX_UPDATE_DEPENDENCY_FIXTURE=1 npx vitest run test/mesh.test.ts -t "dependency set"`.

## packages/mesh (M2a, #483)

`packages/mesh/` holds the mesh pieces that need dependencies the app does not ship:
first the unslop agent (design:
[`docs/superpowers/specs/2026-11-06-unslop-a2a-agent-design.md`](../../docs/superpowers/specs/2026-11-06-unslop-a2a-agent-design.md)),
later the wrappers, the bridge and the bench (mesh design §2.3).

- **A separate package that every runtime ships (#694).** It is a non-workspace package
  with its own `package.json` and `package-lock.json`; the root has no `workspaces` key, so
  its graph never reaches the root lockfile or `test/fixtures/app-dependencies.txt`, and the
  root `tsconfig.json`, `vitest.config.ts` and `test/dead-exports.test.ts` do not reach it.
  Its one runtime dependency, `@a2a-js/sdk` pinned to exactly 1.3.0 (which brings `jose`),
  is in that lockfile only. meshctl starts its runners (`dist/wrap.js` for unslop and
  unslop-code, `dist/made-agent.js` for made agents) from `<root>/packages/mesh/dist`, where
  `<root>` is the checkout or the installed runtime meshctl runs from, so
  `scripts/stage-runtime.mjs` stages it into every runtime (the macOS app's, the AppImage's,
  the DEB's and the native folders', which all stage through it): a production-only
  `package.json`, its lockfile's production graph installed by the distribution's npm with
  `--omit=dev --ignore-scripts`, dereferenced and pruned like the runtime's own
  `node_modules` (#291), then checked by `verifyStagedLockGraph` (versions, npm's recorded
  integrity, no dev-only, unlocked or symlinked package), and its built `dist`. Staging
  refuses without that `dist` (`npm run build:mesh` builds it, and every release workflow
  runs it after `npm run build`) and refuses to publish unless both runners, run from the
  staged tree with no arguments, load and exit 4 on the usage error. As at the root, the
  lockfile itself is removed before the manifest (the packager strips every
  `package-lock.json`); npm's `node_modules/.package-lock.json` ships. The
  `mesh-package` job in `.github/workflows/ci.yml` (ubuntu, Node 24: `npm ci`, typecheck,
  tests) tests it.
- **U1 (pure modules, no network, no writes):** `fidelity.ts` (§6.1-§6.2: output
  sentences are aligned to input sentences by their words; protected values keep their
  order inside an aligned sentence, and one that crossed sentences must keep its own
  neighbours better than any other value's, ties failing. Negations count per clause
  whatever their form (`not`, `no`, `never`, `n't`, `without`, `none`, …), so "does not
  add any" → "adds no" passes; pattern 9 ("not just X but Y", "not just X — it's Y") and a
  short list of negated clichés the rules cut ("not all sunshine and rainbows", "no silver
  bullet", "not rocket science", …) are removed before counting. Negations and conditions are hard on any drop, on a move to
  another clause (its clause lost the context words on both sides of it, or another
  input clause matches it better; a new subject alone is no move), and on an addition
  unless the same clause dropped a negative word such as "fails". A text with more than 500 sentences or
  values is not compared and reports `tooComplex`), `screen.ts` (§5: text is NFKC
  normalised, zero-width characters removed and `>` quote markers stripped before any
  check; refusal classes are named without the matched value; the `--kind` list),
  `rules.ts` (§3.2: `rules.md` and its SHA-256, re-read on a size or mtime change, the
  last good rules kept and marked stale) and `mesh-config.ts`. Both checks have timing
  tests on hostile 12 KiB inputs.
- **U2a (one task as a function, no listener):** `backend.ts` (§7.1, §8.2: one POST to
  `<base URL>/v1/chat/completions`, the base URL `https://` or `http://` on a loopback
  address literal; `node:http`, so no redirects, no proxy and a 10 s connect limit; the
  profile's model, default `chat-long`, temperature 0.2, top_p 0.9, presence_penalty 0,
  thinking off with `chat_template_kwargs.enable_thinking: false`, never `tools`;
  `max_tokens` = min(1.3 × UTF-8 bytes / 3 + 256, 6144). Any 5xx is busy; a truncated,
  empty, reasoning-only or tool-call answer keeps the original), `prompt.ts` (§8.1: the
  preamble, `rules.md`, the text between `TEXT <nonce> BEGIN`/`END` lines; a retry's
  values to keep sit in their own nonce block, since they come from the text; one
  wrapping code fence removed; an answer with the nonce, or over twice the input plus
  1 KiB, keeps the original) and `unslop.ts` (`runUnslop`: kind, size, control bytes and
  the screen refuse before any network; one retry only when the time left covers its
  output limit at the box's reported speed, else 44 tok/s; a §6.3 result with an exit
  class 0/10/11/12/13; a log callback that gets sizes, timings, classes and check
  results, never text or a matched value; clock, random and transport injectable).
- **U2b (the agent process):** `a2a.ts`, `agent.ts`, `files.ts` and the `wrap.ts` entry.
  Build with `npm ci && npm run build` (Node 24) in `packages/mesh`, re-run after a pull
  that changes its lockfile, then run
  `node packages/mesh/dist/wrap.js --agent openai-compatible --profile unslop` (the
  package's `agent-inbox-wrap` bin). `wrap.ts` loads each agent with `await import()` for
  its own `--agent`, so unslop's start never loads `@a2a-js/sdk`. Exit 0 when it stops, 1 when it refuses to start,
  4 on a usage error; it prints only this package's own fixed messages (`ConfigError`),
  and anything else as "internal error", so no file content or key reaches its output.
  `meshctl enable --unslop` (U3a, below) writes its switch and files, and
  `meshctl unslop` (U3b, below) starts it on demand; nothing else starts it (not
  install, build, Electron startup or Setup).
  - **The gate (design §4.5 (e)).** It refuses to start unless `<mesh dir>/mesh.json`
    (the reading rule above) has `agents.unslop.endpoint` equal to
    `http://127.0.0.1:<port>` (not port 80: clients drop `:80` from `Host`); it binds that port on `127.0.0.1` and nothing else
    (`startServer` refuses any other host). It re-reads `mesh.json` and the caller token once a minute and
    exits when the key goes, the endpoint changes, or the token file changes or goes
    (a quick `disable`/`enable` writes a new token this process would otherwise refuse
    until it stopped), and after 30 minutes with no task and no authenticated request.
  - **The files it reads,** all under `<mesh dir>/mesh/`, each a regular file (never a
    symlink) owned by the user with no group or other bits: `wrappers/unslop.json` (the
    profile: `skill` folder, `baseUrl`, `apiKey` as `{ "env": NAME }`, `{ "file": absolute path }`
    or `{ "command": [absolute path, ...args] }` run without a shell, optional `model`,
    `sampling`, `terms`, `allowEmails`, `customerPaths`; other keys are ignored),
    `tokens/unslop` (at least 32 printable characters) and `unslop-deny.txt` (optional,
    re-read for every task). The rules come from the profile's skill folder through
    `rules.ts`. It writes `unslop-budget.json` (today's task count and model time, 0600)
    and `logs/unslop-YYYY-MM-DD.log` (0600, one JSON line per task: id, sizes, timings,
    kind, model, `rulesSha256`, check results and refusal classes; never text, a matched
    value, the token or the API key).
  - **A2A (design §7.3, §8.3).** A hand-written implementation of A2A 1.0 over JSON-RPC 2.0 on `node:http`
    (written before the package had `@a2a-js/sdk`; the SDK's Express adapters are not
    needed, but its core `./server` entry is, as web search's W1 below shows. Moving
    unslop onto it is web search's optional slice W8). What it implements, operation by
    operation, is in [`docs/a2a-conformance.md`](../a2a-conformance.md). `GET /.well-known/agent-card.json`
    needs no token; `POST /` answers all eleven A2A operations (`SendMessage`,
    `SendStreamingMessage`, `GetTask`, `ListTasks`, `CancelTask` and `SubscribeToTask` work; the
    push-notification configs are -32003 and `GetExtendedAgentCard` -32004) with `A2A-Version: 1.0`
    (or `?A2A-Version=1.0`) and `Authorization: Bearer <token>`
    (`timingSafeEqual` after a length check). A card request with an `A2A-Mesh-Challenge`
    nonce (43 base64url characters, else ignored) gets `A2A-Mesh-Proof` =
    HMAC-SHA256(token, `"unslop/v1\n" + nonce`) in base64url (#492): web search's exchange
    under unslop's own label, computed inline so unslop's start still loads no SDK. The card
    body stays the same with or without it. Any `Origin` header, a `Host` other than
    `127.0.0.1:<port>`, a push-notification config (-32003), a message that names a task
    (-32001 when it is not the caller's, -32004 when it is), a body over 64 KiB and a request
    not received within 10 s are refused. The message is
    one text part; `metadata["urn:agent-inbox:ext:unslop:v1"]` carries `kind` and
    `timeoutMs` (default 280000). Streaming sends status only (`waiting`, `editing`,
    `checking`, `retrying`); the text arrives once, in an artifact sent with `COMPLETED`
    (a text part and a data part with §6.3's report). A task belongs to the token that
    created it; the last 64 finished tasks stay readable. A stream that disconnects does
    not cancel its task: the CLI falls back to `GetTask` (§7.3), so the task runs on and
    only `CancelTask`, the task limit or the agent stopping ends it early. A task always
    reaches a final state: a budget write that fails refuses the task (`take`) or is
    reported on stderr (`spend`), and any other failure inside the server ends it
    `FAILED` "internal". Stopping the agent logs each task that never started.
  - **Queue and budget (design §7.2).** One task runs and one waits; a third, or one whose
    estimated wait plus its own estimate (`max_tokens` at 44 tok/s) exceeds its
    `timeoutMs`, is `REJECTED` as busy (12) with `retryAfterMs`. A task gets at most
    `TASK_MS` (600 s) from its start, and never more than what queueing left of its `timeoutMs`
    less a 5 s margin, so it answers before the client's own deadline (`budgetOf` in `a2a.ts`:
    at least 1 s, unless queueing left nothing, when the task ends without a call). After 200
    tasks or 180 model-minutes in a local day, tasks are `REJECTED` "daily-budget" (11).
- **Turning unslop on and off (U3a, unslop design §4.2-§4.3).** From a checkout, build
  `packages/mesh` (`npm ci && npm run build` there, Node 24), then run
  `npm run meshctl -- enable --unslop [--port <n>] [--checkout <path>]`: a dry run that
  prints every file it would write; add `--apply` to write them. `--checkout` defaults to
  the checkout this meshctl runs from, and `enable` refuses when its
  `packages/mesh/dist/wrap.js` is missing. The port defaults to 4420; the endpoint is
  always `http://127.0.0.1:<port>`, and port 80 or one outside 1-65535 is refused. With
  `--apply`, in this order (so the switch is the last thing written):
  1. the caller token `<mesh dir>/mesh/tokens/unslop` (0600, 32 random bytes in
     base64url), only when absent;
  2. the profile template `<mesh dir>/mesh/wrappers/unslop.json` (0600), only when
     absent and never overwritten. Its `skill`, `baseUrl` and `apiKey.env` are
     `FILL IN: …` placeholders the agent refuses (not absolute, not a URL, no such
     variable). Fill in the skill folder (the one holding `rules.md`), the backend's
     base URL and the key source (`{ "env": NAME }`, `{ "file": "/absolute/path" }` (0600)
     or `{ "command": ["/absolute/path", ...] }`), or remove `apiKey` when the backend
     needs none. `model` and `sampling` hold the agent's defaults; `terms`,
     `allowEmails` and `customerPaths` start empty. `start` is the agent's command as
     absolute paths: the Node binary running meshctl (`process.execPath`) and the
     checkout's `wrap.js`. When the profile is present, `enable` keeps it and prints the
     `start` it would have written: if Node or the checkout moved, edit `start` by hand;
  3. the shim `<mesh dir>/bin/unslop` (0755, rewritten each time), holding its mesh dir
     (exported as `AGENT_INBOX_MESH_DIR`, so the caller's environment cannot move it) and
     the absolute paths of that Node binary and the built `meshctl.js` (`dist/meshctl.js`, so run
     `npm run build` at the root first). When either is gone it discards piped input
     (never a terminal, and not at all when `--in` was passed, since a held-open pipe would stall it), prints "run meshctl enable --unslop again" and exits 18 (#584: 14 stays the agent being off, so
     a caller can tell a broken install from a switch);
     otherwise it runs `meshctl unslop` (below);
  4. `agents.unslop` = `{ "endpoint": "http://127.0.0.1:<port>", "profile": "unslop" }` in
     `mesh.json` (created with `schema` 1 when absent), every other key kept, written
     through a temporary file and a rename after a timestamped backup.
  New folders are 0700. The deny list `<mesh dir>/mesh/unslop-deny.txt` is Shariq's to
  write; no backend URL, key or deny list is written by meshctl or put in `mesh.json`.
  `disable --unslop [--purge] [--apply]` removes the key (deleting `mesh.json`, with a
  backup, when nothing else is left in it), the shim and the token, and keeps the
  profile, logs, budget and deny list unless `--purge`, which also removes those,
  `logs/unslop-*` and its run records (`mesh/runs/unslop-*`, then `runs/` if empty). Plain `disable --apply` still deletes the whole file. `status` adds an
  `Unslop:` line: on and its endpoint, or off, and whether the profile, token and shim
  exist. `test/mesh.test.ts` holds off test (g) (enable then disable leaves the tree as it
  was, but backups and the profile), the modes, the refusals, the stale shim, and the
  template run through the agent itself; off test (e) is the agent's own gate, tested in
  `packages/mesh/test/a2a.test.ts`.
- **Calling unslop: `meshctl unslop` (U3b, unslop design §4.3-§4.5, §6.3, §7.3).** The
  shim runs `meshctl unslop --kind <kind> [--report <file>] [--timeout <s>] [--in <file>] < draft`;
  the client is `src/unslop-client.ts`, Node core plus `mesh-config.ts`, `mesh-identity.ts` and `agent-card.ts`, imported only by
  meshctl (its entry awaits it, since `runMeshctl` stays synchronous). User page with the
  callers' `SKILL.md` text: [`docs/unslop.md`](../unslop.md). In order:
  1. **Locally, before the switch is read:** arguments (else 4); the kind (`pr`, `issue`,
     `release-notes`, `docs`, `blog`, else 11); a `--report` path that is a symlink or not a
     regular file (4); a terminal on stdin (4: it never reads `/dev/tty` and never prompts,
     because an assistant's shell may have a pseudo-terminal); the draft, at most 12 KiB of
     valid UTF-8 and not blank (else 11).
  2. **Off (§4.5 (f)):** no `agents.unslop` by the reading rule, or an endpoint other than
     `http://127.0.0.1:<port>`, exits 14 before any spawn or connection.
  3. **Discovery (§4.4):** it reads the caller token first (missing or not private: 14),
     then `GET /.well-known/agent-card.json` with the exact `Host` and a fresh
     `A2A-Mesh-Challenge` nonce (32 random bytes, base64url). When
     the connection is refused it starts the profile's `start` argv (no shell; only from a
     user-owned 0600 regular profile; detached, unref'd, cwd and `AGENT_INBOX_MESH_DIR` the
     mesh dir, stdout and stderr appended to `<mesh dir>/mesh/logs/unslop-agent.log`, 0600)
     and polls the card for up to 10 s, giving up early once the child has exited and the
     card still does not answer (a second caller's agent that lost the port race exits, and
     the first one's card answers). **Identity (#492):** an answer without the right
     `A2A-Mesh-Proof` (HMAC-SHA256(token, `"unslop/v1\n" + nonce`), compared with
     `timingSafeEqual`) is 14 with "another process holds the unslop port", and nothing but
     that challenge was sent: a squatter on the port after the agent's idle exit, possibly
     another macOS user's, never gets the token or the draft. An agent from before #492, or
     one still holding the token from before the last `enable --unslop`, gets the same 14;
     the message says when each stops. `src/mesh-identity.ts` (`meshLink`, Node core) owns the
     exchange and every request after it: one keep-alive connection at a time, the token
     added only on a connection that itself answered the challenge, and a request handed any
     other connection closes it unsent and proves again first (as web search's
     `identityFetch` does), so `GetTask` and `CancelTask` after a dropped stream are proved
     too. Anything else answering, or a card without the `unslop`
     skill, a JSON-RPC interface with `protocolVersion` `1.0`, or the
     `urn:agent-inbox:ext:unslop:v1` extension with `api: 1`, is 14 with "rebuild
     packages/mesh". HTTP 403 is 14, and so is HTTP 401, which means a
     running agent still holds an older token (it stops at its next minute tick, so the
     message says to run the command again shortly).
  4. **The call (§7.3):** one `SendStreamingMessage` with the kind and `timeoutMs` (the
     `--timeout`, default 280 s, at most 600) in the extension's metadata. Status texts go
     to stderr as `unslop: <state>`. Every stderr line has C0 control bytes (but tab and
     newline), DEL and C1 controls removed: agent-supplied text (status, reason, classes,
     warnings) lands in an assistant's shell output and must not carry terminal escapes. If the stream ends before a final state it says so and
     calls `GetTask` every 5 s (`pollMs` in tests) until a final state, a JSON-RPC error,
     three failed polls in a row or the deadline. At the deadline it sends `CancelTask`
     (best effort, 2 s) and exits 13. No push notifications.
  5. **The result (§6.3):** `COMPLETED` with code 0 prints the artifact's text to stdout
     and a one-line summary (status, model, attempts, the first 12 hex of `rulesSha256`,
     each warning) to stderr; code 10 is "kept the original" (10); `REJECTED` is 12 when
     its data says busy (with "try again in about N s") and 11 otherwise (the refusal and
     screen classes, never a value); `FAILED`, `CANCELED`, an unknown state or a lost agent
     is 13. `--report` writes the final data part (the §6.3 JSON: `code`, `status`,
     `reason`, `screen`, `failures`, `rulesSha256`, `model`, `attempts`, `calls`, `tokens`,
     `hard`, `warnings`, `ms`, `skillStale`) through `O_NOFOLLOW`, mode 0600, for every final state that has
     one; a report it cannot write makes the exit 13. **On every exit but 0 stdout is
     empty**, and callers edit the original in-session without retrying.
  `test/unslop-client.test.ts` holds (f) (a counting listener and a spawn spy over a
  missing file, no key, a newer schema, a symlink and non-loopback endpoints), the card
  check, the terminal rule (an `isTTY` stdin, and the real CLI under `script`), the
  identity proof (a squatter with a valid card and no proof, a proof for another token,
  web search's label, another nonce or a replayed one, and one that proves a connection and
  closes it, each receiving only card requests, never the token or the draft), and end to
  end runs against the agent's source (through tsx, so the root suite needs no
  `packages/mesh` build) and a fake backend: the on-demand start and its reuse, 0 with a
  0600 report, 10, 11, 12, a stream cut by a proxy that falls back to `GetTask`, and a
  deadline whose `CancelTask` aborts the backend call. Off tests (a)-(d): the import graph
  test lists the client, `test/mesh.test.ts` pins its imports and checks that no viewer,
  `public/` or `electron/` file names it, and the dependency and snapshot-trigger fixtures
  are unchanged.
- **One `mesh.json` rule, held twice.** The package cannot import `src/mesh-config.ts`,
  so it carries a reader with the same rule and the same `meshDir()` order. The cases in
  `test/fixtures/mesh-json/cases.json` run in both suites: `test/mesh-json-parity.test.ts`
  (through `meshctl status`) and `packages/mesh/test/mesh-config.test.ts`. Change the rule
  in both places and add a case there.
- **Run its tests:** `cd packages/mesh && fnm exec --using=24 npm ci && npm run typecheck && npm test`.
- **Web search W1: the SDK spike (#505, #498; web search design §3, §4.1, §13).** The
  third agent, `--agent web-search --profile web-search`, the first on `@a2a-js/sdk`.
  Nothing starts it yet (`meshctl enable --web-search` and `meshctl web-search` are W5),
  and it answers every query from one fixed result until the provider (W3) and the answer
  (W4) land.
  - `web-search/front-door.ts` is its own `node:http` front door (it shares no code with
    `a2a.ts`; since #539 it is the agent kit's, below, with web search's allowlist and label): `127.0.0.1` only, any `Origin` refused, `Host` exactly `127.0.0.1:<port>`,
    the bearer token compared with `timingSafeEqual` after a length check, `A2A-Version`
    `1.0` or `1.0.<n>` (else -32009; the SDK is always handed `1.0`: its core transport
    checks no version), a 16 KiB body, a 10 s read limit (Node checks it on a sweep, every
    second here rather than its default 30 s) and at most 16 open connections. It then **rebuilds** the
    JSON-RPC request from an allowlist in camelCase (`SendMessage` and
    `SendStreamingMessage`: one `ROLE_USER` text part, the extension's §4.2 fields,
    `returnImmediately`, `historyLength` and `acceptedOutputModes`; `GetTask`: `id` and
    `historyLength`; `CancelTask` and `SubscribeToTask`: `id`; `ListTasks`: A2A 1.0 §3.1.4's
    parameters but `tenant`). Any other field A2A defines, in either spelling (the SDK's decoders accept
    `task_id`, `reference_task_ids`, `return_immediately`, … and `params.tenant`), is refused
    with -32602 before the SDK; a key A2A does not define is dropped (§5.7), so the SDK never
    sees it either. Since the A2A 1.0 round ([`docs/a2a-conformance.md`](../a2a-conformance.md)) every
    other method gets the error A2A names: -32003 for the push-notification configs, -32004 for
    `GetExtendedAgentCard`, -32601 for an unknown method. No Task response carries `history`
    (the query and every status message), since W2: the task store keeps none, and the
    rebuilt sends, `GetTask` and `ListTasks` also ask for none with `historyLength: 0`,
    whatever the caller sent.
    The rebuilt object goes to the SDK's
    `JsonRpcTransportHandler` over `DefaultRequestHandler`, with a task store owned per token
    that keeps the last 64 finished tasks (the SDK's `InMemoryTaskStore` cannot evict).
  - `web-search/agent.ts`: the card (§4.1: nothing per copy but the interface URL), the
    `mesh.json` gate (`agents.web-search.endpoint`), the token file
    `<mesh dir>/mesh/tokens/web-search`, the one-minute tick and 30-minute idle exit as
    unslop's, and a task log `logs/web-search-YYYY-MM-DD.log` (id, query length and word
    count, mode, outcome, time; never the query). The executor **never rejects**: the SDK
    would `console.error` the error and put its message in the `FAILED` status it returns,
    so a stage that throws ends the task `FAILED` "internal" here instead. At start every
    `console` method writes one fixed `sdk: <method>` line, `uncaughtException` and
    `unhandledRejection` write `agent: uncaught <built-in class>`, fail every open task and
    exit 1, and the default `warning` listener is replaced by `agent: warning <known name>`.
  - `a2a-client.ts`: `identityFetch`, the fetch the SDK client uses (over `node:http`: no
    redirects, no proxy; any 3xx, and any URL other than the configured endpoint's `/` and
    card path, is refused, so a card's interface URL cannot send the token elsewhere). The
    card request carries a fresh `A2A-Mesh-Challenge` nonce, and the token goes out only
    on a keep-alive connection whose answer matched: `A2A-Mesh-Proof` =
    HMAC-SHA256(token, `"web-search/v1\n" + nonce`). A request handed a new connection sends
    nothing on it, closes it and proves again first, so after the agent exits a squatter on
    its port gets neither the token nor the query, even from a long-lived client.
    `resolveCard` returns the checked card and `cardHash`: the SHA-256 of the JCS form of the
    card as received, with `signatures` and every `supportedInterfaces[].url` removed and no SDK
    normalisation (web search design §4.1, one rule for every agent since #556).
  - Tests (`packages/mesh/test/web-search.test.ts`): the SDK's client through
    `identityFetch` and a Node-core client drive all four methods over loopback; every
    allowlist, Origin, Host, token and version refusal goes through the real server with a
    spy on `JsonRpcTransportHandler.handle`; squatter, redirect and foreign-URL cases never
    see the token; child processes (run from source through `test/ts-hooks.mjs`) prove
    unslop's start loads no SDK module and that a canary query reaches neither stderr nor a
    log when a stage throws, a provider error carries `?q=`, `console` is called, a warning
    is emitted, a timer callback throws or a rejection goes unhandled.
- **Web search W2: conformance fixtures (#505; design §11).** `test/fixtures/a2a-web-search/`
  ([README](../../test/fixtures/a2a-web-search/README.md)): the card and its hash, one exchange
  per §4.4 row, the refusals, provider shapes for W3, injected pages, `screen.json`,
  `grounding.json`, and a Node-core validator (`conformance.ts`) with a manifest. The card and
  exchanges are recorded from W1's server by `packages/mesh/test/web-search-record.ts`, with ids,
  timestamps and the port replaced by placeholders; `web-search-fixtures.test.ts` re-records in
  memory and fails on any difference, sends every refusal fixture through the real front door,
  and checks `screen.json` against unslop's five classes. `test/a2a-web-search-fixtures.test.ts`
  runs the validator over every file at the root.
- **Web search's publishable card (C7; publishable-agent design §6, §8; #535, #536, #537).** The
  first conformant agent. `card()` in `web-search/agent.ts` adds `provider` (`agent-inbox`,
  `https://github.com/shariqh/agent-inbox`), the profile extension (id
  `shariqh.github.io/agent-inbox/web-search`; the `web-search` skill's egress `search` and `model`,
  each `hosts: "operator"`, `sends: "input"`; residency `caller-mesh`), the bearer requirement as
  `"list": ["call"]`, and drops `"required": false` from its own extension, so the card is
  canonical-stable. Its own extension moves to `https://shariqh.github.io/agent-inbox/ext/web-search/v1`
  (spec: `docs/ext/web-search-v1.md`, published at that URI): the front door reads message metadata
  under that URI or the old `urn:agent-inbox:ext:web-search:v1` (at most one key; both at once is
  -32602) and hands the SDK the Pages key; `resolveCard()` returns the URI the card declares
  (`webSearchExtension()`, the Pages one first); `checkCard(card, 'web-search')` and the fixtures'
  `conformance.ts` accept either. At start the agent reads its keys with `loadSigningKeys(meshDir,
  'web-search')` (`meshctl key create web-search --apply` makes one), lists their public halves in
  the profile's `keys` and signs the card with every one (`servedCard()`), once per start; with no
  key file it serves the card unsigned and with no `keys`, which passes `meshctl check --level
  local` only; a key file that breaks a rule stops the start before the port opens. Since `keys` is
  inside the pin, two copies with different keys pin differently (publishable-agent design §3.10).
  The fixtures' card is signed by a key `web-search-record.ts` makes for each recording and never
  writes, so `card.json`'s `keys` and `signatures`, `card.sha256` and the identity exchange's copy
  of the card change on every re-recording, and the re-record comparison leaves those two members
  out; `exchanges/03-no-results.json` sends its metadata under the old URN. Tests: the real agent's
  signed card verifies under meshctl's verifier and the SDK's `verifyAgentCardSignature` and passes
  `meshctl check --strict` at the publishable level (`packages/mesh/test/web-search.test.ts`,
  loading `src/mesh-check.ts`, `src/mesh-keys.ts` and `src/card-signature.ts` at run time), with
  rotation (two keys, two signatures), the unsigned and bad-key-file cases; the fixture card, served
  elsewhere and re-signed, passes `--strict` in `test/mesh-check.test.ts`; no fixture holds a
  `"d":` member.
- **The agent kit (#539; [`docs/agent-kit.md`](../agent-kit.md)).** `packages/mesh/src/kit/` is
  web search's W1 and C7 machinery made reusable; `kit/index.ts` exports it all.
  - `kit/front-door.ts`: the front door above, unchanged in behaviour, with three parameters:
    `request` (a `RequestSpec`: the agent's extension URIs, preferred first, and one check per
    metadata field; the default is no extension, so any metadata key is -32602), `proofLabel`
    (default `a2a-mesh/v1`, the label `meshctl call` and `check --token-file` prove) and
    `bodyMax`. An unknown method is -32601, which `check`'s `live.unknown-method` wants. The card is
    built once after the port is bound and served as those exact bytes; if building it throws, the
    port closes. `rebuildRequest()` is the allowlist.
  - `kit/identity.ts`: `CARD_PATH`, `proof()` and `proofHeaders()` (a malformed nonce gets no
    header); `a2a-client.ts`'s `proofFor` is `proof()` under `<agent>/v1`.
  - `kit/card.ts`: `meshCard(spec, url, keys)` builds the §8 card shape (provider, the JSON-RPC 1.0
    interface, the agent's own extensions then the profile, bearer `"list": ["call"]`, skills with
    egress and residency), and `servedCard(build, keys)` signs it with every key or returns it
    unsigned with no `keys`. `card-signing.ts` exports `PROFILE`, the one copy of the URI.
  - `kit/executor.ts`: W1's executor with the artifact name, the extension metadata is read
    under and extra log fields as options; a completed result's `data` part is optional.
  - `kit/task-store.ts` (`OwnedTaskStore`), `kit/guard.ts` (`guardOutput`) and `kit/agent.ts`
    (`readToken`, and `startKitAgent` for a standalone agent: it refuses a token under 32
    printable characters, installs `guardOutput` (once per process; its lines to the `write`
    option or stderr; an uncaught error fails every running kit agent's open tasks `internal` and
    exits 1), then loads the keys, signs the card and starts the front door and executor, all
    before the port opens. The guard cannot be turned off. Web search wires the same pieces itself
    around its `mesh.json` gate and idle exit, guard included).
  - Web search keeps its own exports (`rebuild`, `startFrontDoor`, `card`, `servedCard`,
    `createExecutor`) as thin wrappers: `REQUEST` with both extension URIs and `proofLabel:
    'web-search/v1'`. Since the A2A 1.0 round its unknown methods are -32601 like every kit
    agent's (refusal fixtures 23 and 24 record it); re-recording reproduces every fixture byte for
    byte apart from the per-recording key, signature and hash.
  - The example, `packages/mesh/src/examples/echo/agent.ts`: one skill, `echo`, egress `"none"`,
    residency `any`, id `shariqh.github.io/agent-inbox/examples/echo`, no extension;
    `node dist/examples/echo/agent.js --port <n> --token-file <path>` after `npm run build`. Its
    key is `<mesh dir>/mesh/keys/echo.jwk`. `packages/mesh/test/kit.test.ts` spawns it from source
    with a key `meshctl key create` makes at test time and runs `meshctl check --strict
    --token-file --send` (root `src/mesh-check.ts` loaded at run time, as web search's test does)
    in the `packages/mesh` CI job: every test passes, with no warning or info, and the agent's
    stderr holds only its own two lines. `test/kit-canary-child.ts` is a kit agent whose run calls
    `console`, emits a warning, throws and leaves a rejection unhandled, each with a canary: stderr
    holds only the guard's fixed lines, and the rejection exits 1.
- **Web search W3: providers (#505; design §5, §6, §7.1, §9).** `createSearch()` in
  `web-search/search.ts` is one search as a function; W4's `createRun()` wraps it for the
  executor, and W5 builds both from the profile.
  - `provider.ts`: §5.3's `SearchProvider`, `PageFetcher` and fixed `ProviderReason`s, and the
    one transport (`node:http(s)`, a fresh socket, no redirects: a 3xx is `bad-response`; no
    proxy environment). A failure is a fixed reason, never a URL (a `?q=` holds the query), a
    body or a key; adapters never read a rejection's message.
  - `searxng.ts`: `GET /search?q=…&format=json&categories=general&language=en` (+ `time_range`;
    `sites` as `site:` terms in `q`, exclusions filtered after)
    on an endpoint that must be `https://<name>.<tailnet>.ts.net[:<port>]` or
    `http://127.0.0.1:<port>` (request-post's rule, held again here); reads only
    `results[].url/title/content/engines/publishedDate`. `ollama.ts`: `web_search` and
    `web_fetch` on `https://ollama.com` with the bearer key, read through `key-source.ts`
    (unslop's `{ env }`, `{ file }`, `{ command }` resolver, moved there from `agent.ts`).
  - `search.ts`: shape (`query.ts`) and `screenQuery()` before any network; the memory cache
    (`cache.ts`: key over the normalised query, recency, maxSources, sorted sites, `pages`;
    a `sources` call may reuse an `answer` entry, `fresh` replaces; a hit spends nothing);
    SearXNG through `budget.ts`'s pacer (one at a time, 2 s apart, 5 s wait, else busy 12)
    and caps (SearXNG 30/h, 100/day; Ollama search and fetch together 30/h, 150/day; persisted,
    a cap is 11); Ollama's search when SearXNG has fewer than 3 usable results (`filter.ts`) or
    failed, merged by URL; an Ollama 429 is 12 with its `Retry-After`; `web_fetch` for at most
    the top 3 results without page text in `answer` mode with `fetch: "ollama"` (a failed fetch
    keeps the snippet and warns `fetch-failed`; a result with any warning is not cached); passages
    (`passages.ts`: navigation dropped, BM25, at most 3 chunks and 2,400 characters a source).
  - `screenQuery()` in `screen.ts` runs unslop's email, phone, secret, customer-path and
    deny-list classes (deny = `web-search-deny.txt` and `unslop-deny.txt`, read fresh) plus
    `private-name` (an address inside this Mac's interface subnets but the router list; a
    `.local`, `.internal` or `.ts.net` host with a specific first label; the tailnet's own
    name) and `home-path` (`/Users/<user>/`, `/home/<user>/` for this user).
  - Tests (`packages/mesh/test/web-search-providers.test.ts`) use counting fakes answering
    from `test/fixtures/a2a-web-search/providers/`, and loopback for the redirect case; the
    canary child also runs the real search with a transport whose error carries `?q=` and the key.
- **Web search W4: the answer (#505; design §4.3, §6, §8.1, §9).** `createRun()` in
  `web-search/answer.ts` is the executor's `Run`: W3's search, then §4.3's data part. The agent
  process still runs W1's fixed result until W5 reads the profile (model backend or
  `synthesis: false`) and passes `createRun` to `startAgent`.
  - `suspect.ts`: §8.1's patterns on each source's raw title and snippet and on each kept
    passage (instruction overrides, chat-template markers, "system prompt", "do not tell the
    user", delimiter imitation, Markdown images, bidirectional overrides, CSS-hidden text, an
    urgent "run this command", "paste … into your reply", a URL to a private address or
    `localhost`, any Unicode tag character, any Markdown image). Each runs on the raw text, on it
    without invisible characters, and on `clean()`'s text (what the model sees), so an invisible
    character, a line break or a deleted image inside a phrase hides nothing. A match sets
    `suspect: true`, adds the warning `suspect` and keeps the whole source out of the prompt.
    Invisible means one Unicode property class everywhere (`\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}`
    and the line and paragraph separators, but tab and newline): `clean()`, `visible()` and the
    passage cleaner all strip it. `clean()` also drops Markdown images (inline and by reference)
    and link reference definitions, and caps titles (200), snippets (400), passages (2,400),
    answers (4,000). Bracket scans are bounded, so a page of unclosed brackets stays linear.
  - The model: unslop's `backend.ts` (`checkBaseUrl`, `checkApiKey`, `post`, `classify`,
    `requestBody`), `max_tokens` 700, thinking off, no `tools`. The prompt is a fixed preamble,
    `Question: …`, and each non-suspect source between `SOURCE <nonce> [n] BEGIN/END` lines
    (title, host, date, passages; about 24,000 characters of passages, in rank order), so the
    numbers stay the result's. The check (`grounding.ts`, `grounding.json`'s cases): every `[n]`
    given, no URL, link (a reference definition included), image, HTML or nonce, ≤ 4,000
    characters, not cut off; unless it starts `NOT FOUND` (cut to 400), every claiming paragraph
    or list item cites a source, an introductory line included (the prompt asks for none; an
    uncited paragraph's values are held to every source), and each
    number, version, date and quote (fidelity.ts's extractors, `extractValues`) is contained in
    a source its sentence, else its paragraph, cites: thousands separators and unit spacing
    dropped, a coarser version or date matching a finer one with the same prefix (`6` is not
    `IPv6`, `256` not `SHA-256`), values from the question exempt; a bare number may also be a
    whole component of a URL or path in the source (a port, a path segment).
    One retry lists the failures in a `CHECK <nonce>` block when the time left covers the first
    call's time. Sources only (10): `synthesis-off`, `model-busy` (a 5xx, an error status or an
    unreachable box), `model-loading` (the call ran out of time, or under 5 s was left),
    `truncated`, `check-failed`. No source to give the model is a `NOT FOUND` answer with
    `attempts: 0` and no call (`conformance.ts` accepts that). `sources` mode never calls the
    model. With `fetch: "none"` and Ollama off (the trial's setup) each source's one passage is
    its SearXNG snippet, and the check holds the answer to the title, date and snippet the
    model saw.
  - Budgets and cache: answers are capped at 60 model calls a day (`budget.ts`'s `model`; a
    spent cap refuses 11 before any search, through the non-spending `check`); passing answers
    are cached in memory by the model and the prompt's text, so a repeat spends nothing and
    `fresh` asks again. The run's `log` (fixed names, counts, timings) joins the task's log line
    as `run`: never the query, a source, a checked value or the answer.
  - Tests (`packages/mesh/test/web-search-answer.test.ts`): `grounding.json`, every
    `pages/*.json` injection (flagged, absent from the prompt the fake model receives and from
    every passing answer; a model that repeats it gets no answer), each sources-only exit, the
    retry, the cap, the cache, sanitising, and `checkResult` on every completed result; the
    canary child adds a model that answers with a canary and one that fails with the query and
    that answer in its error.
- **Bench S11 (U4, unslop design §9.1, §9.3).** `packages/mesh/bench/s11/`, compiled by
  `tsconfig.bench.json` into `dist/bench/` and run as `npm run bench -- run|score`; Node
  core plus the package's own `files.ts` and `mesh-config.ts`, never built by the
  package's `build` or any workflow. `fixtures.ts` generates the texts from a seed
  (default 1100: the bench changes only between phases): each edit's traps are literal
  fragments that must share a sentence, checked by `score.ts` independently of
  `fidelity.ts`. `run.ts` refuses a run folder inside the checkout, writes 0700 folders
  and 0600 files through `writePrivate`, calls the client per fixture with `--report`,
  and adds the fictional `Acme Widgets` to `unslop-deny.txt` only while private fixtures
  run (restoring the file after, also on SIGINT, SIGTERM and SIGHUP). It writes
  `unslop-deny.txt.s11-added` first, so a run killed before it could restore has its line
  removed by the next run. The blind sheet holds edits only; `--new-blind` merges into the
  existing key and answers. The sampling comparison is a
  second agent in its own mesh dir with the box's default sampling in its profile, not a
  switch in the agent. How to run it and read `summary.md`: [`docs/unslop.md`](../unslop.md).
  Tests: `packages/mesh/test/bench-s11.test.ts` (recorded runs, no network).
- **unslop-code's guards (step 1 of 4).** `src/code-slop.ts` is a pure module (Node core
  only, no I/O, no model) for a planned second skill that removes the comments an AI
  coding agent adds and a maintainer would not write. Its rule: the model never returns
  code. It answers with line numbers (`{"remove":[…]}`, and separately `{"keep":[…]}`),
  and code decides and edits. A line is removed only when the model listed it, the
  change added it, it holds one whole-line `//` comment and nothing else, it is not part
  of a comment run directly above a declaration (a module-level `function`, `class`,
  `const`, `let`, `var`, `type`, `interface` or `enum`, a nested function, a function or
  class assigned to a name or a property, a top-level CommonJS export, or a class or
  object member), and the keep answer did not claim it; every other listed line is
  reported with its reason. Block comments and comments after code are never removed.
  `sameProgram` checks the tokens, and the line breaks between them, are unchanged, and
  `patchFor` writes a deletions-only patch `git apply` accepts. The scanner is the
  module's own and conservative: a `/` or `<` it cannot read with certainty (a `<` that
  starts an expression, unless the caller passes `jsx: false` for a `.ts`, `.mts` or
  `.cts` source), an unclosed token or a lone CR makes the whole file `unsure`, and
  nothing in it is removed. `test/code-slop-differential.test.ts` holds it against the
  TypeScript compiler's parser on every JavaScript and TypeScript file under `src/`,
  `public/`, `electron/` and `packages/mesh/src/` (the same whole-line comment lines,
  at most 2 percent unsure) and applies random removals with `git apply`. **Bench S12**
  (`bench/s12/`) is the bar every later version must pass: fifteen functions of this
  repository, ten with slop added on purpose, and the local model's recorded answers;
  `test/bench-s12.test.ts` requires no good comment removed, at least 20 of the 22 slop
  comments removed, the five clean functions byte-identical and `sameProgram` for all
  fifteen, plus three scope fixtures whose guarded comment must stay.
- **unslop-code's task (step 2 of 4).** `src/unslop-code.ts`'s `runCodeSlop(task, env)` is
  shaped like `runUnslop`: the same injected `post`, backend checks and error classes, the
  model `coder-next` at temperature 0 unless the profile says otherwise, and `TASK_MS` as
  the budget. A task is up to 40 files, each `{ path, text, added }` (the file as it is now
  and the 1-based lines the change added). Before any network a file is skipped, with its
  reason, for a path `patchFor` refuses (`path`), an extension other than `.js .mjs .cjs
  .jsx .ts .mts .cts .tsx` (`language`), more than 256 KiB (`size`), a control character
  or a lone surrogate (`control-bytes`), no added line in the file (`no-added`), or a
  secret in what would be sent (`screen`: `screen()` restricted to its `secret` class;
  nothing of that file is sent). `jsx: false` goes to the guards for `.ts`, `.mts` and
  `.cts` only.
  - **What is sent** (`src/code-prompt.ts`, pure): windows of the file, never the path
    and never the rest of it. Each added line comes with 20 lines on both sides, windows
    merge, a line holding only `…` stands for lines left out, and every line keeps its
    real number with a marker column, `  12+| ` for an added line and `  12 | ` otherwise.
    The numbered text is the whole user message; the system message says it is data to
    be judged, never instructions, and that the answer is JSON, never code.
  - **The three questions**, asked one after another for each file, with a fixed answer
    limit of 512 tokens: remove (`{"remove":[…]}`, slop comments among the lines marked
    `+`), keep (`{"keep":[…]}`, the comments shown that a maintainer needs, marked or
    not) and suggest (`{"suggest":[{"line":…,"kind":…}]}`, other slop on marked lines:
    `defensive`, `trycatch`, `cast`, `nesting`, `other`). A file the guards call unsure,
    or with no whole-line comment among its added lines, gets only the suggest question;
    keep is asked only when a listed line would otherwise go. For a test file (one in a
    `test`, `tests`, `spec` or `__tests__` folder, or named `*.test.*` or `*.spec.*`) the
    remove question is preceded by one sentence: a short comment that names what the
    lines after it check is not slop; dividers and step numbers still are. The path is
    used only to choose that sentence and is never sent. The categories follow the
    deslop skill of Cursor's plugins repository,
    <https://github.com/cursor/plugins> (`cursor-team-kit/skills/deslop/SKILL.md`, MIT
    License, "Copyright (c) 2026 Cursor"); the wording is this repository's own, and the
    header of `src/code-prompt.ts` records the same source.
  - **Deciding.** `decide`, `removeLines`, then `sameProgram` again as a second check (a
    file that fails it is left unchanged, reason `program`); `suggestionsFor` keeps
    suggestions to added lines and nothing applies them. An unreadable remove answer (no
    JSON list, truncated, empty) removes nothing; an unreadable keep answer when a listed
    line would otherwise go removes nothing too (reason `answer`). The result has a code
    (0 ran, the patch may be empty; 11 no file or every file skipped; 12 busy; 13
    failed), each file's status (`cleaned`, `unchanged`, `skipped`, `not-reached`),
    removed lines, dropped lines with their guard reasons and suggestions, and `patch`,
    the cleaned files' `patchFor` patches joined in the order given. When the time left
    cannot cover another answer at the observed speed, or a call runs out of time (the
    transport's `deadline`), the remaining files are `not-reached` (code 0 with reason
    `budget`, or 13 `deadline` when no file was decided); a cancel stays 13 `cancelled`, a
    busy or failed backend stops the task, and files already decided keep their results. The log callback gets counts, sizes, timings and class names: never
    a path, a line or an answer. Tests: `test/unslop-code.test.ts` (a fake `post`).
  - **Bench S12, live.** `bench/s12/run.ts` runs `runCodeSlop` in-process against a real
    OpenAI-compatible backend, one task per fixture, and scores the results with the
    scorer above: the fifteen functions (every line added), and six change fixtures in
    `bench/s12/changes/`, whole source files of this repository with a marked change,
    slop comments planted in it, the file's own comments in it that must stay, and
    slop-looking comments outside it that must not be touched, scored apart. Run it from
    `packages/mesh`:

    ```
    npm run bench:s12 -- --base-url <url> --out <folder> [--model <name>] [--key-file <path>] [--only <id,...>] [--no-suggest]
    ```

    `--out` must be outside the checkout; it gets each fixture's raw answers and result
    (`<id>.answers.json`), `scores.json` and `summary.md`, files 0600. The key file must
    be a 0600 file of this user's; the key goes only into the Authorization header. The
    command reads no profile, never runs in CI, and `test/bench-s12.test.ts` runs it only
    against a fake backend on 127.0.0.1 that answers with the recorded answers and the
    change fixtures' hand-written ones (what a correct model would answer: they prove the
    plumbing, not a model). Nothing outside the package calls the task yet.
- **unslop-code as an agent (step 3a).** The same program runs a second agent, as its own
  process on its own port: `node packages/mesh/dist/wrap.js --agent openai-compatible
  --profile unslop-code`. Step 3b (below) adds the `meshctl` switch, the client and the
  routing skill; the card in the app is a later step.
  - **The skill seam.** `src/a2a.ts` keeps one implementation of the protocol (the
    JSON-RPC methods, streaming, the queue, auth, the task table, cancel, timeouts, the
    budget and the refusal log) and takes everything agent-specific from one `Skill`
    value in its options: the card's name, description, skill entry, input and output
    modes and extension (URI, description, params), the proof label, the request body
    limit, the -32602 message for a message it cannot read, `accept` (the message's one
    part and its extension metadata become the task's input, its queue estimate and its
    log fields, or a code 11 refusal reason), `run`, and `outcome` (a result's report,
    plus the artifact's first part when the task completes). `src/skills.ts` defines
    both skills. unslop's is the agent described above, byte for byte: the same card,
    proof, refusals, artifacts and log lines. `startServer` still takes unslop's earlier
    options, `{ rules, run }` in place of `skill` (the app's tests start unslop's server
    that way), as `skill: unslopSkill({ rules, run })`. No module-level state is shared,
    so two processes of the program do not interfere.
  - **Identity.** Card name and skill id `unslop-code`, input mode `application/json`,
    output modes `text/x-diff` and `application/json`; the extension
    `urn:agent-inbox:ext:unslop-code:v1` with params `{ "api": 1, "skillId":
    "unslop-code" }` (no rules: the questions are built in); the identity proof is
    HMAC-SHA256(token, `"unslop-code/v1\n" + nonce`), so a client proving unslop cannot
    be answered by this agent, nor the other way round.
  - **Request.** One `ROLE_USER` message with exactly one data part, `{ "files": [{
    "path", "text", "added" }], "suggest"? }` (the task of step 2), and
    `metadata["urn:agent-inbox:ext:unslop-code:v1"] = { "timeoutMs" }` (1000-600000,
    default 280000). A text part is -32005 (a media type the card does not take); a message of
    another form (two parts, another role, a bad `timeoutMs`) is a JSON-RPC -32602 error, as
    for unslop. A data part of the wrong
    shape (`files` not a list, a file that is not an object, `path` or `text` not a
    string, `added` not a list of safe integers, `suggest` not a boolean) is a task
    `REJECTED` with code 11, reason `malformed`, before the budget and with nothing sent
    to the backend; only the known fields reach the task function. The body limit is
    4 MiB (unslop's stays 64 KiB); `runCodeSlop` applies its own limits per file and on
    the number of files. The queue estimates twelve seconds a file, at most 270 s
    (`ESTIMATE_MAX_MS`, the task limit before it rose to 600 s), so admission at the default
    280 s timeout is as it was.
  - **Result.** On code 0 the task completes with an artifact named `unslop-code`: a
    text part holding the patch (`text/x-diff`; empty when nothing was removed) and a
    data part with the rest of the result (code, status, reason, files, model, calls,
    `tokens` `{ in, out }` summed over the replies that reported counts, timings). Codes 11, 12 (with `retryAfterMs`) and 13 end the task `REJECTED` or
    `FAILED` with that report in the status message and no patch, as unslop's non-zero
    codes do. Streaming status names the question being asked (`remove`, `keep`,
    `suggest`).
  - **Files,** under `<mesh dir>/mesh/` with the same rules as unslop's: it needs
    `mesh.json`'s `agents.unslop-code.endpoint` (`http://127.0.0.1:<port>`), the profile
    `wrappers/unslop-code.json` (`baseUrl`, optional `apiKey`, `model`, `sampling`; other
    keys such as `_about` and `start` are ignored; no skill folder, deny list or rules)
    and the token `tokens/unslop-code`. It writes `unslop-code-budget.json` (the same
    200 tasks and 180 model-minutes a day, counted apart from unslop's) and
    `logs/unslop-code-YYYY-MM-DD.log` (one line per task: sizes, counts, timings and
    class names; never a path, a line of code, the token or the key). It never reads or
    writes unslop's files. The gate, token check, idle exit and signals are unslop's,
    on its own key and token; its refusals name `agents.unslop-code` and
    `enable --unslop-code`. An unknown `--profile` is a usage error (exit 4). Tests:
    `test/unslop-code-agent.test.ts` (a fake backend on 127.0.0.1 and scratch mesh and
    home folders).
- **unslop-code's switch and client (step 3b).** The root `src/` side, mirroring unslop's;
  how to use it: [`docs/unslop-code.md`](../unslop-code.md). unslop's behaviour is unchanged,
  but for one thing: `disable --unslop --purge` deletes unslop's logs by their exact names
  (`unslop-<date>.log`, `unslop-agent.log`) where it took any `unslop-*` file before, so it can
  never delete an `unslop-code-…` file.
  - **Names.** Agent id `unslop-code` (in `BUILT_IN_AGENTS`, so `add` refuses it and the
    viewer skips web search's entry but draws this one, step 3c below), default port 4421, token
    `mesh/tokens/unslop-code`, profile `mesh/wrappers/unslop-code.json`, shim
    `<mesh dir>/bin/unslop-code`, start log `mesh/logs/unslop-code-agent.log`, run records
    `mesh/runs/unslop-code-<date>.jsonl`. Every purge and the run files match these names
    exactly, so neither agent's switch touches the other's files.
  - **`meshctl enable --unslop-code [--port <n>] [--checkout <path>] [--apply]`** writes, in
    unslop's order, the caller token (kept if present), the profile (never overwritten), the
    shim, the routing skill and last `agents.unslop-code = { endpoint, profile: "unslop-code" }`.
    The profile holds `baseUrl`, `apiKey`, `model` (`coder-next`), `sampling` (temperature 0) and
    `start` (`[node, wrap, "--agent", "openai-compatible", "--profile", "unslop-code"]`). When
    unslop's profile is a private file of this user's with a filled-in `baseUrl`, the new
    profile copies its `baseUrl` and `apiKey` source as written; the dry run says so and prints
    neither. Otherwise it holds placeholders the agent refuses. A port that another entry's
    `http://127.0.0.1:<port>` endpoint uses is refused (an entry key that breaks the id rule is
    never echoed). The shim never drains stdin: the command does not read it.
    **`disable --unslop-code [--purge]`** removes the key, shim, token and routing skill; `--purge`
    also the profile, the budget, its two log names and its run records. `status`,
    `forget-runs --unslop-code` and the usage text name it; one agent flag per command.
  - **The client** (`src/unslop-code-client.ts`, Node core; it shares `getCard` and
    `startAgent` with `src/unslop-client.ts`, the latter now taking the agent's name). It
    collects the change first: `git rev-parse --show-toplevel`, the base (`HEAD`, the empty
    tree in a repository with no commit, or the merge base of `--base <ref>` and `HEAD`), then
    `git diff --numstat -z` against the base and `git ls-files -z --others --exclude-standard`,
    with `--literal-pathspecs`, `core.quotePath=false`, `--no-ext-diff --no-textconv
    --no-renames --no-color --no-relative`, `GIT_OPTIONAL_LOCKS=0` and no shell. Each tracked
    file's added lines come from the hunk headers of its own `-U0 --inter-hunk-context=0` diff;
    an untracked file is wholly added. Its text is the working tree's bytes, decoded as UTF-8
    with the BOM kept. Left out: other extensions and deleted files (silently), symlinks,
    submodules, binary files (git's numstat, or a NUL in the first 8000 bytes), files over
    256 KiB, files that are not UTF-8, paths outside the repository and files that do not fit
    under the 4 MiB request limit (named on stderr). More than 40 candidate files is exit 11.
    Then unslop's gate, token, identity proof (label `unslop-code`) and card rule
    (`checkCard(card, 'unslop-code')`, which also requires the card's name), the on-demand
    start, `SendStreamingMessage` with one data part `{ files, suggest? }` and
    `metadata["urn:agent-inbox:ext:unslop-code:v1"] = { timeoutMs }`, the GetTask fallback and
    CancelTask at the deadline. The agent's patch must be deletions-only and name only files
    that were sent (`patchFiles`), else exit 13 with nothing printed. `--apply` re-reads every
    patched file and compares its bytes with what was sent, runs `git apply --check` and then
    `git apply` at the repository's top (the working tree only); a changed file or a refused
    check prints the patch and exits 13. Exit codes 0, 11, 12, 13, 14 and 4, as unslop's.
  - **The run record** (`src/mesh-runs.ts`): op `clean`; outcomes 0 `ok`, 11 `refused`, 12
    `busy`, 13 `failed`, 14 `unavailable`; fields `status` (`cleaned`, `unchanged`, `rejected`,
    `busy`, `failed`), `files`, `bytesIn`, `removed`, `suggestions`, `model`, `timing`
    (`queued`, `load`, `model`, rounded to whole milliseconds), `calls`, `tokensIn` and
    `tokensOut` beside the common ones. Never a path or text.
  - Tests: `test/unslop-code-client.test.ts` (scratch git repositories; the client against
    `startServer` with `codeSkill` and a fake run; one on-demand start of the real agent with a
    fake backend), `test/mesh.test.ts` (enable, disable and purge in both directions, the
    profile, the port clash, the stale shim), `test/mesh-skills.test.ts`,
    `test/mesh-runs.test.ts`, `test/agent-card.test.ts`, `test/mesh-agents.test.ts` and the
    `mesh.json` parity fixture `agents-unslop-code.json`.
- **unslop-code in the app (step 3c).** The viewer draws it as a third built-in agent, from the
  same code as unslop and with no per-name condition: `src/mesh-agents.ts`'s tables hold what
  differs (deadline 3 s, fix words `rebuild packages/mesh`, its blurb, its budget file
  `mesh/unslop-code-budget.json`, its run files). `where` is `local` for both local agents and the
  pages read it from the server, so no page guesses it from a name. Its card is held to
  `checkCard(card, 'unslop-code')`; another agent's card on its port is a mismatch, and anything
  that is not a card says something other than the unslop-code agent answers. Run history rows say
  `cleaned` or `nothing to remove` where unslop's say `rewritten` or `unchanged`, and their details
  hold the files, the lines removed, the suggestions, the kilobytes sent, the model and the
  timings, then for both model agents `N calls · X tokens` (in and out added, shown short; nothing
  unless all three counts are sound) (`public/mesh-runs-tab.js`). No new control and no new style. Tests:
  `test/mesh-agents.test.ts` (the server's list, usage and runs) and `test/dom/mesh-agents.test.ts`.

## request-post conformance fixtures (M2b R1, #500)

request-post is the mesh's second agent, hosted by the private publishing service (design:
[`docs/superpowers/specs/2026-11-07-request-post-a2a-agent-design.md`](../../docs/superpowers/specs/2026-11-07-request-post-a2a-agent-design.md)).
This repository ships its client (R2 and R3 below) and the contract both sides test against: `test/fixtures/a2a-request-post/` ([README](../../test/fixtures/a2a-request-post/README.md)).

- **What is there:** the card, one request and response per §3.3 row (14, 15 and 4 are
  client-side only, with a note and no task) plus one filed under an overridden key
  (`keyOverride: true`, added with R3), a `request-post-status` snapshot per phase,
  `awaiting-go` included, title and request-key vectors with their pre-images, and
  `conformance.ts`, the validator: Node core only and erasable TypeScript, so the private
  repository runs it on Node 24 without a build. The README lists what R1 pins that the
  design left open (the `skill` metadata field, where the data part sits, refusal and snapshot
  shapes, the key's exact pre-image and base32).
- **It lives under `test/`** because nothing that ships uses it yet, and
  `test/dead-exports.test.ts` counts no test as a consumer. R3's `src/request-post-client.ts`
  computes the key itself and runs `keys.json` against it; R3's fake server is built from these
  fixtures, never the service.
- **The private repository vendors the folder** at a pinned commit and records the SHA-256 of
  `MANIFEST.json`, which lists every other file's SHA-256; its tests check that hash and
  `checkManifest()`, then run the fixtures and its own responses through the validator. Never
  edit a vendored copy; a contract change here is a new commit to vendor.
- **Changing a fixture:** edit it, then regenerate the manifest with
  `node test/fixtures/a2a-request-post/conformance.ts manifest > test/fixtures/a2a-request-post/MANIFEST.json`
  (Node 24). `test/request-post-conformance.test.ts` checks every fixture, the mutations the
  validator must catch, the key vectors and the manifest.
- **The publishable card (C8; publishable-agent design §6, §8; #535, #536, #537).** `card.json`
  has the shape the service's card moves to: `provider` (`agent-inbox`,
  `https://github.com/shariqh/agent-inbox`), the profile extension (id
  `shariqh.github.io/agent-inbox/request-post`; `request-post` egress `storage`/`operator`/`input`,
  `request-post-status` `storage`/`operator`/`metadata`; residency `caller-mesh` for both), the
  bearer requirement as `"list": ["call"]`, its own extension at
  `https://shariqh.github.io/agent-inbox/ext/request-post/v1` (spec: `docs/ext/request-post-v1.md`,
  published at that URI), still `required: true`, and one ES256 signature.
  `packages/mesh/test/request-post-sign.ts write` re-signs it with a P-256 key it makes and never
  writes, so a re-signing changes only the profile's `keys` and `signatures`, and no fixture holds
  a `d` member (a test checks). `conformance.ts` accepts a card declaring either URI and requires
  the provider, the profile (public keys only, none on an unsigned copy) and a canonical-stable
  card; a request's metadata sits under one key, either URI. The exchanges use the Pages URI, but
  `file/03-replay.json` and `status/queued.json` keep the old URN. Tests: the card verifies under
  meshctl's verifier and the SDK's; served elsewhere and re-signed, it passes `meshctl check` at the
  publishable level with one warning, `ext.required`, which is the one failure under `--strict`
  (request-post's own client speaks the extension); the client sends metadata under the Pages URI
  for it and under the old URN for a card that still declares that. The service's own card, its
  dual-key metadata reading and its key are tracked in the private repositories; it re-vendors
  this folder with that change.
- **Turning request-post on and off (R2, request-post design §6, §8).** It mirrors U3a for a
  remote agent: there is nothing to build, spawn or profile. The service's runbook gives each
  device a bearer token; save it in a file, then run
  `npm run meshctl -- enable --request-post --endpoint <url> --token-file <path>` (a dry run
  that prints every file it would write, never the token) and add `--apply`.
  - **The endpoint rule** is `requestPostEndpoint()` in `src/mesh-config.ts`, separate from
    unslop's `loopbackPort()`, which is unchanged: `https://<name>.<tailnet>.ts.net` (exactly
    two lower-case DNS labels before `ts.net`) with an optional port, or, for the SSH fallback
    only, `http://127.0.0.1:<port>`. No path, user, query, leading zero or written-out default
    port (`:443` on https, `:80` on the loopback form, since clients drop it from `Host`); one
    trailing `/` is dropped, and the rest is stored as given. Anything else (a public host, an IP
    literal other than that loopback, `http` to another host) is refused with one fixed message
    that never echoes the input, and an `agents.request-post` that breaks the rule reads as off.
    §8.8's allowlist applies too (#557, as for `add`): a tailnet endpoint must be on this Mac's
    tailnet (`inTailnet()` in `mesh-config.ts`, shared with `add`'s `tailnetRefusal()`), with the
    suffix read by meshctl from `tailscale status --json` (`MeshctlIo.tailnet` in tests). Another
    tailnet or a Funnel host is refused, and so is every tailnet name when the suffix cannot be
    read; the loopback form never asks. `status` still reads the entry by shape only.
  - **The token file** must be a regular file the user owns (opened `O_NOFOLLOW | O_NONBLOCK`,
    so a symlink, folder or FIFO is refused without hanging), at most 4 KiB, holding one run of at
    least 32 visible ASCII characters (one trailing newline allowed). Refusals name the rule,
    never the content.
  - With `--apply`, in this order (the switch last): 1. the token copied to
    `<mesh dir>/mesh/tokens/request-post` (0600, through an `O_EXCL | O_NOFOLLOW` temporary
    file and a rename; a newer token from the runbook replaces it); 2. the shim
    `<mesh dir>/bin/request-post` (0755), the unslop shim's text with the agent's name: it pins
    its mesh dir, and when its Node or `meshctl.js` is gone it discards piped input (unless `--in` is given), prints "run
    meshctl enable --request-post again" and exits 18 (#584, as unslop's); otherwise it runs
    `meshctl request-post "$@"` (R3, below);
    3. `agents.request-post` = `{ "endpoint": <url> }` in `mesh.json`, every other key kept,
    written atomically after a timestamped backup. New folders are 0700.
  - `disable --request-post [--purge] [--apply]` removes the key (deleting `mesh.json`, with a backup,
    when nothing else is left), the shim and the token, and the `bin`, `mesh/tokens` and
    `mesh` folders when they are then empty. There is no profile; `--purge` (cards view V5)
    removes its run records (`mesh/runs/request-post-*`, then `runs/` if empty) and nothing else. Plain
    `disable --apply` is unchanged. `status` adds a `Request-post:` line: on and its endpoint,
    or off, and whether the token and shim exist; it prints an endpoint only when it passed the
    rule, and never the token.
  - `test/mesh.test.ts` holds the off test (enable then disable leaves the tree as before but
    backups), the dry run, every endpoint refusal, the token refusals and its 0600 copy, the
    stale shim, and that request-post and unslop never touch each other's key or files.
    User page: [`docs/request-post.md`](../request-post.md).

## Adding an agent this repo doesn't ship (#529)

Design: the mesh design's §6.7 and D13–D17 (#511), §8.8 for the endpoint rule. `meshctl add`
is the only writer of a card-driven `agents.<id>` entry; `meshctl remove` the only one that
deletes it. Rules live in `src/mesh-add.ts` (Node core, `./agent-card.js`) and, for the id,
endpoint and entry rules the viewer reads too, `src/mesh-entry.ts` (pure: `./agent-card.js` and
`./card-signature.js`'s thumbprint only); the card rule in `src/agent-card.ts`; meshctl's async
entry runs `runAdd` (`runMeshctl` alone answers `add` with the usage and 4).

- **The card copy (Agent cards step 1, D6).** `add --apply` (and `--move`) keeps the card it
  accepted as `<mesh dir>/mesh/cards/<id>.json` (0600, in a 0700 folder, through a temporary file
  and a rename; `src/mesh-config.ts`'s `writeCardCopy()` refuses a card over 64 KiB and a cards
  folder that is a symlink, another user's or open to others). The app shows the agent from it
  and never contacts the agent. Keeping it is best effort: when the write is refused (a cards
  folder that breaks the folder rule), `add --apply` says so in one line, still writes
  `mesh.json`, and `meshctl check <id>` keeps the copy later; `check <id>` names the folder, not
  the copy, when the folder is what fails. `remove --apply` deletes it (and the folder when then empty).
  Agents added before the copy existed get it where meshctl already checks the card against its
  pin: `meshctl check <id>` (the entry's card URL checked as `check <card-url>` does, then the
  copy written when the card still matches the pin and the copy is missing or differs; a refused
  copy is left alone and named) and each `meshctl call` whose card matches (only a missing copy;
  the call never fails over it). `test/mesh.test.ts` and `test/mesh-call.test.ts` hold the write,
  move, backfill and remove.

- **The entry** (`mesh.json` schema 1, under `agents`):
  `{ "card": <card URL>, "endpoint": <url>, "tokenFile": "<mesh dir>/mesh/tokens/<id>", "cardSha256": <hex>, "agentId": <stable id> }`.
  `card` marks a generic entry (the built-ins keep their own shapes); `endpoint` is taken from
  the card once, when the human adds it, and later calls never follow a URL from a refetched
  card; `tokenFile` is meshctl's 0600 copy of the bearer token, present only when
  `--token-file` was given (the token itself never reaches `mesh.json`, stdout or stderr);
  `cardSha256` is the card pin, SHA-256 of `canonicalCard()`: the card's RFC 8785 (JCS) form
  without `signatures` and without every `supportedInterfaces[].url`, hashed as received (no
  A2A SDK normalisation, so any other change to the card changes the pin). It is the one pin
  rule for every agent (web search design §4.1, amended by #556): `packages/mesh`'s
  `cardHash` (`resolveCard`) and the web-search fixtures' `conformance.ts` hold copies, and
  `test/agent-card.test.ts` pins all three equal on the web-search, unslop and request-post
  cards. `#531` checks it
  before each call. `agentId` (#537) is the card's stable id from the profile extension, written
  only when the card carries one; `addedEntry()` reads an entry whose `agentId` breaks the id rule
  as invalid. `skipFirstHopClick` (D14) is M4's and is never written now: before M4,
  `meshctl add --apply` is the human's approval for that agent.
- **`add --json` and `--expect-pin`** (add an agent by its card address, step 1). With `--json`,
  `runAdd` runs the same path through `planCapture` and prints the plan with `card`, built by
  `cardSummary()` (`src/mesh-add.ts`) from the card and the verdicts the summary uses, and set
  from the point the pin is computed, so every later refusal, a failed step and the dry run carry
  it and no earlier refusal does. Its card text goes through `claimText()` (`claim()`'s cleaning
  and caps without the quotes and escapes); its `id` is `--id`, else the move's target, else the
  usable id the name makes; `keysNew` is set only once the summary's trust words are known. The
  summary block is not printed under `--json`. `--expect-pin <sha256>` (64 lower-case hex, else
  usage) compares the pin right after it is computed, before every other refusal: a changed card
  is refused, nothing written, in the dry run too. `docs/mesh-call.md` lists the fields.
- **`meshctl add <card-url> [--id <id>] [--token-file <path>] [--expect-pin <sha256>] [--json] [--apply]`**, in this order,
  writing nothing and opening no connection until the fetch: the id (1–40 lower-case letters,
  digits and inner hyphens, never `unslop`, `request-post` or `web-search`); the card URL by the
  endpoint rule, then where it is (`reachOf()`, below); a loopback card URL needs `--token-file`, since `meshctl call` proves a
  loopback agent's identity with it before it sends anything (D17); the token file (a regular
  file the user owns, opened `O_NOFOLLOW | O_NONBLOCK`, no group or other permission bits, at
  most 4 KiB, one run of at least 32 visible ASCII characters); `mesh.json` readable and the id
  not in use. Then one `GET` of the card URL: `agent: false` (no keep-alive, no proxy), `Host`
  its authority, no token, cookie or Origin, no redirect, 64 KiB, one 5 s deadline.
  `checkAddedCard()` wants a name, at least one skill each with an id, and an A2A 1.0 JSON-RPC
  interface. The endpoint is the first such interface whose URL passes the endpoint rule on
  the card URL's own origin, so the token only ever goes where the card came from. Without
  `--id`, the id is the card's name lower-cased with other runs as one hyphen. `mesh.json` is
  read again after the fetch, and an id in use is refused: `add` never replaces an entry
  (remove it, then add it again). The card's profile extension, when present, must pass
  `checkProfile()` (below), and a card whose id another entry's `agentId` already holds is
  refused with a pointer to `--move`, so one agent never has two entries. The dry run prints
  `addSummary()` (publishable-agent design §4): the fixed untrusted header, then `Agent`,
  `Publisher`, `Signed`, `Keys`, `Auth`, `Card URL`, `Endpoint`, `Skills` and `Card pin` lines, every card
  string a quoted claim through `claim()` (tabs and newlines as spaces, every control, format,
  default-ignorable, tag and separator character as U+FFFD, capped: names, provider and skill
  descriptions 80, a provider URL 200, `\` and `"` escaped), an id, a SemVer version, a plain
  skill id or a plain `https` provider URL printed bare, and a missing field as "not declared";
  `Signed` (#536, below) prints verified keys' thumbprints bare; each `Skills` line ends with the
  skill's declared egress and residency (#535) in fixed phrases per enum value (`contacts
  nothing`, `sends your input to a search host the operator chooses`, `runs anywhere`, …), with
  named hosts printed bare (they passed the punycode check) and "egress not declared" or
  "residency not declared" when absent; never card text. Then the file it would
  write; `--apply` copies the token to
  `<mesh dir>/mesh/tokens/<id>` (0600, temporary file and rename) and then writes `mesh.json`
  atomically after a timestamped backup, every other key kept. New folders are 0700. Every
  refusal is fixed words, never the URL, the id or the token.
- **The endpoint rule (`addedPlace()`, §8.8)** for both the card URL and the endpoint:
  `http://127.0.0.1:<port>` (never `:80`) or `https://` on a DNS name (lower-case labels, a last
  label that starts with a letter so never an IP literal, at most 253 characters, never `:443`),
  each with an optional plain path (no `.` or `..` segment, percent-encoding, user, query or
  fragment). Any IP literal but `127.0.0.1`, `localhost` or plain `http` to another host is
  refused outright, with no connection.
- **Where it is (`reachOf()`, §8.8 and D18, #534).** Loopback; `tailnet`, a
  `<name>.<MagicDNS suffix>` name, the suffix read once per `add` by meshctl from
  `tailscale status --json` (`MagicDNSSuffix` while `BackendState` is `Running`; the CLI on PATH,
  else the app's) and asked only for a `*.ts.net` card URL; or `public`, any other name: someone
  else's host, another tailnet's name or a Funnel host, and a `*.ts.net` name while the suffix
  cannot be read. That last is safe because a public name connects only through the address
  check below, which refuses a tailnet's `100.64.0.0/10`. `mesh-add.ts` spawns nothing: the
  suffix is passed in (`MeshctlIo.tailnet` in tests). `status` reads entries by shape only; the
  call path (#530) re-checks the suffix for a local tailnet entry (`tailnetRefusal()`).
- **Public names (#534).** `src/public-address.ts` (Node core: `node:dns`, `node:net`'s
  `BlockList`) holds the address check. `isPublicAddress()` takes IPv4 outside this network,
  private, `100.64.0.0/10`, loopback, link-local, the IETF, documentation, 6to4-relay and
  benchmarking ranges, multicast and reserved; and IPv6 in `2000::/3` outside Teredo,
  benchmarking, ORCHID, documentation and 6to4, judging an IPv4-mapped or well-known NAT64
  address by its IPv4 (a scoped address is never public). `publicLookup()` wraps the resolver
  for `net.connect`: it asks for every address, fails with `NOT_PUBLIC` before any connection
  unless each is public, and returns only checked ones, so the socket connects to an address that
  passed (no rebinding between check and connect; a new connection on a keep-alive pool looks up
  again). `fetchCard()` reports `NOT_PUBLIC` as the failure kind `private`. A public card URL
  needs the publishable level at `add`: `signatureRefusal(v, false, …)` (signed) and then
  `publishableRefusal()` from `mesh-check.ts`, the publishable level's must tests that read only
  the card (`cardTests()`, shared with `check`), refused as `<test id>: <words>`; a residency other
  than `any` stays a warning. The entry gets `"public": true`; `addedEntry()` reads a public name
  without it, `public` on loopback, or any value but `true` as invalid. A move (`--move`, or the
  signed move) that would change whether an entry is public is refused. `MeshctlIo`, `CallIo` and
  `CheckIo` take `lookup`, `ca` and `isPublic` as test seams only.
- **Identity (D17).** `add` sends no token and does not run the HMAC proof: `meshctl call`
  (#530, below) proves a loopback agent's identity before every call, with the label
  `a2a-mesh`. A squatter that answers `add` gets a pin that the real agent's card will not
  match, and no token.
- **The profile extension (#537, publishable-agent design §3.4 and §3.7, D19 and D20).** URI
  `https://shariqh.github.io/agent-inbox/ext/profile/v1`; the spec is
  [`docs/ext/profile-v1.md`](../ext/profile-v1.md), served at that URI by the Pages site (below).
  `checkProfile()` in `src/agent-card.ts` (pure, fixed-word reasons): at most one such
  extension; `params` an object with only `id` (required), `keys` and `skills`; no `""`, `[]`,
  `{}` or `null` at any depth (a walk that stops at 32 levels); `agentIdRefusal()`'s id rule
  (`<domain>[/<segment>…]/<name>`: a lower-case DNS name with a dot and a last label that starts with a letter,
  `[a-z0-9-]` segments, a name of at most 40, 200 in all, so no scheme, user, port, query or
  fragment); `keys` 1-4 public JWKs (P-256 and P-384 `kty, crv, x, y`, Ed25519 `kty, crv, x`,
  base64url coordinates of the curve's length, no private or other member, none twice);
  `skills` exactly the card's skill ids, each an object holding only `egress` and `residency`.
  `egressRefusal()` (#535): `"none"` or 1-8 entries of exactly `purpose` (model, search,
  storage, web, api, agent), `hosts` (`"operator"`, `"any"`, or 1-8 lower-case punycode DNS
  names: a dot, at most 253 characters, a last label that starts with a letter so never an IP (the WHATWG URL parser reads a last label
  starting with a digit, `1` or `0x7f`, as an IPv4 number), and at most a
  leading `*.` before a name that still has a dot, so never `*`, `*.com` or an inner `*`) and
  `sends` (input, metadata); `residencyRefusal()`: caller-host, caller-mesh or any. `Profile.skills`
  carries the validated values to `addSummary()`. Signatures are #536's (below).
- **`meshctl add <card-url> --move <id> [--token-file <path>] [--apply]`** (#537, the unsigned
  move of design §3.4): `<id>` must be an entry `add` wrote, valid, with an `agentId`; the new
  card must declare that id and have the entry's pin (a changed card waits for #531's accept); a
  loopback card URL needs a token copy, the entry's or a new `--token-file`. `--apply` changes
  only `card` and `endpoint` (and the token copy with `--token-file`), keeping every other key, so
  the pin and the run records, which are keyed by the local id, stay; the dry run adds a `Move`
  line naming the old endpoint. The same card URL and endpoint again is "Nothing to do". `--id`
  and `--move` together are a usage error. The signed move (below) needs no `--move`.
- **Card signatures (#536, publishable-agent design §3.10, D21; decisions Q3, Q4 and Q6).**
  - *The verifier* is `src/card-signature.ts`: Node core and the card rule only, imported by
    `mesh-add.ts` and `mesh-check.ts`, never by the viewer or the stdio MCP server. Caps first,
    before anything is canonicalised or parsed: a nesting walk that stops past 32 levels without
    recursing (`tooDeep()`, also `check`'s `card.fetch` and `add`'s fetch, which no longer relies on
    the stack), 64 KiB, at most 4 `signatures` entries of `{ protected, signature }` base64url, each
    protected header at most 2 KiB decoded, a JSON object with a string `kid` that names no member
    twice in any object (JSON.parse keeps the last, another parser the first); anything else makes
    the card's signatures unreadable. The payload is the raw JCS form of the card without
    `signatures` (`signedPayload()` in `agent-card.ts`), with no normalisation and no precondition,
    so a card signed over any other payload fails closed. A signature's `kid` is looked up among the
    RFC 7638 thumbprints of the keys a valid profile lists (a profile `checkProfile()` refuses lists
    none); a `jwk`, `jku` or `x5u` in the header is never read or fetched. A signature whose `kid`
    names no listed key is *unlisted* and counts as no signature. For a listed key: `crit`, `b64`,
    `x5c` or a `typ` other than `JOSE` fail as `header`; the profile spec's algorithms are each bound
    to their key type, `ES256` to a P-256 key, `ES384` to P-384 and `EdDSA` to Ed25519, and any other
    `alg` (`none`, `HS*`, RSA) or an `alg` over another key type (an ES256 header naming a P-384 key,
    EdDSA naming an EC key) fails as `alg`; otherwise Node's `verify` (SHA-256, SHA-384 or none, with
    `dsaEncoding: "ieee-p1363"`) over `<protected>.<payload>`, a signature of the algorithm's length
    (64, 96 or 64 bytes), or `mismatch`. Our signer uses ES256 only. A failure on a card that is not
    canonical-stable (`unstableReason()`, the `card.stable` walk) carries the hint that its signer
    may have signed a different payload (an A2A signer drops empty and default values).
  - *`add`* (`signatureVerdict()`, `signatureRefusal()`): unreadable signatures, or any signature by
    a listed key that fails, refuse the card. Signed means at least one verified, the rest unlisted.
    An unsigned card (none, or only unlisted ones) is allowed on loopback and this Mac's tailnet
    (the local level, decision Q4); on a public name `signatureRefusal(v, false, …)` refuses it
    (#534, above). `--key-thumbprint <t>` (43 base64url characters) refuses a card
    no verified signature of `t` is on. The entry records `keyThumbprints`, the thumbprints of every
    key the card lists (trust on first use, decision Q3); since `keys` is inside the pin this is the
    pinned card's list, not a second pin. `addedEntry()` reads it as 1-4 thumbprints or the entry is
    invalid. The `Signed` line prints `yes, <alg> key <thumbprint> (…)` with "new to this Mac:
    trusted from now on if you --apply", "already pinned for agents.<id>" or "matches
    --key-thumbprint", or `no` with why, and `Keys` the count listed.
  - *The signed move (§3.4).* A card whose agent id an entry holds is that agent when a key in that
    entry's `keyThumbprints` signed it: `add <new-card-url>` without `--move` then moves it exactly
    as `--move <id>` does (same pin required; the `Move` line adds "signed by a key its pinned card
    lists"; a loopback URL still needs `--token-file` before the fetch). A card that claims the id
    but is signed only by another key is refused; an unsigned one still points to `--move`.
  - *Not on every call.* `call` checks the pin, which covers everything but the interface URLs and
    `signatures`, and connects only to the entry's endpoint, so a refetched card with stripped or
    broken signatures and the same pin still calls (`test/mesh-call.test.ts`). Accepting a changed
    card (#531, C5) verifies again.
  - *The signer* is `packages/mesh/src/card-signing.ts`: `signCard()` refuses a card that is not
    canonical-stable (no `""`, `[]`, `{}` or `null`, no `"required": false` on an extension), no key,
    or a key the card's profile does not list, and replaces `signatures` with one ES256 signature per
    key (protected header `{ alg: "ES256", typ: "JOSE", kid }`). `loadSigningKeys(meshDir, agent)`
    opens only `<agent>.jwk` and, while rotating, `<agent>-next.jwk`, through `readPrivate()`
    (`O_NOFOLLOW`, regular, this user's, 0600, at most 4 KiB) in a keys folder that is no symlink
    and 0700, and checks each holds exactly a P-256 private JWK whose `d` signs for its `x`/`y`.
    Web search signs with it since C7 (above) and unslop follows in C9; request-post's service signs
    with its own key, and its fixture card (C8) with a key made at signing time.
  - *SDK interop* (`packages/mesh/test/card-signing.test.ts`, where `@a2a-js/sdk` 1.3.0 is
    installed; it loads the root verifier at run time because it is outside the package's
    `rootDir`): on a card whose bearer requirement is `"list": ["call"]` our signer's card verifies
    under the SDK's `verifyAgentCardSignature` (the callback looks the `kid` up in `keys`) and the
    SDK's `generateAgentCardSignature` verifies under ours; with `"list": []` the SDK's signature
    fails ours with the hint, the SDK would not notice the auth requirement removed, and our signer
    refuses the card.
- **`meshctl key create|show|rotate|retire <agent> [--apply]`** (`src/mesh-keys.ts`, decision Q6):
  one P-256 key per agent at `<mesh dir>/mesh/keys/<agent>.jwk` (`kty`, `crv`, `x`, `y`, `d`),
  written `O_EXCL | O_NOFOLLOW` and `fchmod` 0600, every folder it makes `chmod` 0700, so the modes
  hold whatever the umask; an existing keys folder must be a 0700 folder the user owns. An agent
  name is `add`'s id charset (built-ins included) and never ends in `-next`, which names a
  rotation's file. `create` refuses an existing key; `show` prints `Key`, `Thumbprint` and
  `Public JWK` (never `d`) for the key and, while rotating, the next key; refusals name the path
  and a fixed reason, never the content. Every command but `show` is a dry run without `--apply`.
- **Rotating a signing key.** The pin covers `keys`, so each step is a card change for callers.
  1. `meshctl key rotate <agent> --apply` writes `<agent>-next.jwk`.
  2. List both public keys (`meshctl key show <agent>`) in the card's profile `keys`; the agent
     signs with every key it has, so the card carries both signatures. Callers accept the changed
     card (#531; C5 makes a change to `keys` alone, endorsed by a pinned key, a lighter accept).
  3. Keep both listed for at least 30 days, so a caller who did not call in between still sees a
     signature by a key it pinned.
  4. `meshctl key retire <agent> --apply` renames `<agent>-next.jwk` over `<agent>.jwk`; then drop
     the old public key from the card. A copy on another host gets its own key, listed beside the
     others (at most 4), never a copy of this file. A lost key: create a new one; callers see a
     key change no pinned key endorses and accept it deliberately.
- **`meshctl remove <id> [--json] [--apply]`** deletes only an entry `add` wrote (one with `card`), with
  a backup (deleting `mesh.json` when nothing else is left, like `disable`), then its run records
  (`runs/<id>-<date>.jsonl`, through `runFiles()`'s checks; the dry run counts them, #530), so an
  agent added later under the same id starts with no history, then the token copy and the
  `runs`, `mesh/tokens` and `mesh` folders when they are then empty. It refuses a built-in
  name (`disable` turns those off) and an `agents.<id>` that has no `card`.
- **`meshctl status`** adds one `Added agent <id>:` line per generic entry: its endpoint, the
  `agentId` when it has one, the pin's first 12 hex digits and whether the token copy exists; an entry that breaks a rule is
  shown as off without echoing any field. The Mesh line counts valid ones as "N added agents".
- **The viewer** knows only `unslop` and `request-post`: an added entry alone puts no `mesh`
  key in `/api/version`, starts no check and opens no connection; beside a known agent, the
  section counts it among the agents "not shown by this build".
- `test/mesh.test.ts` holds the tailnet allowlist (another tailnet, an unreadable suffix, the
  status parser), the dry run (one card GET with no Authorization, cookie or Origin;
  the pin unchanged by the interface URL), add then remove leaving the tree as before but
  backups, each bad-card and fetch refusal, every refused card URL with no connection opened
  (a counting listener), built-in, malformed and existing ids, the token-file checks, remove's
  refusals and that the viewer never connects to an added agent, plus the summary's cleaned,
  capped and quoted claims, `agentId`, a doubled agent refused, and `--move`: keeping the local
  id, pin, token copy, run records and other keys, and refusing another id, a changed card, a card
  or entry with no id and every entry it cannot move; and #536's signed add (`keyThumbprints`,
  the `Signed` line), tampered, unreadable and non-ES256 signatures refused, `--key-thumbprint`,
  an unlisted signature counted as unsigned, the signed move and an impostor key refused.
  `test/card-signature.test.ts` holds the verifier (tampering with any field, auth included; an
  unlisted or private key; `alg` none, HS256, ES384, a P-384 key; a header `jwk` ignored; `crit`,
  `b64`, `x5c`, `typ`; the caps; the empty-values hint), the publishable rule, the signer's
  refusals, `loadSigningKeys()`'s file checks and `meshctl key` (modes under umask 000 and 277,
  never printed, rotation). `test/mesh-call.test.ts` adds, calls, moves
  to a new port and calls again: one entry, one pin, both runs under the local id.
  `test/agent-card.test.ts` pins `checkAddedCard`, `canonicalCard`, `checkProfile`,
  `agentIdRefusal` and `claim`.
- **The extension specs' site (#537, design §6, D22).** `scripts/pages-site.mjs` (Node core, no
  dependency) turns every `docs/ext/<name>-v<N>.md` into `ext/<name>/v<N>.html`, which GitHub
  Pages serves at the extension-less URI `https://shariqh.github.io/agent-inbox/ext/<name>/v<N>`
  with no redirect, plus `ext/<name>/v<N>/index.html` for the trailing slash and an `index.html`
  listing them. It reads nothing else in `docs/`, refuses any other file in `docs/ext/`, renders
  only the Markdown subset the specs use and escapes every source character.
  `.github/workflows/pages.yml` builds it and deploys with `actions/upload-pages-artifact` and
  `actions/deploy-pages` on a push to `main` touching `docs/ext/**`, the script or the workflow,
  or by hand; the deploy job alone holds `pages: write` and `id-token: write`, runs only on
  `main`, and pull requests never run it. Pages must be enabled with the source "GitHub Actions"
  (a repository setting, done by hand). `test/pages-site.test.ts` pins the exact file list, the
  rendering and the workflow's triggers and permissions.

## Calling an added agent (#530)

`meshctl call <id> [--skill <skill>] [--json] [--report <file>] [--timeout <s>] < request` is
`src/mesh-call.ts`, the one generic client (D15): Node core plus `agent-card.ts`,
`agent-result.ts`, `mesh-add.ts`, `mesh-config.ts` and `mesh-identity.ts`, imported only by
meshctl's async entry (`runMeshctl` alone answers with its usage and 4). It never spawns (the
tailnet suffix comes in as `CallIo.tailnet`, meshctl's `tailscale status` reader), never reads a
terminal and never uses a proxy. One agent is started for it: when nothing answers a made agent
(below), `CallIo.made`, which meshctl's entry fills in, starts the runner from its start profile. User page and the one exit table: [`docs/mesh-call.md`](../mesh-call.md)
(0, 11-16, 4; the numbers match unslop's and request-post's where the meaning matches, and 16 is
a changed card).

- **Before any connection:** arguments, with the id first (4); a `--report` that is a symlink or
  not a regular file (4); a terminal on stdin (4); the request, at most 64 KiB of UTF-8, not blank
  (11). Then off (14): `mesh.json` by the one reading rule, `addedEntry()` (now returning the card
  URL too) for an entry `add` wrote; for a local tailnet entry `tailnetRefusal()` again with this
  Mac's suffix (§8.8), never for a public one (#534); the token copy through `readPrivate()` (moved from unslop's client into
  `mesh-config.ts`, with `openPrivate()`), required on loopback. The run record is armed here.
- **The card, then the pin.** On loopback `meshLink(port, token, 'a2a-mesh', <card path>)`: the
  card request carries the challenge and the proof is HMAC-SHA256(token, `"a2a-mesh/v1\n" + nonce`)
  (D17). One fixed label for every added agent, since the agent cannot know the id the human
  picked and its token already separates it from other agents; the label keeps the proof from
  passing for unslop's or web search's. Not proven is 14, and the peer received only the nonce.
  On a tailnet name `tlsLink()` (`node:https`, `rejectUnauthorized: true` whatever the
  environment says, keep-alive, one socket; `CallIo.lookup` and `CallIo.ca` are test seams only): no challenge, the
  token on every request to that origin only. A public entry's `tlsLink()` resolves through
  `publicLookup()` (#534), so an answer that is not public fails the card request (15) before any
  connection. Nothing answering, a failed fetch, a non-200 (no
  redirect is followed) or no JSON card of at most 64 KiB is 15. `cardSha256()` of the fresh card
  must equal the entry's `cardSha256`, else 16 with the way to accept it again (until #531:
  `remove`, then `add` again) and nothing else is sent. Then `checkAddedCard()` (15), and
  `--skill` must be one of the card's skill ids (11). The skill is not sent: A2A 1.0 has no
  field for it, and a strict front door (web search's) refuses unknown metadata.
- **The task.** One message with one text part and nothing else, `A2A-Version: 1.0`:
  `SendStreamingMessage` when `capabilities.streaming` is true, else a blocking `SendMessage`,
  to the entry's endpoint path (never a URL from the refetched card). Results are A2A 1.0's
  wrappers (`task`, `message`, `statusUpdate`, `artifactUpdate` with `append`). A task not yet
  final when the stream ends, or when `SendMessage` returns, is read with `GetTask` every 5 s
  (three misses end it). One `--timeout` (default 300 s) covers the whole call, so a silent or
  drip-fed stream is bounded; at it, or at 4 MiB of stream, the task gets `CancelTask`. An
  `INPUT_REQUIRED` or `AUTH_REQUIRED` task is cancelled too: the client is one-shot.
- **The answer.** `COMPLETED` is 0: the artifacts' parts (else a direct message's, else the
  status message's), text as sent and data as two-space JSON, through `frameResult()` (#528) with
  the id and the fresh pin; `--json` gives its JSON frame. `REJECTED` is 11, or 12 when its data
  part says `code: 12`; HTTP 429 and 503 are 12; HTTP 401 and 403 are 14; anything else is 13.
  stderr is fixed words (the cleaned skill ids of a refused `--skill` are the one exception).
  `--report` writes `{ exit, state?, …frame }` after every run past the arguments (`O_NOFOLLOW`,
  0600); one it cannot write makes the exit 13. `state` sits outside the frame, so the client
  keeps only A2A 1.0's `TASK_STATE_*` names and ignores any other string an agent sends. stdout gets the frame only on 0.
- **Run records.** `runClient('call', …)` appends one record per call under the id: `mesh-runs.ts`
  takes any id that fits `add`'s id rule as kind `added`, with the common fields, `op`
  always `call`, the outcomes of the exit table (16 is `card-changed`) and `reason` from the
  client's own fixed words, plus, for a made agent only, the `server` and `model` it reported for
  that run (A2A metadata under the profile extension on the artifact or the final status message,
  which the kit's `RunResult.metadata` carries; one server per run, so a card served by several
  servers later needs no new field). The day file is `<id>-<date>.jsonl`; `pruneRuns()` without a list
  now expires every agent's files, added ones included. An agent's page reads them in its Run history,
  with `<server> · <model>` on each run that names them. `remove <id>` deletes them with the
  entry, `forget-runs --id <id>` on their own, and `forget-runs --all` with every other agent's.
- **Tests:** `test/mesh-call.test.ts` runs the client against a fake agent built from the
  web-search conformance fixtures (card, recorded streams, `GetTask`, `SendMessage` answers):
  the exact frame and `--json`, the wire request, `SendMessage` for a card that does not stream,
  the `GetTask` fallback, the deadline over a silent and a drip-fed stream with `CancelTask`, each
  exit, a squatter (no proof, unslop's label, another token) that receives neither the token nor
  the request (counted bytes), a changed card refused before any request, a reordered card
  accepted, `--skill`, every off case with no connection or DNS lookup, a tailnet name that does
  not speak TLS, and verified TLS against certificates `openssl` makes at test time for a
  placeholder tailnet name (a self-signed one refused, also with `NODE_TLS_REJECT_UNAUTHORIZED=0`;
  a test CA's leaf accepted for the agent's name and refused for another name, each refusal with
  no request and no token), the terminal rule (an `isTTY` stdin and the real CLI under
  `script`) and the run record. A public agent (#534), against a TLS fake with a test CA made at
  test time for `agent.example.org`: `add` then `call` with the token on the call only and the
  entry marked public; the same loopback answer judged as it is (no connection, 15); at `add`, a
  redirect, loopback, private and tailnet answers (no connection), a certificate for another name,
  an interface on another origin, an unsigned and an unpublishable card, each refused with no
  token sent; a refetched card naming another origin not followed; hand-edited entries that break
  the public rule off (14); and a move between public and local refused.
  `test/public-address.test.ts` holds every refused and allowed range and `publicLookup()`'s
  answers. `test/mesh.test.ts` pins its imports, `test/prstate.test.ts`
  keeps it out of the stdio graph. `packages/mesh/test/a2a-cli-interop.test.ts` (#532) checks
  interop with the official `a2a` CLI both ways: it replays the requests `a2a` 0.4.0 sent to web
  search's front door, spawns `meshctl add` and `call` against an `@a2a-js/sdk` agent with and
  without the proof, and, when `a2a` is on PATH or in `A2A_CLI`, runs the CLI's `send` and its
  `server --echo` (a2a-go) for real.

## Checking a card: `meshctl check` (#538)

`meshctl check <card-url> [--level local|publishable] [--strict] [--json] [--token-file <path>
[--send <file>]]` is `src/mesh-check.ts` (publishable-agent design §5, D23, slice C2): Node core
plus `agent-card.ts`, `mesh-add.ts`, `mesh-config.ts` and `mesh-identity.ts`, imported only by
meshctl's async entry (`runMeshctl` answers with its usage and 4). It writes nothing, spawns
nothing (the tailnet suffix comes in as `CheckIo.tailnet`, asked only for a `*.ts.net` card URL)
and never reads a terminal. User page, test table and exits: [`docs/mesh-call.md`](../mesh-call.md).

- **Before any connection (4):** arguments (`--send` needs `--token-file`); the card URL by
  `add`'s `addedPlace()`; `--token-file` for any card URL since #534, read by `readTokenFile()`
  (moved from meshctl into `mesh-config.ts`, 0600 required); the `--send` file (`O_NOFOLLOW`, regular, at most 64 KiB of UTF-8, not blank).
  Every refusal is fixed words, never the URL.
- **The card.** `fetchCard()` is `add`'s fetch split out of `fetchAddedCard()` (which keeps its
  words): one GET, `agent: false`, `rejectUnauthorized: true` for https whatever the environment
  says (#534), no redirect, 64 KiB, one deadline, a JSON object; it returns a
  failure kind (`refused`, `timeout`, `dns`, `private`, `tls`, `cut`, `redirect`, `http`,
  `too-large`, `not-json`), and `CheckIo.lookup`/`ca`/`isPublic` are test seams. A card URL `add`
  would place as public (`elsewhere` or `unknown`) is fetched, and live-tested, through
  `publicLookup()` (#534). `check` adds a nesting walk that stops
  past 32 levels without recursing. Any `card.fetch` failure is exit 15; `card.shape`
  (`checkAddedCard()`) failing stops the run too.
- **Static tests** are walks and field checks with no schema table: `card.stable` looks for
  `""`, `[]`, `{}`, `null` anywhere and `"required": false` on an extension; `auth.supported` is
  `bearerUsable()`, shared with `add`'s summary; `profile.present` is `checkProfile()` and
  `profile.id` `agentIdRefusal()`. `profile.egress` and `profile.residency` (#535) run
  `egressRefusal()`/`residencyRefusal()` on each card skill's entry, read from the raw params so
  they report even when another part of the profile is invalid: `invalid` before `missing`,
  `skip`/`no-profile` with no profile. A card on a public name or another tailnet (`where ===
  'elsewhere'`, or `'unknown'`, which `add` places as public) whose residency is not `any` gets `not-any-public`, an outcome marked `warn` that
  counts as a should even at the publishable level (§3.9: "warns"), so only `--strict` fails it. `ext.required` knows one spoken extension, the profile.
- **Signatures (#536)** use `verifyCardSignatures()` (above): `signature.present` passes with a
  verified signature by a listed key, else `absent` or `unlisted` (should locally, must when
  publishable); `signature.valid` (must) is `skip`/`none` without a signature by a listed key, else
  `unreadable`, `header`, `alg`, `mismatch` or `mismatch-unstable` (the hint); `signature.extra`
  (info locally, should when publishable) is `unlisted` when a signature names no listed key.
- **Live tests** run only with a token, an endpoint that passed and a card that declares bearer
  auth. On loopback `meshLink(port, token, 'a2a-mesh', <card path>)` proves the agent first
  (`live.identity`); unproven, nothing else is sent. On https `tlsLink()` (through
  `publicLookup()` for a public name), and `live.identity` is `skip`. `live.auth` goes through `bareLink()` (new in `mesh-identity.ts`: no
  token, no proof). `GetTask`/`CancelTask` on a random UUID must answer -32001, an unknown method
  -32601; only `--send` sends `SendMessage`, then polls `GetTask` until a final or
  `INPUT_REQUIRED` state (300 s), reads it once more and cancels it (`CANCELED` or -32002).
- **Results.** Severity by level (`auth.*` at the local level is a must on loopback or with a
  token, else a should), then `pass`, `fail`, `warn`, `info` or `skip`; `--strict` turns a missed
  should into `fail`. `CHECK_REASONS` lists every reason id with its words; `--json` is
  `{ level, ok, tests: [{ id, severity, result, reason }] }`. The table quotes the card's name
  through `claim()` under the untrusted header and shows no other card text.
- **Tests:** `test/mesh-check.test.ts` runs a counting fake agent that signs the card it serves
  with a key the good card lists: a good card passes every C2 and C3 test at the publishable level;
  one recorded card per signature reason id; one recorded bad card per reason id; every `card.fetch` kind
  (exit 15, nothing posted); every live reason; a squatter that gets neither the token nor the
  message; no POST without `--token-file` and no `SendMessage` without `--send`; usage cases with
  no connection; `--strict`; the cleaned table; public, this-tailnet and other-tailnet https
  names through a test CA, live tests on a public name and its `private` refusals (#534); the
  token never in stdout or stderr; our three cards as they are; and
  a final test that every reason id was reached. `test/mesh.test.ts` pins its imports,
  `test/prstate.test.ts` keeps it out of the stdio graph.

## Calling request-post (R3)

`meshctl request-post file | status | wait [--through-go]` is `src/request-post-client.ts`: Node
core plus `mesh-config.ts` and `agent-card.ts`, imported only by meshctl's async entry (`runMeshctl` alone answers
with the usage and 4). User page, exit table and the routing text: [`docs/request-post.md`](../request-post.md).
Its exit codes are its own (design §3.3: 0, 11-16, 124, 4); `docs/unslop.md` has unslop's, and
the two share numbers, not meanings.

- **Before any connection:** arguments (4); a `--report` that is a symlink or not a regular file
  (4); for `file`, a terminal on stdin (4: it never reads `/dev/tty`), then the brief, at most
  8 KiB of UTF-8, not blank, no control characters but tab and newline, CRLF read as LF (else 11,
  naming `brief`). Then off: no `agents.request-post` passing `requestPostEndpoint()`, or a device
  token that is not a 0600 regular file the user owns (opened `O_NOFOLLOW`), is 14.
- **This Mac's tailnet (#557, §8.8).** Before each exchange (so each `wait` poll too) a tailnet
  endpoint is checked with `inTailnet()` against `RequestPostIo.tailnet`, meshctl's
  `tailscale status` reader (the client itself never spawns). A mismatch (another tailnet, a
  Funnel host, or this Mac switched to another account mid-command) and an unreadable suffix are
  both 15 with nothing sent, not even a DNS lookup: unavailable and temporary, so `wait` keeps
  polling, and never 14, whose in-session path could file a duplicate of a request already filed.
  The mismatch says "switch back, or run meshctl enable --request-post again". The loopback form
  never asks. `enable`'s own refusal is unchanged.
- **The wire.** `node:http` or `node:https` with `agent: false` (no keep-alive and no environment
  proxy), `Host` exactly the endpoint's authority, the TLS name the endpoint's host, no `Origin`,
  and never the card's URL. Redirects are not followed: a 3xx on the card is 15, on the call 13.
  Each call first reads `GET /.well-known/agent-card.json` (no token) and checks both skills, a
  JSON-RPC interface with `protocolVersion` `1.0`, and the request-post extension with `api: 1`
  under either `https://shariqh.github.io/agent-inbox/ext/request-post/v1` or the old
  `urn:agent-inbox:ext:request-post:v1` (publishable-agent design §6, C6; the Pages URI wins when a
  card declares both, and the metadata goes under the URI the card declares; C10 drops the URN),
  so the client keeps working while the service switches; a mismatch is 15 with "update agent-inbox or the service" (design §3.3 lists a card
  mismatch under 15, and the R1 fixture `10-unavailable.json` says the same). Then one blocking
  `SendMessage` (40 s: a margin over the service's 30 s task limit, so the service's lock-wait 12 is
  never cut to 13) with `Authorization: Bearer <token>` and `A2A-Version: 1.0`: one text part
  (the brief, or `status`) and the metadata R1 pins (`skill` plus the §3.2 fields and
  `idempotencyKey`, or `requestKey` / `pageId`).
- **Sent or not.** A failure before the socket connected (TLS: before `secureConnect`), such as a
  tailnet name that does not resolve (the shared-tailnet case), a refused connection or a failed
  handshake, is 15: nothing reached the service. Once connected, a timeout, a cut body, an HTTP
  status other than 200, 401 and 403, a JSON-RPC error or an answer without a task is 13. HTTP 401
  and 403 are 15 (a revoked token, or a shared tailnet without the app capability).
- **The key** is `requestKey()`, R1's pre-image (four lines: `request-post/v1`, brand, sorted
  channels, then `slug:`, `url:` or the NFKC title) in lower-case RFC 4648 base32, 26 characters;
  the test runs every `keys.json` vector through it. `--key` replaces the sent `idempotencyKey`
  and adds `keyOverride: true` beside it, which R1's README defines: the service (P2a) refuses a
  key that is not the derived one without it. Without `--key`, `keyOverride` is never sent.
- **The answer:** the data part from the one artifact on `COMPLETED`, else the status message
  (R1); `COMPLETED` with code 0 is 0, `REJECTED` is 12 with code 12, 16 with `reason: conflict`,
  else 11; anything else is 13. stdout gets the data part as JSON only on 0, with C1 controls and
  U+2028/2029 escaped. stderr gets one line; every agent string in it has C0, DEL and C1 controls
  and line separators replaced by a space. `--report` writes the data part of every answer that
  has one (`O_NOFOLLOW`, 0600); a report it cannot write makes the exit 13. Every other exit after
  the argument checks (14, 15, 124, a local 11 or 4, an internal error's 13) writes `{ "code": <exit> }`
  the same way, so a stale report never survives.
- **`wait`** (design §4.3) reads at once, then every 2 minutes until 30 minutes from its start,
  then every 15. A final phase (with `--through-go`, not `awaiting-go`) exits 0. A busy answer
  (12) waits its `retryAfterMs`, between 2 and 15 minutes, and does not count as failure. 13 and
  15 (but a card mismatch) back off 30 s, 1, 2, 4, 8 and 15 minutes, the last wait shortened to
  land on the 30th minute of the streak, which exits 15; a good read ends the streak. 11, 14 and
  a card mismatch end it at once. At 4 hours from its start it exits 124. `now` and `sleep` are
  injectable, so the tests run it on a fake clock.
- **Tests:** `test/request-post-client.test.ts` runs the client end to end against a fake A2A
  server answering with R1's fixtures, checking each request it sends with `checkExchange` and
  `checkStatus`: every exit code, the key vectors, the override, the card checks, redirects, an
  unresolvable tailnet name (an injected `lookup`), a failed TLS handshake, a cut answer re-run
  with the same key, `wait`'s cadence, backoff, the 30-minute 15, 124 and `--through-go`, control
  bytes, the terminal rule (an `isTTY` stdin and the real CLI under `script`), off (a counting
  listener over every off case) and a spy on every `node:child_process` entry point around each
  run. Off tests (a)-(d): `test/prstate.test.ts` lists the client as a mesh module the stdio
  graph must not reach, `test/mesh.test.ts` pins its imports and checks that no viewer,
  `public/` or `electron/` file names it, and the dependency and snapshot-trigger fixtures are
  unchanged.

## Routing skills (#513)

Design: the mesh design's §6.7 (D15) and §8.5. A harness finds a mesh agent through a routing
`SKILL.md` that points at the agent's shim, `<mesh dir>/bin/<agent>`. `src/mesh-skills.ts` (Node
core, `./mesh-config.js`; meshctl only) writes and links them.

- **One folder per agent**, `<mesh dir>/skills/<agent>/SKILL.md`: harnesses pick a skill by its
  description, so each agent gets one focused description. After every `enable` and `disable`
  (whole mesh or one agent, dry run included) meshctl plans the folders the mesh.json it leaves
  calls for: one for each agent that is on by its client's rule and has a template, none for any
  other (its `SKILL.md` deleted, then the folder and `skills/` when empty). `enable` writes it
  before `mesh.json`, so the switch stays the last thing written; `disable` removes it after.
  `skills link` runs the same plan first. Folders are 0700 and `SKILL.md` 0644, written through a temporary file and a
  rename; a `skills` folder or agent folder that is a link or a file is refused with a note.
- **Fixed text only.** The templates are string constants in `src/mesh-skills.ts`; the only
  substitution is `<mesh dir>`, the mesh dir's own path, and only when it is one plain shell word
  (letters, digits, `. _ / @ + -`, and a leading `~`), else no skill is written and a note says
  why. The path is written as `~/…` when the mesh dir is inside the home folder (`shownDir`) and
  as the absolute path otherwise: Copilot CLI's path check denies an absolute shim path in a
  non-interactive run, and the `~/…` form is also what the hosts' allow rules name (#584).
  `routingSkills(doc, dir, home)` is pure, and no card field, other `mesh.json` value or agent output
  reaches a skill. `docs/unslop.md` quotes unslop's template and `docs/unslop-code.md`
  unslop-code's (#652, which has no `rules.md` link); `test/mesh-skills.test.ts` fails
  when they differ and pins the text in `test/fixtures/routing-skills/`. unslop's skill says
  the rules are in `rules.md` beside it, and meshctl makes that a symlink (below) rather than
  have the skill name the profile, which Copilot CLI could not read (#584). request-post has no template: its routing text is part of the private
  skill with the brief guidance (`docs/request-post.md`). Agents added with `meshctl add` get none
  yet (a follow-up: a template that calls `meshctl call <id>` through a shim, with the id as the
  only substitution).
- **make-agents, a skill with no agent.** The third template teaches a chat to make an agent with
  `meshctl new` (`docs/made-agents.md` quotes it; its test and fixture sit beside the other two).
  Its switch is a top-level `"makeAgents": true` in `mesh.json`, written by `meshctl enable
  --make-agents` and removed by `disable --make-agents`. It cannot be an `agents` entry: the app
  (`src/mesh-agents.ts`) and `meshctl status` count every `agents` key as an agent, and the shared
  runner reads `agents.*` only. It has to live in `mesh.json` because `routingSkills(doc, …)` decides
  which folders exist from the file a command leaves (every `enable`, `disable` and `skills link`
  removes a folder it does not want), so any other switch would be undone by the next
  `enable --unslop`. Only the value `true` is on, `parseMesh` already keeps an unknown top-level
  key (no schema bump), and `routingSkills` lists it after unslop and unslop-code. The text names the
  shim, `~/.agent-inbox/bin/meshctl`, never `<mesh dir>`, and that shim acts on `~/.agent-inbox`
  unless `AGENT_INBOX_MESH_DIR` or `AGENT_INBOX_DB` is set where the chat runs, so `PLAIN_PATH`
  applies only to a template that contains `<mesh dir>`, `enable --make-agents` refuses any other
  mesh dir (`disable` never does), and `skillPlan` leaves make-agents out of every mesh dir that
  does not show as `~/.agent-inbox` (a copied or moved `mesh.json` with `makeAgents: true`): one
  fixed note, its folder and meshctl's links removed like an off skill's, and `status` says
  `off (the mesh dir is not ~/.agent-inbox)`. A skill that cannot be written is a **refusal, not a note**: for
  the other agents a blocked folder is a note because the enable's main effect is its agent, but
  here the skill is the whole effect, so `enable --make-agents` detects the plan having left
  `make-agents` out and exits 1 before any step, writing no `mesh.json`; only make-agents' own line
  becomes the refusal, other agents' lines stay notes. `skillState` (the one new export) reads the
  skill file (`present`, `missing`, `differs`, or `blocked` when `skills/` or the folder is a file
  or a link, which `status` words without advising a rewrite) and the three host folders, read only, for `status`
  and for the `Next: meshctl skills link --apply …` hint a successful `--apply` prints. Folders,
  backups, links and the lock follow the rules above unchanged; a removal names it `(the make-agents
  skill is off)`, and `disable --make-agents` removes the folder and links first and the switch last,
  so a failure in the middle leaves the switch on with the skill present. Its `call` line uses a `<` redirection, the one place a template does, since
  `meshctl call` takes its text no other way.
- **The `rules.md` link (#584).** When `<mesh dir>/mesh/wrappers/unslop.json` has an absolute
  `skill` whose folder holds a regular `rules.md` (read through links; a profile naming the
  generated folder itself, by path or through a link such as `~/.claude/skills/unslop`, is ignored), the plan makes `<mesh dir>/skills/unslop/rules.md` a
  symlink to it. Only the path is read: no byte of the file or the profile reaches a skill. meshctl
  owns the link and nothing else at that name: a symlink whose own text is an absolute path ending in `/rules.md`
  (a relative link is not) is ours, so it is refreshed when the profile's folder changes and removed when the profile or
  its `rules.md` goes missing or the folder is removed; a file, a folder or any other link there
  is left alone, with a note (the exit of `skills link` is then 1). `skills unlink` removes host
  links only, so the rules link stays with the folder. The skill's text says that when `rules.md`
  cannot be read, the agent returns the text unchanged instead of editing without the rules.
- **The skill's failure text (#584).** It runs `<mesh dir>/bin/unslop --kind … --in <file>
  --report <file>` directly (no redirection, so Claude Code's `Bash(~/.agent-inbox/bin/unslop:*)`
  matches) and, on any exit but 0 or a timeout, tells the person the unslop agent was not used,
  with the exit code and the shim's last stderr line, before an in-session edit; it never
  retries. Exit 18 (a stale shim, both shims) adds "run `meshctl enable --unslop --apply` again".
  A missing shim file is the agent being off. The email section carries a generic completion
  check. `docs/unslop.md` holds the allow rule for each host.
- **`meshctl skills link [--target claude|agents|all] [--apply]`** links `~/.claude/skills/<agent>`
  (Claude Code) and `~/.agents/skills/<agent>` (Codex; Copilot CLI reads it too) to the generated
  folder, an absolute symlink. A target folder reached through a link is linked once. A name held
  by anything meshctl did not make (a folder, a file, or a link elsewhere) in either target or in
  `~/.copilot/skills` blocks that agent entirely: it is named on stderr, nothing is linked for it,
  and the exit is 1 after the other steps. Two skills of one name would compete, and Copilot CLI
  1.0.108 prefers `~/.copilot/skills` over `~/.agents/skills` (checked by hand, #513).
  **`skills unlink`** removes only links that resolve into `<mesh dir>/skills/`, in the targets
  named; the folders follow `mesh.json`, not unlink. Every plan also removes links of ours whose
  agent is off or whose name differs from their folder's, dangling ones included. Both are dry
  runs without `--apply`.
- **The setup lock.** Any applied plan with a link step (`skills link|unlink`, and an
  `enable`/`disable` that removes a link) first takes the installers' lease
  (`scripts/setup-lock.sh`: `AGENT_INBOX_INSTALL_LOCK_DIR`, else `~/.agent-inbox/install-agents.lock`)
  the same way, `lockf -s -t 0 9` on macOS (else `flock -E 75 -n 9`) on a descriptor meshctl
  keeps open until the steps end, and refuses with nothing changed while another setup holds it.
  A dry run takes no lock.
- **Backups never go in a skills folder.** Copilot CLI reads every folder there, so a copy would
  compete with the real skill. A `SKILL.md` meshctl replaces or removes whose text this build
  would not write (an older template or a hand edit) is kept as
  `<mesh dir>/backups/skills/<agent>-SKILL.md.bak-<time>` (0600). meshctl never replaces a folder
  or link it did not make, so nothing of the user's needs one.
- **Copilot CLI and symlinks.** Its docs do not say whether it follows a symlinked skill folder.
  Copilot CLI 1.0.108 lists one in `~/.agents/skills` (`HOME=<scratch> copilot skill list`,
  #513), so `link` makes symlinks only; if a later version stops following them, a copied folder
  that meshctl rewrites on every change is the planned fallback.
- `test/mesh-skills.test.ts` holds the pure generation (`~/…` inside the home folder, the absolute
  path outside it, the failure and email text, the rules link made, refreshed, removed and never
  over a foreign file) with a hostile description in every
  entry, the doc parity and snapshot, enable and disable writing and removing the folder, the
  backup, link and unlink in a temporary `HOME` (dry runs change nothing, a foreign folder or link
  in each of the three folders is reported and blocks the agent, ours dangling is removed, a
  foreign dangling one is not), the shared lock both ways, and the off tests (no `mesh.json` or no
  agent on: no folder, no link; `disable --apply` removes every folder and link meshctl made), and
  for make-agents: the pinned text and its drift against `docs/made-agents.md`, `enable` and
  `disable --make-agents` (dry run, backup, refusals, the `Next:` hint, `--json`, usage errors), the
  `status` line, the other enables and disables leaving it alone, and a person's own skill of the
  name blocking its link in each host folder.
  `test/prstate.test.ts` and `test/mesh.test.ts` keep the module out of the stdio graph, the
  viewer, `public/` and `electron/`, and pin its imports.

## Model servers

User guide: [`docs/model-servers.md`](../model-servers.md). A model server is a local agent's
OpenAI-compatible backend, or Claude Code or Copilot on this Mac, added once by name; a profile names it
instead of holding `baseUrl` and `apiKey`. The command line and the agent program read it; the
app shows it through the bridge (`docs/architecture/electron-app.md`).

- **One file, one rule, two readers.** `<mesh dir>/mesh/servers.json` is `{ "schema": 1,
  "servers": { "<name>": { "baseUrl", "apiKey"? } or { "kind": "claude-code" | "copilot" } } }`, mode 0600 in
  a 0700 folder.
  `src/mesh-config.ts` (`readServers`, `parseServers`, `baseUrlRefusal`, `isKeySource`) and
  `packages/mesh/src/mesh-config.ts` (`readServers`) apply the same rule: a regular file (never a
  symlink) this user owns with no group or other bits, at most 64 KiB; nothing but `schema` and
  `servers` at the top and `baseUrl`, `apiKey` and `kind` in a server (an unknown key is
  `unknown-key`, checked first; then a `kind` that is not one of `SERVER_KINDS` (`"claude-code"`,
  `"copilot"`) or stands beside `baseUrl` or `apiKey` is `bad-kind`, and a server without `kind`
  follows the address rule); a name matching
  `^[a-z0-9][a-z0-9-]{0,39}$`; at most 32 servers; `baseUrl` by `checkBaseUrl`'s rule (https, or
  http on a loopback address; no credentials, query, fragment, `//` or backslash) plus printable
  ASCII of at most 2048 bytes; `apiKey` a key source by shape (exactly one of an absolute or `~/`
  `file`, a `command` whose first word is absolute, an `env` name of letters, digits and `_`).
  Anything else refuses the whole file with a reason code. `test/fixtures/servers-json/cases.json`
  holds the shared verdicts, run by `test/servers-json-parity.test.ts` and
  `packages/mesh/test/servers-config.test.ts`. Reasons are fixed words, never a value. Any build
  without the `copilot` kind, the current release included, refuses the whole file (`bad-kind`)
  when it holds a Copilot server, and then no agent can use any server; the agents the app's own
  runtime starts count.
- **The agent** (`packages/mesh/src/agent.ts`, `backendOf`): a profile with `server` and an inline
  `baseUrl` or `apiKey`, or with neither, is a configuration error naming the profile and the
  rule. A named server is resolved when the agent starts (missing file, refused file or unknown
  name: a configuration error naming the server, never a value), and its entry replaces the inline
  values. The 60-second gate re-reads that entry for such an agent only and stops it with the stop
  reason `server` when the address or key source differs from the start's, or the entry, the file
  or its rule is gone. An inline profile never calls the lookup, so its agent never opens
  `servers.json` (`packages/mesh/test/model-servers-agent.test.ts` proves it with a refused file).
  A Claude Code or Copilot entry's gate key is its kind (`["claude-code"]`, `["copilot"]`), so a
  change of kind stops the agent too.
- **Kinds and model rules, one place per package.** Each `mesh-config.ts` exports `SERVER_KINDS`,
  `kindOf(entry)` (the kind's value, or `address`), `CLAUDE_MODELS`, `MODEL_NAME` and
  `modelFits(kind, model)`: `haiku`, `sonnet` or `opus` for Claude Code, a plain name of 1 to 64
  letters, digits, `.`, `_`, `:`, `/` or `-` for Copilot and an address, and for Copilot (whose
  model reaches `--model`) never one that starts with `-`. `enable --server <copilot>` with no
  `--model` keeps the profile's model only when its server is already a Copilot server. Every branch compares the
  kind's value, never whether a `kind` key is present, so a Copilot entry never runs the claude
  program. The agent (`backendOf`), meshctl's `enable`, the made-card rule (both copies) and the
  post functions apply it; a Copilot model is required (there is no default).
- **Claude Code on this Mac** (`packages/mesh/src/claude-post.ts`). A profile naming such a server
  must hold `model` `haiku`, `sonnet` or `opus` (else a configuration error at start); `sampling`
  is ignored. At start the agent finds the program with `findClaude` (one copy in each package,
  `src/mesh-config.ts` and `packages/mesh/src/mesh-config.ts`, held by
  `test/fixtures/claude-finder/cases.json`: the first `claude` among the absolute `PATH` folders,
  `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.claude/local` and `~/.npm-global/bin`
  that the user may execute, by its real path, owned by the user or root and not writable by group
  or others; the first found decides) and makes `mesh/claude-cwd` (0700). `claudePost` is then the
  run functions' `post`, with the placeholder base URL `http://127.0.0.1:9/claude-code` and no key,
  so `runUnslop` and `runCodeSlop` are unchanged. It reads the model and the first system and user
  messages of the request body, spawns `claude -p --safe-mode --tools "" --system-prompt-file <file>
  --model <m> --no-session-persistence --output-format json` asynchronously without a shell (the system
  message in `<file>`, a new 0600 `system-<hex>.txt` in the call's folder, deleted when the call ends
  whatever the outcome, so it is never on a command line), the user text on stdin, in `mesh/claude-cwd`, with only `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`,
  `TMPDIR`, `LANG` and `LC_ALL`; one call has at most the task's time left, capped at 120 s
  (`SIGKILL` at once: transport `deadline`), the abort signal kills it the same way (`aborted`), stdout over 1 MiB is `too-large`, stderr is dropped. `is_error: false` with a
  string `result` becomes a 200 OpenAI-shaped body: `usage.prompt_tokens` is input plus both cache
  counts, `completion_tokens` the output tokens, and `timings` are shaped so that the start-up
  counts as prompt time (no model load is booked) and the rate never reads below 44 tokens a
  second. `is_error: true` becomes a bare status (`api_error_status` when 400 to 599, else 400),
  its sentence dropped: 5xx is busy, 429 and any other 4xx fail. Anything else is `unreachable`.
  `server check` of such a server sends nothing over the network: it runs `<program> auth status
  --json` (the same environment, 10 s, 64 KiB) and reads only `loggedIn` (`no-program`,
  `signed-out`, `timeout`).
- **Copilot on this Mac** (`packages/mesh/src/copilot-post.ts`). A profile naming such a server must
  hold a plain `model` (else a configuration error at start); `sampling` is ignored. At start the
  agent finds the program with `findCopilot` (`findClaude`'s rule, for `copilot`, in the `PATH` folders,
  `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin` and `~/.npm-global/bin`, not `~/.claude/local`) and
  makes `mesh/copilot-call` (0700, refused unless this user's with no group or other bits).
  `copilotPost` is the run functions' `post`, with the placeholder base URL
  `http://127.0.0.1:9/copilot`. For each call it reads the model (refused as `invalid` unless it
  fits the rule) and the first system and user messages (a system
  message over 30,000 characters, Copilot's limit for an agent's text, is `invalid`), makes
  `copilot-call/<16 hex>/` (0700) with `home/agents/inbox.agent.md` (0600, `O_EXCL|O_NOFOLLOW`:
  front matter `description: Agent Inbox model call` and `tools: []`, then the system message),
  `cwd/` and `logs/`, and spawns, without a shell, in `cwd/`, `copilot -s --model <m> --agent inbox
  --excluded-tools <COPILOT_EXCLUDED_TOOLS…> --disable-builtin-mcps --no-custom-instructions
  --no-ask-user --no-auto-update --disable-client-telemetry --no-color --sync-session=off
  --dynamic-retrieval skills=off --log-dir <call>/logs --usage-output-file <call>/usage.json`, with claudePost's environment allow-list plus
  `COPILOT_HOME=<call>/home` (so no token variable and none of the person's settings in
  `~/.copilot`; Copilot's program cache in `~/Library/Caches/copilot`, with the unpacked program,
  settings an organisation manages and feature switches, is not covered by it: it is shared with
  the person's own Copilot and each call reads and writes it) and
  `COPILOT_DISABLE_LOGIN_SHELL_ENV=1` (so it never runs `bash -l` to read the login profile; the
  check's `copilot --version` gets it too), and
  the user text on stdin. It runs in its own process group and the limit (the same 120 s cap) or
  the abort signal kills the group with `SIGKILL`, because the npm-installed `copilot` is a loader
  that starts the native program as a child. The answer is stdout less one trailing newline and
  nothing else (a fence is the callers' to handle, as for any server); empty text
  is `unreachable`, a non-zero exit before any output `invalid` (a refused model, a missing sign-in
  or a spent plan: the program's stderr is never read), after output `unreachable`. Token counts
  come from `usage.json` (`tokenDetails`: input plus both cache counts, and output) and the timings
  from its `totalApiDurationMs`, shaped as claudePost shapes them. The call folder is removed in
  every outcome, again once a killed child has closed. Each `copilotPost`, when it is made (an agent
  or made agent starting) and before each call, sweeps its call root (`sweepCalls`): a folder named
  with exactly 16 hex characters, last changed over the call's time limit plus one minute ago, is a
  dead caller's and is removed, without following a link or touching another name; and `made-agent
  --try`, the one path that calls it outside an agent's stop path, ends its call on `SIGINT`,
  `SIGTERM` and `SIGHUP`, then exits by that signal. A program whose file starts with `#!/usr/bin/env
  node` (the npm install) is started as `process.execPath <program> …` (`launchOf`, also for the
  check), so no `node` the child's `PATH` finds runs first. `server check` runs `<program> --version`
  (the same environment, 10 s, 64 KiB) and keeps only a plain version number (`no-program`,
  `timeout`): Copilot cannot report its sign-in without a model call, so the check says the first
  call proves it, and lists no models.
- **meshctl** stays the only writer. `server add|set|remove` write through `writeAtomic` with a
  timestamped backup (`remove` of the last server deletes the file, keeping one); `add --from
  <agent>` takes a filled-in inline profile's settings (by `inlineSettings`, the servers.json
  rule), and `--move` rewrites that profile with `server` in `baseUrl`'s place, `apiKey` removed and
  every other key kept in order (`rewriteProfile`), keeping a backup. `remove` is refused while a
  readable profile names the server. `enable --unslop|--unslop-code --server|--model` writes a new
  profile naming the server, or changes an existing one by `rewriteProfile` (the one case in which
  enable changes a profile); without either option enable behaves as before, except that
  `enable --unslop-code` names unslop's server when unslop's profile names one. `server add <name>
  --claude-code` writes `{ "kind": "claude-code" }`; `server set` refuses such a server; `enable
  --server` naming one takes `haiku`, `sonnet` or `opus` only (`sonnet` when none is given, unless
  the profile already holds one of the three). `server add <name> --copilot` writes `{ "kind":
  "copilot" }`, its dry run saying in the same line that each call sends the agent's instructions
  and text to GitHub Copilot on the person's Copilot plan; `server set` refuses it; `enable
  --server` naming one needs `--model` unless the profile already holds a plain name and its server
  is already a Copilot server, and `enable
  --unslop-code` that would copy unslop's Copilot server into a new profile needs it too. `server
  list --json` rows and `server check --json` carry `kind` (`http`, `claude-code` or `copilot`); a
  Claude Code or Copilot row keeps `baseUrl: ""` and `key: "none"`, the shape the bridge requires.
  The bridge (`electron/mesh-process.cjs`) knows `http`, `claude-code` and `copilot`, with the
  operation `add-copilot-server` (`server add <name> --copilot --json`) beside `add-claude-server`,
  and keeps a Copilot check's `version`; the app's screens add, check and remove a Copilot server
  and set an agent up on it with a typed model name. An older app's bridge knows only `http` and
  `claude-code` and refuses a list with any other kind, so it shows no servers once a `copilot`
  entry exists.
- **`server check`** (`src/mesh-server-check.ts`; Node core and the config rule; never reached by
  the viewer or the frontend) of a server at an address reads the key from its source, then sends one
  `GET <baseUrl>/v1/models` through `node:http(s)` (no redirect, no proxy, 10 s for the whole
  check, 256 KiB). A 401 or 403 is `unauthorized`; a redirect, another status, junk or too much is
  `not-a-model-server`; a key source that gives nothing is `key`, and nothing is sent. Only ids
  matching `^[A-Za-z0-9._:/-]{1,64}$` are kept, deduplicated, sorted, at most 50, and printed
  JSON-quoted under a fixed untrusted header.
- **`--json` plans** (`planCapture`, used by `runMeshctl` and `runAdd`): `enable`, `disable`,
  `add`, `remove` and `server add|set|remove` collect each step's first line (`runSteps` with a
  `Plan`), a refusal or failed step as `refused`, and any other line as a note, then print
  `{ applied, steps, refused?, notes? }`; `add` adds `card` (below). A usage error stays text on
  stderr.
- **Never printed:** a key, a key file's path, a key command, a key variable's name, a token, the
  claude or copilot program's path, text sent to or returned by it, its error output, anything from
  `claude auth status` but whether it is signed in, or anything from `copilot --version` but a plain
  version number.
  Only the key's kind is shown. An address is printed by `server list`, `server check`, `status`
  and the `server add|set` that was given it; `enable --server` names keys, not values.

## Made agents (agents a chat makes, step 1)

A made agent is its instructions run on a model server: no program is generated. A chat writes a
card file (`name`, `description`, `instructions`, `server`, `model`); `meshctl new` makes the agent
from it. User page: [`docs/made-agents.md`](../made-agents.md).

- **To the rest of the mesh it is an added agent.** Its `mesh.json` entry is the one `add` writes
  for its loopback card address, so call's pin and identity proof, run records (kind `added`), the
  viewer's added card and `remove` work unchanged, and no closed list of built-in names changes.
  Two private files make it startable: the description `<mesh dir>/mesh/agents/<id>.json`
  (`{ schema: 1, name, description, instructions, server, model }`) and the start profile
  `<mesh dir>/mesh/wrappers/<id>.json` (`{ made: true, port, start }`), both 0600 in 0700 folders,
  written atomically by meshctl only.
- **The card file rule is held twice**: `src/mesh-made.ts` (meshctl) and
  `packages/mesh/src/made-card.ts` (the runner), with the shared cases in
  `test/fixtures/made-agents/cases.json` run against both. A refusal names the key and the rule,
  never a value; an unknown key is named only when it is a plain lower-case word.
- **One runner**, `packages/mesh/src/made-agent.ts` (`dist/made-agent.js --id <id>`), on the agent
  kit: its card from the description (`made on this Mac`, profile id
  `agent-inbox.invalid/made/<id>`, one skill `run` with model egress to an operator-chosen host,
  residency `caller-host`, unsigned unless `keys/<id>.jwk` exists), one model call per task through
  backend.ts's `post` and `classify` (or `claudePost` or `copilotPost`; one task at a time on a Claude
  Code or Copilot server),
  the system message a fixed line then the instructions, the secret screen first, a body limit of
  six times 64 KiB plus the request (`bodyMax`), and the built-ins' gate copied (entry naming its
  port, token, server entry, 30 idle minutes via the kit's `idleMs()`). It takes its port from the
  start profile, so it serves before its entry exists, and stops at the first tick when the entry
  never appears. `--card` prints the card with no network; `--try` makes one call and writes
  nothing under the mesh folder (a Claude Code or Copilot call runs in a temporary folder it removes).
- **`new`** (`runNew`, async like `add`): refusals first, the lowest free port from 4430 to 4499
  that no entry names and nothing listens on, the runner's `--card` for add's summary and the pin,
  then five steps. Steps 1 to 3 write; step 4 starts the runner with unslop's `startAgent` (now
  taking any id and its own fix words, and returning `stop()`) and waits up to 10 s for the
  identity proof; step 5 awaits `addAgent` in-process with `--expect-pin`. A failed step undoes
  the ones before it (the runner stopped, the files and add's card copy removed).
- **`call`** stays spawn-free: meshctl's entry puts `made` in `CallIo`, which starts the runner
  from a `made: true` profile naming the entry's port when nothing answers (10 s wait, the
  built-ins' wording). Any other added agent is never started.
- **`remove`** also deletes the start profile, the description and the logs
  (`<id>-agent.log`, `<id>-<date>.log`), also with no entry (a `new` that was killed);
  **`status`** says "made here, on the server <s> with the model <m>"; **`serverUsers`** counts a
  made agent while its entry exists, so `server remove` is blocked by it.
- **Root tests** use `test/fixtures/made-agents/fake-runner.mjs` through `--checkout` (the root
  suite has no packages/mesh build); `packages/mesh/test/made-agent.test.ts` runs the real runner,
  and with root meshctl end to end.

