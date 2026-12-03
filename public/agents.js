// Issue #197, part 2 — the Setup panel's agents block. Pure: no DOM, no fetch.
//
// The viewer reports what each host is REGISTERED to run (/api/setup `agents`,
// read from the host config files by src/agent-hosts.ts). This says it in one
// line per host, picks the Setup-managed hosts whose runtime differs from this
// app's (older, or newer after an app downgrade), names the one action that
// moves exactly those — one fixed install target per host, and since #206 one
// for Claude's hooks — where that action cannot move outdated hooks, the step
// that can (#278), and, afterwards, says which running sessions still run
// another build than their host now loads, and how to restart them. A restart
// is the only way a running session loads another build, so nothing here ever
// says one reloaded.
import { compareVersions, hostOfAgent } from './livebar.js'

const LABELS = { claude: 'Claude Code', copilot: 'Copilot', hooks: 'Wake hooks' }
const RESUME = { claude: 'claude --resume', copilot: 'copilot --resume' }
const KINDS = new Set(['none', 'runtime', 'checkout', 'other', 'unknown'])

/** @param {'claude'|'copilot'|'hooks'} host */
export function hostLabel(host) {
  return LABELS[host] ?? host
}

// A version this module will print: strict semver, as livebar.js compares it.
const isVersion = (value) => compareVersions(value, value) !== null
const plural = (n, one, many) => (n === 1 ? one : many)

function registration(reg) {
  return reg && typeof reg === 'object' && KINDS.has(reg.kind) ? reg : { kind: 'unknown' }
}

/**
 * One host's line: which build it is registered to run and, for a Setup
 * runtime, which way it differs from `current` (the runtime this app installs;
 * null on a checkout viewer, which has none to compare with).
 * @returns {{host: string, label: string, kind: string, outdated: boolean, drift: 'older'|'newer'|null, text: string}}
 */
export function hostLine(host, reg, current) {
  const r = registration(reg)
  const label = hostLabel(host)
  const line = (text, drift = null) => ({ host, label, kind: r.kind, outdated: drift === 'older', drift, text })
  switch (r.kind) {
    case 'none':
      return line(host === 'hooks' ? 'not installed' : 'not registered')
    case 'runtime': {
      const order = compareVersions(r.version, current)
      if (order === null) return line(isVersion(r.version) ? `v${r.version} runtime (Setup)` : 'Setup runtime (version unknown)')
      if (order < 0) return line(`v${r.version} runtime (Setup) — older than this app's v${current}`, 'older')
      if (order > 0) return line(`v${r.version} runtime (Setup) — newer than this app's v${current}`, 'newer')
      return line(`v${r.version} runtime (Setup)`)
    }
    case 'checkout':
      return line(typeof r.path === 'string' && r.path
        ? `source checkout at ${r.path} (not managed by Setup)`
        : 'source checkout (not managed by Setup)')
    case 'other':
      return line(host === 'hooks' ? 'custom hooks (not managed by Setup)' : 'custom command (not managed by Setup)')
    default:
      return line('could not be verified, so Setup leaves it unchanged')
  }
}

/**
 * One agent's mark on Settings' Agents list: `{ set: true }` (drawn ✓) when Setup's runtime of this
 * app's version (or one it cannot compare) is registered, otherwise the few words for what stands in
 * the way.
 * @returns {{set: true} | {set: false, text: string}}
 */
export function hostMark(host, reg, current) {
  const r = registration(reg)
  const words = (text) => ({ set: false, text })
  switch (r.kind) {
    case 'none':
      return words('not set up')
    case 'runtime': {
      const order = compareVersions(r.version, current)
      if (order === null || order === 0) return { set: true }
      return words(`v${r.version}, ${order < 0 ? 'older' : 'newer'} than this app`)
    }
    case 'checkout':
      return words('source checkout')
    case 'other':
      return words(host === 'hooks' ? 'custom hooks' : 'custom command')
    default:
      return words('can’t be checked')
  }
}

/**
 * The command-line shim's mark (#540), from the viewer's report (src/agent-hosts.ts readCliShim):
 * set when Setup's shim runs a runtime or a checkout that is still there.
 * @returns {{set: true} | {set: false, text: string}}
 */
export function cliMark(shim) {
  const kind = shim && typeof shim === 'object' ? shim.kind : null
  if ((kind === 'runtime' || kind === 'checkout') && shim.stale !== true) return { set: true }
  if (kind === 'runtime' || kind === 'checkout') return { set: false, text: 'its files are gone; set up again' }
  if (kind === 'foreign') return { set: false, text: 'not written by Setup' }
  return { set: false, text: 'not set up' }
}

