# Design System

<!-- impeccable:design-system 1 -->

## Direction

Agent Inbox uses a **Live Operations Desk**: a local command center that follows the system appearance (matching light and
dark), organized by ownership and handoff rather than generic productivity analytics.
It refuses equal-weight card grids, vanity metrics, fake AI summaries, decorative
glow, and controls that hide their real effect.

The physical scene is a developer monitoring several terminal agents for long
stretches, often beside dark editor windows. The app follows the system appearance until a
person picks Light or Dark in Settings, and both are complete.

## Product Mode

**Operate.** The interface should disappear into monitoring, deciding, and
reviewing. Familiar controls, keyboard continuity, stable layout, and honest state
outrank novelty.

## Visual Foundations

### Color

The shell is neutral greys: every surface, line and shadow has red, green and blue within 3 of
each other, with no wash or glow. It follows the system's light or dark appearance unless a
person picks Light or Dark. The values live in `design/look-tokens.json`; `test/look-tokens.test.ts`
fails when `public/style.css` disagrees with it, `test/look-stray.test.ts` fails on any colour
outside the tokens, and `test/look-docs.test.ts` fails when a value below differs from the file.
The One at a time design (`docs/superpowers/specs/2026-12-23-one-at-a-time-design.md`, section 5)
sets them, measured from the approved mockup in `design/one-at-a-time/` (`spec.md` sections 1
and 3).

Each colour means one thing:

- **Pink** means only "needs you": the logo, waiting counts, the "Needs you" and "Asking you"
  pills and the waiting plan step; the open-ask rail (release 5) and the dot before "waiting on
  you" (release 6) come later. It is never words and never a card fill. A waiting count is
  `--app-on-mark` on the pink mark in both themes.
- **A project's hue** means that project: lettered discs, working dots and chips, timeline pills
  (drawn as quiet bars), the by-project bar, and a project's 24-hour bars and by-tool steps. It is
  never a plan mark, words, a card fill, a border or a button. Slots 1 to 6 go to projects in
  first-seen order; a seventh or later project is stone with its first letter.
- **Green** means done or landed: done and partly done plan marks, the "Just landed" count and
  ticks, and Find's answer ticks. Done words stay ink.
- **Red** means a real failure: a missing plan step (its ring, dot row and word), the offline Mac,
  an unsent reply and a destructive button's words.
- **The ink steps** carry everything else: focus (a 2px ink ring), selection, links, toggles, live,
  plan and agent marks. Claude Code, Copilot and OpenCode have no hue; their marks are ink steps.

Amber and agent teal are not part of the app. A primary button is an ink fill with onPrimary
words, and a destructive one keeps red words.

