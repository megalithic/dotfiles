---
name: swifties-cutover
description: Move this Mac's swifties tools (aeroplay, miccheckd, notiwatchd, pidewaved, avwatchd, shade, sup, handoffd from megalithic/swifties) to a new release, from the pin bump through the restarts to verified and reported. Use when someone asks to bump, cut over to, install or roll out a swifties version, or to check that the installed swifties release is healthy.
---

# Swifties cutover

The steps three cutovers repeated by hand (#49643, #54613/#62667, #66003). `check` does every read-only check and prints
one line each; run it before you report anything installed or running:

```bash
~/.dotfiles/.ultimate/skills/swifties-cutover/check [version]   # default: mise's current sup
```

Lines: `pins` (installed at the version; `warn` while the deployed pins still name the old one), `sums` (release `SHA256SUMS`), `copies` (`~/.local/bin` daemons equal the release), `appledbl` (no
`._*` files), `codesign`, one `launchd` per agent (running, on this version's path, started after its binary was
installed, `TERMINAL => rex` on notiwatch and pidewave; `handoff` is `off`, not a failure, while its agent is
commented out in the deployed config, and fails if it is loaded anyway), `sup` (`sup config --json`), `notiwatch` (the newest config
line is `config loaded: N rule(s)` with the config's rule count, not `config parse failed, keeping previous`), `idle`. Exit status 1 when any line fails.

## 1. Branch: pins and paths

In a hub branch worktree, run `prepare`. It refuses a version without a published GitHub release, rewrites
every swifties pin and app path in `config/mise/config.toml` (and any host overlay that pins one) and prints
the diff. It never installs, restarts or commits:

```bash
~/.dotfiles/.ultimate/skills/swifties-cutover/prepare <version>   # edits the checkout you run it in
```

A bump changes 12 lines: the eight `[tools.<swifty>] version` pins and the four in-place app paths in
`[bootstrap.macos.launchd.agents."io.swifties.*"]` (miccheck, aeroplay, shade, sup: `installs/<tool>/<version>/…`).
avwatch, notiwatch, pidewave and handoff run `~/.local/bin` copies and need no path change. Any other count means the
config's shape changed: read the diff before you go on. Then update by hand:

- any caller that uses a new flag or config key (`bin/notify`, `config/notiwatchd/config.json`, sup's config,
  `config/hammerspoon2/lib/seams.js`), with its tests (`bin/tests/notify.test.sh`).

## 2. Install

From the branch worktree: `mise install -f <tool>@<version>` for each of the eight, one call per tool (`-f` replaces a
cached asset from a re-cut release). The repo is private: when the agent's env has no GitHub token, mise gets a 404 on
the releases list, so prefix `MISE_GITHUB_TOKEN="$(gh auth token)"`. All eight share one `github:megalithic/swifties`
backend, so a single call naming all eight installs only the first. The postinstalls copy notiwatchd, pidewaved,
avwatchd and handoffd into `~/.local/bin`; a running daemon keeps its old binary until it restarts. A tool the
deployed config doesn't pin yet (a new product) is unknown to mise from the worktree: install it against the
worktree's config, `MISE_GLOBAL_CONFIG_FILE="$PWD/config/mise/config.toml" mise install -f <tool>@<version>`. Then run `check
<version>`: `sums`, `copies`, `appledbl` and `codesign` must be `ok` before anything restarts. Until landing, `pins`
is `warn` (the deployed config still pins the old version) and the app agents' `launchd` lines fail on their old
paths; both must be `ok` after step 3.

## 3. Restart, in this order

Ask Seth before any restart unless the relay says he approved restarts for this cutover: a restart blinks his panels
and drops a hint or toast on screen.

1. **Before landing, only when callers use a new flag:** restart the `~/.local/bin` daemons that callers reach, so the
   flag works the moment the caller lands: `launchctl kickstart -k gui/$(id -u)/dev.mise.io.swifties.<name>` for
   notiwatch, pidewave, avwatch.
2. **After landing and `activate-dotfiles`:** `mise bootstrap macos launchd-agents apply` rewrites the app agents'
   plists to the new paths and reloads them (miccheck, aeroplay, shade, sup). Kickstart any `~/.local/bin` daemon
   not restarted in step 1. Preview it from a worktree with
   `cd ~ && MISE_CONFIG_DIR=<worktree>/config/mise mise bootstrap macos launchd-agents apply -n`.
   handoffd has no agent until its block in `config/mise/config.toml` is uncommented: never start it by hand.
3. **Config reloads last:** a changed `config/notiwatchd/config.json` loads on notiwatchd's restart; a bad config
   keeps the old one, so the `notiwatch` line must show the new rule count.

Then `check` again: every `launchd` line `ok` (a `started before` line means that agent still runs the old binary).

## 4. Visible checks

- **Test toast** only when the `idle` line is `ok` (Seth idle five minutes or more), with harmless text, at normal
  urgency: `~/bin/notify -s hub-test -u normal -g swifties -t "Swifties <version>" -m "test toast"`. Confirm it in
  notiwatchd's log. Never test with `-s ultimate`: notiwatchd's `ultimate-time-sensitive` rule
  (`config/notiwatchd/config.json`) matches that source and forces `critical` with `ttl: 0`, whatever `-u` says, so
  it sticks on screen until dismissed; that source is reserved for real deadlines (`~/.ultimate/AGENTS.md`). Only
  when the cutover changed critical toasts, add one urgent test the same way with `-u critical` (still `hub-test`).
- When Seth is active, or a check needs his hands (hyper+Esc dismisses toasts, a Shade panel, MicCheck
  push-to-talk, AeroPlay routing, avwatch during a screen share): put them on one `ask` card, one question per
  check with what he should see and options for works / doesn't. Never post synthetic key events.

## 5. Other Macs and report

- Roll out to other Macs only when Seth asks, through each Mac's own @ultimate, with this skill and its own
  explicit approval from Seth for restarts.
- Report per machine: landed (sha), pushed (or held), installed (`check` lines `pins` to `codesign`), running
  (`launchd`, `sup`, `notiwatch`), visible checks done or on an open card, and who acts next.
