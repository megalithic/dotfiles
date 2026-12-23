#!/bin/sh
# Picker side of snap_search (snap.lua): fzf over the text capture of every
# terminal pane in the session, newest rows first, the focused pane's first.
# Enter runs snap_land, which opens copy mode on that pane at that row.
#   search.sh DIR REX FZF SESSION
#   search.sh DIR preview I LINE    (fzf's preview)
set -eu
dir=$1
tab=$(printf '\t')

if [ "${2-}" = preview ]; then
  # shortcut: prints the whole capture for fzf to scroll; slice it if huge panes get slow.
  exec awk -v l="$4" '{ printf "%s%6d  %s\033[0m\n", (NR == l ? "\033[7m" : "\033[2m"), NR, $0 }' "$dir/text.$3.txt"
fi

rex=$2 fzf=$3 session=$4
trap 'rm -rf "$dir"' EXIT

list() {
  while IFS=$tab read -r i block label; do
    awk -v i="$i" -v label="$label" \
      '/[^[:space:]]/ { printf "%s\t%d\t\033[2m%s\033[0m\t%s\n", i, NR, label, $0 }' "$dir/text.$i.txt" |
      /usr/bin/tail -r |
      # A line repeated in a pane (prompts, redraws) shows once, at its newest row.
      awk '{ k = $0; sub(/^[^\t]*\t[^\t]*\t[^\t]*\t/, "", k) } !seen[k]++'
  done <"$dir/index.tsv"
}

out=$(list | "$fzf" --ansi --delimiter "$tab" --with-nth 3.. --nth 2.. \
  --exact --scheme history --layout reverse --tiebreak index --print-query --prompt 'session> ' \
  --with-shell '/bin/sh -c' \
  --preview "/bin/sh '$0' '$dir' preview {1} {2}" \
  --preview-window 'down,50%,+{2}-/2') || exit 0

query=$(printf '%s\n' "$out" | sed -n 1p)
pick=$(printf '%s\n' "$out" | sed -n 2p)
[ -n "$pick" ] || exit 0
i=$(printf '%s\n' "$pick" | cut -f1)
line=$(printf '%s\n' "$pick" | cut -f2)
block=$(awk -F "$tab" -v i="$i" '$1 == i { print $2 }' "$dir/index.tsv")

# The layer closes as soon as this exits, so leave failures in snap's log.
if ! err=$("$rex" "do" snap_land session_id="$session" block_id="$block" line="$line" query="$query" 2>&1); then
  mkdir -p "$HOME/.local/state/rex-snap"
  printf '%s snap_land: %s\n' "$(date +%H:%M:%S)" "$err" >>"$HOME/.local/state/rex-snap/error.log"
fi
