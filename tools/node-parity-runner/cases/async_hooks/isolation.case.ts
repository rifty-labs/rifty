import type { ParityCase } from '../../src/types.ts';

// Code rifty does not rewrite or carry reads no store, never another request's. `probe` is such
// code: jobs of a `then` taken before the first `AsyncLocalStorage`, of an `eval` under another
// name and of a `MessagePort`, started with no store and run between the jobs of every program.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const then = Promise.prototype.then;
    const compile = eval;
    const { AsyncLocalStorage } = require('node:async_hooks');
    const { nextTick } = require('node:process');
    process.on('unhandledRejection', () => {});
    process.removeAllListeners('warning');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore();
    const bad = new Set();
    let where = '';
    let jobs = 0;
    const see = () => { jobs++; const s = g(); if (s !== undefined) bad.add(where + ' saw ' + s); };
    const hop = (n) => { see(); if (n > 0) then.call(Promise.resolve(), () => hop(n - 1)); };
    const loop = compile('(async (see, n) => { while (n--) { await 0; see(); } })');
    const { port1, port2 } = new MessageChannel();
    port2.onmessage = see;
    const probe = () => { hop(60); loop(see, 60); port1.postMessage(0); };
    const tick = () => new Promise((r) => setImmediate(r));
    const fail = () => { throw new Error('x'); };
    const agen = async function* () { try { yield 1; await 1; yield 2; } finally { await 1; } };
    const custom = (n) => ({ [Symbol.asyncIterator]() { return { next: async () => ({ done: n-- === 0, value: 1 }), return: async () => ({}) }; } });
    const res = (body) => ({ [Symbol.asyncDispose]: body ?? (async () => { await 1; }) });
    const programs = {
      'await': async () => { await 1; await 2; },
      'return after await': async () => { await 1; return 5; },
      'return of a promise': async () => { await 1; return Promise.resolve(1); },
      'expression arrow': async () => (await 1, g()),
      'throw after await': async () => { await 1; fail(); },
      'throw in try, finally': async () => { await 1; try { fail(); } finally { g(); } },
      'throw in catch': async () => { try { await Promise.reject(1); } catch { fail(); } },
      'rejected, not caught': async () => { await Promise.reject(1); },
      'sync throw caught, then await': async () => { try { fail(); await 1; } catch {} await 1; await 1; },
      'function beside a var of its name': async function () { var f; function f() {} await 1; fail(); },
      'then': () => Promise.resolve().then(g).then(fail),
      'then to a thenable': () => Promise.resolve().then(() => ({ then(r) { r(); } })),
      'awaited thenable': async () => { await { then(r) { r(); } }; await { then() { fail(); } }; },
      'queueMicrotask': () => { queueMicrotask(g); },
      'nextTick': () => { nextTick(g); },
      'timers': () => { setTimeout(g, 0); setImmediate(g); },
      'async generator': async () => { const it = agen(); await it.next(); await it.next(); await it.return(); },
      'async generator, not awaited': () => { const it = agen(); it.next(); it.next(); it.next(); },
      'async generator throws': async () => { const it = (async function* () { yield 1; await 1; fail(); })(); await it.next(); await it.next(); },
      'yield*': async () => { for await (const _ of (async function* () { yield* agen(); yield* custom(2); })()); },
      'for await': async () => { for await (const _ of agen()); for await (const _ of custom(3)); for await (const _ of [1, Promise.resolve(2)]); },
      'for await, break': async () => { for await (const _ of agen()) break; for await (const _ of custom(3)) break; },
      'for await, throw': async () => { for await (const _ of custom(3)) fail(); },
      'for await after an await': async () => { await 1; for await (const _ of custom(3)) await 1; },
      'await using': async () => { await 1; { await using a = res(), b = res(); await using c = res(); g(); } await 1; },
      'await using to the end': async () => { await 1; await using a = res(); },
      'await using, throw': async () => { await 1; await using a = res(fail); fail(); },
      'await using, the second throws': async () => { await 1; try { await using a = res(), b = fail(); } catch {} { await using a = res(), b = 1; } },
      'await using, a comment between': async () => { await 1; try { await /* a pool */ using a = res(), b = fail(); } catch {} },
      'for of await using': async () => { await 1; for (await using a of [res(), res()]) g(); for await (await using a of [res(), res()]) g(); },
      'for with await using': async () => { await 1; for (await using a = res(), i = null; ;) break; },
      'run': () => S.run('inner', () => { S.run('inner 2', g); }),
      'enterWith': () => { S.enterWith('entered'); },
      'enterWith, async': async () => { S.enterWith('entered'); await 1; S.enterWith('entered'); },
      'import()': async () => { await import('node:fs'); await 1; },
      'eval, Function': async () => { await eval('(async () => { await 1; fail(); })()').catch(g); await new Function('return (async () => { await 1; })()')(); },
    };
    (async () => {
      for (const [name, program] of Object.entries(programs)) {
        where = name;
        for (const order of [0, 1]) {
          // Started from a callback of its own, as a server starts a request.
          setImmediate(() => {
            if (order) probe();
            try { Promise.resolve(S.run('neighbour', program)).catch(() => {}); } catch {}
            probe();
          });
          // In a message handler too. Left out, known different: a job of \`probe\` queued before
          // \`enterWith\` in the same run (compat modules.md \`AsyncLocalStorage\`).
          const c = new MessageChannel();
          c.port2.onmessage = () => { program(); c.port1.close(); if (!name.startsWith('enterWith')) probe(); };
          c.port1.postMessage(0);
          for (let i = 0; i < 4; i++) { await tick(); probe(); }
        }
      }
      port1.close();
      console.log(jobs > 10000, [...bad]);
    })();
  `,
};

export default c;
