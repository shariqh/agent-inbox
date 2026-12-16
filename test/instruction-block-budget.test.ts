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

// The text each host loads on every start: the core, and its own wake section.
const CORE_FILE = join(REPO, 'docs', 'reporting-snippet.md')
const WAKE_FILES = {
  claude: join(REPO, 'docs', 'instructions', 'claude-code.md'),
  copilot: join(REPO, 'docs', 'instructions', 'copilot-cli.md'),
  opencode: join(REPO, 'docs', 'instructions', 'opencode.md'),
} as const
const WAKE_HEADING = {
  claude: '## Claude Code wake behavior',
  copilot: '## Copilot CLI wake behavior',
  opencode: '## OpenCode wake behavior',
} as const
const SCOPE = {
  claude: 'In Claude Code sessions only (Copilot CLI and OpenCode follow their own wake section):',
  copilot: 'In Copilot CLI and Copilot app sessions only (Claude Code and OpenCode follow their own wake section):',
  opencode: 'In OpenCode sessions only (Claude Code and Copilot CLI follow their own wake section):',
} as const
const LOADS_SKILL = {
  claude: 'Load the `agent-inbox` skill with the Skill tool',
  copilot: '~/.copilot/skills/agent-inbox/SKILL.md',
  opencode: 'Load the `agent-inbox` skill with the `skill` tool',
} as const
const squash = (text: string) => text.replace(/\s+/g, ' ').trim()

const W1 = 'Call Agent Inbox `pending()` first, again at the start of each human turn, and before saying the human has not answered.'
const W2 = `
**The end-of-turn rule — flag decisions, don't bury them.** The test is not "am I still
chatting?" — it's **"am I about to stop and wait on the human?"** If your next move depends
on their answer and you are ending your turn, that is a question — flag it, **even
mid-conversation, even if you just answered something.** This catches the case agents miss
most: you end on a **recommendation** to accept ("I'd do X"), a **next step awaiting
go-ahead** ("want me to…?", "say the word", "should I…?"), or you hand back a **decision**.
A recommendation in the last paragraph of a great analysis is invisible — no banner, no
badge, no triage, and it will not wake you when they answer; flagging it (with \`options\`)
does all three. Writing it in chat **and** flagging is right — the flag is what makes it
survive, so don't choose between them. *Example: you conclude "I'd add the tour row and
file the issue — go?" → \`flag(kind:"question", title:"Add the feature-tour gate row + file
the --handbook issue?", options:[Do both (rec), Just the row, Just the issue, Not now])\`.*
`
const W3 =
  '**One ask, one surface.** If an existing tracking-board row already represents the dependency, set that row to `blocked` and do **not** create a question item for the same ask. Use a question item only when no board row already owns it.'
const W4A = '`blocked` means the row needs the HUMAN and nobody else — it escalates into their attention banner.'
const W4B =
  "**Being stuck is not being blocked:** a failing test, a build or release that does not exist yet, another PR — no person can unblock those, so they are `partial` (or `tracked`) with the reason in `note`. Waiting on another GitHub issue (GitHub's 'blocked by') or on another step (`waits_on`) is tracked or partial, never blocked."
const W5 =
  'Claim `status({ doing })` on every turn that takes more than a few tool calls, follow-up turns after a `done` included, and send `status({ done: true })` when it ends; the Agents view shows an unclaimed working turn as "Task not reported".'

describe('#638 · the always-loaded core and the wake sections', () => {
  const core = readFileSync(CORE_FILE, 'utf8')

  it('keeps the core at most 6,000 code points', () => {
    expect(points(core)).toBeLessThanOrEqual(6000)
  })

  it('keeps each wake section at most 1,800 code points', () => {
    for (const host of Object.keys(WAKE_FILES) as (keyof typeof WAKE_FILES)[]) {
      expect(points(readFileSync(WAKE_FILES[host], 'utf8')), host).toBeLessThanOrEqual(1800)
    }
  })

  it('keeps the five word-for-word rules word for word', () => {
    const text = squash(core)
    for (const [name, rule] of Object.entries({ W1, W2, W3, W4A, W4B, W5 })) expect(text, name).toContain(squash(rule))
  })

  it('opens the core with "# Agent Inbox" and makes "## Subagents" its first second-level heading', () => {
    const coreLines = core.split('\n')
    expect(coreLines[0]).toBe('# Agent Inbox')
    expect(coreLines.find((line) => line.startsWith('## '))).toBe('## Subagents')
  })

  it('opens each wake section with its heading, a blank line and its scope line, and says how to load the skill', () => {
    for (const host of Object.keys(WAKE_FILES) as (keyof typeof WAKE_FILES)[]) {
      const text = readFileSync(WAKE_FILES[host], 'utf8')
      const wakeLines = text.split('\n')
      expect(wakeLines[0], host).toBe(WAKE_HEADING[host])
      expect(wakeLines[1], host).toBe('')
      expect(wakeLines[2], host).toBe(SCOPE[host])
      expect(squash(text), host).toContain(squash(LOADS_SKILL[host]))
    }
  })
})
