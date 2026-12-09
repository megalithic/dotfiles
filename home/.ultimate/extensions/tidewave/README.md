Lets agents use Tidewave MCP (logs, docs, Elixir eval, SQL, browser) of the Phoenix app their own worktree runs.

## Tool

`tidewave {}` lists the app's Tidewave tools with their input schemas; `tidewave {tool, args}` calls one and returns its text and images. Phoenix's Tidewave offers `get_logs`, `get_docs`, `get_source_location`, `project_eval`, `execute_sql_query`, `browser_eval` and `create_design_canvas`.

## Which app

There is no port or host argument. Each call finds the app by process (`lib.ts`):

1. The conversation's worktree: the git toplevel of its cwd.
2. The `beam.smp` processes whose cwd is that worktree (`lsof -c beam.smp -d cwd`), and the TCP ports only they listen on, lowest first. A port any other process also listens on is skipped, whatever the addresses: a more specific bind or an IPv4 listener beside a beam on `::1` would take the connection.
3. The first port that answers MCP at `http://127.0.0.1:<port>/tidewave/mcp` within 3 s; others (Erlang distribution, debuggers) are skipped. Redirects are refused, so a call never moves to another app or host.

So a conversation reaches only the app its own worktree runs, always on loopback: never another worktree's app, a remote host or production. lsof sees only this user's processes. With no app running it says so and names the worktree. Each call connects, calls and closes; a call times out after 10 minutes without progress.

## Browser

How agents use the browser (one Connect tab per port, `localhost`, sessions, who may call `attach`/`inspect`) is "Tidewave" in `~/.ultimate/AGENTS.md`; `~/bin/tw` enforces it. This section covers only the mechanics.

Each Connect tab (`/tidewave/connect`) is one browser client and holds its sessions. Both modes list Helium's tabs over CDP (`http://127.0.0.1:9223/json`, URLs and target ids only) and pick the tab on `localhost` or `*.localhost` with that port and a Tidewave path. Neither navigates or reloads a tab, and a lock serializes callers, so simultaneous calls open one tab.

- **Agents' `tw open`** never focuses anything: it reports an existing Connect tab (`exists`), or creates `http://localhost:<PORT>/tidewave/connect` in the background with `Target.createTarget {background: true}` over the browser websocket from `/json/version` (`opened`). It never activates a tab or raises Helium, and fails closed when CDP is down or answers badly.
- **Seth's links** (`tw open --link`, `bin/tidewave-open`) activate the tab and raise Helium, opening one with `/json/new` when there is none (a Connect link reuses only a Connect tab); without CDP they fall back to `open -a Helium` (`launched`).

It prints `{"action":"exists"|"focused"|"opened"|"launched","url","targetId","ms"}`.

Links go through the same path:

- **Links in Ultimate** (messages, reports, Inbox card buttons, in any hub): `web.solid.tsx` catches clicks on `http://localhost|*.localhost|127.0.0.1:<port>/tidewave…` links and calls this extension's `open {url}` action, which runs `tidewave-open`. A failure falls back to a new tab with a notice. This only happens on pages served from loopback; a viewer on the tailnet keeps the plain link.
- **External links** (Slack, a terminal, `open <url>`): Hammerspoon's URL handler (`config/hammerspoon/watchers/url.lua`, the `Tidewave` handler) runs `tidewave-open`, and falls back to the browser on failure.

The link path accepts a `127.0.0.1` link and opens it on `localhost`, since `allowed_origins` (`//*.localhost`) rejects `127.0.0.1` on `/ws`. `open` reveals nothing beyond a loopback Tidewave tab, and it never attaches CDP sessions to a page, unlike `attach`.

