// copilotPost against something planted in its call folder (Copilot as a model server). A fixed
// random source names the call folder before the call, and a hook on mkdirSync plants a file or a
// symlink at the agent file's path once home/agents exists, as another process of the same user
// could. The agent file is created exclusively and follows no link: the call refuses, runs nothing,
// writes nothing through the link and leaves no folder of its own behind.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestBody } from '../src/backend.js'
import { copilotPost } from '../src/copilot-post.js'
import { fakeCopilot } from './copilot-fake.js'

const hooks = vi.hoisted(() => ({ afterMkdir: undefined as ((path: string) => void) | undefined, fixedHex: undefined as string | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const mkdirSync = ((path: string, options?: unknown) => {
    const made = fs.mkdirSync(path, options as Parameters<typeof fs.mkdirSync>[1])
    hooks.afterMkdir?.(String(path))
    return made
  }) as typeof fs.mkdirSync
  return { ...fs, mkdirSync, default: { ...fs, mkdirSync } }
})
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  const randomBytes = ((size: number) => (hooks.fixedHex === undefined ? crypto.randomBytes(size) : Buffer.from(hooks.fixedHex, 'hex'))) as typeof crypto.randomBytes
  return { ...crypto, randomBytes, default: { ...crypto, randomBytes } }
})

const made: string[] = []
afterEach(() => {
  hooks.afterMkdir = undefined
  hooks.fixedHex = undefined
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

const URL_ANY = new URL('http://127.0.0.1:9/copilot/v1/chat/completions')
const BODY = requestBody({ baseUrl: 'http://127.0.0.1:9/copilot', model: 'gpt-6-luna', sampling: { temperature: 0.2, top_p: 0.9, presence_penalty: 0 } }, [{ role: 'system', content: 'SYSTEM planted-secret' }, { role: 'user', content: 'u' }], 512)
const reasonOf = (p: Promise<unknown>): Promise<string | undefined> => p.then(() => undefined, (e: { reason?: string }) => e.reason)
const HEX = '0123456789abcdef'

describe('copilotPost and a planted call folder (Copilot as a model server)', () => {
  it('a call folder that already exists is refused: nothing runs', async () => {
    const f = fakeCopilot({ stdout: 'answer\n' })
    made.push(f.dir)
    const root = scratch('copilot-root-')
    hooks.fixedHex = HEX
    mkdirSync(join(root, HEX), { mode: 0o700 })
    expect(await reasonOf(copilotPost({ program: f.program, env: { PATH: '/usr/bin:/bin' }, root })(URL_ANY, BODY, {}, { timeoutMs: 10_000 }))).toBe('unreachable')
    expect(f.seen()).toEqual([])
  })

  for (const plant of ['a file', 'a symlink'] as const) {
    it(`${plant} at the agent file's path is refused: nothing runs, nothing is written through it, and the call folder is removed`, async () => {
      const f = fakeCopilot({ stdout: 'answer\n' })
      made.push(f.dir)
      const root = scratch('copilot-root-')
      const elsewhere = scratch('copilot-elsewhere-')
      const target = join(elsewhere, 'target.txt')
      writeFileSync(target, 'untouched')
      hooks.fixedHex = HEX
      const agentFile = join(root, HEX, 'home', 'agents', 'inbox.agent.md')
      hooks.afterMkdir = (path) => {
        if (path !== join(root, HEX, 'home', 'agents')) return
        if (plant === 'a file') writeFileSync(agentFile, 'planted')
        else symlinkSync(target, agentFile)
      }
      expect(await reasonOf(copilotPost({ program: f.program, env: { PATH: '/usr/bin:/bin' }, root })(URL_ANY, BODY, {}, { timeoutMs: 10_000 }))).toBe('unreachable')
      expect(f.seen()).toEqual([])
      expect(readFileSync(target, 'utf8')).toBe('untouched')
      expect(lstatSync(target).isFile()).toBe(true)
      // set-up failed half-way: the folder it had made is gone
      expect(existsSync(join(root, HEX))).toBe(false)
      expect(readdirSync(root)).toEqual([])
    })
  }
})
