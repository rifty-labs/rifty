import { primordials } from '../primordials/node-primordials.ts';

/**
 * The realm's async context frame: rifty's stand-in for V8's continuation-preserved embedder data.
 * `c` is the current frame (`null`: none). Guest code compiled by the module loader saves and
 * restores it around every suspension through the helpers below
 * (`module-loader/async-context-rewrite.ts`).
 *
 * Between jobs `c` is `null`: whatever sets it in a job of its own clears it when that job ends, so
 * code nothing carries a frame for reads no store, never the one of the job before it.
 */
export interface AsyncContextCell {
  c: object | null;
  /** Set by the first `AsyncLocalStorage`: until then every frame is `null`. */
  active: boolean;
  /** The state of a function resumed now: 0, or `undefined` inside an async generator's `next()`. */
  n: 0 | undefined;
  /** What rewritten code uses; a class's instance holds its value under `ª`. */
  readonly s: typeof State;
  readonly g: typeof GeneratorState;
  readonly w: typeof Operand;
  readonly a: typeof Resumed;
  readonly i: typeof iterate;
  /** `PromisePrototypeThen` of Node's own modules (`tools/publishing/async-context.mjs`). */
  readonly t: typeof carriedThen;
  /** `eval` text rewritten (the module loader's). */
  e: new (
    text: unknown,
  ) => { ª: unknown };
}

// What rewritten code calls runs beside intrinsics the guest replaced, and on engines without
// `Symbol.dispose` (`check:es-floor`).
const {
  Promise: NativePromise,
  ReflectApply: apply,
  SymbolDispose,
  TypeError: NativeTypeError,
} = primordials;
const SymbolAsyncIterator = primordials.SymbolAsyncIterator as symbol;
const SymbolIterator = primordials.SymbolIterator as symbol;
const defineProperty = primordials.ObjectDefineProperty as typeof Object.defineProperty;
const setPrototypeOf = primordials.ReflectSetPrototypeOf as typeof Reflect.setPrototypeOf;
const getPrototypeOf = primordials.ObjectGetPrototypeOf as typeof Object.getPrototypeOf;
const captureStackTrace = primordials.ErrorCaptureStackTrace as typeof Error.captureStackTrace;
const hasInstance = primordials.FunctionPrototypeSymbolHasInstance as (
  target: unknown,
  value: unknown,
) => boolean;

/**
 * A rewritten function's state, its `ªc`. `f` is `undefined`: running inside a caller's run, whose
 * frame stays as it is. 0: running in a job of its own, so the frame ends with it. Else suspended:
 * the frame to resume with.
 */
class State {
  f: object | null | 0 | undefined = undefined;
  /** A `for await` over the program's own iterator: nothing ends the job after its `next()`. */
  bare = false;
  /** Where the function may go on after a suspension. */
  get r(): unknown {
    return recover(this);
  }
  /** A `for await` body ended. */
  get p(): unknown {
    recover(this);
    return this.bare ? suspend(this) : park(this);
  }
  /** The same, and the engine suspends before it calls the iterator. */
  get q(): unknown {
    recover(this);
    return suspend(this);
  }
  /** The `using` beside an `await using`: disposed right before it, where the function suspends. */
  get k(): object {
    return { [SymbolDispose]: () => this.q };
  }
  /** The function is over, however it ended. */
  get x(): unknown {
    return leave(this);
  }
}

/** The async generator whose first `next()` runs now, until its body takes it. */
let starting: object | undefined;
const generators = new WeakMap<object, State>();
const { get: stateOf, set: keep } = WeakMap.prototype;
/** An async generator's state: `return()` reaches it from outside. */
class GeneratorState extends State {
  constructor() {
    super();
    if (starting === undefined) return;
    apply(keep as Callback, generators, [starting, this]);
    starting = undefined;
  }
}

/** An async generator resumed by `next()` runs in the caller's frame. */
function recover(state: State): void {
  const { f } = state;
  if (f === undefined || f === 0) return;
  if (cell.n === 0) cell.c = f;
  state.f = cell.n;
}

function park(state: State): void {
  state.f = cell.c;
}

/** The function suspends next: a job of its own ends here. */
function suspend(state: State): void {
  const own = state.f === 0;
  park(state);
  if (own) cell.c = null;
}

function leave(state: State): void {
  if (state.f !== undefined && cell.n === 0) cell.c = null;
}

/**
 * An awaited, yielded or returned operand; with a state the function suspends next, so its job ends.
 * The engine calls a non-native thenable's `then` in a job of its own; this hands it one that runs
 * it in the current frame, in the same number of jobs.
 */