const names = (hosts) => {
  const labels = hosts.map(hostLabel)
  return labels.length < 3 ? labels.join(' and ') : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
}
// "Claude hooks" is a plural noun even alone.
const several = (hosts) => hosts.length > 1 || hosts[0] === 'hooks'
const KEEP = 'Running sessions keep their build until you restart them.'

/**
 * The ONE action that moves every Setup-managed host whose runtime differs
 * from this app's onto it, or null. It works in both directions (the installer
 * replaces a registration it owns either way): hosts that are only behind get
 * "Update agents"; a host that is ahead — the app was downgraded — gets "Match
 * agents to vX", which also names the action when hosts differ both ways. It
 * never includes a checkout, a custom or unverifiable registration, or a
 * runtime of unknown version, and there is none where Setup cannot install this
 * app's runtime (`updatable`) or there is no runtime to compare with.
 *
 * Its `steps` are one fixed install target per host, run one after another:
 * `--target all` stops before changing anything when one host's CLI is gone,
 * which would leave the other host stuck behind it too. Claude's hooks (#206)
 * are a step of their own, last: their `hooks` target runs the installed copy
 * of this app's runtime's install-hooks.sh, which an agent step before it
 * installs. Without one, that runtime must be installed already, which is
 * exactly when the viewer hands over `hooksCommand`.
 * @returns {{steps: Array<{host: string, progress: string, done: string}>, label: string, hint: string, elsewhere: string} | null}
 */
export function agentsAction(agents) {
  if (!agents || typeof agents !== 'object' || agents.updatable !== true) return null
  const current = typeof agents.current === 'string' ? agents.current : null
  if (!current) return null
  const lines = ['claude', 'copilot'].map((host) => hostLine(host, agents[host], current)).filter((line) => line.drift)
  const moveAgents = lines.length > 0
  const hooks = hostLine('hooks', agents.hooks, current)
  const runtimeInstalled = typeof agents.hooksCommand === 'string' && agents.hooksCommand !== ''
  if (hooks.drift && (moveAgents || runtimeInstalled)) lines.push(hooks)
  if (!lines.length) return null
  const keep = moveAgents ? ` ${KEEP}` : ''
  const older = lines.filter((line) => line.drift === 'older').map((line) => line.host)
  const newer = lines.filter((line) => line.drift === 'newer').map((line) => line.host)
  const hosts = lines.map((line) => line.host)
  const steps = lines.map(({ host, label, drift }) => drift === 'older'
    ? { host, progress: `Updating ${label}…`, done: `${label} updated.` }
    : { host, progress: `Matching ${label} to v${current}…`, done: `${label} now ${host === 'hooks' ? 'match' : 'matches'} v${current}.` })
  if (!newer.length) {
    return {
      steps,
      label: 'Update agents',
      hint: `Update agents moves ${names(older)} to the v${current} runtime.${keep}`,
      elsewhere: `Update ${names(older)} to v${current} in the Agent Inbox app.`,
    }
  }
  const label = `Match agents to v${current}`
  return {
    steps,
    label,
    hint: older.length
      ? `${label} updates ${names(older)} and moves ${names(newer)} back to this app's runtime.${keep}`
      : `${names(newer)} ${several(newer) ? 'run' : 'runs'} a newer runtime than this app. ${label} moves ${several(newer) ? 'them' : 'it'} to this app's runtime.${keep}`,
    elsewhere: `Match ${names(hosts)} to v${current} in the Agent Inbox app.`,
  }
}

// Hosts a Setup install may register, installing this app's runtime on the way:
// the installer replaces only a registration it owns, never a checkout's or a
// custom one, and a failed install removes a runtime it had just published.
const SETUP_REGISTERS = new Set(['none', 'runtime'])
const CHECKOUT_HOOKS = 'Claude Code runs from your source checkout. To point Wake hooks at it too, run this in a terminal with Node 24:'
const MANUAL_HOOKS = "Setup can't move these hooks. Run Agent Inbox's hook installer in a terminal, as docs/hooks.md describes."
const commandText = (value) => (typeof value === 'string' && value !== '' ? value : null)

