This file describes round 6 of the look as a change from round 5. Where it and `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md` differ, the design wins.
# Round 6, "life": the approved look, as a specification

This file lists every value and rule of the approved look that differs from, or adds to, the round-5 look in `design/2026-12-23-one-at-a-time-design.md` (its "Look" section and tables). A writer can put it into the design without opening the code.

How to read it. "Was" is the round-5 value (measured on `colour5/neutral/index.html`, which matches the design's table unless a row says otherwise). Everything not named here stays as the design has it. Values were read from the built page `colour6/life/index.html` (computed styles, headless Chrome, 1440 by 900 unless a size is named), with the layer files (`tools/life-a|b|c.css|js`) and the notes as cross-checks; where the notes and the page differ, the page is used and the row is listed in section 7. Fixture names only: projects garden, kitchen, orchard; Macs laptop and studio. Dark and light are always given side by side as dark / light.

Three layers, one build: **a** colours, **b** the live picture, **c** depth. The owner approved all three together ("Yes, keep all three"). Where the design names "no tint", "no hairline" and "plain" it is amended as below: surfaces stay neutral grey (the notes' script check found red, green and blue equal in every surface, line and shadow token; I did not re-run it), but cards lose their hairline, corners grow, key caps and the main button get material, floating things get one deep soft shadow, and content gets colour and pictures.

## 1. Colour

### 1.1 What colour means (replaces the design's "One meaning per colour" and "Where colour appears")

| Colour | Means | Carried by | Never |
|---|---|---|---|
| Pink | Only "needs you" | logo, rail count, waiting counts, "Asking you" and "Needs you" pills, the waiting plan step, the open-ask rail on the timeline, the dot before "waiting on you" | text, a card fill |
| Project hue (teal, orange, blue) | That project | lettered discs, working dots, the strip's working chips, timeline pills and swatches, the usage-by-project bar, the project page's 24-hour bars and by-tool steps, launcher tile pictures | a plan's segments or step marks (now status), text, a card fill, border or button |
| Green | Done, or landed | done and partly done plan marks and segments, soft end pills, "Just landed" count and ticks, Find's answer ticks, the done step in a launcher tile picture | words (done words stay ink), a card fill |
| Red | A real failure | a step that was not picked up (ring, dot row, and the words "Not picked up"), plus today's offline, unsent and destructive uses | a project or tool |
| Ink steps | Everything else: focus, selection, links, toggles, live, plan and agent | words and marks | |
| Tools (Claude Code, Copilot, OpenCode) | Nothing: no hue of their own | meta-line marks stay ink3 shapes; the by-tool bar is three ink steps in tool order | a hue |

Checked by scanning every element on 13 screens in both themes: the only text in a colour is the red "Not picked up". No text takes a project hue or green, so `--pt-*` and `--ok-t` exist as tokens but paint nothing; a builder may leave them out.

### 1.2 Neutral steps (dark / light; "was" in brackets)

| Role | Dark | Light |
|---|---|---|
| Page and rail | #0A0A0A (was #0C0C0D) | #EFEFEF (same) |
| Card | #1A1A1A (was #161617) | #FFFFFF (same) |
| Inset | #2A2A2A (was #262628) | #F2F2F2 (was #F6F6F6) |
| Raise, hover | #2D2D2D, #303030 (were #2B2B2D, #303033) | #EBEBEB, #E6E6E6 (same) |
| Field fill | #0E0E0F (same) | #F6F6F6 (same) |
| Hairline, second line | #2A2A2A, #383838 (were #262628, #353538) | #E4E4E4, #E8E8E8 (were #DDDDDD, #E4E4E4) |
| Edge, field edge | #77777A, #666669 (same) | #858585, #8A8A8A (same) |
| Ink, ink2, ink3 | #F1F1F1, #B4B4B4, #989898 (same) | #1B1B1B, #525252, #676767 (same) |
| Figure unit (new `--fig-u`) | #8A8A8A | #707070 |
| Recommended tile; hover; hover edge | #3A3A3A; #404040; #4A4A4A (were #3A3A3D, #414144, #555557) | #FFFFFF; #FAFAFA; #C2C2C2 (same) |
| Other answers' hover edge | #444444 (was #444447) | #C4C4C4 (same; see section 7, not shown on Home's ask) |
| Answers in a waiting plan step | #303033, hover #363639; recommended #414144, hover #454548 (all same) | #E8E8E8, hover #E2E2E2 (were #EBEBEB, #E6E6E6); recommended white |
| Scrim; shade | rgba(0,0,0,.55) (same) | rgba(0,0,0,.14) (same) |
| Launcher panel (frost, new) | rgba(30,30,30,.74) | rgba(247,247,247,.80) |
| Launcher tile; hover; chosen result row (new) | #262626; #2E2E2E; #2C2C2C | #E8E8E8; #E2E2E2; #FFFFFF |
| Pink, soft, red | unchanged: #EB84BB, #4F253C, #F55F5E | unchanged: #D0507F (words #A63864), #FCDFE9, #A91610 |

Cards, panels, lists, the top search, the scope switch and the Agents stat tiles carry no hairline in dark; in light each keeps a 4.5% ring (`inset 0 0 0 1px rgba(0,0,0,.045)`) because white on #EFEFEF needs a trace. The page stays #EFEFEF in light because orchard's blue mark needs it for 3:1 (at #EAEAEA it drops to 2.92).

### 1.3 Status and hue tokens (dark / light)

| Token | Dark | Light | Used for |
|---|---|---|---|
| Teal, garden (`--p-garden`) | #2CC5C5 | #008F90 | marks, discs, pills, bars |
| Orange, kitchen (`--p-kitchen`) | #E49C59 | #C56604 (the older `life/a/notes.md` still says #B26E27; section 7) | same |
| Blue, orchard (`--p-orchard`) | #79B1F9 | #4C82C6 | same |
| Done green (`--ok`) | #7BC27E | #4D9351 | marks, segments, ticks |
| Done soft (`--ok-soft`) | #1B381C | #DBF3DB | end pill, "Just landed" count |
| Tool steps, in order Claude Code, Copilot, OpenCode (`--t-cc`, `--t-cp`, `--t-oc`) | #F1F1F1, #989898, #6E6E71 | #1B1B1B, #525252, #858585 | the by-tool bar |
| Project word tokens (`--pt-*`, unused) | same as the marks | #006E6F, #854F15, #345F95 | none |

The three dark hues share one lightness and chroma (OKLCH L .75, C .12; hues 195, 62, 255; green 145). Light hues sit at L about .59 to .61; kitchen is the one exception at C .15, hue 55, because orange at C .12 reads as brown. The fixture maps garden, kitchen, orchard to teal, orange, blue; the slot for a project still comes from the hash of its name, so a builder keeps three slots, not three fixed names. The design's slot names (Jade, Sky, Teal) become Teal, Orange, Blue.

| Project slot | Disc and mark, dark / light | Disc letter #0C0C0D, dark / light |
|---|---|---|
| Teal (garden) | #2CC5C5 / #008F90 | 9.22 / 4.96 |
| Orange (kitchen) | #E49C59 / #C56604 | 8.56 / 4.91 |
| Blue (orchard) | #79B1F9 / #4C82C6 | 8.82 / 4.95 |

### 1.4 Colour rules a builder must keep

- **A plan's progress is a status picture**, not a project picture: done = solid green; partly done = green 135-degree stripes (3 px green, 3 px green at 22% over the surface) with a 1.5 px green ring; needs you = pink with a surface-coloured dot (1.7 px radius) in the centre; to do = a 1.5 px outline in the edge colour (#77777A / #858585); not needed = a flat line in the edge colour; not picked up = a 1.5 px red ring with a row of red dots (1.1 px radius, every 4 px). Colour is never alone: the done step mark carries a surface-coloured 10 px tick, the missing one carries its dots and words.
- **The same plan reads the same everywhere**: Plans, Find, a plan, a session, a project and the launcher tile all draw the bar in step order (the page's old status-sorted order is gone from every bar).
- **Done words stay ink.** The soft pill is ink on the soft fill (11.41 dark, 14.64 light).
- **Marks that agree with their word**: the pink dot before "waiting on you", the green tick in "Just landed", the tool shape beside a tool's name (ink3, 13 px line icons, see 4.9).
- **Tools**: the by-tool bar is ink steps, 6 px tall, segments 2 px apart, capsule ends. Its legend keeps tool shapes in ink2 and its swatch `<i>` is hidden, so a bar step matches a legend row by order only (see section 7).
- **A project's page**: its by-tool bar uses lightness steps of the project's own hue, tied to the tool (Claude Code, Copilot, OpenCode), not to rank.

| Project's by-tool steps (cc, cp, oc) | Dark | Light |
|---|---|---|
| Teal | #8FE6E5, #2CC5C5, #008687 | #00494B, #006B6C, #008F90 |
| Orange | #FDC99B, #E49C59, #A25F12 | #761B00, #9D4100, #C56604 |
| Blue | #B0D8FF, #79B1F9, #3D73B6 | #003C7A, #295E9F, #4C82C6 |

(dark: lightness +.12 with chroma x .7, the hue, lightness -.2; light: lightness -.24, -.12, the hue. Kitchen has no OpenCode time in the fixture, so its bar has two segments.)

## 2. Type

The family, the weights (400, 500, 600, 700) and the 13 px floor stand, with two additions: the figure family is the same system face, tabular, tracked tight; and the dot-matrix figures are drawn, not typeset.

| Where | Round 6 | Was |
|---|---|---|
| Agents stat figure ("17h 5m", "1.9M", "3"), a project's agent-time figure | 46 px / 500 / -.035em / line 1.02, margin-top 8, ink | 32 px / 600 |
| Their units ("h", "m", "M", "working") | 18 px / 500 in `--fig-u`, margin 0 9 0 1 (none after the last unit); "working" starts .26em after the dots | 15 px / 400 ink2 for "working" |
| The three Agents stat figures' digits | dot matrix, 0.78 em tall (35.9 px at 46), ink; see 4.6 | n/a |
| A session's plan figure ("1" of "1 of 5 done") | 44 px / 500 / -.035em, unit "of 5 done" 15 px / 500 `--fig-u`, 8 px gap | text |
| Home queue count ("8") | 34 px / 500 / -.035em / line 30, ink; word "waiting on you" 14 px / 500 ink2 | grey pill count |
| Share of agent time ("42" and small "%") | 28 px / 500 / -.03em, "%" 14 px / 500 `--fig-u`; name 13 px ink, time 13 px / 500 ink2 | not present |
| Answer key digit | 17 px / 700 (was 16 px), the digit face is unchanged | 16 px |
| "1" of "1 of 8" on the ask | 13 px / 600 ink (rest 13 px ink2) | 13 px ink2 |
| Narrow window "8 in the queue" | the 8 is 13 px / 600 ink, then a 6 px pink dot | ink2 words |
| Main button | 14 px / 600 (was 500); Settings' Connect button 13 px / 600 | 500 |
| Timeline: title | Home 14 / 500 ink2; Agents and session 14 / 600 ink | n/a |
| Timeline: lane name | 12.5 / 400 ink2 (the lane of the ask in front: 500, ink); Agents 13 | n/a |
| Timeline: pill label | 11.5 / 500 ink (dark: 600, `--page` words); Agents 12.5; line height 16 so descenders are not clipped | n/a |
| Timeline: axis, "now" | 11.5 ink3 tabular; "now" 11.5 / 600 ink | n/a |
| Timeline: legend | 12 ink2 | n/a |
| Hover card | title 14 / 600, kind word 12 ink2, body 13 ink2 (line 1.4), meta 12 ink3 tabular | n/a |
| Project 24-hour picture | axis 11.5 ink3; note 12.5 ink2 with figures 12.5 / 600 ink | n/a |
| A session's log | row 13 ink; time 12 ink3; length 12 ink2 | n/a |
| Plans: step names | 12 / 400 ink2 (the waiting step 500 ink; not needed ink3); "Not picked up" 12 red | n/a |

Everything else (count 11, hint keys and count pills 12, meta 13, body 14, lead 15, section 17, ask title 26 / 500, page title 28 / 600) is as in round 5.

## 3. Corners, lines and shadows

### 3.1 Corners (px)

| Part | Round 6 | Was |
|---|---|---|
| Card, panel, list, stat strip, Agents timeline card | 26 | 20 |
| Launcher, Keys sheet, large pop-ups | 26 | 18 |
| Inset, option (answer tile), launcher tile | 18 | 14 |
| Answer key cap | 11 (34 px square) | 8 (30 px) |
| Control, row, queue row, rail button, strip item, quiet menu row | 12 | 10 |
| Launcher result row; result icon tile | 14; 10 | 12; 9 |
| Menu; tip; timeline hover card | 16; 10; 16 | 12; 8; n/a |
| Hint key (`kbd`) | 7 | 6 |
| Logo | 10 | 9 |
| Scope switch; its chosen part | 12; 9 | same |
| Tall pill, top search, file chip, kind pill, count | 999 (a field next to a tall pill: 22) | same |
| Plan-bar segment | 3 | same |
| Timeline pill; Agents pill | 6; 7 | n/a |
| Usage and share bar segments | 999 | same |

### 3.2 Lines

- No hairline on cards, panels, lists, insets, the Details group, file chips, the scope switch, the top search, quiet buttons, light count pills, light answer tiles and light launcher tiles. The fill step is the only separator. Light cards keep the 4.5% ring of 1.2.
- Hairlines that stay: the rail's right edge and the strip's top edge (`--line`), row separators in Keys (`--line`), the launcher's two dividers (`--line2`, inset 1 px top), fields (3:1 edge), the plan step's waiting block (1 px ring in `--line`), the timeline's track line and gridlines (`--line`), the usage panel's divider (1 px `--line`, 16 above, 14 below), the session log's row dividers (`--line`).
- A waiting plan step's block: inset #2A2A2A / #F2F2F2 with a 1 px `--line` ring.

### 3.3 Shadows and rims

| Thing | Dark | Light |
|---|---|---|
| Launcher, Keys sheet (`--c-float` and `--c-rim`) | `0 32px 80px -16px rgba(0,0,0,.85), 0 12px 28px -12px rgba(0,0,0,.6)`; rim `inset 0 1px 0 rgba(255,255,255,.08), inset 0 0 0 1px rgba(255,255,255,.06)` | `0 32px 80px -20px rgba(0,0,0,.30), 0 10px 24px -12px rgba(0,0,0,.16)`; rim `inset 0 0 0 1px rgba(0,0,0,.06)` |
| Menu, tip, Undo line, timeline hover card (`--c-float-sm`) | `0 18px 40px -12px rgba(0,0,0,.8)` plus the rim | `0 16px 36px -12px rgba(0,0,0,.26)` plus the rim |
| Side guide sheet | `inset 1px 0 0 --line, -28px 0 64px -24px rgba(0,0,0,.7)` | same at .22 |
| Cards, panels, lists, rows | none | the 4.5% ring only |
| Rail's current page | #2A2A2A, `inset 0 1px 0 rgba(255,255,255,.07), 0 4px 10px -4px rgba(0,0,0,.8)` | white, `0 3px 8px -3px rgba(0,0,0,.22)`; hover #F6F6F6 |
| Scope switch and its chosen part (top bar) | track #1A1A1A, chosen #2A2A2A with `inset 0 1px 0 rgba(255,255,255,.07), 0 2px 6px -2px rgba(0,0,0,.6)`; inside a card the track is the inset fill and the chosen part #3C3C3C (layer file only) | track #DEDEDE, chosen white, `0 2px 6px -2px rgba(0,0,0,.22)` |
| Selected queue row | #2A2A2A, no outline | white, `0 1px 2px rgba(0,0,0,.06)`; hover #F8F8F8 (dark hover: #1A1A1A) |
| Logo | gradient `rgba(255,255,255,.34)` to `.08` at 50% to `rgba(0,0,0,.06)` over pink; `inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.18), 0 2px 0 rgba(0,0,0,.35), 0 6px 14px -6px rgba(0,0,0,.7)` | same gradient; `... inset 0 -1px 0 rgba(0,0,0,.14), 0 1px 0 rgba(0,0,0,.1), 0 5px 10px -5px rgba(0,0,0,.35)` |
| Rail count badge (16 by 15, 11 px / 600) | pink with `linear-gradient(180deg, rgba(255,255,255,.38), rgba(255,255,255,0) 70%)`; `0 0 0 2px --rail, inset 0 1px 0 rgba(255,255,255,.45), 0 3px 6px 1px rgba(0,0,0,.5)` | same, drop `0 2px 4px rgba(0,0,0,.18)` |

Shine (a highlight inside the object) is only on small objects: key caps, the logo, the rail badge. No surface has a wash, fade or glow.

### 3.4 Key caps

| Key | Dark | Light |
|---|---|---|
| Plain answer key (34 by 34, radius 11, digit 17 / 700) | fill `linear-gradient(180deg, rgba(255,255,255,.20) 0%, .09 48%, .06 100%)`; digit ink; `inset 0 1px 0 rgba(255,255,255,.30), inset 0 0 0 1px rgba(255,255,255,.08), inset 0 -2px 0 rgba(0,0,0,.22), 0 2px 0 rgba(0,0,0,.55), 0 6px 12px -4px rgba(0,0,0,.7)` | `linear-gradient(180deg, #FFFFFF 0%, #FBFBFB 50%, #EFEFEF 100%)`; digit ink; `inset 0 1px 0 #fff, inset 0 0 0 1px rgba(0,0,0,.10), inset 0 -2px 0 rgba(0,0,0,.06), 0 2px 0 rgba(0,0,0,.07), 0 5px 10px -4px rgba(0,0,0,.22)` |
| Recommended answer key (the one bright key; no star, no badge) | `linear-gradient(180deg, #FFFFFF 0%, #F4F4F4 46%, #DCDCDC 100%)`; digit #141414; `inset 0 1px 0 #fff, inset 0 -2px 0 rgba(0,0,0,.16), 0 2px 0 rgba(0,0,0,.6), 0 8px 18px -6px rgba(0,0,0,.85)` | `linear-gradient(180deg, #4A4A4A 0%, #262626 46%, #141414 100%)`; digit white; `inset 0 1px 0 rgba(255,255,255,.28), inset 0 -2px 0 rgba(0,0,0,.3), 0 2px 0 rgba(0,0,0,.18), 0 8px 16px -6px rgba(0,0,0,.45)` |
| Hint key (`kbd`, 12 / 500, radius 7; not inside a button or the Undo line) | `linear-gradient(rgba(255,255,255,.14), rgba(255,255,255,.06))`; digit #D0D0D0; `inset 0 1px 0 rgba(255,255,255,.22), inset 0 0 0 1px rgba(255,255,255,.06), 0 1px 0 rgba(0,0,0,.7), 0 3px 6px -2px rgba(0,0,0,.6)` | `linear-gradient(#FFFFFF, #F2F2F2)`; digit ink2; `inset 0 0 0 1px rgba(0,0,0,.10), inset 0 -1px 0 rgba(0,0,0,.06), 0 1px 0 rgba(0,0,0,.06), 0 3px 5px -2px rgba(0,0,0,.16)` |
| Answer tile, plain | #2A2A2A, hover #303030 with a 1 px #444444 edge | #F2F2F2, no edge (hover: section 7) |
| Answer tile, recommended | #3A3A3A with `inset 0 1px 0 rgba(255,255,255,.06)`; hover #404040 and a 1 px #4A4A4A edge | white, ring `0 0 0 1px rgba(0,0,0,.07)`, drop `0 6px 16px -8px rgba(0,0,0,.22)`; hover #FAFAFA |

The tile grows 4 px (the 34 px key sets the line): an ask with three answers is 120.5 px tall (was 116.5), the ask card 453.6 (was 445.6).

### 3.5 Main button, quiet buttons, fields

- **Main pill**: 44 px tall (was 40), padding 0 22, weight 600, fill ink (#F1F1F1 / #1B1B1B), words #181818 / #FFFFFF. Buttons marked small are unchanged. Settings' Connect button is 40 px with padding 0 20.
- **Quiet buttons**: grey pills with no outline: #2A2A2A (hover #303030) / #DEDEDE (hover #D6D6D6). Quiet text buttons ("Details", "More", queue footers) hover to #2A2A2A / #F2F2F2 with ink words.
- **Fields**: a field in the same row as a tall pill is 44 px tall, radius 22 (the reply field); other fields keep 40 px and radius 20. Edge, fill and recess are as round 5.
- **Count pills**: grey count #2D2D2D ink2 (dark) / white ink2 (light), no outline; the waiting count stays ink on pink.

### 3.6 Launcher, Keys sheet, scrim

- **Scrim**: black at 55% / 14%, backdrop blur 18 px (was 6) and saturation .25, so no coloured glow shows at the panel's edge.
- **Panel**: radius 26, frost fill (1.2), no backdrop filter of its own, `--c-float` with its rim. The Keys sheet is the same panel. The body and foot are transparent with a 1 px `--line2` divider.
- **Tiles** (the Do next row): radius 18, 137 px tall, fill #262626 / #E8E8E8, shadow dark `0 10px 22px -12px rgba(0,0,0,.9), inset 0 1px 0 rgba(255,255,255,.05)`, light `0 8px 18px -12px rgba(0,0,0,.35)`; hover #2E2E2E / #E2E2E2, up 1 px.
- **Chosen tile**: white in both themes, lifted 3 px, words #141414, sub-line #555555 (18.42, 7.46), shadow dark `0 18px 34px -12px rgba(0,0,0,.9), 0 4px 10px -4px rgba(0,0,0,.6)`, light `0 16px 30px -12px rgba(0,0,0,.32), 0 3px 8px -3px rgba(0,0,0,.12)`. No ring in either theme.
- **Result rows**: radius 14; the icon is a 32 px key-like tile, radius 10, fill #262626 / white, rim `inset 0 1px 0 rgba(255,255,255,.07)` and `0 4px 10px -5px rgba(0,0,0,.8)` (light: `0 0 0 1px rgba(0,0,0,.05), 0 3px 8px -4px rgba(0,0,0,.25)`). The chosen row is #2C2C2C / white with `0 10px 22px -12px` at .9 / .3 and a top rim.

## 4. New elements

### 4.1 Home timeline ("Agents, last 30 minutes")

Placement: a second grid row under the ask and the queue, spanning both columns (1048 px at 1440; box x 228, y 602, height 192; margin-top 4). Third in rank after the ask and the queue: title and lane names are ink2, the ask keeps the white title and keys.

| Part | Spec (dark / light where they differ) |
|---|---|
| Head | 28 px tall, gap 12, margin-bottom 8; title left; legend right |
| Legend | 12 px ink2, 16 between keys, 6 inside a key. Working: three 6 by 10 chips (radius 2, 2 apart) in teal, orange, blue. "Waiting or quiet": 18 by 10 hatched swatch (radius 3). "Waits on you": an 18 by 3 pink rail (radius 2) with an 8 px dot at its right end |
| Lanes | One per session. Order: working, then quiet; the All view adds studio's sessions. Row 26 px (a lane with an open ask is 32: its pills move up 3 px); 128 px name column then the track. Track: a 1 px `--line` through the middle; gridlines at 25, 20, 15, 10, 5 minutes ago, dashed 1 px `--line` (20 and 10 solid), 3 px beyond the row top and bottom |
| Name column | grid 8 px dot, name, 9 px tool shape; gap 8; right padding 10; dot is the project's 8 px disc without a letter; the shape is ink3 at 90%; the name is a button that opens the session (not in the tab order, hidden from screen readers; the whole timeline has one text description) |
| Front lane | the session whose ask is in front: name in ink, weight 500 |
| Working pill | 20 px tall (19 in the folded stage), radius 6, padding 0 7, 1 px left margin; label 11.5 px. Dark: fill = hue 82% over the card (garden #32A3A3, kitchen #BB824E, orchard #6793CC, orchard computed), words #0A0A0A weight 600, no edge, no cap. Light: fill = hue 40% over the card (#ACD2D1, #ECC2A7, #B6CDEA), words ink weight 500, 1 px inset ring of the hue at 34%, a 3 px solid hue cap on the left. A pill that started before the window has a square left edge; a pill that runs to now has a square right edge |
| Waiting pill | hatched: -45 degree stripes 1.5 px on a 5 px period in ink3 at 40% (light 34%), 1 px edge in ink3 at 64% (light 82%); label hidden; radius 6 |
| Quiet band | one band across the lane, stripes 1 px on 6 px in ink3 at 22% (light 20%), 1 px edge at the same strength, label "Quiet 41m" in ink3 on a chip filled with the surface behind (page on Home, card elsewhere; radius 4, padding 2 6, 4 px left overhang) |
| Open ask rail | 3 px pink rail, radius 2 (square left end if the ask is older than the window), 1 px under the lane's pill bottom, from the ask's own time to now; an 8 px pink dot at now with a 2 px ring in the surface colour; 9 px hit area above and below opens the card; hover turns it #A63864 in light. It leaves the lane the moment the ask is answered and comes back on undo |
| Now line | 1.5 px ink, 26 px inside the body's right edge, from 6 px above the first lane to the axis; 8 px ink dot on top; "now" 11.5 / 600 under the axis, centred on the line |
| Axis | 20 px tall under the lanes; "30m ago" at the left edge, "20m" at one third, "10m" at two thirds, 11.5 px ink3 tabular, centred on their tick; left margin equals the name column |
| Pill labels | full label if it fits; else the short form ("Quiet", "Asks you"); else hidden (the pill stays hoverable) |

Colour in dark: working pills are the loudest thing on the timeline by design; if they prove too loud the owner's step down is 82% for the live stretch and about 50% for past ones (the notes' open point).

### 4.2 Timeline fitting stages and the narrow form

Home never scrolls because of the timeline. After each draw and on resize the page walks these stages and stops at the first that fits:

| Stage | Class | When | Result |
|---|---|---|---|
| Full | none | window wider than 1180 and Home does not scroll | the table above |
| Tight | `lb-tight` | wider than 1180 and Home scrolls | quiet lanes fold into one line beside the title (each: a 7 px dot, the name and "quiet 41m", 12 px ink3, 14 apart, 14 left of the title); rows 24, pills 19; the block moves up 12 px; head margin-bottom 2 (box 128 px tall) |
| Fit | `lb-fit` | still scrolls | the one-line form below (24 px) |
| Gone | `lb-gone` | still scrolls, any width | display none |
| Narrow form | (media query) | window 1180 or narrower | always the one-line form, with a 1 px `--line` above, margin 8 8 0, padding-top 12 (36 px in all); gone if Home still scrolls |

The one-line form: "Last 30 min" in ink2 13 px, then for each working session an 8 px dot, its name (13 px ink2) and a 120 by 10 lane ending in a 1.5 px ink now-edge; segments 10 px tall, radius 2 (working: solid hue; waiting: hatch 1 px on 3 px with a 1 px edge); the open ask is a 2 px pink rail under the lane with a 6 px dot; "2 quiet" in ink3 at the far right; 22 px between sessions. No labels, no legend, no hover card.

Measured at 1440 by 900 (dark): the three-answer ask is Full; the four-answer ask is Tight; with Details open, Gone. At 1280 by 800: Tight for every ask, Fit for the three- and four-answer asks. At 1000 by 700: the one-line form, and Gone for the four-answer ask. The queue's own count at 1180 and under is the compact line (4.8).

### 4.3 Hover card (mouse only)

| Part | Spec |
|---|---|
| Opens on | the mouse over a pill or the open-ask rail on Home, Agents and a session's lane; never on touch or keyboard; not in the one-line form |
| Box | fixed, 280 px wide, padding 12 14, radius 16, `pointer-events: none`, hidden from screen readers; fill raise (#2D2D2D) dark / white light; float-sm shadow and rim (3.3) |
| Head | the project dot (10 px) for work, the matching swatch for waiting, quiet and ask; title 14 / 600; kind word on the right (Working, Waiting, Quiet; for the ask, "Waits on you" as ink on the soft pink pill, radius 999, padding 2 8) |
| Body | one sentence in ink2, 13 px, line 1.4 (for the ask: "Asked 14:11, 49m ago. The session kept drafting while it waits for your answer.") |
| Meta | 12 px ink3 tabular: the span ("14:34 to 14:45 · 11m"; live: "since 14:54 · 6m so far"; ask: "open since 14:11 · 49m") in ink2, and "garden-1 · laptop" at the right |
| Position | above the pill, 10 px up, unless that would cover the ask card, Agents' range control, the timeline's head, or the stat tiles; then below. It also goes below when there is no room above. Left edge = pill left + the smaller of half the pill and 80, minus 24; clamped to 8 px from the left and 12 from the right; never lower than 8 px above the strip |
| Pill under the pointer | a 1.5 px inset ring: ink (dark), ink2 (light); the ask rail brightens |

### 4.4 Agents timeline, stat tiles and charts

| Part | Spec |
|---|---|
| Timeline card | first block under the page head (box x 252, y 171, 1000 by 262), `--card` fill, radius 26, padding 16 22 14, margin 4 0 14; title "Last 30 minutes" 14 / 600 ink; same legend |
| Lanes | row 34 (40 with an open ask); pill 24 tall, radius 7, 12.5 px, padding 0 9; name column 150 (190 in All), names 13 px; same dark and light pill colours as Home (dark 82%, light 40%; the 44% default in the layer file is overridden); never folds, even at 1000 by 700 |
| Stat strip | three equal tiles in one card (radius 26, no hairline), tile padding 18 22, 134.6 px tall (was 118.5); label 13 ink2, figure per section 2, sub-line 13 ink3; tile dividers 1 px `--line` |
| Dot-matrix figures | the three stat figures only, see 4.6 |
| Tile charts | drawn behind the text, never over it. Agent time and Tokens: an area across the whole tile, bottom-aligned, 58% of the tile's height, fill ink at 4.5% (light 4%), a 1.25 px line in ink at 22% (light 26%), no end dot; the points are hourly (24). Sessions now: 24 hourly bars (peak concurrent sessions) in the right half (50% to 12 px from the edge, 66% high), fill ink at 18%, the current hour ink at 55%, empty hours a 1.5 px stub, radius 1.5. At 1180 and under all three charts keep to the right 40% of the tile |
| By-project panel | first in the usage panel, above the by-tool line. A 14 px bar, segments capsule-ended, 3 px apart, flex weight = agent minutes, in the project hues (teal 398 px, orange 366, blue 185 of 956 at 1440). Under it one block per project (min-width 150, 36 right padding): share as a 28 px figure with a small grey "%", then an 8 px dot, the name (13 ink) and the time (13 / 500 ink2). Shares are whole numbers that add to 100 (largest remainder: 42, 39, 19). The divider and the by-tool line follow (4.5) |

### 4.5 The by-tool line

A 6 px bar (segments 2 px apart, capsule ends) in the three tool steps (1.3), then the unchanged legend (tool shape in ink2, name, time in ink weight 500, tokens in ink3), 13 px, gaps 6 22. On a project's page the same bar takes the project's lightness steps (1.4) and is 12 px tall, as before.

### 4.6 Dot-matrix figures

Drawn in SVG by script, only on the three Agents stat tiles (one figure per card, 46 px). Each digit, ".", "," and ":" is a 5 by 7 grid of round dots (radius .42 of a cell, one blank column between characters; "." is one column), 0.78 em tall (35.9 px at 46, a cell of about 5.1 px), in `currentColor` (ink). Units stay text (18 px / 500 `--fig-u`). The figure's text stays in the page in a visually hidden span, and the dots are `aria-hidden`, so a screen reader and a text search read "17h 5m". Not dotted, on purpose: a project's figure, Home's count, a plan's "1 of 5" (at 14 px the dots are 1.5 px and read worse; a lone "1" reads as a dotted line). Glyphs: 0 to 9 as the usual 5 by 7 dot-matrix shapes; the layer file holds them (`life-c.js`).

### 4.7 A project's page: 24-hour picture

Between the figure and the by-tool bar of "Agent time, last 24 hours". Height 52 with a 1 px baseline (`--line2`) inside it; 24 hourly bars (3 px apart), radius 2 2 0 0, minimum height 8% for a non-empty hour; empty hours are a 2 px stub. Dark: bar = project hue at 72% over the card; the current hour = the hue in full; empty hour #383838. Light: bar = the hue in full (garden #008F90, kitchen #C56604, orchard #4C82C6); the current hour = hue 72% over ink (#1F6C6C, #91511C, #3F6392); an empty hour is drawn as a 2 px stub in the project hue (see section 7). Under it: axis "24h ago, 12h, now" (11.5 ink3, 5 above); a note "Last hour **90m** across 2 agents" and "Quiet **9h** overnight" (12.5 ink2, figures 600 ink, 8 above), spaced left and right. Wording: "from 1 agent" for one; "across N agents" otherwise. Margin 2 0 16.

### 4.8 Plans, a plan, a session

| Part | Spec |
|---|---|
| Plans row | second line under the title: the plan's steps in order, each a 10 px chip (radius 3, 4 px apart, equal width; the waiting step 1.5 times as wide) with its name under it (12 px, nowrap, ellipsis). The old small sorted bar is hidden there. Row grid 14 | 1fr | auto, row gap 12, bottom padding 14 (row 111.6 px, was 64.6). A step that was not picked up adds a second line "Not picked up" (12 px, red, nudged up 5 px). Chips use the status marks of 1.4 |
| Plan page: bar | 12 px tall, segments 3 px apart, radius 3, one per step in step order |
| Plan page: step mark | 16 px: done = solid green with a surface-coloured 10 px tick; partly done = left half green, 1.5 px green ring; needs you = pink with a 4 px soft-pink halo; to do and not needed = 1.5 px edge-colour ring |
| End pills for done, partly done, answered | 22 px tall, padding 0 9 0 8, radius 999, fill `--ok-soft`, ink words 13 px, a 6 px green dot before the words (partly done: a 7 px half-filled dot with a 1.2 px ring). Other end words (To do, Not needed) stay plain ink2 |
| Session: plan panel | the bar as above, then the figure "1" (44 px) with "of 5 done" |
| Session: Last 30 minutes | a card panel (radius 26, margin-top 12) under the facts. Head: "Last 30 minutes" 14 / 600 and "27m working" 12.5 ink2 at the right. One lane (30 px row, pills 24, radius 6, 11.5 px, no name column), the open-ask rail under it, an axis and a now line flush to the right edge, then the log |
| Session log | newest first, 28 px rows, grid 18 px swatch, label, time, length (44 px), 10 apart, 1 px `--line` between rows. The open ask comes first: an 11 by 3 pink rail swatch, the ask's title in 600, "still open", "49m". Then each stretch: swatch (14 by 10 hatched or hue; working in the project hue), label (waiting in ink2), "14:54 to now" / "14:48 to 14:54" in 12 px ink3, length 12 px ink2 right-aligned |

### 4.9 "Just landed", counts, icons, queue head

| Part | Spec |
|---|---|
| "Just landed" count | a pill beside the heading: 20 px tall, padding 0 8 0 7, radius 999, `--ok-soft` fill, ink 12 / 500, a 9 px green tick before the number, gap 5. Pink counts mean "waits on you"; this green count means "done". It shows only when the list has rows |
| Row ticks | on each "Just landed" row and on Find's answer rows: the line icon in green, stroke 2.2 (16 px) |
| Meta icons | ink3 line icons, 13 px, stroke 1.6, round caps, 5 px gap, before: the ask's age (clock), a session row's Mac (laptop, studio), its subagents (two people), its plan step (plan icon). The ask's "Details" button carries an info circle (14 px, ink3, 6 px gap); "More" has no icon |
| Queue head | the count is the page's figure: "8" at 34 px in ink beside "waiting on you" (14 / 500 ink2) with a 6 px pink dot before the words; it sits in the head's own 40 px (figure box 30 px, 8 px up); "Queue" and the grey count stay in the page, visually hidden; Sort stays at the right. After an answer the figure counts down |
| Narrow window | "8 in the queue": the 8 in ink weight 600 and a 6 px pink dot after it |

### 4.10 Launcher tiles and ask rows

Each of the first three Do next tiles carries a small live picture between its icon and its words (14 px high, 130 px wide, 12 px above):

| Tile | Picture |
|---|---|
| Answer the next ask | the queue as 9 px project discs (no letters), 5 apart: eight here |
| See what agents do | one thin lane per working session (130 px wide, about 2.7 px tall, 3 apart, track ink3 at 22%), project-hue stretches where it worked in the last 30 minutes |
| Open a plan | the steps of the plan that needs you (the first plan if none does): flex chips 8 px high, radius 2, 3 apart, using the status marks of 1.4 |

The fourth tile ("Find something old") has no picture. Under the white chosen tile in dark the picture darkens (`brightness .6 saturate 1.35`) so its marks keep contrast on white; in light the picture is unchanged. An Ask result row shows its project's lettered disc (14 px, letter 9 / 700) inside the 32 px icon tile, in place of the grey inbox icon; a Project row does the same.

## 5. Behaviour rules a builder must keep

- **Timeline data**: a lane's pills are the session's last 30 minutes, labelled with what the agent did ("Read the plan", "Edit"); waiting is where it waited on something other than the owner; quiet is a band with its length; the open ask is the pink rail, never a stretch of the lane, because the session keeps working while it waits. The rail starts at the ask's own time even if that is before the window.
- **What leaves when an ask is answered**: the pink rail and its lane's lit name; the queue figure drops by one; undo (Z) restores both.
- **Home stages**: see 4.2. The timeline is the first thing to give way; it never pushes the ask, queue or strip. Details open on Home takes it to Gone at 1440 by 900.
- **At 1000 by 700 on Home**: the timeline is the one-line form (or gone), the queue is the compact line ("8 in the queue", J next, K back), On Agents nothing folds at that size: the timeline card, the three tiles (charts in the right 40%) and the by-project panel stay.
- **Hover card needs the mouse**: pills are not in the tab order; the one text description of the timeline (role img) lists each lane's work. A touch or keyboard user gets the same facts from the session page's log.
- **Home keys with the layers on**: 1 answers (queue 8 to 7, rail leaves), Z undoes, J and K move the front ask (the front lane's name follows only for a working session), Space opens and closes Details, Command-K opens the launcher with its three tile pictures, Escape closes it.
- **What switches with the theme**: working pill fill and words (dark solid 82% with page-coloured words, light pastel 40% with ink words, a ring and a cap), hatch strengths, the pill hover ring (ink or ink2), the hover card fill, key cap material (translucent white wash, or white; recommended white, or near-black), the card ring (none, or 4.5%), the launcher frost and scrim, the 24-hour bars (72% mix, or full), the chart alphas (4.5 / 22, or 4 / 26), tool steps (light to dark in dark; dark to light in light), the pink-dot and rail colour (the same token, `#EB84BB` or `#D0507F`).
- **What the All view changes**: the lane label carries the Mac for studio's sessions ("garden-1 · studio"); the name column widens (128 to 172 on Home, 150 to 190 on Agents); studio's sessions add lanes (four working lanes plus the quiet ones; Home goes Tight at 1440 by 900); nothing else on the timeline changes. Tool shapes share one column in the name grid.
- **Layers are separable in the mockup** (address `&life=a|b|c`), but the approved look is all three. With none on, the page is byte-identical to the round-5 mockup (checked by the notes for pictures 01, 04, 07, 15; not re-run here).
- **Settings, Find and the Keys sheet** only take the shared tokens, corners and key material; no layer added anything to them beyond Find's plan bar order and answer ticks.

## 6. Contrast (ratios measured from the computed values; the page script `tools/k6c-contrast.mjs` agrees for text)

| What | Dark | Light |
|---|---|---|
| Lowest text on the page | 4.91 (a recommended-answer detail in a waiting plan step, ink2 on #414144, unchanged) | 4.62 (a launcher tile's sub-line, ink3 on #E8E8E8) |
| Ink, ink2, ink3 on card | 15.41, 8.39, 6.03 | 17.22, 7.81, 5.66 |
| Ink2, ink3 on the lightest step it sits on (hover) | 6.37, 4.58 | 6.26, 4.53 |
| Figure unit on card | 5.04 | 4.95 |
| Words on the soft pills (ink on pink soft; on green soft) | 11.18; 11.41 | 13.84; 14.64 |
| Red words on card, on inset | 5.54, 4.57 | 7.48, 6.68 |
| Disc letter on each hue | 8.56 to 9.22 | 4.91 to 4.96 |
| Count on pink (#0C0C0D) | 7.96 | 4.78 |
| Project marks on card (lowest on the grey it sits on) | 7.62 to 8.20 (5.78 on hover grey) | 3.94 to 3.98 (3.16 on hover grey; 3.43 to 3.46 on the page) |
| Green mark on card | 8.17 | 3.74 (3.26 on the page, 3.00 on hover grey) |
| Pink mark on card, on page | 7.09, 8.06 | 4.09, 3.56 (the dot before "waiting on you", the ask rail) |
| Working-pill words (dark #0A0A0A on 82% fills; light ink on 40% fills) | 6.05 (orange) to 6.51 (teal) | 10.50 to 10.59 |
| Working pills against the card | 5.32 to 5.72 | 1.63 (the cap and ring carry it; the 3 px hue cap is 3.43 to 3.46 on the page) |
| Hatch edge on the card | 3.27 | 3.84 (3.48 on the page) |
| Tool steps on the card (cc, cp, oc) | 15.41, 6.03, 3.42 | 17.22, 7.81, 3.69 |
| Plain answer key digit on its cap (Home's tile) | 6.6 to 10.5 (the notes give 6.2 to 10.6 across tiles) | 14.98 to 17.22 |
| Recommended key digit | 13.4 to 18.4 (#141414 on white to #DCDCDC) | 8.86 to 18.42 (white on #4A4A4A to #141414) |
| Hint key digit (worst case, on a recommended tile) | 4.76 | 6.98 to 7.81 |
| Chosen launcher tile words | 18.42, 7.46 | same |

Exceptions, stated: the light chosen launcher tile and chosen result row are under 3:1 against the panel (white on a frosted near-white) and are carried by the lift, the shadow and the grey neighbours, as round 5 had it. The quiet band's edge (1.44 and 1.45 against the card) and the chart fills (area 4.5%, bars 18%: 1.45 to 1.7) are decoration: the label, the figure and the axis carry the meaning. The light done dot on its soft fill is 3.18 and the pink mark on its soft fill 3.28 (marks, with words beside them). Pill words on the 82% dark fills and on the light fills are computed (the page's contrast script cannot read a colour mix); the other rows were computed from the measured hex values, not from screenshots.

## 7. Where the notes and the page disagree (the page wins)

| Subject | Notes say | The page has |
|---|---|---|
| Light kitchen hue | `life/a/notes.md`: #B26E27, words #854F15 | #C56604 (`life/notes.md` has it right); words #854F15 |
| Home's queue figure | `life/a/notes.md`: 44 px pink | 34 px ink, pink only on the 6 px dot (`life/notes.md` has it right) |
| A project's agent-time figure | `life/c/notes.md`: dot matrix, like the stat figures | system face, 46 px (dots were dropped from it in the critics' round; `life/notes.md` has it right) |
| Working pill fill | `life/b/notes.md` and the layer's own default: 30% dark, 20% light, 44% and 30% on Agents | dark 82% on Home and Agents; light 40% on Home and Agents |
| Hover card shape and shadow | layer b's own rule: radius 14, `0 14px 34px -10px` | radius 16 and the shared float-sm shadow with a rim (layer c out-ranks it) |
| Tool legend | `life/a/notes.md`: the by-tool line keeps its legend "in steps of ink" | the legend's marks are tool shapes in ink2; the swatch element is hidden, so bar steps match rows by order only |
| A project's by-tool steps | `life/a/notes.md`: "the most time is the strongest step"; light kitchen #672800, #8C4B00 | steps are tied to the tool (Claude Code first), not to rank; light kitchen #761B00, #9D4100, #C56604 |
| Zero hours on a project's 24-hour picture, light | the layer file means a grey 2 px stub (`--line2`) | a 2 px stub in the project hue (a later rule out-ranks it); dark is grey #383838 |
| Plain answer hover and selected state, light, in the ask card | the layer file means the raise fill #EBEBEB on hover; round 5 had #EBEBEB with a #C4C4C4 edge | no change at all on Home's and a session's ask card (the card's own rule out-ranks the hover rule); the plan step's answers do change (#E8E8E8 to #E2E2E2). The design should state the intended hover and the owner has not seen it; this spec records the intent as raise #EBEBEB and leaves the edge to the builder |
| Details open on Home | `life/notes.md`: takes the one-line fold | Gone (a later stage was added; the view still scrolls 121 px because of Details itself) |

## 8. Not checked

Colour-vision simulation. Hover, focus and chosen states other than those tabled (answer, queue row, rail button, quiet button, tile, hover card, pill). Focus rings. Reduced motion and the 150 ms fade. Contrast over the blurred page behind the frosted panel, and of the small tile pictures on the white chosen tile (the notes give more than 5 to 1). Pictures 20 and 21 beyond the tables above. Sizes other than 1440 by 900, 1280 by 800, 1181 by 800, 1180 by 800 and 1000 by 700. Hover card on Agents and a session lane beyond the placement rule (measured only on Home). The Keys sheet's and Settings' inner rows beyond their tokens. The inside-a-card scope switch values (#2A2A2A, chosen #3C3C3C) and the menu, tip, Undo line and side-sheet shadows were read from the layer file only. Real data: all timeline lanes, charts and hours are invented fixtures; the real app needs its own source for the 30-minute stretches (what the agent did, waiting, quiet) and for per-hour minutes, tokens and concurrent sessions.
