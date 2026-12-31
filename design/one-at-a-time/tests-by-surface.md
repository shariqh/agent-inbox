# Tests by surface

A snapshot written by `node scripts/look-proof/proof.mjs surfaces --write`, to be written again by the plan of each release.
Do not edit it by hand: change `scripts/look-proof/surfaces.json` and write it again.

A test file counts for a surface when it contains one of the surface's selectors followed by a character that
cannot continue a name, when a `test/dom` file imports one of its helpers from `./harness` and calls it, or when
its name starts with one of the surface's named tests. The list is therefore wider than a plain `grep -rlF` of
the selectors: it also finds a helper call, and it leaves out `#searchResults` for `#search`. The proof tool's
own tests (`look-proof-*`) are left out. After each file come the selectors, helper calls (as `name(`) and test
names that matched.

## Look

Releases: 1

Selectors: `.project-disc`

DOM tests (`test/dom`):

- `test/dom/boot.test.ts`: `.project-disc`
- `test/dom/launcher-panel.test.ts`: `.project-disc`
- `test/dom/launcher.test.ts`: `.project-disc`
- `test/dom/project-discs.test.ts`: `.project-disc`
- `test/dom/tablet-projects.test.ts`: `.project-disc`
- `test/dom/theme.test.ts`: `theme.`

Other tests:

- `test/colors.test.ts`: `colors.`
- `test/dashboard-tokens.test.ts`: `dashboard-tokens.`
- `test/dead-exports.test.ts`: `dead-exports.`
- `test/electron-theme.test.ts`: `electron-theme.`
- `test/look-agents-rules.test.ts`: `look-`
- `test/look-controls.test.ts`: `look-`
- `test/look-corners.test.ts`: `look-`
- `test/look-depth.test.ts`: `look-`
- `test/look-docs.test.ts`: `look-`
- `test/look-forced.test.ts`: `look-`
- `test/look-green.test.ts`: `.project-disc`, `look-`
- `test/look-ink.test.ts`: `look-`
- `test/look-landing.test.ts`: `look-`
- `test/look-marks.test.ts`: `.project-disc`, `look-`
- `test/look-plan-picture.test.ts`: `look-`
- `test/look-shape.test.ts`: `.project-disc`, `look-`
- `test/look-shell.test.ts`: `.project-disc`, `look-`
- `test/look-stray.test.ts`: `look-`
- `test/look-timeline.test.ts`: `look-`
- `test/look-tokens.test.ts`: `look-`
- `test/look-type.test.ts`: `look-`
- `test/plans-bars.test.ts`: `plans-bars.`
- `test/remote-offline.test.ts`: `remote-offline.`
- `test/theme.test.ts`: `theme.`

## Shell

Releases: 2

Selectors: `.tab[data-tab=`, `#tabs`, `#sessionsIndicator`, `#pauseHint`, `#topbar`, `#pageTitle`, `#agentSelect`, `.floating-search`, `#agentSlot`, `#railTip`, `#projectChip`

Helpers: `tabCount`, `showInbox`

DOM tests (`test/dom`):

