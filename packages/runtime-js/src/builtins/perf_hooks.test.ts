import { NotImplementedError } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import perfHooks from './perf_hooks.ts';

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

  it('native observer types still throw with the documented feature key', () => {
    const obs = new perfHooks.PerformanceObserver(() => {});
    expect(() => obs.observe({ entryTypes: ['gc'] })).toThrow(NotImplementedError);
    expect(() => obs.observe({ entryTypes: ['gc'] })).toThrow(
      /perf_hooks\.PerformanceObserver\.observe/,
    );
  });
});

it('a refused native observation leaves resource observation usable', () => {
  const obs = new perfHooks.PerformanceObserver(() => {});
  expect(() => obs.observe({ type: 'gc' })).toThrow(NotImplementedError);
  obs.observe({ entryTypes: ['resource'] });
  expect(() => obs.observe({ entryTypes: ['gc', 'resource'] })).toThrow(NotImplementedError);
  const p = perfHooks.performance;
  const mark = Reflect.get(p, 'markResourceTiming');
  const entry = mark({}, 'observed', 'fetch', globalThis, '');
  expect(obs.takeRecords()).toEqual([entry]);
  obs.disconnect();
  p.clearResourceTimings();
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

it('guest changes to event globals cannot break the next timeline', async () => {
  const { createPerfHooks } = await import('./perf_hooks.ts');
  const target = globalThis.EventTarget;
  try {
    Reflect.deleteProperty(globalThis, 'EventTarget');
    const next = createPerfHooks(setImmediate, process);
    expect(next.globals.performance).toBeInstanceOf(target);
  } finally {
    globalThis.EventTarget = target;
  }
});
