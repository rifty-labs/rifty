import { NotImplementedError } from '../errors.ts';
import { invalidArgType } from './node-received.ts';

type Callable = (this: unknown, ...args: unknown[]) => unknown;

// V8's error for a call without new uses the inferred name, even if .name is redefined.
export const { AsyncResource } = {
  AsyncResource: class {
    constructor(_type: string) {}
    /**
     * Node's `runInAsyncScope(fn, thisArg, ...args)` calls `fn` with the given
     * receiver/args and returns its result. We don't track async context, but
     * MUST forward thisArg/args/return — raw-body@2.5.x binds its completion
     * callback this way, and dropping the args silently lost the parsed body
     * (`(err, buf)` → `()`).
     */
    runInAsyncScope<T>(fn: (...args: unknown[]) => T, thisArg?: unknown, ...args: unknown[]): T {
      return fn.apply(thisArg, args);
    }
    /** Node's: the caller's receiver unless one is given; `asyncResource` without its DEP0172 warning. */
    bind(fn: Callable, thisArg?: unknown): Callable {
      if (typeof fn !== 'function') throw invalidArgType('"fn" argument', 'of type function', fn);
      const run = (receiver: unknown, args: unknown[]) =>
        this.runInAsyncScope(fn, receiver, ...args);
      const bound: Callable =
        thisArg === undefined
          ? function (...args) {
              return run(this, args);
            }
          : (...args) => run(thisArg, args);
      let asyncResource: unknown = this;
      return Object.defineProperties(bound, {
        length: { configurable: true, enumerable: false, value: fn.length, writable: false },
        asyncResource: {
          configurable: true,
          enumerable: true,
          get: () => asyncResource,
          set: (value: unknown) => {
            asyncResource = value;
          },
        },
      });
    }
    static bind(fn: Callable, type?: string, thisArg?: unknown): Callable {
      return new AsyncResource(type || fn.name || 'bound-anonymous-fn').bind(fn, thisArg);
    }
    // A bare 'this' return type is elided in declarations for a class expression.
    emitDestroy<Self>(this: Self): Self {
      return this;
    }
    // No async ids (sync-scope ceiling): loud, as Node's `EventEmitterAsyncResource` reads them.
    asyncId(): never {
      throw new NotImplementedError('async_hooks.AsyncResource.asyncId');
    }
    triggerAsyncId(): never {
      throw new NotImplementedError('async_hooks.AsyncResource.triggerAsyncId');
    }
  },
};
export type AsyncResource = InstanceType<typeof AsyncResource>;
