// The one ETag rule the viewer's routes share: src/viewer.ts's snapshots and the All view's merged
// lists (src/all-routes.ts).

// GET/HEAD use weak comparison, as in Hono's ETag middleware. Generated opaque
// tags contain no commas; trim list OWS before comparing members.
export function etagMatches(requested: string | undefined, etag: string): boolean {
  return requested?.trim() === '*'
    || requested?.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag) === true
}
