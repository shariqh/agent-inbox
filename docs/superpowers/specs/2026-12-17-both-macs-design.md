# All: one Inbox for the Mac you sit at and the Macs it connects to

Status: approved on 2026-12-19 from pictures (the All view, no strip title, offline in two steps); release 1 is being built.

## In short

When a laptop shows another Mac's Inbox, the laptop's own Inbox disappears: its chats, questions and plans are only one click away, but never on screen with the other Mac's. Notifications and the Dock badge already count both. This adds a third choice beside **This Mac** and the other Mac's name: **All**.

- **One click.** The strip at the top and the View menu offer This Mac, studio and All. The app remembers the choice.
- **Every tab.** Home, Plans, Find (with its chats), Agent cards and the usage figures show both Macs. Each card, chat, plan and agent says which Mac it is on.
- **Answer anything from either Mac.** An answer, a note, a snooze or "I've done my part" goes to the Mac that holds the card.
- **What only one Mac can do stays there.** Starting or resuming a chat, approving a session that this app drives, and changing another Mac's agents or settings happen on that Mac. Their cards say "on studio" and offer **Show studio**.
- **If the other Mac drops off,** its cards stay, greyed and marked with when they were last read, so nothing you are typing is lost. They stop counting in the badges at once, as the Dock does today. After 10 minutes they leave and a line says the Mac can't be reached.
- **Nothing new is exposed.** The laptop reads the other Mac through the pairing it already has. No new address, no new key, nothing on the internet.

It comes in three releases: Home, Plans and Find's history first; then chats, usage and files; then Agent cards and Settings.

The rest of this page is for whoever builds it. It calls the Mac the person sits at **the laptop**, and the Mac it is paired to **the hub** (studio in the examples). Both run the same release of Agent Inbox.

## Why

The owner works from the laptop while the hub runs most agents. The laptop still runs some chats of its own (Copilot app sessions, for example), and while it shows the hub those chats, their questions and their plans are hidden. Switching back and forth to check both is the problem; the owner asked for "a clickable option to merge or have a unified view" and chose "everything, every tab" over a smaller view.

## What it must do

