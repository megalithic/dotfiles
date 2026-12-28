#!/usr/bin/env bash
# roam-host: installs into a data folder under HOME, starts Roam with the tailnet
# name and port read at run time, keeps the one-time owner link out of the log,
# refuses under Funnel, and only touches its own Serve route. It installs the
# version tools/roam-host/hosts gives this Mac, checks Roam's Node floor, and runs
# the standing Roam only on the one Mac that is on and only while no other listed
# Mac answers. HOME is a temp folder; hostname, mise, tailscale, npm, node, curl
# and pi-roam are stubs. Nothing real is read.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/roam-host"
plugin_src="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../tools/roam-host" && pwd)"
real_home="$HOME"
root="$(mktemp -d)"
[[ -n $root && -d $root ]] || exit 1
held=""
cleanup() {
  [[ -z $held ]] || kill "$held" 2>/dev/null || true
  # A failure must not leave a slow npm, or what waits on it, behind.
  rm -f "$root/npm-slow"
  # shellcheck disable=SC2046
  kill $(jobs -p) 2>/dev/null || true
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
secret="MADE-UP-OWNER-TOKEN"
name="mac.example-net.ts.net"
# A pin as npm writes it: Roam's version and its own Node floor.
lock() {
  echo "{\"packages\":{\"node_modules/@earendil-works/pi-roam\":{\"version\":\"$1\",\"engines\":{\"node\":\"$2\"}}}}"
}
lock 1.11.0 '>=26.15.1' >"$app/package-lock.json"
# This Mac is "mac"; "other" is the second Mac. $root/hostname and $root/node-version change them.
hosts() { printf '%s\n' "# comment" "" "mac $1 $2" "other $3 $4" "legacy-owner mac" >"$app/hosts"; }
hosts 1.11.0 on 1.12.0 off
echo mac >"$root/hostname"
echo v26.15.1 >"$root/node-version"
printf '%s\n' '#!/bin/sh' "cat '$root/hostname'" >"$bin/hostname"
printf '%s\n' '#!/bin/sh' "[ -s '$root/node-version' ] || exit 127; cat '$root/node-version'" >"$bin/node"

printf '%s\n' '#!/usr/bin/env bash' \
  '[ "$1 $2 $3" = "env -s bash" ] || exit 2' \
  "echo \"export PATH='$bin':\\\"\\\$PATH\\\" FROM_MISE=yes\"" >"$bin/mise"
# tailscale: `status --json` names the Mac unless $root/no-tailscale exists;
# `serve status --json` prints $root/serve.json; other calls are recorded.
printf '%s\n' '#!/bin/sh' \
  'case "$*" in' \
  "\"status --json\") [ -f '$root/no-tailscale' ] && exit 1; cat '$root/tailscale.json' ;;" \
  "\"serve status --json\") cat '$root/serve.json' ;;" \
  "*) echo \"\$*\" >>'$root/tailscale-calls'" \
  "  [ ! -f '$root/handover-during-route' ] || echo other >'$root/home/.local/share/roam-host/roam-host-owner' ;;" \
  'esac' >"$bin/tailscale"
printf '%s\n' '#!/bin/sh' "echo \"npm \$* in \$PWD\" >>'$root/calls'" >"$bin/npm"
# curl: the other Mac answers on the tailnet only while $root/peer-up exists.
printf '%s\n' '#!/bin/sh' "echo \"\$*\" >>'$root/curl-calls'" \
  'case "$*" in' \
  "*https://other-2.example-net.ts.net:18850/*) if [ -f '$root/peer-up' ]; then printf 401; else printf 000; exit 7; fi ;;" \
  '*) printf 200 ;;' \
  'esac' >"$bin/curl"
# The tailnet knows the other Mac under a name that is not its hostname plus ours.
tailnet() { echo "{\"Self\":{\"DNSName\":\"$name.\"},\"Peer\":{\"k\":{\"HostName\":\"$1\",\"DNSName\":\"other-2.example-net.ts.net.\"}}}"; }
tailnet Other >"$root/tailscale.json"
# pi-roam: `status` succeeds while $root/running exists; `server` records its
# arguments and environment and prints an owner link, as the real one does.
printf '%s\n' '#!/bin/sh' \
  'case "$1" in' \
  "--version) cat '$root/roam-version' ;;" \
  "status) if [ -f '$root/status-broken' ]; then echo 'pi-roam needs Node 26.15.1 or newer' >&2; exit 1; fi" \
  "  if [ -f '$root/status-says' ]; then cat '$root/status-says'; exit 1; fi" \
  "  if [ -f '$root/running' ]; then echo running; else echo 'not running'; exit 1; fi ;;" \
  "stop) echo \"\$*\" >>'$root/calls'; [ -f '$root/unstoppable' ] || rm -f '$root/running' ;;" \
  "server) echo \"\$* address=\${ROAM_HOST_ADDRESS:-} mise=\${FROM_MISE:-} home=\$HOME\" >>'$root/calls'" \
  "  echo \"\$PATH\" >'$root/server-path'" \
  "  echo 'Pi Roam on x, port 1. Open http://127.0.0.1:1/_pi-roam/sign-in/owner/#$secret'" \
  "  echo 'warning: open http://127.0.0.1:1/_pi-roam/sign-in/owner/#$secret' >&2" \
  "  if [ -f '$root/server-stays' ]; then touch '$root/running'; while [ -f '$root/running' ]; do sleep 0.1; done; fi ;;" \
  "start) echo \"\$* address=\${ROAM_HOST_ADDRESS:-}\" >>'$root/calls'" \
  "  echo 'Pi Roam on x, port 18850. Open http://127.0.0.1:18850/_pi-roam/sign-in/owner/#$secret' ;;" \
  "*) echo \"\$*\" >>'$root/calls'" \
  "  [ -f '$root/plugin-leaks' ] && echo 'Open http://127.0.0.1:18850/_pi-roam/sign-in/owner/#$secret'; true ;;" \
  'esac' >"$app/node_modules/.bin/pi-roam"
printf '%s\n' '#!/bin/sh' "echo opened >>'$root/open-calls'" >"$bin/open"
echo 1.11.0 >"$root/roam-version"
chmod +x "$bin"/* "$app/node_modules/.bin/pi-roam"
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
  [ "$(grep -c hidden "$root/log")" = 2 ] && break
  sleep 0.2
done
grep -q 'Pi Roam on x.*sign-in/owner/<hidden' "$root/log" || fail "the start line should be logged without its link"
# Roam's stderr goes to the same log: a link there is hidden too.
grep -q 'warning: .*sign-in/owner/<hidden' "$root/log" || fail "a link on stderr should be logged without its secret"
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

# --- Two Macs: tools/roam-host/hosts ---------------------------------------

# The real hosts file: the Mac that runs Roam today stays on its version and is the
# only one on; each listed version has a pin that names it and its Node floor.
real="$plugin_src/hosts"
[ "$(awk '!/^[[:space:]]*(#|$)/ && $3 == "on" { print $1, $2 }' "$real")" = "workbookpro 1.11.0" ] ||
  fail "hosts: workbookpro on 1.11.0 must be the only Mac that is on"
[ "$(awk '$1 == "megabookpro" { print $2, $3 }' "$real")" = "1.12.0 off" ] || fail "hosts: megabookpro is 1.12.0, off"
[ "$(awk '$1 == "legacy-owner" { print $2 }' "$real")" = workbookpro ] || fail "hosts: today's unmarked data folder is workbookpro's"
while read -r host want _; do
  lockfile="$plugin_src/package-lock.json"
  [ ! -f "$plugin_src/$want/package-lock.json" ] || lockfile="$plugin_src/$want/package-lock.json"
  entry='.packages["node_modules/@earendil-works/pi-roam"]'
  [ "$(jq -r "$entry.version" "$lockfile")" = "$want" ] || fail "hosts: $host wants $want but $lockfile pins another"
  [ "$(jq -r "$entry.engines.node" "$lockfile")" = ">=26.15.1" ] || fail "$lockfile: Node floor changed; read it again"
  [ "$(jq -r '.dependencies["@earendil-works/pi-roam"]' "$(dirname "$lockfile")/package.json")" = "$want" ] ||
    fail "$(dirname "$lockfile")/package.json does not pin $want"
done < <(grep -Ev '^[[:space:]]*(#|$)|^legacy-owner ' "$real")
# Both overlays run `roam-host serve`: what decides is hosts, not which overlay has it.
# workbookpro's agent runs it directly; megabookpro's runs PiMega, which runs it.
overlays="$plugin_src/../../config/mise"
grep -A2 -F '[bootstrap.macos.launchd.agents."com.megadots.roam-host"]' "$overlays/config.workbookpro.toml" |
  grep -q 'args = \["serve"\]' || fail "config.workbookpro.toml should declare roam-host serve"
# The whole entry, comments aside: each line is something the app relies on.
pimega="$(awk '$0 == "[bootstrap.macos.launchd.agents.\"com.megadots.pi-mega\"]" {on=1; next} on && /^(\[|$)/ {exit} on && !/^#/' \
  "$overlays/config.megabookpro.toml")"
want='program = "~/Applications/PiMega.app/Contents/MacOS/pimega"
args = ["run"]
run_at_load = true
keep_alive_on_failure = true
throttle_interval = 10
stdout_path = "~/Library/Logs/roam-host.log"
stderr_path = "~/Library/Logs/roam-host.log"'
[ "$pimega" = "$want" ] ||
  fail "config.megabookpro.toml should declare com.megadots.pi-mega as: $want
it declares: $pimega"
! grep -q -F 'agents."com.megadots.roam-host"' "$overlays/config.megabookpro.toml" ||
  fail "config.megabookpro.toml should no longer declare com.megadots.roam-host"

rm -f "$root/calls" "$root/running" "$root/tailscale-calls" "$root/open-calls"
echo '{}' >"$root/serve.json"

# install checks the version hosts gives this Mac: a pin for another version is
# refused before npm runs, and so is an installed pi-roam that is not that version.
: >"$root/calls"
hosts 1.12.0 on 1.11.0 off
"$script" install >"$root/log" 2>&1 && fail "install should refuse a pin that is not this Mac's version"
grep -q "pins '1.11.0'" "$root/log" || fail "should name the pinned version"
[ ! -s "$root/calls" ] || fail "npm ran for the wrong version"

# A version with its own pin folder installs there, and never into the other's node_modules.
mkdir -p "$app/1.12.0/node_modules/.bin"
lock 1.12.0 '>=26.15.1' >"$app/1.12.0/package-lock.json"
cp "$app/node_modules/.bin/pi-roam" "$app/1.12.0/node_modules/.bin/pi-roam"
"$script" install >"$root/log" 2>&1 && fail "install should refuse a pi-roam that is not 1.12.0"
grep -q 'pi-roam is not 1.12.0' "$root/log" || fail "should say pi-roam is not 1.12.0"
echo 1.12.0 >"$root/roam-version"
: >"$root/calls"
"$script" install >"$root/log" 2>&1 || fail "install 1.12.0"
[ "$(cat "$root/calls")" = "npm ci --ignore-scripts --no-audit --no-fund in $app/1.12.0" ] ||
  fail "1.12.0 installs in its own folder: $(cat "$root/calls")"
grep -q 'Pi Roam 1.12.0 installed' "$root/log" || fail "should report 1.12.0"

# Node floor, read from the pinned Roam's own metadata: below it, install runs no
# npm and serve starts nothing, and both say what to run. Equal and newer pass,
# compared as numbers (26.9.0 is older than 26.15.1; 27.0.0 is newer).
for old in v26.14.0 v26.9.0 v25.99.99 v26.15.0; do
  echo "$old" >"$root/node-version"
  : >"$root/calls"
  "$script" install >"$root/log" 2>&1 && fail "install should refuse Node $old"
  grep -q "Node ${old#v} is older than 26.15.1, which Pi Roam 1.12.0 needs. Run: mise upgrade node" "$root/log" ||
    fail "install under Node $old: $(cat "$root/log")"
  "$script" serve >"$root/log" 2>&1 && fail "serve should refuse Node $old"
  grep -q "older than 26.15.1" "$root/log" || fail "serve under Node $old: $(cat "$root/log")"
  [ ! -s "$root/calls" ] || fail "Node $old: something ran: $(cat "$root/calls")"
done
: >"$root/node-version"
"$script" install >"$root/log" 2>&1 && fail "install should refuse without Node"
grep -q 'no Node on PATH' "$root/log" || fail "should say there is no Node"
for new in v26.15.1 v26.100.0 v27.0.0; do
  echo "$new" >"$root/node-version"
  "$script" install >"$root/log" 2>&1 || fail "install under Node $new"
done
# A pin whose floor cannot be read is refused, not treated as no floor.
lock 1.12.0 '^26' >"$app/1.12.0/package-lock.json"
"$script" install >"$root/log" 2>&1 && fail "install should refuse an unreadable Node floor"
grep -q "cannot read Pi Roam's Node floor" "$root/log" || fail "should say the floor is unreadable"
lock 1.12.0 '>=26.15.1' >"$app/1.12.0/package-lock.json"

# A Mac that is off (megabookpro before the move): serve starts nothing and stays
# up, so KeepAlive has nothing to restart; it says why once. It does so before
# anything is installed. link, in a terminal, and route on refuse.
: >"$root/calls"
hosts 1.12.0 off 1.11.0 on
mv "$app/1.12.0/node_modules" "$app/1.12.0/node_modules.away"
"$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 2
kill -0 "$pid" 2>/dev/null || fail "serve on a Mac that is off should stay up, not exit: $(cat "$root/log")"
[ ! -s "$root/calls" ] || fail "started Roam on a Mac that is off: $(cat "$root/calls")"
[ "$(grep -c 'mac is not the Mac that runs the standing Roam' "$root/log")" = 1 ] || fail "should say why, once"
grep -q 'other is on' "$root/log" || fail "should name the Mac that is on"
pkill -P "$pid" 2>/dev/null || true
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
mv "$app/1.12.0/node_modules.away" "$app/1.12.0/node_modules"
touch "$root/running"
rm -f "$root/tty"
/usr/bin/script -q "$root/tty" "$script" link >/dev/null 2>&1 && fail "link should refuse on a Mac that is off"
grep -q 'is not the Mac' "$root/tty" || fail "link on a Mac that is off: $(cat "$root/tty")"
rm "$root/running"
"$script" route on >"$root/log" 2>&1 && fail "route on should refuse on a Mac that is off"
[ ! -s "$root/calls" ] && [ ! -f "$root/tailscale-calls" ] || fail "a Mac that is off reached pi-roam or Serve"
"$script" status >"$root/log" 2>&1 || fail "status on a Mac that is off"
grep -q '^host      mac: Pi Roam 1.12.0, standing Roam off, data folder owner mac$' "$root/log" || fail "status should say off"

# Every Mac off (between stopping one and starting the other): nothing starts.
hosts 1.12.0 off 1.11.0 off
"$script" route on >"$root/log" 2>&1 && fail "route on with every Mac off"
grep -q 'no Mac is on' "$root/log" || fail "should say no Mac is on"

# hosts that would let two run, or that cannot be read, stop every command; a Mac
# that is not listed has no Roam.
hosts 1.12.0 on 1.11.0 on
"$script" serve >"$root/log" 2>&1 && fail "two Macs on should be refused"
grep -q 'more than one Mac is on' "$root/log" || fail "should say two are on"
printf '%s\n' "mac 1.12.0 on" "mac 1.12.0 off" >"$app/hosts"
"$script" serve >"$root/log" 2>&1 && fail "a Mac listed twice should be refused"
printf '%s\n' "mac 1.12.0 yes" >"$app/hosts"
"$script" serve >"$root/log" 2>&1 && fail "a malformed hosts line should be refused"
printf '%s\n' "mac 1.12.0 on extra" >"$app/hosts"
"$script" status >"$root/log" 2>&1 && fail "a hosts line with a fourth word should be refused"
hosts 1.12.0 on 1.11.0 off
echo third >"$root/hostname"
"$script" serve >"$root/log" 2>&1 && fail "an unlisted Mac should be refused"
grep -q 'third is not in' "$root/log" || fail "should name the unlisted Mac"
echo MAC >"$root/hostname" # macOS may report capitals
"$script" status >"$root/log" 2>&1 || fail "the hostname should match whatever its case"
echo mac >"$root/hostname"
mv "$app/hosts" "$app/hosts.away"
"$script" serve >"$root/log" 2>&1 && fail "no hosts file should be refused"
mv "$app/hosts.away" "$app/hosts"
[ ! -s "$root/calls" ] || fail "a refused hosts file reached pi-roam: $(cat "$root/calls")"

# This Mac is on, but the other still answers on the port (its Roam was not
# stopped, or its checkout still says on): serve waits and starts nothing, then
# starts once the other is gone. link refuses instead of letting pi-roam start one.
: >"$root/calls"
: >"$root/curl-calls"
touch "$root/peer-up"
"$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 3
kill -0 "$pid" 2>/dev/null || fail "gave up while the other Mac answered"
[ ! -s "$root/calls" ] || fail "started a second Roam while the other Mac answered: $(cat "$root/calls")"
[ "$(grep -c 'other answers on port 18850; waiting' "$root/log")" = 1 ] || fail "should announce the other Mac once"
grep -q "https://other-2.example-net.ts.net:18850/" "$root/curl-calls" || fail "should ask the other Mac at the name Tailscale has for it"
touch "$root/running"
rm -f "$root/tty"
/usr/bin/script -q "$root/tty" "$script" link >/dev/null 2>&1 && fail "link should refuse while the other Mac answers"
grep -q 'its Roam must stop first' "$root/tty" || fail "link while the other answers: $(cat "$root/tty")"
[ ! -s "$root/calls" ] || fail "link reached pi-roam while the other Mac answered"
rm "$root/running" "$root/peer-up"
wait "$pid" || fail "serve after the other Mac stopped"
[ "$(cat "$root/calls")" = "server --dir $data --port 18850 address=$name:18850 mise=yes home=$HOME" ] ||
  fail "start after the other Mac stopped: $(cat "$root/calls")"

# A listed Mac the tailnet does not know cannot be asked: serve says so in the log.
: >"$root/calls"
tailnet stranger >"$root/tailscale.json"
"$script" serve >"$root/log" 2>&1 || fail "serve with an unknown other Mac"
grep -q 'the tailnet does not know other' "$root/log" || fail "should say the other Mac could not be asked"
tailnet Other >"$root/tailscale.json"

# The data folder names the one Mac that may run it. The first start claimed it.
[ "$(cat "$data/roam-host-owner")" = mac ] || fail "the first start should claim the data folder"
# handover: only to another listed Mac. It gives the folder away first, then stops
# the Roam running on it here; one that will not stop is reported, the folder stays given.
"$script" handover mac >"$root/log" 2>&1 && fail "handover to this Mac should be refused"
"$script" handover stranger >"$root/log" 2>&1 && fail "handover to an unlisted Mac should be refused"
[ "$(cat "$data/roam-host-owner")" = mac ] || fail "a refused handover changed the owner"
touch "$root/running" "$root/unstoppable"
# The hint names the agent that runs Roam here: PiMega's where its plist is installed.
mkdir -p "$HOME/Library/LaunchAgents"
touch "$HOME/Library/LaunchAgents/dev.mise.com.megadots.pi-mega.plist"
ROAM_HOST_HANDOVER_TRIES=2 "$script" handover other >"$root/log" 2>&1 && fail "handover should fail while Roam will not stop"
grep -q 'still runs' "$root/log" || fail "should say Roam still runs"
grep -q -F "launchctl bootout gui/$(id -u)/dev.mise.com.megadots.pi-mega)" "$root/log" || fail "should name PiMega's agent: $(cat "$root/log")"
[ "$(cat "$data/roam-host-owner")" = other ] || fail "handover should give the folder away first"
rm "$HOME/Library/LaunchAgents/dev.mise.com.megadots.pi-mega.plist"
ROAM_HOST_HANDOVER_TRIES=2 "$script" handover other >"$root/log" 2>&1 && fail "handover should fail while Roam will not stop"
grep -q -F "launchctl bootout gui/$(id -u)/dev.mise.com.megadots.roam-host)" "$root/log" || fail "should name roam-host's agent: $(cat "$root/log")"
# Run again, the same handover finishes; to a third Mac it is refused.
rm "$root/unstoppable"
"$script" handover other >"$root/log" 2>&1 || fail "the same handover, run again, should finish: $(cat "$root/log")"
[ ! -f "$root/running" ] || fail "the repeated handover should stop Roam"
printf '%s\n' "mac 1.12.0 on" "other 1.11.0 off" "third 1.11.0 off" "legacy-owner mac" >"$app/hosts"
"$script" handover third >"$root/log" 2>&1 && fail "a folder given away cannot be given to a third Mac from here"
hosts 1.12.0 on 1.11.0 off
# A Roam can outlive its install folder. Without the pinned pi-roam, handover cannot
# tell whether one runs: it gives the folder away and fails.
echo mac >"$data/roam-host-owner"
touch "$root/running"
mv "$app/1.12.0/node_modules" "$app/1.12.0/node_modules.away"
"$script" handover other >"$root/log" 2>&1 && fail "handover without pi-roam should fail"
grep -q 'cannot tell whether a Roam still runs' "$root/log" || fail "should say it cannot tell: $(cat "$root/log")"
[ "$(cat "$data/roam-host-owner")" = other ] || fail "handover without pi-roam should still give the folder away"
mv "$app/1.12.0/node_modules.away" "$app/1.12.0/node_modules"
# The same when pi-roam is there but cannot answer (a Node below its floor, any
# error): "not running" must be pi-roam's own word, never a failed question. This
# is the Roam that runs today: started before there were markers.
echo mac >"$data/roam-host-owner"
touch "$root/status-broken"
"$script" handover other >"$root/log" 2>&1 && fail "handover should fail when pi-roam status cannot answer"
grep -q "pi-roam status answered 'pi-roam needs Node" "$root/log" || fail "should say what status answered: $(cat "$root/log")"
grep -q 'stopped the Roam' "$root/log" && fail "should not claim to have stopped anything"
[ "$(cat "$data/roam-host-owner")" = other ] || fail "the folder should still be given away"
rm "$root/status-broken"
# pi-roam exits 1 for every state but "running": a Roam that is starting or not
# answering is alive, and only the words "not running" let a handover finish.
for state in "starting" "not answering" "supervisor not answering" ""; do
  echo mac >"$data/roam-host-owner"
  echo "$state" >"$root/status-says"
  "$script" handover other >"$root/log" 2>&1 && fail "handover should fail while pi-roam status says '$state'"
  grep -q "pi-roam status answered '$state'" "$root/log" || fail "status '$state': $(cat "$root/log")"
  [ -f "$root/running" ] || fail "the fixture's Roam should still be alive"
done
rm "$root/status-says" "$root/running"
echo mac >"$data/roam-host-owner"
touch "$root/running"
: >"$root/calls"
"$script" handover other >"$root/log" 2>&1 || fail "handover: $(cat "$root/log")"
[ "$(cat "$root/calls")" = "stop --dir $data" ] || fail "handover should stop this Roam: $(cat "$root/calls")"
[ ! -f "$root/running" ] && [ "$(cat "$data/roam-host-owner")" = other ] || fail "handover should leave Roam stopped and the folder given"

# A check of the owner goes stale. A serve that passed it and then waited (here: for
# a Roam started by hand to stop) must not start after a handover that stopped that Roam.
echo mac >"$data/roam-host-owner"
touch "$root/running"
: >"$root/calls"
"$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 1.5
grep -q 'already runs; waiting' "$root/log" || fail "serve should be waiting past its owner check: $(cat "$root/log")"
"$script" handover other >"$root/log.h" 2>&1 || fail "handover under a waiting serve: $(cat "$root/log.h")"
sleep 1.5
kill -0 "$pid" 2>/dev/null || fail "the waiting serve should idle after the handover"
[ "$(cat "$root/calls")" = "stop --dir $data" ] || fail "a serve that waited across a handover started Roam: $(cat "$root/calls")"
grep -q 'belongs to other' "$root/log" || fail "the waiting serve should say whose folder it is"
pkill -P "$pid" 2>/dev/null || true
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
# The same while serve waits for Tailscale: handover returns (nothing runs), and
# the serve it left waiting idles once the name is there.
echo mac >"$data/roam-host-owner"
: >"$root/calls"
touch "$root/no-tailscale"
"$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 1.5
grep -q 'waiting for it' "$root/log" || fail "serve should be waiting for Tailscale"
"$script" handover other >"$root/log.h" 2>&1 || fail "handover under a serve waiting for Tailscale: $(cat "$root/log.h")"
rm "$root/no-tailscale"
sleep 1.5
kill -0 "$pid" 2>/dev/null || fail "the serve that waited for Tailscale should idle after the handover"
[ ! -s "$root/calls" ] || fail "a serve that waited for Tailscale across a handover started Roam: $(cat "$root/calls")"
pkill -P "$pid" 2>/dev/null || true
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
# The narrowest case: serve is past its last owner check and about to start Roam
# (held here inside its Funnel question, a pipe nobody has written yet). handover
# must not return while that start is pending; it returns once it has stopped the
# Roam that start produced.
echo mac >"$data/roam-host-owner"
: >"$root/calls"
rm "$root/serve.json"
mkfifo "$root/serve.json"
touch "$root/server-stays"
"$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 1.5
"$script" handover other >"$root/log.h" 2>&1 &
hpid=$!
sleep 2.5
kill -0 "$hpid" 2>/dev/null || fail "handover returned while a start it could not see the end of was pending: $(cat "$root/log.h")"
[ ! -s "$root/calls" ] || fail "nothing should have run yet: $(cat "$root/calls")"
echo '{}' >"$root/serve.json"
wait "$hpid" || fail "handover should finish once the late Roam is stopped: $(cat "$root/log.h")"
wait "$pid" 2>/dev/null || true
[ "$(tr '\n' ' ' <"$root/calls" | sed -E 's/ address=[^ ]* mise=[^ ]* home=[^ ]*//')" = "server --dir $data --port 18850 stop --dir $data " ] ||
  fail "the late start should be stopped by handover: $(cat "$root/calls")"
[ ! -f "$root/running" ] || fail "handover returned with a Roam running"
rm "$root/server-stays"
# link, held at the same place: handover waits for it, and link, asking the folder
# again before pi-roam start, refuses.
echo mac >"$data/roam-host-owner"
: >"$root/calls"
touch "$root/running"
rm -f "$root/tty"
/usr/bin/script -q "$root/tty" "$script" link >/dev/null 2>&1 &
pid=$!
sleep 1.5
touch "$root/unstoppable"
ROAM_HOST_HANDOVER_TRIES=3 "$script" handover other >"$root/log.h" 2>&1 &
hpid=$!
sleep 1
kill -0 "$hpid" 2>/dev/null || fail "handover returned while a link was pending"
echo '{}' >"$root/serve.json"
wait "$pid" && fail "a link that waited across a handover should refuse"
wait "$hpid" 2>/dev/null || true
grep -q '^start' "$root/calls" && fail "link reached pi-roam start after a handover: $(cat "$root/calls")"
grep -q 'belongs to other' "$root/tty" || fail "late link: $(cat "$root/tty")"
rm "$root/serve.json" "$root/running" "$root/unstoppable"
echo '{}' >"$root/serve.json"
# route on, with the handover landing while the route is added: it is removed again.
echo mac >"$data/roam-host-owner"
rm -f "$root/tailscale-calls"
touch "$root/handover-during-route"
"$script" route on >"$root/log" 2>&1 && fail "route on across a handover should fail"
rm "$root/handover-during-route"
[ "$(tr '\n' '|' <"$root/tailscale-calls")" = "serve --bg --https=18850 http://127.0.0.1:18850|serve --https=18850 off|" ] ||
  fail "a route added across a handover should be removed: $(cat "$root/tailscale-calls")"
rm "$root/tailscale-calls"
[ -z "$(find "$data" -name 'roam-host-pending.*')" ] || fail "markers left behind: $(ls "$data")"
: >"$root/calls"

# From now on this Mac starts nothing on that folder, although its own hosts file
# still says on (a checkout older than the move) and the other Mac cannot be reached
# (asleep, off the tailnet, no route): the two-Mac case no probe can settle.
: >"$root/calls"
"$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 2
kill -0 "$pid" 2>/dev/null || fail "serve on a folder given away should stay up, not exit: $(cat "$root/log")"
[ ! -s "$root/calls" ] || fail "started Roam on a folder given away: $(cat "$root/calls")"
[ "$(grep -c 'belongs to other' "$root/log")" = 1 ] || fail "should say whose folder it is, once"
pkill -P "$pid" 2>/dev/null || true
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
touch "$root/running"
rm -f "$root/tty"
/usr/bin/script -q "$root/tty" "$script" link >/dev/null 2>&1 && fail "link should refuse on a folder given away"
grep -q 'belongs to other' "$root/tty" || fail "link on a folder given away: $(cat "$root/tty")"
rm "$root/running"
"$script" route on >"$root/log" 2>&1 && fail "route on should refuse on a folder given away"
[ ! -s "$root/calls" ] && [ ! -f "$root/tailscale-calls" ] || fail "a folder given away reached pi-roam or Serve"
# The copy, on the other Mac: the same folder, the same file. Both Macs run this
# script at once, each with its own hosts file saying it is on, neither able to
# reach the other. Only the Mac the folder names starts; here, twenty rounds of both.
for _ in 1 2 3 4 5; do
  : >"$root/calls"
  # The second Mac: its own hostname stub ahead on PATH, its own hosts (it is on).
  mkdir -p "$root/b/bin" "$root/b/app"
  printf '%s\n' '#!/bin/sh' "echo other" >"$root/b/bin/hostname"
  chmod +x "$root/b/bin/hostname"
  [ -e "$root/b/app/plugin" ] || cp -R "$app/plugin" "$app/1.12.0" "$root/b/app/"
  printf '%s\n' "mac 1.12.0 off" "other 1.12.0 on" "legacy-owner mac" >"$root/b/app/hosts"
  "$script" serve >"$root/log.a" 2>&1 &
  a=$!
  PATH="$root/b/bin:$PATH" ROAM_HOST_APP="$root/b/app" "$script" serve >"$root/log.b" 2>&1 &
  b=$!
  wait "$b" || fail "the Mac the folder names should start: $(cat "$root/log.b")"
  sleep 0.3
  kill -0 "$a" 2>/dev/null || fail "the Mac that gave the folder away should idle"
  [ "$(grep -c '^server ' "$root/calls")" = 1 ] || fail "two Macs, one folder: $(grep -c '^server ' "$root/calls") Roams started"
  pkill -P "$a" 2>/dev/null || true
  kill "$a" 2>/dev/null || true
  wait "$a" 2>/dev/null || true
done
# A folder nobody owns yet, two Macs that both think they are on, started together:
# exactly one claims it. (A start that read the folder as its own just before the
# other created the file once started too: the file decides after the claim.)
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  rm "$data/roam-host-owner"
  : >"$root/calls"
  "$script" serve >"$root/log.a" 2>&1 &
  a=$!
  PATH="$root/b/bin:$PATH" ROAM_HOST_APP="$root/b/app" "$script" serve >"$root/log.b" 2>&1 &
  b=$!
  sleep 1.5
  [ "$(grep -c '^server ' "$root/calls")" = 1 ] ||
    fail "unowned folder, two Macs: $(cat "$root/calls") / owner $(cat "$data/roam-host-owner") / $(cat "$root/log.a" "$root/log.b")"
  for p in "$a" "$b"; do
    pkill -P "$p" 2>/dev/null || true
    kill "$p" 2>/dev/null || true
    wait "$p" 2>/dev/null || true
  done
done
# A folder with Roam's data and no owner file (the one that exists today, or a copy
# of it made without handover) is the legacy owner's on every Mac: the other Mac,
# on although it is, starts nothing on it; the legacy owner starts and marks it.
rm "$data/roam-host-owner"
mkdir "$data/server"
: >"$root/calls"
PATH="$root/b/bin:$PATH" ROAM_HOST_APP="$root/b/app" "$script" serve >"$root/log" 2>&1 &
pid=$!
sleep 2
kill -0 "$pid" 2>/dev/null || fail "the other Mac should idle on an unmarked folder with data: $(cat "$root/log")"
[ ! -s "$root/calls" ] && [ ! -e "$data/roam-host-owner" ] || fail "the other Mac took an unmarked folder with data"
grep -q 'belongs to mac' "$root/log" || fail "should say the unmarked folder is the legacy owner's"
pkill -P "$pid" 2>/dev/null || true
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
"$script" serve >"$root/log" 2>&1 || fail "the legacy owner should start on its unmarked folder"
[ "$(cat "$data/roam-host-owner")" = mac ] || fail "the legacy owner should mark its folder"
# Without a legacy-owner line such a folder runs nowhere.
rm "$data/roam-host-owner"
printf '%s\n' "mac 1.12.0 on" "other 1.11.0 off" >"$app/hosts"
"$script" serve >"$root/log" 2>&1 && fail "an unmarked folder with data and no legacy owner should be refused"
hosts 1.12.0 on 1.11.0 off
rmdir "$data/server"

# An owner file that names no Mac stops every start; it is never overwritten.
echo 'not a host!' >"$data/roam-host-owner"
"$script" serve >"$root/log" 2>&1 && fail "an unreadable owner file should be refused"
grep -q 'does not name a Mac' "$root/log" || fail "should say the owner file is unreadable"
echo mac >"$data/roam-host-owner"
: >"$root/calls"

# The standing Roam cannot be moved off the port the other Mac asks, and a trial
# (its own data folder) cannot sit on it. A trial is outside hosts' on/off and asks no other Mac.
ROAM_HOST_PORT=18851 "$script" status >"$root/log" 2>&1 && fail "the standing Roam should keep port 18850"
ROAM_HOST_DIR="$HOME/trial" "$script" status >"$root/log" 2>&1 && fail "a trial should need its own port"
ROAM_HOST_DIR="$data/" ROAM_HOST_PORT=18851 "$script" status >"$root/log" 2>&1 &&
  fail "the standing folder under another spelling is still the standing Roam"
ln -s "$data" "$HOME/alias"
ROAM_HOST_DIR="$HOME/alias" ROAM_HOST_PORT=18851 "$script" status >"$root/log" 2>&1 &&
  fail "a link to the standing folder is still the standing Roam"
hosts 1.12.0 off 1.11.0 on
: >"$root/calls"
: >"$root/curl-calls"
touch "$root/peer-up"
ROAM_HOST_DIR="$HOME/trial" ROAM_HOST_PORT=18851 "$script" install >"$root/log" 2>&1 || fail "trial install"
ROAM_HOST_DIR="$HOME/trial" ROAM_HOST_PORT=18851 "$script" serve >"$root/log" 2>&1 || fail "trial serve"
grep -q "^server --dir $HOME/trial --port 18851 address=$name:18851 " "$root/calls" || fail "trial: $(cat "$root/calls")"
[ ! -s "$root/curl-calls" ] || fail "a trial asked the other Mac"
rm "$root/peer-up"

# --- install under a running Roam -------------------------------------------

# npm ci deletes the pin's node_modules and fills it again. While anything runs
# from that folder (here a real process started from it, as Roam and its workers
# are), install runs no npm: the standing install refuses and names the pid, a
# trial install uses what is there and only makes its data folder.
pin="$app/1.12.0"
printf '%s\n' '#!/bin/sh' 'while :; do sleep 0.2; done' >"$pin/node_modules/.bin/held"
chmod +x "$pin/node_modules/.bin/held"
hold() {
  "$1/node_modules/.bin/held" server --dir "$HOME/elsewhere" &
  held=$!
  sleep 0.3
}
release() {
  kill "$held" 2>/dev/null || true
  wait "$held" 2>/dev/null || true
}
hold "$pin"
: >"$root/calls"
echo changed >"$data/plugins/roam-host-address/plugin.ts"
"$script" install >"$root/log" 2>&1 && fail "install should refuse while a Roam runs from its pin folder"
grep -q "a Roam runs or is starting from $pin (pid $held)" "$root/log" || fail "should name the pin and the pid: $(cat "$root/log")"
grep -q 'launchctl bootout' "$root/log" || fail "should say how to stop it"
[ ! -s "$root/calls" ] || fail "npm ran under a running Roam: $(cat "$root/calls")"
[ "$(cat "$data/plugins/roam-host-address/plugin.ts")" = changed ] || fail "a refused install changed the data folder"
rm -rf "$HOME/trial2"
ROAM_HOST_DIR="$HOME/trial2" ROAM_HOST_PORT=18852 "$script" install >"$root/log" 2>&1 ||
  fail "a trial install under a running Roam should use the install that is there: $(cat "$root/log")"
grep -q 'its install is used as it is, no npm ci' "$root/log" || fail "trial under a running Roam: $(cat "$root/log")"
[ ! -s "$root/calls" ] || fail "npm ran for a trial under a running Roam: $(cat "$root/calls")"
cmp -s "$plugin_src/plugin/server.ts" "$HOME/trial2/plugins/roam-host-address/server.ts" || fail "the trial's data folder was not made"
# The same pin folder reached through a link is the same folder.
ln -s "$app" "$root/app-link"
ROAM_HOST_APP="$root/app-link" "$script" install >"$root/log" 2>&1 && fail "install should refuse through a link to the pin folder"
[ ! -s "$root/calls" ] || fail "npm ran through a link: $(cat "$root/calls")"
release
# However the running Roam's own path spells the folder: through a link, through a
# link with a space in its name, or relative to the folder it was started in.
refused() {
  "$script" install >"$root/log" 2>&1 && fail "install should refuse under a Roam started $1"
  grep -q "(pid $held)" "$root/log" || fail "a Roam started $1 should be named: $(cat "$root/log")"
  [ ! -s "$root/calls" ] || fail "npm ran under a Roam started $1: $(cat "$root/calls")"
  release
}
hold "$root/app-link/1.12.0"
# The refusal names the agent that runs Roam here, to stop and to start again.
touch "$HOME/Library/LaunchAgents/dev.mise.com.megadots.pi-mega.plist"
"$script" install >"$root/log" 2>&1 && fail "install should refuse under a Roam started through a link"
grep -q -F "launchctl bootout gui/$(id -u)/dev.mise.com.megadots.pi-mega;" "$root/log" &&
  grep -q -F "LaunchAgents/dev.mise.com.megadots.pi-mega.plist)" "$root/log" || fail "install should name PiMega's agent: $(cat "$root/log")"
rm "$HOME/Library/LaunchAgents/dev.mise.com.megadots.pi-mega.plist"
"$script" install >"$root/log" 2>&1 && fail "install should refuse under a Roam started through a link"
grep -q -F "launchctl bootout gui/$(id -u)/dev.mise.com.megadots.roam-host;" "$root/log" &&
  grep -q -F "LaunchAgents/dev.mise.com.megadots.roam-host.plist)" "$root/log" || fail "install should name roam-host's agent: $(cat "$root/log")"
refused "through a link"
mkdir "$root/with space"
ln -s "$pin" "$root/with space/the pin"
hold "$root/with space/the pin"
refused "through a link with spaces"
# (Started as a plain background job: an exec'd one is listed under its absolute path.)
cd "$root"
"./with space/the pin/node_modules/.bin/held" server &
held=$!
cd - >/dev/null
sleep 0.3
ps -p "$held" -o command= | grep -q ' \./with space/' || fail "the fixture should be listed under its relative path"
refused "through a relative link with spaces"
cd "$pin"
node_modules/.bin/held server &
held=$!
cd - >/dev/null
sleep 0.3
refused "under a relative path"
cd "$app"
./1.12.0/node_modules/.bin/held server &
held=$!
cd - >/dev/null
sleep 0.3
refused "under a relative path from the folder above"
# A program of its own (no interpreter before it): the path is the line's first word.
# (A copy of a system program is killed at start here, so one is run under that name.)
(exec -a "$pin/node_modules/.bin/native" /bin/sleep 300) &
held=$!
sleep 0.3
[[ "$(ps -p "$held" -o command=)" == "$pin/node_modules/.bin/native "* ]] || fail "the fixture should be listed with its path first"
refused "as a program of its own"
# As Roam's workers are named: a file below the package, after an interpreter's flags.
mkdir -p "$pin/node_modules/@earendil-works/pi-roam/dist"
cp "$pin/node_modules/.bin/held" "$pin/node_modules/@earendil-works/pi-roam/dist/worker.js"
/bin/sh "$pin/node_modules/@earendil-works/pi-roam/dist/worker.js" &
held=$!
sleep 0.3
refused "as a worker"
# A start that is still waiting has no Roam yet (here serve waits for Tailscale):
# install sees its marker and runs no npm. An install that runs holds a start back:
# serve waits for it, and starts once it is done.
hosts 1.12.0 on 1.11.0 off
touch "$root/no-tailscale"
"$script" serve >"$root/log.s" 2>&1 &
pid=$!
sleep 1.5
"$script" install >"$root/log" 2>&1 && fail "install should refuse while a start is pending"
grep -q "starting from $pin (pid $pid)" "$root/log" || fail "should name the pending start: $(cat "$root/log")"
[ ! -s "$root/calls" ] || fail "npm ran under a pending start: $(cat "$root/calls")"
rm "$root/no-tailscale"
wait "$pid" || fail "the waiting serve should start: $(cat "$root/log.s")"
# serve's marker stays for the Roam it became; that one is gone, so the next install clears it.
[ -z "$(find "$pin" -maxdepth 1 -name '.roam-host-install.*')" ] || fail "a refused install left its marker: $(ls -A "$pin")"
: >"$root/calls"
printf '%s\n' '#!/bin/sh' "echo \"npm \$* in \$PWD\" >>'$root/calls'" "while [ -f '$root/npm-slow' ]; do sleep 0.1; done" >"$bin/npm"
touch "$root/npm-slow"
"$script" install >"$root/log" 2>&1 &
ipid=$!
sleep 1.5
# Without the refusal the second would sit in the slow npm too: give it 10 s to refuse.
"$script" install >"$root/log.2" 2>&1 &
second=$!
for _ in $(seq 100); do
  kill -0 "$second" 2>/dev/null || break
  sleep 0.1
done
kill -0 "$second" 2>/dev/null && fail "a second install runs beside the first"
wait "$second" && fail "a second install should refuse while one runs"
grep -q "another roam-host install runs in $pin (pid $ipid)" "$root/log.2" || fail "second install: $(cat "$root/log.2")"
"$script" serve >"$root/log.s" 2>&1 &
pid=$!
sleep 1.5
kill -0 "$pid" 2>/dev/null || fail "serve should wait for a running install: $(cat "$root/log.s")"
grep -q '^server ' "$root/calls" && fail "Roam started while npm filled its folder: $(cat "$root/calls")"
[ "$(grep -c 'an install runs' "$root/log.s")" = 1 ] || fail "serve should say once that it waits for the install"
rm -f "$root/tty"
touch "$root/running"
/usr/bin/script -q "$root/tty" "$script" link >/dev/null 2>&1 && fail "link should refuse while an install runs"
grep -q 'an install runs' "$root/tty" || fail "link under an install: $(cat "$root/tty")"
rm "$root/running" "$root/npm-slow"
wait "$ipid" || fail "the slow install: $(cat "$root/log")"
wait "$pid" || fail "serve after the install: $(cat "$root/log.s")"
[ "$(grep -c '^npm ci' "$root/calls")" = 1 ] && [ "$(grep -c '^server ' "$root/calls")" = 1 ] && ! grep -q '^start' "$root/calls" ||
  fail "one npm ci, then one start: $(cat "$root/calls")"
"$script" install >"$root/log" 2>&1 || fail "install after the Roam is gone: $(cat "$root/log")"
[ -z "$(find "$pin" -maxdepth 1 -name '.roam-host-*')" ] || fail "pin markers left behind: $(ls -A "$pin")"
: >"$root/calls"
hold "$pin"
# A trial with nothing installed cannot borrow what is not there.
mv "$pin/node_modules/.bin/pi-roam" "$pin/node_modules/.bin/pi-roam.away"
ROAM_HOST_DIR="$HOME/trial2" ROAM_HOST_PORT=18852 "$script" install >"$root/log" 2>&1 && fail "a trial should not pass without pi-roam"
mv "$pin/node_modules/.bin/pi-roam.away" "$pin/node_modules/.bin/pi-roam"
[ ! -s "$root/calls" ] || fail "npm ran: $(cat "$root/calls")"
release
# Not running: both install, npm ci in the pin folder, and the plugin is put right.
"$script" install >"$root/log" 2>&1 || fail "install once nothing runs from the pin folder: $(cat "$root/log")"
ROAM_HOST_DIR="$HOME/trial2" ROAM_HOST_PORT=18852 "$script" install >"$root/log" 2>&1 || fail "trial install once nothing runs"
[ "$(grep -c "^npm ci --ignore-scripts --no-audit --no-fund in $pin\$" "$root/calls")" = 2 ] || fail "npm ci: $(cat "$root/calls")"
cmp -s "$plugin_src/plugin/plugin.ts" "$data/plugins/roam-host-address/plugin.ts" || fail "install should put the plugin right"
[ -z "$(find "$data/plugins" -name '*.new*')" ] || fail "install left a half-written plugin file"
# Another version's Roam runs from its own folder (the upgrade: the old one keeps
# running while the new one is installed beside it): that does not stop this install.
cp "$pin/node_modules/.bin/held" "$app/node_modules/.bin/held"
hold "$app"
: >"$root/calls"
"$script" install >"$root/log" 2>&1 || fail "another pin folder's Roam should not stop this install: $(cat "$root/log")"
[ "$(cat "$root/calls")" = "npm ci --ignore-scripts --no-audit --no-fund in $pin" ] || fail "npm ci beside another pin: $(cat "$root/calls")"
release
# A process list that cannot be read is no answer.
printf '%s\n' '#!/bin/sh' 'exit 1' >"$bin/ps"
chmod +x "$bin/ps"
: >"$root/calls"
"$script" install >"$root/log" 2>&1 && fail "install should refuse when it cannot list processes"
grep -q 'cannot list processes' "$root/log" || fail "should say it cannot list processes: $(cat "$root/log")"
[ ! -s "$root/calls" ] || fail "npm ran without a process list"
rm "$bin/ps"

echo "roam-host: ok"
