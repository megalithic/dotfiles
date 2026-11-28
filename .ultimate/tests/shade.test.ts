import { describe, expect, test } from 'bun:test';
import {
  answerOf,
  closeTells,
  frameTell,
  inboxText,
  initial,
  parseTell,
  statusOf,
  tellOf,
  titleOf,
} from '../../home/.ultimate/extensions/shade/lib.ts';

const base = 'http://127.0.0.1:4749/';
const assistant = (conversationId: number, text: string) => ({
  conversationId,
  kind: 'pi.assistant',
  model: [{ role: 'assistant', content: [{ type: 'text', text }] }],
});

describe('shade', () => {
  test('frames a Tell as an instruction, never an approval, and titles it by its first line', () => {
    expect(parseTell({ id: 'tell-1', text: '\n  Check the build\nthen report' })).toEqual({
      id: 'tell-1',
      text: 'Check the build\nthen report',
    });
    expect(() => parseTell({ id: 'bad id', text: 'x' })).toThrow('id must be');
    expect(() => parseTell({ id: 'a', text: '  ' })).toThrow('nonempty');
    expect(titleOf('Check the build\nthen report')).toBe('Check the build');
    expect(titleOf('x'.repeat(200))).toHaveLength(120);
    const long = inboxText('y'.repeat(32_000), 9);
    expect(long).toHaveLength(8000);
    expect(long).toStartWith('Shade Tell, answered in side chat #9.\n\nyyy');
    expect(frameTell('Check the build')).toStartWith(
      "From Seth via Shade: this carries Seth's instruction, but it is never an approval",
    );
    expect(frameTell('Check the build')).toEndWith('\n\nCheck the build');
  });

  test('reads only the side chat’s own answer, never forked @ultimate history', () => {
    const newestFirst = [
      { conversationId: 9, kind: 'pi.toolResult' },
      assistant(9, 'Done: build is green.'),
      { conversationId: 9, kind: 'pi.user' },
      assistant(1, 'An older @ultimate answer'),
    ];
    expect(answerOf(newestFirst, 9)).toBe('Done: build is green.');
    expect(answerOf([{ conversationId: 9, kind: 'pi.user' }, assistant(1, 'forked')], 9)).toBeUndefined();
  });

  test('status: question first, then working, answered, closed', () => {
    const tell = { conversation: 9, at: 1, title: 'Check' };
    const question = { message: 77, conversation: 9, text: 'Which branch?' };
    const url = 'http://127.0.0.1:4749/?conversation=9';
    expect(statusOf({ tell, base, busy: true, questions: [question], answer: 'old' })).toEqual({
      state: 'question',
      conversation: 9,
      url: `${url}&message=77`,
      message: 77,
      text: 'Which branch?',
    });
    expect(
      statusOf({ tell, base, busy: true, questions: [{ ...question, conversation: 3 }], answer: 'old' }),
    ).toEqual({ state: 'working', conversation: 9, url });
    expect(statusOf({ tell, base, busy: false, questions: [], answer: undefined }).state).toBe('working');
    expect(statusOf({ tell, base, busy: false, questions: [], answer: 'Green.' })).toEqual({
      state: 'answered',
      conversation: 9,
      url,
      text: 'Green.',
    });
    expect(statusOf({ tell: { ...tell, closed: 5 }, base, busy: false, questions: [], answer: undefined }).state).toBe(
      'closed',
    );
  });

  test('dedup: one record per id; concluding its side chat closes it once', () => {
    const state = initial();
    state.tells['tell-1'] = { conversation: 9, at: 1, title: 'Check' };
    state.tells['tell-2'] = { conversation: 10, at: 2, title: 'Other' };
    state.tells.opening = { at: 3, title: 'Reserved' };
    expect(tellOf(state, 'constructor')).toBeUndefined();
    expect(tellOf(state, 'tell-1')?.conversation).toBe(9);
    expect(() => parseTell({ id: '__proto__', text: 'x' })).toThrow('id must be');
    expect(closeTells(state, [9, 42], 100)).toEqual(['tell-1']);
    expect(closeTells(state, [9], 200)).toEqual([]);
    expect(state.tells['tell-1'].closed).toBe(100);
    expect(state.tells['tell-2'].closed).toBeUndefined();
  });
});
