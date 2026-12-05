# Model servers

A **model server** is an OpenAI-compatible backend that the local agents (`unslop` and
`unslop-code`) send their model calls to, or [Claude Code on this Mac](#claude-code-on-this-mac),
or [Copilot on this Mac](#copilot-on-this-mac).
An agent a chat makes from a card file names one too ([docs/made-agents.md](made-agents.md)).
You add it once, by name, and each agent's profile names it. When the server's address or key
source changes, you change it in one place, and every agent that names it picks the change up on
its next call.

The servers live in `<mesh dir>/mesh/servers.json` (mode 0600 in a 0700 folder). `<mesh dir>` is
`~/.agent-inbox` unless `AGENT_INBOX_MESH_DIR` (or `AGENT_INBOX_DB`) says otherwise. `meshctl` is
the only thing that writes it; the agents only read it.

```json
{
  "schema": 1,
  "servers": {
    "box": { "baseUrl": "https://models.example/llm", "apiKey": { "file": "/Users/you/.keys/box" } },
    "cc": { "kind": "claude-code" },
    "pilot": { "kind": "copilot" }
  }
}
```

- A **name** is 1 to 40 lower-case letters, digits or `-`, starting with a letter or digit.
- **`baseUrl`** is `https://`, or `http://` on a loopback address only (`127.0.0.1`, `[::1]`), with
  no credentials, query or fragment. The agents call `<baseUrl>/v1/chat/completions`.
- **`apiKey`** says where the key comes from, never the key itself: `{ "file": "/absolute/path" }`
  (a 0600 file you own), `{ "command": ["/absolute/path", "arg"] }` (run without a shell; its
  output is the key) or `{ "env": "NAME" }`. Leave it out when the server needs no key.
- **`kind`** is `"claude-code"` or `"copilot"`, alone in its server: Claude Code or Copilot on
  this Mac, with no address and no key (below). Another kind, or a kind beside `baseUrl` or
  `apiKey`, is refused.
- At most 32 servers. A server holds only `baseUrl` and `apiKey`, or only `kind`, and the file
  only `schema` and `servers`. A file that breaks any rule is refused whole; the message names the
  rule, never a value from the file. A build older than the one that knows `kind` refuses a file
  that holds one, and any build without the `copilot` kind, the current release included, refuses
  the whole file when it holds a Copilot server. Either way no agent can use any server, those
  the app's own runtime starts included: update meshctl and the agents' checkout (`packages/mesh`)
  before you add a Claude Code or Copilot server. An app older than the one whose screens know the
  `copilot` kind refuses the server list too: on a Mac whose servers file holds a Copilot server it
  shows no servers, only `That did not work (output).`, until the app is updated.

## In the app

The app's Agent cards tab has a **Model servers** section that runs these same commands, a dry
run first, in the app's own window on the Mac that runs the agents (never in a browser or from
another Mac). Each server shows its address, where its key comes from and the agents that name
it, with **Check** (`server check`: reachable and how many models, or why not) and **Remove**,
which asks first. **Add a server** first asks **What kind**, one of three in this order: **Claude
Code on this Mac**, **Copilot on this Mac** or **A server at an address** (chosen when the page
opens). A server at an address takes a name, an
address and either no key or a key file picked in the app's own file dialog (the app keeps the
file's path in the main process; the page sees only its name). A key from a command or a variable
is added with `meshctl`. **Make it a server** turns an agent's inline settings into a server
(`server add --from <agent> --move`). Setting up unslop-code, or **Change server** on its page or on
the page of an agent made on this Mac ([docs/made-agents.md](made-agents.md#change-its-server-and-model)),
picks a server and a model from the server's own list. Each of those pages says what the agent runs
on, for example `Runs on studio · sonnet`, and **Change server** opens with that server and model
chosen (a model the server does not list leaves its list unchosen). The commands below stay the way to do everything else.

A [Claude Code](#claude-code-on-this-mac) server takes only a name; the page says `Uses the Claude
Code you are signed in to. No key to enter.`, and Save runs `server add <name> --claude-code`, a dry
run first, then checks the new server. Its row reads `Claude Code on this Mac · sends text to
Anthropic`, then the agents that name it. Its **Check** says:

- `ready · signed in · 3 models` when the program is found and signed in;
- `Claude Code was not found on this Mac.` (`no-program`);
- `Claude Code is not signed in, or could not start from the app. Run claude in a terminal and
  sign in.` (`signed-out`; the command reports any failure of its sign-in question this way,
  including a program that cannot start under the app's short `PATH`);
- `Claude Code did not answer in time.` (`timeout`).

Setting up an agent on such a server offers `haiku`, `sonnet` and `opus`, in that order. When its
check fails, the list still offers the three, with the check's words under it.

A [Copilot](#copilot-on-this-mac) server also takes only a name; the page says `Uses the Copilot
you are signed in to. No key to enter. Each call is billed to your Copilot plan.`, and Save runs
`server add <name> --copilot`, a dry run first, then checks the new server. Its row reads `Copilot
on this Mac · sends text to GitHub Copilot`, then the agents that name it. Its **Check** only runs
the program, so it never says signed in, reachable or how many models:

- `copilot <version> found · sign-in is not checked here` when the program is found, with the
  version it printed (at most 40 characters), or `copilot found · sign-in is not checked here`
  when it printed none;
- `Copilot was not found on this Mac, or could not start from the app.` (`no-program`);
- `Copilot did not answer in time.` (`timeout`).

Setting up an agent on such a server, or **Change server** to it, has no list of models. The page
shows the field to type the model's name at once, without waiting for the check, with `Type the
model’s name as Copilot shows it under /model. Each call is billed to your Copilot plan.` under it,
and the check's words too when the check fails. A name that breaks Copilot's rule is refused on the
page before any command runs, an empty field included: `A Copilot model name is 1 to 64 letters,
digits, ".", "_", ":", "/" or "-", and does not start with "-".` On **Change server** to the server
the agent uses now, the field holds the model it uses now; otherwise it starts empty.

### A key the app cannot read

The app runs these commands with a short fixed environment (`PATH`, `HOME`, and a few others), not
your shell's. So **Check** in the app can fail on a key where `server check` in a terminal works:

- A key from a variable is not visible to the app.
- A key from a command works only if the command needs nothing from your shell. A command that
  reads a token from a variable, or finds a tool through your `PATH`, gives no key there.

You can still set up an agent on that server in the app: it asks you to type the model's name
instead of picking it from the server's list.

To let the app read the key too, use a key file (`server set <name> --key-file …`). For a key from
a command, you can instead make the command load your shell's settings first. No command writes a
command source, so edit the server's `apiKey` in `servers.json` by hand. With zsh, put
`/bin/zsh -c 'exec "$@"' zsh` in front of the command:

```json
"apiKey": { "command": ["/bin/zsh", "-c", "exec \"$@\"", "zsh", "/usr/local/bin/keytool", "read", "box"] }
```

A zsh started this way reads `~/.zshenv` and no other startup file of yours, so the variable the
command needs must be exported there (`export NAME=…`).

## How an agent names a server

A local agent's profile (`<mesh dir>/mesh/wrappers/unslop.json` or `unslop-code.json`) holds
either `"server": "<name>"` or its own inline `baseUrl` (with an optional `apiKey`), never both.
A profile with both, or with neither, is refused when the agent starts, with a message that names
the profile and the rule. `model`, `sampling` and the other keys stay in the profile as before.
Inline profiles keep working exactly as they did. An agent made with `meshctl new` names its server
and model in its description instead; `meshctl change <id> --server <name> --model <model>` changes
them ([docs/made-agents.md](made-agents.md#change-its-server-and-model)).

The agent reads the server's entry when it starts. Every minute it reads the entry again; when
the entry changed or is gone, it stops (its log says `stopped (server)`), and the next call starts
it with the new settings. It reads its profile again too: when the profile names another
server or model (`meshctl enable --<agent> --server <name> --model <model>`, or **Change server** in
the app), it stops (`stopped (profile)`), and the next call starts it on those. An agent with an inline profile never reads `servers.json`.

## The commands

Use Node 24 (`fnm use 24`) and run them from a checkout as `npm run meshctl -- …`, or with the
app's own `~/.agent-inbox/bin/meshctl`. Every command that writes is a dry run until you add
`--apply`.

### See what you have

```sh
npm run meshctl -- server list
```

Expect one line per server: `Server box: https://models.example/llm; key: file; agents: unslop-code.`
A Claude Code server reads `Server cc: Claude Code on this Mac; agents: unslop.`
The key is shown by its kind only (`file`, `command`, `env` or `none`). A last line names the
agents whose profiles still hold inline settings, which you can turn into a server (below).
`meshctl status` prints the same server lines and, for each local agent, the server its profile
names.

### Add a server

```sh
npm run meshctl -- server add box --base-url https://models.example/llm --key-file ~/.keys/box
npm run meshctl -- server add box --base-url https://models.example/llm --key-file ~/.keys/box --apply
```

For a server at an address, give exactly one of `--key-file <path>` (an absolute path to a regular
file you own, mode 0600; meshctl checks it and never reads it), `--key-env <NAME>` or `--no-key`.
The dry run says what it would write: the name, the address and the key's kind. A name that is
already there is refused; `server set` changes it. A Claude Code server takes none of these: see
[Claude Code on this Mac](#claude-code-on-this-mac).

### Turn an agent's inline settings into a server

```sh
npm run meshctl -- server add box --from unslop --move
npm run meshctl -- server add box --from unslop --move --apply
```

This copies the unslop profile's `baseUrl` and `apiKey` source into a new server named `box`,
printing neither value. With `--move` it also rewrites the profile to name `box`: `server` takes
`baseUrl`'s place, `apiKey` goes, every other key stays, and a backup of the old profile is
written beside it. Without `--move` the profile is left as it is. It is refused when the profile
already names a server, still holds `FILL IN` values, or cannot be read.

### Point an agent at a server, or change its model

```sh
npm run meshctl -- enable --unslop-code --server box --model coder-next
npm run meshctl -- enable --unslop-code --server box --model coder-next --apply
```

- When the profile does not exist yet, it is written with `server`, `model` (the one given, else
  the agent's default) and the agent's other template keys. unslop's profile also needs `skill`,
  which stays yours to fill in.
- When it exists, only `server` and `model` are set, the inline `baseUrl` and `apiKey` are
  removed, every other key is kept, and a backup is written beside it. The dry run names the keys
  that change, never their values.
- `--model <name>` alone changes only `model`. A model name is 1 to 64 letters, digits, `.`, `_`,
  `:`, `/` or `-`.
- Without either option, `enable` works as before. `enable --unslop-code` copies unslop's inline
  settings as it always has; when unslop's profile names a server, the new profile names the same
  server instead.

### Change or remove a server

```sh
npm run meshctl -- server set box --base-url https://models.example/v2 --apply
npm run meshctl -- server set box --key-env BOX_KEY --apply
npm run meshctl -- server remove box --apply
```

`set` changes the address, the key source, or both, keeping a backup; the agents that name the
server stop within a minute and start with the new settings on their next call. `remove` is
refused while an agent that is on names the server; point that agent at another server first, or,
for a made agent, remove it (`meshctl remove <id> --apply`).
An agent that is off keeps its settings but does not hold a server: `remove` goes through and
says that the kept settings still name it, and turning that agent on again needs `--server`.
Removing the last server deletes `servers.json` (keeping a backup).

### Ask a server which models it has

```sh
npm run meshctl -- server check box
```

For a server with an address, this sends one `GET <baseUrl>/v1/models`, with the key when the
server has one, to the server's own address (a Claude Code server is checked without the network:
see [below](#claude-code-on-this-mac)). It follows no redirect, waits at most 10 seconds, reads at most 256 KiB and writes
nothing. Expect `reachable` and the model ids, quoted under a line that says they come from the
server and are unverified; only ids that are plain model names are listed (at most 50, sorted).
Otherwise it names a class of failure and exits 1: `unreachable`, `unauthorized`,
`not-a-model-server` (another answer, a redirect, or too much), `timeout`, or `key` (the key
source gave no usable key, so nothing was sent).

**If something's off**

- An agent exits at once and its log says `the profile names the server box, which
  mesh/servers.json does not hold`: run `server list`, then `server add box …` or point the agent
  at a server that exists.
- An agent says its profile `holds both server and an inline baseUrl or apiKey`: run
  `enable --<agent> --server <name> --apply`, which removes the inline keys.
- `server list` says `servers.json` is refused: the reason names the broken rule. Fix the file by
  hand or move it aside, then add the servers again.
- `server check` says `unauthorized`: the key source gives a key the server refuses; `server set
  <name> --key-file …` changes the source.

## Claude Code on this Mac

A server can be the Claude Code program installed on this Mac instead of an address. It has no
address and no key. An agent that names it makes each model call by running `claude` once, with
the account `claude` is signed in with. No `ANTHROPIC_*` variable is passed on.

The agent's privacy screen runs first, as for any server. What passes it goes to Anthropic: for
unslop the draft and its rules, for unslop-code windows of 20 lines around each added line.

```sh
npm run meshctl -- server add cc --claude-code
npm run meshctl -- server add cc --claude-code --apply
npm run meshctl -- server check cc
npm run meshctl -- enable --unslop-code --server cc --apply
```

- `add` is a dry run until `--apply`. It says the server is `Claude Code on this Mac (its model
  calls run the claude program; the text goes to Anthropic)`. `--claude-code` takes no address,
  key option, `--from` or `--move`.
- `server check cc` sends nothing over the network and makes no model call. It finds the program
  and asks it whether you are signed in (`claude auth status`, of which it reads only that). Expect
  `Server cc (Claude Code on this Mac): ready; signed in; 3 models.` and the three names.
- The models are `haiku`, `sonnet` and `opus`. `enable --server cc` sets `sonnet` unless you give
  `--model`, or the profile already names one of the three. Any other model name is refused, and
  a `sampling` key in such a profile is ignored.
- `server set` is refused for such a server: it has nothing to change. `server remove` works as
  for any server.

### What a call runs

Each call runs without a shell, in an empty folder of its own (`<mesh dir>/mesh/claude-cwd`), with
the text on standard input:

```sh
claude -p --safe-mode --tools "" --system-prompt-file <file> --model <model> --no-session-persistence --output-format json
```

- The agent's instructions go in `<file>`, a new 0600 file in that folder that is deleted when the
  call ends, whatever the outcome, so they never appear on the command line, where other
  processes on the Mac could read them.

- `-p` prints one answer and exits, and `--output-format json` makes that one JSON object. The
  agent reads the answer and the token counts from it.
- `--safe-mode` switches off your CLAUDE.md files, skills, plugins, hooks and MCP servers, and
  keeps the sign-in. `--tools ""` gives it no tools. `--no-session-persistence` keeps no session.
- The program gets only `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG` and `LC_ALL`.
- One call may take at most 120 seconds. An error the program reports is never taken as an
  answer, and a usage limit (429) fails the task.
- The program's start-up counts as model time in the agent's daily budget.

The agent looks for `claude` in each folder on its `PATH`, then in `/opt/homebrew/bin`,
`/usr/local/bin`, `~/.local/bin`, `~/.claude/local` and `~/.npm-global/bin`. The first one found
must be a file you or root own that no one else may change; otherwise none is used. No command
prints where it was found.

### Time

For any server, a task may run up to 600 seconds. `--timeout` still defaults to 280; give up to
600 for a large change, and give the shell that runs the command a limit above it. unslop-code
stops about 5 seconds before the limit and keeps the files it already decided; the rest are
reported as not reached. unslop gives the original back.

**If something's off**

- `server check` says `no claude program found (looked in PATH and the usual places)` (`no-program`
  in `--json`): install Claude Code, or link `claude` into one of the folders above. An agent that
  finds none exits at once and says so.
- It says `not signed in (run claude once and sign in)` (`signed-out`): run `claude` in a terminal,
  sign in, then check again.
- An app before 2.24.0 does not know this kind: it shows such a server with `no key` and a blank
  address. A ready server checks as `reachable · 3 models`; a check that finds no program or no
  sign-in says `That did not work (output).`, and one that timed out says `The server did not
  answer in time.` Use `server check` in a terminal, or update the app.

## Copilot on this Mac

A server can be the GitHub Copilot command (`copilot`) installed on this Mac instead of an address.
It has no address and no key. An agent that names it makes each model call by running `copilot`
once, signed in with your own Copilot plan: the account `copilot login` stored. No token variable
(`COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`) is passed on, so the call uses that stored
sign-in or fails.

The agent's privacy screen runs first, as for any server. What passes it goes to GitHub Copilot,
and from there to the company whose model you name, under GitHub's terms for Copilot: for unslop
the draft and its rules, for unslop-code windows of 20 lines around each added line. Each call is
billed to your Copilot plan.

```sh
npm run meshctl -- server add pilot --copilot
npm run meshctl -- server add pilot --copilot --apply
npm run meshctl -- server check pilot
npm run meshctl -- enable --unslop-code --server pilot --model <name> --apply
```

- `add` is a dry run until `--apply`. It says the server is `Copilot on this Mac (its model calls
  run the copilot program)`, and in the same line `Each call sends the agent's instructions and
  text to GitHub Copilot, on your Copilot plan.` `--copilot` takes no address, key option,
  `--from`, `--move` or `--claude-code`.
- The model is a name you give, and it is needed: 1 to 64 letters, digits, `.`, `_`, `:`, `/` or
  `-`, as for a server at an address, and not starting with `-` (it would read as a switch). There
  is no default and no fixed list, because GitHub's list changes; use a name Copilot shows under
  `/model` in an interactive `copilot` session. `enable --server pilot` without `--model` keeps
  the profile's model name only when the profile already names a Copilot server; coming from a
  server at an address or a Claude Code server (whose `sonnet` Copilot may not know), it is
  refused (`A Copilot server needs --model with a model name, for example the one Copilot
  shows under /model.`). A name Copilot does not offer you fails the call. A `sampling` key in such
  a profile is ignored, and so is the request's token limit.
- `server check pilot` sends nothing over the network and makes no model call. It finds the
  program and reads its version (`copilot --version`). Copilot has no way to say whether it is
  signed in without a model call, so the check does not claim it: expect `Server pilot (Copilot on
  this Mac): ready; copilot <version> found; its sign-in is not checked here (the first model call
  proves it); no list of models (use a name Copilot shows under /model).`
- `server set` is refused for such a server: it has nothing to change. `server remove` works as
  for any server.
- An agent makes one call at a time on such a server; a made agent rejects a second task while one
  runs as busy.

In the app, **Add a server** offers **Copilot on this Mac** too, its row has **Check** and
**Remove**, and unslop-code is set up on it with a typed model name: see [In the app](#in-the-app).

### What a Copilot call runs

Each call gets a new private folder, `<mesh dir>/mesh/copilot-call/<16 hex>/` (0700), which is
removed when the call ends, whatever the outcome, with everything Copilot wrote in it. A folder
left by a caller that died mid-call (a crash, a kill) is removed when an agent next starts on the
server or makes a call, once it is over three minutes old. A trial run (`new --try`) keeps its
folder in the system's temporary folder instead: stopped with Ctrl-C it removes it, and after a
kill it stays there until the system clears that folder. The call runs without a shell, with
the text on standard input:

```sh
copilot -s --model <model> --agent inbox --excluded-tools <every tool> --disable-builtin-mcps   --no-custom-instructions --no-ask-user --no-auto-update --disable-client-telemetry --no-color   --sync-session=off --dynamic-retrieval skills=off --log-dir <call>/logs   --usage-output-file <call>/usage.json
```

- `COPILOT_HOME` is the call's own `home/` folder, so none of your Copilot settings, instructions,
  custom agents or MCP servers in `~/.copilot` are read. It does not cover Copilot's program cache
  in `~/Library/Caches/copilot` (the unpacked program, settings an organisation manages, feature
  switches): that folder is shared with your own Copilot, and each call reads and writes it. The
  agent's instructions go in
  `home/agents/inbox.agent.md`, a new 0600 file with no tools (`tools: []`), so they never appear
  on the command line. At most 30,000 characters fit there (Copilot's limit); a longer system
  message fails the call before anything runs.
- Copilot's own system prompt cannot be replaced: the agent's instructions are added to it as a
  custom agent's text, below Copilot's own rules.
- `--excluded-tools` names every tool Copilot has (shell, file reading and editing, search, web
  fetch, sub-agents, memory), so the model can only answer in text. `--disable-builtin-mcps` turns
  off the built-in GitHub MCP servers and `--no-custom-instructions` the AGENTS.md family.
  `--sync-session=off` keeps the session out of your GitHub account's history, and
  `--dynamic-retrieval skills=off` stops Copilot from offering the model the skills in your own
  skill folders. `--no-auto-update`,
  `--disable-client-telemetry` and `--no-color` keep the run plain.
- The program works in the call's empty `cwd/` folder and gets only `PATH`, `HOME`, `USER`,
  `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `LC_ALL`, `COPILOT_HOME` and
  `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`. That last one stops Copilot from running your login shell
  (`bash -l`) to read what your profile exports, which can hold tokens and slows every call.
  `server check` sets it too.
- The answer is what it prints, less one trailing newline, and nothing else is changed: a fenced
  answer keeps its fence, as on any other server. An empty answer fails the call. The token counts come
  from `usage.json`.
- One call may take at most 120 seconds. At the limit the program is killed with everything it
  started (the npm-installed `copilot` is a small loader that starts the real program).
- A model Copilot refuses, a missing sign-in and a used-up plan all end the program with an error
  before any answer; the agent reports `backend-request` (the same word as for a model a Claude
  Code server refuses) and never its error sentence. Run one prompt in `copilot` yourself to see why.

The agent looks for `copilot` by the rule it uses for `claude`: each folder on its `PATH`, then
`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin` and `~/.npm-global/bin` (not
`~/.claude/local`, which is Claude Code's own folder). No command prints where it was found. When
the file found starts with `#!/usr/bin/env node`, as the npm install does, it is run with the
agent's own Node rather than whichever `node` comes first on `PATH`.

**If something's off**

- `server check` says `no copilot program found that runs (looked in PATH and the usual places)`
  (`no-program` in `--json`): install the Copilot command, or link `copilot` into one of the
  folders above. An agent that finds none exits at once and says so.
- Calls fail with `backend-request`: run `copilot` in a terminal, check `/model` lists the model
  you named and that you are signed in (`/login`), then try again.
- The app's Model servers section shows no servers, only `That did not work (output).`: an app
  older than the one whose screens know this kind refuses a servers file that holds a Copilot
  server. Update the app; the command line works meanwhile.

## Output for programs (`--json`)

`enable`, `disable`, `add`, `remove`, `server add`, `server set` and `server remove` take `--json`.
They then print one JSON object and nothing else, with the same exit codes (`add` adds `card`, a
summary of the card: [`docs/mesh-call.md`](mesh-call.md#output-for-programs-add---json---expect-pin-and-remove---json)):

```json
{ "applied": false, "steps": ["Would add the server box to …/servers.json, at https://models.example/llm, key: file, keeping every other server (and a backup beside it)."] }
```

- `applied`: true only when `--apply` was given and the command ended with exit 0 (also when
  there was nothing to do).
- `steps`: each step's first line, as the text output prints it. A profile's body, a template or
  a shim's text is never included.
- `refused` (only when it was refused or a step failed): the reason, as the text output words it.
- `notes` (only when there are some): other lines the text output prints, such as `Nothing to do.`
  or a note about a routing skill.
- A usage error (exit 2) prints the usage text on stderr and no JSON.

`server list --json` prints `{ "servers": [{ "name", "kind", "baseUrl", "key", "agents" }],
"inline": ["<agent>"], "refused"?: "<reason>" }`. `server check --json` prints `{ "server", "kind",
"baseUrl", "key", "reachable", "failure"?, "models": [], "skipped" }`, or `{ "server", "refused" }`
when the server cannot be checked. `kind` is `"http"` for a server with an address,
`"claude-code"` for Claude Code on this Mac and `"copilot"` for Copilot on this Mac; the last two
carry `"baseUrl": ""` and `"key": "none"`. A Claude Code check's `failure` is `no-program`,
`signed-out` or `timeout`, and its `models` are `haiku`, `opus` and `sonnet` when it is ready. A
Copilot check's `failure` is `no-program` or `timeout`, its `models` are always `[]`, and a ready
one adds `"version"` when the program printed a plain version number.

## What is never printed

No command prints a key, a key file's path, a key command or a key variable's name, in any mode,
JSON included. No meshctl output, agent log or run record holds the claude or copilot program's
path, the text sent to it, its raw answer or its error output, or anything from `claude auth
status` but whether you are signed in, or from `copilot --version` but a plain version number. A server's address is printed only by `server list`, `server check`, `status`, and
the dry run or result of the `server add` or `server set` that was given it. Model ids from
`server check` are untrusted text, printed quoted under a fixed header. `disable --purge` of an
agent never touches `servers.json`.

The implementation notes are in [`docs/architecture/mesh.md`](architecture/mesh.md#model-servers).
