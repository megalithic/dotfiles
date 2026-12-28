# Startup environment, in order. Sorts first in conf.d: the tool snippets after
# it return early when their tool isn't on PATH yet. Not interactive-gated:
# Rex starts commands as `fish -l -c ...` with a bare PATH.

fish_add_path -gP ~/.local/bin ~/.dotfiles/bin /opt/homebrew/bin /opt/homebrew/sbin

# mise merges ~/.config/mise/config.$MISE_ENV.toml over the global config.
set -gx MISE_ENV (hostname -s)

# Clickable stacktraces (Phoenix dev / browser devtools); Hammerspoon picks the nvim.
set -gx PLUG_EDITOR "hammerspoon://nvim-open?file=__FILE__&line=__LINE__"

if command -sq mise
    if status is-interactive
        mise activate fish | source
    else if status is-login
        # One-shot env, no prompt hooks. Not `mise activate --shims`: shims/pi
        # would shadow the ~/.local/bin/pi wrapper.
        mise env -s fish | source
    end
end

# Tools mise doesn't manage go last, each only when installed, so they never
# shadow a mise tool or anything above. Without mise too, like the
# fish_add_path line at the top. An inherited entry is dropped first:
# fish_add_path leaves one where it was, and one for a removed folder stays.
while set -l i (contains -i -- ~/.blood/bin $PATH)
    set -e PATH[$i]
end
test -d ~/.blood/bin; and set -gx PATH $PATH ~/.blood/bin