| Role | Dark | Light | Use |
|---|---|---|---|
| Page (`--app-bg`) | `#0A0A0A` | `#EFEFEF` | The page, the rail and the top bar |
| Card (`--app-surface`) | `#1A1A1A` | `#FFFFFF` | Cards, panels and lists, one step above the page |
| Inset (`--app-inset`) | `#2A2A2A` | `#F2F2F2` | A second step inside a card |
| Field fill (`--app-field`) | `#0E0E0F` | `#F6F6F6` | A field's recessed fill |
| Raise, hover (`--app-raise`, `--app-hover`) | `#2D2D2D`, `#303030` | `#EBEBEB`, `#E6E6E6` | Chips and tags; a control under the pointer |
| Hairline, second line (`--app-border`, `--app-line2`) | `#2A2A2A`, `#383838` | `#E4E4E4`, `#E8E8E8` | The dividers that stay |
| Edge, field edge (`--app-edge`, `--app-field-edge`) | `#77777A`, `#666669` | `#858585`, `#8A8A8A` | Control edges; a field's 3:1 edge |
| Ink, ink2, ink3 (`--app-text`, `--app-muted`, `--app-text-soft`) | `#F1F1F1`, `#B4B4B4`, `#989898` | `#1B1B1B`, `#525252`, `#676767` | Words, strongest first; focus (`--app-focus`) and links (`--app-link`) are ink |
| Figure unit (`--app-figure-unit`) | `#8A8A8A` | `#707070` | A display figure's grey units |
| Primary, onPrimary (`--app-primary`, `--app-on-primary`) | `#F1F1F1`, `#181818` | `#1B1B1B`, `#FFFFFF` | A primary button |
| Pink mark (`--app-accent-mark`) | `#EB84BB` | `#D0507F` | The logo, waiting counts, the waiting plan step; the open-ask rail from release 5 |
| Pink (`--app-accent`, `--app-attention`) | `#EB84BB` | `#A63864` | The suite's accent, kept for the suite; no rule draws with it |
| Soft pink (`--app-accent-soft`) | `#4F253C` | `#FCDFE9` | The fill of "Needs you" and "Asking you" pills |
| Green (`--app-success`) | `#7BC27E` | `#4D9351` | Done and landed marks |
| Soft green (`--app-success-soft`) | `#1B381C` | `#DBF3DB` | The "Just landed" count |
| Red (`--app-danger`) | `#F55F5E` | `#A91610` | A real failure |
| On a mark (`--app-on-mark`) | `#0C0C0D` | `#0C0C0D` | Words on a pink count |
| Tools (`--app-tool-cc`, `--app-tool-cp`, `--app-tool-oc`) | `#F1F1F1`, `#989898`, `#6E6E71` | `#1B1B1B`, `#525252`, `#858585` | Claude Code, Copilot and OpenCode marks; no rule reads them until the Agents page's by-tool line (release 5) |
| Scrim (`--app-scrim`) | `rgba(0,0,0,.55)` | `rgba(0,0,0,.14)` | Behind a dialog or sheet, with `--app-scrim-filter` |

| Project slot: disc, letter, band | Dark | Light | Use |
|---|---|---|---|
| Teal (`--app-p1`, `--app-p1-letter`, `--app-p1-band`) | `#2CC5C5`, `#0C0C0D`, `#173837` | `#008F90`, `#0C0C0D`, `#D4F6F6` | The first project |
| Orange (`--app-p2`, `--app-p2-letter`, `--app-p2-band`) | `#E49C59`, `#0C0C0D`, `#402D1D` | `#C56604`, `#0C0C0D`, `#FFE6CE` | The second |
| Blue (`--app-p3`, `--app-p3-letter`, `--app-p3-band`) | `#79B1F9`, `#0C0C0D`, `#243345` | `#4C82C6`, `#0C0C0D`, `#DCF1FF` | The third |
| Gold (`--app-p4`, `--app-p4-letter`, `--app-p4-band`) | `#EACB6C`, `#0C0C0D`, `#443C24` | `#A27E00`, `#0C0C0D`, `#FAEECE` | The fourth |
| Sky (`--app-p5`, `--app-p5-letter`, `--app-p5-band`) | `#A3E0EF`, `#0C0C0D`, `#324245` | `#00608B`, `#FFFFFF`, `#C3E7FF` | The fifth |
| Sand (`--app-p6`, `--app-p6-letter`, `--app-p6-band`) | `#F9DEC2`, `#0C0C0D`, `#49423B` | `#90643C`, `#FFFFFF`, `#EDDACA` | The sixth |
| Stone (`--app-p-stone`, `--app-p-stone-letter`, `--app-p-stone-band`) | `#828282`, `#0C0C0D`, `#232323` | `#626262`, `#FFFFFF`, `#EEEEEE` | The seventh and later |

A timeline pill is its project's band with a 1.5px ring and a 4px cap at its start in the full
colour, and its label in ink. The answer tiles, a waiting plan step's answers, the launcher, count
pills, the scope switch, the rail's current page, selected rows, key caps and the logo have
app-only tokens of their own in `design/look-tokens.json`, with the values of
`design/one-at-a-time/spec.md` 3.2 to 3.6.

### Typography

Use one compact workhorse UI family:
`ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI"`.
This is intentional for an Operate surface. Hierarchy comes from disciplined size,
weight, spacing, and tabular numerals—not a decorative display face.

