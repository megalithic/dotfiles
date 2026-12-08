import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { apply, type Op } from '@earendil-works/chord/delta';
import type { JsonValue } from '@earendil-works/chord/json';
import { containedFile, guard } from './paths.ts';

export type Row = Record<string, string | number | null>;

export type DocRow = { id: number; kind: string; owner_id: number; scope_kind: string };

type StatementResult<T extends object> = Omit<StatementSync, 'get' | 'all'> & {
  get(...params: SQLInputValue[]): T | undefined;
  all(...params: SQLInputValue[]): T[];
};

/** Static SELECT row contracts for this pinned synthetic schema; no user SQL enters here. */
export function statement<T extends object>(db: DatabaseSync, sql: string): StatementResult<T> {
  // SAFETY: callers supply static SELECT columns and their row contracts; SQLite supplies the native statement methods.
  return db.prepare(sql) as StatementResult<T>;
}

export function openReadOnly(dir: string): DatabaseSync {
  guard(dir);
  const db = new DatabaseSync(containedFile(dir, 'state.sqlite'), { readOnly: true, allowExtension: false });
  db.exec('PRAGMA query_only=ON');

  return db;
}

export type TableRows = Record<string, Row[]>;

export function tableRows(db: DatabaseSync) {
  const tables = statement<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all();

  const result: TableRows = {};

  for (const { name } of tables) {
    if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected table name');
    result[name] = statement<Row>(db, `SELECT * FROM "${name}"`)
      .all()
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }

  return result;
}

/** The latest base followed by its deltas, not just the last revision's JSON. */
export function documentValue<T extends JsonValue>(db: DatabaseSync, kind: string, owner = 1): T {
  const doc = statement<DocRow>(
    db,
    'SELECT id, kind, owner_id, scope_kind FROM documents WHERE kind=? AND owner_id=? AND retired_at IS NULL',
  ).get(JSON.stringify(kind), owner);

  if (!doc) throw new Error(`Missing document: ${kind}`);

  const base = statement<{ seq: number; version: number; content: string }>(
    db,
    "SELECT seq, version, content FROM document_revisions WHERE document_id=? AND kind='base' ORDER BY seq DESC LIMIT 1",
  ).get(doc.id);

  if (!base) throw new Error('Missing document base');
  let value: JsonValue = JSON.parse(base.content);

  const revisions = statement<{ kind: string; version: number; content: string }>(
    db,
    'SELECT kind, version, content FROM document_revisions WHERE document_id=? AND seq>? ORDER BY seq',
  ).all(doc.id, base.seq);

  for (const revision of revisions) {
    if (revision.kind !== 'delta' || revision.version !== base.version) throw new Error('Invalid revision boundary');
    const ops: Op[] = JSON.parse(revision.content);
    value = apply(value, ops);
  }

  // SAFETY: the caller selects a known synthetic document kind; its native definition supplies T.
  return value as T;
}
