# unslop-code

The unslop-code agent removes comments a coding agent added to your JavaScript and TypeScript changes that a maintainer would not write.

## Turn it on

1. Open **Agent cards** and find unslop-code under **Marketplace**.
2. Press **Set up**.
3. Under **Model server**, choose a server. Under **Model**, choose the model it should use. If you have no server yet, choose **Add a server…** in the menu.
4. Press **Check**, read what the page says it will do, then press **Turn on**.

## Use it

1. After a coding agent writes or edits files in a git project, ask the chat to run unslop-code on the change.
2. The agent looks only at lines the change added and returns line numbers. Code decides which lines may go. A line is removed only when it contains a whole-line comment and nothing else.
3. You get a patch that only deletes lines. Code is never rewritten. Other things the model noticed come back as suggestions; nothing applies them.

## What you should see

An unslop-code card under Yours. Its page shows the server and model it runs on, and Run history lists each run. In a test file, a short comment that says what the next lines check stays, while section dividers and step numbers go.

## If something’s off

- Set up says it needs a model server. Add one first under **Model servers**.
- The model asks to remove a line that code does not allow. The line stays because code, not the model, decides.
- Few comments are removed. How well it works depends on the model, so try **Change server** with a stronger one.
- The card says Unreachable. Press **Check** on its model server.
