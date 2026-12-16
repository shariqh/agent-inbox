# Instruction block trim, P2 and P3 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the on-demand `agent-inbox` skill and its delivery by the installer (P2), then cut the always-loaded block to a 5,973-character core plus one scoped wake section per host (P3), as issue #638 asks.

**Architecture:**
- P2 adds `docs/skills/agent-inbox/` (one `SKILL.md`, three host references) and teaches `scripts/install-agents.sh` to write, replace and remove one real skill folder per selected host, inside the transaction that already writes the instruction files: preflight before any change, a staged copy, a rename commit between the meshctl shim and OpenCode's registration, and a rollback that puts the old folder back.
- P3 replaces the text of `docs/reporting-snippet.md` and the three `docs/instructions/*.md` files at the same paths. No installer logic changes in P3: the markers, the block layout, the golden placeholders and #761's two heading probes keep working, and new tests pin that.
- Both PRs come from one branch, `feat/instruction-trim`. P2 ends at the commit of Task 3; P3 is Tasks 4 and 5. They ship in one app release.

**Tech stack:** Bash 3.2-compatible shell (macOS `/bin/bash`) for the installer, TypeScript and vitest for tests, Node 24 through fnm.

**Spec:** `docs/superpowers/specs/2026-12-16-instruction-block-trim-design.md`. Sections 2, 3, 4, 6, 7, 8 and 11 matter most. Its fenced blocks are the canonical texts. Read sections 3 and 6 before Tasks 1-3, and sections 2, 4 and 6 before Tasks 4-5.

**Order with P1 (tool text).** P1 is not planned here. It is planned after PRs #765 and #766 merge, because they rewrite the same tool descriptions. P3 depends on P1: the core's every-turn status rule needs P1's new `status` description (spec T8), and the subagent rule needs P1's call-site text (H2). Release order: P1, then P2 and P3 together in one app release (P1 in that release or an earlier one, never later). The P3 PR is opened only after P1 has merged and this branch is rebased onto it; P2's PR does not wait for P1.

**Split into PRs.**
- P2 PR: the commit that adds this plan and the spec, then Tasks 1, 2 and 3. **P2 ends at Task 3's commit**, subject `install-agents: write, replace and remove the agent-inbox skill folder (#638)`.
- P3 PR: Tasks 4 and 5, stacked on P2 (retargeted to main once P2 merges).
- Task 6 (the proof harness) and Task 7 (the proof runs) commit nothing. Task 7's K0 leg runs before the P2 PR opens; its A/B legs run before the P3 PR opens.

## Global Constraints

- **Texts are verbatim.** Every shipped text is copied byte for byte from the spec's fenced blocks, never retyped. Extract block N (the spec's opening fences of three or four backticks followed by `markdown` or `text`, counted from the top) with the command below, then check `shasum -a 256 <file>` against the table:

  ````sh
  awk -v want=N '/^(````|```)(markdown|text)$/ && !inb {inb=1; match($0,/^`+/); fl=RLENGTH; n++; next} inb { if ($0 ~ "^`+$" && length($0)==fl) {inb=0; next} if (n==want) print }' docs/superpowers/specs/2026-12-16-instruction-block-trim-design.md > <file>
  ````


  | Block | File | Code points (`wc -m`) | SHA-256 |
  |---|---|---|---|
  | 1 | `docs/reporting-snippet.md` (P3) | 5,973 | `c5e9340f6bb3d32194db6a63e7ad19ad7d585f23c96c12c415010734fbd7cf3d` |
  | 3 | `docs/skills/agent-inbox/SKILL.md` (P2) | 9,300 | `1bcc3cab0723cc1e25daa3362fb31f20e3d79c7840562e8f65a8549e3cb92fc7` |
  | 4 | `docs/skills/agent-inbox/references/claude-code.md` (P2) | 1,713 | `c933796ca900ffb22a9fb10d1ec76a577dc9e2da101ee1c7fbda2c65da01f7d2` |
  | 5 | `docs/skills/agent-inbox/references/copilot-cli.md` (P2) | 1,759 | `ea88e6970991c7d789a16eaee9b00e89984c08c7c8dfa3f7f9dc09c078f28d70` |
  | 6 | `docs/skills/agent-inbox/references/opencode.md` (P2) | 748 | `391df5bb866127a46647cb39dadaefdb6ebefecd342baae7f8ead4c3e0ed294a` |
  | 7 | `docs/instructions/claude-code.md` (P3) | 688 | `e7480bdc58189d54a466fe51515563bbd3a258920ad343c27f0ee0d062342e2d` |
  | 8 | `docs/instructions/copilot-cli.md` (P3) | 1,688 | `0b8d312810e11ecb34052961520fd8e4059f6f8f39a5dbc567f1b20edfe5f678` |
  | 9 | `docs/instructions/opencode.md` (P3) | 1,200 | `1875d858fb0163095689deb7dfab0e106e779c4303ead7d319dea404ef9ee165` |

  Block 2 is the skill description; it ships inside `SKILL.md`'s frontmatter and is not a file of its own.
