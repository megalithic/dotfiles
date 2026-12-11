#!/usr/bin/env bash
# Offline focus contract and terminal view checks; no Rex or network calls.
set -euo pipefail
BIN="$(cd "$(dirname "$0")/.." && pwd)"
export FOCUS_LIB="$BIN/../home/.pi/agent/lib/focus.mjs"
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
export TICKETS_DIR="$tmp/tickets" FOCUS_TK="$BIN/tk"
export NO_COLOR=1 COLUMNS=100 FOCUS_NO_PR=1 FOCUS_NOW=2026-01-10T12:00:00Z
mkdir -p "$TICKETS_DIR" "$tmp/repo"
cd "$tmp/repo"

ticket() { # id title status priority created parent tags
  cat >"$TICKETS_DIR/$1.md" <<EOF
---
id: $1
status: $3
priority: $4
created: $5
parent: $6
tags: [$7]
---
# $2
EOF
}
ticket fo-root 'Improve the sample workflow' open 2 2026-01-01T00:00:00Z '' ''
printf '\nAsana: https://example.com/task/1\n' >>"$TICKETS_DIR/fo-root.md"
ticket ta-a 'First task' open 1 2026-01-01T00:00:00Z fo-root ''
ticket ta-b 'Active task' in_progress 1 2026-01-02T00:00:00Z fo-root ''
ticket ta-c 'Third task' open 2 2026-01-01T00:00:00Z fo-root ''
ticket ta-d 'Fourth task' open 2 2026-01-01T00:00:00Z fo-root ''
ticket ta-e 'Fifth task' open 3 2025-01-01T00:00:00Z fo-root ''
ticket ta-closed 'Completed task' closed 0 2025-01-01T00:00:00Z fo-root ''
ticket si-a 'Check the sample test' open 0 2025-01-01T00:00:00Z fo-root side
ticket si-b 'Review sample config' in_progress 0 2025-01-01T00:00:00Z '' side
ticket si-c 'Recent side item' open 0 2025-01-01T00:00:00Z '' side
ticket si-d 'Just under three days' open 0 2025-01-01T00:00:00Z '' side
ticket si-closed 'Closed side item' closed 0 2025-01-01T00:00:00Z '' side
touch -d 2026-01-07T12:00:00Z "$TICKETS_DIR/si-a.md"
touch -d 2026-01-06T12:00:00Z "$TICKETS_DIR/si-b.md" "$TICKETS_DIR/si-closed.md"
touch -d 2026-01-10T11:00:00Z "$TICKETS_DIR/si-c.md"
touch -d 2026-01-07T12:00:01Z "$TICKETS_DIR/si-d.md"
cat >"$TICKETS_DIR/.focus.json" <<'EOF'
{"version":1,"ticket":"fo-root","set_at":"2026-01-01T00:00:00Z","next":{"text":"Write the sample test","by":"agent","at":"2026-01-10T10:00:00Z"}}
EOF
cp "$TICKETS_DIR/.focus.json" "$tmp/focus-original"

"$BIN/focus" --json >"$tmp/normal.json"
jq -e --arg dir "$TICKETS_DIR" '
  .state == "active" and .dir == $dir and .expect == "fo-root@2026-01-01T00:00:00Z" and
  .ticket == {id:"fo-root",title:"Improve the sample workflow",status:"open",url:"https://example.com/task/1"} and
  .next == {text:"Write the sample test",by:"agent",at:"2026-01-10T10:00:00Z"} and
  [.tasks[].id] == ["ta-a","ta-b","ta-c","ta-d","ta-e"] and
  .tasks[0].priority == 1 and .tasks[1].status == "in_progress" and
  .nextTask.id == "ta-b" and .sideCount == 4 and
  .stale == [{id:"si-a",title:"Check the sample test",days:3},{id:"si-b",title:"Review sample config",days:4}]
' "$tmp/normal.json" >/dev/null || fail 'normal JSON fields, ordering or stale boundary'
ok 'JSON: focus, next, ordered open tasks, active next task and repo-wide stale side items'

