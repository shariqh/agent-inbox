# All: one Inbox for the Mac you sit at and the Macs it connects to

Status: approved on 2026-12-19 from pictures (the All view, no strip title, offline in two steps); release 1 shipped in 3.13.0 and 3.13.1. Release 2's screens approved on 2026-12-22 from seven pictures (A to G below), with security rule 2 narrowed for Open desk and files; release 2 is being planned.

## In short

When a laptop shows another Mac's Inbox, the laptop's own Inbox disappears: its chats, questions and plans are only one click away, but never on screen with the other Mac's. Notifications and the Dock badge already count both. This adds a third choice beside **This Mac** and the other Mac's name: **All**.

- **One click.** The strip at the top and the View menu offer This Mac, studio and All. The app remembers the choice.
- **Every tab.** Home, Plans, Find (with its chats), Agent cards and the usage figures show both Macs. Each card, chat, plan and agent says which Mac it is on.
- **Answer anything from either Mac.** An answer, a note, a snooze or "I've done my part" goes to the Mac that holds the card.
- **What only one Mac can do stays there.** Starting or resuming a chat, approving a session that this app drives, and changing another Mac's agents or settings happen on that Mac. Their cards say "on studio" and offer **Show studio**.
- **If the other Mac drops off,** its cards stay, greyed and marked with when they were last read, so nothing you are typing is lost. They stop counting in the badges at once, as the Dock does today. After 10 minutes they leave and a line says the Mac can't be reached.
- **Nothing new is exposed.** The laptop reads the other Mac through the pairing it already has. No new address, no new key, nothing on the internet.

It comes in three releases: Home, Plans and Find's history first; then chats, usage and files; then Agent cards and Settings.

The rest of this page is for whoever builds it. It calls the Mac the person sits at **the laptop**, and the Mac it is paired to **the hub** (studio in the examples). The window that shows only the hub's own Inbox (the choice studio) is **the hub view**. Both run the same release of Agent Inbox.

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
- Let a hub record reach a laptop bridge (open a file, resume a terminal, approve a launch, change an agent) with an argument the hub chose. Release 2 narrows this for exactly two actions, Open desk and opening a card's file (Security, rule 2).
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
| Home's activity card | Agent time and tokens added up across both Macs, per project and tool (picture D); the sum's hover text splits the tokens per Mac. Tokens are added only when both Macs can give figures for the same window; while studio cannot, the card keeps This Mac's tokens and one line says "studio: update to add its figures" (picture E). See Usage figures. |
| Plans | Every Mac's plans. Two plans with the same project and title stay two rows, each with its Mac. Archive works per plan; "Archive all" reports per Mac. |
| Find | Every Mac's history and plans (release 1) and chats (release 2; until then the Chats chip says "Chats on this Mac"). A query says "not searched on studio" if the hub could not be read. |
| Chats (in Find) | Every Mac's chats in one list, newest first (picture A). Chips follow the labels rule: `studio` on every studio chat, `This Mac` only where a title clashes. A title clashes when the two rows show exactly the same title text (case counts); a chat with no title never clashes. The chip at the head reads "Chats". Resume and Continue here only on This Mac's chats; a studio chat offers **Copy resume**, whose hover text is exactly the command on its first line, then "Run on studio.", then the page's own live warning for a live chat. Opened, a studio chat adds the fact "Mac: studio" after Tool, its folder reads `~/garden (on studio)`, and its actions are Copy resume and Jump to session only (picture B). |
| Usage panel | One block per Mac, "Usage on this Mac" first, then "Usage on studio", each with its own read time and one Refresh for both (picture C). Not summed: "today" starts at each Mac's own midnight. |
| Agent cards | One section per Mac. The hub's section is read-only with "Change this on studio" and **Show studio**. |
| Settings | Each group that belongs to one Mac says so ("This Mac"). Google Drive shows both Macs' blocks. Help → Logs and What agents are told say "This Mac". |

