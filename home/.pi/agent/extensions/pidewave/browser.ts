/**
 * Browser link: one CDP WebSocket from the lease holder to Helium (port 9223),
 * attached to every page target on this Pi's Phoenix origin in every window,
 * including Tidewave Connect pages. Each attached tab gets `shim.js` and the
 * `__pidewave` binding, so a tab reaches exactly this Pi, and Pi can evaluate
 * in any tab. Runtime.enable is required for Runtime.bindingCalled; the binding
 * and the injected script reach same-origin iframes and survive navigation
 * (checked against Helium/Chrome 150).
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { Tab } from './lease.ts';
import { isJsonNumber, isJsonObject, isJsonString, type JsonValue } from './shared.ts';

const BINDING = '__pidewave';

const RETRY_MS = 10_000;

/**
 * The links on a page, by id, read by the shim's off(). Each link adds itself in the current document and, through
 * a new-document script of its own session, in every document after a navigation; a detached session's scripts stop
 * running, so a link is gone from the next document without anyone counting.
 */
export const linkIn = (id: string): string =>
  `(window.__pidewaveLinks = window.__pidewaveLinks || new Set()).add(${JSON.stringify(id)})`;

export const linkOut = (id: string): string =>
  `window.__pidewaveLinks && window.__pidewaveLinks.delete(${JSON.stringify(id)})`;

const COMMAND_TIMEOUT_MS = 5_000;

const BROWSER_BUNDLE = 'net.imput.helium';

const SHIM = fs.readFileSync(new URL('./shim.js', import.meta.url), 'utf8');

const INSPECT = fs.readFileSync(new URL('./inspect.js', import.meta.url), 'utf8');

/** The Inspect script as one expression for Runtime.evaluate. */
export const inspectExpression = (origin: string): string =>
  `(${INSPECT.trim().replace(/;$/, '')})(${JSON.stringify(origin)})`;

export type PageMessage =
  | { kind: 'prompt'; text: string }
  | { kind: 'active' }
  | { kind: 'inspect' }
  | { kind: 'focus-pi' };

export type LinkEvents = {
  message(message: PageMessage, tab: Tab): void;
  change(): void;
};

export type BrowserLink = {
  start(): void;
  stop(): void;
  state(): 'up' | 'down';
  tabs(): Tab[];
  evaluate(targetId: string, expression: string): Promise<JsonValue | undefined>;
  inspect(targetId?: string, raise?: boolean): Promise<string>;
};

/** Parse a binding payload; only these messages exist, everything else is dropped. */
export const parsePageMessage = (payload: string): PageMessage | undefined => {
  try {
    const value: JsonValue = JSON.parse(payload);

    if (!isJsonObject(value)) return;

    if (value.kind === 'prompt' && isJsonString(value.text) && value.text.trim()) {
      return { kind: 'prompt', text: value.text };
    }

    if (value.kind === 'active' || value.kind === 'inspect' || value.kind === 'focus-pi') return { kind: value.kind };
  } catch {}
};

/** Tabs of this app that pidewave links: app pages and the Connect page, not other Tidewave pages. */
export const tabKind = (url: string, ofApp: (origin: string) => boolean): Tab['kind'] | undefined => {
  try {
    const parsed = new URL(url);

    if (!ofApp(parsed.origin)) return;

    if (parsed.pathname === '/tidewave/connect') return 'connect';

    return parsed.pathname === '/tidewave' || parsed.pathname.startsWith('/tidewave/') ? undefined : 'app';
  } catch {}
};

/** Most recently active tab first; never-active app tabs before Connect tabs. */
export const pickTab = (tabs: Tab[]): Tab | undefined =>
  tabs.toSorted(
    (a, b) =>
      (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? '') ||
      Number(a.kind === 'connect') - Number(b.kind === 'connect'),
  )[0];

type Pending = { resolve(value: { [key: string]: JsonValue }): void; reject(error: Error): void };

type Linked = Tab & { sessionId?: string; contexts?: Map<number, string> };

const plain = ({ sessionId: _session, contexts: _contexts, ...tab }: Linked): Tab => tab;

