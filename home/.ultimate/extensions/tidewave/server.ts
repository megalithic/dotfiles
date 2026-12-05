import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context';
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import type { ConversationId, Harness } from '@earendil-works/pi-durable';
import { toLlmContent } from '@earendil-works/pi-mcp';
import { map, obj, opt, str, unknown } from '@earendil-works/pi-schema';
import { readFileSync } from 'node:fs';
import { readRegistry, withUltimateApps } from '../../../.pi/agent/lib/registry.ts';
import { conversationApp, linkConversation, listing, openApp, ownApps, rewriteOpenHint, type LinkedApp } from './lib.ts';

type Host = {
  home: string;
  harness(): Harness;
  resource<T>(key: string, create: () => T): T;
  onOpen(callback: (opened: AsyncDisposableStack) => Promise<void>): void;
  onClose(callback: () => Promise<void>): void;
};

const controllers = new WeakMap<Host, { attach(id: number): Promise<LinkedApp> }>();
export const userActions = ['attach', 'inspect'];

async function attach(args: unknown, host: Host): Promise<LinkedApp> {
  const id = (args as { conversation?: unknown } | null)?.conversation;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1)
    throw new Error('Expected {conversation: positive integer}');
  const controller = controllers.get(host);
  if (!controller) throw new Error('Tidewave is not open');
  return controller.attach(id);
}

const run = promisify(execFile);

export const actions = {
  /** Focus the port's Tidewave tab in Helium or open one: `bin/tidewave-open`, which refuses non-Tidewave URLs. */
  async open(args: unknown, { signal }: { signal?: AbortSignal }) {
    const url = (args as { url?: unknown } | null)?.url;
    if (typeof url !== 'string') throw new Error('Expected {url: string}');
    const { stdout } = await run(join(homedir(), 'bin', 'tidewave-open'), [url], { signal, timeout: 15_000 });
    return JSON.parse(stdout) as { action: string; url: string; targetId?: string; ms: number };
  },
  async attach(args: unknown, { host }: { host: Host }) {
    const { port, origin } = await attach(args, host);
    return { port, origin };
  },
  async inspect(args: unknown, { host }: { host: Host }) {
    return (await attach(args, host)).link.inspect();
  },
};

/** project_eval can run long; progress notifications renew it. */
const CALL_TIMEOUT = 10 * 60_000;

const failure = (text: string) => ({ output: [{ type: 'text' as const, text }], isError: true });

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How often a hub looks for its conversations' apps: a new or restarted dev server is linked within this. */
const RECONCILE_MS = 5_000;

/** A critical toast through notify (notiwatchd), opening the conversation; it names the reason, never the prompt. */
function alertSeth(home: string, id: number, reason: string) {
  let open: string[] = [];
  try {
    const { port } = JSON.parse(readFileSync(join(home, 'ultimate.lock'), 'utf8')) as { port?: unknown };
    if (typeof port === 'number') open = ['-o', `http://127.0.0.1:${port}/?conversation=${id}`];
  } catch {}
  const args = ['-u', 'critical', '-s', 'tidewave', '-g', `tidewave-${id}`, '-t', 'Tidewave prompt not delivered'];
  execFile(join(process.env.HOME ?? '', 'bin/notify'), [...args, '-m', `#${id}: ${reason}`, ...open], { timeout: 10_000 }, (error) => {
    if (error) console.error(`Tidewave #${id}: notify failed: ${message(error)}`);
  });
}

async function cwdOf(host: Host, id: number, ctx: Context): Promise<string> {
  const agent = await (await host.harness().conversation(id as ConversationId, ctx))?.agent(ctx);
  if (!agent?.cwd) throw new Error(`No cwd for conversation #${id}`);
  return agent.cwd;
}

