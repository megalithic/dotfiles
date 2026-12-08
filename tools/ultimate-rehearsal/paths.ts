import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Resolve symlinks even when the final components have not been created yet. */
export function canonical(path: string): string {
  const absolute = resolve(path);

  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);

  if (parent === absolute) throw new Error('Cannot resolve path');

  return join(canonical(parent), relative(parent, absolute));
}

export function inside(parent: string, child: string): boolean {
  const tail = relative(parent, child);

  return tail === '' || (!tail.startsWith(`..${sep}`) && tail !== '..' && !isAbsolute(tail));
}

/** Check before opening anything. Both the login home and an isolated test HOME are protected. */
export function guard(path: string): string {
  const resolved = canonical(path);

  for (const home of new Set([process.env.HOME ?? homedir(), userInfo().homedir])) {
    for (const area of ['.ultimate/projects', '.pi/agent/sessions']) {
      if (inside(canonical(join(home, area)), resolved)) throw new Error('Forbidden real-history area');
    }
  }

  return resolved;
}

export function privateDirectory(path: string): string {
  const resolved = guard(path);
  let ancestor = resolved;

  for (;;) {
    if (existsSync(join(ancestor, '.git'))) throw new Error('Outputs must be outside repositories');
    const parent = dirname(ancestor);

    if (parent === ancestor) break;
    ancestor = parent;
  }

  // Never reuse an existing output (including a symlink or a previous rehearsal).
  if (existsSync(resolved)) throw new Error('Output must be fresh');
  mkdirSync(dirname(resolved), { recursive: true, mode: 0o700 });
  mkdirSync(resolved, { mode: 0o700 });

  return resolved;
}

/** Only plain files inside this synthetic directory are eligible for copying. */
export function containedFile(dir: string, name: string): string {
  if (isAbsolute(name) || name.split(/[\\/]/).includes('..') || name.includes('\0')) {
    throw new Error('Invalid relative file path');
  }

  const path = guard(join(dir, name));

  if (!inside(canonical(dir), path)) throw new Error('File escapes synthetic directory');

  return path;
}
