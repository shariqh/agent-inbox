# Agent cards

Agent cards show the helper agents your chats can call and let you turn them on, add your own and pick their model.

## Look at your agents

1. Press **Agent cards**, the icon below Find in the left rail (point at it to see its name). It appears only when this Mac has agents or can set one up.
2. Under **Yours**, each card shows an agent’s name, whether it is running or reachable, where it runs, and its last run. Press **Refresh** to check every card now.
3. Press a card to open that agent’s page. **Run history** lists the agent’s recent runs. **Details** shows its card, what it can do and how it signs in. Press **Refresh** there to check just that agent.
4. Press the back arrow or Escape to return to the cards.

## Turn on a built-in agent

1. Under **Marketplace**, find the agent. Three are listed: unslop, unslop-code and request-post. unslop is set up in a terminal for now, so it has no **Set up** button.
2. Press **Set up** on its card.
3. Fill in what the page asks for. A model agent asks for a model server and a model. The request-post agent asks for a service address and a token file, which you choose with **Choose file…**.
4. Press **Check** to try it, then **Turn on**. Nothing changes until you press **Turn on**, and the page first lists what it will do.
5. To stop an agent, open its page and press **Turn off**, then **Turn off** again to confirm.

## Add an agent by its card address

1. Press **Add by address**.
2. Enter the agent’s address in **Card address**. If a token is needed, choose it under **Token file**.
3. Press **Check**. The page shows the card, who published it, whether it is signed and where it runs. On this Mac means what you send it stays here. On your tailnet means it stays on your own machines. On the internet means it leaves this Mac.
4. Press **Add** if you are happy with it. The agent’s page opens.

## Choose a model server

1. Under **Model servers**, press **Add a server**.
2. Choose the kind: Claude Code on this Mac, Copilot on this Mac, or a server at an address. The first two use the program you are already signed in to, so there is no key to enter. Copilot calls are billed to your Copilot plan.
3. Give it a name and press **Save**.
4. Press **Check** on its row to see whether it answers, or **Remove** to remove it.
5. To use a model server with a built-in agent, open that agent’s page and press **Change server**.

## Ask a chat to make an agent

1. Ask any chat for a new agent, for example one that turns meeting notes into action items. The chat writes a small card, tries it on a sample, and adds the agent only after you say yes.
2. For now, this is turned on from a terminal. The [developer guide](https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md) says how.
3. The new agent appears under Yours like any other.

## What you should see

Each card has a dot and a word: Running or Reachable when it works, otherwise a short reason and what to do about it. Every card says Added by you or Built in. A card you added by address is not checked by the app, so it says Added.

## If something’s off

- A card says Not running. Built-in agents start on their first call, so this is normal until something calls them.
- A card says Unreachable. Check that the other Mac or service is on, then press **Refresh**.
- A card says it does not match this build, or shows a Fix line. Follow the Fix line. Some name a step that still needs a terminal; the [developer guide](https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md) covers those steps.
- The Agent cards icon is missing from the rail. This Mac has no agents and cannot set one up from here. Look in [Agents](guide:agents).
- A page says to set these up in the app on the Mac that runs your agents. Open Agent Inbox on that Mac.
