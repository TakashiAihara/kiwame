#!/usr/bin/env bash
# The --ask command of src/worker.ts for the Devin CLI: prompt on stdin, answer on stdout.
# usage: ask-devin.sh <model>
#
# The prompt carries text written by strangers, so Devin gets no tools, an empty git repository to
# start in, and a temporary HOME without the rules, MCP servers and skills of the real one.
# devin-role-home (claude-config) builds that HOME and must be on PATH, as must devin.
set -Eeuo pipefail

model=${1:?usage: ask-devin.sh <model>}
real_home=$HOME

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/home" "$work/repo/.devin"
git init -q "$work/repo"
devin-role-home common "$work/home" >&2

cat > "$work/repo/.devin/config.json" <<'JSON'
{
  "permissions": {
    "deny": ["read", "edit", "grep", "glob", "exec", "mcp__*", "Write(**)", "Write(/**)", "Fetch(https://*)", "Fetch(http://*)"]
  },
  "read_config_from": {
    "agents_standard": false, "cursor": false, "windsurf": false, "claude": false,
    "copilot": false, "opencode": false, "zed": false
  }
}
JSON
cat > "$work/repo/prompt.md"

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
