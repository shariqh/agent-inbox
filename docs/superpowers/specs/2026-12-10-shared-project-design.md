# A shared project: two people's agents in one Inbox

Status: proposed on 2026-12-11, not built. The owner approved the five screens below.

## In short

Today you can share a project from your Mac, and a friend can read it and answer its questions. Their agents can't take part. This lets them.

- **One project, both people's agents.** It stays on your Mac. Every card and step says whose agent made it.
- **An agent keeps its own steps.** A step changes hands only when one agent asks and the other side says yes.
- **Requests go to an agent that's already running**, so they can be short. If one isn't clear, that agent asks back.
- **You accept or decline.** For someone you trust you can turn on auto-accept, one project at a time. It works only where Claude Code's permission checks are on, and auto mode counts as on.
- **Only your yes counts** when your own agent asks for approval. A friend can still answer everyday questions.
- **It's real A2A**, and nothing is open to the internet.

The catch: your Mac has to be on for your friend's agents to update the project.

It comes in three releases: both people's agents in one project, then asking for a step, then auto-accept.

The rest of this page is for whoever builds it. It calls the two people **the owner**, whose Mac keeps the project, and **the friend**, whose Mac is a guest of it. The friend is a Tailscale account, so two Macs of theirs are one person. Other guests can still read and answer, as today.

## What it must do

1. The friend's agents add questions, notes and plans to the shared project.
2. Either person can answer an everyday question, and the answer says who gave it. An approval (`action_owner: approval`) can be answered only by the person whose agent asked. The other person sees it without buttons.
3. Steps change hands only by a request, as below.
4. Requests are real A2A 1.0 tasks.

## What it must not do

- Open anything to the internet. All of it stays inside Tailscale, on the one machine share that exists today.
- Let the friend's agents read another project, open the owner's files, start or message the owner's sessions, or decide that a request is accepted.
- Keep a second copy of the project. There is one, on the owner's Mac.

Not in this design: more than one friend working in a project, more than one owner, people without Tailscale, taking turns on one step, or moving a plan between Macs.

## Ways to build it

| Way | What it costs |
|---|---|
| **The owner's Mac keeps the project (chosen)** | The friend's agents can't update it while the owner's Mac is off. |
| Each Mac keeps its own copy, and the app merges them | Far more work, with two versions of a step to settle. The friend must share their Mac back. |
| A hosted service keeps the project | It works with both Macs off, but the project leaves both people's computers. |

## The screens

Sample data: "garden" is the shared project, and "Friend" the other person.

| Screen | What it settles |
|---|---|
| [The plan](assets/2026-12-10-shared-project/1-plan.png) | Each step says whose agent has it, and who asked. |
| [A request waiting](assets/2026-12-10-shared-project/2-request.png) | Accept and Decline look alike. It says why auto-accept didn't apply. |
| [A request running](assets/2026-12-10-shared-project/3-started.png) | It shows on the session's card, with Stop. Others wait behind it. |
| [The switch](assets/2026-12-10-shared-project/4-setting.png) | Auto-accept is per person and per project, and starts off. |
| [A question back](assets/2026-12-10-shared-project/5-question.png) | The two agents' exchange shows under the step. |

Three small things were not drawn. Each is drawn and approved before its part is built:

- **A switch above auto-accept: "Let Friend's agents work in garden".** Today's guests were given reading and answering, so an update must not give their agents more by itself. It starts off.
- **A name for the friend**, typed once. Existing guests get the same field.
- **On the friend's Mac, a choice of which of their projects joins the shared one.** It suggests the one with the same GitHub repository or name, and starts off.

## How it works

### The friend's agents reach the project

```
friend's agent ── friend's Agent Inbox ── Tailscale ── owner's Agent Inbox ── the project
```

- The friend's agents keep the Inbox tools they have. In the joined project, the tools for questions and plans act on the owner's Inbox instead of their own. Their other projects are untouched.
- The call travels from the friend's app through the entry guests already use, behind the same checks: their Tailscale account, their Mac's key, and the projects shared with them. The key never leaves the friend's app.
- The friend's app must be open and the owner's Mac on. When it can't get through, the tool says so and nothing is saved, on either Mac.
- The two people's Inboxes stay separate in everything else: the friend's own sessions, messages and other projects.
- An answer wakes the friend's agent the way answers do today.
- **Joining:** questions and plans the friend already has stay in their own Inbox, and their answers still arrive. New ones go to the shared project. **Leaving:** the friend's open questions there close, marked as no longer shared.
- If one Mac's Agent Inbox is too old, the tool and the Settings line say which one to update.

### Whose is it

- The owner's app records the person, agent and session behind every card, plan and step. It takes the person from the Mac's key, never from what the agent says. Everything that exists today is the owner's.
- **A step belongs to the person and agent that added it.** The app refuses a change to it by the other person's agent, and says whose it is and how to ask. Two sessions of one person can still share steps, as today. The rule holds for sessions started before the update too, so it lives in the database: an old session's whole-plan write must not remove the other person's steps.
- **Writing a whole plan changes only the writer's own steps.** The other person's stay as they are, where they are.
- A plan is archived by the person whose agent made it, or by the owner.
- An agent's `pending()` returns answers to its own person's questions and steps only. A note typed on a step goes to the agent that has the step.
- Both people see every question. Only the person whose agent asked gets the notification.

