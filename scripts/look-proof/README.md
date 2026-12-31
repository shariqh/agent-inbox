# look-proof: the proof tool

`look-proof` checks the Inbox page the way a person meets it: in a real browser, with real
mouse and key input, in both themes and at two window sizes (three for a case that names its own), and in three views. It starts its
own viewer and a headless Chrome, fills a fresh store through real MCP calls, runs a case's steps,
and writes a report and pictures. Every byte of state it makes lives in one temporary folder.

## Why it exists

A test that calls `element.click()` always reaches the element it names. A person's press
does not: when the page rebuilds a row between the press and the release, Chrome sends no click
at all, or sends it to an ancestor of the button, and the answer is lost. jsdom cannot show
this, because it has no layout and no real input. `look-proof` presses with real input events
at the centre of the element, records where the click lands, and reports a press that landed
anywhere else as "did not land". It also records whether the click was trusted, that is made by
the browser from real input: a press whose click landed but was not trusted (a page script calling
`el.click()`) fails as "not trusted", so it can never count as a press. And it measures what a
picture alone would miss:

- text contrast of at least 4.5 to 1, and 3 to 1 for the marks a case declares;
- controls whose boxes overlap where both can be hit;
- text clipped by a box that does not scroll, and content that passes the edge of a box that cuts nothing;
- boxes that must hold still through an answer and the polls after it.

## Only what is rendered

Every measurement skips what the page does not render, as a picture would. Checked in headless
Chrome 159 through the tool's own driver: an element inside a closed `<details>` has a full box
(`getBoundingClientRect()` gives it a width and a height, laid over whatever follows) and its
computed `display` and `visibility` are as usual, but its `checkVisibility()` is false, as it is
under `content-visibility: hidden` (the condition MDN lists for the method with no options). So the
contrast, overlap, clip and mark checks and the boxes a `still` step reads leave out an element
whose `checkVisibility()` is false; a page without the method (jsdom) has no layout to skip. What
is clipped away entirely paints nothing, so an element is skipped the same way when it or an
ancestor has a computed `clip-path` that is an `inset()` of 50% or more on every side (a pixel
inset, such as `inset(50px)`, is still measured), or the old `clip` of `rect(0 0 0 0)`, which
Chrome 159 computes as `rect(0px, 0px, 0px, 0px)`, on an absolute or fixed box, as the app's text
for screen readers only (`.visually-hidden`) has (the live test `skips text the app hides for
screen readers only, ...` checks it). To measure what a disclosure holds, a case opens it with a
real press and measures it open, with a picture of that state. The live test checks this on a
small page (`measures nothing in a closed details, ...`).

## What the clip and overlap checks count

The clip check looks at each box whose content is larger than the box on an axis that does not
scroll, and reports it only when something is really cut or really passes the edge. When an axis
cuts (`overflow` is `hidden` or `clip`), its size alone counts: content larger than the box is cut.
When the axis is `visible`, nothing is cut, so the box counts only if content passes a padding edge
of that axis by more than 1 px: left or right for x, top or bottom for y. A line of text taller than
its glyphs adds to the scroll size and paints nothing past the edge, so it is not a finding on its
own. What counts as content is text (by the rects of its lines), an image, svg, canvas, video or
form control (a button included, by its box), and any in-flow element, by its box, whatever it
holds: a status dot, a progress fill, a divider or a swatch counts as text does. An element
positioned `relative` or `sticky` is in flow. What does not count is an absolutely positioned
descendant with no text of its own, such as the inspector's resize handle; a pseudo-element, such as
Plan flow's connector line and any words drawn by `::before` or `::after`; and a fixed descendant.
Only the absolutely positioned element's own box is left out: what it holds is still read, so an
in-flow element inside it counts by its box.
A descendant that cuts cuts what it holds at its own edge, so text it hides does not pass the outer
box. A box that is itself a form control or an image is judged by size alone, because its content
lies in the browser's own tree. Text the app hides for screen readers is not counted, and a
`display: contents` wrapper, which has no box, is passed through. The report gives `spillX` and
`spillY` for each finding: how far content passes a padding edge of that axis (left or right for
`spillX`, top or bottom for `spillY`), whichever content passes farther, `null` when that axis was
judged by size alone. Each finding also gives `spillByX` and `spillByY`, the path of the element
whose box or text passes that edge farthest (for text, the element holding it), `null` when
nothing passes or the axis was judged by size alone.

The overlap check reports two controls only when both can be hit across the place where their boxes
cross. A control that a bar is drawn over there is hidden, not overlapped, but only while a person
could see it some other way. Under a sticky bar, that is once something under the bar has scrolled,
something that holds the bar: a sticky bar at rest on a page nothing scrolled does not count. Under a
fixed bar, that is while a scroll can still bring the control whole into the band between that bar
and the nearest other bar across the control's width that paints its own background (or the
window's edge): one box the control sits in, or the page, has that much left to scroll up or down,
at rest or after a scroll. A box other than the page shows the control only inside the part of its
own padding box that the boxes around it show, so only the part of the band inside that counts, and
the scroll must bring all of the control clear, even a part that box itself cuts off. A control no
scroll brings whole into that band, at the page's end, inside another fixed panel, in a box shown
too little beside the bar or too near the end of what its box can scroll, is an overlap. A layer that paints nothing (transparent or `opacity: 0`)
and a fixed control such as a floating button do not count as a bar. A bar counts only through its own paint: what a control inside it paints, or
anything inside that control, does not count. So a fixed wrapper with no background around a
floating button is not a bar, and a control scrolled under that button is still an overlap. Two
controls drawn over each other in one layer or one bar still overlap, and so does a control that a
bar covers only in part, where the crossing is not wholly under the bar. A control counts only by
the part its scroll boxes show: an ancestor whose overflow on an axis is not `visible` cuts it
there, and a control cut away entirely is not a control. An absolutely positioned control is cut
only by boxes on its containing-block chain; nothing above a fixed box cuts it. The live tests
`skips a control scrolled under a sticky or a fixed bar, and still reports two controls drawn over
each other`, `counts a clip where content passes the edge of a box that cuts nothing, and not a
handle or a drawn line`, `reports a control scrolled under a floating button whose wrapper paints
nothing, and not one under a bar that paints itself`, `skips a control its scroll box clips
out, and still reports two controls drawn over each other inside it` and `skips a control under a
fixed foot while the page can still scroll it clear, and still reports one stuck under it or inside
a fixed panel` check these rules on small pages.

## A press on a label

A label passes its click on to the control it names. Checked in headless Chrome 159 through the
tool's own driver: one real press on a `<label for="...">` fires two clicks, the first on the
label and then one on its control, at the same point, and both are trusted. A label that holds
its control fires the same pair. So when a `press` step's selector matches a label, the tool counts
a click on the label's control that directly follows the label's own click as part of the same
press: one landed, trusted press. The control is read from the label at the moment of each click,
so a control the page built again under a label that stayed still counts. A click on the control
alone is not a press on its label. The live test checks this (`counts a press on a label as one
landed, trusted press`).

## A press on a control built again

The page sometimes builds a control again between the moment the tool marks it and the moment the
click arrives: Home rebuilds its rows when a clock text changes, and the tab strip is drawn again
when data arrives. The click then reaches a fresh node at the same place. The tool marks the first
match and aims at it in one page call, so no page script runs between the mark and the aim; the
window left is from the aim to the click. A press has landed when exactly one trusted click reaches
the first match of its selector at the moment of the click. While the node the tool marked is still
in the document, the click must reach that node or something inside it, as above. Once the marked
node has left the document, the selector's first match at the moment of the click stands for it (a
label that stands for it brings its own control, as above), and the press step's result in
`report.json` says `rebuilt: true`. Everything else fails as before: a click on anything else (a
fresh node that no longer matches the selector, or a later match while an earlier one exists,
included), a marked node still in the document that was not the one clicked, a second click, an
untrusted click, a covered centre and an empty box.

`rebuilt: true` is neither a finding nor a problem, and it is not in `TODAY`: the press still proves
that real input at that point reaches the control its selector names. It is recorded so that a
control rebuilt under the pointer is never hidden. The live test checks both sides on a small page
whose button is built again on the pointer's move onto it, before the press (`takes a press on a
button built again under the pointer before the click as landed, and records rebuilt`, and `reports
a press as not landed when the button built again no longer matches the selector`). A control that
moves under the pointer is not that case: a tab strip whose Find tab shifts 36 px right when a count
is shown on the pointer's move leaves the aimed point in a gap, and the press is reported as not
landed (`reports a press as not landed when a count shown on the move moves the tab`).

## Writes and holds

The `writes` step reads what the page sent, not what the store holds. The recorder that counts polls also records
every `fetch` whose method is not GET or HEAD: its method, its path (no origin, query or fragment), whether it asked
for `keepalive`, and when it was sent. The call itself goes on unchanged, its arguments included, so a held write the
app sends with `keepalive: true` still reaches the server. Writes the tool's seed makes from Node are not the page's
and are not counted. A `writes` step takes everything recorded since the last `writes` step and starts again, so each
step counts its own span; a reload starts a new document and a new record.

Each write is timed from the press that started its hold. The recorder notes each trusted click inside an element with
`data-press-control`, the mark the app puts on every control that writes for an ask (`pressControl` in
`public/app.js`), and the k-th write of a span is timed from the k-th such click: `afterMs` in whole milliseconds,
and `from`, the control's `data-press-control` value. Writes and presses are paired in order only: a write past the span's last
press has `afterMs` and `from` null. A write that no click started, one a key or a timer started, shifts the pairing
when it comes before others: it takes the next press, so its time is measured from the wrong press, and every later
write moves onto the wrong press with it, so the time band the live test of a case judges fails. A hold undone between
two does the same. So a case that times its holds starts each one with a press on a control, and checks undone holds
in a span of their own, with `writes` `equals` 0. A
`writes` step comes only once every hold in its span has sent or been undone, after a `wait` that outlasts the 5 s
hold, never while a hold is pending: it would take that hold's press but not its write, and the write would land in
the next span with no press of its own, moving every later write of that span onto the wrong press. The step fails
only on the count; the live test of a case judges each `afterMs`.

The live tests "passes a keepalive write through to the network, and records it", "times a write from the press that
started its hold, and counts only writes", "counts no write from a page that never posts" and "times two holds each
from its own press" prove this on small pages.

## Whether the page fits

The `fit` step fails when the page scrolls: its scrolling element (`document.scrollingElement`) has a `scrollHeight`
above its `clientHeight`. In other-mac and guest the app shows the page under its 36 px hub strip
(`HUB_STRIP_HEIGHT` in `electron/hub-view.cjs`), while the tool gives the page the whole window, so `fit` first makes
the window 36 px shorter (`HUB_INSET` in `proof.mjs`), reads, and gives the window back whatever the read does. It
changes the window, so it may not run inside a `still` step. The overlap and clip checks still measure at the full
window.

The live tests "fails a page 1 px too tall, and passes one that fits" and "narrows the window by the hub strip in a
remote view, and gives the size back" prove this on small pages.

## The two commands

```sh
# every case in every view it runs, both themes and both sizes: --case once per case
node scripts/look-proof/proof.mjs run --out "$TMPDIR/look-proof-out" \
  --case scripts/look-proof/cases/home-today.json

# the same run as a test, one test per case and view, which also proves the press and overlap
# checks on small pages
npm run test:look-proof

# one case only, in every view it runs
npm run test:look-proof -- -t "<case>"

# the same run with forced colours emulated, its output in <out>/forced (see "Forced colours")
node scripts/look-proof/proof.mjs run --forced --out "$TMPDIR/look-proof-out" \
  --case scripts/look-proof/cases/home-today.json
```

`run` takes `--case <file>` (default `cases/home-today.json`), once per case, and `--view` (`this-mac`,
`other-mac`, `guest`), `--theme` (`dark`, `light`) and `--size` (`1440x900`, `1280x800`, `1000x700`), each one
or more times, to run fewer combinations. `--chrome <path>` names another Chrome. `--forced` runs
the same combinations with forced colours emulated (see "Forced colours"); it takes no `--attach`. It prints one line
per combination, `<id>: passed` or `<id>: failed: <first problem>`, each followed by how many
samples it could not measure (`(0 unmeasured)`; the report lists them), then the run folder and the
report, and exits 1 when anything failed.

`npm run test:look-proof` sets `AGENT_INBOX_LOOK_PROOF=1` and runs
`test/look-proof-live.test.ts`. Without the switch, or without Chrome at
`/Applications/Google Chrome.app`, its Chrome tests are skipped, so CI runs only the fast tests.
When a live test fails or times out, it first stops the proof command and waits for it to exit, then
every process recorded in its run folder's `pids.json` (each only when `ps` shows the whole recorded
command and its recorded start time), then keeps its folders, renamed with `-kept` at the end, and prints where they are. A
passing test removes its folders.

## The three views

- **`this-mac`**: the Inbox on the Mac it runs on. The tool starts one viewer as `laptop` and
  opens its own page.
- **`other-mac`**: the Inbox of another Mac, `studio`, as the owner sees it from their laptop.
  The tool starts one viewer as `studio` with its remote entry turned on: before the viewer
  starts, it writes `remote.json` beside studio's store (mode 0600), naming the host
  `studio.example.ts.net`, the owner's login `owner@example.com`, one paired device of the
  owner's and one guest. The page is served by that remote entry, through the app's own gate
  (`src/viewer-remote.ts`).
- **`guest`**: the same Inbox as a guest (`guest@example.com`) sees it, who was given the garden
  project only. The page reads its scope from `/api/version` and marks itself `html[data-guest]`.

On a real tailnet, Tailscale Serve stands in front of the remote entry and adds the person's
login, and the hub view in the app adds the pairing secret. The tool has no tailnet, so a small
proxy of its own (`startHeaderProxy` in `views.mjs`, on 127.0.0.1 only) does that job: it sets
the hub's `Host`, the Tailscale login and the pairing secret, rewrites a sent `Origin` to
`https://studio.example.ts.net`, and drops a `Tailscale-Funnel-Request`. Everything behind it,
the gate included, is the app's own. In the page, the app's hub view would give it a bridge
(`electron/remote-preload.cjs`) saying it is studio's; the tool sets a stand-in for that bridge
before the page's own code runs (`deskBridge`), so the top bar reads "studio's Inbox".

