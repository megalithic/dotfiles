#!/usr/bin/env bash
# caddy-launchd --print: renders the mess.sh Caddyfile from a hub map, refuses
# names that would shadow Ultimate paths, and routes every request through the
# owner gate first. The routing runs in a plain Caddy (no tailscale or DNS
# plugins): the gate becomes a header check in the same place, the sites plain
# HTTP on loopback. tailscale is a stub; jq is the real one. A `port` name
# (shade: a service that is no hub) renders one proxied site behind that gate
# and changes no other byte; so does a `to` name (roam: a second address for
# shade), which renders one gated redirect to the other top-level name.
set -euo pipefail

launcher="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/caddy-launchd"
jq="$(command -v jq || mise which jq)"
# Plain Caddy for the routing checks; a caddy on PATH may be a mise shim with no version.
caddy="$(MISE_AUTO_INSTALL=false mise where aqua:caddyserver/caddy@2.11.9 2>/dev/null)/caddy" || true
test_root="$(mktemp -d)"
caddy_pid=
cleanup() {
  [ -n "$caddy_pid" ] && kill "$caddy_pid" 2>/dev/null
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
  [ -f "$test_root/caddy.log" ] && tail -5 "$test_root/caddy.log" >&2
  exit 1
}

export HOME="$test_root/home"
bin="$test_root/bin"
map_dir="$test_root/dots/home/.ultimate/extensions/mess"
mkdir -p "$HOME" "$bin" "$map_dir"
ln -s "$jq" "$bin/jq"
export PATH="$bin:/usr/bin:/bin"
export DOTFILES_DIR="$test_root/dots" CADDY_TAILSCALE="$bin/tailscale"
# Caddy keeps its autosave and storage under these; keep them in the test root.
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
printf '%s\n' '#!/usr/bin/env bash' \
  "echo '{\"MagicDNSSuffix\":\"tail1234.ts.net\",\"Self\":{\"UserID\":7},\"User\":{\"7\":{\"LoginName\":\"owner@example.com\"}}}'" \
  >"$bin/tailscale"
chmod +x "$bin/tailscale"

# map <workbookpro hubs json> [main] [names json] [megabookpro alias]: writes a two-machine map.
hub_names='{"mega":{"machine":"workbookpro","hub":"swifties"}}'
names='{"mega":{"machine":"workbookpro","hub":"swifties"},"shade":{"machine":"workbookpro","port":18850}}'
to_names="${names%\}},\"roam\":{\"to\":\"shade\"}}"
map() {
  local main=${2:-dotfiles} tops=${3:-$names} alias=${4:-mbp}
  cat >"$map_dir/hubs.json" <<EOF
{"domain":"mess.sh","server":"megabookpro","names":$tops,"machines":{
  "megabookpro":{"alias":"$alias","main":"dotfiles","hubs":{"dotfiles":{"root":"~/.dotfiles","serve":4749}}},
  "workbookpro":{"alias":"work","aliases":["wbp"],"main":"$main","hubs":$1}}}
EOF
}
render() {
  output="$("$launcher" --print 2>&1)" && status=0 || status=$?
}

good='{"dotfiles":{"root":"~/.dotfiles","serve":4749},"provider-portal":{"root":"~/p","serve":4748,"aliases":["spp","provider_portal"]},"swifties":{"root":"~/s","serve":4747}}'

# Each bad hub map fails on its own check: no top-level names, so nothing else refuses it first.
shape="hub names and aliases must be lowercase"
shadow="shadows an Ultimate path"
for case in \
  "{\"dotfiles\":{\"root\":\"~\",\"serve\":1,\"aliases\":[\"api\"]}}|$shadow" \
  "{\"dotfiles\":{\"root\":\"~\",\"serve\":1,\"aliases\":[\"_hubs\"]}}|$shape" \
  "{\"dotfiles\":{\"root\":\"~\",\"serve\":1,\"aliases\":[\"Spp\"]}}|$shape" \
  "{\"dotfiles\":{\"root\":\"~\",\"serve\":1,\"aliases\":[\"favicon.svg\"]}}|$shape" \
  "{\"dotfiles\":{\"root\":\"~\",\"serve\":1},\"x\":{\"root\":\"~\",\"serve\":2,\"aliases\":[\"dotfiles\"]}}|duplicate hub name or alias" \
  "{\"dotfiles\":{\"root\":\"~\",\"serve\":1},\"assets\":{\"root\":\"~\",\"serve\":2}}|$shadow"; do
  IFS='|' read -r bad want <<<"$case"
  map "$bad" dotfiles '{}'
  render
  [ "$status" -ne 0 ] || fail "should refuse $bad"
  [[ $output == *"$want"* ]] || fail "$bad: want \"$want\""
