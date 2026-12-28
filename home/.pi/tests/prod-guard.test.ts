import { afterEach, beforeEach, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionContext, ToolCallEventResult } from '@earendil-works/pi-coding-agent';
import prodGuard from '../agent/extensions/prod-guard.ts';

type Json = string | number | boolean | null | undefined | Json[] | { [key: string]: Json };

type Handler = (
  event: { toolName: string; input: Json },
  ctx: { hasUI: boolean; ui: Pick<ExtensionContext['ui'], 'confirm'> },
) => Promise<ToolCallEventResult | void>;

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;

// Harmless stand-ins: the hosts do not exist, and nothing here is executed.
const PROD = 'ssh example-prod-host true';

const PROD_RULE = 'production-ssh-host';

const SAFE = 'ssh example-staging-host true';

let agentDir: string;

let configPath: string;

let handler: Handler;

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), 'pi-prod-guard-'));
  mkdirSync(join(agentDir, 'pi-warden'));
  configPath = join(agentDir, 'pi-warden/config.json');
  copyFileSync(new URL('../agent/pi-warden/config.json', import.meta.url), configPath);
  process.env.PI_CODING_AGENT_DIR = agentDir;

  const pi = {
    on(name: string, callback: Handler) {
      expect(name).toBe('tool_call');
      handler = callback;
    },
  };

  // SAFETY: this extension only registers a tool_call handler using the context fields above.
  prodGuard(pi as ExtensionAPI);
});

afterEach(() => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  rmSync(agentDir, { recursive: true });
});

function call(toolName: string, input: Json, answer: Json = false, hasUI = true) {
  const prompts: string[][] = [];

  const result = handler(
    { toolName, input },
    {
      hasUI,
      ui: {
        confirm: async (title, body) => {
          prompts.push([title, body]);

          // SAFETY: the guard must treat any answer that is not `true` as a no, so tests pass non-booleans.
          return answer as boolean;
        },
      },
    },
  );

  return { result, prompts };
}

// Every tool the sweep found whose input reaches a shell, code, another agent's prompt or typed keys, with the input
// shape that tool declares. `future_tool` stands for a tool no version of this file has seen.
const covered: [string, (command: string) => Json][] = [
  ['bg_run', (command) => ({ command, name: 'job', cwd: '.' })],
  ['monitor', (command) => ({ description: 'watch', command })],
  ['interactive_shell', (command) => ({ command })],
  ['subagent', (task) => ({ task, name: 'helper' })],
  ['btw', (task) => ({ task, fresh: true })],
  ['dispatch', (task) => ({ tasks: [{ task, tools: ['bash'] }] })],
  ['workflow', (script) => ({ action: 'run', script })],
  ['codemode', (code) => ({ code })],
  ['elixir_eval', (code) => ({ code, mode: 'project' })],
  ['evaluate_browser', (expression) => ({ stateId: 's', expression })],
  ['act_ui', (text) => ({ stateId: 's', actions: [{ action: 'typeText', text }] })],
  ['llm_council', (question) => ({ question })],
  ['secondlook', (context) => ({ context })],
  ['tell_pi', (text) => ({ target: 'other', text })],
  ['mcp__executor__run', (code) => ({ code })],
  ['future_tool', (command) => ({ options: { steps: [{ run: command }] } })],
];

for (const [tool, input] of covered) {
  test(`${tool}: a production command asks, naming the rule, the tool and the command; yes allows it`, async () => {
    const { result, prompts } = call(tool, input(PROD), true);

    expect(await result).toBeUndefined();
    expect(prompts).toEqual([[`Allow production access from ${tool}? (${PROD_RULE})`, PROD]]);
  });

  test(`${tool}: a no blocks`, async () => {
    const { result, prompts } = call(tool, input(PROD), false);

    expect((await result)?.block).toBe(true);
    expect((await result)?.reason).toContain('user declined');
    expect(prompts).toHaveLength(1);
  });

  test(`${tool}: without a UI it is blocked and nobody is asked`, async () => {
    const { result, prompts } = call(tool, input(PROD), true, false);

    expect((await result)?.block).toBe(true);
    expect((await result)?.reason).toContain('no UI');
    expect(prompts).toHaveLength(0);
  });

  test(`${tool}: a command that matches no rule passes without asking`, async () => {
    const { result, prompts } = call(tool, input(SAFE), false, false);

    expect(await result).toBeUndefined();
    expect(prompts).toHaveLength(0);
  });
}

