export interface RuntimesAction { ids: string[]; label: string }
/** issue #294 — a size as Settings says it: 171 MB, 850 KB. */
export function formatBytes(bytes: unknown): string
/** issue #294 — the ONE action that removes every unused runtime (`label`: "2 old runtimes, 310 MB"), or null; `ids` is what it names, never sent. */
export function runtimesAction(runtimes: unknown): RuntimesAction | null
/** issue #294 — what the Old runtimes row says when it offers no button for unused runtimes, or null. */
export const RELEASED_ONLY: string
export function runtimesNote(runtimes: unknown, canRun: boolean): string | null