"$BIN/focus" >"$tmp/normal.txt"
cat >"$tmp/expected" <<'EOF'
  Focus  Improve the sample workflow
   Next  ▸ Write the sample test                                                          agent · 2h
         1   First task
         2 ▸ Active task
         3   Third task                                                                      +2 more
         4 side · 2 idle 3d+: Check the sample test, Review sample config?
EOF
diff -u "$tmp/expected" "$tmp/normal.txt" || fail 'normal plain view'
printf '\nCaptured normal view:\n'
cat "$tmp/normal.txt"
ok 'normal view has the designed gutter, task limit and aligned right columns'

"$BIN/rwt" focus --json >"$tmp/rwt.json"
cmp "$tmp/normal.json" "$tmp/rwt.json" || fail 'rwt passthrough'
ok 'rwt focus --json is an exact passthrough'

for command in set clear promote; do
  args=()
  case "$command" in set) args=(ta-a) ;; promote) args=(si-a) ;; esac
  cp -p "$TICKETS_DIR/si-a.md" "$tmp/side-original"
  rc=0
  "$BIN/focus" "$command" "${args[@]}" </dev/null 2>"$tmp/error" | cat >"$tmp/out" || rc=$?
  [ "$rc" = 6 ] || fail "$command refusal exit: $rc"
  rg -q 'only Seth sets the focus.*run it in your own terminal' "$tmp/error" || fail "$command refusal message"
  cmp "$tmp/focus-original" "$TICKETS_DIR/.focus.json" || fail "$command changed focus"
  cmp "$tmp/side-original" "$TICKETS_DIR/si-a.md" || fail "$command changed tags"
  ok "$command refuses non-TTY stdin/stdout without changing files"
done

expect="$("$BIN/focus" --json | jq -r .expect)"
printf 'agent input\n' | "$BIN/focus" next '  Write' 'the next test  ' --expect "$expect"
jq -e '.next == {text:"Write the next test",by:"agent",at:"2026-01-10T12:00:00.000Z"}' "$TICKETS_DIR/.focus.json" >/dev/null || fail 'agent next'
ok 'piped next records agent and trims to a single line'

id="$("$BIN/focus" side 'A sample side item' -d 'Sample description' --expect "$expect")" || fail 'side create'
[ -f "$TICKETS_DIR/$id.md" ] || fail "side id: $id"
rg -q '^tags: \[side\]$' "$TICKETS_DIR/$id.md" &&
  rg -q '^parent: fo-root$' "$TICKETS_DIR/$id.md" &&
  rg -q '^Sample description$' "$TICKETS_DIR/$id.md" || fail 'side fields'
rm "$TICKETS_DIR/$id.md"
ok 'side creates a real tk ticket in the store, tagged side under the focus'

# macOS script gives the child both TTYs even when this suite is piped.
script -q /dev/null "$BIN/focus" set fo-ro </dev/null >"$tmp/script" 2>&1 || fail "script set: $(cat "$tmp/script")"
jq -e '.version == 1 and .ticket == "fo-root" and .next == null and .set_at == "2026-01-10T12:00:00.000Z"' "$TICKETS_DIR/.focus.json" >/dev/null || fail "TTY set: $(cat "$tmp/script")"
ok 'TTY set accepts a unique partial id and writes the versioned focus atomically'

# Snapshot store contents (not lock metadata) so refusals cannot hide a new side file.
snapshot() {
  node --input-type=module <<'EOF'
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.env.TICKETS_DIR;
console.log(JSON.stringify(readdirSync(dir).filter(name => name !== '.lock').sort().map(name => [name, readFileSync(join(dir, name)).toString('hex')])));
EOF
}
for command in next side; do
  snapshot >"$tmp/before"
  rc=0
  "$BIN/focus" "$command" 'Sample text' </dev/null >"$tmp/out" 2>"$tmp/error" || rc=$?
  [ "$rc" = 2 ] || fail "$command missing expect exit: $rc"
  rg -q 'agents pass --expect from `focus --json`' "$tmp/error" || fail 'missing expect hint'
  snapshot >"$tmp/after"
  cmp "$tmp/before" "$tmp/after" || fail 'missing expect wrote store'
