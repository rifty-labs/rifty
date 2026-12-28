/** `execFile` in a child on rifty's same-realm route: the child waits for the program and gets its answer. */
import type { ParityCase } from '../../src/types.ts';

const CHILD = `
  const cp = require('node:child_process');
  const { execFile } = cp;
  const { promisify } = require('node:util');
  const run = promisify(execFile);
  const how = {
    callback: () => execFile('node', ['exec-file-late.cjs', 'one'], (e, out, err) => console.log('got', e, JSON.stringify([out, err]))),
    promise: () => run('node', ['exec-file-late.cjs', 'two']).then((got) => console.log('got', JSON.stringify(got))),
    'its child': () => { const p = run('node', ['exec-file-late.cjs', 'three']); p.child.on('close', (code) => console.log('closed', code)); return p; },
    'after an await': async () => { await null; console.log('got', (await run('node', ['exec-file-late.cjs', 'four'])).stdout); },
    'one after another': async () => { for (const n of ['1', '2']) console.log('got', (await run('node', ['exec-file-late.cjs', n])).stdout); },
    refused: () => run('node', ['exec-file-late.cjs', 'no', '3']).catch((e) => console.log(e.name, e.code, JSON.stringify([e.stdout, e.stderr]))),
    missing: () => execFile('no-such-program', (e) => console.log(e.code, e.syscall)),
    parent: async () => { await null; execFile('node', ['exec-file-late.cjs', 'ppid'], (e, out) => console.log(out.trim() === String(process.pid))); },
    // They run the program in Node and refuse by name here: found or not, in the child's own cwd.
    'sync forms': async () => {
      const found = () => ['spawnSync', 'execFileSync'].map((name) => {
        try { return cp[name]('./exec-file-tool').error?.code !== 'ENOENT'; } catch (e) { return e.code !== 'ENOENT'; }
      });
      console.log(found());
      await null;
      console.log(found());
    },
    shape: () => {
      for (const name of ['spawn', 'exec', 'execFile', 'execSync', 'execFileSync', 'spawnSync'])
        console.log(name, cp[name].name, cp[name].length, Object.hasOwn(cp[name], 'prototype'));
      new execFile('node', ['exec-file-late.cjs', 'new'], (e, out) => console.log('got', out));
    },
    // Unread, as in Node, it still holds the child.
    dropped: () => { execFile('node', ['exec-file-late.cjs', 'six']); process.on('exit', () => console.log('exit after', require('node:fs').existsSync('six'))); },
  };
  how[process.argv[2]]();
`;
const LATE = `
  const [what, code] = process.argv.slice(2);
  setTimeout(() => {
    console.log(what === 'ppid' ? process.ppid : what);
    console.error('told ' + what);
    require('node:fs').writeFileSync(what, '');
    process.exitCode = Number(code ?? 0);
  }, 30);
`;
/** Two processes a row, one after another. */
export const execFileRows = (rows: readonly string[]): ParityCase => ({
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/exec-file-child.cjs': CHILD,
      'project/exec-file-late.cjs': LATE,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const { mkdirSync, writeFileSync } = require('node:fs');
    mkdirSync('exec-file-sub');
    writeFileSync('exec-file-sub/exec-file-tool', '#!/usr/bin/env node\\n', { mode: 0o755 });
    const run = (how, cwd = '.') => new Promise((done) => {
      const child = spawn('node', [require('node:path').resolve('exec-file-child.cjs'), how], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('close', (code) => { console.log(how, code, JSON.stringify(out)); done(); });
    });
    (async () => {
      for (const how of ${JSON.stringify(rows)}) await run(how, how === 'sync forms' ? 'exec-file-sub' : '.');
    })();
  `,
});

export default execFileRows([
  'callback',
  'promise',
  'its child',
  'after an await',
  'one after another',
  'refused',
  'missing',
  'parent',
  'shape',
  'dropped',
  'sync forms',
]);
