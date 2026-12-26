import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/**
 * SDK clients of the project's own servers (ADR-0676): `node main.mjs own` serves in its process,
 * `other` in a child it kills with an answer half sent. `<mode>.txt` is Node 24.16.0's output of
 * the same project (`npm ci` on the lock, then both commands).
 */
export const loopbackClients = {
  files: {
    'package.json': read('../registry-locks/bu-loopback-clients/package.json'),
    ...registryLockFile('package-lock.json', 'bu-loopback-clients'),
    'server.mjs': read('./loopback-clients/server.mjs'),
    'main.mjs': read('./loopback-clients/main.mjs'),
    'chat.mjs': read('./loopback-clients/chat.mjs'),
  },
  node: { own: read('./loopback-clients/own.txt'), other: read('./loopback-clients/other.txt') },
};
