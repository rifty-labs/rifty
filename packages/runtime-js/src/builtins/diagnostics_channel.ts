/** Named diagnostics channels and Node's five tracing events. */
import { invalidCallback } from '../internal/node-received.ts';

const reflectApply = Reflect.apply;

type OnMessage = (message: unknown, name: string | symbol) => void;

interface AsyncLocalStorageLike {
  run<R>(store: unknown, callback: (...args: unknown[]) => R, ...args: unknown[]): R;
}

type StoreTransform = (message: unknown) => unknown;

const reportSubscriberError = (err: unknown): void => {
  // Node surfaces a throwing subscriber but keeps delivering to the rest;
  // mirror "surface, do not abort" by logging without breaking the publish loop.
  // eslint-disable-next-line no-console
  console.error(err);
};

/**
 * A named diagnostics channel. Node lazily upgrades an inert "no subscribers"
 * channel to an active one; we use one class whose `publish` is a no-op while
 * the subscriber set is empty — the observable equivalent.
 */
export class Channel {
  readonly name: string | symbol;
  #subscribers: OnMessage[] = [];
  #stores = new Map<AsyncLocalStorageLike, StoreTransform>();

  constructor(name: string | symbol) {
    this.name = name;
  }

  get hasSubscribers(): boolean {
    return this.#subscribers.length > 0 || this.#stores.size > 0;
  }

  subscribe(onMessage: OnMessage): void {
    if (typeof onMessage !== 'function') {
      throw new TypeError('The "onMessage" argument must be of type function.');
    }
    this.#subscribers.push(onMessage);
  }

  unsubscribe(onMessage: OnMessage): boolean {
    const idx = this.#subscribers.indexOf(onMessage);
    if (idx === -1) {
      return false;
    }
    this.#subscribers.splice(idx, 1);
    return true;
  }

  publish(message: unknown): void {
    if (this.#subscribers.length === 0) {
      return;
    }
    // Snapshot: a subscriber that (un)subscribes mid-delivery must not perturb
    // the in-flight loop — matches Node.
    for (const onMessage of this.#subscribers.slice()) {
      try {
        onMessage(message, this.name);
      } catch (err) {
        reportSubscriberError(err);
      }
    }
  }

  bindStore(store: AsyncLocalStorageLike, transform?: StoreTransform): void {
    this.#stores.set(store, transform ?? ((message: unknown) => message));
  }

  unbindStore(store: AsyncLocalStorageLike): boolean {
    return this.#stores.delete(store);
  }

  runStores<R>(
    message: unknown,
    fn: (...args: unknown[]) => R,
    thisArg?: unknown,
    ...args: unknown[]
  ): R {
    if (this.#stores.size === 0) {
      if (this.#subscribers.length) this.publish(message);
      return reflectApply(fn, thisArg, args);
    }

    let run = (): R => {
      this.publish(message);
      return reflectApply(fn, thisArg, args);
    };
    for (const [store, transform] of this.#stores) {
      const inner = run;
      run = (): R => store.run(transform(message), inner);
    }
    return run();
  }
}

const channels = new Map<string | symbol, Channel>();

export function channel(name: string | symbol): Channel {
  const existing = channels.get(name);
  if (existing) {
    return existing;
  }
  const created = new Channel(name);
  channels.set(name, created);
  return created;
}

export function hasSubscribers(name: string | symbol): boolean {
  const existing = channels.get(name);
  return existing ? existing.hasSubscribers : false;
}

export function subscribe(name: string | symbol, onMessage: OnMessage): void {
  channel(name).subscribe(onMessage);
}

export function unsubscribe(name: string | symbol, onMessage: OnMessage): boolean {
  return channel(name).unsubscribe(onMessage);
}

interface TraceContext {
  result?: unknown;
  error?: unknown;
  [key: string]: unknown;
}

interface TracingSubscribers {
  start?: OnMessage;
  end?: OnMessage;
  asyncStart?: OnMessage;
  asyncEnd?: OnMessage;
  error?: OnMessage;
}

const TRACING_EVENTS = ['start', 'end', 'asyncStart', 'asyncEnd', 'error'] as const;
type TracingEvent = (typeof TRACING_EVENTS)[number];

/**
 * Groups the five lifecycle sub-channels for a traced operation plus the
 * `traceSync` / `tracePromise` / `traceCallback` helpers. Sub-channel names
 * follow Node's `tracing:<base>:<event>` convention so external subscribers
 * line up.
 */
export class TracingChannel {
  readonly start: Channel;
  readonly end: Channel;
  readonly asyncStart: Channel;
  readonly asyncEnd: Channel;
  readonly error: Channel;

