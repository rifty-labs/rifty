import { runPrograms } from './run-programs.ts';

const log = `const domain = require('node:domain'), fs = require('node:fs');
const log = (...a) => fs.writeSync(1, a.join(' ') + '\\n');`;

// A rejection nobody handles belongs to the domain active when the promise is rejected, whoever made it.
export default runPrograms({
  'rejections.js': `${log}
let told = 0;
const tell = (...a) => { told++; log(...a); };
const d = domain.create(), other = domain.create();
d.on('error', (e) => tell(' d got', e.message));
other.on('error', (e) => tell(' other got', e.message));
process.on('unhandledRejection', (e) => tell(' unhandled', e.message));
process.on('rejectionHandled', () => {}); // Node warns without a listener; rifty never emits it (process.md)
const { promisify } = require('node:util');
const missing = () => fs.promises.readFile('/none');
const sources = {
  executor: () => { d.run(() => { new Promise((_, reject) => reject(new Error('executor'))); }); },
  executorThrows: () => { d.run(() => { new Promise(() => { throw new Error('executorThrows'); }); }); },
  later: () => { d.run(() => { new Promise((_, reject) => setTimeout(reject, 1, new Error('later'))); }); },
  withResolvers: () => { d.run(() => { Promise.withResolvers().reject(new Error('withResolvers')); }); },
  tried: () => { d.run(() => { Promise.try(() => { throw new Error('tried'); }); }); },
  thenable: () => { d.run(() => { Promise.resolve({ then(_, reject) { reject(new Error('thenable')); } }); }); },
  promisified: () => { d.run(() => { promisify(fs.readFile)('/none'); }); },
  fsPromises: () => { d.run(() => { missing(); }); },
  fsPromisesReturned: () => { d.run(missing); },
  passedOn: () => { d.run(() => { missing().then(() => {}); }); },
  passedOnTwice: () => { d.run(() => { missing().then(() => {}).finally(() => {}); }); },
  all: () => { d.run(() => { Promise.all([1, missing()]); }); },
  asyncFunction: () => { d.run(() => { (async () => { throw new Error('asyncFunction'); })(); }); },
  asyncLater: () => { d.run(() => { (async () => { await null; throw new Error('asyncLater'); })(); }); },
  asyncAwaits: () => { d.run(() => { (async () => { await missing(); })(); }); },
  asyncReturns: () => { d.run(() => { (async () => missing())(); }); },
  asyncReturnsStatement: () => { d.run(() => { (async () => { await null; return missing(); })(); }); },
  thenReturns: () => { d.run(() => { Promise.resolve().then(() => missing()); }); },
  madeOutside: () => { const p = Promise.reject(new Error('madeOutside')); d.run(() => p); },
  rejectedInOther: () => { let fail; d.run(() => new Promise((_, reject) => { fail = reject; })); other.run(() => fail(new Error('rejectedInOther'))); },
  nested: () => { d.run(() => { (async () => { await null; other.run(() => { throw new Error('nested'); }); })(); }); },
  leftFirst: () => { d.run(() => { (async () => { await null; d.exit(); throw new Error('leftFirst'); })(); }); },
  between: () => {
    d.run(() => { Promise.resolve().then(() => { throw new Error('between 1'); }); });
    Promise.resolve().then(() => { throw new Error('between 2'); });
    other.run(() => { Promise.resolve().then(() => { throw new Error('between 3'); }); });
    Promise.reject(new Error('between 0'));
  },
  mixed: () => {
    const fail = {};
    const make = (name) => { new Promise((_, reject) => { fail[name] = () => reject(new Error('mixed ' + name)); }); };
    d.run(() => make('1')); other.run(() => make('2')); make('3');
    setImmediate(() => {
      other.run(() => { fail[3](); Promise.reject(new Error('mixed 4')); });
      fail[2]();
      d.run(() => { (async () => { throw new Error('mixed 5'); })(); other.run(() => Promise.reject(new Error('mixed 6'))); fail[1](); });
      Promise.reject(new Error('mixed 7'));
    });
  },
  allOfTwo: () => {
    d.run(() => { Promise.all([Promise.reject(new Error('all 1')), other.run(() => Promise.reject(new Error('all 2')))]); });
    other.run(() => { Promise.any([Promise.reject(new Error('any'))]); });
    d.run(() => { Promise.race([new Promise((_, reject) => setTimeout(reject, 2, new Error('race')))]); });
  },
  heardAfter: () => { let p; d.run(() => { p = Promise.reject(new Error('heardAfter')); }); setTimeout(() => p.catch(() => tell(' caught after')), 5); },
  handledLater: () => { d.run(() => { const p = Promise.reject(new Error('handledLater')); process.nextTick(() => p.catch(() => tell(' caught'))); }); },
};
const tells = { between: 4, mixed: 7, allOfTwo: 3, heardAfter: 2 }; // else 1
const names = Object.keys(sources);
const run = () => {
  const name = names.shift();
  if (!name) return;
  log(name, process.domain === d, process.domain === other);
  told = 0;
  let late = 200;
  // All told, and time for one too many; or lost.
  const wait = () => { if (told < (tells[name] ?? 1) && late-- > 0) setTimeout(wait, 10); else setTimeout(run, 10); };
  setTimeout(wait, 1);
  sources[name]();
};
setTimeout(run, 1);
`,
  // `for await` runs its iterator's first step where it stands: the domain is entered once.
  'for-await.js': `${log}
const named = (name) => { const d = domain.create(); d.on('error', (e) => log(' ' + name, 'got', e.message)); d.name = name; return d; };
const a = named('a'), b = named('b');
const where = () => (process.domain ? process.domain.name : '-');
process.on('unhandledRejection', (e) => log(' nobody got', e.message));
process.on('uncaughtException', (e) => log(' uncaught', e.message));
async function* rows(name) { yield 1; await null; log(name, where()); yield 2; throw new Error(name); }
async function* outer(name) { yield* rows(name); }
const walk = (name, source) => async () => { for await (const row of source) log(name, row, where()); };
a.run(walk('empty', []));
log('main', where());
a.run(walk('in a', rows('rows a')));
b.run(walk('in b', rows('rows b')));
walk('in none', rows('rows none'))();
b.run(walk('through', outer('outer b')));
a.run(async () => { await null; for await (const row of [1, 2]) log('array', row, where()); throw new Error('array'); });
Promise.resolve().then(() => { a.run(walk('in then', [3])); log('then', where()); });
queueMicrotask(() => { b.run(walk('in microtask', [4])); log('microtask', where()); });
(async () => { await null; await a.run(walk('in async', [5])); log('async', where()); })();
setTimeout(() => { log('timer', where()); throw new Error('of nobody'); }, 20); // the isolate host tells a rejection a task late
`,
  // A job of a domain ends, and the ticks after it run in none.
  'tick-after-jobs.js': `${log}
const d = domain.create();
d.on('error', (e) => log('d got', e.message));
process.on('unhandledRejection', (e) => log('nobody got', e.message));
d.run(() => { const step = async (n) => { if (n) { await null; return step(n - 1); } }; step(6); });
Promise.resolve().then(() => process.nextTick(() => { Promise.reject(new Error('of nobody')); }));
`,
  // rifty's own marks, in number and beside a listener of the browser's event: no program sees one.
  'marks.js': `${log}
let own = false;
if (typeof addEventListener === 'function') addEventListener('unhandledrejection', (e) => { if (!own && !(e.reason instanceof Error)) log('saw', e.reason); });
process.on('unhandledRejection', (e) => log('nobody got', e));
const d = domain.create();
d.on('error', (e) => log('d got', e.message));
for (let i = 0; i < 5000; i++) d.run(() => {});
d.run(() => { Promise.reject(new Error('last')); });
setTimeout(() => { own = true; Promise.reject('rifty: the active node:domain changed'); }, 200);
`,
  // Nobody hears it: the process ends.
  'no-handler.js': `${log}
process.on('exit', (code) => log('exit', code));
domain.create().run(() => { new Promise((_, reject) => setTimeout(reject, 1, new Error('nobody'))); });
setTimeout(() => log('never'), 100);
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
