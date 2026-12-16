---
paths:
  - "src/chat-index.ts"
  - "src/chat-parse.ts"
  - "src/chat-usage.ts"
  - "src/chat-usage-check.ts"
  - "src/chat-usage-thread.ts"
  - "src/chat-usage-worker.ts"
  - "public/usage.js"
  - "public/chats.js"
  - "public/chats-view.js"
  - "electron/chat-resume.cjs"
applyTo: "src/chat-index.ts,src/chat-parse.ts,src/chat-usage.ts,src/chat-usage-check.ts,src/chat-usage-thread.ts,src/chat-usage-worker.ts,public/usage.js,public/chats.js,public/chats-view.js,electron/chat-resume.cjs"
---

# Chat index, `GET /api/chats` and the chats in Find (#586)

PR 1 of the chat directory: the viewer server lists the Claude Code and Copilot CLI chats on this Mac from their metadata. PR 2 adds the Chats tab, which lists them with a copy-resume-command control; UX pass slice 4, step B folds it into Find's Chats chip ([Chats in Find](#chats-in-find-pr-2-ux-pass-slice-4-step-b)). PR 3 adds Resume in Terminal in the desktop app ([Resume in Terminal](#resume-in-terminal-pr-3)), using the terminal setting (`electron-app.md`).

Both modules are **viewer process only**. `src/chat-parse.ts` is pure (no import, clock, process or disk, pinned by `test/chat-parse.test.ts`). `src/chat-index.ts` holds the file reads, the cache, liveness and the response body. Neither may enter the stdio MCP import graph (`test/prstate.test.ts`). `chat-parse.ts` also holds `lockHeld`, the one pure rule for a held `inuse.<pid>.lock`.

## What is read

| | Claude Code | Copilot CLI |
|---|---|---|
| Chats | `~/.claude/projects/<slug>/<uuid>.jsonl` | `~/.copilot/session-state/<uuid>/workspace.yaml` |
| Read | the first and last 64 KiB (`CHAT_WINDOW_BYTES`) of each transcript, or the whole file when it fits in one window | the whole `workspace.yaml` (at most 64 KiB) |
| Keys and records | `cwd` (first seen), `gitBranch` (last), `timestamp` (first and last), `entrypoint` (first); records `custom-title`, `ai-title` and `pr-link` | `id`, `cwd`, `git_root`, `branch`, `repository`, `name`, `user_named`, `client_name`, `created_at`, `updated_at` |
| Live | `~/.claude/sessions/<pid>.json` (`pid`, `sessionId`, `startedAt`) | an `inuse.<pid>.lock` file in the chat folder |
| Retention | `cleanupPeriodDays` in `~/.claude/settings.json` | none |

A record is parsed, the named fields are copied and the record is dropped. The tail window's first line and the head window's last line are cut mid-line, so they are dropped (a head that holds the whole file keeps its last line). A line longer than a window is never parsed.

Title rules:

- **Claude:** the last `custom-title` (a name the user typed), else the last `ai-title`. The brief asked for the last `ai-title`; a typed name outranks it because it is the user's own. A title is one line, free of control and bidi characters, at most 200 characters. `titleAuto` is always `false`.
- **Copilot:** `name` is the title of every chat that has one. It is Copilot's own display name for the chat (what its resume picker shows) and the source the approved design in #586 names. When the user did not name the chat (`user_named` is not `true`), Copilot sets `name` to **the opening of the chat's first prompt**, and the entry has `titleAuto: true`. That opening is the only prompt text the index ever returns. It is reduced to the first non-empty line, whitespace collapsed, control, bidi and zero-width characters removed, and cut to at most 120 characters (119 and an ellipsis `…` when it was longer). Nothing else from a chat's messages is read or returned. A name the user typed has `titleAuto: false`. A chat with no `name` has `title: null` and `titleAuto: false`.

A strict YAML subset reads `workspace.yaml`: only column-0 `key: value` lines for the keys above, with plain, `'single'` and `"double"` scalars and `|`, `|-`, `>`, `>-` blocks. Anything else (flow collections, anchors, tags, a nested map, a duplicate key, an unknown escape) leaves that key missing and the others still read. There is no YAML dependency. Each line is split by a prefix match and a linear blank trim, never one regex with a lazy value between two blank runs, which backtracks cubically on `key:` + thousands of blanks + a lone `\r`; `parseGitOrigin` follows the same rule. A line holding a `\r`, U+2028 or U+2029 past the key is left unread.

## What is never read

