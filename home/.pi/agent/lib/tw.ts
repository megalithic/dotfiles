/** Agent-facing Tidewave CLI. Desktop and process discovery are injectable for offline tests. */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { McpClient } from '@earendil-works/pi-mcp';
import {
  appPorts,
  connect,
  DISCONNECTED,
  rewriteOpenHint,
  run,
  SIGN_IN_REFUSAL,
  signInNeeded,
  upstreamError,
  worktreeRoot,
  type Run,
} from '../../../.ultimate/extensions/tidewave/lib.ts';
import { readBaton } from '../../../.ultimate/extensions/pi-sessions/lib.ts';

export class TwError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

const refuse = (message: string): never => {
  throw new TwError(message);
};

const openRule = 'tw open takes no URL; it opens http://localhost:<port>/tidewave/connect';

const attachRule = "attach and inspect are Seth's (⌘⌃⇧C); agents never call them";

const readTools = new Set(['get_logs', 'get_docs', 'get_source_location']);

export type Env = NodeJS.ProcessEnv;

type ToolArgs = NonNullable<Parameters<McpClient['callTool']>[1]>;

export type Client = Pick<McpClient, 'callTool' | 'listTools' | 'close'>;

export type Dependencies = {
  cwd: string;
  env: Env;
  exec: Run;
  connect: (port: number) => Promise<Client>;
  fetch: typeof fetch;
  launch: (args: string[]) => Promise<void>;
  stdin: () => Promise<string>;
  print: (text: string) => void;
};

const exec = promisify(execFile);

export function dependencies(): Dependencies {
  return {
    cwd: process.cwd(),
    env: process.env,
    exec: run,
    connect,
    fetch,
    launch: async (args) => {
      await exec(process.env.TW_OPEN_BIN || 'open', args, { timeout: 10_000 });
    },
    stdin: async () => {
      let text = '';

      for await (const chunk of process.stdin) text += chunk;

      return text;
    },
    print: (text) => console.log(text),
  };
}

export type Target = { port: number; url: string };

const tidewavePath = (path: string) => path === '/tidewave' || path.startsWith('/tidewave/');

const connectPath = (path: string) => path.replace(/\/+$/, '') === '/tidewave/connect';

/** Parse before URL normalization: Chromium would otherwise hide dot segments and backslashes. */
export function target(arg: string, path?: string): Target | undefined {
  const url = /^\d+$/.test(arg)
    ? `http://localhost:${Number(arg)}${path ? (path.startsWith('/') ? path : `/${path}`) : '/tidewave/connect'}`
    : arg;

  // Control characters and backslashes normalize differently in Chromium.
  // eslint-disable-next-line no-control-regex
  if (/[\\\s\x00-\x1f\x7f]/.test(url)) return;

  const match =
    /^http:\/\/((?:localhost|(?:[a-z0-9-]+\.)+localhost|127\.0\.0\.1|\[::1\])):([1-9]\d*)(\/[^?#]*)(\?[^#]*)?(#.*)?$/.exec(
      url.replace(/^http:/i, 'http:'),
    );

  if (!match) return;
  const [, host, rawPort, pathname, query = '', hash = ''] = match;
  const port = Number(rawPort);

  if (port > 65535 || !tidewavePath(pathname!)) return;

  if (
    pathname!
      .replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
      .split('/')
      .some((part) => part === '.' || part === '..')
  )
    return;

  return { port, url: `http://${host!.endsWith('.localhost') ? host : 'localhost'}:${port}${pathname}${query}${hash}` };
}

export type Tab = { id: string; type: string; url: string };

export function pick(tabs: Tab[], port: number, url: string): Tab | undefined {
  return candidates(tabs, port, url)[0];
}

/** Every page that could be the tab for this port and url, best first. */
function candidates(tabs: Tab[], port: number, url: string): Tab[] {
  const wanted = new URL(url);

  const found = tabs.filter((tab) => {
    if (tab.type !== 'page') return false;

    try {
      const parsed = new URL(tab.url);

      return (
        parsed.protocol === 'http:' &&
        Number(/^[^:]+:\/\/[^/]+:(\d+)(?:\/|$)/.exec(tab.url)?.[1]) === port &&
        (parsed.hostname === 'localhost' || parsed.hostname.endsWith('.localhost')) &&
        tidewavePath(parsed.pathname) &&
        (!connectPath(wanted.pathname) || connectPath(parsed.pathname))
      );
    } catch {
      return false;
    }
  });

  const rank = (tab: Tab) =>
    tab.url.replace(/\/+$/, '') === url.replace(/\/+$/, '') ? 0 : connectPath(new URL(tab.url).pathname) ? 1 : 2;

  return found.sort((a, b) => rank(a) - rank(b));
}

export const stateDirectory = (env: Env) => env.TW_STATE_DIR || join(homedir(), '.local', 'state', 'tw');

const missing = (error: NodeJS.ErrnoException) => error.code === 'ENOENT';

/** Check each component: neither state nor lock/session files may follow a symlink. */
async function privateDirectory(directory: string, create: boolean): Promise<boolean> {
  const path = resolve(directory);
  const parent = dirname(path);

  if (parent !== path && !(await privateDirectory(parent, false))) {
    if (!create) return false;
    await privateDirectory(parent, true);
  }

  try {
    const info = await lstat(path);

    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`not a real directory: ${path}`);
  } catch (error) {
    // SAFETY: Node filesystem failures carry optional errno codes; only that code is read.
    if (!missing(error as NodeJS.ErrnoException)) throw error;

    if (!create) return false;
    await mkdir(path, { mode: 0o700 }).catch(async (error) => {
      // A concurrent caller may have created it; still check that it is not a link.
      if (error.code !== 'EEXIST') throw error;

      if (!(await lstat(path)).isDirectory() || (await lstat(path)).isSymbolicLink()) throw error;
    });
  }

  return true;
}

