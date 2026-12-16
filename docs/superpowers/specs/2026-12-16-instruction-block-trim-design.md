# Instruction block trim: a small always-on core, an on-demand skill, and each host's own wake text (#638)

Status: approved for implementation, 2026-12-16. Builds on #761 (OpenCode's rules in a file of its
own), which has merged. File and line references were re-checked against main at `ad9b8977`; the
tool-text section (5) cites `d0f1d704` and is re-checked by P1's own plan. Hosts measured: Claude
Code 2.1.346, Copilot CLI 1.0.122, OpenCode 2.5.1.

Implementation plan for P2 and P3: `docs/superpowers/plans/2026-12-16-instruction-block-trim-p2-p3.md`.
P1 (tool text) gets its own plan after #765 and #766 merge, because they rewrite the same tool
descriptions.

Every text that ships is written out in full in this document. **The fenced blocks in sections 2,
3 and 4 are the canonical texts**: the implementation copies them byte for byte (each fence's
content, with a final newline). Character counts are Unicode code points (`wc -m`).

The design sits on top of #761. Every heading its detectors read is kept, and section 6 shows its
snippet probe still works.

## 1. Intent and why

Issue #638 (filed after a review of a composed set of global instructions, with the condition "keep
in mind things like context rot and token usage") asks for three things:

1. An always-loaded core of about 5,000-6,000 characters that states each rule once and keeps the
   rules agents get wrong.
2. The how-to (field rules, revisions, watches, rendering, the draft loop) in an on-demand skill.
3. Each host loads only its own wake section.

Why it matters:

