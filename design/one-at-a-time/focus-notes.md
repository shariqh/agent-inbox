These are the focus notes of an earlier mockup, kept for the launcher's ranking; the `index.html` and `shots/` they name are that mockup's and are not in the repository. Where they and `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md` differ, the design wins.
# One at a time: notes

Open `index.html` in a browser. It opens in dark deep. `#screen=<name>` goes straight to a screen, and `&bar=0` hides the mockup controls. Two extra states: `&details=1` on `ask` opens its Details, and `&unsent=1` on `home` shows an answer that failed to send (the mockup bar has the same switch, "a send failed"). Pictures are in `shots/`, and the key-event log with the contrast and fold checks is `shots/proof-keys.log`.

## The idea

1. Home shows one ask: large, near the top, and answerable with one key.
2. The rest of the queue is a slim list beside it, one quiet line per ask. J and K step through it. Answering brings the next ask forward, and a line offers Undo (Z).
3. When nothing waits, Home turns into a calm view of what the agents are doing and what just landed.
4. The agents' work is always on screen as one quiet strip along the bottom. A narrow rail replaces the sidebar.
5. Command-K reaches everything (projects, asks, plans, sessions, chats, notes, answers, every setting, guides, Macs, all 92 actions) from every place, Settings and sheets included.

**What a person would have to relearn.**
- Home is the review queue. The Review queue and Handoffs dialogs are gone; their lanes are the queue, "With the agent" and Find. T means "back to the first ask".
- Only 1 to 4 answer. Enter on the card does nothing, and Space opens Details even when a tile has focus. Enter answers only when a tile has been tabbed to, and then the tile shows ↵.
- Enter sends a typed answer. Shift-Enter makes a new line. Cmd-Enter still sends.
- An option shows its first sentence. Space shows every option's full text with the facts.
- F shows the keys on controls. The two-letter jump codes are gone.
- Projects are letters on the rail with their waiting count, and their full names are in Cmd-K.
- Settings is one scrolling page. The way to find a setting is to type its name.

## The jobs (map Part 2), today against here

| Job | Today | Here |
|---|---|---|
| 1 Answer by option | Ask in front: 1 key. A later ask: J/K, Enter, then 1-4 (3) | Ask in front: 1 key. A later ask: J, then 1-4 (2). The queue row plus a tile is 2 clicks, the same as today |
| 2 Type an answer | R, type, Cmd-Enter (3) | R, type, Enter (3). Approvals are answered this way too, as they are today |
| 3 See what agents do | Lanes below the ask, so a scroll at 1440×900; G L | The strip is always visible (0 actions). One click opens the session page, and it no longer closes the ask in front |
| 4 Triage many | T opens the dialog, then keys | No extra step: Home is the queue (1-4, J/K, E, X, S, P, M, Z) |
| 5 Act on a plan step | G P, Enter, then Answer plus a pill (4) | G P, Enter, then 1-3 on the waiting row inside the plan (3). From the ask, "Plan step: Spring planting" opens the plan |
| 6 Find an old answer | G F, type, chip, click (4) | Cmd-K, type, Enter (3). The Find page remains, G F |
| 7 Continue a chat | Find, Chats, pick, Resume (about 4) | Cmd-K, type the chat, Enter, Resume (about 3) |
| 8 Switch project | Click a rail row, or G O plus arrows | Click a rail letter (1), or Cmd-K plus part of the name plus Enter |
| 9 Switch Mac or All | Hub strip, 1 click | The switch top right, 1 click, or Cmd-K "studio" |
| 10 Change a setting | Gear, group, control (3), with no search | Cmd-K, type, Enter: lands on the control, scrolled into view and highlighted (2 plus typing) |
| 11 Read a guide | A Guide link or the Help menu | The Guide link beside each group, or Cmd-K plus the guide name |
| 12 Agent cards | G M, click | Rail icon or G M, click |
| 13 Start a session | Home lane header or Settings | "New session…" on the project page, or Cmd-K "new session" |
| 14 Update the app | Settings, Updates, Check now, … (4) | Cmd-K "check for updates", Enter (the action runs and says so), or Settings › Updates |

