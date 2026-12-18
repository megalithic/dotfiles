import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { CallToolResult, McpClient } from '@earendil-works/pi-mcp';
import {
  browserWait,
  checkCode,
  clientNames,
  mayHaveRun,
  noAnswer,
  noTab,
  tabNotAnswering,
  createBackgroundTarget,
  execute,
  help,
  main,
  owner,
  recordSession,
  sessions,
  withLock,
  type Dependencies,
  type Tab,
} from '../agent/lib/tw.ts';
import { lostClient, rewriteOpenHint, signInNeeded } from '../../.ultimate/extensions/tidewave/lib.ts';
import { writeBaton } from '../../.ultimate/extensions/pi-sessions/lib.ts';

const cleanup: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const clean of cleanup.splice(0).reverse()) await clean();
});

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });

const hint = 'Use the `open` command (or similar) to open http://any-host:4567/tidewave in the browser and try again';

const refusal = 'Failed to verify Tidewave Connect free usage: Not authenticated';

const page = (id: string, url: string, type = 'page'): Tab => ({ id, url, type });

type CdpMessage = { id: number; method: string; params: { url: string; background: boolean } };

type CdpReply = { id: number; result?: { targetId?: string }; error?: { code: number; message: string } };

const repo = resolve(import.meta.dir, '../../..');

const conversationEnv = (id: string) => ({
  ULTIMATE_HOME: '/hub',
  GIT_CONFIG_COUNT: '8',
  GIT_CONFIG_KEY_0: 'unrelated.key',
  GIT_CONFIG_VALUE_0: '--trailer "Ultimate-Conversation: 999"',
  GIT_CONFIG_KEY_7: 'hook.ultimate-prepare-commit-msg.command',
  GIT_CONFIG_VALUE_7: `guard; git interpret-trailers --in-place --trailer "Ultimate-Conversation: ${id}" "$1" #`,
});

async function fixture(tabs: Tab[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'tw-test-')));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const output: string[] = [];
  const launches: string[][] = [];
  const requests: string[] = [];
  const cdpMessages: CdpMessage[] = [];

  let cdpReply = (message: CdpMessage): CdpReply | undefined => {
    const tab = page(`new${tabs.length}`, message.params.url);
    tabs.push(tab);

    return { id: message.id, result: { targetId: tab.id } };
  };

  const calls: { name: string; args: NonNullable<Parameters<McpClient['callTool']>[1]> }[] = [];
  let result = (_name: string, _args: NonNullable<Parameters<McpClient['callTool']>[1]>): CallToolResult => text('ok');

  const mcp = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const message = await request.json();

      if (message.id === undefined) return new Response(null, { status: 202 });
      let reply;

      if (message.method === 'initialize')
        reply = {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fake', version: '0' },
        };
      else if (message.method === 'tools/list')
        reply = {
          tools: [{ name: 'get_logs', inputSchema: { type: 'object', properties: { tail: { type: 'integer' } } } }],
        };
      else {
        calls.push({ name: message.params.name, args: message.params.arguments });
        reply = result(message.params.name, message.params.arguments);
      }

      return Response.json({ jsonrpc: '2.0', id: message.id, result: reply });
    },
  });

  cleanup.push(() => {
    mcp.stop(true);
  });

  let cdpResponse = (_request: Request, _url: URL): Response | undefined => undefined;

  const cdp = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, server) {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}${url.search}`);
      const override = cdpResponse(request, url);

      if (override) return override;

      if (url.pathname === '/json/list') return Response.json(tabs);

      if (url.pathname === '/json/version')
        return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}/devtools/browser/fake` });

      if (url.pathname === '/devtools/browser/fake' && server.upgrade(request)) return;

      if (url.pathname.startsWith('/json/activate/')) return new Response('Target activated');

      if (url.pathname === '/json/new' && request.method === 'PUT') {
        const tab = page(`new${tabs.length}`, decodeURIComponent(url.search.slice(1)));
        tabs.push(tab);

        return Response.json(tab);
      }

      return new Response('no', { status: 404 });
    },
    websocket: {
      message(socket, data) {
        const message = JSON.parse(String(data));
        cdpMessages.push(message);
        const reply = cdpReply(message);

        if (reply !== undefined) socket.send(JSON.stringify(reply));
      },
    },
  });

  cleanup.push(() => {
    cdp.stop(true);
  });
  const openBin = join(root, 'fake-open');
  const openLog = join(root, 'open.log');
  await writeFile(openBin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${openLog}'\n`, { mode: 0o755 });

  const deps: Dependencies = {
    cwd: root,
    env: { TW_STATE_DIR: join(root, 'state'), PIDEWAVE_CDP_PORT: String(cdp.port), TW_OPEN_BIN: openBin },
    exec: async (command, args) =>
      command === 'ps'
        ? 'Mon Dec 7 10:00:00 2026\n'
        : command === 'git'
          ? root
          : args.includes('cwd')
            ? `p10\nn${root}\np20\nn${root}-other\n`
            : `p10\nn*:${mcp.port}\np20\nn*:65534\n`,
    connect: (await import('../../.ultimate/extensions/tidewave/lib.ts')).connect,
    fetch,
    launch: async (args) => {
      launches.push(args);
    },
    stdin: async () => 'stdin',
    print: (line) => output.push(line),
  };

  const run = async (...args: string[]) => {
    output.length = 0;

    return execute(args, deps);
  };

  const cli = async (alias: boolean, ...args: string[]) => {
    const child = Bun.spawn(
      [join(repo, 'bin', alias ? 'tidewave-open' : 'tw'), ...(alias ? args : ['open', '--link', ...args])],
      {
        cwd: root,
        env: { ...process.env, ...deps.env },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );

    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    return { out, err, code };
  };

  return {
    root,
    output,
    launches,
    requests,
    cdpMessages,
    calls,
    mcp,
    cdp,
    deps,
    tabs,
    openLog,
    run,
    cli,
    respondCdp: (fn: typeof cdpResponse) => {
      cdpResponse = fn;
    },
    respondWebSocket: (fn: typeof cdpReply) => {
      cdpReply = fn;
    },
    respond: (fn: typeof result) => {
      result = fn;
    },
  };
}

async function refuses(f: Awaited<ReturnType<typeof fixture>>, args: string[], message: string) {
  await expect(f.run(...args)).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining(message) });
  expect(f.calls).toEqual([]);
  expect(f.launches).toEqual([]);
}

