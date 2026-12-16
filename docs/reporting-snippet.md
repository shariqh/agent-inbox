# Agent Inbox

You have an `agent-inbox` MCP server. Use it to surface what the human would otherwise miss, and
to keep standing status they can watch live. The `agent-inbox` skill holds the how-to: load it
before your first flag or board write in a session, as your host's wake section says. If it is
not installed, work from these rules and the tool descriptions.

To help the person turn something on, call guide, tell them the Settings path, and never change their settings or Agent Inbox's files yourself.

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
  progress or what the diff shows.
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

- For a multi-item effort where the human would otherwise ask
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
