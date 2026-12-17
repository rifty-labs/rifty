import { NotImplementedError, primordials, registerBuiltin } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { format, inspect } from '@riftydev/io/internal';
import { Buffer } from './buffer.ts';
import createNodePerf from './perf/generated/node-perf.js';
import { readActiveNodeProcess } from './process-bootstrap-identity.ts';
import { setImmediate } from './timers.ts';

const clock = globalThis.performance;
const now = clock.now.bind(clock);
let isolateEvents: object | undefined;
let clone = globalThis.structuredClone;
const Exception = globalThis.DOMException;
const hostEvents = {
  Event: globalThis.Event,
  EventTarget: globalThis.EventTarget,
  defineEventHandler,
  kTrustEvent: Symbol(),
};

// The isolate installs its Node event module and structuredClone after bundle evaluation.
export function bindPerformanceEvents(events: object) {
  isolateEvents = events;
  clone = globalThis.structuredClone;
}

const gap = (name: string): never => {
  throw new NotImplementedError(`perf_hooks.${name}`);
};
const engineGap = (name: string): never => {
  if (isolateEvents)
    throw new NotImplementedError(
      `isolate-host.performance.${name}`,
      'not available in the rifty isolate host, ADR-0557',
    );
  return gap(`performance.${name}`);
};

// Preserve listener order across reassignments. The descriptor can be borrowed by another EventTarget.
function defineEventHandler(
  proto: object,
  name: string,
  event: string,
  InvalidThis: new (type: string) => Error,
) {
  const handlers = new primordials.SafeWeakMap<EventTarget, unknown>();
  const remove = hostEvents.EventTarget.prototype.removeEventListener;
  function validate(receiver: EventTarget) {
    try {
      if (receiver != null) return primordials.ReflectApply(remove, receiver, [event, null]);
    } catch {
      /* Native brand failure. */
    }
    throw new InvalidThis('EventTarget');
  }
  const key = `on${name}`;
  const descriptor = primordials.ObjectGetOwnPropertyDescriptor(
    {
      get [key]() {
        const target = this as unknown as EventTarget;
        validate(target);
        return handlers.get(target) ?? null;
      },
      set [key](value: unknown) {
        const target = this as unknown as EventTarget;
        validate(target);
        if (!handlers.has(target))
          target.addEventListener(event, (ev) => {
            const handler = handlers.get(target);
            if (typeof handler === 'function')
              return primordials.ReflectApply(handler as EventListener, target, [ev]);
          });
        handlers.set(target, value);
      },
    },
    key,
  );
  primordials.ObjectDefineProperty(proto, key, {
    __proto__: null,
    ...descriptor,
  } as PropertyDescriptor);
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
    'internal/event_target': isolateEvents ?? hostEvents,
    'internal/perf/utils': { now, getTimeOriginTimestamp: () => clock.timeOrigin },
    'internal/perf/nodetiming': new Proxy({}, { get: () => engineGap('nodeTiming') }),
    'internal/perf/event_loop_utilization': {
      eventLoopUtilization: () => engineGap('eventLoopUtilization'),
    },
    'internal/perf/timerify': () => engineGap('timerify'),
    'internal/v8/startup_snapshot': { namespace: { isBuildingSnapshot: () => false } },
    // The only WebIDL conversion here is unsigned long, without clamp/enforceRange.
    'internal/webidl': {
      convertToInt: (_name: string, value: number) => primordials.MathTrunc(+value) % 2 ** 32 || 0,
    },
    // A bare reference reserves the identifier in esbuild and renames the isolate's public function.
    'internal/worker/js_transferable': { structuredClone: clone },
    'rifty/io-errors': { kIsNodeError },
    'perf/util': {
      kEmptyObject: Object.freeze(Object.create(null)),
      kEnumerableProperty: { __proto__: null, enumerable: true },
      customInspectSymbol: Symbol.for('nodejs.util.inspect.custom'),
      lazyDOMException: (message: string, name: string) => new Exception(message, name),
      unsupportedObservation: () => gap('PerformanceObserver.observe'),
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
    primordials.ObjectDefineProperty(target, key, {
      __proto__: null,
      value,
      writable: true,
      configurable: true,
      enumerable: key === 'performance',
    } as PropertyDescriptor);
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
