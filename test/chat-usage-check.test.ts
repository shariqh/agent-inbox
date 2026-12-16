// #693 question 9: the read-only check command prints counts and its own cost, never text.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { COPILOT_CHAT, copilotChat, opencodeDb } from './usage-tools-fixture.js'

afterEach(() => removeScratchDirs())

const REPO = join(import.meta.dirname, '..')
const S = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const asst = (id: string, out: number) => JSON.stringify({
  type: 'assistant', timestamp: '2026-12-14T10:00:00.000Z',
  message: { id, model: 'claude-secret-model', content: [{ type: 'text', text: 'SECRET reply' }], usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 0, output_tokens: out } },
}) + '\n'

const record = (id: string, out: number, content: unknown[]) => JSON.stringify({
  type: 'assistant', timestamp: '2026-12-14T10:00:00.000Z',
  message: { id, model: 'claude-secret-model', content, usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, output_tokens: out } },
}) + '\n'
const text = (n: number, word = 'SECRETTEXT') => ({ type: 'text', text: word.repeat(Math.ceil(n / word.length)).slice(0, n) })

describe('npm run usage:check (#693)', () => {
  it('prints counts and cost only: no path, project, id, model or text, and writes nothing', () => {
    const h = scratchDir('usage-check-')
    const dir = join(h, '.claude', 'projects', '-Users-example-dev-garden')
    put(join(dir, `${S}.jsonl`), asst('msg_SECRETID', 1) + asst('msg_SECRETID', 5) + asst('msg_B', 40))
    put(join(dir, S, 'subagents', 'agent-x.jsonl'), asst('msg_C', 120))
    const listing = () => JSON.stringify(readdirSync(h, { recursive: true }).map((f) => [f, statSync(join(h, String(f))).mtimeMs]))
    const before = listing()
    const run = spawnSync(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'chat-usage-check.ts'), '--home', h], { cwd: REPO, encoding: 'utf8', timeout: 60_000 })
    expect(run.status, run.stderr).toBe(0)
    const out = run.stdout
    expect(out).toContain('Transcripts: 1 chats, 1 subagent files')
    expect(out).toContain('Assistant records: 4, message ids: 3, records repeating an id: 1')
    expect(out).toContain('Records with a higher output count than an earlier record of the same id: 1')
    expect(out).toContain('Messages whose output count is 5 or less: 1')
    expect(out).toContain('Tokens: 6,030 in (input 30, cache write 6,000, cache read 0), 165 out')
    expect(out).toMatch(/Cost: 2 file reads [^,]*, \d+ MB read in [\d.]+ s/)
    expect(out).toMatch(/Longest event-loop stall: [\d,]+ ms/)
    expect(out).toMatch(/Peak memory above start: [\d,]+ MB/)
    expect(out).not.toMatch(/SECRET|msg_|garden|example|claude-secret|\/|agent-x/i)
    expect(listing()).toBe(before)
  }, 90_000)

  it('prints Copilot\'s and OpenCode\'s counts too, with no path, name or text (release 2)', () => {
    const h = scratchDir('usage-check-tools-')
    const now = Date.now()
    copilotChat(h, COPILOT_CHAT, [[now - 3 * 3_600_000, 1000, 50], [now - 3_600_000, 2500, 90]])
    opencodeDb(join(h, '.local', 'share', 'opencode', 'opencode.db'), [['ses_a', '/w/garden', now - 3_600_000, 100, 10, 5, 1000]])
    const run = spawnSync(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'chat-usage-check.ts'), '--home', h], { cwd: REPO, encoding: 'utf8', timeout: 60_000 })
    expect(run.status, run.stderr).toBe(0)
    const out = run.stdout
    expect(out).toContain('Logs: 1, chats with a shutdown: 1, shutdowns (resume legs): 2, no shutdown yet: 0, not counted: 0, still counting: 0')
    expect(out).toContain('Tokens: 2,500 in (cache read 0, cache write 0), 90 out; of which subagents 0 in, 0 out')
    expect(out).toContain('Database: read; sessions with tokens in the last 31 days: 1, messages counted: 1, sessions not counted: 0')
    expect(out).toContain('Tokens over those 31 days: 1,100 in, 15 out')
    expect(out).not.toMatch(/SECRET|garden|example|ses_a|model-a|\//i)
  }, 90_000)

  it('refuses anything but --home with an absolute folder', () => {
    for (const args of [['--home'], ['--home', 'relative'], ['--other', '/x']]) {
      const run = spawnSync(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'chat-usage-check.ts'), ...args], { cwd: REPO, encoding: 'utf8', timeout: 60_000 })
      expect(run.status, args.join(' ')).toBe(2)
    }
  }, 90_000)

  it('prints the output figure from a second read: growth across records, a placeholder count, thinking', () => {
    const h = scratchDir('usage-check-out-')
    const dir = join(h, '.claude', 'projects', '-Users-example-dev-kitchen')
    put(join(dir, `${S}.jsonl`), [
      // grows across its records: 1, 1, then 40; 100 + 100 characters of text and a tool call's input of 18
      record('msg_grow', 1, [text(100)]), record('msg_grow', 1, [text(100)]), record('msg_grow', 40, [{ type: 'tool_use', name: 'ToolNameZ', input: { path: 'orchard' } }]),
      // 250 characters under an out of 2: a placeholder
      record('msg_flat', 2, [text(250)]),
      // thinking: out 80 on both records, 90 and 30 characters of visible output
      record('msg_think', 80, [{ type: 'thinking', thinking: 'SECRETTHOUGHT' }, text(90)]), record('msg_think', 80, [text(30)]),
      'not json at all but "assistant"\n',
    ].join(''))
    put(join(dir, S, 'subagents', 'agent-x.jsonl'), record('msg_sub', 20, [text(60)]))
    const run = spawnSync(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'chat-usage-check.ts'), '--home', h], { cwd: REPO, encoding: 'utf8', timeout: 60_000 })
    expect(run.status, run.stderr).toBe(0)
    const out = run.stdout
    const section = out.slice(out.indexOf('Output figure'))
    expect(section).toContain('Assistant messages counted: 4 (the counter above: 4), with more than one record: 2')
    expect(section).toContain('output count changed across the records: 1; total out as first seen 103, as kept (largest) 142')
    expect(section).toContain('Without a thinking block: 3 messages, 528 characters of visible output, 62 out tokens, 8.5 characters per out token')
    expect(section).toContain('out 5 or less while writing 200 or more characters: 1')
    expect(section).toContain('With a thinking block (out tokens include thinking): 1 messages, 120 characters of visible output, 80 out tokens, 1.5 characters per out token')
    expect(section).toContain('Lines too long to read: 0')
    expect(out).not.toMatch(/SECRET|msg_|kitchen|example|orchard|claude-secret|\/|agent-x|ToolNameZ/i)
  }, 90_000)

  it('reads no symlinked transcript and skips a line past the limit', () => {
    const h = scratchDir('usage-check-guard-')
    const dir = join(h, '.claude', 'projects', '-Users-example-dev-laptop')
    put(join(dir, `${S}.jsonl`), record('msg_a', 7, [text(10)]) + '"assistant"' + 'x'.repeat(9 * 1024 * 1024) + '\n' + record('msg_b', 9, [text(10)]))
    const link = '1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    put(join(h, 'elsewhere.jsonl'), record('msg_c', 500, [text(10)]))
    symlinkSync(join(h, 'elsewhere.jsonl'), join(dir, `${link}.jsonl`))
    const run = spawnSync(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'chat-usage-check.ts'), '--home', h], { cwd: REPO, encoding: 'utf8', timeout: 60_000 })
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain('Assistant messages counted: 2 (the counter above: 2)')
    expect(run.stdout).toContain('total out as first seen 16, as kept (largest) 16')
    expect(run.stdout).toContain('Lines too long to read: 1')
  }, 90_000)
})
