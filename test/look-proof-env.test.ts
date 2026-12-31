// test/look-proof-env.test.ts: the proof tool's run folder, closed environments and guard
// (scripts/look-proof/env.mjs). Every forbidden root here comes from a fake home inside the
// scratch folder, so nothing reads the real home.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHROME_ARGS,
  FIXED_ENV,
  FORBIDDEN_PORTS,
  PORT_RANGE,
  UnsafeRunError,
  assertSafe,
  busyRefusal,
  busyStart,
  checkAttach,
  checkOutside,
  checkPort,
  checkRun,
  childEnv,
  chromeEnv,
  commandOf,
  forbiddenRoots,
  idleShare,
  leftAlone,
  startedOf,
  isOurProcess,
  macPaths,
  makeRun,
  pickPort,
  recordPid,
  releasePorts,
  resolvedPath,
  sampleIdle,
  startChrome,
  stopRecorded,
} from '../scripts/look-proof/env.mjs'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(removeScratchDirs)
afterEach(vi.unstubAllEnvs)

const CHILD_KEYS = [
  'AGENT_INBOX_DB', 'AGENT_INBOX_GH', 'AGENT_INBOX_MACHINE', 'AGENT_INBOX_MESH_DIR', 'AGENT_INBOX_OWNER_TOKEN',
  'AGENT_INBOX_PORT', 'AGENT_INBOX_RUNTIME_ROOT', 'HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'TMPDIR', 'TZ', 'USER',
]
const COMBO = 'home-today-this-mac-dark-1440x900'

/** A scratch root with a fake home whose .agent-inbox is a real folder, and the forbidden roots of that home. */
function setup(): { root: string; forbidden: string[] } {
  const root = scratchDir('look-proof-env-')
  mkdirSync(join(root, 'fakehome', '.agent-inbox'), { recursive: true })
  return { root, forbidden: forbiddenRoots([join(root, 'fakehome')]) }
}

function laptopEnv(runRoot: string, port = 4400, combo = COMBO): Record<string, string> {
  return childEnv({ runRoot, combo, mac: 'laptop', port, ownerToken: 'owner-token' })
}

describe('constants', () => {
  it('pins the port range and the forbidden ports', () => {
    expect(PORT_RANGE).toEqual({ from: 4400, to: 4499 })
    expect(FORBIDDEN_PORTS).toEqual([4319, 4392, 4420, 4421])
    expect(Object.isFrozen(PORT_RANGE)).toBe(true)
    expect(Object.isFrozen(FORBIDDEN_PORTS)).toBe(true)
  })
})

describe('macPaths', () => {
  it('puts each Mac in its own folder inside the combination\'s folder and shares tmp', () => {
    expect(macPaths('/r', COMBO, 'studio')).toEqual({
      home: `/r/${COMBO}/studio/home`, db: `/r/${COMBO}/studio/db/inbox.db`, mesh: `/r/${COMBO}/studio/mesh`,
      runtime: `/r/${COMBO}/studio/runtime`, work: `/r/${COMBO}/studio/work`, tmp: '/r/tmp',
    })
  })

  it('refuses a combination id that is not one plain folder name, or names a shared folder', () => {
    for (const combo of ['', '..', '.', 'a/b', '../x', 'A-b', 'tmp', 'chrome', 'chrome-home', '-x']) {
      expect(() => macPaths('/r', combo, 'laptop'), combo).toThrow(UnsafeRunError)
    }
  })
})

