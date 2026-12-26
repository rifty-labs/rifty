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
