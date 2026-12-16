# One Settings redesign: the final design

## Owner's decision (2026-12-16)

Approved with one change: **Agent cards stays its own sidebar tab**, not a Settings group, because marketplace features will be served from it later. Everything this design drew for the Agent cards group lives in the tab instead, with the same rows, words and controls: "Chats can make new agents", each agent's state with [Change], [Set up] and Turn off, [Add by address], and the model servers. The tab keeps browsing, Try it, Runs and Log beside them, and gets the same `?` guide on its heading. Settings has **seven** groups, and its default view drops from 298 to 263 words (the tab's 35 move with it). Every other call in the table below stands as drawn, including R. Where the rest of this document says "Settings → Agent cards" or "the Agent cards group", read "the Agent cards tab".

Checked against `agent-inbox-claude` `main` at `b0672485`, read only. Inputs: the inventory (`settings-audit/inventory.md`, 75 rows in A, B, D and the completeness check) and three drafts: "automatic first", "keep the groups" and "by task". This design starts from **keep the groups**: its window model for the other Mac is the one the owner already approved, and its pieces can ship one at a time. From **automatic first** it takes the word economy and the "no switch when it can just work" decisions. From **by task** it takes the "What will change" preview, today's safety sentences kept whole, and a test that fails when a guide names a label Settings does not draw.

Names used: **studio** is the Mac that holds the Inbox and runs the agents. **laptop** is the second Mac, whose window shows studio's Inbox. **garden-llm** is a model server.

## What changes from today

1. Nothing that a person or an agent wants needs a terminal any more. Each of those things is now a Settings control, happens on its own, or is dropped, with the people it leaves out named in section 5.
2. The **Agent cards** tab gathers all of its setup: turning agents on, setting them up, changing them and turning them off, letting chats make agents, plus the model servers, next to browsing, Try it, Runs and Log. (Drawn first as a Settings group; the owner kept it a tab.)
3. Turning an agent on makes it visible to your chats. The skill link follows the agent's switch, and a new switch lets chats make new agents.
4. Set up agents installs the wake hooks, including Copilot's. "Answers wake my agents" pauses them, Repair shows up only when something is broken, and each program gets Remove with a "What will change" preview.
5. From laptop, Settings still opens laptop's own page, as decided in December. Google Drive, Agents and Agent cards each show studio's block first and then one line for laptop. After piece 3, studio's agents can be changed from laptop. Guests never can.
6. General gains notification ticks, the Dock count and Open at login. Macs gets one name field, and the first-time Tailscale step runs without a terminal.
7. Every `?`, the Help menu and every message that names a repo file now open a short in-app guide. Agents read the same pages through a `guide` tool.
8. Words: **298** in the default view, counted generously. That is 219 without the three safety sentences and Google Drive's unchanged text, against about 160 today and 292 to 348 in the drafts (section 3).

## Calls the owner might disagree with

| Call | The alternative |
|---|---|
| ~~Setup leaves the Agent cards tab for Settings → Agent cards.~~ **Decided 2026-12-16: setup stays in the tab, which stays its own sidebar destination.** | Setup stays in the tab, and the new group holds only "Chats can make new agents" and the model servers. Settings then folds back to seven groups. |
| Your paired laptop can change studio's agents (R), and that includes the two switches that let agents act without asking: "Start sessions from Agent Inbox" and "Chats can run it without asking". | Those two switches show "Change this on studio." on laptop, and everything else still works from laptop. |
| On macOS, closing the window keeps the app running, so notifications, reminders and the relay keep going. Command-Q quits. | A General choice "When I close the window ( Quit \| Keep running )", which adds 9 words. |
| Old agent files are removed on their own during Set up and Update agents, as long as nothing uses them, and "What will change" lists them. | Keep today's "Old agent files 1.2 GB [Remove]" row, shown only when there are some. |
| "Chats can make new agents" starts **off**. | Turn it on as soon as a model server works, as the automatic draft proposed. The skill already asks before it adds anything. |
| A second Claude Code folder is found by its name, and its project name is the folder's suffix ("work"). There is no folder picker. | Add "Another Claude Code folder [Add]" with Choose… and a Project field. The picker runs on studio. |
| Update agents stays a button that shows only after an app update. | Agents update on their own after an app update, and the program's row says "Restart running chats to use it." |
| Text size and Reset layout stay in the View menu, and the guide names them. | Put a "Text size ( Smaller \| Default \| Larger )" row in General, which adds 5 words. |
| "Open sessions in" (Terminal or iTerm2) stays in Opening files, because it is about the Mac you sit at. | Move it to Agents next to Start sessions, as the inventory suggested. |
| Five things are dropped: the wake command, keys from a password manager or variable, "turn every agent off", the Open desk template and the hook timing knobs. | Keep them in developer docs only. They still exist there, but they need a terminal. |

## How the three drafts scored

Scores run 1 to 5, and 5 is best. On build risk, 5 means the lowest risk.

| Draft | Coverage | Owner's taste | Simplicity | Build risk | Reason |
|---|---|---|---|---|---|
| Automatic first | 5 | 4 | 4 | 2 | It is the leanest (292 words) and keeps the safety words, but several things happen silently and write into other programs: Repair runs on its own, agents update on their own, a second folder is guessed, and make-agents is on by default. Pausing hooks and the idle question stay behind a variable, and its "· studio" headings leave December's decision 1 unclear. |
| Keep the groups | 5 | 3 | 3 | 4 | It has the safest model for laptop (decision 1 kept, with Google Drive as the precedent) and R as a separate piece. But setup is still split between the tab and Settings, the safety hint was cut to "any command you allow", and it adds rows that could stay in menus (338 words). |
| By task | 5 | 2 | 2 | 2 | It keeps the safety words whole and has the best guide drift test. But it has nine regrouped groups, a Get started group that repeats every status, and 348 words. It reverses the approved decision 1 and makes laptop change everything on studio at once. |