## Where everything in the map lives

| Map item (with corrections) | Here | Merged, dropped, and why |
|---|---|---|
| Sidebar: brand, tabs, counts, Projects list, Agent select, Sessions pill, gear | A 64 px rail: brand; Home (pink count, the one attention colour); Plans; Agents; Find; Agent cards; project letters with a coloured ring and a grey waiting count; Keys; Settings | The project counts follow the Mac switch (This Mac: garden 4, kitchen 2, orchard 2) and hide at 0. The Agent select becomes "Filter by agent" in Cmd-K (G A). The Sessions pill becomes the Agents page and the strip. Plans and Find counts are dropped from the rail: they meant different things (correction A7) |
| Brand subtitle "Local workspace" | Dropped | The rail has no room for words, and the Mac switch already says which Inbox this is |
| Collapse sidebar, pane resizers | Dropped | The rail is already narrow |
| Archived projects popover, peek mode | Delete or ⌫ on a rail project archives it, and so does the project page's "…" menu. The line it shows points to Archived projects | The popover and peek mode are not drawn. Their place would be a Cmd-K group |
| Top bar: title, search with Cmd-K, Show keys, Keyboard, status | Title, a Cmd-K field, and the Mac switch. Show keys = F, and the rail's Keys icon (the anchor for F and ?, correction A10). The toast is the status line | The two header buttons move to the rail |
| Pause line "Viewer updated - finish or discard unsent responses to refresh" | The same toast line, with the unsent line below (next row) as its "where" | Not drawn: the mockup has no app update |
| Hub strip This Mac · studio · All, View menu radios | The switch top right. Offline shows a red ring, a line in the queue and "studio offline" in the strip | One place, plus Cmd-K. The build needs it owned by Electron; see Build cost |
| Another Mac's sealed page ("studio's Inbox", hub-mode.js) | Choosing studio says so in the toast, and the title reads "studio's Inbox" when studio is chosen | Not drawn as its own page: it is studio's own copy of this page, shown in Electron's view |
| Home: Since you last looked | Dropped | The queue order says the same thing |
| Needs you header: Filter, Sort, Handoffs, Review queue | One "Priority" menu at the queue's head (order and show kinds) | Review queue is Home itself. Handoffs' three lanes: "Waiting on you" is the queue, "With the agent" is a fold under it, "Outcome" is Just landed and Find |
| The ask in front: question, Details fold, pills with details, reply, context box, More, I'll take a while, Pin, Snooze, Open ask, Show on Agents, × | The decision card: meta, title, detail, files, option tiles (1-4, first sentence), reply, Details (Space, full option text plus the facts), More (M: Not now, Tomorrow, Next week, Pin, Needs clarification, Decline, Add a note, I'll take a while, Resolve, Dismiss, Show on Agents). Task and hand-off asks get "I've done my part" | × is dropped (J moves on). Snooze and Pin are S and P on the ask in front (fixing correction A2) |
| Rows: dot, Plan button, owner and kind chips, Mac chip, time, liveness, star, wake, dismiss, caret | Queue row: dot, title on one line, age, and a studio chip in All only (mac.js rule kept) | Chips and hover buttons are dropped. The ask itself carries them when it is in front |
| Show N more | Dropped | The queue lists every waiting ask on one line each |
| Later section (pinned and snoozed) | "Later · N" fold under the queue. It opens a list with each ask's reason (pinned, back in 4 hours, tomorrow, next week); choosing one brings it to the front | |
| Handoffs lane "With the agent" | "With the agent · N" fold under the queue, shown once something is answered and not yet picked up. Cmd-K "Handoffs" opens it | |
| for others (N), stale fold | Not drawn (no fixture rows). They would be two more folds in the same place | |
| Unsent-response recovery (Retry, Use this text, Copy, Discard) | One line under the queue, "1 answer not sent · Retry · …", while one exists. "…" holds Use this text, Copy and Discard; all four are also Cmd-K actions. Drawn in `26-home-unsent` | |
| N new notes | "1 new note" fold under the queue | |
| Working and Quiet lanes | The bottom strip (working), the Agents page (both), and the calm Home when nothing waits | |
| Plans in progress, Just landed, Today ribbon | Plans page; Just landed on the calm Home and the project page; agent time and tokens on Agents (24h, 7d, 30d) | Time and tokens only, never money |
| Session panel (asks, subagents, plan, outcomes, composer, actions) | Its own page: its asks answerable inline, plan bar, facts, subagents, composer (Enter sends), Copy attach command, and "…" for Take over, Resume, Open in Terminal, Transcript, Open desk, Remove worktree, Forget | A page instead of a panel, so it never pushes the ask away |
| Empty and first-run state | Calm Home: "Nothing needs you" said once, then Later and With the agent if they hold anything, Working, Quiet, Just landed | No empty section headings; the top bar no longer repeats "Nothing waiting" |
| Plans: View (Hide completed, Group by parent issue), Needs you, Moving, Stalled with Archive all | Plans page with Needs you and Moving; View menu; Archive all in Cmd-K | Stalled is not drawn (fixture has none) |
| Plan notice with Dismiss; parent-issue group headings with "continued" | Not drawn | The notice would be one line above the groups. With "Group by parent issue" on, each group gets a plain heading; "continued" is not needed because a group is never split across pages here |
| "completed - archived" badge | Not drawn | It would be the row's end word ("Completed, archived") in the same grey as other statuses, not a badge |
| Archived plans (N) fold, the only undo for Archive | Archive is in the plan's "…" menu, and its toast names "Archived plans (1)" as the way back | The fold itself is not drawn; it sits at the foot of the Plans page, as today |
| Open plan: Plan flow, Archive, row keys (Cmd-Enter holds) | Plan page with the bar (no legend: each row says its status), Plan flow, "…" Archive. ⌘↵ holds the waiting row | |
| Find: field, chips, results in three shapes, Chats usage panel | Find page with the same chips and row shapes; Chats shows usage by tool | Cmd-K also reaches answers, notes and chats |
| Agent cards: Yours, Marketplace, Model servers, agent page; the "?" guide link | Agent cards page with the same sections and a "Guide" link in its header | |
| Settings: 7 groups, opens on the last group, Guide links | One page, a group index on the left, Guide beside each heading. Controls that show only in other states sit in a closed fold per group, disabled, with "Shows when…" | It no longer reopens on the last group: Cmd-K replaces that memory |
| Settings › Updates build line | The status line "Agent Inbox 3.13.1 · up to date" in the Updates group | |
| Guides sheet, What agents are told, Logs | A right-hand sheet; all three are in Cmd-K | |
| Keyboard dialog, key hints layer | ? opens Keys (6 groups, everything visible at 1440×900); F shows key caps on controls | Two-letter codes are dropped |
| New session and Continue dialogs | "New session…" and Resume open them (not drawn) | |
| Electron menus (Check for Updates, Settings, View, Help) | Unchanged. Their items are also Cmd-K actions | Reload, Developer Tools, Hide and Quit stay menu-only |