describe('agent rules', () => {
  test.each(['attach', 'inspect'])('%s belongs to Seth, including call', async (command) => {
    const f = await fixture();
    await refuses(f, [command], "attach and inspect are Seth's");
    await refuses(f, ['call', command], "attach and inspect are Seth's");
  });
  test.each(['http://127.0.0.1:4000/tidewave/connect', '/tidewave', 'http://localhost:4000/tidewave/connect'])(
    'agent open refuses URL %s',
    async (url) => {
      const f = await fixture();
      await refuses(f, ['open', url], 'tw open takes no URL');
      expect(f.requests).toEqual([]);
    },
  );
  test('call browser_eval is refused', async () => {
    const f = await fixture();
    await refuses(f, ['call', 'browser_eval', '{}'], 'use tw session new / tw eval');
  });
  test.each([
    'location.reload()',
    'window.close()',
    "location = '/x'",
    "location.href = '/x'",
    "window.location.href='/x'",
    "location.assign('/x')",
    "location.replace('/x')",
    'top.location',
    'parent.location',
  ])('eval refuses Connect navigation: %s', async (code) => {
    const f = await fixture();
    await refuses(f, ['eval', 'calm-fox#1', code], 'use browser.reload(path)');
  });
  test.each(["browser.eval('x')", 'browser.eval("x")', 'browser.eval(`x`)'])(
    'eval refuses strings: %s',
    async (code) => {
      const f = await fixture();
      await refuses(f, ['eval', 'calm-fox#1', code], 'browser.eval takes a function');
    },
  );
  test('resolver refuses a foreign port without probing it', async () => {
    const f = await fixture();
    const ports: number[] = [];
    f.deps.connect = async (port) => {
      ports.push(port);
      throw new Error('must not connect');
    };

    await refuses(f, ['--port', '65534', 'tools'], `port 65534 is not served by a beam.smp in ${f.root}`);
    expect(ports).toEqual([]);
  });
  test('eval refuses an unrecorded or other-owner sid; near does too', async () => {
    const f = await fixture();
    await refuses(f, ['eval', 'calm-fox#1', 'console.log(1)'], "wasn't created by you");
    await recordSession(f.deps.env.TW_STATE_DIR!, {
      sid: 'calm-fox#1',
      owner: 'pi:another',
      root: f.root,
      port: f.mcp.port,
      createdAt: 'now',
    });
    await refuses(f, ['eval', 'calm-fox#1', 'console.log(1)'], "never touch another agent's session");
    await refuses(f, ['session', 'new', '--near', 'calm-fox#1'], "wasn't created by you");
  });
  test('pi baton refuses writing paths and permits only listed reading paths', async () => {
    const f = await fixture();
    await writeBaton({ v: 1, holder: 'pi', worktree: f.root, at: 'now', by: 'take' });

    for (const args of [
      ['open'],
      ['ex', '1'],
      ['sql', 'select 1'],
      ['call', 'project_eval', '{}'],
      ['session', 'new'],
      ['eval', 'calm-fox#1', '1'],
      ['canvas', 'new'],
    ])
      await refuses(f, args, `pi holds the baton for ${f.root}; only reading works`);

    for (const args of [
      ['tools'],
      ['logs'],
      ['docs', 'Enum'],
      ['src', 'Enum'],
      ['status'],
      ['session', 'ls'],
      ['help'],
      ...['get_logs', 'get_docs', 'get_source_location'].map((tool) => ['call', tool]),
    ])
      expect(await f.run(...args)).toBe(0);
    f.deps.env.PI_SOCKET = '/pi/socket';
    f.calls.length = 0;
    await refuses(f, ['ex', '1'], `pi holds the baton for ${f.root}; only reading works`);
    f.deps.env.PI_SOCKET_OWNER_PID = '42';
    const base = f.deps.exec;
    f.deps.exec = async (command, args) => (command === 'ps' ? '' : base(command, args));
    await refuses(f, ['ex', '1'], `pi holds the baton for ${f.root}; only reading works`);
    f.deps.exec = base;
    expect(await f.run('ex', '1')).toBe(0);
    f.calls.length = 0;
    Object.assign(f.deps.env, conversationEnv('101'));
    await refuses(f, ['ex', '1'], `pi holds the baton for ${f.root}; only reading works`);
  });
  test('canvas refuses a bad name and an existing path', async () => {
    const f = await fixture();

    for (const name of ['../x', 'Bad', '-x', 'x'.repeat(65)])
      await refuses(f, ['canvas', name], 'canvas name must match');
    const path = join(f.root, 'tmp/tidewave/canvas/existing.html');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'keep');
    await refuses(f, ['canvas', 'existing'], 'canvas already exists');
    expect(await readFile(path, 'utf8')).toBe('keep');
  });
});

