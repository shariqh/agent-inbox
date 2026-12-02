// test/fake-google-cli.ts: starts the stand-in for Google (test/fake-google.ts) by hand, for the proof
// rig: `npx tsx test/fake-google-cli.ts [port]`. It prints its URL, which goes into
// AGENT_INBOX_SHARED_TEST, and runs until it is stopped. Its sign-in page records the request; POST
// /_approve (or /_deny) then answers `{ ok, link }`, the link the browser would be sent to, which the rig
// hands to the running app's test door (electron/sign-in.cjs).
// Never point a real client or account at it.
import { startFakeGoogle } from './fake-google.js'

const port = Number(process.argv[2] ?? 0)
const fake = await startFakeGoogle({ port: Number.isSafeInteger(port) && port >= 0 ? port : 0 })
console.log(fake.url)
const stop = () => { void fake.close().then(() => process.exit(0)) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
