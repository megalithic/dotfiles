import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { Value } from 'typebox/value';

// INVARIANT: every tool call is checked against Warden's `confirm` command rules before it runs, unless the tool is
// named below. A call whose input matches asks first, and is blocked on a no, without a UI, and whenever the rules
// cannot be read. A tool nobody listed (a new package, a new version of one, an MCP server) is therefore checked, not
// trusted: the check reads every string in the input, so it needs no knowledge of which field holds the command.
//
// A tool is exempt only for one of these reasons, read in its source, never because its prompts are noisy:
// - Warden itself extracts the tool's command and applies the same rules, and `action.tools` in its config names the
//   tool. Checked on every call, so removing the tool from Warden's list puts it back under this guard.
// - The tool reads, writes or searches files and no input of it reaches a command or a process.
//
// What this cannot see: commands a tool builds itself, and commands run by a child agent that loads no extensions.
const WARDEN_EXTRACTS = ['bash', 'powershell'];

const FILE_TOOLS = ['read', 'write', 'edit', 'ls', 'grep', 'find'];

// One of Warden's rules takes quadratic time on text it does not match (about 1 s at this size), so larger input is
// not matched: it asks, as if it had matched.
const MAX_CHECKED_CHARS = 50_000;

const MAX_SHOWN_CHARS = 2_000;

const configSchema = Type.Object({
  action: Type.Object({
    tools: Type.Array(Type.String()),
    commandRules: Type.Array(
      Type.Object({
        id: Type.String(),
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

export default function (pi: ExtensionAPI) {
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

      if (WARDEN_EXTRACTS.includes(tool) && config.action.tools.includes(tool)) return;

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

      // The parts joined catch a command split over fields or an argv array; each part alone keeps rules anchored to
      // the start of a command working.
      const candidates = [...new Set([...texts, texts.join(' ')])];
      let names: string;
      let shown: string;

      if (texts.reduce((sum, text) => sum + text.length, 0) > MAX_CHECKED_CHARS) {
        names = 'input too large to check';
        shown = texts.join(' ');
      } else {
        // Warden enforces its other severities on bash; this guard only asks.
        const matches = config.action.commandRules.flatMap((rule) => {
          if (rule.severity !== 'confirm') return [];
          const pattern = new RegExp(rule.pattern, rule.caseSensitive ? '' : 'i');
          const text = candidates.find((candidate) => pattern.test(candidate));

          return text === undefined ? [] : [{ id: rule.id, text }];
        });

        if (matches.length === 0) return;
        names = matches.map((match) => match.id).join(', ');
        shown = matches[0].text;
      }

      if (!ctx.hasUI) {
        return { block: true, reason: `prod-guard: ${tool}: ${names} requires explicit approval; no UI is available.` };
      }

      const allowed = await ctx.ui.confirm(
        `Allow production access from ${tool}? (${names})`,
        shown.length > MAX_SHOWN_CHARS ? `${shown.slice(0, MAX_SHOWN_CHARS)}…` : shown,
      );

      // Anything but an explicit yes is a no.
      if (allowed !== true) {
        return { block: true, reason: `prod-guard: user declined ${tool}: ${names}. Do not retry without approval.` };
      }
    } catch {
      return { block: true, reason: `prod-guard: could not verify production approval using ${configPath}.` };
    }
  });
}
