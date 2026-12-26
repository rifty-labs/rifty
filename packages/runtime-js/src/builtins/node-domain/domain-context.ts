import { nodeEventsShared, primordials } from '@riftydev/io';
import {
  type DomainCallbacks,
  type DomainRuns,
  asyncContext,
  asyncLocalStorage,
} from '@riftydev/io/internal';

export interface Domain {
  enter(): void;
  exit(): void;
}

export interface DomainCarrier {
  /** An uncaught error's handlers ran: leaves the domains its run left entered. */
  readonly settle: () => void;
  /** `value`, a promise, belongs to the active domain. */
  readonly own: <T>(value: T) => T;
  /** The domain active where `promise` was rejected. */
  readonly rejectedIn: (promise: unknown) => Domain | null | undefined;
}

type Frame = Map<unknown, unknown>;
type Callback = (...args: unknown[]) => unknown;

/**
 * What `node:domain` takes from `async_hooks` in Node: a callback runs in the domain that was active
 * where it was scheduled (`init`, `before`, `after`). Every scheduler of rifty keeps the frame of the
 * call and puts it back around the callback (ADR-0636), so the frame holds the domain too: the cell's
 * `c` becomes an accessor here, and a program without a domain runs as it did.
 */
export function carryDomains(
  active: () => Domain | null | undefined,
  /** Ends the process: its run leaves as any other. */
  isExit: (error: unknown) => boolean,
  hook: DomainCallbacks,
): DomainCarrier {
  asyncLocalStorage(); // frames from here on
  const AsyncContextFrame = nodeEventsShared('internal/async_context_frame') as unknown as new (
    store: object,
    data: unknown,
  ) => Frame;
  const { ObjectDefineProperty, ObjectGetOwnPropertyDescriptor, ReflectApply } = primordials;
  const NativePromise = primordials.Promise;
  const key = {};
  const domainOf = (frame: Frame | null): Domain | undefined =>
    frame === null ? undefined : (frame.get(key) as Domain | undefined);
  let current = asyncContext.c as Frame | null;
  let copying = false;
  /** Runs under way: a generator resumed inside one is no job of its own. */
  let depth = 0;
  /** Entered by the promise reaction or microtask under way, which ends with a `null` frame. */
  let job: Domain | undefined;
  /** Of the runs an error left: entered until its handlers ran, as in Node. */
  let left: Domain[] = [];

  const settle = (): void => {
    const domains = left;
    left = [];
    for (let i = 0; i < domains.length; i++) (domains[i] as Domain).exit();
  };
  const enter = (domain: Domain | undefined): void => {
    if (left.length > 0) settle(); // the program caught that error
    domain?.enter();
  };
  /** The frame to keep: with the domain of the moment. */
  const read = (): Frame | null => {
    if (copying) return current;
    const domain = active() ?? undefined;
    if (domainOf(current) !== domain) {
      copying = true;
      try {
        current =
          domain === undefined && current?.size === 1 ? null : new AsyncContextFrame(key, domain);
      } finally {
        copying = false;
      }
    }
    return current;
  };

  ObjectDefineProperty(asyncContext, 'c', {
    __proto__: null,
    configurable: true,
    enumerable: true,
    get: read,
    set(frame: Frame | null) {
      if (depth === 0) {
        if (frame === null) {
          const domain = job;
          job = undefined;
          domain?.exit();
        } else if (job === undefined) {
          job = domainOf(frame);
          enter(job);
        }
      }
      current = frame;
    },
  } as PropertyDescriptor);
  const run: DomainRuns['run'] = (frame, fn, self, args) => {
    const found = read();
    // Its own frame again is a callback rifty bound twice.
    const domain = frame === found ? undefined : domainOf(frame as Frame | null);
    enter(domain);
    current = frame as Frame | null;
    depth++;
    let result: unknown;
    try {
      result = ReflectApply(fn as Callback, self, args);
    } catch (error) {
      if (domain !== undefined && !isExit(error)) left.push(domain);
      else domain?.exit();
      throw error;
    } finally {
      depth--;
      current = found;
    }
    domain?.exit();
    return result;
  };
  const put = (frame: object | null): void => {
    current = frame as Frame | null;
  };
  let ids = 0;
  const collected = new primordials.SafeFinalizationRegistry<number>(hook.destroy);
  asyncContext.domains = {
    run,
    put,
    microtask(callback) {
      const frame = read();
      return () => {
        asyncContext.c = frame;
        try {
          callback();
        } finally {
          asyncContext.c = null;
        }
      };
    },
    hook: {
      ...hook,
      on: () => true,
      id: () => ++ids,
      register: (resource, id) => collected.register(resource, id),
    },
  };

  const own = <T>(value: T): T => {
    const domain = active();
    if (
      domain !== null &&
      domain !== undefined &&
      isPromise(value) &&
      ObjectGetOwnPropertyDescriptor(value, 'domain') === undefined
    )
      (primordials.ReflectDefineProperty as typeof Reflect.defineProperty)(value, 'domain', {
        __proto__: null,
        configurable: true,
        enumerable: false,
        value: domain,
        writable: true,
      } as PropertyDescriptor);
    return value;
  };
  const isPromise = (value: unknown): value is object =>
    typeof value === 'object' &&
    value !== null &&
    (primordials.ObjectPrototypeIsPrototypeOf as (proto: object, value: object) => boolean)(
      NativePromise.prototype,
      value,
    );
  /** Of a callback's error: the domain it left active, not the promise's own. */
  const rejections = new primordials.SafeWeakMap<object, { domain: Domain | null | undefined }>();
  // The promises a program can see made. An async function's own is the engine's (compat).
  const owned = (
    holder: object,
    name: string,
    call: (native: Callback, self: unknown, args: unknown[]) => unknown,
  ): void => {
    const descriptor = ObjectGetOwnPropertyDescriptor(holder, name) as PropertyDescriptor;
    const native = descriptor.value as Callback;
    const { [name]: value } = {
      [name](this: unknown, ...args: unknown[]) {
        return own(call(native, this, args));
      },
    };
    ObjectDefineProperty(value as object, 'length', { value: native.length });
    ObjectDefineProperty(holder, name, { ...descriptor, value });
  };
  owned(NativePromise.prototype, 'then', (native, self, [fulfilled, rejected]) => {
    // biome-ignore lint/style/useConst: read by the callbacks, which run later.
    let promise: object;
    const told = (callback: unknown): unknown =>
      typeof callback !== 'function'
        ? callback
        : (value: unknown) => {
            try {
              return (callback as Callback)(value);
            } catch (error) {
              rejections.set(promise, { domain: active() });
              throw error;
            }
          };
    promise = ReflectApply(native, self, [told(fulfilled), told(rejected)]) as object;
    return promise;
  });
  owned(NativePromise, 'reject', ReflectApply);
  owned(NativePromise, 'all', ReflectApply);
  owned(NativePromise, 'any', ReflectApply);
  owned(NativePromise, 'race', ReflectApply);
  const rejectedIn = (promise: unknown): Domain | null | undefined => {
    if (!isPromise(promise)) return undefined;
    const at = rejections.get(promise);
    return at === undefined
      ? (ObjectGetOwnPropertyDescriptor(promise, 'domain')?.value as Domain | undefined)
      : at.domain;
  };
  return { settle, own, rejectedIn };
}
