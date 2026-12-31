// Types for public/rail-peek.js: the closed rail popped out by a resting mouse or pen (release 7).

/** How long a mouse or pen rests on the closed rail before it pops out, and how long it stays after the pointer
 * leaves. */
export const PEEK_DELAY_MS: number

/**
 * Sets `html[data-rail]` to "peek" while a mouse or pen rests on `rail` below its `#tabs`, and back to "closed" when
 * the pointer leaves, on Escape and on a press in it. Only a closed rail pops out, and only while `allowed()` says so;
 * `onShow` runs as it does. `close()` puts a popped-out rail back.
 */
export function installRailPeek({ rail, allowed, onShow }: {
  rail: HTMLElement
  allowed?: () => boolean
  onShow?: () => void
}): { close(): void }
