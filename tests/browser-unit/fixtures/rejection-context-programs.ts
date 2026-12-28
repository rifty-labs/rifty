/**
 * The `AsyncLocalStorage` store an unhandled rejection's listeners read: Node's is the one the promise
 * was rejected in (ADR-0636). rifty notes it in every async function's own text, so the rows after
 * them hold what that text must not change. `node-file-programs.ts` runs them on every host.
 */
import type { NodeFileProgram } from './node-file-programs.ts';

const file = (name: string, code: string): NodeFileProgram => ({
  name,
  files: { 'main.js': code },
  argv: ['main.js'],
});
/** `turns`: a next one starts when all before it is told, not by a clock. */
const HEAD = `const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();
const T = (name, fn, ...args) => als.run(name, fn, ...args);
const fail = (name) => { throw new Error(name); };
const turns = [];
process.on('beforeExit', () => { if (turns.length) setImmediate(turns.shift()); });
`;
/** Many in one program, each named by its reason: the order of two is not the row's. */
const SEEN = `const seen = [];
process.on('unhandledRejection', (e) => seen.push((e?.message ?? e) + ': ' + als.getStore()));
process.on('exit', () => console.log(seen.sort().join('\\n')));
`;
/** Each named by its promise: a store taken for another's shows. */
const NAMED = `const names = new Map(), seen = [];
const N = (name, promise) => { names.set(promise, name); return promise; };
process.on('unhandledRejection', (e, promise) => seen.push(names.get(promise) + ': ' + als.getStore()));
process.on('exit', () => console.log(seen.sort().join('\\n')));
`;
const store = (name: string, code: string, listens = SEEN): NodeFileProgram =>
  file(`rejection-store-${name}`, HEAD + listens + code);
/** The report of a program the rejection ends. */
const report = (name: string, code: string): NodeFileProgram =>
  file(`report-rejected-${name}`, code);
const STORE = `new (require('async_hooks').AsyncLocalStorage)().run('store', () => {
`;

/** Two fail with `error`: B waited when its pool closed, A comes in that turn; the engine or rifty took A's. `later`: how B fails then. */
const sharing = (error: string, later: string): string =>
  `const pool = () => ({ waiting: [], error: undefined,
  async query() { const { error } = this; if (error) throw ${error}; await new Promise((_, reject) => this.waiting.push(reject)); },
  async end() { const error = this.error = new Error('closed'); await 0; await 0; await 0; for (const reject of this.waiting) reject(${error}); } });
const db = pool();
N('pool B', T('B', async () => { await db.query(); }));
turns.push(() => { T('admin', () => db.end()); N('pool A', T('A', async () => { await db.query(); })); });
const after = (name, take) => {
  const error = new Error(name);
  T('A', () => take(async () => { throw ${error}; }));
  turns.push(() => N(name + ' B', T('B', ${later})));
};
after('disposed', async (fails) => { try { await using x = { [Symbol.asyncDispose]: fails }; } catch {} });
after('assert.rejects', (fails) => require('assert').rejects(fails));
const both = (name, fn) => {
  const error = new Error(name), stop = () => { throw ${error}; };
  N(name + ' A', T('A', () => fn(stop)));
  N(name + ' B', T('B', async () => stop()));
};
both('resolved', async (stop) => { await new Promise((resolve) => resolve(Promise.reject((() => { try { stop(); } catch (e) { return e; } })()))); });
`;

/** Of the two, A is rejected by no function's body and no `await`. */
const UNSEEN = `both('parameter', (stop) => (async (x = stop()) => {})());
both('allSettled', (stop) => Promise.allSettled((function* () { stop(); })()));
both('then', (stop) => (async () => ({ get then() { return stop(); } }))());
both('generator', (stop) => { try { stop(); } catch (e) { return (async function* () { yield 1; })().throw(e); } });
both('new Promise', (stop) => new Promise(stop));
`;

const ITSELF = `const forms = {
  plain: (own) => async () => { await 0; return own(); },
  finally: (own) => async () => { try { await 0; return own(); } finally {} },
  'finally runs': (own) => async () => { try { await 0; return own(); } finally { log.push('over'); } },
  'finally waits': (own) => async () => { try { await 0; return own(); } finally { await 0; } },
  'finally jumps': (own) => async () => { while (true) try { await 0; return own(); } finally { break; } },
  loop: (own) => async () => { for (const x of [1]) { await 0; return own(); } },
  'loop waits': (own) => async () => { for await (const x of [1]) return own(); },
  using: (own) => async () => { using x = null; await 0; return own(); },
  'await using': (own) => async () => { await using x = null; await 0; return own(); },
};
const log = [], names = Object.keys(forms);
setImmediate(function next() {
  const name = names.shift();
  if (name === undefined) return;
  log.length = 0;
  const own = T(name, forms[name](() => own));
  own.then(() => log.push('ok'), (e) => log.push(e.message));
  T('after', async () => { for (let i = 0; i < 9; i++) { await 0; log.push(i); } });
  setImmediate(() => { console.log(name + ': ' + log.join(' ')); next(); });
});
`;

