// test/env-setup.ts — Vitest setupFile (#617): no test starts with the developer's tmux in its
// environment. A suite run inside tmux inherits TMUX and TMUX_PANE, and an MCP server a test builds
// or spawns reads them to find its tmux session, which starts the developer's real `tmux`. A test
// that wants them sets them itself, on a server it controls (test/session-place.test.ts,
// test/mcp.integration.test.ts); readers that touch nothing are test/quiet-place.ts.
//
// Deliberately NOT named *.test.ts: it is loaded by vitest.config.ts, never collected.
delete process.env['TMUX']
delete process.env['TMUX_PANE']
// Nor the developer's opencode folder: the viewer reads opencode's registration from the folder these
// two name (src/agent-hosts.ts opencodeDirectory), so a test over a scratch home never reaches the real one.
// A test that wants one sets it itself (vi.stubEnv, or the env it hands readAgentHosts).
delete process.env['XDG_CONFIG_HOME']
delete process.env['OPENCODE_CONFIG_DIR']
// Nor the developer's opencode database (#693): the token counter reads it from the data folder these two name
// (src/opencode-sessions.ts opencodeDbPath), so a counter over a scratch home reads only that home's.
delete process.env['XDG_DATA_HOME']
delete process.env['OPENCODE_DB']
