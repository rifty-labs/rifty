import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/**
 * `http.Server`s whose connections are bytes: Express and Fastify on a path in another process, one over
 * its stdin and stdout, one behind a `net.Server`. The output is Node 24.16.0's of the same project.
 */
export const httpBytes = {
  files: {
    'package.json': read('../registry-locks/bu-http-bytes/package.json'),
    ...registryLockFile('package-lock.json', 'bu-http-bytes'),
    'server.mjs': read('./http-bytes/server.mjs'),
    'main.mjs': read('./http-bytes/main.mjs'),
  },
  output: read('./http-bytes/output.txt'),
};
