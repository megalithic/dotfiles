#!/usr/bin/env bash
# smoke-test-macos.sh — health check for the mise-managed macOS setup.
# Run anytime; read-only. Exits non-zero on failures.
#
# Flags:
#   --fast   skip the mise bootstrap converge check (slowest section)
#   --aqua   relaunch in a fresh $TERMINAL window (default rex). Use from
#            tmux/agent contexts: tmux panes are sandboxed (defaults domains
#            unreadable, /etc writes denied, partial PATH) and produce false
#            failures. Blocks on a fifo until the window finishes, then prints
#            the log and exits with the real result. No tmux involved.
set -uo pipefail

# rex lives in its app bundle, outside the pinned PATH below.
REX_BIN="$(command -v rex || echo "$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex")"

# Pin canonical PATH (mise shims first, like interactive shells) — the
# terminal runs this with no shell init and inherits the launcher's env, so an
# inherited partial PATH would produce false ownership failures.
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# Host-specific mise config: --aqua runs with no shell init, so MISE_ENV
# (normally exported by rc files) must be pinned here too.
export MISE_ENV="${MISE_ENV:-$(hostname -s)}"

LOG=/tmp/smoke-aqua.log
run_bootstrap=1 aqua=0 aqua_run=0
for arg in "$@"; do
  case "$arg" in
    --fast) run_bootstrap=0 ;;
    --aqua) aqua=1 ;;
    --aqua-run) aqua_run=1 ;;
    *)
      echo "usage: $(basename "$0") [--fast] [--aqua]" >&2
      exit 2
      ;;
  esac
done

FIFO=/tmp/smoke-aqua.fifo
if [[ "$aqua" -eq 1 ]]; then
  self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  args=(--aqua-run)
  [[ "$run_bootstrap" -eq 0 ]] && args+=(--fast)
  rm -f "$LOG" "$FIFO"
  mkfifo "$FIFO"
  case "${TERMINAL:-rex}" in
    rex) "$REX_BIN" new --shell=none -- "$self" "${args[@]}" >/dev/null || exit 1 ;;
    ghostty) open -na Ghostty --args --command="$self ${args[*]}" ;;
    *)
      echo "--aqua: unsupported TERMINAL=$TERMINAL (rex or ghostty)" >&2
      exit 2
      ;;
  esac
  rc="$(cat "$FIFO")" # blocks until the aqua run writes its exit code
  rm -f "$FIFO"
  cat "$LOG"
  exit "${rc:-1}"
fi

[[ "$aqua_run" -eq 1 ]] && exec > >(tee "$LOG") 2>&1

pass=0 fail=0 warn=0
ok() {
  printf '  \033[32m✓\033[0m %s\n' "$1"
  pass=$((pass + 1))
}
bad() {
  printf '  \033[31m✗\033[0m %s\n' "$1"
  fail=$((fail + 1))
}
wrn() {
  printf '  \033[33m!\033[0m %s\n' "$1"
  warn=$((warn + 1))
}
hdr() { printf '\n\033[1m%s\033[0m\n' "$1"; }

hdr "macOS defaults"
[[ "$(defaults read NSGlobalDomain KeyRepeat 2>/dev/null)" == "1" ]] && ok "KeyRepeat = 1" || bad "KeyRepeat != 1"
[[ "$(defaults read NSGlobalDomain InitialKeyRepeat 2>/dev/null)" == "15" ]] && ok "InitialKeyRepeat = 15" || bad "InitialKeyRepeat != 15"
[[ "$(defaults read com.apple.screencapture location 2>/dev/null)" == "$HOME/_screenshots" ]] && ok "screencapture → ~/_screenshots" || bad "screencapture location wrong"

hdr "Shell"
[[ "$(dscl . -read "/Users/$USER" UserShell 2>/dev/null)" == *"/opt/homebrew/bin/fish" ]] && ok "login shell = brew fish" || bad "login shell is not /opt/homebrew/bin/fish"
grep -q '^/opt/homebrew/bin/fish$' /etc/shells && ok "/etc/shells has brew fish" || bad "/etc/shells missing brew fish"

hdr "sudo_local (Touch ID)"
if [[ -f /etc/pam.d/sudo_local && ! -L /etc/pam.d/sudo_local ]]; then
  ok "sudo_local is a real file (not a symlink)"
  grep -q '/opt/homebrew/lib/pam/pam_reattach.so' /etc/pam.d/sudo_local && ok "pam_reattach = brew copy" || bad "pam_reattach not brew"
  grep -q 'pam_tid.so' /etc/pam.d/sudo_local && ok "pam_tid present" || bad "pam_tid missing"