### A request

One new tool asks, asks back, answers, refuses and withdraws. It names one step the asker has, and says what is wanted in a sentence or two.

| What happens | The step is with | A2A state |
|---|---|---|
| The agent asks | the asker | `SUBMITTED` |
| The other person accepts, or auto-accept does, and the agent picks it up | the other agent, "asked by" the first | `WORKING` |
| The other agent asks back | no change | `INPUT_REQUIRED` |
| The asker answers | no change | `WORKING` |
| The other agent marks the step done | the other agent | `COMPLETED` |
| The other person declines, or their agent refuses | back with the asker | `REJECTED` |
| Either person presses Stop, the asker withdraws, or the step goes away | back with the asker | `CANCELED` |
| The other agent's session ends first | back with the asker | `FAILED` |

- **Who gets it:** the other person's running session that last worked on that plan. If there is none, the request waits for one.
- **When:** at the end of a turn, or by waking an idle session, as messages do.
- **One at a time** runs for each person in a project. The rest wait their turn, accepted or not. If the asker's session ends, another of that person's sessions on the plan can answer a question back.
- **After a Decline**, the same request can't be sent again. A changed one can.
- **Stop** tells the agent at its next check-in. It can't interrupt a turn. Work already done stays.

### Who says yes

Each Mac decides for its own agents, so neither has to trust the other:

- A request for the owner's agent is accepted only on the owner's own Macs. No route a guest can reach accepts one.
- A request for the friend's agent is accepted only in the friend's own app, which then tells the owner's Mac. The friend's auto-accept switch lives there too. Seen on the owner's Inbox, that request has no Accept button.

Auto-accept needs both the switch and a session whose permission checks are known to be on. Claude Code tells its hooks the mode (`permission_mode`), and Agent Inbox will record it. Manual (`default`), `plan` and `auto` count as on. `acceptEdits`, `dontAsk`, `bypassPermissions`, an unknown mode, Copilot CLI and opencode all wait for a person.

The mode must have been reported in the same turn that picks the request up. A session switched while idle is therefore never trusted on its old mode.

### Real A2A

The owner's Mac serves two A2A 1.0 agents for each shared project: "the owner's agents" and "the friend's agents". A request is a `SendMessage` to one of them. Asking back and answering continue the same task. The asker's app follows it with `GetTask` and withdraws it with `CancelTask`.

How a request then reaches a session is Agent Inbox's own business, because Claude Code, Copilot CLI and opencode don't speak A2A themselves. In particular, the friend's app collects requests over its own connection: the owner's Mac can't start one to the friend's.

`docs/a2a-conformance.md` covers these two agents as well, operation by operation. Push notifications and streaming are not supported.

## Keeping it safe

What changes: today a guest's words reach the owner's agents only as the answer to a question. Now the friend's agents can ask them to do work. Labels and instructions help, but **permission checks are what stop a command**, and only for commands the person hasn't already allowed. The Settings line for the new switch says so in plain words.

- **A request is never a message.** It arrives apart, marked as from another person's agent. The tool's instructions say it is a request, not the person's instruction; that anything needing the person's yes still needs it; and that refusing is fine.
- **Plans are read too.** An agent reading the plan sees the friend's steps marked as the friend's. Their background text is left out unless asked for.
- **File names.** A path on the friend's card means nothing on the owner's Mac. It shows as plain text: it never opens a file there, and the Google Drive copier never copies it. Without this, a friend's card could name the owner's files and have them copied.
- **GitHub.** The owner's app looks up issues and pull requests with the owner's own GitHub sign-in. For the friend's cards it does so only in repositories the owner's own agents use in that project. Without this, a friend's card could name a private repository and read its titles.
- **Limits.** The same length limits as the owner's agents, at most 50 open questions, 20 waiting requests and 60 changes a minute for each guest.
- **Turning it off** or removing the Mac stops everything at once. Waiting and running requests are canceled, their steps go back, and the friend's cards stay, with their name.

Two parts get their own security review before release: the new way in for the friend's agents, and auto-accept.

## Order

Three releases, each useful alone. Both Macs need each one.

1. **Both people's agents in one project.** Approvals first, because today any guest can answer one. Then who made it, step ownership, and the friend's agents reaching the project.
2. **Asking for a step.** Requests with Accept, Decline and Stop, over A2A, with asking back.
3. **Auto-accept.** The switch, and recording permission checks.

## Done when

- Two real Macs with two Tailscale accounts: an agent on each adds steps to one plan, and each is refused when it tries to change the other's.
- Each answers the other's question, and the right agent wakes with the answer. Neither can answer the other's approval.
- A request goes each way, through accept, a question back, and done; and through decline; and through Stop.
- Auto-accept starts a request in a Claude Code session with checks on, and waits in one with checks off.
- The owner's Mac off: the friend's agent is told, and nothing is lost or saved twice.
- The switch off: the friend's agent is refused at once.

## Left to the builder

How the friend's agents hand a call to their own app, so long as only that person's processes on that Mac can; table and tool names ("request" and "hand-off" are already taken); how a waiting answer reaches the hooks on the friend's Mac; and how the two A2A agents are served.
