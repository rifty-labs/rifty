/**
 * An `EventTarget` reached through a `Proxy` or an heir object: Node keeps its listeners under
 * symbols, which both reach; the browser's own methods refuse them (`Illegal invocation`).
 * `@whatwg-node/server` (graphql-yoga) hands every request such a signal.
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
  const at = (event) =>
    ['target', 'srcElement', 'currentTarget'].map((key) => event[key] === target).join() +
    ' ' + event.composedPath().map((step) => step === target);
  const listener = function (event) {
    seen.push([this === target, at(event), event.eventPhase].join(' '));
  };
  target.addEventListener('x', listener);
  target.addEventListener('x', listener);
  target.addEventListener('x', { handleEvent: at }, { once: true });
  target.addEventListener('x', () => seen.push('once'), { once: true });
  target.addEventListener('x', (event) => event.preventDefault(), { passive: false });
  const event = new Event('x', { cancelable: true });
  const results = [target.dispatchEvent(event), at(event), target.dispatchEvent(event)];
  target.removeEventListener('x', listener);
  results.push(target.dispatchEvent(new Event('x')));
  console.log(name, seen, results);
}
{
  const target = new Target();
  const proxy = new Proxy(target, {});
  const calls = [];
  const other = new EventTarget();
  other.addEventListener('x', (event) => calls.push(event.target === other, event.currentTarget === other));
  target.addEventListener('x', (event) => calls.push(event.target === proxy ? 'by proxy' : 'by target'));
  const event = new Event('x');
  proxy.dispatchEvent(event);
  other.dispatchEvent(event);
  target.dispatchEvent(event);
  proxy.addEventListener('again', (event) => {
    try {
      proxy.dispatchEvent(event);
    } catch (error) {
      calls.push('recursion ' + (error instanceof Error), event.currentTarget === proxy);
    }
  });
  proxy.dispatchEvent(new Event('again'));
  proxy.addEventListener('own', function () {
    calls.push(this === proxy);
  });
  target.dispatchEvent(new Event('own'));
  console.log(calls);
}
{
  // The event stays the program's: no key of it is read, added or replaced.
  class Own extends Event {
    currentTarget = 'field';
    get target() {
      return 'getter';
    }
    get eventPhase() {
      throw new Error('phase read');
    }
    composedPath() {
      return ['method'];
    }
  }
  const target = new Target();
  const proxy = new Proxy(target, {});
  const calls = [];
  const listener = function (event) {
    calls.push(this === proxy, event.target === proxy);
  };
  // The browser's events have their own isTrusted.
  const names = (event) => Object.getOwnPropertyNames(event).filter((name) => name !== 'isTrusted').join();
  target.addEventListener('x', listener);
  for (const to of [target, proxy]) {
    const own = new Own('x');
    calls.push(to.dispatchEvent(own), own.target, own.currentTarget, own.composedPath()[0]);
    calls.push(names(own));
    const plain = new Event('x');
    to.dispatchEvent(plain);
    calls.push(names(plain));
  }
  calls.push(proxy.dispatchEvent(Object.seal(new Event('x'))));
  const event = new Event('x');
  proxy.dispatchEvent(event);
  try {
    EventTarget.prototype.dispatchEvent.call({}, event);
  } catch (error) {
    calls.push(error.name, event.target === proxy);
  }
  // What answers each key with one more Proxy ends too, taken or refused.
  const mock = () => new Proxy(function () {}, { get: () => mock() });
  const deep = (of) =>
    new Proxy(of, {
      get: (from, key) => (Object(from[key]) === from[key] ? deep(from[key]) : from[key]),
    });
  for (const to of [mock(), deep({ bus: new Target() }).bus]) {
    try {
      EventTarget.prototype.dispatchEvent.call(to, event);
    } catch {}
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
  // Options are read once.
  const [first, second] = [new AbortController(), new AbortController()];
  let reads = 0;
  target.addEventListener('y', heard('another signal'), {
    get signal() {
      return ++reads === 1 ? first.signal : second.signal;
    },
  });
  first.abort();
  target.dispatchEvent(new Event('y'));
  console.log(calls, reads);
}
{
  const calls = [];
  const { port1, port2 } = new MessageChannel();
  const proxy = new Proxy(port1, {
    get: (port, key) => (typeof port[key] === 'function' ? port[key] : Reflect.get(port, key)),
  });
  const listener = function (event) {
    calls.push(this === proxy, event.target === proxy);
  };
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
  for (const signals of [undefined, {}, [{}], [new Proxy({}, {})]]) {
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
