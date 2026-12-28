import { readFileSync } from 'node:fs';
import { registryLockFile } from '../../../registry-locks/locks.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../../../registry-locks/bu-express/package.json', import.meta.url), 'utf8'),
);
const index = (name: string) => `import express from 'express';
import { greet } from './greet.mjs';
const app = express();
app.get('/', (_req, res) => res.json(greet('${name}') + process.env.MARK));
app.get('/last', (_req, res) => { console.log('last request'); res.json('bye'); });
app.listen(3112, () => console.log('up'));
`;

/** A server that does not start: its `greet.mjs` is not there yet as `index.js` needs it. */
export const watchedExpress = (): Record<string, string> => ({
  'package.json': JSON.stringify({
    ...manifest,
    type: 'module',
    scripts: { dev: 'node --watch --env-file=.env src/index.js' },
  }),
  ...registryLockFile('package-lock.json', 'bu-express'),
  '.env': 'MARK=!',
  'src/index.js': index('one'),
  'src/greet.mjs': 'export const hello = 1;',
});

/** Each edit and what `/` answers after it; the first mends the start. */
export const watchedEdits = [
  ['src/greet.mjs', "export const greet = (name) => 'Hello ' + name;", '"Hello one!"'],
  ['src/index.js', index('two'), '"Hello two!"'],
  ['.env', 'MARK=?', '"Hello two?"'],
  ['src/greet.mjs', "export const greet = (name) => 'Bye ' + name;", '"Bye two?"'],
] as const;
