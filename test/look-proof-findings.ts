// test/look-proof-findings.ts: what the live test (test/look-proof-live.test.ts) makes of a run's step results, as pure
// helpers: the findings in TODAY's terms, the problems that are not findings, the states and held selectors a case
// names, the presses a run made, what its readbacks read, the folders a Mac's seeds make, and the counts the README
// states. Nothing here starts Chrome, so the fast test (test/look-proof-findings.test.ts) covers it without the switch.
//
// Deliberately NOT named *.test.ts: it is imported, never collected.
import type { Case, Step } from '../scripts/look-proof/cases.mjs'
import type { StepResult } from '../scripts/look-proof/proof.mjs'

/** A measure step's failures, as step results carry them (scripts/look-proof/measure.d.mts). */
type Failures = {
  contrast?: Array<{ path: string; ratio: number }>
  clip?: Array<{ path: string }>
  overlap?: Array<{ a: string; b: string }>
  marks?: Array<{ path: string; ratio: number }>
  colours?: Array<{ path: string; colour: string; properties: string[] }>
  cvd?: Array<{ a: string; b: string; vision: string; distance: number; target: number }>
}

/** Each top-level measure step's state: the name of the last picture step before it, or '' when none. */
export function statesOf(steps: Step[]): string[] {
  const states: string[] = []
  let shown = ''
  for (const step of steps) {
    if (step.do === 'picture') shown = step.name
    if (step.do === 'measure') states.push(shown)
  }
  return states
}

/**
 * The selectors of every still step (P3) as the case writes them, one list per top-level still step in order, so a
 * moved box is named without its random card id.
 */
export function heldOf(steps: Step[]): string[][] {
  return steps.flatMap((step) => (step.do === 'still' ? [step.selectors] : []))
}

/**
 * A combination's measure and still findings in TODAY's terms, sorted, without repeats. It reads every still step
 * (P3): the k-th still result's moves are named through `held[k]`.
 */
export function findingsOf(results: StepResult[], states: string[], held: string[][]): string[] {
  const measures = results.filter((s) => s.do === 'measure')
  if (measures.length !== states.length) throw new Error(`the run has ${measures.length} measure steps, the case ${states.length}`)
  const moves = results.filter((s) => s.do === 'still').flatMap((still, k) => {
    const selectors = (still.selectors ?? []) as string[]
    const moved = (still.moved ?? []) as Array<{ selector: string }>
    return moved.map((m) => `moved ${held[k]?.[selectors.indexOf(m.selector)] ?? m.selector}`)
  })
  return [...new Set([
    ...measures.flatMap((measure, i) => {
      const failures = (measure.failures ?? {}) as Failures
      const at = states[i]
      return [
        ...(failures.contrast ?? []).map((f) => `${at}: contrast ${f.ratio} at ${f.path}`),
        ...(failures.clip ?? []).map((f) => `${at}: clip ${f.path}`),
        ...(failures.overlap ?? []).map((f) => `${at}: overlap ${f.a} and ${f.b}`),
        ...(failures.marks ?? []).map((f) => `${at}: mark ${f.ratio} at ${f.path}`),
        ...(failures.colours ?? []).map((f) => `${at}: colour ${f.colour} at ${f.path}`),
        ...(failures.cvd ?? []).map((f) => `${at}: cvd ${f.a} and ${f.b} ${f.distance} ${f.vision}`),
      ]
    }),
    ...moves,
  ])].sort()
}

/** Every problem that is not one of findingsOf's: a press, a count, a poll, an empty measure, an error. */
export function otherProblems(results: StepResult[], at = ''): string[] {
  return results.flatMap((s) => {
    let own = s.problems
    if (s.do === 'measure') {
      const f = (s.failures ?? {}) as Failures
      // a measure step's own problems come first (emptyMeasure), then one per failure
      const failures = (f.contrast?.length ?? 0) + (f.marks?.length ?? 0) + (f.colours?.length ?? 0) + (f.cvd?.length ?? 0)
        + (f.overlap?.length ?? 0) + (f.clip?.length ?? 0)
      own = own.slice(0, Math.max(0, own.length - failures))
    }
    if (s.do === 'still') own = own.slice(0, Math.max(0, own.length - ((s.moved ?? []) as unknown[]).length - (s.during ?? []).filter((d) => !d.ok).length))
    return [...own.map((p) => `${at}step ${s.index} ${s.do}: ${p}`), ...otherProblems(s.during ?? [], `${at}step ${s.index} during, `)]
  })
}

/** How many press steps a combination's run made, those inside a still step's `during` included, and how many of them landed on a control built again (`rebuilt: true`). */
export function pressesOf(results: StepResult[]): { presses: number; rebuilt: number } {
  let presses = 0
  let rebuilt = 0
  for (const s of results) {
    if (s.do === 'press') {
      presses += 1
      if (s.rebuilt === true) rebuilt += 1
    }
    const inner = pressesOf(s.during ?? [])
    presses += inner.presses
    rebuilt += inner.rebuilt
  }
  return { presses, rebuilt }
}

/**
 * What a combination's readback steps read, in order, those during a still step included: each step's mode, the number
 * it read under its selector and, for rails, each rail's ask, length in px and minutes. Said, not judged: a passing
 * run keeps no report, so the live test prints this for the record.
 */
export function readbacksOf(results: StepResult[]): string {
  const parts: string[] = []
  const walk = (list: StepResult[]) => {
    for (const s of list) {
      if (s.do === 'readback') {
        const rails = Array.isArray(s.rails) ? (s.rails as Array<{ ask: string; px: number; minutes: number }>) : []
        const lengths = rails.length > 0 ? ` (${rails.map((r) => `${r.ask} ${r.px} px ${r.minutes} min`).join(', ')})` : ''
        parts.push(`${String(s.mode)} ${String(s.items)} in ${String(s.selector)}${lengths}`)
      }
      walk(s.during ?? [])
    }
  }
  walk(results)
  return parts.join('; ')
}

/** The seed ops a case runs: its seed list, and any seed step, inside a still step's `during` too. */
function seedOpsOf(c: Case): string[] {
  const inSteps = (steps: Step[]): string[] => steps.flatMap((s) => [
    ...(s.do === 'seed' ? [s.op] : []),
    ...(s.do === 'still' ? inSteps(s.during) : []),
  ])
  return [...c.seed.map((s) => s.op), ...inSteps(c.steps)]
}

/** What a Mac's folder holds after the case's seeds: the store, and the mesh and work folders only a seed makes. */
export function macFolderOf(c: Case): string[] {
  const ops = seedOpsOf(c)
  return ['db', ...(ops.includes('mesh') ? ['mesh'] : []), ...(ops.includes('status') ? ['work'] : [])].sort()
}

/** The README's count for each case: its `### <case>` heading in `## What each case fails on look/1`, and its line `Lines in `TODAY`: <n>.` */
export function readmeCounts(readme: string): Record<string, number> {
  const start = readme.indexOf('## What each case fails on look/1')
  if (start < 0) return {}
  const rest = readme.slice(start + 1)
  const next = rest.search(/\n## /)
  const section = next < 0 ? rest : rest.slice(0, next)
  const counts: Record<string, number> = {}
  for (const part of section.split(/\n(?=### )/)) {
    const heading = /^### (\S+)/.exec(part)
    const line = /^Lines in `TODAY`: (\d+)\.$/m.exec(part)
    if (heading && line) counts[heading[1]!] = Number(line[1])
  }
  return counts
}
