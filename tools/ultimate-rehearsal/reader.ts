import { Type } from 'typebox';
import type { ConversationRecord } from '@earendil-works/pi-durable';
import type { BoardData, BranchData, MemoryData, TodosData } from './fixture.ts';
import { verify } from './snapshot.ts';
import { documentValue, openReadOnly, statement } from './store.ts';

export const Query = Type.Object(
  {
    operation: Type.Union(
      ['conversations', 'lineage', 'search', 'memories', 'todos', 'questions'].map((value) => Type.Literal(value)),
    ),
    conversation: Type.Optional(Type.Integer({ minimum: 1 })),
    text: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  { additionalProperties: false },
);

export type SnapshotQuery = Type.Static<typeof Query>;

/** No Harness, task registry, automation loader or SQL operation is exposed to the model. */
export class SnapshotReader {
  readonly connection: ReturnType<typeof openReadOnly>;

  constructor(dir: string) {
    verify(dir);
    this.connection = openReadOnly(dir);
  }

  close(): void {
    this.connection.close();
  }

  resolves(citation: string): boolean {
    const match = /^#([1-9]\d*)\/([1-9]\d*)$/.exec(citation);

    if (!match) return false;

    return !!statement<{ id: number }>(this.connection, 'SELECT id FROM entries WHERE conversation_id=? AND id=?').get(
      Number(match[1]),
      Number(match[2]),
    );
  }

  private cite(conversation: number, entry: number): string {
    const citation = `#${conversation}/${entry}`;

    if (!this.resolves(citation)) throw new Error('Unresolvable citation');

    return citation;
  }

  private evidence(conversation: number, document?: string): string {
    const row = document
      ? statement<{ id: number }>(
          this.connection,
          "SELECT id FROM entries WHERE conversation_id=? AND json_extract(record, '$.data.document')=? ORDER BY id DESC LIMIT 1",
        ).get(conversation, document)
      : statement<{ id: number }>(
          this.connection,
          'SELECT id FROM entries WHERE conversation_id=? ORDER BY id LIMIT 1',
        ).get(conversation);

    if (!row) throw new Error('No supporting entry in this synthetic fixture');

    return this.cite(conversation, row.id);
  }

  conversations() {
    return statement<{ record: string }>(this.connection, 'SELECT record FROM conversations ORDER BY id')
      .all()
      .map((row) => {
        const conversation: ConversationRecord = JSON.parse(row.record);

        return { ...conversation, citations: [this.evidence(conversation.id)] };
      });
  }

  lineage(id: number) {
    const chain: { conversation: ConversationRecord; branch?: BranchData['branch']; citations: string[] }[] = [];
    const seen = new Set<number>();
    let next: number | undefined = id;

    while (next !== undefined) {
      if (seen.has(next)) throw new Error('Cycle in lineage');
      seen.add(next);

      const row = statement<{ record: string }>(this.connection, 'SELECT record FROM conversations WHERE id=?').get(
        next,
      );

      if (!row) throw new Error('Unknown conversation');
      const conversation: ConversationRecord = JSON.parse(row.record);

      const hasBranch = statement<{ id: number }>(
        this.connection,
        'SELECT id FROM documents WHERE kind=? AND owner_id=? AND retired_at IS NULL',
      ).get(JSON.stringify('lineage.branch'), next);

      const branch = hasBranch ? documentValue<BranchData>(this.connection, 'lineage.branch', next).branch : undefined;
      const citations = [this.evidence(next)];

      if (conversation.parent) citations.push(this.cite(conversation.parent.conversationId, conversation.parent.at));
      chain.push({ conversation, branch, citations });
      next = conversation.parent?.conversationId ?? conversation.owner?.conversationId;
    }

    return chain;
  }

  search(text: string) {
    if (!text.trim()) throw new Error('Search requires nonempty text');

    return statement<{ id: number; conversation_id: number; record: string }>(
      this.connection,
      'SELECT id, conversation_id, record FROM entries WHERE instr(lower(record), lower(?))>0 ORDER BY id LIMIT 50',
    )
      .all(text)
      .map((row) => ({ entry: JSON.parse(row.record), citations: [this.cite(row.conversation_id, row.id)] }));
  }

  memories() {
    return Object.entries(documentValue<MemoryData>(this.connection, 'lineage.memory').memories).map(
      ([slug, memory]) => {
        if (!this.resolves(memory.source)) throw new Error('Memory source does not resolve');

        return { slug, ...memory, citations: [memory.source] };
      },
    );
  }

  todos() {
    return documentValue<TodosData>(this.connection, 'todos').items.map((item) => ({
      ...item,
      citations: [this.evidence(1, 'todos')],
    }));
  }

  questions() {
    return documentValue<BoardData>(this.connection, 'board').messages.map((message) => ({
      ...message,
      citations: [this.cite(1, message.entry), ...(message.answer ? [this.cite(1, message.answer)] : [])],
    }));
  }

  query(input: SnapshotQuery) {
    switch (input.operation) {
      case 'conversations':
        return this.conversations();
      case 'lineage':
        if (!input.conversation) throw new Error('Lineage requires a conversation');

        return this.lineage(input.conversation);
      case 'search':
        return this.search(input.text ?? '');
      case 'memories':
        return this.memories();
      case 'todos':
        return this.todos();
      case 'questions':
        return this.questions();
      default:
        throw new Error('Unknown snapshot operation');
    }
  }
}
