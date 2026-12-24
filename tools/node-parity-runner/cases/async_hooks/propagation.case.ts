import type { ParityCase } from '../../src/types.ts';

// The store reaches every kind of callback and resumption; `leak` runs beside each one in another
// store, so a frame left behind by its job reads `other`.
const c: ParityCase = {
  kind: 'esm',
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  setup: {
    files: { 'b.js': 'await 1; await 2; export const x = 1;', 'data.txt': 'abc' },
  },
  code: `
    import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
    import { EventEmitter, EventEmitterAsyncResource, once } from 'node:events';
    import fs from 'node:fs';
    import fsp from 'node:fs/promises';
    import { nextTick } from 'node:process'; // the runner's global process is its host Node's
    import { Readable, Transform, pipeline } from 'node:stream';
    import timersP from 'node:timers/promises';
    import { promisify } from 'node:util';
    import vm from 'node:vm';
    import zlib from 'node:zlib';
    import crypto from 'node:crypto';
    const file = 'data.txt';
    const S = new AsyncLocalStorage();
    const g = () => S.getStore();
    const leak = () => S.run('other', async () => { for (let i = 0; i < 9; i++) await 0; setTimeout(g, 0); });
    const T = async (name, f) => {
      const p = S.run(name, f);
      leak();
      let r;
      try { r = await p; } catch (e) { r = 'threw ' + e.message; }
      console.log(name + ':', r === name ? 'kept' : r, g());
    };
    const cb = (f) => new Promise((r) => f(() => r(g())));
    await T('await', async () => { await 1; await null; return g(); });
    await T('then', () => Promise.resolve().then(() => g()));
    await T('then on a settled one of another store', () => S.run('x', async () => { await 1; }).then(() => g()));
    await T('catch, finally', async () => { let s; await Promise.reject(1).catch(() => g()).finally(() => { s = g(); }); return s; });
    await T('try/catch', async () => { try { await Promise.reject(1); } catch { return g(); } });
    await T('destructured catch', async () => { try { await Promise.reject({ a: 1 }); } catch ({ a }) { return g(); } });
    await T('try/finally', async () => { let s; try { try { await Promise.reject(1); } finally { s = g(); } } catch {} return s; });
    await T('setTimeout', () => cb((r) => setTimeout(r, 2)));
    await T('setInterval', () => new Promise((r) => { let n = 0; const i = setInterval(() => { if (++n === 3) { clearInterval(i); r(g()); } }, 1); }));
    await T('setImmediate', () => cb((r) => setImmediate(r)));
    await T('nextTick', () => cb((r) => nextTick(r)));
    await T('queueMicrotask', () => cb((r) => queueMicrotask(r)));
    await T('timers/promises', async () => { await timersP.setTimeout(2); return g(); });
    await T('timers/promises setInterval', async () => { for await (const _ of timersP.setInterval(1)) return g(); });
    await T('fs.readFile', () => cb((r) => fs.readFile(file, r)));
    await T('fs.promises', async () => { await fsp.readFile(file); return g(); });
    await T('fs stream data', () => new Promise((r) => fs.createReadStream(file).on('data', () => r(g()))));
    await T('fs stream end', () => new Promise((r) => fs.createReadStream(file).on('end', () => r(g())).resume()));
    await T('for await over a stream', async () => { for await (const _ of fs.createReadStream(file)); return g(); });
    await T('Readable.from', async () => { const a = []; for await (const _ of Readable.from([1, 2])) a.push(g()); return a[1]; });
    await T('pipeline', () => new Promise((r, j) => { let s; pipeline(Readable.from(['a']), new Transform({ transform(c, e, k) { s = g(); k(null, c); } }), async (x) => { for await (const _ of x); }, (e) => e ? j(e) : r(s === g() ? s : [s, g()].join())); }));
    await T('events.once', async () => { const e = new EventEmitter(); setTimeout(() => e.emit('x'), 1); await once(e, 'x'); return g(); });
    await T('EventEmitterAsyncResource', () => { const e = new EventEmitterAsyncResource({ name: 'q' }); return new Promise((r) => { e.on('x', () => r(e.asyncResource instanceof AsyncResource && g())); S.run('other', () => e.emit('x')); }); });
    await T('AsyncResource.bind', () => { const f = AsyncResource.bind(() => g()); return S.run('other', () => f()); });
    await T('AsyncLocalStorage.bind', () => { const f = AsyncLocalStorage.bind(() => g()); return S.run('other', () => f()); });
    await T('AsyncLocalStorage.snapshot', () => { const f = AsyncLocalStorage.snapshot(); return S.run('other', () => f(() => g())); });
    await T('promisify', async () => { await promisify(fs.stat)(file); return g(); });
    await T('zlib', () => cb((r) => zlib.gzip('abc', r)));
    await T('crypto.randomBytes', () => cb((r) => crypto.randomBytes(8, r)));
    await T('import()', async () => { await import('./b.js'); return g(); });
    await T('AsyncFunction', () => new (async () => {}).constructor('g', 'await 1; await null; return g()')(g));
    await T('new Function', () => new Function('g', 'return (async () => { await 1; await null; return g() })()')(g));
    await T('eval', () => eval('(async () => { await 1; await 2; return g() })()'));
    await T('eval of text made at run time', () => eval(['(async () => { await 1; await 2;', 'return g() })()'].join(' ')));
    await T('(0, eval)', () => (0, eval)('(async (g) => { await 1; await 2; return g() })')(g));
    await T('vm.runInThisContext', () => vm.runInThisContext('(async (g) => { await 1; await 2; return g() })')(g));
    await T('vm.Script', () => new vm.Script('(async (g) => { await 1; await 2; return g() })').runInThisContext()(g));
    await T('thenable', async () => { let s; await { then(r) { s = g(); r(); } }; return s; });
    await T('returned thenable', async () => { let s; await (async () => ({ then(r) { s = g(); r(); } }))(); return s; });
    await T('async generator', async () => { const a = []; const it = (async function* () { try { yield g(); await 1; yield g(); } finally { await 1; a.push(g()); } })(); for await (const x of it) a.push(x); return new Set(a).size === 1 && a.length === 3 && a[0]; });
    await T('yield*', async () => { const a = []; for await (const x of (async function* () { yield* (async function* () { yield g(); await 1; yield g(); })(); yield g(); })()) a.push(x); return new Set(a).size === 1 && a.length === 3 && a[0]; });
    await T('await using', async () => { const seen = []; { await using a = { async [Symbol.asyncDispose]() { seen.push(g()); await 1; } }; } seen.push(g()); return seen[0] === seen[1] && seen[0]; });
    await T('for await that throws at once, its caller', async () => {
      const bad = { [Symbol.asyncIterator]() { throw 1 } }, late = { [Symbol.asyncIterator]: () => ({ next() { throw 2 } }) }, none = { [Symbol.asyncIterator]: () => 1 }, seen = [];
      const quiet = async (x) => { try { for await (const _ of x); } catch {} };
      for (const x of [bad, late, none, 1]) { quiet(x); seen.push(g()); }
      return seen.join();
    });
    await T('names of the rewrite', async () => { const ª = 1, ªa = 2, ªw = 3; await 1; return ª + ªa + ªw === 6 && g(); });
    await T('disabled while suspended', async () => { const s = new AsyncLocalStorage(); return s.run(1, async () => { await 1; s.disable(); await 1; return s.getStore() === undefined && g(); }); });
  `,
};

export default c;
