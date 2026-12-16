// Issue #638 (P1): what each client's tools/list says. The watch launch words are for Copilot and
// OpenCode only; Claude Code and a client we do not know get none of them. The subagent rule, the
// every-turn status rule and the pending reading rules are on every client, because a subagent sees
// only tool text.
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { buildMcpServer } from '../src/mcp.js'
import { openDb } from '../src/store.js'
import { quietPlace } from './quiet-place.js'
import { scratchDir } from './scratch.js'

async function toolsFor(name: string): Promise<Map<string, Tool>> {
  const db = openDb(join(scratchDir('mcp-tool-text-'), 'inbox.db'))
  const server = buildMcpServer(db, process.cwd(), { place: quietPlace })
  const client = new Client({ name, version: 'test' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    return new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]))
  } finally {
    await client.close()
    await server.close()
    db.close()
  }
}

const description = (tools: Map<string, Tool>, name: string): string => tools.get(name)!.description ?? ''

const SUBAGENT_STATUS = 'Top-level agent only: a subagent never calls status, because it shares its parent\'s session and would replace the parent\'s claim.'
const SUBAGENT_ASKS = 'Top-level agent only: a subagent returns its asks to its parent instead.'
const STATUS_EVERY_TURN = 'Claim doing at the start of every turn that does real work, follow-up turns after done included, and update it at phase changes inside the turn (entering a new phase, fanning out subagents, wrapping up), never on a timer or per step.'
const STATUS_DONE = 'Call with done:true when the turn\'s work ends (a follow-up turn claims again; while a listed child still runs past the turn, keep the claim instead)'
const PENDING_FIRST = 'Poll for human responses in this project — the ONE polling call. Call it first, at the start of each human turn, and between work steps.'
const PENDING_REPLY = 'An answered question carries reply (an option label or free text: follow it either way) and any reply_context the human attached.'
const PENDING_DELIVERED = 'If a message\'s delivered_at predates this conversation, check whether it was already done before repeating side effects.'
const PENDING_SHARED = 'Items and rows may list shared_files, the copies Agent Inbox made of files a card names: if one\'s reason is needs_reconnect, tell the person "Google needs you to connect again: Settings → Shared location.", and never upload files or paste share links yourself.'

const BOARD_WATCH = 'Copilot and OpenCode: a new blocked action returns a host-owned watch (board_upsert: watches). Launch each returned shell_command at once as a detached background task (OpenCode: the shell tool with background true), follow its on_completion, and re-arm with board_get({title, watch:true}) after a timeout or session restart.'
const FLAG_WATCH = 'Copilot and OpenCode: the result carries a watch. Run its shell_command at once as a detached background task (OpenCode: the shell tool with background true), end your turn, and on completion call pending() as its on_completion says; a timeout is not an answer.'
const PENDING_WATCH = 'Copilot and OpenCode: with no message waiting the reply may carry message_watch; the top-level agent launches its shell_command as a detached background task (OpenCode: the shell tool with background true) before ending its turn.'
const STATUS_WATCH = '; for Copilot and OpenCode it may return message_watch, which you launch as pending() describes'

describe('tools/list per client (#638)', () => {
  it.each(['claude-code', 'copilot', 'opencode', 'some-other-client'])('%s: the subagent rule, the status rule and the pending reading rules', async (name) => {
    const tools = await toolsFor(name)

    const status = description(tools, 'status')
    // H2: right after the first sentence, before anything else is said about calling it
    expect(status).toContain('or attention (use flag). ' + SUBAGENT_STATUS + ' ' + STATUS_EVERY_TURN)
    // T8
    expect(status).toContain(STATUS_DONE)
    expect(status).not.toContain('PHASE changes only')
    expect(status).not.toContain('when the effort ends')
    expect(status).toContain('send done:true')
    expect(status).toContain('after ~30 minutes with no MCP calls')

    for (const tool of ['flag', 'board_upsert']) expect(description(tools, tool).endsWith(' ' + SUBAGENT_ASKS), tool).toBe(true)

    // T8b
    const pending = description(tools, 'pending')
    expect(pending.startsWith(PENDING_FIRST + ' ')).toBe(true)
    expect(pending).toContain(PENDING_REPLY)
    expect(pending).toContain('then ack it. ' + PENDING_DELIVERED)
    expect(pending).toContain(PENDING_SHARED)

    // T6: no promise of a hook that opens requests, and no reason list
    const request = description(tools, 'request')
    expect(request).not.toContain('UNFILED')
    expect(request).not.toContain('too_many_open')
    expect(request).toContain('A subagent never files, updates or closes a request')
  })

  it.each(['claude-code', 'some-other-client'])('%s: no watch launch words and no board_get watch property', async (name) => {
    const tools = await toolsFor(name)
    for (const tool of ['flag', 'pending', 'status', 'board_upsert', 'board_row', 'board_advance', 'board_get']) {
      const text = description(tools, tool)
      expect(text, tool).not.toMatch(/Copilot|OpenCode/)
      expect(text, tool).not.toMatch(/shell_command|message_watch|detached/)
    }
    expect(description(tools, 'status')).not.toContain(STATUS_WATCH)
    expect(tools.get('board_get')!.inputSchema.properties).not.toHaveProperty('watch')
    expect(tools.get('board_get')!.inputSchema.properties).toHaveProperty('title')
    expect(tools.get('board_get')!.inputSchema.properties).toHaveProperty('full')
  })

  // github/autopilot: the Copilot app's Projects and sessions read as Copilot (#767)
  it.each(['copilot', 'opencode', 'github/autopilot'])('%s: the short launch steps at each call site', async (name) => {
    const tools = await toolsFor(name)
    for (const tool of ['board_upsert', 'board_row', 'board_advance']) expect(description(tools, tool), tool).toContain(BOARD_WATCH)
    expect(description(tools, 'board_upsert').endsWith(' ' + BOARD_WATCH + ' ' + SUBAGENT_ASKS)).toBe(true)
    for (const tool of ['board_row', 'board_advance']) expect(description(tools, tool).endsWith(' ' + BOARD_WATCH), tool).toBe(true)
    expect(description(tools, 'flag')).toContain(FLAG_WATCH)
    expect(description(tools, 'pending')).toContain(PENDING_WATCH)
    expect(description(tools, 'status')).toContain(STATUS_WATCH)
    // the longer wording is gone
    for (const tool of ['flag', 'pending', 'board_upsert', 'board_row', 'board_advance']) {
      expect(description(tools, tool), tool).not.toContain('the MCP server never launches it')
      expect(description(tools, tool), tool).not.toContain('launch contract')
    }
    expect(tools.get('board_get')!.inputSchema.properties).toHaveProperty('watch')
  })

  it('a Claude Code tool list leaves out the launch text a Copilot one carries, about 1,900 characters', async () => {
    const claude = JSON.stringify([...(await toolsFor('claude-code')).values()]).length
    const copilot = JSON.stringify([...(await toolsFor('copilot')).values()]).length
    expect(copilot - claude).toBeGreaterThan(1800)
  })
})
