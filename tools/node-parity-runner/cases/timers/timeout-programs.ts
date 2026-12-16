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
