#!/usr/bin/env bash
# The --ask command of src/worker.ts for the Devin CLI: prompt on stdin, answer on stdout.
# usage: ask-devin.sh <model>
#
# The prompt carries text written by strangers, so every tool Devin has is refused, and it starts in
# an empty git repository with a temporary HOME that holds only the common rules.
# devin-role-home (claude-config) builds that HOME and must be on PATH, as must devin.
set -Eeuo pipefail

model=${1:?usage: ask-devin.sh <model>}
real_home=$HOME

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/home" "$work/repo/.devin"
git init -q "$work/repo"
devin-role-home common "$work/home" >&2

# A hook that blocks every call, not a list of names: a list let subagents and skills through
# (devin 3000.18.2) and would miss a tool added later.
cat > "$work/repo/.devin/hooks.v1.json" <<'JSON'
{
  "PreToolUse": [
    { "matcher": "", "hooks": [{ "type": "command", "command": "echo 'no tools here: answer from the prompt' >&2; exit 2" }] }
  ]
}
JSON
cat > "$work/repo/.devin/config.json" <<'JSON'
{
  "permissions": {
    "deny": ["read", "edit", "grep", "glob", "exec", "web_search", "mcp__*", "Write(**)", "Write(/**)", "Fetch(https://*)", "Fetch(http://*)"]
  },
  "read_config_from": {
    "agents_standard": false, "cursor": false, "windsurf": false, "claude": false,
    "copilot": false, "opencode": false, "zed": false
  }
}
JSON
cat > "$work/repo/prompt.md"

# DEVIN_GUARD_HOME: the guard hook in Devin's config protects the files of the real HOME.
env=(HOME="$work/home" DEVIN_GUARD_HOME="$real_home" PATH="$PATH")
for name in LANG TMPDIR HTTPS_PROXY HTTP_PROXY NO_PROXY NODE_EXTRA_CA_CERTS SSL_CERT_FILE; do
  [ -z "${!name:-}" ] || env+=("$name=${!name}")
done

cd "$work/repo"
# --respect-workspace-trust false: print mode refuses a directory nobody has trusted yet.
env -i "${env[@]}" timeout -k 30 8m devin --model "$model" --respect-workspace-trust false \
  --print --prompt-file prompt.md < /dev/null > "$work/reply"

# Devin exits 0 with nothing printed when a tool it wanted was refused.
grep -q '[^[:space:]]' "$work/reply" || { echo "ask-devin: empty reply" >&2; exit 1; }
cat "$work/reply"
