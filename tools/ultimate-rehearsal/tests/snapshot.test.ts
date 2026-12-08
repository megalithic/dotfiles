import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import {
  ARTIFACT_TEXT,
  AT,
  buildFixture,
  fixtureRegistry,
  Note,
  type AutomationData,
  type BoardData,
  type BranchData,
  type FixtureInfo,
  type InboxData,
  type MemoryData,
  type TodosData,
} from '../fixture.ts';
import { canonical, guard } from '../paths.ts';
import { compare, fileHash, restore, snapshot, verify } from '../snapshot.ts';
import { documentValue, openReadOnly, tableRows, statement } from '../store.ts';

const work = mkdtempSync(join(tmpdir(), 'invented-rehearsal-'));

const source = join(work, 'source');

const saved = join(work, 'snapshot');

const restored = join(work, 'restored');

const home = join(work, 'home');

const previousHome = process.env.HOME;

let info: FixtureInfo;

let db: ReturnType<typeof openReadOnly>;

beforeAll(async () => {
  mkdirSync(home, { mode: 0o700 });
  process.env.HOME = home;
  info = await buildFixture(source);
  snapshot(source, saved);
  restore(saved, restored);
  db = openReadOnly(restored);
});

afterAll(() => {
  db?.close();
  process.env.HOME = previousHome;
  rmSync(work, { recursive: true, force: true });
});

function entry(id: number, conversation: number) {
  return statement<{ record: string }>(db, 'SELECT record FROM entries WHERE id=? AND conversation_id=?').get(
    id,
    conversation,
  );
}

test('fixture, native snapshot and restore compare every table row-by-row, with a complete manifest', () => {
  expect(compare(source, restored).equal).toBe(true);
  const manifest = verify(restored);
  expect(manifest.schemaVersion).toBe(2);
  expect(Object.keys(manifest.tables)).toEqual([
    'conversations',
    'document_revisions',
    'documents',
    'durable_metadata',
    'durable_schema',
    'entries',
    'record_ids',
    'submissions',
    'tasks',
  ]);
  expect(manifest.tables.conversations.rows).toBe(3);
  expect(manifest.tables.tasks.rows).toBe(1);
  expect(statSync(restored).mode & 0o777).toBe(0o700);
  expect(statSync(saved).mode & 0o777).toBe(0o700);
  expect(
    statement<{ n: number }>(db, "SELECT count(*) AS n FROM document_revisions WHERE kind='delta'").get()!.n,
  ).toBeGreaterThan(0);
});

test('branches and lineage preserve fork parent, intent, task-owned subagent, and resolving parent entries', () => {
  const rows = tableRows(db).conversations;
  const branch = JSON.parse(String(rows.find((row) => row.id === info.branch)!.record));
  expect(branch.parent).toEqual({ conversationId: info.root, at: info.parentEntry });
  expect(entry(branch.parent.at, branch.parent.conversationId)).toBeTruthy();
  expect(documentValue<BranchData>(db, 'lineage.branch', info.branch).branch).toEqual({
    from: info.root,
    at: info.parentEntry,
    intent: 'Invent a shade-bed plan',
  });
  const child = JSON.parse(String(rows.find((row) => row.id === info.subagent)!.record));
  expect(child.owner).toEqual({ conversationId: info.root, taskId: info.task });
  expect(rows.find((row) => row.id === info.subagent)!.owner_task_id).toBe(info.task);
  expect(tableRows(db).tasks.find((row) => row.id === info.task)).toBeTruthy();
});

test('question card and answer preserve board fields and asked/answered entry pointers', () => {
  const message = documentValue<BoardData>(db, 'board').messages[0];
  expect(message.state).toBe('answered');
  expect(message.answered).toEqual({ 0: 'Violet' });
  expect(message.questions[0]).toEqual({ text: 'Which bed?', kind: 'choice', options: [{ label: 'Violet' }] });

  for (const [id, kind] of [
    [message.entry, 'board.asked'],
    [message.answer!, 'board.answered'],
  ] as const) {
    const record = JSON.parse(entry(id, info.root)!.record);
    expect(record.kind).toBe(kind);
    expect(record.data).toEqual({ message: 1, from: info.branch });
  }
});

test('memory source resolves to the preserved decision entry', () => {
  const memory = documentValue<MemoryData>(db, 'lineage.memory').memories['morning-water'];
  expect(memory).toEqual({
    kind: 'decision',
    line: 'Water violet beds in the morning',
    body: 'Invented rule: water before the shade moves.',
    source: info.source,
    updated: AT,
  });
  const match = /^#(\d+)\/(\d+)$/.exec(memory.source)!;
  expect(entry(Number(match[2]), Number(match[1]))!.record).toContain('Water violet beds in the morning');
});

test('to-do survives with owner and open status', () => {
  expect(documentValue<TodosData>(db, 'todos')).toEqual({
    next: 2,
    items: [{ id: 1, text: 'Count the invented violet beds', owner: 'user', at: AT }],
  });
});

