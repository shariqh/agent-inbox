# Settings piece 1: Guides and Help — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Short guide pages that describe today's Settings, opened from a `?` on every Settings group and on the Agent cards tab, from a new Help menu and from every message that names a repo file, plus read-only Logs and "What agents are told" pages, and a `guide` MCP tool so agents read the same pages.

**Architecture:** The pages are Markdown files in `docs/guide/`. A generator turns them into one committed module, `public/guide-pages.js`, and a test fails when the module and the files differ, so the app and the MCP server always carry the same text (`src/` already imports pure modules from `public/`, and the runtime stager follows those imports). The page draws a page in a side sheet beside Settings with a small renderer that only sets text. Electron gets a Help menu whose items reach the page over one new IPC channel. Two new read-only viewer routes feed the Logs and "What agents are told" views, and both are refused to other Macs.

**Tech Stack:** Node 24, TypeScript ESM, Hono viewer, native-ESM `public/` with `.d.ts` beside each module, Electron main in CommonJS, `@modelcontextprotocol/sdk` with zod, vitest (jsdom for the page).

**Spec:** `docs/superpowers/specs/2026-12-15-settings-redesign-design.md`. Read it whole, starting with "Owner's decision (2026-12-16)". Piece 1 is row 1 of section 7, and section 4 "Guides" defines the pages, how they open and their shape. Inventory rows 36, 56, 57 and 59–75 are the scope. The inventory and the approved drawings live in the coordinator's scratch folder:
- `/private/tmp/claude-501/-Users-shariqhirani-Development-a2a-marketplace/61e3bcd7-7579-4181-88ed-100127d10da2/scratchpad/settings-audit/inventory.md`
- `…/scratchpad/settings-redesign/pictures/12-guide-side-sheet.png` (the sheet) and `17-help-menu.png` (the menu). Look at both before Tasks 2 and 3.
- `…/scratchpad/settings-redesign/rig/panes.mjs` and `pic.css` hold the drawings' markup and CSS. Task 2 copies the values it needs from them.

## Rulings

These come from the coordinator and are binding:

1. **Piece 1 describes today's app.** Pages name the Settings groups and labels that exist on this build, plus the Agent cards tab, so the drift test passes now. Later pieces update their own pages. The Agent cards page opens from a `?` on the Agent cards tab's heading.
2. **The instruction-block shrink is not in this piece.** Issue shariqh/agent-inbox#638 owns it. This piece adds only the `guide` tool, its one line in the server's MCP instructions, and one line in `docs/reporting-snippet.md`.
3. **Guide pages are public documentation:** plain, short, connected sentences; the exact labels the app draws; no command lines, variable names or file paths. After the pages are written, the controller runs them through the unslop agent (final step C1).
4. **UI follows the drawings.** Anything the drawings do not show gets pictures at the end of the build (Task 9), so the owner sees what differs.

Calls this plan makes where the spec is silent, each marked "(planner's call)" where used:

- **P1. Bundled by a committed generated module,** not a build step: `scripts/guide-pages.mjs` writes `public/guide-pages.js`, and a test fails when it is stale. The app has no bundler, and this keeps the page, the packaged app and the MCP runtime on one copy.
- **P2. A label is written in bold** (`**Set up agents**`) in the Markdown. The sheet draws it at normal weight, as the drawing shows; GitHub shows it bold. The drift test checks every bold span.
- **P3. The drift test checks the source, not a rendered DOM.** A bold label passes when `public/*.js`, `public/index.html` or `electron/help-menu.cjs` holds it as a whole quoted string (`'…'`, `"…"`, `` `…` ``) or as element text (`>…<`). A small allow-list covers Electron's own role labels (Zoom In, Zoom Out, Actual Size). Booting every Settings state in jsdom would cost far more and still miss states.
- **P4. A page may have more than one steps section.** Shape: `# Title`, a one-sentence summary, one or more `## <task>` sections each holding a numbered list, then `## What you should see`, then `## If something’s off` with three to five bullets. Pages such as Macs cover several tasks.
- **P5. Where a remedy still needs a terminal today, the page says so and links the developer guide** (`https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md`) instead of giving the command.
- **P6. The sheet also hosts Logs, "What agents are told" and a contents list** ("Agent Inbox Guide"), each with a heading and a short lead line. The drawings show only a guide page in the sheet.
- **P7. Logs shows the last 64 KiB** of the wake-hook log, each local agent's log and the three newest started sessions' logs. Control characters other than newline and tab are dropped, and links and non-regular files are skipped.
- **P8. "What agents are told" shows what this build installs:** the reporting block, each program's own extra lines, and which agent skills are linked into which program. It does not read the person's instruction files. Packaging copies `docs/instructions/*.md` beside the reporting snippet so the release app has them.
- **P9. The MCP instructions line goes to Claude Code only** (coordinator's ruling, replacing the planner's call). Copilot and OpenCode keep getting no MCP instructions, by the earlier deliberate choice; they still read the same line through `docs/reporting-snippet.md`, which every host loads. So Claude Code gets the channel text plus the guide line, and the other handshakes do not change.
- **P10. Existing developer docs keep their paths.** `docs/dev/README.md` is a new index that holds the README's developer material and links the existing files (`docs/INSTALL.md`, `docs/hooks.md`, and the others). Moving files would break code comments, packaging lists and tests.
- **P11. README sections about features that no guide page covers** (messaging a session, unsent drafts, PR previews, dependencies in Plans, links in cards) **stay in README.md** (coordinator's ruling, replacing the planner's call): they describe what people use, so they do not belong under developer docs. Fix their stale names and drop any command lines from them; developer material (install commands, variables, file paths, test seams) moves to `docs/dev/README.md`. A later piece folds the feature sections into guides.
- **P12. The MCP tool table is checked rather than generated.** It lives in `docs/dev/README.md`, and a test fails when its names differ from the tools `src/mcp.ts` registers.
- **P13. The empty Home line shows only on This Mac's own window,** when no session exists, never for a guest.
- **P14. Row 36's "Log" on an agent's page is left to piece 5,** whose row in section 7 lists it. Piece 1 ships Help → Logs only.
- **P15. Electron menu items get ids** (`help-guide`, `help-keyboard`, `help-told`, `help-logs`), so Task 9 can press them through the main process.

