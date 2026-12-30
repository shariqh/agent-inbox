// A pressed button shows at once (slow links, #669). One press of a control that writes goes
// through these states, per ask ("scope": one question or one plan row):
//
//   sending  the pressed control, from the press itself until its request is answered
//   sent     the pressed control, from an answer that took it until the page has repainted
//   held     every other control of the same ask while either of those lasts
//
// While a press of an ask is sending or sent, a press of any control of that ask does nothing.
// A write that fails (no answer, an HTTP error, or no answer within PRESS_LIMIT_MS) ends the look
// at once and the controls work again; the reason waits here until the handler that made the
// write has finished. A refusal (an answer with ok: false) is the handler's to explain: the press
// stays sending until the handler has said why (refused()), and then ends at once as a failure
// does; a row's refused save that is re-read and sent once more stays one press until then.
// No DOM here: public/app.js draws these states.

export const PRESS_LIMIT_MS = 30_000
export const PRESS_FAILED = 'Not sent. Try again.'
export const PRESS_TIMED_OUT = 'No answer after 30 seconds. Try again.'

const REASONS = { failed: PRESS_FAILED, timeout: PRESS_TIMED_OUT }

export function createPresses() {
  // scope → { token, control, phase: 'sending' | 'sent' | 'over', reason }
  const presses = new Map()
  let lastToken = 0
  const byToken = (token) => {
    for (const [scope, press] of presses) if (press.token === token) return { scope, press }
    return null
  }
  return {
    /**
     * A press of `control` on `scope`: its token, or null while that ask has a press in flight. A `quiet`
     * press (a write held under the Undo line, release 6) draws no look; it still holds the ask's lock,
     * time limit and reason.
     */
    start(scope, control, quiet = false) {
      const now = presses.get(scope)
      if (now && now.phase !== 'over') return null
      lastToken += 1
      presses.set(scope, { token: lastToken, control, phase: 'sending', reason: '', quiet })
      return lastToken
    },
    /**
     * A write made for the press `token` was answered: 'ok', 'refused', 'failed' or 'timeout'.
     * The scope whose look changed, or null when nothing changed.
     */
    answered(token, outcome) {
      const hit = byToken(token)
      if (!hit || hit.press.phase !== 'sending') return null
      if (outcome === 'ok') hit.press.phase = 'sent'
      else if (REASONS[outcome]) {
        hit.press.phase = 'over'
        hit.press.reason = REASONS[outcome]
      } else return null
      return hit.scope
    },
    /**
     * The handler of the press `token` has explained a refusal: its look and lock end now, and
     * `reason`, if any, waits as a failure's does. The scope whose look changed, or null.
     */
    refused(token, reason = '') {
      const hit = byToken(token)
      if (!hit || hit.press.phase === 'over') return null
      hit.press.phase = 'over'
      hit.press.reason = reason
      return hit.scope
    },
    /** The handler of the press `token` has finished: the press is forgotten. Its scope, or null. */
    end(token) {
      const hit = byToken(token)
      if (!hit) return null
      presses.delete(hit.scope)
      return hit.scope
    },
    /** How `control` of `scope` looks now: 'sending', 'sent', 'held' or null. */
    look(scope, control) {
      const press = presses.get(scope)
      if (!press || press.phase === 'over' || press.quiet) return null
      return press.control === control ? press.phase : 'held'
    },
    /** The control the press `token` of `scope` was made with, or null. */
    control(token, scope) {
      const hit = byToken(token)
      return hit?.scope === scope ? hit.press.control : null
    },
    /** Whether `scope` has a quiet press sending or sent. */
    quiet(scope) {
      const press = presses.get(scope)
      return Boolean(press && press.phase !== 'over' && press.quiet)
    },
    /** A quiet press of `scope` draws its look from now on: its ask is back in the lists while its write is out. */
    show(scope) {
      const press = presses.get(scope)
      if (press) press.quiet = false
    },
    /** Whether `scope` has a press sending or sent. */
    live(scope) {
      const press = presses.get(scope)
      return Boolean(press && press.phase !== 'over')
    },
    /** The reason a failed press of `scope` gives while its handler finishes, or ''. */
    reason(scope) {
      const press = presses.get(scope)
      return press?.phase === 'over' ? press.reason : ''
    },
  }
}
