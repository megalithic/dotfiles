# roam-host

One standing [Pi Roam](https://www.npmjs.com/package/@earendil-works/pi-roam) on a Mac, opened from a phone's
browser over the tailnet. `mise/scripts/roam-host` installs, runs and routes it; this folder pins the package and holds
the one small plugin the install needs.

| What | Where |
| --- | --- |
| Roam itself | the npm package pinned here, one pin per version: 1.11.0 in this folder (`package.json`, `package-lock.json`), 1.12.0 in `1.12.0/`. Each installs into its own `node_modules/`, never globally |
| Which Mac gets which version, and which one runs | `hosts` ("Two Macs" below) |
| Everything Roam keeps (stores, sign-ins, plugins, sockets) | `~/.local/share/roam-host`, mode 0700 (`pi-roam --dir`) |
| Port | `127.0.0.1:18850`, and the same port on the tailnet name |
| LaunchAgent | host overlays in `config/mise/`: workbookpro `dev.mise.com.megadots.roam-host` (runs `roam-host serve`), megabookpro `dev.mise.com.megadots.pi-mega` (runs PiMega, which runs `roam-host serve`); log `~/Library/Logs/roam-host.log` on both |

The data folder is under `~/.local/share` because that is where this Mac's other long-lived app data lives; it is
outside the repository, outside `/tmp`, and outside `~/.pi` and `~/.config/pi`, which belong to pi. `--dir` keeps the
whole Roam there, so it also reads no plugins from `~/.config/pi/plugins`. **Nothing backs this folder up.**

## What you are exposing

- Roam's agent reads and changes files and runs commands on this Mac as you, with no sandbox. Whoever passes Roam's
  sign-in gets that.
- The route is Tailscale Serve: tailnet only, never Funnel (`serve` refuses to start and `route on` refuses while
  Funnel is on for the port). Every device your tailnet's access rules let reach this Mac can load the sign-in page;
  Roam's own sign-in is the only gate behind that.
- Roam 1.11.0 and 1.12.0 are early releases. The model you sign in reads whatever you show it.
- It answers only while the Mac is awake.

## Two Macs

One repository serves both Macs, and only one of them may run the standing Roam: a Roam that starts takes up
unfinished work by itself, so two Roams on copies of one data folder would each do it. `hosts` holds both facts, one
line per Mac:

```text
<hostname -s>  <Roam version>  on|off
```

- **Version.** `install` installs the version on this Mac's line, from that version's own pin folder, and refuses
  when the lockfile there pins another. A Mac never installs the other Mac's version, whatever lands in the
  repository. An unlisted Mac has no Roam.
- **On or off.** Both host overlays declare a LaunchAgent that runs `roam-host serve` (workbookpro directly,
  megabookpro through PiMega), so `mise run up` loads one on both. On a Mac that is off, `serve` starts nothing and stays up (KeepAlive has nothing to restart); the log says once which Mac is on.
  `link` and `route on` refuse there. More than one `on`, a Mac listed twice or a malformed line stops every command.
- **The data folder names its Mac.** `roam-host-owner` in the data folder holds one hostname: the only Mac where a
  Roam may start on that folder or on any copy of it. `serve` idles and `link` and `route on` refuse anywhere else,
  whatever that Mac's `hosts` says and whether or not the Macs can reach each other. A new folder becomes the Mac's
  that first starts on it. A folder that holds Roam's data and no such file is from before the file existed and
  belongs to `legacy-owner` in `hosts` on every Mac alike, so an unmarked copy of it starts nowhere else.
  `roam-host handover <Mac>`, run on the owner, renames the owner, then stops the Roam running there and waits out
  every command that was already allowed to start one; under KeepAlive `serve` comes back and idles. When it
  exits 0, no Roam runs on the folder there and none starts again. Only `pi-roam status` answering "not running" counts as stopped: it
  exits 1 for "starting" and "not answering" too, and for a Node it cannot run on. When it fails (a Roam that will
  not stop, no pinned `pi-roam` to ask, any other answer), the folder is already given away and the copy must wait: fix what it names and run it
  again. This is what keeps two Roams off one set of data: an old checkout, a
  sleeping Mac or a missing route cannot undo it.
- **The other Mac is asked too.** Where the Roam may run, `serve` also asks each other listed Mac on port 18850 at
  the name Tailscale has for it, and waits while one answers; `link` refuses. This is a second check, not the
  guarantee: it catches a Roam left running by hand, and cannot see a Mac that is asleep or off the tailnet.
- **The port is part of it.** The standing Roam (the default data folder) always uses 18850, the port the other Mac
  asks. A trial Roam is one with its own `ROAM_HOST_DIR` and its own `ROAM_HOST_PORT`; it is outside `hosts`' on/off
  and may run anywhere, on made-up data. It has an owner file like any other folder.

## A trial beside the standing Roam

A trial runs the same pinned Roam from the same `node_modules/` as the standing one; only its data folder and port
are its own. `install` does two things: `npm ci` in the pin folder, which deletes `node_modules/` and fills it again,
and the data folder with the address plugin. So while any Roam runs from this Mac's pin folder, `install` runs no
`npm ci`: for the standing Roam it refuses and names the process, for a trial it uses the install that is there and
only makes the trial's folder.

```sh
ROAM_HOST_DIR=~/roam-trial ROAM_HOST_PORT=18851 mise/scripts/roam-host install   # the folder; npm ci only when no Roam runs from the pin
ROAM_HOST_DIR=~/roam-trial ROAM_HOST_PORT=18851 mise/scripts/roam-host serve     # in the foreground; Ctrl-C stops it
```

`install` asks two things before `npm ci`, and runs it only when both say the folder is free:

- **The process list.** Any process whose command names a path under this pin's `node_modules/` (Roam itself and its
  workers), whatever data folder it serves and however the path is spelled: through a link, with spaces, or relative
  to the folder it was started in. When the list cannot be read, `install` stops.
