---
name: activate-dotfiles
description: Activate a landing that changed deployed dotfiles (home/.ultimate/**, home/.pi/**, config/**, bin/**) on this Mac and the other hubs, then report landed, pushed and active separately. Use after every such landing in ~/.dotfiles, and whenever someone asks to apply, deploy or activate dotfiles changes.
---

# Activate landed dotfiles

A landing is active on a host only when its links are applied and every Ultimate instance that reads the changed
files has been observed to load them. Observe; never assume either way. Linked user extensions, overlays and skills
usually reload live, but not always: an instance gets restarted only when it shows it did not reload.

## 1. Links and settings: run the script

```bash
~/.dotfiles/.ultimate/skills/activate-dotfiles/activate [base]
```

`base` is the revision before the landing (default `main@{1}`, the previous `main`). It prints one line each:

- **revision:** `main`, the landed sha, a `warn` listing dirty files. A dirty file an app wrote through its link
  (`home/.claude/settings.json`, `home/.pi/agent/settings.json`) is fine; anything else unlanded: stop and ask.
- **pushed:** whether `origin/main` contains `HEAD` (it fetches first).
- **review:** when not pushed, whether every commit in `origin/main..HEAD` has a recorded `reviewer-security`
  APPROVED (`mise/scripts/security-review missing origin/main HEAD`). The hk pre-push hook refuses to push `main`
  otherwise. For each listed commit, start `reviewer-security` on `origin/main..main` (full SHAs); on APPROVED, run
  `mise/scripts/security-review record <base> <head> <#review>` in `~/.dotfiles`, then push. NEEDS CHANGES: no push,
  a fix branch. The record keys commits by content, so the signing rebase ("Commit signing" in
  `~/.ultimate/AGENTS.md`) keeps them recorded. Never bypass it with `HK=0`.
- **changed:** the deployed files since `base`, then one `ult` line per changed `~/.ultimate` file with its commit
  time. A change to `mise/templates/ultimate/settings.json` counts as `~/.ultimate/settings.json`.
- **links:** `mise run update:dotfiles` (never `--force`), then `mise dotfiles diff` must say "all files are
  applied". On a refusal over an existing real file, compare it with the source, resolve it by hand, re-run, and
  report what you did.
- **settings:** renders `~/.ultimate/settings.json` from `mise/templates/ultimate/settings.json` with the tailnet's
  DNS suffix from `tailscale status` (`mise/scripts/render-ultimate-settings`). It fails, leaving the file as it was,
  when Tailscale is missing or logged out. It leaves out this Mac's own `remotes` block (by `hostname -s`), except
  the entries in the script's `own_kept`. Edit the template, never the rendered file.
- **observe:** printed when `~/.ultimate` files changed: step 2 is due. Exit status is 1 when any step failed.

## 2. Observe what each instance loaded

User-level `~/.ultimate` files are read by every Ultimate instance on the Mac, not only this hub. For each `ult`
line, check this hub, then every other running instance (`ultimate.projects()` entries with `running`):

- **Extension, server side** (`server.ts`, `lib.ts` and what they import): its `ultimate.extensions()` entry has
  `server.loadedAt` later than the commit time, no load or server error, and the feature present (its tool in
  `server.tools`, its action in `actions`).
- **Extension, web only** (`web.tsx` and other UI files): `server.loadedAt` does not move for these, so it proves
  nothing. Look at the UI instead (the `browser` or `screenshot` tool on that instance): the panel, card or command
  shows the change. A README-only change needs no check.
- **Settings** (`extensions.enable`/`disable`, `mcpServers`, `remotes`): the extension listed with `enabled` as set,
  `ultimate.action('mcp', 'status')` showing the server connected, the remote listed.
- **Agent overlay** (`agents/*.md`): `ultimate.agents()` shows the new instructions in that definition.
- **AGENTS.md:** the new text is in your next turn's system prompt (`project_instructions`), or a newly started
  branch's.
- **Skill:** its name and description are in the prompt's `available_skills` (a changed description shows there);
  its body is read from the file when used, so the deployed link resolving to the landed file is enough.

For another instance on this Mac, @ultimate sends `ultimate.tell({project: <name>, text, reply: true})` (a branch
asks @ultimate to relay): list the
changed files with commit times and ask it to report, per file, `loadedAt`, any load error and whether the feature
is present. Do not tell it to restart.

## 3. Restart only an instance that did not reload

Restart an instance only when step 2 shows it did not load a change (a server-side `loadedAt` older than the commit,
the feature missing), or when the Ultimate clone landed changes to `server/`, `shared/`, `patches/` or `pnpm-lock.yaml`. This
hub: the `restart` tool, never `POST /api/restart`. Another instance: ask its @ultimate to restart itself. Then repeat
step 2 for that instance.

This hub's restart is proven only by which process serves it. Before the restart, run `hub` and note `date +%s`;
afterwards run `hub <that time>` (read-only, exit 1 on any `fail`):

```bash
~/.dotfiles/.ultimate/skills/activate-dotfiles/hub [since]
```

- **chain:** the pid listening on :4749 (`lsof -nP -iTCP:4749 -sTCP:LISTEN`) and its parents up to launchd.
- **owner:** `ok` only when that chain runs through launchd's `com.megadots.ultimate-hub` agent
  (`~/Applications/Ultimate.app`). A `fail` naming the agent's pid means a launcher waits behind an older listener
  (2026-11-24: a manually started launcher, pid 26273, held :4749 while launchd's new one only waited).
- **started:** the listener's start time, which must be later than `since`.

Any `fail` after a restart means the restart is **not done**: report it with the chain, and never call the landing
active. Do not kill the old listener yourself; ask Seth.

## 4. Health check (always, on every instance you checked)

- `ultimate.agents().errors` is empty, and `projectSetup` is `trusted`.
- No `ultimate.extensions()` entry has a load or server error.
- `ultimate.action('mcp', 'status')`: every server `connected`, except a known missing secret already on an open card.

Any failure: find the cause before reporting. Code newer than the running host means restart and re-check; a missing
secret or login is an `ask` card for Seth ("Seth's attention goes through Inbox cards" in `~/.ultimate/AGENTS.md`); anything else is a bug for a branch. Never report a landing active over a
load error.

## 5. Visible checks

A check Seth would see (a test toast, a panel opening, a sound) runs only while he is idle:
`ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1e9); exit}'` at 300 seconds or more. Otherwise ask it on a
card: the step, what he should see, and options for seen / not seen.

## 6. Other machines

Other Macs in `remotes` (of `mise/templates/ultimate/settings.json`): only when the user wants that Mac updated. Run the script there with a pull, then ask its
@ultimate (`ultimate.tell({project: '.dotfiles', machine, reply: true})`) to do steps 2 to 5 for its instances and
report:

```bash
ssh <host> bash -s -- --pull < ~/.dotfiles/.ultimate/skills/activate-dotfiles/activate
```

`bash -s` avoids the remote login shell (it may be fish); the script puts `~/.local/share/mise/shims` on `PATH`.
An unreachable host is a result to report, not a reason to retry.

Anything that signs code (`mise/scripts/setup-ultimate-app`, `bin/signcode`, `setup:voxl`) must run at that Mac, never
over ssh: the keychain fails there with `errSecInternalComponent`. When a landing needs one, ask Seth on a card with
the command and the machine name, and report that Mac not active until it ran.

## 7. Report

Three states, never merged into one "done":

- **Landed:** the sha on `main`.
- **Pushed:** `origin/main` at or past it, or how many commits ahead `main` is.
- **Active:** per machine and per instance: links applied, each changed file loaded (`loadedAt`, feature seen),
  restarted or not and why, visible checks done or on an open card. Then who acts next, on which machine.
