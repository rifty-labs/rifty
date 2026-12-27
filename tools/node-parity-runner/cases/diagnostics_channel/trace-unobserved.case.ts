import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const dc = require('node:diagnostics_channel');
    const { AsyncLocalStorage } = require('node:async_hooks');
    const tc = dc.tracingChannel('rifty:unobserved');
    const out = [];
    const receiver = { base: 10 };
    const cb = (n) => n * 2;
    const promise = Promise.resolve(17);
    const fail = new Error('boom');
    async function probe() {
      const ctx = {};
      function add(x, y) { return this.base + x + y; }
      add.apply = () => 'shadowed';
      out.push(tc.traceSync(add, ctx, receiver, 2, 3));
      out.push(tc.traceCallback(function (fn, n) {
        return [fn === cb, fn(this.base + n)];
      }, 0, ctx, receiver, cb, 5));
      const p = tc.tracePromise(function (n) {
        out.push(this.base + n);
        return promise;
      }, ctx, receiver, 7);
      out.push(p === promise, await p);
      const thenable = { then(resolve) { resolve(19); } };
      out.push(tc.tracePromise(() => thenable, ctx) === thenable);
      const rejected = Promise.reject(fail);
      const q = tc.tracePromise(() => rejected, ctx);
      try { await q; } catch (err) { out.push(q === rejected, err === fail); }
      for (const call of [
        fn => tc.traceSync(fn, ctx),
        fn => tc.tracePromise(fn, ctx),
        fn => tc.traceCallback(fn, -1, ctx),
      ]) {
        try { call(() => { throw fail; }); } catch (err) { out.push(err === fail); }
      }
      out.push(Object.keys(ctx));
    }
    (async () => {
      await probe();
      const store = new AsyncLocalStorage();
      const active = () => [tc.hasSubscribers, tc.start.hasSubscribers, dc.hasSubscribers(tc.start.name)];
      tc.start.bindStore(store, m => m.id);
      const ctx = { id: 'bound' };
      out.push(active(), tc.traceSync(() => store.getStore(), ctx), ctx.result, store.getStore());
      out.push(tc.start.unbindStore(store), active());
      const handlers = { error: m => out.push(m.error === fail) };
      tc.subscribe(handlers);
      try { tc.traceSync(() => { throw fail; }); } catch (err) { out.push(err === fail); }
      out.push(tc.unsubscribe(handlers), active());
      await probe();
      console.log(JSON.stringify(out));
    })();
  `,
};

export default c;
