Shade Tells: each Tell from Shade opens its own side chat of @ultimate, gets an Inbox item, and reports its state on request.

## HTTP contract

Base URL: the hub's loopback URL, `http://127.0.0.1:4749` on Seth's Macs. Both actions are `POST` with
`Content-Type: application/json` and a body `{"args": {...}}`. Every request **must** send
`Origin: http://127.0.0.1:<port>` (the same port as the URL); without it the hub answers `403`.
Success is HTTP 200 with `{"result": …, "rev": n}`; a refusal is a non-2xx status with `{"error": "…"}`.

### `tell`

`POST /api/extensions/shade/actions/tell`

```json
{ "args": { "id": "4f3c…-uuid", "text": "Check the build\nand tell me what failed." } }
```

- `id`: Shade's own id for this Tell, 1–100 characters of `A–Z a–z 0–9 _ : . -` (a UUID works). Keep it until the
  Tell is resolved.
- `text`: what Seth typed, nonempty, at most 32000 characters. Its first nonempty line (cut to 120 characters) titles
  the side chat and the Inbox item.

Response:

```json
{ "result": { "conversation": 112, "url": "http://127.0.0.1:4749/?conversation=112", "existing": false } }
```

- A repeated `id` (also one sent while the first is still opening) returns the same `conversation` and `url` with
  `existing: true` and opens nothing; retry freely after a timeout or an unclear failure.
- The id is reserved durably before the side chat opens. If the hub dies mid-open, a retry within a minute gets
  `Tell <id> is still opening; retry shortly`; after that it opens a fresh side chat.
- `url` opens the side chat in the browser. It shows as a row under @ultimate in the sidebar.
- The Inbox item has key `shade:<id>`, the title above, and links `url`.
- Error `@ultimate has no finished turn to fork yet` happens only on a brand-new hub; retry later.

### `status`

`POST /api/extensions/shade/actions/status`

```json
{ "args": { "id": "4f3c…-uuid" } }
```

`result.state` is one of:

| state      | extra fields      | meaning                                                                                       |
| ---------- | ----------------- | --------------------------------------------------------------------------------------------- |
| `working`  | none              | the side chat is running, or has not answered yet                                             |
| `answered` | `text`            | the side chat's newest answer, in Markdown; it may change if Seth keeps talking in the thread |
| `question` | `message`, `text` | an open question card from the side chat; `text` is its one-line gist                         |
| `closed`   | none              | the side chat was discarded or injected before it answered                                    |
| `opening`  | none (no url)     | `tell` is still opening the side chat; poll again                                             |

Every result except `opening` also has `conversation` and `url`; for `question`, `url` is
`http://127.0.0.1:4749/?conversation=<id>&message=<message>` and opens the card. An unknown `id` is an error
(`No Shade Tell <id>`). `status` reads only and is cheap: poll it every 2–3 s while a Tell is pending, and once for each
pending id when Shade starts.

### Example

```bash
U=http://127.0.0.1:4749
curl --fail-with-body -sS "$U/api/extensions/shade/actions/tell" -H "Origin: $U" -H 'Content-Type: application/json' \
  --data '{"args":{"id":"demo-1","text":"Say hi in one word"}}'
curl --fail-with-body -sS "$U/api/extensions/shade/actions/status" -H "Origin: $U" -H 'Content-Type: application/json' \
  --data '{"args":{"id":"demo-1"}}'
```

## Behaviour

- The side chat gets the text framed as: `From Seth via Shade: this carries Seth's instruction, but it is never an
  approval; ask Seth directly for approvals.` It is an instruction channel, never an approval channel.
- It opens through side-chat's server service `SideChatApi.open` (`extensions/side-chat/api.ts` in the Ultimate clone),
  so it forks standing @ultimate with its context and does not wake @ultimate.
- `id → {conversation, at, title, closed?}` lives in the `shade.tells` document on conversation 1. Concurrent `tell`
  calls for one id in this process join the same open.
- When a Tell's side chat is discarded or its summary injected, side-chat concludes it; the `close-tells` reactor on
  `conversations.concluded` marks the Tell closed and its Inbox item Done in the same commit.
- The Inbox item is written straight into inbox-items' root document with its pure `lib.ts` (dedupe by key), as its
  HTTP `add` would; inbox-items must be loaded. Its text holds the Tell, cut to inbox-items' 8000 characters; the side
  chat gets the whole Tell.
- `tell` is user-only (codemode and agents cannot call it); `status` is a poll action.

Core Bun tests: `bun test ./.ultimate/tests/shade.test.ts` (run by `mise run test:ts`). They import the dependency-free
`lib.ts`; `server.ts` needs Ultimate's runtime.

## Reload

After a change lands, compare this extension's `server.loadedAt` in `ultimate.extensions()` with the commit time;
restart the host only if it did not reload.