- `test/dom/actionability.test.ts`: `.tab[data-tab=`
- `test/dom/activity-keeps-home.test.ts`: `#sessionsIndicator`, `showInbox(`
- `test/dom/advanced-row-repaint.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/agent-cards-focus-fallback.test.ts`: `.tab[data-tab=`
- `test/dom/agent-cards-go-to-list.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/agent-cards-keys.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/agent-cards-link-chosen-tab.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/agent-cards-link-failed-read.test.ts`: `#tabs`
- `test/dom/agent-cards-links.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/agent-cards-page.test.ts`: `.tab[data-tab=`
- `test/dom/agent-setup-busy.test.ts`: `.tab[data-tab=`
- `test/dom/agent-setup-keys.test.ts`: `.tab[data-tab=`
- `test/dom/agent-setup-screens.test.ts`: `.tab[data-tab=`
- `test/dom/agent-strip.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`
- `test/dom/agents-asks.test.ts`: `.tab[data-tab=`, `#projectChip`, `showInbox(`
- `test/dom/agents-home.test.ts`: `showInbox(`
- `test/dom/agents-page.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/agents-picture.test.ts`: `.tab[data-tab=`
- `test/dom/all-chats.test.ts`: `.tab[data-tab=`
- `test/dom/all-chips.test.ts`: `.tab[data-tab=`
- `test/dom/all-counts.test.ts`: `.tab[data-tab=`, `tabCount(`
- `test/dom/all-hub-only.test.ts`: `.tab[data-tab=`
- `test/dom/all-joins.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`
- `test/dom/all-offline.test.ts`: `.tab[data-tab=`
- `test/dom/all-strip.test.ts`: `#topbar`
- `test/dom/all-timeline.test.ts`: `#agentSlot`
- `test/dom/all-usage.test.ts`: `.tab[data-tab=`
- `test/dom/all-writes.test.ts`: `.tab[data-tab=`
- `test/dom/annotation-pickup.test.ts`: `tabCount(`
- `test/dom/archived-plans-deeplink.test.ts`: `.tab[data-tab=`
- `test/dom/archived-plans.test.ts`: `.tab[data-tab=`
- `test/dom/ask-sort.test.ts`: `showInbox(`
- `test/dom/async-draft-ownership.test.ts`: `.tab[data-tab=`
- `test/dom/background-focus.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/boot.test.ts`: `.tab[data-tab=`, `#tabs`, `tabCount(`
- `test/dom/build-stamp.test.ts`: `tabCount(`
- `test/dom/card-links.test.ts`: `.tab[data-tab=`, `tabCount(`, `showInbox(`
- `test/dom/chats-continue.test.ts`: `.tab[data-tab=`
- `test/dom/chats-deeplink.test.ts`: `.tab[data-tab=`
- `test/dom/chats-jump.test.ts`: `.tab[data-tab=`
- `test/dom/chats-resume.test.ts`: `.tab[data-tab=`
- `test/dom/chats-tab.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/chats-usage.test.ts`: `.tab[data-tab=`
- `test/dom/closed-history.test.ts`: `.tab[data-tab=`, `#agentSelect`, `#projectChip`, `showInbox(`
- `test/dom/closed-projects.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`, `#projectChip`, `tabCount(`
- `test/dom/conditional-poll.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`, `showInbox(`
- `test/dom/copy-on-select.test.ts`: `showInbox(`
- `test/dom/css-cascade.test.ts`: `.tab[data-tab=`, `#topbar`, `#agentSlot`, `#railTip`
- `test/dom/dashboard-cards.test.ts`: `.tab[data-tab=`
- `test/dom/dashboard-focus.test.ts`: `.tab[data-tab=`
- `test/dom/dashboard-hours-tokens.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/dashboard-ribbon.test.ts`: `.tab[data-tab=`
- `test/dom/dashboard.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`
- `test/dom/deeplink-all-pages.test.ts`: `.tab[data-tab=`
- `test/dom/driven-sessions.test.ts`: `.tab[data-tab=`
- `test/dom/durable-drafts.test.ts`: `.tab[data-tab=`, `tabCount(`, `showInbox(`
- `test/dom/explicit-tab-scroll.test.ts`: `showInbox(`
- `test/dom/focus-item.test.ts`: `tabCount(`
- `test/dom/guest-controls.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`, `tabCount(`
- `test/dom/guest-hub.test.ts`: `.tab[data-tab=`
- `test/dom/guide-entry.test.ts`: `.tab[data-tab=`
- `test/dom/guide-sheet.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/handoff-dismiss.test.ts`: `showInbox(`
- `test/dom/harness-holds.test.ts`: `showInbox(`
- `test/dom/harness-strict.test.ts`: `.tab[data-tab=`, `tabCount(`
- `test/dom/history-ledger.test.ts`: `.tab[data-tab=`
- `test/dom/home-ask.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/home-fold-keys.test.ts`: `showInbox(`
- `test/dom/home-keeps-place.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/home-keys-actions.test.ts`: `showInbox(`
- `test/dom/home-keys-approval.test.ts`: `showInbox(`
- `test/dom/home-keys-move.test.ts`: `showInbox(`
- `test/dom/home-keys-panels.test.ts`: `showInbox(`
- `test/dom/home-keys-settings.test.ts`: `showInbox(`
- `test/dom/home-keys-shift-space.test.ts`: `showInbox(`
- `test/dom/home-keys-space.test.ts`: `showInbox(`
- `test/dom/home-keys-summary.test.ts`: `showInbox(`
- `test/dom/home-landing.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/home-launcher-dismiss.test.ts`: `showInbox(`
- `test/dom/home-launcher-queue.test.ts`: `.tab[data-tab=`
- `test/dom/home-launcher-row.test.ts`: `showInbox(`
- `test/dom/home-timeline.test.ts`: `.tab[data-tab=`
- `test/dom/home-x-key.test.ts`: `showInbox(`
- `test/dom/hub-mode.test.ts`: `.tab[data-tab=`
- `test/dom/hub-strip-keys.test.ts`: `showInbox(`
- `test/dom/idle-frame.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`, `showInbox(`
- `test/dom/idle-panes.test.ts`: `.tab[data-tab=`
- `test/dom/inspector-scroll.test.ts`: `showInbox(`
- `test/dom/issue-31.test.ts`: `.tab[data-tab=`, `tabCount(`
- `test/dom/issue-34.test.ts`: `showInbox(`
- `test/dom/issue-attention.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/issue-relations.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/item-annotation-feedback.test.ts`: `.tab[data-tab=`
- `test/dom/keyboard-first.test.ts`: `#tabs`, `showInbox(`
- `test/dom/later-dimming.test.ts`: `showInbox(`
- `test/dom/later-section.test.ts`: `.tab[data-tab=`, `tabCount(`, `showInbox(`
- `test/dom/launcher-actions.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/launcher-panel.test.ts`: `.tab[data-tab=`
- `test/dom/launcher.test.ts`: `.tab[data-tab=`, `#tabs`, `#projectChip`
- `test/dom/link-settings.test.ts`: `showInbox(`
- `test/dom/live-build.test.ts`: `#agentSlot`, `tabCount(`, `showInbox(`
- `test/dom/mesh-agents.test.ts`: `.tab[data-tab=`, `#tabs`, `showInbox(`
- `test/dom/mission-focus.test.ts`: `.tab[data-tab=`
- `test/dom/mission-map.test.ts`: `.tab[data-tab=`
- `test/dom/mobile-card-hierarchy.test.ts`: `.tab[data-tab=`
- `test/dom/motion.test.ts`: `tabCount(`
- `test/dom/note-editor.test.ts`: `.tab[data-tab=`
- `test/dom/open-card-keeps-scroll.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/opencode-subagents.test.ts`: `.tab[data-tab=`
- `test/dom/option-details.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/phone-keyboard.test.ts`: `showInbox(`
- `test/dom/pin-for-later.test.ts`: `tabCount(`, `showInbox(`
- `test/dom/plan-dependencies.test.ts`: `.tab[data-tab=`
- `test/dom/plan-grouping.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/plans-keys.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/poll-concurrency.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/pr-preview.test.ts`: `showInbox(`
- `test/dom/press-guard.test.ts`: `.tab[data-tab=`, `#pauseHint`
- `test/dom/press-items.test.ts`: `showInbox(`
- `test/dom/press-reason-state.test.ts`: `showInbox(`
- `test/dom/press-rows.test.ts`: `showInbox(`
- `test/dom/project-discs.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/project-pictures.test.ts`: `#projectChip`
- `test/dom/queue-actions.test.ts`: `showInbox(`
- `test/dom/queue-deeplink-selection.test.ts`: `showInbox(`
- `test/dom/queue-existence.test.ts`: `#tabs`
- `test/dom/queue-hidden-target.test.ts`: `#tabs`
- `test/dom/queue-roving.test.ts`: `#tabs`, `showInbox(`
- `test/dom/rail-open.test.ts`: `.tab[data-tab=`, `#tabs`, `showInbox(`
- `test/dom/rail-peek.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/rail-tip.test.ts`: `#railTip`
- `test/dom/recovery-mission-visibility.test.ts`: `.tab[data-tab=`
- `test/dom/recovery-plans-visibility.test.ts`: `.tab[data-tab=`
- `test/dom/relay-project-label.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/render-agreement.test.ts`: `.tab[data-tab=`, `tabCount(`
- `test/dom/restart-keeps-open-ask.test.ts`: `#tabs`, `showInbox(`
- `test/dom/review-queue-hold.test.ts`: `.tab[data-tab=`
- `test/dom/row-accessibility.test.ts`: `.tab[data-tab=`
- `test/dom/row-dismiss.test.ts`: `showInbox(`
- `test/dom/row-handled.test.ts`: `.tab[data-tab=`, `tabCount(`
- `test/dom/search-shortcut.test.ts`: `.tab[data-tab=`, `.floating-search`
- `test/dom/session-decay.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `#agentSlot`
- `test/dom/session-messages.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/session-page.test.ts`: `.tab[data-tab=`, `#agentSlot`
- `test/dom/session-presence.test.ts`: `#sessionsIndicator`, `#agentSlot`
- `test/dom/set-aside-draft.test.ts`: `showInbox(`
- `test/dom/settings-from-hub.test.ts`: `#tabs`
- `test/dom/settings-navigation.test.ts`: `#tabs`, `.floating-search`
- `test/dom/settings-views.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/silent-send.test.ts`: `.tab[data-tab=`, `#sessionsIndicator`, `tabCount(`
- `test/dom/slow-link.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/stranded-answers.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/structured-text.test.ts`: `.tab[data-tab=`
- `test/dom/tablet-projects.test.ts`: `.tab[data-tab=`, `#tabs`
- `test/dom/text-selection.test.ts`: `.tab[data-tab=`, `tabCount(`, `showInbox(`
- `test/dom/toggle-row-2.test.ts`: `showInbox(`
- `test/dom/toggle-row.test.ts`: `#pauseHint`
- `test/dom/undo-guest.test.ts`: `.tab[data-tab=`
- `test/dom/undo-held-elsewhere.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/undo-hold.test.ts`: `.tab[data-tab=`, `#tabs`, `showInbox(`
- `test/dom/undo-keys.test.ts`: `#tabs`, `showInbox(`
- `test/dom/undo-ways.test.ts`: `#tabs`, `showInbox(`
- `test/dom/updates.test.ts`: `tabCount(`
- `test/dom/ux-ask-keys.test.ts`: `showInbox(`
- `test/dom/ux-ask.test.ts`: `showInbox(`
- `test/dom/ux-find-chats-followups.test.ts`: `.tab[data-tab=`
- `test/dom/ux-find-chats.test.ts`: `.tab[data-tab=`
- `test/dom/ux-find-followups-list.test.ts`: `.tab[data-tab=`, `tabCount(`
- `test/dom/ux-find-followups-save.test.ts`: `.tab[data-tab=`
- `test/dom/ux-find-followups-waiting-1.test.ts`: `.tab[data-tab=`
- `test/dom/ux-find-followups-waiting-2.test.ts`: `.tab[data-tab=`
- `test/dom/ux-find-followups-waiting-3.test.ts`: `.tab[data-tab=`
- `test/dom/ux-find-keys.test.ts`: `.tab[data-tab=`
- `test/dom/ux-find.test.ts`: `.tab[data-tab=`, `#tabs`, `.floating-search`, `#projectChip`, `tabCount(`
- `test/dom/ux-home-2.test.ts`: `.tab[data-tab=`
- `test/dom/ux-home-keys.test.ts`: `showInbox(`
- `test/dom/ux-home.test.ts`: `.tab[data-tab=`, `#tabs`, `tabCount(`, `showInbox(`
- `test/dom/ux-plans-followups.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/ux-plans.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/viewer-restart.test.ts`: `.tab[data-tab=`, `showInbox(`
- `test/dom/working-quiet-lanes.test.ts`: `.tab[data-tab=`

Other tests:

- `test/critical-fixes.test.ts`: `#pauseHint`
- `test/editorial-shell.test.ts`: `.floating-search`
- `test/find-style.test.ts`: `#topbar`, `.floating-search`
- `test/issue-31-followups.test.ts`: `#pauseHint`
- `test/keys.test.ts`: `#tabs`, `#sessionsIndicator`
- `test/look-controls.test.ts`: `.tab[data-tab=`, `#agentSelect`, `.floating-search`
- `test/look-corners.test.ts`: `#agentSelect`, `.floating-search`
- `test/look-depth.test.ts`: `#tabs`, `#topbar`, `.floating-search`
- `test/look-forced.test.ts`: `.floating-search`
- `test/look-ink.test.ts`: `.tab[data-tab=`, `.floating-search`
- `test/look-shell.test.ts`: `.tab[data-tab=`, `#tabs`, `#sessionsIndicator`, `#pauseHint`, `#topbar`, `#pageTitle`, `#agentSelect`, `.floating-search`, `#agentSlot`, `#railTip`, `#projectChip`
- `test/shell.test.ts`: `#pauseHint`, `.floating-search`

## Home's asks

Releases: 6

Selectors: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `.calm-panel`, `.queue-list`, `.queue-figure`, `.ask-title`, `#priorityMenu`, `.queue-footer`

Helpers: `rows`, `row`, `rowTitles`, `frontId`, `queueLines`

DOM tests (`test/dom`):

