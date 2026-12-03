// The ACTS open default instance (test only): a proxy in front of one of our A2A servers. The kit's
// integration guide (docs/conformance/05_sdk-integration.md §4 in a2a-itk) asks for a default
// instance that requires no credential and whose card declares no securitySchemes, because the
// kit sends its raw steps without one. Our servers always require a bearer token (A2A 1.0.1 §7.4),
// and no product code gains an open mode: this proxy serves the server's card rewritten (its
// interface pointing at the proxy, securitySchemes, securityRequirements and any signature
// removed) and forwards every other request, its body byte for byte, to the unchanged server with
// `Authorization: Bearer <the server's token>` and the server's own Host. It listens on 127.0.0.1
// only and refuses any connection that does not come from a loopback address.
import { createHash } from 'node:crypto'
import { createServer, request } from 'node:http'

const CARD_PATH = '/.well-known/agent-card.json'
// RFC 9110 §7.6.1: connection-specific fields are not forwarded
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])

export const isLoopback = (address) => typeof address === 'string' && /^(?:127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(address)

/** The card as an open instance serves it: a copy, with its one interface URL at `url`. */
export function openCard(card, url) {
  const { securitySchemes: _schemes, securityRequirements: _requirements, signatures: _signatures, ...rest } = structuredClone(card)
  return { ...rest, ...(Array.isArray(rest.supportedInterfaces) ? { supportedInterfaces: rest.supportedInterfaces.map((i) => ({ ...i, url })) } : {}) }
}

const forwardable = (headers) => Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.has(k) && k !== 'host' && k !== 'authorization'))

/** Starts the proxy for the server at `target` (`http://127.0.0.1:<port>/`), adding `token` to every forwarded request. */
export async function startProxy({ target, token }) {
  const upstream = new URL(target)
  if (upstream.hostname !== '127.0.0.1') throw new Error('the proxy forwards to 127.0.0.1 only')
  let url = ''
  const server = createServer((req, res) => {
    if (!isLoopback(req.socket.remoteAddress)) return res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"loopback only"}')
    const card = req.method === 'GET' && (req.url ?? '').split('?')[0] === CARD_PATH
    const headers = { ...forwardable(req.headers), host: upstream.host, ...(card ? {} : { authorization: `Bearer ${token}` }) }
    const out = request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers }, (up) => {
      if (card && up.statusCode === 200) {
        let body = ''
        up.setEncoding('utf8')
        up.on('data', (c) => { body += c })
        up.on('end', () => {
          let bytes
          try {
            bytes = JSON.stringify(openCard(JSON.parse(body), url))
          } catch {
            return res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"card"}')
          }
          // §8.6.1: the server's caching headers, with an ETag of the bytes served here
          const cache = up.headers['cache-control'] ? { 'cache-control': up.headers['cache-control'] } : {}
          res.writeHead(200, { 'content-type': 'application/json', ...cache, etag: `"${createHash('sha256').update(bytes).digest('hex')}"` }).end(bytes)
        })
        return
      }
      res.writeHead(up.statusCode ?? 502, forwardable(up.headers))
      up.pipe(res)
    })
    out.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"upstream"}'); else res.destroy() })
    // a caller that leaves closes its stream on the server too, and only that one (A2A §3.5.2)
    res.on('close', () => { if (!res.writableFinished) out.destroy() })
    req.pipe(out)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  url = `http://127.0.0.1:${server.address().port}/`
  return {
    url,
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
