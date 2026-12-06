export const OPENCODE_CONFIG_NAMES: readonly ['opencode.json', 'opencode.jsonc']
export const NOT_VALID_JSON: 'is not valid JSON'
type Env = Record<string, string | undefined>
export function opencodeSystemDirectory(platform?: NodeJS.Platform, env?: Env): string
export function opencodeEnvProblems(env?: Env): Array<{ file: string; reason: string }>
export function opencodeGlobalDirectories(home: string, env?: Env): string[]
export function opencodeConfigSources(home: string, env?: Env, platform?: NodeJS.Platform): { files: string[]; problems: Array<{ file: string; reason: string }> }
export function opencodeConfigFiles(home: string, env?: Env, platform?: NodeJS.Platform): string[]
export function isOpencodeConfigFile(path: string): boolean
export function opencodeLauncherPaths(launcher: Record<string, unknown>): { paths: string[] } | { problem: string }
export type JsoncResult = { ok: true; value: unknown } | { ok: false; reason: string }
export function parseJsonc(raw: string): JsoncResult
export const OPENCODE_SERVER: 'agent-inbox'
export function opencodeEntry(node: string, entry: string): { type: 'local'; command: [string, string]; codemode: false; protocol: 'legacy' }
export function opencodeWriteTarget(home: string, env?: Env): { file: string; directory: string }
export function opencodeLauncherVariable(launcher: Record<string, unknown>): boolean
export function opencodeServerState(file: string, forRemoval?: boolean): 'absent' | 'present'
export function setOpencodeServer(file: string, value: unknown, expected?: { absent: true } | { snapshot: string }): boolean
export function removeOpencodeServer(file: string, expected?: { absent: true } | { snapshot: string }): boolean
