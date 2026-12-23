// Each row gets its own process. Natural exit (and every callback before it) is part of the verdict.
const cases: Record<string, string> = {
  'module-global': `
    const timers = require('node:timers');
    out(...['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].map(k => timers[k] === globalThis[k]));
    const h = timers.setTimeout(function (a, b) { out(this === h, a, b); }, 1, 123, 'ok');`,
  'id-lazy': `
    const anchor = setTimeout(() => {}, 1000);
    const id = +anchor + 1;
    const h = setTimeout(() => out('fired'), 5);
    clearTimeout(anchor);
    clearTimeout(id);
    out(+h === id, h._onTimeout === null);`,
  'id-inside': `
    const h = setTimeout(function () {
      const id = +this;
      clearTimeout(id);
      out(this === h, h._onTimeout === null, h._destroyed, h._idleTimeout);
    }, 1);`,
  'id-string': `
    const h = setTimeout(() => out('fired'), 10);
    const id = String(h);
    clearInterval('0' + id);
    out(h._onTimeout === null);
    clearTimeout(id);
    out(h._onTimeout === null, h._destroyed, h._idleTimeout);
    clearTimeout(h);`,
  plain: `
    for (const f of [0, 42, () => {}]) {
      const o = { _onTimeout: f };
      clearInterval(o);
      out(o);
    }`,
  getter: `
    const h = setTimeout(() => {}, 1);
    Object.defineProperty(h, '_onTimeout', { get() { return () => out('still live'); } });
    try { clearTimeout(h); } catch (e) {
      out(e.name, e.message, /\\bclearTimeout\\b/.test(e.stack.split('\\n')[1]));
    }`,
  setter: `
    let stored = () => out('fired'), n = 0;
    const h = setInterval(stored, 5);
    Object.defineProperty(h, '_onTimeout', {
      get() { return stored; }, set(v) { stored = v; n++; clearTimeout(h); }
    });
    clearInterval(h);
    out(n, stored, h._destroyed);`,
  nulled: `
    const h = setInterval(() => out('fired'), 1);
    h._onTimeout = null;
    clearTimeout(h);
    out(h._destroyed);
    h._onTimeout = function () { out(this === h); clearInterval(h); };`,
  absent: `
    const h = setInterval(() => out('fired'), 1);
    h._onTimeout = null;
    setTimeout(() => out(h._destroyed, h._idleTimeout, h.hasRef()), 10);`,
  'non-callable': `
    process.once('uncaughtException', e => out(e.name, e.message, h._destroyed));
    const h = setTimeout(() => {}, 1);
    h._onTimeout = 42;`,
  inspect: `
    const { inspect } = require('node:util');
    const h = setInterval(function work() {}, 4242, 'arg');
    const show = () => out(inspect(h).replace(/(_idleStart|Symbol\\((?:asyncId|triggerId)\\)): \\d+/g, '$1: #'));
    show();
    h.unref();
    Number(h);
    clearTimeout(h);
    show();`,
  ...Object.fromEntries(
    [
      ['nested', '{ h }', 0],
      ['negative', 'h', -1],
    ].map(([name, value, depth]) => [
      `inspect-depth-${name}`,
      `const { inspect } = require('node:util');
    const h = setTimeout(function job() {}, 1000);
    out(inspect(${value}, { depth: ${depth} }).replace(/(_idleStart|Symbol\\((?:asyncId|triggerId)\\)): \\d+/g, '$1: #'));
    clearTimeout(h);`,
    ]),
  ),
  'throwing-accessor': `
    process.on('uncaughtException', e => out(e.message, h._destroyed, h.hasRef()));
    const h = setTimeout(() => {}, 1);
    Object.defineProperty(h, '_onTimeout', { get() { throw Error('getter'); } });`,
  'failed-rearm': `
    process.on('uncaughtException', e => out(e.name, h._destroyed, h.hasRef()));
    const h = setInterval(() => { h._repeat = Symbol(); }, 1);`,
  'refresh-coercion': `
    let n = 0;
    const h = setTimeout(() => out('fired'), 10);
    h._idleTimeout = { valueOf() { if (++n > 2) throw Error('third'); return 5; } };
    h.refresh();
    out(n);`,
  'same-delay': `
    let n = 0;
    const h = setInterval(() => {
      out(++n);
      if (n === 1) {
        const until = Date.now() + 35;
        while (Date.now() < until) {}
        setTimeout(() => clearInterval(h), 20);
      }
    }, 20);`,
  'clamped-order': `
    setTimeout(() => out('one'), 1);
    setTimeout(() => out('zero'), 0);
    setTimeout(() => out('refresh'), 0).refresh();
    setTimeout(() => out('omitted'));`,
  proxy: `
    const h = setTimeout(() => out('unexpected'), 15);
    const p = new Proxy(h, {});
    out(p.unref() === p, p.ref() === p, p.refresh() === p, +p === +h);
    clearTimeout(p);
    out(h._destroyed, h._idleTimeout);
    const i = setInterval(() => out('unexpected'), 15);
    new Proxy(i, {})[Symbol.dispose]();
    out(i._destroyed);`,
  'inspect-console': `
    const { inspect, format } = require('node:util');
    const a = setTimeout(async function work() {}, 1000);
    const b = setTimeout(() => {}, 1000, 'other-arg');
    const text = inspect(a);
    out(format(a) === text, !inspect({ a }).includes('other-arg'));
    for (const key of Reflect.ownKeys(a)) {
      if (key === '_idleStart' || /^Symbol\\((asyncId|triggerId)\\)$/.test(String(key)))
        Object.defineProperty(a, key, { enumerable: false });
    }
    console.log(a);
    clearTimeout(a);
    clearTimeout(b);`,
  'inspect-primordials': `
    const { inspect } = require('node:util');
    const h = setTimeout(() => {}, 1000);
    const expected = inspect(h);
    const ownKeys = Reflect.ownKeys, iterator = Array.prototype[Symbol.iterator];
    let actual;
    try {
      Reflect.ownKeys = () => [];
      Array.prototype[Symbol.iterator] = function* () {};
      actual = inspect(h);
    } finally {
      Reflect.ownKeys = ownKeys;
      Array.prototype[Symbol.iterator] = iterator;
    }
    out(actual === expected);
    clearTimeout(h);`,
  shape: `
    const h = setTimeout(() => {}, 1000);
    const proto = Object.getPrototypeOf(h);
    out(h.constructor.name, h instanceof h.constructor, Reflect.ownKeys(h).map(String));
    out(Reflect.ownKeys(proto).map(String), Object.keys(proto), Reflect.ownKeys(h.constructor).map(String));
    const other = { _onTimeout() {} };
    out(h.close.call(other) === other, other);
    clearTimeout(h);`,
  validate: `
    for (const f of [setTimeout, setInterval]) {
      for (const args of [[5, 1n], [5, 1], [undefined]]) {
        try { f(...args); } catch (e) { out(e.name, e.code, e.message); }
      }
    }`,
  'refresh-number': `
    const original = Number;
    const h = setTimeout(() => out('fired'), 5);
    try { globalThis.Number = () => 0; h.refresh(); } finally { globalThis.Number = original; }
    setTimeout(() => out('end'), 20);`,
  constructor: `
    const h = setTimeout(() => {}, 1000);
    const t = new h.constructor(() => out('fired'), 5, undefined, false, false);
    out(h.constructor.length, t.hasRef(), t._idleTimeout, t._idleStart, t._idleNext === t);
    t.ref().refresh();
    clearTimeout(h);`,
  'constructor-ref': `
    const h = setTimeout(() => {}, 1000);
    const Ctor = h.constructor;
    clearTimeout(h);
    const t = new Ctor(() => out('unexpected'), 10, undefined, false, 1);
    t.refresh().ref();
    clearTimeout(t);
    out(t._destroyed);`,
  'destroyed-flag': `
    const a = setTimeout(() => out('fired'), 5);
    a._destroyed = true;
    const b = setTimeout(() => out('refreshed'), 10);
    b._destroyed = true;
    b.refresh();
    const c = setTimeout(() => out('unexpected'), 15);
    clearTimeout(c);
    c.unref();
    c._destroyed = false;
    out(c.ref().hasRef());`,
  'reentrant-refresh': `
    const h = setTimeout(() => out('fired'), 8);
    let start = h._idleStart, once = true;
    Object.defineProperty(h, '_idleStart', {
      get() { return start; },
      set(value) {
        start = value;
        if (once) { once = false; h.refresh(); }
      }
    });
    h.refresh();`,
  'borrowed-clear': `
    for (const key of ['close', Symbol.dispose]) {
      const h = setTimeout(() => out('unexpected'), 20);
      const id = +h;
      out(h[key].call(id) === id, h._destroyed);
    }`,
  'host-number': `
    const h = setTimeout(() => out('unexpected'), 100);
    try {
      Number.prototype.unref = Number.prototype.ref = () => { throw Error('numeric host'); };
      h.unref().refresh().ref();
    } finally {
      delete Number.prototype.unref;
      delete Number.prototype.ref;
      clearTimeout(h);
    }
    out(h.hasRef());`,
  'inspect-overrides': `
    const inspect = require('node:util').inspect, key = Symbol.for('nodejs.util.inspect.custom');
    const fn = () => {};
    Object.setPrototypeOf(fn, Object.create(null));
    const h = setTimeout(fn, 100);
    const other = setTimeout(() => {}, 100);
    other.constructor = null;
    out(typeof inspect(h));
    h[key] = null;
    out(typeof inspect(h));
    h[key] = () => ({ ok: 1 });
    out(inspect(h));
    h[key] = () => ({ h });
    out(inspect(h));
    clearTimeout(h);
    clearTimeout(other);`,
  pending: `
    let stamp;
    setTimeout(() => {
      stamp = Date.now();
      out(h.refresh() === h, h.hasRef());
    }, 18);
    const h = setTimeout(() => out('fired', Date.now() - stamp >= 32), 40);`,
  repeated: `
    let calls = 0;
    const h = setTimeout(function (a) { out(++calls, this === h, a); }, 3, 'arg');
    const id = +h;
    for (let i = 0; i < 500; i++) if (h.refresh() !== h) throw Error('receiver');
    out(+h === id, h.hasRef());`,
  inside: `
    let n = 0;
    const h = setTimeout(function () {
      out(++n, this === h, h._destroyed);
      if (n === 1) out(h.refresh() === h, +h === id);
    }, 5);
    const id = +h;`,
  fired: `
    let n = 0;
    const h = setTimeout(() => {
      out(++n, h._destroyed);
      if (n === 1) queueMicrotask(() => {
        out(h._destroyed, h.hasRef(), h.refresh() === h, h._destroyed);
        const next = +h;
        out(id !== next);
        clearTimeout(id);
        clearTimeout(next);
        out(h._onTimeout === null);
      });
    }, 8);
    const id = +h;`,
  'fired-first-coercion': `
    let n = 0;
    const h = setTimeout(() => {
      out(++n);
      if (n === 1) queueMicrotask(() => {
        h.refresh();
        clearTimeout(+h);
        out(h._onTimeout === null, h._idleTimeout);
      });
    }, 5);`,
  threw: `
    process.once('uncaughtException', e => out(e.message, h._destroyed, h.refresh() === h));
    let n = 0;
    const h = setTimeout(() => { if (++n === 1) throw Error('first'); out(n); }, 10);`,
  interval: `
    let stamp, n = 0;
    setTimeout(() => { stamp = Date.now(); out(h.refresh() === h); }, 18);
    const h = setInterval(function () {
      out(++n, this === h, Date.now() - stamp >= 32);
      if (n === 1) h.refresh();
      if (n === 2) clearTimeout(h);
    }, 40);`,
  'interval-after-nan': `
    let n = 0, first;
    const h = setInterval(() => {
      if (++n === 1) first = Date.now();
      if (n === 3) { clearInterval(h); out(h._repeat, Date.now() - first >= 55); }
    }, 30);
    h._idleTimeout = NaN;
    h.refresh();`,
  unref: `
    const h = setTimeout(() => out('fired'), 1000).unref();
    out(h.hasRef(), h.refresh() === h, h.hasRef());`,
  'ref-again': `
    const h = setInterval(() => { out(h.hasRef()); clearInterval(h); }, 10);
    out(h.unref().refresh().hasRef(), h.ref().ref() === h);`,
  'unref-fired': `
    const h = setTimeout(() => {
      out('fired');
      queueMicrotask(() => {
        h._idleTimeout = 1000;
        out(h.unref().refresh() === h, h.hasRef(), h._destroyed);
      });
    }, 2);`,
  ...Object.fromEntries(
    ['clearTimeout(h)', 'h.close()', 'h[Symbol.dispose]()'].map((op, i) => [
      ['cleared', 'close', 'dispose'][i],
      `const h = setTimeout(() => out('fired'), 5);
    out(${op} === h, h._destroyed, h._onTimeout, h._idleTimeout);
    out(h.refresh() === h, h.unref().ref().hasRef(), h._destroyed);`,
    ]),
  ),
};

export const timeoutPrograms = Object.entries(cases).map(([name, source]) => ({
  name: `timeout-state-${name}`,
  code: `const out = (...args) => process.stdout.write(JSON.stringify(args) + '\\n');\n${source}\n`,
}));
