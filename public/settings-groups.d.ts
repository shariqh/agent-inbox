// Types for public/settings-groups.js: Settings' list of groups, one group shown at a time.

export interface SettingsGroup {
  id: string
  label: string
  /** The guide page its ? opens. */
  guide: string
}

export interface SettingsGroups {
  /** The pane a group's rows go in, or null for a group this page does not have. */
  pane(id: string): HTMLElement | null
  /** Shows the group and, unless `keep` is false, keeps the choice; false for a group this page does not have. */
  select(id: string, opts?: { focus?: boolean; keep?: boolean }): boolean
  /** The group shown now. */
  current(): string | null
  /** The place under the list, for a closing line. */
  side: HTMLElement
}

/**
 * Draws the list of `groups` (in order) and one pane for each, and shows the group kept in
 * `storage` from last time, or the first.
 */
export function renderSettingsGroups(
  host: Element,
  opts: { groups: SettingsGroup[]; storage?: Storage | null; documentRef?: Document },
): SettingsGroups
