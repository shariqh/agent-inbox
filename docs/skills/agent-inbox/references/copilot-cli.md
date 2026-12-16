# Copilot CLI: watcher details

The always-on wake section covers launching, `on_completion`, exit 124 and exit 3. The rest:

- `on_completion` names the original response project: `pending({ project: "..." })` retrieves
  that answer even if this session's scope changed. Before updating a board in another
  project, call `register` to select that project.
- Re-arm delays: each re-arm of the same unanswered ask waits longer, 30 minutes, then 1, 2 and
  4 hours. Copilot refuses a used `shell_id`, so a question's relaunch takes a new one (`-2`,
  `-3`, …).
- `board_get({ title, watch: true })` returns fresh watches for rows still waiting, after a
  timeout or when you take over a board after a session restart. Each watch is tied to one row
  action and stops when that action is replaced or closed.
- Exit 3 on a question or row: the human chose "I'll take a while". Do not re-arm, and
  `board_get` returns no watch for that row; the answer still arrives through `pending()` or
  chat. When they give a time instead, the running watcher waits quietly until then; a snooze
  does the same, though one longer than a day still times out once a day.
- `message_watch` exits: 0, call `pending()`, act on and `ack_message` each message, then
  launch the next one returned; 124, call `pending()` and launch the one it returns; 3, another
  copy runs, so do not launch; 4, its server ended, so call `pending()` once and launch any it
  returns. It is omitted while one runs.
- Setting a plan's or row's `issue` link, or a row's `waits_on`, starts no watch and needs no
  re-arm. Only a new blocked action returns a `watch`.
- The goal: unless the human asked you to stop waiting, they never need to send another chat
  message after answering in the Inbox.
