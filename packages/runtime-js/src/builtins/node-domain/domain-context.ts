import { nodeEventsShared, primordials } from '@riftydev/io';
import {
  type DomainCallbacks,
  type DomainRuns,
  asyncContext,
  asyncLocalStorage,
  enqueueMicrotask,
} from '@riftydev/io/internal';

export interface Domain {
  enter(): void;
  exit(): void;
}

export interface DomainCarrier {
  /** `process.domain` was written. */
  readonly changed: () => void;
  /** An uncaught error's handlers ran: leaves the domains its run left entered. */
  readonly settle: () => void;
  /** The domain active when the promise was rejected whose rejection is told now. */
  readonly rejectedIn: () => Domain | null | undefined;
}

type Frame = Map<unknown, unknown>;
type Callback = (...args: unknown[]) => unknown;

/** A primitive: the isolate host is given a copy of a reason. */
const MARK = 'rifty: the active node:domain changed';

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
  const { ObjectDefineProperty, ReflectApply } = primordials;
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

  // No program sees a promise rejected, and the engine tells it later, in the order of the rejections.
  // So a rejection of rifty's own stands in that order wherever the active domain changed.
  const marks: { domain: Domain | null | undefined; promise: Promise<unknown> }[] = [];
  /** Of `marks`, the first one not told yet. */
  let next = 0;
  let told: Domain | null | undefined;
  let marked: Domain | null | undefined;
  let ending = false;
  const mark = (): void => {
    const domain = active();
    if (ending || (domain ?? null) === (marked ?? null)) return;
    marked = domain;
    // Held: the isolate host tells no rejection of a promise that was collected.
    marks.push({ domain, promise: new NativePromise((_, reject) => reject(MARK)) });
  };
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
        const domain = job;
        if (frame === null && domain !== undefined) {
          job = undefined;
          // The engine rejects the job's promise after this: still in its domain, as in Node.
          ending = true;
          domain.exit();
          ending = false;
          enqueueMicrotask(mark);
        } else {
          if (frame !== null && domain === undefined) {
            job = domainOf(frame);
            enter(job);
          }
          mark();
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
    mark(); // a job ended right before, whose own mark is still to come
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
    marked(reason) {
      if (reason !== MARK || next === marks.length) return false;
      told = (marks[next++] as (typeof marks)[number]).domain;
      if (next === marks.length) marks.length = next = 0;
      return true;
    },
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

  return { settle, changed: mark, rejectedIn: () => told };
}
