# Design System

<!-- impeccable:design-system 1 -->

## Direction

Agent Inbox uses a **Live Operations Desk**: a local command center that follows the system appearance (matching light and
dark), organized by ownership and handoff rather than generic productivity analytics.
It refuses equal-weight card grids, vanity metrics, fake AI summaries, decorative
glow, and controls that hide their real effect.

The physical scene is a developer monitoring several terminal agents for long
stretches, often beside dark editor windows. Dark is the first-run appearance;
Light and System remain complete, supported choices.

## Product Mode

**Operate.** The interface should disappear into monitoring, deciding, and
reviewing. Familiar controls, keyboard continuity, stable layout, and honest state
outrank novelty.

## Visual Foundations

### Color

The shell is the Bundle suite's neutral greys, and it follows the system's light or dark appearance
unless a person picks one. The values live in `design/look-tokens.json`, which uses the suite's
role names (ink, ink2, ink3, ground, surface, surface2, hairline, cellOutline, onPrimary, accent,
green, amber, red); `test/look-tokens.test.ts` fails when `public/style.css` disagrees with it,
and `test/look-stray.test.ts` fails on any colour outside the tokens. The accent is pink, kept
for selection, focus, unread, links at body size and up, and toggles; never for text under 13px.
A primary button is an ink fill with onPrimary text, a secondary one an outline with ink text,
and a destructive one stays red.

