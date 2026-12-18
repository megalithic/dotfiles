import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import focusExtension, { formatFocusStatus } from '../agent/extensions/focus.ts';
import { clearFocus, setFocus } from '../agent/lib/focus.mjs';

type Handler = (event: any, ctx: ExtensionContext) => any;

const originalDir = process.env.TICKETS_DIR;

const originalTk = process.env.FOCUS_TK;

let root: string;

let cwd: string;

let store: string;

let ctx: ExtensionContext;

let tool: ToolDefinition;

let command: (args: string, ctx: ExtensionContext) => Promise<void>;

let handlers: Map<string, Handler>;

let statuses: (string | undefined)[];

// SAFETY: focus.ts only calls theme.fg on the context theme.
const plainTheme = { fg: (_name: string, text: string) => text } as ExtensionContext['ui']['theme'];

let notices: { text: string; level: string }[];

function ticket(id: string, title: string, tags = '') {
  writeFileSync(
    join(store, `${id}.md`),
    `---\nid: ${id}\nstatus: open\npriority: 2\ncreated: 2026-01-01T00:00:00Z\ntags: [${tags}]\n---\n# ${title}\n`,
  );
}

function snapshot() {
  return Object.fromEntries(
    readdirSync(store)
      .sort()
      .map((name) => [name, readFileSync(join(store, name)).toString('hex')]),
  );
}

function focusData() {
  return JSON.parse(readFileSync(join(store, '.focus.json'), 'utf8'));
}

const fire = (name: string) => handlers.get(name)?.({}, ctx);

const guard = (toolName: string, input: Record<string, string>) => handlers.get('tool_call')!({ toolName, input }, ctx);

const update = (action: string, text = 'Check the sample step', description?: string) =>
  tool.execute('call-1', { action, text, description }, undefined, undefined, ctx);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-focus-')));
  cwd = join(root, 'repo');
  store = join(root, 'tickets');
  mkdirSync(cwd);
  mkdirSync(store);
  process.env.TICKETS_DIR = store;
  process.env.FOCUS_TK = resolve(import.meta.dir, '../../../bin/tk');
  ticket('sa-main', 'Improve the sample workflow');
  ticket('sa-other', 'Review the sample config', 'side');
  setFocus(cwd, 'sa-main', { by: 'seth' });
  handlers = new Map();
  statuses = [];
  notices = [];
  // SAFETY: focus only reads cwd and these UI members (setStatus, notify, theme.fg) from its context.
  ctx = {
    cwd,
    ui: {
      setStatus: (key: string, text: string | undefined) => {
        expect(key).toBe('focus');
        statuses.push(text);
      },
      notify: (text: string, level = 'info') => notices.push({ text, level }),
      theme: plainTheme,
    },
  } as ExtensionContext;

  // SAFETY: this fake captures exactly the hooks, tool and command registered by focus.
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerTool: (definition: ToolDefinition) => {
      tool = definition;
    },
    registerCommand: (name: string, definition: { handler: typeof command }) => {
      expect(name).toBe('focus');
      command = definition.handler;
    },
  } as ExtensionAPI;

  focusExtension(pi);
  fire('agent_start');
});

afterEach(() => {
  fire('session_shutdown');

  if (originalDir === undefined) delete process.env.TICKETS_DIR;
  else process.env.TICKETS_DIR = originalDir;

  if (originalTk === undefined) delete process.env.FOCUS_TK;
  else process.env.FOCUS_TK = originalTk;
  rmSync(root, { recursive: true });
});

test('tool next records agent authorship and publishes focus without repeated renders', async () => {
  fire('session_start');
  expect(statuses).toHaveLength(1);
  expect(statuses[0]).toBe('󰓾 Improve the sample workflow · 1 side');
  await update('next');
  expect(focusData().next).toMatchObject({ text: 'Check the sample step', by: 'agent' });
  fire('agent_end');
  expect(statuses).toHaveLength(1);
  ticket('sa-new', 'Check the sample fixture', 'side');
  fire('agent_end');
  expect(statuses).toHaveLength(2);
  expect(statuses[1]).toBe('󰓾 Improve the sample workflow · 2 side');
});

test('tool side creates a real side-tagged ticket with description and returns its id', async () => {
  const result = await update('side', 'Check the sample test', 'Sample description');
  const content = result.content[0];

  if (content.type !== 'text') throw new Error('Expected a ticket id');
  const source = readFileSync(join(store, `${content.text}.md`), 'utf8');
  expect(source).toContain('tags: [side]');
  expect(source).toContain('parent: sa-main');
  expect(source).toContain('# Check the sample test');
  expect(source).toContain('Sample description');
  expect(statuses.at(-1)).toContain('· 2 side');
});

