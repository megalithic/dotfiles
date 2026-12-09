import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { defineDoc, defineExtension, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { Harness } from '@earendil-works/pi-durable';
import { DOCUMENT, initial, isSha, pull, setStatus, version } from './lib.ts';
import type { GhPull, Live, Part, Status } from './lib.ts';

type ActionContext = {
  host: { harness(): Harness; projectRoot: string };
  signal?: AbortSignal;
  conversationId?: number;
  by?: { source?: string };
  exec(command: string, args: string[], options?: { cwd?: string; timeout?: number }): Promise<{ stdout: string }>;
};

export const StatusDoc = defineDoc<Status>({
  kind: DOCUMENT,
  checkpointWhen: () => false,
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial,
});
export const docs = [StatusDoc];

export default defineExtension({ name: 'work-status' });

const failure = (error: unknown) => {
  const { code, stderr, message } = error as { code?: string; stderr?: string; message?: string };
  if (code === 'ENOENT') return 'gh is not on the PATH of this Ultimate';
  if (stderr?.includes('auth login')) return 'gh is signed out: run `gh auth login`';
  return (stderr || message || 'failed').trim().split('\n')[0]!.slice(0, 200);
};

/** The branch's head on GitHub; `sha: null` when GitHub has no such branch, with the local head when there is one. */
async function head(exec: ActionContext['exec'], cwd: string, branch: string): Promise<Live['head']> {
  try {
    const { stdout } = await exec('gh', ['api', `repos/{owner}/{repo}/branches/${branch}`, '--jq', '.commit.sha'], {
      cwd,
    });
    const sha = stdout.trim();
    return isSha(sha) ? { status: 'ok', value: { sha } } : { status: 'error', reason: 'GitHub gave no commit sha' };
  } catch (error) {
    if (!/HTTP 404|Not Found|Branch not found/i.test((error as { stderr?: string }).stderr ?? ''))
      return { status: 'error', reason: failure(error) };
    const local = await exec('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], {
      cwd,
    }).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    );
    return { status: 'ok', value: { sha: null, ...(isSha(local) ? { local } : {}) } };
  }
}

const PULL_FIELDS = 'number,title,url,state,isDraft,headRefOid,reviewDecision,statusCheckRollup';

async function pullOf(exec: ActionContext['exec'], cwd: string, branch: string): Promise<Live['pull']> {
  try {
    const { stdout } = await exec(
      'gh',
      ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '10', '--json', PULL_FIELDS],
      { cwd },
    );
    return { status: 'ok', value: pull(JSON.parse(stdout) as GhPull[]) ?? null };
  } catch (error) {
    return { status: 'error', reason: failure(error) };
  }
}

const MAX_BODY = 64 * 1024;

/**
 * One GET to the status document's https version URL: no credentials or cookies, no redirects, 8 s and 64 KiB at most.
 * The body is parsed as JSON for its sha and never returned.
 */
async function deployed(url: string, signal?: AbortSignal): Promise<Live['env']> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    });
    if (!response.ok) return { status: 'error', reason: `${new URL(url).host} answered HTTP ${response.status}` };
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        return { status: 'error', reason: 'the version answer is larger than 64 KiB' };
      }
      chunks.push(value);
    }
    return { status: 'ok', value: { ...version(Buffer.concat(chunks).toString('utf8')), url } };
  } catch (error) {
    const name = (error as Error).name;
    if (name === 'TimeoutError') return { status: 'error', reason: `${new URL(url).host} did not answer in 8 s` };
    return { status: 'error', reason: ((error as Error).message || 'request failed').slice(0, 200) };
  }
}

const missing = (reason: string): Part<never> => ({ status: 'missing', reason });

/** Read-only: the branch head on GitHub, its pull request, and what the deploy environment runs; asked on every call. */
async function live(_args: unknown, { exec, host, signal }: ActionContext): Promise<Live> {
  const status = (await host.harness().snapshot(StatusDoc, ROOT_CONVERSATION_ID, context)) ?? initial();
  const branch = status.branch;
  const cwd = host.projectRoot;
  const [headPart, pullPart, envPart] = await Promise.all([
    branch ? head(exec, cwd, branch) : missing('no branch in the status document'),
    branch ? pullOf(exec, cwd, branch) : missing('no branch in the status document'),
    status.deploy ? deployed(status.deploy.versionUrl, signal) : missing('no deploy target in the status document'),
  ]);
  return { at: Date.now(), ...(branch ? { branch } : {}), head: headPart, pull: pullPart, env: envPart };
}

export const actions = {
  live,
  /** The only write: replaces the fields given in the root conversation's status document. */
  setStatus: (args: unknown, { host, conversationId, by }: ActionContext) =>
    host.harness().commit(
      async (tx) =>
        setStatus(
          await tx.doc(StatusDoc, ROOT_CONVERSATION_ID),
          args,
          {
            ...(conversationId === undefined ? {} : { conversation: conversationId }),
            ...(by?.source ? { source: by.source } : {}),
          },
          Date.now(),
        ),
      context,
    ),
};