async function stateDir(directory: string, create: boolean) {
  const exists = await privateDirectory(directory, create);

  if (exists && create) await chmod(directory, 0o700);

  return exists;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A complete pid record is published atomically; even a crash cannot leave an empty lock. */
async function acquire(file: string, deadline: number): Promise<() => Promise<void>> {
  const candidate = `${file}.${process.pid}.${randomUUID()}`;
  await writeFile(candidate, String(process.pid), { flag: 'wx', mode: 0o600 });

  try {
    while (true) {
      try {
        // link is create-only: an existing lock, including a symlink, is never followed.
        await link(candidate, file);

        return () => unlink(file);
      } catch (error) {
        // SAFETY: Node link failures carry optional errno codes; only EEXIST is contention.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }

      if (Date.now() >= deadline) throw new Error('timed out waiting for tw state lock');

      if (await deadLock(file)) {
        // Serialize stale reclaim, then read again: another reaper may already have replaced it.
        // The same protocol recovers this claim too if its holder dies during reclamation.
        const release = await acquire(`${file}.reap`, deadline);

        try {
          if (await deadLock(file)) await unlink(file);
        } finally {
          await release();
        }

        continue;
      }

      await pause(25);
    }
  } finally {
    await unlink(candidate);
  }
}

async function deadLock(file: string): Promise<boolean> {
  try {
    const info = await lstat(file);

    if (!info.isFile() || info.isSymbolicLink()) throw new Error('tw state lock is not a regular file');
    const pid = Number(await safeRead(file));

    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        // SAFETY: process.kill failures carry optional errno codes; EPERM is not stale.
        return (error as NodeJS.ErrnoException).code === 'ESRCH';
      }
    }

    return false;
  } catch (error) {
    // SAFETY: Node filesystem failures carry optional errno codes; a holder can release between reads.
    if (missing(error as NodeJS.ErrnoException)) return false;
    throw error;
  }
}

/** A short, bounded cross-process lock for list/open and atomic session updates. */
export async function withLock<T>(directory: string, task: () => Promise<T>): Promise<T> {
  await stateDir(directory, true);
  const release = await acquire(join(directory, 'lock'), Date.now() + 10_000);

  try {
    return await task();
  } finally {
    await release();
  }
}

