import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/**
 * A program's global `WebSocket` and a `ws` server: `node main.mjs own` serves in its process,
 * `other` in a child, where one end exits while the other listens. `node fails.mjs own`: a child whose server leaves the
 * handshake unanswered; `other`: that server's process ends instead, too. `node-*.txt` is Node
 * 24.16.0's output (`npm ci` on the lock, then the command).
 */
export const globalWebSocket = {
  files: {
    'package.json': read('../registry-locks/bu-ws-handshake/package.json'),
    ...registryLockFile('package-lock.json', 'bu-ws-handshake'),
    'server.mjs': read('./global-websocket/server.mjs'),
    'main.mjs': read('./global-websocket/main.mjs'),
    'leaves.mjs': read('./global-websocket/leaves.mjs'),
    'fails.mjs': read('./global-websocket/fails.mjs'),
  },
  node: {
    own: read('./global-websocket/node-own.txt'),
    other: read('./global-websocket/node-other.txt'),
    failsOwn: read('./global-websocket/node-fails-own.txt'),
    failsOther: read('./global-websocket/node-fails-other.txt'),
  },
};
