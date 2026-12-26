# Release 1: the colour moves of the ink step

This file lists every rule line that read amber (`--app-warning`, `--app-plan`), agent teal (`--app-agent`) or green and moved in `look/1-ink`, one row per line. Line is the line number in `public/style.css` at the base of that pull request, Meaning is what the colour told the person, and Now is what the rule reads after the move, or why the rule went. `look/1-green` adds its own rows under the same header.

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
