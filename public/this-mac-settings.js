// This Mac's Settings, asked for from the page another Mac shows (Settings slice 2, decision 1).
//
// Settings live on This Mac's own page. On the page another Mac shows (the hub, public/hub-mode.js), opening
// Settings asks This Mac's main to bring This Mac's page forward with its Settings open, as Settings… in the menu
// does (`agentInboxDesk.openSettings`, electron/remote-preload.cjs; main takes it only from the hub's own page, on
// top, after a fresh press). Any refusal, including no press, opens this page's own Settings instead, so a press
// never does nothing; so does an older app, which has no `openSettings`. This Mac's own page and a browser never
// ask: `local()` is true there.

export function createThisMacSettings({ desk = () => globalThis.agentInboxDesk, local }) {
  let asking = false
  return {
    /**
     * True when This Mac's main was asked (or is being asked) instead of opening this page's Settings;
     * `fallback` then runs if main says no. False when this page should open its own Settings now.
     */
    take(fallback) {
      if (local()) return false
      let api = null
      try {
        api = desk()
      } catch {
        api = null
      }
      if (!api || typeof api.openSettings !== 'function') return false
      // one question at a time: a second press while main answers asks nothing more
      if (asking) return true
      asking = true
      let answer
      try {
        answer = Promise.resolve(api.openSettings())
      } catch {
        answer = Promise.resolve(null)
      }
      answer.catch(() => null).then((value) => {
        asking = false
        if (value === null || typeof value !== 'object' || value.ok !== true) fallback()
      })
      return true
    },
  }
}
