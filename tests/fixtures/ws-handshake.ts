import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/**
 * What a WebSocket handshake carries, with `ws`, socket.io and graphql-ws: `node main.mjs own`
 * serves in its process, `other` in a child. `node.txt` is Node 24.16.0's output of either
 * (`npm ci` on the lock, then the command).
 */
export const wsHandshake = {
  files: {
    'package.json': read('../registry-locks/bu-ws-handshake/package.json'),
    ...registryLockFile('package-lock.json', 'bu-ws-handshake'),
    'server.mjs': read('./ws-handshake/server.mjs'),
    'main.mjs': read('./ws-handshake/main.mjs'),
    'errors.cjs': read('./ws-handshake/errors.cjs'),
  },
  /**
   * `node errors.cjs heard`, `… fatal`: what `'message'` listeners throw is answered before the ticks
   * they queued. Node 24.16.0's stdout and exit code, 6 of 6 each.
   */
  errors: {
    heard: [
      'caught server\ntick server\njob server\ncaught client\ntick client\njob client\nexit 0\n',
      0,
    ],
    fatal: ['exit 1\n', 1],
  },
  /** Declared: no compression, so a server sees no offer of it (`net/ws-permessage-deflate`). */
  expected: read('./ws-handshake/node.txt')
    .replace('"permessage-deflate; client_max_window_bits"', 'null')
    .replace('extensions "permessage-deflate"', 'extensions ""'),
};