#### Type and spacing tokens

`public/style.css` declares one scale in `:root`. The scale follows the One at a time design. **New CSS uses these tokens, not literal sizes**,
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
| `--sp-1` … `--sp-6` | 4, 8, 12, 16, 24, 32px | gaps and padding |
| `--sp-6px`, `--sp-10px`, `--sp-14px`, `--sp-18px`, `--sp-22px` | 6, 10, 14, 18, 22px | the steps between. `--sp-6` is 32px and `--sp-6px` is 6px: do not confuse them |
| `--radius-panel`, `--radius-tile`, `--radius-menu`, `--radius-result` | 26, 18, 16, 14px | cards, panels and lists; insets and answer tiles; menus; result rows |
| `--radius-control`, `--radius-key`, `--radius-small`, `--radius-hint` | 12, 11, 10, 7px | controls and rows; answer keys; the logo and tips; hint keys |
| `--radius-lane`, `--radius-seg`, `--radius-field`, `--radius-reply`, `--radius-pill` | 6, 3, 20, 22px, 999px | timeline pills; plan segments; fields; a field beside a tall pill; pills |
| `--lane-gap` | 56px (40px when the Dashboard is under 900px wide) | space between Dashboard regions |

Region headers sit `--sp-5` above their content, and cards in a region are `--sp-3` apart. The
older `--gap` (16px) stays for the layout it already serves.