describe('childEnv', () => {
  it('childEnv copies nothing else from process.env', () => {
    const { root } = setup()
    vi.stubEnv('LOOK_PROOF_SENTINEL', 'x')
    vi.stubEnv('XDG_DATA_HOME', '/x')
    const env = laptopEnv(root)
    expect(Object.keys(env).sort()).toEqual(CHILD_KEYS)
    expect(env.HOME).toBe(`${root}/${COMBO}/laptop/home`)
    expect(env).toMatchObject({
      TZ: 'UTC', TMPDIR: `${root}/tmp`, AGENT_INBOX_DB: `${root}/${COMBO}/laptop/db/inbox.db`, AGENT_INBOX_PORT: '4400',
      AGENT_INBOX_MACHINE: 'laptop', AGENT_INBOX_GH: '/usr/bin/false', AGENT_INBOX_OWNER_TOKEN: 'owner-token',
    })
  })

  it('takes the attach database and the PATH it is given', () => {
    const env = childEnv({ runRoot: '/r', combo: COMBO, mac: 'studio', port: 4401, ownerToken: 't', path: '/usr/bin:/bin', db: '/t/r/db/inbox.db' })
    expect(env.PATH).toBe('/usr/bin:/bin')
    expect(env.AGENT_INBOX_DB).toBe('/t/r/db/inbox.db')
  })

  it('gives two combinations of one run no HOME, mesh folder, runtime root or database in common', () => {
    const { root, forbidden } = setup()
    const dark = laptopEnv(root, 4400, 'home-today-this-mac-dark-1440x900')
    const light = laptopEnv(root, 4401, 'home-today-this-mac-light-1440x900')
    for (const key of ['HOME', 'AGENT_INBOX_MESH_DIR', 'AGENT_INBOX_RUNTIME_ROOT', 'AGENT_INBOX_DB']) {
      expect(dark[key], key).not.toBe(light[key])
      expect(dark[key]!.startsWith(`${root}/home-today-this-mac-dark-1440x900/`), key).toBe(true)
      expect(light[key]!.startsWith(`${root}/home-today-this-mac-light-1440x900/`), key).toBe(true)
    }
    // the shared temporary folder is the one thing they keep in common
    expect(dark.TMPDIR).toBe(light.TMPDIR)
    expect(checkRun(dark, { runRoot: root, forbidden })).toEqual([])
    expect(checkRun(light, { runRoot: root, forbidden })).toEqual([])
  })

  it('fixes the four variables the MCP SDK would copy from the parent', () => {
    expect(FIXED_ENV).toEqual({ LOGNAME: 'owner', SHELL: '/usr/bin/false', TERM: 'dumb', USER: 'owner' })
    expect(Object.isFrozen(FIXED_ENV)).toBe(true)
    vi.stubEnv('LOGNAME', 'parent-logname')
    vi.stubEnv('SHELL', '/bin/parent-shell')
    vi.stubEnv('TERM', 'parent-term')
    vi.stubEnv('USER', 'parent-user')
    const env = laptopEnv('/r')
    expect(env).toMatchObject(FIXED_ENV)
    // what StdioClientTransport hands the server: the SDK's inherited variables, then the given environment over them
    const handed = { ...getDefaultEnvironment(), ...env }
    expect(Object.keys(handed).sort()).toEqual(CHILD_KEYS)
    expect(handed).toMatchObject(FIXED_ENV)
    expect(Object.values(handed).some((v) => v.startsWith('parent-') || v === '/bin/parent-shell')).toBe(false)
  })
})

describe('chromeEnv and CHROME_ARGS', () => {
  it('chromeEnv has exactly four keys, all inside the run folder', () => {
    const { root } = setup()
    vi.stubEnv('LOOK_PROOF_SENTINEL', 'x')
    const env = chromeEnv(root)
    expect(Object.keys(env).sort()).toEqual(['HOME', 'PATH', 'TMPDIR', 'TZ'])
    expect(env.HOME!.startsWith(`${root}/`)).toBe(true)
    expect(env.TMPDIR!.startsWith(`${root}/`)).toBe(true)
  })

  it('CHROME_ARGS is pinned to this exact list', () => {
    const { root } = setup()
    const args = CHROME_ARGS(4401, root)
    expect(args).toContain('--disable-background-networking')
    expect(args).toContain('--disable-crash-reporter')
    expect(args).toContain('--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE 127.0.0.1')
    expect(args).toContain(`--user-data-dir=${root}/chrome`)
    expect(args).toEqual([
      '--headless', '--remote-debugging-port=4401', `--user-data-dir=${root}/chrome`, '--no-first-run',
      '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', '--disable-background-networking',
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
      '--disable-breakpad', '--disable-crash-reporter', '--disable-client-side-phishing-detection',
      '--disable-component-extensions-with-background-pages', '--disable-default-apps', '--disable-extensions',
      '--disable-sync', '--metrics-recording-only', '--force-color-profile=srgb', '--mute-audio', '--hide-scrollbars',
      '--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
    ])
  })
})

