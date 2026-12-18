import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readRegistry, withUltimateApps } from '../agent/lib/registry.ts';

const fixtures = fs.mkdtempSync('/tmp/registry-');

const originalEnv = { ...process.env };

const deadPid = spawnSync('true').pid!;

let home: string;

let state: string;

let ultimateHome: string;

const write = <T>(file: string, value: T): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(fixtures, 'run-'));
  state = path.join(home, 'state/pi');
  ultimateHome = path.join(home, '.ultimate');
  process.env = {
    ...originalEnv,
    HOME: home,
    PI_STATE_DIR: state,
    ULTIMATE_USER_HOME: ultimateHome,
    ULTIMATE_HOME: path.join(home, 'wrong-instance-home'),
    HOSTNAME: 'testhost.local',
  };
});

afterEach(() => {
  process.env = { ...originalEnv };
});

afterAll(() => fs.rmSync(fixtures, { recursive: true, force: true }));

test('live Pi registrations require a live pid and an existing socket; dead entries are opt-in', () => {
  const socket = path.join(home, 'live.sock');
  fs.writeFileSync(socket, '');

  const manifest = {
    pid: process.pid,
    socket,
    cwd: '/work',
    sessionId: 'session/one',
    sessionName: 'one',
    state: 'idle',
    statusUpdatedAt: '2026-01-01T00:00:00Z',
  };

  write(path.join(state, 'manifests/live.info'), {
    ...manifest,
    session: 'dev',
    window: 'code',
    pane: '%1',
    windowIndex: '0',
    paneIndex: '1',
  });
  write(path.join(state, 'manifests/dead.info'), { ...manifest, pid: deadPid, sessionId: 'dead' });
  write(path.join(state, 'manifests/missing-socket.info'), { ...manifest, socket: path.join(home, 'missing.sock') });

  const registry = readRegistry();

  expect(registry.machine).toBe('testhost');
  expect(Number.isFinite(Date.parse(registry.at))).toBe(true);
  expect(registry.pis).toEqual([
    {
      ...manifest,
      id: 'pi:testhost:session%2Fone',
      alive: true,
      ephemeral: false,
      tmux: { session: 'dev', window: 'code', pane: '%1', windowIndex: '0', paneIndex: '1' },
    },
  ]);
  expect(readRegistry({ includeDead: true }).pis.map((pi) => pi.alive)).toEqual([false, true, false]);
});

test('ephemeral registrations stay hidden without hiding a replacement in the same pane', () => {
  const socket = path.join(home, 'replacement.sock');
  fs.writeFileSync(socket, '');

  const replacement = {
    pid: process.pid,
    socket,
    sessionId: 'replacement',
    session: 'dev',
    window: 'code',
    pane: '%reused',
  };

  write(path.join(state, 'manifests/stale.info'), {
    ...replacement,
    pid: deadPid,
    socket: `${socket}.gone`,
    ephemeral: true,
  });
  write(path.join(state, 'manifests/replacement.info'), replacement);
  expect(readRegistry().pis.map((pi) => pi.sessionId)).toEqual(['replacement']);
  write(path.join(state, 'manifests/replacement.info'), { ...replacement, ephemeral: true });
  expect(readRegistry().pis).toEqual([]);
  expect(readRegistry({ includeDead: true }).pis).toEqual([]);
  expect(readRegistry({ includeEphemeral: true }).pis[0]).toMatchObject({ sessionId: 'replacement', ephemeral: true });
});

test('app leases expose tabs, live followers, and Rex seat metadata', () => {
  const socket = path.join(home, 'holder.sock');
  fs.writeFileSync(socket, '');
  const terminal = { kind: 'rex', rex: { session: 'rex-session', block: 'rex-block' } };

  const lease = {
    v: 1,
    port: 4000,
    origin: 'http://127.0.0.1:4000',
    root: '/work',
    cwd: '/work',
    pid: process.pid,
    sessionId: 'one',
    socket,
    terminal,
    claimedAt: new Date().toISOString(),
    browser: {
      cdp: 'up',
      tabs: [{ targetId: 'tab1', url: 'http://localhost:4000/page', lastActiveAt: '2026-01-01T00:00:00Z' }],
    },
  };

  write(path.join(state, 'pidewave/ports/4000.json'), lease);
  write(path.join(state, 'pidewave/ports/4001.json'), { ...lease, port: 4001, pid: deadPid });
  write(path.join(state, 'pidewave/pis/holder.json'), lease);
  write(path.join(state, 'pidewave/pis/follower.json'), { pid: process.ppid, port: 4000, socket: null });
  write(path.join(state, 'pidewave/pis/dead.json'), { pid: deadPid, port: 4000, socket: null });
  write(path.join(state, 'manifests/rex.info'), { pid: process.pid, socket, session: 'rex-label', window: '1' });

  expect(readRegistry().apps).toEqual([
    {
      port: 4000,
      origin: 'http://localhost:4000',
      root: '/work',
      owner: { kind: 'pi', pid: process.pid, sessionId: 'one', socket },
      holder: { pid: process.pid, sessionId: 'one', socket },
      tabs: [{ id: 'tab1', url: 'http://localhost:4000/page', lastActiveAt: Date.parse('2026-01-01T00:00:00Z') }],
      followers: [process.ppid],
    },
  ]);
  expect(readRegistry().pis[0]?.rex).toEqual(terminal.rex);
  expect(readRegistry().pis[0]?.tmux).toBeUndefined();
  expect(readRegistry({ includeDead: true }).apps[1]?.alive).toBe(false);
});