test('artifact reference and bytes survive, with a known sha256 and a relocated manifest mapping', () => {
  const manifest = verify(restored);
  const artifact = manifest.artifacts[0];
  expect(documentValue<InboxData>(db, 'inbox-items.items').items[0].path).toBe(info.artifact);
  expect(artifact.original).toBe(info.artifact);
  expect(readFileSync(join(restored, artifact.path), 'utf8')).toBe(ARTIFACT_TEXT);
  expect(artifact.sha256).toBe('edb27d61e66cd64e92cf13099a23cc10ce38aae5a8f5a1300760ce62f3dc7b94');
  expect(fileHash(join(restored, artifact.path))).toBe(artifact.sha256);
});

test('enabled automation is unchanged and remains dormant, not disabled to simulate safety', () => {
  const original = openReadOnly(source);

  try {
    const actual = documentValue<AutomationData>(db, 'ultimate.automations', 0);
    expect(actual).toEqual(documentValue<AutomationData>(original, 'ultimate.automations', 0));
    expect(actual.automations.A1.enabled).toBe(true);
    expect(actual.automations.A1.fires).toBe(0);
    expect(actual.automations.A1.runs).toEqual([]);
  } finally {
    original.close();
  }

  expect(existsSync(join(home, '.ultimate/automations'))).toBe(false);
});

test('read-only native storage fails closed on the pinned upstream migration INSERT', async () => {
  const before = fileHash(join(restored, 'state.sqlite'));

  await expect(openNodeSqliteStorage(join(restored, 'state.sqlite'), { mode: 'read-only' })).rejects.toThrow(
    'attempt to write a readonly database',
  );
  expect(fileHash(join(restored, 'state.sqlite'))).toBe(before);
});

test('read-only Harness rejects scheduling and writes on a disposable probe; restored SQLite bytes stay untouched', async () => {
  const before = fileHash(join(restored, 'state.sqlite'));
  const rows = tableRows(db);
  const probeDir = join(work, 'dormancy-probe');

  expect(rows.tasks[0].status).toBe('pending');
  expect(existsSync(info.marker)).toBe(false);
  mkdirSync(probeDir, { mode: 0o700 });
  copyFileSync(join(restored, 'state.sqlite'), join(probeDir, 'state.sqlite'));
  // The documented viewer API opens storage normally. Only the disposable probe may be opened writable.
  const storage = await openNodeSqliteStorage(join(probeDir, 'state.sqlite'));

  const harness = await Harness.open(
    storage,
    {
      registry: fixtureRegistry(),
      models: createModels(),
      readOnly: true,
    },
    context,
  );

  try {
    expect(() => harness.resume()).toThrow(/read-only/i);
    const root = await harness.root(context);
    await expect(
      root.commit((tx) => tx.appendEntry(Note, root.id, { data: { text: 'must not write' } }), context),
    ).rejects.toThrow(/read-only/i);
    await expect(root.waitForIdle(context)).rejects.toThrow(/read-only/i);
  } finally {
    await harness.close(context);
  }

  const probe = openReadOnly(probeDir);

  try {
    expect(tableRows(probe)).toEqual(rows);
    expect(tableRows(probe).tasks[0].status).toBe('pending');
  } finally {
    probe.close();
  }

  expect(tableRows(db)).toEqual(rows);
  expect(existsSync(info.marker)).toBe(false);
  expect(existsSync(join(restored, 'task-ran'))).toBe(false);
  expect(existsSync(join(probeDir, 'task-ran'))).toBe(false);
  expect(existsSync(join(home, '.ultimate/automations'))).toBe(false);
  expect(fileHash(join(restored, 'state.sqlite'))).toBe(before);
});

test('changed byte in SQLite or an artifact is refused before restore creates its target', () => {
  for (const file of ['state.sqlite', 'artifacts/1.txt']) {
    const path = join(saved, file);
    const bytes = readFileSync(path);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] ^= 1;
    writeFileSync(path, changed);

    try {
      expect(() => restore(saved, join(work, 'tampered'))).toThrow('Hash mismatch');
      expect(existsSync(join(work, 'tampered'))).toBe(false);
    } finally {
      writeFileSync(path, bytes);
    }
  }
});

test('snapshot and restore guard source and fresh targets after realpath, including forbidden symlink ancestors', () => {
  for (const area of ['.ultimate/projects', '.pi/agent/sessions']) {
    const forbidden = join(home, area);
    mkdirSync(forbidden, { recursive: true });
    const alias = join(work, area.includes('projects') ? 'alias-projects' : 'alias-sessions');
    symlinkSync(forbidden, alias);

    for (const path of [forbidden, join(forbidden, 'new/deeper'), alias, join(alias, 'new/deeper')]) {
      expect(() => guard(path)).toThrow('Forbidden');
      expect(() => snapshot(path, join(work, 'unused'))).toThrow('Forbidden');
      expect(() => snapshot(source, path)).toThrow('Forbidden');
      expect(() => restore(path, join(work, 'unused'))).toThrow('Forbidden');
      expect(() => restore(saved, path)).toThrow('Forbidden');
    }
  }

  expect(canonical(join(work, 'alias-projects/new'))).toBe(join(canonical(home), '.ultimate/projects/new'));
});