describe('checkRun', () => {
  it('checkRun accepts childEnv\'s own output', () => {
    const { root, forbidden } = setup()
    const run = join(root, 'run')
    expect(checkRun(laptopEnv(run), { runRoot: run, forbidden })).toEqual([])
  })

  it('refuses a path outside the run folder', () => {
    const { root, forbidden } = setup()
    const run = join(root, 'run')
    const problems = checkRun({ ...laptopEnv(run), AGENT_INBOX_DB: '/Users/owner/elsewhere/inbox.db' }, { runRoot: run, forbidden })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('AGENT_INBOX_DB')
  })

  it('refuses a path that leaves the run folder through ..', () => {
    const { root, forbidden } = setup()
    const run = join(root, 'run')
    mkdirSync(run)
    const db = `${run}/laptop/../../fakehome/.agent-inbox/inbox.db`
    const problems = checkRun({ ...laptopEnv(run), AGENT_INBOX_DB: db }, { runRoot: run, forbidden })
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.every((p) => p.includes('AGENT_INBOX_DB'))).toBe(true)
    expect(problems.some((p) => p.includes('.agent-inbox'))).toBe(true)
  })

  it('refuses a database whose folder is a symlink into .agent-inbox', () => {
    const { root, forbidden } = setup()
    const run = join(root, 'run')
    mkdirSync(join(run, 'laptop'), { recursive: true })
    symlinkSync(join(root, 'fakehome', '.agent-inbox'), join(run, 'laptop', 'db'))
    const problems = checkRun({ ...laptopEnv(run), AGENT_INBOX_DB: `${run}/laptop/db/inbox.db` }, { runRoot: run, forbidden })
    expect(problems.some((p) => p.includes('AGENT_INBOX_DB'))).toBe(true)
  })

  it('refuses a path that climbs out through .. after a symlinked folder', () => {
    // the kernel takes `..` after a symlink from the target's parent, not lexically
    const { root, forbidden } = setup()
    const run = join(root, 'run')
    mkdirSync(join(root, 'fakehome', '.agent-inbox', 'sub'))
    mkdirSync(join(run, 'laptop'), { recursive: true })
    symlinkSync(join(root, 'fakehome', '.agent-inbox', 'sub'), join(run, 'laptop', 'link'))
    const db = `${run}/laptop/link/../inbox.db`
    expect(resolvedPath(db)).toBe(join(realpathSync(join(root, 'fakehome', '.agent-inbox')), 'inbox.db'))
    const problems = checkRun({ ...laptopEnv(run), AGENT_INBOX_DB: db }, { runRoot: run, forbidden })
    expect(problems.some((p) => p.includes('AGENT_INBOX_DB'))).toBe(true)
  })

  it('refuses a run folder under .agent-inbox', () => {
    const { root, forbidden } = setup()
    const run = join(root, 'fakehome', '.agent-inbox', 'x')
    const problems = checkRun(laptopEnv(run), { runRoot: run, forbidden })
    expect(problems.some((p) => p.includes('run folder'))).toBe(true)
    expect(problems.some((p) => p.includes('AGENT_INBOX_DB'))).toBe(true)
  })

  it('refuses a relative HOME', () => {
    const { root, forbidden } = setup()
    const problems = checkRun({ ...laptopEnv(root), HOME: 'laptop/home' }, { runRoot: root, forbidden })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('HOME')
  })

  it('refuses a missing path and a port outside the range', () => {
    const { root, forbidden } = setup()
    const env: Record<string, string> = { ...laptopEnv(root), AGENT_INBOX_PORT: '4319' }
    delete env.AGENT_INBOX_MESH_DIR
    const problems = checkRun(env, { runRoot: root, forbidden })
    expect(problems.some((p) => p.includes('AGENT_INBOX_MESH_DIR'))).toBe(true)
    expect(problems.some((p) => p.includes('AGENT_INBOX_PORT'))).toBe(true)
  })

  it('refuses a fixed variable that is missing or changed, as the SDK would fill or keep it', () => {
    const { root, forbidden } = setup()
    const missing: Record<string, string> = { ...laptopEnv(root) }
    delete missing.USER
    expect(checkRun(missing, { runRoot: root, forbidden })).toEqual(['USER is missing: it must be owner'])
    const changed = { ...laptopEnv(root), SHELL: '/bin/zsh', TERM: 'xterm-256color' }
    expect(checkRun(changed, { runRoot: root, forbidden })).toEqual([
      'SHELL is /bin/zsh: it must be /usr/bin/false',
      'TERM is xterm-256color: it must be dumb',
    ])
  })

  it('compares the run folder exactly, so a folder named in another case is outside it', () => {
    const { root, forbidden } = setup()
    const run = join(root, 'look-proof-aBcDeF')
    const other = join(root, 'look-proof-AbCdEf')
    const env = { ...laptopEnv(run), HOME: join(other, COMBO, 'laptop', 'home') }
    const problems = checkRun(env, { runRoot: run, forbidden })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^HOME \(.*look-proof-AbCdEf.*\) lies outside the run folder .*look-proof-aBcDeF$/)
  })

  it.runIf(process.platform === 'darwin')('still refuses .Agent-Inbox in another case on macOS', () => {
    const { root, forbidden } = setup()
    const run = join(root, 'fakehome', '.Agent-Inbox', 'run')
    const problems = checkRun(laptopEnv(run), { runRoot: run, forbidden })
    expect(problems.some((p) => p.startsWith('the run folder') && p.includes('.agent-inbox'))).toBe(true)
    expect(problems.some((p) => p.startsWith('HOME') && p.includes('.agent-inbox'))).toBe(true)
    expect(checkOutside(join(root, 'fakehome', '.AGENT-INBOX', 'out'), forbidden, '--out')).toHaveLength(1)
  })

  it('refuses a variable childEnv does not set', () => {
    const { root, forbidden } = setup()
    const problems = checkRun({ ...laptopEnv(root), XDG_DATA_HOME: '/x' }, { runRoot: root, forbidden })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('XDG_DATA_HOME')
  })
})

