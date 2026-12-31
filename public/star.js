// The hold under the Undo line (release 6, design 5): every way of handling an ask waits HOLD_MS
// before its write is sent, and Undo, Z or ⌘Z cancels it with no request. Pure: timers are
// injected, so the tests run on a hand clock. createStagedSend and canUndo are older pieces this
// builds on and keeps.
import { PRESS_LIMIT_MS } from './press.js'

// Gate 1: the star renders only when EXACTLY ONE option is recommended. Zero →
// nothing to accept. Two or more → the flag is ambiguous and the store does not
// validate it, so refuse rather than pick. Absence of a star is neutral.
export function starOption(item) {
  const options = item?.options ?? []
  const recommended = options.filter((o) => o && o.recommended === true)
  return recommended.length === 1 ? recommended[0] : null
}

// Gate 3: the tap stages the reply; it fires after `delayMs` (or immediately on
// flush — tab blur/close), and undo within the window cancels it outright so no
// request is ever made.
export function createStagedSend({ delayMs, setTimeoutFn, clearTimeoutFn, send }) {
  const pending = new Map() // key → { handle, payload }

  function fire(key) {
    const entry = pending.get(key)
    if (!entry) return
    pending.delete(key)
    send(entry.payload)
  }

  return {
    stage(key, payload) {
      const existing = pending.get(key)
      if (existing) clearTimeoutFn(existing.handle)
      const handle = setTimeoutFn(() => fire(key), delayMs)
      pending.set(key, { handle, payload })
    },
    undo(key) {
      const entry = pending.get(key)
      if (!entry) return false // already sent (or never staged) — cannot be undone
      clearTimeoutFn(entry.handle)
      pending.delete(key)
      return true
    },
    flush() {
      for (const [key, entry] of [...pending]) {
        clearTimeoutFn(entry.handle)
        pending.delete(key)
        send(entry.payload)
      }
    },
    pending(key) {
      return pending.has(key)
    },
  }
}

/** How long a way of handling an ask waits under the Undo line before its write is sent (U2). */
export const HOLD_MS = 5000

/**
 * The holds on asks (U2, U5). One per ask id: `hold` starts one (sending the ask's earlier held
 * write first), it fires after `delayMs` and runs `run`, and it is let go when `run`'s promise
 * settles or PRESS_LIMIT_MS after firing, whichever is first. `ids()` names every hold not let go
 * (held or sending), oldest first; `newest()` the last one still held. `onChange` is told after
 * every change, after the write when a hold fires; a throw in it is swallowed, so it never stops a
 * write or a flush. `same` names the decision: a hold whose `same` equals that of the ask's hold not
 * yet let go (held or sending) is the same press again, and changes nothing (the write is never sent
 * twice); `hold` returns false then.
 */
export function createHolds({
  delayMs = HOLD_MS,
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (handle) => clearTimeout(handle),
  onChange = () => {},
} = {}) {
  const entries = new Map() // id → { how, words, run, phase: 'held' | 'sending', release }
  const staged = createStagedSend({ delayMs, setTimeoutFn, clearTimeoutFn, send: ({ id, entry }) => fire(id, entry) })

  // a paint that throws never stops a write, nor the flush loop that sends the others
  function tell() {
    try {
      onChange()
    } catch {
      // the next change paints again
    }
  }

  function fire(id, entry) {
    if (entries.get(id) !== entry || entry.phase !== 'held') return
    entry.phase = 'sending'
    const letGo = () => {
      if (entries.get(id) !== entry) return
      clearTimeoutFn(entry.release)
      entries.delete(id)
      tell()
    }
    entry.release = setTimeoutFn(letGo, PRESS_LIMIT_MS)
    // the write first, then the paint
    let result
    try {
      result = entry.run()
    } catch (err) {
      result = Promise.reject(err)
    }
    tell()
    Promise.resolve(result).then(letGo, letGo)
  }

  function flushId(id) {
    const entry = entries.get(id)
    if (!entry || entry.phase !== 'held') return false
    staged.undo(id)
    fire(id, entry)
    return true
  }

  function undo(id) {
    const entry = entries.get(id)
    if (!entry || entry.phase !== 'held') return false
    staged.undo(id)
    entries.delete(id)
    tell()
    return true
  }

  function newest() {
    const held = [...entries].filter(([, e]) => e.phase === 'held').at(-1)
    return held ? { id: held[0], how: held[1].how, words: held[1].words } : null
  }

  return {
    hold(id, { how, words, run, same = null }) {
      if (same !== null && entries.get(id)?.same === same) return false
      flushId(id)
      const entry = { how, words, run, same, phase: 'held', release: null }
      entries.delete(id)
      entries.set(id, entry)
      staged.stage(id, { id, entry })
      tell()
      return true
    },
    undo,
    undoNewest() {
      const last = newest()
      return last ? undo(last.id) : false
    },
    flush() {
      for (const [id, entry] of [...entries]) if (entry.phase === 'held') flushId(id)
    },
    flushId,
    ids: () => [...entries.keys()],
    size: () => entries.size,
    newest,
  }
}

// the Undo line's words (design/one-at-a-time/index.html, the toast's WORDS and short())
const HOLD_WORDS = {
  done: 'Marked done', resolved: 'Resolved', dismissed: 'Dismissed', snoozed: 'Not now, back in 4 hours',
  pinned: 'Pinned for later', tomorrow: 'Back tomorrow', week: 'Back next week', clarify: 'Asked the agent to clarify',
  declined: 'Declined', later: 'I’ll take a while: the agent was told',
}

function short(t, n) {
  t = String(t ?? '')
  if (t.length <= n) return t
  const c = t.slice(0, n)
  const i = c.lastIndexOf(' ')
  return (i > n * 0.6 ? c.slice(0, i) : c).replace(/[\s,;:.]+$/, '') + '…'
}

/** What the Undo line says for a hold: what was done, then which ask. */
export function holdWords(how, { label = '', text = '', title = '' } = {}) {
  const said = how === 'answered' ? `Answered “${label}”` : how === 'sent' ? `Sent “${short(text, 40)}”` : HOLD_WORDS[how] ?? ''
  return `${said} · ${short(title, 48)}`
}

/**
 * U1: marks every held record `onHold: true` and clears the mark from every other, in place. A
 * poll answered 304 keeps the same objects, so a mark from an earlier load must be cleared here.
 */
export function markOnHold({ g, boards }, ids) {
  const mark = (record) => {
    if (!record) return
    if (ids.has(record.id)) record.onHold = true
    else delete record.onHold
  }
  for (const group of g?.needsYou ?? []) for (const it of group.items ?? []) mark(it)
  for (const group of g?.notes ?? []) for (const it of group.items ?? []) mark(it)
  for (const it of g?.done ?? []) mark(it)
  for (const b of boards ?? []) for (const r of b?.rows ?? []) mark(r)
}

// Once the agent has read the reply, un-sending it is a lie: the UI must refuse
// with an explanation rather than pretend it worked.
export function canUndo(item) {
  return !item?.reply_seen_at
}
