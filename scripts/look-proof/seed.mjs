// scripts/look-proof/seed.mjs: fills a run's store through the same doors an agent and the owner use.
// Claims, asks and blocked rows go through real MCP servers (src/mcp-server.ts over stdio), one per
// seeded session, each fixed to its project by --project and started in a plain folder that is not a
// git checkout. The ops: `status` (a claim), `flag` (an ask, a done note, one that landed with an
// outcome, a note or a handoff), `row` and `archive` (plan rows and an archived plan), `reply` and
// `close` (through the viewer's own routes, as the owner's page sends them), `mesh` (writes the Mac's
// mesh.json, the one file the mesh switch reads, and waits for the viewer to read it), `age`, `past`,
// `back` and `message`. The direct SQL writes are `age`, because the server clock cannot be set: it
// moves a claim's start back so the page shows it as running for a while; `past`, which writes a
// closed span up to 30 days old by SQL (release 5, P1), since real calls cannot make old history; and
// `back` (ruling C106), the second op that writes what no real call can: it moves a seeded ask, an
// answered ask and its answer, a done note, a message or a blocked plan row's ask back up to 29
// minutes, so the timeline draws a rail with length and marks off the now line. `message` sends a
// session message through the viewer, as the owner's page sends one. Release 7: `status` with `git` makes its work
// folder a git checkout first, `file` writes a picture into a session's work folder, `pick` picks a project's
// picture through the viewer's route, and `icons` reads the pictures list as the owner's page does.
// `status` takes a detail, helpers and done; `age` with `silent` also moves the span's last activity,
// so the claim reads as quiet since then.
//
// The caller's guard runs before each server starts, before `age`, `past` or `back` opens the database and before
// `mesh` makes its folder, so nothing starts or writes where the guard refuses; `mesh` also writes
// only inside the run folder, whatever the guard looks at. Every server's pid is recorded in the
// run folder, and close() ends a server only after `ps` shows the pid is still the server this run
// started.
// Nothing here imports from src/.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { crc32, deflateSync } from 'node:zlib'
import Database from 'better-sqlite3'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { TSX, UnsafeRunError, assertSafe, checkPort, commandOf, recordPid, resolvedPath, startedOf, stopRecorded } from './env.mjs'

const TAIL_BYTES = 8 * 1024
// the most `age` may move a claim back: CLAIM_COLD_MS (src/store.ts) is 30 minutes, past which the claim reads as idle
const MAX_AGE_MINUTES = 29
const CLOSE_GRACE_MS = 1_000
const REPLY_TIMEOUT_MS = 10_000
// `past` (release 5, P1): how long ago a closed span may end, 30 days, and how long it may run, in minutes
const MAX_PAST_AGO_MINUTES = 43_200
const MAX_PAST_MINUTES = 600
// `back` (ruling C106): how far back it moves a seeded ask, answer, done note, message or row ask, inside the
// timeline's 30 minutes, the one picture that reads these times
const MAX_BACK_MINUTES = 29
const CLOSE_TIMEOUT_MS = 10_000
// the viewer reads mesh.json through a short cache, so `mesh` waits for /api/version to count its agent
const MESH_READY_MS = 10_000
const MESH_POLL_MS = 200
// one agent with no endpoint: the viewer marks it invalid and contacts nothing (src/mesh-agents.ts)
const MESH_TEXT = '{"schema":1,"agents":{"unslop":{}}}\n'

// the client names src/infer.ts reads as each agent
const CLIENT_NAMES = Object.freeze({ 'claude-code': 'claude-code', copilot: 'github/cli', opencode: 'opencode' })
// a done or note flag's next step when the op gives none: the store reads it as no handoff
const NO_ACTION = 'No action'

const SEEDED = Object.freeze({
  detail: 'Seeded for a proof.',
  next_step: 'Choose one option.',
  action_owner: 'decision',
})

/** A blocked task row asks for a step to be done, not an answer, so it has no options. */
const TASK = Object.freeze({ next_step: 'Water the garden.', impact: 'The plan waits for this step.' })

