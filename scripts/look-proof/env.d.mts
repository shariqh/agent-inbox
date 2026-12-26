export type Mac = 'laptop' | 'studio'

export const PORT_RANGE: Readonly<{ from: 4400; to: 4499 }>
export const FORBIDDEN_PORTS: readonly [4319, 4392]
export const TSX: string

export class UnsafeRunError extends Error {
  name: 'UnsafeRunError'
}

export type MacPaths = { home: string; db: string; mesh: string; runtime: string; work: string; tmp: string }
/**
 * One Mac's paths inside its combination's own folder: `<runRoot>/<combo>/<mac>/home`, `.../db/inbox.db`, `.../mesh`,
 * `.../runtime`, `.../work`, and `<runRoot>/tmp`, which the run shares. So no combination starts on files another
 * left: only `tmp/`, `chrome/`, `chrome-home/` and `pids.json` are shared. A combo that is not one folder name of
 * a-z, 0-9 and -, or that names a shared folder, throws UnsafeRunError.
 */
export function macPaths(runRoot: string, combo: string, mac: Mac): MacPaths

/** LOGNAME, SHELL, TERM and USER: the values childEnv gives the variables the MCP SDK would copy from the parent. */
export const FIXED_ENV: Readonly<{ LOGNAME: 'owner'; SHELL: '/usr/bin/false'; TERM: 'dumb'; USER: 'owner' }>

/** A child's whole environment, its paths from macPaths(runRoot, combo, mac); checkRun verifies each of them. */
export function childEnv(o: {
  runRoot: string
  combo: string
  mac: Mac
  port: number
  ownerToken: string
  path?: string
  db?: string
}): Record<string, string>
export function chromeEnv(runRoot: string, path?: string): Record<string, string>

export function resolvedPath(p: string): string
export function forbiddenRoots(homes?: ReadonlyArray<string | undefined>): string[]

export function checkPort(port: unknown, taken?: ReadonlySet<number>): string | null
/**
 * A path must lie inside the run folder (and the attach database inside the temporary folder) exactly, case
 * included; against a forbidden root the case is folded on macOS, so `.Agent-Inbox` is still refused there.
 */
export function checkRun(env: Record<string, string>, o: { runRoot: string; forbidden: string[] }): string[]
export function checkAttach(o: { db: string; viewerPort: number; devtoolsPort: number; forbidden: string[]; tmp?: string }): string[]
export function assertSafe(problems: string[]): void
export function checkOutside(path: string, forbidden: string[], what: string): string[]

/** With `used`, a port the run has not used yet comes first, then one it freed; the port goes into `taken` and `used`. */
export function pickPort(isFree: (port: number) => Promise<boolean>, taken: Set<number>, used?: Set<number>): Promise<number>
/** Takes each port that `isFree` shows closed off `taken`; returns those still open, which stay taken. */
export function releasePorts(ports: readonly number[], taken: Set<number>, isFree: (port: number) => Promise<boolean>): Promise<number[]>
export function portIsFree(port: number): Promise<boolean>

/** The executable and its arguments joined by single spaces, as `ps -o command=` shows a child spawned without a shell. */
export function commandOf(executable: string, args: readonly string[]): string
/** True only when the `ps -o pid=,command=` line shows `pid` running exactly `command`. */
export function isOurProcess(psLine: string, pid: number, command: string): boolean
export function recordPid(runRoot: string, entry: { pid: number; command: string; what: string }): void
/** What `ps -ww -o pid=,command= -p <pid>` shows for `pid` (its first line, whole however wide the terminal); null when there is no such process. */
export function psLine(pid: number): string | null
/** The sentence for a recorded pid that is alive with another command: the pid, what ps shows, and what was recorded. */
export function leftAlone(pid: number, line: string, command: string): string
/** One line on stderr; a closed stderr is not an error. */
export function reportToStderr(text: string): void
/**
 * Calls `signal` only when `ps` shows `pid` still running exactly `command`; false when it is gone or someone else's.
 * A pid that is alive with another command is reported through `report` (stderr by default).
 */
export function stopRecorded(pid: number, command: string, signal: () => void, report?: (text: string) => void): boolean

export function makeRun(forbidden?: string[]): string

export type Started = { pid: number; command: string; tail(): string; stop(): Promise<void> }
export function startViewer(o: { repo: string; runRoot: string; env: Record<string, string>; forbidden: string[]; report?: (text: string) => void }): Promise<Started>
export function CHROME_ARGS(port: number, runRoot: string): string[]
export function startChrome(o: { chrome: string; port: number; runRoot: string; forbidden?: string[]; report?: (text: string) => void }): Promise<Started>
