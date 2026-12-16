## Copilot CLI wake behavior

In Copilot CLI and Copilot app sessions only (Claude Code and OpenCode follow their own wake section):

- A question `flag`, and a new blocked row from `board_row` or `board_advance`, return a
  `watch`; `board_upsert` returns `watches`. Immediately launch each returned `shell_command`
  as a detached async background task with its `mode`, `detach`, `shell_id` and
  `timeout_seconds`, then end the turn normally: its completion notification wakes you. Launch
  only returned contracts (notes and milestones get none); never wait on one synchronously,
  start a second copy, or invent a poller, and never ask the human to message you after they
  answer.
- On completion follow `on_completion`: call `pending()`, act, then resolve the question or
  change the row with an `outcome`. Delivery alone is not acknowledgement.
- Exit 124 is a timeout, not an answer: re-arm it (a question: the same command under a new
  `shell_id` ending `-2`, `-3`, …; a row: `board_get({ title, watch: true })`; a
  `message_watch`: call `pending()` and launch the one it returns). Exit 3 on a question or row
  means the human asked you to stop waiting: do not re-arm it. After a session restart, re-arm
  rows still waiting with `board_get({ title, watch: true })`.
- `pending()` with no message waiting, and `status({ done: true })`, may return a
  `message_watch`: launch it the same way before you end the turn. Subagents never launch
  watchers.
- If the `agent-inbox` skill is not in your context, read
  `~/.copilot/skills/agent-inbox/SKILL.md` (under `$COPILOT_HOME` when that is set) before your
  first flag or board write. It also has the other exit codes and the re-arm delays.
