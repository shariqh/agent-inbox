# unslop

The unslop agent edits public writing to remove the generic phrasing that makes it read as machine-written, and it checks that nothing important changed.

## Use it

1. Ask a chat to edit a public draft with unslop. It suits a pull request description, an issue, release notes, public documentation or a blog post.
2. The agent edits the draft with the model it was given. It keeps facts, links, numbers and names, and the code checks that they survived.
3. Read the result the chat shows you. If the check failed twice, you get your original text back unchanged.

Never send email, customer messages or private material to it. Edit those in the chat itself.

## Turn it on

1. Open **Agent cards** and find unslop under **Marketplace**.
2. Today it is set up in a terminal. The card says so. The [developer guide](https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md) has the steps.
3. Once it is on, it appears under Yours, and you can pick its model server and model from its page with **Change server**.

## What you should see

An unslop card under Yours, with its state, where it runs and when it last ran. Its Run history lists each edit.

## If something’s off

- The card says Not running. It starts on its first call and stops when idle, so this is normal.
- The card says Unreachable. Its model server may be off. Check it under **Model servers** with **Check**.
- You get your own text back. The check failed twice, so the agent kept your original on purpose.
- There is no **Set up** button. unslop is not set up from the app yet. Use the developer guide.
- Edits stop working after you changed the model server. Press **Check** on that server under **Model servers**.
