# Inbox settings

Inbox settings decide how your asks and plans are ordered, grouped and aged.

## Choose how asks are ordered

1. Press **Settings** at the bottom of the left sidebar, then choose **Inbox**.
2. Next to **Order**, choose Priority, Newest or Oldest. This is the order Home opens in.
3. To look at a different order for a moment, use **Sort** on the list of asks on Home. That choice changes only the list in front of you. Your saved Order stays as it was.

## Set aside asks for later

1. In Inbox, turn on **Later section for pinned and snoozed asks** to gather the asks you pinned or snoozed into one section.
2. Turn it off to keep them in separate folds. An ask you already pinned stays in the pinned fold until you bring it back, and a line under the switch says how many.

## Group plans

1. In Inbox, turn on **Group plans by their GitHub parent issue** to put each plan under the issue it belongs to.
2. On the Plans page, the button beside the heading shows or hides finished rows. It says **Show completed rows** while they are hidden, which is how it starts, and **Hide completed rows** while they are shown.

## Know when things change

1. The count beside a project turns red when an agent has been waiting on you for more than an hour.
2. An ask that no running session is waiting on moves to a fold after three days.
3. A note moves to Done after seven days. These times are fixed.
4. Pull-request status next to a plan needs the GitHub command-line tool, signed in, on the Mac that holds the Inbox. Without it everything else still works. The [developer guide](https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md) says how to set it up.

## What you should see

Home follows the order you chose. Pinned and snoozed asks sit in one Later section at the foot of the list. Plans appear under their parent issues when grouping is on.

## If something’s off

- Home is in a different order from your setting. A Sort choice made on the list stays until you change it back.
- A pinned ask is still in a fold after you turned the Later section off. It stays there until you bring it back.
- Plans show no pull-request status. Check that the GitHub command-line tool is installed and signed in on the Mac that holds the Inbox.
- A note vanished from Notes. After seven days it moves to Done. Look for it under Find.
