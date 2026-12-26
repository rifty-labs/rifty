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
console.log(o.eval().getFunctionName(), o.eval().getMethodName(), String(o.eval()) === 'Object.eval (' + __filename + ':9:33)');
site.getFileName = () => 'patched';
console.log(site.getFileName() === __filename);
try { (() => { 'use strict'; site.toString = String; })(); } catch (e) { console.log(e.name, e.message); }`,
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
class Late extends Error {}
why(() => { Late.prepareStackTrace = () => 'D'; });
console.log(new Error().stack);`,
      'project/comment.js':
        'Error.prepareStackTrace /* a * b */ /**/ = (_, s) => s;\nconsole.log(new Error().stack[0].getFileName() === __filename);',
      'project/parens.js':
        '(Error.prepareStackTrace) = (_, s) => s;\nconsole.log(new Error().stack[0].getFileName() === __filename);',
      'project/line-comment.js':
        'Error. /* a */ // b\nprepareStackTrace // c\n = (_, s) => s;\nconsole.log(new Error().stack[0].getFileName() === __filename);',
      // A hook hands CallSites of its own to the one before it.
      'project/wrap.js': `const show = (e, s) => s.slice(0, 1).map((f) => [f.getFileName(), f.getScriptNameOrSourceURL(), f.getColumnNumber?.()].join()).join();
const via = (wrap) => {
  Error.prepareStackTrace = show;
  const before = Error.prepareStackTrace;
  Error.prepareStackTrace = (e, s) => before(e, s.map(wrap));
  console.log(new Error().stack.replaceAll(__dirname, '<R>'));
};
async function awaits() { await 0; }
via((f) => ({ getFileName: () => 'mapped.ts', getScriptNameOrSourceURL: () => f.getScriptNameOrSourceURL() }));
via((f) => Object.create(f, { getFileName: { value: () => 'mapped.ts' }, getScriptNameOrSourceURL: { value: () => f.getScriptNameOrSourceURL() }, getColumnNumber: { value: () => f.getColumnNumber() } }));
via((f) => { const own = {}; for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(f))) own[k] = /^(is|get)/.test(k) ? () => f[k]() : f[k]; own.getFileName = () => 'mapped.ts'; return own; });
// The same of the CallSite's own prototype, and a Proxy.
for (const wrap of [(f) => Object.create(Object.getPrototypeOf(f), { toString: { value: () => 'inherits' } }), (f) => new Proxy(f, { get: (t, k) => k === 'toString' ? () => 'forwards' : t[k] })]) {
  Error.prepareStackTrace = (e, s) => s.map(String).join();
  const chained = Error.prepareStackTrace;
  Error.prepareStackTrace = (e, s) => chained(e, s.slice(0, 1).map(wrap));
  console.log(new Error().stack);
}`,
      'project/iterator.js': `${SITE}
const iterator = Array.prototype[Symbol.iterator];
Array.prototype[Symbol.iterator] = () => { throw 1; };
const later = new Error().stack;
Array.prototype[Symbol.iterator] = iterator;
console.log(later[0].getFileName() === __filename);`,
      'project/read.js': `const prepareStackTrace = Error.prepareStackTrace;
console.log(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace').value === prepareStackTrace);`,
      'project/accessor.js': `let seen = 0;
Object.defineProperty(Error, 'prepareStackTrace', { configurable: true, get: () => undefined, set: () => { seen++; } });
require('./assigns.js');
console.log(seen);`,
      // The `await`: its columns are the loader's to give back, by the same slot.
      'project/assigns.js': 'async function later() { await 0; }\nError.prepareStackTrace = 1;',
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
  for (const file of ['site.js', 'freeze.js', 'comment.js', 'parens.js', 'line-comment.js', 'wrap.js', 'iterator.js', 'read.js', 'accessor.js', 'instances.mjs']) await run([file]);
  await run(['-e', ${JSON.stringify(`\n${SITE} console.log(site.getFileName(), site.isEval(), site.getEvalOrigin(), site.getFunctionName(), String(site));`)}]);
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 11,
} satisfies ParityCase;
