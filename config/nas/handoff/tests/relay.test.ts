import { afterEach, describe, expect, test } from 'bun:test';
import { createRelay, MAX_CONTENT } from '../relay.ts';

const LOGIN = 'owner@example.test';

const TOKEN = 'test-token-0123456789';

const BASE = 'http://relay';

const ITEM = `${BASE}/v1/items/clipboard/text`;

let clock = Date.parse('2026-12-03T14:00:00Z');

const lines: string[] = [];

const relays: ReturnType<typeof createRelay>[] = [];

const relay = (options: { maxStreams?: number } = {}) => {
  const r = createRelay({ login: LOGIN, token: TOKEN, now: () => clock, log: (l) => lines.push(l), ...options });
  relays.push(r);

  return r;
};

const headers = (extra: Record<string, string> = {}) => ({
  'tailscale-user-login': LOGIN,
  authorization: `Bearer ${TOKEN}`,
  'content-type': 'application/json',
  ...extra,
});

const put = (
  r: ReturnType<typeof createRelay>,
  body: Record<string, string | number>,
  extra?: Record<string, string>,
) => r.fetch(new Request(ITEM, { method: 'PUT', headers: headers(extra), body: JSON.stringify(body) }));

const get = (r: ReturnType<typeof createRelay>, query = '') =>
  r.fetch(new Request(`${ITEM}${query}`, { headers: headers() }));

const reader = async (r: ReturnType<typeof createRelay>, device: string, lastEventId?: string) => {
  const controller = new AbortController();

  const res = await r.fetch(
    new Request(`${BASE}/v1/events?device=${device}`, {
      headers: headers(lastEventId ? { 'last-event-id': lastEventId } : {}),
      signal: controller.signal,
    }),
  );

  const stream = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const next = async () => {
    while (!buffer.includes('\n\n')) {
      const { value } = await stream.read();
      buffer += decoder.decode(value);
    }

    const at = buffer.indexOf('\n\n');
    const frame = buffer.slice(0, at);
    buffer = buffer.slice(at + 2);
    const field = (name: string) => frame.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1];

    return { event: field('event'), id: field('id'), data: JSON.parse(field('data') ?? 'null') };
  };

  const pending = () => buffer;

  return { res, next, pending, close: () => controller.abort() };
};

afterEach(() => {
  for (const r of relays.splice(0)) r.close();
  lines.length = 0;
  clock = Date.parse('2026-12-03T14:00:00Z');
});

