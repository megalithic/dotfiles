// Handoff relay: last item per type, in memory only, for Seth's own devices.
// Contract: PROTOCOL.md next to this file. Never logs content, login or token.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export const MAX_CONTENT = 1024 * 1024;

export const MAX_BODY = MAX_CONTENT + 16 * 1024;

const MAX_TTL = 600;

const TYPES = new Set(['clipboard/text']);

const ID = /^[A-Za-z0-9._:-]{1,64}$/;

const DEVICE = /^[a-z0-9][a-z0-9-]{0,62}$/;

const ITEM_PATH = /^\/v1\/items\/([a-z0-9-]+)\/([a-z0-9-]+)$/;

export type Item = {
  id: string;
  type: string;
  origin: string;
  target: string;
  created: string;
  expires: string;
  sha256: string;
  size: number;
  seq: number;
  content: string;
};

type Stream = { device: string; send: (chunk: string) => void };

export type RelayOptions = {
  login: string;
  token: string;
  now?: () => number;
  log?: (line: string) => void;
  maxStreams?: number;
  pingMs?: number;
};

type ErrorBody = { error: string; message: string };

type PutResult = { duplicate: boolean; item: Omit<Item, 'content'> };

type Body = ErrorBody | PutResult | Item | { version: number; epoch: string; types: string[] };

type PutBody = { id?: string; origin: string; target?: string; ttl?: number; content: string };

const json = (status: number, body: Body) => Response.json(body, { status });

const fail = (status: number, error: string, message: string) => json(status, { error, message });

/* oxlint-disable anti-slop/no-runtime-typeof -- the one I/O boundary: untrusted JSON becomes a PutBody here */
function parsePut(text: string): PutBody | { error: string } {
  let body: { id?: unknown; origin?: unknown; target?: unknown; ttl?: unknown; content?: unknown } | null;

  try {
    body = JSON.parse(text);
  } catch {
    return { error: 'body is not JSON' };
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: 'body must be an object' };
  const { id, origin, target, ttl, content } = body;

  if (id !== undefined && (typeof id !== 'string' || !ID.test(id))) return { error: 'bad id' };

  if (typeof origin !== 'string' || !DEVICE.test(origin)) return { error: 'bad origin' };

  if (target !== undefined && (typeof target !== 'string' || (target !== '*' && !DEVICE.test(target))))
    return { error: 'bad target' };

  if (ttl !== undefined && (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL))
    return { error: 'ttl must be 1-600 seconds' };

  if (typeof content !== 'string' || content === '') return { error: 'content must be text' };

  return { id, origin, target, ttl, content };
}
/* oxlint-enable anti-slop/no-runtime-typeof */

const digest = (value: string) => createHash('sha256').update(value).digest();

const meta = ({ content: _content, ...rest }: Item) => rest;

