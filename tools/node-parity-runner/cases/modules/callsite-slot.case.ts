import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

const SITE = 'Error.prepareStackTrace = (_, sites) => sites; const site = new Error().stack[0];';
/** The slot and the CallSite of a program that assigns a hook, each program in its own process. */
export default {
  setup: {
    files: {
      'project/site.js': `${SITE}
const proto = Object.getPrototypeOf(site);
console.log(proto.getLineNumber.call(site), JSON.stringify(structuredClone(site)), JSON.stringify(site), Object.keys(site));
const fn = () => 1;
site.fn = fn;
Object.defineProperty(site, 'extra', { value: fn });
site.helper = function () { return this.getFileName(); };
console.log(site.fn === fn, site.extra === fn, site.helper() === __filename, require('util').types.isProxy(site));
const o = { eval() { return new Error().stack[0]; } };
console.log(o.eval().getFunctionName(), o.eval().getMethodName(), String(o.eval()) === 'Object.eval (' + __filename + ':9:33)');`,
      'project/freeze.js': `'use strict';
const why = (f) => { try { f(); console.log('set'); } catch (e) { console.log(e.name); } };
class Own extends Error {}
Object.freeze(Own);
why(() => { Own.prepareStackTrace = () => 'own'; });
Error.prepareStackTrace = () => 'A';
Object.seal(Error);
why(() => { Error.prepareStackTrace = () => 'B'; });
console.log(new Error().stack);
Object.freeze(Error);
why(() => { Error.prepareStackTrace = () => 'C'; });
console.log(new Error().stack);`,
      'project/comment.js':
        'Error.prepareStackTrace /* a * b */ /**/ = (_, s) => s;\nconsole.log(new Error().stack[0].getFileName() === __filename);',
      'project/read.js': `const prepareStackTrace = Error.prepareStackTrace;
console.log(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace').value === prepareStackTrace);`,
      'project/accessor.js': `let seen = 0;
Object.defineProperty(Error, 'prepareStackTrace', { configurable: true, get: () => undefined, set: () => { seen++; } });
require('./assigns.js');
console.log(seen);`,
      'project/assigns.js': 'Error.prepareStackTrace = 1;',
      'project/instances.mjs': `import { registerHooks } from 'node:module';
registerHooks({ resolve: (s, c, next) => next(s, c) });
Error.prepareStackTrace = (_, sites) => sites;
const [a, b] = [await import('./lib.mjs?a'), await import('./lib.mjs?b')];
a.where(); b.where();`,
      'project/lib.mjs': `export function where() {
  const site = new Error().stack[0];
  console.log(site.getFileName() === import.meta.url, site.getScriptNameOrSourceURL() === import.meta.url, String(site).includes(import.meta.url), import.meta.url.slice(-2));
}`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  for (const file of ['site.js', 'freeze.js', 'comment.js', 'read.js', 'accessor.js', 'instances.mjs']) await run([file]);
  await run(['-e', ${JSON.stringify(`\n${SITE} console.log(site.getFileName(), site.isEval(), site.getEvalOrigin(), site.getFunctionName(), String(site));`)}]);
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
} satisfies ParityCase;
