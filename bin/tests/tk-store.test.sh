#!/usr/bin/env bash
# Offline shared ticket store checks: bash bin/tests/tk-store.test.sh
set -euo pipefail
BIN="$(cd "$(dirname "$0")/.." && pwd)"
ASANA="$BIN/../home/.pi/agent/skills/asana/scripts/asana.mjs"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
tmp="$(cd "$tmp" && pwd -P)"
pass=0
ok() {
  pass=$((pass + 1))
  printf 'ok %d - %s\n' "$pass" "$1"
}
fail() {
  printf 'not ok - %s\n' "$1" >&2
  exit 1
}
export TICKETS_HOME="$tmp/stores" PATH="$BIN:$PATH"
unset TICKETS_DIR

repo="$tmp/demo"
git init -q -b main "$repo"
git -C "$repo" config user.name demo
git -C "$repo" config user.email demo@example.invalid
printf '.worktrees/\n' >"$repo/.gitignore"
git -C "$repo" add .gitignore
git -C "$repo" -c commit.gpgsign=false -c user.email=demo@example.invalid -c user.name=demo commit -qm init
git -C "$repo" worktree add -q --detach "$repo/.worktrees/inside" HEAD
git -C "$repo" worktree add -q --detach "$tmp/outside" HEAD
cd "$repo"
if out="$(tk dir)"; then
  fail "dir succeeded without tickets: $out"
else
  [ "$?" -eq 1 ] && [ -z "$out" ] || fail "dir should exit 1 with no stdout"
fi
[ ! -e "$TICKETS_HOME" ] || fail "dir created the store"
ok "dir without --create exits 1 with no stdout when nothing exists"

store="$(tk dir --create)"
expected_hash="$(printf '%s' "$repo" | shasum -a 256)"
[ "$store" = "$TICKETS_HOME/demo-${expected_hash:0:8}" ] || fail "wrong store key: $store"
[ "$(cd "$repo/.worktrees/inside" && tk dir --create)" = "$store" ] &&
  [ "$(cd "$tmp/outside" && tk dir --create)" = "$store" ] || fail "worktrees resolved different stores"
ok "main, nested worktree and external worktree share the main checkout store"

id="$(cd "$repo/.worktrees/inside" && tk create 'Example task')"
[ -f "$store/$id.md" ] || fail "ticket was not created in the store"
[ -z "$(git status --porcelain)" ] &&
  [ -z "$(git -C "$repo/.worktrees/inside" status --porcelain)" ] &&
  [ -z "$(git -C "$tmp/outside" status --porcelain)" ] || fail "tk dirtied a checkout"
[ -z "$(fd -H -I -td '^\.tickets$' "$repo" "$tmp/outside")" ] || fail "tk created .tickets inside a checkout"
ok "create in a worktree writes only to the external store and leaves git clean"

out="$(cd "$tmp/outside" && tk ls)"
[[ "$out" == *"$id"* && "$out" == *'Example task'* ]] || fail "other worktree cannot list ticket: $out"
ok "a ticket created in worktree A is listed in worktree B"

cat >"$store/.asana.json" <<EOF
{"linked":[{"gid":"1111111111111111","name":"Example task","ticket_id":"$id","completed":false}]}
EOF
out="$(cd "$tmp/outside" && node "$ASANA" status)"
node -e '
const s = JSON.parse(process.argv[1]);
const e = s.linked[0];
if (s.linked.length !== 1 || e.gid !== "1111111111111111" ||
    e.ticket_id !== process.argv[2] || e.name !== "Example task" || e.local_status !== "open") process.exit(1);
' "$out" "$id" || fail "Asana status did not read store link and ticket offline: $out"
ok "Asana status from a worktree reads the store link file and local ticket offline"

legacy="$tmp/legacy"
git init -q -b main "$legacy"
mkdir -p "$legacy/.tickets" "$legacy/sub"
[ "$(cd "$legacy/sub" && tk dir)" = "$legacy/.tickets" ] || fail "legacy folder did not resolve"
[ "$(cd "$legacy/sub" && tk dir --create)" = "$legacy/.tickets" ] || fail "--create abandoned legacy folder"
ok "a repo without a store retains legacy walk-up discovery"

legacy_hash="$(printf '%s' "$legacy" | shasum -a 256)"
legacy_store="$TICKETS_HOME/legacy-${legacy_hash:0:8}"
mkdir -p "$legacy_store"
[ "$(cd "$legacy/sub" && tk dir)" = "$legacy_store" ] || fail "store did not beat legacy folder"
ok "an existing store wins over a legacy .tickets folder"

mkdir -p "$tmp/override"
[ "$(cd "$legacy/sub" && TICKETS_DIR="$tmp/override" tk dir)" = "$tmp/override" ] || fail "override did not win"
[ "$(cd "$legacy/sub" && TICKETS_DIR="$tmp/override" tk dir --create)" = "$tmp/override" ] || fail "--create ignored override"
ok "TICKETS_DIR overrides both store and legacy folder"

mkdir -p "$tmp/plain"
cd "$tmp/plain"
id="$(tk create 'Example task' -a demo)"
[ -f ".tickets/$id.md" ] && [ "$(tk dir)" = "$tmp/plain/.tickets" ] || fail "non-git create no longer uses ./.tickets"
ok "outside git create still uses ./.tickets"

echo "all $pass checks passed"
