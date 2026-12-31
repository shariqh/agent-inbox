// scripts/look-proof/cases.mjs: the proof tool's cases as data. A case is a JSON file under
// scripts/look-proof/cases/: what to seed into a scratch store, then the steps to run on the page
// (press, type, measure, take a picture, check that boxes hold still). This file checks a case,
// expands it into the combinations to run (view, theme, size) and fills in the ids a seed made.
// It reads nothing but the case file and imports nothing from src/.
import { readFileSync } from 'node:fs'
import { FAMILIES } from './measure.mjs'

export const THEMES = Object.freeze(['dark', 'light'])
export const SIZES = Object.freeze([Object.freeze([1440, 900]), Object.freeze([1280, 800]), Object.freeze([1000, 700])])
const SIZE_NAMES = SIZES.map(([w, h]) => `${w}x${h}`)
// the sizes a case runs unless it names its own (`sizes`): 1280x800 is for the cases that ask for it
const DEFAULT_SIZES = Object.freeze(['1440x900', '1000x700'])
const listed = (names) => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
// this Mac's own Inbox; studio's Inbox seen by the owner from another Mac; and studio's seen by a guest (views.mjs)
export const VIEWS = Object.freeze(['this-mac', 'other-mac', 'guest'])

const NAME = /^[a-z0-9-]{1,40}$/
const CHECKS = ['overlap', 'clip', 'contrast', 'colours', 'cvd']
const EXCEPTION_KINDS = ['contrast', 'clip', 'overlap', 'colours', 'cvd']
const CASE_KEYS = ['name', 'about', 'views', 'sizes', 'page', 'bridges', 'storage', 'exceptions', 'marks', 'allow', 'pairs', 'seed', 'steps']
// the stand-in bridges a case may ask for, by view (views.mjs): `launch` stands in for the app's launch bridge
const BRIDGES = ['launch']
// a page case's page: a path inside the repository, relative, with no `..` segment and no backslash, ending .html
const PAGE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+\.html$/
// the steps that need the app's polls (a recorder counting them) or its store, which a page case does not have;
// `readback` reads the app's own routes
const APP_ONLY_DOS = ['wait', 'still', 'seed', 'readback', 'reload']
const VISIONS = ['protanopia', 'deuteranopia']
// the colour families a case may allow, by the names measure.mjs gives them
const FAMILY_NAMES = Object.keys(FAMILIES)
const AGENTS = ['claude-code', 'copilot', 'opencode']
const FLAG_KINDS = ['question', 'done', 'note']
const ROW_STATUSES = ['done', 'partial', 'missing', 'tracked', 'na', 'blocked']
const ACTION_OWNERS = ['decision', 'approval', 'task']
const STEP_DOS = ['press', 'hover', 'scroll', 'key', 'type', 'blur', 'wait', 'picture', 'measure', 'still', 'see', 'gone', 'count', 'readback', 'seed', 'writes', 'fit', 'reload']
// what a readback step reads: the strip in pull request 1, the timeline's pills and rails and the Agents figures in
// pull request 2 (readback.mjs)
const READBACK_MODES = ['strip', 'pills', 'rails', 'figures']
// `past`: how long ago a closed span ended (30 days, the longest range a tile shows) and how long it ran, in minutes
const PAST_AGO_MAX = 43_200
const PAST_MINUTES_MAX = 600
// `back` (ruling C106): how far back it moves what a seed made, inside the timeline's 30 minutes
const BACK_MAX = 29
// the MCP status tool takes at most 32 helpers (src/mcp.ts)
const MAX_CHILDREN = 32
// `file` (release 7): a path inside the session's work folder, each segment plain and none hidden, so none is `..`;
// the kinds of picture it writes (seed.mjs) and the most bytes it pads one to
const FILE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/
const PICTURES = ['svg', 'png', 'ico']
const FILE_BYTES_MAX = 300_000

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v) => typeof v === 'string' && v.trim() !== ''
const isWhole = (v, min) => Number.isInteger(v) && v >= min
// an answer: its label, or its label and the detail drawn under it
const isOption = (v) => isText(v) || (isObject(v) && Object.keys(v).length === 2 && isText(v.label) && isText(v.detail))
/**
 * The problem with a selector the page code reads a trailing ::before or ::after from, or null. The page code splits only
 * that suffix off, so a list before it ("a, b::after") would be read as a list whose last entry alone has the suffix, and
 * a one-colon suffix matches no element. A comma inside brackets, parentheses or quotes is not a list.
 */
