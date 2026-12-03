# Handoff protocol, v1

Handoff passes short-lived items between Seth's own devices over the tailnet:
copy on one device, the others have it. The relay (`config/nas/handoff/`) runs on
the always-on NAS; `handoffd` (swifties) runs on each Mac; iPhone Shortcuts call
the same endpoints. v1 carries one item type, `clipboard/text`. The item shape,
endpoints and events are the same for every later type.

## Names

| Piece | Name |
|---|---|
| Relay (container, compose project) | `handoff` |
| Mac daemon (swifties tool, binary) | `handoffd` |
| Mac LaunchAgent label | `io.swifties.handoff` |
| Mac config | `~/.config/handoffd/config.json` |
| Mac credentials (rendered, 0600) | `~/.local/share/fnox/generated/handoff.json` |
| Token | 1Password `Crypt/handoff` (field `password`), fnox `HANDOFF_TOKEN` in profile `handoff` |

## Transport

- HTTPS only through `tailscale serve` on the NAS, port 8443:
  `https://<nas>.<tailnet>.ts.net:8443`. Never Funnel. The tailnet name is never
  committed: the Macs' credentials file is rendered from `tailscale status`.
- Serve proxies to a unix socket the relay owns; the relay listens on no TCP port.
- All paths start with `/v1`. JSON bodies are UTF-8, `Content-Type: application/json`.

## Auth: both layers on every request

1. **Tailnet identity.** Serve sets `Tailscale-User-Login` (and strips any copy a
   client sends). The relay answers `403 forbidden` unless it equals the one login
   it is configured with (`HANDOFF_LOGIN`, set on the NAS only). Tagged and
   shared-in devices carry no matching login and are refused.
2. **Shared secret.** `Authorization: Bearer <HANDOFF_TOKEN>`, compared in constant
   time; `401 unauthorized` when missing or wrong. This stops anything on the NAS
   that could reach the socket and forge the header.

Identity is checked first, then the token. Neither value is ever logged.

## Item

```json
{
  "id": "6f1c2c1e-5b0a-4f9e-9a43-0b6f5b6c7d8e",
  "type": "clipboard/text",
  "origin": "workbookpro",
  "target": "*",
  "created": "2026-12-03T14:05:00.000Z",
  "expires": "2026-12-03T14:15:00.000Z",
  "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "size": 4,
  "seq": 12,
  "content": "test"
}
```

| Field | Set by | Meaning |
|---|---|---|
| `id` | client (optional; relay makes a UUID when absent) | 1–64 chars `[A-Za-z0-9._:-]`. Same id again is a duplicate. |
| `type` | client | `<kind>/<variant>`. v1 accepts only `clipboard/text`. |
| `origin` | client | Sending device: `[a-z0-9][a-z0-9-]{0,62}` (e.g. `workbookpro`, `iphone`). |
| `target` | client (default `"*"`) | `"*"` for every device, or one device name. |
| `content` | client | The payload. For `clipboard/text`: a non-empty string, at most 1 MiB as UTF-8. |
| `ttl` | client (optional, request only) | Seconds, 1–600. Default and maximum 600 (10 minutes). |
| `created`, `expires` | relay | Relay clock, ISO 8601 UTC. Client clocks are never trusted. |
| `sha256`, `size` | relay | Hex SHA-256 and byte length of the UTF-8 `content`. |
| `seq` | relay | Increases by one per accepted item; restarts with the relay (see `epoch`). |

Clients ignore fields they don't know.

## Storage and ordering

- One slot per `type`, in memory only. A newly accepted item replaces the slot:
  **newest accepted write wins**, by relay arrival order.
- An item past `expires` is gone: `GET` answers 404 and it is never replayed.
- Nothing is written to disk. A restart empties every slot and starts a new `epoch`.
- Log lines carry only `id`, `type`, `size`, `origin`, `target` and the outcome; never
  content, hash, login or token.

## Duplicates and loops

A `PUT` is a duplicate, answered `200` with `"duplicate": true` and the item in the
slot, with no event, when the slot holds an unexpired item with **the same `id`**,
or **the same `sha256`**. So when a Mac applies a received item to its pasteboard and
then sees that change, sending it back is harmless. Clients still guard locally:
`handoffd` records the pasteboard change count of its own writes and never sends
those (see "Mac daemon").

## Endpoints

### `PUT /v1/items/{kind}/{variant}`

Body: `{ "id"?, "origin", "target"?, "ttl"?, "content" }`; `type` comes from the path.

