import { primordials } from '../primordials/node-primordials.ts';
import {
  enqueueMicrotask,
  handled,
  isObject,
  isPromise,
  noteRejection,
  rejected,
  told,
} from './async-context-rejections.ts';

export { enqueueMicrotask };

export interface DomainRuns {
  /** `runInFrame` that enters the frame's domain too. */
  readonly run: typeof runInFrame;
  /** `enterFrame`'s: a store changed, the domain did not. */
  readonly put: (frame: object | null) => void;
  /** A `queueMicrotask` callback in the frame of now: a job of its own, over before its error is reported. */
  readonly microtask: (callback: Callback) => Callback;
  /** What `AsyncResource` calls of Node's `internal/async_hooks`. */
  readonly hook: DomainHook;
}
/** The callbacks `lib/domain.js` gave `createHook`. */
export interface DomainCallbacks {
  init(asyncId: number, type: string, triggerAsyncId: number, resource: object): void;
  before(asyncId: number): void;
  after(asyncId: number): void;
  destroy(asyncId: number): void;
}
export interface DomainHook extends DomainCallbacks {
  /** Always `true`: a hook listens. */
  on(): boolean;
  /** `destroy(asyncId)` once `resource` is collected. */
  register(resource: object, asyncId: number): void;
}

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
  /** An eval of the embedder ran: its code lives beside every program after it, so none ends that. */
  evals: boolean;
  /** Once the program made a `node:domain` (`carryDomains`). */
  domains?: DomainRuns;
  /** The frame of the callback that threw last, until the next one or the next job (`runInFrame`). */
  thrown?: object | null;
  /** The last async id given: `AsyncResource`s only. 1 is the main script's. */
  id: number;
  /** The state of a function resumed now: 0, or `undefined` inside an async generator's `next()`. */
  n: 0 | undefined;
  /** What rewritten code uses; a class's instance holds its value under `ª`. */
  readonly s: typeof State;
  readonly g: typeof GeneratorState;
  readonly w: typeof Operand;
  readonly q: typeof Given;
  readonly a: typeof Resumed;
  readonly i: typeof iterate;
  /** What an async function that never suspends threw. */
  readonly o: typeof rejects;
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
const getOwnPropertyDescriptor =
  primordials.ObjectGetOwnPropertyDescriptor as typeof Object.getOwnPropertyDescriptor;
const reflectDefineProperty = primordials.ReflectDefineProperty as typeof Reflect.defineProperty;
const reflectDeleteProperty = primordials.ReflectDeleteProperty as typeof Reflect.deleteProperty;
const setPrototypeOf = primordials.ReflectSetPrototypeOf as typeof Reflect.setPrototypeOf;
const getPrototypeOf = primordials.ObjectGetPrototypeOf as typeof Object.getPrototypeOf;
const captureStackTrace = primordials.ErrorCaptureStackTrace as typeof Error.captureStackTrace;

/**
 * A helper that finds no stack after its operand ran would drop the promise the operand gave. So the
 * operand overflows first, where the program awaits it: V8 checks the stack for a function's whole
 * frame when it is entered, and the call below, never made, needs a frame larger than the helpers'.
 */
const room = (): void => {
  // biome-ignore format: one register an argument.
  if ((cell.n as unknown) === 1) (room as Callback)(0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0);
};

/**
 * A rewritten function's state, its `ªc`. `f` is `undefined`: running inside a caller's run, whose
 * frame stays as it is. 0: running in a job of its own, so the frame ends with it. Else suspended:
 * the frame to resume with.
 */
