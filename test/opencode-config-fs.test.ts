// The config writer's last steps, with the file system made to misbehave (review of #714):
// a write that stops short, an owner that cannot be kept, and an edit by someone else
// between the read and the rename. node:fs is mocked for this file alone.
import { chmodSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { opencodeEntry, setOpencodeServer } from '../scripts/opencode-config.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

const knobs = vi.hoisted(() => ({
  shortWrite: false,
  failChown: false,
  onFsync: null as null | (() => void),
  stagedModes: [] as number[],
  failUnlink: false,
}))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const writeSync = (fd: number, data: string | NodeJS.ArrayBufferView, ...rest: number[]): number => {
    knobs.stagedModes.push(real.fstatSync(fd).mode & 0o777)
    if (!knobs.shortWrite) return (real.writeSync as (...args: unknown[]) => number)(fd, data, ...rest)
    // at most five bytes a call, as a write to a full or slow device may do
    if (typeof data === 'string') return real.writeSync(fd, data.slice(0, 5))
    const [offset = 0, length = data.byteLength - offset] = rest
    return real.writeSync(fd, data, offset, Math.min(5, length))
  }
  const fsyncSync = (fd: number): void => {
    const hook = knobs.onFsync
    knobs.onFsync = null
    hook?.()
    real.fsyncSync(fd)
  }
  const fchownSync = (fd: number, uid: number, gid: number): void => {
    if (knobs.failChown) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    real.fchownSync(fd, uid, gid)
  }
  const unlinkSync = (path: string): void => {
    if (knobs.failUnlink && String(path).includes('.opencode-config.')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    real.unlinkSync(path)
  }
  const mocked = { ...real, writeSync, fsyncSync, fchownSync, unlinkSync }
  return { ...mocked, default: mocked }
})

afterEach(() => {
  Object.assign(knobs, { shortWrite: false, failChown: false, onFsync: null, stagedModes: [], failUnlink: false })
  removeScratchDirs()
})

const ENTRY = opencodeEntry('/n/node', '/e/mcp-server.js')
const BEFORE = '{\n  "model": "a"\n}\n'

function seeded(): string {
  const path = join(scratchDir('ai707-fs-'), 'opencode.json')
  writeFileSync(path, BEFORE)
  chmodSync(path, 0o644)
  return path
}

describe('the config writer when the file system misbehaves (#714 review)', () => {
  it('writes every byte even when each write stops short', () => {
    const path = seeded()
    knobs.shortWrite = true

    setOpencodeServer(path, ENTRY)

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ model: 'a', mcp: { servers: { 'agent-inbox': ENTRY } } })
  })

  it('stages the new copy at 0600, then gives it the original mode', () => {
    const path = seeded()

    setOpencodeServer(path, ENTRY)

    expect(knobs.stagedModes[0]).toBe(0o600)
    expect(statSync(path).mode & 0o777).toBe(0o644)
  })

  it('refuses, changing nothing, when the new copy cannot be given the original owner', () => {
    const path = seeded()
    knobs.failChown = true

    expect(() => setOpencodeServer(path, ENTRY)).toThrow(`${path} could not be given its owner and group; nothing was changed`)
    expect(readFileSync(path, 'utf8')).toBe(BEFORE)
    expect(readdirSync(dirname(path))).toEqual(['opencode.json'])
  })

  it('refuses, keeping the other edit, when the file changes between the read and the rename', () => {
    const path = seeded()
    const theirs = '{\n  "model": "b"\n}\n'
    knobs.onFsync = () => writeFileSync(path, theirs)

    expect(() => setOpencodeServer(path, ENTRY)).toThrow(`${path} changed while it was being edited; run again`)
    expect(readFileSync(path, 'utf8')).toBe(theirs)
    expect(readdirSync(dirname(path))).toEqual(['opencode.json'])
  })

  it('refuses, keeping the other file, when one appears where it was creating one', () => {
    const path = join(scratchDir('ai707-fs-'), 'opencode.json')
    const theirs = '{"model": "b"}\n'
    knobs.onFsync = () => writeFileSync(path, theirs)

    expect(() => setOpencodeServer(path, ENTRY)).toThrow(`${path} changed while it was being edited; run again`)
    expect(readFileSync(path, 'utf8')).toBe(theirs)
    expect(readdirSync(dirname(path))).toEqual(['opencode.json'])
  })

  // round 2 (#714 review): a file with the very same bytes that wins the race is still someone else's
  it('refuses when another file with the same bytes wins the race to create it', () => {
    const probe = join(scratchDir('ai707-fs-'), 'opencode.json')
    setOpencodeServer(probe, ENTRY)
    const same = readFileSync(probe, 'utf8')
    const path = join(scratchDir('ai707-fs-'), 'opencode.json')
    knobs.onFsync = () => writeFileSync(path, same)

    expect(() => setOpencodeServer(path, ENTRY)).toThrow('changed while it was being edited')
    expect(readdirSync(dirname(path))).toEqual(['opencode.json'])
  })

  it('refuses, keeping the other mode, when the file is chmodded between the read and the rename', () => {
    const path = seeded()
    knobs.onFsync = () => chmodSync(path, 0o600)

    expect(() => setOpencodeServer(path, ENTRY)).toThrow(`${path} changed while it was being edited; run again`)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readFileSync(path, 'utf8')).toBe(BEFORE)
  })

  it('refuses when the file is not what the caller snapshotted, or exists when it expected none', () => {
    const path = seeded()
    const snapshot = join(scratchDir('ai707-fs-'), 'snapshot')
    writeFileSync(snapshot, '{"model": "older"}\n')

    expect(() => setOpencodeServer(path, ENTRY, { snapshot })).toThrow(`${path} changed while it was being edited; run again`)
    expect(() => setOpencodeServer(path, ENTRY, { absent: true })).toThrow(`${path} changed while it was being edited; run again`)
    expect(readFileSync(path, 'utf8')).toBe(BEFORE)
    writeFileSync(snapshot, BEFORE)
    expect(setOpencodeServer(path, ENTRY, { snapshot })).toBe(true)
  })
})

describe('a leftover temporary file after a successful publish (#715)', () => {
  it('is a warning, not a failed publish, when the new file was linked in', () => {
    const path = join(scratchDir('ai715-fs-'), 'opencode.json')
    knobs.failUnlink = true
    const warned = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    let written: boolean
    let said: unknown[][]
    try {
      written = setOpencodeServer(path, ENTRY)
      said = [...warned.mock.calls]
    } finally {
      warned.mockRestore()
    }
    expect(written).toBe(true)

    expect(JSON.parse(readFileSync(path, 'utf8')).mcp.servers['agent-inbox']).toEqual(ENTRY)
    const [leftover] = readdirSync(dirname(path)).filter((name) => name.startsWith('.opencode-config.'))
    expect(said).toEqual([[`warning: ${path} was written, but ${join(dirname(path), leftover!)} could not be removed\n`]])
  })
})
