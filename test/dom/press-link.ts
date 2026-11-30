// test/dom/press-link.ts — a slow link for the press tests (#669). Not a *.test.ts: imported only.
//
// Every POST the app makes waits here until the test answers it (pass it on to the real viewer,
// answer it with an HTTP status, or drop it as a network error), and the reads can be held too,
// so a test can stop between "the write was answered" and "the page has repainted".
import type { BootOptions } from './harness.js'

export interface HeldPost {
  url: string
  /** Hand it to the real viewer and let its answer through. */
  pass(): void
  /** Answer it with this HTTP status and no JSON body. */
  fail(status: number): void
  /** Answer it 200 with `{ ok: false }`: the store's refusal, which has no sentence of its own. */
  refuse(): void
  /** Fail it as a dropped connection does. */
  drop(): void
}

export interface SlowLink {
  intercept: NonNullable<BootOptions['interceptFetch']>
  /** The POSTs still waiting, oldest first. */
  held: HeldPost[]
  /** The last POST still waiting whose url contains `part`. */
  post(part: string): HeldPost
  /** From now on every read waits until releaseReads(). */
  holdReads(): void
  releaseReads(): void
}

export function slowLink(): SlowLink {
  const held: HeldPost[] = []
  let parkedReads: Array<() => void> | null = null
  const link: SlowLink = {
    held,
    intercept: async (input, init, next) => {
      const url = String(input)
      if (init?.method === 'POST') {
        return await new Promise<Response>((resolve, reject) => {
          const entry: HeldPost = {
            url,
            pass: () => { settleOnce(); next().then(resolve, reject) },
            fail: (status) => { settleOnce(); resolve(new Response('boom', { status })) },
            refuse: () => {
              settleOnce()
              resolve(new Response(JSON.stringify({ ok: false }), { status: 200, headers: { 'content-type': 'application/json' } }))
            },
            drop: () => { settleOnce(); reject(new TypeError('Failed to fetch')) },
          }
          const settleOnce = () => {
            const at = held.indexOf(entry)
            if (at >= 0) held.splice(at, 1)
          }
          held.push(entry)
        })
      }
      if (parkedReads) await new Promise<void>((resolve) => parkedReads!.push(resolve))
      return await next()
    },
    post(part) {
      const found = [...held].reverse().find((entry) => entry.url.includes(part))
      if (!found) throw new Error(`no POST to ${part} is waiting (waiting: ${held.map((entry) => entry.url).join(', ') || 'none'})`)
      return found
    },
    holdReads() { parkedReads ??= [] },
    releaseReads() {
      const waiting = parkedReads ?? []
      parkedReads = null
      for (const resolve of waiting) resolve()
    },
  }
  return link
}

/** [data-press, aria-busy] of a control, null for each that is absent. */
export function pressOf(el: Element | null | undefined): [string | null, string | null] {
  if (!el) throw new Error('pressOf(): no control')
  return [el.getAttribute('data-press'), el.getAttribute('aria-busy')]
}

/** Every control on the page that still shows a press state. */
export function pressedControls(): Element[] {
  return [...document.querySelectorAll('[data-press], [aria-busy="true"][data-press-scope]')]
}
