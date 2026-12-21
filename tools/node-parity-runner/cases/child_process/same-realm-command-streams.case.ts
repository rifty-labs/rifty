import type { ParityCase } from '../../src/types.ts';

// A host command and an ENOENT each allocate pipes outside the node entry path.
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/middle.cjs': `
        const s = require('node:stream');
        const { spawn } = require('node:child_process');
        s.setDefaultHighWaterMark(false, 2731);
        const shell = process.argv[2] === 'shell';
        const child = shell ? spawn('/bin/sh', ['-c', 'echo ok']) : spawn('rifty-unknown-command-814');
        const { stdin, stdout, stderr } = child;
        console.log(stdin instanceof s.Writable, stdout instanceof s.Readable, stderr instanceof s.Readable);
        console.log(stdout.readableHighWaterMark, stderr.readableHighWaterMark);
        if (shell) console.log(stdin.writableHighWaterMark);
        child.on('error', err => console.log(err.code));
        stdout.on('data', bytes => process.stdout.write(bytes));
        child.on('close', code => console.log('close', code));
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const mode of ['shell', 'missing']) {
        const middle = spawn('node', ['middle.cjs', mode]);
        let out = '', err = '';
        middle.stdout.on('data', bytes => out += bytes);
        middle.stderr.on('data', bytes => err += bytes);
        const code = await new Promise(resolve => middle.on('close', resolve));
        console.log(mode, JSON.stringify([code, out, err]));
      }
    })();
  `,
} satisfies ParityCase;
