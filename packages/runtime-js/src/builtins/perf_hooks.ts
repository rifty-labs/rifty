import { NotImplementedError, nodeInternals, primordials, registerBuiltin } from '@riftydev/io';
import { inspect } from '@riftydev/io/internal';
import { assertCloneable, markAsUncloneable } from '../internal/clone-marks.ts';
import { DOMException } from '../internal/dom-exception.ts';
import { lateMembers } from './node-members/index.ts';
import createNodePerf from './perf/generated/node-perf.js';
import { type Repeat, performanceBinding } from './perf/histogram-handle.ts';
import { readActiveNodeProcess } from './process-bootstrap-identity.ts';
import { setImmediate, setInterval } from './timers.ts';

const clock = globalThis.performance;
const now = clock.now.bind(clock);
const arrayIncludes = primordials.ArrayPrototypeIncludes as (
  list: readonly unknown[],
  value: unknown,
) => boolean;
let isolateEvents: object | undefined;
let clone = globalThis.structuredClone;
const customInspect = Symbol.for('nodejs.util.inspect.custom');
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

export function createPerfHooks(schedule: Schedule, repeat: Repeat, process: object) {
  /** Node's observer types rifty records nothing for, until a program has asked for them. */
  const unobserved = new (primordials.SafeSet as SetConstructor)<unknown>([
    'dns',
    'function',
    'gc',
    'http',
    'http2',
    'net',
  ]);
  const bindings: Record<string, unknown> = {
    timers: { setImmediate: schedule },
    util: { inspect },
    'internal/assert': nodeInternals('internal/assert'),
    'internal/errors': nodeInternals('internal/errors'),
    'internal/validators': nodeInternals('internal/validators'),
    'internal/event_target': isolateEvents ?? hostEvents,
    'internal/perf/utils': { now, getTimeOriginTimestamp: () => clock.timeOrigin },
    'internal/perf/nodetiming': new Proxy({}, { get: () => engineGap('nodeTiming') }),
    'internal/perf/event_loop_utilization': isolateEvents
      ? { eventLoopUtilization: () => engineGap('eventLoopUtilization') }
      : lateMembers('perf_hooks', 'eventLoopUtilization'),
    'internal/perf/timerify': () => engineGap('timerify'),
    // The only WebIDL conversion here is unsigned long, without clamp/enforceRange.
    'internal/webidl': {
      convertToInt: (_name: string, value: number) => primordials.MathTrunc(+value) % 2 ** 32 || 0,
    },
    // A bare reference reserves the identifier in esbuild and renames the isolate's public function.
    'internal/worker/js_transferable': {
      // For a mark's or measure's `detail`: the captured clone checks no marks.
      structuredClone: isolateEvents
        ? clone
        : (value: unknown) => {
            assertCloneable(value);
            return clone(value);
          },
      // Only histograms call it. Unmarked, the host clones a monitor to `{}`.
      markTransferMode: markAsUncloneable,
      kClone: Symbol('messaging_clone_symbol'),
      kDeserialize: Symbol('messaging_deserialize_symbol'),
    },
    'perf/util': {
      kEmptyObject: Object.freeze(Object.create(null)),
      kEnumerableProperty: { __proto__: null, enumerable: true },
      customInspectSymbol: customInspect,
      lazyDOMException: (message: string, name: string) => new DOMException(message, name),
      observes(recorded: readonly unknown[], type: unknown): boolean {
        if (arrayIncludes(recorded, type)) return true;
        try {
          if (unobserved.delete(type))
            (process as NodeJS.Process).emitWarning(
              `PerformanceObserver: rifty records no '${type}' entries, the observer gets none`,
              { code: 'RIFTY_PERFORMANCE_OBSERVER' },
            );
        } catch {
          // Node says nothing here: a program whose `emitWarning` throws observes the rest all the same.
        }
        return false;
      },
    },
  };
  const performanceHandles = performanceBinding(repeat);
  const load = createNodePerf(
    primordials,
    (id) => (id === 'performance' ? performanceHandles : gap(id)),
    (id) => bindings[id] ?? gap(id),
    process,
  );
  const { createHistogram } = load('internal/histogram');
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
    // Node clones a histogram; the isolate's structuredClone has no handle for one (ADR-0598).
    ...(isolateEvents
      ? {
          createHistogram: () => gap('createHistogram'),
          monitorEventLoopDelay: () => gap('monitorEventLoopDelay'),
        }
      : {
          createHistogram,
          monitorEventLoopDelay: load('internal/perf/event_loop_delay'),
          eventLoopUtilization: (performance as { eventLoopUtilization: unknown })
            .eventLoopUtilization,
        }),
    constants: { NODE_PERFORMANCE_GC_MAJOR: 4, NODE_PERFORMANCE_GC_MINOR: 1 },
  };
  return { globals, builtin };
}

export function publishPerformance(target: object, { performance, ...classes }: Globals) {
  // Node's replaceable accessor: printing the global object reads nothing of it.
  let current: unknown = performance;
  const accessor = {
    __proto__: null,
    enumerable: true,
    configurable: true,
    get: () => current,
    set(value: unknown) {
      current = value;
    },
  };
  for (const kind of ['get', 'set'] as const)
    primordials.ObjectDefineProperty(accessor[kind], 'name', {
      __proto__: null,
      value: `${kind} performance`,
    } as PropertyDescriptor);
  primordials.ObjectDefineProperty(target, 'performance', accessor as PropertyDescriptor);
  for (const [key, value] of Object.entries(classes))
    primordials.ObjectDefineProperty(target, key, {
      __proto__: null,
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    } as PropertyDescriptor);
}

// The SDK retains its Worker across commands. Each entry starts a fresh timeline.
// Outside a guest (e.g. a loader embedded in Node), leave the host globals alone.
let root: ReturnType<typeof createPerfHooks>['builtin'] | undefined;
export function installPerformance() {
  const process = readActiveNodeProcess();
  if (!process) return;
  const { globals, builtin } = createPerfHooks(setImmediate, setInterval, process);
  publishPerformance(globalThis, globals);
  root = builtin;
  registerBuiltin('perf_hooks', defaultPerfHooks);
}

export function defaultPerfHooks() {
  root ??= createPerfHooks(setImmediate, setInterval, globalThis.process).builtin;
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
  get eventLoopUtilization() {
    return (defaultPerfHooks() as { eventLoopUtilization?: unknown }).eventLoopUtilization;
  },
  get createHistogram() {
    return defaultPerfHooks().createHistogram;
  },
  get monitorEventLoopDelay() {
    return defaultPerfHooks().monitorEventLoopDelay;
  },
};