done
ok 'non-TTY next and side require --expect and leave all store bytes unchanged'

for transition in switch clear reselect; do
  cp "$tmp/focus-original" "$TICKETS_DIR/.focus.json"
  expect="$("$BIN/focus" --json | jq -r .expect)"
  TRANSITION="$transition" node --input-type=module <<'EOF'
const { clearFocus, setFocus } = await import(process.env.FOCUS_LIB);
if (process.env.TRANSITION !== 'switch') clearFocus(process.cwd());
if (process.env.TRANSITION !== 'clear') setFocus(process.cwd(), process.env.TRANSITION === 'switch' ? 'ta-a' : 'fo-root');
EOF
  snapshot >"$tmp/before"
  for command in next side; do
    rc=0
    "$BIN/focus" "$command" 'Delayed sample text' --expect "$expect" >"$tmp/out" 2>"$tmp/error" || rc=$?
    [ "$rc" = 6 ] || fail "$transition stale $command exit: $rc"
    rg -q 'focus changed to .* since this turn started; not written' "$tmp/error" || fail 'stale expect message'
    snapshot >"$tmp/after"
    cmp "$tmp/before" "$tmp/after" || fail "$transition stale $command wrote store"
  done
  ok "delayed non-TTY next and side refuse after $transition with byte-identical store"
done

# A queued next must check the expectation after taking the shared lock.
cp "$tmp/focus-original" "$TICKETS_DIR/.focus.json"
expect="$("$BIN/focus" --json | jq -r .expect)"
mkdir "$TICKETS_DIR/.lock"
"$BIN/focus" next 'Queued next step' --expect "$expect" >"$tmp/queued-out" 2>"$tmp/queued-error" &
next_pid=$!
sleep 0.3
kill -0 "$next_pid" 2>/dev/null || fail 'next did not wait for the store lock'
jq '.ticket = "ta-a"' "$TICKETS_DIR/.focus.json" >"$tmp/switched"
cp "$tmp/switched" "$TICKETS_DIR/.focus.json"
rmdir "$TICKETS_DIR/.lock"
snapshot >"$tmp/before"
rc=0
wait "$next_pid" || rc=$?
[ "$rc" = 6 ] || fail "queued next exit: $rc"
snapshot >"$tmp/after"
cmp "$tmp/before" "$tmp/after" || fail 'queued stale next wrote store'
ok 'queued next refuses a focus switched while it waited for the lock'

# Literal null carries a no-focus observation, not permission to use a new focus.
rm "$TICKETS_DIR/.focus.json"
"$BIN/focus" --json | jq -e '.expect == null' >/dev/null || fail 'no-focus expect'
id="$("$BIN/focus" side 'Unparented sample' --expect null)"
! rg -q '^parent:' "$TICKETS_DIR/$id.md" || fail 'no-focus side was parented'
rm "$TICKETS_DIR/$id.md"
cp "$tmp/focus-original" "$TICKETS_DIR/.focus.json"
snapshot >"$tmp/before"
rc=0
"$BIN/focus" side 'Delayed sample' --expect null >"$tmp/out" 2>"$tmp/error" || rc=$?
[ "$rc" = 6 ] || fail 'no-focus expectation accepted a new focus'
snapshot >"$tmp/after"
cmp "$tmp/before" "$tmp/after" || fail 'no-focus expectation wrote store'
ok 'null expectation permits unparented side only while focus stays absent'