test('Ultimate apps match real worktree ownership, read PORT only, and keep pi leases', async () => {
  const instanceHome = path.join(ultimateHome, 'projects/app');
  const project = '/work/app';
  write(path.join(instanceHome, 'ultimate.lock'), { pid: process.pid, port: 4749, project });
  write(path.join(state, 'pidewave/ports/4000.json'), {
    v: 1,
    port: 4000,
    pid: process.pid,
    claimedAt: new Date().toISOString(),
  });
  const hash = createHash('sha256').update(instanceHome).digest('hex').slice(0, 6);
  const root = `/work/app/.worktrees/ult-${hash}-38382`;
  const calls: string[][] = [];

  const registry = await withUltimateApps(readRegistry(), {
    run: async (command, args) => {
      calls.push([command, ...args]);

      if (args.includes('cwd')) return `p10\nn/work/link\np11\nn/work/ult-${hash}-38383\np12\nn/work/non-ult`;

      if (command === 'ps') {
        return args.at(-1) === '10' ? 'beam.smp -extra mix phx.server PHX_PORT=4266 PORT=23820' : 'beam.smp PORT=4000';
      }

      return 'p10\nn*:23820\nn127.0.0.1:58462\np11\nn*:4000\np12\nn*:4002';
    },
    fs: {
      realpath: async (file) => (file === '/work/link' ? root : file),
      readFile: async () => '',
    },
  });

  expect(registry.apps).toEqual([
    {
      port: 4000,
      origin: 'http://localhost:4000',
      root: undefined,
      owner: { kind: 'pi', pid: process.pid, sessionId: undefined, socket: undefined },
      holder: { pid: process.pid, sessionId: undefined, socket: undefined },
      tabs: [],
      followers: [],
    },
    {
      port: 23820,
      origin: 'http://localhost:23820',
      root,
      pid: 10,
      owner: { kind: 'ultimate', project, home: instanceHome, conversation: 38382, url: 'http://127.0.0.1:4749' },
      tabs: [],
      followers: [],
    },
  ]);
  expect(calls.filter(([command]) => command === '/usr/sbin/lsof')).toHaveLength(2);
  expect(calls).toContainEqual(['ps', '-E', '-ww', '-o', 'command=', '-p', '10']);
});

const ultimateWorktree = (): string => {
  const instanceHome = path.join(ultimateHome, 'projects/app');
  write(path.join(instanceHome, 'ultimate.lock'), { pid: process.pid, port: 4749, project: '/work/app' });

  return `/work/ult-${createHash('sha256').update(instanceHome).digest('hex').slice(0, 6)}-38382`;
};

const listen = () => {
  const requests: string[] = [];

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);

      return Response.json({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: {} } });
    },
  });

  return { server, requests };
};

// A prod compile's parallel deps compile takes the first connections on its random high port as workers; a request
// there crashed the compile. Discovery must send nothing to a beam that is not a declared Phoenix server.
test('a beam without phx.server on its command line gets no request and is no app', async () => {
  const root = ultimateWorktree();
  const { server, requests } = listen();
  const calls: string[][] = [];

  try {
    const registry = await withUltimateApps(readRegistry(), {
      run: async (command, args) => {
        calls.push([command, ...args]);

        if (args.includes('cwd')) return `p10\nn${root}`;

        // The environment names phx.server and the port; only the command line counts.
        if (command === 'ps')
          return `beam.smp -extra mix compile${args.includes('-E') ? ` PORT=${server.port} X=phx.server` : ''}`;

        return `p10\nn127.0.0.1:${server.port}`;
      },
      fs: { realpath: async (file) => file, readFile: async () => `PORT=${server.port}` },
    });

    expect(registry.apps).toEqual([]);
    expect(requests).toEqual([]);
    expect(calls).not.toContainEqual(['ps', '-E', '-ww', '-o', 'command=', '-p', '10']);
  } finally {
    server.stop(true);
  }
});