// Release 7: the pictures `file` writes and `pick` sends, made here so a case file holds no bytes. A PNG is one square
// of colour with a lighter square in it; `pad` adds a text chunk so it reaches that many bytes.
const PICTURE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/
const PICK_TIMEOUT_MS = 10_000
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}
function pngPicture(size, [r, g, b], pad = 0) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // eight bits a channel
  header[9] = 2 // RGB
  const rows = []
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3)
    for (let x = 0; x < size; x++) {
      const inner = x >= size / 4 && x < (size * 3) / 4 && y >= size / 4 && y < (size * 3) / 4
      row.set(inner ? [240, 236, 226] : [r, g, b], 1 + x * 3)
    }
    rows.push(row)
  }
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows)))]
  const end = chunk('IEND', Buffer.alloc(0))
  const short = pad - parts.reduce((n, part) => n + part.length, 0) - end.length
  if (short > 0) parts.push(chunk('tEXt', Buffer.concat([Buffer.from('Comment\0', 'latin1'), Buffer.alloc(Math.max(0, short - 20), 'x')])))
  return Buffer.concat([...parts, end])
}
// an ICO of one 32 px PNG, as a site's favicon.ico often is
function icoPicture() {
  const png = pngPicture(32, [176, 120, 48])
  const head = Buffer.alloc(22)
  head.writeUInt16LE(1, 2) // an icon
  head.writeUInt16LE(1, 4) // one image
  head[6] = 32
  head[7] = 32
  head.writeUInt16LE(1, 10) // planes
  head.writeUInt16LE(32, 12) // bits a pixel
  head.writeUInt32LE(png.length, 14)
  head.writeUInt32LE(22, 18)
  return Buffer.concat([head, png])
}
const SVG_PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2f7d4f"/><circle cx="16" cy="16" r="8" fill="#f4f1e8"/></svg>\n'
const pictureOf = (kind, bytes) => (kind === 'svg' ? Buffer.from(SVG_PICTURE) : kind === 'ico' ? icoPicture() : pngPicture(64, [52, 92, 160], bytes ?? 0))

/** The tool's options, each a label or a label and its detail: the first is the recommended one. */
const choices = (options) => options.map((o, i) => ({ ...(typeof o === 'string' ? { label: o } : o), ...(i === 0 ? { recommended: true } : {}) }))

