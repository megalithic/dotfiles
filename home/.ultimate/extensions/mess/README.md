Admits the machine owner's browser requests to this hub's mess.sh name, such as `https://dotfiles.workbookpro.mess.sh`, proxied by the tailnet-only Caddy.

`hubs.json` here is the one name map: per machine, its alias and its hubs (project root and Tailscale Serve
port). `mise/scripts/caddy-launchd` renders the Caddyfile from it on the mess.sh `server`, and this extension
reads it on every hub. A hub whose project's real path matches a root mapped for this machine registers exactly
`https://<hub>.<machine>.<domain>`; anything else registers nothing.

Request path: browser → Caddy's own tailnet device (`tailscale_auth`, 403 to anyone but the owner) → the hub's
Tailscale Serve address, with the mess.sh `Host` kept → the hub on loopback. Tailscale Serve deletes any
`Tailscale-User-Login` the request carried and sets it to the login of the connecting machine's owner, which
is the security assumption: the header alone is not proof of identity. Ultimate enforces the registered host
and Origin, and `verify` accepts only the login of `User[Self.UserID]` from `tailscale status --json`; other
logins and missing or array headers are denied. The owner lookup is lazy, shared across concurrent requests,
cached on success and retried after a failure. It prefers `/usr/local/bin/tailscale` (the app's CLI), falling
back to `tailscale` on PATH only when that is missing. The rule is removed when the extension unloads.
