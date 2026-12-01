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

Agent Inbox signs in to Google in your browser. You can do it on the Mac that holds the Inbox or on a
paired Mac; the browser opens on the Mac you are sitting at.

1. In Agent Inbox, open Settings → Shared location and press **Connect Google Drive**.
   Expect: your browser opens at Google's sign-in, and Settings says "Finish in your browser: choose
   your Google account, then Allow." with the time the sign-in waits until (10 minutes).
2. In the browser, choose the Google account whose Drive should hold the copies, for example
   `owner@example.com`, and press **Allow**.
   Expect: the browser tab says "You can close this tab and go back to Agent Inbox.", and Settings
   says "Connected as owner@example.com" within a few seconds.
3. Tick the projects whose files may be copied, or **All projects**.
   Expect, within a minute: a folder "Agent Inbox" in your Drive with a folder for each ticked
   project, and a "shared" count in Settings.

**Cancel** on the waiting screen stops the sign-in, from either Mac.

A released macOS app may carry Agent Inbox's own Google client; then Connect needs nothing else. If
Settings shows the two fields, this build has none: it says "This build has no Google client of its
own." and shows the two fields for your own client straight away. A build from source and the Linux
packages never have one.

### Your own Google client

You need one only when your build has no Google client of its own, or when you want the sign-in to
use a Google project you control. In a build that has a client, the two fields are under **Use my own
Google client**, below **Connect Google Drive**.

1. Open console.cloud.google.com, signed in with the Google account whose Drive should hold the
   copies. Create a new project just for Agent Inbox. Don't reuse a project another app signs in
   with: Disconnect would sign that app out too.
   Expect: the new project's dashboard.
2. Go to APIs & Services → Library, find "Google Drive API" and press **Enable**.
   Expect: "API enabled". It costs nothing.
3. Go to Google Auth Platform. Under Branding, set the app name "Agent Inbox" and your support email.
   Under Audience, choose External and add your own address under Test users. Under Data access,
   press Add or remove scopes, tick `.../auth/drive.file` and press Save.
   Expect: the scope listed under non-sensitive scopes.
4. Go to Clients → Create client. Choose the application type "Desktop app", give it a name and press
   Create. Copy the Client ID and the Client secret now. Do not tick "Use this client for an
   AI-powered agent".
   Expect: both values on screen.
5. In Agent Inbox, open Settings → Shared location (and **Use my own Google client**, if it is
   there). Paste both values and press **Connect Google Drive**, then go on from step 2 above. Google
   says the app is in testing: press **Continue**, then **Allow**.
   Expect: "Connected as" and your account.
6. Once, check with your own account that everything behaves as expected: copies still arrive after
   you rename the Agent Inbox folder and move it into another folder; the links of files and folders
   are on drive.google.com or docs.google.com; a new copy's link refuses you when you are signed out.
7. Later, to stop Google asking you to connect again every week: Audience → Publish app → In
   production. With only the drive.file permission Google asks for no review; it may ask for a
   homepage and a privacy policy.

In a build with no Google client of its own, Agent Inbox keeps your own client after Disconnect, so
**Connect Google Drive** uses it again with nothing to retype; **Replace the client** gives you the
two fields for another one. In a build that has one, **Connect Google Drive** uses Agent Inbox's
client unless you fill in both fields under **Use my own Google client**.

## Using it

On a card, a file whose copy is ready gets a small **Open the shared copy** button beside its chip,
and after the file's name in the card's text. It opens the copy in your browser. Any Mac or phone
needs only a browser signed in to the same Google account. On your phone, you also find the copies
in the Google Drive app under Agent Inbox.

You can rename the Agent Inbox folder or move it anywhere in your Drive, and copies follow it. If
you put it in a shared folder, the people it is shared with see the copies too.

## Testing and In production

While your own Google client is in Testing (its step 3), Google ends the sign-in after 7 days.
Settings then says "Google needs you to connect again"; copies wait until you press **Connect
again**, and agents tell you in chat when a copy waits for it. Publishing the app (its step 7) stops
this. With Agent Inbox's own client, Settings says only "Google needs you to connect again. Copies
wait until you do."

## Disconnect

**Disconnect** stops new copies and removes their links from cards. It also tells Google to end
Agent Inbox's sign-in, and keeps your own client if you used one, so connecting again needs no new
client.

It does not delete anything in your Drive: copies already there stay until you delete them.
Connecting again later makes a new Agent Inbox folder.

## If something's off

- The browser does not open, or "The browser couldn’t be opened for the sign-in. Try again.": check
  that web links open in a browser on the Mac you are sitting at (on the Mac that holds the Inbox,
  Settings → Links chooses which browser), then press **Connect Google Drive** again.
- "Agent Inbox couldn’t get ready for the sign-in on this Mac. Try again.": the app on this Mac could
  not start listening for Google's answer. Press **Connect Google Drive** again; if it keeps saying
  so, quit and reopen Agent Inbox.
- "Update Agent Inbox on this Mac to connect from here.": this paired Mac's app is older than the
  browser sign-in. Update it, or connect from the Mac that holds the Inbox.
- "The sign-in ran out before it was finished. Connect again.": the browser was not finished within
  10 minutes.
- "The sign-in was interrupted on this Mac. Connect again.": another program on the Mac you are
  sitting at asked for the sign-in's address too, so Agent Inbox ended the sign-in. Press **Connect
  Google Drive** again.
- "That sign-in was replaced by a newer one. Connect again.": Connect was pressed again, here or on
  another Mac, before this sign-in came back. Finish the newer one, or connect again.
- "Sign-in was refused on Google’s page.": Deny was pressed on Google's page.
- "Google didn’t accept the client. Check that its type is “Desktop app” and that the ID and secret
  are copied whole.": your own client is of another type, or a value was cut short when you pasted
  it. Make a new client of the type "Desktop app".
- Google's page says access is blocked: with your own client, your address is not under Test users
  (its step 3).
- "Your Google account’s admin doesn’t allow this sign-in": a work or school account. Use a personal one.
- "Google needs you to connect again" every 7 days: your own client is still in Testing (its step 7).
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
app ignores it. With it, no browser is opened, and `AGENT_INBOX_SHARED_TEST_BUILT_IN=1` gives a
made-up built-in client that only the stand-in knows.
