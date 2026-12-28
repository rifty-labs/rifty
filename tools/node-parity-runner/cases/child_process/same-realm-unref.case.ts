/** `unref()` in a child on rifty's same-realm route: the child ends before what it started, unless a pipe or the IPC channel holds it. */
import type { ParityCase } from '../../src/types.ts';

const CHILD = `
  const cp = require('node:child_process');
  const start = {
    spawn: () => cp.spawn('node', ['unref-late.js', process.argv[4]]),
    exec: () => cp.exec('node unref-late.js ' + process.argv[4]),
    execFile: () => cp.execFile('node', ['unref-late.js', process.argv[4]]),
    ignored: () => cp.spawn('node', ['unref-late.js', process.argv[4]], { stdio: 'ignore' }),
    fork: () => cp.fork('unref-late.js', [process.argv[4]]),
  };
  const how = {
    held: () => {},
    child: (c) => c.unref(),
    pipes: (c) => { c.stdout.unref(); c.stderr.unref(); },
    all: (c) => { c.stdout.unref(); c.stderr.unref(); c.unref(); },
    destroyed: (c) => { for (const pipe of c.stdio) pipe.destroy(); c.unref(); },
    again: (c) => { how.all(c); c.ref(); },
    later: (c) => setTimeout(() => how.all(c), 1),
    'after an await': async (c) => { await null; how.all(c); },
    // Nothing else is left then: the end is counted again at the call.
    'from data': (c) => c.stdout.once('data', () => how.all(c)),
    'after its data': async (c) => { await require('node:events').once(c.stdout, 'data'); how.all(c); },
    'from spawn': (c) => c.on('spawn', () => how.all(c)),
    'from fs': (c) => require('node:fs').stat('.', () => how.all(c)),
    'from message': (c) => c.on('message', () => how.disconnected(c)),
    'after its message': async (c) => { await require('node:events').once(c, 'message'); how.disconnected(c); },
    disconnected: (c) => { c.disconnect(); c.unref(); },
  };
  how[process.argv[3]](start[process.argv[2]]());
  process.on('exit', () => console.log(require('node:fs').existsSync(process.argv[4]) ? 'after its end' : 'before its end'));
`;
const PIPED = [
  'held',
  'child',
  'pipes',
  'all',
  'destroyed',
  'again',
  'later',
  'after an await',
  'from data',
  'after its data',
  'from spawn',
  'from fs',
];
const ROWS = [
  ...['spawn', 'exec', 'execFile'].flatMap((start) => PIPED.map((how) => [start, how])),
  ...['held', 'child'].map((how) => ['ignored', how]),
  ...['held', 'child', 'disconnected', 'from message', 'after its message'].map((how) => [
    'fork',
    how,
  ]),
];
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 60_000,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/unref-child.js': CHILD,
      'project/unref-late.js':
        "if (process.send) process.send('up'); else console.log('up'); setTimeout(() => require('node:fs').writeFileSync(process.argv[2], ''), 300);",
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const run = ([start, how], row) => new Promise((done) => {
      const child = spawn('node', ['unref-child.js', start, how, 'end' + row], { stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('close', (code) => done([start, how, code, out.trim()].join(' | ')));
    });
    Promise.all(${JSON.stringify(ROWS)}.map(run)).then((rows) => console.log(rows.join('\\n')));
  `,
};

export default c;