done
map "$good" nope '{}'
render
[ "$status" -ne 0 ] || fail "should refuse a main that names no hub"
[[ $output == *"main must name one of its hubs"* ]] || fail "main message"
# Machine names, machine aliases and top-level names share the first label.
repeat="repeats a machine, alias or name"
missing="must point at a hub of a machine in the map, or instead at one port"
label="machine aliases and names must be lowercase"
mixed="a name with \`to\` takes no machine, hub or port"
self="a name cannot redirect to itself"
target="\`to\` must be another top-level name in the map"
chain="\`to\` must not point at a name that is itself a \`to\` name"
shade='"shade":{"machine":"workbookpro","port":18850}'
for case in \
  "{\"work\":{\"machine\":\"workbookpro\",\"hub\":\"swifties\"}}|mbp|$repeat" \
  "{\"megabookpro\":{\"machine\":\"workbookpro\",\"hub\":\"swifties\"}}|mbp|$repeat" \
  "{\"mega\":{\"machine\":\"workbookpro\",\"hub\":\"swifties\"}}|mega|$repeat" \
  "{\"mega\":{\"machine\":\"workbookpro\",\"hub\":\"swifties\"}}|wbp|$repeat" \
  "{\"mega\":{\"machine\":\"workbookpro\",\"hub\":\"nope\"}}|mbp|$missing" \
  "{\"mega\":{\"machine\":\"nope\",\"hub\":\"swifties\"}}|mbp|$missing" \
  "{\"Mega\":{\"machine\":\"workbookpro\",\"hub\":\"swifties\"}}|mbp|$label" \
  "{\"shade\":{\"machine\":\"nope\",\"port\":18850}}|mbp|$missing" \
  "{\"shade\":{\"machine\":\"workbookpro\",\"port\":18850,\"hub\":\"swifties\"}}|mbp|$missing" \
  "{\"shade\":{\"machine\":\"workbookpro\",\"port\":0}}|mbp|$missing" \
  "{\"shade\":{\"machine\":\"workbookpro\",\"port\":70000}}|mbp|$missing" \
  "{\"shade\":{\"machine\":\"workbookpro\",\"port\":1.5}}|mbp|$missing" \
  "{\"shade\":{\"machine\":\"workbookpro\",\"port\":\"18850 {\"}}|mbp|$missing" \
  "{\"shade\":{\"machine\":\"workbookpro\"}}|mbp|$missing" \
  "{\"work\":{\"machine\":\"workbookpro\",\"port\":18850}}|mbp|$repeat" \
  "{$shade,\"roam\":{\"to\":\"shade\",\"hub\":\"swifties\"}}|mbp|$mixed" \
  "{$shade,\"roam\":{\"to\":\"shade\",\"port\":18850}}|mbp|$mixed" \
  "{$shade,\"roam\":{\"to\":\"shade\",\"machine\":\"workbookpro\"}}|mbp|$mixed" \
  "{$shade,\"roam\":{\"to\":\"shade\",\"note\":\"x\"}}|mbp|$mixed" \
  "{$shade,\"roam\":{\"to\":\"roam\"}}|mbp|$self" \
  "{$shade,\"roam\":{\"to\":\"nope\"}}|mbp|$target" \
  "{$shade,\"roam\":{\"to\":\"work\"}}|mbp|$target" \
  "{$shade,\"roam\":{\"to\":\"workbookpro\"}}|mbp|$target" \
  "{$shade,\"roam\":{\"to\":\"shade.mess.sh\"}}|mbp|$target" \
  "{$shade,\"roam\":{\"to\":7}}|mbp|$target" \
  "{$shade,\"roam\":{\"to\":null}}|mbp|$target" \
  "{$shade,\"roam\":{\"to\":\"also\"},\"also\":{\"to\":\"shade\"}}|mbp|$chain" \
  "{\"roam\":{\"to\":\"also\"},\"also\":{\"to\":\"roam\"}}|mbp|$chain" \
  "{$shade,\"Roam\":{\"to\":\"shade\"}}|mbp|$label" \
  "{$shade,\"wbp\":{\"to\":\"shade\"}}|mbp|$repeat" \
  "{}|Mbp|$label"; do
  IFS='|' read -r bad_names bad_alias want <<<"$case"
  map "$good" dotfiles "$bad_names" "$bad_alias"
  render
  [ "$status" -ne 0 ] || fail "should refuse names $bad_names with megabookpro alias $bad_alias"
  [[ $output == *"$want"* ]] || fail "names $bad_names, alias $bad_alias: want \"$want\""
