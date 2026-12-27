/**
 * An `EventTarget` reached through a `Proxy` or an heir object: Node keeps its listeners under
 * symbols, which both reach; the browser's own methods refuse them (`Illegal invocation`).
 * `@whatwg-node/server` (graphql-yoga) hands every request such a signal. What the event and `this`
 * name differs: compat `process.md`.
 */
export const eventTargetThroughProxyProgram = `class Target extends EventTarget {
  #own = 1;
  own() {
    return this.#own;
  }
}
const receivers = {
  itself: new Target(),
  proxy: new Proxy(new Target(), {}),
  'proxy of a proxy': new Proxy(new Proxy(new Target(), {}), {}),
  'proxy of EventTarget': new Proxy(new EventTarget(), {}),
  'proxy that names another class': new Proxy(new Target(), {
    getPrototypeOf: () => AbortSignal.prototype,
  }),
  'proxy that binds': new Proxy(new Target(), {
    get: (target, key) =>
      typeof target[key] === 'function' ? target[key].bind(target) : target[key],
  }),
  'proxy that finds it late': new Proxy({}, {
    get: (found, key) => (found.it ??= new Target())[key],
  }),
  heir: Object.create(new Target()),
  'callable heir': Object.setPrototypeOf(function () {}, new Target()),
};
for (const [name, target] of Object.entries(receivers)) {
  const seen = [];
  const listener = (event) => seen.push(event.type + event.eventPhase);
  target.addEventListener('x', listener);
  target.addEventListener('x', listener);
  target.addEventListener('x', { handleEvent: () => seen.push('object') }, { once: true });
  target.addEventListener('x', (event) => event.preventDefault(), { passive: false });
  const event = new Event('x', { cancelable: true });
  const results = [target.dispatchEvent(event), target.dispatchEvent(event)];
  target.removeEventListener('x', listener);
  results.push(target.dispatchEvent(new Event('x')));
  console.log(name, seen, results);
}
{
  // Both names reach one list.
  const target = new Target();
  const proxy = new Proxy(target, {});
  const calls = [];
  const listener = () => calls.push('heard');
  target.addEventListener('x', listener);
  proxy.dispatchEvent(new Event('x'));
  proxy.removeEventListener('x', listener);
  target.dispatchEvent(new Event('x'));
  proxy.addEventListener('x', listener);
  target.dispatchEvent(new Event('x'));
  // Nothing of the program's own event is read or changed.
  class Own extends Event {
    currentTarget = 'field';
    get target() {
      return 'getter';
    }
  }
  for (const to of [target, proxy]) {
    const own = Object.seal(new Own('x'));
    calls.push(to.dispatchEvent(own), own.target, own.currentTarget);
  }
  // What answers each key with one more Proxy ends too, taken or refused.
  const mock = () => new Proxy(function () {}, { get: () => mock() });
  const deep = (of) =>
    new Proxy(of, {
      get: (from, key) => (Object(from[key]) === from[key] ? deep(from[key]) : from[key]),
    });
  for (const to of [mock(), deep({ bus: new Target() }).bus]) {
    try {
      EventTarget.prototype.dispatchEvent.call(to, new Event('x'));
    } catch {}
  }
  for (const to of [{}, 1]) {
    try {
      EventTarget.prototype.addEventListener.call(to, 'x', listener);
      calls.push('taken');
    } catch (error) {
      calls.push(error.name);
    }
  }
  console.log(calls.join());
}
{
  const calls = [];
  const heard = (name) => () => calls.push(name);
  const target = new Target();
  const controller = new AbortController();
  const signal = new Proxy(controller.signal, {});
  const options = { signal, once: false };
  target.addEventListener('x', heard('until aborted'), options);
  target.addEventListener('x', heard('once'), { signal, once: true });
  target.dispatchEvent(new Event('x'));
  target.dispatchEvent(new Event('x'));
  const { addAbortListener } = require('node:events');
  const removed = heard('removed');
  addAbortListener(controller.signal, removed);
  signal.removeEventListener('abort', removed);
  addAbortListener(controller.signal, heard('abort'));
  controller.abort();
  target.dispatchEvent(new Event('x'));
  const stopped = new Proxy(new AbortController().signal, {});
  stopped.addEventListener('abort', (event) => event.stopImmediatePropagation());
  addAbortListener(stopped, heard('resists the stop'));
  stopped.dispatchEvent(new Event('abort'));
  console.log(calls);
}
// The program's options are read once, and by the time the receiver is known.
for (const [name, target] of Object.entries({ itself: new Target(), proxy: new Proxy(new Target(), {}) })) {
  const calls = [];
  const heard = (what) => () => calls.push(what);
  const [first, second] = [new AbortController(), new AbortController()];
  const reads = {};
  const each = (key, values) => () => values[reads[key]++];
  const once = (key, ...values) => {
    reads[key] = 0;
    const read = each(key, values);
    target.addEventListener(key, heard(key), { get signal() { return read(); } });
  };
  once('another signal', first.signal, second.signal);
  once('undefined first', undefined, AbortSignal.abort());
  once('aborted first', AbortSignal.abort(), undefined);
  first.abort();
  let signal = new AbortController().signal;
  target.addEventListener('capture ends it', heard('capture ends it'), {
    get capture() { signal = AbortSignal.abort(); return false; },
    get signal() { return signal; },
  });
  for (const type of [...Object.keys(reads), 'capture ends it']) target.dispatchEvent(new Event(type));
  for (const to of [target, new Proxy({}, {})]) {
    try {
      EventTarget.prototype.addEventListener.call(to, 'x', () => {}, { get signal() { throw new Error('getter'); } });
    } catch (error) {
      calls.push(error.name);
    }
  }
  console.log(name, calls, reads);
}
{
  const calls = [];
  const { port1, port2 } = new MessageChannel();
  const proxy = new Proxy(port1, {
    get: (port, key) => (typeof port[key] === 'function' ? port[key] : Reflect.get(port, key)),
  });
  const listener = () => calls.push('heard');
  port1.addEventListener('message', listener);
  proxy.dispatchEvent(new Event('message'));
  proxy.removeEventListener('message', listener);
  port1.dispatchEvent(new Event('message'));
  proxy.addEventListener('message', listener);
  port1.dispatchEvent(new Event('message'));
  proxy.removeEventListener('message', listener);
  class Own extends Event {
    currentTarget = 'field';
  }
  port1.addEventListener('message', function () {
    calls.push(this === port1);
  });
  port1.dispatchEvent(new Own('message'));
  proxy.onmessage = () => calls.push('onmessage');
  port1.dispatchEvent(new Event('message'));
  port1.close();
  port2.close();
  console.log(calls);
}
console.log(
  Object.getPrototypeOf(AbortSignal) === EventTarget,
  EventTarget.prototype.constructor === EventTarget,
  new EventTarget() instanceof EventTarget,
  new Target().constructor.name,
  Object.keys(new Target()),
  EventTarget.name,
  EventTarget.length,
);
for (const make of [() => EventTarget(), () => EventTarget.prototype.addEventListener.call({}, 'x', () => {})]) {
  try {
    make();
  } catch (error) {
    console.log(error.name);
  }
}
`;