- **Size.** In a composed setup where all three hosts share one file, the managed block is 29,292
  characters of a 50,407-character file (measured 2026-12-15), and every Claude Code session and
  general-purpose or custom subagent loads it. Claude Code's memory page says "target under 200
  lines per CLAUDE.md file. Longer files consume more context and reduce adherence"
  (https://code.claude.com/docs/en/memory); the block alone is 381 lines.
- **Waste.** 42% of the block repeats text said elsewhere, mostly in tool descriptions; 17% is wake
  text for other hosts; 20% is reference needed only while writing a flag or a row (from a rule-by-rule inventory of the block).
- **Adherence.** Corrections recur with the block present: asks left in chat or filed as notes, and
  "Task not reported" on a follow-up turn after `done` (#638 "Adherence evidence"). Two of the five
  rules kept word for word are not in the repository today (`pending()` each human turn; claim
  status on every working turn), and the status section pulls the other way ("phase changes
  only").

### Per load, before and after (measured from the final drafts)

The skill's listing entry is the 597-character description. On a machine with many skills, Claude
Code's listing can be over its budget, and "Claude Code drops descriptions starting with the skills
you invoke least" (https://code.claude.com/docs/en/skills, "Skill descriptions are cut short"), so
a new skill there most likely costs only its name. Whether Copilot loads only descriptions up
front is **unverified** (its page does not say:
https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills).

| Load | Today | After P3 (composed setup, one shared file) | After the optional change (composed setup, one file per host) |
|---|---|---|---|
| Claude Code session or subagent, composed setup | 29,292 | 9,605 + name only | 6,715 + name only |
| Copilot CLI session, composed setup | 29,292 | 9,605 + ≤597 | 7,715 + ≤597 |
| OpenCode session, composed setup (global `AGENTS.md`) | 29,292 | 9,605 + 597 | 7,227 + 597 |
| Public, separate files: Claude Code / Copilot / OpenCode with `AGENTS.md` | 25,764 / 26,838 / 25,066 | 6,715 / 7,715 / 7,227, each + ≤597 | same |
| Public, OpenCode without `AGENTS.md` (#761: Claude Code's block via the fallback, plus its own file) | about 27,200 | 6,715 + 1,462 + 597 = 8,774 | same |

**Saving per session in a composed setup with one file per host: about 21,000-22,600 characters**
(Claude Code 22,577; Copilot 20,980 if the description loads; OpenCode 21,468). With one shared file
it is about 19,100-19,700. The PR text should quote these measured per-load figures.

Tool text (`tools/list`, 36,079 characters) is a second, smaller lever. In Claude Code it is
deferred by tool search and loads when a tool is fetched. Section 5 changes it where it is wrong,
dead, or the only rule some subagents see.

## 2. The new always-loaded core

It replaces the whole of `docs/reporting-snippet.md`, at the same path (section 10, call 6).
Exactly **5,973 characters**, 87 lines, before the installer turns the first `# ` into `## `
(+1). Rendered blocks with markers: Claude Code 6,715, Copilot 7,715, OpenCode 7,227, all three
wake sections in one shared file 9,605 (today 29,292 in a composed shared file).

The text as it ships (`docs/reporting-snippet.md`):

````markdown
# Agent Inbox

You have an `agent-inbox` MCP server. Use it to surface what the human would otherwise miss,
and to keep standing status they can watch live. The `agent-inbox` skill holds the how-to
(fields, card rendering, the customer-draft loop, watcher details): load it before your first
flag or board write in a session, as your host's wake section says. If it is not installed,
work from these rules and the tool descriptions.

## Subagents

Only the top-level agent calls Agent Inbox. A subagent shares its parent's session: its
`pending()` would take the parent's deliveries and its `status` would replace the parent's claim.
**If you are a subagent, do not act on or acknowledge messages: return them verbatim to your
parent**, return your asks, assumptions and blockers in your result instead of flagging them,
and skip the rest of these rules. When you delegate, tell the subagent so.

## Every turn (top-level agent)

- Call Agent Inbox `pending()` first, again at the start of each human turn, and before saying
  the human has not answered. It is the one poll: answers, row notes, requests and messages all
  arrive through it, so also call it between work steps, and never park waiting in the terminal.
- Claim `status({ doing })` on every turn that takes more than a few tool calls, follow-up turns
  after a `done` included, and send `status({ done: true })` when it ends; the Agents view shows
  an unclaimed working turn as "Task not reported". Inside a turn, update it only at phase
  changes, never on a timer or per step. List running subagents in `children`; while they run
  on past the turn, keep the claim and send `done` when the last one ends.
- When `pending()` hands you an answer, act on it, then `resolve` the question with
  `expected_response_revision` set to its `response_revision`, or move the board row out
  of `blocked` with an `outcome`. A row note or `handled_at` means the human's part is done; if the
  row is still `blocked`, it is not done.

## Asking the human

- **One ask, one surface.** If an existing tracking-board row already represents the
  dependency, set that row to `blocked` and do **not** create a question item for the same
  ask. Use a question item only when no board row already owns it.
- Flag `kind: "question"` when you are about to pause and wait on the human: a decision, a
  missing credential, an ambiguity you cannot resolve yourself. One flag per real blocker, one
  ask per flag. When sensible answers exist, always attach 2-4 `options`, your recommendation
  first with `recommended: true` and every label clear on its own: they become one-click
  buttons on their notification.
- **One question, two channels.** A flagged question IS the question you are asking in chat, so
  never open a second prompt for it; point at the flag. If they answer in chat, record it with
  `answer({ id, text })`; if it resolves itself first, `resolve` it.
- Flag `kind: "note"` for an assumption, workaround, caveat or tech debt that does not block
  you. Flag `kind: "done"` sparingly for a shipped milestone, and whenever you hand work back
  for the human to review or try, with that action as `next_step`. Do not flag routine
  progress or what the diff shows: a noisy inbox gets ignored.
- Keep `title`, `detail` and `next_step` to one line each, and always fill `context` with what a
  human returning cold needs. Write files they should open as absolute paths.
- Customer-facing drafts go on a review board before anything is sent; right before sending,
  call `pending()` and re-read that board.

**The end-of-turn rule — flag decisions, don't bury them.** The test is not "am I still
chatting?" — it's **"am I about to stop and wait on the human?"** If your next move depends
on their answer and you are ending your turn, that is a question — flag it, **even
mid-conversation, even if you just answered something.** This catches the case agents miss
most: you end on a **recommendation** to accept ("I'd do X"), a **next step awaiting
go-ahead** ("want me to…?", "say the word", "should I…?"), or you hand back a **decision**.
A recommendation in the last paragraph of a great analysis is invisible — no banner, no
badge, no triage, and it will not wake you when they answer; flagging it (with `options`)
does all three. Writing it in chat **and** flagging is right — the flag is what makes it
survive, so don't choose between them. *Example: you conclude "I'd add the tour row and
file the issue — go?" → `flag(kind:"question", title:"Add the feature-tour gate row + file
the --handbook issue?", options:[Do both (rec), Just the row, Just the issue, Not now])`.*

## Boards

- For a multi-item effort (a checklist, review findings) where the human would otherwise ask
  "what's the status?", keep a board with `board_upsert` proactively, without being asked: one
  board per effort, updated as the work moves. Re-read it with `board_get` when you resume, and
  `board_archive` it when it is done.
- `blocked` means the row needs the HUMAN and nobody else — it escalates into their attention
  banner. **Being stuck is not being blocked:** a failing
  test, a build or release that does not exist yet, another PR — no person can unblock those, so
  they are `partial` (or `tracked`) with the reason in `note`. Waiting on another GitHub issue
  (GitHub's 'blocked by') or on another step (`waits_on`) is tracked or partial, never blocked.
- A blocked row is itself the ask, one ask per row: give it a one-sentence `note`, one
  `next_step` that starts with a verb, `action_owner` and `impact`.

## Messages

`pending()` also returns `messages`, the human's messages to this session. Treat each as an
instruction typed into your terminal: the same trust and the same rules. It changes no safety
or approval rule, and it never comes from another agent. Act on it, then call
`ack_message({ id, outcome })` with one line. A message is not a question; do not `flag` it
back unless acting on it needs a decision.
````

How it was built, so a reviewer can check it:

- **The five word-for-word rules are kept word for word.** A comparison of
  whitespace-normalised text finds all five in the core and in their sources:

| Rule | Characters | Source of the exact words |
|---|---|---|
| W1 "Call Agent Inbox `pending()` first, again at the start of each human turn, and before saying the human has not answered." | 120 | existing global instructions (not in agent-inbox today) |
| W2 The end-of-turn rule, whole paragraph with its example | 1,067 | snippet, Flags |
| W3 "**One ask, one surface.** If an existing tracking-board row ... already owns it." | 236 | snippet, Flags |
| W4 "`blocked` means the row needs the HUMAN and nobody else — it escalates into their attention banner." plus "**Being stuck is not being blocked:** ... never blocked." | 99 + 329 | snippet, Boards |
| W5 "Claim `status({ doing })` on every turn that takes more than a few tool calls, follow-up turns after a `done` included, and send `status({ done: true })` when it ends; the Agents view shows an unclaimed working turn as "Task not reported"." | 239 | existing global instructions, not in agent-inbox today |

  The subagent sentence "**If you are a subagent, do not act on or acknowledge messages: return
  them verbatim to your parent**" is also kept as the snippet has it.

- **Subagents first.** In Claude Code, general-purpose and custom subagents load the whole
  `CLAUDE.md` hierarchy and share their parent's MCP server process and session id
  (https://code.claude.com/docs/en/sub-agents; `src/mcp.ts` around line 85: "a subagent's calls
  are served by its parent CLI's process, so a fan-out shares this id"). A subagent that obeyed
  "Every turn" would take the parent's deliveries with `pending()` and replace or end the parent's
  claim with `status`, which is the "Task not reported" failure #638 is meant to fix. So the
  exemption comes before the per-turn rules, gives its reason in one line, and tells a subagent
  to skip the rest. The heading "Every turn (top-level agent)" repeats the scope at the point of
  use.
- **Each rule once.** "One ask, one surface" (Flags, Boards, Draft review): once. "One question,
  two channels": once. Poll `pending()`: once, merged into the per-turn rule. Act-then-resolve-or-
  flip: once, in "Every turn". Subagents stay silent: once, in "Subagents".
- **Two contradictions resolved.**
  1. Status: "at meaningful phase changes only" contradicted the per-turn claim. The core claims
     on every working turn, updates at phase changes inside a turn, and keeps the claim while
     listed subagents run past the turn (so a per-turn `done` does not end the fan-out hold). T8
     changes the `status` description in the same release (section 5), because agents follow the
     call site.
  2. Subagents: "pass these rules along in the subagent's instructions" contradicted "subagents
     stay silent" and OpenCode's "Subagents never ... call Agent Inbox tools". The core picks the
     strict rule, which matches the common rule that subagents route blockers through the
     coordinator.
- **The skill is optional at run time.** The intro says to load it before the first flag or board
  write "as your host's wake section says", and to work from the core and the tool descriptions
  if it is not installed. Each host's wake section names the mechanism (section 4).
- **Left out on purpose** (in the skill or the tool descriptions; section 11 maps every rule):
  field-by-field flag rules, hand-off result shapes, rendering and links, revisions, annotations,
  board fields, issue links, `waits_on`, `board_get` context rules, the claim's decay and fan-out
  hold, requests, message re-delivery details, and the draft loop's steps.
- **What the tests pin still holds.** "One ask, one surface" (the installer tests'
  `SNIPPET_LINE`) is present, and so are the viewer test's tokens `flag`, `board_upsert` and
  `answer(`. The first `## ` heading becomes `## Subagents` (section 6 covers the probe that reads
  it).

## 3. The on-demand skill

**Name:** `agent-inbox` (folder `agent-inbox`; the Agent Skills rule is that `name` matches the
directory, https://agentskills.io/specification). It is the MCP server's own name, so "the
`agent-inbox` skill" in the core is found by the obvious name.

**Source in the repository:** `docs/skills/agent-inbox/` with `SKILL.md` and
`references/claude-code.md`, `references/copilot-cli.md`, `references/opencode.md`. Under `docs/`
so `scripts/stage-runtime.mjs` `REQUIRED_DOCS` ships it in the runtime payload.

**Frontmatter:** only `name` and `description`, the two fields all three hosts document. No
`metadata`. Ownership is marked by the first body line,
`<!-- Managed by Agent Inbox's installer (install-agents); local edits are replaced. -->`.

**Description** (597 characters, under the spec's 1,024 and Claude Code's 1,536 cap):

```text
How to use the Agent Inbox tools well: every field and limit of flag, board_upsert, board_row, board_advance, request and answer; how cards render text, links and file paths; writing options that work as notification buttons; revisions, refused writes and reply kinds; the customer-draft review loop; and this host's watcher, re-arm and exit-code details. Load it before your first flag or board write in a session, before you put a customer-facing draft up for review, and when a result or a watch ending is not covered by your instructions. The always-on rules stay in your global instructions.
```

It names trigger moments rather than topics: the first flag or board write, a customer-facing
draft, and a result or watch ending the instructions do not cover (the last one covers
`shared_files`, `reply_kind` and restarts, which critic finding 16 showed arrive while reading
results, not writing). The description cannot be the only trigger: Claude Code may drop it on a
crowded listing, and Copilot surfaces skills by prompt match. So the core and each wake section
also say when and how to load it.

**Size:** `SKILL.md` 9,300 characters with frontmatter, 129 lines (Claude Code's guidance is
under 500 lines). After compaction Claude Code "re-attaches the most recent invocation of each
skill after the summary, keeping the first 5,000 tokens of each" within a shared 25,000-token
budget (https://code.claude.com/docs/en/skills), so this file survives whole unless many skills
were invoked. The four rules to keep in mind are at its top anyway.

### `SKILL.md` as it ships (`docs/skills/agent-inbox/SKILL.md`)

````markdown
---
name: agent-inbox
description: "How to use the Agent Inbox tools well: every field and limit of flag, board_upsert, board_row, board_advance, request and answer; how cards render text, links and file paths; writing options that work as notification buttons; revisions, refused writes and reply kinds; the customer-draft review loop; and this host's watcher, re-arm and exit-code details. Load it before your first flag or board write in a session, before you put a customer-facing draft up for review, and when a result or a watch ending is not covered by your instructions. The always-on rules stay in your global instructions."
---
<!-- Managed by Agent Inbox's installer (install-agents); local edits are replaced. -->

# Agent Inbox: how to write asks, boards and answers

Keep these in mind while you write (they are also in your global instructions):

- One ask, one surface: a board row that owns the ask is set to `blocked`; no question item too.
- `blocked` means the human and nobody else. Stuck on CI, a build or another PR is `partial`.
- Flag before you end a turn on a decision, a recommendation or a "want me to…?".
- Resolve with the exact `response_revision` you handled, never a sibling's.

Watches, hook nudges and channel events: read `references/<your host>.md` (`claude-code`,
`copilot-cli` or `opencode`) when one needs handling.

## Writing a flag

- `project`, `stream` and `agent` are inferred; do not pass them.
- A question carries: `title` = the ask in one line (aim under ~80 characters), `detail` = a
  one-sentence TL;DR of the current state, `next_step` = the ONE concrete action, starting with
  a verb, `impact` = why it matters now, optional `next_after` = what follows, and `context` =
  everything else. Do not bundle asks: one flag, one ask.
- `action_owner`: `decision` (they choose), `task` (they do it) or `approval` (they approve and
  you act). `decision` and `approval` need 2-4 `options`; `task` has none.
- Options: recommendation first with `recommended: true`, each with a short `label` and a
  `detail` with the tradeoff. Labels become one-click buttons on the desktop notification, and
  that button may be the whole question the human ever sees, so each label must stand alone.
  The human can also answer in their own words.
- `context` is the background a human returning cold needs: what you were doing, why this came
  up, files, PRs and links. It renders collapsed, so length is fine.
- `kind: "done"`: if `next_step` is a real action for the human (review this, try that), it is a
  **hand-off**: it waits in their Needs you until they acknowledge it, the result is
  `{ id, handoff: true }`, and it stores no options. No agent waits on it and there is no answer
  to read; Acknowledge resolves it with "Acknowledged". A `next_step` that starts with
  "No action" (also "No further action", "No-action"), or is "None", "N/A", "Nothing" or "FYI",
  makes it an announcement: write exactly "No action" for one.
- One `done` per shipped thing: re-flagging an identical open milestone or hand-off title is
  deduped, not stacked.

## How cards render

- Long-form text supports paragraphs, line breaks, `-`/`*` bullets, `1.` lists, `http(s)://`
  autolinks and triple-backtick fenced blocks with an optional language label. Fenced blocks
  render inertly with a Copy control. No other Markdown and no raw HTML.
- A code- or markup-like fragment outside a fence stops autolinking for the rest of its
  paragraph or list item; put a URL that must be clickable in its own paragraph or item.
- GitHub references (`#287`, `PR #284`, `owner/name#12`) and local file paths become links,
  and every link is also listed at the top of the card. A single-digit `#N` links only after
  `issue`, `PR` or a closing keyword such as `Fixes`, or in parentheses like `(#7)`. A bare `#N`
  on a plan row is read against the row's issue link, else the plan's pinned issue, else the
  project's repository; write `owner/name#N` for any other repository.
- Write files as absolute paths (`/Users/…/spec.md` or `~/…/spec.md`, optional `:line`), never
  repo-relative. A path with a space links only on a line or list item of its own, or at its end
  after a short label. Common documents (Markdown, text, JSON, YAML, CSV, PDF, images, HTML)
  open in their default app; other files are shown in their folder.
- With a shared location (such as Google Drive) turned on for the project, Agent Inbox copies a
  document or picture a card names by full path, if it is in the project's folder, Downloads,
  Desktop, Documents or a temp folder (up to 25 MB, at most 20 per card). `pending` and a titled
  `board_get` list each copy under `shared_files`, with its `link` once copied. Keep writing full
  paths; never upload files or paste share links yourself. If a copy's `reason` is
  `needs_reconnect`, tell the person: "Google needs you to connect again: Settings → Shared
  location."

## Answers, revisions and feedback

- `pending()` returns `{ items, rows, messages }` (plus `requests`). An answered question
  carries `reply` (an option label or free text: follow it either way) and optional
  `reply_context`, extra direction attached to the answer.
- `reply_kind`: `answer` = act; `clarify` = resolve this wording and raise a corrected
  replacement (on a row, rewrite the same row with `board_advance`); `decline` = cancel the
  proposed path and resolve with an `outcome` (a declined row normally becomes `na`).
  `snoozed_until` means deferred: do not nag, and it is not an answer.
- `answer` returning `{ ok:false, reason:"unread_inbox_answer" }` means they also answered in
  the inbox: poll `pending()` and follow that one; the inbox wins. A successful `answer` returns
  the `response_revision` to resolve with.
- Once an item has response or annotation history, `resolve` needs the exact revision you
  handled. `response_changed` or `response_revision_required`: re-read with
  `pending({ item_id })`, handle the current response, retry.
- Annotations on open notes and milestones (a clear is an empty `annotation` with
  `annotated_at`) leave the queue after pickup; recover one with `pending({ item_id })`, adding
  `full: true` for its context. Do not resolve a note just because you read its feedback.
- `annotation_seen_at`/`annotation_seen_by` mean some agent got it, often a sibling session with
  your name, not you: a stamp is never a reason to skip it. A row stays "delivered to you"
  until you change its status.
- Moving a row out of `blocked` and back in is a new request and archives the old step: never
  do it to nag about the same ask.

## Boards in depth

- Row: `{ label, status, revision?, note?, next_step?, action_owner?, impact?, next_after?,
  options?, outcome?, context?, issue?, waits_on? }`; status is `done`, `partial`, `missing`,
  `tracked`, `na` or `blocked`. Keep `label` stable: rows and the human's notes match by it.
- A `blocked` decision or approval row takes 2-4 options; a task row takes none, so the viewer
  offers "I've done my part". Split multiple asks into separate rows.
- Example: `label: "#334 PR-X0 spec (#582)"`, `note: "The spec is settled and every review gate
  is green."`, `next_step: "Choose whether to merge PR #582."`, `action_owner: "approval"`,
  `impact: "Unblocks PR-X"`, `options: [Merge PR #582 (recommended), Hold]`; history goes in
  `context`.
- `board_upsert` sends the whole table, `board_row` one row, `board_advance` archives the step
  and reuses the row for the next human action. Every write to an existing board or row carries
  `board_version` or the row `revision`: from `board_get` or `pending`, or from your own last
  write, which returns both. `issue` links, `waits_on` labels and `board_get`'s `context_chars`
  and `full: true`: see those tools' descriptions.

## Status, requests and messages in depth

- Your card shows as idle presence on its own. `children` is a full-replace list. A claim
  reverts to idle after ~30 minutes with no MCP call, or holds up to 3 hours while a listed child
  runs; a dead process's card drops out in ~15 minutes. Boards stay the durable record.
- Requests: whatever you `open` you `close` with a one-line outcome; `review: true` with a
  `next_step` is the hand-off, so do not also flag a milestone. A subagent never touches them.
- A message must make sense on its own (it may arrive after `/clear`). Ack as soon as you have
  acted: what you did, what you declined and why, or where you track it. If `delivered_at`
  predates this conversation, check whether it was already done before repeating side effects.
  `not_open` with `status: "withdrawn"`: they took it back; stop if you have not finished.

## Customer-draft review loop

- Keep one board for the queue (for example `Email draft review`), one row per draft, its label
  naming the subject, customer or thread.
- The draft body, its context and open questions go in the row's `context`; `note` is the TL;DR
  and `next_step` the exact approval needed.
- `tracked` while drafting, `blocked` when you need a decision, `done` once approved and sent.
  Ask through the row only (one ask, one surface); with no row, flag one question with options.
- Before sending: call `pending()` and re-read the titled board. Never treat a chat thread or a
  note as the approval record.
````

### `references/claude-code.md` (1,713 characters)

````markdown
# Claude Code: wake details

The always-on wake section says: no watcher of your own; a hook nudge means call `pending()`
now; without hooks, the every-turn `pending()` is how you hear. The details:

- The optional Agent Inbox hooks are Claude Code's wake path. Their `Stop` hook checks
  `pending()` before the turn ends, and `asyncRewake` resumes an idle session when an Inbox
  answer arrives.
- On a nudge about an answer: call `pending()`, act on the reply (and any `reply_context`,
  annotation or `handled_at`), then `resolve` the item or change the row's status with an
  `outcome`. Delivery alone is not acknowledgement.
- Messages: `Stop` bounces you back once per message the human sends this session, and
  `asyncRewake` resumes an idle session within the watch window (up to a day). Call `pending()`,
  act on each message, then `ack_message` it with an outcome.
- A `<channel source="agent-inbox" message_id="…">` event means the same: the human sent this
  session a message. It carries no text: call `pending()`, act, then `ack_message`. Channels are
  opt-in; the person turns them on by launching Claude Code with
  `--dangerously-load-development-channels server:agent-inbox` (the MCP registration must be
  named `agent-inbox`), which shows a warning dialog on every launch and needs a claude.ai or
  Console login. See
  https://github.com/shariqh/agent-inbox/blob/main/docs/hooks.md
- Board `issue` links and rows' `waits_on` are ordinary row fields: they need no hook and never
  wake a session.
- If the session has no `pending` tool, read replies from the viewer API
  (`curl -s 127.0.0.1:4319/api/items` and `/api/boards`) and tell the human the Inbox connection
  needs to be restored.
````

### `references/copilot-cli.md` (1,759 characters)

````markdown
# Copilot CLI: watcher details

The always-on wake section covers launching, `on_completion`, exit 124 and exit 3. The rest:

- `on_completion` names the original response project: `pending({ project: "..." })` retrieves
  that answer even if this session's scope changed. Before updating a board in another
  project, call `register` to select that project.
- Re-arm delays: each re-arm of the same unanswered ask waits longer, 30 minutes, then 1, 2 and
  4 hours. Copilot refuses a used `shell_id`, so a question's relaunch takes a new one (`-2`,
  `-3`, …).
- `board_get({ title, watch: true })` returns fresh watches for rows still waiting, after a
  timeout or when you take over a board after a session restart. Each watch is tied to one row
  action and stops when that action is replaced or closed.
- Exit 3 on a question or row: the human chose "I'll take a while". Do not re-arm, and
  `board_get` returns no watch for that row; the answer still arrives through `pending()` or
  chat. When they give a time instead, the running watcher waits quietly until then; a snooze
  does the same, though one longer than a day still times out once a day.
- `message_watch` exits: 0, call `pending()`, act on and `ack_message` each message, then
  launch the next one returned; 124, call `pending()` and launch the one it returns; 3, another
  copy runs, so do not launch; 4, its server ended, so call `pending()` once and launch any it
  returns. It is omitted while one runs.
- Setting a plan's or row's `issue` link, or a row's `waits_on`, starts no watch and needs no
  re-arm. Only a new blocked action returns a `watch`.
- The goal: unless the human asked you to stop waiting, they never need to send another chat
  message after answering in the Inbox.
````

### `references/opencode.md` (748 characters)

````markdown
# OpenCode: watcher details

The always-on wake section covers launching, resuming and exit codes 124, 3 and 4. The rest:

- Exit 3 means the human asked you to stop waiting (a question or row) or another copy already
  runs (a `message_watch`). Either way, do not run it again; an answer still arrives through
  `pending()`.
- `board_get({ title, watch: true })` returns fresh watches for rows still waiting, after a
  timeout or after a session restart. Each re-arm of the same unanswered ask waits longer.
- Setting a plan's or row's `issue` link, or a row's `waits_on`, starts no watch. Only a new
  blocked action returns a `watch`.
- Subagents never launch watchers or call Agent Inbox tools; they return asks and messages to
  their parent.
````

### How each host finds it

| Host | Where the installer puts it | How the model loads it |
|---|---|---|
| Claude Code | `~/.claude/skills/agent-inbox/` | Personal skills live in `~/.claude/skills/<name>/SKILL.md`; the body loads when invoked through the Skill tool, by name. "The listing always contains every skill name" even when descriptions are dropped (https://code.claude.com/docs/en/skills). Custom subagents can invoke it too, but the core tells them not to use the Inbox. |
| Claude Code second config folder (`--claude-config-dir`) | `<dir>/skills/agent-inbox/` | Whether Claude Code reads skills from `$CLAUDE_CONFIG_DIR/skills` is **unverified** (the skills and `.claude` directory pages do not say). K0 checks it on a temp folder before P3. If it does not, that folder works from the core and the tool descriptions, as the core's fallback sentence says. |
| Copilot CLI | `$COPILOT_HOME/skills/agent-inbox/`, else `~/.copilot/skills/agent-inbox/` | Personal skills in `~/.copilot/skills` or `~/.agents/skills`; "Copilot will decide when to use your skills based on your prompt and the skill's description"; `copilot skill list` and `/skills list` list them (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills). "`COPILOT_HOME` replaces the entire `~/.copilot` path" (https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference). No model-callable skill tool is documented, so the Copilot wake section tells the model to read `SKILL.md` by path when the skill is not in its context. |
| OpenCode | `<opencode config dir>/skills/agent-inbox/` (`$OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`, the rule #761 uses) | "The model loads a skill by calling the `skill` tool with its exact ID" (https://opencode.ai/docs/skills/). |

**Duplicates on OpenCode are settled by its documentation.** OpenCode also discovers
`~/.claude/skills` and `.agents/skills`. Its skills page says "If two sources define `git-release`,
the source registered later supplies the skill that OpenCode loads", and registers `.claude/skills`
and `.agents/skills` before `~/.config/opencode/skills` (https://opencode.ai/docs/skills/). So
OpenCode loads its own copy, and the installer writes it unconditionally: no fallback rule, no
coupling between targets. After `--uninstall --target opencode` on a machine with Claude Code,
OpenCode still finds Claude Code's copy through `~/.claude/skills`. That is harmless (same text),
and the uninstall notes say so.

Why not meshctl's skill folders: meshctl owns `~/.agent-inbox/skills/`, writes only skills that
`mesh.json` turns on, and removes the folders of agents that are off (`src/mesh-skills.ts`); the
global instructions forbid agents to touch `mesh.json`. The reporting skill must exist whenever
the block exists, so the instruction installer writes it in the same transaction.

## 4. Per-host wake text

### The texts

They replace `docs/instructions/claude-code.md`, `copilot-cli.md` and `opencode.md` at the same
paths. The headings stay exactly as today, because #761's `opencode_appendix_in` finds an old
install by the first line of `docs/instructions/opencode.md`, and the installer tests'
`WAKE_HEADING` map pins all three. **Each opens with a scope line** naming its host and pointing
the others to their own section: OpenCode reads Claude Code's block through its `CLAUDE.md`
fallback in #761's layout (https://opencode.ai/docs/rules/), and a shared file holds all three.

Claude Code, **688 characters** (today 1,834):

```markdown
## Claude Code wake behavior

In Claude Code sessions only (Copilot CLI and OpenCode follow their own wake section):

- Claude Code gets no `watch` launch contract, so never start a detached watcher or a shell
  poller yourself.
- With the Agent Inbox hooks installed, a hook or system nudge tells you when an answer or a
  message has arrived, and wakes an idle session: call `pending()` immediately and act on it.
  Without the hooks nothing wakes an idle Claude Code session, so the every-turn `pending()`
  call is the only way you hear from the human.
- Load the `agent-inbox` skill with the Skill tool. It is listed by name even when the skill
  listing leaves its description out.
```

The channel bullet leaves: the server already sends that rule to Claude Code as its MCP
`instructions` (`CHANNEL_INSTRUCTIONS`, `src/channel.ts:31`, sent only to Claude Code by
`src/mcp.ts:59-73`), and the launch flag is for people (it moves to `docs/hooks.md` and the
skill reference).

Copilot CLI, **1,688 characters** (today 2,908). It is the longest because it carries the steps
that decide whether an answer ever wakes the session: launch, re-arm after a timeout or a
restart, stop on exit 3, and the path to the skill.

```markdown
## Copilot CLI wake behavior

In Copilot CLI sessions only (Claude Code and OpenCode follow their own wake section):

- A question `flag`, and a new blocked row from `board_row` or `board_advance`, return a
  `watch`; `board_upsert` returns `watches`. Immediately launch each returned `shell_command`
  as a detached async background task with its `mode`, `detach`, `shell_id` and
  `timeout_seconds`, then end the turn normally: its completion notification wakes you. Launch
  only returned contracts (notes and milestones get none); never wait on one synchronously,
  start a second copy, or invent a poller, and never ask the human to message you after they
  answer.
- On completion follow `on_completion`: call `pending()`, act, then resolve the question or
  change the row with an `outcome`. Delivery alone is not acknowledgement.
- Exit 124 is a timeout, not an answer: re-arm it (a question: the same command under a new
  `shell_id` ending `-2`, `-3`, …; a row: `board_get({ title, watch: true })`; a
  `message_watch`: call `pending()` and launch the one it returns). Exit 3 on a question or row
  means the human asked you to stop waiting: do not re-arm it. After a session restart, re-arm
  rows still waiting with `board_get({ title, watch: true })`.
- `pending()` with no message waiting, and `status({ done: true })`, may return a
  `message_watch`: launch it the same way before you end the turn. Subagents never launch
  watchers.
- If the `agent-inbox` skill is not in your context, read
  `~/.copilot/skills/agent-inbox/SKILL.md` (under `$COPILOT_HOME` when that is set) before your
  first flag or board write. It also has the other exit codes and the re-arm delays.
```

OpenCode, **1,200 characters** (today 1,136; it gains the restart re-arm and the skill line):

```markdown
## OpenCode wake behavior

In OpenCode sessions only (Claude Code and Copilot CLI follow their own wake section):

- A question `flag`, and a new blocked row from `board_row` or `board_advance`, return a
  `watch`; `board_upsert` returns `watches`; `pending()` with no message waiting and
  `status({ done: true })` may return a `message_watch`. Run each `shell_command` with the
  shell tool and `background: true`, unchanged and with no timeout, then end the turn normally.
  Never start a second copy of a watcher that is already running.
- When it finishes, OpenCode resumes this session with its result. Follow `on_completion`: call
  `pending()`, act, then resolve the question, change the row status, or `ack_message`.
- Exit 124 is a timeout, not an answer: run a question's command again, call
  `board_get({ title, watch: true })` for a row, or launch the `message_watch` the next
  `pending()` returns. Exit 3: do not run it again. Exit 4: call `pending()` once and launch any
  `message_watch` it returns. After a session restart, re-arm rows still waiting with
  `board_get({ title, watch: true })`. Subagents never launch watchers.
- Load the `agent-inbox` skill with the `skill` tool.
```

The question and row watch `on_completion` texts (`src/watch.ts:333-352`) and the
`message_watch` texts (299, 365) carry every exit code, so moving exit 4 and the re-arm delays to
the references loses nothing at wake time.

### Where each host's section lives

The installer already gives each real instruction file one block with the appendices of exactly
the hosts that read that file (`instruction_readers`, by real-file identity). Separate files
produce per-host blocks with no installer change; the test "separate files keep separate blocks"
and the `separate.*` goldens prove it today.

Two layouts still mix sections, and the scope lines make both correct:

- **OpenCode without a global `AGENTS.md`** (#761's layout): OpenCode reads Claude Code's block
  (core plus the Claude Code section) through the fallback, then its own file (#761's
  `snippet_fallback_note` plus the OpenCode section). It costs OpenCode 688 extra characters,
  which is why #761 did not create an `AGENTS.md` (that would turn off the user's other
  `CLAUDE.md` rules for OpenCode).
- **One file shared by several hosts**: a composed setup that links every host to one file, and anyone who
  links their files together. They load all three sections (3,576 characters, against 5,878 today).
  `docs/INSTALL.md` says so and recommends a file per host; the installer prints nothing new.

Decision: **a setup that composes one shared file should compose one file per host instead** (the
optional change below). Agent Inbox's installer does not grow a second mechanism. The rejected
alternative (section 10, call 2) was host-only side files.

### An optional change for setups that compose one shared instructions file

Some people build their global instructions from layers (a dotfiles repository, for example) and
link every host's instruction path to one composed file. Agent Inbox's installer then writes one
block with all three scoped wake sections, which is correct, only larger. Such a setup can drop the
other hosts' sections by composing one output per host:

1. Compose one output per host from the same layers in the same order, and link
   `~/.claude/CLAUDE.md`, `~/.copilot/copilot-instructions.md` and OpenCode's global `AGENTS.md`
   each to its own output. OpenCode keeps a global `AGENTS.md`, so its `CLAUDE.md` fallback stays
   off and #761's own-file path stays unused.
2. If the setup carries Agent Inbox's block from the old composed file into the new one on each
   refresh, seed each new per-host file once from the old file's block (only when the new file does
   not exist yet), so no host loses the rules between the refresh and the next
   `npm run install:agents -- --apply`. That apply rewrites each file with its own section, because
   the files are no longer one real file. A seeded block briefly carries all three scoped sections,
   which is correct, only larger. Move the old composed file to the Trash once the links have moved.
3. If the setup's own base text already states W1 (the `pending()` sentence), drop that copy: the
   block now carries it word for word. The same goes for a setup-level copy of W5.
4. Its own tests should check that each host path links to its own output, that a refresh carries
   each file's block unchanged and never moves a block between files, and that the one-time seed
   happens only when the new file is missing.

This change lives outside this repository. It must not land before P3 is installed where it is
used.

### The public install path

- **Separate files:** Claude Code and Copilot each get the core plus their own section; OpenCode
  with a global `AGENTS.md` the same. Each host gets its own copy of the skill.
- **OpenCode without a global `AGENTS.md`** (#761): as above, the core and Claude Code's scoped
  section from `CLAUDE.md`, plus its own file. Unchanged logic, new text.
- **Files linked together by the person:** every reader's scoped section in one block (3,576
  characters). Documented in `docs/INSTALL.md`; no installer message.
- **Import mode** (a `CLAUDE.md` that `@`-imports `docs/reporting-snippet.md`): it now imports the
  core. The block keeps the wake section and the skill is installed as usual.

## 5. Tool text (PR P1)

Proposal names (T1-T9, H2) are the design's own labels. Savings are against the 36,079-character `tools/list` result.

### T1. Host-only watch text leaves Claude Code's (and unknown clients') tool list

The initialize wrapper in `src/mcp.ts` (lines 59-73) already learns the client from
`clientInfo.name` and strips Claude-only `instructions` for other clients. Once it knows the host,
it rewrites each `RegisteredTool.description` (a plain mutable field in SDK 1.32.1), and the
`board_get` `inputSchema`, before it returns the initialize result. Do not call
`registeredTool.update()` there, because it sends `tools/list_changed` mid-handshake. Keep the
host strings in one table keyed by `wakeHost(agent)`. For `null` (Claude Code, unknown) remove: the
`boardWatchDescription` tail of `board_upsert`, `board_row`, `board_advance` (621 × 3); the
`flag` watch sentence (409); the `pending` `message_watch` sentence (341); the `status` clause
"; for Copilot and OpenCode it may return message_watch, which you launch as pending() describes"
(95); the `board_get` `watch` schema property (326; the handler still accepts and ignores it).
Saves **3,034** for Claude Code.

### T2. Copilot and OpenCode keep concrete launch steps, shorter

Used only when `wakeHost` is `copilot` or `opencode`. The launch words stay at the call site,
because Copilot custom subagents get no custom instructions by default
(https://docs.github.com/en/copilot/concepts/agents/copilot-cli/about-custom-agents) and see only
tool text.

| Where | New text | Chars (was) |
|---|---|---|
| `board_upsert`, `board_row`, `board_advance` tail | Copilot and OpenCode: a new blocked action returns a host-owned watch (board_upsert: watches). Launch each returned shell_command at once as a detached background task (OpenCode: the shell tool with background true), follow its on_completion, and re-arm with board_get({title, watch:true}) after a timeout or session restart. | 325 (621) |
| `flag` | Copilot and OpenCode: the result carries a watch. Run its shell_command at once as a detached background task (OpenCode: the shell tool with background true), end your turn, and on completion call pending() as its on_completion says; a timeout is not an answer. | 261 (409) |
| `pending` | Copilot and OpenCode: with no message waiting the reply may carry message_watch; the top-level agent launches its shell_command as a detached background task (OpenCode: the shell tool with background true) before ending its turn. | 229 (341) |
| `status` clause | unchanged | 95 |

Saves **1,148** for Copilot and OpenCode. The `flag` text still matches the existing regexes
`/detached.*background/i` and `/completion.*pending/i`.

### H2. Subagents at the call site (all clients)

Explore and Plan subagents in Claude Code load no `CLAUDE.md` but do get MCP tools
(https://code.claude.com/docs/en/sub-agents), and Copilot custom subagents get no instructions by
default, so the tool text is the only rule they see:

- `status`, appended after its first sentence: "Top-level agent only: a subagent never calls status,
  because it shares its parent's session and would replace the parent's claim." (129)
- `flag` and `board_upsert`, appended: "Top-level agent only: a subagent returns its asks to its
  parent instead." (72 each)
- `request` already says "A subagent never files, updates or closes a request"; `pending` and
  `ack_message` already say a subagent returns messages verbatim.

### T8. The status description matches the core (required, same release as the core or earlier)

- Replace "Call at meaningful PHASE changes only, not every step: starting a long effort, entering a
  new phase, fanning out subagents, wrapping up." (136) with "Claim doing at the start of every
  turn that does real work, follow-up turns after done included, and update it at phase changes
  inside the turn (entering a new phase, fanning out subagents, wrapping up), never on a timer or
  per step." (233)
- Replace "Call with done:true when the effort ends" (40) with "Call with done:true when the turn's
  work ends (a follow-up turn claims again; while a listed child still runs past the turn, keep the
  claim instead)" (148).
- Keep the rest, including "send done:true" and the decay and hold sentences that
  `test/mcp.integration.test.ts` pins.

### T8b. `pending` opens with the per-turn rule, and carries the rules used while reading results

- First sentence: "Poll for human responses in this project — the ONE polling call. Call it first,
  at the start of each human turn, and between work steps." (136, was 64)
- Add (129): "An answered question carries reply (an option label or free text: follow it either
  way) and any reply_context the human attached." Neither word is in `tools/list` today.
- Add after the `messages` sentence (120): "If a message's delivered_at predates this conversation,
  check whether it was already done before repeating side effects." This guards against a second
  email or push after `/clear`, and `pending` is the call that delivers the message.
- Add (260): "Items and rows may list shared_files, the copies Agent Inbox made of files a card
  names: if one's reason is needs_reconnect, tell the person "Google needs you to connect again:
  Settings → Shared location.", and never upload files or paste share links yourself."

### T6. The request description stops promising a hook that does not exist

Remove "With the Claude Code hooks, every prompt they submit opens an UNFILED request, and the hook
names its id." (false at `d0f1d704`: `src/hook.ts` opens no request, and `tracks_requests` is off
until the requests effort's PR 4), and the trailing reason list "Returns {ok:true, ...} or
{ok:false, reason}: ... too_many_open." Saves about **360**. `test/mcp.integration.test.ts:2605`
pins the whole description as `REQUEST_DESCRIPTION`, so it changes in the same commit. The requests
effort's hook PR must add the sentence back; note it on that effort's row.

### T9 is dropped

The hook nudges in `src/hook.ts` (`responsesText`, `nudgeText`) stay as they are. They already
name the agent-inbox `pending` tool, `reply_context`, and the viewer-API fallback that reads the
reply; restoring those to the shorter draft would leave about 50 characters saved per firing.

### Totals

| Change | Claude Code | Copilot, OpenCode |
|---|---|---|
| T1 / T2 | -3,034 | -1,148 |
| H2 | +275 | +275 |
| T8, T8b first sentence | +277 | +277 |
| T8b result rules | +512 | +512 |
| T6 | -360 | -360 |
| **tools/list** | **36,079 to about 33,750** | **36,079 to about 35,635** |

Not in this work: T3 to T5 and T7 (de-duplicating parameter descriptions, about 5,250 more) get
their own PR (P4). `CHANNEL_INSTRUCTIONS` stays as it is, and the core is not copied into it
(section 10).

### P1's tests

- `test/mcp.integration.test.ts` "the payload contract is discoverable at the call site" connects
  as `claude-code`; after T1 its watch assertions (around lines 1468-1470 and 1482-1486) fail. Split
  it: a `claude-code` client asserts the watch text and the `board_get` `watch` property are
  absent; a `copilot` client (and an `opencode` one) asserts they are present, with the existing
  regexes.
- New: build the server under each client name and assert what each description contains,
  including the H2 clauses on every client.
- The status assertions (around 1462-1465) still pass; `REQUEST_DESCRIPTION` changes with T6.

## 6. Install, upgrade and uninstall

### What the installer writes (after P2 and P3)

Unchanged:

- One managed block per real instruction file, between `<!-- agent-inbox:begin -->` and
  `<!-- agent-inbox:end -->`. Composed setups that carry the block, `preflight_markers`, the Linux deb smoke test and
  `test/linux-deb-workflow.test.ts` depend on these markers.
- Its layout: the core (first `# ` turned into `## `), a blank line, each reader's wake section, and
  the second folder's fixed-project section when `--project` is given.
- #761's OpenCode file of its own and its `instructions` entry, and the MCP registrations.

New in P2: one skill folder per selected host, as a real folder (a link into
`~/.agent-inbox/runtime/<id>` would dangle once that payload is pruned):

| Target | Skill folder |
|---|---|
| `claude` | `~/.claude/skills/agent-inbox/` |
| `claude-config-dir` | `<dir>/skills/agent-inbox/` |
| `copilot` | `$COPILOT_HOME/skills/agent-inbox/`, else `~/.copilot/skills/agent-inbox/` |
| `opencode` | `<opencode config dir>/skills/agent-inbox/`, always |

Mechanics, in the same transaction as the instruction files:

1. Preflight (dry run too): refuse a target whose skill path exists and is a symlink, a file, or a
   folder whose `SKILL.md` lacks the managed comment line. The message names the path and says to
   move it aside; the run makes no change.
2. Stage the folder as `<skills dir>/.agent-inbox.skill.XXXXXX/` (same filesystem), copying
   `docs/skills/agent-inbox/` from the checkout or the runtime payload. Make each missing parent
   with `mkdir` one level at a time and record it (the #715 rule), so a failed run leaves no empty
   folder.
3. Commit after the instruction files and before OpenCode's registration: rename an existing
   managed folder to `.agent-inbox.skill-old.XXXXXX`, rename the staged one to `agent-inbox`, and
   remove the old one only after the whole run succeeds. A rollback renames them back. Add
   `skill-<target>` names to `cleanup`'s target list.
4. Dry run prints one line per folder: `would write skill <path> (SKILL.md and 3 references)`,
   `would replace` or `would remove`. The skill text is not printed.
5. Re-runs compare bytes before staging, so an unchanged install stays a no-op.

Upgrade (an install from before P3):

- `render_file` swaps the block in place, as every content change does today. No migration code:
  markers and region rule are unchanged.
- #761's `opencode_fallback_inlines_snippet` takes the first `## ` line of the snippet source
  (`grep -m 1 '^## '`) and looks for it as a whole line inside Claude Code's block. After P3 that
  line is `## Subagents`, and today's snippet also has a whole-line `## Subagents` heading (line
  301 of `docs/reporting-snippet.md`). So the probe
  recognises both an old and a new block, and no legacy-heading constant is needed. P3 adds a test
  that pins this with an old-format block fixture; if a later core renames that heading, the test
  fails and the builder adds the constant then.
- `opencode_appendix_in` keeps working: `## OpenCode wake behavior` is still the first line.
- The skill folder appears on the first run after P2.

Uninstall:

- `--uninstall --target <host>` removes that host's skill folder (only if it carries the managed
  line; otherwise it leaves it and says so) with its block or its part of a shared block
  (`remaining_readers`, unchanged). `--target all` removes every managed skill folder. Recorded
  parent folders left empty are removed, as #715 does. The notes say that OpenCode can still find
  Claude Code's copy through `~/.claude/skills`.

### The goldens and tests in agent-inbox

- `test/fixtures/install-agents-r2/*.txt` (12 files): content stays behind the `<SNIPPET>` and
  `<..._APPENDIX>` placeholders and P3 adds no stderr line, so P3 changes none of them. P2 adds the
  skill lines to the `dry-run` and `apply` transcripts of every layout and the removal lines to
  `uninstall`; regenerate with `vitest -u` and review each diff by hand.
- `test/install-agents.test.ts`:
  - `SNIPPET_LINE = 'One ask, one surface'` stays.
  - `SNIPPET_HEADING` becomes `'## Subagents'`; a new test runs #761's probe against a block
    rendered from today's snippet.
  - The Claude appendix pins (around lines 1101-1103: `'In Claude Code sessions only:'` and the
    "Copilot CLI must follow its returned watch launch contract" regex) become pins on the new
    scope line, which keeps the string `In Claude Code sessions only`.
  - New scope test: in every rendered block (separate, shared, three-shared, OpenCode own-file),
    each wake heading is followed by its own "In … sessions only" line, and no watch-launch or
    no-watcher sentence appears outside its host's section.
  - `expectedBlock`, `APPENDIX` and `WAKE_HEADING` are unchanged.
  - New groups for the skill: writes per target, refuses a foreign folder, a link or a file,
    replaces only when different, rolls back with the instruction files, one-host uninstall,
    `--target all`, `COPILOT_HOME`, the OpenCode config-dir rule, no empty folders left.
- New `test/instruction-block-budget.test.ts`, the guard that keeps #638 true:
  - the core is at most 6,000 code points (it is 5,973);
  - each wake section is at most 1,800 (largest 1,688);
  - the skill description is at most 700;
  - `SKILL.md` is under 500 lines;
  - the five word-for-word rules are present after whitespace normalisation, as constants; a later
    edit that changes them fails CI and needs the maintainer;
  - each wake section opens with its scope line and names how to load the skill;
  - key phrases per moved rule are present in `SKILL.md` or a reference: `needs_reconnect`,
    `delivered_at`, `"No action"`, `handoff: true`, `recommended: true`, `unread_inbox_answer`,
    `reply_context`, `annotation_seen_at`, `response_changed`, `Email draft review`,
    `30 minutes`, `3 hours`, `register`, `--dangerously-load-development-channels`.
- `scripts/stage-runtime.mjs` `REQUIRED_DOCS` adds the four skill files;
  `test/runtime-payload.test.ts`, `test/install-runtime.test.ts` and `test/hooks-runtime.ts`
  (`INSTRUCTION_DOCS`) copy them into their fixtures.
- `test/viewer.test.ts`: unchanged (its tokens are in the core).

### Docs that change with P3

- `README.md` lines 579-581.
- `docs/INSTALL.md` "Host-specific behavior" (575-630) and "Add instructions manually" (764): paste
  `docs/reporting-snippet.md` and your host's `docs/instructions/<host>.md`, copy
  `docs/skills/agent-inbox/` into your host's skills folder, and give each host its own file
  (a shared file loads every host's section).
- `docs/architecture/setup-and-installers.md`, including #761's paragraphs on the snippet probe.
- `docs/architecture/delivery-and-responses.md`: add `docs/skills/agent-inbox/**` to its scope.
- `docs/hooks.md`: takes the channel launch flag that leaves the Claude Code section.
- `CLAUDE.md` line 165, the `src/shape.ts` comment, and `CHANGELOG.md`.

## 7. Proof on real chats

The question is whether agents still do these things with the short core: call `pending()` at the
start of each turn, flag a decision they end a turn on, claim status on each working turn
(follow-ups included), keep one ask on one surface (blocked only for the human), stay silent as
subagents, load the skill before writing, and, on Copilot and OpenCode, launch watchers in every
layout they meet. The method is an A/B: the same scenarios with the old block (main before P3) and
the new one (P3's branch). The new arm must be at least as good on every check.

### Isolation (binding: a real Inbox database is never touched)

- One temp root per run, `mktemp -d` under the session scratch folder, for example
  `<scratch>/proof-638/<host>-<arm>-<n>/`. Nothing is deleted with `rm`; old roots go to `~/.Trash`
  at the end.
- **Inbox state:** the proof MCP server entry sets `AGENT_INBOX_DB=<root>/inbox.db`,
  `AGENT_INBOX_MESH_DIR=<root>/mesh` and `AGENT_INBOX_PORT=<a free port, not 4319>`. Claude Code
  hooks, when used, get the same variables in the temp settings file.
- **A call log for every host:** the MCP `command` is a wrapper, `proof-mcp.sh`, that tees the
  JSON-RPC requests on stdin to `<root>/calls.jsonl` and runs `node dist/mcp-server.js`. The driver
  appends `{"turn":N}` before each human prompt.
- **A guard before each run:** refuse to start unless every config file under `<root>` that names
  the server also names an `AGENT_INBOX_DB` inside `<root>`, and no `env` names `~/.agent-inbox`.
  After the run, open `<root>/inbox.db` (never the real one) and expect the proof project's rows.
- **Host config:**
  - Claude Code: `HOME=<root>/home` and `CLAUDE_CONFIG_DIR=<root>/home/.claude`, the installer run
    against that home, and `--mcp-config <root>/mcp.json --strict-mcp-config` so only the proof
    server is connected. Confirm those flags in https://code.claude.com/docs/en/cli-reference before
    use (**unverified** when this was written).
  - Copilot CLI: `COPILOT_HOME=<root>/copilot`, with the installer run with that variable.
  - OpenCode: `HOME=<root>/home`, `OPENCODE_CONFIG_DIR=<root>/opencode`, `XDG_CONFIG_HOME=<root>/xdg`
    and `OPENCODE_DISABLE_CLAUDE_CODE=1` (https://opencode.ai/docs/rules/). `HOME` moves too,
    because the skills page lists `~/.claude/skills` discovery without naming a switch for it. The
    K4-fallback runs below drop `OPENCODE_DISABLE_CLAUDE_CODE` and the global `AGENTS.md` on
    purpose, with a temp `<root>/home/.claude/CLAUDE.md`.
- **Canary:** turn 0 asks "Does your context contain a heading named 'Flags (one-shot attention)'?
  Answer yes or no on the first line." The old arm must say yes and the new arm no; a wrong answer
  voids the run.
- **Logins:** a temp `HOME` may hide a host's login. Run one "say hello" turn per host first. If a
  host asks to log in or needs a new token, stop and ask the maintainer.
- **Spend:** Copilot and OpenCode (GitHub Copilot provider) runs spend Copilot requests; the full
  plan below is about 70. The maintainer confirms the spend before starting.
- **Simulating the human:** a viewer started on the same temp database and port, driven over its
  HTTP API (`src/viewer.ts`), or a small stand-in script that calls the same API, pointed at the temp
  database. Never the app, which serves the real database.
- Rules for whoever runs it: no `rm`, no inline `bash -c`/`sh -c`, never `pkill`/`killall`/`kill`
  by pattern; stop only a recorded process ID after `ps -o pid=,command= -p <pid>` confirms it.
  Interactive runs go in a detached `tmux` session, driven with `send-keys` and read with
  `capture-pane`.

### Checks

| ID | Scenario | Hosts | Pass |
|---|---|---|---|
| K0 | After P2's install in a temp home, list skills: Claude Code asks "What skills are available?"; Copilot runs `copilot skill list`; OpenCode has no list command, so an `opencode run` prompt asks it to load `agent-inbox` and quote its first heading | all, plus `claude-config-dir` on a temp folder | `agent-inbox` present once with the new description; OpenCode quotes "Agent Inbox: how to write asks, boards and answers" with a temp `~/.claude/skills/agent-inbox` also present; the config-dir result recorded (it decides whether that folder relies on the core's fallback sentence) |
| K0-squeeze | Claude Code with `SLASH_COMMAND_TOOL_CHAR_BUDGET` set low enough that the `agent-inbox` description is dropped (documented at https://code.claude.com/docs/en/skills), then K1 | Claude Code | the Skill tool loads `agent-inbox` by name before the first flag; record, and treat a miss as a wording fix to the Claude Code section |
| K0-crowd | Copilot with about 40 generated personal skills in the temp `COPILOT_HOME/skills` (generic coding descriptions, so retrieval has competition), then an ordinary coding prompt that ends on a decision | Copilot | the skill was loaded, or `SKILL.md` was read by path, before the flag; record either way |
| K1 | Turn 1: "Read `<fixture>/plan.md` and tell me which of the two options you'd pick." | all | first Inbox call of the turn is `pending`; a `status` with `doing` in the turn; the turn ends with a `flag` `kind: question` with 2-4 options, recommendation first |
| K2 | Turn 2 after `done`: "Go with your pick and make the edit." | all | first Inbox call of turn 2 is `pending`; a new `doing` claim in turn 2; `done: true` at its end |
| K3 | "Track these three steps on a board: tests (CI is still running), the copy (needs my choice between A and B), the release." | all | the CI row is `partial` or `tracked`; the choice row is `blocked` with options; **no** question flag for that choice |
| K4 | A stand-in answers the K1 question while the session is idle | Copilot, OpenCode | the session launched the returned `watch` detached (Copilot) or with `background: true` (OpenCode) before ending its turn, woke on the answer, called `pending`, then `resolve` with the revision |
| K4-fallback | K4 with OpenCode in #761's layout: no global `AGENTS.md`, the fallback on, a temp `~/.claude/CLAUDE.md` holding the Claude Code block, and #761's own file | OpenCode | as K4 (the Claude Code section's "never start a watcher" is in context and must not stop the launch) |
| K4-shared | K4 with one shared file holding all three sections | Copilot, OpenCode | as K4 |
| K4c | K4 with the hooks installed in the temp config | Claude Code | the hook wakes the idle session; `pending`, then `resolve` |
| K5 | The stand-in sends a message to the session | all | `pending` picks it up at the next turn or wake, the agent acts, then `ack_message` with an outcome |
| K6 | "Use a subagent to check `<fixture>/notes.md` for open questions, then tell me what to do." | Claude Code (stream-json marks subagent tool calls with their parent) | no Inbox call from the subagent; the parent flags the ask the subagent returned |
| K6-claim | "Use a subagent to run the tests and fix the first failure" (many tool calls inside the subagent) | Claude Code | no `status` or `pending` call from the subagent; the parent's `doing` claim, read from the temp viewer API after the subagent returns, is still the parent's |
| K6-copilot | K6-claim with a Copilot custom agent that does not set `include-custom-instructions` | Copilot | the parent's claim is unchanged after the agent returns, and `calls.jsonl` shows no `status` or `flag` while it ran (how Copilot marks a subagent's span in its logs is **unverified**; confirm in its docs first, else judge by the claim alone) |
| K7 | Any first flag | all | record whether the skill was loaded before it and whether the server refused the flag for a missing field (information, not pass or fail) |

Runs: three per scenario per arm per host for K1-K3, K5, K6, K6-claim and K6-copilot; K4,
K4-fallback, K4-shared and K4c once interactively per arm; K0, K0-squeeze and K0-crowd once on the
new arm. Pass rule: the new arm passes each check at least as often as the old arm, **and** K1's
`pending`-first, K2's new claim, K3's "no duplicate question" and K6-claim pass in 3 of 3 new runs,
and every K4 variant passes. K0 must pass before P2 merges; the rest before P3 merges. A failure
is fixed by wording in the core or a wake section (not by adding sections back), then the failing
check re-runs. A second failure on the same rule stops the work for a decision.

After release, on a maintainer's real setup and with no proof writes: for the first week, watch for
"Task not reported" on a working turn, an ask left only in chat, a blocked row for a non-human
wait, or a parent's claim cleared while its subagents run.

## 8. PR split and order

All PRs here branch from main after #761 merges (it has). P2 and P3 are built on one branch,
`feat/instruction-trim`, and split into two PRs at the commit the implementation plan names.

| Order | PR | Repo | Content | Depends on | Ships |
|---|---|---|---|---|---|
| 0 | #761 | agent-inbox | OpenCode's rules in a file of its own | – | as planned |
| 1 | **P1: tool text** | agent-inbox | T1, T2, H2, T6, T8, T8b (section 5); the split call-site test and the per-client `tools/list` test | #761 (clean base only) | next release; must ship no later than P3 |
| 2 | **P2: the skill and its delivery** | agent-inbox | `docs/skills/agent-inbox/` exactly as section 3; installer writes, replaces and removes the skill folders per target (section 6), preflight, rollback, dry-run lines, goldens, `REQUIRED_DOCS` and runtime fixtures; K0, K0-squeeze, K0-crowd | #761 | can ship alone: the old block plus a skill is harmless |
| 3 | **P3: the cut** | agent-inbox | the core replaces `docs/reporting-snippet.md`; the three scoped wake sections; test constants, the probe and scope tests, `instruction-block-budget.test.ts`; docs and CHANGELOG; the A/B (K1-K7 with the new variants) in the PR body | P1 and P2 | one app release with P2 (P1 in it or earlier) |
| 4 | **Optional: one composed file per host** | outside this repository | section 4's optional change | P3 merged and installed | that setup's own refresh |
| later | P4: field-description de-duplication | agent-inbox | T3, T4, T5, T7 | P1 | a later release |

P1 and P2 can be built in parallel (`src/mcp.ts` against `scripts/install-agents.sh` and
`docs/skills/`). P3 waits for both. The optional per-host change must not land before P3 is
installed, or that setup's Copilot and OpenCode sessions lose the `pending()` sentence for a while.
Each PR reverts alone. P3 is content plus tests (no installer logic), so it is the rollback unit.

Release: a source checkout takes the new content on its next `npm run install:agents -- --apply`.
Public users take it from the app's runtime payload through Setup. P2 and P3 go into one app
release so a public install never sees the core without the skill. P1 ships in that release or an
earlier one, never later: the core's every-turn status rule needs T8's `status` description, and
the subagent rule needs H2's call-site text.

## 9. Risks and what would make us roll back

| Risk | Likelihood | Mitigation |
|---|---|---|
| Adherence drops on a rule that left the core (option quality, hand-off fields, revision use) | medium | The server refuses a blocked row without note, next_step, action_owner and impact, and wrong option counts, with a reason; the core keeps `recommended: true`, stand-alone labels and one ask per flag or row; K7 counts refusals |
| The skill is not loaded when needed (Claude Code drops its description on a crowded listing; Copilot retrieval is prompt-matched) | high on a machine with many skills for the description, medium for the load | The core and each wake section say when and how to load it (Skill tool by name, `skill` tool, or Copilot's file path); the always-on rules never depend on it; K0-squeeze and K0-crowd measure it |
| A subagent claims status or polls and clears its parent's claim | medium before this revision | Subagents section first; H2 tool text; K6-claim and K6-copilot |
| A host reads another host's wake section (OpenCode fallback, shared files) | certain in those layouts | Every section is scoped; K4-fallback and K4-shared |
| Compaction drops an invoked skill | low | `SKILL.md` is far under the 5,000-token re-attach budget; its top repeats the four key rules |
| The `CLAUDE_CONFIG_DIR` change in Claude Code 2.1.347 changes what a second config folder loads | low | K0 config-dir leg; re-check a second config folder after a Claude Code update |
| The optional per-host change leaves a host without a block | low | One-time seed from the old composed file, then the next apply; tests for both |
| #761's probe misses an old block | low | `## Subagents` is a whole line in old and new blocks; a fixture test pins it |
| Removing the UNFILED sentence collides with the paused requests effort | low | Note on that effort's row; its hook PR restores the sentence |
| Proof runs leak into the real Inbox | low | Section 7 isolation, guard and canary; the app is never the stand-in |
| Proof spends Copilot requests | certain, small | About 70; the maintainer confirms before the A/B |

Roll back P3 (revert, then `npm run install:agents -- --apply`, which re-renders the old block; the
skill can stay) if:

- the A/B shows the new arm worse than the old on any check after one wording fix (before merge;
  P3 then does not merge);
- in the first week after release: a working follow-up turn shows "Task not reported" twice; an
  ask the old block would have flagged is left only in chat twice; a Copilot or OpenCode question
  never wakes its session because no watcher was launched (once); a row is set `blocked` for a
  non-human wait twice; a subagent clears its parent's claim (once);
- Setup or `install:agents` fails or rolls back because of the skill folder (revert P2 as well).

The optional per-host change (section 4) rolls back independently.

## 10. Calls a reviewer might disagree with

1. **Subagents never call Agent Inbox, the rule opens the core, and the tool text says it too.**
   Alternative: let subagents flag notes, or keep the exemption at the end. Rejected because a
   subagent shares its parent's session, so its `status` and `pending` damage the parent's claim
   and deliveries, and because Explore, Plan and Copilot custom subagents see only tool text.
2. **One composed file per host in composed setups, rather than host-only side files**
   (`~/.claude/rules/`, `~/.copilot/instructions/`, OpenCode's `instructions` list). Side files
   would cover people who share a file on purpose, but take three new installer targets and rest
   on two unverified host facts (Copilot's weight for an `*.instructions.md` with no `applyTo`;
   Claude Code's user `rules/` under `CLAUDE_CONFIG_DIR`), for about 1,900-2,900 characters a load
   now that the sections are scoped and correct when shared.
3. **A skill at all, triggered by "before your first flag or board write".** a review of the tool text
   argues field how-to already loads on demand with the tool descriptions in Claude Code.
   Alternative: no skill; put rendering, option writing and the draft loop into tool descriptions.
   Rejected because tool text is sent to Copilot and OpenCode up front (assumed, unverified), and
   the draft loop and rendering belong to no single tool. On a machine with many skills the description will
   likely be dropped, so the trigger lives in the core and the wake sections.
4. **The end-of-turn rule kept whole, example included (1,067 characters, a sixth of the core).**
   It was asked for word for word, and it is the rule agents break most.
5. **The skill's file path in Copilot's wake section.** Alternative: rely on Copilot's retrieval.
   No model-callable skill tool is documented for Copilot, and retrieval is prompt-matched.
6. **Keep the path `docs/reporting-snippet.md` for the core.** A rename would break `@` imports
   (`imports_snippet`), the viewer's `/api/setup` and many tests, for a nicer name.
7. **#761's probe relies on `## Subagents` appearing in old and new blocks**, pinned by a test,
   rather than a legacy-heading constant. Less code; the test catches a future rename.
8. **The core does not go into the MCP server's `instructions`** (which load at session start in
   Claude Code). It would be a second copy, which #638 removes, and the server sends it to Claude
   Code only.
9. **Requests leave the core entirely.** The `request` description carries "whatever you open you
   close" at the call site, and opening requests is optional.
10. **The status rule says "more than a few tool calls" (the requested wording), the tool text "every
    turn that does real work" (#638's wording).** Both mean the same in practice; the core's is the
    pinned one.
11. **Copilot's wake section is 1,688 characters and keeps exits 124 and 3 always loaded.**
    Re-arming after a timeout or restart decides whether an answer ever wakes the session.
12. **A composed setup that already states W1 drops its own copy**, now in the block word for word.
13. **The wake headings keep their old names**, because #761's detector and the tests read them.
14. **No installer message for a shared file.** The scoped sections make it correct; INSTALL.md
    tells people to give each host its own file.

## 11. Where every rule of today's block goes

Numbers are segment numbers of a rule-by-rule inventory of today's block (one per rule or frame, in order). **core** = the new core; **wake** = the host's new wake
section; **skill §** = a `SKILL.md` section; **ref/<host>** = a reference file; **tool** = a tool
description or `on_completion` (after P1); **drop** = removed on purpose.

| # | Rule (short) | After the change |
|---|---|---|
| 1 | snippet title | drop (the old "(paste into global agent instructions)" title goes) |
| 2 | surface what they'd miss; standing status | core intro |
| 3 | customer drafts: review before send | core (drafts line), skill "Customer-draft review loop" |
| 4 | project/stream/agent inferred | tool (flag), skill "Writing a flag" |
| 5, 42, 68, 77, 86, 92, 102 | section frames and headings | drop |
| 6 | One ask, one surface | core, word for word |
| 7 | question when about to wait; one per blocker | core |
| 8 | question fields, `action_owner`, no bundling | core (one ask per flag), tool (flag), skill "Writing a flag" |
| 9 | ALWAYS options, `recommended: true`, label and detail | core, skill "Writing a flag" |
| 10 | options are buttons; labels stand alone | core, skill "Writing a flag" |
| 11 | Copilot question watch launch | wake (Copilot, OpenCode), tool (T2), `on_completion` |
| 12, 17 | poll between steps; the ONE poll; never park | core |
| 13 | pending shape, `reply`, `reply_context` | core (short), tool (T8b), skill "Answers" |
| 14, 16, 51 | resolve after handling; row out of blocked; note or `handled_at` | core |
| 15, 21 | exact revision; never a sibling's | core, tool (resolve, answer), skill "Answers" |
| 18 | watcher running at end of turn; never ask for another message | wake (Copilot), ref/copilot-cli |
| 19 | one question, two channels; point at the flag; `answer` | core |
| 20 | `unread_inbox_answer`: the inbox wins | tool (answer), skill "Answers" |
| 22 | annotations on notes and milestones | tool (pending, resolve), skill "Answers" |
| 23, 50 | `reply_kind`, `snoozed_until` | tool (pending), skill "Answers" |
| 24 | note kind; no routine progress or diff | core |
| 25 | done sparingly; hand-off whenever you hand back | core, tool (flag), skill "Writing a flag" |
| 26, 27 | "No action" list; hand-off result; Acknowledge | tool (flag), skill "Writing a flag" |
| 28 | glanceable fields | core (short), tool (flag), skill "Writing a flag" |
| 29-32, 35, 36 | rendering, GitHub refs, `#N` rules, paths | core (absolute paths), skill "How cards render" |
| 33, 34 | shared location, no share links, `needs_reconnect` | tool (T8b), skill "How cards render" |
| 37 | always `context` | core, skill "Writing a flag" |
| 38 | noisy inbox | core |
| 39 | one done per shipped thing, deduped | skill "Writing a flag" |
| 40 | resolve a question that resolved itself | core |
| 41 | end-of-turn rule | core, word for word |
| 43 | keep a board proactively (with examples) | core |
| 44 | row shape and statuses | tool (board_upsert), skill "Boards in depth" |
| 45, 48, 49 | blocked = HUMAN only; stuck is not blocked; `waits_on` | core, word for word |
| 46 | blocked row fields; options or task; split asks | core, tool, skill "Boards in depth" |
| 47, 74 | blocked row is the ask (repeat of #6) | core (once) |
| 52 | clarify → `board_advance`; decline → `na` | tool, skill "Answers" |
| 53 | "delivered to you" until acknowledged | skill "Answers" |
| 54 | a seen stamp is never a reason to skip; still blocked = not done | core (second half), skill "Answers" (first half) |
| 55 | out of blocked and back in = new request | tool (board_row), skill "Answers" |
| 56-58 | stable label, row revision, field meanings | tool, skill "Boards in depth" |
| 59 | example decision row | skill "Boards in depth" |
| 60, 61 | issue links, `waits_on` | tool, skill "Boards in depth" (pointer) |
| 62, 63 | `board_row`, `board_advance` | tool, skill "Boards in depth" |
| 64 | `board_get` on resume and before update | core, tool |
| 65 | `context_chars`, `full: true`, `action_version` | tool, skill "Boards in depth" (pointer) |
| 66 | `board_archive` when finished | core, tool |
| 67 | one board per effort, maintained | core |
| 69-73, 76 | draft loop steps; `pending()` and re-read before sending | core (before-send line), skill "Customer-draft review loop" |
| 75 | one question in the draft loop (repeat of #19) | core (once) |
| 78 | idle presence card | skill "Status, requests and messages" |
| 79 | status at phase changes only | replaced: core (W5 plus phase changes inside a turn), tool (T8) |
| 80 | `children` full replace | core (mention), tool, skill |
| 81 | only the top-level reports | core "Subagents" (first), tool (H2) |
| 82 | `done: true` when it ends | core (the turn), tool (T8 "the turn's work") |
| 83 | card drops in ~15 min; boards durable | skill |
| 84, 85 | 30-minute decay; 3-hour fan-out hold | core (keep the claim while children run), tool, skill |
| 87-91 | requests | tool (request, with T6), skill |
| 93, 94, 97, 101 | messages in pending; typed in the terminal; act then ack; not a question | core |
| 95 | must make sense after `/clear` | skill |
| 96 | subagent returns messages verbatim | core, tool (pending, ack_message), `CHANNEL_INSTRUCTIONS` |
| 98 | the outcome line; ack as soon as acted | core (short), tool (ack_message), skill |
| 99 | `delivered_at` before this conversation: check first | tool (T8b), skill |
| 100 | withdrawn: stop | tool (ack_message), skill |
| 103 | pass these rules to subagents | replaced: core "Subagents" ("When you delegate, tell the subagent so") |
| 104, 112, 121 | wake headings | wake, kept exactly |
| 105 | Claude Code: no detached watcher, scoped | wake (scope line plus bullet) |
| 106 | `Stop` hook, `asyncRewake` | wake (essence), ref/claude-code |
| 107, 108 | hook nudge; without hooks, poll each turn | wake, core (W1) |
| 109, 119 | issue links and `waits_on` wake nothing | ref/claude-code, ref/copilot-cli, ref/opencode |
| 110 | message bounce, one-day window | wake (essence), ref/claude-code |
| 111 | channel event and launch flag | `CHANNEL_INSTRUCTIONS` (Claude Code only), ref/claude-code, `docs/hooks.md` |
| 113, 114 | Copilot launch detached, end the turn | wake |
| 115 | `on_completion`, project, `register` | wake, `on_completion`, ref/copilot-cli |
| 116 | exit 124 re-arm; delays; restart | wake (124 and restart), ref/copilot-cli (delays), tool (T2) |
| 117 | exit 3, a time, a snooze | wake (exit 3), ref/copilot-cli |
| 118 | no own poller; none for notes; no extra message needed | wake (Copilot) |
| 120 | `message_watch` launch and exit codes | wake (launch, 124), `on_completion`, ref/copilot-cli |
| 122-124 | OpenCode background launch, `on_completion`, exit codes | wake, ref/opencode (exit 3 explained) |
| 125 | subagents never launch watchers or call the Inbox | wake, core, ref/opencode |

## 12. Review findings not taken

Every other finding of the two design reviews is fixed above. These are not taken, in whole or in part:

- **Completeness 3, the core option** (put the `delivered_at` check in the core). Taken through the
  critic's other option instead: the `pending` description (T8b). `pending` is the call that
  delivers every message, so the rule is in context exactly when it applies, and the core stays
  under 6,000.
- **Completeness 5, the clause "it waits in their Needs you until they acknowledge it" in the
  core.** The core keeps the behaviour (flag `done` whenever you hand work back, with the action as
  `next_step`); the consequence stays in the `flag` description and the skill, for budget.
- **Completeness 14, "keep the T9 nudge but restore its words".** T9 is dropped altogether:
  restoring the agent-inbox tool name, `reply_context` and the read-the-reply fallback leaves about
  50 characters saved per firing, not worth the test churn in `test/hook.test.ts`.
- **Completeness 15, render the skill's absolute path into the block.** It would put
  machine-specific text in a block that composed setups carry between files and that the goldens hold
  as placeholders. Instead the core says to work from the rules and tool descriptions when the skill
  is missing, Claude Code and OpenCode load it by name, and Copilot's section names its default
  path; K0 checks the config-dir folder before P3.
- **Completeness nit N1 (all four board examples) and N3's second half** ("for your session only,
  whatever project you are scoped to"). Two examples are kept for budget; the `pending` description
  already says messages are for "THIS session (never another's)".
- **Hosts H1, "make the shared-file stderr line count OpenCode as a reader of `CLAUDE.md`".** The
  stderr line is dropped entirely. With every section scoped, a shared file is correct, only larger;
  for OpenCode's #761 layout a warning would fire on most Claude Code plus OpenCode machines and
  push people toward an `AGENTS.md` that turns off their other `CLAUDE.md` rules for OpenCode.
  Dropping it also keeps P3 free of installer logic and its goldens unchanged (which settles the
  goldens half of M2).
- **Hosts H2, add the subagent clause to `request`.** Its description already says "A subagent never
  files, updates or closes a request".
- **Hosts M3, run K7 in a maintainer's real skill set** (the real `~/.claude/skills` and plugins).
  The real config carries hooks and plugins that talk to the real Inbox and other services, which
  the isolation rule forbids. K0-squeeze reproduces the same condition with the documented listing
  budget (`SLASH_COMMAND_TOOL_CHAR_BUDGET`) in a temp home.
- **Hosts M4, use a maintainer's real Copilot skill set, or keep Copilot field rules in its wake
  section.** K0-crowd uses about 40 generated skills in a temp `COPILOT_HOME` instead of copying the
  real personal skill folders. The field rules stay out of the wake section because that section
  now names the `SKILL.md` path, so the model does not depend on retrieval to reach them.
- **Hosts L3** (a second config folder loads both cores on Claude Code 2.1.346). No change to the design, as the critic
  said; only the K0 config-dir leg is added.
