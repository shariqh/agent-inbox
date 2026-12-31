// The rail's one name tip (release 2, R9). The rail shows icons and project letters, so every
// button there carries its name in `data-tip` and, for a place, its keys in `data-keys`. One fixed
// `#railTip` shows them beside the button under the pointer or the keyboard focus, 10 px to its
// right, and leaves on blur, pointer leave, Escape and a scroll of `#rail`.
//
// The tip is `aria-hidden`: a button's own accessible name already says what the tip says. Its
// Escape listener never prevents or stops the key, so a dialog's own Escape still runs. No timers:
// it shows and hides on the event itself.

/** The `[data-tip]` element inside `rail` that holds `node`, or null. */
function tipped(rail, node) {
  const el = node instanceof Element ? node.closest('[data-tip]') : null
  return el && rail.contains(el) ? el : null
}

// Release 7: while the rail is open (html[data-rail="open"]) its names are drawn, so the tip shows only where it says
// more than the row: a place's keys, and a name cut with an ellipsis. Popped out by the pointer ("peek"), only the
// cut name
function saysMore(el) {
  const rail = el.ownerDocument.documentElement.dataset.rail
  if (rail !== 'open' && rail !== 'peek') return true
  if (rail === 'open' && el.hasAttribute('data-keys')) return true
  const name = el.querySelector('.rail-name, .tab-name')
  return !name || name.scrollWidth > name.clientWidth
}

export function installRailTip({ rail, tip }) {
  tip.setAttribute('aria-hidden', 'true')
  let shownFor = null

  const hide = () => {
    tip.hidden = true
    shownFor = null
  }

  const show = (el) => {
    const name = el.getAttribute('data-tip') || ''
    const keys = el.getAttribute('data-keys') || ''
    tip.textContent = ''
    tip.append(document.createTextNode(name))
    if (keys) {
      const kbd = document.createElement('kbd')
      kbd.textContent = keys
      tip.append(kbd)
    }
    tip.hidden = false
    const rect = el.getBoundingClientRect()
    tip.style.left = `${rect.right + 10}px`
    tip.style.top = `${rect.top + rect.height / 2 - tip.offsetHeight / 2}px`
    shownFor = el
  }

  const list = rail.querySelector('#rail')
  // a mark #rail has scrolled out of view (a poll hands focus back to it where it is, R12): a tip
  // beside it would stand over the places, beside nothing
  const outOfView = (el) => {
    if (!list?.contains(el)) return false
    const box = list.getBoundingClientRect()
    // a rail with no height has laid nothing out (as in a test document), so nothing is judged
    if (!box.height) return false
    const rect = el.getBoundingClientRect()
    const middle = rect.top + rect.height / 2
    return middle < box.top || middle > box.bottom
  }

  const enter = (event) => {
    const el = tipped(rail, event.target)
    // a button whose popup is open shows no tip: the popup sits where the tip would, and already
    // names what the button holds (the Archived trigger opens the launcher, which hides the tip itself)
    if (el && el.getAttribute('aria-expanded') !== 'true' && !outOfView(el) && saysMore(el)) show(el)
    else hide()
  }

  rail.addEventListener('focusin', enter)
  rail.addEventListener('pointerover', enter)
  rail.addEventListener('focusout', hide)
  rail.addEventListener('pointerout', (event) => {
    // moving between the parts of one button (its icon, its count) is not leaving it
    if (shownFor && event.relatedTarget instanceof Node && shownFor.contains(event.relatedTarget)) return
    hide()
  })
  // capture, so a handler that stops the key further in cannot leave the tip behind; never prevented
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !tip.hidden) hide()
  }, true)
  list?.addEventListener('scroll', hide, { passive: true })

  return { hide }
}