- **Markers in the pin folder.** A `serve` that is still waiting (for Tailscale, for the other Mac) has no Roam yet.
  So `serve` and `link` leave `.roam-host-start.<pid>` in the pin folder and then look for an install; `install`
  leaves `.roam-host-install.<pid>` and then looks for starts. Whoever comes second sees the other: under a pending
  start `install` runs no `npm ci` (it refuses, or for a trial uses the install that is there), `serve` waits for a
  running install, `link` refuses, and a second `install` refuses.

Never run `npm ci` or `npm install` in a pin folder by hand, and never delete its `node_modules/`, while a Roam runs
from it: nothing checks that.

What the owner file cannot stop: someone editing or deleting it by hand, or running `pi-roam` on a copy without
this wrapper.

`serve` reads `hosts` and the owner once, at its start. Moving the hub, in order:

```sh
# old Mac: give the folder away; this also stops its Roam, which then stays down
mise/scripts/roam-host handover <new Mac>
mise/scripts/roam-host route off
# copy the data folder to the new Mac (the owner file goes with it)
# in the repository: the old Mac's line off, the new Mac's on; land it, and pull on the new Mac
# new Mac:
mise/scripts/roam-host install
launchctl kickstart -k gui/$(id -u)/dev.mise.com.megadots.roam-host   # on megabookpro: ….pi-mega
mise/scripts/roam-host route on
```

Going back: stop the new Mac's Roam, write the old Mac's hostname into the **old** Mac's own `roam-host-owner`, turn
its line on again and kickstart it. 1.12.0 changes stored formats, so the old Mac goes back to its own untouched
folder, never to a copy 1.12.0 has opened; what was said on the new Mac meanwhile stays there.

## Node

