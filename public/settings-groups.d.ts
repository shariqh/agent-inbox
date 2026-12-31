// Types for public/settings-groups.js: Settings as one page, every group drawn at once, with an index.
import type { SettingsGroupId } from './settings-index.js'

export interface SettingsGroup {
  id: SettingsGroupId
  label: string
  /** Its guide page. */
  guide: string
}

/** The eight groups, in order. */
export const SETTINGS_GROUPS: readonly SettingsGroup[]

/** Eight on this Mac, Projects among them; General, Inbox and Google Drive on another Mac's page; General and Inbox on a guest's. */
export function groupsForView(view: { local: boolean; guest: boolean }): SettingsGroup[]

export interface SettingsGroups {
  /** The rows card, `div.settings-list#settings-group-<id>`, or null for a group this view lacks. */
  pane(id: string): HTMLElement | null
  section(id: string): HTMLElement | null
  fold(id: string): HTMLDetailsElement | null
  /** Marks `id` current, scrolls its section to the top, and with `focus` focuses its heading; false for a group this view lacks. */
  select(id: string, opts?: { focus?: boolean }): boolean
  current(): string | null
  /** Settings has just opened at the top: the first group current, no choice kept, every fold closed. */
  reset(): void
  /** The column under the index, for a closing line. */
  side: HTMLElement
}

/**
 * Draws the index of `groups` (in order) and one section per group, the first group current and
 * nothing scrolled, and follows the window's scroll until its page leaves the document.
 */
export function renderSettingsGroups(host: Element, opts: { groups: readonly SettingsGroup[]; documentRef?: Document }): SettingsGroups
