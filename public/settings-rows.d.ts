// Types for public/settings-rows.js: the switch row and the segmented row Settings' groups share.
import type { SettingEntry } from './settings-index.js'

/** A label, an optional hint under it, and `input` (made a checkbox) on the right; the whole row is the label. */
export function switchRow(documentRef: Document, opts: { label: string; hint?: string; input: HTMLInputElement }): HTMLLabelElement

export interface SegmentedRow {
  row: HTMLElement
  /** Shows `value` as the chosen one, as after a refused save. */
  set(value: string): void
  radios: HTMLInputElement[]
}

/** A label and its choices (`[value, words]`) as one segmented radio group; `onChoose` runs for the one chosen. */
export function segmentedRow(
  documentRef: Document,
  opts: { label: string; name: string; choices: Array<[string, string]>; value: string; onChoose(value: string): void; hint?: string },
): SegmentedRow

/**
 * A group's fold: hidden with no entries; otherwise a summary counting them and one text row per
 * entry, rebuilt only when the list of entry ids changes. It never sets `open`.
 */
export function paintFold(fold: HTMLDetailsElement, entries: readonly SettingEntry[], documentRef: Document): void
