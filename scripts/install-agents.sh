#!/usr/bin/env bash
# Install Agent Inbox for Claude Code, Copilot CLI and OpenCode (all by default, or one).
#
# DRY RUN IS THE DEFAULT. --apply registers the MCP server and writes one
# managed instruction block while preserving every unrelated line.
# If the target file already imports docs/reporting-snippet.md itself (Claude Code
# only), the managed block cites that import instead of inlining a second copy.
# Every host that reads one real instruction file (Claude, Copilot, OpenCode)
# shares one managed block: the snippet once, then each reader's appendix.
# OpenCode needs no CLI: its entry is merged into its global opencode.json or
# opencode.jsonc (comments kept). --target all skips it (one line) when absent or refused.
# --apply also writes ~/.agent-inbox/bin/meshctl, which runs this install's
# meshctl (#540); it never edits a shell profile, and prints the PATH line.
# --claude-config-dir <dir> also sets up the Claude Code account whose config
# folder is <dir> (its CLAUDE_CONFIG_DIR, #641): Agent Inbox only, last in every
# step, in the same transaction; --project <name> fixes its sessions' project.
# An exported CLAUDE_CONFIG_DIR is ignored: the personal install always uses
# ~/.claude.json and ~/.claude.
#
# Usage:
#   npm run install:agents
#   npm run install:agents -- --apply
#   npm run install:agents -- --apply --target claude
#   npm run install:agents -- --apply --target copilot
#   npm run install:agents -- --apply --target opencode
#   npm run install:agents -- --apply --force
#   npm run install:agents -- --apply --uninstall
#   npm run install:agents -- --apply --claude-config-dir ~/.claude-work --project work
#   npm run install:agents -- --apply --target claude-config-dir --claude-config-dir ~/.claude-work --project work
#   npm run install:agents -- --apply --uninstall --target claude-config-dir --claude-config-dir ~/.claude-work
# Packaged releases additionally pass the fixed, verified runtime payload:
#   install-agents.sh --apply --runtime-source <dir> --runtime-digest sha256:<hex>
# Interrupted by HUP, INT, QUIT, PIPE, ALRM, TERM, XCPU or XFSZ, an --apply run
# restores everything it had changed and exits 128 + the signal number.
set -u

# A path in a message. opencode substitutes {env:} and {file:} in what it reads, so one holding either is
# never printed: it can name a secret file or variable.
shown_path() {
  case "$1" in
    *"{env:"* | *"{file:"*) echo "a path that contains a variable" ;;
    *) echo "$1" ;;
  esac
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APPLY=0
FORCE=0
UNINSTALL=0
TARGET="all"
PROJECT_GIVEN=0
RUNTIME_SOURCE=""
RUNTIME_DIGEST=""
# The second Claude Code config folder (#641): its folder, how often the flag
# was given, and the project its sessions report under.
SECOND_DIR=""
SECOND_DIR_COUNT=0
FIXED_PROJECT=""
BEGIN='<!-- agent-inbox:begin -->'
END='<!-- agent-inbox:end -->'
SNIPPET_SOURCE="$ROOT/docs/reporting-snippet.md"
SKILL_SOURCE="$ROOT/docs/skills/agent-inbox"
SKILL_FILES=(SKILL.md references/claude-code.md references/copilot-cli.md references/opencode.md)
SKILL_MANAGED_LINE="<!-- Managed by Agent Inbox's installer (install-agents); local edits are replaced. -->"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --dry-run) APPLY=0; shift ;;
    --force) FORCE=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --runtime-source)
      [ "$#" -ge 2 ] || { echo "install-agents: --runtime-source needs a payload directory" >&2; exit 2; }
      RUNTIME_SOURCE="$2"
      shift 2
      ;;
    --runtime-digest)
      [ "$#" -ge 2 ] || { echo "install-agents: --runtime-digest needs sha256:<hex>" >&2; exit 2; }
      RUNTIME_DIGEST="$2"
      shift 2
      ;;
    --target)
      [ "$#" -ge 2 ] || { echo "install-agents: --target needs all, claude, copilot, opencode, or claude-config-dir" >&2; exit 2; }
      TARGET="$2"
      shift 2
      ;;
    --claude-config-dir)
      [ "$#" -ge 2 ] || { echo "install-agents: --claude-config-dir needs a folder" >&2; exit 2; }
      SECOND_DIR="$2"
      SECOND_DIR_COUNT=$((SECOND_DIR_COUNT + 1))
      shift 2
      ;;
    --project)
      [ "$#" -ge 2 ] || { echo "install-agents: --project needs a project name" >&2; exit 2; }
      FIXED_PROJECT="$2"
      PROJECT_GIVEN=1
      shift 2
      ;;
    -h|--help) sed -n '2,34p' "$0"; exit 0 ;;
    *) echo "install-agents: unknown flag: $1 (try --help)" >&2; exit 2 ;;
  esac

done

# The personal `claude mcp` calls always act on ~/.claude.json: an exported
# CLAUDE_CONFIG_DIR would send them to another folder while the managed block
# and the snapshots stay personal. Unset here, not with an `env -u` prefix, so
# the personal command lines stay exactly as they were (#641).
unset CLAUDE_CONFIG_DIR

RUNTIME_MODE=0
if [ -n "$RUNTIME_SOURCE" ] || [ -n "$RUNTIME_DIGEST" ]; then
  [ -n "$RUNTIME_SOURCE" ] && [ -n "$RUNTIME_DIGEST" ] || {
    echo "install-agents: --runtime-source and --runtime-digest must be provided together" >&2
    exit 2
  }
  RUNTIME_MODE=1
elif [ -f "$ROOT/runtime-manifest.json" ]; then
  # An installed runtime remains able to uninstall/update itself after the app
  # bundle has moved or gone away.
  RUNTIME_SOURCE="$ROOT"
  RUNTIME_MODE=1
fi

case "$TARGET" in
  all) TARGETS=(claude copilot opencode) ;;
  claude|copilot|opencode) TARGETS=("$TARGET") ;;
  claude-config-dir) TARGETS=(claude-config-dir) ;;
  *) echo "install-agents: --target must be all, claude, copilot, opencode, or claude-config-dir" >&2; exit 2 ;;
esac

# ── a second Claude Code config folder (#641) ────────────────────────────────
# Everything here needs only the flags and the file system, and runs before
# the setup lock, so a refused run writes nothing at all. The folder is never
# created: any `claude` command run against a missing CLAUDE_CONFIG_DIR would
# create it, so it must exist and already hold the account's .claude.json.
refuse_second() {
  echo "install-agents: $1" >&2
  exit 2
}
[ "$PROJECT_GIVEN" -eq 0 ] || [ "$SECOND_DIR_COUNT" -gt 0 ] ||
  refuse_second "--project needs --claude-config-dir <dir>"
[ "$TARGET" != claude-config-dir ] || [ "$SECOND_DIR_COUNT" -gt 0 ] ||
  refuse_second "--target claude-config-dir needs --claude-config-dir <dir>"
[ "$SECOND_DIR_COUNT" -le 1 ] || refuse_second "--claude-config-dir can be given only once"
if [ "$SECOND_DIR_COUNT" -eq 1 ]; then
  # The helpers shared with install-hooks.sh live in the checkout only.
  [ "$RUNTIME_MODE" -eq 0 ] || refuse_second "a second Claude Code config folder needs a source checkout"
  SECOND_DIR_HELPER="$SCRIPT_DIR/claude-config-dir.sh"
  # shellcheck source=scripts/claude-config-dir.sh
  if [ ! -r "$SECOND_DIR_HELPER" ] || ! source "$SECOND_DIR_HELPER"; then
    echo "install-agents: failed to load shared helper: $SECOND_DIR_HELPER" >&2
    exit 1
  fi
fi
if [ "$PROJECT_GIVEN" -eq 1 ] && ! valid_project_name "$FIXED_PROJECT"; then
  refuse_second "--project must be ASCII letters, digits, '.', '_' or '-', start with a letter or a digit, and be at most 64 characters"
fi
if [ "$SECOND_DIR_COUNT" -eq 1 ]; then
  case "$SECOND_DIR" in
    /*) ;;
    *) refuse_second "--claude-config-dir must be an absolute path" ;;
  esac
  case "$SECOND_DIR" in
    *[[:cntrl:]]*) refuse_second "--claude-config-dir must not contain a line break or another control character" ;;
  esac
  while [ "${#SECOND_DIR}" -gt 1 ] && [ "${SECOND_DIR%/}" != "$SECOND_DIR" ]; do SECOND_DIR="${SECOND_DIR%/}"; done
  [ -d "$SECOND_DIR" ] || refuse_second "$SECOND_DIR is not a folder; it is never created"
  second_real="$(real_dir "$SECOND_DIR")"
  # `pwd -P` keeps the case that was typed, so a different-case spelling on a
  # case-insensitive file system also needs the same-file test.
  if [ "$second_real" = "$(real_dir "$HOME")" ] || [ "$second_real" = "$(real_dir "$HOME/.claude")" ] ||
      [ "$SECOND_DIR" -ef "$HOME" ] || [ "$SECOND_DIR" -ef "$HOME/.claude" ]; then
    refuse_second "$SECOND_DIR is the personal Claude Code folder; --claude-config-dir is for a second one"
  fi
  [ -f "$SECOND_DIR/.claude.json" ] ||
    refuse_second "$SECOND_DIR has no .claude.json; start Claude Code once with CLAUDE_CONFIG_DIR=$SECOND_DIR, then run this again"
  if [ "$SECOND_DIR/.claude.json" -ef "$HOME/.claude.json" ]; then
    refuse_second "$SECOND_DIR/.claude.json is the personal ~/.claude.json; --claude-config-dir is for a second one"
  fi
  [ "$TARGET" = claude-config-dir ] || TARGETS+=(claude-config-dir)
fi

SETUP_LOCK_HELPER="$SCRIPT_DIR/setup-lock.sh"
if [ ! -r "$SETUP_LOCK_HELPER" ]; then
  echo "install-agents: failed to load shared setup lock helper: $SETUP_LOCK_HELPER" >&2
  exit 1
fi
if ! source "$SETUP_LOCK_HELPER"; then
  echo "install-agents: failed to load shared setup lock helper: $SETUP_LOCK_HELPER" >&2
  exit 1
fi
if ! declare -F acquire_setup_lock >/dev/null; then
  echo "install-agents: failed to load shared setup lock helper: $SETUP_LOCK_HELPER" >&2
  exit 1
fi

if [ "$APPLY" -eq 1 ]; then
  acquire_setup_lock install-agents || exit 1
fi

stable_path() {
  [ -n "${1:-}" ] || return 0
  echo "$(cd "$(dirname "$1")" 2>/dev/null && pwd -P)/$(basename "$1")"
}

resolve_node() {
  if [ -n "${AGENT_INBOX_NODE:-}" ] && [ -x "${AGENT_INBOX_NODE}" ]; then
    stable_path "$AGENT_INBOX_NODE"
    return
  fi
  if command -v fnm >/dev/null 2>&1 && [ -r "$ROOT/.node-version" ]; then
    local found
    found="$(fnm exec --using="$(cat "$ROOT/.node-version")" -- sh -c 'command -v node' 2>/dev/null || true)"
    if [ -n "$found" ] && [ -x "$found" ]; then stable_path "$found"; return; fi
  fi
  local candidate
  for candidate in "$HOME"/.local/share/fnm/node-versions/v24.*/installation/bin/node; do
    if [ -x "$candidate" ]; then echo "$candidate"; return; fi
  done
  stable_path "$(command -v node || true)"
}

# Each per-target function knows the two personal hosts and the second Claude
# Code config folder (#641); an unknown key is an error, never a fall-through.
unknown_target() {
  echo "install-agents: internal error: unknown target '$1'" >&2
  return 1
}

# The host CLI a target runs: the second folder is Claude Code's.
target_cli() {
  case "$1" in
    claude|claude-config-dir) echo claude ;;
    copilot) echo copilot ;;
    *) unknown_target "$1" ;;
  esac
}

instruction_file() {
  case "$1" in
    claude) echo "$HOME/.claude/CLAUDE.md" ;;
    copilot) echo "$HOME/.copilot/copilot-instructions.md" ;;
    claude-config-dir) echo "$SECOND_DIR/CLAUDE.md" ;;
    opencode) opencode_instruction_file ;;
    opencode-old) echo "$OPENCODE_OLD_FILE" ;;
    opencode-own) opencode_owned_file ;;
    *) unknown_target "$1" ;;
  esac
}