So the tool's `other-mac` and `guest` pictures show the real remote entry and gate, and the real
page as the hub serves it, inside a stand-in shell: not the app's window, not Tailscale. Two
pictures it cannot take at all, because only the app on the viewing Mac draws them:

- **the strip above another Mac's page**: the switch `This Mac · <other Mac> · All` that the
  viewing Mac's own page draws in the inset above the other Mac's view (`public/hub-strip.js`);
- **the All view**, where the viewing Mac's page shows both Macs' records together
  (`public/all-view.js`).

Take those two by hand, from the real app on two Macs:

1. Update the other Mac to the build under test first, then the viewing Mac.
2. On the viewing Mac, choose the other Mac in the strip. Expect its Inbox below the strip, with
   the other Mac's name pressed in the switch.
3. Take a picture of the window at 1440x900 and at 1000x700, in the dark theme and in the light
   theme: four pictures.
4. Choose All in the strip. Expect both Macs' asks on one page. Take the same four pictures.
5. Keep the eight pictures with the tool's report for the same build.

If something's off:

- No strip: the viewing Mac has no other Mac connected. Connect it in Settings and look again.
- The other Mac's name shows a status word instead of its page: it is not online. Wake it or
  check that it runs the same build.
- All shows one Mac's records greyed: that Mac's records are stale. Wait for it to come online,
  then take the pictures.

## What each case fails on look/1

The live test lists each finding exactly, by combination (`TODAY` and `KEPT_DIMS` in
`test/look-proof-live.test.ts`), so it passes on today's app and fails on any new, changed or fixed
finding, and on any line in neither list. When a release fixes one, take it off its list. No check is
loosened for them. A case may list an exception only for a pair of colours the owner approved, or a
kept dim (see "Dims kept on purpose"); each has its reason in the case file. No pull request may add
a line to `TODAY` for a surface it builds: every `TODAY` list is empty since the step that named the
kept dims, but look-timeline's, which hold the Quiet rows as the app draws them today (see its part),
and those that hold Home's queue as designed, and a test holds it.

Each case has its part below, ending with the number of lines it has in `TODAY`: over every
combination of the case, in every view, the number of different findings in each list. The live
test checks that number. A finding is one line per path and ratio in a state, so elements that
share a path and a ratio make one line, and a count of lines is not a count of distinct defects.

Three shapes are not findings: an absolutely positioned handle or a drawn line that reaches past its
box cuts nothing (the inspector's resize handle, Plan flow's connector); a control scrolled under a sticky bar
is hidden, not overlapped (under the top bar in look-plans' `archived`); and a line of text that is taller than its glyphs adds to a box's scroll
size without painting anything past its edge (the close button of an open card: its line is 32 px
in a 30 px box, its glyph's rect passes the edge by 1 px, and its ink ends 9 px inside). A person
looks at the first two (items 14 and 15 of "What only a person can check"), and at tight labels
with item 16.

### home-today

Three asks and one board row wait on Home, with two sessions at work. The case counts four lines in
the queue (`#needsYouList .queue-list > .nrow`, the board row too), brings the soil ask forward by
pressing its line, waits one poll, then presses its recommended answer. The wait is for the page's
guard: a pointer press on a new front ask's answers is ignored for 400 ms (L18), and one poll is the
tool's only wait. At 1000x700 the queue's list is drawn 0 high and hidden (L12), so no line can be
pressed: there J, three times, brings soil forward (the board row is in front, then fence, tomatoes,
soil). The answered ask leaves the queue for the With the agent fold, which opens to hold it while it
stays in front, so the case counts no soil line in the queue and sees the fold's summary, not the
ask's line. It then brings the board row forward and opens its Details with the foot's own button, so
each disclosure below is the board row's: at 1440x900 by pressing its line, at 1000x700 by T. T is
pressed with focus still on the answered ask's card, where the answer left it. Since release 6 the kitchen session's card is proved in `look-calm`: Home hides the lanes
while an ask waits. The kitchen session is moved back 2 minutes as it is seeded, so its lane on Home's timeline is
drawn from the first paint: the timeline's clock is the minute, and a fresh session's lane would join when the minute
rolls, which could fall inside the still. The soil answer waits under the Undo line, seen inside the still, and one write lands after it:
the three polls outlast the 5 s hold, so the case then sees the line gone and counts one write.

The findings below hold in all three views.

Each finding is named with the state it shows in, which is also the picture to find it in: `home`
(the first picture, measured over the whole page), `details` (the board row's card with its Details
open), `more` (the same card with its More open instead, measured for clipping and colour but not overlap:
More is a menu drawn over the card's compose area, and the overlap check compares boxes without
stacking), `decline-hover` (More alone, with the
pointer on its `Decline`, measured for contrast), `hover` (the card with More closed again and the
pointer on its plain answer, `Wait`, measured for contrast), `send-hover` (the card's reply row
alone, with the pointer on `Send`, measured for contrast), `rec-hover` (the card with the pointer on
its recommended answer, `Order now`, measured for contrast; the case then sees that answer numbered
(`[data-shortcut]`) while keys are hidden, and the picture shows whether its cap is drawn, since the
cap is a pseudo-element the tool does not see) and `keys-shown` (the card with keys shown, measured
for contrast).
Keys are shown with `F` and hidden again with Escape, and counted hidden, not with the top bar's
`Show keys` button: at 1000x700 the page has scrolled the card into view and the button lies under
the masthead, where no press can reach it. A measure of the card
alone would pass with both closed, since the card's own text and controls are always shown, so the
case sees each one `[open]` before its picture and counts Details closed again before it opens More,
and More closed again before the hover.

The hold keeps six boxes still through the answer and three polls, and the list's own box is the
first: `#needsYouList` above 1180 px, or the compact line at or below, where the list's box grows by
the footer's rows once an ask is answered (the compact line stays put); the queue's head above 1180 px or the compact line at or below (the head is
hidden when Home folds); the queue's count above 1180 px or the compact line at or below; `#agentSlot`;
and, since release 5, the strip's first shown item's dot. It holds the dot, not the item: the hold
renames kitchen's task, so the item's width changes on purpose, while its dot, at the item's left
edge after a count that stays `2 working`, does not move. The Home tab, the rail's first mark and the
top bar are not held: Home has no tab strip of its own now, and the frame is held by the frame's cases.
Since release 6 the sixth box is Home's timeline, `#homeTimeline`: an answer moves no lane and a poll never grows it.
With the board row's card in the queue, row 1 leaves the timeline no room at 1000x700 and it is not drawn
(`data-stage="gone"`), so there `#agentSlot`, which follows it in the page, stands in; a timeline that came back during
the hold would read as a move. Before the still, at 1440x900, the case sees `#homeTimeline:not([data-stage="gone"])`,
so the sixth box there is the timeline itself; at 1000x700 it is not drawn, as above.

- **Contrast, clipping and holding still**: nothing, in every state, including the four the controls
  step added (`decline-hover`, `send-hover`, `rec-hover`, `keys-shown`), but Home's queue as the design draws it
  (below), in `home` at 1440x900 in every view: three lines in each of those six combinations.

Home's queue as designed, the lines `QUEUE_AS_DESIGNED` in the live test, found wherever Home with an ask is measured
at 1440x900 (at 1000x700 the queue is its one compact line). The queue's figure: the count is 34 px on a 30 px line in
a 30 px box, as `design/one-at-a-time/spec.md` 4.9 gives it ("figure box 30 px, 8 px up"; "34 px / 500 / -.035em /
line 30"), so the count's glyph box, its font's ascent and descent, passes the figure's box by 5 px, though the box
cuts nothing and the numerals are drawn inside it: `clip` on `h2#needsYouTitle.queue-figure` and on its
`b.queue-count`. A queue line's title: one line ending in an ellipsis, as the design's queue row draws it, the whole
title in the line's tooltip: `clip` on `span.nrow-title`.

Gone with the depth step: the sidebar's tab strip at 1000x700 (a tab's count, 3.54 to 1 dark and
4.41 to 1 light, and a tab's name in the dark theme, 4.25 to 1), now that the sidebar stands on the
page ground and its current tab is the lifted tile; and the `Plan` glyph on a board row in the dark
theme (4.38 to 1), now that the selected row is the neutral lifted tile, not the accent wash. On the
page ground the rail's quiet name reads 3.1 to 1 dark (from 2.86) and 2.26 to 1 light (from 2.28):
the same name, still failing, for a later step.

Gone with the colour steps: in `details`, the `Plan · Spring plan` line in Details (3.86 to 1 light)
and the board id beside it (2.62 to 1 light, 3.45 to 1 dark), now solid grey steps in place of the
.55 fade; in `more`, the dark `Decline` button (4.25 to 1), now red words at full strength; and the
rail at 1440x900, where the quiet `kitchen` name (3.1 to 1 dark, 2.26 to 1 light) is a solid grey
step in place of the .5 fade, and the escalated count (4 to 1 dark) is the pink mark with its own
figures.

Gone with the green step: the card's `live` session name (3.74 to 1 light, in `details`, `more` and
`hover` at both sizes and in `home` at 1440x900), now ink words; the activity ribbon's green outcome
key (`●`, 3.26 to 1 light, in `home` at 1000x700), now a drawn green dot with no character; and, in
`home` in every combination, the outcomes card on the dashboard and its list, clipped while empty:
the empty `Just landed` list fits its 60 px row now that it holds no 110 px floor, so the list holds
60 px in 60 and the card 90 in 90.

Gone with the controls step: the board row's reply box (`textarea.reply-input`), 36 px of content in
34 px, in `details` and `more` at both sizes and in `home` at 1440x900, where that card is open by
itself, now that the field is 44 px and the app counts its 2 px of border when it sizes it; and the
fence and tomatoes asks, which moved up by 3.9 px when the soil ask opened and stayed there through
the three polls, in every combination, now that the board row's `Plan` glyph keeps a line height of
1 and no longer makes the row taller while it shows.

Lines in `TODAY`: 18.

### look-home-ask

Home with twenty asks waiting and one answered, oldest first (`agent-inbox-default-sort` is stored as
`oldest`, so the order does not rest on the default sort's tie rules): a short question (soil, whose first answer,
Loam, has a two-sentence detail and whose second has none, so `answer` and `details` show two tiles of one height
with the first sentence and then the whole detail under Loam), a
question whose headline, its next step, is past 90 characters, with four answers, a plan step with answers and a task step come first,
then sixteen plain questions (`q01` to `q16`), then `gate`, answered, which sits in the closed With
the agent fold. The case counts twenty lines in the queue, sees soil in front and takes `fit`, which
fails when the page scrolls, with each of the four shapes in front in turn (J moves to the long
question, the plan step and the task step, K goes back one, T goes to the first, each time with focus
on the ask's title). `fit` runs five times at 1440x900 and four at 1000x700: the last, after the
footer fold opens, is 1440x900 only, since an open fold pushes the page down at 1000x700.

`writes` runs four times, each expecting 0: on load, before any key or press (a page that writes by
itself fails here), after Enter on the card, after Space on an answer, and after a footer line brings
the answered ask forward. Tab puts focus on the first answer, which brings the context editor in (the
step sees `.reply-context-row.shown`); the picture `answer`, at both sizes, shows the card that way: the
card keeps its height (L2), the detail keeps three of its lines, or all of it when shorter, and the answer
area scrolls for the rest; `fit` then proves Home still does not scroll (L3). Space on the first answer's focus opens Details and Escape closes it. At
1440x900 only, Shift-Tab goes back from the answer to the front line and to Priority, Priority opens,
a press on the words of the Oldest choice (a real press on a label, which the browser blurs the radio
for) leaves the panel open on the same choice, the panel is measured alone and Escape closes it with
focus on its button; Priority is hidden at 1180 px and below, so none of this runs at 1000x700.

The footer's With the agent line opens, the answered ask's line is pressed and the ask comes forward
with no write; the footer is measured for overlap and clipping over the card. Last, T returns to soil,
pressed with focus still on the card's title, where the footer line put it; M opens More as a menu over the card
and measures `#needsYouList` for clipping (the picture `more` shows where it rises), and, at 1440x900
only, the queue's own list is scrolled with the wheel, the pointer is left on it and the box of one
line held still through a seeded poll and two more. The list is drawn 0 high and hidden at 1000x700
(L12), so a wheel or the pointer cannot be put on it there.

The pinned numbers: 20 queue lines; `fit` six times at 1440x900 and five at 1000x700; `writes` four
times; presses four at 1440x900 and two at 1000x700; `:focus` sees nine at 1440x900 and six at
1000x700.

At 1440x900, in every view, the three states measured over the queue (`queue`, `fold`, `more`) find Home's queue as
designed (see home-today): three lines each, nine in each of those six combinations.

Lines in `TODAY`: 54.

### look-home-timeline

Home with an ask in front and its agents' last 30 minutes under it, on this Mac and as the owner and a guest see
studio's from another Mac, oldest first (`agent-inbox-default-sort` is stored as `oldest`), so the soil ask is in front:
garden has worked for twelve minutes and asks two things, about the soil and the tomatoes; kitchen has worked for eight;
orchard worked for twenty minutes and finished, so its lane is quiet (its claim is moved back with `age`, silent, then
closed with `status` done). The claims are moved back with `age` and the two asks with `back`, so each pill and rail has
width: the timeline's now is the minute. Both asks are questions: a plan row's card is drawn taller, and with one in
the queue row 1 leaves the timeline no room at 1000x700. A guest sees garden alone.

The case takes the `home` picture and `fit`, which fails when the page scrolls (with the 36 px hub strip taken off the
window in the remote views). At 1440x900 it sees a working lane's pill (on this Mac and the other Mac's view; a guest
sees garden alone, which waits on its asks, so there it sees the waiting lane's pill) and the rail of an open ask on a
lane drawn 6 px taller (`data-tall`), both with the timeline at full or tight size; at 1000x700, where Home folds into one
line, it sees a pill in the timeline's one-line form (`data-stage="line"`). The last 24 hours show on This Mac only, so
in the other Mac's view and a guest's the case counts no band. At 1440x900 it then reads the pills and the rails back
against the server (`readback` modes `pills` and `rails` under `#homeTimeline`: each pill a span in history, inside the
window and drawn at its time; each rail an open ask, starting at its time and reaching now, and no open ask on a drawn
lane without one) and counts two rails, one for each of garden's asks. Then it measures the whole page.

The hold keeps five boxes still while the soil ask's recommended answer is pressed and three polls follow: the record
right after the press lands inside the answer's 5 s hold under the Undo line, and the second and third polls come after
the answer is sent. The five boxes: `#needsYouList` at every size (at 1180 px and below its one-line footer row is
reserved 32 px high, `--q-foot-h`, as tall as the fold the answer adds there, so the list does not grow), then
home-today's next three (the queue's head, or the compact line at 1180 px and below; its count; `#agentSlot`) and
`#homeTimeline`. After four more polls, well past the hold, the soil line has left the queue, and at 1440x900 the case
reads the pills and the rails back again and counts one rail: garden still waits on the tomatoes ask, and the soil ask's
rail is gone. It sees that rail with the timeline at full or tight size, then takes the `answered` picture and `fit`
again. The band's
sum is proved by `test/dom/home-timeline.test.ts` against the Agents page's own figure; the tool sees only that the band
shows. The press on the quiet line, which opens Agents, is proved there too: no seed op makes a listed session that is
quiet with nothing in the window.

At 1440x900, in every view, the one measure finds Home's queue as designed (see home-today): three lines in each of
those six combinations.

Lines in `TODAY`: 18.

### look-undo

Every way of handling an ask waits 5 seconds under the Undo line, on this Mac, as the owner sees studio's from another
Mac, and as a guest. Five questions and four steps of one plan (`Spring plan`, the second a task) wait, oldest first.
The recommended answer of the first is pressed, then the title of the ask that comes forward, and only then is the
line measured: it rises from transparent in 150 ms (calm motion keeps one-shots). Its words are seen after the
measure, so the measure ran inside the hold. Then each ask that comes forward is handled another way, and the line's
words are seen after each: for the owner Resolve, Dismiss, `Not now · 4h` and Pin from More, a step's typed answer,
its "I've done my part", and More's snooze and Pin on the last two steps (nine writes); for a guest, whose snoozes and
pins are inert, Needs clarification and Decline from More, two typed answers, a step's typed answer and its "I've done
my part" (seven).

The let-throughs come in three spans of two or three ways, each pressed in less than the 5 s hold: a held write that
lands loads the page and draws the card again, and a card drawn again between a press's button-down and button-up
takes the click with it. Each span is counted after a wait of four polls, because each held write that lands loads the
page once and the tool counts that load as a poll: two of the page's own polls in 5 s, plus one for each other hold of
the span, is the most that can come before the span's last hold has sent. The spans count 3, then 3 and 3 for the
owner or 2 and 2 for a guest, each write between 4,900 and 6,500 ms after the press that started its hold.

Two questions and a task step of another plan (`Autumn plan`) are seeded, and the first, `c1`, is brought forward: by
its line at 1440x900, and at 1000x700, where the queue's list is drawn 0 high and hidden (L12), by T, then J twice for
a guest, whose two older steps still wait. A guest's M opens More with Needs clarification and Escape closes it,
leaving focus on More's summary; N, pressed there (a closed summary keeps only Enter and Space as its own), opens a
note's editor, closed again with its Cancel. Then every way is undone, in turn, by the line's Undo button,
Z or ⌘Z: the rail's count for garden drops by one while each hold waits and comes back with Undo, focus comes back to the
ask's title, and More, left open when one of its items is undone, stays open over the ask that comes back, so its
summary is pressed only the first time. Tomorrow is pressed by the pointer on `c1`, whose card is shorter than the
first asks': the emptied Home measured row 1 again when the cancels' asks came, and More's list is taller than that card.
The list stays on the card and scrolls what does not fit, so before the press the case measures the open list with the
top bar (overlap and clip): a list that rose under the top bar would cross its field there, and the pointer's press
would find Tomorrow covered. The picture `more-open` shows More there. After two polls the cancels count no write. Home then holds
still through one more hold, with home-today's selectors and three polls (seeing at 1440x900, right before it, that
Home's timeline is drawn, `#homeTimeline:not([data-stage="gone"])`; at 1000x700 the board rows' cards leave it no room): Send alone sends the draft typed and undone
earlier, which Undo kept, and the still's span counts one write. Last, for the owner, the launcher's Dismiss holds the
ask now in front, `c2`, and its span counts one write, with no press to time it from.

A pointer press on an answer or a pressed control of an ask that has just come forward is ignored for 400 ms (L18). A
press step waits 150 ms after its click and a key step none, so the case puts three presses, or a poll, between each
step that may bring another ask forward and the next press on its controls; the spare presses are on the title of the
ask in front, which proves that ask is the one in front.

The spans: the let-throughs (3, 3 and 3 for the owner; 3, 2 and 2 for a guest), the cancels (0), the still (1), the
launcher (1, the owner's views) and, two polls after the case's last write and before the last picture, a last count
(0), so a late second send is counted too. The live test checks each let-through and the still's write against the band
of 4,900 to 6,500 ms, each let-through's route by its press, and that every press landed by real input.

Lines in `TODAY`: 0.

### look-plans

Plans with one plan, `Spring plan`, holding a step of every status (done steps are shown through the
case's `storage`), and an archived plan, `Autumn plan`. The case opens the plan full with a press on
its summary and sees one step of each status before it measures. Each finding is named with its
state: `plans` (the plan full), `step` (the in-progress step's detail open), `answers` (the answers
of `Order seeds`, a step waiting on the reader, open too), `answer-hover` (the pointer on its plain
answer, `Wait`, measured for contrast only), `rec-hover` (the pointer on its recommended answer,
`Order now`, with the open panel measured alone for contrast), `keys-shown` (keys shown with `F`,
the open panel measured alone for contrast, then hidden with Escape), `archived` (the archived plans open)
and `flow` (Plan flow open over the page). Every state but `rec-hover`, `keys-shown` and `flow` is
measured over the whole page, and a step's panel stays open once opened, so most findings repeat
from one state to the next. Plan flow covers
the page with a scrim, so `flow` measures Plan flow alone (`#missionbox`, which holds its scrim, its
dialog and its step detail): the page under it cannot be used, and the state before measured it. In
the guest view the owner's approval step, `Approve the budget`, is someone else's
(`tr.board-row.waits-other`); the owner's views count none.

It sees each state of the plan's bar (done, in progress, to do, not needed and missing in every view,
needs you in the owner's two views, someone else's in the guest's) and the word Missing before it
pictures `plans`, and it measures the plan marks as marks: the bar's segments (never a not-needed
one, which only a gradient draws and which has no fill to measure) and `.step-mark`.

Its one exception, with its reason in the case file, is a `colours` one: the partly-done stripes
(`.plan-seg[data-state="progress"]`), whose pale stop is the spec's 22% mix of green into the card
and no family token; the green ring and the green stripes carry the state.

- **Contrast and clipping**: nothing, in every state, including `rec-hover` and `keys-shown`.

Measured alone, Plan flow overlaps nothing.

Gone with the depth step: the sidebar's tab strip at 1000x700, in every state but `flow` (a tab's
count, 3.54 to 1 dark and 4.41 to 1 light, and a tab's name in the dark theme, 4.25 to 1), now that
the sidebar stands on the page ground and its current tab is the lifted tile. The plan is a card on
the new card fill and Plan flow a panel, so a step's open button reads 2.24 and 3.51 to 1 dark (from
2.14 and 3.33) and 2.26 and 2.5 to 1 light (from 2.21 and 2.45), and an empty result 2.03 to 1 dark
(from 1.92) and 1.76 to 1 light (from 1.71): the same controls, still failing, for later steps.

Gone with the colour steps: a step's open button, in every state but `flow` (2.24 and 3.51 to 1 dark,
2.26 and 2.5 to 1 light), and the open step's own (3.51 to 1 dark, 2.5 to 1 light), now a solid grey
step in place of the .4 fade; the archived plan's count (4.01 to 1 dark, 2.88 to 1 light) and its
`complete` badge (2.26 to 1 light), now grey words with no archived fade; Plan flow's empty result
(2.03 to 1 dark, 1.76 to 1 light), now a solid grey step in place of the .4 fade; and the rail's
escalated count (4 to 1 dark), now the pink mark with its own figures.

