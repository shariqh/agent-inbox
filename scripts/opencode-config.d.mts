export const OPENCODE_CONFIG_NAMES: readonly ['opencode.json', 'opencode.jsonc']
export const NOT_VALID_JSON: 'is not valid JSON'
export function opencodeConfigFiles(home: string, env?: Record<string, string | undefined>): string[]
export function isOpencodeConfigFile(path: string): boolean
export type JsoncResult = { ok: true; value: unknown } | { ok: false; reason: string }
export function parseJsonc(raw: string): JsoncResult
