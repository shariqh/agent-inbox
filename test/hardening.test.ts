// test/hardening.test.ts
// Fix round 1 (security sweep + findings triage): two client-side hardening fixes to
// public/app.js, pinned as SOURCE TEXT the same way test/shell.test.ts does for
// load()'s catch behaviour — these assert WHICH construct the code uses, which a
// runtime assertion cannot distinguish. The jsdom harness added in test/dom/ covers
// the observable half (test/dom/toggle-row.test.ts drives the write path end to end).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')

// Fix 2: changeAnswer() used to POST to /api/items/:id/reply and throw away the
// response. The server can legitimately refuse (src/store.ts's replyItem guard — an
// already-picked-up reply cannot be silently blanked), returning { ok: false }. Nothing
// read it: the human clicked "Change answer" and nothing
// happened, with zero explanation.
describe('changeAnswer surfaces a refused undo instead of silently doing nothing (fix 2)', () => {
  it('reads `ok` off the reply response and branches on refusal', () => {
    const m = js.match(/async function changeAnswer\([\s\S]*?\n\}/)
    expect(m, 'changeAnswer() not found').toBeTruthy()
    const body = m![0]
    expect(body).toMatch(/\.ok\b/)
    expect(body).toMatch(/if\s*\(\s*!res\.ok\s*\)/)
  })

  it('mirrors the row Undo flow\'s refusal copy (rowview.js undoRefusal) rather than a second phrasing', () => {
    const m = js.match(/async function changeAnswer\([\s\S]*?\n\}/)
    const body = m![0]
    expect(body).toMatch(/undoRefusal\(/)
  })

  it('does not fall through to load() on refusal, leaving the UI unchanged', () => {
    const m = js.match(/async function changeAnswer\([\s\S]*?\n\}/)
    const body = m![0]
    // the refusal branch must `return` before reaching the trailing load()
    const refusalBranch = body.match(/if\s*\(\s*!res\.ok\s*\)\s*\{([\s\S]*?)\n\s*\}/)
    expect(refusalBranch, 'no refusal branch found').toBeTruthy()
    expect(refusalBranch![1]).toMatch(/return/)
  })

  it('the one call site passes a target element for the refusal message, the card button\'s own slot', () => {
    expect(js).toMatch(/changeAnswer\(it,\s*msg\)/)
    // the staged row's Undo was the other caller; it is gone, so this is the only one
    expect([...js.matchAll(/\bchangeAnswer\((?!\))/g)].length).toBe(2) // the call and the declaration
  })
})

// Fix 3: every write-path fetch used to be a bare `await fetch(...)` with no try/catch
// — a network failure became an unhandled rejection: no console signal, no user
// feedback, and the optimistic UI may already have updated. A single shared helper
// (postJSON) is used everywhere instead of six bespoke try/catch blocks.
describe('every write-path fetch has a catch with a visible signal (fix 3)', () => {
  it('postJSON exists and its catch logs and sets a visible #status signal', () => {
    const m = js.match(/async function postJSON\([\s\S]*?\n\}/)
    expect(m, 'postJSON() not found').toBeTruthy()
    const body = m![0]
    expect(body).toMatch(/catch\s*\(\s*\w+\s*\)\s*\{/)
    const caught = body.match(/catch\s*\(\s*(\w+)\s*\)\s*\{([\s\S]*?)\n\s*\}\s*$/)
    expect(caught, 'no catch(err) { … } block found in postJSON').toBeTruthy()
    const [, errName, catchBody] = caught!
    expect(catchBody).toMatch(new RegExp(`console\\.error\\(.*${errName}`))
    expect(catchBody).toContain("'disconnected'")
    expect(catchBody).toMatch(/return null/)
  })

  it('no write-path call site is a bare unguarded `await fetch(` any more', () => {
    // load() (GET, already wrapped) and renderSetup() (GET, already wrapped) and
    // postJSON's own internal fetch are the only remaining `await fetch(` call sites.
    const wrappedRanges = ['load', 'renderSetup', 'postJSON'].map((name) => {
      const match = new RegExp(`^async function ${name}\\([\\s\\S]*?\\n\\}`, 'm').exec(js)
      expect(match, `${name}() not found`).toBeTruthy()
      return { start: match!.index, end: match!.index + match![0].length }
    })
    // Check actual function boundaries, not a lookback window whose size changes
    // when boot protection or conditional reads add legitimate lines to load().
    for (const match of js.matchAll(/await fetch\(/g)) {
      const inKnownWrapped = wrappedRanges.some(({ start, end }) => match.index >= start && match.index < end)
      expect(inKnownWrapped, `unexpected bare await fetch( at offset ${match.index}`).toBe(true)
    }
  })

  it('save(), sendReply(), act(), changeAnswer(), and the board annotate/archive/unarchive handlers all route through postJSON', () => {
    const functionBody = (name: string) => {
      const match = new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`, 'm').exec(js)
      expect(match, `${name}() not found`).toBeTruthy()
      return match![0]
    }
    // release 6: sendReply holds an answer under the Undo line; sendReplyNow makes the write
    expect(functionBody('sendReply')).toMatch(/return sendReplyNow\(it, args\)/)
    expect(functionBody('sendReplyNow')).toMatch(/withPendingResponse\(\(\) => submitItemReply\(\.\.\.args\)\)/)
    expect(functionBody('submitItemReply')).toMatch(/await postItemReply\(/)
    expect(functionBody('changeAnswer')).toMatch(/await postItemReply\(/)
    expect(functionBody('postItemReply')).toMatch(/return postJSON\(/)
    // release 6: act holds E, X and "I've done my part" under the Undo line; actNow makes the write
    expect(functionBody('act')).toMatch(/return actNow\(id, action\)/)
    expect(functionBody('actNow')).toMatch(/await postJSON\(/)
    // board row note (shared by the matrix and the triage card since Task 13),
    // the archived-board Un-archive handler, and the Archive-confirm button —
    // a per-function existence check rather than a whole-file occurrence count:
    // a count needs editing on every legitimate refactor of these call sites,
    // and each such edit is a chance to silently weaken the guard.
    const boardsApiPattern = /postJSON\(`\/api\/boards\//

    const rowAnswerEl = js.match(/function rowAnswerEl\([\s\S]*?\n\}/)
    expect(rowAnswerEl, 'rowAnswerEl is missing').toBeTruthy()
    // release 6: save holds a waiting row's answer under the Undo line; saveNow makes the write
    expect(rowAnswerEl![0]).toMatch(/return saveNow\(choice, typed\)/)
    expect(rowAnswerEl![0]).toMatch(/const saveNow = \(choice = null, typed = choice \? choice\.text : input\.value, pins = \{ board: b, row: r \}\) => withPendingResponse\(async \(\) => \{/)
    expect(rowAnswerEl![0], 'rowAnswerEl does not call postJSON(').toMatch(boardsApiPattern)

    const unarchiveHandler = js.match(/btn\('Un-archive',[\s\S]*?\}\)\)/)
    expect(unarchiveHandler, 'the board Un-archive handler is missing').toBeTruthy()
    expect(unarchiveHandler![0], 'the Un-archive handler does not call postJSON(').toMatch(boardsApiPattern)

    const archiveBtnFn = js.match(/function archiveBtn\([\s\S]*?\n\}/)
    expect(archiveBtnFn, 'archiveBtn is missing').toBeTruthy()
    expect(archiveBtnFn![0], 'archiveBtn does not call postJSON(').toMatch(boardsApiPattern)
  })
})
