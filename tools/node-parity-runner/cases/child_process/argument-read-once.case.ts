import type { ParityCase } from '../../src/types.ts';

/** An object among a child's arguments becomes text once, however it is started; again for the text of a failure. */
export default {
  setup: {
    files: {
      'project/args.cjs': 'console.log(JSON.stringify(process.argv.slice(2)));\n',
      'project/bin/tool': '#!/usr/bin/env node\nrequire("../args.cjs");\n',
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
if (!process.versions.rifty) require('node:fs').chmodSync('bin/tool', 0o755);
const row = (name, start) => new Promise((resolve) => {
  let read = 0;
  let out = '';
  let child;
  try {
    child = start({ toString: () => String(++read) });
  } catch (e) {
    console.log(name, read, e.name, e.code, e.message);
    return resolve();
  }
  child.stdout.on('data', (d) => { out += d; });
  child.on('error', (e) => { console.log(name, read, e.code); resolve(); });
  child.on('close', (code) => { console.log(name, read, code, out.trim()); resolve(); });
});
(async () => {
  await row('spawn node', (x) => cp.spawn('node', ['args.cjs', x]));
  await row('spawn execPath', (x) => cp.spawn(process.execPath, ['args.cjs', x]));
  await row('spawn file', (x) => cp.spawn('./bin/tool', [x]));
  await row('spawn command', (x) => cp.spawn('echo', [x]));
  await row('spawn shell', (x) => cp.spawn('echo', [x], { shell: true }));
  await row('spawn missing', (x) => cp.spawn('nope-cmd', [x]));
  await row('execFile node', (x) => cp.execFile('node', ['args.cjs', x]));
  await row('execFile file', (x) => cp.execFile('./bin/tool', [x], () => {}));
  await row('execFile command', (x) => cp.execFile('echo', [x]));
  for (const file of ['false', 'nope-cmd'])
    await new Promise((resolve) => {
      let read = 0;
      cp.execFile(file, [{ toString: () => String(++read) }], (e) => {
        console.log('execFile fails', read, e.code, e.cmd);
        resolve();
      });
    });
  await row('fork', (x) => cp.fork('args.cjs', [x], { silent: true }));
  await row('fork execArgv', (x) => cp.fork('args.cjs', ['a', x], { silent: true, execArgv: ['--no-warnings'] }));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
} satisfies ParityCase;
