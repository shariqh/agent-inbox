# Token use per chat, and each tool's usage figures in one place (#693)

Status: approved on 2026-12-14 with a cost watch (see [Cost](#cost)). Not built yet.

## Open questions for the owner

Each has a recommendation. The rest of the page assumes the recommendations.

1. **May the chat index read a whole Claude Code transcript?** Today it reads only the first and last 64 KiB of each one (`docs/architecture/chats.md`). Per-chat totals need every assistant record.
   *Recommendation: yes.* It copies the `usage` numbers, the model name and the message id from each assistant record, keeps the numbers and drops the record, the same rule the index uses today. It keeps no message text.
2. **May it open Copilot's `events.jsonl`?** Today the index only checks that the file exists and never opens it. Copilot writes its token totals there, and nowhere the index already reads.
   *Recommendation: yes, in the second release,* and only for the `session.shutdown` and `session.usage_checkpoint` events.
3. **Claude Code plan limits (5-hour and weekly use, reset times).** No new sign-in is needed only through the JSON that Claude Code gives a status line command, and getting it means changing `statusLine` in the person's `~/.claude/settings.json`.
   *Recommendation: leave plan limits out of the first release* and show the line "Plan limits: see /usage in Claude Code". A status-line helper you turn on yourself can come as its own issue later.
4. **Copilot plan figures (premium requests or AI credits used, left, reset date).** You can get them two ways. The Copilot SDK can ask with the Copilot sign-in already on this Mac, which adds a dependency and starts the `copilot` program. Or GitHub's billing API can, which needs a GitHub token with billing access, so a new sign-in.
   *Recommendation: the SDK way, off by default, behind a switch you turn on,* in a third release. Skip it if you don't want plan figures.
5. **One number per chat, or two?** Cache reads swamp everything else: Claude Code's own example shows 1.2k input against 940k cache read ([1]).
   *Recommendation: two numbers, "in" and "out".* "In" is input plus cache writes plus cache reads, and "out" is output. That matches the status line's `total_input_tokens` ([2]) and the `tokensIn`/`tokensOut` the meshctl run records already show. The split appears in the chat's details.
6. **Subagents.** *Recommendation: count them in the chat's total,* and show "of which subagents" in the details.
7. **Dollars.** *Recommendation: none.* Prices change, plan users don't pay per token, and Claude Code itself calls its figure an estimate ([1], [3]).
8. **Where the usage view lives.** *Recommendation: a short panel at the top of Find's Chats list,* since the chats are there. It needs no new tab.
9. **Proof on real transcripts.** Workers may not open your `~/.claude` files. *Recommendation: the builder ships a read-only check command that prints counts only, never text, and you run it once.* After that, open one new chat, use a subagent, and compare our numbers with `/usage` in that chat.

## Intent

You want to see how many tokens each chat used, and what each coding tool says about your plan, side by side, without signing in to anything new. Polling is fine.

## Goals, non-goals, anti-goals

Goals:
- A per-chat token total ("in" and "out") on each Claude Code chat in the Chats list, then on each Copilot CLI chat.
- One usage panel with each tool's own figures. Every line names its source and says when it was last read.
- Model servers' runs (meshctl) in the same panel.

Non-goals:
- Live counters. A read on open, plus Refresh, is enough.
- Totals for chats that Claude Code has already deleted (it deletes them after `cleanupPeriodDays`, 30 days by default ([4])).
- Usage from other Macs, claude.ai or github.com. Claude Code's own `/usage` breakdown leaves those out too ([1]).
- Dollar figures, budgets, alerts.

Anti-goals:
- Undocumented web endpoints, or reading any tool's stored credentials.
- Any new sign-in that you didn't choose.
- Keeping message text, or keeping usage on disk longer than the tool keeps the chat.
- Anything in the stdio MCP process. All of it is viewer-only, like the chat index.

## Sources

Every web source was read on 2026-12-14. The numbers in brackets point to the list at the end.

### Claude Code transcripts (per chat, release 1)

- **Gives:** per API response, `message.usage` with `input_tokens`, `output_tokens`, `cache_creation_input_tokens` and `cache_read_input_tokens`, plus `message.id` and `message.model` ([3], [5]).
- **Where:** `~/.claude/projects/<project>/<session>.jsonl`. A subagent's records are in their own file, `<project>/<session>/subagents/agent-<id>.jsonl`, in the same format. Compacting the main conversation leaves the subagent files alone ([4], [6]).
- **How read:** the index's existing safe open (`O_NOFOLLOW`, regular file, owned by this user), then a scan by line that parses only lines starting with `{"` that hold `"type":"assistant"`.
- **Limits:**
  - Anthropic says the entry format "is internal to Claude Code and changes between versions" ([5]). The parser must fail closed: a record without the expected numbers counts as nothing, and the chat shows "not counted" rather than a wrong total.
  - **Parallel tool use:** several assistant records share one `message.id` with the same `usage`, so count each message id once ([3]).
  - **Output tokens may be a placeholder:** in the SDK stream, each assistant message's `output_tokens` is the count from the start of the response, and the real count comes later in the result message ([3]). Whether transcript records carry the same placeholder is **not confirmed** (see below). The rule is to keep, for each message id, the record with the largest `output_tokens`.
  - **Compaction:** the main file has a `compact_boundary` system record ([6]). Whether the summarising request's own usage appears as an assistant record is **not confirmed**.
  - **Branches:** `/branch` and `--fork-session` copy the conversation into a new file ([5]). A branch's total therefore includes the copied history, which is right for that chat. Any sum across chats counts each message id once.
  - **Size:** transcripts are large, and the index caps uncached reads at 64 MiB per pass today. Totals need their own budget, an incremental read (see Approach A), and a "counting…" state.

### Claude Code plan limits (release 3 at the earliest, by choice)

- **`/usage`** (also `/cost`, `/stats`) shows session cost, plan usage bars and activity stats, but only interactively ([1], [7]).
- **Status line JSON:** `rate_limits.five_hour` and `rate_limits.seven_day`, each with `used_percentage` and `resets_at`. These are for Pro, Max and Ultra subscribers only, and appear only after the first API response of a running session ([2]). Reading them means configuring a status line command, a change to `settings.json`, and the person may already have one.
- **`~/.claude/stats-cache.json`** holds "aggregated token and cost counts shown by /usage" ([4]). Its format is not documented, so it is not used.
- **OpenTelemetry** gives `claude_code.token.usage` and per-request `api_request` events, through OTLP, Prometheus or the console ([8]). It needs environment variables on every launch, and I found no plan-limit metric. Not used.
- **Hooks** get no usage or rate-limit fields in their common input ([9]). Not used.

### Copilot CLI session log (per chat, release 2)

- **Gives:**
  - `session.shutdown` carries `totalPremiumRequests`, `totalApiDurationMs` and `modelMetrics`, with input and output tokens and `totalNanoAiu` per model.
  - `session.usage_checkpoint` carries `totalNanoAiu` and `totalPremiumRequests`, durable, "used to reconstruct accounting when a session is resumed".
  - `session.compaction_complete` carries `compactionTokensUsed`.
  - All three are persisted events ([10], [11]).
- **Per turn:** `assistant.usage` has per-call tokens and the multiplier, but it is ephemeral: "not persisted to the session log" ([10]). So the log holds **no per-turn tokens**, only these totals.
- **Where:** `~/.copilot/session-state/<id>/events.jsonl`, the session's event log ([12]).
- **Limits:**
  - A chat still running, or one that crashed, has no `session.shutdown`, so it shows only the checkpoint's premium requests and AI credits, or "counted when the chat ends".
  - Totals run on across resumes. One third-party parser reports that totals are cumulative per resume leg and that some builds reset them at compaction ([13], not primary).
  - The SDK docs describe the event log; the CLI docs only say `events.jsonl` is "an event log". That the CLI writes these events there is **not confirmed** on a real file.
- **`/usage` in Copilot CLI** shows "session usage metrics and statistics, including per-model token totals", with AI credits per model for token-billed accounts ([12]). It is interactive only.
- **OpenTelemetry file export** (`COPILOT_OTEL_FILE_EXPORTER_PATH`) writes per-turn tokens and `github.copilot.nano_aiu` as JSON lines, with no prompt text by default ([14]). It is a fallback only, because it needs an environment variable on every launch.

### Copilot plan figures (release 3, by choice)

- **Copilot SDK `account.getQuota`:** `quotaSnapshots`, keyed by type (commonly `premium_interactions`), each with `entitlementRequests`, `usedRequests`, `remainingPercentage` and `resetDate`. It uses the connection's sign-in ([11]), which on this Mac is the stored Copilot login. Whether a quota call itself costs anything is **not confirmed**.
- **GitHub REST billing API:** `GET /users/{username}/settings/billing/ai_credit/usage` and `.../premium_request/usage`. These give monthly totals with token counts, but only for a plan the user bought themselves ([15]). The page I read does not say which token types work. A search snippet named the fine-grained "Plan" read permission. Either way it means a token, so a new sign-in.
- Under the legacy request-based billing, premium request counters reset on the 1st of each month at 00:00 UTC ([16]). Accounts on token-based billing count AI credits instead ([12]), so the panel shows whichever the tool reports. The SDK docs warn against showing nano-AIU as currency until checked against current billing ([11]).

### Model servers (release 1, already recorded)

From this repo (`src/mesh-runs.ts`, `src/mesh-agents.ts`, `packages/mesh/src/made-agent.ts`):

- **unslop and unslop-code** run records (`<mesh dir>/mesh/runs/<agent>-<date>.jsonl`, kept 30 days) carry `calls`, `tokensIn`, `tokensOut`, `server` and `model`. The Agent cards Runs tab already shows them.
- **Made agents** write `tokensIn` and `tokensOut` per task to their own task log `mesh/logs/<id>-<date>.log`. The client-side run record of an added agent has only `server` and `model`.
- **Budget files** (`unslop-budget.json`, `unslop-code-budget.json`) give today's `tasks` and `modelMs`.
- **No double count with chats:** the Claude Code model server runs `claude -p … --no-session-persistence`, and the Copilot model server runs with a throwaway `COPILOT_HOME`. So those calls leave no transcript or session folder in the person's chats.

### Other tools

opencode keeps its sessions in SQLite (`src/opencode-sessions.ts` reads two columns of it). It is worth a later issue, and is not in this design.

## What was confirmed, and how

- **From Anthropic's and GitHub's docs** (list below): the fields, file places, dedupe rule and event persistence above.
- **From this repo:**
  - `packages/mesh/src/claude-post.ts` reads the same four `usage` fields from `claude -p --output-format json`, a documented interface.
  - `packages/mesh/src/copilot-post.ts` reads `tokenDetails` from Copilot's `--usage-output-file`.
  - `src/chat-parse.ts` today copies only metadata.
  - No test fixture holds a real `usage` record.
- **On a synthetic fixture,** written out here as the counting rule's worked example:

  | File | Record | Counted |
  |---|---|---|
  | `<s>.jsonl` | assistant `msg_A`, usage in 10 / cache write 2,000 / cache read 0 / out 5, text block | yes |
  | `<s>.jsonl` | assistant `msg_A`, same usage, tool_use block (parallel call) | no, same id |
  | `<s>.jsonl` | assistant `msg_B`, in 3 / write 100 / read 2,010 / out 40 | yes |
  | `<s>/subagents/agent-x.jsonl` | assistant `msg_C`, in 50 / write 900 / read 0 / out 120 | yes, as subagent |
  | `<b>.jsonl` (a `/branch` of `<s>`) | copies of `msg_A`, `msg_B` | in `<b>`'s own total; once in any sum across chats |

  Chat `<s>`: in = 10 + 2,000 + 3 + 100 + 2,010 + 50 + 900 = 5,073, out = 165 (of which subagents: in 950, out 120).
- **Not confirmed. Needs a real transcript (question 9):**
  1. Whether transcript `output_tokens` is the final count or a placeholder.
  2. Whether a compaction's own request shows as an assistant record.
  3. Copilot's `session.shutdown` in a real `events.jsonl`.

  Until 1 is confirmed, "out" ships labelled "may be low" or does not ship.

## Ways to build it

| | A. Count on read in the viewer (recommended) | B. A poller writes totals into the Inbox database | C. Run an open-source counter (ccusage) |
|---|---|---|---|
| How | The chat index gains a usage pass. For each transcript it keeps `{dev, ino, size, offset, partial sums, seen ids}` in memory and reads only the bytes appended since the last pass | A viewer timer scans and writes per-chat rows into `inbox.db` | The viewer spawns `ccusage session --json` |
| Cost | No schema or new process. A cold pass over 30 days of transcripts can be large, so it needs its own byte budget and a "counting…" state | A migration, snapshot domains, a timer, and totals kept after Claude deletes the chat | A spawn and a dependency. The index's rule is that it never spawns, and ids and rules are not ours |
| Privacy | Nothing new on disk | Usage outlives the chat | A third-party parser reads every transcript |

**Recommendation: A.** It is the smallest change, fits the index's existing cache keyed by file, and keeps nothing on disk. ccusage (MIT, widely used ([17])) is a reference for edge cases, not a dependency. B can come later if you want history past retention.

Shape of A:
- **Claude:**
  - `parseClaudeUsage(lines)` in `src/chat-parse.ts`. It is pure: strings in, `{ in, cacheWrite, cacheRead, out, byModel, ids }` out.
  - The index adds `usage: { in, out, subagentsIn, subagentsOut, countedAt, partial }` to each Claude entry.
  - Reads are newest first, under a separate budget. A file that shrank or changed inode is recounted from zero.
- **Copilot (release 2):** `parseCopilotUsage(lines)` keeps the last `session.shutdown` and the last `session.usage_checkpoint` of each resume, and reads nothing else of `events.jsonl`.
- **Panel:**
  - `GET /api/usage` sums the entries by tool over today and the last 7 days. Each message id counts once across chats.
  - It adds the meshctl run records and the made-agent task logs, read the way `readRuns` reads.
  - Each block carries `{ source, readAt }`.

## Cost

The owner approved this design on one condition: "we should watch how heavy/expensive this is in case it's too much". This section makes that watch measurable.

**The test corpus.** It is synthetic and sized like a heavy user's 30 days:
- 3,000 main transcripts plus 6,000 subagent files, 6 GB in all;
- the largest single transcript is 400 MB, and the median is 300 KB;
- about 2 million assistant records, with parallel-call duplicates and `/branch` copies mixed in.

Why that size: the index already caps a pass at 10,000 Claude transcripts. Claude Code keeps 30 days by default. A day of heavy agent work with subagents can produce a hundred files and a few hundred MB. The builder generates the corpus with a script under `test/`, never from real files.

**What a pass may cost.** These are targets on an Apple silicon Mac, measured on that corpus, with the viewer process's own figures:

| | First full count (all 6 GB) | Each later pass (nothing new) | Each later pass (one live chat grew 5 MB) |
|---|---|---|---|
| Wall time until done | ≤ 90 s | ≤ 300 ms | ≤ 500 ms |
| Bytes read | the corpus once, about 6 GB | 0, `lstat` only | the 5 MB appended |
| Longest event-loop stall | ≤ 50 ms | ≤ 50 ms | ≤ 50 ms |
| Peak memory above the viewer's baseline | ≤ 200 MB | no growth | no growth |
| CPU | at most one core, only while counting | under 2% of one core averaged over a minute while the Chats list is open | the same |

**How it stays light.**
- **Offsets per file.** After the first count, each file is read only from its saved offset, keyed by `{dev, ino, size}`. A file that shrank or changed inode is recounted from zero.
- **Small slices.** Counting reads 1 MiB at a time and yields to the event loop between slices (`setImmediate`), so a viewer request never waits behind it for more than one slice. Nothing reads a whole file into memory.
- **A cap per pass.** A pass stops after 512 MiB or 5 seconds, whichever comes first. The rest waits for the next pass, and those chats show "counting…" until then.
- **Small memory.** Message ids are kept as 8-byte hashes, not strings, and partial sums are a few numbers per file.
- **No work while the Chats list is closed.** Counting runs only for `GET /api/usage` and for `GET /api/chats?usage=1`, which only the Chats list sends. Plain `GET /api/chats` also serves Resume and the launch controller (`electron/chat-resume.cjs`, `electron/launch-controller.cjs`), so it never counts. The build PR proves this with a test: no `?usage=1` request, no transcript byte read.

**What the person can see.** The read-only check from question 9 also prints, for the real Mac, the number of files, the bytes read, the wall time, the longest stall and the peak memory of one full count. The owner sees the real cost before the build ships.

**A way out.** A setting, "Count tokens in chats", is on by default and turns counting off. While it is off, nothing is read, and the panel shows "Token counting is off · Settings".

**The rule for the build PR.**
- Its body reports every figure in the table, measured on the synthetic corpus.
- If the first full count goes over its target, the build stops and reports the numbers instead of shipping.
- If a later pass goes over its target, the same applies.

## What you would see (proposals, text only)

A chat in the Chats list, as a new fact beside Branch and Active:

```
Tokens   1.2M in · 48k out
```

Its details:

```
Tokens        1.2M in · 48k out
  input       3.1k
  cache write 210k
  cache read  990k
  of which subagents   310k in · 12k out
Source        Claude Code transcript, read 2 min ago
```

The panel at the top of Find's Chats list:

```
Usage on this Mac                         read 1 min ago   Refresh
Claude Code   today 14M in · 160k out   7 days 182M in · 1.4M out   41 chats
              Plan limits: see /usage in Claude Code
Copilot CLI   7 days 3.1M in · 90k out · 212 premium requests   from 18 chats that ended
              Plan: not read · Turn on…
Model servers 7 days  unslop 38 runs · 410k tokens   unslop-code 6 runs · 95k tokens
```

A Copilot chat still running shows `Tokens  counted when the chat ends`.

## Privacy

- Only numbers, model names and message ids are copied from each record. Message ids are held in memory for dedupe and never returned. The privacy tests plant a `SECRET` marker in the text of an assistant record that has a `usage`, and check that it never comes back.
- Nothing new is written to disk in releases 1 and 2. Totals vanish when the tool deletes the chat.
- No network in releases 1 and 2. Release 3 talks to Copilot through the existing sign-in, and only after you turn it on.
- The routes are viewer-only and stay out of the MCP import graph. `/api/usage` is a device route like `/api/chats` and not a guest route. `test/remote-routes.test.ts` forces that decision.
- `docs/architecture/chats.md` changes its "What is never read" list in the same PR.

## Left to the builder

- Get the three facts that are not confirmed, through question 9's check command, before "out" ships.
- Set the byte budget and the incremental-read rules: truncated last line, a line over the window, a file replaced at the same size, a dead `subagents/` folder.
- Tests:
  - the pure parser on fixtures: parallel ids, subagents, branch copies, a missing field, a placeholder output count;
  - the index cache across appends;
  - the privacy canary;
  - the route's Host and Origin rules.
- Words on screen: every new string goes in the PR body, and the owner sees real pictures before it merges.
- Copilot (release 2): handle resume legs and compaction resets per [13], proven on a real `events.jsonl`.

## Releases

1. Claude Code per-chat totals in the Chats list, and the panel with the Claude Code and model server lines. This is the issue's "per-chat totals for Claude Code chats first, proven on real transcripts".
2. Copilot CLI per-chat totals from `events.jsonl`.
3. Plan figures, only those you chose in questions 3 and 4.

## Sources (all read 2026-12-14)

1. Claude Code, "Manage costs effectively": https://code.claude.com/docs/en/costs
2. Claude Code, "Customize your status line" (available data, `rate_limits`, context window fields): https://code.claude.com/docs/en/statusline
3. Claude Agent SDK, "Track cost and usage" (dedupe by message id, output placeholder, estimates): https://code.claude.com/docs/en/agent-sdk/cost-tracking
4. Claude Code, "Explore the .claude directory" (application data, subagent transcripts, `stats-cache.json`, retention): https://code.claude.com/docs/en/claude-directory
5. Claude Code, "Manage sessions" (where transcripts are stored, the format is internal, branching): https://code.claude.com/docs/en/sessions
6. Claude Code, "Subagents" (subagent transcript files, `compact_boundary`): https://code.claude.com/docs/en/sub-agents
7. Claude Code, "Commands" (`/usage`, `/cost`, `/stats`): https://code.claude.com/docs/en/commands
8. Claude Code, "Monitoring" (OpenTelemetry metrics and events): https://code.claude.com/docs/en/monitoring-usage
9. Claude Code, "Hooks reference" (common input fields): https://code.claude.com/docs/en/hooks
10. GitHub, Copilot SDK "Streaming session events" (ephemeral and persisted events, `session.shutdown`, `session.usage_checkpoint`): https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/streaming-events
11. GitHub, Copilot SDK "Usage and billing metrics" (`assistant.usage`, `getMetrics`, `account.getQuota`): https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing
12. GitHub, Copilot CLI command reference (`/usage`, `/context`, `--max-ai-credits`) and configuration directory reference (`session-state/`, `events.jsonl`): https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference and https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
13. codeburn, Copilot provider notes (third party, not primary): https://raw.githubusercontent.com/getagentseal/codeburn/main/docs/providers/copilot.md
14. GitHub, Copilot OpenTelemetry reference: https://docs.github.com/en/copilot/reference/enterprise-administrators/opentelemetry-reference
15. GitHub REST, "Billing usage": https://docs.github.com/en/rest/billing/usage
16. GitHub, "Copilot requests" (legacy request-based billing, monthly reset): https://docs.github.com/en/copilot/reference/copilot-billing/request-based-billing-legacy/copilot-requests
17. ccusage (MIT): https://github.com/ryoppippi/ccusage
