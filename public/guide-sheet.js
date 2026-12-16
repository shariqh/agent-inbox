// The guide sheet: one page of the guide (public/guide-pages.js) beside Settings, opened from a ? or a
// link and closed by its × or by Escape. It is not modal: nothing else becomes inert, and Escape with
// the keyboard in the sheet closes only the sheet, giving the keyboard back to what opened it. It lives
// outside Settings, so neither the poll nor a group redrawing its rows touches it.
import { renderGuideBody } from './guide-render.js'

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

export function installGuideSheet({ documentRef = globalThis.document, pages }) {
  const sheet = documentRef.getElementById('guideSheet')
  const title = documentRef.getElementById('guideSheetTitle')
  const lead = sheet.querySelector('.guide-lead')
  const body = sheet.querySelector('.guide-body')
  const closeButton = sheet.querySelector('.guide-close')
  let opener = null

  function showView({ title: text, lead: leadText, body: node }, from) {
    if (from && !sheet.contains(from)) opener = from
    title.textContent = text
    lead.textContent = leadText
    lead.hidden = leadText === ''
    body.replaceChildren(node)
    sheet.hidden = false
    sheet.scrollTop = 0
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
    const all = documentRef.createElement('button')
    all.type = 'button'
    all.className = 'guide-link'
    all.textContent = 'All guides'
    all.addEventListener('click', () => contents(all))
    const end = documentRef.createElement('p')
    end.append(all)
    content.append(end)
    showView({ title: page.title, lead: page.summary, body: content }, from)
    return true
  }

  function close() {
    if (sheet.hidden) return
    sheet.hidden = true
    const back = opener
    opener = null
    if (back?.isConnected) back.focus({ preventScroll: true })
  }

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

  return { open, contents, showView, close }
}