/**
 * What the panel adds about Claude's hooks when they run another Setup runtime
 * than this app's (#206), or null when nothing needs adding: the action's hooks
 * step is the way when there is one, as its button where this window can run it
 * and its "Open Settings in the Agent Inbox app" line where it cannot. Without
 * one, that hooks line still ends in a step the human can take (#278), and the
 * panel promises only what Setup can do here:
 * - `hooksCommand` (this app's runtime is installed): that terminal command;
 * - `checkoutHooksCommand` (Claude Code runs from a checkout whose hooks are not
 *   that checkout's): the checkout's own hook installer, since Setup never
 *   switches a checkout and so never installs this app's runtime for it;
 * - where a Setup install could put this app's runtime in place: the promise
 *   that Setup moves the hooks once it is installed;
 * - otherwise: Setup cannot move them, and docs/hooks.md has the commands.
 * Both commands are built and quoted by the viewer, never here.
 * @returns {{text: string, command: string | null} | null}
 */
export function hooksNextStep(agents, canRun) {
  if (!agents || typeof agents !== 'object') return null
  const current = typeof agents.current === 'string' ? agents.current : null
  if (!hostLine('hooks', agents.hooks, current).drift) return null
  const hooksStep = agentsAction(agents)?.steps.some((step) => step.host === 'hooks') === true
  if (hooksStep && canRun) return null
  const runtime = commandText(agents.hooksCommand)
  if (runtime) {
    return { text: hooksStep ? 'Or move them from a terminal:' : `To move Wake hooks to v${current}, run this in a terminal:`, command: runtime }
  }
  if (hooksStep) return null
  const checkout = commandText(agents.checkoutHooksCommand)
  if (checkout) return { text: CHECKOUT_HOOKS, command: checkout }
  const installs = agents.updatable === true
    && ['claude', 'copilot'].some((host) => SETUP_REGISTERS.has(registration(agents[host]).kind))
  return installs
    ? { text: `Once this app's v${current} runtime is installed, Setup can move Wake hooks to it.`, command: null }
    : { text: MANUAL_HOOKS, command: null }
}

/**
 * After an update or match: for each moved host, the running sessions whose
 * build differs from what THAT host is now registered to run (`moves`:
 * `{host, version}`) — older, newer, or both — and how to restart them.
 * Sessions too old to report a build are counted separately rather than
 * guessed at.
 * @returns {string[]}
 */
export function restartGuidance(activity, moves) {
  const rows = Array.isArray(activity) ? activity.filter(Boolean) : []
  return moves.map(({ host, version }) => {
    const label = hostLabel(host)
    const mine = rows.filter((a) => hostOfAgent(a.agent) === host)
    if (!mine.length) return `${label}: no running sessions.`
    const order = mine.map((a) => compareVersions(a.server_version, version))
    const behind = order.filter((o) => o === -1).length
    const ahead = order.filter((o) => o === 1).length
    const differ = behind + ahead
    const silent = mine.filter((a) => !isVersion(a.server_version)).length
    const build = !ahead ? 'an older build' : !behind ? 'a newer build' : 'a different build'
    const parts = [`${label}:`]
    if (differ) {
      parts.push(`${differ} running ${plural(differ, 'session still runs', 'sessions still run')} ${build}.`
        + ` Restart ${plural(differ, 'it', 'each one')} to load v${version}: exit it, then run ${RESUME[host]} to pick the conversation back up.`)
    } else if (silent < mine.length) {
      parts.push(`every running session that reports its build already runs v${version}.`)
    }
    if (silent) {
      parts.push(`${silent} ${plural(silent, 'session does not report its build; restart it', 'sessions do not report their build; restart them')} to be sure.`)
    }
    return parts.join(' ')
  })
}

/**
 * After the hooks step (#206) reported success: what the re-read of /api/setup
 * (`agents`, or null when it failed) shows. The hooks count as moved only when
 * they now run Setup's runtime at exactly `version`. New sessions read hooks
 * when they start; Claude Code's documentation says its settings file watcher
 * normally applies hook changes to running sessions as well, which Setup has
 * no way to observe, so it names the restart that makes sure.
 * @returns {{moved: boolean, text: string}}
 */
export function hooksGuidance(agents, version) {
  const reg = registration(agents?.hooks)
  if (reg.kind === 'runtime' && compareVersions(reg.version, version) === 0) {
    return {
      moved: true,
      text: `${LABELS.hooks}: new Claude Code sessions run the v${version} hooks. Claude Code normally applies changed hooks to running sessions too; to be sure one does, restart it: exit it, then run ${RESUME.claude}.`,
    }
  }
  return {
    moved: false,
    text: agents && typeof agents === 'object'
      ? `${LABELS.hooks}: the installer finished, but Setup does not see them on v${version}; the list above shows what it reads.`
      : `${LABELS.hooks}: the installer finished, but Setup could not re-read Claude's settings to confirm the move.`,
  }
}
