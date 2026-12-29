/**
 * Nobody holds the signal but the API it was given to, and the garbage is collected before it is due:
 * each still ends on time, as in Node. Forced GC: `--expose-gc` in Chromium, V8's flag in Node.
 */
export const abortSignalTimeoutUnheld = `let collect = globalThis.gc;
if (typeof collect !== 'function') {
  require('v8').setFlagsFromString('--expose_gc');
  collect = require('vm').runInNewContext('gc');
}
const http = require('http');
const events = require('events');
const { PassThrough, Readable } = require('stream');
const stream = require('stream/promises');
const timers = require('timers/promises');
const DUE = 5000;
const due = () => AbortSignal.timeout(DUE);
const never = () => new ReadableStream({ pull: () => new Promise(() => {}) });
const server = http.createServer((q, s) => {
  if (q.url === '/body') { s.writeHead(200); s.write('x'); }
}).listen(0, async () => {
  const url = 'http://localhost:' + server.address().port + '/';
  const target = new EventTarget();
  const uses = {
    fetch: (signal) => fetch(url, { signal }),
    body: async (signal) => (await fetch(url + 'body', { signal })).text(),
    pipeTo: (signal) => never().pipeTo(new WritableStream(), { signal }),
    pipeThrough: (signal) => never().pipeThrough(new TransformStream(), { signal }).getReader().read(),
    once: (signal) => events.once(new events(), 'x', { signal }),
    onceTarget: (signal) => events.once(target, 'y', { signal }),
    on: (signal) => events.on(new events(), 'x', { signal }).next(),
    timers: (signal) => timers.setTimeout(1e6, 0, { signal }),
    interval: (signal) => timers.setInterval(1e6, 0, { signal }).next(),
    httpGet: (signal) => events.once(http.get(url, { signal }), 'response'),
    finished: (signal) => stream.finished(new PassThrough(), { signal }),
    pipeline: (signal) => stream.pipeline(new PassThrough(), new PassThrough(), { signal }),
    readable: (signal) => events.once(new Readable({ read() {}, signal }), 'end'),
    question: (signal) => require('readline/promises').createInterface({ input: new PassThrough() }).question('', { signal }),
    addAbortListener: (signal) => new Promise((_, reject) => events.addAbortListener(signal, () => reject(signal.reason))),
  };
  const forms = {
    alone: due,
    any: () => AbortSignal.any([due()]),
    nested: () => AbortSignal.any([AbortSignal.any([due(), new AbortController().signal])]),
  };
  const heard = [];
  const ends = Object.entries(forms).flatMap(([form, make]) => {
    target.addEventListener('x', () => heard.push(form), { signal: make() });
    return Object.entries(uses).map(async ([name, use]) => {
      const error = await use(make()).catch((e) => e);
      return [form, name, error?.name, error?.cause?.name].join(' ');
    });
  });
  const last = due();
  // One nobody was given is gone before the rest are due.
  let gone = false;
  const registry = new FinalizationRegistry(() => { gone = true; });
  (() => registry.register(due(), 0))();
  while (!gone && !last.aborted) { await timers.setTimeout(20); collect(); }
  console.log('collected before ' + !last.aborted);
  for (const end of await Promise.all(ends)) console.log(end);
  target.dispatchEvent(new Event('x'));
  // Node may keep these: it holds the signal of a listener weakly.
  console.log('listening on', heard.join());
  process.exit();
});
`;
