// Entry point in the container: serve the relay on a unix socket for
// `tailscale serve`. The owner login and the token are files the deploy writes
// on the NAS (README.md); neither is ever in the repo, the env or a log line.
import { chmodSync, readFileSync, rmSync } from 'node:fs';
import { createRelay, MAX_BODY } from './relay.ts';

const dir = process.env.HANDOFF_SECRETS ?? '/secrets';

const socket = process.env.HANDOFF_SOCKET ?? '/run/handoff/relay.sock';

const secret = (name: string) => readFileSync(`${dir}/${name}`, 'utf8').trim();

const relay = createRelay({ login: secret('login'), token: secret('token') });

rmSync(socket, { force: true });

Bun.serve({ unix: socket, fetch: relay.fetch, maxRequestBodySize: MAX_BODY, idleTimeout: 0 });

chmodSync(socket, 0o600);

console.log(`handoff relay v1 epoch=${relay.epoch} socket=${socket}`);