# OpenCode's global folder, as opencode picks it: $OPENCODE_CONFIG_DIR, else
# $XDG_CONFIG_HOME/opencode, else ~/.config/opencode. A variable that is empty
# is unset, and one that is not absolute is ignored here (the registration
# refuses it, opencode-config.mjs: opencode would resolve it from its own
# working directory).
opencode_config_dir() {
  case "${OPENCODE_CONFIG_DIR:-}" in
    /*) echo "$OPENCODE_CONFIG_DIR"; return ;;
  esac
  case "${XDG_CONFIG_HOME:-}" in
    /*) echo "$XDG_CONFIG_HOME/opencode" ;;
    *) echo "$HOME/.config/opencode" ;;
  esac
}

# OpenCode counts only when it is installed: its command is on PATH or its
# config folder exists. A machine without it never gains its appendix.
opencode_present() {
  command -v opencode >/dev/null 2>&1 || [ -d "$(opencode_config_dir)" ]
}

# Whether OpenCode has a global AGENTS.md, decided once, before any change, so that
# every step of a run (staging, commit, backup, rollback, the instructions entry)
# acts on the same file even if one appears meanwhile.
OPENCODE_HAS_AGENTS=0
if [ -e "$(opencode_config_dir)/AGENTS.md" ] || [ -L "$(opencode_config_dir)/AGENTS.md" ]; then OPENCODE_HAS_AGENTS=1; fi
opencode_has_agents() {
  [ "$OPENCODE_HAS_AGENTS" -eq 1 ]
}

# The file of Agent Inbox's rules for OpenCode (#718), beside its config so it
# moves with OPENCODE_CONFIG_DIR or XDG_CONFIG_HOME. OpenCode loads it because
# the `instructions` list of its opencode.json names it by this absolute path;
# OpenCode loads nothing else from the top of that folder but AGENTS.md.
opencode_owned_file() {
  echo "$(opencode_config_dir)/agent-inbox-instructions.md"
}

# OpenCode reads its global AGENTS.md, and only when there is none,
# ~/.claude/CLAUDE.md (https://opencode.ai/docs/rules/). With an AGENTS.md the
# block goes there; without one, into the file of its own above, never into
# CLAUDE.md, which Claude Code would then read twice. The installer never
# creates AGENTS.md: that would turn OpenCode's CLAUDE.md fallback off.
opencode_instruction_file() {
  if opencode_has_agents; then
    echo "$(opencode_config_dir)/AGENTS.md"
  else
    opencode_owned_file
  fi
}

# Whether a managed block in $1 has the line $2.
block_has_line() {
  [ -f "$1" ] && [ -r "$1" ] || return 1
  awk -v begin="$BEGIN" -v end="$END" -v line="$2" '
    $0 == begin { inside = 1; next }
    $0 == end { inside = 0; next }
    inside && $0 == line { found = 1 }
    END { exit found ? 0 : 1 }
  ' "$1" 2>/dev/null
}

# Whether the managed block in $1 carries OpenCode's appendix, as an install
# before #718 left ~/.claude/CLAUDE.md.
opencode_appendix_in() {
  local heading
  heading="$(head -n 1 "$(instruction_appendix opencode)")" || return 1
  block_has_line "$1" "$heading"
}

# Until an opencode target moves its rules out, a CLAUDE.md block from before
# #718 is still what OpenCode reads, so a claude or copilot run keeps its part.
opencode_reads_old_block() {
  opencode_present && ! opencode_has_agents || return 1
  [[ " ${TARGETS[*]} " != *" opencode "* ]] || return 1
  same_instruction_file "$1" "$(instruction_write_file claude 2>/dev/null)" && opencode_appendix_in "$1"
}

# A CLAUDE.md block from before #718 that an opencode run takes OpenCode's part
# out of (the opencode-old target), with or without an AGENTS.md. Set once,
# before any change, so a rollback finds the same file.
OPENCODE_OLD_FILE=""
find_opencode_old_file() {
  opencode_appendix_in "$HOME/.claude/CLAUDE.md" || return 1
  OPENCODE_OLD_FILE="$HOME/.claude/CLAUDE.md"
}

# OpenCode's file of its own when a run other than its own install changes it
# (the opencode-own target): deleted once an AGENTS.md holds the rules, and
# rendered again after a claude run, whose block decides whether the snippet is
# in it (opencode_fallback_inlines_snippet).
opencode_own_wanted() {
  local owned
  owned="$(opencode_owned_file)"
  [ -f "$owned" ] && [ ! -L "$owned" ] || return 1
  if opencode_has_agents; then
    [[ " ${TARGETS[*]} " == *" opencode "* ]]
  else
    opencode_present && [[ " ${TARGETS[*]} " != *" opencode "* ]] && [[ " ${TARGETS[*]} " == *" claude "* ]] &&
      [ "$(marker_count "$BEGIN" "$owned")" -eq 1 ]
  fi
}

opencode_truthy() {
  case "$1" in 1 | [Tt][Rr][Uu][Ee]) return 0 ;; esac
  return 1
}

# Whether OpenCode, with no AGENTS.md, reads the snippet itself from Claude
# Code's block in ~/.claude/CLAUDE.md as this run leaves it. Its file of its
# own then leaves the snippet out, so OpenCode reads it once. The targets that
# write CLAUDE.md are staged before the ones that write OpenCode's file.
opencode_fallback_inlines_snippet() {
  local claude_md content="" target other heading
  opencode_truthy "${OPENCODE_DISABLE_CLAUDE_CODE:-}" && return 1
  opencode_truthy "${OPENCODE_DISABLE_CLAUDE_CODE_PROMPT:-}" && return 1
  claude_md="$(instruction_write_file claude 2>/dev/null)" || return 1
  for target in "${TARGETS[@]}"; do
    case "$target" in opencode | opencode-own | claude-config-dir) continue ;; esac
    other="$(instruction_write_file "$target" 2>/dev/null)" || continue
    same_instruction_file "$claude_md" "$other" && [ -f "$WORK/$target.rendered" ] && content="$WORK/$target.rendered"
  done
  heading="$(grep -m 1 '^## ' "$SNIPPET_SOURCE")" || return 1
  block_has_line "${content:-$claude_md}" "$heading"
}

instruction_write_file() {
  local file
  file="$(instruction_file "$1")" || return 1
  if [ -L "$file" ]; then
    # GNU realpath resolves a link whose target is missing, BSD realpath fails;
    # the existence test makes the refusal the same on both.
    { [ -e "$file" ] && realpath "$file" 2>/dev/null; } || {
      echo "install-agents: $file is a dangling symlink — refusing to replace it" >&2
      return 1
    }
  else
    echo "$file"
  fi
}

same_instruction_file() {
  [ "$1" = "$2" ] || { [ -e "$1" ] && [ -e "$2" ] && [ "$1" -ef "$2" ]; }
}

# The hosts that read the real instruction file a target writes, in the fixed
# order claude, copilot, opencode, whether or not they are selected in this
# run: a single-target run must never drop another reader's appendix (#149).
# The second Claude Code folder's file is its own (#641).
instruction_readers() {
  local target="$1" file host other readers=""
  if [ "$target" = claude-config-dir ]; then
    echo claude-config-dir
    return 0
  fi
  file="$(instruction_write_file "$target" 2>/dev/null)" || { echo "$target"; return 0; }
  for host in claude copilot opencode; do
    if [ "$host" = opencode ]; then
      opencode_present || continue
      if opencode_reads_old_block "$file"; then readers="$readers $host"; continue; fi
    fi
    other="$(instruction_write_file "$host" 2>/dev/null)" || continue
    same_instruction_file "$file" "$other" && readers="$readers $host"
  done
  echo "${readers# }"
}

# The readers a one-host uninstall leaves on a file: every reader not being
# uninstalled whose host is still installed.
remaining_readers() {
  local readers="$1" host remaining=""
  for host in $readers; do
    [[ " ${TARGETS[*]} " == *" $host "* ]] && continue
    case "$host" in
      claude|copilot) command -v "$host" >/dev/null 2>&1 || continue ;;
      opencode) opencode_present || continue ;;
    esac
    remaining="$remaining $host"
  done
  echo "${remaining# }"
}

instruction_appendix() {
  case "$1" in
    claude|claude-config-dir) echo "$ROOT/docs/instructions/claude-code.md" ;;
    copilot) echo "$ROOT/docs/instructions/copilot-cli.md" ;;
    opencode) echo "$ROOT/docs/instructions/opencode.md" ;;
    *) unknown_target "$1" ;;
  esac
}

# ── the agent-inbox skill (#638) ─────────────────────────────────────────────
# One real folder per host, written beside the instruction files. A host's
# skills folder: Copilot follows an absolute COPILOT_HOME (a relative or empty
# one is ignored), OpenCode its config folder, the second Claude Code folder
# its own.
skill_target() {
  case "$1" in
    claude|copilot|opencode|claude-config-dir) return 0 ;;
    *) return 1 ;;
  esac
}

skills_dir() {
  case "$1" in
    claude) echo "$HOME/.claude/skills" ;;
    claude-config-dir) echo "$SECOND_DIR/skills" ;;
    copilot)
      case "${COPILOT_HOME:-}" in
        /*) echo "${COPILOT_HOME%/}/skills" ;;
        *) echo "$HOME/.copilot/skills" ;;
      esac
      ;;
    opencode) echo "$(opencode_config_dir)/skills" ;;
    *) unknown_target "$1" ;;
  esac
}

skill_path() {
  local dir
  dir="$(skills_dir "$1")" || return 1
  echo "$dir/agent-inbox"
}

# absent, foreign (not ours to touch), current or stale (ours, same or different bytes)
skill_state() {
  local path="$1"
  if [ ! -e "$path" ] && [ ! -L "$path" ]; then echo absent; return; fi
  if [ -L "$path" ] || [ ! -d "$path" ] || [ -L "$path/SKILL.md" ] || [ ! -f "$path/SKILL.md" ] ||
      ! grep -Fxq -- "$SKILL_MANAGED_LINE" "$path/SKILL.md" 2>/dev/null; then
    echo foreign
    return
  fi
  # Only the declared files count: a stray file (a Finder .DS_Store, an editor's
  # swap file) in the folder neither makes it stale nor is ever copied from a source.
  local file
  for file in "${SKILL_FILES[@]}"; do
    if [ -L "$path/$file" ] || [ ! -f "$path/$file" ] || ! cmp -s "$SKILL_SOURCE/$file" "$path/$file"; then
      echo stale
      return
    fi
  done
  echo current
}

# The skill path with its deepest existing folder resolved, so two targets
# whose folders are one folder through a link get one key.
skill_key() {
  local probe rest="" resolved
  probe="$(skill_path "$1")" || return 1
  while [ ! -d "$probe" ] && [ "$probe" != "$(dirname "$probe")" ]; do
    rest="/$(basename "$probe")$rest"
    probe="$(dirname "$probe")"
  done
  resolved="$(cd -P "$probe" 2>/dev/null && pwd -P)" || resolved="$probe"
  echo "${resolved%/}$rest"
}

skill_host_label() {
  case "$1" in
    claude-config-dir) echo "the second Claude Code config folder" ;;
    *) host_label "$1" ;;
  esac
}

# What each selected host's skill folder needs, decided before any change (the
# dry run too): SKILL_TARGETS, SKILL_PATHS and SKILL_ACTIONS run in step, an
# action being write, replace, remove, keep or none.
SKILL_TARGETS=()
SKILL_PATHS=()
SKILL_ACTIONS=()
plan_skills() {
  local target path state action key other other_key file checked=0 i dup
  local keys=()
  for target in "${TARGETS[@]}"; do
    skill_target "$target" || continue
    if [ "$UNINSTALL" -eq 0 ] && [ "$checked" -eq 0 ]; then
      checked=1
      for file in "${SKILL_FILES[@]}"; do
        [ -f "$SKILL_SOURCE/$file" ] || {
          echo "install-agents: the agent-inbox skill is missing from $SKILL_SOURCE; this checkout or runtime is incomplete" >&2
          return 1
        }
      done
    fi
    path="$(skill_path "$target")" || return 1
    key="$(skill_key "$target")" || return 1
    dup=0
    for ((i = 0; i < ${#keys[@]}; i++)); do
      [ "${keys[i]}" != "$key" ] || dup=1
    done
    keys+=("$key")
    action=none
    if [ "$dup" -eq 0 ]; then
      state="$(skill_state "$path")"
      if [ "$UNINSTALL" -eq 0 ]; then
        case "$state" in
          absent) action=write ;;
          stale) action=replace ;;
          foreign)
            echo "install-agents: $path is in the way of the agent-inbox skill: it is a link, a file, or a folder Agent Inbox did not write. Move it aside, then run this again." >&2
            return 1
            ;;
        esac
      else
        case "$state" in
          foreign)
            echo "$target: $path is not Agent Inbox's skill folder; leaving it in place" >&2
            action=keep
            ;;
          current|stale)
            action=remove
            for other in claude copilot opencode claude-config-dir; do
              [[ " ${TARGETS[*]} " == *" $other "* ]] && continue
              if [ "$other" = opencode ]; then opencode_present || continue; fi
              if [ "$other" = claude-config-dir ]; then [ "$SECOND_DIR_COUNT" -gt 0 ] || continue; fi
              other_key="$(skill_key "$other")" || continue
              if [ "$other_key" = "$key" ]; then
                echo "$target: $path is also $(skill_host_label "$other")'s skill folder; keeping it" >&2
                action=keep
                break
              fi
            done
            ;;
        esac
      fi
    fi
    SKILL_TARGETS+=("$target")
    SKILL_PATHS+=("$path")
    SKILL_ACTIONS+=("$action")
  done
}

# The second folder's instruction file may not be a personal one (#641): two
# targets cannot share one managed block. Every personal file counts, even
# when it is not selected. Prints the hosts whose file it is.
second_shares_personal_file() {
  local second personal target hosts=""
  second="$(instruction_write_file claude-config-dir 2>/dev/null)" || return 1
  for target in claude copilot opencode; do
    if [ "$target" = opencode ]; then opencode_present || continue; fi
    personal="$(instruction_write_file "$target" 2>/dev/null)" || continue
    same_instruction_file "$second" "$personal" || continue
    hosts="${hosts:+$hosts and }$(host_label "$target")"
  done
  [ -n "$hosts" ] || return 1
  echo "$hosts"
}

host_label() {
  case "$1" in
    claude) echo "Claude Code" ;;
    copilot) echo "Copilot CLI" ;;
    opencode) echo "OpenCode" ;;
    *) unknown_target "$1" ;;
  esac
}

# Preflight for the files the personal hosts read (#703), before any change:
# no two of the Claude and Copilot files may be hard links to one file, since
# the atomic rename would split them and leave one without a block. OpenCode's
# own file is checked with the rest of OpenCode's part, in check_opencode, and
# only when OpenCode is a target (review of #714).
preflight_personal_files() {
  local hosts=(claude copilot) i j a b real_a real_b
  if opencode_present; then
    # (#714) an instruction file that is one of opencode's config files would get Markdown written into it
    for i in "${hosts[@]}" ${SECOND_DIR:+claude-config-dir}; do
      a="$(instruction_write_file "$i" 2>/dev/null)" || continue
      opencode_config_twin "$a" || continue
      echo "install-agents: $(instruction_file "$i") is the same file as the opencode config $OPENCODE_TWIN; point one of them elsewhere, then run again" >&2
      return 1
    done
  fi
  for ((i = 0; i < ${#hosts[@]}; i++)); do
    a="$(instruction_write_file "${hosts[i]}" 2>/dev/null)" || continue
    [ -f "$a" ] || continue
    for ((j = i + 1; j < ${#hosts[@]}; j++)); do
      b="$(instruction_write_file "${hosts[j]}" 2>/dev/null)" || continue
      [ -f "$b" ] && [ "$a" -ef "$b" ] || continue
      real_a="$(realpath "$a" 2>/dev/null)" || real_a="$a"
      real_b="$(realpath "$b" 2>/dev/null)" || real_b="$b"
      [ "$real_a" != "$real_b" ] || continue
      echo "install-agents: $(instruction_file "${hosts[i]}") and $(instruction_file "${hosts[j]}") are hard links to one file — replace one with a symlink to the other, then run again" >&2
      return 1
    done
  done
}

# Whether the file is one of opencode's config files; OPENCODE_TWIN names it.
OPENCODE_TWIN=""
opencode_config_twin() {
  local b
  for b in "$(opencode_config_dir)"/{,.opencode/}opencode.json{,c}; do
    [ -e "$1" ] && [ -e "$b" ] && [ "$1" -ef "$b" ] || continue
    OPENCODE_TWIN="$b"
    return 0
  done
  return 1
}

marker_count() {
  local marker="$1" file="$2"
  [ -f "$file" ] || { echo 0; return; }
  grep -Fxc "$marker" "$file" 2>/dev/null || true
}

preflight_markers() {
  local file="$1"
  local begins ends begin_line end_line
  begins="$(marker_count "$BEGIN" "$file")"
  ends="$(marker_count "$END" "$file")"
  if [ "$begins" -eq 0 ] && [ "$ends" -eq 0 ]; then return 0; fi
  if [ "$begins" -ne 1 ] || [ "$ends" -ne 1 ]; then
    echo "install-agents: unmatched managed markers in $file — refusing to overwrite it" >&2
    return 1
  fi
  begin_line="$(grep -Fn "$BEGIN" "$file" | cut -d: -f1)"
  end_line="$(grep -Fn "$END" "$file" | cut -d: -f1)"
  if [ "$begin_line" -ge "$end_line" ]; then
    echo "install-agents: unmatched managed markers in $file — begin must precede end" >&2
    return 1
  fi
}

# Suppressing the inline asserts, in the managed block itself, that this file
# already imports docs/reporting-snippet.md. If that is false the reporting
# contract then exists NOWHERE, so the bar is high: a directive line Claude Code
# would actually resolve, reaching THIS repo's snippet. Anything short of that
# inlines — a duplicated snippet is wasteful, a missing contract is silent
# breakage.
#
# SHAPE (snippet_directives). First non-blank character `@`, with at most three
# leading spaces. Four or more spaces, or a leading tab, is a markdown indented
# code block; anything between ``` / ~~~ fences is a fenced one. Claude Code
# renders both as text and resolves nothing there — and someone documenting the
# import inside their own instructions is exactly this file's audience. Prose
# that merely names the file, and a `@…` inside a code span, start with some
# other character and never reach the token. Only the region OUTSIDE BEGIN/END
# is read, so the installer can never be fooled by its own output.
#
# TARGET (resolves_to_snippet). `~/` expands to $HOME; a relative path resolves
# against the directory of the file being scanned, which is where Claude Code
# resolves a relative import from; identity is the same-file test, so symlinks,
# `..` segments, hard links and alternate spellings all agree. A dangling path
# left behind when the checkout moved, a URL, and a different file that merely
# ends in the same name are none of them imports.
snippet_directives() {
  awk -v begin="$BEGIN" -v end="$END" '
    $0 == begin { skip = 1; next }
    $0 == end { skip = 0; next }
    skip { next }
    {
      indent = 0
      tabbed = 0
      while (indent < length($0)) {
        c = substr($0, indent + 1, 1)
        if (c == " ") { indent++; continue }
        if (c == "\t") { tabbed = 1 }
        break
      }
      if (tabbed || indent >= 4) next
      body = substr($0, indent + 1)
      head = substr(body, 1, 3)
      if (head == "```" || head == "~~~") { fenced = !fenced; next }
      if (fenced) next
      if (substr(body, 1, 1) != "@") next
      token = substr(body, 2)
      cut = index(token, " ")
      tab = index(token, "\t")
      if (tab > 0 && (cut == 0 || tab < cut)) cut = tab
      if (cut > 0) token = substr(token, 1, cut - 1)
      if (token != "") print token
    }
  ' "$1"
}

resolves_to_snippet() {
  local token="$1" base="$2" candidate
  case "$token" in
    '~/'*) candidate="$HOME/${token#\~/}" ;;
    /*) candidate="$token" ;;
    *) candidate="$base/$token" ;;
  esac
  [ -f "$candidate" ] || return 1
  [ "$candidate" -ef "$SNIPPET_SOURCE" ]
}

imports_snippet() {
  local file="$1" base token
  [ -f "$file" ] || return 1
  base="$(dirname "$file")"
  while IFS= read -r token; do
    [ -n "$token" ] || continue
    resolves_to_snippet "$token" "$base" && return 0
  done <<< "$(snippet_directives "$file")"
  return 1
}

# Import awareness is a property of the HOST, not of the file. Claude Code
# resolves `@path` imports at load time, so an inlined copy beside one is both a
# duplicate (~2,300 tokens every session) and a snapshot that goes stale on the
# next snippet edit — the exact drift the human's import exists to prevent.
# Copilot CLI has no import mechanism, so an `@path` line in its instructions is
# inert text: skipping the inline there would silently delete the reporting
# contract instead of de-duplicating it. Inlining is correct for Copilot, always.
host_resolves_imports() {
  [ "$1" = claude ] || [ "$1" = claude-config-dir ]
}

snippet_import_note() {
  cat <<'NOTE'
## Agent Inbox — reporting instructions

Not inlined here: this file already imports `docs/reporting-snippet.md` itself, so the
shared reporting contract stays live from that file. A copy in this block would be a
snapshot that goes stale the next time the snippet changes.
NOTE
}

# OpenCode's file of its own when OpenCode reads the snippet from Claude Code's
# block through its CLAUDE.md fallback (#718).
snippet_fallback_note() {
  cat <<'NOTE'
## Agent Inbox — reporting instructions

Not inlined here: OpenCode already reads the shared reporting contract from the Agent Inbox
block in `~/.claude/CLAUDE.md`, so a copy in this file would load it twice.
NOTE
}

# Only in the second folder's block, and only with --project (#641).
fixed_project_section() {
  printf '%s\n' '## This config folder reports under one project' ''
  printf '`%s` is the correct Agent Inbox project for every session of this Claude Code config folder, in any folder or repository. `whoami` shows it with `project_fixed: true`. Any general rule to register the canonical repository name does not apply here: do not call `register` to change the project, and never archive, move or recreate anything to change it.\n' "$FIXED_PROJECT"
  printf '%s\n' '' 'Every session of this config folder shares that one project, so its boards and its `pending()` queue are shared too. Start every board title with your `repo` as `whoami` reports it, or with the folder name when `repo` is null (for example `owner/name: Email draft review`). Upsert, advance or archive only boards whose title starts with that prefix. In `pending()`, act on and resolve only what your own session raised; leave everything else untouched, because it belongs to another session.'
}

build_block() {
  local target="$1" output="$2" omit_snippet="$3" readers="${4:-$1}" reader first=1
  {
    echo "$BEGIN" || return 1
    if [ "$omit_snippet" -eq 1 ]; then
      snippet_import_note || return 1
    elif [ "$omit_snippet" -eq 2 ]; then
      snippet_fallback_note || return 1
    else
      sed '1s/^# /## /' "$SNIPPET_SOURCE" || return 1
    fi
    echo || return 1
    for reader in $readers; do
      if [ "$first" -eq 0 ]; then echo || return 1; fi
      first=0
      cat "$(instruction_appendix "$reader")" || return 1
    done
    if [ "$target" = claude-config-dir ] && [ "$PROJECT_GIVEN" -eq 1 ]; then
      echo || return 1
      fixed_project_section || return 1
    fi
    echo "$END" || return 1
  } > "$output"
}

render_file() {
  local file="$1" block="$2" output="$3" remove="$4"
  local begins
  begins="$(marker_count "$BEGIN" "$file")"
  if [ "$begins" -eq 1 ]; then
    awk -v begin="$BEGIN" -v end="$END" -v block="$block" -v remove="$remove" '
      $0 == begin {
        if (remove != "1") {
          while ((read = getline line < block) > 0) print line
          if (read < 0) exit 2
        }
        skip = 1
        next
      }
      $0 == end { skip = 0; next }
      !skip { print }
    ' "$file" > "$output" || return 1
    return 0
  fi
  if [ "$remove" -eq 1 ]; then
    if [ -f "$file" ]; then cp "$file" "$output" || return 1; else : > "$output" || return 1; fi
    return
  fi
  if [ -f "$file" ]; then
    local last
    cat "$file" > "$output" || return 1
    last="$(tail -c 1 "$file")" || return 1
    if [ -s "$file" ] && [ -n "$last" ]; then echo >> "$output" || return 1; fi
  else
    : > "$output" || return 1
  fi
  cat "$block" >> "$output" || return 1
}

print_command() {
  printf '  '
  printf '%q ' "$@"
  printf '\n'
}

mcp_commands() {
  local target="$1" operation="$2"
  case "$target:$operation" in
    claude:get) MCP_CMD=(claude mcp get agent-inbox) ;;
    claude:add) MCP_CMD=(claude mcp add --scope user agent-inbox -- "$NODE" "$ENTRY") ;;
    claude:remove) MCP_CMD=(claude mcp remove --scope user agent-inbox) ;;
    copilot:get) MCP_CMD=(copilot mcp get agent-inbox --json) ;;
    copilot:add) MCP_CMD=(copilot mcp add agent-inbox -- "$NODE" "$ENTRY") ;;
    copilot:remove) MCP_CMD=(copilot mcp remove agent-inbox) ;;
    # #641: `env` execs claude, so the isolated runner, its timeout and its
    # process-group kill all still reach the CLI; only this folder is touched.
    claude-config-dir:get) MCP_CMD=(env "CLAUDE_CONFIG_DIR=$SECOND_DIR" claude mcp get agent-inbox) ;;
    claude-config-dir:add)
      MCP_CMD=(env "CLAUDE_CONFIG_DIR=$SECOND_DIR" claude mcp add --scope user agent-inbox -- "$NODE" "$ENTRY")
      if [ "$PROJECT_GIVEN" -eq 1 ]; then MCP_CMD+=(--project "$FIXED_PROJECT"); fi
      ;;
    claude-config-dir:remove) MCP_CMD=(env "CLAUDE_CONFIG_DIR=$SECOND_DIR" claude mcp remove --scope user agent-inbox) ;;
    *) MCP_CMD=(false); unknown_target "$target" ;;
  esac
}

# Status 0: the host shows a user-scoped registration. 124: its `mcp get` did
# not answer within the bound, so the caller decides some other way. Anything
# else: no registration shown, or the check failed.
has_user_registration() {
  local target="$1" output status
  mcp_commands "$target" get || return 1
  host_cli_run "$target" get --stdout > "$WORK/host-get.out"
  status=$?
  output="$(< "$WORK/host-get.out")"
  [ "$status" -ne "$ISOLATED_TIMEOUT_STATUS" ] || return "$ISOLATED_TIMEOUT_STATUS"
  [ "$status" -eq 0 ] || return 1
  case "$target" in
    claude|claude-config-dir) printf '%s\n' "$output" | grep -Fq 'Scope: User config' ;;
    copilot) printf '%s\n' "$output" | grep -Eq '"source"[[:space:]]*:[[:space:]]*"user"' ;;
    *) unknown_target "$target" ;;
  esac
}

registration_config_file() {
  case "$1" in
    claude) echo "$HOME/.claude.json" ;;
    copilot) echo "$HOME/.copilot/mcp-config.json" ;;
    claude-config-dir) echo "$SECOND_DIR/.claude.json" ;;
    opencode) echo "$WORK/opencode.snapshot" ;;
    *) unknown_target "$1" ;;
  esac
}

# second_registration_project_status: scripts/claude-config-dir.sh (#641).

# The refusal for a second-folder registration that is not fixed to the
# project: it names the narrow remedy and never a config value.
second_registration_refusal() {
  local code="$1"
  case "$code" in
    14) echo "install-agents: the registration in $SECOND_DIR is fixed to a project; pass --project <name> again, or uninstall the second folder first with \`--apply --uninstall --target claude-config-dir --claude-config-dir $SECOND_DIR\`" >&2 ;;
    11) echo "install-agents: the registration in $SECOND_DIR is not fixed to the project $FIXED_PROJECT; remove it with \`--apply --uninstall --target claude-config-dir --claude-config-dir $SECOND_DIR\`, then apply again" >&2 ;;
    12) echo "install-agents: could not read $SECOND_DIR/.claude.json (the file cannot be read)" >&2 ;;
    13) echo "install-agents: could not read $SECOND_DIR/.claude.json (it is not valid JSON)" >&2 ;;
    *) echo "install-agents: could not read $SECOND_DIR/.claude.json (the check failed)" >&2 ;;
  esac
}

# When the host's `mcp get` does not answer in time, the host's own config file
# decides instead, and one line says so (#691, #640). If the file cannot decide
# either, this fails and says which command it was waiting on.
user_registration_state() {
  local target="$1" config status command_text limit_text
  REGISTRATION_STATE=""
  has_user_registration "$target"
  status=$?
  if [ "$status" -eq 0 ]; then
    REGISTRATION_STATE=present
    return 0
  fi
  config="$(registration_config_file "$target")" || return 1
  [ "$status" -eq "$ISOLATED_TIMEOUT_STATUS" ] || { config_registration_state "$target"; return; }
  command_text="$(host_cli_text "$target" get)"
  limit_text="$(host_cli_limit_text)"
  echo "install-agents: \`$command_text\` did not answer within $limit_text; reading $(shown_path "$config") instead" >&2
  config_registration_state "$target" && return 0
  echo "install-agents: \`$command_text\` did not answer within $limit_text, and $(shown_path "$config") could not be read to decide instead" >&2
  host_cli_hang_hint "$target"
  return 1
}

# The host's own config file alone decides REGISTRATION_STATE; no host CLI runs.
config_registration_state() {
  local target="$1" config code read_config
  REGISTRATION_STATE=""
  config="$(registration_config_file "$target")" || return 1
  if [ ! -e "$config" ] && [ ! -L "$config" ]; then
    REGISTRATION_STATE=absent
    return 0
  fi
  [ -n "$JSON_NODE" ] || return 1
  read_config='
    const fs = require("node:fs")
    const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    process.exit(parsed.mcpServers && parsed.mcpServers["agent-inbox"] ? 10 : 0)
  '
  # A local read that starts no host CLI, so an interrupted rollback runs it
  # directly rather than under its deadline (see INTERRUPT_BUDGET_MS). A repeat
  # signal that stops it leaves the state undecided, which is reported.
  if [ "$ROLLBACK_INTERRUPTED" -eq 1 ]; then
    "$JSON_NODE" -e "$read_config" "$config" >/dev/null 2>&1
  else
    run_node_step -- "$JSON_NODE" -e "$read_config" "$config" >/dev/null 2>&1
  fi
  code=$?
  case "$code" in
    0) REGISTRATION_STATE=absent ;;
    10) REGISTRATION_STATE=present ;;
    *) return 1 ;;
  esac
}

release_registration_status() {
  local target="$1" config="${2:-}" output host_args=()
  [ -n "$config" ] || config="$(registration_config_file "$target")"
  [ "$target" != opencode ] || host_args=(--host opencode)
  output="$("$SOURCE_NODE" "$CONFIG_HELPER" registration \
    --file "$config" --runtime-root "$RUNTIME_ROOT" --server agent-inbox ${host_args[@]+"${host_args[@]}"} 2>/dev/null)" || {
    echo unknown
    return
  }
  printf '%s' "$output" | "$SOURCE_NODE" -e '
    let text = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk) => { text += chunk })
    process.stdin.on("end", () => {
      try {
        const status = JSON.parse(text).status
        process.stdout.write(typeof status === "string" ? status : "unknown")
      } catch { process.stdout.write("unknown") }
    })
  '
}

NEWLY_ADDED=""
NEEDS_RESTORE=""
capture_registration_config() {
  local target="$1" config
  config="$(registration_config_file "$target")" || return 1
  if [ -z "$JSON_NODE" ] || [ ! -f "$config" ]; then
    echo "install-agents: cannot safely snapshot the $target user MCP configuration at $config" >&2
    return 1
  fi
  if ! "$JSON_NODE" -e '
    const fs = require("node:fs")
    const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    if (!parsed.mcpServers || !parsed.mcpServers["agent-inbox"]) process.exit(1)
  ' "$config" >/dev/null 2>&1; then
    echo "install-agents: $config does not contain a readable agent-inbox registration" >&2
    return 1
  fi
  cp -p "$config" "$WORK/$target.mcp-config" || {
    echo "install-agents: could not snapshot $config" >&2
    return 1
  }
  printf '%s\n' "$config" > "$WORK/$target.mcp-config-path"
}

restore_registration_config() {
  local target="$1" config destination restore
  config="$(< "$WORK/$target.mcp-config-path")"
  if [ -L "$config" ]; then
    destination="$(realpath "$config" 2>/dev/null)" || return 1
  else
    destination="$config"
  fi
  restore="$(mktemp "$(dirname "$destination")/.agent-inbox-mcp.XXXXXX")" || return 1
  if cp -p "$WORK/$target.mcp-config" "$restore" && mv "$restore" "$destination"; then return 0; fi
  rm -f "$restore"
  return 1
}

# Runs opencode-config.mjs: its stdout is its answer, and anything it writes to
# stderr is a refusal in fixed words and paths, never a byte of a config file.
opencode_config() {
  "$OPENCODE_NODE" "$OPENCODE_HELPER" "$@"
}

# OpenCode's step is the last of the transaction (#714): its publish IS the commit, so the
# installer never undoes this file. Everything is checked here, against the bytes the helper
# will edit: a copy is taken (or the absence noted), the ACL and ownership are read for it, and
# the helper refuses a file that no longer matches it. A refusal writes nothing to the config and
# the caller rolls the other hosts back. OPENCODE_DONE is reported once the transaction is over.
OPENCODE_DONE=""
# What the helper said after a successful publish, such as a temporary file it could not remove. It is
# printed only once the transaction is over: a write to a closed pipe before then would roll the other
# hosts back while the config stays published.
OPENCODE_WARNING=""
opencode_warn() {
  [ -z "$1" ] || OPENCODE_WARNING="install-agents: $1"
}
# The instructions list alone (#718), when the entry stays as it is.
opencode_edit_instructions() {
  local err
  opencode_refuse_acl || { echo "install-agents: $OPENCODE_REFUSAL" >&2; return 1; }
  err="$(opencode_config instructions --file "$OPENCODE_FILE" "$@" 2>&1)" && { opencode_warn "$err"; return 0; }
  echo "install-agents: could not change the opencode instructions list (${err:-the edit failed}); rolling back the other hosts" >&2
  return 1
}

# The instructions entry (#718) goes with the registration: listed while
# OpenCode's rules are in the file of their own, dropped on uninstall and once an
# AGENTS.md holds them, so OpenCode never reads them twice. It is changed in the
# same publish as the entry, or alone when the entry stays as it is.
register_opencode() {
  local code err state=absent listed=0 ownership expect=(--expect-absent) owned instruction=() change=0 note=""
  owned="$(opencode_owned_file)"
  if [ -e "$OPENCODE_FILE" ] || [ -L "$OPENCODE_FILE" ]; then
    cp -p "$OPENCODE_FILE" "$WORK/opencode.snapshot" || { echo "install-agents: could not copy $OPENCODE_FILE" >&2; return 1; }
    expect=(--expect "$WORK/opencode.snapshot")
    err="$(opencode_config state --file "$WORK/opencode.snapshot" ${OPENCODE_STATE_ARGS[@]+"${OPENCODE_STATE_ARGS[@]}"} 2>&1)"
    code=$?
    case "$code" in
      0) ;;
      10) state=present ;;
      *)
        echo "install-agents: could not determine whether opencode has an agent-inbox registration (${err:-the check failed}); refusing to change it" >&2
        return 1
        ;;
    esac
    err="$(opencode_config listed --file "$WORK/opencode.snapshot" --path "$owned" 2>&1)"
    code=$?
    case "$code" in
      0) ;;
      10) listed=1 ;;
      *)
        echo "install-agents: could not read the opencode instructions list (${err:-the check failed}); refusing to change it" >&2
        return 1
        ;;
    esac
  fi
  if [ "$UNINSTALL" -eq 0 ] && ! opencode_has_agents; then
    instruction=(--add-instruction "$owned")
    [ "$listed" -eq 1 ] || { change=1; note="opencode: listed $owned in the instructions of $OPENCODE_FILE"; }
  else
    instruction=(--drop-instruction "$owned")
    [ "$listed" -eq 0 ] || { change=1; note="opencode: removed $owned from the instructions of $OPENCODE_FILE"; }
  fi
  if [ "$state" = present ]; then
    if [ "$RUNTIME_MODE" -eq 1 ]; then
      ownership="$(release_registration_status opencode)"
      if [ "$ownership" != owned ]; then
        echo "install-agents: refusing to replace or remove the opencode registration because it is $ownership, not an exact manifest-owned release runtime" >&2
        return 1
      fi
    elif [ "$UNINSTALL" -eq 0 ] && [ "$FORCE" -eq 0 ]; then
      OPENCODE_DONE="opencode: agent-inbox MCP is already registered (use --force to replace it)${note:+
$note}"
      [ "$change" -eq 0 ] || opencode_edit_instructions "${instruction[@]}" "${expect[@]}"
      return
    fi
  elif [ "$UNINSTALL" -eq 1 ]; then
    OPENCODE_DONE="opencode: no user-scoped agent-inbox MCP registration found${note:+
$note}"
    [ "$change" -eq 0 ] || opencode_edit_instructions "${instruction[@]}" "${expect[@]}"
    return
  fi
  # the last check before the helper, so that nothing slower runs between it and the edit
  opencode_refuse_acl || { echo "install-agents: $OPENCODE_REFUSAL" >&2; return 1; }
  if [ "$UNINSTALL" -eq 1 ]; then
    OPENCODE_DONE="opencode: removed existing agent-inbox MCP registration${note:+
$note}"
    err="$(opencode_config remove --file "$OPENCODE_FILE" "${instruction[@]}" "${expect[@]}" 2>&1)" && { opencode_warn "$err"; return 0; }
  else
    OPENCODE_DONE="opencode: registered agent-inbox MCP with $NODE"
    [ "$state" = absent ] || OPENCODE_DONE="opencode: replaced existing agent-inbox MCP registration
$OPENCODE_DONE"
    OPENCODE_DONE="$OPENCODE_DONE${note:+
$note}"
    err="$(opencode_config set --file "$OPENCODE_FILE" --node "$NODE" --entry "$ENTRY" "${instruction[@]}" "${expect[@]}" 2>&1)" && { opencode_warn "$err"; return 0; }
  fi
  echo "install-agents: could not change the opencode MCP registration (${err:-the edit failed}); rolling back the other hosts" >&2
  return 1
}

# The reason an isolated rollback step failed, for its warning: empty unless it ran out of time.
rollback_step_reason() {
  local what="$1" status="$2" limit="$3"
  [ "$status" -eq "$ISOLATED_TIMEOUT_STATUS" ] || return 0
  if [ "$limit" -eq 0 ]; then
    echo ": the interrupted rollback had no time left for its $what"
  elif [ "$ROLLBACK_INTERRUPTED" -eq 1 ]; then
    echo ": its $what did not finish in the time an interrupted rollback allows"
  else
    echo ": its $what did not finish within $limit ms"
  fi
}

# Replaced registrations come back first, from their snapshots and with no
# host CLI (#752), so a host CLI that hangs on every command cannot keep them
# from being restored before Setup's force kill.
rollback_mcp_changes() {
  local target status limit reason
  for target in $NEEDS_RESTORE; do
    if restore_registration_config "$target"; then
      echo "$target: restored exact MCP configuration after failed install" >&2
    else
      ROLLBACK_INCOMPLETE=1
      : > "$WORK/$target.preserve-mcp-snapshot"
      echo "install-agents: warning: could not restore $target MCP registration; recovery snapshot retained at $WORK/$target.mcp-config" >&2
    fi
  done
  for target in $NEWLY_ADDED; do
    mcp_commands "$target" remove || { ROLLBACK_INCOMPLETE=1; continue; }
    isolated -- "${MCP_CMD[@]}" >/dev/null 2>&1
    status=$?
    limit="$STEP_LIMIT_MS"
    if [ "$status" -eq 0 ]; then
      echo "$target: rolled back MCP registration from failed install" >&2
      continue
    fi
    # A host refuses to remove a server it never registered, as after an add
    # that failed outright: that leaves nothing to undo. Anything else,
    # including a check that failed or ran out of time, is reported. In an
    # interrupted rollback the host is not asked again: its config file decides.
    if [ "$ROLLBACK_INTERRUPTED" -eq 1 ]; then
      config_registration_state "$target"
    else
      user_registration_state "$target"
    fi && [ "$REGISTRATION_STATE" = absent ] && continue
    ROLLBACK_INCOMPLETE=1
    reason="$(rollback_step_reason "mcp remove" "$status" "$limit")"
    echo "install-agents: warning: could not roll back $target MCP registration$reason" >&2
  done
  rollback_runtime
}

RUNTIME_ROOT="${AGENT_INBOX_RUNTIME_ROOT:-$HOME/.agent-inbox/runtime}"
RUNTIME_ID=""
RUNTIME_PATH=""
RUNTIME_INSTALLED_THIS_RUN=0
RUNTIME_MANIFEST_DIGEST=""
PAYLOAD_HELPER=""
CONFIG_HELPER=""
SOURCE_NODE=""
ISOLATE_HELPER=""
ISOLATE_NODE=""

# The Node steps of a rollback (a host CLI's `mcp remove` or `mcp get`, and
# the runtime reference check and prune), and the host CLI calls of an apply,
# run through run-isolated.mjs. It
# starts each one in a session of its own, where no repeat signal sent to
# this installer's process group reaches it, and stops it after
# ROLLBACK_STEP_TIMEOUT_MS (less once a signal started the rollback, see
# INTERRUPT_BUDGET_MS), a bound that holds even if this installer is
# killed outright. The step gets none of this shell's output, only the setup
# lock (fd 9), which stays held until the step has ended.
ROLLBACK_ISOLATION=0
ISOLATED_TIMEOUT_STATUS=124
# runtime-payload.mjs prune kept the runtime: a running driver pinned it (#412)
PRUNE_KEPT_STATUS=4
ROLLBACK_STEP_TIMEOUT_MS="${AGENT_INBOX_ROLLBACK_STEP_TIMEOUT_MS:-30000}"
case "$ROLLBACK_STEP_TIMEOUT_MS" in
  ''|*[!0-9]*|0*|??????????*) ROLLBACK_STEP_TIMEOUT_MS=30000 ;;
esac
# A rollback that a signal started (#752) has to end before Setup's force kill,
# SIGKILL 10 s after its SIGTERM (FORCE_KILL_MS in electron/setup-process.cjs):
# killed partway, it never deletes its snapshots. Replaced registrations,
# instruction files and the meshctl shim are put back first, from files and with
# no Node or host CLI; then each isolated step (removing a newly added host and
# the runtime steps) gets at most INTERRUPT_STEP_TIMEOUT_MS and never runs past
# INTERRUPT_DEADLINE_MS, at most INTERRUPT_BUDGET_MS after the signal (counted
# from `date +%s`, whole seconds rounded down, so it is never later). run-isolated
# gets the deadline itself and reads its own clock, so a step's bound ends on
# time, and it sends SIGKILL INTERRUPT_KILL_GRACE_MS after SIGTERM. A step with
# no time left is not started, and is reported like one that timed out. A new
# host whose remove failed is decided by its config file, read directly: a
# local read that runs no host CLI, so it is not held to the deadline. The worst
# case, every host CLI hanging and ignoring SIGTERM, from the signal: the trap
# starts within 0.1 s; the deadline comes at most 6 s later; then 1 s before
# SIGKILL and run-isolated's 1 s for a held pipe; 0.5 s for the last config read
# on a loaded machine, and 0.1 s to tidy up. That is 0.1 + 6 + 1 + 1 + 0.5 + 0.1
# = 8.7 s, inside the 10 s. 2 s is about twice what a healthy `claude mcp remove`
# takes, so a cancel while three healthy hosts are being added still removes all
# three.
INTERRUPT_STEP_TIMEOUT_MS=2000
INTERRUPT_BUDGET_MS=6000
INTERRUPT_KILL_GRACE_MS=1000
ROLLBACK_INTERRUPTED=0
INTERRUPT_DEADLINE_MS=""
# The bound of the latest isolated step, set by step_limit; 0 means it was not started.
STEP_LIMIT_MS="$ROLLBACK_STEP_TIMEOUT_MS"
# A repeat signal can still land while the helper's own Node is starting:
# Node resets the signals this shell ignores before the helper can ignore
# them itself. The helper then dies with 128 + that signal before it has
# started anything, so the step simply runs again, up to three times in all.
# A command that ran and was then killed by one of those signals ends the
# helper with the same status, so the helper creates a start marker once it
# ignores them, before it starts anything: a step that ended this way and
# left the marker is reported like any other failure, never run again.
ISOLATE_RESTART_STATUSES=""
for isolate_signal in HUP INT QUIT ALRM TERM XCPU; do
  ISOLATE_RESTART_STATUSES="$ISOLATE_RESTART_STATUSES $((128 + $(kill -l "$isolate_signal")))"
done

# Whole seconds since the epoch, in milliseconds: bash 3.2 has no finer clock.
epoch_ms() {
  local now
  now="$(date +%s 2>/dev/null)"
  case "$now" in
    ''|*[!0-9]*) return 1 ;;
  esac
  echo "$((now * 1000))"
}

# Sets STEP_LIMIT_MS for the next isolated step (see INTERRUPT_BUDGET_MS).
step_limit() {
  local now remaining
  STEP_LIMIT_MS="$ROLLBACK_STEP_TIMEOUT_MS"
  [ "$ROLLBACK_INTERRUPTED" -eq 1 ] || return 0
  [ "$STEP_LIMIT_MS" -le "$INTERRUPT_STEP_TIMEOUT_MS" ] || STEP_LIMIT_MS="$INTERRUPT_STEP_TIMEOUT_MS"
  [ -n "$INTERRUPT_DEADLINE_MS" ] || return 0
  now="$(epoch_ms)" || return 0
  remaining=$((INTERRUPT_DEADLINE_MS - now))
  [ "$remaining" -gt 0 ] || remaining=0
  [ "$STEP_LIMIT_MS" -le "$remaining" ] || STEP_LIMIT_MS="$remaining"
}

# Usage: isolated [--stdout] -- <command> [args...]. With --stdout, the
# command's stdout is relayed to this function's; otherwise it is discarded.
# A step with no time left (STEP_LIMIT_MS 0) is not started and returns 124.
isolated() {
  local attempt=1 status started="$WORK/isolated-step.started" bound
  while :; do
    rm -f "$started"
    step_limit
    if [ "$STEP_LIMIT_MS" -eq 0 ]; then
      status="$ISOLATED_TIMEOUT_STATUS"
      break
    fi
    bound=(--timeout-ms "$STEP_LIMIT_MS")
    if [ "$ROLLBACK_INTERRUPTED" -eq 1 ] && [ -n "$INTERRUPT_DEADLINE_MS" ]; then
      bound+=(--deadline-ms "$INTERRUPT_DEADLINE_MS" --kill-grace-ms "$INTERRUPT_KILL_GRACE_MS")
    fi
    if [ "$_AGENT_INBOX_SETUP_LOCK_HELD" -eq 1 ]; then
      "$ISOLATE_NODE" "$ISOLATE_HELPER" "${bound[@]}" \
        --started-file "$started" --lease-fd 9 "$@" 3>&-
    else
      "$ISOLATE_NODE" "$ISOLATE_HELPER" "${bound[@]}" \
        --started-file "$started" "$@" 3>&-
    fi
    status=$?
    case " $ISOLATE_RESTART_STATUSES " in
      *" $status "*) ;;
      *) break ;;
    esac
    [ ! -e "$started" ] || break
    [ "$attempt" -lt 3 ] || break
    attempt=$((attempt + 1))
  done
  rm -f "$started"
  return "$status"
}

# A Node step the forward path shares runs directly until a rollback begins,
# and isolated from then on. Usage: run_node_step [--stdout] -- <command>...
run_node_step() {
  if [ "$ROLLBACK_ISOLATION" -eq 1 ]; then
    isolated "$@"
    return
  fi
  if [ "$1" = --stdout ]; then shift; fi
  shift
  "$@"
}

# The host CLI calls of an apply (`mcp get`, `mcp add`, `mcp remove`) run
# through isolated too, with the bound a rollback step has (#691, #640): a host
# CLI that hangs at launch, as one waiting on a macOS approval prompt does,
# fails the step instead of stalling the install and its lock. One line says
# what is being waited on once it takes a few seconds. 30 s is thirty times
# what a healthy `claude mcp get` takes (about one second), and a hung CLI
# costs the install that long once per call.
# The caller sets MCP_CMD with mcp_commands. Usage: host_cli_run <target>
# <operation> [--stdout] [--stderr]. Status 124 is a timeout, and the caller
# words it (host_cli_text, host_cli_limit_text); run-isolated says nothing.
# The step runs in the background and this shell waits for it, because a
# trapped signal ends a wait at once but not a foreground command: Setup
# force-kills the installer 10 s after a cancel, and the rollback must be done
# by then. interrupt_install stops the step first (stop_host_step), through a
# file its guard watches, so no host CLI is still writing while it restores.
# HOST_STEP_RUNNING is set before the step starts, so a signal that lands before
# its pid is known still stops it and waits for it.
HOST_STEP_RUNNING=0
host_cli_run() {
  local target="$1" operation="$2" notice_ms status
  shift 2
  if [ -z "$ISOLATE_NODE" ]; then
    echo "install-agents: no Node binary found — set AGENT_INBOX_NODE; it is needed to time-limit \`$(host_cli_text "$target" "$operation")\`" >&2
    return 127
  fi
  notice_ms=$((ROLLBACK_STEP_TIMEOUT_MS / 3))
  [ "$notice_ms" -le 5000 ] || notice_ms=5000
  [ "$notice_ms" -ge 1 ] || notice_ms=1
  rm -f "$WORK/host-step.stop"
  # The step's own isolated sets the same bound; this copy words the messages.
  step_limit
  HOST_STEP_RUNNING=1
  (
    trap '' "${INTERRUPT_SIGNALS[@]}"
    isolated ${1+"$@"} --quiet --notice-after-ms "$notice_ms" --stop-file "$WORK/host-step.stop" \
      --notice "install-agents: still waiting for \`$(host_cli_text "$target" "$operation")\`; it is stopped after $(host_cli_limit_text)" \
      -- "${MCP_CMD[@]}"
  ) &
  wait "$!"
  status=$?
  HOST_STEP_RUNNING=0
  return "$status"
}

# The host step is this shell's only background job, so a bare wait waits for it.
stop_host_step() {
  [ "$HOST_STEP_RUNNING" -eq 1 ] || return 0
  : > "$WORK/host-step.stop"
  wait 2>/dev/null
  HOST_STEP_RUNNING=0
}

host_cli_text() {
  echo "$(target_cli "$1") mcp $2 agent-inbox"
}

host_cli_limit_text() {
  if [ $((STEP_LIMIT_MS % 1000)) -eq 0 ]; then
    echo "$((STEP_LIMIT_MS / 1000)) s"
  else
    echo "$STEP_LIMIT_MS ms"
  fi
}

# What a hung host CLI is usually waiting on, said after the step stops.
host_cli_hang_hint() {
  echo "install-agents: if macOS asked whether to allow $(target_cli "$1") to open, approve it, then run this again" >&2
}

# The reason a failed forward host call stops the host's step: empty unless it ran out of time.
host_cli_timeout_reason() {
  local target="$1" operation="$2" status="$3"
  [ "$status" -eq "$ISOLATED_TIMEOUT_STATUS" ] || return 0
  printf ' (`%s` did not finish within %s)' "$(host_cli_text "$target" "$operation")" "$(host_cli_limit_text)"
}

runtime_manifest_value() {
  "$SOURCE_NODE" -e '
    const fs = require("node:fs")
    const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))[process.argv[2]]
    if (typeof value !== "string" || !value) process.exit(1)
    process.stdout.write(value)
  ' "$RUNTIME_SOURCE/runtime-manifest.json" "$1"
}

if [ "$RUNTIME_MODE" -eq 1 ]; then
  RUNTIME_SOURCE="$(realpath "$RUNTIME_SOURCE" 2>/dev/null)" || {
    echo "install-agents: runtime payload cannot be resolved: $RUNTIME_SOURCE" >&2
    exit 1
  }
  SOURCE_NODE="$RUNTIME_SOURCE/bin/node"
  PAYLOAD_HELPER="$RUNTIME_SOURCE/scripts/runtime-payload.mjs"
  CONFIG_HELPER="$RUNTIME_SOURCE/scripts/runtime-config.mjs"
  ISOLATE_HELPER="$RUNTIME_SOURCE/scripts/run-isolated.mjs"
  ISOLATE_NODE="$SOURCE_NODE"
  [ -x "$SOURCE_NODE" ] || { echo "install-agents: runtime payload Node is missing: $SOURCE_NODE" >&2; exit 1; }
  [ -f "$PAYLOAD_HELPER" ] || { echo "install-agents: runtime payload helper is missing: $PAYLOAD_HELPER" >&2; exit 1; }
  [ -f "$CONFIG_HELPER" ] || { echo "install-agents: runtime config helper is missing: $CONFIG_HELPER" >&2; exit 1; }
  [ -f "$ISOLATE_HELPER" ] || { echo "install-agents: runtime rollback helper is missing: $ISOLATE_HELPER" >&2; exit 1; }
  [ -f "$RUNTIME_SOURCE/runtime-manifest.json" ] || {
    echo "install-agents: runtime manifest is missing from $RUNTIME_SOURCE" >&2
    exit 1
  }
  RUNTIME_MANIFEST_DIGEST="$("$SOURCE_NODE" -e '
    const fs = require("node:fs"), crypto = require("node:crypto")
    process.stdout.write(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))
  ' "$RUNTIME_SOURCE/runtime-manifest.json")" || exit 1
  if [ -n "$RUNTIME_DIGEST" ]; then
    expected_digest="${RUNTIME_DIGEST#sha256:}"
    case "$expected_digest" in
      *[!0-9a-fA-F]*|'') echo "install-agents: --runtime-digest must be sha256:<64 hex>" >&2; exit 2 ;;
    esac
    [ "${#expected_digest}" -eq 64 ] || {
      echo "install-agents: --runtime-digest must be sha256:<64 hex>" >&2
      exit 2
    }
    [ "$RUNTIME_MANIFEST_DIGEST" = "$(printf '%s' "$expected_digest" | tr 'A-F' 'a-f')" ] || {
      echo "install-agents: runtime manifest digest mismatch" >&2
      exit 1
    }
  fi
  "$SOURCE_NODE" "$PAYLOAD_HELPER" verify \
    --root "$RUNTIME_SOURCE" --product agent-inbox-runtime >/dev/null || exit 1
  RUNTIME_ID="$(runtime_manifest_value runtimeId)" || {
    echo "install-agents: runtime manifest has no runtimeId" >&2
    exit 1
  }
  RUNTIME_PATH="$RUNTIME_ROOT/$RUNTIME_ID"
  NODE="$RUNTIME_PATH/bin/node"
  ENTRY="$RUNTIME_PATH/dist/mcp-server.js"
  SELFTEST="$RUNTIME_PATH/dist/hook-cli.js"
  JSON_NODE="$SOURCE_NODE"
  SOURCE_MAJOR="$("$SOURCE_NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
  [ "$SOURCE_MAJOR" = 24 ] || {
    echo "install-agents: packaged runtime requires Node 24; payload reports major ${SOURCE_MAJOR:-unknown}" >&2
    exit 1
  }
  if [ "$UNINSTALL" -eq 0 ] && [ "$APPLY" -eq 1 ] &&
      ! "$SOURCE_NODE" "$RUNTIME_SOURCE/dist/hook-cli.js" selftest >/dev/null 2>&1; then
    echo "install-agents: packaged runtime selftest failed before installation" >&2
    exit 1
  fi
else
  ENTRY="${AGENT_INBOX_MCP_ENTRY:-$ROOT/dist/mcp-server.js}"
  SELFTEST="${AGENT_INBOX_SELFTEST_ENTRY:-$ROOT/dist/hook-cli.js}"
  JSON_NODE="$(resolve_node)"
  ISOLATE_HELPER="$SCRIPT_DIR/run-isolated.mjs"
  ISOLATE_NODE="$JSON_NODE"
  NODE=""
  if [ "$APPLY" -eq 1 ] && [ ! -f "$ISOLATE_HELPER" ]; then
    echo "install-agents: rollback helper is missing: $ISOLATE_HELPER" >&2
    exit 1
  fi
  if [ "$UNINSTALL" -eq 0 ]; then
    NODE="$JSON_NODE"
    [ -n "$NODE" ] || { echo "install-agents: no Node binary found — set AGENT_INBOX_NODE" >&2; exit 1; }
    NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
    [ "$NODE_MAJOR" = 24 ] || { echo "install-agents: Node 24 is required; resolved '$(shown_path "$NODE")' reports major ${NODE_MAJOR:-unknown}" >&2; exit 1; }
    [ -f "$ENTRY" ] || { echo "install-agents: $(shown_path "$ENTRY") is missing — run 'npm run build' first" >&2; exit 1; }
    [ -f "$SELFTEST" ] || { echo "install-agents: $(shown_path "$SELFTEST") is missing — run 'npm run build' first" >&2; exit 1; }
    if [ "$APPLY" -eq 1 ] && ! "$NODE" "$SELFTEST" selftest >/dev/null 2>&1; then
      echo "install-agents: Node selftest failed; use Node 24 or set AGENT_INBOX_NODE" >&2
      exit 1
    fi
  fi
fi

# Uninstall refuses while an agent-inbox-driver runs from a runtime here
# (#412): it names each one and how to stop it, and changes nothing. A pin
# whose driver is gone does not count; pins that cannot be checked refuse.
if [ "$RUNTIME_MODE" -eq 1 ] && [ "$UNINSTALL" -eq 1 ]; then
  driver_pins="$("$SOURCE_NODE" "$CONFIG_HELPER" pins --runtime-root "$RUNTIME_ROOT" </dev/null 2>/dev/null)" || driver_pins=""
  driver_refusal="$("$SOURCE_NODE" -e '
    let result
    try { result = JSON.parse(process.argv[1]) } catch { result = { status: "unknown", reason: "the pins could not be read" } }
    const root = process.argv[2]
    if (result.status !== "ok") {
      process.stdout.write(`could not check whether an agent-inbox-driver is running (${String(result.reason ?? "unknown").replace(/[\r\n]+/g, " ")})`)
    } else if (result.live.length > 0) {
      process.stdout.write(result.live.map(({ runtimeId, launchId, pid }) =>
        `an agent-inbox-driver is running from ${runtimeId} (launch ${launchId}, pid ${pid}); stop it with: ${root}/${runtimeId}/bin/node ${root}/${runtimeId}/dist/driver-cli.js stop ${launchId}`).join("\n"))
    }
  ' "$driver_pins" "$RUNTIME_ROOT")" || driver_refusal="could not check whether an agent-inbox-driver is running"
  if [ -n "$driver_refusal" ]; then
    while IFS= read -r line; do echo "install-agents: refusing to uninstall: $line" >&2; done <<EOF
$driver_refusal
EOF
    echo "install-agents: nothing was changed" >&2
    exit 1
  fi
fi

verify_expected_runtime() {
  [ "$RUNTIME_MODE" -eq 1 ] || return 1
  [ -d "$RUNTIME_PATH" ] && [ ! -L "$RUNTIME_PATH" ] || return 1
  "$SOURCE_NODE" "$PAYLOAD_HELPER" verify \
    --root "$RUNTIME_PATH" --product agent-inbox-runtime >/dev/null 2>&1 || return 1
  "$SOURCE_NODE" -e '
    const fs = require("node:fs"), crypto = require("node:crypto")
    const raw = fs.readFileSync(process.argv[1])
    const manifest = JSON.parse(raw)
    if (manifest.runtimeId !== process.argv[2]) process.exit(1)
    if (crypto.createHash("sha256").update(raw).digest("hex") !== process.argv[3]) process.exit(1)
  ' "$RUNTIME_PATH/runtime-manifest.json" "$RUNTIME_ID" "$RUNTIME_MANIFEST_DIGEST" >/dev/null 2>&1
}

# ── the meshctl shim (#540) ──────────────────────────────────────────────────
# Every --apply also writes ~/.agent-inbox/bin/meshctl, a small sh script that
# runs this install's meshctl: the installed runtime's own bin/node and
# dist/meshctl.js for Setup (kind=runtime, a path that survives moving or
# updating the app), or the resolved Node 24 and the checkout's dist/meshctl.js
# beside the MCP entry (kind=checkout). It owns only a file whose first two
# lines are its own (#!/bin/sh and the marker below): anything else there is
# reported and left alone, and a shim of the other kind is replaced only with
# --force. --uninstall (all hosts) removes a shim of its own kind. Shell
# profiles are never edited: the PATH line is printed for the human to add.
MESHCTL_BIN_DIR="$HOME/.agent-inbox/bin"
MESHCTL_SHIM="$MESHCTL_BIN_DIR/meshctl"
MESHCTL_MARKER_HEAD='# agent-inbox meshctl shim (#540), kind='
MESHCTL_MARKER_TAIL=', written by install-agents.sh. Do not edit.'
# shellcheck disable=SC2016 # printed for the human's profile, expanded there
MESHCTL_PATH_LINE='export PATH="$HOME/.agent-inbox/bin:$PATH"'

# none, runtime, checkout or foreign (a symlink, not a regular file, not this
# user's, or a file without the marker)
meshctl_shim_state() {
  [ -e "$MESHCTL_SHIM" ] || [ -L "$MESHCTL_SHIM" ] || { echo none; return; }
  if [ -L "$MESHCTL_SHIM" ] || [ ! -f "$MESHCTL_SHIM" ] || [ ! -O "$MESHCTL_SHIM" ]; then echo foreign; return; fi
  [ "$(sed -n 1p "$MESHCTL_SHIM" 2>/dev/null)" = '#!/bin/sh' ] || { echo foreign; return; }
  case "$(sed -n 2p "$MESHCTL_SHIM" 2>/dev/null)" in
    "${MESHCTL_MARKER_HEAD}runtime$MESHCTL_MARKER_TAIL") echo runtime ;;
    "${MESHCTL_MARKER_HEAD}checkout$MESHCTL_MARKER_TAIL") echo checkout ;;
    *) echo foreign ;;
  esac
}

sh_single_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

meshctl_shim_text() {
  local kind="$1" node="$2" script="$3" remedy
  if [ "$kind" = runtime ]; then
    remedy='open Agent Inbox, then Settings, and install or update the agents again'
  else
    remedy='run npm run build, then npm run install:agents -- --apply in the checkout again'
  fi
  cat <<EOF
#!/bin/sh
${MESHCTL_MARKER_HEAD}${kind}${MESHCTL_MARKER_TAIL}
node=$(sh_single_quote "$node")
meshctl=$(sh_single_quote "$script")
if [ ! -x "\$node" ] || [ ! -f "\$meshctl" ]; then
  echo 'agent-inbox meshctl: this shim is stale: $remedy' >&2
  exit 14
fi
exec "\$node" "\$meshctl" "\$@"
EOF
}

# MESHCTL_ACTION: write, remove or none; MESHCTL_NOTE says why, in one line.
MESHCTL_ACTION=none
MESHCTL_NOTE=""
MESHCTL_SEEN="$(meshctl_shim_state)"
if [ "$RUNTIME_MODE" -eq 1 ]; then MESHCTL_KIND=runtime; else MESHCTL_KIND=checkout; fi
meshctl_other() {
  case "$1" in
    runtime) echo "runs an Agent Inbox app's runtime" ;;
    checkout) echo "runs a source checkout" ;;
    *) echo "was not written by this installer" ;;
  esac
}
if [ "$UNINSTALL" -eq 1 ]; then
  if [ "$TARGET" != all ]; then
    [ "$MESHCTL_SEEN" = none ] || MESHCTL_NOTE="kept $MESHCTL_SHIM: only --uninstall for every host removes it"
  elif [ "$MESHCTL_SEEN" = "$MESHCTL_KIND" ]; then
    MESHCTL_ACTION=remove
  elif [ "$MESHCTL_SEEN" != none ]; then
    MESHCTL_NOTE="left $MESHCTL_SHIM alone: it $(meshctl_other "$MESHCTL_SEEN")"
  fi
else
  if [ "$RUNTIME_MODE" -eq 1 ]; then
    MESHCTL_NODE="$RUNTIME_PATH/bin/node"
    MESHCTL_SCRIPT="$RUNTIME_PATH/dist/meshctl.js"
    MESHCTL_SOURCE="$RUNTIME_SOURCE/dist/meshctl.js"
  else
    MESHCTL_NODE="$NODE"
    MESHCTL_SCRIPT="$(dirname "$ENTRY")/meshctl.js"
    MESHCTL_SOURCE="$MESHCTL_SCRIPT"
  fi
  newline='
'
  if [ ! -f "$MESHCTL_SOURCE" ]; then
    MESHCTL_NOTE="no shim: $MESHCTL_SOURCE is missing"
    [ "$RUNTIME_MODE" -eq 1 ] || MESHCTL_NOTE="$MESHCTL_NOTE (run npm run build first)"
  else
    case "$MESHCTL_NODE$MESHCTL_SCRIPT" in
      *"$newline"*) MESHCTL_NOTE="no shim: its paths hold a line break" ;;
      *)
        case "$MESHCTL_SEEN" in
          none | "$MESHCTL_KIND") MESHCTL_ACTION=write ;;
          runtime | checkout)
            if [ "$FORCE" -eq 1 ]; then MESHCTL_ACTION=write
            else MESHCTL_NOTE="left $MESHCTL_SHIM alone: it $(meshctl_other "$MESHCTL_SEEN") (use --force to replace it)"
            fi
            ;;
          *) MESHCTL_NOTE="left $MESHCTL_SHIM alone: it $(meshctl_other foreign)" ;;
        esac
        ;;
    esac
  fi
  [ "$MESHCTL_ACTION" = write ] && MESHCTL_TEXT="$(meshctl_shim_text "$MESHCTL_KIND" "$MESHCTL_NODE" "$MESHCTL_SCRIPT")"
fi

# Writes or removes the shim as planned; the transaction is active, so a
# failure here rolls everything back, rollback_meshctl included. The state is
# read again first: a file that changed since the plan is never touched.
apply_meshctl() {
  local temp
  [ "$MESHCTL_ACTION" != none ] || return 0
  [ "$(meshctl_shim_state)" = "$MESHCTL_SEEN" ] || {
    echo "install-agents: $MESHCTL_SHIM changed while installing; refusing to touch it" >&2
    return 1
  }
  if [ "$MESHCTL_SEEN" != none ]; then
    cp -p "$MESHCTL_SHIM" "$WORK/meshctl.original" || return 1
  fi
  if [ "$MESHCTL_ACTION" = remove ]; then
    : > "$WORK/meshctl.applied"
    rm -f "$MESHCTL_SHIM" || return 1
    echo "meshctl: removed $MESHCTL_SHIM" >&2
    return 0
  fi
  (umask 077 && mkdir -p "$MESHCTL_BIN_DIR") || return 1
  temp="$(mktemp "$MESHCTL_BIN_DIR/.meshctl.XXXXXX")" || return 1
  printf '%s\n' "$temp" > "$WORK/meshctl.temp-path"
  printf '%s\n' "$MESHCTL_TEXT" > "$temp" && chmod 755 "$temp" || return 1
  : > "$WORK/meshctl.applied"
  mv -f "$temp" "$MESHCTL_SHIM" || return 1
  echo "meshctl: wrote $MESHCTL_SHIM ($MESHCTL_KIND: $MESHCTL_SCRIPT)" >&2
}

rollback_meshctl() {
  local rollback
  [ -f "$WORK/meshctl.applied" ] || return 0
  if [ -f "$WORK/meshctl.original" ]; then
    rollback="$MESHCTL_SHIM.rollback.$$"
    if cp -p "$WORK/meshctl.original" "$rollback" && mv -f "$rollback" "$MESHCTL_SHIM"; then
      echo "meshctl: restored $MESHCTL_SHIM after failed install" >&2
    else
      rm -f "$rollback"
      ROLLBACK_INCOMPLETE=1
      echo "install-agents: warning: could not restore $MESHCTL_SHIM" >&2
    fi
  elif rm -f "$MESHCTL_SHIM"; then
    echo "meshctl: removed $MESHCTL_SHIM after failed install" >&2
  else
    ROLLBACK_INCOMPLETE=1
    echo "install-agents: warning: could not remove $MESHCTL_SHIM" >&2
  fi
}

# Printed after a write and in the dry run, unless this shell's PATH already has the folder.
meshctl_path_hint() {
  case ":$PATH:" in
    *":$MESHCTL_BIN_DIR:"*) return 0 ;;
  esac
  echo "meshctl: to run it as meshctl from a terminal, add this line to your shell profile (~/.zprofile for zsh), then open a new terminal:" >&2
  echo "  $MESHCTL_PATH_LINE" >&2
}

# ── OpenCode (#707) ──────────────────────────────────────────────────────────
# Present when its command is on PATH or its config folder exists; the CLI itself
# is never run. `all` without it drops it before any work and goes on; asking
# for it by name refuses. The claude and copilot refusals below are unchanged:
# those hosts need their CLI to register, OpenCode does not, and a hard stop
# would fail the default run on every machine without OpenCode.
drop_opencode_target() {
  local target remaining_targets=()
  for target in "${TARGETS[@]}"; do
    [ "$target" = opencode ] || remaining_targets+=("$target")
  done
  TARGETS=("${remaining_targets[@]}")
}
if [ "$TARGET" = all ] && ! opencode_present; then
  echo "opencode: not installed (no opencode command and no ~/.config/opencode); skipped" >&2
  drop_opencode_target
elif [ "$TARGET" = opencode ] && ! opencode_present; then
  echo "install-agents: opencode is not installed; choose a different --target" >&2
  exit 1
fi

if [ "$RUNTIME_MODE" -eq 1 ]; then
  OPENCODE_NODE="$SOURCE_NODE"
  OPENCODE_HELPER="$RUNTIME_SOURCE/scripts/opencode-config.mjs"
else
  OPENCODE_NODE="$JSON_NODE"
  OPENCODE_HELPER="$SCRIPT_DIR/opencode-config.mjs"
fi
OPENCODE_FILE=""
# A checkout uninstall removes an entry only when it can tell it is ours: one launched through an {env:} or {file:} variable is refused.
OPENCODE_STATE_ARGS=()
if [ "$UNINSTALL" -eq 1 ] && [ "$RUNTIME_MODE" -eq 0 ]; then OPENCODE_STATE_ARGS=(--removal); fi
# What check_opencode found: whether the config holds an agent-inbox entry
# (absent or present), and, when it refuses, why, in words that follow
# "install-agents: " (--target opencode) or "opencode: " (--target all).
OPENCODE_STATE=absent
# whether its instructions list already names the file of Agent Inbox's rules (#718)
OPENCODE_LISTED=0
OPENCODE_REFUSAL=""
refuse_opencode() {
  OPENCODE_REFUSAL="$1"
  return 1
}

# An access control list would not survive the new file. macOS lists one under ls -le (its ls -l shows @,
# not +, when the file also has extended attributes); GNU coreutils marks it with + after the mode. BusyBox ls shows neither.
opencode_refuse_acl() {
  local acl file="${1:-$OPENCODE_FILE}"
  acl="$(ls -lde "$file" 2>/dev/null | sed -n 2p)"
  case "$(ls -ld "$file" 2>/dev/null)" in ??????????+*) acl=yes ;; esac
  [ -n "$acl" ] || return 0
  refuse_opencode "opencode: $file has an access control list, which rewriting it would drop; remove it (chmod -N on macOS, setfacl -b on Linux), then run again"
}

# Before any change, in the dry run too, every reason OpenCode's part of this
# run would refuse (review of #714), so that --target all can skip OpenCode
# instead of failing the other hosts:
# - the instruction file OpenCode reads: a dangling link, an AGENTS.md that is
#   not a readable regular file (OpenCode silently falls back to
#   ~/.claude/CLAUDE.md when it cannot read it), unmatched markers, a file that
#   is one of its config files, or a hard link to the Claude or Copilot file;
# - its config: which file is the one, and that nothing in it or beside it
#   refuses (an unreadable or invalid file, the server defined in two files,
#   the older mcp.<name> layout, a relative XDG_CONFIG_HOME or
#   OPENCODE_CONFIG_DIR, a command that is not an absolute path, an ACL);
# - in runtime mode, an entry that no release runtime owns.
# register_opencode checks the config again, against the bytes it edits.
check_opencode() {
  local agents file host other real_a real_b out code ownership
  agents="$(opencode_config_dir)/AGENTS.md"
  file="$(instruction_write_file opencode 2>/dev/null)" || {
    out="$(instruction_write_file opencode 2>&1 >/dev/null)"
    refuse_opencode "${out#install-agents: }"
    return 1
  }
  if opencode_has_agents; then
    [ -f "$agents" ] || refuse_opencode "$agents is not a regular file — refusing to guess what OpenCode reads" || return 1
    [ -r "$agents" ] || refuse_opencode "$agents is unreadable — OpenCode would skip it; make it readable or remove it, then run again" || return 1
  elif [ "$UNINSTALL" -eq 0 ]; then
    # opencode reads an instructions path as a glob, and substitutes {env:} and {file:} in its config
    case "$(opencode_owned_file)" in
      *'*'* | *'?'* | *'['* | *']'* | *'{'* | *'}'*)
        refuse_opencode "opencode: $(shown_path "$(opencode_owned_file)") has a character OpenCode reads as a pattern or a variable (*, ?, [, ], { or }); set OPENCODE_CONFIG_DIR or XDG_CONFIG_HOME to a folder without one, then run again"
        return 1
        ;;
    esac
  fi
  out="$(preflight_markers "$file" 2>&1)" || refuse_opencode "${out#install-agents: }" || return 1
  if opencode_config_twin "$file"; then
    refuse_opencode "$(instruction_file opencode) is the same file as the opencode config $OPENCODE_TWIN; point one of them elsewhere, then run again"
    return 1
  fi
  if [ -f "$file" ]; then
    for host in claude copilot; do
      other="$(instruction_write_file "$host" 2>/dev/null)" || continue
      [ -f "$other" ] && [ "$other" -ef "$file" ] || continue
      real_a="$(realpath "$other" 2>/dev/null)" || real_a="$other"
      real_b="$(realpath "$file" 2>/dev/null)" || real_b="$file"
      [ "$real_a" != "$real_b" ] || continue
      refuse_opencode "$(instruction_file "$host") and $(instruction_file opencode) are hard links to one file — replace one with a symlink to the other, then run again"
      return 1
    done
  fi

  if [ -z "$OPENCODE_NODE" ] || [ ! -x "$OPENCODE_NODE" ]; then
    refuse_opencode "no Node binary found to edit the opencode config — set AGENT_INBOX_NODE"
    return 1
  fi
  [ -f "$OPENCODE_HELPER" ] || refuse_opencode "opencode config helper is missing: $OPENCODE_HELPER" || return 1
  if [ "$UNINSTALL" -eq 0 ]; then
    case "$NODE" in /*) ;; *) refuse_opencode "opencode needs an absolute Node path; '$(shown_path "$NODE")' is not one"; return 1 ;; esac
    case "$ENTRY" in /*) ;; *) refuse_opencode "opencode needs an absolute path to the MCP server; '$(shown_path "$ENTRY")' is not one"; return 1 ;; esac
    out="$(opencode_config show --node "$NODE" --entry "$ENTRY" 2>&1 >/dev/null)" || { refuse_opencode "opencode: ${out:-the entry could not be checked}"; return 1; }
  fi
  out="$(opencode_config locate --home "$HOME" 2>&1)" || {
    refuse_opencode "opencode: ${out:-the config could not be read}"
    return 1
  }
  OPENCODE_FILE="$out"
  opencode_refuse_acl || return 1
  out="$(opencode_config state --file "$OPENCODE_FILE" ${OPENCODE_STATE_ARGS[@]+"${OPENCODE_STATE_ARGS[@]}"} 2>&1)"
  code=$?
  case "$code" in
    0) OPENCODE_STATE=absent ;;
    10) OPENCODE_STATE=present ;;
    *) refuse_opencode "opencode: ${out:-the config could not be read}"; return 1 ;;
  esac
  out="$(opencode_config listed --file "$OPENCODE_FILE" --path "$(opencode_owned_file)" 2>&1)"
  code=$?
  case "$code" in
    0) OPENCODE_LISTED=0 ;;
    10) OPENCODE_LISTED=1 ;;
    *) refuse_opencode "opencode: ${out:-the config could not be read}"; return 1 ;;
  esac
  if [ "$OPENCODE_STATE" = present ] && [ "$RUNTIME_MODE" -eq 1 ]; then
    ownership="$(release_registration_status opencode "$OPENCODE_FILE")"
    [ "$ownership" = owned ] || refuse_opencode "refusing to replace or remove the opencode registration because it is $ownership, not an exact manifest-owned release runtime" || return 1
  fi
}

for target in "${TARGETS[@]}"; do
  if [ "$target" = opencode ]; then
    # OpenCode needs no CLI: its registration is an edit of its config file.
    # --target all goes on without it; asking for it by name refuses.
    check_opencode && continue
    if [ "$TARGET" != all ]; then
      echo "install-agents: $OPENCODE_REFUSAL" >&2
      exit 1
    fi
    echo "opencode: ${OPENCODE_REFUSAL#opencode: }; skipped" >&2
    drop_opencode_target
    continue
  fi
  file="$(instruction_write_file "$target")" || exit 1
  preflight_markers "$file" || exit 1
  cli="$(target_cli "$target")" || exit 1
  if [ "$APPLY" -eq 1 ] && [ "$UNINSTALL" -eq 0 ] && ! command -v "$cli" >/dev/null 2>&1; then
    echo "install-agents: '$cli' CLI is not installed; choose a different --target" >&2
    exit 1
  fi
done

# #718: the CLAUDE.md OpenCode's rules move out of, unless a selected target already writes it, staged
# before opencode, whose file depends on it; and OpenCode's file of its own when another run changes it
if [[ " ${TARGETS[*]} " == *" opencode "* ]] && find_opencode_old_file; then
  old_file="$(instruction_write_file opencode-old)" || exit 1
  old_writer=""
  for target in "${TARGETS[@]}"; do
    [ "$target" != opencode ] || continue
    other="$(instruction_write_file "$target" 2>/dev/null)" || continue
    same_instruction_file "$old_file" "$other" && old_writer="$target"
  done
  if [ -z "$old_writer" ]; then
    preflight_markers "$old_file" || exit 1
    ordered_targets=()
    for target in "${TARGETS[@]}"; do
      [ "$target" != opencode ] || ordered_targets+=(opencode-old)
      ordered_targets+=("$target")
    done
    TARGETS=("${ordered_targets[@]}")
  fi
fi
if opencode_own_wanted; then
  preflight_markers "$(opencode_owned_file)" || exit 1
  TARGETS+=(opencode-own)
fi

preflight_personal_files || exit 1
plan_skills || exit 1

# The second Claude Code config folder's own checks (#641), in the dry run
# too, before any work folder and before any `claude` call.
if [ "$SECOND_DIR_COUNT" -eq 1 ]; then
  if second_hosts="$(second_shares_personal_file)"; then
    echo "install-agents: $SECOND_DIR/CLAUDE.md is the same file as the personal instruction file of $second_hosts; two targets cannot share one managed block" >&2
    exit 1
  fi
  if [ "$PROJECT_GIVEN" -eq 1 ] && [ "$UNINSTALL" -eq 0 ]; then
    # A stale dist/ would register a flag the server ignores.
    if ! grep -q -- '--project' "$ENTRY" 2>/dev/null; then
      echo "install-agents: $(shown_path "$ENTRY") does not support --project yet; run npm run build first" >&2
      exit 1
    fi
    if [ "$FORCE" -eq 0 ]; then
      second_registration_project_status
      second_status=$?
      case "$second_status" in
        0 | 10) ;;
        *) second_registration_refusal "$second_status"; exit 1 ;;
      esac
    fi
  elif [ "$PROJECT_GIVEN" -eq 0 ] && [ "$UNINSTALL" -eq 0 ] && [ "$FORCE" -eq 0 ]; then
    # Without --project the block has no fixed-project section, so a
    # registration already fixed to a project would be kept and disagree with it.
    second_registration_project_status
    second_status=$?
    case "$second_status" in
      0 | 11) ;;
      *) second_registration_refusal "$second_status"; exit 1 ;;
    esac
  fi
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/agent-inbox-install.XXXXXX")" || exit 1
# The EXIT trap. Bash also runs it before dying from a fatal signal the script
# has no handler for, so a transaction still active here was neither committed
# nor rolled back. A removed registration may then survive only in its
# snapshot, and every snapshot stays in $WORK instead of being deleted with it.
cleanup() {
  local target temp_path keep_snapshots=0 kept=0 created_dirs made
  # Whatever ended the run may have taken the reader of stderr with it.
  trap '' PIPE
  if [ "$TRANSACTION_ACTIVE" -eq 1 ]; then
    keep_snapshots=1
    divert_report
  fi
  # the skill folders first: their parents sit inside the hosts' own folders
  for target in skill-claude skill-copilot skill-opencode skill-claude-config-dir claude copilot opencode opencode-old opencode-own claude-config-dir; do
    case "$target" in
      skill-*)
        if [ -f "$WORK/$target.stage" ]; then
          temp_path="$(< "$WORK/$target.stage")"
          case "${temp_path##*/}" in .agent-inbox.skill.*) rm -rf "$temp_path" ;; esac
        fi
        if [ -f "$WORK/$target.old" ]; then
          temp_path="$(< "$WORK/$target.old")"
          case "${temp_path##*/}" in
            .agent-inbox.skill-old.*)
              if [ "$keep_snapshots" -eq 1 ] && [ -e "$temp_path/agent-inbox" ]; then
                echo "install-agents: warning: exited before restoring $(dirname "$temp_path")/agent-inbox; its earlier copy is retained at $temp_path/agent-inbox" >&2
                kept=1
              elif [ "$SKILLS_COMMITTED" -eq 1 ] && [ "$ROLLBACK_INCOMPLETE" -eq 0 ] && [ "$TRANSACTION_ACTIVE" -eq 0 ] && [ -e "$temp_path/agent-inbox" ]; then
                # the run committed and no rollback failed: a signal came before finish_skills
                # could drop the earlier copy, which is no longer needed
                rm -rf "$temp_path" 2>/dev/null || true
              else
                rmdir "$temp_path" 2>/dev/null || true
              fi
              ;;
          esac
        fi
        ;;
    esac
    if [ -f "$WORK/$target.temp-path" ]; then
      temp_path="$(< "$WORK/$target.temp-path")"
      rm -f "$temp_path"
    fi
    if [ -f "$WORK/$target.new-dirs" ]; then
      created_dirs=()
      while IFS= read -r -d '' temp_path; do created_dirs+=("$temp_path"); done < "$WORK/$target.new-dirs"
      for ((made = ${#created_dirs[@]} - 1; made >= 0; made--)); do rmdir "${created_dirs[made]}" 2>/dev/null || true; done
    fi
    rm -f "$WORK/$target.new-dirs" "$WORK/$target.block" "$WORK/$target.rendered" "$WORK/$target.original" \
      "$WORK/$target.temp-path" "$WORK/$target.existed" "$WORK/$target.skip" "$WORK/$target.applied" "$WORK/$target.snapshot" \
      "$WORK/$target.delete" "$WORK/$target.stage" "$WORK/$target.old"
    if [ "$keep_snapshots" -eq 1 ] && [ -f "$WORK/$target.mcp-config" ]; then
      echo "install-agents: warning: exited before restoring $target MCP registration; recovery snapshot retained at $WORK/$target.mcp-config" >&2
      kept=1
    elif [ -f "$WORK/$target.preserve-mcp-snapshot" ]; then
      kept=1
    else
      rm -f "$WORK/$target.mcp-config" "$WORK/$target.mcp-config-path"
    fi
    rm -f "$WORK/$target.preserve-mcp-snapshot"
  done
  # A signal can end the run between a host call's helper and its own tidy-up
  rm -f "$WORK/runtime-installed" "$WORK/isolated-step.started" "$WORK/host-step.stop" "$WORK/host-get.out"
  if [ -f "$WORK/meshctl.temp-path" ]; then
    temp_path="$(< "$WORK/meshctl.temp-path")"
    rm -f "$temp_path"
  fi
  rm -f "$WORK/meshctl.temp-path" "$WORK/meshctl.applied"
  if [ "$keep_snapshots" -eq 1 ] && [ -f "$WORK/meshctl.original" ]; then
    echo "install-agents: warning: exited before restoring $MESHCTL_SHIM; its earlier copy is retained at $WORK/meshctl.original" >&2
    kept=1
  else
    rm -f "$WORK/meshctl.original"
  fi
  if [ "$REPORT_DIVERTED" -eq 1 ]; then
    # Something was not, or may not have been, put back: the report stays,
    # beside any snapshot it names, for whoever was not reading when it was
    # written.
    if [ "$kept" -eq 1 ] || [ "$ROLLBACK_INCOMPLETE" -eq 1 ]; then
      kept=1
      echo "install-agents: report retained at $WORK/report.log" >&2
    fi
    # A separate process replays the report, so a reader that has gone can
    # fail only that process.
    cat "$WORK/report.log" >&3 2>/dev/null
    if [ "$kept" -eq 0 ]; then rm -f "$WORK/report.log"; fi
  fi
  rmdir "$WORK" 2>/dev/null || true
}

runtime_reference_status() {
  local runtime_id="$1" status
  [ "$RUNTIME_MODE" -eq 1 ] || { echo unreferenced; return; }
  # --home: every host config the prune gate reads (#294), including Claude
  # Desktop's; one that exists but cannot be read makes the answer unknown.
  # --status prints the answer alone, so nothing from a config reaches a
  # command line, and no second step parses it: in a rollback this step runs
  # through run-isolated.mjs, which gives a command no stdin to read.
  status="$(run_node_step --stdout -- "$SOURCE_NODE" "$CONFIG_HELPER" references --status \
    --runtime-root "$RUNTIME_ROOT" --runtime-id "$runtime_id" \
    --home "$HOME" 2>/dev/null)" || status=unknown
  case "$status" in
    referenced | unreferenced) echo "$status" ;;
    *) echo unknown ;;
  esac
}

