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

type Frame = Map<unknown, unknown>;
type Callback = (...args: unknown[]) => unknown;

export interface DomainCarrier {
  /** An uncaught error's handlers ran: leaves the domains its run left entered. */
  readonly settle: () => void;
  /** The program is over: frames carry no domain. */
  readonly drop: () => void;
}

/**
 * What `node:domain` takes from `async_hooks` in Node: a callback runs in the domain that was active
 * where it was scheduled (`init`, `before`, `after`). Every scheduler of rifty keeps the frame of the
 * call and puts it back around the callback (ADR-0636), so the frame holds the domain too: the cell's
 * `c` becomes an accessor here, and a program without a domain runs as it did.
 */
export function carryDomains(
  /** Its `domain` is the active one; a program may assign it. */
  process: { domain?: Domain | null | undefined },
  /** The domains entered. */
  entered: () => readonly Domain[],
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
    const now = process.domain;
    const domain = typeof now?.enter === 'function' ? now : undefined; // else no domain of ours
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
    // Called by a run in a domain, for a frame that has none: not in that one.
    const around: Domain[] = [];
    const { domain: assigned } = process;
    const outside = depth > 0 && domain === undefined && frame !== found;
    if (outside) {
      const stack = entered();
      for (let i = 0; i < stack.length; i++) around[i] = stack[i] as Domain;
      while (stack.length > 0) (stack[0] as Domain).exit();
      process.domain = null;
    }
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
    // Not after a throw: it goes to the process.
    for (let i = 0; i < around.length; i++) (around[i] as Domain).enter();
    if (outside) process.domain = assigned;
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

  return {
    settle,
    drop() {
      asyncContext.domains = undefined;
      ObjectDefineProperty(asyncContext, 'c', {
        __proto__: null,
        configurable: true,
        enumerable: true,
        value: null,
        writable: true,
      } as PropertyDescriptor);
    },
  };
}