  constructor(nameOrChannels: string | Partial<Record<TracingEvent, Channel>>) {
    if (typeof nameOrChannels === 'string') {
      this.start = channel(`tracing:${nameOrChannels}:start`);
      this.end = channel(`tracing:${nameOrChannels}:end`);
      this.asyncStart = channel(`tracing:${nameOrChannels}:asyncStart`);
      this.asyncEnd = channel(`tracing:${nameOrChannels}:asyncEnd`);
      this.error = channel(`tracing:${nameOrChannels}:error`);
      return;
    }
    this.start = nameOrChannels.start as Channel;
    this.end = nameOrChannels.end as Channel;
    this.asyncStart = nameOrChannels.asyncStart as Channel;
    this.asyncEnd = nameOrChannels.asyncEnd as Channel;
    this.error = nameOrChannels.error as Channel;
  }

  get hasSubscribers(): boolean {
    return (
      this.start.hasSubscribers ||
      this.end.hasSubscribers ||
      this.asyncStart.hasSubscribers ||
      this.asyncEnd.hasSubscribers ||
      this.error.hasSubscribers
    );
  }

  subscribe(subscribers: TracingSubscribers): void {
    for (const event of TRACING_EVENTS) {
      const onMessage = subscribers[event];
      if (onMessage) {
        this[event].subscribe(onMessage);
      }
    }
  }

  unsubscribe(subscribers: TracingSubscribers): boolean {
    let removedAll = true;
    for (const event of TRACING_EVENTS) {
      const onMessage = subscribers[event];
      if (onMessage && !this[event].unsubscribe(onMessage)) {
        removedAll = false;
      }
    }
    return removedAll;
  }

  traceSync<R>(
    fn: (...args: unknown[]) => R,
    context: TraceContext = {},
    thisArg?: unknown,
    ...args: unknown[]
  ): R {
    if (!this.hasSubscribers) return reflectApply(fn, thisArg, args);

    return this.start.runStores(context, () => {
      try {
        const result = reflectApply(fn, thisArg, args);
        context.result = result;
        return result;
      } catch (err) {
        context.error = err;
        this.error.publish(context);
        throw err;
      } finally {
        this.end.publish(context);
      }
    });
  }

  tracePromise<R>(
    fn: (...args: unknown[]) => Promise<R>,
    context: TraceContext = {},
    thisArg?: unknown,
    ...args: unknown[]
  ): Promise<R> {
    if (!this.hasSubscribers) return reflectApply(fn, thisArg, args);

    // Register settlement handlers inside the start stores so they inherit the frame.
    return this.start.runStores(context, () => {
      try {
        const promise = reflectApply(fn, thisArg, args);
        return Promise.resolve(promise).then(
          (result) => {
            context.result = result;
            this.asyncStart.publish(context);
            this.asyncEnd.publish(context);
            return result;
          },
          (err) => {
            context.error = err;
            this.error.publish(context);
            this.asyncStart.publish(context);
            this.asyncEnd.publish(context);
            return Promise.reject(err);
          },
        );
      } catch (err) {
        context.error = err;
        this.error.publish(context);
        throw err;
      } finally {
        this.end.publish(context);
      }
    });
  }

  traceCallback<R>(
    fn: (...args: unknown[]) => R,
    position = -1,
    context: TraceContext = {},
    thisArg?: unknown,
    ...args: unknown[]
  ): R {
    if (!this.hasSubscribers) return reflectApply(fn, thisArg, args);

    const callback = args.at(position);
    if (typeof callback !== 'function') throw invalidCallback(callback);

    const { start, end, asyncStart, asyncEnd, error } = this;
    args.splice(
      position,
      1,
      function wrappedCallback(this: unknown, err: unknown, result: unknown) {
        if (err) {
          context.error = err;
          error.publish(context);
        } else {
          context.result = result;
        }
        asyncStart.runStores(context, () => {
          try {
            // biome-ignore lint/style/noArguments: Node exposes length 2 and forwards exactly the supplied arguments.
            return reflectApply(callback, this, arguments);
          } finally {
            asyncEnd.publish(context);
          }
        });
      },
    );

    return start.runStores(context, () => {
      try {
        return reflectApply(fn, thisArg, args);
      } catch (err) {
        context.error = err;
        error.publish(context);
        throw err;
      } finally {
        end.publish(context);
      }
    });
  }
}

export function tracingChannel(
  nameOrChannels: string | Partial<Record<TracingEvent, Channel>>,
): TracingChannel {
  return new TracingChannel(nameOrChannels);
}

const diagnosticsChannel = {
  Channel,
  TracingChannel,
  channel,
  hasSubscribers,
  subscribe,
  unsubscribe,
  tracingChannel,
};

export default diagnosticsChannel;
