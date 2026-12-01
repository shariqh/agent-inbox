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

You make your own Google client once (steps 1 to 4), then connect Agent Inbox to it (steps 5 to 7).
Steps 5 to 7 work on the Mac that holds the Inbox or on a paired Mac.

1. Open console.cloud.google.com, signed in with the Google account whose Drive should hold the
   copies, for example `owner@example.com`. Create a new project just for Agent Inbox. Don't reuse a
   project another app signs in with: Disconnect would sign that app out too.
   Expect: the new project's dashboard.
2. Go to APIs & Services → Library, find "Google Drive API" and press **Enable**.
   Expect: "API enabled". It costs nothing.
3. Go to Google Auth Platform. Under Branding, set the app name "Agent Inbox" and your support email.
   Under Audience, choose External and add your own address under Test users. Under Data access,
   press Add or remove scopes, tick `.../auth/drive.file` and press Save.
   Expect: the scope listed under non-sensitive scopes.
4. Go to Clients → Create client. Choose the application type "TVs and Limited Input devices", give
   it a name and press Create. Copy the Client ID and the Client secret now. Do not tick "Use this
   client for an AI-powered agent".
   Expect: both values on screen.
5. In Agent Inbox, open Settings → Shared location. Paste both values and press
   **Connect Google Drive**.
   Expect: an address and a code.
6. On your phone or any other device, open that address, sign in and type the code. Google says the
   app is in testing: press **Continue**, then **Allow**.
   Expect, within a few seconds: "Connected as owner@example.com".
7. Tick the projects whose files may be copied, or **All projects**.
   Expect, within a minute: a folder "Agent Inbox" in your Drive with a folder for each ticked
   project, and a "shared" count in Settings.
8. Once, check with your own account that everything behaves as expected: copies still arrive after
   you rename the Agent Inbox folder and move it into another folder; the links of files and folders
   are on drive.google.com or docs.google.com; a new copy's link refuses you when you are signed out.
9. Later, to stop Google asking you to connect again every week: Audience → Publish app → In
   production. With only the drive.file permission Google asks for no review; it may ask for a
   homepage and a privacy policy.

## Using it

On a card, a file whose copy is ready gets a small **Open the shared copy** button beside its chip,
and after the file's name in the card's text. It opens the copy in your browser. Any Mac or phone
needs only a browser signed in to the same Google account. On your phone, you also find the copies
in the Google Drive app under Agent Inbox.

You can rename the Agent Inbox folder or move it anywhere in your Drive, and copies follow it. If
you put it in a shared folder, the people it is shared with see the copies too.

## Testing and In production

While your Google client is in Testing (step 3), Google ends the sign-in after 7 days. Settings then
says "Google needs you to connect again"; copies wait until you press **Connect again**, and agents
tell you in chat when a copy waits for it. Publishing the app (step 9) stops this.

## Disconnect

**Disconnect** stops new copies and removes their links from cards. It also tells Google to end
Agent Inbox's sign-in, and keeps your client, so connecting again needs no new client.

It does not delete anything in your Drive: copies already there stay until you delete them.
Connecting again later makes a new Agent Inbox folder.

## If something's off

- "Google didn’t accept the client": the client's type is not "TVs and Limited Input devices", or a
  value was cut short when you pasted it. Make a new client.
- Google's page says access is blocked: your address is not under Test users (step 3).
- "Your Google account’s admin doesn’t allow this sign-in": a work or school account. Use a personal one.
- "Google needs you to connect again" every 7 days: the client is still in Testing (step 9).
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
app ignores it.