rollback_runtime() {
  local status reason=""
  [ "$RUNTIME_MODE" -eq 1 ] || return
  [ -f "$WORK/runtime-installed" ] || return
  if [ "$(runtime_reference_status "$RUNTIME_ID")" != unreferenced ]; then
    ROLLBACK_INCOMPLETE=1
    echo "install-agents: retained newly installed runtime because a reference exists or could not be ruled out: $RUNTIME_PATH" >&2
    return
  fi
  isolated -- "$SOURCE_NODE" "$PAYLOAD_HELPER" prune \
    --runtime-root "$RUNTIME_ROOT" --runtime-id "$RUNTIME_ID" >/dev/null 2>&1
  status=$?
  if [ "$status" -eq 0 ]; then
    echo "install-agents: removed unreferenced runtime after failed install: $RUNTIME_PATH" >&2
  elif [ "$status" -eq "$PRUNE_KEPT_STATUS" ]; then
    ROLLBACK_INCOMPLETE=1
    echo "install-agents: retained newly installed runtime because a running agent-inbox-driver pinned it: $RUNTIME_PATH" >&2
  else
    ROLLBACK_INCOMPLETE=1
    reason="$(rollback_step_reason prune "$status" "$STEP_LIMIT_MS")"
    echo "install-agents: warning: could not remove runtime after failed install: $RUNTIME_PATH$reason" >&2
  fi
}