describe('forbiddenRoots', () => {
  it('forbiddenRoots follows a symlinked .agent-inbox', () => {
    const { root } = setup()
    mkdirSync(join(root, 'elsewhere'))
    mkdirSync(join(root, 'home2'))
    symlinkSync(join(root, 'elsewhere'), join(root, 'home2', '.agent-inbox'))
    const roots = forbiddenRoots([join(root, 'home2')])
    expect(roots).toContain(join(root, 'home2', '.agent-inbox'))
    expect(roots).toContain(realpathSync(join(root, 'elsewhere')))
  })

  it('skips an undefined home and repeats nothing', () => {
    const roots = forbiddenRoots(['/Users/owner', undefined, '/Users/owner'])
    expect(roots).toEqual(['/Users/owner/.agent-inbox'])
  })
})

describe('checkPort', () => {
  it('checkPort refuses 4319, 4392, 4399, 4500, 4400.5 and a taken port', () => {
    for (const port of [4319, 4392, 4399, 4500, 4400.5, '4400', undefined]) expect(checkPort(port)).not.toBeNull()
    expect(checkPort(4401, new Set([4401]))).not.toBeNull()
    expect(checkPort(4400)).toBeNull()
    expect(checkPort(4499, new Set([4400]))).toBeNull()
  })

  it('checkPort and pickPort keep off 4420 and 4421, the ports of the two local agents the app can start', async () => {
    for (const port of [4420, 4421]) {
      expect(checkPort(port)).toBe(`port ${port} is forbidden: it belongs to the owner's Agent Inbox or one of its local agents`)
    }
    expect(checkPort(4419)).toBeNull()
    expect(checkPort(4422)).toBeNull()
    // every port from 4420 up is free, and the first one handed out is 4422
    expect(await pickPort(async (p) => p >= 4420, new Set())).toBe(4422)
  })
})

describe('checkAttach', () => {
  it('checkAttach refuses a database under .agent-inbox', () => {
    const { root, forbidden } = setup()
    const problems = checkAttach({ db: join(root, 'fakehome', '.agent-inbox', 'inbox.db'), viewerPort: 4401, devtoolsPort: 4402, forbidden })
    expect(problems.some((p) => p.includes('.agent-inbox'))).toBe(true)
  })

  it('checkAttach refuses a database outside the temporary folder', () => {
    const { root, forbidden } = setup()
    const problems = checkAttach({ db: join(root, 'other', 'inbox.db'), viewerPort: 4401, devtoolsPort: 4402, forbidden, tmp: join(root, 't') })
    expect(problems).toHaveLength(1)
  })

  it('checkAttach refuses one port for both', () => {
    const { root, forbidden } = setup()
    const problems = checkAttach({ db: join(root, 't', 'r', 'db', 'inbox.db'), viewerPort: 4401, devtoolsPort: 4401, forbidden, tmp: join(root, 't') })
    expect(problems).toHaveLength(1)
  })

  it('checkAttach refuses a relative database', () => {
    const { root, forbidden } = setup()
    expect(checkAttach({ db: 'r/db/inbox.db', viewerPort: 4401, devtoolsPort: 4402, forbidden, tmp: join(root, 't') }).length).toBeGreaterThan(0)
  })

  it('compares the temporary folder exactly, so one named in another case is outside it', () => {
    const { root, forbidden } = setup()
    const problems = checkAttach({
      db: join(root, 'look-proof-AbCdEf', 'inbox.db'), viewerPort: 4401, devtoolsPort: 4402, forbidden, tmp: join(root, 'look-proof-aBcDeF'),
    })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^the database .* lies outside the temporary folder /)
  })

  it.runIf(process.platform === 'darwin')('checkAttach still refuses a database under .AGENT-INBOX on macOS', () => {
    const { root, forbidden } = setup()
    const problems = checkAttach({ db: join(root, 'fakehome', '.AGENT-INBOX', 'inbox.db'), viewerPort: 4401, devtoolsPort: 4402, forbidden, tmp: root })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/lies inside .*\.agent-inbox$/)
  })

  it('checkAttach accepts a database inside the temporary folder on two free ports', () => {
    const { root, forbidden } = setup()
    expect(checkAttach({ db: join(root, 't', 'r', 'db', 'inbox.db'), viewerPort: 4401, devtoolsPort: 4402, forbidden, tmp: join(root, 't') })).toEqual([])
  })
})