test('a phx.server beam is found on its declared port only, without a request to any port', async () => {
  const root = ultimateWorktree();
  const declared = listen();
  const other = listen();

  const resolverCalls: string[][] = [];

  const discover = (env: string, resolved = '') =>
    withUltimateApps(readRegistry(), {
      run: async (command, args) => {
        if (args.includes('cwd')) return `p10\nn${root}`;

        if (command === 'ps') return `beam.smp -extra mix phx.server${args.includes('-E') ? env : ''}`;

        if (command === '/usr/bin/env') {
          resolverCalls.push(args);

          return `${resolved}\n`;
        }

        return `p10\nn127.0.0.1:${other.server.port}\nn127.0.0.1:${declared.server.port}`;
      },
      fs: { realpath: async (file) => file, readFile: async () => '' },
    });

  try {
    expect((await discover(` PORT=${declared.server.port}`)).apps.map((app) => app.port)).toEqual([
      declared.server.port,
    ]);
    // No declared port, one it does not listen on, or only PHX_PORT (never read): nothing found, no fallback.
    expect((await discover('')).apps).toEqual([]);
    expect((await discover(' PORT=1')).apps).toEqual([]);
    expect((await discover(` PHX_PORT=${declared.server.port}`)).apps).toEqual([]);
    // No PORT anywhere (the template's default): the hash port phx-port.sh resolves in the server's own checkout,
    // with the caller's PORT removed, counts only when the server listens on it.
    expect((await discover('', String(declared.server.port))).apps.map((app) => app.port)).toEqual([
      declared.server.port,
    ]);
    expect((await discover('', '1')).apps).toEqual([]);
    expect(resolverCalls.at(-1)?.slice(0, 4)).toEqual(['-u', 'PORT', '-u', 'GIT_WORKTREE']);
    expect(resolverCalls.at(-1)).toContain(root);
    expect([...declared.requests, ...other.requests]).toEqual([]);
  } finally {
    declared.server.stop(true);
    other.server.stop(true);
  }
});

test('Rex manifest identity wins over stale seat metadata without an app lease', () => {
  const socket = path.join(home, 'rex.sock');
  fs.writeFileSync(socket, '');
  const manifest = { pid: process.pid, socket, rexSession: 'live-session', rexBlock: 'live-block' };
  write(path.join(state, 'manifests/rex.info'), manifest);
  write(path.join(state, 'pidewave/pis/stale.json'), {
    ...manifest,
    terminal: { kind: 'rex', rex: { session: 'old', block: 'old' } },
  });
  expect(readRegistry().pis[0]?.rex).toEqual({ session: 'live-session', block: 'live-block' });
});

test('Ultimate locks include hidden folders, mark primary and containing hubs, and ignore stale or invalid locks', () => {
  const lock = { pid: process.pid, port: 4749, project: path.join(home, 'fleet') };
  const projects = path.join(ultimateHome, 'projects');
  write(path.join(projects, '.primary/ultimate.lock'), lock);
  write(path.join(projects, 'secondary/ultimate.lock'), { ...lock, port: 4750, project: path.join(home, 'code') });
  write(path.join(projects, 'app/ultimate.lock'), { ...lock, port: 4751, project: path.join(home, 'code/app') });
  write(path.join(projects, 'sibling/ultimate.lock'), { ...lock, port: 4752, project: path.join(home, 'code-other') });
  write(path.join(projects, 'dead/ultimate.lock'), { ...lock, pid: deadPid, project: home });
  write(path.join(projects, 'invalid/ultimate.lock'), { ...lock, pid: 'not-a-pid' });
  write(path.join(ultimateHome, 'settings.json'), { fleet: { primary: '~/fleet' } });

  expect(readRegistry().ultimates.map(({ port, hub }) => ({ port, hub }))).toEqual([
    { port: 4749, hub: 'primary' },
    { port: 4751, hub: undefined },
    { port: 4750, hub: 'secondary' },
    { port: 4752, hub: undefined },
  ]);
  expect(readRegistry().ultimates[0]?.url).toBe('http://127.0.0.1:4749');
  expect(readRegistry({ includeDead: true }).ultimates.find((instance) => instance.pid === deadPid)).toMatchObject({
    alive: false,
  });
});
