import { NotImplementedError, primordials, registerBuiltin } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { format, inspect } from '@riftydev/io/internal';
import { Buffer } from './buffer.ts';
import createNodePerf from './perf/generated/node-perf.js';
import { readActiveNodeProcess } from './process-bootstrap-identity.ts';
import { setImmediate } from './timers.ts';

const clock = globalThis.performance as typeof globalThis.performance & {
  timerify?: unknown;
  eventLoopUtilization?: unknown;
  nodeTiming?: unknown;
};
const now = clock.now.bind(clock);
const gap = (name: string): never => {
  throw new NotImplementedError(`perf_hooks.${name}`);
};

// The handler keeps its place among addEventListener listeners across assignments.
function defineEventHandler(proto: object, name: string) {
  let handler: unknown = null;
  let listening = false;
  Object.defineProperty(proto, `on${name}`, {
    enumerable: true,
    configurable: true,
    get: () => handler,
    set(this: EventTarget, value: unknown) {
      handler = value;
      if (listening) return;
      listening = true;
      this.addEventListener(name, (event) => {
        if (typeof handler === 'function') Reflect.apply(handler, this, [event]);
      });
    },
  });
}

type Globals = Pick<
  typeof globalThis,
  | 'performance'
  | 'Performance'
  | 'PerformanceEntry'
  | 'PerformanceMark'
  | 'PerformanceMeasure'
  | 'PerformanceObserver'
  | 'PerformanceObserverEntryList'
  | 'PerformanceResourceTiming'
>;
type Schedule = (run: () => void) => unknown;

export function createPerfHooks(schedule: Schedule, process: object) {
  const bindings: Record<string, unknown> = {
    buffer: { Buffer },
    timers: { setImmediate: schedule },
    util: { format, inspect },
    'internal/event_target': { Event, EventTarget, defineEventHandler },
    'internal/perf/utils': { now, getTimeOriginTimestamp: () => clock.timeOrigin },
    'internal/perf/nodetiming': new Proxy(
      {},
      { get: () => clock.nodeTiming ?? gap('performance.nodeTiming') },
    ),
    'internal/perf/event_loop_utilization': {
      eventLoopUtilization:
        clock.eventLoopUtilization ?? (() => gap('performance.eventLoopUtilization')),
    },
    'internal/perf/timerify': clock.timerify ?? (() => gap('performance.timerify')),
    'internal/v8/startup_snapshot': { namespace: { isBuildingSnapshot: () => false } },
    // The only WebIDL conversion here is unsigned long, without clamp/enforceRange.
    'internal/webidl': { convertToInt: (_name: string, value: number) => +value >>> 0 },
    // A bare reference reserves the identifier in esbuild and renames the isolate's public function.
    'internal/worker/js_transferable': { structuredClone: globalThis.structuredClone },
    'rifty/io-errors': { kIsNodeError },
    'perf/util': {
      kEmptyObject: Object.freeze(Object.create(null)),
      kEnumerableProperty: { __proto__: null, enumerable: true },
      customInspectSymbol: Symbol.for('nodejs.util.inspect.custom'),
      lazyDOMException: (message: string, name: string) => new DOMException(message, name),
      checkObserverType(type: string) {
        if (type !== 'resource' && type !== 'mark' && type !== 'measure')
          gap('PerformanceObserver.observe');
      },
    },
  };
  const load = createNodePerf(primordials, gap, (id) => bindings[id] ?? gap(id), process);
  const { performance, Performance } = load('internal/perf/performance');
  const { PerformanceObserver, PerformanceObserverEntryList } = load('internal/perf/observe');
  const { PerformanceEntry } = load('internal/perf/performance_entry');
  const { PerformanceResourceTiming } = load('internal/perf/resource_timing');
  const { PerformanceMark, PerformanceMeasure } = load('internal/perf/usertiming');
  const globals = {
    performance,
    Performance,
    PerformanceEntry,
    PerformanceMark,
    PerformanceMeasure,
    PerformanceObserver,
    PerformanceObserverEntryList,
    PerformanceResourceTiming,
  } as Globals;
  const builtin = {
    ...globals,
    monitorEventLoopDelay: () => gap('monitorEventLoopDelay'),
    constants: { NODE_PERFORMANCE_GC_MAJOR: 4, NODE_PERFORMANCE_GC_MINOR: 1 },
  };
  return { globals, builtin };
}

export function publishPerformance(target: object, globals: Globals) {
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(target, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: key === 'performance',
    });
}

// The SDK retains its Worker across commands. Each entry starts a fresh timeline.
// Outside a guest (e.g. a loader embedded in Node), leave the host globals alone.
let root: ReturnType<typeof createPerfHooks>['builtin'] | undefined;
export function installPerformance() {
  const process = readActiveNodeProcess();
  if (!process) return;
  const { globals, builtin } = createPerfHooks(setImmediate, process);
  publishPerformance(globalThis, globals);
  root = builtin;
  registerBuiltin('perf_hooks', defaultPerfHooks);
}

// The isolate installs EventTarget and structuredClone after module evaluation.
export function defaultPerfHooks() {
  root ??= createPerfHooks(setImmediate, globalThis.process).builtin;
  return root;
}

export default {
  get performance() {
    return defaultPerfHooks().performance;
  },
  get PerformanceObserver() {
    return defaultPerfHooks().PerformanceObserver;
  },
  get constants() {
    return defaultPerfHooks().constants;
  },
  monitorEventLoopDelay: () => gap('monitorEventLoopDelay'),
};
