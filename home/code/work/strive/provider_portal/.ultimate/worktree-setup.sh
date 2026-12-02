#!/bin/sh
set -e
src="$ULTIMATE_SOURCE"

[ -f .env ] || cp "$src/.env" .env
mise trust --quiet .

# Dependency builds this checkout's mix.lock pins, found in $1/_build/dev.
built() {
  awk -F'"' -v lib="$1/_build/dev/lib" '
    /^  "[^"]+": \{:hex,/ {
      app = lib "/" $2 "/ebin/" $2 ".app"
      while ((getline line < app) > 0) if (index(line, "{vsn,\"" $4 "\"}")) { n++; break }
      close(app)
    }
    END { print n + 0 }
  ' mix.lock
}

# Seed from the checkout whose builds match this mix.lock best: the main
# checkout's can lag behind its own lock, and every stale dependency costs a
# recompile under the 120 s limit. Only checkouts with the same mix.lock compete.
seed=$src
best=$(built "$src")
candidates=$(git -C "$src" worktree list --porcelain | sed -n 's/^worktree //p')
while IFS= read -r dir; do
  if [ "$dir" = "$PWD" ] || [ "$dir" = "$src" ] || ! cmp -s mix.lock "$dir/mix.lock"; then
    continue
  fi
  score=$(built "$dir")
  [ "$score" -gt "$best" ] || continue
  seed=$dir
  best=$score
done <<EOF
$candidates
EOF
echo "seed: $seed ($best of $(grep -c '^  "[^"]*": {:hex,' mix.lock) dependency builds current)"

# Copy into this worktree's git dir, outside the work tree, then rename into
# place: a copy cut off by the timeout never looks finished to a rerun.
tmp="$(git rev-parse --absolute-git-dir)/seed"
rm -rf "$tmp"
mkdir -p "$tmp"
for dir in deps _build assets/node_modules; do
  [ -e "$dir" ] || [ ! -d "$seed/$dir" ] || {
    /bin/cp -Rc "$seed/$dir" "$tmp/${dir##*/}"
    mv "$tmp/${dir##*/}" "$dir"
  }
done
rm -rf "$tmp"

case "$PWD" in
  */lander/* | */ult-lander-*)
    name=ult_lander
    ;;
  *)
    id=$(basename "$PWD")
    id=${id##*-}
    name=ult_$id
    port=$((20000 + id % 1000 * 10))
    ;;
esac

status=0
grep -v -e '^GIT_WORKTREE=' -e '^PORT=' -e '^LIVE_DEBUGGER_PORT=' -e '^RX_METRICS_PORT=' .env >.env.tmp || status=$?
[ "$status" -le 1 ]
echo "GIT_WORKTREE=$name" >>.env.tmp
[ -z "$port" ] || printf 'PORT=%s\nLIVE_DEBUGGER_PORT=%s\nRX_METRICS_PORT=%s\n' "$port" $((port + 1)) $((port + 2)) >>.env.tmp
mv .env.tmp .env
