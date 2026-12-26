import { readFileSync } from 'node:fs';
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

// The fixture learns from 'beforeExit' that nothing is in flight; rifty emits none and counts turns
// (backlog runtime-js/process-before-exit-event).
const MAIN = `process.argv[2] = Symbol.for('rifty.realm.v1') in globalThis ? '50' : '0';
require('./open-file.cjs');
`;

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
  // no-COI pin: `fsyncSync`/`fdatasyncSync` refused in the realm that owns the store (compat fs.md), the rest Node's.
  { name: 'fs-open-file-calls', files: { 'main.js': openFileCase.code }, argv: ['main.js'] },
  // A recursive remove: one owner call, Node's errors and leftovers (`fs-rm-recursive-one-call`).
  { name: 'fs-rm-recursive-forms', files: { 'main.js': rmFormsCase.code }, argv: ['main.js'] },
  {
    name: 'fs-rm-recursive-open-file',
    files: { 'main.js': rmOpenFileCase.code },
    argv: ['main.js'],
  },
  { name: 'fs-rm-recursive-watch', files: { 'main.js': rmWatchCase.code }, argv: ['main.js'] },
];

/** no-COI children need the Service Worker: `tests/no-coi/no-coi-child-processes.spec.ts` runs it there. */
export const openFileCoiPrograms: readonly NodeFileProgram[] = [
  { name: 'fs-open-file-other-process', files: { 'main.js': OTHER_PROCESS }, argv: ['main.js'] },
];