class Operand {
  ª: unknown;
  constructor(value: unknown, state?: State) {
    this.ª = cell.active ? inFrame(value) : value;
    if (state !== undefined) suspend(state);
  }
}

/** What an await or a yield gave: the function goes on. */
class Resumed {
  ª: unknown;
  constructor(value: unknown, state: State) {
    this.ª = value;
    recover(state);
  }
}

/**
 * The operand of `for await` and of an async generator's `yield*`: the engine suspends right after
 * each call of its iterator, so the job ends there. `message` is the engine's for this operand.
 */
function iterate(
  value: Record<symbol, unknown>,
  message: string,
  state: State,
  delegate?: 1,
): object {
  if (value === undefined || value === null)
    throw invalid(`Cannot read properties of ${value} (reading 'Symbol(Symbol.asyncIterator)')`);
  let key = SymbolAsyncIterator;
  let method = value[key];
  if (method === undefined || method === null) {
    key = SymbolIterator;
    method = value[key];
  }
  if (typeof method !== 'function') throw invalid(message);
  return {
    [key]() {
      const iterator = apply(method as Callback, value, []) as Record<string, unknown>;
      if (iterator === null || (typeof iterator !== 'object' && typeof iterator !== 'function'))
        return iterator;
      state.bare = !cell.active;
      if (state.bare) {
        park(state);
        return iterator;
      }
      const { next } = iterator;
      if (typeof next !== 'function') return { next };
      let inCaller = state.f === undefined;
      park(state);
      const step = (fn: unknown): unknown =>
        typeof fn !== 'function'
          ? fn
          : (...args: unknown[]) => {
              if (delegate && cell.n === 0) cell.c = state.f as object | null;
              let threw = true;
              try {
                const result = apply(fn as Callback, iterator, args);
                threw = false;
                return result;
              } finally {
                // As `await` after the call would keep it: with what the iterator entered.
                park(state);
                // Thrown in the caller's run: the function never suspended.
                if (inCaller && threw) state.f = undefined;
                else if (cell.n === 0 && !inCaller) cell.c = null;
                inCaller = false;
              }
            };
      return {
        next: step(next),
        get return() {
          return step(iterator.return);
        },
        get throw() {
          return step(iterator.throw);
        },
      };
    },
  };
}

function invalid(text: string): TypeError {
  const error = new NativeTypeError(text);
  captureStackTrace(error, iterate);
  return error;
}

const holder = globalThis as { ª?: AsyncContextCell } & Record<string, unknown>;
if (holder.ª === undefined) {
  const value: AsyncContextCell = {
    c: null,
    active: false,
    n: 0,
    s: State,
    g: GeneratorState,
    w: Operand,
    a: Resumed,
    i: iterate,
    t: carriedThen,
    e: class {
      ª: unknown;
      constructor(text: unknown) {
        this.ª = text;
      }
    },
  };
  // Defined before any program runs: a slot one added that cannot go would cost no-COI its Worker.
  defineProperty(holder, 'ª', { value });
}
export const asyncContext = holder.ª as AsyncContextCell;
const cell = asyncContext;

const isPromise = (value: unknown): value is object => hasInstance(NativePromise, value);

/** The engine's functions replaced here, for `Function.prototype.toString`. */
export const natives = new WeakMap<object, object>();

export function inFrame(value: unknown): unknown {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  let then: unknown;
  try {
    if (isPromise(value) && value.constructor === NativePromise) return value;
    then = (value as { then?: unknown }).then;
  } catch (error) {
    // Read once: the engine's own read reports it.
    return {
      get then() {
        throw error;
      },
    };
  }
  if (typeof then !== 'function') return value;
  const frame = cell.c;
  return {
    then(resolve: unknown, reject: unknown): unknown {
      cell.c = frame;
      try {
        return apply(then as () => unknown, value, [resolve, reject]);
      } finally {
        cell.c = null;
      }
    },
  };
}

const enqueue = globalThis.queueMicrotask;
let ending = false;
const end = (): void => {
  ending = false;
  cell.c = null;
};
/**
 * `run`, `enterWith`: a frame set in a run nothing carries (a message handler, the main program) ends
 * with that run.
 */
export function enterFrame(frame: object | null): void {
  cell.c = frame;
  if (frame === null || ending) return;
  ending = true;
  enqueue(end);
}

type Callback = (...args: unknown[]) => unknown;

