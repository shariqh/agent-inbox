# A shared location for a card's files

Agents write cards that name files on the Mac that holds your Inbox. Those files open only there,
or as a copy on a paired Mac. A **shared location** is a folder in your own Google Drive that Agent
Inbox copies those files into, with no click, so they open on any device where you are signed in to
Google, your phone included.

It belongs to the Inbox, not to a Mac. You set it up once, from the Mac that holds the Inbox or from
any Mac paired with it, and it works from every Mac that opens that Inbox. Only the Mac that holds the
Inbox keeps the Google sign-in and does the copying; a paired Mac stores nothing of Google's.

## What is copied

- Only files that an **open** card of a **ticked** project names by its full path. A card that is
  closed keeps the links it had, but nothing of it is copied again.
- Only files in that project's folder, in Downloads, Desktop or Documents, or in a temp folder.
- Only documents and pictures (the 15 types Agent Inbox opens as copies on a paired Mac), up to
  25 MB each, and at most 20 per card. Hidden files are never copied. Neither is anything in your
  home folder's Library folder (`~/Library`), where apps keep their data, except the two cloud
  folders inside it, `Library/CloudStorage` and `Library/Mobile Documents`, where Google Drive,
  iCloud Drive and other sync apps keep your own files.
- They go to a folder named **Agent Inbox** in your Drive, with one folder per project. Agent Inbox
  can only see the folders and files it makes there.

Each day Agent Inbox copies at most 300 files and 500 MB; the rest wait for the next day, and
Settings says so. A file that keeps failing is tried again after a while; after 8 tries it is tried
once a day. Settings lists how many files are copied, waiting or not copied, and why.

Agent Inbox copies files with fixed program code, using your own Google sign-in and the drive.file
permission; no AI model chooses the files, the folder or the calls. If Google changes its rules for
apps like this, this feature may change.

## Setting it up

Connecting needs the released Mac app, which carries Agent Inbox's own Google client and is the one
app Google's answer can come back to. A Linux package or a build from source can't connect yet: there
Settings says "This build can’t connect to Google Drive. The released Mac app can."

Agent Inbox signs in to Google in your browser. You can do it on the Mac that holds the Inbox or on a
paired Mac; the browser opens on the Mac you are sitting at. There is nothing to paste or set up first.

1. In Agent Inbox, open Settings → Google Drive and press **Connect Google Drive**.
   Expect: your browser opens at Google's sign-in, and Settings says "Finish in your browser: choose
   your Google account, press Allow, then let the browser open Agent Inbox." with the time the
   sign-in waits until (10 minutes).
2. In the browser, choose the Google account whose Drive should hold the copies, for example
   `owner@example.com`, and press **Allow**.
   Expect: the browser asks whether to open Agent Inbox.
3. Let the browser open Agent Inbox.
   Expect: Agent Inbox comes to the front, and Settings says "Connected as owner@example.com" within
   a few seconds.
4. Tick the projects whose files may be copied, or **All projects**.
   Expect, within a minute: a folder "Agent Inbox" in your Drive with a folder for each ticked
   project, and a "shared" count in Settings.

**Cancel** on the waiting screen stops the sign-in, from either Mac.

## Using it

On a card, a file whose copy is ready gets a small **Open the shared copy** button beside its chip,
and after the file's name in the card's text. It opens the copy in your browser. Any Mac or phone
needs only a browser signed in to the same Google account. On your phone, you also find the copies
in the Google Drive app under Agent Inbox.

You can rename the Agent Inbox folder or move it anywhere in your Drive, and copies follow it. If
you put it in a shared folder, the people it is shared with see the copies too.

## Disconnect

**Disconnect** stops new copies and removes their links from cards. It also tells Google to end
Agent Inbox's sign-in.

It does not delete anything in your Drive: copies already there stay until you delete them.
Connecting again later makes a new Agent Inbox folder.

## If something's off

- The browser does not open, or "The browser couldn’t be opened for the sign-in. Try again.": check
  that web links open in a browser on the Mac you are sitting at (on the Mac that holds the Inbox,
  Settings → Opening files chooses which browser), then press **Connect Google Drive** again.
- "Agent Inbox couldn’t get ready for the sign-in on this Mac. Try again.": the app on this Mac could
  not get ready to take Google's answer. Press **Connect Google Drive** again; if it keeps saying
  so, quit and reopen Agent Inbox.
- Google's page said Allow, but Agent Inbox still waits: the browser did not open Agent Inbox. Press
  **Cancel**, then **Connect Google Drive** again, and this time let the browser open Agent Inbox.
- "Update Agent Inbox on this Mac to connect from here.": this paired Mac's app is older than the
  browser sign-in. Update it, or connect from the Mac that holds the Inbox.
- "The sign-in ran out before it was finished. Connect again.": the browser was not finished within
  10 minutes.
- "That sign-in was replaced by a newer one. Connect again.": Connect was pressed again, here or on
  another Mac, before this sign-in came back. Finish the newer one, or connect again.
- "Sign-in was refused on Google’s page.": Deny was pressed on Google's page.
- "Google didn’t accept Agent Inbox’s sign-in. Update the app, then try again.": update Agent Inbox
  on the Mac that holds the Inbox, then press **Connect Google Drive** again.
- "Your Google account’s admin doesn’t allow this sign-in": a work or school account. Use a personal one.
- "Google needs you to connect again. Copies wait until you do.": Google ended Agent Inbox's sign-in,
  or it was made with a Google client of your own in an earlier version, which this version no longer
  uses. Press **Connect again** and choose the same Google account; agents tell you in chat when a
  copy waits for it.
- "This build can’t connect to Google Drive. The released Mac app can.": the app that holds this
  Inbox is a Linux package or a build from source, which can't connect yet.
- A file does not appear: its project is not ticked, or its card is closed; or it is outside the
  project's folder, Downloads, Desktop, Documents and the temp folders; or it is hidden, not one of
  the 15 types, over 25 MB, the 21st file of its card, or named by a card a hook wrote. Settings gives
  reasons only for the files it tried.
- Every copy fails with "Google Drive answered from an unexpected address": Agent Inbox needs an
  update.
- "The shared location is set up in the Agent Inbox app, on the Mac that holds this Inbox": this page
  is not Agent Inbox's own window, for example a browser tab, or a viewer started with `npm run view`.
- "Disconnected here, but Google couldn’t be told": remove Agent Inbox at myaccount.google.com →
  Security → Third-party access.

`AGENT_INBOX_SHARED_TEST` points Agent Inbox at a stand-in for Google, for tests only; the packaged
app ignores it. With it, no browser is opened, `AGENT_INBOX_SHARED_TEST_BUILT_IN=1` gives a made-up
client that only the stand-in knows, and the app prints the port of a test door in its log, where a
test hands it the link the stand-in answers.
