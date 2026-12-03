import { afterEach, describe, expect, test } from 'bun:test';
import {
  appOrigins,
  createBrowserLink,
  type PageMessage,
  parsePageMessage,
  pickTab,
  tabKind,
} from '../agent/extensions/pidewave/browser.ts';
import type { Tab } from '../agent/extensions/pidewave/lease.ts';

const origin = 'http://localhost:4123';

type Sent = { id: number; method: string; params: { [key: string]: string | boolean | number }; sessionId?: string };

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const until = async (check: () => boolean, label: string): Promise<void> => {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error(`timed out waiting for ${label}`);
};

const targets = [
  { targetId: 'app', type: 'page', url: `${origin}/orders`, title: 'Orders' },
  { targetId: 'connect', type: 'page', url: `${origin}/tidewave/connect`, title: 'Connect' },
  { targetId: 'ide', type: 'page', url: `${origin}/tidewave`, title: 'IDE' },
  { targetId: 'loopback', type: 'page', url: 'http://admin.localhost:4123/', title: 'Admin' },
  { targetId: 'foreign', type: 'page', url: 'http://localhost:4999/', title: 'Other app' },
  { targetId: 'worker', type: 'service_worker', url: `${origin}/sw.js`, title: '' },
];

// A fake Chrome: /json/version plus a browser WebSocket that answers CDP commands.
const fakeBrowser = (flaky = false) => {
  const sent: Sent[] = [];
  let peer: { send(text: string): void } | undefined;

  const server = Bun.serve({
    port: 0,
    fetch(request, srv) {
      if (new URL(request.url).pathname === '/json/version') {
        return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser/x` });
      }

      return srv.upgrade(request) ? undefined : new Response('no', { status: 400 });
    },
    websocket: {
      open(ws) {
        peer = ws;
      },
      message(ws, raw) {
        const message: Sent = JSON.parse(String(raw));
        sent.push(message);

        const result =
          message.method === 'Target.attachToTarget'
            ? { sessionId: `s-${message.params.targetId}` }
            : message.method === 'Runtime.evaluate'
              ? { result: { value: 'active' } }
              : {};

        ws.send(JSON.stringify({ id: message.id, result }));

        // Like Chrome after Runtime.enable: the page's main world, a cross-origin iframe, and an isolated world.
        if (message.method === 'Runtime.enable' && message.sessionId) {
          const url = targets.find((target) => `s-${target.targetId}` === message.sessionId)!.url;

          for (const context of [
            { id: 1, origin: new URL(url).origin, auxData: { isDefault: true } },
            { id: 2, origin: 'http://localhost:4999', auxData: { isDefault: true } },
            { id: 3, origin: new URL(url).origin, auxData: { isDefault: false } },
          ]) {
            ws.send(
              JSON.stringify({
                method: 'Runtime.executionContextCreated',
                params: { context },
                sessionId: message.sessionId,
              }),
            );
          }
        }

        if (message.method === 'Target.setDiscoverTargets') {
          for (const targetInfo of targets)
            ws.send(JSON.stringify({ method: 'Target.targetCreated', params: { targetInfo } }));

          // A tab that leaves the origin before its attach answer arrives.
          if (flaky) {
            const targetInfo = { targetId: 'flaky', type: 'page', url: `${origin}/x`, title: '' };
            ws.send(JSON.stringify({ method: 'Target.targetCreated', params: { targetInfo } }));
            ws.send(
              JSON.stringify({
                method: 'Target.targetInfoChanged',
                params: { targetInfo: { ...targetInfo, url: 'https://example.com/' } },
              }),
            );
          }
        }
      },
    },
  });

  cleanups.push(() => server.stop(true));

  return {
    endpoint: `http://127.0.0.1:${server.port}`,
    sent,
    emit: (
      method: string,
      params: { [key: string]: string | number | { [key: string]: string } },
      sessionId?: string,
    ) => peer?.send(JSON.stringify(sessionId ? { method, params, sessionId } : { method, params })),
    commands: (method: string) => sent.filter((message) => message.method === method),
  };
};

const linked = (endpoint: string) => {
  const messages: [PageMessage, Tab][] = [];
  let changes = 0;

  const link = createBrowserLink(
    origin,
    {
      message: (message, tab) => messages.push([message, tab]),
      change: () => {
        changes += 1;
      },
    },
    endpoint,
  );

  cleanups.push(() => link.stop());

  return { link, messages, changes: () => changes };
};

describe('browser link', () => {
  test('attaches app and Connect tabs on the origin, in every form, and nothing else', async () => {
    const browser = fakeBrowser();
    const { link } = linked(browser.endpoint);
    link.start();
    await until(() => browser.commands('Page.addScriptToEvaluateOnNewDocument').length === 3, 'scripts installed');
    await until(() => link.tabs().length === 3, 'tabs');

    expect(link.state()).toBe('up');
    expect(browser.commands('Target.attachToTarget').map((message) => message.params.targetId)).toEqual([
      'app',
      'connect',
      'loopback',
    ]);
    expect(link.tabs().map((tab) => [tab.targetId, tab.kind])).toEqual([
      ['app', 'app'],
      ['connect', 'connect'],
      ['loopback', 'app'],
    ]);

    for (const sessionId of ['s-app', 's-connect', 's-loopback']) {
      const methods = browser.sent
        .filter((message) => message.sessionId === sessionId)
        .map((message) => message.method);

      expect(methods).toEqual([
        'Runtime.enable',
        'Runtime.addBinding',
        'Page.enable',
        'Page.addScriptToEvaluateOnNewDocument',
      ]);
    }

    // The link adds itself in this document and every later one (a reload, a navigation), before the shim runs.
    const script = browser.commands('Page.addScriptToEvaluateOnNewDocument')[0]!.params;
    expect(script.runImmediately).toBe(true);
    expect(String(script.source)).toStartWith('(window.__pidewaveLinks = window.__pidewaveLinks || new Set()).add(');
    expect(String(script.source)).toContain('window.__pidewaveShim');
  });

  test('binding calls are trusted by CDP session, not by payload', async () => {
    const browser = fakeBrowser();
    const { link, messages } = linked(browser.endpoint);
    link.start();
    await until(() => link.tabs().length === 3, 'tabs');

    const prompt = JSON.stringify({ kind: 'prompt', text: '<user_prompt>hi</user_prompt>', href: 'http://evil/' });
    browser.emit('Runtime.bindingCalled', { name: '__pidewave', payload: prompt, executionContextId: 1 }, 's-app');
    browser.emit('Runtime.bindingCalled', { name: '__pidewave', payload: prompt, executionContextId: 1 }, 's-unknown');
    browser.emit('Runtime.bindingCalled', { name: 'other', payload: prompt, executionContextId: 1 }, 's-app');

    // Same tab, but a cross-origin iframe, an isolated world, and an unknown context.
    for (const executionContextId of [2, 3, 99]) {
      browser.emit('Runtime.bindingCalled', { name: '__pidewave', payload: prompt, executionContextId }, 's-app');
    }

    browser.emit(
      'Runtime.bindingCalled',
      { name: '__pidewave', payload: '{"kind":"exec"}', executionContextId: 1 },
      's-app',
    );
    browser.emit(
      'Runtime.bindingCalled',
      { name: '__pidewave', payload: '{"kind":"active"}', executionContextId: 1 },
      's-connect',
    );
    await until(() => messages.length === 2, 'messages');

    expect(messages[0]).toEqual([
      { kind: 'prompt', text: '<user_prompt>hi</user_prompt>' },
      { targetId: 'app', url: `${origin}/orders`, title: 'Orders', kind: 'app' },
    ]);
    expect(messages[1]![0]).toEqual({ kind: 'active' });
    expect(link.tabs().find((tab) => tab.targetId === 'connect')?.lastActiveAt).toBeString();
  });

  test('a tab that navigates away is detached and forgotten', async () => {
    const browser = fakeBrowser();
    const { link } = linked(browser.endpoint);
    link.start();
    await until(() => link.tabs().length === 3, 'tabs');

    browser.emit('Target.targetInfoChanged', {
      targetInfo: { targetId: 'app', type: 'page', url: 'https://example.com/', title: 'x' },
    });
    await until(() => browser.commands('Target.detachFromTarget').length === 1, 'detach');
    expect(browser.commands('Target.detachFromTarget')[0]!.params).toEqual({ sessionId: 's-app' });
    expect(link.tabs().map((tab) => tab.targetId)).toEqual(['connect', 'loopback']);

    browser.emit('Target.targetDestroyed', { targetId: 'connect' });
    await until(() => link.tabs().length === 1, 'destroyed');
  });

  test('a tab that leaves while attaching is detached and never linked', async () => {
    const browser = fakeBrowser(true);
    const { link } = linked(browser.endpoint);
    link.start();
    await until(() => browser.commands('Target.detachFromTarget').length === 1, 'detach');
    expect(browser.commands('Target.detachFromTarget')[0]!.params).toEqual({ sessionId: 's-flaky' });
    await until(() => link.tabs().length === 3, 'tabs');
    expect(link.tabs().map((tab) => tab.targetId)).not.toContain('flaky');
    // Only the switch-off before detaching; the shim was never installed.
    expect(browser.sent.filter((message) => message.sessionId === 's-flaky').map((message) => message.method)).toEqual([
      'Runtime.evaluate',
    ]);
  });

  test('inspect runs in the most recently active tab', async () => {
    const browser = fakeBrowser();
    const { link } = linked(browser.endpoint);
    link.start();
    await until(() => link.tabs().length === 3, 'tabs');
    browser.emit(
      'Runtime.bindingCalled',
      { name: '__pidewave', payload: '{"kind":"active"}', executionContextId: 1 },
      's-loopback',
    );
    await until(() => link.tabs().some((tab) => tab.lastActiveAt), 'active');

    expect(await link.inspect(undefined, false)).toBe('active');
    const evaluate = browser.commands('Runtime.evaluate').at(-1)!;
    expect(evaluate.sessionId).toBe('s-loopback');
    // Inspect checks the tab's own origin, so an admin.localhost tab of a localhost endpoint works.
    expect(String(evaluate.params.expression)).toContain(JSON.stringify('http://admin.localhost:4123'));
  });

  test('stop detaches every tab; no browser means down', async () => {
    const browser = fakeBrowser();
    const { link } = linked(browser.endpoint);
    link.start();
    await until(() => link.tabs().length === 3, 'tabs');
    link.stop();
    expect(link.state()).toBe('down');
    await until(() => browser.commands('Target.detachFromTarget').length === 3, 'detach all');

    // Each tab's shim is switched off just before its session detaches.
    const order = browser.sent.filter((message) => message.sessionId === 's-app').map((message) => message.method);
    expect(order.slice(-1)).toEqual(['Runtime.evaluate']);
    expect(
      browser
        .commands('Runtime.evaluate')
        .filter((message) =>
          String(message.params.expression).startsWith('window.__pidewaveLinks && window.__pidewaveLinks.delete('),
        ),
    ).toHaveLength(3);

    const offline = linked('http://127.0.0.1:9');
    offline.link.start();
    await until(() => offline.changes() >= 0 && offline.link.state() === 'down', 'down');
    expect(await offline.link.inspect()).toContain('no CDP');
  });
});

describe('browser helpers', () => {
  test('page messages are parsed strictly', () => {
    expect(parsePageMessage('{"kind":"prompt","text":"x"}')).toEqual({ kind: 'prompt', text: 'x' });
    expect(parsePageMessage('{"kind":"prompt","text":"  "}')).toBeUndefined();
    expect(parsePageMessage('{"kind":"focus-pi","extra":1}')).toEqual({ kind: 'focus-pi' });
    expect(parsePageMessage('{')).toBeUndefined();
    expect(parsePageMessage('[]')).toBeUndefined();
  });

  test('the app is its port on any loopback name', () => {
    const ofApp = appOrigins(origin);

    for (const same of [
      'http://127.0.0.1:4123',
      'http://admin.localhost:4123',
      'http://a.b.localhost:4123',
      'http://[::1]:4123',
    ]) {
      expect(ofApp(same)).toBe(true);
      expect(appOrigins(same)(origin)).toBe(true);
    }

    for (const other of [
      'http://localhost:4999',
      'https://localhost:4123',
      'http://localhost.evil:4123',
      'http://evillocalhost:4123',
      'http://127.0.0.2:4123',
      'http://example.com:4123',
      'null',
      '',
    ]) {
      expect(ofApp(other)).toBe(false);
    }

    // A non-loopback origin only matches itself.
    expect(appOrigins('http://example.com:4123')('http://example.com:4123')).toBe(true);
    expect(appOrigins('http://example.com:4123')(origin)).toBe(false);
  });

  test('tab kinds and picking', () => {
    const ofApp = appOrigins(origin);
    expect(tabKind(`${origin}/x?y#z`, ofApp)).toBe('app');
    expect(tabKind('http://admin.localhost:4123/tidewave/connect', ofApp)).toBe('connect');
    expect(tabKind(`${origin}/tidewave/anything`, ofApp)).toBeUndefined();
    expect(tabKind('http://localhost:4999/', ofApp)).toBeUndefined();
    expect(tabKind('not a url', ofApp)).toBeUndefined();

    const connect: Tab = { targetId: 'c', url: '', title: '', kind: 'connect' };
    const app: Tab = { targetId: 'a', url: '', title: '', kind: 'app' };
    expect(pickTab([connect, app])?.targetId).toBe('a');
    expect(pickTab([app, { ...connect, lastActiveAt: '2026-01-01T00:00:00.000Z' }])?.targetId).toBe('c');
    expect(pickTab([])).toBeUndefined();
  });
});
