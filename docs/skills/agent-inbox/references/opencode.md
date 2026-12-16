# OpenCode: watcher details

The always-on wake section covers launching, resuming and exit codes 124, 3 and 4. The rest:

- Exit 3 means the human asked you to stop waiting (a question or row) or another copy already
  runs (a `message_watch`). Either way, do not run it again; an answer still arrives through
  `pending()`.
- `board_get({ title, watch: true })` returns fresh watches for rows still waiting, after a
  timeout or after a session restart. Each re-arm of the same unanswered ask waits longer.
- Setting a plan's or row's `issue` link, or a row's `waits_on`, starts no watch. Only a new
  blocked action returns a `watch`.
- Subagents never launch watchers or call Agent Inbox tools; they return asks and messages to
  their parent.