async function safeRead(file: string): Promise<string> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);

  try {
    if (!(await handle.stat()).isFile()) throw new Error(`not a regular file: ${file}`);

    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

/** targetId: the port's only Connect tab when the session was made (CDP), so a sid from a closed tab reads as dead. */
export type Session = { sid: string; owner: string; root: string; port: number; createdAt: string; targetId?: string };

/** The hook is injected by Ultimate's bash tool; never infer identity from the hub or worktree. */
export function ultimateConversation(env: Env): string | undefined {
  const ids = new Set<string>();

  for (const [key, name] of Object.entries(env)) {
    const index = /^GIT_CONFIG_KEY_(\d+)$/.exec(key)?.[1];

    if (index === undefined || name !== 'hook.ultimate-prepare-commit-msg.command') continue;

    const id = /--trailer\s+["']Ultimate-Conversation:\s*([1-9]\d*)["']/.exec(
      env[`GIT_CONFIG_VALUE_${index}`] || '',
    )?.[1];

    if (id && Number.isSafeInteger(Number(id))) ids.add(id);
  }

  return ids.size === 1 ? [...ids][0] : undefined;
}

export async function owner(root: string, env: Env, exec: Run = run): Promise<string | undefined> {
  if (env.ULTIMATE_HOME) {
    const conversation = ultimateConversation(env);

    return conversation ? `ultimate:${env.ULTIMATE_HOME}:${conversation}:${root}` : undefined;
  }

  if (env.PI_SOCKET) {
    const pid = env.PI_SOCKET_OWNER_PID;

    if (!pid || !/^[1-9]\d*$/.test(pid) || !Number.isSafeInteger(Number(pid))) return;

    try {
      // A socket path and even a pid can be reused; only this bridge incarnation owns its sessions.
      const started = (await exec('ps', ['-o', 'lstart=', '-p', pid])).trim();

      return started ? `pi:${env.PI_SOCKET}:${pid}:${started}` : undefined;
    } catch {
      return;
    }
  }

  return `shell:${root}`;
}

function requireOwner(mine: string | undefined, env: Env): string {
  if (!mine)
    refuse(
      env.ULTIMATE_HOME
        ? "Ultimate conversation id is unavailable; run tw session new or tw eval from your conversation's bash tool (with its Ultimate-Conversation git hook)"
        : 'pi bridge incarnation is unavailable; run tw from your pi bridge with PI_SOCKET_OWNER_PID and a readable process start time',
    );

  return mine;
}

/** Missing identity and legacy hub/socket-wide records never identify this agent's incarnation. */
export function ownsSession(session: Session, mine: string | undefined, root: string, port: number): boolean {
  return !!mine && session.owner === mine && session.root === root && session.port === port;
}

export async function sessions(directory: string, port: number): Promise<Session[]> {
  if (!(await stateDir(directory, false))) return [];

  try {
    return JSON.parse(await safeRead(join(directory, `${port}.json`)));
  } catch (error) {
    // SAFETY: Node filesystem failures carry optional errno codes; malformed records are not replaced.
    if (missing(error as NodeJS.ErrnoException)) return [];
    throw error;
  }
}

export async function recordSession(directory: string, session: Session): Promise<void> {
  await withLock(directory, async () => {
    const recorded = await sessions(directory, session.port);
    const file = join(directory, `${session.port}.json`);
    const temporary = join(directory, `${session.port}.${randomUUID()}.tmp`);

    try {
      await writeFile(temporary, `${JSON.stringify([...recorded, session])}\n`, { mode: 0o600, flag: 'wx' });
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch((error) => {
        if (!missing(error)) throw error;
      });
    }
  });
}

export function requireSession(
  recorded: Session[],
  sid: string,
  mine: string | undefined,
  root: string,
  port: number,
): void {
  if (!recorded.some((entry) => entry.sid === sid && ownsSession(entry, mine, root, port)))
    refuse(`sid ${sid} wasn't created by you through tw session new; never touch another agent's session`);
}

export function checkCode(code: string): void {
  if (
    /\b(?:location\s*\.\s*(?:reload|assign|replace)\s*\(|window\s*\.\s*close\s*\(|(?:window\s*\.\s*)?location(?:\s*\.\s*href)?\s*=(?!=)|(?:top|parent)\s*\.\s*location\b)/.test(
      code,
    )
  )
    refuse('never reload or close the Connect tab; use browser.reload(path) inside your session instead');

  if (/\bbrowser\s*\.\s*eval\s*\(\s*['"`]/.test(code)) refuse('browser.eval takes a function');
}

type CdpTarget = { type: string };

const isTarget = (value: unknown): value is CdpTarget =>
  !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string';

const isPage = (target: CdpTarget): target is Tab =>
  target.type === 'page' &&
  'id' in target &&
  typeof target.id === 'string' &&
  !!target.id &&
  'url' in target &&
  typeof target.url === 'string';

/**
 * Validate only what tw relies on: every target names its type, and every page has an id and a string url.
 * Workers, iframes and service workers are never picked, so their urls (often "") must not fail the list;
 * pick() parses page urls itself and skips any it can't.
 */
const isTargetList = (value: unknown): value is CdpTarget[] =>
  Array.isArray(value) && value.every((target) => isTarget(target) && (target.type !== 'page' || isPage(target)));

async function cdp(path: string, deps: Dependencies, method = 'GET') {
  const port = deps.env.PIDEWAVE_CDP_PORT || '9223';

  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('invalid PIDEWAVE_CDP_PORT');

  const response = await deps.fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    signal: AbortSignal.timeout(3_000),
    redirect: 'error',
  });

  if (!response.ok) throw new Error(`CDP ${path}: ${response.status}`);
  const text = await response.text();

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const isBrowserVersion = (value: unknown): value is { webSocketDebuggerUrl: string } =>
  !!value &&
  typeof value === 'object' &&
  'webSocketDebuggerUrl' in value &&
  typeof value.webSocketDebuggerUrl === 'string';

const isCreatedTarget = (value: unknown): value is { targetId: string } =>
  !!value && typeof value === 'object' && 'targetId' in value && typeof value.targetId === 'string' && !!value.targetId;

/** Create a background page only through this Helium CDP port's browser websocket. */
export async function createBackgroundTarget(url: string, deps: Dependencies, timeoutMs = 3_000): Promise<string> {
  try {
    const version = await cdp('/json/version', deps);

    if (!isBrowserVersion(version)) throw new Error('invalid browser version');
    const address = version.webSocketDebuggerUrl;
    const match = /^ws:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d*)\/devtools\/browser\/[^/?#\s\\]+$/.exec(address);

    if (!match || Number(match[1]) !== Number(deps.env.PIDEWAVE_CDP_PORT || '9223'))
      throw new Error('invalid browser websocket URL');

    return await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(address);
      let settled = false;

      const finish = (targetId?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.close();

        if (targetId) resolve(targetId);
        else reject(new Error('background target creation failed'));
      };

      const timer = setTimeout(() => finish(), timeoutMs);
      socket.addEventListener('error', () => finish());
      socket.addEventListener('close', () => finish());
      socket.addEventListener('open', () => {
        try {
          socket.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url, background: true } }));
        } catch {
          finish();
        }
      });
      socket.addEventListener('message', (event) => {
        try {
          const reply = JSON.parse(String(event.data));

          if (reply?.id !== 1) return;
          finish(!reply.error && isCreatedTarget(reply.result) ? reply.result.targetId : undefined);
        } catch {
          finish();
        }
      });
    });
  } catch {
    throw new TwError("Helium's CDP could not open a background Connect tab; ask Seth to check Helium", 1);
  }
}

