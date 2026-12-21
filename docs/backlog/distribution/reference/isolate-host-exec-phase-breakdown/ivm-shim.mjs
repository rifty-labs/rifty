// `isolated-vm` as `dist/child.js` sees it in a probed worker (`worker-preload.mjs`): the real
// module (it is frozen: nothing of it can be wrapped in place), its Isolate subclassed, contexts,
// scripts and references behind proxies that pass the real object to every native call. Emits
// one event per step of `run` (child/main.ts), with the isolate's own CPU / wall over each span.
// Instrumented levels also tell the guest probe its level and read its record before capture.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// The worker's own copy, resolved beside `dist/child.js` (argv[1]) from a name the preload's hook
// does not redirect.
const real = createRequire(new URL('./probe-anchor.cjs', pathToFileURL(process.argv[1])))(
  'isolated-vm',
);
const emit = (...a) => globalThis.__probeEmit(...a);
const now = () => Number(process.hrtime.bigint()) / 1e6;
const level = globalThis.__probeLevel;
const ms = (ns) => Number(ns) / 1e6;
const TIMED = new Set(['restoreLayered', 'restore', 'runFile', 'run', 'snapshot', 'status']);
const unwrap = new WeakMap();
const callOf = new WeakMap();
const contextOf = new WeakMap();

const plain = (target, p) => {
  const v = Reflect.get(target, p, target);
  return typeof v === 'function' ? v.bind(target) : v;
};
const proxy = (target, get) => {
  const p = new Proxy(target, { get: (t, key) => get(t, key) ?? plain(t, key) });
  unwrap.set(p, target);
  return p;
};

async function span(iso, ev, fn) {
  const call = callOf.get(iso);
  const cpu0 = iso.isDisposed ? 0n : iso.cpuTime;
  const wall0 = iso.isDisposed ? 0n : iso.wallTime;
  const t0 = now();
  try {
    return await fn();
  } finally {
    const t1 = now();
    const done = !iso.isDisposed;
    emit(call, ev, {
      t0,
      t1,
      ...(done ? { cpu: ms(iso.cpuTime - cpu0), wall: ms(iso.wallTime - wall0) } : {}),
    });
  }
}

function reference(ref, iso, name) {
  return proxy(ref, (t, key) => {
    if (key === 'get')
      return async (k, options) => {
        const t0 = now();
        const value = await t.get(k, options);
        emit(callOf.get(iso), 'get', { t0, t1: now(), k });
        return options?.reference === true ? reference(value, iso, k) : value;
      };
    if (key === 'set')
      return async (...args) => {
        const t0 = now();
        try {
          return await t.set(...args);
        } finally {
          emit(callOf.get(iso), 'set', { t0, t1: now() });
        }
      };
    if (key === 'delete')
      return async (...args) => {
        const t0 = now();
        try {
          return await t.delete(...args);
        } finally {
          emit(callOf.get(iso), 'del', { t0, t1: now() });
        }
      };
    if (key === 'apply' && TIMED.has(name))
      return async (...args) => {
        // The guest probe's record is read before the capture: its own span, not the capture's.
        if (name === 'snapshot' && (level === 'light' || level === 'full')) {
          const t0 = now();
          const context = contextOf.get(iso);
          const record = await context.eval('__rp.dump()', { copy: true });
          emit(callOf.get(iso), 'guest', { t0, t1: now(), record: JSON.parse(record) });
        }
        return span(iso, name, () => t.apply(...args));
      };
    return undefined;
  });
}

class Isolate extends real.Isolate {
  constructor(options) {
    const t0 = now();
    super(options);
    callOf.set(this, globalThis.__probeCall);
    emit(globalThis.__probeCall, 'iso', { t0, t1: now() });
  }
  async createContext(options) {
    const context = await span(this, 'ctx', () => super.createContext(options));
    contextOf.set(this, context);
    if (level !== 'plain') {
      const t0 = now();
      context.global.setSync('__riftyProbeLevel', level);
      emit(callOf.get(this), 'probeClock', { t0, t1: now() });
    }
    return proxy(context, (t, key) => {
      if (key === 'global') return reference(t.global, this, 'jail');
      if (key === 'eval')
        return (...args) => span(this, 'bridgeEval', () => t.eval(...args));
      return undefined;
    });
  }
  async compileScript(code, options) {
    const script = await span(this, 'compile', () => super.compileScript(code, options));
    emit(callOf.get(this), 'cache', {
      produced: options?.produceCachedData === true,
      rejected: script.cachedDataRejected === true,
    });
    return proxy(script, (t, key) =>
      key === 'run'
        ? (context, o) => span(this, 'boot', () => t.run(unwrap.get(context) ?? context, o))
        : undefined,
    );
  }
  dispose() {
    const t0 = now();
    try {
      return super.dispose();
    } finally {
      emit(callOf.get(this), 'dispose', { t0, t1: now() });
    }
  }
}

export default new Proxy(real, { get: (t, key) => (key === 'Isolate' ? Isolate : t[key]) });