In the chats list, a folder is shortened to `~` per Mac: the rule that infers a home folder (`inferHome`, used by `public/chats-view.js` and `public/find.js`) runs over each Mac's chats on their own, so two Macs with the same user name never make a studio folder read as This Mac's, and a studio folder always ends "(on studio)". Show all's hidden count adds both Macs' counts, and the list says it was cut when either Mac's was. The merged chats body keeps the laptop's shape: `chats` newest first across Macs, each field of `counts` added, `truncated` true when either Mac's is, and `retention.claudeDays` This Mac's, because the foot's sentence is about Claude Code on this Mac. While studio is checking or offline its chats follow release 1's grey rule (greyed with "last read", Copy resume disabled with the reason, gone after 10 minutes). In All the list's project column takes the chip width (`--find-project-mac`), so the slot never covers a chip; picture A measured no overlap at 1440 and 1280 px.

### What stays on one Mac

| Action | On a hub record in the All view |
|---|---|
| Approve or deny a session this app drives (the `@sessions` asks) | Shown without buttons: "Answer on studio" and **Show studio**. |
| Start, resume, park, stop or interrupt a driven session; New session | Only for This Mac. Hub sessions show as ordinary session cards. |
| Resume or Continue here on a chat | Only for This Mac's chats. A studio chat offers Copy resume, to run on studio. |
| Open desk | On studio session cards, on a Quiet row and in the session panel before the attach command, once an Open desk command is saved for studio in Settings → Macs; with none saved, nothing shows, as in the hub view (release 2, picture F, which shows a Working card; the Quiet row and the panel were not drawn, see Calls). On a narrow card the button shortens the place line beside it; accepted. |
| Open a file a card names | From its chip in the Links strip, opens a copy fetched from studio, as in the hub view today; the note reads "Opened a copy from studio." Its Copy path button's hover text reads "Copy path (on studio)" and copies the path as studio's card names it (release 2, picture G). |
| Turn on, change, turn off or remove an agent; model servers | Read-only for the hub's agents. Changing them from the laptop is a separate security decision (settings redesign, decision R) and is not part of this. |
| Agents setup, hooks, Start sessions, sharing, relay, updates | This Mac only, labelled. |

Files on a studio card in release 2 work as in the hub view (`public/hub-files.js`), with the Mac named, from the Links strip only, as picture G shows. A listed document's chip opens a copy on this Mac; its title stays "Open a copy on this Mac: <path>". Any other studio file (hidden, an app's or system file, an unlisted type) gets the hub view's plain chip, whose press copies the path and says why. A path in the card's own text stays today's "(on studio)" text, and so does every studio chip while studio is not online or its files are not available. The Copy path button copies the path as studio's card names it, joined with the card's recorded folder for a repo-relative link: the same text the hub view's Copy path copies, never the path of the copy on this Mac. The notes and refusals that say "the other Mac" in the hub view (`public/link-open.js`, `public/hub-files.js`) say the Mac's label in All: "the other Mac" becomes "studio", "the other Mac's" becomes "studio's", and "on that Mac" or "there" becomes "on studio", as in "Getting the file from studio…", "Opened a copy from studio." and "studio runs an older Agent Inbox that can't send files. Update it once on studio: …".

