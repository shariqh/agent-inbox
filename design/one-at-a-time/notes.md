This file describes round 6 of the look as a change from round 5. Where it and `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md` differ, the design wins.
# Life: the three layers together (critics' round)

Page: `index.html` in this folder (built with `python3 tools/life-build.py` in the mockup's own folder, which is not in the repository).
Every layer is on by default. Add `&life=ab`, `&life=c` and so on to the address to choose, or `&life=` for none.

Pictures:
- shots-b/: the 28 standard pictures with every layer on, plus 29 to 31 with the timeline's hover card open (taken with tools/k6f-hover.mjs). This round's pictures.
- shots-b-single/a, b, c, none/: pictures 01, 04, 07, 09, 12 and 15 for each layer alone and for no layer.
- shots-a/ and shots-a-single/: the combined round before the critics, kept for comparison.

## What each layer adds

- **a, colours.** Projects get three clearly different hues at one lightness: garden teal, kitchen amber (a clean orange in light), orchard blue. Green comes back for done, so plan progress reads as a status picture: green, hatched green, pink, a grey outline, and a red ring with a row of red dots for a step that was not picked up. Agents shows agent time by project in those hues, each share as a 28 px figure with a small grey % ("42%", "39%", "19%", adding up to 100), with the by-tool line under it in steps of ink. Large figures with small grey units on Agents and a project's page. Home's queue count is a 34 px ink "8" with a small pink dot before "waiting on you". Small ink3 line icons sit before meta items (the ask's age, a session's Mac, its subagents and its plan step) and in the ask's Details and More buttons. In the launcher an ask's row shows its project's mark.
- **b, live.** A 30-minute timeline of what each session did fills the empty half of Home under the ask and the queue. In dark its working pills are the project's colour itself (82% over the card) with near-black words, as ref-1's pills are; in light they stay pastel. An open ask is a thin pink rail under its session's lane, from when it was asked (14:11, before the window) to now, with a pink dot at now: the session keeps working while it waits, as the strip says. When a tall ask leaves too little room, the quiet lanes fold into one line beside the title, and if that is still too much the timeline folds to the one-line form of a narrow window. A larger copy sits on Agents, with faint area charts across the whole of two stat tiles and hourly bars in the third. A project's agent time gets 24 hourly bars ("Last hour 90m across 2 agents"), a session page gets its own lane and a log that starts with the open ask (14:11 to now, 49m), and Plans rows show their steps in order, each one named; a step that was not picked up also says so in red words. With b on, every plan bar on the page is drawn in step order, so Plans, Find, a plan, a session and a project agree. The launcher's tiles carry small live pictures: the queue as eight project marks, the three working lanes, and the steps of the plan that needs you. Hovering a pill or the ask rail opens a card; it opens below the pill when above would cover the ask, the range control or the legend.
- **c, depth.** Darker ground, #1a1a1a cards, #2a2a2a insets, no hairlines and larger corners. Translucent key caps, with one white key on the recommended answer. A taller white main pill. A frosted launcher whose chosen tile is white and lifted. One deep shadow on each floating thing. The three Agents stat figures are drawn as a 5 by 7 dot matrix; every other figure keeps the system face.

## What changed in the critics' round

| Layer file | Change | Finding it answers |
|---|---|---|
| life-b.css | Dark working pills: --lb-fill 82% on the pill itself, var(--page) words at weight 600, no edge, no cap. Light unchanged. | Critic 1: muddy grey-teal and mud-brown pills on Home. |
| life-b.js, life-b.css | garden-1's lane now ends in a working stretch "Draft the schedule" to now. The ask is a 3 px pink rail (.lb-askr) from its created_at to now with a pink dot, taken from the queue, so it leaves when the ask is answered. Hover text: "Asked 14:11, 49m ago. The session kept drafting while it waits for your answer." Session log row: "Choose the watering time, 14:11 to now, 49m". Legend: "Waits on you". The Home soft-pink pill rules are gone. | Critic 2: the timeline contradicted the fixture. Critic 1: pink must still outrank the pills. Critic 2: the solid pink fold segment at 1000 px (the fold now draws the same thin rail). |
| life-b.js, life-b.css | fitHome(): after each draw and on resize, if #view scrolls, the quiet lanes fold into one line beside the title (.lb-tight, rows 24 px); if it still scrolls, the one-line fold (.lb-fit). | Both critics: the timeline ran under the strip with a four-answer ask. |
| life-b.css | The two area charts span the whole tile at 58% height, fill ink at 4.5% (4% light), line ink at 22% (26% light), no end dot. The Sessions bars keep the right half. Below 1180 px all three keep the right 40%. | Both critics: grey slabs with a hard left edge. |
| life-b.js | The hover card goes below the pill when above would overlap the ask card, Agents' range control, the timeline's head or the stats. | Both critics: the card covered Details and More, and the legend. |
| life-b.js | window.planBar is wrapped: with b on it draws the steps in their own order; off, the page's own sorted bar. On first load it renders once more if the screen has a plan bar. | Critic 1: the same plan drawn in two orders. |
| life-b.js, life-b.css | A missing step's label on Plans gets a second line "Not picked up" in var(--bad-t). | Both critics: words for the failed step. |
| life-b.css | .lb-who is a grid (dot, name, tool mark), so tool marks share one column; long names end in an ellipsis. | Critic 2: misaligned tool marks on All. |
| life-b.js | "Last hour 90m across 2 agents" (kitchen 2, orchard "from 1 agent"). | Critic 2: "90m in one hour". |
| life-b.js, life-b.css | Launcher tiles: the queue as project marks, the working lanes, the needing plan's steps. | Critic 1: the launcher looked the same as last round. |
| life-a.css | .st-missing keeps the red dot row inside its red ring. | Both critics: colour alone (L5). |
| life-a.css | Home's figure: 34 px in ink, pink 6 px dot before "waiting on you". The light plum override is gone. | Critic 2: the 44 px pink "8" competed with the ask. |
| life-a.css | Light kitchen #c56604 (L .61 C .15 h 55), was #b26e27. Text step #854f15 unchanged. | Critic 1: brown kitchen in light. |
| life-a.css, life-a.js | Project shares as 28 px figures with a 14 px grey %, mark, name and time under each; largest remainder rounding (42, 39, 19). | Critic 1: no display figures on the bar. Critic 2: 101%. |
| life-a.css, life-a.js | Meta icons: clock, Mac, subagents, plan step; Details (info circle) and More (dots). The page's own icon set, plus two paths drawn in its stroke style (info, people). Launcher ask rows show the project mark. | Critic 1: no small icons (study item 5). |
| life-c.js | TARGETS is only '.stat .f': dots on the three Agents tiles, the system face everywhere else. | Critic 1: two display faces. |
| life-c.css | The 34% pill edge applies only in light. | Critic 1: solid pills need no edge. |

Originals of all six layer files and these notes before this round were kept outside the repository and are not copied.

## Token values that differ from the neutral mockup

Only the teal palette. Neutral values in brackets.

**Layer a, dark:**
- --p-garden, --pt-garden, --pd-garden: #2cc5c5. Neutral is jade #4FC39C.
- kitchen: #e49c59. Neutral is sky #40BBE3.
- orchard: #79b1f9. Neutral is teal #25C2C3.
- --ok and --ok-t: #7bc27e [#b4b4b4]. --ok-soft: #1b381c [new].
- --t-cc, --t-cp, --t-oc: #f1f1f1, #989898, #6e6e71 [#40bbe3, #4fc39c, #25c2c3].
- --fig-u: #8a8a8a [new].

**Layer a, light:**
- --p-garden: #008f90, with --pt-garden #006e6f [#1f9a74].
- --p-kitchen and --pd-kitchen: #c56604, with --pt-kitchen #854f15 [#0a8fb8]. (Before the critics' round #b26e27.)
- --p-orchard: #4c82c6, with --pt-orchard #345f95 [#0f9899].
- --ok: #4d9351 and --ok-t #286f2f [#525252]. --ok-soft: #dbf3db [new].
- --t-cc, --t-cp, --t-oc: #1b1b1b, #525252, #858585 [#0a8fb8, #1f9a74, #0f9899].
- --fig-u: #707070 [new].

**Layer c, dark:**
- --page and --rail: #0a0a0a [#0c0c0d].
- --card: #1a1a1a [#161617]. --inset: #2a2a2a [#262628].
- --raise: #2d2d2d [#2b2b2d]. --hover: #303030 [#303033].
- --line: #2a2a2a [#262628]. --line2: #383838 [#353538].
- --rec-bg: #3a3a3a [#3a3a3d]. --rec-bg-h: #404040 [#414144]. --rec-edge: #4a4a4a [#555557]. --opt-edge-h: #444444 [#444447].
- New: --c-frost rgba(30,30,30,.74), --c-tile #262626, --c-tile-h #2e2e2e, --c-row-sel #2c2c2c, and the shadow tokens --c-float, --c-float-sm, --c-rim, --c-tile-shadow and --c-lift.

**Layer c, light:**
- --page and --rail: #efefef [same]. --card: #ffffff [same].
- --inset: #f2f2f2 [#f6f6f6]. --raise: #ebebeb [same]. --hover: #e6e6e6 [same].
- --line: #e4e4e4 [#dddddd]. --line2: #e8e8e8 [#e4e4e4].
- New: --c-frost rgba(247,247,247,.80), --c-tile #e8e8e8, --c-tile-h #e2e2e2 and --c-row-sel #ffffff.

**Layer c, both themes:**
- Corners: --r-card 26 [20], --r-inset 18 [14], --r-pop 26 [18], --r-ctl 12 [10], --r-row 12 [10], --r-kbd 7 [6].

**Layer b:**
- It changes no shared token.
- Its own tokens:
  - --lb-fill: 82% on dark working pills everywhere (set on the pill itself); 20% light, 30% on light Agents.
  - --lb-ring: 72% dark, 80% light; 90% on Agents.
  - --lb-hatch: ink3 at 40%, 34% in light.
  - --lb-hatch-edge: ink3 at 64%, 82% in light.
  - --lb-hatch-q: ink3 at 22%, 20% in light.
  - --lb-on-accent: page in dark, ink in light.
- The open ask is a 3 px var(--accent) rail with an 8 px dot, not a pill. Under c in light, the edge of a working pill is var(--pc) at 34%; dark pills have no edge.

Pink (--accent, --accent-soft, --accent-t) and red (--bad) are unchanged everywhere.

## Checks (run on the final build)

- **Page errors.** "errors []" on all 28 standard pictures with every layer on, the 3 hover pictures, the single-layer pictures for a, b, c and none, and every k6f script (keys, fit, plan bars, toggles), the contrast script and the 1000 by 700 overflow script.
- **Keys on Home** with every layer on, both themes (tools/k6f-keys.mjs): 1 answered (8 became 7, and the pink rail left the timeline), Z undid it, J and K moved, Space opened and closed Details (the timeline folds while Details is open, and comes back), Command-K opened the launcher with its three tile pictures, and Escape closed it.
- **Fit on Home at 1440 by 900** (tools/k6f-fit.mjs): with the three-answer ask the view does not scroll and the timeline is drawn in full. With the four-answer ask it takes the quiet-lane fold and the view does not scroll. Details open takes the one-line fold.
- **Hover card** (tools/k6f-hover.mjs): on Home's first lane and on the ask rail it opens below the pill and overlaps nothing it avoids; on Agents' first lane it opens below and clears the head and the stats.
- **Live switching** (tools/k6f-toggle.mjs) on Agents, a project and Find through none, a, c, bc, abc, b, abc and a forced render(): no doubles, nothing left behind, and plan bars switch between step order (b on) and the page's own order (b off).
- **1000 by 700**: no view and no layer element overflows sideways on 11 screens in both themes (k6m-wide.mjs).
- **Text contrast**, all layers on, 13 screens, both themes (k6c-contrast.mjs): nothing under 4.5 except the timeline pills, which the script cannot read (their fill is a color-mix). Lowest in dark 4.91 (an answer's detail on the plan page, as before), in light 4.62 (a launcher tile's sub-line, as before). The new red "Not picked up" measures 5.54. The light kitchen disc letter measures 4.91.
- **Computed contrast** (tools/k6f-mix.py, oklab mix as the browser does): dark pill words on the 82% pills 6.05 to 6.51 with a and c, 5.95 to 6.35 with a only, 6.07 to 6.31 with the neutral hues (b alone, or b and c). Pills against the card 5.3 to 5.9. Light kitchen #c56604 as a mark: 3.46 on the page, 3.98 on white, 3.19 on hover grey. The pink dot before "waiting on you" in light: 3.56 on the page. The ask rail in dark: 7.09 on the card. Figure units 5.04 (dark) and 4.95 (light). Words over the stat wash 7.67 (dark) and 7.17 (light).
- **life= against neutral**: 01, 04, 07, 09, 12 and 15 with life= are byte-identical (cmp) to fresh DSF=2 shots of colour5/neutral/index.html. Against colour5/neutral/shots-c, 01, 04 and 15 differ by 54,673, 54,800 and 38,097 pixels, the same counts the combiner found before this round, so the difference comes from shots-c being older than the neutral index.html (21:29 against 21:46), not from the layers. Small copies of shots-c 01 and life= 01 look the same.

Not checked: colour-vision simulation; hover states other than the hover card; contrast over the blurred page behind the frosted launcher; the tile pictures' marks on the white chosen tile (decorative repeats of the tile's words); picture 21 scrolled down.

