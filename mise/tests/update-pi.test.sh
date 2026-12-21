#!/usr/bin/env bash
set -euo pipefail

updater="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/update-pi"
test_root="$(mktemp -d)"
cleanup() {
  if [ -x /usr/bin/trash ]; then
    /usr/bin/trash "$test_root"
  else
    trash "$test_root"
  fi
}
trap cleanup EXIT

run() {
  # Bash 3.2 inherits ERR into substitutions even for expected failures.
  output="$(
    trap - ERR
    "$@" 2>&1
  )" && status=0 || status=$?
}

setup() {
  export HOME="$test_dir/home"
  export XDG_DATA_HOME="$HOME/.local/share"
  export DOTFILES_DIR="$test_dir/dotfiles"
  export CALLS="$test_dir/calls"
  export AUX_CALLS="$test_dir/aux-calls"
  mkdir -p "$DOTFILES_DIR/config/mise/conf.d/ai"
  printf '%s\n' '"npm:@earendil-works/pi-coding-agent" = "9.9.9"' >"$DOTFILES_DIR/config/mise/conf.d/ai/mise.toml"
  printf '%s\n' '{"devDependencies":{"@earendil-works/pi-agent-core":"9.9.9","@earendil-works/pi-ai":"9.9.9","@earendil-works/pi-coding-agent":"9.9.9","@earendil-works/pi-tui":"9.9.9","typebox":"1.2.3"}}' >"$DOTFILES_DIR/package.json"
  printf '%s\n' 'lock sentinel' >"$DOTFILES_DIR/bun.lock"
  printf '%s\n' 'unrelated dirty sentinel' >"$DOTFILES_DIR/dirty.txt"
  src="$DOTFILES_DIR/home/.pi"
  runtime="$HOME/.pi/agent/settings.json"
  managed="$src/agent/settings.json"
  pi_bin="$DOTFILES_DIR/home/.local/bin/pi"
  mkdir -p "$src/agent" "$src/scripts" "$(dirname "$pi_bin")" "$HOME/.pi/agent" "$XDG_DATA_HOME/mise/shims"
  printf '%s\n' '{"packages":["npm:current"],"retry":{"enabled":true}}' >"$managed"
  ln -s "$managed" "$runtime"
  mkdir -p "$HOME/.pi/agent/sessions"
  printf '%s\n' '{"sentinel":true}' >"$HOME/.pi/agent/auth.json"
  printf '%s\n' 'session sentinel' >"$HOME/.pi/agent/sessions/keep.jsonl"
  printf '%s\n' '#!/usr/bin/env bash' 'echo helpers >>"$AUX_CALLS"' 'exit "${HELPER_STATUS:-0}"' >"$src/scripts/install-pi-tools"
  printf '%s\n' '#!/usr/bin/env bash' \
    'printf "pi %s\n" "$*" >>"$CALLS"' \
    'if [ "${EXPECT_TTY:-0}" = 1 ]; then [ -t 0 ] && [ -t 1 ] && [ -t 2 ] || exit 91; fi' \
    'printf "pi stdout: %s\n" "$*"; printf "pi stderr: %s\n" "$*" >&2' \
    'if [ "$*" = update ]; then' \
    '  if [ "${PI_SELF_STATUS:-0}" != 0 ]; then printf "self-upgrade mutation\n" >"$DOTFILES_DIR/package.json"; fi' \
    '  exit "${PI_SELF_STATUS:-0}"' \
    'fi' \
    'exit "${PI_EXTENSIONS_STATUS:-0}"' >"$pi_bin"
  printf '%s\n' '#!/usr/bin/env bash' \
    'if [ "$1" = latest ]; then printf "%s\n" "${PI_LATEST:-9.9.9}"; exit 0; fi' \
    'printf "mise %s\n" "$*" >>"$CALLS"' \
    'if [ "${EXPECT_TTY:-0}" = 1 ]; then [ -t 0 ] && [ -t 1 ] && [ -t 2 ] || exit 91; fi' \
    'if [[ " $* " != *" --raw "* ]]; then printf "\033[H\033[2J"; fi' \
    'if [ -t 1 ]; then printf "\033[32mmise color retained\033[0m\n"; fi' \
    'exit "${MISE_STATUS:-0}"' >"$XDG_DATA_HOME/mise/shims/mise"
  printf '%s\n' '#!/usr/bin/env bash' 'echo sessions >>"$AUX_CALLS"' \
    '[ -d "$SESSIONS_HOME" ] && [ "$SESSIONS_HOME" != "$HOME" ] || exit 92' \
    '[ "$SESSIONS_DATA_DIR" = "$HOME/.local/share/sessions" ] || exit 93' \
    'if [ "${SESSIONS_STATUS:-0}" != 0 ]; then exit "$SESSIONS_STATUS"; fi' \
    'for skill in context memory recall session-metrics standup weekly-summary; do' \
    'mkdir -p "$SESSIONS_DATA_DIR/plugin/skills/$skill"' \
    'touch "$SESSIONS_DATA_DIR/plugin/skills/$skill/SKILL.md"' \
    'done' >"$XDG_DATA_HOME/mise/shims/sessions"
  printf '%s\n' '#!/usr/bin/env bash' \
    '[ "$PWD" = "$DOTFILES_DIR" ] || exit 94' \
    'printf "bun %s\n" "$*" >>"$CALLS"' \
    'exit "${BUN_STATUS:-0}"' >"$XDG_DATA_HOME/mise/shims/bun"
  chmod +x "$src/scripts/install-pi-tools" "$pi_bin" "$XDG_DATA_HOME/mise/shims/"*
}

