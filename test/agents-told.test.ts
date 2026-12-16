// test/agents-told.test.ts — Help → What agents are told: the reporting block, each program's own lines and the linked skills.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentsTold } from '../src/agents-told.js'
import { scratchDir } from './scratch.js'

function layout() {
  const root = scratchDir('told-')
  const docsDir = join(root, 'docs')
  const home = join(root, 'home')
  const meshDir = join(home, '.agent-inbox')
  mkdirSync(join(docsDir, 'instructions'), { recursive: true })
  mkdirSync(join(meshDir, 'skills'), { recursive: true })
  return { docsDir, home, meshDir }
}

const skill = (meshDir: string, name: string) => mkdirSync(join(meshDir, 'skills', name), { recursive: true })
const link = (home: string, meshDir: string, where: string, name: string) => {
  mkdirSync(join(home, where), { recursive: true })
  symlinkSync(join(meshDir, 'skills', name), join(home, where, name))
}

describe('agentsTold', () => {
  it('returns the reporting snippet as the block and each program\'s own lines', () => {
    const { docsDir, home, meshDir } = layout()
    writeFileSync(join(docsDir, 'reporting-snippet.md'), '## Flags\n\nReport to the garden.\n')
    writeFileSync(join(docsDir, 'instructions', 'claude-code.md'), '## Claude Code wake behavior\n')
    writeFileSync(join(docsDir, 'instructions', 'copilot-cli.md'), '## Copilot CLI wake behavior\n')
    writeFileSync(join(docsDir, 'instructions', 'opencode.md'), '## OpenCode wake behavior\n')
    expect(agentsTold({ docsDir, meshDir, home })).toEqual({
      block: '## Flags\n\nReport to the garden.\n',
      hosts: [
        { host: 'Claude Code', text: '## Claude Code wake behavior\n' },
        { host: 'Copilot', text: '## Copilot CLI wake behavior\n' },
        { host: 'OpenCode', text: '## OpenCode wake behavior\n' },
      ],
      skills: [],
    })
  })

  it('leaves out a program whose file is missing', () => {
    const { docsDir, home, meshDir } = layout()
    writeFileSync(join(docsDir, 'reporting-snippet.md'), 'block\n')
    writeFileSync(join(docsDir, 'instructions', 'opencode.md'), 'open\n')
    expect(agentsTold({ docsDir, meshDir, home }).hosts).toEqual([{ host: 'OpenCode', text: 'open\n' }])
  })

  it('has an empty block when the snippet is missing', () => {
    const { docsDir, home, meshDir } = layout()
    expect(agentsTold({ docsDir, meshDir, home })).toEqual({ block: '', hosts: [], skills: [] })
  })

  it('names the programs a skill is linked into', () => {
    const { docsDir, home, meshDir } = layout()
    skill(meshDir, 'unslop')
    skill(meshDir, 'make-agents')
    skill(meshDir, 'unslop-code')
    link(home, meshDir, '.claude/skills', 'unslop')
    link(home, meshDir, '.claude/skills', 'make-agents')
    link(home, meshDir, '.agents/skills', 'make-agents')
    expect(agentsTold({ docsDir, meshDir, home }).skills).toEqual([
      { agent: 'make-agents', linkedIn: ['Claude Code', 'Codex and Copilot CLI'] },
      { agent: 'unslop', linkedIn: ['Claude Code'] },
      { agent: 'unslop-code', linkedIn: [] },
    ])
  })

  it('does not count a link that points somewhere else', () => {
    const { docsDir, home, meshDir } = layout()
    skill(meshDir, 'unslop')
    mkdirSync(join(home, '.claude', 'skills'), { recursive: true })
    mkdirSync(join(home, 'elsewhere'), { recursive: true })
    symlinkSync(join(home, 'elsewhere'), join(home, '.claude', 'skills', 'unslop'))
    expect(agentsTold({ docsDir, meshDir, home }).skills).toEqual([{ agent: 'unslop', linkedIn: [] }])
  })

  it('ignores a skills folder that is a link, and a skills folder that is missing', () => {
    const { docsDir, home, meshDir } = layout()
    mkdirSync(join(home, 'orchard', 'unslop'), { recursive: true })
    symlinkSync(join(home, 'orchard', 'unslop'), join(meshDir, 'skills', 'unslop'))
    writeFileSync(join(meshDir, 'skills', 'notes.txt'), 'not a folder\n')
    expect(agentsTold({ docsDir, meshDir, home }).skills).toEqual([])
    expect(agentsTold({ docsDir, meshDir: join(home, 'nowhere'), home }).skills).toEqual([])
  })

  it('ignores every skill when the skills folder itself is a link', () => {
    const { docsDir, home } = layout()
    const meshDir = join(home, 'kitchen')
    mkdirSync(join(home, 'orchard', 'unslop'), { recursive: true })
    mkdirSync(meshDir, { recursive: true })
    symlinkSync(join(home, 'orchard'), join(meshDir, 'skills'))
    expect(agentsTold({ docsDir, meshDir, home }).skills).toEqual([])
  })
})
