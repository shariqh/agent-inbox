# Agents

Agents connects Claude Code, Copilot and OpenCode to Agent Inbox and keeps them up to date.

## Set up your agents

1. Press **Settings**, the sliders icon at the bottom of the left rail, then choose **Agents**.
2. Press **Set up agents**. It sets up Claude Code and Copilot, and OpenCode when it is installed. When everything is already set up, the button says **Set up again**.
3. Read the result under the button. There is one paragraph for each program.
4. Restart any running chat that should use the new setup. New chats pick it up on their own, and OpenCode applies it by itself.
5. To read what your agents are told, choose **Help**, then **What agents are told**.

## Read the list

1. Look at the line for each program: Claude Code, Copilot, OpenCode when it is installed, and Wake hooks.
2. A tick means that program is set up with this app’s version.
3. Words instead of a tick say what stands in the way. Not set up means nothing is registered yet. Not installed means the program is not on this Mac. An older or newer version means it runs a different build from this app. Source checkout, custom command and custom hooks mean something you set up by hand, which Setup leaves alone. Can’t be checked means Agent Inbox could not read that program’s settings, so it changes nothing.
4. When a program is older than this app, the button changes to **Update agents**. When one is newer, for example after you went back to an older app, it says Match agents to a version number. Press it to move them all to this app’s version.

## Understand wake hooks

1. Wake hooks are small helpers that Claude Code runs for Agent Inbox. They do two jobs.
2. If an agent stops at a permission prompt and never asks you, a hook still tells Agent Inbox, so the question reaches you.
3. If you answer in Agent Inbox while the agent is idle, a hook nudges it to pick up the answer.
4. The Wake hooks line has a tick when they run this app’s version. Set up agents and Update agents keep them current.

## When an agent did not wake

1. Check the Wake hooks line in the list. A tick means they run this app’s version.
2. Open the **Help** menu at the top of the screen and choose **Logs**.
3. Read the Wake hooks log. If Agent Inbox started the session, read its Started session entry too. The last lines say what happened most recently.

## Remove old runtimes

1. After several updates, Agent Inbox may keep older copies of itself. A line such as 2 old runtimes, with their size, appears with a **Remove** button.
2. Press **Remove**. Anything still in use is kept.

## Start sessions from Agent Inbox

1. Find **Start sessions from Agent Inbox**. It is off until you turn it on. Read the line under it first: A session can run any command once one is allowed.
2. Turn it on. Choose how many sessions may run at once next to **At most**. The limit is 8.
3. Next to **Worktree folder**, see where each session’s working copy goes. Press **Choose…** to pick another folder, or **Use default** to go back.

## What you should see

Each program in the list shows a tick or a few words explaining why it has no tick. After Set up agents, a message says which programs were set up and that running chats keep their build until you restart them.

## If something’s off

- A program says it is not installed. Install it first, then press **Set up agents** again.
- A program says it is a source checkout or a custom command. Setup leaves it alone on purpose. Changing it yourself currently requires a terminal. The [developer guide](https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md) says how.
- A message says Setup stopped, was cancelled or timed out. Press the button again. Nothing is half done, and the programs after the one that stopped were not started.
- A running chat still behaves as before. Chats keep the build they started with, so restart the chat and resume the conversation.
- The Agents group says to set up in the Agent Inbox app. You are looking at the page in a browser, which cannot run Setup.
