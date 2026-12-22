// #787 All view: the version rule the viewer applies before it asks a hub. It mirrors main's (electron/all-channel.cjs
// `meetsFloor`), which stays the gate: the viewer only leaves out what main would refuse, so a hub older than a floor
// still lists its chats. A test pins each constant to main's.
// Docs: docs/superpowers/specs/2026-12-17-both-macs-design.md (Version floor).

/** The first hub release that counts a chat's tokens (`usage=1`) and serves `/api/usage`. */
export const USAGE_FLOOR = '3.9.0'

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