const LOOPBACK = /^(?:localhost|(?:[a-z0-9-]+\.)+localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * Whether an origin belongs to this app: the same scheme and port on any loopback
 * name (localhost, *.localhost such as admin.localhost, 127.0.0.1, [::1]) serves the same Phoenix app.
 */
export const appOrigins = (origin: string): ((candidate: string) => boolean) => {
  const app = new URL(origin);
  const loopback = LOOPBACK.test(app.hostname);

  return (candidate) => {
    try {
      const url = new URL(candidate);

      return (
        url.origin === app.origin ||
        (loopback && url.protocol === app.protocol && url.port === app.port && LOOPBACK.test(url.hostname))
      );
    } catch {
      return false;
    }
  };
};

export const createBrowserLink = (
  origin: string,
  events: LinkEvents,
  endpoint = `http://127.0.0.1:${process.env.PIDEWAVE_CDP_PORT || '9223'}`,
): BrowserLink => {
  const ofApp = appOrigins(origin);
  const linkId = crypto.randomUUID();
  const tabs = new Map<string, Linked>();
  const pending = new Map<number, Pending>();
  let socket: WebSocket | undefined;
  let up = false;
  let stopped = true;
  let nextId = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const send = (method: string, params: { [key: string]: JsonValue } = {}, sessionId?: string) =>
    new Promise<{ [key: string]: JsonValue }>((resolve, reject) => {
      const ws = socket;

      if (!ws || ws.readyState !== WebSocket.OPEN) return reject(new Error('CDP is not connected'));
      const id = ++nextId;

      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, COMMAND_TIMEOUT_MS);

      timer.unref?.();
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });

  // The shim stays in the page after detaching. Another owner's link (a pi, another hub) may share the tab, so each
  // link counts itself in and out; the shim stops forwarding and swallowing chords only when none is left.
  const detach = (sessionId: string): void => {
    void send('Runtime.evaluate', { expression: linkOut(linkId) }, sessionId).catch(() => {});
    void send('Target.detachFromTarget', { sessionId }).catch(() => {});
  };

  // A tab can leave the origin, close, or the link can stop while this awaits; then undo it.
  const attach = async (tab: Linked): Promise<void> => {
    let sessionId: JsonValue | undefined;
    const current = () => tabs.get(tab.targetId) === tab;

    try {
      ({ sessionId } = await send('Target.attachToTarget', { targetId: tab.targetId, flatten: true }));

      if (!isJsonString(sessionId)) throw new Error('no session');
      tab.sessionId = sessionId;
      tab.contexts = new Map();

      if (!current()) throw new Error('tab left');

      for (const [method, params] of [
        ['Runtime.enable', {}],
        ['Runtime.addBinding', { name: BINDING }],
        ['Page.enable', {}],
        ['Page.addScriptToEvaluateOnNewDocument', { source: `${linkIn(linkId)};\n${SHIM}`, runImmediately: true }],
      ] as const) {
        await send(method, params, sessionId);

        if (!current()) throw new Error('tab left');
      }

      events.change();
    } catch {
      if (isJsonString(sessionId)) detach(sessionId);

      if (current()) forget(tab.targetId);
    }
  };

  const forget = (targetId: string): void => {
    if (tabs.delete(targetId)) events.change();
  };

  const onTarget = (target: JsonValue | undefined): void => {
    if (!isJsonObject(target) || !isJsonString(target.targetId) || !isJsonString(target.url)) return;
    const kind = target.type === 'page' ? tabKind(target.url, ofApp) : undefined;
    const known = tabs.get(target.targetId);

    if (!kind) {
      if (known?.sessionId) detach(known.sessionId);

      return forget(target.targetId);
    }

    const title = isJsonString(target.title) ? target.title : '';

    if (known) {
      known.url = target.url;
      known.title = title;
      known.kind = kind;

      return events.change();
    }

    const tab: Linked = { targetId: target.targetId, url: target.url, title, kind };
    tabs.set(tab.targetId, tab);
    void attach(tab);
  };

  const bySession = (sessionId: JsonValue | undefined): Linked | undefined =>
    [...tabs.values()].find((candidate) => candidate.sessionId === sessionId);

  // Main-world contexts of each linked tab, by id, with the origin CDP reports for them.
  const onContext = (params: { [key: string]: JsonValue }, sessionId: JsonValue | undefined): void => {
    const contexts = bySession(sessionId)?.contexts;
    const context = params.context;

    if (!contexts || !isJsonObject(context) || !isJsonNumber(context.id) || !isJsonString(context.origin)) return;

    if (isJsonObject(context.auxData) && context.auxData.isDefault === true) contexts.set(context.id, context.origin);
  };

  const onBinding = (params: { [key: string]: JsonValue }, sessionId: JsonValue | undefined): void => {
    if (params.name !== BINDING || !isJsonString(params.payload) || !isJsonNumber(params.executionContextId)) return;
    const tab = bySession(sessionId);
    const callerOrigin = tab?.contexts?.get(params.executionContextId);

    // CDP names the calling frame's context; an iframe from another origin (another
    // localhost port) or an extension's isolated world shares the session but not the origin.
    if (!tab || !tabKind(tab.url, ofApp) || !callerOrigin || !ofApp(callerOrigin)) return;
    const message = parsePageMessage(params.payload);

    if (!message) return;

    if (message.kind === 'active') {
      tab.lastActiveAt = new Date().toISOString();
      events.change();
    }

    events.message(message, plain(tab));
  };

  const onMessage = (raw: string): void => {
    let message: JsonValue;

    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }

    if (!isJsonObject(message)) return;

    if (isJsonNumber(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);

      if (isJsonObject(message.error)) {
        waiter?.reject(new Error(isJsonString(message.error.message) ? message.error.message : 'CDP error'));
      } else waiter?.resolve(isJsonObject(message.result) ? message.result : {});

      return;
    }

    const params = isJsonObject(message.params) ? message.params : {};

    switch (message.method) {
      case 'Target.targetCreated':
      case 'Target.targetInfoChanged':
        return onTarget(params.targetInfo);
      case 'Target.targetDestroyed':
        return isJsonString(params.targetId) ? forget(params.targetId) : undefined;
      case 'Target.detachedFromTarget': {
        const tab = bySession(params.sessionId);

        return tab ? forget(tab.targetId) : undefined;
      }

      case 'Runtime.bindingCalled':
        return onBinding(params, message.sessionId);
      case 'Runtime.executionContextCreated':
        return onContext(params, message.sessionId);
      case 'Runtime.executionContextDestroyed':
        return isJsonNumber(params.executionContextId)
          ? void bySession(message.sessionId)?.contexts?.delete(params.executionContextId)
          : undefined;
      case 'Runtime.executionContextsCleared':
        return bySession(message.sessionId)?.contexts?.clear();
    }
  };

  const setUp = (next: boolean): void => {
    if (up === next) return;
    up = next;
    events.change();
  };

  const scheduleRetry = (): void => {
    if (stopped || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      void connect();
    }, RETRY_MS);
    retry.unref?.();
  };

  const drop = (): void => {
    socket = undefined;
    tabs.clear();

    for (const waiter of pending.values()) waiter.reject(new Error('CDP closed'));
    pending.clear();
    setUp(false);
    scheduleRetry();
  };

  const connect = async (): Promise<void> => {
    if (stopped || socket) return;

    try {
      const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(2_000) });
      const version: JsonValue = await response.json();

      if (!isJsonObject(version) || !isJsonString(version.webSocketDebuggerUrl)) throw new Error('no CDP');

      if (stopped) return;
      const ws = new WebSocket(version.webSocketDebuggerUrl);
      socket = ws;

      ws.addEventListener('message', (event) => {
        onMessage(String(event.data));
      });
      ws.addEventListener('close', () => {
        if (socket === ws) drop();
      });
      ws.addEventListener('error', () => ws.close());
      ws.addEventListener('open', () => {
        setUp(true);
        void send('Target.setDiscoverTargets', { discover: true }).catch(() => ws.close());
      });
    } catch {
      setUp(false);
      scheduleRetry();
    }
  };

  const evaluate = async (targetId: string, expression: string): Promise<JsonValue | undefined> => {
    const sessionId = tabs.get(targetId)?.sessionId;

    if (!sessionId) throw new Error('tab is not linked');
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);

    return isJsonObject(result.result) ? result.result.value : undefined;
  };

  const raiseBrowser = (): Promise<void> =>
    new Promise((resolve) => execFile('open', ['-b', BROWSER_BUNDLE], { timeout: 3_000 }, () => resolve()));

  const waitForTab = async (targetId: string): Promise<boolean> => {
    for (let i = 0; i < 50; i += 1) {
      if (tabs.get(targetId)?.sessionId) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return false;
  };

  // Never rejects: Helium can close or the tab can vanish at any step.
  const inspect = async (targetId?: string, raise = true): Promise<string> => {
    if (!up)
      return 'Helium has no CDP on port 9223; open Helium (it reads the port from its ExtraCommandLineSwitches defaults).';

    try {
      let tab = targetId ? tabs.get(targetId) : pickTab([...tabs.values()]);

      if (!tab) {
        const created = await send('Target.createTarget', { url: `${origin}/` });

        if (!isJsonString(created.targetId) || !(await waitForTab(created.targetId))) {
          return `Could not open ${origin} in Helium.`;
        }

        tab = tabs.get(created.targetId);
      }

      if (!tab) return `No tab on ${origin}.`;

      if (raise) {
        await send('Target.activateTarget', { targetId: tab.targetId });
        await raiseBrowser();
      }

      const result = await evaluate(tab.targetId, inspectExpression(new URL(tab.url).origin));

      return result === 'active' ? 'active' : `Tidewave Inspect did not start (${String(result)}).`;
    } catch (error) {
      return `Tidewave Inspect failed: ${error instanceof Error ? error.message : 'unknown error'}.`;
    }
  };

  return {
    start: () => {
      stopped = false;
      void connect();
    },
    stop: () => {
      stopped = true;
      clearTimeout(retry);
      retry = undefined;
      const ws = socket;

      // Detach so the binding and script stop reaching a Pi that no longer holds the port.
      for (const tab of tabs.values()) {
        if (tab.sessionId) detach(tab.sessionId);
      }

      socket = undefined;
      tabs.clear();
      setTimeout(() => ws?.close(), 200).unref?.();
      setUp(false);
    },
    state: () => (up ? 'up' : 'down'),
    tabs: () => [...tabs.values()].map(plain),
    evaluate,
    inspect,
  };
};
