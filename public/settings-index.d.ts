// Types for public/settings-index.js: every setting on the Settings page, named by where it is drawn.

export type SettingsGroupId = 'general' | 'inbox' | 'projects' | 'drive' | 'files' | 'macs' | 'agents' | 'updates'

export interface SettingEntry {
  /** `<group>.<slug>` */
  id: string
  group: SettingsGroupId
  /** The words the control draws, or the decisions' name for it. */
  label: string
  /** The words after "Shows when: ", or null for a setting that never folds. */
  when: string | null
  selector: string
  /** Where `selector` is looked for, from the root `resolve` and `folded` are given. */
  within: string
  /** A state in which this block's controls are not "another state" but unavailable. */
  off?: string
  /** The trimmed text the match must have, where one selector serves two controls. */
  text?: string
  /** Words besides the label a person may type to find it. */
  keywords: readonly string[]
  /** Shows only in some state, so it ranks below a setting always drawn. */
  weak: boolean
}

export const SETTINGS_INDEX: readonly SettingEntry[]

/** The first element matching `selector` inside `within`, not inside a `[hidden]` element, with `text` when given. */
export function resolve(root: ParentNode, entry: SettingEntry): Element | null

/** F6: the entries of `groupId` to name in its fold now, in `SETTINGS_INDEX` order. */
export function folded(root: ParentNode, groupId: string): SettingEntry[]
