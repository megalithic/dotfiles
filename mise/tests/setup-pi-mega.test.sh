#!/usr/bin/env bash
# setup-pi-mega builds PiMega.app from the pinned commit's archive (not the working tree),
# stamps and signs it, is a no-op when current, and refuses while the app runs, on another
# Blood and without the pinned commit. HOME is a temp folder; blood, codesign, security and
# ps are stubs. Nothing real is built, signed or installed.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../scripts" && pwd)/setup-pi-mega"
real_home="$HOME"
root="$(mktemp -d)"
[[ -n $root && -d $root ]] || exit 1
cleanup() {
  # A failure must not leave an install waiting in its build, or this test waiting on it.
  rm -f "$root/build-waits"
  # shellcheck disable=SC2046
  kill $(jobs -p) 2>/dev/null || true
  wait 2>/dev/null || true
  if [ -x /usr/bin/trash ]; then /usr/bin/trash "$root"; else trash "$root"; fi
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

export HOME="$root/home"
[[ $HOME != "$real_home" && $HOME == "$root"/* ]] || fail "HOME is not the temp folder"
bin="$root/bin"
mkdir -p "$HOME/.blood/bin" "$bin"
unset SIGNCODE_IDENTITY SSH_CONNECTION PI_MEGA_COMMIT PI_MEGA_BLOOD_VERSION PI_MEGA_REPO PI_MEGA_APP

# Blood "builds" the pimega binary from app/src.txt, so the binary shows which tree was built.
cat >"$HOME/.blood/bin/blood" <<EOF
#!/usr/bin/env bash
case "\$1" in
  --version) echo "blood \$(cat "$root/blood-version") (store vintage #test)" ;;
  build) echo build >>"$root/builds"; mkdir -p "\$(dirname "\$3")"; cp src.txt "\$3"
    while [[ -f "$root/build-waits" ]]; do sleep 0.1; done ;;
esac
EOF
echo 0.0.25 >"$root/blood-version"
# Signing writes a marker into the bundle; verifying checks it. $root/codesign-fails fails signing.
cat >"$bin/codesign" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$root/codesign.log"
target="\${!#}"
case " \$* " in
  *" --verify "*) [[ -f \$target/Contents/_CodeSignature/marker ]] ;;
  *) [[ ! -f "$root/codesign-fails" ]] || exit 1
     mkdir -p "\$target/Contents/_CodeSignature" && echo signed >"\$target/Contents/_CodeSignature/marker" ;;
esac
EOF
cat >"$bin/security" <<'EOF'
#!/usr/bin/env bash
echo '  1) ABC "Developer ID Application: Test Person (TEAM123)"'
EOF
# The process list: $root/ps holds the running executables.
cat >"$bin/ps" <<EOF
#!/usr/bin/env bash
[[ ! -f "$root/ps-fails" ]] || exit 1
cat "$root/ps" 2>/dev/null || true
EOF
chmod +x "$HOME/.blood/bin/blood" "$bin"/*
export PATH="$bin:$PATH"

# The source repository: the stand-in bundle script mirrors app/scripts/bundle.
repo="$HOME/code/pi-mega"
mkdir -p "$repo/app/scripts"
cat >"$repo/app/scripts/bundle" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"
app="build/PiMega.app"
blood build -o build/pimega
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp build/pimega "$app/Contents/MacOS/pimega"
echo '<plist/>' >"$app/Contents/Info.plist"
[[ -z ${SIGN-} ]] || echo "SIGN set" >>"$HOME/../sign-set"
echo "bundle: $app"
EOF
chmod +x "$repo/app/scripts/bundle"
echo pinned >"$repo/app/src.txt"
g() { HK=0 GIT_CONFIG_NOSYSTEM=1 git -C "$repo" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false "$@"; }
g init -q
g add -A && g commit -qm pinned
pinned="$(g rev-parse HEAD)"
echo head >"$repo/app/src.txt"
g commit -qam head
echo dirty >"$repo/app/src.txt"
export PI_MEGA_COMMIT="$pinned"
app="$HOME/Applications/PiMega.app"

# A clean install builds the pinned commit, stamps it and signs it as io.megadots.pi-mega.
out="$(SIGN=leak "$script" 2>&1)" || fail "install failed: $out"
[[ "$(cat "$app/Contents/MacOS/pimega")" == pinned ]] || fail "not built from the pinned archive"
[[ "$(cat "$app/Contents/Resources/commit")" == "$pinned" ]] || fail "commit stamp"
grep -q -- '--identifier io.megadots.pi-mega --sign Developer ID Application: Test Person (TEAM123)' \
  "$root/codesign.log" || fail "codesign call: $(cat "$root/codesign.log")"
[[ ! -e $root/sign-set ]] || fail "scripts/bundle ran with SIGN"
[[ "$(wc -l <"$root/builds")" -eq 1 ]] || fail "builds after install"
[[ "$(cat "$repo/app/src.txt")" == dirty ]] || fail "working tree changed"
[[ $out == *"built and signed $app"* ]] || fail "install output: $out"

# A second run is a no-op, also while the app runs.
echo "$app/Contents/MacOS/pimega" >"$root/ps"
out="$("$script" 2>&1)" || fail "rerun failed: $out"
[[ $out == *"is current"* ]] || fail "rerun output: $out"
[[ "$(wc -l <"$root/builds")" -eq 1 ]] || fail "rerun rebuilt"

# Running with another pin: refused, the bundle untouched.
before="$(cd "$app" && find . -type f -exec shasum {} + | sort)"
out="$(PI_MEGA_COMMIT="$(g rev-parse HEAD)" "$script" 2>&1)" && fail "replaced a running app"
[[ $out == *"quit PiMega from its menu first"* ]] || fail "running message: $out"
[[ "$(cd "$app" && find . -type f -exec shasum {} + | sort)" == "$before" ]] || fail "running app touched"
[[ "$(wc -l <"$root/builds")" -eq 1 ]] || fail "built while running"
: >"$root/ps"

# A ps that fails cannot say the app is stopped: refused, the bundle untouched.
touch "$root/ps-fails"
out="$(PI_MEGA_COMMIT="$(g rev-parse HEAD)" "$script" 2>&1)" && fail "installed without knowing whether the app runs"
[[ $out == *"cannot list processes"* ]] || fail "ps failure message: $out"
[[ "$(cd "$app" && find . -type f -exec shasum {} + | sort)" == "$before" ]] || fail "touched after a failed ps"
[[ "$(wc -l <"$root/builds")" -eq 1 ]] || fail "built after a failed ps"
rm "$root/ps-fails"

# Another Blood: refused, nothing installed.
trash "$app"
echo 0.0.26 >"$root/blood-version"
out="$("$script" 2>&1)" && fail "another Blood accepted"
[[ $out == *"0.0.26 is installed, but 0.0.25 is pinned"* ]] || fail "Blood message: $out"
[[ ! -e $app ]] || fail "installed with another Blood"
echo 0.0.25 >"$root/blood-version"

# A commit the repository lacks: refused, nothing installed.
out="$(PI_MEGA_COMMIT=0123456789012345678901234567890123456789 "$script" 2>&1)" && fail "missing commit accepted"
[[ $out == *"has no commit 0123456789012345678901234567890123456789"* ]] || fail "commit message: $out"
[[ ! -e $app ]] || fail "installed without the commit"
[[ "$(wc -l <"$root/builds")" -eq 1 ]] || fail "built on a refusal"

# Two installs at once: the second is refused while the first builds, and the first
# installs one whole bundle.
touch "$root/build-waits"
"$script" >"$root/first.log" 2>&1 &
first=$!
for _ in $(seq 50); do
  [[ "$(wc -l <"$root/builds")" -eq 2 ]] && break
  sleep 0.1
done
[[ "$(wc -l <"$root/builds")" -eq 2 ]] || fail "the first install never reached its build: $(cat "$root/first.log")"
# Without the lock the second would build too and wait like the first: give it 10 s to refuse.
"$script" >"$root/second.log" 2>&1 &
second=$!
for _ in $(seq 100); do
  kill -0 "$second" 2>/dev/null || break
  sleep 0.1
done
kill -0 "$second" 2>/dev/null && fail "a second install is running beside the first"
wait "$second" && fail "a second install ran beside the first"
out="$(cat "$root/second.log")"
[[ $out == *"another setup-pi-mega is running"* ]] || fail "second install message: $out"
rm "$root/build-waits"
wait "$first" || fail "the first install failed: $(cat "$root/first.log")"
[[ "$(cat "$app/Contents/Resources/commit")" == "$pinned" ]] || fail "commit stamp after two installs"
[[ ! -e $app/PiMega.app ]] || fail "a bundle nested inside the bundle"
[[ "$(wc -l <"$root/builds")" -eq 2 ]] || fail "the refused install built"

echo "setup-pi-mega: ok"
