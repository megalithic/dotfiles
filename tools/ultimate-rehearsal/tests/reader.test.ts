import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rehearse, fileHash } from '../snapshot.ts';
import { SnapshotReader } from '../reader.ts';
import { statement } from '../store.ts';

const work = mkdtempSync(join(tmpdir(), 'invented-reader-'));

let reader: SnapshotReader;

let before: string;

const restored = join(work, 'run/restored');

const previousHome = process.env.HOME;

beforeAll(async () => {
  const home = join(work, 'home');
  mkdirSync(home, { mode: 0o700 });
  process.env.HOME = home;
  await rehearse(join(work, 'run'));
  before = fileHash(join(restored, 'state.sqlite'));
  reader = new SnapshotReader(restored);
});

afterAll(() => {
  reader?.close();
  process.env.HOME = previousHome;
  rmSync(work, { recursive: true, force: true });
});

test('reader operations return supporting entry citations, including delta-backed documents', () => {
  const conversations = reader.query({ operation: 'conversations' });
  expect(conversations).toHaveLength(3);

  for (const result of [
    conversations,
    reader.query({ operation: 'lineage', conversation: reader.conversations()[1].id }),
    reader.query({ operation: 'lineage', conversation: reader.conversations()[2].id }),
    reader.query({ operation: 'search', text: 'violet' }),
    reader.query({ operation: 'memories' }),
    reader.query({ operation: 'todos' }),
    reader.query({ operation: 'questions' }),
  ]) {
    expect(result.length).toBeGreaterThan(0);

    for (const row of result) {
      expect(row.citations.length).toBeGreaterThan(0);

      for (const citation of row.citations) expect(reader.resolves(citation)).toBe(true);
    }
  }

  expect(reader.memories()[0].line).toBe('Water violet beds in the morning');
  expect(reader.todos()[0].text).toBe('Count the invented violet beds');
  expect(reader.questions()[0].answered).toEqual({ 0: 'Violet' });
  expect(reader.lineage(reader.conversations()[1].id)[0].branch?.intent).toBe('Invent a shade-bed plan');
  expect(reader.search('inexistent invented word')).toEqual([]);
});

test('reader uses query_only and a read-only connection; attempted writes fail and hash stays unchanged', () => {
  expect(statement<{ query_only: number }>(reader.connection, 'PRAGMA query_only').get()!.query_only).toBe(1);
  expect(() => reader.connection.exec('DELETE FROM entries')).toThrow();
  reader.connection.exec('PRAGMA query_only=OFF');
  expect(() => reader.connection.exec('DELETE FROM entries')).toThrow();
  reader.connection.exec('PRAGMA query_only=ON');
  expect(fileHash(join(restored, 'state.sqlite'))).toBe(before);
});
