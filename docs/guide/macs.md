# Macs

Macs lets your other Macs use the Inbox on this one and lets this Mac show the Inbox on another.

## Let your other Macs use this Inbox

Do this on the Mac that holds the Inbox. Both Macs need Tailscale installed and signed in with your own account.

1. Press **Settings**, the sliders icon at the bottom of the left rail, then choose **Macs**.
2. Turn on **Let my other Macs use this Inbox**. Read the line under it first: A paired Mac can read everything here and send messages to your sessions, which may act without asking.
3. Press **Add a Mac**. Settings shows an address and a code. The code works once, for 10 minutes.
4. On the other Mac, open Settings, choose **Macs** and press **Connect to another Mac**.
5. Enter the address and the code in **Address** and **Code**, then press **Connect**.
6. Optional: turn on **Open at login** so sharing comes back after this Mac restarts.

## Use another Mac’s Inbox

1. On the Mac you are using, open Settings, choose **Macs** and press **Connect to another Mac**.
2. Enter the other Mac’s address and code, then press **Connect**.
3. Press **Show its Inbox** to view it. A strip across the top says whose Inbox you are viewing.
4. Press **Show all Inboxes** to see this Mac’s Inbox and the other Mac’s together.
5. Press **Disconnect** to stop using it, then **Disconnect** again to confirm. Press **Keep** to stay connected.

While another Mac’s Inbox is showing, Settings lists only General, Inbox and Google Drive. Sharing, pairing and the relay are set on the Mac that holds the Inbox.

## Remove or test a paired Mac

1. On the Mac that holds the Inbox, open Settings and choose **Macs**.
2. Under **Paired Macs**, press **Remove** beside the Mac, then **Remove** again to confirm.
3. Press **Test** to check that Tailscale reaches this Inbox and that it asks for a paired Mac.

## Share some projects with someone else’s Mac

1. Under Paired Macs, press **Add someone else’s Mac**.
2. In Tailscale, first share this Mac with their account. Then enter their account in **Their Tailscale account** and press **Next**.
3. Choose the projects they can see and press **Next**. Read the line first: Someone else’s Mac sees only the projects you pick. Their answers reach your agents in those projects, and those agents can still do anything on this Mac.
4. Give them the address and the code. They connect the same way as above.
5. To change what they see later, press **Change projects** beside their name.
6. To change the name they see for you, type it in **Your name** and press **Save**.

On their Mac, each project you share has a row that says **Your project that joins it**, where they choose which of their own projects joins it.

## Answer a line about sharing

1. If a line says the sharing settings file can be read by others, press **Make it private**. Sharing turns off, and paired Macs may be removed; add them again with **Add a Mac** when you turn sharing back on.
2. If a line says the sharing settings were changed outside Agent Inbox and you made that change, press **Looks right**.
3. If turning sharing on says it would remove your paired Macs, press **Switch on and remove them**, or **Switch on and remove it** for one Mac. Then add each Mac again with **Add a Mac**.

## Open a session’s desk on another Mac

1. After you connect to another Mac, open **Open desk command** under its controls.
2. Type the command that this Mac should run in your terminal to open a session’s desk on the other Mac, then press **Save**. Press **Remove** to remove the command.
3. Each session in that Mac’s Inbox then shows an Open desk button.

## Update the other Mac

1. When the other Mac runs an older Agent Inbox, a line under its name says which version it runs.
2. Press **Update** on that line. Then read [Updates](guide:updates) to finish the update.

## Reach your Inbox from claude.ai

1. On the Mac that holds the Inbox, open Settings and choose **Macs**. The last block under Macs is Remote access through a relay.
2. Enter the relay’s address in **Relay address** and press **Turn on**.
3. Press **Copy** beside **This Inbox’s key** and give the key to whoever runs the relay.
4. When the state says Connected, give the connection a label, press **Create connector key**, and copy the address and key it shows. They are shown once.
5. In claude.ai, open Customize, then Connectors, then Add custom connector, and paste them. Press **Done** here when you have finished.

To stop using the relay, press **Turn off**.

## What you should see

Paired Macs lists each Mac with what it sees. A connected Mac shows Online beside its name. Once you have made a connector key, a connection with your label appears under **Connections**.

## If something’s off

- Connect says Tailscale is not installed or not running. Open Tailscale on that Mac, sign in with your own account and try again.
- Connect says the other Mac refused it. The code may be wrong or used up. Make a new one with **Add a Mac**.
- A Mac says it could not be reached. Check that it is awake with Agent Inbox open, then press **Test** on the Mac that holds the Inbox.
- Settings says another viewer is running on this Mac. Quit it and reopen Agent Inbox.
- A line says the sharing settings were changed outside Agent Inbox. If you did not do that, switch sharing off and remove the paired Macs.