## The launcher

- **Reach.** It searches 9 projects and screens, 10 asks (the pinned one too), 3 plans with their steps, 6 sessions, 7 settings groups, 87 settings, 6 status lines, 12 on-page view controls, 15 guides and help views, 3 Mac choices, 3 agent filters, 2 agent cards, 8 chats, 6 notes, 8 answers, and the 92 actions (navigation actions fold into "Go to"). All 87 settings are found by their full label; 68 come first, and the other 19 are one-word labels such as "garden" or "Copy" that also name other things.
- **Ordering.**
  - A match scores by how it matches: exact title 120, title prefix 100, word start 85, inside the title 70, all typed words present 62, initials 60, one typo 55, a keyword or the line under the title 45, letters in order inside one word 30.
  - Projects and screens get +8. Settings that show only in another state, and controls on a page, get −30.
  - When the text is a project name or the start of one ("gar"), that project gets +80 and its asks, plans and sessions +70. So "gar" gives garden, then its asks, then the Drive and Macs checkboxes called garden.
  - Letters in order count only inside one word, so "calm" no longer lists "Mulch the paths…", and "logs" no longer lists the long clay ask.
  - Results come in groups by kind, ordered by their best match, at most 6 per group and 40 in all. Each row shows its key on the right when it has one.
  - On This Mac, a studio ask says "studio · opens in All", because choosing it switches the view.
