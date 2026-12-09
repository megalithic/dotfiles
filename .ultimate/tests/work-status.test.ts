import { describe, expect, test } from 'bun:test';
import {
  branchName,
  deployCommand,
  initial,
  pull,
  runsLatest,
  setStatus,
  version,
} from '../../home/code/work/strive/provider_portal/.ultimate/extensions/work-status/lib.ts';
import type { GhPull } from '../../home/code/work/strive/provider_portal/.ultimate/extensions/work-status/lib.ts';

const sha = 'a'.repeat(40);
const by = { conversation: 7, source: 'agent' };

describe('setStatus', () => {
  test('stores a full status and who wrote it', () => {
    const state = initial();
    setStatus(
      state,
      {
        headline: 'Feature X',
        ticket: { url: 'https://tickets.example/1', title: 'Feature X' },
        branch: 'feature/x',
        deploy: { env: 'sandbox', versionUrl: 'https://sandbox.example/api/version' },
        steps: [
          { text: 'Open the PR', state: 'waiting', who: 'Seth', links: ['message 12', '#40', 'https://ci.example/1'] },
        ],
      },
      by,
      1000,
    );
    expect(state).toMatchObject({
      branch: 'feature/x',
      deploy: { env: 'sandbox' },
      steps: [{ state: 'waiting', links: ['message 12', '#40', 'https://ci.example/1'] }],
      updatedAt: 1000,
      updatedBy: by,
    });
  });

  test('keeps fields left out and clears fields set to null', () => {
    const state = initial();
    setStatus(state, { headline: 'a', branch: 'b', steps: [] }, by, 1);
    setStatus(state, { headline: null, steps: [{ text: 't', state: 'done', who: 'w' }] }, {}, 2);
    expect(state.headline).toBeUndefined();
    expect(state.branch).toBe('b');
    expect(state.steps).toHaveLength(1);
    expect(state.updatedBy).toEqual({});
  });

  test('rejects bad input without changing the document', () => {
    const state = initial();
    setStatus(state, { branch: 'ok' }, by, 1);
    const bad = [
      { branch: '--upload-pack=x' },
      { branch: '../x' },
      { branch: 'a b' },
      { deploy: { env: 'prod', versionUrl: 'https://x.example/v' } },
      { deploy: { env: 'sandbox', versionUrl: 'http://x.example/v' } },
      { deploy: { env: 'sandbox', versionUrl: 'https://u:p@x.example/v' } },
      { ticket: { url: 'javascript:alert(1)' } },
      { steps: [{ text: 't', state: 'finished', who: 'w' }] },
      { steps: [{ text: 't', state: 'done', who: 'w', links: ['file:///etc/passwd'] }] },
      { other: 1 },
    ];
    for (const args of bad) expect(() => setStatus(state, args, by, 2)).toThrow();
    expect(state).toEqual({ steps: [], branch: 'ok', updatedAt: 1, updatedBy: by });
  });
});

test('branchName accepts plain branch names only', () => {
  expect(branchName('team/feature-x_2.1')).toBe('team/feature-x_2.1');
  for (const name of ['', '-x', '/x', 'x/', 'x.lock', 'a//b', 'a?b', 'a#b']) expect(() => branchName(name)).toThrow();
});

const gh = (number: number, state: string, extra: Partial<GhPull> = {}): GhPull => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  state,
  isDraft: false,
  headRefOid: sha,
  reviewDecision: null,
  statusCheckRollup: [],
  ...extra,
});

test('pull prefers the open pull request and rolls up its checks', () => {
  expect(pull([])).toBeUndefined();
  expect(pull([gh(1, 'CLOSED'), gh(3, 'MERGED')])?.number).toBe(3);
  expect(
    pull([
      gh(5, 'CLOSED'),
      gh(4, 'OPEN', {
        isDraft: true,
        reviewDecision: 'REVIEW_REQUIRED',
        statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS' }],
      }),
    ]),
  ).toMatchObject({ number: 4, state: 'open', draft: true, ci: 'pending', review: 'required' });
});

test('version reads git_sha and nothing renders the body', () => {
  expect(version('{"git_sha":"ABCDEF1","git_branch":"x","other":"<b>"}')).toEqual({ sha: 'abcdef1', branch: 'x' });
  expect(() => version('<html>')).toThrow('did not answer JSON');
  expect(() => version('{"git_sha":"<script>"}')).toThrow('no git_sha');
});

test('runsLatest compares a short running sha by prefix', () => {
  expect(runsLatest(sha, 'aaaaaaa')).toBe(true);
  expect(runsLatest(sha, sha)).toBe(true);
  expect(runsLatest(sha, 'bbbbbbb')).toBe(false);
  expect(runsLatest(sha, 'aaa')).toBe(false);
});

test('deployCommand prints only a full sha and a non-production env', () => {
  expect(deployCommand('sandbox', sha)).toBe(`mise run deploy --env sandbox ${sha}`);
  expect(() => deployCommand('sandbox', 'aaaaaaa')).toThrow();
  expect(() => deployCommand('prod' as never, sha)).toThrow();
});
