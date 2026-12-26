// test/fixtures/look-proof-sleeper.mjs: a process that does nothing until it is stopped, for the fast test of
// stopAndKeep (test/look-proof-live.test.ts). It exits on its own after a minute, so a lost one cannot linger.
setTimeout(() => {}, 60_000)