class State {
  f: object | null | 0 | undefined = undefined;
  /** What it awaits, until that is fulfilled or its reason was seen. `null`: it was, and is thrown on. */
  v: unknown = undefined;
  /** The promise it returns, while nothing overruled that. */
  q: object | undefined = undefined;
  /** Where the function may go on after a suspension. */
  get r(): unknown {
    return recover(this);
  }
  /** A `for await` body ended: the engine may suspend before it calls the iterator. */
  get p(): unknown {
    recover(this);
    return suspend(this);
  }
  /** The `using` beside an `await using`: disposed right before it, where the function suspends. */
  get k(): object {
    return { [SymbolDispose]: () => this.p };
  }
  /** A `for await` gave a value, or is over. */
  get b(): unknown {
    this.v = undefined;
    return recover(this);
  }
  /** `catch` of a `try` that may suspend: the function goes on, with what it caught. */
  d(reason: unknown): void {
    recover(this);
    if (cell.active && this.v) handled(reason, this.v);
    this.v = undefined;
    this.q = undefined;
  }
  /** A `finally` begins: it may overrule a `return`. */
  get u(): object | undefined {
    recover(this);
    const { q } = this;
    this.q = undefined;
    return q;
  }
  /** It ended by itself: the `return` stands. */
  z(q: object | undefined): void {
    this.q = q;
  }
  /** A `try` that may suspend, or a `for await` body, threw: told before the function goes on. */
  t(reason: unknown): unknown {
    this.d(reason);
    this.v = null;
    return reason;
  }
  /** The function throws: its promise is rejected in this frame. */
  o(reason: unknown): unknown {
    this.d(reason);
    return rejects(reason);
  }
  /** The function is over, however it ended. */
  get x(): unknown {
    return leave(this);
  }
}

/**
 * An async generator's state. As in V8, one suspended at a `yield` holds no frame: whoever resumes it
 * gives one. Its methods run the body at once, in the caller's frame, or have the engine await first
 * (`given`), or wait behind the calls before them, where the generator's own frame goes on (`queued`).
 * Resumed by anything else the body reads no store, never the last caller's.
 */
class GeneratorState extends State {
  /** Suspended at a `yield` of its own, not at an `await`. */
  yields = false;
  given = false;
  queued = 0;
  constructor() {
    super();
    taken(this);
  }
}
/** The async generator whose method runs now, until its body takes the call. */
let calling: object | undefined;
const generators = new primordials.SafeWeakMap<object, GeneratorState>();
function taken(state: State): void {
  if (calling === undefined) return;
  generators.set(calling, state as GeneratorState);
  calling = undefined;
}
/** Resumed at a `yield` in a job of its own. */
function resumedBy(state: GeneratorState): void {
  if (!state.given && state.queued === 0) state.f = null;
  else if (!state.given) state.queued--;
  state.given = false;
}

function yielded(state: GeneratorState, value: unknown): void {
  state.yields = true;
  // Rejected, it resumes the body as a call nobody saw would. This reaction runs before the engine's.
  if (cell.active && isPromise(value) && value.constructor === NativePromise)
    primordials.PromisePrototypeThen(value, undefined, () => {
      state.given = true;
      state.v = value;
    });
}

function recover(state: State): void {
  if (state.f === undefined || state.f === 0) return;
  if (cell.n === 0) {
    if ((state as GeneratorState).yields) resumedBy(state as GeneratorState);
    cell.c = state.f;
  } else taken(state); // a generator, in its caller's frame
  (state as GeneratorState).yields = false;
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
  if (state.q !== undefined) returns(state.q, cell.c);
  if (state.f !== undefined && cell.n === 0) cell.c = null;
}

/**
 * An awaited or yielded operand: the function suspends next, so its job ends.
 * The engine calls a non-native thenable's `then` in a job of its own; this hands it one that runs
 * it in the current frame, in the same number of jobs.
 */
class Operand {
  ª: unknown;
  constructor(value: unknown, state: State, yields?: 1) {
    this.ª = cell.active ? inFrame(value, undefined, true) : value;
    // A `yield` may be thrown at by whoever resumes it: told by its own reaction.
    state.v = yields ? undefined : value;
    suspend(state);
    if (yields) yielded(state as GeneratorState, this.ª);
  }
}

/**
 * What an async function returns: a native promise too, the engine calls its `then` in a job. With
 * `state` it has suspended: this may be its own promise, which the engine tells, so it gets it as it
 * is. A class apart: one for both and V8 inlines neither.
 */
