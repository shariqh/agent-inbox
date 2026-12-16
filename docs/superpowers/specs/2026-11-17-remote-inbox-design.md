# Design: one Inbox from every device, over Tailscale (#617)

Status: proposed on 2026-11-17, not built. Part of #8. The owner chose the direction: one app and
one server. The hub stays the single source of truth, and the same desktop app on another Mac
connects to it. There is no database sync, and no agent reports to a hub on another machine. Where
the code made one of his calls wrong or harder than it looked, the text says "(my call)" and gives
the reason. §9 lists what the build must still settle.

## §0 Summary

The owner runs every agent session on one always-on Mac, the **hub**, in tmux sessions. Some are
also registered with Claude Code's Remote Control. He works from a laptop and a phone. The hub's
viewer listens only on loopback, so from the laptop he cannot see or answer anything, and
notifications show only on the hub's screen. This design adds four parts:

1. Each session records **where it runs**: machine, tmux session ("desk"), pane and Remote
   Control id. Cards show it.
2. A **remote entry** on the hub, off by default: a second loopback listener that serves only
   requests that Tailscale Serve forwarded from an allowed tailnet login **and** that carry the
   secret of a device the owner paired.
3. A **connect mode** in the desktop app: the laptop's app pairs once, then shows the hub's page in
   its own view, with none of the local app's privileged grants.
4. **Native parts against the hub:** the badge, notifications and their answer buttons use the
   hub, and **Open desk** opens a terminal on the session's tmux session.

Agents do not change. An answer written into the hub's database wakes its session by today's
local paths (the Stop hook, the answer watcher, channel push), however the write arrived.

What the code shows, before the design:

- **The loopback boundary is one module with fixed rules.** `startLocalViewer`
  (`src/viewer-network.ts`) binds `127.0.0.1`, accepts only loopback `Host` and `Origin` values,
  requires a trusted `Origin` on every unsafe method, and sets the CSP, `X-Frame-Options: DENY`
  and `x-agent-inbox-local-boundary: loopback-v1`. `docs/architecture/viewer-network.md` says not
  to add a host-widening environment variable and that "hosted auth is a separate entry".
- **The owner token is served to any client of its app.** With `ownerToken` set, `createViewer`
  (`src/viewer.ts`) registers `GET /api/owner`, which returns it. And "needs no owner token" is not
  "safe to expose": `POST /api/launches/:id/{stop,interrupt,park,hand-off,forget}` (forget deletes
  log folders), `GET /api/launches/:id/prompt`, `/api/launch-folders`, `/api/chats/copilot/:id`
  and `/api/setup` (install paths and commands) check no token, safe only behind loopback.
- **The window's grants are bound to one origin.** Every privileged IPC checks the sender's frame
  against `URL_BASE` (`isTrustedLinkSender`, `electron/link-open.cjs`), grants are re-proved after
  every load (`createInstallBinding`, `electron/setup-runner.cjs`), and the window's preload
  (`electron/setup-preload.cjs`) exposes every bridge to any page loaded in that window.
- **Main reads only the loopback viewer.** `startAttentionWatch(win)` (`electron/main.cjs`) polls
  `${URL_BASE}api/items?scope=attention` and three more routes every 3 seconds.
  `submitNotificationResponse` (`electron/reply-watch.cjs`) builds `${urlBase}${path}` with no
  slash between them, sets `Origin` from the base, and takes a `fetchImpl`, as
  `createConditionalReader` (`electron/conditional-read.cjs`) does.