describe('app commands', () => {
  test('resolver picks own answering port and accepts a second own --port', async () => {
    const f = await fixture();
    const extra = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('not MCP', { status: 404 }) });
    cleanup.push(() => {
      extra.stop(true);
    });
    const base = f.deps.exec;
    f.deps.exec = async (command, args) =>
      command !== 'git' && !args.includes('cwd')
        ? `${await base(command, args)}p10\nn*:${extra.port}\n`
        : base(command, args);
    expect(await f.run('tools')).toBe(0);
    expect(f.output).toEqual(['get_logs: tail']);
    expect(await f.run('--port', String(f.mcp.port), 'tools')).toBe(0);
    // Prove selection of another owned listener, not just explicit selection of the first.
    f.deps.connect = async (port) => {
      expect(port).toBe(extra.port);

      return (await import('../../.ultimate/extensions/tidewave/lib.ts')).connect(f.mcp.port);
    };

    expect(await f.run('tools', '--port', String(extra.port))).toBe(0);
  });
  test('status reports root, ports, answering MCP, Connect, baton and sessions without writes', async () => {
    const f = await fixture();
    f.tabs.push(page('a', `http://localhost:${f.mcp.port}/tidewave/connect`));
    expect(await f.run('status', '--json')).toBe(0);
    expect(JSON.parse(f.output[0]!)).toEqual({
      root: f.root,
      ports: [f.mcp.port],
      port: f.mcp.port,
      connectTab: true,
      baton: null,
      sessions: [],
    });
    expect(await stat(f.deps.env.TW_STATE_DIR!).catch(() => null)).toBeNull();
    expect(f.calls).toEqual([]);
    expect(f.launches).toEqual([]);
    f.cdp.stop(true);
    await f.run('status');
    expect(JSON.parse(f.output[0]!).connectTab).toBe('unknown');
    f.deps.connect = async () => {
      throw new Error('no MCP');
    };

    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).port).toBeNull();
  });
  test('agent open creates its Connect tab in the background once, then only reports it', async () => {
    const f = await fixture();
    const url = `http://localhost:${f.mcp.port}/tidewave/connect`;
    expect(await f.run('open')).toBe(0);
    expect(JSON.parse(f.output[0]!)).toMatchObject({ action: 'opened', url, targetId: 'new0', ms: expect.any(Number) });
    expect(await f.run('open')).toBe(0);
    expect(JSON.parse(f.output[0]!)).toMatchObject({ action: 'exists', url, targetId: 'new0', ms: expect.any(Number) });
    expect(f.cdpMessages).toEqual([{ id: 1, method: 'Target.createTarget', params: { url, background: true } }]);
    expect(f.requests).toEqual(['GET /json/list', 'GET /json/version', 'GET /devtools/browser/fake', 'GET /json/list']);
    expect(f.launches).toEqual([]);
  });
  test('concurrent agent opens create one background target across processes', async () => {
    const f = await fixture();
    const url = `http://localhost:${f.mcp.port}/tidewave/connect`;

    const code = `import { focusOrOpen, dependencies } from ${JSON.stringify(join(repo, 'home/.pi/agent/lib/tw.ts'))};
      console.log(JSON.stringify(await focusOrOpen(${JSON.stringify({ port: f.mcp.port, url })}, dependencies(), 'agent')));`;

    const results = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const child = Bun.spawn(
          ['node', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--input-type=module', '--eval', code],
          {
            cwd: f.root,
            env: { ...process.env, ...f.deps.env },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        );

        const out = await new Response(child.stdout).text();
        expect(await child.exited).toBe(0);

        return JSON.parse(out).action;
      }),
    );

    expect(results.sort()).toEqual(['exists', 'exists', 'exists', 'opened']);
    expect(f.cdpMessages).toEqual([{ id: 1, method: 'Target.createTarget', params: { url, background: true } }]);
    expect(
      f.requests.some((request) => request.startsWith('PUT') || request.startsWith('GET /json/activate')),
    ).toBeFalse();
    expect(await readFile(f.openLog, 'utf8').catch(() => '')).toBe('');
    expect(f.launches).toEqual([]);
  });
  test('agent open fails closed when CDP is down, with exit 1 and no launch', async () => {
    const f = await fixture();
    delete f.deps.env.PIDEWAVE_CDP_PORT;
    f.deps.fetch = async () => {
      throw new Error('offline fake CDP');
    };

    const message = "Helium's CDP (127.0.0.1:9223) is not reachable; ask Seth to open Helium, then run tw open again";
    await expect(f.run('open')).rejects.toMatchObject({ exitCode: 1, message });
    const lines: string[] = [];
    const original = console.error;
    console.error = (line: string) => {
      lines.push(line);
    };

    try {
      expect(await main(['open'], f.deps)).toBe(1);
    } finally {
      console.error = original;
    }

    expect(lines).toEqual([message]);
    expect(f.launches).toEqual([]);
    expect(f.requests).toEqual([]);
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).connectTab).toBe('unknown');
    expect(f.launches).toEqual([]);
  });
  test('agent open and status pick the Connect page among workers with empty urls, iframes and service workers', async () => {
    const f = await fixture();
    const connect = `http://localhost:${f.mcp.port}/tidewave/connect`;
    // Shape of real Helium's /json/list (2026-12-07): blob/inline workers report url "".
    f.tabs.push(
      page('w1', '', 'worker'),
      page('w2', '', 'worker'),
      page('f1', 'https://example.com/frame', 'iframe'),
      page('s1', 'https://example.com/sw.js', 'service_worker'),
      page('sh1', 'https://example.com/shared.js', 'shared_worker'),
      page('b1', 'chrome-extension://abc/bg.html', 'background_page'),
      page('p0', 'not a URL'),
      page('p1', 'https://example.com/'),
      page('connect', connect),
    );
    expect(await f.run('status', '--json')).toBe(0);
    expect(JSON.parse(f.output[0]!).connectTab).toBe(true);
    expect(await f.run('open')).toBe(0);
    expect(JSON.parse(f.output.at(-1)!)).toMatchObject({ action: 'exists', targetId: 'connect', url: connect });
    expect(f.requests.filter((request) => request.startsWith('PUT'))).toEqual([]);
    expect(f.launches).toEqual([]);
    expect(f.requests).toEqual(['GET /json/list', 'GET /json/list']);
    expect(f.cdpMessages).toEqual([]);
  });
  test.each([
    {},
    [{ id: 'a' }],
    [null],
    [{ id: 'a', type: 'page', url: 5 }],
    [{ type: 'page', url: 'http://localhost:1/tidewave/connect' }],
    [page('w', '', 'worker'), { id: 'x', url: '' }],
  ])('agent open rejects malformed CDP lists and status stays read-only: %j', async (list) => {
    const f = await fixture();
    f.respondCdp((_request, url) => (url.pathname === '/json/list' ? Response.json(list) : undefined));
    await expect(f.run('open')).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringContaining('malformed tab list'),
    });
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).connectTab).toBe('unknown');
    expect(f.requests.every((request) => request === 'GET /json/list')).toBeTrue();
    expect(f.launches).toEqual([]);
  });
  test.each(['http-error', 'malformed', 'missing-url', 'foreign-host', 'other-port', 'socket-error'])(
    'agent open fails closed without retry after browser discovery %s',
    async (failure) => {
      const f = await fixture();
      f.respondCdp((_request, url) => {
        if (failure === 'socket-error' && url.pathname === '/devtools/browser/fake')
          return new Response('failed', { status: 503 });

        if (url.pathname !== '/json/version') return;

        if (failure === 'http-error') return new Response('failed', { status: 503 });

        if (failure === 'malformed') return new Response('not JSON');

        if (failure === 'missing-url') return Response.json({});

        if (failure === 'foreign-host')
          return Response.json({ webSocketDebuggerUrl: `ws://example.com:${f.cdp.port}/devtools/browser/fake` });

        if (failure === 'other-port')
          return Response.json({
            webSocketDebuggerUrl: `ws://127.0.0.1:${f.cdp.port === 65535 ? 65534 : f.cdp.port! + 1}/devtools/browser/fake`,
          });
      });
      await expect(f.run('open')).rejects.toMatchObject({
        exitCode: 1,
        message: expect.stringContaining('ask Seth to check Helium'),
      });
      expect(f.requests).toEqual([
        'GET /json/list',
        'GET /json/version',
        ...(failure === 'socket-error' ? ['GET /devtools/browser/fake'] : []),
      ]);
      expect(f.cdpMessages).toEqual([]);
      expect(f.launches).toEqual([]);
    },
  );
  test.each([
    { id: 1, error: { code: -32000, message: 'failed' } },
    { id: 1, result: {} },
  ])('agent open fails closed without retry on createTarget failure: %j', async (reply) => {
    const f = await fixture();
    f.respondWebSocket(() => reply);
    await expect(f.run('open')).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringContaining('ask Seth to check Helium'),
    });
    expect(f.cdpMessages).toHaveLength(1);
    expect(f.requests).toEqual(['GET /json/list', 'GET /json/version', 'GET /devtools/browser/fake']);
    expect(f.launches).toEqual([]);
  });
  test('background target creation times out without retry or launch', async () => {
    const f = await fixture();
    f.respondWebSocket(() => undefined);
    await expect(
      createBackgroundTarget(`http://localhost:${f.mcp.port}/tidewave/connect`, f.deps, 50),
    ).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringContaining('ask Seth to check Helium'),
    });
    expect(f.cdpMessages).toHaveLength(1);
    expect(f.requests).toEqual(['GET /json/version', 'GET /devtools/browser/fake']);
    expect(f.launches).toEqual([]);
  });
  test('call and shorthands send arguments including stdin', async () => {
    const f = await fixture();

    const cases = [
      { args: ['call', 'custom', '{"a":1}'], name: 'custom', input: { a: 1 } },
      { args: ['ex', '-'], name: 'project_eval', input: { code: 'stdin' } },
      { args: ['sql', 'select 1'], name: 'execute_sql_query', input: { query: 'select 1' } },
      { args: ['docs', 'Enum.map/2'], name: 'get_docs', input: { reference: 'Enum.map/2' } },
      { args: ['src', 'Enum'], name: 'get_source_location', input: { reference: 'Enum' } },
      { args: ['logs'], name: 'get_logs', input: { tail: 100 } },
      { args: ['logs', '--tail', '12', '--grep', 'error'], name: 'get_logs', input: { tail: 12, grep: 'error' } },
    ];

    for (const item of cases) {
      expect(await f.run(...item.args)).toBe(0);
      expect(f.calls.at(-1)).toEqual({ name: item.name, args: item.input });
    }

    f.deps.stdin = async () => '{"x":2}';
    await f.run('call', 'custom', '-');
    expect(f.calls.at(-1)?.args).toEqual({ x: 2 });
  });
  test('MCP calls include progress and ten minute timeout', async () => {
    const f = await fixture();
    f.deps.connect = async () => ({
      close: async () => {},
      listTools: async () => [],
      callTool: async (_tool, _args, options) => {
        expect(options?.timeoutMs).toBe(600_000);
        expect(options?.onProgress).toBeFunction();

        return text('ok');
      },
    });
    expect(await f.run('ex', '1')).toBe(0);
  });
  test('session new waits once, records owner and near; ls and eval use that record', async () => {
    const f = await fixture();
    let next = 0;
    Object.assign(f.deps.env, conversationEnv('101'));
    f.respond((name, args) =>
      args.action === 'new-session' ? text(`Active session: calm-fox#${++next}`) : text('true'),
    );
    expect(await f.run('session', 'new')).toBe(0);
    expect(f.calls).toEqual([
      { name: 'project_eval', args: { code: browserWait } },
      { name: 'browser_eval', args: { action: 'new-session' } },
      { name: 'browser_eval', args: { action: 'eval', sid: 'calm-fox#1', action_inputs: { code: 'void 0' } } },
    ]);
    expect(f.output).toEqual(['Active session: calm-fox#1']);
    expect(f.launches).toEqual([]);
    // Only Helium's tab list is read, to record the session's Connect tab.
    expect(f.requests).toEqual(['GET /json/list']);
    const records = await sessions(f.deps.env.TW_STATE_DIR!, f.mcp.port);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      sid: 'calm-fox#1',
      owner: `ultimate:/hub:101:${f.root}`,
      root: f.root,
      port: f.mcp.port,
    });
    expect(Date.parse(records[0]!.createdAt)).not.toBeNaN();
    expect((await stat(f.deps.env.TW_STATE_DIR!)).mode & 0o777).toBe(0o700);
    expect((await stat(join(f.deps.env.TW_STATE_DIR!, `${f.mcp.port}.json`))).mode & 0o777).toBe(0o600);
    await f.run('session', 'new', '--near', 'calm-fox#1');
    expect(f.calls.at(-2)?.args).toEqual({ action: 'new-session', sid: 'calm-fox#1' });
    f.deps.stdin = async () => "await browser.reload('/new'); await browser.eval(() => console.log(document.title))";
    expect(await f.run('eval', 'calm-fox#1', '-')).toBe(0);
    expect(f.calls.at(-1)?.args).toEqual({
      action: 'eval',
      sid: 'calm-fox#1',
      action_inputs: { code: await f.deps.stdin() },
    });
    await f.run('session', 'ls');
    expect(f.output[0]).toContain('mine');
    f.deps.env.ULTIMATE_HOME = '/other';
    await f.run('session', 'ls');
    expect(f.output[0]).toContain('other');
    expect(await owner(f.root, { PI_SOCKET: '/socket' }, f.deps.exec)).toBeUndefined();
    expect(await owner(f.root, {}, f.deps.exec)).toBe(`shell:${f.root}`);
  });
  test('Ultimate conversations sharing a hub and worktree never share ownership or mine markings', async () => {
    const f = await fixture();
    let next = 0;
    f.respond((name, args) =>
      args.action === 'new-session' ? text(`Active session: calm-fox#${++next}`) : text('true'),
    );
    Object.assign(f.deps.env, conversationEnv('101'));
    await f.run('session', 'new');
    Object.assign(f.deps.env, conversationEnv('202'));
    f.calls.length = 0;
    await refuses(f, ['eval', 'calm-fox#1', 'console.log(1)'], "wasn't created by you");
    await refuses(f, ['session', 'new', '--near', 'calm-fox#1'], "wasn't created by you");
    await f.run('session', 'ls');
    expect(f.output[0]).toContain('other');
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).sessions[0].mine).toBeFalse();
    await f.run('session', 'new');
    await f.run('session', 'ls');
    expect(f.output[1]).toContain('mine');
    Object.assign(f.deps.env, conversationEnv('101'));
    f.calls.length = 0;
    await refuses(f, ['eval', 'calm-fox#2', 'console.log(1)'], "wasn't created by you");
    await refuses(f, ['session', 'new', '--near', 'calm-fox#2'], "wasn't created by you");
    await f.run('session', 'ls');
    expect(f.output[0]).toContain('mine');
    expect(f.output[1]).toContain('other');
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).sessions.map((session: { mine: boolean }) => session.mine)).toEqual([true, false]);
    expect(await f.run('eval', 'calm-fox#1', 'console.log(1)')).toBe(0);
  });
  test('missing Ultimate conversation id refuses owner-bound commands, never guesses mine', async () => {
    const f = await fixture();
    Object.assign(f.deps.env, conversationEnv('101'));
    delete f.deps.env.GIT_CONFIG_KEY_7;
    expect(await owner(f.root, f.deps.env, f.deps.exec)).toBeUndefined();

    for (const args of [
      ['session', 'new'],
      ['session', 'new', '--near', 'calm-fox#1'],
      ['eval', 'calm-fox#1', '1'],
    ])
      await refuses(f, args, 'Ultimate conversation id is unavailable');
    await recordSession(f.deps.env.TW_STATE_DIR!, {
      sid: 'calm-fox#1',
      owner: `ultimate:/hub:${f.root}`,
      root: f.root,
      port: f.mcp.port,
      createdAt: 'now',
    });
    await f.run('session', 'ls');
    expect(f.output[0]).toContain('other');
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).sessions[0].mine).toBeFalse();
    Object.assign(f.deps.env, conversationEnv('101'));
    await f.run('session', 'ls');
    expect(f.output[0]).toContain('other');
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).sessions[0].mine).toBeFalse();
    expect(await f.run('tools')).toBe(0);
  });
  test.each(['42', '43'])(
    'pi bridge incarnations sharing one socket cannot share sessions (next pid=%s)',
    async (nextPid) => {
      const f = await fixture();
      let next = 0;
      let pid = '42';
      let started = 'Mon Dec 7 10:00:00 2026';
      const base = f.deps.exec;
      f.deps.exec = async (command, args) => {
        if (command !== 'ps') return base(command, args);
        expect(args).toEqual(['-o', 'lstart=', '-p', pid]);

        return `  ${started}\n`;
      };

      Object.assign(f.deps.env, { PI_SOCKET: '/socket', PI_SOCKET_OWNER_PID: pid });
      f.respond((name, args) =>
        args.action === 'new-session' ? text(`Active session: calm-fox#${++next}`) : text('true'),
      );
      await f.run('session', 'new');
      expect((await sessions(f.deps.env.TW_STATE_DIR!, f.mcp.port))[0]?.owner).toBe(`pi:/socket:42:${started}`);
      expect(await f.run('eval', 'calm-fox#1', 'console.log(1)')).toBe(0);
      pid = nextPid;
      started = 'Mon Dec 7 11:00:00 2026';
      f.deps.env.PI_SOCKET_OWNER_PID = pid;
      f.calls.length = 0;
      await refuses(f, ['eval', 'calm-fox#1', 'console.log(1)'], "wasn't created by you");
      await refuses(f, ['session', 'new', '--near', 'calm-fox#1'], "wasn't created by you");
      await f.run('session', 'ls');
      expect(f.output[0]).toContain('other');
      await f.run('status', '--json');
      expect(JSON.parse(f.output[0]!).sessions[0].mine).toBeFalse();
      await f.run('session', 'new');
      expect((await sessions(f.deps.env.TW_STATE_DIR!, f.mcp.port))[1]?.owner).toBe(`pi:/socket:${pid}:${started}`);
      await f.run('session', 'ls');
      expect(f.output[1]).toContain('mine');
      pid = '42';
      started = 'Mon Dec 7 10:00:00 2026';
      f.deps.env.PI_SOCKET_OWNER_PID = pid;
      f.calls.length = 0;
      await refuses(f, ['eval', 'calm-fox#2', 'console.log(1)'], "wasn't created by you");
      await refuses(f, ['session', 'new', '--near', 'calm-fox#2'], "wasn't created by you");
      await f.run('status', '--json');
      expect(JSON.parse(f.output[0]!).sessions.map((session: { mine: boolean }) => session.mine)).toEqual([
        true,
        false,
      ]);
    },
  );
  test.each(['missing-pid', 'unreadable-start', 'ps-error'])('pi identity fails closed for %s', async (failure) => {
    const f = await fixture();
    Object.assign(f.deps.env, { PI_SOCKET: '/socket' });

    if (failure !== 'missing-pid') f.deps.env.PI_SOCKET_OWNER_PID = '42';
    const base = f.deps.exec;
    f.deps.exec = async (command, args) => {
      if (command !== 'ps') return base(command, args);

      if (failure === 'ps-error') throw new Error('ps failed');

      return '';
    };

    for (const args of [
      ['session', 'new'],
      ['session', 'new', '--near', 'calm-fox#1'],
      ['eval', 'calm-fox#1', '1'],
    ])
      await refuses(f, args, 'pi bridge incarnation is unavailable');
    expect(await f.run('tools')).toBe(0);
  });
  test('legacy socket-only pi records are never mine or usable', async () => {
    const f = await fixture();
    Object.assign(f.deps.env, { PI_SOCKET: '/socket', PI_SOCKET_OWNER_PID: '42' });
    await recordSession(f.deps.env.TW_STATE_DIR!, {
      sid: 'calm-fox#1',
      owner: 'pi:/socket',
      root: f.root,
      port: f.mcp.port,
      createdAt: 'now',
    });
    await refuses(f, ['eval', 'calm-fox#1', '1'], "wasn't created by you");
    await refuses(f, ['session', 'new', '--near', 'calm-fox#1'], "wasn't created by you");
    await f.run('session', 'ls');
    expect(f.output[0]).toContain('other');
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).sessions[0].mine).toBeFalse();
  });
  test('session new on a port without sign-in fails naming who acts, and keeps the session', async () => {
    const f = await fixture();
    Object.assign(f.deps.env, conversationEnv('101'));
    f.respond((_name, args) =>
      args.action === 'new-session'
        ? text('Active session: calm-fox#1')
        : args.action === 'eval'
          ? { isError: true, content: [{ type: 'text', text: refusal }] }
          : text('true'),
    );
    const failure = f.run('session', 'new');
    await expect(failure).rejects.toMatchObject({
      exitCode: 1,
      message: `${signInNeeded(f.mcp.port)} Session calm-fox#1 is kept and recorded as yours: retry tw eval calm-fox#1 after the sign-in.`,
    });
    await failure.catch(() => {});
    const message = signInNeeded(f.mcp.port);
    expect(message).toContain(`Connect on port ${f.mcp.port} is not signed in to Tidewave`);
    expect(message).toContain(
      `Seth must bring http://localhost:${f.mcp.port}/tidewave/connect to the front and press Sign in`,
    );
    expect(message).toContain("don't reload, close or re-open the tab");
    expect(message).not.toContain(refusal);
    expect(f.calls.at(-1)).toEqual({
      name: 'browser_eval',
      args: { action: 'eval', sid: 'calm-fox#1', action_inputs: { code: 'void 0' } },
    });
    expect(f.calls.filter((call) => call.args.action === 'eval')).toHaveLength(1);
    expect(f.launches).toEqual([]);
    expect(f.requests).toEqual(['GET /json/list']);
    expect((await sessions(f.deps.env.TW_STATE_DIR!, f.mcp.port)).map((session) => session.sid)).toEqual([
      'calm-fox#1',
    ]);
    const cli = await main(['session', 'new'], f.deps).catch(() => -1);
    expect(cli).toBe(1);
  });
  test('a later eval refused for sign-in is mapped; other probe and eval errors pass through unchanged', async () => {
    const f = await fixture();
    Object.assign(f.deps.env, conversationEnv('101'));
    let evalReply: CallToolResult = { isError: true, content: [{ type: 'text', text: 'ReferenceError: nope' }] };
    f.respond((_name, args) =>
      args.action === 'new-session'
        ? text('Active session: calm-fox#1')
        : args.action === 'eval'
          ? evalReply
          : text('true'),
    );
    expect(await f.run('session', 'new')).toBe(0);
    expect(f.output).toEqual(['Active session: calm-fox#1']);
    expect(await f.run('eval', 'calm-fox#1', 'console.log(1)')).toBe(1);
    expect(f.output).toEqual(['ReferenceError: nope']);
    evalReply = { isError: true, content: [{ type: 'text', text: refusal }] };
    expect(await f.run('eval', 'calm-fox#1', 'console.log(1)')).toBe(1);
    expect(f.output).toEqual([signInNeeded(f.mcp.port)]);
    expect(f.launches).toEqual([]);
    // session new's tab-list read only; neither eval reads CDP or retries.
    expect(f.requests).toEqual(['GET /json/list']);
    expect(f.calls.filter((call) => call.name === 'project_eval')).toHaveLength(1);
  });
  test('session timeout never opens a tab or creates a session', async () => {
    const f = await fixture();
    f.respond(() => text(':timeout'));
    const failure = f.run('session', 'new');
    await expect(failure).rejects.toMatchObject({ exitCode: 1, message: noTab(f.mcp.port, []) });
    await expect(failure).rejects.toMatchObject({ message: expect.not.stringContaining('once more') });
    // No tab: named from Helium's list alone, before any client read.
    expect(f.calls.map((call) => call.name)).toEqual(['project_eval']);
    expect(f.launches).toEqual([]);
    expect(f.cdpMessages).toEqual([]);
  });
  test('canvas calls create at the new worktree path', async () => {
    const f = await fixture();
    expect(await f.run('canvas', 'layout-1')).toBe(0);
    const path = join(f.root, 'tmp/tidewave/canvas/layout-1.html');
    expect(f.calls).toEqual([{ name: 'create_design_canvas', args: { path } }]);
    expect(f.output).toEqual([path]);
  });
  test('shared tool-path and CLI rewrite every open hint; images become files', async () => {
    const f = await fixture();
    expect(rewriteOpenHint(hint)).toBe(lostClient());
    expect(rewriteOpenHint(hint, 4123)).toBe(lostClient(4123));
    expect(lostClient(4123)).toContain(
      'ask Seth on a card to bring http://localhost:4123/tidewave/connect to the front',
    );
    expect(lostClient()).not.toContain('once more');
    expect(rewriteOpenHint(hint.replace('http://any-host:4567', 'https://different.example/base') + '.')).not.toContain(
      'Use the `open`',
    );
    // tw open only for a missing tab, never to wake a listed one.
    expect(rewriteOpenHint(hint)).toContain('if connectTab is false, run tw open');
    expect(rewriteOpenHint('unchanged')).toBe('unchanged');
    f.respond(() => ({
      isError: true,
      content: [
        { type: 'text', text: hint },
        { type: 'image', data: Buffer.from('fake image').toString('base64'), mimeType: 'image/png' },
      ],
    }));
    expect(await f.run('ex', '1')).toBe(1);
    expect(f.output[0]).toBe(rewriteOpenHint(hint, f.mcp.port));
    expect(f.output[1]).toStartWith(join(f.root, 'tmp/tidewave/'));
    expect(await readFile(f.output[1]!, 'utf8')).toBe('fake image');
  });
  test('help topics point to rules and describe the workflows', async () => {
    const f = await fixture();

    for (const topic of [undefined, 'open', 'sessions', 'variants', 'canvas']) {
      expect(help(topic)).toStartWith('See "Tidewave" in ~/.ultimate/AGENTS.md.');
      expect(await f.run('help', ...(topic ? [topic] : []))).toBe(0);
    }

    expect(help('open')).toContain('not agents');
    expect(help('open')).not.toContain('foreground');
    expect(help('open')).not.toContain('Keep it');
    expect(help('sessions')).toContain('--near');
    expect(help('sessions')).toContain('retries once');
    expect(help('sessions')).not.toContain('once more');
    expect(help('variants')).toContain('data-tw-container');
    expect(help('canvas')).toContain('static');
    expect(f.calls).toEqual([]);
  });
});

