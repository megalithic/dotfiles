#!/usr/bin/env bash
# launchd-revive reloads only dev.mise.* agents that exited EX_CONFIG and whose program
# now exists. launchctl is a stub: `print` reads a fake last exit per label, and
# bootout/bootstrap are recorded.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/launchd-revive"
root="$(mktemp -d)"
trap 'trash "$root"' EXIT
fail() {
  echo "FAIL: $1" >&2
  printf '%s\n' "${out:-}" >&2
  exit 1
}

agents="$root/agents"
mkdir -p "$agents" "$root/bin" "$root/exit"
cat >"$root/bin/launchctl" <<EOF
#!/bin/sh
case \$1 in
  print) code=\$(cat "$root/exit/\${2##*/}" 2>/dev/null) || exit 113
    printf 'gui/501/%s = {\n\tstate = spawn scheduled\n\tlast exit code = %s\n}\n' "\${2##*/}" "\$code" ;;
  *) echo "\$*" >>"$root/calls" ;;
esac
EOF
chmod +x "$root/bin/launchctl"
printf '#!/bin/sh\nexec sleep 1\n' >"$root/present"
chmod +x "$root/present"

agent() { # label, program, fake last exit ("" = not loaded)
  plutil -create xml1 "$agents/dev.mise.$1.plist"
  plutil -insert Label -string "dev.mise.$1" "$agents/dev.mise.$1.plist"
  plutil -insert ProgramArguments -array "$agents/dev.mise.$1.plist"
  plutil -insert ProgramArguments.0 -string "$2" "$agents/dev.mise.$1.plist"
  [[ -z $3 ]] || printf '%s' "$3" >"$root/exit/dev.mise.$1"
}
agent dead "$root/present" "78: EX_CONFIG"
agent still-missing "$root/absent" "78: EX_CONFIG"
agent running "$root/present" "(never exited)"
agent crashed "$root/present" "1"
agent unloaded "$root/present" ""

out="$(PATH="$root/bin:$PATH" LAUNCHD_REVIVE_DIR="$agents" "$script")" || fail "exit $?"
[[ $out == *"dev.mise.dead exited EX_CONFIG; reloading it"* ]] || fail "dead agent not logged"
[[ $out == *"dev.mise.still-missing exited EX_CONFIG and $root/absent is still missing"* ]] ||
  fail "missing program not logged"
[[ $(cat "$root/calls") == "bootout gui/$(id -u)/dev.mise.dead
bootstrap gui/$(id -u) $agents/dev.mise.dead.plist" ]] || fail "launchctl calls: $(cat "$root/calls")"

echo "launchd-revive tests passed"
