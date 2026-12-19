#!/usr/bin/env bash
# ultimate settings template: `remotes` names every hub in the mess hub map
# (home/.ultimate/extensions/mess/hubs.json), keyed by project name (the
# root's basename) at its Tailscale Serve port. A hub missing here is an
# "Unknown project" on the other Mac; the Serve ports differ from the local ones.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
template="${ULTIMATE_SETTINGS_TEMPLATE:-$repo/mise/templates/ultimate/settings.json}"
hubs="$repo/home/.ultimate/extensions/mess/hubs.json"

want="$(jq -S '.machines | with_entries(. as {key: $machine, value: $m} | .value = ($m.hubs
  | with_entries({key: (.value.root | split("/") | last),
      value: "https://\($machine).{{TAILNET}}:\(.value.serve)"})))' "$hubs")"
got="$(jq -S '.remotes' "$template")"
[ "$(jq 'length' <<<"$want")" -gt 0 ] || {
  echo "FAIL: no hubs in $hubs" >&2
  exit 1
}
if [ "$want" != "$got" ]; then
  echo "FAIL: remotes in $template do not match the hubs in $hubs" >&2
  diff <(echo "$want") <(echo "$got") >&2 || true
  exit 1
fi
echo "ultimate-settings-remotes: ok"
