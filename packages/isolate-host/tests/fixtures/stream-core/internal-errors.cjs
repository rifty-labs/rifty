// Each module that throws from Node's `internal/{errors,validators,util}`: the error's stack header
// and the guest frame below it, `AbortError`'s class. No `stream/web` and `perf_hooks` rows: this
// realm's are not Node's sources (parity `errors/internal-errors-one-copy` has them).
const events = require('node:events');
const stream = require('node:stream');
const fs = require('node:fs');
const readline = require('node:readline');
const util = require('node:util');
const zlib = require('node:zlib');
const { setTimeout: sleep } = require('node:timers/promises');

const shown = (e) => {
  const at = e.stack.indexOf('\n    at ');
  return JSON.stringify([
    at < 0 ? e.stack : e.stack.slice(0, at),
    /^ {4}at guest \(/m.test(e.stack),
    e.name,
    e.code,
    e.constructor.name,
    Object.keys(e),
  ]);
};
const thrown = (label, f) => {
  try {
    f();
    console.log(label, 'no throw');
  } catch (e) {
    console.log(label, shown(e));
  }
};
const input = () => new stream.PassThrough();
thrown('events', function guest() {
  new events().on('x', 1);
});
thrown('events range', function guest() {
  events.setMaxListeners(-1);
});
thrown('stream', function guest() {
  stream.finished(input(), {}, 1);
});
thrown('stream option', function guest() {
  new stream.Readable({ highWaterMark: -1 });
});
thrown('readline', function guest() {
  readline.createInterface({ input: input(), historySize: -1 });
});
thrown('readline closed', function guest() {
  const rl = readline.createInterface({ input: input() });
  rl.close();
  rl.question('?', () => {});
});
thrown('zlib', function guest() {
  zlib.createGzip({ level: 99 });
});
thrown('parseArgs', function guest() {
  util.parseArgs({ args: ['--nope'], options: {} });
});
// `lazyDOMException`: the realm's class, not what a guest put on `globalThis` before its first throw.
const { DOMException } = globalThis;
globalThis.DOMException = class Guest {};
try {
  require('node:perf_hooks').performance.measure('m', 'missing');
} catch (e) {
  console.log('perf', e.constructor === DOMException, e.name, e.message, e.code);
}
globalThis.DOMException = DOMException;

(async () => {
  const signal = AbortSignal.abort('why');
  const aborts = {
    once: () => events.once(new events(), 'x', { signal }),
    on: () => events.on(new events(), 'x', { signal }).next(),
    addAbortSignal: () =>
      new Promise((_, no) => stream.addAbortSignal(signal, input()).on('error', no)),
    pipeline: () => stream.promises.pipeline(input(), input(), { signal }),
    readFile: () => fs.promises.readFile('main.js', { signal }),
    question: () => readline.promises.createInterface({ input: input() }).question('?', { signal }),
    timers: () => sleep(1, undefined, { signal }),
  };
  let first;
  for (const [label, f] of Object.entries(aborts)) {
    let e;
    try {
      await f();
    } catch (caught) {
      e = caught;
    }
    first ??= e.constructor;
    console.log(
      label,
      JSON.stringify([e.name, e.code, e.message, e.cause, e.stack.split('\n')[0]]),
      e.constructor === first,
      e instanceof first,
    );
  }
  console.log('done');
  process.exit(0);
})();
