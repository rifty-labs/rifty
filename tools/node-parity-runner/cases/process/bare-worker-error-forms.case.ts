/**
 * What Node does with an error or an exit no frame caught, by the moment it comes: its status and
 * the first line of its report. The Worker of a `createSandbox` without a toolchain answers the same
 * code's `runtime.eval` so (B45): `tests/browser-unit/bare-worker-realm-errors.spec.ts`.
 */
import type { ParityCase } from '../../src/types.ts';

const HOSTILE =
  'new Proxy({}, { get() { throw 1; }, getPrototypeOf() { throw 2; }, has() { throw 3; }, ownKeys() { throw 4; }, getOwnPropertyDescriptor() { throw 5; } })';
const FORMS: Record<string, string> = {
  'sync exit': 'process.exit(3);',
  'microtask exit': 'queueMicrotask(() => process.exit(3));',
  'promise job exit': 'Promise.resolve().then(() => process.exit(3));',
  'microtask throw': "queueMicrotask(() => { throw new Error('boom'); });",
  'microtask throw null': 'queueMicrotask(() => { throw null; });',
  'microtask throw getter':
    "queueMicrotask(() => { throw { get message() { throw new Error('getter'); } }; });",
  'microtask throw hostile': `queueMicrotask(() => { throw ${HOSTILE}; });`,
  'timer throw hostile': `setTimeout(() => { throw ${HOSTILE}; }, 0);`,
  'rejection hostile': `Promise.reject(${HOSTILE});`,
  rejection: "Promise.reject(new Error('boom'));",
  'rejection null': 'Promise.reject(null);',
  'rejection handled in its task':
    "const p = Promise.reject(new Error('boom')); queueMicrotask(() => p.catch(() => {}));",
  'rejection heard':
    "process.on('unhandledRejection', (e) => console.log('root got ' + e.message)); Promise.reject(new Error('r1'));",
  'timer exit': 'setTimeout(() => process.exit(3), 0);',
  'timer throw': "setTimeout(() => { throw new Error('boom'); }, 0);",
  'timer rejection': "setTimeout(() => Promise.reject(new Error('boom')), 0);",
  exitCode: 'process.exitCode = 4;',
};

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 17,
  code: `
    const cp = require('node:child_process');
    const forms = ${JSON.stringify(FORMS)};
    const known = /^(pre|root got .*|Error: .*|null|\\{ message: \\[Getter\\] \\}|UnhandledPromiseRejection: This error originated either by throwing inside|\\(Use \`node --trace-uncaught)/;
    const run = (name) => new Promise((done) => {
      const child = cp.spawn('node', ['-e', "console.log('pre'); " + forms[name]]);
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('close', (code, signal) => {
        const lines = (s) => s.split('\\n').map((l) => (l.match(known) || [])[0]).filter(Boolean).join('|');
        console.log(name, code, signal, lines(out), lines(err));
        done();
      });
    });
    (async () => { for (const name of Object.keys(forms)) await run(name); })();
  `,
};

export default c;
