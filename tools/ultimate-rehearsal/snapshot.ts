import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { copyFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { buildFixture, SYNTHETIC, type InboxData } from './fixture.ts';
import { containedFile, guard, privateDirectory, inside } from './paths.ts';
import { documentValue, openReadOnly, tableRows, statement, type Row } from './store.ts';

const Digest = Type.String({ pattern: '^[a-f0-9]{64}$' });

const Manifest = Type.Object({
  synthetic: Type.Literal(SYNTHETIC),
  format: Type.Literal(1),
  schemaVersion: Type.Number(),
  tables: Type.Record(Type.String(), Type.Object({ rows: Type.Number(), sha256: Digest })),
  files: Type.Array(Type.Object({ path: Type.String(), sha256: Digest })),
  artifacts: Type.Array(Type.Object({ original: Type.String(), path: Type.String(), sha256: Digest })),
});

export type ManifestData = Type.Static<typeof Manifest>;

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export const fileHash = (path: string) => sha256(readFileSync(guard(path)));

function metrics(rows: Record<string, Row[]>) {
  return Object.fromEntries(
    Object.entries(rows).map(([name, content]) => [
      name,
      {
        rows: content.length,
        sha256: sha256(JSON.stringify(content)),
      },
    ]),
  );
}

function schemaVersion(db: DatabaseSync): number {
  const row = statement<{ version: number }>(db, 'SELECT MAX(version) AS version FROM durable_schema').get();

  if (!row || row.version !== 2) throw new Error('Expected pi-durable 1.7.0 schema version 2');

  return row.version;
}

function assertSynthetic(dir: string): void {
  const info = JSON.parse(readFileSync(containedFile(dir, 'fixture.json'), 'utf8'));

  if (info.synthetic !== SYNTHETIC) throw new Error('Only the invented rehearsal fixture is supported');
}

/** Native SQLite copy of a closed synthetic fixture. No scheduler or host is started. */
export function snapshot(source: string, target: string): ManifestData {
  const src = guard(source);
  guard(target);
  assertSynthetic(src);
  const dir = privateDirectory(target);
  const db = openReadOnly(src);

  try {
    // VACUUM INTO writes a new file, so query_only must be disabled on this read-only source connection only.
    db.exec('PRAGMA query_only=OFF');
    db.prepare('VACUUM INTO ?').run(join(dir, 'state.sqlite'));
  } finally {
    db.close();
  }

  chmodSync(join(dir, 'state.sqlite'), 0o600);
  copyFileSync(containedFile(src, 'fixture.json'), join(dir, 'fixture.json'));
  const copy = openReadOnly(dir);

  try {
    const artifacts: ManifestData['artifacts'] = [];
    const inbox = documentValue<InboxData>(copy, 'inbox-items.items');
    mkdirSync(join(dir, 'artifacts'), { mode: 0o700 });

    for (const item of inbox.items) {
      const original = guard(item.path);

      if (!inside(src, original)) throw new Error('Artifact is outside synthetic fixture');
      const path = `artifacts/${item.id}.txt`;
      copyFileSync(original, containedFile(dir, path));
      artifacts.push({ original: item.path, path, sha256: fileHash(containedFile(dir, path)) });
    }

    const files = ['state.sqlite', 'fixture.json', ...artifacts.map((artifact) => artifact.path)].map((path) => ({
      path,
      sha256: fileHash(containedFile(dir, path)),
    }));

    const manifest: ManifestData = {
      synthetic: SYNTHETIC,
      format: 1,
      schemaVersion: schemaVersion(copy),
      tables: metrics(tableRows(copy)),
      files,
      artifacts,
    };

    writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

    return manifest;
  } finally {
    copy.close();
  }
}

export function verify(dir: string): ManifestData {
  guard(dir);
  const raw = JSON.parse(readFileSync(containedFile(dir, 'manifest.json'), 'utf8'));

  if (!Value.Check(Manifest, raw)) throw new Error('Invalid manifest');
  const paths = raw.files.map((file) => file.path);

  if (new Set(paths).size !== paths.length || !paths.includes('state.sqlite') || !paths.includes('fixture.json')) {
    throw new Error('Invalid file inventory');
  }

  for (const file of raw.files) {
    if (!['state.sqlite', 'fixture.json'].includes(file.path) && !/^artifacts\/[1-9]\d*\.txt$/.test(file.path)) {
      throw new Error('Unexpected snapshot file');
    }

    if (fileHash(containedFile(dir, file.path)) !== file.sha256) throw new Error(`Hash mismatch: ${file.path}`);
  }

  for (const artifact of raw.artifacts) {
    if (!paths.includes(artifact.path) || fileHash(containedFile(dir, artifact.path)) !== artifact.sha256) {
      throw new Error('Artifact hash mismatch');
    }
  }

  assertSynthetic(dir);
  const db = openReadOnly(dir);

  try {
    if (
      schemaVersion(db) !== raw.schemaVersion ||
      JSON.stringify(metrics(tableRows(db))) !== JSON.stringify(raw.tables)
    ) {
      throw new Error('Table content mismatch');
    }

    const items = documentValue<InboxData>(db, 'inbox-items.items').items;

    if (
      items.length !== raw.artifacts.length ||
      items.some(
        (item) =>
          !raw.artifacts.some(
            (artifact) => artifact.original === item.path && artifact.path === `artifacts/${item.id}.txt`,
          ),
      )
    ) {
      throw new Error('Artifact references mismatch');
    }
  } finally {
    db.close();
  }

  return raw;
}

export function restore(source: string, target: string): ManifestData {
  guard(source);
  guard(target);
  const manifest = verify(source);
  const dir = privateDirectory(target);
  mkdirSync(join(dir, 'artifacts'), { mode: 0o700 });

  for (const file of manifest.files) {
    copyFileSync(containedFile(source, file.path), containedFile(dir, file.path));
    chmodSync(containedFile(dir, file.path), 0o600);
  }

  copyFileSync(containedFile(source, 'manifest.json'), join(dir, 'manifest.json'));

  return verify(dir);
}

export function compare(left: string, right: string) {
  assertSynthetic(guard(left));
  assertSynthetic(guard(right));
  const a = openReadOnly(left);
  const b = openReadOnly(right);

  try {
    const rowsA = tableRows(a);
    const rowsB = tableRows(b);

    if (JSON.stringify(rowsA) !== JSON.stringify(rowsB)) throw new Error('Tables differ row-by-row');

    return {
      equal: true,
      tables: Object.fromEntries(Object.entries(rowsA).map(([name, rows]) => [name, rows.length])),
    };
  } finally {
    a.close();
    b.close();
  }
}

export async function rehearse(out: string) {
  const dir = privateDirectory(out);
  await buildFixture(join(dir, 'fixture'));
  snapshot(join(dir, 'fixture'), join(dir, 'snapshot'));
  restore(join(dir, 'snapshot'), join(dir, 'restored'));

  return { output: dir, compare: compare(join(dir, 'fixture'), join(dir, 'restored')) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);

  if (args[0] !== 'rehearse' || (args.length !== 1 && (args.length !== 3 || args[1] !== '--out'))) {
    throw new Error('Usage: bun tools/ultimate-rehearsal/snapshot.ts rehearse [--out DIR]');
  }

  const out = args[2] ?? join(homedir(), '.local/state/ultimate-rehearsal', `${Date.now()}-${process.pid}`);
  console.log(JSON.stringify(await rehearse(out), null, 2));
}
