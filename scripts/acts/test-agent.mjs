// The ACTS test agent: a stand-in run for both server paths (never a model call) that does what the
// first word of the message asks, from the tck-* prefixes of the ACTS behaviour contract (§11). Only
// the behaviours in BEHAVIOURS are implemented, and sut-behaviors.yaml declares exactly those; any
// other tck- name fails the task, as the kit's integration guide asks. Text without a tck- name
// completes, upper-cased, as the kit's echo agent does.

export const BEHAVIOURS = ['tck-complete-task', 'tck-artifact-text', 'tck-stream-basic', 'tck-long-running', 'tck-cancel', 'tck-task-failure', 'tck-artifact-data']
export const TIMING = { longRunningMs: 2000, cancelSafetyMs: 30_000 }

/** The tck- name the message starts with, read to the end of the word; undefined when there is none. */
export const behaviourOf = (text) => /^(tck-[a-z0-9-]+)(?=\s|$)/.exec(text)?.[1]

/** Resolves true when `signal` aborts, false after `ms`. */
const wait = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) return resolve(true)
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(false) }, ms)
  const stop = () => { clearTimeout(timer); resolve(true) }
  signal.addEventListener('abort', stop, { once: true })
})

/** What the run does for one message: completed (with a data object for tck-artifact-data), failed, or aborted by a cancel. */
export async function act(text, signal, onState, timing = TIMING) {
  const behaviour = behaviourOf(text)
  if (behaviour !== undefined && !BEHAVIOURS.includes(behaviour)) return { outcome: 'failed', reason: `not-implemented: ${behaviour}` }
  // as a real run does, report WORKING after the server has answered the call that started the task
  await new Promise((resolve) => setImmediate(resolve))
  onState('working')
  if (behaviour === 'tck-task-failure') return { outcome: 'failed', reason: 'tck-task-failure' }
  if (behaviour === 'tck-long-running' && await wait(timing.longRunningMs, signal)) return { outcome: 'aborted' }
  if (behaviour === 'tck-cancel') return (await wait(timing.cancelSafetyMs, signal)) ? { outcome: 'aborted' } : { outcome: 'failed', reason: 'cancel-timeout' }
  const done = { outcome: 'completed', text: text.toUpperCase() }
  return behaviour === 'tck-artifact-data' ? { ...done, data: { behaviour, chars: text.length } } : done
}

/**
 * Path A (src/a2a.ts): the `run` of `unslopSkill`. Code 0 completes with the text and the result as a
 * data part, as unslop does; code 13 ends the task FAILED with "failed: <reason>", unslop's own route.
 */
export const pathARun = (timing = TIMING) => async (task, onState) => {
  const r = await act(task.text, task.signal, onState, timing)
  const common = { rulesSha256: '', model: 'stand-in', attempts: 1, calls: 1, hard: {}, warnings: [], ms: { queued: 0, load: 0, model: 0, check: 0 } }
  if (r.outcome === 'completed') return { code: 0, status: 'rewritten', text: r.text, ...common }
  return { code: 13, status: 'failed', reason: r.outcome === 'aborted' ? 'cancelled' : r.reason, text: '', ...common }
}

/** Path B (src/kit/front-door.ts): a kit `Run`. `failed` is the executor's own FAILED route; a cancelled task is already ended by the executor. */
export const pathBRun = (timing = TIMING) => async (input, _options, signal, onState) => {
  const r = await act(input, signal, onState, timing)
  if (r.outcome === 'completed') return { state: 'completed', text: r.text, ...(r.data ? { data: r.data } : {}) }
  return { state: 'failed', reason: r.outcome === 'aborted' ? 'cancelled' : r.reason }
}
