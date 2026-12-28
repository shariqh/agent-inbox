// Types for public/guest-view.js: what a guest's page hides and may send.

/** The controls a guest's page hides; a guest never reaches them. */
export const GUEST_HIDDEN: readonly string[]

/** Whether a guest's page may send this write, a POST to `url`. */
export function guestWriteAllowed(url: string | URL): boolean

/** Marks the page a guest's, or not, and keeps the one rule that hides `GUEST_HIDDEN`. */
export function setGuestView(on: boolean, doc?: Document): void
