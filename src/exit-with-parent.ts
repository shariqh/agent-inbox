// A viewer the desktop app spawned must end with the app. When the app is killed or crashes, its child is
// handed to launchd and, with nothing on its stdin to close, runs on for days (#786). The parent's id is
// read when the viewer starts; once the viewer's own parent is a different process, it exits. Polling the
// id needs no change in the app and no signal the dead parent could not send.
// macOS and Linux only: Windows does not give an orphan a new parent, so there the id never changes.
// A parent killed before this module runs is missed: the viewer then records launchd as its parent.

export type ParentWatch = {
  /** the parent's id when the viewer started */
  parent?: number
  /** the parent's id now */
  current?: () => number
  intervalMs?: number
  exit?: () => void
}

/** The timer is unref'd: it never keeps the process alive. */
export function exitWithParent({ parent = process.ppid, current = () => process.ppid, intervalMs = 1000, exit = () => process.exit(0) }: ParentWatch = {}): NodeJS.Timeout {
  const timer = setInterval(() => { if (current() !== parent) exit() }, intervalMs)
  timer.unref()
  return timer
}
