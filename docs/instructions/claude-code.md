## Claude Code wake behavior

In Claude Code sessions only (Copilot CLI and OpenCode follow their own wake section):

- Claude Code gets no `watch` launch contract, so never start a detached watcher or a shell
  poller yourself.
- With the Agent Inbox hooks installed, a hook or system nudge tells you when an answer or a
  message has arrived, and wakes an idle session: call `pending()` immediately and act on it.
  Without the hooks nothing wakes an idle Claude Code session, so the every-turn `pending()`
  call is the only way you hear from the human.
- Load the `agent-inbox` skill with the Skill tool. It is listed by name even when the skill
  listing leaves its description out.
