export type Mac = 'laptop' | 'studio'

export const PORT_RANGE: Readonly<{ from: 4400; to: 4499 }>
export const FORBIDDEN_PORTS: readonly [4319, 4392, 4420, 4421]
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
/**
 * What a recorded process is: its whole command and the start time `ps -o lstart=` showed for it (in the C locale
 * and UTC, to the second). The command alone is the same for every run from one checkout; the start time tells two
 * runs' children apart. An identity without `started` matches nothing.
 */
export type Identity = { command: string; started?: string | null }
/** True only when the `ps -ww -o pid=,lstart=,command=` line shows `pid` running exactly `identity.command`, started at exactly `identity.started`. */
export function isOurProcess(psLine: string, pid: number, identity: Identity): boolean
/** One `ps -ww -o pid=,lstart=,command=` line as { pid, started, command }; null when it is not one. */
export function parsePsLine(line: string): { pid: number; started: string; command: string } | null
/** The start time ps shows for `pid`, only while it shows exactly `command` there; null when the process is gone or runs something else. */
export function startedOf(pid: number, command: string): string | null
/** `started` is kept in pids.json when it is a string; the other three keys are as they always were. */
export function recordPid(runRoot: string, entry: { pid: number; command: string; started?: string | null; what: string }): void
/** What `ps -ww -o pid=,lstart=,command= -p <pid>` shows for `pid` (its first line, whole however wide the terminal); null when there is no such process. */
export function psLine(pid: number): string | null
/** The sentence for a recorded pid that is alive but is not the recorded process: the pid, what was recorded, and the executable and start time ps shows (never its arguments). */
export function leftAlone(pid: number, line: string, identity: Identity): string
/** One line on stderr; a closed stderr is not an error. */
export function reportToStderr(text: string): void
/**
 * Calls `signal` only when `ps` shows `pid` still running exactly `identity.command`, started at exactly `identity.started`;
 * false when it is gone or someone else's. A pid that is alive but not that process is reported through `report`
 * (stderr by default).
 */
export function stopRecorded(pid: number, identity: Identity, signal: () => void, report?: (text: string) => void): boolean

export function makeRun(forbidden?: string[]): string

export type Started = { pid: number; command: string; started: string | null; tail(): string; stop(): Promise<void> }
export function startChild(o: {
  executable: string; args: string[]; options: Record<string, unknown>; runRoot: string; what: string; printed: RegExp
  ready: (match: RegExpExecArray) => Promise<boolean>; report?: (text: string) => void; track?: (child: Started) => void
}): Promise<Started>
export function startViewer(o: { repo: string; runRoot: string; env: Record<string, string>; forbidden: string[]; report?: (text: string) => void; track?: (child: Started) => void }): Promise<Started>
export function CHROME_ARGS(port: number, runRoot: string): string[]
export function startChrome(o: { chrome: string; port: number; runRoot: string; forbidden?: string[]; report?: (text: string) => void; track?: (child: Started) => void }): Promise<Started>
/** The idle part (0 to 1) of the time every core spent between two `os.cpus()` samples; 1 when no time passed. */
export function idleShare(before: Array<{ times: Record<string, number> }>, after: Array<{ times: Record<string, number> }>): number
/** The idle share of the machine over the next `ms` milliseconds (default 2000). */
export function sampleIdle(ms?: number): Promise<number>
/** The sentence that refuses a run when the machine was idle less than `min` over `ms`; null at or above it. */
export function busyRefusal(idle: number, min: number, ms: number): string | null
/** What a refusal does: `stop` is the refusal, unless env.LOOK_PROOF_BUSY is exactly "run", when `warn` is it and a note that the run goes on. */
export function busyStart(refusal: string | null, env: Record<string, string | undefined>): { stop: string | null; warn: string | null }