/** Agents report an existing Connect tab or create one in the background; only Seth's links focus or launch. */
export async function focusOrOpen(destination: Target, deps: Dependencies, mode: 'agent' | 'link') {
  const start = Date.now();

  return withLock(stateDirectory(deps.env), async () => {
    const { port, url } = destination;
    let tabs;

    try {
      tabs = await cdp('/json/list', deps);
    } catch {
      if (mode === 'agent')
        throw new TwError(
          `Helium's CDP (127.0.0.1:${deps.env.PIDEWAVE_CDP_PORT || '9223'}) is not reachable; ask Seth to open Helium, then run tw open again`,
          1,
        );
      await deps.launch(['-a', 'Helium', url]);

      return { action: 'launched', url, ms: Date.now() - start };
    }

    const pages = isTargetList(tabs) ? tabs.filter(isPage) : undefined;

    if (mode === 'agent' && !pages)
      throw new TwError(
        "Helium's CDP returned a malformed tab list; ask Seth to check Helium, then run tw open again",
        1,
      );
    const tab = pick(pages ?? tabs, port, url);

    if (mode === 'agent')
      return {
        action: tab ? 'exists' : 'opened',
        url: tab ? tab.url : url,
        targetId: tab ? tab.id : await createBackgroundTarget(url, deps),
        ms: Date.now() - start,
      };

    // Only the id of a new target is used; its url may still be loading.
    const selected = tab || (await cdp(`/json/new?${encodeURIComponent(url)}`, deps, 'PUT'));
    await cdp(`/json/activate/${encodeURIComponent(selected.id)}`, deps);
    await deps.launch(['-b', 'net.imput.helium']);

    return {
      action: tab ? 'focused' : 'opened',
      url: tab ? tab.url : url,
      targetId: selected.id,
      ms: Date.now() - start,
    };
  });
}

export async function resolveApp(
  root: string,
  ports: number[],
  requested: number | undefined,
  openClient: (port: number) => Promise<Client> = connect,
): Promise<{ port: number; client: Client }> {
  if (requested !== undefined && !ports.includes(requested))
    refuse(`port ${requested} is not served by a beam.smp in ${root}; tw reaches only your own worktree's app`);

  for (const port of requested === undefined ? ports : [requested]) {
    try {
      return { port, client: await openClient(port) };
    } catch {}
  }

  throw new TwError(
    `No Phoenix app with Tidewave runs from ${root}. Start its server in that worktree, then call again.`,
    1,
  );
}

export const browserWait =
  'Enum.find_value(1..200, fn _ -> Tidewave.BrowserSessions.list_clients() != [] || (Process.sleep(50) && nil) end) || :timeout';

/**
 * The names of the app's connected Connect clients, joined by spaces, after waiting up to `rounds` × 50 ms for every
 * name in `arguments` (a client reconnecting under its own name takes 1 to 3 s). Names only: never sessions or sids.
 */
export const clientNames = (rounds: number) =>
  `names = fn -> Enum.map(Tidewave.BrowserSessions.list_clients(), &elem(&1, 0)) end\n(Enum.find_value(1..${rounds}, fn _ -> n = names.(); if Enum.all?(arguments, &(&1 in n)), do: n, else: Process.sleep(50) && nil end) || names.()) |> Enum.join(" ")`;

/** project_eval prints the joined string inspected (`"calm-fox mighty-cobra"`); anything else is unknown. */
export function parseNames(text: string): string[] | undefined {
  const match = /"([a-z0-9 -]*)"\s*$/.exec(text.trim());

  return match ? match[1]!.split(' ').filter(Boolean) : undefined;
}

/** The client name a sid belongs to (Tidewave's parse_sid: the part before `#`). */
export const clientOf = (sid: string) => sid.split('#')[0]!;

const connectUrl = (port: number) => `http://localhost:${port}/tidewave/connect`;

const deadList = (sids: string[]) => (sids.length ? `your sids ${sids.join(', ')} are dead` : 'you have no sids on it');

/** State 1: Helium lists no Connect tab for the port. tw open creates one in the background, never focused. */
export const noTab = (port: number, dead: string[]) =>
  `Helium has no Connect tab for port ${port}, so ${deadList(dead)}. Run tw open (it opens one in the background), then tw session new.`;

/**
 * State 3: the tab is listed (or unknown: CDP unreadable), but its client is not connected or not answering. Measured
 * on a hidden tab: the same sid failed and answered again later untouched, so this says "may recover", never "dead".
 */
export const tabNotAnswering = (
  port: number,
  listed: boolean | undefined,
  why: string,
  waiting: string[] = [],
  dead: string[] = [],
) =>
  `${listed === undefined ? `port ${port}'s Connect tab could not be checked (Helium's tab list was unreadable), and` : `port ${port}'s Connect tab is listed, but`} ${why}. A hidden tab is throttled and often recovers by itself within minutes${waiting.length ? `; ${waiting.join(', ')} work again if its client comes back under the same name, and never do if the tab was reloaded` : ''}${dead.length ? `; ${dead.join(', ')} are dead (their Connect tab is gone)` : ''}. The sure way is Seth bringing ${connectUrl(port)} to the front once: ask him on a card instead of retrying in a loop, and never reload, close or re-open the tab.`;