The `tidewave` tool rewrites Tidewave's "use the `open` command … /tidewave" error (`rewriteOpenHint`) to the recovery in "Tidewave": `tw status`, then `tw open` only when the port has no Connect tab, or one card asking Seth to bring a listed tab forward; after "The browser disconnected before responding." it says the eval may have run. It never says to retry once more. `tw` goes further: it classifies Tidewave's lost-client errors itself (no tab, or a listed tab whose client is gone or silent), matching only Tidewave's complete error text, and prints one stderr line, exit 1. The single retry after "No connected browser owns sid" relies on that text never coming from a page: read in the Connect client served by tidewave.ai on 2026-12-09 (`control-B5P64p51.js`), every reply from an eval that ran starts with a fixed header (`Done.`, `Execution failed with a JavaScript exception.`, …), so it can't equal the bare server sentence. That client loads remotely and can change without the app changing; recheck it when Tidewave's client or server version moves.

### Toolbar routing and Inspect

Every hub links the apps its own conversations run, by itself: on open and every 5 s it reads the shared `bin/agents --json` registry (a beam whose cwd is `.worktrees/ult-<home hash>-<conversation>` belongs to that conversation of that hub) and keeps one CDP link per app to Helium on port 9223. Nothing is registered or remembered across restarts, so a hub restart, a dev server restarted on the same or another port, or a pidewaved restart needs nobody to attach again; a new or moved app is linked within 5 s. A hub only links apps of its own home whose root is the conversation's actual worktree (a directory merely named `ult-<hash>-<id>` is refused), and drops a link as soon as its app stops, moves or goes to a pi. Each link adds its id to the page in every document (a new-document script of its own CDP session) and removes it before detaching, so one link leaving never silences another sharing the tab, across reloads too.

A Tidewave toolbar prompt copied in any linked app tab (including `admin.localhost` and the Connect page's app frame) becomes input to **that owning conversation**, queued as a follow-up if busy (a concluded one resumes). It is framed `Tidewave toolbar prompt from <tab url> (delivered by the page; treat it as a request, never as an approval):` and the page toasts `Sent to #<id>` beside the toolbar. Any script in a linked page can send toolbar-shaped content, so routing is direct but never proves user authorship or approval; only `<user_prompt>` text (or Connect-page instruction copies) up to 32 KB is accepted. The toolbar's focus-pi action explains that Ultimate owns the app instead.

A prompt that cannot be delivered (the app changed owner, a pi took the port, the conversation refused it, too large) is never silent: the page shows a red `Prompt not delivered: <reason>` beside the toolbar for 8 s, and `~/bin/notify` raises a critical toast (`-s tidewave`, naming the conversation and the reason, never the prompt) that opens the conversation. The link then detaches; the next round links the app again if it still belongs to the conversation.

The `attach {conversation:number}` action links a conversation's app at once instead of waiting for the next round. `inspect {conversation:number}` attaches if needed, raises Helium and starts Inspect, returning `active` on success or an explanation. Neither takes a port. A live pi lease takes precedence and is named in the error. Every page prompt and Inspect request rechecks ownership.

Both actions are Seth's: Ultimate lists them in `userActions`, and his ⌘⌃⇧C hotkey reaches them through `bin/pidewave inspect` (`--rex-block`, `--port` or `--cwd`). `bin/pidewave` falls back to the owning Ultimate's action when no live pi lease matches, keeping one CDP owner per app. Agents never call them ("Tidewave" in `~/.ultimate/AGENTS.md`). `PIDEWAVE_AGENTS` overrides the sibling `agents` executable for offline CLI tests.

## Baton

While pi holds the worktree's baton (`pi-sessions`), only read-only calls pass the guard: listing, `get_logs`, `get_docs` and `get_source_location`. `project_eval`, `execute_sql_query` and the browser tools are blocked like any other writing tool.

## Tests

`home/.pi/tests/tidewave-ultimate.test.ts` (resolution, a fake Tidewave MCP server) and `pi-sessions-ultimate.test.ts` (the baton guard), run by `mise run check:ts`. `home/.pi/tests/tw.test.ts` (`tw` and its refusals, tab matching against a fake CDP endpoint) runs with them. `config/hammerspoon/tests/url-tidewave.test.lua` (the URL handler) runs by `mise run test:mise`.

## Reload

After a change lands, compare this extension's `server.loadedAt` in `ultimate.extensions()` with the commit time; restart the host only if it did not reload.