In All the page decides studio controls record by record, never for the whole page. Today `hubFileOwner` and `hubFileChips` (`public/app.js`) and Open desk (`public/desk-open.js`, `public/agents-home.js`, the panel's `paintPlace`) turn on for every record once the window's bridge says yes. In All they go only to records whose Mac is not This Mac, so This Mac's files keep opening through `agentInboxLinks` with `data-link-mac="this"` and This Mac's sessions get no Open desk. In `public/link-open.js`, a file element whose `data-link-mac` is not `this` never reaches `agentInboxLinks.open`: it opens a studio copy when it carries the copy attributes, and otherwise copies the path and says why. A session panel's Links strip decides each chip's Mac from the record that first linked it (the panel already keeps that record per link for the hub view). That replaces the strip-wide `mac: 'this'` and the `fileOn` that turns every chip into text when any record is on another Mac (`renderDashFocus` in `public/app.js`), so This Mac's chips keep opening on this Mac and studio's open a copy.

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

Release 2 adds two reads to the table (`electron/all-channel.cjs` `ALL_ROUTES`), both already on `REMOTE_ROUTES`: `GET /api/chats` with the queries `all` and `usage` (each only `1`), and `GET /api/usage` with `range` (`24h`, `7d` or `30d`) and `end_ms` (digits). A query that came later than its route carries its own floor, checked like the route's (`needs_update`): `usage` on chats 3.9.0, `end_ms` release 2's own version (see Version floor). `/api/usage` gets the 11 s deadline; every other read keeps 4.5 s.

Open desk and a card's file do not go through the channel. They are not lists for the viewer but actions main takes for one click, and the file route is a guarded route (`GUARDED_ROUTES`, not `REMOTE_ROUTES`) with its own limits, 25 MB and 60 s. Main serves both to the laptop's own window on new IPC channels of their own (an availability ask and an open for each), never on the hub view's `DESK_CHANNELS`, so nothing the hub view sends can reach the code that strips a prefix. They are registered in `registerHubIpc` (`electron/hub-view.cjs`), where the owned-window check (`isOwned`), the guest check (`guestPaired`) and the window's mode (`hubView.mode()`) already are. Each of `electron/desk-open.cjs` and `electron/hub-files.cjs` gains a second public entry beside `open`, on the same instance: it takes the request from the laptop's window, runs the checks of Security, rule 2, then the same one-in-flight and rate bookkeeping `open` uses, then the private `openChecked`, which stays private. So one rate limit covers both windows, and `openHubCopy` and the connection's `hubFetch` are used as today. The laptop window's `agentInboxDesk` (`electron/setup-preload.cjs`, which today answers `{ open: false }` with no call to main) gains `available`, `open`, `filesAvailable` and `openFile` on those channels. No new process, route or hub change.

### The routes: merge on request, never by default

The merged lists live on new loopback-only routes, `/api/all/<path>`, registered in `src/viewer-server.ts` beside `/api/remote-entry` (never in `createViewer`, so the hub's remote entry can never serve them) and behind the page-only gate secret (the `SHARED_GATE` pattern). Every existing route is unchanged, so main's Dock and notification watches keep reading the laptop's own data and keep adding the hub's once (`electron/attention-watch.cjs` `badgeTotal`). The page uses `/api/all/...` only in the All view.

Merged routes, one per page read: items, items/history, boards (the plans reader's fallback), boards/tags, boards/plans (`?ids=`), boards/archived, boards/archived/summary, boards/archived/plans (`?ids=`, read every tick while a plan lingers), activity, activity/history, projects/closed, links, issues, messages, chats, usage, mesh/agents, mesh/runs, shared-location and shared-location/files. Plus `GET /api/all/status`, answered from memory (no hub read): the hub's id, label, state, version, clock offset and whether the All view is available and why not.

`/api/version` is not merged: it decides whether the page is an owner's or a guest's.

### Ids and routing writes

The merger prefixes every hub id with the hub's 8-hex connection id: `<hub8>_<id>` on item, board, row, session, message, plan-run, mesh and file ids, and every nested field that holds one (`parent_session`, children, row session). The laptop's ids are untouched, so drafts, pins, `#item/<id>` links and notification landings keep working for them. Every merged record also gets `mac: 'this' | '<hub8>'`.

Write routes in the All view go to `/api/all/<same path>`. The viewer reads the prefix: no prefix runs the local handler; a prefix strips it and calls `act` for the hub. Integer ids that are never sent back (activity span ids) are left alone.

Project close and reopen carry only a name, which is the same on both Macs. In the All view, Close project and Reopen project write to both Macs, so one name has one state: the hub first, then the laptop. While the hub is not online the action is refused ("studio can't be reached; try again"), and if the hub write fails nothing is written on the laptop, so a project is never left half closed by this action. A project already closed on one Mac only is left as it is. Display uses each Mac's own closed set, record by record, so the title badge always equals the Dock badge.

Hub writes are not retried after a network error, except reply, which already has replay protection (`item_reply_intents`). A write that may or may not have landed shows as "not sent" with the draft kept. A hub write that studio answered, a refusal included, answers the page only once the viewer has read again the studio lists it changes that the viewer holds (for a row, the tags list and that one plan), up to 2.5 s; so the page's read right after it shows the change, and a read itself still never waits. A write not sent, or whose answer was lost, does not wait.

A chat's `id` and `session` are prefixed like any other id (`<hub8>_<uuid>`) and the chat gets `mac`, so the page's chat keys (`<tool>:<id>`) stay apart across Macs, a studio chat never matches one of the laptop's launches, and Jump to session finds the merged session card. The page builds a studio chat's resume command from the id without its prefix (`unprefixed` in `public/mac.js`): `resumeCommand` (`public/chats.js`) takes only a UUID, and studio knows the chat by its own id. Resume and Continue here are never offered on a studio chat, and main refuses them anyway: the preload and `electron/launch-controller.cjs` take only a bare UUID and look it up in the laptop's own chat index. Open desk and a file name their studio record by its prefixed id (Security, rule 2).

### The page's one-server rules

- **Boot id.** Merged routes carry the laptop viewer's own `x-inbox-boot`; the hub's is never passed through. A hub restart is noticed by the viewer, which drops its hub cache.
- **Conditional reads.** The merged ETag is a hash of the laptop's tag, the hub's tag, the hub id, its state word and a schema number, so going offline changes the bytes. The viewer keeps one cache entry per hub URL and sends `If-None-Match`, so most hub reads are 304s.
- **Validation.** The hub half is validated before merging; a hub body that fails is dropped as "unreadable" for that half only.
- **Timing.** The page still polls every 3 s. A merged route never waits for the hub once it has a hub body: it answers at once with the laptop's half and the last hub body, and starts a background refresh of that hub route if none is running; the next tick picks up the refreshed body (its ETag changes). Only the first read after All is chosen, with no hub body yet, waits for the hub, up to the deadline. So a slow link never slows the laptop's half, and the plans reader's two reads in a row cost nothing extra.
- **Lists without an ETag (release 2).** `/api/chats` and `/api/usage` answer with `no-store` and no ETag, so a refresh can never be a 304, and the page does not read them on the 3 s tick: it reads chats on entering Find, on Refresh and every 2 s while a count is unfinished, and Home's card reads usage every 60 s (5 s while counting). The rule above would show a Refresh the list from the read before. So these two keep their own rule in `src/all-cache.ts`: a hub copy under 15 s old answers at once; an older one is read again, and the merged answer waits for it up to the route's deadline (4.5 s, or 11 s for usage), then falls back to the copy under the grey rule, or answers with no studio half. A Refresh therefore shows studio's list as it is now, and the 2 s re-asks while counting move studio's whole list at most once every 15 s. Today the cache keeps one copy per Mac and route, matches it only on its exact query, records no read time and has one first-read wait (`FIRST_WAIT_MS`), so this needs three changes there: the usage copy's key includes the range, with its own key for no range, so Home's card and the panel never push out each other's copy; each copy records when it was read; and the wait is the route's deadline. `end_ms` is sent with the read but is not part of the key: each copy keeps the end it was read with. These two are separate page reads, never part of the tick, so the wait slows only them.

### Version floor

Each merged route has a floor: the first hub release that serves it on `REMOTE_ROUTES` (taken from git history and pinned by a test). Release 1 reads only routes that 3.11 hubs already serve, so it works against a hub that has not updated. A later feature that needs something new on the hub (release 2's `end_ms` on `/api/usage`) has its own floor; below it, that one feature degrades (Home's card shows the laptop's figures with "studio: update to add its figures") and the rest of the All view keeps working. Below the floor of release 1's routes, the All view is not offered and the strip says `studio needs update`. The floor exists because a hub missing a route answers a bare 403, which reads like a removed pairing.

Release 2's floors, each checked against the version the status route holds before anything is asked:

| Part | Floor | Below it |
|---|---|---|
| Chats list | 2.12.0, under release 1's 2.25.2, so always met | — |
| A studio chat's tokens (`usage=1`) and the usage panel's `/api/usage` | 3.9.0 for Claude Code's part; 3.11.0 for Copilot's and OpenCode's | below 3.9.0, studio's chats show no Tokens fact and its usage block reads "studio: update to add its figures"; from 3.9.0 to below 3.11.0, studio's Copilot chats show no Tokens fact and its block has no Copilot or OpenCode row, as the page already reads a body without those parts (`readUsageBody`) |
| Home's card adding studio (`end_ms` on `/api/usage`) | release 2's own version, pinned by the floor test when it is cut | picture E |
| A card's file (`/api/remote/file`) | 2.16.0 (`hub-files.cjs` `FILES_FROM`), always met | a hub's 403 reads as `old_hub`, as today; main does not check this floor before asking |
| Open desk | none beyond release 1: main reads `/api/activity` | — |

A hub older than `end_ms` ignores the query instead of refusing it (its `/api/usage` reads only `range`) and answers on its own window. So when the version is not known yet, the viewer still checks that studio's timeline starts at `end_ms` minus the range, and handles one that does not like a hub below the floor.

### Usage figures

Home's activity card sums both Macs per project, tool and time bucket. The hub's `/api/usage` gains an optional `end_ms` so both Macs answer on the same grid (an additive query on a route already allowed). The usage panel shows one block per Mac and does not sum.

**What the hub gains.** Today `/api/usage?range=` ends its window at its own clock, rounded up to a second (`src/viewer.ts`), so two Macs never share a grid. Release 2 lets `range` come with `end_ms`: the window is `end_ms` minus the range to `end_ms`, on the same buckets as today. `end_ms` is taken only with `range`, only as a whole number of seconds in milliseconds, and only within 5 minutes of the answering Mac's own clock; anything else is a 400, before anything is counted. Both Macs run the same code, so the laptop's own route takes it too. Nothing else on the hub changes, and `REMOTE_ROUTES` stays as it is.

**What the page asks.** The page reads `/api/all/usage?range=24h` (or `7d`, `30d`) and never sends `end_ms`. The viewer picks the end, the laptop's clock rounded up to a second, and asks studio with it. The channel reports studio's 400 as `unreadable`, like any other failed read, so the viewer checks the clocks first: when the status route's `clock_offset_ms` puts studio more than 5 minutes away, it does not ask and the card says "studio: not counted". While the offset is not known yet (no read answered), it asks, and a refusal reads the same way. When it adds studio's body, it reads the laptop's half with that body's own end, so a copy of studio's figures reused under the 15 s rule is still added on its own window. It adds only when both bodies have the same `startMs`, `bucketMs` and bucket count: per project `in`, `out` and `uncounted`, for Claude Code, Copilot and OpenCode, plus `total` and `chats`; `counting` is true when either Mac is counting. The answer keeps the laptop's shape, so the card's reader (`readTimelineBody`) takes it as it is, plus one field naming, per Mac, whether its figures were added, why not, and its own total for the sum's hover text.

**What the card shows**, by studio's state:

- Online and added: the sum line has no Mac label (picture D), and its hover text reads "This Mac 1.92M · studio 1.98M".
- Below the `end_ms` floor, or a body on another window: This Mac's tokens with release 1's "This Mac:" label, and one line in the tools list, "studio: update to add its figures" (picture E).
- Read but not usable (unreadable, past the deadline, studio's own count gave up, or the two clocks more than 5 minutes apart): the same layout as E, the line reading "studio: not counted".
- Checking, offline or gone: This Mac's tokens with the "This Mac:" label and no studio line; the strip already says why.
- Counting off: the laptop's own "Count tokens in chats" setting decides for both Macs, as the hub view's page decides with its own today; while it is off, studio is not asked.

The card holds one reply per range and reads again only every 60 s (`public/dash-usage.js`), and today drops its replies only when the token setting changes. In release 2 it also drops them (`dashUsage.reset()`) when All is chosen or left and when studio's state word or version changes, so it never shows a sum after All is left, or studio's figures after studio drops off.

**The usage panel.** Find's Chats list reads `/api/all/usage` with no range: the laptop's own body, plus per hub its state and its body, or why there is none. The page draws one block per Mac, This Mac first, titled "Usage on this Mac" and "Usage on studio", each with its own "read … ago" from its own `readAt` (studio's corrected by the clock offset the status route gives), and one Refresh that reads both. Studio's block follows the grey rule while checking or offline ("last read 9:42"), says "studio: update to add its figures" below 3.9.0, and "not counted" when its body could not be read.

### Where release 2 changes the code

- **Chats:** `electron/all-channel.cjs` (`ALL_ROUTES`, the query rules and per-query floors), `src/all-merge.ts` (a validator and merge for chats in `MERGES`), `src/all-routes.ts` (`QUERIES`: `all` and `usage`), `public/all-view.js` (`ALL_READS`), `public/chats.js` and `public/chats-view.js` (the list's read goes through the All-aware URL, `allView.url()`, instead of a plain `fetch('/api/chats')`; a studio chat's actions and facts), `public/app.js` and `public/find.js` (the head chip, chips on chat rows), `public/style.css` (`--find-project-mac`).
- **Usage:** `src/viewer.ts` (`end_ms`), the same channel, merge, route and page-table files, `src/all-cache.ts` (the copy rule above), `public/dash-usage.js` and `public/chats-view.js` (their reads go through `allView.url()` instead of a plain `fetch('/api/usage…')`; the reset), `public/dash-tokens.js` and `public/app.js` (the card's lines), `public/usage.js` and `public/chats-view.js` (one block per Mac).
- **Open desk and files:** `electron/desk-open.cjs` and `electron/hub-files.cjs` (the second entry), `electron/hub-view.cjs` (the new channels in `registerHubIpc`), `electron/main.cjs` (the laptop window's input tracking, and passing the window's mode to the link opener), `electron/link-open.cjs` (refusing a file request with no Mac in All), `electron/setup-preload.cjs` (the laptop's `agentInboxDesk`), `public/app.js`, `public/agents-home.js`, `public/desk-open.js`, `public/source.js`, `public/link-open.js` and `public/hub-files.js` (record-by-record gating, the Mac's label in notes and refusals).

### Security

Hub text now appears in the laptop's own page, which holds bridges the sealed hub view never had. Rules:

1. Hub fields are drawn with `textContent` only, as all agent text already is.
2. No bridge call takes an argument from a hub record. Bridges that open files, resume terminals, approve launches or change agents refuse records whose `mac` is not `this`, in the page and again in main.

   Release 2 narrows this rule for exactly two actions, Open desk and opening a card's file (the owner's decision of 2026-12-22: the app accepts only the item's id, checks that the item belongs to the person's own connected Mac and that the Mac is online, and that Mac checks again before it answers). Nothing else about the rule changes.

   - **What the page sends.** Open desk: `{ session }`. A file: `{ kind, id, path }`, with `kind` `item` or `row`. `session` and `id` are the record's merged id, `<hub8>_<id>`: eight lowercase hex characters, `_`, then the hub's own id in the form today's handlers take (`SESSION` in `desk-open.cjs`, `ENTITY_ID` in `hub-files.cjs`). `path` is the link's path as the card names it, joined with the card's recorded folder for a repo-relative link, exactly as the hub view sends it. An extra or missing key is refused.
   - **The path goes past the owner's words.** "Only the item's id" is read, for a file, as the card's id plus the path it links, used only as a key the hub must find among that card's own links. An id-only form (the card's id and the link's place in its list) would need a change to the hub's file route, and would point at another file once the card's text changes, so this design keeps the path. It is listed under Calls; the owner was told on 2026-12-22, and the review named below covers it before any release.
   - **Who derives the Mac.** Main, from the id's prefix only: never from `mac`, a label or anything else the page sends. An id with no prefix is refused; This Mac's records never use these two handlers.
   - **What main checks, in order,** each with its reason word:
     1. The sender is the laptop's own window: `linkSender(event) && linkFilesPermitted(event)` in `electron/main.cjs`, that is the window's top frame on the viewer's origin, while that window shows the viewer this app started and owns. It is the same pair that guards the shared gate secret, and `registerHubIpc` already gets it as `isOwned`. The availability asks use the same check. (`unavailable`)
     2. That window shows All (`hubView.mode()` is `all`). (`unavailable`)
     3. The pairing is the owner's, not a guest's (`guestPaired`). (`unavailable`)
     4. The request has exactly its form, and its id has a prefix. (`bad_request`)
     5. For a file, the path passes the hub's own rule for what it sends (`servablePath`: under a home or temporary folder, a listed document type, nothing hidden, no app data). (`not_a_document`)
     6. A key press or click in that window under 5 s ago, while the window is focused, used up by this action: the `mayOpenExternally` test `takeGesture` makes for the hub view, on one tracker for the window that both actions use up. The laptop's window gains this input tracking; today only the hub view has it (`lastInputAt` in `electron/hub-view.cjs`). (`no_gesture`)
     7. One open in flight and the rate limits, on the same instance as the hub view's, so one limit covers both windows. (`busy`)
     8. The prefix is the connected hub's id, and that hub is online. (`unreachable`)
     9. For Open desk, a valid command is saved for that hub. (`no_command`)

     Then main strips the prefix and goes on as the hub view's handler does. A file asked of a hub below 2.16.0 gets its 403, which reads as `old_hub`, as today.
   - **What the hub checks again.** Open desk: main reads the hub's own `GET /api/activity` at the click, through `hubFetch` (never the All view's copy), finds the session, and puts only its pattern-checked desk into the saved command. A file: the hub's `GET /api/remote/file` serves it only if that card links exactly that path and the file passes its own rules, and otherwise answers its refusal word.
   - **Never taken from the page:** the Mac, its address, the URL, any header, the desk name, the command, which app opens a copy, and where copies are kept: the copies folder, the hub's folder under it (from the prefix) and the folders' and file's permissions are main's. Two names come from the page's path, as in the hub view today: the copy's folder (the first 16 hex characters of the path's SHA-256) and its file name (`copyName`: the path's last segment, cleaned, with a listed extension), so neither can lead out of `hub-files/<hub id>/`. The laptop never opens, resolves or reads the path itself.
   - **Still forbidden:** every other bridge call with a hub record: Resume, Continue here, approving or driving a session, changing an agent, `link-open`'s opening and Reveal of a local file, and any terminal command but Open desk's saved one. Copy resume and Copy path are clipboard writes in the page and call no bridge. Release 2 makes the local-file rule fail closed: today main refuses a file request whose `mac` is set to anything but `this` and handles one with no `mac` as This Mac's (`electron/link-open.cjs`). While the laptop's window shows All, main refuses a file request unless it carries `mac: 'this'`. Release 1 already sets `data-link-mac="this"` on This Mac's file links on cards and in the session panel; any other place that draws a file link in All must do the same.
   - **Review.** A reviewer goes through the two handlers, the window's input tracking, the fail-closed link rule and their tests before any release that carries them.
3. Paths and commands on hub records are shown as text that names the hub.
4. The channel's route table is tested against `REMOTE_ROUTES`: nothing outside it, and nothing the hub refuses.

The viewer runs in main's process, so the secret is kept from the viewer by code discipline (a narrow closure, no URL, no header), not by a process boundary. This is the same trust the viewer already has for the Drive vault key.

### Notifications

Both watches stay as they are. A click on a hub notification while in the All view lands in the merged page (`#item/<hub8>_<id>`), not in the hub view.

## Releases

1. **Home, Plans and Find's history**: the choice and its memory, the channel, the status route, merged items, boards, activity, history, archive, closed projects, links, issues and messages, routed writes, labels, offline and version handling, the strip, the View menu and Settings → Macs.
2. **Chats, usage and files**: merged chats with per-Mac actions, Home's summed usage (with `end_ms` on the hub), the per-Mac usage panel, Open desk and opening card files from the combined page. Screens approved on 2026-12-22 from pictures A to G (A the chats list, B a studio chat opened, C the usage panel, D the card added up, E the card while studio's figures are missing, F Open desk, G a studio file), light and dark, with security rule 2 narrowed as written above. It adds two reads to the channel's table, `end_ms` on `/api/usage`, the two main handlers for Open desk and files on their own IPC channels, the laptop window's input tracking, and the fail-closed rule for local files in All; no new process or subsystem. Agent cards and the Settings labels stay in release 3.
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

Release 2's calls, made after the owner approved its pictures and not shown in them:

- Chats and usage, which have no ETag, reuse a studio copy under 15 s old and otherwise wait for a fresh read up to the route's deadline.
- Home's card counts the laptop's half on the window of the studio body it adds; `end_ms` must be whole seconds within 5 minutes of the answering Mac's clock.
- The sum's hover text splits the tokens per Mac ("This Mac 1.92M · studio 1.98M").
- When studio's figures were read but cannot be used, the card's line says "studio: not counted"; while studio is checking or offline, the card shows release 1's "This Mac:" sum with no studio line. The panel's studio block greys with "last read", or says "studio: update to add its figures" or "not counted".
- The laptop's own token setting decides for both Macs; studio is not asked while it is off.
- Studio's chats follow release 1's grey rule, with Copy resume disabled while greyed; Show all's hidden count adds both Macs.
- Open desk also shows on a Quiet row and in the session panel, as in the hub view (picture F drew only a Working card), and shows nothing until a command is saved.
- A studio file opens from its chip in the Links strip only, as picture G shows; a path in the card's text stays "(on studio)" text. A file that does not open gets the hub view's plain chip, which copies the path and says why.
- File notes and refusals in All name the Mac where the hub view says "the other Mac".
- A session panel's Links strip decides each chip's Mac separately.
- For a file, "only the item's id" is read as the card's id plus the path it links: the path is a key the hub must find among that card's links, and the laptop never uses it as a path. This goes past the owner's words, so the owner was told on 2026-12-22 and the security review covers it before any release; the id-only alternative needs a change to the hub's file route.
- Main's Open desk and file handlers check more than the owner's words name: the laptop's own viewer in that window, the window showing All, the owner's pairing, one rate limit shared with the hub view, and a click or key press in the focused window under 5 s ago. The last is new input tracking in the laptop's window, as the hub view has; it keeps a script in the page from opening desks or files without a press. The smaller choice is to drop it and rely on the other checks and the hub's.
- While the laptop's window shows All, main refuses a local file request that does not name This Mac.

## Tests and proof

- `test/remote-routes.test.ts` classifies every `/api/all/*` route as loopback-only.
- A unit test holds the channel's route table to `REMOTE_ROUTES` and refuses anything else, guest pairings, an offline hub and a hub below the floor.
- Merge tests per route: prefixing (including nested ids), sorting across Macs, same-name plans kept apart, per-record closure equal to the Dock badge, ETag changing with the hub's state, the hub half dropped on a bad body without touching the laptop's half.
- Write-routing tests: a prefixed id reaches the hub with the prefix stripped; an unprefixed id never does; close and reopen reach both.
- Page tests (DOM harness) for labels, disabled hub-only actions, the stale grey state and the strip's three-way choice with real input events.
- Real-app proof on two Macs: answer a hub question and a laptop question from the All view, unplug the hub's network and watch the grey state and its 10-minute exit, and check the Dock badge never double counts.

Release 2 adds:

- The channel's table test covers the chats and usage reads, their query rules and per-query floors, and usage's 11 s deadline, and still holds the table to `REMOTE_ROUTES`. The floor test pins 3.9.0 for Claude Code's usage part and 3.11.0 for Copilot's and OpenCode's.
- Chats merge tests: prefixed `id` and `session`, `mac`, newest first across Macs, `counts` added, `truncated` from either Mac, This Mac's `claudeDays`, `inferHome` per Mac, chips only on an exact title clash and never for an untitled chat. The resume command uses the unprefixed id and is refused for a prefixed one; Resume and Continue here are never drawn on a studio chat.
- Usage tests: the hub's `end_ms` refusals (no `range`, not whole seconds, more than 5 minutes away); figures added only on the same grid; the laptop's half on studio's window; a hub that ignores `end_ms` and a hub below its floor both give picture E; each card state above; clocks more than 5 minutes apart send nothing; the 15 s copy rule and a Refresh that reads studio again; Home's card and the panel never push out each other's copy; the card drops its figures when All is chosen or left and when studio's state changes.
- Handler tests for Open desk and files from the laptop's window: each refusal in order with its word, an unprefixed id, another hub's id, a sender from the hub view on the new channels, a guest pairing, an offline hub, a window not in All, a missing gesture, an unfocused window, the shared rate limit, the prefix stripped before the hub is asked, the path never touched on the laptop's disk, and a path with `..` or an odd last segment never saving outside `hub-files/<hub id>/`. `link-open` still refuses a `data-link-mac` other than `this`, and in All refuses a file request with no `mac`.
- Page tests: the chat row's slot never covers a chip at 1440, 1280 and the narrow width; the session panel's strip decides per chip and never draws a studio chip with `data-link-mac="this"`; in All a This Mac file still opens through `agentInboxLinks` with `data-link-mac="this"` and no copy attributes, and This Mac's sessions get no Open desk; a studio file element without copy attributes copies its path and never reaches `agentInboxLinks`; every file link drawn in All carries `data-link-mac`; Copy path's hover text and what it copies.
- Real-app proof on two Macs: copy a studio chat's resume command and run it on studio; open a studio file and an Open desk from All; check Home's card total against each Mac's own card for the same window; and see picture E with studio on 3.13.1.
- The security review of rule 2's narrowed part, before the release is cut.

## Left to the builder

Module and route names, the exact stale and deadline numbers within the bounds above, the chip's look (within the app's tokens), and how the strip's three-way control is drawn, all subject to the pictures the owner approves. For release 2 also: the field names of the merged usage answer, how the laptop window's input tracking is wired, and how the page learns that Open desk became available after the command is saved, all within the rules above.
