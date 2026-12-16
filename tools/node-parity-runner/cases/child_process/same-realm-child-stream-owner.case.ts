import type { ParityCase } from '../../src/types.ts';

// A Proxy changes the receiver of a pipe method. Its callbacks still
// belong to the immediate parent, including a throw from buffered data.
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/leaf.cjs': "process.stdout.write('hello');process.exit(0)",
      'project/middle.cjs': `
        const cp = require('node:child_process');
        const mode = process.argv[2];
        if (mode === 'end-only' || mode === 'flowing') {
          if (mode === 'flowing') process.stdin.on('data', () => {});
          process.stdin.on('end', () => {process.stdout.write('end');process.exitCode=3});
        } else if (mode === 'shape') {
          const { nextTick } = process;
          nextTick(() => process.stdout.write([
            typeof process.nextTick, typeof process.emitWarning,
            typeof process.platform, process.platform === require('node:os').platform(),
            process === require('node:process')
          ].join(',')));
        } else {
          const child = cp.fork('leaf.cjs', [], {silent: true, execArgv: []});
          const fail = () => { throw Error(mode) };
          process.on('uncaughtException', error => process.stdout.write('middle ' + error.message));
          if (mode === 'read') new Proxy(child.stdout, {}).on('data', fail);
          else new Proxy(child.stdin, {}).write('hi', fail);
          child.on('close', () => process.stdout.write('closed'));
        }
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const mode of ['shape','end-only','flowing','read','write']) {
        const child = spawn('node', ['middle.cjs', mode]);
        let out = '', err = '';
        child.stdout.on('data', b => out += b);
        child.stderr.on('data', b => err += b);
        if (mode === 'flowing' || mode === 'end-only') child.stdin.end();
        const status = await new Promise(resolve => child.on('close', (...args) => resolve(args)));
        console.log(mode, JSON.stringify([out, status, err]));
      }
    })();
  `,
} satisfies ParityCase;