## Global Constraints

- **Words.** The Help menu items are exactly "Agent Inbox Guide", "Keyboard shortcuts", "What agents are told" and "Logs", in that order. The MCP and snippet line is exactly: "To help the person turn something on, call guide, tell them the Settings path, and never change their settings or Agent Inbox's files yourself." Safety sentences quoted in pages stay whole, copied from the code.
- **Guide pages:** no backticks, code blocks, HTML or images; no file paths (`~/`, `/Users/`, names ending `.md`, `.json`, `.sh`, `.cjs`, `.ts`); no variable names (`[A-Z]{2,}_[A-Z0-9_]+`); no command lines or flags (`npm `, `npx `, `meshctl`, `brew `, `sudo `, `gh auth`, `tailscale serve`, a word starting `--`). Links are `https://…` or `guide:<page id>` only. Bold only labels Agent Inbox itself draws; name macOS or System Settings labels in plain text.
- **Public repo:** no person names, real hosts, tailnets or accounts. Fixtures are studio, laptop, owner@example.com, friend@example.com, and the projects garden, kitchen and orchard. Refer to a person as they/them.
- **CSS:** the stylesheet keeps exactly one width media query, `@media (max-width: 1279px)`. No CSS `order`. Narrow layouts use container queries, or a rule added inside that one existing block. No animation on dash-ribbon rules (`test/motion-css.test.ts`). An element with its own `display` gets a `[hidden]` guard.
- **Page code:** text reaches the DOM only through `textContent`; every href comes from `safeHttpUrl()` (`public/source.js`); links carry `data-link-kind="web"` so Electron main opens them. A new `public/*.js` module gets a `.d.ts` beside it, and every value export must be used by shipping code (`test/dead-exports.test.ts`).
- **Process boundaries:** the MCP server makes no network call and writes nothing to stdout. Every new viewer route is classified in `test/remote-routes.test.ts`.
- **No behaviour change** beyond what a task names.
- **Before touching an area,** read the `docs/architecture/` file that CLAUDE.md's table names for it.
- **Tests:** run with Node 24 (`fnm exec --using=24 …`). Workers never run the full `npm test`. They run the test files they touch plus `fnm exec --using=24 npx tsc --noEmit`; CI is the gate. Scratch directories come from `scratchDir()` in `test/scratch.ts`.
- **State:** tests and runs keep state in a temp directory: pin `HOME`, `AGENT_INBOX_DB`, `AGENT_INBOX_RUNTIME_ROOT` and `AGENT_INBOX_PORT`, and Electron's `--user-data-dir`. Never touch the owner's real data, `~/.agent-inbox`, `~/Development/agent-inbox`, `~/.claude`, `~/.copilot` or `~/.config/opencode`.
- **Clicks:** jsdom tests press controls with the harness's `click()` (`test/dom/harness.ts`), which refuses an unreachable control. Proof in a real browser or app uses real input events (`Input.dispatchMouseEvent`), never `element.click()`.
- **Shell:** no `rm` (move to `~/.Trash` with `mv`), no inline `bash -c` or `sh -c`, no foreground `sleep`. Never `pkill`, `killall` or `kill` by pattern: stop only a recorded process ID after `ps -o pid=,command= -p <pid>` confirms it.
- **Commits:** one per task, on `feat/settings-guides-help`, no push. Write the message to `/private/tmp/claude-501/-Users-shariqhirani-Development-a2a-marketplace/61e3bcd7-7579-4181-88ed-100127d10da2/scratchpad/piece1-task<N>-commit.txt` and run `git commit -F` with that file. Its last two lines are always:

  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01PZpW72hYW8y211ive2SsyC
  ```

## Review Focus

1. **Escape inside the sheet.** With focus in the guide sheet, Escape closes only the sheet and returns focus to the `?` that opened it. Settings stays open. (Test in Task 2.)
2. **The poll and Settings redraws.** An open sheet survives the 3-second poll and a Google Drive group redraw, keeping its page and scroll position. (Test in Task 2.)
3. **A narrow window.** Below 1280 px the sheet covers the page instead of squeezing Settings into a sliver, and the stylesheet still has one width media query. (CSS test in Task 2, picture in Task 9.)
4. **Hostile logs.** A log that is huge, holds control bytes, or is a link to another file never freezes the page or leaks another file: only the tail is read, control bytes are dropped, and links are skipped. (Test in Task 4.)
5. **Help while another Mac's Inbox is on top.** Choosing a Help item brings This Mac's page forward and opens the view there; Logs and "What agents are told" always read This Mac's files. (Test in Task 3.)

---

### Task 1: The guide pages, their shape check and the drift test

**Files:**
- Create: `docs/guide/get-started.md`, `general.md`, `inbox.md`, `google-drive.md`, `opening-files.md`, `macs.md`, `agents.md`, `agent-cards.md`, `unslop.md`, `unslop-code.md`, `request-post.md`, `updates.md`, `something-off.md`
- Create: `scripts/guide-pages.mjs`, `scripts/guide-pages.d.mts`
- Test: `test/guide-pages.test.ts`

**Interfaces:**
- Produces, in `scripts/guide-pages.mjs`:
  - `GUIDE_ORDER: readonly string[]`, the 13 ids above in that order.
  - `checkGuidePage(id: string, markdown: string): string[]`, the problems found, empty when the page is fine.
  - `guideLabels(markdown: string): string[]`, the text of every `**…**` span.
  - `labelDrawn(label: string, sources: string[]): boolean`, the P3 rule.

- [ ] **Step 1: Write the failing tests** in `test/guide-pages.test.ts`:
  - `every page in GUIDE_ORDER exists and no other file is in docs/guide`.
  - `every page passes checkGuidePage`, with each page id in the failure message.
  - `checkGuidePage refuses what a page must not hold`, with one bad sample for each rule in P4 and in the Global Constraints' guide-pages line. For example, a page with a backtick, one with `~/x`, one with `AGENT_INBOX_DB`, one with `npm run`, one with two summary sentences, one with six "If something’s off" bullets, and one with a `[x](file.md)` link each return a non-empty list.
  - `every bold label is drawn by the app` (the drift test). It reads every `public/*.js`, `public/index.html` and `electron/help-menu.cjs` (skipping a missing file) and expects `labelDrawn` to be true for each label, naming the page and label on failure.
  - `labelDrawn matches whole quoted strings only`: `labelDrawn('Check now', ["x('Check now')"])` is true, and `labelDrawn('Check', ["x('Check now')"])` is false.

- [ ] **Step 2: Run them and watch them fail**

  Run: `fnm exec --using=24 npx vitest run test/guide-pages.test.ts`
  Expected: FAIL, because `scripts/guide-pages.mjs` does not exist.

- [ ] **Step 3: Implement the four exports** in `scripts/guide-pages.mjs` and declare them in `scripts/guide-pages.d.mts`. Use these words for the fixed headings: `What you should see` and `If something’s off`, with a curly apostrophe. The summary is at most 25 words. Allow-list for `labelDrawn`: `Zoom In`, `Zoom Out`, `Actual Size`.

- [ ] **Step 4: Write the 13 pages.** Read the code for each group's real labels first (`public/app.js` `renderSetup()` and the modules it calls, `public/mesh-*.js` for the tab). Each page covers only what this build has:
  - **get-started:** download the app (the releases page link), open Settings → Agents and press Set up agents (or Set up again), your first ask arriving in Needs you, and what Home's Working and Quiet lanes show.
  - **general:** Appearance, Motion, Copy text when I select it, Count tokens in chats; text size from the View menu's zoom items; the Keyboard button and its shortcuts panel.
  - **inbox:** Order, and that a list's own sort choice changes only that view; Later section for pinned and snoozed asks; Group plans by their GitHub parent issue; Hide finished on the Plans header; when notes move to Done and when asks turn red (read the rules from `public/attention.js` and its neighbours and state the times); pull-request status needing the GitHub command-line tool signed in on the Mac that holds the Inbox (P5).
  - **google-drive:** the steps in `docs/shared-location.md`, with the group's real name.
  - **opening-files:** Web links, Markdown, Other file types and Add a type, Terminal for sessions, and "Apps and installers are never opened."
  - **macs:** letting your other Macs use this Inbox (the paired-Mac safety sentence kept whole), Add a Mac and Remove, Connect to another Mac, Show its Inbox and Disconnect, why sharing and claude.ai are set on the Mac that holds the Inbox, someone else's Mac and shared projects (the guest sentence kept whole), Open at login, Open desk command, and reaching the Inbox from claude.ai through the relay block.
  - **agents:** the main button (Set up agents, Set up again, Update agents, Match agents) and what each program line says; what wake hooks do (the person-facing half of `docs/hooks.md`); old runtimes; Start sessions from Agent Inbox (its safety sentence kept whole), the session cap and the Worktree folder (Choose…, Use default); restarting running chats after an update.
  - **agent-cards:** browsing the cards and an agent's page (Run history, Details, Refresh); Set up and Turn off for unslop-code and request-post; Add by address and its reach lines; model servers (Add a server, Check, Remove, Make it a server, Change server); asking a chat to make an agent, which today is turned on from a terminal (P5).
  - **unslop, unslop-code, request-post:** what each agent does, how it is set up today (unslop: "Set up in a terminal for now." and P5), what you should see, and its own "If something’s off". request-post is written for any owner.
  - **updates:** Check now, Check for updates automatically, updating the other Mac from Macs, then Update agents in Agents.
  - **something-off:** what each status word in Agents, Macs and the Agent cards tab means, and where to go for each.

  Do not mention the Help menu, Logs or "What agents are told" yet: Tasks 3 to 5 add those lines.

- [ ] **Step 5: Run the tests and make them pass**

  Run: `fnm exec --using=24 npx vitest run test/guide-pages.test.ts`
  Expected: PASS. A drift failure means a label is misspelt or not drawn: fix the page, not the test.

- [ ] **Step 6: Commit** `docs/guide/`, `scripts/guide-pages.mjs`, `scripts/guide-pages.d.mts` and the test, with the subject "guide: pages for today's Settings, a shape check and a drift test".

### Task 2: The bundled pages, the side sheet and the `?` on every Settings group

**Files:**
- Modify: `scripts/guide-pages.mjs`, `scripts/guide-pages.d.mts`
- Create: `public/guide-pages.js` and `.d.ts` (generated), `public/guide-render.js` and `.d.ts`, `public/guide-sheet.js` and `.d.ts`
- Modify: `public/settings-groups.js` and `.d.ts`, `public/app.js` (`SETTINGS_GROUPS`, `renderSetup()`, init), `public/index.html`, `public/style.css`
- Test: `test/guide-pages.test.ts`, `test/guide-render.test.ts`, `test/dom/guide-sheet.test.ts`, `test/guide-sheet-css.test.ts`

**Interfaces:**
- Consumes: `GUIDE_ORDER` from Task 1.
- Produces:
  - `buildGuideModule(dir: string): string` in `scripts/guide-pages.mjs`. Run as a script, it writes `public/guide-pages.js` from `docs/guide`.
  - `GUIDE_PAGES: readonly { id: string, title: string, summary: string, markdown: string }[]` in `public/guide-pages.js`, frozen, in `GUIDE_ORDER`. The title is the `# ` line and the summary is the first paragraph.
  - `renderGuideBody(documentRef: Document, markdown: string): DocumentFragment` in `public/guide-render.js`. It draws everything after the summary: `##` as `h3`, numbered lists as `ol`, bullets as `ul`, paragraphs as `p`, bold as `span.guide-label`, `https` links as `a.settings-link[data-link-kind="web"]`, and `guide:` links as `button.guide-link[data-guide]`. Unknown syntax is drawn as text.
  - In `public/guide-sheet.js`:
    - `installGuideSheet({ documentRef, pages }): GuideSheet`, where `GuideSheet` is `{ open(id: string, from?: Element): boolean, contents(from?: Element): void, showView(view: { title: string, lead: string, body: Node }, from?: Element): void, close(): void }`.
    - `guideButton(documentRef: Document, pageId: string, groupLabel: string): HTMLButtonElement` draws the `?`, with aria-label `Guide: <groupLabel>`.
    - `guideLink(documentRef: Document, pageId: string, text?: string): HTMLButtonElement` draws a link-style button whose text defaults to "Guide".
    - One delegated click listener opens any `[data-guide]` element's page.
  - `renderSettingsGroups(host, { groups })` now takes `groups: { id, label, guide }[]` and draws `div.settings-head` (an `h2.settings-heading` and the `?`) above the panes. It updates both on `select()`.

- [ ] **Step 1: Write the failing tests**
  - `test/guide-pages.test.ts`, `public/guide-pages.js is what the generator writes`: `readFileSync('public/guide-pages.js')` equals `buildGuideModule('docs/guide')`.
  - `test/guide-render.test.ts` (jsdom): a heading, a numbered list, bullets and a bold label give `h3`, `ol > li`, `ul > li` and `span.guide-label`. `[Agents](guide:agents)` gives a `button[data-guide="agents"]`. `[x](https://example.com)` gives an `a[data-link-kind="web"]`. A `<img onerror>` in the text and a `[x](javascript:…)` link come out as plain text with no element made from them.
  - `test/dom/guide-sheet.test.ts` (jsdom, `bootApp`):
    - `every Settings group has a ? that opens its page`: for each of the seven groups, select it, press `.settings-head button` with `click()` from the harness, and expect `#guideSheet` to be shown with `#guideSheetTitle` equal to that page's title. The map is general→general, inbox→inbox, drive→google-drive, files→opening-files, macs→macs, agents→agents, updates→updates.
    - `Escape in the sheet closes only the sheet` (Review Focus 1): focus a step inside the sheet and dispatch Escape. Expect the sheet hidden, `#setup` still shown, and focus on the `?`.
    - `the sheet survives the poll and a Drive redraw` (Review Focus 2): open Agents, call `settle()` across two poll ticks and fire the connect bridge's `onChange`. Expect the same title and the same `scrollTop`.
    - `the other Mac's page and a guest's page have the ? too`, using the hub-mode boot from `test/dom/settings-from-hub.test.ts`. No `/api/` request is made for a page.
    - `× closes and gives focus back`.
  - `test/guide-sheet-css.test.ts`, reading `public/style.css` (Review Focus 3): exactly one `@media (max-width: 1279px)` and no other width media query; `.guide-sheet[hidden]` sets `display: none`; inside the 1279 block, `#setup` has no sheet margin and the sheet spans the window.

- [ ] **Step 2: Run them and watch them fail**

  Run: `fnm exec --using=24 npx vitest run test/guide-pages.test.ts test/guide-render.test.ts test/dom/guide-sheet.test.ts test/guide-sheet-css.test.ts`
  Expected: FAIL, because the modules and `#guideSheet` are missing.

- [ ] **Step 3: Implement.**
  - Generator: output starts with a comment saying it is generated by `scripts/guide-pages.mjs` and must not be edited. Then comes one `export const GUIDE_PAGES = Object.freeze([...])` whose strings are written with `JSON.stringify`. Run `fnm exec --using=24 node scripts/guide-pages.mjs`.
  - `index.html`: as a child of `body` just before `#lightbox`, add `<aside id="guideSheet" class="guide-sheet" aria-labelledby="guideSheetTitle" hidden>`. Inside it go a head (`h2#guideSheetTitle` and `button.guide-close` with aria-label "Close", text ×), a lead `p.guide-lead`, and `div.guide-body`.
  - Sheet: `open` fills the sheet from `GUIDE_PAGES` and ends the body with an "All guides" `guide-link` that calls `contents()`. `contents()` shows the title "Agent Inbox Guide" and one `guide-link` per page (title, with the summary as a hint line). Focus goes to the title (`tabIndex = -1`, `preventScroll`). A keydown listener on the sheet closes it on Escape and stops propagation. Not modal: nothing else becomes inert.
  - CSS, from `rig/pic.css` (`.pic-q`, `.pic-head`, `.pic-sheet*`, `.pic-with-sheet`) renamed to `.guide-button`, `.settings-head`, `.guide-sheet`, `.guide-sheet-head`, `.guide-lead` and `.guide-body`, plus `.guide-label { font-weight: inherit; }` (P2). The Settings margin is `body:has(#guideSheet:not([hidden])) #setup { margin-right: 422px; }`. Inside the existing 1279 block: `#setup` margin 0, and the sheet set to `left: 16px; width: auto`.
  - `app.js`: each `SETTINGS_GROUPS` entry gains `guide`, and `installGuideSheet` is called once in init before `renderSetup()`.

- [ ] **Step 4: Run the tests and make them pass,** with the same command plus `test/dom/settings-groups.test.ts test/dom/settings-group-words.test.ts test/dom/settings-from-hub.test.ts test/dead-exports.test.ts`. Then run `fnm exec --using=24 npx tsc --noEmit`.
  Expected: PASS.

- [ ] **Step 5: Commit**, with the subject "guide: bundle the pages, a side sheet, and ? on every Settings group".

### Task 3: The Help menu, with the guide and keyboard shortcuts

**Files:**
- Create: `electron/help-menu.cjs` and `electron/help-menu.d.cts`
- Modify: `electron/main.cjs` (`installApplicationMenu`, a new `showHelp`), `electron/setup-preload.cjs`, `public/keyboard-ui.js` and `.d.ts`, `public/app.js` (`initGear`), `docs/guide/get-started.md`, `docs/guide/general.md`
- Test: `test/help-menu.test.ts`, `test/main-ipc.test.ts`, `test/electron-links.test.ts`, `test/dom/guide-sheet.test.ts`

**Interfaces:**
- Consumes: `GuideSheet.contents()` from Task 2.
- Produces:
  - In `electron/help-menu.cjs`:
    - `HELP_ITEMS: ReadonlyArray<[HelpTarget, string]>`, where `HelpTarget` is `'guide' | 'keyboard' | 'told' | 'logs'`. This task lists `['guide', 'Agent Inbox Guide']` and `['keyboard', 'Keyboard shortcuts']`.
    - `helpMenuTemplate(open: (what: HelpTarget) => void)` returns `{ role: 'help', label: 'Help', submenu }`. Each item has `id: 'help-<what>'` (P15).
    - `viewMenuTemplate({ developer: boolean, hubItems: object[], zoomItems: object[] | null })` returns the View menu. It has Reload and Force Reload, Toggle Developer Tools only when `developer` is true, the zoom items (the roles when `zoomItems` is null), and full screen.
  - In `electron/main.cjs`, `showHelp(win, what)` calls `openSettings(hubView, …)` to bring This Mac's page forward, then `win.webContents.send('agent-inbox:open-help', what)`.
  - In the preload, `agentInboxSetup.onOpenHelp(callback)` passes the callback exactly one of the four `HelpTarget` strings and drops anything else. It returns an unsubscribe function.
  - `createKeyboardUI(...)` also returns `open()`.

- [ ] **Step 1: Write the failing tests**
  - `test/help-menu.test.ts`: the labels of `helpMenuTemplate(open).submenu` are `['Agent Inbox Guide', 'Keyboard shortcuts']`. Calling each item's `click()` calls `open` with `'guide'`, then `'keyboard'`. The ids are `help-guide` and `help-keyboard`. `viewMenuTemplate({ developer: false, hubItems: [], zoomItems: null })` has no `toggleDevTools` role, and with `developer: true` it has one.
  - `test/main-ipc.test.ts`, following "Settings… brings This Mac forward" (Review Focus 5): with the hub on top, `showHelp(target, 'guide')` shows `null` first and then sends `['agent-inbox:open-help', 'guide']`. A destroyed window gets nothing.
  - `test/electron-links.test.ts`, following "the Settings toggle from the app menu": `onOpenHelp` passes `'guide'`, `'keyboard'`, `'told'` and `'logs'`, and drops `undefined`, `'other'`, `1` and `{}`. Unsubscribing removes the listener.
  - `test/dom/guide-sheet.test.ts`: a fake `agentInboxSetup.onOpenHelp` that hears `'guide'` shows the contents view titled "Agent Inbox Guide". Hearing `'keyboard'` opens `#keyboardbox`.

- [ ] **Step 2: Run them and watch them fail**

  Run: `fnm exec --using=24 npx vitest run test/help-menu.test.ts test/main-ipc.test.ts test/electron-links.test.ts test/dom/guide-sheet.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement.** `installApplicationMenu` builds the View menu with `viewMenuTemplate({ developer: !app.isPackaged, hubItems, zoomItems })`, passing today's `zoomMenuItems(...)` when hub items exist. It appends `helpMenuTemplate((what) => showHelp(win, what))` last on every platform. `initGear` subscribes to `onOpenHelp`. Add one step to get-started ("Help, then Agent Inbox Guide, opens these pages") and one line to general (Help → Keyboard shortcuts).

- [ ] **Step 4: Run the tests and make them pass,** with the same command plus `test/guide-pages.test.ts test/hub-view.test.ts test/electron-updates.test.ts`, then `npx tsc --noEmit`. Regenerate `public/guide-pages.js` after editing pages.
  Expected: PASS.

- [ ] **Step 5: Commit**, with the subject "Help menu: the guide and keyboard shortcuts; developer tools only in developer builds".

### Task 4: Logs

**Files:**
- Create: `src/logs.ts`
- Modify: `src/viewer.ts`, `electron/help-menu.cjs`, `public/app.js`, `docs/guide/something-off.md`, `docs/guide/agents.md`
- Test: `test/logs.test.ts`, `test/viewer.test.ts`, `test/remote-routes.test.ts`, `test/help-menu.test.ts`, `test/dom/guide-sheet.test.ts`

**Interfaces:**
- Consumes: `GuideSheet.showView` (Task 2), `HELP_ITEMS` and `onOpenHelp` (Task 3).
- Produces:
  - `readLogs(o: { dbPath: string, meshDirs: string[] }): LogEntry[]`, where `LogEntry` is `{ id: string, title: string, text: string, cut: boolean }`. The order is: `hook` titled "Wake hooks" (`hook.log` beside the database); then one entry per `<meshDir>/mesh/logs/<agent>-agent.log` titled with the agent's name; then the three newest `launches/<id>/driver.log` beside the database, titled "Started session, <local date and time>" from the file's modified time. A missing file gives no entry.
  - `GET /api/logs` returns `{ logs: LogEntry[] }` with `cache-control: no-store`. `dbPath` is `db.name`, and `meshDirs` is `meshDirsOf(agentHome)`.
  - `HELP_ITEMS` gains `['logs', 'Logs']` as its last item.

- [ ] **Step 1: Write the failing tests**
  - `test/logs.test.ts` (scratch dirs; Review Focus 4):
    - `reads the last 64 KiB and drops the partial first line`: a 200 KiB file gives `cut: true`, `text.length <= 65536`, and text that starts at a line start.
    - `drops control characters but keeps newlines and tabs`.
    - `skips a symlink and a folder named like a log`.
    - `orders hook, agents, then the three newest sessions`.
  - `test/viewer.test.ts`: `GET /api/logs` with a temp `agentHome` and database returns the entries.
  - `test/remote-routes.test.ts`: add `['GET /api/logs', 'reads the hub\'s log files']` to `REFUSED`.
  - `test/help-menu.test.ts`: the labels now end with "Logs" (id `help-logs`).
  - `test/dom/guide-sheet.test.ts`: on `'logs'`, the sheet shows the title "Logs", the lead "What Agent Inbox wrote down on this Mac, newest last.", one `h3` and `pre` per entry, and "Nothing is logged yet." when the list is empty.

- [ ] **Step 2: Run them and watch them fail**

  Run: `fnm exec --using=24 npx vitest run test/logs.test.ts test/viewer.test.ts test/remote-routes.test.ts test/help-menu.test.ts test/dom/guide-sheet.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement.** Read with `lstat`, then `open`/`fstat`/`read` from `size - 65536`, as `src/viewer.ts`'s bounded reads do. Never follow a link. The page fetches `/api/logs` each time the view opens. Add "Help, then Logs" steps to something-off and to agents ("an agent did not wake").

- [ ] **Step 4: Run the tests and make them pass** (same command plus `test/guide-pages.test.ts`), then `npx tsc --noEmit`. Regenerate `public/guide-pages.js`.
  Expected: PASS.

- [ ] **Step 5: Commit**, with the subject "Help → Logs: a read-only page of this Mac's logs".

### Task 5: What agents are told

**Files:**
- Create: `src/agents-told.ts`
- Modify: `src/viewer.ts` (a new option `docsDir?: string`, defaulting to `resolve(process.cwd(), 'docs')` as the snippet does), `scripts/build-thin-app.mjs` (`copyRequiredTree` also copies `docs/instructions/*.md`), `electron/help-menu.cjs`, `public/app.js`, `docs/guide/agents.md`
- Test: `test/agents-told.test.ts`, `test/viewer.test.ts`, `test/remote-routes.test.ts`, `test/package-app-stage.test.ts`, `test/help-menu.test.ts`, `test/dom/guide-sheet.test.ts`

**Interfaces:**
- Consumes: `skillState` and `DEFAULT_MESH_DIR` from `src/mesh-skills.ts`; Tasks 2 and 3.
- Produces:
  - `agentsTold(o: { docsDir: string, meshDir: string, home: string }): AgentsTold`, where `AgentsTold` is `{ block: string, hosts: { host: string, text: string }[], skills: { agent: string, linkedIn: string[] }[] }`.
    - `block` is `reporting-snippet.md`.
    - `hosts` lists Claude Code, Copilot and OpenCode with their `instructions/*.md` text, skipping a missing file.
    - `skills` lists each folder under `<meshDir>/skills`, with the program names from `skillState(...).hosts` that are `'linked'`: "Claude Code", and "Codex and Copilot CLI" for the `agents` target.
  - `GET /api/agents-told` returns `AgentsTold`.
  - `HELP_ITEMS` gains `['told', 'What agents are told']`, placed before Logs.

- [ ] **Step 1: Write the failing tests**
  - `test/agents-told.test.ts` (scratch home and docs): the block equals the snippet file; a missing host file is left out; an agent linked into `.claude/skills` only gives `linkedIn: ['Claude Code']`; and a skills folder that is a link is ignored.
  - `test/viewer.test.ts`: `GET /api/agents-told` with `docsDir` and `agentHome` set.
  - `test/remote-routes.test.ts`: add `['GET /api/agents-told', 'belongs to setup: what setup installs on the hub']` to `REFUSED`.
  - `test/package-app-stage.test.ts`: the staged tree holds `docs/instructions/claude-code.md`, `copilot-cli.md` and `opencode.md`.
  - `test/help-menu.test.ts`: the labels are exactly "Agent Inbox Guide", "Keyboard shortcuts", "What agents are told" and "Logs".
  - `test/dom/guide-sheet.test.ts`: on `'told'`, the sheet shows the title "What agents are told" and the lead "What Set up agents tells your agent programs, and the agent skills they can use.". It then shows `h3` "Every program" with the block in a `pre`, one `h3` "<host> also reads" per host, and `h3` "Agent skills" with one line per skill ("unslop: Claude Code"), or "No agent skills are linked." when there are none.

- [ ] **Step 2: Run them and watch them fail**

  Run: `fnm exec --using=24 npx vitest run test/agents-told.test.ts test/viewer.test.ts test/remote-routes.test.ts test/package-app-stage.test.ts test/help-menu.test.ts test/dom/guide-sheet.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement** the module, the route, the packaging copy and the view. Add one step to the agents page: "To read what your agents are told, choose Help, then What agents are told."

- [ ] **Step 4: Run the tests and make them pass** (same command plus `test/guide-pages.test.ts test/dead-exports.test.ts`), then `npx tsc --noEmit`. Regenerate `public/guide-pages.js`.
  Expected: PASS.

- [ ] **Step 5: Commit**, with the subject "Help → What agents are told: the block Set up installs and the linked skills".

### Task 6: Guide links in place of repo files, the Agent cards `?` and the empty Home

**Files:**
- Modify: `public/agents.js`, `public/mesh-setup.js`, `public/runtimes.js`, `public/remote-words.js`, and the code in `public/app.js` that draws those messages; `public/app.js` (remove `renderSetUpByHand` and `SET_UP_BY_HAND`; add the cards `?` beside `#pageTitle`); `public/agents-home.js` and `.d.ts`; `public/style.css`
- Test: `test/dom/guide-entry.test.ts`, and update the existing tests that pin the old words (find them with `grep -rln "docs/hooks.md\|docs/unslop.md\|docs/model-servers.md\|docs/INSTALL.md\|AGENT_INBOX_REMOTE_PORT\|OPENCODE_CONFIG_DIR\|Set up by hand" test/`)

**Interfaces:**
- Consumes: `guideLink`, `guideButton` and `GuideSheet.open` from Task 2.
- Produces: `installAgentsHome` deps gain `connectAgents?: () => boolean`, `onSetUpAgents?: () => void` and `openGuide?: (id: string, from: Element) => void`.

The new words and the page each link opens:

| Where | Today | New text, then a Guide link to |
|---|---|---|
| `agents.js` `MANUAL_HOOKS` | "…Run Agent Inbox's hook installer in a terminal, as docs/hooks.md describes." | "Setup can't move these hooks." → agents |
| `agents.js` `OPENCODE_REASONS.folder` | "XDG_CONFIG_HOME or OPENCODE_CONFIG_DIR is not an absolute path" | "its config folder setting is not a full path" → agents |
| `mesh-setup.js` `TERMINAL` | "Set up in a terminal for now (docs/unslop.md)." | "Set up in a terminal for now." → unslop |
| `mesh-setup.js` `KEY_CHECKS.command` | "…without your terminal’s settings (docs/model-servers.md)." | "The command gave no key. The app runs it without your terminal’s settings." → agent-cards |
| `mesh-setup.js` `KEY_CHECKS.env` | "…cannot read this key (docs/model-servers.md)." | "The app cannot see your terminal’s variables, so it cannot read this key." → agent-cards |
| `runtimes.js` | "Only the released app removes old runtimes; docs/INSTALL.md says how to from a terminal." | "Only the released app removes old runtimes." → agents |
| `remote-words.js` `port_clash.refused` | "…Choose another AGENT_INBOX_REMOTE_PORT." | "Sharing can’t use the same port as the Inbox itself." → macs |

- [ ] **Step 1: Write the failing tests** in `test/dom/guide-entry.test.ts` (jsdom, `bootApp`):
  - `no message names a repo file or a variable`: across `public/*.js`, no string literal outside comments that contains a space (a sentence, not a key) matches `docs\/[\w-]+\.md` or `[A-Z]{2,}_[A-Z0-9_]+`. Keep any allow-list short, with a reason for each entry.
  - For each row of the table, draw the state that shows the message with the existing fakes (`test/dom/agent-setup-fake.ts`, `agent-cards-fake.ts`). Expect the new text and a `button.guide-link[data-guide="<page>"]` beside it, and expect pressing it to open that page.
  - `Settings → Agents has no Set up by hand link`.
  - `the Agent cards tab has a ? that opens agent-cards`, and on an unslop-code agent page it opens unslop-code.
  - `an empty Home offers Connect your agents and Set up agents` (P13): with no sessions in a local boot, the Working lane's empty block shows a `guide-link` "Connect your agents" (page get-started) and a button "Set up agents" that opens Settings on the Agents group. A guest boot and a hub-mode boot show neither.

- [ ] **Step 2: Run it and watch it fail**

  Run: `fnm exec --using=24 npx vitest run test/dom/guide-entry.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement.** Where a message is a constant string drawn by `textContent`, keep it a string and have its drawing code append `guideLink(document, page)`. Do not build HTML from it. Add the cards `?` with `guideButton` beside `#pageTitle` only while the cards tab shows, and update its `data-guide` when an agent page opens. Give the `?` a `[hidden]` guard if it sets `display`.

- [ ] **Step 4: Run the tests and make them pass,** with this command plus the existing tests the grep found, `test/guide-pages.test.ts` and `test/dead-exports.test.ts`, then `npx tsc --noEmit`.
  Expected: PASS.

- [ ] **Step 5: Commit**, with the subject "guide: links in place of repo files and variables, ? on Agent cards, and the empty Home's first step".

### Task 7: The `guide` MCP tool

**Files:**
- Create: `src/guide.ts`
- Modify: `src/mcp.ts`, `docs/reporting-snippet.md`, `CLAUDE.md` and `.github/copilot-instructions.md` (their MCP tool lists), and any `docs/architecture/*.md` that lists the tools (find them with `grep -ln "ack_message" docs/architecture`)
- Test: `test/guide-tool.test.ts`, `test/mcp.integration.test.ts`

**Interfaces:**
- Consumes: `GUIDE_PAGES` from Task 2.
- Produces, in `src/guide.ts`:
  - `GUIDE_INSTRUCTION: string`, the exact line from the Global Constraints.
  - `guideList(): { page: string, title: string, summary: string }[]`
  - `guideRead(page: string): { page: string, title: string, text: string } | null`, where `text` is the page's Markdown.
  - The tool `guide`, with input `{ page?: z.enum(<the ids>) }` and this description: "Read Agent Inbox's own guide pages, the same ones the app shows the person. With no page: every page with one line each. With page: that page. Use it to tell the person the Settings path that turns something on; never change their settings or Agent Inbox's files yourself."

- [ ] **Step 1: Write the failing tests**
  - `test/guide-tool.test.ts`: `guideList()` has 13 entries in `GUIDE_ORDER`; `guideRead('agents')?.text` starts with `# Agents`; `guideRead('nope')` is null.
  - `test/mcp.integration.test.ts`, in the existing tool-list and channel tests:
    - `listTools()` includes `guide`.
    - `guide({})` returns `{ pages }` with 13 entries.
    - `guide({ page: 'macs' })` returns `{ page: 'macs', title, text }`.
    - `guide({ page: 'nope' })` is a tool error that names the valid ids.
    - Claude Code's `getInstructions()` contains both the channel text and `GUIDE_INSTRUCTION`.
    - Copilot's and OpenCode's `getInstructions()` stay as they are today: no instructions (P9).

- [ ] **Step 2: Run them and watch them fail**

  Run: `fnm exec --using=24 npx vitest run test/guide-tool.test.ts test/mcp.integration.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement.** Register `guide` in `buildMcpServer` with `heartbeat(callSession(extra))` and a JSON text result. Join the instructions as `` `${CHANNEL_INSTRUCTIONS} ${GUIDE_INSTRUCTION}` ``. Leave the initialize handler's answer to clients other than Claude Code unchanged (P9). Add the same line as its own paragraph right after the snippet's opening paragraph, and add `guide` to the tool lists.

- [ ] **Step 4: Run the tests and make them pass,** with the same command plus `test/instructions-budget.test.ts test/install-agents.test.ts test/viewer.test.ts test/dead-exports.test.ts`, then `npx tsc --noEmit`.
  Expected: PASS.

- [ ] **Step 5: Commit**, with the subject "MCP: a read-only guide tool, and one line telling agents to use it".

### Task 8: README, developer docs and stale names

**Files:**
- Modify: `README.md`, `PRODUCT.md`, `docs/INSTALL.md`, `docs/hooks.md`, `docs/shared-location.md`, `docs/request-post.md`, `docs/made-agents.md`
- Create: `docs/dev/README.md`
- Test: `test/dev-docs.test.ts`

**Interfaces:**
- Consumes: the tool names registered in `src/mcp.ts` (Task 7 added `guide`).

- [ ] **Step 1: Write the failing tests** in `test/dev-docs.test.ts`:
  - `the developer tool table names exactly the registered tools` (P12): the first-column names of the table under `## MCP tools` in `docs/dev/README.md` equal the names in `server.registerTool(\n    '<name>'` in `src/mcp.ts`, sorted.
  - `README points to the guide and the developer docs and is short`: README links `docs/guide/get-started.md` and `docs/dev/README.md`, has a releases link, and is under 120 lines.
  - `no doc uses a retired Settings name`: none of `README.md` and `docs/**/*.md` (outside `docs/superpowers/`) contains "Settings → Plans", "Settings → Links", "Settings → Shared location" or "Copy text when selected".
  - `request-post reads for any owner`: `docs/request-post.md` has no person's name and no "Tell" followed by a capitalised name.

- [ ] **Step 2: Run it and watch it fail**

  Run: `fnm exec --using=24 npx vitest run test/dev-docs.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Write the docs.**
  - **README:** keep the title and pitch, and add a Download section with the releases link. Add "Read the guide", which links each page in `docs/guide/`, and "For developers", which links `docs/dev/README.md`. Keep the feature sections no guide page covers (P11), with stale names fixed and any command lines moved to `docs/dev/README.md`. Keep Project links and License.
  - **`docs/dev/README.md`** gets the rest of the README:
    - building from source, the browser viewer, architecture, the local security model, development and the roadmap;
    - "## MCP tools", the table plus `request` and `guide`;
    - "Set up by hand", which points to `docs/INSTALL.md#manual-mcp-registration`;
    - "Environment variables and test seams", one line per inventory C row. If the inventory file is gone, rebuild the list with `grep -rhoE "process\.env\.[A-Z_]+" src electron scripts | sort -u`;
    - links to every existing developer doc (P10).
  - **Stale names:** README:635 → "Settings → Inbox", README:711 and `shared-location.md:80` → "Settings → Opening files", `shared-location.md:42` → "Settings → Google Drive", and the label "Copy text when I select it".
  - **Other fixes:** list Claude Code, Copilot and OpenCode in `docs/INSTALL.md`'s opening lines. Remove `docs/hooks.md`'s "Setup panel offers the same block" sentence. Rewrite `docs/request-post.md` for any owner, and drop the `--checkout` advice for app users from `docs/made-agents.md`.
  - **PRODUCT.md:** rewrite it, in about 30 lines, for people who run Claude Code, Copilot or OpenCode. Cover the Inbox, plans, sessions, agent cards, other Macs, shared projects and the relay.