## Not settled

- **Solid pills beside the ask.** In dark the timeline is now as bright as ref-1's. I judged that the ask still leads (it is larger, higher and has the white title and keys), but the timeline is the second loudest thing on Home. If the owner finds it too loud, the step down is 82% for the live stretch only and about 50% for the past ones.
- **The fixture.** The ask was raised at 14:11, but the session's facts say it started at 14:25. The rail starts before the window, so the timeline no longer says when the session began, but the session page still shows both times. Moving the start to 14:05 would settle it; that is a change to the shared fixture.
- **Light pills.** They stay pastel (20% fill), as critic 1 advised. They read less lively than dark.
- **Teal and green.** Garden teal (hue 195) and done green (hue 145) are 50 degrees apart, as before.
- **Kitchen in light** is a stronger orange (C .15) than the other light hues (C .10 to .12), because orange at the set's strength reads brown.
- **Plans** is still about 45% empty below its two rows. **Settings, Find and the Keys sheet** are unchanged apart from Find's plan bar order; no finding asked for more and L1 keeps their controls grey.
- **The hover card opens only with the mouse.**



## After verification (the coordinator's last pass)

The visual verifier judged the round ready to show (alive next to the pictures 4 of 5, not boring, not crowded, cohesive) and listed two important and six minor defects. All were fixed in the layer files, and the final pictures are in `shots-c/` (31 pictures) and `shots-c-single/<a|b|c>/` (01, 04, 09, 12, 15).

