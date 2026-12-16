import { NotImplementedError } from '../errors.ts';

export class AsyncResource {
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
  emitDestroy(): this {
    return this;
  }
  // No async ids (sync-scope ceiling): loud, as Node's `EventEmitterAsyncResource` reads them.
  asyncId(): never {
    throw new NotImplementedError('async_hooks.AsyncResource.asyncId');
  }
  triggerAsyncId(): never {
    throw new NotImplementedError('async_hooks.AsyncResource.triggerAsyncId');
  }
}
