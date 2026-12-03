# Running the A2A conformance suite (ACTS) against the local agents

ACTS is the A2A project's conformance test suite, in
[a2aproject/a2a-itk](https://github.com/a2aproject/a2a-itk). It sends an agent the requests its
tests describe and checks each answer; every test has a level (`must`, `should` or `may`). Its
tests come from two A2A pull requests that are not merged yet (#1882, which adds the ACTS
specification, and #2227 on top of it), so a test's level is the draft's, not the released A2A
1.0.1 specification's. [`docs/a2a-conformance.md`](../../docs/a2a-conformance.md) has the latest
result and the reason for every test that does not pass.

This folder is test-only code. It runs the suite against both A2A server paths of
`packages/mesh`, over the JSON-RPC binding:

- **path a**: the hand-written server (`packages/mesh/src/a2a.ts`, which unslop and unslop-code use)
- **path b**: the agent kit's front door over `@a2a-js/sdk` (`packages/mesh/src/kit/front-door.ts`,
  which web search and made agents use)

The last run was against a2a-itk commit `604239c697f03f9b1c012c918caf3bb543c8e4ed`.

## What is here

| File | What it does |
|---|---|
| `test-agent.mjs` | The test agent: a stand-in run for both paths that never calls a model. The message's first word picks a behaviour from the kit's `tck-*` list: `tck-long-running` reports working, waits about 2 s and completes; `tck-cancel` reports working and waits for CancelTask (30 s at most, then it fails); `tck-task-failure` ends FAILED through each path's own failure route; `tck-artifact-data` adds a data part; `tck-complete-task`, `tck-artifact-text` and `tck-stream-basic` complete. Any other `tck-` name fails the task. Text without one completes, upper-cased. |
| `proxy.mjs` | The open default instance. The kit sends some raw requests without a credential and asks for a default instance whose card declares no security scheme. Our servers always require a bearer token, and no product code has an open mode, so this proxy serves the server's card with `securitySchemes`, `securityRequirements` and any signature removed and the interface URL pointing at the proxy. It forwards every other request, body byte for byte, to the unchanged server with `Authorization: Bearer itk-valid-token` added. It listens on `127.0.0.1` and refuses any connection that does not come from a loopback address. |
| `launcher.mjs` | Starts, for each path, the server with the test agent and the proxy in front of it, on `127.0.0.1` and free ports. The proxy is the kit's `--sut-url`; the server itself, which requires the token, is its `--auth-sut-url`. |
| `sut-behaviors.yaml` | The behaviour contract the kit reads: exactly the behaviours above, with the reason for each one left out. |
| `run.mjs` | Runs everything: starts the launcher, runs the kit once per path, stops the launcher. |

`packages/mesh/test/acts-harness.test.ts` tests the test agent, the proxy and the contract.

## How to run it

You need Node 24, the kit checked out and set up by its own instructions, and uv. `run.mjs`
installs and downloads nothing: it runs the kit with `UV_NO_SYNC=1` and `UV_OFFLINE=1`.

1. Install this package's dependencies: `npm ci` in `packages/mesh`.
2. Check out the kit at the commit above and set up its Python environment once:
   `git clone https://github.com/a2aproject/a2a-itk`, `git checkout <commit>`, then `uv sync` in
   it (the kit's own `uv run` does the same on first use). This is the only step that downloads.
3. From the repository root, run:

   ```sh
   ACTS_UV=/path/to/uv node scripts/acts/run.mjs --kit /path/to/a2a-itk --out /tmp/acts-out
   ```

   `ACTS_UV` can be left out when `uv` is on `PATH`. `--path a` or `--path b` runs one path only;
   flags after `--` go to the kit's `run_acts.py` (for example `-- -t CORE-CANCEL-001 -v`).

It takes about a minute. What to expect:

- one line per path saying how the kit exited; the kit exits 1 while any `must` test fails, so
  expect 1 for both paths today;
- `/tmp/acts-out/a.log` and `b.log`, each ending with the kit's summary: passed counts per level and
  one line per failing test;
- `/tmp/acts-out/a/` and `b/`, each holding the kit's JSON report (`acts-report-*.json`), with a
  `result` (`pass`, `fail` or `skip`) and a reason for every test.

If something is off:

- `the harness did not start`: run the launcher alone to see why:
  `node --import packages/mesh/test/ts-hooks.mjs scripts/acts/launcher.mjs /tmp/acts-out/state`.
- The kit exits 2: it could not read a card or set up a run; the log says which.
- uv tries to download something and fails: the kit's environment is not set up yet (step 2).

## How to read the result

Compare each failing test with the list in `docs/a2a-conformance.md`, section "The A2A conformance
suite". Every failure listed there tests something A2A 1.0.1 leaves optional, or a convention of
the kit's own runner. A failure that is not on that list is new and needs a look.
