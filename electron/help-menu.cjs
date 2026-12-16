// The Help menu and the View menu, built apart from Electron so tests can read them.

// what the page is told to open: Help items first, in menu order
const HELP_ITEMS = [
  ['guide', 'Agent Inbox Guide'],
  ['keyboard', 'Keyboard shortcuts'],
  ['told', 'What agents are told'],
  ['logs', 'Logs'],
]

/** The Help menu. `open` hears each item's target; main brings This Mac's page forward and tells it. */
function helpMenuTemplate(open) {
  return {
    role: 'help',
    label: 'Help',
    submenu: HELP_ITEMS.map(([what, label]) => ({ id: `help-${what}`, label, click: () => open(what) })),
  }
}

/** The View menu: the Mac items when another Mac's Inbox exists, reload, developer tools in a developer build only, zoom, full screen. */
function viewMenuTemplate({ developer, hubItems, zoomItems }) {
  return {
    label: 'View',
    submenu: [
      ...(hubItems.length > 0 ? [...hubItems, { type: 'separator' }] : []),
      { role: 'reload' },
      { role: 'forceReload' },
      ...(developer ? [{ role: 'toggleDevTools' }] : []),
      { type: 'separator' },
      ...(zoomItems ?? [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }]),
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  }
}

module.exports = { HELP_ITEMS, helpMenuTemplate, viewMenuTemplate }
