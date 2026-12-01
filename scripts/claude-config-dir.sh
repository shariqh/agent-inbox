#!/usr/bin/env bash
# Source-only helpers for a second Claude Code config folder (#641), shared by
# install-agents.sh and install-hooks.sh. Both read SECOND_DIR, FIXED_PROJECT
# and JSON_NODE from the caller. A second folder needs a source checkout, so
# this file is sourced only there, and packaged runtimes do not carry it.

# Spelled out, never as a range: under a UTF-8 locale [a-z] also matches
# letters outside ASCII.
ASCII_ALNUM='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
valid_project_name() {
  [ -n "$1" ] && [ "${#1}" -le 64 ] || return 1
  case "$1" in
    ["$ASCII_ALNUM"]*) ;;
    *) return 1 ;;
  esac
  case "$1" in
    *[!"$ASCII_ALNUM"._-]*) return 1 ;;
  esac
}
real_dir() {
  (cd "$1" 2>/dev/null && pwd -P)
}

# Is the second folder's agent-inbox registration fixed to --project <name>?
# One Node step reads <dir>/.claude.json and answers by exit code only (a JSON
# parse error would quote the file): 0 no agent-inbox entry, 10 one whose args
# end with exactly --project <name>, 11 one without it or with another name,
# 12 unreadable, 13 not JSON. With no name passed (an empty one), an entry whose
# args end in --project <anything> is 14, so a run without --project cannot
# leave the block and the registration disagreeing; any other entry is 11.
# With --print-project it also prints the project the registration is fixed
# to, and only when that is a valid project name, so nothing else of the file
# can reach a message.
second_registration_project_status() {
  local fixed code
  fixed="$("$JSON_NODE" -e '
    const fs = require("node:fs")
    let text
    try { text = fs.readFileSync(process.argv[1], "utf8") } catch { process.exit(12) }
    let parsed
    try { parsed = JSON.parse(text) } catch { process.exit(13) }
    const entry = parsed && parsed.mcpServers && parsed.mcpServers["agent-inbox"]
    if (!entry) process.exit(0)
    const args = Array.isArray(entry.args) ? entry.args : []
    const fixed = args.length >= 2 && args[args.length - 2] === "--project"
    if (fixed && typeof args[args.length - 1] === "string") fs.writeSync(1, args[args.length - 1])
    if (process.argv[2] === "") process.exit(fixed ? 14 : 11)
    process.exit(fixed && args[args.length - 1] === process.argv[2] ? 10 : 11)
  ' "$SECOND_DIR/.claude.json" "$FIXED_PROJECT" 2>/dev/null)"
  code=$?
  if [ "${1:-}" = --print-project ] && valid_project_name "$fixed"; then printf '%s\n' "$fixed"; fi
  return "$code"
}
