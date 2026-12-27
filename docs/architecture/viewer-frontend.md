---
paths:
  - "public/app.js"
  - "public/poll.js"
  - "public/drafts.js"
  - "public/selection.js"
  - "public/copy-on-select.js"
  - "public/keyboard-ui.js"
  - "public/esc.js"
  - "public/structured-copy.js"
  - "public/messages.js"
  - "public/press.js"
applyTo: "public/app.js,public/poll.js,public/drafts.js,public/selection.js,public/copy-on-select.js,public/keyboard-ui.js,public/esc.js,public/structured-copy.js,public/messages.js,public/press.js"
---

# Viewer frontend: poll, render, drafts, focus and selection

The 3-second poll, the two render entries, the idle frame (#298), drafts (#279), and the focus, scroll and selection guards.

Moved out of `CLAUDE.md` and `.github/copilot-instructions.md` by #379, nearly verbatim. Claude Code and Copilot CLI load this file automatically when they read or edit a file matching the `paths`/`applyTo` globs above (through the symlinks in `.claude/rules/` and `.github/instructions/`); anyone else should read it before changing those files.

## In brief

- All agent-authored text interpolated into HTML must pass through `esc()`.
  Supplied URLs additionally pass through `safeHttpUrl()` in
  `public/source.js`; build anchors through the existing `chipHtml()` path.
- The 3-second poll uses the gated `load()`/`renderIfIdle()` path. Its reads
  run concurrently, but a tick applies only after all settle, and only if no newer
  tick has applied and every boot marker agrees. A successful
  human-initiated write must end in `reloadAndPaint()` so an unrelated draft
  cannot hide the result. A held pointer defers rendering but is not a
  suspension and must not appear in `suspendState()`. A draft suspends only
  while in use (#563): the window had input in the last two minutes, a draft
  editor has focus in a focused window, or a New session dialog holding one is
  open. A poll's frame sets aside a draft whose target moved without navigating.
- A press of a control that answers an ask shows at once (#669): `press()` in
  `public/app.js` (state in `public/press.js`) marks it `data-press="sending"`
  with `aria-busy`, holds the ask's other controls, gives its write
  `PRESS_LIMIT_MS` (30 s), and ends every press it starts. A new control that
  writes for an ask goes through `pressBtn()` or `press()`, never a bare `btn()`.
- An idle tick paints nothing (#298): `load()` skips `renderIfIdle()` only when
  `pollMaySkipPaint` (`public/poll.js`) finds the frame on screen was painted
  from exactly this tick's `frameInputs()` (each snapshot's identical
  representation, the archived brief and, while read, the complete list or its
  error (#299), the fresh reads' displayed bytes, boot marker, history window, closed
  set, lens, human input and settled writes since, and the out-of-poll state
  render reads), nothing is deferred (`renderDirty`), and it is under 30 s old.
  Activity compares without its `updated_at` heartbeat (`activityFrameKey`),
  and a frame whose `navigationKey()` (tab, project, agent, Settings) moved
  while it painted is not recorded. The 30 s clock repaints every
  clock-derived label, so a visible window can lag the dock badge by up to
  ~33 s on clock-only changes; focusing the window repaints on the next tick
  (within 3 s), and a notification click at once only when it deep-links one
  item. Any state render reads that changes outside a paint must join
  `frameInputs()`.
- A poll's frame keeps Home's list of asks when nothing it shows changed (#747):
  calls, a new doing text and the 30 s clock update the Sessions line and the
  session cards only. Text the list draws from the clock goes through
  `clockRead()` (`rel()` does), or it freezes on a kept list; detail below.
- The chats (`public/chats-view.js`, #586; Find's Chats chip since UX pass slice 4,
  step B) are drawn by Find's frame. Their own read and controls ask for a frame
  through `render()`'s two entries (`renderIfIdle` for a change nobody pressed for,
  `forceRender` for the answer to a press), waiting out a press that is down; the
  read is never in `load()`. Their state joins `frameInputs()` through
  `chatsView.state()`; see `chats.md`.
- The Agent cards tab (Agent cards step 1; `viewer-dashboard-and-shell.md` has its rules) reads
  `/api/mesh/agents` in `load()` only while it is the current tab, and paints its grid or the
  open agent's page from `paintAmbient()`, so from the two render entries. Which agent is open is
  `public/mesh-agent-page.js`'s state, by `key`, in `frameInputs()` through
  `meshAgentPage.state()`; only a press, `← Agent cards`, Escape or `#cards/<key>` changes it.
  A passive repaint (a poll, a check's result) never opens or closes a page, never moves focus
  off the control the person is on, and never reorders cards under a press (cards are keyed and
  updated in place; a held press defers the paint as for any lane).
- A text selection is captured before and restored after each rebuild by both
  render entries (`public/selection.js`, #223). It never defers or suspends a
  frame, never focuses or scrolls, and is dropped when its text changed.
  Copy text when I select it (#222) is an opt-in setting that copies only a
  selection changed by the gesture, outside editors, through structured-copy's
  `writeClipboard`; it never stops or prevents an event.
- Unsent drafts (#279) are mirrored into this profile's `localStorage`
  (`agent-inbox-drafts-v1`) through the pure `public/drafts.js`, never to the
  server, the hub database or an agent. The window's memory stays authoritative:
  a save writes only what changed, so a successful send, Clear or an emptied
  editor deletes the stored copy and a refused send keeps it. Restoring happens
  once in the first applied `load()`: an unchanged target in an open project gets
  its draft back in its editor; anything else goes to the unsent responses with a
  reason, "not confirmed" once a send of it was tried and its target moved.
  Nothing is ever sent, focused or switched for the human. Question drafts pin the
  question's answer, not `response_revision`; each reply intent carries its own
  pin. One rule, `savedIntentRule`, decides every reuse of a saved intent (Retry,
  an editor's Send after an unconfirmed send): the server holds exactly that
  response, so it retires unsent; the answer moved since the pin, so the send is
  fresh; otherwise the exact replay. Never move a pin while keeping its intent. The
  rule reads the last poll, so the reply route also says, additively, whether a
  request `wrote`, whether it `replayed` a recorded intent, and the `answer` it left
  (#322); `ok` keeps its meaning. A replay that wrote nothing under someone else's
  answer keeps the text as an unsent response, with its spent intent dropped. An
  editor's Send and an unsent response's Retry never replace an answer the surface
  has not shown (#321): the first click names it in place ("A newer reply was sent:
  …"), only a further click sends, and the send carries `expect_answer`, which
  `replyItem` checks in the same conditioned UPDATE, refusing with `reason:
  'answer_changed'` and the answer that stands. A question with no answer accepts
  any expectation, and a refusal naming exactly the sent response retires it as
  sent. Never send to get past a notice. A
  window deletes only the copy it loaded or last wrote, and its leaving save
  writes back a draft another window deleted; the viewer-restart hold stays.
- Messages to a running session (#411 PR 2) are written in one composer per
  session, in the session panel on Home (#454: the Live drawer that also held
  one is retired), and read from `/api/messages`, the poll's ninth read (a 404,
  error or refused body is no messages). Each composer is one node kept for the
  page's life and updated in place. A send claims an id once and reuses it while
  its text is unchanged, so a retry never sends twice. Message drafts are durable
  (`type: 'message'`) and never pause the list; only a send in flight or a composer
  in use holds a viewer restart's reload. The Agents home's "Not delivered" fold
  rebuilds only when what it shows changes.
  Nothing about messages reaches attention, a badge, a count or the dock.
- An ask at rest is its question, one line of why (the TL;DR), its Links strip and
  its answers (UX pass, slice 1); the PR and issue chips stay beside the plan's name in
  the origin line, since they say where an approval stands. Why it matters, Then, who
  acts and a row's waits chip are the first blocks of the card's one
  `details.card-context`, "Details" (`cardDetailsHtml`); a search hit in any of them
  opens it. Each option's
  detail shows in full under its answer on every card surface, wrapped and never
  clamped (no Compare control, no state); only the compact session panel starts with
  its options alone and keeps Compare (`compactCompares`). The rest is CSS in one
  block at the end of `public/style.css`: the context editor stays in the DOM, out of
  sight until the person works in the answer area or it holds text (`answerEl` marks
  its row `.shown` after a click or on keyboard focus, and `contextEditorFor` keeps
  that until another ask opens); a row of Home's list of asks is one line
  (`chip-rest` marks a chip that only says the ask waits on you; the title is the part
  that is cut, and ★, ✕ and a plan step's Plan button show on the row you are on); and
  shortcut tiles draw only under `.keys-shown`, which `keyboard-ui.js` sets on the root
  while Show keys is on. Hide with CSS, never by removing DOM: shortcuts, drafts, focus
  restore and the inspector's lift of the answer area all bind to the markup.
- Nothing may enter or leave the layout on `:focus` or `:focus-within`. Focus moves on
  the press, so the control under the pointer moves before the release and the browser
  gives the click to a common ancestor: the answer is not sent and the menu does not
  open. Show a part after the click, on keyboard focus (`pressedAt` is null), or from
  what the person typed.
- The open ask in a wide window is as tall as its content, up to `--card-max` on
  `.nrow-card`, and past that the card itself is the one scroll area: its head, the
  Details part (`.nrow-card-scroll`) and the answers (`.nrow-card-compose`) keep their
  natural height in reading order and none of them shrinks or scrolls alone. The head
  stays pinned, capped by a share of `--card-max` (a share of an auto-height card is no
  cap), and the card's scrollbar lies in its own padding. A focused control is never
  left under the pinned head (`focusin` in `rowCardBodyEl`). That rule is for a person moving focus: a repaint that puts focus back (`focusPassively`) and focus on the card itself never scroll it, and `renderNeedsYou` keeps the saved offsets while Home is hidden and for the first paint after it shows again (`homeOffsetsLost`: a hidden card reads 0, ignores writes and is still 0 on return), then restores them. These rules sit beside the
  card's base rules, ahead of the one responsive block, which lays the card out again
  for the inline card and the phone sheet.
- An answer area is built in the order it is drawn (`answerEl`, and `rowAnswerEl`
  outside the compact surface): the answers, the editor, then More,
  with a task's "I've done my part" first on its line. Do not reorder it with CSS
  `order`: Tab follows the DOM.
- A plan on the Plans page is one line (UX pass, slice 3): its `summary` holds only the
  project dot, the title, the segmented bar (`planStepStates` and `planSegments` in
  `public/lanes.js`, step order, one segment per step up to 24 and runs past that, its
  words as the bar's `aria-label`), "3 of 7" and a chevron. The card stays
  `details.board[data-card-id]` and every step is built in every form. `renderBoards`
  sorts the lens's active plans with `planSections` (`public/boards.js`): Needs you
  (a step `isBlockedRowAttention` counts), a `details.stalled-fold` (no change for more
  than seven days, nothing asking or set aside, nothing an agent has not picked up, no
  live session and no working card on it) and Moving (the rest, paged by `PAGE.moving`).
  Headings are sibling `h3.plan-section-head`s, the first one inside the header's line
  beside View; grouping by parent issue draws today's grouped list instead. `planForm`
  draws a plan closed, brief (only the steps in hand) or full: a plan has two states
  for the person, expanded (full) and collapsed (brief when it waits on them or holds a
  step in hand, else closed), and a summary click flips between them. Only
  the person's own summary click, and a way in that targets a step, write `planOpen`;
  the native `toggle` never does, and `revealDetailsAncestors` records an open only for
  a plan it actually opened. A plan written to from a step's panel keeps its section
  (`planHold`) and its slot (`plansPin`, `pinOrder`) until the person leaves Plans or the
  lens changes. Archive all arms and disarms in module state and rewrites its label in
  place; its confirm takes the list once from `plansDrawn`, the frame clicked.

## Invariants in detail

- **Messages to a running session are presence, written in one kept node (issue #411,
  PR 2).** Design: [`docs/superpowers/specs/2026-10-30-session-messages-design.md`](../superpowers/specs/2026-10-30-session-messages-design.md)
  §5 and §12. `public/messages.js` is pure: the delivery state (`deliveryState`, three
  states from the session's `/api/activity` flags, `activity-and-live.md`), each
  message's status line (sent, picked up, acknowledged with its outcome, withdrawn, or
  "Withdrawn after pickup: it may have started"), one session's history (newest
  first, five shown, "+N earlier") and the "Not delivered" list. `app.js` mounts
  `composerEl('focus', session)`: a labelled textarea, a counter, Send, the delivery
  line, the sharing line ("Any agent of this session, a subagent included, may pick it
  up first."), a `role="status"` slot and the history. Each is ONE node per session
  kept in `composerEls` and updated in place (`updateComposer`, written only on a
  change, so an unchanged paint writes nothing); it is the session panel's own section
  (`.dash-focus-message`), never rewritten by `setFocusPart`, and the Dashboard is
  painted by `paintAmbient()`, so a status moves under an unrelated draft. A card's
  Message button opens the panel with its composer focused; an explicit open focuses
  the textarea, nothing passive does. ⌘/Ctrl+Enter sends; Esc in the panel closes the
  panel and keeps the draft (#454 retired the Live drawer's composer, its Cancel and
  `liveDrawKey`). A send claims `{ id, text }` (`claimMessageIntent`),
  stored before the POST, and reuses the id while the text is unchanged, so a retry
  after an unconfirmed send replays exactly; a refusal (`session_gone`,
  `session_cannot_receive`, `too_many_open`, `too_much_open`, `id_conflict`) drops
  the intent and keeps the text with its reason; an unconfirmed send keeps both and
  says "Your send was not confirmed. Send again: it will not send twice." Every
  applied frame `reconcileMessageDrafts()` retires a draft whose intent the snapshot
  holds with the same text (it did land) and moves one whose session is no longer
  listed, or cannot receive, to the unsent responses (`messageRecoveries`), whose
  Retry reuses the id the same way. Withdraw posts the revision the history showed.
  Every write ends in `reloadAndPaint()`.
  The Agents home's "Not delivered (N)" fold (`paintUndelivered`): every open message
  whose session is no longer listed (global, not lens-filtered), newest first, ten
  shown and "+M more", each with Copy text and Withdraw, until withdrawn or a later
  send's 30-day prune deletes it. It is rebuilt only when its messages, their write
  notes or the minute change, and gives a keyboard user back the same control by its
  focus key; the Sessions line names nothing.
  Drafts (#279): `type: 'message'`, key `message:<session>`, with `intent`; one in the
  unsent responses carries a `reason` and is stored as `message-recovery:<session>`,
  so a new draft to the same session never overwrites it. They share
  `agent-inbox-drafts-v1`, so a build older than #411 sharing the profile drops only
  the `message` entries on its next write (the exception `drafts.js` names). A
  restored draft for a listed session that can receive goes back to its composer,
  opening and focusing nothing (an unconfirmed intent says so); one the snapshot holds
  retires; any other goes to the unsent responses. A waiting one whose session is
  listed and can receive again goes back to its composer unless that holds a draft
  or one of the session's composer textareas has focus (`updateComposer` leaves a
  focused textarea alone, so the next keystroke would replace the text unseen);
  then both stay, each under its key. A closed composer holding text marks its button
  "Message · draft". Only a send in flight or a composer in use (focus inside it)
  holds a viewer restart's reload (`hasUnsentResponses`); a stored draft does not, as
  it comes back after the reload. None of it is in `suspendState()`, so it never
  pauses the list. Agent and human text go through `esc()`/`textContent`; an outcome is
  agent text and goes through `renderStructuredText`. No animation. Nothing here
  reaches `public/attention.js`, `relay.js`, `reply-watch.cjs`, a badge, a count,
  or the dock: `test/dom/session-messages.test.ts` compares every attention
  surface with and without messages, a draft, a send, a delivery and an ack.

- **Viewer escapes all agent-authored text.** `public/app.js` runs every interpolated field
  (item title/detail/annotation/project/stream/agent, board title/meta, row label/note/
  annotation) through `esc()` before `innerHTML`. Keep it — flags and boards are
  attacker-influenced text. **`esc()` is not enough for a URL:** it does nothing about
  `javascript:`, and issue #30 introduced the first anchors this product builds from supplied
  text (PR titles are third-party network text). Every href is constructed in ONE place,
  `chipHtml()` in `public/source.js`, through `esc(safeHttpUrl(...))` — a URL that does not
  survive `safeHttpUrl` renders as a `<span>`. Do not build an anchor anywhere else.
- **`load()` is the poll's; `reloadAndPaint()` is the human's (issues #38/#39).** `load()` ends in
  `renderIfIdle()` — the spec §10 gate. `suspendState()` reports every typed draft anywhere in the
  app while the drafts are in use, but NOT a merely expanded card.
  **A draft nobody is using suspends nothing (#563).** A question draft left half-typed overnight
  froze every list until a reload, so rows its agents advanced with
  `board_advance` kept showing their old steps as "Waiting for delivery" for two hours.
  `draftInUse` (`public/poll.js`) holds while the human gave the window input
  (`humanInputAt`: pointerdown, click, key or input) within two minutes, while a draft
  editor (`[data-draft-focus-key]`) has focus in a focused window; a New session task
  holds while its dialog is open. Past that, the poll paints and every editor is
  rebuilt with its text from module state; nothing is sent or focused. A draft whose
  target moved (its row advanced, its question closed; a row whose ask is still the
  same keeps its draft, #636 below) is moved to the unsent responses by that poll frame, still durable, but the frame never navigates: `renderIfIdle()`
  sets `pollPaint`, so `reconcileDraftOwners()` and `recoverMismatchedRenderedRowDraft()`
  skip `requestDraftRecovery()` (no tab switch, no closing the Review queue, no focus
  move) and leave `recoveryNavPending` for the next frame the human asks for. `hasUnsentResponses()` reads every draft (`typedDrafts()`), so the
  viewer-restart hold is unchanged. `test/dom/advanced-row-repaint.test.ts` pins it. Expanded cards, the open inspector's scroll offset, and
  its focused control survive rebuilds; order pinning appends new work at the foot; the press
  guard protects clicks. A draft gates only the editable surfaces:
  `paintAmbient()` still refreshes the document-title badge, project rail, tab counts and the global
  Sessions line before `shouldDeferRender()` returns. A held press is different: `pressHeld()` runs
  before `paintAmbient()` because the panel's asks can rebuild, so the press guard still defers
  every surface. A handler that ends a successful POST with a bare `load()` still asks the gate
  for permission to show the human the editable result of their own click, and one unrelated
  draft can refuse it indefinitely.
  Hover is never a gate either: existing order is pinned and new work appends at the foot, so
  leaving the pointer over Needs-you cannot hide an arrival.
  Every human-initiated write therefore ends in `reloadAndPaint()` (`await load()` then
  `forceRender()`); the ONLY un-painted callers are the boot call and `setInterval(load, 3000)`.
  There are exactly **two entries into `render()`** — `renderIfIdle` (with the ambient frame it
  already prepared) and `forceRender` (a full fresh frame) — because `forceRender` is also the
  only thing that clears `renderDirty` and refreshes `#pauseHint`; a direct `render()` leaves that
  hint claiming "paused" over data already on screen. Pinned in `test/shell.test.ts` +
  `test/issue-31-followups.test.ts`; the behavioural half (including both the protected draft and
  live ambient signals) is `test/dom/silent-send.test.ts`.
  Answer editors have two hosts and one rule: the ask's card in Home's list (and the Review queue's
  deck) and the session panel's Asking you section (`#dashFocus`, #454 A.2; #303's rail,
  `#dashRail`, retired by #454's PR 6). Each mounts the same `answerEl`/`rowAnswerEl`, so
  a draft is one entry in `draftReplies`/`rowDrafts` whichever host holds it; a draft
  pauses only the panel's ask section, a forced paint rebuilds it, and
  `restoreDraftFocus` scopes the bookmark to the host's id, so the same ask drawn twice
  never takes the other's focus.
  Nested Background disclosures are keyed by item/row id in `openContexts`; a poll or forced
  rebuild must restore their `open` state instead of collapsing text under the reader.
  Passive polls retain inactive Find and Plans DOM, but not their data:
  the action/recovery queue, ambient signals and visible overlays still refresh.
  Boot, library navigation and successful human writes use the existing complete
  forced paint. Keep active-board tracking outside the skipped Plans painter and
  mark notes read only when Find's Notes chip with no query is actually visible, not
  while Settings retains that tab identity. Deep-link and render-time recovery must preserve their
  explicit/deferred repaint ownership rather than recursively entering render.
- **A pressed control shows at once (#669, `public/press.js`).** Over a slow link a press used to
  change nothing until the write and a whole `reloadAndPaint()` came back, a second press sent a
  second request, and most failures said nothing. Every control that answers an ask (a question's
  or a plan step's option pills and their keys, the typed Send and Ctrl/Cmd+Enter, Needs
  clarification, Decline, Acknowledge, Resolve and its key, Dismiss, the snoozes, Pin for later,
  the "I'll take a while" choices, I've done my part, the session panel's Snooze 4h and Pin) goes
  through `press(scope, control, run)`, where the scope is the ask's id. Wake, Un-archive, the
  Archive confirm and Withdraw are not presses: they keep a plain `btn()`. The states:
  - **sending**, in the same tick as the press: the pressed control gets `data-press="sending"` and
    `aria-busy="true"`, every other control of the ask `data-press="held"` and
    `aria-disabled="true"`. A press of any of them does nothing and sends nothing until the press
    ends: that is the lock, a guard in `press()`, never the `disabled` attribute (a disabled button
    drops keyboard focus). One exception: a typed Send (the button, or Ctrl/Cmd+Enter in the answer
    or context editor; a question's or a plan step's) whose editor holds words, pressed while the
    ask's live press is ANOTHER control's (sending or sent), is not held (`pressTypedSend()`). It
    runs its handler as it did before the lock, with no press of its own (`pressing` is cleared, so
    its write has no limit and reports to no press), and the intents, the submission tokens, the
    row's revision check and the recovery stores decide what becomes of the words, as they always
    did. The reason: holding it lost the words, because the other control's success cleared the
    draft and its repaint erased the editor (twice patched, then simplified to this rule). A Send
    behind its own press (a double Send), or with nothing typed, is held like any control. The option keys
    hold too: the keyboard layer clicks a visible pill itself, so the pill's lock holds it, and the
    page's own key handler (`runIntent`, for a selected ask whose card is closed) is a press of
    the same scope.
  - **sent**, once a write the press made is answered ok (2xx and not `ok: false`): the pressed
    control reads `sent`, its siblings stay held, until the handler's `reloadAndPaint()` is done.
  - **back at rest**, at once, when a write fails (no answer, a non-2xx answer, or the time limit):
    the lock goes, and the ask's failure slot (`showWriteError`, `span.write-error`) says
    `PRESS_FAILED` or `PRESS_TIMED_OUT` unless the handler gives a sentence of its own
    (`WRITE_FAILED` beside a typed Send or a plan step's Needs clarification and Decline, the row's
    #636 sentences, the refusals). A failed
    press's reason stands while its handler finishes (its `showWriteError(id, '')` keeps it); a
    new press clears it. The reason is about the ask as it was when the control was pressed
    (`askPressState()`: a question's status and answer, a row's revision, action version and
    mark), so it is dropped as soon as the ask differs: never "not sent" beside an answer that
    landed. A refusal (`ok: false`) is the handler's to explain, and `showRefusal()` ends the press
    in the same tick as its sentence, not after the reload; a refusal with no sentence of its own
    (`act()`, which Resolve, Dismiss and Acknowledge call; a snooze with no refusal sentence) says
    `PRESS_FAILED` through `pressRefused()`. Both act only for the press the refused write was made
    for (`act()` and `deferAsk()` capture it), so the staged dismiss's refusal touches no press. A
    plan step's refused save stays one press through its re-read and its one resend. Every safety
    net is as it was: what went to the unsent responses still does.
  - **"Try again" applies an answer once.** A write given up at the limit may still land. A
    question's option pressed again replays the intent its unsent response kept (`sendOption()`, as
    that entry's Retry does), so the server answers "replayed"; a plan step's save that timed out
    goes through the same re-read as a refused one and recognises a write that landed, and is never
    resent from there.
  - **the limit**: `postJSON(url, body, { forPress })` gives a write a press made `PRESS_LIMIT_MS`
    (an `AbortSignal` beside `keepalive`, and a race, so a fetch that ignores the signal still
    ends). `forPress` defaults to the press whose handler is running its first, synchronous part
    (`pressing`); a write made after an await (the row's resend after its re-read) passes the
    token it captured. Every other write keeps no limit.

  The state lives in module state by ask and control, because every render rebuilds the controls:
  whatever builds one calls `pressControl()` (`pressBtn()` does), and a change repaints every
  control of the ask on screen in place, on each surface showing it. `press()` is the one place a
  press starts and ends it in a `finally`, so no early return, throw, refusal, recovery branch,
  superseded intent or vanished ask leaves a control sending or held; a handler must return its
  promise for the press to last as long as it does. A launch's approval answered through the app's
  bridge (`launchUi`) is not a press, nor is its launch-only menu (`itemPressScope()` gives both no
  scope); answered anywhere else, they are.

  The look is one section of `public/style.css`. Sending is an ink border on the inset fill with
  ink words and a thin ink bar sweeping along the bottom edge (a `transform`-only animation, off
  under reduced motion and Calm), clipped to the button's own shape (`overflow: clip`) so it stays
  inside the pill-shaped menu buttons too. Sizes come from the `--sp-*` tokens. Sent is an ink
  border on the card fill with no bar (a still bar overhung the rounded corners), and on an option
  pill a tick at its right end in the pseudo-element the sweep used. A sent answer is never green,
  since it is neither done nor landed, and never the ink fill, because a recommended pill and "I've
  done my part" rest as solid ink, so that would have been their resting look. Held is dimmed with `cursor: wait`, and undimmed while
  it has keyboard focus so its focus ring stays readable. No state changes
  a control's box or label.

  What a test pins. Looks: `test/press-style.test.ts` (the section, its tokens, the three states,
  the sweep, the motion block). The lock, the states and the reasons, on a question
  (`test/dom/press-items.test.ts`): the option pills, the page's own option key, the typed Send and
  Ctrl+Enter, Resolve (and its key), Dismiss, Not now 4h, Needs clarification, Decline, Pin for
  later, Acknowledge, "I'll take a while", the refusals with no sentence of their own (Resolve,
  Acknowledge, a snooze), the failure
  slot beside Resolve and Dismiss on a card with no answer area, the 30 seconds, and a write that
  no press made keeping no limit. On a plan step (`test/dom/press-rows.test.ts`): the option
  pills, I've done my part, the typed Send and its refused-save flow, the resend's 30 seconds,
  Pin for later, a snooze, Needs clarification, Decline and an "I'll take a while" choice, and the
  same step on the Home card and in an opened plan at once. In the session panel
  (`test/dom/press-panel.test.ts`): Acknowledge and the Snooze 4h and Pin icons. A launch's
  approval, answered by the app or not, and its menu: `test/dom/driven-sessions.test.ts`. A held
  Send keeping the typed words: `test/dom/press-typed-draft.test.ts`; a reason dropped once its
  ask moves: `test/dom/press-reason-state.test.ts`. Not
  pinned: the same states on the Review queue's lightbox and on a Find row (they share the
  builders the tests exercise, but no test presses there).
- **A viewer restart must not discard unsent responses.** A changed `x-inbox-boot`
  schedules a coherent frontend reload, but `load()` defers it while drafts, recovery
  entries, response handlers, outstanding writes, staged undo actions, or bounded
  pointer/scroll activity remain. The existing frontend keeps polling and updating
  ambient attention during that hold. Once protected work clears, an ordinary poll
  reloads exactly once; drafts are never automatically sent to make refresh possible.
  Every response of a tick carries its server's marker; markers that disagree within
  one tick mean a restart landed between two reads, so that tick counts as a restart
  and is never applied, because it would mix two servers' data.
  The quiet status hint explains an unsent-work hold without labeling an in-flight
  write or pointer interaction as a human blocker. Failed staged choices use the same
  exact-intent recovery path as other replies. The hold stays although drafts are now
  durable (#279, next bullet): it also protects in-flight writes, staged undo actions
  and the editor under the human's cursor, which stored text alone cannot.
  `test/dom/viewer-restart.test.ts` pins the draft, revision, in-flight, and undo boundaries.
- **The restart's reload keeps the open ask (#746).** An open ask is not a hold: a
  reader who has stopped scrolling would keep the page on the old build for as long as
  the card stays open, and a time limit on that hold would lose the place anyway. Instead,
  just before the reload, `saveReloadView()` writes the open row's id, its four card
  offsets, the row's viewport top and the card's open disclosures (Details sets the
  card's height, so an offset means nothing without it) to this tab's `sessionStorage`. The reloaded page
  reads that once at boot, only on a verified reload (`isVerifiedReload()`), and removes
  it; `placeReloadView()` runs with the first data, before the drafts are placed, and
  reopens the ask only while it still waits on the person (attention, the stale fold or
  Later; not the replied foot, whose rows no longer wait on them). An ask answered,
  resolved or removed during the restart is not brought back, and the boot goes on as
  usual. A reopened ask skips the boot's `#item/<id>` landing: that hash may be left from
  a notification click, a search jump or a plan link long before, and the saved ask is
  newer. With nothing reopened, the hash lands as before. The offsets reach the card through `renderNeedsYou`'s ordinary restore,
  so `homeOffsetsLost` and passive focus keep their rules. Typed text needs none of
  this: a typed draft holds the reload. `test/dom/restart-keeps-open-ask.test.ts`.
- **Unsent drafts survive a reload, a window close and an app restart (#279).** Every
  unsent response the window holds (question answers and their context, plan-row
  drafts, Note attempts and the unsent responses list) is mirrored into this
  profile's `localStorage` under `agent-inbox-drafts-v1`, never to the viewer server,
  the hub database or an agent. `public/drafts.js` is pure: it validates every entry
  (an unreadable or unknown one is dropped, never thrown) and merges one window's
  changes into what the profile holds. The window's memory stays the source of truth:
  `saveDrafts()` writes only what changed since this window last loaded or wrote each
  key, so an emptied editor, a successful send (JSON `ok:true`), Discard and every
  deliberate discard delete the stored copy, and a refused send keeps it as an unsent
  response. A save is queued from `showPauseHint()`, which every draft change reaches,
  and lands within 300 ms. The leaving saves (`pagehide`, `beforeunload`,
  `visibilitychange` to hidden) also write back every draft the window still holds
  whose key storage lost: another window sent or cleared it, no newer copy exists, and
  the text on this screen would otherwise go with it. A routine save leaves that
  delete alone, and a draft whose own last write has expired is let go. Each entry
  carries what it was written against: a question draft the question's answer as of
  the last edit (`replied_at`, source, kind and text, never `response_revision`, which
  the human's own Note also moves), a row draft its row and board ids and revisions,
  its action version, short hashes of its ask's words and of the row's response
  (#636), whether it was typed for a blocked step, the notice its row said when the
  ask moved under it, and whether its send was still unanswered, and any reply intent
  its claiming client id and its pin, the answer as it stood when the intent was
  claimed. The pin travels on the intent, so nothing can move it while the intent is
  kept, and a fresh intent brings its own. The tab's
  reply identity itself stays in `sessionStorage`: shared, two windows would merge
  their counters and refuse each other's newer replies. Restoring happens once, in the
  first applied `load()` before its `renderIfIdle()` (`placeRestoredDrafts`; a row
  draft whose row no active plan holds may wait for the complete archived plans,
  #299 in `store-and-snapshots.md`), and sends
  nothing, focuses nothing and switches no tab. A draft whose target is unchanged and
  whose project is open goes back to its editor (for a row: the same ask, by #636's
  rule below, with its notice when the words or response moved), the newest one in the queue reopens
  its card when none is open, a Plans-only row reopens its panel, and the next queue
  render opens any fold holding a restored draft once. Anything else goes to the
  unsent responses, which never pause the list and show in every project view, with a
  stored `reason`: "The question changed before your text was sent.", "This question
  was closed or removed before your text was sent.", a row's "The ask changed …",
  "This step was closed …" or "This step was closed or removed …" (#636), "Kept because
  this project is closed", or #272's set-aside reason on an entry stored before #636. Once a send of the text was tried and
  never answered (a reply intent, or a row send still in flight), the reason says
  "Your send was not confirmed", never "not sent": the write may have landed. A draft
  whose exact text the server already holds is dropped. **One rule decides every reuse
  of a saved reply intent** (`savedIntentRule`, called by `submitItemReply` for an
  unsent response's Retry and for an editor's Send after an unconfirmed send, so for
  every intent a restart brings back too; the restore only uses it to word a reason):
  the server holds exactly that response (text, context and kind), so the entry or
  draft retires without a send; else the answer moved since the intent's pin, so a
  replay would be answered from the server's intent record without writing anything
  and the send is fresh, with a new intent and pin; else the exact replay, which keeps
  it idempotent. This deliberately reverses the older contract that a re-send after an
  ambiguous failure never overwrites a later answer: once the answer moved, the
  human's own Send or Retry writes, as any other Send would. The rule reads the last
  snapshot, so within one poll (3 s) of another writer it can still replay. *(#322)*
  The reply route therefore says what each request did, additively: `wrote` (this
  request changed the question), `replayed` (the store already held its intent, so
  it wrote nothing) and `answer`, the question's answer once it was done
  (`replied_at`, source, kind, text and context, in the item's field names; read
  inside the intent's `.immediate()` transaction, and just after the write without
  one). `ok` keeps its meaning, so an older page sees what it always did, and a page
  that finds no report keeps the old reading. When a replay wrote nothing and that
  answer is not the response it sent, the text was replaced after it landed: it is
  kept as an unsent response, "Your send went through, but this question's answer
  has changed since.", from the Retry's own entry, the entry its in-flight draft
  moved to, or the editor (an editor typed in since keeps its newer text), and the
  spent intent goes with it, so its Retry is fresh. `replyItem` stays the same
  conditioned statements; the report adds reads, never a write. *(#321)* A send from
  an answer editor or an unsent response replaces the question's answer, so it never
  replaces one the surface has not shown. Each surface knows the answer it was drawn
  with (`shown`: the editor's item, the line's answer at render) and the newest answer
  the window knows (`knownAnswer`: the last poll, or a reply response's report until a
  poll that started after it applies; derived state, the snapshot is never changed).
  When that answer is a reply or response kind (a cleared question has nothing to
  replace) that the surface has neither been drawn with nor named in a notice, the
  click sends nothing: it names it in place, "A newer reply was sent: “…”. Send (or
  Retry) replaces it.", in the editor's `.write-error` slot (now `role="status"`) or
  the line's `.replace-notice`, and only a further click sends. An unsent response's
  line names it as it is drawn whenever its Retry would be fresh over an answer, which
  is also how a restored "not confirmed" entry says what Retry does. When the answer
  is one this window sent (`sentReplies`, last five per question), the notice says
  "Your earlier send went through" instead. The send then carries `expect_answer`
  (`replied_at`, `reply_source`, `reply_kind`, `reply`), and `replyItem` writes only
  while the question still holds it, or holds no answer at all (a clear moves
  `replied_at`, yet leaves nothing to replace): one more condition in the same UPDATE,
  so a reply that landed after the window last looked refuses it with `reason:
  'answer_changed'` and the answer that stands (a 200, like every refusal), the
  refused intent recorded as not applied. The text stays where it is with that answer
  named (an entry keeps it, dropping the spent intent, and its line keeps focus on the
  same control across the rebuild); the editor never moves. A refusal whose standing
  answer is exactly this response (a double click's first send landed first) retires
  it as a success would, with no notice. A new intent pins `knownAnswer`, the answer
  `savedIntentRule` compares it with. A reply without `expect_answer` (an older
  page, an option pick, the star, a notification) stays unconditional. Never send on
  the human's behalf to get past a notice. A Retry
  of an entry an earlier click already took does nothing, so a double click claims no
  second intent. `renderIfIdle()` paints the first editable frame even with
  restored drafts, since no editor exists yet to protect; a later tick pauses
  exactly as for a typed draft, which is while it is in use (#563). Bounds, applied on every read and write: 30 days since
  the last write, 100 entries and 200,000 characters, oldest evicted first; a refused
  write (a full profile) is retried once within 50,000 characters, then the drafts
  stay in memory without an alarm. A stamp from the future (the clock was set back)
  counts as now, and any write re-stamps it, so it can be overwritten and expires.
  Two windows on one profile: per key the latest write wins, a window deletes only the
  copy it loaded or last wrote (compare-and-delete on `savedAt`) and never an entry it
  was not told about, and after a write it knows only what storage then holds exactly
  as it holds it. There is no `storage`-event sync, so another window's newer draft
  appears on this window's next load, and two windows editing one target each keep
  their own text on screen. Electron commits DOM storage in `will-quit`
  (`session.defaultSession.flushStorageData()`), after every window has closed and
  run its `pagehide` save. Not covered: a crash within the 300 ms before a save or
  before Chromium commits it, another browser or profile, the viewer opened at its
  other address (`localhost` and `127.0.0.1` are separate origins), a private window,
  and clearing site data. `test/drafts.test.ts` and `test/dom/durable-drafts.test.ts`
  pin it; the DOM file removes a closed page's unload listeners itself, because jsdom
  keeps every boot's on one window.
- **An unsent response holds the Review queue back only when the deck would ask for
  the same thing, and says so (#407).** The hold (bbc3d886) keeps an unsent response
  from being hidden behind a deck that offers a second editor for its target; a row
  recovery on the row's current revision is even copied into the deck's own editor.
  `heldDraftRecoveries(deck)` is the one rule, read by `openTriage` over the deck it
  is about to open: a question recovery or an unconfirmed Note attempt whose question
  is in the deck, and a row recovery whose row is in the deck on the same action (the
  same revision, or the same `action_version` when the entry recorded one). Anything
  else (a closed, gone or since-advanced target) stays in the unsent responses and
  the queue opens over it. `hasDraftRecovery()` still guards the viewer-restart
  reload, which protects every entry. A held queue never moves focus to the
  off-screen fold: every door (the list header's Review queue button and `t`)
  selects Home, shows the header's tools (UX pass, slice 2: they rest out of sight)
  and writes "Finish or discard the N unsent response(s) first." into the list
  header's polite `role="status"` region, outside the tools' wrapper, with a Show
  control that focuses it. That header node is never rebuilt, so
  `paintTriageHold()` writes it in place (Discard calls it too, even while the list's
  rebuild is held back); `triageHeld` is in `frameInputs()` and ends when the queue
  opens, the held entries are gone or the human leaves Home. Show is an
  explicit navigation: it opens the row (`requestDraftRecovery(target)`) for an
  inline recovery, then `revealDetailsAncestors`, `revealControl` and a
  `motion.scrollBehavior()` scroll of the in-flow row or line, and focuses the
  editor or the line (`tabIndex = -1`, kept across rebuilds by the recovery focus
  bookmark). The fold says what its buttons do, naming only those shown
  (`staleDraftsHelp`, below). Nothing
  here reaches attention, a badge or the dock. `test/dom/review-queue-hold.test.ts`
  and `review-queue-hold-key.test.ts` pin it.
- **A row draft follows its ask, not its revision (#636).** The server's guard stays:
  an annotate whose `expected_revision` or `expected_board_version` is stale is
  refused, so text never lands on an ask its writer did not see. The page decides what
  a moved revision means for a draft with `rowAskFate(owner, typedFor, held)`, where
  `typedFor` is the draft's `rowDraftMeta` (revision, `action_version`, whether it was
  typed for a `blocked` step, and `rowAskSignature` / `rowResponseSignature`: cyrb53
  hashes of the row's status, note, next step, owner, impact, after, context, outcome
  and options with their details and recommended flag, and of its annotation, kind and
  done mark) and `held` is the draft's own `{ text, kind }`. A draft for a blocked step:
  1. *The same ask:* same blocked action, same words, same response (`same`). The draft
     stays in its editor and its meta moves to the current revision (`followRowAsk`,
     from `reconcileDraftOwners`, `recoverMismatchedRenderedRowDraft` and
     `placeRestoredDraft`; the second is needed because the Dashboard's session panel
     paints its asks before the frame's reconcile runs). A Send or an option the server refused is sent once more by
     the page against the current revision (the loop in `rowAnswerEl`'s `save`, which
     re-reads with `load()` and then checks again that the editor is still the sender's);
     a second refusal keeps the text and says the step kept changing. If the re-read
     itself got nothing, the line is the ordinary write-failed one.
  2. *The same ask, moved:* its words were edited (`edited`), or the response changed
     from elsewhere (`answered`: another window answered, the done mark moved, a
     response was cleared). The draft stays in its editor at the current revision and
     carries a notice word (`rowDraftMeta[id].notice`, stored with the draft, so a
     reload keeps it) until a send of it lands, or the editor is emptied, or the draft
     leaves its ask. A Send or option click that finds it announces the sentence
     through the write-error slot (`showWriteError`, a `role="status"` span rewritten
     in place, which is how this page announces); a later render draws it as a plain
     `.ask-edited` paragraph, with no role, and never both. An option click is not
     applied and the editor keeps what it held; its sentence ends "…then choose." (or
     "…then choose again.") where a Send's ends "…then send." A refused click with no
     text typed keeps its notice in memory (`rowAskNotices`), which ends with the ask
     (`action_version`, or the row leaving `blocked`).
  3. *The text already landed* (`landed`): the fate would be `answered` but the row now
     holds exactly the draft's text and kind (`rowHoldsText`), as after a send whose
     answer was lost, or the same words saved in another window. The draft is retired
     (`retireRowDraft`), nothing is shown and nothing is sent again.
  4. *A new ask, or none* (`changed`, `closed`, `removed`, `projectClosed`). The text
     goes to `staleRowDrafts` with its reason. `rowRecoveryEl` shows it beside the row
     while the row's open card is in Home's list (and in any other surface that draws
     the row's editor), and `renderOrphanedDrafts` lists it in the unsent responses only
     when that card does not show it (Show it in the Review queue's hold line then focuses
     it beside the editor). Both offer **Use this text** whenever the row
     still has an editor (`rowRecoveryUsable`: it is listed and its project is open; a
     blocked row's card opens on Home, a step that asks nothing opens in Plans;
     after anything already typed, focus to the editor, nothing sent), **Copy** and
     **Discard**. An entry stored with no reason reads "Kept from before you set this
     aside." (`setAside`) or "Your text was not sent.". A refused option click is not
     kept as text: it says the step changed and nothing was applied; on a step that
     was closed or removed, or whose project was closed, meanwhile it is one entry of
     its own (`choice`, stored as `row-recovery:<row>:<revision>:choice`):
     `Your choice "<label>" was not applied: this step was closed first.` (or `this
     project was closed first.`), with **Discard** alone. An option click that gets no
     answer leaves typed text alone and says "Your choice was not applied. Nothing was
     lost; choose again."; with nothing typed its label goes into the editor with the
     ordinary write-failed line, so Send retries it and a pending viewer restart waits.
  A note typed on a step that is not `blocked` (the Plans panel) follows the same rules
  with `typedFor.blocked` false: still not blocked and nothing it reads changed is
  `same` (sent again by the page); still not blocked but something it reads changed is
  `updated` (the text stays, with "This step was updated while you were typing. Read it
  again, then send."); the row blocked meanwhile is `asked` (kept beside the row with
  "This step now has an ask. Your note was not sent."). A draft the released version
  stored has no hashes: once its row moved under the same action it is `answered` when
  the row holds a response and `edited` otherwise, never `same`; one stored without the
  `blocked` flag whose row is not blocked now says "This step changed before your text
  was sent." (it may have been typed either way). The fold's help line
  (`staleDraftsHelp`) names each button for what it works on: "Retry sends a response
  again; Use this text puts a step’s text in its editor; Copy copies a step’s text;
  Discard removes an entry for good.", naming only those shown.
  `test/dom/stranded-answers.test.ts` and `test/dom/durable-drafts.test.ts` pin it;
  `set-aside-draft.test.ts` the deferrals, which leave the words alone.
- **An idle tick paints nothing, and the clock still moves (#298).** Rebuilding
  an unchanged page every 3 s cost about 1.3% renderer and 1.5% GPU CPU at idle.
  `load()` calls `renderIfIdle()` unless `pollMaySkipPaint` (`public/poll.js`)
  finds that the last COMPLETE frame (`paintedFrame`, written at the end of
  `render()` and cleared at its start, so a frame that threw is never reused)
  was painted from exactly this tick's `frameInputs()`, nothing is deferred
  (`renderDirty`) and the frame is under `CLOCK_REPAINT_MS` (30 s) old. Inputs
  compare by `Object.is`: a 304 resolves to the very representation it
  revalidated, so each snapshot is its identity, the closed set is its bytes,
  `/api/activity` is `activityFrameKey` (its bytes without `updated_at`, the
  liveness heartbeat nothing displays, kept only for a row with no other
  activity time), the archived brief and, while read, the complete list or its
  error are snapshots too (#299), fallback bodies are reduced to what they mean, and the
  boot markers, activity-history URL, lens (`navigationKey()`, `openRowId`) are
  values. This window's own state is covered by `outsideChanges`, bumped by any
  human input (pointerdown, click, keydown, input, change, focus, resize,
  visibility) and every settled write, so the next tick paints exactly as it did
  before; state answered by other reads after the input that asked for it
  (`liveVersion`, `fileLinksCopy()`, `linkFileActions()`) is named directly.
  **Adding render-read state that changes outside a paint means adding it to
  `frameInputs()`**, or it waits up to 30 s. The clock is fixed rather than
  computed per label: relative ages are minute-granular and every threshold
  (stale, snooze, follow-up, issue freshness, dormancy) is minutes or longer, so
  30 s bounds each one without enumerating them; a clock moved back repaints.
  A frame whose `navigationKey()` (tab, project, agent, Settings) moved while it
  painted, as draft recovery inside `render()` can do, is not recorded, so the
  next tick paints it again. A move of the open row alone is recorded: it is
  made by `setOpenRow` before the panes paint, so the frame already shows it.
  **The visible window can lag the dock badge by up to ~33 s** for clock-only
  changes (a snooze ending, the 72 h stale move): Electron main recomputes
  attention every 3 s, while the page waits for its clock. Focusing the window
  counts as input, so the next tick (within 3 s) repaints; a notification
  click repaints at once only when it deep-links one item and so changes the
  hash.
  The skip lives inside the poll path: no third render entry, `forceRender`,
  `reloadAndPaint()`, `resumeRender()` and direct `renderIfIdle()` callers paint
  as before, and restart detection, `loadGeneration` and the all-settle rule run
  before it. `test/dom/idle-frame.test.ts` pins it (one case per guard) and
  `pollMaySkipPaint` is unit-tested in `test/poll.test.ts`. A test of what a
  rebuild preserves or holds back must give the tick something to paint
  (the harness's `changedPollTick(db)`, or fresh data as press-guard and
  page-scroll insert), never rely on a `.focus()` counting as input.
- **A painted frame keeps Home's list of asks unless what it shows changed (#747).**
  Rebuilding the list costs the focus and scroll restores above, and a session's
  calls, its new doing text and the 30 s clock show only in the Sessions line and
  the session cards (`paintAmbient()`). So on a poll's frame (`renderIfIdle`, not
  the first editable paint and not `forceRender`) `renderNeedsYou` first works out
  its rows, then keeps the nodes on screen when `homeListInputs()` equals
  `listBuilt` and every read in `listClock` gives what it gave. `homeListInputs()`
  is `listInputs()` (`frameInputs()` without `lastData.activityReads`: activity and
  its history), the sessions the list names (each session and its stream, sorted:
  live or ended, the classification and the row's "live · stream" token), whether
  the open ask has a card on the Agents view, `revealDraftIds`, and `listShows`, the
  rows of every section as `rowModel` text, which moves with the clock's
  thresholds (stale, snooze, follow-up). `listBuilt` is recorded at the end of
  `render()` beside `paintedFrame`, after every focus the frame put back. While the
  list builds, `clockReads` is `listClock`: `rel()`, the source chips and blocks,
  a row's waits, the quiet wait's time left, a handled mark's refusal, the Later
  breakdown and the unread notes chip go through `clockRead(read)`, which records
  `read` (a function of now) and what it gave; `bringAskToFront` adds the card it
  builds the same way (`readingListClock`). A kept list rewrites each row's chip,
  asked time and label in place (`ageRowInPlace`), writing only what changed. A
  card's age ("Delivered · 5m ago") still rebuilds the list when its minute moves.
  Human input bumps `outsideChanges`, so the frame after any input rebuilds as
  before; `forceRender` always rebuilds; and the first visible paint after Home was
  covered rebuilds, so #753's saved offsets are restored. **New text on the list
  that reads the clock goes through `clockRead()`**, or it freezes until something
  else changes. Likewise anything else a row draws from outside `lastData` joins
  `listInputs()`: the rendered theme does, since project colours are inline styles
  picked for it and an OS appearance change arrives with no input.
  `test/dom/activity-keeps-home.test.ts` pins it.
- **Remembered DOM focus is not keyboard ownership.** A blurred tab or embedded viewer
  keeps its last `document.activeElement`. Passive polling must capture focus bookmarks
  only while `document.hasFocus()` is true, before replacing DOM; otherwise restoring a
  card, plan, or project control can steal focus from the host chat composer or another
  application. Remembered focus does not keep a search in use either: `historyWanted()`
  checks `activeFocusElement()`, so a query left in a background window's search box
  does not keep re-reading closed history (#233). Background data/ambient updates still
  run. Explicit user navigation can focus its destination, and an active viewer must
  retain its logical focused control across rebuilds.
  `test/dom/background-focus.test.ts` covers the background and
  foreground halves. In jsdom, a control's `.blur()` also makes `hasFocus()` false;
  tests modeling CSS hiding a control in an active window must explicitly retain
  document focus rather than accidentally model a background webview. Conversely, a
  test modeling a background window keeps `activeElement` by stubbing `hasFocus()` and
  dispatching `blur`/`focusout`, never by calling `.blur()` (#233).
- **A held pointer defers the rebuild, and it is NOT a suspension (#38 / D2).** The 3s render
  detaches the node under the cursor, so `pointerdown`/`pointerup` share no ancestor and the
  browser dispatches **no click at all** (measured in Chrome: ~1 in 24 at human hold times, on
  every surface). `initPressGuard` records `pressedAt`; `shouldDeferRender` (in `public/poll.js`)
  ORs it with the §10 suspension. Keep `pressedAt` **out of** `suspendState()`/`suspendReason()`
  — a press loses nothing, so lighting `#pauseHint` for it would be a new lie — and keep it a
  **timestamp**, never a flag: bounded by `PRESS_GRACE_MS`, it self-heals when a release event
  is missed. Never gate the render on `openRows` instead: it is unbounded, never pruned, and
  would resurrect the C1 freeze on the tab the badge counts. That last sentence is the design's
  explicitly rejected option and the easiest thing in the file to "clean up", so it is pinned
  twice: a source pin on `suspendState()` in `test/shell.test.ts`, and the freeze itself —
  expand one matrix row, watch the list, badge and `#pauseHint` stop — in
  `test/dom/press-guard.test.ts`.
- **Active inspector or page scrolling defers only the editable rebuild.** Restoring `scrollTop` after
  replacing `.nrow-card` preserves coordinates but still cancels Chromium's in-flight
  wheel/trackpad momentum, which presents as an intermittent freeze at the 3-second poll boundary.
  The card and window scroll guards update `lastInteractionScrollAt`, while the card also updates
  `openRowScrollTop`; `shouldDeferRender()` holds the editable frame for the bounded
  `SCROLL_IDLE_MS` window, while `paintAmbient()` still refreshes badges, counts, the session cards, and
  the Sessions line. A resettable timer calls `resumeRender()` as soon as movement settles, so a deferred frame
  does not wait for another poll. Keep scroll activity out of `suspendState()`/`suspendHint()`:
  it is a brief interaction guard, not a user-visible pause, and it must reset when the open item
  changes. A settled rebuild anchors the open row's in-flow `.nrow` viewport position before and
  after replacement, then corrects only the measured delta; anchoring `.nrow-card` would be inert
  in the desktop fixed-inspector layout. Restore queue scroll geometry only after shortcut
  decoration and initial editor sizing: restoring sooner clamps the phone footer's saved
  offset to a temporarily smaller range and hides its focused action. The initial editor
  animation frame must not repeat an already-completed sizing pass and clamp it again.
  The deferred restoration belongs to the same open-row owner that captured it.
  `test/dom/inspector-scroll.test.ts` and
  `test/dom/page-scroll.test.ts` pin the momentum, viewport, position, and focus contracts.
  Independently scrolling inspectors, disclosures, drawers, and overlay bodies use
  `overscroll-behavior: contain` so exhausted wheel/trackpad input cannot chain to the page beneath.
  The compact project menu is a vertically contained popover at every narrow width, so its
  exhausted scroll cannot move the workspace behind it.
- **Explicit keyboard traversal reveals its target; passive restoration does not.**
  Tab/Shift+Tab inside an action card or dialog focuses with `preventScroll`, then
  reveals the target through intentional scrolling ancestors inside that scope.
  Do not scroll the phone card's overflow-hidden shell or background, and do not
  reuse this explicit-navigation behavior for passive poll focus restoration.
  `test/dom/explicit-tab-scroll.test.ts` covers the separation; real browser
  geometry is still required to confirm narrow-footer visibility across rebuilds.
- **A text selection is restored across rebuilds, never held (#223).** A rebuild
  detaches the nodes a selection lives in, and a live range collapses onto their
  parent, so the 3s poll used to erase every highlight within one tick. Both render
  entries capture a non-collapsed selection before anything repaints (`renderIfIdle`
  before `paintAmbient()`, carried on the prepared frame; `forceRender`'s `render()`
  before its own ambient frame) and restore it after `restoreQueueView()`, and on the
  deferred-frame branch after the ambient painters. `public/selection.js` records each
  boundary as a path from the nearest element with an `id` (or `<body>`); a step into
  an element carrying a data identity (`data-card-id`, `data-row-id`,
  `data-context-key`, …) matches that identity and ordinal, not its position, so rows
  leaving or arriving above keep it. The range is reapplied with `setBaseAndExtent`
  (direction kept) only when it spells the same DOM text; otherwise it is dropped with
  `removeAllRanges()`, so a half-rebuilt range is never left stretched over new text.
  An untouched selection is left alone. Restoring calls no `focus()` and never
  scrolls, so it cannot steal focus from a background viewer. It is NOT a render gate
  or a suspension: nothing reads it in `shouldDeferRender()`, `suspendState()` or
  `#pauseHint`, so a selection held for minutes cannot freeze anything (the C1
  lesson), and paintAmbient keeps running. Text in a reply box or other focused field
  is never captured: drafts and their focus bookmarks own it. For the same reason a
  restore leaves the selection alone when the repaint itself focused a text field
  (Change answer, draft recovery): Chromium moves the selection into a field on
  focus, and re-applying the old highlight would leave that field with no caret.
  `test/dom/text-selection.test.ts` pins survival, both drops, ambient refresh, the
  no-freeze run, focus/scroll neutrality and the focused reply box.
- **Copy text when I select it is opt-in and owns no event (#222).** Off by default
  (`agent-inbox-copy-on-select` in localStorage; Settings → General).
  `public/copy-on-select.js` copies when a primary-button gesture ends (judged one
  task after mouseup) or a keyboard burst settles (400 ms after the last keyup), and
  only if the selection changed during it: `sameSelection()` compares bookmarks, not
  nodes, so a #223 restore is the same selection, and a `selectionchange` counts unless
  it is the restore's own (`isRestoredSelection()`), which also catches the same range
  dragged over again. A newer gesture, a window blur or turning the setting off
  supersedes an unfinished one, so a double-click copies once. The text is
  `getSelection().toString()` with NBSP written as a space (what Cmd+C puts on the
  clipboard), sent through structured-copy's `writeClipboard` (Clipboard API, then the
  selection-preserving fallback); no IPC channel carries it. Focused fields and
  editable content are excluded. Its status region rewrites only on a change, so
  repeats inside its 1.6 s window are not re-announced. Listeners bind once per
  document and never prevent a default or stop propagation: clicks, the press guard
  and attention are unchanged. `test/dom/copy-on-select.test.ts` pins each rule.
