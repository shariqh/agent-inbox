// scripts/look-proof/seed.mjs: fills a run's store through the same doors an agent and the owner use.
// Claims, asks and blocked rows go through real MCP servers (src/mcp-server.ts over stdio), one per
// seeded session, each fixed to its project by --project and started in a plain folder that is not a
// git checkout. A reply goes through the viewer's own route. The one direct SQL write is `age`,
// because the server clock cannot be set: it moves a claim's start back so the page shows it as
// running for a while.
//
// The caller's guard runs before each server starts and before `age` opens the database, so nothing
// starts or writes where the guard refuses. Every server's pid is recorded in the run folder, and
// close() ends a server only after `ps` shows the pid is still the server this run started.
// Nothing here imports from src/.
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { TSX, UnsafeRunError, assertSafe, checkPort, commandOf, recordPid, startedOf, stopRecorded } from './env.mjs'

const TAIL_BYTES = 8 * 1024
// the most `age` may move a claim back: CLAIM_COLD_MS (src/store.ts) is 30 minutes, past which the claim reads as idle
const MAX_AGE_MINUTES = 29
const CLOSE_GRACE_MS = 1_000
const REPLY_TIMEOUT_MS = 10_000

// the client names src/infer.ts reads as each agent
const CLIENT_NAMES = Object.freeze({ 'claude-code': 'claude-code', copilot: 'github/cli' })

const SEEDED = Object.freeze({
  detail: 'Seeded for a proof.',
  next_step: 'Choose one option.',
  action_owner: 'decision',
})

/** The tool's options: the first is the recommended one. */
const choices = (labels) => labels.map((label, i) => (i === 0 ? { label, recommended: true } : { label }))

