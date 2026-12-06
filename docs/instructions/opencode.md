## OpenCode wake behavior

- In OpenCode, `flag(kind:"question")` returns `watch`, a new blocked row action from `board_row`
  or `board_advance` returns `watch`, and `board_upsert` returns `watches`. `pending()` with no
  message waiting and `status({ done: true })` may return `message_watch`. Run each
  `shell_command` with the shell tool and `background: true`, unchanged and with no timeout, then
  end the turn normally. Do not start a second copy of a watcher that is already running.
- When it finishes, OpenCode resumes this session with its result. Follow `on_completion`: call
  `pending()`, act, then resolve the question, change the row status, or `ack_message`.
- Exit 124 is a timeout, not an answer: run a question's command again, call
  `board_get({title, watch:true})` for a row, or launch the `message_watch` the next `pending()`
  returns. Exit 3: do not run it again (the human asked you to stop waiting, or another copy
  runs). Exit 4: call `pending()` once and launch any `message_watch` it returns.
- Subagents never launch watchers or call Agent Inbox tools; they return asks and messages to
  their parent.