test_settings_symlink_and_target_untouched() {
  cp "$managed" "$test_dir/before.json"
  cp "$DOTFILES_DIR/package.json" "$test_dir/package.before"
  cp "$DOTFILES_DIR/bun.lock" "$test_dir/lock.before"
  local attempt
  for attempt in 1 2; do
    run bash "$updater"
    [ "$status" -eq 0 ]
    [ -L "$runtime" ]
    [ "$(readlink "$runtime")" = "$managed" ]
    cmp "$managed" "$test_dir/before.json"
    cmp "$DOTFILES_DIR/package.json" "$test_dir/package.before"
    cmp "$DOTFILES_DIR/bun.lock" "$test_dir/lock.before"
    [ "$(<"$DOTFILES_DIR/dirty.txt")" = 'unrelated dirty sentinel' ]
    run rg -Fx 'pi update --extensions' "$CALLS"
    [ "$status" -eq 0 ]
  done
}

test_newer_release_cannot_self_upgrade() {
  cp "$DOTFILES_DIR/package.json" "$test_dir/package.before"
  cp "$DOTFILES_DIR/bun.lock" "$test_dir/lock.before"
  # The stub would mutate the manifest and fail if bare self-update ran.
  run env PI_SELF_STATUS=37 PI_LATEST=10.0.0 bash "$updater"
  [ "$status" -eq 0 ]
  [ "$(<"$CALLS")" = 'pi update --extensions' ]
  [[ "$output" == *'Pi 10.0.0 is available (pinned 9.9.9): mise run update:pi'* ]]
  [[ "$output" == *'OK: Update extension packages (exit 0)'* ]]
  [[ "$output" == *'OK: Report Pi version (exit 0)'* ]]
  cmp "$DOTFILES_DIR/package.json" "$test_dir/package.before"
  cmp "$DOTFILES_DIR/bun.lock" "$test_dir/lock.before"
}

test_settings_not_validated() {
  for invalid in '{' '[]' 'null' '' '{} {}'; do
    printf '%s\n' "$invalid" >"$managed"
    cp "$managed" "$test_dir/before.json"
    run bash "$updater"
    [ "$status" -eq 0 ]
    [ -L "$runtime" ]
    [ "$(readlink "$runtime")" = "$managed" ]
    cmp "$managed" "$test_dir/before.json"
  done
}

test_dry_run() {
  cp "$runtime" "$test_dir/before.json"
  run bash "$updater" --dry-run
  [ "$status" -eq 0 ]
  [[ "$output" != *'settings'* ]]
  [[ "$output" != *'npm:current'* ]]
  [ -L "$runtime" ]
  [ "$(readlink "$runtime")" = "$managed" ]
  [[ "$output" == *'[would report] a newer Pi release'* ]]
  [[ "$output" != *'bun add'* ]]
  [[ "$output" != *'mise upgrade'* ]]
  [[ "$output" != *"[would run] $pi_bin update"$'\n'* ]]
  cmp "$runtime" "$test_dir/before.json"
  mv "$runtime" "$test_dir/old-runtime.json"
  run bash "$updater" --dry-run
  [ "$status" -eq 0 ]
  [ ! -e "$runtime" ] && [ ! -L "$runtime" ]
  cmp "$managed" "$test_dir/before.json"
  [ ! -e "$CALLS" ]
  [ ! -e "$AUX_CALLS" ]
}

