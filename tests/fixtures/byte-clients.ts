import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const from = (path: string) => read(`./byte-clients/${path}`);

/**
 * Clients that write HTTP/1.1 into a socket of their own: undici 6, 7 and 8, discord.js.
 * `own.txt` (servers in the process), `other.txt` (in a child), `sockets.txt` and `websockets.txt` are Node 24.16.0's
 * output of the same project (`npm ci` on the lock, then the commands); `refusals.txt` and
 * `no-answer.txt` are rifty's own: what a browser socket cannot carry, what a browser does not tell;
 * `leaves-at-once.txt`: that rifty's word of it comes before the program's.
 */
export const byteClients = {
  files: {
    'package.json': read('../registry-locks/bu-byte-clients/package.json'),
    ...registryLockFile('package-lock.json', 'bu-byte-clients'),
    'server.mjs': from('server.mjs'),
    'main.mjs': from('main.mjs'),
    'sockets.mjs': from('sockets.mjs'),
    'websockets.mjs': from('websockets.mjs'),
    'refusals.mjs': from('refusals.mjs'),
    'outside.mjs': from('outside.mjs'),
    'rebound.mjs': from('rebound.mjs'),
    'no-answer.mjs': from('no-answer.mjs'),
    'leaves-at-once.mjs': from('leaves-at-once.mjs'),
    'no-cors.mjs': from('no-cors.mjs'),
  },
  commands: {
    'node main.mjs own': from('own.txt'),
    'node main.mjs other': from('other.txt'),
    'node sockets.mjs': from('sockets.txt'),
    'node websockets.mjs': from('websockets.txt'),
    'node refusals.mjs': from('refusals.txt'),
    'node no-answer.mjs': from('no-answer.txt'),
    'node leaves-at-once.mjs': from('leaves-at-once.txt'),
  },
};