| Role | Dark | Light | Meaning |
|---|---|---|---|
| Ground (`--app-bg`) | `#181818` | `#efefef` | Workspace background |
| Surface (`--app-surface`) | `#282828` | `#ffffff` | Working panels |
| Surface 2 (`--app-elevated`, `--app-soft`) | `#202020` | `#f6f6f6` | Quiet fills |
| Ink, ink2, ink3 (`--app-text`, `--app-muted`, `--app-text-soft`) | `#f1f1f1`, `#b4b4b4`, `#989898` | `#1b1b1b`, `#525252`, `#676767` | Text, secondary text, quiet text and control edges |
| Hairline (`--app-border`) | `#383838` | `#dddddd` | Dividers and card edges |
| Outline (`--app-outline`) | `#888888` | `#a5a5a5` | Secondary button edges, where the label names the control |
| Accent (`--app-accent`) | `#eb84bb` | `#a63864` | Selection, focus, unread, links, toggles |
| Active agent (`--app-agent`, this app's own) | `#38d6c0` | `#07766a` | Ambient live work |
| Warning, plan (`--app-warning`, `--app-plan`) | `#f0b44c` | `#8a5300` | Durable tracked work |
| Success, outcome (`--app-success`, `--app-outcome`) | `#7bc67e` | `#2a7230` | Closed loops and success |
| Danger (`--app-danger`) | `#ff8a7a` | `#b3261e` | Errors and destructive actions |

Shadows and scrims are tokens too (`--app-shadow`, `--app-shadow-popover`, `--app-shadow-overlay`,
`--app-scrim`), built from `--app-shade`.

Project colors remain identity markers, never the only carrier of status.

### Typography

Use one compact workhorse UI family:
`ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI"`.
This is intentional for an Operate surface. Hierarchy comes from disciplined size,
weight, spacing, and tabular numerals—not a decorative display face.

#### Type and spacing tokens

`public/style.css` declares one scale in `:root`. The scale follows the One at a time design; a
token marked leaving below goes once its last rule has moved. **New CSS uses these tokens, not literal sizes**,
and a size that no token fits is a reason to change the scale, not to add a literal.

| Token | Value | Use |
|---|---|---|
| `--fs-count` | 11px | counts |
| `--fs-small` | 12px | hint key caps and count pills |
| `--fs-meta` | 13px | meta lines, table headers |
| `--fs-body` | 14px | body text, table rows |
| `--fs-lead` | 15px | lead lines |
| `--fs-title` | 17px | section and top-bar titles (600), the answer key digit (700) |
| `--fs-unit` | 18px | a display figure's grey units |
| `--fs-ask` | 19px | a session's ask, a plan's waiting step (500) |
| `--fs-field` | 20px | the launcher field |
| `--fs-ask-title` | 26px | an ask's title |
| `--fs-page` | 28px | in-page titles, shares, Dashboard region headers |
| `--fs-queue` | 34px | the queue count |
| `--fs-plan-figure` | 44px | a session's plan figure |
| `--fs-display` | 46px | display figures (500) |
| `--fs-tag`, `--fs-lane` | 11px, 28px (`--fs-lane` is `--fs-page` when the Dashboard is under 900px wide) | leaving: today's tags and Dashboard region headers |
| `--sp-1` … `--sp-6` | 4, 8, 12, 16, 24, 32px | gaps and padding |
| `--sp-6px`, `--sp-10px`, `--sp-14px`, `--sp-18px`, `--sp-22px` | 6, 10, 14, 18, 22px | the steps between. `--sp-6` is 32px and `--sp-6px` is 6px: do not confuse them |
| `--radius-panel`, `--radius-tile`, `--radius-menu`, `--radius-result` | 26, 18, 16, 14px | cards, panels and lists; insets and answer tiles; menus; result rows |
| `--radius-control`, `--radius-key`, `--radius-small`, `--radius-hint` | 12, 11, 10, 7px | controls and rows; answer keys; the logo and tips; hint keys |
| `--radius-lane`, `--radius-seg`, `--radius-field`, `--radius-reply`, `--radius-pill` | 6, 3, 20, 22px, 999px | timeline pills; plan segments; fields; a field beside a tall pill; pills |
| `--radius-card`, `--radius-window` | 12, 16px | leaving: today's cards and windows |
| `--lane-gap` | 56px (40px when the Dashboard is under 900px wide) | space between Dashboard regions |

Region headers sit `--sp-5` above their content, and cards in a region are `--sp-3` apart. The
older `--gap` (16px) stays for the layout it already serves.

Every margin, padding and gap in `public/style.css` is 0, 1px (a hairline offset) or a `--sp-*`
step; every border-radius is a `--radius-*` token, 50% for dots and avatars, or 0 for a square
join; every font-size is a `--fs-*` token. `test/look-shape.test.ts` fails on a raw value. Room that
is not a spacing step (the foot of a page, space beside a close button, the guide sheet's width,
Find's row and chip sizes) is a named layout variable on a 4px multiple, listed under `layout` in
`design/look-tokens.json`.

### Geometry and Depth

- Corners are 8px on controls, 12px on cards and 16px on windows and sheets;
  pills are reserved for short state/count tokens.
- Use precise 1px boundaries and flat neutral layers.
- Shadows carry a small vertical offset and blur. Never use colored halos.
- No gradients.

## Information Architecture

The primary navigation order is:

1. Home
2. Plans
3. Find
4. Agent cards, only while the mesh is on (Agent cards step 1)

Home is the cold-launch view and the one place for asks: the focused action queue
(Needs you) comes first, the opened ask in front beside it, then the lanes that monitor
real current state and truthful local claim history. There is no separate Inbox page.
Find is one list of answers, notes, plans and finished work (UX pass, slice 4, in place of
Notes and History): a row at rest is its type, title, one small extra, project and age, and
expands in place into the full card. Chats are Find's fifth chip, not a page of their own.
The Agent cards holds "Yours", every A2A agent set up on this Mac, built in or added,
in a grid of three, two or one columns by its own width; a card opens that agent's page in the
same tab, under "← Agent cards". The tab never carries a count, and nothing in it is an ask.

At wide widths the project library can collapse to a 72px icon rail. The collapse
state is window-persistent, preserves the prior resizable width, and never changes
the compact masthead used below 1280px.

The ownership grammar is consistent everywhere:

**Waiting on you → With agents → Outcome**

## Home

Home is one page. The first viewport contains, top to bottom:

- **Needs you**, the list of asks: a quiet first line (the heading, the number still
  waiting on you under the current lens and filters, and a **Filter** toggle at its right
  end), then one row per ask, answered asks dimmed at the foot, Later and the other folds
  below;
- the **Working** lane: one card per session with live work, grouped by project, New
  session… at the right end of its heading;
- the **Quiet** lane: one table row per idle, quiet or parked session, with the folds at
  its end;
- the **Plans in progress** lane: one row per active plan with open steps;
- **Just landed**: recent outcomes;
- **Today**: the activity ribbon of local agent-claim history, with explicit empty and
  error states, last on the page.

The filters (All, Decisions, To do, Updates), Sort, Handoffs and Review queue rest out of
sight behind **Filter**; an active filter or a sort other than the saved default keeps them
shown, so nothing that narrows the list is ever out of sight. There are no lane chips, no
session filters and no group-by, and the lane headers carry no count.

**The ask in front** (1280px and wider). The open ask is the card fixed at the right, the
question, one line and its answers (UX slice 1), 640px wide by default. When nothing is
open, the first ask waiting on you comes to the front by itself at the first paint, moving
no focus and scrolling nothing; the person's ✕ or Esc keeps it closed until they open an
ask again, come back to Home, or a new ask arrives when none was waiting. After the ask in
front is resolved, dismissed, snoozed or pinned, the next one comes forward; an answered
ask stays. While an ask is in front, the list and every lane sit in a column beside it;
with nothing in front they use the full width. The ask and the session panel never show
together: opening one closes the other, and closing the panel brings the ask back at once.
While the page is in use (focus rests in the lanes, or the pointer is over the list or the
lanes) the list keeps updating, and an ask waits to come forward until it no longer is, so
nothing narrows under a control in use; an ask that replaces one that just left comes
forward at once, since nothing beside it moves. Keys pressed in the lanes or the session
panel, Esc included, never reach the list's selected ask. Below 1280px
nothing opens by itself: Home is one column, the list with its inline card or phone sheet,
then the lanes.

**One look for Home's sections.** Needs you, Working, Quiet, Plans in progress, Just landed
and Today share one quiet heading and sit on the page itself, edge to edge; only what a
section holds (an ask's row, a session's card) is boxed. Projects with working sessions sit
side by side where there is room. When nothing waits, the list is one line, "Nothing needs
you", with no count chips.

A session card never shows an ask. A session that has asks carries a pink "Asking you · N"
chip, which puts its first waiting ask in front. An ask in the list names its session
("live · branch", or "session ended"). The session panel keeps its Asking you section, so
you can answer while reading that session's transcript.

Every live session is in exactly one place: Working, Quiet or a fold. **Working** holds the
sessions whose state is working (a running host turn included), under a project head (dot,
name, session count, at the group-head size). A card leads with one meta line (state dot,
agent, branch, time since its last call; a long time wraps under the agent and branch
instead of squeezing the branch), then what the session is doing at the lead size,
up to two lines, then its subagents and plan progress. Its first button is **Open**, the
session panel; **Message** follows it. **Quiet** is a compact table: state, session (project
and agent), branch, last caption, since, and the state's main action (Open and Message for an
idle session, Take over and Resume… for a parked one). Each row is one line, ending in an
ellipsis, and when a message reaches the session is in Message's tooltip. The folds follow the
rows (the agent cards moved to the Agent cards tab): Ended (with Earlier sessions inside), Dormant,
Closed projects and Not delivered, shown only with something in them. A lane with nothing
keeps its header and says so in one quiet line; with no session at all, Working shows the
first-run message.

Inside a lane, order is pinned between forced paints, project groups included, and held
through a forced one while the pointer or keyboard focus is in the lane, so a card or row
under the pointer never moves. A session that starts or stops working changes lane on the
next paint.

**Plans in progress** holds every active plan under Home's lens that has an open
step (a row neither done nor na), from the plans already loaded. A row shows the plan's
title (on one line, the whole of it in its tooltip), its project's dot and name with All
projects, a bar of done out of countable steps with the numbers beside it ("7/15"), the
rows waiting on you in pink ("2 need you", only above 0), and when the plan last changed,
with the exact time in its tooltip. The numbers are the ones the Working card's plan bar
and the Plans tab show. Plans with a row waiting on you come first, then the newest change;
the order holds while the pointer or keyboard focus is in the lane, as the session lanes' does. Six
show, then one line, "All plans ›" ("All plans · N more ›" when more qualify), which opens
Plans under the same lens. A row is one link-like control: a click or Enter opens that plan
in Plans, as every other link to a plan does, and it holds no button and never answers. The
lane's header carries no count. Empty, it says "No plan in this view has open steps." and
keeps its place. **Just landed** and the **Today** ribbon follow it as full-width lanes,
their content unchanged.

Keyboard: Tab reaches the list of asks, then each lane in page order. In the list J/K and
the arrow keys move between asks and Enter opens one; in each lane, Plans in progress
included, they move between its cards or rows with one roving tab stop, never into the next
lane, and Enter opens the session panel or the plan. G D is Home; G I focuses the first ask.

The session panel: at 1280px and wider it opens beside Working and Quiet as a split. The
lanes take the left column and reflow to it: Working to the card columns that fit, each
Quiet row on two lines once the lanes are under 900px wide. The panel takes a 360–460px
right column, stays in view under the top bar with its own scroll, and covers nothing.
Opening or closing it keeps the card or row you opened where it was on screen, and closing
gives the lanes their full width back. Below 1280px it opens inline under its card or row.

Every summary is a working entry point into an existing view. Home's lane data never
enters the attention predicate, badge count, or alert system.

Dashboard composition is label-and-data first. Semantic icons, number relationships,
color roles, and chart form carry intent; explanatory subtitles are omitted. Longer
words remain only when they are the work itself (agent synopses and recorded outcomes),
an explicit error state, or assistive text in `aria-label`/tooltips.

## Action Surfaces

An ask at rest is its question, one line of why and its answers:

1. next step (the question);
2. TL;DR, then the links the ask names;
3. receipts, your own answer, and outcome;
4. **Details**: why now / after this, who acts, background, and history;
5. response controls.

The desktop inspector keeps one scrolling context body and a persistent response
footer. At phone widths the same `.nrow-card` remains under its owning row in the
DOM but becomes a full-viewport fixed surface. It has:

- a real close control;
- one primary scroll body;
- a bounded response footer;
- 2–4 direct options;
- each option's detail in full under it, never cut (only the compact session panel keeps **Compare options**);
- secondary snooze/clarify/decline actions behind **More**.

A wide window's inspector is as tall as its content and grows to the window's
margin; when it does not fit, Details scrolls in place before the answers do.
Nothing enters or leaves an answer area on focus alone, so a press never moves
the control under the pointer.

No portal or duplicate action component is permitted.

## Chats

A row's Actions cell holds, in order: **Resume** (the desktop app only), **Copy resume**,
and on a Copilot row in the window that may start sessions, with the driven-sessions switch
on, **Continue here…**. The three are told apart by verb and title: Copy resume copies a
command, Resume opens your terminal, and Continue here… keeps the chat in this window; its
ellipsis says a dialog follows. Claude Code rows get no Continue here…, so a row never carries
a control that is always off. In the wide table the three stay on one line and a row is one
line tall; below 620px they wrap on the row's second line, spaced with `--sp-2`. A control
that cannot act is `aria-disabled` with the reason in its title, so the reason stays
reachable by focus. Main's answer, a refusal or a notice, goes in one quiet line under the
controls.

A chat a session of this app holds (running, parked, or stopped with its session) offers
**Show session** in place of Continue here…, which opens that session's panel on the
Dashboard; Copy resume and Resume are off beside it ("This chat has a session here: use Show
session, then Take over."). While that session runs, the Live cell reads "Live · here" in the
agent color. The session panel of a continued chat says "Continued from a Copilot chat
(1a2b3c4d)", linked to Find's Chats chip.

The **Continue in Agent Inbox** dialog is New session's dialog in miniature: the chat's title
and folder as plain text, the mode (Ask for everything, the default, or Read-only, with New
session's copy), and a required Message with the don't-paste-secrets hint. Continue stays off
until there is a message. After Continue the dialog stays, saying each step of the start, as
New session's does, and Cancel becomes Stop starting; main's own confirmation is the consent.
A refusal shows main's text in the dialog; Cancel in main's confirmation returns to the dialog
with the message kept. Escape and Cancel close it and return focus to the row's control.

## Responsive Contract

- **1280px and wider:** fixed project library; the ask in front at the right, resizable
  (640px by default), the list and the lanes beside it only while an ask is in front;
  with the session panel closed, Working cards three a row
  at 1440px and two at 1280px; an open session panel splits the lanes: lanes left,
  panel right, nothing covered, with one Working card a row beside it up to about
  1485px wide and two above, and each Quiet row on two lines. Plans in progress,
  Just landed and the Today ribbon span the page: a plan row on one line, Just
  landed four across.
- **900–1279px:** compact masthead, inline queue detail, nothing opens by itself;
  two Working cards a row, and the session panel inline under
  its card or Quiet row.
- **620–899px:** stacked regions, one Working card a row, reflowed metadata, and each Quiet row on two lines with no header
  (keyed on the lanes' own width, so also beside an open session panel);
  a plan row on two lines, Just landed two across.
- **Below 620px:** horizontally scrollable navigation preserves every tab and
  count; Home is single-column; a plan row stacks, Just landed is one across.
  The masthead uses three compact rows: identity/settings, tabs, then project
  and agent selectors side by side.
- **440px and below:** full-viewport action card. Verify at 320px, 375px, and
  430px. Project and agent selectors remain side by side rather than adding a
  fourth masthead row.
- **Every width:** the Today ribbon is Home's last lane, as wide as the lanes are (the column
  beside an ask in front on a wide window, the full width otherwise).

Responsive design reflows meaning. It never removes ownership, attention, actions,
outcomes, or global counts.

## Reactive Behavior

The existing two-entry render architecture is part of the design:

- polling enters through `renderIfIdle`;
- human writes enter through `reloadAndPaint` / `forceRender`;
- there is no third render path.

Ambient dashboard counts, badges, rail state, and Live presence may refresh while a
draft protects editable DOM. Drafts, focus, open context, inspector scroll, held
pointers, and trackpad momentum survive polling.

## Accessibility

- Queue rows expose listbox option, selection, and expanded state.
- Keyboard focus uses one roving tab stop.
- Color is always paired with text, glyph, position, or shape.
- Body and secondary text meet WCAG AA in both themes.
- Controls retain visible focus and truthful disabled/refusal states.
- Touch targets in the mobile action footer are at least 44px high.

## Copy and Data Truth

Use Agent Inbox language: ownership, pickup, response, outcome, and next step.
Avoid generic productivity framing.

Current snapshots and historical measures are labelled distinctly. Empty history
renders an honest empty state; it never draws a zero trend. Recorded outcomes include
both items and plan rows, so their total is intentionally broader than Find's
finished items.

Terminal action labels keep the generic word ("Open in Terminal", "Take over in Terminal").
The chosen app (Settings → Terminal, #586) is named in the control's `title` and, when it is not
Terminal, its `aria-label`, and in main's own confirmation, so the truth reaches keyboard and
screen-reader users too.

## Anti-Patterns

- floating controls that cover working content;
- hiding ownership or counts at narrow widths;
- raw internal hashes/status values at title weight;
- full decision cards in a Find row at rest;
- activity presented as human attention;
- multiple competing overview surfaces;
- per-site opacity and `color-mix()` as the primary hierarchy system;
- decorative motion or page-load choreography.
