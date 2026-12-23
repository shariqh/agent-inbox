export type ChatUsage =
  | { state: 'counted'; in: number; out: number; input: number; cacheWrite: number; cacheRead: number; subagentsIn: number; subagentsOut: number; readAt: string }
  | { state: 'counting' }
  | { state: 'uncounted' }
  | { state: 'pending' }

export interface UsageSpan { in: number; out: number }

export interface UsageWindows { today: UsageSpan; week: UsageSpan; chats: number; counting: boolean; uncounted: number; readAt: string | null }

export interface UsageBody {
  claude: UsageWindows
  copilot: UsageWindows | null
  opencode: UsageWindows | null
  models: Array<{ name: string; runs: number; tokens: number }>
}

export const COUNT_TOKENS_KEY: string
export const COUNT_TOKENS_LABEL: string
export const PANEL_TITLE: string
/** #787 All: a block's title, `Usage on this Mac` for null, else `Usage on <label>`. */
export function panelTitle(label: string | null): string
export const COUNTING_TEXT: string
export const UNCOUNTED_TEXT: string
export const PENDING_TEXT: string
export const PLAN_LIMITS_TEXT: string
export const OFF_TEXT: string
export const OFF_LINK: string
export function countTokensOn(storage: Pick<Storage, 'getItem'> | null | undefined): boolean
export function formatTokens(n: number): string
/** `formatTokens` with two decimals, rounded down, under ten of a unit: the sum's hover text in All. */
export function formatTokensSplit(n: number): string
export function inOutText(span: UsageSpan): string
export function readAgoText(iso: string | null | undefined, nowMs: number): string
export function readChatUsage(value: unknown): ChatUsage | null
export function chatTokensView(usage: ChatUsage | null | undefined, nowMs: number, tool?: string): { text: string; details: Array<[string, string]> } | null
export function readUsageBody(body: unknown): UsageBody | null
export function panelView(usage: UsageBody | null, nowMs: number): { readAgo: string; claude: string[]; copilot?: string[]; opencode?: string[]; models: string[] | null } | null
/** #787 All: one hub's part of the panel's answer: its figures `live` or `stale` (greyed), why it has none, and its body as the panel reads one. */
export interface UsageHub { mac: string; state: 'live' | 'stale'; why: null | 'update' | 'not_counted'; usage: UsageBody | null }
/** The hubs of GET /api/all/usage's panel answer; [] outside All. */
export function readUsageHubs(body: unknown): UsageHub[]
