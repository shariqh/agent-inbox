// The settings index: every setting on the Settings page, named once as `<group>.<slug>` (F3), with
// the words a person reads for it and where it is drawn (F1). A setting is found by a selector
// looked for at use inside its block (`within`), not by an attribute in the module that draws it
// (F2), so no module changes and a block that rebuilds its nodes on each paint is still found.
// The index lists settings and the buttons that start a flow, never a flow's own steps (F4).
//
// `when` is the end of "Shows when: <words>" for a setting that shows only in some states, and null
// for one that is always drawn (F9). `off` names a state in which a block's controls are not in
// another state but unavailable, so its fold says nothing of them (F6). `text` tells two controls
// apart where one selector serves both. Nothing here touches the page at import.

// K1, C12: words besides the label a person may type to find a setting, by entry id. Only words the label
// lacks: the group's name already rides in the launcher's sub-line.
const KEYWORDS = Object.freeze({
  'general.appearance': ['theme', 'dark', 'light', 'system'],
  'general.motion': ['calm', 'animation'],
  'general.rail-open': ['sidebar', 'project names'],
  'general.copy': ['clipboard'],
  'general.count-tokens': ['tokens', 'usage'],
  'inbox.order': ['sort', 'priority', 'newest', 'oldest'],
  'inbox.later': ['pin', 'snooze'],
  'inbox.group-plans': ['parent issue', 'github'],
  'projects.choose': ['icon', 'picture', 'logo'],
  'drive.connect': ['sign in', 'google'],
  'drive.connect-again': ['sign in', 'google'],
  'drive.disconnect': ['sign out'],
  'files.web': ['links', 'browser'],
  'files.markdown': ['md'],
  'files.add-type': ['file type', 'extension'],
  'files.terminal': ['shell'],
  'macs.share': ['sharing', 'remote'],
  'macs.login': ['startup'],
  'macs.add-mac': ['pair'],
  'macs.add-guest': ['share', 'guest'],
  'macs.connect': ['remote'],
  'macs.update': ['update'],
  'macs.relay-key': ['connector'],
  'agents.setup': ['install', 'claude code', 'copilot', 'opencode'],
  'agents.start-sessions': ['launch', 'new session'],
  'agents.worktree': ['folder'],
  'updates.check': ['update', 'version'],
  'updates.automatic': ['update'],
  'updates.download': ['update'],
  'updates.install': ['update', 'restart'],
})

// `keywords` and `weak` ride on every entry: an entry that shows only in some state ranks below a setting
// always drawn (K1's -30), so `weak` reads only `when`.
const block = (group, within, off, rows) =>
  rows.map(([slug, label, selector, when, extra = {}]) => {
    const id = `${group}.${slug}`
    const entry = { id, group, label, when, selector, within, keywords: Object.freeze([...(KEYWORDS[id] ?? [])]), weak: when !== null }
    if (off !== undefined) entry.off = off
    return Object.assign(entry, extra)
  })

const DRIVE_OFF = '[data-state="unavailable"]'
// B-4: an entry is not "in another state" while its own state is drawn without it. While Disconnect waits for its
// confirm, Open the folder and Disconnect are not drawn; while Google asks to sign in again, Connect again is drawn
// unless this build cannot sign in (a line takes its place) or Disconnect waits for its confirm
const DRIVE_CONFIRMING = `${DRIVE_OFF}, [data-shared-focus="disconnect-confirm"]`
const DRIVE_SIGN_IN_AGAIN = `${DRIVE_OFF}, [data-state="needs_reconnect"]`

