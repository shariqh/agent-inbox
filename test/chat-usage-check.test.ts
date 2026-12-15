// #693 question 9: the read-only check command prints counts and its own cost, never text.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeScratchDirs, scratchDir } from './scratch.js'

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

  it('refuses anything but --home with an absolute folder', () => {
    for (const args of [['--home'], ['--home', 'relative'], ['--other', '/x']]) {
      const run = spawnSync(process.execPath, ['--import', 'tsx', join(REPO, 'src', 'chat-usage-check.ts'), ...args], { cwd: REPO, encoding: 'utf8', timeout: 60_000 })
      expect(run.status, args.join(' ')).toBe(2)
    }
  }, 90_000)
})
