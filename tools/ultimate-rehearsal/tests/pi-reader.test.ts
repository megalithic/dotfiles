import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rehearse } from '../snapshot.ts';

test('isolated Pi session uses only ultimate_snapshot and a scripted faux provider; answers with resolving citations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'invented-pi-'));

  try {
    await rehearse(join(dir, 'run'));
    const home = join(dir, 'home');
    mkdirSync(home, { mode: 0o700 });

    const result = Bun.spawnSync(['node', new URL('./pi-session.ts', import.meta.url).pathname], {
      env: {
        ...process.env,
        HOME: home,
        PI_CODING_AGENT_DIR: join(home, '.pi/agent'),
        ULTIMATE_SNAPSHOT_DIR: join(dir, 'run/restored'),
      },
      timeout: 8000,
      stdout: 'pipe',
      stderr: 'pipe',
    });

    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
    const proof = JSON.parse(result.stdout.toString().trim());
    expect(proof).toEqual({
      activeTools: ['ultimate_snapshot'],
      discoveredResources: 0,
      networkAttempts: 0,
      calls: 2,
      answer: 'Water violet beds in the morning. Source: #1/7',
      citationsResolve: true,
      sqliteUnchanged: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 10000);
