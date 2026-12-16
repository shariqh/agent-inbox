// test/usage-corpus.ts — #693's cost corpus: synthetic Claude Code transcripts sized like a heavy user's 30 days
// (docs/superpowers/specs/2026-12-14-token-usage-design.md, "Cost"). Never built from real files.
//
// At scale 1: 3,000 main transcripts and 6,000 subagent files, about 6 GB, the largest 400 MB and the median near
// 300 KB, about 2 million assistant records with parallel-call duplicates, running output counts, /branch copies,
// overlong tool results and a few user records holding a nested "assistant". It writes `expected.json` beside the
// `.claude` folder with each chat's totals by the counting rule, so a run can check the counter's sums.
//
//   npx tsx test/usage-corpus.ts <empty dir> [scale]
//
// Deliberately NOT named *.test.ts. test/chat-usage-corpus.test.ts builds a tiny one.
import { closeSync, mkdirSync, openSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'

export interface CorpusExpected {
  chats: Record<string, { in: number; out: number; subagentsIn: number; subagentsOut: number }>
  mainFiles: number
  subagentFiles: number
  bytes: number
  largest: number
  median: number
  assistantRecords: number
}

const MB = 1024 * 1024
const DAY = 86_400_000
const SLUGS = ['-Users-example-dev-garden', '-Users-example-dev-garden-wt-x', '-Users-example-dev-studio', '-Users-example-dev-laptop', '-Users-example-notes']

/** A small deterministic PRNG (mulberry32), so a scale and seed always give the same corpus. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const normal = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r())
const uuid = (n: number, salt: number) => {
  const h = (n * 2654435761 + salt * 40503) >>> 0
  const x = h.toString(16).padStart(8, '0')
  const y = n.toString(16).padStart(12, '0')
  return `${x}-${y.slice(0, 4)}-4${y.slice(4, 7)}-8${y.slice(7, 10)}-${(salt.toString(16) + y).slice(-12).padStart(12, '0')}`
}

// filler text with the escapes real tool output has; slices of one flat string are cheap
const FILLER = (() => {
  const chunk = 'export function plant(seed) {\\n  return \\"garden\\" + seed // watered\\n}\\n\\tlorem ipsum dolor sit amet, the studio laptop é '
  return chunk.repeat(Math.ceil((4 * MB) / chunk.length))
})()
const fill = (n: number) => {
  let s = FILLER.slice(0, Math.max(0, n))
  // never end on a lone backslash, which would escape the closing quote
  while (s.endsWith('\\')) s = s.slice(0, -1)
  return s
}

interface Turn { lines: string[]; id: string; tokensIn: number; out: number; sub: boolean }

/** One assistant turn (with its parallel copies) and the user record that follows it. Deterministic per file and turn. */
function turn(fileSeed: number, t: number, at: number, opts: { sub: boolean; sid: string }): Turn {
  const r = rng(fileSeed * 1_000_003 + t)
  const id = `msg_${fileSeed.toString(36)}_${t.toString(36)}`
  const input = Math.floor(r() * 50)
  const cw = Math.floor(r() * 4000)
  const cr = Math.floor(r() * 200_000)
  const out = 1 + Math.floor(r() * 2000)
  const ts = new Date(at).toISOString()
  const head = `{"parentUuid":"${uuid(t, fileSeed)}","isSidechain":${opts.sub},"userType":"external","cwd":"/Users/example/dev/garden","sessionId":"${opts.sid}","version":"2.1.0","gitBranch":"main","message":{"id":"${id}","type":"message","role":"assistant","model":"claude-opus-x","content":[`
  const tail = (o: number) => `],"stop_reason":"tool_use","stop_sequence":null,"usage":{"input_tokens":${input},"cache_creation_input_tokens":${cw},"cache_read_input_tokens":${cr},"output_tokens":${o},"service_tier":"standard"}},"requestId":"req_${t}","type":"assistant","uuid":"${uuid(t + 7, fileSeed)}","timestamp":"${ts}"}`
  // most replies are short; one in 2,000 writes a big file through a tool call
  const big = r() < 0.0005
  const textLen = big ? Math.floor(100_000 + r() * 1_900_000) : Math.floor(Math.exp(6.2 + 0.7 * normal(r)))
  const lines: string[] = []
  const block = (kind: number) => kind === 0 ? `{"type":"text","text":"${fill(textLen)}"}` : `{"type":"tool_use","id":"toolu_${t}_${kind}","name":"Write","input":{"file_path":"/Users/example/dev/garden/a.ts","content":"${fill(kind === 1 ? textLen : 200)}"}}`
  // one in five turns is a parallel tool call: two or three records under one id, the first sometimes with a running output count
  const copies = r() < 0.2 ? 2 + Math.floor(r() * 2) : 1
  const placeholder = copies > 1 && r() < 0.5
  for (let k = 0; k < copies; k++) lines.push(head + block(k) + tail(placeholder && k === 0 ? 1 : out))
  // the tool result: usually a few KB, sometimes a large one; one in twenty carries a nested object that names "assistant"
  const resultLen = r() < 0.001 ? Math.floor(50_000 + r() * 550_000) : Math.floor(Math.exp(7.2 + 0.8 * normal(r)))
  const nested = r() < 0.05 ? ',"toolUseResult":{"messages":[{"role":"assistant","type":"assistant"}]}' : ''
  lines.push(`{"parentUuid":"${uuid(t + 3, fileSeed)}","isSidechain":${opts.sub},"userType":"external","cwd":"/Users/example/dev/garden","sessionId":"${opts.sid}","type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_${t}_0","type":"tool_result","content":"${fill(resultLen)}"}]}${nested},"uuid":"${uuid(t + 5, fileSeed)}","timestamp":"${ts}"}`)
  return { lines, id, tokensIn: input + cw + cr, out, sub: opts.sub }
}

class Writer {
  private fd: number
  private parts: string[] = []
  private pending = 0
  bytes = 0
  constructor(path: string) { this.fd = openSync(path, 'w') }
  line(s: string) {
    this.parts.push(s, '\n')
    this.pending += s.length + 1
    if (this.pending > 4 * MB) this.flush()
  }
  flush() {
    if (!this.parts.length) return
    const b = Buffer.from(this.parts.join(''))
    writeSync(this.fd, b)
    this.bytes += b.length
    this.parts = []
    this.pending = 0
  }
  close(): number {
    this.flush()
    closeSync(this.fd)
    return this.bytes
  }
}

/** Writes turns until the file reaches `target` bytes; returns its sums by the counting rule. */
function writeTranscript(path: string, target: number, fileSeed: number, startAt: number, opts: { sub: boolean; sid: string; copyFrom?: { seed: number; turns: number; startAt: number } }) {
  const w = new Writer(path)
  const ids = new Set<string>()
  let tokensIn = 0
  let out = 0
  let records = 0
  let at = startAt
  const add = (tr: Turn) => {
    for (const l of tr.lines) w.line(l)
    records += tr.lines.length - 1
    if (!ids.has(tr.id)) {
      ids.add(tr.id)
      tokensIn += tr.tokensIn
      out += tr.out
    }
  }
  // a /branch copy starts with its source's history, record for record
  if (opts.copyFrom) {
    for (let t = 0; t < opts.copyFrom.turns; t++) add(turn(opts.copyFrom.seed, t, opts.copyFrom.startAt + t * 20_000, { sub: false, sid: opts.sid }))
    at = opts.copyFrom.startAt + opts.copyFrom.turns * 20_000
  }
  if (!opts.sub) w.line(`{"type":"user","cwd":"/Users/example/dev/garden","entrypoint":"cli","sessionId":"${opts.sid}","timestamp":"${new Date(at).toISOString()}","message":{"role":"user","content":"plant the garden"}}`)
  let t = 0
  while (t === 0 || estimate(w) < target) {
    add(turn(fileSeed, t, at, opts))
    at += 20_000
    t++
    if (t % 4 === 0) w.flush()
  }
  const bytes = w.close()
  const end = new Date(at)
  utimesSync(path, end, end)
  return { bytes, tokensIn, out, records, turns: t, lastAt: at }
}
const estimate = (w: Writer) => w.bytes + (w as unknown as { pending: number }).pending

export function buildCorpus(root: string, scale = 1, now = Date.now()): CorpusExpected {
  const r = rng(693)
  const mains = Math.max(3, Math.round(3000 * scale))
  const subs = Math.round(6000 * scale)
  const totalTarget = 6 * 1024 * MB * scale
  const largest = Math.round(400 * MB * scale)
  // lognormal sizes around a 300 KB median, scaled so the corpus totals its target with the one large file
  const raw = Array.from({ length: mains + subs - 1 }, () => Math.exp(Math.log(300 * 1024) + 1.21 * normal(r)))
  const rawSum = raw.reduce((a, b) => a + b, 0)
  const k = (totalTarget - largest) / rawSum
  const sizes = [largest, ...raw.map((x) => Math.min(largest, Math.max(2048, Math.round(x * k))))]
  const expected: CorpusExpected = { chats: {}, mainFiles: mains, subagentFiles: subs, bytes: 0, largest: 0, median: 0, assistantRecords: 0 }
  const fileSizes: number[] = []
  const made: Array<{ id: string; slug: string; seed: number; turns: number; startAt: number }> = []
  for (let i = 0; i < mains; i++) {
    const slug = SLUGS[i % SLUGS.length]!
    const id = uuid(i + 1, 1)
    const startAt = now - Math.floor(r() * 30 * DAY)
    const dir = join(root, '.claude', 'projects', slug)
    mkdirSync(dir, { recursive: true })
    // one chat in thirty is a /branch of an earlier one
    const source = i > 10 && r() < 1 / 30 ? made[Math.floor(r() * made.length)] : undefined
    const copyFrom = source ? { seed: source.seed, turns: Math.max(1, Math.floor(source.turns / 2)), startAt: source.startAt } : undefined
    const res = writeTranscript(join(dir, `${id}.jsonl`), sizes[i]!, i + 1, startAt, { sub: false, sid: id, copyFrom })
    made.push({ id, slug, seed: i + 1, turns: res.turns, startAt })
    expected.chats[id] = { in: res.tokensIn, out: res.out, subagentsIn: 0, subagentsOut: 0 }
    expected.bytes += res.bytes
    expected.assistantRecords += res.records
    fileSizes.push(res.bytes)
  }
  // subagent files go to two chats in five, several each
  for (let j = 0; j < subs; j++) {
    const owner = made[Math.floor(Math.pow(r(), 1.5) * made.length * 0.4)]!
    const dir = join(root, '.claude', 'projects', owner.slug, owner.id, 'subagents')
    mkdirSync(dir, { recursive: true })
    const res = writeTranscript(join(dir, `agent-a${j.toString(16)}.jsonl`), sizes[mains + j - 1] ?? 4096, 1_000_000 + j, owner.startAt + 60_000, { sub: true, sid: owner.id })
    const e = expected.chats[owner.id]!
    e.in += res.tokensIn
    e.out += res.out
    e.subagentsIn += res.tokensIn
    e.subagentsOut += res.out
    expected.bytes += res.bytes
    expected.assistantRecords += res.records
    fileSizes.push(res.bytes)
  }
  fileSizes.sort((a, b) => a - b)
  expected.largest = fileSizes[fileSizes.length - 1] ?? 0
  expected.median = fileSizes[Math.floor(fileSizes.length / 2)] ?? 0
  writeFileSync(join(root, 'expected.json'), JSON.stringify(expected))
  return expected
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, scale] = process.argv.slice(2)
  if (!dir) {
    console.error('usage: tsx test/usage-corpus.ts <empty dir> [scale]')
    process.exit(2)
  }
  const t = performance.now()
  const e = buildCorpus(dir, scale ? Number(scale) : 1)
  console.log(JSON.stringify({ mainFiles: e.mainFiles, subagentFiles: e.subagentFiles, bytes: e.bytes, largest: e.largest, median: e.median, assistantRecords: e.assistantRecords, seconds: Math.round((performance.now() - t) / 1000) }))
}
