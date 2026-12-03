// The ACTS systems under test (test only): for each server path, our unchanged A2A server on
// 127.0.0.1 and a free port, running the test agent (test-agent.mjs, never a model call), and the
// open proxy in front of it (proxy.mjs). The server is the kit's auth instance (`--auth-sut-url`);
// the proxy is its open default instance (`--sut-url`).
//
//   a: the hand-written server (packages/mesh/src/a2a.ts) serving the unslop skill
//   b: the kit's front door over @a2a-js/sdk (packages/mesh/src/kit/front-door.ts), as a kit agent
//
// It loads the package's TypeScript sources, so run it under the package's loader hooks:
//   node --import packages/mesh/test/ts-hooks.mjs scripts/acts/launcher.mjs <state-dir> [a] [b]
// It writes <state-dir>/suts.json ({ "a": { "server": url, "proxy": url }, ... }), prints "ready"
// on stdout, and stops both on SIGTERM or SIGINT. The token is the kit's fixed `itk-valid-token`.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startProxy } from './proxy.mjs'
import { TIMING, pathARun, pathBRun } from './test-agent.mjs'

export const TOKEN = 'itk-valid-token'
const mesh = (file) => import(fileURLToPath(new URL(`../../packages/mesh/src/${file}`, import.meta.url)))

async function startA(token, timing) {
  const { startServer } = await mesh('a2a.ts')
  const { unslopSkill } = await mesh('skills.ts')
  const s = await startServer({
    host: '127.0.0.1', port: 0, tokens: [token], version: '0.0.0-acts',
    skill: unslopSkill({ rules: () => ({ rulesSha256: '', bytes: 0, loadedAt: '' }), run: pathARun(timing) }),
  })
  return { url: `http://127.0.0.1:${s.port}/`, close: () => s.close() }
}

async function startB(token, timing) {
  const { createExecutor, meshCard, startFrontDoor } = await mesh('kit/index.ts')
  const card = (url) => meshCard({
    name: 'acts-test-agent', description: 'The ACTS test agent on the agent kit: it does what a tck- message asks, else returns the text in upper case.', version: '0.0.0-acts',
    provider: { organization: 'agent-inbox', url: 'https://github.com/shariqh/agent-inbox' },
    id: 'shariqh.github.io/agent-inbox/test/acts-test-agent', streaming: true,
    inputModes: ['text/plain'], outputModes: ['text/plain', 'application/json'],
    skills: [{ id: 'acts', name: 'acts', description: 'The tck- behaviours the ACTS contract declares.', tags: ['test'], egress: 'none', residency: 'any' }],
  }, url, [])
  const executor = createExecutor(pathBRun(timing), () => {}, { artifact: 'acts' })
  const d = await startFrontDoor({ port: 0, tokens: [token], card, executor, busy: () => executor.open() > 0 })
  return { url: d.url, close: async () => { executor.failAll('agent-stopped'); await d.close() } }
}

/** Starts each path's server and its proxy; `close()` stops them all. */
export async function startHarness({ paths = ['a', 'b'], token = TOKEN, timing = TIMING } = {}) {
  const suts = {}
  const stops = []
  const close = async () => { for (const stop of stops.splice(0).reverse()) await stop() }
  try {
    for (const path of paths) {
      const server = await (path === 'a' ? startA : startB)(token, timing)
      stops.push(server.close)
      const proxy = await startProxy({ target: server.url, token })
      stops.push(proxy.close)
      suts[path] = { server: server.url, proxy: proxy.url }
    }
  } catch (error) {
    await close()
    throw error
  }
  return { suts, close }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, ...rest] = process.argv.slice(2)
  const paths = rest.length ? rest : ['a', 'b']
  if (!dir || !paths.every((p) => p === 'a' || p === 'b')) {
    process.stderr.write('usage: launcher.mjs <state-dir> [a] [b]\n')
    process.exit(4)
  }
  const h = await startHarness({ paths })
  writeFileSync(join(dir, 'suts.json'), `${JSON.stringify(h.suts, null, 2)}\n`)
  process.stdout.write('ready\n')
  await new Promise((resolve) => { for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, resolve) })
  await h.close()
  process.exit(0)
}
