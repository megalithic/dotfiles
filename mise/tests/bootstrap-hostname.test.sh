#!/usr/bin/env bash
# bootstrap.sh's hostname step (bin/set-hostname runs the same one): each of macOS's four
# names is checked on its own and only the ones that differ are set. sudo, scutil,
# defaults, uname and hostname are stubs: the fake names live in files, and every sudo
# call is recorded. Nothing real is renamed.
set -euo pipefail

bootstrap="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/bootstrap.sh"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/bin" "$root/names"
fail() {
  echo "FAIL: $1" >&2
  printf '%s\n' "${out:-}" >&2
  exit 1
}

cat >"$root/bin/scutil" <<'STUB'
#!/bin/sh
case "$1" in
  --get) [ -f "$NAMES/$2" ] && cat "$NAMES/$2" || { echo "$2: not set" >&2; exit 1; } ;;
  --set) [ -n "${VIA_SUDO:-}" ] || { echo "scutil --set without sudo" >&2; exit 1; }; printf '%s\n' "$3" >"$NAMES/$2" ;;
  *) exit 64 ;;
esac
STUB
cat >"$root/bin/defaults" <<'STUB'
#!/bin/sh
[ "$2" = /Library/Preferences/SystemConfiguration/com.apple.smb.server ] && [ "$3" = NetBIOSName ] || exit 64
case "$1" in
  read) [ -f "$NAMES/NetBIOSName" ] && cat "$NAMES/NetBIOSName" || exit 1 ;;
  write) [ -n "${VIA_SUDO:-}" ] && [ "$4" = -string ] || exit 1; printf '%s\n' "$5" >"$NAMES/NetBIOSName" ;;
esac
STUB
cat >"$root/bin/sudo" <<'STUB'
#!/bin/sh
echo "$*" >>"$CALLS"
VIA_SUDO=1 exec "$@"
STUB
cat >"$root/bin/uname" <<'STUB'
#!/bin/sh
[ "$1" = -n ] || { echo Darwin; exit 0; }
[ -f "$NAMES/HostName" ] && cat "$NAMES/HostName" || echo corp-asset-42.lan
STUB
cat >"$root/bin/hostname" <<'STUB'
#!/bin/sh
cat "$NAMES/HostName"
STUB
chmod +x "$root/bin/"*
export PATH="$root/bin:$PATH" NAMES="$root/names" CALLS="$root/calls"
unset HOST BOOTSTRAP_LIB

# names <ComputerName> <LocalHostName> <HostName> <NetBIOSName>; "-" leaves one unset.
names() {
  rm -f "$NAMES"/* "$CALLS"
  local key
  for key in ComputerName LocalHostName HostName NetBIOSName; do
    [[ $1 == - ]] || printf '%s\n' "$1" >"$NAMES/$key"
    shift
  done
}
# bootstrap [args]: argument parsing, then setup_host, the one function bootstrap.sh itself
# runs for the hostname step, so a guard put back around the names fails here.
bootstrap() {
  out="$(BOOTSTRAP_LIB=1 sh -c '. "$0"; parse_args "$@"; setup_host; echo "HOST=$HOST MISE_ENV=$MISE_ENV"' "$bootstrap" "$@" 2>&1)" ||
    fail "bootstrap $* exited $?"
}
calls() { [[ -f $CALLS ]] && cat "$CALLS" || true; }
all_are() {
  local key
  for key in ComputerName LocalHostName HostName NetBIOSName; do
    [[ $(cat "$NAMES/$key") == "$1" ]] || fail "$key is $(cat "$NAMES/$key"), want $1"
  done
}
smb=/Library/Preferences/SystemConfiguration/com.apple.smb.server

# All four match (NetBIOS in upper case, as macOS stores it): nothing is set, no sudo.
names tinbox tinbox tinbox TINBOX
bootstrap --host tinbox
[[ -z $(calls) ]] || fail "all names match, yet sudo ran: $(calls)"
[[ $out == *"macOS names already tinbox"* ]] || fail "no 'already' line"

# Only HostName is right: the bug this covers. The other three are set, HostName is not.
names "Corp Asset 42" Corp-Asset-42 tinbox CORP-ASSET-42
bootstrap --host tinbox
want="scutil --set ComputerName tinbox
scutil --set LocalHostName tinbox
defaults write $smb NetBIOSName -string tinbox"
[[ $(calls) == "$want" ]] || fail "expected three names set, got: $(calls)"
all_are tinbox
[[ $out == *"ComputerName: Corp Asset 42 -> tinbox"* && $out == *"LocalHostName: Corp-Asset-42 -> tinbox"* &&
  $out == *"NetBIOSName: CORP-ASSET-42 -> tinbox"* ]] || fail "changed names not reported"
[[ $out != *"HostName: tinbox"* && $out != *already* ]] || fail "HostName reported as changed"

# All wrong, one of them unset: all four are set.
names "Corp Asset 42" Corp-Asset-42 - CORP-ASSET-42
bootstrap --host tinbox
[[ $(calls | wc -l) -eq 4 && $(calls) == *"scutil --set HostName tinbox"* ]] || fail "expected four names set, got: $(calls)"
all_are tinbox
[[ $out == *"HostName: (not set) -> tinbox"* ]] || fail "unset HostName not reported"

# --host is normalized before it is compared or written.
names tinbox tinbox tinbox TINBOX
bootstrap --force --host "Tin Box.local"
[[ $out == *"HOST=tin-box-local MISE_ENV=tin-box-local"* ]] || fail "--host not normalized"
[[ $(calls | wc -l) -eq 4 ]] || fail "expected four names set, got: $(calls)"
all_are tin-box-local

# A second run after a rename changes nothing.
bootstrap --host tin-box-local
[[ $(calls | wc -l) -eq 4 ]] || fail "second run set names again: $(calls)"

# bin/set-hostname runs the same step: with only HostName right it sets the other three.
names "Corp Asset 42" Corp-Asset-42 tinbox CORP-ASSET-42
out="$("$(dirname "$bootstrap")/bin/set-hostname" Tinbox 2>&1)" || fail "set-hostname exited $?"
[[ $(calls | wc -l) -eq 3 && $(calls) != *"--set HostName"* ]] || fail "set-hostname: expected three names set, got: $(calls)"
all_are tinbox
out="$("$(dirname "$bootstrap")/bin/set-hostname" 2>&1)" || fail "set-hostname without a name exited $?"
[[ $(calls | wc -l) -eq 3 && $out == *"macOS names already tinbox"* ]] || fail "set-hostname without a name changed something: $(calls)"

echo "ok bootstrap-hostname"