Roam names its own minimum Node (`engines.node` in its package, `>=26.15.1` for both pinned versions). `install`,
`serve` and `link` read it from the pinned lockfile and compare it with the Node mise gives them, before npm or Roam
runs. Below it they stop and say what to run: `mise upgrade node`, which `mise run up` also does, then
`roam-host install` (with this Mac's Roam stopped, when one runs: "Upgrade"). The floor is not a mise pin: `node = "latest"` stays shared by everything else on both Macs, and
a Mac's installed "latest" only moves when it is upgraded.

## Activate

On the Mac that `hosts` turns on:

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
  prints it and refuses when its output is not a terminal. `serve` replaces it before the log, on both of Roam's
  output streams, and nothing after `serve` hides it again. There is no general
  passthrough to `pi-roam` (bare `pi-roam` and `pi-roam start` print one): `plugin` passes only the plugin
  subcommands and replaces a link in captured output. A new command that runs `pi-roam` keeps this.
- **Roam never starts without the tailnet name.** The plugin reads the name once, at start, so a Roam started
  without it answers 403 on the tailnet until restarted. Two commands can start one: `serve`, which waits for
  Tailscale as long as it takes, and `link`, because `pi-roam start` is the only way to ask for an owner link and it
  starts a Roam when none runs. Both refuse under Funnel and pass the address and the port. A new command that may
  start Roam does the same.
- **A data folder runs on one Mac.** Only on the Mac its `roam-host-owner` names; the standing Roam also only where
  `hosts` says on, only on port 18850, and not while another listed Mac answers there ("Two Macs"). `serve` and
  `link` are the two commands that can start one and both check all four; `route on` checks the owner and `hosts`,
  because a route is what the other Mac sees. Nothing but `handover` and a first start writes the owner file.
- **An owner check is never the last word before a start.** `handover` can land between a command's check and what
  it then does. So `serve`, `link` and `route on` leave `roam-host-pending.<pid>` in the data folder before their
  final check, and `handover` writes the owner first and then waits until no marked process lives: a command that
  checked before the write is waited for and its Roam stopped, one that checks after it is refused. `serve` checks
  again after its waits, `link` again just before `pi-roam start`, and `route on` removes a route it added across a
  handover. A new command that may start Roam or add a route marks itself the same way. A new command that may start Roam
  or add a route does the same.
- **Roam's Node floor is met before npm or Roam runs** ("Node").
- **Nothing rewrites what a running Roam runs from.** `npm ci` deletes the pin folder's `node_modules/` first, so
  `install` runs it only when no process runs from that folder and no start is pending there, and a start waits for
  an install ("A trial beside the standing Roam"). What `install` writes into a data folder (the address plugin) it
  writes only when it differs, each file through a temporary file of its own, replaced in one step. Everything else
  that changes a running Roam's data goes through the pinned `pi-roam` itself (`plugin`, `handover`'s stop); the
  wrapper's own files there are `roam-host-owner` and `roam-host-pending.*`, which Roam does not read. A new command
  that writes into a pin folder or a data folder keeps this, and a new command that may start Roam marks its start in
  the pin folder as `serve` and `link` do.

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
change (`launchctl kickstart -k gui/$(id -u)/dev.mise.com.megadots.roam-host`; on megabookpro `….pi-mega`, where the
app stops Roam and starts it again).

## Add a plugin later

```sh
mise/scripts/roam-host plugin install <folder | npm:name@version | git:host/path@ref> --yes
mise/scripts/roam-host plugin list
```

A plugin is code that runs as you. Read it and pin a version or commit first.

## Stop, start, remove

This is workbookpro's agent; on megabookpro read `dev.mise.com.megadots.pi-mega` for `dev.mise.com.megadots.roam-host`
and `com.megadots.pi-mega` for `com.megadots.roam-host` ("PiMega on megabookpro").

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

Add a folder named for the new version with a `package.json` that pins it, run `npm install --package-lock-only
--ignore-scripts` there, and change this Mac's line in `hosts`; then `roam-host install` and restart the agent. The
Roam that runs meanwhile is the old version's, from its own folder, so this install does not touch it. Installing
again into the folder a Roam runs from (the same version once more) is refused: stop it first with `launchctl
bootout` ("Stop, start, remove"; merely stopped, KeepAlive starts it again within seconds), install, then `launchctl
bootstrap`. Remove a version's folder once no line names it and no Roam runs from it. (1.11.0's pin is this folder itself, where it was installed before there
were two.) Roam's stored format may change between
releases; nothing here migrates or backs up the data folder.

## PiMega.app

PiMega is a small menu bar app that will start this Mac's Roam at login and show whether it runs. Its source is
`app/` in the local repository `~/code/pi-mega`, written in Blood.

```sh
mise run setup:pi-mega        # builds and signs ~/Applications/PiMega.app
```

