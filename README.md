# Agent Inbox

[![CI](https://github.com/shariqh/agent-inbox/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/shariqh/agent-inbox/actions/workflows/ci.yml)
[![Node 24](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**A local command center for questions, plans, and live status from coding agents.**

Agent Inbox gives Claude Code, GitHub Copilot CLI and OpenCode one shared place to surface
decisions, handoffs, notes, milestones, and multi-step plans. You respond in the
Electron app; agents pick the response up through MCP and continue working.
The app opens on Home: the requests waiting on you, the first one open beside
the list, then a card for each session, the plans still in progress, what just
landed, and a Today ribbon of each project's activity.

![Agent Inbox showing a synthetic decision queue, plan row, response options, and live agents](docs/assets/agent-inbox-overview.png)

The app is local-first infrastructure, not another agent: its core data path has no
model calls, hosted service, or telemetry. An agent you point at Claude Code sends
that agent's text to Anthropic, with the account `claude` is signed in with, and one
you point at Copilot sends it to GitHub Copilot, on your Copilot plan; Agent Inbox
itself still makes no model calls.

## Download

Agent Inbox is not published to npm. When a public release is available, download the
matching macOS DMG, Linux AppImage, or Debian package from
[GitHub Releases](https://github.com/shariqh/agent-inbox/releases).

- **macOS 13.5 (Ventura) or later:** download `Agent-Inbox-vX.Y.Z-arm64.dmg` and drag
  **Agent Inbox** to Applications. The app requires a Mac with Apple silicon and carries
  its own Node 24 agent runtime.
  Intel Macs stay on [v1.8.0](https://github.com/shariqh/agent-inbox/releases/tag/v1.8.0),
  the last version for them.
- **Linux:** an x64 or arm64 AppImage or Debian package. The
  [installation guide](docs/INSTALL.md) has the supported systems and the checks to run.

On first launch, open **Settings → Agents** and press **Set up agents**, then start a new
chat. The guide below walks through it.

## Read the guide

The same pages are in the app under **Help → Agent Inbox Guide**.

- [Get started](docs/guide/get-started.md): install, connect your agents, see your first ask
- [General](docs/guide/general.md): appearance, motion and keyboard shortcuts
- [Inbox](docs/guide/inbox.md): the order of asks, Later, and grouping plans
- [Projects](docs/guide/projects.md): a picture for each project in the rail
- [Google Drive](docs/guide/google-drive.md): open a card's files on your other devices
- [Opening files](docs/guide/opening-files.md): which app opens links, documents and terminals
- [Macs](docs/guide/macs.md): use this Inbox from your other Macs, or theirs from this one
- [Agents](docs/guide/agents.md): connect Claude Code, Copilot and OpenCode
- [Updates](docs/guide/updates.md): check for and install new versions
- [Agent cards](docs/guide/agent-cards.md): helper agents your chats can call
- [unslop](docs/guide/unslop.md), [unslop-code](docs/guide/unslop-code.md) and [request-post](docs/guide/request-post.md): the built-in agents
- [Something's off](docs/guide/something-off.md): what each status word means

## What else it does

**Messaging a running session.** Each session's card on Home has a **Message** button. Before
you send, the composer says whether the message arrives now or when the session next checks
Agent Inbox, and afterwards it shows whether it was picked up and what the agent did about it.
You can withdraw a message the session has not yet acknowledged.

**Unsent drafts.** An answer you typed but did not send survives a reload, a closed window and
an app restart. It stays on this Mac for 30 days, and nothing is sent for you. If the request
changed meanwhile, the draft is kept with the reason, under **unsent responses**.

**PR previews.** When GitHub reports a successful preview deployment for a pull request's
current commit, its approval card shows a **Preview** link beside the PR.

**Dependencies in Plans.** When a plan or a step waits on open GitHub issues or on other steps,
Plans shows a quiet "waits on" chip and, in **Plan flow**, what each step waits on and what it
unblocks. A dependency never counts as a request for you.

**Links in cards.** Agent text links GitHub references such as `owner/name#12`, web addresses
and file paths. Each open card lists them in a **Links** strip, and **Settings → Opening files**
chooses which app opens them.

## For developers

Building from source, the architecture, the security model, the MCP tools, environment
variables and the long-form description of each feature are in
[`docs/dev/README.md`](docs/dev/README.md). Read [CONTRIBUTING.md](CONTRIBUTING.md) and
[CLAUDE.md](CLAUDE.md) before changing code.

## Project links

- [Downloads](https://github.com/shariqh/agent-inbox/releases)
- [Installation](docs/INSTALL.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Issue tracker](https://github.com/shariqh/agent-inbox/issues)

## License

[MIT](LICENSE)
