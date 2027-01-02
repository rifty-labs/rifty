import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: {
    files: {
      'child.js': `
const fs = require('node:fs');
const a = Buffer.alloc(2, 46), b = Buffer.alloc(3, 46);
const read = (pos) => {
  try { console.log(fs.readvSync(0, [a, b], pos), String(a), String(b)); }
  catch (e) { console.log(e.code, e.syscall); }
};
read(0);
read(null);
read(null);
`,
    },
  },
  code: `
const child = require('node:child_process').spawn('node', ['child.js']);
child.stdout.pipe(process.stdout);
child.stdin.end('abc');
`,
  expected: 'ESPIPE read\n3 ab c..\n0 ab c..\n',
} satisfies ParityCase;
