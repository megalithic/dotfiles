#!/usr/bin/env bash
# Foreground Phoenix server for the wt:services task. rwt runs it in the
# `services` block of the worktree's Rex session, titles that tab
# services:<port> and passes the same port in as PORT; Rex keeps the output
# (`rwt logs`). Run by hand, PORT comes from phx-port.sh, the one resolver.
# Exporting it makes Phoenix bind exactly the port the tab names.
#
# m s runs the OTP shell (iex), which pushes the kitty/CSI-u keyboard
# protocol and bracketed paste onto the terminal. When the BEAM dies abruptly
# (Ctrl+C on the raw mise task SIGINTs the whole process group) it never
# sends its restore sequences, leaving the key encoding stuck. So we run m s
# as a child (not exec) and always restore terminal state on the way out:
# normal exit, failure, SIGINT, SIGTERM, or SIGHUP.
set -euo pipefail

cleanup() {
  rc=$?
  # Pop kitty keyboard flags, disable modifyOtherKeys, disable bracketed
  # paste. Harmless no-ops when the BEAM already restored them itself.
  printf '\033[<u\033[>4;0m\033[?2004l' || true
  # BEAM leaves the pty in raw mode; put termios back.
  stty sane 2>/dev/null || true
  exit "$rc"
}
# Fatal signals only run the EXIT trap if they are themselves trapped.
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap cleanup EXIT

PORT="${PORT:-$(bash "$HOME/.dotfiles/config/mise/tmpls/elixir/scripts/phx-port.sh" | tail -n 1)}"
export PORT
echo "[wt:services] Phoenix on :$PORT"

# +B: the first Ctrl+C ends the BEAM instead of opening BREAK:. mise exits on
# a second Ctrl+C without waiting, so a BEAM still shutting down would reset
# the tty under the shell that takes over (fish left in cooked mode).
export ELIXIR_ERL_OPTIONS="${ELIXIR_ERL_OPTIONS:+$ELIXIR_ERL_OPTIONS }+B"
m s
