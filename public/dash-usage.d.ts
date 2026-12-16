import type { Timeline } from './dash-tokens.js'

export type UsageRange = '24h' | '7d' | '30d'

export const COUNTING_EVERY_MS: number
export const COUNTING_FOR_MS: number
export const REFRESH_EVERY_MS: number

export interface DashUsageDeps {
  fetch: (url: string, init: { cache: 'no-store' }) => unknown
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (id: unknown) => void
  wanted: () => UsageRange | null
  changed: () => void
}

export interface DashUsage {
  poke(): void
  view(key: string): { timeline: Timeline | null; failed: boolean }
  state(): number
  reset(): void
}

export function createDashUsage(deps: DashUsageDeps): DashUsage
