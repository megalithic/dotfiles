Admits the machine owner's browser requests to this hub's mess.sh name, such as `https://dotfiles.workbookpro.mess.sh`, proxied by the tailnet-only Caddy.

`hubs.json` here is the one name map: per machine, its `alias` and optional extra `aliases`, its `main` hub and
its hubs (project root, Tailscale Serve port, optional `aliases`), plus top-level `names` that each point at one
hub or, instead, at one `port` of a machine (a service that is no hub) or, with `to`, at another top-level name. `mise/scripts/caddy-launchd` renders the Caddyfile from it on the
mess.sh `server`, and this extension reads it on every hub.

URLs, each behind the owner check (Caddy answers 403 to anyone else before any redirect or proxy):

- `https://<hub>.<machine>.mess.sh`: the hub itself, the only origin it serves on.
- `https://<machine>.mess.sh/<hub or alias>`: redirects to that hub's root, query kept.
- `https://<alias>.<machine>.mess.sh`: redirects to the hub's subdomain, path kept. Aliases with `_` stay
  path-only, since `_` is not valid in a hostname.
- `https://<machine>.mess.sh/_hubs`: the index of the machine's hubs and Rex.
- `https://<machine>.mess.sh/<anything else>`: redirects to the main hub, path and query kept.
- `<alias>.mess.sh` (`mbp`, `wbp`) and `<x>.<alias>.mess.sh` redirect to the machine names.
- `<name>.mess.sh` with a `hub`: redirects to its hub's canonical origin, path kept.
- `<name>.mess.sh` with a `port` (`shade`, Pi Roam on workbookpro): proxied to that port of the machine's Tailscale
  Serve address, with `Host` kept, WebSockets upgraded and responses never buffered. No wildcard site.
- `<name>.mess.sh` with a `to` (`mega` and `work`, to `shade`): redirects to `<to>.mess.sh`, path and query kept. It is a second
  address, not a second proxy, so the service keeps one origin and one sign-in, and moving the service changes only
  the name it points at. The entry is `to` alone, and `to` is another top-level name that is not itself a `to` name.

A `port` name is no hub, so only half of the path below applies to it. Caddy's owner check is the same one, and it
is the only thing this map adds: the service does not read `Tailscale-User-Login`, keeps its own sign-in, must admit
the mess.sh `Host` itself (Pi Roam: Settings → Public address), and still answers on its own Tailscale Serve address
to whatever the tailnet's access rules let reach that Mac, without passing Caddy. Never point a `port` name at
something that has no sign-in of its own.

Machine names, machine aliases and top-level names share mess.sh's first label, so none may repeat another.

Only Caddy reads `names`. A hub's origin is always `https://<hub>.<machine>.<domain>` from `machines`, so adding,
changing or removing a name never changes which origin a hub admits: the `mega` hub on workbookpro stays at
`https://mega.workbookpro.mess.sh` whatever `mega.mess.sh` opens.

A machine needs no alias; `alias` and `aliases` are one list to Caddy and nothing else reads them. `work` was
workbookpro's alias until it became a top-level name, and a top-level name has no wildcard site: `work.mess.sh/<path>`
now goes to `shade.mess.sh/<path>`, and `<hub>.work.mess.sh` no longer answers. Use `<hub>.wbp.mess.sh` or
`<hub>.workbookpro.mess.sh`.

Hub names and aliases are lowercase letters, digits, `-` and `_`, unique per machine, and never `api`,
`assets`, `icons`, `src` or `node_modules`, so the main-hub redirect still reaches those Ultimate paths;
`caddy-launchd` refuses to render anything else. A hub whose project's real path matches a root mapped for this machine registers exactly
`https://<hub>.<machine>.<domain>`; anything else registers nothing.

It also provides `projects.names`, so the project rail on a mess.sh page links each mapped project to its own
mess.sh name: the same canonical `https://<hub>.<machine>.<domain>`, never an alias, and only for this machine's map.

Request path: browser → Caddy's own tailnet device (`tailscale_auth`, 403 to anyone but the owner) → the hub's
Tailscale Serve address, with the mess.sh `Host` kept → the hub on loopback. Tailscale Serve deletes any
`Tailscale-User-Login` the request carried and sets it to the login of the connecting machine's owner, which
is the security assumption: the header alone is not proof of identity. Ultimate enforces the registered host
and Origin, and `verify` accepts only the login of `User[Self.UserID]` from `tailscale status --json`; other
logins and missing or array headers are denied. The owner lookup is lazy, shared across concurrent requests,
cached on success and retried after a failure. It prefers `/usr/local/bin/tailscale` (the app's CLI), falling
back to `tailscale` on PATH only when that is missing. The rule is removed when the extension unloads.
