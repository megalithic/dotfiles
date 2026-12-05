Keeps actions, generated artifacts and shareable links in the project's Inbox until the user marks them Done.

## Tool

`inbox` is available to @ultimate and its branches, workers and side chats:

- `add {kind: 'action'|'artifact'|'link', title, text, url?, path?, key?}` → the item. Anything needing the user, a step they must take included, is an `ask` card instead (`~/.ultimate/AGENTS.md`); actions remain for items with nothing for an agent to follow up. Links need an HTTP(S) `url`; artifacts need an absolute `path` or `~/…`. Title and text are trimmed and limited to 120 and 8000 characters; longer values are rejected.
- `done {id}` → the completed item. Repeating it keeps the original completion time.
- `list` → open items.

A repeated `key` returns its retained item, even when done, without adding or changing anything. Keys leave with pruned done items. Replay uses the default `unsafe`: a key is optional, so an interrupted keyless add must not run twice.

Items record the calling conversation. For a side chat, the server reads the registered `sidechat` document by kind and snapshots its `of` field (the same lookup as Ultimate's `actingAs` helper), recording the main conversation instead. No runtime import from the Ultimate clone is needed.

## User actions

- `add {kind, title, text, url?, path?, key?}` adds an item through HTTP only (`POST /api/extensions/inbox-items/actions/add`, body `{args: …}`), recording the root conversation; validation and key deduplication match the tool. Agents keep using `inbox`.
- `done {id}` completes the stored item. When a person completes it (the action's `by.source` is `person`: a click in the Inbox, or `rtm inbox`), the conversation that added it hears so, once, in the same commit, as an `inbox-items.done` entry naming the item's id and title:
  - Not concluded (neither it nor an owner): an input that wakes it (`whenBusy: 'followUp'`), so an agent that said it would verify afterwards runs. A concluded conversation is never woken; waking it would restart a finished branch's turn and, for a released worktree, recreate its checkout.
  - Concluded: a note in standing @ultimate's conversation instead (a write, read with its next input), saying nobody else was told.
  - Nobody is told when an agent completes it (the `inbox` tool, or a page an agent drives, whose writes carry `source: agent`), when it was already done, or when the root added it (HTTP `add`).
- `open {id}` and `reveal {id}` open an artifact or reveal it in Finder, using macOS `open` and `open -R` through `execFile`, never a shell. Only the stored path is accepted; a leading `~` expands to the user's home directory.

All four are user-only actions. The pane renders Markdown with `MessageResponse`, including highlighted, copyable code blocks; links open in a new tab, artifacts offer Open, Reveal in Finder and Copy path, and every item has Done. A `.md` or `.markdown` artifact also offers **Open in Reader** while the `reader` extension is loaded: it calls `reader/grant {path}` (the Reader then allows exactly that file, and its siblings outside home and temp folders), switches to the item's conversation so the file's thread branches from it, and emits `reader:open` with the granted real path. The Reader knows no Inbox ids. Failures stay visible in the pane.

## Document and Inbox point

`inbox-items.items` is exported on the root conversation (`ROOT_CONVERSATION_ID`), with `{next, items}`. Each item stores `{id, kind, title, text, url?, path?, conversation, call?, key?, at, done?}`; `call` is the `inbox` tool call that added it (not for side chats or HTTP adds), so Reader's Documents list can reveal that entry; timestamps are epoch milliseconds. It uses `history: 'latest'`, `fork: 'initial'`, and retains all open items plus the 50 newest completions.

The browser reads that root document and provides open items to `inbox.items` with keys `inbox-items:<id>`, the kind as tag, the first text line as gist and the whole text as `text`, which the Inbox's follow-up side chat (side-chat's "Ask #id about this…") is told about. The Inbox supplies the title and Open in branch link; completing an item removes it from the provided list.

## Reload

After a change lands, compare this extension's `server.loadedAt` in `ultimate.extensions()` with the commit time; restart the host only if it did not reload.

Open `.md`/`.markdown` artifacts are also provided to Reader's `reader.documents` point (`{key, path, title, description, conversation, call?, at}`, the first text line as description), so they appear in its Documents list while they are open.
