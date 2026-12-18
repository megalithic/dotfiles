#!/usr/bin/env bash
# mega-launchd: waits while another mega runs, then runs the fork's launcher
# with `start`, in mise's environment. mise and the launcher are stubs.
set -euo pipefail

launcher="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/mega-launchd"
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
  [ -f "$test_root/log" ] && cat "$test_root/log" >&2
  exit 1
}

bin="$test_root/bin"
mkdir -p "$bin"
# `mise env -s bash` puts the stubs first and marks the environment.
printf '%s\n' '#!/usr/bin/env bash' \
  '[ "$1 $2 $3" = "env -s bash" ] || exit 2' \
  "echo \"export PATH='$bin':\\\"\\\$PATH\\\" FROM_MISE=yes\"" >"$bin/mise"
# The stub launcher: `status` succeeds while $test_root/running exists; anything
# else records its arguments and what it inherited.
printf '%s\n' '#!/bin/sh' \
  "[ \"\$1\" = status ] && { [ -f '$test_root/running' ]; exit; }" \
  "echo \"\$* mise=\${FROM_MISE:-} tmux=\${TMUX:-}\" >'$test_root/calls'" >"$bin/mega"
chmod +x "$bin/mise" "$bin/mega"
export PATH="$bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
export MEGA_LAUNCHER="$bin/mega" MEGA_LAUNCHD_WAIT=0.2
unset TMUX

# Another mega runs: the wrapper waits instead of exiting or starting a second one.
touch "$test_root/running"
"$launcher" 2>"$test_root/log" &
launcher_pid=$!
sleep 1
kill -0 "$launcher_pid" 2>/dev/null || fail "exited while mega ran"
[ ! -f "$test_root/calls" ] || fail "started a second mega"
[ "$(grep -c 'already runs' "$test_root/log")" = 1 ] || fail "should announce the wait once"

# Once it stops, the wrapper starts mega itself, in mise's environment.
rm "$test_root/running"
wait "$launcher_pid" || fail "wrapper exit status"
[ "$(cat "$test_root/calls")" = "start mise=yes tmux=" ] || fail "launcher call: $(cat "$test_root/calls")"

# No clone: it says so and fails instead of running anything.
rm "$test_root/calls"
MEGA_LAUNCHER="$test_root/missing" "$launcher" 2>"$test_root/log" && fail "should fail without a launcher"
grep -q 'no launcher at' "$test_root/log" || fail "should name the missing launcher"
[ ! -f "$test_root/calls" ] || fail "ran something without a launcher"

echo "mega-launchd: ok"