# Hold a real tk edit open: promote must not replace the file being edited.
mkfifo "$tmp/editor-release"
export EDITOR_READY="$tmp/editor-ready" EDITOR_RELEASE="$tmp/editor-release"
cat >"$tmp/editor" <<'EOF'
#!/usr/bin/env bash
touch "$EDITOR_READY"
read -r _ <"$EDITOR_RELEASE"
sed -i 's/status: open/status: closed/' "$1"
EOF
chmod +x "$tmp/editor"
script -q /dev/null env EDITOR="$tmp/editor" "$BIN/tk" edit si-a </dev/null >"$tmp/edit-out" 2>&1 &
edit_pid=$!
for _ in {1..200}; do
  [ ! -f "$EDITOR_READY" ] || break
  sleep 0.025
done
[ -f "$EDITOR_READY" ] || fail "tk edit never opened editor: $(cat "$tmp/edit-out")"
snapshot >"$tmp/before"
if node --input-type=module >"$tmp/out" 2>"$tmp/error" <<'EOF'
const { promote } = await import(process.env.FOCUS_LIB);
promote(process.cwd(), 'si-a');
EOF
then fail 'promote ignored tk edit lock'; fi
rg -q "another process is updating this repo's tickets; retry" "$tmp/error" || fail 'promote busy message'
snapshot >"$tmp/after"
cmp "$tmp/before" "$tmp/after" || fail 'promote replaced locked tk file'
printf 'done\n' >"$EDITOR_RELEASE"
wait "$edit_pid" || fail 'tk edit failed'
node --input-type=module <<'EOF'
const { promote } = await import(process.env.FOCUS_LIB);
promote(process.cwd(), 'si-a');
EOF
rg -q '^status: closed$' "$TICKETS_DIR/si-a.md" && rg -q '^tags: \[\]$' "$TICKETS_DIR/si-a.md" || fail 'promote lost completed edit'
cp -p "$tmp/side-original" "$TICKETS_DIR/si-a.md"
ok 'promote refuses while tk edit owns lock, then preserves the completed edit'

# A TTY view uses the expired cache without even trying gh.
git init -q -b main .
git -c commit.gpgsign=false -c user.email=demo@example.invalid -c user.name=demo commit -qm init --allow-empty
git checkout -q -b sample
export XDG_CACHE_HOME="$tmp/cache" RWT_GH="$tmp/gh" RWT_TEST_GH_CALLS="$tmp/gh-calls"
mkdir -p "$XDG_CACHE_HOME/rwt/pr"
cache_key="$(printf '%s' "$PWD" | shasum -a 256 | cut -c1-16)"
jq -cn --arg w "$PWD" '{worktree:$w,branch:"sample",fetched:0,pr:{number:7,state:"OPEN",isDraft:false,statusCheckRollup:[]}}' >"$XDG_CACHE_HOME/rwt/pr/$cache_key.json"
cat >"$RWT_GH" <<'EOF'
#!/usr/bin/env bash
echo called >>"$RWT_TEST_GH_CALLS"
exit 1
EOF
chmod +x "$RWT_GH"
script -q /dev/null env -u FOCUS_NO_PR "$BIN/focus" </dev/null >"$tmp/cached-view" 2>&1 || fail 'TTY cached view'
rg -q '#7' "$tmp/cached-view" || fail "cached PR missing: $(cat "$tmp/cached-view")"
[ ! -s "$RWT_TEST_GH_CALLS" ] || fail 'focus view called gh'
ok 'TTY focus shows an expired cached PR with zero gh calls'