1. Offer **All** wherever the laptop offers This Mac and the hub today: the strip, the View menu and Settings → Macs. Remember it across restarts like the hub choice (#635).
2. In the All view, every tab lists both Macs' records, merged and sorted as one list, with a Mac label on each record that came from the hub, and on the laptop's records too wherever a hub record with the same name sits beside it.
3. Every action on a record goes to the Mac that holds it.
4. Actions that can only run on one Mac are not offered on the other Mac's records. The record says where it can be done and offers to switch the window to that Mac.
5. The Dock badge, notifications and the title badge keep counting each record once.
6. When the hub is slow, offline or refused, the laptop's own records are never delayed, hidden or blanked.

## What it must not do

- Copy one Mac's records into the other Mac's database. Each record stays where it was made.
- Give any page the pairing secret, or let the viewer process ask the hub for anything outside a fixed list.
- Let a hub record reach a laptop bridge (open a file, resume a terminal, approve a launch, change an agent) with an argument the hub chose.
- Change how the hub view, the hub's own screen, or a guest's pairing work today.
- Add a Mac filter or new controls to the project rail or Find in the first release (the label on each record is enough; revisit after use).

## Ways to build it

1. **The laptop's viewer merges (chosen).** The laptop's own Inbox server reads the hub through main and serves merged lists on new routes the page uses only in the All view. The page changes little: it reads the same shapes, with a Mac label and routed writes. One place handles caching, offline and version checks.
2. **The laptop's page merges.** Every tab's page code reads two sources and merges. The result looks the same, but each tab needs its own merge, cache and offline handling, and the page's one-server rules (one boot id per tick, caches keyed by URL) would all need rework.
3. **The laptop sends everything to the hub.** The laptop's agents write to the hub and the laptop just shows the hub. Simpler screens, and the hub's own screen would show the laptop's work too. But nothing is saved while the hub is off, chats would have to be copied over, and it is a permanent setting, not a click. The shared-project design rejected the same shape for the same reasons.

## What the person sees

### The choice

The strip in hub view reads `Showing studio's Inbox · This Mac`. It becomes a switch, **This Mac · studio · All**, with the current one pressed, and loses its title text in every view: the pressed choice already says whose Inbox is on screen. In the All view the strip does not cover the page (the page is live, not hidden under the hub view): it is a slim bar above the top bar, takes the same 36 px, and does not make the page inert or catch keys. It also carries the hub's state word when it is not online (`checking`, `offline since 9:42`, `needs update`).

2026-12-21, after the owner tried 3.13.0: the strip also shows while This Mac is on screen, as a bar like All's with This Mac pressed, whenever another Mac is connected (not when it has refused this Mac).

The View menu becomes a radio group of three. Settings → Macs, under "Use another Mac's Inbox", gets **Show all Inboxes** beside **Show its Inbox**.

All is offered only when the laptop is paired as the owner's own Mac (not as a guest), the app runs its own viewer in-process (not a development spawn and not a reused viewer that was already running), and the hub serves the routes the All view reads (see Version floor). Otherwise the choice shows disabled with the reason in its tooltip and in Settings → Macs.

### Labels

A record from the hub carries a small chip with the hub's label (`studio`). A laptop record carries `This Mac` only where it needs telling apart: in a group or list that also holds hub records with the same project, plan title, agent name or chat title. Find searches the Mac label.

### Each tab

| Tab | In the All view |
|---|---|
| Home | Needs you, Working, Quiet, Plans in progress, Just landed and the activity ribbon list both Macs. One project name is one group. Each card says its Mac. |
| Home's activity card | Agent time and tokens added up across both Macs, per project and tool. |
| Plans | Every Mac's plans. Two plans with the same project and title stay two rows, each with its Mac. Archive works per plan; "Archive all" reports per Mac. |
| Find | Every Mac's history and plans (release 1) and chats (release 2; until then the Chats chip says "Chats on this Mac"). A query says "not searched on studio" if the hub could not be read. |
| Chats (in Find) | Every Mac's chats, newest first, each with a Mac fact. Resume and Continue here only on This Mac's chats; a hub chat offers **Copy resume** worded "run on studio". |
| Usage panel | One block per Mac, each saying its Mac. Not summed: "today" starts at each Mac's own midnight. |
| Agent cards | One section per Mac. The hub's section is read-only with "Change this on studio" and **Show studio**. |
| Settings | Each group that belongs to one Mac says so ("This Mac"). Google Drive shows both Macs' blocks. Help → Logs and What agents are told say "This Mac". |

### What stays on one Mac

| Action | On a hub record in the All view |
|---|---|
| Approve or deny a session this app drives (the `@sessions` asks) | Shown without buttons: "Answer on studio" and **Show studio**. |
| Start, resume, park, stop or interrupt a driven session; New session | Only for This Mac. Hub sessions show as ordinary session cards. |
| Resume or Continue here on a chat | Only for This Mac's chats. |
| Open desk | On hub session cards, as in the hub view today (release 2). |
| Open a file a card names | Opens a copy fetched from the hub, as in the hub view today (release 2). |
| Turn on, change, turn off or remove an agent; model servers | Read-only for the hub's agents. Changing them from the laptop is a separate security decision (settings redesign, decision R) and is not part of this. |
| Agents setup, hooks, Start sessions, sharing, relay, updates | This Mac only, labelled. |

### When the hub drops off

- **Checking** (the pairing is re-checking the address): the last hub data stays on screen, greyed like Offline but without the timer; the strip says `checking`.
- **Offline**: the hub's records stay, greyed, with "last read 9:42". Their buttons are disabled with the reason; drafts stay. Greyed records are not counted in Needs you's count, the rail badges or the title badge, so the title badge still equals the Dock badge (which already drops the hub to 0 whenever it is not online). After 10 minutes they are removed and a quiet line above Needs you says "studio can't be reached since 9:42".
- **Refused** (pairing removed or replaced): the hub's records go at once; the strip offers This Mac only.
- **Needs update** (the hub runs an older release): the All view shows the laptop only and the strip says `studio needs update`, with the existing Update button in Settings → Macs.

### More than two Macs

Today a Mac connects to one other Mac: connecting a second replaces the first (`hub_exists` in `electron/remote-connect-rules.cjs`). So in these releases All means This Mac plus that one Mac. The name and the build are made for more: every merged record carries its own Mac's id, each Mac has its own chip, state and version floor, and the merged routes take the list of connected Macs rather than one hub. When connecting to several Macs exists, All covers them all and the switch gains one segment per Mac. Connecting to several Macs (pairing, the hub view, the watches and Settings → Macs for more than one) is its own piece of work, not part of these releases.

## How it works

### The channel: main reads the hub for the viewer

The pairing secret lives only in main (Keychain, `electron/remote-connect.cjs`). The packaged app runs the viewer in main's process, so main hands the viewer a holder object before the import, the way it hands over `VAULT_KEY` (`electron/shared-vault.cjs`). Main deletes the global right after the import (`electron/main.cjs` near the viewer import) and the viewer reads the hand-over once at load (`src/viewer-server.ts`), so the viewer must keep a reference to the holder object itself; main fills in its two functions once the connection is up:

- `read({ route, query, ifNoneMatch })`: a GET of one route from a compiled table.
- `act({ route, params, body })`: a POST of one route from the same table.

Main checks, in order, each with its own reason word: the route and its parameters match the table (the viewer never supplies a URL or header); the connection is the owner's (not a guest's) and online; the hub's version is at or above the floor; the in-flight limit. It then calls `hubFetch`, which adds the device header as today. The table lists only routes already on the hub's `REMOTE_ROUTES`, so the hub's gate stays the authority. A development-spawned viewer and a reused viewer that was already running get no holder, and the status route says the All view is not available there.

