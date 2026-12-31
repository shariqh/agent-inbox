# Inbox settings

Inbox settings control how your asks and plans are ordered, grouped and aged.

## Choose how asks are ordered

1. Press **Settings**, the sliders icon at the bottom of the left rail, then choose **Inbox**.
2. Next to **Order**, choose Priority, Newest or Oldest. Home opens in this order.
3. To view a different order temporarily, open the **Priority** menu above the queue on Home. This changes only the queue in front of you. Your saved Order stays the same. In a narrow window, where the menu is hidden, press / and choose **Priority**.

## Set aside asks for later

1. In Inbox, turn on **Later section for pinned and snoozed asks** to gather pinned and snoozed asks into one section.
2. Turn it off to keep them in separate folds. An ask you already pinned stays in the pinned fold until you bring it back. A line under the switch says how many.

## Group plans

1. In Inbox, turn on **Group plans by their GitHub parent issue** to put each plan under the issue it belongs to.
2. In Plans, open **View** and choose **Show completed rows** to see finished rows on each plan's page. Choose **Hide completed rows** to hide them again. The Plans list names every step either way.

## Read and answer a plan

1. Click a plan to see its steps. The first step waiting on you opens with its answer options.
2. Press an option's number or click it. The Undo line names your choice and gives you a moment to take it back. Typing a number in the reply field does not choose an option.
3. Use **Back to Plans** or press Escape outside a text field to return to the list. Focus returns to the plan you opened.

## Know when things change

1. The count beside a project shows how many asks wait on you there. It stays grey; a screen reader also says how many have waited for more than an hour.
2. An ask that no running session is waiting on moves to a fold after three days.
3. A note moves to Done after seven days. These times are fixed.
4. Pull-request status next to a plan requires the GitHub command-line tool, signed in, on the Mac that holds the Inbox. Without it, everything else still works. The [developer guide](https://github.com/shariqh/agent-inbox/blob/main/docs/dev/README.md) explains how to set it up.

## What you should see

Home follows the order you chose. Pinned and snoozed asks sit in one Later section at the foot of the queue. Plans appear under their parent issues when grouping is on.

## If something’s off

- Home is in a different order from your setting. An order chosen in the Priority menu stays until you change it back.
- A pinned ask is still in a fold after you turned the Later section off. It stays there until you bring it back.
- Plans show no pull-request status. Check that the GitHub command-line tool is installed and signed in on the Mac that holds the Inbox.
- A note vanished from Notes. After seven days it moves to Done. Look for it under Find.
