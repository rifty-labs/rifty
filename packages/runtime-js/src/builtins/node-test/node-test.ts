/**
 * What `node-test.js` carries beside Node v24.16.0's `lib/test.js` and `lib/internal/test_runner/*`:
 * their inputs from outside the generated set, and `node --test`'s main. No import of a value but this
 * directory's: the generator prints it into that file, and the runtime hands its own parts over
 * ({@link TestHost}).
 */
import { createOptions } from './options.ts';
import { type AsyncHooks, createTestScope } from './test-scope.ts';

type Mod = Record<string, unknown>;
type AnyFunction = (...args: never[]) => unknown;

/** Node's `TIMEOUT_MAX` (`internal/timers`). */
const TIMEOUT_MAX = 2 ** 31 - 1;

/** The runtime's parts, by reference. */
export interface TestHost {
  readonly primordials: typeof import('@riftydev/io').primordials;
  readonly NotImplementedError: new (feature: string, detail?: string) => Error;
  readonly process: Mod & { cwd(): string };
  /** What the program's command line and `NODE_OPTIONS` give. */
  readonly program: {
    /** By Node's full name. */
    readonly values: ReadonlyMap<string, string | boolean | readonly string[]>;
    readonly preloads: readonly string[];
  };
  /** A rejection is told now whose async context nothing knows. */
  readonly rejectionIsLost: () => boolean;
  /** The program's own; none outside one. */
  readonly loader:
    | {
        import(specifier: string, parent: string): Promise<unknown>;
        require(specifier: string, parent: string): unknown;
      }
    | undefined;
  /** As the program's main, in the ES module loader. */
  readonly importMain: (path: string) => Promise<unknown>;
  readonly loadBuiltin: (id: string) => Mod | null;
  readonly nodeInternals: (id: 'internal/assert' | 'internal/validators') => unknown;
  /** Node's `node:assert` files, which carry `internal/assert/utils` and `internal/util/colors`. */
  readonly nodeAssertFile: (id: string) => unknown;
  readonly newGlob: (pattern: unknown, options: unknown) => object;
  readonly kIsNodeError: unknown;
  readonly resistingOnceOptions: () => object;
  readonly validatedPath: (value: unknown, name?: string) => void;
  readonly captureStackHook: () => () => boolean;
  readonly installStackProjection: () => boolean;
  /** rifty's own: the program may have a fake one before it first asks for `node:test`. */
  readonly queueMicrotask: (run: () => void) => void;
  /** Made in the runtime's own script. */
  readonly here: Error;
  /** Throws where a child process has no way to start. */
  readonly canStartProcesses: () => unknown;
}

export type CreateNodeTest = (
  primordials: TestHost['primordials'],
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: Mod,
) => (id: string) => Mod;

/** A `Test` that runs when the program is over. */
interface LeftTest {
  readonly abortController: AbortController;
  fail(error: unknown): void;
}

/** The runner of one program. */
export interface NodeTest {
  /** `node:test`, `node:test/reporters`. */
  readonly test: unknown;
  readonly reporters: unknown;
  /** `lib/internal/main/test_runner.js`: `node --test` after the program's start. */
  main(preloads: () => void): void;
  /** The program ended: what the global `mock` replaced goes back. */
  end(): void;
}

