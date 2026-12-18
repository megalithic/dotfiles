import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import {
  clearFocus,
  fileSide,
  promote,
  readFocus,
  setFocus,
  setNext,
  ticketsDir,
  sanitizeFocusText,
} from '../lib/focus.mjs';

const ONLY_SETH = 'Only Seth changes the focus, task order and promotions, with rwt focus or /focus.';

const GUARD_REASON = `${ONLY_SETH} Use focus_update for next steps and side items, tk for tickets, or ask Seth.`;

const ICON = '\u{F04FE}';

const statusSchema = Type.Object({
  state: Type.Union(['active', 'no-focus', 'closed', 'missing', 'none-folder'].map((state) => Type.Literal(state))),
  title: Type.String(),
  side: Type.Integer({ minimum: 0 }),
});

export function formatFocusStatus(
  text: string,
  theme: { fg(name: string, text: string): string },
  budget: number,
): string {
  budget = Math.min(56, budget);

  if (budget < 6) return '';

  try {
    const status = JSON.parse(text);

    if (!Value.Check(statusSchema, status) || status.state === 'none-folder') return '';

    if (status.state === 'active') {
      const icon = theme.fg('accent', ICON);
      const suffix = status.side ? ` · ${status.side} side` : '';
      const titleRoom = budget - visibleWidth(`${ICON} ${suffix}`);

      if (titleRoom < 16) return visibleWidth(ICON + suffix) <= budget ? icon + theme.fg('dim', suffix) : icon;
      const title = sanitizeFocusText(status.title).trim();

      return `${icon} ${truncateToWidth(title, titleRoom, '…')}${theme.fg('dim', suffix)}`;
    }

    if (status.state === 'closed') {
      return theme.fg('success', ICON) + theme.fg('dim', truncateToWidth(' done · pick next', budget - 1, '…'));
    }

    const label = status.state === 'missing' ? 'focus not found' : 'no focus';

    return theme.fg('dim', truncateToWidth(`${ICON} ${label}`, budget, '…'));
  } catch {
    return '';
  }
}

// Resolve the nearest existing ancestor too: a new file under a symlinked
// tickets directory must get the same protection as an existing ticket.
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    // SAFETY: filesystem errors carry Node's errno code; other errors are rethrown.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;

    return resolve(realPath(dirname(path)), basename(path));
  }
}

