# look-proof: the proof tool

`look-proof` checks the Inbox page the way a person meets it: in a real browser, with real
mouse and key input, in both themes and at two window sizes. It starts its own viewer and a
headless Chrome, fills a fresh store through real MCP calls, runs a case's steps, and writes a
report and pictures. Every byte of state it makes lives in one temporary folder.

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
- controls whose boxes overlap;
- text clipped by a box that does not scroll;
- boxes that must hold still through an answer and the polls after it.

## A press on a label

A label passes its click on to the control it names. Checked in headless Chrome 159 through the
tool's own driver: one real press on a `<label for="...">` fires two clicks, the first on the
label and then one on its control, at the same point, and both are trusted. A label that holds
its control fires the same pair. So when a `press` step's selector matches a label, the tool marks
the label's control too, and counts a click on that control that directly follows the label's
own click as part of the same press: one landed, trusted press. A click on the control alone is
not a press on its label. The live test checks this (`counts a press on a label as one landed,
trusted press`).

## The two commands

```sh
# today's Home in both themes and both sizes, on This Mac
node scripts/look-proof/proof.mjs run --out "$TMPDIR/look-proof-out"

# the same run as a test, which also proves the press and overlap checks on small pages
npm run test:look-proof
```

`run` takes `--case <file>` (default `cases/home-today.json`), and `--view`, `--theme` (`dark`,
`light`) and `--size` (`1440x900`, `1000x700`), each one or more times, to run fewer
combinations. `--chrome <path>` names another Chrome. It prints one line per combination,
`<id>: passed` or `<id>: failed: <first problem>`, each followed by how many samples it could
not measure (`(0 unmeasured)`; the report lists them), then the run folder and the report, and
exits 1 when anything failed.

`npm run test:look-proof` sets `AGENT_INBOX_LOOK_PROOF=1` and runs
`test/look-proof-live.test.ts`. Without the switch, or without Chrome at
`/Applications/Google Chrome.app`, its Chrome tests are skipped, so CI runs only the fast tests.
When a live test fails or times out, it first stops every process recorded in its run folder's
`pids.json` (each after `ps` shows the recorded command), then keeps its folders, renamed with
`-kept` at the end, and prints where they are. A passing test removes its folders.

## What today's Home fails

The command fails on today's app, and that is expected until release 1 fixes these. The live
test lists each one exactly (`TODAY` in `test/look-proof-live.test.ts`), so it passes on today's
app and fails on any new, changed or fixed finding. When a release fixes one, take it off both
lists. No check is loosened for them and the case has no exception.

- **Contrast, light theme**: the `Plan` glyph on a board row, 4.26 to 1 (both sizes); the
  `Plan · Spring plan` line in the open row card, 3.86 to 1; the board id beside it, 2.62 to 1;
  the `Decline` button, 4.44 to 1 (the last three at 1440x900, where the card is open).
- **Contrast, dark theme**: the board id in the open row card, 3.2 to 1 (1440x900).
- **Clipping**: the outcomes card on the dashboard and its list, in every combination; the reply
  box (`textarea.reply-input`) at 1440x900, 34 px of content in 32 px.
- **Holding still**: the fence and tomatoes asks move up 2.3 px when the soil ask opens, and stay
  there through the three polls, in every combination.

## What it keeps where

- **The run folder.** One folder under `$TMPDIR` named `look-proof-` and six random
  characters. Each combination has its own folder in it, named by its id, holding one folder
  per Mac (`laptop/`) with that Mac's store, `HOME`, mesh folder, runtime root and the MCP
  servers' work folders, so no combination starts on files another one left. Only `tmp/`,
  Chrome's profile (`chrome/`) and home (`chrome-home/`), and `pids.json`, a list of every
  process the tool started (`pid`, `executable`, `what`), are shared. The tool deletes nothing: it prints the folder's path at the end and leaves it for
  the workspace sweep (`npm run sweep`, see `docs/workspace-hygiene.md`).
- **The output.** `--out` holds `report.json` and one picture per `picture` step, named
  `<combination id>-<name>.png`. The tool refuses an `--out` inside the repository, and an
  `--out` or a `$TMPDIR` that resolves inside the real `~/.agent-inbox`, before it makes any
  folder or starts any process.
- **Processes.** Each child gets an environment built from a short list, never the tool's own,
  with `HOME` and every Agent Inbox path inside the run folder. The MCP SDK copies `LOGNAME`,
  `SHELL`, `TERM` and `USER` from the tool before it lays the given environment over them, so
  the list gives those four fixed values (`owner`, `/usr/bin/false`, `dumb`, `owner`) and the
  guard refuses a child whose values differ. Ports come from 4400-4499;
  4319 and 4392 are never used. The tool stops only the processes it recorded, by their pid,
  after `ps` shows the command it started.

Motion is forced to calm in every combination. A case that needs the full motion sets it in its
`storage`: `"storage": { "agent-inbox-motion": "full" }`.

## Cases

A case is a JSON file in `cases/`. Each one runs once for every view, theme and size (four
combinations today), each on a fresh store and a fresh browser origin. A combination's id is
`<case>-<view>-<theme>-<width>x<height>`, such as `home-today-this-mac-dark-1440x900`.
[`cases/home-today.json`](cases/home-today.json) is the example:

- `name`, `about`: the case's id and one sentence on what it proves.
- `storage`: keys set in the page's `localStorage` before it loads.
- `seed`: what the store holds first, made through real MCP calls: `status` (a session at
  work), `flag` (an ask with options, named by `ref`), `row` (a board row waiting), `reply` and
  `age`.
- `steps`, run in order: `press`, `key`, `type`, `blur`, `wait` (for polls), `picture`,
  `measure` (`overlap`, `clip`, `contrast` within a scope), `still` (boxes that must not move
  during the inner steps and the polls after them), `see`, `gone`, `count`, and `seed` again.
  A `measure` step fails when it measured nothing: a scope that matches no element, a contrast
  check that could measure no text (or no declared mark), or an overlap check with no control.
  A `gone` step needs an earlier `see` or `press` of the same selector, in each view it runs in,
  so it cannot pass on a selector that never matched.
  A selector can name a seeded ask as `{ref}`, which becomes its id.
- `exceptions`: selectors a check skips, each with its `reason`. `marks`: selectors measured at
  3 to 1.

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

Attach mode runs exactly one combination, so it needs one `--theme` and one `--size` (and a
case with one view): it seeds the app's store, and a second combination would meet the first
one's asks. Start the copy on a new database for each run. The tool refuses a database outside
`$TMPDIR` or under the real `~/.agent-inbox`, and a port outside 4400-4499. After seeding, it
reads `/api/items` from the viewer on `--viewer-port` and stops unless every ask it seeded is
there, so a viewer that reads another store than `--db` is never driven. It reloads the page
and only detaches at the end: it never closes the app's window.

## If something is off

- **"no free port in 4400-4499"**, or a viewer or Chrome that "was not ready": another program
  holds the ports. Find it with `lsof -nP -iTCP:4400-4499 -sTCP:LISTEN`, and run again when it
  is done.
- **Chrome is not at the default path**: pass `--chrome <path to the Chrome program>`. The live
  test runs only with Chrome at the default path.
- **A leftover run folder**: the tool always leaves it. Remove it by hand or let
  `npm run sweep` list it.
- **A leftover process** after the tool was killed: read `pids.json` in the run folder, run
  `ps -o pid=,command= -p <pid>` for each entry, and stop it with `kill <pid>` only when the
  command is the `executable` recorded beside it. Never stop processes by name.
