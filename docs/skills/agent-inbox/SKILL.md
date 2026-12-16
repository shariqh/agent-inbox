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