describe('auth', () => {
  test('refuses another tailnet login, then a wrong or missing token', async () => {
    const r = relay();
    const other = await put(r, { origin: 'mac', content: 'x' }, { 'tailscale-user-login': 'someone@else.test' });
    expect(other.status).toBe(403);
    const none = await r.fetch(new Request(ITEM, { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(none.status).toBe(403);
    expect((await put(r, { origin: 'mac', content: 'x' }, { authorization: 'Bearer nope' })).status).toBe(401);
    expect((await put(r, { origin: 'mac', content: 'x' }, { authorization: '' })).status).toBe(401);
    expect((await get(r)).status).toBe(404);
  });

  test('requires both secrets at start', () => {
    expect(() => createRelay({ login: '', token: TOKEN })).toThrow();
    expect(() => createRelay({ login: LOGIN, token: '' })).toThrow();
  });
});

describe('items', () => {
  test('put then get returns the item with relay-set fields', async () => {
    const r = relay();
    const res = await put(r, { id: 'a1', origin: 'workbookpro', content: 'hello' });
    expect(res.status).toBe(201);
    const { duplicate, item } = await res.json();
    expect(duplicate).toBe(false);
    expect(item.content).toBeUndefined();
    expect(item).toMatchObject({
      id: 'a1',
      type: 'clipboard/text',
      origin: 'workbookpro',
      target: '*',
      size: 5,
      seq: 1,
    });
    expect(item.sha256).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    expect(item.expires).toBe('2026-12-03T14:10:00.000Z');
    expect(await (await get(r)).json()).toMatchObject({ id: 'a1', content: 'hello' });
  });

  test('newest write wins; expired items are gone', async () => {
    const r = relay();
    await put(r, { origin: 'iphone', content: 'one' });
    await put(r, { origin: 'workbookpro', content: 'two', ttl: 60 });
    expect((await (await get(r)).json()).content).toBe('two');
    clock += 60_000;
    expect((await get(r)).status).toBe(404);
  });

  test('same id or same content is a duplicate', async () => {
    const r = relay();
    await put(r, { id: 'x', origin: 'iphone', content: 'same' });
    const byHash = await put(r, { id: 'y', origin: 'megabookpro', content: 'same' });
    expect(byHash.status).toBe(200);
    expect((await byHash.json()).duplicate).toBe(true);
    const byId = await put(r, { id: 'x', origin: 'iphone', content: 'other' });
    expect((await byId.json()).duplicate).toBe(true);
    expect((await (await get(r)).json()).content).toBe('same');
  });

  test('a targeted item is only for that device', async () => {
    const r = relay();
    await put(r, { origin: 'iphone', target: 'workbookpro', content: 'just you' });
    expect((await get(r)).status).toBe(404);
    expect((await get(r, '?device=megabookpro')).status).toBe(404);
    expect((await get(r, '?device=workbookpro')).status).toBe(200);
  });

  test('delete clears the slot', async () => {
    const r = relay();
    await put(r, { origin: 'iphone', content: 'gone soon' });
    expect((await r.fetch(new Request(ITEM, { method: 'DELETE', headers: headers() }))).status).toBe(204);
    expect((await get(r)).status).toBe(404);
  });

  test('validates input and limits', async () => {
    const r = relay();
    expect((await put(r, { origin: 'Bad Name', content: 'x' })).status).toBe(400);
    expect((await put(r, { origin: 'mac', content: '' })).status).toBe(400);
    expect((await put(r, { origin: 'mac', content: 'x', ttl: 601 })).status).toBe(400);
    expect((await put(r, { origin: 'mac', content: 'x', id: 'has space' })).status).toBe(400);
    expect((await put(r, { origin: 'mac', content: 'x'.repeat(MAX_CONTENT + 1) })).status).toBe(413);
    expect((await put(r, { origin: 'mac', content: 'x'.repeat(MAX_CONTENT) })).status).toBe(201);
    expect((await put(r, { origin: 'mac', content: 'x' }, { 'content-type': 'text/plain' })).status).toBe(415);
    const bad = await r.fetch(new Request(ITEM, { method: 'PUT', headers: headers(), body: '{' }));
    expect(bad.status).toBe(400);
    const image = await r.fetch(new Request(`${BASE}/v1/items/clipboard/image`, { headers: headers() }));
    expect(image.status).toBe(422);
    expect((await r.fetch(new Request(`${BASE}/v2/items/clipboard/text`, { headers: headers() }))).status).toBe(404);
  });

  test('logs never carry content', async () => {
    const r = relay();
    await put(r, { origin: 'mac', content: 'secret-marker-123' });
    await put(r, { origin: 'mac', content: 'secret-marker-123' });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain('secret-marker');
    expect(lines.join('\n')).not.toContain(TOKEN);
    expect(lines.join('\n')).not.toContain(LOGIN);
  });
});

describe('events', () => {
  test('streams new items to other devices, not back to the origin', async () => {
    const r = relay();
    const mac = await reader(r, 'workbookpro');
    const phone = await reader(r, 'iphone');
    expect(mac.res.headers.get('content-type')).toBe('text/event-stream');
    const hello = await mac.next();
    expect(hello).toMatchObject({ event: 'hello', data: { version: 1, epoch: r.epoch, seq: 0 } });
    await phone.next();

    await put(r, { origin: 'iphone', content: 'from phone' });
    const got = await mac.next();
    expect(got).toMatchObject({ event: 'item', id: `${r.epoch}:1`, data: { content: 'from phone' } });
    await Bun.sleep(5);
    expect(phone.pending()).toBe('');

    mac.close();
    phone.close();
    await Bun.sleep(5);
    expect(r.streams()).toBe(0);
  });

  test('duplicates send no event', async () => {
    const r = relay();
    const mac = await reader(r, 'workbookpro');
    await mac.next();
    await put(r, { origin: 'iphone', content: 'once' });
    await mac.next();
    await put(r, { origin: 'megabookpro', content: 'once' });
    await Bun.sleep(5);
    expect(mac.pending()).toBe('');
    mac.close();
  });

  test('resumes after Last-Event-ID of this epoch only', async () => {
    const r = relay();
    await put(r, { origin: 'iphone', content: 'missed' });
    const fresh = await reader(r, 'workbookpro');
    await fresh.next();
    await Bun.sleep(5);
    expect(fresh.pending()).toBe('');
    fresh.close();

    const resumed = await reader(r, 'workbookpro', `${r.epoch}:0`);
    await resumed.next();
    expect((await resumed.next()).data.content).toBe('missed');
    resumed.close();

    const stale = await reader(r, 'workbookpro', 'old-epoch:0');
    await stale.next();
    await Bun.sleep(5);
    expect(stale.pending()).toBe('');
    stale.close();
  });

  test('caps open streams and needs a device', async () => {
    const r = relay({ maxStreams: 1 });
    const missing = await r.fetch(new Request(`${BASE}/v1/events`, { headers: headers() }));
    expect(missing.status).toBe(400);
    const one = await reader(r, 'workbookpro');
    const two = await r.fetch(new Request(`${BASE}/v1/events?device=iphone`, { headers: headers() }));
    expect(two.status).toBe(429);
    one.close();
  });
});
