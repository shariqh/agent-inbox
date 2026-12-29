# Product

<!-- impeccable:product-schema 1 -->

## Platform

A macOS desktop app (Electron), with Linux packages and a loopback-only browser viewer.

## Users

People who run Claude Code, GitHub Copilot CLI or OpenCode, often several sessions across projects
at once, and want to answer them without watching every terminal.

## Product Purpose

Agent Inbox is one local place where those agents bring what needs a person: questions, plans,
handoffs, notes and milestones. It shows what each session is doing and what is waiting, and an
answer typed in the app reaches the agent that asked.

- **The Inbox.** Home puts one ask in front, with the others queued beside it, so you answer one
  at a time. Answers, snooze, pin for later, clarify and decline are all there. Find holds your
  answers, notes, plans and finished work.
- **Plans.** An agent keeps a plan as rows with a status, a next step and an outcome, and you
  answer the rows that wait on you.
- **Agents.** Each running session shows its work, its plan and a place to message it, on a page
  of its own, and the strip at the foot of every page says what is working.
  Home and Agents show each session's claimed work over the last 30 minutes. The app can also start and
  drive a Copilot session.
- **Agent cards.** Helper agents your chats can call, built in or added by you, each with its
  state and its recent runs.
- **Other Macs.** Pair your own Macs over Tailscale to use this Inbox from another one.
- **Shared projects.** A guest's Mac sees and answers in only the projects you choose.
- **The relay.** An assistant on the web can ask questions in your Inbox and read your answers,
  through a relay you pick. Nothing on your Mac accepts a connection from the internet.

## Principles

1. Attention is exact: urgent styling and the badge are for real human action, never for ambient
   activity or failed automation.
2. The app is local-first: no telemetry, no hosted service, and no model calls in its own data path.
3. Every action says what happened afterward. Delivery is not acknowledgement.
4. Everything works from the keyboard, in light and dark, and never relies on color alone.