export default function tidewave(host: Host) {
  const remembered = host.resource(
    'tidewave.links',
    () => new Map<number, Omit<LinkedApp, 'link'> & { link?: LinkedApp['link'] }>(),
  );
  const pending = new Map<number, Promise<LinkedApp>>();
  let closed = false;
  const submit = async (id: number, content: string) => {
    const harness = host.harness();
    const conversation = await harness.conversation(id as ConversationId, BACKGROUND_CONTEXT);
    if (!conversation) throw new Error(`Conversation #${id} is unavailable`);
    await harness.commit(async (tx) => {
      await conversation.admit(tx, { type: 'input', content, whenBusy: 'followUp' });
    }, BACKGROUND_CONTEXT);
  };
  const open = async (id: number): Promise<LinkedApp> => {
    const previous = remembered.get(id);
    let app;
    try {
      app = await conversationApp(host.home, id, await cwdOf(host, id, BACKGROUND_CONTEXT));
    } catch (error) {
      // The conversation no longer owns an app (or a pi holds it): drop the old link with it.
      previous?.link?.stop();
      if (remembered.get(id) === previous) remembered.delete(id);
      throw error;
    }
    if (previous?.link && previous.port === app.port && previous.origin === app.origin) return previous as LinkedApp;
    previous?.link?.stop();
    const { link, ready } = linkConversation(
      app,
      id,
      submit,
      async () => conversationApp(host.home, id, await cwdOf(host, id, BACKGROUND_CONTEXT)),
      () => {
        if (remembered.get(id) === entry) remembered.delete(id);
      },
      undefined,
      undefined,
      (reason) => alertSeth(host.home, id, reason),
    );
    const entry = { port: app.port, origin: app.origin, link };
    remembered.set(id, entry);
    // The link stays up without Helium or tabs: it reconnects to CDP itself and links tabs as they open.
    await ready;
    return entry;
  };
  const controller = {
    attach(id: number): Promise<LinkedApp> {
      if (closed) return Promise.reject(new Error('Tidewave is closing'));
      const existing = pending.get(id);
      if (existing) return existing;
      const opening = open(id).finally(() => pending.delete(id));
      pending.set(id, opening);
      return opening;
    },
  };
  controllers.set(host, controller);
  // Every app a conversation of this hub runs gets a standing link, found by process each round: nothing to
  // register, so a hub, dev-server or pidewaved restart needs nobody to attach again. A link whose app went away
  // stays until a prompt finds it gone (and says so loudly) or the next round links the app's new port.
  const lastError = new Map<number, string>();
  const reconcile = async () => {
    const own = await ownApps(await withUltimateApps(readRegistry()), host.home);
    const ids = new Set(own.flatMap((app) => (app.owner.kind === 'ultimate' ? [app.owner.conversation] : [])));
    // An app that stopped, moved to a pi or changed owner: drop its link now, so it never acts on another's tab.
    for (const [id, entry] of remembered) {
      if (ids.has(id) || pending.has(id)) continue;
      entry.link?.stop();
      remembered.delete(id);
    }
    for (const app of own) {
      if (closed || app.owner.kind !== 'ultimate') return;
      const id = app.owner.conversation;
      const current = remembered.get(id);
      if (current?.link && current.port === app.port && current.origin === app.origin) continue;
      await controller.attach(id).then(
        () => lastError.delete(id),
        (error) => {
          // Logged once per reason, not every round (Helium closed, a pi lease on the worktree).
          if (lastError.get(id) !== message(error)) console.error(`Tidewave #${id}: ${message(error)}`);
          lastError.set(id, message(error));
        },
      );
    }
  };
  host.onOpen(async (opened: AsyncDisposableStack) => {
    let running = false;
    const round = () => {
      if (running || closed) return;
      running = true;
      void reconcile()
        .catch((error) => console.error(`Tidewave: ${message(error)}`))
        .finally(() => (running = false));
    };
    round();
    const timer = setInterval(round, RECONCILE_MS);
    timer.unref?.();
    opened.defer(() => clearInterval(timer));
  });
  host.onClose(async () => {
    closed = true;
    controllers.delete(host);
    await Promise.allSettled(pending.values());
    for (const entry of remembered.values()) {
      entry.link?.stop();
      delete entry.link;
    }
  });
  return defineExtension({
    name: 'tidewave',
    tools: [
      defineTool({
        name: 'tidewave',
        description:
          "Use Tidewave MCP of the Phoenix app your own worktree runs (found by its process, on 127.0.0.1; no other app is reachable): tidewave {} lists its tools with input schemas, tidewave {tool, args} calls one. project_eval and execute_sql_query run code and SQL in that dev app. browser_eval needs a connected Helium tab: run ~/bin/tidewave-open <PORT>, which focuses the port's existing Connect tab or opens one (never open -a Helium: a second tab is a second client without the sessions). A connected browser isn't a session: browser_eval {action:'help'} reserves a new one and returns 'Active session: <sid>'; keep that sid and drive it with {action:'eval', sid, action_inputs:{code}}. While pi holds the worktree's baton, only listing, get_logs, get_docs and get_source_location work.",
        parameters: obj({
          tool: opt(str({ description: 'The Tidewave tool to call; omit to list the tools' })),
          args: opt(map(unknown(), { description: "The tool's arguments, matching its input schema" })),
        }),
        replay: 'unsafe',
        async execute({ tool, args }, api, ctx) {
          let app;
          try {
            app = await openApp(await cwdOf(host, api.conversationId, ctx));
          } catch (error) {
            return failure(rewriteOpenHint(message(error)));
          }
          try {
            if (!tool)
              return {
                output: [{ type: 'text' as const, text: rewriteOpenHint(listing(app, await app.client.listTools())) }],
              };
            const result = await app.client.callTool(tool, args ?? {}, {
              signal: ctx.abortSignal,
              timeoutMs: CALL_TIMEOUT,
              onProgress: () => {},
            });
            return {
              output: toLlmContent(result).map((part) =>
                part.type === 'text' ? { ...part, text: rewriteOpenHint(part.text) } : part,
              ),
              isError: result.isError === true,
            };
          } catch (error) {
            return failure(
              rewriteOpenHint(`Tidewave ${tool ?? 'tools/list'} at 127.0.0.1:${app.port} failed: ${message(error)}`),
            );
          } finally {
            await app.client.close().catch(() => {});
          }
        },
      }),
    ],
  });
}