function suffixProblem(selector, at) {
  const colon = /(?:^|[^:\\]):(before|after)\s*$/i.exec(selector)
  if (colon) return `${at}: a selector ending in :${colon[1].toLowerCase()} with one colon matches nothing; write ::${colon[1].toLowerCase()}`
  if (!/::(?:before|after)\s*$/i.test(selector)) return null
  let depth = 0
  let quote = null
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '\\') i++
    else if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) return `${at}: a selector ending in ::before or ::after is one selector, not a list; write one selector per entry`
  }
  return null
}

const refsIn = (text) => [...text.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1])

/** The board a session's project holds under this title (made empty when `make` is set), or null; boards are kept per project. */
function boardOf(state, session, title, make = false) {
  const project = state.sessions.get(session)
  if (project === undefined) return null
  const key = `${project}\u0000${title}`
  if (make && !state.boards.has(key)) state.boards.set(key, { labels: new Set(), archived: false })
  return state.boards.get(key) ?? null
}

/** The problems with one seed op, without a position prefix; `state` tracks sessions and flag refs so far. */
function seedProblems(op, state) {
  if (!isObject(op)) return ['a seed must be an object']
  const out = []
  const needText = (...keys) => {
    for (const key of keys) if (!isText(op[key])) out.push(`${op.op} needs ${key}`)
  }
  const needSession = () => {
    if (isText(op.session) && !state.sessions.has(op.session)) out.push(`session "${op.session}" has no status before it`)
  }
  // the store reopens a closed project when an item or a board is made in it after the close; an unknown session says nothing here
  const needOpen = () => {
    const project = isText(op.session) ? state.sessions.get(op.session) : undefined
    if (project !== undefined && state.closed.has(project)) out.push(`${op.op} in ${project} comes after its close, which would reopen it`)
  }
  switch (op.op) {
    case 'status': {
      // as the MCP tool takes them (release 5, P1): a detail, 1 to 32 helpers, and done, which ends the claim
      needText('session', 'project')
      if (op.done !== true && !isText(op.doing)) out.push('status needs doing unless done is true')
      if (op.detail !== undefined && !isText(op.detail)) out.push('status detail must be text')
      const child = (c) => isObject(c) && isText(c.name) && typeof c.doing === 'string' && (c.state === undefined || typeof c.state === 'string')
      if (op.children !== undefined && !(Array.isArray(op.children) && op.children.length >= 1 && op.children.length <= MAX_CHILDREN && op.children.every(child))) {
        out.push(`status children must be 1 to ${MAX_CHILDREN} of { name, doing, state }`)
      }
      if (op.done !== undefined && typeof op.done !== 'boolean') out.push('status done must be true or false')
      if (op.agent !== undefined && !AGENTS.includes(op.agent)) out.push(`status agent must be ${AGENTS.join(' or ')}`)
      if (op.git !== undefined && typeof op.git !== 'boolean') out.push('status git must be true or false')
      if (out.length === 0) state.sessions.set(op.session, op.project)
      break
    }
    case 'flag': {
      const kind = op.kind ?? 'question'
      if (!FLAG_KINDS.includes(kind)) {
        out.push('flag kind must be question, done or note')
        break
      }
      if (kind === 'question') {
        needText('session', 'ref', 'title')
        if (!Array.isArray(op.options) || op.options.length < 2 || op.options.length > 4 || !op.options.every(isOption)) {
          out.push('flag needs 2 to 4 options')
        }
      } else {
        // a done or note flag takes no options, and its ref is optional
        needText('session', 'title')
        if (op.ref !== undefined) needText('ref')
        if (op.options !== undefined) out.push('flag options are only for a question')
      }
      if (op.outcome !== undefined && (kind !== 'done' || !isText(op.outcome))) out.push('flag outcome is text, and only for a done flag')
      needSession()
      needOpen()
      if (op.next_step !== undefined && !isText(op.next_step)) out.push('flag next_step must be text')
      if (isText(op.ref)) {
        if (state.refs.has(op.ref)) out.push(`flag ref "${op.ref}" is already used`)
        else state.refs.add(op.ref)
      }
      break
    }
    case 'row': {
      needText('session', 'board', 'label')
      needSession()
      needOpen()
      const status = op.status ?? 'blocked'
      if (!ROW_STATUSES.includes(status)) {
        out.push(`row status must be one of ${ROW_STATUSES.join(', ')}`)
        break
      }
      if (status === 'blocked') {
        if (op.action_owner !== undefined && !ACTION_OWNERS.includes(op.action_owner)) out.push('row action_owner must be decision, approval or task')
        if (op.action_owner === 'task') {
          // the store refuses options on a task (src/inbox-tools.ts requireActionShape)
          if (op.options !== undefined) out.push('a task row takes no options')
        } else if (!Array.isArray(op.options) || op.options.length < 2 || op.options.length > 4 || !op.options.every(isOption)) {
          out.push('row needs 2 to 4 options')
        }
      } else {
        if (op.options !== undefined) out.push('row options are only for a blocked row')
        if (op.action_owner !== undefined) out.push('row action_owner is only for a blocked row')
      }
      const board = isText(op.session) && isText(op.board) ? boardOf(state, op.session, op.board, true) : null
      if (op.waits_on !== undefined && !(Array.isArray(op.waits_on) && op.waits_on.every(isText))) out.push('row waits_on must be a list of labels')
      else if (board && Array.isArray(op.waits_on)) {
        for (const label of op.waits_on) if (!board.labels.has(label)) out.push(`row waits_on "${label}" names no earlier row of ${op.board}`)
      }
      if (board && isText(op.label)) {
        if (board.archived) out.push(`row on ${op.board} comes after its archive`)
        else if (board.labels.has(op.label)) out.push(`row "${op.label}" is already on ${op.board}`)
        else board.labels.add(op.label)
      }
      break
    }
    case 'archive': {
      needText('session', 'board')
      needSession()
      if (isText(op.session) && isText(op.board)) {
        const board = boardOf(state, op.session, op.board)
        if (!board) out.push(`archive needs an earlier row on ${op.board} in the same project`)
        else if (board.archived) out.push(`${op.board} is already archived`)
        else board.archived = true
      }
      break
    }
    case 'reply':
      needText('ref', 'text')
      if (isText(op.ref) && !state.refs.has(op.ref)) out.push(`reply needs a flag with ref "${op.ref}" before it`)
      else if (isText(op.ref)) state.replied.add(op.ref)
      break
    case 'age':
      needText('session')
      if (!isWhole(op.minutes, 1) || op.minutes > 29) out.push('age minutes must be 1 to 29')
      if (op.silent !== undefined && typeof op.silent !== 'boolean') out.push('age silent must be true or false')
      needSession()
      break
    // release 5, P1: a closed span in the past, written by SQL; its session is not a seeded one
    case 'past':
      needText('session', 'project', 'doing')
      if (!isWhole(op.ago, 1) || op.ago > PAST_AGO_MAX) out.push(`past ago must be 1 to ${PAST_AGO_MAX}`)
      if (!isWhole(op.minutes, 1) || op.minutes > PAST_MINUTES_MAX) out.push(`past minutes must be 1 to ${PAST_MINUTES_MAX}`)
      if (op.agent !== undefined && !AGENTS.includes(op.agent)) out.push(`past agent must be ${AGENTS.join(' or ')}`)
      if (isText(op.session) && state.sessions.has(op.session)) out.push(`past session "${op.session}" is a seeded session`)
      break
    // release 5, P1: a message to a seeded session, through the viewer's route
    case 'message':
      needText('session', 'text')
      needSession()
      if (isText(op.session) && isText(op.text)) state.messages.add(`${op.session}\u0000${op.text}`)
      break
    // ruling C106: one seeded ask (and its answer), done note, message or blocked row's ask moved back by SQL
    case 'back': {
      if (['ref', 'message', 'label'].filter((key) => op[key] !== undefined).length !== 1) {
        out.push('back moves one thing: give ref, message or label')
        break
      }
      if (!isWhole(op.minutes, 1) || op.minutes > BACK_MAX) out.push(`back minutes must be 1 to ${BACK_MAX}`)
      if (op.answered !== undefined && op.ref === undefined) out.push('back answered is only for an ask')
      if (op.ref !== undefined) {
        needText('ref')
        if (isText(op.ref) && !state.refs.has(op.ref)) out.push(`back needs a flag with ref "${op.ref}" before it`)
        else if (op.answered !== undefined) {
          if (!state.replied.has(op.ref)) out.push(`back answered needs a reply to "${op.ref}" before it`)
          else if (!isWhole(op.answered, 1) || (isWhole(op.minutes, 1) && op.answered >= op.minutes)) {
            out.push(`back answered must be 1 to ${isWhole(op.minutes, 2) ? op.minutes - 1 : 'less than minutes'}, after the ask`)
          }
        }
      } else if (op.message !== undefined) {
        needText('session', 'message')
        needSession()
        if (isText(op.session) && isText(op.message) && !state.messages.has(`${op.session}\u0000${op.message}`)) {
          out.push(`back needs a message "${op.message}" to ${op.session} before it`)
        }
      } else {
        needText('session', 'board', 'label')
        needSession()
        const board = isText(op.session) && isText(op.board) ? boardOf(state, op.session, op.board) : null
        if (isText(op.board) && isText(op.label) && !board?.labels.has(op.label)) out.push(`back needs a row "${op.label}" on ${op.board} before it`)
      }
      break
    }
    case 'close':
      needText('project')
      if (isText(op.project)) {
        if (![...state.sessions.values()].includes(op.project)) out.push(`close needs a session in ${op.project} before it`)
        else state.closed.add(op.project)
      }
      break
    // release 7: a picture written into a session's work folder, and one the owner picks through the viewer
    case 'file':
      needText('session')
      needSession()
      if (typeof op.path !== 'string' || !FILE_PATH.test(op.path)) out.push('file path must be a relative path inside the work folder, with no hidden or .. segment')
      if (!PICTURES.includes(op.picture)) out.push(`file picture must be ${PICTURES.slice(0, -1).join(', ')} or ${PICTURES.at(-1)}`)
      if (op.bytes !== undefined && !(isWhole(op.bytes, 1) && op.bytes <= FILE_BYTES_MAX)) out.push(`file bytes must be a whole number from 1 to ${FILE_BYTES_MAX}`)
      break
    case 'pick':
      needText('project')
      break
    // the pictures list read as the owner's page reads it, so the hub searches a folder first recorded
    case 'icons':
      break
    case 'mesh':
      if (state.mesh) out.push('mesh is seeded once')
      state.mesh = true
      break
    default:
      out.push(`unknown op ${JSON.stringify(op.op)}`)
  }
  return out
}

