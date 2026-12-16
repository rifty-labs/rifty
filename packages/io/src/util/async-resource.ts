import { NotImplementedError } from '../errors.ts';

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
