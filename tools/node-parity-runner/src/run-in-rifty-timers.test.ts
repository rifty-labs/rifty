import { getEventListeners } from 'node:events';
import { timers } from '@riftydev/runtime-js/builtins/timers';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { describe, expect, it } from 'vitest';
import { runInNode } from './run-in-node.ts';
import { runInRifty } from './run-in-rifty.ts';

describe('current-realm parity timer lifetime', () => {
  it('runs unref callbacks while referenced work keeps the program alive', async () => {
    const program = {
      code: `
        const hold = setInterval(() => {}, 60000);
        require('node:timers').setTimeout(() => {
          console.log('live');
          clearInterval(hold);
        }, 1).unref();
      `,
    };
    const node = await runInNode(program);
    expect(node).toBe('live\n');
    expect(await runInRifty(program)).toBe(node);
  });

  it('retires an HTTP batch’s unref interval and promise timer, preserving an earlier interval', async () => {
    const signal = new AbortController().signal;
    let ticks = 0;
    const prior = timers
      .setInterval(() => {
        ticks++;
      }, 1)
      .unref();
    const state = { signal, ended: false, late: 0 };
    Object.defineProperty(globalThis, '__timerProbe', { configurable: true, value: state });
    try {
      const first = await runInRifty({
        kind: 'http',
        code: `
          const probe = globalThis.__timerProbe;
          require('node:timers/promises').setTimeout(60000, null, { ref: false, signal: probe.signal });
          const interval = setInterval(() => {
            if (probe.ended) {
              probe.late++;
              console.log('stale');
              require('node:timers').clearInterval(interval);
            }
          }, 1).unref();
          setTimeout(() => console.log('live'), 1);
        `,
      });
      state.ended = true;
      const before = ticks;
      // The older intervals have a turn before this same-delay timer.
      const next = await runInRifty({
        kind: 'http',
        code: "setTimeout(() => console.log('next'), 1)",
      });
      expect(first).toBe('live\n');
      expect(ticks).toBeGreaterThan(before);
      expect(next).toBe('next\n');
      expect(state.late).toBe(0);
      expect(getEventListeners(signal, 'abort')).toEqual([]);
      expect(activeRefs()).toBe(0);
    } finally {
      timers.clearInterval(prior);
      Reflect.deleteProperty(globalThis, '__timerProbe');
    }
  });

  it('keeps the entry failure and cancels both referenced and unref timeouts', async () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
    await expect(
      runInRifty({
        code: `
          setTimeout(() => console.log('stale timeout'), 1);
          require('node:timers').setTimeout(() => console.log('stale unref'), 1).unref();
          throw new Error('entry failed');
        `,
      }),
    ).rejects.toThrow('entry failed');
    expect(Object.getOwnPropertyDescriptor(globalThis, 'setTimeout')).toEqual(before);
    expect(activeRefs()).toBe(0);
    const next = await runInRifty({
      code: `setImmediate(() => setTimeout(() => console.log('next'), 1));`,
    });
    expect(next).toBe('next\n');
  });

  it('reports both entry and timer disposal failures and still retires the other timers', async () => {
    const failure = await runInRifty({
      code: `
        const { signal } = new AbortController();
        signal.removeEventListener = () => { throw new Error('detach failed'); };
        require('node:timers/promises').setTimeout(60000, null, { ref: false, signal });
        setTimeout(() => console.log('stale'), 1);
        throw new Error('entry failed');
      `,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map(String)).toEqual([
      'Error: entry failed',
      'Error: detach failed',
    ]);
    expect(await runInRifty({ code: "setTimeout(() => console.log('next'), 1)" })).toBe('next\n');
  });

  it('retires timers added by throwing abort listener cleanup', async () => {
    const failure = await runInRifty({
      code: `
        const timers = require('node:timers/promises');
        function signal(schedule) {
          const { signal } = new AbortController();
          const remove = signal.removeEventListener.bind(signal);
          signal.removeEventListener = (...args) => {
            remove(...args);
            schedule();
            throw new Error('detach');
          };
          return signal;
        }
        timers.setTimeout(60000, null, { ref: false, signal: signal(() => {
          timers.setTimeout(1, null, { signal: signal(() => {
            const interval = setInterval(() => { clearInterval(interval); console.log('stale interval'); }, 1);
          }) }).then(() => console.log('stale timeout'));
        }) });
        throw new Error('entry');
      `,
    }).catch((error: unknown) => error);
    const next = await runInRifty({
      code: "setTimeout(() => setImmediate(() => console.log('next')), 1)",
    });
    expect(next).toBe('next\n');
    expect((failure as AggregateError).errors.map(String)).toEqual([
      'Error: entry',
      'Error: detach',
      'Error: detach',
    ]);
  });
});