export function createSeeder({ repo, runRoot, env, guard, viewerPort, report }) {
  /** @type {Map<string, { client: Client, transport: StdioClientTransport, pid: number, command: string, started: string | null, project: string, doing: string, tail: () => string }>} */
  const sessions = new Map()
  const refs = {}
  const pids = []
  // the board_version each board last answered with, by `<project>\u0000<board>`: a board this seeder wrote needs it on its next write
  const versions = new Map()

  async function open(name, project, agent) {
    assertSafe(guard())
    const cwd = join(dirname(env.HOME), 'work', project)
    mkdirSync(cwd, { recursive: true })
    // the SDK spawns it without a shell (cross-spawn, shell: false), so ps shows exactly this command
    const args = ['--import', TSX, join(repo, 'src', 'mcp-server.ts'), '--project', project]
    const command = commandOf(process.execPath, args)
    const transport = new StdioClientTransport({
      command: process.execPath,
      args,
      cwd,
      env,
      stderr: 'pipe',
    })
    let output = Buffer.alloc(0)
    // read as it comes, so a chatty server never blocks on a full pipe
    transport.stderr?.on('data', (chunk) => {
      output = Buffer.concat([output, chunk])
      if (output.length > TAIL_BYTES) output = output.subarray(output.length - TAIL_BYTES)
    })
    const tail = () => output.toString('utf8')
    const client = new Client({ name: CLIENT_NAMES[agent], version: '1.0.0' })
    try {
      await client.connect(transport)
    } catch (error) {
      throw new Error(`the MCP server for session ${name} did not start: ${message(error)}\n${tail()}`)
    }
    const pid = transport.pid
    if (typeof pid !== 'number') {
      await client.close()
      throw new Error(`the MCP server for session ${name} has no pid\n${tail()}`)
    }
    // read now, while the server is surely the one just started: ps must show exactly its command
    const started = startedOf(pid, command)
    recordPid(runRoot, { pid, command, started, what: `MCP server for session ${name} (${project})` })
    pids.push(pid)
    const session = { client, transport, pid, command, started, project, doing: '', tail }
    sessions.set(name, session)
    return session
  }

  function known(name) {
    const session = sessions.get(name)
    if (!session) throw new Error(`session ${name} has no status yet: a session starts with a status step`)
    return session
  }

  async function call(name, session, tool, args) {
    let result
    try {
      result = await session.client.callTool({ name: tool, arguments: args })
    } catch (error) {
      throw new Error(`${tool} for session ${name} failed: ${message(error)}\n${session.tail()}`)
    }
    const text = (result.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')
    if (result.isError) throw new Error(`${tool} for session ${name} was refused: ${text}`)
    return text
  }

  async function reply(ref, text) {
    const id = refs[ref]
    if (id === undefined) throw new Error(`no ask was seeded as ${ref}`)
    const problem = checkPort(viewerPort)
    if (problem) throw new UnsafeRunError(`reply needs the viewer: ${problem}`)
    const origin = `http://127.0.0.1:${viewerPort}`
    const response = await fetch(`${origin}/api/items/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`reply to ${ref} answered ${response.status}: ${await response.text()}`)
  }

  /** Keeps the board_version in a board_row answer, for the next write to that board. */
  function keep(key, text) {
    const version = JSON.parse(text).board_version
    if (Number.isInteger(version)) versions.set(key, version)
  }

  function age(name, minutes) {
    assertSafe(guard())
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_AGE_MINUTES) {
      throw new Error(`age minutes must be 1 to ${MAX_AGE_MINUTES}, not ${String(minutes)}`)
    }
    const session = known(name)
    const db = new Database(env.AGENT_INBOX_DB, { fileMustExist: true, timeout: 5_000 })
    try {
      const open = db.prepare(`SELECT session FROM activity WHERE ended_at IS NULL AND project = ? AND doing = ?`)
        .pluck().all(session.project, session.doing)
      if (open.length !== 1) {
        throw new Error(`age ${name}: expected one open claim "${session.doing}" in ${session.project}, found ${open.length}`)
      }
      const then = new Date(Date.now() - minutes * 60_000).toISOString()
      db.transaction(() => {
        db.prepare(`UPDATE activity SET started_at = ?, last_call_at = ? WHERE session = ? AND ended_at IS NULL`).run(then, then, open[0])
        db.prepare(`UPDATE activity_spans SET started_at = ? WHERE session = ? AND ended_at IS NULL`).run(then, open[0])
      }).immediate()
    } finally {
      db.close()
    }
  }

  return {
    refs,
    pids,
    async apply(op) {
      switch (op.op) {
        case 'status': {
          const session = sessions.get(op.session) ?? (await open(op.session, op.project, op.agent ?? 'claude-code'))
          if (session.project !== op.project) throw new Error(`session ${op.session} belongs to ${session.project}, not ${op.project}`)
          await call(op.session, session, 'status', { doing: op.doing })
          session.doing = op.doing
          return
        }
        case 'flag': {
          const session = known(op.session)
          const text = await call(op.session, session, 'flag', {
            kind: 'question',
            title: op.title,
            ...SEEDED,
            // the page shows an ask's next step as its row's headline, so a case tells its asks apart by it
            next_step: op.next_step ?? SEEDED.next_step,
            impact: 'The agent waits for this answer.',
            options: choices(op.options),
          })
          refs[op.ref] = JSON.parse(text).id
          return
        }
        case 'row': {
          const session = known(op.session)
          const status = op.status ?? 'blocked'
          const key = `${session.project}\u0000${op.board}`
          const args = {
            title: op.board,
            label: op.label,
            status,
            note: SEEDED.detail,
            ...(versions.has(key) ? { board_version: versions.get(key) } : {}),
            ...(op.waits_on !== undefined ? { waits_on: op.waits_on } : {}),
            ...(status === 'blocked'
              ? {
                  next_step: SEEDED.next_step,
                  action_owner: op.action_owner ?? SEEDED.action_owner,
                  impact: 'The plan waits for this answer.',
                  options: choices(op.options),
                }
              : {}),
          }
          const text = await call(op.session, session, 'board_row', args)
          keep(key, text)
          return
        }
        case 'archive': {
          const session = known(op.session)
          const key = `${session.project}\u0000${op.board}`
          const text = await call(op.session, session, 'board_archive', { title: op.board, board_version: versions.get(key) })
          if (JSON.parse(text).ok !== true) throw new Error(`archive of ${op.board} was refused`)
          return
        }
        case 'reply':
          return reply(op.ref, op.text)
        case 'age':
          return age(op.session, op.minutes)
        default:
          throw new Error(`unknown seed op ${String(op?.op)}`)
      }
    },
    async close() {
      const problems = []
      for (const [name, session] of sessions) {
        sessions.delete(name)
        try {
          let other = null
          const ours = session.transport.pid === null || stopRecorded(session.pid, { command: session.command, started: session.started }, () => {}, (text) => {
            other = text
            report?.(text)
          })
          // ps no longer shows our server: give an exit that is still being reported a moment to land
          if (!ours) await delay(CLOSE_GRACE_MS)
          if (ours || session.transport.pid === null) {
            await session.client.close()
          } else {
            problems.push(other ?? `pid ${session.pid} (session ${name}) is no longer the MCP server this run started, so it was left alone`)
          }
        } catch (error) {
          problems.push(`session ${name} (pid ${session.pid}) did not close: ${message(error)}`)
        }
      }
      if (problems.length > 0) throw new Error(problems.join('; '))
    },
  }
}

function message(error) {
  return error instanceof Error ? error.message : String(error)
}
