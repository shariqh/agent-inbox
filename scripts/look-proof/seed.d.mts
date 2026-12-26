import type { SeedOp } from './cases.mjs'

export type Seeder = {
  apply(op: SeedOp): Promise<void>
  /** Each seeded ask's id, by the ref its flag step named. */
  refs: Record<string, string>
  /** The pid of every MCP server this seeder started, also recorded in the run's pids.json. */
  pids: number[]
  close(): Promise<void>
}

export function createSeeder(o: {
  repo: string
  runRoot: string
  env: Record<string, string>
  guard: () => string[]
  viewerPort?: number
  /** Told when a recorded server's pid is alive with another command, which is left alone. */
  report?: (text: string) => void
}): Seeder