export function openTest(create: CreateNodeTest, host: TestHost): NodeTest {
  const { process, program } = host;
  const gap = (feature: string, detail?: string): never => {
    throw new host.NotImplementedError(feature, detail);
  };
  const builtin = (id: string): Mod => host.loadBuiltin(id) ?? gap(id);
  const loader = () => host.loader ?? gap('node:test outside a Node program');
  let loadPreloadModules = () => {
    for (const preload of program.preloads) loader().require(preload, process.cwd());
  };
  /** A process per file with no way to start one: said once, before every file fails with it. */
  const requireProcesses = () => {
    try {
      host.canStartProcesses();
    } catch {
      gap(
        'child_process.spawn.service-worker',
        'node --test runs each file in its own process, which needs the rifty Service Worker on this page; node --test --test-isolation=none runs all files in one',
      );
    }
  };
  const HostError = Error;
  const { captureStackTrace } = Error;
  const { defineProperty, getOwnPropertyDescriptor, getOwnPropertySymbols } = Object;
  const refused = (feature: string) =>
    // biome-ignore lint/complexity/useArrowFunction: some are constructed.
    function () {
      gap(feature);
    };

  /** The frames V8 kept of `error`, whose stack nothing has read, at the source's places. */
  function framesOf(error: object): readonly NodeJS.CallSite[] {
    const release = host.captureStackHook();
    let frames: readonly NodeJS.CallSite[] = [];
    if (!host.installStackProjection()) return frames;
    HostError.prepareStackTrace = (_error, trace) => {
      frames = trace;
    };
    try {
      void (error as Error).stack;
    } finally {
      release();
    }
    return frames;
  }

  /** V8's `CurrentStackTrace(isolate, 2)`: `[line, column, file]` of the caller's caller. */
  function getCallerLocation(): [number, number, string] | undefined {
    const limit = getOwnPropertyDescriptor(HostError, 'stackTraceLimit');
    const holder = {};
    try {
      HostError.stackTraceLimit = 2;
      captureStackTrace(holder, getCallerLocation);
    } finally {
      if (limit !== undefined) defineProperty(HostError, 'stackTraceLimit', limit);
    }
    const frame = framesOf(holder)[1];
    if (frame === undefined) return undefined;
    return [
      frame.getLineNumber() ?? 0,
      frame.getColumnNumber() ?? 0,
      frame.getScriptNameOrSourceURL() ?? '',
    ];
  }

  /** Where the runtime's scripts and this file are served from; a program's files are not there. */
  let ownDirectories: string[] | undefined;
  const madeHere = new HostError();
  const directoryOf = (error: Error): string => {
    const name = framesOf(error)[0]?.getScriptNameOrSourceURL() ?? '';
    return name.slice(0, name.lastIndexOf('/') + 1) || name;
  };
  /** Node's own frames are `node:internal/…`, which `format` leaves out; the runtime's have its files. */
  const isOwn = (frame: NodeJS.CallSite): boolean => {
    ownDirectories ??= [host.here, madeHere].map(directoryOf).filter((name) => name !== '');
    const name = frame.getScriptNameOrSourceURL() ?? '';
    return ownDirectories.some((directory) => name.startsWith(directory));
  };

  /**
   * Node's `overrideStackTrace.set`: the text is `format`'s at the first read, when the error has its
   * message. An own accessor until then, as V8's `stack` is one no longer.
   */
  function overrideStackTrace(
    error: object,
    format: (error: object, frames: NodeJS.CallSite[]) => string,
  ): void {
    const frames = framesOf(error).filter((frame) => !isOwn(frame));
    const settle = (value: unknown): unknown => {
      defineProperty(error, 'stack', {
        value,
        writable: true,
        enumerable: false,
        configurable: true,
      });
      return value;
    };
    defineProperty(error, 'stack', {
      get: () => settle(format(error, frames)),
      set: settle,
      enumerable: false,
      configurable: true,
    });
  }

  const internalBindings: Readonly<Record<string, Mod>> = {
    errors: {
      exitCodes: { kGenericUserError: 1 },
      // Watch mode only.
      triggerUncaughtException: refused('node --test --watch'),
    },
    types: builtin('util/types'),
    util: { getCallerLocation },
  };

  /** Every `t.assert` is built with these two in it: the refusal is the call's. */
  class SnapshotManager {
    createAssert = (): AnyFunction => refused('node:test.assert.snapshot');
    createFileAssert = (): AnyFunction => refused('node:test.assert.fileSnapshot');
    writeSnapshotFiles(): void {}
  }

  const cascadedLoader = {
    import: async (specifier: unknown, parentURL?: string) => {
      const pathOf = builtin('url').fileURLToPath as (url: string) => string;
      return parentURL === undefined
        ? host.importMain(pathOf(`${specifier}`))
        : loader().import(`${specifier}`, pathOf(parentURL));
    },
  };
  const bindings: Readonly<Record<string, () => unknown>> = {
    async_hooks: () => testScope,
    vm: () => ({ runInNewContext: refused('node:test.mock.module') }),
    'internal/abort_controller': () => ({ AbortController, AbortSignal }),
    'internal/assert': () => host.nodeInternals('internal/assert'),
    'internal/assert/utils': () => host.nodeAssertFile('internal/assert/utils'),
    'internal/buffer': () => ({
      FastBuffer: (builtin('buffer').Buffer as ArrayConstructor)[Symbol.species],
    }),
    'internal/console/global': () => globalThis.console,
    'internal/event_target': () => ({
      kResistStopPropagation: getOwnPropertySymbols(host.resistingOnceOptions())[0],
    }),
    'internal/events/abort_listener': () => builtin('events'),
    'internal/fs/glob': () => ({
      Glob: function Glob(pattern: unknown, options: unknown) {
        return host.newGlob(pattern, options);
      },
    }),
    'internal/fs/utils': () => ({ validatePath: host.validatedPath }),
    'internal/modules/cjs/loader': () => ({ Module: builtin('module') }),
    'internal/modules/customization_hooks': () => ({
      registerHooks: refused('node:test.mock.module'),
    }),
    'internal/modules/esm/loader': () => ({
      getOrInitializeCascadedLoader: () => cascadedLoader,
    }),
    'internal/options': () => options,
    'internal/process/pre_execution': () => ({ loadPreloadModules: () => loadPreloadModules() }),
    'internal/process/task_queues': () => ({ queueMicrotask: host.queueMicrotask }),
    'internal/process/warning': () => ({
      emitWarningSync: (...args: never[]) => (process.emitWarning as AnyFunction)(...args),
    }),
    'internal/readline/interface': () => builtin('readline'),
    'internal/source_map/source_map_cache': () => builtin('module'),
    'internal/streams/end-of-stream': () => ({ finished: builtin('stream/promises').finished }),
    'internal/streams/readable': () => builtin('stream').Readable,
    'internal/streams/transform': () => builtin('stream').Transform,
    'internal/test_runner/coverage': () => ({
      setupCoverage: refused('node --experimental-test-coverage'),
    }),
    'internal/test_runner/reporter/rerun': () => ({
      reportReruns: refused('node --test-rerun-failures'),
    }),
    'internal/test_runner/snapshot': () => ({
      SnapshotManager,
      setDefaultSnapshotSerializers: refused('node:test.snapshot.setDefaultSnapshotSerializers'),
      setResolveSnapshotPath: refused('node:test.snapshot.setResolveSnapshotPath'),
    }),
    'internal/timers': () => ({ TIMEOUT_MAX }),
    'internal/url': () => ({
      ...builtin('url'),
      URLParse: (input: string, base?: string) => URL.parse(input, base),
      isURL: (value: unknown) => value instanceof URL,
    }),
    'internal/util/colors': () => host.nodeAssertFile('internal/util/colors'),
    'internal/util/debuglog': () => builtin('util'),
    'internal/util/inspect': () => builtin('util'),
    // No inspector: `--inspect*` are refused options.
    'internal/util/inspector': () => ({
      getInspectPort: refused('node --test --inspect-port'),
      isInspectorMessage: () => false,
      isUsingInspector: () => false,
    }),
    'internal/util/types': () => builtin('util/types'),
    'internal/v8/startup_snapshot': () => ({ namespace: { isBuildingSnapshot: () => false } }),
    'internal/validators': () => host.nodeInternals('internal/validators'),
    'internal/watch_mode/files_watcher': () => ({ FilesWatcher: refused('node --test --watch') }),
    'rifty/io-errors': () => ({ kIsNodeError: host.kIsNodeError }),
  };

  const options = createOptions(program.values);
  /** The harness's `beforeExit` listeners, one a root test. */
  const exits: AnyFunction[] = [];
  const events = process as unknown as Record<
    'on' | 'once' | 'removeListener',
    (event: string, listener: AnyFunction) => void
  >;
  let waits = false;
  /**
   * One of the tests that run lost its error to nobody, and may wait for ever; Node knows which. Theirs is what
   * Node gives a test left when it ends: once nothing else can happen, and the harness has not begun to wait.
   */
  const expireWaiting = (): void => {
    if (waits) return;
    waits = true;
    for (const exit of exits) events.removeListener('beforeExit', exit);
    events.once('beforeExit', (code: never) => {
      waits = false;
      for (const exit of exits) events.on('beforeExit', exit);
      const left = testScope.running() as unknown as LeftTest[];
      if (left.length === 0) for (const exit of exits) exit(code);
      else {
        for (const test of left) test.fail(newPending());
        for (const test of left) test.abortController.abort();
        // What they do next is promise jobs: with nothing else the program would be over.
        (builtin('timers').setImmediate as (fn: () => void) => void)(() => {});
      }
    });
  };
  const testScope = createTestScope(
    builtin('async_hooks') as unknown as AsyncHooks,
    host.rejectionIsLost,
    expireWaiting,
    // The harness registers its listeners right after its hook.
    () => {
      const seen = (event: string, listener: AnyFunction) => {
        if (event !== 'beforeExit') return;
        events.removeListener('newListener', seen as AnyFunction);
        exits.push(listener);
      };
      events.on('newListener', seen as AnyFunction);
    },
  );
  const load = create(
    host.primordials,
    (id) => internalBindings[id] ?? gap(`internalBinding.${id}`),
    (id) => (bindings[id] ?? (() => builtin(id)))(),
    process,
  );
  defineProperty(load('internal/errors').overrideStackTrace, 'set', { value: overrideStackTrace });
  const newPending = () => {
    const { ERR_TEST_FAILURE } = (
      load('internal/errors') as {
        codes: { ERR_TEST_FAILURE: new (message: string, type: string) => Error };
      }
    ).codes;
    return new ERR_TEST_FAILURE(
      'Promise resolution is still pending but the event loop has already resolved',
      'cancelledByParent',
    );
  };
  const test = load('test') as {
    mock: { reset(): void; readonly timers: { reset(): void } };
  };
  return {
    test,
    reporters: load('test/reporters'),
    main(preloads) {
      loadPreloadModules = preloads;
      const { parseCommandLine } = load('internal/test_runner/utils') as {
        parseCommandLine(): Mod;
      };
      const given = parseCommandLine();
      // In one process the run loads them as its first modules.
      if (given.isolation !== 'none') {
        requireProcesses();
        preloads();
      }
      const runner = load('internal/test_runner/runner') as {
        run(options: object): { on(event: string, listener: AnyFunction): void };
      };
      given.globPatterns = (process.argv as string[]).slice(1);
      runner.run(given).on('test:summary', (data: { success: boolean }) => {
        if (!data.success) process.exitCode = 1;
      });
    },
    end() {
      // The first is all of it, but stops at what the program froze: the ended program's status stands.
      for (const replaced of [test.mock, test.mock.timers])
        try {
          replaced.reset();
        } catch {}
    },
  };
}
