// The guide sheet: one page of the guide (public/guide-pages.js) beside Settings, opened from a ? or a
// link and closed by its × or by Escape. It is not modal: nothing else becomes inert, and Escape with
// the keyboard in the sheet closes only the sheet, giving the keyboard back to what opened it. It lives
// outside Settings, so neither the poll nor a group redrawing its rows touches it.
import { renderGuideBody } from './guide-render.js'
import { NARROW_MAX } from './layout.js'

const CONTENTS_TITLE = 'Agent Inbox Guide'
const CONTENTS_LEAD = 'Short pages for what Settings can do. Choose one.'

/** The ? that opens a page; `groupLabel` names the heading it sits beside. */
export function guideButton(documentRef, pageId, groupLabel) {
  const button = documentRef.createElement('button')
  button.type = 'button'
  button.className = 'guide-button'
  button.dataset.guide = pageId
  button.setAttribute('aria-label', `Guide: ${groupLabel}`)
  button.textContent = '?'
  return button
}

/** A link-style button that opens a page. */
export function guideLink(documentRef, pageId, text = 'Guide') {
  const button = documentRef.createElement('button')
  button.type = 'button'
  button.className = 'guide-link'
  button.dataset.guide = pageId
  button.textContent = text
  return button
}

const LOGS_LEAD = 'What Agent Inbox wrote down on this Mac, newest last.'

/** The Logs view: a heading and the text of each log, or a line saying why there is none. `logs` is null when they could not be read. */
export function logsView(documentRef, logs) {
  const body = documentRef.createDocumentFragment()
  if (!logs || logs.length === 0) {
    const none = documentRef.createElement('p')
    none.textContent = logs ? 'Nothing is logged yet.' : 'The logs could not be read.'
    body.append(none)
  }
  for (const log of logs ?? []) {
    const heading = documentRef.createElement('h3')
    heading.textContent = log.title
    const text = documentRef.createElement('pre')
    text.className = 'guide-log'
    text.textContent = log.text
    body.append(heading, text)
    if (log.cut) {
      const note = documentRef.createElement('p')
      note.className = 'guide-hint'
      note.textContent = 'Earlier lines are not shown.'
      body.append(note)
    }
  }
  return { title: 'Logs', lead: LOGS_LEAD, body }
}

const TOLD_LEAD = 'What Set up agents tells your agent programs, and the agent skills they can use.'

/** The "What agents are told" view for what GET /api/agents-told returned, or null when it could not be read. */
export function toldView(documentRef, told) {
  const body = documentRef.createDocumentFragment()
  const section = (title, node) => {
    const heading = documentRef.createElement('h3')
    heading.textContent = title
    body.append(heading, node)
  }
  const block = (text) => {
    const pre = documentRef.createElement('pre')
    pre.className = 'guide-log'
    pre.textContent = text
    return pre
  }
  const line = (text) => {
    const p = documentRef.createElement('p')
    p.textContent = text
    return p
  }
  if (!told) body.append(line('What agents are told could not be read.'))
  else {
    section('Every program', block(told.block))
    for (const host of told.hosts) section(`${host.host} also reads`, block(host.text))
    if (told.skills.length === 0) section('Agent skills', line('No agent skills are linked.'))
    else {
      const list = documentRef.createElement('ul')
      for (const skill of told.skills) {
        const item = documentRef.createElement('li')
        item.textContent = `${skill.agent}: ${skill.linkedIn.length > 0 ? skill.linkedIn.join(', ') : 'not linked'}`
        list.append(item)
      }
      section('Agent skills', list)
    }
  }
  return { title: 'What agents are told', lead: TOLD_LEAD, body }
}

export function installGuideSheet({ documentRef = globalThis.document, pages }) {
  const sheet = documentRef.getElementById('guideSheet')
  const title = documentRef.getElementById('guideSheetTitle')
  const lead = sheet.querySelector('.guide-lead')
  const body = sheet.querySelector('.guide-body')
  const scroll = sheet.querySelector('.guide-scroll')
  const allButton = sheet.querySelector('.guide-all')
  const closeButton = sheet.querySelector('.guide-close')
  const covering = documentRef.defaultView?.matchMedia?.(`(max-width: ${NARROW_MAX}px)`)
  const beneath = [documentRef.querySelector('.sidebar-shell'), documentRef.querySelector('.workspace-shell')]
  let opener = null
  let fromSettings = false

  // Below 1280px the sheet covers the window, so the page under it is out of Tab's reach until the sheet closes
  function syncInert() {
    const covered = !sheet.hidden && Boolean(covering?.matches)
    for (const part of beneath) part?.toggleAttribute('inert', covered)
    if (covered && beneath.some((part) => part?.contains(documentRef.activeElement))) title.focus({ preventScroll: true })
  }

  function showView({ title: text, lead: leadText, body: node, all = false }, from) {
    if (from && !sheet.contains(from)) {
      opener = from
      fromSettings = Boolean(from.closest?.('#setup'))
    }
    title.textContent = text
    lead.textContent = leadText
    lead.hidden = leadText === ''
    body.replaceChildren(node)
    sheet.hidden = false
    syncInert()
    scroll.scrollTop = 0
    allButton.hidden = !all
    title.tabIndex = -1
    title.focus({ preventScroll: true })
  }

  function contents(from) {
    const list = documentRef.createElement('ul')
    list.className = 'guide-contents'
    for (const page of pages) {
      const item = documentRef.createElement('li')
      const hint = documentRef.createElement('span')
      hint.className = 'guide-hint'
      hint.textContent = page.summary
      item.append(guideLink(documentRef, page.id, page.title), hint)
      list.append(item)
    }
    showView({ title: CONTENTS_TITLE, lead: CONTENTS_LEAD, body: list }, from)
  }

  function open(id, from) {
    const page = pages.find((candidate) => candidate.id === id)
    if (!page) return false
    const content = documentRef.createDocumentFragment()
    content.append(renderGuideBody(documentRef, page.markdown))
    showView({ title: page.title, lead: page.summary, body: content, all: true }, from)
    return true
  }

  function close() {
    if (sheet.hidden) return
    sheet.hidden = true
    syncInert()
    const back = opener
    opener = null
    fromSettings = false
    if (back?.isConnected && !back.closest('[hidden]')) back.focus({ preventScroll: true })
    else if (back) {
      const settingsShown = documentRef.getElementById('setup')?.hidden === false
      const tab = documentRef.querySelector('#tabs .tab[aria-selected="true"]')
      ;(settingsShown || !tab ? documentRef.getElementById('gear') : tab)?.focus({ preventScroll: true })
    }
  }

  function settingsClosed() {
    if (fromSettings) close()
  }

  covering?.addEventListener('change', syncInert)
  allButton.addEventListener('click', () => contents(allButton))
  closeButton.addEventListener('click', close)
  sheet.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  })
  documentRef.addEventListener('click', (event) => {
    const link = typeof event.target?.closest === 'function' ? event.target.closest('[data-guide]') : null
    if (!link) return
    event.preventDefault()
    open(link.dataset.guide, link)
  })

  return { open, contents, showView, close, settingsClosed }
}
