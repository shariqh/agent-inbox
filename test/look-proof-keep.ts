// test/look-proof-keep.ts: what a failed or timed-out live test of the proof tool does before any clean-up
// (test/look-proof-live.test.ts). It stops every process recorded in a pids.json of the test's folders, through
// the tool's own stopRecorded (which signals only when `ps -o pid=,lstart=,command= -p <pid>` shows the whole recorded
// command and its recorded start time), then keeps each folder out of the scratch clean-up's reach by renaming it to <folder>-kept, and
// returns where. The proof command, recorded in a folder's own pids.json, is stopped first and waited for; only
// then are the run folders' records read, so a child it started meanwhile is in them and is stopped too.
//
// Deliberately NOT named *.test.ts: it is imported, never collected.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { stopRecorded } from '../scripts/look-proof/env.mjs'

const STOP_WAIT_MS = 15_000
const STEP_MS = 100

// `started` is missing from a record made before start times were kept: such a process is never signalled
type Recorded = { pid: number; command: string; started?: string; what: string }

// ps exits 1 when no process has the id
const gone = (pid: number) => spawnSync('/bin/ps', ['-p', String(pid)], { stdio: 'ignore' }).status === 1

const recordsOf = (files: string[]): Recorded[] =>
  files.filter((file) => existsSync(file)).flatMap((file) => JSON.parse(readFileSync(file, 'utf8')) as Recorded[])

/** The records in a folder's own pids.json: the proof command a test started. */
const ownRecords = (folder: string): Recorded[] => recordsOf([join(folder, 'pids.json')])

/** The records of the look-proof-* run folders inside a folder: what the proof command or a test started. */
const runRecords = (folder: string): Recorded[] =>
  recordsOf(readdirSync(folder).sort().filter((name) => name.startsWith('look-proof-')).map((name) => join(folder, name, 'pids.json')))

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!gone(pid)) {
    if (Date.now() > deadline) return false
    await delay(STEP_MS)
  }
  return true
}

/** Stops each process that `ps` still shows running its whole recorded command (SIGTERM, then SIGKILL), and waits for it. */
async function stopEach(records: Recorded[], stopped: number[]): Promise<void> {
  for (const { pid, command, started } of records) {
    const identity = { command, started }
    if (!stopRecorded(pid, identity, () => process.kill(pid, 'SIGTERM'))) continue
    stopped.push(pid)
    if (await goneWithin(pid, STOP_WAIT_MS)) continue
    if (stopRecorded(pid, identity, () => process.kill(pid, 'SIGKILL'))) await goneWithin(pid, STOP_WAIT_MS)
  }
}

/** Stops the proof commands, then what the run folders recorded (read only once those have exited), then keeps each folder. */
export async function stopAndKeep(folders: readonly string[]): Promise<{ stopped: number[]; kept: string[] }> {
  const present = folders.filter((folder) => existsSync(folder))
  const stopped: number[] = []
  await stopEach(present.flatMap(ownRecords), stopped)
  await stopEach(present.flatMap(runRecords), stopped)
  const kept = present.map((folder) => {
    renameSync(folder, `${folder}-kept`)
    return `${folder}-kept`
  })
  return { stopped, kept }
}

/**
 * Runs each stage of a clean-up, each in its own try, in order, so one that throws never skips the rest (stopping
 * Chrome failing must not leave the scratch folders behind). When any failed, throws one error that lists them.
 */
export async function runEveryStage(stages: ReadonlyArray<readonly [string, () => unknown]>): Promise<void> {
  const failed: string[] = []
  for (const [name, stage] of stages) {
    try {
      await stage()
    } catch (error) {
      failed.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (failed.length > 0) throw new Error(`${failed.length} of ${stages.length} clean-up stages failed: ${failed.join('; ')}`)
}
