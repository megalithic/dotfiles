#!/usr/bin/env bash
# executor-apps: check reports missing and drifted apps; sync creates a
# missing app and deploys one whose source differs, and leaves a matching one
# alone. mise, curl and executor are stubs; the stub keeps app state in files.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/executor-apps"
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
  output="$("$script" "$@" 2>&1)" && status=0 || status=$?
}

export HOME="$test_root/home" XDG_CONFIG_HOME="$test_root/home/.config"
export EXECUTOR_APPS_DIR="$test_root/apps" STATE="$test_root/state"
bin="$test_root/bin"
mkdir -p "$HOME" "$bin" "$STATE" "$EXECUTOR_APPS_DIR/lucid"
export PATH="$bin:$PATH"

printf '%s\n' '#!/usr/bin/env bash' "echo $bin/executor" >"$bin/mise"
printf '%s\n' '#!/usr/bin/env bash' 'exit 0' >"$bin/curl"
# Stub: apps list|source|create|deploy over $STATE/<id>/ (a copy of the source).
cat >"$bin/executor" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[ "$1" = apps ] || exit 2
[ -n "${EXECUTOR_API_KEY:-}" ] || { echo "no key" >&2; exit 1; }
cmd="$2"; shift 2
while [ $# -gt 0 ]; do
  case "$1" in
    --app) app="$2"; shift 2 ;;
    --files) files="$2"; shift 2 ;;
    --name|--host|--message|--commit) shift 2 ;;
    *) exit 2 ;;
  esac
done
listing() {
  (cd "$1" && for f in *; do jq -n --arg path "$f" --rawfile content "$f" '{path: $path, content: $content}'; done) | jq -s .
}
case "$cmd" in
  list)
    for d in "$STATE"/*/; do if [ -d "$d" ]; then jq -n --arg id "$(basename "$d")" '{id: $id, slug: "lucid", owner: "local"}'; fi; done | jq -s . ;;
  source) jq -n --argjson files "$(listing "$STATE/$app")" '{revision: {commit: "c0ffee"}, files: $files}' ;;
  create) mkdir -p "$STATE/app_1" && cp "$files"/* "$STATE/app_1/" && echo create >>"$STATE.log" && echo '{"id":"app_1"}' ;;
  deploy) [ -n "${files:-}" ] && cp "$files"/* "$STATE/$app/"; echo "deploy $app" >>"$STATE.log" ;;
esac
EOF
chmod +x "$bin/mise" "$bin/curl" "$bin/executor"

printf 'export default 1;\n' >"$EXECUTOR_APPS_DIR/lucid/index.ts"
printf '{"name":"lucid"}\n' >"$EXECUTOR_APPS_DIR/lucid/package.json"

run check
[ "$status" -eq 1 ] && [[ "$output" == *"missing"*"api_key"* ]] || fail "check without a key"

mkdir -p "$XDG_CONFIG_HOME/executor"
printf 'key-0123456789abcdef0123456789abcdef\n' >"$XDG_CONFIG_HOME/executor/api_key"

run check
[ "$status" -eq 1 ] && [[ "$output" == *"lucid is not installed"* ]] || fail "check on a missing app"
[ ! -e "$STATE.log" ] || fail "check changed something"

run sync
[ "$status" -eq 0 ] && [[ "$output" == *"lucid created and deployed"* ]] || fail "sync creates"
[ "$(cat "$STATE.log")" = $'create\ndeploy app_1' ] || fail "create calls: $(cat "$STATE.log")"

run check
[ "$status" -eq 0 ] && [[ "$output" == *"lucid matches"* ]] || fail "check after sync"

run sync
[ "$(wc -l <"$STATE.log")" -eq 2 ] || fail "sync redeployed a matching app"

printf 'export default 2;\n' >"$EXECUTOR_APPS_DIR/lucid/index.ts"
run check
[ "$status" -eq 1 ] && [[ "$output" == *"lucid differs"* ]] || fail "check on drift"
run sync
[ "$status" -eq 0 ] && [[ "$output" == *"lucid deployed"* ]] || fail "sync on drift"
[ "$(cat "$STATE/app_1/index.ts")" = "export default 2;" ] || fail "deployed source"

echo "executor-apps: ok"
