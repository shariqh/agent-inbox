const { spawn } = require('node:child_process')
const path = require('node:path')

const DEFAULT_INITIAL_DELAY_MS = 60_000
const DEFAULT_REPEAT_MS = 15 * 60_000
const DEFAULT_ADAPTER_TIMEOUT_MS = 10_000
const DEFAULT_NOTIFICATION_RETENTION_MS = 24 * 60 * 60_000

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function latestTimestamp(...values) {
  const valid = values
    .filter(nonEmpty)
    .map((value) => ({ value, time: Date.parse(value) }))
    .filter(({ time }) => Number.isFinite(time))
    .sort((a, b) => b.time - a.time)
  return valid[0] ?? { value: new Date(0).toISOString(), time: 0 }
}

function createNotificationRetainer(options = {}) {
  const held = options.held ?? new Set()
  const retentionMs = options.retentionMs ?? DEFAULT_NOTIFICATION_RETENTION_MS
  const setTimeoutImpl = options.setTimeoutImpl ?? setTimeout
  const clearTimeoutImpl = options.clearTimeoutImpl ?? clearTimeout

  return {
    show(notification) {
      held.add(notification)
      let timer
      const release = () => {
        held.delete(notification)
        if (timer) clearTimeoutImpl(timer)
        timer = null
      }
      for (const event of ['action', 'click', 'close', 'reply']) {
        notification.once(event, release)
      }
      timer = setTimeoutImpl(release, retentionMs)
      timer.unref?.()
      notification.show()
    },
  }
}

function cannedResponseActions(options) {
  const responses = (options ?? [])
    .map((option) => option?.label)
    .filter(nonEmpty)
  return {
    actions: responses.map((text) => ({ type: 'button', text })),
    responses,
  }
}

function responseForNotificationAction(responses, details, legacyActionIndex) {
  const actionIndex = Number.isInteger(details?.actionIndex)
    ? details.actionIndex
    : legacyActionIndex
  return Number.isInteger(actionIndex) ? responses[actionIndex] ?? null : null
}

async function submitCannedResponse(urlBase, itemId, text, fetchImpl = fetch) {
  return submitNotificationResponse(urlBase, { source: 'item', id: itemId }, text, fetchImpl)
}

