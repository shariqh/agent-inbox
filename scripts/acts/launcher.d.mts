import type { Timing } from './test-agent.mjs'

export const TOKEN: string
export type Harness = { suts: Partial<Record<'a' | 'b', { server: string; proxy: string }>>; close(): Promise<void> }
export function startHarness(o?: { paths?: Array<'a' | 'b'>; token?: string; timing?: Timing }): Promise<Harness>