export default function (pi: ExtensionAPI) {
  const cache = new Map<string, string | undefined>();
  let turnFocus: { ticket: string; set_at: string } | null = null;
  let publishedCwd: string | undefined;
  let current: ExtensionContext | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  function refresh(ctx: ExtensionContext) {
    current = ctx;
    let status: string | undefined;

    try {
      const focus = readFocus(ctx.cwd);
      const data = JSON.stringify({ state: focus.state, title: focus.ticket?.title || '', side: focus.sideCount });
      // Publish finished, themed text: any footer (pi's own, composer, custom-footer) shows statuses as they are.
      status = formatFocusStatus(data, ctx.ui.theme, 56) || undefined;
    } catch {
      // A malformed or unreadable store must not leave a previous repo's focus visible.
      status = undefined;
    }

    if (cache.has(ctx.cwd) && cache.get(ctx.cwd) === status && publishedCwd === ctx.cwd) return;
    cache.set(ctx.cwd, status);
    publishedCwd = ctx.cwd;
    ctx.ui.setStatus('focus', status);
  }

  pi.on('session_start', (_event, ctx) => {
    refresh(ctx);

    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (current) refresh(current);
    }, 60_000);
    timer.unref();
  });
  pi.on('agent_start', (_event, ctx) => {
    const focus = readFocus(ctx.cwd);
    turnFocus = focus.ticket ? { ticket: focus.ticket.id, set_at: focus.set_at } : null;
  });
  pi.on('agent_end', (_event, ctx) => refresh(ctx));
  pi.on('session_shutdown', () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    current = undefined;
    publishedCwd = undefined;
    cache.clear();
  });

  pi.registerCommand('focus', {
    description: 'Show focus, or set/clear/promote/next: /focus [action] [text or id]',
    async handler(args, ctx) {
      try {
        const [, action = '', text = ''] = args.trim().match(/^(\S+)?(?:\s+([\s\S]*))?$/u) || [];

        switch (action) {
          case '':
            break;
          case 'set':
            if (!text) throw new Error('Usage: /focus set <id>');
            setFocus(ctx.cwd, text, { by: 'seth' });
            break;
          case 'clear':
            clearFocus(ctx.cwd, { by: 'seth' });
            break;
          case 'promote':
            if (!text) throw new Error('Usage: /focus promote <id>');
            promote(ctx.cwd, text, { by: 'seth' });
            break;
          case 'next':
            setNext(ctx.cwd, text, { by: 'seth' });
            break;
          default:
            throw new Error('Usage: /focus [set <id> | clear | promote <id> | next <text>]');
        }

        const focus = readFocus(ctx.cwd);
        const title = focus.ticket?.title || focus.state;
        ctx.ui.notify(
          sanitizeFocusText(`${title} · next: ${focus.next?.text || '—'} · ${focus.sideCount} side`),
          'info',
        );
      } catch (error) {
        ctx.ui.notify(sanitizeFocusText(error), 'error');
      } finally {
        refresh(ctx);
      }
    },
  });

  pi.registerTool({
    name: 'focus_update',
    label: 'Update focus next step or file side work',
    description: 'Update the next step on the focused ticket, or file a side ticket and return its id.',
    promptSnippet: 'Keep the focused ticket’s next step current with next (one short line).',
    promptGuidelines: [
      'File tangential work as side with focus_update instead of doing it.',
      'Never reorder tasks or change focus; only Seth promotes.',
    ],
    parameters: Type.Object({
      action: Type.Union([Type.Literal('next'), Type.Literal('side')]),
      text: Type.String(),
      description: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, ctx) {
      // Enforce Seth's decision here too, even if a caller bypasses schema validation.
      if (params.action !== 'next' && params.action !== 'side') throw new Error(ONLY_SETH);

      try {
        if (params.action === 'next') {
          setNext(ctx.cwd, params.text, { by: 'agent', expect: turnFocus });

          return { content: [{ type: 'text', text: 'Next step updated.' }], details: {} };
        }

        const id = fileSide(ctx.cwd, params.text, { description: params.description, expect: turnFocus });

        return { content: [{ type: 'text', text: id }], details: {} };
      } finally {
        refresh(ctx);
      }
    },
  });

  // A guardrail against mistakes, not a security boundary: a raw shell can still write files.
  // Agents edit tickets through tk and focus_update, never by editing the store directly.
  pi.on('tool_call', (event, ctx) => {
    if (event.toolName === 'bash' || event.toolName === 'interactive_shell') {
      const { command } = event.input;

      if (!Value.Check(Type.String(), command)) return;
      const unquoted = command.replace(/['"]/gu, '');

      if (
        command.includes('.focus.json') ||
        /(?:^|[\s;&|()])(?:[^\s;&|()]*\/)?(?:rwt\s+(?:[^\s;&|()]*\/)?)?focus\s+(?:set|clear|promote)(?=$|[\s;&|()])/u.test(
          unquoted,
        )
      ) {
        return { block: true, reason: GUARD_REASON };
      }
    }

    if (event.toolName !== 'edit' && event.toolName !== 'write') return;
    const { path } = event.input;

    if (!Value.Check(Type.String(), path)) return;

    try {
      // Match Pi edit/write's @file, file:// and Unicode-space normalization.
      const local = path.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/gu, ' ').replace(/^@/u, '');

      const expanded = local.startsWith('file://')
        ? fileURLToPath(local)
        : local === '~'
          ? homedir()
          : local.startsWith('~/')
            ? resolve(homedir(), local.slice(2))
            : resolve(ctx.cwd, local);

      const target = realPath(expanded);
      const dir = ticketsDir(ctx.cwd);
      const store = dir ? realPath(dir) : undefined;

      if (
        basename(expanded) === '.focus.json' ||
        basename(target) === '.focus.json' ||
        (store && (target === store || target.startsWith(store + sep)))
      ) {
        return { block: true, reason: GUARD_REASON };
      }
    } catch {
      return { block: true, reason: `Cannot verify the tickets path. ${GUARD_REASON}` };
    }
  });
}
