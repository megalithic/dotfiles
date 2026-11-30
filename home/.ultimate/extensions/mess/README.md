Admits the machine owner's browser requests to this hub's mapped mess.sh origin through a trusted Caddy proxy.

The user extension reads `hubs.json` beside `server.ts` (deployed at
`~/.ultimate/extensions/mess/hubs.json`). It matches the project's real path to a
hub root, expanding `~` and resolving symlinks, and registers exactly
`https://<hub>.<machine>.<domain>`. Unmapped projects register nothing; Caddy serves
the bare machine index itself.

Caddy must run `tailscale_auth` and **overwrite**, not forward or append, the
client's header:

```caddyfile
header_up Tailscale-User-Login {http.auth.user.tailscale_user}
```

That trusted, tailnet-only proxy is the security assumption: the header alone is
not proof of identity. Ultimate enforces the registered host and Origin, and the
extension accepts only the login of `User[Self.UserID]` from
`tailscale status --json`. Other logins and missing or array headers are denied.
The owner lookup is lazy, shared across concurrent requests, cached on success,
and retried after failure. It prefers `/usr/local/bin/tailscale`, falling back to
`tailscale` on PATH only when that executable is missing. The rule is removed
automatically when the extension unloads.