- **Pinned.** It builds one commit of `~/code/pi-mega` (from `git archive`, never the working tree) with one Blood
  version, both pinned at the top of `mise/scripts/setup-pi-mega`. Blood has no compatibility promise, so the sha and
  the Blood version move together. A Mac without the repository or the commit gets told to copy it there first.
- **Run it at the Mac,** not over ssh: codesign reaches the Developer ID key only from the logged-in session.
- **Quit PiMega from its menu first.** macOS kills every later start of a binary copied over while it ran, so the
  script refuses while it runs. A rerun at the same pin does nothing, running or not.
- **It replaces the bundle only when it knows nothing runs from it.** One install runs at a time (a lock in
  `~/.local/state/pi-mega`), and a process list it cannot read counts as "may be running": both refuse and change
  nothing. A new step that touches the installed bundle keeps this.
- **It starts nothing.** The install only puts the app in place. megabookpro's `com.megadots.pi-mega` agent starts
  it when Seth logs in ("PiMega on megabookpro"); workbookpro declares no agent for it.
- **What it does.** `pimega run` starts `~/.dotfiles/mise/scripts/roam-host serve`, keeps it up, watches port 18850
  and shows the state in its menu. Every rule above stays in the script; the app replaces only launchd's part.
  Roam writes straight into the app's own output, `~/Library/Logs/roam-host.log` under the agent, and the app reads
  that file's tail to show what `serve` is waiting for, so the agent keeps both log paths on it (another path needs
  `pimega run --log <path>`). The owner link is hidden by `serve` alone, as before. When the app is terminated
  (SIGTERM, SIGINT, SIGHUP: `launchctl bootout`, `kickstart -k`) it stops Roam's process group, SIGKILL after 5 s.
  `pimega ctl ~/.local/state/pi-mega/control.sock status|start|stop|restart|quit` talks to the running app.

## PiMega on megabookpro

megabookpro has no Blood and no `~/code/pi-mega`, so it does not build the app: it gets the bundle built and signed on
workbookpro. The order matters: **the bundle is copied and verified first, then the commit that puts
`com.megadots.pi-mega` into megabookpro's overlay lands**, so `mise run up` there never loads an agent whose program
is missing (launchd gives up on it, exit 78).

Copy, from workbookpro. Both `cat`s must print the commit pinned in `mise/scripts/setup-pi-mega`; when workbookpro's
does not, run `mise run setup:pi-mega` there first.

```sh
codesign --verify --strict ~/Applications/PiMega.app && cat ~/Applications/PiMega.app/Contents/Resources/commit
rsync -a --delete ~/Applications/PiMega.app/ megabookpro:Applications/PiMega.app/
ssh megabookpro 'codesign --verify --strict ~/Applications/PiMega.app && cat ~/Applications/PiMega.app/Contents/Resources/commit'
```

A later copy (the pin moved) is the same three lines, with PiMega stopped on megabookpro around them:
`launchctl bootout gui/$(id -u)/dev.mise.com.megadots.pi-mega` before, and
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.mise.com.megadots.pi-mega.plist` after.

Then the switch, on megabookpro, once the commit is on `main` and pulled. Its Roam is off in `hosts`, so nothing is
lost; the old agent only idles. mise never unloads an agent that left the config, so it goes by hand:

```sh
launchctl bootout gui/$(id -u)/dev.mise.com.megadots.roam-host
mv ~/Library/LaunchAgents/dev.mise.com.megadots.roam-host.plist ~/Library/LaunchAgents/dev.mise.com.megadots.roam-host.plist.off
mise bootstrap macos launchd-agents apply
tail -1 ~/Library/Logs/roam-host.log     # "megabookpro is not the Mac that runs the standing Roam ...; not starting"
```

The Roam item is in the menu bar, and Roam stays off until the move ("Two Macs"). The way back: boot out
`dev.mise.com.megadots.pi-mega`, move its plist out of `~/Library/LaunchAgents`, rename the `.off` plist back and
`launchctl bootstrap` it, and revert the commit before the next `mise run up`.

Day to day under PiMega:

- Stop, Start, Restart and Quit are in its menu. Quit exits 0, and the agent restarts only a failure, so it stays
  quit until the next login or `launchctl kickstart gui/$(id -u)/dev.mise.com.megadots.pi-mega`.
- A crashed app (or `kill -9`) leaves Roam running; launchd starts the app again, and it takes that Roam (or a
  `roam-host serve` still waiting) over by its recorded pid instead of starting a second one.

## Moving the standing Roam to megabookpro

The move commit turns megabookpro on and workbookpro off in `hosts` and points `shade` in
`home/.ultimate/extensions/mess/hubs.json` at megabookpro. Landing it starts and stops nothing: `serve` reads `hosts`
only when it starts, and Caddy reads `hubs.json` only when it starts. PiMega is in place on megabookpro first
("PiMega on megabookpro"), and Roam 1.12.0 is installed there (`roam-host install`).

```sh
# 1. workbookpro: give the folder away. This stops its Roam; its agent comes back and idles, whatever its checkout says.
mise/scripts/roam-host handover megabookpro
mise/scripts/roam-host route off          # megabookpro's serve waits for as long as anything answers on this Mac's :18850

