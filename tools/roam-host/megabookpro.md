# megabookpro as the hub: what it lacks

Measured 2026-12-27, read-only over SSH from workbookpro. "This branch" is the one that added this note; it prepares
and activates nothing. How the move itself is switched on: `README.md`, "Two Macs".

## The dotfiles checkout comes first

megabookpro's checkout is at the last pushed commit plus five commits applied by hand, with one changed file. It has
no `tools/roam-host` and none of what landed since. Everything below that says "arrives with the pull" needs `main`
pushed, then on megabookpro a pull that settles those five commits, then `mise run up`.

## What Seth may expect there

| Item | On workbookpro it comes from | On megabookpro today | What it takes | This branch |
| --- | --- | --- | --- | --- |
| Pi Roam 1.12.0 | `tools/roam-host`, `mise/scripts/roam-host` | absent | the pull, Node (next row), `roam-host install` | **covered**: pin in `1.12.0/`, `hosts` gives megabookpro 1.12.0 |
| Node for Roam | mise `node = "latest"`, resolved to 26.15.1 | 26.14.0, which mise there also calls "latest"; mise offers 26.15.1 | `mise upgrade node` (or `mise run up`) | **covered** as a check: `install`, `serve` and `link` refuse below Roam's floor and say this |
| Roam's LaunchAgent | host overlay (`com.megadots.roam-host`) | `com.megadots.roam-host` loaded and idling; no PiMega.app | the app copied from workbookpro, then megabookpro's overlay change to `com.megadots.pi-mega` (`README.md`, "PiMega on megabookpro"); it idles until `hosts` turns megabookpro on | **covered**, gated; at the move `roam-host handover` on workbookpro gives the data folder to megabookpro |
| `rex` CLI | not a mise tool. mise installs the Rex app (`http:rex-beta`, a bootstrap pin; the app updates itself). The app unpacks Rex Server, which carries the CLI, under `~/Library/Application Support/com.superlogical.rex/`; mise's `_.path` puts that folder on PATH | app 1.0.1 and a CLI are there (`rex 0.1.0-preview.25`), on PATH in a login fish shell but not in a bare SSH command. workbookpro: app 1.0.2, CLI `1.0.2-snapshot.3443` | open Rex there and let it update itself; nothing in the dotfiles pins the CLI | not covered; nothing to commit |
| `blood` | installed by hand into `~/.blood` (0.0.25); not a mise tool. `~/.blood/bin` goes last on PATH when the folder exists, in fish and for Roam's agents (`README.md`, "The PATH Roam's agents get") | absent | install it there by hand, or first make it a mise tool so both Macs get one pinned version; the PATH entry arrives with the pull | not covered: the PATH entry is on `main` already, the install is by hand |
| Backup of Roam's data | nothing scheduled here either; one copy was sent by hand on 12-27 | nothing scheduled; no Time Machine disk; the Proton Drive app is installed | a nightly job that stops Roam, clones the folder, starts it and sends the copy (the plan's step 5). No backup script is in this repository | not covered |
| Rule on what may go to a hosted model | `home/.ultimate/AGENTS.md`, linked to `~/.ultimate/AGENTS.md` | its deployed `~/.ultimate/AGENTS.md` does not have the section | arrives with the pull. The rule's list of local models was checked on workbookpro; megabookpro's llama.cpp router answers but serves other model names, so the list needs a megabookpro line | not covered (already on `main`) |
| Tailscale Serve route for Roam | `roam-host route on` | port 18850 free, no route | `roam-host route on` at the move; refused before it | **covered** |
| `shade.mess.sh` pointing at megabookpro | `home/.ultimate/extensions/mess/hubs.json` named workbookpro | Caddy runs there and proxied to workbookpro | one line in `hubs.json` on move day, then Caddy restarted | done by the move commit (`README.md`, "Moving the standing Roam to megabookpro") |
| The plan's repository and pages (`~/code/pi-mega`, `~/.local/share/shade/pages`) | local folders, no remote | absent | copied on move day | not covered; not dotfiles |
| A key from the hub to workbookpro | none yet | none | Roam makes one; Seth adds the public half on workbookpro | not covered; Seth's step |
| Starting after a restart | n/a | FileVault is on and nobody is logged in automatically: nothing starts until Seth logs in at that Mac. Sleep is held off today by `caffeinate` commands started by hand, which end at a restart | his choice | not covered |

## Versions that differ today

`mise ls --current` on both, same day. Everything not listed resolved to the same version.

| | megabookpro | workbookpro |
| --- | --- | --- |
| macOS | 26.5 | 27.2.1 |
| mise | 2026.11.16 | 2026.12.14 |
| Tailscale | 1.104.7 | 1.106.7 (CLI 1.98.10) |
| node | 26.14.0 | 26.15.1 |
| pi (`npm:@earendil-works/pi-coding-agent`) | 1.7.0 | 1.10.0 |
| swifties (aeroplay, avwatchd, miccheckd, notiwatchd, pidewaved, shade, sup) | 0.19.0 | 0.20.0 |
| handoffd | not installed | 0.20.0 |
| Hammerspoon 2 | 0.0.15 (pinned in its overlay: newer needs macOS 27) | 2.0.0-rc.1 |
| Rex app / CLI | 1.0.1 / 0.1.0-preview.25 | 1.0.2 / 1.0.2-snapshot.3443 |
| llama.cpp | 12870 | 12898 |
| rust nightly | 2026-11-30 | 2026-12-01 |
| awscli, flyctl, glow, typos, usage, lat.md, agent-desktop | one patch or minor behind | |
| only on megabookpro | voxl-server, two Docker language servers | |
| only on workbookpro | | ansible, opentofu |

The pinned ones (pi, swifties) are behind because the checkout is; they arrive with the pull. The `latest` ones move
with `mise run up`. macOS and Hammerspoon 2 differ on purpose.