else
  bad "sudo_local missing or still a symlink"
fi

hdr "CLI ownership (mise/brew wins PATH)"
for tool in gh jq just node direnv; do
  p="$(command -v "$tool" 2>/dev/null || true)"
  case "$p" in
    *mise* | /opt/homebrew/*) ok "$tool → $p" ;;
    "") bad "$tool not found" ;;
    *) wrn "$tool → $p (unexpected owner)" ;;
  esac
done
p="$(command -v op 2>/dev/null || true)"
[[ "$p" == /opt/homebrew/* ]] && ok "op → $p" || bad "op not brew-owned: ${p:-missing}"

hdr "1Password"
if [[ -d /Applications/1Password.app ]]; then
  owner="$(/usr/bin/stat -f '%Su' /Applications/1Password.app)"
  [[ "$owner" == "$USER" ]] && ok "1Password.app cask-owned (owner $owner)" || bad "1Password.app owner is $owner"
else
  bad "/Applications/1Password.app missing"
fi
if op whoami >/dev/null 2>&1; then ok "op whoami (signed in)"; else wrn "op whoami failed (app locked or CLI integration off)"; fi
fnox get APPLE_TEAM_ID >/dev/null 2>&1 && ok "fnox secret resolution" || bad "fnox get APPLE_TEAM_ID failed"
sp="$(git config --get gpg.ssh.program 2>/dev/null)"
[[ -x "$sp" ]] && ok "git signer exists: $sp" || bad "git gpg.ssh.program missing/not executable"

hdr "GUI apps (cask owns)"
for app in "Brave Browser Nightly" Ghostty Contexts Discord MeetingBar Obsidian "Proton Drive" ProtonVPN ColorSnapper2 "Yubico Authenticator" IINA Inkscape OBS Slack "Tidewave IDE" zoom.us "Okta Verify"; do
  [[ -d "/Applications/$app.app" ]] && ok "/Applications/$app.app" || bad "/Applications/$app.app missing"
done

hdr "Key config symlinks (mise [dotfiles])"
for link in ghostty/config fish/config.fish tmux/tmux.conf; do
  target="$(readlink "$HOME/.config/$link" 2>/dev/null || true)"
  [[ "$target" == *"/.dotfiles/config/$link" ]] && ok "~/.config/$link → mise" || bad "~/.config/$link not mise-linked (→ ${target:-missing})"
done

hdr "Fonts"
ls "$HOME/Library/Fonts/" 2>/dev/null | grep -q 'FiraCodeNerdFont' && ok "nerd fonts in ~/Library/Fonts (mise)" || bad "mise nerd fonts missing"

hdr "Swifties release programs"
swifties_installs="$HOME/.local/share/mise/installs"
# All swifties tools share one release; read sup's mise pin so this never goes stale.
swifties_version="$(cd "$HOME" && mise tool sup --requested 2>/dev/null)"
[[ -n "$swifties_version" ]] || bad "sup has no mise pin (mise tool sup --requested)"
miccheck_binary="$swifties_installs/miccheckd/$swifties_version/MicCheck.app/Contents/MacOS/miccheckd"
shade_binary="$swifties_installs/shade/$swifties_version/Shade.app/Contents/MacOS/shade"
sup_binary="$swifties_installs/sup/$swifties_version/Sup.app/Contents/MacOS/sup"
check_swift_binary() {
  local binary="$1"
  local identifier="$2"
  local details

  if [[ -x "$binary" && ! -L "$binary" ]]; then
    ok "$binary is a regular executable"
  else
    bad "$binary missing, non-executable, or symlinked"
    return
  fi
  if file "$binary" | rg -q 'Mach-O'; then ok "$binary is Mach-O"; else bad "$binary is not Mach-O"; fi
  if codesign --verify --strict "$binary" >/dev/null 2>&1; then
    ok "$binary signature valid"
  else
    bad "$binary signature invalid"
    return
  fi
  details="$(codesign --display --verbose=4 "$binary" 2>&1)"
  if [[ "$details" == *"Identifier=$identifier"* ]]; then ok "$binary identifier $identifier"; else bad "$binary wrong identifier"; fi
  if [[ "$details" == *"TeamIdentifier=3ZJ3F5RFBZ"* ]]; then ok "$binary team 3ZJ3F5RFBZ"; else bad "$binary wrong team"; fi
  if [[ "$details" == *runtime* ]]; then ok "$binary hardened runtime"; else bad "$binary missing hardened runtime"; fi
}
check_swift_binary "$miccheck_binary" io.swifties.miccheck
check_swift_binary "$HOME/.local/bin/notiwatchd" io.swifties.notiwatch
check_swift_binary "$HOME/.local/bin/avwatchd" io.swifties.avwatch
check_swift_binary "$shade_binary" io.swifties.shade
check_swift_binary "$sup_binary" io.swifties.sup

aeroplay_app="$swifties_installs/aeroplay/$swifties_version/AeroPlay.app"
aeroplay_binary="$aeroplay_app/Contents/MacOS/aeroplayd"
aeroplay_helper="$aeroplay_app/Contents/Resources/cliraop"
if [[ -d "$aeroplay_app" && -x "$aeroplay_binary" && -x "$aeroplay_helper" ]]; then
  ok "AeroPlay app and helper installed"
  if codesign --verify --deep --strict "$aeroplay_app" >/dev/null 2>&1; then
    ok "AeroPlay nested signatures valid"
    aeroplay_details="$(codesign --display --verbose=4 "$aeroplay_app" 2>&1)"
    aeroplay_helper_details="$(codesign --display --verbose=4 "$aeroplay_helper" 2>&1)"
    if [[ "$aeroplay_details" == *"Identifier=io.swifties.aeroplay"* ]]; then ok "AeroPlay identifier valid"; else bad "AeroPlay identifier invalid"; fi
    if [[ "$aeroplay_details" == *"TeamIdentifier=3ZJ3F5RFBZ"* && "$aeroplay_details" == *runtime* ]]; then ok "AeroPlay team and runtime valid"; else bad "AeroPlay team or runtime invalid"; fi
    if [[ "$aeroplay_helper_details" == *"Identifier=io.swifties.aeroplay.cliraop"* && "$aeroplay_helper_details" == *"TeamIdentifier=3ZJ3F5RFBZ"* ]]; then ok "AeroPlay helper identity valid"; else bad "AeroPlay helper identity invalid"; fi
  else
    bad "AeroPlay nested signature invalid"
  fi
  aeroplay_ui_element="$(/usr/libexec/PlistBuddy -c 'Print :LSUIElement' "$aeroplay_app/Contents/Info.plist" 2>/dev/null || true)"
  aeroplay_usage="$(/usr/libexec/PlistBuddy -c 'Print :NSAudioCaptureUsageDescription' "$aeroplay_app/Contents/Info.plist" 2>/dev/null || true)"
  if [[ "$aeroplay_ui_element" == true && -n "$aeroplay_usage" ]]; then ok "AeroPlay menubar and audio-capture metadata valid"; else bad "AeroPlay Info.plist metadata invalid"; fi
else
  bad "AeroPlay app or helper missing"
fi
aeroplay_config_target="$(readlink "$HOME/.config/aeroplayd/config.json" 2>/dev/null || true)"
if [[ "$aeroplay_config_target" == "$HOME/.dotfiles/config/aeroplayd/config.json" ]]; then
  ok "AeroPlay runtime config linked"
else
  bad "AeroPlay runtime config link missing or wrong"
fi
notiwatchd_config_target="$(readlink "$HOME/.config/notiwatchd/config.json" 2>/dev/null || true)"
if [[ "$notiwatchd_config_target" == "$HOME/.dotfiles/config/notiwatchd/config.json" ]]; then
  ok "notiwatchd runtime config linked"
else
  bad "notiwatchd runtime config link missing or wrong"
fi
if [[ ! -e "$HOME/.dotfiles/bin/notiwatchd" && ! -L "$HOME/.dotfiles/bin/notiwatchd" &&
  ! -e "$HOME/.dotfiles/bin/avwatchd" && ! -L "$HOME/.dotfiles/bin/avwatchd" ]]; then
  ok "no stale repo-local daemon artifacts"
else
  bad "stale repo-local daemon artifact"
fi

hdr "launchd (mise agents up, no strays)"
for agent in dev.mise.com.megadots.llama-cpp dev.mise.io.swifties.avwatch dev.mise.io.swifties.notiwatch dev.mise.io.swifties.miccheck dev.mise.io.swifties.aeroplay dev.mise.io.swifties.shade dev.mise.io.swifties.sup; do
  if launchctl list "$agent" >/dev/null 2>&1; then ok "$agent loaded"; else bad "$agent not loaded"; fi
done
for old_agent in dev.mise.com.megadots.avwatchd dev.mise.com.megadots.notiwatchd dev.mise.com.megadots.miccheck dev.mise.com.megadots.aeroplayd; do
  if launchctl list "$old_agent" >/dev/null 2>&1; then bad "$old_agent still loaded"; else ok "$old_agent gone"; fi
done
check_agent_program() { # label expected-program
  local program
  program="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$HOME/Library/LaunchAgents/dev.mise.$1.plist" 2>/dev/null || true)"
  if [[ "$program" == "$2" ]]; then ok "$1 agent runs $2"; else bad "$1 agent program: ${program:-missing}"; fi
}
check_agent_program io.swifties.avwatch "$HOME/.local/bin/avwatchd"
check_agent_program io.swifties.notiwatch "$HOME/.local/bin/notiwatchd"
check_agent_program io.swifties.miccheck "$miccheck_binary"
check_agent_program io.swifties.aeroplay "$aeroplay_binary"
check_agent_program io.swifties.shade "$shade_binary"
check_agent_program io.swifties.sup "$sup_binary"
notiwatchd_path="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:PATH' "$HOME/Library/LaunchAgents/dev.mise.io.swifties.notiwatch.plist" 2>/dev/null || true)"
if [[ "$notiwatchd_path" == "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" ]]; then
  ok "notiwatchd agent PATH is portable"
else
  bad "notiwatchd agent PATH: ${notiwatchd_path:-missing}"
fi
for socket in miccheck notiwatchd avwatchd; do
  if [[ -S "$HOME/.local/state/$socket/sock" ]]; then
    ok "$socket socket available"
  else
    bad "$socket socket missing"
  fi
done
old_media_label=dev.mise.com.megadots.media-presenced
old_media_plist="$HOME/Library/LaunchAgents/$old_media_label.plist"
old_media_socket="$HOME/.local/state/media-presence/sock"
if launchctl list "$old_media_label" >/dev/null 2>&1 ||
  [[ -e "$old_media_plist" || -S "$old_media_socket" ]] ||
  pgrep -f "$HOME/.dotfiles/bin/media-presenced" >/dev/null 2>&1; then
  bad "stale media-presenced agent/process/socket"
else
  ok "no stale media-presenced agent/process/socket"
fi
avwatch_host="$HOME/Library/Application Support/net.imput.helium/NativeMessagingHosts/io.swifties.avwatch.json"
if [[ -f "$avwatch_host" ]]; then
  host_path="$(/usr/bin/plutil -extract path raw -o - "$avwatch_host" 2>/dev/null || true)"
  if [[ "$host_path" == "$HOME/.local/bin/avwatchd" ]]; then
    ok "avwatchweb native host uses stable avwatchd"
  else
    bad "avwatchweb native host path: ${host_path:-missing}"
  fi
else
  bad "avwatchweb native host missing"
fi
pgrep -q kanata && ok "kanata running" || bad "kanata not running"
pgrep -fq 'Espanso.app.*worker' && ok "espanso worker running" || bad "espanso worker not running"

hdr "Touch ID bootstrap file"
if grep -qx 'auth       optional       /opt/homebrew/lib/pam/pam_reattach.so ignore_ssh' /etc/pam.d/sudo_local &&
  grep -qx 'auth       sufficient     pam_tid.so' /etc/pam.d/sudo_local; then
  ok "sudo_local has pam_reattach and pam_tid"
else
  bad "sudo_local differs from bootstrap.files"
fi

if [[ "$run_bootstrap" -eq 1 ]]; then
  hdr "mise bootstrap (idempotent converge; --fast skips)"
  blog="$(mktemp)"
  if mise bootstrap >"$blog" 2>&1; then
    ok "mise bootstrap exit 0"
  else
    bad "mise bootstrap failed (log: $blog)"
  fi
  if grep -q 'mise ERROR' "$blog"; then
    bad "mise ERROR lines in bootstrap output (log: $blog)"
  else
    ok "no mise ERROR in bootstrap output"
    rm -f "$blog"
  fi
fi

printf '\n\033[1mResult:\033[0m %d passed, %d failed, %d warnings\n' "$pass" "$fail" "$warn"
rc=$([[ "$fail" -eq 0 ]] && echo 0 || echo 1)

if [[ "$aqua_run" -eq 1 ]]; then
  [[ -p "$FIFO" ]] && echo "$rc" >"$FIFO"
  if [[ "$rc" -ne 0 ]]; then
    echo "failures above — press enter to close"
    read -r
  fi
fi
exit "$rc"
