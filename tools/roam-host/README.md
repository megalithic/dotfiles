# roam-host

One standing [Pi Roam](https://www.npmjs.com/package/@earendil-works/pi-roam) on a Mac, opened from a phone's
browser over the tailnet. `mise/scripts/roam-host` installs, runs and routes it; this folder pins the package and holds
the one small plugin the install needs.

| What | Where |
| --- | --- |
| Roam itself | the npm package pinned here (`package.json`, `package-lock.json`: exactly 1.11.0), installed into `node_modules/` here, never globally |
| Everything Roam keeps (stores, sign-ins, plugins, sockets) | `~/.local/share/roam-host`, mode 0700 (`pi-roam --dir`) |
| Port | `127.0.0.1:18850`, and the same port on the tailnet name |
| LaunchAgent | `dev.mise.com.megadots.roam-host` (host overlay in `config/mise/`), log `~/Library/Logs/roam-host.log` |

The data folder is under `~/.local/share` because that is where this Mac's other long-lived app data lives; it is
outside the repository, outside `/tmp`, and outside `~/.pi` and `~/.config/pi`, which belong to pi. `--dir` keeps the
whole Roam there, so it also reads no plugins from `~/.config/pi/plugins`. **Nothing backs this folder up.**

## What you are exposing

- Roam's agent reads and changes files and runs commands on this Mac as you, with no sandbox. Whoever passes Roam's
  sign-in gets that.
- The route is Tailscale Serve: tailnet only, never Funnel (`serve` refuses to start and `route on` refuses while
  Funnel is on for the port). Every device your tailnet's access rules let reach this Mac can load the sign-in page;
  Roam's own sign-in is the only gate behind that.
- Roam 1.11.0 is an early release. The model you sign in reads whatever you show it.
- It answers only while the Mac is awake.

## Activate

```sh
mise/scripts/roam-host install                    # npm ci from the lockfile, data folder, address plugin
mise bootstrap macos launchd-agents apply         # loads the LaunchAgent, which runs `roam-host serve`
mise/scripts/roam-host route on                   # tailnet https on :18850 -> 127.0.0.1:18850
mise/scripts/roam-host status                     # running; local 200; tailnet 200
```

`status` prints the address to open. Signed out, the page says "Signed out" and every data route answers 401.

## Sign in

Roam signs its owner in with a one-time link (10 minutes, one use). `roam-host` never writes it to a log: `serve`
replaces it in the log line, and `link` refuses to print unless its output is a terminal.

```sh
mise/scripts/roam-host link          # in your own terminal: the link at the tailnet name, to open on the phone
mise/scripts/roam-host link --open   # or: sign in this Mac's browser, then Settings → Public address →
                                     # "Sign in another device" shows a link and QR code for the phone
```

Then sign in one model: Settings → + New → Model provider.

## Invariants

- **The owner link reaches a terminal or nothing.** It signs in as this Mac's owner. `link` is the only command that
  prints it and refuses when its output is not a terminal. `serve` replaces it before the log. There is no general
  passthrough to `pi-roam` (bare `pi-roam` and `pi-roam start` print one): `plugin` passes only the plugin
  subcommands and replaces a link in captured output. A new command that runs `pi-roam` keeps this.
- **Roam never starts without the tailnet name.** The plugin reads the name once, at start, so a Roam started
  without it answers 403 on the tailnet until restarted. Two commands can start one: `serve`, which waits for
  Tailscale as long as it takes, and `link`, because `pi-roam start` is the only way to ask for an owner link and it
  starts a Roam when none runs. Both refuse under Funnel and pass the address and the port. A new command that may
  start Roam does the same.

## Why a plugin

Roam refuses a request whose `Host` it does not know (403), and a name is normally added in Settings → Public address,
which needs a signed-in page: the phone could not reach the page to sign in. `plugin/` admits the one name the
launcher reads from Tailscale at each start and passes in `ROAM_HOST_ADDRESS` (`<tailnet name>:18850`, never stored),
and makes it the Pi's public address. It changes nothing about sign-in. `install` copies it to
`~/.local/share/roam-host/plugins/roam-host-address`; it is the only plugin installed.

## The PATH Roam's agents get

Roam's agents run their commands in the environment `roam-host` builds at start (`load_env`), not in a login
shell's: a fixed base (`/opt/homebrew/bin`, `/usr/local/bin`, the system folders), then what `mise env` puts in front
of it, without the versioned install folders of the swifties tools, then the mise shims, then `~/.blood/bin` when that
folder exists. Blood is not installed by mise; it goes last so it shadows nothing. Fish adds the same folder, also
last, in `config/fish/conf.d/00-env.fish` (tested by `config/fish/tests/env-path.test.fish`). A running Roam keeps the PATH it started with: restart the agent after a
change (`launchctl kickstart -k gui/$(id -u)/dev.mise.com.megadots.roam-host`).

## Add a plugin later

```sh
mise/scripts/roam-host plugin install <folder | npm:name@version | git:host/path@ref> --yes
mise/scripts/roam-host plugin list
```

A plugin is code that runs as you. Read it and pin a version or commit first.

## Stop, start, remove

```sh
launchctl bootout gui/$(id -u)/dev.mise.com.megadots.roam-host        # stop until the next login
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.mise.com.megadots.roam-host.plist   # start again
```

Remove it for good: delete the `com.megadots.roam-host` agent from the host overlay first (or the next
`mise bootstrap` puts it back), then:

```sh
mise/scripts/roam-host route off
launchctl bootout gui/$(id -u)/dev.mise.com.megadots.roam-host
trash ~/Library/LaunchAgents/dev.mise.com.megadots.roam-host.plist
trash ~/.local/share/roam-host ~/Library/Logs/roam-host.log    # the data: sessions and sign-ins go with it
trash ~/.dotfiles/tools/roam-host/node_modules
```

## Upgrade

Change the version in `package.json` and in `mise/scripts/roam-host`, run `npm install --package-lock-only
--ignore-scripts` here, then `roam-host install` and restart the agent. Roam's stored format may change between
releases; nothing here migrates or backs up the data folder.

## Test

`mise run test:mise` runs `mise/tests/roam-host.test.sh`: a temp `HOME`, stubs for mise, Tailscale, npm and pi-roam.
