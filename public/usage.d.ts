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
export const COUNTING_TEXT: string
export const UNCOUNTED_TEXT: string
export const PENDING_TEXT: string
export const PLAN_LIMITS_TEXT: string
export const OFF_TEXT: string
export const OFF_LINK: string
export function countTokensOn(storage: Pick<Storage, 'getItem'> | null | undefined): boolean
export function formatTokens(n: number): string
export function inOutText(span: UsageSpan): string
export function readAgoText(iso: string | null | undefined, nowMs: number): string
export function readChatUsage(value: unknown): ChatUsage | null
export function chatTokensView(usage: ChatUsage | null | undefined, nowMs: number, tool?: string): { text: string; details: Array<[string, string]> } | null
export function readUsageBody(body: unknown): UsageBody | null
export function panelView(usage: UsageBody | null, nowMs: number): { readAgo: string; claude: string[]; copilot?: string[]; opencode?: string[]; models: string[] | null } | null
