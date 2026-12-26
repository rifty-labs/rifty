import { runPrograms } from './run-programs.ts';

const log = `const domain = require('node:domain'), fs = require('node:fs');
const log = (...a) => fs.writeSync(1, a.join(' ') + '\\n');`;

// What promise jobs leave of a domain. A rejection nobody handles that is a domain's in Node:
// `rejections-to-process.case.ts`.
export default runPrograms({
  // Of no domain in Node: made before `run`, thrown after `exit`, handled by a tick.
  'rejections.js': `${log}
const d = domain.create();
d.on('error', (e) => log(' d got', e.message));
process.on('unhandledRejection', (e) => log(' unhandled', e.message));
process.on('rejectionHandled', () => {}); // Node warns without a listener; rifty never emits it (process.md)
const sources = {
  madeOutside: () => { const p = Promise.reject(new Error('madeOutside')); d.run(() => p); },
  leftFirst: () => { d.run(() => { (async () => { await null; d.exit(); throw new Error('leftFirst'); })(); }); },
  handledLater: () => { d.run(() => { const p = Promise.reject(new Error('handledLater')); process.nextTick(() => p.catch(() => log(' caught', process.domain === d))); }); },
};
const names = Object.keys(sources);
const run = () => {
  const name = names.shift();
  if (!name) return;
  log(name, process.domain === d);
  setTimeout(run, 50);
  sources[name]();
};
setTimeout(run, 1);
`,
  // A domain's microtask came first: the rejection is still nobody's.
  'outside.js': `
const d = require('node:domain').create().on('error', (e) => console.log('caught', e.message));
process.on('exit', (code) => console.log('exit', code));
d.run(() => queueMicrotask(() => {}));
Promise.try(() => ({ then(_, reject) { reject(new Error('outside')); } }));
`,
  // `for await` runs its iterator's first step where it stands: the domain is entered once.
  'for-await.js': `${log}
const named = (name) => { const d = domain.create(); d.on('error', (e) => log(' ' + name, 'got', e.message)); d.name = name; return d; };
const a = named('a'), b = named('b');
const where = () => (process.domain ? process.domain.name : '-');
process.on('uncaughtException', (e) => log(' uncaught', e.message));
async function* rows(name) { yield 1; await null; log(name, where()); yield 2; throw new Error(name); }
async function* outer(name) { yield* rows(name); }
const walk = (name, source) => async () => {
  try { for await (const row of source) log(name, row, where()); } catch (e) { log(name, 'caught', e.message, where()); }
};
a.run(walk('empty', []));
log('main', where());
a.run(walk('in a', rows('rows a')));
b.run(walk('in b', rows('rows b')));
walk('in none', rows('rows none'))();
b.run(walk('through', outer('outer b')));
a.run(async () => { await null; for await (const row of [1, 2]) log('array', row, where()); });
Promise.resolve().then(() => { a.run(walk('in then', [3])); log('then', where()); });
queueMicrotask(() => { b.run(walk('in microtask', [4])); log('microtask', where()); });
(async () => { await null; await a.run(walk('in async', [5])); log('async', where()); })();
setTimeout(() => { log('timer', where()); throw new Error('of nobody'); }, 5);
`,
  // A job of a domain ends, and the ticks after it run in none.
  'tick-after-jobs.js': `${log}
const d = domain.create();
d.on('error', (e) => log('d got', e.message));
process.on('unhandledRejection', (e) => log('nobody got', e.message));
d.run(() => { const step = async (n) => { if (n) { await null; return step(n - 1); } }; step(6); });
Promise.resolve().then(() => process.nextTick(() => { Promise.reject(new Error('of nobody')); }));
`,
  // An async context beside a domain: a tick's error is told in the store it was thrown in.
  'store.js': `${log}
const store = new (require('node:async_hooks').AsyncLocalStorage)();
const d = domain.create();
d.on('error', (e) => log(e.message, store.getStore()));
process.on('uncaughtException', (e) => log('uncaught', e.message, store.getStore()));
store.run('a', () => d.run(() => process.nextTick(() => { throw new Error('in a domain'); })));
store.run('b', () => process.nextTick(() => { throw new Error('in none'); }));
`,
});
