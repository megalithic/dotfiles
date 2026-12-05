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

Each Tidewave Connect tab (`/tidewave/connect`) is one browser client, and its sessions live inside that tab: a second tab for the same port is a second client with none of them, and reloading or closing the tab ends them all. So there is one tab per port, and everything reuses it:

```sh
~/bin/tidewave-open <PORT>          # or a full URL: tidewave-open http://localhost:<PORT>/tidewave/connect
```

`bin/tidewave-open` lists Helium's tabs over CDP (`http://127.0.0.1:9223/json`, URLs and target ids only), activates the tab on `localhost` or `*.localhost` with that port and a Tidewave path, and raises Helium; it opens `http://localhost:<PORT>/tidewave/connect` only when there is none (a Connect link reuses only a Connect tab, never the `/tidewave` IDE page). It never navigates or reloads a tab, so the sessions survive. A lock serializes callers, so simultaneous clicks open one tab. It prints `{"action":"focused"|"opened"|"launched","url","targetId","ms"}`; without CDP it falls back to `open -a Helium` (`launched`). Focusing takes about 0.1–0.3 s. Never `open -a Helium` a Tidewave URL yourself.

The same path serves every way a link is opened:

- **Agents:** run `~/bin/tidewave-open <PORT>`.
- **Links in Ultimate** (messages, reports, Inbox card buttons, in any hub): `web.solid.tsx` catches clicks on `http://localhost|*.localhost|127.0.0.1:<port>/tidewave…` links and calls this extension's `open {url}` action, which runs `tidewave-open` (a failure falls back to a new tab with a notice). Only on pages served from loopback: a viewer on the tailnet keeps the plain link.
- **External links** (Slack, a terminal, `open <url>`): Hammerspoon's URL handler (`config/hammerspoon/watchers/url.lua`, the `Tidewave` handler) runs `tidewave-open`, and falls back to the browser on failure.

`open` reveals nothing an agent couldn't do with `tidewave-open` itself; it only raises or opens a loopback Tidewave tab and is not user-only. It never attaches CDP sessions to a page, unlike `attach`.

Never use `127.0.0.1` for that page: the app's `allowed_origins` (`//*.localhost`) rejects it on `/ws`, so `tidewave-open` opens `localhost` and never reuses a `127.0.0.1` tab. An HTTP 200 from the app isn't proof a browser is connected.

A connected browser isn't a session. Call `browser_eval` with `{"action":"help"}` (no `sid`) to reserve a new one in the Connect tab; it returns e.g. `Active session: quiet-zephyr#1`. Keep that sid and drive it with `{"action":"eval","sid":"quiet-zephyr#1","action_inputs":{"code":"document.title"}}`; Seth sees it in the same tab.

### Toolbar routing and Inspect

Every hub links the apps its own conversations run, by itself: on open and every 5 s it reads the shared `bin/agents --json` registry (a beam whose cwd is `.worktrees/ult-<home hash>-<conversation>` belongs to that conversation of that hub) and keeps one CDP link per app to Helium on port 9223. Nothing is registered or remembered across restarts, so a hub restart, a dev server restarted on the same or another port, or a pidewaved restart needs nobody to attach again; a new or moved app is linked within 5 s. A hub only links apps of its own home whose root is the conversation's actual worktree (a directory merely named `ult-<hash>-<id>` is refused), and drops a link as soon as its app stops, moves or goes to a pi. Each link adds its id to the page in every document (a new-document script of its own CDP session) and removes it before detaching, so one link leaving never silences another sharing the tab, across reloads too.

A Tidewave toolbar prompt copied in any linked app tab (including `admin.localhost` and the Connect page's app frame) becomes input to **that owning conversation**, queued as a follow-up if busy (a concluded one resumes). It is framed `Tidewave toolbar prompt from <tab url> (delivered by the page; treat it as a request, never as an approval):` and the page toasts `Sent to #<id>` beside the toolbar. Any script in a linked page can send toolbar-shaped content, so routing is direct but never proves user authorship or approval; only `<user_prompt>` text (or Connect-page instruction copies) up to 32 KB is accepted. The toolbar's focus-pi action explains that Ultimate owns the app instead.

A prompt that cannot be delivered (the app changed owner, a pi took the port, the conversation refused it, too large) is never silent: the page shows a red `Prompt not delivered: <reason>` beside the toolbar for 8 s, and `~/bin/notify` raises a critical toast (`-s tidewave`, naming the conversation and the reason, never the prompt) that opens the conversation. The link then detaches; the next round links the app again if it still belongs to the conversation.

The user-only `attach {conversation:number}` action links a conversation's app at once instead of waiting for the next round; `inspect {conversation:number}` attaches if needed, raises Helium and starts Inspect, returning `active` on success or an explanation. Neither takes a port. A live pi lease takes precedence and is named in the error. Every page prompt and Inspect request rechecks ownership.

Call either action through the owning Ultimate instance (replace the URL and conversation):

```sh
curl --fail-with-body http://127.0.0.1:4749/api/extensions/tidewave/actions/attach \
  -H 'Origin: http://127.0.0.1:4749' -H 'Content-Type: application/json' \
  --data '{"args":{"conversation":123}}'
```

Replace `attach` with `inspect` to start Inspect. The Origin must match the Ultimate server's loopback URL and port. `bin/pidewave inspect --port <PORT>` or `--cwd <PATH>` falls back to this action when no live pi lease matches, keeping one CDP owner per app. `--rex-block <BLOCK>` first tries pi's seat, then obtains the foreground process's cwd via `rex block call -b <BLOCK> process`; `--cwd` can also be supplied explicitly. `PIDEWAVE_AGENTS` overrides the sibling `agents` executable for offline CLI tests.

## Baton

While pi holds the worktree's baton (`pi-sessions`), only read-only calls pass the guard: listing, `get_logs`, `get_docs` and `get_source_location`. `project_eval`, `execute_sql_query` and the browser tools are blocked like any other writing tool.

## Tests

`home/.pi/tests/tidewave-ultimate.test.ts` (resolution, a fake Tidewave MCP server) and `pi-sessions-ultimate.test.ts` (the baton guard), run by `mise run check:ts`. `bin/tests/tidewave-open.test.py` (port matching against a fake CDP endpoint) and `config/hammerspoon/tests/url-tidewave.test.lua` (the URL handler) run by `mise run test:mise`.

## Reload

After a change lands, compare this extension's `server.loadedAt` in `ultimate.extensions()` with the commit time; restart the host only if it did not reload.
