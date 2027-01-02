import { readFileSync } from 'node:fs';
import type { Invariant } from '../../../tools/node-parity-runner/cases/fs/file-signal-too-late-program.ts';
import openFileCase from '../../../tools/node-parity-runner/cases/fs/open-file-outlives-its-name.case.ts';
import rmFormsCase from '../../../tools/node-parity-runner/cases/fs/rm-recursive-forms.case.ts';
import rmOpenFileCase from '../../../tools/node-parity-runner/cases/fs/rm-recursive-open-file.case.ts';
import rmWatchCase from '../../../tools/node-parity-runner/cases/fs/rm-recursive-watch.case.ts';
import type { NodeFileProgram } from './node-file-programs.ts';

const FIXTURE = '../../../packages/isolate-host/tests/fixtures/fs-streams/open-file.cjs';

/** The file changed by another process while this one holds it; then a holder that dies. */
export const OTHER_PROCESS = `const fs = require('node:fs');
const { spawn } = require('node:child_process');
const run = (code) => {
  fs.writeFileSync('child.js', "const fs = require('node:fs');" + code);
  const child = spawn('node', ['child.js'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.done = new Promise((r) => child.on('close', (code, signal) => r([code, signal, out.trim()].join())));
  return child;
};
const CHANGES = {
  'in place': "fs.writeFileSync('f', 'other');",
  append: "fs.appendFileSync('f', '+');",
  rename: "fs.renameSync('f', 'g');",
  'rename over': "fs.writeFileSync('n', 'other'); fs.renameSync('n', 'f');",
  unlink: "fs.unlinkSync('f');",
  'unlink, recreate': "fs.unlinkSync('f'); fs.writeFileSync('f', 'other');",
};
(async () => {
  for (const [name, code] of Object.entries(CHANGES)) {
    fs.rmSync('g', { force: true });
    fs.writeFileSync('f', 'AAAA');
    const fd = fs.openSync('f', 'r+');
    const end = await run(code).done;
    fs.writeSync(fd, 'zz', 1);
    const at = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'latin1') : null);
    console.log(name, end, fs.readFileSync(fd, 'latin1'), fs.fstatSync(fd).nlink, at('f'), at('g'));
    fs.closeSync(fd);
  }
  // The other way round: this process changes what a child holds, and the child is killed holding it.
  fs.writeFileSync('f', 'AAAA');
  const child = run("const fd = fs.openSync('f', 'r+'); console.log('open'); setInterval(() => { if (!fs.existsSync('go')) return; fs.writeSync(fd, 'zz', 1); console.log(fs.readFileSync(fd, 'latin1')); fs.unlinkSync('go'); }, 5);");
  await new Promise((r) => child.stdout.once('data', r));
  fs.unlinkSync('f');
  fs.writeFileSync('f', 'other');
  const said = new Promise((r) => child.stdout.once('data', r));
  fs.writeFileSync('go', '');
  await said;
  child.kill('SIGKILL');
  console.log(await child.done, fs.readFileSync('f', 'latin1'));
  // A log given to a child as its output: closed here and rotated, it is still the child's.
  const log = fs.createWriteStream('log');
  await new Promise((r) => log.once('open', r));
  fs.writeFileSync('child.js', "const fs = require('node:fs'); setInterval(() => { if (!fs.existsSync('go')) return; console.log('late'); process.exit(); }, 5);");
  const logs = spawn('node', ['child.js'], { stdio: ['ignore', log, 'inherit'] });
  const ended = new Promise((r) => logs.once('close', r));
  await new Promise((r) => log.write('early ', () => log.close(r)));
  fs.renameSync('log', 'log.1');
  fs.writeFileSync('log', 'new');
  // An open tells the owner of the close.
  const next = fs.openSync('log', 'r');
  fs.writeFileSync('go', '');
  console.log(await ended, fs.readFileSync('log.1', 'latin1').trim(), fs.readFileSync(next, 'latin1'));
})();
`;

/**
 * Two processes over one directory (ADR-0645, `fs.openForWrite`), each loop until done, no order assumed: of
 * two `wx` of one name one succeeds; a lock file taken by `wx` and let go has one holder at a time; a file
 * renamed over a name another process just made is not written by it.
 */
