(() => {
  const key = 'agent-inbox-theme'
  const valid = new Set(['light', 'dark', 'system'])
  let preference = 'system'
  try {
    const saved = localStorage.getItem(key)
    if (valid.has(saved)) preference = saved
  } catch {
    // Storage-disabled contexts follow the system appearance by default.
  }
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches === true
  document.documentElement.dataset.theme =
    preference === 'dark' || (preference === 'system' && systemDark) ? 'dark' : 'light'
  document.documentElement.dataset.themePreference = preference
  // Release 7: the rail draws open before first paint when names are chosen and the window leaves the page its
  // narrowest width beside it; the same numbers as layout.js's railDrawnOpen, which app.js applies from here on
  const RAIL_OPEN_W = 220
  const RAIL_MIN_PAGE = 320
  let railOpen = false
  try {
    railOpen = localStorage.getItem('agent-inbox-rail-open') === 'true'
  } catch {
    // storage-disabled contexts draw the rail closed
  }
  document.documentElement.dataset.rail = railOpen && window.innerWidth - RAIL_OPEN_W >= RAIL_MIN_PAGE ? 'open' : 'closed'
})()