export function createRelay({
  login,
  token,
  now = Date.now,
  log = console.log,
  maxStreams = 16,
  pingMs = 25_000,
}: RelayOptions) {
  if (!login || !token) throw new Error('handoff: HANDOFF_LOGIN and the token are required');
  const epoch = randomUUID();
  const tokenDigest = digest(token);
  const slots = new Map<string, Item>();
  const streams = new Set<Stream>();
  let seq = 0;

  const live = (type: string) => {
    const item = slots.get(type);

    if (item && Date.parse(item.expires) <= now()) {
      slots.delete(type);
      log(`expire id=${item.id} type=${type}`);

      return undefined;
    }

    return item;
  };

  const sweep = () => {
    for (const type of slots.keys()) live(type);
  };

  const sweeper = setInterval(sweep, 30_000);
  sweeper.unref?.();

  const visible = (item: Item, device: string) =>
    (item.target === '*' || item.target === device) && item.origin !== device;

  const event = (item: Item) => `event: item\nid: ${epoch}:${item.seq}\ndata: ${JSON.stringify(item)}\n\n`;

  const broadcast = (item: Item) => {
    for (const stream of streams) if (visible(item, stream.device)) stream.send(event(item));
  };

  const authorized = (req: Request) => {
    if (req.headers.get('tailscale-user-login') !== login) return fail(403, 'forbidden', 'not the owner');
    const bearer = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1];

    if (!bearer || !timingSafeEqual(digest(bearer), tokenDigest)) return fail(401, 'unauthorized', 'bad token');

    return undefined;
  };

  async function put(req: Request, type: string) {
    if (!(req.headers.get('content-type') ?? '').startsWith('application/json'))
      return fail(415, 'unsupported_media_type', 'send application/json');
    const raw = await req.arrayBuffer();

    if (raw.byteLength > MAX_BODY) return fail(413, 'too_large', 'body over limit');
    const parsed = parsePut(new TextDecoder().decode(raw));

    if ('error' in parsed) return fail(400, 'bad_request', parsed.error);
    const { id = randomUUID(), origin, target = '*', ttl = MAX_TTL, content } = parsed;

    const bytes = new TextEncoder().encode(content);

    if (bytes.byteLength > MAX_CONTENT) return fail(413, 'too_large', 'content over 1 MiB');

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const current = live(type);

    if (current && (current.id === id || current.sha256 === sha256)) {
      log(`put id=${id} type=${type} size=${bytes.byteLength} origin=${origin} target=${target} result=duplicate`);

      return json(200, { duplicate: true, item: meta(current) });
    }

    const at = now();
    seq += 1;

    const item: Item = {
      id,
      type,
      origin,
      target,
      created: new Date(at).toISOString(),
      expires: new Date(at + ttl * 1000).toISOString(),
      sha256,
      size: bytes.byteLength,
      seq,
      content,
    };

    slots.set(type, item);
    log(`put id=${id} type=${type} size=${item.size} origin=${origin} target=${target} result=stored`);
    broadcast(item);

    return json(201, { duplicate: false, item: meta(item) });
  }

  function events(req: Request, device: string | null) {
    if (!device || !DEVICE.test(device)) return fail(400, 'bad_request', 'device is required');

    if (streams.size >= maxStreams) return fail(429, 'too_many_streams', 'too many open streams');
    const [lastEpoch, lastSeq] = (req.headers.get('last-event-id') ?? '').split(':');
    const after = lastEpoch === epoch ? Number(lastSeq) : Number.NaN;
    const encoder = new TextEncoder();
    let stream: Stream | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;

    const close = () => {
      clearInterval(ping);

      if (stream && streams.delete(stream)) log(`stream close device=${device}`);
    };

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            close();
          }
        };

        stream = { device, send };
        streams.add(stream);
        log(`stream open device=${device}`);
        send(`event: hello\ndata: ${JSON.stringify({ version: 1, epoch, seq })}\n\n`);

        if (Number.isInteger(after))
          for (const type of TYPES) {
            const item = live(type);

            if (item && item.seq > after && visible(item, device)) send(event(item));
          }

        ping = setInterval(() => send(': ping\n\n'), pingMs);
        req.signal.addEventListener('abort', close);
      },
      cancel: close,
    });

    return new Response(body, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
    });
  }

  async function fetch(req: Request): Promise<Response> {
    const denied = authorized(req);

    if (denied) return denied;
    const url = new URL(req.url);
    const device = url.searchParams.get('device');

    if (url.pathname === '/v1/health')
      return req.method === 'GET'
        ? json(200, { version: 1, epoch, types: [...TYPES] })
        : fail(405, 'method_not_allowed', 'GET only');

    if (url.pathname === '/v1/events')
      return req.method === 'GET' ? events(req, device) : fail(405, 'method_not_allowed', 'GET only');

    const match = ITEM_PATH.exec(url.pathname);

    if (!match) return fail(404, 'not_found', 'no such path');
    const type = `${match[1]}/${match[2]}`;

    if (!TYPES.has(type)) return fail(422, 'unsupported_type', `this relay does not carry ${type}`);

    if (req.method === 'PUT') return put(req, type);

    if (req.method === 'GET') {
      const item = live(type);

      if (!item || !(item.target === '*' || item.target === device)) return fail(404, 'not_found', 'no item');

      return json(200, item);
    }

    if (req.method === 'DELETE') {
      const item = live(type);
      slots.delete(type);

      if (item) log(`delete id=${item.id} type=${type}`);

      for (const stream of streams) stream.send(`event: clear\ndata: ${JSON.stringify({ type })}\n\n`);

      return new Response(null, { status: 204 });
    }

    return fail(405, 'method_not_allowed', 'PUT, GET or DELETE');
  }

  return {
    epoch,
    fetch,
    streams: () => streams.size,
    close: () => clearInterval(sweeper),
  };
}
