#!/usr/bin/env fish
# conf.d/00-env.fish: ~/.blood/bin (a tool mise does not manage) is the last PATH
# entry when the folder exists and is not on PATH when it does not, whatever PATH
# the shell inherited, with and without mise. HOME is a temp folder; mise is a stub.

set -l env_file (path resolve (status dirname)/../conf.d/00-env.fish)
set -l fish (status fish-path)
set -l root (mktemp -d)
test -n "$root" -a -d "$root"; or exit 1
set -l home $root/home
set -l blood $home/.blood/bin
mkdir -p $home $root/bin $root/tool
# The stub prepends, as `mise env` and `mise activate` do.
printf '%s\n' '#!/bin/sh' "echo 'set -gx PATH $root/tool \$PATH'" >$root/bin/mise
chmod +x $root/bin/mise

function cleanup -V root
    if test -x /usr/bin/trash
        /usr/bin/trash $root
    else
        trash $root
    end
end

function fail -V root
    echo "FAIL: $argv" >&2
    cleanup
    exit 1
end

# The PATH a login fish ends with after sourcing the file, one entry per line.
function path_after -V env_file -V fish -V home
    env -i HOME=$home PATH=(string join : $argv) $fish --no-config -l -c "source $env_file; string join \n \$PATH"
end

for mise in with without
    set -l base /usr/bin /bin
    test $mise = with; and set base $root/bin $base

    # Absent: never added, and an inherited entry is removed.
    set -l got (path_after $base)
    contains -- $blood $got; and fail "$mise mise, absent: on PATH: $got"
    set got (path_after /usr/bin $blood $base)
    contains -- $blood $got; and fail "$mise mise, absent: inherited entry kept: $got"

    # Present: last, once, also when inherited in the middle or twice.
    mkdir -p $blood
    for inherited in "$base" "/usr/bin $blood $base" "$blood $base $blood /sbin"
        set got (path_after (string split ' ' $inherited))
        test "$got[-1]" = $blood; or fail "$mise mise, present, from '$inherited': not last: $got"
        test (count (string match -- $blood $got)) = 1; or fail "$mise mise, present, from '$inherited': not once: $got"
    end
    if test $mise = with
        contains -- $root/tool $got; or fail "the mise stub did not run: $got"
    end
    rmdir $blood
end

cleanup
echo "env-path: ok"