- **Empty.** It shows four "Do next" tiles (the next ask, what agents do, a plan that needs you, find something old), then actions for the ask in front (Resolve E, Not now S, Dismiss X), then up to four recent places.
- **Choosing.**
  - A project opens its page. A setting opens Settings scrolled to it, flashes the row for 2 s and focuses its control.
  - An ask opens in front (from Later too). A plan or session opens its page. An action runs and says so in the toast line.
  - Esc closes the launcher only.
- **Not searched.** The text of transcripts and the bodies of notes and answers (titles and the line under them only). Electron-only menu items (Reload, Developer Tools, Hide, Quit, Edit menu). Read-only facts on a session page.

## Keys (all 34 of today's commands, then the ones outside keys.js)

| Today | Key today | Here | Change |
|---|---|---|---|
| Show keys | F | F | Key caps only, no two-letter codes |
| Keyboard | ? | ? | Same. It reaches the rail's Keys icon |
| Search | Mod K, / | ⌘K or Ctrl-K, / | Now works in Settings, the Keys sheet and guide sheets (fixes A3) |
| Home / Needs you | G D / G I | G D / G I | G I brings the first ask forward |
| Plans, Find, Find: Notes, All, Chats, Agent cards, Settings | G P, G F, G N, G H, G C, G M, G S | Same | |
| Agent filter | G A | G A | Opens Cmd-K filled with "agent:", which lists the three filters |
| Project picker | G O | G O | Opens Cmd-K filled with "project" |
| Sessions | G L | G L | Opens the Agents page |
| Move | J/K, arrows | J/K, arrows | On Home they move the ask in front |
| Open | Enter | Enter on a list row | On the ask card Enter does nothing, so a stray Enter never answers. On a queue row it brings that ask forward with focus on its title |
| Reply | R | R | |
| Options | 1-4 | 1-4 | The only keys that answer |
| Send | Mod Enter | Enter (⌘Enter still works) | Shift-Enter makes a new line |
| Resolve, Dismiss | E, X | E, X | Each shows Undo |
| Review queue | T | T: back to the first ask | The queue dialog is gone |
| Lane move, open | J/K, Enter | J/K, Enter on lists | |
| Panel ask options, snooze, pin, reply | 1-4, S, P, R | Same on the session page, and S and P now on the ask in front too | After an answer, focus goes to the page heading |
| Close panel | Esc | Esc goes back one layer | The session is a page |
| Message send, close | Mod Enter, Esc | Enter, Esc (the text stays) | |
| Hold a plan row (holdPlan) | Mod Enter on a plan row | ⌘↵ on the plan page holds its waiting row | Listed in Keys under "A session or a plan" |
| Tab, Esc | | Tab, Esc | Esc ladder: menu, launcher, sheet, G prefix, field, key caps, Details, filters, back |
| (outside keys.js) Cmd+, | | ⌘, | Listed in Keys now |
| Delete on a project | | ⌫ on a rail project | Listed |
| Arrows, Home, End in tab lists | | Same | Listed |
| (new) | | Space Details (on the card, a tile or a queue row), M More, N note, Z or ⌘Z undo, P pin | |

## Deep colours and shapes

Deep is meant to look different from Bundle at a glance: a near-black ground that the card floats on (ref-2), a warm off-white ground in light (ref-5), and three text levels with clear gaps.