Every margin, padding and gap in `public/style.css` is 0, 1px (a hairline offset) or a `--sp-*`
step; every border-radius is a `--radius-*` token, 50% for dots and avatars, or 0 for a square
join; every font-size is a `--fs-*` token. `test/look-shape.test.ts` fails on a raw value. Room that
is not a spacing step (the foot of a page, the guide sheet's width,
Find's row and chip sizes) is a named layout variable on a 4px multiple, listed under `layout` in
`design/look-tokens.json`.

### Geometry and Depth

- Corners come from the `--radius-*` scale above: panels, cards and lists 26px; insets and
  answer tiles 18; menus 16; result rows 14; controls and rows 12; answer keys 11; the logo and
  tips 10; hint keys 7; timeline pills 6; plan segments 3; fields 20 (22 beside a tall pill);
  pills 999. `50%` stays for discs, dots and round icon buttons, and the guide sheet is square.
- Cards sit one step above the page (`--app-surface` on `--app-bg`) with no hairline and no
  shadow; in light a card keeps a 4.5% ring (`--app-card-ring`). Insets (`--app-inset`) are a
  second step.
- The hairlines that stay are those of `design/one-at-a-time/spec.md` 3.2 and the dividers above
  an ask's foot, above the queue's footer and between a session's facts rows.
- Floating things take one deep soft shadow with a rim: menus, popovers and tips
  `--app-float-sm`, dialogs, the Keys sheet and the launcher `--app-float`, each with `--app-rim`; the guide
  sheet takes `--app-sheet-shadow`. Every scrim is `--app-scrim` with `--app-scrim-filter`. Never
  a coloured glow.
- The selected queue row and the rail's current page are neutral lifted tiles
  (`--app-row-selected`, `--app-rail-current`), never pink.
- Each card has one bright element: the main pill, or on an ask the recommended answer, whose key
  cap is white in dark and near-black in light.
- Fields keep a recessed fill (`--app-field`) and a 3:1 edge (`--app-field-edge`).
- Secondary words step up to ink2 on hover; a destructive button's hover changes its edge, not
  its fill, so red words never sit on a raised grey.
- A plan's progress has six looks, in its bar's segments: done is solid green (`--app-success`);
  partly done a green edge on green stripes (`--app-partly`); needs you the pink mark with a
  centre dot (`--app-accent-mark`, `--app-needs-dot`); to do an empty edge-grey outline
  (`--app-edge`); not needed a thin edge-grey line (`--app-na-line`); missing a red edge on a red
  dot row (`--app-danger`, `--app-missing-dots`), and the step's row says "Missing" in red. A
  step's 16px step mark is a disc: done solid green with a tick, partly done half green
  (`--app-half`), needs you pink in a soft pink ring, missing red dots in a red ring, and any
  other step an empty edge ring.
- No gradient as a surface fill, wash or glow. Only key caps (`--app-key`, `--app-key-rec`,
  `--app-hint`), the logo (`--app-logo-shine`) and the rail badge (`--app-badge-shine`) shine.
  Drawn mark patterns are marks, not shading, and stay: the hatched quiet tail (`--app-hatch`),
  partly done marks (`--app-partly`, `--app-half`), a missing step's dot row
  (`--app-missing-dots`), the needs dot (`--app-needs-dot`) and the not-needed line
  (`--app-na-line`). Two more drawn shapes are not shading either: the Settings switch draws its
  knob as a hard-edged disc, and a search field draws its clear button's cross with a mask in ink3
  (the system's own button under forced colours).

## Information Architecture

The frame is the same on every page and at every width: a 64 px rail down the left (220 px while names show), a
60 px top bar across the page, and a 48 px slot along the bottom. The window keeps its own
scroll; the rail and the slot stay where they are, and the bar sticks to the top of the window.

The rail runs, from top to bottom:

1. The logo.
2. The places, as icons named on hover and focus: Home, Plans, Agents, Find, and Agent cards
   only while the mesh is on (Agent cards step 1). Home carries its pink count of the asks that
   need you, Find a grey count of unread notes, and Plans and Agents no count.
3. The projects, as letters in one list that scrolls on its own when there are more than fit. A
   project is a disc with the first letter of its name. When another project in the rail starts
   with the same letter, each of them shows a second character, the next letter or digit of its
   name (cellar and cottage read "ce" and "co"); archive one and the other goes back to one
   letter. A project's count of waiting asks is grey. A tip beside the rail shows the name and the
   count on hover and focus. Choosing a project filters the page; the chip in the top bar names
   it, and its × shows every project again. A project with a picture (release 7: one found in its
   git folder, or one chosen in Settings → Projects) draws it in place of the letters, in the rail
   and in the chip, as a rounded square on a light tile that stays light in both themes, so a dark
   picture still shows; it has no colour ring and takes no colour slot. A picture that fails to
   load draws the letters. Lanes, the timeline, Find and the launcher keep the coloured disc.
4. Archived, one icon with the number of archived projects. It opens the archived projects in the
   launcher, where Enter looks at one and ⌘Enter or Reopen brings it back.
5. At the foot, Show names (it widens the rail with every name drawn, until Hide names, [ or
   General's switch closes it), Keys (the keyboard shortcuts, with Show keys in their sheet) and Settings.
   While the names are hidden, a mouse or pen resting on the rail below the logo for 300 ms pops it out:
   the same 220 px rail with every name, drawn over the page with a shadow, so the page does not move.
   It goes 300 ms after the pointer leaves, on Escape and on a press in it; touch and focus never open it,
   nor does Settings.

The top bar has three cells: the title group (the page's name, the project chip while a project
is chosen, and the agent menu), the "Go to or do anything" button that opens the launcher (⌘K,
Ctrl K or /), and the notices on the right. In another Mac's view, the title names that Mac's
Inbox in place of the page's name. The bottom slot holds the strip on every page: "N working",
one item for each working session and each quiet one that is asking you, "+N working" for the
working ones that do not fit, then "N quiet", sessions on an older build and any Mac that is offline. Its
count and "+N working" open Agents; an item opens its session's page.

Home is the cold-launch view and the one place for asks: the focused action queue
(Needs you) comes first, the opened ask in front beside it, then the lanes that monitor
real current state and truthful local claim history. There is no separate Inbox page.
Find is one list of answers, notes, plans and finished work (UX pass, slice 4, in place of
Notes and History): a row at rest is its type, title, one small extra, project and age, and
expands in place into the full card. Chats are Find's fifth chip, not a page of their own.
The Agent cards holds "Yours", every A2A agent set up on this Mac, built in or added,
in a grid of three, two or one columns by its own width; a card opens that agent's page in the
same tab, under "← Agent cards". The tab never carries a count, and nothing in it is an ask.

The ownership grammar is consistent everywhere:

**Waiting on you → With agents → Outcome**

## Home

Home is one page. The first viewport contains, top to bottom:

- **Needs you**: the ask in front and, at its right, the queue: a head with the number waiting on you and **Priority**, one line per waiting ask, then the footer lines (With the agent, Later and the other folds, each with its count);
- **Agents, last 30 minutes**, under the ask: each session that worked or waited in the last half hour as a lane of pills, as on Agents; it gets smaller as the ask gets taller (the 24-hour band goes, then the live line, then the quiet lanes fold beside its title, then it is one line) and goes when there is no room, so Home never scrolls while an ask waits;
- the **Working** lane: one card per session with live work, grouped by project, New
  session… at the right end of its heading;
- the **Quiet** lane: one table row per idle, quiet or parked session, with the folds at
  its end;
- **Just landed**: recent outcomes.

**Agents** is its own place: a head with the page's name, a lead such as "3 working, 2 quiet on
This Mac" and a Period control (24 hours, 7 days, 30 days),
then the last 30 minutes as a timeline (one lane per session, its claims as pills with quiet
tails, a pink rail for each open ask, and marks for hand-overs, answers and messages),
three tiles (Agent time, Tokens and Sessions now) with charts over the Period, and agent time by project and by tool,
then Working and Quiet, the same lanes Home shows, then **Today**, the activity ribbon of local
agent-claim history, with explicit empty and error states, last on the page. Everything on
Agents follows the project and agent lens.

**Priority**, at the head's right, opens one panel of radios: Order (Priority, Newest, Oldest) and Show (All, Decisions, To do, Updates), one choice each, applied at once. The button names the order and any kind shown, so nothing that narrows the queue is out of sight; Esc, a press outside or Tab out closes it. Handoffs are the With the agent fold; Home has no Review queue. There are no lane chips, no session filters and no group-by, and the lane headers carry no count.

Release 6 removed the Handoffs and Review queue dialogs. Home is the review queue, one ask at a time; its With the agent fold holds what waits on an agent; Just landed shows the latest four outcomes and Find the rest. The launcher's With the agent and Priority reach the fold and the Priority menu from any page.

**The ask in front.** While any ask waits, one is in front, at every width: the first waiting ask at the first paint, kept through polls; when it is answered, dismissed, snoozed or pinned, the next one comes forward in its place, and an answered ask moves to With the agent. There is no ✕, and Esc never closes it. J, K, T, a queue line, a footer line or a link to an ask brings another forward, with focus on its title; only such a change fades in, briefly, and not at all with reduced motion, and a press on its answers in its first 400 ms is ignored, so a double-click never answers the next ask unread. The card is 720px wide beside the 280px queue, as tall as the tallest waiting ask up to the free height, set on entering Home, on resize and when calm Home gains an ask, never on a poll or an answer; a longer ask scrolls in its middle (detail, links and Details), so Home never scrolls. While anything waits the lanes are hidden: Home is the ask and its queue. A session opens as its own page in Agents, so the ask in front and a session never show together. While the page is in use (focus rests in the lanes, or the pointer is over the queue or the lanes) the queue keeps its lines, and calm Home takes an ask in front only once it is not, so nothing moves under a control in use. Keys pressed in the lanes or on a session's page, Esc included, never reach the ask in front.

**Undo.** Every way of handling an ask waits 5 seconds before it is sent: an answer, Resolve, Dismiss, a snooze, Pin, "I've done my part", a plan row's answer, and "I'll take a while" when the Later section is on. The ask leaves the queue, its folds, the counts and the rail at once, the next ask comes forward, and one line at the foot of the window names the newest with **Undo**; Undo, Z or ⌘Z within those seconds sends nothing and, on Home, brings the ask back in front with its draft. Once it is sent, the answered ask shows in its fold. Holds stack, and each sends at its own time; hiding or closing the window sends them; a second step of one plan answered in the same 5 seconds waits behind the first, so closing the window can leave it unsent, and the step is still waiting when the window opens again. Notes, messages, Retry, Change answer and "Not done after all" are sent at once. Calm Home keeps the line's room at its foot. The Dock badge still counts a held ask, since the server counts it, until it is sent.

**One look for Home's sections.** Needs you, Working, Quiet and Just landed
share one quiet heading and sit on the page itself, edge to edge; only what a
section holds (an ask's row, a session's card) is boxed. Projects with working sessions sit
side by side where there is room. When nothing waits, Home is calm: "Nothing needs you", one lead line, the folds, the timeline at full size with the last 24 hours on This Mac under it, then Working, Quiet and Just landed; calm Home may scroll.

A session card never shows an ask. A session that has asks carries a pink "Asking you · N"
chip, which puts its first waiting ask in front. A queue line is the ask's disc, title and age; everything else about it is on its card. The session page keeps its Asking you section, so
you can answer while reading that session's transcript.

Every live session is in exactly one place: Working, Quiet or a fold. **Working** holds the
sessions whose state is working (a running host turn included), under a project head (dot,
name, session count, at the group-head size). A card leads with one meta line (state dot,
agent, branch, time since its last call; a long time wraps under the agent and branch
instead of squeezing the branch), then what the session is doing at the lead size,
up to two lines, then its subagents and plan progress. Its first button is **Open**, the
session's page; **Message** follows it. **Quiet** is a compact table: state, session (project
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

**Agents, last 30 minutes** follows Home's lens and draws a lane per session, its name in a 150 px column (194 in All), the front ask's session in ink. A lane with an open or answered ask is 6 px taller, so nothing jumps on an answer. Its stage is chosen from the room the ask leaves: Full with the last 24 hours (This Mac only), Full with the live line, Full, Tight (quiet lanes folded beside the title), one line, or gone; at 1180px or narrower it starts at one line. A poll never brings back the band, the live line or a looser stage (a new lane still adds its row); coming back to Home, a resize or calm Home gaining an ask may. Its quiet line opens Agents. A mouse over a pill or an open ask's rail opens the same card as on Agents. **Just landed** follows it on calm Home as a full-width lane, its content unchanged.

Keyboard: Tab goes Priority, the queue's front line, the card, the footer lines, then the timeline's quiet line, then each lane in page order. J/K and the arrow keys bring the next or the previous ask forward, stopping at the ends, and T the first; Enter on a line brings its ask forward, and Enter on the card does nothing. In the reply field Enter sends and Shift-Enter makes a new line. Space on an answer opens Details, M opens More, N adds a note, S snoozes for 4 hours and P pins; Esc closes Priority, then More, then Details, never the ask. A guest's E, X, S and P do nothing. In each lane they move between its cards or rows with one roving tab stop, never into the next
lane, and Enter opens the session's page. G L opens Agents. G D is Home; G I
focuses the first ask.

The session page: a session opens as a page in Agents, in place of the Agents page, and the
rail marks Agents. Its head row holds a back button that names the page it returns to, the
project and branch, and at the right Copy attach command and "…", which holds the session's
other actions. The heading is the session's task, on one line. Below, two columns: the asks,
the message box and the transcript on the left; the plan, a short facts list, outcomes and
links on the right; one column at 1180px and narrower.
Under the facts, the session's last 30 minutes: its lane, a waiting line while it asks you, and a log
of its claims, asks, answers, hand-overs and messages, newest first, which Tab reaches. The back
button and Esc return to the page it was opened from, scrolled where it was, with focus on what
opened it. The page reads every session, whatever the lens.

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

On Home the ask in front is the same `.nrow-card`, kept inside its queue line, at every
width; there is no phone sheet and no close control. It has:

- a meta line with its place ("2 of 9") and the title as its heading;
- one scroll body in its middle: detail, links and Details;
- 2 to 4 direct options, each showing its detail's first sentence, the whole of it in Details;
- the reply field;
- a foot with **Details** and **More**: Not now 4h, Tomorrow, Next week, Pin, Needs
  clarification, Decline, Add a note, I'll take a while, Resolve, Dismiss and Show on Agents.
  A hand-off or a task step leads its answers with **I’ve done my part**.

Elsewhere (Plans, Find, a session's page) each option's detail shows in full under it, never
cut (only the compact session page keeps **Compare options**).

Home's card is as tall as the tallest waiting ask, capped by the free height; an ask that does not fit scrolls in its middle, and its answers stay in view.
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
**Show session** in place of Continue here…, which opens that session's page; Copy resume and
Resume are off beside it ("This chat has a session here: use Show session, then Take over."). While that session runs, the Live cell reads "Live · here" in
ink2. The session page of a continued chat says "Continued from a Copilot chat
(1a2b3c4d)", linked to Find's Chats chip.

The **Continue in Agent Inbox** dialog is New session's dialog in miniature: the chat's title
and folder as plain text, the mode (Ask for everything, the default, or Read-only, with New
session's copy), and a required Message with the don't-paste-secrets hint. Continue stays off
until there is a message. After Continue the dialog stays, saying each step of the start, as
New session's does, and Cancel becomes Stop starting; main's own confirmation is the consent.
A refusal shows main's text in the dialog; Cancel in main's confirmation returns to the dialog
with the message kept. Escape and Cancel close it and return focus to the row's control.

## Responsive Contract

- **Every width:** the same frame. The rail stays a 64 px column of icons and letters down the
  left, or 220 px while names show (a window under 540 px draws it at 64 px and keeps the choice; the
  pointer's pop-out covers the page, so it opens at every width), and
  the slot stays 48 px along the bottom; only the top bar changes. Beside the open rail the bar keeps
  the 1180 band's tighter spacing and narrower field at every width. There is no phone
  layout: a narrow window keeps the side rail.
- **1280px and wider:** the page keeps 32px sides; the ask in front, 720px, and the 280px queue at its right, centred together; with nothing waiting, the lanes, Working cards three a row at 1440px and two at 1280px. Just landed
  spans the page, four across.
- **1180px and narrower:** the top bar tightens: smaller sides and gaps, a 300px launcher button,
  and notices of at most 240px.
- **1180px and narrower, Home:** one line above the ask in front ("8 in the queue · J next · K back"), the card up to 760px wide; the queue's lines stay for J, K and T but are not drawn, and its footer lines sit under the card.
- **900 to 1279px:** the page keeps 16px sides; two Working cards a row.
- **Below 900px:** the top bar takes two rows, 100px in all: the title group and the notices on
  the first, the launcher button at full width on the second.
- **620 to 899px:** stacked regions, one Working card a row, reflowed metadata, and each Quiet row on two lines with no header
  (keyed on the lanes' own width);
  Just landed two across.
- **Below 620px:** Home is single-column; Just landed is one across.
- **440px and below:** no phone sheet: the ask in front keeps its column. Verify at 320px, 375px, and 430px.
- **Every width:** the Today ribbon is the last lane on Agents, as wide as the page.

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
- Green always has a tick or a word, pink a count, words or a dot, and a project's hue its name.
- Under forced colours, cards, insets, menus and floating panels keep a 1px outline in `CanvasText`,
  the Mac switch and the offline page's button in `ButtonBorder`, because the system removes the
  fills and shadows that draw their edges; the Settings switch falls back to the system checkbox,
  and focus rings take `Highlight`.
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

The live picture draws only the records the One at a time design names (section 5, The live
picture): session cards (`GET /api/activity`), claims (`GET /api/activity/history`, the
`activity_spans` table), asks and done notes (`/api/items`, `/api/boards`), messages
(`/api/messages`) and tokens (`/api/usage`). It adds no record, column, route or server change of
its own.

## Anti-Patterns

- floating controls that cover working content;
- hiding ownership or counts at narrow widths;
- raw internal hashes/status values at title weight;
- full decision cards in a Find row at rest;
- activity presented as human attention;
- multiple competing overview surfaces;
- per-site opacity and `color-mix()` as the primary hierarchy system;
- decorative motion or page-load choreography.
