/**
 * Node's `internal/{errors,validators,util}` behind each module that throws from them: what a program
 * sees of an error, and `AbortError` one class for all of them. The stack's `Name [CODE]:` header needs a
 * realm of rifty's own (ADR-0581), rifty's `fetch` and web streams a Worker: `isolate-host/tests/stream-core.test.ts` `internal-errors`.
 */
import type { ParityCase } from '../../src/types.ts';

const code = `
    const events = require('node:events');
    const stream = require('node:stream');
    const readline = require('node:readline');
    const web = require('node:stream/web');
    const perf = require('node:perf_hooks');
    const util = require('node:util');
    const zlib = require('node:zlib');
    const url = require('node:url');
    const fs = require('node:fs');
    const shown = (e) => {
      const chain = [];
      for (let p = Object.getPrototypeOf(e); p; p = Object.getPrototypeOf(p)) chain.push(p.constructor.name);
      return JSON.stringify({
        tag: Object.prototype.toString.call(e), name: e.name, code: e.code, message: e.message, chain,
        ctor: e.constructor === globalThis[e.constructor.name], own: Reflect.ownKeys(e).map(String).sort(),
        text: String(e),
        kinds: [Error, TypeError, RangeError].map((K) => e instanceof K),
      });
    };
    const thrown = (label, run) => {
      try { run(); console.log(label, 'no throw'); } catch (e) { console.log(label, shown(e)); }
    };
    class Named {}
    const values = {
      undefined: undefined, null: null, number: 1, minusZero: -0, nan: NaN, bigint: 1n, string: 'text',
      long: 'x'.repeat(200), quote: "it's", symbol: Symbol('s'), bool: true, fn: function named() {},
      arrow: (() => () => {})(), object: { a: 1 }, bare: { __proto__: null, a: 1 }, named: new Named(),
      array: [1, 2], date: new Date(0), regexp: /x/g, map: new Map([[1, 2]]),
    };
    for (const [kind, value] of Object.entries(values)) {
      if (kind !== 'fn' && kind !== 'arrow') {
        thrown('events.on ' + kind, () => new events().on('x', value));
        thrown('stream.finished ' + kind, () => stream.finished(new stream.PassThrough(), {}, value));
        thrown('performance.timerify ' + kind, () => new perf.PerformanceObserver(value));
      }
      thrown('events.setMaxListeners ' + kind, () => new events().setMaxListeners(value));
      if (value !== undefined) {
        thrown('readline historySize ' + kind, () => readline.createInterface({ input: new stream.PassThrough(), historySize: value }).close());
        thrown('ReadableStream strategy ' + kind, () => new web.ReadableStream({}, { highWaterMark: 1, size: value }));
        thrown('parseArgs ' + kind, () => util.parseArgs({ args: value }));
        thrown('Readable.from ' + kind, () => { if (typeof value !== 'string' && kind !== 'array' && kind !== 'map') stream.Readable.from(value); });
      }
      thrown('zlib level ' + kind, () => { if (value !== undefined) zlib.createGzip({ level: value }); });
    }
    thrown('range', () => events.setMaxListeners(-1));
    thrown('separator', () => zlib.createGzip({ chunkSize: 1234567890123 }));
    thrown('unknown option', () => util.parseArgs({ args: ['--nope'], options: {} }));
    thrown('positional', () => util.parseArgs({ args: ['nope'], options: {} }));
    thrown('illegal constructor', () => new perf.PerformanceEntry());
    thrown('invalid this', () => Object.getOwnPropertyDescriptor(web.ReadableStream.prototype, 'locked').get.call({}));
    thrown('closed', () => { const rl = readline.createInterface({ input: new stream.PassThrough() }); rl.close(); rl.question('?', () => {}); });
    thrown('unhandled', () => new events().emit('error', { a: 1 }));
    thrown('method', () => new stream.Readable()._read());

    const why = new Error('why');
    const classes = {};
    const settle = async (label, start) => {
      const ac = new AbortController();
      let e;
      try { const p = start(ac.signal); ac.abort(why); await p; } catch (error) { e = error; }
      console.log(label, shown(e), e.cause === why);
      classes[label] = e.constructor;
    };
    const failure = (s) => new Promise((_, reject) => s.once('error', reject));
    (async () => {
      await settle('events.once', (signal) => events.once(new events(), 'x', { signal }));
      await settle('events.on', async (signal) => { for await (const _ of events.on(new events(), 'x', { signal })); });
      await settle('stream', (signal) => failure(stream.addAbortSignal(signal, new stream.PassThrough())));
      await settle('stream/promises', (signal) => stream.promises.finished(new stream.PassThrough(), { signal }));
      await settle('readline', (signal) => require('node:readline/promises').createInterface({ input: new stream.PassThrough() }).question('?', { signal }));
      await settle('fs/promises', () => fs.promises.readFile('missing', { signal: AbortSignal.abort(why) }));
      const timers = require('node:timers/promises');
      await settle('timers setTimeout', (signal) => timers.setTimeout(1e6, 0, { signal }));
      await settle('timers setImmediate', (signal) => timers.setImmediate(0, { signal }));
      await settle('timers setInterval', (signal) => timers.setInterval(1e6, 0, { signal }).next());
      console.log('one AbortError', new Set(Object.values(classes)).size, Object.values(classes)[0].name);
      const ac = new AbortController();
      ac.abort();
      await fetch('http://127.0.0.1:9/', { signal: ac.signal }).catch((e) => console.log('fetch', e.constructor === DOMException, e.name, e.code, e.message, e === ac.signal.reason));
    })();
`;
const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  nodeCliEval: { sequential: [{ label: 'errors', nodeArgv: ['-e', code] }] },
  expectedPhysicalWorkers: 1,
};

export default c;
