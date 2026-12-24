/**
 * #935: an unref'd timer that comes due once nothing holds the loop never runs (Node 24.16.0:
 * `tools/node-parity-runner/cases/timers/unref-at-idle.case.ts`), though the drain still confirms
 * idleness for one more host task. The drain's ticks are run by hand; a real 20 ms wait between its
 * two idle samples is the window the timer comes due in. The drain's settling is where its process
 * exits (no task between): no process here, so what outlives it goes on, as a server's would.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { awaitDrain, ref, resetKeepalive, unref } from '../internal/event-loop-keepalive.ts';
import { clearTimeout, setInterval, setTimeout } from './timers.ts';

const hostSetTimeout = globalThis.setTimeout;
const wait = (ms: number) => new Promise<void>((resolve) => hostSetTimeout(resolve, ms));

afterEach(() => resetKeepalive());

function drain(hasRef?: () => boolean) {
  const ticks: Array<() => void> = [];
  const drained = awaitDrain({ hasRef, scheduleMacrotask: (tick) => ticks.push(tick) });
  return { drained, tick: () => ticks.shift()!() };
}

describe('unref timers at an idle loop (#935)', () => {
  it.each(['setTimeout', 'setInterval'] as const)(
    'an unref %s due between the idle samples has not run when the drain settles; after, it goes on',
    async (method) => {
      const ran: string[] = [];
      const timer = (method === 'setTimeout' ? setTimeout : setInterval)(
        () => ran.push('U'),
        1,
      ) as unknown as { unref(): unknown };
      timer.unref();
      const { drained, tick } = drain();
      tick(); // first idle sample
      await wait(20);
      tick(); // confirmed
      await drained;
      expect(ran).toEqual([]);
      await wait(20);
      expect(ran[0]).toBe('U');
      clearTimeout(timer);
    },
  );

  it('ref work that lands during the confirmation revives the loop: the due unref timer runs first', async () => {
    const ran: string[] = [];
    (setTimeout(() => ran.push('U'), 1) as unknown as { unref(): unknown }).unref();
    const { drained, tick } = drain();
    tick();
    await wait(20);
    setTimeout(() => ran.push('R'), 5);
    tick(); // held again: the drain goes on
    await wait(30);
    expect(ran).toEqual(['U', 'R']);
    tick();
    tick();
    await drained;
  });

  it('a ref handle that outlives the due time runs it; so does a caller hold', async () => {
    const ran: string[] = [];
    ref();
    (setTimeout(() => ran.push('U1'), 1) as unknown as { unref(): unknown }).unref();
    await wait(20);
    unref();
    let listening = true;
    (setTimeout(() => ran.push('U2'), 1) as unknown as { unref(): unknown }).unref();
    const { drained, tick } = drain(() => listening);
    tick();
    await wait(20);
    expect(ran).toEqual(['U1', 'U2']);
    listening = false;
    tick();
    tick();
    await drained;
  });
});