// Inputs a tool's schema would not produce must not slip past by not looking like `{ command: string }`.
const malformed: [string, Json][] = [
  ['the command in an unexpected field', { cmd: PROD }],
  ['an extra field beside a harmless command', { command: 'true', extra: PROD }],
  ['the command nested in arrays and objects', { command: [{ run: [PROD] }] }],
  ['the command split into an argv array', { command: ['ssh', 'example-prod-host', 'true'] }],
  ['the command split over fields', { program: 'ssh', args: 'example-prod-host true' }],
  ['the command as an object key', { [PROD]: true }],
  ['a bare string', PROD],
  ['a bare array', [PROD]],
];

for (const [what, input] of malformed) {
  test(`bg_run malformed input, ${what}: blocked on a no`, async () => {
    const { result, prompts } = call('bg_run', input, false);

    expect((await result)?.block).toBe(true);
    expect(prompts).toHaveLength(1);
  });
}

test('input without any text passes', async () => {
  for (const input of [undefined, null, {}, [], { command: null }]) {
    const { result, prompts } = call('bg_run', input, false, false);

    expect(await result).toBeUndefined();
    expect(prompts).toHaveLength(0);
  }
});

test('an answer that is not an explicit yes blocks', async () => {
  for (const answer of [undefined, null, 'yes', 1]) {
    const { result } = call('bg_run', { command: PROD }, answer);

    expect((await result)?.block).toBe(true);
  }
});

test('input too large to check asks, and is blocked without a UI', async () => {
  const command = `echo ${'a'.repeat(60_000)}`;
  const asked = call('bg_run', { command }, false);

  expect((await asked.result)?.block).toBe(true);
  expect(asked.prompts).toHaveLength(1);
  expect(asked.prompts[0][0]).toContain('too large');
  expect(asked.prompts[0][1].length).toBeLessThan(2_100);

  expect((await call('bg_run', { command }, true, false).result)?.block).toBe(true);
  expect(await call('bg_run', { command }, true).result).toBeUndefined();
});

test('a rule anchored to the start of a command still matches a later field', async () => {
  const { result, prompts } = call('bg_run', { name: 'job', command: 'doas true' }, false);

  expect((await result)?.block).toBe(true);
  expect(prompts[0][0]).toContain('seth-doas');
});

test('tools Warden extracts commands from are left to Warden while its config names them', async () => {
  const { result, prompts } = call('bash', { command: PROD }, false, false);

  expect(await result).toBeUndefined();
  expect(prompts).toHaveLength(0);
});

test('a Warden tool its config does not name is checked here', async () => {
  const config = JSON.parse(readFileSync(configPath, 'utf8'));

  config.action.tools = config.action.tools.filter((tool: string) => tool !== 'bash');
  writeFileSync(configPath, JSON.stringify(config));

  const { result, prompts } = call('bash', { command: PROD }, false);

  expect((await result)?.block).toBe(true);
  expect(prompts).toHaveLength(1);
});

test('file tools pass: their input reaches no command', async () => {
  for (const tool of ['read', 'write', 'edit', 'ls', 'grep', 'find']) {
    const { result, prompts } = call(tool, { path: 'notes.md', content: PROD, pattern: PROD }, false, false);

    expect(await result).toBeUndefined();
    expect(prompts).toHaveLength(0);
  }
});

test('unreadable or invalid rules block every checked tool, matching command or not', async () => {
  for (const content of ['not json', '{}', JSON.stringify({ action: { tools: [], commandRules: [] } })]) {
    writeFileSync(configPath, content);

    const { result, prompts } = call('bg_run', { command: SAFE }, true);

    expect((await result)?.block).toBe(true);
    expect(prompts).toHaveLength(0);
  }

  rmSync(configPath);
  expect((await call('bg_run', { command: SAFE }, true).result)?.block).toBe(true);
});