prune_runtime_if_unreferenced() {
  local id="$1" status
  status="$(runtime_reference_status "$id")"
  if [ "$status" != unreferenced ]; then
    echo "install-agents: retained runtime $id ($status)" >&2
    return
  fi
  "$SOURCE_NODE" "$PAYLOAD_HELPER" prune \
    --runtime-root "$RUNTIME_ROOT" --runtime-id "$id" >/dev/null 2>&1
  status=$?
  if [ "$status" -eq 0 ]; then
    echo "install-agents: removed unreferenced runtime $id" >&2
  elif [ "$status" -eq "$PRUNE_KEPT_STATUS" ]; then
    echo "install-agents: retained runtime $id (a running agent-inbox-driver pinned it)" >&2
  else
    echo "install-agents: warning: could not remove unreferenced runtime $id" >&2
  fi
}

prune_old_runtimes() {
  local remove_current="${1:-0}" list ids id previous_kept=0 current_deferred=0
  [ "$RUNTIME_MODE" -eq 1 ] || return
  # Stale pins first (#412): a pin whose agent-inbox-driver is gone keeps nothing.
  "$SOURCE_NODE" "$CONFIG_HELPER" sweep-pins --runtime-root "$RUNTIME_ROOT" </dev/null >/dev/null 2>&1 || true
  list="$("$SOURCE_NODE" "$PAYLOAD_HELPER" list --runtime-root "$RUNTIME_ROOT" 2>/dev/null)" || {
    echo "install-agents: warning: could not enumerate installed runtimes; none were removed" >&2
    return
  }
  ids="$(printf '%s' "$list" | "$SOURCE_NODE" -e '
    const fs = require("node:fs")
    let text = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk) => { text += chunk })
    process.stdin.on("end", () => {
      try {
        const ids = JSON.parse(text)
          .filter((x) => x.valid)
          .map((x) => ({ id: x.runtimeId, mtime: fs.statSync(x.path).mtimeMs }))
          .sort((a, b) => b.mtime - a.mtime || b.id.localeCompare(a.id))
          .map((x) => x.id)
        process.stdout.write(ids.join("\n"))
      } catch { process.exit(1) }
    })
  ')" || {
    echo "install-agents: warning: could not inspect installed runtimes; none were removed" >&2
    return
  }
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    if [ "$remove_current" -eq 1 ] && [ "$id" = "$RUNTIME_ID" ]; then
      current_deferred=1
      continue
    fi
    if [ "$remove_current" -eq 0 ] && [ "$id" = "$RUNTIME_ID" ]; then continue; fi
    if [ "$remove_current" -eq 0 ] && [ "$previous_kept" -eq 0 ]; then
      previous_kept=1
      continue
    fi
    prune_runtime_if_unreferenced "$id"
  done <<EOF
