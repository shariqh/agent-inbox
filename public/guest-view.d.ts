/** Controls that make a write the hub refuses a guest, or open a file it does not serve one. */
export const GUEST_HIDDEN: readonly string[]
/** Whether a guest's page may send this write (a POST to `url`). */
export function guestWriteAllowed(url: string | URL): boolean
/** Marks the page a guest's (or not) and keeps the one rule that hides GUEST_HIDDEN. */
export function setGuestView(on: boolean, doc?: Document): void
