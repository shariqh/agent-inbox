// Issue #705 — one Agent Inbox session per opencode session.
//
// Opencode runs one MCP server per open directory for every opencode session there,
// and names the session each tool call is made for in `_meta["ai.opencode/sessionID"]`
// (opencode v2.4.5 packages/core/src/mcp/client.ts). These tests drive a real server
// through the SDK client with that key, in process for speed and spawned where the
// process's own exit is what is under test.
import { spawn } from 'node:child_process'
import type { ChildProcessByStdio } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { buildMcpServer } from '../src/mcp.js'
import { getBoard, holdMessageWatch, listActivity, listItems, openDb, sendSessionMessage } from '../src/store.js'
import type Database from 'better-sqlite3'
import { quietPlace } from './quiet-place.js'
import { scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const KEY = 'ai.opencode/sessionID'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const QUESTION = {
  detail: 'A concise summary of the current state.',
  next_step: 'Choose how the agent should proceed.',
  action_owner: 'task',
  impact: 'Requires a concrete human action.',
}

type Call = (tool: string, args?: Record<string, unknown>, session?: string) => Promise<Record<string, any>>

const callerFor = (client: Client): Call => async (tool, args = {}, session) => {
  const result = await client.callTool({ name: tool, arguments: args, ...(session === undefined ? {} : { _meta: { [KEY]: session } }) })
  expect(result.isError, JSON.stringify(result)).not.toBe(true)
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
}

describe('one Agent Inbox session per opencode session (#705)', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const fn of cleanups.splice(0)) fn() })

  async function connect(name: string): Promise<{ db: Database.Database; call: Call }> {
    // buildMcpServer adds exit and signal handlers to this process: take them off again
    const events: EventEmitter = process
    for (const signal of ['exit', 'SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
      const before = events.listeners(signal)
      cleanups.push(() => {
        for (const listener of events.listeners(signal)) {
          if (!before.includes(listener)) events.removeListener(signal, listener as (...args: unknown[]) => void)
        }
      })
    }
    const db = openDb(join(scratchDir('ai705-opencode-sessions-'), 'inbox.db'))
    cleanups.push(() => db.close())
    const server = buildMcpServer(db, scratchDir('ai705-opencode-cwd-'), { place: quietPlace })
    const client = new Client({ name, version: 'test' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    cleanups.push(() => { void client.close() })
    return { db, call: callerFor(client) }
  }

  const rowOf = (db: Database.Database, host: string) => listActivity(db).find((r) => r.host_session === host)

  it('gives two opencode sessions on one server two presence rows, and no row for the directory', async () => {
    const { db, call } = await connect('opencode')
    await call('status', { doing: 'Fixing the importer' }, 'ses_A')
    await call('status', { doing: 'Writing the docs' }, 'ses_B')
    const rows = listActivity(db)
    expect(rows).toHaveLength(2)
    const a = rowOf(db, 'ses_A')!
    const b = rowOf(db, 'ses_B')!
    expect(a).toMatchObject({ agent: 'opencode', doing: 'Fixing the importer', receives_messages: true })
    expect(b).toMatchObject({ agent: 'opencode', doing: 'Writing the docs', receives_messages: true })
    expect(a.session).toMatch(UUID)
    expect(b.session).toMatch(UUID)
    expect(a.session).not.toBe(b.session)
    // each call is work for its own session only
    expect(a.last_call_at).not.toBeNull()
    await call('status', { done: true }, 'ses_B')
    expect(rowOf(db, 'ses_A')!.doing).toBe('Fixing the importer')
    expect(rowOf(db, 'ses_B')!.doing).toBe('open')
  })

  it('delivers a message only to its own opencode session, and ack_message refuses the other session', async () => {
    const { db, call } = await connect('opencode')
    await call('whoami', {}, 'ses_A')
    await call('whoami', {}, 'ses_B')
    const a = rowOf(db, 'ses_A')!.session
    const id = '00000000-0000-4000-8000-0000000705a1'
    expect(sendSessionMessage(db, { id, session: a, text: 'Stop after the tests.' }).ok).toBe(true)

    expect((await call('pending', {}, 'ses_B')).messages).toEqual([])
    expect((await call('pending', {}, 'ses_A')).messages.map((m: { id: string }) => m.id)).toEqual([id])
    expect(await call('ack_message', { id, outcome: 'Stopped.' }, 'ses_B')).toEqual({ ok: false, reason: 'not_found' })
    expect(await call('ack_message', { id, outcome: 'Stopped.' }, 'ses_A')).toEqual({ ok: true })
  })

  it('keeps requests, items and plans apart per opencode session', async () => {
    const { db, call } = await connect('opencode')
    const opened = await call('request', { action: 'open', title: 'Port the importer' }, 'ses_A')
    expect(opened.ok).toBe(true)
    expect(await call('pending', {}, 'ses_B')).not.toHaveProperty('requests')
    expect((await call('pending', {}, 'ses_A')).requests.map((r: { id: string }) => r.id)).toEqual([opened.request.id])
    // another session's request reads not_found
    expect(await call('request', { action: 'update', id: opened.request.id, note: 'halfway' }, 'ses_B')).toMatchObject({ ok: false, reason: 'not_found' })

    await call('register', { project: 'ai705-shared' }, 'ses_A')
    await call('register', { project: 'ai705-shared' }, 'ses_B')
    const flagged = await call('flag', { kind: 'question', title: 'which storage?', ...QUESTION }, 'ses_A')
    await call('board_upsert', { title: 'Release', rows: [{ label: 'Docs', status: 'tracked' }] }, 'ses_B')
    expect(listItems(db).find((item) => item.id === flagged.id)!.session).toBe(rowOf(db, 'ses_A')!.session)
    expect(getBoard(db, 'ai705-shared', 'Release')!.session).toBe(rowOf(db, 'ses_B')!.session)
  })

  it('gives each opencode session its own message watcher and lease', async () => {
    const { db, call } = await connect('opencode')
    const firstA = await call('pending', {}, 'ses_A')
    const firstB = await call('pending', {}, 'ses_B')
    const a = rowOf(db, 'ses_A')!.session
    const b = rowOf(db, 'ses_B')!.session
    expect(firstA.message_watch.shell_command).toContain(`'--messages' '${a}'`)
    expect(firstB.message_watch.shell_command).toContain(`'--messages' '${b}'`)
    // A's watcher is running (it holds A's lease): A gets no second one, B still gets its own
    expect(holdMessageWatch(db, a, `${process.pid}:ai705`)).toBe(true)
    expect(await call('pending', {}, 'ses_A')).not.toHaveProperty('message_watch')
    expect((await call('status', { done: true }, 'ses_B')).message_watch.shell_command).toContain(`'--messages' '${b}'`)
    expect(listActivity(db).find((r) => r.session === a)!.wakes).toBe(true)
    expect(listActivity(db).find((r) => r.session === b)!).not.toHaveProperty('wakes')
  })

  it('keeps register per opencode session', async () => {
    const { call } = await connect('opencode')
    await call('whoami', {}, 'ses_B')
    const before = (await call('whoami', {}, 'ses_B')).project
    expect((await call('register', { project: 'ai705-a', stream: 'feat/a' }, 'ses_A')).project).toBe('ai705-a')
    expect((await call('whoami', {}, 'ses_A'))).toMatchObject({ project: 'ai705-a', stream: 'feat/a' })
    expect((await call('whoami', {}, 'ses_B')).project).toBe(before)
    expect((await call('whoami')).project).toBe(before)
  })

  it('registers no row at the handshake for an opencode client, and uses the process session for a call without a usable id', async () => {
    const { db, call } = await connect('opencode')
    // past the 2-second fallback: still no card for the directory
    await new Promise((resolve) => setTimeout(resolve, 2300))
    expect(listActivity(db)).toEqual([])

    await call('status', { doing: 'No session id' })
    const processRow = await waitUntil(() => listActivity(db)[0], 'the process row')
    expect(processRow).toMatchObject({ agent: 'opencode', doing: 'No session id' })
    expect(processRow).not.toHaveProperty('host_session')
    // a value with a space, an empty one, one too long or not a string is not an id
    for (const bad of ['ses A', '', 'x'.repeat(129), 'ses_\u00e9']) await call('status', { doing: `bad ${bad.length}` }, bad)
    const unscoped = await call('status', { doing: 'still the process' }, undefined)
    expect(unscoped.ok).toBe(true)
    expect(listActivity(db)).toHaveLength(1)
    expect(listActivity(db)[0]).toMatchObject({ session: processRow.session, doing: 'still the process' })

    await call('status', { doing: 'scoped' }, 'ses_A')
    expect(listActivity(db)).toHaveLength(2)
  }, 20000)

  // #705 review: every opencode call without a usable id shares the process session,
  // so it must never be a private mailbox: no message is accepted for it or handed
  // out by it, it gets no message watcher, and it opens no request another call sees.
  it('never makes the opencode process session a message target or request owner', async () => {
    const { db, call } = await connect('opencode')
    await call('whoami')
    const processRow = await waitUntil(() => listActivity(db)[0], 'the process row')
    expect(processRow).not.toHaveProperty('receives_messages')
    expect(sendSessionMessage(db, { id: '00000000-0000-4000-8000-0000000705b1', session: processRow.session, text: 'Anyone?' }))
      .toEqual({ ok: false, reason: 'session_cannot_receive' })
    const polled = await call('pending')
    expect(polled.messages).toEqual([])
    expect(polled).not.toHaveProperty('message_watch')
    expect(await call('status', { done: true })).not.toHaveProperty('message_watch')
    expect(await call('ack_message', { id: '00000000-0000-4000-8000-0000000705b1', outcome: 'Done.' })).toEqual({ ok: false, reason: 'not_found' })
    expect(await call('request', { action: 'open', title: 'Shared work' })).toMatchObject({ ok: false, reason: 'no_session' })
    expect(polled).not.toHaveProperty('requests')
  })

  // #705 review: past 256 sessions a valid id used to fall back to the process session,
  // so sessions 257 and 258 shared one mailbox. Now no valid id falls back: the oldest
  // entry is evicted from memory, and a returning session gets its own id back.
  it('keeps every valid opencode session apart past 256, and gives an evicted one its session and register scope back', async () => {
    const { db, call } = await connect('opencode')
    await call('register', { project: 'ai705-kept', stream: 'feat/kept' }, 'ses_0')
    const first = rowOf(db, 'ses_0')!.session
    for (let n = 1; n < 258; n++) await call('whoami', {}, `ses_${n}`)
    // the human messages the card session 257 shows (found by its claim, whichever row that is)
    await call('status', { doing: 'I am 257' }, 'ses_256')
    const card257 = listActivity(db).find((r) => r.doing === 'I am 257')!
    const id = '00000000-0000-4000-8000-0000000705c1'
    expect(sendSessionMessage(db, { id, session: card257.session, text: 'For 257 only.' }).ok).toBe(true)
    expect((await call('pending', {}, 'ses_257')).messages, 'session 258 must not read 257\'s message').toEqual([])
    expect(await call('ack_message', { id, outcome: 'Taken.' }, 'ses_257')).toEqual({ ok: false, reason: 'not_found' })
    // sessions 257 and 258 have cards of their own, and nothing landed on a process row
    const mine = rowOf(db, 'ses_256')
    const theirs = rowOf(db, 'ses_257')
    expect(mine, 'session 257 has its own card').toBeDefined()
    expect(theirs, 'session 258 has its own card').toBeDefined()
    expect(mine!.session).toBe(card257.session)
    expect(mine!.session).not.toBe(theirs!.session)
    expect(listActivity(db).filter((r) => r.host_session === undefined)).toEqual([])
    const opened = await call('request', { action: 'open', title: 'Only 257 sees this' }, 'ses_256')
    expect(await call('pending', {}, 'ses_257')).not.toHaveProperty('requests')
    expect((await call('pending', {}, 'ses_256')).messages.map((m: { id: string }) => m.id)).toEqual([id])
    expect((await call('pending', {}, 'ses_256')).requests.map((r: { id: string }) => r.id)).toEqual([opened.request.id])
    // the two hold different message-watch leases
    const watchMine = (await call('status', { done: true }, 'ses_256')).message_watch
    const watchTheirs = (await call('status', { done: true }, 'ses_257')).message_watch
    expect(watchMine.shell_command).toContain(`'--messages' '${mine!.session}'`)
    expect(watchTheirs.shell_command).toContain(`'--messages' '${theirs!.session}'`)

    // ses_0 was the least recently used: it comes back as the same session, with its register scope
    expect(await call('whoami', {}, 'ses_0')).toMatchObject({ project: 'ai705-kept', stream: 'feat/kept' })
    expect(rowOf(db, 'ses_0')!.session).toBe(first)
    expect(listActivity(db).filter((r) => r.host_session === 'ses_0')).toHaveLength(1)
  }, 90000)

  it.each(['claude-code', 'copilot'])('ignores the key from a %s client: one process session, as before', async (name) => {
    const { db, call } = await connect(name)
    const row = await waitUntil(() => listActivity(db)[0], 'the process row at the handshake')
    await call('status', { doing: 'Working' }, 'ses_A')
    await call('register', { project: 'ai705-claude' }, 'ses_B')
    const rows = listActivity(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ session: row.session, doing: 'Working', project: 'ai705-claude' })
    expect(rows[0]).not.toHaveProperty('host_session')
    expect((await call('whoami', {}, 'ses_A')).project).toBe('ai705-claude')
  })
})

