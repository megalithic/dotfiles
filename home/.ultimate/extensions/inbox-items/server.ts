import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { defineDoc, defineExtension, defineTool, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { ConversationDocToken, ConversationId, Harness, JsonObject, Tx } from '@earendil-works/pi-durable';
import { int, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { add, DOCUMENT, DONE_ENTRY, done, doneText, find, initial, record, tellsAdder } from './lib.ts';
import type { State } from './lib.ts';

type Host = {
  harness(): Harness;
  doc(kind: string): ConversationDocToken<JsonObject> | undefined;
  invoke(name: string, action: string, args: unknown, signal: AbortSignal): Promise<unknown>;
  /** The part of Ultimate's core conversations service used here (`extensions/conversations/api.ts`). */
  need(api: { name: 'conversations' }): { concludedIn(tx: Tx): Promise<Set<ConversationId>> };
};
// `by.source` is the core's UI attribution: `person` for a click, `agent` for a page an agent drives, `app` for reads.
type ActionContext = { host: Host; signal: AbortSignal; by?: { source?: string } };

export const Items = defineDoc<State>({
  kind: DOCUMENT,
  checkpointWhen: () => false,
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial,
});
export const docs = [Items];

const run = promisify(execFile);
async function openArtifact(args: unknown, { host, signal }: ActionContext, reveal: boolean) {
  const item = await host.harness().commit(async (tx) => {
    const state = await tx.doc(Items, ROOT_CONVERSATION_ID);
    return { ...find(state, record(args).id) };
  }, context);
  if (item.kind !== 'artifact' || !item.path) throw new Error('This inbox item is not an artifact');
  const path =
    item.path === '~' ? homedir() : item.path.startsWith('~/') ? join(homedir(), item.path.slice(2)) : item.path;
  await run('open', reveal ? ['-R', path] : [path], { signal, timeout: 30_000 });
  return { id: item.id };
}

/** Whether `id` or a conversation that owns it (a subagent's parent) was concluded, as coding-tools checks. */
async function concluded(host: Host, tx: Tx, id: ConversationId) {
  const ended = await host.need({ name: 'conversations' }).concludedIn(tx);
  for (
    let at: ConversationId | undefined = id;
    at !== undefined;
    at = (await tx.conversation(at))?.owner?.conversationId
  )
    if (ended.has(at)) return true;
  return false;
}

export const userActions = ['add', 'done', 'open', 'reveal'];
export const actions = {
  async add(args: unknown, { host }: ActionContext) {
    return host
      .harness()
      .commit(async (tx) => add(await tx.doc(Items, ROOT_CONVERSATION_ID), args, ROOT_CONVERSATION_ID, Date.now()), context);
  },
  async done(args: unknown, { host, signal, by }: ActionContext) {
    const id = record(args).id;
    const harness = host.harness();
    const before = find((await harness.snapshot(Items, ROOT_CONVERSATION_ID, context)) ?? initial(), id);
    const adder = tellsAdder(before, by?.source)
      ? await harness.conversation(before.conversation as ConversationId, context)
      : undefined;
    // Only for a concluded adder; a missing @ultimate must not make Done fail.
    const ultimate = adder
      ? await host
          .invoke('subagents', 'standing', { name: 'ultimate' }, signal)
          .then((standing) => harness.conversation(standing as ConversationId, context))
          .catch(() => undefined)
      : undefined;
    return harness.commit(async (tx) => {
      const state = await tx.doc(Items, ROOT_CONVERSATION_ID);
      const first = find(state, id).done === undefined;
      const item = done(state, id, Date.now());
      if (!first || !adder) return item;
      const entry = { kind: DONE_ENTRY, data: { id: item.id, title: item.title, conversation: item.conversation } };
      const requestId = `${DONE_ENTRY}:${item.id}`;
      if (!(await concluded(host, tx, adder.id)))
        await adder.admit(tx, {
          type: 'input',
          requestId,
          whenBusy: 'followUp',
          entry,
          content: doneText(item, false),
        });
      else if (ultimate)
        await ultimate.admit(tx, {
          type: 'write',
          requestId,
          entry: { ...entry, model: [{ role: 'user', content: doneText(item, true), timestamp: Date.now() }] },
        });
      return item;
    }, context);
  },
  async open(args: unknown, ctx: ActionContext) {
    return openArtifact(args, ctx, false);
  },
  async reveal(args: unknown, ctx: ActionContext) {
    return openArtifact(args, ctx, true);
  },
};

export default function inboxItems(host: Host) {
  return defineExtension({
    name: 'inbox-items',
    tools: [
      defineTool({
        name: 'inbox',
        description:
          "Put something in the project's Inbox for the user to return to: an action they must take later that needs no answer, an artifact you made (path), or a shareable link (url). Anything needing their answer stays a question message. add {kind, title, text, url?, path?, key?}; a repeated key returns its existing item. done {id} marks it complete; list returns open items. Items stay until Done. Use a stable key when retrying an add.",
        parameters: obj({
          action: { ...oneOf(['add', 'done', 'list'] as const), type: 'string' },
          kind: opt({ ...oneOf(['action', 'artifact', 'link'] as const), type: 'string' }),
          title: opt(str()),
          text: opt(str()),
          url: opt(str()),
          path: opt(str()),
          key: opt(str()),
          id: opt(int({ minimum: 1 })),
        }),
        // A key is optional, so an interrupted keyless add must not replay.
        replay: 'unsafe',
        async execute(args, api, ctx) {
          let conversation = api.conversationId;
          if (args.action === 'add') {
            // Same by-kind lookup as Ultimate's actingAs helper; no cross-clone runtime import.
            const sideDoc = host.doc('sidechat');
            const side = sideDoc && (await host.harness().snapshot(sideDoc, conversation, ctx));
            if (typeof side?.of === 'number') conversation = side.of as ConversationId;
          }
          const result = await api.commit(async (tx) => {
            const state = await tx.doc(Items, ROOT_CONVERSATION_ID);
            if (args.action === 'add')
              return add(state, args, conversation, Date.now(), conversation === api.conversationId ? api.callId : undefined);
            if (args.action === 'done') return done(state, args.id, Date.now());
            return state.items.filter((item) => item.done === undefined).map((item) => ({ ...item }));
          }, ctx);
          return { output: [{ type: 'text', text: JSON.stringify(result) }] };
        },
      }),
    ],
  });
}