Gone with the type step: in the guest view at 1000x700, each step's note, which names whose step it
is (`td.row-note.has-who`), in every state but `answer-hover` and `flow` (15 lines in each theme),
now that the guest's who column is 12em under 1280 px and holds the name.

Gone with the controls step: the open panel's reply box (`textarea.reply-input`) in `step`, `answers`
and `archived`, in every combination, now that the field is 44 px and the app counts its border when
it sizes it.

Lines in `TODAY`: 0.

### look-find

Find with an answered ask, a done note and a plan in garden, searched three times: `soil` (state
`answer`), `Spring` (`plan`) and `Beds` (`done`). Each search waits for its own results before its
`see`, and each is cleared with Backspace before the next. The three states find the same, in all
three views. Find's page title is text for screen readers only (`h1#pageTitle.visually-hidden`),
which paints nothing and is not measured.

- **Contrast**: nothing, in every view and at both sizes.

Gone with the depth step: the tab strip at 1000x700, in all three states (a tab's count, 3.54 to 1
dark and 4.41 to 1 light, and a tab's name in the dark theme, 4.25 to 1), now that the sidebar
stands on the page ground and its current tab is the lifted tile. On the page ground the rail's
quiet name reads 3.1 to 1 dark (from 2.86) and 2.26 to 1 light (from 2.28): the same name, still
failing, for a later step.

Gone with the colour steps: the rail's quiet `garden` name at 1440x900 (3.1 to 1 dark, 2.26 to 1
light), now a solid grey step in place of the .5 fade.

Lines in `TODAY`: 0.

### look-agents

Home and Agents with seven projects at work, one session each, across Claude Code, Copilot and
OpenCode, in the order the case seeds them. Three done notes landed with an outcome (the agent
resolved each one), and two asks were answered; since release 6 those two are in the closed With
the agent fold on Home, so no step measures them and none of their lines is kept. The three sessions that wrote the notes are moved
back 25, 20 and 15 minutes after their notes (a later call would set the last call back to now), so
their cards read `last call 25m ago`, `20m ago` and `15m ago`.
The case waits one poll, for the history that Just landed and the ribbon read. It counts seven
session cards on Home for the owner and one for a guest, given garden only, and sees `Beds dug` in
Just landed shown, not only built, before the `home` picture. Then `G L` goes to Agents, with its
heading focused: the case counts the cards there again, sees the agent time tile (release 5 took
the activity total's place with it) and the ribbon of Today, which is on Agents now, before the `agents` picture, presses the first session card and sees
its page (`#dashFocus`) shown before the `session` picture, and goes back to Agents with Esc. Each of
the three states (`home`, `agents`, `session`) is measured over the whole page.

In the owner's views it also sees a stone disc before the `home` picture: on a fresh profile the
seven projects take the six colour slots and stone, whatever order they are first painted in. The
project discs are marks, measured at 3 to 1 on their ground (`.project-disc:not(.nrow.answered *)`).
After the `agents` measure, in the owner's views at 1440x900, a `cvd` step measures 35 pairs: every
two of the seven slots' discs (10 apart in normal vision, 6 under each simulation), and each disc
with the pink brand mark and with the ribbon's green outcome mark (12 and 6). It runs on Agents,
since the ribbon is drawn there and no longer on Home, so both marks of every pair are on the page.
A guest sees one project, so one disc, and the colours are the same at both sizes.

Its exceptions, each with its reason in the case file:

- **Colour vision, told to the owner before they chose the colours**: teal and pink, dark, for
  green-blind eyes; and in light, gold and orange, gold and sand, sand and stone (normal vision, gold
  and orange for both simulations too), sand and done green (green-blind), and gold and done green
  and stone and pink (red-blind).
- **Colour vision, named in the design's close colours**: teal and done green, in both themes, in
  normal vision.
- **Colour vision, shown to the owner afterwards and kept**: orange and done green, dark, for
  green-blind eyes; orange and sand, light, in normal vision; gold and done green, light, in normal
  vision (for red-blind eyes this pair was on the list the owner was told before).
- **Contrast and colours, a kept dim (answered row)**: an answered row's disc
  (`.nrow.answered .project-disc`), drawn at the row's .7 opacity.

- **Contrast, the session page**, in `session`, light theme: the message box's send button,
  disabled while the box is empty, 3.54 to 1. A kept dim (disabled control), listed in `KEPT_DIMS`.

With an outcome listed, Just landed is not clipped.

Gone with the depth step: a tab's name in the tab strip at 1000x700, dark, in every view and both
states (4.25 to 1), now that the sidebar stands on the page ground and its current tab is the lifted
tile. On the new grounds the same texts still fail with other ratios: the rail's quiet names (from
2.86 dark and 2.28 light) and the session panel's `Answered` tag (from 3.74 dark and 3.4 light),
which later steps removed, and the answered asks' chips (from 2.89 and 3.63 dark, 2.66 light), times
(from 3.56 and 4.16 dark, 2.78 light) and dismiss button (from 3.78 dark and 3.24 light), which are
kept dims (answered row).

Gone with the colour steps: the rail's quiet names at 1440x900 (3.1 to 1 dark, 2.26 to 1 light), now
a solid grey step in place of the .5 fade; the session panel's answered ask (4.33 to 1 dark, 3.67 to 1
light) and its `Answered` tag (3.61 to 1 dark, 3.25 to 1 light), now that the .8 fade is gone; and the
panel's `Working` state (3.13 to 1 light), now ink in place of green. Each answered ask's time lost
its own .65 fade for a solid grey step, but it sits under the answered row's dim, which stays, so it
still fails with other ratios: 3.21 and 3.85 to 1 dark (from 3.87 and 4.18), 2.78 and 3.01 to 1
light (from 2.83 and 2.91).

Gone with the green step, in the light theme, in every view and both states: each outcome's arrow in
Just landed (`button.dashboard-outcome::after`, 3.26 to 1), now a drawn green tick at the row's end;
the ribbon's outcome key (3.26 to 1), now a drawn green dot; and its outcome marks (3.35 to 1), now
drawn dots with no character. A guest finds nothing.

Changed with the controls step: the session panel's disabled send button, now a quiet pill on the
quiet fill, reads 3.54 to 1 light (from 3.74): the same button, still failing as a kept dim
(disabled control).

Lines in `TODAY`: 0.

### look-strip

The strip in the bottom slot, in all three views. Four sessions are at work: garden's, the newest;
workshop's, with a long task; kitchen's, asking; and orchard's, with a helper and no activity for
15 minutes. Attic's is quiet and asking, and porch's is quiet and not asking. Garden's is moved back
one minute, so its age reads `1m` and not `now`, and keeps its width through the hold (the ages use
tabular figures). States: `strip` and `session`.

