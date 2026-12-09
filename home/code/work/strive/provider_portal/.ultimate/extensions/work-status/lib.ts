/** Pure parts of Work status: the status document, its validation, and the live answers shaped for the panel. */

export const DOCUMENT = 'work-status.status';

export const STEP_STATES = ['done', 'doing', 'blocked', 'waiting', 'todo'] as const;
export type StepState = (typeof STEP_STATES)[number];

/** One step toward "ready for review"; `links` are `message <id>`, `#<conversation>` or https URLs. */
export type Step = { text: string; state: StepState; who: string; note?: string; links?: string[] };

/** Environments the panel may print a deploy command for; never production. */
export const DEPLOY_ENVS = ['staging', 'sandbox', 'construction'] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/** The one stream of work the panel tracks, written by agents through `setStatus`. */
export type Status = {
  headline?: string;
  ticket?: { url: string; title?: string };
  branch?: string;
  deploy?: { env: DeployEnv; versionUrl: string };
  steps: Step[];
  updatedAt?: number;
  /** The conversation that wrote it last, and whether a person, an agent or the app called. */
  updatedBy?: { conversation?: number; source?: string };
};

export const initial = (): Status => ({ steps: [] });

function fail(message: string): never {
  throw new Error(message);
}

const text = (value: unknown, name: string, max: number) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed.length > max) fail(`${name} must be 1 to ${max} characters`);
  return trimmed;
};

