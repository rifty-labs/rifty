import type { ParityCase } from '../../src/types.ts';

/** `fork`'s own options stand in the line: one Node does not know ends the child with 9, a program's own before them too. */
const c: ParityCase = {
  cwd: '/project',
  setup: { files: { 'project/refused.cjs': "console.log('ran', process.execArgv.join());\n" } },
  kind: 'child-worker',
  code: `
    const { ChildProcess, fork } = require('node:child_process');
    const run = (execArgv) => new Promise((resolve) => {
      const child = fork('./refused.cjs', ['e'], { silent: true, execArgv });
      let out = '';
      child.stdout.on('data', (data) => { out += data; });
      child.stderr.on('data', (data) => { out += String(data).replace(/^.*: bad/, 'bad'); });
      child.on('close', (code) => { console.log(code, out.trim(), child.spawnargs.slice(1).join(' ')); resolve(); });
    });
    (async () => {
      await run(['--no-warnings']);
      await run(['--no-such-option']);
      const own = ChildProcess.prototype.spawn;
      ChildProcess.prototype.spawn = function (options) {
        console.log(options.args.slice(1).join(' '));
        options.args.splice(1, 0, '--no-such-option');
        return own.call(this, options);
      };
      await run(['--no-warnings']);
    })();
  `,
  expectedPhysicalWorkers: 3,
};
export default c;
