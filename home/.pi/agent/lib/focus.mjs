import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { lockTickets, requireExternalTickets } from './tickets-lock.mjs';

export const STALE_DAYS = 3;

const DAY = 86_400_000;

const tk = () => process.env.FOCUS_TK || 'tk';

const now = () => new Date(process.env.FOCUS_NOW || Date.now());

// Treat disk and agent text as data, never terminal control bytes.
export function sanitizeFocusText(text) {
  return (
    String(text)
      .replace(/[\t\r\n]/gu, ' ')
      // oxlint-disable-next-line no-control-regex -- intentional terminal control sanitization
      .replace(/[\u0000-\u001f\u007f-\u009f]/gu, '')
  );
}

const line = (text) => sanitizeFocusText(text).replace(/\s+/gu, ' ').trim();

function error(message, code) {
  return Object.assign(new Error(message), { code });
}

export function ticketsDir(cwd) {
  if (process.env.TICKETS_DIR) return resolve(cwd, process.env.TICKETS_DIR);

  try {
    const dir = execFileSync(tk(), ['dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

    return dir ? resolve(cwd, dir) : null;
  } catch {
    return null;
  }
}

function unquote(value) {
  return value.replace(/^(['"])(.*)\1$/u, '$2');
}

function parseTicket(dir, name) {
  const path = join(dir, name);
  const source = readFileSync(path, 'utf8');
  const front = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
  const fields = {};

  if (front) {
    for (const row of front[1].split(/\r?\n/u)) {
      const match = row.match(/^([\w-]+):\s*(.*?)\s*$/u);

      if (match) fields[match[1]] = unquote(match[2]);
    }
  }

  const body = source.slice(front?.[0].length || 0);
  const id = line(fields.id || name.slice(0, -3));

  const tags = (fields.tags || '')
    .replace(/^\[|\]$/gu, '')
    .split(',')
    .map((tag) => unquote(tag.trim()))
    .filter(Boolean);

  return {
    id,
    title: line(body.match(/^#\s+(.+)$/mu)?.[1] || id),
    status: fields.status || 'open',
    priority: Number(fields.priority ?? 2),
    created: fields.created || '',
    parent: fields.parent ? line(fields.parent) : undefined,
    tags,
    url: body.match(/^Asana:\s*(.+)$/mu)?.[1].trim() || fields['external-ref'],
    path,
    source,
  };
}

function tickets(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => parseTicket(dir, name));
}

function focusData(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, '.focus.json'), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function summary(ticket) {
  return { id: ticket.id, title: ticket.title, status: ticket.status, priority: ticket.priority };
}

export function readFocus(cwd) {
  const dir = ticketsDir(cwd);
  const result = { state: 'none-folder', dir, tasks: [], sideCount: 0, stale: [] };

  if (!dir) return result;

  try {
    if (!statSync(dir).isDirectory()) return result;
  } catch (err) {
    if (err.code === 'ENOENT') return result;
    throw err;
  }

  const all = tickets(dir);
  const side = all.filter((ticket) => ticket.status !== 'closed' && ticket.tags.includes('side'));
  result.sideCount = side.length;

  for (const ticket of side) {
    const days = Math.floor((now().getTime() - statSync(ticket.path).mtimeMs) / DAY);

    if (days >= STALE_DAYS) result.stale.push({ id: ticket.id, title: ticket.title, days });
  }

  const focus = focusData(dir);

  if (!focus?.ticket) return { ...result, state: 'no-focus' };
  const ticket = all.find((item) => item.id === focus.ticket);

  if (!ticket)
    return {
      ...result,
      state: 'missing',
      ticket: { id: line(focus.ticket) },
      set_at: focus.set_at,
      next: focus.next ?? null,
    };

  const tasks = all.filter(
    (item) => item.parent === ticket.id && item.status !== 'closed' && !item.tags.includes('side'),
  );

  tasks.sort((a, b) => a.priority - b.priority || a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  const focused = { id: ticket.id, title: ticket.title, status: ticket.status };

  if (ticket.url) focused.url = ticket.url;
  const nextTask = tasks.find((item) => item.status === 'in_progress') || tasks[0];

  return {
    ...result,
    state: ticket.status === 'closed' ? 'closed' : 'active',
    ticket: focused,
    set_at: focus.set_at,
    next: focus.next ?? null,
    nextTask: nextTask ? summary(nextTask) : undefined,
    tasks: tasks.map(summary),
  };
}

// Focus data and side tickets must never become tracked repo content. Every
// writer checks the resolved store, including legacy .tickets and symlink paths.
function writableDir(cwd) {
  const dir = ticketsDir(cwd);

  if (!dir) throw error('no tickets folder; use tk dir --create to create an external store', 3);
  requireExternalTickets(dir);

  if (!statSync(dir).isDirectory()) throw error('tickets folder not found; use tk dir --create', 3);

  return dir;
}

function sethOnly(by) {
  if (by !== 'seth') throw error('only Seth sets the focus and task order; run it in your own terminal', 6);
}

function resolveTicket(dir, id) {
  const all = tickets(dir);
  const trimmed = line(id);
  const exact = all.find((item) => item.id === trimmed);

  if (exact) return exact;
  const matches = all.filter((item) => item.id.includes(trimmed));

  if (trimmed && matches.length === 1) return matches[0];
  throw error(matches.length > 1 ? `ambiguous ticket: ${trimmed}` : `ticket not found: ${trimmed}`, 3);
}

function atomicWrite(path, content) {
  const temp = `${path}.${randomUUID()}.tmp`;

  try {
    writeFileSync(temp, content, { flag: 'wx' });
    renameSync(temp, path);
  } catch (err) {
    try {
      unlinkSync(temp);
    } catch (cleanup) {
      if (cleanup.code !== 'ENOENT') throw cleanup;
    }

    throw err;
  }
}

function writeFocus(dir, data) {
  atomicWrite(join(dir, '.focus.json'), `${JSON.stringify(data)}\n`);
}

export function setFocus(cwd, id, { by = 'seth' } = {}) {
  const dir = writableDir(cwd);
  const release = lockTickets(dir);

  try {
    sethOnly(by);
    const ticket = resolveTicket(dir, id);
    writeFocus(dir, { version: 1, ticket: ticket.id, set_at: now().toISOString(), next: null });
  } finally {
    release();
  }
}

export function clearFocus(cwd, { by = 'seth' } = {}) {
  const dir = writableDir(cwd);
  const release = lockTickets(dir);

  try {
    sethOnly(by);

    try {
      unlinkSync(join(dir, '.focus.json'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  } finally {
    release();
  }
}

// null means this turn began without a focus; selection identity includes its generation.
function checkExpectedFocus(focus, expect) {
  if (expect === undefined) return;
  const matches = expect === null ? !focus?.ticket : focus?.ticket === expect.ticket && focus?.set_at === expect.set_at;

  if (!matches) {
    throw error(`focus changed to ${line(focus?.ticket || 'none')} since this turn started; not written`, 6);
  }
}

// Omitting expect is reserved for Seth's /focus next and TTY CLI, never agents.
export function setNext(cwd, text, { by = 'agent', expect } = {}) {
  const dir = writableDir(cwd);
  const release = lockTickets(dir);

  try {
    if (by !== 'seth' && by !== 'agent') throw error('next author must be seth or agent', 2);
    const focus = focusData(dir);
    checkExpectedFocus(focus, expect);

    if (!focus?.ticket) throw error('no focus; rwt focus set <id> picks one', 3);
    const clean = line(text).slice(0, 280).trim();

    if (!clean) throw error('next step must not be empty', 2);
    writeFocus(dir, { ...focus, next: { text: clean, by, at: now().toISOString() } });
  } finally {
    release();
  }
}

// Omitting expect is reserved for Seth's TTY CLI, never agents.
export function fileSide(cwd, title, { description, expect } = {}) {
  const dir = writableDir(cwd);
  const release = lockTickets(dir);

  try {
    const clean = line(title);

    if (!clean || clean.startsWith('-')) throw error('side title must be nonempty and not start with a dash', 2);
    const focus = focusData(dir);
    checkExpectedFocus(focus, expect);
    const args = ['create', clean, '--tags', 'side'];

    if (focus?.ticket) args.push('--parent', focus.ticket);

    if (description) args.push('-d', sanitizeFocusText(description));

    return execFileSync(tk(), args, {
      cwd,
      env: { ...process.env, TICKETS_DIR: dir, TICKETS_LOCK_HELD: realpathSync(dir) },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } finally {
    release();
  }
}

export function promote(cwd, id, { by = 'seth' } = {}) {
  const dir = writableDir(cwd);
  const release = lockTickets(dir);

  try {
    sethOnly(by);
    const ticket = resolveTicket(dir, id);
    const tags = ticket.tags.filter((tag) => tag !== 'side');

    const source = ticket.source.replace(
      /^(---\r?\n)([\s\S]*?)(\r?\n---)/u,
      (_match, start, front, end) => start + front.replace(/^tags:.*$/mu, `tags: [${tags.join(', ')}]`) + end,
    );

    atomicWrite(ticket.path, source);
  } finally {
    release();
  }
}
