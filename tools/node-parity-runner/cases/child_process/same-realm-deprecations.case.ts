import type { ParityCase } from '../../src/types.ts';

// `deprecate` warns once a process: two children on rifty's same-realm route after a parent that
// warned already.
const WARN = `
  process.on('warning', (w) => console.log(w.code));
  const zlib = require('node:zlib');
  zlib.Gzip();
  zlib.Gzip();
`;
const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: { files: { 'project/child.js': WARN } },
  code: `
    ${WARN}
    const { spawn } = require('node:child_process');
    const run = (name, then) => {
      const child = spawn('node', ['child.js'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.resume();
      child.on('close', (code) => { console.log(name, code, JSON.stringify(out)); then?.(); });
    };
    run('first', () => run('second'));
  `,
  expected: 'DEP0184\nfirst 0 "DEP0184\\n"\nsecond 0 "DEP0184\\n"\n',
};

export default c;