async function submitNotificationResponse(urlBase, target, text, fetchImpl = fetch) {
  const path = target?.source === 'row'
    ? `api/boards/${encodeURIComponent(target.boardId)}/rows/${encodeURIComponent(target.rowId)}/annotate`
    : `api/items/${encodeURIComponent(target.id)}/reply`
  const response = await fetchImpl(
    `${urlBase}${path}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: new URL(urlBase).origin,
      },
      body: JSON.stringify(target?.source === 'row'
        ? {
            text,
            kind: 'answer',
            expected_revision: target.revision,
            expected_board_version: target.boardRevision,
          }
        : { text }),
    },
  )
  if (!response.ok) {
    throw new Error(`notification reply failed with HTTP ${response.status}`)
  }
  const result = await response.json()
  if (!result?.ok) {
    throw new Error('notification reply was refused')
  }
}

function refreshNotificationTarget(boards, target) {
  if (target?.source !== 'row') return target ?? null
  const board = (boards ?? []).find((candidate) => candidate.id === target.boardId)
  const row = board?.rows?.find((candidate) => candidate.id === target.rowId)
  if (!board || !row || row.revision !== target.revision) return null
  return { ...target, boardRevision: board.revision }
}

// public/project-label.js's two rules, for this CommonJS file: a connector's questions are filed under
// the key `@relay` and read "Duet", with their own project label in front when they name one
const RELAY_KEY = '@relay'
const RELAY_NAME = 'Duet'
const displayProject = (project) => (project === RELAY_KEY ? RELAY_NAME : project)
const targetProject = (target) => (target.project === RELAY_KEY && target.relay_project
  ? `${target.relay_project} · ${RELAY_NAME}`
  : displayProject(target.project))

// The native notification for one attention entry. A row is keyed by its
// revision so an edited ask is announced again with buttons pinned to the edit.
// Moving a row does not change its revision (#158), so a reorder announces
// nothing and the earlier buttons stay usable through refreshNotificationTarget.
function attentionNotification(entry) {
  if (entry.kind === 'item') {
    return {
      id: `q:${entry.item.id}`,
      itemId: entry.item.id,
      // a connector question's title no longer starts with its project (name-once), so the label goes back in front
      text: entry.item.project === RELAY_KEY && entry.item.relay_project
        ? `${targetProject(entry.item)} · ${entry.item.title}`
        : entry.item.title,
      item: entry.item,
      target: { source: 'item', id: entry.item.id },
    }
  }
  return {
    id: `r:${entry.row.id}:v${entry.row.revision}`,
    itemId: entry.board.id,
    text: `🚧 ${entry.board.title} · ${entry.row.label}`,
    item: entry.row,
    target: {
      source: 'row',
      boardId: entry.board.id,
      rowId: entry.row.id,
      revision: entry.row.revision,
      boardRevision: entry.board.revision,
    },
  }
}

// Issue #412 step 3: an app launch's approval (an `approval` question in
// `@sessions`) is answered only by main's signed answer from the app's own
// window, and the hub refuses an ordinary reply to it. Its notification
// therefore offers no buttons; a click opens the card, whose options main signs.
// #701: nor does an approval only another person may give (`othersApproval`,
// the shared module's isOthersApproval for this source's reader, given by the
// watch): the hub refuses anyone else's answer to it.
function answerableByNotification(notification, othersApproval = () => false) {
  if (othersApproval(notification?.item)) return false
  const item = notification?.target?.source === 'item' ? notification.item : null
  return !(item && item.project === '@sessions' && item.action_owner === 'approval')
}

// `known` is null before the first poll: nothing is announced at launch.
function freshAttentionNotifications(known, notifications) {
  return known === null ? [] : notifications.filter((notification) => !known.has(notification.id))
}

// The ids the next poll treats as already announced (#247): every ask in
// attention, plus every ask the human pinned for later. Bringing a pinned ask
// back is the human's own move, and a pin moves no revision, so it must not be
// announced as new. A snooze that ends should be, so snoozed entries stay out.
function knownNotificationIds(attention, later) {
  const pinned = (later ?? []).filter((entry) => entry.later === 'pinned')
  return new Set([...attention, ...pinned].map((entry) => attentionNotification(entry).id))
}

// Shared project: these targets drive the reminders and the owner's opt-in wake
// adapter, which act for the owner's own agents. Another person's (a friend's)
// answered card or step is theirs to hear about on their own Mac, so any item or
// row with a person is skipped.
// #755: `reader` is who reads this Inbox (attention-watch.cjs viewerOf). A
// guest's Mac keeps none: the hub's answered asks with no person are the
// owner's, which the owner's Mac reminds of, and the guest's own agents are
// woken by shared-asks-watch.cjs.
function ownAsk(person, reader) {
  return !reader?.guest && person == null
}

function responseTargets(grouped, boards, reader) {
  const targets = []
  for (const group of grouped?.needsYou ?? []) {
    for (const item of group.items ?? []) {
      if (!ownAsk(item.person, reader) || !nonEmpty(item.reply) || item.reply_seen_at !== null) continue
      const acted = latestTimestamp(item.replied_at)
      targets.push({
        key: `item:${item.id}`,
        version: `${item.replied_at ?? ''}\0${item.reply_kind ?? ''}\0${item.reply}\0${item.reply_context ?? ''}`,
        source: 'item',
        id: item.id,
        focusId: item.id,
        session: item.session ?? null,
        project: item.project,
        relay_project: item.relay_project ?? null,
        stream: item.stream,
        agent: item.agent,
        title: item.title,
        label: null,
        response: item.reply,
        responseKind: item.reply_kind ?? 'answer',
        responseContext: item.reply_context ?? null,
        humanMarkedDone: false,
        actedAt: acted.value,
        actedAtMs: acted.time,
      })
    }
  }

  for (const board of boards ?? []) {
    for (const row of board.rows ?? []) {
      const hasWords = nonEmpty(row.annotation)
      const humanMarkedDone = nonEmpty(row.handled_at)
      if (!ownAsk(row.person, reader) || row.status !== 'blocked' || (!hasWords && !humanMarkedDone)) continue
      const acted = latestTimestamp(row.annotated_at, row.handled_at)
      targets.push({
        key: `row:${row.id}`,
        version: `${row.annotated_at ?? ''}\0${row.annotation_kind ?? ''}\0${row.annotation ?? ''}\0${row.handled_at ?? ''}`,
        source: 'row',
        id: row.id,
        focusId: board.id,
        session: null,
        project: board.project,
        stream: board.stream,
        agent: board.agent,
        title: board.title,
        label: row.label,
        response: hasWords ? row.annotation : null,
        responseKind: row.annotation_kind ?? (hasWords || humanMarkedDone ? 'answer' : null),
        responseContext: null,
        humanMarkedDone,
        actedAt: acted.value,
        actedAtMs: acted.time,
      })
    }
  }
  return targets
}

function createResponseWatch(options = {}) {
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS
  const repeatMs = options.repeatMs ?? DEFAULT_REPEAT_MS
  const state = new Map()

  return {
    scan(grouped, boards, now = Date.now(), reader = undefined) {
      const targets = responseTargets(grouped, boards, reader)
      const current = new Set(targets.map((target) => target.key))
      const newTargets = []
      const reminders = []

      for (const target of targets) {
        const previous = state.get(target.key)
        const isNew = previous?.version !== target.version
        let lastReminderAt = isNew ? null : previous.lastReminderAt
        if (isNew) newTargets.push(target)
        if (
          now - target.actedAtMs >= initialDelayMs
          && (lastReminderAt === null || now - lastReminderAt >= repeatMs)
        ) {
          reminders.push(target)
          lastReminderAt = now
        }
        state.set(target.key, { version: target.version, lastReminderAt })
      }

      for (const key of state.keys()) {
        if (!current.has(key)) state.delete(key)
      }
      return { newTargets, reminders }
    },
  }
}

function wakeAdapterFromEnv(env, logger = console) {
  const command = env.AGENT_INBOX_WAKE_COMMAND?.trim()
  if (!command) return null
  if (!path.isAbsolute(command)) {
    logger.error('[agent-inbox] AGENT_INBOX_WAKE_COMMAND must be an absolute executable path; adapter disabled')
    return null
  }

  let args = []
  if (nonEmpty(env.AGENT_INBOX_WAKE_ARGS)) {
    try {
      args = JSON.parse(env.AGENT_INBOX_WAKE_ARGS)
    } catch (error) {
      logger.error(`[agent-inbox] AGENT_INBOX_WAKE_ARGS must be a JSON string array; adapter disabled (${error.message})`)
      return null
    }
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      logger.error('[agent-inbox] AGENT_INBOX_WAKE_ARGS must be a JSON string array; adapter disabled')
      return null
    }
  }
  return { command, args }
}

function runWakeAdapter(adapter, payload, options = {}) {
  const spawnImpl = options.spawnImpl ?? spawn
  const timeoutMs = options.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    const child = spawnImpl(adapter.command, adapter.args, {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    })
    let settled = false
    let stderr = ''
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error(`wake adapter timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()

    child.stderr?.setEncoding?.('utf8')
    child.stderr?.on?.('data', (chunk) => {
      if (stderr.length < 4096) stderr += String(chunk).slice(0, 4096 - stderr.length)
    })
    child.on('error', finish)
    child.on('exit', (code, signal) => {
      if (code === 0) finish()
      else finish(new Error(`wake adapter exited ${code ?? signal ?? 'without a status'}${stderr ? `: ${stderr.trim()}` : ''}`))
    })
    child.stdin?.on?.('error', finish)
    child.stdin.end(`${JSON.stringify(payload)}\n`)
  })
}

function formatResponseReminder(targets) {
  const summaries = targets.slice(0, 3).map((target) => (
    target.source === 'row'
      ? `${targetProject(target)} · ${target.title} · ${target.label}`
      : `${targetProject(target)} · ${target.title}`
  ))
  return {
    title: targets.length === 1
      ? 'Agent Inbox — waiting for agent'
      : `Agent Inbox — ${targets.length} waiting for agent`,
    body: summaries.join('\n'),
  }
}

function wakeAdapterPayload(targets) {
  return {
    event: 'agent-inbox.response.waiting',
    // the adapter's targets keep the shape they had: the label is for the reminder's words alone
    targets: targets.map(({ version, actedAtMs, relay_project: _relayProject, ...target }) => target),
  }
}

module.exports = {
  answerableByNotification,
  attentionNotification,
  cannedResponseActions,
  createNotificationRetainer,
  createResponseWatch,
  formatResponseReminder,
  freshAttentionNotifications,
  knownNotificationIds,
  responseTargets,
  responseForNotificationAction,
  refreshNotificationTarget,
  runWakeAdapter,
  submitCannedResponse,
  submitNotificationResponse,
  wakeAdapterPayload,
  wakeAdapterFromEnv,
}
