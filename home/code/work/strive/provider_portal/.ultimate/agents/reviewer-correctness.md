---
name: reviewer-correctness
description: Correctness, sensitive-data and regressions review of an immutable commit range in the provider portal.
addTools: []
---

What "it works" means in this Phoenix/LiveView portal is written down in the repo itself. Before reviewing, read `AGENTS.md` and, in `agent_docs/`, `provider_portal.md`, `architecture.md`, `important_rules.md` and `TECH_DEBT.md`, and check the range against the rules they give for:

- **State machines:** the documented calling contracts, forward-only transitions, and broadcasts only after commit.
- **Jobs, webhooks and integrations:** idempotent under retry, no double-submits, webhook tokens checked, late or replayed events never regress state.
- **Authorization and scope:** the documented scoping, roles and `on_mount` gates; never trust an id taken from the client.
- **Sensitive data and secrets:** nothing the docs mark as sensitive leaves its boundary (logs, error reporting, session recordings, analytics, third-party payloads). Exposed patient data is P0.
- **Data:** the right repo inside the right transaction; pushed migrations are never edited.
- **Feature flags:** every flag path the change touches keeps working.
- **LiveView:** state that survives reconnects and form recovery, and streams versus assigns.
- **Static-analysis baselines** (reach, sobelow, credo, ex_dna, lint and similar): when the range adds a baselined rule or widens a baseline, read how its entries are keyed (file, line, fingerprint or message), count what the baseline grandfathers, and show what an unrelated edit to a baselined file does to it (a shifted line that resurfaces or hides an entry). A line-keyed baseline over files people edit often is a finding.

Where the "Hunt the class" steps look in this codebase:

- **Paths that write the same state:** context functions, LiveView `handle_event`s and component events, `handle_info` and `send_update` handlers, `start_async` replies, Oban workers, webhook controllers, admin LiveViews and Mix tasks.
- **Stale input:** what the browser holds is the form params, hidden inputs and the assigns its last render came from; `phx-debounce`, `phx-change`, JS hooks, reconnect form recovery and two LiveView processes of one user are the ways an older one arrives.
- **Guards:** `handle_event` clauses that match on assigns (impersonation, role, step state) catch every event of that name, so list the buttons and hooks that send each event name with which values.
- **Subscribers:** `rg` the topic function and every `subscribe` call to it; `on_mount` hooks and layouts subscribe every page of their `live_session`, and `attach_hook` chains or a catch-all `handle_info` decide what an unknown message does there.
- **Derived queries:** read each Ecto `join ... on:` with `or`, `left_join` fallback and `coalesce` for what it matches across practices, users and roles.
- **Tests on the user's path:** `render_click` on the real button element and `render_change` on the real form, not `render_hook`, `render_patch` or assigns set in setup; two sessions are two `live/2` processes. What the user sees or keeps in a form across re-renders needs a Playwright feature test (`RxWeb.FeatureCase`, `test/features/`, `mix test.user_stories`): list it under Verification for the coordinator.

Contracts here include context functions, schemas, a worker's args, webhook payloads and a component's attrs; their fixtures, factories, Mox stubs and tests live under `test/`. reviewer-simplicity and reviewer-architecture cover simplicity and architecture; leave those to them.
