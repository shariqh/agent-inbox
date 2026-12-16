# Claude Code: wake details

The always-on wake section says: no watcher of your own; a hook nudge means call `pending()`
now; without hooks, the every-turn `pending()` is how you hear. The details:

- The optional Agent Inbox hooks are Claude Code's wake path. Their `Stop` hook checks
  `pending()` before the turn ends, and `asyncRewake` resumes an idle session when an Inbox
  answer arrives.
- On a nudge about an answer: call `pending()`, act on the reply (and any `reply_context`,
  annotation or `handled_at`), then `resolve` the item or change the row's status with an
  `outcome`. Delivery alone is not acknowledgement.
- Messages: `Stop` bounces you back once per message the human sends this session, and
  `asyncRewake` resumes an idle session within the watch window (up to a day). Call `pending()`,
  act on each message, then `ack_message` it with an outcome.
- A `<channel source="agent-inbox" message_id="…">` event means the same: the human sent this
  session a message. It carries no text: call `pending()`, act, then `ack_message`. Channels are
  opt-in; the person turns them on by launching Claude Code with
  `--dangerously-load-development-channels server:agent-inbox` (the MCP registration must be
  named `agent-inbox`), which shows a warning dialog on every launch and needs a claude.ai or
  Console login. See
  https://github.com/shariqh/agent-inbox/blob/main/docs/hooks.md
- Board `issue` links and rows' `waits_on` are ordinary row fields: they need no hook and never
  wake a session.
- If the session has no `pending` tool, read replies from the viewer API
  (`curl -s 127.0.0.1:4319/api/items` and `/api/boards`) and tell the human the Inbox connection
  needs to be restored.