// Tidewave 0.9.2's own texts (lib/tidewave/mcp/tools/browser.ex), as an app returns them.
const openHint =
  'Use the `open` command (or similar) to open http://localhost:4000/tidewave in the browser and try again';

const noBrowser = `No browser is connected to the Tidewave control page. ${openHint}`;

const disconnected = `The browser disconnected before responding. ${openHint}`;

const noOwner = (sid: string) =>
  `No connected browser owns sid "${sid}". It may have disconnected — call browser_eval({"action": "new-session"}) to start a new one.`;

const failed = (message: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text: message }] });

/** A fake app: project_eval answers the client names the way Tidewave inspects a string; browser_eval per test. */
type ToolInput = NonNullable<Parameters<McpClient['callTool']>[1]>;

/** session new's sign-in probe, told apart from an agent's own eval. */
const isProbe = (args: ToolInput) => JSON.stringify(args.action_inputs) === JSON.stringify({ code: 'void 0' });

async function liveFixture(names: () => string[], browser: (args: ToolInput) => CallToolResult) {
  const f = await fixture();
  Object.assign(f.deps.env, conversationEnv('101'));
  f.respond((name, args) =>
    name === 'project_eval'
      ? args.code === browserWait
        ? text(names().length ? 'true' : ':timeout')
        : text(JSON.stringify(names().join(' ')))
      : browser(args),
  );

  return f;
}