describe('assertSafe', () => {
  it('throws UnsafeRunError joining the problems', () => {
    expect(() => assertSafe([])).not.toThrow()
    expect(() => assertSafe(['one', 'two'])).toThrow(UnsafeRunError)
    expect(() => assertSafe(['one', 'two'])).toThrow('one; two')
    expect(new UnsafeRunError('x').name).toBe('UnsafeRunError')
  })
})

describe('pickPort', () => {
  it('pickPort skips taken and busy ports', async () => {
    const taken = new Set([4401])
    const port = await pickPort(async (p) => p !== 4400, taken)
    expect(port).toBe(4402)
    expect(taken.has(4402)).toBe(true)
    await expect(pickPort(async () => false, new Set())).rejects.toThrow('no free port in 4400-4499')
    await expect(pickPort(async () => false, new Set())).rejects.toBeInstanceOf(UnsafeRunError)
  })

  it('pickPort takes a port the run has not used before one it freed, and a freed one when no other is left', async () => {
    const used = new Set([4400, 4401])
    const taken = new Set<number>()
    expect(await pickPort(async () => true, taken, used)).toBe(4402)
    expect(used.has(4402) && taken.has(4402)).toBe(true)
    // every port but the freed 4400 and 4401 is held by another program
    expect(await pickPort(async (p) => p < 4402, taken, used)).toBe(4400)
  })
})

describe('releasePorts', () => {
  it('frees each port that is closed again, and keeps one that is still open', async () => {
    const taken = new Set([4400, 4401, 4402, 4410])
    const open = await releasePorts([4400, 4401, 4402], taken, async (p) => p !== 4401)
    expect(open).toEqual([4401])
    expect([...taken].sort()).toEqual([4401, 4410])
  })

  it('a run of four cases in every view no longer runs out of ports', async () => {
    // Chrome's port, then per combination a viewer, and for studio its remote entry and proxy; 48 combinations
    const taken = new Set<number>()
    const used = new Set<number>()
    const listening = new Set<number>()
    const free = async (p: number) => !listening.has(p)
    const listen = async () => {
      const port = await pickPort(free, taken, used)
      listening.add(port)
      return port
    }
    await listen()
    for (let combo = 0; combo < 48; combo++) {
      const ports = [await listen()]
      if (combo % 3 !== 0) ports.push(await listen(), await listen())
      // the combination's processes stop, and their ports close
      for (const port of ports) listening.delete(port)
      expect(await releasePorts(ports, taken, free)).toEqual([])
    }
    expect(taken.size).toBe(1)
    // the range less the two local agents' ports, 4420 and 4421
    expect(used.size).toBe(98)
  })
})

