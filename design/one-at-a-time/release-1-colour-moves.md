# Release 1: the colour moves of the ink and green steps

This file lists every rule line that read amber (`--app-warning`, `--app-plan`), agent teal (`--app-agent`) or green and moved, one row per line, in a table per pull request. Line is the line number in `public/style.css` at the base of the pull request that moved it, Meaning is what the colour told the person, and Now is what the rule reads after the move, or why the rule went.

## look/1-ink

| Line | Selector | Meaning | Was | Now |
|---|---|---|---|---|
| 331 | `.msg-status, .msg-refused` | a message notice | amber | var(--app-text) |
| 356 | `.launch-warning` | a launch warning | amber | var(--app-text) |
| 358 | `.launch-dialog-message` | a message in the launch dialog | amber | var(--app-text) |
| 420 | `.relay-dot.agent` | the dot of an agent in a relay card | teal | deleted: overridden by 1981 |
| 424 | `.relay-card.overdue` | the edge of a relay card that is overdue | amber | var(--app-edge) |
| 434 | `.relay-chip.warm, .relay-chip.hot` | a relay chip for a warm or hot wait | amber | var(--app-text) |
| 569 | `.pickup.awaiting` | a pickup that is waiting | amber | var(--app-text) |
| 586 | `.agents-hosts li.outdated, .agents-hosts li.newer` | a Mac with an older or newer version | amber | var(--app-text) |
| 619 | `.ask-edited` | a note that an ask was edited | amber | var(--app-text) |
| 620 | `.row-recovery` | the edge of a recovery note on a row | amber | var(--app-edge) |
| 621 | `.row-recovery-why` | the reason in a recovery note | amber | var(--app-text) |
| 794 | `.chip-warm` | a warm chip | amber | deleted: overridden by 1623 |
| 913 | `.rec-warning` | a warning under a recommendation | amber | var(--app-text) |
| 917 | `.star-btn` | a starred mark | amber | var(--app-muted) |
| 1330 | `.sessions-indicator[data-tone="fresh"] .si-dot` | a fresh session | green | var(--app-text) |
| 1331 | `.sessions-indicator[data-tone="aging"] .si-dot` | an aging session | amber | var(--app-text-soft) |
| 1338 | `.si-older` | the word for an older session | amber | var(--app-muted) |
| 1623 | `.chip-warm` | a warm chip | amber | var(--app-raise) with var(--app-text) |
| 1796 | `.remote-instruction, .remote-refusal` | the edge of a remote instruction or refusal | amber | var(--app-edge) |
| 1807 | `.remote-login-approval` | a remote login that needs approval | amber | var(--app-text) |
| 1874 | `.remote-guest-note` | the edge of a note to a guest | amber | var(--app-edge) |
| 1981 | `.relay-dot.agent` | the dot of an agent in a relay card | teal | var(--app-text-soft) |
| 2075 | `.dash-ribbon-key.now` | the key for the "now" mark of the ribbon | teal | var(--app-hatch) |
| 2095 | `.dash-ribbon-bar` | the default colour of a ribbon bar | teal | var(--app-text-soft) |
| 2164 | `.sp-state.tone-working` | a working session in the plans list | green | var(--app-text) |
| 2165 | `.sp-state.tone-parked, .sp-state.tone-terminal` | a parked or finished session in the plans list | amber | var(--app-text-soft) |
| 2167 | `.sp-state.tone-starting, .sp-state.tone-stopping` | a session starting or stopping in the plans list | teal | var(--app-text) |
| 2170 | `.sp-hint` | a hint in the plans list | amber | var(--app-text) |
| 2176 | `.sp-note` | a note in the plans list | amber | var(--app-text) |
| 2202 | `.launch-line.tool .tx-k` | the label of a tool line in a launch | teal | var(--app-muted) |
| 2204 | `.launch-line.note .tx-k` | the label of a note line in a launch | amber | var(--app-muted) |
| 2398 | `.ma-tone-amber` | the tone of a card that cannot be used | amber | var(--app-muted) |
| 2424 | `.ma-card.ma-tone-amber .ma-state, .map-head.ma-tone-amber .map-status, .ma-fix` | the state and fix words of a card that cannot be used | amber | var(--app-muted) |
| 2490 | `.ms-message` | a message in a mesh setup step | amber | var(--app-text) |
| 2524 | `.mar-amber` | a mesh answer in the unusable tone | amber | var(--app-muted) |
| 2534 | `.chats-error` | an error in the chats list | amber | var(--app-text) |
| 2546 | `.chip.chats-live` | a live chat | teal | var(--app-raise) with var(--app-text) |
| 2561 | `.chats-here` | the "here" word of a chat | teal | var(--app-muted) |
| 2608 | `:is(.sc, .qt-row).tone-working` | a working session card | green | var(--app-text) |
| 2609 | `:is(.sc, .qt-row).tone-parked, :is(.sc, .qt-row).tone-terminal` | a parked or finished session card | amber | var(--app-text-soft) |
| 2611 | `:is(.sc, .qt-row).tone-starting, :is(.sc, .qt-row).tone-stopping` | a session card starting or stopping | teal | var(--app-text) |
| 2668 | `.sc-bar [data-seg="partial"]` | the partial segment of a session bar | amber | deleted: overridden by the plan segment rule for progress, which reads --app-text |
| 2671 | `.sc-spark path` | the sparkline of a session card | teal | var(--app-text-soft) |
| 4079 | `.find-row-problem` | a note in Find that failed to save | amber | var(--app-danger) |
| 4099 | `.find-live` | a live result in Find | teal | var(--app-raise) with var(--app-text) |

