import { describe, it, expect } from 'vitest'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { acknowledgeHandoff, chooseSharedProjects, recordSharedCards, updateSharedCopy, setSharedConnection, openAgentRequest, openPromptRequest, openDb, listItems, listBoards, getBoard, updateBoardRow, annotateBoardRow, markRowHandled, listPendingRows, pinBoardRow, pinItem, replyItem, sendSessionMessage, listActivity, listActivitySpans, upsertIssueSnapshot, insertItem, getItem, upsertBoard, claimHookWatch, releaseHookWatch, isDrivenSession } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { GUIDE_ORDER } from '../scripts/guide-pages.mjs'
import { GUIDE_INSTRUCTION } from '../src/guide.js'
import { scratchDir } from './scratch.js'
import { waitUntil } from './wait.js'

const REPO_ROOT = new URL('..', import.meta.url).pathname

const QUESTION_SHAPE = {
  detail: 'A concise summary of the current state.',
  next_step: 'Choose how the agent should proceed.',
  action_owner: 'task',
  impact: 'Requires a concrete human action.',
}
const APPROVAL_SHAPE = {
  detail: 'A concise summary of the current state.',
  next_step: 'Choose how the agent should proceed.',
  action_owner: 'approval',
  impact: 'Unblocks the agent’s next step.',
}
const INFO_SHAPE = {
  detail: 'A concise summary of the current state.',
  next_step: 'No action.',
}
const blockedRow = (label: string, over: Record<string, unknown> = {}) => ({
  label,
  status: 'blocked',
  note: 'Human input is required.',
  next_step: 'Tell the agent how to proceed.',
  action_owner: 'task',
  impact: 'Required before the work can continue.',
  ...over,
})

// A stdio Transport over a server process the test spawned and owns, so the test
// controls exactly how that process ends. close() only reaps a still-running child.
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

