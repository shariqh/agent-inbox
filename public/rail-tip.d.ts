// Types for public/rail-tip.js: the rail's one name tip (release 2, R9).

/**
 * Shows `data-tip` (and a non-empty `data-keys` in a `kbd`) of the `[data-tip]` button under the
 * pointer or the focus inside `rail` in `tip`, 10 px right of the button; hides it on blur, pointer
 * leave, Escape and a scroll of `rail`'s `#rail`. A button with `aria-expanded="true"` shows no tip,
 * and neither does one in `#rail` whose middle the rail has scrolled out of its box.
 * `tip` keeps `aria-hidden="true"`.
 */
export function installRailTip({ rail, tip }: { rail: HTMLElement; tip: HTMLElement }): { hide(): void }