| Token | Deep dark | Deep light | Bundle value it would replace (dark / light) |
|---|---|---|---|
| ground (page) | #0D0D0E | #EEECE8 | #181818 / #EFEFEF |
| rail and strip | #0D0D0E | #E6E4DF | ground (new token) |
| surface2 (card) | #1A1A1C, with a 7% white top rim | #FFFFFF | #202020 / #FFFFFF |
| surface (inset, tiles) | #232326 | #F3F2EF | #282828 / #F6F6F6 |
| raise / hover | #28282C / #2F2F34 | #E6E4DF / #E2E0DB | new |
| hairline | #242428 | #E4E2DD | #383838 / #DDDDDD |
| cellOutline (control edge) | #808088 | #706F6A | #888888 / #A5A5A5 (light fails 3:1 on white; bundle here uses ink3 #676767 instead) |
| ink, ink2, ink3 | #EDEDEF, #B4B4BA, #8E8E96 | #1A1A19, #4A4945, #63625D | #F1F1F1, #B4B4B4, #989898 / #1B1B1B, #525252, #676767 |
| accent | #EE8CC0 | #A63864 | #EB84BB / same |
| agent, green | #5AD1BF, #82C985 | #066A5F, #276B2D | #38D6C0, #7BC67E / #07766A, #2A7230 |

- **Text levels.** Dark on the page: 16.6, 9.4 and 6.0 to 1; on the card 14.9, 8.4 and 5.4. Light on the page: 14.8, 7.6 and 5.2.
- **One rule keeps every set above 4.5:1.** Secondary text on a raised, hovered or selected surface (a selected queue row or launcher tile, a hovered list row) steps up to ink2. This also fixes the two Bundle misses the review found ("8 waiting" on the selected launcher tile in dark, and the Find match in light, whose text is now ink).
- **Contrast, measured on the rendered page** over all 19 screens and states, with mouse hover on queue rows, tiles, launcher rows and list rows: lowest text 4.82 dark deep, 4.81 light deep, 5.11 dark bundle, 4.92 light bundle; no failures. Lowest edge from tokens: 3.40, 3.82, 3.31 and 4.92.
- **Type.** 13 meta, 14 body, 15 lead, 17 section, 26 ask title, 28 page. The smallest text is 13 px, except the 11 px Home count and the 12 px key caps.
- **Weights.** 400, 500 and one 600 (the top-bar title).
- **Radii.** Card 20, pop 18, inset 14, control 10, row 10, key 6, pill 999.
- **Spacing.** 4, 8, 12, 16, 20, 24, 32, 40.
- **Fixed sizes.** Rail 64, top 60, strip 48.
- **Shared tokens the deep set would change.** ground, surface, surface2, hairline, cellOutline, ink2 (dark), ink3, agent green and ok green (light); plus new rail, raise and hover tokens, and a radius and type scale that look-tokens.json does not hold today. Bundle shows how far the layout goes on today's values alone.

## Build cost from today's code: large

- **CSS restyle alone: medium.** A new token set, larger type and fewer borders could land on today's markup. But it would leave the crowding, which comes from the structure.
- **Markup moves: large.**
  - The sidebar becomes a rail and a strip. Home is rebuilt around one card plus a list.
  - The Review queue, Handoffs and the session panel become Home, two folds and a page. Settings becomes one page.
  - Cmd-K becomes a real launcher with its own index. The palette has 3 commands today, and the index of setting labels it needs does not exist (map 4.4).
