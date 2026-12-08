import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, defineDoc, defineEntry, defineTask, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { privateDirectory } from './paths.ts';

export const SYNTHETIC = 'invented-garden-fixture-v1';

export const ARTIFACT_TEXT = 'Invented garden plan: violet beds need morning water.\n';

export const AT = 1700000000000;

export const Note = defineEntry<{ text: string; document?: string }>('rehearsal.evidence');

export const Asked = defineEntry<{ message: number; from: number }>('board.asked');

export const Answered = defineEntry<{ message: number; from: number }>('board.answered');

export type BranchData = { branch?: { from: number; at: number; intent: string } };

export type MemoryData = {
  memories: Record<string, { kind: 'decision'; line: string; body: string; source: string; updated: number }>;
};

export type BoardData = {
  next: number;
  messages: {
    id: number;
    from: number | 'user';
    to: number | 'user';
    text: string;
    at: number;
    reply: boolean;
    state: 'sent' | 'answered';
    entry: number;
    answer?: number;
    questions: { text: string; kind: 'choice'; options: { label: string }[] }[];
    answered?: Record<string, string>;
  }[];
};

export type TodosData = {
  next: number;
  items: { id: number; text: string; owner: 'user'; at: number; done?: number }[];
};

export type InboxData = {
  next: number;
  items: {
    id: number;
    kind: 'artifact';
    title: string;
    text: string;
    path: string;
    conversation: number;
    at: number;
  }[];
};

export type AutomationData = {
  next: number;
  automations: Record<
    string,
    {
      id: string;
      name: string;
      enabled: boolean;
      createdAt: number;
      updatedAt: number;
      schedule: { kind: 'every'; ms: number };
      prompt: string;
      subscribers: number[];
      runs: [];
      fires: number;
      nextAt: number;
    }
  >;
};

const common = {
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  checkpointWhen: () => false,
} as const;

export const Branch = defineDoc<BranchData>({ ...common, kind: 'lineage.branch', initial: () => ({}) });

export const Memory = defineDoc<MemoryData>({ ...common, kind: 'lineage.memory', initial: () => ({ memories: {} }) });

export const Board = defineDoc<BoardData>({ ...common, kind: 'board', initial: () => ({ next: 1, messages: [] }) });

export const Todos = defineDoc<TodosData>({ ...common, kind: 'todos', initial: () => ({ next: 1, items: [] }) });

export const Inbox = defineDoc<InboxData>({
  ...common,
  kind: 'inbox-items.items',
  initial: () => ({ next: 1, items: [] }),
});

export const Automations = defineDoc<AutomationData>({
  kind: 'ultimate.automations',
  version: 3,
  scope: 'session',
  checkpointWhen: () => false,
  initial: () => ({ next: 1, automations: {} }),
});

/** Real executable phase, deliberately never scheduled by the fixture builder. */
export const MarkerTask = defineTask<{ marker: string }, { phase: 'write' }, null>({
  name: 'rehearsal.marker',
  version: 1,
  initial: () => ({ phase: 'write' }),
  phases: {
    write: async (task, runtime, ctx) => {
      writeFileSync(task.input.marker, 'TASK RAN\n', { mode: 0o600 });
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), ctx);
    },
  },
  abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx),
});

export function fixtureRegistry() {
  const registry = createRegistry();
  registry.install({ name: 'rehearsal', tasks: [MarkerTask] });

  return registry;
}

export type FixtureInfo = {
  synthetic: string;
  root: number;
  branch: number;
  subagent: number;
  parentEntry: number;
  task: number;
  marker: string;
  artifact: string;
  source: string;
};

