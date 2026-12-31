// Release 7: the closed rail pops out with its names while a mouse or pen rests on it. About 300 ms after the pointer
// comes onto the rail below its logo, html[data-rail] reads "peek": the open rail's rows, drawn over the page, which
// keeps its room. It goes about 300 ms after the pointer leaves (a pointer back in time keeps it), on Escape, and on a
// press in it. After Escape, a wheel or a press by the pointer resting on it, it waits for that pointer to leave before
// it opens again; a click from the keyboard or a touch tap leaves the next mouse visit free to open it. Touch and
// focus never open it (the rail tip names a focused button), nor does a rail whose names are pinned open (data-rail
// "open"), nor one `allowed` refuses (Settings dims the rail).

export const PEEK_DELAY_MS = 300

export function installRailPeek({ rail, allowed = () => true, onShow = () => {} }) {
  const root = rail.ownerDocument.documentElement
  const places = rail.querySelector('#tabs')
  let opening = 0
  let closing = 0
  let armed = true
  // the mouse or pen is over the rail: only a click then is the person's press (Enter on a focused button, a key hint
  // or a touch tap clicks with the mouse elsewhere)
  let inside = false

  const close = () => {
    clearTimeout(opening)
    clearTimeout(closing)
    opening = closing = 0
    if (root.dataset.rail === 'peek') root.dataset.rail = 'closed'
  }

  const enter = () => {
    inside = true
    clearTimeout(closing)
    closing = 0
    if (opening || !armed || root.dataset.rail !== 'closed' || !allowed()) return
    opening = setTimeout(() => {
      opening = 0
      if (!rail.isConnected || root.dataset.rail !== 'closed' || !allowed()) return
      root.dataset.rail = 'peek'
      onShow()
    }, PEEK_DELAY_MS)
  }

  const leave = () => {
    inside = false
    armed = true
    clearTimeout(opening)
    opening = 0
    if (root.dataset.rail === 'peek' && !closing) closing = setTimeout(close, PEEK_DELAY_MS)
  }

  const aimed = (event) => event.pointerType === 'mouse' || event.pointerType === 'pen'
  rail.addEventListener('pointermove', (event) => {
    if (!aimed(event)) return
    // the logo's corner, above the places, is not the rail's: a pointer parked in the window's corner opens nothing
    if (places && event.clientY < places.getBoundingClientRect().top) leave()
    else enter()
  })
  rail.addEventListener('pointerleave', (event) => {
    if (aimed(event)) leave()
  })
  // a press or a wheel is the person at work, not resting: no pop-out until the pointer leaves and comes back
  const busy = () => {
    armed = false
    clearTimeout(opening)
    opening = 0
  }
  rail.addEventListener('pointerdown', (event) => {
    if (aimed(event)) busy()
  })
  rail.addEventListener('wheel', busy, { passive: true })
  rail.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[aria-disabled="true"]')) return
    if (inside) armed = false
    close()
  })
  // capture, so Escape closes the popped-out rail before the page's own Escape acts
  rail.ownerDocument.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !rail.isConnected || root.dataset.rail !== 'peek') return
    armed = false
    close()
    event.preventDefault()
    event.stopPropagation()
  }, true)

  return { close }
}
