# Remote access through a relay

Agent Inbox can connect to a relay so that an assistant on the web (Claude on claude.ai, for
example, through a custom connector) can ask you questions in your Inbox and read your answers
later. The Inbox opens one outgoing WebSocket to the relay and keeps it open. Nothing on your Mac
accepts a connection from the internet, and the relay never reaches anything but the three
operations below.

Anyone can run a relay: this page is the whole protocol.

## Turning it on

Settings → Macs → **Remote access through a relay**, on the Mac that holds the Inbox (never from
another Mac's Inbox page):

1. Type the relay's address (`https://relay.example.com`) and press **Turn on**. The address must
   be https; only a build run from a checkout also takes `http://127.0.0.1:<port>` or
   `http://localhost:<port>`, for a relay under test on the same Mac.
2. Give the relay's owner **This Inbox's key** (Copy is beside it). The key is made the first time
   you press Turn on, so the row appears only once the relay is on, or after it was turned on since
   Agent Inbox started; with the relay off and not turned on since, there is no key row. The relay
   adds the key to its list; until then the block says the relay hasn't added this Inbox yet, and the
   Inbox asks again later.
3. Once it says **Connected.**, type a label (Claude by default) and press **Create connector key**.
   The address to use (`https://relay.example.com/mcp`), the key (`irk_…`) and its header value
   (`Bearer irk_…`) are shown once, each with Copy, until you press **Done**.
4. In claude.ai, go to Customize → Connectors → Add → Add custom connector and paste the address.
   - If the dialog asks for an API key sent as `Authorization: Bearer`, paste the key.
   - If it shows **Request headers** instead (open **Advanced** if you don't see them), add a header
     named `authorization` and paste the header value. claude.ai sends a header exactly as typed, so
     the value needs the `Bearer ` prefix.

   Then press **Done** in Settings, and the key is gone from the page. claude.ai can't change a
   connector's headers after it is added: to use a new key, remove the connector and add it again.
   A connector is turned on per chat, from the chat's **+** menu. See
   [Claude's guide to custom connectors](https://claude.com/docs/connectors/custom/add-unlisted).
5. **Remove** beside a connection removes all of its keys at once; the next call with one is refused.

If another Agent Inbox connects to the relay with the same key, the relay keeps the newer
connection, and this one says "Another connection replaced this one." and stays off until you turn
it on again.

## What it never exposes

- **The relay key.** An Ed25519 key pair made by the app. Its private half is kept only as Electron
  `safeStorage`'s encryption of it (the Keychain on macOS), in the app's data folder; there is no
  plain-text copy. Where `safeStorage` cannot encrypt, the feature says so and stays off. Agent Inbox
  touches `safeStorage` for the relay only while it is on or when you press Turn on: a launch with
  the relay off, and the Settings block, never reach the Keychain. Each
  connection signs a fresh challenge together with the relay's own address, so there is no bearer
  token to steal and no signature another relay could reuse.
- **Connector keys.** Made by the app, shown once, never stored by the Inbox. Only their SHA-256
  goes to the relay.
- **Everything else in the Inbox.** A relay connection runs only `ask`, `pending` and `resolve`, and
  only on its own items: they are filed in the reserved project `@relay` with the connection's id,
  and `pending` and `resolve` match on that id. A connection may have at most 50 asks waiting for
  an answer, and its calls are answered at most 30 a minute. Other sessions' MCP tools cannot read,
  answer or close these items (`pending` refuses `@relay`, and `answer` and `resolve` refuse an item
  that belongs to a relay connection). Like every other item, they are readable by any process on
  this Mac that can use the local viewer's API or open the Inbox's database.
- **Who can change it.** Only Electron main holds the key and the socket. Turning it on, creating
  a key and removing a connection go through owned IPC from this Mac's own Settings page, each
  with a fresh key press or click in that window (within 5 seconds, used up by the call). No HTTP
  route can create or remove a key, read the relay key or change the relay settings.
- **What the relay sends back.** Its status is shown as plain text of at most 200 characters, and
  every frame is checked; a malformed frame closes the socket and nothing is echoed. A socket that
  misses two pongs in a row is ended and made again.

**The limit, said plainly:** an agent that can drive your screen (computer use) can press a button
as you can. The press rule stops scripts and agents that use the app's tools and APIs, not one
that moves the mouse.

The app stores the relay's address and whether it is on in `relay-settings.json`, and the
encrypted key in `relay-key`, both in its data folder.

## Protocol v1: Inbox and relay

A WebSocket at `wss://<relay>/connect`. Text frames carry JSON objects of at most 64 KiB, except
the keepalive strings. Either side closes with 1008 on a malformed frame and never echoes input.

The upgrade request carries the Inbox's public key in the header
`X-Agent-Inbox-Key: <raw 32-byte Ed25519 public key, base64url>`. A relay answers HTTP 400 before
upgrading when it is missing or malformed.

1. The relay sends `{"t":"challenge","v":1,"nonce":"<32 random bytes, base64url>"}`.
2. Within 10 seconds the Inbox sends
   `{"t":"hello","v":1,"key":"<the same public key>","sig":"<signature>","app":"<x.y.z>"}`, where
   the signature is Ed25519 over the UTF-8 bytes of `agent-inbox-relay-v1:<relay origin>:<nonce>`,
   base64url. `<relay origin>` is the origin of the address the Inbox dialed, as
   `new URL(address).origin` gives it: scheme, host, and port when it is not the default, with no
   trailing slash (`https://relay.example.com`). A relay checks the signature against its own
   configured origin, never one taken from the request, so a signature made for one relay is no good
   at another. A missing or late hello, a bad signature, or a `key` that differs from the header,
   closes with 4001. After its hello the Inbox sends nothing but `ping` until the welcome arrives,
   and a relay sends no welcome until it has checked a hello.
3. The relay checks the signature, finds the account by public key and sends
   `{"t":"welcome","v":1,"inbox":"<account id or null>","entitled":<bool>,"status":"<plain text, at most 200 characters>","retry_after":<seconds or 0>,"connections":[{"id":"<conn id>","label":"<label>","keys":<n>}]}`.
   - A key the relay does not know: `inbox` is null, then close 4003.
   - An Inbox the relay does not serve: `entitled` is false, then close 4002.
   The Inbox waits `retry_after` seconds before it connects again after either.
4. Calls, relay to Inbox: `{"t":"call","id":"<uuid>","conn":"<conn id>","tool":"ask"|"pending"|"resolve","args":{…}}`.
   The Inbox answers `{"t":"result","id":"<same>","ok":true,"data":{…}}` or
   `{"t":"result","id":"<same>","ok":false,"error":"<reason word>"}`. The relay waits 10 seconds.
5. Connector keys, Inbox to relay:
   `{"t":"key_add","req":"<uuid>","conn":"<conn id>","label":"<1 to 60 characters>","hash":"<SHA-256 hex of the whole key>"}`
   and `{"t":"key_remove","req":"<uuid>","conn":"<conn id>"}` (every key of that connection). The
   relay answers `{"t":"ack","req":"<same>","ok":<bool>,"error":"<reason word, when not ok>"}`.
   Connection ids are made by the Inbox: `c_` followed by 16 random bytes in hex. At most 10
   connections, and 3 keys per connection, per Inbox.
6. A newer authenticated connection for the same Inbox makes the relay send `{"t":"replaced"}` to
   the older one and close it with 4000.
7. Keepalive: the Inbox sends the text `ping` every 30 seconds and the relay answers `pong`.

The Inbox reconnects after a lost connection with backoff: 1 second, doubling, up to 5 minutes,
with jitter.

## Protocol v1: the MCP endpoint (relay)

`POST https://<relay>/mcp` with `Authorization: Bearer irk_<key>`, where a key is `irk_` followed by
32 random bytes in base64url without padding. The relay hashes the whole string (SHA-256 hex),
finds its connection and Inbox, checks that it serves that Inbox and that it is within its limits,
then handles JSON-RPC (one message or a batch, a body of at most 64 KiB):

- `initialize`: the client's `protocolVersion` if it is `2025-11-25`, `2025-06-18` or `2025-03-26`,
  else `2025-06-18`; `capabilities: { tools: {} }`; `serverInfo: { name: "agent-inbox-relay", version }`;
  and short `instructions` saying the tools post questions to the person's Agent Inbox and read their
  answers later.
- `notifications/*`: 202 with no body. `ping`: `{}`. `tools/list`: the three tools below.
- `tools/call`: passed to the Inbox. The result is `content: [{ type: "text", text: <JSON of data> }]`
  with `structuredContent: data`. A failure is `isError: true` with one plain sentence: the Inbox is
  offline, it did not answer in time, the relay does not serve it, or it refused the request (with
  its reason word).
- `GET`, `DELETE` and other methods: 405. No key or an unknown one: 401 with
  `WWW-Authenticate: Bearer` and no detail. There are no sessions.

The tools, checked cheaply by the relay and fully by the Inbox:

| Tool | Input | Output |
|---|---|---|
| `ask` | `title` 1 to 120 characters; `detail` at most 240; `options`, optional, 2 to 4 of `{ label 1 to 60, detail at most 200 }`; `context` at most 4000, optional; `project`, the project, channel or workspace the session works in (see below) | `{ id }`, with a `note` when the ask named no usable project; refused with `too_many` while the connection has 50 unanswered asks |
| `pending` | `{}` | `{ answers: [{ id, title, answer, answered_at, note?, kind?, project? }], open }`: the connection's answered, unresolved items, oldest first, at most 50 and at most what fits one frame; `title` is the title as the Inbox stored it; `answer` and `note` at most 2000 characters each; `kind` is `clarify` (the person asks to clarify the question) or `decline` (they declined it), and absent for a plain answer; `project` is the ask's project, absent when it gave none; `open` counts its unanswered items |
| `resolve` | `id`; `outcome` at most 240, optional | `{ ok: true }`, for the connection's own items only |

An ask's `project` is a short name for the project, channel or workspace the session works in, the
same for every ask from one conversation. After NFC normalising and trimming it is 1 to 40
characters, starts with a letter or digit, and holds only letters, digits, spaces and
`. _ - & + ' # ( )`; the Inbox refuses anything else (another type, a longer name, other characters)
with `bad_request`, and a blank one counts as none.

The relay's tool list asks for `project` with every ask, because a session that sees an optional
field leaves it out. The relay itself never refuses an ask over it, so a label cannot cost the
person a question: an ask with no project is passed on as it is, and one whose project the Inbox
would refuse is passed on without it. In both cases the answer carries a fixed `note` beside the
`id`, saying the question was posted and what to pass next time. The note never repeats the value
sent, and an answer that already has a `note` from the Inbox is passed on unchanged.

The item is still filed in `@relay`, and nothing
about who may read, answer or close it changes: the name is kept beside it for display, search and
the connection's own `pending`. The Inbox shows `@relay` as "Duet", and a question with a project as
"garden · Duet", with a small chip saying "garden" on its row. A title that starts with the project's
name followed by `:`, `–`, `—` or `|` (any case, spaces allowed around it), or by a `-` with a space
beside it, is stored without that start, so the name is not shown twice: "garden: Water the beds?" is
stored as "Water the beds?". A `-` inside a word is not a separator ("garden-party" keeps its title),
and a title that would be left empty is kept as sent.

The Inbox refuses anything else with a reason word: `bad_request` (a field out of its limits, an
unknown field, a control character in a one-line field), `bad_connection`, `unknown_connection`,
`unknown_tool`, `too_many`, `busy` (more than 30 calls a minute from one connection), `not_found` (also for another connection's item), `not_open`, `unavailable` or
`failed`.

## Where the code is

- `electron/relay-client.cjs`: the key, the settings, the client and the owned IPC channels.
- `src/relay-ops.ts`: the three operations and their field checks, run by Electron main on its own
  connection to the Inbox's database (it loads where the viewer runs inside the app, as in the
  packaged app; a checkout started with `npm run electron` runs the viewer under Node and shows the
  feature as not available in this build).
- `public/relay-settings.js`: the Settings block.