- [ ] **Step 4: Run the tests and make them pass,** with the same command plus `test/instructions-budget.test.ts`.
  Expected: PASS.

- [ ] **Step 5: Commit**, with the subject "docs: README points to the guide; docs/dev holds the developer material; stale names fixed".

### Task 9: Pictures of what the drawings do not show

**Files:** none in the repo. Pictures go to `/private/tmp/claude-501/-Users-shariqhirani-Development-a2a-marketplace/61e3bcd7-7579-4181-88ed-100127d10da2/scratchpad/settings-piece-1/pictures/`, with an `index.md` listing each picture and what differs from drawings 12 and 17.

- [ ] **Step 1: Start an isolated viewer and headless Chrome** as `rig/up.mjs` does, with a fake HOME, a scratch database, `AGENT_INBOX_RUNTIME_ROOT` and a free port, after `fnm exec --using=24 npm run build`. Seed fixture data for garden, kitchen and orchard, two fake agent logs, and one skill folder. Record both process IDs.

- [ ] **Step 2: Take the in-page pictures at 1440×900.** Press every control with `Input.dispatchMouseEvent`, using the rig's `press`.
  1. Settings → Agents with its guide open (compare it with drawing 12).
  2. The contents view.
  3. The Agent cards tab with its `?`.
  4. The empty Home with "Connect your agents".
  5. A Guide link beside "Set up in a terminal for now."
  6. The same sheet at 1100×800, the narrow layout.
  7. The sheet in Dark.

- [ ] **Step 3: Start the dev Electron app with isolated state.** Run `npx electron . --user-data-dir=<scratch>/user-data --inspect=<port> --remote-debugging-port=<port>` with the same environment. Over the main-process inspector, press `Menu.getApplicationMenu().getMenuItemById('help-logs').click()`, then `'help-told'`, and take pictures 8 (Logs) and 9 (What agents are told). The native Help menu itself is not pictured: `test/help-menu.test.ts` pins its labels.

- [ ] **Step 4: Stop each recorded process ID** after `ps -o pid=,command= -p <pid>` confirms it. Write `index.md`, and report its path to the controller. No commit.

### C1 (controller): unslop the pages

- [ ] Run the unslop agent over each `docs/guide/*.md` page, **one page per call, never in parallel and never retried**. A call that fails leaves that page as it is and goes in the report.
- [ ] Apply the edits. Then run `fnm exec --using=24 node scripts/guide-pages.mjs`, then `fnm exec --using=24 npx vitest run test/guide-pages.test.ts test/guide-tool.test.ts`. A drift failure means unslop changed a label: put the label back.
- [ ] Retake picture 1 if the Agents page changed. Commit with the subject "guide: plain-language pass".
