// #701 slice 5b: a hub that shares some projects with this Mac lets it read them and answer
// their asks, and nothing else (GUEST_ROUTES in src/viewer-remote.ts). This is the one place
// the page follows that: the controls the hub would refuse are hidden by one style rule while
// the page is a guest's, and a write the hub would refuse is never sent, whatever asked for it
// (a key, a staged dismiss).

/** Controls that make a write the hub refuses a guest, or open a file it does not serve one. */
export const GUEST_HIDDEN = [
  // an ask's Resolve, Dismiss and Acknowledge; its pin and snoozes, in its menu and the panel
  '[data-press-control="resolve"]', '[data-press-control="dismiss"]', '[data-press-control="acknowledge"]',
  '[data-press-control="pin"]', '[data-press-control^="snooze:"]', '[data-ask-action="snooze"]', '[data-ask-action="pin"]',
  // a menu holding nothing but those
  '.disposition-menu[data-dispositions="set-aside"]',
  // the line's ✕ and a set-aside ask's way back (the one-tap star is an answer, and stays)
  '.nrow-dismiss', '.nrow-wake',
  // taking back "I've done my part"
  '.handled-btn.undo-btn',
  // closing and reopening a project, archiving a plan and bringing one back
  '.rail-close', '.rail-reopen', '.closed-project-reopen', '[id^="plan-archive-"]', '.archive-stalled', '.unarchive-btn',
  // messages to the owner's sessions
  '.msg-composer', '.sc-action[data-ah-action="message"]',
  // files on the owner's Mac
  '[data-link-kind="file"]',
]

const GUEST_WRITES = [
  /^\/api\/items\/[^/]+\/(reply|annotate)$/,
  /^\/api\/boards\/[^/]+\/rows\/[^/]+\/(annotate|handled)$/,
]

/** Whether a guest's page may send this write (a POST to `url`). */
export function guestWriteAllowed(url) {
  const path = new URL(String(url), 'http://page.invalid').pathname
  return GUEST_WRITES.some((write) => write.test(path))
}

const STYLE_ID = 'guest-view-style'

/** Marks the page a guest's (or not) and keeps the one rule that hides GUEST_HIDDEN. */
export function setGuestView(on, doc = globalThis.document) {
  const root = doc.documentElement
  if (root.hasAttribute('data-guest') === on) return
  root.toggleAttribute('data-guest', on)
  if (!on || doc.getElementById(STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = `${GUEST_HIDDEN.map((selector) => `html[data-guest] ${selector}`).join(',\n')} { display: none !important; }`
  doc.head.appendChild(style)
}