# Disk content is untrusted even when it bypasses the sanitized writers.
node --input-type=module <<'EOF'
import { readFileSync, writeFileSync } from 'node:fs';
const dir = process.env.TICKETS_DIR;
const unsafe = 'Sample\u001b[2J\u001b[H\u009b title';
const path = `${dir}/fo-root.md`;
writeFileSync(path, readFileSync(path, 'utf8').replace('# Improve the sample workflow', `# ${unsafe}`));
const focus = JSON.parse(readFileSync(`${dir}/.focus.json`, 'utf8'));
focus.next.text = unsafe;
writeFileSync(`${dir}/.focus.json`, JSON.stringify(focus));
EOF
"$BIN/focus" >"$tmp/unsafe-plain"
script -q /dev/null "$BIN/focus" </dev/null >"$tmp/unsafe-tty" 2>&1 || fail 'TTY sanitized view'
node --input-type=module - "$tmp/unsafe-plain" "$tmp/unsafe-tty" <<'EOF'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
for (const path of process.argv.slice(2)) {
  const text = readFileSync(path, 'utf8');
  assert(!/[\u001b\u007f-\u009f]/u.test(text), path);
  assert(text.includes('Sample[2J[H title'), path);
}
EOF
sed -i 's/# Sample.*/# Improve the sample workflow/' "$TICKETS_DIR/fo-root.md"
cp "$tmp/focus-original" "$TICKETS_DIR/.focus.json"
ok 'plain and TTY focus strip ticket and next ESC/C1 controls'

# Exercise every library writer: CLI-only TTY guards cannot hide an unsafe store.
git init -q "$tmp/unsafe"
mkdir "$tmp/unsafe/.tickets"
cp "$TICKETS_DIR/fo-root.md" "$TICKETS_DIR/si-a.md" "$tmp/unsafe/.tickets/"
cp "$tmp/focus-original" "$tmp/unsafe/.tickets/.focus.json"
TICKETS_DIR="$tmp/unsafe/.tickets" node --input-type=module <<'EOF'
import assert from 'node:assert/strict';
const lib = await import(process.env.FOCUS_LIB);
for (const [writer, args] of [
  ['setFocus', ['fo-root']], ['clearFocus', []], ['setNext', ['Test']],
  ['fileSide', ['Sample side']], ['promote', ['si-a']],
]) {
  assert.throws(() => lib[writer](process.cwd(), ...args), (err) => err.code === 6 && /tk dir --create/.test(err.message), writer);
  console.log(`refused unsafe store: ${writer}`);
}
EOF
cmp "$tmp/focus-original" "$tmp/unsafe/.tickets/.focus.json" || fail 'unsafe writer changed focus'
[ "$(fd -t f . "$tmp/unsafe/.tickets" | wc -l | tr -d ' ')" = 2 ] || fail 'unsafe writer created a ticket'
ok 'all five writers refuse an in-repo tickets folder before writing'

rm "$TICKETS_DIR/.focus.json"
cat >"$tmp/expected" <<'EOF'
  Focus  none
         rwt focus set <id> picks one · 4 side
EOF
"$BIN/focus" >"$tmp/out"
diff -u "$tmp/expected" "$tmp/out" || fail 'no focus view'
ok 'no-focus view'

cp "$tmp/focus-original" "$TICKETS_DIR/.focus.json"
mkdir "$tmp/tasks"
mv "$TICKETS_DIR"/ta-*.md "$tmp/tasks/"
cat >"$tmp/expected" <<'EOF'
  Focus  Improve the sample workflow
   Next  ▸ Write the sample test                                                          agent · 2h
         no tasks yet
         4 side · 2 idle 3d+: Check the sample test, Review sample config?
EOF
"$BIN/focus" >"$tmp/out"
diff -u "$tmp/expected" "$tmp/out" || fail 'no tasks view'
ok 'no-tasks view'

sed -i 's/status: open/status: closed/' "$TICKETS_DIR/fo-root.md"
cat >"$tmp/expected" <<'EOF'
  Focus  ✓ Improve the sample workflow  done
         rwt focus set <id> picks the next one
EOF
"$BIN/focus" >"$tmp/out"
diff -u "$tmp/expected" "$tmp/out" || fail 'closed focus view'
ok 'closed focus view'

[ "$(TICKETS_DIR="$tmp/absent" "$BIN/focus")" = 'no tickets in this repo' ] || fail 'no folder view'
TICKETS_DIR="$tmp/absent" "$BIN/focus" --json | jq -e '.state == "none-folder"' >/dev/null || fail 'no folder JSON'
ok 'no-folder view exits successfully'
printf '\n%d checks passed\n' "$pass"