$ids
EOF
  # When uninstall runs from the installed runtime itself, its Node/helpers
  # must remain available until every older candidate has been processed.
  if [ "$current_deferred" -eq 1 ]; then
    prune_runtime_if_unreferenced "$RUNTIME_ID"
  fi
}

rollback_files() {
  local target file rollback
  for target in "${TARGETS[@]}"; do
    [ -f "$WORK/$target.applied" ] || continue
    file="$(instruction_write_file "$target")" || continue
    if [ -f "$WORK/$target.existed" ]; then
      rollback="$file.rollback.$$"
      if cp -p "$WORK/$target.original" "$rollback" && mv "$rollback" "$file"; then
        echo "$target: restored instructions after failed install" >&2
      else
        rm -f "$rollback"
        ROLLBACK_INCOMPLETE=1
        echo "install-agents: warning: could not restore $file" >&2
      fi
    elif rm -f "$file"; then
      echo "$target: removed partial instruction file after failed install" >&2
    else
      ROLLBACK_INCOMPLETE=1
      echo "install-agents: warning: could not remove partial $file" >&2
    fi
  done
}

# The skill folders' part of the transaction (#638). Each host's folder is
# staged inside its own skills folder, so a rename never crosses a filesystem
# and no host sees a second top-level SKILL.md while a run is in flight:
# stage_skills before the transaction, commit_skills after the meshctl shim and
# before OpenCode's registration, rollback_skills with the other rollbacks,
# finish_skills once the run has succeeded. Per target, $WORK/skill-<target>
# .stage and .old hold the staging and the retired folder's holder, .applied
# says the commit began, .new-dirs lists the parents this run made.
skill_holder() {
  [ -f "$WORK/skill-$1.$2" ] || return 1
  cat "$WORK/skill-$1.$2"
}

