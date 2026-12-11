import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// All focus writers and Asana link/sync/unlink share this store lock. Acquire
// before reading, release in finally; atomic rename alone cannot prevent lost updates.
// A live owner is never evicted (Asana can await a prompt/API longer than 30 s).
export function lockTickets(dir, busy = "another process is updating this repo's tickets; retry") {
  const path = join(dir, '.lock');
  const owner = `${process.pid}-${randomUUID()}`;
  const deadline = Date.now() + 2000;

  for (;;) {
    try {
      mkdirSync(path);

      try {
        writeFileSync(join(path, owner), '', { flag: 'wx' });
      } catch (err) {
        rmdirSync(path);
        throw err;
      }

      return () => {
        unlinkSync(join(path, owner));
        rmdirSync(path);
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }

    try {
      if (Date.now() - statSync(path).mtimeMs > 30_000) {
        const owners = readdirSync(path);

        const alive = owners.some((name) => {
          const pid = Number(name.split('-')[0]);

          if (!Number.isInteger(pid) || pid <= 0) return false;

          try {
            process.kill(pid, 0);

            return true;
          } catch (err) {
            return err.code !== 'ESRCH';
          }
        });

        if (!alive) {
          // Remove only the observed owner files, then the empty directory.
          // Never recursively remove a lock that a new owner may have acquired.
          for (const name of owners) unlinkSync(join(path, name));
          rmdirSync(path);
          continue;
        }
      }
    } catch (err) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
    }

    if (Date.now() >= deadline) throw new Error(busy);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}

// Check the nearest existing ancestor too, before creating a new folder. Git
// resolves symlinks here, so a store linked into a checkout is also refused.
export function requireExternalTickets(dir) {
  let ancestor = resolve(dir);

  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) ancestor = dirname(ancestor);
  let inside = false;

  try {
    inside =
      execFileSync('git', ['-C', ancestor, 'rev-parse', '--is-inside-work-tree'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() === 'true';
  } catch (err) {
    if (err.code === 'ENOENT') throw err;
  }

  if (inside) {
    throw Object.assign(
      new Error('refused: tickets are inside a git work tree; use a tk dir --create-style external store instead'),
      { code: 6 },
    );
  }
}