describe('isOurProcess', () => {
  const T1 = 'Fri Dec 25 17:35:45 2026'
  const T2 = 'Fri Dec 25 17:35:46 2026'

  it('matches the pid, the whole recorded command and the recorded start time only', () => {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    const command = commandOf(chrome, ['--headless', '--user-data-dir=/private/tmp/look-proof-AbC123/chrome'])
    const line = ` 4242 ${T1} ${command}`
    expect(isOurProcess(line, 4242, { command, started: T1 })).toBe(true)
    expect(isOurProcess(line, 4243, { command, started: T1 })).toBe(false)
    expect(isOurProcess(` 4242 ${T1} /usr/bin/other`, 4242, { command, started: T1 })).toBe(false)
    expect(isOurProcess('', 4242, { command, started: T1 })).toBe(false)
    expect(isOurProcess('garbage', 4242, { command, started: T1 })).toBe(false)
  })

  it('refuses the same command that started at another time: a pid another run reused', () => {
    const command = commandOf('/usr/local/bin/node', ['--import', 'file:///repo/node_modules/tsx/dist/loader.mjs', 'src/viewer-server.ts'])
    expect(isOurProcess(` 4242 ${T2} ${command}`, 4242, { command, started: T1 })).toBe(false)
    expect(isOurProcess(` 4242 ${T1} ${command}`, 4242, { command, started: T1 })).toBe(true)
  })

  it('refuses when no start time was recorded, as for an older record', () => {
    const command = '/usr/bin/node src/viewer-server.ts'
    expect(isOurProcess(` 4242 ${T1} ${command}`, 4242, { command })).toBe(false)
    expect(isOurProcess(` 4242 ${T1} ${command}`, 4242, { command, started: '' })).toBe(false)
    expect(isOurProcess(` 4242 ${T1} ${command}`, 4242, { command, started: undefined })).toBe(false)
  })

  it('refuses a process whose command differs after the executable', () => {
    const node = '/usr/local/bin/node'
    const viewer = commandOf(node, ['--import', 'file:///repo/node_modules/tsx/dist/loader.mjs', 'src/viewer-server.ts'])
    // the same node running another program, the same program with more arguments, or the executable alone
    expect(isOurProcess(` 4242 ${T1} ${node} /elsewhere/server.mjs`, 4242, { command: viewer, started: T1 })).toBe(false)
    expect(isOurProcess(` 4242 ${T1} ${viewer} --port 4400`, 4242, { command: viewer, started: T1 })).toBe(false)
    expect(isOurProcess(` 4242 ${T1} ${node}`, 4242, { command: viewer, started: T1 })).toBe(false)
    expect(isOurProcess(` 4242 ${T1} ${viewer}`, 4242, { command: node, started: T1 })).toBe(false)
  })

  it('commandOf joins the executable and its arguments with spaces, as ps shows them', () => {
    expect(commandOf('/a b/c', ['--x=1', 'MAP * ^NOTFOUND'])).toBe('/a b/c --x=1 MAP * ^NOTFOUND')
    expect(commandOf('/bin/x', [])).toBe('/bin/x')
  })
})

