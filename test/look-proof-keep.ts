// test/look-proof-keep.ts: what a failed or timed-out live test of the proof tool does before any clean-up
// (test/look-proof-live.test.ts). It stops every process recorded in a pids.json of the test's folders, through
// the tool's own stopRecorded (which checks `ps -o pid=,command= -p <pid>` first), then keeps each folder out of
// the scratch clean-up's reach by renaming it to <folder>-kept, and returns where.
//
// Deliberately NOT named *.test.ts: it is imported, never collected.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { stopRecorded } from '../scripts/look-proof/env.mjs'

const STOP_WAIT_MS = 15_000
const STEP_MS = 100

type Recorded = { pid: number; executable: string; what: string }

// ps exits 1 when no process has the id
const gone = (pid: number) => spawnSync('/bin/ps', ['-p', String(pid)], { stdio: 'ignore' }).status === 1

/** The records of a folder: its own pids.json first, then those of the look-proof-* run folders inside it. */
function recordsIn(folder: string): Recorded[] {
  const files = [join(folder, 'pids.json')]
  for (const name of readdirSync(folder).sort()) if (name.startsWith('look-proof-')) files.push(join(folder, name, 'pids.json'))
  return files.filter((file) => existsSync(file)).flatMap((file) => JSON.parse(readFileSync(file, 'utf8')) as Recorded[])
}

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!gone(pid)) {
    if (Date.now() > deadline) return false
    await delay(STEP_MS)
  }
  return true
}

/** Stops each recorded process that `ps` still shows running its executable (SIGTERM, then SIGKILL), then keeps each folder. */
export async function stopAndKeep(folders: readonly string[]): Promise<{ stopped: number[]; kept: string[] }> {
  const present = folders.filter((folder) => existsSync(folder))
  const stopped: number[] = []
  for (const { pid, executable } of present.flatMap(recordsIn)) {
    if (!stopRecorded(pid, executable, () => process.kill(pid, 'SIGTERM'))) continue
    stopped.push(pid)
    if (await goneWithin(pid, STOP_WAIT_MS)) continue
    if (stopRecorded(pid, executable, () => process.kill(pid, 'SIGKILL'))) await goneWithin(pid, STOP_WAIT_MS)
  }
  const kept = present.map((folder) => {
    renameSync(folder, `${folder}-kept`)
    return `${folder}-kept`
  })
  return { stopped, kept }
}