export const rejectionContextPrograms: readonly NodeFileProgram[] = [
  store(
    'then',
    `T('reject', () => { Promise.reject(new Error('reject')); });
T('primitive', () => { Promise.reject('primitive'); });
T('then', () => Promise.resolve().then(() => T('y', () => fail('then'))));
T('then entered', () => Promise.resolve().then(() => { als.enterWith('entered'); fail('then entered'); }));
const late = Promise.reject(new Error('passed on'));
T('passed on', () => late.then(() => {}));
T('finally', () => { Promise.reject(new Error('finally')).finally(() => {}); });
T('rethrown', () => { Promise.reject(1).then(null, () => fail('rethrown')); });
T('catch', () => { Promise.reject(1).catch(() => fail('catch')); });
const made = T('made', () => Promise.reject(new Error('returned from then')));
T('returned from then', () => Promise.resolve().then(() => made));
T('all', () => { Promise.all([1, Promise.reject(new Error('all'))]); });
T('race', () => { Promise.race([Promise.reject(new Error('race'))]); });
T('any', () => { Promise.any([Promise.reject(1)]).catch(() => fail('any')); });
T('try', () => { Promise.try(() => fail('try')); });
class P extends Promise {}
T('sub', () => { P.reject(new Error('sub')); });
T('fs', () => { require('fs').promises.readFile('fs').catch(() => fail('fs caught')); });
T('once', () => { const e = new (require('events'))(); require('events').once(e, 'x'); T('emit', () => e.emit('error', new Error('once'))); });
`,
  ),
  store(
    'async',
    `T('async', async () => fail('async'));
T('awaited', async () => { await null; fail('awaited'); });
T('awaited entered', async () => { await null; als.enterWith('in'); fail('awaited entered'); });
T('awaited last', async () => { await Promise.reject(new Error('awaited last')); });
T('returned', async () => (async () => { await null; fail('returned'); })());
T('returned held', async () => new Promise((_, reject) => setTimeout(reject, 1, new Error('returned held'))));
T('block', async () => { fail('block'); });
T('method', () => { ({ async m() { fail('method'); } }).m(); });
T('rethrown', async () => { try { await null; fail('rethrown'); } catch (e) { throw e; } });
T('at once rethrown', async () => { try { fail('at once rethrown'); } catch (e) { await null; throw e; } });
T('called', async () => { await (async () => { await null; fail('called'); })(); });
T('generator', async () => { for await (const _ of (async function* () { fail('generator'); })()); });
T('finally', async () => { try { await null; fail('finally'); } finally { await null; } });
T('chained', async () => { await null; fail('chained'); }).then(() => {});
let elsewhere;
const waited = new Promise((_, reject) => { elsewhere = reject; });
T('rejected elsewhere', async () => { await waited; });
T('elsewhere', () => setTimeout(() => elsewhere(new Error('rejected elsewhere')), 1));
// Next's aborted prerender: one of two that wait is handled, in another store.
T('held', async () => {
  const held = new Promise((_, reject) => setTimeout(reject, 1, new Error('held')));
  held.catch(() => {});
  (async () => { await held; })();
  await held;
}).then(null, () => {});
`,
  ),
  // The error leaves a call made in another store: a traced one, a request inside a test.
  store(
    'of-an-inner-call',
    `const inner = (name) => T('inner', async () => { await null; fail(name); });
T('awaited', async () => { await inner('awaited'); });
T('returned', async () => inner('returned'));
T('returned last', async () => { await null; return inner('returned last'); });
T('expression', () => { (async () => await inner('expression'))(); });
T('finally', async () => { try { await inner('finally'); } finally { als.getStore(); } });
T('rethrown', async () => { try { await inner('rethrown'); } catch (e) { throw e; } });
T('catch', async () => { await inner('catch').catch((e) => { throw e; }); });
T('all', async () => { await Promise.all([inner('all'), inner('all 2').catch(() => {})]); });
T('kept', async () => { const kept = inner('kept'); await null; await kept; });
T('twice', async () => { await T('middle', async () => { await inner('twice'); }); });
T('at once', async () => { await T('inner', async () => fail('at once')); });
T('generator', async () => { for await (const _ of T('inner', async function* () { yield 1; await inner('generator'); })); });
T('yielded', async () => { for await (const _ of T('stream', async function* () { yield T('inner', async () => fail('yielded')); })); });
const one = new Error('one error, caught unnamed first');
T('unnamed', async () => {
  try { await T('inner', async () => { await null; throw one; }); } catch {}
  await null;
  throw one;
});
`,
  ),
  // One error given to all that wait, as a pool does when its connection is lost.
  store(
    'of-one-error-for-many',
    `const queue = [];
const query = () => new Promise((_, reject) => queue.push(reject));
const lost = new Error('lost');
for (const name of ['one', 'two', 'three']) T(name, async () => { await T('query', async () => { await query(); }); });
T('caught', async () => { try { await query(); } catch {} });
setTimeout(() => { for (const reject of queue) reject(lost); }, 5);
`,
  ),
  store(
    'callbacks',
    `T('timer', () => setTimeout(async () => { await null; fail('timer'); }, 1));
T('immediate', () => setImmediate(async () => fail('immediate')));
T('fs', () => require('fs').stat('.', async () => { await null; fail('fs'); }));
T('stream', () => require('fs').createReadStream(__filename).on('data', async () => fail('stream')));
`,
  ),
  store(
    'sockets',
    `const http = require('http'), net = require('net');
T('listen', () => {
  const server = http.createServer((req, res) => res.end('ok')).listen(0, async () => {
    const res = await fetch('http://localhost:' + server.address().port);
    await res.text();
    server.close();
    if (res.status !== 404) fail('listen');
  });
});
const asked = http.createServer((req, res) => T('request', async () => { res.end('ok'); asked.close(); await null; fail('request'); }));
asked.listen(0, () => http.get({ port: asked.address().port, agent: false }, (res) => res.resume()));
const greets = net.createServer((socket) => socket.end('hi')).listen('./greets', () => T('socket', () => {
  net.connect('./greets').on('data', async () => { greets.close(); await null; fail('socket'); });
}));
`,
  ),
  // No listener: the ones an uncaught error has, and a fatal's.
  store(
    'uncaught',
    `T('timer', () => setTimeout(async () => { await null; fail('x'); }, 1));
`,
    `const at = (name) => console.log(name, als.getStore());
process.on('uncaughtExceptionMonitor', () => at('monitor'));
process.on('uncaughtException', (e, origin) => { at(origin); process.nextTick(at, 'tick'); setTimeout(at, 1, 'timer'); });
`,
  ),
  store(
    'fatal',
    `T('fatal', async () => { await null; fail('x'); });
`,
    `process.on('exit', (code) => console.log('exit', code, als.getStore()));
`,
  ),
  store(
    'of-one-frozen',
    `const frozen = Object.freeze(new Error('frozen'));
T('frozen', async () => { await null; throw frozen; });
const sealed = Object.preventExtensions(new Error('sealed'));
T('sealed', () => Promise.resolve().then(() => { throw sealed; }));
const proxy = new Proxy(new Error('proxy'), { get: (e, k) => k === 'message' ? 'proxy' : undefined, set() { throw new Error('set'); }, defineProperty() { throw new Error('define'); } });
T('proxy', async () => { await null; throw proxy; });
T('null', () => { Promise.reject(null); });
T('undefined', () => { Promise.reject(); });
`,
  ),
  // One error twice in one store, its first rejection handled or not.
  store(
    'of-one-error-twice',
    `const e = new Error('twice');
T('one', async () => { throw e; });
T('one', () => { Promise.reject(e); });
const again = new Error('again');
T('again', async () => {
  try { await (async () => { throw again; })(); } catch {}
  await null;
  throw again;
});
`,
  ),
  // A cached error: whoever catches or drops it here, the next to throw it is told in its own store.
  store(
    'of-one-error-again',
    `const forms = {
  'finally waits': (inner) => async () => { try { await inner(); } finally { await 0; } },
  'finally waits, caught': (inner) => async () => { try { await inner(); } catch (e) { await 0; throw e; } finally { await 0; } },
  'finally returns': (inner) => async () => { try { await inner(); } finally { return; } },
  'finally continues': (inner) => async () => { for (let i = 0; i < 2; i++) try { await inner(); } finally { continue; } },
  'finally fails': (inner) => async () => { try { await inner(); } finally { await inner(); } },
  'pattern': (inner) => async () => { try { await inner(); } catch ({ message }) {} },
  'pattern, thrown again': (inner, e) => async () => { try { await inner(); } catch ({ message }) { await 0; throw e; } },
  'pattern, finally': (inner) => async () => { try { await inner(); } catch ({ message }) { await inner(); } finally { await 0; } },
  'returned, dropped': (inner) => async () => { try { await 0; return inner().catch(() => {}); } finally { await 0; return; } },
  'returned late': (inner) => async () => { await 0; return inner(); },
  'loop over promises': (inner) => async () => { for await (const x of [inner()]); },
  'loop body': (inner, e) => async () => { for await (const x of (async function* () { yield 1; })()) throw e; },
  'loop body waits': (inner) => async () => { for await (const x of (async function* () { try { yield 1; } finally { await 0; } })()) await inner(); },
  'loop closed by a throw': (inner, e) => async () => { for await (const x of (async function* () { try { yield 1; } finally { throw e; } })()) throw e; },
  'thenable': (inner, e) => async () => ({ then(_, reject) { reject(e); } }),
  'thenable, too late': (inner, e) => async () => ({ then(resolve, reject) { resolve(); reject(e); } }),
};
const next = [];
turns.push(() => { for (const fn of next) T('next', fn); });
for (const name in forms) {
  const e = new Error(name), inner = () => T('inner', async () => { throw e; });
  T('outer', forms[name](inner, e));
  next.push(async () => { throw e; });
}
`,
  ),
  // One error that goes several ways: each promise by its name.
  store(
    'of-one-error-many-ways',
    `const cached = new Error('cached'), bad = async (e = cached) => { throw e; };
// Taken from a promise of the program's own class, a thenable, a generator read as a stream.
class P extends Promise {}
T('A', async () => { try { await P.reject(cached); } catch {} });
T('A', () => { require('stream').Readable.from((async function* () { throw cached; })()).on('error', () => {}).resume(); });
let connection;
const db = { then(a, b) { return (connection ??= T('connects', async () => { await null; throw new Error('no db'); })).then(a, b); } };
for (const name of ['A', 'B']) T(name, async () => { try { await db; } catch {} });
let ready;
const init = () => ready ??= (async () => { await null; throw new Error('no db'); })();
turns.push(() => N('lazy C', T('C', async () => { await db; })));
for (const name of ['A', 'B', 'C']) turns.push(() => {
  N('released ' + name, T(name, async () => { try { await init(); } finally { await null; } }));
  if (name !== 'A') N('cached ' + name, T(name, () => bad()));
});
let shared;
const connect = () => shared ??= (async () => { await null; throw new Error('no db'); })();
for (const name of ['A', 'B']) N('shared ' + name, T(name, async () => { await connect(); }));
N('shared C', T('C', async () => { await Promise.resolve().then(connect); }));
// A server that shuts down: one reason, thrown by a function and by the body of a loop.
const down = AbortSignal.abort(new Error('shutdown'));
N('down A', T('A', async () => { down.throwIfAborted(); }));
N('down B', T('B', async () => { for await (const x of [1]) down.throwIfAborted(); }));
// One has failed with it, another passes it on.
const both = new Error('both');
N('fails', T('fails', async () => { await { then() { throw both; } }; }));
N('passes on', T('passes on', async () => { await Promise.resolve(T('inner', async () => { await null; throw both; })).finally(() => {}); }));
// A new error, through a transaction's store.
const passes = (name, fn) => N(name, T(name, async () => { try { await T('inner', fn); } finally { try { await bad(); } catch {} } }));
const lost = () => new Promise((_, reject) => setTimeout(reject, 1, new Error('new')));
passes('query', async () => { await lost(); });
passes('class', async () => { await P.resolve(1).then(() => { throw new Error('new'); }); });
passes('builder', async () => ({ then(a, b) { T('query', lost).then(a, b); } }));
passes('awaited', async () => { await T('query', bad, new Error('new')); });
passes('returned', async () => T('query', bad, new Error('new')));
passes('logged', async () => { await T('query', () => bad(new Error('new')).catch(async (e) => { throw e; })); });
passes('logged, waits', async () => { await T('query', () => bad(new Error('new')).catch(async (e) => { await null; throw e; })); });
passes('logged twice', async () => { const log = async (e) => { await null; throw e; }; await T('query', () => bad(new Error('new'))).catch(log).catch(log); });
passes('all', async () => Promise.all([0, bad(new Error('new'))]));
passes('builder, awaited', async () => { await { then(a, b) { T('query', bad, new Error('new')).then(a, b); } }; });
`,
    NAMED,
  ),
  // What an async function returns after a suspension. Declared: its own rejection has no store.
  store(
    'of-a-returned-promise',
    `const held = () => { let give; const p = new Promise((...both) => { give = both; }); return [p, ...give]; };
const later = (turns, fn) => { let after = Promise.resolve(); while (turns--) after = after.then(() => {}); after.then(() => { fn(); }); };
const reads = (name) => function () { const read = name + ': ' + als.getStore(); if (!seen.includes(read)) seen.push(read); }.bind(null);
const throws = () => { throw new Error('thrown'); };
const returns = {
  given: (p) => async () => { await 0; return p; },
  'finally return': (p) => async () => { try { await 0; return p; } finally { return; } },
  'finally break': (p) => async () => { while (true) try { await 0; return p; } finally { break; } },
  'finally throws': (p) => async () => { try { await 0; return p; } finally { throws(); } },
  'cleanup fails': (p) => async () => { try { try { await 0; return p; } finally { throws(); } } catch {} },
  'iterator fails': (p) => async () => { await 0; try { for (const x of { [Symbol.iterator]: () => ({ next: () => ({ value: 1 }), return: throws }) }) return p; } catch {} },
  'disposer fails': (p) => async () => { await 0; try { using it = { [Symbol.dispose]: throws }; return p; } catch {} },
  'finally throws, returned': (p, one = 1) => async () => { try { try { await 0; return p; } finally { throws(); } } catch { return one; } },
};
// Asked by others in every job around the function's end, and long after it. From callbacks made before any run: they have no frame.
for (const name in returns) for (let turns = 0; turns < 8; turns++) for (const other of [undefined, 'other']) setImmediate(() => {
  const p = Promise.resolve(), ask = () => { p.then(reads(name + ' asked by ' + other), () => {}); };
  later(turns, other ? () => T(other, ask) : ask);
  T('function', returns[name](p)).catch(() => {});
});
// One whose own \`then\` the engine calls: nothing of it is left for whom asks next.
const own = Object.assign(Promise.resolve(), { then(resolve) { resolve(); } });
turns.push(() => {
  T('function', async () => { await 0; return own; });
  later(8, () => { delete own.then; own.then(reads('own then'), reads('own then')); });
});
const kept = Promise.resolve();
setTimeout(() => kept.then(reads('finally throws, caught')), 50);
setImmediate(() => T('function', async () => { try { try { await 0; return kept; } finally { throws(); } } catch {} }));
const [asked, , lost] = held(), other = Promise.withResolvers();
N('asked', T('asked', async () => { await 0; return asked; }));
N('other', other.promise);
later(4, () => asked.then(other.resolve, other.reject));
setTimeout(() => lost(new Error('lost')), 5);
const fails = async () => { await null; throw new Error('new'); };
N('cleaned', T('cleaned', async () => { try { await 0; return fails(); } finally { try { await fails(); } catch {} } }));
N('may jump', T('may jump', async () => { while (true) try { await 0; return fails(); } finally { await 0; if (!throws) break; } }));
N('from a loop', T('from a loop', async () => { for await (const x of (async function* () { try { yield 1; } finally { await 0; } })()) return fails(); }));
`,
    NAMED,
  ),
  // A pool that lost its connection: rifty may lose the store of a query passed on by hand.
  store(
    'of-one-error-by-hand',
    `const queue = [], query = () => new Promise((_, reject) => queue.push(reject));
N('A', T('A', async () => { await query(); }));
T('B', async () => { try { await new Promise((resolve, reject) => { query().then(resolve, reject); }); } catch {} });
N('C', T('C', async () => { try { await query(); } catch (e) { for (let i = 0; i < 4; i++) await null; throw e; } }));
setTimeout(() => { const e = new Error('lost'); for (const reject of queue) reject(e); }, 5);
// The same of async functions; the one passed on is caught, or is not.
const by = (error) => { const e = new Error(error), fails = async () => { await null; throw e; }; return [fails, () => new Promise((resolve, reject) => { fails().then(resolve, reject); })]; };
const [first, passed] = by('caught');
N('caught A', T('A', async () => { await first(); }));
T('B', async () => { try { await passed(); } catch {} });
N('caught C', T('C', async () => { await first(); }));
const [second, left] = by('left');
N('left A', T('A', async () => { await second(); }));
N('left B', T('B', async () => { await left(); }));
N('left C', T('C', async () => { await second(); }));
// Three that ask at once: a pool's query, one connection, a function that throws one error.
const passes = (ask) => new Promise((resolve, reject) => { ask().then(resolve, reject); });
const three = (name, ask, wait) => { N(name + ' A', T('A', async () => { await ask(); })); T('B', async () => { try { await ask(); } catch {} }); N(name + ' C', T('C', async () => { await wait(ask); })); };
const all = [], gone = new Error('gone');
three('pool', () => new Promise((_, reject) => all.push(reject)), (ask) => ask());
setTimeout(() => { for (const reject of all) reject(gone); }, 5);
// Of a pool's three only one is not caught.
const some = [], asks = () => new Promise((_, reject) => some.push(reject));
N('one of three', T('A', async () => { await asks(); }));
for (const name of ['B', 'C']) T(name, async () => { try { await asks(); } catch {} });
setTimeout(() => { const e = new Error('gone'); for (const reject of some) reject(e); }, 5);
const closed = new Error('closed');
let connection;
three('connection', () => connection ??= (async () => { await 0; throw new Error('refused'); })(), passes);
three('thrown', async () => { await 0; throw closed; }, passes);
// One is caught, then the program's own reject of the same, right after another failed.
T('A', () => { const e = new Error('counted'), fails = async () => { throw e; }, first = fails(); queueMicrotask(() => { first.catch(() => {}); new Promise((_, reject) => reject(e)).catch(() => {}); N('counted', fails()); }); });
// Passed on by hand twice, while the same goes to one that fails and one that catches.
const more = [], waits = () => new Promise((_, reject) => more.push(reject));
N('twice A', T('A', async () => { await waits(); }));
T('B', async () => { try { await waits(); } catch {} });
N('twice C', T('C', async () => { await passes(() => passes(waits)); }));
setTimeout(() => { const e = new Error('gone'); for (const reject of more) reject(e); }, 5);
// Thrown into a generator that waits at a promise it yielded.
const thrown = new Error('thrown'), g = (async function* () { yield Promise.resolve(1); })();
g.next().then(() => {
  N('failed A', T('A', async () => { throw thrown; }));
  queueMicrotask(() => N('failed B', T('B', () => g.throw(thrown))));
});
// One promise that three wait for: one catches, one passes it on.
let single;
const only = () => single ??= (async () => { await 0; throw new Error('only'); })();
T('A', async () => { try { await only(); } catch {} });
N('only B', T('B', async () => { await Promise.resolve().then(only); }));
N('only C', T('C', async () => { await only(); }));
// Each asks a pool that is lost: one drops a query, one passes his on twice.
const last = [], begs = () => new Promise((_, reject) => last.push(reject));
N('dropped A', T('A', async () => { await begs(); }));
T('B', async () => { N('dropped B', begs()); try { await begs(); } catch {} });
T('C', async () => { try { await passes(() => passes(begs)); } catch {} });
setTimeout(() => { const e = new Error('gone'); for (const reject of last) reject(e); }, 5);
const stopped = new Error('stopped'), stop = async () => { throw stopped; };
N('stopped A', T('A', stop));
T('B', async () => Promise.allSettled([T('inner', stop)]));
`,
    NAMED,
  ),
  // The engine tells a promise resolved with itself; what an overruled `return` gave stays unhandled.
  store(
    'of-itself',
    `const p = T('caught', async () => { await 0; return p; });
p.catch((e) => console.log('caught', e.message));
const mine = T('own', async () => { await 0; return mine; });
T('asked', async () => { await 0; await 0; mine.catch(() => console.log('asked by', als.getStore())); });
const q = T('itself', async () => { await 0; return q; });
const after = T('itself', async () => { try { await 0; } finally {} return after; });
after.catch((e) => console.log('after a finally', e.message));
T('outer', async () => { try { return T('overruled', async () => fail('overruled')); } finally { return; } });
const jobs = [];
T('jobs', async () => {
  (async () => Promise.resolve())().then(() => jobs.push('returned'));
  (async () => { await 0; return Promise.resolve(); })().then(() => jobs.push('returned late'));
  for (let i = 0; i < 8; i++) { await 0; jobs.push(i); }
  console.log(jobs.join());
});
`,
  ),
  // A function that returns its own promise, wherever the `return` is, and the job it fails in.
  store('of-itself-overruled', ITSELF),
  file('rejection-itself-without-a-store', `const T = (_, fn) => fn();\n${ITSELF}`),
  // Another run asks for what a function returned, in every job around its end.
  store(
    'of-itself-asked',
    `const forms = {
  plain: (own) => async () => { await 0; return own(); },
  finally: (own) => async () => { await 0; try { return own(); } finally {} },
  loop: (own) => async () => { await 0; for (const x of [1]) return own(); },
  'no then': (_, asked) => async () => { await 0; return asked; },
};
const fails = (name) => () => { throw new Error(name); };
for (const name in forms) for (let turns = 0; turns < 5; turns++) setImmediate(() => {
  const { then } = Promise.prototype, asked = Object.assign(Promise.resolve(), { then: undefined });
  const p = T('A', () => { const p = forms[name](() => p, asked)(); return p; }), own = name === 'no then' ? asked : p;
  T('B', async () => {
    for (let i = 0; i < turns; i++) await 0;
    N(name + turns, then.call(own, fails(name), fails(name)));
    N(name + turns + ' bound', then.call(own, fails(name).bind(null), fails(name).bind(null)));
    if (als.getStore() !== 'B') console.log(name, turns, 'left with', als.getStore());
    await 0;
    if (als.getStore() !== 'B') console.log(name, turns, 'goes on with', als.getStore());
  });
});
`,
    NAMED,
  ),
  // The function ends by a disposer the engine waits for.
  store(
    'after-await-using',
    `const fails = async () => { throw new Error('new'); };
N('returned', T('returned', async () => { await using a = null; return fails(); }));
N('returned late', T('returned late', async () => { await using a = { async [Symbol.asyncDispose]() { await 0; } }; await 0; return fails(); }));
N('thrown', T('thrown', async () => { await using a = null; throw new Error('new'); }));
N('in a block', T('in a block', async () => { { await using a = null; return fails(); } }));
`,
    NAMED,
  ),
  // `await using a = X, b = Y`: disposed of as in Node, with `a` alone where `Y` throws.
  store(
    'after-await-using-several',
    `const fails = async () => { throw new Error('new'); }, said = [];
const d = (name) => ({ async [Symbol.asyncDispose]() { said.push(name); await 0; said.push(name); } });
const Y = () => { throw new Error('Y'); };
N('returned', T('returned', async () => { await using a = d('a'), b = d('b'); return fails(); }));
N('thrown', T('thrown', async () => { await using a = d('a'), b = d('b') // ,
  , /* , */ c = d('c');
  await 0; throw new Error('new'); }));
N('its own', T('its own', async () => { await using a = d('a'), b = Y(), c = d('c'); }));
N('no disposer', T('no disposer', async () => { await using a = d('a'), b = {}; }));
N('waits for another', T('waits for another', async () => { await using a = d('a'), b = d('b'); await T('another', fails); }));
T('goes on', async () => { { await using a = d('a'), b = d('b'); await 0; } said.push(als.getStore()); });
process.on('exit', () => console.log(said.join(' ')));
`,
    NAMED,
  ),
  // The jobs around a returned promise, with a store: as many as the engine's.
  file(
    'rejection-return-in-order',
    `const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage(), log = [];
const forms = {
  plain: (p) => async () => { await 0; return p(); },
  'at once': (p) => async () => p(),
  finally: (p) => async () => { try { await 0; return p(); } finally { log.push('over'); } },
  'finally at once': (p) => async () => { try { return p(); } finally { log.push('over'); } },
  'finally waits': (p) => async () => { try { await 0; return p(); } finally { await 0; log.push('over'); } },
  loop: (p) => async () => { for (const x of [1]) { await 0; return p(); } },
  'loop waits': (p) => async () => { for await (const x of [1]) return p(); },
  using: (p) => async () => { using x = { [Symbol.dispose]() { log.push('over'); } }; await 0; return p(); },
  'await using': (p) => async () => { await using x = { async [Symbol.asyncDispose]() { log.push('over'); } }; await 0; return p(); },
};
const later = (settle) => { queueMicrotask(() => queueMicrotask(() => queueMicrotask(settle))); };
const states = {
  done: () => Promise.resolve(),
  failed: () => Promise.reject(new Error('x')),
  'done later': () => new Promise((resolve) => later(resolve)),
  'failed later': () => new Promise((_, reject) => later(() => reject(new Error('x')))),
  chained: () => Promise.resolve().then(() => {}).then(() => {}),
  called: () => (async () => { await 0; })(),
};
const all = Object.keys(forms).flatMap((form) => Object.keys(states).map((state) => [form, state]));
setImmediate(function next() {
  if (all.length === 0) return;
  const [form, state] = all.shift();
  log.length = 0;
  als.run('before', () => { let p = Promise.resolve(); for (let i = 0; i < 9; i++) p = p.then(() => { log.push(i); }); });
  als.run('function', forms[form](states[state])).then(() => log.push('ok'), () => log.push('failed'));
  als.run('after', async () => { for (let i = 0; i < 9; i++) { await 0; log.push('abcdefghi'[i]); } });
  setImmediate(() => { console.log(form + ', ' + state + ': ' + log.join(' ')); next(); });
});
`,
  ),
  // Told once, then taken; a new error on its way through `new Promise`.
  store(
    'of-one-error-late',
    `const cached = new Error('cached'), bad = async () => { throw cached; };
const first = N('late A', T('A', bad));
turns.push(() => {
  N('late B', T('B', bad));
  queueMicrotask(() => queueMicrotask(() => { first.catch(() => {}); Promise.resolve().then(() => { N('late C', T('C', bad)); }); }));
});
const connect = async () => { await 0; throw new Error('new'); };
const ready = N('ready', T('start', connect));
turns.push(() => N('waits for it', T('request', async () => { await ready; })));
N('resolved with', T('A', async () => { await new Promise((resolve) => resolve(T('span', connect))); }));
N('passed on', T('A', async () => { await new Promise((resolve, reject) => { T('span', connect).then(resolve, reject); }); }));
const jobs = [];
N('job', T('request', async () => { await new Promise((resolve, reject) => jobs.push({ resolve, reject })); }));
T('worker', async () => { await 0; for (const { resolve, reject } of jobs) try { resolve(await connect()); } catch (e) { reject(e); } });
`,
    NAMED,
  ),
  // Declared (compat modules.md): one error object that several requests fail with; one may read the
  // other's store. `of-new-errors`: the same with an error for each failure.
  store(
    'of-one-error-shared',
    sharing('error', '() => new Promise((_, reject) => reject(error))') + UNSEEN,
    NAMED,
  ),
  store(
    'of-new-errors',
    sharing("new Error('new')", "async () => { throw new Error('new'); }"),
    NAMED,
  ),
  // Declared: what a `finally` enters after a `return`. As in Node: the callbacks a program itself gives,
  // in a `catch` of it, the promise of a function that returned that same promise.
  store(
    'of-a-return-after-it',
    `N('entered', T('entered', async () => { try { return Promise.reject(new Error('x')); } finally { als.enterWith('by finally'); } }));
const own = T('own', async () => { await 0; return own; });
T('asks', () => own.catch(() => { own.then(() => {}, () => console.log('asks', als.getStore())); }));
`,
    NAMED,
  ),
  // As well, by functions of the engine's.
  store(
    'of-itself-wrapped',
    `for (let turns = 0; turns < 5; turns++) setImmediate(() => {
  const own = T('A', async () => { await 0; return own; });
  T('B', async () => {
    for (let i = 0; i < turns; i++) await 0;
    const wrapped = new Promise((resolve, reject) => own.then(resolve, reject));
    N('after ' + turns, wrapped.then());
    N('cleaned ' + turns, own.finally(() => { if (als.getStore() !== 'B') console.log(turns, 'cleans with', als.getStore()); }));
    N('all ' + turns, Promise.all([own]));
    if (als.getStore() !== 'B') console.log(turns, 'goes on with', als.getStore());
  });
});
`,
    NAMED,
  ),
  // Declared: the engine waits for S's promise with no call that rifty sees.
  store(
    'where-the-engine-waits',
    `const rejects = () => T('S', async () => { await 0; throw new Error('new'); });
N('fromAsync', T('fromAsync', () => Array.fromAsync([1], rejects)));
N('disposeAsync', T('disposeAsync', () => { const stack = new AsyncDisposableStack(); stack.defer(rejects); return stack.disposeAsync(); }));
`,
    NAMED,
  ),
  // Declared: no insertion fits into `two names` and `head`. Whose a reason is nothing tells from there on.
  store(
    'beside-a-function-left-alone',
    `const fails = async () => { throw new Error('new'); };
N('before', T('before', fails));
// Once \`before\` is told.
process.once('unhandledRejection', () => {
  N('two names', T('two names', async () => {
    function one() {} function one() {}
    await T('inner', fails);
  }));
  N('its reject', T('its reject', () => Promise.reject(new Error('new'))));
  N('head', T('head', async () => { for (await using a = null; ;) break; throw new Error('new'); }));
  N('later', T('later', fails));
});
`,
    NAMED,
  ),
  // One error in two stores: rifty may lose the store, and never tells one of the others.
  store(
    'of-one-error-in-two',
    `const shared = (name) => new Promise((_, reject) => setTimeout(reject, 1, new Error(name)));
const waited = shared('waited');
for (const who of ['one', 'two']) T(who, async () => { await waited; });
const passed = shared('caught by the second');
T('one', async () => { await passed; });
T('two', async () => { try { await passed; } catch (e) { throw e; } });
let kept;
T('one', async () => { try { await shared('kept'); } catch (e) { kept = e; } });
T('two', () => setTimeout(() => new Promise((_, reject) => reject(kept)), 20));
// Handled is one of two that threw it.
const both = new Error('one of two handled');
T('one', async () => { await null; throw both; });
T('two', async () => { await T('inner', async () => { await null; throw both; }); });
let again;
T('one', async () => { throw (again = new Error('again')); }).catch(() => {});
T('two', () => setTimeout(() => new Promise((_, reject) => reject(again)), 20));
`,
  ),
  store(
    'handled-later',
    `const names = new Map();
process.on('unhandledRejection', (e, promise) => names.set(promise, e.message));
process.on('rejectionHandled', (promise) => console.log('handled', names.get(promise)));
const later = {
  reject: T('reject', () => Promise.reject(new Error('reject'))),
  async: T('async', async () => { await null; fail('async'); }),
  then: T('then', () => Promise.resolve().then(() => fail('then'))),
};
setTimeout(() => { for (const name in later) later[name].catch((e) => console.log('caught', e.message)); }, 20);
`,
  ),
  // What only the engine knows: whose \`reject\` the program holds, and a reason that is no object.
  store(
    'of-a-held-reject',
    `T('executor', () => { new Promise((_, reject) => reject(new Error('executor'))); });
T('throws', () => { new Promise(() => fail('throws')); });
let held;
T('made', () => { new Promise((_, reject) => { held = reject; }); });
T('later', () => setTimeout(() => held(new Error('later')), 1));
const w = Promise.withResolvers();
T('withResolvers', () => w.reject(new Error('withResolvers')));
`,
  ),
  store(
    'of-a-thrown-primitive',
    `T('primitive', async () => { await null; throw 'primitive'; });\n`,
  ),
  store(
    'of-parameters',
    `T('default', () => { (async (a = fail('default')) => a)(); });
T('pattern', () => { (async ({ a }) => a)(); });
`,
  ),
  // The program's own text, `arguments`, `new.target` and `this`.
  file(
    'rejection-leaves-the-text',
    `const show = (e) => console.log(e.message, (e.stack ?? '').split('\\n').filter((l) => /main\\.js/.test(l)).map((l) => /main\\.js:\\d+:\\d+/.exec(l)[0]).join(' '));
async function never(a) { if (a) throw new Error('never'); return a; }
async function late(a) { await null; { throw new Error('late'); } }
const arrow = async (a) => a.b.c;
const parens = async (a) => (a, { b: a });
const nested = async () => async () => { throw new Error('nested'); };
const o = { async m() { try { await never(1); } catch (e) { show(e); throw e; } }, async ['c' + 1]() { return super.toString === Object.prototype.toString; }, async *g() { yield this === o; } };
async function empty() {}
async function directive(){'use strict'}
async function strict() { 'use strict'; return this === undefined; }
async function sloppy() { return this === globalThis; }
async function* gen() { yield 1; throw new Error('gen'); }
async function args(a, b = 2) { return [arguments.length, new.target, (() => arguments[0])()]; }
async function mapped(a) { arguments[0] = 'mapped'; return a; }
async function own(e) { var ª = 1; let late = e; return [late, typeof ª]; }
class K { static async s() { return new.target; } async #p() { throw new Error('private'); } p() { return this.#p(); } }
class L extends K { static async s() { return [await super.s(), this === L]; } }
for (const f of [never, late, arrow, parens, nested, o.m, o.c1, o.g, empty, directive, async()=>{"use server";}, strict, sloppy, gen, args, own, K, L.s]) console.log(f.toString(), f.length, f.name, Object.getOwnPropertyNames(f).join());
async function minified(){return(1)}async function waits(e){await 1;return[e]}async function tries(){;try{await 1}catch(e){}finally{};try{await 1}catch({}){}try{await 1}catch{ /* nothing */ }}
for (const f of [minified, waits, tries, async()=>{return(1)}, async()=>{return\`1\`}, async()=>(1), { async m(){return/1/} }.m]) console.log(f.toString());
for (const text of ['async function f(a = await 1) {}', 'async (a = await 1) => a', "async function f(a = 1) { 'use strict'; }", 'async () => { let a; var a; }', 'async function f(a) { let a; }', '(async () => { const f = (a = await 1) => a; })()'])
  try { eval(text); console.log('ran'); } catch (e) { console.log(e.name, e.message); }
process.on('unhandledRejection', show);
(async () => {
  for (const f of [() => never(1), late, () => arrow({}), () => o.m(), async () => (await nested())(), () => new K().p()]) await f().catch(show);
  try { for await (const x of gen()); } catch (e) { show(e); }
  console.log(await strict(), await sloppy(), await args(1), await mapped(1), await own(3), await L.s(), await o.c1(), (await o.g().next()).value, await parens(1));
  late();
  arrow({});
})();
`,
  ),
  // A fatal rejection's report: its place, the line and the stack of a function with nothing around its body.
  report('primitive', "async function f() {\n  await null;\n  throw 'x';\n}\nf();\n"),
  report('primitive-at-once', "const f = async () => { throw 'x'; };\nf();\n"),
  report('object', 'const f = async () => { await null; throw { a: 1 }; };\nf();\n'),
  report('at-once', "async function f(a) {\n  if (a) throw new Error('x');\n}\nf(1);\n"),
  report('expression', 'const f = async (a) => a.b.c;\nf({});\n'),
  report(
    'parameter',
    "const no = () => { throw new Error('x'); };\nasync function f(a = no()) {}\nf();\n",
  ),
  report('pattern', 'async function f({ a }) {}\nf();\n'),
  report(
    'nested',
    `async function a() { await null; throw new TypeError('x', { cause: 1 }); }
async function b() { await a(); }
const c = async () => b();
const d = async () => { try { return await c(); } finally { await null; } };
d();
`,
  ),
  report(
    'generator',
    `async function* gen() { yield 1; await null; throw new Error('x'); }
(async () => {
  for await (const x of gen());
})();
`,
  ),
  report(
    'rethrown',
    `const f = async () => { await null; null.x; };
(async () => {
  try { await f(); } catch (e) {
    e.message += '!';
    throw e;
  }
})();
`,
  ),
  report(
    'method',
    "class K { async #p() { await 0; throw new Error('x'); } p() { return this.#p(); } }\nnew K().p();\n",
  ),
  report(
    'in-a-store',
    `${STORE}  (async function f() { await null; throw new Error('x'); })();\n});\n`,
  ),
  report('in-a-store-primitive', `${STORE}  (async () => { await null; throw 'x'; })();\n});\n`),
  report(
    'in-a-store-then',
    `${STORE}  Promise.resolve().then(() => { throw new Error('x'); });\n});\n`,
  ),
];
