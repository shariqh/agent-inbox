// test/logs.test.ts — Help → Logs reads this Mac's log files: the tail only, never a link, no control bytes.
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readLogs } from '../src/logs.js'
import { scratchDir } from './scratch.js'

function layout() {
  const hub = scratchDir('logs-hub-')
  const mesh = scratchDir('logs-mesh-')
  return { hub, mesh, dbPath: join(hub, 'inbox.db'), logs: join(mesh, 'mesh', 'logs') }
}

const put = (file: string, text: string, at?: number) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
  if (at !== undefined) utimesSync(file, at, at)
}

describe('readLogs', () => {
  it('reads the last 64 KiB and drops the partial first line', () => {
    const { hub, dbPath, mesh } = layout()
    const lines = Array.from({ length: 4000 }, (_, i) => `line ${String(i).padStart(5, '0')} of the wake hook log`)
    put(join(hub, 'hook.log'), `${lines.join('\n')}\n`)
    const [entry] = readLogs({ dbPath, meshDirs: [mesh] })
    expect(entry).toMatchObject({ id: 'hook', title: 'Wake hooks', cut: true })
    expect(entry!.text.length).toBeLessThanOrEqual(65536)
    expect(entry!.text.length).toBeGreaterThan(60000)
    expect(entry!.text.startsWith('line ')).toBe(true)
    expect(entry!.text.split('\n').every((line) => line === '' || /^line \d{5} of the wake hook log$/.test(line))).toBe(true)
    expect(entry!.text.endsWith('line 03999 of the wake hook log\n')).toBe(true)
  })

  it('keeps a small file whole and says it was not cut', () => {
    const { hub, dbPath, mesh } = layout()
    put(join(hub, 'hook.log'), 'one\ntwo\n')
    expect(readLogs({ dbPath, meshDirs: [mesh] })).toEqual([{ id: 'hook', title: 'Wake hooks', text: 'one\ntwo\n', cut: false }])
  })

  it('drops control characters but keeps newlines and tabs', () => {
    const { hub, dbPath, mesh } = layout()
    put(join(hub, 'hook.log'), 'a\u0000b\u001b[31mred\u0007\tc\r\nd\u007fe\u0085f\n')
    expect(readLogs({ dbPath, meshDirs: [mesh] })[0]!.text).toBe('ab[31mred\tc\ndef\n')
  })

  it('gives no entry for a missing file', () => {
    const { dbPath, mesh } = layout()
    expect(readLogs({ dbPath, meshDirs: [mesh] })).toEqual([])
  })

  it('skips a symlink and a folder named like a log', () => {
    const { hub, mesh, dbPath, logs } = layout()
    const secret = join(scratchDir('logs-secret-'), 'secret.txt')
    put(secret, 'not a log\n')
    symlinkSync(secret, join(hub, 'hook.log'))
    mkdirSync(logs, { recursive: true })
    symlinkSync(secret, join(logs, 'orchard-agent.log'))
    mkdirSync(join(logs, 'kitchen-agent.log'))
    put(join(logs, 'garden-agent.log'), 'ok\n')
    const launch = join(hub, 'launches', 'aaaa')
    mkdirSync(launch, { recursive: true })
    symlinkSync(secret, join(launch, 'driver.log'))
    mkdirSync(join(hub, 'launches', 'bbbb', 'driver.log'), { recursive: true })
    const entries = readLogs({ dbPath, meshDirs: [mesh] })
    expect(entries.map((e) => e.id)).toEqual(['agent-garden'])
    expect(JSON.stringify(entries)).not.toContain('not a log')
  })

  it('skips a linked logs folder and a linked launches folder', () => {
    const { hub, mesh, dbPath } = layout()
    const elsewhere = scratchDir('logs-elsewhere-')
    put(join(elsewhere, 'studio-agent.log'), 'studio\n')
    put(join(elsewhere, 'one', 'driver.log'), 'driver\n')
    mkdirSync(join(mesh, 'mesh'), { recursive: true })
    symlinkSync(elsewhere, join(mesh, 'mesh', 'logs'))
    symlinkSync(elsewhere, join(hub, 'launches'))
    expect(readLogs({ dbPath, meshDirs: [mesh] })).toEqual([])
  })

  it('orders hook, agents, then the three newest sessions', () => {
    const { hub, mesh, dbPath, logs } = layout()
    put(join(hub, 'hook.log'), 'hook\n')
    put(join(logs, 'orchard-agent.log'), 'orchard\n')
    put(join(logs, 'garden-agent.log'), 'garden\n')
    put(join(logs, 'not-a-log.txt'), 'ignored\n')
    const base = Date.UTC(2026, 11, 1) / 1000
    for (const [id, days] of [['s1', 1], ['s2', 5], ['s3', 3], ['s4', 4], ['s5', 2]] as const) {
      put(join(hub, 'launches', id, 'driver.log'), `driver ${id}\n`, base + days * 86400)
    }
    const entries = readLogs({ dbPath, meshDirs: [mesh] })
    expect(entries.map((e) => e.id)).toEqual(['hook', 'agent-garden', 'agent-orchard', 'session-s3', 'session-s4', 'session-s2'])
    expect(entries.slice(1, 3).map((e) => e.title)).toEqual(['garden', 'orchard'])
    expect(entries.slice(3).map((e) => e.text)).toEqual(['driver s3\n', 'driver s4\n', 'driver s2\n'])
    for (const entry of entries.slice(3)) expect(entry.title).toMatch(/^Started session, \S/)
  })

  it('reads the agent logs of every mesh folder, the first folder naming an agent winning', () => {
    const { hub, mesh, dbPath, logs } = layout()
    const other = scratchDir('logs-other-')
    put(join(logs, 'garden-agent.log'), 'first\n')
    put(join(other, 'mesh', 'logs', 'garden-agent.log'), 'second\n')
    put(join(other, 'mesh', 'logs', 'kitchen-agent.log'), 'kitchen\n')
    const entries = readLogs({ dbPath: join(hub, 'inbox.db'), meshDirs: [mesh, other] })
    expect(entries.map((e) => [e.id, e.text])).toEqual([['agent-garden', 'first\n'], ['agent-kitchen', 'kitchen\n']])
  })
})