/**
 * The problems with one step and, for a still step, the steps in during; `at` is the position prefix. `outer` is
 * the views the enclosing still step runs in (the case's views at the top level); `state.checked` holds each
 * earlier see, press, hover or scroll with the views it runs in, so a gone cannot pass on a selector that never matched.
 */
function stepProblems(step, at, caseViews, state, outer = caseViews, caseSizes = DEFAULT_SIZES) {
  if (!isObject(step)) return [`${at}: a step must be an object`]
  if (!STEP_DOS.includes(step.do)) return [`${at}: unknown do ${JSON.stringify(step.do)}`]
  const out = []
  const bad = (msg) => out.push(`${at}: ${msg}`)
  if (step.views !== undefined) {
    const ok = Array.isArray(step.views) && step.views.length > 0 && step.views.every((v) => caseViews.includes(v))
    if (!ok) bad('views must name views the case runs')
  }
  if (step.sizes !== undefined) {
    const ok = Array.isArray(step.sizes) && step.sizes.length > 0 && step.sizes.every((n) => caseSizes.includes(n))
    if (!ok) bad(`sizes must name ${caseSizes.join(' or ')}`)
  }
  const runsIn = outer.filter((v) => !Array.isArray(step.views) || step.views.includes(v))
  const needSelector = () => {
    if (!isText(step.selector)) bad(`${step.do} needs a selector`)
  }
  switch (step.do) {
    case 'press':
    case 'hover':
      needSelector()
      break
    case 'scroll':
      needSelector()
      if (!Number.isInteger(step.dy) || step.dy === 0) bad('scroll needs a whole number of pixels in dy, not 0')
      break
    case 'gone': {
      needSelector()
      if (!isText(step.selector)) break
      const unchecked = runsIn.filter((v) => !state.checked.some((c) => c.selector === step.selector && c.views.includes(v)))
      if (unchecked.length > 0) bad(`gone needs an earlier see, press or hover of ${step.selector} in view ${unchecked.join(', ')}`)
      break
    }
    case 'key':
      if (!isText(step.key)) bad('key needs a key')
      for (const mod of ['meta', 'ctrl', 'shift']) if (step[mod] !== undefined && typeof step[mod] !== 'boolean') bad(`key ${mod} must be true or false`)
      break
    case 'type':
      if (typeof step.text !== 'string') bad('type needs text')
      break
    case 'blur':
      break
    case 'wait':
      if (!isWhole(step.polls, 1)) bad('wait needs a whole number of polls')
      break
    case 'picture':
      if (!NAME.test(step.name ?? '')) bad('picture needs a name of 1 to 40 of a-z, 0-9 and -')
      if (step.vision !== undefined && !VISIONS.includes(step.vision)) bad('picture vision must be protanopia or deuteranopia')
      break
    case 'measure':
      if (!isText(step.scope)) bad('measure needs a scope')
      if (!Array.isArray(step.checks) || step.checks.length === 0 || !step.checks.every((c) => CHECKS.includes(c))) {
        bad(`measure needs checks from ${CHECKS.join(', ')}`)
      } else if (step.checks.includes('cvd')) {
        if (!state.pairs) bad('cvd needs pairs in the case')
        // the run reads no pairs while the pointer stands on a hovered element, so the check would measure nothing
        else if (runsIn.some((v) => state.hovered.has(v))) bad('cvd needs the pointer at rest; press something after the hover first')
      }
      // ruling C106: marks every match of which must be measured, so a mark with no box is a problem, not a skip
      if (step.boxed !== undefined) {
        const own = (m) => isText(m) && state.marks.includes(m) && !/::(?:before|after)\s*$/i.test(m)
        if (!Array.isArray(step.boxed) || step.boxed.length === 0 || !step.boxed.every(own)) {
          bad('measure boxed must list the case\'s own marks, with no ::before or ::after')
        } else if (!Array.isArray(step.checks) || !step.checks.includes('contrast')) bad('measure boxed needs contrast, under which the marks are read')
        else if (runsIn.some((v) => state.hovered.has(v))) bad('boxed needs the pointer at rest; press something after the hover first')
      }
      break
    case 'see':
      needSelector()
      if (step.text !== undefined && typeof step.text !== 'string') bad('see text must be text')
      if (step.exact !== undefined && (typeof step.exact !== 'boolean' || step.text === undefined)) bad('see exact needs text and true or false')
      break
    case 'count':
      needSelector()
      if (!isWhole(step.equals, 0)) bad('count needs a whole number in equals')
      break
    case 'writes':
      if (!isWhole(step.equals, 0)) bad('writes needs a whole number in equals')
      break
    case 'fit':
      // it changes the window's size, so the boxes a still step holds would move under it
      if (at.includes(', during ')) bad('fit cannot run inside a still step: it changes the window')
      break
    // a new document holds no box the still step measured before it
    case 'reload':
      if (at.includes(', during ')) bad('reload cannot run inside a still step: it loads the page again')
      break
    // the selector is optional (each mode has its own, readback.mjs), so this does not call needSelector
    case 'readback':
      if (!READBACK_MODES.includes(step.mode)) bad(`readback mode must be ${READBACK_MODES.slice(0, -1).join(', ')} or ${READBACK_MODES.at(-1)}`)
      if (step.selector !== undefined && !isText(step.selector)) bad('readback selector must be text')
      break
    case 'still': {
      if (!Array.isArray(step.selectors) || step.selectors.length === 0 || !step.selectors.every(isText)) bad('still needs selectors')
      if (!isWhole(step.polls, 1)) bad('still needs a whole number of polls')
      if (!Array.isArray(step.during)) {
        bad('still needs a during list')
        break
      }
      // the act the boxes must hold still through: a press, a seed, or the pointer coming to rest on something
      if (!step.during.some((s) => isObject(s) && (s.do === 'press' || s.do === 'seed' || s.do === 'hover'))) {
        bad('a still step needs a press, a hover or a seed in during')
      }
      step.during.forEach((inner, i) => out.push(...stepProblems(inner, `${at}, during ${i + 1}`, caseViews, state, runsIn, caseSizes)))
      break
    }
    case 'seed': {
      const { do: _do, ...op } = step
      for (const msg of seedProblems(op, state)) bad(`seed ${msg}`)
      break
    }
  }
  // a {ref} in any text the tool will fill must name a flag seeded before this step
  for (const key of ['selector', 'text', 'scope']) {
    if (typeof step[key] !== 'string') continue
    for (const ref of refsIn(step[key])) if (!state.refs.has(ref)) bad(`unknown ref {${ref}}`)
  }
  if (Array.isArray(step.selectors)) {
    for (const sel of step.selectors) {
      if (typeof sel !== 'string') continue
      for (const ref of refsIn(sel)) if (!state.refs.has(ref)) bad(`unknown ref {${ref}}`)
    }
  }
  // a step limited by size runs at one size only, so it cannot show a later gone that the selector ever matched
  if ((step.do === 'see' || step.do === 'press' || step.do === 'hover' || step.do === 'scroll') && isText(step.selector) && step.sizes === undefined) {
    state.checked.push({ selector: step.selector, views: runsIn })
  }
  // a hover leaves the pointer on its element in the views it runs in, until a press or a scroll there, which both end
  // with the pointer at rest; one limited by size moves the pointer at that size only, so the hover stands, as it does
  // for state.checked
  for (const v of runsIn) {
    if (step.do === 'hover') state.hovered.add(v)
    else if ((step.do === 'press' || step.do === 'scroll') && step.sizes === undefined) state.hovered.delete(v)
  }
  return out
}