- **Presence carries host facts, kept on omission.** `buildMcpServer` (`src/mcp.ts`) spreads
  `build` and `host()` into every `upsertActivity` write, and `upsertActivityTxn` (`src/store.ts`)
  keeps each with `COALESCE`. The liveness tick must stay one call (`livenessTick`;
  `test/live-tick.test.ts`, #45).
- **A switch the viewer reads already lives beside the hub, but its reader is too loose to copy.**
  `meshDir` (`src/mesh-config.ts`) puts `mesh.json` beside an `AGENT_INBOX_DB` hub, "so a scratch
  hub never reads the real home's switch". `readMesh` checks type and size after an `lstat`, then
  reads by path, with no owner or mode check. Main's own switches live in userData under
  `createLockedFile` (`electron/update-preferences.cjs`), and a checkout build and the installed
  app share that folder. `inTailnet` (`src/mesh-config.ts`) and `suffixFrom` (`src/meshctl.ts`)
  already keep meshctl's endpoints inside this Mac's tailnet.
- **Main can already open a script in a terminal, and web links already leave safely.**
  `writeChatScript` (`electron/chat-resume.cjs`) writes a 0700 file with `O_EXCL | O_NOFOLLOW`;
  `openInTerminal` (`electron/terminal-launch.cjs`) opens it by bundle id, argv only. The
  window's `setWindowOpenHandler` and `will-navigate` hand http(s) URLs to `openWebLink`.

## §1 What is wrong today

- From the laptop the owner cannot see or answer questions, plan rows or messages, and
  notifications and the dock badge exist only on the hub's screen.
- A card does not say which machine or tmux session holds the agent, so even on the hub, getting
  to the session means hunting through tmux.
- 2.11.0's **Jump to session** in the Chats tab opens the session card. The owner expected it to
  open the terminal.

## §2 Goals, non-goals, anti-goals

Goals: (1) from the laptop, see and answer every session's questions, plan rows and messages,
one-click options included, and the answer wakes the session; (2) know which machine, desk and
session a card belongs to, and open it in one click; (3) get notified on the device in use;
(4) keep working across laptop sleep, network changes and hub restarts; (5) stay inside the
tailnet, and allow more than one hub later; (6) never make the owner think about which machine
an answer goes to.

Non-goals in this slice: phone access and notifications; a merged view over several hubs; agents
on the laptop reporting to the hub.

Anti-goals: database sync; a listener on any address but `127.0.0.1`; any change to
`startLocalViewer`'s rules; the app running `tailscale serve` or changing Tailscale settings; a
remote page holding any privileged grant or able to read the device secret; an owner token
reachable over the tailnet; Tailscale identity as the only credential.

## §3 The design

### 3.1 Where a session runs (PR 1)

**Fields.** Four new nullable `activity` columns, added by `ensureColumn`:

| Column | Source | Accepted when |
|---|---|---|
| `machine` | `AGENT_INBOX_MACHINE`, else `os.hostname()` up to the first `.` | matches `/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/` |
| `desk` | `tmux display-message -p -t <pane> '#{session_name}'` | `TMUX` and `TMUX_PANE` set, and the output matches `/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/` |
| `pane` | `TMUX_PANE` | matches `/^%[0-9]{1,6}$/` |
| `remote_session` | `bridgeSessionId` in the host's `~/.claude/sessions/<host pid>.json` | the file's `pid` is the host's, and the value matches `/^session_[A-Za-z0-9]{1,64}$/` |

A value that fails its pattern is not stored. It is not trimmed or cut. No accepted name starts
with `-`, so none can read as an option where a command uses it (my call).

**Why not the environment for the Remote Control id.** On a hub with eight live Claude Code
sessions, every live file carried `bridgeSessionId`, but only one of seven MCP servers had
`CLAUDE_CODE_BRIDGE_SESSION_ID`: the server starts before the session registers for Remote
Control. So the server reads the host's live file, the one `parseClaudeLiveFile`
(`src/chat-parse.ts`) already reads, by `process.ppid`.

**Reading.** A new `src/session-place.ts`, Node core only, with no network import, so it may enter
the MCP graph. `readPlace(env)` returns `{ machine?, pane? }` once at start.
`readRemoteSession(home, hostPid)` opens `<home>/.claude/sessions/<hostPid>.json` with
`O_NOFOLLOW`, requires a regular file this user owns of at most 16 KiB, and returns the checked
`bridgeSessionId` or null; any error means null. It is read for a Claude Code host only.
`readDesk(pane)` runs `execFile('tmux', ['display-message', '-p', '-t', pane,
'#{session_name}'], { timeout: 1000, maxBuffer: 1024 })` asynchronously and resolves the checked
name or null. A missing `tmux`, a timeout or any error means null.

**Writing.** `machine` and `pane` never change while the server runs. `place()` sits beside
`host()`, is spread into all three `upsertActivity` calls, and those two columns are kept on
omission with `COALESCE`. `desk` and `remote_session` can change or go away, so the upsert never
names them. **(My call:** the owner asked for the re-read on the liveness tick, but the tick must
stay one call (#45).) A second `unref()` timer runs `refreshPlace`: once before the first
registration, again 30 seconds later (Remote Control may register just after the server starts),
then every five minutes. It calls
`setActivityPlace(db, session, { desk, remote_session })` on every reading and keeps no memory of
what it wrote. That is one `UPDATE` that writes the given values, nulls included, with no
`COALESCE`, changes the row only when a value differs, and touches neither `updated_at` nor
`last_call_at`, so a row the day-old sweep recreated gets its place back. A reading is a value,
null (cleanly absent) or undefined (the read failed): a failed field is left as stored. A tmux session renamed or closed therefore leaves a stale name for at most five minutes (the
reading interval), not for good; Open desk must allow for that window.

**Serving.** `listActivity` selects the four columns, and `/api/activity` serves each one only when
it is set. `/api/version` gains `machine`, the viewer process's own short host name by the same
rule, so a connecting app knows which machine the hub is (§3.4). An older server's statements do
not name the new columns, so they stay null for its sessions.

**The page.** A new pure module, `public/place.js`: `placeLine(row)` gives "machine · desk",
"machine" or ""; `claudeSessionUrl(row)` gives `https://claude.ai/code/<remote_session>` after
re-checking the pattern, or ""; and `attachCommand(row)` gives `tmux attach -t '=<desk>'`. The
`=` asks tmux for an exact name, so "api" never attaches to "api2", and the quotes stop zsh
reading a word that starts with `=` as a command path (my call). The session card
(`public/agents-home.js`) and the session panel (`public/app.js`, `.dash-focus-meta`) show
`placeLine`, and the panel adds two controls:

- **Open in claude.ai**, when `remote_session` is set. It passes the link rules because it is
  built only from a pattern-checked value, never agent text, through `safeHttpUrl`
  (`public/source.js`). As an ordinary `target="_blank"` link it reaches `openWebLink` through
  `setWindowOpenHandler`, or opens a tab in a plain browser.
- **Copy attach command**, which copies `attachCommand(row)`.

Agent text is still set with `textContent`. This PR is useful on the hub on its own.

### 3.2 The remote entry on the hub (PR 2a and 2b)

**Where the setting lives (my call):** `remote.json` beside `inbox.db` (the folder of
`AGENT_INBOX_DB`, else `~/.agent-inbox`; `AGENT_INBOX_MESH_DIR` does not move it), not in userData. The viewer process must read it, and a dev build's viewer child does not
know the userData path; a checkout build and the installed app share userData, so a switch there
would leak between a scratch run and the real one. A scratch hub gets its own file, as
`mesh.json` does, and no environment variable is added.

```json
{ "schema": 1, "enabled": true, "viewerPort": 4319, "port": 4320,
  "host": "hub.example.ts.net", "logins": ["owner@example.com"],
  "devices": [{ "id": "3f9c0a1b2d4e5f60", "label": "laptop",
                "secretSha256": "<64 hex>", "pairedAt": "2026-11-20T09:00:00.000Z" }] }
```

**Writers.** Main writes `enabled`, `host`, `port`, `viewerPort`, `logins` and device removals.
The viewer process writes one thing: a device it has just paired (below). Both use
`createLockedFile` (the viewer `require`s the `.cjs`, as `src/viewer.ts` already requires
`electron/runtime-verify.cjs`): temp file and rename under the same cross-process lock, unknown
fields kept, a newer schema read as off and never overwritten. The file is written `0600`.

**The reader.** A new `readRemoteSetting(file)` in `src/viewer-remote.ts`, not `readMesh`. It
opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, `fstat`s the open descriptor, requires a regular
file owned by this user with `mode & 0o077` zero and at most 64 KiB, reads from that descriptor,
and parses a JSON object with `schema: 1`. Anything else means off. Then: `host` matches
`/^[a-z0-9-]+(\.[a-z0-9-]+)+$/` after lowercasing and its last label holds a letter (so an address
such as `127.0.0.1` is refused); `logins` holds 1 to 16 strings of 1 to 254
characters with no control characters; `devices` holds at most 16 entries, each with a
16-hex-character `id`, a `label` of 1 to 40 characters and a 64-hex-character `secretSha256` (a bad
entry is dropped, never turning the rest off) **(as built in PR 2b:** the label follows the one rule a
pairing request's label does, no control character, no Unicode format character such as a
bidirectional control, a zero-width character or the byte-order mark, and no lone surrogate); `port` is 1024 to 65535 and not `viewerPort`, by
default 4320 for the packaged app and 4393 for a checkout build, mirroring `viewerPort()` (my call).

**Who opens it.** `src/viewer-remote.ts` is viewer-process-only and separate from
`src/viewer-network.ts`, which does not change. `viewer-server.ts` calls
`startRemoteEntry({ app: remoteApp, dir, viewerPort: port })`. A setting cache `stat`s the file on
every request and on a 5-second timer, and re-reads only when the `stat` changed. The listener
opens when `enabled` is true and `viewerPort` is the viewer's own port, so a checkout's viewer on
4392 never binds beside the installed one. When the setting turns off for any reason, the entry
calls `server.close()` and `server.closeAllConnections()`, so no kept-alive connection outlives
it. A bind failure is logged once and shown in the status route.

**What it serves (my call).** `remoteApp` is a **second** `createViewer(db, { mesh })` built
without `ownerToken`, so `/api/owner` does not exist on it (`createViewer` starts no timers). The
gate serves an explicit **allowlist**, `REMOTE_ROUTES`, exported for a test. Its rule, applied the
same way to every route: a route is **allowed** only when the page needs it to show or answer the
Inbox. It is **refused** when it acts on the hub's processes or files, hands out a credential, or
belongs to setup or launching, which only make sense at the hub. `GET /api/chats` (each chat's
folder, Copilot's automatic titles), `GET /api/mesh/agents` (endpoint and fix hints) and
`GET /api/mesh/agents/runs` (a forget command) carry the owner's own hub-side details (a folder
path, command hints) to the owner's paired device, by decision.

| Method | Allowed paths |
|---|---|
| GET (and HEAD) | static files (any path outside `/api/`); `/api/items` (both scopes), `/api/items/history`, `/api/boards` (both scopes), `/api/boards/archived`, `.../summary`, `.../plans`, `/api/activity`, `/api/activity/history`, `/api/version`, `/api/links`, `/api/issues`, `/api/messages`, `/api/projects/closed`, `/api/chats`, `/api/mesh/agents`, `/api/mesh/agents/runs` |
| POST | `/api/items/:id/{resolve,acknowledge,dismiss,annotate,reply,snooze,stop-waiting,later}`; `/api/boards/:id/{archive,unarchive}`; `/api/boards/:id/rows/:rowId/{annotate,snooze,stop-waiting,later,handled}`; `/api/projects/{close,reopen}`; `/api/sessions/:session/messages`; `/api/messages/:id/withdraw`; `/api/mesh/agents/refresh` |

Refused by the rule: `/api/owner`, `/api/setup`, every `/api/launches…`, `/api/launch-asks…`,
`/api/launch-folders`, `/api/chats/copilot/:id`, and any later route until it is classified.
`POST /api/mesh/agents/refresh` is allowed: `public/app.js` posts it whenever an agent tab opens.
Requests' `GET /api/requests` and `POST /api/requests/:id/close` (2026-11-15 design, PR 4) are
added by whichever PR lands second.

**The gate, in order.** Each refusal is `403` with the body `Forbidden`, the same body the
loopback entry sends, and no marker. The reason goes only into a counter.

1. `Host`, lowercased, must be `host` or `host:443`.
2. A request with a `Tailscale-Funnel-Request` header is refused. Serve sets it only on Funnel
   traffic and strips it from clients, so this is a second lock on public traffic.
3. `Tailscale-User-Login` must be present and equal one of `logins`, ignoring case.
4. **Path form.** The request target as received (`c.env.incoming.url` from `@hono/node-server`)
   must contain no `%` and no `\`, no `//`, no `.` or `..` segment, and must be byte-equal to the
   path Hono routes on (`c.req.path`). An `/api/` path may not end in `/`. **(My call:** `%` is
   refused anywhere, not only under `/api/`, because `/%61pi/setup` is not under `/api/` until
   decoded; no file in `public/` has `%` in its name.)
5. An `Origin`, when present, must equal `https://<host>`.
6. On every method, `Sec-Fetch-Site`, when present, must be sent once and be `same-origin` or
   `none`; an unsafe method also needs that `Origin`. **(My call:** `same-site` is dropped. On a
   tailnet, same-site means another node's Serve page, and step 5 already refuses it. Safe methods
   are checked too: once the laptop app adds the device header by URL filter, a no-cors GET from
   another page in that session would carry it.)
7. `POST /api/remote/pair` goes to the pairing handler below. It is the one route that passes
   with the login alone. **(As built:** only `POST` with the raw request target exactly
   `/api/remote/pair`; a query string, a trailing slash, another method or path goes on to step 8,
   and a device header sent with it is ignored. Every refusal by the handler is the same bare 403,
   counted under `pair`.)
8. **Device.** `X-Agent-Inbox-Device` must hold 43 base64url characters. Its SHA-256 is compared
   with every paired device's `secretSha256` by `crypto.timingSafeEqual`, all of them, with no
   early exit. No match is refused.
9. The method (`HEAD` read as `GET`, as Hono routes it) and `c.req.path` must match
   `REMOTE_ROUTES`.

Accepted responses get `Cache-Control: no-store`, the same CSP and `X-Frame-Options: DENY`, and
`x-agent-inbox-remote-boundary: tailnet-v1`. They never get the loopback marker, so a reuse probe
(`classifyReuse`) can never mistake port 4320 for a viewer.

**Pairing.** On the hub, Settings → **Add a device** asks main for a code, and main asks the
loopback-only `POST /api/remote-entry/code`, which needs the owner token in a header.
**(As built in PR 2b:** the header is `X-Agent-Inbox-Owner`, compared with the viewer's token as
SHA-256 digests by `timingSafeEqual`, else 403; the route exists only when the viewer was started
with `AGENT_INBOX_OWNER_TOKEN`; the loopback entry's rules still apply, so main also sends
`Origin: http://127.0.0.1:<port>`; and it answers `409 { "error": "remote_entry_off" }` while the
remote entry is not on for this viewer or its listener is not bound, so no code is made for a
listener that is not there. The token does not limit who can make a code: any local process on the
hub can read it from `GET /api/owner` and call the route, the same local trust the loopback viewer
already gives. What the token does is keep the route from existing on a viewer the app did not
start. So each code has an identity: the answer is `{ code, codeId, expiresAt }`, `codeId` 16
random hex characters not derived from the code, answered only to the caller. A code is tied to
the file it was made under: any change to `remote.json` after it was made voids it (the entry off
and on again, a device added or removed, a hand edit), so main asks for a code after its last
write.)

- The viewer process makes the code: 50 random bits as 10 Crockford base32 characters in two
  groups of five (`7K3QX-9M2PD`), short enough to type from one Mac to the other. It is kept only
  as a SHA-256 in memory, valid 10 minutes, used once, void after 5 wrong tries, and voided by a
  new code or a viewer restart. Its strength is the five tries, not its length: there is nothing
  to attack offline, and five guesses at 50 bits succeed about once in 2 × 10^14.
- The connecting Mac's main posts exactly `{ code, label }` (case, spaces and dashes ignored) to
  `POST /api/remote/pair` with `Origin: https://<host>`. The handler takes at most 10 requests a
  minute, refuses with no code pending, counts a wrong code, and on a match makes a random
  32-byte secret and a 16-hex-character id, writes the device under the lock, voids the code, and
  answers `{ ok: true, device: id, secret: <base64url> }` once, with the marker header.
  **(As built:** the code is voided **before** the write, in the same synchronous step as the
  compare, so two requests racing with the right code cannot both pair, and a failed write leaves
  it void. The limit applies to every request that reaches the handler, counted when it arrives,
  before its body is read, one counter for the route: it caps requests, not comparisons, and the
  five tries per code are what bound guessing. The body must be `Content-Type: application/json`
  exactly, at most 1 KiB, exactly the two string keys, and a label by the shared device label rule
  (no control character, no Unicode format character, no lone surrogate); a bad body uses no try. A code string that does not normalise to 10 letters of the alphabet (a
  `U`, a short code) uses one try. Under the lock the file is read again and not written when it
  fails the reader, is off for this viewer, no longer names the request's port, `Host` or login,
  already lists 16 devices, or would pass 64 KiB. Every refusal, the failed write included, is the
  same bare 403 with no marker; a failed write logs one line naming only the error's code.)
- The hub stores only the SHA-256: a slow key-derivation function adds nothing for a random
  256-bit value, and matters only for secrets a person chose. Settings lists paired devices with
  **Remove**, which main writes; a removed device's next request fails step 8.

**Status, loopback only.** `viewer-server.ts` adds `GET /api/remote-entry` to the loopback app
before the static route. It returns `{ on, listening, port, host, error, codePending, paired:
[ids paired since start], refused: { host, funnel, login, path, origin, device, route, pair } }`,
counts since the viewer started. It never shows a login, a secret or a header value, and it is not
on the remote allowlist. **(As built:** `paired` is a list of `{ device, codeId }`, each device
paired since start with the identity of the code that paired it, the last 16; the pending code's
`codeId` is never shown, and no label, hash or code either.)

**Trust basis, stated plainly.**

- The listener binds `127.0.0.1` only. Serve terminates HTTPS inside the tailnet and forwards to
  `http://127.0.0.1:<port>`. It deletes any `Tailscale-User-Login`, `-Name`, `-Profile-Pic`,
  `-Headers-Info` and `-Funnel-Request` header the client sent, then sets the source node's user
  login, and none for a tagged node or for Funnel.
- Serve takes the login from the source address, so anything whose traffic leaves through one of
  the owner's untagged devices arrives as the owner: a container or VM on the laptop, a LAN device
  behind his subnet router, any machine he is logged into, and a user who accepted a share of the
  hub has a login too. So the login is a first check, and the **device secret** is the credential.
- A local process on the hub can forge every header on the loopback port, but it can already use
  the fully trusted loopback viewer.
- **Residual risk:** a process running as the owner's user on a paired Mac that can drive the app
  or read its Keychain item is the owner, the same trust the local viewer gives a local process.

**Messaging is allowed.** `POST /api/sessions/:session/messages` is on the list. The owner's
sessions may run without permission prompts, so a message is a command to an agent that may act
without asking. That is the owner's accepted risk, the same one Remote Control carries, and the
Settings text says so.

**Serve's shape, checked by main.** The viewer process never runs Tailscale. Main does, in a new
`electron/remote-entry.cjs`: `tailscaleCli()` returns the first fixed path that exists
(`/usr/local/bin/tailscale`, `/opt/homebrew/bin/tailscale`,
`/Applications/Tailscale.app/Contents/MacOS/Tailscale`), run with argv only and a 5-second
timeout. `serveState(host, port)` reads `tailscale serve status --json` and answers `ok` only when
there is exactly one web handler for `host:443`, at path `/`, proxying to
`http://127.0.0.1:<port>`; no other path on `host:443` (it would share the Inbox's origin and pass
the `Origin` check); no TCP or TLS-terminated forward to `<port>` (it would hand client-sent
headers straight to the gate); and no Funnel on `host:443`. Main checks before it writes `enabled: true`, at app start, on **Test**, and every 60 seconds while
the entry is on. A read that fails is tried once more after 5 seconds. Any other answer: main
writes `enabled: false` (the viewer then closes the listener), shows a native notification ("Agent
Inbox stopped sharing with your other devices: Tailscale Serve is not set up as expected") and
puts the reason in the status line. Whenever the switch is off and a Serve configuration for that
port exists, the panel shows the command that removes it, `tailscale serve --https=443 off`, because
a `--bg` configuration outlives the switch. (That form is from Tailscale's documentation; it has not
yet been seen in real output.)
**(As built in PR 2c,** `electron/remote-entry.cjs` with its read-only half
`electron/remote-tailscale.cjs`; the notification and the panel are the next PR's. Stricter than
above, because unknown is never ok: the handler entry may hold only `Proxy`, and only the
`127.0.0.1` form, since nothing showed that Tailscale writes `localhost` for a bare port; the TCP
entry for 443 must be exactly `{ "HTTPS": true }`; a `TCPForward` on any port, or another host's or
port's handler `Proxy`, that reaches the port is refused, each read as host and port with the port
as plain decimal digits compared as a number (`04320` is 4320; a service name is `unknown_shape`);
a non-empty `Foreground` or `Services`, any key it does not know at the top level, in a TCP entry or
in a handler, and anything nested deeper than 32 levels, is refused. So a foreground
`tailscale serve` on any port, or any Tailscale Service, switches sharing off; the reason says
which. The good shape and `{}` are from a real run (§9 item 4); every other configured shape in the
tests is from documentation. This node is read with `tailscale status --json --peers=false` (the
full list printed 822 KB for 531 peers; without peers, about 5.5 KB), and the watch also turns the
entry off when it no longer gives the stored host and an allowed login (ignoring case). A check
that throws counts as a failed read, and a turn-off that does not land is retried at every 5-second
tick. `turnOn` reads Tailscale before it takes the file's lock, never under it. Three argument
lists in all: those two and `status --json`, the full peer list for the connecting Mac (PR 3).)

**Changes made behind the app's back.** An agent on the hub can edit `remote.json`. It already
controls the hub, so the risk is that the exposure is silent. Main keeps the SHA-256 of the
`enabled`, `host`, `port`, `logins` and `devices` values it last wrote, and stats the file every 5
seconds. A device the viewer reports in `paired` after a code main asked for is expected, and
still gets a native notification ("<label> was paired with this Inbox"). **(As built in PR 2b:**
an expected pairing is one whose `codeId` main itself was given by the code route; any local process
can make a code, so a pairing that merely follows main's request is not enough. A `paired` entry
with any other `codeId` is a change outside the app.) Any other difference
gets a native notification ("Agent Inbox's sharing settings were changed outside the app") and a
flag on the Settings panel until the owner presses **Review** and confirms or reverts.
**(As built in PR 2c:** the digest also covers `viewerPort`, which decides which viewer opens the
entry, and covers each device's `id`, `secretSha256` and whether the reader keeps it, but not the
label itself: a label decides whether the reader keeps a device, so an edit that makes a dormant
hash live is a change, while a rename that keeps it readable is not. A pairing is expected only
when nothing else changed and the viewer's `paired` list names the device with the `codeId` of a
code main's own `requestCode()` received in the last 11 minutes, one code per device, because any
local process can read the owner token and make a code. The viewer's list starts empty when it
restarts, so a pairing seen across a restart is flagged. The `paired` list carries no hash, so a
hash swapped under a just-paired id before the next check is announced as the expected pairing; the
owner's device then fails to connect. The controller never reverts: "Review" passes the flagged
state's digest to `acknowledge(digest)`, which accepts it only if the file still has that digest
(otherwise the flag stays and the new state is announced), and the owner reverts with the panel's
own switch and Remove. Any write by main voids a pending code.) **(As built in PR 2e:** main keeps
the digest it last wrote or accepted across restarts, in userData `remote-entry-state.json`, named
for this `remote.json` and this viewer, so a change made to `remote.json` while the app was closed is
flagged at the next start, with the notification. The digest covers the watched fields: `enabled`,
`host`, `port`, `viewerPort`, `logins`, and each device's id, hash and whether the reader keeps it;
not a label that stays readable, `pairedAt` or an unknown field. While a change is flagged, and
around every write main makes, the state holds `pending`, which no file has, so any start before
the review flags again, even when `remote.json` was put back to an earlier state main wrote (unless
the state could not be saved at all). Off means off: when the state read for this file and viewer
says the owner switched sharing off and the file is on anyway, main switches it off again at once,
before any Tailscale read, writing only `enabled: false`, and flags the change; with no state, or a
state it could not read, it only flags. With
no digest kept (a first run, or the state file lost), a file that is on, holds any device entry or
cannot be read is flagged; an absent file, or one that is off with no device entry, is the baseline.
The panel shows the file and the digest from one read (`review()`), so Review accepts what the owner
saw. Nothing is reverted. A process that can write both files defeats this: it is a tripwire against
a silent change, not a boundary against a local process.)

**The hub's Settings** ("Let my other devices use this Inbox", macOS, owned viewer only) use a
bridge, `agentInboxRemoteEntry` in `setup-preload.cjs`, gated like `handleLinkSettings`
(`linkSender(event) && linkFilesPermitted(event)` after `installBinding.settled()`); a reused
viewer gets `{ available: false }` and is told to quit and reopen. `tailnetSelf()` reads `tailscale status --json` for this node's
`Self.DNSName` (trailing dot dropped) and `User[String(Self.UserID)].LoginName`; a tagged hub has
no user login, so the list starts empty and the switch stays off until a login is added.
**(As built in PR 2c:** there is no Add or Remove for logins: `turnOn` writes `logins` as exactly
this node's login, and a tagged hub cannot turn the entry on (`tailnetSelf()` answers `tagged`; its
`UserID` still resolves to a placeholder user, whose login is never used). When the stored host or
logins differ from this node's (the machine was renamed, or another account signed in), `turnOn`
removes every device, since their secrets were issued under another identity. A file with group or
other bits is rewritten `0600` only by an explicit repair, which also turns it off and removes every
device, since another user may have edited it and added one.)
`selfTest()` fetches `https://<host>/api/version` from main with no device secret. It passes when
the answer is a 403 and `/api/remote-entry` shows the `device` count rose: that proves Serve, the
`Host` and the login all reached the gate. A rise in `host` or `login` names the problem.
**(As built:** it passes only when the `device` count rose by exactly one, and the watch and
`turnOn` do not depend on it. §9 item 3 is now settled: a hub's own request carries its login.)

The panel shows, top to bottom: the switch; the risk sentence; the one command to run in Terminal,
`tailscale serve --bg 4320`, with Copy (the app never runs it); the address; the allowed login (as
built, read-only: see above); **Add a device** and the paired devices with Remove; the status line and any
"changed outside the app" flag; **Test**; the removal command when it applies; and **Open Agent
Inbox at login**, which is `app.setLoginItemSettings({ openAtLogin })` read back with
`getLoginItemSettings()`, the app's own setting.
**(As built in PR 2d:** the section is Settings → **Other devices**, and the switch reads **Let my
other Macs use this Inbox**. Top to bottom, only the parts that apply: the "changed outside Agent
Inbox" box (first, so it is the first thing the owner sees), whose **Looks right** is the Review
above and accepts exactly the state shown; the switch, with one status line (Off; On, at the
address, with Copy address; Paused: why, next try; Needs you: why); the risk sentence; one
instruction chosen from the reason, which shows the command `tailscale serve --bg <port>` with Copy
only when running it is the fix; **Paired Macs** with Remove (an inline confirm) and Clear for
entries the reader drops; **Add a Mac**, not "Add a device", with the code, the address and a
countdown; **Test** while on; the removal command while off; **Open Agent Inbox at login**, the
packaged app only (a checkout build never touches the login item); and a line when the state store
could not be saved. No allowed login is shown: it is never sent to the page. The command names this
build's port: 4320 packaged, 4393 for a checkout build, or `AGENT_INBOX_REMOTE_PORT` there. A
reused viewer, and every platform but macOS, gets `{ available: false, reason }` (`unowned` or
`unsupported`), and the unowned panel says "Quit and reopen Agent Inbox to change this." The
notifications are "Agent Inbox stopped sharing with your other devices" with one sentence per
reason family (also when Tailscale is not running or can't be read, and when the settings file said
on while the owner's switch was off), "Agent Inbox paused sharing with your other devices" for a
stop that resumes, "<label> can now use this Inbox." for a pairing, and "Agent Inbox's sharing
settings were changed outside the app", at most one of each kind in 10 minutes. The viewer also
reconciles its listener when its status is read, and main reads it after each write, so the listener
follows at once rather than at the 5-second poll; `turnOn()` answers once the viewer listens (up to 6
seconds) and the panel says "On, starting…" until then; **Test** first waits for the listener
(`not_listening`) and reads Serve's 502, 503 or 504 as `no_backend`, not as a Serve that skips the
gate. After review round 1: the notifications say "your other Macs", give the same reason as the
panel and what to do, and quiet only a repeat; switching on asks before removing the paired Macs
(`would_remove_devices`); Review shows what changed as facts with no values, or that it can't tell;
a port another program holds is named. After review round 2: a refused switch-on is a message, not
the status line; the first entry with an id is the device in both readers. `docs/architecture/remote-inbox.md`,
"The hub's Settings panel".)

### 3.3 Connect mode in the desktop app (PR 3)

**Settings, keyed by hub.** On the connecting Mac, Settings → "Use another Mac's Inbox" (macOS,
owned viewer only) uses a bridge, `agentInboxConnect`, with the same gate. Main's new
`electron/remote-connect.cjs` keeps userData `remote-connect.json` with `createLockedFile`:
`{ schema: 1, active: <id> | null, hubs: { <id>: { origin, label, node, machine, device, secret,
sshHost, template } } }`, `id` a random 8-hex-character key. One hub at most here, but every
hub-specific value is keyed by `id`.

- `origin` must parse as `https:`, with no user, port, path (other than `/`), query or hash.
  Its host must pass `inTailnet(host, suffix)`, with the suffix from `suffixFrom` on this Mac's
  `tailscale status --json`, and must be the `DNSName` of a peer in that output whose `UserID` is
  `Self.UserID` and that carries no tags. That peer's `StableID` is saved as `node`; a later
  connect or reconnect that finds another node for the name is refused. Main loads both helpers
  from the built `dist/` modules by dynamic import, as it already imports `public/attention.js`.
- `label` is 1 to 40 characters with no control characters. `sshHost` must match
  `/^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,252}$/`, so it can never start with `-`.
- `secret` is the device secret encrypted with `safeStorage.encryptString` (Keychain-backed on
  macOS) and stored as base64. It is never in plain userData, never sent to any page, and never
  logged. Without `safeStorage.isEncryptionAvailable()`, connect is refused.
- `template` is covered in §3.4.

**(As built in PR 3a,** `electron/remote-connect.cjs` with its pure rules in
`electron/remote-connect-rules.cjs`, logic and tests only: the stored entry is `{ origin, label,
node, machine, device, secret }`, with no `sshHost` or `template` yet (PR 4). `node` is the peer's
`ID`, which is Tailscale's stable node id; the real output has no `StableID` key. The tailnet
helpers are mirrored in the module, not loaded from `dist/`, so it stays synchronous and needs no
build; a test compares the copies with `inTailnet` and `suffixFrom` over many inputs, as it does
for the code and label rules from `src/remote-pair.ts`. The address may also be typed as a bare
host; the origin must be exactly `https://<host>`, with no `:443` and no empty user, query or
fragment as written. The peer must be the only one with that name (two give `duplicate_name`), and
this node must be untagged with a person's user. The hub's own name is not among its peers, so a
copy of the app on the hub could not connect to its own address. **PR 3b** accepts this node's own
`DNSName` as the hub, read from `Self` under the same rules (untagged, a person's user), with
`Self.ID` as the node; a peer with the same name is `duplicate_name`.)

**Connect.** The form takes the address, a label and the pairing code. **(As built in PR 3a:** the
form takes only the address and the code. The label sent to the hub is this Mac's short host name
(before the first dot, refused characters dropped, at most 40 characters, else `Mac`); the hub's
label on this Mac is the `machine` from `/api/version`, else the first label of its address. A
malformed code is refused locally, since on the hub it would use up one of the five tries.) Main checks the address as
above, then posts the code to `/api/remote/pair` with Node's `fetch` (which validates the
certificate) and a 5-second timeout. The answer must be a 200 with
`x-agent-inbox-remote-boundary: tailnet-v1` and `{ ok, device, secret }`. Main saves the
encrypted secret, then calls `probeHub`, which fetches `/api/version` with the device header and
accepts only a 200 with the marker and a body with `current` and `machine`; `machine` is saved.
The marker is a sanity check, not proof: the tailnet check, the certificate and the secret are.
Failures read as one of: not in your tailnet, not one of your devices, cannot reach, certificate
not valid, not an Agent Inbox remote entry, code refused, or refused by the hub (this Mac is not
paired, or its login is not allowed).
**(As built in PR 3a,** the words are: `unsupported` (not macOS), `no_keychain`, `bad_address`,
`bad_code`, `newer_schema`, `bad_file`, `hub_exists` (a hub is stored and the owner has not confirmed
`replace`), the `findHub` words (`no_cli`, `failed`, `not_running`, `tagged_self`, `not_in_tailnet`,
`not_found`, `duplicate_name`, `not_your_device`, `tagged_device`), `unreachable`,
`bad_certificate`, `not_agent_inbox`, `refused` and `write_failed`. The hub answers one bare 403 for
a wrong, expired or used-up code and for a login it does not allow, so `refused` covers both. A
failure after the hub paired carries `pairedOnHub: true`. `machine` is optional in `/api/version`
and dropped when it fails §3.1's rule; `current` must be a string. When the first probe fails, the
pairing is kept and the answer says the state. The node is checked again before every probe, online
ones included, and a check counts only when no wake (`kick()`), failed probe, stop or forget
distrusted the last one while it ran; until a check passes, `deviceHeaderFor` answers nothing.
(#669: a probe whose own time ran out no longer distrusts the check that passed before it.)
Tailscale that cannot be read sends nothing and is `retrying`. The store is read with the hub
reader's checks (no symlink, no FIFO, this user's, no group or other bits). The full behaviour is in
`docs/architecture/remote-inbox.md`, "Connecting from another Mac".)

**The device header.** Main adds `X-Agent-Inbox-Device` itself, in two places only: its own
fetches, through one `hubFetch(hub)` passed as the `fetchImpl` of `createConditionalReader` and
`submitNotificationResponse`; and every request the hub view makes, through
`session.webRequest.onBeforeSendHeaders` on that view's partition, filtered to
`https://<host>/*` with the origin checked again in the handler. Page script never sees request
headers, so it cannot read the secret.

**The view (my call).** A preload is fixed for each `webContents`, and the window's preload
exposes every privileged bridge. So the hub is shown in its **own** `WebContentsView` laid over
the window's content, with:

- `preload: electron/remote-preload.cjs`, `contextIsolation`, `sandbox: true`,
  `nodeIntegration: false`, and `partition: persist:hub-<id>`, so its storage, cache, headers and
  permission handlers are its own;
- `setPermissionRequestHandler` and `setPermissionCheckHandler` that allow only
  `clipboard-sanitized-write`, and only for the hub origin, so Copy works, and deny the rest;
- `will-navigate` and `will-redirect` allowed only when `isViewerUrl(url, origin)`, else
  prevented and handed to `openWebLink`; `setWindowOpenHandler` → `openWebLink`, but only while
  the view has focus and its last input event (`before-input-event`) is under 5 seconds old;
- `will-download` cancelled for every item in the partition;
- none of today's grants (Setup, updates, file links, launch, chat resume, Settings → Links). The
  install binding is never attached to it.

The local page stays loaded underneath and keeps working. **This Mac** and **<label>** items in
the View menu, plus a control the local page draws through `agentInboxConnect.show(id | null)`,
switch which view is on top. `Settings…` always shows This Mac, where connect settings live.
**(As built in PR 3c:** the control is a strip the local page draws above the hub's view, which is
laid out below the strip instead of covering all of it: the strip is 36 CSS pixels
(`HUB_STRIP_HEIGHT`, the same number in `electron/hub-view.cjs` and `public/hub-strip.js`, pinned by
a test), and the view starts that height times the local page's zoom factor below the top. The strip
shows only while the hub's view is on top: "Showing <label>'s Inbox", its status in a word and
**This Mac**, which is never disabled. The hub is shown only while this window's page is the viewer
the app owns, the only page that can draw the strip (one guard in main that every way of showing it
goes through), and while it is on top this Mac's page underneath is inert and its keys are stopped. The hub's page controls every pixel of its own view and
chooses its own label, so whose Inbox is on screen is said only outside it. The form, Settings →
Use another Mac's Inbox, is drawn only on this Mac's own page (`agentInboxDesk` says `local`), takes
the address and the code, checks the code here before sending it, and says each refusal in plain
words with what to do next; `docs/architecture/remote-inbox.md`, "The connecting Mac's screens",
has every state and sentence.)

**(As built in PR 3b,** in `electron/hub-view.cjs`, wired by `electron/main.cjs`; the full
behaviour is in `docs/architecture/remote-inbox.md`, "The hub view". Where it differs from the
above:
- `webPreferences` also set `webSecurity: true` and `disableDialogs: true` (a macOS sheet shows no
  origin), and nothing else is enabled. The partition's session gets `setProxy({ mode: 'direct' })`
  before any load, so Chromium never uses a system proxy that could see the header, and a device
  permission handler that denies every device. A client-certificate request is answered with none.
  In a packaged app, developer tools close as soon as they open on the view (the Network panel would
  show the header); a checkout build keeps them.
- The header handler is not filtered by URL: it runs for every request in the partition, always
  removes a page-set `X-Agent-Inbox-Device` in any case, and adds the header only where the
  controller's `deviceHeaderFor(url)` answers (the hub's exact `https` origin, after a passed node
  check) and the URL is on the partition's own hub's origin.
- Navigation is checked with `allowNavigation`, not `isViewerUrl`: an `https` URL on the hub's
  exact origin (the same `hubHref` rule as the header: no user info however written) or the
  offline file's exact `file:` URL. `will-frame-navigate` is checked too, for every frame.
- New windows are always denied. A prevented top-level `http(s)` navigation and a denied new
  window go to `openWebLink` only with focus and a key press or click in the view in the last 5
  seconds; any key press counts, so typing into the hub's page counts. Input is a key event
  (`before-input-event`) or a press (`input-event`), since `before-input-event` alone sees no mouse
  click; a mouse move does not count, and each input opens at most one link.
- This Mac stays on top until the menu or `show()` asks; the view is made when a hub becomes
  active. While the first check after start runs (`retrying`, reason `connecting`) nothing loads,
  so the offline page does not flash at every start.
- A hub page that fails to load, or whose renderer goes away, is replaced by the offline file.
  `refused` shows the offline file even over a loaded hub page. Forgetting the hub (or replacing
  it) closes the view and asks its partition's session to clear everything (`clearData()`);
  `forget` answers once that is done or after 5 seconds. At start, every other `hub-<8 hex>`
  partition is cleared the same way. No file is removed.
- A hub page that closes its own view gets a fresh one at the next connection change or `show()`,
  at most 3 a minute. When the window closes, the view is closed first and its session written to
  disk in `will-quit`.
- Notification clicks and Check for Updates… also show This Mac first.)

**The bridge.** `remote-preload.cjs` exposes exactly one object, `agentInboxDesk`:
`available()` → `{ open: boolean }`; `open({ session })` → `{ ok }` or `{ ok: false, reason }`
(§3.4); `connection()` → `{ mode: 'hub', label, state: 'online' | 'retrying' | 'refused',
version }`; and `onConnection(cb)`, which returns an unsubscribe function. Main answers a channel
only when the sender is that view's top frame and its URL is on the hub origin, checked on every
call. So after any redirect off the origin, the bridge is inert. The page feature-detects every
member, so an older or newer shell still works. `setup-preload.cjs` gains the same
`agentInboxDesk`, with `connection()` answering `{ mode: 'local' }`.
**(As built in PR 3b:** `available()` and `connection()` return promises, in both preloads.
`available()` is `{ open: false }` and there is no `open()` yet (PR 4). The hub view's object has a
fourth member, `retry()`, which main accepts only from the offline file's URL. `connection()`
answers `null` when main refuses. The change message carries nothing: the preload asks main again,
through the checked channel. Every answer is rebuilt field by field in the preload. The local
`agentInboxDesk` makes no IPC at all. `agentInboxConnect` (`view`, `connect`, `forget`, `show`,
`onChange`) is in `setup-preload.cjs`, gated in main as chat resume is; `view()` adds `showing`.)

**When the hub cannot be reached.**

- With no hub page loaded, the view loads the shipped `electron/remote-offline.html` ("Can't
  reach <label>", with **Retry**, which the bridge accepts only from that file's URL).
- A hub page already loaded stays (my call), so drafts survive a short drop: main publishes
  `retrying`, the page shows a one-line banner, and its own poll recovers by itself.
  **(As built in PR 3c:** the line is "Reconnecting to <label>…" in the page's top bar, and the
  page's own "disconnected" status is hidden while it shows. In hub mode the page also names the
  hub's Inbox in the sidebar, calls none of the routes the remote entry refuses, and replaces every
  Settings block that needs this app or such a route with "Settings for this Inbox are changed on
  <label> itself." The poll's failed reads during `retrying` clear at the next answered poll.)
- Main retries `probeHub` with backoff (2 s, doubling to 60 s), and at once on `powerMonitor`
  `resume` and `unlock-screen` and when `net.isOnline()` turns true (main has no network-change
  event). When the hub answers, main loads the hub page if the offline file shows, and reloads
  the view if `/api/version.current` changed. The page always comes from the hub, so it never
  drifts from the hub's server.
- A 403 from `probeHub` is `refused`: the offline page says "<label> no longer accepts this Mac"
  with **Pair again**, and retries stay at 60 seconds. **(As built in PR 3b:** no button; the page
  says to pair this Mac again in Settings on This Mac, and hides Retry. Pairing happens in the
  local page, which the hub view cannot reach.)

### 3.4 Native parts against the connected hub (PR 4)

**Attention, per source (my call).** `startAttentionWatch(win)` becomes
`createAttentionWatch({ base, fetchImpl, label, show })`, run once for This Mac and once for the
active hub, so local asks do not go silent and a multi-hub view has its shape. The dock badge is
the sum, a notification names the hub's label when two sources run, and a click calls `show()`,
which brings that view forward and sets `location.hash` in it.

- The answer button calls `submitNotificationResponse(base, target, text, hubFetch(hub))` with
  `base` the hub origin **with a trailing slash** (`https://hub.example.ts.net/`), because the
  function joins base and path with no slash. The `Origin` it sets is the hub origin.
- `known` is per source, so a reconnect announces nothing old. `runWakeAdapter` runs only for
  This Mac: the hub's own app runs one for the hub.
- Both Macs notify for a new ask on the hub: the hub cannot know which device the owner is at,
  and its screen is usually unattended. An answer on either clears it on the other.
- The predicate is the laptop's own `public/attention.js` applied to the hub's data, so Settings
  shows "This Mac runs 2.13.0, the hub 2.12.0" when the releases differ.

**(As built in PR 4a:** `electron/attention-watch.cjs` exports `createAttentionWatch`, with every
dependency an option (`base`, `fetchImpl`, `label`, `show`, the shared modules, `Notification`,
the retainer, `onCount`, `wake`, `now`, a logger). Main runs it every 3 seconds for This Mac,
unchanged, and every 5 seconds for the connected hub, but only while that hub is `online` and its
view may be shown, and also at once when the connection changes while it is live. One hub watch per hub id; it keeps what it announced across offline stretches
and is dropped when the hub changes or the mode returns to local. Main learns the base from a new
`remoteConnect.hubBase(id)`, read from memory. A hub's titles read `Agent Inbox · <label> — …`.
The dock badge is the sum, with a hub counting 0 while not online, while it cannot be shown and
once dropped (its stored count is zeroed at each connection change while it is not live). A
notification answer pressed while the connection checks the hub again (after a wake, an unlock or
the network coming back) waits for that check, for at most 10 seconds, and is sent once more
(`waitingHubFetch`); if it still cannot be saved, the notice says so for the hub and sends the
owner to answer it there. A click shows the hub's view and lands with a new `hubView.land(id, hash)`, which
acts only on the loaded hub page and an item link. One notice, "can't reach <label>", follows 2
minutes of awake time out of reach with a network, and nothing more until the hub was online again;
waking, unlocking or the network coming back restarts those 2 minutes, and it says the hub no
longer accepts this Mac only when it was refused for that reason.
The version sentence in Settings is not built yet.)

**The terminal command.** It is shell text that main will run, so it is set only by main. The
page sends a proposed `sshHost` and template; main shows the exact command, filled for an example
desk, in a native `dialog.showMessageBox` ("Agent Inbox will run this in Terminal when you press
Open desk"), and saves only if the owner confirms. The page can never set either silently. A
template is 1 to 512 printable ASCII characters (space to tilde), so one line with no control,
bidirectional, zero-width or look-alike character, and the dialog shows exactly what will run. It
uses only these placeholders; any other `{…}` is refused:

| Placeholder | Becomes | For |
|---|---|---|
| `{host}` | the hub's `sshHost`, bare (its pattern has no shell character) | `ssh` |
| `{desk}` | the bare, pattern-checked name | a shell function that takes a name |
| `{target}` | `'=<desk>'`, one single-quoted word | `tmux attach -t {target}` |
| `{attach}` | `tmux attach -t '=<desk>'`, quoted once more as one word | `ssh -t {host} {attach}` |

`{attach}` is quoted twice because `ssh` joins its arguments and the remote shell parses them
again. Defaults: for a hub `ssh -t {host} {attach}`; for This Mac `tmux attach -t {target}`.
`{pane}` is not offered: selecting a pane on attach moves every attached client.

**`openDesk({ session })`.** In `electron/desk-open.cjs`:

1. The page names only `session`, which must match the lowercase UUID pattern, else
   `bad_request`. The calling view must have focus and an input event under 5 seconds old, else
   `no_gesture`. At most one open per 2 seconds and three per minute, else `busy`.
2. The source is the **sender**: a call from the hub view reads that hub's `/api/activity`
   through `hubFetch`; a call from the main window reads This Mac's `URL_BASE`. Never "the
   active" one. Main finds the row itself; it never takes `machine` or `desk` from the page. No
   row gives `not_found`, and no `desk` gives `no_desk`.
3. It checks `machine` and `desk` again against §3.1's patterns. For a hub, `machine` must equal
   the one saved at connect, else `not_on_hub`. For This Mac, it must equal this Mac's, else
   `not_here`.
4. It fills the template by the table. `{host}` needs `sshHost`, else `no_ssh_host`.
5. It writes `#!/bin/sh` plus `exec <login shell> -l -i -c <quoted command>` through a
   `writeChatScript` generalised to a `desk-open/` folder beside the hub. The login shell is
   `os.userInfo().shell` when it is absolute and listed in `/etc/shells`, else `/bin/zsh`; `csh`
   and `tcsh` are never used, because they do not take `-l -i -c` together.
   **(My call:** `-i` as well as `-l`. A shell function is usually defined in `.zshrc`, which a
   login shell alone does not read.)
6. It opens the script with `openInTerminal({ terminal, kind: 'script' })`, using Settings →
   Terminal's choice and its fallback.

On the hub itself the same button runs the This Mac template, stored under the key `local`, behind
the owned-viewer gate, as chat resume is.

**Where Open desk appears:** on the session card next to the meta line; in the session panel next
to Open in claude.ai; and in the Chats tab next to **Jump to session**, for a live chat whose
session has a desk. Jump to session keeps its meaning, which is to show the card; Open desk is the
terminal. The button shows only when `agentInboxDesk.available()` says `open`; elsewhere Copy
attach command stands in.

**(As built in PR 4b:** cut down from the above. There is no `{host}` placeholder and no `sshHost`:
the owner types the host into the command. There is no `{target}`: the placeholders are exactly
`{desk}` and `{attach}`. There is no Open desk for This Mac's own sessions (its `available()` stays
`{ open: false }`, no template is stored under `local`, and Copy attach command stays there), and
no button in the Chats tab: it is on the session card, the Quiet row and the session panel of the
hub's page shown on the connecting Mac. The page names only `session`, any session id rather than
only a UUID, since cards also use keys such as `launch:<id>`; the refusal for another machine is
`not_on_hub`, and it passes when either machine is unknown. The command is stored per hub as
`deskCommand` in `remote-connect.json`, set from Settings → Use another Mac's Inbox, and stored only
after the native dialog's Save. Architecture notes: `docs/architecture/remote-inbox.md`, "Open
desk".)

### 3.5 Coming back by itself

The hub app opens at login, and its viewer reads `remote.json` at start and reopens the remote
entry. A `--bg` Serve configuration persists across a reboot and `tailscale down` and `up`. The
laptop follows §3.3's retry rules, and its secret survives restarts in the Keychain-backed store.

**(As built in PR 2e.)** When Tailscale is not running or cannot be read at the first check after
the app starts (the app opens before Tailscale is up), the watch still switches the entry off at
once, and `onStopped` says it will resume, so the notification can say paused, not stopped. Main
keeps the owner's intent (`wanted`, set by the switch, cleared by switching off, by the permissions
repair and by an identity stop) beside the digest, and while it holds and the file is off, the
watch tries to switch the entry back on: every 5 seconds for the first 2 minutes after the app
starts or after its own stop, then every minute. It does so only when, at that moment, nothing is
flagged, the file's watched fields are exactly those main itself wrote when it switched off (for
this viewer and port, with one login), this node has the stored host and login, and Serve's shape
is ok; it then writes `enabled: true` and nothing else, under the lock, after reading the file
again. A stop for Serve's shape (Funnel, another path, a TCP forward, a foreground session) resumes
once the shape is right again: the owner is usually not at this Mac, and an ad-hoc `tailscale
serve` run in a terminal must not cost them the Inbox until they are back. A stop for this node's
identity (another host or login, or a tagged node) never resumes: nothing is written, no device is
removed, and only the owner's switch turns it on again (which removes the devices if the host or
login still differs, as before), across restarts too. A file switched off or edited by anything
else is never switched back on, even after the owner reviews it; and a file switched on by
anything else while the owner's switch is off is switched off again (off means off). A stop within
10 minutes of a
resume backs off: the next try waits 1 minute, then 2, 4, 8, 16 and at most 30 minutes, and the
wait is back to normal once the entry stayed on for 10 minutes. The panel shows why it is not back
yet and when it tries next. These notices are raised on the hub; the next PRs must make a pause
visible from the connected Mac too.

**Still needs a person:** after the hub restarts, its user must log in before the app or tmux
runs, and with FileVault on macOS needs the password at boot. Agent sessions and their tmux
sessions do not survive a restart. Keeping the hub awake is a system setting the app never touches.

### 3.6 Safety

| Case | Result |
|---|---|
| Setting off, or file missing, unreadable, a symlink, not the user's, readable by others, or a newer schema | no second listener |
| No login header (tagged node, Funnel, local tool), or a login not in the list | 403 |
| The right login, with no device secret, a wrong one, a removed device's, or a made-up one sent straight to the loopback port with a forged login | 403 at the device step |
| A wrong `Host` (rebinding, a direct `127.0.0.1:4320` request); a cross-origin POST; `Sec-Fetch-Site: same-site` or `cross-site` | 403 |
| `%`, `\`, `//`, dot segments or a trailing `/` on an `/api/` path (`/%61pi/setup`); `HEAD` on a refused route | 403 |
| `/api/owner`, `/api/setup`, any launch route, `/api/chats/copilot/:id` | 403 |
| A route added to `createViewer` later | 403 until classified (a test fails until then) |
| Pairing: no code pending, a code reused, expired, or after 5 wrong tries; more than 10 tries a minute | 403 |
| Pairing: a malformed body; a pairing request with a query, a trailing slash or another method; the file not private, off, a newer schema or full (16 devices) when the write is due | 403, the same bare one; the code stays void once matched |
| Pairing code asked for without the owner token, or remotely | 403; and 409 while the entry is off. Any local process can read the token, so the token limits where the route exists, not who on the hub makes a code; `codeId` tells the app's code from another's |
| Serve has another path on the host, a raw TCP forward, or Funnel | main turns the entry off and notifies |
| `remote.json` changed outside the app, including while the app was closed (PR 2e) | native notification and a Settings flag |
| The watch switched the entry off and Tailscale or Serve's shape comes back | switched on again only on the file main itself switched off, with no flag, the same host and login, and Serve ok; never after an identity stop; backing off to 30 minutes when it flaps; otherwise it stays off and the panel says why |
| `remote.json` put back while the app was closed to a state main wrote before a change it flagged | flagged at the next start (the kept state says a review is due) |
| A connect address outside this tailnet, or not one of the owner's untagged nodes, or a changed node | refused |
| Invalid or self-signed certificate | refused by Node's `fetch` and by Chromium |
| The hub page calls a privileged bridge, or reads the device secret | absent in `remote-preload.cjs`; the header is added by main |
| The hub view redirects off the origin, or starts a download | redirect handed to `openWebLink`; download cancelled; bridge inert |
| Injected script in the hub page calls `openDesk` | needs focus and a fresh input event; one per 2 s, three a minute; only a listed desk on the hub's own machine |
| A checkout build and the installed app on one hub | only the viewer whose port matches `viewerPort` opens the entry |
| The loopback entry | `startLocalViewer`'s gate and headers unchanged; `/api/activity` and `/api/version` gain fields (PR 1); the loopback app gains `GET /api/remote-entry` and `POST /api/remote-entry/code` (PR 2a, 2b) |

## §4 Rollout: the owner's steps

1. Update the hub to the release, and install the same release on the laptop.
2. On the hub: Settings → "Let my other devices use this Inbox" → on. Run the one command shown,
   once, in Terminal. Press **Test**. Switch on Open Agent Inbox at login.
   **(As built in PR 2d:** Settings → Other devices → **Let my other Macs use this Inbox**. The
   command shows only when switching on was refused because Serve is not set up, so the order is:
   switch on, run the command it shows, switch on again.)
3. On the hub: **Add a device**. Leave the code on screen. **(As built:** **Add a Mac**; the code
   works once, for 10 minutes, and the panel shows the address beside it.)
4. On the laptop: Settings → "Use another Mac's Inbox". Enter `https://hub.example.ts.net`, a
   label and the code. **Connect**. Then set the SSH host and, if wanted, a template, and confirm
   the command in the dialog.
   **(As built in PR 3c:** the form asks only for the **Address** (`hub.example.ts.net`, with or
   without `https://`) and the **Code**, which the hub shows under Settings → Other devices → Add a
   Mac. After **Connect**, **Show its Inbox** puts the hub's Inbox on screen, with a strip above it
   naming it and **This Mac** to come back. The SSH host and the template are PR 4.)
5. Check `ssh -t <host> tmux ls` works from the laptop's Terminal. A non-interactive SSH shell
   often lacks Homebrew's `PATH`, so the template may need `/opt/homebrew/bin/tmux` or a shell
   function.
6. Advice, not required: a Tailscale access rule that lets only the owner's own devices reach the
   hub on port 443.

## §5 Build order

Each PR lands alone, with its tests, its docs and one `CHANGELOG.md` bullet. Everything is off
until the owner turns it on, so main is safe at every commit. A new
`docs/architecture/remote-inbox.md` with frontmatter (`paths: src/viewer-remote.ts,
electron/remote-*.cjs, electron/desk-open.cjs`) comes with PR 2a, and its row goes in `CLAUDE.md`.
`viewer-network.md` gains one paragraph pointing to it: "the tailnet entry is separate, binds
loopback too, and needs a paired device".

PR 2 is split because pairing roughly doubles it. PR 2a cannot be turned on by itself: with no
`devices` in the file every request is refused, so it is safe to merge alone.

| PR | Content | Tests |
|---|---|---|
| 0 | This spec | none |
| 1 | `src/session-place.ts` (`readPlace`, `readDesk`, `readRemoteSession`, patterns); `buildMcpServer`'s `place()` and `refreshPlace` timer; `ensureColumn` ×4, `ActivityUpdate`, `upsertActivityTxn`, `setActivityPlace`, `listActivity`, `Activity` in `src/store.ts`; `machine` in `/api/version`; `public/place.js`; card meta in `public/agents-home.js`; panel meta, Open in claude.ai and Copy attach command in `public/app.js`; `activity-and-live.md` | `test/session-place.test.ts` (each pattern, a leading `-`, a hostile tmux name, timeout, no `TMUX`; the live file: another pid's, a symlink, oversized, a bad id, none); `test/store.test.ts` (`machine`, `pane` kept on omission; `setActivityPlace` writes nulls and moves no stamp; the upsert never names `desk`); `test/live-tick.test.ts` unchanged and green; `test/mcp.integration.test.ts`; `test/place.test.ts` (URL only from a valid id; the quoted attach command); `test/dom/agents-home.test.ts`; `test/csp-source.test.ts` |
| 2a | `src/viewer-remote.ts` (`readRemoteSetting`, the setting cache, `remoteGate`, `REMOTE_ROUTES`, `startRemoteEntry` with `closeAllConnections`); `src/viewer-server.ts` (second `createViewer`, `GET /api/remote-entry`) | `test/viewer-remote.test.ts` (every gate step and order, header case, `:443`, Funnel header, device header absent, wrong, removed, timing-safe compare of all; `/%61pi/setup`, `%2e%2e`, `//`, `\`, trailing slash, `HEAD` on a refused route; no marker on 403; marker, CSP and framing on 200); `test/remote-routes.test.ts` (every route in `createViewer`'s `app.routes` classified; `/api/owner` absent on `remoteApp`); `test/remote-setting.test.ts` (symlink, other owner, mode `0644`, size, newer schema, bad device dropped, port mismatch, re-read on change, close on off) |
| 2b | **(As built, viewer process only:** pairing in a new `src/remote-pair.ts`, wired into `src/viewer-remote.ts`'s gate and `src/viewer-server.ts`; `test/remote-pair.test.ts`. Everything after `POST /api/remote-entry/code` in this row moves to the next PR, 2c. **PR 2c as built:** logic and tests only, `electron/remote-entry.cjs` and `electron/remote-tailscale.cjs` (settings writes, `tailscaleCli`, `tailnetSelf`, `serveState`, the 60-second check, `selfTest`, the outside-change watch), with `test/serve-state.test.ts` and `test/remote-entry-settings.test.ts`; IPC, notifications, the preload bridge, the Settings section and the login item move to the PR after it.) Pairing in `src/viewer-remote.ts` (`POST /api/remote/pair`, the code, rate limit, device write under the lock); `POST /api/remote-entry/code`; `electron/remote-entry.cjs` (settings writes, `tailscaleCli`, `tailnetSelf`, `serveState`, the 60-second check, `selfTest`, the outside-change watch); IPC and notifications in `electron/main.cjs`; `agentInboxRemoteEntry` in `setup-preload.cjs`; the Settings section (`public/remote-settings.js`, `public/app.js`) | `test/remote-pair.test.ts` (code once, expired, five wrong tries, rate limit, no code pending, secret answered once, only the hash stored); `test/serve-state.test.ts` (fixtures: the one good shape; a second path; a TCP forward; Funnel; another port; malformed JSON; one failed read retried); `test/remote-entry-settings.test.ts` (writes, outside change flagged, an expected pairing notified); `test/dom/settings-remote.test.ts` |
| 3 | `electron/remote-connect.cjs` (settings, `validateHubOrigin` with the tailnet and peer checks, pairing, `safeStorage`, `hubFetch`, `probeHub`, backoff); `electron/remote-preload.cjs`; `electron/remote-offline.html`; the view, header injection, navigation, redirect, download and permission handlers, menu items and `powerMonitor` in `electron/main.cjs`; `agentInboxConnect` and local `agentInboxDesk` in `setup-preload.cjs`; connect settings and the banner in `public/app.js` | `test/remote-connect.test.ts` (origin rules, outside the tailnet, a tagged or another user's peer, a changed node, marker required, secret never stored in clear, backoff 2→60 s, resume and online triggers, reload only on version change, refused state); `test/remote-preload.test.ts` (one object, exact members); `test/main-source.test.ts` (the view never gets the install binding; the header handler filters on the hub origin); `test/dom/connect-banner.test.ts` |
| 4 | `createAttentionWatch` in `electron/main.cjs`; `electron/desk-open.cjs` (`fillTemplate`, `deskScript`, `openDesk`, the confirmation dialog); `writeChatScript` generalised; Open desk in `public/place.js`, `public/agents-home.js`, `public/app.js`, `public/chats-view.js` | `test/reply-watch.test.ts` (posts to the hub base with a trailing slash, its Origin and the device header); `test/attention-watch.test.ts` (badge sum, per-source `known`, wake adapter local only); `test/desk-open.test.ts` (each placeholder's quoting, parsed back by `sh` and by a second `sh -c` for `{attach}`; unknown placeholder refused; `sshHost` with a leading `-` refused; no save without the dialog; source by sender; `not_on_hub`, `not_here`; gesture and rate limits); `test/badge.test.ts` still green; `test/dom/chats-view.test.ts` |

## §6 Tests that hold across PRs

- `startLocalViewer`'s gate and headers are byte-identical to the build before PR 2a. The loopback
  app's responses change only where §3.6's last row says.
- No remote response carries `x-agent-inbox-local-boundary`, no route serves the owner token to the
  remote app, and no page-visible value or log line holds a device secret.
- Nothing in the stdio MCP import graph imports `viewer-remote.ts` or any network module
  (the existing graph test gains the file).
- Fixtures are synthetic: `hub.example.ts.net`, `owner@example.com`, `laptop`.

## §7 Proof

Beside the tests, before PR 2b, PR 3 and PR 4 merge:

1. **On the hub, the gate.** A dev copy of the app runs on a scratch database (`AGENT_INBOX_DB`),
   so its `remote.json` is the scratch hub's, with the remote entry on (checkout port 4393) and one
   device paired. With `curl` straight to `127.0.0.1:4393`, each of these is a 403: no login, a
   wrong login, a wrong `Host`; the right login with no secret, a wrong secret, or a removed
   device's; a forged login with a made-up secret; `/%61pi/setup`, `/api//items`,
   `/static/../api/setup` and `HEAD /api/setup` with a valid secret; a POST with
   `Origin: https://evil.example` or `Sec-Fetch-Site: cross-site`; and a pairing code used twice,
   after 10 minutes, or after five wrong tries. The right login, `Host` and secret answer 200
   with the marker.
2. **Over the tailnet.** The owner runs `tailscale serve --bg 4393` himself, and **Test** passes.
   From the laptop, `curl` with no secret gets 403 and the `device` count rises; from a tagged
   server, 403 and `login` rises. The owner adds a second Serve path on the same host; within a
   minute the entry turns off, a notification shows, and the panel shows the removal command.
3. **The connect flow.** First a second dev copy on the hub, with its own scratch profile, pairs
   and connects to the Serve address (it waits for the laptop if §9 item 3 says no login).
   **(As built in PR 3b,** `findHub` accepts this node's own name, read from `Self` under the same
   rules as a peer, so this half runs on the hub itself with nothing added to the peer list.) Then a
   laptop build: pairing; the page loads; an answer there wakes the hub's scratch session; a
   notification's button answers; restarting the hub app and ten minutes of laptop sleep both
   recover without a click; removing the device shows "no longer accepts this Mac"; and
   `openDesk` attaches the chosen terminal to the right tmux session.
4. Afterwards the owner turns the proof's Serve configuration off. The real switch is turned on
   only in §4.

## §8 What is not in this design

- Database sync; agents reporting to another machine's hub; a merged view over several hubs; an
  offline copy with an outbox; running `tailscale serve` or editing Tailscale settings for the
  owner; selecting a pane on attach; Resume in Terminal against a hub.
- **Phones and plain browsers.** A browser on the tailnet now gets 403, because it holds no device
  secret. A later design can pair a browser with a pairing page that sets the secret as a
  `Secure`, `HttpOnly`, `SameSite=Strict` cookie; the gate would then accept the header or the
  cookie. Phone notifications come after that.

## §9 What the build must settle

1. **Settled: the Remote Control id comes from the host's live file** (§3.1). Left to check: a
   session Remote Control itself started, whose live file reports the entrypoint `sdk-cli`.
2. **Settled: `tmux` is on the MCP server's `PATH` on the hub** (seven of seven servers). Keep the
   fixed-path fallback for other setups.
3. **Settled on 2026-11-17 (Tailscale 1.102.4, macOS): a request from the hub to its own Serve
   address carries its user's login**, with the same headers as one from another of the user's
   devices, so Test on the hub sees the `device` count rise. Run through the gate: 403, `device`.
4. **Partly settled: the Tailscale fields.** Observed on 1.102.4: `Self.DNSName` (with a trailing
   dot), `User[String(Self.UserID)].LoginName`, and a top-level `CertDomains` that lists the name
   when HTTPS certificates are on; the CLI was at `/usr/local/bin/tailscale`. Also observed on
   2026-11-17 after `tailscale serve --bg 4320`: `tailscale serve status --json` is exactly
   `{ "TCP": { "443": { "HTTPS": true } }, "Web": { "<host>:443": { "Handlers": { "/": { "Proxy":
   "http://127.0.0.1:4320" } } } } }`, with no `AllowFunnel`, `Foreground` or `Services` key, and
   `{}` with nothing configured; Serve forwards `Host` as the bare tailnet name and the request
   target unchanged, sets one `Tailscale-User-Login` after removing the client's, and sends none
   from a tagged node (docs/architecture/remote-inbox.md, "Checked against real Tailscale Serve").
   On a tailnet with 531 peers `tailscale status --json` was 822,251 bytes; with `--peers=false` it
   was 5,566 bytes and still held `BackendState`, `Self` and this node's `User` entry, with `Peer`
   empty. The app's own binary (`/Applications/Tailscale.app/Contents/MacOS/Tailscale`) answers
   `status --json` correctly when run directly from a shell, on a Mac with no command-line
   install. Run by an app opened from Finder it does not (found 2026-11-18, after 2.12.0): it
   needs `TAILSCALE_BE_CLI=1`, which every run now sets.
   Not observed: Funnel, a raw TCP forward, a second path or a services section in that output,
   a peer's `StableID` and `Tags`, and the exact removal command
   (`tailscale serve --https=443 off`, from Tailscale's documentation; `tailscale serve --help` on
   1.102 lists `--bg`, `--https`, `--http`, `--tcp`, `--tls-terminated-tcp`, `--set-path`,
   `--service`, `--accept-app-caps`, `--proxy-protocol`, `--tun`, `--yes`, `status` and `reset`).
   Also observed: a tagged node's `Self.UserID` still resolves to a placeholder user in `User`.
5. **App Nap.** The packaged app runs the viewer in its main process. If hours hidden slow the
   remote entry, hold `powerSaveBlocker.start('prevent-app-suspension')` while it is on.
6. **Login items.** Does `setLoginItemSettings` need approval in System Settings → Login Items?
7. **Shortcuts.** Which accelerators for This Mac and <label> are free of the page's own keys?
8. **Does the page cope with a 403 on `/api/setup`** in a browser (the empty Setup section)?
9. **Does `@hono/node-server` expose the raw request target** as `c.env.incoming.url` in the
   installed version, and does it normalise `..` before Hono sees the path? The path-form step
   needs the raw target; if it is not available, refuse any path where `new URL` normalisation
   would change it.
10. **A laptop build for the proof.** The laptop has no app today, so the laptop half of §7
    step 3 runs on the signed release, after the hub-only half has passed.
11. **`/api/version`'s `machine` and a session's `machine` can differ** when `AGENT_INBOX_MACHINE` is set only for terminals; PR 4's machine checks must allow for it.
12. **Settled in PR 2c: main and the viewer name the same `remote.json`:** main's `remoteFile()`
    uses the same rule (the folder of `AGENT_INBOX_DB`, else `~/.agent-inbox`), and a test compares
    it with `remoteDir()` over several environments.
