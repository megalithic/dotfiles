# Synthetic snapshot rehearsal (not a migration)

Invented **Garden planner** data only. This source-only tool is never deployed.
Separate histories; share reviewed rules only. This does **not** authorize exporting
real histories, merging sessions, or a full migration.

## Run locally

On the testing Mac, from this checkout:

```sh
mise run deps:ts
mise exec -- bun tools/ultimate-rehearsal/snapshot.ts rehearse
mise exec -- bun tools/ultimate-rehearsal/snapshot.ts rehearse --out /tmp/invented-garden-run
mise exec -- bun test ./tools/ultimate-rehearsal/tests
mise run check:ts
```

`--out` must not exist. The default is
`~/.local/state/ultimate-rehearsal/<timestamp>-<pid>`. The output and its child
directories are mode 700, outside any Git repository. It contains:

- `fixture/`: a fresh, closed pi-durable Harness store, synthetic artifact and fixture identity.
- `snapshot/`: native SQLite `VACUUM INTO` copy, referenced artifact bytes and manifest.
- `restored/`: a new copy, every file hash and table content hash verified before and after copying.

The command prints a row-by-row comparison report of **all** non-internal SQLite
tables (including metadata, schema, record ids, tasks, submissions and revision
history), not just materialized documents. It starts no server and calls no model.
Files remain local; remove the output directory yourself when finished.

## Read from Pi, opt-in only

The extension registers exactly **one** tool, `ultimate_snapshot`. It offers only
`conversations`, `lineage` (with `conversation`), `search` (with `text`), `memories`,
`todos`, and `questions`. All result items include resolving `#conversation/entry`
citations. It does not offer SQL, mutation, task execution, importing, or sync.

Load it explicitly with `pi -e tools/ultimate-rehearsal/pi-reader.ts
--ultimate-snapshot-dir /tmp/invented-garden-run/restored`. The equivalent env
variable is `ULTIMATE_SNAPSHOT_DIR`; the flag takes precedence. Do **not** copy
this extension into any real agent configuration. An ordinary Pi launch can load
other tools, real context and a network model: it is **not** the isolated rehearsal.

The committed Pi integration test is the safe offline demonstration: a new
process with a temporary HOME and agentDir, in-memory sessions/settings/auth,
discovery disabled (with canary files proving nothing was loaded), exactly this
tool active, and a faux provider that calls it before producing a cited answer.
Fetch and TCP-connect tripwires fail on any attempted egress. The final answer's
citations are checked against restored entries, and the SQLite hash is unchanged.
This proves plumbing and citation resolution, **not** model answer quality.

## Fidelity

| Item              | Preserved representation / proof                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Root, fork        | Native conversation records, inclusive parent entry, `lineage.branch` from/at/intent; parent entry resolves                   |
| Subagent          | Native task-owned conversation record and owner indexes; task is pending                                                      |
| Question + answer | `board` document (questions, answered, state, entry, answer), `board.asked` and `board.answered` entries                      |
| Memory            | `lineage.memory` slug/kind/line/body/source/updated; source resolves to decision entry                                        |
| To-do             | `todos` next/items, owner and open status; synthetic evidence entry for citation                                              |
| Artifact          | `inbox-items.items` native absolute reference unchanged; manifest maps original path to local copied file with sha256         |
| Automation        | Version-3 session-scope `ultimate.automations`; enabled record stays enabled and equal, no extension loaded                   |
| Documents         | Latest `base` plus each subsequent `delta` applied with Chord `apply`; fixture exercises actual deltas                        |
| Entire store      | Per-table counts and content sha256 in `manifest.json`, whole-file sha256, row-by-row restored comparison                     |
| Read-only reader  | SQLite read-only open plus `PRAGMA query_only=ON`; writes fail even if query_only is turned off; SQLite sha256 unchanged      |
| Harness dormancy  | Disposable probe only: normal SQLite storage + read-only Harness; scheduling and writes refused; all probe tables still equal |

The fixture has a **real executable** marker task. The builder only commits; it
never calls submit, wait, or resume (those start scheduling). Closing leaves the
task pending. The marker does not exist. Restoring copies files only: it never
opens a Harness, installs automation code, or starts a scheduler. The reader
opens SQLite directly read-only, never a running agent host.

### Harness probe and pinned-upstream limit

`openNodeSqliteStorage(path, { mode: 'read-only' })` in pi-durable **1.7.0** calls
`SqliteStorage.open`, which unconditionally applies schema migrations. Chord
executes `INSERT OR IGNORE INTO durable_schema` even when version 2 is already
present. SQLite rejects that write. A committed regression test proves this
fails closed; do not rely on that combination to open a Harness viewer.

The upstream README's “Persist and Resume” viewer instead opens SQLite storage
normally and uses `Harness.open(..., { readOnly: true })`. The dormancy test does
that **only on a disposable probe copy**, never the restored store itself, under
a temporary HOME. The fixture registry includes the executable marker task.
`resume()`, an entry-writing commit, and `waitForIdle()` (which would enable task
scheduling) are all refused. After close, **every probe table is row-by-row equal**
to the restored store; the task remains pending, the marker is absent, and no
`.ultimate/automations` directory exists. The restored SQLite sha256 is unchanged.
No shim, private-constructor bypass, patch, or dependency upgrade is included.

## Safety boundaries and limits

- Never point this at a real store. Inputs require the synthetic fixture identity;
  it is an accidental-use guard, **not** an authenticity signature or a sandbox.
- Source, target, database and artifact paths are checked **before opening**;
  login-home and test-HOME `.ultimate/projects` and `.pi/agent/sessions` paths are
  forbidden after realpath, including symlinks and not-yet-existing descendants.
- Only artifact files contained within the synthetic fixture are copied; manifest
  paths cannot escape the restored directory. This is a local, closed-fixture
  experiment, not an adversarial/concurrent filesystem or arbitrary-store importer.
- No real-history export, live edits, installs, services, network calls, outbound
  sync, or auto-import into Pi sessions/memories. Dependency installation is a
  separate setup step, not part of the rehearsal.
- Restored artifacts keep their original native document paths for exact SQLite
  fidelity. Read the copied artifact using its manifest mapping, not that old path.
- Checksums detect changed bytes, not malicious manifest replacement. Outputs are
  private local data; only source, tests and invented fixture definitions commit.
- Dormancy is proven **only for the unpatched read-only Harness**. Ultimate's host
  runs a **patched scheduler and session**. A real host opening a restored copy
  as a project store **would resume its tasks and automations**. That is the real
  risk in any later non-synthetic step. This rehearsal never loads that host or
  automation code and is not permission to start one.