/** The problems with a case, each in plain words; an empty list means the case is valid. Every N is 1-based. */
export function validateCase(json) {
  if (!isObject(json)) return ['a case must be an object']
  const out = []
  for (const key of Object.keys(json)) if (!CASE_KEYS.includes(key)) out.push(`unknown key ${JSON.stringify(key)}`)
  if (!NAME.test(json.name ?? '')) out.push('name: expected 1 to 40 of a-z, 0-9 and -')
  if (!isText(json.about)) out.push('about: a sentence is required')

  let caseViews = VIEWS
  if (json.views !== undefined) {
    if (Array.isArray(json.views) && json.views.length > 0 && json.views.every((v) => VIEWS.includes(v))) caseViews = json.views
    else out.push(`views: expected one or more of ${VIEWS.join(', ')}`)
  }
  let caseSizes = DEFAULT_SIZES
  if (json.sizes !== undefined) {
    const ok = Array.isArray(json.sizes) && json.sizes.length > 0 && json.sizes.every((n) => SIZE_NAMES.includes(n)) && new Set(json.sizes).size === json.sizes.length
    if (ok) caseSizes = SIZE_NAMES.filter((n) => json.sizes.includes(n))
    else out.push(`sizes: expected one or more of ${listed(SIZE_NAMES)}, each once`)
  }
  // a page case is refused its bridges whole (below), so its list is not read
  if (json.bridges !== undefined && json.page === undefined) {
    if (!isObject(json.bridges)) out.push('bridges: expected an object')
    else {
      for (const [member, list] of Object.entries(json.bridges)) {
        if (!BRIDGES.includes(member)) out.push(`bridges: unknown member ${JSON.stringify(member)}`)
        else if (!(Array.isArray(list) && list.length > 0 && list.every((v) => VIEWS.includes(v)))) out.push(`bridges.${member}: expected one or more of ${VIEWS.join(', ')}`)
        // the app gives its launch bridge only to its own window (electron/setup-preload.cjs): a hub page never has it
        else if (member === 'launch' && list.some((v) => v !== 'this-mac')) out.push('bridges.launch: only this-mac has the launch bridge')
        else for (const v of list.filter((v) => !caseViews.includes(v))) out.push(`bridges.${member}: ${v} is a view the case does not run`)
      }
    }
  }
  if (json.storage !== undefined && !(isObject(json.storage) && Object.values(json.storage).every((v) => typeof v === 'string'))) {
    out.push('storage: expected text values')
  }
  const pushSuffix = (at, selector) => {
    const problem = suffixProblem(selector, at)
    if (problem !== null) out.push(problem)
  }
  if (json.marks !== undefined) {
    if (Array.isArray(json.marks)) {
      json.marks.forEach((m, i) => {
        if (!isText(m)) out.push(`marks ${i + 1}: a selector is required`)
        else pushSuffix(`marks ${i + 1}`, m)
      })
    } else out.push('marks: expected a list of selectors')
  }
  if (json.allow !== undefined) {
    if (!isObject(json.allow)) out.push('allow: expected an object')
    else {
      for (const [family, list] of Object.entries(json.allow)) {
        if (!FAMILY_NAMES.includes(family)) out.push(`allow: unknown family ${JSON.stringify(family)}`)
        else if (!Array.isArray(list)) out.push(`allow.${family}: expected a list of selectors`)
        else {
          list.forEach((s, i) => {
            if (!isText(s)) out.push(`allow.${family} ${i + 1}: a selector is required`)
            else pushSuffix(`allow.${family} ${i + 1}`, s)
          })
        }
      }
    }
  }
  if (json.pairs !== undefined) {
    if (Array.isArray(json.pairs)) {
      json.pairs.forEach((p, i) => {
        if (!isObject(p) || !isText(p.a) || !isText(p.b)) out.push(`pairs ${i + 1}: a and b are required`)
        else if (!(Number.isFinite(p.normal) && p.normal > 0) || !(Number.isFinite(p.simulated) && p.simulated > 0)) {
          out.push(`pairs ${i + 1}: normal and simulated must be numbers above 0`)
        }
        if (isObject(p) && isText(p.a) && isText(p.b)) {
          pushSuffix(`pairs ${i + 1} a`, p.a)
          pushSuffix(`pairs ${i + 1} b`, p.b)
        }
      })
    } else out.push('pairs: expected a list')
  }
  if (json.exceptions !== undefined) {
    if (!isObject(json.exceptions)) out.push('exceptions: expected an object')
    else {
      for (const [kind, list] of Object.entries(json.exceptions)) {
        if (!EXCEPTION_KINDS.includes(kind)) out.push(`exceptions: unknown kind ${JSON.stringify(kind)}`)
        else if (!Array.isArray(list)) out.push(`exceptions.${kind}: expected a list`)
        else if (kind === 'cvd') {
          list.forEach((e, i) => {
            if (!isObject(e) || !isText(e.a) || !isText(e.b)) out.push(`exceptions.cvd ${i + 1}: a and b are required`)
            if (!isObject(e) || !isText(e.reason)) out.push(`exceptions.cvd ${i + 1}: a reason is required`)
            if (isObject(e) && e.themes !== undefined && !(Array.isArray(e.themes) && e.themes.length > 0 && e.themes.every((t) => THEMES.includes(t)))) {
              out.push(`exceptions.cvd ${i + 1}: themes must name dark or light`)
            }
          })
        } else {
          list.forEach((e, i) => {
            if (!isObject(e) || !isText(e.selector)) out.push(`exceptions.${kind} ${i + 1}: a selector is required`)
            // contrast and colours exceptions read a trailing suffix; clip and overlap ones do not
            else if (kind === 'contrast' || kind === 'colours') pushSuffix(`exceptions.${kind} ${i + 1}`, e.selector)
            if (!isObject(e) || !isText(e.reason)) out.push(`exceptions.${kind} ${i + 1}: a reason is required`)
          })
        }
      }
    }
  }

  // a page case opens one repository page in the other-mac view: no store, no viewer, no polls
  if (json.page !== undefined) {
    if (typeof json.page !== 'string' || !PAGE_PATH.test(json.page)) out.push('page: expected a repository path to an .html file')
    if (Array.isArray(json.seed) && json.seed.length > 0) out.push('page: a page case seeds nothing')
    if (json.storage !== undefined) out.push('page: a page case sets no storage')
    if (json.bridges !== undefined) out.push('page: a page case takes no bridges')
    if (!(Array.isArray(json.views) && json.views.length === 1 && json.views[0] === 'other-mac')) out.push('page: a page case runs only the other-mac view')
    if (Array.isArray(json.steps)) {
      json.steps.forEach((s, i) => {
        if (isObject(s) && APP_ONLY_DOS.includes(s.do)) out.push(`step ${i + 1}: ${s.do} needs the app's polls, which a page case does not have`)
      })
    }
  }

  // `pairs` is whether the case lists pairs, which a cvd check needs; `hovered` the views where a hover left the pointer
  const state = {
    sessions: new Map(), boards: new Map(), refs: new Set(), replied: new Set(), messages: new Set(), closed: new Set(), mesh: false, checked: [],
    pairs: Array.isArray(json.pairs) && json.pairs.length > 0, hovered: new Set(),
    // the case's own marks, which a measure step may name as boxed (ruling C106)
    marks: Array.isArray(json.marks) ? json.marks.filter(isText) : [],
  }
  if (!Array.isArray(json.seed)) out.push('seed: expected a list')
  else json.seed.forEach((op, i) => out.push(...seedProblems(op, state).map((m) => `seed ${i + 1}: ${m}`)))
  if (!Array.isArray(json.steps) || json.steps.length === 0) out.push('steps: at least one step is required')
  else json.steps.forEach((s, i) => out.push(...stepProblems(s, `step ${i + 1}`, caseViews, state, caseViews, caseSizes)))
  return out
}

