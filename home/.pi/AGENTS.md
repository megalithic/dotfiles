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
  checked from its first call. A match asks; a no, a missing UI, unreadable rules or input too large to match block.

Invariants, also at the top of `prod-guard.ts`:

- Adding a package or a tool needs no change here. Exempting a tool does: only when Warden extracts its command (its
  `commandOf` in `dist/tools.js`, checked against the installed version) or when no input of it reaches a command or
  process, read in its source. Never exempt a tool because it asks too often; fix the rule.
- Naming a tool in Warden's `action.tools` is not enough for Warden to cover it: Warden ignores tools it cannot extract
  a command from. Such a tool stays under `prod-guard.ts`.
- The check sees the text of a call, not what the tool does with it. A command a tool builds itself, and commands run
  by a child agent started without extensions (`dispatch`, `workflow`, `secondlook`, `llm_council`), are not checked;
  only the prompt handed to the child is.
- Packages in `settings.json` are unversioned, so a sweep of what each tool does holds for the installed versions
  only. The check does not depend on that sweep; the exempt list does.

Tests: `tests/prod-guard.test.ts`.

## Applying

```sh
mise run update:dotfiles               # symlinks (agent files, bin wrappers)
mise run update:ai                     # tools and runtime updates
mise bootstrap launchd apply           # user agents
```