# 2. workbookpro: copy the data folder and the vault key folder beside it (one `.roam-host.secrets-key-*`; the trials'
#    are `.roam-host-trial.*`). -a keeps the modes (0700, 0600); nothing is printed. megabookpro still idles:
#    it must not start before this is done.
rsync -a --exclude server.sock ~/.local/share/roam-host ~/.local/share/.roam-host.secrets-key-* megabookpro:.local/share/

# 3. megabookpro: pull the move commit, only now. With megabookpro on and the folder still empty, a `serve` that
#    started (a login, a crash) would begin a new, empty Roam. On workbookpro the commit may be on main at any time,
#    before step 1 too: its running Roam keeps running, and a restarted one idles.
git -C ~/.dotfiles pull --ff-only

# 4. megabookpro: start. `serve` idles until it is started again, so PiMega's agent is restarted;
#    then the tailnet route, then Caddy, which renders hubs.json at its start.
launchctl kickstart -k gui/$(id -u)/dev.mise.com.megadots.pi-mega
mise/scripts/roam-host route on
launchctl kickstart -k gui/$(id -u)/dev.mise.com.megadots.caddy

# 5. check
mise/scripts/roam-host status             # megabookpro: running; local 200; tailnet 200
for n in shade mega work; do curl -sL -o /dev/null -m 10 -w "$n %{http_code}\n" "https://$n.mess.sh/"; done   # 200 each
```

Nothing in the copy needs rewriting: `roam-host-owner` already says megabookpro (step 1 wrote it before the copy),
the address plugin gets this Mac's tailnet name from `serve` at each start, and `shade.mess.sh` is in Roam's own
Public address settings, which travel in the store. The vault key folder's name is a hash of the vault, not of the Mac.

**The way back.** workbookpro's folder was only ever opened by 1.11.0; the one thing the move changed in it is
`roam-host-owner`. What was said on megabookpro meanwhile stays there.

```sh
# megabookpro: stop PiMega and Roam with it, and take the route away (workbookpro's serve waits while it answers)
launchctl bootout gui/$(id -u)/dev.mise.com.megadots.pi-mega
mise/scripts/roam-host route off
# the revert on main (a branch that runs `git revert <the move commit>` and lands), then on BOTH Macs, before
# anything below: until its checkout has it, workbookpro idles and refuses the route, and megabookpro would start again
git -C ~/.dotfiles pull --ff-only
# workbookpro: take its own folder back and start
echo workbookpro >~/.local/share/roam-host/roam-host-owner
launchctl kickstart -k gui/$(id -u)/dev.mise.com.megadots.roam-host
mise/scripts/roam-host route on
# megabookpro: Caddy again, and PiMega, which idles
launchctl kickstart -k gui/$(id -u)/dev.mise.com.megadots.caddy
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.mise.com.megadots.pi-mega.plist
```

## Test

`mise run test:mise` runs `mise/tests/roam-host.test.sh`: a temp `HOME`, stubs for hostname, mise, Tailscale, npm,
node, curl and pi-roam, and a real process started from the temp pin folder for `install`'s check. It also reads the real `hosts` and pins: one Mac on, each version pinned with its Node floor.
`mise/tests/setup-pi-mega.test.sh` builds PiMega from a temp repository with stubs for blood, codesign, security and ps.

What megabookpro still lacks to be the hub: `megabookpro.md`.
