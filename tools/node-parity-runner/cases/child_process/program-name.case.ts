import type { ParityCase } from '../../src/types.ts';

/** A program's own name, and every way to start it again by `process.execPath`. */
export default {
  setup: {
    files: {
      'project/name.cjs': `
const path = require('node:path');
process.emitWarning('w');
const names = [process.argv0, process.title, process.execPath, process.argv[0]];
console.log(names.map((name) => path.basename(name)).join(' '), process.argv.slice(2).join(' '));
`,
      'project/run.sh': 'exec "$1" name.cjs "$2"\n',
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const path = require('node:path');
const own = process.execPath;
console.log(path.basename(own), path.basename(process.argv0));
const env = { ...process.env, PATH: path.dirname(own) + ':' + process.env.PATH };
const run = (route, start) => new Promise((resolve) => {
  const child = start();
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('error', (e) => { console.log(route, e.code); });
  child.on('close', (code) => {
    console.log(route, code, out + err.replace(/\\(node:\\d+\\)/, '(node:PID)'));
    resolve();
  });
});
(async () => {
  await run('spawn', () => cp.spawn(own, ['name.cjs', 'a']));
  await run('execFile', () => cp.execFile(own, ['name.cjs', 'a']));
  await run('fork', () => cp.fork('name.cjs', ['a'], { silent: true }));
  await run('name', () => cp.spawn(path.basename(own), ['name.cjs', 'a'], { env }));
  await run('line', () => cp.exec(own + ' name.cjs a'));
  await run('sh -c exec', () => cp.exec('exec ' + own + ' name.cjs a'));
  await run('sh file', () => cp.spawn('sh', ['run.sh', own, 'a']));
  await run('env', () => cp.spawn('env', [own, 'name.cjs', 'a']));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 8,
} satisfies ParityCase;
