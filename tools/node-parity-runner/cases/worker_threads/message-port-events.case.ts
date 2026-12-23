import type { ParityCase } from '../../src/types.ts';

/** `MessagePort#on`/`once`/`off`: the value, not the event; a port whose last listener left holds
 * its messages for the next one. */
export default {
  setup: { files: { 'idle.cjs': '' } },
  code: `
    new (require('node:worker_threads').Worker)('./idle.cjs');
    const { MessageChannel } = require('node:worker_threads');
    const turn = () => new Promise((done) => setTimeout(done, 60));
    (async () => {
      const { port1: a, port2: b } = new MessageChannel();
      const seen = [];
      const log = (what) => { console.log(what, JSON.stringify(seen.splice(0))); };
      const f = function (value) { seen.push(['f', value, this === a, arguments.length]); };
      const g = (value) => seen.push(['g', value]);
      console.log(a.on('message', g) === a, a.once('message', f) === a, a.off('message', () => {}) === a);
      a.on('message', g);
      a.addEventListener('message', (event) => seen.push(['event', event.data]));
      b.postMessage(1);
      b.postMessage(2);
      await turn();
      log('once');
      a.once('message', f);
      a.removeListener('message', f);
      b.postMessage(3);
      await turn();
      log('removed');
      const c = new MessageChannel();
      const until2 = (value) => { seen.push(value); if (value === 2) c.port1.off('message', until2); };
      c.port1.addListener('message', until2);
      for (let i = 1; i < 5; i++) c.port2.postMessage(i);
      await turn();
      log('off in a listener');
      c.port2.postMessage(5);
      await turn();
      c.port1.on('message', (value) => seen.push(['next', value]));
      seen.push('sync');
      await turn();
      log('held');
      try { a.on('message', 1); } catch (e) { console.log(e.code, e.message); }
      console.log(['on', 'once', 'off', 'addListener', 'removeListener'].map((name) => a[name].length));
      a.close();
      c.port1.close();
    })();
  `,
  kind: 'worker-env',
  expectedPhysicalWorkers: 1,
} satisfies ParityCase;