// A stdio Transport over a server process the test spawned and owns.
const childTransport = (child: ChildProcessByStdio<Writable, Readable, null>): Transport => {
  const buffer = new ReadBuffer()
  const transport: Transport = {
    start: async () => {
      child.stdout.on('data', (chunk: Buffer) => {
        buffer.append(chunk)
        for (let message = buffer.readMessage(); message; message = buffer.readMessage()) transport.onmessage?.(message)
      })
      child.stdin.on('error', (error) => transport.onerror?.(error))
      child.once('close', () => transport.onclose?.())
    },
    send: async (message) => { child.stdin.write(serializeMessage(message)) },
    close: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    },
  }
  return transport
}

describe('the server process ends every opencode session it served (#705)', () => {
  it('SIGTERM ends the process row and each opencode session row', async () => {
    const home = scratchDir('ai705-home-')
    const dbPath = join(scratchDir('ai705-exit-'), 'inbox.db')
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/mcp-server.ts'], {
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), AGENT_INBOX_DB: dbPath },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const exited = new Promise<number | null>((resolve) => { child.once('exit', (code) => resolve(code)) })
    const client = new Client({ name: 'opencode', version: 'test' })
    const db = openDb(dbPath)
    try {
      await client.connect(childTransport(child))
      const call = callerFor(client)
      await call('status', { doing: 'one' }, 'ses_A')
      await call('status', { doing: 'two' }, 'ses_B')
      await call('whoami')
      expect(listActivity(db)).toHaveLength(3)
      child.kill('SIGTERM')
      expect(await exited).toBe(0)
      expect(listActivity(db)).toEqual([])
      const ended = db.prepare(`SELECT count(*) FROM activity WHERE ended_at IS NOT NULL`).pluck().get()
      expect(ended).toBe(3)
    } finally {
      await client.close()
      db.close()
    }
  }, 30000)
})
