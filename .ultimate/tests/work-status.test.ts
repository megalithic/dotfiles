import { describe, expect, test } from 'bun:test';
import {
  branchHead,
  branchName,
  deployCommand,
  initial,
  pull,
  pullHead,
  runsLatest,
  setStatus,
  target,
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
  isCrossRepository: false,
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

test('pull leaves out fork branches of the same name', () => {
  expect(pull([gh(9, 'OPEN', { isCrossRepository: true })])).toBeUndefined();
  expect(pull([gh(9, 'OPEN', { isCrossRepository: true }), gh(2, 'MERGED')])?.number).toBe(2);
});

test('target tells answers for another branch or deploy target apart', () => {
  const deploy = { env: 'staging' as const, versionUrl: 'https://a.example/v' };
  expect(target({ branch: 'b', deploy })).not.toBe(target({ branch: 'b', deploy: { ...deploy, env: 'sandbox' } }));
  expect(target({ branch: 'b', deploy })).not.toBe(
    target({ branch: 'b', deploy: { ...deploy, versionUrl: 'https://b.example/v' } }),
  );
  expect(target({ branch: 'b', deploy })).not.toBe(target({ branch: 'c', deploy }));
  expect(target({ branch: 'b', deploy })).toBe(target({ branch: 'b', deploy: { ...deploy } }));
});

describe('branchHead', () => {
  const gone = Object.assign(new Error('exit 1'), { stderr: 'gh: Not Found (HTTP 404)' });
  const run = (answers: Record<string, () => string>) => (command: string, args: string[]) => {
    const key = command === 'git' ? 'git' : args[1]!.includes('/branches/') ? 'branch' : 'repo';
    return Promise.resolve().then(() => ({ stdout: answers[key]!() }));
  };
  const fail = (error: unknown) => (error as Error).message;
  const raise = (error: Error) => () => {
    throw error;
  };

  test('reads the head sha', async () => {
    expect(await branchHead(run({ branch: () => `${sha}\n` }), '.', 'b', fail)).toEqual({
      status: 'ok',
      value: { sha },
    });
  });

  test('a 404 in a readable repository is not pushed, with the local head', async () => {
    const exec = run({ branch: raise(gone), repo: () => 'o/r', git: () => 'b'.repeat(40) });
    expect(await branchHead(exec, '.', 'b', fail)).toEqual({
      status: 'ok',
      value: { sha: null, local: 'b'.repeat(40) },
    });
  });

  test('a 404 when the repository is not readable is an error, never not pushed', async () => {
    const exec = run({ branch: raise(gone), repo: raise(gone) });
    expect(await branchHead(exec, '.', 'b', fail)).toMatchObject({ status: 'error' });
  });

  test('any other failure is an error', async () => {
    const down = Object.assign(new Error('network down'), { stderr: 'connect: timeout' });
    expect(await branchHead(run({ branch: raise(down) }), '.', 'b', fail)).toEqual({
      status: 'error',
      reason: 'network down',
    });
  });
});

test('pullHead flags an open pull request whose head is not the latest', () => {
  const head = (value: string | null) => ({ status: 'ok' as const, value: { sha: value } as { sha: string } });
  const open = (state: 'open' | 'merged') => ({ status: 'ok' as const, value: { ...pull([gh(1, 'OPEN')])!, state } });
  expect(pullHead({ head: head(sha), pull: open('open') })).toBe('same');
  expect(pullHead({ head: head('b'.repeat(40)), pull: open('open') })).toBe('stale');
  expect(pullHead({ head: head('b'.repeat(40)), pull: open('merged') })).toBe('same');
  expect(pullHead({ head: { status: 'error', reason: 'x' }, pull: open('open') })).toBe('unknown');
});