done

map "$good" dotfiles "$hub_names"
render
[ "$status" -eq 0 ] || fail "render without a port name"
before="$output"
map "$good"
render
[ "$status" -eq 0 ] || fail "render"
config="$output"
output=
# A port name is one site: the owner gate first, then the proxy with the mess.sh
# Host kept and nothing buffered (server-sent events); Caddy upgrades WebSockets
# by itself. Every other line renders as it did without the name.
shade_site='
shade.mess.sh {
	import tls
	route {
		import gate
		reverse_proxy https://workbookpro.tail1234.ts.net:18850 {
			header_up Host {http.request.hostport}
			flush_interval -1
			transport http {
				tls_server_name workbookpro.tail1234.ts.net
			}
		}
	}
}'
[[ $config == *"$shade_site"* ]] || fail "the port name's site is not the gated proxy"
[ "${config/"$shade_site"$'\n'/}" = "$before" ] || fail "the port name changed more than its own site: $(diff <(echo "$before") <(echo "$config"))"
[[ $config != *"*.shade.mess.sh"* ]] || fail "a port name got a wildcard site"
[ "$(grep -c 'shade' <<<"$config")" -eq 1 ] || fail "the port name shows outside its own site"
# A `to` name is one site too: the owner gate first, then a redirect to the other
# top-level name with the path and query kept. Every other line renders as it did.
without="$config"
map "$good" dotfiles "$to_names"
render
[ "$status" -eq 0 ] || fail "render with a to name"
config="$output"
output=
roam_site='
roam.mess.sh {
	import tls
	route {
		import gate
		redir https://shade.mess.sh{uri}
	}
}'
[[ $config == *"$roam_site"* ]] || fail "the to name's site is not the gated redirect"
[ "${config/"$roam_site"$'\n'/}" = "$without" ] || fail "the to name changed more than its own site: $(diff <(echo "$without") <(echo "$config"))"
[[ $config != *"*.roam.mess.sh"* ]] || fail "a to name got a wildcard site"
[ "$(grep -c 'roam' <<<"$config")" -eq 1 ] || fail "the to name shows outside its own site"
[[ $config != *"spp_"* && $config != *"provider_portal.workbookpro"* ]] || fail "an underscore alias became a hostname"

