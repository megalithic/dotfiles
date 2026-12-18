/**
 * Custom footer that removes cost/subscription info from the default footer
 * and uses starship prompt instead of plain cwd.
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { execFile as execFileCb } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

function formatTokens(count: number): string {
  if (count < 1000) return count.toString();

  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;

  if (count < 1000000) return `${Math.round(count / 1000)}k`;

  if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;

  return `${Math.round(count / 1000000)}M`;
}

function formatCost(cost: number): string {
  if (cost < 0.01) return '<$0.01';

  return `$${cost.toFixed(2)}`;
}

function rightAlign(left: string, right: string, width: number, minPad = 2): string {
  const leftW = visibleWidth(left);
  const rightW = visibleWidth(right);

  if (leftW + minPad + rightW <= width) {
    return left + ' '.repeat(width - leftW - rightW) + right;
  }

  const available = width - leftW - minPad;

  if (available > 3) {
    const truncRight = truncateToWidth(right, available);
    const truncRightW = visibleWidth(truncRight);

    return left + ' '.repeat(width - leftW - truncRightW) + truncRight;
  }

  return left;
}

function getCwdDisplay(cwd: string): string {
  const home = process.env.HOME || process.env.USERPROFILE;

  if (home && cwd.startsWith(home)) {
    return `~${cwd.slice(home.length)}`;
  }

  return cwd;
}

function sanitizeStatusText(text: string): string {
  return text
    .replace(/[\r\n\t]/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
}

interface MultiPassFooterStatus {
  preset?: string;
  activeProvider?: string;
  currentPool?: string;
  startingPool?: string;
  model?: string;
}

function parseMultiPassStatus(status: string): MultiPassFooterStatus {
  const parsed: MultiPassFooterStatus = {};
  const clean = sanitizeStatusText(status);

  if (!clean) return parsed;

  const presetMatch = clean.match(/(?:^|\|)\s*preset:([^|\s]+)/);

  if (presetMatch?.[1]) parsed.preset = presetMatch[1];

  const poolMatch = clean.match(/(?:^|\|)\s*pool:([^|\s]+)/);

  if (poolMatch?.[1]) parsed.currentPool = poolMatch[1];

  const startMatch = clean.match(/(?:^|\|)\s*start:([^|\s]+)/);

  if (startMatch?.[1]) parsed.startingPool = startMatch[1];

  const activeMatch = clean.match(/active\s+([^|()\s]+)\s*\(([^)]+)\)/);

  if (activeMatch?.[1]) parsed.activeProvider = activeMatch[1];

  if (activeMatch?.[2]) parsed.model = activeMatch[2];

  return parsed;
}

const pinvimStatusSchema = Type.Object({
  status: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
});

function formatPinvimStatus(text: string, theme: { fg(name: string, text: string): string }): string | undefined {
  const clean = sanitizeStatusText(text);

  if (!clean.startsWith('pinvim.v1:')) return undefined;

  try {
    const parsed = JSON.parse(clean.slice('pinvim.v1:'.length));

    if (!Value.Check(pinvimStatusSchema, parsed)) return undefined;
    const label = sanitizeStatusText(parsed.label || '');

    if (!label) return undefined;

    const color = parsed.status === 'connected' ? 'success' : parsed.status === 'repaired' ? 'warning' : 'error';

    return `${theme.fg(color, '')} ${label}`;
  } catch {
    return undefined;
  }
}

// Nerd Font md-tsunami, the closest glyph to the Tidewave logo.
const TIDEWAVE_ICON = '\u{F1A81}';

const pidewaveStatusSchema = Type.Object({
  url: Type.String(),
  boundHere: Type.Boolean(),
  connected: Type.Optional(Type.Boolean()),
});

function formatPidewaveStatus(text: string, theme: { fg(name: string, text: string): string }): string | undefined {
  try {
    const status = JSON.parse(text);

    if (!Value.Check(pidewaveStatusSchema, status)) return undefined;

    const url = new URL(status.url);

    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined;

    // Hidden unless Tidewave MCP is live; blue (Tidewave favicon #51ade5) once pidewave is bound to this Pi.
    if (!status.connected) return undefined;

    const label = `${TIDEWAVE_ICON} ${url.port || (url.protocol === 'https:' ? '443' : '80')}`;

    return status.boundHere ? `\x1b[38;2;81;173;229m${label}\x1b[39m` : theme.fg('dim', label);
  } catch {
    return undefined;
  }
}

async function fetchStarship(cwd: string): Promise<string> {
  try {
    const { stdout: raw } = await execFile('starship', ['prompt', '--status=0', '--cmd-duration=0', '--jobs=0'], {
      cwd,
      timeout: 500,
      env: { ...process.env, TERM_PROGRAM: 'ghostty' },
    });

    const cleaned = raw
      .split('\u001b')
      .map((segment, index) => {
        if (index === 0) return segment;

        const command = segment.match(/^\[[0-9]*[JKHG]/);

        return command ? segment.slice(command[0].length) : `\u001b${segment}`;
      })
      .join('');

    const line = cleaned.split('\n').find((l) => visibleWidth(l) > 2) ?? '';

    return line.replace(/^\s+/, '').replace(/\s+$/, '');
  } catch {
    return '';
  }
}

// The worktree's PR from `rwt pr` (one lookup shared with rwt status and
// Ultimate): #nnn in its state colour, nothing when the branch has none.
const PR_COLOURS = {
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  merged: '\x1b[35m',
  closed: '\x1b[2m',
};

const rwtPrSchema = Type.Object({
  pr: Type.Union([
    Type.Null(),
    Type.Object({
      number: Type.Number(),
      colour: Type.Union([
        Type.Literal('yellow'),
        Type.Literal('blue'),
        Type.Literal('green'),
        Type.Literal('red'),
        Type.Literal('merged'),
        Type.Literal('closed'),
      ]),
      stale: Type.Boolean(),
    }),
  ]),
});

async function fetchPr(cwd: string, refresh = false): Promise<string> {
  // rwt reads a missing path as a branch name; a footer cwd that is gone has no PR.
  if (!existsSync(cwd)) return '';

  try {
    const { stdout } = await execFile(`${process.env.HOME}/bin/rwt`, ['pr', cwd, ...(refresh ? ['--refresh'] : [])], {
      timeout: 5000,
    });

    const parsed: unknown = JSON.parse(stdout);

    if (!Value.Check(rwtPrSchema, parsed) || !parsed.pr) return '';

    const { pr } = parsed;
    const label = `${PR_COLOURS[pr.colour]}#${pr.number}\x1b[0m`;

    return pr.stale ? `\x1b[2m${label}` : label;
  } catch {
    return '';
  }
}

interface TokenCache {
  totalCost: number;
  entryCount: number;
}

export default function (pi: ExtensionAPI) {
  pi.on('session_start', (_event, ctx) => {
    let cachedStarship = '';
    let cachedPr = '';

    const tokenCache: TokenCache = {
      totalCost: 0,
      entryCount: 0,
    };

    ctx.ui.setFooter((tui, theme, footerData) => {
      // Pre-fetch starship asynchronously, re-render when ready
      fetchStarship(ctx.cwd).then((val) => {
        cachedStarship = val;
        tui.requestRender();
      });

      const refreshPr = async (refresh = false) => {
        const pr = await fetchPr(ctx.cwd, refresh);

        if (pr === cachedPr) return;

        cachedPr = pr;
        tui.requestRender();
      };

      void refreshPr();

      const prTimer = setInterval(() => void refreshPr(), 120_000);

      const unsubBranch = footerData.onBranchChange(async () => {
        cachedStarship = await fetchStarship(ctx.cwd);
        tui.requestRender();
        void refreshPr(true);
      });

      const unsub = () => {
        clearInterval(prTimer);
        unsubBranch();
        offStart?.();
        offEnd?.();
      };

      const vcsTools = new Set(['bash', 'edit', 'write']);
      // A push or a gh pr command may have opened or changed the PR.
      const prCalls = new Set<string>();

      const offStart = pi.on('tool_execution_start', (event) => {
        const command = String(event.args?.command ?? '');

        if (event.toolName.toLowerCase() === 'bash' && /\bgit\s+push\b|\bgh\s+pr\b/.test(command)) {
          prCalls.add(event.toolCallId);
        }
      });

      const offEnd = pi.on('tool_execution_end', async (event) => {
        if (prCalls.delete(event.toolCallId)) void refreshPr(true);

        if (vcsTools.has(event.toolName.toLowerCase())) {
          cachedStarship = await fetchStarship(ctx.cwd);
          tui.requestRender();
        }
      });

      return {
        dispose: unsub,
        invalidate() {},
        render(width: number): string[] {
          // Line 1: starship prompt (cached) with jj info + session name right-aligned
          const starship = cachedStarship || theme.fg('dim', getCwdDisplay(ctx.cwd));

          const sessionName = ctx.sessionManager.getSessionName();
          const rightParts = [cachedPr, sessionName ? theme.fg('dim', sessionName) : ''].filter(Boolean).join(' ');

          const line1 = rightParts ? rightAlign(starship, rightParts, width) : truncateToWidth(starship, width);

          // Token totals (cached, only recompute when entry count changes)
          const entries = ctx.sessionManager.getEntries();

          if (entries.length !== tokenCache.entryCount) {
            let cost = 0;

            for (const entry of entries) {
              if (entry.type === 'message' && entry.message.role === 'assistant') {
                const m = entry.message;
                cost += m.usage.cost?.total ?? 0;
              }
            }

            tokenCache.totalCost = cost;
            tokenCache.entryCount = entries.length;
          }

          // Line 2 left: token stats + context usage
          const contextUsage = ctx.getContextUsage();
          const contextPct = contextUsage?.percent ?? 0;
          const contextWindow = contextUsage?.contextWindow ?? 0;

          const statsParts: string[] = [];

          // Display session cost (pre-calculated by pi-ai)
          if (tokenCache.totalCost > 0) {
            statsParts.push(theme.fg('muted', formatCost(tokenCache.totalCost)));
          }

          // Context: used/total (pct%)
          const usedTokens = contextUsage?.tokens != null ? formatTokens(contextUsage.tokens) : '?';

          const contextDisplay = `${usedTokens}/${formatTokens(contextWindow)} (${contextPct.toFixed(1)}%)`;

          const contextColor = contextPct > 75 ? 'error' : contextPct > 50 ? 'warning' : 'success';

          statsParts.push(theme.fg(contextColor, contextDisplay));

          let statsLeft = statsParts.join(' ');

          if (visibleWidth(statsLeft) > width) {
            statsLeft = truncateToWidth(statsLeft, width, '...');
          }

          const extensionStatuses = footerData.getExtensionStatuses();

          const multiPass = parseMultiPassStatus(extensionStatuses.get('multi-pass') || '');

          // Line 2 right: compact multi-pass routing status.
          // @lat: [[pi-coding-agent#Runtime settings]]
          // Shape: ({preset}){provider-or-failover-pool}/{model}/thinking_level
          const sep = theme.fg('dim', '/');

          const activeProvider = multiPass.activeProvider || ctx.model?.provider || '';

          const currentPool = multiPass.currentPool || activeProvider;
          const startingPool = multiPass.startingPool || currentPool;
          const activeModel = multiPass.model || ctx.model?.id || 'no-model';

          const poolChanged = currentPool.length > 0 && startingPool.length > 0 && currentPool !== startingPool;

          const displayProvider = poolChanged ? currentPool : activeProvider;

          const providerPart = displayProvider
            ? poolChanged
              ? theme.fg('success', theme.bold(displayProvider))
              : displayProvider
            : '';

          const modelPart = theme.fg('accent', activeModel);
          const thinkingLevel = pi.getThinkingLevel() || 'off';

          const thinkingPart = ctx.model?.reasoning ? sep + theme.fg('dim', thinkingLevel) : '';

          const presetPart = multiPass.preset ? theme.fg('dim', `(${multiPass.preset}) `) : '';

          const poolModelPart = providerPart ? providerPart + sep + modelPart : modelPart;

          // The focus title outranks the long model name: keep room for about 24 columns of it.
          const focusText = extensionStatuses.get('focus') || '';
          const focusReserve = focusText ? 27 : 0;
          const availableForRight = width - visibleWidth(statsLeft) - 2 - focusReserve;

          const candidates = [
            presetPart + poolModelPart + thinkingPart,
            poolModelPart + thinkingPart,
            modelPart + thinkingPart,
            modelPart,
          ].filter((candidate) => visibleWidth(candidate) > 0);

          let rightSide = modelPart;

          for (const candidate of candidates) {
            if (visibleWidth(candidate) <= availableForRight) {
              rightSide = candidate;
              break;
            }
          }

          // Merge remaining extension statuses into stats line.
          // Multi-pass owns the right side. Caveman never belongs in the footer.
          if (extensionStatuses.size > 0) {
            const excludedKeys = new Set<string>(['multi-pass', 'caveman', 'focus']);
            const statusWidth = width - visibleWidth(rightSide) - 2;
            const focusBudget = Math.min(56, statusWidth - visibleWidth(statsLeft) - 3);
            // focus.ts publishes finished, themed text; only fit it to the room left.
            const focus = focusText && focusBudget >= 6 ? truncateToWidth(focusText, focusBudget, '…') : '';

            if (focus) statsLeft += theme.fg('dim', ' │ ') + focus;

            const statusParts = Array.from(extensionStatuses.entries())
              // Focus already leads; pidewave comes before the remaining statuses.
              .sort(([a], [b]) => Number(b === 'pidewave') - Number(a === 'pidewave') || a.localeCompare(b))
              .filter(([key]) => !excludedKeys.has(key))
              .map(([key, text]) => {
                if (key === 'pidewave') {
                  return formatPidewaveStatus(text, theme) || '';
                }

                if (key === 'pinvim') {
                  return formatPinvimStatus(text, theme) || '';
                }

                const clean = sanitizeStatusText(text);

                if (!clean || /caveman/i.test(clean)) return '';

                return theme.fg('dim', clean);
              })
              .filter((text) => text.length > 0);

            if (statusParts.length > 0) {
              const room = statusWidth - visibleWidth(statsLeft) - 3;

              if (room > 3) {
                const extStatus = statusParts.join(theme.fg('dim', ' │ '));
                statsLeft += theme.fg('dim', ' │ ') + truncateToWidth(extStatus, room, '…');
              }
            }
          }

          return [truncateToWidth(line1, width), rightAlign(statsLeft, rightSide, width)];
        },
      };
    });
  });
}
