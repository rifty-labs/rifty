import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const { tracingChannel } = require('node:diagnostics_channel');
    const { AsyncLocalStorage } = require('node:async_hooks');
    const store = new AsyncLocalStorage();
    const tc = tracingChannel('rifty:stores');
    const out = [];
    const record = event => m => out.push([event, store.getStore(), m.result, m.error?.message]);
    const handlers = {
      start: record('start'), end: record('end'), error: record('error'),
      asyncStart: record('asyncStart'), asyncEnd: record('asyncEnd'),
    };
    tc.start.bindStore(store, m => m.id);
    tc.asyncStart.bindStore(store, m => 'callback:' + m.id);
    tc.subscribe(handlers);
    const err = new Error('failed');
    const fail = () => { throw err; };
    (async () => {
      const read = () => store.getStore();
      out.push(tc.start.runStores({ id: 'direct' }, read), read());
      out.push(tc.traceSync(read, { id: 'sync' }), read());
      for (const call of [
        () => tc.traceSync(fail, { id: 'throw' }),
        () => tc.tracePromise(fail, { id: 'before-promise' }),
        () => tc.traceCallback(fail, -1, { id: 'before-callback' }, null, read),
      ]) {
        try { call(); } catch (e) { out.push(e === err, read()); }
      }
      const p = Promise.resolve(42);
      const traced = tc.tracePromise(() => p, { id: 'resolve' });
      out.push(traced === p, await traced, read());
      const rejected = tc.tracePromise(() => Promise.reject(err), { id: 'reject' });
      Promise.resolve().then(() => {}).then(() => out.push('second microtask'));
      try {
        await rejected;
      } catch (e) { out.push(e === err, read()); }

      function callback(error, result, extra) {
        out.push([this.tag, read(), error === err, result, extra]);
        return 'inner';
      }
      function schedule(done, receiver) {
        out.push(this.tag, read(), done === callback, done.length);
        return () => done.call(receiver, null, 8, 9);
      }
      const finish = tc.traceCallback(schedule, -2, { id: 'deferred' },
        { tag: 'outer' }, callback, { tag: 'inner' });
      out.push(finish() === undefined, read());
      const r = tc.traceCallback(done => done.call({ tag: 'error' }, err),
        -1, { id: 'inline' }, null, callback);
      out.push(r === undefined, read());
      try { tc.traceCallback(() => 1, 0, {}, null, 123); }
      catch (e) { out.push(e.code, e.message); }

      tc.unsubscribe(handlers);
      tc.start.unbindStore(store);
      const only = tc.traceCallback(fn => fn, -1, { id: 'only' }, null, callback);
      out.push(tc.hasSubscribers, only === callback);
      only.call({ tag: 'only' }, 0, 'ok');
      tc.asyncStart.unbindStore(store);
      out.push(tc.hasSubscribers);
      for (const row of out) console.log(JSON.stringify(row));
    })();
  `,
};

export default c;