/** An `AbortSignal` through a `Proxy`, as graphql-yoga hands it to resolvers: whatever reads or takes one. */
export const abortSignalThroughProxyProgram = `const { addAbortListener, once, EventEmitter } = require('node:events');
const { aborted } = require('node:util');
const { addAbortSignal, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: wait } = require('node:timers/promises');
const ways = {
  'a Proxy': (signal) => new Proxy(signal, {}),
  'a Proxy of a Proxy': (signal) => new Proxy(new Proxy(signal, {}), {}),
};
// util.aborted keeps it weakly.
const held = {};
const outcome = (promise) => promise.then((value) => 'value ' + value, (error) => error.name + ' ' + error.cause);
(async () => {
  for (const [name, stand] of Object.entries(ways)) {
    const lines = [];
    const controller = new AbortController();
    const signal = stand(controller.signal);
    lines.push(signal.aborted, signal.reason, signal.throwIfAborted(), signal.onabort);
    const handler = function (event) {
      lines.push(this === controller.signal, event.target === controller.signal);
    };
    signal.onabort = handler;
    lines.push(signal.onabort === handler, controller.signal.onabort === handler);
    addAbortListener(signal, () => lines.push('addAbortListener'));
    const any = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    const waiting = [
      outcome(wait(60_000, 0, { signal })),
      outcome(once(new EventEmitter(), 'x', { signal })),
      outcome(once(addAbortSignal(signal, new Readable({ read() {} })), 'end')),
      outcome(pipeline(new Readable({ read() {} }), async (from) => { for await (const _ of from); }, { signal })),
      outcome(aborted(signal, held)),
    ];
    const request = new Request('http://localhost/', { signal });
    controller.abort('why');
    lines.push(signal.aborted, signal.reason, any.aborted, any.reason);
    lines.push(request.signal.aborted, request.signal.reason);
    try {
      signal.throwIfAborted();
    } catch (error) {
      lines.push('threw ' + error);
    }
    lines.push(...(await Promise.all(waiting)));
    console.log(name + ': ' + lines.join(' | '), held);
  }
  // The list is read once, and no further than its first wrong member.
  let reads = 0;
  const single = AbortSignal.any({
    get [Symbol.iterator]() {
      reads += 1;
      return function* () { if (reads === 1) yield AbortSignal.abort('first'); };
    },
  });
  console.log(reads, single.aborted, single.reason);
  const further = (function* () { yield {}; throw new RangeError('read further'); })();
  const late = Object.defineProperty([{}, 0], 1, { get() { throw new RangeError('read further'); } });
  for (const signals of [undefined, {}, [{}], [new Proxy({}, {})], '', 'ab', 1, further, late]) {
    try {
      AbortSignal.any(signals);
      console.log('taken');
    } catch (error) {
      console.log(error.name);
    }
  }
})();
`;

