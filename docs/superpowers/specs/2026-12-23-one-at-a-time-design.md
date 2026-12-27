# Design: One at a time, with colour, a live picture and depth

Status: the written design for the approved look; nothing is built. The look was worked out in rounds, each a mockup shown to the owner. Round 5 was plain, round 6 (approved) added colour, a live picture and depth, and round 7 redrew the live picture with data shaped like the owner's real records. The specification is the round-6 mockup with all three layers on, its measured specification, notes and final pictures, and the focus notes for the launcher's ranking. Release 1 copies them into `design/one-at-a-time/` (`index.html`, `spec.md`, `notes.md`, `shots/`, `focus-notes.md`) and heads `spec.md` and `notes.md` with a line saying they describe round 6 as a change from round 5. Below, spec.md means that copy. The round-7 mockup stays outside the repository. This document states its rules, and `2026-12-23-one-at-a-time-live-picture.md`, the file beside this one, its sizes and wordings. Where this document and those files differ, this document wins. Section 9 lists where the built app will differ from the mockups.

It supersedes the specs `2026-11-04-agents-home-design.md`, `2026-11-13-dashboard-lanes-design.md` and `2026-12-15-dashboard-hours-tokens-design.md` (in `docs/superpowers/specs/`) where they differ. Release 5 updates the code comments citing them. **Owner** marks the owner's decisions; the rest is **our call**.

## 1. Intent and why

The owner asked for "effectively a full rework" of the look and of how the app works: "There's just something really crowded about it", "I want shortcuts to work really nicely", and "a unified search bar like a command k". Of round 5 they said "generally much better but still seems... boring?". Of round 6 the owner said "Yes, keep all three", and chose to have it written up and built in four stages, seeing real screens before each release.

## 2. Goals, non-goals, anti-goals

**Goals.** The owner handles one ask at a time. Each colour has one meaning. A live picture shows what each agent has been doing. Command-K reaches everything. Keys are few and safe, and all are listed in one place.

**Non-goals.** The design adds no records or routes; the live picture draws what the app already keeps. It adds no font, changes nothing agents send, and does not move the Mac switch.

**Anti-goals.** Never: an answer sent by a stray Enter or Space; a layout jump; a hue with two meanings, or pink on something that does not need the person; an invented number or stretch of work; a screen half old and half new; a switch between old and new looks; a view left behind; calm bought by hiding counts, ownership or failures.

## 3. Constraints

- **No hidden settings** (owner): no "new look" switch, so each release changes the app for everyone.
- **Review first** (owner): real screens approved before each visible release is cut.
- **No weird jitters** (owner): nothing jumps on an answer, the 3-second poll, or between screens.
- **Real data only**: every pill, rail, figure and bar is computed from a named record; where the app does not know something, the picture says less.
- **Four views.** This Mac is this Mac's page. The other Mac's view is that Mac's own page in a sealed view over the local page (`electron/hub-view.cjs`), changing only when that Mac updates. All is this Mac's page merging both Macs (`public/all-view.js`). A guest's view is an owner's page limited to shared projects, where a guest writes only replies, notes and "I've done my part" (`public/guest-view.js`).
- **Contrast**: text 4.5 to 1, marks 3 to 1, both themes, with the decorative exceptions section 9 names; colour never alone.
- **Proof and code**: one obvious path per job (owner); clicks and keys proven with real input events, never `element.click()`; two render paths only (`renderIfIdle`, `forceRender`); drafts and focus survive a poll.

## 4. Approaches considered

- **Calm shell** keeps today's sidebar and list without the boxes. Least to relearn, but the crowding is structural.
- **One at a time** shows one large ask, the queue as quiet lines beside it, and a narrow rail. Calmest, and a large rebuild.
- **Command first** makes one top bar the address and launcher, so places are hard to find without typing.

**Picked (owner): One at a time**, "but it still looks awfully dreary ... more life, more color"; then "happy with pink and teal, but don't love the gradients everywhere"; then "Yes, keep all three".

Of the release orders considered, the first draft's (colour, then launcher, keys and pages, the shell late) left new parts in the old frame for six releases. One big release cannot be reviewed from pictures or undone in parts. The order picked changes the whole look at once, builds the frame, then re-lays one page at a time.

## 5. What was decided

**Terms.** A *PR* is a GitHub pull request. A *claim* is the task an agent names in its Agent Inbox `status` call, kept as a *span* in `activity_spans`. The timeline gives each session a *lane* and each claim a *pill*, solid (not hatched) while the agent shows signs of life, then a hatched *quiet tail*; a pink *rail* runs from an open ask to now. A *subagent hold* keeps a claim open while helpers run; the app's hooks raise a *hook backstop ask* when a host waits on the owner without an ask. The *ink steps* ink, ink2 and ink3 are the neutral text colours, strongest first; *onPrimary* is for words on the primary fill. Home's timeline *stages* are Full, Tight, the one-line form and Gone. *The mesh* is the agent-to-agent network shown in *Agent cards*. *Release 0's tool* is its proof script. CSS, DOM and SVG mean styles, elements and vector drawings.

### Layout (owner: One at a time; sizes our call)

