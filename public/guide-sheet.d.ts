// Types for public/guide-sheet.js: the guide's side sheet and the buttons that open it.
import type { GuidePage } from './guide-pages.js'

export interface GuideView {
  title: string
  lead: string
  body: Node
  /** Show the "All guides" button in the header. */
  all?: boolean
}

export interface GuideSheet {
  /** Shows a page; false for a page that does not exist. `from` is what gets the keyboard back on close. */
  open(id: string, from?: Element): boolean
  /** Shows the list of every page. */
  contents(from?: Element): void
  /** Shows any other view in the sheet, such as Logs. */
  showView(view: GuideView, from?: Element): void
  close(): void
  /** Settings has closed: a sheet opened from inside it closes too. */
  settingsClosed(): void
}

/** The ? beside a heading, labelled "Guide: <groupLabel>". */
export function guideButton(documentRef: Document, pageId: string, groupLabel: string): HTMLButtonElement
/** A link-style button that opens a page; its text is "Guide" unless given. */
export function guideLink(documentRef: Document, pageId: string, text?: string): HTMLButtonElement
/** Wires #guideSheet: its ×, Escape, and one click listener for every [data-guide] element. */
export function installGuideSheet(opts: { documentRef?: Document; pages: readonly GuidePage[] }): GuideSheet

/** The Logs view for what GET /api/logs returned, or null when it could not be read. */
export function logsView(documentRef: Document, logs: ReadonlyArray<{ title: string; text: string; cut: boolean }> | null): GuideView

export interface AgentsTold {
  block: string
  hosts: ReadonlyArray<{ host: string; text: string }>
  skills: ReadonlyArray<{ agent: string; linkedIn: readonly string[] }>
}
/** The "What agents are told" view for what GET /api/agents-told returned, or null when it could not be read. */
export function toldView(documentRef: Document, told: AgentsTold | null): GuideView
