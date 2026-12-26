import { NotImplementedError } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { assertCloneable } from '../internal/clone-marks.ts';
import { inspect } from '../repl/inspect.ts';
import perfHooks, { createPerfHooks, publishPerformance } from './perf_hooks.ts';

describe('perf_hooks.PerformanceObserver', () => {
  it('constructor is callable (import-time defensive construction must not throw)', () => {
    expect(() => new perfHooks.PerformanceObserver(() => {})).not.toThrow();
  });

  it('delivers measures through the same observer as resources', () => {
    const obs = new perfHooks.PerformanceObserver(() => {});
    obs.observe({ entryTypes: ['measure', 'resource'] });
    const measure = perfHooks.performance.measure('example');
    expect(obs.takeRecords()).toEqual([measure]);
    obs.disconnect();
  });

  it('a type Node has and rifty records nothing for is skipped as an unknown one, and said once', () => {
    const said: unknown[] = [];
    const emitWarning = (message: string, { code }: { code: string }) => said.push([message, code]);
    const { builtin } = createPerfHooks(setImmediate, setInterval, { emitWarning });
    const next = createPerfHooks(setImmediate, setInterval, { emitWarning }).builtin;
    const { PerformanceObserver, performance } = builtin;
    expect(PerformanceObserver.supportedEntryTypes).toEqual(['mark', 'measure', 'resource']);
    const types = ['dns', 'function', 'gc', 'http', 'http2', 'net'];
    for (const type of [...types, 'nope']) {
      const observer = new PerformanceObserver(() => {});
      const seen = () => {
        performance.mark('m');
        return observer.takeRecords().length;
      };
      // Live Node 24.16.0 with 'nope': parity `perf_hooks/observer-unknown-types`.
      observer.observe({ type, buffered: true });
      expect(seen()).toBe(0);
      expect(() => observer.observe({ entryTypes: ['mark'] })).toThrow(/multiple observations/);
      observer.observe({ type: 'mark' });
      observer.observe({ type });
      expect(seen()).toBe(1);
      observer.disconnect();
      observer.observe({ entryTypes: [type, 'mark'] });
      expect(seen()).toBe(1);
      observer.observe({ entryTypes: [type] });
      expect(seen()).toBe(0);
    }
    expect(said).toEqual(
      types.map((type) => [
        `PerformanceObserver: rifty records no '${type}' entries, the observer gets none`,
        'RIFTY_PERFORMANCE_OBSERVER',
      ]),
    );
    // Another process of the realm hears it for itself.
    new next.PerformanceObserver(() => {}).observe({ type: 'gc' });
    expect(said).toHaveLength(types.length + 1);
  });

  it('observes the rest where the warning throws', () => {
    const emitWarning = () => {
      throw new Error('no warnings here');
    };
    const { builtin } = createPerfHooks(setImmediate, setInterval, { emitWarning });
    const observer = new builtin.PerformanceObserver(() => {});
    observer.observe({ entryTypes: ['gc', 'mark'] });
    builtin.performance.mark('m');
    expect(observer.takeRecords()).toHaveLength(1);
    observer.disconnect();
  });
});

// Node clones both; the host would make a monitor `{}` without a word.
it.each(['createHistogram', 'monitorEventLoopDelay'])(
  'a message holding %s() is refused',
  (create) => {
    const histogram = Reflect.get(perfHooks, create)();
    expect(() => assertCloneable({ histogram })).toThrow(
      expect.objectContaining({ name: 'DataCloneError' }),
    );
  },
);

it('a mark or measure whose detail holds a monitor is refused', () => {
  const detail = { delay: Reflect.get(perfHooks as object, 'monitorEventLoopDelay')() };
  const refused = expect.objectContaining({ name: 'DataCloneError' });
  expect(() => perfHooks.performance.mark('m', { detail })).toThrow(refused);
  expect(() => perfHooks.performance.measure('m', { start: 0, detail })).toThrow(refused);
});

it('does not read the embedding Node process’s engine timings', () => {
  const p = perfHooks.performance;
  for (const read of [
    () => Reflect.get(p, 'nodeTiming'),
    () => Reflect.get(p, 'eventLoopUtilization')(),
    () => Reflect.get(p, 'timerify')(() => {}),
    () => p.measure('m', 'nodeStart'),
  ])
    expect(read).toThrow(NotImplementedError);
});

it('guest changes to event globals cannot break the next timeline', () => {
  const target = globalThis.EventTarget;
  try {
    Reflect.deleteProperty(globalThis, 'EventTarget');
    const next = createPerfHooks(setImmediate, setInterval, process);
    expect(next.globals.performance).toBeInstanceOf(target);
  } finally {
    globalThis.EventTarget = target;
  }
});

it.each(['get', 'set', 'value', 'writable', 'configurable', 'enumerable'])(
  'creates and publishes a fresh timeline with inherited Object.prototype.%s',
  (key) => {
    const target = Object.create(null);
    const before = Object.getOwnPropertyDescriptor(Object.prototype, key);
    try {
      Object.defineProperty(Object.prototype, key, { value: 1, configurable: true });
      const { globals } = createPerfHooks(setImmediate, setInterval, process);
      publishPerformance(target, globals);
      target.performance.markResourceTiming({}, 'test', 'fetch', globalThis, '');
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
      if (before) Object.defineProperty(Object.prototype, key, before);
    }
    expect(target.performance.getEntriesByType('resource')[0].name).toBe('test');
    expect(target.performance.onresourcetimingbufferfull).toBeNull();
  },
);

it("publishes Node's replaceable `performance` accessor: printing the target reads no timeline", () => {
  const node = Object.getOwnPropertyDescriptor(globalThis, 'performance')!;
  const target: Record<string, unknown> = {};
  publishPerformance(target, createPerfHooks(setImmediate, setInterval, process).globals);
  const own = Object.getOwnPropertyDescriptor(target, 'performance')!;
  const shape = (d: PropertyDescriptor) => ({ ...d, get: d.get?.name, set: d.set?.name });
  expect(shape(own)).toEqual(shape(node));
  expect(inspect(target)).toBe('{ performance: [Getter/Setter] }');
  for (const value of [5, undefined]) {
    target.performance = value;
    expect(target.performance).toBe(value);
    expect(Object.getOwnPropertyDescriptor(target, 'performance')).toEqual(own);
  }
});

it('prints as Node’s, its missing `nodeTiming` as the accessor it is', () => {
  const p = perfHooks.performance;
  expect(inspect(p)).toBe(
    `Performance { nodeTiming: [Getter], timeOrigin: ${inspect(p.timeOrigin)} }`,
  );
  expect(inspect({ p }, { depth: 0 })).toBe('{ p: [Performance] }');
  expect(() => Reflect.get(p, 'nodeTiming')).toThrow(NotImplementedError);
  // A program's own value prints, as in Node.
  Object.defineProperty(p, 'nodeTiming', { value: 1, configurable: true });
  expect(inspect(p)).toContain('Performance { nodeTiming: 1, timeOrigin: ');
  Reflect.deleteProperty(p, 'nodeTiming');
});