describe('recordPid', () => {
  it('recordPid keeps every entry, with the start time when there is one', () => {
    const { root } = setup()
    recordPid(root, { pid: 4242, command: '/usr/bin/node src/viewer-server.ts', started: 'Fri Dec 25 17:35:45 2026', what: 'viewer laptop' })
    recordPid(root, { pid: 4243, command: '/usr/bin/chrome --headless', what: 'chrome' })
    expect(JSON.parse(readFileSync(join(root, 'pids.json'), 'utf8'))).toEqual([
      { pid: 4242, command: '/usr/bin/node src/viewer-server.ts', started: 'Fri Dec 25 17:35:45 2026', what: 'viewer laptop' },
      { pid: 4243, command: '/usr/bin/chrome --headless', what: 'chrome' },
    ])
  })

  it('keeps the pid, command and what that an older reader takes from each entry', () => {
    const { root } = setup()
    recordPid(root, { pid: 4242, command: '/usr/bin/node x.mjs', started: 'Fri Dec 25 17:35:45 2026', what: 'a' })
    const [entry] = JSON.parse(readFileSync(join(root, 'pids.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(Object.keys(entry!).sort()).toEqual(['command', 'pid', 'started', 'what'])
    expect(typeof entry!.pid).toBe('number')
    expect(typeof entry!.command).toBe('string')
  })
})

describe('the run folder and Chrome refuse a forbidden root before anything starts', () => {
  it('makeRun refuses a $TMPDIR inside .agent-inbox and makes no folder there', () => {
    const { root, forbidden } = setup()
    const inside = join(root, 'fakehome', '.agent-inbox', 'tmp')
    mkdirSync(inside)
    vi.stubEnv('TMPDIR', inside)
    expect(() => makeRun(forbidden)).toThrow(UnsafeRunError)
    expect(() => makeRun(forbidden)).toThrow(/the temporary folder .* lies inside /)
    expect(readdirSync(inside)).toEqual([])
  })

  it('makeRun refuses a $TMPDIR that reaches .agent-inbox through a symlink', () => {
    const { root, forbidden } = setup()
    symlinkSync(join(root, 'fakehome', '.agent-inbox'), join(root, 'link'))
    vi.stubEnv('TMPDIR', join(root, 'link'))
    expect(() => makeRun(forbidden)).toThrow(UnsafeRunError)
    expect(readdirSync(join(root, 'fakehome', '.agent-inbox'))).toEqual([])
  })

  it('makeRun makes look-proof-XXXXXX with tmp and chrome-home in a safe $TMPDIR', () => {
    const { root, forbidden } = setup()
    mkdirSync(join(root, 'tmp'))
    vi.stubEnv('TMPDIR', join(root, 'tmp'))
    const run = makeRun(forbidden)
    expect(run.startsWith(join(realpathSync(join(root, 'tmp')), 'look-proof-'))).toBe(true)
    expect(existsSync(join(run, 'tmp')) && existsSync(join(run, 'chrome-home'))).toBe(true)
  })

  it('startChrome refuses a run folder inside .agent-inbox before it spawns anything', async () => {
    const { root, forbidden } = setup()
    const run = join(root, 'fakehome', '.agent-inbox', 'run')
    // the executable does not exist: a spawn would fail with a different message
    await expect(startChrome({ chrome: join(root, 'no-chrome'), port: 4400, runRoot: run, forbidden }))
      .rejects.toThrow(/the run folder .* lies inside /)
    expect(existsSync(join(run, 'pids.json'))).toBe(false)
  })

  it('checkOutside names the forbidden root, and is empty outside it', () => {
    const { root, forbidden } = setup()
    expect(checkOutside(join(root, 'out'), forbidden, '--out')).toEqual([])
    expect(checkOutside(join(root, 'fakehome', '.agent-inbox', 'out'), forbidden, '--out')[0]).toMatch(/^--out .* lies inside /)
  })
})

describe('stopRecorded', () => {
  let children: ChildProcess[] = []
  afterEach(async () => {
    // only this test's own children, by their handles
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await once(child, 'exit')
      }
    }
    children = []
  })

  async function start(args: string[]): Promise<ChildProcess> {
    const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH ?? '' }, stdio: 'ignore' })
    children.push(child)
    await once(child, 'spawn')
    return child
  }
  const SLEEP = ['-e', 'setTimeout(() => {}, 30000)']

  it('signals only the pid running the whole recorded command, and nothing once it is gone', async () => {
    const child = await start(SLEEP)
    const pid = child.pid!
    const exited = once(child, 'exit')
    const command = commandOf(process.execPath, SLEEP)
    const started = startedOf(pid, command)
    expect(started).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/)

    const wrong = vi.fn()
    const quiet = () => {}
    expect(stopRecorded(pid, { command: '/usr/bin/false', started: started! }, wrong, quiet)).toBe(false)
    // a stale id that another node program now holds: the same executable, another script
    expect(stopRecorded(pid, { command: commandOf(process.execPath, ['/elsewhere/server.mjs']), started: started! }, wrong, quiet)).toBe(false)
    expect(stopRecorded(pid, { command: process.execPath, started: started! }, wrong, quiet)).toBe(false)
    expect(wrong).not.toHaveBeenCalled()

    const right = vi.fn(() => child.kill('SIGTERM'))
    expect(stopRecorded(pid, { command, started: started! }, right)).toBe(true)
    expect(right).toHaveBeenCalledTimes(1)
    await exited

    const late = vi.fn()
    expect(stopRecorded(pid, { command, started: started! }, late)).toBe(false)
    expect(late).not.toHaveBeenCalled()
  })

  it('says which pid it left alone and what ps showed there, and says nothing for a pid that is gone', async () => {
    const child = await start(SLEEP)
    const pid = child.pid!
    const recorded = commandOf(process.execPath, ['/elsewhere/server.mjs'])
    const started = startedOf(pid, commandOf(process.execPath, SLEEP))!

    const said: string[] = []
    const signal = vi.fn()
    expect(stopRecorded(pid, { command: recorded, started }, signal, (text: string) => said.push(text))).toBe(false)
    expect(signal).not.toHaveBeenCalled()
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(`pid ${pid} `)
    // another program's arguments are never repeated: only its executable and start time
    expect(said[0]).toContain(`ps shows ${process.execPath} (started ${started}`)
    expect(said[0]).not.toContain('setTimeout')
    expect(said[0]).toContain(`recorded ${recorded}`)

    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    await exited
    said.length = 0
    expect(stopRecorded(pid, { command: recorded, started }, signal, (text: string) => said.push(text))).toBe(false)
    expect(said).toEqual([])
  })

  it('repeats nothing of a line it cannot read, and only the executable of one it can', () => {
    const recorded = { command: '/usr/bin/node /srv/run/server.mjs', started: 'Mon Nov 23 01:49:39 2026' }
    expect(leftAlone(7, 'unexpected --token=hunter2', recorded)).not.toContain('hunter2')
    const said = leftAlone(7, '    7 Tue Nov 24 02:00:00 2026 /usr/bin/other --token=hunter2', recorded)
    expect(said).toContain('/usr/bin/other (started Tue Nov 24 02:00:00 2026')
    expect(said).not.toContain('hunter2')
    expect(said).toContain(`recorded ${recorded.command} (started ${recorded.started})`)
  })

  it('shows the whole command however long, whatever the width of the terminal', async () => {
    const args = ['-e', `setTimeout(() => {}, 30000) // ${'x'.repeat(3000)}`]
    const child = await start(args)
    const command = commandOf(process.execPath, args)
    const right = vi.fn(() => child.kill('SIGTERM'))
    expect(stopRecorded(child.pid!, { command, started: startedOf(child.pid!, command)! }, right)).toBe(true)
  })

  it("refuses another run's child that has the same command, with a pid it was recorded under", async () => {
    // two children of one command, as two runs from one checkout start; B stands in for a process that was
    // given A's pid after A ended
    const a = await start(SLEEP)
    await new Promise((done) => setTimeout(done, 1_100))
    const b = await start(SLEEP)
    const command = commandOf(process.execPath, SLEEP)
    const ofA = startedOf(a.pid!, command)!
    const ofB = startedOf(b.pid!, command)!
    expect(ofA).not.toBe(ofB)

    const said: string[] = []
    const signal = vi.fn()
    expect(stopRecorded(b.pid!, { command, started: ofA }, signal, (text: string) => said.push(text))).toBe(false)
    expect(signal).not.toHaveBeenCalled()
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(`pid ${b.pid}`)
    expect(said[0]).toContain(ofB)
    expect(said[0]).toContain(ofA)

    const own = vi.fn(() => b.kill('SIGTERM'))
    expect(stopRecorded(b.pid!, { command, started: ofB }, own)).toBe(true)
  })

  it('leaves a process alone when no start time was recorded for it, and says so', async () => {
    const child = await start(SLEEP)
    const said: string[] = []
    const signal = vi.fn()
    expect(stopRecorded(child.pid!, { command: commandOf(process.execPath, SLEEP) }, signal, (text: string) => said.push(text))).toBe(false)
    expect(signal).not.toHaveBeenCalled()
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(`pid ${child.pid}`)
    expect(said[0]).toContain('no recorded start time')
  })

  it('startedOf gives the start time only for the recorded command, and null for a pid that is gone', async () => {
    const child = await start(SLEEP)
    const command = commandOf(process.execPath, SLEEP)
    expect(startedOf(child.pid!, command)).toEqual(expect.any(String))
    expect(startedOf(child.pid!, '/usr/bin/false')).toBeNull()
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    await exited
    expect(startedOf(child.pid!, command)).toBeNull()
  })
})

