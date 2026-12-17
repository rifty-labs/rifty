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
