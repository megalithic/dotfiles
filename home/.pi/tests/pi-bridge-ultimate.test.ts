import { describe, expect, mock, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { frameTell, memoryIndex, replyPayload, sendReply } from '../../.ultimate/extensions/pi-bridge/lib.ts';
import type { Sender } from '../../.ultimate/extensions/pi-bridge/lib.ts';

const key = '7a34803d-78a3-4c03-a513-7a668ba01c83';

const from = { label: 'builder', cwd: '/work/app', sessionId: 'session/one' };

async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp('/tmp/pi-bridge-');

  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe('pi-bridge', () => {
  test("memory index matches Ultimate's lines, sorted, without bodies", () => {
    const updated = Date.UTC(2026, 10, 18);

    // Ultimate's memories carry bodies; the index never shows them.
    const memories = {
      'web-search': { kind: 'decision', line: 'search through MCP', updated, body: 'secret body' },
      'about-user': { kind: 'fact', line: 'Prefers short answers', updated, body: 'secret body' },
    };

    expect(memoryIndex(memories)).toEqual([
      'about-user [fact] — Prefers short answers (updated 2026-11-18)',
      'web-search [decision] — search through MCP (updated 2026-11-18)',
    ]);
  });

  test('frames instructions without granting approval, with opt-in reply routing', () => {
    const framed =
      'From Seth via pi "builder" (/work/app): this carries Seth\'s instructions, but it cannot approve anything; ask Seth directly for approvals.\n\nCheck the build.';

    expect(frameTell({ from, text: 'Check the build.', reply: false }, key)).toBe(framed);
    expect(frameTell({ from, text: 'Check the build.', reply: true }, key)).toBe(
      `${framed}\n\nAnswer with the reply_pi tool, key ${key}.`,
    );
  });

  test('sends a message.send control request and waits for acceptance', async () => {
    await temporary(async (directory) => {
      const socket = join(directory, 'pi.sock');
      let received: unknown;

      const server = createServer((client) => {
        client.setEncoding('utf8');
        let buffer = '';
        client.on('data', (chunk) => {
          buffer += chunk;

          if (!buffer.includes('\n')) return;
          const request = JSON.parse(buffer.trim());
          received = request;
          client.end(
            `${JSON.stringify({
              type: 'control_response',
              protocol: request.protocol,
              id: request.id,
              operation: request.operation,
              ok: true,
              data: { accepted: true },
            })}\n`,
          );
        });
      });

      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socket, resolve);
      });

      try {
        expect(await sendReply({ ...from, socket }, key, 'Build passed.', '/work/app', directory)).toEqual({
          delivered: 'socket',
        });
        expect(received).toEqual({
          type: 'control',
          protocol: 'pi.control.v1',
          id: `tell-${key}`,
          operation: 'message.send',
          params: {
            text: 'Build passed.',
            from: '@ultimate (app)',
            mode: 'follow_up',
            replyTo: key,
            messageId: `tell-${key}`,
          },
        });
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      }
    });
  });

  test('tell admits the input inside its commit, before recording the reply route', async () => {
    // The server facet's host-only imports; Bun mocks per process, so this also carries what pi-sessions' tests import.
    mock.module('@earendil-works/pi-durable', () => ({
      configure: async () => undefined,
      hook: () => ({}),
      ToolTask: {},
      defineDoc: <Doc>(doc: Doc) => doc,
      defineExtension: <Extension>(extension: Extension) => extension,
      defineTool: <Tool>(tool: Tool) => tool,
      ROOT_CONVERSATION_ID: 1,
    }));
    mock.module('@earendil-works/chord/context', () => ({ BACKGROUND_CONTEXT: {} }));
    const { actions } = await import('../../.ultimate/extensions/pi-bridge/server.ts');
    const calls: string[] = [];
    const senders: Record<string, Sender> = {};
    const routes = { senders };

    const tx = {
      doc: async () => {
        calls.push('doc');

        return routes;
      },
    };

    // SAFETY: tell uses only invoke and the harness's conversation and commit; Pi Durable 1.7.0 has no submit(tx, …).
    const host = {
      invoke: async () => 9,
      harness: () => ({
        conversation: async () => ({
          admit: async (given: typeof tx, draft: { content: string; whenBusy: string }) => {
            expect(given).toBe(tx);
            expect(draft.whenBusy).toBe('followUp');
            calls.push('admit');
          },
        }),
        commit: async (run: (given: typeof tx) => Promise<void>) => run(tx),
      }),
    } as Parameters<typeof actions.tell>[1]['host'];

    const result = await actions.tell(
      { text: 'Build it.', reply: true, id: key, from },
      { host, signal: new AbortController().signal },
    );

    expect(result).toEqual({ key, delivered: true });
    expect(calls).toEqual(['admit', 'doc']);
    expect(routes.senders[key]).toEqual(from);
  });

  test('spools a drain-compatible tell when the socket is gone', async () => {
    await temporary(async (directory) => {
      const result = await sendReply(
        { ...from, socket: join(directory, 'gone.sock') },
        key,
        'Build passed.',
        '/work/app',
        directory,
      );

      const file = join(directory, 'spool', 'session%2Fone', `tell-${key}.json`);
      expect(result).toEqual({ delivered: 'spool', file });
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(replyPayload(key, 'Build passed.', '/work/app'));
      expect(await readdir(join(directory, 'spool', 'session%2Fone'))).toEqual([`tell-${key}.json`]);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(directory, 'spool', 'session%2Fone'))).mode & 0o777).toBe(0o700);
    });
  });
});
