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
anywhere else as "did not land". It also measures what a picture alone would miss:

- text contrast of at least 4.5 to 1, and 3 to 1 for the marks a case declares;
- controls whose boxes overlap;
- text clipped by a box that does not scroll;
- boxes that must hold still through an answer and the polls after it.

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
`<id>: passed` or `<id>: failed: <first problem>`, then the run folder and the report, and
exits 1 when anything failed.

`npm run test:look-proof` sets `AGENT_INBOX_LOOK_PROOF=1` and runs
`test/look-proof-live.test.ts`. Without the switch, or without Chrome at
`/Applications/Google Chrome.app`, that file is skipped, so CI runs only the fast tests.

## What it keeps where

- **The run folder.** One folder under `$TMPDIR` named `look-proof-` and six random
  characters. It holds Chrome's profile and home, each combination's store, the MCP servers'
  homes, and `pids.json`, a list of every process the tool started (`pid`, `executable`,
  `what`). The tool deletes nothing: it prints the folder's path at the end and leaves it for
  the workspace sweep (`npm run sweep`, see `docs/workspace-hygiene.md`).
- **The output.** `--out` holds `report.json` and one picture per `picture` step, named
  `<combination id>-<name>.png`. The tool refuses an `--out` inside the repository.
- **Processes.** Each child gets an environment built from a short list, never the tool's own,
  with `HOME` and every Agent Inbox path inside the run folder. Ports come from 4400-4499;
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
  A selector can name a seeded ask as `{ref}`, which becomes its id.
- `exceptions`: selectors a check skips, each with its `reason`. `marks`: selectors measured at
  3 to 1.

## Attaching to a development copy of the app (not yet tried)

Attach mode drives a page that is already open in a development copy of the app instead of
starting its own viewer. It has not been run against the app yet. Start the copy by hand with
its own state, every port in 4400-4499:

```sh
export HOME="$TMPDIR/look-proof-app/home"
export AGENT_INBOX_DB="$TMPDIR/look-proof-app/inbox.db"
export AGENT_INBOX_PORT=4450
mkdir -p "$HOME"
npm run electron -- --remote-debugging-port=4451
```

Before attaching, check where the app keeps its own files. Its userData folder
(`app.getPath('userData')`, which holds `launch-master-key` and `relay-key`, see
`electron/main.cjs:641` and `:1097`) may not move with `HOME`. If it still points at the real
Library folder, stop: the copy would read and write the real keys. When it lies inside the
temporary folder, attach:

```sh
node scripts/look-proof/proof.mjs run --attach 4451 --viewer-port 4450 \
  --db "$TMPDIR/look-proof-app/inbox.db" --out "$TMPDIR/look-proof-out"
```

The tool refuses a database outside `$TMPDIR` or under the real `~/.agent-inbox`, and a port
outside 4400-4499. It seeds that store, reloads the page, and only detaches at the end: it never
closes the app's window.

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