Five items for the owner (four at work and one quiet session asking) and one for a guest. Two
readbacks check each item against the page's own sessions. One `measure` of the strip at 1000x700
checks that no item is clipped, since an item cuts its task at a word and never clips (T4). The
`still` holds the slot, the count, the first shown item and the rest through a session that starts
and one that ends, over three polls. The first shown item opens its page, and Esc goes back.

Two steps prove in a real browser what a DOM test cannot see, since the page hides an item and its
mark with a `hidden` attribute and a stylesheet rule. In the owner's views at 1000x700 the case sees
`+N working` shown, so at least one item gave way, before the strip's `measure`: an item that gave
way and were still drawn would push the strip's list, which cuts what overflows it, past its width,
and the clip check would report it. In a guest's view, at both sizes, the one item (garden's, never
asking) must read exactly `Weeding the beds garden · 1m`: a drawn element's text leaves out what is
not drawn, so it would end in `asking you` if its hidden mark were drawn.

The dots of working items are marks, measured at 3 to 1 on their ground
(`.ag[data-working="true"] .ag-dot`). A quiet item's dot is a ring drawn by a box shadow, which
has no fill the tool can measure, so a person checks it in the pictures.

- **No Quiet row on Home**: in `strip` the owner has kitchen's and attic's asks waiting, so Home
  hides its lanes, Quiet rows included, and the page's measure finds none of their cuts (look-timeline
  finds them on Agents). A guest is given garden's session alone and has no Quiet row.
- **Contrast, the session page**, in `session`, light theme, in the owner's views: the message box's
  send button, disabled while the box is empty, 3.54 to 1. A kept dim (disabled control), listed in
  `KEPT_DIMS`, as in `look-agents`. A guest's page has no message box.
- **Clipping, Home's queue as designed**: in `strip` at 1440x900, in the owner's views, the page is
  measured with kitchen's and attic's asks waiting, so it finds the queue's figure as designed (see
  home-today and look-rail-few): two lines. A guest has no ask, so no queue head.
- **Contrast, clipping and overlaps**: nothing else, in every view.

Lines in `TODAY`: 8.

### look-cards

Agent cards with the mesh on: the `mesh` seed writes a `mesh.json` with one agent and no address,
which the viewer marks invalid and never contacts. In this-mac and other-mac (the remote entry
serves the owner's mesh routes), the case sees the Agent cards tab shown and presses it, sees a card
and takes the `cards` picture, then presses the card and sees the agent's page before the `agent`
picture. A guest's viewer has no mesh: the case sees `html[data-guest]`, counts no Agent cards tab
by the selector the owner's views see, and measures Home as `home`.

The set-up pages are not in the case. The Marketplace's `Add by address` button, and every set-up
page, show only when the desktop app's mesh bridge (`window.agentInboxMesh`) answers that this Mac
can set an agent up. A browser has no such bridge, so the button has no box to press. A person
checks the set-up pages by hand.

- **Owner's views**: in `cards` and `agent`, nothing.
- **Guest**: in `home`, nothing, as in look-calm.

Gone with the depth step: a tab's name in the tab strip at 1000x700, dark (4.25 to 1), in every
view, now that the sidebar stands on the page ground and its current tab is the lifted tile. On the
page ground the rail's quiet name reads 3.1 to 1 dark (from 2.86) and 2.26 to 1 light (from 2.28):
the same name, still failing, for a later step.

Gone with the colour steps: the rail's quiet `garden` name at 1440x900 (3.1 to 1 dark, 2.26 to 1
light), in every view, now a solid grey step in place of the .5 fade.

Gone with the green step: the guest's `home`, where the empty outcomes card and its list were
clipped at both sizes and the ribbon's outcome key failed contrast in the light theme (3.26 to 1):
the list fits its row and the key is a drawn dot, as in look-calm.

Lines in `TODAY`: 0.

### look-sheets

Settings and the sheets, with one ask in garden, in all three views. The case presses the gear, sees
Settings shown and waits one poll, then counts what each view draws: eight groups in the index and
eight Guide links beside the groups' headings on this Mac (Projects since release 7), three (General, Inbox and Google Drive) in
the other Mac's view, where Drive's card names "studio’s Inbox", and two (General and Inbox) for a
guest, who has no Drive; Opening files, Macs, Agents and Updates only on this Mac, and no fold open.
It takes the `settings` picture and measures Settings over its own panel (`#setup`: the index, each
group's heading and Guide link, the groups' cards and their rows), the page heading it names
(`#topbar .page-heading`, "Settings") and the gear that closes it (`#gear`), not over the whole page:
while Settings is open the app keeps the rail dimmed to a third of its opacity
(`body.settings-open`), on purpose, so a person judges the dim (item 13 of "What only a person can
check") and it is not recorded as a finding.

Then it presses each group the view has in the index, in order, and sees that entry marked current
and the group's heading focused; with the pointer on that group's Guide link it measures Settings
for overlap, so no control lies over another wherever a press leaves the page, and it takes the
`settings-end` picture at the last group. On this Mac it then proves the index sticks: it presses
Inbox, and while it wheels the window 400 px down and presses Updates, the index holds still through
a poll, and Updates is current. It presses `G` `S`, which brings the page to its top, waits one
poll, then presses Tab and sees General's entry focused (that the index is one Tab stop is pinned
by `test/dom/settings-groups.test.ts`, since a plain Tab lands on General either way); ArrowDown
focuses Inbox's entry and makes Inbox current, and Tab goes on to Inbox's heading. It opens Agents'
fold and wheels the page 200 px so the fold's row clears the bottom slot (`fold`, measured with all
four checks), presses Updates, closes Settings with the gear and opens it again, and sees General
current with every fold closed. That it opens at the top is pinned by
`test/dom/settings-views.test.ts`, not here: Home in this fixture is about one window tall and at its
top, so closing Settings already brings the page back there. In every view, from the page's top (the other Mac's view
and a guest's wheel back up to it), it adds an ask and presses the Count tokens switch while the
index and a group's heading hold still through three polls, then sees the switch off.

Last, with the pointer on General's Guide link it measures that link alone for contrast
(`guide-hover`), presses it and sees the guide sheet before the `guide` picture, measures the sheet
alone, and closes it with its close button. On this Mac at 1440x900, where the sheet pushes the page
aside, it opens Updates' guide and puts the pointer on the Count tokens switch, which fails if the
sheet covers it, closes the sheet and sees the keyboard back on Updates' Guide link. It closes
Settings with the gear, counting it closed, then presses the Keys icon (`#keyboardHelp`) and sees
the keyboard sheet before the `keys` picture, measures the sheet again for contrast with the pointer
on its `Show keys on this screen` button (`keys-hover`), and closes it with Escape. The guide sheet
and the keyboard sheet lie over the page, so each is measured alone (`#guideSheet`, `#keyboardbox`).
No press changes the theme. Settings, the guide sheet and the keyboard sheet find nothing.

The tool sees a page with no desktop bridge, so the gate checks by eye what it cannot reach: Google
Drive, Macs and Updates in their real states in the app, each with its fold open; the gear in the
other Mac's view and in a guest's, which opens this Mac's own Settings; Settings over the All view;
and a guest whose first version read is refused, who sees a refusing Google Drive group at once.

Lines in `TODAY`: 0.

### look-dialogs

The archived projects over Home, with two asks and a handoff (`Gate hung`, a done note with a next
step) in garden, and an ask in cellar, which the seed closes last. Release 6 took the Review queue and
Handoffs off Home, so the case no longer opens them. In this-mac and other-mac, the archived
projects (`archived`): at both sizes the case sees the rail's Archived trigger (`#closedProjectsTrigger`), presses it and sees
the launcher open on its group "Archived projects (1)"; the launcher lies over the page in the top
layer and is measured alone (`#launcher`). It sees Reopen on cellar's row, then presses Enter, which
looks at cellar: the launcher closes and the page shows cellar's archived banner. The
launcher finds nothing. A guest, given garden only, has no archived project: the case counts no
Archived trigger, by the selector the owner's views see, and measures Home as `home`; then it opens
the launcher with Command-K, types `cellar`, waits one poll and counts no archived project and no
Reopen. The guest is given garden only, so cellar never reaches its page: this shows the guest finds
no archived project by name, and that a guest's archived rows carry no Reopen is the page's own
tests' (`test/dom/launcher.test.ts`).

- **Contrast, clipping and colours**: nothing, in every state, but the guest's `home` at 1440x900, Home with
  garden's asks waiting, which finds Home's queue as designed (see home-today): three lines in each theme.

Gone with release 2's frame: in `archived` at 1440x900, light theme, the queue tools' filter buttons
(3.21 to 1, a kept dim, disabled control), now that the archived projects are measured alone at
both sizes (the rail's popover in release 2, the launcher since release 4), and no longer the fold
measured over the whole page.

Gone with the depth step: in the dark theme, the fold's `1 muted` note (4.19 to 1) and its `Reopen`
glyph (4.35 to 1), in this-mac and other-mac, now that the sidebar stands on the page ground; and
the guest's tab name in the tab strip at 1000x700, dark (4.25 to 1), now that the current tab is
the lifted tile. On the new grounds the same texts still fail with other ratios, for later steps:
the closed `cellar` name and count (from 3.48 and 2.87 dark, 2.78 and 2.55 light), the light fold
note (from 3.43) and `Reopen` glyph (from 3.23), and the star of the ask in front, now on the
selected-row tile (from 3.55 light).

Gone with the colour steps: in `archived`, the closed `cellar` name and its count (4 and 3.39 to 1
dark, 2.75 and 2.91 to 1 light), now a solid grey step in place of the .6 fade; the light fold's
`1 muted` note (3.38 to 1) and its `Reopen` glyph (3.21 to 1), now solid grey steps in place of the
.7 and .5 fades; and the star of the ask in front (4.08 to 1 light, in `archived` and in the guest's
`home`), now a grey step at full strength in place of amber at .75.

Gone with the green step: the `live` session name on the open card of the ask in front (3.74 to 1
light, in `archived` and in the guest's `home` at 1440x900), now ink words; the guest's ribbon
outcome key at 1000x700 (3.26 to 1 light), now a drawn dot; and the outcomes card and its list,
clipped while empty, in `archived` and the guest's `home` at 1440x900 and in the guest's `home` at
1000x700: the empty `Just landed` list fits its 60 px row now that it holds no 110 px floor, so the
list holds 60 px in 60 and the card 90 in 90.

Gone with the controls step: at 1440x900, the reply box of the ask in front (in `archived` and the
guest's `home`), whose card is open by itself at that size: the field is 44 px now and the app counts
its border when it sizes it.

Lines in `TODAY`: 6.

### look-calm

A calm Home: two sessions at work, in garden and kitchen, and nothing that needs the reader. Both claims are
aged 2 minutes (`age`, as `home-today` ages `k1`), since the timeline steps once a minute: claims made seconds
before the picture left it saying "No agent work in the last 30 minutes" beside two Working cards. The case
takes the `home` picture, sees the calm line (`.calm-panel`, "Nothing needs you") and counts no ask
in Needs you (`#needsYouList .nrow`), then measures the whole page. The three views find the same. It
also counts no ask in front (`body.ask-front`) and proves the owner sees the kitchen session's card on
both Macs and a guest, given garden only, does not, which `home-today` proved before release 6 hid the
lanes while an ask waits. It also sees calm Home's lead line and the timeline at full size, with the last 24 hours on
This Mac only, and last counts no shown `.tl-empty` in it.

- **Clipping and contrast**: nothing.

Gone with the depth step: a tab's name in the tab strip at 1000x700, dark (4.25 to 1), now that the
sidebar stands on the page ground and its current tab is the lifted tile. On the page ground the
rail's quiet names read 3.1 to 1 dark (from 2.86) and 2.26 to 1 light (from 2.28): the same names,
still failing, for a later step.

Gone with the colour steps: the rail's quiet `garden` and `kitchen` names at 1440x900 (3.1 to 1
dark, 2.26 to 1 light), now a solid grey step in place of the .5 fade.

Gone with the green step: in `home`, in every combination, the empty outcomes card and its list,
clipped: the empty `Just landed` list fits its 60 px row now that it holds no 110 px floor, so the
list holds 60 px in 60 and the card 90 in 90; and the ribbon's outcome key in the light theme (3.26
to 1), now a drawn green dot with no character.

Lines in `TODAY`: 0.

### look-empty

Home on an empty store: no session, no ask and no plan, so the Mac's folder holds the store alone.
The case takes the `home` picture, counts no ask in Needs you and no session card on the dashboard
(`#dashboard [data-session-card]`), and sees Home's timeline, drawn at full size (`#homeTimeline[data-stage="full"]`),
say `No agent work in the last 30 minutes` (its empty line), then measures the whole page. Then it sees the strip's counts at
0 (`0` working and `0 quiet`) with no item, goes to Agents with `G L` and sees its lead in each
view's words: `0 working, 0 quiet on This Mac`, `on studio` in the other Mac's view, and `in shared
projects` for a guest. Since release 5 it also sees the live picture there say `No agent work in the
last 30 minutes`, the agent time tile read `0m` and no pill on the page (`[data-span]`), before the
`agents` picture, measured over the whole page. On this Mac it also sees the Tokens tile's word,
`no tokens counted`, after one poll: right after `G L` the tile says `calculating…` while the Agents
page's own range is read, and it settles once usage answers with no chat. The three views find the
same.

- **Clipping**: nothing.
- **Contrast**: nothing. With no project the rail holds no name, and with no outcome the ribbon has
  no key.

Gone with the depth step: a tab's name in the tab strip at 1000x700, dark (4.25 to 1), now that the
sidebar stands on the page ground and its current tab is the lifted tile.

Gone with the green step: in `home`, in every combination, the empty outcomes card and its list,
clipped: the empty `Just landed` list fits its 60 px row now that it holds no 110 px floor, so the
list holds 60 px in 60 and the card 90 in 90.

Lines in `TODAY`: 0.

### look-offline

The page case: `electron/remote-offline.html`, which the desktop app shows in place of studio's
Inbox when studio does not answer, in the other-mac view alone, in both themes and both sizes. The
tool's stand-in for the desktop app's bridge answers that studio is retrying, so the page names it.
The case takes the `offline` picture, sees the title read exactly "Can’t reach studio" and the
`Retry` button, and measures the whole page. It finds nothing.

Lines in `TODAY`: 0.

### look-rail-few

The rail with three projects, in all three views: sessions in garden, kitchen and orchard and an
ask in garden. The case counts three marks in the owner's views and one for a guest, given garden
only, and no mark of two characters, since no two of the three share a first letter. G O focuses
garden's mark, the first, and the case sees the name tip read `garden · 1 waiting` (`tip`). Since release 7 a
pointer resting on the closed rail pops it out after 300 ms (look-rail-peek), so the tip is reached by focus. It presses the mark
and sees the chip beside the title name garden (`filtered`, measured over the whole page), then
presses the chip's cross and counts the chip gone (`every`, measured over the whole page again).
Since release 7 it then presses Show names, sees the rail open with garden's name drawn (`names`,
measured over the whole page) and presses Hide names. Its one exception, with its reason in the case file, is an `overlap` one: the archive cross
(`.rail-close`) sits inside the selected mark's row at its top right and shows only while that mark
is hovered or focused, by design (R15).

