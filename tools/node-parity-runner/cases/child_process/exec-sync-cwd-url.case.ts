import type { ParityCase } from '../../src/types.ts';

/** `execSync`'s `cwd` as `cwd-url`'s, and its command's checks. A `Buffer` is a path here (async forms ignore it). */
export default {
  setup: {
    files: {
      'project/a b/where.js':
        "process.stdout.write(require('node:path').basename(process.cwd()));\n",
    },
  },
  cwd: '/project',
  code: `
const { execSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { Buffer } = require('node:buffer');
const base = pathToFileURL(process.cwd() + '/');
const run = (cwd) => execSync('node where.js', { cwd, encoding: 'utf8' }).trim();
console.log(run(new URL('a%20b/', base)), run('a b'), run(Buffer.from('a b')));
for (const [label, call] of [
  ['http', () => run(new URL('http://x/y'))],
  ['slash', () => run(new URL('file:///a%2Fb'))],
  ['absent', () => run(new URL('absent', base))],
  ['file', () => run('a b/where.js')],
  ['empty', () => run('')],
  ['number', () => run(5)],
  ['nul', () => run('a\\0b')],
  ['Uint8Array', () => run(new Uint8Array(Buffer.from('a b')))],
  ['absent and input', () => execSync('node where.js', { cwd: 'absent', input: 5 })],
  ['command number', () => execSync(5)],
  ['command empty', () => execSync('')],
  ['command nul', () => execSync('ab\\0')],
  ['uid other', () => execSync('node where.js', { uid: process.getuid() + 1 })],
  ['uid', () => execSync('node where.js', { uid: 'abc' })],
  ['argv0', () => execSync('node where.js', { argv0: 5 })],
]) {
  try {
    call();
    console.log(label, 'no throw');
  } catch (e) {
    console.log(label, e.name, e.code, e.message);
  }
}
`,
  kind: 'exec-sync',
} satisfies ParityCase;
