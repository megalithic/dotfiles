import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const template = path.join(import.meta.dir, '../mise.local.toml');

// mise 2026.12.0 removed the ubi backend; every project rendered from the stub
// then warned on each command and lost pg_ctl from PATH. Load a rendered copy
// with the installed mise and fail on any removed or deprecated backend.
test('rendered stub loads without removed or deprecated backends', () => {
  const cwd = fs.mkdtempSync('/tmp/elixir-stub-test-');
  const stub = path.join(cwd, '.config/mise.toml');
  fs.mkdirSync(path.dirname(stub));
  fs.copyFileSync(template, stub);
  try {
    const result = Bun.spawnSync(['mise', 'ls', '--current'], {
      cwd,
      env: { ...process.env, MISE_TRUSTED_CONFIG_PATHS: stub },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).not.toMatch(/removed|deprecated/i);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
