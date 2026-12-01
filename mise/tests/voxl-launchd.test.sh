#!/usr/bin/env bash
# voxl-launchd: starts voxl on 127.0.0.1 without its password login, and refuses to
# start while Funnel reaches it (on :6902, or on another port proxied to :6901) or the
# serve config cannot be read. mise, tailscale and voxl are stubs; jq is the real one.
set -euo pipefail

launcher="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/voxl-launchd"
jq="$(command -v jq || mise which jq)"
test_root="$(mktemp -d)"
cleanup() {
  if [ -x /usr/bin/trash ]; then
    /usr/bin/trash "$test_root"
  else
    trash "$test_root"
  fi
}
trap cleanup EXIT

fail() {
  echo "FAIL: $1" >&2
  [ -n "${output:-}" ] && echo "$output" >&2
  exit 1
}

run() {
  rm -f "$test_root/calls"
  output="$("$launcher" 2>&1)" && status=0 || status=$?
}

export HOME="$test_root/home"
bin="$test_root/bin"
mkdir -p "$HOME" "$bin"
export PATH="$bin:/usr/bin:/bin"
export VOXL_TAILSCALE="$bin/tailscale"

# `mise which voxl` names the voxl stub; `mise exec jq -- jq …` runs the real jq.
printf '%s\n' '#!/usr/bin/env bash' \
  "[ \"\$1 \$2\" = 'which voxl' ] && { echo '$bin/voxl'; exit 0; }" \
  "[ \"\$1\" = exec ] && { shift 3; shift; exec '$jq' \"\$@\"; }" \
  'exit 2' >"$bin/mise"
printf '%s\n' '#!/usr/bin/env bash' "echo \"\$*\" >'$test_root/calls'" >"$bin/voxl"
# `tailscale status --json` gives the suffix; `serve status --json` prints $SERVE,
# or fails when it is "fail".
printf '%s\n' '#!/usr/bin/env bash' \
  "[ \"\$1\" = status ] && { echo '{\"MagicDNSSuffix\":\"tail1234.ts.net\"}'; exit 0; }" \
  '[ "$SERVE" = fail ] && exit 1' \
  'echo "$SERVE"' >"$bin/tailscale"
chmod +x "$bin/mise" "$bin/voxl" "$bin/tailscale"

host="$(hostname -s).tail1234.ts.net"
web6902="\"$host:6902\":{\"Handlers\":{\"/\":{\"Proxy\":\"http://127.0.0.1:6901\"}}}"

export SERVE="{\"TCP\":{\"6902\":{\"HTTPS\":true}},\"Web\":{$web6902}}"
run
[ "$status" -eq 0 ] || fail "tailnet-only serve should start voxl"
[ "$(cat "$test_root/calls")" = "--addr=127.0.0.1 --port=6901 --title=$(hostname -s) --allowed-hosts=$host --enable-basic-auth=false" ] ||
  fail "voxl flags: $(cat "$test_root/calls")"

export SERVE='{}'
run
[ "$status" -eq 0 ] || fail "no serve config yet should still start voxl"

export SERVE="{\"Web\":{$web6902},\"AllowFunnel\":{\"$host:6902\":true}}"
run
[ "$status" -ne 0 ] || fail "Funnel on :6902 should refuse"
[[ $output == *"Funnel reaches voxl"* ]] || fail "Funnel message"
[ ! -e "$test_root/calls" ] || fail "voxl started with Funnel on"

export SERVE="{\"Foreground\":{\"s1\":{\"Web\":{\"$host:443\":{\"Handlers\":{\"/\":{\"Proxy\":\"http://127.0.0.1:6901\"}}}},\"AllowFunnel\":{\"$host:443\":true}}}}"
run
[ "$status" -ne 0 ] || fail "foreground Funnel to :6901 should refuse"

# Reviewed bypasses: a TCP forward, a bare-port proxy, a proxy URL with a path.
for serve in \
  "{\"TCP\":{\"443\":{\"TCPForward\":\"127.0.0.1:6901\"}},\"AllowFunnel\":{\"$host:443\":true}}" \
  "{\"Web\":{\"$host:8443\":{\"Handlers\":{\"/\":{\"Proxy\":\"6901\"}}}},\"AllowFunnel\":{\"$host:8443\":true}}" \
  "{\"Web\":{\"$host:8443\":{\"Handlers\":{\"/v\":{\"Proxy\":\"http://localhost:6901/v\"}}}},\"AllowFunnel\":{\"$host:8443\":true}}"; do
  export SERVE="$serve"
  run
  [ "$status" -ne 0 ] || fail "Funnel to :6901 should refuse: $serve"
done

export SERVE="{\"Web\":{$web6902,\"$host:443\":{\"Handlers\":{\"/\":{\"Proxy\":\"http://127.0.0.1:8788\"}}}},\"AllowFunnel\":{\"$host:443\":true}}"
run
[ "$status" -eq 0 ] || fail "Funnel on an unrelated port should not refuse"

export SERVE=fail
run
[ "$status" -ne 0 ] || fail "unreadable serve status should refuse"
[ ! -e "$test_root/calls" ] || fail "voxl started without a serve status"

echo "voxl-launchd: ok"
