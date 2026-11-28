import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import type { JsonValue } from '@earendil-works/chord/json';
import { defineDoc, defineExtension, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { ConversationDocToken, ConversationId, Cursor, Harness, JsonObject, Tx } from '@earendil-works/pi-durable';
import { add, done } from '../inbox-items/lib.ts';
import type { State as InboxState } from '../inbox-items/lib.ts';
import {
  answerOf,
  closeTells,
  DOCUMENT,
  frameTell,
  inboxKey,
  initial,
  parseId,
  parseTell,
  statusOf,
  threadUrl,
  titleOf,
} from './lib.ts';
import type { Entry, OpenQuestion, State } from './lib.ts';

type Context = typeof context;
type Event = { kind: string; data: { conversations: number[] } };
// Only public host capabilities and services by name; no runtime imports from the Ultimate clone.
type Host = {
  harness(): Harness;
  system(): { process: { url: string } } | Promise<{ process: { url: string } }>;
  conversations(): { id: number; busy: boolean }[];
  doc(kind: string): ConversationDocToken<JsonObject> | undefined;
  need<S>(api: { name: string; service?: S }): S;
  react(name: string, events: readonly unknown[], handler: (tx: Tx, event: Event) => Promise<void>, options?: { from: 'now' }): void;
};
/** `extensions/side-chat/api.ts` SideChatService. */
type SideChat = { open(text: string, options: { title?: string }, ctx: Context): Promise<{ id: ConversationId }> };
/** The part of `extensions/messages/api.ts` MessagesService used here. */
type Messages = { openQuestions(ctx: Context): Promise<OpenQuestion[]> };

/** The conversations extension's public `conversations.concluded` event token (`extensions/conversations/refs.ts`). */
const CONCLUDED = 'event.conversations.concluded';
const Concluded = { name: 'conversations.concluded', kind: CONCLUDED, version: 1, is: (event: { kind?: string }) => event?.kind === CONCLUDED };

export const Tells = defineDoc<State>({
  kind: DOCUMENT,
  checkpointWhen: () => false,
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial,
});
export const docs = [Tells];
export const userActions = ['tell'];
export const pollActions = ['status'];

function inboxDoc(host: Host) {
  const token = host.doc('inbox-items.items');
  if (!token) throw new Error('The inbox-items extension is not loaded');
  return token as unknown as ConversationDocToken<InboxState & JsonObject>;
}

const baseUrl = async (host: Host) => (await host.system()).process.url;

/** The side chat's newest own answer, scanning back no further than its fork point. */
async function lastAnswer(host: Host, side: number) {
  let cursor: Cursor | undefined;
  do {
    const page = await host
      .harness()
      .commit((tx) => tx.scanEntries({ conversationId: side as ConversationId, order: 'descending' }, 50, cursor), context);
    const entries = page.items as unknown as Entry[];
    const text = answerOf(entries, side);
    if (text !== undefined || entries.some((entry) => entry.conversationId !== side)) return text;
    cursor = page.next;
  } while (cursor);
  return undefined;
}

// One Tell per id at a time in this process, so a quick retry joins the first open instead of forking twice.
const opening = new Map<string, Promise<JsonValue>>();

async function tell(host: Host, args: JsonValue) {
  const { id, text } = parseTell(args);
  const base = await baseUrl(host);
  const known = (await host.harness().snapshot(Tells, ROOT_CONVERSATION_ID, context))?.tells[id];
  if (known) return { conversation: known.conversation, url: threadUrl(base, known.conversation), existing: true };
  const title = titleOf(text);
  const { id: side } = await host.need<SideChat>({ name: 'side-chat' }).open(frameTell(text), { title }, context);
  const url = threadUrl(base, side);
  await host.harness().commit(async (tx) => {
    (await tx.doc(Tells, ROOT_CONVERSATION_ID)).tells[id] = { conversation: side, at: Date.now(), title };
    add(
      await tx.doc(inboxDoc(host), ROOT_CONVERSATION_ID),
      { kind: 'link', key: inboxKey(id), title, text: `Shade Tell, answered in side chat #${side}.\n\n${text}`, url },
      // Like inbox-items' own HTTP add: the root, not the side chat, whose follow-up could not fork a side chat again.
      ROOT_CONVERSATION_ID,
      Date.now(),
    );
  }, context);
  return { conversation: side, url, existing: false };
}

export const actions = {
  /** `{id, text}` → `{conversation, url, existing}`: open (or find) the Tell's side chat and its Inbox item. */
  async tell(args: JsonValue, { host }: { host: Host }) {
    const id = parseTell(args).id;
    const pending = opening.get(id);
    if (pending) return pending;
    const run = tell(host, args).finally(() => opening.delete(id));
    opening.set(id, run);
    return run;
  },
  /** `{id}` → `{state: 'working'|'answered'|'question'|'closed', conversation, url, text?, message?}`. */
  async status(args: JsonValue, { host }: { host: Host }) {
    const id = parseId(args);
    const found = (await host.harness().snapshot(Tells, ROOT_CONVERSATION_ID, context))?.tells[id];
    if (!found) throw new Error(`No Shade Tell ${id}`);
    const [base, questions, answer] = await Promise.all([
      baseUrl(host),
      host.need<Messages>({ name: 'messages' }).openQuestions(context),
      lastAnswer(host, found.conversation),
    ]);
    const busy = host.conversations().find((conversation) => conversation.id === found.conversation)?.busy ?? false;
    return statusOf({ tell: found, base, busy, questions, answer });
  },
};

export default function shade(host: Host) {
  // 4b: discarding or injecting a Tell's side chat concludes it; its Inbox item completes in the same commit.
  host.react(
    'close-tells',
    [Concluded],
    async (tx, event) => {
      if (event.kind !== CONCLUDED) return;
      const closed = closeTells(await tx.doc(Tells, ROOT_CONVERSATION_ID), event.data.conversations, Date.now());
      if (!closed.length) return;
      const inbox = await tx.doc(inboxDoc(host), ROOT_CONVERSATION_ID);
      for (const id of closed) {
        const item = inbox.items.find((candidate) => candidate.key === inboxKey(id));
        if (item && item.done === undefined) done(inbox, item.id, Date.now());
      }
    },
    { from: 'now' },
  );
  return defineExtension({ name: 'shade' });
}