describe('the busy machine', () => {
  const cpu = (idle: number, busy: number) => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } })
  it('idleShare is the idle part of the time between two samples', () => {
    expect(idleShare([cpu(0, 0), cpu(0, 0)], [cpu(50, 50), cpu(50, 50)])).toBe(0.5)
    expect(idleShare([cpu(10, 0)], [cpu(10, 200)])).toBe(0)
    expect(idleShare([cpu(10, 5)], [cpu(10, 5)])).toBe(1)
  })
  it('sampleIdle is a share from 0 to 1, taken over the time asked', async () => {
    const started = Date.now()
    const idle = await sampleIdle(50)
    expect(Date.now() - started).toBeGreaterThanOrEqual(45)
    expect(idle).toBeGreaterThanOrEqual(0)
    expect(idle).toBeLessThanOrEqual(1)
  })
  it('busyRefusal names the idle figure under the limit, and nothing at it', () => {
    expect(busyRefusal(0.03, 0.4, 2000)).toBe('look-proof: the machine is 3% idle over 2 s, under 40%; a run now would fail for the machine, not the page. Run it when the machine is quiet.')
    expect(busyRefusal(0.4, 0.4, 2000)).toBeNull()
    expect(busyRefusal(0.396, 0.4, 2000)).toBeNull()
    expect(busyRefusal(0.394, 0.4, 2000)).toContain('is 39% idle over 2 s, under 40%')
  })
  it('busyStart stops on a refusal, unless LOOK_PROOF_BUSY is exactly "run", and then warns with the same sentence', () => {
    const refusal = 'look-proof: the machine is 3% idle over 2 s, under 40%; a run now would fail for the machine, not the page. Run it when the machine is quiet.'
    expect(busyStart(null, {})).toEqual({ stop: null, warn: null })
    expect(busyStart(null, { LOOK_PROOF_BUSY: 'run' })).toEqual({ stop: null, warn: null })
    expect(busyStart(refusal, {})).toEqual({ stop: refusal, warn: null })
    expect(busyStart(refusal, { LOOK_PROOF_BUSY: 'run' })).toEqual({ stop: null, warn: `${refusal} Running anyway: LOOK_PROOF_BUSY=run.` })
    for (const other of ['', 'RUN', 'Run', '1', 'true', ' run', 'run ']) expect(busyStart(refusal, { LOOK_PROOF_BUSY: other }), other).toEqual({ stop: refusal, warn: null })
  })
})