export function createSeeder({ repo, runRoot, env, guard, viewerPort, report }) {
  /** @type {Map<string, { client: Client, transport: StdioClientTransport, pid: number, command: string, started: string | null, project: string, doing: string, tail: () => string }>} */
  const sessions = new Map()
  const refs = {}
  const pids = []
  // the board_version each board last answered with, by `<project>\u0000<board>`: a board this seeder wrote needs it on its next write
  const versions = new Map()

  // a project's work folder, where its sessions run and `file` writes
  const workOf = (project) => join(dirname(env.HOME), 'work', project)

  async function open(name, project, agent) {
    assertSafe(guard())
    const cwd = workOf(project)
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

  async function closeProject(project) {
    const problem = checkPort(viewerPort)
    if (problem) throw new UnsafeRunError(`close needs the viewer: ${problem}`)
    const origin = `http://127.0.0.1:${viewerPort}`
    const response = await fetch(`${origin}/api/projects/close`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project }),
      signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`close of ${project} answered ${response.status}: ${text}`)
    let body = null
    try {
      body = JSON.parse(text)
    } catch {
      // not JSON: refused below with no reason
    }
    if (body?.ok !== true) throw new Error(`close of ${project} was refused: ${body?.reason ?? text}`)
  }

  async function mesh() {
    assertSafe(guard())
    const dir = env.AGENT_INBOX_MESH_DIR
    const root = resolvedPath(runRoot)
    // attach mode's guard does not look at the mesh folder, so this one write checks it lies in the run folder itself
    if (typeof dir !== 'string' || !isAbsolute(dir) || !resolvedPath(dir).startsWith(root.endsWith(sep) ? root : root + sep)) {
      throw new UnsafeRunError(`the mesh folder ${String(dir)} lies outside the run folder ${root}`)
    }
    const problem = checkPort(viewerPort)
    if (problem) throw new UnsafeRunError(`mesh needs the viewer: ${problem}`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'mesh.json'), MESH_TEXT, { flag: 'wx', mode: 0o600 })
    const deadline = Date.now() + MESH_READY_MS
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${viewerPort}/api/version`, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) })
        if (response.ok && (await response.json())?.mesh?.agents === 1) return
      } catch {
        // not up or not JSON yet: asked again until the deadline
      }
      await delay(MESH_POLL_MS)
    }
    throw new Error(`the viewer did not read mesh.json within ${MESH_READY_MS / 1000} s`)
  }

  /** Keeps the board_version in a board_row answer, for the next write to that board. */
  function keep(key, text) {
    const version = JSON.parse(text).board_version
    if (Number.isInteger(version)) versions.set(key, version)
  }

  function age(name, minutes, silent) {
    assertSafe(guard())
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_AGE_MINUTES) {
      throw new Error(`age minutes must be 1 to ${MAX_AGE_MINUTES}, not ${String(minutes)}`)
    }
    const session = known(name)
    const db = new Database(env.AGENT_INBOX_DB, { fileMustExist: true, timeout: 5_000 })
    try {
      const open = [openClaim(db, name, session, 'age')]
      const then = new Date(Date.now() - minutes * 60_000).toISOString()
      db.transaction(() => {
        db.prepare(`UPDATE activity SET started_at = ?, last_call_at = ? WHERE session = ? AND ended_at IS NULL`).run(then, then, open[0])
        db.prepare(`UPDATE activity_spans SET started_at = ? WHERE session = ? AND ended_at IS NULL`).run(then, open[0])
        if (silent) db.prepare(`UPDATE activity_spans SET last_active_at = ? WHERE session = ? AND ended_at IS NULL`).run(then, open[0])
      }).immediate()
    } finally {
      db.close()
    }
  }

  // The one open claim of a seeded session, by its project and task, as `age` and `message` find it.
  function openClaim(db, name, session, what) {
    const open = db.prepare(`SELECT session FROM activity WHERE ended_at IS NULL AND project = ? AND doing = ?`)
      .pluck().all(session.project, session.doing)
    if (open.length !== 1) {
      throw new Error(`${what} ${name}: expected one open claim "${session.doing}" in ${session.project}, found ${open.length}`)
    }
    return open[0]
  }

  // Release 5, P1: one closed span, `ago` minutes before now and `minutes` long, written by SQL like `age`.
  function past(op) {
    assertSafe(guard())
    if (!Number.isInteger(op.ago) || op.ago < 1 || op.ago > MAX_PAST_AGO_MINUTES) {
      throw new Error(`past ago must be 1 to ${MAX_PAST_AGO_MINUTES}, not ${String(op.ago)}`)
    }
    if (!Number.isInteger(op.minutes) || op.minutes < 1 || op.minutes > MAX_PAST_MINUTES) {
      throw new Error(`past minutes must be 1 to ${MAX_PAST_MINUTES}, not ${String(op.minutes)}`)
    }
    const endedMs = Date.now() - op.ago * 60_000
    const ended = new Date(endedMs).toISOString()
    const started = new Date(endedMs - op.minutes * 60_000).toISOString()
    const db = new Database(env.AGENT_INBOX_DB, { fileMustExist: true, timeout: 5_000 })
    try {
      db.prepare(`INSERT INTO activity_spans (session, project, stream, agent, doing, started_at, last_active_at, ended_at)
                  VALUES (?, ?, '', ?, ?, ?, ?, ?)`)
        .run(op.session, op.project, op.agent ?? 'claude-code', op.doing, started, ended, ended)
    } finally {
      db.close()
    }
  }

  // Ruling C106: moves one seeded thing back `minutes` by SQL, on the run's own store. With `ref`, the flag seeded
  // under it (an ask or a done note), and with `answered` its answer too, which must come after the ask; with
  // `message`, the message with that text to the session; with `board` and `label`, the session's blocked row's ask
  // (its action's start, and its creation when that is later). A target that does not exist is refused, by name.
  function back(op) {
    assertSafe(guard())
    const { minutes, answered } = op
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_BACK_MINUTES) {
      throw new Error(`back minutes must be 1 to ${MAX_BACK_MINUTES}, not ${String(minutes)}`)
    }
    if (['ref', 'message', 'label'].filter((key) => op[key] !== undefined).length !== 1) {
      throw new Error('back moves one thing: give ref, message or label')
    }
    if (answered !== undefined) {
      if (op.ref === undefined) throw new Error('back answered is only for an ask')
      if (!Number.isInteger(answered) || answered < 1 || answered >= minutes) {
        throw new Error(`back answered must be 1 to ${minutes - 1} (after the ask), not ${String(answered)}`)
      }
    }
    const at = (m) => new Date(Date.now() - m * 60_000).toISOString()
    const session = op.ref === undefined ? known(op.session) : null
    const db = new Database(env.AGENT_INBOX_DB, { fileMustExist: true, timeout: 5_000 })
    try {
      if (op.ref !== undefined) {
        const id = refs[op.ref]
        if (id === undefined) throw new Error(`back ${op.ref}: no flag was seeded as ${op.ref}`)
        const item = db.prepare(`SELECT replied_at FROM items WHERE id = ?`).get(id)
        if (!item) throw new Error(`back ${op.ref}: the store holds no item ${id}`)
        if (answered !== undefined && item.replied_at == null) throw new Error(`back ${op.ref}: the ask has no answer to move`)
        db.transaction(() => {
          db.prepare(`UPDATE items SET created_at = ? WHERE id = ?`).run(at(minutes), id)
          if (answered !== undefined) db.prepare(`UPDATE items SET replied_at = ? WHERE id = ?`).run(at(answered), id)
        }).immediate()
      } else if (op.message !== undefined) {
        const server = openClaim(db, op.session, session, 'back')
        const ids = db.prepare(`SELECT id FROM session_messages WHERE session = ? AND text = ?`).pluck().all(server, op.message)
        if (ids.length !== 1) throw new Error(`back ${op.session}: no message "${op.message}" to session ${op.session}${ids.length > 1 ? ` (found ${ids.length})` : ''}`)
        db.prepare(`UPDATE session_messages SET created_at = ? WHERE id = ?`).run(at(minutes), ids[0])
      } else {
        const rows = db.prepare(`SELECT r.id, r.status FROM board_rows r JOIN boards b ON b.id = r.board_id
                                 WHERE b.project = ? AND b.title = ? AND r.label = ?`).all(session.project, op.board, op.label)
        if (rows.length !== 1) throw new Error(`back ${op.session}: no row "${op.label}" on ${op.board} in ${session.project}`)
        if (rows[0].status !== 'blocked') throw new Error(`back ${op.session}: the row "${op.label}" is ${rows[0].status}, not blocked, so it asks nothing`)
        const then = at(minutes)
        db.prepare(`UPDATE board_rows SET action_started_at = ?,
                      created_at = CASE WHEN created_at IS NULL OR created_at > ? THEN ? ELSE created_at END WHERE id = ?`)
          .run(then, then, then, rows[0].id)
      }
    } finally {
      db.close()
    }
  }

  // Release 7: `git: true` makes the work folder a git checkout, so the server's own git lookup records it
  function gitInit(project) {
    assertSafe(guard())
    const cwd = workOf(project)
    mkdirSync(cwd, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd, env, stdio: 'ignore' })
  }

  // Release 7: a picture written into a seeded session's work folder, never over a file already there
  function writePicture(op) {
    const session = known(op.session)
    if (typeof op.path !== 'string' || !PICTURE_PATH.test(op.path)) throw new Error(`file ${String(op.path)}: not a plain relative path`)
    assertSafe(guard())
    const target = join(workOf(session.project), op.path)
    mkdirSync(dirname(target), { recursive: true })
    try {
      writeFileSync(target, pictureOf(op.picture, op.bytes), { flag: 'wx' })
    } catch (error) {
      if (error?.code === 'EEXIST') throw new Error(`file ${op.path}: ${session.project} already holds it`)
      throw error
    }
  }

  // Release 7: a picked picture, through the viewer's route with its own origin, as Settings sends one
  async function pick(project) {
    const problem = checkPort(viewerPort)
    if (problem) throw new UnsafeRunError(`pick needs the viewer: ${problem}`)
    const origin = `http://127.0.0.1:${viewerPort}`
    const response = await fetch(`${origin}/api/projects/icon`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project, png: pngPicture(64, [196, 92, 60]).toString('base64') }),
      signal: AbortSignal.timeout(PICK_TIMEOUT_MS),
    })
    const text = await response.text()
    let body = null
    try {
      body = JSON.parse(text)
    } catch {
      // not JSON: refused below with its text
    }
    if (!response.ok || body?.ok !== true) throw new Error(`pick for ${project} was refused: ${body?.error ?? body?.reason ?? text}`)
  }

  // Release 7: the pictures list, read as the owner's page reads it each poll: the read queues a search for a folder
  // first recorded, which a guest's read never does
  async function readIcons() {
    const problem = checkPort(viewerPort)
    if (problem) throw new UnsafeRunError(`icons needs the viewer: ${problem}`)
    const response = await fetch(`http://127.0.0.1:${viewerPort}/api/projects/icons`, { signal: AbortSignal.timeout(PICK_TIMEOUT_MS) })
    if (!response.ok) throw new Error(`the pictures list answered ${response.status}`)
    await response.arrayBuffer()
  }

  // Release 5, P1: a message to a seeded session's server id, through the viewer's route with its own origin.
  async function sendMessage(name, text) {
    const session = known(name)
    const problem = checkPort(viewerPort)
    if (problem) throw new UnsafeRunError(`message needs the viewer: ${problem}`)
    assertSafe(guard())
    const db = new Database(env.AGENT_INBOX_DB, { fileMustExist: true, readonly: true, timeout: 5_000 })
    let id
    try {
      id = openClaim(db, name, session, 'message to')
    } finally {
      db.close()
    }
    const origin = `http://127.0.0.1:${viewerPort}`
    const response = await fetch(`${origin}/api/sessions/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ id: randomUUID(), text }),
      signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`message to ${name} answered ${response.status}: ${body}`)
    let answer = null
    try {
      answer = JSON.parse(body)
    } catch {
      // not JSON: refused below with no reason
    }
    // the route answers a refusal (session_gone, session_cannot_receive and the others) with 200 and ok: false
    if (answer?.ok !== true) throw new Error(`message to ${name} was refused: ${answer?.reason ?? 'no reason given'}`)
  }

  return {
    refs,
    pids,
    async apply(op) {
      switch (op.op) {
        case 'status': {
          if (op.git === true) gitInit(op.project)
          const session = sessions.get(op.session) ?? (await open(op.session, op.project, op.agent ?? 'claude-code'))
          if (session.project !== op.project) throw new Error(`session ${op.session} belongs to ${session.project}, not ${op.project}`)
          // as the MCP tool takes them: done sends nothing else, and the claim reads 'open' after it
          const args = op.done
            ? { done: true }
            : { doing: op.doing, ...(op.detail !== undefined && { detail: op.detail }), ...(op.children !== undefined && { children: op.children }) }
          await call(op.session, session, 'status', args)
          session.doing = op.done ? 'open' : op.doing
          return
        }
        case 'flag': {
          const session = known(op.session)
          const kind = op.kind ?? 'question'
          const args = kind === 'question'
            ? {
                kind,
                title: op.title,
                ...SEEDED,
                // the page shows an ask's next step as its row's headline, so a case tells its asks apart by it
                next_step: op.next_step ?? SEEDED.next_step,
                impact: 'The agent waits for this answer.',
                options: choices(op.options),
              }
            // the tool needs a next step; a done flag whose next step is not "No action" is a handoff
            : { kind, title: op.title, detail: SEEDED.detail, next_step: op.next_step ?? NO_ACTION }
          const id = JSON.parse(await call(op.session, session, 'flag', args)).id
          if (op.ref !== undefined) refs[op.ref] = id
          // a done flag that landed: its agent resolves it with what came of it, which Just landed lists
          if (op.outcome !== undefined) {
            const resolved = JSON.parse(await call(op.session, session, 'resolve', { id, outcome: op.outcome }))
            if (resolved.ok !== true) throw new Error(`resolve of ${op.title} was refused: ${resolved.reason}`)
          }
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
              ? op.action_owner === 'task'
                ? { next_step: TASK.next_step, action_owner: 'task', impact: TASK.impact }
                : {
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
        case 'close':
          return closeProject(op.project)
        case 'mesh':
          return mesh()
        case 'age':
          return age(op.session, op.minutes, op.silent === true)
        case 'past':
          return past(op)
        case 'back':
          return back(op)
        case 'message':
          return sendMessage(op.session, op.text)
        case 'file':
          return writePicture(op)
        case 'pick':
          return pick(op.project)
        case 'icons':
          return readIcons()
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
