export type Mac = 'laptop' | 'studio'

export const PORT_RANGE: Readonly<{ from: 4400; to: 4499 }>
export const FORBIDDEN_PORTS: readonly [4319, 4392]
export const TSX: string

export class UnsafeRunError extends Error {
  name: 'UnsafeRunError'
}

export type MacPaths = { home: string; db: string; mesh: string; runtime: string; work: string; tmp: string }
export function macPaths(runRoot: string, mac: Mac): MacPaths

export function childEnv(o: { runRoot: string; mac: Mac; port: number; ownerToken: string; path?: string; db?: string }): Record<string, string>
export function chromeEnv(runRoot: string, path?: string): Record<string, string>

export function resolvedPath(p: string): string
export function forbiddenRoots(homes?: ReadonlyArray<string | undefined>): string[]

export function checkPort(port: unknown, taken?: ReadonlySet<number>): string | null
export function checkRun(env: Record<string, string>, o: { runRoot: string; forbidden: string[] }): string[]
export function checkAttach(o: { db: string; viewerPort: number; devtoolsPort: number; forbidden: string[]; tmp?: string }): string[]
export function assertSafe(problems: string[]): void
export function checkOutside(path: string, forbidden: string[], what: string): string[]

export function pickPort(isFree: (port: number) => Promise<boolean>, taken: Set<number>): Promise<number>
export function portIsFree(port: number): Promise<boolean>

export function isOurProcess(psLine: string, pid: number, executable: string): boolean
export function recordPid(runRoot: string, entry: { pid: number; executable: string; what: string }): void
export function stopRecorded(pid: number, executable: string, signal: () => void): boolean

export function makeRun(forbidden?: string[]): string

export type Started = { pid: number; executable: string; tail(): string; stop(): Promise<void> }
export function startViewer(o: { repo: string; runRoot: string; env: Record<string, string>; forbidden: string[] }): Promise<Started>
export function CHROME_ARGS(port: number, runRoot: string): string[]
export function startChrome(o: { chrome: string; port: number; runRoot: string; forbidden?: string[] }): Promise<Started>