/** Every combination of view, theme and size a case runs, views first, then themes, then sizes in SIZES' order. */
export function expandCase(c, filter = {}) {
  const views = (c.views ?? VIEWS).filter((v) => !filter.views || filter.views.includes(v))
  const themes = THEMES.filter((t) => !filter.themes || filter.themes.includes(t))
  const own = c.sizes ?? DEFAULT_SIZES
  const sizes = SIZES.filter(([w, h]) => own.includes(`${w}x${h}`) && (!filter.sizes || filter.sizes.some(([fw, fh]) => fw === w && fh === h)))
  const combos = []
  for (const view of views) {
    for (const theme of themes) {
      for (const [width, height] of sizes) {
        combos.push({ case: c, view, theme, width, height, id: `${c.name}-${view}-${theme}-${width}x${height}` })
      }
    }
  }
  return combos
}

/**
 * The case's steps for one view and size: a step whose `views` leaves the view out, or whose `sizes` leaves the size
 * out, is dropped, inside `during` too. With no size, a step limited by size is kept.
 */
export function stepsFor(c, view, size) {
  const keep = (steps) =>
    steps
      .filter((s) => (!s.views || s.views.includes(view)) && (size === undefined || !s.sizes || s.sizes.includes(size)))
      .map((s) => (s.do === 'still' ? { ...s, during: keep(s.during) } : s))
  return keep(c.steps)
}

/** Replace each {ref} with the id a seed made for it; an unknown ref throws. */
export function fill(text, refs) {
  return text.replace(/\{([^{}]+)\}/g, (_, ref) => {
    if (!Object.hasOwn(refs, ref)) throw new Error(`unknown ref {${ref}}`)
    return refs[ref]
  })
}

/** Read and check a case file; throws `<file>: <first problem>`. */
export function loadCase(file) {
  let json
  try {
    json = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`${file}: ${err instanceof Error ? err.message : String(err)}`)
  }
  const problems = validateCase(json)
  if (problems.length > 0) throw new Error(`${file}: ${problems[0]}`)
  return json
}
