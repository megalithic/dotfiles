#!/usr/bin/env bash
# setup-handoff render: writes handoffd's 0600 {url, token} from fnox and the NAS's
# tailnet name, skips (exit 0, no file) while the token or the NAS is missing, and
# never prints the token. fnox and tailscale are stubs; jq is the real one.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/setup-handoff"
jq_dir="$(dirname "$(command -v jq || mise which jq)")"
test_root="$(mktemp -d)"
trap 'rm -rf "$test_root"' EXIT

fail() {
  echo "FAIL: $1" >&2
  [ -n "${output:-}" ] && echo "$output" >&2
  exit 1
}

export HOME="$test_root/home" XDG_DATA_HOME="$test_root/data"
bin="$test_root/bin"
mkdir -p "$HOME" "$bin"
export PATH="$bin:/usr/bin:/bin"
out="$XDG_DATA_HOME/fnox/generated/handoff.json"

# fnox prints $TOKEN, or fails when it is empty; it must be asked for the handoff profile.
printf '%s\n' '#!/usr/bin/env bash' \
  '[ "$1 $2 $3 $4" = "-P handoff get HANDOFF_TOKEN" ] || exit 9' \
  '[ -n "$TOKEN" ] || exit 1' 'printf "%s\n" "$TOKEN"' >"$bin/fnox"
printf '%s\n' '#!/usr/bin/env bash' 'echo "$STATUS"' >"$bin/tailscale"
# jq logs its argv (where any process listing could read it), then runs the real jq.
printf '%s\n' '#!/usr/bin/env bash' "printf '%s\\n' \"\$*\" >>'$test_root/jq-args'" "exec '$jq_dir/jq' \"\$@\"" >"$bin/jq"
chmod +x "$bin/fnox" "$bin/tailscale" "$bin/jq"
nas='{"Peer":{"a":{"HostName":"wolfhall","DNSName":"wolfhall.tail1234.ts.net."}}}'

run() { output="$("$script" render 2>&1)" && status=0 || status=$?; }

TOKEN='' STATUS="$nas" run
[ "$status" -eq 0 ] || fail "missing token should skip, not fail"
[ ! -e "$out" ] || fail "missing token wrote a file"

TOKEN='tok-secret-value' STATUS='{"Peer":{}}' run
[ "$status" -eq 0 ] || fail "missing NAS should skip, not fail"
[ ! -e "$out" ] || fail "missing NAS wrote a file"

TOKEN='tok-secret-value' STATUS="$nas" run
[ "$status" -eq 0 ] || fail "render failed"
[[ $output != *tok-secret-value* ]] || fail "token printed"
[ "$(jq -c . "$out")" = '{"url":"https://wolfhall.tail1234.ts.net:8443","token":"tok-secret-value"}' ] ||
  fail "credentials: $(jq -c '.url' "$out")"
! grep -q tok-secret-value "$test_root/jq-args" || fail "token passed to jq in argv"
[ "$(stat -f %Lp "$out")" = 600 ] || fail "mode $(stat -f %Lp "$out")"

TOKEN='tok-secret-value' STATUS="$nas" run
[[ $output == *unchanged* ]] || fail "second render should be unchanged"

echo "ok setup-handoff"
