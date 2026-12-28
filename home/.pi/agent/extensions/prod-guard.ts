import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { Value } from 'typebox/value';

// INVARIANT: every tool call is checked against Warden's `confirm` command rules before it runs, unless the tool is
// named below. A call whose input matches asks first, showing the whole input, and is blocked on a no, without a UI,
// whenever the rules cannot be read, and when the input is too large to match or to show in full. A tool nobody listed
// (a new package, a new version of one, an MCP server) is therefore checked, not trusted: the check reads every string
// in the input, so it needs no knowledge of which field holds the command.
//
// The question shows the complete input with its field names, never only the text that matched: the model chooses
// every field and their order, so a harmless matching label must not stand in for the command beside it.
//
// A tool is exempt only for one of these reasons, read in its source, never because its prompts are noisy:
// - Warden itself extracts the tool's command and applies the same rules, and `action.tools` in its config names the
//   tool. Checked on every call, so removing the tool from Warden's list puts it back under this guard.
// - The tool reads, writes or searches files, and its input is never run as a command or as code (`grep` and `find`
//   pass theirs to `rg` and `fd` as arguments).
//
// Child agents: `dispatch` and the council tools start agents inside this process that load none of the
// user's extensions, so neither Warden nor a `tool_call` handler registered here sees their calls. Their shared runtime
// loads every factory in a process-wide map into each child; this guard registers itself there. A child has no
// Warden, so nothing is left to Warden there, and no UI, so a matching command in a child is blocked.
//
// What this cannot see: a command a tool builds itself, and what code does once it runs (an `elixir_eval`,
// a script a tool loads by name); only their text is matched.
const WARDEN_EXTRACTS = ['bash', 'powershell'];

const FILE_TOOLS = ['read', 'write', 'edit', 'ls', 'grep', 'find'];

// One of Warden's rules takes quadratic time on text it does not match (about 1 s at this size).
const MAX_CHECKED_CHARS = 50_000;

// A question that cuts the input short would approve what it does not show.
const MAX_SHOWN_CHARS = 4_000;

// The key under which the child-agent runtime (`@nicknisi/pi-shared`, `childExtensions()`) keeps its factories.
const CHILD_EXTENSIONS = Symbol.for('@nicknisi/pi-shared/child-extensions');

const configSchema = Type.Object({
  action: Type.Object({
    tools: Type.Array(Type.String()),
    commandRules: Type.Array(
      Type.Object({
        id: Type.String({ minLength: 1 }),
        pattern: Type.String(),
        severity: Type.String(),
        caseSensitive: Type.Optional(Type.Boolean()),
      }),
      { minItems: 1 },
    ),
  }),
});

const scalarSchema = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.BigInt()]);

const objectSchema = Type.Record(Type.String(), Type.Unknown());

function guard(pi: ExtensionAPI, child: boolean) {
  pi.on('tool_call', async (event, ctx) => {
    const tool = event.toolName;

    if (FILE_TOOLS.includes(tool)) return;

    const configPath = join(
      process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent'),
      'pi-warden',
      'config.json',
    );

    try {
      const config: unknown = JSON.parse(readFileSync(configPath, 'utf8'));

      if (!Value.Check(configSchema, config)) {
        return { block: true, reason: `prod-guard: invalid production rules in ${configPath}.` };
      }

      if (!child && WARDEN_EXTRACTS.includes(tool) && config.action.tools.includes(tool)) return;

      // Every key and primitive value of the input, in order: a command can sit in any field, or be split over an array.
      const texts: string[] = [];
      const pending: unknown[] = [event.input];

      while (pending.length > 0) {
        const value = pending.pop();

        if (Value.Check(scalarSchema, value)) texts.push(String(value));
        else if (Array.isArray(value)) pending.push(...value.toReversed());
        else if (Value.Check(objectSchema, value)) {
          pending.push(
            ...Object.entries(value)
              .toReversed()
              .flatMap(([key, item]) => [item, key]),
          );
        }
      }

      if (texts.reduce((sum, text) => sum + text.length, 0) > MAX_CHECKED_CHARS) {
        return { block: true, reason: `prod-guard: ${tool}: input too large to check for production access.` };
      }

      // The parts joined catch a command split over fields or an argv array; each part alone keeps rules anchored to
      // the start of a command working.
      const candidates = [...new Set([...texts, texts.join(' ')])];

      // Warden enforces its other severities on bash; this guard only asks.
      const matches = config.action.commandRules.filter((rule) => {
        if (rule.severity !== 'confirm') return false;

        const pattern = new RegExp(rule.pattern, rule.caseSensitive ? '' : 'i');

        return candidates.some((candidate) => pattern.test(candidate));
      });

      // Whether anything matched is decided on the rules, never on the text shown for them.
      if (matches.length === 0) return;

      const names = matches.map((rule) => rule.id).join(', ');

      if (!ctx.hasUI) {
        return { block: true, reason: `prod-guard: ${tool}: ${names} requires explicit approval; no UI is available.` };
      }

      // Input that JSON cannot show throws, and is blocked below.
      const shown = JSON.stringify(event.input, null, 2);

      if (shown.length > MAX_SHOWN_CHARS) {
        return {
          block: true,
          reason: `prod-guard: ${tool}: ${names} requires explicit approval, and the input is too long to show in full. Make the call shorter.`,
        };
      }

      // Anything but an explicit yes is a no.
      if ((await ctx.ui.confirm(`Allow production access from ${tool}? (${names})`, shown)) !== true) {
        return { block: true, reason: `prod-guard: user declined ${tool}: ${names}. Do not retry without approval.` };
      }
    } catch {
      return { block: true, reason: `prod-guard: could not verify production approval using ${configPath}.` };
    }
  });
}

export default function (pi: ExtensionAPI) {
  guard(pi, false);

  // SAFETY: the runtime's own declaration of this slot; a Map of extension factories, created by whoever comes first.
  const registry = globalThis as { [CHILD_EXTENSIONS]?: Map<string, (pi: ExtensionAPI) => void> };

  registry[CHILD_EXTENSIONS] ??= new Map();
  registry[CHILD_EXTENSIONS].set('prod-guard', (childPi) => guard(childPi, true));
}
