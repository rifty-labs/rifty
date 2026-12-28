import type { runInFrame } from './async-context.ts';

type Callback = (...args: unknown[]) => unknown;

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
