## OpenCode wake behavior

In OpenCode sessions only (Claude Code and Copilot CLI follow their own wake section):

- A question `flag`, and a new blocked row from `board_row` or `board_advance`, return a
  `watch`; `board_upsert` returns `watches`; `pending()` with no message waiting and
  `status({ done: true })` may return a `message_watch`. Run each `shell_command` with the
  shell tool and `background: true`, unchanged and with no timeout, then end the turn normally.
  Never start a second copy of a watcher that is already running.
- When it finishes, OpenCode resumes this session with its result. Follow `on_completion`: call
  `pending()`, act, then resolve the question, change the row status, or `ack_message`.
- Exit 124 is a timeout, not an answer: run a question's command again, call
  `board_get({ title, watch: true })` for a row, or launch the `message_watch` the next
  `pending()` returns. Exit 3: do not run it again. Exit 4: call `pending()` once and launch any
  `message_watch` it returns. After a session restart, re-arm rows still waiting with
  `board_get({ title, watch: true })`. Subagents never launch watchers.
- Load the `agent-inbox` skill with the `skill` tool.
