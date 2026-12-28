# Pi coding agent - mise-managed configuration

Pi configuration for both hosts: links in `config/mise/config.toml`, AI tools,
agents, and the `update:ai` task in `config/mise/conf.d/ai/mise.toml`.

## Directory layout

```text
home/.pi/
├── agent/               # Managed subset of ~/.pi/agent (linked via [dotfiles])
│   ├── AGENTS.md        # Global agent instructions (was sources/GLOBAL_AGENTS.md)
│   ├── APPEND_SYSTEM.md # Additions to Pi's default system prompt
│   ├── keybindings.json
│   ├── models.json      # Custom model/provider definitions
│   ├── mcp.json         # Global MCP server config
│   ├── settings.json    # Writable source linked to ~/.pi/agent/settings.json
│   ├── configs/         # Extension configs (session-name.json: LLM session titles)
│   ├── extensions/      # .ts extensions (symlink-each into ~/.pi/agent/extensions)
│   ├── skills/          # Skill directories (symlink-each)
│   ├── prompts/         # Prompt templates (symlink-each)
│   └── agents/          # Custom agent .md definitions (symlink-each)
├── scripts/             # Helper installers and setup scripts (not deployed)
└── tests/               # Bun test suites (not deployed)
```

The `pi` and `work-tickets` wrappers live in `home/.local/bin/`.

## Conventions

- Disable an extension, skill, prompt, or agent by prefixing its filename or
  directory with `_`. Their `symlink-each` mappings exclude `_*` path
  components and remove previously managed runtime links on the next apply.
- `agent/settings.json` is linked to `~/.pi/agent/settings.json`. Pi and extension
  settings changes write through to this tracked file. Auth, sessions, installed
  packages, and separate extension state stay outside the repo.
- Plannotator is version+sha256 pinned in `scripts/install-pi-tools` and lands
  in `~/.pi/agent/bin`.
- Plannotator pages open in a Rex split, not the browser, when Pi runs in a Rex
  block outside tmux: the `pi` wrapper sets `PLANNOTATOR_PRESENTER` to
  `bin/plannotator-rex-presenter` (Terminal Browser, split right and focused,
  closed when the session ends; `?` in the page shows its key map). Anywhere
  else, or when it fails, the browser opens as before.
- The `pi` wrapper resolves the actual CLI with `mise which`, runs it under
  `mise x npm:@earendil-works/pi-coding-agent`, injects secrets with
  `fnox exec --replace`, and exports non-secret `LAT_LLM_*` metadata. The
  live-view widget patch is reference-only and is not applied at launch.
- `agent/APPEND_SYSTEM.md` is the only append file. Pi uses a project
  `.pi/APPEND_SYSTEM.md` instead of it, never with it, so template bootstraps
  (`config/mise/tmpls/elixir/scripts/bootstrap-pi.sh`) write generated guidance
  to the gitignored `<project>/.pi/AGENTS.md`. `extensions/project-guidance.ts`
  adds that file to the project context on every run. Disable it with
  `PI_PROJECT_GUIDANCE_DISABLE=1`.
- Extensions that add prompt text set a named
  `event.systemPromptOptions.sections.<name>` (or push to `contextFiles`) in
  `before_agent_start`. Returning `systemPrompt` forces the whole prompt and
  drops changes from extensions that load later.

## Production check

A command that reaches production asks Seth first. The rules are the `confirm` entries of `action.commandRules` in
`agent/pi-warden/config.json`; two things enforce them:

- **Warden** on the tools it can extract a command from and that `action.tools` names (`bash`).
- **`extensions/prod-guard.ts`** on every other tool call. It matches the rules against every string in the call's
  input, so it needs no list of command-running tools: a tool from a new package, a new version or an MCP server is
  checked from its first call. A match asks; a no, a missing UI, unreadable rules, and input too large to match or to
  show in full block.

Invariants, also at the top of `prod-guard.ts`:

- Adding a package or a tool needs no change here. Exempting a tool does: only when Warden extracts its command (its
  `commandOf` in `dist/tools.js`, checked against the installed version), or when the tool only reads, writes or
  searches files and its input is never run as a command or as code, read in its source. Never exempt a tool because
  it asks too often; fix the rule.
- Naming a tool in Warden's `action.tools` is not enough for Warden to cover it: Warden ignores tools it cannot extract
  a command from. Such a tool stays under `prod-guard.ts`.
- The question shows the whole input with its field names, never only the text that matched, and never a shortened
  one. The model picks every field and their order; a harmless label that matches must not stand in for the command
  next to it.
- Child agents are checked too. `dispatch` and the council tools run agents inside Pi's process that load
  none of these extensions and no Warden. Their shared runtime loads every factory in a process-wide map
  (`Symbol.for('@nicknisi/pi-shared/child-extensions')`) into each child, and `prod-guard.ts` registers itself there.
  In a child it also checks `bash`, and a child has no UI, so a matching command there is blocked. A package that
  starts child agents another way needs its own answer before it is enabled: check how its children load extensions.
  (`subagent` and `btw` start a full Pi with all of this loaded; `secondlook` starts one with read-only tools.)
- The check sees the text of a call, not what running it does. A command a tool builds itself, and what code does once
  it runs (`elixir_eval` in the project's VM), are checked only as far as their text matches a rule. The same holds
  for a file an agent writes and runs later.
- A tool that runs something stored, named by reference, cannot be checked this way: the call holds the reference, not
  what runs. `@nicknisi/pi-workflows` is such a tool (saved scripts by name, earlier runs by id with their stored
  arguments, run inside Pi's own process), and it is not in `settings.json` for that reason (Seth, 2026-12-28). Before
  enabling it or a tool like it, make the check read what the tool will run.
- Packages in `settings.json` are unversioned, so what is written here about other packages holds for the installed
  versions only. The check on a tool's own input does not depend on it; the exempt list and the child-agent hook do.

Tests: `tests/prod-guard.test.ts`.

## Applying

```sh
mise run update:dotfiles               # symlinks (agent files, bin wrappers)
mise run update:ai                     # tools and runtime updates
mise bootstrap launchd apply           # user agents
```