export const abortSignalByPrototypeProgram = `const { addAbortListener, once, EventEmitter } = require('node:events');
const { aborted } = require('node:util');
const { addAbortSignal, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: wait } = require('node:timers/promises');
// graphql-yoga's request.signal: an EventTarget that gives itself out for an AbortSignal.
class Lazy extends EventTarget {
  aborted = false;
  native() { return (this.controller ??= new AbortController()); }
  abort(reason) {
    this.aborted = true;
    this.why = reason;
    this.dispatchEvent(new Event('abort'));
    this.controller?.abort(reason);
  }
  get reason() { return this.why; }
}
const lazy = () => {
  const own = new Lazy();
  const signal = new Proxy(own, {
    get(target, key, receiver) {
      if (String(key).includes('kDependantSignals')) return Reflect.get(target.native().signal, key);
      return Reflect.get(target, key, receiver);
    },
    set(target, key, value, receiver) {
      if (String(key).includes('kDependantSignals')) return Reflect.set(target.native().signal, key, value);
      return Reflect.set(target, key, value, receiver);
    },
    getPrototypeOf: () => AbortSignal.prototype,
  });
  return [signal, (reason) => own.abort(reason)];
};
// util.aborted keeps it weakly.
const held = {};
const outcome = (promise) => promise.then((value) => 'value ' + value, (error) => error.name + ' ' + error.cause);
(async () => {
  const [signal, abort] = lazy();
  const lines = [signal instanceof AbortSignal];
  addAbortListener(signal, () => lines.push('addAbortListener'));
  const any = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  any.addEventListener('abort', () => lines.push('any'));
  const target = new EventTarget();
  target.addEventListener('x', () => lines.push('x'), { signal });
  target.dispatchEvent(new Event('x'));
  const waiting = [
    outcome(wait(60_000, 0, { signal })),
    outcome(once(new EventEmitter(), 'x', { signal })),
    outcome(once(addAbortSignal(signal, new Readable({ read() {} })), 'end')),
    outcome(pipeline(new Readable({ read() {} }), async (from) => { for await (const _ of from); }, { signal })),
    outcome(aborted(signal, held)),
  ];
  const request = new Request('http://localhost/', { signal });
  const fetched = fetch('http://127.0.0.1:1/', { signal }).catch((error) => 'fetch ' + error);
  abort('why');
  target.dispatchEvent(new Event('x'));
  lines.push(signal.aborted, signal.reason, any.aborted, any.reason);
  lines.push(request.signal.aborted, request.signal.reason, await fetched);
  lines.push(...(await Promise.all(waiting)));
  console.log(lines.join(' | '), held);
  const done = AbortSignal.any([signal]); console.log(done.aborted, done.reason);
  const bare = Object.create(AbortSignal.prototype);
  for (const signals of [undefined, {}, [{}], [new Proxy({}, {})], [{ aborted: false }], [{ aborted: true, reason: 1 }], [null], [bare], [bare]]) {
    try { const s = AbortSignal.any(signals); console.log('taken', s.aborted, s.reason); } catch (error) { console.log(error.name); }
  }
  for (const signal of [{}, { aborted: false }, null, 1]) {
    try { new EventTarget().addEventListener('x', () => {}, { signal }); console.log('taken'); } catch (error) { console.log(error.name); }
  }
})();
`;
