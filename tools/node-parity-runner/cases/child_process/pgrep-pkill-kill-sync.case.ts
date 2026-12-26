import { syncChildCase } from '../../src/sync-child-case.ts';

/** `pgrep` and `kill` for a program that blocks on them, and the line a program it blocks on shows. */
export default syncChildCase(
  `
const cp = require('node:child_process');
const tag = 'sync-pgrep-' + process.pid;
const row = (name, { status, signal, stdout, stderr }) => console.log(name, status, signal,
  JSON.stringify((stdout + stderr).replaceAll(tag, 'TAG').replace(/^\\d+(?= node)/, 'PID')));
const run = (file, ...args) => cp.spawnSync(file, args, { encoding: 'utf8' });
row('kill -0', run('kill', '-0', String(process.pid)));
row('kill x', run('kill', 'x'));
row('kill by name', run('kill', '-CONT', String(process.pid)));
row('entry', run('node', 'who.cjs', tag));
row('self', run('node', 'end.cjs', tag));
row('none', run('pgrep', '-f', tag + ' none'));
row('line', run('sh', '-c', 'node who.cjs ' + tag + '; pkill -f "' + tag + ' none"; echo $?'));
`,
  {
    setup: {
      files: {
        'who.cjs': `const tag = process.argv.at(-1);
          process.stdout.write(require('node:child_process').execFileSync('pgrep', ['-af', '^node .*[s]' + tag.slice(1)]));`,
        'end.cjs': `require('node:child_process').spawnSync('kill', ['-9', String(process.pid)]); console.log('no');`,
      },
    },
    stderr: true,
    expectedPhysicalWorkers: 4,
  },
);
