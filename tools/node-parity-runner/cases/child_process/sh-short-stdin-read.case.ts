import type { ParityCase } from '../../src/types.ts';

/** A `node` child of sh reads part of sh's stdin: the next command reads on from there. A sh file's: sh-script-files.spec.ts. */
export default {
  setup: {
    files: {
      'project/short.js': `const b = Buffer.alloc(1);
console.log(require('node:fs').readSync(0, b), String(b));
`,
      'project/in': 'abc',
    },
  },
  cwd: '/project',
  code: `
const { spawn } = require('node:child_process');
const run = (args, input) => new Promise((resolve) => {
  const child = spawn('sh', args);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve(JSON.stringify([code, out])));
  child.stdin.end(input);
});
(async () => {
  console.log(await run(['-c', 'printf abc | sh -c "node short.js; cat"']));
  console.log(await run(['-c', 'printf abc | { node short.js; cat; }']));
  console.log(await run(['-c', '{ node short.js; cat; } < in']));
  console.log(await run(['-c', 'sh -c "node short.js; cat" < in']));
  console.log(await run(['-c', 'node short.js; node short.js; cat'], 'abc'));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 6,
} satisfies ParityCase;