- **Clipping, Home's queue as designed**: in `filtered`, `every` and `names` at 1440x900, in every view, the
  page is measured with garden's ask waiting, so it finds the queue's figure as designed (see
  home-today), its first two lines: `clip` on `h2#needsYouTitle.queue-figure` and on its
  `b.queue-count`. The queue lines' titles fit, so the third line is not found.
- **Contrast, clipping and overlaps**: nothing else, in every view and state.

Lines in `TODAY`: 36.

### look-rail-many

The rail with fifteen projects, in this-mac and other-mac: a session in each of garden, kitchen,
orchard, cellar, porch, workshop, cottage, barn, dairy, field, hall, larder, meadow, shed and
terrace, an ask in cellar, and attic, archived after its session. Colours go by first sight in the
rail's A to Z order, so barn, cellar, cottage, dairy, field and garden take the six colours and the
other nine are stone; both two-character marks are coloured. The case counts fifteen marks and two of two characters, cellar's `ce` and
cottage's `co` (R19), and measures the page at rest (`rail`). It presses the first mark, so a mark
holds focus, scrolls the rail to its end with a real wheel, and holds the last mark and the Archived
trigger still while an ask arrives in workshop and the page polls twice: the rebuild hands focus back
to the first mark without scrolling the rail to it (R12). It then shows the keys with `F` over the
scrolled rail (`keys`), where each rail item's code sits at its bottom left, in the rail's gutter,
off its icon or letter, and a mark cut to less than half at the rail's top has none (Y6), and leaves
them with Escape. It presses the
last mark and sees it chosen and focused (`last`, measured over the whole page), then presses the
Archived trigger and sees the launcher open on "Archived projects (1)", attic's group (`archived`,
the launcher measured alone). It lists the archive
cross as an overlap exception, as look-rail-few does.

- **Clipping, Home's queue as designed**: in `rail` and `last` at 1440x900, in either view, the page
  is measured with an ask waiting in what it shows (every project, then the last mark's), so it finds
  the queue's figure as designed (see home-today and look-rail-few): two lines in each.
- **Contrast, clipping and overlaps**: nothing else, in either view.

Lines in `TODAY`: 16.

### look-rail-open

The rail open, showing names (release 7), in all three views and at 1440x900, 1280x800 and
1000x700: look-rail-many's seed, with names chosen in the page's storage before it loads. The case
sees the rail drawn open from the first paint with Hide names at its foot, counts fifteen marks (one
for a guest, given garden only), sees workshop's and garden's names, Find's name and, in the owner's
views, Archived with its count (`open`, measured over the whole page). It presses cellar's mark
(garden's for a guest), so the chosen mark has focus and its archive cross takes its count's place
(`chosen`, measured over the whole page), shows the keys with `F` (`keys`, the rail measured alone,
each code at its row's bottom left, clear of the name) and leaves them with Escape. At 1280x800 on
this Mac it opens Settings and General's guide sheet beside them (`settings-guide`, measured over the
bar, Settings and the sheet, since Settings dims the rail by design), the narrowest page the open rail
and the sheet leave together, then closes both. Last,
it presses Hide names, sees the rail closed, reloads the page and sees it still closed (`closed`). Its
one exception is look-rail-few's: the archive cross (R15).

- **Clipping, Home's queue as designed**: in `open` and `chosen` at 1440x900, in the owner's two
  views, the page beside the open rail is 1284 px, so Home keeps its queue beside the ask and cellar's
  ask waits there: the queue's figure as designed, its first two lines (see look-rail-few). At
  1280x800 the page is 1124 px and Home folds to one line, so there is no queue figure.
- **Contrast, clipping and overlaps**: nothing else, in every view and state.

Lines in `TODAY`: 16.

### look-rail-peek

The closed rail popped out by a resting pointer (release 7), in all three views and at 1440x900 and
1000x700: look-rail-open's seed, with the names not chosen. The real pointer rests on Find in the closed
rail while the bar and the slot hold still through a poll (a `still` with a `hover`), so the rail draws its
names over the page, which keeps its room. The button still reads Show names, garden's and Find's names
show, and the rail tip has gone (`peek`, the rail measured alone). The pointer moves onto the bar and,
after a poll, the rail is closed (`left`). Back on Find the rail pops out again and Escape closes it. The
pointer leaves and comes back, the rail pops out, and a press on cellar's mark (garden's for a guest)
chooses the project and closes the rail. It stays closed through a poll with the pointer at rest, in the
window's corner above the places (`chosen`).

- **Contrast, clipping and overlaps**: nothing, in every view and state.

Lines in `TODAY`: 0.

### look-rail-icons

Projects' pictures (release 7), in all three views and at 1440x900 and 1280x800. Garden's work folder is a
git checkout with `public/favicon.svg`, pantry's holds `favicon.ico`, cellar's a 100 KB `icon.png`, over
the 64 KB a found picture may be, kitchen has a picture picked through the viewer's route, and orchard has
no folder. Each folder is recorded by a note its session flags after the file is written, and an `icons`
op then reads the pictures list as the owner's page does, which starts the search. After two polls the
closed rail draws garden's, kitchen's and pantry's pictures, each loaded with a width, and letters for
cellar and orchard (`closed`, measured over the whole page); a guest, given garden only, has one mark,
garden's picture. Show names opens the rail with the pictures beside the names (`open`), and a press on
garden's mark draws its picture in the bar's chip (`chip`, the bar measured). On this Mac Settings shows
the Projects group with each project's source line (`settings`, measured over the bar and Settings);
another Mac's page and a guest's have no Projects group. Its one exception is look-rail-few's: the
archive cross.

- **Contrast, clipping and overlaps**: nothing, in every view and state: the projects hold notes, not
  asks, so Home shows no queue.

Lines in `TODAY`: 0.

### look-keys

The keys in the new frame, in all three views, with the mesh on and an ask in garden. The case
presses `G` and each destination key and sees where it lands: `D` Home, with focus on the title of the
ask in front (Home shows from the start, so only its focus proves the key; while an ask waits, Home hides
its lanes, `#dashboard`, so `G D` lands on the ask, and on calm Home it lands on `#dashboard`), `I` an ask in Needs you,
focused, `P` Plans, `F` Find's field, focused (Escape leaves it), `N`, `H` and `C` Find with its
Notes, All or Chats chip pressed (a guest has no chats, so `C` leaves a guest on All, with no Chats
chip), and after `C` Find's field focused in every view, `M` Agent cards and `S` Settings in this-mac only, `A` the agent
menu, focused (the case then blurs it), `O` a project mark, focused, and `L` Agents' heading,
focused; at 1000x700 it takes the `landed` picture there. Since release 7 `[` then opens the rail's
names and `[` again closes them. Then `F` shows the keys (`keys`,
the rail measured alone with every key tile drawn), Escape leaves them, since while they show any key
other than a letter goes to their codes, and `?` opens the keyboard sheet (`sheet`).

- **Contrast, clipping and overlaps**: nothing, in every view.

Lines in `TODAY`: 0.

What a person looks at in the pictures of these three cases, by eye at the gate: the key tiles on
the rail's places, Keys and Settings, and F's codes (Y3, Y6); the name tip beside its mark; the
two-character marks in both themes (R19; look-rail-many draws both in colour, so a stone one is
checked by hand); the rail's scrollbar; the focus ring
on the first and the fifteenth mark, the Archived trigger, Keys and Settings (R12); the launcher the
Archived trigger opens, centred over the rail and the bottom slot; at 1000x700 and at 1280x800 (where the empty
notices cell takes half the bar), a long project name in the chip and a long agent name in the agent
menu, each cut with an ellipsis, and the page title whole (T2); a
page scrolled to its end, its last row clear of the bottom slot (F1); items 8, 13 and 15 below; the
desk at 1000x700 (F10); widths under 900, where the bar takes two rows and the rail stays (F7, F8);
the guest's title (T11); fifteen marks for a guest (P4); and the All view and the strip (P10, item
1).

### look-launcher

The launcher (release 4), in all three views, with garden, kitchen and orchard at work, seven asks
named `Pick pear 1` to `Pick pear 7` (five in garden, two in kitchen), a plan with a step of every
status, a done note, an answered ask and attic, archived after its session. Since release 5 the three
sessions are moved back 25, 20 and 15 minutes right after their claims, so the agents tile's lanes
have a stretch in them. On this Mac the case asks for the stand-in launch bridge (`bridges`), so New
session opens its dialog there.

1. Command-K opens the launcher in the top layer (`#launcher:modal`) with its field focused, four
   tiles, three with pictures, and the first chosen (`launcher-empty`): the queue draws a disc per
   waiting ask (eight at most), the lanes one per working project (three at most, one for a guest)
   with a stretch in them, and the plan its chips with the step that needs the person. ArrowRight
   chooses the second (`launcher-tile-2`); Escape closes it. The top bar, Home's count and the first
   mark are where they were after Command-K, a press on its field, `pear` and Escape, and through
   three polls after; the boxes are not sampled while the launcher is open. With the second tile
   chosen, the open tiles and the field hold still while an ask arrives, the second stays chosen,
   and the answer tile then counts the new ask.
2. `/` opens it with the field focused, and `gar` lists garden first; a press on the group's label
   keeps the field focused, so a `d` typed after it goes on in the field and garden is chosen
   (`launcher-results`). Enter filters the page to garden.
3. On the page still filtered to garden, `pick pear` lists six asks and the row "All 7 results in
   Find", which counts kitchen's two as well; a press on it closes the launcher, clears the filter and
   Find lists the seven. A guest, given garden only, sees five and "All 5 results in Find".
4. Control-K over Settings, over General's guide sheet and over the keyboard sheet, a press on the
   field, then Escape: the launcher closes and what lay under it stays, and over Settings focus is
   back on the gear that opened it.
5. In this-mac and other-mac, the rail's Archived trigger opens it on "Archived projects (1)" with
   Reopen on attic's row (`launcher-archived`); Escape closes it. A guest has no trigger, counted.
6. On this Mac, `G` `L`, New session, and `Water the beds` typed in its dialog; Command-K opens the
   launcher over the dialog and a press lands on its field. `plans` and Enter ask first ("Leave New
   session? What you typed is kept for next time.", `launcher-leave`, Stay focused); Stay closes the
   launcher, and the dialog is still open with its field focused. Command-K again, and Escape closes
   the launcher only, the dialog's field focused as before; a second Escape reaches the dialog and
   closes it; New session again opens it with its field focused. Again with Leave: the dialog
   closes and Plans shows. Then New session again, Start, and the dialog says it is starting
   Copilot; `plans` and Enter say "New session is starting. Stop it in its dialog first." with no
   Leave, and Escape closes the launcher with the dialog still open and Plans not shown, so nothing
   ran. The dialog's Stop starting ends the start ("It was stopped before the session started.", the
   app's own words) and Cancel closes it.
7. Then it finds Later section (`launcher-setting`) and a General setting by name and lands on each,
   Settings' index naming Later section's group, Inbox, a poll later. It lists an Updates setting
   only on this Mac. It brings Pick pear 1 forward with a press on its row in the launcher, which
   works at both sizes (at 1000x700 Home draws the queue as one line, with no line to press), and
   sees it in front with its title focused. It offers Dismiss on that ask only to the owner, while a guest gets an
   option answer and Note on the same ask (`launcher-action`). Each 0 is counted with the launcher
   seen open, and each action row names the ask, Pick pear 1.

Each picture is of the launcher, which lies over the page in the top layer, so each is measured
alone (`#launcher`). Its one exception, with its reason in the case file, is a `colours` one: the
plan tile's partly-done chip (`.tile-pic-steps > i[data-state="progress"]`), whose pale stop is the
spec's 22% mix of green into the card and no family token, as on the plan bar; the green ring and
the green stripes carry the state.

- **Contrast, clipping and overlaps**: nothing, in every view.

Carried from look-sheets' `search`: gone with the colour steps, a result's context line (4.38 to 1,
dark), which stood on the pink highlight of the chosen result; that result is a grey fill now.

Lines in `TODAY`: 0.

What a person looks at by eye at the gate, which the case cannot prove: the frost of the backdrop
and a press on it, which closes the launcher; the launcher over the hub strip and the key hints,
which the top layer covers; a real New session dialog under it, its text kept and focused after
Stay; a landing that moves focus straight to its place, with no ring drawn first on what had it
before; and Escape after the menu's Settings item (Command-comma) opens Settings under the open
launcher, landing on the top bar's "Go to or do anything" button (`#search`).

### look-timeline

The live picture on Agents (release 5), in all three views. Garden's session works with a sentence
(`Two beds left.`) and a helper, and a message to it waits, not yet picked up. Kitchen's asks, with
one open ask and one answered. Orchard's has a blocked plan row and an open ask, and is quiet: its
last activity is 20 minutes back. Cellar's asked, was answered, wrote a done note and ended. The timeline's now is the
minute, so a claim that started this minute draws no bar: each claim is moved back after its
session's last call, garden's 14 minutes, kitchen's 9 and orchard's 20 with its last activity, and
cellar's 5 before it ends, since a moved claim must be open. What the seed made at run time is moved
back too, with `back`: kitchen's open ask 9 minutes (its rail runs about 9 minutes, as the design's
sketch draws it), the answered ask 7 with its answer 4 (a line three minutes wide), cellar's done
note (the hand-over) 3, the message 6, orchard's plan row's ask 16, orchard's ask 4, and cellar's ask
22 with its answer 12, before cellar's claim. So each rail has a length of its own, kitchen's
answered ask's line has width under its pill, cellar's lies in a gap with no claim over it, where
the words `asked you` show beside the line (seen, then measured with the rest), and the hand-over and
message marks sit clear of the now line and of each other. States: `agents`, `hover`, `session-asks`, `session` and, at
1000x700 in the owner's views, `session-lane` (`session-asks` is in the owner's views at both sizes).

