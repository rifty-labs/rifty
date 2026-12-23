/**
 * Importable-but-loud stubs for low-traffic Node builtins. Vite and some
 * transitive deps reach for these at module load time but almost never call
 * into them on the dev path. Every access throws so we notice if one does.
 */
import { NotImplementedError } from '@riftydev/io';
import { AsyncResource } from '@riftydev/io/internal';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { getHeapSpaceStatistics } from './loud-members.ts';
import { getHeapStatistics } from './v8-heap-statistics.ts';

function loudProxy(name: string): Record<string, unknown> {
  return runtimeProxy(
    {},
    {
      get(_target, prop) {
        if (prop === '__esModule') return true;
        if (typeof prop === 'symbol') return undefined;
        if (prop === 'default') return loudProxy(`${name}.default`);
        return () => {
          throw new NotImplementedError(`${name}.${String(prop)}`);
        };
      },
    },
  );
}

export const v8 = {
  getHeapStatistics,
  getHeapSpaceStatistics,
  serialize(_value: unknown): never {
    throw new NotImplementedError('v8.serialize');
  },
  deserialize(_buf: Uint8Array): never {
    throw new NotImplementedError('v8.deserialize');
  },
};

export const async_hooks = {
  createHook(_handlers: unknown): { enable(): void; disable(): void } {
    return { enable() {}, disable() {} };
  },
  executionAsyncId(): number {
    return 0;
  },
  AsyncResource,
  /**
   * Continuation-local storage with **synchronous-scope fidelity**. `run` /
   * `getStore` / `enterWith` / `exit` / `disable` match Node's
   * `AsyncLocalStorage` throughout synchronous execution and the synchronous
   * prefix of an async function (up to its first `await`) — which is what
   * opencode's `LocalContext.{provide,use}` (`util/local-context.ts`) relies on.
   *
   * The store is NOT propagated across async scheduling boundaries: after an
   * `await`/timer/microtask resumes, `getStore()` reflects whatever is on the
   * stack, not the store captured at suspension. Faithful cross-`await`
   * propagation needs native async-context tracking (`async_hooks` enter/exit
   * hooks, or the TC39 `AsyncContext` proposal), which the browser/WASI realm
   * does not expose. Documented partial fidelity, not a fake stub: synchronous
   * use is byte-for-byte Node-correct.
   */
  AsyncLocalStorage: class AsyncLocalStorage<T> {
    #store: T | undefined = undefined;

    getStore(): T | undefined {
      return this.#store;
    }

    run<R>(store: T, callback: (...args: unknown[]) => R, ...args: unknown[]): R {
      const previous = this.#store;
      this.#store = store;
      try {
        return callback(...args);
      } finally {
        this.#store = previous;
      }
    }

    exit<R>(callback: (...args: unknown[]) => R, ...args: unknown[]): R {
      const previous = this.#store;
      this.#store = undefined;
      try {
        return callback(...args);
      } finally {
        this.#store = previous;
      }
    }

    enterWith(store: T): void {
      this.#store = store;
    }

    disable(): void {
      this.#store = undefined;
    }
  },
};
export const repl = loudProxy('repl');
export const punycode = loudProxy('punycode');
export const sys = loudProxy('sys');
export const cluster = loudProxy('cluster');

/** Node's member set, each a `NotImplementedError` at use: named imports link, `new` names the gap. */
function refusedModule(
  id: string,
  functions: readonly string[],
  objects: readonly string[] = [],
): Record<string, unknown> {
  const module: Record<string, unknown> = {};
  for (const key of functions) {
    module[key] = {
      // biome-ignore lint/complexity/useArrowFunction: constructible (`new inspector.Session()`).
      [key]: function () {
        throw new NotImplementedError(`${id}.${key}`);
      },
    }[key];
  }
  for (const key of objects) module[key] = loudProxy(`${id}.${key}`);
  return module;
}

/** Node's module, with Node's `url()` answer when no inspector listens: rifty has none to open. */
const refusedInspector = (id: string) =>
  Object.assign(
    refusedModule(
      id,
      ['open', 'close', 'url', 'waitForDebugger', 'Session'],
      ['console', 'Network', 'NetworkResources', 'DOMStorage'],
    ),
    { url },
  );
function url(): undefined {}
export const inspector = refusedInspector('inspector');
export const inspectorPromises = refusedInspector('inspector/promises');
