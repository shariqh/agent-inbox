// Types for public/mac.js (#787): which Mac holds a record on the page.

/** A hub's prefixed id: the hub's 8-hex connection id, `_`, and the id as the hub stores it. */
export const HUB_PREFIX: RegExp
/** The Mac that holds `record`: its 8-hex `mac`, else the prefix of its `id`, `session` or `board_id`, else `'this'`. */
export function macOf(record: unknown): string
/** True only for This Mac's own record: a prefixed id fails it whatever `mac` says. */
export function isThis(record: unknown): boolean
export function unprefixed(id: string): string
/** The first six characters of the id as its own Mac stores it. */
export function shortId(id: string): string
/** `project` for This Mac, `<hub8>\u001f<project>` for a hub. */
export function closedKey(mac: string, project: string): string
export function isClosedFor(closed: Set<string>, entity: { project: string; mac?: string }): boolean
