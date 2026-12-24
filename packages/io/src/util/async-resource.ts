/**
 * Node v24.16.0's `AsyncResource` and `AsyncLocalStorage` (`events/generated/`: `lib/async_hooks.js`,
 * `lib/internal/async_local_storage/async_context_frame.js`) over the realm's frame cell.
 */
import { NotImplementedError } from '../errors.ts';
import { nodeEventsShared } from '../events/bindings.ts';
import { activateAsyncContext } from './async-context.ts';

type AnyFunction = (...args: never[]) => unknown;

export interface AsyncResourceInstance {
  runInAsyncScope<T>(fn: (...args: never[]) => T, thisArg?: unknown, ...args: unknown[]): T;
  bind(fn: AnyFunction, thisArg?: unknown): (...args: unknown[]) => unknown;
  emitDestroy(): this;
  asyncId(): number;
  triggerAsyncId(): number;
}
export interface AsyncResourceConstructor {
  new (
    type: string,
    options?: number | { triggerAsyncId?: number; requireManualDestroy?: boolean },
  ): AsyncResourceInstance;
  bind(fn: AnyFunction, type?: string, thisArg?: unknown): (...args: unknown[]) => unknown;
  readonly prototype: AsyncResourceInstance;
}

/** Another local name than the class's: a bundler would rename Node's (`event-emitter.ts`). */
const NodeAsyncResource = /* @__PURE__ */ loadAsyncResource();
function loadAsyncResource(): AsyncResourceConstructor {
  const { AsyncResource } = nodeEventsShared('async_hooks') as {
    AsyncResource: AsyncResourceConstructor;
  };
  // rifty numbers no async resource (backlog runtime-js/async-hooks-silent-stubs).
  const { asyncId, triggerAsyncId } = {
    asyncId(): never {
      throw new NotImplementedError('async_hooks.AsyncResource.asyncId');
    },
    triggerAsyncId(): never {
      throw new NotImplementedError('async_hooks.AsyncResource.triggerAsyncId');
    },
  };
  Object.defineProperty(AsyncResource.prototype, 'asyncId', { value: asyncId });
  Object.defineProperty(AsyncResource.prototype, 'triggerAsyncId', { value: triggerAsyncId });
  return AsyncResource;
}
type NodeAsyncResource = AsyncResourceInstance;
export { NodeAsyncResource as AsyncResource };

export interface AsyncLocalStorageInstance<T> {
  readonly name: string;
  getStore(): T | undefined;
  run<R, A extends unknown[]>(store: T, fn: (...args: A) => R, ...args: A): R;
  exit<R, A extends unknown[]>(fn: (...args: A) => R, ...args: A): R;
  enterWith(store: T): void;
  disable(): void;
}
export interface AsyncLocalStorageConstructor {
  new <T>(options?: { name?: string; defaultValue?: T }): AsyncLocalStorageInstance<T>;
  bind(fn: AnyFunction): (...args: unknown[]) => unknown;
  snapshot(): <R, A extends unknown[]>(fn: (...args: A) => R, ...args: A) => R;
}
/** Read of `async_hooks.AsyncLocalStorage`: from here the realm keeps frames (`activateAsyncContext`). */
export function asyncLocalStorage(): AsyncLocalStorageConstructor {
  activateAsyncContext();
  // Read as Node's `lib/async_hooks.js` getter does: it switches the frame class on.
  if (!(nodeEventsShared('internal/async_context_frame') as { enabled?: boolean }).enabled)
    throw new Error('node-events: no async context frame');
  return nodeEventsShared(
    'internal/async_local_storage/async_context_frame',
  ) as unknown as AsyncLocalStorageConstructor;
}
