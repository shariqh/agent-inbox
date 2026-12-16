import { describe, expect, it } from 'vitest'
import { globSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8')

describe('developer docs', () => {
  it('names exactly the registered tools in the developer tool table', () => {
    const dev = read('docs/dev/README.md')
    const section = dev.slice(dev.indexOf('\n## MCP tools'))
    const table = section.slice(0, section.indexOf('\n\n', section.indexOf('| Tool |')))
    const listed = [...table.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]!).sort()
    const registered = [...read('src/mcp.ts').matchAll(/server\.registerTool\(\n\s+'([a-z_]+)'/g)].map((m) => m[1]!).sort()
    expect(registered.length).toBeGreaterThan(10)
    expect(listed).toEqual(registered)
  })

  it('links every top-level doc, so none is lost when README shrinks', () => {
    const dev = read('docs/dev/README.md')
    const docs = readdirSync(join(REPO, 'docs')).filter((name) => name.endsWith('.md'))
    for (const name of docs) expect(dev, name).toContain(`(../${name})`)
    for (const target of ['../architecture/', '../instructions/', '../../electron/README.md', '../../CONTRIBUTING.md', '../../SECURITY.md']) {
      expect(dev, target).toContain(`(${target}`)
    }
  })

  it('README points to the guide and the developer docs and is short', () => {
    const readme = read('README.md')
    expect(readme).toContain('(docs/guide/get-started.md)')
    expect(readme).toContain('(docs/dev/README.md)')
    expect(readme).toContain('https://github.com/shariqh/agent-inbox/releases')
    expect(readme.split('\n').length).toBeLessThan(120)
    for (const page of readdirSync(join(REPO, 'docs', 'guide')).filter((name) => name.endsWith('.md'))) {
      expect(readme, page).toContain(`(docs/guide/${page})`)
    }
  })

  it('uses no retired Settings name in README or the docs', () => {
    const retired = ['Settings → Plans', 'Settings → Links', 'Settings → Shared location', 'Copy text when selected']
    const files = ['README.md', ...globSync('docs/**/*.md', { cwd: REPO }).filter((file) => !file.startsWith('docs/superpowers/'))]
    for (const file of files) {
      const text = read(file)
      for (const name of retired) expect(text, `${file}: ${name}`).not.toContain(name)
    }
  })

  it('reads request-post for any owner', () => {
    const text = read('docs/request-post.md')
    expect(text).not.toMatch(/Shariq/)
    expect(text).not.toMatch(/\bTell [A-Z][a-z]+/)
  })
})