/** The client dropped while the eval was out (Tidewave's DISCONNECTED), so it may have run: never repeated. */
export const mayHaveRun = (sid: string) =>
  `sid ${sid}: ${DISCONNECTED} The eval may have run: check the page's state before repeating it (tw status shows ${sid}'s client state).`;

/** tw eval's own MCP wait ran out; Tidewave itself waits without a limit, so the eval may still run in the page. */
export const noAnswer = (sid: string, seconds: number) =>
  `sid ${sid}: no answer in ${seconds} s (Tidewave waits without a limit; a hidden tab may be throttled), so the eval may still run in the page: check its state before repeating it.`;

/**
 * What tw can say about a sid's client, from Tidewave's registry of client names and Helium's tab list. Never "this
 * session works": connected: its client name is registered (a hidden tab may still not answer); absent: not
 * registered now (a hidden tab reconnects within seconds; a reloaded one never does); dead: the Connect tab it was
 * made in is gone; unknown: a read could not run (no app answer, a pi baton) and CDP showed nothing dead.
 */
export type ClientState = 'connected' | 'absent' | 'dead' | 'unknown';

export function clientState(
  session: Pick<Session, 'sid' | 'targetId'>,
  names: string[] | undefined,
  tabs: Tab[] | undefined,
): ClientState {
  if (tabs && (session.targetId ? !tabs.some((tab) => tab.id === session.targetId) : !tabs.length)) return 'dead';

  if (!names) return 'unknown';

  return names.includes(clientOf(session.sid)) ? 'connected' : 'absent';
}

const helpTopics = {
  open: "Run tw open once from your worktree. It reports the port's Connect tab when it exists, or opens one in the background; it never focuses Helium.\n--link <url|port> [path] is for Seth's link clicks, not agents; only those bring the tab forward.",
  sessions:
    "tw open; tw session new; keep the returned sid. Use tw session new --near SID for another session in that tab.\ntw eval SID \"await browser.reload('/path')\"; log in as the project docs say. browser.eval takes a function; report with console.log.\nHand Seth one Connect URL, the page and the sids in an ask card. tw status and tw session ls give each sid's client: connected (registered, which doesn't mean it answers), absent, dead (its tab is gone) or unknown.\nA hidden tab's client drops about every minute and reconnects under the same name; tw eval waits for it and retries once by itself, only when the eval never ran. When tw session new or tw eval fails it says which state the port is in: no Connect tab (run tw open, then tw session new), or a tab whose client is gone or not answering (ask Seth on a card to bring it forward once). Don't retry in a loop; never run tw open to wake a tab. After a disconnect mid-eval the eval may have run: check before repeating it.\nA new port needs Seth's one-time Tidewave sign-in in its Connect tab; tw session new and tw eval say so, and then you ask him on a card.",
  variants:
    'Use UI variants inside a real page: data-tw-container on a wrapper, data-tw-variant on alternatives; enable the toolbar UI Variants toggle. Exact attribute grammar remains unverified.\nFor real forms avoid duplicate field ids: use one dev route and one session per variant, plus an index that frames them. Use tw session new --near SID to keep sessions in one tab.',
  canvas:
    'tw canvas <name> creates tmp/tidewave/canvas/<name>.html. Read its header and author the static exploration there; it cannot run LiveView validation.\nCanvas templates and the variant switcher load from tidewave.ai. How to view a canvas outside the IDE remains unverified.',
};

export function help(topic?: string): string {
  if (topic && !Object.hasOwn(helpTopics, topic)) refuse(`unknown help topic ${topic}; use tw help`);

  // SAFETY: topic was checked against the own keys above.
  return `See "Tidewave" in ~/.ultimate/AGENTS.md.\n${topic ? helpTopics[topic as keyof typeof helpTopics] : 'tw [--port N] status [--json] | open | tools | call TOOL [JSON|-]\ntw ex CODE|- | sql QUERY|- | logs [--tail N] [--grep RE] | docs REF | src REF\ntw session new [--near SID] | session ls | eval SID [CODE|-] | canvas NAME\ntw help [open|sessions|variants|canvas]'}`;
}

async function argument(text: string | undefined, deps: Dependencies): Promise<string> {
  if (text === undefined) return refuse('missing argument; use tw help');

  return text === '-' ? deps.stdin() : text;
}

function count(args: string[], min: number, max = min): void {
  if (args.length < min || args.length > max) refuse('invalid arguments; use tw help');
}

