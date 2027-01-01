/**
 * A throw in a nested parent's `'data'` listener is that parent's: not the child's that writes, nor the realm's, as
 * until B44. A root parent on this host: `child_process-reader-throws.test.ts` (here the root is the runner's). In
 * Chromium, every parent, both streams: `tests/browser-unit/same-realm-output-kinds.spec.ts`.
 */
import type { ParityCase } from '../../src/types.ts';

const CHILD = {
  body: "console.log('a');",
  tick: "process.nextTick(() => console.log('a'));",
  timer: "setTimeout(() => console.log('a'), 15);",
  immediate: "setImmediate(() => console.log('a'));",
};
const ON_CHILD =
  "process.on('uncaughtException', (e) => { console.error('CHILD got ' + e.message); process.exit(9); });";
const ON_PARENT = "process.on('uncaughtException', (e) => console.log('PARENT got ' + e.message));";
const HANDLERS = ['parent', 'child', 'both', 'none'];
const ROWS = Object.keys(CHILD).flatMap((when) => HANDLERS.map((handler) => `${when}-${handler}`));

const files: Record<string, string> = Object.fromEntries(
  ROWS.flatMap((row) => {
    const [when, handler] = row.split('-') as [keyof typeof CHILD, string];
    const own = handler === 'parent' || handler === 'both' ? ON_PARENT : '';
    return [
      [
        `child-${row}`,
        `${handler === 'child' || handler === 'both' ? ON_CHILD : ''} ${CHILD[when]}`,
      ],
      [
        `nested-${row}`,
        `${own} const c = require('child_process').spawn('node', ['child-${row}.js']); c.stdout.once('data', () => { throw new Error('boom'); }); c.on('close', (code, signal) => console.log('child ' + code + ' ' + signal));`,
      ],
      [
        `third-${row}`,
        `const c = require('child_process').spawn('node', ['nested-${row}.js']); c.stdout.pipe(process.stdout, { end: false }); c.stderr.pipe(process.stderr, { end: false }); c.on('close', (code) => console.log('nested ' + code));`,
      ],
    ].map(([name, body]): [string, string] => [`project/${name}.js`, `${body}`]);
  }),
);

const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: { files },
  code: `
    const cp = require('node:child_process');
    const lines = (s) => s.split('\\n').filter((l) => /got boom|^child |^nested |Error: boom/.test(l)).join('|');
    const ended = (name) => new Promise((done) => {
      const c = cp.spawn('node', [name + '.js']);
      let out = '', err = '';
      c.stdout.on('data', (d) => { out += d; });
      c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code, signal) => done([code, signal, lines(out), lines(err)]));
    });
    (async () => {
      for (const row of ${JSON.stringify(ROWS)}) {
        console.log('nested', row, JSON.stringify(await ended('nested-' + row)));
        console.log('third', row, JSON.stringify(await ended('third-' + row)));
      }
    })();
  `,
};

export default c;
