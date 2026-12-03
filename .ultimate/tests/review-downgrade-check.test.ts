import { afterAll, describe, expect, test } from 'bun:test';
import { check } from '../../home/.ultimate/skills/review-downgrade-check/check.ts';

const input = {
  task: 'Add a CI step that fails on stale generated files.',
  finding: 'The step regenerates first, so it never fails.',
};

let reply = '';
const server = Bun.serve({
  port: 0,
  fetch: () =>
    reply === 'http-500'
      ? new Response('down', { status: 500 })
      : Response.json({ choices: [{ message: { content: reply } }] }),
});
const env = {
  REVIEW_CHECK_URL: `http://127.0.0.1:${server.port}/v1/chat/completions`,
  REVIEW_CHECK_TIMEOUT_MS: '2000',
};
afterAll(() => server.stop(true));

describe('review-downgrade-check', () => {
  test('only an explicit "not a blocker" allows a downgrade', async () => {
    reply = '{"blocker": false, "reason": "style only"}';
    expect((await check(input, env)).verdict).toBe('may-downgrade');
    reply = '{"blocker": true, "reason": "gate cannot fail"}';
    expect((await check(input, env)).verdict).toBe('keep-blocker');
  });

  test('fails closed when the local model is down or answers badly', async () => {
    for (const bad of ['', 'not json', '{"blocker": "maybe"}', 'http-500']) {
      reply = bad;
      expect((await check(input, env)).verdict).toBe('keep-blocker');
    }
    const down = { REVIEW_CHECK_URL: 'http://127.0.0.1:9/v1/chat/completions', REVIEW_CHECK_TIMEOUT_MS: '2000' };
    expect((await check(input, down)).verdict).toBe('keep-blocker');
    expect((await check({ task: '', finding: '' }, env)).verdict).toBe('keep-blocker');
  });
});