- `201` `{ "duplicate": false, "item": <item without content> }`: accepted, event sent.
- `200` `{ "duplicate": true, "item": <slot item without content> }`.

### `GET /v1/items/{kind}/{variant}?device=<name>`

- `200` `<item>` with `content`: the slot's item, when unexpired and its `target` is
  `"*"` or `device`.
- `404 not_found` otherwise. `device` is optional; without it only `"*"` items match.

### `DELETE /v1/items/{kind}/{variant}`

Clears the slot (sends a `clear` event). `204`.

### `GET /v1/events?device=<name>`

Server-sent events (`text/event-stream`), so Macs receive at once. `device` is required.

- On connect: `event: hello`, `data: {"version":1,"epoch":"<uuid>","seq":<current>}`.
- `event: item`, `id: <epoch>:<seq>`, `data: <item with content>` for each accepted
  item whose `target` is `"*"` or `device` and whose `origin` is not `device`.
- `event: clear`, `data: {"type":"clipboard/text"}` when a slot is deleted.
- `: ping` comment every 25 s; a client that hears nothing for 60 s reconnects.
- Resume: a reconnect with `Last-Event-ID: <epoch>:<seq>` of the same epoch receives
  the current unexpired items with a greater `seq` (at most one per type). Without it,
  or after a relay restart, nothing is replayed: a fresh connection receives only new
  items, so a waking Mac never pastes something stale. A client that wants the current
  item asks `GET`.
- At most 16 open streams; more get `429 too_many_streams`.

### `GET /v1/health`

`200` `{ "version": 1, "epoch": "<uuid>", "types": ["clipboard/text"] }`. Same auth.

## Errors

`{ "error": "<code>", "message": "<text>" }`

| Status | `error` |
|---|---|
| 400 | `bad_request`: not JSON, a field missing or malformed |
| 401 | `unauthorized`: bearer token missing or wrong |
| 403 | `forbidden`: `Tailscale-User-Login` missing or not the owner |
| 404 | `not_found`: no such path, or no matching unexpired item |
| 405 | `method_not_allowed` |
| 413 | `too_large`: content over 1 MiB, or body over 1 MiB + 16 KiB |
| 415 | `unsupported_media_type`: body not `application/json` |
| 422 | `unsupported_type`: a type this relay does not carry |
| 429 | `too_many_streams` |

## Versioning

- Fields, item types, event names and endpoints may be **added** within v1; clients
  ignore what they don't know (an unknown `type` or `event` is skipped, not an error).
- Anything that changes meaning or removes something is `/v2`, served beside `/v1`
  until every client moved.
- `GET /v1/health` lists the types this relay accepts; a client checks it before
  offering a type.

## Later item types (not built)

The slot-per-type store and these endpoints carry them unchanged:

- `url/open`: content is a URL; the receiver opens it (a Mac in its browser, the
  iPhone through a notification it taps). `target` picks the device.
- `clipboard/image`, `file/*`: content too big for JSON goes to a blob endpoint
  (`PUT /v1/blobs/{sha256}`) and the item carries its hash; limits per type.
- `activity/*`: "continue this" (a browser tab, a document, a Rex session) with a
  type-specific payload.

## Mac daemon (`handoffd`) contract

What the relay assumes of the Mac side, for the swifties build:

- Config `~/.config/handoffd/config.json`:
  `{ "send": true, "receive": true, "credentials": "~/.local/share/fnox/generated/handoff.json" }`.
  Credentials file (0600): `{ "url": "https://…:8443", "token": "…" }`. Device name:
  the short host name, lowercased.
- Send: watch `NSPasteboard.general.changeCount` (about every 0.5 s). Skip a change
  when the item carries `org.nspasteboard.ConcealedType`, `org.nspasteboard.TransientType`
  or `org.nspasteboard.AutoGeneratedType`, when it has no plain-text
  representation, when the text is over 1 MiB, or when the change count is one
  `handoffd` wrote itself. Then `PUT /v1/items/clipboard/text`.
- Receive: hold `GET /v1/events`, reconnect with backoff and `Last-Event-ID`; on an
  `item` of `clipboard/text`, write the text to the pasteboard and remember the new
  change count, which it then never sends. It does not mark its write transient, so
  other clipboard managers still record it.
- Switches that apply at once without a restart: `handoffd send on|off`,
  `handoffd receive on|off`, `handoffd status` (prints switch state and relay
  connection, never content), and a global hotkey that toggles sending with a
  visible confirmation, so sending stops in one keystroke.
- Logs: id, type, size, direction and relay status only; never content.
