/** `node:util` of a child on rifty's same-realm route: warnings and `debuglog` are its own, `exec` keeps its promise form. */
// The `(Use …)` hint: backlog `process-argv0-in-warning-hint`; after an `await`: `child-lifecycle-gaps`.
import type { ParityCase } from '../../src/types.ts';

const CHILD = `
  const { promisify, callbackify, deprecate, debuglog } = require('node:util');
  const { exec } = require('node:child_process');
  const out = [];
  process.on('warning', (w) => out.push([w.name, w.code, w.message].join(' ')));
  const both = promisify(async (cb) => cb(null, 'value'));
  const old = deprecate(() => 'old', 'old is old', 'DEP_OLD');
  const nameless = deprecate(() => 'nameless', 'no code');
  process.on('uncaughtException', (e) => out.push('uncaught ' + e.message));
  callbackify(() => ({ then(done) { done(1); } }))(() => { throw new Error('thenable'); });
  callbackify(async () => 1)(() => { throw new Error('async'); });
  const answer = both();
  out.push(old(), nameless());
  setTimeout(() => debuglog('mine')('from the child'), 1);
  (async () => {
    out.push(await answer);
    const { stdout, stderr } = await promisify(exec)('echo hi');
    out.push(JSON.stringify([stdout, stderr]));
    const running = promisify(exec)('exit 3');
    out.push(typeof running.child.pid);
    await running.catch((e) => out.push('code ' + e.code));
    await new Promise(setImmediate);
    console.log(out.sort().join('\\n'));
  })();
`;
const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: { files: { 'project/child.js': CHILD } },
  code: `
    process.on('warning', (w) => console.log('the parent was warned', w.message));
    const run = () => new Promise((done) => {
      const child = require('node:child_process').spawn('node', ['child.js'], { env: { ...process.env, NODE_DEBUG: 'mine' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      let err = '';
      child.stderr.on('data', (chunk) => { err += chunk; });
      child.on('close', (code) => { console.log(code, out, err.replace(/\\(Use .*\\n/g, '').replace(/\\d+/g, 'N').split('\\n').sort().join('\\n')); done(); });
    });
    // A code is warned of once a program: each child is one.
    run().then(run);
  `,
};

export default c;
