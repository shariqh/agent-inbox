// Pure responsive decisions (spec §14).

export const NARROW_MAX = 1279

// Release 6 (L4): Home folds its queue to one line above the ask at 1180 px or narrower. Home reads this,
// never `layoutMode` or NARROW_MAX, which go on deciding the rest of the page at 1279.
export const HOME_ONE_LINE_MAX = 1180
export function homeNarrow(width) { return Number(width) <= HOME_ONE_LINE_MAX }

// Release 6 (L3): the height the ask in front may take: the window less what sits above the list
// (`listTop`) and below the card (the strip, the Undo line's room, the narrow compact line and footer row,
// Home's bottom padding). Every part is in CSS pixels.
export function homeAskRoom(viewportHeight, { listTop, slot, undo, compact, foot, endPad }) {
  return Math.max(0, viewportHeight - listTop - slot - undo - compact - foot - endPad)
}

// Release 7: the rail shows names while the person keeps it open, 220 px wide, pushing the page. It draws open only
// where the page beside it keeps the narrowest width Home is checked at (DESIGN.md's Responsive Contract), 320 px, so
// a window under 540 px draws it closed and the choice is kept. theme-bootstrap.js holds the same two numbers for the
// first paint (test/layout.test.ts pins them equal).
export const RAIL_OPEN_W = 220
export const RAIL_MIN_PAGE = 320
export function railDrawnOpen(open, width) { return open === true && Number(width) - RAIL_OPEN_W >= RAIL_MIN_PAGE }

export function layoutMode(width) {
  return Number(width) <= NARROW_MAX ? 'narrow' : 'wide'
}

// A readable label for a project name in a narrow list (the launcher's
// Archived rows): slug separators become spaces; the untouched name stays on the
// accessible name and the title.
export function railLabel(name, mode) {
  const label = String(name)
  if (mode !== 'narrow') return label
  return label.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim() || '?'
}