- **Rail**, 64 px, fixed: logo; Home with the waiting count; Plans; Agents; Find; Agent cards while the mesh is on; project marks with grey counts of their waiting asks (until release 8 a mark filters to its project, as a sidebar project does today), scrolling between the pinned places and the foot (Keys, Settings), ended by "Archived (N)" while a project is archived.
- **Top bar**, 60 px: the title, 17 / 600 ("studio's Inbox" in the other Mac's view, written by `public/hub-mode.js`), the launcher field "Go to or do anything ⌘K", a status slot.
- **Home**: the ask in front, large; beside it the queue, headed by its count ("8", a pink dot, "waiting on you"), one line per ask (mark, title, age; a studio chip only in All), scrolling in its own box under one Priority menu for order and kinds (today's Filter and Sort). Below it come the folds Later, With the agent and new notes, and a line for an answer that failed to send. Under both, the timeline "Agents, last 30 minutes".
- **Agents strip**, 48 px, along every page's foot: working sessions, "asking you" in pink, the quiet count.
- **Calm Home**: "Nothing needs you", the timeline, then Working, Quiet and Just landed.

### The Mac switch (our call)

The switch stays a slim strip above the page, drawn by this Mac's page (`public/hub-strip.js`) in the 36 px inset that `electron/hub-view.cjs` leaves. Release 1 restyles it at the same height (`HUB_STRIP_HEIGHT`): the rail's ground with a 1 px hairline below, the scope switch (spec.md 3.3) cut to 28 px with a 22 px chosen part (radius 10 and 7), and an offline Mac shown by a red ring mark and words. It cannot move to the top bar. The other Mac's page is a sealed view whose only bridge is `agentInboxDesk` (`electron/remote-preload.cjs`), so a shared switch would need a new privileged bridge.

### Pages (our call)

Plans (each row shows its steps in order, named); a plan (its waiting row answerable with 1-3; Stalled and the plan notice stay as one line); Agents (the timeline, stat tiles, agent time by project and by tool, then Working, Quiet and Today, over 24 h, 7 d or 30 d; never money); a session as a page, with its own lane and log; Find; a project (asks, plans, sessions, Just landed, agent time with a 24-hour picture, "New session…"); Agent cards; Settings as one page with a group index and Guide links. Guides and Logs stay a right-hand sheet.

### Launcher (owner asked; contents our call)

⌘K, Ctrl-K or `/` opens it on every page, in the top layer over every dialog, the native New session and Continue dialogs included; leaving one with typed text asks first. It reaches projects, asks, plans, sessions, chats, notes, answers, every setting by label, guides, agent filters, agent cards and every action (the mockup's 92), matching the fields today's search matches (`public/search-index.js`). Results group by kind, 6 a group, ending "All N results in Find"; ask and project rows show the project's disc. Empty, it offers four Do next tiles (suggested actions), three with small live pictures, and recent places. A setting opens at its control. The focus notes set the ranking.

- **This Mac** and **All**: this Mac's records (both Macs' in All), all this Mac's Settings, and the Mac choices, since this page holds the switch.
- **The other Mac's view**: that Mac's records and the Settings groups its page shows there (General, Inbox, Drive: `HUB_SETTINGS_GROUPS`). No Mac choices, since that page has no bridge to the switch.
- **A guest's view**: the shared projects, and only a guest's actions (nothing in `GUEST_HIDDEN`).
- **Archived projects (N)**: a group shown only while one exists, each with Peek (look without reopening) and Reopen (not for guests); the rail's "Archived (N)" opens it.

### Keys (our call)

- **Stay:** F, ?, ⌘K and /, the G keys, J/K and arrows, R, 1-4, E, X, Esc, Tab, ⌘, and ⌫ on a project.
- **Change:** Enter on the ask card does nothing (it answers only on a tabbed-to tile showing ↵). In the ask's reply field Enter sends and Shift-Enter makes a new line, never during text composition; other editors keep ⌘Enter. T goes back to the first ask; S and P act on the ask in front; G L opens Agents; Esc closes one layer: an open menu, the launcher, the Keys sheet, a dialog, the guide sheet, Details, then a session's or project's page, back to where it was opened.
- **New:** Space opens Details, M opens More, N adds a note, and Z or ⌘Z undoes, outside text fields only (in a field ⌘Z stays the field's undo).
- **Gone:** the two-letter jump codes go (F shows key caps only), and so do the Review queue and Handoffs dialogs, since Home is now the review queue.

Each surface's keys ship with it, rows in the Keys sheet included; release 9 finishes the sheet. Timeline pills are not in the tab order; a session page's log carries the same facts for keys and screen readers.

### Undo (our call, flagged for the owner)

Every answer and every other way of handling an ask (E, X, S, P, the More items) is held 5 seconds before it is sent or applied, as starred answers and dismissals are today (`createStagedSend` in `public/star.js`). Z or the Undo line cancels it with no request made. The held ask leaves the queue at once, polls included, and its rail leaves the timeline; Undo puts both back. The hold is flushed when the page hides or closes (`initStagedFlush`). An agent hears the answer up to 5 seconds later. The Undo line is a 44 px primary-fill pill with 14 px onPrimary words and a 32 px Undo button carrying Z, with the float-sm shadow.

Undo does not cover an answer the agent has picked up: before pickup today's "Change answer" works, after it the card says it "can no longer be withdrawn" (`undoRefusal`). Notes and messages are not held.

In All the hold runs in this page, then the write goes to the Mac holding the record (`ALL_WRITES`). If it is unreachable, today's words say so and the draft is kept. The other Mac's view offers Undo once that Mac runs release 6; before that only starred answers and dismissals are held. A guest's view offers it for replies and "I've done my part" once the owner's Mac runs release 6; after the hold a reply keeps "Change answer" until pickup, and "I've done my part" has no way back.

### Look (owner: round 6 with all three layers; values our call, from spec.md)

**One meaning per colour:**

| Colour | Means | Carried by | Never |
|---|---|---|---|
| Pink | Only "needs you" | logo, waiting counts, "Needs you" and "Asking you" pills, the waiting plan step, the open-ask rail, the dot before "waiting on you" | text, a card fill |
| Project hue | That project | lettered discs, working dots and chips, timeline pills (as quiet bars), the by-project bar, a project's 24-hour bars and by-tool steps, launcher tile pictures | plan segments or step marks, text, a card fill, border or button |
| Green | Done or landed | done and partly-done plan marks, soft end pills, the "Just landed" count and ticks, Find's answer ticks | words (done words stay ink), a card fill |
| Red | A real failure | a missing plan step (ring, dot row, its word), the offline Mac, unsent replies, a destructive button's words | a project or tool |
| Ink steps | Everything else: focus (a 2 px ink ring), selection, links, toggles, live, plan, agent, the by-tool bar | words and marks | |

Tools (Claude Code, Copilot, OpenCode) have no hue: their marks are ink3 shapes. Amber and agent teal leave the app. Today's green words (the complete badge, picked-up, outcome and handled marks, fenced code's success status) become ink, with a green tick or dot where the meaning needs a mark.

**Neutral base with depth** (owner): every surface, line and shadow is a neutral grey (red, green and blue within 3), with no wash, fade or glow. Cards sit one step above a near-black page with no hairline or shadow (light cards keep a 4.5% ring); insets a second step. The hairlines that stay are spec.md 3.2's and the dividers above the ask's foot, above the queue's footer and between a session's facts rows. Floating things take one deep soft shadow with a rim; only key caps, the logo and the rail badge shine. Each card has one bright element: the 44 px main pill, or on an ask the recommended answer, whose key cap is white in dark and near-black in light. Fields keep a recessed fill and a 3:1 edge. The launcher and Keys sheet are frosted panels over a blurred scrim; the chosen Do next tile is white and lifted.

Roles (dark / light):

| Role | Dark | Light |
|---|---|---|
| Page and rail, card, inset | #0A0A0A, #1A1A1A, #2A2A2A | #EFEFEF, #FFFFFF, #F2F2F2 |
| Field fill, raise, hover | #0E0E0F, #2D2D2D, #303030 | #F6F6F6, #EBEBEB, #E6E6E6 |
| Hairline, second line, edge, field edge | #2A2A2A, #383838, #77777A, #666669 | #E4E4E4, #E8E8E8, #858585, #8A8A8A |
| Ink, ink2, ink3, figure unit | #F1F1F1, #B4B4B4, #989898, #8A8A8A | #1B1B1B, #525252, #676767, #707070 |
| Primary fill, onPrimary | #F1F1F1, #181818 | #1B1B1B, #FFFFFF |
| Pink mark, rail hover, soft | #EB84BB, #EB84BB, #4F253C | #D0507F, #A63864, #FCDFE9 |
| Green mark, soft | #7BC27E, #1B381C | #4D9351, #DBF3DB |
| Red | #F55F5E | #A91610 |
| Tool steps (Claude Code, Copilot, OpenCode) | #F1F1F1, #989898, #6E6E71 | #1B1B1B, #525252, #858585 |
| Recommended tile, hover, hover edge | #3A3A3A, #404040, #4A4A4A | #FFFFFF, #FAFAFA, #C2C2C2 |
| Plain answer tile, hover, hover edge | #2A2A2A, #303030, #444444 | #F2F2F2, #EBEBEB, #C4C4C4 |
| Answers in a waiting plan step | #303033, hover #363639; recommended #414144, hover #454548 | #E8E8E8, hover #E2E2E2; recommended white |
| Launcher panel; tile, hover; chosen row | rgba(30,30,30,.74); #262626, #2E2E2E; #2C2C2C | rgba(247,247,247,.80); #E8E8E8, #E2E2E2; #FFFFFF |
| Count pill | #2D2D2D, ink2 | #FFFFFF, ink2 |
| Scrim, shade | rgba(0,0,0,.55) | rgba(0,0,0,.14) |

Shadows, rims, key-cap gradients, the logo and badge shine, the rail's current page, the selected queue row and the scope switch take spec.md 3.2 to 3.6 exactly. Other sizes (rail buttons 40 px with 20 px icons, the top search 380 by 36, toggles 40 by 24, other fields 40 px at radius 20, the ask card 720 wide, the queue 280, the strip's chips) come from the mockup's CSS.

| Project slot | Dark disc and mark | Light disc and mark | Disc letter contrast, dark; light (#0C0C0D unless it says white, #FFFFFF) |
|---|---|---|---|
| Teal | #2CC5C5 | #008F90 | 9.22; 4.96 |
| Orange | #E49C59 | #C56604 | 8.56; 4.91 |
| Blue | #79B1F9 | #4C82C6 | 8.82; 4.95 |
| Gold | #EACB6C | #A27E00 | 12.34; 5.14 |
| Sky | #A3E0EF | #00608B | 13.47; 6.89, white |
| Sand | #F9DEC2 | #90643C | 15.13; 5.15, white |
| Stone, seventh and later | #828282 | #626262 | 5.09; 6.10, white |

A project page's by-tool bar uses three lightness steps of the project's hue, tied to the tool (spec.md 1.4).

**Choice B, decided: colours for more than three projects.** On 2026-12-25 the owner wrote: "we can have more colors overall they just can't be so overbearing". Round 8 drew three versions with pictures, and the same day the owner chose "Six colours, quiet bars, no purple": teal, orange and blue stay first, gold, sky and sand join as the fourth to sixth, a seventh or later project is stone with its first letter, with no seventh hue and no sharing, and long bars become quiet bars. Round 8 drew the light values of gold, sky and sand dark and earthy (a bronze, a deep sky and a brown), so a further pass drew the light values again, and the same day the owner chose "Use the new light colours" from its pictures: a mustard gold, a clearer deep sky and a caramel in place of the brown; stone keeps round 8's grey. A pale sky or a pale sand cannot hold 3 to 1 on a light page, so those two stay deep with a white letter; the owner was told this, that the gain is modest, and that the new gold sits close to the orange. **Who gets which slot** (our call): slots 1 to 6 go to projects in a stable first-seen order within the last 30 days, so a project never changes colour while it is on screen, and a project past the sixth is stone. What a closed project and a first run with no history get is the builder's call.

**Quiet bars** (values our call, from round 8 and the further light pass). A timeline pill, a stone one too, is a band of its project's colour, in dark at 42% of its OKLCH lightness and 32% of its chroma, in light at lightness .95 and 35% of its chroma (except that in light sky's band is the fixed #C3E7FF and sand's #EDDACA wherever a band is drawn, because at .95 they sat on the blue's and the orange's bands), with a 1.5 px inner ring and a 4 px cap at its start in the full colour (2.5 px on hover) and its label in ink, 500. The legend's Working swatch matches. A project page's hour bars take the band with a 2 px top cap (light adds a 1 px ring), the current hour solid; in dark its by-tool steps are L .76, .65 and .55 at 60% of the hue's chroma, and in light they stay as above, except for gold, sky and sand, whose light steps are fixed inside what a screen can show, darkest first: gold #785C00, #8D6D00, #A27E00; sky #004261, #006591, #008AC4; sand #5A3204, #7E532A, #A3754D; stone takes the approved three's lightness steps as greys. Home's Last 24 hours band is, in dark, the colour at .10 less lightness, held between .62 and .80, and half its chroma, the current hour full; in light it stays solid. Discs, dots, chips, the strip, launcher tile pictures and the by-project bar stay solid, its "N others" block in stone. In dark, labels keep 8.72 to 13.97 on the band, and in light 12.70 to 15.02.

- **Project marks**: a disc in the project's hue with one letter (#0C0C0D in dark, and in light on teal, orange, blue and gold; white in light on sky, sand and stone), as the mockup draws. A hash alone cannot give three projects three hues, so the page keeps today's stored map (`assignedHue` in `public/colors.js`, local storage, a new key), filled by the slot rule. This Mac and All share one map; the other Mac's view and a guest's view keep their own. `PROJECT_HUES`, `overrideHue` (no caller), `projectMonogram` and `RESERVED_HUE` go.
- **Plan progress is a status picture** in step order everywhere (Plans, Find, a plan, a session, a project, the launcher): done, partly done (today's "In progress"), needs you, to do, not needed, and missing with the red word "Missing" (spec.md 1.4 and 4.8). `planStepStates` in `public/lanes.js`, which today skips `na` and folds `missing` into to do, keeps `na` in step order as not needed (still uncounted) and `missing` as its own state; its counts and `planBarLabel` follow. A step someone else sees to (`others`, shared projects) takes the to-do mark with today's "waits on" words.
- **Waiting count**: #0C0C0D on pink in both themes (7.96 dark, 4.78 light), never pink text. "Just landed" has a soft green count with a tick.
- **Raised surfaces**: secondary text steps up to ink2 on hover; a destructive button's hover changes its edge, not its fill, so red text never sits on a raised grey.
- **Type**: count 11, hint key caps and count pills 12, meta 13, body 14, lead 15, section and top-bar title 17 (600), a session's ask and a plan's waiting step 19 / 500, the launcher field 20, ask title 26, in-page title 28; display figures 46 / 500 with 18 px grey units on Agents' three tiles and a project's agent time, a session's plan figure 44, the queue count 34, shares 28; the answer key digit 17 / 700 on a 34 px cap; weights 400 to 700. Only the three Agents stat figures are 5 by 7 dot-matrix digits, with the text kept in a hidden span (spec.md 4.6). Below 13 only: the count, hint keys and count pills; the live picture's small text (11 to 12.5, Plans' step names 12); and a disc's letter, which scales with its disc (9 px in a 14 px disc) and is drawn, outside `test/look-shape.test.ts`'s 11 px floor.
- **Corners**: card, panel, list, launcher and Keys sheet 26; inset, answer tile and launcher tile 18; menu and hover card 16; result row 14; control, row, queue row, rail button and strip item 12; answer key 11; logo and tip 10; hint key 7; timeline pill 6 (7 on Agents); plan-bar segment 3; pill 999 (the reply field 22 beside a tall pill); the guide sheet is square.
- **Meta icons**: ink3 13 px line icons before an age, a Mac, subagents and a plan step; an info circle on Details.
- **Colour vision**: green always has a tick or word, pink a count, words or dot, and a hue a name.

### The live picture (owner approved the picture and chose how much it shows; data rules our call)

**Designed for real work.** The approved round-6 mockup drew invented, busy data. Round 7 redrew it shaped like the owner's real records over 30 days (counts only). Of the half-hours with work, about four in ten show one lane, three in ten two, two in ten three, and one in ten four or more; about six lanes in ten hold one claim; a claim usually lasts about 20 minutes, about a third of it active; a task name usually runs about 50 characters, the longest past a hundred; a day usually has about four projects, a busy one nearly twice that. So the usual picture is one or two lanes of one long pill, and five lanes is the busy edge. Sizes and colours not stated here are in the file beside this one, `2026-12-23-one-at-a-time-live-picture.md`, else spec.md 4.1 to 4.10.

**Decided (owner, 2026-12-25): Marks only.** The timeline draws the lean picture below and every mark the app's present records give, listed after it, with no new record, column or server change. A dot for each minute of tool use, the pulse, was offered with pictures and not chosen; it would have needed a new record of tool use per minute.

**The lean picture** adds no record, route or server change. It draws on session cards (`GET /api/activity`, split by `laneOf` in `public/sessions.js`), claims (`GET /api/activity/history`, table `activity_spans`, 30 days per poll via `public/snapshots.js`), asks and done notes (`/api/items`, `/api/boards`), messages (`/api/messages`) and tokens (`/api/usage`).

- **Lanes**, from the session cards and from lapsed sessions with a claim in the window (`listActivity` keeps 15 minutes): one per session with a claim, an open ask in the queue, a done note, a message or an answered ask in the window, else none. Working first, order pinned by `pinLaneOrder`; new lanes append.
- **Quiet line**, every other session, in the axis row's name column: "5 quiet sessions", or "6 more quiet" when a quiet session has a lane, matching the strip's count; on Home a button to Agents.
- **Lane name** (from the card's, or a lapsed claim's, project, branch and agent): "garden · main" and the tool shape; " · studio" in All (`macOf`); the front lane (it owns the ask in front) in ink, 500, every other lane in ink2.
- **Pill** (from each `activity_spans` row of `card.sessions` in the window): one per claim, solid from `started_at` to its last sign of life, then a hatched quiet tail to the end or now (a cold claim ends 30 minutes on, `CLAIM_COLD_MS`). The last sign of life is `last_active_at`, which each Agent Inbox call bumps, a hold included; for a live Claude Code or Copilot claim, the later of that and `host_tool_at`. A live claim's silence under 3 minutes (Claude Code, Copilot) or 10 (OpenCode, which reports only calls) stays solid. A claim held for subagents stays solid to now while `isWorking` honours the hold, as it did before round 7, because its helpers are working. The tail takes the waiting pill's hatch. The pill is drawn as a quiet bar (Look).
- **Pill label** (from `doing`, the agent's own task name): cut at a whole word with one ellipsis, after dropping a trailing small word ("the", "and", "from" and the others the file beside this one lists) and punctuation; none under 52 px or when fewer than two words fit.
- **Gap and empty**: an empty track where no claim ran; with no lanes, "No agent work in the last 30 minutes" in ink3.
- **No task reported** (from a Working card with `unreported` set): one Working-style pill, "Task not reported", from the turn's start (`hostState`, exported from `public/lanes.js`) to now.
- **Open-ask rail** (from `card.asks`, by `attributeAsks`): pink, from `currentAskAt` (even before the window) to now; gone while answered or held, back on Undo. An ask whose session is no longer listed, hook backstop asks included, is in the queue only. Nearly all of the owner's open asks were, so rails are rare and never a wall.
- **Legend**: "Working" with the project swatches, drawn as quiet bars, "Quiet" with the hatch, "Waits on you" in pink.
- **Hover card** (from the claim; for the live one `detail` and `children`): the task name and kind; a live pill's detail and subagents; how a past pill's claim ended ("Handed over “…” at 14:48."); a tail's last sign of life ("No Agent Inbox call or tool use since 14:41.") and a waiting message; when a rail's ask was made; then the times and "garden · main · laptop". The file beside this one gives every wording.
- **Stages**: Tight folds lanes that neither work nor wait into one line by the title ("cellar · main quiet 19m"). The one-line form shows lanes that work or wait; those that do not fit give way, waiting lanes last, counted "+N working" before "N quiet".
- **Now** (from this page's clock): studio's claims end at this page's now; `renderIfIdle` redraws only when the minute or a record changed, with no timer.
- **Tiles** (from `agentTime()` in `public/dash-tokens.js`, `totalFigure()`, `laneCounts()`): charts from new `agentTimeSeries(spans, start, end, bucket, project?)` (solid time), `tokenSeries()` (only when `tokenMode` is ready, else today's counting words) and `sessionsSeries()` (the most sessions with solid claim time at once per bucket).
- **Chart range**: 24 h hourly, 7 d four-hourly, 30 d daily; rolling, ending now, axis "24h ago, 12h, now"; the 7-day and 30-day choices change every figure, or are not built.
- **By project, by tool** (from `agentTime().byProject`, `.byTool`, `toolFigures()`): shares by largest remainder, adding to 100; six blocks, then a single seventh project by name in stone, or two or more as one "N others" block in stone; today's tool words, Copilot "counted when its chats end" included.
- **A project's 24 hours** (from `agentTimeSeries` with the project): "Last hour 90m across 2 agents"; "No agent time in 9 of the last 24 hours", each empty hour a 2 px stub (#383838, #E8E8E8).
- **Session page** (from its claims, questions, blocked rows, done notes and messages): the header "Working 26m of the last 30m" counts solid time in the window; the log, newest first, lists the open ask, each pill at full length, each tail, and answers, hand-overs and messages; with nothing in the window, one row names its last task (wordings in the file beside this one).
- **Launcher tiles**, from the queue, Working cards' claims, and the first plan with a blocked row (else the first plan): up to 8 discs; one thin lane per working session (release 4's lane function); the steps with their marks.

**The marks**, added to `public/timeline.js`, each from a record the app keeps:

- A pink dot where an open ask's rail starts (from the ask's time).
- Answered ask: a ring where it asked, a line, a dot where the owner answered, "asked you · 3m" or "asked you" when it fits; in the gap if the session stopped, under the pill if it kept working (from the ask's times).
- Done: a green ring with a tick (from a done note).
- A hollow bubble for a message not yet picked up (from the owner's messages).
- "3 helpers" at the end of the running pill (from `children`, count only).
- "Stopped 14:11 to ask you · 49m" when a claim ended in the same minute the ask was made, else "Waiting on you since 14:11" (from the claim's end, the ask's time).
- Under the first working lane: the live sentence, cut at a whole word, then "turn running 15m" or "no turn running" and "last tool use just now" (OpenCode: "last Agent Inbox call 1m ago"); the same words on the running pill's card, and "Turn running 15m" on the session page (from `detail`, `host_turn_at` and `host_tool_at`; OpenCode, `last_call_at`).
- "Last 24 hours · 6h 10m agent time" (an example figure) on Home (This Mac) when Home has room: 24 hourly columns stacked by project (from `agentTimeSeries`).
- Hover cards for the marks: "Handed over", "Your message · Not picked up", "Answered · Asked you at 14:41. You answered at 14:44."

The file beside this one gives the size of every mark and of the band. With marks, Home with an ask in front still never scrolls, folding by room, never by lane count: first the last 24 hours, then the live line, then the lean stages, where Tight keeps the marks. Lane heights never depend on lane count. Calm Home shows the 24-hour band.

**What the app does not know.** No record holds short steps inside a claim (agents claim at phase changes, `statusDescription` in `src/tool-text.ts`), "waiting" inside work, a past claim's sentence, when helpers ran, or clock hours. Tool use is kept only as its latest time, so a past claim's last sign of life is its last Agent Inbox call. The call trace alone is never drawn. A minute without a call does not mean waiting.

**Other views.** The other Mac's view draws that Mac's records, Tokens tile included (`/api/usage` is in `REMOTE_ROUTES`), once it runs the release. All merges spans, items, boards and activity with prefixed session ids (`src/all-merge.ts`), so lanes, rails and agent time cover both Macs. Tokens include studio only when `usage_macs` says so (3.15.0 or newer), and the tile names the Macs it counts. An offline studio's lanes grey and leave after 10 minutes (`STALE_MS`). A guest sees shared projects' lanes, task names and agent time, no Tokens tile, and no lane for its own agents (their shared calls exclude `status`).

**Cost.** The lean picture is page code: a tested timeline module (about 250 to 400 lines with tests), three series functions and share rounding (about 75 lines), the dot-matrix glyphs, and the drawing (the round-6 live layer is about 530 lines). The marks join the module.

### Motion and stillness (our call)

The next ask fades in and rises 6 px over 140 ms in the same box; nothing animates on load or poll; reduced motion makes it instant. Queue lines and lanes never move under a pointer. Room is reserved for the Undo line, the folds and section heads that come and go, so a poll moves nothing. Counts keep a fixed slot with tabular figures, at 0 too. Home with an ask in front never scrolls because of the timeline. It walks the four stages and stops at the first that fits (spec.md 4.2), changing stage only when the content's height changes. Calm Home may scroll. At 1180 px or narrower the queue folds to one line above the ask ("8 in the queue" with a pink dot) and the timeline takes the one-line form. Agents never folds its timeline.

## 6. What changes in DESIGN.md, PRODUCT.md and design/look-tokens.json

Release 1 rewrites all three and the token tests. DESIGN.md keeps the neutral shell with section 5's roles, colours, depth, corners and type, and gains a rule: the live picture draws only the records section 5 names. In `test/theme.test.ts` only attention keeps the accent; link, focus and secondary action become ink or grey. Its contrast list drops agent, plan, outcome and warning. The code-success 4.5:1 check and the fenced-code rule requiring `--app-success` go. Success is checked as a 3:1 mark on card and page. The onPrimary-over-accent check becomes #0C0C0D over the pink mark. Every colour, gradient and shadow in section 5 and spec.md 1 and 3 becomes a named token, so `test/look-tokens.test.ts` and `test/look-stray.test.ts` pass; surface2 (today both `--app-elevated` and `--app-soft`) splits into inset and field fill. `test/look-shape.test.ts` takes the new corner and type scales. Spacing (our call): `--sp-*` gains 6, 10, 14, 18 and 22, and DESIGN.md's spacing rule and "No gradients" (now: key caps, the logo and the rail badge only) follow. Navigation, Home, the Agents page, full option details and the Responsive Contract are rewritten in the release shipping each (2, 5 and 6).

PRODUCT.md changes its Inbox and Sessions bullets and says Home and Agents show each session's claimed work over the last 30 minutes.

`design/look-tokens.json` (our call, flagged for the owner): the app set takes section 5's values: ground, surface, surface2 and hairline become page, card, inset and hairline; accent stays; new app-only accentMark and greenSoft join, green taking the green mark; amber and agent leave the app set; project slots, stone, tool steps, figure unit, launcher fills and the float and rim shadows are new app-only tokens; corners take section 5's scale. A landing set freezes today's colours, corners, spacing and type for the website; `test/look-landing.test.ts` reads it, and `test/look-tokens.test.ts` pins the app set to this document and the landing set to the suite. Release 1 opens the matching change to the suite's handbook page (section 9 lists the differences).

## 7. Release order

The other Mac's view and a guest's view are coherent only once the Mac serving the page runs a release. No release changes the strip's height or inset or adds a record or route, so none needs a version floor (`src/all-version.ts`).

**Every proof** runs release 0's tool in dark and light, at 1440×900 and 1000×700, in the four views: update the other Mac, then take the pictures from the viewing Mac; press with real input; measure contrast; boxes hold still through an answer and three polls. A release with a live picture also seeds a temporary store through real `status`, `flag` and `board_row` calls and proves every pill matches a span, every rail an open ask, every figure its sum, and an empty store the empty line.

**Files** name the main modules and tests. Every release from 2 on also edits `public/style.css` and `public/index.html`. Release 0 saves, for each surface, the test files that pin its selectors (a grep) to `design/one-at-a-time/tests-by-surface.md`, and each release works from that list.

**The timeline** needs no server change. Release 5 carries it with its marks, and release 6 the Home timeline. **Choice B** is decided, its light values too, and does not change the list.

### Stage 1: The new look, everywhere

**0. The proof tool.** *Sees:* nothing. *Builds:* a script under `scripts/` that presses with real input events, measures boxes, takes pictures and seeds a store, keeping state in a temporary folder; pictures of the other Mac's and a guest's view may be taken by hand where it cannot reach. *Size:* 1-2 PRs.

**1. The whole look.** *Sees:* today's layout and behaviour in section 5's look on every screen, dialog, sheet and Electron-owned surface (Plan flow, today's plan dialog; the agent and set-up pages; the archived-projects popover; the guest's view; `electron/remote-offline.html`; the Mac strip), with every plan bar and step mark as the status picture, today's activity figures at 46 px, and green ticks in "Just landed" and Find. *Files:* `public/style.css`; `public/colors.js` and what paints project colours (`pcolor` in `public/app.js`, `public/agents-home.js`, `public/plans-lane.js`, `public/rowview.js`), where `projectColor`'s wash goes with its uses; `planBar` and `planStepStates` in `public/lanes.js`, `stepMark` and `planBarHtml` in `public/app.js`, `public/find.js`; `public/hub-strip.js`; `electron/main.cjs`; `electron/remote-offline.css`; the token file, docs and the `look-*`, `theme`, `colors`, `plans-bars`, `electron-theme`, `remote-offline`, `dashboard-tokens` and `dead-exports` tests. *Size:* 4 PRs: tokens and scales with their tests, docs and the specification copy; screens and depth; marks and the plan picture; Electron surfaces. *Proof also:* each former green word, amber and agent-teal use listed with its replacement; surfaces, lines and shadows measured neutral; colour-blindness simulated. *Relearn:* the dark theme is near-black; pink means only "needs you", and green only done; focus, selection, links and toggles are ink; projects are lettered discs in six colours, then stone, and long bars are quiet; plan bars read in step order; the recommended answer is the one bright tile.

### Stage 2: The frame and Command-K

**2. The shell.** *Sees:* the rail, the top bar, and the bottom slot (today's Sessions indicator until release 5); the Mac strip stays above. The field opens today's search. Show keys and Keyboard move to the rail's Keys icon; the agent filter becomes a menu beside the title; "Archived (N)" opens today's popover until release 4. *Files:* `public/index.html`, `public/rail.js`, `public/layout.js`, `public/panes.js`, `public/tabs.js`, `public/hub-mode.js`, `public/guest-view.js`, `public/keyboard-ui.js`, and `public/keys.js` and `public/key-hints.js` (the G keys, F and ? point at buttons and tabs this release moves); `renderRail`, `initResponsive`, `initPaneResizers` in `public/app.js`; `test/shell.test.ts`, `test/editorial-shell.test.ts`, `test/dom/keyboard-first.test.ts`. *Size:* 2 PRs. *Proof also:* 3 and 15 projects; every G key still lands. *Relearn:* projects show as letters, with names on hover; the sidebar no longer resizes or collapses.

**3. Settings as one page.** *Sees:* one page with a group index and Guide links; controls for other states in a closed fold. *Files:* `renderSetup` in `public/app.js`, `public/settings-groups.js`, `public/settings-rows.js`, `public/guide-sheet.js`. *Size:* 1-2 PRs. *Proof also:* only General, Inbox and Drive in the other Mac's view; no Drive for a guest. *Relearn:* Settings no longer reopens on the last group.

**4. The launcher.** *Sees:* Command-K reaches everything, per view, with the white chosen tile, the three tile pictures and project discs on rows. *Files:* a new launcher module, `public/palette.js`, `public/search-index.js`, `public/guide-pages.js`, `public/launch-ui.js`; a new `public/timeline.js` with only its pure lane function (a card's spans to stretches over the last 30 minutes) and a new `test/timeline.test.ts`; `initSearch`, `runPaletteAction`, `higherPriorityEscapeSurfaceOpen` in `public/app.js`; `test/dom/search-shortcut.test.ts`, `test/palette.test.ts`. *Size:* 2 PRs: the launcher with its tiles; the settings index and actions. *Proof also:* every Settings label found; ⌘K over Settings and a native dialog. *Relearn:* the "answer ", "open plan " and "jump to session " prefixes go; each kind shows 6 results, the rest in Find; archived projects move into the launcher.

### Stage 3: Home and the agents

**5. Agents and sessions.** *Sees:* the Agents page with the timeline card, stat tiles, charts, dot-matrix figures, agent time by project and the by-tool line; a session as a page with its lane and log; the strip of working agents; their keys. *Files:* `public/timeline.js` (extended: pills, rails, the log, the hover card, the drawing), `public/dash-tokens.js` (series and shares), `public/agents-home.js`, `public/sessions.js`, `public/ribbon.js`, `public/dash-usage.js`, `public/launch-ui.js`, `public/keys.js`; `renderDashFocus`, `onPanelAskKey`, `renderDashboard` in `public/app.js`; `test/timeline.test.ts`, `test/dash-tokens.test.ts` (both extended), `test/dom/agents-home.test.ts`, `test/dom/ux-home-panel-keys.test.ts`. *Size:* 3 PRs: the pages and the strip; the timeline, the session lane and log; the tiles, charts and by-project panel. *Proof also:* the strip and lanes hold still as sessions start and stop; All with a studio lane; a guest with two tiles. Working and Quiet stay on Home until release 6. *Relearn:* a session opens as a page; Today leaves Home; Agents shows the last 30 minutes.

**6. Home, one ask at a time.** *Sees:* the ask in front, the queue with its count figure, the Home timeline and its stages, the folds, Undo, the calm Home, and their keys. *Files:* `renderNeedsYou`, `needsRowEl`, `answerEl`, `needsYouHeader` and the staged sends in `public/app.js`; `public/timeline.js`, `public/star.js`, `public/press.js`, `public/rowview.js`, `public/plans-lane.js`, `public/guest-view.js`, `public/view-preferences.js`, `public/keys.js`, `public/mac.js`, `public/all-view.js`; `test/star.test.ts`, `test/dom/ux-home-keys.test.ts`, `test/dom/all-writes.test.ts`. *Size:* 4 PRs: the ask and queue; the Home timeline; the hold and Undo; and release 6b, which removes the Review queue and Handoffs dialogs (`openTriage`, `openRelay`, `#lightbox`, `#relaybox`, `test/dom/triage-keyboard-owner.test.ts`). *Proof also:* every way of handling an ask, with Undo, in the four views; the rail leaves and returns; Home never scrolls for any ask at either size. *Relearn:* Enter sends; answers wait 5 seconds; options show their first sentence, Space the rest; Filter and Sort are one Priority menu above the queue (Settings → Inbox keeps Order and the Later switch); Working and Quiet show on Home only when nothing needs you; Plans in progress leaves Home; the two dialogs go.

### Stage 4: The rest, and the keys

**7. Plans and a plan.** *Sees:* both pages and Plan flow on the new layout; named step chips on each Plans row; the plan page's bar, marks and soft end pills; 1-3 on a plan's waiting row; the Archived plans fold kept. *Files:* `renderBoards`, `boardEl`, `openMission` in `public/app.js`, `public/mission.js`, `public/plans-reader.js`; `test/dom/plans-keys.test.ts`, `test/dom/archived-plans.test.ts`. *Size:* 1-2 PRs. *Relearn:* 1-3 answers a plan's waiting row; each step is named on Plans.

**8. Find, a project and Agent cards.** *Sees:* Find; a project's page with its 24-hour picture; Agent cards with the agent and set-up pages; all on the new layout. *Files:* `renderFind` in `public/app.js`, `public/find.js`, a new project page module, `public/chats-view.js`, `public/mesh-section.js`, `public/mesh-agent-page.js`, `public/mesh-setup.js`. *Size:* 3 PRs. *Relearn:* a project's mark in the rail opens its page.

**9. The key clean-up.** *Sees:* the finished Keys sheet; F shows key caps only; one Esc order. *Files:* `public/keys.js`, `public/key-hints.js`, `initKeys` in `public/app.js`, and each module's own Escape handler; `test/keys.test.ts`, `test/dom/keyboard-first.test.ts`. *Size:* 1-2 PRs. *Relearn:* the two-letter jump codes go.

## 8. Left to the builder; out of scope

The builder decides PR boundaries, reflow under 900 px, how release 0 sets up each view, and whether the timeline is DOM or SVG. Out of scope: the landing page, notifications, Linux packaging, new records or routes, other suite apps, moving the Mac switch, and asking agents to claim more often.

## 9. Open points

**Waiting on the owner:** nothing. The owner chose the light values of gold, sky, sand and stone on 2026-12-25 (section 5, Look).

**Build notes**, round-7 mockup faults not to copy:

- The done tick overlaps the end of its pill in the busy scene; keep it clear.
- The live line is cut mid-word by CSS; cut it at a whole word, as pills are.
- Stepping to an ask with four options folds the marks away; fit against the tallest ask in the queue, or fold without moving the timeline's top.
- The "7 days" and "30 days" buttons on Agents change no figure, a false control (see Chart range).

**Where the built app will differ from the approved mockup**, to tell the owner before the release named:

- The timeline follows round 7's lean picture, not round 6's busy invented lanes: no short steps, no "waiting" between work, a sentence only on the running claim, a rail only for a listed session's ask, and a move once a minute (release 5).
- The legend says "Working", "Quiet" and "Waits on you" instead of "Waiting or quiet" (release 5).
- Charts use rolling hours; the tokens chart jumps where Copilot chats end; Sessions-now bars count sessions with solid claim time at once; All's Tokens tile may count only this Mac and says so; the by-project bar shows five and "N others" (release 5).
- In light, plain answers turn grey with an edge on hover (release 1).
- A plan step with the status "missing" says "Missing" in red, not "Not picked up" (release 1).
- Projects take colours in the order first seen, so garden need not be teal, and the other Mac's view may colour one differently (release 1).
- The launcher's results end with a row "All N results in Find" (release 4).
- The Mac switch sits, smaller, in its own strip above the page, not in the top bar (release 1).
- A project page says "No agent time in 9 of the last 24 hours" instead of "Quiet 9h overnight", and in light its empty hours are grey stubs (release 8).

**Flagged for the owner**, our calls not waiting on an answer:

- **A sentence on past claims** (a question for the owner): past pills show no sentence, because the present records keep none for a past claim. If the owner wants one, that would be a later change outside this design, with its own review; nothing here depends on it.
- **Calm Home** (flagged): the timeline sits above Working, Quiet and Just landed, and the page may scroll; the owner has seen no picture of this.
- **Held claims** (flagged): a claim held for subagents stays solid; the round-7 pictures have none.
- **Close colours**: teal sits 50 degrees from done green, and orange near red. Under simulated colour blindness dark stone is 5.1 from red. In light the new gold is 8.2 from the orange in normal vision, 0.5 for green-blind eyes (deuteranopia) and 3.9 for red-blind eyes (protanopia), which the owner was told before choosing. Also in light: in normal vision sand is 9.1 from stone; under deuteranopia sand is 5.6 from done green; under protanopia gold is 5.4 from done green and stone is 5.3 from pink. These distances are OKLab distance times 100, as release 1's proof measures them. Three pairs not on that list were shown to the owner on 2026-12-26 and kept: under deuteranopia dark orange is 5.0 from done green; in light, in normal vision, orange is 9.97 from sand and gold is 11.7 from done green. Ticks, dots, letters and words keep them apart.
- **Under 3:1, a known exception to section 3**: the light chosen launcher tile and row (carried by the lift and shadow), a quiet bar's band (carried by its ring and cap), and the quiet tail's hatch and the chart fills, which are decoration.
- **The app leaves the suite's shared set** (flagged): it keeps the light ground, card, inks, onPrimary and pink accent; its dark surfaces and hairline, light inset and hairlines, light pink mark, green, red, and type and corner scales differ.