class Given {
  ª: unknown;
  constructor(value: unknown, state?: State) {
    if (!cell.active) this.ª = value;
    else if (!isPromise(value) || getPrototypeOf(value) !== NativePromise.prototype)
      this.ª = inFrame(value);
    else if (state === undefined) this.ª = rejecting(value, cell.c);
    else {
      this.ª = value;
      state.q = value;
    }
  }
}
const rejecting = (promise: object, frame: object | null): object => ({
  then(resolve: unknown, reject: Callback): unknown {
    cell.c = frame;
    try {
      return (promise as { then: Callback }).then(resolve, (reason: unknown) =>
        reject(rejects(reason)),
      );
    } finally {
      cell.c = null;
    }
  },
});

/** What an await or a yield gave: the function goes on. */
class Resumed {
  ª: unknown;
  constructor(value: unknown, state: State) {
    this.ª = value;
    state.v = undefined;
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
  if (!cell.active) {
    park(state);
    return value; // no frame of rifty's in the stack of a program without a store
  }
  return {
    [key]() {
      const iterator = apply(method as Callback, value, []) as Record<string, unknown>;
      if (iterator === null || (typeof iterator !== 'object' && typeof iterator !== 'function'))
        return iterator;
      const { next } = iterator;
      if (typeof next !== 'function') return { next };
      let inCaller = state.f === undefined;
      let first = true;
      park(state);
      /** `result` is what the engine awaits next. */
      const awaits = (result: unknown, given: boolean): unknown => {
        let awaited = result;
        let handed = result;
        if (key === SymbolIterator && isObject(result)) {
          // Read once, as the engine does.
          const { done, value: item } = result as IteratorResult<unknown>;
          awaited = item;
          handed = { done, value: item };
        }
        if (given || state.v !== null) state.v = awaited;
        // Closed by a body that threw: the engine takes this one's rejection and tells nobody.
        else if (isPromise(awaited))
          primordials.PromisePrototypeThen(awaited, undefined, (reason) =>
            handled(reason, awaited),
          );
        return handed;
      };
      const step = (fn: unknown): unknown =>
        typeof fn !== 'function'
          ? fn
          : (...args: unknown[]) => {
              if (cell.n !== 0) {
                if (delegate) taken(state);
              } else if (!first) {
                if (delegate && fn === next) resumedBy(state as GeneratorState);
                cell.c = state.f as object | null;
              } // the first call runs on in the run that made it, whose frame it is
              first = false;
              let threw = true;
              try {
                const result = apply(fn as Callback, iterator, args);
                threw = false;
                return awaits(result, fn === next);
              } finally {
                // As `await` after the call would keep it: with what the iterator entered.
                park(state);
                // Thrown in the caller's run: the function never suspended.
                if (inCaller && threw) state.f = undefined;
                else if (cell.n === 0 && !inCaller) cell.c = null;
                inCaller = false;
              }
            };
      // Where the iterator has no such method the engine goes on without a call.
      const read = (name: 'return' | 'throw'): unknown => {
        if (delegate && cell.n === 0) resumedBy(state as GeneratorState);
        else if (delegate) {
          taken(state);
          park(state);
        }
        return step(iterator[name]);
      };
      return {
        next: step(next),
        get return() {
          return read('return');
        },
        get throw() {
          return read('throw');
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

/** Defined in a bundle that rewrites text and runs none, the isolate host's codec: its realm is its consumer's. */
declare const RIFTY_REWRITES_ONLY: true | undefined;
const holder = (typeof RIFTY_REWRITES_ONLY === 'undefined' ? globalThis : { __proto__: null }) as {
  ª?: AsyncContextCell;
} & Record<string, unknown>;
if (holder.ª === undefined) {
  const value = {
    // Read before the operand runs. Not getters of its own: V8 would no longer fold its other reads.
    __proto__: {
      get w() {
        room();
        return Operand;
      },
      get q() {
        room();
        return Given;
      },
      get i() {
        room();
        return iterate;
      },
    },
    c: null,
    active: false,
    evals: false,
    id: 1,
    n: 0,
    s: State,
    g: GeneratorState,
    a: Resumed,
    o: rejects,
    t: carriedThen,
    e: class {
      ª: unknown;
      constructor(text: unknown) {
        this.ª = text;
      }
    },
  } satisfies Omit<AsyncContextCell, 'w' | 'q' | 'i'> & {
    __proto__: object;
  } as unknown as AsyncContextCell;
  // Defined before any program runs: a slot one added that cannot go would cost no-COI its Worker.
  defineProperty(holder, 'ª', { value });
}
export const asyncContext = holder.ª as AsyncContextCell;
const cell = asyncContext;

/** `at`: the frame, which its giver may still take back. `awaited`: no promise is rejected with it. */
export function inFrame(value: unknown, at?: { f: object | null }, awaited = false): unknown {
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
  return framed(value, then as Callback, at ?? { f: cell.c }, awaited);
}

/** Of its own: `inFrame` is inlined at every `await`. */
function framed(value: object, then: Callback, frame: { f: object | null }, awaited: boolean) {
  return {
    then(resolve: Callback, reject: Callback): unknown {
      cell.c = frame.f;
      let open = true;
      const settles = (settle: Callback, note: Callback) => (result: unknown) => {
        if (open && !awaited) note(result);
        open = false;
        settle(result);
      };
      try {
        return apply(then, value, [settles(resolve, () => {}), settles(reject, rejects)]);
      } catch (error) {
        throw open && !awaited ? rejects(error) : error;
      } finally {
        cell.c = null;
      }
    },
  };
}

// The engine compiles a helper at its first call, which takes 40 KB of stack: not in a deep recursion.
const warm = (): void => {
  const state = new GeneratorState();
  new cell.w({}, state, 1);
  new cell.q({});
  new Resumed(0, state);
  // No array: the program may have replaced its iterator by the second time.
  const own = { [SymbolIterator]: () => ({ next: () => undefined }) };
  const walked = cell.i(own, '', state) as Record<symbol, () => { next: () => unknown }>;
  const { next } = (walked[SymbolIterator] as () => { next: () => unknown })();
  next();
  new Resumed([state.r, state.p, state.k, state.x], state);
};
warm();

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
  if (cell.domains) cell.domains.put(frame);
  else cell.c = frame;
  if (frame === null || ending) return;
  ending = true;
  enqueueMicrotask(end);
}

type Callback = (...args: unknown[]) => unknown;

/** `called`: from code that may catch the throw, as Node's `runInAsyncScope`: its caller's, not told here. */
export function runInFrame(
  frame: object | null,
  fn: (...args: never[]) => unknown,
  self: unknown,
  args: unknown[],
  called = false,
): unknown {
  if (cell.domains) return cell.domains.run(frame, fn, self, args);
  const previous = cell.c;
  cell.c = frame;
  cell.thrown = undefined;
  let returned = false;
  try {
    const result = apply(fn, self, args);
    returned = true;
    return result;
  } finally {
    // No `catch`: the browser would tell the error of the line that throws it again.
    // The innermost is the program's, those around it rifty's.
    if (!returned && !called && cell.thrown === undefined) {
      cell.thrown = cell.c;
      enqueueMicrotask(forget);
    }
    cell.c = previous;
  }
}

const forget = (): void => {
  cell.thrown = undefined;
};

/** `run` tells an uncaught error, in the frame of the callback that threw it, as in Node. */
export function runReport<T>(run: () => T): T {
  const frame = cell.thrown;
  return frame === undefined ? run() : (runInFrame(frame, run, undefined, []) as T);
}

/** `fn` run in the frame current now. `called`: as `runInFrame`'s. */
export function bindFrame<F extends (...args: never[]) => unknown>(fn: F, called = false): F {
  const frame = cell.c;
  return function bound(this: unknown, ...args: unknown[]) {
    return runInFrame(frame, fn, this, args, called);
  } as unknown as F;
}

/** `promise`, if it is rejected, is so in the frame of now: one rifty's own code made for its caller. */
export function rejectedHere<T>(promise: T): T {
  if (cell.active && isPromise(promise)) rejected.set(promise, cell.c);
  return promise;
}

/** A promise nobody can name is rejected with `reason` next, in this frame. */
function rejects(reason: unknown): unknown {
  if (cell.active) noteRejection(reason, cell.c);
  return reason;
}

/** Undefined: not known (one whose `reject` the program holds). Nor with a domain made: the frame would give it the error. */
export function rejectionFrame(promise: unknown, reason: unknown): object | null | undefined {
  if (cell.domains) return undefined;
  const frame = rejected.get(promise as object);
  if (frame !== undefined) return frame;
  // Who takes it from here on took none of those left. The isolate host gives no promise.
  if (isPromise(promise)) rejected.set(promise, null);
  return told(reason);
}

/** A reaction runs in a job of its own; what it returns is resolved there (`inFrame`). */
function reaction(fn: unknown, derived: { p?: unknown }, of?: object): Callback {
  const frame = cell.c;
  return (value) => {
    cell.c = frame;
    let fails = true;
    try {
      if (of !== undefined) handled(value, of);
      // The engine's own answer to a rejection nobody takes here.
      if (typeof fn !== 'function') throw value;
      const result = inFrame(fn(value));
      fails = isPromise(result); // If that one is.
      return result;
    } finally {
      if (fails && isPromise(derived.p)) rejected.set(derived.p, cell.c);
      cell.c = null;
    }
  };
}

/** The engine's `then` with reactions that keep the frame. */
function chain(then: Callback, promise: unknown, onFulfilled: unknown, onRejected: unknown) {
  const derived: { p?: unknown } = {};
  derived.p = then(
    promise,
    typeof onFulfilled === 'function' ? reaction(onFulfilled, derived) : onFulfilled,
    reaction(onRejected, derived, promise as object),
  );
  return derived.p;
}

/** What a function gave the engine to resolve it with: the job after this one calls its `then`. */
let adopts: { p: object; f: object | null } | undefined;

/** The function ends here with `promise`: nothing gets between this job and the engine's. */
function returns(p: object, f: object | null): void {
  enqueueMicrotask(() => {
    adopts = { p, f };
    enqueueMicrotask(() => {
      adopts = undefined;
    });
  });
}

/** The engine's own call for such a promise: the function's is rejected with it. */
function adopted(then: Callback, promise: unknown, resolve: unknown, reject: unknown): unknown {
  if (
    adopts === undefined ||
    adopts.p !== promise ||
    typeof resolve !== 'function' ||
    typeof reject !== 'function'
  )
    return;
  cell.c = adopts.f;
  adopts = undefined;
  const derived = chain(then, promise, resolve, (reason: unknown) => reject(rejects(reason)));
  cell.c = null;
  return derived;
}

/** Node's modules hold the engine's `then`: its reactions keep the frame here. */
function carriedThen(then: Callback): Callback {
  return (promise, onFulfilled, onRejected) =>
    cell.active
      ? chain(then, promise, onFulfilled, onRejected)
      : then(promise, onFulfilled, onRejected);
}

const asyncGenerator = getPrototypeOf(async function* () {}).prototype as Record<string, Callback>;
/** What `activateAsyncContext` wraps. */
const WRAPPED: readonly { readonly target: object; readonly name: string }[] = [
  { target: NativePromise.prototype, name: 'then' },
  { target: NativePromise, name: 'resolve' },
  { target: NativePromise, name: 'reject' },
  { target: NativePromise, name: 'all' },
  { target: NativePromise, name: 'race' },
  { target: NativePromise, name: 'any' },
  { target: NativePromise, name: 'try' },
  { target: holder, name: 'queueMicrotask' },
  { target: asyncGenerator, name: 'next' },
  { target: asyncGenerator, name: 'return' },
  { target: asyncGenerator, name: 'throw' },
];

const wrappers = new primordials.SafeWeakMap<object, true>();

/**
 * For a realm whose next program is another process: what ends this one's `AsyncLocalStorage` and puts its slots
 * back as they are now. `false`: one cannot go back, the realm has to go.
 */
export function captureAsyncContext(): () => boolean {
  const { active } = cell;
  const slots: (PropertyDescriptor | undefined)[] = [];
  for (let i = 0; i < WRAPPED.length; i++) {
    const { target, name } = WRAPPED[i] as (typeof WRAPPED)[number];
    const slot = getOwnPropertyDescriptor(target, name);
    if (slot) setPrototypeOf(slot, null); // read back beside what the program put on `Object.prototype`
    defineProperty(slots, i, { __proto__: null, value: slot } as PropertyDescriptor);
  }
  return () => {
    if (active || !cell.active || cell.evals) return true;
    cell.active = false;
    let back = true;
    for (let i = 0; i < WRAPPED.length; i++) {
      const { target, name } = WRAPPED[i] as (typeof WRAPPED)[number];
      const slot = slots[i];
      back =
        (slot ? reflectDefineProperty(target, name, slot) : reflectDeleteProperty(target, name)) &&
        back;
    }
    return back;
  };
}

/** The first `AsyncLocalStorage`: from here promise reactions and generators keep the frame. */
export function activateAsyncContext(): void {
  if (cell.active) return;
  cell.active = true;
  const define = (target: object, name: string, value: object): void => {
    // Locked in place by a program before this one: it serves until the realm goes.
    if (wrappers.has((target as Record<string, object>)[name] as object)) return;
    wrappers.set(value, true);
    defineProperty(target, name, { __proto__: null, value } as PropertyDescriptor);
  };
  warm();
  // The program's own `then`, `resolve` and `queueMicrotask`, if it replaced them before.
  const { then } = NativePromise.prototype;
  const engineThen: Callback = (promise, ...args) => apply(then as Callback, promise, args);
  define(
    NativePromise.prototype,
    'then',
    {
      then(this: Promise<unknown>, onFulfilled: unknown, onRejected: unknown) {
        return (
          adopted(engineThen, this, onFulfilled, onRejected) ??
          chain(engineThen, this, onFulfilled, onRejected)
        );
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
  // Rejected in the caller's frame, now or by a reaction it registers.
  const here = (name: 'reject' | 'all' | 'race' | 'any' | 'try'): void => {
    const native = (NativePromise as unknown as Record<string, Callback | undefined>)[name];
    if (native === undefined) return;
    define(
      NativePromise,
      name,
      {
        [name](this: unknown, _: unknown) {
          // biome-ignore lint/style/noArguments: rest parameters and a spread read the program's iterator.
          return rejectedHere(apply(native, this, arguments as unknown as unknown[]));
        },
      }[name] as Callback,
    );
  };
  here('reject');
  here('all');
  here('race');
  here('any');
  here('try');
  const enqueueOwn = holder.queueMicrotask as (fn: unknown) => void;
  define(
    holder,
    'queueMicrotask',
    {
      queueMicrotask(callback: unknown) {
        enqueueOwn(
          typeof callback === 'function'
            ? (cell.domains?.microtask ?? bindFrame)(callback as Callback)
            : callback,
        );
      },
    }.queueMicrotask,
  );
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
    const state = generators.get(generator);
    if (state === undefined) return apply(native, generator, [value]);
    const at = { f: cell.c };
    let promise = apply(resolve as Callback, NativePromise, [inFrame(value, at)]) as object;
    const prototype = getPrototypeOf(promise);
    // A frozen one takes no probe; one job more, then.
    if (!setPrototypeOf(promise, probe)) {
      const given = promise;
      promise = new NativePromise((resolve) => resolve(given));
      setPrototypeOf(promise, probe);
    }
    awaited = false;
    try {
      return apply(native, generator, [promise]);
    } finally {
      // What the body still runs then runs in the caller's frame.
      if (awaited) {
        park(state);
        state.given = true;
        calling = undefined;
      } else at.f = null; // queued: Node reads the value in the frame of the call before it
      setPrototypeOf(promise, prototype);
    }
  };
  const carry = (name: 'next' | 'return' | 'throw'): void => {
    const native = asyncGenerator[name] as Callback;
    define(
      asyncGenerator,
      name,
      {
        [name](this: unknown, value: unknown) {
          const previous = cell.n;
          const outer = calling;
          cell.n = undefined;
          calling = this as object;
          try {
            return name === 'return'
              ? returned(native, this as object, value)
              : apply(native, this, [value]);
          } finally {
            if (calling !== undefined) {
              const state = generators.get(calling);
              if (state !== undefined) state.queued++;
            }
            cell.n = previous;
            calling = outer;
          }
        },
      }[name] as Callback,
    );
  };
  carry('next');
  carry('return');
  carry('throw');
}