## look/1-green

Seven green rule lines stay as they are, because each is a mark for done or landed and so has no row: `.relay-dot.outcome` (lines 415 and 1992), `.mission-node.mission-done` (458), `.bar-fill` and `.board.complete .bar-fill` (627, 628 and 1749) and `.pl-bar > i` (2023). Line is the line number in `public/style.css` at the base of this pull request, which is `look/1` with the ink pull request merged.

| Line | Selector | Meaning | Was | Now |
|---|---|---|---|---|
| 320 | `.msg-delivery[data-state="now"]` | a message that arrives now | green | var(--app-text) |
| 389 | `.lb-clear` | nothing left to review | green | var(--app-text) |
| 419 | `.relay-card.relay-outcome` | a handoff that landed | green | deleted: its dot marks it |
| 424 | `.relay-result` | a handoff's result | green | var(--app-text) on var(--app-inset) |
| 429 | `.relay-chip.outcome` | "Completed" | green | var(--app-text), and the tick |
| 470 | `.mission-result.outcome` | a Plan flow outcome | green | var(--app-border), and the dot |
| 548 | `.handled-mark` | your part marked done | green | var(--app-text), and the tick |
| 549 | `.reply-block` | an answer given | green | var(--app-inset) |
| 550 | `.outcome-block` | an outcome | green | var(--app-inset), var(--app-text) |
| 564 | `.pickup.picked` | delivered to an agent | green | var(--app-text), and the dot |
| 579 | `.agents-mark[role='img']` | an agent set up | green | var(--app-text), and the tick |
| 586 | `.agents-result.success` | agents updated | green | var(--app-border) on var(--app-inset) |
| 592 | `.runtimes-result.success` | a model server saved | green | var(--app-border) on var(--app-inset) |
| 629 | `.complete-badge` | a complete plan | green | var(--app-text), and the tick |
| 749 | `.nrow-change` | a new or changed ask | green | var(--app-text), var(--app-border) |
| 859 | `.structured-code-status[data-state="success"]` | code copied | green | var(--app-text), and the dot |
| 914 | `.calm-panel` | nothing needs you | green | var(--app-border) on var(--app-surface) |
| 931 | `.relay-btn` | the Handoffs button | green | deleted: its fill; the button group sets it |
| 949 | `.handled-dot` | your part marked done, in a plan row | green | var(--app-text), and the tick |
| 978 | `.src-chip.tone-good` | an approved pull request | green | var(--app-text) |
| 1607 | `.nrow-change` | a new or changed ask | green | var(--app-text), var(--app-border) |
| 1724 | `.reply-block, .outcome-block` | an answer or an outcome | green | var(--app-inset) |
| 1737 | `.calm-panel` | nothing needs you | green | var(--app-border) on var(--app-surface) |
| 1750 | `.complete-badge` | a complete plan | green | var(--app-text) |
| 2087 | `.dash-ribbon-key-outcome` | the ribbon's "landed" key | green | var(--app-success), as a drawn dot |
| 2119 | `.dash-ribbon-mark.outcome` | an outcome on the ribbon | green | var(--app-success), as a drawn dot |
| 2131 | `.nrow-session.live` | a live session | green | var(--app-text), var(--app-border) |
| 2304 | `.dashboard-outcome:hover strong` | a hovered outcome | green | deleted: the colour; an underline marks it |
| 2305 | `.dashboard-outcome::after` | an outcome's arrow | green | deleted: the tick takes its place |
| 2311 | `.dashboard-outcome::before` | an outcome's arrival | green | var(--app-hover) |
| 2407 | `.ma-tone-up` | a running agent | green | var(--app-text) |
| 2677 | `.sc-bar [data-seg="done"]` | done work on a session bar | green | var(--app-success) |
| 3007 | `button[data-press="sent"]` | an answer sent | green | var(--app-text) |
| 3008 | `button[data-press="sent"]` | an answer sent | green | var(--app-surface) |
| 3023 | `button.opt-pill[data-press="sent"]::before` | the sent tick | green | var(--app-text) |