## 1. Groups

Seven groups, in today's order. Agent cards is not among them: it stays its own sidebar tab (see the owner's decision). *(this Mac's)* means a group belongs to the Mac you are sitting at. *(the Inbox's)* means it belongs to the Mac that holds the Inbox.

1. **General** *(this Mac's)*: look, copying, token counts, notifications, the Dock count, and Open at login.
2. **Inbox** *(this Mac's, except the GitHub row)*: order, Later and plan grouping, which are per-window preferences as they are today, plus the GitHub sign-in on the Inbox's Mac.
3. **Google Drive** *(the Inbox's)*: unchanged.
4. **Opening files** *(this Mac's)*: which app opens which link, including the terminal that sessions open in.
5. **Macs** *(this Mac's)*: this Mac's name, sharing this Inbox, someone else's Mac, connecting to another Mac's Inbox, and reaching this Inbox from claude.ai.
6. **Agents** *(the Inbox's)*: which programs are connected (Claude Code, Copilot, OpenCode), waking agents when you answer, and starting sessions.
7. **Updates** *(this Mac's)*: this app, plus studio's app when you use its Inbox.

**How laptop's window shows Settings.** As today (Settings slice 2, decision 1), pressing Settings in studio's Inbox on laptop opens laptop's own Settings. Groups that belong to the Inbox (Google Drive, Agents), and the Agent cards tab, show **studio's block first, then one line for laptop's own**. Google Drive already works this way (`drawDriveGroup`, `public/app.js`), so this is not a new pattern. No group disappears.

**R, the one security decision.** Today the paired route list refuses anything that "acts on the hub's processes or files … or belongs to setup" (`src/viewer-remote.ts`). Google Drive was allowed through by your decision on 2026-11-30. R makes the same kind of decision for studio's Agents and Agent cards: **your own paired Macs** may change them and run Set up there, and **guests never can**. Until R ships, those rows show studio's state read-only, with "Change this on studio." Even after R, three kinds of step stay on studio, because they need studio's own screen or would send a secret across: a folder picker, Claude Code's or Copilot's sign-in, and turning on studio's sharing or relay key.

## 2. Every item

The decisions are: **automatic** (no control, it just works), **control**, **guide only**, **drop** and **developer docs**. Hints are at most 8 words, except today's safety sentences, which stay whole (marked *safety*). "From laptop" takes one of four values: **works**; **works (R)**, meaning after piece 3, with "Change this on studio." before then; **"Change this on studio."**; or **n/a**. Build sizes are S, M and L.

### A. Needs a control (31)

| # | Feature | Decision | Group | Control and exact label | Hint | From laptop | Build |
|---|---|---|---|---|---|---|---|
| 1 | Let chats find the agents you turned on (skills link) | automatic | Agent cards | None. Turning an agent on links its skill into every program connected in Agents, and turning it off unlinks it. Only connected programs get links. The first time, Set up agents' "What will change" lists them | none | works (R) | M |
| 2 | Let chats make new agents | control | Agent cards | Switch "Chats can make new agents", off by default | "A chat asks you before adding one." | works (R) | S |
| 3 | Wake hooks: install, fix a doubled set, remove | automatic | Agents | None. Set up agents installs them. When a set is doubled or out of date, the main button reads [Repair]. A program's Remove takes them out. Repair never replaces a set that Setup did not write on its own: a hand-made set shows "Set up by hand [Replace]", and Replace lists the entries it swaps in "What will change" and keeps a backup (today's message sends people to a terminal for this) | none | works (R) | L |
| 4 | Pause all hooks | control | Agents | Switch "Answers wake my agents". Off pauses every hook. The Inbox holds the setting, and if hooks cannot read it, they treat it as on | none | works (R) | M |
| 5 | Copilot activity hooks | automatic | Agents | None. They are part of Set up agents for Copilot (a new Setup target) | none | works (R) | M |
| 6 | Take Agent Inbox out of your agents, with a preview | control | Agents | [Remove] on a program's row opens a "What will change" sheet with [Remove] and [Cancel] | none | works (R) | M |
| 7 | A second Claude Code account, its hooks, one project name | automatic + control | Agents | A row "Claude Code · work" appears when a second Claude Code folder is found, with [Set up]. The project name is the folder's suffix | none | works (R) | L |
| 8 | Turn on unslop (rules folder, words to keep, private names) | control | Agent cards | unslop's [Set up] opens "Rules folder" [Choose…], "Words to keep", "Names never to send", "Model server" and [Turn on] | none | works (R); Choose… shows "Change this on studio." | L |
| 9 | Use meshctl from a terminal (PATH) | developer docs | — | None. Chats' skills already call it by its full path | — | n/a | S |
| 10 | Instant delivery to a running Claude Code session (channels) | developer docs | — | None. It needs a Claude Code launch flag and a warning each time, and the wake hooks already cover answers | — | n/a | S |
| 11 | Let agents run the agent commands without asking (allow rules) | control | Agent cards → [Change] | Tick "Chats can run it without asking". It writes the rule for Claude Code and shows a preview first | none (the label carries the safety words) | works (R) | M |
| 12 | Delete an agent's run records now | control | Agent cards tab → agent → Runs | [Forget these runs], confirmed with "Forget 12 runs?" | none | works (R) | S |
| 13 | Turn an agent off and delete its settings and logs; turn every agent off | control; "every agent" dropped | Agent cards → [Change] | [Turn off] asks "Turn off unslop-code?", with the tick "Also delete its settings and logs" | none | works (R) | S |
| 14 | Change a model server's address or key | control | Agent cards | [Edit] on the server row (the bridge's `set-server` already exists) | none | works (R) | S |
| 15 | A model-server key from a password manager or a variable | drop | — | None. The one Key field is the only way in. Servers set up this way before keep working | — | n/a | S |
| 16 | Move an added agent to a new address; pin its key | automatic + developer docs | Agent cards | [Add by address] offers [Replace] only for a card that declares the same agent id and is signed by the key already pinned for it (meshctl's existing move rule), so a look-alike card can never take over an agent. A card whose name is taken by a different agent is added under a free name such as "helper-2", so "That option is for a terminal" goes. Pinning a key by hand moves to developer docs | none | works (R) | M |
| 17 | Make a new agent yourself | guide only | — | None. The Agent cards guide says to ask a chat "make me an agent that…" | — | works | S |
| 18 | Try an agent on a sample | control | Agent cards tab → agent page | A "Try it" box with [Send] | none | works (R) | M |
| 19 | Raise a question when an agent sits idle; waits and repeats | control (on/off); the waits stay fixed | Agents | Tick "Tell me when an agent sits idle" | none | works (R) | M |
| 20 | Pull request and issue status (GitHub sign-in, finding gh) | control, shown only when needed | Inbox | "GitHub Not signed in [Sign in]". It shows a code and opens the browser on the Mac you sit at. The app finds gh itself. "Not installed" links the guide, whose step is GitHub CLI's downloadable installer, not a command; on laptop it reads "Not installed on studio", because gh runs there | none | works (R) | M |
| 21 | The name this Mac shows next to its sessions | control | Macs | One field, "This Mac's name", used for both sessions and pairing | none | works (each Mac names itself) | S |
| 22 | Which Copilot and OpenCode folders and sign-in are used | automatic | Agents | None. Each program's own folder is followed, and the Chats list follows it too. A Finder-opened app does not see shell settings, so this reads them from the login-shell environment the app already captures to start sessions. A sign-in problem shows on that program's row | none | works | M |
| 23 | Run my own program when I answer (wake command) | drop | — | None | — | n/a | S |
| 24 | Notifications on or off, by kind | control | General | "Notify me about" with the ticks "Asks", "Answer reminders", "Other Macs" and "Updates" | none | works (laptop's own) | M |
| 25 | Dock badge on or off | control | General | Tick "Count on the Dock icon" | none | works | S |
| 26 | Defaults for new sessions | automatic | — | None. The New session form remembers your last agent, model, effort and limits. The mode always starts at "Ask for everything", so a session never starts with "Edits in the worktree" (which runs edits without asking) unless you pick it that time | — | works | S |
| 27 | Quitting with sessions running: remember my choice | control | Agents | "When I quit ( Ask \| Keep running \| Stop all )". The quit dialog gains "Remember my choice" | none | works (R) | S |
| 28 | Hide finished rows on Plans | guide only | — | It stays on the Plans header, where it is already saved | — | works | — |
| 29 | Pick a colour for a project | control, outside Settings | project menu | "Colour…" (it calls the existing `overrideHue`) | none | works | S |
| 30 | Spell-check languages | automatic | — | Follows the system | — | n/a | — |
| 31 | Keyboard shortcuts, turning single keys off, resetting the layout | guide only + menus | Help and View menus | Help → "Keyboard shortcuts". The Keyboard panel gains the switch "Single-key shortcuts". View → "Reset layout" | none | works | S |

### A. Added by the completeness check (8)

| # | Feature | Decision | Group | Control and exact label | Hint | From laptop | Build |
|---|---|---|---|---|---|---|---|
| 32 | Keep running when the window is closed | automatic (macOS) | — | None. Closing the window keeps the app running in the Dock, and Command-Q quits. The first close says so once | — | works | M |
| 33 | "Waiting for agent" reminders | control + automatic | General | Tick "Answer reminders". Reminders stop on their own once the agent's session has ended | none | works | S |
| 34 | Text size | guide only | — | View menu (Command-plus and Command-minus). The General guide names it | — | works | — |
| 35 | Which chat folders the Chats list and token counts read | automatic | — | None. They read every folder that Agents connects, including a work folder and OpenCode | — | works | M |
| 36 | See logs when something goes wrong | control, outside Settings | Help menu; agent page | Help → "Logs" opens a read-only log page inside the app. An agent's page has "Log" | none | works (R, read-only) | M |
| 37 | A local agent's daily limit; how long run records are kept | control (limit); the 30 days stay fixed | Agent cards → [Change] | "Daily limit ( 200 \| 1,000 )" next to "12 today". On a Copilot server, today's "Each call is billed to your Copilot plan." stays beside it | none | works (R) | M |
| 38 | When things fade or turn red | guide only | — | None. The Inbox guide states the 7-day, 72-hour and 1-hour rules | — | works | S |
| 39 | Connect only some of your agent programs | control | Agents | [Remove] on a program's row, then [Set up] on that row to bring it back. [Set up agents] connects every program it finds | none | works (R) | M |

### B. In the app but hard to reach (18)

| # | Feature | Decision | Group | Control and exact label | Hint | From laptop | Build |
|---|---|---|---|---|---|---|---|
| 40 | Set up agents (the main button) | control (kept) | Agents | One button, whose label follows the state: [Set up agents], [Update agents] or [Repair]. It always opens "What will change" first | none | works (R) | M |
| 41 | Settings seen from another Mac's window | control (layout) | all | Settings opens laptop's own page. Google Drive, Agents and Agent cards show studio's block first, then one line for laptop. Inbox's GitHub row is studio's | none | works | L |
| 42 | Settings in a plain browser tab | control (layout) | top | One line, "Some settings need the Agent Inbox app.", and app-only groups are hidden | — | n/a | S |
| 43 | All agent and model-server setup (now in the tab) | control, moved | Agent cards | [Set up], [Change], [Turn off], [Add by address], [Add] server and [Edit]. The tab keeps the grid, each agent's page (Try it, Runs, Log) and Marketplace, and a page's [Change] opens the Settings row. Add by address keeps today's reach lines ("What you send it leaves this Mac." and the two others) and "Text in quotes comes from the card and is unverified." unchanged | *safety*, unchanged (the reach lines) | works (R) | L |
| 44 | Model-server form wording | control, reworded | Agent cards | "Kind", "Address", "Key", "Model". Today's lines "sends text to Anthropic" and "sends text to GitHub Copilot", and the Copilot billing line, stay unchanged. Copilot's typed Model field drops "under /model" from its hint. Errors link to the guide | *safety*, unchanged ("sends text to …", billing) | works (R) | S |
| 45 | Let my other Macs use this Inbox (the Tailscale step, Funnel, guest share) | control | Macs | The same switch. The first time it asks "Set up Tailscale for Agent Inbox?" [Set up] [Cancel] and runs the step itself. When Funnel is on for the Inbox's address, today's sentence "Tailscale Funnel would put this Inbox on the internet." stays, and its terminal step becomes a [Turn Funnel off] button that asks first and touches only the Inbox's address. The guest share is a guide step on Tailscale's own web page | *safety*, unchanged: "A paired Mac can read everything here and send messages to your sessions, which may act without asking." | laptop's own; studio's is set on studio, and laptop says so in one line | M |
| 46 | Reaching this Inbox through the relay (claude.ai) | control, reworded | Macs | "Reach this Inbox from claude.ai [Turn on]", which opens numbered steps. Request headers and Bearer details move to the guide, and the key gets a [Copy] button. The relay's address stays one field, because no built-in relay exists yet | *safety*, whole: "Lets an assistant on the web, such as Claude, ask you questions here and read your answers, through a relay you choose." | set on studio (it shows a key) | M |
| 47 | Open desk command | automatic + guide | — | None. It opens over SSH to the Mac's Tailscale name, and the template field goes. This needs Remote Login turned on in studio's System Settings, a security setting the app must not flip, so the Macs guide has that step, and a failed Open desk says "Open desk needs Remote Login on studio." with a Guide link | — | works; the Remote Login step is on studio | S |
| 48 | Update the other Mac from here | control | Updates | "studio 3.9.0 ready [Update]" | none | works | S |
| 49 | Open at login | control, moved | General | Tick "Open at login" | none | works | S |
| 50 | Terminal for sessions | control, renamed | Opening files | "Open sessions in ( Terminal \| iTerm2 )" | none | works (laptop's own) | S |
| 51 | Start sessions from Agent Inbox (switch, cap, folder) | control, reworded | Agents | Switch "Start sessions from Agent Inbox", "At most ( 3 ) sessions at once" and "Session copies Default [Choose…]" ("worktree" goes) | *safety*, whole: "A session can run any command once one is allowed." | works (R); Choose… shows "Change this on studio." | S |
| 52 | Remove old runtimes | automatic | — | None. Set up and Update agents remove old agent files that nothing uses, and "What will change" lists them ("Remove old agent files, 1.2 GB"). Before this runs with no button, the clean-up must also read a second Claude Code folder's settings, which today it does not, or it would break that folder's hooks | — | works | S |
| 53 | Wake hooks status line | control, merged | Agents | Folded into "Answers wake my agents" and [Repair]. The docs use the same name everywhere | none | works (R) | S |
| 54 | Updates wording; the rebuild command in a checkout build | control, reworded | Updates | "Up to date" or "Ready to install" replace the SHA-256 sentence. The build line stays in developer builds only | none | works | S |
| 55 | "Sharing settings were changed outside Agent Inbox" warning | automatic | — | A notification plus a Home banner with [Review] | none | works | S |
| 56 | In-app messages that name repo files or variables | guide only | everywhere | Each one becomes a "Guide" link to its page, and no variable names are shown | none | works | M |
| 57 | "Set up by hand" and the app menu | guide only + developer docs | Help menu | Help menu: "Agent Inbox Guide", "Keyboard shortcuts", "What agents are told", "Logs". "Set up by hand" moves to developer docs, and Toggle Developer Tools shows in developer builds only | none | works | M |

### B. Added by the completeness check (1)

| # | Feature | Decision | Group | Control and exact label | Hint | From laptop | Build |
|---|---|---|---|---|---|---|---|
| 58 | Sign in Claude Code or Copilot so they can be model servers | control, shown only when needed | Agent cards (server row) and Agents (program row) | "Signed out [Sign in]" starts the program's own browser sign-in from the app, with no Terminal: Claude Code has a sign-in command and a status command, so Check tests Claude Code's sign-in. Copilot has a sign-in command but no status command, and a test call would be billed to the Copilot plan, so Copilot's Check stays as today and a signed-out Copilot shows "Signed out [Sign in]" after its first failed call | none | "Change this on studio." (the sign-in runs there) | M |

### D. In Settings, guide missing or stale (17)

| # | Feature | Decision | Group | Control and exact label | Hint | From laptop | Build |
|---|---|---|---|---|---|---|---|
| 59 | Set up agents: the guide | guide only + one line | Home | An empty Home shows "Connect your agents [Set up agents]", and there is a Get started page | — | works (R) | S |
| 60 | Group plans by parent issue | guide only | Inbox | Label unchanged; "Settings → Plans" is fixed | none | works | S |
| 61 | Opening files | guide only | Opening files | "Settings → Links" is fixed | none | works | S |
| 62 | Google Drive | guide only | Google Drive | "Settings → Shared location" is fixed | none | works | S |
| 63 | Copy text when I select it | guide only | General | README uses the real label | none | works | S |
| 64 | Appearance, Motion, default Order | control + one hint | General, Inbox | Labels unchanged | Order: "The Sort menu changes only this view." | works | S |
| 65 | Count tokens in chats | control + hint | General | Label unchanged | "Reads your agents' chat files." | works | S |
| 66 | Start sessions (guide) | guide only | Agents | Covers the cap, the folder, the terminal and When I quit | — | works | S |
| 67 | Share a project with someone else's Mac | guide only | Macs | A new guide section. Today's guest sentence stays whole | *safety*, unchanged | n/a (done on studio) | S |
| 68 | Use another Mac's Inbox; paired Macs | guide only | Macs | Moved from README | — | works | S |
| 69 | Later section | guide only | Inbox | Moved from README | — | works | — |
| 70 | Updates; Update agents after an app update | control (kept) + one line | Agents | After an update: "Restart running chats to use it." | — | works (R) | S |
| 71 | Wake hooks guide | guide only | Agents | The person-facing half of hooks.md. The stale "Setup panel" sentence goes | — | works | S |
| 72 | Agent guides for the Agent cards features | guide only | Agent cards | One Agent cards page, plus one page per built-in agent, each starting with the Settings path. request-post is written for any owner | — | works | M |
| 73 | What agents are told | control, outside Settings | Help menu | Help → "What agents are told" (read-only: the installed block and the linked skills) | — | works (R, read-only) | M |
| 74 | The MCP tool list and the `request` tool | developer docs | — | The README table is generated from the tool definitions | — | n/a | M |
| 75 | Product description | developer docs | — | PRODUCT.md is rewritten | — | n/a | S |

There are 75 rows. By first decision word: control 38, guide only 18, automatic 13, developer docs 4 and drop 2. Some rows combine two decisions. From laptop, 33 rows work outright (row 47's one Remote Login step is on studio), 28 work after R, 3 are "Change this on studio." or set on studio (45, 46, 58), and 11 are n/a or laptop's own.

## 3. What the person sees

Notation: `( a | b )` is a choice, `[x]` and `[ ]` are switches or ticks, `[Name]` is a button, and `?` opens the group's guide. Text inside `‹ ›` is a note for the builder and is not shown. Each block was counted by script. The count leaves out switch marks, `?` and `‹ ›` notes. It does count example names, numbers and status words. The default view is drawn as studio's own window, and lines that appear only when needed are counted separately.

### General (this Mac's)

```
General                                                       ?
Appearance        ( Light | Dark | System )
Motion            ( Full | Calm )
[ ] Copy text when I select it
[x] Count tokens in chats
    Reads your agents' chat files.
Notify me about   [x] Asks   [x] Answer reminders   [x] Other Macs   [x] Updates
[x] Count on the Dock icon
[ ] Open at login
```

### Inbox (this Mac's, GitHub row the Inbox's)

```
Inbox                                                         ?
Order             ( Priority | Newest | Oldest )
                  The Sort menu changes only this view.
[x] Later section for pinned and snoozed asks
[ ] Group plans by their GitHub parent issue
```

Only when needed:

```
GitHub            Not signed in                      [Sign in]
```

### Google Drive (the Inbox's)

Unchanged; only the `?` is new.

```
Google Drive                                                  ?
Copies the documents and pictures your cards name into a folder in your Google Drive.
It works from every Mac that opens this Inbox.
Not connected.                                       [Connect]
```

### Opening files (this Mac's)

```
Opening files                                                 ?
Markdown          ( System default )
Web links         ( Default browser )
Other file types                                 [Add a type]
Open sessions in  ( Terminal | iTerm2 )
Apps and installers are never opened.
```

### Macs (this Mac's)

```
Macs                                                          ?
This Mac's name   [ studio ]
[x] Let my other Macs use this Inbox
    A paired Mac can read everything here and send messages to your sessions, which may act without asking.
Paired Macs                                       [Add a Mac]
laptop                                               [Remove]
[Add someone else's Mac]
[Connect to another Mac]
Reach this Inbox from claude.ai                     [Turn on]
    Lets an assistant on the web, such as Claude, ask you questions here and read your answers, through a relay you choose.
```

On laptop, connected to studio, in place of "Connect to another Mac":

```
Using studio's Inbox                              [Disconnect]
Sharing and claude.ai are set on studio.
```

The guest list and today's guest sentence (kept whole) show only once someone else's Mac has been added.

### Agents (the Inbox's)

```
Agents                                                        ?
Claude Code       Connected                          [Remove]
Copilot           Connected                          [Remove]
[Set up agents]
[x] Answers wake my agents
[ ] Tell me when an agent sits idle
[ ] Start sessions from Agent Inbox
    A session can run any command once one is allowed.
At most           ( 3 )   sessions at once
Session copies    Default                            [Choose…]
When I quit       ( Ask | Keep running | Stop all )
```

Only when needed:

```
Claude Code · work   Found                            [Set up]
OpenCode          Found                               [Set up]
Signed out                                           [Sign in]
Restart running chats to use it.
```

The main button reads [Update agents] after an app update and [Repair] when something is broken. On laptop, studio's block sits under a line "studio", followed by one line for laptop's own. Before piece 3, a note under studio's rows reads "Change this on studio.":

```
This Mac          Not set up                    [Set up agents]
Change this on studio.
```

"What will change" sheet, shown before Set up, Update, Repair or Remove:

```
What will change
Claude Code       Add Agent Inbox, wake hooks, 2 agents
Copilot           Remove Agent Inbox
[Apply]   [Cancel]
```

### Agent cards tab (the Inbox's)

```
Agent cards                                                   ?
[ ] Chats can make new agents
    A chat asks you before adding one.
Agents
unslop-code       On · garden-llm                    [Change]
request-post      On                                 [Change]
unslop            Off                                [Set up]
[Add by address]
Model servers                                            [Add]
garden-llm        Working                              [Edit]
```

[Change] opens in place:

```
Model server      ( garden-llm )
Daily limit       ( 200 | 1,000 )        12 today
[ ] Chats can run it without asking
[Save]   [Turn off]
```

[Turn off]:

```
Turn off unslop-code?
[ ] Also delete its settings and logs
[Turn off]   [Cancel]
```

unslop [Set up]:

```
Rules folder                                         [Choose…]
Words to keep         [            ]
Names never to send   [            ]
Model server          ( garden-llm )
[Turn on]
```

Server [Add] or [Edit] (for Claude Code and Copilot, today's "sends text to …" line shows under Kind; on Copilot, the billing line shows too):

```
Kind      ( Claude Code on this Mac | Copilot on this Mac | A server at an address )
Address   [            ]     ‹address kind only›
Key       [            ]     ‹address kind only, optional›
Model     ( sonnet )
[Check]   [Save]   [Remove]
```

### Updates (this Mac's)

```
Updates                                                       ?
Agent Inbox 3.9.0   Up to date                     [Check now]
[x] Check for updates automatically
```

Only on laptop, when studio is behind:

```
studio            3.9.0 ready                          [Update]
```

### Outside Settings

A plain browser tab shows "Some settings need the Agent Inbox app." (7 words). An empty Home shows "Connect your agents [Set up agents]" (6). The Help menu holds "Agent Inbox Guide", "Keyboard shortcuts", "What agents are told" and "Logs".

### Totals

Each block was counted by script, using the rules in the notation paragraph.

| Group | Default view | Only when needed or on a press |
|---|---|---|
| General | 40 | 0 |
| Inbox | 26 | 6 |
| Google Drive | 29 (today's) | — |
| Opening files | 26 | 0 |
| Macs | 74 | 11 on laptop |
| Agents | 55 | 20, plus 12 on laptop, plus 18 in the sheet |
| Agent cards | 35 | 67 in the panels |
| Updates | 13 | 4 on laptop |
| **Total** | **298** | — |

The total of 298 includes 50 safety words kept whole (three sentences: the paired-Mac risk, the session warning and the claude.ai relay line) and 29 words of Google Drive's unchanged text. Leaving those out, the new and moved text is about 219 words for eight groups that now cover what used to need a terminal. That compares with about 160 today. The drafts came to 292 (automatic), 338 (keep the groups) and 348 (by task), counted the same generous way: every example name, number, status word and heading counts.

## 4. Guides

### For people

1. **Where they live.** They are kept in `docs/guide/*.md` in the repo, one short page each, and bundled into the app at build time, so each page matches the app version. README shrinks to a pitch, the download link and a pointer to the guide. Commands, variables, file paths, test seams and the C rows move to `docs/dev/`.
2. **How they open.** The `?` beside each group heading opens that group's page in a side sheet next to Settings, so the switch and the steps are in view together. This also works in laptop's window, because laptop's app carries the pages. Other ways in are the Help menu → "Agent Inbox Guide", every message that names a repo file today, and the empty Home's "Connect your agents".
3. **Shape of each page.** A one-line "what it is for", numbered steps that name the exact Settings labels, "What you should see", and an "If something's off" list of three to five lines. There are no command lines, variable names or file paths.
4. **Pages.**
   1. **Get started**: install, Set up agents, your first ask, and what Home shows.
   2. **General**: look, notifications and reminders, the Dock count, Open at login, closing the window keeps the app running, plus text size and shortcuts in the menus.
   3. **Inbox**: order, Later, plans (including Hide finished on the Plans header), when notes move to Done and asks turn red, project colours, and the GitHub sign-in.
   4. **Google Drive**: today's steps, with the group's real name.
   5. **Opening files**: which app opens what, and the terminal used for sessions.
   6. **Macs**: using this Inbox from your other Mac, why studio's sharing and claude.ai are set on studio, someone else's Mac and shared projects, reaching it from claude.ai, and Open desk.
   7. **Agents**: connecting programs, the preview, Remove, a second Claude Code folder, waking and pausing, the idle question, starting sessions, and restarting chats after an update.
   8. **Agent cards**: model servers (add, check, sign in, edit), turning an agent on and what chats then see, asking a chat to make one, Change (server, daily limit, without asking), turning off, Add by address and Replace, Try it, Runs and Log.
   9. **unslop**, 10. **unslop-code**, 11. **request-post**: each agent's own setup and its "if something's off" list.
   12. **Updates**: this Mac and studio.
   13. **Something's off**: Logs, Repair, Sign in, and what each status word means.

### For agents

1. **One source.** Agents read the same `docs/guide/*.md` pages. There is no second copy to drift.
2. **How it reaches them.** The MCP server bundles the pages and adds one read-only tool. `guide()` lists the pages with one line each, and `guide({ page })` returns a page. The server instructions and the installed block gain one line: "To help the person turn something on, call guide, tell them the Settings path, and never change their settings or Agent Inbox's files yourself." The 305-line reporting block shrinks to a pointer generated from the tool definitions. The README tool table is generated from them too, so it cannot leave out `request` again.
3. **No agent writes to Settings.** Agents get no tool that flips a switch.
4. **Drift test.** A test reads every label quoted in `docs/guide/` and fails if Settings does not draw it. A renamed switch then breaks the build instead of the guide.

## 5. Left out

- People who keep model-server keys in a password manager or a shell variable have to paste the key once. Servers already set up that way keep working.
- People who wired their own program to run when they answer lose that path.
- Claude Code users who want instant delivery through channels go on using the launch flag by hand, from developer docs.
- People who want to tune the hook waits, when notes fade, or when asks turn red get fixed times, and the guide states them.
- People who use a custom Open desk command, or reach their other Mac some other way than SSH over Tailscale, lose the template.
- Copilot and OpenCode chats still ask before each agent call. Only Claude Code gets "Chats can run it without asking".
- A second Claude Code folder with an unusual name is not found, because there is no picker.
- Anyone who wants to turn every agent off in one press now turns them off one at a time.
- On Linux and Windows, closing the window still quits, and spelling languages follow the system.
- From laptop, folder pickers, Claude Code's and Copilot's sign-ins, and studio's sharing and relay key still need studio's own screen.
- A guest (someone else's Mac) never sees or changes the host's Agents, Agent cards or Macs.

## 6. Risks

1. **R is a security decision, not a UI one.** Letting a paired Mac run Set up, Remove and agent changes on studio crosses the rule in `src/viewer-remote.ts`. It needs your yes, a guest-refusal test in `test/remote-routes.test.ts`, and a security review before piece 3 ships. Without R, laptop can see studio's agents but not change them.
2. **Automatic skill links write into other programs' folders.** In November a preview made four links where two had been promised. Links must stay inside the connected programs and show in "What will change" the first time.
3. **Installing hooks from a packaged app is new.** Today the app only moves an existing set. A bad install silently stops wakes, so Repair and the Logs page must ship in the same piece. If the pause flag cannot be read, hooks must treat it as on.
4. **Setup stays in the tab** (owner's decision). The tab's rows change to the drawn ones; show their real screens before piece 5 ships, because the approved pictures drew them as a Settings group.
5. **Sign in buttons.** Checked on 2026-12-15 against the vendors' docs: Claude Code has `claude auth login` (browser sign-in) and `claude auth status` (exit 0 when signed in), https://code.claude.com/docs/en/cli-reference. Copilot CLI has `copilot login` with `--web-flow` or `--device-code`, and no status command, https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli. So the app can start both sign-ins with no Terminal. Re-check both before piece 5, and prove each sign-in from a Finder-opened app.
6. **Running the Tailscale step from the app** needs the special environment that a Finder-opened app requires (learned in 2.12.1). It is unproven for `serve`.
7. **Closing keeps the app running.** This changes what the red button does, and someone used to close-means-quit may leave sessions and the relay running. The first close says so once.
8. **Finding a second Claude Code folder** depends on how the folder is named. A false match offers a wrong row, and a miss leaves the work login out.
9. **The Dock tick and notification kinds are drawn from the code.** There may be a notification kind I missed. The idle question is studio's hook setting, so it sits in Agents and not with laptop's notification ticks.
10. **Laptop's guide pages come from laptop's app.** If laptop runs an older version than studio, a page can name a label studio does not have yet. The Updates row for studio reduces this, and the drift test covers each build only on its own.
11. **Order, Later and Group plans are stored per window origin.** Laptop's own Settings page and studio's page shown on laptop may be different origins, so a change made in one might not reach the other. This may already be true today, and it needs a check on two real Macs before piece 6.
12. **Not redrawn here:** every state of the Macs group (codes, guests, relay) and of Updates' download. The drawings show the default state only.

## 7. Build order

Every piece can ship alone after one approval of this design, and each piece adds its own guide page and labels for the drift test. Pieces are listed most valuable first.

| # | Piece | What ships | Rows | Size |
|---|---|---|---|---|
| 1 | **Guides and Help** | `docs/guide/` pages for today's Settings, the `?` on every heading, the Help menu (Guide, Keyboard shortcuts, What agents are told, Logs as a read-only page), every message that names a repo file or variable turned into a guide link, the `guide` MCP tool and its one-line pointer, the drift test, the stale names fixed, README trimmed, and `docs/dev/`. No behaviour changes. | 36, 56, 57, 59–75 | M |
| 2 | **Chats see and make agents** | "Chats can make new agents" in the Agent cards tab, and skill links that follow each agent's Turn on and Turn off (connected programs only, previewed the first time). | 1, 2, 17 | M |
| 3 | **Change studio's agents from laptop (R)** | Studio's block first in Agents and Agent cards on laptop (the Google Drive pattern), the paired routes for today's Set up agents and Start sessions controls, guests refused, the route test, and a security review. | 40, 41 | L |
| 4 | **Wake agents and choose programs** | Hooks installed by Set up, Copilot activity hooks, "Answers wake my agents" (pause), [Repair], "Tell me when an agent sits idle", a per-program [Remove] and [Set up] with "What will change", the second Claude Code folder, old agent files removed on their own, chat folders followed, and "Restart running chats to use it." | 3–7, 19, 22, 35, 39, 52, 53, 70 | L |
| 5 | **Agent cards setup in the tab** | Model servers reworded, [Edit], Sign in and the Copilot check, the unslop Set up form, [Change] (server, daily limit, "Chats can run it without asking"), Turn off with the delete tick, Add by address with [Replace], and Try it, Forget these runs and Log on the agent page. | 8, 11–16, 18, 37, 43, 44, 58 | L |
| 6 | **General, Inbox and sessions** | Notification ticks and reminders that stop for ended sessions, the Dock count, Open at login moved, the GitHub row with Sign in, the hints, When I quit, remembered new-session choices, the session wording, project Colour…, the Single-key switch, and View → Reset layout. | 20, 24–27, 29, 31, 33, 49, 51, 64, 65 | M |
| 7 | **Macs and Updates** | One Mac name, the Tailscale step run by the app, the relay as steps, Open desk without a template, Update studio from Updates, plain update wording, the sharing-changed banner, the browser-tab line, "Open sessions in", and keep-running-after-close on macOS. | 21, 32, 42, 45–48, 50, 54, 55 | M |

Rows not listed need no build: they are dropped, developer docs, or guide-only rows covered by piece 1 (9, 10, 23, 28, 30, 34, 38). Pieces 2, 4 and 5 work on studio's own window as soon as they ship. They reach laptop once piece 3 is in, and each one adds its routes to the R list when it ships.

## Completeness check

Checked on 2026-12-15 against the inventory and `agent-inbox-claude` `main` at `b0672485`, read only.

1. **Coverage.** All 75 rows (A 31, added A 8, B 18, added B 1, D 17) map one to one onto rows 1 to 75. None was missing, so no row was added.
2. **Row 3, wake hooks.** A set Setup did not write still needed a terminal (today's "Run Agent Inbox's hook installer in a terminal", `public/agents.js:240`). It now shows "Set up by hand [Replace]", previewed in "What will change" and backed up.
3. **Row 16, Add by address.** [Replace] is limited to meshctl's existing move rule: the same agent id, signed by the pinned key. Before this, a look-alike card could take over an agent. A name taken by a different agent now gets a free name, which removes "That option is for a terminal" (`public/mesh-setup.js:90`).
4. **Row 20, GitHub.** "Not installed" now leads to GitHub CLI's installer, not a command, and on laptop it reads "Not installed on studio".
5. **Row 22, program folders (automatic).** As written, it could not be built: a Finder-opened app does not see shell settings. It now reads them from the login-shell environment the app already captures to start sessions (`electron/shell-env.cjs`).
6. **Row 26, new-session defaults (automatic).** Remembering every choice had a safety cost, because "Edits in the worktree" (edits without asking) would carry into the next session unseen. The mode now always starts at "Ask for everything".
7. **Row 43, Add by address.** Today's reach lines ("What you send it leaves this Mac." and the two others) and the unverified-card line were not mentioned. They are now kept unchanged and marked *safety*.
8. **Row 44, server form.** Copilot's model hint no longer says "under /model". "sends text to …" and the billing line are marked *safety*.
9. **Row 45, sharing.** "Funnel … become guide steps" would have kept a terminal step. Turning Funnel off is now a button that asks first and touches only the Inbox's address. Today's Funnel sentence stays, and the guest share is a step on Tailscale's own web page.
10. **Row 46, relay.** The design had dropped today's data-sharing hint (`public/relay-settings.js:21`). Its first sentence is back, whole, in the Macs drawing and marked *safety*. The key gets [Copy]. The relay address field stays because there is no built-in relay yet.
11. **Row 47, Open desk (automatic).** This could not happen without a choice by the person: SSH needs Remote Login on studio, a security setting the app must not flip. It is now "automatic + guide": the Macs guide has the step, and a failure names it.
12. **Row 52, old agent files (automatic).** These are now listed in "What will change". The clean-up (`scripts/prune-runtimes.sh`) does not read a second Claude Code folder's settings, so removing files with no button would break that folder's hooks. It must read that folder first.
13. **Row 58 and risk 5, sign-in.** Checked against the vendors' docs: Claude Code has `claude auth login` and `claude auth status`, and Copilot CLI has `copilot login` but no status command. Both sign-ins start from the app with no Terminal. The claim "Check now tests Copilot's sign-in" is dropped because a test call would be billed to the Copilot plan. A signed-out Copilot now shows [Sign in] after a failed call.
14. **Safety words checked against the code.** These match today's strings exactly: the paired-Mac sentence (`public/remote-settings.js:21`), the session sentence (`public/launch-settings.js:39`), the guest sentence (`remote-settings.js:23`, kept by row 67), the Google Drive text (`public/shared-settings.js:36-37`), and "sends text to Anthropic/GitHub Copilot" and the billing line (`public/mesh-setup.js:26-35`). "Chats can run it without asking" is new, and its label carries the safety words.
15. **Word counts, recounted by script.** Agents' only-when-needed lines are 20, not 19. Adding the relay sentence (22 words) takes Macs to 74 and the default view to **298**, which includes 50 safety words in three sentences. New and moved text stays at 219. The decision counts are unchanged (control 38, guide only 18, automatic 13, developer docs 4, drop 2). The laptop counts were wrong: they are now 33 outright, 28 after R, 3 set on studio and 11 n/a or laptop's own, and the summary line is corrected.
16. **Reach from laptop.** Every row now either works from laptop or says where to go. Rows 20 and 47 gained "on studio" wording. Nothing else changed.
17. **No person-facing text** in the drawings or labels names an environment variable, file path or command, and the design has no bring-your-own field. The Key field is the only way in for a server at an address, so it is not an alternative path. The commands named in risk 5 and in this section are evidence for the builder and are never shown to the person.