Two readbacks check each pill against `/api/activity/history` (its claim, its ends, the window, its
place on the track, no two in a row over each other) and each rail against the open asks of
`/api/items` and, while a plan row's rail is drawn, the blocked rows of `/api/boards`. A readback
passes when nothing is drawn, so the pills are counted before it (four in the owner's views, one for
a guest) and so are the rails (three, owner only) and the plan row's rail among them (one): the
reader would otherwise never ask `/api/boards` once that rail was gone. With the asks moved back,
each rail's start, its box's start and its end at now can each be wrong, and each is a line of the
readback; the step gives each rail's length in px and in minutes. The picture holds no tab stop, counted. The owner sees the live sentence, the wait line, the done mark, the
answered ask's mark, the gap answer's words and the message mark; a guest, given garden only, sees one row, no message mark
and no rail. The `still` holds the rows, the names and the axis through an answer to orchard's ask,
over three polls. A hover over the working pill shows its card (`hover`). Then, in the owner's views,
kitchen's strip item opens its page: its lane says `Working` and how long of the last 30 minutes
(`of the last 30m`), its wait line shows, the rails
are read back, and the lane is measured alone at rest (clip, contrast, colours), with the rail and the line under
the pill named as `boxed`, so both are measured while they overlap in time (the stylesheet test keeps the dots
inside the track), and pictured as it is (`session-asks`): the
open ask's rail and the answered ask's line under the pill overlap in time, so the picture shows the line's dots
meeting the rail by 1 px (the session lane is the Agents lane moved up 2 px). At 1000x700 the lane is below the
fold, so a hover on its log brings it into view for the picture. The `1` key answers the
first open ask, and the lane is counted to hold no rail then
(an answer that never landed would leave the ask's rail, which the reader would match to the open
ask), before the rails are read back again. Then a press on the lane's head (it holds no control, and the key
has done its work) puts the pointer at rest, and at 1000x700 a wheel back up leaves the page as it was. The lane,
which holds no control, is measured alone for clipping, contrast and colours (`session`): the page's
message box holds the kept dim of `look-agents`, which no other case lists again. At 1000x700 the lane
sits below the fold, so a hover on its log brings it into view (the tool's hover scrolls its element
into view) for one more picture, `session-lane`.

The done mark's tick, the answered ask's line and the open asks' rails are marks, measured at 3 to 1
on their ground, and each measure that reads them names them as `boxed`: every one drawn must be measured, so a rail
or a line with no box is a problem of the step, not a mark the tool skips. The tool measures a dot
drawn by a pseudo-element on its own host, so the rail and the answer line stand for their dots. The
rail's dot is the rail's own colour. The answer line is the page's soft text colour and its dots the
muted one, which is the stronger of the two, so the line bounds them; they do not share a colour.
The case has no contrast exception: a run with no exception for the pills found no pill text under
the floor, and the quiet tail's hatch holds no text, so an exception for it excepted nothing.

