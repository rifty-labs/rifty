import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';
import { certificates } from './tls.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const own = (...names: string[]) =>
  Object.fromEntries(names.map((name) => [name, read(`./own-https/${name}`)]));

/**
 * HTTPS inside a project: Express and `ws` in another process with https, axios, got, undici and `ws` as
 * clients; Vite with `server.https`. The output is Node 24.16.0's of the same project.
 */
export const ownHttps = (lock: 'bu-own-https' | 'nocoi-own-https') => ({
  files: {
    'package.json': read(`../registry-locks/${lock}/package.json`),
    ...registryLockFile('package-lock.json', lock),
    ...own(
      'main.mjs',
      'server.mjs',
      'dev.mjs',
      'vite.config.js',
      'index.html',
      'page.js',
      'text.js',
    ),
    ...certificates('agent1-key', 'agent1-cert', 'ca1-cert'),
  },
  output: read('./own-https/output.txt'),
  dev: 'https://localhost:5199/\n200 true true\n',
});
