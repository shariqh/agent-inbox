// The in-app guide pages (docs/guide): their order, the shape every page keeps, the check that each
// bold label in a page is a label the app draws, and the generator of public/guide-pages.js.
// Run as a script, it writes that module from docs/guide.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const GUIDE_ORDER = Object.freeze([
  'get-started',
  'general',
  'inbox',
  'projects',
  'google-drive',
  'opening-files',
  'macs',
  'agents',
  'agent-cards',
  'unslop',
  'unslop-code',
  'request-post',
  'updates',
  'something-off',
])

const SEE = 'What you should see'
const OFF = 'If something’s off'
const SUMMARY_WORDS = 25
// labels Electron draws itself, which no source of ours holds
const ELECTRON_LABELS = new Set(['Zoom In', 'Zoom Out', 'Actual Size'])

const LINK = /\[[^\]\n]*\]\(([^)\n]*)\)/g

const RULES = [
  [/`/, 'a backtick'],
  [/<\/?[a-z!]/i, 'HTML'],
  [/!\[/, 'an image'],
  [/(^|\s)~\//, 'a file path'],
  [/\/Users\//, 'a file path'],
  [/\b[\w-]+\.(?:md|json|sh|cjs|ts)\b/i, 'a file name'],
  [/\b[A-Z]{2,}_[A-Z0-9_]+\b/, 'a variable name'],
  [/\b(?:npm|npx|brew|sudo) /, 'a command line'],
  [/\bmeshctl\b/, 'a command line'],
  [/\bgh auth\b/, 'a command line'],
  [/\btailscale serve\b/, 'a command line'],
  [/(^|\s)--[a-z]/i, 'a command flag'],
  [/\bhttp:\/\//i, 'a link that is not https'],
]

/** The text of every bold span in a page: the labels it says the app draws. */
export function guideLabels(markdown) {
  return [...markdown.matchAll(/\*\*([^*\n]+)\*\*/g)].map((match) => match[1])
}

/** Whether a label is a whole drawn text: a string the app's scripts hold or text between tags in its page. Comments never count; Electron's own role labels always do. */
export function labelDrawn(label, texts) {
  return ELECTRON_LABELS.has(label) || texts.some((text) => text.trim() === label)
}

function sections(lines) {
  const found = []
  for (const line of lines) {
    const heading = /^## (.*)$/.exec(line)
    if (heading) found.push({ name: heading[1].trim(), lines: [] })
    else if (found.length > 0) found.at(-1).lines.push(line)
  }
  return found
}

/** The problems found in one page, empty when it is fine. `id` names the page in the messages. */
export function checkGuidePage(id, markdown) {
  const problems = []
  const bad = (text) => problems.push(`${id}: ${text}`)

  for (const match of markdown.matchAll(LINK)) {
    const target = match[1]
    const guide = /^guide:([a-z-]+)$/.exec(target)
    if (guide ? !GUIDE_ORDER.includes(guide[1]) : !/^https:\/\/\S+$/.test(target)) bad(`link target ${target} is not an https link or a guide page`)
  }
  const text = markdown.replace(LINK, (whole) => whole.slice(0, whole.indexOf('](') + 1))
  for (const [pattern, what] of RULES) if (pattern.test(text)) bad(`holds ${what}`)

  const lines = markdown.split('\n')
  if (!/^# \S/.test(lines[0] ?? '')) bad('does not start with a # title')
  const firstSection = lines.findIndex((line) => line.startsWith('## '))
  const head = lines.slice(1, firstSection < 0 ? lines.length : firstSection).join('\n').trim()
  if (head === '') bad('has no summary')
  else {
    if (/\n\s*\n/.test(head)) bad('has more than one paragraph before its first ## section')
    const sentences = head.split(/(?<=[.!?])\s+/).filter(Boolean)
    if (sentences.length !== 1) bad(`has ${sentences.length} summary sentences, not one`)
    const words = head.split(/\s+/).length
    if (words > SUMMARY_WORDS) bad(`has a summary of ${words} words, over ${SUMMARY_WORDS}`)
  }

  const parts = sections(lines)
  const names = parts.map((part) => part.name)
  const tasks = parts.slice(0, -2)
  if (names.at(-1) !== OFF || names.at(-2) !== SEE || tasks.length === 0 || tasks.some((part) => part.name === SEE || part.name === OFF)) {
    bad(`must have one or more ## task sections, then ## ${SEE}, then ## ${OFF}`)
    return problems
  }
  for (const part of tasks) {
    if (!part.lines.some((line) => /^\d+\. \S/.test(line))) bad(`the section ${part.name} has no numbered steps`)
  }
  if (parts.at(-2).lines.join('').trim() === '') bad(`${SEE} is empty`)
  const bullets = parts.at(-1).lines.filter((line) => /^- \S/.test(line)).length
  if (bullets < 3 || bullets > 5) bad(`${OFF} has ${bullets} bullets, not 3 to 5`)
  return problems
}

/** The source of public/guide-pages.js for the pages in `dir`: one frozen list, in GUIDE_ORDER. */
export function buildGuideModule(dir) {
  const pages = GUIDE_ORDER.map((id) => {
    const markdown = readFileSync(join(dir, `${id}.md`), 'utf8')
    const lines = markdown.split('\n')
    const end = lines.findIndex((line, at) => at > 0 && line.startsWith('## '))
    const summary = lines.slice(1, end < 0 ? lines.length : end).join('\n').trim()
    // the task sections' names, for the launcher's Guide rows (C16); the closing two are on every page
    const headings = sections(lines).map((part) => part.name).filter((name) => name !== SEE && name !== OFF)
    return { id, title: (lines[0] ?? '').replace(/^# /, ''), summary, markdown, headings }
  })
  return [
    '// Generated by scripts/guide-pages.mjs from docs/guide. Do not edit: change the pages and run the script.',
    `export const GUIDE_PAGES = Object.freeze([${pages.map((page) => `\n  ${JSON.stringify(page)},`).join('')}\n])`,
    '',
  ].join('\n')
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(join(root, 'public', 'guide-pages.js'), buildGuideModule(join(root, 'docs', 'guide')))
}