- `test/dom/action-dispositions.test.ts`: `.nrow-title`, `row(`, `rowTitles(`
- `test/dom/action-lifecycle-view.test.ts`: `.nrow-card`, `row(`, `rowTitles(`
- `test/dom/actionability.test.ts`: `.nrow-card`, `.nrow-title`, `.ask-title`, `row(`
- `test/dom/activity-keeps-home.test.ts`: `.nrow-card`, `row(`, `rowTitles(`
- `test/dom/advanced-row-repaint.test.ts`: `#needsYouList`, `.nrow-card`, `row(`
- `test/dom/agents-asks.test.ts`: `#needsYouList`, `row(`, `frontId(`
- `test/dom/agents-home.test.ts`: `#needsYouList`, `.nrow`, `data-card-id`, `.nrow-title`, `rows(`
- `test/dom/all-chips.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`
- `test/dom/all-counts.test.ts`: `#needsYouList`, `data-card-id`, `rowTitles(`
- `test/dom/all-files-desk.test.ts`: `row(`
- `test/dom/all-hub-only.test.ts`: `row(`
- `test/dom/all-joins.test.ts`: `data-card-id`
- `test/dom/all-offline.test.ts`: `#needsYouList`, `.nrow-card`, `data-card-id`, `.queue-list`, `row(`
- `test/dom/all-reads.test.ts`: `#needsYouList`, `.nrow`, `data-card-id`, `.nrow-title`, `rowTitles(`
- `test/dom/all-strip-2.test.ts`: `rows(`
- `test/dom/all-strip.test.ts`: `.nrow-card`
- `test/dom/all-writes.test.ts`: `row(`
- `test/dom/annotation-pickup.test.ts`: `.nrow-card`, `row(`, `rowTitles(`
- `test/dom/archived-plans-deeplink.test.ts`: `data-card-id`
- `test/dom/archived-plans.test.ts`: `data-card-id`
- `test/dom/ask-sort.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `row(`, `rowTitles(`
- `test/dom/async-draft-ownership.test.ts`: `row(`
- `test/dom/background-focus.test.ts`: `row(`, `frontId(`
- `test/dom/boot.test.ts`: `#needsYouList`, `.nrow`, `data-card-id`, `.nrow-title`, `.queue-figure`, `rows(`, `rowTitles(`
- `test/dom/build-stamp.test.ts`: `rowTitles(`
- `test/dom/card-links.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.ask-title`, `row(`, `frontId(`
- `test/dom/closed-history-deeplink.test.ts`: `data-card-id`
- `test/dom/closed-history.test.ts`: `row(`
- `test/dom/closed-project-peek-escape.test.ts`: `rowTitles(`
- `test/dom/closed-projects.test.ts`: `rowTitles(`
- `test/dom/conditional-poll.test.ts`: `data-card-id`, `row(`
- `test/dom/copy-on-select.test.ts`: `.nrow-card`, `row(`
- `test/dom/css-cascade.test.ts`: `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`
- `test/dom/dashboard-cards.test.ts`: `#needsYouList`, `.nrow`, `.queue-list`
- `test/dom/dashboard-focus.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.queue-list`, `row(`
- `test/dom/dashboard-hours-tokens.test.ts`: `row(`
- `test/dom/dashboard.test.ts`: `#needsYouList`, `.nrow`, `data-card-id`, `.queue-list`, `row(`
- `test/dom/deeplink-all-pages.test.ts`: `data-card-id`
- `test/dom/driven-sessions.test.ts`: `#needsYouList`, `row(`
- `test/dom/durable-drafts.test.ts`: `#needsYouList`, `.nrow-card`, `.queue-footer`, `row(`, `rowTitles(`, `frontId(`
- `test/dom/explicit-tab-scroll.test.ts`: `.nrow-card`, `row(`
- `test/dom/focus-item.test.ts`: `.nrow`, `.nrow-card`, `rows(`, `row(`, `rowTitles(`
- `test/dom/guest-controls.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `rows(`, `row(`
- `test/dom/guest-hub.test.ts`: `row(`
- `test/dom/handoff-dismiss.test.ts`: `row(`
- `test/dom/harness-holds.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.queue-list`
- `test/dom/harness.test.ts`: `row(`, `rowTitles(`, `frontId(`
- `test/dom/home-ask.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `.calm-panel`, `.queue-list`, `.ask-title`, `.queue-footer`, `row(`, `frontId(`, `queueLines(`
- `test/dom/home-fold-keys.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `.queue-list`, `row(`, `frontId(`, `queueLines(`
- `test/dom/home-keeps-place.test.ts`: `#needsYouList`, `.nrow`, `rows(`, `row(`, `queueLines(`
- `test/dom/home-keys-actions.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.nrow-title`, `frontId(`, `queueLines(`
- `test/dom/home-keys-approval.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.nrow-title`, `row(`, `frontId(`
- `test/dom/home-keys-guest.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `frontId(`
- `test/dom/home-keys-move.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `frontId(`, `queueLines(`
- `test/dom/home-keys-panels.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.queue-list`, `frontId(`
- `test/dom/home-keys-shift-space.test.ts`: `frontId(`
- `test/dom/home-keys-space.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`
- `test/dom/home-keys-summary.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `frontId(`
- `test/dom/home-landing.test.ts`: `frontId(`
- `test/dom/home-launcher-queue.test.ts`: `#needsYouList`, `.queue-footer`
- `test/dom/home-launcher-row.test.ts`: `#needsYouList`, `.nrow`
- `test/dom/home-timeline.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `.queue-list`, `.queue-footer`
- `test/dom/hub-strip-keys.test.ts`: `row(`
- `test/dom/idle-frame.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.queue-list`, `row(`, `rowTitles(`, `queueLines(`
- `test/dom/idle-panes.test.ts`: `data-card-id`
- `test/dom/inspector-scroll.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.queue-list`, `.queue-footer`, `row(`
- `test/dom/issue-31.test.ts`: `#needsYouList`, `row(`, `rowTitles(`
- `test/dom/issue-34.test.ts`: `row(`
- `test/dom/issue-attention.test.ts`: `#needsYouList`, `rows(`
- `test/dom/issue-relations.test.ts`: `.nrow-card`, `data-card-id`, `row(`, `frontId(`
- `test/dom/item-annotation-feedback.test.ts`: `data-card-id`
- `test/dom/keyboard-first.test.ts`: `.nrow`, `.nrow-card`, `row(`, `frontId(`, `queueLines(`
- `test/dom/later-dimming.test.ts`: `#needsYouList`, `.nrow-card`, `row(`
- `test/dom/later-section.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.queue-footer`, `rows(`, `row(`
- `test/dom/launch-ask-refusal.test.ts`: `row(`
- `test/dom/launcher-actions.test.ts`: `#needsYouList`, `.nrow-card`, `data-card-id`, `.nrow-title`, `row(`
- `test/dom/launcher.test.ts`: `.nrow-card`, `data-card-id`
- `test/dom/link-settings.test.ts`: `.nrow-card`, `row(`
- `test/dom/live-build.test.ts`: `rows(`
- `test/dom/mesh-agents.test.ts`: `.nrow-title`, `rows(`
- `test/dom/mission-map.test.ts`: `data-card-id`
- `test/dom/mobile-card-hierarchy.test.ts`: `.nrow-card`, `rows(`, `row(`, `frontId(`
- `test/dom/motion.test.ts`: `row(`, `rowTitles(`
- `test/dom/multiline-responses.test.ts`: `.nrow-title`, `row(`
- `test/dom/note-editor.test.ts`: `#needsYouList`, `.nrow-card`, `row(`
- `test/dom/open-card-keeps-scroll.test.ts`: `.nrow-card`, `row(`
- `test/dom/option-details.test.ts`: `row(`
- `test/dom/page-scroll.test.ts`: `row(`, `frontId(`
- `test/dom/phone-keyboard.test.ts`: `.nrow-title`, `row(`, `frontId(`
- `test/dom/pin-for-later.test.ts`: `#needsYouList`, `.nrow-card`, `rows(`, `row(`
- `test/dom/plan-dependencies.test.ts`: `data-card-id`
- `test/dom/plan-grouping.test.ts`: `data-card-id`, `row(`
- `test/dom/plans-keys.test.ts`: `.nrow-card`, `row(`
- `test/dom/poll-concurrency.test.ts`: `.nrow-card`, `row(`
- `test/dom/pr-preview.test.ts`: `#needsYouList`, `.nrow`, `row(`
- `test/dom/press-guard.test.ts`: `.nrow-card`, `row(`, `rowTitles(`
- `test/dom/press-items.test.ts`: `.nrow-card`, `data-card-id`, `row(`, `frontId(`, `queueLines(`
- `test/dom/press-reason-state.test.ts`: `.nrow-card`, `row(`, `queueLines(`
- `test/dom/press-rows.test.ts`: `.nrow-card`, `data-card-id`, `row(`, `frontId(`, `queueLines(`
- `test/dom/queue-actions.test.ts`: `#needsYouList`, `.nrow-card`, `.nrow-title`, `row(`, `frontId(`, `queueLines(`
- `test/dom/queue-deeplink-lenses.test.ts`: `row(`, `rowTitles(`
- `test/dom/queue-deeplink-selection.test.ts`: `.nrow-card`, `.queue-footer`, `row(`, `frontId(`
- `test/dom/queue-draft-multiple-revisions.test.ts`: `#needsYouList`, `data-card-id`
- `test/dom/queue-draft-removal.test.ts`: `row(`, `rowTitles(`
- `test/dom/queue-draft-revision.test.ts`: `#needsYouList`, `row(`
- `test/dom/queue-existence.test.ts`: `.nrow-card`, `row(`
- `test/dom/queue-hidden-target.test.ts`: `row(`
- `test/dom/queue-roving.test.ts`: `#needsYouList`, `.nrow`, `.nrow-title`, `row(`, `frontId(`, `queueLines(`
- `test/dom/rail-peek.test.ts`: `data-card-id`
- `test/dom/recovery-mission-visibility.test.ts`: `#needsYouList`
- `test/dom/recovery-plans-visibility.test.ts`: `row(`
- `test/dom/recovery-triage-visibility.test.ts`: `row(`
- `test/dom/relay-project-label.test.ts`: `row(`, `rowTitles(`
- `test/dom/render-agreement.test.ts`: `#needsYouList`, `row(`, `rowTitles(`
- `test/dom/restart-keeps-open-ask.test.ts`: `.nrow-card`, `rows(`, `row(`, `frontId(`
- `test/dom/review-queue-hold.test.ts`: `#needsYouList`, `.queue-footer`
- `test/dom/row-accessibility.test.ts`: `#needsYouList`, `.queue-list`, `rows(`, `row(`, `frontId(`
- `test/dom/row-dismiss.test.ts`: `#needsYouList`, `row(`, `rowTitles(`
- `test/dom/row-handled.test.ts`: `.nrow-card`, `row(`, `rowTitles(`
- `test/dom/search-index.test.ts`: `.nrow-title`, `row(`, `rowTitles(`
- `test/dom/search-shortcut-2.test.ts`: `rows(`, `row(`, `frontId(`
- `test/dom/search-shortcut.test.ts`: `.nrow-card`, `data-card-id`, `rows(`, `row(`
- `test/dom/session-decay.test.ts`: `rows(`
- `test/dom/session-messages.test.ts`: `#needsYouList`, `.nrow-card`, `.nrow-title`, `rows(`
- `test/dom/session-page-keys.test.ts`: `#needsYouList`, `.nrow`
- `test/dom/set-aside-draft.test.ts`: `#needsYouList`, `row(`, `frontId(`
- `test/dom/settings-remote.test.ts`: `.nrow-card`, `row(`
- `test/dom/silent-send.test.ts`: `.nrow-card`, `.nrow-title`, `row(`, `rowTitles(`
- `test/dom/slow-link.test.ts`: `row(`
- `test/dom/stranded-answers.test.ts`: `#needsYouList`, `row(`
- `test/dom/structured-text.test.ts`: `.nrow-card`, `data-card-id`, `.ask-title`, `row(`
- `test/dom/tablet-projects.test.ts`: `rows(`, `rowTitles(`
- `test/dom/text-selection.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `.ask-title`, `row(`
- `test/dom/theme.test.ts`: `row(`
- `test/dom/toggle-row-2.test.ts`: `.nrow-title`, `row(`, `frontId(`
- `test/dom/toggle-row.test.ts`: `.nrow`, `.nrow-card`, `data-card-id`, `rows(`, `row(`, `rowTitles(`, `frontId(`
- `test/dom/undo-guest.test.ts`: `.nrow-card`, `row(`, `frontId(`
- `test/dom/undo-held-elsewhere.test.ts`: `#needsYouList`, `.nrow`, `data-card-id`
- `test/dom/undo-hold.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.queue-list`, `frontId(`, `queueLines(`
- `test/dom/undo-keys.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.queue-list`, `frontId(`, `queueLines(`
- `test/dom/undo-ways.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.queue-list`, `.ask-title`, `frontId(`, `queueLines(`
- `test/dom/updates.test.ts`: `rowTitles(`
- `test/dom/ux-ask-keys.test.ts`: `.nrow-card`, `row(`, `frontId(`, `queueLines(`
- `test/dom/ux-ask.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `row(`
- `test/dom/ux-find.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.queue-footer`
- `test/dom/ux-home-2.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `row(`, `frontId(`, `queueLines(`
- `test/dom/ux-home-keys.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `frontId(`, `queueLines(`
- `test/dom/ux-home-panel-keys.test.ts`: `#needsYouList`, `.nrow`, `row(`
- `test/dom/ux-home.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `.queue-figure`, `.queue-footer`, `rows(`, `row(`
- `test/dom/ux-plans-followups.test.ts`: `data-card-id`
- `test/dom/ux-plans.test.ts`: `#needsYouList`, `.nrow-card`, `data-card-id`, `row(`
- `test/dom/viewer-restart.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.queue-list`, `row(`
- `test/dom/working-quiet-lanes.test.ts`: `#needsYouList`, `.nrow`, `data-card-id`

Other tests:

- `test/badge.test.ts`: `data-card-id`
- `test/card.test.ts`: `.nrow-card`
- `test/critical-fixes.test.ts`: `#needsYouList`, `.nrow`, `data-card-id`
- `test/editorial-shell.test.ts`: `.nrow-card`
- `test/home-ask-css.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.nrow-title`, `.calm-panel`, `.queue-list`, `.ask-title`, `#priorityMenu`, `.queue-footer`
- `test/key-hints.test.ts`: `.nrow-card`, `data-card-id`
- `test/keys.test.ts`: `.nrow`
- `test/look-corners.test.ts`: `#needsYouList`, `.nrow`, `.nrow-card`, `.calm-panel`
- `test/look-depth.test.ts`: `.nrow-card`
- `test/look-forced.test.ts`: `.nrow-card`
- `test/look-green.test.ts`: `.nrow`, `.calm-panel`
- `test/look-ink.test.ts`: `.nrow`
- `test/look-marks.test.ts`: `.nrow`
- `test/poll.test.ts`: `.nrow`
- `test/theme.test.ts`: `.nrow`, `.nrow-title`, `.queue-list`

## Home's timeline

Releases: 6

Selectors: `#homeTimeline`, `.home-timeline`, `.ht-line`, `.ht-fold`, `.ht-band`, `.hb-col`

DOM tests (`test/dom`):

- `test/dom/home-timeline.test.ts`: `#homeTimeline`, `.home-timeline`, `.ht-band`, `.hb-col`

Other tests:

- `test/look-shape.test.ts`: `.home-timeline`, `.ht-fold`
- `test/look-timeline.test.ts`: `.home-timeline`, `.ht-line`, `.ht-band`, `.hb-col`

## An ask's answer

Releases: 6

Selectors: `.opt-pill`, `.opt-detail`, `.compare-toggle`, `.reply-input`, `.reply-row`, `data-press-control`, `.write-error`, `#undoLine`

Helpers: `answerInput`, `sendButton`, `holdPast`

DOM tests (`test/dom`):

- `test/dom/action-dispositions.test.ts`: `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/action-lifecycle-view.test.ts`: `.opt-pill`
- `test/dom/actionability.test.ts`: `.opt-pill`, `holdPast(`
- `test/dom/advanced-row-repaint.test.ts`: `.reply-input`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/agents-asks.test.ts`: `.opt-pill`, `.opt-detail`, `.reply-input`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/agents-home.test.ts`: `.opt-pill`
- `test/dom/all-hub-only.test.ts`: `.opt-pill`, `.write-error`
- `test/dom/all-offline.test.ts`: `data-press-control`, `.write-error`, `answerInput(`, `sendButton(`
- `test/dom/all-writes.test.ts`: `.opt-pill`, `data-press-control`, `.write-error`, `#undoLine`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/annotation-pickup.test.ts`: `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/ask-sort.test.ts`: `answerInput(`
- `test/dom/async-draft-ownership.test.ts`: `.reply-input`, `.write-error`, `answerInput(`, `holdPast(`
- `test/dom/card-links.test.ts`: `.opt-detail`
- `test/dom/closed-history.test.ts`: `answerInput(`
- `test/dom/conditional-poll.test.ts`: `answerInput(`
- `test/dom/copy-on-select.test.ts`: `answerInput(`
- `test/dom/css-cascade.test.ts`: `holdPast(`
- `test/dom/dashboard-cards.test.ts`: `.reply-input`
- `test/dom/dashboard-focus.test.ts`: `.opt-pill`, `.reply-input`
- `test/dom/dashboard-hours-tokens.test.ts`: `answerInput(`
- `test/dom/dashboard.test.ts`: `answerInput(`
- `test/dom/driven-sessions.test.ts`: `.opt-pill`, `data-press-control`, `.write-error`, `#undoLine`, `holdPast(`
- `test/dom/durable-drafts.test.ts`: `.reply-input`, `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/guest-controls.test.ts`: `.opt-pill`, `.reply-input`, `data-press-control`, `holdPast(`
- `test/dom/guest-hub.test.ts`: `data-press-control`, `#undoLine`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/handoff-dismiss.test.ts`: `holdPast(`
- `test/dom/home-ask.test.ts`: `.opt-pill`, `.opt-detail`, `.reply-input`, `.reply-row`, `data-press-control`, `#undoLine`, `holdPast(`
- `test/dom/home-fold-keys.test.ts`: `.opt-pill`, `holdPast(`
- `test/dom/home-keys-actions.test.ts`: `data-press-control`, `holdPast(`
- `test/dom/home-keys-guest.test.ts`: `holdPast(`
- `test/dom/home-keys-space.test.ts`: `.opt-pill`
- `test/dom/home-keys-summary.test.ts`: `#undoLine`
- `test/dom/home-launcher-dismiss.test.ts`: `holdPast(`
- `test/dom/home-timeline.test.ts`: `.opt-pill`, `holdPast(`
- `test/dom/home-x-key.test.ts`: `holdPast(`
- `test/dom/hub-strip-keys.test.ts`: `holdPast(`
- `test/dom/idle-frame.test.ts`: `.opt-pill`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/inspector-scroll.test.ts`: `.opt-pill`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/issue-31.test.ts`: `answerInput(`
- `test/dom/issue-34.test.ts`: `answerInput(`, `sendButton(`
- `test/dom/issue-relations.test.ts`: `answerInput(`
- `test/dom/keyboard-first.test.ts`: `.opt-pill`, `answerInput(`, `holdPast(`
- `test/dom/later-section.test.ts`: `.reply-input`, `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/launch-ask-refusal.test.ts`: `.write-error`, `answerInput(`, `holdPast(`
- `test/dom/launcher-actions.test.ts`: `data-press-control`, `answerInput(`, `holdPast(`
- `test/dom/mission-focus.test.ts`: `.reply-input`
- `test/dom/mobile-card-hierarchy.test.ts`: `.opt-detail`, `.compare-toggle`
- `test/dom/motion.test.ts`: `answerInput(`
- `test/dom/multiline-responses.test.ts`: `answerInput(`, `holdPast(`
- `test/dom/option-details.test.ts`: `.opt-detail`, `.compare-toggle`, `.reply-row`
- `test/dom/phone-keyboard.test.ts`: `holdPast(`
- `test/dom/pin-for-later.test.ts`: `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/plan-grouping.test.ts`: `answerInput(`
- `test/dom/poll-concurrency.test.ts`: `answerInput(`
- `test/dom/pr-preview.test.ts`: `answerInput(`
- `test/dom/press-items.test.ts`: `.opt-pill`, `data-press-control`, `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/press-panel.test.ts`: `.write-error`, `holdPast(`
- `test/dom/press-reason-state.test.ts`: `.opt-pill`, `data-press-control`, `.write-error`, `holdPast(`
- `test/dom/press-rows.test.ts`: `.opt-pill`, `data-press-control`, `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/queue-actions.test.ts`: `.opt-pill`, `.reply-input`, `.reply-row`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/queue-deeplink-selection.test.ts`: `holdPast(`
- `test/dom/queue-draft-multiple-revisions.test.ts`: `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/queue-draft-removal.test.ts`: `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/queue-draft-revision.test.ts`: `answerInput(`, `sendButton(`
- `test/dom/recovery-mission-visibility.test.ts`: `.reply-input`, `holdPast(`
- `test/dom/recovery-plans-visibility.test.ts`: `answerInput(`
- `test/dom/recovery-triage-visibility.test.ts`: `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/restart-keeps-open-ask.test.ts`: `answerInput(`
- `test/dom/row-dismiss.test.ts`: `holdPast(`
- `test/dom/row-handled.test.ts`: `.reply-input`, `.write-error`, `holdPast(`
- `test/dom/search-index.test.ts`: `.opt-detail`, `.compare-toggle`
- `test/dom/search-shortcut.test.ts`: `answerInput(`
- `test/dom/session-messages.test.ts`: `.reply-input`
- `test/dom/set-aside-draft.test.ts`: `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/silent-send.test.ts`: `.reply-input`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/stranded-answers.test.ts`: `.opt-pill`, `.reply-input`, `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/text-selection.test.ts`: `answerInput(`
- `test/dom/theme.test.ts`: `answerInput(`
- `test/dom/toggle-row-2.test.ts`: `holdPast(`
- `test/dom/toggle-row.test.ts`: `.reply-input`, `.write-error`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/undo-guest.test.ts`: `.opt-pill`, `data-press-control`, `holdPast(`
- `test/dom/undo-held-elsewhere.test.ts`: `.opt-pill`, `data-press-control`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/undo-hold.test.ts`: `.opt-pill`, `.reply-input`, `answerInput(`, `holdPast(`
- `test/dom/undo-keys.test.ts`: `#undoLine`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/undo-ways.test.ts`: `.opt-pill`, `data-press-control`, `.write-error`, `#undoLine`, `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/ux-ask-keys.test.ts`: `answerInput(`, `holdPast(`
- `test/dom/ux-ask.test.ts`: `.opt-pill`, `.opt-detail`, `.compare-toggle`, `.reply-input`, `.reply-row`, `data-press-control`, `answerInput(`, `holdPast(`
- `test/dom/ux-home-keys.test.ts`: `holdPast(`
- `test/dom/ux-home-panel-keys.test.ts`: `holdPast(`
- `test/dom/ux-home.test.ts`: `answerInput(`, `sendButton(`, `holdPast(`
- `test/dom/ux-plans-followups.test.ts`: `.reply-input`
- `test/dom/ux-plans.test.ts`: `.opt-pill`, `.reply-input`, `data-press-control`, `holdPast(`
- `test/dom/viewer-restart.test.ts`: `.opt-pill`, `.write-error`, `#undoLine`, `answerInput(`, `sendButton(`, `holdPast(`

Other tests:

- `test/critical-fixes.test.ts`: `.write-error`
- `test/editorial-shell.test.ts`: `.opt-pill`, `.reply-row`
- `test/home-ask-css.test.ts`: `.opt-pill`, `.opt-detail`
- `test/look-controls.test.ts`: `.opt-pill`, `.compare-toggle`, `.reply-input`, `.reply-row`
- `test/look-corners.test.ts`: `.opt-pill`, `.compare-toggle`, `.reply-row`
- `test/look-ink.test.ts`: `.opt-pill`
- `test/look-shape.test.ts`: `.opt-pill`
- `test/press-style.test.ts`: `.opt-pill`
- `test/undo-line.test.ts`: `#undoLine`

## Plans

Releases: 7

Selectors: `#boards`, `.board-row`, `.row-panel`, `#plans-view-toggle`, `#missionbox`, `.plan-flow-open`, `.archived-fold`, `.row-panel-row`

DOM tests (`test/dom`):

- `test/dom/actionability.test.ts`: `#boards`, `.board-row`, `.row-panel`
- `test/dom/all-chips.test.ts`: `#boards`
- `test/dom/all-hub-only.test.ts`: `#boards`
- `test/dom/all-joins.test.ts`: `#boards`
- `test/dom/all-offline.test.ts`: `#boards`, `.plan-flow-open`
- `test/dom/all-writes.test.ts`: `#boards`, `.board-row`
- `test/dom/archived-plans-deeplink.test.ts`: `#boards`, `.archived-fold`
- `test/dom/archived-plans.test.ts`: `#boards`, `.board-row`, `#missionbox`, `.archived-fold`
- `test/dom/async-draft-ownership.test.ts`: `#boards`, `#missionbox`, `.row-panel-row`
- `test/dom/background-focus.test.ts`: `#boards`
- `test/dom/boot.test.ts`: `#boards`
- `test/dom/card-links.test.ts`: `#boards`, `.board-row`, `.row-panel`
- `test/dom/conditional-poll.test.ts`: `#boards`
- `test/dom/css-cascade.test.ts`: `#boards`, `#missionbox`
- `test/dom/deeplink-all-pages.test.ts`: `#boards`, `.board-row`, `.archived-fold`
- `test/dom/durable-drafts.test.ts`: `#boards`, `.board-row`, `.row-panel-row`
- `test/dom/guest-controls.test.ts`: `#boards`, `.board-row`, `.archived-fold`
- `test/dom/home-ask.test.ts`: `#boards`, `.row-panel`
- `test/dom/home-keeps-place.test.ts`: `#boards`
- `test/dom/idle-frame.test.ts`: `#boards`
- `test/dom/idle-panes.test.ts`: `#boards`, `.archived-fold`, `.row-panel-row`
- `test/dom/issue-attention.test.ts`: `#boards`
- `test/dom/issue-relations.test.ts`: `#boards`, `.board-row`, `.row-panel-row`
- `test/dom/later-section.test.ts`: `#boards`, `.row-panel-row`
- `test/dom/launcher-actions.test.ts`: `#boards`, `.plan-flow-open`
- `test/dom/launcher.test.ts`: `#boards`
- `test/dom/mission-focus.test.ts`: `#boards`
- `test/dom/mission-map.test.ts`: `#boards`, `.row-panel`
- `test/dom/option-details.test.ts`: `#boards`, `.board-row`, `.row-panel`
- `test/dom/plan-dependencies.test.ts`: `#boards`, `.board-row`, `.row-panel-row`
- `test/dom/plan-grouping.test.ts`: `#boards`, `.board-row`, `.row-panel-row`
- `test/dom/poll-concurrency.test.ts`: `#boards`
- `test/dom/press-guard.test.ts`: `#boards`, `.row-panel`
- `test/dom/rail-peek.test.ts`: `#boards`
- `test/dom/recovery-mission-visibility.test.ts`: `#boards`
- `test/dom/render-agreement.test.ts`: `#boards`, `.archived-fold`
- `test/dom/row-handled.test.ts`: `#boards`, `.board-row`, `.row-panel`
- `test/dom/search-index.test.ts`: `#boards`, `.board-row`, `.row-panel`, `.row-panel-row`
- `test/dom/silent-send.test.ts`: `#boards`, `.row-panel`, `.archived-fold`
- `test/dom/stranded-answers.test.ts`: `#boards`, `.board-row`, `.row-panel-row`
- `test/dom/structured-text.test.ts`: `#boards`, `.board-row`, `.row-panel`
- `test/dom/text-selection.test.ts`: `#boards`
- `test/dom/undo-guest.test.ts`: `#boards`, `.board-row`
- `test/dom/undo-held-elsewhere.test.ts`: `#boards`, `.board-row`, `#missionbox`
- `test/dom/undo-hold.test.ts`: `#boards`, `.board-row`
- `test/dom/undo-ways.test.ts`: `#boards`, `.board-row`
- `test/dom/ux-ask.test.ts`: `.row-panel`
- `test/dom/ux-plans-followups.test.ts`: `#boards`, `.board-row`, `.row-panel-row`
- `test/dom/ux-plans.test.ts`: `#boards`, `.board-row`, `.row-panel`, `#plans-view-toggle`, `#missionbox`, `.archived-fold`, `.row-panel-row`

Other tests:

- `test/badge.test.ts`: `#boards`
- `test/home-ask-css.test.ts`: `.row-panel`
- `test/hub-view.test.ts`: `#boards`
- `test/look-controls.test.ts`: `#boards`, `.row-panel`
- `test/look-corners.test.ts`: `#boards`
- `test/look-depth.test.ts`: `#boards`
- `test/look-forced.test.ts`: `#boards`
- `test/look-ink.test.ts`: `.row-panel`
- `test/look-plan-picture.test.ts`: `#boards`
- `test/look-type.test.ts`: `.row-panel`

## Agents and sessions

Releases: 5

Selectors: `.sc-doing`, `.dash-ribbon`, `.dash-ribbon-bar`, `.dash-focus-close`, `.agents-result`, `.dashboard-outcome-list`, `#agentsStats .stat`, `#dashFocus`, `data-session-card`, `#agents`, `data-tab="agents"`, `#agentsRange`, `.lanes-slot`, `.sp-back`, `.sp-facts`, `#dashFocusMore`, `data-strip-session`, `.strip-more`, `.strip-quiet`, `.tl-pill`, `.tl-rail`, `.tl-mark`, `.ap-block`, `.at-legend`, `.sp-lane`

Helpers: `showAgents`

DOM tests (`test/dom`):

- `test/dom/activity-keeps-home.test.ts`: `.sc-doing`, `data-session-card`
- `test/dom/advanced-row-repaint.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/agent-figures.test.ts`: `.ap-block`, `.at-legend`
- `test/dom/agent-strip.test.ts`: `#dashFocus`, `data-tab="agents"`, `.sp-back`, `data-strip-session`, `.strip-more`, `.strip-quiet`
- `test/dom/agents-asks.test.ts`: `.sc-doing`, `.dash-focus-close`, `#dashFocus`, `data-session-card`, `data-tab="agents"`, `#agentsRange`
- `test/dom/agents-home.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`, `.sp-back`
- `test/dom/agents-opencode.test.ts`: `.agents-result`
- `test/dom/agents-page.test.ts`: `data-session-card`, `#agents`, `data-tab="agents"`, `#agentsRange`, `.lanes-slot`, `showAgents(`
- `test/dom/agents-picture.test.ts`: `#agentsStats .stat`, `#dashFocus`, `data-tab="agents"`, `#agentsRange`, `.tl-pill`, `.tl-rail`, `.tl-mark`, `.ap-block`, `.sp-lane`
- `test/dom/agents-setup.test.ts`: `.sc-doing`, `.agents-result`, `#dashFocus`, `data-session-card`
- `test/dom/all-chats.test.ts`: `data-tab="agents"`
- `test/dom/all-chips.test.ts`: `data-session-card`
- `test/dom/all-counts.test.ts`: `#agentsStats .stat`, `data-session-card`, `data-tab="agents"`, `showAgents(`
- `test/dom/all-files-desk.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`, `.sp-back`, `#dashFocusMore`
- `test/dom/all-hub-only.test.ts`: `.sc-doing`, `#agentsStats .stat`, `#dashFocus`, `data-session-card`, `.at-legend`, `showAgents(`
- `test/dom/all-joins.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/all-offline.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/all-timeline.test.ts`: `.strip-quiet`, `showAgents(`
- `test/dom/all-usage.test.ts`: `#agentsStats .stat`, `.at-legend`, `showAgents(`
- `test/dom/all-writes.test.ts`: `#dashFocus`, `data-session-card`
- `test/dom/archived-plans.test.ts`: `.dashboard-outcome-list`
- `test/dom/card-links.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/chats-continue.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`, `data-tab="agents"`
- `test/dom/chats-jump.test.ts`: `data-session-card`
- `test/dom/closed-history.test.ts`: `.dashboard-outcome-list`, `#agentsRange`
- `test/dom/closed-projects.test.ts`: `data-strip-session`
- `test/dom/conditional-history.test.ts`: `.dash-ribbon-bar`, `#agentsStats .stat`, `#agentsRange`, `showAgents(`
- `test/dom/conditional-poll.test.ts`: `.strip-quiet`
- `test/dom/dashboard-cards.test.ts`: `.sc-doing`, `data-session-card`
- `test/dom/dashboard-focus.test.ts`: `.sc-doing`, `.dash-focus-close`, `#dashFocus`, `data-session-card`, `#agents`, `.sp-back`
- `test/dom/dashboard-hours-tokens.test.ts`: `.dash-ribbon-bar`, `#agentsStats .stat`, `data-tab="agents"`, `#agentsRange`, `.at-legend`, `showAgents(`
- `test/dom/dashboard-ribbon.test.ts`: `.dash-ribbon-bar`, `.dashboard-outcome-list`, `#agentsStats .stat`, `data-session-card`, `#agents`, `#agentsRange`, `showAgents(`
- `test/dom/dashboard.test.ts`: `.sc-doing`, `.dash-ribbon-bar`, `#agentsStats .stat`, `data-session-card`, `#agents`, `#agentsRange`, `.strip-quiet`, `showAgents(`
- `test/dom/driven-sessions.test.ts`: `.sc-doing`, `.dash-focus-close`, `#dashFocus`, `data-session-card`, `.sp-back`, `#dashFocusMore`
- `test/dom/guest-controls.test.ts`: `#dashFocus`, `showAgents(`
- `test/dom/home-ask.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/home-keeps-place.test.ts`: `data-session-card`
- `test/dom/home-landing.test.ts`: `data-session-card`, `.sp-back`
- `test/dom/home-timeline.test.ts`: `data-session-card`, `data-tab="agents"`, `.lanes-slot`, `.tl-pill`, `.tl-rail`, `showAgents(`
- `test/dom/idle-frame.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`, `#agents`, `.strip-quiet`, `showAgents(`
- `test/dom/launcher-actions.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/launcher.test.ts`: `#dashFocus`
- `test/dom/live-build.test.ts`: `.sc-doing`, `.dash-focus-close`, `#dashFocus`, `data-session-card`, `data-strip-session`
- `test/dom/mesh-agents.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`, `data-tab="agents"`
- `test/dom/opencode-subagents.test.ts`: `#dashFocus`, `data-session-card`
- `test/dom/option-details.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/press-panel.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/relay-project-label.test.ts`: `#agents`, `showAgents(`
- `test/dom/search-shortcut.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/session-decay.test.ts`: `.sc-doing`, `data-session-card`, `data-strip-session`, `.strip-quiet`
- `test/dom/session-messages.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/session-page.test.ts`: `#dashFocus`, `data-session-card`, `#agents`, `data-tab="agents"`, `.sp-back`, `.sp-facts`, `data-strip-session`, `showAgents(`
- `test/dom/session-presence.test.ts`: `.sc-doing`, `data-session-card`, `.strip-quiet`
- `test/dom/setup-install.test.ts`: `.agents-result`
- `test/dom/stranded-answers.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/timeline.test.ts`: `.tl-pill`, `.tl-rail`, `.tl-mark`, `.sp-lane`
- `test/dom/toggle-row.test.ts`: `#dashFocus`
- `test/dom/undo-held-elsewhere.test.ts`: `data-session-card`, `#agents`, `data-tab="agents"`
- `test/dom/ux-home-panel-keys.test.ts`: `#dashFocus`, `data-session-card`, `.sp-back`
- `test/dom/ux-home.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`
- `test/dom/working-quiet-lanes.test.ts`: `.sc-doing`, `#dashFocus`, `data-session-card`, `.lanes-slot`

Other tests:

- `test/dashboard-hours-tokens-style.test.ts`: `.dash-ribbon-bar`
- `test/dashboard-tokens.test.ts`: `.dash-ribbon`
- `test/editorial-shell.test.ts`: `.sc-doing`, `.dashboard-outcome-list`
- `test/keys.test.ts`: `data-tab="agents"`, `.sp-back`
- `test/look-controls.test.ts`: `.dash-focus-close`
- `test/look-corners.test.ts`: `.agents-result`, `.tl-pill`, `.tl-rail`, `.sp-lane`
- `test/look-green.test.ts`: `.agents-result`, `.tl-rail`, `.tl-mark`
- `test/look-ink.test.ts`: `.dash-ribbon-bar`
- `test/look-marks.test.ts`: `.dash-ribbon-bar`
- `test/look-timeline.test.ts`: `.tl-pill`, `.tl-rail`, `.tl-mark`, `.sp-lane`
- `test/look-type.test.ts`: `.dashboard-outcome-list`
- `test/motion-css.test.ts`: `.dash-ribbon-bar`
- `test/shell.test.ts`: `data-tab="agents"`

## Agent cards

Releases: 8

Selectors: `#cards`, `data-tab="cards"`, `.ma-card`, `#agentPage`, `#agentSetup`

DOM tests (`test/dom`):

- `test/dom/agent-cards-focus-fallback.test.ts`: `#cards`, `data-tab="cards"`, `.ma-card`, `#agentPage`
- `test/dom/agent-cards-go-to-list.test.ts`: `data-tab="cards"`
- `test/dom/agent-cards-keys.test.ts`: `#cards`, `data-tab="cards"`, `.ma-card`
- `test/dom/agent-cards-link-chosen-tab.test.ts`: `#cards`
- `test/dom/agent-cards-link-failed-read.test.ts`: `#cards`
- `test/dom/agent-cards-links.test.ts`: `#cards`, `data-tab="cards"`
- `test/dom/agent-cards-page.test.ts`: `#cards`, `data-tab="cards"`, `.ma-card`
- `test/dom/agent-setup-busy.test.ts`: `data-tab="cards"`
- `test/dom/agent-setup-keys.test.ts`: `data-tab="cards"`
- `test/dom/agent-setup-screens.test.ts`: `#cards`, `data-tab="cards"`, `.ma-card`
- `test/dom/guide-entry.test.ts`: `#cards`, `data-tab="cards"`, `.ma-card`, `#agentPage`
- `test/dom/launcher-actions.test.ts`: `#cards`, `data-tab="cards"`, `.ma-card`
- `test/dom/launcher.test.ts`: `data-tab="cards"`
- `test/dom/mesh-agents.test.ts`: `#cards`, `data-tab="cards"`, `.ma-card`
- `test/dom/rail-open.test.ts`: `data-tab="cards"`

Other tests:

- `test/agent-cards-narrow-tab.test.ts`: `data-tab="cards"`
- `test/look-corners.test.ts`: `.ma-card`
- `test/look-depth.test.ts`: `.ma-card`
- `test/look-forced.test.ts`: `.ma-card`
- `test/shell.test.ts`: `data-tab="cards"`

## Settings and the guide sheet

Releases: 3

Selectors: `#gear`, `#setup`, `settings-group-`, `.settings-nav`, `.settings-row`, `theme-preference`, `#guideSheet`, `.guide-close`, `data-guide`, `.settings-tab`, `.settings-list`, `.settings-fold`, `settings-section-`, `settings-heading-`

DOM tests (`test/dom`):

- `test/dom/activity-keeps-home.test.ts`: `theme-preference`
- `test/dom/agent-setup-screens.test.ts`: `data-guide`
- `test/dom/agents-setup.test.ts`: `#setup`, `data-guide`
- `test/dom/ask-sort.test.ts`: `#setup`
- `test/dom/build-stamp.test.ts`: `#setup`
- `test/dom/chats-usage.test.ts`: `#setup`
- `test/dom/copy-on-select.test.ts`: `#setup`
- `test/dom/css-cascade.test.ts`: `#gear`
- `test/dom/dashboard-hours-tokens.test.ts`: `#setup`, `.settings-row`, `settings-section-`
- `test/dom/guide-entry.test.ts`: `#setup`, `settings-group-`, `.settings-nav`, `.guide-close`, `data-guide`, `.settings-tab`
- `test/dom/guide-sheet-escape.test.ts`: `settings-section-`, `settings-heading-`
- `test/dom/guide-sheet.test.ts`: `#setup`, `.settings-nav`, `#guideSheet`, `.guide-close`, `data-guide`, `.settings-tab`
- `test/dom/hub-mode.test.ts`: `#setup`, `settings-group-`, `.settings-tab`
- `test/dom/idle-frame.test.ts`: `theme-preference`
- `test/dom/later-section.test.ts`: `#setup`, `settings-group-`
- `test/dom/launcher-actions.test.ts`: `#setup`, `.settings-row`
- `test/dom/launcher-panel.test.ts`: `#gear`
- `test/dom/launcher-settings.test.ts`: `#setup`, `settings-group-`, `.settings-row`, `.settings-tab`, `.settings-fold`, `settings-section-`, `settings-heading-`
- `test/dom/launcher.test.ts`: `#guideSheet`, `.guide-close`
- `test/dom/motion.test.ts`: `#setup`
- `test/dom/plan-grouping.test.ts`: `#setup`
- `test/dom/project-pictures.test.ts`: `settings-group-`, `settings-section-`
- `test/dom/rail-open.test.ts`: `#setup`, `settings-group-`
- `test/dom/runtimes-setup.test.ts`: `data-guide`
- `test/dom/settings-connect.test.ts`: `#setup`
- `test/dom/settings-fold.test.ts`: `settings-group-`
- `test/dom/settings-group-words.test.ts`: `#setup`, `settings-group-`, `.settings-row`
- `test/dom/settings-groups.test.ts`: `#setup`, `settings-group-`, `.settings-nav`, `.settings-row`, `.settings-tab`, `.settings-list`, `.settings-fold`, `settings-section-`, `settings-heading-`
- `test/dom/settings-one-place-drive.test.ts`: `settings-group-`
- `test/dom/settings-one-place.test.ts`: `#setup`, `theme-preference`
- `test/dom/settings-relay.test.ts`: `settings-group-`
- `test/dom/settings-views.test.ts`: `#setup`, `settings-group-`, `.settings-nav`, `.settings-tab`, `.settings-fold`, `settings-section-`, `settings-heading-`
- `test/dom/setup-install.test.ts`: `#setup`, `settings-group-`
- `test/dom/theme.test.ts`: `theme-preference`
- `test/dom/updates.test.ts`: `settings-group-`

Other tests:

- `test/chat-resume.test.ts`: `theme-preference`
- `test/electron-links.test.ts`: `theme-preference`
- `test/electron-theme.test.ts`: `theme-preference`
- `test/guide-render.test.ts`: `data-guide`
- `test/guide-sheet-css.test.ts`: `#setup`, `#guideSheet`
- `test/look-controls.test.ts`: `.settings-row`, `.guide-close`
- `test/look-corners.test.ts`: `.settings-list`
- `test/look-depth.test.ts`: `.settings-list`
- `test/look-forced.test.ts`: `.settings-list`
- `test/look-ink.test.ts`: `.settings-tab`
- `test/look-shell.test.ts`: `#gear`
- `test/main-ipc.test.ts`: `theme-preference`
- `test/palette.test.ts`: `settings-group-`
- `test/settings-index.test.ts`: `settings-group-`
- `test/setup-runner.test.ts`: `theme-preference`

## Search and Find

Releases: 4, 8

Selectors: `#search`, `#searchResults`, `#launcher`, `.launcher-tile`, `.search-result`, `.launcher-leave`, `#find`, `#findQuery`, `data-tab="find"`, `.find-row`, `data-find-chip`

Helpers: `searchFor`, `findFor`, `findRowFor`, `openOnFind`, `openFindChats`

DOM tests (`test/dom`):

- `test/dom/action-lifecycle-view.test.ts`: `openOnFind(`
- `test/dom/agent-cards-link-chosen-tab.test.ts`: `data-tab="find"`
- `test/dom/agent-strip.test.ts`: `#launcher`
- `test/dom/all-chats.test.ts`: `#find`, `.find-row`, `data-find-chip`, `findFor(`, `openFindChats(`
- `test/dom/all-chips.test.ts`: `#find`, `data-tab="find"`, `.find-row`
- `test/dom/all-counts.test.ts`: `#launcher`, `#find`, `data-tab="find"`, `.find-row`
- `test/dom/all-hub-only.test.ts`: `#find`, `data-find-chip`
- `test/dom/all-offline.test.ts`: `#launcher`, `data-tab="find"`
- `test/dom/all-usage.test.ts`: `openFindChats(`
- `test/dom/archived-plans-deeplink.test.ts`: `data-tab="find"`
- `test/dom/archived-plans.test.ts`: `searchFor(`
- `test/dom/card-links.test.ts`: `#find`, `openOnFind(`
- `test/dom/chats-continue.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `openFindChats(`
- `test/dom/chats-deeplink.test.ts`: `#find`, `.find-row`, `data-find-chip`
- `test/dom/chats-jump.test.ts`: `#find`, `.find-row`, `data-find-chip`, `openFindChats(`
- `test/dom/chats-resume.test.ts`: `findFor(`, `openFindChats(`
- `test/dom/chats-tab.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `findFor(`, `openFindChats(`
- `test/dom/chats-usage.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `openFindChats(`
- `test/dom/closed-history-deeplink.test.ts`: `#find`, `.find-row`
- `test/dom/closed-history.test.ts`: `#searchResults`, `.find-row`, `searchFor(`, `findFor(`, `findRowFor(`
- `test/dom/closed-project-peek-escape.test.ts`: `#launcher`
- `test/dom/closed-projects.test.ts`: `#launcher`
- `test/dom/conditional-poll.test.ts`: `#find`, `data-tab="find"`, `data-find-chip`
- `test/dom/dashboard-focus.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/dashboard.test.ts`: `#launcher`, `#find`
- `test/dom/deeplink-all-pages.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`
- `test/dom/durable-drafts.test.ts`: `data-tab="find"`, `findRowFor(`, `openOnFind(`
- `test/dom/focus-item.test.ts`: `#find`
- `test/dom/guest-hub.test.ts`: `#find`, `data-tab="find"`, `data-find-chip`
- `test/dom/guide-sheet.test.ts`: `data-tab="find"`
- `test/dom/harness-strict.test.ts`: `data-tab="find"`, `searchFor(`, `findFor(`
- `test/dom/history-ledger.test.ts`: `data-tab="find"`, `.find-row`, `findFor(`, `findRowFor(`
- `test/dom/home-landing.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/home-launcher-dismiss.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/home-launcher-queue.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/home-launcher-row.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/hub-mode.test.ts`: `#find`, `data-tab="find"`, `data-find-chip`
- `test/dom/idle-frame.test.ts`: `data-tab="find"`
- `test/dom/idle-panes.test.ts`: `#find`, `searchFor(`
- `test/dom/issue-31.test.ts`: `#searchResults`, `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `searchFor(`
- `test/dom/issue-34.test.ts`: `openOnFind(`
- `test/dom/issue-relations.test.ts`: `openOnFind(`
- `test/dom/item-annotation-feedback.test.ts`: `openOnFind(`
- `test/dom/keyboard-first.test.ts`: `data-find-chip`
- `test/dom/later-section.test.ts`: `#searchResults`, `.search-result`, `searchFor(`
- `test/dom/launcher-actions.test.ts`: `#searchResults`, `#launcher`, `.launcher-leave`, `searchFor(`, `openFindChats(`
- `test/dom/launcher-panel.test.ts`: `#search`, `#launcher`, `.launcher-tile`, `.launcher-leave`
- `test/dom/launcher-settings.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/launcher.test.ts`: `#searchResults`, `#launcher`, `.launcher-tile`, `.search-result`, `.launcher-leave`, `#find`, `.find-row`, `data-find-chip`
- `test/dom/opencode-subagents.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/pr-preview.test.ts`: `#launcher`
- `test/dom/project-discs.test.ts`: `#launcher`, `findFor(`, `findRowFor(`, `openFindChats(`
- `test/dom/queue-roving.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/relay-project-label.test.ts`: `data-tab="find"`, `findFor(`, `findRowFor(`
- `test/dom/render-agreement.test.ts`: `#searchResults`, `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `searchFor(`
- `test/dom/search-index.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/search-shortcut.test.ts`: `data-tab="find"`
- `test/dom/silent-send.test.ts`: `searchFor(`
- `test/dom/tablet-projects.test.ts`: `#search`, `#searchResults`, `#launcher`, `data-tab="find"`, `searchFor(`
- `test/dom/undo-held-elsewhere.test.ts`: `#launcher`, `data-tab="find"`, `searchFor(`
- `test/dom/undo-keys.test.ts`: `data-tab="find"`
- `test/dom/undo-ways.test.ts`: `#launcher`
- `test/dom/ux-find-chats-followups.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `findFor(`, `openFindChats(`
- `test/dom/ux-find-chats.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `findFor(`, `openFindChats(`
- `test/dom/ux-find-followups-list.test.ts`: `#launcher`, `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `findFor(`
- `test/dom/ux-find-followups-save.test.ts`: `data-tab="find"`, `.find-row`, `findFor(`
- `test/dom/ux-find-followups-waiting-1.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `findFor(`
- `test/dom/ux-find-followups-waiting-2.test.ts`: `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `findFor(`
- `test/dom/ux-find-followups-waiting-3.test.ts`: `data-tab="find"`, `.find-row`
- `test/dom/ux-find-keys.test.ts`: `data-tab="find"`, `.find-row`
- `test/dom/ux-find.test.ts`: `#launcher`, `#find`, `data-tab="find"`, `.find-row`, `data-find-chip`, `findFor(`
- `test/dom/ux-home-2.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/ux-home.test.ts`: `openOnFind(`
- `test/dom/ux-plans.test.ts`: `#searchResults`, `searchFor(`
- `test/dom/viewer-restart.test.ts`: `data-tab="find"`

Other tests:

- `test/chats-style.test.ts`: `.find-row`
- `test/look-controls.test.ts`: `.find-row`
- `test/look-corners.test.ts`: `.find-row`
- `test/look-depth.test.ts`: `.find-row`
- `test/look-forced.test.ts`: `.launcher-tile`, `.launcher-leave`
- `test/look-shell.test.ts`: `#search`, `#searchResults`, `.launcher-tile`, `.search-result`, `.launcher-leave`
- `test/shell.test.ts`: `data-tab="find"`

## Dialogs

Releases: 4, 6b

Selectors: `.launch-dialog`, `#closedProjectsTrigger`

DOM tests (`test/dom`):

- `test/dom/driven-sessions.test.ts`: `.launch-dialog`
- `test/dom/launcher-actions.test.ts`: `.launch-dialog`
- `test/dom/launcher.test.ts`: `.launch-dialog`
- `test/dom/search-shortcut.test.ts`: `.launch-dialog`

Other tests:

- `test/look-controls.test.ts`: `.launch-dialog`
- `test/look-corners.test.ts`: `.launch-dialog`
- `test/look-depth.test.ts`: `.launch-dialog`
- `test/look-forced.test.ts`: `.launch-dialog`
- `test/look-shell.test.ts`: `#closedProjectsTrigger`

## Views

Releases: 1, 2, 6

Selectors: `#hubStrip`, `.hub-strip`, `#hubReconnecting`, `data-guest`, `.mac-chip`, `.hub-strip-all`

DOM tests (`test/dom`):

- `test/dom/all-chats.test.ts`: `.mac-chip`
- `test/dom/all-chips.test.ts`: `.mac-chip`
- `test/dom/all-strip.test.ts`: `.hub-strip`
- `test/dom/dashboard-hours-tokens.test.ts`: `data-guest`
- `test/dom/guest-controls.test.ts`: `data-guest`
- `test/dom/guest-hub.test.ts`: `data-guest`
- `test/dom/guide-sheet.test.ts`: `data-guest`
- `test/dom/hub-strip.test.ts`: `#hubStrip`, `.hub-strip`, `.hub-strip-all`
- `test/dom/launcher-actions.test.ts`: `#hubStrip`, `.hub-strip-all`
- `test/dom/launcher-settings.test.ts`: `data-guest`
- `test/dom/project-pictures.test.ts`: `data-guest`
- `test/dom/relay-project-label.test.ts`: `.mac-chip`
- `test/dom/settings-views.test.ts`: `data-guest`

Other tests:

- `test/find-style.test.ts`: `.mac-chip`
- `test/guide-sheet-css.test.ts`: `.hub-strip`
- `test/look-depth.test.ts`: `.mac-chip`
- `test/look-shell.test.ts`: `#hubReconnecting`
- `test/look-type.test.ts`: `.mac-chip`

## Keys

Releases: 2, 9

Selectors: `#keyboardbox`, `data-go-prefix`, `keys-shown`, `.key-hints-layer`, `#keyboardHelp`

DOM tests (`test/dom`):

- `test/dom/dashboard-focus.test.ts`: `#keyboardbox`
- `test/dom/keyboard-first.test.ts`: `keys-shown`, `.key-hints-layer`
- `test/dom/launcher-actions.test.ts`: `keys-shown`
- `test/dom/rail-open.test.ts`: `#keyboardbox`, `keys-shown`
- `test/dom/search-shortcut.test.ts`: `data-go-prefix`, `keys-shown`
- `test/dom/ux-ask-keys.test.ts`: `keys-shown`
- `test/dom/ux-ask.test.ts`: `keys-shown`
- `test/dom/ux-find.test.ts`: `keys-shown`

Other tests:

- `test/key-hints.test.ts`: `keys-shown`, `.key-hints-layer`
- `test/look-controls.test.ts`: `keys-shown`
- `test/look-corners.test.ts`: `#keyboardHelp`
- `test/look-depth.test.ts`: `#keyboardHelp`
- `test/look-shell.test.ts`: `#keyboardHelp`
- `test/shell.test.ts`: `#keyboardHelp`
