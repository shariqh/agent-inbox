// Draws a guide page's Markdown (docs/guide) as elements. The pages keep to a small shape, so this
// draws only that: ## headings, numbered lists, bullets, paragraphs, **bold** labels and links.
// Anything else is text. Text reaches the DOM only through textContent, and a link is drawn only
// as an https link (safeHttpUrl) or as a button for another guide page (guide:<id>).
import { safeHttpUrl } from './source.js'

const INLINE = /\*\*([^*\n]+)\*\*|\[([^\]\n]*)\]\(([^)\n]*)\)/g

function inline(documentRef, parent, text) {
  let from = 0
  const plain = (to) => {
    if (to > from) parent.append(documentRef.createTextNode(text.slice(from, to)))
  }
  for (const match of text.matchAll(INLINE)) {
    plain(match.index)
    from = match.index + match[0].length
    let node = null
    if (match[1] !== undefined) {
      node = documentRef.createElement('span')
      node.className = 'guide-label'
      node.textContent = match[1]
    } else if (/^guide:[a-z-]+$/.test(match[3])) {
      node = documentRef.createElement('button')
      node.type = 'button'
      node.className = 'guide-link'
      node.dataset.guide = match[3].slice('guide:'.length)
      node.textContent = match[2]
    } else {
      const href = match[3].startsWith('https://') ? safeHttpUrl(match[3]) : ''
      if (href) {
        node = documentRef.createElement('a')
        node.className = 'settings-link'
        node.href = href
        node.target = '_blank'
        node.rel = 'noopener noreferrer'
        node.dataset.linkKind = 'web'
        node.textContent = match[2]
      }
    }
    if (node) parent.append(node)
    else parent.append(documentRef.createTextNode(match[0]))
  }
  plain(text.length)
}

/** The page after its title and its one-sentence summary, as a fragment. */
export function renderGuideBody(documentRef, markdown) {
  const out = documentRef.createDocumentFragment()
  const lines = markdown.split('\n')
  let at = 0
  if (/^# /.test(lines[0] ?? '')) {
    at = lines.findIndex((line, index) => index > 0 && line.startsWith('## '))
    if (at < 0) at = lines.length
  }
  let list = null
  let paragraph = []
  const endParagraph = () => {
    if (paragraph.length === 0) return
    const p = documentRef.createElement('p')
    inline(documentRef, p, paragraph.join(' '))
    out.append(p)
    paragraph = []
  }
  for (; at < lines.length; at++) {
    const line = lines[at]
    const heading = /^## (\S.*)$/.exec(line)
    const numbered = /^\d+\. (\S.*)$/.exec(line)
    const bullet = /^[-*] (\S.*)$/.exec(line)
    if (heading || numbered || bullet || line.trim() === '') endParagraph()
    if (!numbered && !bullet) list = null
    if (heading) {
      const h = documentRef.createElement('h3')
      inline(documentRef, h, heading[1])
      out.append(h)
    } else if (numbered || bullet) {
      const tag = numbered ? 'ol' : 'ul'
      if (list?.tagName.toLowerCase() !== tag) {
        list = documentRef.createElement(tag)
        out.append(list)
      }
      const li = documentRef.createElement('li')
      inline(documentRef, li, (numbered ?? bullet)[1])
      list.append(li)
    } else if (line.trim() !== '') paragraph.push(line.trim())
  }
  endParagraph()
  return out
}
