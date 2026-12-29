import type { ParityCase } from '../../src/types.ts';

/** `fork`'s own options stand in the line a program changes: one it puts before them is read, or refused, first. */
const c: ParityCase = {
  setup: { files: { 'say.cjs': "console.log('ran', process.execArgv.join());\n" } },
  kind: 'child-worker',
  code: `
    const { ChildProcess, fork } = require('node:child_process');
    const own = ChildProcess.prototype.spawn;
    ChildProcess.prototype.spawn = function (options) {
      console.log(options.args.slice(1).join(' '));
      options.args.splice(1, 0, '--no-such-option');
      return own.call(this, options);
    };
    const child = fork('./say.cjs', ['e'], { silent: true, execArgv: ['--no-warnings'] });
    child.stdout.on('data', (data) => console.log(String(data).trim()));
    child.stderr.on('data', (data) => console.log(String(data).trim().split(': ').slice(1).join(': ')));
    child.on('close', (code) => console.log(code, child.spawnargs.slice(1).join(' ')));
  `,
  expectedPhysicalWorkers: 1,
};
export default c;