export const OPEN_RACES = `const fs = require('node:fs');
const { spawn } = require('node:child_process');
fs.writeFileSync('racer.js', \`const fs = require('node:fs');
const me = process.argv[2], other = me === 'a' ? 'b' : 'a';
const taken = (path) => {
  try { return fs.openSync(path, 'wx'); } catch (e) { if (e.code === 'EEXIST') return null; throw e; }
};
const meet = (at) => { fs.writeFileSync(at + me, ''); while (!fs.existsSync(at + other)); };
meet('names-');
let won = 0;
for (let i = 0; i < 60; i++) {
  const fd = taken('name' + i);
  if (fd !== null) { won++; fs.closeSync(fd); }
}
meet('lock-');
let alone = 0;
for (let i = 0; i < 30; i++) {
  let fd;
  while ((fd = taken('lock')) === null);
  fs.writeSync(fd, me);
  const count = Number(fs.readFileSync('count', 'latin1'));
  fs.writeFileSync('count', String(count + 1));
  if (fs.readFileSync('lock', 'latin1') === me) alone++;
  fs.closeSync(fd);
  fs.unlinkSync('lock');
}
meet('rename-');
if (me === 'a') {
  const fds = [];
  for (let i = 0; i < 60; i++) fds.push(fs.openSync('made' + i, 'wx+'));
  while (!fs.existsSync('renamed'));
  for (const fd of fds) { fs.writeSync(fd, 'Z'); fs.closeSync(fd); }
} else {
  for (let i = 0; i < 60; i++) fs.writeFileSync('new' + i, 'other');
  for (let i = 0; i < 60; i++) { while (!fs.existsSync('made' + i)); fs.renameSync('new' + i, 'made' + i); }
  fs.writeFileSync('renamed', '');
}
console.log(won, alone);
\`);
fs.writeFileSync('count', '0');
const racers = [];
const run = (name) => new Promise((done) => {
  const child = spawn('node', ['racer.js', name], { stdio: ['ignore', 'pipe', 'pipe'] });
  racers.push(child);
  let out = '', failure = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { failure += c; });
  child.on('close', (code) => {
    // The other one would wait for it for ever.
    if (code !== 0) for (const racer of racers) racer.kill('SIGKILL');
    if (failure) console.log(name, /^E?[A-Z]\\w*: .*/m.exec(failure)?.[0]);
    done([code, ...out.trim().split(' ').map(Number)]);
  });
});
Promise.all([run('a'), run('b')]).then(([a, b]) => {
  console.log('exits', a[0], b[0]);
  console.log('names won', a[1] + b[1], 'of 60');
  console.log('lock held alone', a[2] + b[2], 'counted', fs.readFileSync('count', 'latin1'));
  let kept = 0;
  for (let i = 0; i < 60; i++) if (fs.readFileSync('made' + i, 'latin1') === 'other') kept++;
  console.log('renamed files kept', kept);
});
`;

// The fixture learns from 'beforeExit' that nothing is in flight; rifty emits none and counts turns
// (backlog runtime-js/process-before-exit-event).
const MAIN = `process.argv[2] = Symbol.for('rifty.realm.v1') in globalThis ? '50' : '0';
require('./open-file.cjs');
`;

// Node v24.16.0: a `watchFile` poll's stat racing the unlink sees the file at nlink 0, the size kept
// (#2348). Under CPUQuota=30%, 40 at a time, 2000 runs: `1>1 0,1>0 0` in 16 of 8000 form lines
// (rmdir 7, rm 5, promises.rm 4); idle, 20 at a time: 0 of 3000 runs. rifty's outcome is pinned.
const RM_WATCH_FILE = ['1>0 0', '1>1 0,1>0 0'];
const RM_WATCH_RACE: Invariant = {
  text: "each form's line as Node's, its watchFile column `1>0 0` or `1>1 0,1>0 0`",
  broken: (stdout) => {
    const lines = stdout.split('\n');
    const held =
      lines.length === 5 &&
      lines[4] === '' &&
      ['rmSync', 'rm', 'promises.rm', 'rmdir'].every((form, at) =>
        RM_WATCH_FILE.some(
          (file) => lines[at] === `${form} rename:x | rename:a,rename:b | ${file} | keep`,
        ),
      );
    return held ? null : RM_WATCH_RACE.text;
  },
};

/** Each racing row's invariant check, by program name. */
export const openFileInvariants: ReadonlyMap<string, Invariant> = new Map([
  ['fs-rm-recursive-watch', RM_WATCH_RACE],
]);

export const openFilePrograms: readonly NodeFileProgram[] = [
  {
    // 272 rows: a file changed in 16 ways, and in none, under a descriptor, at 16 moments.
    name: 'fs-open-file',
    files: {
      'main.cjs': MAIN,
      'open-file.cjs': readFileSync(new URL(FIXTURE, import.meta.url), 'utf8'),
    },
    argv: ['main.cjs'],
  },
  // Node's on every host: the no-COI realm that owns the replica answers `fsyncSync` at once (ADR-0682).
  { name: 'fs-open-file-calls', files: { 'main.js': openFileCase.code }, argv: ['main.js'] },
  // A recursive remove: one owner call, Node's errors and leftovers (`fs-rm-recursive-one-call`).
  { name: 'fs-rm-recursive-forms', files: { 'main.js': rmFormsCase.code }, argv: ['main.js'] },
  {
    name: 'fs-rm-recursive-open-file',
    files: { 'main.js': rmOpenFileCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-rm-recursive-watch',
    files: { 'main.js': rmWatchCase.code },
    argv: ['main.js'],
    nodeInvariant: RM_WATCH_RACE.text,
  },
];

/** no-COI children need the Service Worker: `tests/no-coi/no-coi-child-processes.spec.ts` runs it there. */
export const openFileCoiPrograms: readonly NodeFileProgram[] = [
  { name: 'fs-open-file-other-process', files: { 'main.js': OTHER_PROCESS }, argv: ['main.js'] },
  { name: 'fs-open-races', files: { 'main.js': OPEN_RACES }, argv: ['main.js'] },
];