test('tool keeps the turn-start focus and refuses next and side after a switch or clear without writes', async () => {
  for (const change of [
    () => setFocus(cwd, 'sa-other'),
    () => clearFocus(cwd),
    () => {
      const selectedAt = focusData().set_at;
      clearFocus(cwd);
      // Select a distinct generation deterministically, without a timing-dependent sleep.
      const originalNow = process.env.FOCUS_NOW;
      process.env.FOCUS_NOW = new Date(Date.parse(selectedAt) + 1).toISOString();

      try {
        setFocus(cwd, 'sa-main');
      } finally {
        if (originalNow === undefined) delete process.env.FOCUS_NOW;
        else process.env.FOCUS_NOW = originalNow;
      }
    },
  ]) {
    setFocus(cwd, 'sa-main');
    fire('agent_start');
    change();
    const before = snapshot();

    for (const action of ['next', 'side']) {
      await expect(update(action)).rejects.toThrow(/focus changed to .* since this turn started; not written/u);
      expect(snapshot()).toEqual(before);
    }
  }
});

test('no-focus turn refuses next and only files side while no focus has appeared', async () => {
  clearFocus(cwd);
  fire('agent_start');
  const before = snapshot();
  await expect(update('next')).rejects.toThrow('no focus');
  expect(snapshot()).toEqual(before);
  const result = await update('side');
  const content = result.content[0];

  if (content.type !== 'text') throw new Error('Expected a ticket id');
  expect(readFileSync(join(store, `${content.text}.md`), 'utf8')).not.toContain('parent:');
  setFocus(cwd, 'sa-main');
  const selected = snapshot();
  await expect(update('side')).rejects.toThrow('focus changed');
  expect(snapshot()).toEqual(selected);
});

test('forged tool actions are refused in code without changing focus, ticket bytes or file set', async () => {
  const before = snapshot();

  for (const action of ['set', 'promote', 'clear', 'priority', 'rank']) {
    await expect(update(action, 'sa-other')).rejects.toThrow(
      'Only Seth changes the focus, task order and promotions, with rwt focus or /focus.',
    );
    expect(snapshot()).toEqual(before);
  }
});

test('guard blocks shell focus mutations and any focus-file mention for both shell tools', () => {
  for (const toolName of ['bash', 'interactive_shell']) {
    for (const command of [
      'rwt focus set x',
      '~/bin/focus promote x',
      'bin/focus clear',
      'focus set x',
      '/tmp/bin/rwt focus clear',
      '"/tmp/bin/focus" promote x',
      'echo ok; rwt focus set x',
      `echo {} > ${store}/.focus.json`,
    ]) {
      expect(guard(toolName, { command })).toMatchObject({ block: true });
      expect(guard(toolName, { command }).reason).toContain('focus_update');
    }
  }
});

test('guard blocks direct edits and writes to focus files and the resolved tickets store', () => {
  for (const toolName of ['edit', 'write']) {
    for (const path of [
      '.focus.json',
      join(store, '.focus.json'),
      join(store, 'sa-main.md'),
      '../tickets/new.md',
      '@../tickets/new.md',
      `file://${store}/sa-main.md`,
    ]) {
      expect(guard(toolName, { path })).toMatchObject({ block: true });
    }
  }

  symlinkSync(store, join(cwd, 'linked-tickets'));
  symlinkSync(join(store, 'sa-main.md'), join(cwd, 'linked-ticket.md'));

  for (const path of [
    'linked-tickets/sa-main.md',
    'linked-tickets/new.md',
    'linked-tickets/new/sub.md',
    'linked-ticket.md',
  ]) {
    expect(guard('write', { path })).toMatchObject({ block: true });
  }
});

test('guard allows read-only focus, next, side, tk commands and normal repo edits', () => {
  for (const toolName of ['bash', 'interactive_shell']) {
    for (const command of ['rwt focus', 'focus --json', 'focus next "x"', 'focus side "Sample side item"', 'tk ls']) {
      expect(guard(toolName, { command })).toBeUndefined();
    }
  }

  for (const toolName of ['edit', 'write']) {
    expect(guard(toolName, { path: 'src/sample.ts' })).toBeUndefined();
    expect(guard(toolName, { path: '../tickets-other/sample.md' })).toBeUndefined();
  }
});

