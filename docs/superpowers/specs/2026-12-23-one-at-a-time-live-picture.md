# One at a time: sizes and wordings of the live picture

This file holds the sizes and wordings of the live picture as drawn in round 7, for the design beside it, `2026-12-23-one-at-a-time-design.md` (section 5, The live picture). Where this file and the design differ, the design wins. Where this file is silent, spec.md 4.1 to 4.10 (round 6) holds. Sizes are for Home; values for Agents and a session's page follow in brackets where they differ.

## The lean picture

- **Name column**: 150 px on Home, 172 on Agents, 194 in All and 212 on Agents in All. Round 6's 128 to 190 px fit shorter names than "garden · main".
- **Lane names**: the front lane (it owns the ask in front) in ink, 500; every other lane in ink2.
- **Quiet tail**: the waiting pill's hatch, -45 degree stripes 1.5 px wide on a 5 px period in ink3 at 40% (light 34%), with a 1 px edge in ink3 at 64% (light 82%). It has no label and is square where it joins its pill.
- **Working pill**: a quiet bar (the design's section 5, Look): a band of the project's colour with a 1.5 px ring and a 4 px cap at its start in the full colour, label in ink, 500. It replaces the dark 82% fill and the light 40% fill with a 1 px ring.
- **Quiet line**: in the axis row's name column, 12 px ink3 (12.5). On Home it is a button that opens Agents, turning ink2 and underlined on hover.
- **Tight**: lanes that neither work nor wait fold into one line beside the title, 12 px ink3, items 14 px apart, each with a 7 px project dot: "cellar · main quiet 19m".
- **One-line form**: "Last 30 min", then one small lane per session that works or waits. Lanes that do not fit give way, the last first and lanes waiting on the owner last, and are counted as "+N working" in ink2 before "N quiet" in ink3.
- **Legend**: "Working" with the project swatches, each a band and ring like the pills, "Quiet" with the hatch, "Waits on you" with the pink rail.
- **Empty line**: "No agent work in the last 30 minutes", 12.5 px ink3 on a 26 px line.
- **Pill label**: cut at the last whole word that fits, with one ellipsis and no space before it. Before the cut, trailing words from this list are dropped: a, an, the, and, or, of, to, for, from, by, with, then, into, at, on, in, each, its, their. Then trailing commas, semicolons, colons and full stops are dropped. A pill under 52 px wide, or with room for fewer than two words, has no label; its hover card carries the name.

## Wordings of the lean picture

- **Hover card**: the task name and its kind ("Working", "Quiet", "Waits on you"). A live pill adds the claim's detail and its subagents. A past pill adds "Handed over “…” at 14:48." when its claim ended with a done note, or "Asked “…” at 14:11." when it ended with an ask. A quiet tail says "No Agent Inbox call or tool use since 14:41." (OpenCode: "No Agent Inbox call since 14:41."), then "The claim ended 30 minutes after that." when it ended, and "Your message from 14:54 is not picked up yet." when one waits. A rail says "Asked 14:11, 49m ago." The foot gives the time, as "14:34 to 14:45 · 11m", "since 14:54 · 6m so far", "14:41 to now · 19m" or "open since 14:11 · 49m", and the lane with its Mac, "garden · main · laptop".
- **Session page**: the header "Working 26m of the last 30m" counts the solid time in the window. The log, newest first: the open ask, "still open"; each pill at full length; each quiet tail as "No sign of life"; "You answered “…”"; "Handed over “…”"; "Your message, not picked up yet" or "Your message, picked up 14:52". A session with nothing in the window shows one row: "Nothing in the last 30 minutes. Its last task: “…”".

## Marks

- **Event marks** (done, message): 13 px (15), on the lane's own line, with a 2 px ring in the page colour.
- **Done**: a 1.5 px green ring with a tick inside.
- **Message not picked up**: a speech bubble outlined in ink2 with a 1.3 px stroke, unfilled.
- **Open ask**: a 7 px pink dot where the rail starts, with a 2 px ring in the page colour.
- **Answered ask**: a 7 px ring (a 1.5 px ink2 edge) where it asked and a 7 px ink2 dot where the owner answered, joined by a 1 px ink3 line. The words "asked you · 3m" or "asked you" are 11 px ink3 on a 13 px line, shown only when the gap leaves 22 px to spare; they turn ink2 on hover.
- **Helper count**: "3 helpers", 11 px / 600, at the end of the running pill after a 1 px divider in the pill's word colour at 45%. The label is cut first to make room.
- **Waiting line**: "Stopped 14:11 to ask you" or "Waiting on you since 14:11", 12 px ink2 (12.5), then " · 49m" in ink3.
- **Live line**: 16 px high, 12 px type (12.5). The sentence is in ink2, then " · " and the turn words in ink3. It starts under the running claim, at most 40% in, or at the lane's left when that would leave its sentence under 150 px.
- **Lean lane with marks**: the rail runs 2 px under the pill. A lane with an open rail, or with an answered ask under a pill that kept working, is 6 px taller. The first working lane adds 20 px for the live line.
- **Hover-card lines**: 12 px ink2. The session page's line under its lane is 12 px ink2.
- **Last 24 hours band** (Home, This Mac): it sits 14 px under the timeline. The name column holds the caption "Last 24 hours" in 12 px ink2 with the figure in ink3. Then come 24 columns, 40 px tall at most and 3 px apart, with 2 px top corners. In dark each project's block takes the quiet bars' 24-hour tone (the design's section 5), and the current hour is at full colour. In light every block is full colour. An hour with no agent time is a 2 px stub in ink3 at 35%. The axis reads "24h ago", "12h" and "now" in 11.5 px ink3, 4 px below.
