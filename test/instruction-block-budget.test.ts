import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

// #638: the agent-inbox skill is the on-demand half of the Agent Inbox instructions, so
// its shape and the phrases that moved out of the always-loaded block are pinned here.
const REPO = resolve(import.meta.dirname, '..')
const SKILL_DIR = join(REPO, 'docs', 'skills', 'agent-inbox')
const SKILL_FILES = ['SKILL.md', 'references/claude-code.md', 'references/copilot-cli.md', 'references/opencode.md']
const SKILL_MANAGED_LINE = "<!-- Managed by Agent Inbox's installer (install-agents); local edits are replaced. -->"
const points = (text: string) => [...text].length
const KEY_PHRASES = [
  'needs_reconnect',
  'delivered_at',
  '"No action"',
  'handoff: true',
  'recommended: true',
  'unread_inbox_answer',
  'reply_context',
  'annotation_seen_at',
  'response_changed',
  'Email draft review',
  '30 minutes',
  '3 hours',
  'register',
  '--dangerously-load-development-channels',
]

const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
const lines = skill.split('\n')
const closing = lines.indexOf('---', 1)
const frontmatter = lines.slice(1, closing)

function filesUnder(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? filesUnder(dir, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]))
    .sort()
}

describe('#638 · the agent-inbox skill', () => {
  it('holds SKILL.md and three references, nothing else', () => {
    expect(filesUnder(SKILL_DIR)).toEqual(SKILL_FILES)
  })

  it('has only name and description in its frontmatter, and the name is its folder', () => {
    expect(lines[0]).toBe('---')
    expect(closing).toBeGreaterThan(0)
    expect(frontmatter.map((line) => line.split(':')[0])).toEqual(['name', 'description'])
    expect(frontmatter[0]).toBe(`name: ${basename(SKILL_DIR)}`)
    expect(basename(SKILL_DIR)).toBe('agent-inbox')
  })

  it('keeps the description at most 700 code points', () => {
    const raw = frontmatter[1]!.slice('description: '.length)
    expect(points(JSON.parse(raw) as string)).toBeLessThanOrEqual(700)
  })

  it('opens its body with the managed line', () => {
    expect(lines[closing + 1]).toBe(SKILL_MANAGED_LINE)
  })

  it('is the line the installer looks for', () => {
    expect(readFileSync(join(REPO, 'scripts', 'install-agents.sh'), 'utf8')).toContain(SKILL_MANAGED_LINE)
  })

  it('stays under 500 lines', () => {
    expect(lines.length).toBeLessThan(500)
  })

  it('points at hooks.md by its public URL, not by a path that does not exist where the skill is installed', () => {
    const reference = readFileSync(join(SKILL_DIR, 'references', 'claude-code.md'), 'utf8')
    expect(reference).toContain('https://github.com/shariqh/agent-inbox/blob/main/docs/hooks.md')
    expect(reference).not.toContain('`docs/hooks.md`')
    expect(existsSync(join(REPO, 'docs', 'hooks.md'))).toBe(true)
  })

  it('keeps a key phrase of every rule that left the block', () => {
    const all = SKILL_FILES.map((file) => readFileSync(join(SKILL_DIR, file), 'utf8')).join('\n')
    for (const phrase of KEY_PHRASES) expect(all, phrase).toContain(phrase)
  })
})