- Timeline pill labels no longer clip their descenders (`.lb-lab` line-height 16px).
- Home never scrolls because of the timeline: after the two folds there is a third stage, `lb-gone`, at any width. Checked for all nine asks at 1440 by 900 and 1000 by 700 in both themes: scroll 0 everywhere; the timeline is tight for the four-answer ask at 1440 and gone for it at 1000 by 700.
- All: the name column is wider (172 px, 190 px on Agents), so "garden-1 · studio" shows whole.
- The narrow window's "8 in the queue" is ink with the same pink dot as the wide form.
- "More" lost its three-dot icon. "Details" keeps the info circle.
- Light timeline pills are a 40% mix (was 20%, and 30% on Agents). Words on them measure 10.5 to 1; the pill's solid edge is 3.4 to 1 on the page.
- A session's log shows the open ask as "still open · 49m", not a clock range that disagreed with "Started 14:25".
- The scrim behind the launcher and the Keys sheet desaturates the page (saturate .25), so no coloured glow shows at the panel's edges.
- Dark launcher: on the white chosen tile the small pictures darken (brightness .6), so the dots keep more than 5 to 1 on white.
- `life-boot.js` also listens for a `message` event (`{ life: "ab", theme: "light" }`), so the review gallery can switch parts in the framed mockup.

Checked after these changes: no page errors on all 31 pictures and on the single-layer pictures; the keys on Home in both themes (1, Z, J, K, Space, Command-K, Escape); with `life=` pictures 01, 04, 07 and 15 are byte-identical to the neutral mockup shot at the same time.

Not settled, for the owner: whether to keep all three parts; the dotted display figures (Agents only); teal for garden beside green for done (50 degrees apart); the fixture's ask time (14:11) before its session start (14:25); Find, Settings and the Keys sheet are nearly unchanged; the timeline's hover card opens only with the mouse.

The review page is `colour6/gallery/index.html`, built by `tools/gal6-build.mjs` from `gal6-data.json` and `gal6-index.template.html`.