/** @type {readonly import('./settings-index.js').SettingEntry[]} */
export const SETTINGS_INDEX = Object.freeze([
  ...block('general', '#settings-group-general', undefined, [
    ['appearance', 'Appearance', '.theme-picker', null],
    ['motion', 'Motion', '.motion-settings', null],
    ['rail-open', 'Show names in the rail', '.rail-open-settings', null],
    ['copy', 'Copy text when I select it', '.copy-settings', null],
    ['count-tokens', 'Count tokens in chats', '.count-tokens-settings', null],
  ]),
  ...block('inbox', '#settings-group-inbox', undefined, [
    ['order', 'Order', '.sort-settings', null],
    ['later', 'Later section for pinned and snoozed asks', '.later-settings', null],
    ['group-plans', 'Group plans by their GitHub parent issue', '.plan-settings', null],
  ]),
  // release 7: one row a project, each with its own buttons; the first row's stands for them
  ...block('projects', '#settings-group-projects', undefined, [
    ['choose', 'Choose picture…', '.project-choose', 'a project is open'],
    ['letters', 'Use letters', '.project-letters', 'a project shows a picture'],
    ['find-again', 'Find again', '.project-find', 'a project shows letters or a found picture'],
  ]),
  ...block('drive', '#shared-settings', DRIVE_OFF, [
    ['connect', 'Connect Google Drive', '[data-shared-focus="connect"]', 'Google Drive is not connected', { text: 'Connect Google Drive' }],
    ['what', 'What is copied', '.shared-what', 'Google Drive is not connected'],
    ['cancel', 'Cancel', '[data-shared-focus="cancel"]', 'a sign-in is waiting'],
  ]),
  ...block('drive', '#shared-settings', DRIVE_SIGN_IN_AGAIN, [
    ['connect-again', 'Connect again', '[data-shared-focus="connect"]', 'Google asks you to sign in again', { text: 'Connect again' }],
  ]),
  ...block('drive', '#shared-settings', DRIVE_CONFIRMING, [
    ['open-folder', 'Open the folder', '.shared-account-row .shared-link', 'Google Drive is connected'],
    ['disconnect', 'Disconnect', '[data-shared-focus="disconnect"]', 'Google Drive is connected'],
  ]),
  ...block('drive', '#shared-settings', DRIVE_OFF, [
    ['projects', 'Projects', '.shared-projects', 'Google Drive is connected'],
  ]),
  ...block('drive', '#settings-group-drive', '#shared-settings[data-state="unavailable"]', [
    ['mine', 'This Mac’s Inbox', '#shared-settings-mine', 'another Mac’s Inbox is in use'],
  ]),
  ...block('files', '#link-settings', '#link-settings-hint:not([hidden])', [
    ['web', 'Web links', '[data-rule="web"]', null],
    ['markdown', 'Markdown', '[data-rule="markdown"]', null],
    ['add-type', 'Add a type', '#link-add-open', null],
  ]),
  ...block('files', '#settings-group-files', undefined, [
    ['terminal', 'Terminal for sessions', '#terminal-settings', null],
  ]),
  ...block('macs', '#remote-settings', '.remote-unavailable', [
    ['share', 'Let my other Macs use this Inbox', '#remote-switch', null],
    ['login', 'Open at login', '#remote-login', null],
    ['add-mac', 'Add a Mac', '#remote-add', 'sharing is on'],
    ['test', 'Test', '#remote-test', 'sharing is on'],
    ['add-guest', 'Add someone else’s Mac', '[data-remote-focus="add-guest"]', 'sharing is on'],
    ['your-name', 'Your name', '#remote-owner-name', 'someone else’s Mac is paired'],
    ['paired', 'Paired Macs', '.remote-device-list', 'a Mac is paired'],
    ['make-private', 'Make it private', '[data-remote-focus="repair"]', 'the sharing settings file can be read by others'],
    ['looks-right', 'Looks right', '[data-remote-focus="flag-ok"]', 'the sharing settings were changed outside Agent Inbox'],
    ['switch-on-remove', 'Switch on and remove them', '[data-remote-focus="remove-all"]', 'this Mac’s Tailscale name changed'],
  ]),
  ...block('macs', '#connect-settings', '#connect-hint:not([hidden])', [
    ['connect', 'Connect to another Mac', '#connect-open', 'no other Mac is set up'],
    ['show-inbox', 'Show its Inbox', '#connect-show', 'another Mac is set up'],
    ['show-all', 'Show all Inboxes', '#connect-all', 'another Mac is set up'],
    ['disconnect', 'Disconnect', '#connect-disconnect', 'another Mac is set up'],
    ['desk', 'Open desk command', '#connect-desk', 'your own other Mac is set up'],
    ['update', 'Update', '#connect-update', 'the other Mac has a newer release'],
    ['join', 'Your project that joins it', '#connect-join', 'the other Mac shares projects with you'],
  ]),
  ...block('macs', '#relay-settings', '#relay-unavailable:not([hidden])', [
    ['relay-address', 'Relay address', '#relay-address', 'the relay is off'],
    ['relay-turn-on', 'Turn on', '#relay-turn-on', 'the relay is off'],
    ['relay-turn-off', 'Turn off', '#relay-turn-off', 'the relay is on'],
    ['relay-key', 'Create connector key', '#relay-create', 'the relay is connected'],
    ['relay-connections', 'Connections', '#relay-connections', 'a connector key exists'],
  ]),
  ...block('agents', '#settings-group-agents', undefined, [
    ['status', 'Agents', '.agents-status', null],
    ['setup', 'Set up agents', '.agents-setup-btn, .agents-update-btn', null],
    ['runtimes', 'Old runtimes', '.runtimes-status', 'old runtimes are kept'],
  ]),
  ...block('agents', '#launch-settings', undefined, [
    ['start-sessions', 'Start sessions from Agent Inbox', '#launch-switch', null],
    ['max-sessions', 'At most', '#launch-max-sessions', 'Start sessions is on'],
    ['worktree', 'Worktree folder', '#launch-worktree-root', 'Start sessions is on'],
  ]),
  ...block('updates', '#updates-settings', undefined, [
    ['check', 'Check now', '.updates-check', null],
    ['automatic', 'Check for updates automatically', '.updates-automatic', null],
    ['download', 'Download update', '.updates-download', 'an update is available'],
    ['review', 'Review release', '.updates-review', 'an update is available'],
    ['install', 'Install and restart', '.updates-install', 'an update is downloaded'],
    ['restart', 'Restart Agent Inbox', '.updates-restart', 'an update waits for a restart'],
    ['cancel-download', 'Cancel download', '.updates-cancel', 'an update is downloading'],
    ['releases', 'Open Releases', '.updates-releases', 'updates can’t be checked'],
  ]),
].map((entry) => Object.freeze(entry)))

/** The first element matching `selector` inside `within`, not inside a `[hidden]` element, with `text` when given. */
export function resolve(root, entry) {
  const within = root.querySelector(entry.within)
  if (!within) return null
  for (const el of within.querySelectorAll(entry.selector)) {
    if (el.closest('[hidden]')) continue
    if (entry.text !== undefined && (el.textContent ?? '').trim() !== entry.text) continue
    return el
  }
  return null
}

/** F6: the entries of `groupId` to name in its fold now, in `SETTINGS_INDEX` order. */
export function folded(root, groupId) {
  return SETTINGS_INDEX.filter((entry) => {
    if (entry.group !== groupId || entry.when === null) return false
    const within = root.querySelector(entry.within)
    if (!within || within.closest('[hidden]')) return false
    if (entry.off !== undefined && (within.matches(entry.off) || within.querySelector(entry.off))) return false
    return resolve(root, entry) === null
  })
}
