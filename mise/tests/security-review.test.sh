#!/usr/bin/env bash
# security-review: records survive a rebase, clean merges pass, pre-push refuses
# unreviewed commits to main only. Runs in a disposable repository.
set -euo pipefail

script="$(cd "$(dirname "$0")/../scripts" && pwd)/security-review"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
export HK=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
git init -q -b main
git config user.email fixture@example.invalid
git config user.name Fixture
git config commit.gpgsign false

commit() {
  echo "$1" >>"${2:-file}"
  git add -A
  git commit -qm "$1"
  git rev-parse HEAD
}
expect() { # expect <description> <want> <got>
  [[ "$2" == "$3" ]] || {
    printf 'FAIL %s\nwant: %s\ngot:  %s\n' "$1" "$2" "$3" >&2
    exit 1
  }
}
push_input() { printf 'refs/heads/%s %s refs/heads/%s %s\n' "${3:-main}" "$1" "${3:-main}" "$2"; }

base=$(commit base)
commit one >/dev/null
two=$(commit two)
expect "unrecorded commits are listed" "2" "$("$script" missing "$base" "$two" | wc -l | tr -d ' ')"
if push_input "$two" "$base" | "$script" pre-push 2>/dev/null; then expect "pre-push refuses" refused passed; fi
push_input "$two" "$base" other | "$script" pre-push # Only main is gated.

if printf 'refs/heads/main %s refs/heads/main %s' "$two" "$base" | "$script" pre-push 2>/dev/null; then
  expect "unterminated unreviewed row is refused" refused passed
fi
"$script" record "$base" "$two" '#42' >/dev/null
printf 'refs/heads/main %s refs/heads/main %s' "$two" "$base" | "$script" pre-push
expect "recorded range passes" "" "$("$script" missing "$base" "$two")"
push_input "$two" "$base" | "$script" pre-push

# A signing rebase rewrites shas but not content: still recorded.
git rebase -q --force-rebase "$base"
expect "rebase rewrote shas" "yes" "$([[ "$(git rev-parse HEAD)" != "$two" ]] && echo yes)"
expect "rebased commits stay recorded" "" "$("$script" missing "$base" HEAD)"

# A changed commit message or diff is a different commit.
git commit -q --amend -m "two, reworded"
expect "reworded commit needs review" "1" "$("$script" missing "$base" HEAD | wc -l | tr -d ' ')"
git reset -q --hard "$two"
# Whitespace matters (indentation, string literals): same message, new review.
sed -i 's/^two$/two /' file
git commit -q -a --amend --no-edit
expect "whitespace-only amend needs review" "1" "$("$script" missing "$base" HEAD | wc -l | tr -d ' ')"
git reset -q --hard "$two"

# Malformed hook input fails closed.
if printf 'refs/heads/main %s refs/heads/main\n' "$two" | "$script" pre-push 2>/dev/null; then
  expect "short row is rejected" refused passed
fi
if printf 'refs/heads/main main refs/heads/main %s\n' "$base" | "$script" pre-push 2>/dev/null; then
  expect "non-oid row is rejected" refused passed
fi

# A clean merge needs no record; its side commit does.
git checkout -q -b side "$base"
side=$(commit side other)
git checkout -q main
git merge -q --no-edit side
expect "clean merge: only the side commit" "side" "$("$script" missing "$two" HEAD | cut -d' ' -f2-)"
"$script" record "$two" HEAD '#43' >/dev/null
expect "after record" "" "$("$script" missing "$two" HEAD)"

# A conflicted merge carries its own resolution and needs a record.
merged=$(git rev-parse HEAD)
git checkout -q -b clash "$side"
commit clash-side >/dev/null
git checkout -q main
commit clash-main >/dev/null
git merge -q --no-edit clash >/dev/null 2>&1 || true
printf 'resolved\n' >file
git add file
git commit -q --no-edit
expect "conflicted merge needs review" "yes" \
  "$("$script" missing "$merged" HEAD | grep -q "Merge branch 'clash'" && echo yes)"

# A modify/delete conflict resolved by keeping one side's tree as is: merge-tree's
# tree matches, but the resolution is still a decision that needs review.
tip=$(git rev-parse HEAD)
git checkout -q -b gone "$tip"
git rm -q other
git commit -qm "drop other"
git checkout -q main
commit kept other >/dev/null
"$script" record "$tip" gone '#44' >/dev/null
"$script" record "$tip" main '#45' >/dev/null
git merge -q --no-edit gone >/dev/null 2>&1 || true
git add other
git commit -q --no-edit
expect "merge-tree reproduces the kept tree" "$(git rev-parse 'HEAD^{tree}')" \
  "$(git merge-tree --write-tree --no-messages HEAD^1 HEAD^2 | head -1)"
expect "modify/delete resolution needs review" "yes" \
  "$("$script" missing "$tip" HEAD | grep -q "Merge branch 'gone'" && echo yes)"

expect "record rejects a non-id review" "1" "$("$script" record "$base" "$two" approved 2>/dev/null || echo 1)"
echo "security-review: rebase-stable records, clean merges pass, unreviewed pushes to main refused"