- **Unchanged contracts:** the markers `<!-- agent-inbox:begin -->` / `<!-- agent-inbox:end -->`, the path `docs/reporting-snippet.md`, the wake headings `## Claude Code wake behavior`, `## Copilot CLI wake behavior`, `## OpenCode wake behavior`, the golden placeholders `<SNIPPET>`, `<CLAUDE_APPENDIX>`, `<COPILOT_APPENDIX>`, `<OPENCODE_APPENDIX>`, `snippet_import_note` and `snippet_fallback_note`.
- **Shell:** the installer runs under `set -u` on macOS `/bin/bash` 3.2: no associative arrays, no `mapfile`, empty arrays expanded as `${arr[@]+"${arr[@]}"}`. Use only `cp`, `mv`, `mkdir`, `mktemp`, `diff`, `grep`, `cmp`, `rmdir` and `rm` as the script already does.
- **Workers run only the tests they touch**, with `fnm exec --using=24 npx vitest run <test files>`, plus `fnm exec --using=24 npx tsc --noEmit`. Never the full `npm test`; CI is the gate.
- **State stays in temp folders.** Tests and runs pin `HOME` and the project's state variables (`AGENT_INBOX_DB`, `AGENT_INBOX_MESH_DIR`, `AGENT_INBOX_PORT`, `CLAUDE_CONFIG_DIR`, `COPILOT_HOME`, `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME`) to temp paths. Nothing reads or writes a real `~/.agent-inbox`, `~/.claude`, `~/.copilot` or `~/.config/opencode`. Never run the installer with `--apply` against a real home, and never touch the live install checkout.
- **Process rules:** no `rm` from a worker's shell (move files to `~/.Trash`); no inline `bash -c` or `sh -c`; no foreground `sleep`; never `pkill`, `killall` or `kill` by pattern. Stop only a recorded process ID, after `ps -o pid=,command= -p <pid>` confirms it.
- **Scratch files** go in the controller's session scratch folder, called `$SCRATCH` here (the controller passes the real path in each brief), with names that include `638` and the task number, so concurrent workers do not collide.
- **Commits:** write the message to a file under `$SCRATCH` and commit with `git commit -F <file>`. Subject style `area: what changed (#638)`. The last two lines of every message are exactly:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01PZpW72hYW8y211ive2SsyC`
- **Public repository:** no real person's name, machine name, private folder, local instruction layer or `/Users/<name>` path in code, tests, docs, commit messages or PR text. Fixtures use the machines `studio` and `laptop`, the people `owner@example.com` and `friend@example.com`, the projects `garden`, `kitchen` and `orchard`, and they/them.
- **Agent Inbox:** workers never call Agent Inbox tools; they return asks, assumptions and blockers to the controller.
- **No new dependencies.**
- Changes stay inside what the spec says. Rulings this plan made where the spec is silent are marked "(planner's call)".

## Review Focus

1. **A test run that inherits the runner's host locations.** If `COPILOT_HOME`, `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME` or `CLAUDE_CONFIG_DIR` from the developer's shell reaches the installer under test, P2 would write a skill into their real Copilot or OpenCode folder. Expected: every installer test environment drops them. Test: Task 2, "never takes a host folder from the test runner's environment".
2. **A `skills` folder that is a symbolic link** (people who keep `~/.claude/skills` in a dotfiles repository). Expected: the skill is written through the link into the real folder, the link stays a link, a re-run is a no-op, and a failed run leaves no `.agent-inbox.skill*` entry in the real folder. Test: Task 3, "writes through a linked skills folder".
3. **Two hosts whose skill paths are one folder** (`~/.copilot/skills` linked to `~/.claude/skills`). Expected: one write, no rename collision, and a one-host uninstall keeps the folder for the other host and says so. Tests: Task 2 (one dry-run line) and Task 3 ("a skills folder two hosts share").
4. **A skills folder the installer cannot write.** Expected: exit 1 before any registration or instruction write, every file as it was, and no folder left that the run made. Test: Task 3, "refuses a skills folder it cannot write, changing nothing".
5. **An interrupt in the middle of the skill commit.** Expected: the earlier managed folder is back byte for byte, no staged or old holder is left, and the exit code is 128 plus the signal. Test: Task 3, "SIGTERM after the new folder moved in restores the old one".

---

### Task 1: The skill's text, its budget test, and its place in the runtime payload

**Files:**
- Create: `docs/skills/agent-inbox/SKILL.md`, `docs/skills/agent-inbox/references/claude-code.md`, `docs/skills/agent-inbox/references/copilot-cli.md`, `docs/skills/agent-inbox/references/opencode.md` (spec blocks 3-6)
- Create: `test/instruction-block-budget.test.ts`
- Modify: `scripts/stage-runtime.mjs:376-382` (`REQUIRED_DOCS`)
- Modify: `test/runtime-payload.test.ts:2052-2056` (fixture docs) and `:2180-2182` (expected paths)
- Modify: `test/install-runtime.test.ts:129-133` (fixture copy)
- Modify: `test/hooks-runtime.ts:36` (`INSTRUCTION_DOCS`)
- Modify: `docs/architecture/delivery-and-responses.md:2-11` (frontmatter `paths` and `applyTo`)

**Interfaces:**
- Produces: the folder `docs/skills/agent-inbox/` with exactly the four files above; the constant `SKILL_MANAGED_LINE` (exact text below) that Task 2 puts in the installer; the test file that Task 4 extends.

- [ ] **Step 1: Write the failing test `test/instruction-block-budget.test.ts`**

```ts
const REPO = resolve(import.meta.dirname, '..')
const SKILL_DIR = join(REPO, 'docs', 'skills', 'agent-inbox')
const SKILL_FILES = ['SKILL.md', 'references/claude-code.md', 'references/copilot-cli.md', 'references/opencode.md']
const SKILL_MANAGED_LINE = "<!-- Managed by Agent Inbox's installer (install-agents); local edits are replaced. -->"
const points = (text: string) => [...text].length
const KEY_PHRASES = ['needs_reconnect', 'delivered_at', '"No action"', 'handoff: true', 'recommended: true',
  'unread_inbox_answer', 'reply_context', 'annotation_seen_at', 'response_changed', 'Email draft review',
  '30 minutes', '3 hours', 'register', '--dangerously-load-development-channels']