stage_skills() {
  local i target dir probe holder made pending_dirs file
  for ((i = 0; i < ${#SKILL_TARGETS[@]}; i++)); do
    case "${SKILL_ACTIONS[i]}" in write | replace) ;; *) continue ;; esac
    target="${SKILL_TARGETS[i]}"
    dir="$(dirname "${SKILL_PATHS[i]}")"
    pending_dirs=()
    probe="$dir"
    while [ ! -e "$probe" ] && [ "$probe" != "$(dirname "$probe")" ]; do
      pending_dirs+=("$probe")
      probe="$(dirname "$probe")"
    done
    for ((made = ${#pending_dirs[@]} - 1; made >= 0; made--)); do
      if mkdir "${pending_dirs[made]}" 2>/dev/null; then
        printf '%s\0' "${pending_dirs[made]}" >> "$WORK/skill-$target.new-dirs"
      elif [ ! -d "${pending_dirs[made]}" ]; then
        echo "install-agents: could not stage the agent-inbox skill in $dir" >&2
        return 1
      fi
    done
    holder="$(mktemp -d "$dir/.agent-inbox.skill.XXXXXX")" || {
      echo "install-agents: could not stage the agent-inbox skill in $dir" >&2
      return 1
    }
    printf '%s\n' "$holder" > "$WORK/skill-$target.stage"
    # only the declared files, never whatever else the source folder holds
    for file in "${SKILL_FILES[@]}"; do
      if ! mkdir -p "$holder/agent-inbox/$(dirname "$file")" || ! cp "$SKILL_SOURCE/$file" "$holder/agent-inbox/$file" ||
          ! chmod u+rw "$holder/agent-inbox/$file" || ! chmod u+rwx "$holder/agent-inbox" "$holder/agent-inbox/$(dirname "$file")"; then
        echo "install-agents: could not stage the agent-inbox skill in $dir" >&2
        return 1
      fi
    done
  done
}

# On failure SKILL_FAILED names the path, for the caller's message.
SKILL_FAILED=""
commit_skills() {
  local i target path action dir holder old state
  for ((i = 0; i < ${#SKILL_TARGETS[@]}; i++)); do
    action="${SKILL_ACTIONS[i]}"
    case "$action" in write | replace | remove) ;; *) continue ;; esac
    target="${SKILL_TARGETS[i]}"
    path="${SKILL_PATHS[i]}"
    dir="$(dirname "$path")"
    SKILL_FAILED="$path"
    : > "$WORK/skill-$target.applied"
    # a folder that changed since the plan is never touched, and a move onto a
    # folder that appeared would land inside it
    state="$(skill_state "$path")"
    case "$action:$state" in
      write:absent | replace:current | replace:stale | remove:current | remove:stale) ;;
      *)
        echo "install-agents: $path changed while installing; refusing to touch it" >&2
        return 1
        ;;
    esac
    if [ "$action" != write ]; then
      old="$(mktemp -d "$dir/.agent-inbox.skill-old.XXXXXX")" || return 1
      printf '%s\n' "$old" > "$WORK/skill-$target.old"
      mv "$path" "$old/agent-inbox" || return 1
    fi
    if [ "$action" != remove ]; then
      holder="$(skill_holder "$target" stage)" || return 1
      mv "$holder/agent-inbox" "$path" || return 1
    fi
  done
}

rollback_skills() {
  local i target path holder old moved_back
  for ((i = 0; i < ${#SKILL_TARGETS[@]}; i++)); do
    target="${SKILL_TARGETS[i]}"
    [ -f "$WORK/skill-$target.applied" ] || continue
    path="${SKILL_PATHS[i]}"
    holder="$(skill_holder "$target" stage)" || holder=""
    old="$(skill_holder "$target" old)" || old=""
    moved_back=1
    if [ -n "$holder" ] && [ ! -e "$holder/agent-inbox" ] && { [ -e "$path" ] || [ -L "$path" ]; }; then
      mv "$path" "$holder/agent-inbox" || moved_back=0
    fi
    if [ "$moved_back" -eq 1 ] && [ -n "$old" ] && [ -e "$old/agent-inbox" ]; then
      mv "$old/agent-inbox" "$path" || moved_back=0
    fi
    if [ "$moved_back" -eq 1 ]; then
      echo "$target: restored the skill folder after failed install" >&2
    else
      ROLLBACK_INCOMPLETE=1
      echo "install-agents: warning: could not restore $path; its earlier copy is at $old/agent-inbox" >&2
    fi
  done
}

finish_skills() {
  local i target path old verb
  for ((i = 0; i < ${#SKILL_TARGETS[@]}; i++)); do
    target="${SKILL_TARGETS[i]}"
    path="${SKILL_PATHS[i]}"
    case "${SKILL_ACTIONS[i]}" in
      write) verb=wrote ;;
      replace) verb=replaced ;;
      remove) verb=removed ;;
      *) continue ;;
    esac
    if old="$(skill_holder "$target" old)"; then
      case "${old##*/}" in
        .agent-inbox.skill-old.*)
          rm -rf "$old" || echo "install-agents: warning: could not remove the earlier skill folder at $old" >&2
          ;;
      esac
    fi
    echo "$target: $verb skill $path" >&2
  done
}

# Every catchable signal whose default action ends the installer. SIGPIPE and
# SIGHUP are how a run learns its reader is gone: Electron Setup pipes
# stdout/stderr, so after an app crash or force quit the next write raises
# SIGPIPE, and a closed terminal sends SIGHUP. All are handled like INT/TERM.
INTERRUPT_SIGNALS=(HUP INT QUIT PIPE ALRM TERM XCPU XFSZ)
SKILLS_COMMITTED=0
TRANSACTION_ACTIVE=0
REPORT_DIVERTED=0
# Set by any rollback step that could not put its change back; cleanup then
# keeps the report even after replaying it.
ROLLBACK_INCOMPLETE=0

# Once a rollback, an interrupt or an abnormal exit begins, this shell writes
# only to $WORK/report.log, never straight to a reader that may be gone. A
# failed write does more than lose a line: bash 3.2 (macOS /bin/bash) keeps it
# buffered and flushes it into the next command substitution, corrupting the
# very paths a restore reads. `echo -n` first drops whatever a failed write
# already left there. cleanup replays the log to the original stderr, kept on
# fd 3.
divert_report() {
  [ "$REPORT_DIVERTED" -eq 0 ] || return 0
  REPORT_DIVERTED=1
  exec 3>&2
  exec >/dev/null 2>&1
  echo -n
  exec 2>>"$WORK/report.log"
}

# Puts back everything this run changed. From here on this shell ignores every
# signal above, and so do the ordinary commands it runs (cp, mv, rm): a second
# Ctrl-C, a hangup or a write to a vanished reader cannot stop the shell
# mid-restore or make it start over. Node resets ignored signals other than
# PIPE and XFSZ to their defaults, so every Node step runs isolated instead
# (see isolated): a host CLI's `mcp remove` undoing a new registration, its
# `mcp get` re-check, and the runtime reference check and prune. A step that
# fails or runs out of time is reported, and cleanup keeps the report.
# Restoring a replaced registration or an instruction file runs no Node.
# SIGKILL stops everything except a step already running isolated, which
# still ends within its bound and holds the setup lock until then; no EXIT
# trap runs, so $WORK keeps every snapshot. TRANSACTION_ACTIVE drops only once the restore
# has run, which is how cleanup knows a snapshot is no longer the only copy.
rollback_transaction() {
  [ "$TRANSACTION_ACTIVE" -eq 1 ] || return 0
  trap '' "${INTERRUPT_SIGNALS[@]}"
  ROLLBACK_ISOLATION=1
  divert_report
  rollback_meshctl
  rollback_skills
  rollback_files
  rollback_mcp_changes
  TRANSACTION_ACTIVE=0
}

# Exits 128 + the signal number, the status a shell reports for a process that
# signal killed.
interrupt_install() {
  local signal="$1" status="$2" now
  trap '' "${INTERRUPT_SIGNALS[@]}"
  divert_report
  ROLLBACK_INTERRUPTED=1
  if now="$(epoch_ms)"; then INTERRUPT_DEADLINE_MS=$((now + INTERRUPT_BUDGET_MS)); fi
  stop_host_step
  if [ "$TRANSACTION_ACTIVE" -eq 1 ]; then
    echo "install-agents: interrupted by SIG$signal — restoring prior configuration" >&2
    rollback_transaction
  fi
  exit "$status"
}
trap cleanup EXIT
for interrupt_signal in "${INTERRUPT_SIGNALS[@]}"; do
  # shellcheck disable=SC2064 # bind each signal's name and exit status now
  trap "interrupt_install $interrupt_signal $((128 + $(kill -l "$interrupt_signal")))" "$interrupt_signal"
done

if [ "$APPLY" -eq 0 ]; then
  echo "── dry run: nothing was written or registered. Re-run with --apply. ──" >&2
fi

IMPORT_NOTED=""
for target in "${TARGETS[@]}"; do
  display_file="$(instruction_file "$target")"
  file="$(instruction_write_file "$target")" || exit 1
  block="$WORK/$target.block"
  rendered="$WORK/$target.rendered"
  readers="$(instruction_readers "$target")"
  remove="$UNINSTALL"
  if [ "$target" = opencode-old ]; then
    # #718: every other reader keeps its part, installed or not; only OpenCode's moves out
    remove=0
    [ -n "$readers" ] || remove=1
  elif [ "$target" = opencode-own ]; then
    readers=opencode
    remove=0
    if opencode_has_agents; then readers=""; remove=1; fi
  elif [ "$UNINSTALL" -eq 1 ] && [ "$TARGET" != all ]; then
    # A one-host uninstall keeps the block for the readers still installed.
    readers="$(remaining_readers "$readers")"
    if [ -n "$readers" ] && [ "$(marker_count "$BEGIN" "$file")" -eq 1 ]; then
      remove=0
      : > "$WORK/$target.kept"
      echo "$target: $display_file is also read by ${readers// /, }; keeping the managed block for them" >&2
    fi
  fi
  # The snippet is cited instead of inlined only when every reader resolves
  # `@` imports, which today means Claude Code alone.
  omit_snippet=0
  if [ "$remove" -eq 0 ] && imports_snippet "$file"; then
    all_resolve=1
    any_resolve=0
    for reader in $readers; do
      if host_resolves_imports "$reader"; then any_resolve=1; else all_resolve=0; fi
    done
    if [ "$all_resolve" -eq 1 ]; then
      omit_snippet=1
      echo "$target: $display_file already imports docs/reporting-snippet.md — skipping the inlined snippet; the managed block carries the ${readers// /, } appendix only" >&2
    elif [ "$any_resolve" -eq 1 ] && [[ " $readers " == *" opencode "* ]] && [[ "$IMPORT_NOTED" != *"|$file|"* ]]; then
      IMPORT_NOTED="$IMPORT_NOTED|$file|"
      echo "$target: $display_file imports docs/reporting-snippet.md, but OpenCode also reads it and resolves no imports — inlining the snippet" >&2
    fi
  fi
  if [ "$remove" -eq 0 ] && [ "$(instruction_file "$target")" = "$(opencode_owned_file)" ] && opencode_fallback_inlines_snippet; then
    omit_snippet=2
    echo "opencode: OpenCode reads the reporting snippet from Claude Code's block in ~/.claude/CLAUDE.md; $display_file carries the OpenCode appendix only" >&2
  fi
  if { [ "$target" = opencode-old ] || [ "$target" = opencode-own ]; } && [ -z "$readers" ]; then
    : > "$block"
  elif ! build_block "$target" "$block" "$omit_snippet" "$readers"; then
    echo "install-agents: could not build the $target instruction block" >&2
    exit 1
  fi
  if ! render_file "$file" "$block" "$rendered" "$remove"; then
    echo "install-agents: could not render $display_file" >&2
    exit 1
  fi

  if [ "$APPLY" -eq 0 ]; then
    if [ "$target" = opencode ]; then
      # as register_opencode decides; a refusal never reaches here
      if [ "$UNINSTALL" -eq 1 ] && [ "$OPENCODE_STATE" = absent ]; then
        echo "── opencode: no agent-inbox MCP entry in $OPENCODE_FILE; nothing to remove ──"
      elif [ "$UNINSTALL" -eq 1 ]; then
        echo "── opencode MCP entry removed from $OPENCODE_FILE ──"
        echo '  mcp.servers.agent-inbox'
      elif [ "$OPENCODE_STATE" = present ] && [ "$RUNTIME_MODE" -eq 0 ] && [ "$FORCE" -eq 0 ]; then
        echo "── opencode MCP entry kept in $OPENCODE_FILE: agent-inbox is already registered (use --force to replace it) ──"
      else
        if [ "$OPENCODE_STATE" = present ]; then
          echo "── opencode MCP entry replaced in $OPENCODE_FILE ──"
        else
          echo "── opencode MCP entry merged into $OPENCODE_FILE ──"
        fi
        opencode_config show --node "$NODE" --entry "$ENTRY" || {
          echo "install-agents: could not display the opencode MCP entry" >&2
          exit 1
        }
      fi
      if [ "$UNINSTALL" -eq 0 ] && ! opencode_has_agents && [ "$OPENCODE_LISTED" -eq 0 ]; then
        echo "── opencode instructions entry added to $OPENCODE_FILE ──"
        echo "  $(opencode_owned_file)"
      elif { [ "$UNINSTALL" -eq 1 ] || opencode_has_agents; } && [ "$OPENCODE_LISTED" -eq 1 ]; then
        echo "── opencode instructions entry removed from $OPENCODE_FILE ──"
        echo "  $(opencode_owned_file)"
      fi
    elif [ "$target" != opencode-old ] && [ "$target" != opencode-own ]; then
      echo "── $target MCP command ──"
      if [ "$UNINSTALL" -eq 1 ]; then
        mcp_commands "$target" remove || exit 1
      else
        mcp_commands "$target" add || exit 1
      fi
      print_command "${MCP_CMD[@]}"
    fi
    echo "── $display_file ──"
    cat "$rendered" || {
      echo "install-agents: could not display rendered instructions for $display_file" >&2
      exit 1
    }
  fi
done

if [ "$APPLY" -eq 0 ]; then
  for ((i = 0; i < ${#SKILL_TARGETS[@]}; i++)); do
    case "${SKILL_ACTIONS[i]}" in
      write) echo "── would write skill ${SKILL_PATHS[i]} (SKILL.md and 3 references) ──" ;;
      replace) echo "── would replace skill ${SKILL_PATHS[i]} (SKILL.md and 3 references) ──" ;;
      remove) echo "── would remove skill ${SKILL_PATHS[i]} ──" ;;
    esac
  done
  case "$MESHCTL_ACTION" in
    write)
      echo "── $MESHCTL_SHIM (0755) ──"
      printf '%s\n' "$MESHCTL_TEXT"
      ;;
    remove) echo "── would remove $MESHCTL_SHIM ──" ;;
  esac
  [ -z "$MESHCTL_NOTE" ] || echo "meshctl: $MESHCTL_NOTE" >&2
  [ "$MESHCTL_ACTION" != write ] || meshctl_path_hint
  exit 0
fi

for target in "${TARGETS[@]}"; do
  file="$(instruction_write_file "$target")" || exit 1
  rendered="$WORK/$target.rendered"
  if cmp -s "$file" "$rendered" 2>/dev/null; then
    : > "$WORK/$target.skip"
    continue
  fi
  # #718: the file of OpenCode's rules is the installer's own, so one left with nothing in it goes
  if [ ! -s "$rendered" ] && [ "$(instruction_file "$target")" = "$(opencode_owned_file)" ] && [ ! -L "$(opencode_owned_file)" ]; then
    if [ ! -e "$file" ]; then
      : > "$WORK/$target.skip"
      continue
    fi
    cp -p "$file" "$WORK/$target.original" || {
      echo "install-agents: could not preserve $file" >&2
      exit 1
    }
    : > "$WORK/$target.existed"
    : > "$WORK/$target.delete"
    continue
  fi

  dir="$(dirname "$file")"
  # each missing folder is made on its own and recorded (NUL-ended) only if this run made it; cleanup takes
  # back the ones still empty
  pending_dirs=()
  probe="$dir"
  while [ ! -e "$probe" ] && [ "$probe" != "$(dirname "$probe")" ]; do
    pending_dirs+=("$probe")
    probe="$(dirname "$probe")"
  done
  for ((i = ${#pending_dirs[@]} - 1; i >= 0; i--)); do
    if mkdir "${pending_dirs[i]}" 2>/dev/null; then
      printf '%s\0' "${pending_dirs[i]}" >> "$WORK/$target.new-dirs"
    elif [ ! -d "${pending_dirs[i]}" ]; then
      echo "install-agents: could not create $dir" >&2
      exit 1
    fi
  done
  temp="$(mktemp "$dir/.agent-inbox.$target.XXXXXX")" || {
    echo "install-agents: could not stage $file" >&2
    exit 1
  }
  printf '%s\n' "$temp" > "$WORK/$target.temp-path"

  if [ -f "$file" ]; then
    cp -p "$file" "$WORK/$target.original" || {
      echo "install-agents: could not preserve $file" >&2
      exit 1
    }
    : > "$WORK/$target.existed"
    cp -p "$file" "$temp" || {
      echo "install-agents: could not stage $file" >&2
      exit 1
    }
    if ! cat "$rendered" > "$temp"; then
      echo "install-agents: could not write staged instructions for $file" >&2
      exit 1
    fi
  elif ! cp "$rendered" "$temp"; then
    echo "install-agents: could not stage $file" >&2
    exit 1
  fi
done

stage_skills || exit 1

TRANSACTION_ACTIVE=1
if [ "$RUNTIME_MODE" -eq 1 ] && [ "$UNINSTALL" -eq 0 ]; then
  runtime_was_present=0
  [ -e "$RUNTIME_PATH" ] && runtime_was_present=1
  runtime_install_status=0
  # runtime-payload exit 3 means publication may have committed. Re-establish
  # exact source identity before marking it for the existing safe rollback.
  "$SOURCE_NODE" "$PAYLOAD_HELPER" install \
    --payload-root "$RUNTIME_SOURCE" --runtime-root "$RUNTIME_ROOT" \
    --product agent-inbox-runtime >/dev/null || runtime_install_status=$?
  if [ "$runtime_install_status" -ne 0 ]; then
    if [ "$runtime_install_status" -eq 3 ]; then
      if [ "$runtime_was_present" -eq 0 ]; then
        if verify_expected_runtime; then
          : > "$WORK/runtime-installed"
          echo "install-agents: committed install failure published the exact expected runtime; attempting ownership-safe rollback" >&2
          rollback_transaction
        else
          echo "install-agents: committed install failure could not verify the exact expected runtime; retained unsafe or unknown path: $RUNTIME_PATH" >&2
        fi
      elif verify_expected_runtime; then
        echo "install-agents: committed install failure reported for a pre-existing exact runtime; retained it unchanged: $RUNTIME_PATH" >&2
      else
        echo "install-agents: committed install failure left a pre-existing runtime path unsafe or unknown; retained it: $RUNTIME_PATH" >&2
      fi
    fi
    TRANSACTION_ACTIVE=0
    echo "install-agents: could not install the packaged runtime; host configuration was not changed" >&2
    exit 1
  fi
  if [ "$runtime_was_present" -eq 0 ]; then : > "$WORK/runtime-installed"; fi
  JSON_NODE="$NODE"
  if ! "$NODE" "$SELFTEST" selftest >/dev/null 2>&1; then
    rollback_transaction
    echo "install-agents: installed runtime selftest failed; host configuration was not changed" >&2
    exit 1
  fi
fi

for target in "${TARGETS[@]}"; do
  # opencode's registration is the transaction's last step, below
  case "$target" in opencode | opencode-old | opencode-own) continue ;; esac
  if ! command -v "$(target_cli "$target")" >/dev/null 2>&1; then
    if [ -f "$WORK/$target.kept" ]; then
      echo "$target: CLI is unavailable; updating the managed instruction block only" >&2
    else
      echo "$target: CLI is unavailable; removing the managed instruction block only" >&2
    fi
    continue
  fi

  user_registration_state "$target" || {
    rollback_transaction
    echo "install-agents: could not determine whether $target has a user-scoped agent-inbox registration; refusing to change it" >&2
    exit 1
  }
  registration_state="$REGISTRATION_STATE"
  had_user=0
  if [ "$registration_state" = present ] && [ "$target" = claude-config-dir ] &&
      [ "$PROJECT_GIVEN" -eq 1 ] && [ "$FORCE" -eq 0 ] && [ "$UNINSTALL" -eq 0 ]; then
    # Checked again (#641): a registration kept as "already registered" must
    # be fixed to the project. Fail closed on anything but a match.
    second_registration_project_status
    second_status=$?
    if [ "$second_status" -ne 10 ]; then
      rollback_transaction
      if [ "$second_status" -eq 0 ]; then
        echo "install-agents: could not confirm that the registration in $SECOND_DIR is fixed to the project $FIXED_PROJECT; refusing to keep it" >&2
      else
        second_registration_refusal "$second_status"
      fi
      exit 1
    fi
  elif [ "$registration_state" = present ] && [ "$target" = claude-config-dir ] &&
      [ "$PROJECT_GIVEN" -eq 0 ] && [ "$FORCE" -eq 0 ] && [ "$UNINSTALL" -eq 0 ]; then
    # Checked again (#641): a registration kept without --project must not be
    # one fixed to a project.
    second_registration_project_status
    second_status=$?
    case "$second_status" in
      0 | 11) ;;
      *) rollback_transaction; second_registration_refusal "$second_status"; exit 1 ;;
    esac
  fi
  if [ "$registration_state" = present ]; then
    had_user=1
    release_owned=0
    if [ "$RUNTIME_MODE" -eq 1 ]; then
      ownership="$(release_registration_status "$target")"
      if [ "$ownership" = owned ]; then
        release_owned=1
      else
        rollback_transaction
        echo "install-agents: refusing to replace or remove the $target registration because it is $ownership, not an exact manifest-owned release runtime" >&2
        exit 1
      fi
    fi
    if [ "$UNINSTALL" -eq 1 ] || [ "$FORCE" -eq 1 ] || [ "$release_owned" -eq 1 ]; then
      if ! capture_registration_config "$target"; then
        rollback_transaction
        echo "install-agents: existing MCP registrations and instructions were not changed" >&2
        exit 1
      fi
      NEEDS_RESTORE="$NEEDS_RESTORE $target"
      mcp_commands "$target" remove || { rollback_transaction; exit 1; }
      host_cli_run "$target" remove --stderr >/dev/null
      host_status=$?
      if [ "$host_status" -ne 0 ]; then
        rollback_transaction
        echo "install-agents: could not remove the $target user-scoped MCP registration$(host_cli_timeout_reason "$target" remove "$host_status"); instructions were not changed" >&2
        [ "$host_status" -ne "$ISOLATED_TIMEOUT_STATUS" ] || host_cli_hang_hint "$target"
        exit 1
      fi
      echo "$target: removed existing agent-inbox MCP registration" >&2
      if [ "$UNINSTALL" -eq 1 ]; then continue; fi
    else
      echo "$target: agent-inbox MCP is already registered (use --force to replace it)" >&2
      continue
    fi
  elif [ "$UNINSTALL" -eq 1 ]; then
    echo "$target: no user-scoped agent-inbox MCP registration found" >&2
    continue
  fi

  if [ "$had_user" -eq 0 ]; then
    NEWLY_ADDED="$NEWLY_ADDED $target"
  fi
  mcp_commands "$target" add || { rollback_transaction; exit 1; }
  host_cli_run "$target" add --stderr >/dev/null
  host_status=$?
  if [ "$host_status" -ne 0 ]; then
    rollback_transaction
    echo "install-agents: could not register the $target user-scoped MCP$(host_cli_timeout_reason "$target" add "$host_status"); instructions were not changed" >&2
    [ "$host_status" -ne "$ISOLATED_TIMEOUT_STATUS" ] || host_cli_hang_hint "$target"
    exit 1
  fi
  echo "$target: registered agent-inbox MCP with $NODE" >&2
done

for target in "${TARGETS[@]}"; do
  [ -f "$WORK/$target.skip" ] && continue
  file="$(instruction_write_file "$target")" || {
    rollback_transaction
    exit 1
  }
  if [ -f "$WORK/$target.existed" ] && [ "$(instruction_file "$target")" != "$(opencode_owned_file)" ]; then
    backup="$file.bak.$(date +%Y%m%d%H%M%S).$$"
    suffix=0
    while [ -e "$backup" ]; do
      suffix=$((suffix + 1))
      backup="$file.bak.$(date +%Y%m%d%H%M%S).$$.$suffix"
    done
    if ! cp -p "$WORK/$target.original" "$backup"; then
      rollback_transaction
      echo "install-agents: could not back up $file" >&2
      exit 1
    fi
    echo "backed up → $backup" >&2
  fi

  if [ -f "$WORK/$target.delete" ]; then
    : > "$WORK/$target.applied"
    if ! rm -f "$file"; then
      rollback_transaction
      echo "install-agents: could not remove $file" >&2
      exit 1
    fi
    continue
  fi
  temp="$(< "$WORK/$target.temp-path")"
  : > "$WORK/$target.applied"
  if ! mv "$temp" "$file"; then
    rollback_transaction
    echo "install-agents: could not replace $file" >&2
    exit 1
  fi
done

if ! apply_meshctl; then
  rollback_transaction
  echo "install-agents: could not update $MESHCTL_SHIM; host configuration was not changed" >&2
  exit 1
fi

if ! commit_skills; then
  rollback_transaction
  echo "install-agents: could not update $SKILL_FAILED; host configuration was not changed" >&2
  exit 1
fi

# The opencode publish is the commit (#714): only the SKILLS_COMMITTED flag runs between it and TRANSACTION_ACTIVE=0, so the one
# window left is a signal in between, which rolls the other hosts back and leaves the entry; the next run repairs it.
if [[ " ${TARGETS[*]} " == *" opencode "* ]] && ! register_opencode; then
  rollback_transaction
  exit 1
fi
SKILLS_COMMITTED=1
TRANSACTION_ACTIVE=0
finish_skills
if [ -n "$OPENCODE_DONE" ]; then
  echo "$OPENCODE_DONE" >&2
  [ -z "$OPENCODE_WARNING" ] || echo "$OPENCODE_WARNING" >&2
  # one dated copy for the person, beside the file, when this run changed it
  if [ -f "$WORK/opencode.snapshot" ] && ! cmp -s "$OPENCODE_FILE" "$WORK/opencode.snapshot"; then
    # mktemp makes a new regular file at 0600 under a name nobody holds, so the config is never in a readable file
    if backup="$(mktemp "$OPENCODE_FILE.bak.$(date +%Y%m%d%H%M%S).XXXXXX" 2>/dev/null)" &&
        cat "$WORK/opencode.snapshot" > "$backup" && [ -f "$backup" ] && [ ! -L "$backup" ] &&
        [ "$(ls -ld "$backup" | cut -c1-10)" = "-rw-------" ] && opencode_refuse_acl "$backup"; then
      echo "backed up → $backup" >&2
      # The config can hold provider keys, so copies between the person's own original (the oldest) and
      # this run's (the newest) do not pile up. Only names this installer makes count: the whole name
      # is the config's, ".bak.", fourteen digits, a dot and the random part.
      earlier_copies=()
      oldest_copy=""
      for earlier in "$OPENCODE_FILE".bak.*; do
        [ "$earlier" != "$backup" ] && [ -f "$earlier" ] && [ ! -L "$earlier" ] || continue
        stamp="${earlier##*/}"
        stamp="${stamp#"${OPENCODE_FILE##*/}.bak."}"
        [[ "$stamp" =~ ^[0-9]{14}\.[A-Za-z0-9]+$ ]] || continue
        earlier_copies+=("$earlier")
        if [ -z "$oldest_copy" ] || [[ "${earlier##*/}" < "${oldest_copy##*/}" ]]; then oldest_copy="$earlier"; fi
      done
      for earlier in ${earlier_copies[@]+"${earlier_copies[@]}"}; do
        [ "$earlier" != "$oldest_copy" ] || continue
        if rm -f "$earlier"; then echo "removed earlier copy → $earlier" >&2; fi
      done
    else
      [ -z "$backup" ] || rm -f "$backup"
      echo "install-agents: warning: could not make a private copy of the opencode config; no backup was written" >&2
    fi
  fi
fi
if [ "$RUNTIME_MODE" -eq 1 ]; then
  if [ "$UNINSTALL" -eq 1 ]; then prune_old_runtimes 1; else prune_old_runtimes 0; fi
fi
[ -z "$MESHCTL_NOTE" ] || echo "meshctl: $MESHCTL_NOTE" >&2
[ "$MESHCTL_ACTION" != write ] || meshctl_path_hint
echo "Start a fresh agent session to load MCP and instruction changes." >&2
if [[ " ${TARGETS[*]} " == *" opencode "* ]]; then
  echo "OpenCode applies MCP and instruction changes in running sessions on its own; it needs no restart." >&2
fi
# #412: the driven-session command this runtime carries, printed, never put on PATH
if [ "$RUNTIME_MODE" -eq 1 ] && [ "$UNINSTALL" -eq 0 ] && [ -f "$RUNTIME_PATH/dist/driver-cli.js" ]; then
  echo "Driven Copilot sessions (preview): $NODE $RUNTIME_PATH/dist/driver-cli.js copilot --cwd <folder> --mode ask --prompt-file <task file>" >&2
fi