describe('mcp round-trip', () => {
  it('flag writes a row attributed to this session, and whoami reflects register', async () => {
    const dbPath = join(scratchDir('mcp-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx',
      args: ['tsx', 'src/mcp-server.ts'],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)

    const flagRes = await client.callTool({ name: 'flag', arguments: { kind: 'question', title: 'which storage?', ...QUESTION_SHAPE } })
    const { id, watch } = JSON.parse((flagRes.content as Array<{ text: string }>)[0]!.text)
    expect(id).toBeTruthy()
    expect(watch).toBeUndefined()

    // kind=done milestone round-trips too
    const doneRes = await client.callTool({ name: 'flag', arguments: { kind: 'done', title: 'shipped v2', ...INFO_SHAPE } })
    expect(JSON.parse((doneRes.content as Array<{ text: string }>)[0]!.text).id).toBeTruthy()

    const who = await client.callTool({ name: 'register', arguments: { project: 'overridden', issue: 30 } })
    const whoBody = JSON.parse((who.content as Array<{ text: string }>)[0]!.text)
    expect(whoBody.project).toBe('overridden')
    expect(whoBody.issue).toBe(30)

    // issue #30 — a registered issue is an OVERRIDE, so it rides the next flag
    // even though this checkout's branch name carries no issue number
    await client.callTool({ name: 'flag', arguments: { kind: 'note', title: 'after register', ...INFO_SHAPE } })

    await client.close()

    const db = openDb(dbPath)
    const items = listItems(db)
    expect(items).toHaveLength(3)
    const q = items.find((i) => i.title === 'which storage?')!
    expect(q.kind).toBe('question')
    expect(q.agent).toBe('claude-code')
    // the link identity is inferred locally from git, with no gh and no network:
    // asserted as a shape so a fork (different owner) does not break the suite
    expect(q.repo).toMatch(/^[\w.-]+\/agent-inbox$/)
    expect(items.find((i) => i.title === 'after register')!.issue_ref).toBe(30)
    const d = items.find((i) => i.kind === 'done')!
    expect(d.title).toBe('shipped v2')
    expect(d.status).toBe('open')
  })

  // #612: the server decides. A done flag with a real next step is a hand-off and
  // says so in its result; one that says "No action" stays a milestone.
  it('flag kind=done with a real next step stores a hand-off and returns handoff: true', async () => {
    const dbPath = join(scratchDir('mcp-handoff-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx',
      args: ['tsx', 'src/mcp-server.ts'],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    const call = async (arguments_: Record<string, unknown>) => JSON.parse(
      ((await client.callTool({ name: 'flag', arguments: arguments_ })).content as Array<{ text: string }>)[0]!.text,
    )

    const handoff = await call({ kind: 'done', title: 'draft is ready', detail: 'The draft is written.', next_step: 'Review the draft.' })
    expect(handoff).toEqual({ id: expect.any(String), handoff: true })
    const milestone = await call({ kind: 'done', title: 'shipped v2', ...INFO_SHAPE })
    expect(milestone).toEqual({ id: expect.any(String) })
    const question = await call({ kind: 'question', title: 'which storage?', ...QUESTION_SHAPE })
    expect(question.handoff).toBeUndefined()
    // a repeat of the open hand-off is the same item
    expect(await call({ kind: 'done', title: 'draft is ready', detail: 'The draft is written.', next_step: 'Review the draft.' }))
      .toEqual({ id: handoff.id, handoff: true })

    await client.close()
    const db = openDb(dbPath)
    expect(getItem(db, handoff.id)).toMatchObject({ kind: 'done', handoff: 1, action_owner: 'task', status: 'open' })
    expect(getItem(db, milestone.id)).toMatchObject({ kind: 'done', handoff: null, action_owner: null })
    expect(listItems(db)).toHaveLength(3)
  })

  // issue #157 — the HEAD repository a branch is pushed to is inferred from git in
  // the MCP process (its tracking/push remote, else origin) and stamped beside
  // the BASE repo. Those git subprocesses run mid-protocol, so this round trip is
  // also the proof that they never write to the server's stdout.
  it('flag and board writes stamp the repository the branch is pushed to, beside a registered base', async () => {
    const dir = scratchDir('mcp-head-')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
    git('init', '-q')
    git('config', 'user.email', 't@t.dev')
    git('config', 'user.name', 't')
    git('commit', '--allow-empty', '-q', '-m', 'init')
    git('checkout', '-q', '-b', 'feature')
    git('remote', 'add', 'origin', 'git@github.com:me/x.git')
    git('remote', 'add', 'fork', 'https://github.com/fork/x.git')
    git('config', 'branch.feature.remote', 'fork')
    // issue #183 — the config gh pr checkout writes for a fork PR whose author did
    // not allow maintainer edits: its upstream is the base's refs/pull/<n>/head
    git('branch', 'patch-1')
    git('config', 'branch.patch-1.remote', 'origin')
    git('config', 'branch.patch-1.pushRemote', 'origin')
    git('config', 'branch.patch-1.merge', 'refs/pull/7/head')
    const dbPath = join(scratchDir('mcp-head-db-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
      args: [join(REPO_ROOT, 'src', 'mcp-server.ts')],
      cwd: dir,
      // hermetic: a global remote.pushDefault would outrank the tracking remote
      env: { ...process.env, AGENT_INBOX_DB: dbPath, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    await client.callTool({ name: 'register', arguments: { repo: 'upstream/x' } })
    await client.callTool({ name: 'flag', arguments: { kind: 'note', title: 'pushed to the fork', ...INFO_SHAPE } })
    await client.callTool({ name: 'board_upsert', arguments: { title: 'plan', rows: [{ label: 'a', status: 'tracked' }] } })
    await client.callTool({ name: 'flag', arguments: { kind: 'note', title: 'reviewing a fork PR', stream: 'patch-1', ...INFO_SHAPE } })
    await client.close()

    const db = openDb(dbPath)
    expect(listItems(db).find((i) => i.title === 'pushed to the fork')).toMatchObject({ repo: 'upstream/x', stream: 'feature', head_repo: 'fork/x' })
    expect(listBoards(db)[0]).toMatchObject({ repo: 'upstream/x', stream: 'feature', head_repo: 'fork/x' })
    // the pull ref names no repository, so no listed PR can verify against it
    expect(listItems(db).find((i) => i.title === 'reviewing a fork PR'))
      .toMatchObject({ repo: 'upstream/x', stream: 'patch-1', head_repo: 'refs/pull/7/head' })
  })

  // issue #324 — the repository folder repo-relative paths open against: git's
  // top level for the server's own cwd, read on every write and never cached,
  // kept on a plan through a write that finds none, and never read back by an
  // agent. Its git spawn runs mid-protocol too, so this round trip also proves
  // it never writes to the server's stdout.
  it('stamps the repository folder on items and plans, keeps a plan’s through a write that finds none, and never reads it back', async () => {
    const dir = scratchDir('mcp-root-')
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' })
    mkdirSync(join(dir, 'docs'))
    const root = realpathSync(dir)
    const dbPath = join(scratchDir('mcp-root-db-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
      args: [join(REPO_ROOT, 'src', 'mcp-server.ts')],
      cwd: join(dir, 'docs'),
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    const text = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return (result.content as Array<{ text: string }>)[0]!.text
    }
    const call = async (name: string, args: Record<string, unknown>) => JSON.parse(await text(name, args))
    const db = openDb(dbPath)
    try {
      await call('register', { project: 'roots' })
      const question = await call('flag', { kind: 'question', title: 'Read docs/spec.md?', ...QUESTION_SHAPE })
      await call('board_upsert', { title: 'plan', rows: [{ label: 'a', status: 'tracked' }] })
      expect(listItems(db).find((i) => i.id === question.id)!.repo_root).toBe(root)
      expect(getBoard(db, 'roots', 'plan')!.repo_root).toBe(root)

      // the working tree goes away mid-session: writes now find no folder, so
      // a new item has none and the plan keeps the one it had
      renameSync(join(dir, '.git'), join(dir, '.git-away'))
      const plan = await call('board_get', { title: 'plan' })
      await call('board_row', { title: 'plan', board_version: plan.revision, label: 'a', expected_revision: plan.rows[0].revision, status: 'partial' })
      const note = await call('flag', { kind: 'note', title: 'No repository here now', ...INFO_SHAPE })
      expect(getBoard(db, 'roots', 'plan')).toMatchObject({ repo_root: root, rows: [expect.objectContaining({ status: 'partial' })] })
      expect(listItems(db).find((i) => i.id === note.id)!.repo_root).toBeNull()

      // and a write once it is back stamps it again: a new item, and a plan
      // moved elsewhere in between, from board_row as from board_upsert
      renameSync(join(dir, '.git-away'), join(dir, '.git'))
      const again = await call('flag', { kind: 'note', title: 'Back in the repository', ...INFO_SHAPE })
      expect(listItems(db).find((i) => i.id === again.id)!.repo_root).toBe(root)
      const elsewhere = () => {
        const before = getBoard(db, 'roots', 'plan')!
        updateBoardRow(db, {
          project: 'roots', stream: before.stream, agent: 'elsewhere', title: 'plan', label: 'a',
          expectedBoardVersion: before.revision, expectedRevision: before.rows[0]!.revision, repoRoot: '/Users/s/elsewhere',
        })
        const after = getBoard(db, 'roots', 'plan')!
        expect(after.repo_root).toBe('/Users/s/elsewhere')
        return after
      }
      let moved = elsewhere()
      await call('board_row', { title: 'plan', board_version: moved.revision, label: 'a', expected_revision: moved.rows[0]!.revision, status: 'tracked' })
      expect(getBoard(db, 'roots', 'plan')!.repo_root).toBe(root)
      moved = elsewhere()
      await call('board_upsert', { title: 'plan', board_version: moved.revision, rows: [{ label: 'a', status: 'partial', revision: moved.rows[0]!.revision }] })
      expect(getBoard(db, 'roots', 'plan')!.repo_root).toBe(root)

      const reads: Array<[string, Record<string, unknown>, string]> = [
        ['pending', {}, question.id], ['pending', { full: true }, question.id], ['pending', { item_id: question.id, full: true }, question.id],
        ['board_get', { title: 'plan' }, '"title":"plan"'], ['board_get', { title: 'plan', full: true }, '"title":"plan"'],
        ['board_get', {}, '"title":"plan"'], ['whoami', {}, '"project":"roots"'],
      ]
      for (const [name, args, shows] of reads) {
        const body = await text(name, args)
        expect(body, `${name} ${JSON.stringify(args)}`).toContain(shows)
        expect(body, `${name} ${JSON.stringify(args)}`).not.toContain('repo_root')
        expect(body, `${name} ${JSON.stringify(args)}`).not.toContain(root)
      }
    } finally {
      await client.close()
      db.close()
    }
  })

  // Issue #306: every tool call counts into the session's trace, and a board
  // write stamps the plan with the same session id its presence row carries.
  it('tool calls fill the call trace and board writes stamp the plan with this session (#306)', async () => {
    const dbPath = join(scratchDir('mcp-trace-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
      args: [join(REPO_ROOT, 'src', 'mcp-server.ts')],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'copilot', version: '1.0.0' })
    await client.connect(transport)
    const text = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return (result.content as Array<{ text: string }>)[0]!.text
    }
    const call = async (name: string, args: Record<string, unknown>) => JSON.parse(await text(name, args))
    const db = openDb(dbPath)
    try {
      await call('register', { project: 'trace', stream: 'main' })
      for (let i = 0; i < 3; i++) await call('pending', {})
      const lastCallFrom = Math.floor(Date.now() / 60_000)
      await call('board_upsert', { title: 'plan', rows: [{ label: 'a', status: 'tracked' }] })
      const [live] = listActivity(db)
      const readAt = Math.floor(Date.now() / 60_000)
      const total = (live!.calls ?? []).reduce((sum, count) => sum + count, 0)
      // register, three polls and the upsert; a call that lands on the next
      // minute starts a new bucket, so the sum is what counts
      expect(total).toBe(5)
      // the last call's minute, which a slow call or read can leave behind the clock (#471)
      expect(live!.calls_at).toBeGreaterThanOrEqual(lastCallFrom)
      expect(live!.calls_at).toBeLessThanOrEqual(readAt)
      expect(getBoard(db, 'trace', 'plan')!.session).toBe(live!.session)

      // a board_row from another server process moves the plan to that session
      const other = new Client({ name: 'claude-code', version: '1.0.0' })
      await other.connect(new StdioClientTransport({
        command: join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
        args: [join(REPO_ROOT, 'src', 'mcp-server.ts')],
        env: { ...process.env, AGENT_INBOX_DB: dbPath },
      }))
      try {
        await other.callTool({ name: 'register', arguments: { project: 'trace', stream: 'main' } })
        const plan = getBoard(db, 'trace', 'plan')!
        await other.callTool({ name: 'board_row', arguments: {
          title: 'plan', board_version: plan.revision, label: 'a', expected_revision: plan.rows[0]!.revision, status: 'partial',
        } })
        const second = listActivity(db).find((row) => row.session !== live!.session)!
        expect(getBoard(db, 'trace', 'plan')).toMatchObject({ session: second.session, revision: plan.revision + 1 })
      } finally {
        await other.close()
      }

      // agents never read it back; #477's message_watch names the reader's own session only
      for (const [name, args] of [['board_get', { title: 'plan' }], ['board_get', { title: 'plan', full: true }], ['board_get', {}], ['pending', {}]] as const) {
        const { message_watch: _watch, ...read } = JSON.parse(await text(name, args)) as Record<string, unknown>
        const body = JSON.stringify(read)
        expect(body, name).not.toContain(live!.session)
        expect(body, name).not.toContain('"session"')
      }
    } finally {
      await client.close()
      db.close()
    }
  }, 20000)

  it('returns a host-launched answer watcher only for Copilot questions', async () => {
    const dbPath = join(scratchDir('mcp-copilot-watch-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx',
      args: ['tsx', 'src/mcp-server.ts'],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'copilot', version: '1.0.0' })
    await client.connect(transport)

    const question = await client.callTool({ name: 'flag', arguments: { kind: 'question', title: 'which storage?', ...QUESTION_SHAPE } })
    const body = JSON.parse((question.content as Array<{ text: string }>)[0]!.text)
    expect(body.id).toBeTruthy()
    expect(body.watch).toMatchObject({
      mode: 'async',
      detach: true,
      timeout_seconds: 1800,
    })
    expect(body.watch.shell_id).toMatch(new RegExp(`^agent-inbox-${body.id}-[0-9a-f]{8}$`))
    expect(body.watch.shell_command).toMatch(/watch-cli\.(?:js|ts)/)
    expect(body.watch.shell_command).toContain(body.id)
    expect(body.watch.on_completion).toMatch(/pending/)

    const note = await client.callTool({ name: 'flag', arguments: { kind: 'note', title: 'heads up', ...INFO_SHAPE } })
    expect(JSON.parse((note.content as Array<{ text: string }>)[0]!.text).watch).toBeUndefined()
    await client.close()
  })

  it('returns exact-action Copilot watches for new board asks and explicit re-arming', async () => {
    const dbPath = join(scratchDir('mcp-board-watch-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'copilot', version: '1.0.0' })
    await client.connect(transport)
    const db = openDb(dbPath)
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    }
    try {
      await call('register', { project: 'watch-project' })
      const created = await call('board_upsert', {
        title: 'Release', rows: [blockedRow('Upload'), { label: 'Documentation', status: 'tracked' }],
      })
      let board = getBoard(db, 'watch-project', 'Release')!
      let row = board.rows[0]!
      expect(created.watches).toHaveLength(1)
      expect(created.watches[0]).toMatchObject({
        row_id: row.id, action_version: 1, mode: 'async', detach: true,
      })
      expect(created.watches[0].shell_id).toMatch(new RegExp(`^agent-inbox-row-${row.id}-1-[0-9a-f]{8}$`))
      expect(created.watches[0].shell_command).toContain("'--row'")
      expect(created.watches[0].on_completion).toContain('pending({project:"watch-project"})')

      const refresh = await call('board_upsert', {
        title: board.title, board_version: board.revision,
        rows: board.rows.map(({ label, status, revision }) => ({ label, status, revision })),
      })
      expect(refresh.watches).toBeUndefined()
      const plain = await call('board_get', { title: board.title })
      expect(plain.watches).toBeUndefined()
      const rearmed = await call('board_get', { title: board.title, watch: true })
      expect(rearmed.watches).toHaveLength(1)
      // Issue #489: the re-arm is the same command under a fresh shell id.
      expect(rearmed.watches[0].shell_command).toBe(created.watches[0].shell_command)
      expect(rearmed.watches[0].shell_id).not.toBe(created.watches[0].shell_id)
      expect(rearmed.watches[0].shell_id.startsWith(`agent-inbox-row-${row.id}-1-`)).toBe(true)

      board = getBoard(db, 'watch-project', 'Release')!
      row = board.rows[0]!
      const extra = await call('board_row', {
        title: board.title, board_version: board.revision, ...blockedRow('Choose date'),
      })
      expect(extra.watch).toMatchObject({ action_version: 1, detach: true })
      expect(extra.watch.row_id).not.toBe(row.id)
      board = getBoard(db, 'watch-project', 'Release')!
      const advanced = await call('board_advance', {
        title: board.title, board_version: board.revision, label: row.label,
        expected_revision: row.revision,
        note: 'The next release is ready.', next_step: 'Upload the next build.',
        action_owner: 'task', impact: 'Makes the release available.',
      })
      expect(advanced.watch).toMatchObject({ row_id: row.id, action_version: 2 })
      expect(advanced.watch.shell_id).not.toBe(created.watches[0].shell_id)
      const stale = await call('board_advance', {
        title: board.title, board_version: board.revision, label: row.label,
        expected_revision: row.revision,
        note: 'An outdated request.', next_step: 'Do not act.', action_owner: 'task', impact: 'Stale.',
      })
      expect(stale.ok).toBe(false)
      expect(stale.watch).toBeUndefined()
      const missingTitle = await client.callTool({ name: 'board_get', arguments: { watch: true } })
      expect(missingTitle.isError).toBe(true)
    } finally {
      db.close()
      await client.close()
    }
  }, 20000)

  // Issue #704: opencode starts the contract's shell_command with its shell tool
  // (background: true) and resumes the session when it exits. The test starts the
  // very command the server returned and checks it ends the way the contract says.
  it('hands an opencode client background-shell contracts that run the same watchers, and Claude Code none (#704)', async () => {
    const dbPath = join(scratchDir('mcp-opencode-watch-'), 'inbox.db')
    const connect = async (name: string) => {
      const client = new Client({ name, version: '1.0.0' })
      await client.connect(new StdioClientTransport({
        command: 'npx', args: ['tsx', 'src/mcp-server.ts'],
        env: { ...process.env, AGENT_INBOX_DB: dbPath },
      }))
      // #705: opencode names the session each call is for; its process session receives nothing
      const meta = name === 'opencode' ? { _meta: { 'ai.opencode/sessionID': 'ses_704' } } : {}
      const call = async (tool: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name: tool, arguments: args, ...meta })
        expect(result.isError, JSON.stringify(result)).not.toBe(true)
        return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
      }
      return { client, call }
    }
    const opencode = await connect('opencode')
    const claude = await connect('claude-code')
    const db = openDb(dbPath)
    const run = (command: string) => spawnSync(command, { shell: true, encoding: 'utf8', env: { ...process.env, AGENT_INBOX_DB: dbPath }, timeout: 30000 })
    const SHAPE = ['background', 'on_completion', 'shell_command']
    try {
      expect((await opencode.call('whoami')).agent).toBe('opencode')
      await opencode.call('register', { project: 'opencode-watch' })
      await claude.call('register', { project: 'opencode-watch' })

      const question = await opencode.call('flag', { kind: 'question', title: 'which storage?', ...QUESTION_SHAPE })
      expect(Object.keys(question.watch).sort()).toEqual(SHAPE)
      expect(question.watch.background).toBe(true)
      expect(question.watch.shell_command).toMatch(/watch-cli\.(?:js|ts)/)
      expect(question.watch.on_completion).toMatch(/pending/)
      expect(replyItem(db, question.id, 'SQLite').ok).toBe(true)
      const answered = run(question.watch.shell_command)
      expect(answered.status, answered.stderr).toBe(0)

      const note = await opencode.call('flag', { kind: 'note', title: 'heads up', ...INFO_SHAPE })
      expect(note.watch).toBeUndefined()

      const created = await opencode.call('board_upsert', { title: 'Release', rows: [blockedRow('Upload'), { label: 'Docs', status: 'tracked' }] })
      expect(created.watches).toHaveLength(1)
      expect(Object.keys(created.watches[0]).sort()).toEqual(['action_version', 'background', 'label', 'on_completion', 'row_id', 'shell_command'])
      let board = getBoard(db, 'opencode-watch', 'Release')!
      let row = board.rows.find((r) => r.label === 'Upload')!
      expect(created.watches[0]).toMatchObject({ row_id: row.id, action_version: 1, background: true })
      expect(created.watches[0].shell_command).toContain("'--row'")

      const rearmed = await opencode.call('board_get', { title: 'Release', watch: true })
      expect(rearmed.watches).toHaveLength(1)
      expect(rearmed.watches[0].shell_command).toBe(created.watches[0].shell_command)
      expect(await opencode.call('board_get', { title: 'Release' })).not.toHaveProperty('watches')

      const extra = await opencode.call('board_row', { title: 'Release', board_version: board.revision, ...blockedRow('Choose date') })
      expect(extra.watch).toMatchObject({ action_version: 1, background: true })
      expect(extra.watch).not.toHaveProperty('shell_id')
      board = getBoard(db, 'opencode-watch', 'Release')!
      row = board.rows.find((r) => r.label === 'Upload')!
      const advanced = await opencode.call('board_advance', {
        title: 'Release', board_version: board.revision, label: 'Upload', expected_revision: row.revision,
        note: 'The next release is ready.', next_step: 'Upload the next build.', action_owner: 'task', impact: 'Makes the release available.',
      })
      expect(advanced.watch).toMatchObject({ row_id: row.id, action_version: 2, background: true })

      // the human's answer ends the row watcher, with an exit status 0
      board = getBoard(db, 'opencode-watch', 'Release')!
      expect(annotateBoardRow(db, row.id, 'Done.', 'answer', board.rows.find((r) => r.label === 'Upload')!.revision, board.revision)).toBe(true)
      const rowRun = run(advanced.watch.shell_command)
      expect(rowRun.status, rowRun.stderr).toBe(0)

      const session = (await waitUntil(() => listActivity(db).find((r) => r.agent === 'opencode'), 'the opencode presence')).session
      const idle = await opencode.call('pending')
      expect(Object.keys(idle.message_watch).sort()).toEqual(SHAPE)
      expect(idle.message_watch.shell_command).toContain(`'--messages' '${session}'`)
      expect(idle.message_watch.on_completion).toContain('Exit 0: the human sent this session a message')
      expect(sendSessionMessage(db, { id: '00000000-0000-4000-8000-0000000000e1', session, text: 'Wake up.' }).ok).toBe(true)
      const woke = run(idle.message_watch.shell_command)
      expect(woke.status, woke.stderr).toBe(0)
      expect((await opencode.call('pending')).messages.map((m: { text: string }) => m.text)).toEqual(['Wake up.'])

      expect((await claude.call('flag', { kind: 'question', title: 'which db?', ...QUESTION_SHAPE })).watch).toBeUndefined()
      expect((await claude.call('board_upsert', { title: 'Claude board', rows: [blockedRow('Ship')] })).watches).toBeUndefined()
      const claudePending = await claude.call('pending')
      expect(claudePending.message_watch).toBeUndefined()
      expect((await claude.call('status', { done: true })).message_watch).toBeUndefined()
      // #638: Claude Code is not offered watch, and one it sends anyway is ignored
      const ignored = await claude.client.callTool({ name: 'board_get', arguments: { title: 'Release', watch: true } })
      expect(ignored.isError).toBeFalsy()
      expect(JSON.parse((ignored.content as Array<{ text: string }>)[0]!.text)).not.toHaveProperty('watches')
    } finally {
      db.close()
      await opencode.client.close()
      await claude.client.close()
    }
  }, 90000)

  // #704 review: a relative AGENT_INBOX_DB means the server's folder. The host runs the watcher in
  // its shell's folder, which opencode may have in another workspace: there the same relative path
  // named another database, and the watcher answered "closed" (0) or "server ended" (4) at once.
  it.each(['copilot', 'opencode'])('a %s watcher opens the server\'s database when AGENT_INBOX_DB is relative and the shell is elsewhere', async (name) => {
    const serverDir = realpathSync(scratchDir('mcp-relative-db-server-'))
    const shellDir = scratchDir('mcp-relative-db-shell-')
    const client = new Client({ name, version: '1.0.0' })
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--import', pathToFileURL(join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href, join(REPO_ROOT, 'src', 'mcp-server.ts')],
      cwd: serverDir,
      env: { ...process.env, AGENT_INBOX_DB: 'inbox.db' } as Record<string, string>,
    }))
    const db = openDb(join(serverDir, 'inbox.db'))
    // #705: opencode names the session each call is for; its process session receives nothing
    const meta = name === 'opencode' ? { _meta: { 'ai.opencode/sessionID': 'ses_704' } } : {}
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name: tool, arguments: args, ...meta })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    }
    const run = (command: string) => {
      const env: NodeJS.ProcessEnv = { ...process.env, AGENT_INBOX_WATCH_TIMEOUT_MS: '1000', AGENT_INBOX_WATCH_POLL_MS: '100' }
      delete env['AGENT_INBOX_DB']
      return spawnSync(command, { shell: true, cwd: shellDir, encoding: 'utf8', env, timeout: 30000 })
    }
    try {
      await call('register', { project: 'relative-db' })
      const question = await call('flag', { kind: 'question', title: 'which storage?', ...QUESTION_SHAPE })
      expect(question.watch.shell_command).toContain(`'${join(serverDir, 'inbox.db')}'`)
      // still unanswered: it waits (the forced 1 s timeout, 124), it does not find "no such question" (0)
      const waiting = run(question.watch.shell_command)
      expect(waiting.status, waiting.stdout + waiting.stderr).toBe(124)
      expect(replyItem(db, question.id, 'SQLite').ok).toBe(true)
      const answered = run(question.watch.shell_command)
      expect(answered.status, answered.stdout + answered.stderr).toBe(0)
      expect(answered.stdout).toContain('reply ready')

      // the session's server is live in the server's database, so the message watcher waits too (124), not ends (4)
      const idle = await call('pending')
      const message = run(idle.message_watch.shell_command)
      expect(message.status, message.stdout + message.stderr).toBe(124)
      expect(existsSync(join(shellDir, 'inbox.db'))).toBe(false)
    } finally {
      db.close()
      await client.close()
    }
  }, 90000)

  it('a resumed watcher can retrieve its original project without changing the current scope', async () => {
    const dbPath = join(scratchDir('mcp-project-wake-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'copilot', version: '1.0.0' })
    await client.connect(transport)
    const db = openDb(dbPath)
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError).not.toBe(true)
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    }
    try {
      await call('register', { project: 'original-project' })
      const created = await call('board_upsert', { title: 'Release', rows: [blockedRow('Upload')] })
      const board = getBoard(db, 'original-project', 'Release')!
      const row = board.rows[0]!
      const child = spawn('/bin/sh', ['-c', created.watches[0].shell_command], {
        env: { ...process.env, AGENT_INBOX_WATCH_TIMEOUT_MS: '1000', AGENT_INBOX_WATCH_POLL_MS: '50' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
      const completion = new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      const response = await createViewer(db).request(`/api/boards/${board.id}/rows/${row.id}/handled`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expected_revision: row.revision, expected_board_version: board.revision }),
      })
      expect(response.status).toBe(200)
      expect(await completion, stderr).toBe(0)
      expect(stdout).toContain('Call pending()')
      expect(getBoard(db, board.project, board.title)!.rows[0]!.handled_seen_at).toBeNull()
      await call('register', { project: 'different-project', stream: 'different-branch' })
      expect(listActivity(db)).toEqual([
        expect.objectContaining({ project: 'different-project', stream: 'different-branch' }),
      ])
      expect((await call('pending', {})).rows).toHaveLength(0)
      const pending = await call('pending', { project: 'original-project' })
      expect(pending.rows).toEqual([expect.objectContaining({ label: row.label, handled_at: expect.any(String) })])
      expect((await call('whoami', {})).project).toBe('different-project')
      await call('register', { project: board.project })
      await call('board_row', {
        title: board.title, label: row.label,
        board_version: pending.rows[0].board_revision, expected_revision: pending.rows[0].revision,
        status: 'partial', outcome: 'Your upload was received; preparing the release.',
      })
      expect((await call('pending', {})).rows).toHaveLength(0)
      expect(getBoard(db, board.project, board.title)!.rows[0]).toMatchObject({
        status: 'partial', outcome: 'Your upload was received; preparing the release.',
      })
    } finally {
      db.close()
      await client.close()
    }
  }, 20000)

  // Issue #217 end to end: the contract tells the agent how to re-arm and when
  // not to, the human's stop ends the real watcher with exit 3, and their later
  // answer still reaches the agent through pending().
  it('a Copilot question watcher stops when the human asks, and the answer still arrives', async () => {
    const dbPath = join(scratchDir('mcp-watch-stop-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'copilot', version: '1.0.0' })
    await client.connect(transport)
    const db = openDb(dbPath)
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    }
    try {
      const flagged = await call('flag', { kind: 'question', title: 'Install 1.4 and report back?', ...QUESTION_SHAPE })
      expect(flagged.watch.timeout_seconds).toBe(1800)
      expect(flagged.watch.on_completion).toContain('A timeout (exit 124) is not an answer: if still waiting, launch this same shell_command again under a new shell_id (this one plus -2, then -3, …); it waits longer each time.')
      expect(flagged.watch.on_completion).toContain('Exit 3 means the human asked you to stop waiting: do not re-arm')

      const child = spawn('/bin/sh', ['-c', flagged.watch.shell_command], {
        env: { ...process.env, AGENT_INBOX_WATCH_POLL_MS: '50' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
      const completion = new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      const stopped = await createViewer(db).request(`/api/items/${flagged.id}/stop-waiting`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ until: null }),
      })
      expect(await stopped.json()).toEqual({ ok: true })
      expect(await completion, stderr).toBe(3)
      expect(stdout).toBe('Agent Inbox: the human asked you to stop waiting; do not re-arm. Their answer will arrive via pending().\n')

      replyItem(db, flagged.id, 'Installed; it works.')
      const pending = await call('pending', {})
      expect(pending.items).toEqual([expect.objectContaining({
        id: flagged.id, reply: 'Installed; it works.', watch_stopped_at: expect.any(String), watch_stopped_until: null,
      })])
    } finally {
      db.close()
      await client.close()
    }
  }, 20000)

  it('flag accepts options; pending returns the human reply and stamps pickup', async () => {
    const dbPath = join(scratchDir('mcp-pending-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const c1 = await conn()
    const flagRes = await c1.callTool({ name: 'flag', arguments: {
      kind: 'question', title: 'flags or branch?',
      ...APPROVAL_SHAPE,
      context: 'Mid-rollout of the checkout revamp; hit this at the deploy step. See PR #42.',
      options: [{ label: 'flags', detail: 'safer rollback', recommended: true }, { label: 'branch' }],
    } })
    const { id } = JSON.parse((flagRes.content as Array<{ text: string }>)[0]!.text)

    // no reply yet — pending shows the open question unanswered
    const p1 = await c1.callTool({ name: 'pending', arguments: {} })
    const items1 = JSON.parse((p1.content as Array<{ text: string }>)[0]!.text).items
    expect(items1).toHaveLength(1)
    expect(items1[0]).toEqual({ id, kind: 'question', title: 'flags or branch?' })
    // the whole card is one targeted read away
    const whole = JSON.parse(((await c1.callTool({ name: 'pending', arguments: { item_id: id } })).content as Array<{ text: string }>)[0]!.text).items[0]
    expect(whole.reply).toBeNull()
    expect(whole.options[0].label).toBe('flags')
    expect(whole.context).toMatch(/checkout revamp/)

    // human answers (viewer path)
    const reply = 'Use flags:\n\n1. Canary at 10%\n2. Watch errors\n3. Continue'
    const replyContext = 'Report:\n- latency\n- error rate'
    replyItem(openDb(dbPath), id, reply, replyContext)

    const p2 = await c1.callTool({ name: 'pending', arguments: {} })
    const items2 = JSON.parse((p2.content as Array<{ text: string }>)[0]!.text).items
    expect(items2[0].reply).toBe(reply)
    expect(items2[0].reply_context).toBe(replyContext)
    await c1.close()
    expect(listItems(openDb(dbPath))[0]!.reply_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/) // pickup stamped
  }, 20000)

  // issue #29 — the human answered in chat, so the agent records it onto the item.
  // Two real OS processes: the MCP server writes through `answer`, the viewer side
  // writes through replyItem on its own connection to the same WAL file.
  it('answer records a chat reply end-to-end, leaves pickup alone, and yields to a waiting inbox answer', async () => {
    const dbPath = join(scratchDir('mcp-answer-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)

    const { id } = await call('flag', { kind: 'question', title: 'sqlite or postgres?', ...QUESTION_SHAPE })

    // a refusal is JSON the agent can branch on, never a thrown MCP error
    expect(await call('answer', { id, text: '   ' })).toEqual({ ok: false, reason: 'empty' })

    expect(await call('answer', { id, text: 'sqlite', context: 'stay local until remote mode' }))
      .toEqual({ ok: true, response_revision: 1 })
    let item = listItems(openDb(dbPath))[0]!
    expect(item.reply).toBe('sqlite')
    expect(item.reply_context).toBe('stay local until remote mode')
    expect(item.reply_source).toBe('agent')
    expect(item.reply_seen_at).toBe(item.replied_at) // the agent authored it, so it is already read
    expect(item.status).toBe('open') // recording is not resolving

    // pending only stamps pickup when an answer is unread — it must not restamp this one
    const seenBefore = item.reply_seen_at
    const p = await call('pending', {})
    expect(p.items[0].reply).toBe('sqlite')
    expect(listItems(openDb(dbPath))[0]!.reply_seen_at).toBe(seenBefore)

    // the human then answers in the inbox instead; that outranks the chat channel
    replyItem(openDb(dbPath), id, 'no — postgres', 'we need concurrent writers', 'decline')
    const refused = await call('answer', { id, text: 'sticking with sqlite' })
    expect(refused).toEqual({
      ok: false,
      reason: 'unread_inbox_answer',
      reply: 'no — postgres',
      reply_context: 'we need concurrent writers',
      reply_kind: 'decline',
    })
    item = listItems(openDb(dbPath))[0]!
    expect(item.reply).toBe('no — postgres')
    expect(item.reply_source).toBe('inbox')

    // Resolve the response actually handled, not an older answer a sibling read.
    const current = (await call('pending', {})).items[0]
    expect(await call('resolve', { id, expected_response_revision: current.response_revision })).toEqual({ ok: true })
    await client.close()
    item = listItems(openDb(dbPath))[0]!
    expect(item.status).toBe('resolved')
    expect(item.reply).toBe('no — postgres')
  }, 20000)

  it('sessions auto-register presence; status upgrades it; done reverts; exit removes', async () => {
    const dbPath = join(scratchDir('mcp-status-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)

    // presence appears with NO tool calls at all — the session itself is the row
    const presence = openDb(dbPath)
    let live = await waitUntil(() => { const rows = listActivity(presence); return rows.length > 0 && rows }, 'the presence row')
    expect(live).toHaveLength(1)
    expect(live[0]!.idle).toBe(true)
    expect(live[0]!.agent).toBe('claude-code')
    // issue #45 — the row exists with no tool call behind it, so there is
    // nothing to claim yet. `last_call_at` IS the alive-vs-working distinction:
    // only heartbeat() writes it, and heartbeat() runs on real calls only.
    expect(live[0]!.last_call_at).toBeNull()
    // issue #197 — registration records which build this server runs: the very
    // version its initialize handshake reported (the package version), and that
    // it runs from a checkout — this one has no runtime-manifest.json.
    const handshake = client.getServerVersion()?.version
    expect(handshake).toBe(JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version)
    const build = { server_version: handshake, server_source: 'checkout' }
    expect(live[0]).toMatchObject(build)

    await client.callTool({ name: 'status', arguments: {
      doing: 'fan-out: migrating 3 modules',
      children: [{ name: 'mig-a', doing: 'store.ts', state: 'running' }, { name: 'mig-b', doing: 'viewer.ts', state: 'running' }],
    } })
    live = listActivity(openDb(dbPath))
    expect(live).toHaveLength(1) // same row, upgraded
    expect(live[0]!.idle).toBe(false)
    expect(live[0]!.doing).toBe('fan-out: migrating 3 modules')
    expect(live[0]!.children.map((c) => c.name)).toEqual(['mig-a', 'mig-b'])
    expect(live[0]!.last_call_at).not.toBeNull() // a real call — the claim is now backed by one
    expect(live[0]).toMatchObject(build)

    await client.callTool({ name: 'status', arguments: { done: true } })
    live = listActivity(openDb(dbPath))
    expect(live).toHaveLength(1) // effort over, session alive → back to idle presence
    expect(live[0]!.idle).toBe(true)
    expect(live[0]!.last_doing).toBe('fan-out: migrating 3 modules')
    expect(live[0]).toMatchObject(build)

    // A row the day-old housekeeping swept while the machine slept is recreated
    // by the session's next status call, which still says which build it runs.
    // (Fixture instrumentation: raw SQL stands in for a day of fake time that
    // cannot reach the spawned server's clock.)
    openDb(dbPath).prepare('DELETE FROM activity').run()
    await client.callTool({ name: 'status', arguments: { doing: 'back after a long sleep' } })
    live = listActivity(openDb(dbPath))
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject(build)

    await client.close()
    // process exit ends the row
    await waitUntil(() => listActivity(presence).length === 0, 'the presence row to end with the process')
    presence.close()
  }, 20000)

  // Issue #162. Closing a terminal tab or window delivers SIGHUP, and Node's default
  // disposition for it kills the process WITHOUT emitting 'exit': the session never
  // recorded its end, lingered as a ghost Live row for up to 15 minutes and left its
  // span open. The server runs directly under Node, not through the npx/tsx wrappers
  // (tsx relays only SIGINT/SIGTERM), so the signal reaches the server process exactly
  // as a terminal hangup would, and the test, not the SDK's close() fallback to
  // SIGTERM, decides how it ends.
  it.each(['SIGHUP', 'SIGTERM', 'stdin EOF'] as const)('%s ends the session: ended_at is recorded and the open span closed', async (ending) => {
    const dbPath = join(scratchDir('mcp-ending-'), 'inbox.db')
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/mcp-server.ts'], {
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    const db = openDb(dbPath)
    try {
      await client.connect(childTransport(child))
      await client.callTool({ name: 'status', arguments: { doing: 'closing the terminal' } })
      const [live] = listActivity(db)
      expect(live?.doing).toBe('closing the terminal')
      expect(listActivitySpans(db).map((span) => span.ended_at)).toEqual([null])

      if (ending === 'stdin EOF') child.stdin.end()
      else child.kill(ending)
      const exit = await exited

      const row = db.prepare(`SELECT ended_at FROM activity WHERE session = ?`).get(live!.session) as { ended_at: string | null }
      expect(row.ended_at, `server exit: ${JSON.stringify(exit)}`).not.toBeNull()
      expect(listActivity(db)).toEqual([])
      const spans = listActivitySpans(db)
      expect(spans).toHaveLength(1)
      expect(spans[0]!.session).toBe(live!.session)
      expect(spans[0]!.ended_at).not.toBeNull()
      expect(exit).toEqual({ code: 0, signal: null })
    } finally {
      await client.close()
      db.close()
    }
  }, 20000)

  // src/mcp.ts registers presence twice — on the initialize notification, and
  // again on an unconditional `setTimeout(registerPresence, 2000)` fallback. The
  // second one used to CLOBBER: a status({doing}) made in a session's first two
  // seconds was silently reverted to `open` two seconds later. Measured on this
  // machine the claim lands at ~0.6s, so a fast agent reporting its first phase
  // hit it every time — while the `status` tool description promises the opposite
  // ("just say what you are doing at your next real phase change, and it
  // re-asserts instantly").
  //
  // The fallback clock starts inside the child, after process startup and
  // buildMcpServer(), so parent-side spawn time cannot prove the claim landed in
  // its window. Instead, after the claim registerPresence is the ONLY writer left
  // in this process (no more tool calls, and the liveness interval is five minutes
  // out). Observing `updated_at` move therefore proves both that the claim preceded
  // the fallback and that the fallback actually ran after it. A post-fallback
  // claim leaves no writer, so the bounded poll times out rather than passing.
  it('a status claim made inside the 2s handshake-fallback window survives the fallback', async () => {
    const dbPath = join(scratchDir('mcp-register-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'],
      env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    try {
      await client.callTool({ name: 'status', arguments: { doing: 'planning the migration', detail: 'reading store.ts' } })

      const db = openDb(dbPath)
      const claimed = listActivity(db)[0]!
      expect(claimed.doing).toBe('planning the migration')

      const deadline = Date.now() + 5000
      let after = claimed
      while (after.updated_at <= claimed.updated_at && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        after = listActivity(db)[0]!
      }
      expect(after.updated_at > claimed.updated_at, 'the fallback registration must run after the claim for this test to mean anything').toBe(true)
      expect(after.doing).toBe('planning the migration')
      expect(after.detail).toBe('reading store.ts')
      expect(after.idle).toBe(false)
    } finally {
      await client.close()
    }
  }, 20000)

  it('board tools upsert, update a row, and archive a board', async () => {
    const dbPath = join(scratchDir('mcp-board-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)

    const up = await client.callTool({ name: 'board_upsert', arguments: {
      title: 'coverage',
      rows: [{ label: 'theme', status: 'done', note: 'both modes', context: 'landed across three PRs' }, { label: 'stems', status: 'partial' }],
    } })
    const upOut = JSON.parse((up.content as Array<{ text: string }>)[0]!.text)
    expect(upOut.rowCount).toBe(2)

    const coverage = await client.callTool({ name: 'board_get', arguments: { title: 'coverage' } })
    const coverageBoard = JSON.parse((coverage.content as Array<{ text: string }>)[0]!.text)
    await client.callTool({ name: 'board_row', arguments: {
      title: 'coverage',
      board_version: coverageBoard.revision,
      label: 'stems',
      expected_revision: coverageBoard.rows.find((row: { label: string }) => row.label === 'stems').revision,
      status: 'partial',
      context: 'the long story',
    } })
    await client.close()

    const db = openDb(dbPath)
    const board = listBoards(db)[0]!
    expect(board.title).toBe('coverage')
    expect(board.rows.find((r) => r.label === 'theme')!.context).toBe('landed across three PRs')
    expect(board.rows.find((r) => r.label === 'stems')!.status).toBe('partial')
    expect(board.rows.find((r) => r.label === 'stems')!.context).toBe('the long story')

    // archive via a second short-lived client (same db path)
    const t2 = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c2 = new Client({ name: 'claude-code', version: '1.0.0' })
    await c2.connect(t2)
    const arch = await c2.callTool({
      name: 'board_archive',
      arguments: { title: 'coverage', board_version: board.revision },
    })
    expect(JSON.parse((arch.content as Array<{ text: string }>)[0]!.text).ok).toBe(true)
    await c2.close()

    expect(listBoards(openDb(dbPath))).toHaveLength(0) // archived → not in active list
  }, 20000)

  it('board_get reads a board back including a human annotation', async () => {
    const dbPath = join(scratchDir('mcp-get-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const c1 = await conn()
    await c1.callTool({ name: 'board_upsert', arguments: { title: 'cov', rows: [{ label: 'x', status: 'missing' }] } })
    await c1.close()

    // Read the stored project (inference-derived), then annotate the row via the store (viewer path)
    const project = listBoards(openDb(dbPath))[0]!.project
    const rowId = getBoard(openDb(dbPath), project, 'cov')!.rows[0]!.id
    annotateBoardRow(openDb(dbPath), rowId, 'human note')

    const c2 = await conn()
    const got = await c2.callTool({ name: 'board_get', arguments: { title: 'cov' } })
    const board = JSON.parse((got.content as Array<{ text: string }>)[0]!.text)
    expect(board.rows[0].annotation).toBe('human note')
    expect(board.rows[0].annotation_unseen).toBe(true) // first read since the annotation

    // reading delivers the annotations in THAT payload, so a second read sees nothing new
    const again = await c2.callTool({ name: 'board_get', arguments: { title: 'cov' } })
    await c2.close()
    const board2 = JSON.parse((again.content as Array<{ text: string }>)[0]!.text)
    expect(board2.rows[0].annotation_unseen).toBe(false)
  }, 20000)

  // A TRADE TAKEN ON PURPOSE (#37), and one that F1 shrank to almost nothing.
  // board_get with no title returns every active board in the project, so one
  // incidental call ATTRIBUTES every annotation in the project to that reader.
  // That is TRUE — the payload genuinely contained them — and for a BLOCKED row
  // it now costs nothing at all: the queue is gated on the acknowledgement, so
  // the note keeps being handed to every polling session regardless. All the
  // incidental call can do is name the first reader. Exempting the title-less
  // form would be a third mark-seen rule nobody would remember.
  it('board_get with no title delivers every annotation in the project, and says so honestly', async () => {
    const dbPath = join(scratchDir('mcp-getall-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const c1 = await conn()
    await c1.callTool({ name: 'board_upsert', arguments: { title: 'one', rows: [blockedRow('a')] } })
    await c1.callTool({ name: 'board_upsert', arguments: { title: 'two', rows: [blockedRow('b')] } })
    await c1.close()

    const store = openDb(dbPath)
    const project = listBoards(store)[0]!.project
    for (const b of listBoards(store)) annotateBoardRow(store, b.rows[0]!.id, `note for ${b.title}`)
    expect(listPendingRows(store, project)).toHaveLength(2)

    const c2 = await conn()
    const got = await c2.callTool({ name: 'board_get', arguments: {} })
    const { boards } = JSON.parse((got.content as Array<{ text: string }>)[0]!.text)
    // the payload it hands over still reports them as new to this reader
    expect(boards.flatMap((b: { rows: { annotation_unseen: boolean }[] }) => b.rows).every((r: { annotation_unseen: boolean }) => r.annotation_unseen)).toBe(true)
    await c2.close()

    // …and afterwards every row is attributed to it, because it genuinely read them
    for (const b of listBoards(openDb(dbPath))) {
      // delivery ≠ acknowledgement: every row is still blocked and still the
      // human's evidence that nothing has happened yet
      expect(b.rows[0]!.status).toBe('blocked')
      expect(b.rows[0]!.annotation_seen_by).toBe('claude-code')
      expect(b.rows[0]!.annotation_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    }
    // …and it consumed NOTHING: an unrelated session's incidental board_get must
    // not be able to take the human's note out of anyone else's pending() queue
    expect(listPendingRows(openDb(dbPath), project).map((r) => r.annotation).sort())
      .toEqual(['note for one', 'note for two'])
  }, 20000)

  // ── issue #37: the delivery path for a board-row annotation ────────────────
  // THE HEADLINE. docs/reporting-snippet.md tells every agent that polling
  // `pending()` is how the human's input reaches them. Before this, `pending`
  // was `SELECT … FROM items` and nothing else, so an agent that followed the
  // contract perfectly still never saw a board annotation — the only thing that
  // surfaced one was independently choosing to call `board_get`. Observed in the
  // wild: a "merge it" note sat unread for a day while the agent polled throughout.
  it('pending delivers a board annotation to an agent that never calls board_get (#37)', async () => {
    const dbPath = join(scratchDir('mcp-pending-rows-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const call = async (c: Client, name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)

    const c1 = await conn()
    await call(c1, 'board_upsert', {
      title: 'rollout',
      rows: [blockedRow('Merge', { note: 'ready when you are', next_step: 'Approve the merge.' })],
    })

    // nothing from the human yet
    expect((await call(c1, 'pending', {})).rows).toEqual([])

    // the human annotates from the VIEWER — a different process, the store path
    const project = listBoards(openDb(dbPath))[0]!.project
    const rowId = getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.id
    const annotation = 'Merge with safeguards:\n\n- keep rollback ready\n- pause on errors'
    annotateBoardRow(openDb(dbPath), rowId, annotation)

    // the same session polls pending() — and only pending() — and receives it
    const delivered = (await call(c1, 'pending', {})).rows
    expect(delivered).toHaveLength(1)
    expect(delivered[0].annotation).toBe(annotation)
    expect(delivered[0].board_title).toBe('rollout')
    expect(delivered[0].label).toBe('Merge')
    expect(delivered[0].note).toBe('ready when you are')

    // …and it is stamped, so the human's card can say who has it
    const row = getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!
    expect(row.annotation_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(row.annotation_seen_by).toBe('claude-code')
    // DELIVERY IS NOT ACKNOWLEDGEMENT: the row stays blocked until the agent
    // flips its status, so the human keeps seeing it until something happened.
    expect(row.status).toBe('blocked')

    // …and so does the AGENT. A second poll re-hands it, labelled as already
    // delivered rather than as fresh news, until the agent acknowledges it.
    const again = (await call(c1, 'pending', {})).rows
    expect(again).toHaveLength(1)
    expect(again[0].annotation).toBe(annotation)
    expect(again[0]).not.toHaveProperty('annotation_seen_at')

    // the status flip IS the acknowledgement, and it is the only thing that stops it
    const activeBoard = getBoard(openDb(dbPath), project, 'rollout')!
    await call(c1, 'board_row', {
      title: 'rollout',
      board_version: activeBoard.revision,
      label: 'Merge',
      expected_revision: row.revision,
      status: 'partial',
    })
    expect((await call(c1, 'pending', {})).rows).toEqual([])
    await c1.close()
  }, 20000)

  // F1 — THE FAN-OUT HOLE, the reason the above is at-least-once. The queue used
  // to be gated on `annotation_seen_at`, so the note went to exactly ONE poll from
  // ONE session. This repo fans out subagents constantly: the subagent's routine
  // poll ate the answer, the MANAGER that raised the row never got it, and the
  // human's screen then read "delivered to claude-code" — the exact signal that
  // tells them to stop chasing it. Two real server processes, one project.
  it('a sibling session’s poll cannot eat the answer the manager is waiting for (#37 F1)', async () => {
    const dbPath = join(scratchDir('mcp-fanout-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const call = async (c: Client, name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)

    const manager = await conn()
    await call(manager, 'board_upsert', { title: 'rollout', rows: [blockedRow('Merge'), { label: 'QA', status: 'partial' }] })
    const subagent = await conn()

    // the human answers from the VIEWER — a third process
    const project = listBoards(openDb(dbPath))[0]!.project
    const rowId = getBoard(openDb(dbPath), project, 'rollout')!.rows.find((r) => r.label === 'Merge')!.id
    annotateBoardRow(openDb(dbPath), rowId, 'merge it')

    // the subagent happens to poll first
    expect((await call(subagent, 'pending', {})).rows.map((r: { annotation: string }) => r.annotation)).toEqual(['merge it'])
    // …and the manager — the session that RAISED the row — still gets it
    const managerRows = (await call(manager, 'pending', {})).rows
    expect(managerRows.map((r: { annotation: string }) => r.annotation)).toEqual(['merge it'])

    // the human's screen is telling the truth the whole time: still blocked,
    // attributed to the first reader, nobody has acknowledged it
    const row = getBoard(openDb(dbPath), project, 'rollout')!.rows.find((r) => r.label === 'Merge')!
    expect(row.status).toBe('blocked')
    expect(row.annotation_seen_by).toBe('claude-code')

    await manager.close()
    await subagent.close()
  }, 20000)

  // F2 — pending()'s CAS filter, pinned at the MCP level. The store's version pin
  // is covered; mcp.ts CONSUMING that boolean was not, so
  // `.filter((r) => { markAnnotationDelivered(...); return true })` passed the whole
  // suite — and that mutant hands the agent text the human has already replaced.
  //
  // The interleave is real (the viewer writes from its own OS process, between the
  // handler's SELECT and its stamp) but unschedulable from outside. A TRIGGER on the
  // shared db file is a deterministic stand-in for the human's hand: it fires inside
  // the handler, on the first row's stamp, and rewrites the SECOND row exactly as a
  // change of mind would. Raw SQL is allowed here for the same reason store.test.ts
  // allows it — a test constructing a moment production cannot otherwise schedule.
  it('pending never hands over an annotation the human replaced mid-poll (#37 F2)', async () => {
    const dbPath = join(scratchDir('mcp-midpoll-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const call = async (c: Client, name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)

    const c1 = await conn()
    await call(c1, 'board_upsert', { title: 'rollout', rows: [blockedRow('first'), blockedRow('second')] })

    const store = openDb(dbPath)
    const project = listBoards(store)[0]!.project
    const rows = getBoard(store, project, 'rollout')!.rows
    annotateBoardRow(store, rows.find((r) => r.label === 'first')!.id, 'ship it')
    annotateBoardRow(store, rows.find((r) => r.label === 'second')!.id, 'wait for CI')

    // installed AFTER both annotations so it fires only from inside the handler
    store.exec(`
      CREATE TRIGGER human_changes_mind AFTER UPDATE OF annotation_seen_at ON board_rows
      WHEN NEW.label = 'first'
      BEGIN
        UPDATE board_rows
           SET annotation = 'actually — do NOT merge', annotated_at = '2099-01-01T00:00:00.000Z',
               annotation_seen_at = NULL, annotation_seen_by = NULL
         WHERE label = 'second';
      END;`)

    const delivered = (await call(c1, 'pending', {})).rows as Array<{ label: string; annotation: string }>
    expect(delivered.map((r) => r.label), 'the row rewritten under the reader must be dropped').toEqual(['first'])
    expect(JSON.stringify(delivered)).not.toContain('wait for CI')

    // and it is NOT lost: the newest text is still queued, undelivered, for the next poll
    store.exec(`DROP TRIGGER human_changes_mind`)
    const next = (await call(c1, 'pending', {})).rows as Array<{ label: string; annotation: string }>
    expect(next.find((r) => r.label === 'second')?.annotation).toBe('actually — do NOT merge')
    await c1.close()
  }, 20000)

  // ── issue #42: the payload the AGENT pays for ──────────────────────────────
  // `context` is written for the HUMAN (collapsed dropdown, "length is fine"),
  // and every agent read used to carry all of it: ~11,500 tokens for one
  // project's `board_get()`, ~7,050 of it context. These pin the shape at the
  // MCP boundary — the store still returns whole rows, and the viewer still
  // gets them (test/viewer.test.ts).
  it('board_get omits row context by default, returns it with full: true, and summarises with no title (#42)', async () => {
    const dbPath = join(scratchDir('mcp-shape-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const call = async (c: Client, name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const LONG = 'the backstory the human reads in the collapsed dropdown. '.repeat(10)

    const c1 = await conn()
    await call(c1, 'board_upsert', { title: 'rollout', rows: [
      blockedRow('Merge', { note: 'ready when you are', next_step: 'Approve the merge.', context: LONG }),
      { label: 'QA', status: 'tracked' },
    ] })
    const project = listBoards(openDb(dbPath))[0]!.project
    annotateBoardRow(openDb(dbPath), getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.id, 'merge it')

    // default: the size, not the text — and the human's note in full
    const trimmed = await call(c1, 'board_get', { title: 'rollout' })
    expect(trimmed.rows[0].context).toBeUndefined()
    expect(trimmed.rows[0].context_chars).toBe(LONG.length)
    expect(trimmed.rows[0].note).toBe('ready when you are')
    expect(trimmed.rows[0].annotation).toBe('merge it')
    expect(trimmed.rows[1].context_chars).toBeUndefined() // no context → no field at all

    // the escape hatch
    const full = await call(c1, 'board_get', { title: 'rollout', full: true })
    expect(full.rows[0].context).toBe(LONG)
    expect(full.rows[0].annotation).toBe('merge it')

    // no title = a summary: titles, labels, statuses, notes, annotations. No context.
    const all = await call(c1, 'board_get', {})
    expect(all.boards[0].title).toBe('rollout')
    expect(all.boards[0].rows.map((r: { label: string }) => r.label)).toEqual(['Merge', 'QA'])
    expect(all.boards[0].rows[0].note).toBe('ready when you are')
    expect(all.boards[0].rows[0].annotation).toBe('merge it')
    expect(all.boards[0].rows[0].context_chars).toBe(LONG.length)
    expect(JSON.stringify(all)).not.toContain('collapsed dropdown')

    // full without a title is refused rather than silently ignored — naming a board buys the rows
    const refused = await call(c1, 'board_get', { full: true })
    expect(refused.full_requires_title).toBe(true)
    expect(JSON.stringify(refused)).not.toContain('collapsed dropdown')
    await c1.close()
  }, 20000)

  // #37 made a blocked annotated row re-ship on EVERY poll — with its whole
  // context each time. The human's words must keep coming back; the agent's own
  // backstory must not.
  it('the lean poll hands no context and records none; a full read hands it, then item reads only its size (#42)', async () => {
    const dbPath = join(scratchDir('mcp-once-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const ROW_CTX = 'why this row is blocked, at the length agents are told to write. '.repeat(8)
    const ITEM_CTX = 'the background a human returning cold would need. '.repeat(8)

    await call('board_upsert', { title: 'rollout', rows: [blockedRow('Merge', { context: ROW_CTX })] })
    await call('flag', { kind: 'question', title: 'flags or branch?', ...QUESTION_SHAPE, context: ITEM_CTX })
    const project = listBoards(openDb(dbPath))[0]!.project
    annotateBoardRow(openDb(dbPath), getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.id, 'merge it')

    // every lean poll: the human's annotation, never the backstory or its size
    for (const _ of [1, 2, 3]) {
      const lean = await call('pending', {})
      expect(lean.rows[0].annotation).toBe('merge it')     // #37 at-least-once, untouched
      expect(lean.rows[0].note).toBeDefined()
      expect(lean.rows[0]).not.toHaveProperty('context')
      expect(lean.rows[0]).not.toHaveProperty('context_chars')
      expect(lean.items[0]).not.toHaveProperty('context')
      expect(lean.items[0]).not.toHaveProperty('context_chars')
    }

    // none of them handed the context over, so the first item read still carries it, and the next only its size
    const itemId = (await call('pending', {})).items[0].id
    expect((await call('pending', { item_id: itemId })).items[0].context).toBe(ITEM_CTX)
    expect((await call('pending', { item_id: itemId })).items[0].context_chars).toBe(ITEM_CTX.length)
    expect((await call('pending', { full: true })).rows[0].context).toBe(ROW_CTX)

    // delivery semantics are untouched: still blocked, still stamped once
    const row = getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!
    expect(row.status).toBe('blocked')
    expect(row.annotation_seen_by).toBe('claude-code')
    await c1.close()
  }, 20000)

  // THE STARVATION GUARD, for the case a ledger CAN cover: two CLIs, two server
  // processes. The delivery stamp is per-ROW and `annotation_seen_by` is a CLIENT
  // NAME, not a session id — so "already delivered" says nothing about whether
  // THIS agent has ever seen the text. Deciding first-delivery from the stamp
  // would hand a context-less payload to the agent that raised the row because
  // someone else polled first: #37's fan-out hole, one level down.
  //
  // The case it CANNOT cover is a subagent, whose calls are served by its
  // parent's process and therefore its parent's ledger — see the recovery test
  // below, which is why that case is survivable rather than solved.
  it('an agent in a separate process gets the context on ITS first poll, however often others polled (#42)', async () => {
    const dbPath = join(scratchDir('mcp-sibling-'), 'inbox.db')
    const conn = async () => {
      const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const c = new Client({ name: 'claude-code', version: '1.0.0' }); await c.connect(t); return c
    }
    const call = async (c: Client, name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const ROW_CTX = 'the backstory the manager needs to act on this row. '.repeat(8)

    const manager = await conn()
    await call(manager, 'board_upsert', { title: 'rollout', rows: [blockedRow('Merge', { context: ROW_CTX })] })
    const project = listBoards(openDb(dbPath))[0]!.project
    annotateBoardRow(openDb(dbPath), getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.id, 'merge it')

    // a subagent — same client NAME, different process — polls twice and drains its own first delivery
    const subagent = await conn()
    expect((await call(subagent, 'pending', {})).rows[0]).not.toHaveProperty('context')
    expect((await call(subagent, 'pending', {})).rows[0]).not.toHaveProperty('context')
    expect((await call(subagent, 'pending', { full: true })).rows[0].context).toBe(ROW_CTX)

    // the manager has still never seen it, and the row is stamped delivered — it gets it anyway
    expect(getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.annotation_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    const managerRows = (await call(manager, 'pending', {})).rows
    expect(managerRows[0].annotation).toBe('merge it')
    expect(managerRows[0]).not.toHaveProperty('context')
    expect((await call(manager, 'pending', { full: true })).rows[0].context).toBe(ROW_CTX)

    await manager.close()
    await subagent.close()
  }, 25000)

  // #42 meets #37 F2. pending() DROPS a row the human rewrote between the read
  // and the stamp — the newer text stays queued for the next poll. Shaping runs
  // AFTER that filter for a reason: record a dropped row as "context delivered"
  // and the agent gets the human's new note next poll with the backstory it was
  // never actually handed. Same trigger technique as F2 — a deterministic stand-in
  // for the human's hand, firing from inside the handler.
  it('a row dropped mid-poll is withheld, and its newer text arrives on the next poll (#42)', async () => {
    const dbPath = join(scratchDir('mcp-cas-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const CTX = 'the backstory for the row the human changed their mind about. '.repeat(8)

    await call('board_upsert', { title: 'rollout', rows: [
      blockedRow('first'), blockedRow('second', { context: CTX }),
    ] })
    const store = openDb(dbPath)
    const project = listBoards(store)[0]!.project
    const rows = getBoard(store, project, 'rollout')!.rows
    annotateBoardRow(store, rows.find((r) => r.label === 'first')!.id, 'ship it')
    annotateBoardRow(store, rows.find((r) => r.label === 'second')!.id, 'wait for CI')
    store.exec(`
      CREATE TRIGGER human_changes_mind AFTER UPDATE OF annotation_seen_at ON board_rows
      WHEN NEW.label = 'first'
      BEGIN
        UPDATE board_rows
           SET annotation = 'actually — do NOT merge', annotated_at = '2099-01-01T00:00:00.000Z',
               annotation_seen_at = NULL, annotation_seen_by = NULL
         WHERE label = 'second';
      END;`)

    const dropped = (await call('pending', {})).rows as Array<{ label: string }>
    expect(dropped.map((r) => r.label)).toEqual(['first'])

    store.exec(`DROP TRIGGER human_changes_mind`)
    const next = (await call('pending', {})).rows as Array<{ label: string; annotation: string }>
    expect(next.find((r) => r.label === 'second')!.annotation).toBe('actually — do NOT merge')

    await c1.close()
  }, 20000)

  // THE CASE NO LEDGER CAN GET RIGHT, and the reason it does not have to.
  // A Claude Code subagent does NOT get its own MCP server: its calls are served
  // by the parent CLI's long-lived process, so a manager and its subagents share
  // ONE ledger and the first of them to poll consumes the delivery — everyone
  // else is handed `context_chars` for text they have never seen. MCP exposes no
  // subagent identity to key on, so the loss is made RECOVERABLE instead of
  // prevented: asking is always allowed and always answered, for rows AND for
  // items, which is the only read path an item has. One process = one client
  // here, exactly the fan-out's sharing.
  it('pending({full:true}) recovers context another caller in the same process already drained (#42)', async () => {
    const dbPath = join(scratchDir('mcp-recover-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const ROW_CTX = 'why this row is blocked, at the length agents are told to write. '.repeat(8)
    const ITEM_CTX = 'the background a human returning cold would need. '.repeat(8)

    await call('board_upsert', { title: 'rollout', rows: [blockedRow('Merge', { context: ROW_CTX })] })
    await call('flag', { kind: 'question', title: 'flags or branch?', ...QUESTION_SHAPE, context: ITEM_CTX })
    const project = listBoards(openDb(dbPath))[0]!.project
    annotateBoardRow(openDb(dbPath), getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.id, 'merge it')

    // lean polls hand over no context and record none
    await call('pending', {})
    const lean = await call('pending', {})
    expect(lean.rows[0]).not.toHaveProperty('context')
    expect(lean.items[0]).not.toHaveProperty('context')
    // whoever read the item first drained its delivery; the next caller sees only its size
    await call('pending', { item_id: lean.items[0].id })
    expect((await call('pending', { item_id: lean.items[0].id })).items[0].context).toBeUndefined()

    // …and can always get them back, as often as it needs to
    for (const _ of [1, 2]) {
      const recovered = await call('pending', { full: true })
      expect(recovered.rows[0].context).toBe(ROW_CTX)
      expect(recovered.items[0].context).toBe(ITEM_CTX)
      expect(recovered.rows[0].annotation).toBe('merge it') // the human's words, as always
    }

    // a full delivery is still a delivery — the next item read stays cheap
    const after = await call('pending', { item_id: lean.items[0].id })
    expect(after.items[0].context).toBeUndefined()
    expect(after.items[0].context_chars).toBe(ITEM_CTX.length)
    await c1.close()
  }, 20000)

  // An escape hatch an agent cannot find is not an escape hatch. These are the
  // words the model actually reads before it calls anything, so they are pinned:
  // the hatch, on both tools, and how to CLEAR a context now that omitting it
  // keeps the stored text.
  it('the payload contract is discoverable at the call site — the tool definitions say it (#42)', async () => {
    const dbPath = join(scratchDir('mcp-desc-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const tools = new Map((await c1.listTools()).tools.map((x) => [x.name, x]))

    const pending = tools.get('pending')!
    expect(pending.description).toContain('pending({full:true})')
    expect(pending.description).toContain('board_get({title, full:true})')
    expect(pending.inputSchema.properties).toHaveProperty('full') // and the hatch is actually callable
    // it must not promise a per-session guarantee it cannot keep
    expect(pending.description).toContain('per SERVER PROCESS')
    expect(pending.description).toMatch(/UTF-16 code units/)

    const status = tools.get('status')!
    expect(status.description).toContain('after ~30 minutes with no MCP calls')
    expect(status.description).toMatch(/lists a child that is not finished.*holds for at most 3 hours/)
    expect(status.description).toContain('send done:true')
    expect(status.description).not.toContain('never outlive')

    const flag = tools.get('flag')!
    // #638: the watch launch words are Copilot's and OpenCode's; a Claude Code client is not sent them
    expect(flag.description).not.toContain('watch')
    expect(flag.description).not.toMatch(/detached.*background/i)
    expect(flag.description).toMatch(/TL;DR/)
    expect(flag.description).toMatch(/next_step/)
    const flagSchema = flag.inputSchema as unknown as {
      required?: string[]
      properties: Record<string, { description?: string }>
    }
    expect(flagSchema.required).toEqual(expect.arrayContaining(['detail', 'next_step']))
    expect(flagSchema.properties['detail']?.description).toMatch(/TL;DR/)
    expect(flagSchema.properties['detail']?.description).toMatch(/plain language/)
    expect(flagSchema.properties['detail']?.description).toMatch(/commit hashes.*context/)
    expect(flagSchema.properties['next_step']?.description).toMatch(/ONE concrete action/)
    expect(pending.inputSchema.properties).toHaveProperty('project')
    expect(pending.description).not.toContain('message_watch')
    expect(status.description).not.toContain('message_watch')
    expect(tools.get('board_get')!.inputSchema.properties).not.toHaveProperty('watch')
    for (const name of ['board_upsert', 'board_row', 'board_advance']) {
      expect(tools.get(name)!.description).not.toMatch(/watch/)
      expect(tools.get(name)!.description).not.toMatch(/Copilot/)
    }

    expect(tools.get('board_get')!.description).toContain('full: true')
    expect(tools.get('board_get')!.description).toMatch(/UTF-16 code units/)
    // the write side: omission keeps, '' clears
    expect(tools.get('board_upsert')!.description).toMatch(/context:""/)
    await c1.close()

    // the hosts that launch watchers find the launch steps where they call
    for (const name of ['copilot', 'opencode']) {
      const transport = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
      const client = new Client({ name, version: '1.0.0' }); await client.connect(transport)
      const hosted = new Map((await client.listTools()).tools.map((x) => [x.name, x]))
      const hostFlag = hosted.get('flag')!.description
      expect(hostFlag, name).toContain('watch')
      expect(hostFlag, name).toMatch(/detached.*background/i)
      expect(hostFlag, name).toMatch(/completion.*pending/i)
      expect(hosted.get('pending')!.description, name).toContain('message_watch')
      expect(hosted.get('status')!.description, name).toContain('message_watch')
      expect(hosted.get('board_get')!.inputSchema.properties, name).toHaveProperty('watch')
      for (const tool of ['board_upsert', 'board_row', 'board_advance']) {
        expect(hosted.get(tool)!.description, `${name} ${tool}`).toMatch(/watch/)
        expect(hosted.get(tool)!.description, `${name} ${tool}`).toMatch(/host|Copilot/)
      }
      await client.close()
    }
  }, 40000)

  // Issue #44 — `blocked` is the ONE row status that escalates to the human,
  // but in ordinary usage the word means "blocked BY something", so an agent
  // reaching for the obvious meaning escalates what no person can act on: a
  // real board row sat in the attention banner because a release candidate did
  // not exist yet. Nothing about the mechanism is wrong, so the fix is at the
  // call site — and in BOTH places an agent reads before writing a status: the
  // tool description, and the description on the `status` FIELD itself, which
  // is the text a model filling in an enum actually looks at.
  //
  // Asserted over a REAL tools/list rather than the source string, because that
  // is what the agent receives, and it is the only proof that the zod
  // .describe() survives into the JSON Schema — including through .optional()
  // on board_row and through the array-items wrapper on board_upsert.
  // #36 requirement 4 — the mark has to REACH the agent, through the one poll
  // they are told to make. A mark the agent cannot see is the same dead end the
  // issue is about, so this drives the real stdio server end to end.
  it('pending delivers a handled mark to an agent that never calls board_get (#36)', async () => {
    const dbPath = join(scratchDir('mcp-handled-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)

    await call('board_upsert', {
      title: 'wave 0',
      rows: [blockedRow('Paddle account', { note: '~15 min KYC', next_step: 'Complete the Paddle KYC flow.' })],
    })
    expect((await call('pending', {})).rows).toEqual([])

    // the human clicks "I've done my part" in the VIEWER — a different process
    const project = listBoards(openDb(dbPath))[0]!.project
    const rowId = getBoard(openDb(dbPath), project, 'wave 0')!.rows[0]!.id
    markRowHandled(openDb(dbPath), rowId)

    const delivered = (await call('pending', {})).rows
    expect(delivered).toHaveLength(1)
    expect(delivered[0].label).toBe('Paddle account')
    expect(delivered[0].handled_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(delivered[0].annotation, 'the human wrote no words — only the mark').toBeUndefined()

    // …and it is stamped, so the human's card can stop saying "waiting for pickup"
    const row = getBoard(openDb(dbPath), project, 'wave 0')!.rows[0]!
    expect(row.handled_seen_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(row.handled_seen_by).toBe('claude-code')
    expect(row.status, 'delivery is not acknowledgement').toBe('blocked')

    // at-least-once, exactly like an annotation: a second poll re-hands it,
    // labelled as already delivered, until the status flip acknowledges it
    const again = (await call('pending', {})).rows
    expect(again).toHaveLength(1)
    expect(again[0].handled_at).toBe(delivered[0].handled_at)

    const activeBoard = getBoard(openDb(dbPath), project, 'wave 0')!
    await call('board_row', {
      title: 'wave 0',
      board_version: activeBoard.revision,
      label: 'Paddle account',
      expected_revision: row.revision,
      status: 'done',
    })
    expect((await call('pending', {})).rows).toEqual([])
    await c1.close()
  }, 20000)

  it('board_get delivers the handled mark too, and re-blocking clears it (#36)', async () => {
    const dbPath = join(scratchDir('mcp-handled2-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)

    await call('board_upsert', { title: 'wave 0', rows: [blockedRow('Notion integration')] })
    const project = listBoards(openDb(dbPath))[0]!.project
    markRowHandled(openDb(dbPath), getBoard(openDb(dbPath), project, 'wave 0')!.rows[0]!.id)

    const read = await call('board_get', { title: 'wave 0' })
    expect(read.rows[0].handled_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(getBoard(openDb(dbPath), project, 'wave 0')!.rows[0]!.handled_seen_by).toBe('claude-code')

    // a full-table re-send that leaves the row blocked must NOT wipe the mark
    await call('board_upsert', {
      title: 'wave 0',
      board_version: read.revision,
      rows: [{
        label: 'Notion integration',
        revision: read.rows[0].revision,
        status: 'blocked',
        note: 'still waiting',
      }],
    })
    expect(getBoard(openDb(dbPath), project, 'wave 0')!.rows[0]!.handled_at).not.toBeNull()

    // acknowledging and then asking again IS a new request, and starts clean
    const refreshed = await call('board_get', { title: 'wave 0' })
    await call('board_row', {
      title: 'wave 0',
      board_version: refreshed.revision,
      label: 'Notion integration',
      expected_revision: refreshed.rows[0].revision,
      status: 'partial',
    })
    const acknowledged = await call('board_get', { title: 'wave 0' })
    await call('board_row', {
      title: 'wave 0',
      board_version: acknowledged.revision,
      label: 'Notion integration',
      expected_revision: acknowledged.rows[0].revision,
      status: 'blocked',
      note: 'The integration is ready for the live credential.',
      next_step: 'Provide the OAuth client secret.',
      action_owner: 'task',
      impact: 'Required to complete the live integration.',
    })
    expect(getBoard(openDb(dbPath), project, 'wave 0')!.rows[0]!.handled_at).toBeNull()
    await c1.close()
  }, 20000)

  it('the tool descriptions tell agents the mark can arrive and how to acknowledge it (#36)', async () => {
    const dbPath = join(scratchDir('mcp-handleddesc-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const tools = new Map((await c1.listTools()).tools.map((x) => [x.name, x]))

    // the poll is where the mark arrives, so that is where it must be described
    const pending = tools.get('pending')!.description ?? ''
    expect(pending).toMatch(/handled_at/)
    expect(pending, 'the acknowledgement is the status flip, not merely reading it').toMatch(/status/)

    // and the two write tools are where the acknowledgement is made
    for (const name of ['board_upsert', 'board_row']) {
      expect(tools.get(name)!.description ?? '', name).toMatch(/handled_at|did my part|I did my part/)
    }
    const rowStatusDesc = ((tools.get('board_row')!.inputSchema as unknown as { properties: Record<string, { description?: string }> })
      .properties['status']!).description ?? ''
    expect(rowStatusDesc, 'the reset rule rides on the FIELD an agent is filling in').toMatch(/NEW request|new request/)
    await c1.close()
  }, 20000)

  // #247 — a pin rides the reads an agent already makes, as a snooze does: the
  // human set the ask aside, it is still open, and nothing about it is answered.
  it('pending and board_get carry the human’s pin; a pinned row keeps arriving until its status flips (#247)', async () => {
    const dbPath = join(scratchDir('mcp-pinned-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const tools = new Map((await c1.listTools()).tools.map((x) => [x.name, x]))
    expect(tools.get('pending')!.description ?? '').toMatch(/pinned_at means they set it aside with no time/)

    const flagged = await call('flag', { kind: 'question', title: 'Which build?', ...QUESTION_SHAPE })
    await call('board_upsert', { title: 'wave 0', rows: [blockedRow('Upload'), blockedRow('Sign')] })
    expect(await call('pending', {})).toMatchObject({ rows: [], items: [{ id: flagged.id, kind: 'question', title: 'Which build?' }] })

    // the human pins both in the VIEWER — a different process
    const hub = openDb(dbPath)
    const project = listBoards(hub)[0]!.project
    const board = getBoard(hub, project, 'wave 0')!
    const upload = board.rows.find((r) => r.label === 'Upload')!
    expect(pinBoardRow(hub, upload.id, true, upload.revision, board.revision)).toBe(true)
    expect(pinItem(hub, flagged.id, true)).toBe(true)

    const first = await call('pending', {})
    expect(first.items).toEqual([expect.objectContaining({ id: flagged.id, pinned_at: expect.stringMatching(/^\d{4}-/) })])
    expect(first.rows).toEqual([expect.objectContaining({ label: 'Upload', status: 'blocked', pinned_at: expect.stringMatching(/^\d{4}-/) })])
    const again = await call('pending', {})
    expect(again.rows, 'a pin is not an acknowledgement').toEqual([expect.objectContaining({ label: 'Upload', pinned_at: first.rows[0].pinned_at })])

    const read = await call('board_get', { title: 'wave 0' })
    expect(read.rows.map((r: { label: string; pinned_at?: string }) => [r.label, r.pinned_at]))
      .toEqual([['Upload', first.rows[0].pinned_at], ['Sign', undefined]])
    const summary = await call('board_get', {})
    expect(summary.boards[0].rows[0]).toMatchObject({ label: 'Upload', pinned_at: first.rows[0].pinned_at })
    expect(summary.boards[0].rows[1]).not.toHaveProperty('pinned_at')

    // the agent's snapshot from before the pin still writes, and ends the pin
    await call('board_row', {
      title: 'wave 0', board_version: board.revision, label: 'Upload', expected_revision: upload.revision,
      status: 'done', outcome: 'Uploaded it.',
    })
    expect((await call('pending', {})).rows).toEqual([])
    expect(getBoard(openDb(dbPath), project, 'wave 0')!.rows.find((r) => r.label === 'Upload')!.pinned_at).toBeNull()
    await c1.close()
  }, 20000)

  it('the board tools say who `blocked` waits on, and carry the negative example (#44)', async () => {
    const dbPath = join(scratchDir('mcp-blocked-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const tools = new Map((await c1.listTools()).tools.map((x) => [x.name, x]))

    const flagDescription = tools.get('flag')!.description ?? ''
    expect(flagDescription).toMatch(/one ask, one surface/i)
    expect(flagDescription).toMatch(/existing board row/i)

    for (const name of ['board_upsert', 'board_row']) {
      const d = tools.get(name)!.description ?? ''
      expect(d, name).toMatch(/waiting on the HUMAN|needs the HUMAN/)
      // the half that was missing: "stuck" is not "blocked"
      expect(d, name).toMatch(/failing test/)
      expect(d, name).toMatch(/\bpartial\b/)
      expect(d, name).toMatch(/one ask, one surface/i)
      expect(d, name).toMatch(/question item/i)
    }

    interface JsonNode { enum?: string[]; description?: string; properties?: Record<string, JsonNode>; items?: JsonNode }
    const schemaOf = (name: string): JsonNode => tools.get(name)!.inputSchema as unknown as JsonNode
    const fields = [
      schemaOf('board_upsert').properties!['rows']!.items!.properties!['status']!,
      schemaOf('board_row').properties!['status']!,
    ]
    for (const f of fields) {
      // decision, pinned: option 1 only. No `needs-you` alias and no rename —
      // one stored value, the same six an existing DB already holds.
      expect(f.enum).toEqual(['done', 'partial', 'missing', 'tracked', 'na', 'blocked'])
      expect(f.description).toMatch(/HUMAN/)
      expect(f.description).toMatch(/failing test/)
      expect(f.description).toMatch(/\bpartial\b/)
      expect(f.description).toMatch(/question item/i)
    }
    const rowSchemas = [
      schemaOf('board_upsert').properties!['rows']!.items!,
      schemaOf('board_row'),
    ]
    for (const schema of rowSchemas) {
      expect(schema.properties!['note']!.description).toMatch(/TL;DR/)
      expect(schema.properties!['next_step']!.description).toMatch(/ONE concrete action/)
      expect(schema.properties!['options']!.description).toMatch(/decision/i)
    }
    await c1.close()
  }, 20000)

  it('rejects a new blocked row that has no TL;DR or concrete next step', async () => {
    const dbPath = join(scratchDir('mcp-action-shape-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)

    const missing = await c1.callTool({
      name: 'board_upsert',
      arguments: { title: 'launch', rows: [{ label: 'Recruit partners', status: 'blocked' }] },
    })
    expect(missing.isError).toBe(true)
    expect((missing.content as Array<{ text: string }>)[0]!.text).toMatch(/TL;DR.*next_step/)
    expect(listBoards(openDb(dbPath))).toEqual([])

    const valid = await c1.callTool({
      name: 'board_upsert',
      arguments: {
        title: 'launch',
        rows: [blockedRow('Recruit partners', {
          note: 'The outreach kit is ready; nothing has been sent.',
          next_step: 'Send the first three personalized messages.',
          action_owner: 'decision',
          impact: 'Starts the design-partner evidence loop.',
          options: [
            { label: 'Start today', recommended: true },
            { label: 'Hold' },
          ],
        })],
      },
    })
    expect(valid.isError).not.toBe(true)
    const project = listBoards(openDb(dbPath))[0]!.project
    expect(getBoard(openDb(dbPath), project, 'launch')!.rows[0]!.options?.map((option) => option.label))
      .toEqual(['Start today', 'Hold'])
    await c1.close()
  }, 20000)

  // THE DOCUMENTED FLOW, end to end. board_get says "re-read a board before
  // updating it", board_upsert says "re-send the whole table", and the reporting
  // snippet tells agents to call board_get before updating a board. Since #42 the
  // payload an agent re-sends carries `context_chars`, not `context` — so this
  // exact loop is where a wiped board would come from.
  it('board_get → board_upsert keeps every row’s context (#42)', async () => {
    const dbPath = join(scratchDir('mcp-rmw-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
    const CTX = 'the backstory the human reads in the collapsed dropdown. '.repeat(10)

    await call('board_upsert', { title: 'rollout', rows: [
      blockedRow('Merge', { note: 'ready when you are', next_step: 'Approve the merge.', context: CTX }),
      { label: 'QA', status: 'tracked' },
    ] })
    const project = listBoards(openDb(dbPath))[0]!.project
    annotateBoardRow(openDb(dbPath), getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.id, 'merge it')

    // re-read, flip a status, re-send EXACTLY what the read handed back
    const read = await call('board_get', { title: 'rollout' })
    expect(read.rows[0].context).toBeUndefined() // the read genuinely cannot give it back
    const rows = (read.rows as Array<{ label: string; status: string; note: string; revision: number; context?: string }>).map((r) => ({
      label: r.label,
      revision: r.revision,
      status: r.label === 'QA' ? 'done' : r.status,
      note: r.note,
      context: r.context,
    }))
    await call('board_upsert', { title: 'rollout', board_version: read.revision, rows })

    const stored = getBoard(openDb(dbPath), project, 'rollout')!
    expect(stored.rows[0]!.context, 'the round-trip must not wipe the human-facing backstory').toBe(CTX)
    expect(stored.rows[0]!.annotation).toBe('merge it')
    expect(stored.rows.find((r) => r.label === 'QA')!.status).toBe('done') // the update still applied

    // and a deliberate erasure still works
    await call('board_upsert', { title: 'rollout', board_version: stored.revision, rows: [
      {
        label: 'Merge',
        revision: stored.rows[0]!.revision,
        status: 'blocked',
        note: 'ready when you are',
        context: '',
      },
      {
        label: 'QA',
        revision: stored.rows.find((r) => r.label === 'QA')!.revision,
        status: 'done',
      },
    ] })
    expect(getBoard(openDb(dbPath), project, 'rollout')!.rows[0]!.context).toBe('')
    await c1.close()
  }, 20000)

  it('a flagged item records the asking session, matching its live activity row', async () => {
    const dbPath = join(scratchDir('mcp-session-'), 'inbox.db')
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    // presence registers on the initialized notification
    const db = openDb(dbPath)
    await waitUntil(() => listActivity(db).length > 0, 'the presence row')

    await client.callTool({ name: 'flag', arguments: { kind: 'question', title: 'which storage?', ...QUESTION_SHAPE } })

    // read BEFORE closing — process exit ends the activity row
    const live = listActivity(db)
    expect(live).toHaveLength(1)
    const item = listItems(db).find((i) => i.title === 'which storage?')!
    expect(item.session).toBe(live[0]!.session)
    expect(item.session).toMatch(/^[0-9a-f-]{36}$/)

    await client.close()
  }, 20000)
})

// Issue #103 PR2 (§8, §10): explicit plan pins and row links, end to end over
// a real stdio round trip.
describe('plan and row issue links (#103 PR2)', () => {
  const FORMS = /owner\/name#123; #123 or 123 .*https:\/\/github\.com\/owner\/name\/issues\/123; or "" to clear/
  const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content)[0]!.text
  const serve = async (env: Record<string, string>, cwd?: string) => {
    const t = new StdioClientTransport({
      command: join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
      args: [join(REPO_ROOT, 'src', 'mcp-server.ts')],
      ...(cwd ? { cwd } : {}),
      env: { ...process.env, ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
    const c = new Client({ name: 'claude-code', version: '1.0.0' })
    await c.connect(t)
    return c
  }
  const call = async (c: Client, name: string, args: Record<string, unknown>) => {
    const res = await c.callTool({ name, arguments: args })
    if (res.isError) throw new Error(text(res))
    return JSON.parse(text(res))
  }

  it('normalizes every accepted form, refuses everything else with the forms listed, keeps on omission and clears on ""', async () => {
    const dbPath = join(scratchDir('mcp-issue-links-'), 'inbox.db')
    const c = await serve({ AGENT_INBOX_DB: dbPath }, scratchDir('mcp-issue-cwd-'))
    await call(c, 'register', { project: 'p', repo: 'Me/Work' })
    await call(c, 'board_upsert', {
      title: 'AHP', issue: 'Shariqh/Agent-Inbox#117',
      rows: [
        { label: 'hash', status: 'tracked', issue: '#12' },
        { label: 'bare', status: 'tracked', issue: ' 13 ' },
        { label: 'url', status: 'tracked', issue: 'https://github.com/A/B/issues/14' },
        { label: 'url-slash', status: 'tracked', issue: 'HTTPS://GitHub.com/a/b.js/issues/15/' },
        { label: 'none', status: 'tracked' },
      ],
    })
    let board = await call(c, 'board_get', { title: 'AHP' })
    const issues = () => Object.fromEntries(board.rows.map((r: { label: string; issue?: string }) => [r.label, r.issue]))
    expect(board.issue).toBe('shariqh/agent-inbox#117')
    expect(issues()).toEqual({ hash: 'me/work#12', bare: 'me/work#13', url: 'a/b#14', 'url-slash': 'a/b.js#15', none: undefined })
    expect(JSON.stringify(board)).not.toMatch(/issue_pin_repo|issue_repo|issue_rel/)

    await call(c, 'board_row', { title: 'AHP', board_version: board.revision, label: 'none', expected_revision: 1, issue: 'c/d#2147483647' })
    board = await call(c, 'board_get', { title: 'AHP' })
    expect(issues().none).toBe('c/d#2147483647')

    // every refusal names the accepted forms and writes nothing
    const before = board.revision
    for (const bad of ['a/b', '#0', '012', 'abc', 'a/b#', 'a/..#1', '../x#1', 'a b/c#1', '#2147483648', '   ', 'a/b#1 extra',
      'https://gitlab.com/a/b/issues/1', 'https://github.com/a/b/pull/1', 'http://github.com/a/b/issues/1', 'https://github.com/a/b/issues/1#c']) {
      const viaRow = await c.callTool({ name: 'board_row', arguments: { title: 'AHP', board_version: before, label: 'none', expected_revision: 2, issue: bad } })
      expect(viaRow.isError, bad).toBe(true)
      expect(text(viaRow), bad).toMatch(FORMS)
      const viaPin = await c.callTool({ name: 'board_upsert', arguments: { title: 'AHP', board_version: before, issue: bad, rows: [] } })
      expect(viaPin.isError, bad).toBe(true)
      expect(text(viaPin), bad).toMatch(FORMS)
    }
    board = await call(c, 'board_get', { title: 'AHP' })
    expect(board.revision).toBe(before)
    expect(board.rows).toHaveLength(5)

    // a full re-send of what board_get returned, minus issue, keeps every link
    const resend = (rows: Array<Record<string, unknown>>) => rows.map(({ label, status, revision }) => ({ label, status, revision }))
    await call(c, 'board_upsert', { title: 'AHP', board_version: board.revision, rows: resend(board.rows) })
    const kept = await call(c, 'board_get', { title: 'AHP' })
    expect(kept.revision).toBe(board.revision)
    expect(kept.issue).toBe('shariqh/agent-inbox#117')
    board = kept
    expect(issues().hash).toBe('me/work#12')

    // the documented flow: board_get → board_upsert with the echoed issue strings is a no-op
    await call(c, 'board_upsert', {
      title: 'AHP', board_version: board.revision, issue: board.issue,
      rows: board.rows.map(({ label, status, revision, issue }: Record<string, unknown>) => ({ label, status, revision, ...(issue ? { issue } : {}) })),
    })
    expect((await call(c, 'board_get', { title: 'AHP' })).revision).toBe(board.revision)

    // "" clears the pin and a row link
    const hash = board.rows.find((r: { label: string }) => r.label === 'hash')
    await call(c, 'board_upsert', {
      title: 'AHP', board_version: board.revision, issue: '',
      rows: resend(board.rows).map((r) => (r.label === 'hash' ? { ...r, issue: '' } : r)),
    })
    board = await call(c, 'board_get', { title: 'AHP' })
    expect(board).not.toHaveProperty('issue')
    expect(issues().hash).toBeUndefined()
    expect(board.rows.find((r: { label: string }) => r.label === 'hash').revision).toBe(hash.revision + 1)
    await call(c, 'board_row', { title: 'AHP', board_version: board.revision, label: 'bare', expected_revision: 1, issue: '' })
    board = await call(c, 'board_get', { title: 'AHP' })
    expect(issues().bare).toBeUndefined()
    await c.close()
  }, 30000)

  it('refuses #N and N when the session has no repository', async () => {
    const dbPath = join(scratchDir('mcp-issue-norepo-'), 'inbox.db')
    const c = await serve({ AGENT_INBOX_DB: dbPath }, scratchDir('mcp-issue-norepo-cwd-'))
    expect((await call(c, 'whoami', {})).repo).toBeNull()
    for (const bad of ['#5', '5']) {
      const res = await c.callTool({ name: 'board_upsert', arguments: { title: 'T', rows: [{ label: 'a', status: 'tracked', issue: bad }] } })
      expect(res.isError, bad).toBe(true)
      expect(text(res), bad).toMatch(/no GitHub repository/)
      expect(text(res), bad).toMatch(FORMS)
    }
    expect(listBoards(openDb(dbPath))).toEqual([])
    // a qualified form needs no session repository
    await call(c, 'board_upsert', { title: 'T', rows: [{ label: 'a', status: 'tracked', issue: 'o/r#5' }] })
    expect((await call(c, 'board_get', { title: 'T' })).rows[0].issue).toBe('o/r#5')
    await c.close()
  }, 20000)

  it('board_advance and a move into blocked keep the link', async () => {
    const dbPath = join(scratchDir('mcp-issue-advance-'), 'inbox.db')
    const c = await serve({ AGENT_INBOX_DB: dbPath }, scratchDir('mcp-issue-advance-cwd-'))
    await call(c, 'board_upsert', { title: 'T', rows: [{ label: 'a', status: 'tracked', issue: 'o/r#5' }] })
    let board = await call(c, 'board_get', { title: 'T' })
    await call(c, 'board_upsert', { title: 'T', board_version: board.revision, rows: [blockedRow('a', { revision: board.rows[0].revision })] })
    board = await call(c, 'board_get', { title: 'T' })
    expect(board.rows[0]).toMatchObject({ status: 'blocked', action_version: 2, issue: 'o/r#5' })
    await call(c, 'board_advance', {
      title: 'T', label: 'a', board_version: board.revision, expected_revision: board.rows[0].revision,
      note: 'Next step.', next_step: 'Do it.', action_owner: 'task', impact: 'Moves on.',
    })
    board = await call(c, 'board_get', { title: 'T' })
    expect(board.rows[0]).toMatchObject({ status: 'blocked', action_version: 3, issue: 'o/r#5' })
    await c.close()
  }, 20000)

  it('a titled board_get adds issue_rel from the cache; pending() and the title-less summary stay byte-identical', async () => {
    const dbPath = join(scratchDir('mcp-issue-rel-'), 'inbox.db')
    const c = await serve({ AGENT_INBOX_DB: dbPath }, scratchDir('mcp-issue-rel-cwd-'))
    await call(c, 'board_upsert', { title: 'T', rows: [blockedRow('a'), { label: 'b', status: 'partial' }] })
    const hub = openDb(dbPath)
    const stored = listBoards(hub)[0]!
    annotateBoardRow(hub, stored.rows[0]!.id, 'Go ahead.')
    // the first poll stamps delivery; from then on the same rows read the same
    await call(c, 'pending', {})
    await call(c, 'board_get', {})
    const pendingBefore = text(await c.callTool({ name: 'pending', arguments: {} }))
    const summaryBefore = text(await c.callTool({ name: 'board_get', arguments: {} }))

    // link the plan and both rows WITHOUT changing their revisions, as only a
    // raw write can, so the two reads see exactly the same rows
    hub.prepare(`UPDATE boards SET issue_pin_repo = 'o/r', issue_pin_number = 1`).run()
    hub.prepare(`UPDATE board_rows SET issue_repo = 'o/r', issue_number = 2`).run()
    expect(text(await c.callTool({ name: 'pending', arguments: {} }))).toBe(pendingBefore)
    expect(text(await c.callTool({ name: 'board_get', arguments: {} }))).toBe(summaryBefore)

    // nothing cached yet: links echo, no issue_rel
    const bare = await call(c, 'board_get', { title: 'T' })
    expect(bare.issue).toBe('o/r#1')
    expect(JSON.stringify(bare)).not.toMatch(/issue_rel/)

    // the viewer's poller caches #1 (parent of #2) and #2
    const now = Date.now()
    const iso = (ms: number) => new Date(ms).toISOString()
    const node = (n: number, title: string) => ({ repo: 'o/r', number: n, title, state: 'OPEN' as const, state_reason: null })
    upsertIssueSnapshot(hub, { repo: 'o/r', number: 1, startedAt: iso(now - 60_000), snapshot: {
      v: 1, issue: node(1, 'Secret umbrella title'), ancestors: [], ancestors_end: 'top',
      hierarchy: { status: 'ok', total: 4, completed: 1, truncated: false, children: [node(2, 'Secret child title')] },
    } })
    upsertIssueSnapshot(hub, { repo: 'o/r', number: 2, startedAt: iso(now - 60 * 60_000), snapshot: {
      v: 1, issue: node(2, 'Secret child title'), ancestors: [{ ...node(1, 'Secret umbrella title'), children_total: 4, children_completed: 1 }],
      ancestors_end: 'top', hierarchy: { status: 'ok', total: 0, completed: 0, truncated: false, children: [] },
    } })
    const rel = await call(c, 'board_get', { title: 'T' })
    expect(rel.issue_rel).toEqual({ key: 'o/r#1', children: { total: 4, done: 1 }, checked_at: iso(now - 60_000), stale: false, unavailable: false })
    for (const row of rel.rows) {
      expect(row.issue_rel).toEqual({ key: 'o/r#2', parent: 'o/r#1', children: { total: 0, done: 0 }, checked_at: iso(now - 60 * 60_000), stale: true, unavailable: false })
    }
    expect(JSON.stringify(rel)).not.toMatch(/Secret/)
    // …and the polls still do not change
    expect(text(await c.callTool({ name: 'pending', arguments: {} }))).toBe(pendingBefore)
    expect(text(await c.callTool({ name: 'board_get', arguments: {} }))).toBe(summaryBefore)
    await c.close()
  }, 20000)

  it('tools/list carries the link fields, the accepted forms and the dependency sentence (§8)', async () => {
    const dbPath = join(scratchDir('mcp-issue-tools-'), 'inbox.db')
    const c = await serve({ AGENT_INBOX_DB: dbPath })
    const tools = new Map((await c.listTools()).tools.map((x) => [x.name, x]))
    const sentence = "Waiting on another GitHub issue (GitHub's 'blocked by') or on another step (`waits_on`) is tracked or partial, never blocked."
    for (const name of ['board_upsert', 'board_row', 'board_advance']) {
      expect(tools.get(name)!.description, name).toContain(sentence)
    }
    interface JsonNode { description?: string; properties?: Record<string, JsonNode>; items?: JsonNode }
    const schemaOf = (name: string): JsonNode => tools.get(name)!.inputSchema as unknown as JsonNode
    for (const status of [schemaOf('board_upsert').properties!['rows']!.items!.properties!['status']!, schemaOf('board_row').properties!['status']!]) {
      expect(status.description).toContain(sentence)
    }
    for (const field of [
      schemaOf('board_upsert').properties!['issue']!,
      schemaOf('board_upsert').properties!['rows']!.items!.properties!['issue']!,
      schemaOf('board_row').properties!['issue']!,
    ]) {
      expect(field.description).toMatch(FORMS)
      expect(field.description).toMatch(/Omitted keeps.*"" clears/)
      expect(field.description).toMatch(/board_advance and a move into blocked keep it/)
    }
    expect(schemaOf('board_advance').properties).not.toHaveProperty('issue')
    expect(tools.get('board_get')!.description).toMatch(/issue_rel/)
    await c.close()
  }, 20000)

  // Slice 2 PR B (§6.4): GitHub dependencies reach the agent as issue keys and
  // a count, read-only, and apart from the row's own waits_on step labels.
  it('a titled board_get adds issue_rel.waits_on_issues and unblocks; pending() and the title-less summary stay byte-identical', async () => {
    const dbPath = join(scratchDir('mcp-issue-deps-'), 'inbox.db')
    const c = await serve({ AGENT_INBOX_DB: dbPath }, scratchDir('mcp-issue-deps-cwd-'))
    await call(c, 'board_upsert', {
      title: 'T', issue: 'o/r#121',
      rows: [
        { label: 'Adapter', status: 'partial', issue: 'o/r#119' },
        { label: 'Import', status: 'tracked', issue: 'o/r#121', waits_on: ['Adapter'] },
      ],
    })
    await call(c, 'pending', {})
    const pendingBefore = text(await c.callTool({ name: 'pending', arguments: {} }))
    const summaryBefore = text(await c.callTool({ name: 'board_get', arguments: {} }))

    // the viewer's poller caches #121 (blocked by #119, #120 and the closed #118) and #119
    const hub = openDb(dbPath)
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    const issue = (n: number, state: 'OPEN' | 'CLOSED' = 'OPEN') =>
      ({ repo: 'o/r', number: n, title: `Secret title ${n}`, state, state_reason: state === 'CLOSED' ? 'COMPLETED' as const : null })
    const list = (issues: Array<ReturnType<typeof issue>>) =>
      ({ open: issues.filter((i) => i.state === 'OPEN').length, total: issues.length, truncated: false, list: issues })
    const cache = (n: number, blockedBy: Array<ReturnType<typeof issue>>, blocking: Array<ReturnType<typeof issue>>) =>
      upsertIssueSnapshot(hub, {
        repo: 'o/r', number: n, startedAt,
        snapshot: { v: 1, issue: issue(n), ancestors: [], ancestors_end: 'top', hierarchy: { status: 'ok', total: 0, completed: 0, truncated: false, children: [] } },
        dependencies: { status: 'ok', blocked_by: list(blockedBy), blocking: list(blocking) },
      })
    cache(121, [issue(119), issue(120), issue(118, 'CLOSED')], [])
    cache(119, [], [issue(121), issue(122)])

    const board = await call(c, 'board_get', { title: 'T' })
    const deps = { key: 'o/r#121', waits_on_issues: ['o/r#119', 'o/r#120'], unblocks: 0, stale: false, unavailable: false }
    expect(board.issue_rel).toMatchObject(deps)
    const rowOf = (label: string) => board.rows.find((r: { label: string }) => r.label === label)
    expect(rowOf('Adapter').issue_rel).toMatchObject({ key: 'o/r#119', waits_on_issues: [], unblocks: 2 })
    // the row's own step labels and GitHub's issue keys never mix
    expect(rowOf('Import')).toMatchObject({ waits_on: ['Adapter'], issue_rel: deps })
    expect(JSON.stringify(board)).not.toMatch(/Secret/)
    expect(text(await c.callTool({ name: 'pending', arguments: {} }))).toBe(pendingBefore)
    expect(text(await c.callTool({ name: 'board_get', arguments: {} }))).toBe(summaryBefore)

    const description = (await c.listTools()).tools.find((t) => t.name === 'board_get')!.description!
    expect(description).toContain('issue_rel: { key, parent?, children?: { total, done }, waits_on_issues?, unblocks?, checked_at, stale, unavailable }')
    expect(description).toContain('issue_rel.waits_on_issues holds GitHub issue keys')
    expect(description).toContain('read-only and distinct from the row’s own writable waits_on step labels')
    expect(description).toContain('never a reason to mark a row blocked')
    await c.close()
  }, 20000)
})

// Issue #103 slice 2, PR C (§4): agent-declared step dependencies, end to end
// over a real stdio round trip.
describe('step dependencies: waits_on (#103 slice 2 PR C)', () => {
  const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content)[0]!.text
  const serve = async (env: Record<string, string>) => {
    const t = new StdioClientTransport({
      command: join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
      args: [join(REPO_ROOT, 'src', 'mcp-server.ts')],
      cwd: scratchDir('mcp-waits-cwd-'),
      env: { ...process.env, ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
    const c = new Client({ name: 'claude-code', version: '1.0.0' })
    await c.connect(t)
    return c
  }
  const call = async (c: Client, name: string, args: Record<string, unknown>) => {
    const res = await c.callTool({ name, arguments: args })
    if (res.isError) throw new Error(text(res))
    return JSON.parse(text(res))
  }
  type Row = { label: string; status: string; revision: number; waits_on?: string[] }
  const waitsOf = (board: { rows: Row[] }) => Object.fromEntries(board.rows.map((r) => [r.label, r.waits_on]))
  const rowOf = (board: { rows: Row[] }, label: string) => board.rows.find((r) => r.label === label)!

  it('echoes waits_on sorted on the rows that have one; a read → re-send is a no-op, omission keeps and [] clears', async () => {
    const c = await serve({ AGENT_INBOX_DB: join(scratchDir('mcp-waits-'), 'inbox.db') })
    await call(c, 'board_upsert', {
      title: 'Release',
      rows: [
        { label: 'Build', status: 'done' },
        { label: 'Sign', status: 'partial', waits_on: ['Build'] },
        { label: 'Publish', status: 'tracked', waits_on: ['Sign', 'Build', 'Sign'] },
      ],
    })
    let board = await call(c, 'board_get', { title: 'Release' })
    expect(waitsOf(board)).toEqual({ Build: undefined, Sign: ['Build'], Publish: ['Build', 'Sign'] })
    expect(rowOf(board, 'Build')).not.toHaveProperty('waits_on')

    // the documented flow, board_get → board_upsert with what it echoed, changes nothing; nor does omitting it
    const resend = (rows: Row[], echo: boolean) => rows.map(({ label, status, revision, waits_on }) => ({
      label, status, revision, ...(echo && waits_on ? { waits_on } : {}),
    }))
    for (const echo of [true, false]) {
      await call(c, 'board_upsert', { title: 'Release', board_version: board.revision, rows: resend(board.rows, echo) })
      const again = await call(c, 'board_get', { title: 'Release' })
      expect(again.revision, `echo: ${echo}`).toBe(board.revision)
      expect(waitsOf(again)).toEqual(waitsOf(board))
    }

    // board_row clears with [] and sets again, each a row revision
    const publish = rowOf(board, 'Publish')
    await call(c, 'board_row', { title: 'Release', board_version: board.revision, label: 'Publish', expected_revision: publish.revision, waits_on: [] })
    board = await call(c, 'board_get', { title: 'Release' })
    expect(rowOf(board, 'Publish')).not.toHaveProperty('waits_on')
    expect(rowOf(board, 'Publish').revision).toBe(publish.revision + 1)
    await call(c, 'board_row', { title: 'Release', board_version: board.revision, label: 'Publish', expected_revision: publish.revision + 1, waits_on: ['Sign', 'Build'] })
    board = await call(c, 'board_get', { title: 'Release' })
    expect(rowOf(board, 'Publish')).toMatchObject({ waits_on: ['Build', 'Sign'], revision: publish.revision + 2 })

    // a board_row re-send of the same labels, reordered and repeated, changes nothing
    await call(c, 'board_row', { title: 'Release', board_version: board.revision, label: 'Publish', expected_revision: publish.revision + 2, waits_on: ['Build', 'Sign', 'Build'] })
    const same = await call(c, 'board_get', { title: 'Release' })
    expect(same.revision).toBe(board.revision)
    expect(rowOf(same, 'Publish')).toMatchObject({ waits_on: ['Build', 'Sign'], revision: publish.revision + 2 })
    await c.close()
  }, 20000)

  it('refuses unknown labels, a row naming itself, cycles and oversized lists as tool errors that say why', async () => {
    const c = await serve({ AGENT_INBOX_DB: join(scratchDir('mcp-waits-refused-'), 'inbox.db') })
    await call(c, 'board_upsert', { title: 'Release', rows: [{ label: 'Build', status: 'done' }, { label: 'Sign', status: 'tracked', waits_on: ['Build'] }] })
    const board = await call(c, 'board_get', { title: 'Release' })
    const build = rowOf(board, 'Build')
    const sign = rowOf(board, 'Sign')
    const plan = { title: 'Release', board_version: board.revision }
    const refusals: Array<[string, Record<string, unknown>, RegExp]> = [
      ['board_row', { ...plan, label: 'Sign', expected_revision: sign.revision, waits_on: ['Build', 'Ship'] },
        /waits_on of row "Sign" names "Ship", but no row of this plan is labelled "Ship"/],
      ['board_row', { ...plan, label: 'Sign', expected_revision: sign.revision, waits_on: ['Sign'] },
        /waits_on of row "Sign" names the row itself/],
      ['board_row', { ...plan, label: 'Build', expected_revision: build.revision, waits_on: ['Sign'] },
        /waits_on would create a cycle: Build → Sign → Build/],
      ['board_upsert', { ...plan, rows: [{ label: 'Build', status: 'done', revision: build.revision, waits_on: ['Sign'] }, { label: 'Sign', status: 'tracked', revision: sign.revision }] },
        /waits_on would create a cycle: Build → Sign → Build/],
      ['board_row', { ...plan, label: 'Sign', expected_revision: sign.revision, waits_on: Array.from({ length: 21 }, (_, i) => `Step ${i}`) },
        /expected array to have <=20 items at waits_on/],
      ['board_upsert', { ...plan, rows: [{ label: 'Build', status: 'done', revision: build.revision, waits_on: [''] }, { label: 'Sign', status: 'tracked', revision: sign.revision }] },
        /expected string to have >=1 characters at rows\[0\]\.waits_on\[0\]/],
    ]
    for (const [name, args, why] of refusals) {
      const res = await c.callTool({ name, arguments: args })
      expect(res.isError, `${name} ${JSON.stringify(args)}`).toBe(true)
      expect(text(res)).toMatch(why)
    }
    const after = await call(c, 'board_get', { title: 'Release' })
    expect(after.revision).toBe(board.revision)
    expect(waitsOf(after)).toEqual({ Build: undefined, Sign: ['Build'] })
    await c.close()
  }, 20000)

  it('board_advance and a move into blocked keep waits_on', async () => {
    const c = await serve({ AGENT_INBOX_DB: join(scratchDir('mcp-waits-advance-'), 'inbox.db') })
    await call(c, 'board_upsert', { title: 'T', rows: [{ label: 'b', status: 'done' }, { label: 'a', status: 'tracked', waits_on: ['b'] }] })
    let board = await call(c, 'board_get', { title: 'T' })
    await call(c, 'board_upsert', {
      title: 'T', board_version: board.revision,
      rows: [{ label: 'b', status: 'done', revision: rowOf(board, 'b').revision }, blockedRow('a', { revision: rowOf(board, 'a').revision })],
    })
    board = await call(c, 'board_get', { title: 'T' })
    expect(rowOf(board, 'a')).toMatchObject({ status: 'blocked', action_version: 2, waits_on: ['b'] })
    await call(c, 'board_advance', {
      title: 'T', label: 'a', board_version: board.revision, expected_revision: rowOf(board, 'a').revision,
      note: 'Next step.', next_step: 'Do it.', action_owner: 'task', impact: 'Moves on.',
    })
    board = await call(c, 'board_get', { title: 'T' })
    expect(rowOf(board, 'a')).toMatchObject({ status: 'blocked', action_version: 3, waits_on: ['b'] })
    await c.close()
  }, 20000)

  it('pending() and the title-less board_get never carry waits_on', async () => {
    const dbPath = join(scratchDir('mcp-waits-reads-'), 'inbox.db')
    const c = await serve({ AGENT_INBOX_DB: dbPath })
    await call(c, 'board_upsert', { title: 'T', rows: [blockedRow('a'), { label: 'b', status: 'partial' }] })
    const hub = openDb(dbPath)
    annotateBoardRow(hub, listBoards(hub)[0]!.rows[0]!.id, 'Go ahead.')
    // the first poll stamps delivery; from then on the same rows read the same
    await call(c, 'pending', {})
    await call(c, 'board_get', {})
    const pendingBefore = text(await c.callTool({ name: 'pending', arguments: {} }))
    const summaryBefore = text(await c.callTool({ name: 'board_get', arguments: {} }))

    // a raw write leaves every revision alone, so only waits_on differs between the reads
    hub.prepare(`UPDATE board_rows SET waits_on = '["b"]' WHERE label = 'a'`).run()
    expect(text(await c.callTool({ name: 'pending', arguments: {} }))).toBe(pendingBefore)
    expect(text(await c.callTool({ name: 'board_get', arguments: {} }))).toBe(summaryBefore)
    expect(rowOf(await call(c, 'board_get', { title: 'T' }), 'a').waits_on).toEqual(['b'])
    hub.close()
    await c.close()
  }, 20000)

  it('tools/list explains waits_on where agents write it, and board_advance takes none', async () => {
    const c = await serve({ AGENT_INBOX_DB: join(scratchDir('mcp-waits-tools-'), 'inbox.db') })
    const tools = new Map((await c.listTools()).tools.map((x) => [x.name, x]))
    interface JsonNode { description?: string; type?: string; maxItems?: number; properties?: Record<string, JsonNode>; items?: JsonNode & { minLength?: number } }
    const schemaOf = (name: string): JsonNode => tools.get(name)!.inputSchema as unknown as JsonNode
    for (const field of [schemaOf('board_upsert').properties!['rows']!.items!.properties!['waits_on']!, schemaOf('board_row').properties!['waits_on']!]) {
      expect(field).toMatchObject({ type: 'array', maxItems: 20, items: { type: 'string', minLength: 1 } })
      expect(field.description).toMatch(/labels of other rows in this plan/i)
      expect(field.description).toMatch(/at most 20 entries as sent; duplicates collapse/)
      expect(field.description).toMatch(/Omitted keeps.*\[\] clears/)
      expect(field.description).toMatch(/board_advance and a move into blocked keep it/)
      expect(field.description).toMatch(/never makes a row blocked/)
      expect(field.description).toMatch(/never asks the human/)
      // a waiting row may still be blocked on a separate human action (§3.3)
      expect(field.description).toMatch(/a row that only waits on another step is tracked or partial; blocked remains for a separate human action/)
    }
    for (const name of ['board_upsert', 'board_row']) expect(tools.get(name)!.description, name).toMatch(/waits_on/)
    expect(schemaOf('board_advance').properties).not.toHaveProperty('waits_on')
    expect(tools.get('board_advance')!.description).toMatch(/keeps its GitHub issue link and waits_on/)
    expect(tools.get('board_get')!.description).toMatch(/waits_on/)
    await c.close()
  }, 20000)
})

// Issue #411 (acceptance): a message reaches only the session it addresses,
// comes back on every poll until that session acks it, and the ack is recorded.
describe('session messages (#411)', () => {
  it('delivers a message only to its session, re-delivers it until ack_message, and records the outcome', async () => {
    const dbPath = join(scratchDir('mcp-messages-'), 'inbox.db')
    const connect = async (name: string) => {
      const client = new Client({ name, version: '1.0.0' })
      await client.connect(new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } }))
      return client
    }
    const call = async (client: Client, name: string, args: Record<string, unknown>) =>
      JSON.parse((((await client.callTool({ name, arguments: args })).content) as Array<{ text: string }>)[0]!.text)
    const a = await connect('claude-code')
    const b = await connect('copilot')
    try {
      // both register presence in the same project, each with its own session
      await call(a, 'pending', {})
      await call(b, 'pending', {})
      const db = openDb(dbPath)
      const sessions = listActivity(db)
      const sessionOf = (agent: string) => sessions.find((row) => row.agent === agent)!
      expect(sessionOf('claude-code').project).toBe(sessionOf('copilot').project)
      expect(sessionOf('claude-code').receives_messages).toBe(true)
      const viewer = createViewer(db)
      const id = '11111111-2222-4333-8444-555555555555'
      const sent = await viewer.request(`/api/sessions/${sessionOf('claude-code').session}/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, text: 'Also run the DOM tests.' }),
      })
      expect(await sent.json()).toMatchObject({ ok: true })

      // the sibling in the same project never sees it, on any read
      expect((await call(b, 'pending', {})).messages).toEqual([])
      expect((await call(b, 'pending', { full: true })).messages).toEqual([])
      expect(await call(b, 'ack_message', { id, outcome: 'Taken.' })).toEqual({ ok: false, reason: 'not_found' })

      const first = (await call(a, 'pending', {})).messages
      expect(first).toEqual([{ id, text: 'Also run the DOM tests.', sent_at: expect.any(String), delivered_at: expect.any(String), project: sessionOf('claude-code').project }])
      // delivery is not acknowledgement: it comes back, with the first stamp, until acked
      expect((await call(a, 'pending', { project: 'somewhere-else' })).messages).toEqual(first)
      expect((await call(a, 'pending', {})).messages).toEqual(first)
      expect((await call(a, 'pending', { item_id: 'nothing' })).messages).toEqual([])

      expect(await call(a, 'ack_message', { id, outcome: 'Ran them: 412 passed.' })).toEqual({ ok: true })
      expect((await call(a, 'pending', {})).messages).toEqual([])
      expect(await call(a, 'ack_message', { id, outcome: 'Again.' }))
        .toEqual({ ok: false, reason: 'not_open', status: 'acknowledged', outcome: 'Ran them: 412 passed.' })
      const closed = (await (await viewer.request('/api/messages')).json() as { closed: Array<Record<string, unknown>> }).closed
      expect(closed).toEqual([expect.objectContaining({ id, status: 'acknowledged', outcome: 'Ran them: 412 passed.', delivered_by: 'claude-code' })])

      // a withdrawn message is never handed over, and its ack says so
      const withdrawn = '11111111-2222-4333-8444-666666666666'
      await viewer.request(`/api/sessions/${sessionOf('claude-code').session}/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: withdrawn, text: 'Never mind' }),
      })
      await viewer.request(`/api/messages/${withdrawn}/withdraw`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: 1 }),
      })
      expect((await call(a, 'pending', {})).messages).toEqual([])
      expect(await call(a, 'ack_message', { id: withdrawn, outcome: 'Done.' })).toEqual({ ok: false, reason: 'not_open', status: 'withdrawn', outcome: '' })

      // the contract is on the tool definitions an agent reads
      const tools = new Map((await a.listTools()).tools.map((tool) => [tool.name, tool]))
      expect(tools.get('pending')!.description).toContain('ack_message({id, outcome})')
      expect(tools.get('pending')!.description).toContain('A subagent returns messages verbatim to its parent')
      expect(tools.get('ack_message')!.description).toContain('If you are a subagent, do not ack or act on messages')
      db.close()
    } finally {
      await a.close()
      await b.close()
    }
  }, 30000)
})

// Issue #411 (channels, research preview): a Claude Code client is told the
// server is a channel and gets one `notifications/claude/channel` per message to
// its own session, carrying the id only. Copilot's handshake, context and tools
// are unchanged, and it is pushed nothing.
describe('channel push into Claude Code (#411)', () => {
  it('pushes exactly one id-only notice to the addressed Claude Code session, and nothing to Copilot', async () => {
    const dbPath = join(scratchDir('mcp-channel-'), 'inbox.db')
    const ChannelNotification = z.object({
      method: z.literal('notifications/claude/channel'),
      params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }),
    })
    type Notice = z.infer<typeof ChannelNotification>['params']
    const connect = async (name: string) => {
      const client = new Client({ name, version: '1.0.0' })
      const notices: Notice[] = []
      client.setNotificationHandler(ChannelNotification, async ({ params }) => { notices.push(params) })
      await client.connect(new StdioClientTransport({
        command: 'npx', args: ['tsx', 'src/mcp-server.ts'],
        env: { ...process.env, AGENT_INBOX_DB: dbPath, AGENT_INBOX_CHANNEL_POLL_MS: '100' },
      }))
      return { client, notices }
    }
    const call = async (client: Client, name: string, args: Record<string, unknown>) =>
      JSON.parse((((await client.callTool({ name, arguments: args })).content) as Array<{ text: string }>)[0]!.text)
    const claude = await connect('claude-code')
    const copilot = await connect('copilot')
    try {
      // only Claude Code is told this server is a channel, and what an event means
      expect(claude.client.getServerCapabilities()?.experimental).toEqual({ 'claude/channel': {} })
      expect(claude.client.getInstructions()).toContain('<channel source="agent-inbox"')
      expect(claude.client.getInstructions()).toContain(GUIDE_INSTRUCTION)
      expect(copilot.client.getServerCapabilities()?.experimental).toBeUndefined()
      expect(copilot.client.getInstructions()).toBeUndefined()
      // the same tools with the same arguments; since #638 only the watch launch words and
      // board_get's watch argument are Copilot's alone (test/mcp-tool-text.test.ts)
      const tools = async (client: Client) => (await client.listTools()).tools
      const copilotTools = await tools(copilot.client)
      const claudeTools = await tools(claude.client)
      expect(copilotTools.map((tool) => tool.name)).toEqual(claudeTools.map((tool) => tool.name))
      for (const tool of claudeTools.filter((t) => t.name !== 'board_get')) {
        expect(copilotTools.find((t) => t.name === tool.name)!.inputSchema, tool.name).toEqual(tool.inputSchema)
      }

      await call(claude.client, 'pending', {})
      await call(copilot.client, 'pending', {})
      const db = openDb(dbPath)
      const sessionOf = (agent: string) => listActivity(db).find((row) => row.agent === agent)!
      // the test runner's process was not launched with a channel flag
      expect(sessionOf('claude-code').push_wake).toBeUndefined()
      const viewer = createViewer(db)
      const send = async (agent: string, id: string, text: string) => {
        const res = await viewer.request(`/api/sessions/${sessionOf(agent).session}/messages`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, text }),
        })
        expect(await res.json()).toMatchObject({ ok: true })
      }
      const mine = '11111111-2222-4333-8444-777777777777'
      await send('copilot', '11111111-2222-4333-8444-888888888888', 'Copilot only.')
      await send('claude-code', mine, 'Also run the DOM tests.')
      const end = Date.now() + 5000
      while (claude.notices.length === 0 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50))
      await new Promise((resolve) => setTimeout(resolve, 600)) // several more ticks
      expect(claude.notices).toEqual([{
        content: 'The human sent this session a message in Agent Inbox. Call pending() to read it, act on it, then ack_message({id, outcome}).',
        meta: { message_id: mine },
      }])
      expect(copilot.notices).toEqual([])

      // the push is only a wake: delivery and ack still go through pending()
      expect((await call(claude.client, 'pending', {})).messages).toEqual([expect.objectContaining({ id: mine, text: 'Also run the DOM tests.' })])
      expect(await call(claude.client, 'ack_message', { id: mine, outcome: 'Ran them.' })).toEqual({ ok: true })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(claude.notices).toHaveLength(1)
      db.close()
    } finally {
      await claude.client.close()
      await copilot.client.close()
    }
  }, 30000)
})

// The guide tool: Agent Inbox's own guide pages, read-only, and the one line telling Claude Code to use
// them. Copilot and OpenCode are told nothing in their handshake (they read the line in the snippet).
describe('the guide tool', () => {
  const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content)[0]!.text
  it('lists the pages, reads one, and refuses an unknown page by naming the valid ids', async () => {
    const dbPath = join(scratchDir('mcp-guide-'), 'inbox.db')
    const connect = async (name: string) => {
      const client = new Client({ name, version: '1.0.0' })
      await client.connect(new StdioClientTransport({
        command: 'npx', args: ['tsx', 'src/mcp-server.ts'],
        env: { ...process.env, AGENT_INBOX_DB: dbPath },
      }))
      return client
    }
    const claude = await connect('claude-code')
    const copilot = await connect('copilot')
    const opencode = await connect('opencode')
    try {
      expect((await claude.listTools()).tools.map((tool) => tool.name)).toContain('guide')
      expect(claude.getInstructions()).toContain(GUIDE_INSTRUCTION)
      expect(copilot.getInstructions()).toBeUndefined()
      expect(opencode.getInstructions()).toBeUndefined()

      const all = JSON.parse(text(await copilot.callTool({ name: 'guide', arguments: {} }))) as { pages: { page: string; title: string; summary: string }[] }
      expect(all.pages.map((entry) => entry.page)).toEqual([...GUIDE_ORDER])
      expect(all.pages).toHaveLength(13)

      const macs = JSON.parse(text(await copilot.callTool({ name: 'guide', arguments: { page: 'macs' } }))) as { page: string; title: string; text: string }
      expect(macs).toMatchObject({ page: 'macs', title: 'Macs' })
      expect(macs.text.startsWith('# Macs')).toBe(true)

      const refused = await copilot.callTool({ name: 'guide', arguments: { page: 'nope' } })
      expect(refused.isError).toBe(true)
      for (const id of GUIDE_ORDER) expect(text(refused), id).toContain(id)
    } finally {
      await claude.close()
      await copilot.close()
      await opencode.close()
    }
  }, 30000)
})

// Issue #412 (driven sessions §4.2, §5.3): a driver files its approval alerts in
// the reserved project `@sessions`, under the driven agent's own MCP session. No
// session in any scope reads one, and every item or plan tool refuses one. A
// session a driver holds a `driven:` lease for is told its answers are pushed,
// and is handed no watch contract.
describe('reserved projects and driven sessions (#412)', () => {
  const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content)[0]!.text
  const serve = async (env: Record<string, string>, name: string, cwd = scratchDir('mcp-driven-cwd-')) => {
    const t = new StdioClientTransport({
      command: join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
      args: [join(REPO_ROOT, 'src', 'mcp-server.ts')],
      cwd,
      env: { ...process.env, ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
    const c = new Client({ name, version: '1.0.0' })
    await c.connect(t)
    return c
  }
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
    const res = await c.callTool({ name, arguments: args })
    if (res.isError) throw new Error(text(res))
    return JSON.parse(text(res))
  }
  const refused = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
    const res = await c.callTool({ name, arguments: args })
    expect(res.isError, `${name} ${JSON.stringify(args)} → ${text(res)}`).toBe(true)
    return text(res)
  }
  const LAUNCH = '11111111-2222-4333-8444-555555555555'

  it('no session in any scope sees an @sessions ask or plan, and every tool refuses to read or write one', async () => {
    const dbPath = join(scratchDir('mcp-reserved-'), 'inbox.db')
    const env = { AGENT_INBOX_DB: dbPath }
    const shared = scratchDir('mcp-reserved-project-')
    const copilot = await serve(env, 'copilot', shared)
    const claude = await serve(env, 'claude-code', shared)
    const elsewhere = await serve(env, 'claude-code')
    try {
      const project = (await call(copilot, 'whoami')).project as string
      await call(claude, 'pending')
      await call(elsewhere, 'register', { project: 'elsewhere' })
      const db = openDb(dbPath)
      const driven = listActivity(db).find((row) => row.agent === 'copilot')!.session
      const ask = insertItem(db, {
        project: '@sessions', stream: `${project} · main`, agent: 'copilot', session: driven, kind: 'question',
        title: 'Allow copilot to run `git push origin ai/x`?', action_owner: 'task', next_step: 'Answer in the terminal running the driver.',
      })
      replyItem(db, ask, 'allow_once')
      upsertBoard(db, {
        project: '@sessions', stream: '', agent: 'copilot', title: 'Approvals',
        rows: [{ label: 'Push', status: 'blocked', action_owner: 'task', note: 'Waiting on the human.', next_step: 'Answer in the terminal.' }],
      })
      const row = getBoard(db, '@sessions', 'Approvals')!.rows[0]!
      annotateBoardRow(db, row.id, 'allow_once', 'answer', row.revision, getBoard(db, '@sessions', 'Approvals')!.revision)
      const own = insertItem(db, { project, stream: 'main', agent: 'claude-code', kind: 'question', title: 'Ship it?' })
      replyItem(db, own, 'yes')

      for (const client of [copilot, claude, elsewhere]) {
        for (const args of [{}, { full: true }, { project }, { project: 'elsewhere' }, { item_id: ask }]) {
          const out = await call(client, 'pending', args)
          expect(JSON.stringify(out)).not.toContain(ask)
          expect(JSON.stringify(out)).not.toContain('Approvals')
        }
        for (const reserved of ['@sessions', '@mesh']) {
          expect(await refused(client, 'pending', { project: reserved })).toContain(`project "${reserved}" is reserved`)
          await refused(client, 'register', { project: reserved })
        }
        await refused(client, 'answer', { id: ask, text: 'allow_once' })
        await refused(client, 'resolve', { id: ask, outcome: 'Approved.' })
        expect(JSON.stringify(await call(client, 'board_get'))).not.toContain('Approvals')
      }
      // the refusals changed nothing, and a session's own question still arrives
      expect(getItem(db, ask)).toMatchObject({ status: 'open', reply: 'allow_once', reply_seen_at: null })
      expect((await call(claude, 'pending')).items.map((it: { id: string }) => it.id)).toEqual([own])
      expect((await call(copilot, 'whoami')).project).toBe(project)
      db.close()
    } finally {
      await copilot.close()
      await claude.close()
      await elsewhere.close()
    }
  }, 30000)

  it('refuses every item and plan tool for a session whose inferred scope is a reserved project', async () => {
    const dbPath = join(scratchDir('mcp-reserved-cwd-'), 'inbox.db')
    const folder = join(scratchDir('mcp-reserved-folder-'), '@sessions')
    mkdirSync(folder)
    const client = await serve({ AGENT_INBOX_DB: dbPath }, 'copilot', folder)
    try {
      expect((await call(client, 'whoami')).project).toBe('@sessions')
      await refused(client, 'flag', { kind: 'question', title: 'Which storage?', ...QUESTION_SHAPE })
      await refused(client, 'pending')
      await refused(client, 'board_upsert', { title: 'Plan', rows: [{ label: 'One', status: 'tracked' }] })
      await refused(client, 'board_row', { title: 'Plan', label: 'One', status: 'tracked' })
      await refused(client, 'board_advance', { title: 'Plan', label: 'One', board_version: 1, expected_revision: 1, note: 'Next.', next_step: 'Do it.', action_owner: 'task', impact: 'Unblocks the plan.' })
      await refused(client, 'board_archive', { title: 'Plan', board_version: 1 })
      await refused(client, 'board_get')
      // a project argument never reaches around a reserved scope
      await refused(client, 'pending', { project: 'agent-inbox' })
      // registering an ordinary project lets it work again
      await call(client, 'register', { project: 'scratch' })
      expect((await call(client, 'flag', { kind: 'note', title: 'Back to work.', ...INFO_SHAPE })).id).toBeTruthy()
      const db = openDb(dbPath)
      expect(listItems(db).map((item) => item.project)).toEqual(['scratch'])
      db.close()
    } finally {
      await client.close()
    }
  }, 30000)

  it('tells a driven session its answers are pushed and hands it no watch contract, until the lease is released', async () => {
    const dbPath = join(scratchDir('mcp-driven-'), 'inbox.db')
    const client = await serve({ AGENT_INBOX_DB: dbPath }, 'copilot')
    try {
      await call(client, 'pending')
      const db = openDb(dbPath)
      const session = listActivity(db)[0]!.session
      // the lease a driver holds for a session it linked (§5.1)
      const token = `${LAUNCH}:${process.pid}:test`
      claimHookWatch(db, `driven:${session}`, token)
      expect(listActivity(db)[0]).toMatchObject({ session, driven: true })

      const flagged = await call(client, 'flag', { kind: 'question', title: 'Which storage?', ...QUESTION_SHAPE })
      expect(flagged).toEqual({ id: expect.any(String), woken: 'pushed' })
      expect(await call(client, 'flag', { kind: 'note', title: 'An aside.', ...INFO_SHAPE })).toEqual({ id: expect.any(String) })
      expect(await call(client, 'pending')).toMatchObject({ woken: 'pushed' })
      const upserted = await call(client, 'board_upsert', { title: 'Plan', rows: [blockedRow('Upload')] })
      expect(upserted).toMatchObject({ woken: 'pushed' })
      expect(upserted.watches).toBeUndefined()
      const plan = await call(client, 'board_get', { title: 'Plan', watch: true })
      expect(plan).toMatchObject({ woken: 'pushed' })
      expect(plan.watches).toBeUndefined()
      const rowed = await call(client, 'board_row', { title: 'Plan', board_version: plan.revision, ...blockedRow('Sign') })
      expect(rowed).toMatchObject({ woken: 'pushed' })
      expect(rowed.watch).toBeUndefined()

      // board_advance on its own plan: the plan's session is still this one
      const own = await call(client, 'board_get', { title: 'Plan' })
      const upload = own.rows.find((r: { label: string }) => r.label === 'Upload')
      const advanced = await call(client, 'board_advance', {
        title: 'Plan', label: 'Upload', board_version: own.revision, expected_revision: upload.revision,
        note: 'Next step.', next_step: 'Upload the second build.', action_owner: 'task', impact: 'Unblocks the release.',
      })
      expect(advanced).toMatchObject({ ok: true, woken: 'pushed' })
      expect(advanced.watch).toBeUndefined()

      releaseHookWatch(db, `driven:${session}`, token)
      expect(listActivity(db)[0]!.driven).toBeUndefined()
      const after = await call(client, 'flag', { kind: 'question', title: 'Which pool?', ...QUESTION_SHAPE })
      expect(after.woken).toBeUndefined()
      expect(after.watch).toMatchObject({ shell_command: expect.any(String) })
      expect((await call(client, 'pending')).woken).toBeUndefined()
      db.close()
    } finally {
      await client.close()
    }
  }, 30000)

  it('hands a driven session the normal watches for a plan another session wrote, since only its own plans are pinged', async () => {
    const dbPath = join(scratchDir('mcp-driven-other-'), 'inbox.db')
    const cwd = scratchDir('mcp-driven-shared-')
    const driven = await serve({ AGENT_INBOX_DB: dbPath }, 'copilot', cwd)
    await call(driven, 'pending')
    const db = openDb(dbPath)
    const session = listActivity(db)[0]!.session
    const other = await serve({ AGENT_INBOX_DB: dbPath }, 'copilot', cwd)
    try {
      await call(other, 'board_upsert', { title: 'Other', rows: [blockedRow('Sign')] })
      const project = (await call(other, 'whoami')).project as string
      const writer = getBoard(db, project, 'Other')!.session
      expect(writer).not.toBe(session)
      claimHookWatch(db, `driven:${session}`, `${LAUNCH}:${process.pid}:test`)
      expect(isDrivenSession(db, session)).toBe(true)

      const read = await call(driven, 'board_get', { title: 'Other', watch: true })
      expect(read.woken).toBeUndefined()
      expect(read.watches).toEqual([expect.objectContaining({ label: 'Sign', shell_command: expect.any(String) })])
      const sign = read.rows.find((r: { label: string }) => r.label === 'Sign')
      const advanced = await call(driven, 'board_advance', {
        title: 'Other', label: 'Sign', board_version: read.revision, expected_revision: sign.revision,
        note: 'Next step.', next_step: 'Sign the second build.', action_owner: 'task', impact: 'Unblocks the release.',
      })
      expect(advanced.woken).toBeUndefined()
      expect(advanced.watch).toMatchObject({ label: 'Sign', shell_command: expect.any(String) })
      // board_advance restamps no plan field (#306): the plan is still the other session's
      expect(getBoard(db, project, 'Other')!.session).toBe(writer)
    } finally {
      db.close()
      await driven.close()
      await other.close()
    }
  }, 30000)
})


// Issue #612 (PR 2): the `request` tool and pending()'s two keys. A request is the work
// the human asked THIS session to do; every write is scoped to the calling server's own
// session, and no call takes a session or project argument.
const REQUEST_DESCRIPTION = `Track what the human asked THIS session to do, so nothing they hand you is lost. One request is one piece of work they asked for. File each one as soon as you know what it is: action "file" with as:"new" and a short title for new work, as:"part_of" with parent (an open request's id) when it adds to work in hand, or as:"reply" when it asks for no new work (an answer, a yes, a question about what you just did); a reply is never shown. Use action "open" with a title for work they asked for where no hook opened a request, such as an Inbox message you take on. Keep their view current with action "update" and a one-line note at real progress, not at every step. When the work ends, action "close" with a one-line outcome: state "done" (the default) or "dropped" (say why). Work finished in the same turn it was asked needs only this one call: close the unfiled request with a title and an outcome. Set review:true with next_step when they should look at or try the result: it goes to their Needs you until they acknowledge it, and that IS the hand-off, so do not also flag a milestone for it. A done outcome shows in their Just landed and in Find. An id is the full id or its first 8 characters. status says what phase you are in now; request says what was asked and where it stands. A subagent never files, updates or closes a request: it reports to its parent, which does. pending() returns this session's unfiled and open requests in requests, and the reviews they acknowledged since your last poll in requests_acknowledged, once.`

describe('requests (#612)', () => {
  const connect = async (dbPath: string, name: string) => {
    const client = new Client({ name, version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } }))
    return client
  }
  const text = (result: Awaited<ReturnType<Client['callTool']>>) => (result.content as Array<{ text: string }>)[0]!.text
  const call = async (client: Client, name: string, args: Record<string, unknown>) => JSON.parse(text(await client.callTool({ name, arguments: args })))
  const request = (client: Client, args: Record<string, unknown>) => call(client, 'request', args)

  it('lists the request tool with its description verbatim, and says status is not for what was asked', async () => {
    const dbPath = join(scratchDir('mcp-requests-desc-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    try {
      const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]))
      const tool = tools.get('request')!
      expect(tool.description).toBe(REQUEST_DESCRIPTION)
      const schema = tool.inputSchema as unknown as { required?: string[]; properties: Record<string, { enum?: string[] }> }
      expect(schema.required).toEqual(['action'])
      expect(schema.properties['action']!.enum).toEqual(['file', 'open', 'update', 'close'])
      expect(schema.properties['as']!.enum).toEqual(['new', 'part_of', 'reply'])
      expect(schema.properties['state']!.enum).toEqual(['done', 'dropped'])
      // no call takes a session or a project
      for (const name of ['session', 'project', 'stream', 'agent']) expect(schema.properties, name).not.toHaveProperty(name)
      expect(tools.get('status')!.description).toContain('NOT for what was asked (use request) or for plans (use boards) or attention (use flag).')
      expect(tools.get('status')!.description).not.toContain('NOT for tasks')
    } finally {
      await client.close()
    }
  }, 30000)

  it('opens, updates and closes a request, which shows in pending() until it closes and writes its outcome item', async () => {
    const dbPath = join(scratchDir('mcp-requests-flow-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    try {
      const opened = await request(client, { action: 'open', title: 'Write the release notes', note: 'Reading the changelog.', issue: 'shariqh/agent-inbox#612' })
      expect(opened).toEqual({ ok: true, request: { id: expect.any(String), short: expect.any(String), state: 'open', title: 'Write the release notes', note: 'Reading the changelog.' } })
      const { id, short } = opened.request
      expect(short).toBe(id.slice(0, 8))

      const poll = await call(client, 'pending', {})
      expect(poll.requests).toEqual([{
        id, short, state: 'open', title: 'Write the release notes', note: 'Reading the changelog.', issue: 'shariqh/agent-inbox#612',
        origin: 'agent', opened_at: expect.any(String), updated_at: expect.any(String),
      }])
      expect(poll).not.toHaveProperty('requests_acknowledged')
      expect(poll).not.toHaveProperty('requests_more')
      // at-least-once: every poll carries it again
      expect((await call(client, 'pending', {})).requests).toHaveLength(1)

      expect(await request(client, { action: 'update', id: short, note: 'Drafted.', issue: '' }))
        .toEqual({ ok: true, request: { id, short, state: 'open', title: 'Write the release notes', note: 'Drafted.' } })
      expect((await call(client, 'pending', {})).requests[0]).not.toHaveProperty('issue')

      const closed = await request(client, { action: 'close', id, outcome: 'Release notes are in CHANGELOG.md.' })
      expect(closed).toEqual({ ok: true, request: { id, short, state: 'done', title: 'Write the release notes', note: 'Drafted.' } })
      expect(await call(client, 'pending', {})).not.toHaveProperty('requests')
      expect(await request(client, { action: 'close', id, outcome: 'Again.' })).toEqual({ ok: false, reason: 'not_open', state: 'done' })

      const db = openDb(dbPath)
      try {
        const items = listItems(db)
        expect(items).toEqual([expect.objectContaining({
          kind: 'done', title: 'Write the release notes', status: 'resolved', outcome: 'Release notes are in CHANGELOG.md.', next_step: 'No action', handoff: null,
        })])
        expect(db.prepare(`SELECT item, state, agent, origin FROM requests WHERE id = ?`).get(id)).toEqual({ item: items[0]!.id, state: 'done', agent: 'claude-code', origin: 'agent' })
      } finally {
        db.close()
      }
    } finally {
      await client.close()
    }
  }, 40000)

  it('files a request the hook opened, closes one unfiled with a title, and merges and replies', async () => {
    const dbPath = join(scratchDir('mcp-requests-file-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    const db = openDb(dbPath)
    try {
      await call(client, 'pending', {})
      const session = (await waitUntil(() => listActivity(db).find((row) => row.agent === 'claude-code'), 'the server’s presence')).session
      const hook = (n: number) => openPromptRequest(db, { session, chat: `claude:synthetic-chat-${n}`, turn: `turn-${n}` }) as { id: string; short: string }
      const [first, second, third, fourth] = [hook(1), hook(2), hook(3), hook(4)]
      const poll = await call(client, 'pending', {})
      expect(poll.requests.map((r: { id: string; state: string; origin: string }) => [r.id, r.state, r.origin]).sort())
        .toEqual([first, second, third, fourth].map((r) => [r.id, 'unfiled', 'prompt']).sort())

      expect(await request(client, { action: 'file', id: first.short, as: 'new' })).toEqual({ ok: false, reason: 'title_required' })
      expect(await request(client, { action: 'file', id: first.short, as: 'new', title: 'Fix the login redirect' }))
        .toEqual({ ok: true, request: { id: first.id, short: first.short, state: 'open', title: 'Fix the login redirect', note: '' } })
      expect(await request(client, { action: 'file', id: first.id, as: 'new', title: 'Again' }))
        .toEqual({ ok: false, reason: 'not_unfiled', state: 'open' })
      expect(await request(client, { action: 'file', id: second.id, as: 'part_of', parent: 'ffffffff' })).toEqual({ ok: false, reason: 'parent_not_open' })
      expect(await request(client, { action: 'file', id: second.id, as: 'part_of', parent: first.short, note: 'Also the logout redirect.' }))
        .toMatchObject({ ok: true, request: { id: second.id, state: 'merged' } })
      expect(await request(client, { action: 'file', id: third.id, as: 'reply' })).toMatchObject({ ok: true, request: { state: 'reply' } })
      // the merge moved the parent's note
      expect((await call(client, 'pending', {})).requests.map((r: { id: string; note: string }) => [r.id, r.note]).sort())
        .toEqual([[first.id, 'Also the logout redirect.'], [fourth.id, '']].sort())

      expect(await request(client, { action: 'close', id: fourth.id, outcome: 'Renamed the flag.' })).toEqual({ ok: false, reason: 'title_required' })
      expect(await request(client, { action: 'close', id: fourth.short, outcome: 'Renamed the flag.', title: 'Rename the flag' }))
        .toMatchObject({ ok: true, request: { id: fourth.id, state: 'done', title: 'Rename the flag' } })
      expect(listItems(db).filter((item) => item.title === 'Rename the flag')).toHaveLength(1)
    } finally {
      db.close()
      await client.close()
    }
  }, 60000)

  it('hands a review to Needs you as a hand-off, and tells the session of the acknowledgement once', async () => {
    const dbPath = join(scratchDir('mcp-requests-review-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    const db = openDb(dbPath)
    try {
      const { request: opened } = await request(client, { action: 'open', title: 'Try the new login flow' })
      expect(await request(client, { action: 'close', id: opened.id, outcome: 'It is on the branch.', review: true })).toEqual({ ok: false, reason: 'next_step_required' })
      expect(await request(client, { action: 'close', id: opened.id, outcome: 'It is on the branch.', review: true, next_step: 'No action' })).toEqual({ ok: false, reason: 'next_step_required' })
      expect(await client.callTool({ name: 'request', arguments: { action: 'close', id: opened.id, outcome: 'No.', review: true, next_step: 'Look.', state: 'dropped' } }))
        .toMatchObject({ isError: true })
      expect(listItems(db)).toEqual([])
      const closed = await request(client, { action: 'close', id: opened.short, outcome: 'It is on the branch.', review: true, next_step: 'Sign in once and check the redirect.' })
      expect(closed).toMatchObject({ ok: true, request: { id: opened.id, state: 'review' } })
      const [handoff] = listItems(db)
      expect(handoff).toMatchObject({ kind: 'done', handoff: 1, action_owner: 'task', status: 'open', title: 'Try the new login flow', next_step: 'Sign in once and check the redirect.' })
      // a review is not an open request: pending() no longer lists it, and nothing was acknowledged yet
      const waiting = await call(client, 'pending', {})
      expect(waiting).not.toHaveProperty('requests')
      expect(waiting).not.toHaveProperty('requests_acknowledged')

      expect(acknowledgeHandoff(db, handoff!.id)).toEqual({ ok: true })
      const acked = await call(client, 'pending', {})
      expect(acked.requests_acknowledged).toEqual([{ id: opened.id, short: opened.short, title: 'Try the new login flow', acked_at: expect.any(String) }])
      // handed over once
      expect(await call(client, 'pending', {})).not.toHaveProperty('requests_acknowledged')
    } finally {
      db.close()
      await client.close()
    }
  }, 40000)

  it('a targeted pending carries neither key, and does not consume an acknowledgement', async () => {
    const dbPath = join(scratchDir('mcp-requests-targeted-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    const db = openDb(dbPath)
    try {
      const { request: opened } = await request(client, { action: 'open', title: 'Try it' })
      await request(client, { action: 'close', id: opened.id, outcome: 'Ready.', review: true, next_step: 'Look at it.' })
      acknowledgeHandoff(db, listItems(db)[0]!.id)
      const targeted = await call(client, 'pending', { item_id: 'nothing' })
      expect(targeted).not.toHaveProperty('requests')
      expect(targeted).not.toHaveProperty('requests_more')
      expect(targeted).not.toHaveProperty('requests_acknowledged')
      expect((await call(client, 'pending', {})).requests_acknowledged).toHaveLength(1)
    } finally {
      db.close()
      await client.close()
    }
  }, 40000)

  it('carries at most 20 requests with requests_more, oldest first', async () => {
    const dbPath = join(scratchDir('mcp-requests-more-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    const db = openDb(dbPath)
    try {
      await call(client, 'pending', {})
      const session = (await waitUntil(() => listActivity(db).find((row) => row.agent === 'claude-code'), 'the server’s presence')).session
      for (let n = 0; n < 23; n++) openPromptRequest(db, { session, chat: `claude:chat-${n}` })
      const poll = await call(client, 'pending', {})
      expect(poll.requests).toHaveLength(20)
      expect(poll.requests_more).toBe(3)
    } finally {
      db.close()
      await client.close()
    }
  }, 40000)

  it('refuses a 51st unfiled or open request with too_many_open', async () => {
    const dbPath = join(scratchDir('mcp-requests-cap-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    const db = openDb(dbPath)
    try {
      await call(client, 'pending', {})
      const session = (await waitUntil(() => listActivity(db).find((row) => row.agent === 'claude-code'), 'the server’s presence')).session
      for (let n = 0; n < 50; n++) expect(openAgentRequest(db, { session, project: 'p', stream: '', agent: 'claude-code', title: `Work ${n}` }).ok).toBe(true)
      expect(await request(client, { action: 'open', title: 'One too many' })).toEqual({ ok: false, reason: 'too_many_open' })
    } finally {
      db.close()
      await client.close()
    }
  }, 40000)

  it('scopes every write to the calling session: a sibling reads another session’s request as not_found and never sees it', async () => {
    const dbPath = join(scratchDir('mcp-requests-scope-'), 'inbox.db')
    const a = await connect(dbPath, 'claude-code')
    const b = await connect(dbPath, 'copilot')
    const db = openDb(dbPath)
    try {
      const { request: mine } = await request(a, { action: 'open', title: 'Mine' })
      await call(b, 'pending', {})
      expect(await call(b, 'pending', {})).not.toHaveProperty('requests')
      for (const id of [mine.id, mine.short]) {
        expect(await request(b, { action: 'update', id, note: 'Taken.' })).toEqual({ ok: false, reason: 'not_found' })
        expect(await request(b, { action: 'close', id, outcome: 'Taken.' })).toEqual({ ok: false, reason: 'not_found' })
        expect(await request(b, { action: 'file', id, as: 'reply' })).toEqual({ ok: false, reason: 'not_found' })
      }
      // nor can it name it as a parent
      const session = (await waitUntil(() => listActivity(db).find((row) => row.agent === 'copilot'), 'the sibling’s presence')).session
      const theirs = openPromptRequest(db, { session, chat: 'claude:sibling-chat' }) as { id: string }
      expect(await request(b, { action: 'file', id: theirs.id, as: 'part_of', parent: mine.id })).toEqual({ ok: false, reason: 'parent_not_open' })
      expect(db.prepare(`SELECT state, note FROM requests WHERE id = ?`).get(mine.id)).toEqual({ state: 'open', note: '' })
    } finally {
      db.close()
      await a.close()
      await b.close()
    }
  }, 60000)

  it('refuses a call missing what its action needs, and an issue it cannot read, as errors', async () => {
    const dbPath = join(scratchDir('mcp-requests-bad-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    try {
      for (const args of [
        { action: 'file' }, { action: 'file', id: 'abcdef01' }, { action: 'update' }, { action: 'close', id: 'abcdef01' },
        { action: 'close', outcome: 'Done.' }, { action: 'open', title: 'Bad issue', issue: 'not an issue' },
      ]) {
        const result = await client.callTool({ name: 'request', arguments: args })
        expect(result.isError, JSON.stringify(args)).toBe(true)
      }
      expect(await call(client, 'pending', {})).not.toHaveProperty('requests')
    } finally {
      await client.close()
    }
  }, 40000)

  it('writes the item of a close with the scope at close: project, stream, repo and issue all from after a register', async () => {
    const dbPath = join(scratchDir('mcp-requests-moved-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    const db = openDb(dbPath)
    try {
      const first = (await request(client, { action: 'open', title: 'Opened before the move' })).request
      const second = (await request(client, { action: 'open', title: 'Also opened before the move' })).request
      const before = db.prepare(`SELECT project, stream FROM requests WHERE id = ?`).get(first.id) as { project: string; stream: string }
      expect(before.project).not.toBe('moved-project')
      await call(client, 'register', { project: 'moved-project', stream: '77-moved', repo: 'owner/moved', issue: 77 })
      expect(await request(client, { action: 'close', id: first.id, outcome: 'Ready.', review: true, next_step: 'Look at it.' })).toMatchObject({ ok: true, request: { state: 'review' } })
      expect(await request(client, { action: 'close', id: second.id, outcome: 'Done.' })).toMatchObject({ ok: true, request: { state: 'done' } })
      for (const id of [first.id, second.id]) {
        const stored = db.prepare(`SELECT item FROM requests WHERE id = ?`).pluck().get(id) as string
        expect(getItem(db, stored), id).toMatchObject({ project: 'moved-project', stream: '77-moved', repo: 'owner/moved', issue_ref: 77, agent: 'claude-code' })
        // the request keeps the scope it was opened in
        expect(db.prepare(`SELECT project, stream FROM requests WHERE id = ?`).get(id)).toEqual(before)
      }
    } finally {
      db.close()
      await client.close()
    }
  }, 40000)

  it('answers open with no title as title_required, a refusal rather than an error', async () => {
    const dbPath = join(scratchDir('mcp-requests-notitle-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    try {
      for (const args of [{ action: 'open' }, { action: 'open', title: '' }, { action: 'open', title: '   ' }]) {
        const result = await client.callTool({ name: 'request', arguments: args })
        expect(result.isError, JSON.stringify(args)).not.toBe(true)
        expect(JSON.parse(text(result)), JSON.stringify(args)).toEqual({ ok: false, reason: 'title_required' })
      }
    } finally {
      await client.close()
    }
  }, 40000)

  it('never reads note or issue on a close, and bounds issue at 300 like the other issue fields', async () => {
    const dbPath = join(scratchDir('mcp-requests-closeinputs-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    try {
      const { request: opened } = await request(client, { action: 'open', title: 'Closes with stray inputs' })
      const closed = await client.callTool({ name: 'request', arguments: { action: 'close', id: opened.id, outcome: 'Done.', issue: 'not an issue', note: 'x'.repeat(300) } })
      expect(closed.isError).not.toBe(true)
      expect(JSON.parse(text(closed))).toMatchObject({ ok: true, request: { state: 'done', note: '' } })
      const long = await client.callTool({ name: 'request', arguments: { action: 'open', title: 'Long issue', issue: `owner/name#${'1'.repeat(300)}` } })
      expect(long.isError).toBe(true)
      const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]))
      const schema = tools.get('request')!.inputSchema as unknown as { properties: Record<string, { maxLength?: number }> }
      expect(schema.properties['issue']!.maxLength).toBe(300)
    } finally {
      await client.close()
    }
  }, 40000)

  it('applies the length limits after trimming, for title, note, outcome and next step', async () => {
    const dbPath = join(scratchDir('mcp-requests-trim-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    try {
      const opened = await request(client, { action: 'open', title: `${'t'.repeat(120)} `, note: `${'n'.repeat(240)} ` })
      expect(opened).toMatchObject({ ok: true, request: { title: 't'.repeat(120), note: 'n'.repeat(240) } })
      expect(await request(client, { action: 'close', id: opened.request.id, outcome: `${'o'.repeat(240)} `, review: true, next_step: `${'s'.repeat(180)} ` }))
        .toMatchObject({ ok: true, request: { state: 'review' } })
      const tooLong = await client.callTool({ name: 'request', arguments: { action: 'open', title: `${'t'.repeat(121)} ` } })
      expect(tooLong.isError).toBe(true)
    } finally {
      await client.close()
    }
  }, 40000)

  it('answers a short that is the full id where 8 characters are not unique, in results and in pending()', async () => {
    const dbPath = join(scratchDir('mcp-requests-short-'), 'inbox.db')
    const client = await connect(dbPath, 'claude-code')
    const db = openDb(dbPath)
    try {
      await call(client, 'pending', {})
      const session = (await waitUntil(() => listActivity(db).find((row) => row.agent === 'claude-code'), 'the server’s presence')).session
      const twins = ['abcdef01-0000-4000-8000-000000000001', 'abcdef01-0000-4000-8000-000000000002']
      for (const id of twins) {
        db.prepare(`INSERT INTO requests (id, project, session, origin, state, title, opened_at, updated_at) VALUES (?, 'p', ?, 'agent', 'open', 'Twin', ?, ?)`)
          .run(id, session, new Date().toISOString(), new Date().toISOString())
      }
      expect((await call(client, 'pending', {})).requests.map((r: { short: string }) => r.short).sort()).toEqual(twins)
      expect(await request(client, { action: 'update', id: twins[0], note: 'Hi.' })).toMatchObject({ ok: true, request: { id: twins[0], short: twins[0] } })
      expect(await request(client, { action: 'update', id: 'abcdef01', note: 'Hi.' })).toEqual({ ok: false, reason: 'ambiguous_id' })
    } finally {
      db.close()
      await client.close()
    }
  }, 40000)
})

// #617 PR 1: where a session runs. The server reads its machine, tmux pane and tmux session
// name, and for a Claude Code host the Remote Control id in the host's live file. Every
// fixture is synthetic: a stand-in `tmux` program, a scratch HOME and a made-up id. The
// child runs directly under Node, so its parent, the host the server reports, is this process.
describe('where a session runs (#617)', () => {
  const ID = 'session_TestBridge1'

  function fakeTmux(): { bin: string; log: string } {
    const dir = scratchDir('mcp-place-bin-')
    const log = join(dir, 'calls.log')
    const file = join(dir, 'tmux')
    writeFileSync(file, `#!/bin/sh\necho "$@" >> '${log}'\necho work-desk\n`)
    chmodSync(file, 0o755)
    return { bin: dir, log }
  }

  async function run(clientName: string, env: Record<string, string>, home: string) {
    const dbPath = join(scratchDir('mcp-place-'), 'inbox.db')
    const base: NodeJS.ProcessEnv = { ...process.env, AGENT_INBOX_DB: dbPath, HOME: home }
    for (const key of ['TMUX', 'TMUX_PANE', 'AGENT_INBOX_MACHINE']) delete base[key]
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/mcp-server.ts'], { env: { ...base, ...env }, stdio: ['pipe', 'pipe', 'inherit'] })
    const client = new Client({ name: clientName, version: '1.0.0' })
    await client.connect(childTransport(child))
    const db = openDb(dbPath)
    return { client, db, close: async () => { await client.close(); db.close() } }
  }

  function liveFile(home: string, doc: unknown): void {
    mkdirSync(join(home, '.claude', 'sessions'), { recursive: true })
    writeFileSync(join(home, '.claude', 'sessions', `${process.pid}.json`), JSON.stringify(doc))
  }

  it('a server started in tmux, under Claude Code, writes its machine, pane, desk and Remote Control id', async () => {
    const { bin, log } = fakeTmux()
    const home = scratchDir('mcp-place-home-')
    liveFile(home, { pid: process.pid, sessionId: '00000000-0000-4000-8000-000000000001', bridgeSessionId: ID })
    const s = await run('claude-code', { PATH: `${bin}:${process.env['PATH']}`, TMUX: '/tmp/tmux-test/default,1,0', TMUX_PANE: '%7', AGENT_INBOX_MACHINE: 'testbox' }, home)
    try {
      const row = await waitUntil(() => listActivity(s.db).find((r) => r.desk && r.remote_session), 'the place of the session')
      expect(row).toMatchObject({ machine: 'testbox', pane: '%7', desk: 'work-desk', remote_session: ID })
      // one reading at start and one right after a Claude Code client registers: each asks tmux this and nothing
      // else, and how many have run by now depends on timing, so the count is not pinned
      const asked = readFileSync(log, 'utf8').trim().split('\n')
      expect(asked.length).toBeGreaterThanOrEqual(1)
      expect(new Set(asked)).toEqual(new Set(['display-message -p -t %7 #{session_name}']))
      // a later claim and call keep all four: the upsert never names desk or the id, and keeps the other two
      await s.client.callTool({ name: 'status', arguments: { doing: 'Working in tmux' } })
      expect(listActivity(s.db)[0]).toMatchObject({ doing: 'Working in tmux', machine: 'testbox', pane: '%7', desk: 'work-desk', remote_session: ID })
    } finally {
      await s.close()
    }
  }, 30000)

  it('a server with no tmux writes no pane and no desk, and never runs tmux', async () => {
    const { bin, log } = fakeTmux()
    const home = scratchDir('mcp-place-home-')
    const s = await run('claude-code', { PATH: `${bin}:${process.env['PATH']}`, AGENT_INBOX_MACHINE: 'testbox' }, home)
    try {
      await waitUntil(() => listActivity(s.db)[0], 'the presence row')
      // the registration has happened; give the first place reading time to have finished too
      await new Promise((resolve) => setTimeout(resolve, 2500))
      const now = listActivity(s.db)[0]!
      expect(now.machine).toBe('testbox')
      expect(Object.keys(now)).not.toContain('pane')
      expect(Object.keys(now)).not.toContain('desk')
      expect(Object.keys(now)).not.toContain('remote_session')
      expect(existsSync(log)).toBe(false)
    } finally {
      await s.close()
    }
  }, 30000)

  it('reads the Remote Control id for a Claude Code host only, and a live file that is not the host’s gives none', async () => {
    const home = scratchDir('mcp-place-home-')
    liveFile(home, { pid: process.pid, bridgeSessionId: ID })
    const copilot = await run('github-copilot-cli', { AGENT_INBOX_MACHINE: 'testbox' }, home)
    try {
      await waitUntil(() => listActivity(copilot.db)[0], 'the presence row')
      await new Promise((resolve) => setTimeout(resolve, 2500))
      expect(listActivity(copilot.db)[0]).toMatchObject({ machine: 'testbox' })
      expect(Object.keys(listActivity(copilot.db)[0]!)).not.toContain('remote_session')
    } finally {
      await copilot.close()
    }
    const other = scratchDir('mcp-place-home-')
    liveFile(other, { pid: process.pid + 1, bridgeSessionId: ID })
    const claude = await run('claude-code', {}, other)
    try {
      await waitUntil(() => listActivity(claude.db)[0], 'the presence row')
      await new Promise((resolve) => setTimeout(resolve, 2500))
      expect(Object.keys(listActivity(claude.db)[0]!)).not.toContain('remote_session')
    } finally {
      await claude.close()
    }
  }, 30000)
})

// #641 — `--project <name>` in the registration's own arguments fixes the
// project of every session that registration serves.
describe('a registration with a fixed project (#641)', () => {
  const text = (res: unknown) => JSON.parse(((res as { content: Array<{ text: string }> }).content)[0]!.text)
  const connect = async (dbPath: string, args: string[]) => {
    const transport = new StdioClientTransport({
      command: 'npx', args: ['tsx', 'src/mcp-server.ts', ...args], env: { ...process.env, AGENT_INBOX_DB: dbPath },
    })
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(transport)
    return client
  }
  const NOTE = 'This registration fixes the project to work. It is correct for every session here: do not register, archive, move or recreate anything to change it.'

  it('outranks inference and register, and says so in whoami and register', async () => {
    const dbPath = join(scratchDir('mcp-fixed-'), 'inbox.db')
    const client = await connect(dbPath, ['--project', 'work'])
    try {
      const who = text(await client.callTool({ name: 'whoami', arguments: {} }))
      expect(who.project).toBe('work')
      expect(who.project_fixed).toBe(true)
      expect(who.note).toBe(NOTE)

      const registered = await client.callTool({ name: 'register', arguments: { project: 'elsewhere', stream: 'side', repo: 'owner/name', issue: 7 } })
      expect(registered.isError).toBeFalsy()
      const reg = text(registered)
      expect(reg).toMatchObject({ project: 'work', stream: 'side', repo: 'owner/name', issue: 7, project_fixed: true, note: NOTE })
      expect(text(await client.callTool({ name: 'whoami', arguments: {} }))).toMatchObject({ project: 'work', stream: 'side', repo: 'owner/name', issue: 7 })

      await client.callTool({ name: 'flag', arguments: { kind: 'note', title: 'fixed note', ...INFO_SHAPE } })
    } finally {
      await client.close()
    }
    const item = listItems(openDb(dbPath)).find((i) => i.title === 'fixed note')!
    expect(item.project).toBe('work')
    expect(item.stream).toBe('side')
  }, 20000)

  it('refuses pending for another project and stamps nothing there; the same name passes', async () => {
    const dbPath = join(scratchDir('mcp-fixed-pending-'), 'inbox.db')
    const db = openDb(dbPath)
    const other = insertItem(db, { project: 'other', stream: '', agent: 'claude-code', kind: 'question', title: 'other ask', ...QUESTION_SHAPE, action_owner: 'task' })
    replyItem(db, other, 'an answer for another session')
    const client = await connect(dbPath, ['--project', 'work'])
    try {
      for (const args of [{ project: 'other' }, { project: 'other', item_id: other }]) {
        const refused = await client.callTool({ name: 'pending', arguments: args })
        expect(refused.isError).toBe(true)
        expect((refused.content as Array<{ text: string }>)[0]!.text).toContain("this registration's sessions are fixed to work; pending can read only work")
      }
      const same = text(await client.callTool({ name: 'pending', arguments: { project: 'work' } }))
      expect(same.items).toEqual([])
      expect(text(await client.callTool({ name: 'pending', arguments: {} })).items).toEqual([])
    } finally {
      await client.close()
    }
    const after = getItem(openDb(dbPath), other)!
    expect(after.reply_seen_at).toBeNull()
  }, 20000)

  it('exits 1 before connecting on an invalid, missing or unknown argument, without echoing the value', () => {
    const dir = scratchDir('mcp-fixed-args-')
    const dbPath = join(dir, 'inbox.db')
    for (const args of [['--project', 'bad value!'], ['--project', 'w\u00f6rk'], ['--project', '@sessions'], ['--project'], ['--verbose'], ['--project', 'work', 'extra']]) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/mcp-server.ts', ...args], {
        encoding: 'utf8', env: { ...process.env, AGENT_INBOX_DB: dbPath }, input: '', timeout: 15000,
      })
      expect(result.status, JSON.stringify(args)).toBe(1)
      const lines = result.stderr.trim().split('\n')
      expect(lines, JSON.stringify(args)).toHaveLength(1)
      expect(lines[0]).toMatch(/^agent-inbox: /)
      expect(lines[0]).toContain('--project')
      for (const value of args.slice(1)) expect(lines[0]).not.toContain(value)
      expect(result.stdout).toBe('')
      expect(existsSync(dbPath)).toBe(false)
    }
  }, 60000)

  it('leaves whoami and register output unchanged without arguments', async () => {
    const dbPath = join(scratchDir('mcp-unfixed-'), 'inbox.db')
    const client = await connect(dbPath, [])
    try {
      const who = text(await client.callTool({ name: 'whoami', arguments: {} }))
      expect(Object.keys(who).sort()).toEqual(['agent', 'issue', 'project', 'repo', 'stream'])
      const reg = text(await client.callTool({ name: 'register', arguments: { project: 'elsewhere' } }))
      expect(Object.keys(reg).sort()).toEqual(['agent', 'issue', 'project', 'repo', 'stream'])
      expect(reg.project).toBe('elsewhere')
      const p = await client.callTool({ name: 'pending', arguments: { project: 'other' } })
      expect(p.isError).toBeFalsy()
    } finally {
      await client.close()
    }
  }, 20000)
})

// The shared location (§10): pending and a titled board_get carry each card's copies under
// shared_files, only where the hub recorded one; untitled board_get and write results never do.
describe('shared_files on agent reads', () => {
  it('appear on the item and row that name a copied file, with link or reason, and nowhere else', async () => {
    const dbPath = join(scratchDir('mcp-shared-'), 'inbox.db')
    const t = new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/mcp-server.ts'], env: { ...process.env, AGENT_INBOX_DB: dbPath } })
    const c1 = new Client({ name: 'claude-code', version: '1.0.0' }); await c1.connect(t)
    try {
      const call = async (name: string, args: Record<string, unknown>) =>
        JSON.parse(((await c1.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)
      const flagged = await call('flag', { kind: 'question', title: 'Read /tmp/x/spec.md?', ...QUESTION_SHAPE })
      const other = await call('flag', { kind: 'question', title: 'Nothing copied here', ...QUESTION_SHAPE })
      const upserted = await call('board_upsert', { title: 'files', rows: [blockedRow('Spec'), blockedRow('Plain')] })
      expect(upserted).not.toHaveProperty('shared_files')
      const before = await call('pending', {})
      const hub = openDb(dbPath)
      const project = listBoards(hub)[0]!.project
      const board = getBoard(hub, project, 'files')!
      const spec = board.rows.find((r) => r.label === 'Spec')!
      // pending carries a row once the human wrote on it
      for (const row of board.rows) annotateBoardRow(hub, row.id, 'done my part')
      chooseSharedProjects(hub, { all: true, names: [] })
      recordSharedCards(hub, [{ kind: 'item', id: flagged.id, project, links: [{ path: '/tmp/x/spec.md', real_path: '/private/tmp/x/spec.md' }] }], new Date().toISOString())
      recordSharedCards(hub, [{ kind: 'row', id: spec.id, project, links: [{ path: '/tmp/x/plan.pdf', real_path: '/private/tmp/x/plan.pdf' }] }], new Date().toISOString())
      updateSharedCopy(hub, '/private/tmp/x/spec.md', 'waiting', { state: 'shared', link: 'http://127.0.0.1:9/file/d/abc/view', remote_id: 'abc' })
      updateSharedCopy(hub, '/private/tmp/x/plan.pdf', 'waiting', { state: 'failed', reason: 'too_large' })

      const after = await call('pending', {})
      const byId = new Map(after.items.map((it: { id: string }) => [it.id, it]))
      expect((byId.get(flagged.id) as Record<string, unknown>).shared_files).toEqual([{ path: '/tmp/x/spec.md', state: 'shared', link: 'http://127.0.0.1:9/file/d/abc/view' }])
      expect(byId.get(other.id)).toEqual(before.items.find((it: { id: string }) => it.id === other.id))
      const rows = new Map(after.rows.map((r: { label: string }) => [r.label, r]))
      expect((rows.get('Spec') as Record<string, unknown>).shared_files).toEqual([{ path: '/tmp/x/plan.pdf', state: 'failed', reason: 'too_large' }])
      expect(rows.get('Plain')).not.toHaveProperty('shared_files')

      const read = await call('board_get', { title: 'files' })
      expect(read.rows.find((r: { label: string }) => r.label === 'Spec').shared_files).toEqual([{ path: '/tmp/x/plan.pdf', state: 'failed', reason: 'too_large' }])
      expect(read.rows.find((r: { label: string }) => r.label === 'Plain')).not.toHaveProperty('shared_files')
      expect(JSON.stringify(await call('board_get', {}))).not.toContain('shared_files')

      // a waiting copy while the sign-in needs reconnecting says so
      updateSharedCopy(hub, '/private/tmp/x/plan.pdf', 'failed', { state: 'waiting', reason: null })
      setSharedConnection(hub, { state: 'needs_reconnect' })
      const again = await call('board_get', { title: 'files' })
      expect(again.rows.find((r: { label: string }) => r.label === 'Spec').shared_files).toEqual([{ path: '/tmp/x/plan.pdf', state: 'waiting', reason: 'needs_reconnect' }])
      hub.close()
    } finally {
      await c1.close()
    }
  }, 20000)
})
