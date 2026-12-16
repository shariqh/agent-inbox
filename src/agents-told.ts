// Help → What agents are told: the reporting block Set up agents installs, each program's own extra lines,
// and the agent skills linked into each program, for GET /api/agents-told. It reads this build's docs and
// the mesh dir's skills folder, never the person's own instruction files.
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { skillState } from './mesh-skills.js'
import type { SkillTarget } from './mesh-skills.js'

export interface AgentsTold {
  block: string
  hosts: { host: string; text: string }[]
  skills: { agent: string; linkedIn: string[] }[]
}

const HOST_FILES: readonly (readonly [string, string])[] = [
  ['Claude Code', 'claude-code.md'],
  ['Copilot', 'copilot-cli.md'],
  ['OpenCode', 'opencode.md'],
]
const TARGET_NAMES: Record<SkillTarget, string> = { claude: 'Claude Code', agents: 'Codex and Copilot CLI' }
const MAX_SKILLS = 64

function readText(path: string): string | null {
  try {
    return lstatSync(path).isFile() ? readFileSync(path, 'utf8') : null
  } catch {
    return null
  }
}

function skillFolders(meshDir: string): string[] {
  const skills = join(meshDir, 'skills')
  try {
    if (!lstatSync(skills).isDirectory()) return []
    return readdirSync(skills, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .slice(0, MAX_SKILLS)
  } catch {
    return []
  }
}

export function agentsTold(o: { docsDir: string; meshDir: string; home: string }): AgentsTold {
  const hosts: AgentsTold['hosts'] = []
  for (const [host, file] of HOST_FILES) {
    const text = readText(join(o.docsDir, 'instructions', file))
    if (text !== null) hosts.push({ host, text })
  }
  const skills = skillFolders(o.meshDir).map((agent) => {
    const { hosts: state } = skillState({ dir: o.meshDir, home: o.home }, agent)
    return { agent, linkedIn: (Object.keys(TARGET_NAMES) as SkillTarget[]).filter((target) => state[target] === 'linked').map((target) => TARGET_NAMES[target]) }
  })
  return { block: readText(join(o.docsDir, 'reporting-snippet.md')) ?? '', hosts, skills }
}
