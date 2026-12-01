import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  originForProject,
  originsForProjects,
  ownerLogins,
  ownerVerifier,
} from '../../home/.ultimate/extensions/mess/lib.ts';

const login = 'owner@example.com';
const request = (value: string | string[] | undefined) => ({
  headers: { 'tailscale-user-login': value },
});

describe('mess', () => {
  test('maps tilde and symlink roots to one hub origin; leaves unmapped projects alone', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mess-test-'));
    try {
      const project = join(home, 'project');
      const alias = join(home, 'alias');
      const other = join(home, 'other');
      await mkdir(project);
      await mkdir(other);
      await symlink(project, alias);
      const map = {
        domain: 'example.com',
        machines: {
          laptop: {
            hubs: {
              absent: { root: '~/not-present', serve: 4748 },
              app: { root: '~/project', serve: 4749 },
            },
          },
          desktop: { hubs: { other: { root: '~/other', serve: 4747 } } },
        },
      };
      expect(await originForProject(map, project, home, 'LAPTOP.example.com')).toBe(
        'https://app.laptop.example.com',
      );
      expect(await originForProject(map, alias, home, 'laptop')).toBe('https://app.laptop.example.com');
      expect(
        await originForProject(
          { ...map, machines: { laptop: { hubs: { app: { root: '~/alias', serve: 4749 } } } } },
          project,
          home,
          'laptop',
        ),
      ).toBe('https://app.laptop.example.com');
      // `other` is mapped only on another machine.
      expect(await originForProject(map, other, home, 'laptop')).toBeUndefined();
      expect(await originForProject(map, other, home, 'desktop')).toBe('https://other.desktop.example.com');
      expect(await originForProject(map, project, home, 'unknown')).toBeUndefined();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('names only this machine\'s mapped projects, by canonical hub name', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mess-test-'));
    try {
      for (const folder of ['project', 'loose', 'other']) await mkdir(join(home, folder));
      const map = {
        domain: 'example.com',
        machines: {
          laptop: {
            alias: 'lap',
            main: 'app',
            hubs: { app: { root: '~/project', serve: 4749, aliases: ['a', 'the_app'] } },
          },
          desktop: { main: 'other', hubs: { other: { root: '~/other', serve: 4747 } } },
        },
      };
      const [project, loose, missing, other] = ['project', 'loose', 'missing', 'other'].map((name) =>
        join(home, name),
      );
      expect(await originsForProjects(map, [project, loose, missing, other], home, 'laptop')).toEqual({
        domain: 'example.com',
        origins: { [project]: 'https://app.laptop.example.com' },
      });
      expect(await originsForProjects(map, [project, other], home, 'desktop')).toEqual({
        domain: 'example.com',
        origins: { [other]: 'https://other.desktop.example.com' },
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('accepts only the owner, reads lazily, and shares and caches the lookup', async () => {
    let reads = 0;
    const verify = ownerVerifier(async () => {
      reads++;
      return [login];
    });
    expect(await verify(request(undefined))).toBeUndefined();
    expect(await verify(request([login]))).toBeUndefined();
    expect(reads).toBe(0);
    expect(await Promise.all([verify(request(login)), verify(request('attacker@example.com'))])).toEqual([
      { login },
      undefined,
    ]);
    expect(await verify(request(login))).toEqual({ login });
    expect(reads).toBe(1);
  });

  test('fails closed when reading the owner fails, then retries on the next request', async () => {
    let reads = 0;
    const verify = ownerVerifier(async () => {
      if (++reads === 1) throw new Error('status unavailable');
      return [login];
    });
    expect(await verify(request(login))).toBeUndefined();
    expect(await verify(request(login))).toEqual({ login });
    expect(reads).toBe(2);
  });

  test('looks up the owner without rounding a numeric 64-bit UserID', () => {
    expect(
      ownerLogins(`{
        "Self": { "UserID": 12345678901234567890 },
        "User": {
          "12345678901234567890": { "LoginName": "owner@example.com" },
          "12345678901234567000": { "LoginName": "attacker@example.com" }
        }
      }`),
    ).toEqual([login]);
  });
});