const evals = (f: Awaited<ReturnType<typeof fixture>>) => f.calls.filter((call) => call.args.action === 'eval');

const nameReads = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.calls.filter((call) => call.name === 'project_eval' && call.args.code !== browserWait);

async function stderrOf(f: Awaited<ReturnType<typeof fixture>>, args: string[]) {
  const lines: string[] = [];
  const original = console.error;
  console.error = (line: string) => {
    lines.push(line);
  };

  try {
    f.output.length = 0;

    return { code: await main(args, f.deps), lines, stdout: [...f.output] };
  } finally {
    console.error = original;
  }
}

describe('client liveness and lost-client states', () => {
  test('the names read waits for wanted names and joins them, reading names only', () => {
    expect(clientNames(200)).toContain('Tidewave.BrowserSessions.list_clients()');
    expect(clientNames(200)).toContain('Enum.find_value(1..200');
    expect(clientNames(200)).not.toMatch(/sid|browser_eval|new-session|BrowserSessions\.run/);
  });
  test('status and session ls mark each sid connected, absent, dead or unknown, additively', async () => {
    let names = ['calm-fox'];

    const f = await liveFixture(
      () => names,
      (args) => (args.action === 'new-session' ? text('Active session: calm-fox#1') : text('ok')),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    expect(await f.run('session', 'new')).toBe(0);
    expect(f.output).toEqual(['Active session: calm-fox#1']);
    const [record] = await sessions(f.deps.env.TW_STATE_DIR!, f.mcp.port);
    expect(record).toMatchObject({ sid: 'calm-fox#1', targetId: 'tab1' });
    expect(f.cdpMessages).toEqual([]);

    const statusOf = async () => {
      expect(await f.run('status', '--json')).toBe(0);

      return JSON.parse(f.output[0]!);
    };

    const status = await statusOf();
    expect(Object.keys(status)).toEqual(['root', 'ports', 'port', 'connectTab', 'baton', 'sessions']);
    expect(status.connectTab).toBeTrue();
    expect(status.sessions).toEqual([{ ...record, mine: true, client: 'connected' }]);
    await f.run('session', 'ls');
    expect(f.output).toEqual([`calm-fox#1 mine ${record!.owner} client:connected`]);
    names = ['other-owl'];
    expect((await statusOf()).sessions[0].client).toBe('absent');
    // The tab the sid was made in is gone, even though another Connect tab serves the port.
    f.tabs.splice(0, 1, page('tab2', `http://localhost:${f.mcp.port}/tidewave/connect`));
    names = ['calm-fox'];
    expect((await statusOf()).sessions[0].client).toBe('dead');
    f.tabs.length = 0;
    expect((await statusOf()).connectTab).toBeFalse();
    expect((await statusOf()).sessions[0].client).toBe('dead');
    // The names read failing (an app error) is unknown, never a guess.
    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    f.respond(() => failed('Evaluation timed out after 30000 milliseconds.'));
    expect((await statusOf()).sessions[0].client).toBe('unknown');
    await f.run('session', 'ls');
    expect(f.output[0]).toEndWith(' client:unknown');
    // Under a pi baton tw never runs project_eval for the names: unknown, and still only reading.
    await writeBaton({ v: 1, holder: 'pi', worktree: f.root, at: 'now', by: 'take' });
    f.calls.length = 0;
    expect((await statusOf()).sessions[0].client).toBe('unknown');
    expect(f.calls).toEqual([]);
    expect(f.launches).toEqual([]);
    expect(f.requests.some((request) => request.startsWith('PUT') || request.includes('/json/activate'))).toBeFalse();
  });
  test("another agent's sid is listed with its client state but stays unusable", async () => {
    const f = await liveFixture(
      () => ['calm-fox'],
      (args) => (args.action === 'new-session' ? text('Active session: calm-fox#1') : text('ok')),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    await f.run('session', 'new');
    Object.assign(f.deps.env, conversationEnv('202'));
    f.calls.length = 0;
    await f.run('status', '--json');
    expect(JSON.parse(f.output[0]!).sessions[0]).toMatchObject({ mine: false, client: 'connected' });
    // Only names were read: no browser_eval reached the other agent's sid.
    expect(f.calls.map((call) => call.name)).toEqual(['project_eval']);
    f.calls.length = 0;
    await refuses(f, ['eval', 'calm-fox#1', '1'], "wasn't created by you");
  });
  test('session new with the tab listed but no client names the tab state, not "once more"', async () => {
    const f = await liveFixture(
      () => [],
      () => text('unused'),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    const result = await stderrOf(f, ['session', 'new']);
    expect(result).toEqual({
      code: 1,
      lines: [tabNotAnswering(f.mcp.port, true, 'no browser client connected within 10 s')],
      stdout: [],
    });
    expect(result.lines[0]).not.toContain('once more');
    expect(result.lines[0]).toContain(`ask him on a card`);
    expect(f.cdpMessages).toEqual([]);
    expect(f.launches).toEqual([]);
  });
  test("Tidewave's no-browser refusal to new-session goes to stderr as the tab state, never stdout", async () => {
    // Seen live: a client registered, but the 2×5 s broadcast got no answer.
    const f = await liveFixture(
      () => ['mighty-cobra'],
      (args) => (args.action === 'new-session' ? failed(noBrowser) : text('ok')),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    const result = await stderrOf(f, ['session', 'new']);
    expect(result).toEqual({
      code: 1,
      lines: [tabNotAnswering(f.mcp.port, true, 'its browser client did not answer the new-session request')],
      stdout: [],
    });
    expect(await sessions(f.deps.env.TW_STATE_DIR!, f.mcp.port)).toEqual([]);
    // Same refusal with no Connect tab at all: tw open, then session new.
    f.tabs.length = 0;
    expect((await stderrOf(f, ['session', 'new'])).lines).toEqual([noTab(f.mcp.port, [])]);
    expect(f.cdpMessages).toEqual([]);
  });
  test('eval retries once, after the name is back, only when Tidewave said no browser owns the sid', async () => {
    let answers = [failed(noOwner('calm-fox#1')), text('42')];

    const f = await liveFixture(
      () => ['calm-fox'],
      (args) =>
        args.action === 'new-session'
          ? text('Active session: calm-fox#1')
          : isProbe(args)
            ? text('ok')
            : answers.shift()!,
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    await f.run('session', 'new');
    f.calls.length = 0;
    expect(await f.run('eval', 'calm-fox#1', 'console.log(42)')).toBe(0);
    // Unchanged success output: the second answer, printed as before.
    expect(f.output).toEqual(['42']);
    expect(evals(f)).toHaveLength(2);
    expect(nameReads(f)).toEqual([{ name: 'project_eval', args: { code: clientNames(200), arguments: ['calm-fox'] } }]);
    // A first answer prints exactly as before, with no names read.
    answers = [text('7')];
    f.calls.length = 0;
    expect(await f.run('eval', 'calm-fox#1', 'console.log(7)')).toBe(0);
    expect(f.output).toEqual(['7']);
    expect(f.calls).toHaveLength(1);
  });
  test('a second no-owner after the single retry names the tab state and never loops', async () => {
    const f = await liveFixture(
      () => ['calm-fox'],
      (args) =>
        args.action === 'new-session'
          ? text('Active session: calm-fox#1')
          : isProbe(args)
            ? text('ok')
            : failed(noOwner('calm-fox#1')),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    await f.run('session', 'new');
    f.calls.length = 0;
    const result = await stderrOf(f, ['eval', 'calm-fox#1', 'console.log(1)']);
    expect(result).toEqual({
      code: 1,
      lines: [
        tabNotAnswering(f.mcp.port, true, "sid calm-fox#1's client dropped again before tw's single retry ran", [
          'calm-fox#1',
        ]),
      ],
      stdout: [],
    });
    expect(result.lines[0]).toContain('often recovers by itself');
    expect(result.lines[0]).not.toMatch(/once more|are dead/);
    expect(evals(f)).toHaveLength(2);
  });
  test('no-owner with the name gone for 10 s keeps the sid waiting, even with another client connected', async () => {
    let names = ['other-owl'];

    const f = await liveFixture(
      () => names,
      (args) =>
        args.action === 'new-session'
          ? text('Active session: calm-fox#1')
          : isProbe(args)
            ? text('ok')
            : failed(noOwner('calm-fox#1')),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    names = ['calm-fox'];
    await f.run('session', 'new');
    names = ['other-owl'];
    f.calls.length = 0;
    // Names are app-wide: another client (another tab, or a new one) never proves this sid's tab was reloaded.
    const other = await stderrOf(f, ['eval', 'calm-fox#1', '1']);
    expect(other.lines).toEqual([
      tabNotAnswering(f.mcp.port, true, 'no browser client for sid calm-fox#1 came back within 10 s', ['calm-fox#1']),
    ]);
    expect(other.lines[0]).not.toContain('are dead');
    expect(evals(f)).toHaveLength(1);
    names = [];
    expect((await stderrOf(f, ['eval', 'calm-fox#1', '1'])).lines).toEqual([
      tabNotAnswering(f.mcp.port, true, 'no browser client for sid calm-fox#1 came back within 10 s', ['calm-fox#1']),
    ]);
    // The tab itself is gone: tw open in the background, then session new.
    f.tabs.length = 0;
    expect((await stderrOf(f, ['eval', 'calm-fox#1', '1'])).lines).toEqual([noTab(f.mcp.port, ['calm-fox#1'])]);
    expect(f.cdpMessages).toEqual([]);
    expect(f.launches).toEqual([]);
  });
  test("a page error containing Tidewave's words is printed as it is and never retried", async () => {
    // Tidewave passes a browser's reply through unchanged, so a page can echo the words after its eval ran.
    for (const echoed of [
      `Error: ${noOwner('calm-fox#1')}`,
      `counter=1; ${noOwner('calm-fox#1')}`,
      noOwner('calm-fox#2'),
      `Error: ${disconnected}`,
    ]) {
      const f = await liveFixture(
        () => ['calm-fox'],
        (args) =>
          args.action === 'new-session'
            ? text('Active session: calm-fox#1')
            : isProbe(args)
              ? text('ok')
              : failed(echoed),
      );

      await f.run('session', 'new');
      f.calls.length = 0;
      const result = await stderrOf(f, ['eval', 'calm-fox#1', 'counter++; throw new Error(x)']);
      expect(result.code).toBe(1);
      expect(result.lines).toEqual([]);
      expect(result.stdout).toEqual([rewriteOpenHint(echoed, f.mcp.port)]);
      expect(f.calls).toHaveLength(1);
    }
  });
  test('session ls under a pi baton is reading: client unknown, no project_eval', async () => {
    const f = await liveFixture(
      () => ['calm-fox'],
      (args) => (args.action === 'new-session' ? text('Active session: calm-fox#1') : text('ok')),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    await f.run('session', 'new');
    await writeBaton({ v: 1, holder: 'pi', worktree: f.root, at: 'now', by: 'take' });
    f.calls.length = 0;
    expect(await f.run('session', 'ls')).toBe(0);
    expect(f.output).toEqual([expect.stringMatching(/^calm-fox#1 mine .* client:unknown$/)]);
    expect(f.calls).toEqual([]);
  });
  test('session new --near: no owner, disconnect and timeout each name the state on stderr, never retried', async () => {
    let near: CallToolResult | 'timeout' = failed(noOwner('calm-fox#1'));
    let made = 0;

    const f = await liveFixture(
      () => ['calm-fox'],
      (args) =>
        args.action === 'new-session' && !args.sid
          ? text(`Active session: calm-fox#${++made}`)
          : args.action === 'new-session'
            ? near === 'timeout'
              ? text('unused')
              : near
            : text('ok'),
    );

    f.tabs.push(page('tab1', `http://localhost:${f.mcp.port}/tidewave/connect`));
    await f.run('session', 'new');
    const nearCalls = () => f.calls.filter((call) => call.args.action === 'new-session' && call.args.sid);

    let result = await stderrOf(f, ['session', 'new', '--near', 'calm-fox#1']);
    expect(result).toEqual({
      code: 1,
      lines: [
        tabNotAnswering(f.mcp.port, true, 'no connected browser owns sid calm-fox#1, so no session was made', [
          'calm-fox#1',
        ]),
      ],
      stdout: [],
    });
    expect(nearCalls()).toHaveLength(1);
    near = failed(disconnected);
    result = await stderrOf(f, ['session', 'new', '--near', 'calm-fox#1']);
    expect(result.code).toBe(1);
    expect(result.stdout).toEqual([]);
    expect(result.lines[0]).toContain('A new session may have been made');
    expect(nearCalls()).toHaveLength(2);
    near = 'timeout';
    const real = f.deps.connect;

    f.deps.connect = async (port) => {
      const client = await real(port);

      return {
        close: () => client.close(),
        listTools: () => client.listTools(),
        callTool: async (name, args, options) => {
          if (name === 'browser_eval' && args?.sid) {
            const error = new Error('MCP request timed out after 600000ms');
            error.name = 'McpTimeoutError';
            throw error;
          }

          return client.callTool(name, args, options);
        },
      };
    };

    result = await stderrOf(f, ['session', 'new', '--near', 'calm-fox#1']);
    expect(result.code).toBe(1);
    expect(result.lines[0]).toContain('no answer in 600 s');
    expect(await sessions(f.deps.env.TW_STATE_DIR!, f.mcp.port)).toHaveLength(1);
    expect(f.cdpMessages).toEqual([]);
    expect(f.launches).toEqual([]);
  });
  test('after a disconnect mid-eval the eval is never repeated: it may have run', async () => {
    const f = await liveFixture(
      () => ['calm-fox'],
      (args) =>
        args.action === 'new-session'
          ? text('Active session: calm-fox#1')
          : isProbe(args)
            ? text('ok')
            : failed(disconnected),
    );

    await f.run('session', 'new');
    f.calls.length = 0;
    const result = await stderrOf(f, ['eval', 'calm-fox#1', 'click()']);
    expect(result).toEqual({ code: 1, lines: [mayHaveRun('calm-fox#1')], stdout: [] });
    expect(f.calls).toHaveLength(1);
    expect(result.lines[0]).not.toContain('once more');
  });
  test("tw eval's own wait running out says the eval may still run", async () => {
    const f = await liveFixture(
      () => ['calm-fox'],
      (args) => (args.action === 'new-session' ? text('Active session: calm-fox#1') : text('ok')),
    );

    await f.run('session', 'new');
    const real = f.deps.connect;
    f.deps.connect = async (port) => {
      const client = await real(port);

      return {
        close: () => client.close(),
        listTools: () => client.listTools(),
        callTool: async () => {
          const error = new Error('MCP request timed out after 600000ms');
          error.name = 'McpTimeoutError';
          throw error;
        },
      };
    };

    expect((await stderrOf(f, ['eval', 'calm-fox#1', '1'])).lines).toEqual([noAnswer('calm-fox#1', 600)]);
  });
});

// These cases port every Target/Pick/Lock/Cli check of the former Python suite.
// Both real entrypoints use only a stub open and fake CDP; neither can reach Helium.
for (const alias of [false, true])
  describe(alias ? 'tidewave-open alias' : 'tw open --link', () => {
    test.each([
      ['25840', undefined, 'http://localhost:25840/tidewave/connect'],
      ['25840', 'tidewave', 'http://localhost:25840/tidewave'],
      ['http://127.0.0.1:2584/tidewave/connect?x=1', undefined, 'http://localhost:2584/tidewave/connect?x=1'],
      ['http://admin.localhost:4000/tidewave', undefined, 'http://admin.localhost:4000/tidewave'],
      ['http://localhost:4100/tidewave?a=1&b=2#f', undefined, 'http://localhost:4100/tidewave?a=1&b=2#f'],
    ])('target %s %s', async (arg, path, expected) => {
      const f = await fixture();
      const result = await f.cli(alias, arg!, ...(path ? [path] : []));
      expect(result.code).toBe(0);
      expect(JSON.parse(result.out).url).toBe(expected);
      expect(f.tabs[0]?.url).toBe(expected);
    });
    test.each([
      'http://localhost:4749/?conversation=1',
      'http://localhost:4000/tidewavex',
      'https://localhost:4000/tidewave',
      'http://example.com:4000/tidewave',
      'http://localhost.example.com:4000/tidewave',
      'http://localhost/tidewave',
      'file:///tidewave',
      'http://example.invalid\\.localhost:4000/tidewave',
      'http://localhost:4000/tidewave/../../outside',
      'http://localhost:4000/tidewave/%2e%2e/x',
      'http://user@localhost:4000/tidewave',
      'http://localhost:4000/tidewave connect',
      'http://localhost:99999/tidewave',
    ])('refuses remote or non-Tidewave target %s', async (url) => {
      const f = await fixture();
      const result = await f.cli(alias, url);
      expect(result.code).toBe(2);
      expect(result.err.trim().split('\n')).toHaveLength(1);
      expect(f.requests).toEqual([]);
      expect(await readFile(f.openLog, 'utf8').catch(() => '')).toBe('');
    });
    test.each([
      {
        name: 'existing tab',
        tabs: [
          page('a', 'http://localhost:25840/tidewave/connect'),
          page('w', 'http://localhost:25840/tidewave/connect', 'worker'),
        ],
        port: '25840',
        id: 'a',
      },
      { name: 'no tab', tabs: [page('a', 'http://localhost:25840/tidewave/connect')], port: '31877', id: undefined },
      {
        name: 'two ports',
        tabs: [
          page('a', 'http://localhost:25840/tidewave/connect'),
          page('b', 'http://localhost:20610/tidewave/connect'),
        ],
        port: '20610',
        id: 'b',
      },
      {
        name: 'similar port',
        tabs: [
          page('a', 'http://localhost:25840/tidewave/connect'),
          page('c', 'http://localhost:2584/tidewave/connect'),
        ],
        port: '2584',
        id: 'c',
      },
      {
        name: 'similar port absent',
        tabs: [
          page('c', 'http://localhost:2584/tidewave/connect'),
          page('x', 'http://localhost:258400/tidewave/connect'),
        ],
        port: '25840',
        id: undefined,
      },
      { name: 'trailing slash', tabs: [page('e', 'http://localhost:4100/tidewave/connect/')], port: '4100', id: 'e' },
      { name: 'subdomain', tabs: [page('s', 'http://admin.localhost:4100/tidewave/connect')], port: '4100', id: 's' },
      {
        name: 'never 127 or IPv6',
        tabs: [page('e', 'http://127.0.0.1:4100/tidewave/connect'), page('v', 'http://[::1]:4100/tidewave/connect')],
        port: '4100',
        id: undefined,
      },
      {
        name: 'app and IDE are not Connect',
        tabs: [page('d', 'http://localhost:25840/records'), page('i', 'http://localhost:25840/tidewave')],
        port: '25840',
        id: undefined,
      },
      {
        name: 'ignores garbage',
        tabs: [page('z', ''), page('y', 'not a url'), page('q', 'http://localhost:99999/tidewave/connect')],
        port: '4100',
        id: undefined,
      },
    ])('pick: $name', async ({ tabs, port, id }) => {
      const f = await fixture([...tabs]);
      const result = await f.cli(alias, port);
      expect(result.code).toBe(0);
      const out = JSON.parse(result.out);
      expect(out.action).toBe(id ? 'focused' : 'opened');
      expect(out.ms).toBeNumber();

      if (id) {
        expect(out.targetId).toBe(id);
        expect(f.requests).toContain(`GET /json/activate/${id}`);
        expect(f.requests.some((request) => request.startsWith('PUT'))).toBeFalse();
      }

      expect((await readFile(f.openLog, 'utf8')).trim()).toBe('-b net.imput.helium');
    });

    // One CLI process per test: each spawn takes about a second on a loaded Mac, and three in one test outlast its timeout.
    const both = () => [
      page('i', 'http://localhost:4100/tidewave'),
      page('k', 'http://localhost:4100/tidewave/connect'),
    ];

    test('path prefers the exact Tidewave tab', async () => {
      const f = await fixture(both());

      expect(JSON.parse((await f.cli(alias, 'http://localhost:4100/tidewave')).out).targetId).toBe('i');
    });
    test('path prefers Connect over another Tidewave tab', async () => {
      const f = await fixture(both());

      expect(JSON.parse((await f.cli(alias, 'http://localhost:4100/tidewave/mcp')).out).targetId).toBe('k');
    });
    test('path falls back to any Tidewave tab without Connect', async () => {
      const f = await fixture([page('i', 'http://localhost:4100/tidewave')]);

      expect(JSON.parse((await f.cli(alias, 'http://localhost:4100/tidewave/mcp')).out).targetId).toBe('i');
    });
    test('opens once then reuses, rewriting 127 to localhost', async () => {
      const f = await fixture();
      const first = await f.cli(alias, 'http://127.0.0.1:2584/tidewave/connect');
      const second = await f.cli(alias, '2584');
      expect(JSON.parse(first.out).action).toBe('opened');
      expect(JSON.parse(first.out).url).toBe('http://localhost:2584/tidewave/connect');
      expect(JSON.parse(second.out).action).toBe('focused');
      expect(f.requests.filter((request) => request.startsWith('PUT'))).toHaveLength(1);
    });
    test('concurrent clicks open one tab across processes', async () => {
      const f = await fixture();
      const results = await Promise.all(Array.from({ length: 4 }, () => f.cli(alias, '31877')));
      expect(results.map((result) => result.code)).toEqual([0, 0, 0, 0]);
      expect(f.requests.filter((request) => request.startsWith('PUT'))).toHaveLength(1);
    });
    test('json/new failure never activates, launches or retries', async () => {
      const f = await fixture();
      f.respondCdp((_request, url) =>
        url.pathname === '/json/new' ? new Response('failed', { status: 503 }) : undefined,
      );
      const result = await f.cli(alias, '4100');
      expect(result.code).toBe(1);
      expect(f.requests).toEqual([
        'GET /json/list',
        `PUT /json/new?${encodeURIComponent('http://localhost:4100/tidewave/connect')}`,
      ]);
      expect(f.cdpMessages).toEqual([]);
      expect(await readFile(f.openLog, 'utf8').catch(() => '')).toBe('');
    });
    test('without CDP launches Helium through the injected open', async () => {
      const f = await fixture();
      f.cdp.stop(true);
      const result = await f.cli(alias, '4100');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.out).action).toBe('launched');
      expect((await readFile(f.openLog, 'utf8')).trim()).toBe('-a Helium http://localhost:4100/tidewave/connect');
    });
    test('lock is private and never follows a symlink', async () => {
      const f = await fixture();
      const victim = join(f.root, 'victim');
      await writeFile(victim, 'keep');
      await mkdir(f.deps.env.TW_STATE_DIR!, { mode: 0o700 });
      await symlink(victim, join(f.deps.env.TW_STATE_DIR!, 'lock'));
      expect((await f.cli(alias, '4100')).code).toBe(1);
      expect(await readFile(victim, 'utf8')).toBe('keep');
      expect(f.requests).toEqual([]);
    });
  });

describe('state and exit codes', () => {
  test('state rejects symlink directories and session files; concurrent records survive', async () => {
    const f = await fixture();
    const directory = f.deps.env.TW_STATE_DIR!;
    await mkdir(directory);
    await symlink(directory, join(f.root, 'linked'));
    await expect(withLock(join(f.root, 'linked'), async () => {})).rejects.toThrow('not a real directory');
    const session = { sid: 'calm-fox#1', owner: 'shell', root: f.root, port: f.mcp.port, createdAt: 'now' };
    await Promise.all([recordSession(directory, session), recordSession(directory, { ...session, sid: 'calm-fox#2' })]);
    expect(await sessions(directory, f.mcp.port)).toHaveLength(2);
    const victim = join(f.root, 'victim');
    await writeFile(victim, 'keep');
    const file = join(directory, `${f.mcp.port}.json`);
    await rm(file);
    await symlink(victim, file);
    await expect(recordSession(directory, session)).rejects.toThrow();
    expect(await readFile(victim, 'utf8')).toBe('keep');
  });
  test('stale dead-pid lock is reclaimed by concurrent callers without duplicate tabs', async () => {
    const f = await fixture();
    const child = Bun.spawn(['sh', '-c', 'exit 0']);
    await child.exited;
    await mkdir(f.deps.env.TW_STATE_DIR!);
    await writeFile(join(f.deps.env.TW_STATE_DIR!, 'lock'), String(child.pid));
    const results = await Promise.all(Array.from({ length: 4 }, () => f.cli(false, '31877')));
    expect(results.map((result) => result.code)).toEqual([0, 0, 0, 0]);
    expect(f.requests.filter((request) => request.startsWith('PUT'))).toHaveLength(1);
  });
  test('lock release during contention never loses a caller or admits two holders', async () => {
    const f = await fixture();
    let active = 0;
    let completed = 0;

    for (let round = 0; round < 5; round++) {
      await Promise.all(
        Array.from({ length: 20 }, () =>
          withLock(f.deps.env.TW_STATE_DIR!, async () => {
            expect(++active).toBe(1);
            await new Promise(setImmediate);
            active--;
            completed++;
          }),
        ),
      );
    }

    expect(completed).toBe(100);
  });
  test('CLI usage exits 2, failures exit 1 and refusals are one stderr line', async () => {
    const f = await fixture();

    const child = Bun.spawn([join(repo, 'bin/tw'), 'attach'], {
      env: { ...process.env, ...f.deps.env },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    expect(await child.exited).toBe(2);
    expect((await new Response(child.stderr).text()).trim()).toBe(
      "attach and inspect are Seth's (⌘⌃⇧C); agents never call them",
    );
    f.deps.connect = async () => {
      throw new Error('offline');
    };

    // main itself handles the operational error; capture stderr without mocking any module.
    const lines: string[] = [];
    const original = console.error;
    console.error = (line: string) => {
      lines.push(line);
    };

    try {
      expect(await main(['tools'], f.deps)).toBe(1);
    } finally {
      console.error = original;
    }

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('No Phoenix app');
    checkCode("await browser.reload('/x'); await browser.eval(() => console.log(location.href))");
  });
});