export async function buildFixture(output: string): Promise<FixtureInfo> {
  const dir = privateDirectory(output);
  const artifact = join(dir, 'garden-plan.txt');
  const marker = join(dir, 'task-ran');
  writeFileSync(artifact, ARTIFACT_TEXT, { mode: 0o600 });
  const storage = await openNodeSqliteStorage(join(dir, 'state.sqlite'));
  const harness = await Harness.open(storage, { registry: fixtureRegistry(), models: createModels() }, context);

  try {
    // No submit(), wait() or resume(): commits alone do not start the scheduler.
    const root = await harness.root(context, {});

    const parent = await root.commit(
      (tx) =>
        tx.appendEntry(Note, root.id, {
          data: { text: 'Entirely invented Garden planner. Water violet beds in the morning.' },
        }),
      context,
    );

    const fork = await root.fork(parent.id, { ownership: { kind: 'ownerless' } }, context);
    await fork.commit(async (tx) => {
      (await tx.doc(Branch, fork.id)).branch = { from: root.id, at: parent.id, intent: 'Invent a shade-bed plan' };
      await tx.appendEntry(Note, fork.id, { data: { text: 'Invent a shade-bed plan', document: 'lineage.branch' } });
    }, context);

    const created = await root.commit(async (tx) => {
      const task = await tx.createTask(MarkerTask, { marker }, { ownership: { kind: 'conversation' } });
      const child = await tx.createConversation({ ownership: { kind: 'task', taskId: task } });
      await tx.appendEntry(Note, child.id, { data: { text: 'Invented helper: count violet beds.' } });

      return { task, child: child.id };
    }, context);

    // First commit creates bases. The next commit exercises actual native delta reconstruction.
    await root.commit(async (tx) => {
      await tx.doc(Memory, root.id);
      await tx.doc(Board, root.id);
      await tx.doc(Todos, root.id);
      await tx.doc(Inbox, root.id);
      await tx.doc(Automations);
    }, context);
    const source = `#${root.id}/${parent.id}`;
    await root.commit(async (tx) => {
      (await tx.doc(Memory, root.id)).memories['morning-water'] = {
        kind: 'decision',
        line: 'Water violet beds in the morning',
        body: 'Invented rule: water before the shade moves.',
        source,
        updated: AT,
      };
      const asked = await tx.appendEntry(Asked, root.id, { data: { message: 1, from: fork.id } });
      const board = await tx.doc(Board, root.id);
      board.next = 2;
      board.messages.push({
        id: 1,
        from: fork.id,
        to: 'user',
        text: 'Invented question: which bed?',
        at: AT,
        reply: true,
        state: 'sent',
        entry: asked.id,
        questions: [{ text: 'Which bed?', kind: 'choice', options: [{ label: 'Violet' }] }],
      });
      const todos = await tx.doc(Todos, root.id);
      todos.next = 2;
      todos.items.push({ id: 1, text: 'Count the invented violet beds', owner: 'user', at: AT });
      await tx.appendEntry(Note, root.id, {
        data: { document: 'todos', text: 'To-do: Count the invented violet beds' },
      });
      const inbox = await tx.doc(Inbox, root.id);
      inbox.next = 2;
      inbox.items.push({
        id: 1,
        kind: 'artifact',
        title: 'Invented garden plan',
        text: 'Synthetic local artifact',
        path: artifact,
        conversation: root.id,
        at: AT,
      });
      await tx.appendEntry(Note, root.id, {
        data: { document: 'inbox-items.items', text: 'Saved invented garden plan.' },
      });
      const automations = await tx.doc(Automations);
      automations.next = 2;
      automations.automations.A1 = {
        id: 'A1',
        name: 'Invented watering reminder',
        enabled: true,
        createdAt: AT,
        updatedAt: AT,
        schedule: { kind: 'every', ms: 60000 },
        prompt: 'Invent a watering reminder',
        subscribers: [root.id],
        runs: [],
        fires: 0,
        nextAt: AT + 60000,
      };
    }, context);
    await root.commit(async (tx) => {
      const answer = await tx.appendEntry(Answered, root.id, { data: { message: 1, from: fork.id } });
      const message = (await tx.doc(Board, root.id)).messages[0];
      message.state = 'answered';
      message.answer = answer.id;
      message.answered = { 0: 'Violet' };
    }, context);

    const info: FixtureInfo = {
      synthetic: SYNTHETIC,
      root: root.id,
      branch: fork.id,
      subagent: created.child,
      parentEntry: parent.id,
      task: created.task,
      marker,
      artifact,
      source,
    };

    writeFileSync(join(dir, 'fixture.json'), `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });

    if (existsSync(marker)) throw new Error('Fixture accidentally scheduled its pending task');

    return info;
  } finally {
    await harness.close(context);
  }
}