test('/focus set is Seth-owned; summary, next, promote and clear work and errors are notified', async () => {
  await command('set sa-other', ctx);
  expect(focusData().ticket).toBe('sa-other');
  expect(notices.at(-1)).toEqual({ text: 'Review the sample config · next: — · 1 side', level: 'info' });
  await command('next Write the sample test', ctx);
  expect(focusData().next).toMatchObject({ text: 'Write the sample test', by: 'seth' });
  await command('', ctx);
  expect(notices.at(-1)?.text).toContain('next: Write the sample test');
  await command('promote sa-other', ctx);
  expect(readFileSync(join(store, 'sa-other.md'), 'utf8')).toContain('tags: []');
  await command('clear', ctx);
  expect(readdirSync(store)).not.toContain('.focus.json');
  await command('set missing-ticket', ctx);
  expect(notices.at(-1)?.level).toBe('error');
  await command('invalid', ctx);
  expect(notices.at(-1)?.text).toContain('Usage: /focus');
  expect(statuses.at(-1)).toBe('󰓾 no focus');
});

const status = (state: string, title = 'Improve the sample workflow', side = 0) =>
  JSON.stringify({ state, title, side });

test('formatter shows active title, optional side count and truncates title before the side count', () => {
  expect(formatFocusStatus(status('active'), plainTheme, 56)).toBe('󰓾 Improve the sample workflow');
  expect(formatFocusStatus(status('active', 'Sample title', 2), plainTheme, 56)).toBe('󰓾 Sample title · 2 side');

  const formatted = formatFocusStatus(
    status('active', 'A sample title that is longer than the available space', 2),
    plainTheme,
    36,
  );

  expect(stripTerminalSequences(formatted)).toBe('󰓾 A sample title that is l… · 2 side');
  expect(visibleWidth(formatted)).toBe(36);
});

test('formatter covers no-focus, closed, missing, absent folder, malformed data and narrow budgets', () => {
  expect(formatFocusStatus(status('no-focus'), plainTheme, 56)).toBe('󰓾 no focus');
  expect(formatFocusStatus(status('closed'), plainTheme, 56)).toBe('󰓾 done · pick next');
  expect(formatFocusStatus(status('missing'), plainTheme, 56)).toBe('󰓾 focus not found');
  expect(formatFocusStatus(status('none-folder'), plainTheme, 56)).toBe('');
  expect(formatFocusStatus('not json', plainTheme, 56)).toBe('');
  expect(formatFocusStatus('{}', plainTheme, 56)).toBe('');
  expect(formatFocusStatus(status('active', 'Sample title', 2), plainTheme, 20)).toBe('󰓾 · 2 side');
  expect(formatFocusStatus(status('active', 'Sample title', 2), plainTheme, 6)).toBe('󰓾');
  expect(formatFocusStatus(status('active'), plainTheme, 10)).toBe('󰓾');

  for (const state of ['active', 'no-focus', 'closed', 'missing']) {
    for (let budget = 0; budget <= 56; budget++) {
      const formatted = formatFocusStatus(status(state, 'A sample title with extra words', 2), plainTheme, budget);
      expect(visibleWidth(formatted)).toBeLessThanOrEqual(budget);

      if (budget < 6) expect(formatted).toBe('');
    }
  }
});

test('formatter colours only the active glyph and side suffix; closed glyph is green', () => {
  const calls: string[][] = [];

  const theme = {
    fg(name: string, text: string) {
      calls.push([name, text]);

      return text;
    },
  };

  formatFocusStatus(status('active', 'Sample title', 1), theme, 56);
  expect(calls).toEqual([
    ['accent', '󰓾'],
    ['dim', ' · 1 side'],
  ]);
  calls.length = 0;
  formatFocusStatus(status('closed'), theme, 56);
  expect(calls).toEqual([
    ['success', '󰓾'],
    ['dim', ' done · pick next'],
  ]);
});

test('formatter and /focus notifications strip disk control bytes; agent next and side store sanitized text', async () => {
  const unsafe = 'Sample\u001b[2J\u001b[H\u009b title';
  const clean = 'Sample[2J[H title';
  ticket('sa-main', unsafe);
  writeFileSync(join(store, '.focus.json'), JSON.stringify({ ...focusData(), next: { text: unsafe } }));
  await command('', ctx);
  expect(notices.at(-1)?.text).toContain(clean);
  // oxlint-disable-next-line no-control-regex -- assert terminal controls are removed
  expect(notices.at(-1)?.text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/u);
  expect(formatFocusStatus(status('active', unsafe), plainTheme, 56)).toBe(`󰓾 ${clean}`);
  await update('next', unsafe);
  expect(focusData().next.text).toBe(clean);
  const result = await update('side', unsafe);
  const content = result.content[0];

  if (content.type !== 'text') throw new Error('Expected a ticket id');
  expect(readFileSync(join(store, `${content.text}.md`), 'utf8')).toContain(`# ${clean}`);
});
