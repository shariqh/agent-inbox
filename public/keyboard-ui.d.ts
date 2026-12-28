export interface KeyboardUIOptions {
  getScope(): Document | HTMLElement
  getActionScope(): HTMLElement | null
  navigate(destination: string): void
}

export function createKeyboardUI(options: KeyboardUIOptions): {
  refresh(): void
  destroy(): void
  /** Opens the shortcuts panel, as the Keyboard button does; closing it focuses `from` when given (release 4: a launcher row). */
  open(from?: HTMLElement | null): void
  /** Closes the shortcuts panel without giving focus back (release 4: a launcher row lands it). */
  close(): void
  /** Hides the key caps and clears a pending G (release 4: the launcher opens). */
  closeHints(): void
  /** Shows the key caps as F does when they are not showing; nothing when they are (release 4: Show keys). */
  showHints(): void
}
/** Scroll `target` into view through the scrolling ancestors inside `scope` only. */
export function revealControl(target: Element, scope: Element): void
