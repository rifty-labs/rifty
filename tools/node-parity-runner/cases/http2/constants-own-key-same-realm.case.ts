import type { ParityCase } from '../../src/types.ts';

/** A key a program adds to `http2.constants` is its own: no child sees it, and none of a child's comes back. */
const c: ParityCase = {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.cjs': `
        const { constants } = require('http2');
        console.log('child sees', constants.parent, constants.HTTP_STATUS_OK, Object.isExtensible(constants));
        constants.child = 1;
        console.log('one object', require('node:http2').constants === constants);
      `,
    },
  },
  code: `
    const { constants } = require('http2');
    constants.parent = 1;
    const child = require('child_process').spawn(process.execPath, ['child.cjs']);
    child.stdout.on('data', (text) => process.stdout.write(text));
    child.stderr.on('data', (text) => process.stdout.write(text));
    child.on('close', (code) => {
      console.log(code, constants.parent, constants.child);
      delete constants.parent;
    });
  `,
};

export default c;