- **The Mac switch is the most structural change.** Today it lives in a 36 px strip outside the page (`hub-strip.js`), pinned equal to `electron/hub-view.cjs:38` by `test/dom/hub-strip.test.ts`. While studio's page is shown, This Mac's page is `inert` and only the strip takes input. A switch drawn inside the page cannot work then. The build would keep the switch owned by Electron: a thin view laid over the top bar's right end (the page reserves that space instead of moving down 36 px), so it stays pressable while studio's page is shown. That changes `hub-view.cjs`, `hub-strip.js` and their tests, not only CSS.
- **Tests: large.**
  - 196 jsdom files and about 2,997 selector strings pin today's ids and classes (`#needsYou`, `#lightbox`, `#relaybox`, `#keyboardHints`, `.sidebar-shell` and more). Most Home, keyboard and settings tests would need rewriting, not renaming.
  - About 568 string assertions across 33 files read `style.css`, `app.js` and `index.html` as text (map 6.4). `test/editorial-shell.test.ts` pins `id="search"` with its Cmd-K shortcut.
  - The deep tokens break `test/look-tokens.test.ts`, `look-stray.test.ts`, `look-shape.test.ts` (they pin the shared token file), `test/theme.test.ts` (contrast of each surface) and `look-landing`. A token change is a change to the shared Bundle file, which the handbook says needs checking with the other apps first.
