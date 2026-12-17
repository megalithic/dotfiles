import { afterAll, afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const script = path.join(import.meta.dir, '../scripts/phx-port.sh');
const template = path.join(import.meta.dir, '../mise.local.toml');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Step 2 probes every beam.smp on the machine with ps and lsof (seconds on a busy Mac), and no test here is
// about a running server: a pgrep that finds none keeps each run hermetic and fast.
const noBeams = fs.realpathSync(fs.mkdtempSync('/tmp/phx-port-bin-'));
fs.writeFileSync(path.join(noBeams, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
afterAll(() => fs.rmSync(noBeams, { recursive: true, force: true }));

// A git checkout whose hash port is already cached, so no Elixir boots: the cache is what step 3 prints.
const checkout = (files: Record<string, string> = {}) => {
  const cwd = fs.realpathSync(fs.mkdtempSync('/tmp/phx-port-test-'));
  dirs.push(cwd);
  expect(Bun.spawnSync(['git', 'init', '--quiet', cwd]).exitCode).toBe(0);
  fs.mkdirSync(path.join(cwd, '.local/cache'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.local/cache/phx-port-wt'), '4321\n');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), text);

  return cwd;
};

const resolve = (cwd: string, env: Record<string, string> = {}) => {
  const { PORT: _port, PHX_PORT: _phx, GIT_WORKTREE: _wt, ...rest } = process.env;
  const result = Bun.spawnSync(['bash', script], {
    cwd,
    env: { ...rest, PATH: `${noBeams}:${rest.PATH}`, GIT_WORKTREE: 'wt', ...env },
  });
  expect(result.exitCode).toBe(0);

  return result.stdout.toString().trim();
};

test('an env PORT wins over the .env PORT, as in Phoenix', () => {
  expect(resolve(checkout({ '.env': 'PORT=4101\n' }), { PORT: '4555' })).toBe('4555');
});

test('the .env PORT wins over the hash', () => {
  expect(resolve(checkout({ '.env': 'SECRET=x\nPORT=4101\nLIVE_DEBUGGER_PORT=4102\n' }))).toBe('4101');
});

test('.env.local wins over .env, and quoting, export and comments parse', () => {
  expect(resolve(checkout({ '.env': 'PORT=4101\n', '.env.local': 'export PORT="4103" # mine\n' }))).toBe('4103');
  expect(resolve(checkout({ '.env': "PORT='4104'\n#PORT=1\n" }))).toBe('4104');
});

test('neither an env PORT nor a .env PORT gives the hash', () => {
  expect(resolve(checkout({ '.env': 'LIVE_DEBUGGER_PORT=4102\n# PORT=4101\n' }))).toBe('4321');
  expect(resolve(checkout())).toBe('4321');
});

test('PHX_PORT in the environment is never read', () => {
  expect(resolve(checkout(), { PHX_PORT: '4999' })).toBe('4321');
});

// The bug: the stub's PHX_PORT default ran this script before mise loaded .env (`tools = true` loads it late), so
// with the server down it exported the hash while .env's PORT named the real port. Now the stub exports no port
// variable and the script reads .env itself, so mise and the script agree.
test('a rendered stub exports no port of its own, and the script agrees with the .env PORT mise loads', () => {
  const cwd = checkout({ '.env': 'PORT=4101\n' });
  const stub = path.join(cwd, '.config/mise.toml');
  fs.mkdirSync(path.dirname(stub));
  fs.copyFileSync(template, stub);
  const { PORT: _port, PHX_PORT: _phx, GIT_WORKTREE: _wt, ...rest } = process.env;
  const result = Bun.spawnSync(['mise', 'env', '--json'], {
    cwd,
    env: { ...rest, MISE_TRUSTED_CONFIG_PATHS: stub },
  });
  expect(result.exitCode).toBe(0);
  const env = JSON.parse(result.stdout.toString());
  expect(env.PHX_PORT).toBeUndefined();
  expect(env.PORT).toBe('4101');
  expect(resolve(cwd)).toBe(env.PORT);
});
