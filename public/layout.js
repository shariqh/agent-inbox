// Pure responsive decisions (spec §14).

export const NARROW_MAX = 1279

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
