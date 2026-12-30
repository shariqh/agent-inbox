export type KeySpec = string | { key: string; alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean }

type PageFunction = (win: Window & typeof globalThis, ...args: any[]) => unknown
type Rest<F> = F extends (win: any, ...args: infer A) => unknown ? A : never

export type Page = {
  id: string
  send(method: string, params?: Record<string, unknown>): Promise<any>
  /** Returns a function that removes the listener. */
  on(event: string, cb: (params: any) => void): () => void
  /** A page function is sent as `(${fn})(window, ...args)`, its arguments as JSON; a string is sent as it is. */
  evaluate<F extends PageFunction>(fn: F, ...args: Rest<F>): Promise<Awaited<ReturnType<F>>>
  evaluate(expression: string): Promise<any>
  mouse(x: number, y: number): Promise<void>
  /** One `mouseMoved` to (x, y) and nothing else: the pointer stays there until the next `mouse`, which ends at the rest point. */
  hover(x: number, y: number): Promise<void>
  /**
   * A `mouseMoved` to (x, y), then one `mouseWheel` there, `{ deltaX: 0, deltaY: dy }` (CSS px, down when positive). The
   * pointer stays there, over what it wheels, until `rest` or the next `mouse`.
   */
  wheel(x: number, y: number, dy: number): Promise<void>
  /** One `mouseMoved` to the rest point (2, 2), so nothing stays hovered. */
  rest(): Promise<void>
  key(spec: KeySpec): Promise<void>
  type(text: string): Promise<void>
  picture(file: string): Promise<void>
  size(width: number, height: number): Promise<void>
  /**
   * Emulates the media features `prefers-color-scheme` and `forced-colors` (`active` with `forced`, else `none`) in the
   * page; every call sends both, so it replaces the previous set, and it stays until changed.
   */
  scheme(theme: 'dark' | 'light', options?: { forced?: boolean }): Promise<void>
  /** Emulates a colour-vision deficiency in the page (`none` ends it); it stays until changed. */
  vision(type: 'none' | 'protanopia' | 'deuteranopia'): Promise<void>
  /** Closes only the connection; the tab stays. */
  detach(): void
  close(): Promise<void>
}

export function openPage(devtoolsPort: number, url?: string): Promise<Page>
export function attachPage(target: { id: string; webSocketDebuggerUrl: string }): Promise<Page>
export function closeStartTabs(devtoolsPort: number, keepId: string): Promise<void>