test_malformed_runtime() {
  mv "$runtime" "$test_dir/old-runtime.json"
  printf '%s\n' '{broken' >"$runtime"
  cp "$runtime" "$test_dir/before.json"
  run bash "$updater"
  [ "$status" -eq 0 ]
  cmp "$runtime" "$test_dir/before.json"
}

test_helper_failure() {
  cp "$managed" "$test_dir/before.json"
  ln -s "$test_dir/.dotfiles/config/pi-coding-agent/agent/SYSTEM.md" "$HOME/.pi/agent/SYSTEM.md"
  export HELPER_STATUS=73
  run bash "$updater"
  [ "$status" -eq 73 ]
  [[ "$output" == *'FAILED: Install pinned helpers (exit 73)'* ]]
  [[ "$output" != *'OK: Install pinned helpers'* ]]
  [[ "$output" != *'Pi update done.'* ]]
  [ -L "$runtime" ]
  cmp "$managed" "$test_dir/before.json"
  [ ! -L "$HOME/.pi/agent/SYSTEM.md" ]
  [ ! -e "$CALLS" ]
}

test_missing_runtime_preserves_auth_and_sessions() {
  mv "$runtime" "$test_dir/old-runtime.json"
  mkdir -p "$HOME/.pi/agent/sessions"
  printf '%s\n' 'session sentinel' >"$HOME/.pi/agent/sessions/keep.jsonl"
  cp "$HOME/.pi/agent/auth.json" "$test_dir/auth.json"
  run bash "$updater"
  [ "$status" -eq 0 ]
  [ ! -e "$runtime" ] && [ ! -L "$runtime" ]
  cmp "$HOME/.pi/agent/auth.json" "$test_dir/auth.json"
  [ "$(<"$HOME/.pi/agent/sessions/keep.jsonl")" = 'session sentinel' ]
}

test_retired_links_cleanup() {
  local prefix
  mkdir -p "$HOME/.local/bin"
  ln -s "$test_dir/unrelated/pview" "$HOME/.local/bin/pview"
  for prefix in mise/config/pi-coding-agent config/pi-coding-agent home/.pi; do
    ln -s "$test_dir/.dotfiles/$prefix/bin/pinvim" "$HOME/.local/bin/pinvim"
    run bash "$updater"
    [ "$status" -eq 0 ]
    [ ! -L "$HOME/.local/bin/pinvim" ]
    [ -L "$HOME/.local/bin/pview" ]
  done

  ln -s "$test_dir/.dotfiles/mise/config/pi-coding-agent/bin/pi-acp" "$HOME/.local/bin/pi-acp"
  run bash "$updater"
  [ "$status" -eq 0 ]
  [ ! -L "$HOME/.local/bin/pi-acp" ]

  for prefix in mise/config/pi-coding-agent config/pi-coding-agent; do
    ln -s "$test_dir/.dotfiles/$prefix/agent/SYSTEM.md" "$HOME/.pi/agent/SYSTEM.md"
    run bash "$updater"
    [ "$status" -eq 0 ]
    [ ! -L "$HOME/.pi/agent/SYSTEM.md" ]
  done

  ln -s "$test_dir/.dotfiles/home/.pi/agent/SYSTEM.md" "$HOME/.pi/agent/SYSTEM.md"
  run bash "$updater"
  [ "$status" -eq 0 ]
  [ -L "$HOME/.pi/agent/SYSTEM.md" ]
}

test_progress_and_command_order() {
  run bash "$updater"
  [ "$status" -eq 0 ]
  local remaining="$output" step marker
  for step in "Remove retired Pi links" "Install pinned helpers" \
    "Refresh sessions plugin" "Clean redundant extension dependencies" \
    "Update extension packages" "Update local extension clones" "Report Pi version"; do
    for marker in "==> $step" "OK: $step (exit 0)"; do
      [[ "$remaining" == *"$marker"* ]]
      remaining="${remaining#*"$marker"}"
    done
  done
  [[ "$remaining" == *'Pi update done.'* ]]
  [[ "$output" == *'Pi 9.9.9 is the latest release'* ]]
  [[ "$output" == *'pi stdout: update --extensions'* ]]
  [[ "$output" == *'pi stderr: update --extensions'* ]]
  [[ "$output" != *$'\033[2J'* ]]
  [ "$(<"$CALLS")" = 'pi update --extensions' ]
}

