// The "Output figure" half of npm run usage:check (#693, "Not confirmed" item 1 of the token-usage design): is the
// output_tokens a Claude Code transcript holds the final count of a reply, or an early partial one? The counter keeps
// the largest count per message id and shrinks long strings away, so it cannot see what a reply wrote. This pass reads
// the transcripts again, line by line, with the counter's own listing rules and file guards, and keeps per message id
// only a few numbers for the length of one chat. It returns sums; no text, id, path or name leaves it.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isChatId } from './chat-parse.js'
import { DEFAULT_LIMITS, SLUG_DIR, SUBAGENT, TRANSCRIPT } from './chat-usage.js'

const NL = 0x0a
const ASSISTANT = Buffer.from('"assistant"')
const SLICE = 1024 * 1024
const PLACEHOLDER_MAX_OUT = 5
const PLACEHOLDER_MIN_CHARS = 200

interface Message { records: number; first: number; kept: number; varied: boolean; chars: number; thinking: boolean }

export interface OutputFigure {
  /** message ids counted, each once per chat */
  messages: number
  /** of those, with more than one record */
  repeated: number
  /** of the repeated, those whose output count differed between records */
  changed: number
  outFirst: number
  outKept: number
  plain: { messages: number; chars: number; out: number; placeholders: number }
  thinking: { messages: number; chars: number; out: number }
  /** lines past the counter's line limit, never parsed */
  overlong: number
}

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 0xffffffff

function visibleChars(content: unknown): { chars: number; thinking: boolean } {
  if (typeof content === 'string') return { chars: content.length, thinking: false }
  let chars = 0
  let thinking = false
  if (!Array.isArray(content)) return { chars, thinking }
  for (const b of content as unknown[]) {
    if (b === null || typeof b !== 'object') continue
    const block = b as Record<string, unknown>
    if (block['type'] === 'thinking' || block['type'] === 'redacted_thinking') thinking = true
    else if (block['type'] === 'text' && typeof block['text'] === 'string') chars += block['text'].length
    else if (block['type'] === 'tool_use') chars += JSON.stringify(block['input'] ?? null)?.length ?? 0
  }
  return { chars, thinking }
}

function note(chat: Map<string, Message>, line: Buffer): void {
  let rec: unknown
  try { rec = JSON.parse(line.toString('utf8')) } catch { return }
  if (rec === null || typeof rec !== 'object') return
  const r = rec as Record<string, unknown>
  if (r['type'] !== 'assistant') return
  const m = r['message']
  if (m === null || typeof m !== 'object') return
  const msg = m as Record<string, unknown>
  const u = msg['usage']
  if (typeof msg['id'] !== 'string' || msg['id'].length === 0 || msg['id'].length > 200 || u === null || typeof u !== 'object') return
  const out = (u as Record<string, unknown>)['output_tokens']
  if (!count(out)) return
  const { chars, thinking } = visibleChars(msg['content'])
  const at = chat.get(msg['id'])
  if (!at) {
    chat.set(msg['id'], { records: 1, first: out, kept: out, varied: false, chars, thinking })
    return
  }
  at.records++
  if (out !== at.first) at.varied = true
  at.kept = Math.max(at.kept, out)
  at.chars += chars
  at.thinking ||= thinking
}

/** Reads one file as lines; false when the file cannot be read as a regular file this user owns. */
function eachLine(path: string, lineBytes: number, visit: (line: Buffer) => void, figure: OutputFigure): boolean {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch {
    return false
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || (process.getuid && s.uid !== process.getuid())) return false
    const buf = Buffer.allocUnsafe(SLICE)
    let carry: Buffer = Buffer.alloc(0)
    let skipping = false
    for (let pos = 0; ;) {
      const got = readSync(fd, buf, 0, SLICE, pos)
      if (got === 0) break
      pos += got
      const data = buf.subarray(0, got)
      let from = 0
      for (;;) {
        const nl = data.indexOf(NL, from)
        if (nl === -1) break
        if (skipping) skipping = false
        else {
          const line = carry.length ? Buffer.concat([carry, data.subarray(from, nl)]) : data.subarray(from, nl)
          if (line.length <= lineBytes) { if (line.includes(ASSISTANT)) visit(line) } else figure.overlong++
        }
        carry = Buffer.alloc(0)
        from = nl + 1
      }
      if (!skipping && from < got) {
        if (carry.length + got - from > lineBytes) {
          figure.overlong++
          skipping = true
          carry = Buffer.alloc(0)
        } else carry = Buffer.concat([carry, data.subarray(from, got)])
      }
    }
    return true
  } catch {
    return false
  } finally {
    closeSync(fd)
  }
}

/** Every chat's transcript files in the counter's listing order and caps: the newest chats first, subagent files after the chat's own. */
function listChats(home: string): string[][] {
  const root = join(home, '.claude', 'projects')
  try { if (!statSync(root).isDirectory()) return [] } catch { return [] }
  const ls = (p: string) => { try { return readdirSync(p, { withFileTypes: true }) } catch { return [] } }
  const mains = new Map<string, { path: string; base: string; mtimeMs: number }>()
  for (const dir of ls(root)) {
    if (!dir.isDirectory() || !SLUG_DIR.test(dir.name)) continue
    const base = join(root, dir.name)
    for (const e of ls(base)) {
      const id = TRANSCRIPT.exec(e.name)?.[1]
      if (!e.isFile() || !id || !isChatId(id) || mains.has(id)) continue
      try {
        const s = lstatSync(join(base, e.name))
        if (s.isFile()) mains.set(id, { path: join(base, e.name), base, mtimeMs: s.mtimeMs })
      } catch { /* gone */ }
    }
  }
  const chats: string[][] = []
  let subs = 0
  for (const [id, m] of [...mains].sort((x, y) => y[1].mtimeMs - x[1].mtimeMs).slice(0, DEFAULT_LIMITS.claudeFiles)) {
    const files = [m.path]
    let cut = false
    const dir = join(m.base, id, 'subagents')
    for (const s of ls(dir)) {
      if (!SUBAGENT.test(s.name) || !s.isFile()) continue
      if (subs >= DEFAULT_LIMITS.subagentFiles) { cut = true; break }
      try {
        if (lstatSync(join(dir, s.name)).isFile()) { files.push(join(dir, s.name)); subs++ }
      } catch { /* gone */ }
    }
    if (!cut) chats.push(files)
  }
  return chats
}

export function outputFigure(home: string): OutputFigure {
  const f: OutputFigure = {
    messages: 0, repeated: 0, changed: 0, outFirst: 0, outKept: 0,
    plain: { messages: 0, chars: 0, out: 0, placeholders: 0 }, thinking: { messages: 0, chars: 0, out: 0 }, overlong: 0,
  }
  for (const files of listChats(home)) {
    const chat = new Map<string, Message>()
    for (const path of files) eachLine(path, DEFAULT_LIMITS.lineBytes, (line) => note(chat, line), f)
    for (const m of chat.values()) {
      f.messages++
      if (m.records > 1) {
        f.repeated++
        if (m.varied) f.changed++
      }
      f.outFirst += m.first
      f.outKept += m.kept
      if (m.thinking) {
        f.thinking.messages++
        f.thinking.chars += m.chars
        f.thinking.out += m.kept
      } else {
        f.plain.messages++
        f.plain.chars += m.chars
        f.plain.out += m.kept
        if (m.kept <= PLACEHOLDER_MAX_OUT && m.chars >= PLACEHOLDER_MIN_CHARS) f.plain.placeholders++
      }
    }
  }
  return f
}
