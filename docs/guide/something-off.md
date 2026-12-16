# Something’s off

This page says what each status word in Agent Inbox means and where to go for it.

## Find out which part is wrong

1. If agents are not reaching you, open Settings, choose **Agents** and read the list. Go to [Agents](guide:agents).
2. If another Mac will not connect, open Settings, choose **Macs** and read the status next to it. Go to [Macs](guide:macs).
3. If an agent card looks wrong, open **Agent cards** and read the word on the card. Go to [Agent cards](guide:agent-cards).
4. If the app itself is out of date, open Settings and choose **Updates**. Go to [Updates](guide:updates).

## What the words mean in Agents

1. A tick means that program is set up with this app’s version.
2. Not set up means nothing is registered yet. Press **Set up agents**.
3. Not installed means the program is not on this Mac.
4. An older or newer version means it runs another build than this app. Press **Update agents**.
5. Source checkout, custom command and custom hooks mean you set it up by hand. Setup leaves it alone.
6. Can’t be checked means Agent Inbox could not read that program’s settings, so it left them unchanged.

## What the words mean in Macs

1. Online means the other Mac answers.
2. Connecting and Reconnecting mean Agent Inbox is trying to reach it.
3. Not connected means the other Mac refused this one. Make a new code there and connect again.
4. Checking means Agent Inbox has not heard back yet.

## What the words mean on an agent card

1. Running or Reachable means the agent answered.
2. Not running means a local agent is off. It starts on its first call.
3. Unreachable means Agent Inbox could not get an answer. Check that the other Mac or service is on.
4. Not an agent card means the address did not give back a card.
5. Card does not match this build means the card is not what this app expects.
6. Endpoint not accepted means the address cannot be used. Check how it is written.
7. Added means you added it by address, and the app does not check it.
8. Not checked yet means no check has run. Press **Refresh**.

## Read the logs

1. Open the **Help** menu at the top of the screen and choose **Logs**.
2. Look for the part that matches what went wrong: Wake hooks, an agent by name, or a started session. Each shows the end of what Agent Inbox wrote down, newest last.
3. Press the × at the top of the sheet when you are done.

## What you should see

After you follow a link above, the page for that part explains each word in more detail and says what to press.

## If something’s off

- None of these words match what you see. Quit Agent Inbox and open it again, because some words are read only when Settings opens.
- An agent never reaches Home. Start a new chat after setting up, because a chat that was running keeps its old setup.
- Agent Inbox says another viewer is running on this Mac. Quit every copy, then open Agent Inbox again.
- You still cannot tell. Look at the [releases page](https://github.com/shariqh/agent-inbox/releases) for a newer version, then update from **Updates**.