/** Return an exit status; only main owns stdout/stderr and process exit. */
export async function execute(argv: string[], deps: Dependencies): Promise<number> {
  const args = [...argv];
  let requested: number | undefined;

  for (let index = 0; index < args.length; index++) {
    if (args[index] !== '--port') continue;

    if (requested !== undefined || !/^[1-9]\d*$/.test(args[index + 1] || '') || Number(args[index + 1]) > 65535)
      refuse('--port needs one TCP port');
    requested = Number(args[index + 1]);
    args.splice(index, 2);
    index--;
  }

  const command = args.shift() || 'help';

  if (command === 'help' || command === '--help' || command === '-h') {
    count(args, 0, 1);
    deps.print(help(args[0]));

    return 0;
  }

  if (command === 'attach' || command === 'inspect') refuse(attachRule);

  if (command === 'open' && args[0] === '--link') {
    args.shift();
    count(args, 1, 2);

    if (requested !== undefined || (args.length === 2 && !/^\d+$/.test(args[0]!)))
      refuse('invalid link arguments; use tw help open');
    const destination = target(args[0]!, args[1]);

    if (!destination) refuse(`not a loopback Tidewave URL: ${args.join(' ')}`);
    deps.print(JSON.stringify(await focusOrOpen(destination, deps, 'link')));

    return 0;
  }

  if (command === 'open' && args.length) refuse(openRule);
  let tool: string | undefined;
  let input: ToolArgs = {};
  let evalCode = '';

  switch (command) {
    case 'status':
      if (args.length && args[0] !== '--json') refuse('use tw status [--json]');
      count(args, 0, 1);
      break;
    case 'open':
    case 'tools':
      count(args, 0);
      break;
    case 'call': {
      count(args, 1, 2);
      tool = args[0];

      if (tool === 'browser_eval') refuse('use tw session new / tw eval');

      if (tool === 'attach' || tool === 'inspect') refuse(attachRule);

      try {
        input = JSON.parse(await argument(args[1] ?? '{}', deps));
      } catch {
        refuse('tool arguments must be a JSON object');
      }

      if (!input || Array.isArray(input) || Object(input) !== input) refuse('tool arguments must be a JSON object');
      break;
    }

    case 'ex':
    case 'sql':
    case 'docs':
    case 'src': {
      count(args, 1);

      const names = {
        ex: ['project_eval', 'code'],
        sql: ['execute_sql_query', 'query'],
        docs: ['get_docs', 'reference'],
        src: ['get_source_location', 'reference'],
      };

      const [name, key] = names[command];
      tool = name;
      input[key!] = await argument(args[0], deps);
      break;
    }

    case 'logs': {
      tool = 'get_logs';
      input.tail = 100;

      while (args.length) {
        const flag = args.shift();
        const value = args.shift();

        if (flag === '--tail' && /^\d+$/.test(value || '')) input.tail = Number(value);
        else if (flag === '--grep' && value !== undefined) input.grep = value;
        else refuse('use tw logs [--tail N] [--grep RE]');
      }

      break;
    }

    case 'session':
      if (args[0] === 'ls') count(args, 1);
      else if (args[0] === 'new') {
        if (args.length !== 1 && !(args.length === 3 && args[1] === '--near'))
          refuse('use tw session new [--near SID]');
      } else refuse('use tw session new [--near SID] / tw session ls');
      break;
    case 'eval':
      count(args, 1, 2);
      evalCode = await argument(args[1] ?? '-', deps);
      checkCode(evalCode);
      break;
    case 'canvas':
      count(args, 1);

      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(args[0]!))
        refuse('canvas name must match ^[a-z0-9][a-z0-9-]{0,63}$; choose a new name');
      break;
    default:
      refuse(`unknown command ${command}; use tw help`);
  }

  const root = await worktreeRoot(deps.cwd, deps.exec);
  const mine = await owner(root, deps.env, deps.exec);

  if (command === 'eval' || (command === 'session' && args[0] === 'new')) requireOwner(mine, deps.env);
  const baton = await readBaton(root);
  // An inherited or stale socket alone is not evidence that the caller is a live pi bridge.
  const piCaller = !deps.env.ULTIMATE_HOME && !!deps.env.PI_SOCKET && !!mine;

  if (
    baton?.holder === 'pi' &&
    !piCaller &&
    command !== 'status' &&
    command !== 'tools' &&
    !(command === 'session' && args[0] === 'ls') &&
    !(tool && readTools.has(tool))
  )
    refuse(`pi holds the baton for ${root}; only reading works`);
  const ports = await appPorts(root, deps.exec);

  if (requested !== undefined && !ports.includes(requested))
    refuse(`port ${requested} is not served by a beam.smp in ${root}; tw reaches only your own worktree's app`);
  let app: { port: number; client: Client };

  try {
    app = await resolveApp(root, ports, requested, deps.connect);
  } catch (error) {
    if (command !== 'status') throw error;
    const status = { root, ports, port: null, connectTab: 'unknown', baton: baton?.holder ?? null, sessions: [] };
    deps.print(args[0] === '--json' ? JSON.stringify(status) : JSON.stringify(status, null, 2));

    return 0;
  }

  const { port, client } = app;
  const directory = stateDirectory(deps.env);

  const call = async (name: string, values: ToolArgs) =>
    client.callTool(name, values, { timeoutMs: 600_000, onProgress: () => {} });

  const rawText = (result: Awaited<ReturnType<Client['callTool']>>) =>
    result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');

  const textOf = (result: Awaited<ReturnType<Client['callTool']>>) => rewriteOpenHint(rawText(result), port);

  /** An error result's text when it is one text part and nothing else, as Tidewave's own errors are; otherwise ''. */
  const errorText = (result: Awaited<ReturnType<Client['callTool']>>) =>
    result.isError && result.content.length === 1 && result.content[0]!.type === 'text' ? result.content[0]!.text : '';

  /** Helium's Connect tabs for this port, or undefined when CDP can't be read. Read-only. */
  const connectTabs = async (): Promise<Tab[] | undefined> => {
    try {
      const tabs = await cdp('/json/list', deps);

      return isTargetList(tabs) ? candidates(tabs.filter(isPage), port, connectUrl(port)) : undefined;
    } catch {
      return;
    }
  };

  /** The connected client names, waiting up to `rounds` × 50 ms for `wanted`; undefined when the read can't run. */
  const clientList = async (rounds = 1, wanted: string[] = []): Promise<string[] | undefined> => {
    // Under a pi baton project_eval is a writing tool for everyone but that pi, so tw never calls it there.
    if (baton?.holder === 'pi' && !piCaller) return;

    try {
      const result = await call('project_eval', { code: clientNames(rounds), arguments: wanted });

      return result.isError ? undefined : parseNames(rawText(result));
    } catch {
      return;
    }
  };

  /** Name the state a port is in once its client is missing or silent; every outcome is one stderr line, exit 1. */
  const lostState = async (why: string, recorded: Session[]): Promise<TwError> => {
    const tabs = await connectTabs();
    const own = recorded.filter((session) => ownsSession(session, mine, root, port));

    if (tabs && !tabs.length)
      return new TwError(
        noTab(
          port,
          own.map((session) => session.sid),
        ),
        1,
      );
    const names = await clientList();

    // Names are app-wide and carry no tab, so another live name never proves a reload: only a closed tab is dead.
    const dead = own.filter((session) => clientState(session, names, tabs) === 'dead');

    return new TwError(
      tabNotAnswering(
        port,
        tabs ? true : undefined,
        why,
        own.flatMap((session) => (dead.includes(session) ? [] : [session.sid])),
        dead.map((session) => session.sid),
      ),
      1,
    );
  };

  const printResult = async (result: Awaited<ReturnType<Client['callTool']>>) => {
    for (const part of result.content) {
      if (part.type === 'text') deps.print(rewriteOpenHint(part.text, port));

      if (part.type === 'image') {
        const directory = join(root, 'tmp', 'tidewave');
        await mkdir(directory, { recursive: true });
        const extension = part.mimeType === 'image/jpeg' ? 'jpg' : part.mimeType === 'image/webp' ? 'webp' : 'png';
        const path = join(directory, `${randomUUID()}.${extension}`);
        await writeFile(path, Buffer.from(part.data, 'base64'), { flag: 'wx' });
        deps.print(path);
      }
    }

    return result.isError ? 1 : 0;
  };

  try {
    if (command === 'status') {
      const tabs = await connectTabs();
      const recorded = await sessions(directory, port);
      const names = recorded.length ? await clientList() : undefined;

      const status = {
        root,
        ports,
        port,
        connectTab: tabs ? !!tabs.length : 'unknown',
        baton: baton?.holder ?? null,
        sessions: recorded.map((session) => ({
          ...session,
          mine: ownsSession(session, mine, root, port),
          client: clientState(session, names, tabs),
        })),
      };

      deps.print(args[0] === '--json' ? JSON.stringify(status) : JSON.stringify(status, null, 2));

      return 0;
    }

    if (command === 'open') {
      deps.print(
        JSON.stringify(await focusOrOpen({ port, url: `http://localhost:${port}/tidewave/connect` }, deps, 'agent')),
      );

      return 0;
    }

    if (command === 'tools') {
      for (const tool of await client.listTools())
        deps.print(`${tool.name}: ${Object.keys(tool.inputSchema.properties ?? {}).join(', ')}`);

      return 0;
    }

    if (command === 'session') {
      const recorded = await sessions(directory, port);

      if (args[0] === 'ls') {
        const tabs = recorded.length ? await connectTabs() : undefined;
        const names = recorded.length ? await clientList() : undefined;

        // The client state goes last: the owner itself may contain spaces, and callers read the first fields.
        for (const session of recorded)
          deps.print(
            `${session.sid} ${ownsSession(session, mine, root, port) ? 'mine' : 'other'} ${session.owner} client:${clientState(session, names, tabs)}`,
          );

        return 0;
      }

      const near = args[2];

      if (near) requireSession(recorded, near, mine, root, port);
      const waiting = await call('project_eval', { code: browserWait });

      if (waiting.isError) return printResult(waiting);

      if (textOf(waiting).includes(':timeout'))
        throw await lostState('no browser client connected within 10 s', recorded);

      let result;

      try {
        result = await call('browser_eval', near ? { action: 'new-session', sid: near } : { action: 'new-session' });
      } catch (error) {
        // Tidewave's direct-sid path (--near) waits without a limit; a session may still be made in the page.
        if (near && error instanceof Error && error.name === 'McpTimeoutError')
          throw new TwError(
            `sid ${near}: no answer in 600 s (Tidewave waits without a limit; a hidden tab may be throttled), so a new session may still be made in that tab without tw recording it: run tw status, and don't repeat tw session new --near in a loop.`,
            1,
          );
        throw error;
      }

      // Tidewave's broadcast found a client registered but none answered in 2×5 s, or none at all.
      if (upstreamError(errorText(result), 'no-browser'))
        throw await lostState('its browser client did not answer the new-session request', recorded);

      // --near goes through Tidewave's direct-sid path. Neither outcome is retried: a session may have been made.
      if (near && upstreamError(errorText(result), 'no-sid-client', near))
        throw await lostState(`no connected browser owns sid ${near}, so no session was made`, recorded);

      if (near && upstreamError(errorText(result), 'disconnected'))
        throw new TwError(
          `sid ${near}: ${DISCONNECTED} A new session may have been made in that tab without tw recording it: run tw status, and don't repeat tw session new --near in a loop.`,
          1,
        );

      if (result.isError) return printResult(result);
      const sid = /[a-z]+-[a-z]+#\d+/.exec(textOf(result))?.[0];

      if (!sid) throw new TwError(`browser_eval returned no sid: ${textOf(result)}`, 1);
      // The port's only Connect tab, so a later status can tell a closed tab's sids apart; none when ambiguous.
      const tabs = await connectTabs();

      const session: Session = {
        sid,
        owner: requireOwner(mine, deps.env),
        root,
        port,
        createdAt: new Date().toISOString(),
      };

      if (tabs?.length === 1) session.targetId = tabs[0]!.id;
      await recordSession(directory, session);

      // A Connect tab without Tidewave's sign-in (kept per origin, so per port) hands out sessions that refuse every
      // eval. Probe once with an expression that touches nothing and logs nothing; any other outcome is left to the
      // agent's own first eval, so a signed-in port prints exactly what it did before.
      let refused = '';

      try {
        const probe = await call('browser_eval', { action: 'eval', sid, action_inputs: { code: 'void 0' } });

        if (probe.isError) refused = rawText(probe);
      } catch (error) {
        refused = error instanceof Error ? error.message : String(error);
      }

      if (refused.includes(SIGN_IN_REFUSAL))
        throw new TwError(
          `${signInNeeded(port)} Session ${sid} is kept and recorded as yours: retry tw eval ${sid} after the sign-in.`,
          1,
        );

      return printResult(result);
    }

    if (command === 'eval') {
      const recorded = await sessions(directory, port);
      const sid = args[0]!;
      requireSession(recorded, sid, mine, root, port);

      const evaluate = async () => {
        try {
          return await call('browser_eval', { action: 'eval', sid, action_inputs: { code: evalCode } });
        } catch (error) {
          if (error instanceof Error && error.name === 'McpTimeoutError') throw new TwError(noAnswer(sid, 600), 1);
          throw error;
        }
      };

      // The sign-in refusal and every other outcome print as before. Only Tidewave's own complete lost-client errors
      // are classified: a page's error or log containing the same words prints as it is and is never retried.
      const outcome = async (result: Awaited<ReturnType<Client['callTool']>>) => {
        const text = errorText(result);

        // The client's socket died while the eval was out: it may have run, so never repeat it.
        if (upstreamError(text, 'disconnected')) throw new TwError(mayHaveRun(sid), 1);

        return upstreamError(text, 'no-sid-client', sid) ? undefined : printResult(result);
      };

      const first = await outcome(await evaluate());

      if (first !== undefined) return first;
      // The sid's client name isn't registered, so the eval never ran. A hidden tab reconnects under the same name
      // within seconds: wait up to 10 s for it and retry once.
      const names = await clientList(200, [clientOf(sid)]);

      if (names?.includes(clientOf(sid))) {
        const second = await outcome(await evaluate());

        if (second !== undefined) return second;

        throw await lostState(`sid ${sid}'s client dropped again before tw's single retry ran`, recorded);
      }

      throw await lostState(
        names
          ? `no browser client for sid ${sid} came back within 10 s`
          : `no connected browser owns sid ${sid}, and tw could not read the client names to wait for it`,
        recorded,
      );
    }

    if (command === 'canvas') {
      const path = join(root, 'tmp', 'tidewave', 'canvas', `${args[0]}.html`);

      if (
        await lstat(path).then(
          () => true,
          (error) => {
            if (missing(error)) return false;
            throw error;
          },
        )
      )
        refuse(`canvas already exists: ${path}; choose a new name`);
      await mkdir(dirname(path), { recursive: true });
      const result = await call('create_design_canvas', { path });

      if (result.isError) return printResult(result);
      deps.print(path);

      return 0;
    }

    return printResult(await call(tool!, input));
  } catch (error) {
    // The refusal can also arrive as a thrown MCP error; name this port rather than a placeholder.
    if (!(error instanceof TwError) && String(error instanceof Error ? error.message : error).includes(SIGN_IN_REFUSAL))
      throw new TwError(signInNeeded(port), 1);
    throw error;
  } finally {
    await client.close();
  }
}

export async function main(argv: string[], deps = dependencies()): Promise<number> {
  try {
    return await execute(argv, deps);
  } catch (error) {
    // A refusal is one actionable stderr line, including if upstream embeds newlines.
    console.error(rewriteOpenHint(error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' '));

    return error instanceof TwError ? error.exitCode : 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