# The committed map renders: mega and work are one gated redirect to shade each,
# and work, a top-level name and no machine alias, has no wildcard site.
committed="$(DOTFILES_DIR="$(dirname "$launcher")/../.." "$launcher" --print 2>&1)" || fail "the committed map does not render: $committed"
for name in mega work; do
  [[ $committed == *"
$name.mess.sh {
	import tls
	route {
		import gate
		redir https://shade.mess.sh{uri}
	}
}"* ]] || fail "committed map: $name.mess.sh is not the gated redirect to shade"
  [[ $committed != *"*.$name.mess.sh"* ]] || fail "committed map: $name.mess.sh has a wildcard site"
done
[[ $committed == *"*.wbp.mess.sh, wbp.mess.sh {"* ]] || fail "committed map: the wbp machine alias is gone"

if [ ! -x "$caddy" ]; then
  echo "caddy-launchd: render ok; routing skipped (no plain caddy: mise install aqua:caddyserver/caddy@2.11.9)"
  exit 0
fi

# Plain-Caddy stand-ins: the gate admits only X-Owner: owner@example.com, the
# upstream is one local backend, the sites listen on plain HTTP.
port=18443
backend=18444
{
  printf '{\n\tadmin off\n\tauto_https off\n\tdefault_bind 127.0.0.1\n}\n'
  printf '(tls) {\n}\n(gate) {\n\t@stranger not header X-Owner owner@example.com\n\trespond @stranger 403\n}\n'
  printf ':%s {\n\trespond "backend {host}{uri}"\n}\n' "$backend"
  sed -n '/^(gate) {/,$p' <<<"$config" | sed '1,/^}/d' |
    sed -E "s#^(\*\.[a-z.]+), ([a-z.]+) \{#http://\1:$port, http://\2:$port {#; s#^([a-z0-9-]+\.mess\.sh) \{#http://\1:$port {#" |
    sed -E "s#reverse_proxy https://[^ ]+#reverse_proxy http://127.0.0.1:$backend#; /transport http \{/,/^\t+\}/d"
} >"$test_root/Caddyfile"
"$caddy" run --config "$test_root/Caddyfile" --adapter caddyfile >"$test_root/caddy.log" 2>&1 &
caddy_pid=$!
for _ in $(seq 50); do
  curl -s -o /dev/null "http://127.0.0.1:$port" && break
  sleep 0.1
done

# check <owner?> <url> <status> <location or body substring>
check() {
  local who=$1 url=$2 want=$3 expect=$4 host got
  host="${url#http://}"
  host="${host%%/*}"
  got="$(curl -s -o "$test_root/body" -w '%{http_code} %{redirect_url}' \
    --resolve "$host:$port:127.0.0.1" ${who:+-H "X-Owner: $who"} "${url/$host/$host:$port}")" || true
  [ "${got%% *}" = "$want" ] || fail "$url: $got (want $want)"
  if [ "$want" = 302 ]; then
    [ "${got#* }" = "$expect" ] || fail "$url: redirect ${got#* } (want $expect)"
  elif [ -n "$expect" ]; then
    grep -qF "$expect" "$test_root/body" || fail "$url: body $(cat "$test_root/body") (want $expect)"
  fi
}
o=owner@example.com
w=workbookpro.mess.sh
check $o "http://$w/" 302 "https://dotfiles.$w/"
check $o "http://$w/?conversation=5" 302 "https://dotfiles.$w/?conversation=5"
check $o "http://$w/api/events" 302 "https://dotfiles.$w/api/events"
check $o "http://$w/spp" 302 "https://provider-portal.$w/"
check $o "http://$w/provider_portal/x?conversation=5" 302 "https://provider-portal.$w/?conversation=5"
check $o "http://$w/provider-portal/" 302 "https://provider-portal.$w/"
check $o "http://$w/swifties" 302 "https://swifties.$w/"
check $o "http://$w/sppx" 302 "https://dotfiles.$w/sppx"
check $o "http://$w/_hubs" 200 "(also /spp, /provider_portal)"
check $o "http://spp.$w/x?y=1" 302 "https://provider-portal.$w/x?y=1"
check $o "http://swifties.$w/x" 200 "backend swifties.$w/x"
check $o "http://nope.$w/" 404 ""
check $o "http://work.mess.sh/spp" 302 "https://$w/spp"
check $o "http://spp.work.mess.sh/" 302 "https://spp.$w/"
check $o "http://megabookpro.mess.sh/x" 302 "https://dotfiles.megabookpro.mess.sh/x"
check $o "http://wbp.mess.sh/spp" 302 "https://$w/spp"
check $o "http://spp.wbp.mess.sh/x" 302 "https://spp.$w/x"
check $o "http://mbp.mess.sh/x" 302 "https://megabookpro.mess.sh/x"
check $o "http://dotfiles.mbp.mess.sh/" 302 "https://dotfiles.megabookpro.mess.sh/"
check $o "http://mega.mess.sh/" 302 "https://swifties.$w/"
check $o "http://mega.mess.sh/x?conversation=5" 302 "https://swifties.$w/x?conversation=5"
[[ $config != *"*.mega.mess.sh"* ]] || fail "a top-level name got a wildcard site"
# The port name is proxied, not redirected, and the upstream sees the mess.sh Host.
check $o "http://shade.mess.sh/" 200 "backend shade.mess.sh/"
check $o "http://shade.mess.sh/x?y=1" 200 "backend shade.mess.sh/x?y=1"
check $o "http://x.shade.mess.sh/" 200 ""
[ ! -s "$test_root/body" ] || fail "a name under the port name reached a site: $(cat "$test_root/body")"
# The to name redirects to the other name's own address and is never proxied.
check $o "http://roam.mess.sh/" 302 "https://shade.mess.sh/"
check $o "http://roam.mess.sh/x/y?conversation=5&z=1" 302 "https://shade.mess.sh/x/y?conversation=5&z=1"
check $o "http://x.roam.mess.sh/" 200 ""
[ ! -s "$test_root/body" ] || fail "a name under the to name reached a site: $(cat "$test_root/body")"
# The gate runs before every proxy, redirect and the index.
for url in "http://$w/" "http://$w/spp" "http://$w/_hubs" "http://spp.$w/" "http://swifties.$w/" \
  "http://nope.$w/" "http://work.mess.sh/" "http://spp.work.mess.sh/" "http://wbp.mess.sh/" \
  "http://mbp.mess.sh/" "http://mega.mess.sh/" "http://shade.mess.sh/" "http://shade.mess.sh/x" \
  "http://roam.mess.sh/" "http://roam.mess.sh/x?y=1"; do
  check "" "$url" 403 ""
  check stranger@example.com "$url" 403 ""
done

echo "caddy-launchd: ok"
