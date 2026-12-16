// The in-app guide pages, read-only, for agents: the same text the app shows the person, so an agent can
// say which Settings path turns something on. The pages are the committed module public/guide-pages.js,
// generated from docs/guide. Lives in the stdio MCP graph: no network, no stdout.
import { z } from 'zod'
import { GUIDE_PAGES } from '../public/guide-pages.js'

export const GUIDE_INSTRUCTION =
  "To help the person turn something on, call guide, tell them the Settings path, and never change their settings or Agent Inbox's files yourself."

export const GUIDE_TOOL_DESCRIPTION =
  "Read Agent Inbox's own guide pages, the same ones the app shows the person. With no page: every page with one line each. With page: that page. " +
  "Use it to tell the person the Settings path that turns something on; never change their settings or Agent Inbox's files yourself."

const IDS = GUIDE_PAGES.map((page) => page.id) as [string, ...string[]]

export const GUIDE_INPUT = { page: z.enum(IDS).optional() }

export function guideList(): { page: string; title: string; summary: string }[] {
  return GUIDE_PAGES.map(({ id, title, summary }) => ({ page: id, title, summary }))
}

export function guideRead(page: string): { page: string; title: string; text: string } | null {
  const found = GUIDE_PAGES.find((entry) => entry.id === page)
  return found ? { page: found.id, title: found.title, text: found.markdown } : null
}
