#!/usr/bin/env bash
# render-ultimate-settings: each Mac leaves its own `remotes` block out, keyed on
# `hostname -s`, except the hubs that run under another user home (mega); the
# other Macs' blocks stay whole, and a failed render leaves the target alone.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="$repo/mise/scripts/render-ultimate-settings"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

mkdir -p "$tmp/bin" "$tmp/dotfiles/mise/templates/ultimate"
cp "$repo/mise/templates/ultimate/settings.json" "$tmp/dotfiles/mise/templates/ultimate/"
cat >"$tmp/bin/hostname" <<'SH'
#!/usr/bin/env bash
echo "$FAKE_HOST"
SH
cat >"$tmp/bin/tailscale" <<'SH'
#!/usr/bin/env bash
[[ -n ${FAKE_SUFFIX:-} ]] || exit 1
echo "{\"MagicDNSSuffix\":\"$FAKE_SUFFIX\"}"
SH
chmod +x "$tmp/bin/hostname" "$tmp/bin/tailscale"

# render <host> [suffix] [template dir]: runs the script in a home of its own.
render() {
  HOME="$tmp/home-$1" DOTFILES_DIR="${3:-$tmp/dotfiles}" PATH="$tmp/bin:$PATH" \
    RENDER_TAILSCALE="$tmp/bin/tailscale" FAKE_HOST="$1" FAKE_SUFFIX="${2-example.ts.net}" "$script"
}
remotes() { jq -cS '.remotes | map_values(keys)' "$tmp/home-$1/.ultimate/settings.json"; }

render workbookpro >/dev/null
got="$(remotes workbookpro)"
[ "$got" = '{"megabookpro":[".dotfiles"],"workbookpro":["mega"]}' ] ||
  fail "workbookpro keeps megabookpro's block and only mega of its own, got $got"
url="$(jq -r '.remotes.workbookpro.mega' "$tmp/home-workbookpro/.ultimate/settings.json")"
[ "$url" = "https://workbookpro.example.ts.net:4760" ] || fail "mega url rendered as $url"
jq -e '.mcpServers.executor.url and (.extensions.enable | length > 0)' \
  "$tmp/home-workbookpro/.ultimate/settings.json" >/dev/null || fail "the other settings were lost"
render workbookpro | grep -q unchanged || fail "a second render is not 'unchanged'"

render megabookpro >/dev/null
got="$(remotes megabookpro)"
[ "$got" = '{"workbookpro":[".dotfiles","mega","provider_portal","swifties"]}' ] ||
  fail "megabookpro drops its own block and keeps workbookpro's whole, got $got"

# A Mac named in no block keeps every block.
render othermac >/dev/null
[ "$(remotes othermac | jq -c 'keys')" = '["megabookpro","workbookpro"]' ] || fail "an unlisted Mac lost a block"

# Failures leave the current file alone.
before="$(cat "$tmp/home-workbookpro/.ultimate/settings.json")"
unchanged() {
  [ "$(cat "$tmp/home-workbookpro/.ultimate/settings.json")" = "$before" ] || fail "$1 changed the target"
  [ -z "$(find "$tmp/home-workbookpro/.ultimate" -name 'settings.json.*')" ] || fail "$1 left a temp file"
}
if render workbookpro "" >/dev/null 2>&1; then fail "rendered without a tailnet suffix"; fi
unchanged "no tailnet suffix"

# Its own block is the only one and nothing in it is kept: no remotes, so no write.
mkdir -p "$tmp/only/mise/templates/ultimate"
jq '.remotes |= {workbookpro: (.workbookpro | del(.mega))}' "$repo/mise/templates/ultimate/settings.json" \
  >"$tmp/only/mise/templates/ultimate/settings.json"
if render workbookpro example.ts.net "$tmp/only" >/dev/null 2>&1; then fail "wrote settings with no remotes"; fi
unchanged "an empty remotes"

echo '{ not json' >"$tmp/only/mise/templates/ultimate/settings.json"
if render workbookpro example.ts.net "$tmp/only" >/dev/null 2>&1; then fail "rendered an invalid template"; fi
unchanged "an invalid template"

echo "render-ultimate-settings: ok"
