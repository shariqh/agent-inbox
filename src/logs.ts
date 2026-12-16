// Help → Logs: the tail of this Mac's own log files, for GET /api/logs. A file is read only when it is a
// regular file and not a link, and only its last 64 KiB, so a huge or hostile log cannot freeze the page
// or hand out another file.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface LogEntry {
  id: string
  title: string
  text: string
  cut: boolean
}

const TAIL_BYTES = 65536
const MAX_AGENT_LOGS = 64
const SESSIONS_SHOWN = 3
const AGENT_LOG = /^([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)-agent\.log$/
const LAUNCH_ID = /^[A-Za-z0-9_-]{1,64}$/
// everything but tab and newline: C0 controls, delete and C1 controls
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

function isRealFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

function isRealFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

function readTail(path: string): { text: string; cut: boolean } | null {
  if (!isRealFile(path)) return null
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return null
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return null
    const start = Math.max(0, stat.size - TAIL_BYTES)
    const buffer = Buffer.alloc(stat.size - start)
    const read = buffer.length > 0 ? readSync(fd, buffer, 0, buffer.length, start) : 0
    let text = buffer.subarray(0, read).toString('utf8')
    const cut = start > 0
    // the tail starts mid-line: keep whole lines only
    if (cut) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : ''
    return { text: text.replace(CONTROL, ''), cut }
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

function entry(id: string, title: string, path: string): LogEntry | null {
  const tail = readTail(path)
  return tail ? { id, title, ...tail } : null
}

function names(dir: string): string[] {
  if (!isRealFolder(dir)) return []
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

function sessionTitle(at: Date): string {
  return `Started session, ${at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
}

/** The wake-hook log, each local agent's log, then the three newest started sessions' logs, oldest of those first. */
export function readLogs(o: { dbPath: string; meshDirs: string[] }): LogEntry[] {
  const logs: LogEntry[] = []
  const add = (found: LogEntry | null) => { if (found) logs.push(found) }
  const hubDir = o.dbPath && o.dbPath !== ':memory:' ? dirname(o.dbPath) : null

  if (hubDir) add(entry('hook', 'Wake hooks', join(hubDir, 'hook.log')))

  const agents = new Set<string>()
  for (const meshDir of o.meshDirs) {
    const dir = join(meshDir, 'mesh', 'logs')
    if (!isRealFolder(join(meshDir, 'mesh'))) continue
    for (const file of names(dir)) {
      const agent = AGENT_LOG.exec(file)?.[1]
      if (!agent || agents.has(agent) || agents.size >= MAX_AGENT_LOGS) continue
      const found = entry(`agent-${agent}`, agent, join(dir, file))
      if (!found) continue
      agents.add(agent)
      logs.push(found)
    }
  }

  if (hubDir) {
    const launches = join(hubDir, 'launches')
    const sessions: Array<{ id: string; at: Date; file: string }> = []
    for (const id of names(launches)) {
      const file = join(launches, id, 'driver.log')
      if (!LAUNCH_ID.test(id) || !isRealFolder(join(launches, id))) continue
      try {
        const stat = lstatSync(file)
        if (stat.isFile()) sessions.push({ id, at: stat.mtime, file })
      } catch { /* no driver log: no entry */ }
    }
    sessions.sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1))
    for (const session of sessions.slice(0, SESSIONS_SHOWN).reverse()) {
      add(entry(`session-${session.id}`, sessionTitle(session.at), session.file))
    }
  }
  return logs
}
