// #786: a failed or timed out test that started the fake copilot (and the stubborn child its loader
// starts) must not leave either behind. The fixture runs as its own vitest run, as a failing run would.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const MESH = join(dirname(fileURLToPath(import.meta.url)), '..')
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

it('the fake copilot and its child are gone after a failing and a timed out test', async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'copilot-leak-')), 'pids')
  const run = spawnSync(process.execPath, [join(MESH, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--config', 'test/fixtures/leak-vitest.config.ts'], {
    cwd: MESH, encoding: 'utf8', env: { ...process.env, LEAK_FIXTURE_OUT: out }, timeout: 60_000,
  })
  const pids = (() => { try { return readFileSync(out, 'utf8').split(/\s+/).filter(Boolean).map(Number) } catch { return [] } })()
  try {
    // both fixture tests failed, as intended, and each started a fake and a child
    expect(run.stdout + run.stderr).toMatch(/2 failed/)
    expect(pids).toHaveLength(4)
    for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 50))
    expect(pids.filter(alive)).toEqual([])
  } finally {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  }
}, 90_000)
