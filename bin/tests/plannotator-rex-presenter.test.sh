#!/usr/bin/env bash
# bin/plannotator-rex-presenter and the pi launcher's wiring, against fake
# rex, terminal-browser, mise and fnox: Plannotator's protocol 1 in and out,
# the exact rex calls, and a not-ok answer (so Plannotator opens the browser)
# wherever the page must not go to a Rex split.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
PRESENTER="$root/bin/plannotator-rex-presenter"
tmp="$(realpath "$(mktemp -d)")"
trap 'rm -rf "$tmp"' EXIT
export CALLS="$tmp/calls"
mkdir -p "$tmp/fake"
cat >"$tmp/fake/rex" <<'EOF'
#!/usr/bin/env bash
printf 'rex' >>"$CALLS"; printf ' <%s>' "$@" >>"$CALLS"; echo >>"$CALLS"
default='{"block_ids":["b9"],"window_id":"w1"}'
[[ "$1" == split ]] && printf '%s\n' "${REX_SPLIT_OUT:-$default}"
exit "${REX_EXIT:-0}"
EOF
# shellcheck disable=SC2016 # fake scripts expand at their own run
printf '#!/usr/bin/env bash\necho "terminal-browser ran" >>"$CALLS"\n' >"$tmp/fake/terminal-browser"
# The launcher's helpers: mise names the binary, fnox reports what pi would get.
printf '#!/usr/bin/env bash\necho /fake/pi\n' >"$tmp/fake/mise"
# shellcheck disable=SC2016
printf '#!/usr/bin/env bash\nprintf "%%s|%%s\\n" "${PLANNOTATOR_PRESENTER-unset}" "$*"\n' >"$tmp/fake/fnox"
chmod +x "$tmp/fake/"*
base_path="$tmp/fake:$(dirname "$(command -v jq)"):/usr/bin:/bin"

pass=0
ok() {
  pass=$((pass + 1))
  printf 'ok %d - %s\n' "$pass" "$1"
}
fail() {
  printf 'not ok - %s\n' "$1" >&2
  cat "$CALLS" >&2 2>/dev/null || true
  exit 1
}
present='{"protocol":1,"action":"present","url":"http://localhost:19432/?x=1","kind":"annotate"}'
# Runs the presenter as Plannotator does: a clean env plus what the case sets.
run() {
  rm -f "$CALLS"
  env -i HOME="$tmp" CALLS="$CALLS" PATH="${RUN_PATH:-$base_path}" "$@" "$PRESENTER"
}
not_ok() { jq -e '.protocol == 1 and .ok == false and (.error | length > 0)' >/dev/null <<<"$1"; }

out="$(run REX_BLOCK=b1 REX_SESSION=s1 <<<"$present")"
[[ "$out" == '{"protocol":1,"ok":true,"handle":{"block":"b9","session":"s1"}}' ]] || fail "present answer: $out"
[[ "$(cat "$CALLS")" == "rex <split> <-b> <b1> <-s> <s1> <--split=right> <--focus=false> <--label> <Plannotator> <--shell=none> <--json> <--> <$tmp/fake/terminal-browser> <open> <http://localhost:19432/?x=1>" ]] ||
  fail "split arguments"
ok "present splits right of REX_BLOCK without focus and answers the block as handle"

out="$(run <<<'{"protocol":1,"action":"dismiss","handle":{"block":"b9","session":"s1"}}')"
[[ "$out" == '{"protocol":1,"ok":true}' ]] || fail "dismiss answer: $out"
[[ "$(cat "$CALLS")" == "rex <block> <close> <-s> <s1> <b9>" ]] || fail "close arguments"
ok "dismiss closes exactly the handle's block, even without REX_BLOCK in env"

out="$(run REX_BLOCK=b1 <<<"$present")"
[[ "$out" == '{"protocol":1,"ok":true,"handle":{"block":"b9"}}' ]] || fail "no-session answer: $out"
[[ "$(cat "$CALLS")" == "rex <split> <-b> <b1> <--split=right> "* ]] || fail "no-session split"
out="$(run <<<'{"protocol":1,"action":"dismiss","handle":{"block":"b9"}}')"
[[ "$(cat "$CALLS")" == "rex <block> <close> <b9>" ]] || fail "no-session close"
ok "without REX_SESSION neither call scopes a session"

for case in "outside Rex|" "tmux in Rex|REX_BLOCK=b1 TMUX=/tmp/tmux,1,0"; do
  read -r -a vars <<<"${case#*|}"
  out="$(run ${vars[@]+"${vars[@]}"} <<<"$present")"
  not_ok "$out" || fail "${case%%|*}: $out"
  [[ ! -e "$CALLS" ]] || fail "${case%%|*} called rex"
done
ok "outside Rex and in tmux: not ok, no rex call"

mkdir -p "$tmp/nobrowser" && ln -sf "$tmp/fake/rex" "$tmp/nobrowser/rex"
out="$(RUN_PATH="$tmp/nobrowser:$(dirname "$(command -v jq)"):/usr/bin:/bin" run REX_BLOCK=b1 <<<"$present")"
not_ok "$out" && [[ ! -e "$CALLS" ]] || fail "no terminal-browser: $out"
ok "without terminal-browser: not ok, no split"

out="$(run REX_BLOCK=b1 REX_EXIT=1 <<<"$present")"
not_ok "$out" || fail "split failure: $out"
out="$(run REX_BLOCK=b1 REX_SPLIT_OUT='{}' <<<"$present")"
not_ok "$out" || fail "no block id: $out"
out="$(run REX_EXIT=1 <<<'{"protocol":1,"action":"dismiss","handle":{"block":"b9"}}')"
not_ok "$out" || fail "close failure: $out"
ok "a failing or empty rex answer is not ok"

for request in 'not json' '{"protocol":1,"action":"nope"}' '{"protocol":1,"action":"dismiss","handle":null}' \
  '{"protocol":1,"action":"present","url":"file:///etc/passwd","kind":"plan"}' \
  '{"protocol":1,"action":"present","url":"-flag","kind":"plan"}'; do
  out="$(run REX_BLOCK=b1 <<<"$request")"
  not_ok "$out" || fail "bad request $request: $out"
  [[ ! -e "$CALLS" ]] || fail "bad request $request called rex"
done
ok "bad requests, unknown actions and non-http urls are refused before rex"

# The launcher, through a symlink as ~/.local/bin/pi is deployed.
ln -s "$root/home/.local/bin/pi" "$tmp/pi"
launch() { env -i HOME="$tmp" PATH="$base_path" "$@" "$tmp/pi" --flag 'two words'; }
[[ "$(launch REX_BLOCK=b1)" == "$PRESENTER|exec --replace -- /fake/pi --flag two words" ]] || fail "launcher in Rex: $(launch REX_BLOCK=b1)"
ok "pi in a Rex block sets PLANNOTATOR_PRESENTER to this repo's script"
[[ "$(launch)" == "unset|"* ]] || fail "launcher outside Rex"
[[ "$(launch REX_BLOCK=b1 TMUX=/tmp/tmux,1,0)" == "unset|"* ]] || fail "launcher in tmux"
[[ "$(launch REX_BLOCK=b1 PLANNOTATOR_PRESENTER=)" == "|"* ]] || fail "launcher overrode an explicit value"
ok "pi outside Rex, in tmux, or with PLANNOTATOR_PRESENTER set leaves it alone"

echo "1..$pass"
