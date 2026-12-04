// The page's side of the hub's Google Drive on a Mac that shows another Mac's Inbox (Settings slice 2, decision 4).
// public/shared-settings.js calls five routes with fetch; for the hub's block it is handed this instead. The route
// and method pick one of the five action words of agentInboxConnect.hubShared (electron/setup-preload.cjs), which asks
// this Mac's main (electron/hub-shared.cjs) for them. The page's path is never passed on: no path, header or address
// reaches main, only the hub's id (fixed when the block was made), the word and the body. The calls go one at a time, so the
// block's own overlapping reads never meet main's one-in-flight rule. A bridge that is missing, or an app that cannot, answers as a
// refusal with a word the block has a sentence for; nothing here rejects except a call that is not one of the five.
const ACTIONS = Object.freeze({
  'GET /api/shared-location': 'status',
  'POST /api/shared-location/connect': 'connect',
  'POST /api/shared-location/finish': 'finish',
  'POST /api/shared-location/disconnect': 'disconnect',
  'POST /api/shared-location/projects': 'projects',
})

const refusal = (reason) => ({ ok: false, reason })
const response = (body) => ({ ok: body.ok !== false, json: async () => body })

/**
 * A fetch for the five shared-location routes of hub `id`, answered by `connect()` (the page's agentInboxConnect).
 * @param {string} id
 */
export function hubSharedFetch(id, { connect = () => globalThis.agentInboxConnect } = {}) {
  let tail = Promise.resolve()
  return (url, init = {}) => {
    const method = typeof init.method === 'string' ? init.method : 'GET'
    const key = `${method} ${url}`
    if (typeof url !== 'string' || !Object.hasOwn(ACTIONS, key)) return Promise.reject(new TypeError('not a shared-location route'))
    const action = ACTIONS[key]
    let body
    if (init.body !== undefined) {
      if (action === 'status' || typeof init.body !== 'string') return Promise.reject(new TypeError('not a JSON body'))
      try {
        body = JSON.parse(init.body)
      } catch {
        return Promise.reject(new TypeError('not a JSON body'))
      }
    }
    const ask = async () => {
      let api
      try {
        api = connect()
      } catch {
        api = null
      }
      if (!api || typeof api.hubShared !== 'function') return response(refusal('no_bridge'))
      let answer
      try {
        answer = await api.hubShared(id, action, ...(body === undefined ? [] : [body]))
      } catch {
        return response(refusal('failed'))
      }
      if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) return response(refusal('failed'))
      // main says only that it is not there: the page has no sentence for that, but one for a lost connection.
      // A hub's status that carries a state (its Drive is unavailable) is an answer to read, not that
      if (answer.available === false && typeof answer.state !== 'string') return response(refusal('not_found'))
      return response(answer)
    }
    const next = tail.then(ask, ask)
    tail = next.then(() => null, () => null)
    return next
  }
}