The limits are new, not `hub-shared.cjs`'s (one in flight, 60 a minute, 256 KB, all too tight for list reads): at most 6 hub reads in flight, a 4.5 s deadline per read (11 s for `/api/usage`, which can wait up to 10 s on the hub for a count), bodies up to 8 MB.

### The routes: merge on request, never by default

The merged lists live on new loopback-only routes, `/api/all/<path>`, registered in `src/viewer-server.ts` beside `/api/remote-entry` (never in `createViewer`, so the hub's remote entry can never serve them) and behind the page-only gate secret (the `SHARED_GATE` pattern). Every existing route is unchanged, so main's Dock and notification watches keep reading the laptop's own data and keep adding the hub's once (`electron/attention-watch.cjs` `badgeTotal`). The page uses `/api/all/...` only in the All view.

Merged routes, one per page read: items, items/history, boards (the plans reader's fallback), boards/tags, boards/plans (`?ids=`), boards/archived, boards/archived/summary, boards/archived/plans (`?ids=`, read every tick while a plan lingers), activity, activity/history, projects/closed, links, issues, messages, chats, usage, mesh/agents, mesh/runs, shared-location and shared-location/files. Plus `GET /api/all/status`, answered from memory (no hub read): the hub's id, label, state, version, clock offset and whether the All view is available and why not.

`/api/version` is not merged: it decides whether the page is an owner's or a guest's.

### Ids and routing writes

The merger prefixes every hub id with the hub's 8-hex connection id: `<hub8>_<id>` on item, board, row, session, message, plan-run, mesh and file ids, and every nested field that holds one (`parent_session`, children, row session). The laptop's ids are untouched, so drafts, pins, `#item/<id>` links and notification landings keep working for them. Every merged record also gets `mac: 'this' | '<hub8>'`.

Write routes in the All view go to `/api/all/<same path>`. The viewer reads the prefix: no prefix runs the local handler; a prefix strips it and calls `act` for the hub. Integer ids that are never sent back (activity span ids) are left alone.

Project close and reopen carry only a name, which is the same on both Macs. In the All view, Close project and Reopen project write to both Macs, so one name has one state: the hub first, then the laptop. While the hub is not online the action is refused ("studio can't be reached; try again"), and if the hub write fails nothing is written on the laptop, so a project is never left half closed by this action. A project already closed on one Mac only is left as it is. Display uses each Mac's own closed set, record by record, so the title badge always equals the Dock badge.

Hub writes are not retried after a network error, except reply, which already has replay protection (`item_reply_intents`). A write that may or may not have landed shows as "not sent" with the draft kept.

### The page's one-server rules

- **Boot id.** Merged routes carry the laptop viewer's own `x-inbox-boot`; the hub's is never passed through. A hub restart is noticed by the viewer, which drops its hub cache.
- **Conditional reads.** The merged ETag is a hash of the laptop's tag, the hub's tag, the hub id, its state word and a schema number, so going offline changes the bytes. The viewer keeps one cache entry per hub URL and sends `If-None-Match`, so most hub reads are 304s.
- **Validation.** The hub half is validated before merging; a hub body that fails is dropped as "unreadable" for that half only.
- **Timing.** The page still polls every 3 s. A merged route never waits for the hub once it has a hub body: it answers at once with the laptop's half and the last hub body, and starts a background refresh of that hub route if none is running; the next tick picks up the refreshed body (its ETag changes). Only the first read after All is chosen, with no hub body yet, waits for the hub, up to the deadline. So a slow link never slows the laptop's half, and the plans reader's two reads in a row cost nothing extra.

### Version floor

Each merged route has a floor: the first hub release that serves it on `REMOTE_ROUTES` (taken from git history and pinned by a test). Release 1 reads only routes that 3.11 hubs already serve, so it works against a hub that has not updated. A later feature that needs something new on the hub (release 2's `end_ms` on `/api/usage`) has its own floor; below it, that one feature degrades (Home's card shows the laptop's figures with "studio: update to add its figures") and the rest of the All view keeps working. Below the floor of release 1's routes, the All view is not offered and the strip says `studio needs update`. The floor exists because a hub missing a route answers a bare 403, which reads like a removed pairing.

### Usage figures

Home's activity card sums both Macs per project, tool and time bucket. The hub's `/api/usage` gains an optional `end_ms` so both Macs answer on the same grid (an additive query on a route already allowed). The usage panel shows one block per Mac and does not sum.

### Security

Hub text now appears in the laptop's own page, which holds bridges the sealed hub view never had. Rules:

1. Hub fields are drawn with `textContent` only, as all agent text already is.
2. No bridge call takes an argument from a hub record. Bridges that open files, resume terminals, approve launches or change agents refuse records whose `mac` is not `this`, in the page and again in main.
3. Paths and commands on hub records are shown as text that names the hub.
4. The channel's route table is tested against `REMOTE_ROUTES`: nothing outside it, and nothing the hub refuses.

The viewer runs in main's process, so the secret is kept from the viewer by code discipline (a narrow closure, no URL, no header), not by a process boundary. This is the same trust the viewer already has for the Drive vault key.

### Notifications

Both watches stay as they are. A click on a hub notification while in the All view lands in the merged page (`#item/<hub8>_<id>`), not in the hub view.

## Releases

1. **Home, Plans and Find's history**: the choice and its memory, the channel, the status route, merged items, boards, activity, history, archive, closed projects, links, issues and messages, routed writes, labels, offline and version handling, the strip, the View menu and Settings → Macs.
2. **Chats, usage and files**: merged chats with per-Mac actions, Home's summed usage (with `end_ms` on the hub), the per-Mac usage panel, Open desk and opening card files from the combined page.
3. **Agent cards and Settings**: one section per Mac, read-only for the hub, and the "This Mac" labels across Settings and Help.

Each release is review-first: the owner sees pictures of its screens, light and dark, before the build is cut.

## Calls made in this design (the owner can change any)

- Close and reopen project in the All view change both Macs.
- A dropped hub's cards stay greyed for 10 minutes, then leave.
- The All view is not offered on a guest pairing.
- Driven-session approvals from the hub show without buttons, with "Answer on studio".
- Messages to the hub's sessions are allowed, as they already are from the hub view.
- Agent cards in the All view are read-only for the hub; changing the hub's agents from the laptop waits for decision R.
- No Mac filter in the first release; Find searches the Mac label.
- Greyed hub records do not count in badges; close and reopen are refused while the hub is unreachable.
- Release 1 works with a hub that has not updated; later features have their own floors and degrade alone.
- The usage panel shows one block per Mac; Home's card sums.

## Tests and proof

- `test/remote-routes.test.ts` classifies every `/api/all/*` route as loopback-only.
- A unit test holds the channel's route table to `REMOTE_ROUTES` and refuses anything else, guest pairings, an offline hub and a hub below the floor.
- Merge tests per route: prefixing (including nested ids), sorting across Macs, same-name plans kept apart, per-record closure equal to the Dock badge, ETag changing with the hub's state, the hub half dropped on a bad body without touching the laptop's half.
- Write-routing tests: a prefixed id reaches the hub with the prefix stripped; an unprefixed id never does; close and reopen reach both.
- Page tests (DOM harness) for labels, disabled hub-only actions, the stale grey state and the strip's three-way choice with real input events.
- Real-app proof on two Macs: answer a hub question and a laptop question from the All view, unplug the hub's network and watch the grey state and its 10-minute exit, and check the Dock badge never double counts.

## Left to the builder

Module and route names, the exact stale and deadline numbers within the bounds above, the chip's look (within the app's tokens), and how the strip's three-way control is drawn, all subject to the pictures the owner approves.
