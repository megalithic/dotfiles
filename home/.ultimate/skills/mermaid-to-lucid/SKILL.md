---
name: mermaid-to-lucid
description: Put existing Mermaid diagrams (.mmd files, Mermaid blocks in lat.md or other docs) into Lucidchart through executor's `lucid` app, and pull Lucid edits back as a diff on request. Use when someone asks to export, import, send, publish or share Mermaid in Lucid or Lucidchart, or to pull, sync or bring back Lucid edits into lat.md.
---

# Mermaid to Lucid

Executor-local (the `executor` MCP server) has a `lucid` app: Lucid's official MCP server (`https://mcp.lucid.app/mcp`), signed in with Seth's work Lucid account over OAuth. Its source and approval policy are tracked in `tools/executor/apps/lucid/` in the dotfiles. Follow "Executor" in `~/.ultimate/AGENTS.md`.

Whether a call asks for approval depends on the app's deployed policy, so never assume: a call either completes, or returns `approval-required` (step 4). Seth chose "never ask" for Lucid, destructive tools included, so only his request limits what you run: run a tool that deletes, shares, changes document or folder settings, or runs a script only when his request plainly covers it, and name the documents it changed in your reply.

## Steps

1. Take the Mermaid as it is: the `.mmd` file or the fenced `mermaid` block. Do not redraw it with Lucid's native tools. Lucid's own guidance says to build diagrams natively; here the Mermaid is the source of truth, so send it unchanged.
2. Find the account and the exact path:
   `search {query: "mermaid", namespace: "lucid"}` returns `tools.lucid.lucid_create_diagram_from_mermaid` and the account ID in its input type.
3. Call it:
   ```json
   {"path": "tools.lucid.lucid_create_diagram_from_mermaid",
    "input": {"accountId": "<from search>",
              "input": {"title": "<doc or diagram name>", "mermaid_markup": "<the Mermaid>", "product": "lucidchart"}}}
   ```
   For sequence diagrams and ERDs, Lucid offers `lucid_create_sequence_diagram` (PlantUML) and `lucid_create_erd` instead. Still send Mermaid to `lucid_create_diagram_from_mermaid` unless the person asks for those.
4. If the call returns `approval-required` with an `approvalUrl`, give Seth that link, send the critical toast for time-sensitive handoffs (the link expires in about 15 minutes), and stop. If the page asks him to pair or sign in, pairing is his step: he runs `executor service pair` in his own terminal and opens the link it prints; never pair yourself. After he approves, call `resume {requestId}` once. Never repeat the call. A call that completes needs none of this.
5. Reply with the document's title and `editUrl` from the result, and ask Seth to open it once. Lucid creates a native Mermaid block that stays empty ("Mermaid Diagram Zero State") until the document is first opened in the editor; only then does it become shapes. A PNG export (`lucid_export_document_as_PNG {document_id}`, read-only) before that is blank, so check it only after he has opened it.
6. When the diagram came from a `lat.md/` file, offer to link it for pulling edits back (below). Only with Seth's yes, put the marker on the line directly above its fence: `<!-- lucid: <documentId> -->`. It is invisible in rendered docs but committed to that repository, so write it in that project's own branch (provider_portal's `lat.md/` lives there, not in dotfiles), then run `lat check`.

## Pull Lucid edits back (opt-in)

Only diagrams with a `<!-- lucid: … -->` marker sync, and only when Seth asks for a pull. Lucid stores each Mermaid diagram's source text; edits made in its Mermaid code panel update that text exactly. Edits made by dragging or restyling shapes on the canvas do not, and a diagram that was "disconnected" in Lucid has no source left.

1. Read the marker's document id, then find the diagram's generator id with `tools.lucid.fetch {id, page_index: 1}` (read-only, 1-based pages): the shapes carry `generatorId` and `generatorClassName: "LucidNativeMermaidGenerator"`. No such generator: stop and tell Seth it was disconnected or deleted. More than one: ask which.
2. Read the source in one `execute` program, because each Lucid script runs on a fresh connection and the `mermaid` API must be loaded in the same run:
   ```js
   await tools.lucid.lucid_load_script_documentation({accountId, input: {document_id, name: "mermaid"}});
   return await tools.lucid.lucid_run_script({accountId, input: {document_id,
     source: "return skills.mermaid.getMarkup('<generatorId>');"}});
   ```
   This read is fine to run on Seth's pull request. Where `lucid_run_script` still asks for approval (Lucid does not mark it read-only), handle it as in step 4.
3. Show Seth the diff between the fence and Lucid's markup. Write nothing unless he accepts. If the fence also changed since the push (check `git log -p` for the fence), show both versions and let him pick; never merge them.
4. On his yes, replace only the fence body in that project's branch, keep the marker, run `lat check`, and commit there.

## When it fails

- No `lucid` tools, or the account is unhealthy (`tools.executor.appAccounts.userList {path: {app: "lucid"}}`): the sign-in expired or was revoked. Get a new connect link with `tools.executor.appAccounts.userConnect {path: {app: "lucid", requirement: "lucid"}, body: {account: "<account id>"}}` and give Seth the URL.
- Lucid refuses because MCP access is off: only his Lucid admin can turn it on (Admin → Security → AI controls → MCP access). Until then, write `.mmd` files and tell Seth to paste them into Lucid's **Diagram as code → Mermaid** panel.
- Markup limit: about 50,000 characters per diagram. Split larger diagrams.

`mise run setup:ai` creates or deploys the app from `tools/executor/apps/lucid/` on each Mac; Seth then signs in to Lucid once in that Mac's Executor dashboard.
