// #787 All view: the version rule the viewer applies before it asks a hub. It mirrors main's (electron/all-channel.cjs
// `meetsFloor`), which stays the gate: the viewer only leaves out what main would refuse, so a hub older than a floor
// still lists its chats. A test pins each constant to main's.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (Version floor).

/** The first hub release that counts a chat's tokens (`usage=1`) and serves `/api/usage`. */
export const USAGE_FLOOR = '3.9.0'

/** The first hub release whose `/api/usage` takes `end_ms` (release 2's own version). */
export const USAGE_END_FLOOR = '3.15.0'

/** How far from the answering Mac's clock a hub accepts `end_ms`: its own limit (src/viewer.ts `USAGE_END_SKEW_MS`). */
export const END_SKEW_MS = 300_000

/**
 * What the viewer keeps back from that limit. The clock offset is read from a Date header to the second, the viewer's end is
 * its clock rounded up by as much as 999 ms, and the request takes time, so a clock 299 999 ms apart could have the hub answer 400.
 */
export const END_MARGIN_MS = 10_000

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/** Whether `version` may be asked for what `floor` brings: a version not known yet passes, a string that is not plain x.y.z does not. */
export function meetsVersion(version: string | null | undefined, floor: string): boolean {
  if (version === null || version === undefined) return true
  const left = VERSION.exec(version)
  const right = VERSION.exec(floor)
  if (!left || !right) return false
  for (let index = 1; index <= 3; index += 1) {
    const a = Number(left[index])
    const b = Number(right[index])
    if (a !== b) return a > b
  }
  return true
}
