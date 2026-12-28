#!/usr/bin/env bash
# roam-host: installs into a data folder under HOME, starts Roam with the tailnet
# name and port read at run time, keeps the one-time owner link out of the log,
# refuses under Funnel, and only touches its own Serve route. HOME is a temp
# folder; mise, tailscale, npm, curl and pi-roam are stubs. Nothing real is read.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/roam-host"
plugin_src="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../tools/roam-host" && pwd)"
real_home="$HOME"
root="$(mktemp -d)"
[[ -n $root && -d $root ]] || exit 1
cleanup() {
  if [ -x /usr/bin/trash ]; then /usr/bin/trash "$root"; else trash "$root"; fi
}
trap cleanup EXIT

fail() {
  echo "FAIL: $1" >&2
  [ -f "$root/log" ] && cat "$root/log" >&2
  exit 1
}

export HOME="$root/home"
[[ $HOME != "$real_home" && $HOME == "$root"/* ]] || fail "HOME is not the temp folder"
bin="$root/bin" app="$root/app"
mkdir -p "$HOME" "$bin" "$app/node_modules/.bin"
cp -R "$plugin_src/plugin" "$app/plugin"
touch "$app/package-lock.json"
secret="MADE-UP-OWNER-TOKEN"
name="mac.example-net.ts.net"

printf '%s\n' '#!/usr/bin/env bash' \
  '[ "$1 $2 $3" = "env -s bash" ] || exit 2' \
  "echo \"export PATH='$bin':\\\"\\\$PATH\\\" FROM_MISE=yes\"" >"$bin/mise"
# tailscale: `status --json` names the Mac unless $root/no-tailscale exists;
# `serve status --json` prints $root/serve.json; other calls are recorded.
printf '%s\n' '#!/bin/sh' \
  'case "$*" in' \
  "\"status --json\") [ -f '$root/no-tailscale' ] && exit 1; echo '{\"Self\":{\"DNSName\":\"$name.\"}}' ;;" \
  "\"serve status --json\") cat '$root/serve.json' ;;" \
  "*) echo \"\$*\" >>'$root/tailscale-calls' ;;" \
  'esac' >"$bin/tailscale"
printf '%s\n' '#!/bin/sh' "echo \"npm \$* in \$PWD\" >>'$root/calls'" >"$bin/npm"
printf '%s\n' '#!/bin/sh' "echo \"\$*\" >>'$root/curl-calls'; printf 200" >"$bin/curl"
# pi-roam: `status` succeeds while $root/running exists; `server` records its
# arguments and environment and prints an owner link, as the real one does.
printf '%s\n' '#!/bin/sh' \
  'case "$1" in' \
  '--version) echo 1.11.0 ;;' \
  "status) [ -f '$root/running' ] ;;" \
  "server) echo \"\$* address=\${ROAM_HOST_ADDRESS:-} mise=\${FROM_MISE:-} home=\$HOME\" >>'$root/calls'" \
  "  echo \"\$PATH\" >'$root/server-path'" \
  "  echo 'Pi Roam on x, port 1. Open http://127.0.0.1:1/_pi-roam/sign-in/owner/#$secret' ;;" \
  "start) echo \"\$* address=\${ROAM_HOST_ADDRESS:-}\" >>'$root/calls'" \
  "  echo 'Pi Roam on x, port 18850. Open http://127.0.0.1:18850/_pi-roam/sign-in/owner/#$secret' ;;" \
  "*) echo \"\$*\" >>'$root/calls'" \
  "  [ -f '$root/plugin-leaks' ] && echo 'Open http://127.0.0.1:18850/_pi-roam/sign-in/owner/#$secret'; true ;;" \
  'esac' >"$app/node_modules/.bin/pi-roam"
printf '%s\n' '#!/bin/sh' "echo opened >>'$root/open-calls'" >"$bin/open"
chmod +x "$bin/mise" "$bin/tailscale" "$bin/npm" "$bin/curl" "$bin/open" "$app/node_modules/.bin/pi-roam"
export PATH="$bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
export ROAM_HOST_APP="$app" ROAM_HOST_WAIT=0.2
unset ROAM_HOST_DIR ROAM_HOST_PORT ROAM_HOST_ADDRESS
data="$HOME/.local/share/roam-host"
echo '{}' >"$root/serve.json"

# Before install: serve refuses.
"$script" serve 2>"$root/log" && fail "serve should refuse before install"
grep -q 'not installed' "$root/log" || fail "should say it is not installed"

# install: the pinned package from the lockfile, a private data folder, and the
# address plugin as the only plugin.
"$script" install >"$root/log" 2>&1 || fail "install"
grep -q "npm ci --ignore-scripts --no-audit --no-fund in $app" "$root/calls" || fail "npm ci: $(cat "$root/calls")"
[ "$(/usr/bin/stat -f %Lp "$data" "$data/plugins" | sort -u)" = 700 ] || fail "data folder mode"
cmp -s "$plugin_src/plugin/server.ts" "$data/plugins/roam-host-address/server.ts" || fail "plugin not copied"
[ "$(find "$data/plugins" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" = 1 ] || fail "more than the address plugin"

# serve: Roam in the foreground on the fixed port, the tailnet name with its port
# handed over, in mise's environment; the owner link never reaches the log.
rm "$root/calls"
"$script" serve >"$root/log" 2>&1 || fail "serve"
[ "$(cat "$root/calls")" = "server --dir $data --port 18850 address=$name:18850 mise=yes home=$HOME" ] ||
  fail "server call: $(cat "$root/calls")"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  grep -q hidden "$root/log" && break
  sleep 0.2
done
grep -q 'sign-in/owner/<hidden' "$root/log" || fail "the start line should be logged without its link"
grep -q "$secret" "$root/log" && fail "the owner link reached the log"

# The PATH Roam's agents get: mise's, then the mise shims, then ~/.blood/bin (a tool
# mise does not manage) only when it is installed, last, so it shadows nothing.
shims="$HOME/.local/share/mise/shims"
[[ $(cat "$root/server-path") == "$bin:"*":$shims" ]] || fail "PATH without ~/.blood/bin: $(cat "$root/server-path")"
mkdir -p "$HOME/.blood/bin"
"$script" serve >"$root/log" 2>&1 || fail "serve with ~/.blood/bin"
[[ $(cat "$root/server-path") == "$bin:"*":$shims:$HOME/.blood/bin" ]] ||
  fail "~/.blood/bin should come last, after the shims: $(cat "$root/server-path")"
rmdir "$HOME/.blood/bin"
"$script" serve >"$root/log" 2>&1 || fail "serve after ~/.blood/bin went away"
[[ $(cat "$root/server-path") != *.blood* ]] || fail "~/.blood/bin on PATH while absent: $(cat "$root/server-path")"

# Another Roam holds the data folder: wait, start nothing.
rm "$root/calls"
touch "$root/running"
"$script" serve 2>"$root/log" &
pid=$!
sleep 1
kill -0 "$pid" 2>/dev/null || fail "exited while Roam ran"
[ ! -f "$root/calls" ] || fail "started a second Roam"
rm "$root/running"
wait "$pid" || fail "serve after the wait"

# Funnel on our port: refuse to start, refuse to add the route.
rm "$root/calls"
echo "{\"AllowFunnel\":{\"$name:18850\":true}}" >"$root/serve.json"
"$script" serve 2>"$root/log" && fail "serve should refuse under Funnel"
grep -q 'Funnel is on' "$root/log" || fail "should name Funnel"
[ ! -f "$root/calls" ] || fail "started Roam under Funnel"
"$script" route on 2>"$root/log" && fail "route on should refuse under Funnel"
[ ! -f "$root/tailscale-calls" ] || fail "changed Serve under Funnel"

# route on: one Serve call for our port, loopback target; a second run changes nothing.
echo '{}' >"$root/serve.json"
"$script" route on >"$root/log" 2>&1 || fail "route on"
[ "$(cat "$root/tailscale-calls")" = "serve --bg --https=18850 http://127.0.0.1:18850" ] ||
  fail "serve call: $(cat "$root/tailscale-calls")"
rm "$root/tailscale-calls"
route() { echo "{\"TCP\":{\"18850\":{\"HTTPS\":true}},\"Web\":{\"$name:18850\":{\"Handlers\":{\"/\":{\"Proxy\":\"$1\"}}}}}"; }
route http://127.0.0.1:18850 >"$root/serve.json"
"$script" route on >"$root/log" 2>&1 || fail "route on twice"
[ ! -f "$root/tailscale-calls" ] || fail "route on twice changed Serve"

# status: asks Roam locally and over the tailnet name.
"$script" status >"$root/log" 2>&1 || fail "status"
grep -q '^local     200  http://127.0.0.1:18850/$' "$root/log" || fail "status local"
grep -q "^tailnet   200  https://$name:18850/\$" "$root/log" || fail "status tailnet"

# route off removes ours; someone else's route on the port is left alone both ways.
"$script" route off >"$root/log" 2>&1 || fail "route off"
[ "$(cat "$root/tailscale-calls")" = "serve --https=18850 off" ] || fail "off call: $(cat "$root/tailscale-calls")"
rm "$root/tailscale-calls"
route http://127.0.0.1:9 >"$root/serve.json"
"$script" route off 2>"$root/log" && fail "route off should leave a foreign route"
"$script" route on 2>"$root/log" && fail "route on should leave a foreign route"
[ ! -f "$root/tailscale-calls" ] || fail "touched a foreign route"

# link: never without a terminal (an agent's shell, a pipe, a log).
touch "$root/running"
out="$("$script" link 2>&1)" && fail "link should refuse without a terminal"
[[ $out == *"own terminal"* && $out != *"$secret"* ]] || fail "link without a terminal: $out"

[ ! -f "$root/calls" ] || [ "$(grep -c '^start' "$root/calls")" = 0 ] || fail "link without a terminal reached pi-roam start"

# link in a terminal (a pty): `pi-roam start` starts a Roam when none runs, also one
# that stopped right after link's check, so every call carries what a start needs:
# the address and the port. Both forms; the link goes to the terminal, at the tailnet name.
for form in "" "--open"; do
  rm -f "$root/calls" "$root/tty"
  # shellcheck disable=SC2086
  /usr/bin/script -q "$root/tty" "$script" link $form >/dev/null 2>&1 || fail "link $form in a terminal"
  [ "$(cat "$root/calls")" = "start --dir $data --port 18850 address=$name:18850" ] ||
    fail "link $form start call: $(cat "$root/calls")"
done
[ "$(cat "$root/open-calls")" = opened ] || fail "link --open should open the link once"
grep -q "$secret" "$root/tty" && fail "link --open printed the link"
/usr/bin/script -q "$root/tty" "$script" link >/dev/null 2>&1
grep -q "^https://$name:18850/_pi-roam/sign-in/owner/#$secret" "$root/tty" || fail "link should print the tailnet link"
# Without the tailnet name, or under Funnel, link refuses before pi-roam start can run.
rm -f "$root/calls" "$root/tty"
touch "$root/no-tailscale"
/usr/bin/script -q "$root/tty" "$script" link --open >/dev/null 2>&1 && fail "link should refuse without Tailscale"
rm "$root/no-tailscale"
echo "{\"AllowFunnel\":{\"$name:18850\":true}}" >"$root/serve.json"
/usr/bin/script -q "$root/tty" "$script" link >/dev/null 2>&1 && fail "link should refuse under Funnel"
[ ! -f "$root/calls" ] || fail "a refused link reached pi-roam: $(cat "$root/calls")"
echo '{}' >"$root/serve.json"

# plugin: only pi-roam's plugin commands pass. Nothing else reaches pi-roam (bare
# pi-roam and `start` print an owner link), and captured output never carries one.
rm -f "$root/calls"
for args in "" "start" "restart" "restore" "server" "new x"; do
  # shellcheck disable=SC2086
  out="$("$script" plugin $args 2>&1)" && fail "plugin '$args' should be refused"
  [[ $out == *usage* && $out != *"$secret"* ]] || fail "plugin '$args': $out"
done
out="$("$script" pi start 2>&1)" && fail "there is no pi passthrough"
out="$("$script" start 2>&1)" && fail "there is no start"
[ ! -f "$root/calls" ] || fail "a refused command reached pi-roam: $(cat "$root/calls")"
out="$("$script" plugin list 2>&1)" || fail "plugin list"
[ "$(cat "$root/calls")" = "plugin list --dir $data" ] || fail "plugin call: $(cat "$root/calls")"
echo "leak" >"$root/plugin-leaks"
out="$("$script" plugin sources 2>&1)" || fail "plugin sources"
[[ $out == *"<hidden"* && $out != *"$secret"* ]] || fail "captured plugin output carried a link: $out"
rm "$root/plugin-leaks"

# Tailscale answers late (as at login): serve waits, starts nothing, and starts
# with the address once the name is there. It never starts without one.
rm -f "$root/calls" "$root/running"
touch "$root/no-tailscale"
"$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 4 # far past any retry count at 0.2 s a try
kill -0 "$pid" 2>/dev/null || fail "gave up waiting for Tailscale"
[ ! -f "$root/calls" ] || fail "started Roam without the tailnet name"
[ "$(grep -c 'waiting for it' "$root/log")" = 1 ] || fail "should announce the wait once"
rm "$root/no-tailscale"
wait "$pid" || fail "serve after Tailscale came up"
grep -q "address=$name:18850 mise=yes" "$root/calls" || fail "late address: $(cat "$root/calls")"

echo "roam-host: ok"