- **Order.** Done in slices it would be: the launcher (it works on today's layout), then Home with the folds, then the rail and the Mac switch with Electron, then Settings, then tokens last. That is five review-first releases. Shipping the layout on Bundle values first would leave the token tests alone until the end.

## Home counts (understand-measure.js rules, 1440×900, bar hidden)

| | Today | Before review | Now |
|---|---|---|---|
| Words | 206 | 220 | 180 |
| Things to press | 49 | 37 | 37 |
| Bordered boxes | 36 | 3 | 3 |
| Background boxes | 31 | 23 | 21 |
| Text elements | 90 | 66 | 68 |
| Text at 12 px or less | 61 of 90 (68%) | 4 of 66 (6%) | 4 of 68 (6%) |

Other screens, today then now: the 4-option ask 289 → 214 words with Details closed (364 with Details open, which is a choice the person makes); the plan 131 → 167; the session 300 → 188. At 1000×700, Home has 131 words and 27 controls (today 101 and 26; today's narrow window cuts off most of its page, which is why its count is lower), and the ask 165 words (today 179). The empty Home has 125 words, 22 controls and no bordered box.

## Fold and fit

At both sizes the main action of home, ask, ask-task and plan is above the 48 px strip, and nothing scrolls the page. At 1440: the 4-option ask's tiles end at y = 495 and its reply box at 549; the strip starts at 852. At 1000×700: they end at 405 and 455; the strip starts at 652. Below 1180 px the queue folds into one line under the card ("8 in the queue · J next · K back") with its folds beside it.

## Key-event proof

`focus-proof2.mjs` drove fresh pages with real `Input.dispatchKeyEvent` and `Input.dispatchMouseEvent` events in headless Chrome. The full log is `shots/proof-keys.log`; there were no page errors.

- **Launcher.** ⌘K opened it from Home, from Settings (Ctrl-K) and over the Keys sheet. "gar" put the garden project first, and Enter opened its page. "count tok" then Enter opened Settings with "Count tokens in chats" flashed and focused. Esc closed one layer at a time. "nursry" (typo) then Enter brought "Approve the nursery order for 6 trees?" to the front.
- **Answering and Undo.** 1 answered Dawn (8 → 7, the pear ask came forward) and Z undid it. J then 2 answered Comice, and ⌘Z undid it. 4 answered Concorde, and Enter on the Undo button undid it. R, typing, Enter sent the words.
- **Every other way of handling an ask (the review's blocker).** E, X, S and P each left the queue at 7 with the Undo line and focus on the next ask's title; S and P put the ask in Later (1 → 2); Z brought each back. On the task ask, a mouse press on "I've done my part" said "Marked done" and moved it to "With the agent". M, ↓, Enter chose Tomorrow. Every More item was pressed with the mouse: Not now, Tomorrow, Next week and Pin went to Later; Needs clarification and Decline went to With the agent; Add a note put focus in the reply box; Resolve and Dismiss showed Undo; Show on Agents opened the Agents page. The Later fold opened its list, and Enter brought the first ask back to the front.
- **No accidental answers.** Enter, Enter again: queue stayed at 8. Space opened and closed Details. J then Enter: still 8. With focus on tile 1, Space opened Details and focus stayed on the tile; nothing was answered.
- **Plan and session.** 2 on the plan's waiting row answered Dusk with focus on the plan's heading (ring shown); Z undid it; ⌘↵ held the row. 1 on the session page answered with focus on its heading.
- **Unsent answer.** Retry sent it ("Sent “Yes, replace it today. The spare tiles…”"). "…" then "Use this text" brought the kitchen ask forward with the text in its box. Cmd-K "discard" then Enter removed the line.
- **Handoffs.** After an answer, Cmd-K "handoffs" then Enter opened the "With the agent" list.

## What changed after the review

| Finding | Done |
|---|---|
| Handling an ask other than answering threw a TypeError | Fixed: the toast wording is built per kind; Later and With the agent now hold what leaves the queue; proof above |
| Two Bundle texts under 4.5:1 | Fixed with the ink2-on-raised rule and full ink inside Find matches; rendered scan of every screen in all four sets passes |
| Enter and Space could answer | Fixed: only 1 to 4 (or a tabbed-to tile) answer; Space is Details on the card, tiles and rows; the focused tile shows ↵ |
| Words not lower | Fixed: option tiles show the first sentence, queue rows one line, "? all keys" removed, the plan legend removed; under 1180 px the queue folds into one line |
| Unsent answer invisible | Fixed: one line under the queue, with Retry and "…" |
| Rail project counts and "With the agent" lost | Fixed: grey counts on the rail letters; a "With the agent" fold; Cmd-K Handoffs opens it |
| Cost left out the hub strip and token tests | Fixed in Build cost above |
| Deep hard to tell from Bundle | Changed: near-black ground with a floating card in dark, warm ground in light, three clear text levels |
| Card floating mid-window; empty Home said it twice | Fixed: the card sits 36 px under the top bar; the top bar no longer says "Nothing waiting" |
| Answering studio's asks from All | Not changed: `ALL_WRITES` routes reply, resolve, dismiss, snooze and later to the Mac that holds the record, so answering from All is allowed. The launcher row now says "opens in All" |
| Focus after answering on plan and session | Fixed: focus goes to the page heading with a ring |
| Smaller map items | Each now has a line in the table above |
| Launcher ranking | Fixed: project prefix boost; letters in order only inside one word |
| "Agent time today" against "last 24 hours" | Fixed: "Agent time, last 24 hours" |

## Doubts

- **The fixture's counts disagree.** `counts.home` is 9, but This Mac shows 8, because ask-09 lives on studio. I show 8 on This Mac and 9 in All. The launcher's project line uses the fixture's both-Macs count (garden 5), while the rail counts This Mac only (garden 4).
- **The pink count on the rail and the pink "asking you" in the strip** keep the one attention colour against grey chrome. Taste notes say that needs the owner's yes.
- **Deep changes the shared Bundle neutrals.** That is a suite-wide token change, not an app-only one. Bundle alone already gets most of the calm; the owner may prefer to keep it.
- **Dropping the two-letter jump codes** removes a way to press any control by keyboard. Tab, the lists and Cmd-K cover it here, but someone who used the codes would notice.
- **Enter to send** inverts today's rule (Cmd-Enter sends, Enter makes a new line). Long replies could go out early.
- **First sentence only.** An option's first sentence is the agent's own words, but some agents put the deciding fact later. Space shows all of it; the owner should judge on real asks.
- **The rail's project letters do not scale.** Thirty projects will not fit, so the launcher is the real switcher and the rail would need a "more" stop.
- **"With the agent" in the mockup fills only from answers given in this visit.** The fixture has no answered-but-not-picked-up records.
- **What "hold" does on a plan row** is taken from today's key name; the mockup only says it held.
- **Settings as one long page** loses "opens on the last group used". Cmd-K makes up for it, but only for people who type.
- **The session page replaces a panel.** Going there and back costs a key (Esc) where today the panel sat beside Home.
