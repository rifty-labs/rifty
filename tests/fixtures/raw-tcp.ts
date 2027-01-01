import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';
import { certificates } from './tls.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/**
 * Programs of a project over a TCP port, not HTTP. The outputs are Node 24.16.0's of the same
 * project (`npm ci` on the lock, then the commands).
 */
const packages = read('./raw-tcp/output.txt');
export const rawTcp = {
  files: {
    'package.json': read('../registry-locks/bu-raw-tcp/package.json'),
    ...registryLockFile('package-lock.json', 'bu-raw-tcp'),
    'server.mjs': read('./raw-tcp/server.mjs'),
    'main.mjs': read('./raw-tcp/main.mjs'),
    'processes.mjs': read('./raw-tcp/processes.mjs'),
    'busy.mjs': read('./raw-tcp/busy.mjs'),
    'starttls.mjs': read('./raw-tcp/starttls.mjs'),
    'pg-ssl.mjs': read('./raw-tcp/pg-ssl.mjs'),
    'spellings.mjs': read('./raw-tcp/spellings.mjs'),
    ...certificates('agent1-key', 'agent1-cert', 'ca1-cert'),
  },
  commands: {
    // Errors, exits, kills between processes.
    'node processes.mjs': read('./raw-tcp/processes.txt'),
    // pg, redis, ioredis, nodemailer and mysql2, the server in the process and in a child.
    'node main.mjs own': packages,
    'node main.mjs other': packages,
    // nodemailer and smtp-server, TLS by STARTTLS and from the start.
    'node starttls.mjs': read('./raw-tcp/starttls.txt'),
    'node pg-ssl.mjs': read('./raw-tcp/pg-ssl.txt'),
    // Mail by the server's host in another spelling (C07); Node v24.16.0's.
    'node spellings.mjs': read('./raw-tcp/spellings.txt'),
  },
  /** Where the processes share a table of ports: without one a client waits for its server. */
  coi: { 'node busy.mjs': read('./raw-tcp/busy.txt') },
};