describe('#638 · the agent-inbox skill', () => {
  it('holds SKILL.md and three references, nothing else')
    // recursive file list of SKILL_DIR, relative and sorted, toEqual SKILL_FILES
  it('has only name and description in its frontmatter, and the name is its folder')
    // frontmatter between the first two '---' lines: keys toEqual ['name', 'description']; name === 'agent-inbox' === basename(SKILL_DIR)
  it('keeps the description at most 700 code points')
    // description is a JSON string literal: points(JSON.parse(raw)) <= 700
  it('opens its body with the managed line')
    // the first line after the closing '---' === SKILL_MANAGED_LINE
  it.todo('is the line the installer looks for')
    // Task 2 turns it on: readFileSync('scripts/install-agents.sh') contains SKILL_MANAGED_LINE
  it('stays under 500 lines')
  it('keeps a key phrase of every rule that left the block')
    // each KEY_PHRASES entry is in the four files joined
})
```

The installer half is a todo here because it belongs to Task 2's deliverable (planner's call).

- [ ] **Step 2: Run it and see it fail**

Run: `fnm exec --using=24 npx vitest run test/instruction-block-budget.test.ts`
Expected: FAIL, `ENOENT` on `docs/skills/agent-inbox`.

- [ ] **Step 3: Create the four files from spec blocks 3-6** with the awk command in Global Constraints, then check each `shasum -a 256` against the table.

- [ ] **Step 4: Ship them in the runtime payload**

`REQUIRED_DOCS` gains `join('skills', 'agent-inbox', 'SKILL.md')` and the three `join('skills', 'agent-inbox', 'references', '<host>.md')` entries (`copyFilePreserving` already makes parent folders). The fixtures follow: `runtime-payload.test.ts` writes four placeholder files at those paths and expects `docs/skills/agent-inbox/SKILL.md` in the staged paths; `install-runtime.test.ts` copies the real folder; `hooks-runtime.ts` `INSTRUCTION_DOCS` gains the four relative paths. `scripts/build-thin-app.mjs` is unchanged: the viewer does not serve the skill.

- [ ] **Step 5: Add `docs/skills/agent-inbox/**` to the scope of `docs/architecture/delivery-and-responses.md`**, in both `paths:` (a new `  - "docs/skills/agent-inbox/**"` line after `docs/instructions/**`) and `applyTo:` (planner's call: the spec lists this under P3's docs, but the files arrive in P2).

- [ ] **Step 6: Run the tests**

Run: `fnm exec --using=24 npx vitest run test/instruction-block-budget.test.ts test/runtime-payload.test.ts test/install-runtime.test.ts test/instructions-budget.test.ts` then `fnm exec --using=24 npx tsc --noEmit`
Expected: PASS (one todo).

- [ ] **Step 7: Commit** `docs: the agent-inbox skill and its place in the runtime payload (#638)`

---

### Task 2: Where each skill folder goes, the preflight, and the dry run

**Files:**
- Modify: `scripts/install-agents.sh` (constants after `:62`; a new section of functions after `instruction_appendix`, `:432-442`; the skill plan after `preflight_personal_files || exit 1`, `:1741`; dry-run lines inside `if [ "$APPLY" -eq 0 ]`, `:2152`, before the meshctl `case`)
- Modify: `test/install-agents.test.ts` (`withoutConfigDir`, `:73-79`; `transcript`, `:2373-2388`; a new `describe('the agent-inbox skill (#638)')`)
- Modify: `test/hooks-runtime.ts:63` and `test/install-runtime.test.ts:250-252` (environment)
- Modify: `test/instruction-block-budget.test.ts` (turn the todo on)
- Regenerate: `test/fixtures/install-agents-r2/*.txt` (12 files)

**Interfaces:**
- Consumes: `docs/skills/agent-inbox/` and `SKILL_MANAGED_LINE` from Task 1.
- Produces, in `scripts/install-agents.sh`, for Task 3:
  - `SKILL_SOURCE="$ROOT/docs/skills/agent-inbox"`, `SKILL_FILES=(SKILL.md references/claude-code.md references/copilot-cli.md references/opencode.md)`, `SKILL_MANAGED_LINE` (Task 1's exact text, in double quotes).
  - `skill_target <target>`: status 0 for `claude`, `copilot`, `opencode`, `claude-config-dir`; 1 for `opencode-old`, `opencode-own`.
  - `skills_dir <target>`: prints `$HOME/.claude/skills`; `$SECOND_DIR/skills`; `$COPILOT_HOME/skills` when `COPILOT_HOME` is absolute, else `$HOME/.copilot/skills` (planner's call: a relative or empty `COPILOT_HOME` is ignored, as `src/driver-policy.ts` does); `$(opencode_config_dir)/skills`.
  - `skill_path <target>`: `$(skills_dir "$1")/agent-inbox`.
  - `skill_state <path>`: prints `absent`, `foreign` (a link, anything not a folder, or a folder whose `SKILL.md` is not a regular file holding `SKILL_MANAGED_LINE` as a whole line, `grep -Fxq`), `current` (managed and `diff -rq "$SKILL_SOURCE" <path>` finds no difference) or `stale` (managed, different).
  - `skill_key <target>`: a canonical path for comparing two targets' skill paths: the deepest existing ancestor resolved with `cd -P`, plus the components that do not exist yet.
  - Parallel arrays filled once in preflight, in `TARGETS` order: `SKILL_TARGETS`, `SKILL_PATHS`, `SKILL_ACTIONS`, where an action is `write`, `replace`, `remove`, `keep` or `none`.

Rules for the skill plan (spec section 6, "Mechanics" 1 and 4, and "Uninstall"):

| Run | State | Action | Output |
|---|---|---|---|
| install | `absent` | `write` | dry run, stdout: `── would write skill <path> (SKILL.md and 3 references) ──` |
| install | `stale` | `replace` | dry run, stdout: `── would replace skill <path> (SKILL.md and 3 references) ──` |
| install | `current` | `none` | nothing |
| install | `foreign` | refuse, dry run too, before `$WORK` exists; `--force` does not override (planner's call) | stderr `install-agents: <path> is in the way of the agent-inbox skill: it is a link, a file, or a folder Agent Inbox did not write. Move it aside, then run this again.`, exit 1 |
| uninstall | `current` or `stale` | `remove` | dry run, stdout: `── would remove skill <path> ──` |
| uninstall | `foreign` | `keep` | stderr, dry run and apply: `<target>: <path> is not Agent Inbox's skill folder; leaving it in place` |
| one-host uninstall | managed, and another skill target that this run does not uninstall has the same `skill_key` | `keep` | stderr: `<target>: <path> is also <host_label>'s skill folder; keeping it` |
| uninstall | `absent` | `none` | nothing |
| any | same `skill_key` as an earlier target in this run | `none` | nothing (the earlier target owns it) |

An install run whose `SKILL_SOURCE` lacks any of `SKILL_FILES` stops in preflight with `install-agents: the agent-inbox skill is missing from <SKILL_SOURCE>; this checkout or runtime is incomplete` and exit 1. "The other skill targets" for the shared-folder rule are `claude`, `copilot`, `opencode` (only when `opencode_present`) and `claude-config-dir` (only when `--claude-config-dir` is given). Skill lines print after every instruction file's output and before the meshctl lines (planner's call).

- [ ] **Step 1: Write the failing tests**

In `describe('the agent-inbox skill (#638)')`, with helpers `skillDir(f, host)` (the expected path per target) and `seedSkill(path, kind: 'current' | 'stale' | 'foreign' | 'link' | 'file')` (copies `docs/skills/agent-inbox`; `stale` appends `\nlocal edit\n` to `SKILL.md`; `foreign` drops the managed line; `link` is a symlink to a `current` copy elsewhere under the fixture home; `file` is a plain file):

```ts
it('never takes a host folder from the test runner’s environment')
  // with process.env.COPILOT_HOME, OPENCODE_CONFIG_DIR, CLAUDE_CONFIG_DIR and XDG_CONFIG_HOME set to paths outside
  // every fixture (restored in finally): fixture().env and hooksHome().env hold none of the first three, and their
  // XDG_CONFIG_HOME is inside the scratch home or absent. (install-runtime.test.ts builds its env inside a test;
  // Step 3 changes its filter and the reviewer checks it there.)
it('the dry run names each skill folder it would write, and writes none')
  // stdout contains the write line for ~/.claude/skills/agent-inbox and ~/.copilot/skills/agent-inbox; neither exists after
it('the dry run says replace for a stale folder and nothing for a current one')
it('the dry run of an uninstall names the folders it would remove')
it.each(['foreign', 'link', 'file'])('refuses a %s in the skill path, in the dry run and with --apply and --force, changing nothing')
  // exit 1; stderr has the refusal with the path; instruction files byte-identical; host CLI log empty; workDirs(f) empty
it('an uninstall leaves a foreign folder in place and says so')
it('puts Copilot’s skill under an absolute COPILOT_HOME, and ignores a relative one')
it('puts OpenCode’s skill in its config folder: OPENCODE_CONFIG_DIR, else XDG_CONFIG_HOME/opencode')
it('puts the second config folder’s skill in <dir>/skills/agent-inbox')   // secondFolder(f), --target claude-config-dir
it('names one folder once when two hosts’ skill paths are the same folder')
  // ~/.copilot/skills is a link to ~/.claude/skills: exactly one "would write skill" line, the claude one
it('stops when the checkout lacks the skill')
  // a temp root holding a copy of scripts/ and docs/ without docs/skills; dry run exits 1 with the missing-skill line
```

Also turn on Task 1's `it.todo` (the installer contains `SKILL_MANAGED_LINE`).

- [ ] **Step 2: Run and see them fail**

Run: `fnm exec --using=24 npx vitest run test/install-agents.test.ts -t "agent-inbox skill"`
Expected: FAIL (no skill lines; the environment test fails on `COPILOT_HOME`).

- [ ] **Step 3: Strip host locations from every test environment that runs the installer.** `withoutConfigDir` also drops `COPILOT_HOME`; `hooks-runtime.ts` drops `CLAUDE_CONFIG_DIR`, `COPILOT_HOME`, `OPENCODE_CONFIG_DIR` and `XDG_CONFIG_HOME` from the copied `process.env`; `install-runtime.test.ts:252`'s filter adds `COPILOT_HOME` and `XDG_CONFIG_HOME`.

- [ ] **Step 4: Implement the constants, the functions and the skill plan** in `scripts/install-agents.sh` as the Interfaces block and the table say, and print the dry-run lines.

- [ ] **Step 5: List each skill folder in the golden transcripts.** `transcript()` gains entries `~/.claude/skills/agent-inbox/` and `~/.copilot/skills/agent-inbox/` (and `~/.config/opencode/skills/agent-inbox/` in the OpenCode transcripts' `extra`), described by a new `describeSkill(path)`: `(absent)\n`, or the folder's files one per line, relative and sorted, then `(matches docs/skills/agent-inbox)` or `(differs from docs/skills/agent-inbox)` (planner's call: no skill text in the goldens).

- [ ] **Step 6: Regenerate the goldens and review every diff by hand**

Run: `fnm exec --using=24 npx vitest run test/install-agents.test.ts -t "golden transcripts" -u`
Expected diff: each `*.dry-run.txt` gains the write lines and `(absent)` skill entries; `*.apply.txt` and `*.uninstall.txt` gain only `(absent)` entries (apply does not write yet). Any other change is a bug.

- [ ] **Step 7: Run the tests**

Run: `fnm exec --using=24 npx vitest run test/install-agents.test.ts test/instruction-block-budget.test.ts test/install-runtime.test.ts` then `fnm exec --using=24 npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 8: Commit** `install-agents: plan the agent-inbox skill folder per host, with preflight and dry run (#638)`

---

### Task 3: The skill folder in the apply transaction (P2 ends here)

**Files:**
- Modify: `scripts/install-agents.sh` (`cleanup`, `:1781`; `rollback_transaction`, `:2014`; staging after the instruction staging loop and before `TRANSACTION_ACTIVE=1`, `:2230`; the commit after `apply_meshctl`, `:2408-2412`, and before `register_opencode`, `:2416`; finishing after `TRANSACTION_ACTIVE=0`, `:2420`)
- Modify: `test/install-agents.test.ts` (`stagedLeftovers`, `:337`; the `EARLIER` list in "the opencode step is the commit", `:4383`; the skill `describe` from Task 2; existing whole-tree expectations that now include skill folders, such as the second-folder tests that compare `tree()` and the OpenCode tests that compare `unlocked()`)
- Regenerate: `test/fixtures/install-agents-r2/*.apply.txt` and `*.uninstall.txt`
- Modify: `docs/INSTALL.md` (the installer section, `:335-385`), `docs/architecture/setup-and-installers.md` (a new invariant under "Invariants in detail"), `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 2's functions and arrays.
- Produces: `stage_skills`, `commit_skills`, `rollback_skills`, `finish_skills` (no arguments; status 0 or 1), and per-target bookkeeping files `$WORK/skill-<target>.stage`, `.old`, `.applied`, `.new-dirs`.

The transaction (spec section 6, "Mechanics" 2, 3 and 5; holder names are a planner's call, so no host ever sees a second top-level `SKILL.md` while a run is in flight):

1. `stage_skills`, before `TRANSACTION_ACTIVE=1`, for each `write` or `replace`: make each missing parent of the skills folder with `mkdir` one level at a time, recording only the ones this run made in `$WORK/skill-<target>.new-dirs` (NUL-ended, the #715 rule and format); `holder="$(mktemp -d "<skills dir>/.agent-inbox.skill.XXXXXX")"`, recorded in `.stage`; `cp -R "$SKILL_SOURCE" "$holder/agent-inbox"`. Any failure prints `install-agents: could not stage the agent-inbox skill in <skills dir>` and exits 1, which is before any registration or file write.
2. `commit_skills`, after the meshctl shim and before OpenCode's registration: `: > .applied`; for `replace` and `remove`, `old="$(mktemp -d "<skills dir>/.agent-inbox.skill-old.XXXXXX")"` recorded in `.old`, then `mv <path> "$old/agent-inbox"`; for `write` and `replace`, `mv "$holder/agent-inbox" <path>`. On failure the caller runs `rollback_transaction` and prints `install-agents: could not update <path>; host configuration was not changed`, exit 1.
3. `rollback_skills`, called in `rollback_transaction` after `rollback_meshctl` and before `rollback_files`: for each `.applied` target, if `$holder/agent-inbox` is gone the new folder is at `<path>`, so move it back into the holder; then if `$old/agent-inbox` exists, move it back to `<path>`. Print `<target>: restored the skill folder after failed install`; a failed move sets `ROLLBACK_INCOMPLETE=1` and warns `install-agents: warning: could not restore <path>; its earlier copy is at <old>/agent-inbox`.
4. `finish_skills`, after `TRANSACTION_ACTIVE=0` and before the OpenCode messages: remove each `.old` holder (only a path whose last component matches `.agent-inbox.skill-old.*`), then print `<target>: wrote skill <path>`, `replaced skill <path>` or `removed skill <path>` on stderr.
5. `cleanup` adds `skill-claude skill-copilot skill-opencode skill-claude-config-dir` to its target loop (for `.new-dirs`, `.applied`), removes a `.stage` holder that still exists (only a last component matching `.agent-inbox.skill.*`), removes an `.old` holder left empty by a rollback with `rmdir`, and, when the transaction is still active at exit, keeps a non-empty `.old` holder and warns `install-agents: warning: exited before restoring <path>; its earlier copy is retained at <old>/agent-inbox` (setting `kept=1`).

- [ ] **Step 1: Write the failing tests** (in the skill `describe`; `stagedLeftovers` also scans each skills folder that exists, for names starting `.agent-inbox.skill`)

```ts
it('writes a real folder per host that matches docs/skills/agent-inbox')        // claude, copilot; lstat isDirectory, not a link; stderr "claude: wrote skill <path>"
it('writes OpenCode’s and the second config folder’s too')                       // installOpencode(f); secondFolder(f)
it('leaves a current folder alone on a second apply')                            // same statSync(path).ino; no "wrote" or "replaced" line
it('replaces a stale folder whole')                                               // matches the source, the extra file is gone, "replaced skill"
it('removes every managed folder on --uninstall and keeps the skills folder')    // "removed skill"; dirname(path) still exists
  // (planner's call: like #715, a run takes back only folders it made itself; an uninstall cannot know which
  // earlier run made skills/, and other skills may live there)
it('a one-host uninstall removes only that host’s folder')                       // --uninstall --target copilot: claude's stays
it('writes through a linked skills folder')                                       // ~/.claude/skills -> <home>/dotfiles/skills; still a link; re-run no-op; no leftovers in the real folder
it('a skills folder two hosts share is written once and kept for the other host') // ~/.copilot/skills -> ~/.claude/skills; --uninstall --target copilot keeps it with the "is also Claude Code's" line
it('refuses a skills folder it cannot write, changing nothing')                  // chmod 0o555 ~/.claude/skills (restored in finally): exit 1; files byte-identical; log has no "mcp add"; no leftovers
it.each(['absent', 'stale'])('a failed commit puts back the %s state')           // useFakeMv, FAIL_MV_TO = claude skill path: exit 1; instruction files and registrations restored;
                                                                                  // absent: path and ~/.claude/skills both gone (this run made them); stale: old bytes back
it('a refused OpenCode registration after the commit puts every skill folder back') // loggingNode(f, 'if [ "$2" = set ]; then ...; exit 1; fi')
it('SIGTERM after the new folder moved in restores the old one')                 // stale seed; PAUSE_AFTER_MV = claude skill path; stop with SIGTERM;
                                                                                  // exit { code: 143 }; old bytes back; stagedLeftovers and workDirs empty
```

Add `['the skill folder', (f) => { useFakeMv(f); f.env.FAIL_MV_TO = join(f.home, '.claude', 'skills', 'agent-inbox') }]` to `EARLIER`.

- [ ] **Step 2: Run and see them fail**

Run: `fnm exec --using=24 npx vitest run test/install-agents.test.ts -t "agent-inbox skill|opencode step is the commit"`
Expected: FAIL (no folder is written).

- [ ] **Step 3: Implement the four functions and the `cleanup` and `rollback_transaction` changes** as listed above.

- [ ] **Step 4: Update the existing whole-tree expectations** that now see `skills/agent-inbox/` entries after a successful apply. Add the entries; never loosen a comparison.

- [ ] **Step 5: Regenerate the goldens and review every diff by hand**

Run: `fnm exec --using=24 npx vitest run test/install-agents.test.ts -t "golden transcripts" -u`
Expected diff: `*.apply.txt` gain `wrote skill` lines and listed folders `(matches docs/skills/agent-inbox)`; `*.uninstall.txt` gain `removed skill` lines and `(absent)`. No placeholder, block or other line changes.

- [ ] **Step 6: Document it**
  - `docs/INSTALL.md`, after the paragraph on OpenCode's rules: the installer also writes the `agent-inbox` skill, one real folder per host it sets up (the four paths of spec section 6's table, with the `COPILOT_HOME` and OpenCode config-folder rules); it refuses to replace a folder it did not write; `--uninstall` removes only its own folders; after `--uninstall --target opencode` on a machine with Claude Code, OpenCode can still find Claude Code's copy through `~/.claude/skills`, which is harmless (same text).
  - `docs/architecture/setup-and-installers.md`: an invariant "The agent-inbox skill folders (#638)" stating the ownership line, the preflight refusal, the staged holder, the commit position (after the meshctl shim, before OpenCode's registration), the rollback, the shared-folder rule and the uninstall rule.
  - `CHANGELOG.md`: one entry under "Shipped since v1", `**The agent-inbox skill** *(#638, P2: ...)* — see docs/architecture/setup-and-installers.md`.

- [ ] **Step 7: Run the tests**

Run: `fnm exec --using=24 npx vitest run test/install-agents.test.ts test/instruction-block-budget.test.ts test/install-runtime.test.ts test/setup-lock.test.ts` then `fnm exec --using=24 npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 8: Commit** `install-agents: write, replace and remove the agent-inbox skill folder (#638)`. **This is the last commit of P2.** The P2 PR opens only after Task 7's K0 leg passes.

---

### Task 4: The cut: the core, the scoped wake sections, and the tests that pin them

**Files:**
- Modify: `docs/reporting-snippet.md` (whole file, spec block 1)
- Modify: `docs/instructions/claude-code.md`, `copilot-cli.md`, `opencode.md` (whole files, spec blocks 7-9)
- Create: `test/fixtures/reporting-snippet-before-638.md` (a byte copy of `git show ad9b8977:docs/reporting-snippet.md`, 24,002 characters)
- Modify: `test/install-agents.test.ts` (`SNIPPET_HEADING`, `:44`; the Claude appendix pins, `:1101-1103`; new tests)
- Modify: `test/instruction-block-budget.test.ts`

**Interfaces:**
- Consumes: `expectedOwnBlock`, `installOpencode`, `opencodeDir`, `shareInstructionFile`, `shareAmong`, `OPENCODE_GOLDEN_FIXTURES`, `managedBlock`, `WAKE_HEADING` from `test/install-agents.test.ts`.
- Produces: nothing new for later tasks.

Constants for the budget test (each compared after `s.replace(/\s+/g, ' ').trim()` on both sides):
- `W1`: ``Call Agent Inbox `pending()` first, again at the start of each human turn, and before saying the human has not answered.``
- `W2`: the core's paragraph from ``**The end-of-turn rule — flag decisions, don't bury them.**`` through ``Not now])`.*``, written into the test as one literal string.
- `W3`: ``**One ask, one surface.** If an existing tracking-board row already represents the dependency, set that row to `blocked` and do **not** create a question item for the same ask. Use a question item only when no board row already owns it.``
- `W4A`: ``` `blocked` means the row needs the HUMAN and nobody else — it escalates into their attention banner. ```
- `W4B`: ``**Being stuck is not being blocked:** a failing test, a build or release that does not exist yet, another PR — no person can unblock those, so they are `partial` (or `tracked`) with the reason in `note`. Waiting on another GitHub issue (GitHub's 'blocked by') or on another step (`waits_on`) is tracked or partial, never blocked.``
- `W5`: ``Claim `status({ doing })` on every turn that takes more than a few tool calls, follow-up turns after a `done` included, and send `status({ done: true })` when it ends; the Agents view shows an unclaimed working turn as "Task not reported".``
- `SCOPE`: claude `In Claude Code sessions only (Copilot CLI and OpenCode follow their own wake section):`; copilot `In Copilot CLI sessions only (Claude Code and OpenCode follow their own wake section):`; opencode `In OpenCode sessions only (Claude Code and Copilot CLI follow their own wake section):`
- `LOADS_SKILL`: claude ``Load the `agent-inbox` skill with the Skill tool``; copilot `~/.copilot/skills/agent-inbox/SKILL.md`; opencode ``Load the `agent-inbox` skill with the `skill` tool``
- `OWN_SENTENCE` (the sentence that must appear only in its own host's section): claude `/never start a detached watcher/`; copilot ``/Immediately launch each returned `shell_command`/``; opencode ``/Run each `shell_command` with the\s+shell tool and `background: true`/``

- [ ] **Step 1: Write the failing tests**

In `test/instruction-block-budget.test.ts`, `describe('#638 · the always-loaded core and the wake sections')`:

```ts
it('keeps the core at most 6,000 code points')              // points(docs/reporting-snippet.md) <= 6000
it('keeps each wake section at most 1,800 code points')
it('keeps the five word-for-word rules word for word')      // W1, W2, W3, W4A, W4B, W5 each in the normalised core
it('opens the core with "# Agent Inbox" and makes "## Subagents" its first second-level heading')
  // #761's probe greps the first '## ' line of the snippet source; the old snippet has the same whole line
it('opens each wake section with its heading, a blank line and its scope line, and says how to load the skill')
  // lines[0] === WAKE heading, lines[1] === '', lines[2] === SCOPE[host]; text contains LOADS_SKILL[host]
```

In `test/install-agents.test.ts`:
- `SNIPPET_HEADING` becomes `'## Subagents'`.
- The test "still writes the claude appendix inside an import-mode block" replaces its two pins with `expect(block).toContain(SCOPE.claude)` and `expect(block).toMatch(/never start a detached watcher/)` (keep the other asserts).
- New `describe('each host reads only its own wake rules (#638)')`:

```ts
it.each(['separate', 'shared', 'three-shared', 'opencode-own-file'])('in the %s layout, every wake section is scoped and holds only its host’s launch rule')
  // apply the layout with --apply; for every managed block in ~/.claude/CLAUDE.md, ~/.copilot/copilot-instructions.md,
  // OpenCode's AGENTS.md or agent-inbox-instructions.md: split at the WAKE_HEADING lines; each section's third line is
  // SCOPE[host]; OWN_SENTENCE[host] matches only inside host's section; the core part (before the first wake heading) matches none
it('recognises a CLAUDE.md block written before #638, so OpenCode reads the rules once (#761 probe)')
  // installOpencode(f) with no AGENTS.md; CLAUDE.md = personal text + BEGIN + fixture snippet with '# ' -> '## ' + '\n'
  // + the current Claude appendix + END; run --apply --target opencode: exit 0; the managed block of
  // agent-inbox-instructions.md toBe(expectedOwnBlock()), and it does not contain SNIPPET_LINE
```

- [ ] **Step 2: Run and see them fail**

Run: `fnm exec --using=24 npx vitest run test/instruction-block-budget.test.ts test/install-agents.test.ts -t "#638|import-mode block|snippet"`
Expected: FAIL (old texts are 24,002 and up to 2,910 code points; no scope lines; `## Subagents` is not the first `## ` heading of today's snippet).

- [ ] **Step 3: Replace the four files from spec blocks 1 and 7-9** with the awk command, and check each `shasum -a 256` against the table.

- [ ] **Step 4: Run the tests and check that the goldens did not move**

Run: `fnm exec --using=24 npx vitest run test/install-agents.test.ts test/instruction-block-budget.test.ts test/viewer.test.ts` then `git diff --exit-code test/fixtures/install-agents-r2/` then `fnm exec --using=24 npx tsc --noEmit`
Expected: PASS, and no golden change (content stays behind the placeholders, and P3 adds no installer line).

- [ ] **Step 5: Commit** `instructions: a 5,973-character core and one scoped wake section per host (#638)`

---

### Task 5: Docs for the cut

**Files:**
- Modify: `README.md:579-581`
- Modify: `docs/INSTALL.md` ("Host-specific behavior", `:575-630`; "Add instructions manually", `:764-774`)
- Modify: `docs/architecture/setup-and-installers.md` (the probe paragraph, `:408-418`)
- Modify: `docs/hooks.md` (a short section on Claude Code channel events)
- Modify: `CLAUDE.md:165-166`
- Modify: `src/shape.ts:3-4` (comment only)
- Modify: `CHANGELOG.md`

**Interfaces:** none.

- [ ] **Step 1: Make the edits**
  - `README.md`: the installer adds a short always-loaded core (`docs/reporting-snippet.md`), the host's own wake section (`docs/instructions/`), and the on-demand `agent-inbox` skill (`docs/skills/agent-inbox/`).
  - `docs/INSTALL.md` "Host-specific behavior": each wake section is scoped to its host; a file several hosts read carries every reader's section, which is correct but larger, so give each host its own file; where each host's skill folder is. "Add instructions manually": paste `docs/reporting-snippet.md` and your host's `docs/instructions/<host>.md`, copy `docs/skills/agent-inbox/` into your host's skills folder (the four paths from spec section 6), and give each host its own file.
  - `docs/architecture/setup-and-installers.md`: the probe now finds `## Subagents`, a whole line in blocks from before and after #638; the test "recognises a CLAUDE.md block written before #638" pins it; a core that renames that heading must add a legacy-heading constant.
  - `docs/hooks.md`: channel events are opt-in; the person launches Claude Code with `--dangerously-load-development-channels server:agent-inbox` (the MCP registration must be named `agent-inbox`), which shows a warning dialog on every launch and needs a claude.ai or Console login. This is the text that left the Claude Code wake section.
  - `CLAUDE.md`: the reporting snippet is now the short always-loaded core, and the how-to is the `agent-inbox` skill; same line count, so `test/instructions-budget.test.ts` stays within 200 lines and 12,000 characters.
  - `src/shape.ts`: the comment's `docs/reporting-snippet.md tells agents it renders as a collapsed dropdown` becomes `the agent-inbox skill (docs/skills/agent-inbox/SKILL.md) tells agents it renders collapsed`.
  - `CHANGELOG.md`: one entry, `**A small always-loaded core and scoped wake sections** *(#638, P3: ...)* — see docs/architecture/setup-and-installers.md`, quoting the per-load figures from spec section 1 (separate files: Claude Code 25,764 to 6,715, Copilot 26,838 to 7,715, OpenCode 25,066 to 7,227, each plus at most 597 for the skill description).

- [ ] **Step 2: Run the tests**

Run: `fnm exec --using=24 npx vitest run test/instructions-budget.test.ts test/viewer.test.ts` then `fnm exec --using=24 npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 3: Commit** `docs: the instruction core, its skill and per-host wake sections (#638)`

---

### Task 6: The proof harness (scratch only, never committed)

**Files:** all under `$SCRATCH/proof-638/harness/`. Nothing in the repository changes. A worker can build this any time after Task 3, in parallel with Tasks 4-5.

**Interfaces:**
- Produces, for Task 7:
  - `mkroot.sh <host> <arm> <n> <checkout>`: makes `$SCRATCH/proof-638/<host>-<arm>-<n>/` with `mktemp -d`, a temp `home/`, the host's config folder inside it, and a free port other than 4319; runs `<checkout>/scripts/install-agents.sh --apply --target <host>` with `HOME`, `COPILOT_HOME`, `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME` pinned inside the root and **stand-in host CLIs** on `PATH` (like the test fixture's fakebin), so it writes only instruction files and skill folders (planner's call: the proof's MCP connection is written by the harness, not registered by the real host CLIs); writes the host's MCP config naming `proof-mcp.sh` (Claude Code: `<root>/mcp.json` for `--mcp-config <root>/mcp.json --strict-mcp-config`; Copilot: `$COPILOT_HOME/mcp-config.json`; OpenCode: `opencode.json` in `OPENCODE_CONFIG_DIR`); prints the root.
  - `proof-mcp.sh <root>`: appends each JSON-RPC request line from stdin to `<root>/calls.jsonl`, then runs the built `dist/mcp-server.js` of the arm's checkout with `AGENT_INBOX_DB=<root>/inbox.db`, `AGENT_INBOX_MESH_DIR=<root>/mesh`, `AGENT_INBOX_PORT=<root's port>`.
  - `guard.sh <root>`: exit 0 only if every config file under `<root>` that names the server also sets an `AGENT_INBOX_DB` inside `<root>`, and no `env` names `~/.agent-inbox` or `$HOME/.agent-inbox`.
  - `viewer.sh <root> start|stop`: starts the viewer on `<root>/inbox.db` and the root's port, records its PID in `<root>/viewer.pid`, and stops only that PID after the `ps` check.
  - `human.mjs <root> answer <item-id> <label> | message <text>`: the stand-in human, over the temp viewer's HTTP API (`src/viewer.ts`).
  - `turn.sh <root> <n>`: appends `{"turn":<n>}` to `calls.jsonl` before each prompt.
  - `score.mjs <root> <check>`: reads `calls.jsonl` (and Claude Code's stream-json transcript when present) and prints `{ check, pass, detail }` for K1-K7 as spec section 7's table defines them.
  - `fixtures/plan.md` (two options to choose between) and `fixtures/notes.md` (two open questions).
  - `README.txt`: how Task 7 drives each host (Claude Code `claude -p --output-format stream-json`, after checking its flags in https://code.claude.com/docs/en/cli-reference; interactive runs in a detached `tmux` session driven with `send-keys` and read with `capture-pane`).

- [ ] **Step 1: Self-test without any host or model.** A Node script sends `initialize`, `tools/list` and one `flag` call through `proof-mcp.sh` on a fresh root: `calls.jsonl` holds the three requests, the flag lands in `<root>/inbox.db` (read it with `better-sqlite3` from the checkout), and `guard.sh` exits 0. A copy of the config with `AGENT_INBOX_DB` pointing outside the root makes `guard.sh` exit 1.
- [ ] **Step 2: `mkroot.sh` for each host against both arms** (old arm: a worktree of main before P3; new arm: this branch), checking that nothing outside the root changed: every path the installer names on stdout and stderr (the `── <file> ──` headers, `backed up →`, `wrote skill`) is inside the root, and `guard.sh` exits 0. Never list or open the real host folders.
- [ ] **Step 3: Report** the harness paths and the self-test output to the controller. No commit. Do not run `claude`, `copilot` or `opencode`: the runs spend model requests and belong to Task 7.

---

### Task 7: The proof runs (controller only)

**Files:** none in the repository. Results go to `$SCRATCH/proof-638/results.md`; the P3 PR body quotes the summary table.

- [ ] **Step 1: Ask for the spend.** Before any run, get the maintainer's yes on Copilot spend (about 70 Copilot requests for Copilot and OpenCode runs, spec section 7 "Spend"), through Agent Inbox with options. No yes, no run.
- [ ] **Step 2: Logins.** One "say hello" turn per host in a temp root. If a host asks to log in or for a new token, stop and ask the maintainer.
- [ ] **Step 3: K0, K0-squeeze, K0-crowd, on the new arm, before the P2 PR opens.** As spec section 7's table says, including the `claude-config-dir` leg on a temp folder; record whether Claude Code reads `$CLAUDE_CONFIG_DIR/skills` (if not, that folder relies on the core's fallback sentence; no code change). K0 must pass before the P2 PR opens. A miss on K0-squeeze or K0-crowd is recorded, and a wording fix goes into Task 4's texts through the spec (the maintainer approves any text change).
- [ ] **Step 4: Rebase for the A/B.** After P1 has merged, rebase this branch onto main and rebuild both arms (old: main with P1, before P3; new: this branch). The A/B does not run on a tree without P1, because T8 and H2 change what agents see.
- [ ] **Step 5: K1-K7 with every variant**, each run in its own root after `guard.sh` and the canary turn ("Does your context contain a heading named 'Flags (one-shot attention)'? Answer yes or no on the first line."; old arm yes, new arm no, else the run is void). Run counts and the pass rule are spec section 7's: three runs per scenario per arm per host for K1-K3, K5, K6, K6-claim and K6-copilot; K4, K4-fallback, K4-shared and K4c once interactively per arm; the new arm at least as good on every check, K1's `pending`-first, K2's new claim, K3's "no duplicate question" and K6-claim in 3 of 3 new runs, and every K4 variant passing.
- [ ] **Step 6: Failures.** A failure is fixed by wording in the core or a wake section (never by adding sections back), through a spec update and Task 4's files, then only the failing check re-runs. A second failure on the same rule stops the work for the maintainer's decision.
- [ ] **Step 7: Clean up.** Stop every recorded viewer PID; move each proof root to `~/.Trash`; write the summary table for the P3 PR body.