test_step_failures_stop_updates() {
  local failure step
  for failure in SESSIONS_STATUS PI_EXTENSIONS_STATUS; do
    : >"$CALLS"
    case "$failure" in
      SESSIONS_STATUS) step="Refresh sessions plugin" ;;
      PI_EXTENSIONS_STATUS) step="Update extension packages" ;;
    esac
    run env "$failure=37" bash "$updater"
    [ "$status" -eq 37 ]
    [[ "$output" == *"FAILED: $step (exit 37)"* ]]
    [[ "$output" != *"OK: $step"* ]]
    [[ "$output" != *'Pi update done.'* ]]
    case "$failure" in
      SESSIONS_STATUS) [ ! -s "$CALLS" ] ;;
    esac
  done
}

test_internal_failure_keeps_errexit() {
  cp "$runtime" "$test_dir/before.json"
  printf '%s\n' '#!/usr/bin/env bash' 'exit 72' >"$XDG_DATA_HOME/mise/shims/mktemp"
  chmod +x "$XDG_DATA_HOME/mise/shims/mktemp"
  run bash "$updater"
  [ "$status" -eq 72 ]
  [[ "$output" == *'FAILED: Refresh sessions plugin (exit 72)'* ]]
  [[ "$output" != *'OK: Refresh sessions plugin'* ]]
  cmp "$runtime" "$test_dir/before.json"
  [ ! -e "$CALLS" ]
}

test_local_extension_clones_pull_and_install() {
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
  local origin="$test_dir/origin" clone="$HOME/code/pi-extensions"
  git init -q -b main "$origin"
  mkdir -p "$origin/packages/a" "$origin/packages/b"
  touch "$origin/packages/a/index.ts" "$origin/packages/b/index.ts" "$origin/pnpm-lock.yaml"
  git -C "$origin" add -A
  git -C "$origin" -c user.name=t -c user.email=t@t commit -qm one
  git clone -q "$origin" "$clone"
  git -C "$origin" -c user.name=t -c user.email=t@t commit -q --allow-empty -m two
  printf '%s\n' '{"packages":["~/code/pi-extensions/packages/a",{"source":"~/code/pi-extensions/packages/b"},"npm:current"]}' >"$managed"
  printf '%s\n' '#!/usr/bin/env bash' 'printf "pnpm %s in %s\n" "$*" "$PWD" >>"$CALLS"' >"$XDG_DATA_HOME/mise/shims/pnpm"
  chmod +x "$XDG_DATA_HOME/mise/shims/pnpm"
  run bash "$updater"
  [ "$status" -eq 0 ]
  [ "$(git -C "$clone" rev-parse HEAD)" = "$(git -C "$origin" rev-parse HEAD)" ]
  # Two packages from one repo: pulled and installed once.
  [ "$(rg -c '^pnpm ' "$CALLS")" = 1 ]
  rg -Fxq "pnpm install --frozen-lockfile in $(cd "$clone" && pwd -P)" "$CALLS"

  # A diverged clone fails the step instead of merging.
  git -C "$clone" -c user.name=t -c user.email=t@t commit -q --allow-empty -m local
  git -C "$origin" -c user.name=t -c user.email=t@t commit -q --allow-empty -m three
  run bash "$updater"
  [ "$status" -ne 0 ]
  [[ "$output" == *'FAILED: Update local extension clones'* ]]
}

test_direct_tty_output() {
  # macOS script allocates a test-only PTY; it never touches a user's pane.
  run env EXPECT_TTY=1 /usr/bin/script -q "$test_dir/tty.log" bash "$updater" </dev/null
  [ "$status" -eq 0 ]
  [[ "$output" == *'OK: Update extension packages (exit 0)'* ]]
  [[ "$output" != *$'\033[2J'* ]]
}

for test in test_settings_symlink_and_target_untouched test_settings_not_validated \
  test_dry_run test_malformed_runtime test_helper_failure \
  test_missing_runtime_preserves_auth_and_sessions test_retired_links_cleanup \
  test_progress_and_command_order test_newer_release_cannot_self_upgrade \
  test_step_failures_stop_updates test_internal_failure_keeps_errexit test_local_extension_clones_pull_and_install \
  test_direct_tty_output; do
  test_dir="$test_root/$test"
  (
    set -E
    trap 'printf "FAIL: %s\n%s\n" "$test" "${output:-}" >&2' ERR
    setup
    "$test"
    [ "$(<"$HOME/.pi/agent/auth.json")" = '{"sentinel":true}' ]
    [ "$(<"$HOME/.pi/agent/sessions/keep.jsonl")" = 'session sentinel' ]
  )
  printf 'PASS: %s\n' "$test"
done
