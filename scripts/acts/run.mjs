// Runs the A2A project's conformance suite (ACTS, in a checkout of github.com/a2aproject/a2a-itk)
// against both A2A server paths of packages/mesh, over the JSON-RPC binding. See README.md here.
//
//   node scripts/acts/run.mjs --kit <a2a-itk checkout> --out <dir> [--path a] [--path b] [-- <more run_acts.py flags>]
//
// uv comes from ACTS_UV (a path to the uv binary) or else PATH. Nothing is installed or fetched: the
// kit runs with UV_NO_SYNC=1 and UV_OFFLINE=1, so its environment must already be set up by the
// kit's own instructions. Writes <out>/<path>/acts-report-*.json and <out>/<path>.log, prints each
// path's kit exit code, and exits 0 only when every run exited 0 (2 when the harness did not start).
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')

function parse(args) {
  const o = { paths: [], extra: [] }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') { o.extra = args.slice(i + 1); break }
    if (a === '--kit') o.kit = args[++i]
    else if (a === '--out') o.out = args[++i]
    else if (a === '--path') o.paths.push(args[++i])
    else return undefined
  }
  if (!o.paths.length) o.paths = ['a', 'b']
  return o.kit && o.out && o.paths.every((p) => p === 'a' || p === 'b') ? o : undefined
}

const o = parse(process.argv.slice(2))
if (!o) {
  process.stderr.write('usage: node scripts/acts/run.mjs --kit <a2a-itk checkout> --out <dir> [--path a] [--path b] [-- <run_acts.py flags>]\n')
  process.exit(4)
}
const kit = resolve(o.kit)
const out = resolve(o.out)
if (!existsSync(join(kit, 'run_acts.py'))) {
  process.stderr.write(`no run_acts.py in ${kit}\n`)
  process.exit(2)
}
const uv = process.env.ACTS_UV ?? 'uv'
// the kit itself starts `uv run uvicorn` for its webhook receiver, so the same uv goes first on PATH
const env = {
  ...process.env, UV_NO_SYNC: '1', UV_OFFLINE: '1',
  PATH: isAbsolute(uv) ? `${dirname(uv)}${delimiter}${process.env.PATH ?? ''}` : process.env.PATH,
}
mkdirSync(join(out, 'state'), { recursive: true })

const launcher = spawn(process.execPath, ['--import', join(REPO, 'packages/mesh/test/ts-hooks.mjs'), join(HERE, 'launcher.mjs'), join(out, 'state'), ...o.paths], {
  env, stdio: ['ignore', 'pipe', 'inherit'],
})
const exited = new Promise((done) => launcher.on('exit', (code) => done(code)))
const ready = await new Promise((done) => {
  createInterface({ input: launcher.stdout }).on('line', (line) => { if (line === 'ready') done(true) })
  exited.then(() => done(false))
})
if (!ready) {
  process.stderr.write('the harness did not start\n')
  process.exit(2)
}
process.stderr.write(`harness: launcher pid ${launcher.pid}\n`)
const suts = JSON.parse(readFileSync(join(out, 'state', 'suts.json'), 'utf8'))

const codes = {}
try {
  for (const path of o.paths) {
    const { proxy, server } = suts[path]
    const args = [
      'run', 'run_acts.py', '--sut-url', proxy, '--auth-sut-url', server,
      '--behaviors', join(HERE, 'sut-behaviors.yaml'), '--transport', 'jsonrpc',
      '--sdk', `agent-inbox-mesh-path-${path}`, '--language', 'typescript', '--out', join(out, path), ...o.extra,
    ]
    process.stderr.write(`path ${path}: ${uv} ${args.join(' ')}\n`)
    mkdirSync(join(out, path), { recursive: true })
    const log = openSync(join(out, `${path}.log`), 'w')
    const kitRun = spawn(uv, args, { cwd: kit, env, stdio: ['ignore', log, log] })
    codes[path] = await new Promise((done) => {
      kitRun.on('error', () => done(2))
      kitRun.on('exit', (code) => done(code ?? 2))
    })
    process.stderr.write(`path ${path}: the kit exited ${codes[path]} (log: ${join(out, `${path}.log`)})\n`)
  }
} finally {
  launcher.kill('SIGTERM')
  await exited
}
process.exit(Object.values(codes).every((c) => c === 0) ? 0 : Object.values(codes).includes(2) ? 2 : 1)
