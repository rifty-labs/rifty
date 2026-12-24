import type { ParityCase } from '../../src/types.ts';

/** `spawn(command[, args][, options])` and `execFile(file[, args][, options][, callback])`: what may be left out. */
export default {
  setup: {
    files: {
      'project/bin/tool':
        '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)), process.env.MARK);\n',
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
// The VFS has no executable bit yet (declared); Node's execve needs it.
if (!process.versions.rifty) require('node:fs').chmodSync('bin/tool', 0o755);
const env = { ...process.env, MARK: 'set' };
const print = (name, ...values) => console.log(name, ...values);
const attempt = (name, make) => { try { return make(); } catch (e) { print(name, e.name, e.code, e.message); } };
const spawned = (name, ...args) => new Promise((resolve) => {
  const child = attempt(name, () => cp.spawn(...args));
  if (!child) return resolve();
  let out = '';
  child.stdout?.on('data', (d) => { out += d; });
  child.on('error', (e) => { print(name, 'error', e.code, e.syscall, e.path, JSON.stringify(e.spawnargs)); resolve(); });
  child.on('close', (code) => { print(name, code, out.trim(), JSON.stringify(child.spawnargs.slice(1))); resolve(); });
});
const filed = (name, ...args) => new Promise((resolve) => {
  const done = (e, out, err) => { print(name, e && [e.code, e.killed, e.cmd], JSON.stringify(out), JSON.stringify(err)); resolve(); };
  const child = attempt(name, () => cp.execFile(...args.map((a) => (a === 'CB' ? done : a))));
  if (!child) return resolve();
  if (!args.includes('CB')) child.on('close', (code) => { print(name, 'close', code); resolve(); });
});
(async () => {
  await spawned('spawn options', './bin/tool', { env });
  await spawned('spawn bare', './bin/tool');
  await spawned('spawn null args', './bin/tool', null, { env });
  await spawned('spawn undefined args', './bin/tool', undefined, { env });
  await spawned('spawn string args', './bin/tool', 'a');
  await spawned('spawn number args', './bin/tool', ['a', 5]);
  await spawned('spawn missing number args', './bin/none', ['a', 5]);
  let read = 0;
  await spawned('spawn argument read once', 'node', ['-p', { toString: () => String(++read) }]);
  await filed('execFile number args', './bin/tool', ['a', 5, true], { env }, 'CB');
  await filed('execFile missing number args', './bin/none', [5], 'CB');
  await spawned('spawn null options', './bin/tool', ['a'], null);
  await spawned('spawn string options', './bin/tool', ['a'], 'x');
  await spawned('spawn options twice', './bin/tool', { env }, { env: {} });
  await spawned('spawn missing', 'nope-cmd', { env });
  await filed('execFile options cb', './bin/tool', { env }, 'CB');
  await filed('execFile cb', './bin/tool', 'CB');
  await filed('execFile args cb', './bin/tool', ['a'], 'CB');
  await filed('execFile args options', './bin/tool', ['a'], { env });
  await filed('execFile options', './bin/tool', { env });
  await filed('execFile bare', './bin/tool');
  await filed('execFile null args', './bin/tool', null, { env }, 'CB');
  await filed('execFile undefined options', './bin/tool', ['a'], undefined, 'CB');
  await filed('execFile null all', './bin/tool', null, null, 'CB');
  await filed('execFile string args', './bin/tool', 'a', 'CB');
  await filed('execFile bad cb', './bin/tool', ['a'], { env }, 'x');
  await filed('execFile string options', './bin/tool', ['a'], 'x', 'CB');
  await filed('execFile options array', './bin/tool', [], [], 'CB');
  await filed('execFile no file', 5, 'CB');
  for (const [key, value] of [['cwd', 5], ['signal', null], ['signal', 5], ['killSignal', {}]]) {
    await filed('execFile ' + key, './bin/tool', { [key]: value }, 'CB');
  }
  await spawned('spawn signal', './bin/tool', { signal: 5 });
  await filed('execFile missing', 'nope-cmd', { env }, 'CB');
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 17,
} satisfies ParityCase;
