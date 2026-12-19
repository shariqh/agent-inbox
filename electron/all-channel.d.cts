// Type declarations for electron/all-channel.cjs (#787 All view): main's channel to the hub for the
// in-process viewer. Runtime lives in the .cjs.

export type AllQueryName = 'ids' | 'since_ms' | 'project'

export interface AllRoute {
  /** `${method} ${path}`, with `:param` segments, e.g. `'POST /api/boards/:id/rows/:rowId/handled'`. */
  key: string
  method: 'GET' | 'POST'
  path: string
  /** The first hub release that serves the route as the viewer needs it. */
  floor: string
  query: ReadonlyArray<AllQueryName>
}

/** Release 1's 14 reads and 19 writes, every one on the hub's REMOTE_ROUTES. */
export const ALL_ROUTES: ReadonlyArray<AllRoute>
/** The highest floor in the table. */
export const RELEASE_FLOOR: string

/** The hub-relative path with params filled and the query appended, or null for anything not in the table or not valid. */
export function routeFor(key: string, params: Record<string, string>, query: Record<string, string>): { path: string } | null
