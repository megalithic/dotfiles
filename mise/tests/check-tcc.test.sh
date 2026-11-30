#!/usr/bin/env bash
# check-tcc: missing grants from fake TCC databases, the log fallback when they are
# unreadable, and --open opening each pane once. `open` is a stub that records its args.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/check-tcc"
root="$(mktemp -d)"
trap 'trash "$root"' EXIT
fail() {
  echo "FAIL: $1" >&2
  printf '%s\n' "${out:-}" >&2
  exit 1
}

export HOME="$root/home" CHECK_TCC_AGENTS="$root/agents"
export CHECK_TCC_SYSTEM_DB="$root/system.db" CHECK_TCC_USER_DB="$root/user.db"
mkdir -p "$HOME/.cache" "$HOME/Library/Logs/voxl" "$CHECK_TCC_AGENTS" "$root/bin"
printf '#!/bin/sh\necho "$@" >>"%s/opened"\n' "$root" >"$root/bin/open"
chmod +x "$root/bin/open"
export PATH="$root/bin:$PATH"
for label in com.megadots.voxl io.swifties.notiwatch io.swifties.sup; do
  touch "$CHECK_TCC_AGENTS/dev.mise.$label.plist"
done

schema='create table access (service text, client text, client_type int, auth_value int)'
sqlite3 "$CHECK_TCC_SYSTEM_DB" "$schema;
  insert into access values ('kTCCServiceScreenCapture', '$HOME/.local/share/mise/installs/cargo-voxl-server/0.4.0/bin/voxl', 1, 2);
  insert into access values ('kTCCServiceAccessibility', '$HOME/.local/share/mise/installs/cargo-voxl-server/0.4.0/bin/voxl', 1, 2);
  insert into access values ('kTCCServiceSystemPolicyAllFiles', '$HOME/.local/bin/notiwatchd', 1, 2);
  insert into access values ('kTCCServiceAccessibility', '$HOME/.local/bin/notiwatchd', 1, 0);"
sqlite3 "$CHECK_TCC_USER_DB" "$schema"

# Readable databases: notiwatch's denied Accessibility and sup's absent one are missing.
status=0
out="$("$script")" || status=$?
[[ $status == 1 ]] || fail "missing grants should exit 1, got $status"
[[ $out == *"notiwatch: Accessibility missing"* ]] || fail "denied grant not reported"
[[ $out == *"sup: Accessibility missing"* ]] || fail "absent grant not reported"
[[ $out != *voxl* && $out != *"Full Disk"* ]] || fail "granted ones reported"
[[ $out != *aeroplay* ]] || fail "an agent not loaded here was checked"
[[ $out == *'open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"'* ]] ||
  fail "no open command printed"
[[ ! -e $root/opened ]] || fail "opened a pane without --open"

# --open: the shared Accessibility pane opens once.
"$script" --open >/dev/null || true
[[ $(cat "$root/opened") == "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" ]] ||
  fail "--open opened: $(cat "$root/opened")"

# All granted: exit 0.
sqlite3 "$CHECK_TCC_SYSTEM_DB" "update access set auth_value = 2;
  insert into access values ('kTCCServiceAccessibility', 'io.swifties.sup', 0, 2);"
out="$("$script")" || fail "all granted should exit 0"
[[ $out == *"[ok] privacy grants"* ]] || fail "no ok line"

# Unreadable databases: fall back to each app's log line.
export CHECK_TCC_SYSTEM_DB="$root/missing.db"
echo "[ERROR voxl::mac] Screen Recording permission is missing: allow voxl" >"$HOME/Library/Logs/voxl/stderr.log"
printf 'WARN cannot read db\nGrant Full Disk Access to this binary\n' >"$HOME/.cache/notiwatchd-stderr.log"
status=0
out="$("$script")" || status=$?
[[ $status == 1 ]] || fail "log fallback should exit 1, got $status"
[[ $out == *"not readable here"* ]] || fail "fallback not announced"
[[ $out == *"voxl: Screen Recording missing"* ]] || fail "voxl log line not reported"
[[ $out == *"notiwatch: Full Disk Access missing"* ]] || fail "notiwatchd log line not reported"
[[ $out == *"voxl: Accessibility unknown"* ]] || fail "grant without a log line not shown as unknown"
[[ $out == *"sup: Accessibility unknown"* ]] || fail "sup without its log not shown as unknown"

# Unreadable databases and no log lines: unknown, never reported healthy.
trash "$HOME/Library/Logs/voxl/stderr.log" "$HOME/.cache/notiwatchd-stderr.log"
out="$("$script")" || fail "unknown grants alone should exit 0"
[[ $out == *"notiwatch: Full Disk Access unknown"* ]] || fail "grant with a missing log not unknown"
[[ $out != *"[ok]"* ]] || fail "unknown grants reported healthy"

echo "check-tcc tests passed"
