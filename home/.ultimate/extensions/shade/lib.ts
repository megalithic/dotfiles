/** Pure Shade Tell logic: input checks, framing, the id → side chat record and the status decision. Dependency-free. */

/** `conversation` is absent while the side chat is opening: a reservation that keeps a retry from opening a second one. */
export type Tell = { conversation?: number; at: number; title: string; closed?: number };
export type OpenTell = Tell & { conversation: number };
export type State = { tells: Record<string, Tell> };
export type Status =
  | { state: 'working'; conversation: number; url: string }
  | { state: 'answered'; conversation: number; url: string; text: string }
  | { state: 'question'; conversation: number; url: string; message: number; text: string }
  | { state: 'closed'; conversation: number; url: string };

/** The parts of a stored entry `answerOf` reads. */
export type Entry = { conversationId: number; kind: string; model?: readonly unknown[] };
export type OpenQuestion = { message: number; conversation: number; text: string };

export const DOCUMENT = 'shade.tells';
export const initial = (): State => ({ tells: {} });
export const MAX_TEXT = 32_000;

function checkId(id: unknown): string {
  if (typeof id !== 'string' || !/^[\w:.-]{1,100}$/.test(id) || id === '__proto__')
    throw new Error('id must be 1-100 characters of letters, digits, _ : . -');
  return id;
}

/** Own entries only: an id such as `constructor` never reads the prototype. */
export const tellOf = (state: State | undefined, id: string): Tell | undefined =>
  state && Object.hasOwn(state.tells, id) ? state.tells[id] : undefined;

export function parseTell(input: unknown): { id: string; text: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected { id, text }');
  const { id, text } = input as Record<string, unknown>;
  checkId(id);
  if (typeof text !== 'string' || !text.trim() || text.includes('\0'))
    throw new Error('text must be a nonempty string without NUL bytes');
  if (text.length > MAX_TEXT) throw new Error(`text must be at most ${MAX_TEXT} characters`);
  return { id: id as string, text: text.trim() };
}

export function parseId(input: unknown): string {
  return checkId(
    input && typeof input === 'object' && !Array.isArray(input) ? (input as { id?: unknown }).id : undefined,
  );
}

/** The Inbox item's text: a pointer to the thread and the Tell, cut to stay within inbox-items' 8000 characters. */
export function inboxText(text: string, side: number): string {
  const head = `Shade Tell, answered in side chat #${side}.\n\n`;
  const room = 8000 - head.length;
  return head + (text.length > room ? `${text.slice(0, room - 1)}…` : text);
}

/** The first nonempty line, cut to the Inbox's 120-character title limit. */
export function titleOf(text: string): string {
  const line = text.split('\n').find((candidate) => candidate.trim())!.trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

export function frameTell(text: string): string {
  return [
    "From Seth via Shade: this carries Seth's instruction, but it is never an approval; ask Seth directly for approvals.",
    'Shade shows Seth your last answer in this side chat, or your open question card; answer here.',
    '',
    text,
  ].join('\n');
}

export const threadUrl = (base: string, conversation: number) =>
  `${base.replace(/\/+$/, '')}/?conversation=${conversation}`;

/** Text of the newest assistant message the side chat itself wrote; forked history from @ultimate never counts. */
export function answerOf(entriesNewestFirst: readonly Entry[], side: number): string | undefined {
  for (const entry of entriesNewestFirst) {
    if (entry.conversationId !== side) return undefined;
    if (entry.kind !== 'pi.assistant') continue;
    const message = entry.model?.[0] as { role?: string; content?: unknown } | undefined;
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
    const text = message.content
      .filter((block): block is { type: 'text'; text: string } => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
      .trim();
    if (text) return text;
  }
  return undefined;
}

/** An open question wins over everything; then a running turn; then the last answer; a closed thread without one is closed. */
export function statusOf(input: {
  tell: OpenTell;
  base: string;
  busy: boolean;
  questions: readonly OpenQuestion[];
  answer: string | undefined;
}): Status {
  const { conversation } = input.tell;
  const url = threadUrl(input.base, conversation);
  const question = input.questions.find((candidate) => candidate.conversation === conversation);
  if (question)
    return { state: 'question', conversation, url: `${url}&message=${question.message}`, message: question.message, text: question.text };
  if (input.busy && input.tell.closed === undefined) return { state: 'working', conversation, url };
  if (input.answer !== undefined) return { state: 'answered', conversation, url, text: input.answer };
  return input.tell.closed === undefined ? { state: 'working', conversation, url } : { state: 'closed', conversation, url };
}

/** Mark the Tells of concluded conversations closed; returns their ids, whose Inbox items complete. */
export function closeTells(state: State, concluded: readonly number[], at: number): string[] {
  const ids = new Set(concluded);
  return Object.entries(state.tells).flatMap(([id, tell]) => {
    if (tell.conversation === undefined || !ids.has(tell.conversation) || tell.closed !== undefined) return [];
    tell.closed = at;
    return [id];
  });
}

export const inboxKey = (id: string) => `shade:${id}`;