export function runInFrame(
  frame: object | null,
  fn: (...args: never[]) => unknown,
  self: unknown,
  args: unknown[],
): unknown {
  const previous = cell.c;
  cell.c = frame;
  try {
    return apply(fn, self, args);
  } finally {
    cell.c = previous;
  }
}

/** `fn` run in the frame current now. */
export function bindFrame<F extends (...args: never[]) => unknown>(fn: F): F {
  const frame = cell.c;
  return function bound(this: unknown, ...args: unknown[]) {
    return runInFrame(frame, fn, this, args);
  } as unknown as F;
}

/** A reaction runs in a job of its own; what it returns is resolved there (`inFrame`). */
function reaction(fn: Callback): Callback {
  const frame = cell.c;
  return (value) => {
    cell.c = frame;
    try {
      return inFrame(fn(value));
    } finally {
      cell.c = null;
    }
  };
}

/** Node's modules hold the engine's `then`: its reactions keep the frame here. */
function carriedThen(then: Callback): Callback {
  return (promise, onFulfilled, onRejected) =>
    then(
      promise,
      cell.active && typeof onFulfilled === 'function'
        ? reaction(onFulfilled as Callback)
        : onFulfilled,
      cell.active && typeof onRejected === 'function'
        ? reaction(onRejected as Callback)
        : onRejected,
    );
}

/** The first `AsyncLocalStorage`: from here promise reactions and generators keep the frame. */
export function activateAsyncContext(): void {
  if (cell.active) return;
  cell.active = true;
  const define = (target: object, name: string, value: object): void => {
    apply(keep as Callback, natives, [value, (target as Record<string, unknown>)[name]]);
    defineProperty(target, name, { __proto__: null, value } as PropertyDescriptor);
  };
  // The program's own `then`, `resolve` and `queueMicrotask`, if it replaced them before.
  const { then } = NativePromise.prototype;
  define(
    NativePromise.prototype,
    'then',
    {
      then(this: Promise<unknown>, onFulfilled: unknown, onRejected: unknown) {
        return apply(then as Callback, this, [
          typeof onFulfilled === 'function' ? reaction(onFulfilled as Callback) : onFulfilled,
          typeof onRejected === 'function' ? reaction(onRejected as Callback) : onRejected,
        ]);
      },
    }.then,
  );
  const { resolve } = NativePromise;
  define(
    NativePromise,
    'resolve',
    {
      resolve(this: unknown, value: unknown) {
        const own = isPromise(value) && value.constructor === this;
        return apply(resolve as Callback, this, [own ? value : inFrame(value)]);
      },
    }.resolve,
  );
  const enqueueOwn = holder.queueMicrotask as (fn: unknown) => void;
  define(
    holder,
    'queueMicrotask',
    {
      queueMicrotask(callback: unknown) {
        enqueueOwn(typeof callback === 'function' ? bindFrame(callback as Callback) : callback);
      },
    }.queueMicrotask,
  );
  const generator = getPrototypeOf(async function* () {}).prototype as Record<string, Callback>;
  // The engine awaits a `return()`'s value where the generator is suspended at a `yield`, and only
  // there within the call: read by a promise's `constructor`, the one step of it a program sees.
  let awaited = false;
  const probe = {
    __proto__: NativePromise.prototype,
    get constructor() {
      awaited = true;
      return NativePromise;
    },
  };
  const returned = (native: Callback, generator: object, value: unknown): unknown => {
    const state = apply(stateOf as Callback, generators, [generator]) as State | undefined;
    if (state === undefined) return apply(native, generator, [value]);
    const promise = apply(resolve as Callback, NativePromise, [inFrame(value)]) as object;
    const prototype = getPrototypeOf(promise);
    setPrototypeOf(promise, probe);
    awaited = false;
    try {
      return apply(native, generator, [promise]);
    } finally {
      // What the body still runs then runs in the caller's frame.
      if (awaited) park(state);
      setPrototypeOf(promise, prototype);
    }
  };
  const carry = (name: 'next' | 'return' | 'throw'): void => {
    const native = generator[name] as Callback;
    define(
      generator,
      name,
      {
        [name](this: unknown, value: unknown) {
          const previous = cell.n;
          const outer = starting;
          cell.n = undefined;
          starting = name === 'next' ? (this as object) : undefined;
          try {
            return name === 'return'
              ? returned(native, this as object, value)
              : apply(native, this, [value]);
          } finally {
            cell.n = previous;
            starting = outer;
          }
        },
      }[name] as Callback,
    );
  };
  carry('next');
  carry('return');
  carry('throw');
}