- **Clipping, Home's Quiet rows**, in `agents`, in the owner's views: the case needs an ended session
  (cellar's), so Agents shows a Quiet row, cut as the app draws it today (issue 856, item 6):
  the last caption (`span.sc-doing.was`), the place beside it (`span.sc-place`, not on another Mac at
  1440x900, where it fits) and the time since (`span.sc-when`). When the rows are fixed these lines
  go. A guest is given garden alone and has no Quiet row.
- **Contrast, clipping and overlaps**: nothing else, in every view. All three views ran and passed
  after the page's fixes with the asks moved back: no finding but the Quiet rows' lines above. On
  this Mac and on the other Mac, Agents read back four pills and three rails, about 3.5, 8.5 and 15.5
  minutes long at 1440x900 and 4, 9 and 16 at 1000x700 (the minute floors now, so each reads up to a
  minute short of its seeded age), and kitchen's page one rail, then none after the `1` key; a guest
  read one pill and no rail.

Lines in `TODAY`: 22.

### look-agent-time

The Agents tiles and panel (release 5), in all three views. Garden's session works now, moved back
6 minutes; attic's claim ended two days ago after 90 minutes and cellar's twenty days ago after two
hours, both written by `past`. It counts three tiles for the owner and two for a guest, then reads
the figures back at 24 hours, then 30 days, 7 days and 24 hours again, each pressed with real input:
the time tile's range is the checked one, its words match its time, its time matches history over
its range, the project blocks and shares and the tool segments add up to it, and its chart never sums
more. Cellar shows at 30 days only and attic at 7 days, not at 24 hours. States: `seven-days` and
`agents`. Its one contrast exception, with its reason in the case file, is the charts' fills,
decoration.

- **Contrast, clipping and overlaps**: nothing, in every view. All three views ran and passed; on
  this Mac it ran again after the page's fixes and passed, its four readbacks each reading three
  tiles.

Lines in `TODAY`: 0.

## Dims kept on purpose

A kept dim is text the design draws faint on purpose, so it measures under the contrast floor and
the tool still reports it. No step of the look removes it, so it is not in `TODAY`: the live test
lists it by kind in `KEPT_DIMS` (`test/look-proof-live.test.ts`), each kind with its reason, and
expects each combination to find its `TODAY` list and its kept dims exactly. The test fails on a
kept line that is gone as it does on a new line, and on any line in neither list, so a dim that
stops being faint leaves the list in the same change. The six kinds, with how many lines each keeps
over every combination of every case today:

- **answered row**, no line: An answered ask stays in its list at .7 opacity, so what still waits on the reader stands out. Its dismiss button still works, so this is the design's choice, not an inactive control.
- **disabled control**, 8 lines: A control that cannot be used yet (Send with an empty box, Back on the first ask, Updates before a first visit) is drawn faint. WCAG 2.2 sets no contrast for text in an inactive control.
- **folded section**, no line: The Later, pinned and snoozed folds (.78) and the stale fold (.6) recede on purpose, so open work leads.
- **staged row**, no line: An answer just sent with one tap is faded while its Undo stands, so it reads as not yet landed.
- **stale plan group head**, no line: A plan group whose source is out of date is faded, so current plans lead.
- **stale source chip**, no line: A link to a source that is out of date is faded, so current links lead.

No case measures an answered row's text since release 6, which folds the answered asks into With
the agent; the kind stays for the page's own rows. An answered row's disc is not measured at all:
`look-agents` lists it by two case exceptions
(`.nrow.answered .project-disc`, one for contrast and one for colours), each with its reason in the
case file, and its marks and colour pairs are taken on the discs outside an answered row.

The WCAG 2.2 text (W3C Recommendation, 12 December 2024), 1.4.3 Contrast (Minimum), says in its
Incidental exception that text or images of text that are "part of an inactive user interface
component ... have no contrast requirement"
(https://www.w3.org/TR/WCAG22/#contrast-minimum). That covers a disabled control: Send with an
empty box, Back on the first ask and Updates before a first visit, each set `disabled` by
`public/app.js`. It does not cover an answered row, a folded section, a staged row, a stale plan
group head or the stale source chip: each is read and still used, so each dim stays the owner's
choice, not an exemption.

The owner sees one picture of each kind at the final gate (item 17 of "What only a person can
check") and can ask for any dim to go; it then turns into an ink step in its own change.

## What only a person can check

The cases above prove what the tool can reach: the page, in a real browser, with real input. These
eighteen things it cannot reach, or cannot judge, so a person looks at each by hand, from the real
app and with the pictures of the build under test (pictures stay out of the repository). Each says
what to look at and why the tool cannot.

1. **The strip above another Mac's page, the other Mac's view and All**, in both themes and both
   sizes: eight pictures, the recipe in "The three views", with the other Mac updated first. Look at
   the offline Mac's red ring and its words, and at the reconnect line while the strip waits. Look
   also at the launcher's Mac rows (Show studio, Show all Inboxes) in both themes. The
   tool's hub pages start at the top of the window; in the app the other Mac's page starts 36 px
   lower, under the strip, so look that the rail, the top bar and the bottom slot all sit under the
   strip, none of them behind it. Why not the tool: the strip is drawn by the viewing Mac's own
   page in the window's inset (`public/hub-strip.js`), and the tool has one Mac's page in a
   stand-in shell, not the app's window.
2. **The All view's merged records**: both Macs' asks, plans and sessions on one page, each record
   marked with its Mac, one Mac stale or offline. Why not the tool: All is built by the viewing
   Mac's page from two hubs (`public/all-view.js`), and the tool has no second hub behind one
   window.
3. **The agents' set-up pages** (`#agentSetup`, reached by `Add by address` and by an agent's
   `Change server`): each page in both themes. The Agent cards tab and the agent's page are in
   `look-cards`; the set-up pages are not. Why not the tool: they show only when the desktop app's
   mesh bridge (`window.agentInboxMesh`) answers that this Mac can set an agent up, and a browser
   has no such bridge.
4. **The window's ground before the page paints, and after a theme switch**: the colour of the
   Electron window and of the hub view behind the page, on launch and at once after the switch
   in Settings, in both directions. Why not the tool: the ground is the window's own background,
   set by `electron/` before any page exists, and the tool drives a page in headless Chrome.
5. **Native dialogs and menus**, unchanged and drawn by the operating system: the file picker, the
   confirmation sheets and the application menu. Why not the tool: they are not part of the page.
   Check only that they are as they were; one line in the report is enough.
6. **The Keys sheet over real content**: the sheet is a frosted panel over a blurred scrim, so what
   shows through it depends on what lies under it. Look at it over Home with an ask, over Plans,
   and over Agents, in both themes. Why not the tool: it measures the sheet over the page colour
   alone, because a measure cannot read what a blur lets through.
7. **Focus rings**: press Tab through Home, Plans and Settings and look at each ring, 2 px of ink,
   including the Settings switch's. The Settings index is one Tab stop and its entry draws the ring;
   Tab or Enter from it goes to the group's heading, which draws no ring. Why not the tool: a ring
   is drawn only by a real Tab from the keyboard, and the tool measures text and boxes, not a ring's
   colour or width.
8. **"Moves nothing"**: pictures of the default branch and of `look/1` at the same state, one
   beside the other, flipped between. Why not the tool: it checks that boxes hold still through an
   answer and the polls, not that a screen's layout is the same as another build's.
9. **Colour never alone**: every tick, dot, count and letter that carries a meaning must also say
   it in a shape or a word. The `see` steps of each case prove each one is there; look at the
   pictures to see that it can be told apart without its colour. Why not the tool: whether a mark
   can be told apart in grey is a judgement of the picture.
10. **The app icon and the logo**: the app icon is unchanged, and the logo in the page is a pink
    tile. Why not the tool: the icon is the operating system's, and the logo's look is a matter of
    taste, not a measure.
11. **Key caps**: with keys shown (`F`), in both themes, each cap legible, and the recommended
    answer's cap the brightest on its card (white in dark, near-black in light). Why not the tool:
    a cap shines with a gradient, and its brightness against the other caps is a comparison of the
    picture.
12. **The launch dialog** (`.launch-dialog`): the New session dialog, in both themes, opened in the
    app. `look-launcher` reaches it on this Mac through a stand-in launch bridge (`launchBridge` in
    `views.mjs`), to prove the launcher over it, but measures only the launcher. Why not the tool:
    a real start's phases, main's native confirm while a start runs and the folder dialog are drawn
    only in the app, and the stand-in bridge grants launches with fixed answers and starts nothing, so
    a real start's words and states are never drawn. The dialog at rest is the page's own HTML dialog
    and could be measured on this Mac; that is not yet a step of any case.
13. **The page under Settings**: while Settings is open, the rail (the logo, the places, the project
    marks, the Archived trigger, Show names and Keys, never Settings itself) is dimmed to a
    third of its opacity (`body.settings-open`) and still take a press; the agent menu and
    Sessions are not dimmed. The sticky index is part of Settings and is not dimmed. Look at them in
    both themes and both sizes: dimmed, but still there to find and press. Look also at the grey
    flash on a setting the launcher opened at, for 2 seconds. Why not the tool: the dim is
    kept on purpose, so its low contrast is a judgement of the picture, not a finding, and
    `look-sheets` measures Settings without the dimmed page.
14. **A handle or a drawn line that leaves its box**: Plan flow's connector lines, in both themes,
    and any word drawn by `::before` or `::after` near a box's edge, such as the key tile of a rail
    item, which sits just past its 40 px button while keys show. Look that each sits where it should and covers
    nothing a person reads or presses. Why not the tool: an absolutely positioned or fixed element
    with no text and a pseudo-element are decoration to the clip check, so it no longer reports
    them.
15. **What sits under a sticky bar or a fixed panel when the page scrolls**: scroll Plans with the
    archived plans open at both sizes, and look at the rows passing under the top bar and over the
    bottom slot, in both themes: the bar and the slot are opaque, nothing under them shows through,
    nothing under them can be pressed through them, and the page's last row scrolls clear above the
    slot. Look the same way at fixed panels, which never scroll clear: the ask in front at 1440x900
    and the guide sheet, that no control of the page lies under them where a person cannot scroll
    it free. In Settings, look at the sticky index under the bar while the groups scroll past it.
    From 900 px up a chosen group lands at about 88 px, clear below the bar. Under 900 px, where the
    index is a static row, a chosen group lands clear below the two-row bar, and an arrow press there
    still brings the group up rather than jumping back to the row; with a classic scrollbar, in the
    few pixels where the window is 900 wide or more but the page narrower, the scroll padding misses
    the bar's second row and the group's top can sit about 12 px under the bar. Why not the tool: a
    control under a sticky bar once the page scrolled, or under a fixed bar while a scroll can still
    bring it whole clear of that bar and the bars beside it, is hidden; the tool reports one no
    scroll frees, but whether a bar is opaque, and a control freed only sideways, are by eye.
16. **Content that passes only the top or the left edge of a box, and ink outside its text's
    rect**: a person looks at tight buttons, tags and counts with capitals, accents and italics. Why
    not the tool: a box's scroll size does not count what lies above or to the left of it, so a box
    that overflows only there is never measured; and a rect is the font's ascent and descent, not
    the glyph's ink, so an accent above a capital or an italic's overhang can leave a box that
    measures as fitting.
17. **Each kind of kept dim**: one picture of each kind in both themes, copied by hand from a run's
    pictures where a case shows it (the disabled send button in `look-agents` `session`), taken by
    hand for the rest: on Home, an answered ask in the opened With the agent fold (an answered row),
    the Later section and the pinned, snoozed and stale folds, opened, and an answer sent with one tap
    while its Undo stands (a staged row); on Plans, a plan group whose source is out of date (a stale plan group head)
    and a source chip whose source is out of date (a stale source chip). Why not the tool: whether a dim reads as
    receding on purpose, and not as broken, is a judgement of the picture, and a kind that no case
    shows has nothing to measure.
18. **Forced colours on a real Windows theme**: on a Windows build, turn on a contrast theme and
    look at a card, the Keys sheet, a menu, the launch dialog, the hub strip's switch and a plan's
    step marks. The tool emulates one palette in Chrome.

The archived projects in the launcher are not on this list: `look-dialogs` and `look-rail-many`
reach them at both sizes, and `look-launcher` measures them.

## Forced colours

A forced-colours theme (Windows high contrast is one) replaces the page's colours with a few the
system picks: it paints no shadow, forces every fill to `Canvas` and every border to `CanvasText`,
and still paints an outline. The new look drew many surfaces with a fill or a shadow where the
default branch drew a border, so under such a theme they would have no edge. The
`@media (forced-colors: active)` block in `public/style.css`, and its twin in
`electron/remote-offline.css`, give each of them a 1 px outline, so nothing moves. The outline
sits inside the box, except on the open ask, where it sits just outside so its pinned head cannot
paint over it;
`test/look-forced.test.ts` lists them by family (`LOST`) and pins the block.

`run --forced` proves it in pictures. It emulates forced colours in Chrome
(`Emulation.setEmulatedMedia` with `forced-colors: active`, and `prefers-color-scheme` set to the
combination's theme) before the page opens, and runs the same combinations as a run without it:

- **Its own output.** Each combination's id ends in `-forced`, so its folder and its pictures do
  too, and the run writes its pictures and `report.json` to `<out>/forced/`, apart from an ordinary
  run into the same `--out`.
- **Only overlap and clip.** A measure step runs only those two of its checks. The system picks
  every colour, so contrast, marks, colours and cvd would judge the person's theme, not the app's
  palette. A forced run still takes every step of its case, presses included, and so still proves
  that nothing moves and nothing covers a control.
- **Nothing in `TODAY`.** A forced run adds no list to `TODAY` and no line to any list: it is a
  run to look at, beside its twin without `--forced`, and the lines it finds are compared with the
  twin's by hand. A line found only in the forced run, on an element the forced block styles, is
  fixed in the block's rule so that nothing moves; any other is looked into before it is recorded.
- **What it cannot see.** It emulates the one palette this Chrome has for forced colours, not a
  real Windows theme and not any other palette; and no case reaches the hub strip's switch, which
  shows only in the desktop app's hub view. Those stay by eye (item 18 above).

A later piece that takes a border away runs the finder again and extends `LOST` and the block. The
finder is a scratch script, never committed, that compares the default branch's two stylesheets
with the branch's own:

1. Walk every block of each comment-stripped sheet. Skip `@keyframes` and the `@media` blocks for
   `forced-colors`, `prefers-reduced-motion` and `hover: none`; enter every other at-rule. A rule
   inside `@media (max-width: 1279px)`, at any depth, is narrow.
2. Split each selector list, and skip a selector that holds `:hover`, `:focus` (any `:focus-*`) or
   `:active`.
3. For each selector, fold in sheet order `border`, `border-<side>`, `border-style`,
   `border-width`, `border-<side>-style`, `border-<side>-width` and `outline`. A side is drawn when
   its style is not `none` or `hidden` and its width is not 0, whatever its colour (a transparent
   border counts, because forced colours paint it); an outline that is not `none` or 0 draws every
   side. The wide state folds the rules outside the narrow block; the narrow state folds the narrow
   rules on top.
4. Print `<selector> lost` when it drew a side in the wide state on the default branch and draws
   none now; `N <selector> lost` when that holds in the narrow state only; and `<selector> gone`
   when it drew a side on the default branch and is no longer a selector.

Each new line goes into its family in `LOST`, or into `EXCLUDED` with its reason, and its selector
into the family's rule in the forced block.

## Which tests pin a surface

A release that changes one surface of the app reads that surface's tests first. `surfaces.json`
names each surface with its releases, its selectors, the `test/dom` harness helpers its tests call,
and any tests named by file-name prefix. The list made from it is
[`design/one-at-a-time/tests-by-surface.md`](../../design/one-at-a-time/tests-by-surface.md), a
snapshot that the plan of each release writes again:

```sh
node scripts/look-proof/proof.mjs surfaces          # print the Markdown
node scripts/look-proof/proof.mjs surfaces --write  # write design/one-at-a-time/tests-by-surface.md
```

A test file counts for a surface when it contains a selector followed by a character that cannot
continue a name (so `#search` does not match `#searchResults`; a selector ending in `-`, such as
`settings-group-`, is a prefix), when a `test/dom` file imports one of its helpers from `./harness`
and calls it as `name(` (a file that defines its own `row` does not count for the harness's), or
when its base name starts with one of the surface's named tests. That is wider than a plain
`grep -rlF` of the selectors. The tool's own tests (`look-proof-*`) are left out. After adding a
selector or helper, write the list again and commit it with the change;
`test/look-proof-surfaces.test.ts` checks that every selector is found in `public/` and every helper
in `test/dom/harness.ts`, so a typo fails.

## What it keeps where

- **The run folder.** One folder under `$TMPDIR` named `look-proof-` and six random
  characters. Each combination has its own folder in it, named by its id, holding one folder
  per Mac (`laptop/` in this-mac, `studio/` in other-mac and guest), so no combination starts on
  files another one left. After a run that Mac folder holds two folders: `db/`, with the store
  (`inbox.db`) and, for studio, its `remote.json` beside it; and `work/`, the MCP servers' work
  folders, one per project. The Mac's `HOME`, mesh folder and runtime root are set to `home/`,
  `mesh/` and `runtime/` in the same folder. Nothing makes `home/` or `runtime/` in a run, so they
  are not there. `mesh/` is made only by a `mesh` seed, which writes `mesh.json` there (and only
  inside the run folder), so it is a third folder only in a case that turns the mesh on. Only `tmp/`, Chrome's profile (`chrome/`) and home (`chrome-home/`), and `pids.json`, a
  list of every process the tool started (`pid`, `command`, `started`, `what`), are shared. A page
  case's combinations start no viewer and make no folder in the run folder. The tool deletes
  nothing: it prints the folder's path at the end and leaves it for the workspace sweep
  (`npm run sweep`, see `docs/workspace-hygiene.md`).
- **The output.** `--out` holds `report.json` and one picture per `picture` step, named
  `<combination id>-<name>.png`. A `--forced` run writes the same into `<out>/forced/`, its ids
  ending in `-forced`, so it never overwrites an ordinary run's. The tool refuses an `--out` inside the repository, and an
  `--out` or a `$TMPDIR` that resolves inside the real `~/.agent-inbox`, before it makes any
  folder or starts any process.
- **Local paths in the records.** `report.json` and `pids.json` hold local paths: the run folder,
  the pictures, and each process's whole command, with the repository's own path. Those include
  the local user's name, so never commit or share a report or a `pids.json` as it is. `report.json`'s
  `cleanup` can also name the executable of another program, when a recorded pid now belongs to it.
- **Processes.** Each child gets an environment built from a short list, never the tool's own, with
  `HOME` and every Agent Inbox path inside the run folder. The MCP SDK copies `LOGNAME`, `SHELL`,
  `TERM` and `USER` from the tool before it lays the given environment over them, so the list gives
  those four fixed values (`owner`, `/usr/bin/false`, `dumb`, `owner`) and the guard refuses a child
  whose values differ. Ports come from 4400-4499, less 4420 and 4421, the default ports of the two
  local agents the app can start (`src/meshctl.ts`); 4319 and 4392 are never used. A combination's
  ports are freed once its processes have stopped and nothing listens on them any more. A port the
  run has not used yet is picked first, so each combination has a fresh browser origin until the
  range runs out; after that a freed port is used again (each combination clears the page's
  `localStorage` first either way). The proxy in front of studio's remote entry, like `remote.json`,
  refuses a port this run did not pick. The tool stops only the processes it recorded, by their pid,
  and only when `ps -ww -o pid=,lstart=,command= -p <pid>` shows both things it recorded: the whole
  command it started (the executable and every argument, so for a node child the script it runs, and
  for Chrome its `--user-data-dir` in the run folder) and the time the process started. A pid that
  another program holds by then, even the same node running another script, is left alone. See
  "Stopping what the tool started" below.

Motion is forced to calm in every combination. A case that needs the full motion sets it in its
`storage`: `"storage": { "agent-inbox-motion": "full" }`.

## Cases

A case is a JSON file in `cases/`. Each one runs once for every view, theme and size (twelve
combinations for `home-today`), each on a fresh store and a fresh browser origin. A combination's id
is `<case>-<view>-<theme>-<width>x<height>`, such as `home-today-this-mac-dark-1440x900`. It names
the combination's folder and its pictures, so the tool refuses two combinations with one id (the
same `--case` given twice, or two cases with one `name`) before it makes any folder or starts
anything. [`cases/home-today.json`](cases/home-today.json) is the example:

- `name`, `about`: the case's id and one sentence on what it proves.
- `views`: the views the case runs in (all three when it is left out).
- `sizes`: the window sizes the case runs at, from `1440x900`, `1280x800` and `1000x700`, run in that
  order (`1440x900` and `1000x700` when it is left out). A step's own `sizes` names only sizes its case runs.
- `page`: makes the case a page case, which opens one page of the repository as a file instead of
  the app: a path relative to the repository that ends `.html`, with no `..` segment and no
  backslash, such as `electron/remote-offline.html`. The tool refuses a page that is not a file in
  the repository, and a page case in attach mode, before it starts anything. It starts no viewer
  and seeds nothing, so a page case has an empty `seed`, no `storage`, and no `wait`, `still` or
  `seed` step (the app's polls are not there). It runs only the other-mac view, the view whose Mac
  the offline page stands for: before the page's own code runs, a stand-in for the hub view's
  bridge (`offlineBridge` in `views.mjs`) answers that studio is retrying and that a retry fails,
  so `electron/remote-offline.html` reads "Can’t reach studio". The page takes its theme from
  `prefers-color-scheme`, which the tool emulates for each combination's theme, not from
  `localStorage`.
- `bridges`: stand-in bridges by view, as `{ "launch": ["this-mac"] }`. In this Mac's view, before the
  page's own code runs, a stand-in for the app's launch bridge
  (`launchBridge` in `views.mjs`, `window.agentInboxLaunch`) answers that this Mac's launches are
  granted and on, so New session opens its dialog; it launches nothing and changes nothing, and a
  start says it is starting Copilot and never ends until it is stopped, so the page holds a start in
  flight. Every other action answers that it was not done. The tool refuses an unknown member, an
  empty list, a view it does not know, a view the case does not run, any view but `this-mac` (the app gives
  its launch bridge only to its own window, never to a hub page), and `bridges` in a page case.
  Attach mode drives the app's own page and adds no stand-in. Only `look-launcher` asks for it, on
  this Mac.
- `storage`: keys set in the page's `localStorage` before it loads.
- `seed`: what the store holds first, made through real MCP calls: `status` (a session at work,
  whose `agent` is `claude-code`, the default, `copilot` or `opencode`), `flag` (by `kind`: a
  `question`, the default, is an ask with 2 to 4 options (each its label, or `{ label, detail }` for one with a
  detail drawn under it), named by `ref`, with its own `next_step`,
  which the page shows as the row's headline, "Choose one option." when it has none; a `done` or
  `note` flag takes no options, its `ref` is optional, and its `next_step` is "No action" when it
  has none, so a `done` flag with its own next step is a handoff; a `done` flag with an `outcome` is
  resolved with it by its agent, so it has landed and Just landed lists it), `row` (a plan row: `status` is `done`,
  `partial`, `missing`, `tracked`, `na` or `blocked`, which is the default; `waits_on` lists labels
  of earlier rows of the same plan; a blocked row takes an `action_owner` of `decision`, the default,
  `approval` or `task`, and 2 to 4 `options` unless it is a `task`, which takes none and whose next
  step is "Water the garden.", and no other row takes either), `archive` (archives a plan an earlier
  row made, so nothing may add a row to it after), `reply`, `age`, `past` (release 5: one closed span
  written by SQL, as `age` writes, since real calls cannot make old history: it ended `ago` minutes
  before now, 1 to 43200, and ran `minutes`, 1 to 600; its `session` is not a seeded one and needs no
  status), `back` (ruling C106: the second op that writes what no real call can, by SQL on the run's
  own store, as `past` does: it moves one thing the seed made back `minutes`, 1 to 29, inside the
  timeline's 30 minutes. With `ref`, the flag seeded under it, an ask or a done note, and with
  `answered`, 1 to `minutes` less one, the ask's answer too, which comes after it; with `session` and
  `message`, the message with that text to the session; with `session`, `board` and `label`, that
  blocked row's ask, from its action's start. It is refused, by name, for a flag, a message or a row
  the seed did not make, a row that is not blocked, an answer to an ask with none, and a time out of
  range), `message` (release 5: a message to a seeded session through the viewer's own route, as
  the owner's page sends one; it stays waiting, since no session picks it up), `close` (closes a `project` an
  earlier session worked in, through the viewer's own route with the viewer's origin, as the
  owner's page does; no `flag` or `row` may follow in that project, as one would reopen it) and
  `mesh` (turns the mesh on, once per case: it writes `mesh.json` naming one agent with no
  address, which the viewer marks invalid and never contacts, and waits up to 10 seconds for the
  viewer to read it). `status` takes `detail`, `children` and `done` as the MCP tool does, and
  `git` (release 7: makes the session's work folder a git checkout first, so its server records the
  folder as the project's); `age` takes `silent`, which also moves the open span's last activity.
  Release 7 adds three ops for projects' pictures: `file` (writes a generated `svg`, `png` or `ico`
  `picture` at a relative `path` in a seeded `session`'s work folder, padded to `bytes`, at most
  300000, when given; it refuses a file already there), `pick` (picks a 64 px picture for a `project`
  through the viewer's own route with its origin, as Settings does) and `icons` (reads the pictures
  list as the owner's page does each poll, which starts the search for a folder first recorded).
- `steps`, run in order: `press`, `hover` (moves the real pointer to the centre and leaves it there until the next press), `scroll` (a real mouse wheel of `dy` CSS px, down when positive, at the centre of the part of the element inside the window, with the real pointer moved there first and left over it, as a person's is on what they scroll, until the reads settle; it fails when the element, or its nearest ancestor that scrolls, else the page, did not move, or when the page built that scroller again during the reads, the pointer on it or not; the pointer then rests), `key`, `type`, `blur`, `wait` (for polls), `picture`,
  `measure` (`overlap`, `clip`, `contrast`, `colours`, `cvd` within a scope), `still` (boxes that must not move
  during the inner steps and the polls after them; the inner steps hold a press, a hover or a seed), `see`, `gone`, `count`, `writes` (how many writes
  the page sent since the last `writes` step, in `equals`: every `fetch` whose method is not GET or
  HEAD, each timed from the press that started its hold, as "Writes and holds" says), `fit` (the page
  does not scroll, with the window 36 px shorter in other-mac and guest, as "Whether the page fits"
  says; not inside a `still` step), `reload` (loads the page again with its storage kept, and waits for the
  new page's first round, as the first load does; not inside a `still` step) and `seed` again.
  `readback` (mode `strip`): reads the strip's items, count and "+N working" against the page's own
  `/api/activity` and `/api/launches` and reports any item that is not a listed session, shows
  twice, lies outside the strip or wears the wrong mark. Mode `pills` (release 5) reads the
  timeline's pills against `/api/activity/history` (`#agentsTimeline` by default), mode `rails` its
  rails against the open asks of `/api/items` and the blocked rows of `/api/boards` (a rail that is
  no open ask, one that starts at the wrong time, one drawn away from its time, one short of now, and
  an open ask of a drawn lane with no rail), with each rail's length in px and in minutes (the live
  test prints each combination's readbacks on a line of its own, since a passing run keeps no
  report), and mode
  `figures` the Agents tiles and panel against history over the time tile's range (`#agentsStats`); a
  time tile with no time, or whose history could not be read, is a problem unless it says "History
  unavailable".
  `colours` reads every colour painted in the scope (backgrounds and gradient stops, borders,
  outlines, the colour of each element's own words, text and box shadows, SVG fills and strokes,
  and the `accent-color` of a checkbox, radio, range or progress bar whose accent is not `auto`,
  checked or not), as it shows over what lies under it. A translucent neutral gradient layer, at most 40%
  (a shine, a shade, a hatch), is a veil with no hue of its own: it is passed, and the colour under it is
  judged as its own sample. A stronger translucent neutral, or one in any other property, is judged as it
  shows.
  Every colour that is not neutral (its largest and smallest
  channel within 3) must equal a token of one of the design's families (`pink`, `green`, `red`,
  `project`, read from `design/look-tokens.json` for the theme), on an element inside a selector
  the case's `allow` gives that family; anything else fails as `colour <family or rgb(r, g, b)> at
  <path> (<properties>)`.
  `cvd` measures the case's `pairs` as colour-blind eyes see them (below). A `picture` step may take a
  `vision` of `protanopia` or `deuteranopia`: the browser then paints the page as that vision sees it
  for the capture only, and the step puts the normal view back even when the capture fails.
  A `measure` step fails when it measured nothing: a scope that matches no element, a contrast
  check that could measure no text (or no declared mark), a colours check that could read no colour
  (none found, or every one it found unmeasured), or an overlap check with no control. A `measure`
  with `contrast` may name some of the case's `marks` as `boxed` (none ending `::before` or `::after`,
  read with the pointer at rest): each match of one that the page draws must be measured, so one with
  no box fails the step as `mark <selector>: <n> of <m> measured; a mark with no box is not measured`,
  and the step gives each one's count and widths.
  A `see` of a selector ending `:focus` matches the focused element: the tool turns on Chrome's focus emulation.
  A `gone` step needs an earlier `see`, `press`, `hover` or `scroll` of the same selector, in each view it runs in,
  so it cannot pass on a selector that never matched.
  A step with `sizes` (`1440x900`, `1000x700`, or both) runs only at those sizes, inside `during` too, as a step
  with `views` runs only in those views; it does not count as a `see`, `press`, `hover` or `scroll` for a later `gone`.
  A selector can name a seeded ask as `{ref}`, which becomes its id. A step with `views` runs
  only in those views: `home-today` checks `html[data-guest]` in guest only and the top bar's
  "studio's Inbox" in other-mac only. What a view must not show is a `count` that `equals` 0 in it,
  beside a `see` of the same selector in the views that show it, so the selector is proven to match:
  `home-today` sees the kitchen session's card in this-mac and other-mac and counts none in guest.
- A combination's first step runs once the page's first round has ended, painted unless that round
  failed: the tool waits for the first read of `/api/items` (30 s), then the second (33 s more),
  which `load()` starts only when the first round ends, then two frames.
- `exceptions`: selectors a check skips (`contrast`, `clip`, `overlap`, `colours`), each with its
  `reason`. `marks`: selectors measured at 3 to 1.
- `pairs`: for the `cvd` check, `[{ "a": selector, "b": selector, "normal": n, "simulated": n }]`. The
  tool reads the fill of the first match of each selector (a translucent fill as it shows over what
  lies under it; a fill over an image or a gradient cannot be told, and fails as `cannot read the
  colour of <selector>`). It then measures the two colours' OKLab distance (times 100) as they are,
  and as a protanope and as a deuteranope see them (Machado, Oliveira and Fernandes 2009, severity 1,
  on linear sRGB, in `CVD` of `measure.mjs`). The distance must be at least `normal` in normal vision
  and at least `simulated` under each simulation, or the step fails as `cvd <a> and <b> <distance>
  <normal|protan|deutan>, under <target>`. The design's targets are 10 between project colours, 6
  under each simulation, and 12 from pink, green and red. A selector that matches nothing is its own
  problem (`cvd pair N: nothing matches <selector>`). A pair the design accepts is listed in
  `exceptions.cvd` as `{ "a": selector, "b": selector, "reason": "...", "themes": ["dark"] }`: it
  matches the two selectors in either order, and `themes` (dark, light or both) limits it, all
  themes when left out.
- Marks and pairs are read at rest. After a `hover` step the pointer still stands on its element,
  which may restyle a mark, so a `measure` step then reads no marks and no pairs (its result says
  `atRest: false`); contrast, colours, overlap and clip are still judged. A `press` puts the
  pointer back at rest. A case that asks for `cvd` after a `hover` with no `press` between them, in
  any view the two share, is refused, since that check would measure nothing.
- `allow`: for the `colours` check, the selectors where each family's colours may be painted, as
  `{ "pink": [selectors], "green": [...], "red": [...], "project": [...] }`. A colour is allowed on
  an element that a selector matches, or that lies inside one.

`contrast` and `colours` also read every element's `::before` and `::after` (a hidden or fully
transparent one is skipped, as is the `.nrow-asked::after` tooltip until it shows). `marks` reads a
pseudo-element only when its selector ends in `::before` or `::after`, and then reads that
pseudo-element of each element the rest of the selector matches. An `allow`, `contrast` exception or
`colours` exception selector may end in either too, and then takes in only that pseudo-element.
A selector with a suffix is one selector, not a list: `.chip, .dot::after` is refused, so write one
entry per selector (a comma inside `:is(...)`, brackets or quotes is fine, as in `:is(.a, .b)::after`).
A selector that ends in a single-colon `:before` or `:after` is refused too, since it matches nothing;
write the two-colon form. The same goes for a `pairs` selector, which is read the same way.

## Attaching to a development copy of the app (not yet tried)

Attach mode drives a page that is already open in a development copy of the app instead of
starting its own viewer. It has not been run against the app yet, and there is no proven way yet
to start a development copy whose own files all lie in a temporary folder: the app keeps
`launch-master-key`, `relay-key` and its relay settings in its userData folder
(`app.getPath('userData')`, see `electron/main.cjs:641` and `:1097`), and nobody has checked
that this folder leaves the real Library folder when `HOME` changes. A copy started on the real
userData folder would read or make the real keys. So do not start one for this until that has
been checked and written here.

Once such a copy is running with its database in `$TMPDIR`, its viewer on a port in 4400-4499
and DevTools on another, the command is:

```sh
node scripts/look-proof/proof.mjs run --attach <devtools port> --viewer-port <viewer port> \
  --db <its database> --theme dark --size 1440x900 --out "$TMPDIR/look-proof-out"
```

Attach mode runs exactly one combination, so it needs one `--theme`, one `--size` and
`--view this-mac`, the only view it drives: it seeds the app's store, and a second combination would
meet the first one's asks. Start the copy on a new database for each run. The tool refuses a
database outside `$TMPDIR` or under the real `~/.agent-inbox`, a port outside 4400-4499, a case
that seeds no ask (no `flag` op), as it would have nothing to look for, and, before anything starts,
a case that seeds a `close`, `pick`, `icons` or `mesh` op, in its seed list or in a step: a close, a
pick or an icons read (whose search records what it found) writes to the viewer before the tool has
confirmed that it reads `--db`, and a mesh op writes a mesh folder in
the run folder, which the app never reads. After seeding, it reads `/api/items` from the viewer on
`--viewer-port` and stops unless every ask it seeded is there, so a viewer that reads another store
than `--db` is never driven. It reloads the page and only detaches at the end: it never closes the
app's window.

## Stopping what the tool started

The tool stops its children when a run ends, on SIGINT and SIGTERM, and when it dies from an
uncaught error, an unhandled promise rejection, or a write to a closed stdout or stderr (its output
piped into `head`): each stops every child it still has, then exits 1. It sends a signal to a
recorded pid only when both the recorded command and the recorded start time match what `ps` shows
at that moment. No pattern matching on names is ever used.

- **Why a start time.** The viewer's command and each MCP server's command are the same for every
  run from one checkout, so a pid that another run's child came to hold would match on the command
  alone. Each child's start time is read from `ps -o lstart=` right after it starts, only while `ps`
  shows exactly the command that was started, and is kept beside the pid in `pids.json` as `started`
  (for example `Fri Dec 25 17:35:45 2026`: C locale, UTC, to the second). The other way, a
  marker unique to the run in an argument or the environment, was not chosen: `ps` shows an
  environment only with `-E`, and not reliably for every process, and an extra argument would change
  the command that every other check and test compares. A start time is one second wide, so it
  could not tell two children apart only if one pid were given out again within a second of its
  last use, which takes the kernel through all its other pids first.
- **Older records.** `pids.json` keeps the keys it always had (`pid`, `command`, `what`) and adds
  `started`. A record without one, or whose start time `ps` could not give at the start (the process
  was already gone, or `ps` itself failed), is never signalled: the tool says so at the start and again
  at the stop, and leaves it. A `ps` that fails while the start time is read gives no start time, but
  the pid is still recorded, so a failing `ps` never leaves a running child unrecorded.
- **A child that is still starting is stopped too.** Chrome and each viewer are known to the stop from the
  moment their pid is recorded, not from when they are ready, so Ctrl-C or a crash while Chrome starts stops
  it. A child that does not become ready (it exits, takes more than 30 s, or its readiness check fails) is
  stopped before the error leaves, through the tool's own handle on it (not yet reaped, so its pid cannot
  have been given to another process), even when no start time was read. Every stop starts at once, so one
  child that ignores SIGTERM does not delay another, and the 30 s limit on a crash is never reached by a
  stop that would have finished.
- **A mismatch is said.** When `ps` shows a recorded pid alive but running another command, or
  started at another time, the tool does not signal it and says which pid it left alone, on stderr and in
  `report.json` under `cleanup`, beside the recorded command. That process is another program's, so
  only its executable and start time are repeated, never its arguments (they could hold a token or a
  private path). A pid that has simply ended is not mentioned. A leftover that was left alone this way
  needs a person, as described below.
- **Where the start time is proven.** The start-time check was built and tested on macOS, where `ps`
  shows a start time that is fixed when the process starts. On Linux, `ps` works the start time out from
  the boot time, which can move by a second when the clock is adjusted; that is not tested here. If it
  moves, the recorded and shown times differ, so the tool signals nothing, says
  that pid was left alone, and leaves the child for you (Chrome included). Check it by hand as
  below: the command must be exactly the recorded one, and the start time only a second or two off
  (compare it with the time `pids.json` was written).

## If something is off

- **"look-proof: the machine is N% idle over 2 s, under 40%"**: the live test refuses to start a
  live run on a busy machine, because a run now would fail for the machine, not the page, and a
  full one takes an hour. The figure is the share of all cores' time spent idle over the two seconds before
  the first test. Run again when the machine is quiet. A person may run on a busy machine on
  purpose with `LOOK_PROOF_BUSY=run`, which prints the same sentence as a warning and goes on; a
  pass on a busy machine is still a pass, because no check compares a time. After each test the
  live test prints `the machine was N% idle over the test`, and adds it to the warning of a failed
  test: "was not ready", "did not poll" or "first round did not end" beside a low figure means the
  machine, not the page.
- **"no free port in 4400-4499"**, or a viewer or Chrome that "was not ready": another program
  holds the ports. Find it with `lsof -nP -iTCP:4400-4499 -sTCP:LISTEN`, and run again when it
  is done.
- **Chrome is not at the default path**: pass `--chrome <path to the Chrome program>`. The live
  test runs only with Chrome at the default path.
- **A leftover run folder**: the tool always leaves it. Remove it by hand or let
  `npm run sweep` list it.
- **A leftover process** after the tool was killed: read `pids.json` in the run folder, run
  `TZ=UTC LC_ALL=C ps -ww -o pid=,lstart=,command= -p <pid>` for each entry, and stop it with
  `kill <pid>` only when the command `ps` shows is exactly the `command` recorded beside it and its
  start time is exactly the `started` recorded beside it. Never stop processes by name. On Linux, when
  only the start time differs and by a second or two, and the command is exactly the recorded one, it
  is almost certainly the same process: stop it with `kill <pid>` too.