- Message text. The index reads only the two windows of each transcript. The token counter ([Token counts](#token-counts-693-release-1)) reads whole transcripts, but parses only the lines that hold `"assistant"`, copies four numbers, the message id (hashed, never returned), the subagent flag and the time from each assistant record, and drops the record. The tests plant a `SECRET` marker in user, assistant and `last-prompt` records and on the second line of an automatic Copilot name, and check it never comes back.
- The chat index only `lstat`s `events.jsonl` (its existence and mtime) and never opens it. The token counter reads it ([Copilot CLI and OpenCode](#copilot-cli-and-opencode-693-release-2)), but parses only the lines that hold `"session.shutdown"`, copies their numbers, and drops the record; every other line, prompts and replies included, is passed over as bytes. `session.db`, `sessions-index.json` (it holds `firstPrompt`) and a lock file's contents are never opened either.
- Nothing is read at server start. The first read is the first API request.

## Never written, never spawned

The index does not write to either tool's folders, and it starts no process. The project name comes from git's own files (below), because `git remote get-url origin` over this Mac's folders took 11 seconds. `inferProject` is always called with an explicit origin (`string | null`), since only `undefined` makes it run git. A source test pins `chat-index.ts`'s exact import list (so `./infer.js` supplies `inferProject` and nothing else, not `inferStream`, `inferRepo` or `remoteUrl`) and the two-argument call.

Every read opens the file with `O_NOFOLLOW | O_NONBLOCK`, then `fstat` must show a regular file owned by this user, and then it reads at most its cap. Symlinks, FIFOs and other special files, unreadable files and oversized ones are skipped; nothing throws. The two root folders may be symlinks (the user's own setup); everything inside them is never followed. A folder or file name must be a lowercase UUID (a transcript is `<uuid>.jsonl`; a Claude project folder matches `[A-Za-z0-9_-][\w.-]*`) before it reaches a path join. Copilot's `pending-session:…` and `optimistic-…` folders are not chats.

The index is **POSIX-only for now**: `cleanPath` accepts absolute `/…` paths only and the temp-folder rule knows POSIX roots, so `read()` returns an empty list on Windows.

## Entry

`{ id, tool, title, titleAuto, project, cwd, branch, createdAt, lastActiveAt, live, pr, hidden }`. In the list, a live chat whose process has a session card also carries `session` ([Jump to session](#jump-to-session)).

- `title` is described under Title rules. `titleAuto` is `true` only for Copilot's automatic name, so a UI can tell it from a name a person chose.
- `cwd` is the folder the chat started in (Claude: the first `cwd` seen, Copilot: `cwd`), which `--resume` needs. It is null when the files do not say.
- `lastActiveAt` is the **later** of the newest timestamp the tool wrote and a file mtime: for Claude the transcript's mtime (the last 64 KiB can be one huge tool result with no complete record), for Copilot `events.jsonl`'s mtime, which is `lstat`ed on every read because an append to it does not change the folder's mtime and `updated_at` lags a resumed chat.
- `pr` is the last valid `pr-link` record (`https://github.com/<owner>/<repo>/pull/<n>`), Claude only.

### Project

`project = inferProject(folder, origin ?? slug ?? null)`, matching how the MCP server names a project (the origin URL's last path segment, else the folder name), so a worktree such as `widget-wt-x` is `widget`.

- `folder` is Copilot's `git_root ?? cwd`, or Claude's `cwd`.
- `origin` is read from git's files when the folder still exists, walking up at most 10 levels to the first `.git`. A `.git` directory gives its `config`; a `.git` file's `gitdir:` pointer gives a gitdir whose `commondir` leads to the shared `config`. The `url` under `[remote "origin"]` is the origin. Pointer files are capped at 4 KiB, a config at 64 KiB, and the result is cached per folder for 60 seconds, misses included. A folder that is gone is not walked, because a parent could belong to an unrelated repository.
- `slug` is Copilot's `repository` (the chat's own repository), or the Claude `pr-link` repository, when it matches `owner/name`. The Claude slug counts only when the chat's folder is gone: a folder that exists but is not a git repository is named after the folder, as the MCP server names it, and a PR in another repository must not rename it.
- With no folder at all the project is `unknown`.

### Live

A liveness check is `process.kill(pid, 0)` only: EPERM counts as alive, ESRCH as dead. A pid must be an integer from 2 to 2^31−1 (`kill(0)` and `kill(-1)` signal process groups, and pid 1 is always alive). Boot time is `now − os.uptime()`.

- **Claude:** `<pid>.json` is at most 16 KiB, its `pid` equals the file name, its `sessionId` is a UUID, the pid is alive, and `startedAt`, when it is a number, is not before boot (minus 5 seconds). A chat is live if any such file names it.
- **Copilot:** an `inuse.<pid>.lock` that is a regular file, with a live pid and an mtime not before boot (minus 5 seconds; `lockHeld`). If one pid holds locks in several folders, only the newest lock counts (the one-chat route and the driver's re-check apply the first rule to one folder and not the newest-lock rule: [one Copilot chat](#one-copilot-chat-get-apichatscopilotid-586-phase-2-pr-4)). Stale locks (a crashed session leaves one behind) are the normal case.

These are the reused-pid checks the files allow: a pid from before this boot, and one pid in two sessions. A pid reused within one boot by an unrelated process cannot be told apart from the files.

## Hidden by default

`hidden` lists why a chat is left out of the default list; `?all=1` includes every chat.

| Reason | Rule |
|---|---|
| `temp` | the chat's folder is `/tmp`, `/private/tmp`, `/var/folders` or `/private/var/folders`, or under one |
| `non-interactive` | Claude: the entrypoint starts with `sdk-` (`sdk-cli`, print mode); `cli` and `claude-vscode` are interactive. Copilot: `client_name` is present and is neither `github/cli` nor `github/autopilot` (so `agent-inbox-driver` is hidden) |
| `empty` | Copilot only: no `events.jsonl`, which means nothing was ever said in the folder |
| `folder-gone` | the chat's `cwd` no longer exists on disk, or the files name no `cwd` at all |

`folder-gone` exists because Resume needs the folder: `--resume` runs in the chat's own `cwd`, so a chat whose folder was deleted cannot be resumed in place. The default list is then the chats that can be continued. The rule:

- Only a folder that is not there is gone: `stat` says `ENOENT`, or a path component is a file (`ENOTDIR`), or the path is a symlink loop (`ELOOP`) or too long to exist (`ENAMETOOLONG`), or the path is not a directory. A folder that exists but cannot be read or searched (permissions) is **not** gone, because the chat resumes once that is fixed.
- It is the chat's `cwd` that counts, not the folder the project name comes from (Copilot's `git_root` when it has one). The check reuses the existence result the origin cache already holds for the folder, so a chat adds no stat of its own; only a Copilot chat whose `cwd` differs from its `git_root` adds one more, cached the same way. The result is cached for 60 seconds with the origin, so a folder that is deleted or restored shows within a minute.

Decisions beyond the issue's two reasons (temp, non-interactive), made while building PR 1 and open to change:

- `empty` hides 254 Copilot folders on this Mac that hold no event and no name.
- **No `remote` reason.** The issue lists cloud sessions (`mc_task_id`) as a non-goal, but 73 of the 74 folders with `mc_task_id` hold a local `events.jsonl`, and 19 of those are ordinary local `github/cli` chats. Hiding them for that key would hide real chats.
- **`folder-gone` is a hidden reason, not a UI filter.** `client_name` does not separate Copilot's one-shot automated runs from interactive chats (no `workspace.yaml` key does), and Resume needs the folder, so chats without one are hidden by default like the other reasons and `?all=1` lists them.
- A Claude `custom-title` outranks the last `ai-title`.

## Bounds and cache

- Per file, keyed by mtime and size: transcripts, `workspace.yaml` files and session files. A Copilot folder's lock list is keyed by the folder's mtime. A transcript that only grew keeps an earlier title and PR when the new tail has none, because a live chat's title scrolls out of the tail window as the chat grows. That carry-over applies only when both reads were windowed and the first cwd and start time are unchanged: a chat that fits in one window is read whole and its fresh parse wins (so a rename or a second PR shows), and a file replaced at the same size is not merged with the old entry. Keys a pass did not see are dropped.
- A warm read does `lstat` calls and a few small rereads of files that changed, and nothing else.
- Caps per read, each of which sets `truncated`: 2,000 Claude project folders, 10,000 Claude transcripts, 20,000 Copilot folders, and 64 MiB of uncached reads (Claude files are read newest first, so the budget goes to recent chats; an over-budget file keeps showing its older read, or is left out and finishes on the next read). The response is capped at 2,000 chats (`MAX_CHATS`).
- Reads are synchronous, like the rest of the viewer.

## API

`GET /api/chats` follows the viewer's local-only Host and Origin rules (`viewer-network.md`) and sends `Cache-Control: no-store`.

```
{ chats: ChatEntry[], counts: { total, hidden, claude, copilot, live }, truncated: boolean, retention: { claudeDays: number } }
```

- Sorted by `lastActiveAt` descending (null last, then by id). Hidden chats are left out unless `?all=1`. Any other `all` value is a 400 `{ ok: false, error: 'expected ?all=1' }`.
- `counts` are over the full index, before the hidden filter and the cap.
- `retention.claudeDays` is `cleanupPeriodDays` from `~/.claude/settings.json` when it is a positive number, else 30. The file is the user's own config and often a symlink into a dotfiles repository, which Claude Code follows, so it is read through a link (still a regular file this user owns, at most 64 KiB). Claude Code deletes chats after that many days; Copilot keeps its chats until deleted.

### One Copilot chat: `GET /api/chats/copilot/:id` (#586 phase 2, PR 4)

A second read-only route answers `{ chat, launch }` for one Copilot chat. Its readers are Electron main: Continue here… (`continueChat`), Resume of a launch that continues a chat, and Resume in Terminal with the driven-sessions switch on (`driven-sessions.md`, "Continue a chat … part 2"). No page reads it. Calling the route changes nothing the list answers (`test/chat-index.test.ts` reads both lists before and after calls to the route and compares the text); the list's own tests cover the entry-building code the two share. It follows the same local-only Host and Origin rules as `/api/chats` (the boundary in `src/viewer-network.ts` wraps every route), is GET only (any other method finds no route) and sends `Cache-Control: no-store`.

- **The id.** It must be a lowercase UUID (`isChatId`), checked in the route and again in `readCopilot` before any path is built from it, because it becomes a path segment under `<home>/.copilot/session-state/`. Anything else is a 400 `{ ok: false, error: 'expected a chat id' }`. An id Copilot has no chat for is a 200 `{ chat: null, launch: ... }`.
- **`chat`** is the same `ChatEntry` the list builds for that chat, hidden chats included (`hidden` says why), or `null`. `ChatIndex.readCopilot(id)` builds it from the chat's own folder only: `lstat` of `session-state/<id>` (it must be a real folder, never a link), `lstat` and one read of its `workspace.yaml` (a regular file this user owns, at most 64 KiB, naming the same id), a listing of the folder for its `inuse.<pid>.lock` files, and one `lstat` of `events.jsonl`. Then the same reads the list makes for an entry: the chat's folder for `folder-gone` and the git files for the project. It reads fresh: no cache is read or written (not the `workspace.yaml` stamp cache, the lock-list cache or the 60-second folder and origin cache), and neither the 2,000-chat cap, the scan caps nor the 64 MiB fresh-read budget applies, so it finds a chat the list left out and sees a change the list has not caught up with. Entry building is shared with the list (`copilotRaw`, `finish`), so the two cannot drift.
- **`chat.live` is the driver's one-folder rule**: any `inuse.<pid>.lock` in that chat's folder whose pid is alive and that was written since boot (`lockHeld`, `src/chat-parse.ts`, one pure helper the index, this route and the driver's lock re-check `chatHolder` in `src/driver-cli.ts` all use). The list also needs the lock to be its pid's newest across all chats, so the route can say live where the list did not, never the reverse. Like the list it reads `<home>/.copilot` and ignores `COPILOT_HOME`.
- **`launch`** is the launch that holds the chat if one does, else the newest (by `created_at`, then id), among those whose `chat_id` or `acp_session` is the id, as `launchView` serves it (`launchForChat`, `src/store.ts`; no prompt, process ids or session id), or `null`. Holding is `CHAT_HELD`'s status part, with or without a `chat_id`: running or parked, or stopped with its session. So an older running launch that holds the chat only through its `acp_session` beats a newer ended one, and two ended launches give the newer. A launch can be returned for a chat the route reports `null`. With the driven-sessions switch off no launch has a `chat_id`, so the answer carries `launch: null` unless the chat's id is an old launch's session.

## Token counts (#693, release 1)

The approved design is `docs/superpowers/specs/2026-12-14-token-usage-design.md`. Release 1 counts Claude Code chats; release 2 adds Copilot CLI and OpenCode ([below](#copilot-cli-and-opencode-693-release-2)); plan figures are a later release.

**Where it runs.** In the viewer process, in its own `worker_threads` thread (`src/chat-usage-thread.ts` starts `src/chat-usage-worker.ts`): one per home folder, started at the first pass, never holding the process open, with a 4 MB young generation and a 128 MB old generation (`USAGE_THREAD_LIMITS`). Those limits cap only the thread's JavaScript heap. The id tables and recent records are typed arrays outside it, capped by `maxIds` (1,500,000 message ids across chats, about 61 bytes an id: 41 in the tables and 20 in the 31-day records below; the cost corpus's 1.45M ids held 178 to 182 MB after the count, so the cap keeps a heavier home under the design's 200 MB, and a timeline asked at that point added 0 MB in the three runs, see Cost); past it the remaining chats are not counted. It is given the home folder and limits and sends back numbers only. The thread also answers a timeline (Home's activity card): the viewer posts a message of kind `timeline` with a `seq`, the thread replies with the same `seq`, and any number may be in flight at once. A timeline asked while a pass runs is answered from what is counted so far, and says "counting". Closing the thread settles a timeline or pass still waiting the same way. A failed thread answers every timeline, pending or later, as not counted: no projects, no tokens, `counting` false, `uncounted` at least 1. A thread that fails or reaches its memory limit ends counting until the viewer starts again: every chat and the panel say "not counted" (`test/chat-usage-thread.test.ts`).

**What is read.** `src/chat-usage.ts` reads every `~/.claude/projects/<slug>/<uuid>.jsonl` and its `<uuid>/subagents/agent-<id>.jsonl` files, through the index's open rule (`O_NOFOLLOW | O_NONBLOCK`, a regular file this user owns). A `subagents` folder is read only beside its chat's transcript, so a folder whose chat is gone is never listed. In each file it finds the lines that hold `"assistant"` and parses them with `claudeUsageRecord` (`src/chat-parse.ts`, pure); a line over 1 KiB is parsed with every string longer than 256 bytes emptied first (its message text and tool input), so counting allocates little. Every other line is passed over unread as text.

**The counting rule.** "In" is input plus cache writes plus cache reads, "out" is output. A message id counts once per chat (parallel tool calls write several records under one id), keeping the record with the largest `output_tokens`. A subagent's records (its own files, or `isSidechain` in the main file) count in the chat's total and apart as "of which subagents". A `/branch` copy counts its copied history in its own total. The panel's day windows (today, and the 7 local dates ending today) count each message id once across all chats.

**Fails closed.** An assistant record without the four numbers as non-negative integers, without a message id, or one that does not parse, makes its chat "not counted" (`{ state: 'uncounted' }`), never a partial total. A line longer than 8 MiB is never parsed; if its last 4 KiB name an assistant record, the chat is not counted. A file that is not a regular file this user owns makes its chat not counted.

**Incremental, sliced, capped.** Each file keeps `{dev, ino, size, mtime, offset}` in memory, and each chat its sums, an 8-byte hash and the output count per message id, and its records from the last 31 days (numbers only) for the day windows and Home's card. A kept record costs 20 bytes (five 4-byte numbers: two hashes, the time in whole seconds, the input and the output count; a count past 4,294,967,295 is kept at that value and counted in `clamped`, the chat's sums staying exact), and a pass ends by cutting the room doubling left, so a chat holds no spare slots (`recentSlack` in the counts). `/api/usage` lays its timeline window on whole seconds (the end rounded up, the start a range before it), so a record is in the bucket its millisecond belongs to. A later pass reads only what was appended since the offset; a line still being written is read again once the file grows. A file that shrank, changed inode or changed in place at the same size, or a subagent file that went, counts its chat again from zero. Listing reads every project folder and keeps the newest transcripts when a cap (10,000 transcripts, 50,000 subagent files) is reached; what a cap leaves out counts in "not counted", and a chat whose subagent files were cut is not counted, never counted low. A chat id in two project folders is counted from the path it was first counted from. A pass reads 1 MiB at a time and yields to the event loop (`setImmediate`) between slices and every 10 ms of listing; it stops after 512 MiB or 5 seconds (only between lines), newest chat first, and the chats it did not reach say "calculating…". Two requests at once share one pass. Nothing is written anywhere, and totals go when Claude Code deletes the chat.

**Routes.** Counting runs only for `GET /api/chats?usage=1` and `GET /api/usage`, never for a plain `GET /api/chats`, which Resume and the launch controller also read (`test/chat-usage-routes.test.ts` checks that no pass runs and the counter reads no byte). `?usage=1` (any other value is a 400) runs one pass and adds `usage` to each Claude Code entry: `{ state: 'counted', in, out, input, cacheWrite, cacheRead, subagentsIn, subagentsOut, readAt }`, `{ state: 'counting' }` or `{ state: 'uncounted' }`. A chat the counter has no transcript for carries no `usage`. `GET /api/usage` runs one pass and answers `{ claude: { today, week, chats, counting, uncounted, readAt }, models }`, where `models` is the model servers' runs and tokens over the 7 days from meshctl's run records (`MeshAgents.usage`, unslop and unslop-code), or `{ on: false }` with the mesh off. Both send `Cache-Control: no-store` and sit behind the local boundary. On the remote entry, `/api/usage` is a device route like `/api/chats` and not a guest route (`test/remote-routes.test.ts`). `GET /api/usage?range=24h|7d|30d` adds `timeline` (`startMs`, `bucketMs`, `projects` with `in` and `out` per bucket and `uncounted`, `total`, `chats`, `counting`, `uncounted`), rolling back from now in 5-minute, 30-minute or 2-hour buckets. `projects` names only a project with a record in the window or a chat that could not be counted, and `uncounted` includes the transcripts a listing cap left out, as the day windows' does. The route waits at most 10 s for the timeline (`usageTimelineWaitMs`), then answers it as not counted. Its project map is one scan of the chat index, reused while no project folder under `~/.claude/projects` gains or loses a transcript (`claudeStamp`) for at most a minute, and not kept after a scan the index cut short. Any other `range` is a 400, answered before anything is counted. A chat's project is the index's `project` (hidden chats included); `unknown` is left out. Release 2 adds Copilot's and OpenCode's parts to both replies (below).

**Home's card.** The card's ranges roll back from now, while Find's panel counts calendar windows. A session renamed with `register({ project })` or `--project` draws a lane whose chats count under the inferred project name, so that lane shows `—` for tokens. This is accepted; linking chats to sessions is a later change.

**The page.** With Settings → General → "Count tokens in chats" on (the default, kept in this page's localStorage), every chats read asks `?usage=1` and reads `/api/usage` beside it. An open Claude Code chat shows a Tokens fact ("1.2M in · 48k out", then input, cache write, cache read, "of which subagents" and "Source  Claude Code transcript, read 2 min ago"), or "calculating…" or "not counted". The panel at the top of the Chats line ("Usage on this Mac") shows Claude Code's today and 7 days, the number of chats, "Plan limits: see /usage in Claude Code", and the model servers' runs and tokens when the mesh ran any. While any count is unfinished the list is read again after 2 seconds, only while Find shows chats. With the setting off nothing counts, no route that counts is read, and the panel says "Token counting is off · Settings". "out" is a transcript's `output_tokens` as it stands, which the check below confirmed to be the final count.

**The check.** `npm run usage:check` (`src/chat-usage-check.ts`) runs the same counter, in its thread, over this Mac's real transcripts once, to the end, and prints counts and its own cost: files, records, ids, repeated ids, records with a higher output count than an earlier one of the same id, messages with an output count of 5 or less, records not read as expected, tokens, bytes read, time, the longest event-loop stall and peak memory. It prints no path, name, id, model or text, and writes nothing. Its last section, "Output figure" (`src/chat-usage-output.ts`), reads the transcripts a second time, line by line, with the counter's listing rules, caps and file guards, because the counter shrinks long strings away and cannot see what a reply wrote. Per message id (kept for one chat at a time, never printed) it holds the first and the largest output count, whether they differed, the characters of visible output (text blocks plus each tool call's input as JSON) and whether a thinking block was present. It prints: messages counted (beside the counter's own number) and those with more than one record; those whose output count changed, with the total out as first seen and as kept; for messages without a thinking block, the characters per out token and the number with an output of 5 or less while writing 200 or more characters (a placeholder count); and the same ratio for messages with a thinking block, whose out tokens include thinking. Run on a real Mac's transcripts it confirmed the output count: about 2 characters of visible output per out token across about 28,000 replies without thinking, 1 reply that looked like a placeholder count, and keeping each message's largest count changes the total by under 1%.

**Cost.** `test/usage-corpus.ts` builds the design's synthetic heavy-user corpus and `test/usage-bench.ts` measures a pass on it; the figures for release 1 are in the build PR (#748: first count peaking at 156 MB and 140 MB above start).

With 31 days of records kept and the timeline added, the same corpus (6.6 GB, 1,882,185 assistant records, load 43 to 72) measured, in two runs: first count 188 MB and 195 MB peak above start, 187 MB and 195 MB held after it; a 30-day timeline in 2-hour buckets over five projects 208 ms and 361 ms, 11 ms and 18 ms longest stall, and 32 MB and 35 MB peak above start. The dedupe set that names each message once splits the keys by hash into passes (`eachFirstSeen`, used by the timeline and the summary) and reuses one set sized from the busiest pass, so it holds about 4 MB where a set for all the keys held 32 MB: those arrays sit outside `USAGE_THREAD_LIMITS`. With it, a later run of the same corpus held 184 MB after the first count, and the 30-day timeline run at that point took 146 ms with a 3 ms longest stall and peaked 7 MB above it, so held plus a timeline reaches 191 MB (`heldPlusPeakMB` in `test/usage-bench.ts`), under the 200 MB ceiling; the page asks while counting every 5 s and then once a minute, and every ask costs that. The kept records are most of the 30 to 55 MB more than #748 (32 bytes for each of about 1.45M kept records is 46 MB); the corpus's chats all fall inside 31 days, so this is the worst case for them.

That figure left the design's ceiling too close (three runs on one rebuilt corpus held 198 to 205 MB, 200 to 210 MB with a timeline). Storing the time in whole seconds and the counts as 32-bit numbers, and cutting each chat's spare slots after a pass, brought three further runs of the same corpus to 178 to 182 MB held after the first count, a 30-day timeline in 2-hour buckets peaking 0 MB above that, so 178 to 182 MB held plus a timeline, and every chat's totals and the summary and timelines on whole-second windows unchanged (the bench's `mismatched` was 0 in each run).

## Copilot CLI and OpenCode (#693, release 2)

Both are counted in the same thread, by the same pass, after Claude Code's part, and never from the main thread.

**Copilot CLI: what is read.** `src/copilot-usage.ts` lists `~/.copilot/session-state/<uuid>/` (the folder the chat index reads) newest first, at most 20,000 chats, and reads each chat's `events.jsonl` through the index's open rule. Only lines that hold `"session.shutdown"` are parsed (`copilotShutdownRecord`, `src/chat-parse.ts`, pure); a line longer than 8 MiB is never parsed, and if it names a shutdown its chat is not counted. A record with `agentId`, `checkpoint: true` or `ephemeral: true` is not the chat's own shutdown and is skipped.

**Copilot CLI: the counting rule.** Copilot keeps no per-turn usage in its log (its `assistant.usage` events are ephemeral). It writes one `session.shutdown` each time a run of the chat ends (a resume leg), and its `modelMetrics` total is the chat's running total, so:

- A chat's total is the last leg's top-level `modelMetrics`, summed over models. `agentMetrics` and `accountingSnapshot` repeat parts of it and are never added on top; "of which subagents" is `agentMetrics` minus the main agent.
- "In" is input plus cache reads plus cache writes, as for Claude Code. Copilot's `usage.inputTokens` already includes the cache (when it is smaller than the cache reads and writes, it is not, and they are added); the older `tokenDetails` shape is summed. When both are present, `usage` wins. "Out" is `outputTokens`; `reasoningTokens` is not added, because Copilot does not say whether `outputTokens` already holds it.
- Each leg is cumulative, so its part is the leg minus the one before it, placed at that shutdown's time (`copilotLegDeltas`). A leg smaller than the one before starts again (a new count) and is taken whole.
- A chat with no shutdown yet, and a chat running now (a live lock file), says "counted when the chat ends" (`{ state: 'pending' }`), never a partial total. A shutdown that does not read as numbers makes its chat "not counted".

**Copilot CLI: what a refresh reads.** Each log keeps `{dev, ino, size, mtime, offset}`. The first pass reads every log once, newest first, on its own budget of 256 MiB and 2.5 seconds per pass (`copilotPassBytes`, `copilotPassMs`), in 1 MiB slices with a yield between them; the chats it did not reach say "calculating…". A later pass costs one `lstat` per log plus the bytes appended since. A log that shrank, changed inode or changed in place at the same size is read again from zero.

**Copilot CLI on Home's card.** Its tokens are known only when a leg ends, so they sit at that moment: a lane and the totals count them, and a block never does. A Copilot block's tip says "Copilot tokens are counted per chat"; a Copilot lane with nothing counted yet says "Copilot: counted when its chats end". A Copilot chat's project is the index's, from a map cached up to a minute beside Claude Code's.

**OpenCode: what is read.** `src/opencode-usage.ts` reads opencode's SQLite database (the path `src/opencode-sessions.ts` resolves, `$OPENCODE_DB` or `$XDG_DATA_HOME/opencode/opencode.db`) under that file's rules: read-only, named columns checked first with `pragma_table_info`, and fail open (no file, a locked or odd database, a missing column: no counts, never an error). One query takes the numbers out of each `session_message` row of type `assistant` or `compaction` from the last 31 days with `json_extract`, inside SQLite, so no message text or part leaves the database, and joins each message's own session row for its folder (`session_v2.directory`), so every session counted has its folder; a message whose session has no folder is "not counted" in the usage panel and on Home alike. While opencode runs (its `-wal` and `-shm` files exist) the file is opened read-only with a 100 ms busy timeout; when it does not, as immutable, so no `-wal` or `-shm` file is created beside it; with only one of the two, nothing is read. A read is kept, keyed by the database's and its log's size and mtime, for at most an hour, so a refresh with nothing changed runs no query.

**OpenCode: the counting rule.** "In" is `tokens.input` plus `tokens.cache.read` plus `tokens.cache.write`; "out" is `tokens.output` plus `tokens.reasoning`, because opencode keeps reasoning apart and bills it as output. Compaction messages are model requests and count. A fork (a `session_v2` row with `fork_session_id`) starts with copies of its parent's messages, which keep their own time and tokens, so a fork's message counts only from the fork's own `time_created` on: opencode's own stats condition (`packages/core/src/session/stats.ts`). A database without those columns is read as before. A session with a message whose tokens are not numbers is "not counted". Each message sits at its own time, so an OpenCode block shows its own tokens, like Claude Code's. A session's folder is named as the chat index names a chat's folder (`projectOfFolder`).

**Routes.** `?usage=1` adds `usage` to each Copilot chat too: counted, counting, not counted or pending. `GET /api/usage` adds `copilot` and `opencode` day windows in Claude Code's shape, and with `?range=` the timeline adds `copilot` and `opencode` parts in the shape of Claude Code's (`projects`, `total`, `chats`, `counting`, `uncounted`). A failed thread's timeline has no parts, and the page then words those tools as it words Claude Code's. A reply with no part for a tool (an older viewer) shows that tool's time only.

**The page.** An ended Copilot chat in Find shows its Tokens fact with "Source  Copilot CLI session log, read …". The usage panel adds a "Copilot CLI" row ("… chats that ended") and an "OpenCode" row under Claude Code's plan line, each only when the tool had anything in the 7 days. Home's card counts each tool's tokens on its own line ("Copilot 40m · 362k tokens"), adds them in the total and on each lane, and reads again every 5 seconds while any tool's count is unfinished. The "Count tokens in chats" switch turns all of it off, as before.

**The check.** `npm run usage:check` adds "Copilot CLI session logs (counts only)" and "OpenCode database (counts only)": logs, chats, legs, pending, counting and not counted, bytes read and time for Copilot; the database's state, sessions, messages, not counted and tokens for OpenCode. It prints no path, name, id or text.

## Measured on the author's Mac (counts and times only)

31 Claude transcripts and 1,512 Copilot folders; the default list shows 71 of the 1,543 chats (11 Claude, 60 Copilot). Hidden, some overlapping: 26 `temp`, 26 `non-interactive`, 254 `empty` and 1,211 `folder-gone` (8 Claude, 1,203 Copilot). A cold read took about 0.4 seconds and a warm read 20 to 25 milliseconds, taken with the machine under ordinary load (an earlier read, before `folder-gone`, opened 1,574 files and read about 5 MB in 0.65 to 0.9 seconds under heavy load). Nothing was truncated.

## Chats in Find (PR 2; UX pass slice 4, step B)

The chats were a tab of their own (PR 2) until UX pass slice 4, step B folded them into Find as its fifth chip, **Chats** (`G C` is "Find: Chats", `#chats` opens Find with that chip). `public/chats.js` is the pure model (reading the body, sort, search, the tool filter, the home folder, labels, the fetch rule and the resume command); `public/find.js` turns chats into Find rows (`chatFindRow`, `buildFindRows`'s `chats` and `chatTool`); `public/chats-view.js` holds the chats' state and paints a chat row's slot and open body, the Chats line and the failure line; `app.js` wires them into `renderFind`.

**Reads.** `/api/chats` is read when Find is entered from another tab or from Settings (whatever chip is selected) and no list is loaded or the last one is over 60 seconds old, and on Refresh, Retry and either change of Show all. Re-selecting Find reads nothing. `load()` and the 3 s poll never read it. Each read takes a sequence number and only the newest is applied, so turning Show all on or off mid-read never shows the other set. A failed read keeps the last list ("Couldn't refresh chats (500). Showing the last list.") with Retry; with no list it says "Couldn't load chats (500)." Refresh is `aria-disabled` while a read runs, so a focused button keeps focus.

**Painting.** The view paints nothing on its own: every change asks app.js for a frame (`chatsChanged`). One nobody pressed for (the read on entering Find, main's answer to "can this window resume", a confirmation timer) goes through the poll's gate (`renderIfIdle`, so a draft in use defers it and a resting pointer keeps the painted order); the answer to the person's own press goes through `forceRender`. Either waits while a press is down (at most the app's 1 s press grace), so a row is never moved or removed between pointerdown and click. `renderIfIdle` and `reloadAndPaint`/`forceRender` stay the only entries into `render()`. The view's version joins `frameInputs()` through `chatsView.state()`. Rows are reconciled by key (`chat:<tool>:<id>` in `data-find-key`), as every Find row is.

**A row.** At rest: an icon that tells Claude Code from Copilot (its label says which), the title (Copilot's automatic name, `titleAuto`, and a missing title, "Untitled", are muted with `.chats-quiet`; the automatic one says so in its `title`), a Live mark when the index says live or a launch of this app runs it, ONE action slot, the project and the age of `lastActiveAt`. The slot is a sibling of the row's main button, laid over a space of the slot's fixed width (`--find-slot`) that the button reserves, so a label change never moves the row. It is chosen synchronously: Show session for a chat a launch here holds; else Resume wherever `window.agentInboxChats` exists (off with "Checking…" until main answers, off with main's reason when this window cannot resume); else Copy resume. Open (a press of the main button, or Enter in the field), the row shows tool, branch and PR link, folder (the home folder as `~`, the full path in `title`), the exact local time, Live and "· here", Show all's reasons, and then Copy resume (unless the slot holds it), Jump to session or Continue here…, and the row's note. A note that arrives for an action pressed on a collapsed row opens it. Sorted by `lastActiveAt`, newest first (no time last, then id); Find pages them 20 at a time.

**Search and filters.** Find's field matches title, project, branch, the raw folder and its `~` form (case-insensitive substring, trimmed), never the id, the tool or a message: the index never reads message text. Under the Chats chip the tool toggle (All, Claude Code, Copilot) on the Chats line combines with it. Under All, chats join only with a query, as a section after the notes and before the finished things, from the default list (no hidden chat) whatever the toggle says, since neither the toggle nor Show all is drawn there; a failed read there is one line at the list's foot, with Retry. The rail's project and agent lens does not apply to chats, because chat project names come from the index. The Chats page's project select and its count line ("Showing 2 of 5 chats") were dropped on purpose in step B: the field matches project names.

**Show all.** The switch label says how many chats the default list leaves out ("Show all (3 hidden)", from `counts.hidden`). On, it reads `?all=1`, and each hidden chat carries a neutral chip per reason: Temp folder, Non-interactive, Empty, Folder gone. With no chat in the default list the empty state says how many are hidden.

**Copy resume.** `resumeCommand` builds `cd '<folder>' && claude --resume <id>` or `cd '<folder>' && copilot --resume=<id>`. The id must be a lowercase UUID; the folder must be an absolute path with no C0, DEL, C1, U+2028 or U+2029 character, and it is single-quoted for a POSIX shell with each `'` written as `'\''`. Anything else gives no command. A test runs each hostile folder through `/bin/sh`. The control (`aria-disabled`, so its reason stays reachable by focus and tooltip) is unavailable with a reason in its `title`: a chat with no folder ("The chat's files name no folder to resume in."; the index also marks it `folder-gone`, so this is checked first), a folder that is gone, or an id or folder that cannot be quoted safely. A live chat still copies; its `title` is the command, then a second line warning that resuming opens a second copy. Copying goes through structured-copy's `writeClipboard`, and the label reads "Copied" or "Copy failed" for 1.5 s; a paint never writes the label, so a poll cannot cut that short.

**Notes.** On the Chats line: "Claude Code deletes chats that have been untouched for N days. Agent Inbox does not copy them." (`retention.claudeDays`), and, when `truncated` is true, that the list is incomplete.

**Untrusted text.** Title, project, branch and folder reach the DOM only through `textContent` and attributes, never `innerHTML`, `esc()`-built HTML or the structured-text renderer. The one markup write is the PR link, from `textLinkHtml()` and only when `githubRef(url)` is a github.com pull request.

**Deep link.** `#chats` opens Find with the Chats chip, the query cleared, on boot and on `hashchange`. The viewer never writes it, so a reload on `#chats` reopens it as `#item/<id>` reopens its item.

**Show session** is offered only for a chat driven here (phase 2, "Continue here…" below): a launch's `chat_id` links its chat. A chat live in a terminal gets Jump to session, not Show session ([Jump to session](#jump-to-session)).

## Resume in Terminal (PR 3)

In the desktop app's own viewer window on macOS, each row gets **Resume** before Copy resume. It opens the terminal chosen in Settings → Opening files in the chat's folder and runs the tool's own resume command there. The browser viewer, a reused or failed-over viewer and other platforms keep only Copy resume. `electron/chat-resume.cjs` is main's side; who may call it and what it can make happen is in `electron-app.md` ("Resume a chat in Terminal").

**The request.** The page sends main `{ tool, id }` through `window.agentInboxChats.resume` and nothing else. The preload rebuilds that object from the two keys, and main reads only those two keys of a plain object. `tool` must be `claude` or `copilot` and `id` a lowercase UUID. Main finds the chat by both in `GET /api/chats`, the page's default list, and only when it is not there in `GET /api/chats?all=1`. It reads both through the viewer as the launchers reach the hub (`launchViewer`), so there is no second parser. Each list is cut at the 2,000-chat response cap after its own hidden filter, so many newer hidden chats can push a chat the default list shows out of `?all=1`; reading the default list first means a chat either view shows is found. The folder is always the index's `cwd`. A chat past the cap in both lists is not found, so it is refused as no longer listed.

**Refusals**, checked in this order. Nothing is written or opened for any of them except `open`:

| Reason | When | Text the row shows |
|---|---|---|
| `unavailable` | not macOS, or not the owned viewer window | Resume in Terminal works only in Agent Inbox’s own window on macOS. |
| `invalid` | a bad request; or a folder the script cannot quote (a control or line-break character) | This chat can’t be resumed. |
| `quitting` | a quit has begun | Agent Inbox is quitting, so nothing was opened. |
| `busy` | another resume is in flight (one at a time) | Another chat is opening. Try again in a moment. |
| `busy` | switch on, Copilot only, before any read: Continue here… is starting this chat now | This chat is already starting. |
| `index` | the index could not be read (with the switch on, for Copilot, also the one-chat route) | Agent Inbox could not read the chat list. |
| `missing` | the index does not list that tool and id | This chat is no longer listed. |
| `driven` | switch on, Copilot only: the one-chat route's launch holds the chat (running, parked, or stopped with its session) | This chat has a session here: use Show session, then Take over. |
| `live` | the index says the chat is live (with the switch on, for Copilot, also the one-chat route) | This chat is live in another process. |
| `opened` | main opened this chat less than two minutes ago | This chat was opened in iTerm2 moments ago. If it did not open, try again in two minutes. |
| `folder` | no folder, a relative one, or one that is not a directory now | Its folder no longer exists. |
| `write` | the script could not be written | Agent Inbox could not write the Terminal script. |
| `open` | the terminal did not open | Could not open iTerm2. (or Terminal, or "iTerm2 or Terminal" after the fallback failed too) |

`live` comes before `folder`, because when someone is in the chat that is the message that matters. `opened` closes a gap: a chat reads as live only once its tool has started (Claude writes its session file, Copilot takes its lock), and iTerm2 starts nothing until the person answers "OK to run?". Without it, a second press in that window would open a second copy, which #586 rules out.

**The script.** One pure function (`chatResumeScript`) builds its whole text:

```
#!/bin/sh
# Agent Inbox: Resume a chat in Terminal (#586, claude 1a2b3c4d)
cd -- '<folder>' || exit 1
exec claude --resume <id>
```

Copilot's line is `exec copilot --resume=<id>`. The folder is single-quoted with each `'` written as `'\''`, and refused with a C0, DEL, C1, U+2028 or U+2029 character, exactly as Copy resume quotes it. A test pins that the run command equals the copied one. The id goes in only after the UUID check. `exec` leaves no extra shell behind (Take over keeps a login shell open; this does not need one). The script `cd`s to the recorded path as given, not its real path, because Claude Code finds a chat by the folder it recorded.

**The file.** `<hub dir>/chat-resume/<tool>-<id>-<16 hex>.command`, a fresh name for every open, so a script a terminal is still about to run (iTerm2 types its path only after its dialog) is never replaced. The folder is created 0700, must be a real directory (not a link) owned by this user, and is tightened to 0700 if it is wider. The file is created with `O_CREAT | O_EXCL | O_NOFOLLOW` at mode 0700, so an existing name or a link is never written through. Before each write, the folder is swept of our own scripts older than 24 hours (by name pattern and `lstat`; links, folders and other names are left alone). The files hold only a folder and an id. Take over's writer (`take-over.command`, temp file and rename) is unchanged.

**Opening.** The terminal is read once per resume, as the launchers read it (`terminalId`, so a missing or unknown value means Terminal), and the script is opened with `openInTerminal({ kind: 'script' })` through the same runner as Take over (`runTerminalCommand`: `/usr/bin/open -b <bundle id> -- <path>`, 10 s timeout). The fallback to Terminal and the no-retry-after-timeout rule are that module's.

**The page.** `resumeTerminalControl` and `resumeOutcome` (`public/chats.js`) are the model; `chats-view.js` draws it.

- **Availability.** It is asked of the bridge on every entry into the tab (`resumeAvailable()`), so a reload's re-proof and a Settings → Opening files change both show. With no bridge, or `available: false`, no Resume and no note are drawn.
- **Label and name.** The label is "Resume" and the `title` is "Resume in Terminal" or "Resume in iTerm2". For iTerm2 the `aria-label` names it too, the terminal setting's rule for the other Terminal buttons.
- **Off states.** The control is `aria-disabled` with the reason in its `title` for a live chat ("This chat is live in another process, so it is not resumed a second time."), and wherever Copy resume is off (no folder, folder gone, an id or folder that cannot be quoted). Main's refusal is the second line of defence, not the first.
- **While main works.** The label is "Opening…" and the control is `aria-disabled`. A press, a repaint or a poll does not start a second resume.
- **Success.** "Opened in iTerm2" (the app main actually used) takes the label for 1.5 s, as "Copied" does. The `aria-label` is dropped meanwhile, so the confirmation is announced.
- **Notes.** The fallback notice and each refusal's text go in the row's `.chats-resume-note` (`role="status"`), under both buttons. The note stays until the next press on that row.
- **Re-reading the list.** After a `live`, `folder`, `missing` or `opened` refusal the list is read again, so the row's off state catches up.

**No driven-sessions switch.** Resume is the person opening their own terminal with the tool's own interactive command, like typing the copied command. Agent Inbox does not drive, approve for or message that session, so it needs neither the switch nor the `launch` grant (#412), and it shows no confirmation dialog.

**A chat driven here (#586 phase 2).** With the switch on, main also reads a Copilot chat through `GET /api/chats/copilot/:id` after the list finds it, and refuses it (`driven`) when the answer's launch holds it, so a terminal never opens a second Copilot on a chat a driven session holds, whether or not the ACP host has taken its lock. An unreadable answer is `index`, and a chat the route reads live is `live`. Before any read, a chat Continue here… is starting now (main's launch controller, `isContinuing`) is `busy` ("This chat is already starting."), since until the driver writes its row the route shows no launch and the chat is not live. Claude chats read nothing new. With the switch off nothing new is read and every answer is phase 1's (`test/chat-resume.test.ts` replays phase 1's cases with the switch off against a route that would refuse each). The page shows a `driven` refusal in the row's note like any other.

## Continue here… (#586 phase 2, PR 6)

In the window main grants launches, with the driven-sessions switch on (`agentInboxLaunch.available()`, asked again on every entry into the tab, as Resume's availability is, and `launchUi.granted()` at each paint), each **Copilot** row gets **Continue here…** after Resume and Copy resume. It opens a dialog, and main carries the chat on as a session this app drives, in the chat's own folder (`driven-sessions.md`, "Continue a chat … part 3"). Claude Code rows get no such control. In a browser, with the switch off or in a window without the grant, the tab draws and reads exactly what phase 1 did, apart from Jump to session on a live chat that has a session ([Jump to session](#jump-to-session)): no Continue here…, Show session or "· here", and no `/api/launch*` read (`test/dom/chats-continue.test.ts` compares the tab's markup and every read with a capture of the phase 1 build in `test/fixtures/chats-phase1/`).

**The control.** A button (`.chats-continue`, `aria-haspopup="dialog"`, title "Continue this chat in Agent Inbox, as a session it drives"). Off (`aria-disabled`, the reason in its `title`, nothing opens), checked in this order by `continueControl` in `public/chats.js`: a live chat ("This chat is live in another process, so it is not continued a second time."), no folder or `folder-gone` ("Its folder no longer exists."), `empty` ("Nothing was ever said in this chat."), `non-interactive` ("This was not an interactive chat."), and an id that is not a lowercase UUID ("This chat can’t be continued here."). `temp` is no reason. Main checks every rule again, and more.

**The dialog** is `launch-ui.js`'s `openContinueChat`, beside New session: a modal `<dialog class="launch-dialog launch-continue">` titled "Continue in Agent Inbox", with the chat's title (or Untitled) and folder as text, the mode (`input[name="mode"]`: Ask for everything, the default, or Read-only, with their copy from `public/launches.js`), and the required **Message** (`textarea[name="prompt"]`, "Don’t paste secrets here: the message is stored with the session."). **Continue** stays off until the message holds more than blanks. It sends `agentInboxLaunch.continueChat` exactly `{ tool, id, mode, prompt, startId }`; the folder, title and project main shows come from its own read. While main works, the dialog says each start phase main reports for that `startId`, as New session's does (the two share `runStart`, so only one start runs at a time and Cancel is Stop starting meanwhile). A refusal shows main's text in the dialog and in the row's note; a cancelled confirmation returns to the dialog with the message kept and says nothing; after either, focus is on the message; a start closes the dialog, reads the page again and opens the session's panel (`launch:<id>`). The typed message is a draft while the dialog is open (it pauses the editable rebuild, as New session's task does) and is kept for the next dialog after Cancel. Escape and Cancel close it and put focus back on the row's control.

**The row's note.** Main's answer to Continue here… lands in the row's `.chats-resume-note` (`role="status"`), which a row now has whenever Resume or Continue here… is drawn; the next press clears it. After a `live`, `driven`, `folder` or `missing` refusal the list is read again (`continueOutcome`), as Resume does.

**A chat driven here.** From the launches the page already reads with the switch on (`lastData.launches`), `chatLaunch` takes the launch whose `chat_id` is the chat, the one that holds it first, then the newest. It holds the chat when it is running or parked, or ended by a Stop (or a budget) with `resumable` true: main's `holdsChat` rule (`electron/chat-resume.cjs`), which a model test checks the page agrees with. Then the row shows **Show session** (`.chats-show`) in place of Continue here…, which switches to the Dashboard and opens the panel `launch:<id>`; Copy resume and Resume are `aria-disabled` with "This chat has a session here: use Show session, then Take over.", and neither copies or opens anything. While that launch runs, the Live cell reads "Live" with "· here" (`.chats-here`), from `chat_id` alone, not from the lock. An ended launch that cannot resume (handed off, an error, a stop before its first message) gives the row back its Continue here…. The view keeps the last launch list it read while the window holds the grant, so a failed `/api/launches` read on a later tick changes nothing on screen (Show session stays, Copy resume and Resume stay off). Until the first list lands, a granted window draws neither Continue here… nor Show session, and Copilot rows draw Copy resume and Resume off with "Checking for a session here…" in their `title` (Claude rows are untouched), so nothing is copied or opened for a chat a session here may hold. If no list has been read once the tab's own read finished and a launches read failed (`lastData.launchesFailed`, a frame input that is always false with the switch off), one note above the table (`.chats-sessions`, in the tab's note style) says "Agent Inbox could not read its sessions, so Continue here… is not offered." until a read succeeds. Without the grant none of this is drawn: the lazily made note and the off state never appear, so the DOM is phase 1's.

**The session panel** of a launch with a `chat_id` adds "Continued from a Copilot chat (<first 8 of the id>)" (`.sp-chat`), a link to `#chats` that opens Find with the Chats chip. The link is made only then; for any other panel, and in every mode without the grant, `.sp-chat` stays empty and hidden.

**Layout.** In the wide table the Actions cell does not wrap, so Resume, Copy resume and Continue here… (or Show session, or Jump to session) stay on one line and a row one line tall. Below 620px of list width, a row that has Continue here…, Show session or Jump to session lays its controls out as a wrapping flex line spaced with `--sp-2` (`:has()`, so a phase 1 row keeps its layout). Sizes and gaps come from the tokens, and each new control has the focus ring.

## Jump to session

A chat that is live in a terminal has a session card on the Dashboard when its tool reports to Agent Inbox. **Jump to session** on the chat's row opens that card's panel.

**The link.** An MCP server records the process that started it as its presence row's `host_pid` (`activity-and-live.md`). That process is the one whose session file (Claude Code) or lock (Copilot) makes the chat live. `read()` returns those processes beside the entries as `livePids`, keyed `<tool>:<id>`. A chat open in two processes has both, and a Copilot pid counts only for its newest lock, as it does for `live`. For each live chat the route shows, `chatSession` (`src/viewer.ts`) takes the host's open presence rows (`listHostSessions`: not ended, and refreshed within 15 minutes) and answers the newest one whose server process still runs. A row that a reused pid left behind has no running server, so it names no session; a row is not told apart from its host's successor only if that server's pid was reused as well while the row was still listed. A row that reports as the other tool (`agent` `copilot` for a Claude Code chat, `claude-code` for a Copilot chat) never answers either, because a lock or session file that a crashed tool left can name a pid the other tool now runs under. A row that reports as neither still answers. With two processes on one chat, the first that has a session answers.

A chat with a session carries `session`, the presence row's id. Every other entry has no such key, so it is exactly the entry described under Entry. No entry and no response carries a process id.

**The control.** `jumpControl` (`public/chats.js`) gives a live chat that has a `session` a button after Copy resume: `.chats-jump`, labelled "Jump to session", with the title "Open this chat's session on the Dashboard". It is drawn in every window, the browser's included, and does not depend on the driven-sessions switch, because it starts nothing.

- A chat that is not live gets none, and neither does a live chat with no session.
- A chat that a session here holds keeps Show session. Until this window has read the launches and knows whether one does, a Copilot row draws neither control.
- On a live Copilot row it takes the place of Continue here…, which could only be off there. A live Copilot chat with no session keeps the off Continue here… and its reason.

**The jump.** `app.js` passes the view `jump`, which calls `jumpToSession(session)`, the function behind the palette's "Jump to session…" (#307). It scopes the Dashboard to the session's project, clears the agent filter and opens the session's panel. It answers whether the session was in the page's last `/api/activity` read. When it was not, the page reads once (`reloadAndPaint`) and tries again, so a session that started since the last poll is found.

If the session is still not listed, the view stays on Chats and puts "This chat's session is no longer listed." in the row's note (`.chats-resume-note`, `role="status"`). A row with Jump to session has that note from the start, empty, so a screen reader hears the text when it arrives. The view then reads the list again, and that read drops the control along with the session. If the control had focus, focus moves to the row's Copy resume. The note stays until the list is next read for another reason (Refresh, Show all, or the tab entered again), so it never sits beside a session that came back.

**Untrusted text.** The session id is a lookup key only. It is never drawn, and it is not an attribute of the row.

**What was run for real.** On macOS, in a dev copy of the desktop app on a copy of a live hub, six Claude Code chats were live in terminals. Each had Jump to session on one line with Resume and Copy resume, and each press opened the panel of the session whose host process held that chat (checked against the session files and the presence rows), with the Dashboard scoped to its project. A session idle for hours opened its panel while its card stayed in the Dormant fold. For Copilot, a recorded terminal run of Copilot CLI 1.0.112-0 shows the lock's pid and the presence row's `host_pid` are the same process. No live Copilot chat was jumped from in the app.

**Tests.**

- `test/chat-index.test.ts`: the processes beside the entries, the route's session for either tool, none for an ended row, a stale row, a row whose server is gone or a row that reports as the other tool, an older row chosen over a newer one whose server has exited, and a chat's second process when its first has no session.
- `test/chats-model.test.ts`: `jumpControl`, and `session` read only as a string on a live chat.
- `test/dom/chats-jump.test.ts`: the control, the panel it opens, a session newer than the last poll, a session that has gone (the note, where focus goes, and the note's end at the next read), its place beside Continue here… and Show session, and no control on a Copilot row before the launches are read.

## Not in this PR

The Dashboard's link to the Chats tab.