/** An https URL without credentials, or an error; nothing else is linked or fetched. */
export function httpsUrl(value: unknown, name: string): string {
  let url: URL;
  try {
    url = new URL(text(value, name, 500));
  } catch {
    fail(`${name} must be an https URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password)
    fail(`${name} must be an https URL without credentials`);
  return url.href;
}

/** A branch name git and GitHub both accept, kept to plain characters so it is safe in an API path. */
export function branchName(value: unknown): string {
  const name = text(value, 'branch', 200);
  if (
    !/^[A-Za-z0-9._/-]+$/.test(name) ||
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.lock') ||
    name.includes('..') ||
    name.includes('//')
  )
    fail('branch must be a plain git branch name');
  return name;
}

const LINK = /^(message \d{1,12}|#\d{1,12})$/;

function step(value: unknown, index: number): Step {
  const input = record(value, `steps[${index}]`);
  const state = input.state;
  if (!STEP_STATES.includes(state as StepState)) fail(`steps[${index}].state must be one of ${STEP_STATES.join(', ')}`);
  const links = input.links ?? [];
  if (!Array.isArray(links) || links.length > 6) fail(`steps[${index}].links must be a list of at most 6`);
  return {
    text: text(input.text, `steps[${index}].text`, 200),
    state: state as StepState,
    who: text(input.who, `steps[${index}].who`, 40),
    ...(input.note === undefined || input.note === null ? {} : { note: text(input.note, `steps[${index}].note`, 300) }),
    ...(links.length
      ? {
          links: links.map((link, at) => {
            const value = typeof link === 'string' ? link.trim() : '';
            return LINK.test(value) ? value : httpsUrl(value, `steps[${index}].links[${at}]`);
          }),
        }
      : {}),
  };
}

export function record(args: unknown, name = 'Arguments'): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail(`${name} must be an object`);
  return args as Record<string, unknown>;
}

const FIELDS = ['headline', 'ticket', 'branch', 'deploy', 'steps'];

/**
 * Applies `setStatus`: each field given replaces the stored one, `null` clears it, and a field left out stays. Throws
 * on anything invalid before changing `state`.
 */
export function setStatus(
  state: Status,
  args: unknown,
  by: { conversation?: number; source?: string },
  now: number,
): Status {
  const input = record(args);
  const unknown = Object.keys(input).filter((key) => !FIELDS.includes(key));
  if (unknown.length) fail(`Unknown fields: ${unknown.join(', ')} (allowed: ${FIELDS.join(', ')})`);
  const next: Status = { ...state };
  const has = (key: string) => Object.hasOwn(input, key);
  const cleared = (key: string) => input[key] === null;
  if (has('headline')) {
    if (cleared('headline')) delete next.headline;
    else next.headline = text(input.headline, 'headline', 200);
  }
  if (has('ticket')) {
    if (cleared('ticket')) delete next.ticket;
    else {
      const ticket = record(input.ticket, 'ticket');
      next.ticket = {
        url: httpsUrl(ticket.url, 'ticket.url'),
        ...(ticket.title === undefined || ticket.title === null
          ? {}
          : { title: text(ticket.title, 'ticket.title', 200) }),
      };
    }
  }
  if (has('branch')) {
    if (cleared('branch')) delete next.branch;
    else next.branch = branchName(input.branch);
  }
  if (has('deploy')) {
    if (cleared('deploy')) delete next.deploy;
    else {
      const deploy = record(input.deploy, 'deploy');
      if (!DEPLOY_ENVS.includes(deploy.env as DeployEnv)) fail(`deploy.env must be one of ${DEPLOY_ENVS.join(', ')}`);
      next.deploy = { env: deploy.env as DeployEnv, versionUrl: httpsUrl(deploy.versionUrl, 'deploy.versionUrl') };
    }
  }
  if (has('steps')) {
    const steps = cleared('steps') ? [] : input.steps;
    if (!Array.isArray(steps) || steps.length > 20) fail('steps must be a list of at most 20');
    next.steps = steps.map(step);
  }
  next.updatedAt = now;
  next.updatedBy = {
    ...(by.conversation === undefined ? {} : { conversation: by.conversation }),
    ...(by.source ? { source: by.source } : {}),
  };
  // A plain copy: fields kept from `state` are views of the document that must not outlive the commit.
  const plain = JSON.parse(JSON.stringify(next)) as Status;
  Object.assign(state, plain);
  for (const key of Object.keys(state)) if (!(key in plain)) delete (state as Record<string, unknown>)[key];
  return JSON.parse(JSON.stringify(plain)) as Status;
}

export type Ci = 'pass' | 'fail' | 'pending' | 'none';
type Check = { status?: string; conclusion?: string | null; state?: string };
const failed = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
const passed = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** One state for all checks, as My PRs rolls them up: any failure wins; anything not plainly passed is pending. */
export function rollup(checks: Check[] | null | undefined): Ci {
  if (!checks?.length) return 'none';
  if (checks.some((check) => failed.has(check.conclusion ?? check.state ?? ''))) return 'fail';
  const ok = (check: Check) =>
    check.status ? check.status === 'COMPLETED' && passed.has(check.conclusion ?? '') : check.state === 'SUCCESS';
  return checks.every(ok) ? 'pass' : 'pending';
}

export type Review = 'approved' | 'changes' | 'required' | 'none';
const reviews: Record<string, Review> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'required',
};

/** The `gh pr list --json` fields `pull` reads. */
export type GhPull = {
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  /** A pull request from a fork's branch of the same name: never this repository's head. */
  isCrossRepository: boolean;
  reviewDecision: string | null;
  statusCheckRollup: Check[] | null;
};

export type Pull = {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  head: string;
  ci: Ci;
  review: Review;
};

/**
 * The branch's pull request from this repository (fork branches of the same name are left out): the open one first,
 * else the newest; none when nothing is left.
 */
export function pull(all: GhPull[]): Pull | undefined {
  const pulls = all.filter((item) => !item.isCrossRepository);
  const chosen = pulls.find((item) => item.state === 'OPEN') ?? pulls.toSorted((a, b) => b.number - a.number)[0];
  if (!chosen) return undefined;
  const state = chosen.state === 'OPEN' ? 'open' : chosen.state === 'MERGED' ? 'merged' : 'closed';
  return {
    number: chosen.number,
    title: chosen.title,
    url: chosen.url,
    state,
    draft: chosen.isDraft,
    head: chosen.headRefOid,
    ci: rollup(chosen.statusCheckRollup),
    review: reviews[chosen.reviewDecision ?? ''] ?? 'none',
  };
}

const SHA = /^[0-9a-f]{40}$/;
export const isSha = (value: unknown): value is string => typeof value === 'string' && SHA.test(value);

/** What the version endpoint said, reduced to the fields the panel shows; throws when no sha is in it. */
export function version(body: string): { sha: string; branch?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    fail('the version endpoint did not answer JSON');
  }
  const data = record(parsed, 'the version answer');
  const sha = typeof data.git_sha === 'string' ? data.git_sha.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{7,40}$/.test(sha)) fail('the version answer has no git_sha');
  const branch = typeof data.git_branch === 'string' ? data.git_branch.trim().slice(0, 200) : '';
  return { sha, ...(branch ? { branch } : {}) };
}

/** Whether the environment runs `latest`: the endpoint may report a short sha, so compare by prefix. */
export const runsLatest = (latest: string, running: string) => running.length >= 7 && latest.startsWith(running);

/** The deploy command for `sha`, only for a full sha and an allowed environment. */
export function deployCommand(env: DeployEnv, sha: string): string {
  if (!DEPLOY_ENVS.includes(env) || !isSha(sha)) fail('no deploy command without an allowed env and a full sha');
  return `mise run deploy --env ${env} ${sha}`;
}

/** One live answer: a value, a state the user should see (`missing` says what is not configured), or an error. */
export type Part<T> =
  | { status: 'ok'; value: T }
  | { status: 'missing'; reason: string }
  | { status: 'error'; reason: string };

/** What a live answer was asked for: the document's branch and deploy target, compared whole by the panel. */
export const target = (status: Pick<Status, 'branch' | 'deploy'> | null | undefined) =>
  JSON.stringify([status?.branch ?? null, status?.deploy?.env ?? null, status?.deploy?.versionUrl ?? null]);

/** The `live` action's answer. `head` has `sha: null` when the branch is not on GitHub as of `at`. */
export type Live = {
  at: number;
  /** `target()` of the document this answer read: an answer for another target is never shown as current. */
  target: string;
  branch?: string;
  head: Part<{ sha: string } | { sha: null; local?: string }>;
  pull: Part<Pull | null>;
  env: Part<{ sha: string; branch?: string; url: string }>;
};

/**
 * The open pull request's head as GitHub's branch read saw it: `stale` when the two reads disagree (a push between
 * them), so its CI and review are not shown as the latest commit's. Merged and closed pull requests are history.
 */
export function pullHead(live: Pick<Live, 'head' | 'pull'>): 'same' | 'stale' | 'unknown' {
  if (live.pull.status !== 'ok' || !live.pull.value || live.pull.value.state !== 'open') return 'same';
  if (live.head.status !== 'ok' || !live.head.value.sha) return 'unknown';
  return live.head.value.sha === live.pull.value.head ? 'same' : 'stale';
}

/** `exec` of an action: rejects on a non-zero exit with the error's `stderr`. */
export type Exec = (command: string, args: string[], options?: { cwd?: string }) => Promise<{ stdout: string }>;

/** The branch's head on GitHub; `sha: null` when GitHub has no such branch, with the local head when there is one. */
export async function branchHead(
  exec: Exec,
  cwd: string,
  branch: string,
  failure: (error: unknown) => string,
): Promise<Live['head']> {
  try {
    const { stdout } = await exec('gh', ['api', `repos/{owner}/{repo}/branches/${branch}`, '--jq', '.commit.sha'], {
      cwd,
    });
    const sha = stdout.trim();
    return isSha(sha) ? { status: 'ok', value: { sha } } : { status: 'error', reason: 'GitHub gave no commit sha' };
  } catch (error) {
    if (!/HTTP 404/.test((error as { stderr?: string }).stderr ?? ''))
      return { status: 'error', reason: failure(error) };
    // GitHub also answers 404 for a repository gh cannot read: only a readable repository makes it "not pushed".
    const readable = await exec('gh', ['api', 'repos/{owner}/{repo}', '--jq', '.full_name'], { cwd }).then(
      ({ stdout }) => !!stdout.trim(),
      () => false,
    );
    if (!readable) return { status: 'error', reason: 'GitHub answered 404 and the repository is not readable to gh' };
    const local = await exec('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], {
      cwd,
    }).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    );
    return { status: 'ok', value: { sha: null, ...(isSha(local) ? { local } : {}) } };
  }
}
