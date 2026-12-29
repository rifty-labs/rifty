/**
 * What Node's runner takes from `async_hooks` (`internal/test_runner/{harness,test,utils}.js`): which
 * test a callback belongs to. Node numbers every async resource and its harness copies a `Test` from
 * trigger to child in a `createHook` `init`; here only the runner's own resources have a number and
 * the realm's async frame (ADR-0636) carries it, so the harness reads the same test unedited.
 * Private to the runner: the public `createHook` and `executionAsyncId` are not these.
 */
export interface AsyncHooks {
  readonly AsyncResource: typeof import('@riftydev/io/internal').AsyncResource;
  readonly AsyncLocalStorage: import('@riftydev/io/internal').AsyncLocalStorageConstructor;
}

type Init = (id: number, type: string, triggerId: number, resource: object) => void;

/** What is read of a `Test`, a `Suite` or a `TestHook` of `internal/test_runner/test.js`. */
interface Runnable {
  readonly hookType?: string;
  readonly parent?: object | null;
  readonly startTime?: bigint | null;
  readonly endTime?: bigint | null;
  readonly activeSubtests?: number;
  readonly passed?: boolean;
  readonly error?: unknown;
  /** A `Suite`: its function is over when it runs. */
  readonly buildSuite?: unknown;
  asyncId(): number;
}

/** `several`: a rejection no one can be named for, and these may wait for it. */
export function createTestScope(
  { AsyncResource, AsyncLocalStorage }: AsyncHooks,
  rejectionIsLost: () => boolean,
  several: () => void,
  enabled: () => void,
) {
  const scope = new AsyncLocalStorage<number | undefined>();
  let lastId = 0;
  let init: Init | undefined;
  const made: Runnable[] = [];
  const entered = new WeakSet<object>();
  let lastHook: Runnable | undefined;
  /** The innermost ones, as the harness's `findRunningTests`; done and not reported yet, it runs no more. */
  const running = (): Runnable[] =>
    made.filter(
      (test) =>
        test.hookType === undefined &&
        test.parent != null &&
        test.startTime != null &&
        test.endTime === null &&
        test.activeSubtests === 0,
    );
  /**
   * Whose a rejection is that came with no frame: the program's own `reject` made it. The one test that
   * runs, or its hook. Of several none is guessed.
   */
  const owner = (): number => {
    const [test, other] = running();
    if (other !== undefined) several();
    if (test === undefined || other !== undefined) return 0;
    const inBody =
      entered.has(test) && test.buildSuite === undefined && !test.passed && test.error === null;
    return (inBody ? test : (lastHook ?? test)).asyncId();
  };
  const executionAsyncId = (): number => scope.getStore() ?? (rejectionIsLost() ? owner() : 0);

  class NumberedAsyncResource extends AsyncResource {
    readonly #id: number;
    constructor(type: string) {
      const trigger = scope.getStore();
      // The resource keeps the frame it is made in, so what it runs reads its number.
      scope.enterWith(++lastId);
      super(type);
      this.#id = lastId;
      scope.enterWith(trigger);
      init?.(this.#id, type, trigger ?? 0, this);
      made.push(this);
    }
    override asyncId(): number {
      return this.#id;
    }
  }

  // Read right before the call: a method of its own would be one frame more in a test's stack.
  const { runInAsyncScope } = AsyncResource.prototype;
  Object.defineProperty(NumberedAsyncResource.prototype, 'runInAsyncScope', {
    get(this: Runnable) {
      entered.add(this);
      if (this.hookType !== undefined) lastHook = this;
      return runInAsyncScope;
    },
  });

  return {
    AsyncResource: NumberedAsyncResource,
    executionAsyncId,
    running,
    /** The runner's one hook. No `destroy`: a test's number lives as long as the program. */
    createHook: (hook: { init: Init }) => ({
      enable() {
        init = hook.init;
        enabled();
      },
      disable() {
        init = undefined;
      },
    }),
  };
}
